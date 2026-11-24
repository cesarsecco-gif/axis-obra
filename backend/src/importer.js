// Importação e exportação por planilha (Excel .xlsx ou CSV) dos cadastros de
// Funcionários (Módulo 4) e Equipamentos (Módulo 5).
//
// Fluxo: o navegador envia o arquivo para /import/parse (só lê, não grava) e recebe as
// linhas e a sugestão de mapeamento das colunas. Depois envia as linhas mapeadas para
// /import/preview, que classifica cada uma (nova, já existe, repetida na planilha, com erro).
// Por fim /import/commit refaz a análise e grava tudo numa única transação, aplicando a
// decisão escolhida para cada linha (criar, ignorar, atualizar ou mesclar).
const ExcelJS = require('exceljs');
const multer = require('multer');
const equipmentParams = require('./equipmentParams');
const resMov = require('./resourceMovements');

const MAX_ROWS = 5000;

// ----------------------------------------------------------------------------
// Utilitários de normalização
// ----------------------------------------------------------------------------
const stripAccents = (s) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '');
const normKey = (s) => stripAccents(s).toLowerCase().replace(/\*/g, '').replace(/[^a-z0-9]+/g, '');
const clean = (v) => (v === null || v === undefined ? '' : String(v).trim());

const onlyDigits = (s) => String(s ?? '').replace(/\D+/g, '');

function isValidCpf(value) {
  const d = onlyDigits(value);
  if (d.length !== 11 || /^(\d)\1{10}$/.test(d)) return false;
  for (const len of [9, 10]) {
    let sum = 0;
    for (let i = 0; i < len; i++) sum += Number(d[i]) * (len + 1 - i);
    const digit = ((sum * 10) % 11) % 10;
    if (digit !== Number(d[len])) return false;
  }
  return true;
}

const formatCpf = (value) => {
  const d = onlyDigits(value);
  return d.length === 11 ? `${d.slice(0, 3)}.${d.slice(3, 6)}.${d.slice(6, 9)}-${d.slice(9)}` : clean(value);
};

const pad2 = (n) => String(n).padStart(2, '0');
const isoFromDate = (dt) => `${dt.getUTCFullYear()}-${pad2(dt.getUTCMonth() + 1)}-${pad2(dt.getUTCDate())}`;

// Aceita dd/mm/aaaa, dd-mm-aaaa, aaaa-mm-dd e número de série do Excel. Retorna 'aaaa-mm-dd', '' ou null (inválida).
function parseDate(value) {
  const v = clean(value);
  if (!v) return '';
  let y;
  let m;
  let d;
  let match = v.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (match) [, y, m, d] = match;
  else if ((match = v.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})$/))) {
    [, d, m, y] = match;
    if (y.length === 2) y = `20${y}`;
  } else if (/^\d{5}(\.\d+)?$/.test(v)) {
    // Data serial do Excel (dias desde 30/12/1899)
    const dt = new Date(Date.UTC(1899, 11, 30) + Math.floor(Number(v)) * 86400000);
    return isoFromDate(dt);
  } else return null;
  const dt = new Date(Date.UTC(Number(y), Number(m) - 1, Number(d)));
  if (dt.getUTCFullYear() !== Number(y) || dt.getUTCMonth() !== Number(m) - 1 || dt.getUTCDate() !== Number(d)) {
    return null;
  }
  return isoFromDate(dt);
}

// Aceita "1.234,56", "1234.56", "R$ 250,00". Retorna número, '' ou null (inválido).
function parseMoney(value) {
  let v = clean(value).replace(/r\$\s*/i, '').replace(/\s+/g, '');
  if (!v) return '';
  if (v.includes(',')) v = v.replace(/\./g, '').replace(',', '.');
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

const formatDateBR = (iso) => {
  const m = String(iso || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? `${m[3]}/${m[2]}/${m[1]}` : '';
};

// ----------------------------------------------------------------------------
// Definição dos campos de cada cadastro (fonte única para modelo, leitura e exportação)
// ----------------------------------------------------------------------------
const EMPLOYEE_ROLES = [
  'Mestre de Obras',
  'Pedreiro',
  'Pedreiro de Acabamento',
  'Carpinteiro de Formas',
  'Armador de Estrutura',
  'Eletricista Predial / Industrial',
  'Encanador / Bombeiro Hidráulico',
  'Operador de Grua / Guindaste',
  'Operador de Escavadeira / Máquinas',
  'Técnico de Segurança do Trabalho (TST)',
  'Apontador / Almoxarife',
  'Servente / Ajudante Geral',
  'Engenheiro Residente'
];

const ENTITIES = {
  EMPLOYEES: {
    table: 'employees',
    noun: 'funcionário',
    nounPlural: 'funcionários',
    fileName: 'funcionarios',
    keyField: 'cpf',
    costField: 'daily_rate',
    fields: [
      { key: 'name', label: 'Nome completo', required: true, example: 'João da Silva', aliases: ['nome', 'funcionario', 'colaborador'] },
      { key: 'cpf', label: 'CPF', required: true, type: 'cpf', example: '529.982.247-25', help: 'Com ou sem pontos. É a chave usada para identificar duplicados.' },
      { key: 'registration_number', label: 'Matrícula', example: 'FUNC-101', aliases: ['registro', 'chapa'] },
      { key: 'role', label: 'Função', required: true, example: 'Pedreiro', suggestions: EMPLOYEE_ROLES, aliases: ['cargo', 'funcao'], help: 'Texto livre. Veja sugestões na aba Listas.' },
      {
        key: 'contract_type',
        label: 'Regime',
        type: 'enum',
        options: [
          { value: 'CLT', label: 'Próprio (CLT)', aliases: ['proprio'] },
          { value: 'TERCEIRIZADO', label: 'Terceirizado / Empreiteira', aliases: ['terceirizado', 'empreiteira', 'terceiro'] },
          { value: 'PJ', label: 'Prestador PJ', aliases: ['pj', 'prestador'] }
        ],
        default: 'CLT',
        example: 'Próprio (CLT)',
        aliases: ['tipo de contrato', 'vinculo', 'contrato']
      },
      { key: 'company', label: 'Empresa', example: 'Axis Construtora', aliases: ['empreiteira', 'empregador'] },
      { key: 'phone', label: 'Telefone', example: '(44) 99999-0000', aliases: ['celular', 'fone', 'contato'] },
      { key: 'daily_rate', label: 'Diária (R$)', type: 'money', cost: true, example: '250,00', aliases: ['diaria', 'valor diaria'] },
      { key: 'aso_expiry', label: 'Vencimento ASO', type: 'date', example: '15/04/2027', aliases: ['aso', 'validade aso'] },
      { key: 'nr_certifications', label: 'NRs / Certificações', example: 'NR-18, NR-35', aliases: ['nrs', 'nr', 'certificacoes', 'treinamentos'] },
      {
        key: 'status',
        label: 'Status',
        type: 'enum',
        options: [
          { value: 'ATIVO', label: 'Ativo em Campo', aliases: ['ativo'] },
          { value: 'FERIAS', label: 'Em Férias', aliases: ['ferias'] },
          { value: 'AFASTADO', label: 'Afastado' },
          { value: 'INATIVO', label: 'Inativo / Desligado', aliases: ['inativo', 'desligado'] }
        ],
        default: 'ATIVO',
        example: 'Ativo em Campo',
        aliases: ['situacao']
      },
      { key: 'project', label: 'Obra (código)', type: 'project', example: '', aliases: ['obra', 'codigo da obra', 'projeto'], help: 'Código da obra. Se ficar vazio, usa a obra escolhida na importação.' },
      { key: 'start_date', label: 'Início na obra', type: 'date', example: '01/11/2026', aliases: ['inicio', 'data de inicio', 'admissao', 'data admissao'] },
      { key: 'end_date', label: 'Fim na obra', type: 'date', example: '', aliases: ['fim', 'data de fim', 'saida', 'demissao'] }
    ]
  },
  EQUIPMENTS: {
    table: 'equipments',
    noun: 'equipamento',
    nounPlural: 'equipamentos',
    fileName: 'equipamentos',
    keyField: 'code',
    costField: 'daily_cost',
    fields: [
      { key: 'code', label: 'Código / TAG', required: true, type: 'code', example: 'ESC-010', aliases: ['codigo', 'tag', 'patrimonio'], help: 'É a chave usada para identificar duplicados.' },
      { key: 'name', label: 'Nome / Descrição', required: true, example: 'Escavadeira Hidráulica 20t', aliases: ['nome', 'descricao', 'equipamento'] },
      // Categoria e status vêm da lista de Configurações > Campos de Equipamentos. Valor que não está
      // na lista não é erro: vira opção nova (ou, se for parecido com uma existente, o usuário decide).
      {
        key: 'category',
        label: 'Categoria',
        required: true,
        type: 'param',
        group: 'CATEGORY',
        example: 'Linha Amarela / Pesado (Escavadeira, Compactador)'
      },
      { key: 'brand', label: 'Marca', example: 'Caterpillar', aliases: ['fabricante'] },
      { key: 'model', label: 'Modelo', example: '320 GC' },
      { key: 'serial_number', label: 'Nº de série', example: 'CAT0320GC123', aliases: ['numero de serie', 'serie', 'chassi'] },
      {
        key: 'ownership',
        label: 'Propriedade',
        type: 'enum',
        options: [
          { value: 'PROPRIO', label: 'Patrimônio Próprio', aliases: ['proprio'] },
          { value: 'LOCADO', label: 'Equipamento Locado', aliases: ['locado', 'alugado', 'locacao'] }
        ],
        default: 'PROPRIO',
        example: 'Equipamento Locado',
        aliases: ['proprio locado', 'posse']
      },
      { key: 'supplier', label: 'Fornecedor / Locadora', example: 'Locadora Exemplo', aliases: ['fornecedor', 'locadora'] },
      { key: 'daily_cost', label: 'Custo diário (R$)', type: 'money', cost: true, example: '1.200,00', aliases: ['custo diario', 'custo', 'diaria'] },
      {
        key: 'status',
        label: 'Status',
        type: 'param',
        group: 'STATUS',
        default: 'OPERACIONAL',
        example: 'Em Operação',
        aliases: ['situacao', 'status operacional']
      },
      { key: 'last_maintenance', label: 'Última manutenção', type: 'date', example: '10/10/2026', aliases: ['ultima manutencao'] },
      { key: 'next_maintenance', label: 'Próxima manutenção', type: 'date', example: '10/01/2027', aliases: ['proxima manutencao'] },
      { key: 'project', label: 'Obra (código)', type: 'project', example: '', aliases: ['obra', 'codigo da obra', 'projeto'], help: 'Código da obra. Se ficar vazio, usa a obra escolhida na importação.' },
      { key: 'mobilized_at', label: 'Mobilização', type: 'date', example: '01/11/2026', aliases: ['data de mobilizacao', 'entrada'] },
      { key: 'demobilized_at', label: 'Desmobilização', type: 'date', example: '', aliases: ['data de desmobilizacao', 'saida'] },
      { key: 'notes', label: 'Observações', example: '', aliases: ['obs', 'observacao'] }
    ]
  }
};

const fieldByKey = (entity, key) => entity.fields.find((f) => f.key === key);

function matchEnum(field, raw) {
  const v = normKey(raw);
  if (!v) return '';
  for (const opt of field.options) {
    const candidates = [opt.value, opt.label, ...(opt.aliases || [])].map(normKey);
    if (candidates.includes(v)) return opt.value;
  }
  return null;
}

const enumLabel = (field, value) => (field.options.find((o) => o.value === value) || {}).label || value || '';

// Sugere qual coluna da planilha corresponde a cada campo, pelo nome do cabeçalho.
function suggestMapping(entity, headers) {
  const mapping = {};
  const used = new Set();
  const normHeaders = headers.map(normKey);
  for (const field of entity.fields) {
    const candidates = [field.key, field.label, ...(field.aliases || [])].map(normKey);
    const idx = normHeaders.findIndex((h, i) => !used.has(i) && h && candidates.includes(h));
    if (idx >= 0) {
      mapping[field.key] = idx;
      used.add(idx);
    }
  }
  return mapping;
}

// ----------------------------------------------------------------------------
// Leitura de arquivos
// ----------------------------------------------------------------------------
function decodeText(buffer) {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer).replace(/^﻿/, '');
  } catch {
    return new TextDecoder('windows-1252').decode(buffer);
  }
}

function parseCsv(text) {
  const firstLine = text.split(/\r?\n/, 1)[0] || '';
  const count = (ch) => firstLine.split(ch).length - 1;
  const delimiter = count(';') >= count(',') && count(';') > 0 ? ';' : count('\t') > count(',') ? '\t' : ',';
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else inQuotes = false;
      } else field += ch;
    } else if (ch === '"') inQuotes = true;
    else if (ch === delimiter) {
      row.push(field);
      field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else field += ch;
  }
  if (field !== '' || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

function cellToString(value) {
  if (value === null || value === undefined) return '';
  if (value instanceof Date) return isoFromDate(value);
  if (typeof value === 'object') {
    if (value.richText) return value.richText.map((r) => r.text).join('');
    if (value.text !== undefined) return String(value.text);
    if (value.result !== undefined) return cellToString(value.result);
    if (value.error) return '';
    return '';
  }
  return String(value);
}

async function parseXlsx(buffer) {
  const wb = new ExcelJS.Workbook();
  try {
    await wb.xlsx.load(buffer);
  } catch {
    const err = new Error('Não foi possível ler o arquivo Excel. Confira se ele não está corrompido ou protegido por senha.');
    err.status = 400;
    throw err;
  }
  // Usa a aba "Dados" do modelo quando existir, senão a primeira aba.
  const ws = wb.getWorksheet('Dados') || wb.worksheets[0];
  if (!ws) return [];
  const rows = [];
  ws.eachRow({ includeEmpty: true }, (row) => {
    const values = [];
    for (let c = 1; c <= ws.columnCount; c++) values.push(cellToString(row.getCell(c).value));
    rows.push(values);
  });
  return rows;
}

async function parseUpload(file) {
  const name = String(file.originalname || '').toLowerCase();
  const isZip = file.buffer.length > 3 && file.buffer[0] === 0x50 && file.buffer[1] === 0x4b;
  if (name.endsWith('.xlsx') || isZip) return parseXlsx(file.buffer);
  if (name.endsWith('.xls')) {
    const err = new Error('Arquivo .xls (Excel 97-2003) não é suportado. No Excel, use "Salvar como" > Pasta de Trabalho do Excel (.xlsx) ou CSV.');
    err.status = 400;
    throw err;
  }
  return parseCsv(decodeText(file.buffer));
}

// ----------------------------------------------------------------------------
// Geração de planilhas (modelo e exportação)
// ----------------------------------------------------------------------------
const HEADER_FILL = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E3A5F' } };

function headerLabel(field) {
  return field.required ? `${field.label} *` : field.label;
}

function columnValue(entity, field, record, projectsById) {
  const v = record[field.key];
  if (field.type === 'project') return (projectsById.get(Number(record.project_id)) || {}).code || '';
  if (field.type === 'enum') return enumLabel(field, v);
  if (field.type === 'date') return formatDateBR(v);
  if (field.type === 'money') return v === null || v === undefined ? '' : Number(v);
  return v ?? '';
}

async function buildWorkbook(entity, { projects, records, includeExample, canSeeCosts }) {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Axis Obra';
  const fields = entity.fields.filter((f) => canSeeCosts || !f.cost);
  const projectsById = new Map(projects.map((p) => [Number(p.id), p]));

  const ws = wb.addWorksheet('Dados', { views: [{ state: 'frozen', ySplit: 1 }] });
  ws.columns = fields.map((f) => ({ header: headerLabel(f), key: f.key, width: Math.max(16, Math.min(48, f.label.length + 6)) }));
  const header = ws.getRow(1);
  header.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  header.fill = HEADER_FILL;
  header.alignment = { vertical: 'middle' };
  header.height = 22;

  if (includeExample) {
    const example = {};
    for (const f of fields) {
      example[f.key] = f.type === 'project' ? (projects[0] && projects[0].code) || '' : f.example || '';
    }
    ws.addRow(example).font = { italic: true, color: { argb: 'FF64748B' } };
  }
  for (const r of records || []) {
    const row = {};
    for (const f of fields) row[f.key] = columnValue(entity, f, r, projectsById);
    ws.addRow(row);
  }

  // Aba de listas (valores válidos) usada nas caixas de seleção
  const lists = wb.addWorksheet('Listas');
  const listColumns = [];
  for (const f of fields) {
    if (f.type === 'enum') listColumns.push({ field: f, title: f.label, values: f.options.map((o) => o.label), loose: Boolean(f.loose) });
    else if (f.suggestions) listColumns.push({ field: f, title: `${f.label} (sugestões)`, values: f.suggestions, loose: true });
    else if (f.type === 'project') listColumns.push({ field: f, title: 'Obra (código)', values: projects.map((p) => p.code), extra: projects.map((p) => p.name) });
  }
  let colIdx = 1;
  for (const lc of listColumns) {
    const col = lists.getColumn(colIdx);
    col.width = 44;
    lists.getCell(1, colIdx).value = lc.title;
    lists.getCell(1, colIdx).font = { bold: true, color: { argb: 'FFFFFFFF' } };
    lists.getCell(1, colIdx).fill = HEADER_FILL;
    lc.values.forEach((v, i) => {
      lists.getCell(i + 2, colIdx).value = v;
    });
    if (lc.extra) {
      lists.getCell(1, colIdx + 1).value = 'Nome da obra';
      lists.getCell(1, colIdx + 1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
      lists.getCell(1, colIdx + 1).fill = HEADER_FILL;
      lists.getColumn(colIdx + 1).width = 44;
      lc.extra.forEach((v, i) => {
        lists.getCell(i + 2, colIdx + 1).value = v;
      });
    }
    const letter = lists.getColumn(colIdx).letter;
    const dataCol = fields.indexOf(lc.field) + 1;
    if (lc.values.length > 0 && dataCol > 0) {
      const formula = `Listas!$${letter}$2:$${letter}$${lc.values.length + 1}`;
      for (let r = 2; r <= Math.max(501, (records || []).length + 2); r++) {
        ws.getCell(r, dataCol).dataValidation = {
          type: 'list',
          allowBlank: true,
          formulae: [formula],
          // Função, categoria e status aceitam texto livre; as demais listas são obrigatórias.
          showErrorMessage: !lc.loose,
          errorStyle: lc.loose ? 'information' : 'stop',
          errorTitle: 'Valor inválido',
          error: lc.loose ? 'Valor fora da lista: na importação o sistema confere se é novo ou parecido com um existente.' : 'Escolha um dos valores da lista.'
        };
      }
    }
    colIdx += lc.extra ? 2 : 1;
  }

  // Aba de instruções
  const help = wb.addWorksheet('Instruções');
  help.getColumn(1).width = 28;
  help.getColumn(2).width = 14;
  help.getColumn(3).width = 90;
  help.addRow([`Modelo de importação de ${entity.nounPlural} · Axis Obra`]).font = { bold: true, size: 14 };
  help.addRow([]);
  [
    '1. Preencha a aba "Dados", uma linha por ' + entity.noun + '. Não mude os nomes das colunas.',
    '2. As colunas marcadas com * são obrigatórias.',
    '3. Datas no formato dd/mm/aaaa. Valores em reais com vírgula (ex.: 1.250,00).',
    '4. Nas colunas com lista, escolha o valor na caixa de seleção (as opções estão na aba "Listas").',
    includeExample ? '5. Apague a linha de exemplo (em cinza) antes de importar.' : '5. Você pode alterar as linhas e importar de volta escolhendo "Atualizar" para os já existentes.',
    '6. Salve como .xlsx (recomendado) ou CSV e use o botão "Importar" no sistema.'
  ].forEach((t) => help.addRow([t]));
  help.addRow([]);
  const th = help.addRow(['Coluna', 'Obrigatória', 'O que preencher']);
  th.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  th.fill = HEADER_FILL;
  for (const f of fields) {
    let desc = f.help || '';
    if (f.type === 'enum') desc = `Uma das opções: ${f.options.map((o) => o.label).join(' · ')}.`;
    if (f.type === 'enum' && f.loose) {
      desc = `Escolha na lista (aba "Listas") ou digite um valor novo. Na importação, valores novos são cadastrados e os parecidos com um existente são mostrados para você decidir.`;
    }
    if (f.type === 'date') desc = 'Data no formato dd/mm/aaaa.';
    if (f.type === 'money') desc = 'Valor em reais, ex.: 250,00.';
    if (f.default && f.type === 'enum') desc += ` Vazio = ${enumLabel(f, f.default)}.`;
    help.addRow([f.label, f.required ? 'Sim' : 'Não', desc]);
  }

  return wb;
}

function workbookToCsv(entity, { projects, records, includeExample, canSeeCosts }) {
  const fields = entity.fields.filter((f) => canSeeCosts || !f.cost);
  const projectsById = new Map(projects.map((p) => [Number(p.id), p]));
  const esc = (v) => {
    const s = String(v ?? '');
    return /[";\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = [fields.map((f) => esc(headerLabel(f))).join(';')];
  if (includeExample) {
    lines.push(fields.map((f) => esc(f.type === 'project' ? (projects[0] && projects[0].code) || '' : f.example || '')).join(';'));
  }
  for (const r of records || []) {
    lines.push(
      fields
        .map((f) => {
          const v = columnValue(entity, f, r, projectsById);
          return esc(f.type === 'money' && v !== '' ? String(v).replace('.', ',') : v);
        })
        .join(';')
    );
  }
  return '﻿' + lines.join('\r\n') + '\r\n';
}

// ----------------------------------------------------------------------------
// Rotas
// ----------------------------------------------------------------------------
function registerImportRoutes(app, deps) {
  const { db, authenticate, can, canUserAccessProject, syncRdoWorkForce, validateEmployeePeriod } = deps;

  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 15 * 1024 * 1024 },
    fileFilter: (_req, file, cb) => {
      if (/\.(xlsx|xls|csv|txt)$/i.test(file.originalname || '')) return cb(null, true);
      const err = new Error('Envie um arquivo Excel (.xlsx) ou CSV.');
      err.status = 400;
      cb(err);
    }
  });

  // Campos com as listas atuais do banco (categorias e status de equipamentos ficam em Configurações).
  const liveEntity = (entity) => ({
    ...entity,
    fields: entity.fields.map((f) =>
      f.type === 'param'
        ? {
            ...f,
            type: 'enum',
            loose: true,
            options: equipmentParams.listParams(db, f.group).map((o) => ({ value: o.code, label: o.label, aliases: o.aliases }))
          }
        : f
    )
  });

  const accessibleProjects = (req) => {
    const all = db.prepare('SELECT id, code, name FROM projects ORDER BY code ASC').all();
    return req.allProjects ? all : all.filter((p) => req.accessibleProjectIds.includes(Number(p.id)));
  };

  // Converte uma linha mapeada (texto) em valores do banco + lista de erros/avisos.
  function normalizeRow(entity, req, raw, ctx) {
    const data = {};
    const errors = [];
    const warnings = [];
    const pending = {};
    const canSeeCosts = can(req, entity.moduleKey, 'view_costs');
    for (const f of entity.fields) {
      const value = clean(raw[f.key]);
      if (f.cost && !canSeeCosts) {
        if (value) warnings.push(`${f.label} ignorado: seu perfil não tem permissão para valores.`);
        continue;
      }
      if (!value) {
        if (f.required) errors.push(`${f.label} é obrigatório.`);
        data[f.key] = '';
        continue;
      }
      if (f.type === 'cpf') {
        if (!isValidCpf(value)) errors.push(`CPF inválido (${value}).`);
        data[f.key] = formatCpf(value);
      } else if (f.type === 'code') data[f.key] = value.toUpperCase();
      else if (f.type === 'param') {
        // Valor da lista de Configurações; se não estiver lá, fica pendente para a conferência
        const opt = equipmentParams.findExact(ctx.params[f.group], value);
        if (opt) data[f.key] = opt.code;
        else {
          data[f.key] = '';
          pending[f.key] = value;
        }
      } else if (f.type === 'enum') {
        const v = matchEnum(f, value);
        if (v === null) errors.push(`${f.label}: "${value}" não está na lista de opções.`);
        data[f.key] = v || '';
      } else if (f.type === 'date') {
        const v = parseDate(value);
        if (v === null) errors.push(`${f.label}: data inválida (${value}). Use dd/mm/aaaa.`);
        data[f.key] = v || '';
      } else if (f.type === 'money') {
        const v = parseMoney(value);
        if (v === null) errors.push(`${f.label}: valor inválido (${value}).`);
        data[f.key] = v === null ? '' : v;
      } else if (f.type === 'project') {
        const key = normKey(value);
        const proj = ctx.allProjects.find((p) => normKey(p.code) === key || normKey(p.name) === key);
        if (!proj) errors.push(`Obra "${value}" não encontrada.`);
        else if (!canUserAccessProject(req.user, proj.id)) errors.push(`Sem permissão na obra ${proj.code}.`);
        else data.project_id = Number(proj.id);
      } else data[f.key] = value;
    }
    if (!data.project_id && !clean(raw.project)) {
      if (ctx.defaultProjectId) data.project_id = ctx.defaultProjectId;
      else errors.push('Informe a obra (coluna "Obra" ou a obra de destino da importação).');
    }
    delete data.project;
    return { data, errors, warnings, pending };
  }

  // Valores de categoria/status da planilha que não estão na lista: agrupa os iguais (sem contar
  // acentos e maiúsculas) e procura os parecidos entre os cadastrados e entre os outros valores novos.
  function buildLists(entity, rows, ctx) {
    const lists = [];
    for (const f of entity.fields.filter((x) => x.type === 'param')) {
      const options = ctx.params[f.group];
      const matched = new Map();
      const pendingMap = new Map();
      for (const r of rows) {
        if (r.errors.length) continue;
        if (r.pending[f.key] !== undefined) {
          const value = r.pending[f.key];
          const key = equipmentParams.normKey(value);
          if (!pendingMap.has(key)) pendingMap.set(key, { key, spellings: new Map(), lines: [] });
          const e = pendingMap.get(key);
          e.spellings.set(value, (e.spellings.get(value) || 0) + 1);
          e.lines.push(r.line);
        } else if (r.data[f.key]) {
          const code = r.data[f.key];
          if (!matched.has(code)) matched.set(code, { code, count: 0, spellings: new Set() });
          const m = matched.get(code);
          m.count++;
          if (r.raw_values[f.key]) m.spellings.add(r.raw_values[f.key]);
        }
      }
      const pendingList = [...pendingMap.values()]
        .map((e) => {
          // Grafia mais usada vira o nome da opção nova
          const value = [...e.spellings.entries()].sort((a, b) => b[1] - a[1])[0][0];
          return { key: e.key, value, spellings: [...e.spellings.keys()], count: e.lines.length, lines: e.lines };
        })
        .sort((a, b) => b.count - a.count || a.value.localeCompare(b.value));
      const accepted = [];
      for (const p of pendingList) {
        p.similar = equipmentParams
          .findSimilar(options, p.value)
          .slice(0, 3)
          .map((s) => ({ kind: 'EXISTING', code: s.option.code, label: s.option.label, score: Math.round(s.score * 100) / 100 }));
        // Parecido com outro valor novo da própria planilha (que aparece em mais linhas)
        for (const other of accepted) {
          if (p.similar.length < 3 && equipmentParams.isSimilar(p.value, other.value)) {
            p.similar.push({ kind: 'NEW', key: other.key, label: other.value, score: Math.round(equipmentParams.similarity(p.value, other.value) * 100) / 100 });
          }
        }
        if (!p.similar.length) accepted.push(p);
      }
      lists.push({
        field: f.key,
        label: f.label,
        group: f.group,
        matched: [...matched.values()].map((m) => {
          const opt = options.find((o) => o.code === m.code) || { label: m.code };
          return { code: m.code, label: opt.label, count: m.count, spellings: [...m.spellings].filter((sp) => sp !== opt.label) };
        }),
        new: pendingList.filter((p) => !p.similar.length),
        similar: pendingList.filter((p) => p.similar.length)
      });
    }
    return lists;
  }

  const isBlank = (v) => v === '' || v === null || v === undefined;

  // Calcula o registro final para atualizar ou mesclar, e a lista do que muda.
  function plannedChanges(entity, existing, data, mode) {
    const changes = [];
    const next = { ...existing };
    const keys = [...entity.fields.filter((f) => f.type !== 'project').map((f) => f.key), 'project_id'];
    for (const key of keys) {
      if (!(key in data) || isBlank(data[key])) continue; // vazio na planilha nunca apaga
      if (mode === 'MERGE' && !isBlank(existing[key])) continue;
      const from = existing[key];
      const to = data[key];
      const same = key === entity.keyField ? onlyDigits(from) === onlyDigits(to) && String(from).toUpperCase() === String(to).toUpperCase() : String(from ?? '') === String(to ?? '');
      if (same || (key === 'cpf' && onlyDigits(from) === onlyDigits(to))) continue;
      next[key] = to;
      changes.push({ field: key, from: from ?? '', to });
    }
    return { next, changes };
  }

  function findExisting(entity, keyValue) {
    if (entity.keyField === 'cpf') {
      const digits = onlyDigits(keyValue);
      if (!digits) return null;
      return (
        db
          .prepare("SELECT * FROM employees WHERE REPLACE(REPLACE(REPLACE(cpf, '.', ''), '-', ''), ' ', '') = ?")
          .get(digits) || null
      );
    }
    return db.prepare('SELECT * FROM equipments WHERE UPPER(TRIM(code)) = ?').get(String(keyValue).toUpperCase()) || null;
  }

  function analyze(entity, req, rows, defaultProjectId) {
    if (!Array.isArray(rows)) {
      const err = new Error('Nenhuma linha recebida.');
      err.status = 400;
      throw err;
    }
    if (rows.length > MAX_ROWS) {
      const err = new Error(`A planilha tem ${rows.length} linhas. O limite é ${MAX_ROWS} por importação.`);
      err.status = 400;
      throw err;
    }
    const dp = Number(defaultProjectId) || null;
    if (dp && !canUserAccessProject(req.user, dp)) {
      const err = new Error('Sem permissão na obra de destino.');
      err.status = 403;
      throw err;
    }
    const ctx = {
      allProjects: db.prepare('SELECT id, code, name FROM projects').all(),
      defaultProjectId: dp,
      params: { CATEGORY: equipmentParams.listParams(db, 'CATEGORY'), STATUS: equipmentParams.listParams(db, 'STATUS') }
    };
    const result = rows.map((raw, i) => {
      const line = Number(raw && raw.__line) || i + 2;
      const { data, errors, warnings, pending } = normalizeRow(entity, req, raw || {}, ctx);
      const key = data[entity.keyField];
      let existing = null;
      if (key && errors.length === 0) {
        existing = findExisting(entity, key);
        if (existing && existing.project_id && !canUserAccessProject(req.user, existing.project_id)) {
          errors.push(`${entity.keyField === 'cpf' ? 'CPF' : 'Código/TAG'} já cadastrado em uma obra à qual você não tem acesso.`);
          existing = null;
        }
      }
      const raw_values = {};
      for (const f of entity.fields.filter((x) => x.type === 'param')) raw_values[f.key] = clean((raw || {})[f.key]);
      const row = { index: i, line, data, errors, warnings, pending, raw_values, existing: null, changes: [], merge_changes: [] };
      if (existing) {
        row.existing = { id: existing.id, ...existing };
        if (row.existing.daily_rate !== undefined && !can(req, 'EMPLOYEES', 'view_costs')) row.existing.daily_rate = null;
        if (row.existing.daily_cost !== undefined && !can(req, 'EQUIPMENTS', 'view_costs')) row.existing.daily_cost = null;
        row.changes = plannedChanges(entity, existing, data, 'UPDATE').changes;
        row.merge_changes = plannedChanges(entity, existing, data, 'MERGE').changes;
        // Valor novo de categoria/status: aparece como mudança (o código só existe depois de gravar)
        for (const [key, value] of Object.entries(pending)) {
          row.changes.push({ field: key, from: existing[key] ?? '', to: `${value} (nova opção)` });
          if (isBlank(existing[key])) row.merge_changes.push({ field: key, from: '', to: `${value} (nova opção)` });
        }
      }
      return row;
    });

    // Repetidos dentro da própria planilha (mesma chave em mais de uma linha válida)
    const groups = new Map();
    for (const r of result) {
      if (r.errors.length) continue;
      const k = entity.keyField === 'cpf' ? onlyDigits(r.data.cpf) : String(r.data.code).toUpperCase();
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(r.index);
    }
    for (const r of result) {
      if (r.errors.length) r.status = 'ERROR';
      else {
        const k = entity.keyField === 'cpf' ? onlyDigits(r.data.cpf) : String(r.data.code).toUpperCase();
        const g = groups.get(k);
        r.dup_group = g.length > 1 ? k : null;
        r.dup_lines = g.length > 1 ? g.map((idx) => result[idx].line) : [];
        r.status = r.dup_group ? 'DUP_FILE' : r.existing ? 'EXISTS' : 'NEW';
      }
    }
    const summary = {
      total: result.length,
      new: result.filter((r) => r.status === 'NEW').length,
      exists: result.filter((r) => r.status === 'EXISTS').length,
      dup_file: result.filter((r) => r.status === 'DUP_FILE').length,
      error: result.filter((r) => r.status === 'ERROR').length
    };
    const lists = buildLists(entity, result, ctx);
    return { rows: result, summary, lists };
  }

  // Decide o código de cada valor de categoria/status que não estava na lista, conforme a escolha
  // feita na conferência: USE (usar uma opção existente), SAME_AS (juntar com outro valor novo da
  // planilha) ou CREATE (cadastrar como opção nova). Valor sem nenhum parecido é cadastrado sozinho.
  // As opções novas só são criadas quando alguma linha gravada usa o valor.
  function makeListResolver(lists, listDecisions) {
    const byField = new Map(lists.map((l) => [l.field, l]));
    const decisionsOf = (field) => (listDecisions && typeof listDecisions[field] === 'object' ? listDecisions[field] : {});
    const missing = [];
    for (const l of lists) {
      for (const p of l.similar) {
        const d = decisionsOf(l.field)[p.key];
        if (!d || !['USE', 'SAME_AS', 'CREATE'].includes(String(d.action || '').toUpperCase())) missing.push(`${l.label} "${p.value}"`);
      }
    }
    if (missing.length) {
      return { error: `Decida o que fazer com os valores parecidos com outros já cadastrados: ${missing.join(', ')}.` };
    }
    const resolved = new Map(); // `${field}|${key}` -> code
    const created = [];
    const mapped = [];
    const resolve = (field, key, depth = 0) => {
      const id = `${field}|${key}`;
      if (resolved.has(id)) return resolved.get(id);
      const l = byField.get(field);
      const entry = l && [...l.new, ...l.similar].find((p) => p.key === key);
      if (!entry) throw Object.assign(new Error('Valor de lista não reconhecido. Refaça a conferência.'), { status: 400 });
      const d = decisionsOf(field)[key] || { action: 'CREATE' };
      const action = String(d.action || 'CREATE').toUpperCase();
      let code;
      if (action === 'USE') {
        const opt = db.prepare('SELECT * FROM equipment_params WHERE group_key = ? AND code = ?').get(l.group, String(d.code || ''));
        if (!opt) throw Object.assign(new Error(`${l.label}: a opção escolhida para "${entry.value}" não existe mais.`), { status: 400 });
        code = opt.code;
        mapped.push({ field, label: l.label, from: entry.value, to: opt.label, count: 0 });
      } else if (action === 'SAME_AS' && depth < 3 && d.key && d.key !== key) {
        code = resolve(field, String(d.key), depth + 1);
        const target = db.prepare('SELECT label FROM equipment_params WHERE group_key = ? AND code = ?').get(l.group, code);
        mapped.push({ field, label: l.label, from: entry.value, to: target ? target.label : code, count: 0 });
      } else {
        const exact = equipmentParams.findExact(equipmentParams.listParams(db, l.group), entry.value);
        const opt = exact || equipmentParams.insertParam(db, l.group, { label: entry.value, behavior: d.behavior });
        code = opt.code;
        if (!exact) created.push({ field, label: l.label, value: opt.label, behavior: opt.behavior || '', count: 0 });
      }
      resolved.set(id, code);
      return code;
    };
    return {
      apply(row) {
        for (const [field, value] of Object.entries(row.pending || {})) {
          const key = equipmentParams.normKey(value);
          row.data[field] = resolve(field, key);
          const item =
            created.find((c) => c.field === field && equipmentParams.normKey(c.value) === key) ||
            mapped.find((m) => m.field === field && equipmentParams.normKey(m.from) === key);
          if (item) item.count++;
        }
        // Linhas de equipamentos já existentes também recalculam o que muda com o código final
        row.pending = {};
      },
      report: () => ({ created, mapped })
    };
  }

  function insertRecord(entity, d) {
    if (entity.moduleKey === 'EMPLOYEES') {
      const info = db
        .prepare(`
          INSERT INTO employees (name, cpf, registration_number, role, contract_type, company, phone, daily_rate, aso_expiry, nr_certifications, status, project_id, start_date, end_date)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `)
        .run(
          d.name,
          d.cpf,
          d.registration_number || `FUNC-${Math.floor(100 + Math.random() * 900)}`,
          d.role,
          d.contract_type || 'CLT',
          d.company || 'Axis Construtora',
          d.phone || '',
          Number(d.daily_rate) || 0,
          d.aso_expiry || null,
          d.nr_certifications || 'NR-18',
          d.status || 'ATIVO',
          d.project_id || null,
          d.start_date || '',
          d.end_date || ''
        );
      return Number(info.lastInsertRowid);
    }
    const info = db
      .prepare(`
        INSERT INTO equipments (code, name, category, brand, model, serial_number, ownership, supplier, daily_cost, status, last_maintenance, next_maintenance, project_id, notes, mobilized_at, demobilized_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        d.code,
        d.name,
        d.category,
        d.brand || '',
        d.model || '',
        d.serial_number || '',
        d.ownership || 'PROPRIO',
        d.supplier || '',
        Number(d.daily_cost) || 0,
        d.status || 'OPERACIONAL',
        d.last_maintenance || null,
        d.next_maintenance || null,
        d.project_id || null,
        d.notes || '',
        d.mobilized_at || '',
        d.demobilized_at || ''
      );
    return Number(info.lastInsertRowid);
  }

  function updateRecord(entity, id, next) {
    const cols = [...entity.fields.filter((f) => f.type !== 'project' && f.key !== entity.keyField).map((f) => f.key), 'project_id'];
    const sql = `UPDATE ${entity.table} SET ${cols.map((c) => `${c} = ?`).join(', ')} WHERE id = ?`;
    db.prepare(sql).run(...cols.map((c) => (next[c] === undefined ? null : next[c])), id);
  }

  function validateFinal(entity, d) {
    if (entity.moduleKey === 'EMPLOYEES') return validateEmployeePeriod(d.start_date || '', d.end_date || '');
    if (d.mobilized_at && d.demobilized_at && d.demobilized_at < d.mobilized_at) {
      return 'A desmobilização não pode ser anterior à mobilização.';
    }
    return null;
  }

  for (const [moduleKey, entity] of Object.entries(ENTITIES)) {
    entity.moduleKey = moduleKey;
    const base = `/api/${entity.table}`;

    // Campos do cadastro (para a tela de mapeamento de colunas)
    app.get(`${base}/import/fields`, authenticate, (req, res) => {
      const canSeeCosts = can(req, moduleKey, 'view_costs');
      res.json(
        entity.fields
          .filter((f) => canSeeCosts || !f.cost)
          .map((f) => ({ key: f.key, label: f.label, required: Boolean(f.required) }))
      );
    });

    // Modelo de planilha (com linha de exemplo, listas e instruções)
    app.get(`${base}/import/template`, authenticate, async (req, res, next) => {
      try {
        const opts = { projects: accessibleProjects(req), records: [], includeExample: true, canSeeCosts: can(req, moduleKey, 'view_costs') };
        if (req.query.format === 'csv') {
          res.setHeader('Content-Type', 'text/csv; charset=utf-8');
          res.setHeader('Content-Disposition', `attachment; filename="modelo_${entity.fileName}.csv"`);
          return res.send(workbookToCsv(liveEntity(entity), opts));
        }
        const wb = await buildWorkbook(liveEntity(entity), opts);
        res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        res.setHeader('Content-Disposition', `attachment; filename="modelo_${entity.fileName}.xlsx"`);
        res.send(Buffer.from(await wb.xlsx.writeBuffer()));
      } catch (err) {
        next(err);
      }
    });

    // Exportar a lista atual no mesmo formato do modelo (pode ser corrigida e importada de volta)
    app.get(`${base}/export`, authenticate, async (req, res, next) => {
      try {
        const projects = accessibleProjects(req);
        let ids = projects.map((p) => Number(p.id));
        const pid = Number(req.query.projectId);
        if (pid) {
          if (!canUserAccessProject(req.user, pid)) return res.status(403).json({ error: 'Acesso negado a esta obra.' });
          ids = [pid];
        }
        const records = ids.length
          ? db.prepare(`SELECT * FROM ${entity.table} WHERE project_id IN (${ids.map(() => '?').join(',')}) ORDER BY ${moduleKey === 'EMPLOYEES' ? 'name' : 'code'} ASC`).all(...ids)
          : [];
        const opts = { projects, records, includeExample: false, canSeeCosts: can(req, moduleKey, 'view_costs') };
        const stamp = new Date().toISOString().slice(0, 10);
        if (req.query.format === 'csv') {
          res.setHeader('Content-Type', 'text/csv; charset=utf-8');
          res.setHeader('Content-Disposition', `attachment; filename="${entity.fileName}_${stamp}.csv"`);
          return res.send(workbookToCsv(liveEntity(entity), opts));
        }
        const wb = await buildWorkbook(liveEntity(entity), opts);
        res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        res.setHeader('Content-Disposition', `attachment; filename="${entity.fileName}_${stamp}.xlsx"`);
        res.send(Buffer.from(await wb.xlsx.writeBuffer()));
      } catch (err) {
        next(err);
      }
    });

    // 1) Lê o arquivo e sugere o mapeamento das colunas (não grava nada)
    app.post(`${base}/import/parse`, authenticate, upload.single('file'), async (req, res, next) => {
      try {
        if (!req.file) return res.status(400).json({ error: 'Nenhum arquivo enviado.' });
        const matrix = (await parseUpload(req.file)).map((r) => r.map(clean));
        // Primeira linha não vazia é o cabeçalho
        const headerIdx = matrix.findIndex((r) => r.some(Boolean));
        if (headerIdx < 0) return res.status(400).json({ error: 'A planilha está vazia.' });
        const headers = matrix[headerIdx];
        const body = [];
        for (let i = headerIdx + 1; i < matrix.length; i++) {
          if (matrix[i].some(Boolean)) body.push({ line: i + 1, cells: matrix[i] });
        }
        if (body.length > MAX_ROWS) {
          return res.status(400).json({ error: `A planilha tem ${body.length} linhas. O limite é ${MAX_ROWS} por importação.` });
        }
        const mapping = suggestMapping(entity, headers);
        const canSeeCosts = can(req, moduleKey, 'view_costs');
        const fields = entity.fields
          .filter((f) => canSeeCosts || !f.cost)
          .map((f) => ({ key: f.key, label: f.label, required: Boolean(f.required) }));
        const recognized = fields.every((f) => mapping[f.key] !== undefined);
        res.json({ file_name: req.file.originalname, headers, rows: body, mapping, fields, recognized });
      } catch (err) {
        next(err);
      }
    });

    // 2) Analisa as linhas já mapeadas e classifica (não grava nada)
    app.post(`${base}/import/preview`, authenticate, (req, res, next) => {
      try {
        res.json(analyze(entity, req, req.body.rows, req.body.default_project_id));
      } catch (err) {
        next(err);
      }
    });

    // 3) Grava conforme as decisões, tudo ou nada
    app.post(`${base}/import/commit`, authenticate, (req, res, next) => {
      try {
        const { rows, default_project_id, decisions, list_decisions } = req.body;
        const analysis = analyze(entity, req, rows, default_project_id);
        const resolver = makeListResolver(analysis.lists, list_decisions || {});
        if (resolver.error) return res.status(400).json({ error: resolver.error });
        const decisionByIndex = new Map((Array.isArray(decisions) ? decisions : []).map((d) => [Number(d.index), String(d.action || '').toUpperCase()]));

        const plan = [];
        const usedGroups = new Map();
        const rowErrors = [];
        for (const r of analysis.rows) {
          if (r.status === 'ERROR') {
            plan.push({ row: r, action: 'ERROR' });
            continue;
          }
          let action = decisionByIndex.get(r.index) || (r.existing ? 'IGNORE' : 'CREATE');
          if (!['CREATE', 'IGNORE', 'UPDATE', 'MERGE'].includes(action)) action = 'IGNORE';
          if (action === 'CREATE' && r.existing) rowErrors.push(`Linha ${r.line}: o cadastro já existe, escolha Ignorar, Atualizar ou Mesclar.`);
          if ((action === 'UPDATE' || action === 'MERGE') && !r.existing) action = 'CREATE';
          if (r.dup_group && action !== 'IGNORE') {
            if (usedGroups.has(r.dup_group)) {
              rowErrors.push(`Linhas ${usedGroups.get(r.dup_group)} e ${r.line} têm o mesmo ${entity.keyField === 'cpf' ? 'CPF' : 'Código/TAG'}. Escolha só uma delas.`);
            }
            usedGroups.set(r.dup_group, r.line);
          }
          plan.push({ row: r, action });
        }
        if (rowErrors.length) return res.status(400).json({ error: rowErrors.join(' ') });

        const needsEdit = plan.some((p) => p.action === 'UPDATE' || p.action === 'MERGE');
        if (needsEdit && !can(req, moduleKey, 'edit')) {
          return res.status(403).json({ error: 'Seu perfil não pode alterar cadastros existentes. Use "Ignorar" para os duplicados.' });
        }

        const resType = (ent) => (ent.moduleKey === 'EMPLOYEES' ? 'EMPLOYEE' : 'EQUIPMENT');
        const canAccess = (pid) => canUserAccessProject(req.user, pid);
        // Grava a linha e as movimentações dela juntas; se algo falhar, desfaz só esta linha.
        const withMovements = (fn) => {
          db.exec('SAVEPOINT import_row');
          try {
            const planned = fn();
            let error = planned.error || null;
            const id = planned.id;
            if (!error) {
              const applied = resMov.applyPlan(db, resType(entity), id, planned.plan, { user: req.user, source: 'IMPORTACAO', canAccess });
              error = applied.error || null;
              if (!error) resMov.recomputeMirror(db, resType(entity), id);
            }
            if (error) db.exec('ROLLBACK TO import_row');
            db.exec('RELEASE import_row');
            return error;
          } catch (err) {
            db.exec('ROLLBACK TO import_row');
            db.exec('RELEASE import_row');
            throw err;
          }
        };
        const counts = { created: 0, updated: 0, ignored: 0, error: 0 };
        const results = [];
        const touchedProjects = new Set();
        const run = () => {
          for (const { row, action } of plan) {
            if (action === 'ERROR') {
              counts.error++;
              results.push({ line: row.line, action: 'ERROR', message: row.errors.join(' ') });
              continue;
            }
            if (action === 'IGNORE') {
              counts.ignored++;
              results.push({ line: row.line, action: 'IGNORE', message: '' });
              continue;
            }
            resolver.apply(row);
            if (action === 'CREATE') {
              const d = { ...row.data };
              for (const f of entity.fields) {
                if (f.type === 'enum' && !d[f.key] && f.default) d[f.key] = f.default;
              }
              const msg = validateFinal(entity, d);
              if (msg) {
                counts.error++;
                results.push({ line: row.line, action: 'ERROR', message: msg });
                continue;
              }
              const movErr = withMovements(() => {
                const newId = insertRecord(entity, d);
                const created = db.prepare(`SELECT * FROM ${entity.table} WHERE id = ?`).get(newId);
                return { ...resMov.planCadastroChange(db, resType(entity), null, created, {}), id: newId };
              });
              if (movErr) {
                counts.error++;
                results.push({ line: row.line, action: 'ERROR', message: movErr });
                continue;
              }
              touchedProjects.add(d.project_id);
              counts.created++;
              results.push({ line: row.line, action: 'CREATE', message: '' });
              continue;
            }
            const existing = db.prepare(`SELECT * FROM ${entity.table} WHERE id = ?`).get(row.existing.id);
            const { next, changes } = plannedChanges(entity, existing, row.data, action);
            const msg = validateFinal(entity, next);
            if (msg) {
              counts.error++;
              results.push({ line: row.line, action: 'ERROR', message: msg });
              continue;
            }
            if (changes.length) {
              // Mudança de obra/datas/status vira movimentação; a data efetiva é a nova data de
              // entrada da planilha quando ela mudou, senão o dia da importação.
              const startCol = entity.moduleKey === 'EMPLOYEES' ? 'start_date' : 'mobilized_at';
              const date = next[startCol] && next[startCol] !== existing[startCol] ? next[startCol] : undefined;
              const movErr = withMovements(() => {
                const planned = resMov.planCadastroChange(db, resType(entity), existing, { ...next, id: existing.id }, { date });
                if (planned.error) return planned;
                updateRecord(entity, existing.id, next);
                return { ...planned, id: existing.id };
              });
              if (movErr) {
                counts.error++;
                results.push({ line: row.line, action: 'ERROR', message: movErr });
                continue;
              }
            }
            touchedProjects.add(existing.project_id);
            touchedProjects.add(next.project_id);
            counts.updated++;
            results.push({ line: row.line, action, message: changes.length ? `${changes.length} campo(s) alterado(s)` : 'Sem alterações' });
          }
        };
        db.exec('BEGIN');
        try {
          run();
          db.exec('COMMIT');
        } catch (err) {
          db.exec('ROLLBACK');
          throw err;
        }
        if (moduleKey === 'EMPLOYEES') syncRdoWorkForce([...touchedProjects]);
        res.json({ ...counts, results, projects: [...touchedProjects].filter(Boolean), options: resolver.report() });
      } catch (err) {
        next(err);
      }
    });
  }
}

module.exports = { registerImportRoutes, isValidCpf, formatCpf, parseDate, parseCsv, ENTITIES };
