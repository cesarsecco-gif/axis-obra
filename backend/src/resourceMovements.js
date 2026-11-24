// Movimentações de funcionários e equipamentos entre obras (histórico com vigência).
//
// Cada movimentação é um evento com data efetiva. A alocação de um recurso numa obra é
// reconstruída a partir desses eventos, sem sobrescrever o passado.
//
// REGRA DAS DATAS (vale para toda a aplicação):
//   A data efetiva de uma movimentação é o PRIMEIRO DIA na nova situação.
//   - Entrada / mobilização em D: o recurso conta na obra a partir de D (inclusive).
//   - Saída / desmobilização / devolução em D: D já é o primeiro dia FORA da obra;
//     o último dia na obra é D - 1.
//   - Transferência A -> B em D: conta em A até D - 1 e em B a partir de D (nunca nas duas).
//   - Manutenção em D: indisponível a partir de D; retorno à operação em R: disponível a partir de R.
//   Ou seja, cada período é [início, fim) — início incluído, fim excluído. As datas de "fim"
//   dos cadastros (data de fim do funcionário, desmobilização do equipamento) continuam sendo o
//   ÚLTIMO dia na obra, como sempre foram; a movimentação de saída correspondente é o dia seguinte.
//
// Estado (situação do equipamento) e alocação (em qual obra está) são independentes:
// manutenção não tira o equipamento da obra, só o torna indisponível no intervalo.

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const isDate = (v) => DATE_RE.test(String(v || '')) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`));

function addDays(iso, n) {
  const [y, m, d] = String(iso).split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  dt.setUTCDate(dt.getUTCDate() + n);
  return dt.toISOString().slice(0, 10);
}
const brDate = (iso) => (iso ? String(iso).slice(0, 10).split('-').reverse().join('/') : '');
const todayISO = () => new Date().toISOString().slice(0, 10);
const monthLastDay = (month) => {
  const [y, m] = month.split('-').map(Number);
  return `${month}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, '0')}`;
};

const RESOURCE_TYPES = ['EMPLOYEE', 'EQUIPMENT'];
const TABLE = { EMPLOYEE: 'employees', EQUIPMENT: 'equipments' };

// Tipos de movimentação por recurso. kind: ALLOC (muda a obra) ou STATUS (muda a situação).
const MOVEMENT_TYPES = {
  EMPLOYEE: [
    { key: 'ENTRADA', label: 'Entrada na obra (admissão / alocação)', kind: 'ALLOC', from: false, to: true },
    { key: 'TRANSFERENCIA', label: 'Transferência entre obras', kind: 'ALLOC', from: true, to: true },
    { key: 'SAIDA', label: 'Saída da obra (desligamento / dispensa)', kind: 'ALLOC', from: true, to: false }
  ],
  EQUIPMENT: [
    { key: 'ENTRADA', label: 'Mobilização (entrada na obra)', kind: 'ALLOC', from: false, to: true },
    { key: 'SAIDA', label: 'Desmobilização (saída da obra)', kind: 'ALLOC', from: true, to: false },
    { key: 'TRANSFERENCIA', label: 'Transferência entre obras', kind: 'ALLOC', from: true, to: true },
    { key: 'EMPRESTIMO', label: 'Empréstimo entre obras', kind: 'ALLOC', from: true, to: true },
    { key: 'DEVOLUCAO', label: 'Devolução (fim do empréstimo)', kind: 'ALLOC', from: true, to: 'optional' },
    { key: 'MANUTENCAO', label: 'Entrada em manutenção / indisponível', kind: 'STATUS' },
    { key: 'RETORNO_OPERACAO', label: 'Retorno à operação', kind: 'STATUS' }
  ]
};
const typeDef = (resourceType, key) => (MOVEMENT_TYPES[resourceType] || []).find((t) => t.key === key) || null;
const isAllocType = (resourceType, key) => typeDef(resourceType, key)?.kind === 'ALLOC';

// Status de equipamento: comportamentos que contam como disponível.
const AVAILABLE_BEHAVIORS = ['OPERACAO', 'DISPONIVEL'];
const UNAVAILABLE_BEHAVIORS = ['MANUTENCAO', 'INDISPONIVEL'];

// ----------------------------------------------------------------------------
// Tabela e migração (aditiva e idempotente)
// ----------------------------------------------------------------------------
function ensureResourceMovements(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS app_migrations (key TEXT PRIMARY KEY, applied_at TEXT DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE IF NOT EXISTS resource_movements (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      resource_type TEXT NOT NULL,
      resource_id INTEGER NOT NULL,
      movement_type TEXT NOT NULL,
      effective_date TEXT NOT NULL,
      from_project_id INTEGER,
      to_project_id INTEGER,
      status_code TEXT DEFAULT '',
      notes TEXT DEFAULT '',
      source TEXT DEFAULT 'MANUAL',
      created_by INTEGER,
      created_by_name TEXT DEFAULT '',
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      cancelled_at TEXT DEFAULT '',
      cancelled_by_name TEXT DEFAULT '',
      cancel_reason TEXT DEFAULT ''
    );
    CREATE INDEX IF NOT EXISTS idx_resource_movements_resource ON resource_movements(resource_type, resource_id, effective_date);
    CREATE INDEX IF NOT EXISTS idx_resource_movements_projects ON resource_movements(to_project_id, from_project_id, effective_date);
  `);
  // Relação de recursos congelada na folha do RDO quando ela é finalizada.
  const rdoCols = db.prepare("PRAGMA table_info('rdo_records')").all().map((c) => c.name);
  if (!rdoCols.includes('resources_snapshot')) db.exec("ALTER TABLE rdo_records ADD COLUMN resources_snapshot TEXT DEFAULT '';");
  migrateLegacyPeriods(db);
}

// Aproveita as datas que já existem nos cadastros. Nada é inventado: sem obra ou sem data de
// início/mobilização, o cadastro fica sem movimentação e aparece como "histórico incompleto".
function migrateLegacyPeriods(db) {
  const KEY = 'resource_movements_v1';
  if (db.prepare('SELECT 1 FROM app_migrations WHERE key = ?').get(KEY)) return { skipped: true };
  const insert = db.prepare(`
    INSERT INTO resource_movements (resource_type, resource_id, movement_type, effective_date, from_project_id, to_project_id, notes, source, created_by_name)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'MIGRACAO', 'Migração automática')
  `);
  const has = db.prepare('SELECT 1 FROM resource_movements WHERE resource_type = ? AND resource_id = ? LIMIT 1');
  const projectExists = db.prepare('SELECT 1 FROM projects WHERE id = ?');
  let created = 0;
  let incomplete = 0;
  db.exec('BEGIN');
  try {
    const sets = [
      ['EMPLOYEE', db.prepare('SELECT id, project_id, start_date AS s, end_date AS e FROM employees').all(), 'Data de início do cadastro', 'Dia seguinte à data de fim do cadastro'],
      ['EQUIPMENT', db.prepare('SELECT id, project_id, mobilized_at AS s, demobilized_at AS e FROM equipments').all(), 'Data de mobilização do cadastro', 'Dia seguinte à data de desmobilização do cadastro']
    ];
    for (const [type, rows, entryNote, exitNote] of sets) {
      for (const r of rows) {
        if (has.get(type, r.id)) continue;
        const pid = r.project_id && projectExists.get(r.project_id) ? Number(r.project_id) : null;
        if (!pid || !isDate(r.s)) {
          if (pid) incomplete++;
          continue;
        }
        insert.run(type, r.id, 'ENTRADA', r.s, null, pid, entryNote);
        created++;
        if (isDate(r.e) && r.e >= r.s) {
          insert.run(type, r.id, 'SAIDA', addDays(r.e, 1), pid, null, exitNote);
          created++;
        }
      }
    }
    db.prepare('INSERT INTO app_migrations (key) VALUES (?)').run(KEY);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  return { created, incomplete };
}

// ----------------------------------------------------------------------------
// Linha do tempo de um recurso
// ----------------------------------------------------------------------------
const exitFirst = (m) => (m.from_project_id && !m.to_project_id ? 0 : m.from_project_id && m.to_project_id ? 1 : 2);
const sortMovements = (list) =>
  [...list].sort((a, b) => (a.effective_date < b.effective_date ? -1 : a.effective_date > b.effective_date ? 1 : exitFirst(a) - exitFirst(b) || a.id - b.id));

// Monta os períodos de alocação [from, to) e os eventos de situação. Devolve também o primeiro
// erro de consistência encontrado (dupla alocação, saída de obra onde não estava, etc.).
function buildTimeline(resourceType, movements, projectName = (id) => `obra ${id}`) {
  const active = sortMovements(movements.filter((m) => !m.cancelled_at));
  const intervals = [];
  const statusEvents = [];
  let cur = null;
  let error = null;
  let allocSeen = false;
  const fail = (m, msg) => {
    if (!error) error = { movement_id: m.id ?? null, date: m.effective_date, message: msg };
  };
  for (const m of active) {
    if (!isAllocType(resourceType, m.movement_type)) {
      statusEvents.push(m);
      continue;
    }
    const from = m.from_project_id ? Number(m.from_project_id) : null;
    const to = m.to_project_id ? Number(m.to_project_id) : null;
    if (from && to && from === to) fail(m, 'A obra de origem e a de destino são a mesma.');
    if (from) {
      if (!cur && !allocSeen) {
        // Primeira movimentação a partir de uma obra sem entrada registrada:
        // estava na obra desde data desconhecida (histórico incompleto).
        cur = { project_id: from, from: '', to: '', unknown_start: true, entry: null };
        intervals.push(cur);
      }
      if (!cur || cur.project_id !== from) {
        fail(
          m,
          `Em ${brDate(m.effective_date)} o recurso não estava em ${projectName(from)}${cur ? ` (estava em ${projectName(cur.project_id)})` : ' (estava sem obra)'}.`
        );
      } else if (cur.from && m.effective_date <= cur.from) {
        fail(m, `A saída deve ser depois da entrada em ${brDate(cur.from)} (a data de saída é o primeiro dia fora da obra).`);
      } else {
        cur.to = m.effective_date;
        cur.exit = m;
        cur = null;
      }
    } else if (to && cur) {
      fail(
        m,
        cur.project_id === to
          ? `Em ${brDate(m.effective_date)} o recurso já estava alocado em ${projectName(to)}.`
          : `Em ${brDate(m.effective_date)} o recurso estava alocado em ${projectName(cur.project_id)}. Registre a transferência ou a saída antes (não é permitido estar em duas obras ao mesmo tempo).`
      );
      continue;
    }
    allocSeen = true;
    if (to && !error) {
      cur = { project_id: to, from: m.effective_date, to: '', unknown_start: false, entry: m };
      intervals.push(cur);
    }
  }
  // Situação: manutenção só começa se estava disponível; retorno só se estava indisponível.
  let unavailable = false;
  for (const m of statusEvents) {
    if (m.movement_type === 'MANUTENCAO') {
      if (unavailable) fail(m, `Em ${brDate(m.effective_date)} o equipamento já estava em manutenção / indisponível.`);
      unavailable = true;
    } else if (m.movement_type === 'RETORNO_OPERACAO') {
      if (!unavailable) fail(m, `Em ${brDate(m.effective_date)} o equipamento não estava em manutenção para retornar à operação.`);
      unavailable = false;
    }
  }
  return { intervals, statusEvents, hasAlloc: allocSeen || intervals.length > 0, error };
}

const covers = (iv, date) => (!iv.from || iv.from <= date) && (!iv.to || date < iv.to);
const allocationAt = (timeline, date) => timeline.intervals.find((iv) => covers(iv, date)) || null;
const statusEventAt = (timeline, date) => {
  let last = null;
  for (const m of timeline.statusEvents) if (m.effective_date <= date) last = m;
  return last;
};

// ----------------------------------------------------------------------------
// Leitura do banco
// ----------------------------------------------------------------------------
function makeContext(db) {
  const params = db.prepare("SELECT group_key, code, label, behavior FROM equipment_params").all();
  const statusBy = new Map(params.filter((p) => p.group_key === 'STATUS').map((p) => [p.code, p]));
  const catBy = new Map(params.filter((p) => p.group_key === 'CATEGORY').map((p) => [p.code, p]));
  const projects = new Map(db.prepare('SELECT id, code, name FROM projects').all().map((p) => [Number(p.id), p]));
  const firstAvailable = params.find((p) => p.group_key === 'STATUS' && p.behavior === 'OPERACAO') || params.find((p) => p.group_key === 'STATUS' && p.behavior === 'DISPONIVEL');
  return {
    statusBy,
    catBy,
    projects,
    firstAvailable,
    projectName: (id) => {
      const p = projects.get(Number(id));
      return p ? `${p.code} - ${p.name}` : `obra ${id}`;
    },
    statusLabel: (code) => statusBy.get(code)?.label || code || '',
    statusBehavior: (code) => statusBy.get(code)?.behavior || '',
    categoryLabel: (code) => String(catBy.get(code)?.label || code || 'Outros').split(' (')[0]
  };
}

function movementsOf(db, resourceType, resourceIds = null) {
  if (resourceIds && resourceIds.length === 0) return new Map();
  const where = resourceIds ? ` AND resource_id IN (${resourceIds.map(() => '?').join(',')})` : '';
  const rows = db
    .prepare(`SELECT * FROM resource_movements WHERE resource_type = ?${where} ORDER BY effective_date, id`)
    .all(resourceType, ...(resourceIds || []));
  const map = new Map();
  for (const r of rows) {
    if (!map.has(r.resource_id)) map.set(r.resource_id, []);
    map.get(r.resource_id).push(r);
  }
  return map;
}

// Recursos que podem ter passado pela obra: cadastro atual na obra ou alguma movimentação com ela.
function candidateIds(db, resourceType, projectId) {
  const pid = Number(projectId);
  const ids = new Set(db.prepare(`SELECT id FROM ${TABLE[resourceType]} WHERE project_id = ?`).all(pid).map((r) => Number(r.id)));
  for (const r of db
    .prepare('SELECT DISTINCT resource_id FROM resource_movements WHERE resource_type = ? AND (to_project_id = ? OR from_project_id = ?)')
    .all(resourceType, pid, pid)) {
    ids.add(Number(r.resource_id));
  }
  return [...ids];
}

function loadResources(db, resourceType, projectId, ctx) {
  const ids = candidateIds(db, resourceType, projectId);
  if (!ids.length) return [];
  const rows = db.prepare(`SELECT * FROM ${TABLE[resourceType]} WHERE id IN (${ids.map(() => '?').join(',')})`).all(...ids);
  const movs = movementsOf(db, resourceType, ids);
  return rows.map((row) => ({ row, movements: movs.get(Number(row.id)) || [], timeline: buildTimeline(resourceType, movs.get(Number(row.id)) || [], ctx.projectName) }));
}

// Cadastro sem nenhuma movimentação de alocação: regra antiga (sem histórico confiável).
function legacyEmployeeIn(row, projectId) {
  return Number(row.project_id) === Number(projectId) && row.status === 'ATIVO';
}
// Equipamento: Em Operação no cadastro, ou com paradas registradas por movimentação (a manutenção
// muda o status do cadastro, mas não tira o equipamento da obra).
function legacyEquipmentIn(row, projectId, ctx, timeline) {
  if (Number(row.project_id) !== Number(projectId)) return false;
  return ctx.statusBehavior(row.status) === 'OPERACAO' || (timeline && timeline.statusEvents.length > 0);
}

// Situação do equipamento num dia.
function equipmentSituation(item, date, ctx) {
  const { row, timeline } = item;
  const ev = statusEventAt(timeline, date);
  if (ev) {
    if (ev.movement_type === 'MANUTENCAO') {
      const code = ev.status_code || row.status;
      return { status_code: code, status_label: ctx.statusLabel(code) || 'Em manutenção', available: false, source: 'MOVIMENTACAO', since: ev.effective_date };
    }
    const code = ev.status_code || ctx.firstAvailable?.code || 'OPERACIONAL';
    return { status_code: code, status_label: ctx.statusLabel(code), available: true, source: 'MOVIMENTACAO', since: ev.effective_date };
  }
  if (timeline.statusEvents.length > 0) {
    // Antes da primeira parada registrada: estava disponível.
    const code = ctx.firstAvailable?.code || 'OPERACIONAL';
    return { status_code: code, status_label: ctx.statusLabel(code), available: true, source: 'PADRAO', since: '' };
  }
  // Sem nenhuma parada registrada: usa o status atual do cadastro (sem histórico).
  // Como antes, status parado só vale de hoje em diante.
  const behavior = ctx.statusBehavior(row.status);
  const stopped = UNAVAILABLE_BEHAVIORS.includes(behavior);
  return {
    status_code: row.status,
    status_label: ctx.statusLabel(row.status),
    available: !(stopped && date >= todayISO()),
    source: 'CADASTRO',
    since: ''
  };
}

function describeMovement(resourceType, m, projectId, ctx) {
  const pid = Number(projectId);
  const other = (id) => (id ? ctx.projectName(id) : '');
  const isEq = resourceType === 'EQUIPMENT';
  if (m.movement_type === 'MANUTENCAO') return { direction: 'STATUS', text: `Em manutenção / indisponível${m.status_code ? ` (${ctx.statusLabel(m.status_code)})` : ''}` };
  if (m.movement_type === 'RETORNO_OPERACAO') return { direction: 'STATUS', text: 'Retornou à operação' };
  const lastDay = brDate(addDays(m.effective_date, -1));
  if (Number(m.to_project_id) === pid) {
    const text = {
      ENTRADA: isEq ? 'Mobilizado na obra' : 'Entrou na obra (admissão / alocação)',
      TRANSFERENCIA: `Transferido de ${other(m.from_project_id)} para esta obra`,
      EMPRESTIMO: `Emprestado por ${other(m.from_project_id)} a esta obra`,
      DEVOLUCAO: `Devolvido por ${other(m.from_project_id)} a esta obra`
    }[m.movement_type];
    return { direction: 'IN', text: text || 'Entrou na obra' };
  }
  const text = {
    SAIDA: isEq ? `Desmobilizado (último dia na obra: ${lastDay})` : `Saiu da obra (último dia: ${lastDay})`,
    TRANSFERENCIA: `Transferido para ${other(m.to_project_id)} (último dia aqui: ${lastDay})`,
    EMPRESTIMO: `Emprestado para ${other(m.to_project_id)} (último dia aqui: ${lastDay})`,
    DEVOLUCAO: `Devolvido${m.to_project_id ? ` para ${other(m.to_project_id)}` : ''} (último dia aqui: ${lastDay})`
  }[m.movement_type];
  return { direction: 'OUT', text: text || 'Saiu da obra' };
}

const countBy = (list, keyFn) => {
  const acc = {};
  for (const x of list) {
    const k = keyFn(x);
    acc[k] = (acc[k] || 0) + 1;
  }
  return Object.entries(acc)
    .map(([label, count]) => ({ label, count }))
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
};

// Recursos válidos na obra numa data + movimentações efetivas do dia.
function resourcesAt(db, projectId, date) {
  const pid = Number(projectId);
  const ctx = makeContext(db);
  const employees = [];
  const equipments = [];
  const movements = [];

  for (const item of loadResources(db, 'EMPLOYEE', pid, ctx)) {
    const { row, timeline } = item;
    const iv = timeline.hasAlloc ? allocationAt(timeline, date) : null;
    const inProject = timeline.hasAlloc ? iv && iv.project_id === pid : legacyEmployeeIn(row, pid);
    if (inProject) {
      employees.push({
        id: row.id,
        name: row.name,
        role: String(row.role || '').trim() || 'Sem função',
        company: row.company || '',
        registration_number: row.registration_number || '',
        since: iv?.from || '',
        history_incomplete: !timeline.hasAlloc || Boolean(iv?.unknown_start)
      });
    }
    for (const m of item.movements) {
      if (m.cancelled_at || m.effective_date !== date) continue;
      if (Number(m.to_project_id) !== pid && Number(m.from_project_id) !== pid) continue;
      movements.push({ id: m.id, resource_type: 'EMPLOYEE', resource_id: row.id, resource_label: row.name, detail: row.role || '', movement_type: m.movement_type, notes: m.notes || '', ...describeMovement('EMPLOYEE', m, pid, ctx) });
    }
  }

  for (const item of loadResources(db, 'EQUIPMENT', pid, ctx)) {
    const { row, timeline } = item;
    const iv = timeline.hasAlloc ? allocationAt(timeline, date) : null;
    const inProject = timeline.hasAlloc ? iv && iv.project_id === pid : legacyEquipmentIn(row, pid, ctx, timeline);
    if (inProject) {
      const sit = equipmentSituation(item, date, ctx);
      equipments.push({
        id: row.id,
        code: row.code,
        name: row.name,
        model: [row.brand, row.model].filter(Boolean).join(' '),
        category: row.category,
        category_label: ctx.categoryLabel(row.category),
        ...sit,
        since: iv?.from || '',
        history_incomplete: !timeline.hasAlloc || Boolean(iv?.unknown_start)
      });
    }
    for (const m of item.movements) {
      if (m.cancelled_at || m.effective_date !== date) continue;
      const isStatus = !isAllocType('EQUIPMENT', m.movement_type);
      if (isStatus ? !inProject : Number(m.to_project_id) !== pid && Number(m.from_project_id) !== pid) continue;
      movements.push({ id: m.id, resource_type: 'EQUIPMENT', resource_id: row.id, resource_label: `${row.code} - ${row.name}`, detail: ctx.categoryLabel(row.category), movement_type: m.movement_type, notes: m.notes || '', ...describeMovement('EQUIPMENT', m, pid, ctx) });
    }
  }

  employees.sort((a, b) => a.role.localeCompare(b.role) || a.name.localeCompare(b.name));
  equipments.sort((a, b) => a.category_label.localeCompare(b.category_label) || String(a.code).localeCompare(String(b.code)));
  movements.sort((a, b) => a.resource_type.localeCompare(b.resource_type) || a.resource_label.localeCompare(b.resource_label));
  const available = equipments.filter((e) => e.available);
  return {
    version: 1,
    project_id: pid,
    date,
    employees,
    equipments,
    movements,
    totals: {
      employees: employees.length,
      employees_by_role: countBy(employees, (e) => e.role),
      equipments: equipments.length,
      equipments_available: available.length,
      equipments_unavailable: equipments.length - available.length,
      equipments_by_category: countBy(equipments, (e) => e.category_label)
    },
    history_incomplete_count: employees.filter((e) => e.history_incomplete).length + equipments.filter((e) => e.history_incomplete).length
  };
}

// Assinatura para comparar a relação congelada com a atual.
const resourcesSignature = (r) =>
  JSON.stringify([
    (r?.employees || []).map((e) => e.id).sort((a, b) => a - b),
    (r?.equipments || []).map((e) => `${e.id}:${e.available ? 1 : 0}`).sort()
  ]);

// ----------------------------------------------------------------------------
// Relatórios mensais por módulo: EQUIPAMENTOS E MÁQUINAS (Equipamentos) e FUNCIONÁRIOS (Funcionários)
// ----------------------------------------------------------------------------
// Calculados a partir do histórico de movimentações (não dependem do RDO nem do fechamento do mês).
// PERÍODO ANTERIOR = SIM se o recurso estava alocado na obra no último dia do mês anterior.
// PERÍODO ATUAL    = SIM se está alocado no último dia do mês (equipamento: alocado E disponível).
// MOBILIZADO       = X se houve entrada na obra (entrada, transferência/empréstimo/devolução recebidos) no mês.
// DESMOBILIZADO    = X se houve saída da obra (saída, transferência/empréstimo/devolução enviados) no mês.
// Linhas: todo recurso alocado na obra em algum dia entre o último dia do mês anterior e o fim do mês.
// Recurso sem data de entrada registrada fica marcado como histórico incompleto (sem SIM/NÃO presumido).
const REPORT_RULE = {
  EQUIPMENT:
    'PERÍODO ANTERIOR: alocado na obra no último dia do mês anterior. PERÍODO ATUAL: alocado e disponível no último dia do mês. ' +
    'MOBILIZADO / DESMOBILIZADO: entrada ou saída da obra com data efetiva dentro do mês (a data de saída é o primeiro dia fora da obra).',
  EMPLOYEE:
    'PERÍODO ANTERIOR: alocado na obra no último dia do mês anterior. PERÍODO ATUAL: alocado na obra no último dia do mês. ' +
    'MOBILIZADO / DESMOBILIZADO: entrada ou saída da obra com data efetiva dentro do mês (a data de saída é o primeiro dia fora da obra).'
};
const MISSING_ENTRY = { EQUIPMENT: 'Sem data de mobilização registrada: histórico incompleto.', EMPLOYEE: 'Sem data de entrada registrada: histórico incompleto.' };

// Obra principal: o relatório consolidado junta as sub-obras. Troca entre sub-obras da mesma
// principal é transferência interna: aparece na observação, mas não conta como MOB/DESMOB.
function resourceMonthReport(db, resourceType, projectId, month) {
  const isEq = resourceType === 'EQUIPMENT';
  const pid = Number(projectId);
  const ctx = makeContext(db);
  const start = `${month}-01`;
  const end = monthLastDay(month);
  const prevDay = addDays(start, -1);
  const project = ctx.projects.get(pid) || null;
  const projectRow = db.prepare('SELECT id, COALESCE(is_group, 0) AS is_group FROM projects WHERE id = ?').get(pid);
  const memberIds = projectRow?.is_group
    ? db.prepare('SELECT id FROM projects WHERE parent_id = ? ORDER BY id').all(pid).map((r) => Number(r.id))
    : [pid];
  const members = new Set(memberIds);
  const consolidated = Boolean(projectRow?.is_group);
  const rows = [];

  const items = new Map();
  for (const mid of memberIds) {
    for (const item of loadResources(db, resourceType, mid, ctx)) {
      if (!items.has(Number(item.row.id))) items.set(Number(item.row.id), item);
    }
  }

  for (const item of items.values()) {
    const { row, timeline } = item;
    const base = isEq
      ? {
          equipment_id: row.id,
          code: row.code,
          description: [row.name, [row.brand, row.model].filter(Boolean).join(' '), ctx.categoryLabel(row.category)].filter(Boolean).join(' – '),
          category_label: ctx.categoryLabel(row.category)
        }
      : { employee_id: row.id, code: row.registration_number || '', name: row.name, role: row.role || '', company: row.company || '' };
    const inSub = Number(row.project_id) || pid;
    if (consolidated) base.sub_obra = ctx.projectName(inSub);
    if (!timeline.hasAlloc) {
      const legacyIn = memberIds.some((mid) => (isEq ? legacyEquipmentIn(row, mid, ctx, timeline) : legacyEmployeeIn(row, mid)));
      if (!legacyIn) continue;
      rows.push({ ...base, anterior: null, atual: null, mobilizado: false, desmobilizado: false, incomplete: true, notes: [MISSING_ENTRY[resourceType]] });
      continue;
    }
    const ivs = timeline.intervals.filter((iv) => members.has(iv.project_id) && (!iv.from || iv.from <= end) && (!iv.to || iv.to > prevDay));
    if (!ivs.length) continue;
    const prevIv = ivs.find((iv) => covers(iv, prevDay));
    const endIv = ivs.find((iv) => covers(iv, end));
    const sitEnd = isEq && endIv ? equipmentSituation(item, end, ctx) : null;
    const notes = [];
    let mob = false;
    let desmob = false;
    for (const m of sortMovements(item.movements.filter((x) => !x.cancelled_at && x.effective_date >= start && x.effective_date <= end))) {
      const toIn = members.has(Number(m.to_project_id));
      const fromIn = members.has(Number(m.from_project_id));
      if (isAllocType(resourceType, m.movement_type)) {
        if (toIn && fromIn) {
          notes.push(`${brDate(m.effective_date)}: Transferência interna de ${ctx.projectName(Number(m.from_project_id))} para ${ctx.projectName(Number(m.to_project_id))}${m.notes ? ` – ${m.notes}` : ''}`);
          continue;
        }
        if (toIn) mob = true;
        else if (fromIn) desmob = true;
        else continue;
      } else {
        const iv = allocationAt(timeline, m.effective_date);
        if (!iv || !members.has(iv.project_id)) continue;
      }
      const viewPid = toIn ? Number(m.to_project_id) : fromIn ? Number(m.from_project_id) : pid;
      notes.push(`${brDate(m.effective_date)}: ${describeMovement(resourceType, m, viewPid, ctx).text}${m.notes ? ` – ${m.notes}` : ''}`);
    }
    if (consolidated && endIv) base.sub_obra = ctx.projectName(endIv.project_id);
    if (sitEnd && !sitEnd.available) notes.push(`Indisponível em ${brDate(end)} (${sitEnd.status_label}).`);
    const incomplete = Boolean(prevIv?.unknown_start);
    if (incomplete) notes.push(isEq ? 'Data de mobilização não registrada: histórico incompleto.' : 'Data de entrada não registrada: histórico incompleto.');
    rows.push({
      ...base,
      anterior: incomplete ? null : Boolean(prevIv),
      atual: Boolean(endIv && (!isEq || sitEnd?.available)),
      mobilizado: mob,
      desmobilizado: desmob,
      incomplete,
      notes
    });
  }
  rows.sort((a, b) =>
    isEq
      ? String(a.code).localeCompare(String(b.code), 'pt-BR', { numeric: true })
      : String(a.name).localeCompare(String(b.name), 'pt-BR')
  );
  return {
    version: 1,
    resource_type: resourceType,
    month,
    period: { start, end, previous_day: prevDay },
    project: project ? { id: project.id, code: project.code, name: project.name } : null,
    consolidated,
    sub_obras: consolidated ? memberIds.map((id) => ctx.projectName(id)) : [],
    generated_at: new Date().toISOString(),
    rows,
    incomplete_count: rows.filter((r) => r.incomplete).length,
    rule: REPORT_RULE[resourceType]
  };
}

const equipmentMonthReport = (db, projectId, month) => resourceMonthReport(db, 'EQUIPMENT', projectId, month);
const employeeMonthReport = (db, projectId, month) => resourceMonthReport(db, 'EMPLOYEE', projectId, month);

// ----------------------------------------------------------------------------
// Espelho no cadastro: obra, datas e status atuais seguem as movimentações
// ----------------------------------------------------------------------------
function recomputeMirror(db, resourceType, resourceId) {
  const row = db.prepare(`SELECT * FROM ${TABLE[resourceType]} WHERE id = ?`).get(resourceId);
  if (!row) return;
  const movs = movementsOf(db, resourceType, [Number(resourceId)]).get(Number(resourceId)) || [];
  const tl = buildTimeline(resourceType, movs);
  if (tl.hasAlloc && tl.intervals.length) {
    const last = tl.intervals[tl.intervals.length - 1];
    const startCol = resourceType === 'EMPLOYEE' ? 'start_date' : 'mobilized_at';
    const endCol = resourceType === 'EMPLOYEE' ? 'end_date' : 'demobilized_at';
    db.prepare(`UPDATE ${TABLE[resourceType]} SET project_id = ?, ${startCol} = ?, ${endCol} = ? WHERE id = ?`).run(
      last.project_id,
      last.from || '',
      last.to ? addDays(last.to, -1) : '',
      resourceId
    );
  }
  if (resourceType === 'EQUIPMENT' && tl.statusEvents.length) {
    const ctx = makeContext(db);
    const sit = equipmentSituation({ row, timeline: tl }, todayISO(), ctx);
    if (sit.status_code && sit.status_code !== row.status) db.prepare('UPDATE equipments SET status = ? WHERE id = ?').run(sit.status_code, resourceId);
  }
}

// ----------------------------------------------------------------------------
// Gravação de movimentações
// ----------------------------------------------------------------------------
const projectsOfMovement = (m) => [m.from_project_id, m.to_project_id].filter(Boolean).map(Number);

// Valida e grava uma movimentação. Devolve { movement } ou { status, error }.
function addMovement(db, resourceType, resourceId, input, { user, source = 'MANUAL', canAccess = () => true } = {}) {
  if (!RESOURCE_TYPES.includes(resourceType)) return { status: 400, error: 'Tipo de recurso inválido.' };
  const row = db.prepare(`SELECT * FROM ${TABLE[resourceType]} WHERE id = ?`).get(resourceId);
  if (!row) return { status: 404, error: 'Cadastro não encontrado.' };
  const def = typeDef(resourceType, input.movement_type);
  if (!def) return { status: 400, error: 'Tipo de movimentação inválido.' };
  const date = String(input.effective_date || '');
  if (!isDate(date)) return { status: 400, error: 'Informe a data efetiva (AAAA-MM-DD).' };
  const ctx = makeContext(db);
  const existing = movementsOf(db, resourceType, [Number(resourceId)]).get(Number(resourceId)) || [];
  const before = buildTimeline(resourceType, existing, ctx.projectName);

  let from = input.from_project_id ? Number(input.from_project_id) : null;
  let to = input.to_project_id ? Number(input.to_project_id) : null;
  let statusCode = String(input.status_code || '');

  if (def.kind === 'ALLOC') {
    // Origem não informada: é a obra onde o recurso está na data (ou, sem histórico, a obra do cadastro).
    if (def.from && !from) {
      const iv = before.hasAlloc ? allocationAt(before, date) : null;
      from = iv ? iv.project_id : !before.hasAlloc && row.project_id ? Number(row.project_id) : null;
      if (!from) return { status: 400, error: 'Informe a obra de origem: o recurso não está em nenhuma obra nesta data.' };
    }
    if (!def.from) from = null;
    if (def.to === true && !to) return { status: 400, error: 'Informe a obra de destino.' };
    if (def.to === false) to = null;
    if (input.movement_type === 'DEVOLUCAO' && !to) {
      // Devolução volta para a obra que emprestou, quando o empréstimo está registrado.
      const loan = sortMovements(existing.filter((m) => !m.cancelled_at && m.movement_type === 'EMPRESTIMO' && Number(m.to_project_id) === from && m.effective_date <= date)).pop();
      if (loan) to = Number(loan.from_project_id);
    }
    for (const p of [from, to].filter(Boolean)) {
      if (!ctx.projects.has(p)) return { status: 400, error: 'Obra informada não existe.' };
    }
    statusCode = '';
  } else {
    const wanted = input.movement_type === 'MANUTENCAO' ? UNAVAILABLE_BEHAVIORS : AVAILABLE_BEHAVIORS;
    if (!statusCode) {
      const pick = [...ctx.statusBy.values()].find((s) => s.behavior === wanted[0]) || [...ctx.statusBy.values()].find((s) => wanted.includes(s.behavior));
      statusCode = pick ? pick.code : '';
    }
    if (!wanted.includes(ctx.statusBehavior(statusCode))) {
      return { status: 400, error: `O status "${ctx.statusLabel(statusCode) || statusCode}" não combina com ${def.label.toLowerCase()} (veja Configurações › Campos de Equipamentos).` };
    }
    const iv = before.hasAlloc ? allocationAt(before, date) : null;
    from = iv ? iv.project_id : !before.hasAlloc && row.project_id ? Number(row.project_id) : null;
    to = null;
  }

  // Permissão: o usuário precisa ter acesso a todas as obras envolvidas.
  const involved = [from, to].filter(Boolean);
  if (!involved.length && def.kind === 'STATUS' && row.project_id) involved.push(Number(row.project_id));
  if (involved.some((p) => !canAccess(p))) return { status: 403, error: 'Sem permissão em uma das obras desta movimentação.' };

  const candidate = { id: Number.MAX_SAFE_INTEGER, movement_type: def.key, effective_date: date, from_project_id: from, to_project_id: to, status_code: statusCode, cancelled_at: '' };
  const after = buildTimeline(resourceType, [...existing, candidate], ctx.projectName);
  if (after.error) return { status: 409, error: after.error.message };

  const info = db
    .prepare(`
      INSERT INTO resource_movements (resource_type, resource_id, movement_type, effective_date, from_project_id, to_project_id, status_code, notes, source, created_by, created_by_name)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `)
    .run(resourceType, Number(resourceId), def.key, date, from, to, statusCode, String(input.notes || '').trim(), source, user?.id || null, user?.name || '');
  recomputeMirror(db, resourceType, resourceId);
  return { movement: db.prepare('SELECT * FROM resource_movements WHERE id = ?').get(Number(info.lastInsertRowid)), projects: involved };
}

function cancelMovement(db, movementId, { user, reason, canAccess = () => true }) {
  const m = db.prepare('SELECT * FROM resource_movements WHERE id = ?').get(Number(movementId));
  if (!m) return { status: 404, error: 'Movimentação não encontrada.' };
  if (m.cancelled_at) return { status: 409, error: 'Esta movimentação já foi cancelada.' };
  if (!String(reason || '').trim()) return { status: 400, error: 'Informe o motivo do cancelamento.' };
  if (projectsOfMovement(m).some((p) => !canAccess(p))) return { status: 403, error: 'Sem permissão em uma das obras desta movimentação.' };
  const ctx = makeContext(db);
  const all = movementsOf(db, m.resource_type, [m.resource_id]).get(m.resource_id) || [];
  const after = buildTimeline(m.resource_type, all.map((x) => (x.id === m.id ? { ...x, cancelled_at: 'x' } : x)), ctx.projectName);
  if (after.error) return { status: 409, error: `Cancelar esta movimentação deixa o histórico inconsistente: ${after.error.message}` };
  db.prepare('UPDATE resource_movements SET cancelled_at = ?, cancelled_by_name = ?, cancel_reason = ? WHERE id = ?').run(
    new Date().toISOString(),
    user?.name || '',
    String(reason).trim(),
    m.id
  );
  recomputeMirror(db, m.resource_type, m.resource_id);
  return { movement: db.prepare('SELECT * FROM resource_movements WHERE id = ?').get(m.id), projects: projectsOfMovement(m) };
}

// Alteração feita pelo formulário do cadastro ou pela importação: transforma a mudança de obra,
// de datas e de status em movimentações, para o histórico não ser sobrescrito.
// before = null para cadastro novo. opts.date = data efetiva da mudança de obra/status (padrão: hoje).
// Devolve { error, status } ou { created: [...] }. Não grava nada se houver erro.
function planCadastroChange(db, resourceType, before, after, opts = {}) {
  const isEmp = resourceType === 'EMPLOYEE';
  const startCol = isEmp ? 'start_date' : 'mobilized_at';
  const endCol = isEmp ? 'end_date' : 'demobilized_at';
  const plan = [];
  const id = after.id;
  const existing = id ? movementsOf(db, resourceType, [Number(id)]).get(Number(id)) || [] : [];
  const tl = buildTimeline(resourceType, existing);
  const changeDate = isDate(opts.date) ? opts.date : todayISO();
  const pidBefore = before?.project_id ? Number(before.project_id) : null;
  const pidAfter = after.project_id ? Number(after.project_id) : null;

  if (!tl.hasAlloc) {
    if (pidBefore && pidAfter && pidBefore !== pidAfter && isDate(opts.date)) {
      // Cadastro antigo sem datas trocando de obra, com data informada: guarda a obra anterior.
      plan.push({ movement_type: 'TRANSFERENCIA', effective_date: changeDate, from_project_id: pidBefore, to_project_id: pidAfter, notes: opts.notes || '' });
    } else if (pidAfter && isDate(after[startCol])) {
      plan.push({ movement_type: 'ENTRADA', effective_date: after[startCol], to_project_id: pidAfter, notes: opts.notes || 'Data de entrada do cadastro' });
      if (isDate(after[endCol]) && after[endCol] >= after[startCol]) {
        plan.push({ movement_type: 'SAIDA', effective_date: addDays(after[endCol], 1), from_project_id: pidAfter, notes: 'Dia seguinte à data de fim do cadastro' });
      }
    }
  } else {
    const last = tl.intervals[tl.intervals.length - 1];
    const projectChanged = pidAfter !== (last ? last.project_id : null) && pidAfter !== pidBefore;
    if (projectChanged) {
      const open = last && !last.to ? last.project_id : null;
      if (open && pidAfter) plan.push({ movement_type: 'TRANSFERENCIA', effective_date: changeDate, from_project_id: open, to_project_id: pidAfter, notes: opts.notes || '' });
      else if (open && !pidAfter) plan.push({ movement_type: 'SAIDA', effective_date: changeDate, from_project_id: open, notes: opts.notes || '' });
      else if (!open && pidAfter) plan.push({ movement_type: 'ENTRADA', effective_date: changeDate, to_project_id: pidAfter, notes: opts.notes || '' });
    } else {
      const curStart = last?.from || '';
      const curEnd = last?.to ? addDays(last.to, -1) : '';
      const newStart = after[startCol] === undefined ? curStart : after[startCol] || '';
      const newEnd = after[endCol] === undefined ? curEnd : after[endCol] || '';
      if (newEnd && !curEnd && last && !last.to && newStart === curStart) {
        plan.push({ movement_type: 'SAIDA', effective_date: addDays(newEnd, 1), from_project_id: last.project_id, notes: opts.notes || 'Data de fim informada no cadastro' });
      } else if (newStart !== curStart || newEnd !== curEnd) {
        return {
          status: 409,
          error: 'As datas de entrada e saída deste cadastro vêm das movimentações. Para corrigir, use o botão Movimentações (registre ou cancele a movimentação).'
        };
      }
    }
  }

  if (!isEmp && before && after.status && after.status !== before.status) {
    const ctx = makeContext(db);
    const wasUnavailable = UNAVAILABLE_BEHAVIORS.includes(ctx.statusBehavior(before.status));
    const isUnavailable = UNAVAILABLE_BEHAVIORS.includes(ctx.statusBehavior(after.status));
    if (wasUnavailable !== isUnavailable) {
      // Sem parada registrada antes, o status antigo do cadastro não tem data: a mudança vale a partir da data informada.
      if (!(tl.statusEvents.length === 0 && wasUnavailable)) {
        plan.push({ movement_type: isUnavailable ? 'MANUTENCAO' : 'RETORNO_OPERACAO', effective_date: changeDate, status_code: after.status, notes: opts.notes || '' });
      }
    }
  }
  return { plan };
}

function applyPlan(db, resourceType, resourceId, plan, { user, source, canAccess }) {
  const created = [];
  const projects = new Set();
  for (const p of plan) {
    const r = addMovement(db, resourceType, resourceId, p, { user, source, canAccess });
    if (r.error) return { ...r, created };
    created.push(r.movement);
    for (const id of r.projects || []) projects.add(id);
  }
  return { created, projects: [...projects] };
}

// Lista de movimentações de um recurso para a tela de histórico.
function movementHistory(db, resourceType, resourceId, canAccess = () => true) {
  const ctx = makeContext(db);
  const movs = movementsOf(db, resourceType, [Number(resourceId)]).get(Number(resourceId)) || [];
  const tl = buildTimeline(resourceType, movs, ctx.projectName);
  const name = (id) => (!id ? '' : canAccess(id) ? ctx.projectName(id) : 'Outra obra (sem acesso)');
  return {
    movements: sortMovements(movs).map((m) => ({
      ...m,
      type_label: typeDef(resourceType, m.movement_type)?.label || m.movement_type,
      from_project_name: name(m.from_project_id),
      to_project_name: name(m.to_project_id),
      status_label: m.status_code ? ctx.statusLabel(m.status_code) : ''
    })),
    intervals: tl.intervals.map((iv) => ({
      project_id: iv.project_id,
      project_name: name(iv.project_id),
      from: iv.from,
      last_day: iv.to ? addDays(iv.to, -1) : '',
      unknown_start: iv.unknown_start
    })),
    history_incomplete: !tl.hasAlloc || tl.intervals.some((iv) => iv.unknown_start),
    types: MOVEMENT_TYPES[resourceType]
  };
}

module.exports = {
  MOVEMENT_TYPES,
  RESOURCE_TYPES,
  TABLE,
  addDays,
  isDate,
  ensureResourceMovements,
  migrateLegacyPeriods,
  buildTimeline,
  resourcesAt,
  resourcesSignature,
  equipmentMonthReport,
  employeeMonthReport,
  resourceMonthReport,
  addMovement,
  cancelMovement,
  planCadastroChange,
  applyPlan,
  recomputeMirror,
  movementHistory,
  movementsOf
};
