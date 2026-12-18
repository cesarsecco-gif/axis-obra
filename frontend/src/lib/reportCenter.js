import { can, formatDateBR } from '../api';
import { period } from './occurrenceReport';

export const sources = {
  OCCURRENCES: ['Ocorrências', 'occurrences', 'occurrence_date'],
  PHOTOS: ['Registro fotográfico', 'photos', 'taken_at'],
  RDO: ['Diário de obras', 'rdo', 'rdo_date'],
  PLUVIOMETRY: ['Pluviometria', 'pluviometry', 'record_date'],
  EMPLOYEES: ['Funcionários', 'employees'],
  EQUIPMENTS: ['Equipamentos', 'equipments'],
};

export const allowedSources = (user) =>
  Object.keys(sources).filter((key) =>
    can(user, key, ['PHOTOS', 'OCCURRENCES'].includes(key) ? 'export' : 'view'),
  );

export const defaults = {
  title: 'Relatório de acompanhamento',
  header: 'AXIS OBRA',
  footer: 'Uso interno',
  range: '30',
  from: '',
  to: '',
  summary: true,
  chart: true,
  details: true,
  images: false,
  group: 'module',
  notes: true,
};

export const presets = [
  { name: 'Reunião semanal', range: '7', modules: ['OCCURRENCES', 'RDO', 'PLUVIOMETRY'] },
  { name: 'Pendências em aberto', range: 'all', modules: ['OCCURRENCES'], open: true, group: 'responsible' },
  {
    name: 'Balanço mensal',
    range: 'previous',
    modules: Object.keys(sources).filter((k) => sources[k][2]),
    details: false,
  },
  { name: 'Registro fotográfico', modules: ['PHOTOS'], images: true },
];

export function bounds(config) {
  if (config.range === 'all') return ['', ''];
  if (config.range === 'custom') return [config.from, config.to];
  return period(config.range);
}

const clean = (s) => String(s || '').replaceAll('_', ' ');
export function record(module, row, resolved) {
  const [label, , field] = sources[module];
  const date = row[field]?.slice(0, 10) || '';
  const item = {
    key: module + ':' + row.id,
    module: label,
    dated: !!field,
    date,
    projectId: String(row.project_id),
    project: row.project_code || row.project_name,
    status: clean(row.status),
    responsible: row.responsible || row.author_name || '',
    images: [],
    note: '',
  };
  switch (module) {
    case 'OCCURRENCES':
      return {
        ...item,
        title: '#' + row.id + ' ' + row.title,
        open: !resolved.has(row.status),
        note: [
          clean(row.severity),
          row.responsible,
          row.due_date && 'Prazo ' + formatDateBR(row.due_date),
          row.description,
          row.action_taken,
        ]
          .filter(Boolean)
          .join(' · '),
        images: (row.photos || []).map((p) => p.image_url).filter(Boolean),
      };
    case 'PHOTOS':
      return {
        ...item,
        title: row.title,
        status: clean(row.stage),
        note: row.description,
        images: [row.image_url].filter(Boolean),
      };
    case 'RDO':
      return {
        ...item,
        title: 'Folha ' + row.folio_number,
        status: row.status === 'final' ? 'Finalizada' : 'Rascunho',
        note: [clean(row.weather_condition), row.contractor_notes].filter(Boolean).join(' · '),
      };
    case 'PLUVIOMETRY':
      return {
        ...item,
        title: Number(row.rainfall_mm).toLocaleString('pt-BR') + ' mm',
        status: Number(row.rainfall_mm) > 0 ? 'Com chuva' : 'Sem chuva',
        note: (row.hours_lost || 0) + ' h paralisadas',
        mm: Number(row.rainfall_mm) || 0,
      };
    case 'EMPLOYEES':
      return { ...item, title: row.name, note: row.role };
    case 'EQUIPMENTS':
      return { ...item, title: row.code + ' · ' + row.name, note: row.category };
  }
}

export function filterRecords(rows, config, projects, query, dates) {
  const [from, to] = dates;
  const normalize = (s) =>
    s
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase();
  const search = normalize(query.trim());
  return rows
    .filter(
      (r) =>
        projects.includes(r.projectId) &&
        (!r.dated || ((!from || r.date >= from) && (!to || (r.date && r.date <= to)))) &&
        (!config.open || r.open) &&
        (!search ||
          normalize([r.project, r.title, r.status, r.note, r.responsible].join(' ')).includes(search)),
    )
    .sort((a, b) => b.date.localeCompare(a.date));
}

export function buildReport(rows, config, dates, excludedPhotos) {
  const groups = new Map();
  for (const r of rows) {
    const name = r[config.group] || 'Sem informação';
    groups.set(name, (groups.get(name) || 0) + 1);
  }
  const rain = rows.filter((r) => r.mm !== undefined);
  const scope = [...new Set(rows.map((r) => r.project))].join(', ');
  const periodText = rows.some((r) => r.date)
    ? dates.some(Boolean)
      ? [
          dates[0] ? formatDateBR(dates[0]) : 'Início',
          dates[1] ? formatDateBR(dates[1]) : 'sem limite final',
        ].join(' a ')
      : 'Todo o período'
    : '';
  const subtitle = [
    scope,
    periodText,
    rows.some((r) => !r.date) && 'Cadastros na posição atual',
    rows.length + ' registros',
  ]
    .filter(Boolean)
    .join(' · ');
  const metrics = [
    new Set(rows.map((r) => r.projectId)).size +
      ' obra(s) · ' +
      new Set(rows.filter((r) => r.date).map((r) => r.date)).size +
      ' data(s) com registros',
  ];
  const occurrences = rows.filter((r) => r.open !== undefined);
  if (occurrences.length) {
    const open = occurrences.filter((r) => r.open).length;
    metrics.push('Ocorrências abertas: ' + open);
    metrics.push(
      'Taxa de atendimento: ' + Math.round((100 * (occurrences.length - open)) / occurrences.length) + '%',
    );
  }
  const sheets = rows.filter((r) => r.module === sources.RDO[0]);
  if (sheets.length)
    metrics.push(
      'Folhas finalizadas: ' +
        sheets.filter((r) => r.status === 'Finalizada').length +
        ' de ' +
        sheets.length,
    );
  for (const key of ['EMPLOYEES', 'EQUIPMENTS', 'PHOTOS']) {
    const count = rows.filter((r) => r.module === sources[key][0]).length;
    if (count) metrics.push(sources[key][0] + ': ' + count);
  }
  if (rain.length)
    metrics.push(
      'Chuva somada nos boletins: ' +
        rain
          .reduce((n, r) => n + r.mm, 0)
          .toFixed(1)
          .replace('.', ',') +
        ' mm',
    );
  return {
    ...config,
    subtitle,
    metrics: config.summary ? metrics : [],
    groups: config.chart ? [...groups].sort((a, b) => b[1] - a[1]) : [],
    items: config.details
      ? rows.map((r) => ({
          heading: [r.date ? formatDateBR(r.date) : 'Atual', r.project, r.module, r.status]
            .filter(Boolean)
            .join(' · '),
          title: r.title,
          note: config.notes ? r.note : '',
          images: config.images ? r.images.filter((_, i) => !excludedPhotos.has(r.key + ':' + i)) : [],
        }))
      : [],
  };
}
