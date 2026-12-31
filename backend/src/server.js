const express = require('express');
const cors = require('cors');
const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');
const multer = require('multer');
const {
  db,
  initDatabase,
  hashPassword,
  verifyPassword,
  isLegacyHash,
  seedOccurrenceParamsIfEmpty,
  seedPhotoStagesIfEmpty,
  evidencePhotoStage,
  dataDir,
  uploadsDir
} = require('./db');
const mailer = require('./mailer');
const perms = require('./permissions');
const { registerImportRoutes, isValidCpf, formatCpf } = require('./importer');
const equipmentParams = require('./equipmentParams');
const resMov = require('./resourceMovements');
const { readGpsFromFile } = require('./exifGps');
const { createRainStationService, registerRainStationRoutes } = require('./rainStations');

initDatabase();

const app = express();
const PORT = process.env.PORT || 3001;
const IS_PRODUCTION = process.env.NODE_ENV === 'production';

app.disable('x-powered-by');
app.set('trust proxy', true);

// CORS só é necessário quando o frontend roda em outro domínio. Configure CORS_ORIGIN (lista separada por vírgula).
if (process.env.CORS_ORIGIN) {
  app.use(cors({ origin: process.env.CORS_ORIGIN.split(',').map((o) => o.trim()) }));
}
app.use(express.json({ limit: '25mb' }));
app.use(express.urlencoded({ extended: true, limit: '25mb' }));

// Lançamentos (RDO, fotos, ocorrências, chuva, recursos e movimentações) ficam sempre numa
// sub-obra: a obra principal só agrupa. Cadastro de obras e contas ficam de fora da regra, e os livros de
// ocorrências também (livro da principal reúne ocorrências das sub-obras).
app.use('/api', (req, res, next) => {
  if (req.method !== 'POST' && req.method !== 'PUT') return next();
  if (/^\/(projects|users|auth|roles|signatories|rain-stations|report-settings|occurrence-books)\b/.test(req.path)) return next();
  const b = req.body || {};
  const targets = [b.project_id, b.to_project_id].filter((v) => v !== undefined && v !== null && v !== '');
  if (targets.some((t) => isGroupProject(t))) return res.status(400).json({ error: GROUP_TARGET_ERROR });
  next();
});

// Arquivos enviados: nunca executam scripts (protege contra SVG/HTML malicioso aberto diretamente).
app.use(
  '/uploads',
  (_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; sandbox");
    next();
  },
  express.static(uploadsDir)
);

// Upload de imagens via multipart (Multer) — somente formatos de imagem.
const ALLOWED_UPLOAD_MIME = ['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/svg+xml'];
const MIME_EXT = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'image/gif': '.gif', 'image/svg+xml': '.svg' };
const storage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, uploadsDir),
  filename: (_req, file, cb) => {
    const ext = MIME_EXT[file.mimetype] || '.jpg';
    const safeName = `foto-${Date.now()}-${crypto.randomBytes(4).toString('hex')}${ext}`;
    cb(null, safeName);
  }
});
const upload = multer({
  storage,
  limits: { fileSize: 15 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    if (ALLOWED_UPLOAD_MIME.includes(file.mimetype)) return cb(null, true);
    const err = new Error('Formato de arquivo não permitido. Envie uma imagem JPG, PNG, WEBP ou GIF.');
    err.status = 400;
    cb(err);
  }
});

// ============================================================================
// TOKENS DE SESSÃO (HMAC SHA-256)
// ============================================================================
function loadTokenSecret() {
  if (process.env.TOKEN_SECRET) return process.env.TOKEN_SECRET;
  // Sem variável de ambiente: gera um segredo aleatório e guarda junto ao banco (volume persistente).
  const secretFile = path.join(dataDir, '.token_secret');
  try {
    if (fs.existsSync(secretFile)) {
      const saved = fs.readFileSync(secretFile, 'utf-8').trim();
      if (saved.length >= 32) return saved;
    }
    const generated = crypto.randomBytes(48).toString('hex');
    fs.writeFileSync(secretFile, generated, { mode: 0o600 });
    return generated;
  } catch (err) {
    console.warn('Não foi possível persistir TOKEN_SECRET; sessões serão invalidadas ao reiniciar.', err.message);
    return crypto.randomBytes(48).toString('hex');
  }
}
const TOKEN_SECRET = loadTokenSecret();
const TOKEN_TTL_MS = 7 * 24 * 3600 * 1000;

function createToken(user, extra = {}) {
  const payload = Buffer.from(
    JSON.stringify({ id: user.id, email: user.email, role: user.role, exp: Date.now() + TOKEN_TTL_MS, ...extra })
  ).toString('base64url');
  const sig = crypto.createHmac('sha256', TOKEN_SECRET).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

function verifyToken(token) {
  if (!token || typeof token !== 'string' || !token.includes('.')) return null;
  const [payload, sig] = token.split('.');
  const expectedSig = crypto.createHmac('sha256', TOKEN_SECRET).update(payload).digest('base64url');
  const a = Buffer.from(sig || '');
  const b = Buffer.from(expectedSig);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf-8'));
    if (!data.exp || data.exp < Date.now()) return null;
    return data;
  } catch {
    return null;
  }
}

// ============================================================================
// PERFIS DE ACESSO
// ============================================================================
function parseRole(row) {
  if (!row) return null;
  let parsed = {};
  try {
    parsed = JSON.parse(row.permissions || '{}');
  } catch {
    parsed = {};
  }
  return { ...row, is_system: Boolean(row.is_system), permissions: perms.normalizePermissions(parsed) };
}
function getRole(key) {
  return parseRole(db.prepare('SELECT * FROM roles WHERE key = ?').get(key));
}
const can = (req, moduleKey, action) => perms.can(req.role, moduleKey, action);
// Sem a ação "ver custos", os valores não são enviados ao navegador
const hideCosts = (req, moduleKey, row, field) =>
  row && !perms.can(req.role, moduleKey, 'view_costs') ? { ...row, [field]: null } : row;
const todayLocalISO = () => new Date().toISOString().slice(0, 10);
const isAccessExpired = (user) => Boolean(user.access_expires_at) && user.access_expires_at < todayLocalISO();

// Helper: get accessible project IDs for a user
function getUserAccessibleProjectIds(user) {
  if (!user) return [];
  if (perms.hasAllProjects(getRole(user.role))) {
    return db.prepare('SELECT id FROM projects').all().map((r) => Number(r.id));
  }
  const direct = db
    .prepare('SELECT project_id FROM project_users WHERE user_id = ?')
    .all(user.id)
    .map((r) => Number(r.project_id));
  if (direct.length === 0) return direct;
  // Acesso à obra principal vale para todas as sub-obras dela (inclusive as criadas depois)
  const ph = direct.map(() => '?').join(',');
  const children = db
    .prepare(`SELECT id FROM projects WHERE parent_id IN (${ph})`)
    .all(...direct)
    .map((r) => Number(r.id));
  return [...new Set([...direct, ...children])];
}

// ----------------------------------------------------------------------------
// Obra principal e sub-obras
// ----------------------------------------------------------------------------
const isGroupProject = (projectId) =>
  Boolean(projectId) && Boolean(db.prepare('SELECT is_group FROM projects WHERE id = ?').get(Number(projectId))?.is_group);

// Sub-obras de uma obra principal que estão dentro de uma lista de obras acessíveis
function groupChildIds(groupId, accessibleIds) {
  const allowed = new Set((accessibleIds || []).map(Number));
  return db
    .prepare('SELECT id FROM projects WHERE parent_id = ? ORDER BY id')
    .all(Number(groupId))
    .map((r) => Number(r.id))
    .filter((id) => allowed.has(id));
}

// Filtro de obra: uma obra principal vira a lista das sub-obras que o usuário vê
const expandProjectTarget = (req, pid) => (isGroupProject(pid) ? groupChildIds(pid, req.accessibleProjectIds) : [pid]);

const GROUP_TARGET_ERROR =
  'A obra principal só agrupa as sub-obras. Escolha em qual sub-obra registrar.';

function canUserAccessProject(user, projectId) {
  if (!user) return false;
  if (perms.hasAllProjects(getRole(user.role))) return true;
  const ids = getUserAccessibleProjectIds(user);
  return ids.includes(Number(projectId));
}

const USER_PUBLIC_FIELDS = `id, name, email, role, crea_cft, phone, active, created_at, display_name, cpf, birth_date,
  phone_alt, employment_type, company, job_title, registration_number, council, council_number, council_uf,
  access_expires_at, avatar_url, signature_url, notes, invite_pending, must_change_password, last_login_at`;

// Auth middleware — aceita somente token Bearer assinado.
function authenticate(req, res, next) {
  const authHeader = req.headers.authorization;
  const decoded = authHeader && authHeader.startsWith('Bearer ') ? verifyToken(authHeader.slice(7)) : null;

  if (!decoded) {
    return res.status(401).json({ error: 'Sessão expirada ou inválida. Faça login novamente.' });
  }

  const user = db.prepare(`SELECT ${USER_PUBLIC_FIELDS} FROM users WHERE id = ?`).get(decoded.id);

  if (!user || !user.active) {
    return res.status(401).json({ error: 'Usuário inválido ou inativo.' });
  }
  if (isAccessExpired(user)) {
    return res.status(401).json({ error: 'O prazo de acesso desta conta expirou. Procure o administrador.' });
  }

  req.user = user;
  req.role = getRole(user.role);
  req.impersonatorId = decoded.impersonatorId || null;
  req.accessibleProjectIds = getUserAccessibleProjectIds(user);
  req.allProjects = perms.hasAllProjects(req.role);

  // Filtro global numa obra principal: as listas ("todas") ficam limitadas às sub-obras dela
  const scope = Number(req.headers['x-obra-scope']);
  if (scope && isGroupProject(scope)) {
    req.accessibleProjectIds = groupChildIds(scope, req.accessibleProjectIds);
    req.obraScope = scope;
  }

  // Permissões do perfil de acesso para a rota chamada
  const denied = perms.checkRoutePermission(req.role, req.method, req.originalUrl.split('?')[0]);
  if (denied) return res.status(403).json({ error: denied });

  next();
}

function publicRole(role) {
  if (!role) return null;
  return { key: role.key, name: role.name, color: role.color, scope: role.scope, is_system: role.is_system };
}

// Dados do usuário enviados ao frontend (inclui perfil e permissões)
function sessionUser(user) {
  const { password_hash, ...safeUser } = user;
  const role = getRole(safeUser.role);
  return {
    ...safeUser,
    role_info: publicRole(role),
    permissions: perms.isAdminRole(role) ? 'ALL' : role ? role.permissions : {},
    accessibleProjectIds: getUserAccessibleProjectIds(safeUser)
  };
}

function buildSessionResponse(user, extra = {}) {
  const { password_hash, ...safeUser } = user;
  return {
    token: createToken(safeUser, extra),
    user: sessionUser(user),
    impersonatorId: extra.impersonatorId || null
  };
}

// Registra o acesso (último login e fim do convite pendente)
function markLogin(userId) {
  db.prepare('UPDATE users SET last_login_at = ?, invite_pending = 0 WHERE id = ?').run(new Date().toISOString(), userId);
}

// ============================================================================
// LIMITE DE TENTATIVAS (em memória)
// ============================================================================
const rateBuckets = new Map();
function rateLimit(key, max, windowMs) {
  const now = Date.now();
  const bucket = rateBuckets.get(key);
  if (!bucket || bucket.resetAt < now) {
    rateBuckets.set(key, { count: 1, resetAt: now + windowMs });
    return true;
  }
  bucket.count += 1;
  return bucket.count <= max;
}
// Conta apenas falhas (ex.: senha errada) — sem consumir o limite em logins bem-sucedidos.
function isBlocked(key, max) {
  const bucket = rateBuckets.get(key);
  return Boolean(bucket && bucket.resetAt >= Date.now() && bucket.count >= max);
}
function registerFailure(key, windowMs) {
  const now = Date.now();
  const bucket = rateBuckets.get(key);
  if (!bucket || bucket.resetAt < now) rateBuckets.set(key, { count: 1, resetAt: now + windowMs });
  else bucket.count += 1;
}
setInterval(() => {
  const now = Date.now();
  for (const [k, v] of rateBuckets) if (v.resetAt < now) rateBuckets.delete(k);
}, 10 * 60 * 1000).unref();

const normalizeEmail = (email) => String(email || '').trim().toLowerCase();
const PASSWORD_MIN = 6;

// ============================================================================
// 0. AUTENTICAÇÃO
// ============================================================================

// ============================================================================
// VERSÃO (mesmo sistema do AXIS Orçamento): v PR.fotos.rdo.ocorrencias.cadastros.geral, lida do versao.json
// ============================================================================
const VERSAO_MODULOS = [
  ['fotos', 'Registro Fotográfico'],
  ['rdo', 'Diário de Obras e Pluviometria'],
  ['ocorrencias', 'Ocorrências'],
  ['cadastros', 'Cadastros'],
  ['geral', 'Geral']
];

function lerVersao() {
  let hist = [];
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'versao.json'), 'utf8'));
    hist = Array.isArray(raw.historico) ? raw.historico : [];
  } catch {
    return { numero: '', historico: [] };
  }
  // o historico fica na ordem real dos merges, o mais recente no topo (um PR pode entrar antes de outro de número menor)
  hist = [...hist].reverse();
  const cont = Object.fromEntries(VERSAO_MODULOS.map(([k]) => [k, 0]));
  const saida = hist.map((h, i) => {
    const mods = Array.isArray(h.modulos) ? h.modulos : [];
    // o primeiro registro é o ponto de partida (tudo zero)
    if (i > 0) mods.forEach((m) => { if (m in cont) cont[m] += 1; });
    return {
      ...h,
      numero: [h.pr || 0, ...VERSAO_MODULOS.map(([k]) => cont[k])].join('.'),
      modulos_txt: VERSAO_MODULOS.filter(([k]) => mods.includes(k)).map(([, n]) => n)
    };
  });
  saida.reverse();
  return { numero: saida.length ? saida[0].numero : '', historico: saida };
}

const VERSAO_NUM = lerVersao();
const VERSAO_COMMIT = String(process.env.SOURCE_COMMIT || process.env.GIT_COMMIT || '').slice(0, 7);
const VERSAO_INICIO = new Date().toISOString();

app.get('/api/versao', (_req, res) => {
  res.json({ numero: VERSAO_NUM.numero, commit: VERSAO_COMMIT, iniciado_em: VERSAO_INICIO });
});

app.get('/api/novidades', (_req, res) => {
  res.json(VERSAO_NUM);
});

// Healthcheck endpoint for Coolify / Docker
app.get('/api/health', (_req, res) => {
  res.json({ status: 'ok', service: 'axis-obra', timestamp: new Date().toISOString() });
});

// Opções exibidas na tela de login
app.get('/api/auth/options', (_req, res) => {
  res.json({ emailCodeEnabled: mailer.emailAvailable });
});

app.post('/api/auth/login', (req, res) => {
  const { email, password } = req.body || {};
  if (!email || !password) {
    return res.status(400).json({ error: 'Informe e-mail e senha.' });
  }
  const normEmail = normalizeEmail(email);
  const ipKey = `login-fail:${req.ip}`;
  const emailKey = `login-fail:${normEmail}`;
  if (isBlocked(ipKey, 30) || isBlocked(emailKey, 8)) {
    return res.status(429).json({ error: 'Muitas tentativas de login sem sucesso. Aguarde 15 minutos e tente novamente.' });
  }

  const user = db.prepare('SELECT * FROM users WHERE LOWER(email) = ? AND active = 1').get(normEmail);
  if (!user || !verifyPassword(password, user.password_hash)) {
    registerFailure(ipKey, 15 * 60 * 1000);
    registerFailure(emailKey, 15 * 60 * 1000);
    return res.status(401).json({ error: 'E-mail ou senha inválidos.' });
  }
  if (isAccessExpired(user)) {
    return res.status(401).json({ error: 'O prazo de acesso desta conta expirou. Procure o administrador.' });
  }

  // Migra hash antigo para scrypt de forma transparente
  if (isLegacyHash(user.password_hash)) {
    db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hashPassword(password), user.id);
  }

  markLogin(user.id);
  res.json(buildSessionResponse(user));
});

// --- Códigos por e-mail (login sem senha e recuperação de senha) ---
const CODE_TTL_MINUTES = 10;
const CODE_MAX_ATTEMPTS = 5;
const hashCode = (code) => crypto.createHmac('sha256', TOKEN_SECRET).update(String(code)).digest('hex');

app.post('/api/auth/request-code', async (req, res) => {
  const { email, purpose } = req.body || {};
  const normEmail = normalizeEmail(email);
  const finalPurpose = purpose === 'RESET' ? 'RESET' : 'LOGIN';
  if (!normEmail) return res.status(400).json({ error: 'Informe o e-mail cadastrado.' });

  if (!mailer.emailAvailable) {
    return res.status(503).json({ error: 'O envio de códigos por e-mail não está configurado no servidor.' });
  }
  if (!rateLimit(`code-ip:${req.ip}`, 10, 15 * 60 * 1000) || !rateLimit(`code:${normEmail}`, 3, 10 * 60 * 1000)) {
    return res.status(429).json({ error: 'Muitas solicitações de código. Aguarde alguns minutos.' });
  }

  // Resposta é sempre a mesma, exista ou não o e-mail (não revela usuários cadastrados).
  const genericResponse = {
    success: true,
    message: 'Se o e-mail estiver cadastrado e ativo, você receberá um código em instantes.'
  };

  const user = db.prepare('SELECT id, name, email FROM users WHERE LOWER(email) = ? AND active = 1').get(normEmail);
  if (!user) return res.json(genericResponse);

  const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
  const now = Date.now();
  // Invalida códigos anteriores do mesmo tipo
  db.prepare('UPDATE auth_codes SET used_at = ? WHERE user_id = ? AND purpose = ? AND used_at IS NULL').run(
    now,
    user.id,
    finalPurpose
  );
  db.prepare(
    'INSERT INTO auth_codes (user_id, purpose, code_hash, expires_at, created_at) VALUES (?, ?, ?, ?, ?)'
  ).run(user.id, finalPurpose, hashCode(code), now + CODE_TTL_MINUTES * 60 * 1000, now);

  try {
    await mailer.sendAuthCode({
      to: user.email,
      name: user.name,
      code,
      purpose: finalPurpose,
      minutes: CODE_TTL_MINUTES
    });
  } catch (err) {
    console.error('Falha ao enviar e-mail de código:', err.message);
    return res.status(502).json({ error: 'Não foi possível enviar o e-mail agora. Tente novamente mais tarde.' });
  }

  res.json(genericResponse);
});

// Valida e consome um código. Retorna o usuário ou um objeto de erro.
function consumeAuthCode(email, code, purposes) {
  const purposeList = Array.isArray(purposes) ? purposes : [purposes];
  const normEmail = normalizeEmail(email);
  const user = db.prepare('SELECT * FROM users WHERE LOWER(email) = ? AND active = 1').get(normEmail);
  const invalid = { error: 'Código inválido ou expirado. Solicite um novo código.' };
  if (!user || !code) return invalid;
  if (isAccessExpired(user)) return { error: 'O prazo de acesso desta conta expirou. Procure o administrador.' };

  const row = db
    .prepare(
      `SELECT * FROM auth_codes WHERE user_id = ? AND purpose IN (${purposeList.map(() => '?').join(',')})
       AND used_at IS NULL ORDER BY id DESC LIMIT 1`
    )
    .get(user.id, ...purposeList);
  if (!row || row.expires_at < Date.now() || row.attempts >= CODE_MAX_ATTEMPTS) return invalid;

  const a = Buffer.from(hashCode(String(code).trim()));
  const b = Buffer.from(row.code_hash);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    db.prepare('UPDATE auth_codes SET attempts = attempts + 1 WHERE id = ?').run(row.id);
    return invalid;
  }

  db.prepare('UPDATE auth_codes SET used_at = ? WHERE id = ?').run(Date.now(), row.id);
  return { user };
}

app.post('/api/auth/login-code', (req, res) => {
  const { email, code } = req.body || {};
  if (isBlocked(`verify-fail:${req.ip}`, 30)) {
    return res.status(429).json({ error: 'Muitas tentativas. Aguarde alguns minutos.' });
  }
  const result = consumeAuthCode(email, code, 'LOGIN');
  if (result.error) {
    registerFailure(`verify-fail:${req.ip}`, 15 * 60 * 1000);
    return res.status(401).json({ error: result.error });
  }
  markLogin(result.user.id);
  res.json(buildSessionResponse(result.user));
});

app.post('/api/auth/reset-password', (req, res) => {
  const { email, code, newPassword } = req.body || {};
  if (!newPassword || String(newPassword).length < PASSWORD_MIN) {
    return res.status(400).json({ error: `A nova senha deve ter pelo menos ${PASSWORD_MIN} caracteres.` });
  }
  if (isBlocked(`verify-fail:${req.ip}`, 30)) {
    return res.status(429).json({ error: 'Muitas tentativas. Aguarde alguns minutos.' });
  }
  // Recuperação de senha ou aceite do convite de nova conta
  const result = consumeAuthCode(email, code, ['RESET', 'INVITE']);
  if (result.error) {
    registerFailure(`verify-fail:${req.ip}`, 15 * 60 * 1000);
    return res.status(401).json({ error: result.error });
  }

  db.prepare(
    'UPDATE users SET password_hash = ?, invite_pending = 0, must_change_password = 0 WHERE id = ?'
  ).run(hashPassword(newPassword), result.user.id);
  res.json({ success: true, message: 'Senha definida com sucesso. Faça login com a nova senha.' });
});

app.get('/api/auth/me', authenticate, (req, res) => {
  res.json({ user: sessionUser(req.user), impersonatorId: req.impersonatorId });
});

// Alterar a própria senha
app.put('/api/auth/password', authenticate, (req, res) => {
  const { currentPassword, newPassword } = req.body || {};
  if (req.impersonatorId) {
    return res.status(403).json({ error: 'Não é possível alterar senha durante a simulação de acesso.' });
  }
  if (!newPassword || String(newPassword).length < PASSWORD_MIN) {
    return res.status(400).json({ error: `A nova senha deve ter pelo menos ${PASSWORD_MIN} caracteres.` });
  }
  const row = db.prepare('SELECT password_hash FROM users WHERE id = ?').get(req.user.id);
  if (!verifyPassword(currentPassword || '', row.password_hash)) {
    return res.status(400).json({ error: 'Senha atual incorreta.' });
  }
  db.prepare('UPDATE users SET password_hash = ?, must_change_password = 0 WHERE id = ?').run(
    hashPassword(newPassword),
    req.user.id
  );
  res.json({ success: true });
});

// Simular acesso de outro usuário (somente ADMIN). O token guarda quem iniciou a simulação.
app.post('/api/auth/impersonate', authenticate, (req, res) => {
  if (!can(req, 'ACCOUNTS', 'impersonate') || req.impersonatorId) {
    return res.status(403).json({ error: 'Seu perfil não permite simular o acesso de outro usuário.' });
  }
  const target = db.prepare('SELECT * FROM users WHERE id = ? AND active = 1').get(Number(req.body?.userId));
  if (!target) return res.status(404).json({ error: 'Usuário não encontrado ou inativo.' });
  if (target.role === 'ADMIN' && !perms.isAdminRole(req.role)) {
    return res.status(403).json({ error: 'Somente um Administrador pode simular o acesso de outro Administrador.' });
  }
  res.json(buildSessionResponse(target, { impersonatorId: req.user.id }));
});

// Encerrar simulação e voltar ao administrador
app.post('/api/auth/stop-impersonation', authenticate, (req, res) => {
  if (!req.impersonatorId) return res.status(400).json({ error: 'Nenhuma simulação ativa.' });
  const original = db.prepare('SELECT * FROM users WHERE id = ? AND active = 1').get(req.impersonatorId);
  if (!original) return res.status(401).json({ error: 'Usuário original inválido. Faça login novamente.' });
  res.json(buildSessionResponse(original));
});

// Backup do banco de dados (somente ADMIN / permissão SETTINGS:backup)
app.get('/api/admin/backup', authenticate, (_req, res) => {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const tmpFile = path.join(dataDir, `backup-${stamp}-${crypto.randomBytes(3).toString('hex')}.db`);
  try {
    db.exec(`VACUUM INTO '${tmpFile.replace(/'/g, "''")}'`);
    res.download(tmpFile, `axis_obra_backup_${stamp}.db`, () => {
      fs.unlink(tmpFile, () => {});
    });
  } catch (err) {
    fs.unlink(tmpFile, () => {});
    res.status(500).json({ error: `Falha ao gerar backup: ${err.message}` });
  }
});

// Backup completo (banco SQLite + pasta de fotos/uploads em um único arquivo .zip)
app.get('/api/admin/backup-full', authenticate, (_req, res) => {
  let archiver;
  try {
    archiver = require('archiver');
  } catch {
    return res.status(500).json({ error: 'Biblioteca de compactação (archiver) indisponível no servidor.' });
  }

  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const tmpDb = path.join(dataDir, `backup-full-${stamp}-${crypto.randomBytes(3).toString('hex')}.db`);
  const cleanup = () => fs.unlink(tmpDb, () => {});

  try {
    db.exec(`VACUUM INTO '${tmpDb.replace(/'/g, "''")}'`);
  } catch (err) {
    cleanup();
    return res.status(500).json({ error: `Falha ao gerar cópia do banco: ${err.message}` });
  }

  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Content-Disposition', `attachment; filename="axis_obra_backup_completo_${stamp}.zip"`);

  const archive = archiver('zip', { zlib: { level: 6 } });
  archive.on('error', (err) => {
    cleanup();
    if (!res.headersSent) {
      res.status(500).json({ error: `Falha ao compactar backup: ${err.message}` });
    } else {
      res.end();
    }
  });
  res.on('close', cleanup);
  res.on('finish', cleanup);

  archive.pipe(res);
  archive.file(tmpDb, { name: 'axis_obra.db' });
  if (fs.existsSync(uploadsDir)) {
    archive.directory(uploadsDir, 'uploads');
  }
  archive.finalize();
});

// ============================================================================
// 1. DASHBOARD CONSOLIDADO (FILTRADO POR USUÁRIO E OBRA)
// ============================================================================

app.get('/api/dashboard', authenticate, (req, res) => {
  const { projectId } = req.query;
  let targetProjectIds = req.accessibleProjectIds;

  if (projectId && projectId !== 'ALL') {
    const pid = Number(projectId);
    if (!canUserAccessProject(req.user, pid)) {
      return res.status(403).json({ error: 'Sem permissão para acessar esta obra.' });
    }
    targetProjectIds = expandProjectTarget(req, pid);
  }

  if (targetProjectIds.length === 0) {
    return res.json({
      projectsCount: 0,
      employeesCount: 0,
      activeEmployeesCount: 0,
      equipmentsCount: 0,
      operationalEquipmentsCount: 0,
      photosCount: 0,
      openOccurrencesCount: 0,
      criticalOccurrencesCount: 0,
      totalRainfallMm: 0,
      totalHoursLostRain: 0,
      rdoStats: {
        total: 0,
        finalCount: 0,
        draftCount: 0,
        currentMonth: new Date().toISOString().slice(0, 7),
        currentMonthFinalCount: 0,
        currentMonthDraftCount: 0
      },
      alerts: { expiringAso: [], dueMaintenances: [], overdueOccurrences: [], myPendingOccurrencesCount: 0 },
      recentPhotos: [],
      recentOccurrences: [],
      recentPluviometry: [],
      projectsSummary: []
    });
  }

  const placeholders = targetProjectIds.map(() => '?').join(',');

  const projectsSummary = db
    .prepare(`SELECT * FROM projects WHERE id IN (${placeholders}) AND COALESCE(is_group, 0) = 0 ORDER BY id ASC`)
    .all(...targetProjectIds)
    .map((p) => {
      const empCount = db.prepare('SELECT COUNT(*) as c FROM employees WHERE project_id = ? AND status = ?').get(p.id, 'ATIVO').c;
      const eqpCount = db.prepare('SELECT COUNT(*) as c FROM equipments WHERE project_id = ?').get(p.id).c;
      const occOpen = db.prepare("SELECT COUNT(*) as c FROM occurrences WHERE project_id = ? AND status != 'RESOLVIDA'").get(p.id).c;
      const photoCount = db.prepare('SELECT COUNT(*) as c FROM photos WHERE project_id = ?').get(p.id).c;
      const rainSum = db.prepare('SELECT COALESCE(SUM(rainfall_mm), 0) as total FROM pluviometry WHERE project_id = ?').get(p.id).total;
      const assignedUsers = db
        .prepare(`
          SELECT u.id, u.name, u.role, pu.role_in_project
          FROM project_users pu
          JOIN users u ON u.id = pu.user_id
          WHERE pu.project_id = ?
        `)
        .all(p.id);

      return {
        ...p,
        activeEmployees: empCount,
        equipmentsCount: eqpCount,
        openOccurrences: occOpen,
        photosCount: photoCount,
        totalRainfallMm: Number(rainSum.toFixed(1)),
        assignedUsers
      };
    });

  const employeesCount = db
    .prepare(`SELECT COUNT(*) as c FROM employees WHERE project_id IN (${placeholders})`)
    .get(...targetProjectIds).c;

  const activeEmployeesCount = db
    .prepare(`SELECT COUNT(*) as c FROM employees WHERE project_id IN (${placeholders}) AND status = 'ATIVO'`)
    .get(...targetProjectIds).c;

  const equipmentsCount = db
    .prepare(`SELECT COUNT(*) as c FROM equipments WHERE project_id IN (${placeholders})`)
    .get(...targetProjectIds).c;

  const opCodes = equipmentParams.statusCodes(db, 'OPERACAO');
  const operationalEquipmentsCount = db
    .prepare(`SELECT COUNT(*) as c FROM equipments WHERE project_id IN (${placeholders}) AND status IN (${opCodes.map(() => '?').join(',')})`)
    .get(...targetProjectIds, ...opCodes).c;

  const photosCount = db
    .prepare(`SELECT COUNT(*) as c FROM photos WHERE project_id IN (${placeholders})`)
    .get(...targetProjectIds).c;

  const openOccurrencesCount = db
    .prepare(`SELECT COUNT(*) as c FROM occurrences WHERE project_id IN (${placeholders}) AND status != 'RESOLVIDA'`)
    .get(...targetProjectIds).c;

  const criticalOccurrencesCount = db
    .prepare(`SELECT COUNT(*) as c FROM occurrences WHERE project_id IN (${placeholders}) AND status != 'RESOLVIDA' AND severity IN ('ALTA', 'CRITICA')`)
    .get(...targetProjectIds).c;

  const rainStats = db
    .prepare(`
      SELECT COALESCE(SUM(rainfall_mm), 0) as totalMm, COALESCE(SUM(hours_lost), 0) as totalHours
      FROM pluviometry
      WHERE project_id IN (${placeholders})
    `)
    .get(...targetProjectIds);

  const recentPhotos = db
    .prepare(`
      SELECT ph.*, p.name as project_name, p.code as project_code, u.name as author_name
      FROM photos ph
      JOIN projects p ON p.id = ph.project_id
      LEFT JOIN users u ON u.id = ph.user_id
      WHERE ph.project_id IN (${placeholders})
      ORDER BY ph.taken_at DESC, ph.id DESC
      LIMIT 4
    `)
    .all(...targetProjectIds);

  const recentOccurrences = db
    .prepare(`
      SELECT oc.*, p.name as project_name, p.code as project_code, u.name as author_name
      FROM occurrences oc
      JOIN projects p ON p.id = oc.project_id
      LEFT JOIN users u ON u.id = oc.user_id
      WHERE oc.project_id IN (${placeholders})
      ORDER BY oc.occurrence_date DESC, oc.id DESC
      LIMIT 5
    `)
    .all(...targetProjectIds);

  const recentPluviometry = db
    .prepare(`
      SELECT pl.*, p.name as project_name, p.code as project_code, u.name as author_name
      FROM pluviometry pl
      JOIN projects p ON p.id = pl.project_id
      LEFT JOIN users u ON u.id = pl.user_id
      WHERE pl.project_id IN (${placeholders})
      ORDER BY pl.record_date DESC, pl.id DESC
      LIMIT 7
    `)
    .all(...targetProjectIds);

  const todayIso = new Date().toISOString().slice(0, 10);
  const currentMonth = todayIso.slice(0, 7);
  const plus30 = new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10);
  const plus15 = new Date(Date.now() + 15 * 86400000).toISOString().slice(0, 10);

  const rdoTotals = db
    .prepare(`
      SELECT
        COUNT(*) as total,
        SUM(CASE WHEN status = 'final' THEN 1 ELSE 0 END) as finalCount,
        SUM(CASE WHEN status != 'final' THEN 1 ELSE 0 END) as draftCount,
        SUM(CASE WHEN substr(rdo_date, 1, 7) = ? AND status = 'final' THEN 1 ELSE 0 END) as currentMonthFinalCount,
        SUM(CASE WHEN substr(rdo_date, 1, 7) = ? AND status != 'final' THEN 1 ELSE 0 END) as currentMonthDraftCount
      FROM rdo_records
      WHERE project_id IN (${placeholders})
    `)
    .get(currentMonth, currentMonth, ...targetProjectIds);

  const expiringAso = db
    .prepare(`
      SELECT e.id, e.name, e.role, e.aso_expiry, p.code as project_code, p.name as project_name
      FROM employees e
      LEFT JOIN projects p ON p.id = e.project_id
      WHERE e.project_id IN (${placeholders})
        AND e.status = 'ATIVO'
        AND e.aso_expiry IS NOT NULL
        AND trim(e.aso_expiry) != ''
        AND substr(e.aso_expiry, 1, 10) <= ?
      ORDER BY e.aso_expiry ASC
      LIMIT 10
    `)
    .all(...targetProjectIds, plus30)
    .map((row) => ({ ...row, expired: String(row.aso_expiry).slice(0, 10) < todayIso }));

  const blockedCodes = equipmentParams.statusCodes(db, 'INDISPONIVEL');
  const dueMaintenances = db
    .prepare(`
      SELECT eq.id, eq.code, eq.name, eq.status, eq.next_maintenance, p.code as project_code, p.name as project_name
      FROM equipments eq
      LEFT JOIN projects p ON p.id = eq.project_id
      WHERE eq.project_id IN (${placeholders})
        AND eq.status NOT IN (${blockedCodes.map(() => '?').join(',')})
        AND eq.next_maintenance IS NOT NULL
        AND trim(eq.next_maintenance) != ''
        AND substr(eq.next_maintenance, 1, 10) <= ?
      ORDER BY eq.next_maintenance ASC
      LIMIT 10
    `)
    .all(...targetProjectIds, ...blockedCodes, plus15)
    .map((row) => ({ ...row, overdue: String(row.next_maintenance).slice(0, 10) < todayIso }));

  const overdueOccurrences = db
    .prepare(`
      SELECT oc.id, oc.title, oc.severity, oc.status, oc.due_date, oc.project_id, p.code as project_code
      FROM occurrences oc
      JOIN projects p ON p.id = oc.project_id
      WHERE oc.project_id IN (${placeholders})
        AND oc.status != 'RESOLVIDA'
        AND oc.due_date IS NOT NULL
        AND trim(oc.due_date) != ''
        AND substr(oc.due_date, 1, 10) < ?
      ORDER BY oc.due_date ASC
      LIMIT 10
    `)
    .all(...targetProjectIds, todayIso);

  const myPendingOccurrencesCount = db
    .prepare(`
      SELECT COUNT(*) as c
      FROM occurrences
      WHERE project_id IN (${placeholders})
        AND status != 'RESOLVIDA'
        AND assigned_to = ?
    `)
    .get(...targetProjectIds, req.user.id).c;

  res.json({
    projectsCount: projectsSummary.length,
    employeesCount,
    activeEmployeesCount,
    equipmentsCount,
    operationalEquipmentsCount,
    photosCount,
    openOccurrencesCount,
    criticalOccurrencesCount,
    totalRainfallMm: Number(rainStats.totalMm.toFixed(1)),
    totalHoursLostRain: Number(rainStats.totalHours.toFixed(1)),
    rdoStats: {
      total: Number(rdoTotals?.total || 0),
      finalCount: Number(rdoTotals?.finalCount || 0),
      draftCount: Number(rdoTotals?.draftCount || 0),
      currentMonth,
      currentMonthFinalCount: Number(rdoTotals?.currentMonthFinalCount || 0),
      currentMonthDraftCount: Number(rdoTotals?.currentMonthDraftCount || 0)
    },
    alerts: {
      expiringAso,
      dueMaintenances,
      overdueOccurrences,
      myPendingOccurrencesCount
    },
    recentPhotos,
    recentOccurrences,
    recentPluviometry,
    projectsSummary
  });
});

// ============================================================================
// 2. GERENCIAMENTO DE OBRAS E USUÁRIOS VINCULADOS (MÓDULO 5)
// ============================================================================

app.get('/api/projects', authenticate, (req, res) => {
  // A lista de obras ignora o filtro de obra principal: o filtro global precisa da árvore inteira
  const ids = getUserAccessibleProjectIds(req.user);
  if (ids.length === 0) return res.json([]);

  const placeholders = ids.map(() => '?').join(',');
  const projects = db
    .prepare(`SELECT * FROM projects WHERE id IN (${placeholders}) ORDER BY id ASC`)
    .all(...ids);

  const result = projects.map((p) => {
    const users = db
      .prepare(`
        SELECT u.id, u.name, u.email, u.role, u.crea_cft, pu.role_in_project, pu.can_edit, pu.assigned_at
        FROM project_users pu
        JOIN users u ON u.id = pu.user_id
        WHERE pu.project_id = ?
        ORDER BY u.name ASC
      `)
      .all(p.id);

    const employeesCount = db.prepare('SELECT COUNT(*) as c FROM employees WHERE project_id = ?').get(p.id).c;
    const equipmentsCount = db.prepare('SELECT COUNT(*) as c FROM equipments WHERE project_id = ?').get(p.id).c;

    return { ...p, assignedUsers: users, employeesCount, equipmentsCount };
  });

  // Quem vê só a sub-obra recebe o nome da obra principal para montar a árvore
  const byId = new Map(result.map((p) => [Number(p.id), p]));
  const parentInfo = db.prepare('SELECT id, code, name FROM projects WHERE id = ?');
  for (const p of result) {
    if (!p.parent_id) continue;
    const parent = byId.get(Number(p.parent_id)) || parentInfo.get(Number(p.parent_id));
    p.parent_code = parent?.code || '';
    p.parent_name = parent?.name || '';
    p.parent_accessible = byId.has(Number(p.parent_id));
  }

  res.json(result);
});

// Valida a obra principal escolhida para uma obra (só dois níveis)
function validateParent(req, projectId, parentId) {
  if (!parentId) return null;
  const parent = db.prepare('SELECT id, is_group FROM projects WHERE id = ?').get(Number(parentId));
  if (!parent || !parent.is_group) return 'A obra escolhida como principal não é uma obra principal.';
  if (!getUserAccessibleProjectIds(req.user).includes(Number(parentId))) return 'Sem acesso à obra principal escolhida.';
  if (projectId) {
    if (Number(projectId) === Number(parentId)) return 'Uma obra não pode ser principal dela mesma.';
    const self = db.prepare('SELECT is_group FROM projects WHERE id = ?').get(Number(projectId));
    if (self?.is_group) return 'Uma obra principal não pode ficar dentro de outra.';
  }
  return null;
}

// Cliente e local que a sub-obra acompanha quando usa os dados da principal
const INHERITED_INFO = ['client', 'address', 'city', 'state'];
function propagateGroupInfo(groupId) {
  const g = db.prepare('SELECT * FROM projects WHERE id = ?').get(Number(groupId));
  if (!g || !g.is_group) return;
  db.prepare(
    `UPDATE projects SET client = ?, address = ?, city = ?, state = ? WHERE parent_id = ? AND COALESCE(inherit_info, 0) = 1`
  ).run(g.client, g.address, g.city, g.state, g.id);
}

app.post('/api/projects', authenticate, (req, res) => {

  const {
    code,
    name,
    start_date,
    expected_end_date,
    status,
    progress,
    budget,
    area_m2,
    description,
    assignedUserIds
  } = req.body;
  let { client, address, city, state } = req.body;
  const isGroup = req.body.is_group ? 1 : 0;
  const parentId = !isGroup && req.body.parent_id ? Number(req.body.parent_id) : null;
  const inheritInfo = parentId && req.body.inherit_info !== false && req.body.inherit_info !== 0 ? 1 : 0;
  const inheritSignatories = parentId && req.body.inherit_signatories !== false && req.body.inherit_signatories !== 0 ? 1 : 0;

  const parentError = validateParent(req, null, parentId);
  if (parentError) return res.status(400).json({ error: parentError });
  if (inheritInfo) {
    const parent = db.prepare('SELECT * FROM projects WHERE id = ?').get(parentId);
    ({ client, address, city, state } = parent);
  }

  if (!code || !name || !client || !address || !city || !state) {
    return res.status(400).json({ error: 'Preencha todos os campos obrigatórios da obra.' });
  }

  try {
    const info = db
      .prepare(`
        INSERT INTO projects (code, name, client, address, city, state, start_date, expected_end_date, status, progress, budget, area_m2, description, is_group, parent_id, inherit_info, inherit_signatories)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        code.trim().toUpperCase(),
        name.trim(),
        String(client).trim(),
        String(address).trim(),
        String(city).trim(),
        String(state).trim().toUpperCase(),
        start_date || null,
        expected_end_date || null,
        status || 'EM_ANDAMENTO',
        Number(progress) || 0,
        Number(budget) || 0,
        Number(area_m2) || 0,
        description || '',
        isGroup,
        parentId,
        inheritInfo,
        inheritSignatories
      );

    const projectId = Number(info.lastInsertRowid);

    // Link creator + any selected users
    const insertLink = db.prepare(`
      INSERT OR IGNORE INTO project_users (project_id, user_id, role_in_project, can_edit)
      VALUES (?, ?, ?, 1)
    `);
    // Quem cria uma sub-obra a partir da principal já tem acesso por ela; não duplica o vínculo
    const inheritedAccess = parentId && getUserAccessibleProjectIds(req.user).includes(projectId);
    if (!inheritedAccess || perms.hasAllProjects(req.role)) insertLink.run(projectId, req.user.id, 'Gestor / Administrador');

    if (Array.isArray(assignedUserIds)) {
      for (const uid of assignedUserIds) {
        insertLink.run(projectId, Number(uid), 'Equipe Técnica Vinculada');
      }
    }

    const created = db.prepare('SELECT * FROM projects WHERE id = ?').get(projectId);
    res.status(201).json(created);
  } catch (err) {
    res.status(400).json({ error: err.message.includes('UNIQUE') ? 'Código de obra já cadastrado.' : err.message });
  }
});

app.put('/api/projects/:id', authenticate, (req, res) => {
  const projectId = Number(req.params.id);
  if (!canUserAccessProject(req.user, projectId)) {
    return res.status(403).json({ error: 'Sem permissão para editar esta obra.' });
  }

  const {
    code,
    name,
    start_date,
    expected_end_date,
    status,
    progress,
    budget,
    area_m2,
    description
  } = req.body;
  let { client, address, city, state } = req.body;

  const current = db.prepare('SELECT * FROM projects WHERE id = ?').get(projectId);
  if (!current) return res.status(404).json({ error: 'Obra não encontrada.' });
  let parentId = current.parent_id ? Number(current.parent_id) : null;
  if (req.body.parent_id !== undefined) parentId = req.body.parent_id ? Number(req.body.parent_id) : null;
  if (current.is_group) parentId = null;
  if (parentId !== (current.parent_id ? Number(current.parent_id) : null)) {
    const parentError = validateParent(req, projectId, parentId);
    if (parentError) return res.status(400).json({ error: parentError });
  }
  let inheritInfo = req.body.inherit_info !== undefined ? (req.body.inherit_info ? 1 : 0) : Number(current.inherit_info || 0);
  if (!parentId) inheritInfo = 0;
  if (inheritInfo) {
    ({ client, address, city, state } = db.prepare('SELECT * FROM projects WHERE id = ?').get(parentId));
  }

  try {
    db.prepare(`
      UPDATE projects
      SET code = ?, name = ?, client = ?, address = ?, city = ?, state = ?,
          start_date = ?, expected_end_date = ?, status = ?, progress = ?,
          budget = ?, area_m2 = ?, description = ?, parent_id = ?, inherit_info = ?
      WHERE id = ?
    `).run(
      code,
      name,
      client,
      address,
      city,
      state,
      start_date || null,
      expected_end_date || null,
      status || 'EM_ANDAMENTO',
      Number(progress) || 0,
      Number(budget) || 0,
      Number(area_m2) || 0,
      description || '',
      parentId,
      inheritInfo,
      projectId
    );
    if (current.is_group) propagateGroupInfo(projectId);

    const updated = db.prepare('SELECT * FROM projects WHERE id = ?').get(projectId);
    res.json(updated);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// ----------------------------------------------------------------------------
// Exclusão de obra (somente Administrador)
// Remove a obra e TUDO que pertence a ela: registros fotográficos, ocorrências
// (com fotos e histórico), RDOs (com histórico), pluviometria e vínculos de equipe.
// Os arquivos de imagem no armazenamento também são apagados.
// Funcionários e equipamentos são cadastros reaproveitáveis: ficam sem obra vinculada.
// ----------------------------------------------------------------------------
const uploadFilePath = (url) =>
  typeof url === 'string' && url.startsWith('/uploads/') ? path.join(uploadsDir, path.basename(url)) : null;

// URLs de arquivos ainda usados fora da obra (para nunca apagar um arquivo compartilhado)
function uploadUrlsInUse() {
  const urls = new Set();
  const add = (rows) => rows.forEach((r) => r.url && urls.add(r.url));
  add(db.prepare('SELECT image_url AS url FROM photos').all());
  add(db.prepare('SELECT image_url AS url FROM occurrence_photos').all());
  add(db.prepare('SELECT avatar_url AS url FROM users UNION SELECT signature_url FROM users').all());
  const rs = db.prepare('SELECT * FROM report_settings WHERE id = 1').get();
  if (rs) ['banner_image_url', 'banner_logo_left_url', 'banner_logo_right_url'].forEach((k) => rs[k] && urls.add(rs[k]));
  if (rs) Object.values(parseResourceBanners(rs)).forEach((b) => b?.image_url && urls.add(b.image_url));
  return urls;
}

function projectFileUrls(projectId) {
  const rows = [
    ...db.prepare('SELECT image_url AS url FROM photos WHERE project_id = ?').all(projectId),
    ...db
      .prepare(
        'SELECT op.image_url AS url FROM occurrence_photos op JOIN occurrences o ON o.id = op.occurrence_id WHERE o.project_id = ?'
      )
      .all(projectId)
  ];
  return [...new Set(rows.map((r) => r.url).filter((u) => uploadFilePath(u)))];
}

function projectDeletionSummary(projectId) {
  const count = (sql) => db.prepare(sql).get(projectId).c;
  const files = projectFileUrls(projectId);
  let bytes = 0;
  let filesFound = 0;
  for (const url of files) {
    try {
      bytes += fs.statSync(uploadFilePath(url)).size;
      filesFound += 1;
    } catch {
      /* arquivo já não existe */
    }
  }
  return {
    photos: count('SELECT COUNT(*) AS c FROM photos WHERE project_id = ?'),
    occurrences: count('SELECT COUNT(*) AS c FROM occurrences WHERE project_id = ?'),
    occurrence_photos: count(
      'SELECT COUNT(*) AS c FROM occurrence_photos op JOIN occurrences o ON o.id = op.occurrence_id WHERE o.project_id = ?'
    ),
    rdos: count('SELECT COUNT(*) AS c FROM rdo_records WHERE project_id = ?'),
    pluviometry: count('SELECT COUNT(*) AS c FROM pluviometry WHERE project_id = ?'),
    team_links: count('SELECT COUNT(*) AS c FROM project_users WHERE project_id = ?'),
    employees_unlinked: count('SELECT COUNT(*) AS c FROM employees WHERE project_id = ?'),
    equipments_unlinked: count('SELECT COUNT(*) AS c FROM equipments WHERE project_id = ?'),
    files: filesFound,
    files_bytes: bytes
  };
}

function requireAdmin(req, res) {
  if (perms.isAdminRole(req.role)) return true;
  res.status(403).json({ error: 'Somente o Administrador pode excluir uma obra.' });
  return false;
}

app.get('/api/projects/:id/delete-summary', authenticate, (req, res) => {
  if (!requireAdmin(req, res)) return;
  const projectId = Number(req.params.id);
  const project = db.prepare('SELECT id, code, name FROM projects WHERE id = ?').get(projectId);
  if (!project) return res.status(404).json({ error: 'Obra não encontrada.' });
  res.json({ project, summary: projectDeletionSummary(projectId) });
});

app.delete('/api/projects/:id', authenticate, (req, res) => {
  if (!requireAdmin(req, res)) return;
  const projectId = Number(req.params.id);
  const project = db.prepare('SELECT id, code, name FROM projects WHERE id = ?').get(projectId);
  if (!project) return res.status(404).json({ error: 'Obra não encontrada.' });

  // Confirmação forte: o código da obra precisa ser digitado exatamente
  const childCount = db.prepare('SELECT COUNT(*) AS c FROM projects WHERE parent_id = ?').get(projectId).c;
  if (childCount > 0) {
    return res.status(400).json({
      error: `Esta obra principal tem ${childCount} sub-obra(s). Tire as sub-obras dela (ou exclua-as) antes de excluir a principal.`
    });
  }

  const typed = String((req.body && req.body.confirm_code) || '').trim().toUpperCase();
  if (typed !== String(project.code).trim().toUpperCase()) {
    return res.status(400).json({ error: `Para confirmar, digite o código da obra (${project.code}).` });
  }

  const summary = projectDeletionSummary(projectId);
  const files = projectFileUrls(projectId);

  db.exec('BEGIN');
  try {
    const run = (sql) => db.prepare(sql).run(projectId);
    run('DELETE FROM occurrence_photos WHERE occurrence_id IN (SELECT id FROM occurrences WHERE project_id = ?)');
    run('DELETE FROM occurrence_history WHERE occurrence_id IN (SELECT id FROM occurrences WHERE project_id = ?)');
    run('DELETE FROM occurrences WHERE project_id = ?');
    run('DELETE FROM photos WHERE project_id = ?');
    run('DELETE FROM rdo_history WHERE rdo_id IN (SELECT id FROM rdo_records WHERE project_id = ?)');
    run('DELETE FROM rdo_records WHERE project_id = ?');
    run('DELETE FROM pluviometry WHERE project_id = ?');
    run('DELETE FROM project_rain_stations WHERE project_id = ?');
    run('DELETE FROM project_signatories WHERE project_id = ?');
    run('DELETE FROM rdo_month_closures WHERE project_id = ?');
    run('DELETE FROM project_users WHERE project_id = ?');
    run('UPDATE employees SET project_id = NULL WHERE project_id = ?');
    run('UPDATE equipments SET project_id = NULL WHERE project_id = ?');
    run('DELETE FROM projects WHERE id = ?');
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    return res.status(500).json({ error: `Falha ao excluir a obra: ${err.message}` });
  }

  // Arquivos: apaga só depois do banco confirmado, e nunca um arquivo ainda usado em outro lugar
  const inUse = uploadUrlsInUse();
  let filesDeleted = 0;
  for (const url of files) {
    if (inUse.has(url)) continue;
    try {
      fs.unlinkSync(uploadFilePath(url));
      filesDeleted += 1;
    } catch {
      /* arquivo já não existia */
    }
  }

  console.log(
    `Obra excluída: ${project.code} — ${project.name} (id ${project.id}) por ${req.user.email}; ${filesDeleted} arquivo(s) removido(s).`
  );
  res.json({ success: true, project, summary: { ...summary, files_deleted: filesDeleted } });
});

// ----------------------------------------------------------------------------
// Assistente "Organizar em obra principal" (somente Administrador)
// Cria a obra principal e põe obras existentes dentro dela. Nenhum RDO, foto, folha,
// fechamento ou movimentação muda: as obras só ganham a principal acima delas.
// ----------------------------------------------------------------------------
app.post('/api/projects/group', authenticate, (req, res) => {
  if (!perms.isAdminRole(req.role)) {
    return res.status(403).json({ error: 'Somente o Administrador pode organizar obras em uma obra principal.' });
  }
  const body = req.body || {};
  const code = String(body.code || '').trim().toUpperCase();
  const name = String(body.name || '').trim();
  const childIds = [...new Set((body.child_ids || []).map(Number).filter(Boolean))];
  if (!code || !name) return res.status(400).json({ error: 'Informe o código e o nome da obra principal.' });
  if (childIds.length === 0) return res.status(400).json({ error: 'Escolha ao menos uma obra para colocar dentro da principal.' });

  const children = childIds.map((id) => db.prepare('SELECT * FROM projects WHERE id = ?').get(id));
  if (children.some((c) => !c)) return res.status(404).json({ error: 'Obra não encontrada.' });
  const blocked = children.find((c) => c.is_group || c.parent_id);
  if (blocked) {
    return res.status(400).json({
      error: `${blocked.code} já ${blocked.is_group ? 'é uma obra principal' : 'está dentro de uma obra principal'}.`
    });
  }
  const source = children.find((c) => Number(c.id) === Number(body.copy_from_id)) || children[0];
  const dates = (k) => children.map((c) => c[k]).filter(Boolean).sort();
  const starts = dates('start_date');
  const ends = dates('expected_end_date');
  const renames = body.renames && typeof body.renames === 'object' ? body.renames : {};
  const grantIds = [...new Set((body.grant_user_ids || []).map(Number).filter(Boolean))];

  db.exec('BEGIN');
  try {
    const info = db
      .prepare(`
        INSERT INTO projects (code, name, client, address, city, state, start_date, expected_end_date, status, progress, budget, area_m2, description, is_group)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'EM_ANDAMENTO', 0, 0, 0, ?, 1)
      `)
      .run(code, name, source.client, source.address, source.city, source.state, starts[0] || null, ends[ends.length - 1] || null, String(body.description || ''));
    const groupId = Number(info.lastInsertRowid);
    const same = (c) => INHERITED_INFO.every((k) => String(c[k] || '') === String(source[k] || ''));
    for (const c of children) {
      const newName = String(renames[c.id] || '').trim() || c.name;
      db.prepare('UPDATE projects SET parent_id = ?, inherit_info = ?, name = ? WHERE id = ?').run(groupId, same(c) ? 1 : 0, newName, c.id);
    }
    const link = db.prepare(
      "INSERT OR IGNORE INTO project_users (project_id, user_id, role_in_project, can_edit) VALUES (?, ?, 'Gestor / Administrador', 1)"
    );
    for (const uid of grantIds) link.run(groupId, uid);
    db.exec('COMMIT');
    console.log(`Obra principal ${code} criada por ${req.user.email} com ${children.map((c) => c.code).join(', ')}.`);
    res.status(201).json(db.prepare('SELECT * FROM projects WHERE id = ?').get(groupId));
  } catch (err) {
    db.exec('ROLLBACK');
    res.status(400).json({ error: String(err.message).includes('UNIQUE') ? 'Código de obra já cadastrado.' : err.message });
  }
});

// Manage users linked to a project
app.post('/api/projects/:id/users', authenticate, (req, res) => {
  const projectId = Number(req.params.id);
  if (!canUserAccessProject(req.user, projectId)) {
    return res.status(403).json({ error: 'Sem permissão nesta obra.' });
  }
  const { user_id, role_in_project, can_edit } = req.body;

  if (!user_id) {
    return res.status(400).json({ error: 'Selecione um usuário.' });
  }

  db.prepare(`
    INSERT INTO project_users (project_id, user_id, role_in_project, can_edit)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(project_id, user_id) DO UPDATE SET
      role_in_project = excluded.role_in_project,
      can_edit = excluded.can_edit
  `).run(projectId, Number(user_id), role_in_project || 'Responsável Técnico', can_edit !== undefined ? (can_edit ? 1 : 0) : 1);

  res.json({ success: true });
});

app.delete('/api/projects/:id/users/:userId', authenticate, (req, res) => {
  const projectId = Number(req.params.id);
  if (!canUserAccessProject(req.user, projectId)) {
    return res.status(403).json({ error: 'Sem permissão nesta obra.' });
  }
  const targetUserId = Number(req.params.userId);

  db.prepare('DELETE FROM project_users WHERE project_id = ? AND user_id = ?').run(projectId, targetUserId);
  res.json({ success: true });
});

// ============================================================================
// 9. GESTÃO DE CONTAS (usuários) e PERFIS DE ACESSO
// ============================================================================
const ACCOUNT_FIELDS = [
  'name',
  'display_name',
  'cpf',
  'birth_date',
  'phone',
  'phone_alt',
  'employment_type',
  'company',
  'job_title',
  'registration_number',
  'council',
  'council_number',
  'council_uf',
  'crea_cft',
  'access_expires_at',
  'notes'
];
const EMPLOYMENT_TYPES = ['PROPRIO', 'TERCEIRIZADO', 'FISCALIZACAO', 'CLIENTE'];
const INVITE_TTL_DAYS = 7;

function listUserProjects(userId) {
  return db
    .prepare(`
      SELECT p.id, p.code, p.name, pu.role_in_project, pu.can_edit, pu.since_date
      FROM project_users pu
      JOIN projects p ON p.id = pu.project_id
      WHERE pu.user_id = ?
      ORDER BY p.id ASC
    `)
    .all(userId);
}

function getAccount(userId) {
  const u = db.prepare(`SELECT ${USER_PUBLIC_FIELDS} FROM users WHERE id = ?`).get(userId);
  if (!u) return null;
  return { ...u, role_info: publicRole(getRole(u.role)), projects: listUserProjects(u.id) };
}

// Grava os vínculos de obra informados no cadastro da conta
function saveAssignments(userId, assignments) {
  if (!Array.isArray(assignments)) return;
  db.prepare('DELETE FROM project_users WHERE user_id = ?').run(userId);
  const stmt = db.prepare(`
    INSERT INTO project_users (project_id, user_id, role_in_project, can_edit, since_date)
    VALUES (?, ?, ?, 1, ?)
  `);
  for (const item of assignments) {
    const pid = Number(item.project_id);
    if (!db.prepare('SELECT id FROM projects WHERE id = ?').get(pid)) continue;
    stmt.run(pid, userId, String(item.role_in_project || '').trim() || 'Equipe da obra', item.since_date || '');
  }
}

function validateAccountInput(body, { creating }) {
  if (creating && (!body.name || !String(body.name).trim())) return 'Informe o nome completo.';
  if (creating && (!body.email || !String(body.email).includes('@'))) return 'Informe um e-mail válido.';
  if (body.employment_type && !EMPLOYMENT_TYPES.includes(body.employment_type)) return 'Vínculo inválido.';
  if (body.cpf && String(body.cpf).replace(/\D/g, '').length !== 11) return 'CPF deve ter 11 dígitos.';
  if (body.password && String(body.password).length < PASSWORD_MIN) {
    return `A senha deve ter pelo menos ${PASSWORD_MIN} caracteres.`;
  }
  return null;
}

// Só um Administrador pode criar/editar Administradores ou dar esse perfil a alguém
function checkRoleAssignment(req, targetRoleKey, existingRoleKey) {
  if (!getRole(targetRoleKey)) return 'Perfil de acesso inválido.';
  const adminInvolved = targetRoleKey === 'ADMIN' || existingRoleKey === 'ADMIN';
  if (adminInvolved && !perms.isAdminRole(req.role)) {
    return 'Somente um Administrador pode atribuir o perfil Administrador ou alterar a conta de um Administrador.';
  }
  return null;
}

function appBaseUrl(req) {
  return (process.env.APP_URL || `${req.protocol}://${req.get('host')}`).replace(/\/$/, '');
}

async function sendInvite(req, user) {
  const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
  const now = Date.now();
  db.prepare("UPDATE auth_codes SET used_at = ? WHERE user_id = ? AND purpose = 'INVITE' AND used_at IS NULL").run(now, user.id);
  db.prepare(
    "INSERT INTO auth_codes (user_id, purpose, code_hash, expires_at, created_at) VALUES (?, 'INVITE', ?, ?, ?)"
  ).run(user.id, hashCode(code), now + INVITE_TTL_DAYS * 24 * 3600 * 1000, now);
  const link = `${appBaseUrl(req)}/?convite=1&email=${encodeURIComponent(user.email)}&codigo=${code}`;
  await mailer.sendAuthCode({
    to: user.email,
    name: user.name,
    code,
    purpose: 'INVITE',
    minutes: INVITE_TTL_DAYS * 24 * 60,
    link,
    invitedBy: req.user.name
  });
}

app.get('/api/users', authenticate, (_req, res) => {
  const users = db.prepare(`SELECT ${USER_PUBLIC_FIELDS} FROM users ORDER BY active DESC, name ASC`).all();
  const roles = new Map(db.prepare('SELECT * FROM roles').all().map((r) => [r.key, publicRole(parseRole(r))]));
  res.json(users.map((u) => ({ ...u, role_info: roles.get(u.role) || null, projects: listUserProjects(u.id) })));
});

app.get('/api/users/:id', authenticate, (req, res) => {
  const account = getAccount(Number(req.params.id));
  if (!account) return res.status(404).json({ error: 'Conta não encontrada.' });
  res.json(account);
});

app.post('/api/users', authenticate, async (req, res) => {
  const body = req.body || {};
  const invalid = validateAccountInput(body, { creating: true });
  if (invalid) return res.status(400).json({ error: invalid });

  const roleKey = body.role || 'ENGENHEIRO';
  const roleError = checkRoleAssignment(req, roleKey, null);
  if (roleError) return res.status(roleError.startsWith('Somente') ? 403 : 400).json({ error: roleError });

  // Primeiro acesso: convite por e-mail (padrão) ou senha definida agora (troca obrigatória no 1º login)
  const sendInviteEmail = body.first_access ? body.first_access !== 'PASSWORD' : !body.password;
  if (!sendInviteEmail && !body.password) {
    return res.status(400).json({ error: 'Informe a senha inicial ou escolha enviar convite por e-mail.' });
  }
  if (sendInviteEmail && !mailer.emailAvailable) {
    return res.status(503).json({ error: 'O envio de e-mail não está configurado. Escolha "Definir senha agora".' });
  }

  const avatarUrl = body.avatar_base64 ? saveBase64Image(body.avatar_base64, 'avatar') : '';
  const signatureUrl = body.signature_base64 ? saveBase64Image(body.signature_base64, 'assinatura') : '';
  if ((body.avatar_base64 && !avatarUrl) || (body.signature_base64 && !signatureUrl)) {
    return res.status(400).json({ error: 'Imagem inválida. Use JPG, PNG ou WEBP de até 10 MB.' });
  }

  let newUserId;
  try {
    const cols = ['email', 'password_hash', 'role', 'active', 'invite_pending', 'must_change_password', 'avatar_url', 'signature_url', ...ACCOUNT_FIELDS];
    const values = [
      normalizeEmail(body.email),
      hashPassword(sendInviteEmail ? crypto.randomBytes(18).toString('base64url') : body.password),
      roleKey,
      body.active === false ? 0 : 1,
      sendInviteEmail ? 1 : 0,
      sendInviteEmail ? 0 : 1,
      avatarUrl || '',
      signatureUrl || '',
      ...ACCOUNT_FIELDS.map((f) => (body[f] !== undefined && body[f] !== null ? String(body[f]).trim() : f === 'employment_type' ? 'PROPRIO' : ''))
    ];
    const info = db
      .prepare(`INSERT INTO users (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`)
      .run(...values);
    newUserId = Number(info.lastInsertRowid);
  } catch (err) {
    return res.status(400).json({ error: err.message.includes('UNIQUE') ? 'E-mail já cadastrado.' : err.message });
  }

  // Compatibilidade com o formato antigo (projectIds + role_in_project)
  const assignments = Array.isArray(body.assignments)
    ? body.assignments
    : Array.isArray(body.projectIds)
    ? body.projectIds.map((pid) => ({ project_id: pid, role_in_project: body.role_in_project }))
    : [];
  saveAssignments(newUserId, assignments);

  let inviteWarning = null;
  if (sendInviteEmail) {
    try {
      await sendInvite(req, getAccount(newUserId));
    } catch (err) {
      console.error('Falha ao enviar convite:', err.message);
      inviteWarning = 'Conta criada, mas o e-mail de convite não pôde ser enviado. Use "Reenviar convite".';
    }
  }

  res.status(201).json({ ...getAccount(newUserId), inviteWarning });
});

app.put('/api/users/:id', authenticate, (req, res) => {
  const targetId = Number(req.params.id);
  const existing = db.prepare('SELECT * FROM users WHERE id = ?').get(targetId);
  if (!existing) return res.status(404).json({ error: 'Conta não encontrada.' });

  const body = req.body || {};
  const invalid = validateAccountInput(body, { creating: false });
  if (invalid) return res.status(400).json({ error: invalid });

  const newRole = body.role || existing.role;
  const newActive = body.active !== undefined ? (body.active ? 1 : 0) : existing.active;
  const roleError = checkRoleAssignment(req, newRole, existing.role);
  if (roleError) return res.status(roleError.startsWith('Somente') ? 403 : 400).json({ error: roleError });

  if (targetId === req.user.id && (newRole !== existing.role || !newActive)) {
    return res.status(400).json({ error: 'Você não pode alterar o próprio perfil de acesso nem desativar a própria conta.' });
  }
  if (existing.role === 'ADMIN' && existing.active && (newRole !== 'ADMIN' || !newActive)) {
    const otherAdmins = db
      .prepare("SELECT COUNT(*) as c FROM users WHERE role = 'ADMIN' AND active = 1 AND id != ?")
      .get(targetId).c;
    if (otherAdmins === 0) return res.status(400).json({ error: 'O sistema precisa ter pelo menos um Administrador ativo.' });
  }

  let avatarUrl = existing.avatar_url;
  let signatureUrl = existing.signature_url;
  if (body.avatar_base64) {
    avatarUrl = saveBase64Image(body.avatar_base64, 'avatar');
    if (!avatarUrl) return res.status(400).json({ error: 'Foto inválida. Use JPG, PNG ou WEBP de até 10 MB.' });
  } else if (body.avatar_url === '') avatarUrl = '';
  if (body.signature_base64) {
    signatureUrl = saveBase64Image(body.signature_base64, 'assinatura');
    if (!signatureUrl) return res.status(400).json({ error: 'Assinatura inválida. Use JPG, PNG ou WEBP de até 10 MB.' });
  } else if (body.signature_url === '') signatureUrl = '';

  try {
    const sets = ['email = ?', 'role = ?', 'active = ?', 'avatar_url = ?', 'signature_url = ?', ...ACCOUNT_FIELDS.map((f) => `${f} = ?`)];
    const values = [
      body.email !== undefined ? normalizeEmail(body.email) : existing.email,
      newRole,
      newActive,
      avatarUrl || '',
      signatureUrl || '',
      ...ACCOUNT_FIELDS.map((f) => (body[f] !== undefined && body[f] !== null ? String(body[f]).trim() : existing[f]))
    ];
    db.prepare(`UPDATE users SET ${sets.join(', ')} WHERE id = ?`).run(...values, targetId);
  } catch (err) {
    return res.status(400).json({ error: err.message.includes('UNIQUE') ? 'E-mail já cadastrado.' : err.message });
  }

  if (Array.isArray(body.assignments)) saveAssignments(targetId, body.assignments);
  res.json(getAccount(targetId));
});

// Definir nova senha para uma conta (pede troca no próximo acesso)
app.put('/api/users/:id/password', authenticate, (req, res) => {
  const targetId = Number(req.params.id);
  const { newPassword } = req.body;
  if (!newPassword || String(newPassword).length < PASSWORD_MIN) {
    return res.status(400).json({ error: `A nova senha deve ter pelo menos ${PASSWORD_MIN} caracteres.` });
  }
  const target = db.prepare('SELECT role FROM users WHERE id = ?').get(targetId);
  if (!target) return res.status(404).json({ error: 'Conta não encontrada.' });
  if (target.role === 'ADMIN' && !perms.isAdminRole(req.role)) {
    return res.status(403).json({ error: 'Somente um Administrador pode redefinir a senha de outro Administrador.' });
  }
  db.prepare('UPDATE users SET password_hash = ?, must_change_password = ? WHERE id = ?').run(
    hashPassword(newPassword),
    targetId === req.user.id ? 0 : 1,
    targetId
  );
  res.json({ success: true });
});

// Reenviar convite de primeiro acesso
app.post('/api/users/:id/invite', authenticate, async (req, res) => {
  const account = getAccount(Number(req.params.id));
  if (!account || !account.active) return res.status(404).json({ error: 'Conta não encontrada ou inativa.' });
  if (!mailer.emailAvailable) return res.status(503).json({ error: 'O envio de e-mail não está configurado no servidor.' });
  try {
    db.prepare('UPDATE users SET invite_pending = 1 WHERE id = ? AND last_login_at = ?').run(account.id, '');
    await sendInvite(req, account);
  } catch (err) {
    console.error('Falha ao enviar convite:', err.message);
    return res.status(502).json({ error: 'Não foi possível enviar o convite agora. Tente novamente mais tarde.' });
  }
  res.json({ success: true, message: `Convite enviado para ${account.email}.` });
});

app.put('/api/users/:id/projects', authenticate, (req, res) => {
  const targetUserId = Number(req.params.id);
  const { assignments } = req.body; // Array of { project_id, role_in_project, since_date }
  saveAssignments(targetUserId, Array.isArray(assignments) ? assignments : []);
  res.json({ success: true });
});

// --- Perfis de acesso (Módulo 8 → Perfis de Acesso) ---
function listRoles() {
  const counts = new Map(
    db.prepare('SELECT role, COUNT(*) as c FROM users WHERE active = 1 GROUP BY role').all().map((r) => [r.role, r.c])
  );
  return db
    .prepare('SELECT * FROM roles ORDER BY is_system DESC, id ASC')
    .all()
    .map((r) => ({ ...parseRole(r), users_count: counts.get(r.key) || 0 }));
}

app.get('/api/roles', authenticate, (_req, res) => {
  res.json({ roles: listRoles(), modules: perms.MODULES });
});

const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;
function validateRoleInput(body) {
  if (!body.name || !String(body.name).trim()) return 'Informe o nome do perfil.';
  if (String(body.name).trim().length > 60) return 'Nome do perfil muito longo (máximo 60 caracteres).';
  if (body.color && !HEX_COLOR.test(body.color)) return 'Cor inválida.';
  if (body.scope && !['LINKED', 'ALL'].includes(body.scope)) return 'Abrangência inválida.';
  return null;
}

app.post('/api/roles', authenticate, (req, res) => {
  const body = req.body || {};
  const invalid = validateRoleInput(body);
  if (invalid) return res.status(400).json({ error: invalid });
  const slug = String(body.name)
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '_')
    .replace(/^_|_$/g, '')
    .slice(0, 30);
  const key = `P_${slug || 'PERFIL'}_${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
  try {
    db.prepare(
      'INSERT INTO roles (key, name, description, color, scope, is_system, permissions) VALUES (?, ?, ?, ?, ?, 0, ?)'
    ).run(
      key,
      String(body.name).trim(),
      String(body.description || '').trim(),
      body.color || '#475569',
      body.scope || 'LINKED',
      JSON.stringify(perms.normalizePermissions(body.permissions))
    );
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }
  res.status(201).json(listRoles().find((r) => r.key === key));
});

app.put('/api/roles/:key', authenticate, (req, res) => {
  const existing = db.prepare('SELECT * FROM roles WHERE key = ?').get(req.params.key);
  if (!existing) return res.status(404).json({ error: 'Perfil não encontrado.' });
  if (existing.key === 'ADMIN') {
    return res.status(400).json({ error: 'O perfil Administrador tem sempre acesso total e não pode ser alterado.' });
  }
  if (existing.key === req.user.role && !perms.isAdminRole(req.role)) {
    return res.status(403).json({ error: 'Você não pode alterar as permissões do seu próprio perfil.' });
  }
  const body = { name: existing.name, ...req.body };
  const invalid = validateRoleInput(body);
  if (invalid) return res.status(400).json({ error: invalid });

  db.prepare(
    'UPDATE roles SET name = ?, description = ?, color = ?, scope = ?, permissions = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?'
  ).run(
    String(body.name).trim(),
    body.description !== undefined ? String(body.description).trim() : existing.description,
    body.color || existing.color,
    body.scope || existing.scope,
    body.permissions ? JSON.stringify(perms.normalizePermissions(body.permissions)) : existing.permissions,
    existing.id
  );
  res.json(listRoles().find((r) => r.key === existing.key));
});

app.delete('/api/roles/:key', authenticate, (req, res) => {
  const existing = db.prepare('SELECT * FROM roles WHERE key = ?').get(req.params.key);
  if (!existing) return res.status(404).json({ error: 'Perfil não encontrado.' });
  if (existing.is_system) return res.status(400).json({ error: 'Perfis padrão podem ser ajustados, mas não excluídos.' });
  const inUse = db.prepare('SELECT COUNT(*) as c FROM users WHERE role = ?').get(existing.key).c;
  if (inUse > 0) {
    return res.status(409).json({ error: `Este perfil está em uso por ${inUse} conta(s). Troque o perfil dessas contas antes de excluir.` });
  }
  db.prepare('DELETE FROM roles WHERE id = ?').run(existing.id);
  res.json({ success: true });
});

// ============================================================================
// 3. CADASTRO DE FUNCIONÁRIOS (MÓDULO 3)
// ============================================================================

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

// ----------------------------------------------------------------------------
// Movimentações (histórico com vigência) — usadas pelos Módulos 4 e 5
// ----------------------------------------------------------------------------
const accessFor = (req) => (pid) => canUserAccessProject(req.user, pid);

// Marca cada cadastro com o número de movimentações e se o histórico está incompleto.
function withMovementInfo(resourceType, rows) {
  const movs = resMov.movementsOf(db, resourceType);
  return rows.map((r) => {
    const list = movs.get(Number(r.id)) || [];
    const tl = resMov.buildTimeline(resourceType, list);
    return {
      ...r,
      movement_count: list.filter((m) => !m.cancelled_at).length,
      history_incomplete: tl.hasAlloc ? tl.intervals.some((iv) => iv.unknown_start) : Boolean(r.project_id)
    };
  });
}

// Executa uma alteração de cadastro + movimentações de uma vez (desfaz tudo se algo falhar).
function inSavepoint(fn) {
  db.exec('SAVEPOINT cadastro_mov');
  try {
    const out = fn();
    if (out && out.error) db.exec('ROLLBACK TO cadastro_mov');
    db.exec('RELEASE cadastro_mov');
    return out;
  } catch (err) {
    db.exec('ROLLBACK TO cadastro_mov');
    db.exec('RELEASE cadastro_mov');
    throw err;
  }
}

// Avisos ao registrar movimentação que afeta meses fechados ou folhas finalizadas.
function movementWarnings(projectIds, date) {
  const out = [];
  for (const pid of [...new Set(projectIds.filter(Boolean).map(Number))]) {
    const proj = db.prepare('SELECT code FROM projects WHERE id = ?').get(pid);
    const closed = db
      .prepare("SELECT month, revision FROM rdo_month_closures WHERE project_id = ? AND status = 'CLOSED' AND month >= ? ORDER BY month")
      .all(pid, String(date).slice(0, 7));
    for (const c of closed) {
      const [y, m] = c.month.split('-');
      out.push(
        `Obra ${proj?.code || pid}: o mês ${m}/${y} está fechado (Rev. ${String(c.revision).padStart(2, '0')}) e a emissão não muda. Para refletir esta movimentação, reabra o mês e feche de novo.`
      );
    }
    const finals = db
      .prepare("SELECT COUNT(*) AS n FROM rdo_records WHERE project_id = ? AND status = 'final' AND rdo_date >= ? AND COALESCE(resources_snapshot, '') <> ''")
      .get(pid, date).n;
    if (finals > 0) {
      out.push(`Obra ${proj?.code || pid}: ${finals} folha(s) finalizada(s) a partir desta data mantêm a relação emitida e passam a mostrar aviso (Reabrir e aplicar).`);
    }
  }
  return out;
}

function registerMovementRoutes(basePath, resourceType) {
  const table = resMov.TABLE[resourceType];
  // Pode ver/alterar o histórico quem acessa alguma obra por onde o recurso passou (ou a obra atual).
  const canSeeResource = (req, row) => {
    if (req.allProjects) return true;
    const projects = new Set([row.project_id].filter(Boolean).map(Number));
    for (const m of resMov.movementsOf(db, resourceType, [Number(row.id)]).get(Number(row.id)) || []) {
      if (m.from_project_id) projects.add(Number(m.from_project_id));
      if (m.to_project_id) projects.add(Number(m.to_project_id));
    }
    return [...projects].some((p) => canUserAccessProject(req.user, p));
  };
  const load = (req, res) => {
    const row = db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(Number(req.params.id));
    if (!row) {
      res.status(404).json({ error: 'Cadastro não encontrado.' });
      return null;
    }
    if (!canSeeResource(req, row)) {
      res.status(403).json({ error: 'Sem acesso às obras deste cadastro.' });
      return null;
    }
    return row;
  };
  const afterChange = (projects) => {
    if (resourceType === 'EMPLOYEE') syncRdoWorkForce(projects);
  };

  app.get(`${basePath}/:id/movements`, authenticate, (req, res) => {
    const row = load(req, res);
    if (!row) return;
    res.json(resMov.movementHistory(db, resourceType, row.id, accessFor(req)));
  });

  app.post(`${basePath}/:id/movements`, authenticate, (req, res) => {
    const row = load(req, res);
    if (!row) return;
    const body = req.body || {};
    const before = { project_id: row.project_id };
    const r = inSavepoint(() =>
      resMov.addMovement(db, resourceType, row.id, body, { user: req.user, source: 'MANUAL', canAccess: accessFor(req) })
    );
    if (r.error) return res.status(r.status || 400).json({ error: r.error });
    afterChange([...(r.projects || []), before.project_id]);
    res.status(201).json({
      movement: r.movement,
      warnings: movementWarnings(r.projects || [], r.movement.effective_date),
      ...resMov.movementHistory(db, resourceType, row.id, accessFor(req))
    });
  });

  // Cancelar não apaga: a movimentação fica no histórico como cancelada, com motivo.
  app.post(`${basePath}/:id/movements/:mid/cancel`, authenticate, (req, res) => {
    const row = load(req, res);
    if (!row) return;
    const m = db.prepare('SELECT * FROM resource_movements WHERE id = ? AND resource_type = ? AND resource_id = ?').get(Number(req.params.mid), resourceType, row.id);
    if (!m) return res.status(404).json({ error: 'Movimentação não encontrada.' });
    const r = inSavepoint(() => resMov.cancelMovement(db, m.id, { user: req.user, reason: req.body?.reason, canAccess: accessFor(req) }));
    if (r.error) return res.status(r.status || 400).json({ error: r.error });
    afterChange([...(r.projects || []), row.project_id]);
    res.json({
      movement: r.movement,
      warnings: movementWarnings(r.projects || [], m.effective_date),
      ...resMov.movementHistory(db, resourceType, row.id, accessFor(req))
    });
  });
}
registerMovementRoutes('/api/employees', 'EMPLOYEE');
registerMovementRoutes('/api/equipments', 'EQUIPMENT');

// CPF válido (dígitos verificadores) e sem duplicado, comparando só os números.
function checkEmployeeCpf(cpf, ignoreId) {
  if (!isValidCpf(cpf)) return 'CPF inválido. Confira os números digitados.';
  const digits = String(cpf).replace(/\D+/g, '');
  const dup = db
    .prepare("SELECT id FROM employees WHERE REPLACE(REPLACE(REPLACE(cpf, '.', ''), '-', ''), ' ', '') = ? AND id <> ?")
    .get(digits, ignoreId || 0);
  return dup ? 'CPF já cadastrado no sistema.' : null;
}
const validateEmployeePeriod = (start, end) => {
  if (start && !DATE_RE.test(start)) return 'Data de início inválida.';
  if (end && !DATE_RE.test(end)) return 'Data de fim inválida.';
  if (end && !start) return 'Informe a data de início antes da data de fim.';
  if (start && end && end < start) return 'A data de fim não pode ser anterior à data de início.';
  return null;
};

app.get('/api/employees', authenticate, (req, res) => {
  const { projectId } = req.query;
  const accessible = req.accessibleProjectIds;

  if (accessible.length === 0 && !req.allProjects) {
    return res.json([]);
  }

  let query = `
    SELECT e.*, p.name as project_name, p.code as project_code
    FROM employees e
    LEFT JOIN projects p ON p.id = e.project_id
  `;
  const params = [];

  if (projectId && projectId !== 'ALL') {
    const pid = Number(projectId);
    if (!canUserAccessProject(req.user, pid)) {
      return res.status(403).json({ error: 'Acesso negado a esta obra.' });
    }
    query += ' WHERE e.project_id = ?';
    params.push(pid);
  } else if (!req.allProjects) {
    const placeholders = accessible.map(() => '?').join(',');
    query += ` WHERE e.project_id IN (${placeholders})`;
    params.push(...accessible);
  }

  query += ' ORDER BY e.name ASC';
  const rows = withMovementInfo('EMPLOYEE', db.prepare(query).all(...params));
  res.json(rows.map((r) => hideCosts(req, 'EMPLOYEES', r, 'daily_rate')));
});

app.post('/api/employees', authenticate, (req, res) => {
  const {
    name,
    cpf,
    registration_number,
    role,
    contract_type,
    company,
    phone,
    daily_rate,
    aso_expiry,
    nr_certifications,
    status,
    project_id,
    start_date,
    end_date
  } = req.body;

  if (!name || !cpf || !role) {
    return res.status(400).json({ error: 'Nome, CPF e Função são obrigatórios.' });
  }
  const cpfError = checkEmployeeCpf(cpf, null);
  if (cpfError) return res.status(400).json({ error: cpfError });
  const periodError = validateEmployeePeriod(start_date, end_date);
  if (periodError) return res.status(400).json({ error: periodError });

  if (project_id && !canUserAccessProject(req.user, project_id)) {
    return res.status(403).json({ error: 'Sem permissão para alocar funcionário nesta obra.' });
  }

  try {
    const out = inSavepoint(() => {
      const info = db
        .prepare(`
          INSERT INTO employees (name, cpf, registration_number, role, contract_type, company, phone, daily_rate, aso_expiry, nr_certifications, status, project_id, start_date, end_date)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `)
        .run(
          name.trim(),
          formatCpf(cpf),
          registration_number || `FUNC-${Math.floor(100 + Math.random() * 900)}`,
          role.trim(),
          contract_type || 'CLT',
          company || 'Axis Construtora',
          phone || '',
          can(req, 'EMPLOYEES', 'view_costs') ? Number(daily_rate) || 0 : 0,
          aso_expiry || null,
          nr_certifications || 'NR-18',
          status || 'ATIVO',
          project_id ? Number(project_id) : null,
          start_date || '',
          end_date || ''
        );

      const created = db.prepare('SELECT * FROM employees WHERE id = ?').get(Number(info.lastInsertRowid));
      // Obra + data de início viram a movimentação de entrada (com data de fim, também a saída).
      const plan = resMov.planCadastroChange(db, 'EMPLOYEE', null, created, { notes: req.body.movement_notes });
      if (plan.error) return plan;
      const applied = resMov.applyPlan(db, 'EMPLOYEE', created.id, plan.plan, { user: req.user, source: 'CADASTRO', canAccess: accessFor(req) });
      if (applied.error) return applied;
      return { row: db.prepare('SELECT * FROM employees WHERE id = ?').get(created.id) };
    });
    if (out.error) return res.status(out.status || 400).json({ error: out.error });
    syncRdoWorkForce([out.row.project_id]);
    res.status(201).json(out.row);
  } catch (err) {
    res.status(400).json({ error: err.message.includes('UNIQUE') ? 'CPF já cadastrado no sistema.' : err.message });
  }
});

app.put('/api/employees/:id', authenticate, (req, res) => {
  const empId = Number(req.params.id);
  const existing = db.prepare('SELECT * FROM employees WHERE id = ?').get(empId);
  if (!existing) return res.status(404).json({ error: 'Funcionário não encontrado.' });

  if (existing.project_id && !canUserAccessProject(req.user, existing.project_id)) {
    return res.status(403).json({ error: 'Sem permissão para alterar este funcionário.' });
  }

  const {
    name,
    cpf,
    registration_number,
    role,
    contract_type,
    company,
    phone,
    daily_rate,
    aso_expiry,
    nr_certifications,
    status,
    project_id,
    start_date,
    end_date
  } = req.body;

  // CPF só é validado quando muda (cadastros antigos podem ter CPF fora do padrão)
  const cpfChanged = cpf !== undefined && String(cpf).replace(/\D+/g, '') !== String(existing.cpf || '').replace(/\D+/g, '');
  if (cpfChanged) {
    const cpfError = checkEmployeeCpf(cpf, empId);
    if (cpfError) return res.status(400).json({ error: cpfError });
  }
  const nextCpf = cpfChanged ? formatCpf(cpf) : existing.cpf;

  const nextStart = start_date !== undefined ? start_date || '' : existing.start_date || '';
  const nextEnd = end_date !== undefined ? end_date || '' : existing.end_date || '';
  const periodError = validateEmployeePeriod(nextStart, nextEnd);
  if (periodError) return res.status(400).json({ error: periodError });
  const nextProject = project_id ? Number(project_id) : null;
  if (nextProject && nextProject !== Number(existing.project_id) && !canUserAccessProject(req.user, nextProject)) {
    return res.status(403).json({ error: 'Sem permissão para alocar funcionário nesta obra.' });
  }

  try {
    // Mudança de obra ou de datas vira movimentação (data efetiva = movement_date, padrão hoje).
    const plan = resMov.planCadastroChange(
      db,
      'EMPLOYEE',
      existing,
      { ...existing, project_id: nextProject, start_date: nextStart, end_date: nextEnd, status: status || 'ATIVO' },
      { date: req.body.movement_date, notes: req.body.movement_notes }
    );
    if (plan.error) return res.status(plan.status || 400).json({ error: plan.error });
    const out = inSavepoint(() => {
      db.prepare(`
        UPDATE employees
        SET name = ?, cpf = ?, registration_number = ?, role = ?, contract_type = ?,
            company = ?, phone = ?, daily_rate = ?, aso_expiry = ?, nr_certifications = ?,
            status = ?, project_id = ?, start_date = ?, end_date = ?
        WHERE id = ?
      `).run(
        name,
        nextCpf,
        registration_number,
        role,
        contract_type || 'CLT',
        company || 'Axis Construtora',
        phone || '',
        can(req, 'EMPLOYEES', 'view_costs') ? Number(daily_rate) || 0 : existing.daily_rate,
        aso_expiry || null,
        nr_certifications || '',
        status || 'ATIVO',
        project_id ? Number(project_id) : null,
        nextStart,
        nextEnd,
        empId
      );
      const applied = resMov.applyPlan(db, 'EMPLOYEE', empId, plan.plan, { user: req.user, source: 'CADASTRO', canAccess: accessFor(req) });
      if (applied.error) return applied;
      resMov.recomputeMirror(db, 'EMPLOYEE', empId);
      return { row: db.prepare('SELECT * FROM employees WHERE id = ?').get(empId) };
    });
    if (out.error) return res.status(out.status || 400).json({ error: out.error });
    const updated = out.row;
    syncRdoWorkForce([existing.project_id, updated.project_id]);
    res.json(updated);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.delete('/api/employees/:id', authenticate, (req, res) => {
  const empId = Number(req.params.id);
  const existing = db.prepare('SELECT * FROM employees WHERE id = ?').get(empId);
  if (!existing) return res.status(404).json({ error: 'Funcionário não encontrado.' });

  if (existing.project_id && !canUserAccessProject(req.user, existing.project_id)) {
    return res.status(403).json({ error: 'Sem permissão.' });
  }

  const touched = db.prepare("SELECT from_project_id, to_project_id FROM resource_movements WHERE resource_type = 'EMPLOYEE' AND resource_id = ?").all(empId);
  db.prepare('DELETE FROM employees WHERE id = ?').run(empId);
  // Folhas finalizadas e meses fechados guardam a própria cópia; o histórico do cadastro sai junto.
  db.prepare("DELETE FROM resource_movements WHERE resource_type = 'EMPLOYEE' AND resource_id = ?").run(empId);
  syncRdoWorkForce([existing.project_id, ...touched.flatMap((m) => [m.from_project_id, m.to_project_id])]);
  res.json({ success: true });
});

// Importação / exportação por planilha dos Módulos 4 e 5
registerImportRoutes(app, { db, authenticate, can, canUserAccessProject, syncRdoWorkForce, validateEmployeePeriod });
// Categorias e status operacionais de equipamentos (Configurações)
equipmentParams.registerEquipmentParamRoutes(app, { db, authenticate });

// ============================================================================
// 4. CADASTRO DE EQUIPAMENTOS (MÓDULO 4)
// ============================================================================

// Categoria e status precisam estar na lista de Configurações > Campos de Equipamentos.
function equipmentParamError(category, status) {
  const has = (group, code) => db.prepare('SELECT 1 FROM equipment_params WHERE group_key = ? AND code = ?').get(group, code);
  if (category && !has('CATEGORY', category)) return `Categoria "${category}" não está cadastrada em Configurações.`;
  if (status && !has('STATUS', status)) return `Status "${status}" não está cadastrado em Configurações.`;
  return null;
}

app.get('/api/equipments', authenticate, (req, res) => {
  const { projectId } = req.query;
  const accessible = req.accessibleProjectIds;

  if (accessible.length === 0 && !req.allProjects) {
    return res.json([]);
  }

  let query = `
    SELECT eq.*, p.name as project_name, p.code as project_code
    FROM equipments eq
    LEFT JOIN projects p ON p.id = eq.project_id
  `;
  const params = [];

  if (projectId && projectId !== 'ALL') {
    const pid = Number(projectId);
    if (!canUserAccessProject(req.user, pid)) {
      return res.status(403).json({ error: 'Acesso negado a esta obra.' });
    }
    query += ' WHERE eq.project_id = ?';
    params.push(pid);
  } else if (!req.allProjects) {
    const placeholders = accessible.map(() => '?').join(',');
    query += ` WHERE eq.project_id IN (${placeholders})`;
    params.push(...accessible);
  }

  query += ' ORDER BY eq.code ASC';
  const rows = withMovementInfo('EQUIPMENT', db.prepare(query).all(...params));
  res.json(rows.map((r) => hideCosts(req, 'EQUIPMENTS', r, 'daily_cost')));
});

app.post('/api/equipments', authenticate, (req, res) => {
  const {
    code,
    name,
    category,
    brand,
    model,
    serial_number,
    ownership,
    supplier,
    daily_cost,
    status,
    last_maintenance,
    next_maintenance,
    project_id,
    notes,
    mobilized_at,
    demobilized_at
  } = req.body;

  if (!code || !name || !category) {
    return res.status(400).json({ error: 'Código/TAG, Nome e Categoria são obrigatórios.' });
  }
  const paramError = equipmentParamError(category, status || 'OPERACIONAL');
  if (paramError) return res.status(400).json({ error: paramError });

  if (project_id && !canUserAccessProject(req.user, project_id)) {
    return res.status(403).json({ error: 'Sem permissão para alocar equipamento nesta obra.' });
  }

  try {
    const out = inSavepoint(() => {
      const info = db
        .prepare(`
          INSERT INTO equipments (code, name, category, brand, model, serial_number, ownership, supplier, daily_cost, status, last_maintenance, next_maintenance, project_id, notes, mobilized_at, demobilized_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `)
        .run(
          code.trim().toUpperCase(),
          name.trim(),
          category,
          brand || '',
          model || '',
          serial_number || '',
          ownership || 'PROPRIO',
          supplier || '',
          can(req, 'EQUIPMENTS', 'view_costs') ? Number(daily_cost) || 0 : 0,
          status || 'OPERACIONAL',
          last_maintenance || null,
          next_maintenance || null,
          project_id ? Number(project_id) : null,
          notes || '',
          mobilized_at || '',
          demobilized_at || ''
        );

      const created = db.prepare('SELECT * FROM equipments WHERE id = ?').get(Number(info.lastInsertRowid));
      // Obra + data de mobilização viram a movimentação de mobilização (com desmobilização, também a saída).
      const plan = resMov.planCadastroChange(db, 'EQUIPMENT', null, created, { notes: req.body.movement_notes });
      if (plan.error) return plan;
      const applied = resMov.applyPlan(db, 'EQUIPMENT', created.id, plan.plan, { user: req.user, source: 'CADASTRO', canAccess: accessFor(req) });
      if (applied.error) return applied;
      return { row: db.prepare('SELECT * FROM equipments WHERE id = ?').get(created.id) };
    });
    if (out.error) return res.status(out.status || 400).json({ error: out.error });
    res.status(201).json(out.row);
  } catch (err) {
    res.status(400).json({ error: err.message.includes('UNIQUE') ? 'Código/TAG de equipamento já cadastrado.' : err.message });
  }
});

app.put('/api/equipments/:id', authenticate, (req, res) => {
  const eqId = Number(req.params.id);
  const existing = db.prepare('SELECT * FROM equipments WHERE id = ?').get(eqId);
  if (!existing) return res.status(404).json({ error: 'Equipamento não encontrado.' });

  if (existing.project_id && !canUserAccessProject(req.user, existing.project_id)) {
    return res.status(403).json({ error: 'Sem permissão.' });
  }

  const {
    code,
    name,
    category,
    brand,
    model,
    serial_number,
    ownership,
    supplier,
    daily_cost,
    status,
    last_maintenance,
    next_maintenance,
    project_id,
    notes,
    mobilized_at,
    demobilized_at
  } = req.body;

  const paramError = equipmentParamError(category, status || existing.status || 'OPERACIONAL');
  if (paramError) return res.status(400).json({ error: paramError });
  const nextProject = project_id ? Number(project_id) : null;
  if (nextProject && nextProject !== Number(existing.project_id) && !canUserAccessProject(req.user, nextProject)) {
    return res.status(403).json({ error: 'Sem permissão para alocar equipamento nesta obra.' });
  }
  const nextMob = mobilized_at !== undefined ? mobilized_at || '' : existing.mobilized_at || '';
  const nextDemob = demobilized_at !== undefined ? demobilized_at || '' : existing.demobilized_at || '';
  if (nextMob && nextDemob && nextDemob < nextMob) return res.status(400).json({ error: 'A desmobilização não pode ser antes da mobilização.' });

  try {
    // Mudança de obra, datas ou situação (manutenção) vira movimentação, sem apagar o histórico.
    const plan = resMov.planCadastroChange(
      db,
      'EQUIPMENT',
      existing,
      { ...existing, project_id: nextProject, mobilized_at: nextMob, demobilized_at: nextDemob, status: status || 'OPERACIONAL' },
      { date: req.body.movement_date, notes: req.body.movement_notes }
    );
    if (plan.error) return res.status(plan.status || 400).json({ error: plan.error });
    const out = inSavepoint(() => {
      db.prepare(`
        UPDATE equipments
        SET code = ?, name = ?, category = ?, brand = ?, model = ?, serial_number = ?,
            ownership = ?, supplier = ?, daily_cost = ?, status = ?,
            last_maintenance = ?, next_maintenance = ?, project_id = ?, notes = ?,
            mobilized_at = ?, demobilized_at = ?
        WHERE id = ?
      `).run(
        code,
        name,
        category,
        brand || '',
        model || '',
        serial_number || '',
        ownership || 'PROPRIO',
        supplier || '',
        can(req, 'EQUIPMENTS', 'view_costs') ? Number(daily_cost) || 0 : existing.daily_cost,
        status || 'OPERACIONAL',
        last_maintenance || null,
        next_maintenance || null,
        project_id ? Number(project_id) : null,
        notes || '',
        nextMob,
        nextDemob,
        eqId
      );
      const applied = resMov.applyPlan(db, 'EQUIPMENT', eqId, plan.plan, { user: req.user, source: 'CADASTRO', canAccess: accessFor(req) });
      if (applied.error) return applied;
      resMov.recomputeMirror(db, 'EQUIPMENT', eqId);
      return { row: db.prepare('SELECT * FROM equipments WHERE id = ?').get(eqId) };
    });
    if (out.error) return res.status(out.status || 400).json({ error: out.error });
    res.json(out.row);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.delete('/api/equipments/:id', authenticate, (req, res) => {
  const eqId = Number(req.params.id);
  const existing = db.prepare('SELECT * FROM equipments WHERE id = ?').get(eqId);
  if (!existing) return res.status(404).json({ error: 'Equipamento não encontrado.' });

  if (existing.project_id && !canUserAccessProject(req.user, existing.project_id)) {
    return res.status(403).json({ error: 'Sem permissão.' });
  }

  db.prepare('DELETE FROM equipments WHERE id = ?').run(eqId);
  // Folhas finalizadas e meses fechados guardam a própria cópia; o histórico do cadastro sai junto.
  db.prepare("DELETE FROM resource_movements WHERE resource_type = 'EQUIPMENT' AND resource_id = ?").run(eqId);
  res.json({ success: true });
});

// ============================================================================
// 5. REGISTRO FOTOGRÁFICO E CONFIGURAÇÃO DE RELATÓRIO (MÓDULO 1)
// ============================================================================

app.get('/api/report-settings', authenticate, (_req, res) => {
  const row = db.prepare('SELECT * FROM report_settings WHERE id = 1').get();
  res.json(row ? { ...row, resource_report_banners: parseResourceBanners(row) } : {});
});

// ----------------------------------------------------------------------------
// Banners específicos por relatório
// Cada relatório pode usar o banner padrão (o mesmo do RDO e do fotográfico) ou um banner próprio.
// ----------------------------------------------------------------------------
const RESOURCE_BANNER_KINDS = ['EQUIPMENT', 'EMPLOYEE', 'PLUVIOMETRY'];

function parseResourceBanners(rs) {
  try {
    const obj = JSON.parse(rs?.resource_report_banners || '{}');
    return obj && typeof obj === 'object' && !Array.isArray(obj) ? obj : {};
  } catch {
    return {};
  }
}

const bannerFromDefault = (rs = {}) => ({
  source: 'DEFAULT',
  mode: rs.banner_mode || 'TEXT',
  image_url: rs.banner_image_url || '',
  text: rs.banner_text || '',
  text_align: rs.banner_text_align || 'CENTER',
  font_size: rs.banner_font_size || 'MEDIUM',
  bold: rs.banner_bold === undefined || rs.banner_bold === null ? 1 : Number(rs.banner_bold) ? 1 : 0,
  italic: Number(rs.banner_italic) ? 1 : 0,
  underline: Number(rs.banner_underline) ? 1 : 0,
  color: rs.banner_color || '#0f172a'
});

// Banner efetivo de um relatório: o próprio (se configurado e ativo) ou o padrão.
function resolveResourceBanner(rs, kind) {
  const own = parseResourceBanners(rs)[kind];
  if (!own || own.use_default !== false) return bannerFromDefault(rs || {});
  return {
    source: 'CUSTOM',
    mode: own.mode || 'TEXT',
    image_url: own.image_url || '',
    text: own.text ?? '',
    text_align: own.text_align || 'CENTER',
    font_size: own.font_size || 'MEDIUM',
    bold: own.bold ? 1 : 0,
    italic: own.italic ? 1 : 0,
    underline: own.underline ? 1 : 0,
    color: own.color || '#0f172a'
  };
}

app.put('/api/report-settings/resource-banner/:kind', authenticate, (req, res) => {
  const kind = String(req.params.kind || '').toUpperCase();
  if (!RESOURCE_BANNER_KINDS.includes(kind)) return res.status(400).json({ error: 'Relatório inválido (use EQUIPMENT, EMPLOYEE ou PLUVIOMETRY).' });
  const b = req.body || {};
  const pick = (v, allowed, def) => (allowed.includes(v) ? v : def);
  const rs = db.prepare('SELECT * FROM report_settings WHERE id = 1').get() || {};
  const all = parseResourceBanners(rs);
  const prev = all[kind] || {};
  let imageUrl = b.image_url !== undefined ? String(b.image_url || '').trim() : prev.image_url || '';
  if (b.image_base64) {
    const saved = String(b.image_base64).startsWith('data:image/') ? saveBase64Image(b.image_base64, `banner-${kind.toLowerCase()}`) : null;
    if (!saved) return res.status(400).json({ error: 'Imagem do banner inválida. Use JPG, PNG, WEBP ou GIF de até 10 MB.' });
    imageUrl = saved;
  }
  if (imageUrl && !/^(\/uploads\/|https?:\/\/)/.test(imageUrl)) {
    return res.status(400).json({ error: 'Informe a imagem por upload, por um caminho /uploads/... ou por um endereço http(s).' });
  }
  const text = b.text !== undefined ? String(b.text ?? '').slice(0, 1000) : prev.text ?? '';
  const color = /^#[0-9a-fA-F]{6}$/.test(String(b.color || '')) ? b.color : prev.color || '#0f172a';
  all[kind] = {
    use_default: b.use_default === undefined ? prev.use_default !== false : Boolean(b.use_default) && b.use_default !== 'false',
    mode: pick(b.mode, ['TEXT', 'IMAGE', 'BOTH'], prev.mode || 'TEXT'),
    image_url: imageUrl,
    text,
    text_align: pick(b.text_align, ['LEFT', 'CENTER', 'RIGHT'], prev.text_align || 'CENTER'),
    font_size: pick(b.font_size, ['SMALL', 'MEDIUM', 'LARGE'], prev.font_size || 'MEDIUM'),
    bold: b.bold !== undefined ? (b.bold ? 1 : 0) : prev.bold ?? 1,
    italic: b.italic !== undefined ? (b.italic ? 1 : 0) : prev.italic ?? 0,
    underline: b.underline !== undefined ? (b.underline ? 1 : 0) : prev.underline ?? 0,
    color,
    updated_at: new Date().toISOString(),
    updated_by: req.user?.name || ''
  };
  if (all[kind].mode !== 'TEXT' && !all[kind].image_url && !all[kind].use_default) {
    return res.status(400).json({ error: 'Envie a imagem do banner ou escolha o modo Texto.' });
  }
  db.prepare('UPDATE report_settings SET resource_report_banners = ?, updated_at = CURRENT_TIMESTAMP WHERE id = 1').run(JSON.stringify(all));
  const updated = db.prepare('SELECT * FROM report_settings WHERE id = 1').get();
  res.json({ resource_report_banners: parseResourceBanners(updated), banner: resolveResourceBanner(updated, kind) });
});

app.put('/api/report-settings', authenticate, upload.single('banner_file'), (req, res) => {
  const existing = db.prepare('SELECT * FROM report_settings WHERE id = 1').get();
  const {
    orientation,
    photos_per_page,
    banner_mode,
    banner_image_base64,
    banner_image_url,
    banner_text,
    banner_text_align,
    banner_font_size,
    banner_bold,
    banner_italic,
    banner_underline,
    banner_color,
    subheader_text,
    subheader_align,
    subheader_bold,
    footer_text,
    show_empty_placeholders,
    contract_number,
    contractor_company,
    supervisor_company,
    client_name,
    regional_superintendency,
    contractor_manager,
    contractor_representative,
    supervisor_engineer,
    fiscal_engineer,
    banner_logo_left_url,
    banner_logo_right_url,
    rdo_show_resources_block
  } = req.body;

  let finalBannerUrl =
    banner_image_url !== undefined ? banner_image_url : existing?.banner_image_url || '';

  if (req.file) {
    finalBannerUrl = `/uploads/${req.file.filename}`;
  } else if (banner_image_base64 && banner_image_base64.startsWith('data:image/')) {
    const saved = saveBase64Image(banner_image_base64, 'banner-relatorio');
    if (!saved) return res.status(400).json({ error: 'Imagem do banner inválida. Use JPG, PNG, WEBP ou GIF de até 10 MB.' });
    finalBannerUrl = saved;
  }

  db.prepare(`
    UPDATE report_settings
    SET orientation = ?,
        photos_per_page = ?,
        banner_mode = ?,
        banner_image_url = ?,
        banner_text = ?,
        banner_text_align = ?,
        banner_font_size = ?,
        banner_bold = ?,
        banner_italic = ?,
        banner_underline = ?,
        banner_color = ?,
        subheader_text = ?,
        subheader_align = ?,
        subheader_bold = ?,
        footer_text = ?,
        show_empty_placeholders = ?,
        contract_number = ?,
        contractor_company = ?,
        supervisor_company = ?,
        client_name = ?,
        regional_superintendency = ?,
        contractor_manager = ?,
        contractor_representative = ?,
        supervisor_engineer = ?,
        fiscal_engineer = ?,
        banner_logo_left_url = ?,
        banner_logo_right_url = ?,
        rdo_show_resources_block = ?,
        updated_at = CURRENT_TIMESTAMP
    WHERE id = 1
  `).run(
    orientation || existing.orientation || 'PORTRAIT',
    Number(photos_per_page) || existing.photos_per_page || 6,
    banner_mode || existing.banner_mode || 'TEXT',
    finalBannerUrl,
    banner_text !== undefined ? banner_text : existing.banner_text,
    banner_text_align || existing.banner_text_align || 'CENTER',
    banner_font_size || existing.banner_font_size || 'MEDIUM',
    banner_bold !== undefined ? (banner_bold ? 1 : 0) : existing.banner_bold,
    banner_italic !== undefined ? (banner_italic ? 1 : 0) : existing.banner_italic,
    banner_underline !== undefined ? (banner_underline ? 1 : 0) : existing.banner_underline,
    banner_color || existing.banner_color || '#0f172a',
    subheader_text !== undefined ? subheader_text : existing.subheader_text,
    subheader_align || existing.subheader_align || 'CENTER',
    subheader_bold !== undefined ? (subheader_bold ? 1 : 0) : existing.subheader_bold,
    footer_text !== undefined ? footer_text : existing.footer_text,
    show_empty_placeholders !== undefined ? (show_empty_placeholders ? 1 : 0) : existing.show_empty_placeholders,
    contract_number !== undefined ? contract_number : existing.contract_number,
    contractor_company !== undefined ? contractor_company : existing.contractor_company,
    supervisor_company !== undefined ? supervisor_company : existing.supervisor_company,
    client_name !== undefined ? client_name : existing.client_name,
    regional_superintendency !== undefined ? regional_superintendency : existing.regional_superintendency,
    contractor_manager !== undefined ? contractor_manager : existing.contractor_manager,
    contractor_representative !== undefined ? contractor_representative : existing.contractor_representative,
    supervisor_engineer !== undefined ? supervisor_engineer : existing.supervisor_engineer,
    fiscal_engineer !== undefined ? fiscal_engineer : existing.fiscal_engineer,
    banner_logo_left_url !== undefined ? banner_logo_left_url : existing.banner_logo_left_url,
    banner_logo_right_url !== undefined ? banner_logo_right_url : existing.banner_logo_right_url,
    rdo_show_resources_block !== undefined
      ? (['1', 'true', 1, true].includes(rdo_show_resources_block) ? 1 : 0)
      : Number(existing.rdo_show_resources_block) || 0
  );

  const updated = db.prepare('SELECT * FROM report_settings WHERE id = 1').get();
  res.json({ ...updated, resource_report_banners: parseResourceBanners(updated) });
});

// Tamanho (bytes) do arquivo de uma foto em /uploads — permite acompanhar o uso de armazenamento.
function uploadFileSize(imageUrl) {
  if (!imageUrl || !String(imageUrl).startsWith('/uploads/')) return null;
  try {
    return fs.statSync(path.join(uploadsDir, path.basename(imageUrl))).size;
  } catch {
    return null;
  }
}
const withFileSize = (row) => (row ? { ...row, file_size: uploadFileSize(row.image_url) } : row);

// Remove o arquivo de uma foto substituída/excluída, se nenhum outro registro ainda o usa.
// Uma foto do Registro Fotográfico usada em ocorrência compartilha o mesmo arquivo: confere as duas tabelas.
function removeUnusedPhotoFile(imageUrl) {
  if (!imageUrl || !String(imageUrl).startsWith('/uploads/')) return;
  const stillUsed =
    db.prepare('SELECT 1 FROM photos WHERE image_url = ? LIMIT 1').get(imageUrl) ||
    db.prepare('SELECT 1 FROM occurrence_photos WHERE image_url = ? LIMIT 1').get(imageUrl);
  if (stillUsed) return;
  try {
    const fp = path.join(uploadsDir, path.basename(imageUrl));
    if (fs.existsSync(fp)) fs.unlinkSync(fp);
  } catch (err) {
    console.error('Falha ao remover arquivo de foto:', err.message);
  }
}

// ---------------------------------------------------------------------------
// Localização (GPS) das fotos
// ---------------------------------------------------------------------------
const GPS_SOURCES = ['EXIF', 'DEVICE', 'MANUAL'];

// Lê latitude/longitude enviadas pelo navegador.
// Retorna undefined (campo não enviado: mantém), null (limpar) ou { latitude, longitude, gps_source }.
function parseGpsBody(body) {
  if (!body || !Object.prototype.hasOwnProperty.call(body, 'latitude')) return undefined;
  const rawLat = body.latitude;
  const rawLng = body.longitude;
  if (rawLat === '' || rawLat === null || rawLng === '' || rawLng === null || rawLng === undefined) return null;
  const latitude = Number(rawLat);
  const longitude = Number(rawLng);
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude) || Math.abs(latitude) > 90 || Math.abs(longitude) > 180) {
    return null;
  }
  const src = String(body.gps_source || '').toUpperCase();
  return {
    latitude: Number(latitude.toFixed(7)),
    longitude: Number(longitude.toFixed(7)),
    gps_source: GPS_SOURCES.includes(src) ? src : 'MANUAL'
  };
}

// GPS gravado no próprio arquivo enviado (quando o navegador não comprimiu a foto).
function gpsFromStoredFile(imageUrl) {
  if (!imageUrl || !String(imageUrl).startsWith('/uploads/')) return null;
  if (!/\.jpe?g$/i.test(imageUrl)) return null;
  const gps = readGpsFromFile(path.join(uploadsDir, path.basename(imageUrl)));
  return gps ? { ...gps, gps_source: 'EXIF' } : null;
}

// Recuperação, uma única vez por foto, do GPS das fotos enviadas antes do mapa existir.
// Fotos enviadas sem compressão (até 07/11/2026, ou quando a compressão não reduzia o arquivo) ainda têm o EXIF.
function backfillPhotoGps() {
  try {
    const rows = db
      .prepare("SELECT id, image_url FROM photos WHERE COALESCE(gps_checked, 0) = 0 AND latitude IS NULL")
      .all();
    if (!rows.length) return;
    const setGps = db.prepare(
      "UPDATE photos SET latitude = ?, longitude = ?, gps_source = 'EXIF', gps_checked = 1 WHERE id = ?"
    );
    const setChecked = db.prepare('UPDATE photos SET gps_checked = 1 WHERE id = ?');
    let found = 0;
    rows.forEach((r) => {
      const gps = gpsFromStoredFile(r.image_url);
      if (gps) {
        setGps.run(gps.latitude, gps.longitude, r.id);
        found++;
      } else {
        setChecked.run(r.id);
      }
    });
    console.log(`GPS das fotos: ${rows.length} verificada(s), ${found} com localização recuperada.`);
  } catch (err) {
    console.error('Falha ao recuperar GPS das fotos:', err.message);
  }
}
backfillPhotoGps();

// GPS de uma foto anexada à ocorrência: o que o navegador leu da foto original, senão o EXIF do arquivo salvo.
function saveOccPhotoGps(occPhotoId, ph, imageUrl) {
  const gps = parseGpsBody(ph) || gpsFromStoredFile(imageUrl);
  db.prepare('UPDATE occurrence_photos SET latitude = ?, longitude = ?, gps_source = ?, gps_checked = 1 WHERE id = ?').run(
    gps ? gps.latitude : null,
    gps ? gps.longitude : null,
    gps ? gps.gps_source : '',
    Number(occPhotoId)
  );
}

// Galeria única: a foto enviada na ocorrência (ou na resposta do atendimento) é gravada no Registro Fotográfico
// como evidência (fora do relatório do mês e sem gerar serviço no RDO) e ligada à ocorrência pelo source_photo_id.
// Retorna o id do vínculo em occurrence_photos, ou null se a imagem for inválida.
function saveOccurrenceUpload(occ, user, ph, { phase, stepId = null } = {}) {
  if (!occ) return null;
  const url = saveBase64Image(ph?.base64);
  if (!url) return null;
  const finalPhase = stepId ? 'ATENDIMENTO' : OCC_PHOTO_PHASES.includes(phase) ? phase : 'REGISTRO';
  const gps = parseGpsBody(ph) || gpsFromStoredFile(url);
  const caption = String(ph?.caption || '').trim().slice(0, 300);
  const isDate = (v) => typeof v === 'string' && v !== '' && validIsoDate(v);
  const takenAt = isDate(ph?.taken_at)
    ? ph.taken_at
    : finalPhase === 'REGISTRO' && isDate(occ.occurrence_date)
      ? occ.occurrence_date
      : todayISO();
  const photo = db
    .prepare(
      `INSERT INTO photos (project_id, user_id, title, description, stage, location_area, taken_at, image_url, weather_condition,
         latitude, longitude, gps_source, gps_checked, origin, in_report, is_service)
       VALUES (?, ?, ?, '', ?, ?, ?, ?, 'SOL', ?, ?, ?, 1, ?, 0, 0)`
    )
    .run(
      occ.project_id,
      user?.id || null,
      caption || occ.title,
      evidencePhotoStage(),
      occ.location_area || '',
      takenAt,
      url,
      gps ? gps.latitude : null,
      gps ? gps.longitude : null,
      gps ? gps.gps_source : '',
      stepId ? 'ATENDIMENTO' : 'OCORRENCIA'
    );
  const info = db
    .prepare(
      `INSERT INTO occurrence_photos (occurrence_id, user_id, image_url, caption, phase, step_id, source_photo_id,
         latitude, longitude, gps_source, gps_checked)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`
    )
    .run(
      occ.id,
      user?.id || null,
      url,
      caption,
      finalPhase,
      stepId,
      Number(photo.lastInsertRowid),
      gps ? gps.latitude : null,
      gps ? gps.longitude : null,
      gps ? gps.gps_source : ''
    );
  return Number(info.lastInsertRowid);
}

// Foto da galeria que só existia como evidência (enviada pela ocorrência, sem outro uso): pode sair junto com o vínculo.
function isOrphanEvidencePhoto(photo) {
  if (!photo || (photo.origin || 'GALERIA') === 'GALERIA') return false;
  if (Number(photo.in_report) === 1 || Number(photo.is_service) === 1) return false;
  return !db.prepare('SELECT 1 FROM occurrence_photos WHERE source_photo_id = ? LIMIT 1').get(photo.id);
}

// Mesma recuperação única para as fotos enviadas direto nas ocorrências.
function backfillOccurrencePhotoGps() {
  try {
    const rows = db
      .prepare(
        'SELECT id, image_url FROM occurrence_photos WHERE COALESCE(gps_checked, 0) = 0 AND latitude IS NULL AND source_photo_id IS NULL'
      )
      .all();
    if (!rows.length) return;
    let found = 0;
    rows.forEach((r) => {
      const gps = gpsFromStoredFile(r.image_url);
      if (gps) found++;
      saveOccPhotoGps(r.id, null, r.image_url);
    });
    console.log(`GPS das fotos de ocorrências: ${rows.length} verificada(s), ${found} com localização recuperada.`);
  } catch (err) {
    console.error('Falha ao recuperar GPS das fotos de ocorrências:', err.message);
  }
}
backfillOccurrencePhotoGps();

// AUTO é a preferência persistida. A leitura atual vale mesmo para fotos anteriores à importação.
function photoWeather(pid, day) {
  const rain = getDayPluviometry(pid, day);
  if (!rain) return 'PENDENTE';
  const shifts = [rain.morning_weather, rain.afternoon_weather, rain.night_weather];
  if (shifts.includes('IMPRATICAVEL')) return 'IMPRATICAVEL';
  if (shifts.includes('CHUVA_FORTE')) return 'CHUVA_FORTE';
  if (shifts.includes('CHUVA_FRACA')) return 'CHUVA_FRACA';
  if (Number(rain.rainfall_mm) > 0) return rain.rainfall_mm >= 10 ? 'CHUVA_FORTE' : 'CHUVA_FRACA';
  if (shifts.includes('NUBLADO')) return 'NUBLADO';
  return shifts.includes('SOL') ? 'SOL' : 'SEM_EXPEDIENTE';
}

function resolvePhotoWeather(row, cache = new Map()) {
  if (row?.weather_condition !== 'AUTO') return row;
  const day = String(row.taken_at).slice(0, 10);
  const key = row.project_id + '/' + day;
  if (!cache.has(key)) cache.set(key, photoWeather(row.project_id, day));
  return { ...row, weather_auto: true, weather_condition: cache.get(key) };
}

app.get('/api/photos/weather-preview', authenticate, (req, res) => {
  const pid = Number(req.query.projectId);
  const date = String(req.query.date || '');
  if (!canUserAccessProject(req.user, pid)) return res.sendStatus(403);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return res.sendStatus(400);
  res.json({ condition: photoWeather(pid, date) });
});

app.get('/api/photos', authenticate, (req, res) => {
  const { projectId, stage } = req.query;
  const accessible = req.accessibleProjectIds;
  if (accessible.length === 0) return res.json([]);

  let targetIds = accessible;
  if (projectId && projectId !== 'ALL') {
    const pid = Number(projectId);
    if (!canUserAccessProject(req.user, pid)) {
      return res.status(403).json({ error: 'Sem acesso a esta obra.' });
    }
    targetIds = expandProjectTarget(req, pid);
  }

  const placeholders = targetIds.map(() => '?').join(',');
  let query = `
    SELECT ph.*, p.name as project_name, p.code as project_code, u.name as author_name,
      (SELECT COUNT(*) FROM photo_report_items i WHERE i.photo_id = ph.id) AS report_count
    FROM photos ph
    JOIN projects p ON p.id = ph.project_id
    LEFT JOIN users u ON u.id = ph.user_id
    WHERE ph.project_id IN (${placeholders})
  `;
  const params = [...targetIds];

  if (stage && stage !== 'ALL') {
    query += ' AND ph.stage = ?';
    params.push(stage);
  }

  const cache = new Map();
  if (req.query.weatherOnly === '1') {
    query += " AND ph.weather_condition = 'AUTO'";
    if (!perms.can(req.role, 'OCCURRENCES', 'view')) query += " AND COALESCE(ph.origin, 'GALERIA') = 'GALERIA'";
    const results = db.prepare(query).all(...params).map(row => {
      const { id, weather_condition } = resolvePhotoWeather(row, cache);
      return { id, weather_condition };
    });
    return res.json(results);
  }
  query += ' ORDER BY ph.taken_at DESC, ph.id DESC';
  const rows = db.prepare(query).all(...params).map(row => resolvePhotoWeather(withFileSize(row), cache));
  // Quem não vê ocorrências não vê as evidências enviadas por elas.
  if (!perms.can(req.role, 'OCCURRENCES', 'view')) {
    return res.json(rows.filter((r) => (r.origin || 'GALERIA') === 'GALERIA'));
  }
  res.json(attachLinkedOccurrences(rows));
});

// ----------------------------------------------------------------------------
// RELATÓRIOS FOTOGRÁFICOS AVULSOS
// Cada relatório tem título, data e as fotos escolhidas (uma foto pode estar em vários).
// O relatório do mês (fotos com ★) continua existindo à parte.
// ----------------------------------------------------------------------------
const PHOTO_REPORT_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function photoReportRow(id) {
  return db
    .prepare(
      `SELECT r.*, p.name AS project_name, p.code AS project_code, u.name AS author_name,
              rr.folio_number AS rdo_folio, rr.rdo_date AS rdo_date, rr.status AS rdo_status,
              (SELECT COUNT(*) FROM photo_report_items i WHERE i.report_id = r.id) AS photo_count
       FROM photo_reports r
       JOIN projects p ON p.id = r.project_id
       LEFT JOIN users u ON u.id = r.created_by
       LEFT JOIN rdo_records rr ON rr.id = r.rdo_id
       WHERE r.id = ?`
    )
    .get(Number(id));
}

function photoReportPhotos(reportId) {
  const cache = new Map();
  return db
    .prepare(
      `SELECT ph.*, p.name as project_name, p.code as project_code, u.name as author_name, i.position AS report_position
       FROM photo_report_items i
       JOIN photos ph ON ph.id = i.photo_id
       JOIN projects p ON p.id = ph.project_id
       LEFT JOIN users u ON u.id = ph.user_id
       WHERE i.report_id = ?
       ORDER BY i.position ASC, ph.taken_at ASC, ph.id ASC`
    )
    .all(Number(reportId))
    .map(row => resolvePhotoWeather(withFileSize(row), cache));
}

// Valida o corpo de criação/edição. Devolve { error } ou os valores limpos.
function parsePhotoReportBody(req, existing = null) {
  const body = req.body || {};
  const title = body.title !== undefined ? String(body.title || '').trim() : existing?.title || '';
  // Por data (um dia) ou por período (início e fim). No período, report_date = data final (folha RDO vinculada).
  const mode = body.period_start !== undefined || body.period_end !== undefined
    ? String(body.period_start || '').trim() || String(body.period_end || '').trim() ? 'PERIODO' : 'DATA'
    : body.report_date !== undefined ? 'DATA' : existing?.period_start ? 'PERIODO' : 'DATA';
  let periodStart = '';
  let reportDate = '';
  if (mode === 'PERIODO') {
    periodStart = body.period_start !== undefined ? String(body.period_start || '').trim() : existing?.period_start || '';
    reportDate = body.period_end !== undefined ? String(body.period_end || '').trim() : existing?.report_date || '';
  } else {
    reportDate = body.report_date !== undefined ? String(body.report_date || '').trim() : existing?.report_date || '';
  }
  const notes = body.notes !== undefined ? String(body.notes || '').trim() : existing?.notes || '';
  const projectId = existing ? Number(existing.project_id) : Number(body.project_id);
  if (!projectId) return { error: 'Escolha a obra do relatório.' };
  if (!title) return { error: 'Dê um título ao relatório fotográfico.' };
  if (title.length > 200) return { error: 'Título muito longo (máximo 200 caracteres).' };
  if (mode === 'PERIODO') {
    if (!PHOTO_REPORT_DATE_RE.test(periodStart) || !PHOTO_REPORT_DATE_RE.test(reportDate)) {
      return { error: 'Informe a data inicial e a data final do período.' };
    }
    if (periodStart > reportDate) return { error: 'A data inicial do período não pode ser depois da final.' };
    if (periodStart === reportDate) periodStart = '';
  } else if (!PHOTO_REPORT_DATE_RE.test(reportDate)) return { error: 'Informe a data do relatório.' };
  if (!canUserAccessProject(req.user, projectId)) return { error: 'Sem acesso a esta obra.', status: 403 };
  if (isGroupProject(projectId)) return { error: GROUP_TARGET_ERROR };

  let photoIds = null;
  if (body.photo_ids !== undefined || !existing) {
    photoIds = [...new Set((body.photo_ids || []).map(Number).filter((n) => Number.isInteger(n) && n > 0))];
    if (!photoIds.length) return { error: 'Escolha ao menos uma foto para o relatório.' };
    if (photoIds.length > 500) return { error: 'Um relatório aceita no máximo 500 fotos.' };
    const ph = photoIds.map(() => '?').join(',');
    const rows = db.prepare(`SELECT id, project_id FROM photos WHERE id IN (${ph})`).all(...photoIds);
    if (rows.length !== photoIds.length) return { error: 'Uma das fotos não foi encontrada. Atualize a galeria.', status: 404 };
    if (rows.some((r) => Number(r.project_id) !== projectId)) {
      return { error: 'Todas as fotos do relatório precisam ser da mesma obra do relatório.' };
    }
  }
  return { projectId, title, reportDate, periodStart, notes, photoIds };
}

function savePhotoReportItems(reportId, photoIds) {
  const before = photoDaysOfReport(reportId);
  db.prepare('DELETE FROM photo_report_items WHERE report_id = ?').run(reportId);
  const ins = db.prepare('INSERT INTO photo_report_items (report_id, photo_id, position) VALUES (?, ?, ?)');
  photoIds.forEach((pid, idx) => ins.run(reportId, pid, idx));
  syncPhotoDays([...before, ...photoDaysOfReport(reportId)]);
  syncReportRdoSheets(reportId);
}

// Dias (obra, data) das fotos de um relatório: o RDO desses dias muda quando a foto entra ou sai do relatório.
function photoDaysOfReport(reportId) {
  return db
    .prepare('SELECT DISTINCT ph.project_id, ph.taken_at FROM photo_report_items i JOIN photos ph ON ph.id = i.photo_id WHERE i.report_id = ?')
    .all(Number(reportId));
}

function syncPhotoDays(days) {
  const seen = new Set();
  for (const d of days) {
    const key = `${d.project_id}|${d.taken_at}`;
    if (seen.has(key)) continue;
    seen.add(key);
    syncRdoFromPhotos(d.project_id, d.taken_at);
  }
}

// Executa fn dentro de uma transação (node:sqlite não tem transaction()).
function inPhotoReportTx(fn) {
  db.exec('BEGIN');
  try {
    const out = fn();
    db.exec('COMMIT');
    return out;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

app.get('/api/photos/reports', authenticate, (req, res) => {
  const accessible = req.accessibleProjectIds;
  if (!accessible.length) return res.json([]);
  let targetIds = accessible;
  const { projectId, photoId } = req.query;
  if (projectId && projectId !== 'ALL') {
    const pid = Number(projectId);
    if (!canUserAccessProject(req.user, pid)) return res.status(403).json({ error: 'Sem acesso a esta obra.' });
    targetIds = expandProjectTarget(req, pid);
  }
  const ph = targetIds.map(() => '?').join(',');
  const params = [...targetIds];
  let extra = '';
  if (photoId) {
    extra = ' AND r.id IN (SELECT report_id FROM photo_report_items WHERE photo_id = ?)';
    params.push(Number(photoId));
  }
  const rows = db
    .prepare(
      `SELECT r.*, p.name AS project_name, p.code AS project_code, u.name AS author_name,
              rr.folio_number AS rdo_folio, rr.rdo_date AS rdo_date, rr.status AS rdo_status,
              (SELECT COUNT(*) FROM photo_report_items i WHERE i.report_id = r.id) AS photo_count,
              (SELECT COUNT(*) FROM report_rdo_sheets rs WHERE rs.report_id = r.id) AS rdo_sheet_count,
              (SELECT COUNT(*) FROM report_rdo_sheets rs WHERE rs.report_id = r.id AND rs.status = 'final') AS rdo_sheet_final
       FROM photo_reports r
       JOIN projects p ON p.id = r.project_id
       LEFT JOIN users u ON u.id = r.created_by
       LEFT JOIN rdo_records rr ON rr.id = r.rdo_id
       WHERE r.project_id IN (${ph})${extra}
       ORDER BY r.report_date DESC, r.id DESC`
    )
    .all(...params);
  const itemsStmt = db.prepare('SELECT photo_id FROM photo_report_items WHERE report_id = ? ORDER BY position ASC');
  res.json(rows.map((r) => ({ ...r, photo_ids: itemsStmt.all(r.id).map((x) => x.photo_id) })));
});

app.get('/api/photos/reports/:id', authenticate, (req, res) => {
  const report = photoReportRow(req.params.id);
  if (!report) return res.status(404).json({ error: 'Relatório fotográfico não encontrado.' });
  if (!canUserAccessProject(req.user, report.project_id)) return res.status(403).json({ error: 'Sem acesso a esta obra.' });
  const photos = photoReportPhotos(report.id);
  res.json({ ...report, photo_ids: photos.map((p) => p.id), photos });
});

app.post('/api/photos/reports', authenticate, (req, res) => {
  const parsed = parsePhotoReportBody(req);
  if (parsed.error) return res.status(parsed.status || 400).json({ error: parsed.error });
  const id = inPhotoReportTx(() => {
    const info = db
      .prepare('INSERT INTO photo_reports (project_id, title, report_date, period_start, notes, created_by) VALUES (?, ?, ?, ?, ?, ?)')
      .run(parsed.projectId, parsed.title, parsed.reportDate, parsed.periodStart, parsed.notes, req.user.id || null);
    const reportId = Number(info.lastInsertRowid);
    savePhotoReportItems(reportId, parsed.photoIds);
    linkPhotoReportRdo(reportId, req.user);
    return reportId;
  });
  const report = photoReportRow(id);
  res.status(201).json({ ...report, photo_ids: parsed.photoIds });
});

app.put('/api/photos/reports/:id', authenticate, (req, res) => {
  const existing = db.prepare('SELECT * FROM photo_reports WHERE id = ?').get(Number(req.params.id));
  if (!existing) return res.status(404).json({ error: 'Relatório fotográfico não encontrado.' });
  const parsed = parsePhotoReportBody(req, existing);
  if (parsed.error) return res.status(parsed.status || 400).json({ error: parsed.error });
  inPhotoReportTx(() => {
    db.prepare("UPDATE photo_reports SET title = ?, report_date = ?, period_start = ?, notes = ?, updated_at = datetime('now') WHERE id = ?").run(
      parsed.title,
      parsed.reportDate,
      parsed.periodStart,
      parsed.notes,
      existing.id
    );
    if (parsed.photoIds) savePhotoReportItems(existing.id, parsed.photoIds);
    linkPhotoReportRdo(existing.id, req.user, existing);
  });
  const report = photoReportRow(existing.id);
  const photoIds = db.prepare('SELECT photo_id FROM photo_report_items WHERE report_id = ? ORDER BY position ASC').all(existing.id).map((x) => x.photo_id);
  res.json({ ...report, photo_ids: photoIds });
});

app.delete('/api/photos/reports/:id', authenticate, (req, res) => {
  const existing = db.prepare('SELECT * FROM photo_reports WHERE id = ?').get(Number(req.params.id));
  if (!existing) return res.status(404).json({ error: 'Relatório fotográfico não encontrado.' });
  if (!canUserAccessProject(req.user, existing.project_id)) return res.status(403).json({ error: 'Sem permissão.' });
  const finals = db.prepare("SELECT COUNT(*) AS c FROM report_rdo_sheets WHERE report_id = ? AND status = 'final'").get(existing.id).c;
  if (finals) {
    return res.status(409).json({ error: `Este relatório tem ${finals} folha(s) RDO finalizada(s). Reabra as folhas no Módulo 2 antes de excluir o relatório.` });
  }
  inPhotoReportTx(() => {
    const days = photoDaysOfReport(existing.id);
    db.prepare('DELETE FROM photo_report_items WHERE report_id = ?').run(existing.id);
    db.prepare('DELETE FROM photo_reports WHERE id = ?').run(existing.id);
    syncPhotoDays(days);
    unlinkPhotoReportRdo(existing);
  });
  res.json({ success: true });
});

// ----------------------------------------------------------------------------
// VÍNCULO RELATÓRIO FOTOGRÁFICO ↔ RDO (opção A, aprovada em 2026-12-02)
// O relatório se liga à folha diária da data dele (cria rascunho se não existir).
// Os laudos das fotos do relatório vão para essa folha (bloco "Relatórios fotográficos").
// Folha finalizada não muda: a diferença aparece como atualização pendente. Mês fechado: nada muda.
// ----------------------------------------------------------------------------

// Laudos que a folha de (obra, data) deve mostrar (2026-12-21, pedido do cesar: o RDO só usa fotos de relatório criado).
// - Fotos do dia que estão em algum relatório fotográfico criado (e marcadas "Serviço executado"):
//   o laudo (ou o título, sem laudo) vira a linha de serviço da folha do dia da foto (2026-12-22).
// - Relatório ligado a esta data (opção A): fica só a referência "RELATÓRIO FOTOGRÁFICO ... (n fotos)",
//   sem repetir os laudos, que já saíram nas folhas dos dias das fotos.
function reportLaudosFor(projectId, date) {
  const reports = db
    .prepare(
      `SELECT r.id, r.title, (SELECT COUNT(*) FROM photo_report_items i WHERE i.report_id = r.id) AS photo_count
       FROM photo_reports r WHERE r.project_id = ? AND r.report_date = ? ORDER BY r.id ASC`
    )
    .all(Number(projectId), date);
  const fromReports = reports.map((r) => ({ report_id: r.id, title: r.title, photo_count: Number(r.photo_count) || 0, laudos: [] }));
  // Desde 2026-12-22 o laudo da foto é o próprio texto da linha de serviço (photoServiceText):
  // não sai mais repetido nas observações.
  return fromReports;
}

const isDayPhotosEntry = (r) => r && r.kind === 'fotos';

const parseReportLaudos = (raw) => (Array.isArray(raw) ? raw : parseJsonList(raw));
const laudosSignature = (list) => JSON.stringify(parseReportLaudos(list));

// Texto que vai para o papel (observações da folha).
function reportLaudosText(list) {
  return parseReportLaudos(list)
    .map((r) => {
      if (isDayPhotosEntry(r)) {
        return `LAUDOS DAS FOTOS DO DIA: ${(r.laudos || []).map((l) => (l.title ? `${l.title}: ${l.laudo}` : l.laudo)).join('; ')}.`;
      }
      const head = `RELATÓRIO FOTOGRÁFICO "${r.title}" (${r.photo_count} foto${r.photo_count === 1 ? '' : 's'})`;
      if (!r.laudos || !r.laudos.length) return `${head}.`;
      return `${head}: ${r.laudos.map((l) => (l.title ? `${l.title}: ${l.laudo}` : l.laudo)).join('; ')}.`;
    })
    .join(' ');
}

// Cria a folha do dia como rascunho, com os mesmos padrões da geração em lote.
function createDraftRdoForDate(pid, date, user) {
  const settings = db.prepare('SELECT * FROM report_settings WHERE id = 1').get() || {};
  const project = db.prepare('SELECT id, code FROM projects WHERE id = ?').get(pid);
  const services = photoServicesFor(pid, date);
  const dayDefaults = holidayDefaults(date);
  const info = db
    .prepare(
      `INSERT INTO rdo_records (
        project_id, user_id, folio_number, rdo_date, weather_condition, work_code,
        work_force_count, work_force_sufficient, representative_engineer, representative_present,
        contractor_notes, supervisor_notes, fiscal_notes, services_developed, recurring_suggestions, status, updated_at,
        day_status, stoppage_reason, stoppage_detail, photo_services
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, 1, '', ?, '', ?, ?, 'draft', CURRENT_TIMESTAMP, ?, ?, ?, ?)`
    )
    .run(
      pid,
      user?.id || null,
      folioForDate(pid, date),
      date,
      suggestWeatherFromPluviometry(getDayPluviometry(pid, date), 'BOM'),
      project?.code || settings.contract_number || '',
      dayDefaults.day_status === 'PARALISADO' ? 0 : countActiveEmployees(pid, date),
      signatoriesAt(pid, date).REPRESENTATIVE || settings.contractor_representative || '',
      settings.regional_superintendency || 'DER/PR SUPERINTENDÊNCIA REGIONAL NOROESTE',
      JSON.stringify(services),
      JSON.stringify(recurringActivitiesForDate(pid, date)),
      dayDefaults.day_status,
      dayDefaults.stoppage_reason,
      dayDefaults.stoppage_detail,
      JSON.stringify(services)
    );
  renumberRdoMonth(pid, monthOf(date));
  const id = Number(info.lastInsertRowid);
  logRdoHistory(id, user, 'CRIADO', 'Folha criada pelo relatório fotográfico');
  return id;
}

// Folha rascunho: grava os laudos atuais e registra a mudança. Finalizada/mês fechado: não mexe.
function syncRdoReportLaudos(projectId, date) {
  if (!projectId || !date) return;
  const pid = Number(projectId);
  if (getActiveClosure(pid, monthOf(date))) return;
  const rdo = db.prepare("SELECT * FROM rdo_records WHERE project_id = ? AND rdo_date = ? AND status <> 'final'").get(pid, date);
  if (!rdo) return;
  const current = reportLaudosFor(pid, date);
  if (laudosSignature(current) === laudosSignature(rdo.report_laudos)) return;
  const before = new Map(parseReportLaudos(rdo.report_laudos).map((r) => [r.report_id, r]));
  const changes = current
    .filter((r) => JSON.stringify(before.get(r.report_id)) !== JSON.stringify(r))
    .map((r) => ({
      kind: 'laudos',
      text: isDayPhotosEntry(r) ? 'Laudos das fotos do dia atualizados' : `Laudos do relatório fotográfico "${r.title}" atualizados`
    }));
  const nowIds = new Set(current.map((r) => r.report_id));
  for (const [id, r] of before) {
    if (nowIds.has(id)) continue;
    changes.push({
      kind: 'laudos',
      text: isDayPhotosEntry(r) ? 'Laudos das fotos do dia saíram desta folha' : `Relatório fotográfico "${r.title}" saiu desta folha`
    });
  }
  db.prepare('UPDATE rdo_records SET report_laudos = ? WHERE id = ?').run(JSON.stringify(current), rdo.id);
  recordAutoChange(rdo, changes);
}

// Liga o relatório à folha da data dele (criando o rascunho se preciso) e atualiza os laudos.
function linkPhotoReportRdo(reportId, user, previous = null) {
  const report = db.prepare('SELECT * FROM photo_reports WHERE id = ?').get(Number(reportId));
  if (!report) return;
  const pid = Number(report.project_id);
  const date = report.report_date;
  let rdo = db.prepare('SELECT id FROM rdo_records WHERE project_id = ? AND rdo_date = ?').get(pid, date);
  if (!rdo && !getActiveClosure(pid, monthOf(date))) rdo = { id: createDraftRdoForDate(pid, date, user) };
  db.prepare('UPDATE photo_reports SET rdo_id = ? WHERE id = ?').run(rdo ? rdo.id : null, report.id);
  syncRdoReportLaudos(pid, date);
  if (previous && previous.report_date !== date) syncRdoReportLaudos(previous.project_id, previous.report_date);
}

// Folha nova numa data que já tem relatórios fotográficos: liga os relatórios e já nasce com os laudos.
function attachReportsToNewRdo(pid, date) {
  const row = db.prepare('SELECT id FROM rdo_records WHERE project_id = ? AND rdo_date = ?').get(Number(pid), date);
  if (!row) return;
  db.prepare('UPDATE photo_reports SET rdo_id = ? WHERE project_id = ? AND report_date = ?').run(row.id, Number(pid), date);
  db.prepare('UPDATE rdo_records SET report_laudos = ? WHERE id = ?').run(JSON.stringify(reportLaudosFor(pid, date)), row.id);
}

function unlinkPhotoReportRdo(report) {
  if (report) syncRdoReportLaudos(report.project_id, report.report_date);
}

// Foto mudou (laudo, título) ou saiu: atualiza as folhas dos relatórios em que ela está.
function syncReportsOfPhoto(photoId, extraDates = []) {
  const rows = db
    .prepare('SELECT DISTINCT r.project_id, r.report_date FROM photo_reports r JOIN photo_report_items i ON i.report_id = r.id WHERE i.photo_id = ?')
    .all(Number(photoId));
  const seen = new Set();
  [...rows, ...extraDates].forEach((r) => {
    const key = `${r.project_id}|${r.report_date}`;
    if (seen.has(key)) return;
    seen.add(key);
    syncRdoReportLaudos(r.project_id, r.report_date);
  });
}

const PHOTO_SELECT = `
  SELECT ph.*, p.name as project_name, p.code as project_code, u.name as author_name
  FROM photos ph
  JOIN projects p ON p.id = ph.project_id
  LEFT JOIN users u ON u.id = ph.user_id
  WHERE ph.id = ?`;

// Uma foto da galeria, com as ocorrências em que é usada (editor "Editar foto" aberto pela ocorrência).
app.get('/api/photos/:id', authenticate, (req, res) => {
  const row = db.prepare(PHOTO_SELECT).get(Number(req.params.id));
  if (!row) return res.status(404).json({ error: 'Registro fotográfico não encontrado.' });
  if (!canUserAccessProject(req.user, row.project_id)) return res.status(403).json({ error: 'Sem acesso a esta obra.' });
  const canSeeOcc = perms.can(req.role, 'OCCURRENCES', 'view');
  if (!canSeeOcc && (row.origin || 'GALERIA') !== 'GALERIA') return res.status(403).json({ error: 'Sem acesso a esta foto.' });
  const photo = resolvePhotoWeather(withFileSize(row));
  res.json(canSeeOcc ? attachLinkedOccurrences([photo])[0] : photo);
});

// Liga ou desliga várias fotos no relatório fotográfico do mês (★).
app.post('/api/photos/report-flags', authenticate, (req, res) => {
  const ids = [...new Set((req.body?.photo_ids || []).map(Number).filter((n) => Number.isInteger(n) && n > 0))];
  if (!ids.length) return res.status(400).json({ error: 'Escolha ao menos uma foto.' });
  if (ids.length > 2000) return res.status(400).json({ error: 'Escolha no máximo 2000 fotos por vez.' });
  const inReport = req.body?.in_report ? 1 : 0;
  const ph = ids.map(() => '?').join(',');
  const rows = db.prepare(`SELECT id, project_id FROM photos WHERE id IN (${ph})`).all(...ids);
  if (rows.length !== ids.length) return res.status(404).json({ error: 'Uma das fotos não foi encontrada. Atualize a galeria.' });
  if (rows.some((r) => !canUserAccessProject(req.user, r.project_id))) {
    return res.status(403).json({ error: 'Sem permissão em uma das obras dessas fotos.' });
  }
  db.prepare(`UPDATE photos SET in_report = ? WHERE id IN (${ph})`).run(inReport, ...ids);
  res.json({ updated: ids.length, in_report: inReport });
});

// Ocorrências em que cada foto do Registro Fotográfico foi usada (selo "Ocorrência #N" na galeria).
function attachLinkedOccurrences(rows) {
  if (!rows.length) return rows;
  const links = db
    .prepare(
      `SELECT op.source_photo_id AS photo_id, o.id, o.title, o.status, MIN(op.phase) AS phase
       FROM occurrence_photos op JOIN occurrences o ON o.id = op.occurrence_id
       WHERE op.source_photo_id IS NOT NULL GROUP BY op.source_photo_id, o.id ORDER BY o.id ASC`
    )
    .all();
  const map = new Map();
  links.forEach((l) => {
    if (!map.has(l.photo_id)) map.set(l.photo_id, []);
    map.get(l.photo_id).push({ id: l.id, title: l.title, status: l.status, phase: l.phase || 'REGISTRO' });
  });
  return rows.map((r) => ({ ...r, occurrences: map.get(r.id) || [] }));
}

app.post('/api/photos', authenticate, upload.single('image'), (req, res) => {
  const {
    project_id,
    title,
    description,
    stage,
    location_area,
    taken_at,
    weather_condition,
    image_base64
  } = req.body;

  if (!project_id || !title || !stage) {
    return res.status(400).json({ error: 'Obra, título e etapa construtiva são obrigatórios.' });
  }

  const pid = Number(project_id);
  if (!canUserAccessProject(req.user, pid)) {
    return res.status(403).json({ error: 'Sem permissão para registrar fotos nesta obra.' });
  }
  if (isGroupProject(pid)) return res.status(400).json({ error: GROUP_TARGET_ERROR });

  let imageUrl = '';
  if (req.file) {
    imageUrl = `/uploads/${req.file.filename}`;
  } else if (image_base64 && image_base64.startsWith('data:image/')) {
    const matches = image_base64.match(/^data:image\/([a-zA-Z0-9+]+);base64,(.+)$/);
    if (matches) {
      let ext = matches[1].toLowerCase();
      if (ext === 'jpeg') ext = 'jpg';
      if (ext === 'svg+xml') ext = 'svg';
      const filename = `foto-${Date.now()}-${crypto.randomBytes(4).toString('hex')}.${ext}`;
      const filePath = path.join(uploadsDir, filename);
      fs.writeFileSync(filePath, Buffer.from(matches[2], 'base64'));
      imageUrl = `/uploads/${filename}`;
    }
  }

  if (!imageUrl) {
    return res.status(400).json({ error: 'Selecione uma imagem (upload de arquivo ou captura).' });
  }

  // Coordenadas: as que o navegador leu da foto original (ou marcadas), senão o EXIF do arquivo salvo.
  const gps = parseGpsBody(req.body) || gpsFromStoredFile(imageUrl);

  const info = db
    .prepare(`
      INSERT INTO photos (project_id, user_id, title, description, stage, location_area, taken_at, image_url, weather_condition,
        latitude, longitude, gps_source, gps_checked)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
    `)
    .run(
      pid,
      req.user.id,
      title.trim(),
      description || '',
      stage,
      location_area || '',
      taken_at || new Date().toISOString().slice(0, 10),
      imageUrl,
      weather_condition || 'SOL',
      gps ? gps.latitude : null,
      gps ? gps.longitude : null,
      gps ? gps.gps_source : ''
    );

  const created = db
    .prepare(`
      SELECT ph.*, p.name as project_name, p.code as project_code, u.name as author_name
      FROM photos ph
      JOIN projects p ON p.id = ph.project_id
      LEFT JOIN users u ON u.id = ph.user_id
      WHERE ph.id = ?
    `)
    .get(Number(info.lastInsertRowid));

  if (created) syncRdoFromPhotos(created.project_id, created.taken_at);
  res.status(201).json(resolvePhotoWeather(withFileSize(created)));
});

app.put('/api/photos/:id', authenticate, upload.single('image'), (req, res) => {
  const photoId = Number(req.params.id);
  const existing = db.prepare('SELECT * FROM photos WHERE id = ?').get(photoId);
  if (!existing) {
    return res.status(404).json({ error: 'Registro fotográfico não encontrado.' });
  }

  if (!canUserAccessProject(req.user, existing.project_id)) {
    return res.status(403).json({ error: 'Sem permissão para editar este registro.' });
  }
  if (req.body?.project_id && isGroupProject(req.body.project_id)) return res.status(400).json({ error: GROUP_TARGET_ERROR });

  const {
    project_id,
    title,
    description,
    stage,
    location_area,
    taken_at,
    weather_condition,
    image_base64
  } = req.body;
  // Finalidades: só mudam quando enviadas ("1"/"0", true/false).
  const flag = (v, current) => (v === undefined ? Number(current ?? 1) : v === true || v === 1 || v === '1' || v === 'true' ? 1 : 0);
  const inReport = flag(req.body.in_report, existing.in_report);
  const isService = flag(req.body.is_service, existing.is_service);

  const targetProjectId = project_id ? Number(project_id) : existing.project_id;
  const linkedOcc = db.prepare('SELECT DISTINCT occurrence_id FROM occurrence_photos WHERE source_photo_id = ?').all(photoId);
  if (linkedOcc.length && targetProjectId !== Number(existing.project_id)) {
    return res.status(409).json({ error: 'Esta foto é evidência de ocorrência e não pode mudar de obra.' });
  }
  if (!canUserAccessProject(req.user, targetProjectId)) {
    return res.status(403).json({ error: 'Sem permissão para transferir foto para esta obra.' });
  }

  let imageUrl = existing.image_url;
  if (req.file) {
    imageUrl = `/uploads/${req.file.filename}`;
  } else if (image_base64 && image_base64.startsWith('data:image/')) {
    const matches = image_base64.match(/^data:image\/([a-zA-Z0-9+]+);base64,(.+)$/);
    if (matches) {
      let ext = matches[1].toLowerCase();
      if (ext === 'jpeg') ext = 'jpg';
      if (ext === 'svg+xml') ext = 'svg';
      const filename = `foto-${Date.now()}-${crypto.randomBytes(4).toString('hex')}.${ext}`;
      const filePath = path.join(uploadsDir, filename);
      fs.writeFileSync(filePath, Buffer.from(matches[2], 'base64'));
      imageUrl = `/uploads/${filename}`;
    }
  }

  // Localização: enviada = grava (vazia = remove); não enviada = mantém, ou lê o EXIF da foto nova.
  let gps = parseGpsBody(req.body);
  if (gps === undefined) {
    const kept = existing.latitude !== null && existing.latitude !== undefined
      ? { latitude: existing.latitude, longitude: existing.longitude, gps_source: existing.gps_source || '' }
      : null;
    gps = imageUrl !== existing.image_url ? gpsFromStoredFile(imageUrl) || kept : kept;
  }

  db.prepare(`
    UPDATE photos
    SET project_id = ?, title = ?, description = ?, stage = ?,
        location_area = ?, taken_at = ?, image_url = ?, weather_condition = ?,
        latitude = ?, longitude = ?, gps_source = ?, gps_checked = 1, in_report = ?, is_service = ?
    WHERE id = ?
  `).run(
    targetProjectId,
    title ? title.trim() : existing.title,
    description !== undefined ? description : existing.description,
    stage || existing.stage,
    location_area !== undefined ? location_area : existing.location_area,
    taken_at || existing.taken_at,
    imageUrl,
    weather_condition || existing.weather_condition,
    gps ? gps.latitude : null,
    gps ? gps.longitude : null,
    gps ? gps.gps_source : '',
    inReport,
    isService,
    photoId
  );

  // Evidência de ocorrência: mudança de localização fica no histórico de cada ocorrência.
  const sameCoord = (a, b) => (a === null || a === undefined ? null : Number(a)) === (b === null || b === undefined ? null : Number(b));
  const newLat = gps ? gps.latitude : null;
  const newLng = gps ? gps.longitude : null;
  if (linkedOcc.length && (!sameCoord(existing.latitude, newLat) || !sameCoord(existing.longitude, newLng))) {
    const what = newLat === null ? 'removeu a localização' : existing.latitude === null || existing.latitude === undefined ? 'marcou a localização' : 'ajustou a localização';
    const label = (title ? title.trim() : existing.title) || 'sem título';
    linkedOcc.forEach(({ occurrence_id: oid }) => {
      const occ = db.prepare('SELECT status FROM occurrences WHERE id = ?').get(oid);
      if (occ) logOccurrenceHistory(oid, req.user, occ.status, occ.status, `${req.user.name} ${what} da foto "${label}" no Registro Fotográfico`);
    });
  }

  const updated = db
    .prepare(`
      SELECT ph.*, p.name as project_name, p.code as project_code, u.name as author_name
      FROM photos ph
      JOIN projects p ON p.id = ph.project_id
      LEFT JOIN users u ON u.id = ph.user_id
      WHERE ph.id = ?
    `)
    .get(photoId);

  if (imageUrl !== existing.image_url) removeUnusedPhotoFile(existing.image_url);

  syncRdoFromPhotos(existing.project_id, existing.taken_at);
  if (updated && (updated.taken_at !== existing.taken_at || Number(updated.project_id) !== Number(existing.project_id))) {
    syncRdoFromPhotos(updated.project_id, updated.taken_at);
  }
  // Laudo/título da foto vai para as folhas dos relatórios fotográficos em que ela está.
  syncReportsOfPhoto(existing.id);
  syncReportSheetsOfPhoto(existing.id);
  res.json(resolvePhotoWeather(withFileSize(updated)));
});

app.delete('/api/photos/:id', authenticate, (req, res) => {
  const photoId = Number(req.params.id);
  const existing = db.prepare('SELECT * FROM photos WHERE id = ?').get(photoId);
  if (!existing) return res.status(404).json({ error: 'Registro fotográfico não encontrado.' });

  if (!canUserAccessProject(req.user, existing.project_id)) {
    return res.status(403).json({ error: 'Sem permissão.' });
  }

  // Evidência de ocorrência não sai da galeria: primeiro é preciso tirá-la da ocorrência.
  const usedIn = db
    .prepare(
      `SELECT DISTINCT o.id, o.title FROM occurrence_photos op JOIN occurrences o ON o.id = op.occurrence_id
       WHERE op.source_photo_id = ? ORDER BY o.id ASC`
    )
    .all(photoId);
  if (usedIn.length) {
    const names = usedIn.map((o) => `#${o.id}`).join(', ');
    return res.status(409).json({
      error: `Esta foto é evidência da ocorrência ${names}. Tire a foto da ocorrência antes de excluir, ou só tire a ★ para ela sair do relatório.`,
      occurrences: usedIn
    });
  }

  const reportDays = db
    .prepare('SELECT DISTINCT r.project_id, r.report_date FROM photo_reports r JOIN photo_report_items i ON i.report_id = r.id WHERE i.photo_id = ?')
    .all(photoId);
  const photoReportIds = db.prepare('SELECT DISTINCT report_id FROM photo_report_items WHERE photo_id = ?').all(photoId).map((r) => r.report_id);
  db.prepare('DELETE FROM photos WHERE id = ?').run(photoId);
  photoReportIds.forEach((rid) => syncReportRdoSheets(rid));
  removeUnusedPhotoFile(existing.image_url);
  syncRdoFromPhotos(existing.project_id, existing.taken_at);
  syncReportsOfPhoto(photoId, reportDays);
  res.json({ success: true });
});

// ============================================================================
// 6. REGISTRO DE OCORRÊNCIAS E GERENCIAMENTO DE CAMPOS (MÓDULO 2)
// ============================================================================

app.get('/api/occurrence-params', authenticate, (req, res) => {
  const { group } = req.query;
  let rows;
  if (group) {
    rows = db
      .prepare('SELECT * FROM occurrence_params WHERE group_key = ? ORDER BY sort_order ASC, id ASC')
      .all(group.toUpperCase());
  } else {
    rows = db
      .prepare('SELECT * FROM occurrence_params ORDER BY group_key ASC, sort_order ASC, id ASC')
      .all();
  }
  res.json(rows);
});

app.post('/api/occurrence-params', authenticate, (req, res) => {
  const { group_key, code, label, color, is_resolved, is_critical, sort_order } = req.body;
  if (!group_key || !label || !label.trim()) {
    return res.status(400).json({ error: 'Grupo e nome da opção são obrigatórios.' });
  }

  const validGroups = ['TYPE', 'SEVERITY', 'STATUS', 'SECTOR', 'PHOTO_STAGE'];
  const normalizedGroup = String(group_key).toUpperCase();
  if (!validGroups.includes(normalizedGroup)) {
    return res.status(400).json({ error: 'Grupo inválido.' });
  }

  const normalizedCode = (
    code && code.trim()
      ? code.trim()
      : label
          .trim()
          .normalize('NFD')
          .replace(/[\u0300-\u036f]/g, '')
          .replace(/[^a-zA-Z0-9]+/g, '_')
          .replace(/^_+|_+$/g, '')
  ).toUpperCase();

  // Para SECTOR, usamos o próprio label como valor caso o usuário prefira leitura direta, ou code padronizado
  const finalCode = normalizedGroup === 'SECTOR' ? label.trim() : normalizedCode;

  const info = db
    .prepare(`
      INSERT INTO occurrence_params (group_key, code, label, color, is_resolved, is_critical, sort_order)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `)
    .run(
      normalizedGroup,
      finalCode,
      label.trim(),
      color || 'slate',
      is_resolved ? 1 : 0,
      is_critical ? 1 : 0,
      Number(sort_order) || 10
    );

  const created = db
    .prepare('SELECT * FROM occurrence_params WHERE id = ?')
    .get(Number(info.lastInsertRowid));
  res.status(201).json(created);
});

app.put('/api/occurrence-params/:id', authenticate, (req, res) => {
  const paramId = Number(req.params.id);
  const existing = db.prepare('SELECT * FROM occurrence_params WHERE id = ?').get(paramId);
  if (!existing) {
    return res.status(404).json({ error: 'Item de configuração não encontrado.' });
  }

  const { label, color, is_resolved, is_critical, sort_order } = req.body;
  if (!label || !label.trim()) {
    return res.status(400).json({ error: 'O nome da opção não pode ficar vazio.' });
  }

  const updatedCode = existing.group_key === 'SECTOR' ? label.trim() : existing.code;

  db.prepare(`
    UPDATE occurrence_params
    SET code = ?, label = ?, color = ?, is_resolved = ?, is_critical = ?, sort_order = ?
    WHERE id = ?
  `).run(
    updatedCode,
    label.trim(),
    color || existing.color,
    is_resolved !== undefined ? (is_resolved ? 1 : 0) : existing.is_resolved,
    is_critical !== undefined ? (is_critical ? 1 : 0) : existing.is_critical,
    sort_order !== undefined ? Number(sort_order) : existing.sort_order,
    paramId
  );

  // Se for um setor cujo nome mudou, atualiza também nas ocorrências existentes para manter consistência
  if (existing.group_key === 'SECTOR' && existing.label !== label.trim()) {
    db.prepare('UPDATE occurrences SET location_area = ? WHERE location_area = ?').run(
      label.trim(),
      existing.label
    );
  }

  const updated = db.prepare('SELECT * FROM occurrence_params WHERE id = ?').get(paramId);
  res.json(updated);
});

app.delete('/api/occurrence-params/:id', authenticate, (req, res) => {
  const paramId = Number(req.params.id);
  const existing = db.prepare('SELECT * FROM occurrence_params WHERE id = ?').get(paramId);
  if (!existing) {
    return res.status(404).json({ error: 'Item não encontrado.' });
  }

  db.prepare('DELETE FROM occurrence_params WHERE id = ?').run(paramId);
  res.json({ success: true });
});

// Restaurar opções padrão dos campos de ocorrência
app.post('/api/occurrence-params/reset', authenticate, (_req, res) => {
  db.exec('DELETE FROM occurrence_params;');
  seedOccurrenceParamsIfEmpty();
  seedPhotoStagesIfEmpty();
  res.json(db.prepare('SELECT * FROM occurrence_params ORDER BY group_key ASC, sort_order ASC, id ASC').all());
});

// ---------------------------------------------------------------------------
// MÓDULO 3 — OCORRÊNCIAS (com anexos fotográficos, histórico e datas de atendimento)
// ---------------------------------------------------------------------------
const getResolvedStatusCodes = () => {
  const codes = db
    .prepare("SELECT code FROM occurrence_params WHERE group_key = 'STATUS' AND is_resolved = 1")
    .all()
    .map((r) => r.code);
  if (codes.length === 0) codes.push('RESOLVIDA');
  return codes;
};

const todayISO = () => new Date().toISOString().slice(0, 10);

const OCC_SELECT = `
  SELECT oc.*, p.name as project_name, p.code as project_code, u.name as author_name,
         a.name as assignee_name,
         (SELECT COUNT(*) FROM occurrence_steps st WHERE st.occurrence_id = oc.id) as steps_count,
         cs.id as current_step_id, cs.priority as step_priority, cs.due_date as step_due_date,
         cs.received_at as step_received_at,
         ls.responded_at as last_response_at, ls.to_user_name as last_responder_name
  FROM occurrences oc
  JOIN projects p ON p.id = oc.project_id
  LEFT JOIN users u ON u.id = oc.user_id
  LEFT JOIN users a ON a.id = oc.assigned_to
  LEFT JOIN occurrence_steps cs ON cs.id = (
    SELECT id FROM occurrence_steps WHERE occurrence_id = oc.id AND outcome = '' ORDER BY seq DESC LIMIT 1)
  LEFT JOIN occurrence_steps ls ON ls.id = (
    SELECT id FROM occurrence_steps WHERE occurrence_id = oc.id AND outcome <> '' ORDER BY seq DESC LIMIT 1)
`;

const attachOccurrencePhotos = (rows) => {
  if (!rows.length) return rows;
  const ids = rows.map((r) => r.id);
  const ph = ids.map(() => '?').join(',');
  const photos = db
    .prepare(
      `SELECT op.*, sp.title AS source_title, sp.taken_at AS source_taken_at, sp.location_area AS source_location,
              su.name AS source_author_name,
              sp.latitude AS source_latitude, sp.longitude AS source_longitude, sp.gps_source AS source_gps_source,
              sp.in_report AS source_in_report, sp.is_service AS source_is_service, sp.origin AS source_origin
       FROM occurrence_photos op
       LEFT JOIN photos sp ON sp.id = op.source_photo_id
       LEFT JOIN users su ON su.id = sp.user_id
       WHERE op.occurrence_id IN (${ph}) ORDER BY op.id ASC`
    )
    .all(...ids);
  const map = new Map();
  photos.forEach((p) => {
    // Foto do Registro Fotográfico: a localização é a da foto de origem (ajustes lá valem aqui, inclusive remover).
    if (p.source_photo_id && p.source_origin !== null && p.source_origin !== undefined) {
      const has = p.source_latitude !== null && p.source_latitude !== undefined;
      p.latitude = has ? p.source_latitude : null;
      p.longitude = has ? p.source_longitude : null;
      p.gps_source = has ? p.source_gps_source || 'EXIF' : '';
    }
    delete p.source_latitude;
    delete p.source_longitude;
    delete p.source_gps_source;
    if (!map.has(p.occurrence_id)) map.set(p.occurrence_id, []);
    map.get(p.occurrence_id).push(p);
  });
  return rows.map((r) => ({ ...r, photos: map.get(r.id) || [] }));
};

const getOccurrenceFull = (occId) => {
  const row = db.prepare(`${OCC_SELECT} WHERE oc.id = ?`).get(occId);
  if (!row) return null;
  return attachOccurrencePhotos([row])[0];
};

// Imagens recebidas em base64: somente JPG/PNG/WEBP/GIF (sem SVG), conferindo a assinatura do arquivo.
const MAX_BASE64_IMAGE_BYTES = 10 * 1024 * 1024;
const IMAGE_SIGNATURES = {
  jpg: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  png: (b) => b.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
  gif: (b) => b.slice(0, 4).toString('ascii') === 'GIF8',
  webp: (b) => b.slice(0, 4).toString('ascii') === 'RIFF' && b.slice(8, 12).toString('ascii') === 'WEBP'
};
const saveBase64Image = (dataUrl, prefix = 'occ') => {
  if (!dataUrl || typeof dataUrl !== 'string') return null;
  const matches = dataUrl.match(/^data:image\/([a-zA-Z0-9+.-]+);base64,(.+)$/);
  if (!matches) return null;
  let ext = matches[1].toLowerCase();
  if (ext === 'jpeg') ext = 'jpg';
  if (!IMAGE_SIGNATURES[ext]) return null;
  const buffer = Buffer.from(matches[2], 'base64');
  if (!buffer.length || buffer.length > MAX_BASE64_IMAGE_BYTES || !IMAGE_SIGNATURES[ext](buffer)) return null;
  const filename = `${prefix}-${Date.now()}-${crypto.randomBytes(4).toString('hex')}.${ext}`;
  fs.writeFileSync(path.join(uploadsDir, filename), buffer);
  return `/uploads/${filename}`;
};

// Somente quem abriu a ocorrência ou um administrador pode alterá-la (editar, mudar status, fotos, excluir).
const canManageOccurrence = (req, occ) => perms.isAdminRole(req.role) || Number(occ.user_id) === Number(req.user.id);
const OCC_OWNER_ONLY = 'Somente quem abriu a ocorrência ou um administrador pode alterá-la.';

const logOccurrenceHistory = (occId, user, fromStatus, toStatus, note) => {
  db.prepare(
    `INSERT INTO occurrence_history (occurrence_id, user_id, user_name, from_status, to_status, note)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).run(occId, user?.id || null, user?.name || '', fromStatus || '', toStatus || '', note || '');
};

app.get('/api/occurrences', authenticate, (req, res) => {
  const { projectId, status, severity } = req.query;
  const accessible = req.accessibleProjectIds;
  if (accessible.length === 0) return res.json([]);

  let targetIds = accessible;
  if (projectId && projectId !== 'ALL') {
    const pid = Number(projectId);
    if (!canUserAccessProject(req.user, pid)) {
      return res.status(403).json({ error: 'Sem acesso a esta obra.' });
    }
    targetIds = expandProjectTarget(req, pid);
  }

  const placeholders = targetIds.map(() => '?').join(',');
  let query = `${OCC_SELECT} WHERE oc.project_id IN (${placeholders})`;
  const params = [...targetIds];

  if (status && status !== 'ALL') {
    query += ' AND oc.status = ?';
    params.push(status);
  }
  if (severity && severity !== 'ALL') {
    query += ' AND oc.severity = ?';
    params.push(severity);
  }

  query += ' ORDER BY oc.occurrence_date DESC, oc.id DESC';
  const rows = db.prepare(query).all(...params);
  res.json(attachOccurrencePhotos(rows));
});

app.get('/api/occurrences/:id/history', authenticate, (req, res) => {
  const occId = Number(req.params.id);
  const existing = db.prepare('SELECT * FROM occurrences WHERE id = ?').get(occId);
  if (!existing) return res.status(404).json({ error: 'Ocorrência não encontrada.' });
  if (!canUserAccessProject(req.user, existing.project_id)) {
    return res.status(403).json({ error: 'Sem permissão.' });
  }
  const rows = db
    .prepare('SELECT * FROM occurrence_history WHERE occurrence_id = ? ORDER BY changed_at ASC, id ASC')
    .all(occId);
  res.json(rows);
});

app.post('/api/occurrences', authenticate, (req, res) => {
  const {
    project_id,
    title,
    type,
    severity,
    status,
    occurrence_date,
    location_area,
    description,
    action_taken,
    responsible,
    due_date,
    resolved_at,
    photos,
    library_photos
  } = req.body;

  if (!project_id || !title || !type || !severity || !description) {
    return res.status(400).json({ error: 'Obra, título, tipo, severidade e descrição são obrigatórios.' });
  }

  const pid = Number(project_id);
  if (!canUserAccessProject(req.user, pid)) {
    return res.status(403).json({ error: 'Sem permissão para registrar ocorrências nesta obra.' });
  }

  // Fotos do Registro Fotográfico: conferidas antes de criar, para não sobrar ocorrência pela metade.
  const library = Array.isArray(library_photos) ? library_photos.slice(0, 20) : [];
  let libraryRows = [];
  if (library.length) {
    const check = loadLibraryPhotos(library.map((l) => l?.photo_id), pid);
    if (check.error) return res.status(400).json({ error: check.error });
    libraryRows = check.rows;
  }

  const finalStatus = status || 'ABERTA';
  const occDate = occurrence_date || todayISO();
  const isResolved = getResolvedStatusCodes().includes(finalStatus);
  const finalResolvedAt = isResolved ? resolved_at || todayISO() : '';

  const info = db
    .prepare(`
      INSERT INTO occurrences (project_id, user_id, title, type, severity, status, occurrence_date, location_area,
                               description, action_taken, responsible, due_date, resolved_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `)
    .run(
      pid,
      req.user.id,
      title.trim(),
      type,
      severity,
      finalStatus,
      occDate,
      location_area || '',
      description.trim(),
      action_taken || '',
      responsible || req.user.name,
      due_date || '',
      finalResolvedAt,
      new Date().toISOString()
    );

  const occId = Number(info.lastInsertRowid);
  logOccurrenceHistory(
    occId,
    req.user,
    '',
    finalStatus,
    libraryRows.length ? 'Ocorrência registrada a partir do Registro Fotográfico' : 'Ocorrência registrada'
  );
  if (libraryRows.length) {
    const opts = new Map(library.map((l) => [Number(l?.photo_id), l]));
    insertLibraryPhotos(occId, req.user, libraryRows, (row) => ({
      caption: opts.get(row.id)?.caption,
      phase: opts.get(row.id)?.phase
    }));
  }

  if (Array.isArray(photos)) {
    const occ = db.prepare('SELECT * FROM occurrences WHERE id = ?').get(occId);
    photos.slice(0, 20).forEach((ph) => saveOccurrenceUpload(occ, req.user, ph, { phase: ph?.phase }));
  }

  res.status(201).json(getOccurrenceFull(occId));
});

app.put('/api/occurrences/:id', authenticate, (req, res) => {
  const occId = Number(req.params.id);
  const existing = db.prepare('SELECT * FROM occurrences WHERE id = ?').get(occId);
  if (!existing) return res.status(404).json({ error: 'Ocorrência não encontrada.' });

  if (!canUserAccessProject(req.user, existing.project_id)) {
    return res.status(403).json({ error: 'Sem permissão.' });
  }
  if (!canManageOccurrence(req, existing)) return res.status(403).json({ error: OCC_OWNER_ONLY });

  const {
    title,
    type,
    severity,
    status,
    occurrence_date,
    location_area,
    description,
    action_taken,
    responsible,
    due_date,
    resolved_at,
    status_note,
    photos
  } = req.body;

  const newStatus = status || existing.status;
  if (newStatus !== existing.status && !can(req, 'OCCURRENCES', 'change_status')) {
    return res.status(403).json({ error: 'Seu perfil não permite alterar o status de ocorrências.' });
  }
  const resolvedCodes = getResolvedStatusCodes();
  // Com responsável definido, o status segue o fluxo de atendimento; o dono só pode encerrar direto.
  if (existing.assigned_to && newStatus !== existing.status && !resolvedCodes.includes(newStatus)) {
    return res
      .status(409)
      .json({ error: 'Esta ocorrência está em atendimento. Use as ações do atendimento para mudar o status.' });
  }
  const wasResolved = resolvedCodes.includes(existing.status);
  const nowResolved = resolvedCodes.includes(newStatus);

  let finalResolvedAt = existing.resolved_at || '';
  if (nowResolved) {
    if (resolved_at) finalResolvedAt = resolved_at;
    else if (!wasResolved || !finalResolvedAt) finalResolvedAt = todayISO();
  } else {
    finalResolvedAt = '';
  }

  db.prepare(`
    UPDATE occurrences
    SET title = ?, type = ?, severity = ?, status = ?, occurrence_date = ?,
        location_area = ?, description = ?, action_taken = ?, responsible = ?,
        due_date = ?, resolved_at = ?, updated_at = ?
    WHERE id = ?
  `).run(
    title || existing.title,
    type || existing.type,
    severity || existing.severity,
    newStatus,
    occurrence_date || existing.occurrence_date,
    location_area !== undefined ? location_area : existing.location_area,
    description || existing.description,
    action_taken !== undefined ? action_taken : existing.action_taken,
    responsible !== undefined ? responsible : existing.responsible,
    due_date !== undefined ? due_date || '' : existing.due_date || '',
    finalResolvedAt,
    new Date().toISOString(),
    occId
  );

  // Fotos novas anexadas no formulário de edição (galeria ou câmera).
  if (Array.isArray(photos) && photos.length > 0) {
    const occ = db.prepare('SELECT * FROM occurrences WHERE id = ?').get(occId);
    photos.slice(0, 20).forEach((ph) => saveOccurrenceUpload(occ, req.user, ph, { phase: ph?.phase }));
  }

  if (newStatus !== existing.status) {
    logOccurrenceHistory(occId, req.user, existing.status, newStatus, status_note || '');
  }
  // Encerrada pelo dono com alguém ainda atendendo: fecha a etapa aberta e avisa o responsável.
  if (existing.assigned_to && nowResolved) {
    closeOpenStep(occId, 'CANCELLED', 'Encerrada pelo dono sem atendimento');
    db.prepare('UPDATE occurrences SET assigned_to = NULL WHERE id = ?').run(occId);
    notifyUsers(req, [existing.assigned_to], existing, 'CLOSED',
      `${req.user.name} encerrou a ocorrência "${existing.title}" que estava com você.`);
  }

  res.json(getOccurrenceFull(occId));
});

// Mover a ocorrência para outra sub-obra da mesma obra principal (lançada na sub-obra errada).
// Vai junto: histórico, atendimento, alertas e as fotos enviadas pela própria ocorrência.
// Fotos que vieram do Registro Fotográfico continuam na galeria da obra onde foram tiradas.
app.post('/api/occurrences/:id/move', authenticate, (req, res) => {
  const occId = Number(req.params.id);
  const occ = db.prepare('SELECT * FROM occurrences WHERE id = ?').get(occId);
  if (!occ) return res.status(404).json({ error: 'Ocorrência não encontrada.' });
  if (!canUserAccessProject(req.user, occ.project_id)) return res.status(403).json({ error: 'Sem permissão.' });
  if (!canManageOccurrence(req, occ)) return res.status(403).json({ error: OCC_OWNER_ONLY });

  const toPid = Number(req.body?.to_project_id);
  const from = db.prepare('SELECT id, code, name, parent_id FROM projects WHERE id = ?').get(Number(occ.project_id));
  const to = toPid ? db.prepare('SELECT id, code, name, parent_id, COALESCE(is_group, 0) AS is_group FROM projects WHERE id = ?').get(toPid) : null;
  if (!to) return res.status(400).json({ error: 'Escolha a sub-obra de destino.' });
  if (to.id === from.id) return res.status(400).json({ error: 'A ocorrência já está nesta sub-obra.' });
  if (to.is_group || !from.parent_id || Number(to.parent_id) !== Number(from.parent_id)) {
    return res.status(400).json({ error: 'A ocorrência só pode ser movida para outra sub-obra da mesma obra principal.' });
  }
  if (!canUserAccessProject(req.user, to.id)) return res.status(403).json({ error: 'Sem acesso à sub-obra de destino.' });
  if (occ.assigned_to) {
    const assignee = db.prepare('SELECT * FROM users WHERE id = ?').get(Number(occ.assigned_to));
    if (assignee && !canUserAccessProject(assignee, to.id)) {
      return res.status(409).json({
        error: `${assignee.name} está atendendo esta ocorrência e não tem acesso a ${to.code}. Dê acesso a ele(a) na sub-obra ou na principal antes de mover.`
      });
    }
  }

  // Fotos enviadas pela ocorrência (não pela galeria) e que não são evidência em outra obra
  const ownPhotos = db
    .prepare(
      `SELECT DISTINCT ph.* FROM occurrence_photos op JOIN photos ph ON ph.id = op.source_photo_id
       WHERE op.occurrence_id = ? AND ph.project_id = ? AND COALESCE(ph.origin, 'GALERIA') <> 'GALERIA'`
    )
    .all(occId, from.id)
    .filter(
      (ph) =>
        !db
          .prepare(
            `SELECT 1 FROM occurrence_photos op JOIN occurrences o ON o.id = op.occurrence_id
             WHERE op.source_photo_id = ? AND o.id <> ? LIMIT 1`
          )
          .get(ph.id, occId)
    );

  db.exec('BEGIN');
  try {
    db.prepare('UPDATE occurrences SET project_id = ?, updated_at = ? WHERE id = ?').run(to.id, new Date().toISOString(), occId);
    db.prepare('UPDATE notifications SET project_id = ? WHERE occurrence_id = ?').run(to.id, occId);
    // Livro da sub-obra de origem não guarda ocorrência de outra sub-obra (o da principal continua valendo)
    db.prepare('DELETE FROM occurrence_book_items WHERE occurrence_id = ? AND book_id IN (SELECT id FROM occurrence_books WHERE project_id = ?)').run(occId, from.id);
    for (const ph of ownPhotos) db.prepare('UPDATE photos SET project_id = ? WHERE id = ?').run(to.id, ph.id);
    logOccurrenceHistory(occId, req.user, occ.status, occ.status, `Movida de ${from.code} — ${from.name} para ${to.code} — ${to.name}${req.body?.reason ? `. Motivo: ${String(req.body.reason).slice(0, 300)}` : ''}`);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    return res.status(500).json({ error: `Falha ao mover a ocorrência: ${err.message}` });
  }
  // Foto marcada como serviço executado muda o RDO das duas sub-obras naquele dia
  for (const ph of ownPhotos.filter((p) => Number(p.is_service))) {
    const day = String(ph.taken_at || '').slice(0, 10);
    if (!day) continue;
    syncRdoFromPhotos(from.id, day);
    syncRdoFromPhotos(to.id, day);
  }
  res.json({ success: true, project: { id: to.id, code: to.code, name: to.name }, photos_moved: ownPhotos.length });
});

// ----------------------------------------------------------------------------
// LIVROS DE OCORRÊNCIAS (2026-12-22, pedido do cesar)
// Vários livros por obra, um por tema (drenagem, não conformidades, inacabados...).
// Uma ocorrência pode estar em vários livros. O livro da obra principal aceita as ocorrências
// das sub-obras; o livro de uma sub-obra só as dela. Cada usuário vê no livro só as ocorrências
// das obras que acessa.
// ----------------------------------------------------------------------------
const BOOK_COLORS = new Set(['indigo', 'sky', 'emerald', 'amber', 'rose', 'violet', 'slate', 'orange', 'teal']);

// Obras cujas ocorrências podem entrar no livro
function bookProjectIds(book) {
  const ids = [Number(book.project_id)];
  if (isGroupProject(book.project_id)) {
    for (const r of db.prepare('SELECT id FROM projects WHERE parent_id = ?').all(Number(book.project_id))) ids.push(Number(r.id));
  }
  return ids;
}

function occurrenceBookRow(req, id) {
  const book = db
    .prepare(
      `SELECT b.*, p.code AS project_code, p.name AS project_name, COALESCE(p.is_group, 0) AS project_is_group, u.name AS author_name
       FROM occurrence_books b JOIN projects p ON p.id = b.project_id LEFT JOIN users u ON u.id = b.created_by
       WHERE b.id = ?`
    )
    .get(Number(id));
  if (!book) return null;
  const accessible = new Set((req.accessibleProjectIds || []).map(Number));
  const items = db
    .prepare(
      `SELECT i.occurrence_id, o.project_id FROM occurrence_book_items i JOIN occurrences o ON o.id = i.occurrence_id
       WHERE i.book_id = ? ORDER BY o.occurrence_date ASC, o.id ASC`
    )
    .all(book.id);
  return { ...book, occurrence_ids: items.filter((r) => accessible.has(Number(r.project_id))).map((r) => r.occurrence_id) };
}

function parseOccurrenceBookBody(body, existing) {
  const name = String(body?.name ?? existing?.name ?? '').trim().slice(0, 120);
  if (!name) return { error: 'Dê um nome ao livro (ex.: Drenagem, Não conformidades, Inacabados).' };
  const description = String(body?.description ?? existing?.description ?? '').trim().slice(0, 1000);
  const rawColor = String(body?.color ?? existing?.color ?? 'indigo');
  const color = BOOK_COLORS.has(rawColor) ? rawColor : 'indigo';
  return { name, description, color };
}

const bookNameTaken = (projectId, name, exceptId = 0) =>
  Boolean(
    db
      .prepare('SELECT 1 FROM occurrence_books WHERE project_id = ? AND lower(name) = lower(?) AND id <> ?')
      .get(Number(projectId), name, Number(exceptId))
  );

app.get('/api/occurrence-books', authenticate, (req, res) => {
  const accessible = req.accessibleProjectIds;
  if (!accessible.length) return res.json([]);
  let base = accessible.map(Number);
  const { projectId } = req.query;
  if (projectId && projectId !== 'ALL') {
    const pid = Number(projectId);
    if (!canUserAccessProject(req.user, pid)) return res.status(403).json({ error: 'Sem acesso a esta obra.' });
    base = [pid, ...expandProjectTarget(req, pid)];
  }
  // Livros das obras e das obras principais delas (o livro da principal vale para a sub-obra)
  const ids = new Set(base);
  for (const pid of base) {
    const parent = db.prepare('SELECT parent_id FROM projects WHERE id = ?').get(pid)?.parent_id;
    if (parent) ids.add(Number(parent));
  }
  const list = [...ids];
  const rows = db
    .prepare(`SELECT id FROM occurrence_books WHERE project_id IN (${list.map(() => '?').join(',')}) ORDER BY lower(name) ASC, id ASC`)
    .all(...list);
  res.json(rows.map((r) => occurrenceBookRow(req, r.id)));
});

app.post('/api/occurrence-books', authenticate, (req, res) => {
  const pid = Number(req.body?.project_id);
  const project = pid ? db.prepare('SELECT id FROM projects WHERE id = ?').get(pid) : null;
  if (!project) return res.status(400).json({ error: 'Escolha a obra do livro.' });
  if (!canUserAccessProject(req.user, pid)) return res.status(403).json({ error: 'Sem acesso a esta obra.' });
  const parsed = parseOccurrenceBookBody(req.body);
  if (parsed.error) return res.status(400).json({ error: parsed.error });
  if (bookNameTaken(pid, parsed.name)) return res.status(409).json({ error: `Já existe um livro "${parsed.name}" nesta obra.` });
  const info = db
    .prepare('INSERT INTO occurrence_books (project_id, name, description, color, created_by) VALUES (?, ?, ?, ?, ?)')
    .run(pid, parsed.name, parsed.description, parsed.color, req.user.id || null);
  const bookId = Number(info.lastInsertRowid);
  const ids = Array.isArray(req.body?.occurrence_ids) ? req.body.occurrence_ids : [];
  if (ids.length) {
    const result = changeBookItems(req, db.prepare('SELECT * FROM occurrence_books WHERE id = ?').get(bookId), ids, []);
    if (result.error) {
      db.prepare('DELETE FROM occurrence_books WHERE id = ?').run(bookId);
      return res.status(result.status || 400).json({ error: result.error });
    }
  }
  res.status(201).json(occurrenceBookRow(req, bookId));
});

app.put('/api/occurrence-books/:id', authenticate, (req, res) => {
  const existing = db.prepare('SELECT * FROM occurrence_books WHERE id = ?').get(Number(req.params.id));
  if (!existing) return res.status(404).json({ error: 'Livro não encontrado.' });
  if (!canUserAccessProject(req.user, existing.project_id)) return res.status(403).json({ error: 'Sem acesso a esta obra.' });
  const parsed = parseOccurrenceBookBody(req.body, existing);
  if (parsed.error) return res.status(400).json({ error: parsed.error });
  if (bookNameTaken(existing.project_id, parsed.name, existing.id)) {
    return res.status(409).json({ error: `Já existe um livro "${parsed.name}" nesta obra.` });
  }
  db.prepare("UPDATE occurrence_books SET name = ?, description = ?, color = ?, updated_at = datetime('now') WHERE id = ?").run(
    parsed.name,
    parsed.description,
    parsed.color,
    existing.id
  );
  res.json(occurrenceBookRow(req, existing.id));
});

// Coloca e tira ocorrências do livro. Só entram ocorrências das obras do livro que o usuário acessa.
function changeBookItems(req, book, add, remove) {
  const allowed = new Set(bookProjectIds(book));
  const toAdd = [...new Set((add || []).map(Number).filter(Boolean))];
  const toRemove = [...new Set((remove || []).map(Number).filter(Boolean))];
  for (const occId of [...toAdd, ...toRemove]) {
    const occ = db.prepare('SELECT id, project_id FROM occurrences WHERE id = ?').get(occId);
    if (!occ) return { status: 404, error: `Ocorrência #${occId} não encontrada.` };
    if (!canUserAccessProject(req.user, occ.project_id)) return { status: 403, error: `Sem acesso à ocorrência #${occId}.` };
    if (toAdd.includes(occId) && !allowed.has(Number(occ.project_id))) {
      return { status: 400, error: `A ocorrência #${occId} é de outra obra e não pode entrar neste livro.` };
    }
  }
  db.exec('BEGIN');
  try {
    const ins = db.prepare('INSERT OR IGNORE INTO occurrence_book_items (book_id, occurrence_id, added_by) VALUES (?, ?, ?)');
    const del = db.prepare('DELETE FROM occurrence_book_items WHERE book_id = ? AND occurrence_id = ?');
    for (const occId of toAdd) ins.run(book.id, occId, req.user.id || null);
    for (const occId of toRemove) del.run(book.id, occId);
    db.prepare("UPDATE occurrence_books SET updated_at = datetime('now') WHERE id = ?").run(book.id);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    return { status: 500, error: `Falha ao atualizar o livro: ${err.message}` };
  }
  return {};
}

app.put('/api/occurrence-books/:id/items', authenticate, (req, res) => {
  const book = db.prepare('SELECT * FROM occurrence_books WHERE id = ?').get(Number(req.params.id));
  if (!book) return res.status(404).json({ error: 'Livro não encontrado.' });
  if (!canUserAccessProject(req.user, book.project_id)) return res.status(403).json({ error: 'Sem acesso a esta obra.' });
  const add = Array.isArray(req.body?.add) ? req.body.add : [];
  const remove = Array.isArray(req.body?.remove) ? req.body.remove : [];
  const result = changeBookItems(req, book, add, remove);
  if (result.error) return res.status(result.status || 400).json({ error: result.error });
  res.json(occurrenceBookRow(req, book.id));
});

// Excluir o livro não exclui as ocorrências: só a lista do livro.
app.delete('/api/occurrence-books/:id', authenticate, (req, res) => {
  const book = db.prepare('SELECT * FROM occurrence_books WHERE id = ?').get(Number(req.params.id));
  if (!book) return res.status(404).json({ error: 'Livro não encontrado.' });
  if (!canUserAccessProject(req.user, book.project_id)) return res.status(403).json({ error: 'Sem acesso a esta obra.' });
  db.prepare('DELETE FROM occurrence_books WHERE id = ?').run(book.id);
  res.json({ success: true });
});

app.delete('/api/occurrences/:id', authenticate, (req, res) => {
  const occId = Number(req.params.id);
  const existing = db.prepare('SELECT * FROM occurrences WHERE id = ?').get(occId);
  if (!existing) return res.status(404).json({ error: 'Ocorrência não encontrada.' });

  if (!canUserAccessProject(req.user, existing.project_id)) {
    return res.status(403).json({ error: 'Sem permissão.' });
  }
  if (!canManageOccurrence(req, existing)) return res.status(403).json({ error: OCC_OWNER_ONLY });

  const photos = db.prepare('SELECT image_url, source_photo_id FROM occurrence_photos WHERE occurrence_id = ?').all(occId);
  db.prepare('DELETE FROM occurrence_photos WHERE occurrence_id = ?').run(occId);
  // Evidências que só existiam por esta ocorrência (fora do relatório e do RDO) saem da galeria também.
  photos.forEach((p) => {
    if (!p.source_photo_id) return;
    const src = db.prepare('SELECT * FROM photos WHERE id = ?').get(p.source_photo_id);
    if (isOrphanEvidencePhoto(src)) db.prepare('DELETE FROM photos WHERE id = ?').run(src.id);
  });
  db.prepare('DELETE FROM occurrence_history WHERE occurrence_id = ?').run(occId);
  db.prepare('DELETE FROM occurrences WHERE id = ?').run(occId);
  // Fotos vindas do Registro Fotográfico usam o mesmo arquivo: só apaga o que ninguém mais usa.
  photos.forEach((p) => removeUnusedPhotoFile(p.image_url));
  res.json({ success: true });
});

// Anexar fotos a uma ocorrência existente (base64 em lote)
app.post('/api/occurrences/:id/photos', authenticate, (req, res) => {
  const occId = Number(req.params.id);
  const existing = db.prepare('SELECT * FROM occurrences WHERE id = ?').get(occId);
  if (!existing) return res.status(404).json({ error: 'Ocorrência não encontrada.' });
  if (!canUserAccessProject(req.user, existing.project_id)) {
    return res.status(403).json({ error: 'Sem permissão.' });
  }
  if (!canManageOccurrence(req, existing)) return res.status(403).json({ error: OCC_OWNER_ONLY });

  const { photos } = req.body;
  if (!Array.isArray(photos) || photos.length === 0) {
    return res.status(400).json({ error: 'Nenhuma imagem enviada.' });
  }

  let saved = 0;
  photos.slice(0, 20).forEach((ph) => {
    if (saveOccurrenceUpload(existing, req.user, ph, { phase: ph?.phase })) saved += 1;
  });
  if (saved === 0) return res.status(400).json({ error: 'Formato de imagem inválido.' });

  res.status(201).json(getOccurrenceFull(occId));
});

// ---------------------------------------------------------------------------
// FOTOS DO REGISTRO FOTOGRÁFICO USADAS EM OCORRÊNCIAS
// A ocorrência reaproveita o mesmo arquivo da foto e guarda a origem (source_photo_id).
// ---------------------------------------------------------------------------
const OCC_PHOTO_PHASES = ['REGISTRO', 'TRATATIVA', 'CONCLUSAO'];
const MAX_LIBRARY_PHOTOS = 20;

// Carrega as fotos pedidas e confere se todas existem e são da obra da ocorrência.
function loadLibraryPhotos(photoIds, projectId) {
  const ids = [...new Set((photoIds || []).map(Number).filter((n) => Number.isInteger(n) && n > 0))];
  if (!ids.length) return { error: 'Escolha ao menos uma foto do Registro Fotográfico.' };
  if (ids.length > MAX_LIBRARY_PHOTOS) return { error: `Escolha no máximo ${MAX_LIBRARY_PHOTOS} fotos por vez.` };
  const ph = ids.map(() => '?').join(',');
  const rows = db.prepare(`SELECT * FROM photos WHERE id IN (${ph})`).all(...ids);
  if (rows.length !== ids.length) return { error: 'Uma das fotos não foi encontrada. Atualize a galeria e tente de novo.' };
  if (rows.some((r) => Number(r.project_id) !== Number(projectId))) {
    return { error: 'As fotos precisam ser da mesma obra da ocorrência.' };
  }
  const order = new Map(ids.map((id, i) => [id, i]));
  rows.sort((a, b) => order.get(a.id) - order.get(b.id));
  return { rows };
}

// Grava as fotos na ocorrência, pulando as que já estão nela. Retorna quantas entraram e quantas já estavam.
function insertLibraryPhotos(occId, user, rows, optsFor) {
  const already = new Set(
    db
      .prepare('SELECT source_photo_id FROM occurrence_photos WHERE occurrence_id = ? AND source_photo_id IS NOT NULL')
      .all(occId)
      .map((r) => Number(r.source_photo_id))
  );
  const ins = db.prepare(
    'INSERT INTO occurrence_photos (occurrence_id, user_id, image_url, caption, phase, source_photo_id) VALUES (?, ?, ?, ?, ?, ?)'
  );
  const added = [];
  let skipped = 0;
  rows.forEach((row) => {
    if (already.has(Number(row.id))) {
      skipped += 1;
      return;
    }
    const opts = optsFor(row) || {};
    const phase = OCC_PHOTO_PHASES.includes(opts.phase) ? opts.phase : 'REGISTRO';
    const caption = String(opts.caption ?? row.title ?? '').trim().slice(0, 300);
    ins.run(occId, user.id, row.image_url, caption, phase, row.id);
    already.add(Number(row.id));
    added.push(row);
  });
  return { added, skipped };
}

const shortDateBR = (iso) => {
  const m = String(iso || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? `${m[3]}/${m[2]}/${m[1]}` : '';
};

// Anexa fotos do Registro Fotográfico a uma ocorrência existente. Qualquer pessoa que pode editar
// ocorrências na obra pode anexar (não precisa ser o dono). Fica no histórico e avisa dono e responsável.
app.post('/api/occurrences/:id/photos/from-library', authenticate, (req, res) => {
  const occId = Number(req.params.id);
  const occ = db.prepare('SELECT * FROM occurrences WHERE id = ?').get(occId);
  if (!occ) return res.status(404).json({ error: 'Ocorrência não encontrada.' });
  if (!canUserAccessProject(req.user, occ.project_id)) {
    return res.status(403).json({ error: 'Sem permissão.' });
  }
  const { photo_ids, phase, caption, note } = req.body || {};
  const check = loadLibraryPhotos(photo_ids, occ.project_id);
  if (check.error) return res.status(400).json({ error: check.error });

  // Legenda única só faz sentido para uma foto; com várias, cada uma leva o próprio título.
  const singleCaption = check.rows.length === 1 && typeof caption === 'string' && caption.trim() ? caption : undefined;
  const { added, skipped } = insertLibraryPhotos(occId, req.user, check.rows, () => ({ phase, caption: singleCaption }));
  if (!added.length) {
    return res.status(409).json({ error: 'Essas fotos já estão nesta ocorrência.' });
  }

  const dates = [...new Set(added.map((r) => shortDateBR(r.taken_at)).filter(Boolean))].join(', ');
  const places = [...new Set(added.map((r) => r.location_area).filter(Boolean))].join(', ');
  const qty = added.length === 1 ? '1 foto' : `${added.length} fotos`;
  const origin = [dates, places].filter(Boolean).join(', ');
  const cleanNote = String(note || '').trim().slice(0, 1000);
  const historyNote = `${req.user.name} anexou ${qty} do Registro Fotográfico${origin ? ` (${origin})` : ''}${
    cleanNote ? `: ${cleanNote}` : ''
  }`;
  logOccurrenceHistory(occId, req.user, occ.status, occ.status, historyNote);
  db.prepare('UPDATE occurrences SET updated_at = ? WHERE id = ?').run(new Date().toISOString(), occId);

  notifyUsers(
    req,
    [occ.user_id, occ.assigned_to],
    occ,
    'PHOTOS_ADDED',
    `${req.user.name} anexou ${qty} do Registro Fotográfico à ocorrência "${occ.title}".${cleanNote ? ` ${cleanNote}` : ''}`
  );

  res.status(201).json({ ...getOccurrenceFull(occId), added: added.length, skipped });
});

app.put('/api/occurrence-photos/:photoId', authenticate, (req, res) => {
  const photoId = Number(req.params.photoId);
  const photo = db.prepare('SELECT * FROM occurrence_photos WHERE id = ?').get(photoId);
  if (!photo) return res.status(404).json({ error: 'Foto não encontrada.' });
  const occ = db.prepare('SELECT project_id, user_id FROM occurrences WHERE id = ?').get(photo.occurrence_id);
  if (!occ || !canUserAccessProject(req.user, occ.project_id)) {
    return res.status(403).json({ error: 'Sem permissão.' });
  }
  if (!canManageOccurrence(req, occ)) return res.status(403).json({ error: OCC_OWNER_ONLY });
  const { caption, phase } = req.body;
  db.prepare('UPDATE occurrence_photos SET caption = ?, phase = ? WHERE id = ?').run(
    caption !== undefined ? caption : photo.caption,
    phase || photo.phase,
    photoId
  );
  res.json(db.prepare('SELECT * FROM occurrence_photos WHERE id = ?').get(photoId));
});

app.delete('/api/occurrence-photos/:photoId', authenticate, (req, res) => {
  const photoId = Number(req.params.photoId);
  const photo = db.prepare('SELECT * FROM occurrence_photos WHERE id = ?').get(photoId);
  if (!photo) return res.status(404).json({ error: 'Foto não encontrada.' });
  const occ = db.prepare('SELECT project_id, user_id FROM occurrences WHERE id = ?').get(photo.occurrence_id);
  if (!occ || !canUserAccessProject(req.user, occ.project_id)) {
    return res.status(403).json({ error: 'Sem permissão.' });
  }
  if (!canManageOccurrence(req, occ)) return res.status(403).json({ error: OCC_OWNER_ONLY });
  db.prepare('DELETE FROM occurrence_photos WHERE id = ?').run(photoId);
  // A foto continua no Registro Fotográfico. Com alsoGallery=1, sai também da galeria se não tem outro uso.
  let galleryRemoved = false;
  const source = photo.source_photo_id ? db.prepare('SELECT * FROM photos WHERE id = ?').get(photo.source_photo_id) : null;
  const wantsGallery = ['1', 'true'].includes(String(req.query.alsoGallery || ''));
  if (source && wantsGallery && isOrphanEvidencePhoto(source)) {
    db.prepare('DELETE FROM photos WHERE id = ?').run(source.id);
    galleryRemoved = true;
  }
  removeUnusedPhotoFile(photo.image_url);
  res.json({ success: true, gallery_removed: galleryRemoved });
});

// ---------------------------------------------------------------------------
// FLUXO DE ATENDIMENTO DE OCORRÊNCIAS
// Dono atribui um responsável -> responsável responde e devolve ao dono, ou encaminha a outro
// -> dono aceita (encerra) ou marca como não atendida (volta ao responsável ou a outro).
// Cada passagem é uma etapa em occurrence_steps; cada mudança de mãos gera alertas.
// ---------------------------------------------------------------------------
const FLOW_PRIORITIES = ['BAIXA', 'NORMAL', 'ALTA', 'URGENTE'];
const PRIORITY_LABEL = { BAIXA: 'Baixa', NORMAL: 'Normal', ALTA: 'Alta', URGENTE: 'Urgente' };
const STATUS_IN_SERVICE = 'EM_ANDAMENTO';
const STATUS_AWAITING_OWNER = 'AGUARDANDO_VALIDACAO';
const nowISO = () => new Date().toISOString();

const isOccOwner = (req, occ) => Number(occ.user_id) === Number(req.user.id);
const isOccAssignee = (req, occ) => occ.assigned_to && Number(occ.assigned_to) === Number(req.user.id);
const isAdminReq = (req) => perms.isAdminRole(req.role);

const getOpenStep = (occId) =>
  db.prepare("SELECT * FROM occurrence_steps WHERE occurrence_id = ? AND outcome = '' ORDER BY seq DESC LIMIT 1").get(occId);

const closeOpenStep = (occId, outcome, response = '') => {
  const open = getOpenStep(occId);
  if (!open) return null;
  db.prepare('UPDATE occurrence_steps SET outcome = ?, response = ?, responded_at = ? WHERE id = ?').run(
    outcome,
    response || '',
    nowISO(),
    open.id
  );
  return open;
};

const createStep = (occId, { kind, from, to, guidance, priority, due_date }) => {
  const seq = (db.prepare('SELECT MAX(seq) as m FROM occurrence_steps WHERE occurrence_id = ?').get(occId).m || 0) + 1;
  const info = db
    .prepare(`
      INSERT INTO occurrence_steps (occurrence_id, seq, kind, from_user_id, from_user_name, to_user_id, to_user_name,
                                    guidance, priority, due_date, received_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `)
    .run(occId, seq, kind, from.id, from.name, to.id, to.name, guidance || '', priority, due_date || '', nowISO());
  return Number(info.lastInsertRowid);
};

// Alerta no sistema + e-mail (quando há SMTP). Quem fez a ação não recebe o próprio alerta.
function notifyUsers(req, userIds, occ, kind, message) {
  const actorId = req?.user?.id;
  const unique = [...new Set(userIds.filter(Boolean).map(Number))].filter((id) => id !== Number(actorId));
  const ins = db.prepare(
    'INSERT INTO notifications (user_id, occurrence_id, project_id, kind, message, actor_name, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
  );
  const link = req ? appBaseUrl(req) : (process.env.APP_URL || '').replace(/\/$/, '');
  for (const uid of unique) {
    ins.run(uid, occ.id, occ.project_id, kind, message, req?.user?.name || 'Sistema', nowISO());
    const u = db.prepare('SELECT name, email, active FROM users WHERE id = ?').get(uid);
    if (u && u.active && u.email) {
      mailer
        .sendNotificationEmail({ to: u.email, name: u.name, subject: `Ocorrência: ${occ.title}`, message, link })
        .catch((err) => console.warn('Falha ao enviar alerta por e-mail:', err.message));
    }
  }
}

// Pessoa que pode receber a ocorrência: ativa, com acesso à obra e ao módulo de ocorrências.
function loadAssignableUser(userId, projectId) {
  const u = db.prepare(`SELECT ${USER_PUBLIC_FIELDS} FROM users WHERE id = ?`).get(Number(userId));
  if (!u || !u.active || isAccessExpired(u)) return null;
  if (!perms.can(getRole(u.role), 'OCCURRENCES', 'view')) return null;
  if (!canUserAccessProject(u, projectId)) return null;
  return u;
}

const loadFlowOccurrence = (req, res) => {
  const occ = db.prepare('SELECT * FROM occurrences WHERE id = ?').get(Number(req.params.id));
  if (!occ) {
    res.status(404).json({ error: 'Ocorrência não encontrada.' });
    return null;
  }
  if (!canUserAccessProject(req.user, occ.project_id)) {
    res.status(403).json({ error: 'Sem permissão.' });
    return null;
  }
  return occ;
};

// Dados de destino (responsável, orientação, prioridade, prazo) validados.
function parseTarget(body, occ) {
  const priority = String(body.priority || 'NORMAL').toUpperCase();
  if (!FLOW_PRIORITIES.includes(priority)) return { error: 'Prioridade inválida.' };
  const dueDate = String(body.due_date || '').slice(0, 10);
  if (dueDate && !/^\d{4}-\d{2}-\d{2}$/.test(dueDate)) return { error: 'Prazo inválido.' };
  const to = loadAssignableUser(body.to_user_id, occ.project_id);
  if (!to) return { error: 'Escolha um responsável ativo e vinculado a esta obra.' };
  return { to, priority, dueDate, guidance: String(body.guidance || '').trim() };
}

function saveStepPhotos(occId, stepId, userId, photos) {
  if (!Array.isArray(photos)) return 0;
  const occ = db.prepare('SELECT * FROM occurrences WHERE id = ?').get(occId);
  if (!occ) return 0;
  let saved = 0;
  photos.slice(0, 20).forEach((ph) => {
    if (saveOccurrenceUpload(occ, { id: userId }, ph, { phase: 'ATENDIMENTO', stepId })) saved += 1;
  });
  return saved;
}

// Atualiza status e responsável atual (o campo texto "responsável" acompanha, para relatórios).
const setOccurrenceFlowState = (occId, status, assignee) => {
  db.prepare('UPDATE occurrences SET status = ?, assigned_to = ?, updated_at = ? WHERE id = ?').run(
    status,
    assignee ? assignee.id : null,
    nowISO(),
    occId
  );
  if (assignee) db.prepare('UPDATE occurrences SET responsible = ? WHERE id = ?').run(assignee.name, occId);
};

// Trilha de atendimento (etapas + fotos de cada etapa). Marca como visualizada quando o responsável abre.
app.get('/api/occurrences/:id/steps', authenticate, (req, res) => {
  const occ = loadFlowOccurrence(req, res);
  if (!occ) return;
  const open = getOpenStep(occ.id);
  if (open && !open.viewed_at && Number(open.to_user_id) === Number(req.user.id)) {
    db.prepare('UPDATE occurrence_steps SET viewed_at = ? WHERE id = ?').run(nowISO(), open.id);
  }
  const steps = db.prepare('SELECT * FROM occurrence_steps WHERE occurrence_id = ? ORDER BY seq ASC').all(occ.id);
  const photos = db
    .prepare('SELECT * FROM occurrence_photos WHERE occurrence_id = ? AND step_id IS NOT NULL ORDER BY id ASC')
    .all(occ.id)
    .map(withFileSize);
  res.json(steps.map((st) => ({ ...st, photos: photos.filter((p) => p.step_id === st.id) })));
});

// Pessoas que podem receber a ocorrência (vinculadas à obra, com acesso ao módulo).
app.get('/api/occurrences/:id/assignable-users', authenticate, (req, res) => {
  const occ = loadFlowOccurrence(req, res);
  if (!occ) return;
  const users = db.prepare(`SELECT ${USER_PUBLIC_FIELDS} FROM users WHERE active = 1 ORDER BY name ASC`).all();
  res.json(
    users
      .filter((u) => loadAssignableUser(u.id, occ.project_id))
      .map((u) => ({ id: u.id, name: u.name, job_title: u.job_title || '', company: u.company || '' }))
  );
});

// Dono (ou admin) atribui, troca o responsável ou devolve uma ocorrência não atendida.
app.post('/api/occurrences/:id/flow/assign', authenticate, (req, res) => {
  const occ = loadFlowOccurrence(req, res);
  if (!occ) return;
  if (!isOccOwner(req, occ) && !isAdminReq(req)) {
    return res.status(403).json({ error: 'Somente quem abriu a ocorrência ou um administrador pode definir o responsável.' });
  }
  if (getResolvedStatusCodes().includes(occ.status)) {
    return res.status(409).json({ error: 'Ocorrência encerrada. Reabra antes de atribuir um responsável.' });
  }
  const target = parseTarget(req.body, occ);
  if (target.error) return res.status(400).json({ error: target.error });

  const awaitingOwner = occ.status === STATUS_AWAITING_OWNER && !occ.assigned_to;
  const reason = String(req.body.reason || '').trim();
  if (awaitingOwner && !reason) {
    return res.status(400).json({ error: 'Informe o motivo de a ocorrência não ter sido atendida.' });
  }
  if (occ.assigned_to && Number(occ.assigned_to) === Number(target.to.id)) {
    return res.status(400).json({ error: 'Esta pessoa já é a responsável atual.' });
  }

  const previous = occ.assigned_to;
  if (previous) closeOpenStep(occ.id, 'REASSIGNED', `Responsável trocado por ${req.user.name}`);
  const kind = awaitingOwner ? 'REOPEN' : previous ? 'REASSIGN' : 'ASSIGN';
  const guidance = awaitingOwner ? `Não atendida: ${reason}${target.guidance ? `\n${target.guidance}` : ''}` : target.guidance;
  createStep(occ.id, { kind, from: req.user, to: target.to, guidance, priority: target.priority, due_date: target.dueDate });
  setOccurrenceFlowState(occ.id, STATUS_IN_SERVICE, target.to);
  logOccurrenceHistory(occ.id, req.user, occ.status, STATUS_IN_SERVICE,
    awaitingOwner ? `Não atendida, encaminhada para ${target.to.name}: ${reason}` : `Atribuída a ${target.to.name}`);

  const prio = PRIORITY_LABEL[target.priority];
  notifyUsers(req, [target.to.id], occ, 'ASSIGNED',
    awaitingOwner
      ? `${req.user.name} marcou a ocorrência "${occ.title}" como não atendida e a enviou para você. Motivo: ${reason}. Prioridade ${prio}.`
      : `${req.user.name} atribuiu a você a ocorrência "${occ.title}". Prioridade ${prio}.`);
  if (previous) {
    notifyUsers(req, [previous], occ, 'REASSIGNED', `${req.user.name} passou a ocorrência "${occ.title}" para ${target.to.name}.`);
  }
  if (!isOccOwner(req, occ)) {
    notifyUsers(req, [occ.user_id], occ, 'FORWARDED', `${req.user.name} enviou a ocorrência "${occ.title}" para ${target.to.name}.`);
  }
  res.json(getOccurrenceFull(occ.id));
});

// Responsável atual (ou admin) registra o atendimento e devolve ao dono ou encaminha a outro.
app.post('/api/occurrences/:id/flow/respond', authenticate, (req, res) => {
  const occ = loadFlowOccurrence(req, res);
  if (!occ) return;
  if (!occ.assigned_to) return res.status(409).json({ error: 'Esta ocorrência não está em atendimento.' });
  if (!isOccAssignee(req, occ) && !isAdminReq(req)) {
    return res.status(403).json({ error: 'Somente o responsável atual ou um administrador pode responder.' });
  }
  const action = String(req.body.action || '').toUpperCase();
  if (!['RETURN', 'FORWARD'].includes(action)) return res.status(400).json({ error: 'Ação inválida.' });
  const response = String(req.body.response || '').trim();
  if (!response) return res.status(400).json({ error: 'Descreva o atendimento realizado.' });

  let target = null;
  if (action === 'FORWARD') {
    target = parseTarget(req.body, occ);
    if (target.error) return res.status(400).json({ error: target.error });
    if (Number(target.to.id) === Number(occ.assigned_to)) {
      return res.status(400).json({ error: 'Escolha outra pessoa para encaminhar.' });
    }
    if (!target.guidance) return res.status(400).json({ error: 'Escreva a orientação para o próximo responsável.' });
  }

  const open = closeOpenStep(occ.id, action === 'RETURN' ? 'RETURNED' : 'FORWARDED', response);
  if (open) saveStepPhotos(occ.id, open.id, req.user.id, req.body.photos);

  if (action === 'RETURN') {
    setOccurrenceFlowState(occ.id, STATUS_AWAITING_OWNER, null);
    logOccurrenceHistory(occ.id, req.user, occ.status, STATUS_AWAITING_OWNER, 'Atendimento respondido e devolvido ao dono');
    notifyUsers(req, [occ.user_id], occ, 'RETURNED',
      `${req.user.name} respondeu a ocorrência "${occ.title}" e devolveu para você validar.`);
  } else {
    createStep(occ.id, {
      kind: 'FORWARD', from: req.user, to: target.to, guidance: target.guidance, priority: target.priority, due_date: target.dueDate
    });
    setOccurrenceFlowState(occ.id, STATUS_IN_SERVICE, target.to);
    logOccurrenceHistory(occ.id, req.user, occ.status, STATUS_IN_SERVICE, `Encaminhada para ${target.to.name}`);
    const prio = PRIORITY_LABEL[target.priority];
    notifyUsers(req, [target.to.id], occ, 'ASSIGNED',
      `${req.user.name} encaminhou a você a ocorrência "${occ.title}" para atendimento. Prioridade ${prio}.`);
    notifyUsers(req, [occ.user_id], occ, 'FORWARDED',
      `A ocorrência "${occ.title}" foi encaminhada por ${req.user.name} para atendimento de ${target.to.name}. Prioridade ${prio}.`);
  }
  res.json(getOccurrenceFull(occ.id));
});

// Dono (ou admin) aceita o atendimento e encerra a ocorrência.
app.post('/api/occurrences/:id/flow/accept', authenticate, (req, res) => {
  const occ = loadFlowOccurrence(req, res);
  if (!occ) return;
  if (!isOccOwner(req, occ) && !isAdminReq(req)) {
    return res.status(403).json({ error: 'Somente quem abriu a ocorrência ou um administrador pode encerrá-la.' });
  }
  if (occ.status !== STATUS_AWAITING_OWNER || occ.assigned_to) {
    return res.status(409).json({ error: 'A ocorrência não está aguardando validação.' });
  }
  const resolvedCodes = getResolvedStatusCodes();
  const finalStatus = resolvedCodes.includes('RESOLVIDA') ? 'RESOLVIDA' : resolvedCodes[0];
  const note = String(req.body.note || '').trim();
  db.prepare('UPDATE occurrences SET status = ?, resolved_at = ?, updated_at = ? WHERE id = ?').run(
    finalStatus,
    todayISO(),
    nowISO(),
    occ.id
  );
  logOccurrenceHistory(occ.id, req.user, occ.status, finalStatus, note ? `Atendimento aceito: ${note}` : 'Atendimento aceito');
  const last = db
    .prepare("SELECT to_user_id FROM occurrence_steps WHERE occurrence_id = ? AND outcome = 'RETURNED' ORDER BY seq DESC LIMIT 1")
    .get(occ.id);
  if (last) {
    notifyUsers(req, [last.to_user_id], occ, 'ACCEPTED', `${req.user.name} aceitou seu atendimento e encerrou a ocorrência "${occ.title}".`);
  }
  res.json(getOccurrenceFull(occ.id));
});

// Dono (ou admin) cobra o responsável atual.
app.post('/api/occurrences/:id/flow/remind', authenticate, (req, res) => {
  const occ = loadFlowOccurrence(req, res);
  if (!occ) return;
  if (!isOccOwner(req, occ) && !isAdminReq(req)) return res.status(403).json({ error: OCC_OWNER_ONLY });
  if (!occ.assigned_to) return res.status(409).json({ error: 'Esta ocorrência não está com um responsável.' });
  if (!rateLimit(`remind:${occ.id}`, 1, 60 * 60 * 1000)) {
    return res.status(429).json({ error: 'O responsável já foi cobrado na última hora.' });
  }
  notifyUsers(req, [occ.assigned_to], occ, 'REMINDER', `${req.user.name} está cobrando o atendimento da ocorrência "${occ.title}".`);
  res.json({ success: true });
});

// Alertas do usuário logado
app.get('/api/notifications', authenticate, (req, res) => {
  const rows = db
    .prepare(`
      SELECT n.*, p.name as project_name FROM notifications n
      LEFT JOIN projects p ON p.id = n.project_id
      WHERE n.user_id = ? ORDER BY n.id DESC LIMIT 40
    `)
    .all(req.user.id);
  const unread = db.prepare("SELECT COUNT(*) as c FROM notifications WHERE user_id = ? AND read_at = ''").get(req.user.id).c;
  res.json({ unread, items: rows });
});

app.post('/api/notifications/read', authenticate, (req, res) => {
  const ids = Array.isArray(req.body.ids) ? req.body.ids.map(Number).filter(Boolean) : null;
  if (ids && ids.length) {
    const ph = ids.map(() => '?').join(',');
    db.prepare(`UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at = '' AND id IN (${ph})`).run(
      nowISO(),
      req.user.id,
      ...ids
    );
  } else {
    db.prepare("UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at = ''").run(nowISO(), req.user.id);
  }
  res.json({ success: true });
});

// Prazos vencidos: avisa responsável e dono uma vez, no dia seguinte ao vencimento.
function checkOverdueSteps() {
  try {
    const overdue = db
      .prepare(`
        SELECT st.*, oc.title, oc.project_id, oc.user_id as owner_id FROM occurrence_steps st
        JOIN occurrences oc ON oc.id = st.occurrence_id
        WHERE st.outcome = '' AND st.due_date <> '' AND st.due_date < ? AND st.overdue_notified = 0
      `)
      .all(todayISO());
    for (const st of overdue) {
      const occ = { id: st.occurrence_id, project_id: st.project_id, title: st.title };
      notifyUsers(null, [st.to_user_id, st.owner_id], occ, 'OVERDUE',
        `A ocorrência "${st.title}" passou do prazo de atendimento (${st.due_date.split('-').reverse().join('/')}), com ${st.to_user_name}.`);
      db.prepare('UPDATE occurrence_steps SET overdue_notified = 1 WHERE id = ?').run(st.id);
    }
  } catch (err) {
    console.warn('Falha ao verificar prazos de ocorrências:', err.message);
  }
}
setInterval(checkOverdueSteps, 60 * 60 * 1000).unref();
setTimeout(checkOverdueSteps, 10 * 1000).unref();

// ============================================================================
// RDO - REGISTRO DIÁRIO DE OBRAS (MÓDULO 2)
// ============================================================================

// Recursos do dia (Módulos 4 e 5): calculados pelas movimentações com vigência (resourceMovements.js).
// Regra das datas: a data efetiva de uma movimentação é o primeiro dia na nova situação
// (entrada conta no dia; saída em D = último dia na obra é D - 1).
// Folha FINALIZADA usa a relação congelada na finalização (rdo_records.resources_snapshot);
// rascunho usa sempre a relação atual. Cadastro sem nenhuma data continua pela regra antiga
// (funcionário ATIVO / equipamento Em Operação na obra) e aparece como histórico incompleto.
const countActiveEmployees = (projectId, date) => resMov.resourcesAt(db, projectId, date).totals.employees;

const parseResourcesSnapshot = (rdo) => {
  if (!rdo || rdo.status !== 'final' || !rdo.resources_snapshot) return null;
  try {
    const snap = JSON.parse(rdo.resources_snapshot);
    return snap && snap.version ? snap : null;
  } catch {
    return null;
  }
};

// Relação de recursos de uma folha: congelada (finalizada) ou atual (rascunho / dia sem folha).
function rdoResources(rdo) {
  const frozen = parseResourcesSnapshot(rdo);
  if (frozen) return { ...frozen, frozen: true, snapshot_missing: false };
  const live = resMov.resourcesAt(db, rdo.project_id, rdo.rdo_date);
  // Folha finalizada antes desta versão: não tem relação congelada (mostra a atual e avisa).
  return { ...live, frozen: false, snapshot_missing: rdo.status === 'final' };
}

// Resumos usados na folha e no painel "Fontes deste dia", a partir da relação.
function resourceSummaries(res) {
  const available = (res.equipments || []).filter((e) => e.available);
  const byCat = {};
  for (const e of available) byCat[e.category_label] = (byCat[e.category_label] || 0) + 1;
  const empMoves = (res.movements || []).filter((m) => m.resource_type === 'EMPLOYEE');
  return {
    work_force_detail: {
      by_role: res.totals?.employees_by_role || [],
      started_today: empMoves.filter((m) => m.direction === 'IN').length,
      left_today: empMoves.filter((m) => m.direction === 'OUT').length
    },
    equipment_detail: {
      count: available.length,
      by_category: Object.entries(byCat)
        .map(([label, count]) => ({ label, count }))
        .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label)),
      in_maintenance_today: res.totals?.equipments_unavailable || 0
    }
  };
}

// Congela a relação de recursos na folha (chamado ao finalizar).
function freezeRdoResources(rdoId) {
  const r = db.prepare('SELECT * FROM rdo_records WHERE id = ?').get(Number(rdoId));
  if (!r) return;
  const live = resMov.resourcesAt(db, r.project_id, r.rdo_date);
  const snap = { ...live, frozen_at: new Date().toISOString() };
  db.prepare('UPDATE rdo_records SET resources_snapshot = ?, work_force_count = ? WHERE id = ?').run(
    JSON.stringify(snap),
    r.day_status === 'PARALISADO' ? 0 : live.totals.employees,
    r.id
  );
}

// ----------------------------------------------------------------------------
// RESPONSÁVEIS POR OBRA COM VIGÊNCIA (assinaturas do RDO)
// Cada folha usa quem estava valendo na data dela: trocar o fiscal a partir de 01/10
// não altera as folhas de setembro.
// ----------------------------------------------------------------------------
const SIGNATORY_ROLES = [
  { key: 'CONTRACT_MANAGER', label: 'Gerente de contrato da executora', settingsColumn: 'contractor_manager' },
  { key: 'REPRESENTATIVE', label: 'Engenheiro preposto', settingsColumn: 'contractor_representative' },
  { key: 'SUPERVISOR_ENGINEER', label: 'Engenheiro da supervisora', settingsColumn: 'supervisor_engineer' },
  { key: 'FISCAL_ENGINEER', label: 'Engenheiro fiscal do DER', settingsColumn: 'fiscal_engineer' }
];
const SIGNATORY_KEYS = SIGNATORY_ROLES.map((r) => r.key);
const isIsoDate = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || ''));
const dayBefore = (iso) => {
  const [y, m, d] = iso.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  dt.setUTCDate(dt.getUTCDate() - 1);
  return dt.toISOString().slice(0, 10);
};

// Obra sem responsáveis cadastrados: cria a primeira vigência de cada função com os nomes de Configurações.
function ensureProjectSignatories(projectId) {
  const pid = Number(projectId);
  if (!pid) return;
  const has = db.prepare('SELECT 1 FROM project_signatories WHERE project_id = ? LIMIT 1').get(pid);
  if (has) return;
  if (!db.prepare('SELECT 1 FROM projects WHERE id = ?').get(pid)) return;
  const settings = db.prepare('SELECT * FROM report_settings WHERE id = 1').get() || {};
  const ins = db.prepare("INSERT INTO project_signatories (project_id, role_key, name, valid_from, valid_to, created_by) VALUES (?, ?, ?, '', '', 'Configurações')");
  for (const r of SIGNATORY_ROLES) {
    const name = String(settings[r.settingsColumn] || '').trim();
    if (name) ins.run(pid, r.key, name);
  }
}

const listProjectSignatories = (projectId) => {
  ensureProjectSignatories(projectId);
  return db
    .prepare("SELECT * FROM project_signatories WHERE project_id = ? ORDER BY role_key, COALESCE(NULLIF(valid_from, ''), '0000-00-00') DESC")
    .all(Number(projectId));
};

// Sub-obra que usa os responsáveis da principal: as assinaturas vêm da principal
function signatorySourceId(projectId) {
  const p = db.prepare('SELECT id, parent_id, COALESCE(inherit_signatories, 0) AS inh FROM projects WHERE id = ?').get(Number(projectId));
  if (!p || !p.inh || !p.parent_id) return Number(projectId);
  return isGroupProject(p.parent_id) ? Number(p.parent_id) : Number(projectId);
}

// Nome de cada função vigente na data: { CONTRACT_MANAGER: 'Fulano', ... }
function signatoriesAt(projectId, date) {
  const rows = listProjectSignatories(signatorySourceId(projectId));
  const out = {};
  for (const r of SIGNATORY_ROLES) {
    const hit = rows.find(
      (row) =>
        row.role_key === r.key &&
        (!row.valid_from || row.valid_from <= date) &&
        (!row.valid_to || row.valid_to >= date)
    );
    out[r.key] = hit ? hit.name : '';
  }
  return out;
}

app.get('/api/signatories', authenticate, (req, res) => {
  const pid = Number(req.query.projectId);
  if (!pid) return res.status(400).json({ error: 'Informe a obra.' });
  if (!canUserAccessProject(req.user, pid)) return res.status(403).json({ error: 'Sem acesso a esta obra.' });
  const sourceId = signatorySourceId(pid);
  const source = sourceId !== pid ? db.prepare('SELECT id, code, name FROM projects WHERE id = ?').get(sourceId) : null;
  const self = db.prepare('SELECT parent_id FROM projects WHERE id = ?').get(pid);
  res.json({
    roles: SIGNATORY_ROLES.map(({ key, label }) => ({ key, label })),
    items: listProjectSignatories(sourceId),
    inherited_from: source,
    can_inherit: Boolean(self?.parent_id && isGroupProject(self.parent_id))
  });
});

// Sub-obra: usar os responsáveis da principal (liga) ou ter os próprios (desliga).
// Ao desligar, a sub-obra começa com uma cópia do histórico da principal, que pode ser trocada depois.
app.put('/api/signatories/inherit', authenticate, (req, res) => {
  const pid = Number(req.body?.project_id);
  if (!pid || !canUserAccessProject(req.user, pid)) return res.status(403).json({ error: 'Sem acesso a esta obra.' });
  const p = db.prepare('SELECT id, parent_id FROM projects WHERE id = ?').get(pid);
  if (!p?.parent_id || !isGroupProject(p.parent_id)) return res.status(400).json({ error: 'Esta obra não está dentro de uma obra principal.' });
  const inherit = Boolean(req.body?.inherit);
  db.exec('BEGIN');
  try {
    if (!inherit && !db.prepare('SELECT 1 FROM project_signatories WHERE project_id = ? LIMIT 1').get(pid)) {
      for (const r of listProjectSignatories(p.parent_id)) {
        db.prepare(
          'INSERT INTO project_signatories (project_id, role_key, name, valid_from, valid_to, created_by) VALUES (?, ?, ?, ?, ?, ?)'
        ).run(pid, r.role_key, r.name, r.valid_from, r.valid_to, 'Cópia da obra principal');
      }
    }
    db.prepare('UPDATE projects SET inherit_signatories = ? WHERE id = ?').run(inherit ? 1 : 0, pid);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    return res.status(500).json({ error: err.message });
  }
  res.json({ success: true });
});

// Troca de responsável: o novo nome vale a partir da data; o anterior fica até o dia anterior.
app.post('/api/signatories', authenticate, (req, res) => {
  const pid = Number(req.body.project_id);
  const roleKey = String(req.body.role_key || '');
  const name = String(req.body.name || '').trim();
  const validFrom = String(req.body.valid_from || '');
  if (!pid || !SIGNATORY_KEYS.includes(roleKey)) return res.status(400).json({ error: 'Informe a obra e a função.' });
  if (!name) return res.status(400).json({ error: 'Informe o nome do novo responsável.' });
  if (!isIsoDate(validFrom)) return res.status(400).json({ error: 'Informe a data a partir da qual o novo responsável vale.' });
  if (!canUserAccessProject(req.user, pid)) return res.status(403).json({ error: 'Sem acesso a esta obra.' });
  if (signatorySourceId(pid) !== pid) {
    return res.status(409).json({
      error: 'Esta sub-obra usa os responsáveis da obra principal. Troque o responsável na principal ou passe a usar responsáveis próprios.'
    });
  }

  const rows = listProjectSignatories(pid).filter((r) => r.role_key === roleKey);
  const later = rows.find((r) => r.valid_from && r.valid_from >= validFrom);
  if (later) {
    return res.status(409).json({
      error: `Já existe uma troca desta função a partir de ${later.valid_from.split('-').reverse().join('/')}. Exclua essa troca antes de lançar uma data anterior.`
    });
  }

  db.exec('BEGIN');
  try {
    db.prepare(
      "UPDATE project_signatories SET valid_to = ?, updated_at = CURRENT_TIMESTAMP WHERE project_id = ? AND role_key = ? AND (valid_to = '' OR valid_to >= ?)"
    ).run(dayBefore(validFrom), pid, roleKey, validFrom);
    db.prepare(
      "INSERT INTO project_signatories (project_id, role_key, name, valid_from, valid_to, created_by) VALUES (?, ?, ?, ?, '', ?)"
    ).run(pid, roleKey, name, validFrom, req.user.name || '');
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    return res.status(500).json({ error: `Falha ao trocar o responsável: ${err.message}` });
  }
  res.status(201).json({ items: listProjectSignatories(pid) });
});

// Correção do nome (erro de digitação), sem trocar a pessoa nem o período.
app.put('/api/signatories/:id', authenticate, (req, res) => {
  const row = db.prepare('SELECT * FROM project_signatories WHERE id = ?').get(Number(req.params.id));
  if (!row) return res.status(404).json({ error: 'Responsável não encontrado.' });
  if (!canUserAccessProject(req.user, row.project_id)) return res.status(403).json({ error: 'Sem acesso a esta obra.' });
  const name = String(req.body.name || '').trim();
  if (!name) return res.status(400).json({ error: 'Informe o nome.' });
  db.prepare('UPDATE project_signatories SET name = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(name, row.id);
  res.json({ items: listProjectSignatories(row.project_id) });
});

// Desfaz a última troca de uma função: o responsável anterior volta a valer sem data de fim.
app.delete('/api/signatories/:id', authenticate, (req, res) => {
  const row = db.prepare('SELECT * FROM project_signatories WHERE id = ?').get(Number(req.params.id));
  if (!row) return res.status(404).json({ error: 'Responsável não encontrado.' });
  if (!canUserAccessProject(req.user, row.project_id)) return res.status(403).json({ error: 'Sem acesso a esta obra.' });
  if (row.valid_to) return res.status(409).json({ error: 'Só é possível desfazer a troca mais recente de cada função.' });
  const previous = db
    .prepare("SELECT * FROM project_signatories WHERE project_id = ? AND role_key = ? AND id <> ? ORDER BY COALESCE(NULLIF(valid_from, ''), '0000-00-00') DESC LIMIT 1")
    .get(row.project_id, row.role_key, row.id);
  if (!previous) return res.status(409).json({ error: 'Esta função precisa de pelo menos um responsável. Corrija o nome em vez de excluir.' });
  db.exec('BEGIN');
  try {
    db.prepare('DELETE FROM project_signatories WHERE id = ?').run(row.id);
    db.prepare("UPDATE project_signatories SET valid_to = '', updated_at = CURRENT_TIMESTAMP WHERE id = ?").run(previous.id);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    return res.status(500).json({ error: `Falha ao desfazer a troca: ${err.message}` });
  }
  res.json({ items: listProjectSignatories(row.project_id) });
});

// Clima sugerido a partir da pluviometria do dia (Módulo 7).
// 30 mm ou mais, paralisação total ou tarde impraticável = IMPRATICÁVEL; qualquer chuva = CHUVOSO; nublado = INSTÁVEL.
function suggestWeatherFromPluviometry(pluv, fallback = 'BOM') {
  if (!pluv) return fallback;
  if (pluv.work_impact === 'PARALISACAO_TOTAL' || Number(pluv.rainfall_mm) >= 30 || pluv.afternoon_weather === 'IMPRATICAVEL') {
    return 'IMPRATICAVEL';
  }
  if (Number(pluv.rainfall_mm) > 0 || String(pluv.morning_weather).includes('CHUVA') || String(pluv.afternoon_weather).includes('CHUVA')) {
    return 'CHUVOSO';
  }
  if (pluv.morning_weather === 'NUBLADO' || pluv.afternoon_weather === 'NUBLADO') return 'INSTAVEL';
  return 'BOM';
}

const getLocalPluviometry = (projectId, date) =>
  db.prepare('SELECT * FROM pluviometry WHERE project_id = ? AND record_date = ? ORDER BY id DESC LIMIT 1').get(projectId, date);

// Consulta para o RDO. Uma leitura local (inclusive 0 mm) sempre prevalece.
// Consultar uma folha não cria boletins nem altera a base de outras obras.
function getDayPluviometry(pid, date) {
  const local = getLocalPluviometry(pid, date);
  if (local || getActiveClosure(pid, monthOf(date))) return local;
  return rainStations.readingForProject(pid, date);
}

// Precipitação do dia (Módulo 7) e clima sugerido. Folha em rascunho com clima não ajustado à mão
// acompanha a pluviometria; folha finalizada mantém o clima gravado.
const withLiveWeather = (rdo) => {
  if (!rdo) return rdo;
  const pluv = getDayPluviometry(rdo.project_id, rdo.rdo_date);
  const suggested = suggestWeatherFromPluviometry(pluv, 'BOM');
  const followsPluviometry = pluv && rdo.status !== 'final' && !Number(rdo.weather_manual);
  return {
    ...rdo,
    pluviometry: pluv || null,
    weather_condition: followsPluviometry ? suggested : rdo.weather_condition,
    suggested_weather: pluv ? suggested : null,
    precipitation_mm: pluv ? Number(pluv.rainfall_mm) || 0 : null
  };
};

const withSignatories = (rdo) => (rdo ? { ...rdo, signatories: signatoriesAt(rdo.project_id, rdo.rdo_date) } : rdo);

// Efetivo, equipamentos em atividade e relação detalhada do dia. Dia paralisado: ninguém em atividade.
const withLiveResources = (rdo) => {
  if (!rdo) return rdo;
  const { resources_snapshot: _snap, ...rest } = rdo;
  const stopped = rdo.day_status === 'PARALISADO';
  const res = rdoResources(rdo);
  return {
    ...rest,
    work_force_count: stopped ? 0 : res.totals.employees,
    equipment_count: stopped ? 0 : res.totals.equipments_available,
    ...resourceSummaries(res),
    resources: res
  };
};

const withLiveRdo = (rdo) => withLiveResources(withSignatories(withLiveWeather(rdo)));

// Ao lançar ou alterar a pluviometria, regrava o clima das folhas em rascunho daquele dia que não foram ajustadas à mão.
function syncRdoWeather(projectId, date) {
  if (!projectId || !date || getActiveClosure(projectId, monthOf(date))) return;
  const pluv = getDayPluviometry(projectId, date);
  if (!pluv) return;
  const suggested = suggestWeatherFromPluviometry(pluv, 'BOM');
  const rows = db
    .prepare("SELECT * FROM rdo_records WHERE project_id = ? AND rdo_date = ? AND status <> 'final' AND COALESCE(weather_manual, 0) = 0")
    .all(projectId, date);
  for (const r of rows) {
    if (r.weather_condition === suggested) continue;
    db.prepare('UPDATE rdo_records SET weather_condition = ? WHERE id = ?').run(suggested, r.id);
    recordAutoChange(r, [{ kind: 'clima', text: `Clima ${weatherLabel(r.weather_condition)} → ${weatherLabel(suggested)} (Pluviometria: ${formatMmBr(pluv.rainfall_mm)} mm)` }]);
  }
}

// ----------------------------------------------------------------------------
// ROTINA DE ATUALIZAÇÃO DAS FOLHAS (fotos e pluviometria)
// Rascunho: atualiza na hora e guarda o que mudou para a folha mostrar. Finalizada: não muda;
// as diferenças aparecem como aviso (pending_updates). Mês fechado: nada muda.
// ----------------------------------------------------------------------------
const WEATHER_TEXT = { BOM: 'Bom', INSTAVEL: 'Instável', CHUVOSO: 'Chuvoso', IMPRATICAVEL: 'Impraticável' };
const weatherLabel = (v) => WEATHER_TEXT[v] || v || '—';
const formatMmBr = (v) => String(Math.round((Number(v) || 0) * 10) / 10).replace('.', ',');

const parseJsonList = (raw) => {
  try {
    const v = JSON.parse(raw || '[]');
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
};

// Só fotos marcadas como "Serviço executado" alimentam o RDO (evidências de ocorrência não viram serviço).
// Foto que alimenta o RDO: está em algum relatório fotográfico criado e não foi desmarcada de "Serviço executado".
// Usar só em consultas sobre a tabela photos sem apelido.
const SERVICE_PHOTO =
  'COALESCE(is_service, 1) = 1 AND EXISTS (SELECT 1 FROM photo_report_items pri JOIN photo_reports prr ON prr.id = pri.report_id WHERE pri.photo_id = photos.id AND prr.project_id = photos.project_id)';
const photoServicesFor = (projectId, date) => {
  const set = new Set();
  db.prepare(`SELECT title, description FROM photos WHERE project_id = ? AND taken_at = ? AND ${SERVICE_PHOTO} ORDER BY id ASC`)
    .all(Number(projectId), date)
    .forEach((p) => {
      const t = photoServiceText(p);
      if (t) set.add(t);
    });
  return [...set];
};

function recordAutoChange(rdo, changes) {
  if (!changes.length) return;
  const at = new Date().toISOString();
  const list = [...parseJsonList(rdo.auto_changes), ...changes.map((c) => ({ ...c, at }))].slice(-30);
  db.prepare('UPDATE rdo_records SET auto_changes = ? WHERE id = ?').run(JSON.stringify(list), rdo.id);
  logRdoHistory(rdo.id, { name: 'Atualização automática' }, 'ATUALIZADO_AUTO', changes.map((c) => c.text).join(' · '));
}

function syncRdoFromPhotos(projectId, date) {
  if (!projectId || !date) return;
  const pid = Number(projectId);
  if (getActiveClosure(pid, monthOf(date))) return;
  const rdo = db.prepare("SELECT * FROM rdo_records WHERE project_id = ? AND rdo_date = ? AND status <> 'final'").get(pid, date);
  if (!rdo) return;
  const current = photoServicesFor(pid, date);
  const currentSet = new Set(current);
  const previous = parseJsonList(rdo.photo_services).map(normServiceText);
  let lines = parseServiceLines(rdo.services_developed);
  const inLines = new Set(lines.map(normServiceText).filter(Boolean));
  const changes = [];
  // Serviço que só vinha de uma foto que saiu (ou mudou de título/data) sai da folha.
  for (const old of previous) {
    if (!currentSet.has(old) && inLines.has(old)) {
      lines = lines.filter((line) => normServiceText(line) !== old);
      inLines.delete(old);
      changes.push({ kind: 'servico_removido', text: `Serviço retirado (sem foto no dia): ${old}` });
    }
  }
  for (const sv of current) {
    if (inLines.has(sv)) continue;
    const free = lines.findIndex((line) => !String(line || '').trim());
    if (free >= 0) lines[free] = sv;
    else lines.push(sv);
    inLines.add(sv);
    changes.push({ kind: 'servico', text: `Serviço novo das fotos: ${sv}` });
  }
  db.prepare('UPDATE rdo_records SET services_developed = ?, photo_services = ? WHERE id = ?').run(JSON.stringify(lines), JSON.stringify(current), rdo.id);
  recordAutoChange(rdo, changes);
  // O laudo das fotos de serviço acompanha o título: vai para as observações da folha.
  syncRdoReportLaudos(pid, date);
}

// Lista salva pela tela x serviços das fotos: o que saiu das fotos desde a base sai da lista; o que entrou, entra.
function mergePhotoServices(lines, base, current) {
  const baseSet = new Set(base.map(normServiceText).filter(Boolean));
  const currentSet = new Set(current.map(normServiceText).filter(Boolean));
  let out = lines.filter((line) => {
    const key = normServiceText(line);
    return !(key && baseSet.has(key) && !currentSet.has(key));
  });
  const inLines = new Set(out.map(normServiceText).filter(Boolean));
  for (const sv of currentSet) {
    if (baseSet.has(sv) || inLines.has(sv)) continue;
    const free = out.findIndex((line) => !String(line || '').trim());
    if (free >= 0) out[free] = sv;
    else out.push(sv);
    inLines.add(sv);
  }
  return out;
}

// Diferenças entre a folha finalizada e as fontes de hoje (fotos e pluviometria).
function pendingUpdatesFor(rdo) {
  if (!rdo || rdo.status !== 'final') return [];
  const dismissed = new Set(parseJsonList(rdo.updates_dismissed).map(String));
  const lines = new Set(parseServiceLines(rdo.services_developed).map(normServiceText).filter(Boolean));
  const nowPhotos = photoServicesFor(rdo.project_id, rdo.rdo_date);
  const nowSet = new Set(nowPhotos);
  const items = nowPhotos
    .filter((sv) => !lines.has(sv))
    .map((sv) => ({ key: `servico:${sv}`, kind: 'servico', text: `Serviço novo das fotos: ${sv}`, value: sv }));
  // Serviço que veio de uma foto que mudou de título, saiu do dia ou deixou de ser serviço.
  parseJsonList(rdo.photo_services)
    .map(normServiceText)
    .filter((sv) => sv && !nowSet.has(sv) && lines.has(sv))
    .forEach((sv) =>
      items.push({ key: `servico_removido:${sv}`, kind: 'servico_removido', text: `Serviço sem foto no dia (título mudou ou foto saiu): ${sv}`, value: sv })
    );
  const pluv = getDayPluviometry(rdo.project_id, rdo.rdo_date);
  if (pluv && !Number(rdo.weather_manual)) {
    const suggested = suggestWeatherFromPluviometry(pluv, 'BOM');
    if (suggested !== rdo.weather_condition) {
      items.push({
        key: `clima:${suggested}`,
        kind: 'clima',
        text: `Pluviometria indica ${weatherLabel(suggested)} (${formatMmBr(pluv.rainfall_mm)} mm); a folha foi finalizada com ${weatherLabel(rdo.weather_condition)}`,
        value: suggested
      });
    }
  }
  // Relatórios fotográficos ligados ao dia mudaram depois da finalização (novo relatório, laudo editado...).
  const laudosNow = reportLaudosFor(rdo.project_id, rdo.rdo_date);
  if (laudosSignature(laudosNow) !== laudosSignature(rdo.report_laudos)) {
    const hash = crypto.createHash('sha1').update(laudosSignature(laudosNow)).digest('hex').slice(0, 10);
    const names = laudosNow.map((r) => (isDayPhotosEntry(r) ? 'fotos do dia' : `"${r.title}"`)).join(', ');
    items.push({
      key: `laudos:${hash}`,
      kind: 'laudos',
      text: laudosNow.length
        ? `Laudos das fotos do dia mudaram (${names})`
        : 'Os laudos das fotos e relatórios fotográficos deste dia foram retirados',
      value: laudosNow
    });
  }
  // Movimentações registradas depois da finalização: a folha mantém a relação emitida e avisa.
  const frozen = parseResourcesSnapshot(rdo);
  if (frozen) {
    const live = resMov.resourcesAt(db, rdo.project_id, rdo.rdo_date);
    const sigLive = resMov.resourcesSignature(live);
    if (resMov.resourcesSignature(frozen) !== sigLive) {
      const hash = crypto.createHash('sha1').update(sigLive).digest('hex').slice(0, 10);
      items.push({
        key: `recursos:${hash}`,
        kind: 'recursos',
        text: `Funcionários/equipamentos do dia mudaram depois da finalização (agora: ${live.totals.employees} funcionário(s), ${live.totals.equipments} equipamento(s)); a folha mantém os números emitidos`,
        value: null
      });
    }
  }
  return items.filter((item) => !dismissed.has(item.key));
}

// Regrava o efetivo de todas as folhas das obras afetadas sempre que o quadro de funcionários muda,
// para que exportações, backups e qualquer leitura direta do banco também fiquem atualizados.
function syncRdoWorkForce(projectIds) {
  const ids = [...new Set(projectIds.filter(Boolean).map(Number))];
  if (ids.length === 0) return;
  const update = db.prepare('UPDATE rdo_records SET work_force_count = ? WHERE id = ?');
  for (const pid of ids) {
    // Folha finalizada com relação congelada não muda; meses fechados usam a cópia da emissão.
    const rows = db.prepare('SELECT id, rdo_date, status, resources_snapshot, day_status FROM rdo_records WHERE project_id = ?').all(pid);
    for (const r of rows) {
      if (parseResourcesSnapshot(r)) continue;
      update.run(r.day_status === 'PARALISADO' ? 0 : countActiveEmployees(pid, r.rdo_date), r.id);
    }
  }
}

// ----------------------------------------------------------------------------
// SITUAÇÃO DO DIA E FERIADOS
// ----------------------------------------------------------------------------
const DAY_STATUSES = ['TRABALHADO', 'PARCIAL', 'PARALISADO'];
const STOPPAGE_REASONS = ['CHUVA', 'FERIADO', 'MANUTENCAO', 'FALTA_MATERIAL', 'LIBERACAO_FISCALIZACAO', 'OUTRO'];

function easterSunday(year) {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return new Date(Date.UTC(year, month - 1, day));
}

// Feriados nacionais (fixos + Sexta-feira Santa). Usado só como sugestão de dia paralisado.
function nationalHoliday(iso) {
  const fixed = {
    '01-01': 'Confraternização Universal',
    '04-21': 'Tiradentes',
    '05-01': 'Dia do Trabalho',
    '09-07': 'Independência do Brasil',
    '10-12': 'Nossa Senhora Aparecida',
    '11-02': 'Finados',
    '11-15': 'Proclamação da República',
    '11-20': 'Dia da Consciência Negra',
    '12-25': 'Natal'
  };
  const md = String(iso).slice(5, 10);
  if (fixed[md]) return fixed[md];
  const year = Number(String(iso).slice(0, 4));
  const goodFriday = easterSunday(year);
  goodFriday.setUTCDate(goodFriday.getUTCDate() - 2);
  if (goodFriday.toISOString().slice(0, 10) === iso) return 'Sexta-feira Santa';
  return null;
}

const holidayDefaults = (date) => {
  const holiday = nationalHoliday(date);
  return holiday
    ? { day_status: 'PARALISADO', stoppage_reason: 'FERIADO', stoppage_detail: holiday }
    : { day_status: 'TRABALHADO', stoppage_reason: '', stoppage_detail: '' };
};

function validIsoDate(value) {
  if (!value) return true;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T12:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function normalizeActivitySchedule(body = {}) {
  const activity = String(body.activity || '').trim();
  const days = Array.isArray(body.days_of_week) ? [...new Set(body.days_of_week.map(Number))].sort() : null;
  const validFrom = String(body.valid_from || '').trim();
  const validTo = String(body.valid_to || '').trim();
  if (!activity || activity.length > 160) return { error: 'Informe a atividade (máximo de 160 caracteres).' };
  if (!days || days.some((day) => !Number.isInteger(day) || day < 0 || day > 6)) {
    return { error: 'Selecione pelo menos um dia da semana válido.' };
  }
  if (!validIsoDate(validFrom) || !validIsoDate(validTo)) return { error: 'Informe datas válidas no formato AAAA-MM-DD.' };
  if (validFrom && validTo && validFrom > validTo) return { error: 'A data inicial deve ser anterior ou igual à data final.' };
  return {
    activity,
    days,
    appliesToHolidays: body.applies_to_holidays ? 1 : 0,
    validFrom,
    validTo,
    active: body.active === undefined ? 1 : body.active ? 1 : 0
  };
}

const parseRecurringSuggestions = (raw) => {
  try {
    const values = Array.isArray(raw) ? raw : JSON.parse(raw || '[]');
    return Array.isArray(values) ? values.filter((item) => item && Number.isInteger(Number(item.id)) && String(item.activity || '').trim()) : [];
  } catch {
    return [];
  }
};

function recurringActivitiesForDate(projectId, date) {
  const weekday = new Date(`${date}T12:00:00Z`).getUTCDay();
  const holiday = Boolean(nationalHoliday(date));
  return db.prepare(`
    SELECT id, activity, days_of_week, applies_to_holidays, valid_from, valid_to
    FROM rdo_recurring_activities
    WHERE project_id = ? AND active = 1
      AND (valid_from = '' OR valid_from <= ?)
      AND (valid_to = '' OR valid_to >= ?)
    ORDER BY activity COLLATE NOCASE, id
  `).all(Number(projectId), date, date).filter((row) => {
    let days = [];
    try { days = JSON.parse(row.days_of_week || '[]'); } catch { days = []; }
    return days.includes(weekday) || (holiday && Number(row.applies_to_holidays));
  }).map((row) => ({ id: Number(row.id), activity: row.activity }));
}

app.get('/api/rdo/recurring-activities', authenticate, (req, res) => {
  const projectId = Number(req.query.projectId);
  if (!projectId) return res.status(400).json({ error: 'Informe a obra.' });
  if (!canUserAccessProject(req.user, projectId)) return res.status(403).json({ error: 'Sem acesso a esta obra.' });
  const items = db.prepare(`
    SELECT id, project_id, activity, days_of_week, applies_to_holidays, valid_from, valid_to, active
    FROM rdo_recurring_activities WHERE project_id = ? ORDER BY active DESC, activity COLLATE NOCASE, id
  `).all(projectId).map((row) => {
    let days = [];
    try { days = JSON.parse(row.days_of_week || '[]'); } catch { days = []; }
    return { ...row, days_of_week: days, applies_to_holidays: Boolean(row.applies_to_holidays), active: Boolean(row.active) };
  });
  res.json(items);
});

app.post('/api/rdo/recurring-activities', authenticate, (req, res) => {
  const projectId = Number(req.body?.project_id);
  if (!projectId) return res.status(400).json({ error: 'Informe a obra.' });
  if (!can(req, 'RDO', 'edit')) return res.status(403).json({ error: 'Seu perfil não permite gerenciar atividades recorrentes do RDO.' });
  if (!canUserAccessProject(req.user, projectId)) return res.status(403).json({ error: 'Sem acesso a esta obra.' });
  const item = normalizeActivitySchedule(req.body);
  if (item.error) return res.status(400).json({ error: item.error });
  const result = db.prepare(`
    INSERT INTO rdo_recurring_activities (project_id, activity, days_of_week, applies_to_holidays, valid_from, valid_to, active, created_by)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(projectId, item.activity, JSON.stringify(item.days), item.appliesToHolidays, item.validFrom, item.validTo, item.active, req.user.id);
  res.status(201).json({ id: Number(result.lastInsertRowid), project_id: projectId, activity: item.activity, days_of_week: item.days, applies_to_holidays: Boolean(item.appliesToHolidays), valid_from: item.validFrom, valid_to: item.validTo, active: Boolean(item.active) });
});

app.put('/api/rdo/recurring-activities/:id', authenticate, (req, res) => {
  if (!can(req, 'RDO', 'edit')) return res.status(403).json({ error: 'Seu perfil não permite gerenciar atividades recorrentes do RDO.' });
  const id = Number(req.params.id);
  const existing = db.prepare('SELECT * FROM rdo_recurring_activities WHERE id = ?').get(id);
  if (!existing) return res.status(404).json({ error: 'Atividade recorrente não encontrada.' });
  if (!canUserAccessProject(req.user, existing.project_id)) return res.status(403).json({ error: 'Sem acesso a esta obra.' });
  const item = normalizeActivitySchedule(req.body);
  if (item.error) return res.status(400).json({ error: item.error });
  db.prepare(`
    UPDATE rdo_recurring_activities
    SET activity = ?, days_of_week = ?, applies_to_holidays = ?, valid_from = ?, valid_to = ?, active = ?, updated_at = CURRENT_TIMESTAMP
    WHERE id = ?
  `).run(item.activity, JSON.stringify(item.days), item.appliesToHolidays, item.validFrom, item.validTo, item.active, id);
  res.json({ id, project_id: Number(existing.project_id), activity: item.activity, days_of_week: item.days, applies_to_holidays: Boolean(item.appliesToHolidays), valid_from: item.validFrom, valid_to: item.validTo, active: Boolean(item.active) });
});

app.delete('/api/rdo/recurring-activities/:id', authenticate, (req, res) => {
  if (!can(req, 'RDO', 'edit')) return res.status(403).json({ error: 'Seu perfil não permite gerenciar atividades recorrentes do RDO.' });
  const id = Number(req.params.id);
  const existing = db.prepare('SELECT project_id FROM rdo_recurring_activities WHERE id = ?').get(id);
  if (!existing) return res.status(404).json({ error: 'Atividade recorrente não encontrada.' });
  if (!canUserAccessProject(req.user, existing.project_id)) return res.status(403).json({ error: 'Sem acesso a esta obra.' });
  db.prepare('DELETE FROM rdo_recurring_activities WHERE id = ?').run(id);
  res.json({ success: true });
});

// Aplicar uma regra recorrente em folhas que já existem (com prévia). Nunca cria folha nova
// e nunca mexe em mês fechado. mode: 'include' (direto nos serviços) ou 'suggest' (sugestão pendente).
const parseIdList = (raw) => {
  try {
    const v = Array.isArray(raw) ? raw : JSON.parse(raw || '[]');
    return Array.isArray(v) ? v.map(Number).filter(Number.isInteger) : [];
  } catch {
    return [];
  }
};

const parseServiceLines = (raw) => {
  try {
    const v = JSON.parse(raw || '[]');
    return Array.isArray(v) ? v.map((x) => String(x ?? '')) : [];
  } catch {
    return [];
  }
};

const normServiceText = (v) => String(v || '').trim().replace(/\s+/g, ' ').toUpperCase();
// Texto da linha de serviço que vem da foto (2026-12-22, pedido do cesar na folha 22):
// o laudo / observação técnica da foto; sem laudo, o título.
const photoServiceText = (ph) => normServiceText(String(ph?.description || '').trim() ? ph.description : ph?.title);

function ruleAppliesOn(rule, date) {
  if (rule.valid_from && date < rule.valid_from) return false;
  if (rule.valid_to && date > rule.valid_to) return false;
  let days = [];
  try { days = JSON.parse(rule.days_of_week || '[]'); } catch { days = []; }
  const weekday = new Date(`${date}T12:00:00Z`).getUTCDay();
  return days.includes(weekday) || (Boolean(nationalHoliday(date)) && Boolean(Number(rule.applies_to_holidays)));
}

function planRecurringApply(rule, { from, to, mode, includeFinal }) {
  const rows = db
    .prepare('SELECT id, rdo_date, folio_number, status, services_developed, recurring_suggestions, recurring_ignored FROM rdo_records WHERE project_id = ? AND rdo_date >= ? AND rdo_date <= ? ORDER BY rdo_date')
    .all(Number(rule.project_id), from, to);
  const key = normServiceText(rule.activity);
  const groups = { apply: [], final_skipped: [], already: [], pending: [], ignored: [], closed: [] };
  for (const r of rows) {
    if (!ruleAppliesOn(rule, r.rdo_date)) continue;
    if (getActiveClosure(rule.project_id, monthOf(r.rdo_date))) { groups.closed.push(r); continue; }
    if (parseServiceLines(r.services_developed).some((line) => normServiceText(line) === key)) { groups.already.push(r); continue; }
    if (parseIdList(r.recurring_ignored).includes(Number(rule.id))) { groups.ignored.push(r); continue; }
    const isPending = parseRecurringSuggestions(r.recurring_suggestions).some((sg) => Number(sg.id) === Number(rule.id));
    if (mode === 'suggest' && isPending) { groups.pending.push(r); continue; }
    if (r.status === 'final' && (!includeFinal || mode === 'suggest')) { groups.final_skipped.push(r); continue; }
    groups.apply.push(r);
  }
  return groups;
}

function readApplyRequest(req, res) {
  const id = Number(req.params.id);
  const rule = db.prepare('SELECT * FROM rdo_recurring_activities WHERE id = ?').get(id);
  if (!rule) { res.status(404).json({ error: 'Atividade recorrente não encontrada.' }); return null; }
  if (!canUserAccessProject(req.user, rule.project_id)) { res.status(403).json({ error: 'Sem acesso a esta obra.' }); return null; }
  if (!can(req, 'RDO', 'edit')) { res.status(403).json({ error: 'Seu perfil não permite alterar RDO.' }); return null; }
  const from = String(req.body?.from || rule.valid_from || '').trim();
  const to = String(req.body?.to || rule.valid_to || new Date().toISOString().slice(0, 10)).trim();
  if (!from || !validIsoDate(from) || !validIsoDate(to)) { res.status(400).json({ error: 'Informe o período (datas válidas).' }); return null; }
  if (from > to) { res.status(400).json({ error: 'A data inicial deve ser anterior ou igual à data final.' }); return null; }
  const mode = req.body?.mode === 'suggest' ? 'suggest' : 'include';
  const includeFinal = Boolean(req.body?.include_final);
  if (includeFinal && mode === 'include' && !can(req, 'RDO', 'reopen')) {
    res.status(403).json({ error: 'Somente Engenheiro ou Administrador pode aplicar em folhas finalizadas.' });
    return null;
  }
  return { rule, from, to, mode, includeFinal };
}

const summarizePlan = (groups) => {
  const pick = (list) => list.map((r) => ({ id: r.id, rdo_date: r.rdo_date, folio_number: r.folio_number, status: r.status }));
  return Object.fromEntries(Object.entries(groups).map(([k, list]) => [k, pick(list)]));
};

app.post('/api/rdo/recurring-activities/:id/apply-preview', authenticate, (req, res) => {
  const input = readApplyRequest(req, res);
  if (!input) return;
  const groups = planRecurringApply(input.rule, input);
  res.json({ from: input.from, to: input.to, mode: input.mode, include_final: input.includeFinal, ...summarizePlan(groups) });
});

app.post('/api/rdo/recurring-activities/:id/apply', authenticate, (req, res) => {
  const input = readApplyRequest(req, res);
  if (!input) return;
  const { rule, mode } = input;
  const groups = planRecurringApply(rule, input);
  const suggestion = { id: Number(rule.id), activity: rule.activity };
  const note = `Atividade recorrente "${rule.activity}" aplicada ${mode === 'include' ? 'nos serviços' : 'como sugestão'}`;
  db.exec('BEGIN');
  try {
    for (const r of groups.apply) {
      const suggestions = parseRecurringSuggestions(r.recurring_suggestions).filter((sg) => Number(sg.id) !== Number(rule.id));
      if (mode === 'include') {
        const lines = parseServiceLines(r.services_developed);
        const free = lines.findIndex((line) => !line.trim());
        if (free >= 0) lines[free] = rule.activity;
        else lines.push(rule.activity);
        db.prepare('UPDATE rdo_records SET services_developed = ?, recurring_suggestions = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?')
          .run(JSON.stringify(lines), JSON.stringify(suggestions), r.id);
      } else {
        db.prepare('UPDATE rdo_records SET recurring_suggestions = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?')
          .run(JSON.stringify([...suggestions, suggestion]), r.id);
      }
      logRdoHistory(r.id, req.user, 'RECORRENTE_APLICADA', note);
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    return res.status(500).json({ error: `Falha ao aplicar a atividade: ${err.message}` });
  }
  res.json({ applied: groups.apply.length, ...summarizePlan(groups) });
});

// ----------------------------------------------------------------------------
// FECHAMENTO DO MÊS (cópia congelada da emissão)
// Mês fechado: as folhas e a reimpressão usam a cópia gravada, e nada do mês pode ser alterado
// até um Engenheiro/Administrador reabrir o mês com motivo. Cada nova emissão é uma revisão.
// ----------------------------------------------------------------------------
const isMonth = (v) => /^\d{4}-(0[1-9]|1[0-2])$/.test(String(v || ''));
const monthOf = (date) => String(date || '').slice(0, 7);
const monthDays = (month) => {
  const [y, m] = month.split('-').map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return Array.from({ length: last }, (_, i) => `${month}-${String(i + 1).padStart(2, '0')}`);
};

const getActiveClosure = (projectId, month) =>
  db
    .prepare("SELECT * FROM rdo_month_closures WHERE project_id = ? AND month = ? AND status = 'CLOSED' ORDER BY revision DESC LIMIT 1")
    .get(Number(projectId), month);

const closureMeta = (c) =>
  c
    ? {
        id: c.id,
        month: c.month,
        revision: c.revision,
        status: c.status,
        retroactive: Boolean(c.retroactive),
        closed_by: c.closed_by,
        closed_at: c.closed_at,
        reopened_by: c.reopened_by,
        reopened_at: c.reopened_at,
        reopen_reason: c.reopen_reason
      }
    : null;

const parseSnapshot = (c) => {
  try {
    return JSON.parse(c.snapshot || '{}');
  } catch {
    return {};
  }
};

// Folha de mês fechado: devolve a versão gravada na emissão (com o cabeçalho daquela data).
function applyClosure(rdo) {
  if (!rdo) return rdo;
  const closure = getActiveClosure(rdo.project_id, monthOf(rdo.rdo_date));
  if (!closure) return { ...rdo, month_closure: null };
  const snap = parseSnapshot(closure);
  const frozen = (snap.rdos || []).find((r) => r.rdo_date === rdo.rdo_date);
  return { ...(frozen || rdo), settings: snap.settings || rdo.settings, month_closure: closureMeta(closure) };
}

const readRdo = (rdo) => {
  const result = applyClosure(withLiveRdo(rdo));
  if (!result) return result;
  const open = !result.month_closure;
  return {
    ...result,
    recurring_suggestions: parseRecurringSuggestions(result.recurring_suggestions),
    // Atividades recorrentes que valem para o dia e as descartadas: a folha pode rever a escolha depois.
    recurring_for_day: recurringActivitiesForDate(result.project_id, result.rdo_date),
    recurring_ignored: parseIdList(rdo.recurring_ignored),
    report_laudos: parseReportLaudos(result.report_laudos),
    report_laudos_text: reportLaudosText(result.report_laudos),
    auto_changes: open && result.status !== 'final' ? parseJsonList(rdo.auto_changes) : [],
    pending_updates: open ? pendingUpdatesFor(rdo) : []
  };
};

// Numeração da folha: reinicia em 1 a cada mês, na ordem das datas. Mês fechado mantém a numeração da emissão.
function renumberRdoMonth(projectId, month) {
  const pid = Number(projectId);
  if (!pid || !isMonth(month) || getActiveClosure(pid, month)) return;
  const rows = db
    .prepare('SELECT id, folio_number FROM rdo_records WHERE project_id = ? AND substr(rdo_date, 1, 7) = ? ORDER BY rdo_date ASC, id ASC')
    .all(pid, month);
  const update = db.prepare('UPDATE rdo_records SET folio_number = ? WHERE id = ?');
  rows.forEach((r, i) => {
    if (Number(r.folio_number) !== i + 1) update.run(i + 1, r.id);
  });
}

// Número que a folha de uma data teria (folha ainda não criada): folhas do mês com data anterior + 1.
const folioForDate = (projectId, date) =>
  (db
    .prepare('SELECT COUNT(*) AS n FROM rdo_records WHERE project_id = ? AND substr(rdo_date, 1, 7) = ? AND rdo_date < ?')
    .get(Number(projectId), monthOf(date), date)?.n || 0) + 1;

// Migração única ao iniciar: renumera todos os meses abertos pela regra mensal.
try {
  const months = db.prepare('SELECT DISTINCT project_id, substr(rdo_date, 1, 7) AS month FROM rdo_records').all();
  for (const m of months) renumberRdoMonth(m.project_id, m.month);
} catch (err) {
  console.warn('Aviso: não foi possível renumerar as folhas do RDO por mês.', err.message);
}

const closedMonthError = (projectId, date) => {
  const c = getActiveClosure(projectId, monthOf(date));
  if (!c) return null;
  const [y, m] = c.month.split('-');
  return `O mês ${m}/${y} está fechado (emissão Rev. ${String(c.revision).padStart(2, '0')}). Reabra o mês no Fechamento do mês para alterar.`;
};

function buildMonthSnapshot(projectId, month, signatoriesOverride = null) {
  const pid = Number(projectId);
  const settings = db.prepare('SELECT * FROM report_settings WHERE id = 1').get() || {};
  const project = db.prepare('SELECT id, code, name, address, city, state FROM projects WHERE id = ?').get(pid);
  const rows = db
    .prepare("SELECT r.*, p.name as project_name, p.code as project_code FROM rdo_records r JOIN projects p ON p.id = r.project_id WHERE r.project_id = ? AND substr(r.rdo_date, 1, 7) = ? ORDER BY r.rdo_date ASC")
    .all(pid, month);
  const rdos = rows.map((r) => {
    const live = withLiveRdo(r);
    const pluviometry = getDayPluviometry(pid, r.rdo_date) || null;
    const signatories = signatoriesOverride
      ? { ...live.signatories, ...Object.fromEntries(Object.entries(signatoriesOverride).filter(([, v]) => String(v || '').trim())) }
      : live.signatories;
    return { ...live, pluviometry, signatories };
  });
  const photos = db
    .prepare(`
      SELECT ph.*, p.name as project_name, p.code as project_code, u.name as author_name
      FROM photos ph
      JOIN projects p ON p.id = ph.project_id
      LEFT JOIN users u ON u.id = ph.user_id
      WHERE ph.project_id = ? AND substr(ph.taken_at, 1, 7) = ? AND COALESCE(ph.in_report, 1) = 1
      ORDER BY ph.taken_at ASC, ph.id ASC
    `)
    .all(pid, month);
  // Relatório EQUIPAMENTOS E MÁQUINAS do mês, calculado pelas movimentações no momento da emissão.
  return { version: 2, month, project, settings, rdos, photos, generated_at: new Date().toISOString() };
}

function monthChecklist(projectId, month) {
  const pid = Number(projectId);
  const days = monthDays(month);
  const rdos = db.prepare('SELECT * FROM rdo_records WHERE project_id = ? AND substr(rdo_date, 1, 7) = ?').all(pid, month);
  const byDate = new Map(rdos.map((r) => [r.rdo_date, r]));
  const rainByDate = new Map(days.map(date => [date, getDayPluviometry(pid, date)]));
  const missingRdo = days.filter((d) => !byDate.has(d));
  const missingPrecipitation = days.filter((d) => !rainByDate.get(d));
  const drafts = rdos.filter((r) => r.status !== 'final').map((r) => r.rdo_date).sort();
  const missingSignatories = [];
  for (const d of days) {
    const sig = signatoriesAt(pid, d);
    for (const role of SIGNATORY_ROLES) {
      if (role.key !== 'REPRESENTATIVE' && !sig[role.key]) missingSignatories.push({ date: d, role: role.label });
    }
  }
  const photosCount = db.prepare('SELECT COUNT(*) as c FROM photos WHERE project_id = ? AND substr(taken_at, 1, 7) = ? AND COALESCE(in_report, 1) = 1').get(pid, month).c;

  const live = rdos.map((r) => withLiveRdo(r));
  const weatherCounts = { BOM: 0, INSTAVEL: 0, CHUVOSO: 0, IMPRATICAVEL: 0 };
  const dayStatusCounts = { TRABALHADO: 0, PARCIAL: 0, PARALISADO: 0 };
  let totalMm = 0;
  let wfSum = 0;
  let wfDays = 0;
  let eqSum = 0;
  for (const r of live) {
    if (weatherCounts[r.weather_condition] !== undefined) weatherCounts[r.weather_condition]++;
    const st = DAY_STATUSES.includes(r.day_status) ? r.day_status : 'TRABALHADO';
    dayStatusCounts[st]++;
    if (st !== 'PARALISADO') {
      wfSum += Number(r.work_force_count) || 0;
      eqSum += Number(r.equipment_count) || 0;
      wfDays++;
    }
  }
  for (const d of days) {
    const pl = rainByDate.get(d);
    if (pl) totalMm += Number(pl.rainfall_mm) || 0;
  }
  const signatoriesAtEnd = signatoriesAt(pid, days[days.length - 1]);
  // Folhas finalizadas cuja relação congelada difere das movimentações atuais (aviso, não bloqueia).
  const resourcesOutdated = rdos
    .filter((r) => parseResourcesSnapshot(r) && pendingUpdatesFor(r).some((it) => it.kind === 'recursos'))
    .map((r) => r.rdo_date)
    .sort();
  const finalWithoutResources = rdos.filter((r) => r.status === 'final' && !parseResourcesSnapshot(r)).map((r) => r.rdo_date).sort();

  return {
    month,
    days: days.length,
    rdo_count: rdos.length,
    missing_rdo: missingRdo,
    missing_precipitation: missingPrecipitation,
    drafts,
    missing_signatories: missingSignatories.slice(0, 20),
    missing_signatories_count: missingSignatories.length,
    photos_count: photosCount,
    can_close: missingRdo.length === 0 && missingPrecipitation.length === 0 && missingSignatories.length === 0,
    resources_outdated: resourcesOutdated,
    final_without_resources: finalWithoutResources,
    summary: {
      precipitation_mm: Number(totalMm.toFixed(1)),
      weather: weatherCounts,
      day_status: dayStatusCounts,
      avg_work_force: wfDays ? Math.round(wfSum / wfDays) : 0,
      avg_equipment: wfDays ? Math.round(eqSum / wfDays) : 0,
      signatories: signatoriesAtEnd
    }
  };
}

const listClosures = (projectId) =>
  db
    .prepare('SELECT * FROM rdo_month_closures WHERE project_id = ? ORDER BY month DESC, revision DESC')
    .all(Number(projectId))
    .map(closureMeta);

app.get('/api/rdo/months', authenticate, (req, res) => {
  const pid = Number(req.query.projectId);
  const month = String(req.query.month || '');
  if (!pid || !isMonth(month)) return res.status(400).json({ error: 'Informe a obra e o mês (AAAA-MM).' });
  if (!canUserAccessProject(req.user, pid)) return res.status(403).json({ error: 'Sem acesso a esta obra.' });
  res.json({
    ...monthChecklist(pid, month),
    closure: closureMeta(getActiveClosure(pid, month)),
    history: listClosures(pid)
  });
});

app.get('/api/rdo/months/:id/snapshot', authenticate, (req, res) => {
  const c = db.prepare('SELECT * FROM rdo_month_closures WHERE id = ?').get(Number(req.params.id));
  if (!c) return res.status(404).json({ error: 'Emissão não encontrada.' });
  if (!canUserAccessProject(req.user, c.project_id)) return res.status(403).json({ error: 'Sem acesso a esta obra.' });
  res.json({ ...closureMeta(c), snapshot: parseSnapshot(c) });
});

// Relatórios mensais dos módulos Funcionários e Equipamentos (independentes do RDO): calculados
// a partir do histórico de movimentações da obra no mês. Ver = ver o módulo (permissions.js).
function moduleReportRoute(resourceType) {
  return (req, res) => {
    const pid = Number(req.query.projectId);
    const month = String(req.query.month || '');
    if (!pid || !isMonth(month)) return res.status(400).json({ error: 'Informe a obra e o mês (AAAA-MM).' });
    if (!canUserAccessProject(req.user, pid)) return res.status(403).json({ error: 'Sem acesso a esta obra.' });
    const settings = db.prepare('SELECT * FROM report_settings WHERE id = 1').get() || {};
    const project = db.prepare('SELECT id, code, name, address, city, state FROM projects WHERE id = ?').get(pid);
    if (!project) return res.status(404).json({ error: 'Obra não encontrada.' });
    res.json({
      report: resMov.resourceMonthReport(db, resourceType, pid, month),
      settings: { ...settings, resource_report_banners: undefined },
      banner: resolveResourceBanner(settings, resourceType),
      project
    });
  };
}
app.get('/api/equipments/report', authenticate, moduleReportRoute('EQUIPMENT'));
app.get('/api/employees/report', authenticate, moduleReportRoute('EMPLOYEE'));

function insertClosure(pid, month, user, snapshot, retroactive) {
  const prev = db.prepare('SELECT MAX(revision) as r FROM rdo_month_closures WHERE project_id = ? AND month = ?').get(pid, month);
  const revision = prev && prev.r !== null && prev.r !== undefined ? prev.r + 1 : 0;
  const info = db
    .prepare('INSERT INTO rdo_month_closures (project_id, month, revision, status, retroactive, snapshot, closed_by, closed_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run(pid, month, revision, 'CLOSED', retroactive ? 1 : 0, JSON.stringify(snapshot), user.name || '', new Date().toISOString());
  return db.prepare('SELECT * FROM rdo_month_closures WHERE id = ?').get(Number(info.lastInsertRowid));
}

// Fechar e emitir: exige o mês completo, finaliza as folhas em rascunho e grava a cópia.
app.post('/api/rdo/months/close', authenticate, (req, res) => {
  const pid = Number(req.body.project_id);
  const month = String(req.body.month || '');
  if (!pid || !isMonth(month)) return res.status(400).json({ error: 'Informe a obra e o mês (AAAA-MM).' });
  if (!canUserAccessProject(req.user, pid)) return res.status(403).json({ error: 'Sem acesso a esta obra.' });
  if (!can(req, 'RDO', 'finalize')) return res.status(403).json({ error: 'Seu perfil não permite finalizar o RDO.' });
  if (getActiveClosure(pid, month)) return res.status(409).json({ error: 'Este mês já está fechado. Reabra o mês para emitir uma nova revisão.' });

  const check = monthChecklist(pid, month);
  if (!check.can_close) {
    const parts = [];
    if (check.missing_rdo.length) parts.push(`${check.missing_rdo.length} dia(s) sem RDO`);
    if (check.missing_precipitation.length) parts.push(`${check.missing_precipitation.length} dia(s) sem precipitação`);
    if (check.missing_signatories_count) parts.push('responsáveis sem nome');
    return res.status(409).json({ error: `O mês ainda não pode ser fechado: ${parts.join(', ')}.`, checklist: check });
  }

  db.exec('BEGIN');
  let closure;
  try {
    const now = new Date().toISOString();
    for (const date of check.drafts) {
      const r = db.prepare('SELECT id FROM rdo_records WHERE project_id = ? AND rdo_date = ?').get(pid, date);
      db.prepare("UPDATE rdo_records SET status = 'final', final_signature = ?, finalized_at = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?").run(req.user.name || '', now, r.id);
      logRdoHistory(r.id, req.user, 'FINALIZADO', `Fechamento do mês ${month}`);
      freezeRdoResources(r.id);
    }
    closure = insertClosure(pid, month, req.user, buildMonthSnapshot(pid, month), false);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    return res.status(500).json({ error: `Falha ao fechar o mês: ${err.message}` });
  }
  res.status(201).json({ closure: closureMeta(closure), history: listClosures(pid) });
});

// Mês entregue antes do sistema ter fechamento: grava a cópia como está hoje, com os nomes que assinaram.
app.post('/api/rdo/months/register-delivered', authenticate, (req, res) => {
  const pid = Number(req.body.project_id);
  const month = String(req.body.month || '');
  const signatories = req.body.signatories && typeof req.body.signatories === 'object' ? req.body.signatories : {};
  if (!pid || !isMonth(month)) return res.status(400).json({ error: 'Informe a obra e o mês (AAAA-MM).' });
  if (!canUserAccessProject(req.user, pid)) return res.status(403).json({ error: 'Sem acesso a esta obra.' });
  if (!can(req, 'RDO', 'finalize')) return res.status(403).json({ error: 'Seu perfil não permite finalizar o RDO.' });
  if (getActiveClosure(pid, month)) return res.status(409).json({ error: 'Este mês já está fechado.' });
  const cleanSig = {};
  for (const key of SIGNATORY_KEYS) if (signatories[key]) cleanSig[key] = String(signatories[key]).trim();
  const rdoCount = db.prepare('SELECT COUNT(*) as c FROM rdo_records WHERE project_id = ? AND substr(rdo_date, 1, 7) = ?').get(pid, month).c;
  if (!rdoCount) return res.status(400).json({ error: 'Este mês não tem folhas de RDO para registrar.' });
  const closure = insertClosure(pid, month, req.user, buildMonthSnapshot(pid, month, cleanSig), true);
  res.status(201).json({ closure: closureMeta(closure), history: listClosures(pid) });
});

// Reabrir: a emissão vigente vira histórico (substituída) e o mês volta a aceitar alterações.
app.post('/api/rdo/months/reopen', authenticate, (req, res) => {
  const pid = Number(req.body.project_id);
  const month = String(req.body.month || '');
  const reason = String(req.body.reason || '').trim();
  if (!pid || !isMonth(month)) return res.status(400).json({ error: 'Informe a obra e o mês (AAAA-MM).' });
  if (!canUserAccessProject(req.user, pid)) return res.status(403).json({ error: 'Sem acesso a esta obra.' });
  if (!can(req, 'RDO', 'reopen')) return res.status(403).json({ error: 'Seu perfil não permite reabrir o mês.' });
  if (!reason) return res.status(400).json({ error: 'Informe o motivo da reabertura do mês.' });
  const c = getActiveClosure(pid, month);
  if (!c) return res.status(409).json({ error: 'Este mês não está fechado.' });
  db.prepare("UPDATE rdo_month_closures SET status = 'SUPERSEDED', reopened_by = ?, reopened_at = ?, reopen_reason = ? WHERE id = ?").run(
    req.user.name || '',
    new Date().toISOString(),
    reason,
    c.id
  );
  res.json({ closure: null, history: listClosures(pid) });
});

app.get('/api/rdo', authenticate, (req, res) => {
  const { projectId, month, year, date, fromDate, toDate, order = 'ASC' } = req.query;
  const accessible = req.accessibleProjectIds;
  if (accessible.length === 0) return res.json([]);

  let targetIds = accessible;
  if (projectId && projectId !== 'ALL') {
    const pid = Number(projectId);
    if (!canUserAccessProject(req.user, pid)) {
      return res.status(403).json({ error: 'Sem acesso a esta obra.' });
    }
    targetIds = expandProjectTarget(req, pid);
  }

  const placeholders = targetIds.map(() => '?').join(',');
  let query = `
    SELECT r.*, p.name as project_name, p.code as project_code, u.name as author_name
    FROM rdo_records r
    JOIN projects p ON p.id = r.project_id
    LEFT JOIN users u ON u.id = r.user_id
    WHERE r.project_id IN (${placeholders})
  `;
  const params = [...targetIds];

  if (date) {
    query += ' AND r.rdo_date = ?';
    params.push(date);
  } else {
    if (fromDate) {
      query += ' AND r.rdo_date >= ?';
      params.push(fromDate);
    }
    if (toDate) {
      query += ' AND r.rdo_date <= ?';
      params.push(toDate);
    }
    if (year && year !== 'ALL') {
      query += " AND strftime('%Y', r.rdo_date) = ?";
      params.push(String(year));
    }
    if (month && month !== 'ALL') {
      query += " AND strftime('%m', r.rdo_date) = ?";
      params.push(String(month).padStart(2, '0'));
    }
  }

  const sortDirection = String(order).toUpperCase() === 'DESC' ? 'DESC' : 'ASC';
  query += ` ORDER BY r.rdo_date ${sortDirection}, r.folio_number ${sortDirection}`;
  const rows = db.prepare(query).all(...params);
  res.json(rows.map(readRdo));
});

// Folha do dia como a tela e a impressão a veem: a gravada (com fontes ao vivo) ou a prévia de folha nova.
function rdoDayView(pid, date) {

  const existing = db
    .prepare(`
      SELECT r.*, p.name as project_name, p.code as project_code
      FROM rdo_records r
      JOIN projects p ON p.id = r.project_id
      WHERE r.project_id = ? AND r.rdo_date = ?
    `)
    .get(pid, date);

  const photos = db
    .prepare(`SELECT id, title, description, weather_condition FROM photos WHERE project_id = ? AND taken_at = ? AND ${SERVICE_PHOTO} ORDER BY id ASC`)
    .all(pid, date);

  const pluv = getDayPluviometry(pid, date);

  const station = !pluv && !getActiveClosure(pid, monthOf(date)) ? rainStations.stationForDate(pid, date) : null;
  const rainStationName = station?.name || null;

  const settings = db.prepare('SELECT * FROM report_settings WHERE id = 1').get() || {};
  const project = db.prepare('SELECT id, code, name FROM projects WHERE id = ?').get(pid);

  // Extract unique upper-cased services from photos of this day
  const serviceSet = new Set();
  photos.forEach((p) => {
    const t = photoServiceText(p);
    if (t) serviceSet.add(t);
  });
  const autoServices = [...serviceSet];

  const autoWeather = suggestWeatherFromPluviometry(pluv, 'BOM');

  if (existing) {
    const out = readRdo(existing);
    // Mês fechado: pluviometria e cabeçalho vêm da cópia gravada na emissão.
    return ({
      exists: true,
      ...out,
      photos_count: photos.length,
      available_photos: photos,
      suggested_services: autoServices,
      recurring_suggestions: out.recurring_suggestions,
      rain_station_name: rainStationName,
      pluviometry: out.pluviometry || null,
      settings: out.month_closure ? out.settings : settings
    });
  }

  const dayDefaults = holidayDefaults(date);

  const nextFolio = folioForDate(pid, date);

  return {
    exists: false,
    id: null,
    project_id: pid,
    project_code: project?.code || '',
    project_name: project?.name || '',
    folio_number: nextFolio,
    rdo_date: date,
    weather_condition: autoWeather,
    weather_manual: 0,
    suggested_weather: pluv ? autoWeather : null,
    precipitation_mm: pluv ? Number(pluv.rainfall_mm) || 0 : null,
    work_code: project?.code || settings.contract_number || '',
    ...dayDefaults,
    ...withLiveResources({ project_id: pid, rdo_date: date, status: 'draft', day_status: dayDefaults.day_status }),
    id: null,
    month_closure: closureMeta(getActiveClosure(pid, monthOf(date))),
    work_force_sufficient: 1,
    representative_engineer: signatoriesAt(pid, date).REPRESENTATIVE || settings.contractor_representative || '',
    signatories: signatoriesAt(pid, date),
    representative_present: 1,
    contractor_notes: '',
    supervisor_notes: settings.regional_superintendency || 'DER/PR SUPERINTENDÊNCIA REGIONAL NOROESTE',
    fiscal_notes: '',
    services_developed: JSON.stringify(autoServices),
    recurring_suggestions: recurringActivitiesForDate(pid, date),
    recurring_for_day: recurringActivitiesForDate(pid, date),
    recurring_ignored: [],
    photos_count: photos.length,
    available_photos: photos,
    suggested_services: autoServices,
    report_laudos: reportLaudosFor(pid, date),
    report_laudos_text: reportLaudosText(reportLaudosFor(pid, date)),
    pluviometry: pluv || null,
    rain_station_name: rainStationName,
    settings,
    status: 'draft'
  };
}

// ----------------------------------------------------------------------------
// RDO PRÓPRIO DO RELATÓRIO FOTOGRÁFICO (2026-12-21, opção escolhida pelo cesar)
// "Gerar RDO" no relatório cria uma folha salva por dia com foto escolhida nele (e marcada
// "Serviço executado"): só os serviços e laudos dessas fotos, numeração do relatório (1..n por data),
// rascunho → finalizada → reaberta com motivo. Cabeçalho, efetivo e pluviometria vêm da folha diária
// (rdoDayView); ao finalizar, essa base é copiada em snapshot e a folha não muda mais.
// Rascunho acompanha as fotos sozinho; finalizada mostra o que mudou como atualização pendente.
// Mês fechado (Fechamento do mês) bloqueia gerar, editar e reabrir.
// ----------------------------------------------------------------------------

function reportSheetDays(reportId) {
  const byDay = new Map();
  for (const ph of photoReportPhotos(reportId)) {
    if (Number(ph.is_service ?? 1) !== 1 || !ph.taken_at) continue;
    if (!byDay.has(ph.taken_at)) byDay.set(ph.taken_at, []);
    byDay.get(ph.taken_at).push(ph);
  }
  const out = new Map();
  for (const [date, list] of byDay) {
    const photos = list.sort((x, y) => x.id - y.id);
    const services = [...new Set(photos.map((ph) => photoServiceText(ph)).filter(Boolean))];
    // O laudo já é o texto da linha de serviço (photoServiceText): nada a repetir nas observações.
    out.set(date, { services, photo_count: photos.length, report_laudos: [] });
  }
  return out;
}

// create = true: "Gerar RDO" (cria as folhas que faltam). false: só acompanha um relatório que já tem folhas.
function syncReportRdoSheets(reportId, { create = false } = {}) {
  const report = db.prepare('SELECT * FROM photo_reports WHERE id = ?').get(Number(reportId));
  if (!report) return;
  const sheets = db.prepare('SELECT * FROM report_rdo_sheets WHERE report_id = ?').all(report.id);
  if (!create && !sheets.length) return;
  const days = reportSheetDays(report.id);
  const byDate = new Map(sheets.map((sh) => [sh.rdo_date, sh]));
  const pid = Number(report.project_id);
  for (const [date, day] of days) {
    if (getActiveClosure(pid, monthOf(date))) continue;
    const sh = byDate.get(date);
    if (!sh) {
      db.prepare(
        `INSERT INTO report_rdo_sheets (report_id, project_id, rdo_date, services_developed, photo_services, report_laudos)
         VALUES (?, ?, ?, ?, ?, ?)`
      ).run(report.id, pid, date, JSON.stringify(day.services), JSON.stringify(day.services), JSON.stringify(day.report_laudos));
    } else if (sh.status !== 'final') {
      const lines = mergePhotoServices(parseServiceLines(sh.services_developed), parseJsonList(sh.photo_services), day.services);
      db.prepare(
        "UPDATE report_rdo_sheets SET services_developed = ?, photo_services = ?, report_laudos = ?, orphan = 0, updated_at = CURRENT_TIMESTAMP WHERE id = ?"
      ).run(JSON.stringify(lines), JSON.stringify(day.services), JSON.stringify(day.report_laudos), sh.id);
    } else if (Number(sh.orphan)) {
      db.prepare('UPDATE report_rdo_sheets SET orphan = 0 WHERE id = ?').run(sh.id);
    }
  }
  for (const sh of sheets) {
    if (days.has(sh.rdo_date) || getActiveClosure(pid, monthOf(sh.rdo_date))) continue;
    // Dia sem foto escolhida: rascunho sai; finalizada fica, marcada para conferência.
    if (sh.status === 'final') db.prepare('UPDATE report_rdo_sheets SET orphan = 1 WHERE id = ?').run(sh.id);
    else db.prepare('DELETE FROM report_rdo_sheets WHERE id = ?').run(sh.id);
  }
  db.prepare('SELECT id FROM report_rdo_sheets WHERE report_id = ? ORDER BY rdo_date ASC')
    .all(report.id)
    .forEach((row, idx) => db.prepare('UPDATE report_rdo_sheets SET folio_number = ? WHERE id = ?').run(idx + 1, row.id));
}

function syncReportSheetsOfPhoto(photoId) {
  db.prepare('SELECT DISTINCT report_id FROM photo_report_items WHERE photo_id = ?')
    .all(Number(photoId))
    .forEach((r) => syncReportRdoSheets(r.report_id));
}

function reportSheetPending(sh, day) {
  if (sh.status !== 'final') return [];
  const items = [];
  if (Number(sh.orphan) || !day) {
    items.push({ kind: 'sem_fotos', text: 'Nenhuma foto do relatório neste dia agora; a folha finalizada foi mantida' });
    return items;
  }
  const lines = new Set(parseServiceLines(sh.services_developed).map(normServiceText).filter(Boolean));
  day.services.filter((sv) => !lines.has(sv)).forEach((sv) => items.push({ kind: 'servico', text: `Serviço novo das fotos: ${sv}` }));
  parseJsonList(sh.photo_services)
    .map(normServiceText)
    .filter((sv) => sv && !day.services.includes(sv) && lines.has(sv))
    .forEach((sv) => items.push({ kind: 'servico_removido', text: `Serviço sem foto no relatório (título mudou ou foto saiu): ${sv}` }));
  if (laudosSignature(day.report_laudos) !== laudosSignature(sh.report_laudos)) items.push({ kind: 'laudos', text: 'Laudos das fotos mudaram' });
  return items;
}

const parseSnapshotJson = (raw) => {
  try {
    const v = JSON.parse(raw || '');
    return v && typeof v === 'object' ? v : null;
  } catch {
    return null;
  }
};

// Folha do relatório pronta para a tela e a impressão (mesmo formato de /api/rdo/by-date).
function reportSheetView(sh, report, total, days) {
  const frozen = sh.status === 'final' ? parseSnapshotJson(sh.snapshot) : null;
  const base = frozen || rdoDayView(sh.project_id, sh.rdo_date);
  const weather = sh.weather_condition || base.weather_condition;
  return {
    ...base,
    exists: true,
    id: sh.id,
    sheet_id: sh.id,
    daily_rdo_id: base.id || null,
    daily_folio_number: base.folio_number,
    report_id: report.id,
    report_title: report.title,
    report_total: total,
    folio_number: sh.folio_number,
    rdo_date: sh.rdo_date,
    status: sh.status,
    weather_condition: weather,
    weather_own: sh.weather_condition ? 1 : 0,
    services_developed: sh.services_developed,
    photo_services_base: parseJsonList(sh.photo_services),
    report_laudos: parseReportLaudos(sh.report_laudos),
    report_laudos_text: reportLaudosText(sh.report_laudos),
    contractor_notes: sh.contractor_notes || '',
    supervisor_notes: sh.supervisor_notes === null || sh.supervisor_notes === undefined ? base.supervisor_notes || '' : sh.supervisor_notes,
    fiscal_notes: sh.fiscal_notes || '',
    final_signature: sh.final_signature,
    finalized_at: sh.finalized_at,
    reopened_reason: sh.reopened_reason,
    orphan: Number(sh.orphan) ? 1 : 0,
    pending_updates: reportSheetPending(sh, days.get(sh.rdo_date)),
    auto_changes: [],
    recurring_suggestions: []
  };
}

function reportSheetsPayload(report) {
  const rows = db.prepare('SELECT * FROM report_rdo_sheets WHERE report_id = ? ORDER BY rdo_date ASC').all(report.id);
  const days = reportSheetDays(report.id);
  const sheets = rows.map((sh) => reportSheetView(sh, report, rows.length, days));
  const pendingDays = [...days.keys()].filter((d) => !rows.some((r) => r.rdo_date === d)).sort();
  return {
    report,
    total: rows.length,
    finalized: rows.filter((r) => r.status === 'final').length,
    days_without_sheet: pendingDays,
    sheets
  };
}

function reportForRequest(req, res, reportId) {
  const report = photoReportRow(reportId);
  if (!report) {
    res.status(404).json({ error: 'Relatório fotográfico não encontrado.' });
    return null;
  }
  if (!canUserAccessProject(req.user, report.project_id)) {
    res.status(403).json({ error: 'Sem acesso a esta obra.' });
    return null;
  }
  return report;
}

app.get('/api/rdo/report-sheets', authenticate, (req, res) => {
  const report = reportForRequest(req, res, req.query.reportId);
  if (!report) return;
  res.json(reportSheetsPayload(report));
});

app.post('/api/rdo/report-sheets/generate', authenticate, (req, res) => {
  const report = reportForRequest(req, res, req.body?.report_id);
  if (!report) return;
  if (!can(req, 'RDO', 'create')) return res.status(403).json({ error: 'Seu perfil não permite cadastrar RDO.' });
  if (!reportSheetDays(report.id).size) {
    return res.status(400).json({ error: 'O relatório não tem foto marcada como Serviço executado: não há folha para gerar.' });
  }
  syncReportRdoSheets(report.id, { create: true });
  res.json(reportSheetsPayload(photoReportRow(report.id)));
});

app.put('/api/rdo/report-sheets/:id', authenticate, (req, res) => {
  const sh = db.prepare('SELECT * FROM report_rdo_sheets WHERE id = ?').get(Number(req.params.id));
  if (!sh) return res.status(404).json({ error: 'Folha não encontrada.' });
  if (!canUserAccessProject(req.user, sh.project_id)) return res.status(403).json({ error: 'Sem acesso a esta obra.' });
  const closedError = closedMonthError(sh.project_id, sh.rdo_date);
  if (closedError) return res.status(409).json({ error: closedError });
  const body = req.body || {};
  const wanted = body.status === 'final' ? 'final' : body.status === 'draft' ? 'draft' : sh.status;

  if (sh.status === 'final') {
    if (wanted !== 'draft') return res.status(409).json({ error: 'Esta folha está FINALIZADA. Reabra a folha para fazer correções.' });
    if (!can(req, 'RDO', 'reopen')) return res.status(403).json({ error: 'Seu perfil não permite reabrir um RDO finalizado.' });
    const reason = String(body.reopened_reason || '').trim();
    if (!reason) return res.status(400).json({ error: 'Informe o motivo da reabertura da folha.' });
    db.prepare(
      "UPDATE report_rdo_sheets SET status = 'draft', reopened_reason = ?, finalized_at = '', snapshot = '', updated_at = CURRENT_TIMESTAMP WHERE id = ?"
    ).run(reason, sh.id);
    syncReportRdoSheets(sh.report_id);
  } else {
    if (wanted === 'final' && !can(req, 'RDO', 'finalize')) return res.status(403).json({ error: 'Seu perfil não permite finalizar o RDO.' });
    const services =
      body.services_developed !== undefined
        ? JSON.stringify(
            mergePhotoServices(
              parseServiceLines(Array.isArray(body.services_developed) ? JSON.stringify(body.services_developed) : body.services_developed),
              Array.isArray(body.photo_services_base) ? body.photo_services_base : parseJsonList(sh.photo_services),
              parseJsonList(sh.photo_services)
            )
          )
        : sh.services_developed;
    const text = (k, cur) => (body[k] !== undefined ? String(body[k] || '') : cur);
    db.prepare(
      `UPDATE report_rdo_sheets SET services_developed = ?, contractor_notes = ?, supervisor_notes = ?, fiscal_notes = ?,
         weather_condition = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`
    ).run(
      services,
      text('contractor_notes', sh.contractor_notes || ''),
      body.supervisor_notes !== undefined ? String(body.supervisor_notes || '') : sh.supervisor_notes,
      text('fiscal_notes', sh.fiscal_notes || ''),
      body.weather_condition !== undefined ? String(body.weather_condition || '') : sh.weather_condition || '',
      sh.id
    );
    if (wanted === 'final') {
      const base = rdoDayView(sh.project_id, sh.rdo_date);
      db.prepare(
        "UPDATE report_rdo_sheets SET status = 'final', snapshot = ?, final_signature = ?, finalized_at = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?"
      ).run(JSON.stringify(base), String(body.final_signature || req.user.name || ''), new Date().toISOString(), sh.id);
    }
  }
  const report = photoReportRow(sh.report_id);
  const payload = reportSheetsPayload(report);
  res.json({ ...payload, sheet: payload.sheets.find((x) => x.id === sh.id) || null });
});

app.get('/api/rdo/by-date', authenticate, (req, res) => {
  const { projectId, date } = req.query;
  if (!projectId || !date) {
    return res.status(400).json({ error: 'Informe a obra e a data do RDO.' });
  }
  const pid = Number(projectId);
  if (!canUserAccessProject(req.user, pid)) {
    return res.status(403).json({ error: 'Sem acesso a esta obra.' });
  }
  res.json(rdoDayView(pid, date));
});

const logRdoHistory = (rdoId, user, action, note) => {
  db.prepare('INSERT INTO rdo_history (rdo_id, user_id, user_name, action, note) VALUES (?, ?, ?, ?, ?)').run(
    rdoId,
    user?.id || null,
    user?.name || '',
    action,
    note || ''
  );
};
const getRdoFull = (pid, rdoDate) =>
  readRdo(
    db
      .prepare(`
        SELECT r.*, p.name as project_name, p.code as project_code
        FROM rdo_records r
        JOIN projects p ON p.id = r.project_id
        WHERE r.project_id = ? AND r.rdo_date = ?
      `)
      .get(pid, rdoDate)
  );

app.post('/api/rdo', authenticate, (req, res) => {
  const {
    project_id,
    folio_number,
    rdo_date,
    weather_condition,
    weather_manual,
    day_status,
    stoppage_reason,
    stoppage_detail,
    precipitation_mm,
    work_code,
    work_force_count,
    work_force_sufficient,
    representative_engineer,
    representative_present,
    contractor_notes,
    supervisor_notes,
    fiscal_notes,
    services_developed,
    status,
    final_signature,
    finalized_at,
    reopened_reason
  } = req.body;

  if (!project_id || !rdo_date) {
    return res.status(400).json({ error: 'Obra e data do RDO são obrigatórias.' });
  }

  const pid = Number(project_id);
  if (!canUserAccessProject(req.user, pid)) {
    return res.status(403).json({ error: 'Sem permissão nesta obra.' });
  }

  let servicesJson = Array.isArray(services_developed)
    ? JSON.stringify(services_developed)
    : typeof services_developed === 'string'
    ? services_developed
    : '[]';

  const closedError = closedMonthError(pid, rdo_date);
  if (closedError) return res.status(409).json({ error: closedError });

  const existing = db.prepare('SELECT * FROM rdo_records WHERE project_id = ? AND rdo_date = ?').get(pid, rdo_date);
  const requestedStatus = status === 'final' ? 'final' : 'draft';
  const submittedRecurringSuggestions = req.body?.recurring_suggestions;
  const recurringSuggestions = submittedRecurringSuggestions === undefined
    ? existing
      ? parseRecurringSuggestions(existing.recurring_suggestions)
      : recurringActivitiesForDate(pid, rdo_date)
    : parseRecurringSuggestions(submittedRecurringSuggestions);
  if (requestedStatus === 'final' && recurringSuggestions.length > 0) {
    return res.status(409).json({ error: 'Revise as atividades recorrentes sugeridas: inclua as que ocorreram ou descarte as demais antes de finalizar.' });
  }
  // Upsert: folha nova exige "criar"; folha existente exige "editar"
  if (!can(req, 'RDO', existing ? 'edit' : 'create')) {
    return res.status(403).json({ error: `Seu perfil não permite ${existing ? 'alterar' : 'cadastrar'} RDO.` });
  }

  // Folha finalizada: bloqueada. Só é possível reabrir (com motivo) por Engenheiro/Administrador.
  if (existing && existing.status === 'final') {
    if (requestedStatus === 'final') {
      return res.status(409).json({ error: 'Esta folha está FINALIZADA e bloqueada para edição. Reabra a folha para fazer correções.' });
    }
    if (!can(req, 'RDO', 'reopen')) {
      return res.status(403).json({ error: 'Seu perfil não permite reabrir um RDO finalizado.' });
    }
    const reason = String(reopened_reason || '').trim();
    if (!reason) return res.status(400).json({ error: 'Informe o motivo da reabertura da folha.' });

    db.prepare(
      "UPDATE rdo_records SET status = 'draft', reopened_reason = ?, finalized_at = '', updated_at = CURRENT_TIMESTAMP WHERE id = ?"
    ).run(reason, existing.id);
    logRdoHistory(existing.id, req.user, 'REABERTO', reason);
    return res.json(getRdoFull(pid, rdo_date));
  }

  if (requestedStatus === 'final' && !can(req, 'RDO', 'finalize')) {
    return res.status(403).json({ error: 'Seu perfil não permite finalizar o RDO.' });
  }

  // Tela aberta antes de uma foto mudar (título editado, foto excluída ou desmarcada): a lista enviada
  // ainda tem os serviços antigos. Reaplica o que as fotos mudaram desde que a tela carregou a folha.
  if (existing && Array.isArray(req.body?.photo_services_base)) {
    servicesJson = JSON.stringify(
      mergePhotoServices(parseServiceLines(servicesJson), req.body.photo_services_base, parseJsonList(existing.photo_services))
    );
  }

  // Número da folha é sempre definido pelo servidor (ordem das datas dentro do mês; renumerado após gravar).
  const folio = existing ? existing.folio_number : folioForDate(pid, rdo_date);
  const finalSignatureValue = requestedStatus === 'final' ? final_signature || req.user.name : '';
  const finalizedAtValue = requestedStatus === 'final' ? new Date().toISOString() : '';
  const reopenedReasonValue = existing ? existing.reopened_reason || '' : '';

  // Precipitação digitada na folha quando o dia não tem lançamento na Pluviometria: grava também no Módulo 7.
  if (precipitation_mm !== undefined && precipitation_mm !== null && precipitation_mm !== '' && !getDayPluviometry(pid, rdo_date)) {
    const mm = Math.max(0, Number(String(precipitation_mm).replace(',', '.')) || 0);
    const shift = mm >= 10 ? 'CHUVA_FORTE' : mm > 0 ? 'CHUVA_FRACA' : 'SOL';
    db.prepare(`
      INSERT INTO pluviometry (project_id, user_id, record_date, morning_weather, afternoon_weather, night_weather,
        rainfall_mm, morning_mm, afternoon_mm, night_mm, work_impact, hours_lost, production_tons, station_name, notes)
      VALUES (?, ?, ?, ?, ?, 'SEM_EXPEDIENTE', ?, 0, ?, 0, 'SEM_IMPACTO', 0, 0, 'Lançado pela folha do RDO', 'Precipitação informada na folha do RDO')
    `).run(pid, req.user.id, rdo_date, shift, shift, mm, mm);
  }

  const dayStatusValue = DAY_STATUSES.includes(day_status) ? day_status : existing?.day_status || holidayDefaults(rdo_date).day_status;
  const stoppageReasonValue =
    dayStatusValue === 'TRABALHADO'
      ? ''
      : STOPPAGE_REASONS.includes(stoppage_reason)
      ? stoppage_reason
      : existing?.stoppage_reason || holidayDefaults(rdo_date).stoppage_reason || 'OUTRO';
  const stoppageDetailValue =
    dayStatusValue === 'TRABALHADO'
      ? ''
      : stoppage_detail !== undefined
      ? String(stoppage_detail || '').trim()
      : existing?.stoppage_detail || holidayDefaults(rdo_date).stoppage_detail || '';

  // Clima ajustado à mão: o usuário escolheu um clima diferente do sugerido pela pluviometria.
  // Sem pluviometria no dia, qualquer escolha diferente de BOM conta como ajuste manual.
  const daySuggested = suggestWeatherFromPluviometry(getDayPluviometry(pid, rdo_date), 'BOM');
  const weatherValue = weather_condition || daySuggested;
  const weatherManualValue =
    weather_manual !== undefined && weather_manual !== null
      ? (Number(weather_manual) ? 1 : 0)
      : weatherValue !== daySuggested ? 1 : 0;

  db.prepare(`
    INSERT INTO rdo_records (
      project_id, user_id, folio_number, rdo_date, weather_condition, weather_manual,
      day_status, stoppage_reason, stoppage_detail, work_code,
      work_force_count, work_force_sufficient, representative_engineer, representative_present,
      contractor_notes, supervisor_notes, fiscal_notes, services_developed, recurring_suggestions, status,
      final_signature, finalized_at, reopened_reason, updated_at
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
    ON CONFLICT(project_id, rdo_date) DO UPDATE SET
      folio_number = excluded.folio_number,
      weather_condition = excluded.weather_condition,
      weather_manual = excluded.weather_manual,
      day_status = excluded.day_status,
      stoppage_reason = excluded.stoppage_reason,
      stoppage_detail = excluded.stoppage_detail,
      work_code = excluded.work_code,
      work_force_count = excluded.work_force_count,
      work_force_sufficient = excluded.work_force_sufficient,
      representative_engineer = excluded.representative_engineer,
      representative_present = excluded.representative_present,
      contractor_notes = excluded.contractor_notes,
      supervisor_notes = excluded.supervisor_notes,
      fiscal_notes = excluded.fiscal_notes,
      services_developed = excluded.services_developed,
      recurring_suggestions = excluded.recurring_suggestions,
      status = excluded.status,
      final_signature = excluded.final_signature,
      finalized_at = excluded.finalized_at,
      reopened_reason = excluded.reopened_reason,
      updated_at = CURRENT_TIMESTAMP
  `).run(
    pid,
    req.user.id,
    folio,
    rdo_date,
    weatherValue,
    weatherManualValue,
    dayStatusValue,
    stoppageReasonValue,
    stoppageDetailValue,
    work_code || '',
    dayStatusValue === 'PARALISADO' ? 0 : countActiveEmployees(pid, rdo_date),
    work_force_sufficient !== undefined ? (work_force_sufficient ? 1 : 0) : 1,
    representative_engineer || '',
    representative_present !== undefined ? (representative_present ? 1 : 0) : 1,
    contractor_notes || '',
    supervisor_notes || '',
    fiscal_notes || '',
    servicesJson,
    JSON.stringify(recurringSuggestions),
    requestedStatus,
    finalSignatureValue,
    finalizedAtValue,
    reopenedReasonValue
  );

  // Quem salvou a folha já viu as mudanças automáticas. Folha nova guarda quais serviços vieram das fotos.
  db.prepare("UPDATE rdo_records SET auto_changes = '[]' WHERE project_id = ? AND rdo_date = ?").run(pid, rdo_date);
  if (!existing) {
    const savedLines = new Set(parseServiceLines(servicesJson).map(normServiceText));
    const fromPhotos = photoServicesFor(pid, rdo_date).filter((sv) => savedLines.has(sv));
    db.prepare('UPDATE rdo_records SET photo_services = ? WHERE project_id = ? AND rdo_date = ?').run(JSON.stringify(fromPhotos), pid, rdo_date);
  }
  if (Array.isArray(req.body?.recurring_ignored) || Array.isArray(req.body?.recurring_unignored)) {
    const ignored = new Set([...parseIdList(existing?.recurring_ignored), ...parseIdList(req.body?.recurring_ignored)]);
    // Atividade descartada que voltou para a folha ("Incluir" depois de "Ignorar").
    parseIdList(req.body?.recurring_unignored).forEach((id) => ignored.delete(id));
    db.prepare('UPDATE rdo_records SET recurring_ignored = ? WHERE project_id = ? AND rdo_date = ?').run(JSON.stringify([...ignored]), pid, rdo_date);
  }
  if (!existing) {
    renumberRdoMonth(pid, monthOf(rdo_date));
    attachReportsToNewRdo(pid, rdo_date);
  }
  // Finalizar congela a relação de recursos do dia: mudanças posteriores no cadastro não alteram a folha.
  if (requestedStatus === 'final') {
    const row = db.prepare('SELECT id FROM rdo_records WHERE project_id = ? AND rdo_date = ?').get(pid, rdo_date);
    if (row) freezeRdoResources(row.id);
  }
  const saved = getRdoFull(pid, rdo_date);
  if (!existing) logRdoHistory(saved.id, req.user, 'CRIADO', '');
  if (requestedStatus === 'final') logRdoHistory(saved.id, req.user, 'FINALIZADO', '');

  res.status(200).json(saved);
});

app.get('/api/rdo/:id/history', authenticate, (req, res) => {
  const rdoId = Number(req.params.id);
  const existing = db.prepare('SELECT project_id FROM rdo_records WHERE id = ?').get(rdoId);
  if (!existing) return res.status(404).json({ error: 'RDO não encontrado.' });
  if (!canUserAccessProject(req.user, existing.project_id)) return res.status(403).json({ error: 'Sem permissão.' });
  res.json(db.prepare('SELECT * FROM rdo_history WHERE rdo_id = ? ORDER BY changed_at ASC, id ASC').all(rdoId));
});

// Planejamento da geração em lote. Usado pela prévia (somente leitura) e pela geração, para que
// a tela de confirmação mostre exatamente as mesmas datas que serão gravadas.
// Regra das folhas que já existem: são IGNORADAS (nunca alteradas, finalizadas ou duplicadas).
// Dias de meses fechados também são ignorados.
function planRdoBatch(pid, { include_empty = false, fromDate, toDate } = {}) {
  if (!validIsoDate(fromDate) || !validIsoDate(toDate)) {
    return { status: 400, error: 'Informe datas válidas no formato AAAA-MM-DD.' };
  }
  const photos = db
    .prepare(`SELECT id, taken_at, title, description FROM photos WHERE project_id = ? AND ${SERVICE_PHOTO} ORDER BY taken_at ASC`)
    .all(pid);
  const photoDates = [...new Set(photos.map((p) => p.taken_at).filter(Boolean))].sort();

  let targetDates = [];
  let startStr = fromDate || null;
  let endStr = toDate || null;

  if (include_empty) {
    startStr = startStr || (photoDates.length > 0 ? photoDates[0] : null);
    endStr = endStr || (photoDates.length > 0 ? photoDates[photoDates.length - 1] : null);

    if (!startStr || !endStr) {
      return { status: 400, error: 'Informe a data inicial e final do período.' };
    }
    if (startStr > endStr) {
      [startStr, endStr] = [endStr, startStr];
    }
    const start = new Date(startStr + 'T12:00:00Z');
    const end = new Date(endStr + 'T12:00:00Z');
    if ((+end - +start) / 86400000 > 366) {
      return { status: 400, error: 'O intervalo selecionado ultrapassa 366 dias.' };
    }
    for (let d = new Date(start); d <= end; d.setUTCDate(d.getUTCDate() + 1)) {
      targetDates.push(d.toISOString().slice(0, 10));
    }
  } else {
    if (photoDates.length === 0) {
      return { status: 400, error: 'Esta obra não tem fotos registradas com data válida.' };
    }
    targetDates = photoDates.filter((d) => (!fromDate || d >= fromDate) && (!toDate || d <= toDate));
    if (targetDates.length === 0) {
      return { status: 400, error: 'Nenhuma data com foto encontrada no período selecionado.' };
    }
  }

  const existingRdos = db.prepare('SELECT rdo_date, folio_number, status FROM rdo_records WHERE project_id = ?').all(pid);
  const existingMap = new Map(existingRdos.map((r) => [r.rdo_date, r]));
  const closedMonths = new Map();
  const isClosed = (date) => {
    const month = monthOf(date);
    if (!closedMonths.has(month)) closedMonths.set(month, Boolean(getActiveClosure(pid, month)));
    return closedMonths.get(month);
  };

  const toCreate = [];
  const skippedExisting = [];
  const skippedClosed = [];
  for (const date of targetDates) {
    if (existingMap.has(date)) skippedExisting.push(date);
    else if (isClosed(date)) skippedClosed.push(date);
    else toCreate.push(date);
  }

  return {
    photos,
    photoDates,
    existingMap,
    targetDates,
    toCreate,
    skippedExisting,
    skippedClosed,
    fromDate: include_empty ? startStr : fromDate || targetDates[0],
    toDate: include_empty ? endStr : toDate || targetDates[targetDates.length - 1]
  };
}

const isRainyPluviometry = (pluv) =>
  Boolean(
    pluv &&
      (Number(pluv.rainfall_mm) > 0 ||
        String(pluv.morning_weather || '').includes('CHUVA') ||
        String(pluv.afternoon_weather || '').includes('CHUVA'))
  );

// Prévia da geração em lote: não grava nada. Mostra o que será criado e o que será ignorado.
app.post('/api/rdo/batch/preview', authenticate, (req, res) => {
  const { project_id, include_empty = false, fromDate, toDate } = req.body || {};
  if (!project_id) return res.status(400).json({ error: 'Informe a obra.' });
  const pid = Number(project_id);
  if (!canUserAccessProject(req.user, pid)) {
    return res.status(403).json({ error: 'Sem permissão nesta obra.' });
  }
  const project = db.prepare('SELECT id, code, name FROM projects WHERE id = ?').get(pid);
  if (!project) return res.status(404).json({ error: 'Obra não encontrada.' });

  const plan = planRdoBatch(pid, { include_empty: Boolean(include_empty), fromDate, toDate });
  if (plan.error) return res.status(plan.status).json({ error: plan.error });

  const photoDateSet = new Set(plan.photoDates);
  const withPhotos = plan.toCreate.filter((d) => photoDateSet.has(d));
  const sundays = plan.toCreate.filter((d) => new Date(d + 'T12:00:00Z').getUTCDay() === 0);
  const holidays = plan.toCreate
    .map((d) => ({ date: d, name: nationalHoliday(d) }))
    .filter((h) => h.name);
  const rainDays = plan.toCreate.filter((d) => isRainyPluviometry(getDayPluviometry(pid, d)));
  const existingFinal = plan.skippedExisting.filter((d) => plan.existingMap.get(d)?.status === 'final');

  res.json({
    project,
    mode: include_empty ? 'all_days' : 'photo_days',
    from_date: plan.fromDate,
    to_date: plan.toDate,
    days_in_scope: plan.targetDates.length,
    to_create: { count: plan.toCreate.length, dates: plan.toCreate },
    with_photos: withPhotos.length,
    without_photos: plan.toCreate.length - withPhotos.length,
    sundays: { count: sundays.length, dates: sundays },
    holidays: { count: holidays.length, items: holidays },
    rain_days: { count: rainDays.length, dates: rainDays },
    existing: {
      count: plan.skippedExisting.length,
      final_count: existingFinal.length,
      draft_count: plan.skippedExisting.length - existingFinal.length,
      dates: plan.skippedExisting
    },
    closed_month: { count: plan.skippedClosed.length, dates: plan.skippedClosed },
    existing_rule: 'ignore'
  });
});

// Batch generation matching Relatorio-DER-PR 1.9.1 createRdoBatch behavior
app.post('/api/rdo/batch', authenticate, (req, res) => {
  const { project_id, defaults = {}, include_empty = false, fromDate, toDate, expected_create_count } = req.body;
  if (!project_id) return res.status(400).json({ error: 'Informe a obra.' });

  const pid = Number(project_id);
  if (!canUserAccessProject(req.user, pid)) {
    return res.status(403).json({ error: 'Sem permissão nesta obra.' });
  }

  const plan = planRdoBatch(pid, { include_empty: Boolean(include_empty), fromDate, toDate });
  if (plan.error) return res.status(plan.status).json({ error: plan.error });
  const { photos } = plan;

  // A tela de confirmação manda quantas folhas o usuário aprovou. Se outra pessoa criou ou
  // excluiu folhas nesse meio tempo, a geração não roda e a prévia precisa ser refeita.
  if (expected_create_count !== undefined && expected_create_count !== null && Number(expected_create_count) !== plan.toCreate.length) {
    return res.status(409).json({
      error: `A prévia mudou: agora seriam criadas ${plan.toCreate.length} folha(s), e não ${Number(expected_create_count)}. Nada foi gravado. Revise a prévia e confirme de novo.`,
      to_create_count: plan.toCreate.length
    });
  }

  const settings = db.prepare('SELECT * FROM report_settings WHERE id = 1').get() || {};
  const project = db.prepare('SELECT id, code, name FROM projects WHERE id = ?').get(pid);

  const created = [];
  const skipped = [...plan.skippedExisting, ...plan.skippedClosed].sort();

  const insertStmt = db.prepare(`
    INSERT INTO rdo_records (
      project_id, user_id, folio_number, rdo_date, weather_condition, work_code,
      work_force_count, work_force_sufficient, representative_engineer, representative_present,
      contractor_notes, supervisor_notes, fiscal_notes, services_developed, recurring_suggestions, status, updated_at,
      day_status, stoppage_reason, stoppage_detail, photo_services
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', CURRENT_TIMESTAMP, ?, ?, ?, ?)
  `);

  // Lote inteiro em uma transação: ou cria todas as folhas, ou nenhuma.
  db.exec('BEGIN');
  try {
    // Dia que já tem folha ou que pertence a um mês fechado não é gerado (planRdoBatch).
    for (const date of plan.toCreate) {
      const dayPhotos = photos.filter((p) => p.taken_at === date);
      const serviceSet = new Set();
      dayPhotos.forEach((p) => {
        const t = photoServiceText(p);
        if (t) serviceSet.add(t);
      });
      const servicesList = [...serviceSet];
      const recurringSuggestions = recurringActivitiesForDate(pid, date);

      const pluv = getDayPluviometry(pid, date);
      const autoWeather = suggestWeatherFromPluviometry(pluv, defaults.weather || 'BOM');

      const workForce = countActiveEmployees(pid, date);
      // Feriado nacional já nasce como dia paralisado, para só conferir.
      const dayDefaults = holidayDefaults(date);

      const sufficient = defaults.sufficient === 'SIM' ? 1 : defaults.sufficient === 'NAO' || defaults.sufficient === 'NÃO' ? 0 : 1;
      const present = defaults.present === 'SIM' ? 1 : defaults.present === 'NAO' || defaults.present === 'NÃO' ? 0 : 1;

      insertStmt.run(
        pid,
        req.user.id,
        folioForDate(pid, date),
        date,
        autoWeather,
        project?.code || settings.contract_number || '',
        dayDefaults.day_status === 'PARALISADO' ? 0 : workForce,
        sufficient,
        signatoriesAt(pid, date).REPRESENTATIVE || settings.contractor_representative || '',
        present,
        defaults.contractorNotes || '',
        settings.regional_superintendency || 'DER/PR SUPERINTENDÊNCIA REGIONAL NOROESTE',
        '',
        JSON.stringify(servicesList),
        JSON.stringify(recurringSuggestions),
        dayDefaults.day_status,
        dayDefaults.stoppage_reason,
        dayDefaults.stoppage_detail,
        JSON.stringify(servicesList)
      );

      attachReportsToNewRdo(pid, date);
      created.push(date);
    }
    for (const month of new Set(created.map(monthOf))) renumberRdoMonth(pid, month);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    return res.status(500).json({
      error: `Falha ao gerar o lote de RDOs: ${err.message}. Nenhuma folha foi criada.`,
      created: [],
      failed_count: plan.toCreate.length
    });
  }

  res.json({
    created,
    skipped,
    skipped_existing: plan.skippedExisting,
    skipped_closed: plan.skippedClosed,
    failed_count: 0
  });
});

// Photo dates summary for batch preview
app.get('/api/rdo/photo-dates', authenticate, (req, res) => {
  const { projectId } = req.query;
  if (!projectId) return res.status(400).json({ error: 'Informe a obra.' });

  const pid = Number(projectId);
  if (!canUserAccessProject(req.user, pid)) {
    return res.status(403).json({ error: 'Sem permissão.' });
  }

  const photos = db.prepare(`SELECT taken_at, COUNT(*) as count FROM photos WHERE project_id = ? AND ${SERVICE_PHOTO} GROUP BY taken_at ORDER BY taken_at ASC`).all(pid);
  const existingRdos = db.prepare('SELECT rdo_date, folio_number, status FROM rdo_records WHERE project_id = ?').all(pid);
  const rdoMap = new Map(existingRdos.map((r) => [r.rdo_date, r]));

  const summary = photos.map((p) => ({
    date: p.taken_at,
    photo_count: p.count,
    has_rdo: rdoMap.has(p.taken_at),
    rdo: rdoMap.get(p.taken_at) || null
  }));

  res.json({ dates: summary });
});

app.post('/api/rdo/sync-services', authenticate, (req, res) => {
  const { project_id, rdo_date } = req.body;
  if (!project_id || !rdo_date) {
    return res.status(400).json({ error: 'Obra e data são obrigatórias.' });
  }

  const pid = Number(project_id);
  if (!canUserAccessProject(req.user, pid)) {
    return res.status(403).json({ error: 'Sem permissão nesta obra.' });
  }
  const photos = db
    .prepare(`SELECT title, description FROM photos WHERE project_id = ? AND taken_at = ? AND ${SERVICE_PHOTO} ORDER BY id ASC`)
    .all(pid, rdo_date);

  const serviceSet = new Set();
  photos.forEach((p) => {
    const t = photoServiceText(p);
    if (t) serviceSet.add(t);
  });
  const services = [...serviceSet];
  res.json({ services });
});

// Folha finalizada com aviso: "Manter como está" guarda os avisos vistos para não voltarem.
app.post('/api/rdo/:id/dismiss-updates', authenticate, (req, res) => {
  const rdo = db.prepare('SELECT * FROM rdo_records WHERE id = ?').get(Number(req.params.id));
  if (!rdo) return res.status(404).json({ error: 'RDO não encontrado.' });
  if (!canUserAccessProject(req.user, rdo.project_id)) return res.status(403).json({ error: 'Sem permissão.' });
  if (!can(req, 'RDO', 'edit')) return res.status(403).json({ error: 'Seu perfil não permite alterar RDO.' });
  const keys = pendingUpdatesFor(rdo).map((item) => item.key);
  const merged = [...new Set([...parseJsonList(rdo.updates_dismissed).map(String), ...keys])];
  db.prepare('UPDATE rdo_records SET updates_dismissed = ? WHERE id = ?').run(JSON.stringify(merged), rdo.id);
  if (keys.length) logRdoHistory(rdo.id, req.user, 'AVISO_MANTIDO', `${keys.length} atualização(ões) mantida(s) como estava`);
  res.json(getRdoFull(rdo.project_id, rdo.rdo_date));
});

// "Reabrir e aplicar": reabre a folha finalizada (com motivo) e aplica os serviços das fotos e o clima da pluviometria.
app.post('/api/rdo/:id/apply-updates', authenticate, (req, res) => {
  const rdo = db.prepare('SELECT * FROM rdo_records WHERE id = ?').get(Number(req.params.id));
  if (!rdo) return res.status(404).json({ error: 'RDO não encontrado.' });
  if (!canUserAccessProject(req.user, rdo.project_id)) return res.status(403).json({ error: 'Sem permissão.' });
  const closedError = closedMonthError(rdo.project_id, rdo.rdo_date);
  if (closedError) return res.status(409).json({ error: closedError });
  if (!can(req, 'RDO', rdo.status === 'final' ? 'reopen' : 'edit')) {
    return res.status(403).json({ error: 'Seu perfil não permite reabrir um RDO finalizado.' });
  }
  const items = pendingUpdatesFor(rdo);
  if (!items.length) return res.json(getRdoFull(rdo.project_id, rdo.rdo_date));
  const reason = String(req.body?.reason || '').trim();
  if (rdo.status === 'final' && !reason) return res.status(400).json({ error: 'Informe o motivo da reabertura da folha.' });

  const lines = parseServiceLines(rdo.services_developed);
  let weather = rdo.weather_condition;
  let laudos = rdo.report_laudos || '[]';
  for (const item of items) {
    if (item.kind === 'laudos') laudos = JSON.stringify(item.value);
    if (item.kind === 'servico_removido') {
      const idx = lines.findIndex((line) => normServiceText(line) === item.value);
      if (idx >= 0) lines.splice(idx, 1);
    }
    if (item.kind === 'servico') {
      const free = lines.findIndex((line) => !String(line || '').trim());
      if (free >= 0) lines[free] = item.value;
      else lines.push(item.value);
    } else if (item.kind === 'clima') {
      weather = item.value;
    }
  }
  const photoSv = photoServicesFor(rdo.project_id, rdo.rdo_date);
  db.prepare(`
    UPDATE rdo_records
    SET status = 'draft', reopened_reason = ?, finalized_at = '', services_developed = ?, weather_condition = ?,
        photo_services = ?, report_laudos = ?, updated_at = CURRENT_TIMESTAMP
    WHERE id = ?
  `).run(rdo.status === 'final' ? reason : rdo.reopened_reason || '', JSON.stringify(lines), weather, JSON.stringify(photoSv), laudos, rdo.id);
  if (rdo.status === 'final') logRdoHistory(rdo.id, req.user, 'REABERTO', reason);
  logRdoHistory(rdo.id, req.user, 'ATUALIZADO', items.map((item) => item.text).join(' · '));
  res.json(getRdoFull(rdo.project_id, rdo.rdo_date));
});

// "Atualizar folhas do mês": roda a rotina em todas as folhas do mês aberto (fotos e chuvas antigas).
app.post('/api/rdo/refresh-month', authenticate, (req, res) => {
  const pid = Number(req.body?.project_id);
  const month = String(req.body?.month || '');
  if (!pid || !isMonth(month)) return res.status(400).json({ error: 'Informe a obra e o mês (AAAA-MM).' });
  if (!canUserAccessProject(req.user, pid)) return res.status(403).json({ error: 'Sem acesso a esta obra.' });
  if (!can(req, 'RDO', 'edit')) return res.status(403).json({ error: 'Seu perfil não permite alterar RDO.' });
  const closedError = closedMonthError(pid, `${month}-01`);
  if (closedError) return res.status(409).json({ error: closedError });
  const before = new Map(
    db.prepare('SELECT id, services_developed, weather_condition, report_laudos FROM rdo_records WHERE project_id = ? AND substr(rdo_date, 1, 7) = ?')
      .all(pid, month)
      .map((r) => [r.id, `${r.services_developed}|${r.weather_condition}|${r.report_laudos}`])
  );
  const rows = db.prepare('SELECT * FROM rdo_records WHERE project_id = ? AND substr(rdo_date, 1, 7) = ? ORDER BY rdo_date').all(pid, month);
  for (const r of rows) {
    syncRdoFromPhotos(pid, r.rdo_date);
    syncRdoWeather(pid, r.rdo_date);
    syncRdoReportLaudos(pid, r.rdo_date);
  }
  const after = db.prepare('SELECT * FROM rdo_records WHERE project_id = ? AND substr(rdo_date, 1, 7) = ?').all(pid, month);
  const updated = after.filter((r) => before.get(r.id) !== `${r.services_developed}|${r.weather_condition}|${r.report_laudos}`).length;
  const finalWithUpdates = after.filter((r) => pendingUpdatesFor(r).length > 0).length;
  res.json({ checked: rows.length, updated, final_with_updates: finalWithUpdates });
});

app.delete('/api/rdo/:id', authenticate, (req, res) => {
  const rdoId = Number(req.params.id);
  const existing = db.prepare('SELECT * FROM rdo_records WHERE id = ?').get(rdoId);
  if (!existing) return res.status(404).json({ error: 'RDO não encontrado.' });

  if (!canUserAccessProject(req.user, existing.project_id)) {
    return res.status(403).json({ error: 'Sem permissão.' });
  }
  const closedError = closedMonthError(existing.project_id, existing.rdo_date);
  if (closedError) return res.status(409).json({ error: closedError });
  if (existing.status === 'final') {
    return res.status(409).json({ error: 'Folha FINALIZADA não pode ser excluída. Reabra a folha antes de excluir.' });
  }

  db.prepare('DELETE FROM rdo_records WHERE id = ?').run(rdoId);
  renumberRdoMonth(existing.project_id, monthOf(existing.rdo_date));
  res.json({ success: true });
});

// ============================================================================
// 7. REGISTRO DE PLUVIOMETRIA (MÓDULO 6)
// ============================================================================

app.get('/api/pluviometry', authenticate, (req, res) => {
  const { projectId } = req.query;
  const accessible = req.accessibleProjectIds;
  if (accessible.length === 0) return res.json([]);

  let targetIds = accessible;
  if (projectId && projectId !== 'ALL') {
    const pid = Number(projectId);
    if (!canUserAccessProject(req.user, pid)) {
      return res.status(403).json({ error: 'Sem acesso a esta obra.' });
    }
    targetIds = expandProjectTarget(req, pid);
  }

  const placeholders = targetIds.map(() => '?').join(',');
  const rows = db
    .prepare(`
      SELECT pl.*, p.name as project_name, p.code as project_code, u.name as author_name
      FROM pluviometry pl
      JOIN projects p ON p.id = pl.project_id
      LEFT JOIN users u ON u.id = pl.user_id
      WHERE pl.project_id IN (${placeholders})
      ORDER BY pl.record_date DESC, pl.id DESC
    `)
    .all(...targetIds);

  res.json(rows);
});

// Bases pluviométricas compartilhadas entre obras (ver rainStations.js)
const rainStations = createRainStationService(db, { getActiveClosure, syncRdoWeather, monthOf });
registerRainStationRoutes(app, { db, authenticate, canUserAccessProject, service: rainStations });

app.post('/api/pluviometry', authenticate, (req, res) => {
  const {
    project_id,
    record_date,
    morning_weather,
    afternoon_weather,
    night_weather,
    rainfall_mm,
    morning_mm,
    afternoon_mm,
    night_mm,
    work_impact,
    hours_lost,
    production_tons,
    station_name,
    temperature_min,
    temperature_max,
    notes
  } = req.body;

  if (!project_id || !record_date || !morning_weather || !afternoon_weather) {
    return res.status(400).json({ error: 'Obra, data e condições de manhã/tarde são obrigatórias.' });
  }

  const pid = Number(project_id);
  if (!canUserAccessProject(req.user, pid)) {
    return res.status(403).json({ error: 'Sem permissão para registrar pluviometria nesta obra.' });
  }

  const mMm = Number(morning_mm) || 0;
  const aMm = Number(afternoon_mm) || 0;
  const nMm = Number(night_mm) || 0;
  const shiftSum = Number((mMm + aMm + nMm).toFixed(1));
  const totalMm = Number(rainfall_mm) > 0 ? Number(rainfall_mm) : shiftSum;
  // Se o usuário preencheu apenas o total diário (ou fonte 12 UTC), aloca no turno correspondente caso os turnos estejam zerados
  const finalAfternoonMm = shiftSum === 0 && totalMm > 0 ? totalMm : aMm;

  // Um registro por obra e dia: se o dia já veio da base pluviométrica, o lançamento completa esse registro
  const sameDay = getLocalPluviometry(pid, record_date);
  const info = db
    .prepare(
      sameDay
        ? `UPDATE pluviometry SET project_id = ?, user_id = ?, record_date = ?, morning_weather = ?, afternoon_weather = ?, night_weather = ?,
             rainfall_mm = ?, morning_mm = ?, afternoon_mm = ?, night_mm = ?, work_impact = ?, hours_lost = ?,
             production_tons = ?, station_name = ?, temperature_min = ?, temperature_max = ?, notes = ?
           WHERE id = ${Number(sameDay.id)}`
        : `
      INSERT INTO pluviometry (
        project_id, user_id, record_date, morning_weather, afternoon_weather, night_weather,
        rainfall_mm, morning_mm, afternoon_mm, night_mm, work_impact, hours_lost,
        production_tons, station_name, temperature_min, temperature_max, notes
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `
    )
    .run(
      pid,
      req.user.id,
      record_date,
      morning_weather,
      afternoon_weather,
      night_weather || 'SEM_EXPEDIENTE',
      totalMm,
      mMm,
      finalAfternoonMm,
      nMm,
      work_impact || 'SEM_IMPACTO',
      Number(hours_lost) || 0,
      Number(production_tons) || 0,
      station_name || 'INMET / Pluviômetro de Obra',
      temperature_min !== '' && temperature_min !== undefined && temperature_min !== null ? Number(temperature_min) : null,
      temperature_max !== '' && temperature_max !== undefined && temperature_max !== null ? Number(temperature_max) : null,
      notes || ''
    );
  const newId = sameDay ? Number(sameDay.id) : Number(info.lastInsertRowid);
  rainStations.afterManualSave(newId, req.user.id);

  const created = db
    .prepare(`
      SELECT pl.*, p.name as project_name, p.code as project_code, u.name as author_name
      FROM pluviometry pl
      JOIN projects p ON p.id = pl.project_id
      LEFT JOIN users u ON u.id = pl.user_id
      WHERE pl.id = ?
    `)
    .get(newId);

  syncRdoWeather(pid, record_date);
  res.status(201).json(created);
});

app.put('/api/pluviometry/:id', authenticate, (req, res) => {
  const pluvId = Number(req.params.id);
  const existing = db.prepare('SELECT * FROM pluviometry WHERE id = ?').get(pluvId);
  if (!existing) return res.status(404).json({ error: 'Registro pluviométrico não encontrado.' });

  if (!canUserAccessProject(req.user, existing.project_id)) {
    return res.status(403).json({ error: 'Sem permissão.' });
  }

  const {
    project_id,
    record_date,
    morning_weather,
    afternoon_weather,
    night_weather,
    rainfall_mm,
    morning_mm,
    afternoon_mm,
    night_mm,
    work_impact,
    hours_lost,
    production_tons,
    station_name,
    temperature_min,
    temperature_max,
    notes
  } = req.body;

  const targetPid = project_id ? Number(project_id) : existing.project_id;
  const mMm = morning_mm !== undefined ? Number(morning_mm) || 0 : Number(existing.morning_mm) || 0;
  const aMm = afternoon_mm !== undefined ? Number(afternoon_mm) || 0 : Number(existing.afternoon_mm) || 0;
  const nMm = night_mm !== undefined ? Number(night_mm) || 0 : Number(existing.night_mm) || 0;
  const shiftSum = Number((mMm + aMm + nMm).toFixed(1));
  const totalMm = rainfall_mm !== undefined ? Number(rainfall_mm) || 0 : shiftSum;
  const finalAfternoonMm = shiftSum === 0 && totalMm > 0 ? totalMm : aMm;

  db.prepare(`
    UPDATE pluviometry
    SET project_id = ?, record_date = ?, morning_weather = ?, afternoon_weather = ?, night_weather = ?,
        rainfall_mm = ?, morning_mm = ?, afternoon_mm = ?, night_mm = ?,
        work_impact = ?, hours_lost = ?, production_tons = ?, station_name = ?,
        temperature_min = ?, temperature_max = ?, notes = ?
    WHERE id = ?
  `).run(
    targetPid,
    record_date || existing.record_date,
    morning_weather || existing.morning_weather,
    afternoon_weather || existing.afternoon_weather,
    night_weather || existing.night_weather,
    totalMm,
    mMm,
    finalAfternoonMm,
    nMm,
    work_impact || existing.work_impact,
    hours_lost !== undefined ? Number(hours_lost) || 0 : existing.hours_lost,
    production_tons !== undefined ? Number(production_tons) || 0 : existing.production_tons,
    station_name !== undefined ? station_name : existing.station_name,
    temperature_min !== '' && temperature_min !== undefined ? Number(temperature_min) : null,
    temperature_max !== '' && temperature_max !== undefined ? Number(temperature_max) : null,
    notes !== undefined ? notes : existing.notes,
    pluvId
  );
  rainStations.afterManualSave(pluvId, req.user.id);

  const updated = db
    .prepare(`
      SELECT pl.*, p.name as project_name, p.code as project_code, u.name as author_name
      FROM pluviometry pl
      JOIN projects p ON p.id = pl.project_id
      LEFT JOIN users u ON u.id = pl.user_id
      WHERE pl.id = ?
    `)
    .get(pluvId);

  syncRdoWeather(updated.project_id, updated.record_date);
  res.json(updated);
});

app.delete('/api/pluviometry/:id', authenticate, (req, res) => {
  const pluvId = Number(req.params.id);
  const existing = db.prepare('SELECT * FROM pluviometry WHERE id = ?').get(pluvId);
  if (!existing) return res.status(404).json({ error: 'Registro pluviométrico não encontrado.' });

  if (!canUserAccessProject(req.user, existing.project_id)) {
    return res.status(403).json({ error: 'Sem permissão.' });
  }

  rainStations.beforeDelete(existing);
  db.prepare('DELETE FROM pluviometry WHERE id = ?').run(pluvId);
  res.json({ success: true });
});

// Erros de upload (tipo/tamanho de arquivo) e demais erros das rotas da API
app.use('/api', (err, _req, res, _next) => {
  if (err instanceof multer.MulterError) {
    const msg = err.code === 'LIMIT_FILE_SIZE' ? 'Arquivo muito grande (máximo 15 MB).' : err.message;
    return res.status(400).json({ error: msg });
  }
  if (err.type === 'entity.too.large') {
    return res.status(413).json({ error: 'Envio muito grande. Reduza a quantidade ou o tamanho das imagens.' });
  }
  console.error(err);
  res.status(err.status || 500).json({ error: err.status ? err.message : 'Erro interno do servidor.' });
});

// Serve frontend production build if available
const frontendDist = path.join(__dirname, '..', '..', 'frontend', 'dist');
if (fs.existsSync(frontendDist)) {
  app.use(express.static(frontendDist));
  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api') || req.path.startsWith('/uploads')) return next();
    res.sendFile(path.join(frontendDist, 'index.html'));
  });
}

app.listen(PORT, '0.0.0.0', () => {
  console.log(`AXIS OBRA Backend rodando na porta principal http://0.0.0.0:${PORT}`);
});

// Em ambiente Docker/Coolify (produção), escutar também nas portas 80 e 3000
// para evitar erro "no available server" caso o Traefik/Coolify esteja apontando para a porta padrão 80 ou 3000
if (process.env.NODE_ENV === 'production') {
  [80, 3000].forEach((extraPort) => {
    if (Number(PORT) !== extraPort) {
      const extraServer = app.listen(extraPort, '0.0.0.0', () => {
        console.log(`AXIS OBRA Backend escutando também na porta http://0.0.0.0:${extraPort}`);
      });
      extraServer.on('error', () => {
        // Ignora caso a porta extra não esteja disponível no host
      });
    }
  });
}
