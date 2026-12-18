// Testes das movimentações de funcionários e equipamentos (histórico com vigência), da relação de
// recursos do RDO e do relatório mensal EQUIPAMENTOS E MÁQUINAS.
// Executar: npm test (na pasta backend) ou npm test (na raiz). Usa banco temporário.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const PORT = 4100 + Math.floor(Math.random() * 90);
const BASE = `http://127.0.0.1:${PORT}`;
let tmpDir;
let server;
let serverLog = '';

async function api(pathname, { method = 'GET', token, body } = {}) {
  const res = await fetch(BASE + pathname, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

async function login(email, password = '123456') {
  const { status, data } = await api('/api/auth/login', { method: 'POST', body: { email, password } });
  assert.equal(status, 200, `login de ${email} falhou: ${JSON.stringify(data)}`);
  return data.token;
}

before(async () => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'axis-obra-mov-'));
  fs.mkdirSync(path.join(tmpDir, 'uploads'));
  server = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], {
    env: { ...process.env, PORT: String(PORT), NODE_ENV: 'test', DATA_DIR: tmpDir, UPLOADS_DIR: path.join(tmpDir, 'uploads'), SMTP_HOST: '' },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  server.stdout.on('data', (d) => (serverLog += d.toString()));
  server.stderr.on('data', (d) => (serverLog += d.toString()));
  for (let i = 0; i < 100; i++) {
    try {
      const res = await fetch(`${BASE}/api/health`);
      if (res.ok) return;
    } catch {
      /* aguardando */
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`Servidor não iniciou:\n${serverLog}`);
});

after(async () => {
  if (server) {
    const exitPromise = new Promise((resolve) => server.once('exit', resolve));
    server.kill();
    await Promise.race([exitPromise, new Promise((r) => setTimeout(r, 2000))]);
  }
  if (tmpDir) {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    } catch {
      /* ignora */
    }
  }
});

let seq = 0;
async function newProject(admin, label) {
  seq++;
  const r = await api('/api/projects', {
    method: 'POST',
    token: admin,
    body: { code: `MOV-${label}-${seq}`, name: `Obra ${label}`, client: 'Cliente', address: 'Rua 1', city: 'Maringá', state: 'PR' }
  });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  return r.data.id;
}
async function newEmployee(admin, body) {
  seq++;
  const cpfBase = String(100000000 + seq * 7919).slice(0, 9);
  // CPF válido a partir dos 9 primeiros dígitos
  const digits = cpfBase.split('').map(Number);
  const dv = (arr) => {
    const sum = arr.reduce((acc, d, i) => acc + d * (arr.length + 1 - i), 0);
    const r = (sum * 10) % 11;
    return r === 10 ? 0 : r;
  };
  digits.push(dv(digits));
  digits.push(dv(digits));
  const r = await api('/api/employees', { method: 'POST', token: admin, body: { name: `Func ${seq}`, cpf: digits.join(''), role: 'Pedreiro', ...body } });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  return r.data;
}
async function newEquipment(admin, body) {
  seq++;
  const r = await api('/api/equipments', {
    method: 'POST',
    token: admin,
    body: { code: `EQ-MOV-${seq}`, name: `Rolo ${seq}`, category: 'PESADO', status: 'OPERACIONAL', ...body }
  });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  return r.data;
}
const move = (token, kind, id, body) => api(`/api/${kind}/${id}/movements`, { method: 'POST', token, body });
const day = (token, pid, date) => api(`/api/rdo/by-date?projectId=${pid}&date=${date}`, { token });
const hasEmp = (sheet, id) => sheet.data.resources.employees.some((e) => e.id === id);
const eqOf = (sheet, id) => sheet.data.resources.equipments.find((e) => e.id === id);
const report = (token, pid, month) => api(`/api/equipments/report?projectId=${pid}&month=${month}`, { token });
const empReport = (token, pid, month) => api(`/api/employees/report?projectId=${pid}&month=${month}`, { token });
const rowOf = (rep, id) => rep.data.report.rows.find((r) => r.equipment_id === id);

// Preenche todos os dias do mês (folha + precipitação) para poder fechar.
async function fillMonth(admin, pid, month) {
  const [y, m] = month.split('-').map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  for (let d = 1; d <= last; d++) {
    const date = `${month}-${String(d).padStart(2, '0')}`;
    const r = await api('/api/rdo', { method: 'POST', token: admin, body: { project_id: pid, rdo_date: date, precipitation_mm: 0 } });
    assert.equal(r.status, 200, JSON.stringify(r.data));
  }
}

test('1. funcionário transferido da obra A para a B: RDO antes continua em A, depois aparece em B', async () => {
  const admin = await login('cesarsecco@gmail.com');
  const A = await newProject(admin, 'A');
  const B = await newProject(admin, 'B');
  const emp = await newEmployee(admin, { project_id: A, start_date: '2026-03-02' });

  const t = await move(admin, 'employees', emp.id, { movement_type: 'TRANSFERENCIA', effective_date: '2026-03-16', to_project_id: B, notes: 'Reforço na obra B' });
  assert.equal(t.status, 201, JSON.stringify(t.data));
  assert.equal(t.data.movement.from_project_id, A, 'origem preenchida pela obra da data');

  assert.equal(hasEmp(await day(admin, A, '2026-03-15'), emp.id), true, 'último dia em A');
  assert.equal(hasEmp(await day(admin, A, '2026-03-16'), emp.id), false);
  assert.equal(hasEmp(await day(admin, B, '2026-03-15'), emp.id), false);
  const b16 = await day(admin, B, '2026-03-16');
  assert.equal(hasEmp(b16, emp.id), true);
  assert.ok(b16.data.resources.movements.some((m) => m.resource_id === emp.id && m.direction === 'IN' && m.notes === 'Reforço na obra B'));
  assert.ok((await day(admin, A, '2026-03-16')).data.resources.movements.some((m) => m.resource_id === emp.id && m.direction === 'OUT'));
  assert.ok(b16.data.resources.totals.employees_by_role.some((r) => r.label === 'Pedreiro'));

  // O cadastro acompanha (obra atual = B) e o histórico guarda os dois períodos e quem lançou.
  const hist = await api(`/api/employees/${emp.id}/movements`, { token: admin });
  assert.equal(hist.data.intervals.length, 2);
  assert.equal(hist.data.intervals[0].last_day, '2026-03-15');
  assert.equal(hist.data.movements.find((m) => m.movement_type === 'TRANSFERENCIA').created_by_name, 'Cesar Augusto Secco');
  const list = await api(`/api/employees?projectId=${B}`, { token: admin });
  assert.ok(list.data.some((e) => e.id === emp.id && e.start_date === '2026-03-16'));

  // Dupla alocação: entrar em A enquanto está em B é recusado; voltar à mesma obra também.
  const dup = await move(admin, 'employees', emp.id, { movement_type: 'ENTRADA', effective_date: '2026-03-20', to_project_id: A });
  assert.equal(dup.status, 409);
  const same = await move(admin, 'employees', emp.id, { movement_type: 'ENTRADA', effective_date: '2026-03-20', to_project_id: B });
  assert.equal(same.status, 409);
  // Retroativo que deixaria uma movimentação posterior inconsistente também é recusado.
  const retro = await move(admin, 'employees', emp.id, { movement_type: 'SAIDA', effective_date: '2026-03-10', from_project_id: A });
  assert.equal(retro.status, 409);
});

test('2. equipamento em operação, em manutenção por um período e de volta à operação', async () => {
  const admin = await login('cesarsecco@gmail.com');
  const P = await newProject(admin, 'MAN');
  const eq = await newEquipment(admin, { project_id: P, mobilized_at: '2026-04-01' });
  const m1 = await move(admin, 'equipments', eq.id, { movement_type: 'MANUTENCAO', effective_date: '2026-04-10', status_code: 'EM_MANUTENCAO', notes: 'Troca de rolamento' });
  assert.equal(m1.status, 201, JSON.stringify(m1.data));
  const m2 = await move(admin, 'equipments', eq.id, { movement_type: 'RETORNO_OPERACAO', effective_date: '2026-04-15' });
  assert.equal(m2.status, 201, JSON.stringify(m2.data));
  // Status que não combina com o tipo é recusado (usa os comportamentos de Configurações).
  const wrong = await move(admin, 'equipments', eq.id, { movement_type: 'MANUTENCAO', effective_date: '2026-04-20', status_code: 'OPERACIONAL' });
  assert.equal(wrong.status, 400);

  const d9 = await day(admin, P, '2026-04-09');
  const d10 = await day(admin, P, '2026-04-10');
  const d14 = await day(admin, P, '2026-04-14');
  const d15 = await day(admin, P, '2026-04-15');
  assert.equal(eqOf(d9, eq.id).available, true);
  assert.equal(eqOf(d10, eq.id).available, false, 'manutenção não tira da obra, só torna indisponível');
  assert.equal(eqOf(d14, eq.id).status_label, 'Em Manutenção');
  assert.equal(eqOf(d15, eq.id).available, true);
  assert.equal(d10.data.equipment_count, d9.data.equipment_count - 1);
  assert.equal(d10.data.resources.totals.equipments, d9.data.resources.totals.equipments);
  assert.ok(d10.data.resources.movements.some((m) => m.direction === 'STATUS' && m.notes === 'Troca de rolamento'));

  // Relatório de abril: veio em 01/04 (mobilizado), disponível no fim do mês.
  const rep = await report(admin, P, '2026-04');
  const row = rowOf(rep, eq.id);
  assert.deepEqual([row.anterior, row.atual, row.mobilizado, row.desmobilizado], [false, true, true, false]);
  assert.ok(row.notes.some((n) => n.includes('manutenção')));
});

test('3. equipamento emprestado por outra obra, mobilizado na obra atual e depois devolvido', async () => {
  const admin = await login('cesarsecco@gmail.com');
  const dona = await newProject(admin, 'DONA');
  const atual = await newProject(admin, 'ATUAL');
  const eq = await newEquipment(admin, { project_id: dona, mobilized_at: '2026-02-01' });
  const emp = await move(admin, 'equipments', eq.id, { movement_type: 'EMPRESTIMO', effective_date: '2026-03-05', to_project_id: atual });
  assert.equal(emp.status, 201, JSON.stringify(emp.data));
  const dev = await move(admin, 'equipments', eq.id, { movement_type: 'DEVOLUCAO', effective_date: '2026-03-25' });
  assert.equal(dev.status, 201, JSON.stringify(dev.data));
  assert.equal(dev.data.movement.to_project_id, dona, 'devolução volta para a obra que emprestou');

  assert.ok(eqOf(await day(admin, atual, '2026-03-10'), eq.id));
  assert.equal(eqOf(await day(admin, dona, '2026-03-10'), eq.id), undefined, 'não conta nas duas obras');
  assert.ok(eqOf(await day(admin, dona, '2026-03-25'), eq.id));
  assert.equal(eqOf(await day(admin, atual, '2026-03-25'), eq.id), undefined);

  const rAtual = rowOf(await report(admin, atual, '2026-03'), eq.id);
  assert.deepEqual([rAtual.anterior, rAtual.atual, rAtual.mobilizado, rAtual.desmobilizado], [false, false, true, true]);
  const rDona = rowOf(await report(admin, dona, '2026-03'), eq.id);
  assert.deepEqual([rDona.anterior, rDona.atual, rDona.mobilizado, rDona.desmobilizado], [true, true, true, true]);
});

test('4 e 5. limites no primeiro/último dia do mês e entrada e saída no mesmo mês', async () => {
  const admin = await login('cesarsecco@gmail.com');
  const P = await newProject(admin, 'LIM');
  // Entra exatamente no dia 1º de maio
  const entra1 = await newEquipment(admin, { project_id: P, mobilized_at: '2026-05-01' });
  // Último dia na obra = 30/04 (desmobilização cadastrada em 30/04 -> saída efetiva em 01/05)
  const sai30 = await newEquipment(admin, { project_id: P, mobilized_at: '2026-03-10', demobilized_at: '2026-04-30' });
  // Entra e sai em junho
  const mesmoMes = await newEquipment(admin, { project_id: P, mobilized_at: '2026-06-05', demobilized_at: '2026-06-19' });
  // Funcionário com último dia em 31/05
  const emp = await newEmployee(admin, { project_id: P, start_date: '2026-05-01', end_date: '2026-05-31' });

  assert.equal(eqOf(await day(admin, P, '2026-04-30'), entra1.id), undefined);
  assert.ok(eqOf(await day(admin, P, '2026-05-01'), entra1.id));
  assert.ok(eqOf(await day(admin, P, '2026-04-30'), sai30.id), 'conta no último dia');
  assert.equal(eqOf(await day(admin, P, '2026-05-01'), sai30.id), undefined);
  assert.equal(hasEmp(await day(admin, P, '2026-05-31'), emp.id), true);
  assert.equal(hasEmp(await day(admin, P, '2026-06-01'), emp.id), false);
  assert.equal(hasEmp(await day(admin, P, '2026-04-30'), emp.id), false);

  const abr = await report(admin, P, '2026-04');
  assert.equal(rowOf(abr, entra1.id), undefined, 'ainda não estava na obra em abril');
  const a = rowOf(abr, sai30.id);
  assert.deepEqual([a.anterior, a.atual, a.mobilizado, a.desmobilizado], [true, true, false, false]);

  const mai = await report(admin, P, '2026-05');
  const e1 = rowOf(mai, entra1.id);
  assert.deepEqual([e1.anterior, e1.atual, e1.mobilizado, e1.desmobilizado], [false, true, true, false]);
  const s = rowOf(mai, sai30.id);
  assert.deepEqual([s.anterior, s.atual, s.mobilizado, s.desmobilizado], [true, false, false, true]);

  const jun = await report(admin, P, '2026-06');
  const mm = rowOf(jun, mesmoMes.id);
  assert.deepEqual([mm.anterior, mm.atual, mm.mobilizado, mm.desmobilizado], [false, false, true, true]);

  // 6. Todos e somente os relevantes: junho tem o que veio de maio e o que entrou e saiu; nada de outras obras.
  assert.deepEqual(jun.data.report.rows.map((r) => r.equipment_id).sort(), [entra1.id, mesmoMes.id].sort());
  assert.equal(rowOf(jun, sai30.id), undefined, 'saiu em maio, não entra em junho');
  assert.equal(jun.data.report.incomplete_count, 0);
});

test('6b. equipamento sem data de mobilização aparece como histórico incompleto, sem SIM/NÃO presumido', async () => {
  const admin = await login('cesarsecco@gmail.com');
  const P = await newProject(admin, 'INC');
  const eq = await newEquipment(admin, { project_id: P, mobilized_at: '' });
  const sheet = await day(admin, P, '2026-05-10');
  assert.equal(eqOf(sheet, eq.id).history_incomplete, true);
  const row = rowOf(await report(admin, P, '2026-05'), eq.id);
  assert.equal(row.incomplete, true);
  assert.equal(row.anterior, null);
  assert.equal(row.atual, null);
  const list = await api(`/api/equipments?projectId=${P}`, { token: admin });
  assert.equal(list.data.find((e) => e.id === eq.id).history_incomplete, true);

  // Manutenção num cadastro sem data: continua na obra (indisponível), não some da relação.
  const m = await move(admin, 'equipments', eq.id, { movement_type: 'MANUTENCAO', effective_date: '2026-05-12' });
  assert.equal(m.status, 201, JSON.stringify(m.data));
  const d13 = await day(admin, P, '2026-05-13');
  assert.equal(eqOf(d13, eq.id).available, false);
  assert.equal(eqOf(await day(admin, P, '2026-05-11'), eq.id).available, true);
});

test('7. RDO finalizado guarda a relação; mudança posterior não altera a emissão e gera aviso', async () => {
  const admin = await login('cesarsecco@gmail.com');
  const P = await newProject(admin, 'SNAP');
  const emp = await newEmployee(admin, { project_id: P, start_date: '2026-08-01' });
  const eq = await newEquipment(admin, { project_id: P, mobilized_at: '2026-08-01' });
  const fin = await api('/api/rdo', { method: 'POST', token: admin, body: { project_id: P, rdo_date: '2026-08-10', status: 'final' } });
  assert.equal(fin.status, 200, JSON.stringify(fin.data));
  assert.equal(fin.data.resources.frozen, true);
  const draft = await api('/api/rdo', { method: 'POST', token: admin, body: { project_id: P, rdo_date: '2026-08-11' } });
  assert.equal(draft.status, 200);

  // Depois da finalização: saída retroativa do funcionário e edição do cadastro do equipamento.
  const out = await move(admin, 'employees', emp.id, { movement_type: 'SAIDA', effective_date: '2026-08-05' });
  assert.equal(out.status, 201, JSON.stringify(out.data));
  assert.ok(out.data.warnings.some((w) => w.includes('finalizada')));
  await api(`/api/equipments/${eq.id}`, { method: 'PUT', token: admin, body: { ...eq, name: 'Nome novo' } });

  const frozen = await day(admin, P, '2026-08-10');
  assert.equal(frozen.data.resources.frozen, true);
  assert.equal(hasEmp(frozen, emp.id), true, 'folha finalizada mantém quem estava na emissão');
  assert.equal(eqOf(frozen, eq.id).name, `Rolo ${eq.code.replace('EQ-MOV-', '')}`);
  assert.equal(frozen.data.work_force_count, 1);
  assert.ok(frozen.data.pending_updates.some((u) => u.kind === 'recursos'));
  const live = await day(admin, P, '2026-08-11');
  assert.equal(hasEmp(live, emp.id), false, 'rascunho acompanha as movimentações');

  // Reabrir libera a relação atual; finalizar de novo congela a nova.
  await api('/api/rdo', { method: 'POST', token: admin, body: { project_id: P, rdo_date: '2026-08-10', status: 'draft', reopened_reason: 'Atualizar efetivo' } });
  const again = await api('/api/rdo', { method: 'POST', token: admin, body: { project_id: P, rdo_date: '2026-08-10', status: 'final' } });
  assert.equal(hasEmp({ data: again.data }, emp.id), false);
});

test('8 e 9. relatório Equipamentos e Máquinas fica no módulo Equipamentos e segue as movimentações, sem depender do RDO', async () => {
  const admin = await login('cesarsecco@gmail.com');
  const P = await newProject(admin, 'FECH');
  const Q = await newProject(admin, 'DEST');
  const month = '2026-09';
  const eq1 = await newEquipment(admin, { project_id: P, mobilized_at: '2026-08-15' });
  const eq2 = await newEquipment(admin, { project_id: P, mobilized_at: '2026-09-10' });

  // Sem nenhuma folha de RDO na obra: o relatório sai do mesmo jeito.
  const r0 = await report(admin, P, month);
  assert.equal(r0.status, 200, JSON.stringify(r0.data));
  assert.equal(r0.data.report.rows.length, 2);
  assert.deepEqual(['anterior', 'atual', 'mobilizado', 'desmobilizado'].map((k) => rowOf(r0, eq1.id)[k]), [true, true, false, false]);
  assert.deepEqual(['anterior', 'atual', 'mobilizado', 'desmobilizado'].map((k) => rowOf(r0, eq2.id)[k]), [false, true, true, false]);
  assert.equal(r0.data.project.id, P);

  // O fechamento do mês do RDO não leva mais o relatório de equipamentos.
  await fillMonth(admin, P, month);
  const check = await api(`/api/rdo/months?projectId=${P}&month=${month}`, { token: admin });
  assert.equal(check.data.equipment_report_rows, undefined);
  const close = await api('/api/rdo/months/close', { method: 'POST', token: admin, body: { project_id: P, month } });
  assert.equal(close.status, 201, JSON.stringify(close.data));
  const snap = await api(`/api/rdo/months/${close.data.closure.id}/snapshot`, { token: admin });
  assert.equal(snap.data.snapshot.equipment_report, undefined);
  assert.equal((await api(`/api/rdo/equipment-report?projectId=${P}&month=${month}`, { token: admin })).status, 404);

  // Transferência dentro do mês: saída na origem, entrada no destino.
  const t = await move(admin, 'equipments', eq1.id, { movement_type: 'TRANSFERENCIA', effective_date: '2026-09-20', to_project_id: Q });
  assert.equal(t.status, 201, JSON.stringify(t.data));
  const row1 = rowOf(await report(admin, P, month), eq1.id);
  assert.deepEqual([row1.anterior, row1.atual, row1.mobilizado, row1.desmobilizado], [true, false, false, true]);
  const dest = rowOf(await report(admin, Q, month), eq1.id);
  assert.deepEqual([dest.anterior, dest.atual, dest.mobilizado, dest.desmobilizado], [false, true, true, false]);
  assert.equal((await report(admin, P, '2026-13')).status, 400);
});

test('8b. relatório de funcionários fica no módulo Funcionários: entrada, saída e transferência no mês', async () => {
  const admin = await login('cesarsecco@gmail.com');
  const P = await newProject(admin, 'EMPREL');
  const Q = await newProject(admin, 'EMPDEST');
  const antigo = await newEmployee(admin, { project_id: P, start_date: '2026-06-10' });
  const novo = await newEmployee(admin, { project_id: P, start_date: '2026-07-05' });
  const saiu = await newEmployee(admin, { project_id: P, start_date: '2026-05-01' });
  const out = await move(admin, 'employees', saiu.id, { movement_type: 'SAIDA', effective_date: '2026-07-15' });
  assert.equal(out.status, 201, JSON.stringify(out.data));
  const tr = await move(admin, 'employees', antigo.id, { movement_type: 'TRANSFERENCIA', effective_date: '2026-08-01', to_project_id: Q });
  assert.equal(tr.status, 201, JSON.stringify(tr.data));

  const rep = await empReport(admin, P, '2026-07');
  assert.equal(rep.status, 200, JSON.stringify(rep.data));
  const row = (id) => rep.data.report.rows.find((r) => r.employee_id === id);
  const cols = (r) => [r.anterior, r.atual, r.mobilizado, r.desmobilizado];
  assert.deepEqual(cols(row(antigo.id)), [true, true, false, false], 'transferência em 01/08 não afeta julho');
  assert.deepEqual(cols(row(novo.id)), [false, true, true, false]);
  assert.deepEqual(cols(row(saiu.id)), [true, false, false, true]);
  assert.equal(row(novo.id).name, novo.name);
  assert.equal(row(novo.id).role, novo.role);

  const ago = await empReport(admin, Q, '2026-08');
  assert.deepEqual(cols(ago.data.report.rows.find((r) => r.employee_id === antigo.id)), [false, true, true, false]);
  const agoP = await empReport(admin, P, '2026-08');
  assert.equal(agoP.data.report.rows.some((r) => r.employee_id === saiu.id), false, 'quem saiu em julho não aparece em agosto');
  assert.deepEqual(cols(agoP.data.report.rows.find((r) => r.employee_id === antigo.id)), [true, false, false, true]);
});

test('10. usuário sem acesso à obra é bloqueado ao consultar e ao alterar os recursos dela', async () => {
  const admin = await login('cesarsecco@gmail.com');
  const enc = await login('joao@axisobra.com.br'); // vinculado somente à obra 1
  const Outra = await newProject(admin, 'SEMACESSO');
  const eq = await newEquipment(admin, { project_id: Outra, mobilized_at: '2026-03-01' });
  const emp = await newEmployee(admin, { project_id: Outra, start_date: '2026-03-01' });

  assert.equal((await api(`/api/equipments/${eq.id}/movements`, { token: enc })).status, 403);
  assert.equal((await api(`/api/employees/${emp.id}/movements`, { token: enc })).status, 403);
  assert.equal((await move(enc, 'equipments', eq.id, { movement_type: 'SAIDA', effective_date: '2026-03-10' })).status, 403);
  assert.equal((await move(enc, 'employees', emp.id, { movement_type: 'TRANSFERENCIA', effective_date: '2026-03-10', to_project_id: 1 })).status, 403);
  assert.equal((await day(enc, Outra, '2026-03-10')).status, 403);
  assert.equal((await report(enc, Outra, '2026-03')).status, 403);
  assert.equal((await empReport(enc, Outra, '2026-03')).status, 403);

  // Equipamento da obra 1 não pode ser levado para uma obra sem acesso, nem pela tela de cadastro.
  const mine = await newEquipment(admin, { project_id: 1, mobilized_at: '2026-03-01' });
  assert.equal((await move(enc, 'equipments', mine.id, { movement_type: 'TRANSFERENCIA', effective_date: '2026-03-10', to_project_id: Outra })).status, 403);
  const viaCadastro = await api(`/api/equipments/${mine.id}`, { method: 'PUT', token: enc, body: { ...mine, project_id: Outra, movement_date: '2026-03-10' } });
  assert.equal(viaCadastro.status, 403);
  // Com acesso, a mesma operação funciona.
  const ok = await move(enc, 'equipments', mine.id, { movement_type: 'SAIDA', effective_date: '2026-03-10', notes: 'Fim do contrato' });
  assert.equal(ok.status, 201, JSON.stringify(ok.data));

  // Cancelar exige motivo e preserva a movimentação no histórico.
  const semMotivo = await api(`/api/equipments/${mine.id}/movements/${ok.data.movement.id}/cancel`, { method: 'POST', token: enc, body: {} });
  assert.equal(semMotivo.status, 400);
  const cancel = await api(`/api/equipments/${mine.id}/movements/${ok.data.movement.id}/cancel`, { method: 'POST', token: enc, body: { reason: 'Lançado errado' } });
  assert.equal(cancel.status, 200);
  assert.ok(cancel.data.movements.some((m) => m.id === ok.data.movement.id && m.cancelled_at && m.cancel_reason === 'Lançado errado'));
  assert.ok(eqOf(await day(admin, 1, '2026-03-12'), mine.id), 'saída cancelada: voltou a contar');
});

test('cadastro: mudar a obra pelo formulário gera transferência com a data informada, sem perder o período anterior', async () => {
  const admin = await login('cesarsecco@gmail.com');
  const A = await newProject(admin, 'FA');
  const B = await newProject(admin, 'FB');
  const emp = await newEmployee(admin, { project_id: A, start_date: '2026-02-01' });
  const put = await api(`/api/employees/${emp.id}`, { method: 'PUT', token: admin, body: { ...emp, project_id: B, movement_date: '2026-02-20' } });
  assert.equal(put.status, 200, JSON.stringify(put.data));
  assert.equal(put.data.project_id, B);
  assert.equal(put.data.start_date, '2026-02-20');
  assert.equal(hasEmp(await day(admin, A, '2026-02-19'), emp.id), true);
  assert.equal(hasEmp(await day(admin, B, '2026-02-20'), emp.id), true);
  // Mudar só a data de início de quem já tem movimentações é feito pelas Movimentações.
  const dates = await api(`/api/employees/${emp.id}`, { method: 'PUT', token: admin, body: { ...put.data, start_date: '2026-02-25' } });
  assert.equal(dates.status, 409);
  // Informar a data de fim registra a saída no dia seguinte.
  const fim = await api(`/api/employees/${emp.id}`, { method: 'PUT', token: admin, body: { ...put.data, end_date: '2026-02-27' } });
  assert.equal(fim.status, 200, JSON.stringify(fim.data));
  assert.equal(hasEmp(await day(admin, B, '2026-02-27'), emp.id), true);
  assert.equal(hasEmp(await day(admin, B, '2026-02-28'), emp.id), false);
});

test('11. migração em banco legado é idempotente, não inventa datas e não apaga vínculos', () => {
  const resMov = require('../src/resourceMovements');
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE projects (id INTEGER PRIMARY KEY, code TEXT, name TEXT);
    CREATE TABLE employees (id INTEGER PRIMARY KEY, name TEXT, role TEXT, company TEXT, registration_number TEXT, status TEXT, project_id INTEGER, start_date TEXT DEFAULT '', end_date TEXT DEFAULT '');
    CREATE TABLE equipments (id INTEGER PRIMARY KEY, code TEXT, name TEXT, brand TEXT, model TEXT, category TEXT, status TEXT, project_id INTEGER, mobilized_at TEXT DEFAULT '', demobilized_at TEXT DEFAULT '');
    CREATE TABLE equipment_params (group_key TEXT, code TEXT, label TEXT, behavior TEXT);
    CREATE TABLE rdo_records (id INTEGER PRIMARY KEY, project_id INTEGER, rdo_date TEXT, status TEXT);
    INSERT INTO projects VALUES (1, 'P1', 'Obra 1'), (2, 'P2', 'Obra 2');
    INSERT INTO equipment_params VALUES ('STATUS', 'OPERACIONAL', 'Em Operação', 'OPERACAO'), ('CATEGORY', 'PESADO', 'Pesado', NULL);
    INSERT INTO employees VALUES
      (1, 'Com datas', 'Pedreiro', '', '', 'ATIVO', 1, '2026-01-05', '2026-01-31'),
      (2, 'Sem datas', 'Servente', '', '', 'ATIVO', 2, '', ''),
      (3, 'Sem obra', 'Servente', '', '', 'ATIVO', NULL, '2026-01-05', ''),
      (4, 'Data inválida', 'Servente', '', '', 'ATIVO', 1, '05/01/2026', '');
    INSERT INTO equipments VALUES
      (1, 'E1', 'Rolo', '', '', 'PESADO', 'OPERACIONAL', 2, '2026-01-10', ''),
      (2, 'E2', 'Pá', '', '', 'PESADO', 'OPERACIONAL', 1, '', '');
  `);
  const before = JSON.stringify([db.prepare('SELECT * FROM employees').all(), db.prepare('SELECT * FROM equipments').all()]);
  resMov.ensureResourceMovements(db);
  resMov.ensureResourceMovements(db);
  assert.equal(resMov.migrateLegacyPeriods(db).skipped, true);

  const movs = db.prepare('SELECT resource_type, resource_id, movement_type, effective_date, from_project_id, to_project_id, source FROM resource_movements ORDER BY id').all();
  assert.deepEqual(
    movs.map((m) => ({ ...m })),
    [
      { resource_type: 'EMPLOYEE', resource_id: 1, movement_type: 'ENTRADA', effective_date: '2026-01-05', from_project_id: null, to_project_id: 1, source: 'MIGRACAO' },
      { resource_type: 'EMPLOYEE', resource_id: 1, movement_type: 'SAIDA', effective_date: '2026-02-01', from_project_id: 1, to_project_id: null, source: 'MIGRACAO' },
      { resource_type: 'EQUIPMENT', resource_id: 1, movement_type: 'ENTRADA', effective_date: '2026-01-10', from_project_id: null, to_project_id: 2, source: 'MIGRACAO' }
    ],
    'só datas que existiam viram movimentação'
  );
  const after = JSON.stringify([db.prepare('SELECT * FROM employees').all(), db.prepare('SELECT * FROM equipments').all()]);
  assert.equal(after, before, 'cadastros e vínculos ficam como estavam');
  assert.ok(db.prepare("PRAGMA table_info('rdo_records')").all().some((c) => c.name === 'resources_snapshot'));

  // Cadastros sem data seguem a regra antiga, marcados como histórico incompleto.
  const r2 = resMov.resourcesAt(db, 2, '2026-01-20');
  assert.equal(r2.employees.find((e) => e.id === 2).history_incomplete, true);
  assert.equal(r2.equipments.find((e) => e.id === 1).history_incomplete, false);
  const r1 = resMov.resourcesAt(db, 1, '2026-02-01');
  assert.equal(r1.employees.some((e) => e.id === 1), false, 'saiu: último dia 31/01');
  assert.equal(r1.equipments.find((e) => e.id === 2).history_incomplete, true);
});

test('12. banner próprio dos relatórios de Equipamentos e de Funcionários (padrão até ser configurado)', async () => {
  const admin = await login('cesarsecco@gmail.com');
  const enc = await login('joao@axisobra.com.br');
  const P = await newProject(admin, 'BANNER');
  await newEquipment(admin, { project_id: P, mobilized_at: '2026-10-01' });

  // Sem configuração: usa o banner padrão (RDO e fotográfico).
  const before = await report(admin, P, '2026-10');
  assert.equal(before.data.banner.source, 'DEFAULT');
  const settings = await api('/api/report-settings', { token: admin });
  assert.equal(before.data.banner.text, settings.data.banner_text);

  // Só quem altera Configurações pode mudar o banner.
  assert.equal((await api('/api/report-settings/resource-banner/EQUIPMENT', { method: 'PUT', token: enc, body: { use_default: false } })).status, 403);
  assert.equal((await api('/api/report-settings/resource-banner/OUTRO', { method: 'PUT', token: admin, body: {} })).status, 400);
  const semImagem = await api('/api/report-settings/resource-banner/EQUIPMENT', { method: 'PUT', token: admin, body: { use_default: false, mode: 'IMAGE', image_url: '' } });
  assert.equal(semImagem.status, 400);

  const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
  const put = await api('/api/report-settings/resource-banner/EQUIPMENT', {
    method: 'PUT',
    token: admin,
    body: { use_default: false, mode: 'BOTH', image_base64: png, text: 'CONSÓRCIO X\nEQUIPAMENTOS', text_align: 'LEFT', font_size: 'LARGE', bold: 0, italic: 1, color: '#123456' }
  });
  assert.equal(put.status, 200, JSON.stringify(put.data));
  assert.match(put.data.banner.image_url, /^\/uploads\/banner-equipment-/);

  const eq = await report(admin, P, '2026-10');
  assert.deepEqual(
    ['source', 'mode', 'text', 'text_align', 'font_size', 'bold', 'italic', 'color'].map((k) => eq.data.banner[k]),
    ['CUSTOM', 'BOTH', 'CONSÓRCIO X\nEQUIPAMENTOS', 'LEFT', 'LARGE', 0, 1, '#123456']
  );
  assert.equal(eq.data.settings.resource_report_banners, undefined);
  // O de funcionários continua no padrão até ter o próprio.
  assert.equal((await empReport(admin, P, '2026-10')).data.banner.source, 'DEFAULT');
  const emp = await api('/api/report-settings/resource-banner/EMPLOYEE', { method: 'PUT', token: admin, body: { use_default: false, mode: 'TEXT', text: 'FUNCIONÁRIOS DA OBRA' } });
  assert.equal(emp.status, 200);
  assert.equal((await empReport(admin, P, '2026-10')).data.banner.text, 'FUNCIONÁRIOS DA OBRA');

  // Salvar o layout geral não apaga os banners próprios; voltar ao padrão mantém o que foi configurado guardado.
  await api('/api/report-settings', { method: 'PUT', token: admin, body: { ...settings.data, banner_text: 'NOVO PADRÃO' } });
  assert.equal((await report(admin, P, '2026-10')).data.banner.text, 'CONSÓRCIO X\nEQUIPAMENTOS');
  await api('/api/report-settings/resource-banner/EQUIPMENT', { method: 'PUT', token: admin, body: { use_default: true } });
  const back = await report(admin, P, '2026-10');
  assert.equal(back.data.banner.source, 'DEFAULT');
  assert.equal(back.data.banner.text, 'NOVO PADRÃO');
  const all = await api('/api/report-settings', { token: admin });
  assert.equal(all.data.resource_report_banners.EQUIPMENT.text, 'CONSÓRCIO X\nEQUIPAMENTOS');
});

test('banner de pluviometria respeita permissões e sobrevive à edição do layout geral', async () => {
  const admin = await login('cesarsecco@gmail.com');
  const enc = await login('joao@axisobra.com.br');
  const path = '/api/report-settings/resource-banner/PLUVIOMETRY';
  const body = { use_default: false, mode: 'BOTH', text: 'CHUVA', image_url: '/uploads/chuva.png' };
  assert.equal((await api(path, { method: 'PUT', token: enc, body })).status, 403);
  const result = await api(path, { method: 'PUT', token: admin, body });
  assert.equal(result.data.banner.source, 'CUSTOM');
  const settings = await api('/api/report-settings', { token: admin });
  assert.equal(settings.data.resource_report_banners.PLUVIOMETRY.text, 'CHUVA');
  const saved = await api('/api/report-settings', { method: 'PUT', token: admin, body: settings.data });
  assert.equal(saved.data.resource_report_banners.PLUVIOMETRY.image_url, '/uploads/chuva.png');
  const back = await api(path, { method: 'PUT', token: admin, body: { use_default: true } });
  assert.equal(back.data.banner.source, 'DEFAULT');
  assert.equal(back.data.resource_report_banners.PLUVIOMETRY.text, 'CHUVA');
});
