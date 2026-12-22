// Livros de ocorrências: vários livros por obra, ocorrência em mais de um, livro da principal com as sub-obras.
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


let admin;
let groupId;
let occs;

test('cria livros por tema e coloca a mesma ocorrência em mais de um', async () => {
  admin = await login('cesarsecco@gmail.com');
  const me = await api('/api/auth/me', { token: admin });
  const g = await api('/api/projects/group', {
    method: 'POST',
    token: admin,
    body: { code: 'PR-9', name: 'Principal', child_ids: [1, 2], copy_from_id: 1, grant_user_ids: [me.data.user.id] }
  });
  assert.equal(g.status, 201, JSON.stringify(g.data));
  groupId = g.data.id;
  occs = (await api('/api/occurrences', { token: admin })).data;
  const o1 = occs.find((o) => o.project_id === 1);
  const o2 = occs.find((o) => o.project_id === 2);
  const o3 = occs.find((o) => o.project_id === 3);
  assert.ok(o1 && o2 && o3, 'dados de exemplo têm ocorrências nas obras 1, 2 e 3');

  const drenagem = await api('/api/occurrence-books', {
    method: 'POST',
    token: admin,
    body: { project_id: groupId, name: 'Drenagem', color: 'sky', occurrence_ids: [o1.id, o2.id] }
  });
  assert.equal(drenagem.status, 201, JSON.stringify(drenagem.data));
  assert.deepEqual([...drenagem.data.occurrence_ids].sort(), [o1.id, o2.id].sort());

  const dup = await api('/api/occurrence-books', { method: 'POST', token: admin, body: { project_id: groupId, name: 'drenagem' } });
  assert.equal(dup.status, 409);

  const nc = await api('/api/occurrence-books', { method: 'POST', token: admin, body: { project_id: 1, name: 'Não conformidades' } });
  assert.equal(nc.status, 201);
  const add = await api(`/api/occurrence-books/${nc.data.id}/items`, { method: 'PUT', token: admin, body: { add: [o1.id] } });
  assert.deepEqual(add.data.occurrence_ids, [o1.id], 'mesma ocorrência em dois livros');

  const other = await api(`/api/occurrence-books/${nc.data.id}/items`, { method: 'PUT', token: admin, body: { add: [o2.id] } });
  assert.equal(other.status, 400, 'livro da sub-obra 1 não aceita ocorrência da sub-obra 2');
  const outside = await api(`/api/occurrence-books/${drenagem.data.id}/items`, { method: 'PUT', token: admin, body: { add: [o3.id] } });
  assert.equal(outside.status, 400, 'livro da principal não aceita ocorrência de outra obra');

  const onSub = await api('/api/occurrence-books?projectId=1', { token: admin });
  assert.deepEqual(onSub.data.map((b) => b.name), ['Drenagem', 'Não conformidades'], 'sub-obra vê o livro da principal');
  const onThree = await api('/api/occurrence-books?projectId=3', { token: admin });
  assert.equal(onThree.data.length, 0);
});

test('mover a ocorrência de sub-obra tira só do livro da sub-obra de origem', async () => {
  const books = (await api('/api/occurrence-books?projectId=1', { token: admin })).data;
  const nc = books.find((b) => b.name === 'Não conformidades');
  const occId = nc.occurrence_ids[0];
  const mv = await api(`/api/occurrences/${occId}/move`, { method: 'POST', token: admin, body: { to_project_id: 2 } });
  assert.equal(mv.status, 200, JSON.stringify(mv.data));
  const after = (await api(`/api/occurrence-books?projectId=${groupId}`, { token: admin })).data;
  assert.ok(after.find((b) => b.name === 'Drenagem').occurrence_ids.includes(occId));
  assert.deepEqual(after.find((b) => b.name === 'Não conformidades').occurrence_ids, []);
});

test('renomear, tirar ocorrência e excluir o livro (ocorrências ficam)', async () => {
  const books = (await api(`/api/occurrence-books?projectId=${groupId}`, { token: admin })).data;
  const dren = books.find((b) => b.name === 'Drenagem');
  const ren = await api(`/api/occurrence-books/${dren.id}`, { method: 'PUT', token: admin, body: { name: 'Drenagem superficial', description: 'Sarjetas e bocas de lobo' } });
  assert.equal(ren.status, 200);
  assert.equal(ren.data.name, 'Drenagem superficial');
  assert.equal(ren.data.color, 'sky');
  const rm = await api(`/api/occurrence-books/${dren.id}/items`, { method: 'PUT', token: admin, body: { remove: [dren.occurrence_ids[0]] } });
  assert.equal(rm.data.occurrence_ids.length, dren.occurrence_ids.length - 1);
  const del = await api(`/api/occurrence-books/${dren.id}`, { method: 'DELETE', token: admin });
  assert.equal(del.status, 200);
  const still = await api('/api/occurrences', { token: admin });
  assert.equal(still.data.length, occs.length);
});

