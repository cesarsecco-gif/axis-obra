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

test('administrador principal entra com e-mail e senha', async () => {
  const token = await login('cesarsecco@gmail.com');
  const me = await api('/api/auth/me', { token });
  assert.equal(me.status, 200);
  assert.equal(me.data.user.role, 'ADMIN');
});

test('senha errada é recusada', async () => {
  const { status } = await api('/api/auth/login', {
    method: 'POST',
    body: { email: 'cesarsecco@gmail.com', password: 'errada' }
  });
  assert.equal(status, 401);
});

test('login sem senha (somente userId) não é mais aceito', async () => {
  const { status, data } = await api('/api/auth/login', { method: 'POST', body: { userId: 1 } });
  assert.equal(status, 400);
  assert.equal(data.token, undefined);
});

test('cabeçalho x-user-id sem token não autentica', async () => {
  const { status } = await api('/api/projects', { headers: { 'x-user-id': '1' } });
  assert.equal(status, 401);
});

test('lista pública de usuários de demonstração foi removida', async () => {
  const res = await fetch(`${BASE}/api/auth/demo-users`);
  assert.notEqual(res.headers.get('content-type')?.includes('application/json') && res.status, 200);
});

test('token adulterado é recusado', async () => {
  const token = await login('joao@axisobra.com.br');
  const [payload, sig] = token.split('.');
  const forged = Buffer.from(
    JSON.stringify({ ...JSON.parse(Buffer.from(payload, 'base64url')), id: 1, role: 'ADMIN' })
  ).toString('base64url');
  const { status } = await api('/api/users', { token: `${forged}.${sig}` });
  assert.equal(status, 401);
});

test('somente ADMIN lista usuários', async () => {
  const enc = await login('joao@axisobra.com.br');
  assert.equal((await api('/api/users', { token: enc })).status, 403);
  const admin = await login('cesarsecco@gmail.com');
  assert.equal((await api('/api/users', { token: admin })).status, 200);
});

test('usuário sem vínculo não acessa a obra', async () => {
  const enc = await login('joao@axisobra.com.br'); // vinculado somente à obra 1
  const { status } = await api('/api/rdo/sync-services', {
    method: 'POST',
    token: enc,
    body: { project_id: 2, rdo_date: '2026-10-20' }
  });
  assert.equal(status, 403);
});

test('login por código enviado por e-mail (código de uso único)', async () => {
  const email = 'mariana@axisobra.com.br';
  const req = await api('/api/auth/request-code', { method: 'POST', body: { email, purpose: 'LOGIN' } });
  assert.equal(req.status, 200);
  const code = await waitForCode(email, 'LOGIN');

  const wrong = await api('/api/auth/login-code', { method: 'POST', body: { email, code: '000000' === code ? '111111' : '000000' } });
  assert.equal(wrong.status, 401);

  const ok = await api('/api/auth/login-code', { method: 'POST', body: { email, code } });
  assert.equal(ok.status, 200);
  assert.ok(ok.data.token);

  const reused = await api('/api/auth/login-code', { method: 'POST', body: { email, code } });
  assert.equal(reused.status, 401);
});

test('pedido de código para e-mail inexistente não revela se o usuário existe', async () => {
  const res = await api('/api/auth/request-code', {
    method: 'POST',
    body: { email: 'ninguem@exemplo.com', purpose: 'LOGIN' }
  });
  assert.equal(res.status, 200);
});

test('recuperação de senha por código', async () => {
  const email = 'roberto@axisobra.com.br';
  await api('/api/auth/request-code', { method: 'POST', body: { email, purpose: 'RESET' } });
  const code = await waitForCode(email, 'RESET');
  const reset = await api('/api/auth/reset-password', {
    method: 'POST',
    body: { email, code, newPassword: 'novaSenha#2026' }
  });
  assert.equal(reset.status, 200);
  assert.equal((await api('/api/auth/login', { method: 'POST', body: { email, password: '123456' } })).status, 401);
  await login(email, 'novaSenha#2026');
});

test('usuário altera a própria senha', async () => {
  const token = await login('joao@axisobra.com.br');
  const bad = await api('/api/auth/password', {
    method: 'PUT',
    token,
    body: { currentPassword: 'errada', newPassword: 'outra123' }
  });
  assert.equal(bad.status, 400);
  const ok = await api('/api/auth/password', {
    method: 'PUT',
    token,
    body: { currentPassword: '123456', newPassword: 'outra123' }
  });
  assert.equal(ok.status, 200);
  await login('joao@axisobra.com.br', 'outra123');
  // volta a senha para os demais testes
  const t2 = await login('joao@axisobra.com.br', 'outra123');
  await api('/api/auth/password', { method: 'PUT', token: t2, body: { currentPassword: 'outra123', newPassword: '123456' } });
});

test('ADMIN desativa usuário e ele não consegue mais entrar', async () => {
  const admin = await login('cesarsecco@gmail.com');
  const created = await api('/api/users', {
    method: 'POST',
    token: admin,
    body: { name: 'Teste Fiscal', email: 'fiscal.teste@exemplo.com', password: 'fiscal123', role: 'FISCAL', projectIds: [1] }
  });
  assert.equal(created.status, 201);
  const fiscalToken = await login('fiscal.teste@exemplo.com', 'fiscal123');

  // FISCAL é somente leitura
  assert.equal((await api('/api/projects', { token: fiscalToken })).status, 200);
  const write = await api('/api/occurrences', {
    method: 'POST',
    token: fiscalToken,
    body: { project_id: 1, title: 'x', type: 'QUALIDADE', severity: 'BAIXA', description: 'x' }
  });
  assert.equal(write.status, 403);

  const off = await api(`/api/users/${created.data.id}`, { method: 'PUT', token: admin, body: { active: false } });
  assert.equal(off.status, 200);
  assert.equal(
    (await api('/api/auth/login', { method: 'POST', body: { email: 'fiscal.teste@exemplo.com', password: 'fiscal123' } })).status,
    401
  );
  assert.equal((await api('/api/projects', { token: fiscalToken })).status, 401);
});

test('ADMIN simula acesso de outro usuário e volta', async () => {
  const admin = await login('cesarsecco@gmail.com');
  const imp = await api('/api/auth/impersonate', { method: 'POST', token: admin, body: { userId: 4 } });
  assert.equal(imp.status, 200);
  assert.equal(imp.data.user.id, 4);
  const back = await api('/api/auth/stop-impersonation', { method: 'POST', token: imp.data.token });
  assert.equal(back.status, 200);
  assert.equal(back.data.user.role, 'ADMIN');

  const enc = await login('joao@axisobra.com.br');
  assert.equal((await api('/api/auth/impersonate', { method: 'POST', token: enc, body: { userId: 1 } })).status, 403);
});

test('RDO finalizado fica bloqueado, só reabre com motivo e não pode ser excluído', async () => {
  const admin = await login('cesarsecco@gmail.com');
  const enc = await login('joao@axisobra.com.br');
  const date = '2026-09-01';

  const encFinal = await api('/api/rdo', { method: 'POST', token: enc, body: { project_id: 1, rdo_date: date, status: 'final' } });
  assert.equal(encFinal.status, 403, 'Encarregado não pode finalizar');

  const fin = await api('/api/rdo', { method: 'POST', token: admin, body: { project_id: 1, rdo_date: date, status: 'final' } });
  assert.equal(fin.status, 200);
  assert.equal(fin.data.status, 'final');
  assert.ok(fin.data.finalized_at);

  const edit = await api('/api/rdo', {
    method: 'POST',
    token: enc,
    body: { project_id: 1, rdo_date: date, status: 'final', contractor_notes: 'alterado' }
  });
  assert.equal(edit.status, 409);

  const del = await api(`/api/rdo/${fin.data.id}`, { method: 'DELETE', token: admin });
  assert.equal(del.status, 409);

  const noReason = await api('/api/rdo', { method: 'POST', token: admin, body: { project_id: 1, rdo_date: date, status: 'draft' } });
  assert.equal(noReason.status, 400);

  const reopen = await api('/api/rdo', {
    method: 'POST',
    token: admin,
    body: { project_id: 1, rdo_date: date, status: 'draft', reopened_reason: 'Correção do efetivo' }
  });
  assert.equal(reopen.status, 200);
  assert.equal(reopen.data.status, 'draft');

  const history = await api(`/api/rdo/${fin.data.id}/history`, { token: admin });
  assert.deepEqual(
    history.data.map((h) => h.action),
    ['CRIADO', 'FINALIZADO', 'REABERTO']
  );
});

test('número da folha do RDO é definido pelo servidor', async () => {
  const admin = await login('cesarsecco@gmail.com');
  const a = await api('/api/rdo', { method: 'POST', token: admin, body: { project_id: 1, rdo_date: '2026-09-10', folio_number: 1 } });
  const b = await api('/api/rdo', { method: 'POST', token: admin, body: { project_id: 1, rdo_date: '2026-09-11', folio_number: 1 } });
  assert.equal(a.status, 200);
  assert.equal(b.status, 200);
  assert.notEqual(a.data.folio_number, b.data.folio_number);
});

test('numeração da folha recomeça em 1 a cada mês e segue a ordem das datas', async () => {
  const admin = await login('cesarsecco@gmail.com');
  const save = (date) => api('/api/rdo', { method: 'POST', token: admin, body: { project_id: 1, rdo_date: date } });
  const folio = async (date) => (await api(`/api/rdo/by-date?projectId=1&date=${date}`, { token: admin })).data.folio_number;
  assert.equal((await save('2028-03-05')).data.folio_number, 1);
  assert.equal((await save('2028-03-10')).data.folio_number, 2);
  // Folha criada para um dia anterior entra na ordem e empurra as seguintes.
  assert.equal((await save('2028-03-03')).data.folio_number, 1);
  assert.equal(await folio('2028-03-05'), 2);
  assert.equal(await folio('2028-03-10'), 3);
  // Dia ainda sem folha mostra o número que terá.
  assert.equal(await folio('2028-03-07'), 3);
  // Mês seguinte recomeça em 1.
  assert.equal((await save('2028-04-02')).data.folio_number, 1);
  // Excluir uma folha renumera as seguintes do mês.
  const first = await api('/api/rdo/by-date?projectId=1&date=2028-03-03', { token: admin });
  assert.equal((await api(`/api/rdo/${first.data.id}`, { method: 'DELETE', token: admin })).status, 200);
  assert.equal(await folio('2028-03-05'), 1);
  assert.equal(await folio('2028-03-10'), 2);
});

test('folha já criada continua mostrando as atividades recorrentes do dia e permite voltar atrás no "Ignorar"', async () => {
  const admin = await login('cesarsecco@gmail.com');
  const save = (date, body = {}) => api('/api/rdo', { method: 'POST', token: admin, body: { project_id: 1, rdo_date: date, ...body } });
  const regra = await api('/api/rdo/recurring-activities', {
    method: 'POST', token: admin, body: { project_id: 1, activity: 'Guarda de equipamentos', days_of_week: [6], valid_from: '2029-01-01' }
  });
  assert.equal(regra.status, 201);
  // Sábado 2029-01-06: folha nova traz a sugestão; ao salvar, descarta.
  const novo = await api('/api/rdo/by-date?projectId=1&date=2029-01-06', { token: admin });
  assert.deepEqual(novo.data.recurring_for_day.map((r) => r.id), [regra.data.id]);
  const salvo = await save('2029-01-06', { recurring_suggestions: [], recurring_ignored: [regra.data.id] });
  assert.deepEqual(salvo.data.recurring_ignored, [regra.data.id]);
  const aberto = await api('/api/rdo/by-date?projectId=1&date=2029-01-06', { token: admin });
  assert.deepEqual(aberto.data.recurring_suggestions, []);
  assert.deepEqual(aberto.data.recurring_for_day.map((r) => r.id), [regra.data.id], 'continua visível para rever');
  assert.deepEqual(aberto.data.recurring_ignored, [regra.data.id]);
  // Incluir depois: sai da lista de descartadas.
  const incluido = await save('2029-01-06', {
    services_developed: ['Guarda de equipamentos'], recurring_suggestions: [], recurring_ignored: [], recurring_unignored: [regra.data.id]
  });
  assert.deepEqual(incluido.data.recurring_ignored, []);
});

test('regra recorrente pode ser aplicada em folhas existentes com prévia, sem mexer em finalizadas, ignoradas ou mês fechado', async () => {
  const admin = await login('cesarsecco@gmail.com');
  const save = (date, body = {}) => api('/api/rdo', { method: 'POST', token: admin, body: { project_id: 1, rdo_date: date, ...body } });
  // Junho/2028: 04 (dom), 11 (dom), 18 (dom), 25 (dom); 05 (seg) não é dia da regra.
  await save('2028-06-04', { services_developed: ['VIGILÂNCIA NOTURNA'] });
  await save('2028-06-05');
  await save('2028-06-11');
  await save('2028-06-18', { status: 'final' });
  const regra = await api('/api/rdo/recurring-activities', {
    method: 'POST', token: admin, body: { project_id: 1, activity: 'Vigilância noturna', days_of_week: [0], valid_from: '2028-06-01' }
  });
  assert.equal(regra.status, 201);
  // Folha criada depois da regra já nasce com a sugestão; ignorada, não volta.
  await save('2028-06-25', { recurring_suggestions: [], recurring_ignored: [regra.data.id] });

  const body = { from: '2028-06-01', to: '2028-06-30', mode: 'include' };
  const prev = await api(`/api/rdo/recurring-activities/${regra.data.id}/apply-preview`, { method: 'POST', token: admin, body });
  assert.equal(prev.status, 200);
  assert.deepEqual(prev.data.apply.map((r) => r.rdo_date), ['2028-06-11']);
  assert.deepEqual(prev.data.already.map((r) => r.rdo_date), ['2028-06-04']);
  assert.deepEqual(prev.data.final_skipped.map((r) => r.rdo_date), ['2028-06-18']);
  assert.deepEqual(prev.data.ignored.map((r) => r.rdo_date), ['2028-06-25']);

  const feito = await api(`/api/rdo/recurring-activities/${regra.data.id}/apply`, { method: 'POST', token: admin, body: { ...body, include_final: true } });
  assert.equal(feito.data.applied, 2);
  const dia11 = await api('/api/rdo/by-date?projectId=1&date=2028-06-11', { token: admin });
  assert.ok(JSON.parse(dia11.data.services_developed).includes('Vigilância noturna'));
  const dia18 = await api('/api/rdo/by-date?projectId=1&date=2028-06-18', { token: admin });
  assert.equal(dia18.data.status, 'final', 'folha finalizada continua finalizada');
  assert.ok(JSON.parse(dia18.data.services_developed).includes('Vigilância noturna'));
  const dia05 = await api('/api/rdo/by-date?projectId=1&date=2028-06-05', { token: admin });
  assert.ok(!JSON.parse(dia05.data.services_developed).includes('Vigilância noturna'));
  const hist = await api(`/api/rdo/${dia11.data.id}/history`, { token: admin });
  assert.ok(hist.data.some((h) => h.action === 'RECORRENTE_APLICADA'));

  // Aplicar de novo não duplica.
  const denovo = await api(`/api/rdo/recurring-activities/${regra.data.id}/apply`, { method: 'POST', token: admin, body });
  assert.equal(denovo.data.applied, 0);

  // Modo sugestão: entra como pendente.
  const regra2 = await api('/api/rdo/recurring-activities', {
    method: 'POST', token: admin, body: { project_id: 1, activity: 'Limpeza do canteiro', days_of_week: [1], valid_from: '2028-06-01' }
  });
  const sug = await api(`/api/rdo/recurring-activities/${regra2.data.id}/apply`, { method: 'POST', token: admin, body: { ...body, mode: 'suggest' } });
  assert.equal(sug.data.applied, 1);
  const dia05b = await api('/api/rdo/by-date?projectId=1&date=2028-06-05', { token: admin });
  assert.ok(dia05b.data.recurring_suggestions.some((r) => r.id === regra2.data.id));
});

test('rotina atualiza rascunhos com fotos e pluviometria e avisa nas folhas finalizadas', async () => {
  const admin = await login('cesarsecco@gmail.com');
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  // Só foto escolhida num relatório fotográfico criado vai para o RDO.
  const photo = async (date, title) => {
    const r = await api('/api/photos', {
      method: 'POST', token: admin,
      body: { project_id: 1, title, stage: 'ESTRUTURA', taken_at: date, image_base64: `data:image/png;base64,${png}` }
    });
    await api('/api/photos/reports', { method: 'POST', token: admin, body: { project_id: 1, title: `Rel ${title}`, report_date: '2031-12-31', photo_ids: [r.data.id] } });
    return r;
  };
  const day = async (date) => (await api(`/api/rdo/by-date?projectId=1&date=${date}`, { token: admin })).data;
  const draftDate = '2028-08-08';
  const finalDate = '2028-08-09';
  await api('/api/rdo', { method: 'POST', token: admin, body: { project_id: 1, rdo_date: draftDate, services_developed: ['LIMPEZA'] } });
  await api('/api/rdo', { method: 'POST', token: admin, body: { project_id: 1, rdo_date: finalDate, status: 'final', services_developed: ['LIMPEZA'] } });

  // Rascunho: foto nova entra na hora e aparece como mudança automática.
  const p1 = await photo(draftDate, 'Drenagem tubo dn 800');
  let d = await day(draftDate);
  assert.ok(JSON.parse(d.services_developed).includes('DRENAGEM TUBO DN 800'));
  assert.ok(d.auto_changes.some((c) => c.kind === 'servico'));
  // Excluir a foto retira o serviço que só vinha dela; LIMPEZA (digitada) fica.
  await api(`/api/photos/${p1.data.id}`, { method: 'DELETE', token: admin });
  d = await day(draftDate);
  assert.deepEqual(JSON.parse(d.services_developed).filter(Boolean), ['LIMPEZA']);

  // Pluviometria muda o clima do rascunho e registra a mudança.
  await api('/api/pluviometry', { method: 'POST', token: admin, body: { project_id: 1, record_date: draftDate, morning_weather: 'CHUVA_FRACA', afternoon_weather: 'CHUVA_FRACA', rainfall_mm: 12.5 } });
  d = await day(draftDate);
  assert.equal(d.weather_condition, 'CHUVOSO');
  assert.ok(d.auto_changes.some((c) => c.kind === 'clima'));
  // Salvar a folha limpa a lista de mudanças automáticas.
  await api('/api/rdo', { method: 'POST', token: admin, body: { project_id: 1, rdo_date: draftDate, services_developed: JSON.parse(d.services_developed) } });
  assert.equal((await day(draftDate)).auto_changes.length, 0);

  // Finalizada: não muda, mas mostra aviso.
  await photo(finalDate, 'Compactação de aterro');
  let f = await day(finalDate);
  assert.equal(f.status, 'final');
  assert.ok(!JSON.parse(f.services_developed).includes('COMPACTAÇÃO DE ATERRO'));
  assert.equal(f.pending_updates.length, 1);
  const list = await api('/api/rdo?projectId=1&date=' + finalDate, { token: admin });
  assert.equal(list.data[0].pending_updates.length, 1, 'lista do calendário também traz o aviso');

  // Reabrir e aplicar exige motivo e reabre a folha com o serviço.
  assert.equal((await api(`/api/rdo/${f.id}/apply-updates`, { method: 'POST', token: admin, body: {} })).status, 400);
  const aplicado = await api(`/api/rdo/${f.id}/apply-updates`, { method: 'POST', token: admin, body: { reason: 'Foto enviada depois' } });
  assert.equal(aplicado.status, 200);
  f = await day(finalDate);
  assert.equal(f.status, 'draft');
  assert.ok(JSON.parse(f.services_developed).includes('COMPACTAÇÃO DE ATERRO'));
  assert.equal(f.pending_updates.length, 0);

  // Manter como está: aviso some e não volta.
  await api('/api/rdo', { method: 'POST', token: admin, body: { project_id: 1, rdo_date: finalDate, status: 'final', services_developed: JSON.parse(f.services_developed) } });
  await photo(finalDate, 'Sinalização');
  f = await day(finalDate);
  assert.equal(f.pending_updates.length, 1);
  await api(`/api/rdo/${f.id}/dismiss-updates`, { method: 'POST', token: admin });
  assert.equal((await day(finalDate)).pending_updates.length, 0);

  // Atualizar folhas do mês.
  const refresh = await api('/api/rdo/refresh-month', { method: 'POST', token: admin, body: { project_id: 1, month: '2028-08' } });
  assert.equal(refresh.status, 200);
  assert.equal(refresh.data.checked, 2);
});

test('bloco de efetivo e preposto do RDO começa oculto e pode ser ligado nas configurações', async () => {
  const admin = await login('cesarsecco@gmail.com');
  const inicial = await api('/api/report-settings', { token: admin });
  assert.equal(Number(inicial.data.rdo_show_resources_block), 0);
  const ligado = await api('/api/report-settings', { method: 'PUT', token: admin, body: { rdo_show_resources_block: 1 } });
  assert.equal(Number(ligado.data.rdo_show_resources_block), 1);
  const outro = await api('/api/report-settings', { method: 'PUT', token: admin, body: { footer_text: 'Rodapé' } });
  assert.equal(Number(outro.data.rdo_show_resources_block), 1, 'salvar outro campo não desliga a chave');
  await api('/api/report-settings', { method: 'PUT', token: admin, body: { rdo_show_resources_block: 0 } });
});

test('atividades recorrentes respeitam obra, agenda, vigência, lote e revisão antes de finalizar', async () => {
  const admin = await login('cesarsecco@gmail.com');
  const encarregado = await login('joao@axisobra.com.br');
  const fiscalCriado = await api('/api/users', {
    method: 'POST', token: admin,
    body: { name: 'Fiscal RDO teste', email: 'fiscal.rdo@exemplo.com', password: 'fiscal123', role: 'FISCAL', projectIds: [1] }
  });
  assert.equal(fiscalCriado.status, 201);
  const fiscal = await login('fiscal.rdo@exemplo.com', 'fiscal123');

  const semObra = await api('/api/rdo/recurring-activities?projectId=2', { token: encarregado });
  assert.equal(semObra.status, 403);
  const semPermissao = await api('/api/rdo/recurring-activities', {
    method: 'POST', token: fiscal,
    body: { project_id: 1, activity: 'Vigilância', days_of_week: [0] }
  });
  assert.equal(semPermissao.status, 403);

  const invalida = await api('/api/rdo/recurring-activities', {
    method: 'POST', token: admin,
    body: { project_id: 1, activity: 'Vigilância', days_of_week: [7] }
  });
  assert.equal(invalida.status, 400);
  const dataInvalida = await api('/api/rdo/recurring-activities', {
    method: 'POST', token: admin,
    body: { project_id: 1, activity: 'Vigilância', days_of_week: [0], valid_from: '2027-02-30' }
  });
  assert.equal(dataInvalida.status, 400);

  const domingo = await api('/api/rdo/recurring-activities', {
    method: 'POST', token: admin,
    body: { project_id: 1, activity: 'Vigilância patrimonial', days_of_week: [0], valid_from: '2027-01-03', valid_to: '2027-01-31' }
  });
  assert.equal(domingo.status, 201);
  const domingoEditado = await api(`/api/rdo/recurring-activities/${domingo.data.id}`, {
    method: 'PUT', token: admin,
    body: { project_id: 1, activity: 'Vigilância patrimonial', days_of_week: [0], valid_from: '2027-01-03', valid_to: '2027-01-31', active: true }
  });
  assert.equal(domingoEditado.status, 200);
  assert.equal(domingoEditado.data.valid_to, '2027-01-31');
  const feriado = await api('/api/rdo/recurring-activities', {
    method: 'POST', token: admin,
    body: { project_id: 1, activity: 'Plantão de feriado', days_of_week: [], applies_to_holidays: true, valid_from: '2027-01-01', valid_to: '2027-01-01' }
  });
  assert.equal(feriado.status, 201);

  const domingoSugestao = await api('/api/rdo/by-date?projectId=1&date=2027-01-03', { token: admin });
  assert.deepEqual(domingoSugestao.data.recurring_suggestions.map((item) => item.activity), ['Vigilância patrimonial']);
  const sabadoSemSugestao = await api('/api/rdo/by-date?projectId=1&date=2027-01-02', { token: admin });
  assert.deepEqual(sabadoSemSugestao.data.recurring_suggestions, []);
  const depoisDaVigencia = await api('/api/rdo/by-date?projectId=1&date=2027-02-07', { token: admin });
  assert.deepEqual(depoisDaVigencia.data.recurring_suggestions, []);
  const feriadoSugestao = await api('/api/rdo/by-date?projectId=1&date=2027-01-01', { token: admin });
  assert.deepEqual(feriadoSugestao.data.recurring_suggestions.map((item) => item.activity), ['Plantão de feriado']);
  const feriadoInativo = await api(`/api/rdo/recurring-activities/${feriado.data.id}`, {
    method: 'PUT', token: admin,
    body: { project_id: 1, activity: 'Plantão de feriado', days_of_week: [], applies_to_holidays: true, valid_from: '2027-01-01', valid_to: '2027-01-01', active: false }
  });
  assert.equal(feriadoInativo.status, 200);
  const semFeriadoAtivo = await api('/api/rdo/by-date?projectId=1&date=2027-01-01', { token: admin });
  assert.deepEqual(semFeriadoAtivo.data.recurring_suggestions, []);
  const excluido = await api(`/api/rdo/recurring-activities/${feriado.data.id}`, { method: 'DELETE', token: admin });
  assert.equal(excluido.status, 200);

  const batch = await api('/api/rdo/batch', {
    method: 'POST', token: admin,
    body: { project_id: 1, include_empty: true, fromDate: '2027-01-02', toDate: '2027-01-03' }
  });
  assert.equal(batch.status, 200);
  assert.deepEqual(batch.data.created, ['2027-01-02', '2027-01-03']);
  const loteDomingo = await api('/api/rdo/by-date?projectId=1&date=2027-01-03', { token: admin });
  assert.deepEqual(loteDomingo.data.recurring_suggestions.map((item) => item.activity), ['Vigilância patrimonial']);

  const finalizacaoPendente = await api('/api/rdo', {
    method: 'POST', token: admin,
    body: { project_id: 1, rdo_date: '2027-01-03', status: 'final' }
  });
  assert.equal(finalizacaoPendente.status, 409);
  const revisado = await api('/api/rdo', {
    method: 'POST', token: admin,
    body: { project_id: 1, rdo_date: '2027-01-03', status: 'draft', recurring_suggestions: [], services_developed: ['Vigilância patrimonial'] }
  });
  assert.equal(revisado.status, 200);
  assert.deepEqual(revisado.data.recurring_suggestions, []);
  const finalizado = await api('/api/rdo', {
    method: 'POST', token: admin,
    body: { project_id: 1, rdo_date: '2027-01-03', status: 'final', recurring_suggestions: [], services_developed: ['Vigilância patrimonial'] }
  });
  assert.equal(finalizado.status, 200);
  assert.equal(finalizado.data.status, 'final');
});

test('RDO mostra a precipitação do dia e acompanha a pluviometria até o clima ser ajustado à mão', async () => {
  const admin = await login('cesarsecco@gmail.com');
  const date = '2026-07-15';
  const draft = await api('/api/rdo', { method: 'POST', token: admin, body: { project_id: 1, rdo_date: date, weather_condition: 'BOM' } });
  assert.equal(draft.status, 200);
  assert.equal(draft.data.precipitation_mm, null);
  assert.equal(draft.data.weather_manual, 0);

  const pluv = await api('/api/pluviometry', {
    method: 'POST',
    token: admin,
    body: { project_id: 1, record_date: date, morning_weather: 'SOL', afternoon_weather: 'CHUVA_FRACA', rainfall_mm: 12.4 }
  });
  assert.equal(pluv.status, 201);

  const day = await api(`/api/rdo/by-date?projectId=1&date=${date}`, { token: admin });
  assert.equal(day.data.precipitation_mm, 12.4);
  assert.equal(day.data.suggested_weather, 'CHUVOSO');
  assert.equal(day.data.weather_condition, 'CHUVOSO');

  const manual = await api('/api/rdo', {
    method: 'POST',
    token: admin,
    body: { project_id: 1, rdo_date: date, weather_condition: 'INSTAVEL', weather_manual: 1 }
  });
  assert.equal(manual.data.weather_manual, 1);
  await api(`/api/pluviometry/${pluv.data.id}`, { method: 'PUT', token: admin, body: { rainfall_mm: 40 } });
  const after = await api(`/api/rdo?projectId=1&date=${date}`, { token: admin });
  assert.equal(after.data[0].weather_condition, 'INSTAVEL');
  assert.equal(after.data[0].precipitation_mm, 40);
  assert.equal(after.data[0].suggested_weather, 'IMPRATICAVEL');
});

test('responsáveis com vigência: troca a partir de uma data não altera as folhas anteriores', async () => {
  const admin = await login('cesarsecco@gmail.com');
  const list = await api('/api/signatories?projectId=1', { token: admin });
  assert.equal(list.status, 200);
  const fiscalAntes = list.data.items.find((r) => r.role_key === 'FISCAL_ENGINEER');
  assert.ok(fiscalAntes, 'nomes de Configurações viram a primeira vigência');

  const troca = await api('/api/signatories', {
    method: 'POST',
    token: admin,
    body: { project_id: 1, role_key: 'FISCAL_ENGINEER', name: 'Novo Fiscal', valid_from: '2026-10-01' }
  });
  assert.equal(troca.status, 201);
  const anterior = troca.data.items.find((r) => r.id === fiscalAntes.id);
  assert.equal(anterior.valid_to, '2026-09-30');

  const set = await api('/api/rdo/by-date?projectId=1&date=2026-09-20', { token: admin });
  const out = await api('/api/rdo/by-date?projectId=1&date=2026-10-02', { token: admin });
  assert.equal(set.data.signatories.FISCAL_ENGINEER, fiscalAntes.name);
  assert.equal(out.data.signatories.FISCAL_ENGINEER, 'Novo Fiscal');

  const anteriorADataDaTroca = await api('/api/signatories', {
    method: 'POST',
    token: admin,
    body: { project_id: 1, role_key: 'FISCAL_ENGINEER', name: 'Outro', valid_from: '2026-09-15' }
  });
  assert.equal(anteriorADataDaTroca.status, 409);

  const novo = troca.data.items.find((r) => r.name === 'Novo Fiscal');
  const desfaz = await api(`/api/signatories/${novo.id}`, { method: 'DELETE', token: admin });
  assert.equal(desfaz.status, 200);
  assert.equal(desfaz.data.items.find((r) => r.id === fiscalAntes.id).valid_to, '');
  const unico = await api(`/api/signatories/${fiscalAntes.id}`, { method: 'DELETE', token: admin });
  assert.equal(unico.status, 409);
});

test('fechamento do mês congela as folhas, bloqueia alterações e gera revisão ao reabrir', async () => {
  const admin = await login('cesarsecco@gmail.com');
  const month = '2026-06';
  const days = Array.from({ length: 30 }, (_, i) => `${month}-${String(i + 1).padStart(2, '0')}`);

  const batch = await api('/api/rdo/batch', {
    method: 'POST',
    token: admin,
    body: { project_id: 1, include_empty: true, fromDate: days[0], toDate: days[29] }
  });
  assert.equal(batch.status, 200);

  const incompleto = await api('/api/rdo/months/close', { method: 'POST', token: admin, body: { project_id: 1, month } });
  assert.equal(incompleto.status, 409, 'sem precipitação em todos os dias o mês não fecha');

  // Precipitação digitada na própria folha grava também na Pluviometria
  for (const d of days) {
    const r = await api('/api/rdo', { method: 'POST', token: admin, body: { project_id: 1, rdo_date: d, precipitation_mm: d === days[9] ? 8.2 : 0 } });
    assert.equal(r.status, 200);
  }
  const paralisado = await api('/api/rdo', {
    method: 'POST',
    token: admin,
    body: { project_id: 1, rdo_date: days[3], day_status: 'PARALISADO', stoppage_reason: 'CHUVA', stoppage_detail: 'Chuva forte' }
  });
  assert.equal(paralisado.data.day_status, 'PARALISADO');
  assert.equal(paralisado.data.work_force_count, 0);

  const check = await api(`/api/rdo/months?projectId=1&month=${month}`, { token: admin });
  assert.equal(check.data.can_close, true);
  assert.equal(check.data.summary.precipitation_mm, 8.2);

  const close = await api('/api/rdo/months/close', { method: 'POST', token: admin, body: { project_id: 1, month } });
  assert.equal(close.status, 201);
  assert.equal(close.data.closure.revision, 0);

  const sheet = await api(`/api/rdo/by-date?projectId=1&date=${days[14]}`, { token: admin });
  assert.equal(sheet.data.status, 'final');
  assert.equal(sheet.data.month_closure.revision, 0);
  const fiscalNaEmissao = sheet.data.signatories.FISCAL_ENGINEER;

  await api('/api/signatories', {
    method: 'POST',
    token: admin,
    body: { project_id: 1, role_key: 'FISCAL_ENGINEER', name: 'Fiscal Posterior', valid_from: '2026-06-01' }
  });
  const aindaCongelado = await api(`/api/rdo/by-date?projectId=1&date=${days[14]}`, { token: admin });
  assert.equal(aindaCongelado.data.signatories.FISCAL_ENGINEER, fiscalNaEmissao);

  const editar = await api('/api/rdo', { method: 'POST', token: admin, body: { project_id: 1, rdo_date: days[14], status: 'draft', reopened_reason: 'x' } });
  assert.equal(editar.status, 409);

  const semMotivo = await api('/api/rdo/months/reopen', { method: 'POST', token: admin, body: { project_id: 1, month } });
  assert.equal(semMotivo.status, 400);
  const reabre = await api('/api/rdo/months/reopen', { method: 'POST', token: admin, body: { project_id: 1, month, reason: 'Corrigir serviço' } });
  assert.equal(reabre.status, 200);
  const rev1 = await api('/api/rdo/months/close', { method: 'POST', token: admin, body: { project_id: 1, month } });
  assert.equal(rev1.data.closure.revision, 1);
  const rev1Folha = await api(`/api/rdo/by-date?projectId=1&date=${days[14]}`, { token: admin });
  assert.equal(rev1Folha.data.signatories.FISCAL_ENGINEER, 'Fiscal Posterior');
  assert.equal(rev1.data.history.filter((h) => h.month === month).length, 2);

  // Mês já entregue antes do fechamento existir: registra com os nomes informados
  await api('/api/rdo', { method: 'POST', token: admin, body: { project_id: 1, rdo_date: '2026-05-10' } });
  const entregue = await api('/api/rdo/months/register-delivered', {
    method: 'POST',
    token: admin,
    body: { project_id: 1, month: '2026-05', signatories: { FISCAL_ENGINEER: 'Fiscal de Maio' } }
  });
  assert.equal(entregue.status, 201);
  const maio = await api('/api/rdo/by-date?projectId=1&date=2026-05-10', { token: admin });
  assert.equal(maio.data.signatories.FISCAL_ENGINEER, 'Fiscal de Maio');
  assert.equal(maio.data.month_closure.retroactive, true);
});

test('RDO conta os equipamentos mobilizados na obra no dia e zera no dia paralisado', async () => {
  const admin = await login('cesarsecco@gmail.com');
  const cat = await api('/api/equipment-params', { method: 'POST', token: admin, body: { group_key: 'CATEGORY', label: 'Escavadeira' } });
  assert.equal(cat.status, 201);
  const eq = await api('/api/equipments', {
    method: 'POST',
    token: admin,
    body: { code: 'TST-RDO-01', name: 'Escavadeira teste', category: cat.data.code, project_id: 1, status: 'OPERACIONAL', mobilized_at: '2026-04-10', demobilized_at: '2026-04-20' }
  });
  assert.equal(eq.status, 201);
  assert.equal(eq.data.mobilized_at, '2026-04-10');

  const antes = await api('/api/rdo/by-date?projectId=1&date=2026-04-09', { token: admin });
  const durante = await api('/api/rdo/by-date?projectId=1&date=2026-04-15', { token: admin });
  const depois = await api('/api/rdo/by-date?projectId=1&date=2026-04-22', { token: admin });
  assert.equal(durante.data.equipment_count, antes.data.equipment_count + 1);
  assert.equal(depois.data.equipment_count, antes.data.equipment_count);
  assert.ok(durante.data.equipment_detail.by_category.some((c) => c.label === 'Escavadeira'));
  assert.ok(Array.isArray(durante.data.work_force_detail.by_role));

  const parado = await api('/api/rdo', {
    method: 'POST',
    token: admin,
    body: { project_id: 1, rdo_date: '2026-04-15', day_status: 'PARALISADO', stoppage_reason: 'CHUVA' }
  });
  assert.equal(parado.data.equipment_count, 0);
});

test('upload de SVG ou arquivo que não é imagem é recusado', async () => {
  const admin = await login('cesarsecco@gmail.com');
  const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>').toString('base64');
  const r1 = await api('/api/occurrences/1/photos', {
    method: 'POST',
    token: admin,
    body: { photos: [{ base64: `data:image/svg+xml;base64,${svg}` }] }
  });
  assert.equal(r1.status, 400);

  const fakePng = Buffer.from('isto não é uma imagem').toString('base64');
  const r2 = await api('/api/occurrences/1/photos', {
    method: 'POST',
    token: admin,
    body: { photos: [{ base64: `data:image/png;base64,${fakePng}` }] }
  });
  assert.equal(r2.status, 400);

  // PNG válido de 1x1
  const png =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  const r3 = await api('/api/occurrences/1/photos', {
    method: 'POST',
    token: admin,
    body: { photos: [{ base64: `data:image/png;base64,${png}` }] }
  });
  assert.equal(r3.status, 201);
});

test('arquivos enviados são servidos com cabeçalhos de proteção', async () => {
  const res = await fetch(`${BASE}/uploads/foto-seguranca-bandeja.svg`); // imagem de exemplo criada no seed
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  assert.match(res.headers.get('content-security-policy') || '', /sandbox/);
});

test('registro fotográfico informa o tamanho do arquivo e remove o arquivo ao excluir', async () => {
  const admin = await login('cesarsecco@gmail.com');
  const png =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  const created = await api('/api/photos', {
    method: 'POST',
    token: admin,
    body: { project_id: 1, title: 'Teste tamanho', stage: 'ESTRUTURA', image_base64: `data:image/png;base64,${png}` }
  });
  assert.equal(created.status, 201);
  const expected = Buffer.from(png, 'base64').length;
  assert.equal(created.data.file_size, expected);

  const list = await api('/api/photos?projectId=1', { token: admin });
  const row = list.data.find((p) => p.id === created.data.id);
  assert.equal(row.file_size, expected);

  const filePath = path.join(tmpDir, 'uploads', path.basename(created.data.image_url));
  assert.ok(fs.existsSync(filePath));
  const del = await api(`/api/photos/${created.data.id}`, { method: 'DELETE', token: admin });
  assert.equal(del.status, 200);
  assert.ok(!fs.existsSync(filePath), 'arquivo da foto excluída deveria ser removido');
});

test('fotos novas enviadas ao editar uma ocorrência são salvas', async () => {
  const admin = await login('cesarsecco@gmail.com');
  const list = await api('/api/occurrences', { token: admin });
  const count = (list.data.find((o) => o.id === 1)?.photos || []).length;
  const png =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  const r = await api('/api/occurrences/1', {
    method: 'PUT',
    token: admin,
    body: { photos: [{ base64: `data:image/png;base64,${png}`, caption: 'Foto da câmera', phase: 'TRATATIVA' }] }
  });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.photos.length, count + 1);
  assert.equal(r.data.photos[r.data.photos.length - 1].caption, 'Foto da câmera');
});

test('restaurar campos padrão de ocorrência (rota que faltava)', async () => {
  const admin = await login('cesarsecco@gmail.com');
  const res = await api('/api/occurrence-params/reset', { method: 'POST', token: admin });
  assert.equal(res.status, 200);
  assert.ok(Array.isArray(res.data) && res.data.length > 0);
  const enc = await login('joao@axisobra.com.br');
  assert.equal((await api('/api/occurrence-params/reset', { method: 'POST', token: enc })).status, 403);
});

test('etapas construtivas configuráveis: padrão semeado, criar, editar e excluir', async () => {
  const admin = await login('cesarsecco@gmail.com');
  const list = await api('/api/occurrence-params?group=PHOTO_STAGE', { token: admin });
  assert.equal(list.status, 200);
  assert.ok(list.data.some((p) => p.code === 'ESTRUTURA' && p.label === 'Estrutura / Concreto'));

  const created = await api('/api/occurrence-params', {
    method: 'POST',
    token: admin,
    body: { group_key: 'PHOTO_STAGE', label: 'Pavimentação Asfáltica', color: 'slate' }
  });
  assert.equal(created.status, 201);
  assert.equal(created.data.code, 'PAVIMENTACAO_ASFALTICA');

  const edited = await api(`/api/occurrence-params/${created.data.id}`, {
    method: 'PUT',
    token: admin,
    body: { label: 'Pavimentação / CBUQ', color: 'amber' }
  });
  assert.equal(edited.status, 200);
  assert.equal(edited.data.code, 'PAVIMENTACAO_ASFALTICA'); // código estável para fotos já cadastradas

  const del = await api(`/api/occurrence-params/${created.data.id}`, { method: 'DELETE', token: admin });
  assert.equal(del.status, 200);
});

test('backup do banco disponível somente para ADMIN', async () => {
  const admin = await login('cesarsecco@gmail.com');
  const res = await fetch(`${BASE}/api/admin/backup`, { headers: { Authorization: `Bearer ${admin}` } });
  assert.equal(res.status, 200);
  const buf = Buffer.from(await res.arrayBuffer());
  assert.equal(buf.slice(0, 15).toString(), 'SQLite format 3');
  const enc = await login('joao@axisobra.com.br');
  assert.equal((await api('/api/admin/backup', { token: enc })).status, 403);
});

// ---------------------------------------------------------------------------
// Perfis de acesso configuráveis e Gestão de Contas
// ---------------------------------------------------------------------------
const emptyPerms = () => ({});

test('lista de perfis traz os 4 perfis padrão e os módulos', async () => {
  const enc = await login('joao@axisobra.com.br');
  const res = await api('/api/roles', { token: enc });
  assert.equal(res.status, 200);
  const keys = res.data.roles.map((r) => r.key);
  for (const k of ['ADMIN', 'ENGENHEIRO', 'ENCARREGADO', 'FISCAL']) assert.ok(keys.includes(k));
  assert.ok(res.data.modules.some((m) => m.key === 'ACCOUNTS'));
});

test('perfil personalizado: cria, aplica permissões e não pode ser excluído em uso', async () => {
  const admin = await login('cesarsecco@gmail.com');
  const enc = await login('joao@axisobra.com.br');

  // Sem "manage_roles" não cria perfis
  assert.equal((await api('/api/roles', { method: 'POST', token: enc, body: { name: 'X' } })).status, 403);

  const created = await api('/api/roles', {
    method: 'POST',
    token: admin,
    body: {
      name: 'Técnico de Segurança',
      color: '#db2777',
      scope: 'LINKED',
      permissions: {
        DASHBOARD: { view: true },
        OCCURRENCES: { view: true, create: true, edit: true, special: { change_status: true } },
        EMPLOYEES: { view: true, edit: true },
        EQUIPMENTS: { view: true },
        RDO: { view: true }
      }
    }
  });
  assert.equal(created.status, 201);
  const key = created.data.key;
  assert.match(key, /^P_TECNICO_DE_SEGURANCA_/);

  const acc = await api('/api/users', {
    method: 'POST',
    token: admin,
    body: {
      name: 'Rafael Tonin',
      email: 'rafael@exemplo.com',
      first_access: 'PASSWORD',
      password: 'tecnico123',
      role: key,
      job_title: 'Técnico de Segurança do Trabalho',
      employment_type: 'TERCEIRIZADO',
      cpf: '123.456.789-09',
      assignments: [{ project_id: 1, role_in_project: 'TST frente norte', since_date: '2026-10-01' }]
    }
  });
  assert.equal(acc.status, 201);
  assert.equal(acc.data.must_change_password, 1);
  assert.equal(acc.data.projects[0].role_in_project, 'TST frente norte');

  const tst = await login('rafael@exemplo.com', 'tecnico123');
  const me = await api('/api/auth/me', { token: tst });
  assert.equal(me.data.user.role_info.name, 'Técnico de Segurança');

  // Pode ver e registrar ocorrências; não pode excluir; não acessa pluviometria nem contas
  assert.equal((await api('/api/occurrences', { token: tst })).status, 200);
  assert.equal((await api('/api/occurrences/1', { method: 'DELETE', token: tst })).status, 403);
  assert.equal((await api('/api/pluviometry', { token: tst })).status, 403);
  assert.equal((await api('/api/users', { token: tst })).status, 403);
  // RDO somente consulta
  assert.equal(
    (await api('/api/rdo', { method: 'POST', token: tst, body: { project_id: 1, rdo_date: '2026-08-01' } })).status,
    403
  );
  // Custos ocultos (sem "ver custos")
  const eq = await api('/api/equipments', { token: tst });
  assert.equal(eq.status, 200);
  assert.ok(eq.data.length > 0 && eq.data.every((e) => e.daily_cost === null));

  // Perfil em uso não pode ser excluído
  assert.equal((await api(`/api/roles/${key}`, { method: 'DELETE', token: admin })).status, 409);
  // Perfil padrão não pode ser excluído
  assert.equal((await api('/api/roles/FISCAL', { method: 'DELETE', token: admin })).status, 400);
  // Administrador não pode ser alterado
  assert.equal(
    (await api('/api/roles/ADMIN', { method: 'PUT', token: admin, body: { permissions: emptyPerms() } })).status,
    400
  );

  // Alterar o perfil vale na hora: tira "ver" de ocorrências
  const upd = await api(`/api/roles/${key}`, {
    method: 'PUT',
    token: admin,
    body: { permissions: { DASHBOARD: { view: true }, EMPLOYEES: { view: true } } }
  });
  assert.equal(upd.status, 200);
  assert.equal((await api('/api/occurrences', { token: tst })).status, 403);
});

test('alterar status de ocorrência exige a ação especial', async () => {
  const admin = await login('cesarsecco@gmail.com');
  const role = await api('/api/roles', {
    method: 'POST',
    token: admin,
    body: { name: 'Apontador', permissions: { OCCURRENCES: { view: true, create: true, edit: true } } }
  });
  await api('/api/users', {
    method: 'POST',
    token: admin,
    body: { name: 'Apontador Teste', email: 'apontador@exemplo.com', password: 'apont123', role: role.data.key, assignments: [{ project_id: 1 }] }
  });
  const t = await login('apontador@exemplo.com', 'apont123');
  const created = await api('/api/occurrences', {
    method: 'POST',
    token: t,
    body: { project_id: 1, title: 'Buraco na pista', type: 'SEGURANCA', severity: 'MEDIA', description: 'Teste' }
  });
  assert.equal(created.status, 201);
  const occ = created.data;
  const res = await api(`/api/occurrences/${occ.id}`, { method: 'PUT', token: t, body: { ...occ, status: 'RESOLVIDA' } });
  assert.equal(res.status, 403);
  const ok = await api(`/api/occurrences/${occ.id}`, { method: 'PUT', token: t, body: { ...occ, title: occ.title + ' (rev)' } });
  assert.equal(ok.status, 200);
});

test('ocorrência só pode ser alterada por quem a abriu ou por um administrador', async () => {
  const admin = await login('cesarsecco@gmail.com');
  const role = await api('/api/roles', {
    method: 'POST',
    token: admin,
    body: { name: 'Fiscal Campo', permissions: { OCCURRENCES: { view: true, create: true, edit: true, delete: true } } }
  });
  for (const [name, email] of [['Autor Ocorrência', 'autor@exemplo.com'], ['Outro Usuário', 'outro@exemplo.com']]) {
    await api('/api/users', {
      method: 'POST',
      token: admin,
      body: { name, email, password: 'senha123', role: role.data.key, assignments: [{ project_id: 1 }] }
    });
  }
  const autor = await login('autor@exemplo.com', 'senha123');
  const outro = await login('outro@exemplo.com', 'senha123');
  const created = await api('/api/occurrences', {
    method: 'POST',
    token: autor,
    body: { project_id: 1, title: 'Sinalização faltando', type: 'SEGURANCA', severity: 'ALTA', description: 'Placa caída' }
  });
  assert.equal(created.status, 201);
  const occ = created.data;
  const png =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

  // Outro usuário da mesma obra, mesmo com permissão de editar/excluir, é barrado
  const body = { ...occ, title: 'Alterado por outro' };
  assert.equal((await api(`/api/occurrences/${occ.id}`, { method: 'PUT', token: outro, body })).status, 403);
  assert.equal(
    (await api(`/api/occurrences/${occ.id}/photos`, { method: 'POST', token: outro, body: { photos: [{ base64: `data:image/png;base64,${png}` }] } })).status,
    403
  );
  assert.equal((await api(`/api/occurrences/${occ.id}`, { method: 'DELETE', token: outro })).status, 403);
  // Ver continua liberado
  const list = await api('/api/occurrences?projectId=1', { token: outro });
  assert.ok(list.data.some((o) => o.id === occ.id));

  // Autor edita e anexa foto; administrador também edita
  assert.equal((await api(`/api/occurrences/${occ.id}`, { method: 'PUT', token: autor, body: { ...occ, title: 'Rev autor' } })).status, 200);
  const ph = await api(`/api/occurrences/${occ.id}/photos`, { method: 'POST', token: autor, body: { photos: [{ base64: `data:image/png;base64,${png}` }] } });
  assert.equal(ph.status, 201);
  const photoId = ph.data.photos[0].id;
  assert.equal((await api(`/api/occurrence-photos/${photoId}`, { method: 'DELETE', token: outro })).status, 403);
  assert.equal((await api(`/api/occurrences/${occ.id}`, { method: 'PUT', token: admin, body: { ...occ, title: 'Rev admin' } })).status, 200);
  assert.equal((await api(`/api/occurrences/${occ.id}`, { method: 'DELETE', token: autor })).status, 200);
});

test('conta criada por convite: código do e-mail cria a senha e encerra o convite pendente', async () => {
  const admin = await login('cesarsecco@gmail.com');
  const email = 'convidada@exemplo.com';
  const acc = await api('/api/users', {
    method: 'POST',
    token: admin,
    body: { name: 'Juliana Matos', email, role: 'ENCARREGADO', first_access: 'INVITE' }
  });
  assert.equal(acc.status, 201);
  assert.equal(acc.data.invite_pending, 1);
  const code = await waitForCode(email, 'INVITE');
  assert.match(serverLog, /convite=1&email=convidada%40exemplo\.com&codigo=\d{6}/);

  const set = await api('/api/auth/reset-password', { method: 'POST', body: { email, code, newPassword: 'minhaSenha1' } });
  assert.equal(set.status, 200);
  await login(email, 'minhaSenha1');
  const after = await api(`/api/users/${acc.data.id}`, { token: admin });
  assert.equal(after.data.invite_pending, 0);
  assert.ok(after.data.last_login_at);
});

test('conta com prazo de acesso vencido não entra', async () => {
  const admin = await login('cesarsecco@gmail.com');
  const acc = await api('/api/users', {
    method: 'POST',
    token: admin,
    body: { name: 'Temporário', email: 'temp@exemplo.com', password: 'temp1234', role: 'FISCAL', access_expires_at: '2026-12-31' }
  });
  const t = await login('temp@exemplo.com', 'temp1234');
  await api(`/api/users/${acc.data.id}`, { method: 'PUT', token: admin, body: { access_expires_at: '2020-01-01' } });
  assert.equal((await api('/api/auth/login', { method: 'POST', body: { email: 'temp@exemplo.com', password: 'temp1234' } })).status, 401);
  assert.equal((await api('/api/projects', { token: t })).status, 401);
});

test('somente Administrador atribui o perfil Administrador', async () => {
  const admin = await login('cesarsecco@gmail.com');
  const role = await api('/api/roles', {
    method: 'POST',
    token: admin,
    body: { name: 'RH', permissions: { ACCOUNTS: { view: true, create: true, edit: true } } }
  });
  await api('/api/users', {
    method: 'POST',
    token: admin,
    body: { name: 'RH Teste', email: 'rh@exemplo.com', password: 'rhteste1', role: role.data.key }
  });
  const rh = await login('rh@exemplo.com', 'rhteste1');
  const esc = await api('/api/users', {
    method: 'POST',
    token: rh,
    body: { name: 'Novo Admin', email: 'novo.admin@exemplo.com', password: 'admin123', role: 'ADMIN' }
  });
  assert.equal(esc.status, 403);
  const ok = await api('/api/users', {
    method: 'POST',
    token: rh,
    body: { name: 'Novo Encarregado', email: 'novo.enc@exemplo.com', password: 'enc12345', role: 'ENCARREGADO' }
  });
  assert.equal(ok.status, 201);
  // RH não altera o próprio perfil
  assert.equal((await api(`/api/roles/${role.data.key}`, { method: 'PUT', token: rh, body: { name: 'RH+' } })).status, 403);
});

test('excluir obra: somente ADMIN, exige o código e apaga registros e arquivos', async () => {
  const admin = await login('cesarsecco@gmail.com');
  const png =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  const proj = await api('/api/projects', {
    method: 'POST',
    token: admin,
    body: { code: 'OBR-DEL-01', name: 'Obra para excluir', client: 'Teste', address: 'Rua A', city: 'Maringá', state: 'PR' }
  });
  assert.equal(proj.status, 201);
  const pid = proj.data.id;

  const photo = await api('/api/photos', {
    method: 'POST',
    token: admin,
    body: { project_id: pid, title: 'Foto', stage: 'ESTRUTURA', image_base64: `data:image/png;base64,${png}` }
  });
  assert.equal(photo.status, 201, JSON.stringify(photo.data));
  const occ = await api('/api/occurrences', {
    method: 'POST',
    token: admin,
    body: {
      project_id: pid,
      title: 'Ocorrência',
      type: 'SEGURANCA',
      severity: 'MEDIA',
      description: 'Teste',
      photos: [{ base64: `data:image/png;base64,${png}` }]
    }
  });
  assert.equal(occ.status, 201, JSON.stringify(occ.data));

  const uploads = path.join(tmpDir, 'uploads');
  const photoFile = path.join(uploads, path.basename(photo.data.image_url));
  assert.ok(fs.existsSync(photoFile));

  // Quem não é Administrador não exclui (nem consulta o resumo)
  await api(`/api/projects/${pid}/users`, { method: 'POST', token: admin, body: { user_id: 2 } });
  const enc = await login('joao@axisobra.com.br');
  assert.equal((await api(`/api/projects/${pid}`, { method: 'DELETE', token: enc, body: { confirm_code: 'OBR-DEL-01' } })).status, 403);
  assert.equal((await api(`/api/projects/${pid}/delete-summary`, { token: enc })).status, 403);

  const sum = await api(`/api/projects/${pid}/delete-summary`, { token: admin });
  assert.equal(sum.status, 200);
  // A foto enviada na ocorrência também mora no Registro Fotográfico (galeria única).
  assert.equal(sum.data.summary.photos, 2);
  assert.equal(sum.data.summary.occurrences, 1);
  assert.equal(sum.data.summary.occurrence_photos, 1);
  assert.equal(sum.data.summary.files, 2);
  assert.ok(sum.data.summary.files_bytes > 0);

  // Sem o código correto, nada é apagado
  assert.equal((await api(`/api/projects/${pid}`, { method: 'DELETE', token: admin })).status, 400);
  assert.equal((await api(`/api/projects/${pid}`, { method: 'DELETE', token: admin, body: { confirm_code: 'ERRADO' } })).status, 400);
  assert.ok(fs.existsSync(photoFile));

  const del = await api(`/api/projects/${pid}`, { method: 'DELETE', token: admin, body: { confirm_code: 'obr-del-01' } });
  assert.equal(del.status, 200, JSON.stringify(del.data));
  assert.equal(del.data.summary.files_deleted, 2);
  assert.ok(!fs.existsSync(photoFile));
  assert.equal((await api(`/api/projects/${pid}/delete-summary`, { token: admin })).status, 404);
  const occs = await api('/api/occurrences', { token: admin });
  assert.ok(!occs.data.some((o) => o.project_id === pid));
});

test('fluxo de atendimento: atribuir, encaminhar, devolver, não atendida e aceitar', async () => {
  const admin = await login('cesarsecco@gmail.com');
  const role = await api('/api/roles', {
    method: 'POST',
    token: admin,
    body: { name: 'Equipe Atendimento', permissions: { OCCURRENCES: { view: true, create: true, edit: true, special: { change_status: true } } } }
  });
  const ids = {};
  for (const [key, name] of [['dono', 'Dono Fluxo'], ['resp', 'Resp Fluxo'], ['resp2', 'Resp Dois'], ['fora', 'Fora Obra']]) {
    const r = await api('/api/users', {
      method: 'POST',
      token: admin,
      body: {
        name,
        email: `${key}.fluxo@exemplo.com`,
        password: 'senha123',
        role: role.data.key,
        assignments: key === 'fora' ? [] : [{ project_id: 1 }]
      }
    });
    assert.equal(r.status, 201, JSON.stringify(r.data));
    ids[key] = r.data.id;
  }
  const dono = await login('dono.fluxo@exemplo.com', 'senha123');
  const resp = await login('resp.fluxo@exemplo.com', 'senha123');
  const resp2 = await login('resp2.fluxo@exemplo.com', 'senha123');

  const occ = (
    await api('/api/occurrences', {
      method: 'POST',
      token: dono,
      body: { project_id: 1, title: 'Bueiro obstruído', type: 'CLIMA', severity: 'ALTA', description: 'Água na pista' }
    })
  ).data;

  // Lista de responsáveis possíveis não traz quem não está na obra
  const assignable = await api(`/api/occurrences/${occ.id}/assignable-users`, { token: dono });
  assert.equal(assignable.status, 200);
  assert.ok(assignable.data.some((u) => u.id === ids.resp));
  assert.ok(!assignable.data.some((u) => u.id === ids.fora));
  assert.equal(
    (await api(`/api/occurrences/${occ.id}/flow/assign`, { method: 'POST', token: dono, body: { to_user_id: ids.fora } })).status,
    400
  );

  // Só o dono atribui
  assert.equal(
    (await api(`/api/occurrences/${occ.id}/flow/assign`, { method: 'POST', token: resp, body: { to_user_id: ids.resp } })).status,
    403
  );
  const assigned = await api(`/api/occurrences/${occ.id}/flow/assign`, {
    method: 'POST',
    token: dono,
    body: { to_user_id: ids.resp, priority: 'ALTA', due_date: '2026-11-20', guidance: 'Liberar a faixa hoje' }
  });
  assert.equal(assigned.status, 200);
  assert.equal(assigned.data.status, 'EM_ANDAMENTO');
  assert.equal(assigned.data.assigned_to, ids.resp);
  assert.equal(assigned.data.assignee_name, 'Resp Fluxo');

  // Responsável recebeu alerta
  const n1 = await api('/api/notifications', { token: resp });
  assert.ok(n1.data.unread >= 1);
  assert.match(n1.data.items[0].message, /atribuiu a você/);

  // Com responsável, o dono não muda o status manualmente (só encerra)
  assert.equal(
    (await api(`/api/occurrences/${occ.id}`, { method: 'PUT', token: dono, body: { ...assigned.data, status: 'ABERTA' } })).status,
    409
  );

  // Outro usuário não responde; encaminhar exige orientação
  assert.equal(
    (await api(`/api/occurrences/${occ.id}/flow/respond`, { method: 'POST', token: resp2, body: { action: 'RETURN', response: 'x' } })).status,
    403
  );
  assert.equal(
    (
      await api(`/api/occurrences/${occ.id}/flow/respond`, {
        method: 'POST',
        token: resp,
        body: { action: 'FORWARD', response: 'Sinalizei', to_user_id: ids.resp2 }
      })
    ).status,
    400
  );
  const png =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  const fwd = await api(`/api/occurrences/${occ.id}/flow/respond`, {
    method: 'POST',
    token: resp,
    body: {
      action: 'FORWARD',
      response: 'Sinalizei a faixa',
      to_user_id: ids.resp2,
      guidance: 'Mobilizar retroescavadeira',
      priority: 'URGENTE',
      photos: [{ base64: `data:image/png;base64,${png}` }]
    }
  });
  assert.equal(fwd.status, 200);
  assert.equal(fwd.data.assigned_to, ids.resp2);
  const nDono = await api('/api/notifications', { token: dono });
  assert.ok(nDono.data.items.some((n) => /encaminhada por Resp Fluxo para atendimento de Resp Dois/.test(n.message)));

  // Novo responsável devolve ao dono
  const ret = await api(`/api/occurrences/${occ.id}/flow/respond`, {
    method: 'POST',
    token: resp2,
    body: { action: 'RETURN', response: 'Desobstruído' }
  });
  assert.equal(ret.data.status, 'AGUARDANDO_VALIDACAO');
  assert.equal(ret.data.assigned_to, null);

  // Dono marca como não atendida: motivo obrigatório
  assert.equal(
    (await api(`/api/occurrences/${occ.id}/flow/assign`, { method: 'POST', token: dono, body: { to_user_id: ids.resp2 } })).status,
    400
  );
  const reopen = await api(`/api/occurrences/${occ.id}/flow/assign`, {
    method: 'POST',
    token: dono,
    body: { to_user_id: ids.resp2, reason: 'Ainda acumula água' }
  });
  assert.equal(reopen.data.status, 'EM_ANDAMENTO');
  await api(`/api/occurrences/${occ.id}/flow/respond`, { method: 'POST', token: resp2, body: { action: 'RETURN', response: 'Ajustei a saída' } });

  // Só o dono aceita
  assert.equal((await api(`/api/occurrences/${occ.id}/flow/accept`, { method: 'POST', token: resp2 })).status, 403);
  const acc = await api(`/api/occurrences/${occ.id}/flow/accept`, { method: 'POST', token: dono, body: { note: 'Ok' } });
  assert.equal(acc.status, 200);
  assert.equal(acc.data.status, 'RESOLVIDA');
  assert.ok(acc.data.resolved_at);

  // Trilha completa com datas e foto na etapa certa
  const steps = (await api(`/api/occurrences/${occ.id}/steps`, { token: dono })).data;
  assert.deepEqual(steps.map((s) => [s.kind, s.outcome]), [
    ['ASSIGN', 'FORWARDED'],
    ['FORWARD', 'RETURNED'],
    ['REOPEN', 'RETURNED']
  ]);
  assert.equal(steps[0].priority, 'ALTA');
  assert.equal(steps[0].due_date, '2026-11-20');
  assert.equal(steps[0].response, 'Sinalizei a faixa');
  assert.equal(steps[0].photos.length, 1);
  assert.ok(steps.every((s) => s.received_at && s.responded_at));
  assert.match(steps[2].guidance, /Ainda acumula água/);

  // Marcar alertas como lidos
  await api('/api/notifications/read', { method: 'POST', token: resp2, body: {} });
  assert.equal((await api('/api/notifications', { token: resp2 })).data.unread, 0);
});

test('fotos do Registro Fotográfico usadas em ocorrência nova e existente', async () => {
  const admin = await login('cesarsecco@gmail.com');
  const png =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  const newPhoto = async (title) => {
    const r = await api('/api/photos', {
      method: 'POST',
      token: admin,
      body: {
        project_id: 1,
        title,
        stage: 'ESTRUTURA',
        location_area: 'km 42+300',
        taken_at: '2026-11-05',
        image_base64: `data:image/png;base64,${png}`
      }
    });
    assert.equal(r.status, 201, JSON.stringify(r.data));
    return r.data;
  };
  const p1 = await newPhoto('Trinca na faixa direita');
  const p2 = await newPhoto('Trinca, vista geral');

  const role = await api('/api/roles', {
    method: 'POST',
    token: admin,
    body: { name: 'Gestor Fotos', permissions: { PHOTOS: { view: true }, OCCURRENCES: { view: true, create: true, edit: true } } }
  });
  for (const [name, email] of [['Dono Foto', 'dono.foto@exemplo.com'], ['Gestor Foto', 'gestor.foto@exemplo.com']]) {
    await api('/api/users', {
      method: 'POST',
      token: admin,
      body: { name, email, password: 'senha123', role: role.data.key, assignments: [{ project_id: 1 }] }
    });
  }
  const dono = await login('dono.foto@exemplo.com', 'senha123');
  const gestor = await login('gestor.foto@exemplo.com', 'senha123');

  // Nova ocorrência a partir da foto: mesmo arquivo, origem guardada
  const created = await api('/api/occurrences', {
    method: 'POST',
    token: dono,
    body: {
      project_id: 1,
      title: 'Trinca longitudinal',
      type: 'QUALIDADE',
      severity: 'ALTA',
      description: 'Constatado no Registro Fotográfico',
      library_photos: [{ photo_id: p1.id, phase: 'REGISTRO' }]
    }
  });
  assert.equal(created.status, 201, JSON.stringify(created.data));
  const occ = created.data;
  assert.equal(occ.photos.length, 1);
  assert.equal(occ.photos[0].source_photo_id, p1.id);
  assert.equal(occ.photos[0].image_url, p1.image_url);
  assert.equal(occ.photos[0].caption, 'Trinca na faixa direita');
  assert.equal(occ.photos[0].source_title, 'Trinca na faixa direita');

  // Foto de outra obra não entra
  const other = await api('/api/occurrences', {
    method: 'POST',
    token: admin,
    body: { project_id: 2, title: 'X', type: 'QUALIDADE', severity: 'ALTA', description: 'X', library_photos: [{ photo_id: p1.id }] }
  });
  assert.equal(other.status, 400);

  // Quem não abriu a ocorrência, mas pode editar ocorrências, anexa fotos
  const dup = await api(`/api/occurrences/${occ.id}/photos/from-library`, {
    method: 'POST',
    token: gestor,
    body: { photo_ids: [p1.id] }
  });
  assert.equal(dup.status, 409);
  const att = await api(`/api/occurrences/${occ.id}/photos/from-library`, {
    method: 'POST',
    token: gestor,
    body: { photo_ids: [p1.id, p2.id], phase: 'TRATATIVA', note: 'A trinca avançou' }
  });
  assert.equal(att.status, 201, JSON.stringify(att.data));
  assert.equal(att.data.added, 1);
  assert.equal(att.data.skipped, 1);
  assert.equal(att.data.photos.length, 2);
  assert.equal(att.data.photos[1].phase, 'TRATATIVA');
  const hist = (await api(`/api/occurrences/${occ.id}/history`, { token: dono })).data;
  assert.match(hist[hist.length - 1].note, /Gestor Foto anexou 1 foto do Registro Fotográfico \(05\/11\/2026, km 42\+300\): A trinca avançou/);
  const notes = (await api('/api/notifications', { token: dono })).data;
  assert.ok(notes.items.some((n) => n.kind === 'PHOTOS_ADDED' && n.occurrence_id === occ.id));

  // Mas não pode editar nem apagar a ocorrência de outra pessoa
  assert.equal((await api(`/api/occurrences/${occ.id}`, { method: 'DELETE', token: gestor })).status, 403);

  // Perfil só de consulta não anexa
  await api('/api/users', {
    method: 'POST',
    token: admin,
    body: { name: 'Fiscal Fotos', email: 'fiscal.fotos@exemplo.com', password: 'senha123', role: 'FISCAL', assignments: [{ project_id: 1 }] }
  });
  const fiscal = await login('fiscal.fotos@exemplo.com', 'senha123');
  assert.equal(
    (await api(`/api/occurrences/${occ.id}/photos/from-library`, { method: 'POST', token: fiscal, body: { photo_ids: [p2.id] } })).status,
    403
  );

  // Selo na galeria
  const gallery = (await api('/api/photos?projectId=1', { token: admin })).data;
  assert.deepEqual(gallery.find((p) => p.id === p1.id).occurrences.map((o) => o.id), [occ.id]);

  // Foto que é evidência de ocorrência não pode ser excluída da galeria
  const filePath = path.join(tmpDir, 'uploads', path.basename(p1.image_url));
  const blocked = await api(`/api/photos/${p1.id}`, { method: 'DELETE', token: admin });
  assert.equal(blocked.status, 409);
  assert.deepEqual(blocked.data.occurrences.map((o) => o.id), [occ.id]);
  assert.ok(fs.existsSync(filePath));

  // Excluir a ocorrência mantém as fotos enviadas pela galeria
  const file2 = path.join(tmpDir, 'uploads', path.basename(p2.image_url));
  assert.equal((await api(`/api/occurrences/${occ.id}`, { method: 'DELETE', token: admin })).status, 200);
  assert.ok(fs.existsSync(filePath), 'foto da galeria continua');
  assert.ok(fs.existsSync(file2), 'foto do Registro Fotográfico continua');
  // Sem a ocorrência, a foto pode ser excluída
  assert.equal((await api(`/api/photos/${p1.id}`, { method: 'DELETE', token: admin })).status, 200);
  assert.ok(!fs.existsSync(filePath), 'arquivo sem uso deveria ser removido');
});

test('backup completo em ZIP (banco + uploads) disponível somente para quem tem permissão', async () => {
  const admin = await login('cesarsecco@gmail.com');
  const res = await fetch(`${BASE}/api/admin/backup-full`, {
    headers: { Authorization: `Bearer ${admin}` }
  });
  assert.equal(res.status, 200);
  assert.ok((res.headers.get('content-type') || '').includes('zip'));
  const buf = Buffer.from(await res.arrayBuffer());
  assert.ok(buf.length > 100);
  // Assinatura mágica de arquivo ZIP: "PK"
  assert.equal(buf[0], 0x50);
  assert.equal(buf[1], 0x4b);

  const fiscal = await login('fiscal.fotos@exemplo.com', 'senha123');
  const denied = await fetch(`${BASE}/api/admin/backup-full`, {
    headers: { Authorization: `Bearer ${fiscal}` }
  });
  assert.equal(denied.status, 403);
});

test('dashboard retorna estatísticas de RDO e alertas operacionais (ASO, manutenção, ocorrências)', async () => {
  const admin = await login('cesarsecco@gmail.com');
  const res = await api('/api/dashboard?projectId=ALL', { token: admin });
  assert.equal(res.status, 200);
  assert.ok(res.data.rdoStats && typeof res.data.rdoStats.total === 'number');
  assert.ok(res.data.alerts && Array.isArray(res.data.alerts.expiringAso));
  assert.ok(Array.isArray(res.data.alerts.dueMaintenances));
  assert.ok(Array.isArray(res.data.alerts.overdueOccurrences));
  assert.equal(typeof res.data.alerts.myPendingOccurrencesCount, 'number');
});

// ----------------------------------------------------------------------------
// Prévia e confirmação da geração em lote; contadores de RDO do painel x lista.
// ----------------------------------------------------------------------------
const listRdos = async (token, projectId, query = '') =>
  (await api(`/api/rdo?projectId=${projectId}&order=ASC${query}`, { token })).data;

test('prévia do lote não grava nada e mostra folhas a criar, existentes, domingos, feriados e chuva', async () => {
  const admin = await login('cesarsecco@gmail.com');
  const from = '2029-11-01';
  const to = '2029-11-30';
  // Folhas já existentes no período: uma finalizada e uma em rascunho.
  assert.equal((await api('/api/rdo', { method: 'POST', token: admin, body: { project_id: 1, rdo_date: '2029-11-05', status: 'final', recurring_suggestions: [] } })).status, 200);
  assert.equal((await api('/api/rdo', { method: 'POST', token: admin, body: { project_id: 1, rdo_date: '2029-11-06', contractor_notes: 'manter' } })).status, 200);
  const pluv = await api('/api/pluviometry', {
    method: 'POST', token: admin,
    body: { project_id: 1, record_date: '2029-11-08', morning_weather: 'SOL', afternoon_weather: 'CHUVA_FRACA', rainfall_mm: 7 }
  });
  assert.equal(pluv.status, 201);

  const before = await listRdos(admin, 1, `&fromDate=${from}&toDate=${to}`);
  const preview = await api('/api/rdo/batch/preview', {
    method: 'POST', token: admin, body: { project_id: 1, include_empty: true, fromDate: from, toDate: to }
  });
  assert.equal(preview.status, 200);
  const after = await listRdos(admin, 1, `&fromDate=${from}&toDate=${to}`);
  assert.deepEqual(after, before, 'a prévia não pode criar nem alterar folhas');

  const p = preview.data;
  assert.equal(p.project.id, 1);
  assert.equal(p.from_date, from);
  assert.equal(p.to_date, to);
  assert.equal(p.days_in_scope, 30);
  assert.equal(p.existing.count, 2);
  assert.equal(p.existing.final_count, 1);
  assert.equal(p.existing.draft_count, 1);
  assert.equal(p.to_create.count, 28);
  assert.equal(p.with_photos + p.without_photos, 28);
  // Domingos de nov/2029: 4, 11, 18, 25.
  assert.deepEqual(p.sundays.dates, ['2029-11-04', '2029-11-11', '2029-11-18', '2029-11-25']);
  // Feriados nacionais: 02/11, 15/11 e 20/11.
  assert.deepEqual(p.holidays.items.map((h) => h.date), ['2029-11-02', '2029-11-15', '2029-11-20']);
  assert.deepEqual(p.rain_days.dates, ['2029-11-08']);
  assert.equal(p.existing_rule, 'ignore');
});

test('prévia do lote exige a permissão de gerar em lote e acesso à obra', async () => {
  const admin = await login('cesarsecco@gmail.com');
  const criado = await api('/api/users', {
    method: 'POST', token: admin,
    body: { name: 'Fiscal lote', email: 'fiscal.lote@exemplo.com', password: 'fiscal123', role: 'FISCAL', projectIds: [1] }
  });
  assert.equal(criado.status, 201);
  const fiscal = await login('fiscal.lote@exemplo.com', 'fiscal123');
  const body = { project_id: 1, include_empty: true, fromDate: '2029-12-01', toDate: '2029-12-02' };
  assert.equal((await api('/api/rdo/batch/preview', { method: 'POST', token: fiscal, body })).status, 403);
  const enc = await login('joao@axisobra.com.br');
  assert.equal((await api('/api/rdo/batch/preview', { method: 'POST', token: enc, body: { ...body, project_id: 2 } })).status, 403);
});

test('geração em lote com quantidade diferente da prévia não grava nada', async () => {
  const admin = await login('cesarsecco@gmail.com');
  const body = { project_id: 1, include_empty: true, fromDate: '2030-01-07', toDate: '2030-01-09' };
  const preview = await api('/api/rdo/batch/preview', { method: 'POST', token: admin, body });
  assert.equal(preview.data.to_create.count, 3);
  // Entre a prévia e a confirmação, alguém cria uma folha do período.
  assert.equal((await api('/api/rdo', { method: 'POST', token: admin, body: { project_id: 1, rdo_date: '2030-01-08' } })).status, 200);
  const res = await api('/api/rdo/batch', { method: 'POST', token: admin, body: { ...body, expected_create_count: 3 } });
  assert.equal(res.status, 409);
  assert.equal(res.data.to_create_count, 2);
  const list = await listRdos(admin, 1, '&fromDate=2030-01-07&toDate=2030-01-09');
  assert.deepEqual(list.map((r) => r.rdo_date), ['2030-01-08']);
});

test('confirmar o lote cria só as folhas novas e não altera nem finaliza as existentes', async () => {
  const admin = await login('cesarsecco@gmail.com');
  const from = '2030-02-01';
  const to = '2030-02-05';
  const fin = await api('/api/rdo', { method: 'POST', token: admin, body: { project_id: 1, rdo_date: '2030-02-02', status: 'final', contractor_notes: 'finalizada antes', recurring_suggestions: [] } });
  const draft = await api('/api/rdo', { method: 'POST', token: admin, body: { project_id: 1, rdo_date: '2030-02-03', contractor_notes: 'rascunho antes' } });
  const snapshot = async (date) => (await api(`/api/rdo/by-date?projectId=1&date=${date}`, { token: admin })).data;
  const finBefore = await snapshot('2030-02-02');
  const draftBefore = await snapshot('2030-02-03');

  const preview = await api('/api/rdo/batch/preview', { method: 'POST', token: admin, body: { project_id: 1, include_empty: true, fromDate: from, toDate: to } });
  assert.equal(preview.data.to_create.count, 3);
  const res = await api('/api/rdo/batch', {
    method: 'POST', token: admin,
    body: { project_id: 1, include_empty: true, fromDate: from, toDate: to, expected_create_count: preview.data.to_create.count }
  });
  assert.equal(res.status, 200);
  assert.deepEqual(res.data.created, ['2030-02-01', '2030-02-04', '2030-02-05']);
  assert.deepEqual(res.data.skipped_existing, ['2030-02-02', '2030-02-03']);
  assert.equal(res.data.failed_count, 0);

  const finAfter = await snapshot('2030-02-02');
  const draftAfter = await snapshot('2030-02-03');
  assert.equal(finAfter.id, fin.data.id);
  assert.equal(finAfter.status, 'final');
  assert.equal(finAfter.contractor_notes, finBefore.contractor_notes);
  assert.equal(finAfter.updated_at, finBefore.updated_at);
  assert.equal(draftAfter.id, draft.data.id);
  assert.equal(draftAfter.status, 'draft');
  assert.equal(draftAfter.contractor_notes, draftBefore.contractor_notes);
  const list = await listRdos(admin, 1, `&fromDate=${from}&toDate=${to}`);
  assert.equal(list.length, 5, 'nenhuma folha duplicada');
  assert.equal(list.filter((r) => r.status === 'final').length, 1, 'o lote não finaliza folhas');
});

test('contadores de RDO do painel batem com a lista para a mesma obra e não misturam obras', async () => {
  const admin = await login('cesarsecco@gmail.com');
  const count = (list) => ({
    total: list.length,
    finalCount: list.filter((r) => r.status === 'final').length,
    draftCount: list.filter((r) => r.status !== 'final').length
  });
  for (const pid of [1, 2]) {
    const dash = await api(`/api/dashboard?projectId=${pid}`, { token: admin });
    assert.equal(dash.status, 200);
    const list = await listRdos(admin, pid);
    const expected = count(list);
    assert.equal(dash.data.rdoStats.total, expected.total, `total da obra ${pid}`);
    assert.equal(dash.data.rdoStats.finalCount, expected.finalCount, `finalizadas da obra ${pid}`);
    assert.equal(dash.data.rdoStats.draftCount, expected.draftCount, `rascunhos da obra ${pid}`);
    // Indicador do mês: mesmo critério aplicado só às datas do mês atual.
    const month = dash.data.rdoStats.currentMonth;
    const monthList = list.filter((r) => r.rdo_date.startsWith(month));
    assert.equal(dash.data.rdoStats.currentMonthDraftCount, count(monthList).draftCount);
    assert.equal(dash.data.rdoStats.currentMonthFinalCount, count(monthList).finalCount);
  }
  // Nova folha na obra 2 muda só o contador da obra 2.
  const before1 = (await api('/api/dashboard?projectId=1', { token: admin })).data.rdoStats;
  const before2 = (await api('/api/dashboard?projectId=2', { token: admin })).data.rdoStats;
  assert.equal((await api('/api/rdo', { method: 'POST', token: admin, body: { project_id: 2, rdo_date: '2030-03-10' } })).status, 200);
  const after1 = (await api('/api/dashboard?projectId=1', { token: admin })).data.rdoStats;
  const after2 = (await api('/api/dashboard?projectId=2', { token: admin })).data.rdoStats;
  assert.deepEqual(after1, before1);
  assert.equal(after2.total, before2.total + 1);
  assert.equal(after2.draftCount, before2.draftCount + 1);
  const all = (await api('/api/dashboard?projectId=ALL', { token: admin })).data.rdoStats;
  assert.equal(all.total, after1.total + after2.total + (await listRdos(admin, 'ALL')).filter((r) => ![1, 2].includes(r.project_id)).length);
});

test('painel de usuário sem obra traz contadores de RDO zerados com o mesmo formato', async () => {
  const admin = await login('cesarsecco@gmail.com');
  const criado = await api('/api/users', {
    method: 'POST', token: admin,
    body: { name: 'Sem obra painel', email: 'sem.obra.painel@exemplo.com', password: 'semobra123', role: 'ENGENHEIRO', projectIds: [] }
  });
  assert.equal(criado.status, 201);
  const token = await login('sem.obra.painel@exemplo.com', 'semobra123');
  const dash = await api('/api/dashboard?projectId=ALL', { token });
  assert.equal(dash.status, 200);
  assert.equal(dash.data.projectsCount, 0);
  assert.deepEqual(
    { total: dash.data.rdoStats.total, finalCount: dash.data.rdoStats.finalCount, draftCount: dash.data.rdoStats.draftCount },
    { total: 0, finalCount: 0, draftCount: 0 }
  );
  assert.ok(Array.isArray(dash.data.alerts.expiringAso));
});

test('bases pluviométricas: migração cria bases a partir da chuva que já estava nas obras', async () => {
  const admin = await login('cesarsecco@gmail.com');
  const st = await api('/api/rain-stations', { token: admin });
  assert.equal(st.status, 200);
  const ownOfP1 = st.data.find((s) => s.kind === 'OBRA' && s.links.some((l) => l.project_id === 1));
  assert.ok(ownOfP1, 'obra 1 (só lançamentos manuais) ganha o pluviômetro da obra');
  assert.ok(ownOfP1.days >= 5);
  // Nenhum número mudou: a chuva da obra continua a mesma
  const rows = (await api('/api/pluviometry?projectId=1', { token: admin })).data;
  const d27 = rows.find((r) => r.record_date === '2026-10-27');
  assert.equal(d27.rainfall_mm, 34.5);
  assert.equal(d27.station_id, ownOfP1.id);
});

test('bases pluviométricas: importa uma vez e as obras vinculadas recebem; ajuste local prevalece', async () => {
  const admin = await login('cesarsecco@gmail.com');
  const created = await api('/api/rain-stations', { method: 'POST', token: admin, body: { name: 'INMET - A835 Maringá (PR)', kind: 'INMET' } });
  assert.equal(created.status, 201);
  assert.equal(created.data.code, 'A835');
  const sid = created.data.id;
  assert.equal((await api('/api/rain-stations', { method: 'POST', token: admin, body: { name: 'Outra', code: 'A835' } })).status, 409);

  for (const pid of [2, 3]) {
    const l = await api(`/api/rain-stations/project/${pid}`, { method: 'POST', token: admin, body: { station_id: sid, valid_from: '2031-01-01' } });
    assert.equal(l.status, 201);
  }

  const records = [
    { record_date: '2031-01-05', rainfall_mm: 5 },
    { record_date: '2031-01-06', rainfall_mm: 0, no_data: true },
    { record_date: '2031-01-07', rainfall_mm: 32, morning_mm: 2, afternoon_mm: 30, night_mm: 0 }
  ];
  const prev = await api(`/api/rain-stations/${sid}/import/preview`, { method: 'POST', token: admin, body: { records } });
  assert.equal(prev.status, 200);
  assert.deepEqual(prev.data.counts, { new: 2, diff: 0, same: 0, no_data: 1 });
  assert.deepEqual(prev.data.projects.map((p) => p.id).sort(), [2, 3]);

  const imp = await api(`/api/rain-stations/${sid}/import`, { method: 'POST', token: admin, body: { records, mode: 'KEEP' } });
  assert.equal(imp.status, 201);
  assert.equal(imp.data.created, 2);
  assert.equal(imp.data.no_data, 1);
  assert.equal(imp.data.project_list.length, 2);

  const dayOf = async (pid, date) => (await api(`/api/pluviometry?projectId=${pid}`, { token: admin })).data.find((r) => r.record_date === date);
  const p2 = await dayOf(2, '2031-01-07');
  assert.equal(p2.rainfall_mm, 32);
  assert.equal(p2.work_impact, 'PARALISACAO_TOTAL');
  assert.equal(await dayOf(2, '2031-01-06'), undefined, 'dia sem dado do INMET não é gravado como 0 mm');
  // Dia diário (sem turnos) vai para a Tarde
  assert.equal((await dayOf(3, '2031-01-05')).afternoon_mm, 5);

  // Obra 2 mediu outro valor no canteiro: vira ajuste local
  await api(`/api/pluviometry/${(await dayOf(2, '2031-01-05')).id}`, { method: 'PUT', token: admin, body: { rainfall_mm: 9, notes: 'Pluviômetro do km 12' } });
  assert.equal((await dayOf(2, '2031-01-05')).local_override, 1);

  // Reimporta com valor diferente: KEEP mantém a base; UPDATE troca e chega só em quem não ajustou
  const changed = [{ record_date: '2031-01-05', rainfall_mm: 7 }];
  const keep = await api(`/api/rain-stations/${sid}/import`, { method: 'POST', token: admin, body: { records: changed, mode: 'KEEP' } });
  assert.equal(keep.data.kept, 1);
  assert.equal((await dayOf(3, '2031-01-05')).rainfall_mm, 5);
  const upd = await api(`/api/rain-stations/${sid}/import`, { method: 'POST', token: admin, body: { records: changed, mode: 'UPDATE' } });
  assert.equal(upd.data.updated, 1);
  assert.equal((await dayOf(3, '2031-01-05')).rainfall_mm, 7);
  const p2after = await dayOf(2, '2031-01-05');
  assert.equal(p2after.rainfall_mm, 9);
  assert.equal(p2after.notes, 'Pluviômetro do km 12');

  // Base em uso não pode ser excluída
  assert.equal((await api(`/api/rain-stations/${sid}`, { method: 'DELETE', token: admin })).status, 409);

  // Tirar o vínculo da obra 3 remove os dias que vieram dessa base
  const links3 = (await api('/api/rain-stations/project/3', { token: admin })).data;
  const link = links3.find((l) => l.station_id === sid);
  const del = await api(`/api/rain-stations/project/3/${link.id}`, { method: 'DELETE', token: admin });
  assert.equal(del.status, 200);
  assert.equal(await dayOf(3, '2031-01-05'), undefined);
  // A obra 3 continua com a chuva anterior (seed) da base própria
  assert.ok(await dayOf(3, '2026-10-29'));
});

test('bases pluviométricas: perfil sem pluviometria não importa', async () => {
  const tst = await login('rafael@exemplo.com', 'tecnico123');
  assert.equal((await api('/api/rain-stations/1/import', { method: 'POST', token: tst, body: { records: [{ record_date: '2031-02-01', rainfall_mm: 1 }] } })).status, 403);
});

test('galeria única: foto enviada na ocorrência vai para o Registro Fotográfico como evidência', async () => {
  const admin = await login('cesarsecco@gmail.com');
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  const date = '2029-03-14';

  // Fotos antigas das ocorrências já foram levadas para a galeria (todas com origem)
  const all = (await api('/api/occurrences?projectId=1', { token: admin })).data;
  assert.ok(all.every((o) => (o.photos || []).every((p) => p.source_photo_id)), 'toda foto de ocorrência tem foto na galeria');

  await api('/api/rdo', { method: 'POST', token: admin, body: { project_id: 1, rdo_date: date, services_developed: ['LIMPEZA'] } });
  const occ = (
    await api('/api/occurrences', {
      method: 'POST',
      token: admin,
      body: {
        project_id: 1, title: 'Marcação NS marginal', type: 'SEGURANCA', severity: 'BAIXA', description: 'Teste', occurrence_date: date,
        photos: [{ base64: `data:image/png;base64,${png}`, caption: '208116', phase: 'REGISTRO', latitude: -23.41, longitude: -51.93, gps_source: 'DEVICE' }]
      }
    })
  ).data;
  const link = occ.photos[0];
  assert.ok(link.source_photo_id);
  assert.equal(link.source_in_report, 0);

  // Na galeria: evidência, fora do relatório, sem serviço no RDO, com a fase no selo
  const photo = (await api(`/api/photos/${link.source_photo_id}`, { token: admin })).data;
  assert.equal(photo.origin, 'OCORRENCIA');
  assert.equal(photo.in_report, 0);
  assert.equal(photo.is_service, 0);
  assert.equal(photo.taken_at, date);
  assert.equal(photo.title, '208116');
  assert.equal(Number(photo.latitude), -23.41);
  assert.deepEqual(photo.occurrences.map((o) => [o.id, o.phase]), [[occ.id, 'REGISTRO']]);
  const rdo = (await api(`/api/rdo/by-date?projectId=1&date=${date}`, { token: admin })).data;
  assert.ok(!JSON.parse(rdo.services_developed).includes('208116'), 'evidência não vira serviço no RDO');

  // ★ relatório em lote
  const flags = await api('/api/photos/report-flags', { method: 'POST', token: admin, body: { photo_ids: [photo.id], in_report: true } });
  assert.equal(flags.status, 200);
  assert.equal((await api(`/api/photos/${photo.id}`, { token: admin })).data.in_report, 1);

  // Marcar como serviço executado: o título entra no RDO
  await api(`/api/photos/${photo.id}`, { method: 'PUT', token: admin, body: { is_service: true } });
  const semRelatorio = (await api(`/api/rdo/by-date?projectId=1&date=${date}`, { token: admin })).data;
  assert.ok(!JSON.parse(semRelatorio.services_developed).includes('208116'), 'fora de relatório criado não vai para o RDO');
  await api('/api/photos/reports', { method: 'POST', token: admin, body: { project_id: 1, title: 'Evidências', report_date: date, photo_ids: [photo.id] } });
  const rdo2 = (await api(`/api/rdo/by-date?projectId=1&date=${date}`, { token: admin })).data;
  assert.ok(JSON.parse(rdo2.services_developed).includes('208116'));
  await api(`/api/photos/${photo.id}`, { method: 'PUT', token: admin, body: { is_service: false, in_report: false } });

  // Ajustar a localização pela galeria vale na ocorrência e fica no histórico dela
  await api(`/api/photos/${photo.id}`, { method: 'PUT', token: admin, body: { latitude: -23.5, longitude: -51.8, gps_source: 'MANUAL' } });
  const occ2 = (await api('/api/occurrences?projectId=1', { token: admin })).data.find((o) => o.id === occ.id);
  assert.equal(Number(occ2.photos[0].latitude), -23.5);
  const hist = (await api(`/api/occurrences/${occ.id}/history`, { token: admin })).data;
  assert.ok((Array.isArray(hist) ? hist : hist.history || []).some((h) => /ajustou a localização/.test(h.note)), 'histórico registra a localização');

  // Não pode excluir pela galeria; tirar da ocorrência com "excluir também da galeria" apaga a foto
  assert.equal((await api(`/api/photos/${photo.id}`, { method: 'DELETE', token: admin })).status, 409);
  const del = await api(`/api/occurrence-photos/${link.id}?alsoGallery=1`, { method: 'DELETE', token: admin });
  assert.equal(del.data.gallery_removed, true);
  assert.equal((await api(`/api/photos/${photo.id}`, { token: admin })).status, 404);

  // Excluir a ocorrência leva junto a evidência que não tem outro uso
  const ph2 = await api(`/api/occurrences/${occ.id}/photos`, { method: 'POST', token: admin, body: { photos: [{ base64: `data:image/png;base64,${png}`, phase: 'CONCLUSAO' }] } });
  const ev2 = ph2.data.photos.find((p) => p.phase === 'CONCLUSAO').source_photo_id;
  assert.equal((await api(`/api/photos/${ev2}`, { token: admin })).data.taken_at.length, 10);
  await api(`/api/occurrences/${occ.id}`, { method: 'DELETE', token: admin });
  assert.equal((await api(`/api/photos/${ev2}`, { token: admin })).status, 404);
});

test('versão pública acompanha o histórico e preserva as contagens após o PR 50', async () => {
  const version = await api('/api/versao');
  const news = await api('/api/novidades');
  assert.equal(version.status, 200);
  assert.equal(news.status, 200);
  assert.equal(version.data.numero, news.data.historico[0].numero);
  const history = new Map(news.data.historico.map(h => [h.pr, h.numero]));
  assert.equal(history.get(50), '50.14.16.9.9.11');
  assert.equal(history.get(53), '53.14.17.12.10.12');
  assert.equal(history.get(54), '54.14.17.12.10.13');
});

test('RDO consulta somente a base vigente e preserva zero local', async () => {
  const token = await login('cesarsecco@gmail.com');
  const post = (url, body) => api(url, { method: 'POST', token, body });
  const date = '2036-12-01';
  const day = async pid => (await api(`/api/rdo/by-date?projectId=${pid}&date=${date}`, { token })).data;
  const station = await post('/api/rain-stations', { name: 'INMET - A999 Teste', kind: 'INMET', code: 'A999' });
  const sid = station.data.id;
  assert.equal((await post('/api/rain-stations/project/2', { station_id: sid, valid_from: date })).status, 201);
  assert.equal((await post(`/api/rain-stations/${sid}/import`, {
    records: [{ record_date: date, rainfall_mm: 7.4, morning_mm: 7.4 }], mode: 'KEEP'
  })).status, 201);
  // Simula a falta do boletim materializado no banco temporário.
  const db = new (require('node:sqlite').DatabaseSync)(path.join(tmpDir, 'axis_obra.db'));
  try {
    assert.equal(db.prepare('DELETE FROM pluviometry WHERE project_id=? AND record_date=?').run(2, date).changes, 1);
  } finally { db.close(); }
  const sheet = await day(2);
  assert.equal(sheet.precipitation_mm, 7.4);
  assert.equal(sheet.pluviometry.morning_mm, 7.4);
  assert.equal(sheet.weather_condition, 'CHUVOSO');
  assert.equal((await day(3)).precipitation_mm, null);
  const saved = await post('/api/rdo', { project_id: 2, rdo_date: date, precipitation_mm: 0 });
  assert.equal(saved.data.precipitation_mm, 7.4);
  assert.equal((await day(2)).precipitation_mm, 7.4);
  await post('/api/pluviometry', { project_id: 2, record_date: date, rainfall_mm: 0, morning_weather: 'SOL', afternoon_weather: 'SOL' });
  assert.equal((await day(2)).precipitation_mm, 0);
});

test('foto automática acompanha a pluviometria posterior e respeita edição manual', async () => {
  const token = await login('cesarsecco@gmail.com');
  const date = '2034-08-23';
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  const created = await api('/api/photos', { method: 'POST', token, body: {
    project_id: 1, taken_at: date, title: 'Teste clima', stage: 'ESTRUTURA', weather_condition: 'AUTO',
    image_base64: `data:image/png;base64,${png}`
  } });
  assert.equal(created.data.weather_condition, 'PENDENTE');
  const url = '/api/photos/' + created.data.id;
  const read = async () => (await api(url, { token })).data;
  const rain = await api('/api/pluviometry', { method: 'POST', token, body: {
    project_id: 1, record_date: date, morning_weather: 'SOL', afternoon_weather: 'CHUVA_FRACA', rainfall_mm: 7.4
  } });
  assert.equal((await read()).weather_condition, 'CHUVA_FRACA');
  const gallery = await api('/api/photos?projectId=1', { token });
  assert.equal(gallery.data.find(p => p.id === created.data.id).weather_auto, true);
  const refresh = await api("/api/photos?projectId=1&weatherOnly=1", { token });
  assert.equal(refresh.data.find(p => p.id === created.data.id).weather_condition, "CHUVA_FRACA");
  const preview = await api('/api/photos/weather-preview?projectId=1&date=' + date, { token });
  assert.equal(preview.data.condition, 'CHUVA_FRACA');
  await api('/api/pluviometry/' + rain.data.id, { method: 'DELETE', token });
  assert.equal((await read()).weather_condition, 'PENDENTE');
  await api(url, { method: 'PUT', token, body: { weather_condition: 'NUBLADO' } });
  await api('/api/pluviometry', { method: 'POST', token, body: {
    project_id: 1, record_date: date, morning_weather: 'SOL', afternoon_weather: 'SOL', rainfall_mm: 0
  } });
  assert.equal((await read()).weather_condition, 'NUBLADO');
  await api(url, { method: 'PUT', token, body: { weather_condition: 'AUTO' } });
  assert.equal((await read()).weather_condition, 'SOL');
});
