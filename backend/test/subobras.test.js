// Testes de API: sobem o servidor com banco temporário e verificam autenticação, permissões e regras do RDO.
// Executar: npm test (na pasta backend) ou npm test (na raiz).
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const PORT = 3900 + Math.floor(Math.random() * 90);
const BASE = `http://127.0.0.1:${PORT}`;
let tmpDir;
let server;
let serverLog = '';

async function api(pathname, { method = 'GET', token, body, headers = {} } = {}) {
  const res = await fetch(BASE + pathname, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...headers
    },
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

async function waitForCode(email, purpose) {
  const re = new RegExp(`Código ${purpose} para ${email.replace('.', '\\.')}: (\\d{6})`, 'g');
  for (let i = 0; i < 40; i++) {
    const matches = [...serverLog.matchAll(re)];
    if (matches.length) return matches[matches.length - 1][1];
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('Código não apareceu no log do servidor');
}

before(async () => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'axis-obra-test-'));
  fs.mkdirSync(path.join(tmpDir, 'uploads'));
  server = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], {
    env: {
      ...process.env,
      PORT: String(PORT),
      NODE_ENV: 'test',
      DATA_DIR: tmpDir,
      UPLOADS_DIR: path.join(tmpDir, 'uploads'),
      SMTP_HOST: ''
    },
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
      /* ignora lock transitório no Windows ao encerrar o processo de teste */
    }
  }
});


// Obra principal e sub-obras: assistente, acesso herdado, filtro e bloqueio de lançamento na principal
let adminToken;
let groupId;

test('assistente cria a obra principal com as obras 1 e 2 dentro', async () => {
  adminToken = await login('cesarsecco@gmail.com');
  const me = await api('/api/auth/me', { token: adminToken });
  const r = await api('/api/projects/group', {
    method: 'POST',
    token: adminToken,
    body: { code: 'pr-317', name: 'Rodovia PR-317', child_ids: [1, 2], copy_from_id: 1, renames: { 2: 'PR-317 Sinalização' }, grant_user_ids: [me.data.user.id] }
  });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  groupId = r.data.id;
  assert.equal(r.data.code, 'PR-317');
  assert.equal(r.data.is_group, 1);
  assert.equal(r.data.client, 'Incorporadora Vértice S.A.');

  const list = await api('/api/projects', { token: adminToken });
  const p1 = list.data.find((p) => p.id === 1);
  const p2 = list.data.find((p) => p.id === 2);
  assert.equal(p1.parent_id, groupId);
  assert.equal(p1.inherit_info, 1, 'mesmo cliente e local da principal = acompanha a principal');
  assert.equal(p2.parent_id, groupId);
  assert.equal(p2.inherit_info, 0, 'cliente diferente continua próprio');
  assert.equal(p2.name, 'PR-317 Sinalização');
  assert.equal(p2.code, 'OBR-2026-002', 'código da sub-obra não muda');
});

test('obra já agrupada não entra em outra principal', async () => {
  const r = await api('/api/projects/group', { method: 'POST', token: adminToken, body: { code: 'X-1', name: 'X', child_ids: [1] } });
  assert.equal(r.status, 400);
});

test('quem vê só a sub-obra recebe o nome da principal, mas não a principal', async () => {
  const joao = await login('joao@axisobra.com.br'); // vinculado somente à obra 1
  const list = await api('/api/projects', { token: joao });
  const ids = list.data.map((p) => p.id);
  assert.ok(ids.includes(1));
  assert.ok(!ids.includes(groupId));
  const p1 = list.data.find((p) => p.id === 1);
  assert.equal(p1.parent_code, 'PR-317');
  assert.equal(p1.parent_accessible, false);
});

test('acesso à principal vale para todas as sub-obras', async () => {
  const users = await api('/api/users', { token: adminToken });
  const joaoId = users.data.find((u) => u.email === 'joao@axisobra.com.br').id;
  const link = await api(`/api/projects/${groupId}/users`, { method: 'POST', token: adminToken, body: { user_id: joaoId } });
  assert.equal(link.status, 200);
  const joao = await login('joao@axisobra.com.br');
  const ids = (await api('/api/projects', { token: joao })).data.map((p) => p.id);
  assert.ok(ids.includes(groupId) && ids.includes(1) && ids.includes(2));
  await api(`/api/projects/${groupId}/users/${joaoId}`, { method: 'DELETE', token: adminToken });
});

test('filtro na principal lista só as sub-obras dela', async () => {
  const byParam = await api(`/api/occurrences?projectId=${groupId}`, { token: adminToken });
  assert.equal(byParam.status, 200);
  assert.ok(byParam.data.length > 0);
  assert.ok(byParam.data.every((o) => [1, 2].includes(o.project_id)));
  const byHeader = await api('/api/occurrences', { token: adminToken, headers: { 'X-Obra-Scope': String(groupId) } });
  assert.ok(byHeader.data.every((o) => [1, 2].includes(o.project_id)));
  const all = await api('/api/occurrences', { token: adminToken });
  assert.ok(all.data.some((o) => o.project_id === 3), 'sem filtro continua vendo as outras obras');
});

test('não se lança nada na obra principal', async () => {
  const occ = await api('/api/occurrences', {
    method: 'POST',
    token: adminToken,
    body: { project_id: groupId, title: 'T', type: 'SEGURANCA', severity: 'BAIXA', description: 'd' }
  });
  assert.equal(occ.status, 400);
  assert.match(occ.data.error, /sub-obra/);
  const rdo = await api('/api/rdo', { method: 'POST', token: adminToken, body: { project_id: groupId, rdo_date: '2026-11-20' } });
  assert.equal(rdo.status, 400);
});

test('sub-obra nova acompanha cliente e local da principal', async () => {
  const r = await api('/api/projects', {
    method: 'POST',
    token: adminToken,
    body: { code: 'PR-317-EXE', name: 'PR-317 Execução', parent_id: groupId, inherit_info: true }
  });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  assert.equal(r.data.client, 'Incorporadora Vértice S.A.');
  const group = (await api('/api/projects', { token: adminToken })).data.find((p) => p.id === groupId);
  const upd = await api(`/api/projects/${groupId}`, { method: 'PUT', token: adminToken, body: { ...group, client: 'DER-PR' } });
  assert.equal(upd.status, 200, JSON.stringify(upd.data));
  const after = (await api('/api/projects', { token: adminToken })).data;
  assert.equal(after.find((p) => p.id === r.data.id).client, 'DER-PR');
  assert.equal(after.find((p) => p.id === 1).client, 'DER-PR');
  assert.equal(after.find((p) => p.id === 2).client, 'LogBrasil Operações Logísticas');
});

test('principal com sub-obras não pode ser excluída nem ficar dentro de outra', async () => {
  const del = await api(`/api/projects/${groupId}`, { method: 'DELETE', token: adminToken, body: { confirm_code: 'PR-317' } });
  assert.equal(del.status, 400);
  const p3 = (await api('/api/projects', { token: adminToken })).data.find((p) => p.id === 3);
  const bad = await api('/api/projects/3', { method: 'PUT', token: adminToken, body: { ...p3, parent_id: 1 } });
  assert.equal(bad.status, 400, 'obra comum não serve de principal');
  const ok = await api('/api/projects/3', { method: 'PUT', token: adminToken, body: { ...p3, parent_id: groupId } });
  assert.equal(ok.status, 200);
  const out = await api('/api/projects/3', { method: 'PUT', token: adminToken, body: { ...p3, parent_id: null } });
  assert.equal(out.status, 200);
  assert.equal(out.data.parent_id, null);
});

test('sub-obra nova usa os responsáveis da principal; pode passar a ter os próprios', async () => {
  const sub = await api('/api/projects', { method: 'POST', token: adminToken, body: { code: 'SUB-SIG', name: 'Sub assinaturas', parent_id: groupId } });
  assert.equal(sub.status, 201, JSON.stringify(sub.data));
  const sid = sub.data.id;
  const trocaPrincipal = await api('/api/signatories', {
    method: 'POST',
    token: adminToken,
    body: { project_id: groupId, role_key: 'CONTRACT_MANAGER', name: 'Fiscal da Principal', valid_from: '2026-10-01' }
  });
  assert.equal(trocaPrincipal.status, 201, JSON.stringify(trocaPrincipal.data));
  const g = await api(`/api/signatories?projectId=${sid}`, { token: adminToken });
  assert.equal(g.data.inherited_from.code, 'PR-317');
  assert.ok(g.data.items.some((i) => i.name === 'Fiscal da Principal'));
  const blocked = await api('/api/signatories', {
    method: 'POST',
    token: adminToken,
    body: { project_id: sid, role_key: 'CONTRACT_MANAGER', name: 'Outro', valid_from: '2026-11-01' }
  });
  assert.equal(blocked.status, 409);
  const own = await api('/api/signatories/inherit', { method: 'PUT', token: adminToken, body: { project_id: sid, inherit: false } });
  assert.equal(own.status, 200, JSON.stringify(own.data));
  const g2 = await api(`/api/signatories?projectId=${sid}`, { token: adminToken });
  assert.equal(g2.data.inherited_from, null);
  assert.ok(g2.data.items.some((i) => i.name === 'Fiscal da Principal'), 'começa com a cópia da principal');
  const ok = await api('/api/signatories', {
    method: 'POST',
    token: adminToken,
    body: { project_id: sid, role_key: 'CONTRACT_MANAGER', name: 'Fiscal Próprio', valid_from: '2026-11-01' }
  });
  assert.equal(ok.status, 201, JSON.stringify(ok.data));
});

test('base de chuva da principal vale para a sub-obra sem base própria', async () => {
  const sub = await api('/api/projects', { method: 'POST', token: adminToken, body: { code: 'SUB-RAIN', name: 'Sub chuva', parent_id: groupId } });
  const sid = sub.data.id;
  const st = await api('/api/rain-stations', { method: 'POST', token: adminToken, body: { name: 'Estação Teste', code: 'T999', kind: 'INMET' } });
  assert.equal(st.status, 201, JSON.stringify(st.data));
  const link = await api(`/api/rain-stations/project/${groupId}`, { method: 'POST', token: adminToken, body: { station_id: st.data.id } });
  assert.equal(link.status, 201, JSON.stringify(link.data));
  const links = await api(`/api/rain-stations/project/${sid}`, { token: adminToken });
  assert.equal(links.data.length, 1);
  assert.equal(links.data[0].from_parent, true);
  const imp = await api(`/api/rain-stations/${st.data.id}/import`, {
    method: 'POST',
    token: adminToken,
    body: { records: [{ record_date: '2026-11-03', rainfall_mm: 12.4 }], mode: 'UPDATE' }
  });
  assert.equal(imp.status, 201, JSON.stringify(imp.data));
  const rain = await api(`/api/pluviometry?projectId=${sid}`, { token: adminToken });
  const day = rain.data.find((r) => r.record_date === '2026-11-03');
  assert.ok(day, 'chuva chegou na sub-obra');
  assert.equal(day.rainfall_mm, 12.4);
  const onGroup = await api(`/api/pluviometry`, { token: adminToken });
  assert.ok(!onGroup.data.some((r) => r.project_id === groupId), 'a principal não guarda chuva');
});

test('relatório consolidado: troca entre sub-obras é transferência interna', async () => {
  const mk = async (code) => (await api('/api/projects', { method: 'POST', token: adminToken, body: { code, name: code, parent_id: groupId } })).data.id;
  const A = await mk('SUB-EQ-A');
  const B = await mk('SUB-EQ-B');
  const eq = await api('/api/equipments', {
    method: 'POST',
    token: adminToken,
    body: { code: 'EQ-SUB-1', name: 'Escavadeira', category: 'PESADO', status: 'OPERACIONAL', project_id: A, mobilized_at: '2026-02-10' }
  });
  assert.equal(eq.status, 201, JSON.stringify(eq.data));
  const t = await api(`/api/equipments/${eq.data.id}/movements`, {
    method: 'POST',
    token: adminToken,
    body: { movement_type: 'TRANSFERENCIA', effective_date: '2026-03-16', to_project_id: B }
  });
  assert.equal(t.status, 201, JSON.stringify(t.data));
  const row = (rep) => rep.data.report.rows.find((r) => r.equipment_id === eq.data.id);
  const repA = await api(`/api/equipments/report?projectId=${A}&month=2026-03`, { token: adminToken });
  assert.equal(row(repA).desmobilizado, true);
  const repG = await api(`/api/equipments/report?projectId=${groupId}&month=2026-03`, { token: adminToken });
  assert.equal(repG.status, 200, JSON.stringify(repG.data));
  assert.equal(repG.data.report.consolidated, true);
  const r = row(repG);
  assert.equal(r.mobilizado, false);
  assert.equal(r.desmobilizado, false);
  assert.equal(r.anterior, true);
  assert.equal(r.atual, true);
  assert.ok(r.notes.some((n) => n.includes('Transferência interna')));
  assert.match(r.sub_obra, /SUB-EQ-B/);
});

test('ocorrência pode ser movida para outra sub-obra da mesma principal', async () => {
  const mk = async (code) => (await api('/api/projects', { method: 'POST', token: adminToken, body: { code, name: code, parent_id: groupId } })).data.id;
  const A = await mk('SUB-OC-A');
  const B = await mk('SUB-OC-B');
  const occ = await api('/api/occurrences', {
    method: 'POST',
    token: adminToken,
    body: { project_id: A, title: 'Lançada errado', type: 'SEGURANCA', severity: 'BAIXA', description: 'd' }
  });
  assert.equal(occ.status, 201, JSON.stringify(occ.data));
  const id = occ.data.id;
  const fora = await api(`/api/occurrences/${id}/move`, { method: 'POST', token: adminToken, body: { to_project_id: 3 } });
  assert.equal(fora.status, 400, 'obra fora da principal não aceita');
  const mv = await api(`/api/occurrences/${id}/move`, { method: 'POST', token: adminToken, body: { to_project_id: B } });
  assert.equal(mv.status, 200, JSON.stringify(mv.data));
  const listB = await api(`/api/occurrences?projectId=${B}`, { token: adminToken });
  assert.ok(listB.data.some((o) => o.id === id));
  const listA = await api(`/api/occurrences?projectId=${A}`, { token: adminToken });
  assert.ok(!listA.data.some((o) => o.id === id));
  const hist = await api(`/api/occurrences/${id}/history`, { token: adminToken });
  if (hist.status === 200) assert.ok(JSON.stringify(hist.data).includes('Movida de SUB-OC-A'));
});
