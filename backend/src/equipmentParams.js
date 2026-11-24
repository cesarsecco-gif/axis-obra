// Categorias e status operacionais de equipamentos (Módulo 5), gerenciados em Configurações.
//
// Cada opção tem um código fixo (gravado no equipamento) e um nome que pode ser editado.
// Os status têm um "comportamento", que diz como o sistema os trata no painel e no RDO:
//   OPERACAO     conta como em operação (painel, custo diário e efetivo do RDO sem data de mobilização)
//   DISPONIVEL   parado / no almoxarifado
//   MANUTENCAO   em manutenção (cartão Em Manutenção e aviso do RDO)
//   INDISPONIVEL bloqueado (sai do RDO de hoje em diante e dos alertas de manutenção)

const GROUPS = ['CATEGORY', 'STATUS'];
const BEHAVIORS = ['OPERACAO', 'DISPONIVEL', 'MANUTENCAO', 'INDISPONIVEL'];
const COLORS = ['blue', 'sky', 'indigo', 'emerald', 'amber', 'orange', 'rose', 'purple', 'slate'];

const DEFAULTS = {
  CATEGORY: [
    { code: 'PESADO', label: 'Linha Amarela / Pesado (Escavadeira, Compactador)', color: 'amber', aliases: ['pesado', 'linha amarela'] },
    { code: 'ELEVACAO', label: 'Transporte Vertical (Grua, Cremalheira, Plataforma)', color: 'indigo', aliases: ['elevacao', 'transporte vertical'] },
    { code: 'CONCRETAGEM', label: 'Concretagem (Betoneira, Vibrador, Bomba)', color: 'slate', aliases: ['concretagem'] },
    { code: 'ELETRICO', label: 'Ferramental Elétrico / Gerador / Solda', color: 'orange', aliases: ['eletrico', 'ferramental'] },
    { code: 'ANDAIME_ESCORAMENTO', label: 'Andaimes / Escoramento Metálico', color: 'sky', aliases: ['andaime', 'andaimes', 'escoramento'] },
    { code: 'MEDICAO', label: 'Topografia e Medição (Estação Total, Nível Laser)', color: 'purple', aliases: ['medicao', 'topografia'] },
    { code: 'SEGURANCA', label: 'Proteção Coletiva (EPC / Linha de Vida)', color: 'rose', aliases: ['seguranca', 'epc', 'protecao coletiva'] },
    { code: 'OUTROS', label: 'Outros Equipamentos', color: 'slate', aliases: ['outros', 'outro'] }
  ],
  STATUS: [
    { code: 'OPERACIONAL', label: 'Em Operação', color: 'emerald', behavior: 'OPERACAO', aliases: ['operacional', 'operacao', 'em operacao'] },
    { code: 'DISPONIVEL', label: 'Disponível (Almoxarifado)', color: 'sky', behavior: 'DISPONIVEL', aliases: ['disponivel'] },
    { code: 'EM_MANUTENCAO', label: 'Em Manutenção', color: 'amber', behavior: 'MANUTENCAO', aliases: ['manutencao'] },
    { code: 'INDISPONIVEL', label: 'Indisponível / Bloqueado', color: 'rose', behavior: 'INDISPONIVEL', aliases: ['indisponivel', 'bloqueado'] }
  ]
};

// ----------------------------------------------------------------------------
// Comparação de textos (para achar digitações parecidas)
// ----------------------------------------------------------------------------
const stripAccents = (s) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '');
// "Caminhão  Basculante" -> "caminhao basculante"
const normText = (s) =>
  stripAccents(s)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
// Chave de igualdade: ignora acentos, maiúsculas, espaços e pontuação
const normKey = (s) => normText(s).replace(/ /g, '');

function levenshtein(a, b) {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[b.length];
}

// Nota de 0 a 1. Compara também com as palavras em outra ordem ("Pipa Caminhão" x "Caminhão Pipa").
function similarity(a, b) {
  const x = normText(a);
  const y = normText(b);
  if (!x || !y) return 0;
  const score = (p, q) => {
    const s = p.replace(/ /g, '');
    const t = q.replace(/ /g, '');
    return 1 - levenshtein(s, t) / Math.max(s.length, t.length);
  };
  const sorted = (s) => s.split(' ').sort().join(' ');
  return Math.max(score(x, y), score(sorted(x), sorted(y)));
}

// Parecido = nota a partir de 0,75 em textos com 5 letras ou mais (evita "POLO" x "ROLO").
const SIMILAR_MIN = 0.75;
function isSimilar(a, b) {
  const len = Math.max(normKey(a).length, normKey(b).length);
  return len >= 5 && similarity(a, b) >= SIMILAR_MIN;
}

// Textos de uma opção que valem como o mesmo valor: código, nome, nome sem o parêntese e apelidos.
function optionNames(opt) {
  const names = [opt.code, String(opt.code).replace(/_/g, ' '), opt.label, String(opt.label).split(' (')[0], ...(opt.aliases || [])];
  return [...new Set(names.filter(Boolean))];
}

// Opção cadastrada com exatamente o mesmo valor (sem contar acentos, maiúsculas e espaços).
function findExact(options, value) {
  const k = normKey(value);
  if (!k) return null;
  return options.find((o) => optionNames(o).some((n) => normKey(n) === k)) || null;
}

// Opções cadastradas parecidas, da mais parecida para a menos.
function findSimilar(options, value) {
  const out = [];
  for (const o of options) {
    let best = 0;
    for (const n of optionNames(o)) if (isSimilar(value, n)) best = Math.max(best, similarity(value, n));
    if (best > 0) out.push({ option: o, score: best });
  }
  return out.sort((a, b) => b.score - a.score);
}

const makeCode = (label) =>
  stripAccents(label)
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 60) || 'OPCAO';

// ----------------------------------------------------------------------------
// Banco
// ----------------------------------------------------------------------------
const parseRow = (r) => {
  let aliases = [];
  try {
    aliases = JSON.parse(r.aliases || '[]');
  } catch {
    aliases = [];
  }
  return { ...r, aliases };
};

function listParams(db, group) {
  const rows = group
    ? db.prepare('SELECT * FROM equipment_params WHERE group_key = ? ORDER BY sort_order ASC, id ASC').all(group)
    : db.prepare('SELECT * FROM equipment_params ORDER BY group_key ASC, sort_order ASC, id ASC').all();
  return rows.map(parseRow);
}

const fieldOfGroup = (group) => (group === 'CATEGORY' ? 'category' : 'status');

function uniqueCode(db, group, label) {
  const base = makeCode(label);
  let code = base;
  for (let i = 2; db.prepare('SELECT 1 FROM equipment_params WHERE group_key = ? AND code = ?').get(group, code); i++) code = `${base}_${i}`;
  return code;
}

function insertParam(db, group, { label, color, behavior, aliases, code }) {
  const finalCode = code || uniqueCode(db, group, label);
  const max = db.prepare('SELECT MAX(sort_order) AS m FROM equipment_params WHERE group_key = ?').get(group).m || 0;
  const info = db
    .prepare('INSERT INTO equipment_params (group_key, code, label, color, behavior, aliases, sort_order) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(
      group,
      finalCode,
      String(label).trim(),
      COLORS.includes(color) ? color : 'slate',
      group === 'STATUS' ? (BEHAVIORS.includes(behavior) ? behavior : 'DISPONIVEL') : '',
      JSON.stringify(aliases || []),
      max + 1
    );
  return parseRow(db.prepare('SELECT * FROM equipment_params WHERE id = ?').get(Number(info.lastInsertRowid)));
}

function ensureEquipmentParams(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS equipment_params (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      group_key TEXT NOT NULL,
      code TEXT NOT NULL,
      label TEXT NOT NULL,
      color TEXT DEFAULT 'slate',
      behavior TEXT DEFAULT '',
      aliases TEXT DEFAULT '[]',
      sort_order INTEGER DEFAULT 0,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      UNIQUE (group_key, code)
    );
  `);
  for (const group of GROUPS) {
    const count = db.prepare('SELECT COUNT(*) AS c FROM equipment_params WHERE group_key = ?').get(group).c;
    if (count === 0) DEFAULTS[group].forEach((d) => insertParam(db, group, d));
    // Valores já gravados em equipamentos que não estão na lista viram opções (nada fica sem nome)
    const field = fieldOfGroup(group);
    const used = db.prepare(`SELECT DISTINCT ${field} AS v FROM equipments WHERE COALESCE(TRIM(${field}), '') <> ''`).all();
    for (const { v } of used) {
      if (!db.prepare('SELECT 1 FROM equipment_params WHERE group_key = ? AND code = ?').get(group, v)) {
        insertParam(db, group, { code: v, label: String(v).replace(/_/g, ' '), behavior: 'DISPONIVEL' });
      }
    }
  }
}

// Códigos de status com um comportamento (ex.: todos os que contam como "em operação").
function statusCodes(db, behavior) {
  const codes = db
    .prepare("SELECT code FROM equipment_params WHERE group_key = 'STATUS' AND behavior = ?")
    .all(behavior)
    .map((r) => r.code);
  return codes.length ? codes : ['__nenhum__'];
}

function labelOf(db, group, code) {
  const row = db.prepare('SELECT label FROM equipment_params WHERE group_key = ? AND code = ?').get(group, code);
  return row ? row.label : code;
}

// ----------------------------------------------------------------------------
// Rotas de Configurações
// ----------------------------------------------------------------------------
function registerEquipmentParamRoutes(app, { db, authenticate }) {
  const usage = (group) => {
    const field = fieldOfGroup(group);
    const map = new Map();
    for (const r of db.prepare(`SELECT ${field} AS v, COUNT(*) AS c FROM equipments GROUP BY ${field}`).all()) map.set(r.v, r.c);
    return map;
  };
  const withUsage = (rows) => {
    const maps = { CATEGORY: usage('CATEGORY'), STATUS: usage('STATUS') };
    return rows.map((r) => ({ ...r, usage_count: maps[r.group_key].get(r.code) || 0 }));
  };
  const badGroup = (g) => !GROUPS.includes(String(g || '').toUpperCase());

  app.get('/api/equipment-params', authenticate, (req, res) => {
    const group = req.query.group ? String(req.query.group).toUpperCase() : null;
    if (group && badGroup(group)) return res.status(400).json({ error: 'Grupo inválido.' });
    res.json(withUsage(listParams(db, group)));
  });

  const sameNameExists = (group, label, exceptId) =>
    listParams(db, group).find((o) => o.id !== exceptId && normKey(o.label) === normKey(label));

  app.post('/api/equipment-params', authenticate, (req, res) => {
    const group = String(req.body.group_key || '').toUpperCase();
    const label = String(req.body.label || '').trim();
    if (badGroup(group)) return res.status(400).json({ error: 'Grupo inválido.' });
    if (!label) return res.status(400).json({ error: 'Informe o nome da opção.' });
    const dup = sameNameExists(group, label);
    if (dup) return res.status(400).json({ error: `Já existe a opção "${dup.label}".` });
    const created = insertParam(db, group, { label, color: req.body.color, behavior: req.body.behavior });
    res.status(201).json({ ...created, usage_count: 0 });
  });

  app.put('/api/equipment-params/:id', authenticate, (req, res) => {
    const id = Number(req.params.id);
    const existing = db.prepare('SELECT * FROM equipment_params WHERE id = ?').get(id);
    if (!existing) return res.status(404).json({ error: 'Opção não encontrada.' });
    const label = String(req.body.label ?? existing.label).trim();
    if (!label) return res.status(400).json({ error: 'O nome da opção não pode ficar vazio.' });
    const dup = sameNameExists(existing.group_key, label, id);
    if (dup) return res.status(400).json({ error: `Já existe a opção "${dup.label}".` });
    const color = COLORS.includes(req.body.color) ? req.body.color : existing.color;
    const behavior =
      existing.group_key === 'STATUS' && BEHAVIORS.includes(req.body.behavior) ? req.body.behavior : existing.behavior;
    db.prepare('UPDATE equipment_params SET label = ?, color = ?, behavior = ? WHERE id = ?').run(label, color, behavior, id);
    res.json(withUsage([parseRow(db.prepare('SELECT * FROM equipment_params WHERE id = ?').get(id))])[0]);
  });

  // Excluir. Se houver equipamentos usando a opção, exige ?replace_with=<id> para movê-los antes.
  app.delete('/api/equipment-params/:id', authenticate, (req, res) => {
    const id = Number(req.params.id);
    const existing = db.prepare('SELECT * FROM equipment_params WHERE id = ?').get(id);
    if (!existing) return res.status(404).json({ error: 'Opção não encontrada.' });
    const field = fieldOfGroup(existing.group_key);
    const inUse = db.prepare(`SELECT COUNT(*) AS c FROM equipments WHERE ${field} = ?`).get(existing.code).c;
    const others = db.prepare('SELECT COUNT(*) AS c FROM equipment_params WHERE group_key = ? AND id <> ?').get(existing.group_key, id).c;
    if (others === 0) return res.status(400).json({ error: 'A lista precisa ter pelo menos uma opção.' });
    const replaceId = Number(req.query.replace_with) || null;
    let moved = 0;
    if (inUse > 0) {
      const target = replaceId && db.prepare('SELECT * FROM equipment_params WHERE id = ?').get(replaceId);
      if (!target || target.group_key !== existing.group_key || target.id === id) {
        return res.status(409).json({
          error: `"${existing.label}" está em ${inUse} equipamento(s). Escolha para qual opção eles vão antes de excluir.`,
          usage_count: inUse
        });
      }
      db.exec('BEGIN');
      try {
        moved = db.prepare(`UPDATE equipments SET ${field} = ? WHERE ${field} = ?`).run(target.code, existing.code).changes;
        // O nome antigo passa a ser apelido do destino: planilhas com o nome antigo continuam reconhecidas
        const aliases = parseRow(target).aliases;
        if (!aliases.some((a) => normKey(a) === normKey(existing.label))) aliases.push(existing.label);
        db.prepare('UPDATE equipment_params SET aliases = ? WHERE id = ?').run(JSON.stringify(aliases), target.id);
        db.prepare('DELETE FROM equipment_params WHERE id = ?').run(id);
        db.exec('COMMIT');
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
    } else {
      db.prepare('DELETE FROM equipment_params WHERE id = ?').run(id);
    }
    res.json({ success: true, moved });
  });
}

module.exports = {
  GROUPS,
  BEHAVIORS,
  DEFAULTS,
  ensureEquipmentParams,
  registerEquipmentParamRoutes,
  listParams,
  insertParam,
  statusCodes,
  labelOf,
  findExact,
  findSimilar,
  isSimilar,
  similarity,
  normKey,
  normText
};
