// Testes da importação/exportação por planilha dos Módulos 4 (Funcionários) e 5 (Equipamentos).
// Executar: npm test (na pasta backend) ou npm test (na raiz).
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const PORT = 4000 + Math.floor(Math.random() * 90);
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


const ExcelJS = require('exceljs');

async function upload(pathname, token, fileName, content) {
  const fd = new FormData();
  fd.append('file', new Blob([content]), fileName);
  const res = await fetch(BASE + pathname, { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: fd });
  return { status: res.status, data: await res.json().catch(() => ({})) };
}

// Transforma o retorno do /parse em linhas { campo: valor } usando o mapeamento sugerido
function mapRows(parsed) {
  return parsed.rows.map((r) => {
    const obj = { __line: r.line };
    for (const [key, idx] of Object.entries(parsed.mapping)) obj[key] = r.cells[idx] ?? '';
    return obj;
  });
}

test('modelo .xlsx de funcionários é reconhecido sozinho ao ser importado de volta', async () => {
  const admin = await login('cesarsecco@gmail.com');
  const res = await fetch(`${BASE}/api/employees/import/template`, { headers: { Authorization: `Bearer ${admin}` } });
  assert.equal(res.status, 200);
  const buf = Buffer.from(await res.arrayBuffer());
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buf);
  assert.ok(wb.getWorksheet('Dados') && wb.getWorksheet('Listas') && wb.getWorksheet('Instruções'));
  // Coluna Regime tem caixa de seleção
  const regimeCol = wb.getWorksheet('Dados').getRow(1).values.findIndex((v) => v === 'Regime');
  assert.equal(wb.getWorksheet('Dados').getCell(2, regimeCol).dataValidation.type, 'list');

  const parsed = await upload('/api/employees/import/parse', admin, 'modelo.xlsx', buf);
  assert.equal(parsed.status, 200);
  assert.equal(parsed.data.recognized, true);
  assert.equal(parsed.data.rows.length, 1); // linha de exemplo

  const preview = await api('/api/employees/import/preview', { method: 'POST', token: admin, body: { rows: mapRows(parsed.data), default_project_id: 1 } });
  assert.equal(preview.status, 200);
  assert.equal(preview.data.rows[0].status, 'NEW');
  assert.equal(preview.data.rows[0].data.contract_type, 'CLT');
  assert.equal(preview.data.rows[0].data.aso_expiry, '2027-04-15');
});

test('CSV com ponto e vírgula e acentos do Windows: classifica novo, erro e repetido na planilha', async () => {
  const admin = await login('cesarsecco@gmail.com');
  const csv = [
    'Nome completo *;CPF *;Função *;Regime;Início na obra;Diária (R$)',
    'Ana Lúcia Prado;111.444.777-35;Servente;Terceirizado;05/11/2026;180,50',
    'Sem CPF Válido;111.111.111-11;Pedreiro;;;',
    'Bruno Dias;390.533.447-05;Armador;PJ;;',
    'Bruno Dias Repetido;39053344705;Armador;PJ;;',
    'Carla Regime Errado;714.602.380-01;Pedreiro;Estagiário;31/02/2026;'
  ].join('\r\n');
  const parsed = await upload('/api/employees/import/parse', admin, 'rh.csv', Buffer.from(csv, 'latin1'));
  assert.equal(parsed.status, 200);
  assert.equal(parsed.data.headers[0], 'Nome completo *');
  const rows = mapRows(parsed.data);
  assert.equal(rows[0].name, 'Ana Lúcia Prado');

  const preview = await api('/api/employees/import/preview', { method: 'POST', token: admin, body: { rows, default_project_id: 1 } });
  const st = preview.data.rows.map((r) => r.status);
  assert.deepEqual(st, ['NEW', 'ERROR', 'DUP_FILE', 'DUP_FILE', 'ERROR']);
  assert.equal(preview.data.rows[0].data.daily_rate, 180.5);
  assert.equal(preview.data.rows[3].data.cpf, '390.533.447-05'); // CPF normalizado
  assert.match(preview.data.rows[4].errors.join(' '), /Regime/);
  assert.match(preview.data.rows[4].errors.join(' '), /data inválida/);

  // Duas linhas do mesmo CPF sem escolher uma: recusa
  const bad = await api('/api/employees/import/commit', { method: 'POST', token: admin, body: { rows, default_project_id: 1, decisions: [] } });
  assert.equal(bad.status, 400);

  const ok = await api('/api/employees/import/commit', {
    method: 'POST',
    token: admin,
    body: { rows, default_project_id: 1, decisions: [{ index: 3, action: 'IGNORE' }] }
  });
  assert.equal(ok.status, 200);
  assert.equal(ok.data.created, 2);
  assert.equal(ok.data.ignored, 1);
  assert.equal(ok.data.error, 2);

  const list = await api('/api/employees?projectId=1', { token: admin });
  const ana = list.data.find((e) => e.cpf === '111.444.777-35');
  assert.equal(ana.contract_type, 'TERCEIRIZADO');
  assert.equal(ana.start_date, '2026-11-05');
});

test('duplicados no sistema: ignorar (padrão), atualizar e mesclar', async () => {
  const admin = await login('cesarsecco@gmail.com');
  const before = (await api('/api/employees?projectId=1', { token: admin })).data.find((e) => e.cpf === '111.444.777-35');
  const rows = [{ __line: 2, name: 'Ana Lúcia Prado', cpf: '11144477735', role: 'Encarregada', phone: '(44) 90000-0000', company: '' }];

  const preview = await api('/api/employees/import/preview', { method: 'POST', token: admin, body: { rows, default_project_id: 1 } });
  assert.equal(preview.data.rows[0].status, 'EXISTS');
  assert.deepEqual(preview.data.rows[0].changes.map((c) => c.field).sort(), ['phone', 'role']);
  assert.deepEqual(preview.data.rows[0].merge_changes.map((c) => c.field), ['phone']); // função já preenchida

  // Sem decisão = ignorar
  const ign = await api('/api/employees/import/commit', { method: 'POST', token: admin, body: { rows, default_project_id: 1 } });
  assert.equal(ign.data.ignored, 1);

  const merge = await api('/api/employees/import/commit', { method: 'POST', token: admin, body: { rows, default_project_id: 1, decisions: [{ index: 0, action: 'MERGE' }] } });
  assert.equal(merge.data.updated, 1);
  let now = (await api('/api/employees?projectId=1', { token: admin })).data.find((e) => e.id === before.id);
  assert.equal(now.role, before.role);
  assert.equal(now.phone, '(44) 90000-0000');

  const upd = await api('/api/employees/import/commit', { method: 'POST', token: admin, body: { rows, default_project_id: 1, decisions: [{ index: 0, action: 'UPDATE' }] } });
  assert.equal(upd.data.updated, 1);
  now = (await api('/api/employees?projectId=1', { token: admin })).data.find((e) => e.id === before.id);
  assert.equal(now.role, 'Encarregada');
  assert.equal(now.company, before.company); // vazio na planilha não apaga
});

test('equipamentos: importar, TAG duplicada e exportar no formato do modelo', async () => {
  const admin = await login('cesarsecco@gmail.com');
  const rows = [
    { __line: 2, code: 'imp-001', name: 'Rolo Compactador', category: 'Linha Amarela / Pesado (Escavadeira, Compactador)', ownership: 'Locado', project: 'OBR-2026-001', mobilized_at: '2026-11-01' },
    { __line: 3, code: 'IMP-002', name: 'Gerador 50kVA', category: 'eletrico' }
  ];
  const preview = await api('/api/equipments/import/preview', { method: 'POST', token: admin, body: { rows, default_project_id: 1 } });
  assert.deepEqual(preview.data.rows.map((r) => r.status), ['NEW', 'NEW']);
  assert.equal(preview.data.rows[0].data.code, 'IMP-001');
  const ok = await api('/api/equipments/import/commit', { method: 'POST', token: admin, body: { rows, default_project_id: 1 } });
  assert.equal(ok.data.created, 2);

  const again = await api('/api/equipments/import/preview', { method: 'POST', token: admin, body: { rows, default_project_id: 1 } });
  assert.deepEqual(again.data.rows.map((r) => r.status), ['EXISTS', 'EXISTS']);
  const forced = await api('/api/equipments/import/commit', { method: 'POST', token: admin, body: { rows, default_project_id: 1, decisions: [{ index: 0, action: 'CREATE' }] } });
  assert.equal(forced.status, 400);

  const res = await fetch(`${BASE}/api/equipments/export?projectId=1`, { headers: { Authorization: `Bearer ${admin}` } });
  assert.equal(res.status, 200);
  const buf = Buffer.from(await res.arrayBuffer());
  const parsed = await upload('/api/equipments/import/parse', admin, 'export.xlsx', buf);
  assert.equal(parsed.data.recognized, true);
  const exported = mapRows(parsed.data).find((r) => r.code === 'IMP-001');
  assert.equal(exported.ownership, 'Equipamento Locado');
  assert.equal(exported.project, 'OBR-2026-001');
  assert.equal(exported.mobilized_at, '01/11/2026');
  // Reimportar a exportação sem mudanças: tudo já existe, nada muda
  const re = await api('/api/equipments/import/preview', { method: 'POST', token: admin, body: { rows: mapRows(parsed.data), default_project_id: 1 } });
  const imp = re.data.rows.find((r) => r.data.code === 'IMP-001');
  assert.equal(imp.status, 'EXISTS');
  assert.deepEqual(imp.changes, []);
});

test('importação respeita permissões do perfil', async () => {
  const admin = await login('cesarsecco@gmail.com');
  const created = await api('/api/users', {
    method: 'POST',
    token: admin,
    body: { name: 'Fiscal Importação', email: 'fiscal.import@exemplo.com', password: 'fiscal123', role: 'FISCAL', projectIds: [1] }
  });
  assert.equal(created.status, 201);
  const fiscal = await login('fiscal.import@exemplo.com', 'fiscal123');
  const rows = [{ __line: 2, name: 'Teste', cpf: '529.982.247-25', role: 'Pedreiro' }];
  // Fiscal só consulta: baixa o modelo, mas não importa
  assert.equal((await fetch(`${BASE}/api/employees/import/template`, { headers: { Authorization: `Bearer ${fiscal}` } })).status, 200);
  assert.equal((await api('/api/employees/import/preview', { method: 'POST', token: fiscal, body: { rows, default_project_id: 1 } })).status, 403);
  assert.equal((await api('/api/employees/import/commit', { method: 'POST', token: fiscal, body: { rows, default_project_id: 1 } })).status, 403);
});

test('cadastro manual valida e padroniza o CPF', async () => {
  const admin = await login('cesarsecco@gmail.com');
  const bad = await api('/api/employees', { method: 'POST', token: admin, body: { name: 'X', cpf: '123.456.789-00', role: 'Pedreiro', project_id: 1 } });
  assert.equal(bad.status, 400);
  const ok = await api('/api/employees', { method: 'POST', token: admin, body: { name: 'Y', cpf: '52998224725', role: 'Pedreiro', project_id: 1 } });
  assert.equal(ok.status, 201);
  assert.equal(ok.data.cpf, '529.982.247-25');
  const dup = await api('/api/employees', { method: 'POST', token: admin, body: { name: 'Z', cpf: '529.982.247-25', role: 'Pedreiro', project_id: 1 } });
  assert.equal(dup.status, 400);
  assert.match(dup.data.error, /já cadastrado/);
});
