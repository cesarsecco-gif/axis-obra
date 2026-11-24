// Leitura do CSV do INMET (portal BDMEP ou Tabela de Estações), horário ou diário, separado por ; ou ,
// Devolve um registro por dia. Dia em que a estação não mediu (-9999 ou vazio em todas as horas)
// vem com no_data: true, para não virar 0 mm.

const stripAccents = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '');
const unquote = (s) => String(s ?? '').replace(/^"|"$/g, '').trim();

// Número ou null quando vazio / -9999 / inválido
export function parseInmetNumber(raw) {
  const cleaned = unquote(raw).replace(',', '.');
  if (!cleaned || cleaned.toLowerCase() === 'null' || /^-9999(\.0+)?$/.test(cleaned)) return null;
  const val = parseFloat(cleaned);
  return Number.isFinite(val) ? val : null;
}

function normalizeDate(rawDate) {
  const clean = unquote(rawDate);
  if (/^\d{4}[-/]\d{2}[-/]\d{2}/.test(clean)) return clean.slice(0, 10).replace(/\//g, '-');
  const m = clean.match(/^(\d{2})[-/](\d{2})[-/](\d{4})/);
  return m ? `${m[3]}-${m[2]}-${m[1]}` : null;
}

const r1 = (v) => Math.round(v * 10) / 10;

export function parseInmetCsv(rawText) {
  const lines = String(rawText || '')
    .replace(/^﻿/, '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

  let stationName = '';
  let stationCode = '';
  let headerIndex = -1;
  let delimiter = ';';

  for (let i = 0; i < Math.min(lines.length, 30); i++) {
    const line = lines[i];
    const lower = stripAccents(line).toLowerCase();
    const value = () => line.split(/[:;]/).map(unquote).filter(Boolean).slice(1).join(' ').trim();
    if (/^(estacao|nome)\s*[:;]/.test(lower)) stationName = value() || stationName;
    if (/^codigo\s*(\(wmo\))?\s*[:;]/.test(lower)) stationCode = value().toUpperCase() || stationCode;
    if (lower.includes('data') && (lower.includes('precipit') || lower.includes('chuva'))) {
      headerIndex = i;
      delimiter = line.includes(';') ? ';' : ',';
      break;
    }
  }

  if (headerIndex === -1) {
    throw new Error('Não encontrei as colunas "Data" e "Precipitação" (ou "Chuva") no arquivo. Confira se é o CSV baixado do INMET.');
  }

  const headers = lines[headerIndex].split(delimiter).map((h) => stripAccents(unquote(h)).toLowerCase());
  const find = (fn) => headers.findIndex(fn);
  const dateCol = find((h) => h.startsWith('data') || h === 'dia');
  const hourCol = find((h) => h.includes('hora'));
  const rainCol = find((h) => h.includes('precipit') || h.includes('chuva'));
  const morningCol = find((h) => h.includes('manh'));
  const afternoonCol = find((h) => h.includes('tarde'));
  const nightCol = find((h) => h.includes('noite'));
  const tempMaxCol = find((h) => h.includes('temp') && h.includes('max'));
  const tempMinCol = find((h) => h.includes('temp') && h.includes('min'));

  if (dateCol === -1 || rainCol === -1) {
    throw new Error('Não encontrei as colunas "Data" e "Precipitação" (ou "Chuva") no arquivo. Confira se é o CSV baixado do INMET.');
  }

  const hasShiftCols = morningCol !== -1 || afternoonCol !== -1 || nightCol !== -1;
  const byDate = new Map();
  let hourly = false;

  for (let i = headerIndex + 1; i < lines.length; i++) {
    const cols = lines[i].split(delimiter);
    const isoDate = normalizeDate(cols[dateCol]);
    if (!isoDate) continue;
    if (!byDate.has(isoDate)) {
      byDate.set(isoDate, { record_date: isoDate, rainfall_mm: 0, morning_mm: 0, afternoon_mm: 0, night_mm: 0, temperature_min: null, temperature_max: null, valid: 0 });
    }
    const e = byDate.get(isoDate);
    const rain = parseInmetNumber(cols[rainCol]);
    const tMax = tempMaxCol !== -1 ? parseInmetNumber(cols[tempMaxCol]) : null;
    const tMin = tempMinCol !== -1 ? parseInmetNumber(cols[tempMinCol]) : null;
    if (tMin !== null && (e.temperature_min === null || tMin < e.temperature_min)) e.temperature_min = tMin;
    if (tMax !== null && (e.temperature_max === null || tMax > e.temperature_max)) e.temperature_max = tMax;
    if (rain === null || rain < 0) continue;
    e.valid++;
    e.rainfall_mm += rain;

    if (hasShiftCols) {
      if (morningCol !== -1) e.morning_mm += parseInmetNumber(cols[morningCol]) || 0;
      if (afternoonCol !== -1) e.afternoon_mm += parseInmetNumber(cols[afternoonCol]) || 0;
      if (nightCol !== -1) e.night_mm += parseInmetNumber(cols[nightCol]) || 0;
    } else if (hourCol !== -1 && unquote(cols[hourCol])) {
      // Arquivo horário: soma por turno (ex.: "1200 UTC", "14:00", "0800")
      hourly = true;
      const digits = unquote(cols[hourCol]).replace(/\D/g, '');
      const h = digits.length >= 2 ? parseInt(digits.slice(0, 2), 10) : 12;
      if (h >= 6 && h < 12) e.morning_mm += rain;
      else if (h >= 12 && h < 18) e.afternoon_mm += rain;
      else e.night_mm += rain;
    } else {
      // Arquivo diário (leitura 12 UTC): o total do dia vai para a Tarde
      e.afternoon_mm += rain;
    }
  }

  const rows = Array.from(byDate.values())
    .sort((a, b) => a.record_date.localeCompare(b.record_date))
    .map(({ valid, ...e }) => ({
      ...e,
      rainfall_mm: r1(e.rainfall_mm),
      morning_mm: r1(e.morning_mm),
      afternoon_mm: r1(e.afternoon_mm),
      night_mm: r1(e.night_mm),
      no_data: valid === 0
    }));

  if (!rows.length) throw new Error('O arquivo não tem nenhuma linha com data válida.');

  return {
    rows,
    stationName,
    stationCode,
    granularity: hourly || hasShiftCols ? 'HORARIO' : 'DIARIO',
    firstDate: rows[0].record_date,
    lastDate: rows[rows.length - 1].record_date
  };
}
