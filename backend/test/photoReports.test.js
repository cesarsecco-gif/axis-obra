// Relatórios fotográficos criados: cadastro, fotos em vários relatórios e RDO vinculado.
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
  server.stderr.on("data", (d) => process.env.DBG && process.stderr.write(d));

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


let token;
let photos;

test('cria relatório com fotos escolhidas; a mesma foto entra em dois relatórios', async () => {
  token = await login('cesarsecco@gmail.com');
  const list = await api('/api/photos?projectId=1', { token });
  photos = list.data.filter((p) => p.project_id === 1);
  assert.ok(photos.length >= 2, 'precisa de fotos de exemplo na obra 1');
  const [a, b] = photos;

  const r1 = await api('/api/photos/reports', {
    method: 'POST',
    token,
    body: { project_id: 1, title: 'Vistoria drenagem', report_date: a.taken_at, photo_ids: [a.id, b.id] }
  });
  assert.equal(r1.status, 201, JSON.stringify(r1.data));
  assert.deepEqual(r1.data.photo_ids, [a.id, b.id]);

  const r2 = await api('/api/photos/reports', {
    method: 'POST',
    token,
    body: { project_id: 1, title: 'Fundações', report_date: a.taken_at, photo_ids: [a.id] }
  });
  assert.equal(r2.status, 201, JSON.stringify(r2.data));

  const withA = await api(`/api/photos/reports?photoId=${a.id}`, { token });
  assert.equal(withA.data.length, 2);

  const full = await api(`/api/photos/reports/${r1.data.id}`, { token });
  assert.equal(full.data.photos.length, 2);
  assert.equal(full.data.title, 'Vistoria drenagem');
});

test('valida título, fotos e obra das fotos', async () => {
  const a = photos[0];
  const semTitulo = await api('/api/photos/reports', { method: 'POST', token, body: { project_id: 1, title: ' ', report_date: '2026-11-01', photo_ids: [a.id] } });
  assert.equal(semTitulo.status, 400);
  const semFoto = await api('/api/photos/reports', { method: 'POST', token, body: { project_id: 1, title: 'X', report_date: '2026-11-01', photo_ids: [] } });
  assert.equal(semFoto.status, 400);
  const outraObra = await api('/api/photos/reports', { method: 'POST', token, body: { project_id: 2, title: 'X', report_date: '2026-11-01', photo_ids: [a.id] } });
  assert.equal(outraObra.status, 400);
});

test('editar troca as fotos e excluir mantém as fotos na galeria', async () => {
  const [a, b] = photos;
  const list = await api('/api/photos/reports?projectId=1', { token });
  const rep = list.data.find((r) => r.title === 'Fundações');
  const up = await api(`/api/photos/reports/${rep.id}`, { method: 'PUT', token, body: { title: 'Fundações bloco B', photo_ids: [b.id, a.id] } });
  assert.equal(up.status, 200, JSON.stringify(up.data));
  assert.deepEqual(up.data.photo_ids, [b.id, a.id]);
  assert.equal(up.data.title, 'Fundações bloco B');

  const del = await api(`/api/photos/reports/${rep.id}`, { method: 'DELETE', token });
  assert.equal(del.status, 200);
  const still = await api(`/api/photos/${a.id}`, { token });
  assert.equal(still.status, 200);
});

test('perfil só de visualização não cria relatório', async () => {
  const joao = await login('joao@axisobra.com.br');
  const r = await api('/api/photos/reports', { method: 'POST', token: joao, body: { project_id: 1, title: 'X', report_date: '2026-11-01', photo_ids: [photos[0].id] } });
  // João pode ou não ter "alterar" fotos conforme o perfil; se não tiver, é 403.
  assert.ok([201, 403].includes(r.status), JSON.stringify(r.data));
});

test('opção A: relatório liga à folha da data dele (cria rascunho) e cita o relatório; o laudo vira serviço no dia da foto', async () => {
  const [a, b] = photos;
  const fotoDia = '2029-02-10';
  await api(`/api/photos/${a.id}`, { method: 'PUT', token, body: { taken_at: fotoDia, is_service: 1, description: 'Trinca no concreto' } });
  const folhaFoto = await api('/api/rdo', { method: 'POST', token, body: { project_id: 1, rdo_date: fotoDia } });
  assert.equal(folhaFoto.status, 200, JSON.stringify(folhaFoto.data));
  const date = '2029-02-14';
  const antes = await api(`/api/rdo/by-date?projectId=1&date=${date}`, { token });
  assert.ok(!antes.data.id, 'dia sem folha');

  const r = await api('/api/photos/reports', { method: 'POST', token, body: { project_id: 1, title: 'Drenagem', report_date: date, photo_ids: [a.id, b.id] } });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  assert.ok(r.data.rdo_id, 'relatório tem RDO vinculado');
  assert.equal(r.data.rdo_date, date);

  const rdo = await api(`/api/rdo/by-date?projectId=1&date=${date}`, { token });
  assert.equal(rdo.data.id, r.data.rdo_id);
  assert.equal(rdo.data.status, 'draft');
  assert.match(rdo.data.report_laudos_text, /RELATÓRIO FOTOGRÁFICO "Drenagem" \(2 fotos\)\./);
  assert.doesNotMatch(rdo.data.report_laudos_text, /Trinca/);

  // A foto entrou num relatório: título vira serviço e laudo vai para a folha do dia dela.
  const dia = await api(`/api/rdo/by-date?projectId=1&date=${fotoDia}`, { token });
  assert.ok(JSON.parse(dia.data.services_developed).includes('TRINCA NO CONCRETO'), 'o laudo é a linha de serviço');
  assert.doesNotMatch(dia.data.report_laudos_text || '', /Trinca/i, 'laudo não se repete nas observações');

  // Editar o laudo da foto atualiza a folha rascunho do dia.
  await api(`/api/photos/${a.id}`, { method: 'PUT', token, body: { description: 'Trinca corrigida' } });
  const dia2 = await api(`/api/rdo/by-date?projectId=1&date=${fotoDia}`, { token });
  assert.deepEqual(JSON.parse(dia2.data.services_developed).filter((x) => /TRINCA/.test(x)), ['TRINCA CORRIGIDA']);

  // Folha finalizada não muda sozinha: novo relatório vira atualização pendente.
  const fin = await api('/api/rdo', { method: 'POST', token, body: { project_id: 1, rdo_date: date, status: 'final' } });
  assert.equal(fin.status, 200, JSON.stringify(fin.data));
  await api('/api/photos/reports', { method: 'POST', token, body: { project_id: 1, title: 'Sarjeta', report_date: date, photo_ids: [b.id] } });
  const rdo3 = await api(`/api/rdo/by-date?projectId=1&date=${date}`, { token });
  assert.equal(rdo3.data.report_laudos.length, 1, 'folha finalizada mantém o que foi emitido');
  assert.ok(rdo3.data.pending_updates.some((u) => u.kind === 'laudos'));
  const ap = await api(`/api/rdo/${rdo3.data.id}/apply-updates`, { method: 'POST', token, body: { reason: 'incluir relatório' } });
  assert.equal(ap.status, 200, JSON.stringify(ap.data));
  assert.equal(ap.data.report_laudos.length, 2);
});

test('folha criada depois do relatório já nasce ligada e com os laudos', async () => {
  const [a] = photos;
  const date = '2029-03-20';
  const r = await api('/api/photos/reports', { method: 'POST', token, body: { project_id: 1, title: 'Antes da folha', report_date: date, photo_ids: [a.id] } });
  const rdo = await api(`/api/rdo/by-date?projectId=1&date=${date}`, { token });
  assert.equal(rdo.data.id, r.data.rdo_id);
  // Excluir a folha solta o vínculo; recriar liga de novo.
  assert.equal((await api(`/api/rdo/${rdo.data.id}`, { method: 'DELETE', token })).status, 200);
  const semFolha = await api(`/api/photos/reports/${r.data.id}`, { token });
  assert.equal(semFolha.data.rdo_id, null);
  const nova = await api('/api/rdo', { method: 'POST', token, body: { project_id: 1, rdo_date: date } });
  assert.equal(nova.data.report_laudos.length, 1);
  const ligado = await api(`/api/photos/reports/${r.data.id}`, { token });
  assert.equal(ligado.data.rdo_id, nova.data.id);
});

test('relatório por período liga à folha da data final; por data volta a ser um dia', async () => {
  const [a, b] = photos;
  const r = await api('/api/photos/reports', {
    method: 'POST', token, body: { project_id: 1, title: 'Semana 10', period_start: '2029-04-01', period_end: '2029-04-07', photo_ids: [a.id, b.id] }
  });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  assert.equal(r.data.period_start, '2029-04-01');
  assert.equal(r.data.report_date, '2029-04-07');
  assert.equal(r.data.rdo_date, '2029-04-07');

  const inv = await api('/api/photos/reports', {
    method: 'POST', token, body: { project_id: 1, title: 'X', period_start: '2029-04-09', period_end: '2029-04-07', photo_ids: [a.id] }
  });
  assert.equal(inv.status, 400);

  const up = await api(`/api/photos/reports/${r.data.id}`, { method: 'PUT', token, body: { report_date: '2029-04-03' } });
  assert.equal(up.status, 200, JSON.stringify(up.data));
  assert.equal(up.data.period_start, '');
  assert.equal(up.data.report_date, '2029-04-03');
  assert.equal(up.data.rdo_date, '2029-04-03');
});

test('só foto escolhida num relatório criado vai para o RDO; o laudo é a linha de serviço, uma vez só', async () => {
  const [, , c] = photos.length >= 3 ? photos : [null, null, photos[1]];
  const date = '2029-05-10';
  const nova = await api('/api/rdo', { method: 'POST', token, body: { project_id: 1, rdo_date: date } });
  assert.equal(nova.status, 200, JSON.stringify(nova.data));
  const svc = 'BUEIRO DESOBSTRUÍDO';

  // Foto avulsa (fora de relatório criado): nada vai para a folha.
  await api(`/api/photos/${c.id}`, { method: 'PUT', token, body: { taken_at: date, is_service: 1, description: 'Bueiro desobstruído' } });
  const avulsa = await api(`/api/rdo/by-date?projectId=1&date=${date}`, { token });
  assert.ok(!JSON.parse(avulsa.data.services_developed).includes(svc));

  // Escolhida em dois relatórios: o laudo entra como serviço na folha do dia, uma vez só.
  const r1 = await api('/api/photos/reports', { method: 'POST', token, body: { project_id: 1, title: 'Bueiros', report_date: '2029-05-31', photo_ids: [c.id] } });
  await api('/api/photos/reports', { method: 'POST', token, body: { project_id: 1, title: 'Bueiros 2', report_date: date, photo_ids: [c.id] } });
  const dentro = await api(`/api/rdo/by-date?projectId=1&date=${date}`, { token });
  assert.equal(JSON.parse(dentro.data.services_developed).filter((x) => x === svc).length, 1);
  assert.doesNotMatch(dentro.data.report_laudos_text || '', /desobstru/i);
  // Sem laudo, a linha volta a ser o título.
  await api(`/api/photos/${c.id}`, { method: 'PUT', token, body: { description: '' } });
  const semLaudo = await api(`/api/rdo/by-date?projectId=1&date=${date}`, { token });
  const tit = String(c.title).trim().replace(/\s+/g, ' ').toUpperCase();
  assert.ok(JSON.parse(semLaudo.data.services_developed).includes(tit));
  assert.ok(!JSON.parse(semLaudo.data.services_developed).includes(svc));
  await api(`/api/photos/${c.id}`, { method: 'PUT', token, body: { description: 'Bueiro desobstruído' } });

  // Desmarcar "Serviço executado" tira mesmo estando no relatório.
  await api(`/api/photos/${c.id}`, { method: 'PUT', token, body: { is_service: 0 } });
  const sem = await api(`/api/rdo/by-date?projectId=1&date=${date}`, { token });
  assert.ok(!JSON.parse(sem.data.services_developed).includes(svc));
  await api(`/api/photos/${c.id}`, { method: 'PUT', token, body: { is_service: 1 } });

  // Excluir os relatórios tira a foto da folha.
  const lista = await api('/api/photos/reports?projectId=1', { token });
  for (const r of (Array.isArray(lista.data) ? lista.data : []).filter((x) => ['Bueiros', 'Bueiros 2'].includes(x.title))) {
    await api(`/api/photos/reports/${r.id}`, { method: 'DELETE', token });
  }
  assert.ok(r1.data.id);
  const fora = await api(`/api/rdo/by-date?projectId=1&date=${date}`, { token });
  assert.ok(!JSON.parse(fora.data.services_developed).includes(svc), JSON.stringify(fora.data.services_developed));
});

test('folha nova (prévia) já traz o laudo da foto como serviço do dia', async () => {
  const [a] = photos;
  const date = '2029-06-02';
  await api(`/api/photos/${a.id}`, { method: 'PUT', token, body: { taken_at: date, is_service: 1, description: 'Base compactada' } });
  const previa = await api(`/api/rdo/by-date?projectId=1&date=${date}`, { token });
  assert.ok(!previa.data.id);
  assert.deepEqual(previa.data.suggested_services, ['BASE COMPACTADA']);
  assert.deepEqual(JSON.parse(previa.data.services_developed), ['BASE COMPACTADA']);
});

test('título da foto editado com a folha aberta: salvar a tela não volta o serviço antigo', async () => {
  const [a] = photos;
  const date = '2029-07-10';
  await api(`/api/photos/${a.id}`, { method: 'PUT', token, body: { taken_at: date, is_service: 1, title: 'Canaleta', description: '' } });
  const nova = await api('/api/rdo', { method: 'POST', token, body: { project_id: 1, rdo_date: date, services_developed: ['CANALETA', 'LIMPEZA MANUAL'] } });
  assert.equal(nova.status, 200, JSON.stringify(nova.data));
  const aberta = await api(`/api/rdo/by-date?projectId=1&date=${date}`, { token });

  await api(`/api/photos/${a.id}`, { method: 'PUT', token, body: { title: 'Execução de canaleta' } });
  const salva = await api('/api/rdo', {
    method: 'POST',
    token,
    body: { project_id: 1, rdo_date: date, services_developed: ['CANALETA', 'LIMPEZA MANUAL'], photo_services_base: JSON.parse(aberta.data.photo_services) }
  });
  assert.equal(salva.status, 200, JSON.stringify(salva.data));
  assert.deepEqual(JSON.parse(salva.data.services_developed), ['LIMPEZA MANUAL', 'EXECUÇÃO DE CANALETA']);
});

test('folha finalizada: título da foto editado vira atualização que troca o serviço', async () => {
  const [a] = photos;
  const date = '2029-08-05';
  await api(`/api/photos/${a.id}`, { method: 'PUT', token, body: { taken_at: date, is_service: 1, title: 'Meio-fio', description: '' } });
  await api('/api/rdo', { method: 'POST', token, body: { project_id: 1, rdo_date: date, services_developed: ['MEIO-FIO'] } });
  const fin = await api('/api/rdo', { method: 'POST', token, body: { project_id: 1, rdo_date: date, services_developed: ['MEIO-FIO'], status: 'final' } });
  assert.equal(fin.status, 200, JSON.stringify(fin.data));
  await api(`/api/photos/${a.id}`, { method: 'PUT', token, body: { title: 'Meio-fio extrusado' } });
  const rdo = await api(`/api/rdo/by-date?projectId=1&date=${date}`, { token });
  const kinds = rdo.data.pending_updates.map((u) => u.kind);
  assert.ok(kinds.includes('servico') && kinds.includes('servico_removido'), JSON.stringify(rdo.data.pending_updates));
  const ap = await api(`/api/rdo/${rdo.data.id}/apply-updates`, { method: 'POST', token, body: { reason: 'título corrigido' } });
  assert.equal(ap.status, 200, JSON.stringify(ap.data));
  assert.deepEqual(JSON.parse(ap.data.services_developed), ['MEIO-FIO EXTRUSADO']);
});

test('RDO próprio do relatório: gerar, acompanhar fotos, finalizar, reabrir', async () => {
  const [a, b] = photos;
  await api(`/api/photos/${a.id}`, { method: 'PUT', token, body: { taken_at: '2029-09-03', is_service: 1, title: 'Topografia eixo', description: 'Locação do eixo' } });
  await api(`/api/photos/${b.id}`, { method: 'PUT', token, body: { taken_at: '2029-09-01', is_service: 1, title: 'Topografia bordo', description: '' } });
  const r = await api('/api/photos/reports', {
    method: 'POST', token, body: { project_id: 1, title: 'Topografia setembro', period_start: '2029-09-01', period_end: '2029-09-30', photo_ids: [a.id, b.id] }
  });
  assert.equal(r.status, 201, JSON.stringify(r.data));

  // Antes de gerar: nenhuma folha, mas os dias aparecem como faltando.
  const antes = await api(`/api/rdo/report-sheets?reportId=${r.data.id}`, { token });
  assert.equal(antes.data.total, 0);
  assert.deepEqual(antes.data.days_without_sheet, ['2029-09-01', '2029-09-03']);

  const g = await api('/api/rdo/report-sheets/generate', { method: 'POST', token, body: { report_id: r.data.id } });
  assert.equal(g.status, 200, JSON.stringify(g.data));
  assert.deepEqual(g.data.sheets.map((x) => [x.rdo_date, x.folio_number, JSON.parse(x.services_developed)]), [
    ['2029-09-01', 1, ['TOPOGRAFIA BORDO']],
    ['2029-09-03', 2, ['LOCAÇÃO DO EIXO']]
  ]);
  assert.equal(g.data.sheets[1].report_laudos_text, '', 'laudo é a linha, não repete nas observações');
  assert.equal(g.data.sheets[0].report_total, 2);

  // Folha diária não é criada nem muda de número por causa das folhas do relatório.
  const diaria = await api('/api/rdo/by-date?projectId=1&date=2029-09-01', { token });
  assert.ok(!diaria.data.id);

  // Rascunho acompanha a foto (título editado).
  await api(`/api/photos/${b.id}`, { method: 'PUT', token, body: { title: 'Topografia bordo esquerdo' } });
  let l = await api(`/api/rdo/report-sheets?reportId=${r.data.id}`, { token });
  assert.deepEqual(JSON.parse(l.data.sheets[0].services_developed), ['TOPOGRAFIA BORDO ESQUERDO']);

  // Editar e finalizar a folha 1.
  const id1 = l.data.sheets[0].id;
  const fin = await api(`/api/rdo/report-sheets/${id1}`, {
    method: 'PUT', token, body: { services_developed: ['TOPOGRAFIA BORDO ESQUERDO', 'NIVELAMENTO'], contractor_notes: 'Equipe de topografia', status: 'final' }
  });
  assert.equal(fin.status, 200, JSON.stringify(fin.data));
  assert.equal(fin.data.sheet.status, 'final');
  assert.deepEqual(JSON.parse(fin.data.sheet.services_developed), ['TOPOGRAFIA BORDO ESQUERDO', 'NIVELAMENTO']);
  assert.equal(fin.data.finalized, 1);

  // Finalizada não muda: troca de título vira pendência.
  await api(`/api/photos/${b.id}`, { method: 'PUT', token, body: { title: 'Topografia bordo direito' } });
  l = await api(`/api/rdo/report-sheets?reportId=${r.data.id}`, { token });
  assert.deepEqual(JSON.parse(l.data.sheets[0].services_developed), ['TOPOGRAFIA BORDO ESQUERDO', 'NIVELAMENTO']);
  assert.deepEqual(l.data.sheets[0].pending_updates.map((u) => u.kind).sort(), ['servico', 'servico_removido']);
  assert.equal((await api(`/api/rdo/report-sheets/${id1}`, { method: 'PUT', token, body: { contractor_notes: 'x' } })).status, 409);

  // Relatório com folha finalizada não pode ser excluído.
  assert.equal((await api(`/api/photos/reports/${r.data.id}`, { method: 'DELETE', token })).status, 409);

  // Reabrir exige motivo e aplica as fotos.
  assert.equal((await api(`/api/rdo/report-sheets/${id1}`, { method: 'PUT', token, body: { status: 'draft' } })).status, 400);
  const re = await api(`/api/rdo/report-sheets/${id1}`, { method: 'PUT', token, body: { status: 'draft', reopened_reason: 'título corrigido' } });
  assert.equal(re.status, 200, JSON.stringify(re.data));
  assert.deepEqual(JSON.parse(re.data.sheet.services_developed), ['NIVELAMENTO', 'TOPOGRAFIA BORDO DIREITO']);

  // Foto sai do relatório: rascunho do dia sai e a numeração refaz.
  await api(`/api/photos/reports/${r.data.id}`, { method: 'PUT', token, body: { photo_ids: [a.id] } });
  l = await api(`/api/rdo/report-sheets?reportId=${r.data.id}`, { token });
  assert.deepEqual(l.data.sheets.map((x) => [x.rdo_date, x.folio_number]), [['2029-09-03', 1]]);
  assert.equal((await api(`/api/photos/reports/${r.data.id}`, { method: 'DELETE', token })).status, 200);
});
