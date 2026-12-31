// Escolhas do "Gerar relatório" do Módulo 7 (Pluviometria): tipo, período e intervalo de datas.

export const REPORT_TYPES = [
  {
    value: 'COMPLETO',
    label: 'Analítico completo',
    hint: 'Gráfico, os quatro quadros (classes, top 5, semanas, turnos) e os registros diários.'
  },
  {
    value: 'RESUMO',
    label: 'Resumo analítico',
    hint: 'Gráfico e os quatro quadros, sem a lista dia a dia.'
  },
  {
    value: 'MENSAL',
    label: 'Resumo por mês',
    hint: 'Gráfico mensal e uma linha por mês: chuva, dias com chuva, maior chuva, dias impraticáveis e horas paradas.'
  },
  {
    value: 'DIARIO',
    label: 'Registros diários',
    hint: 'Só a tabela dia a dia, com manhã, tarde, noite, total e paralisação.'
  }
];

export const PERIODS = [
  { value: 'SCREEN', label: 'Igual aos filtros da tela' },
  { value: 'MONTH', label: 'Um mês' },
  { value: 'YEAR', label: 'Um ano' },
  { value: 'LAST7', label: 'Últimos 7 dias' },
  { value: 'LAST30', label: 'Últimos 30 dias' },
  { value: 'CUSTOM', label: 'Intervalo de datas' },
  { value: 'ALL', label: 'Todo o período' }
];

export const MONTH_NAMES = [
  'Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho',
  'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro'
];

const pad = (n) => String(n).padStart(2, '0');
const iso = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const br = (s) => (s ? `${s.slice(8, 10)}/${s.slice(5, 7)}/${s.slice(0, 4)}` : '');
const lastDay = (y, m) => new Date(Number(y), Number(m), 0).getDate();

// Intervalo [from, to] (datas ISO, vazio = sem limite) e o texto do período para o cabeçalho.
// screen = filtros da tela { year, month, from, to } ('ALL' = sem filtro).
export function reportRange(cfg, today = new Date(), screen = {}) {
  const t = iso(today);
  if (cfg.period === 'MONTH') {
    const y = cfg.year;
    const m = pad(cfg.month);
    return { from: `${y}-${m}-01`, to: `${y}-${m}-${pad(lastDay(y, m))}`, label: `${MONTH_NAMES[Number(m) - 1].toUpperCase()}/${y}`, year: String(y), monthly: false };
  }
  if (cfg.period === 'YEAR') {
    return { from: `${cfg.year}-01-01`, to: `${cfg.year}-12-31`, label: `ANO ${cfg.year}`, year: String(cfg.year), monthly: true };
  }
  if (cfg.period === 'LAST7' || cfg.period === 'LAST30') {
    const d = new Date(today.getFullYear(), today.getMonth(), today.getDate() - (cfg.period === 'LAST7' ? 6 : 29));
    return { from: iso(d), to: t, label: `${br(iso(d))} A ${br(t)}`, monthly: false };
  }
  if (cfg.period === 'CUSTOM') {
    const [from, to] = [cfg.from || '', cfg.to || ''].sort((a, b) => (a && b ? a.localeCompare(b) : 0));
    return { from, to, label: from || to ? `${from ? br(from) : 'INÍCIO'} A ${to ? br(to) : 'HOJE'}` : 'TODO O PERÍODO', monthly: spanDays(from, to) > 62 };
  }
  if (cfg.period === 'SCREEN') {
    let from = screen.from || '';
    let to = screen.to || '';
    const y = screen.year && screen.year !== 'ALL' ? screen.year : '';
    const m = screen.month && screen.month !== 'ALL' ? screen.month : '';
    if (y && m) {
      from = maxDate(from, `${y}-${m}-01`);
      to = minDate(to, `${y}-${m}-${pad(lastDay(y, m))}`);
    } else if (y) {
      from = maxDate(from, `${y}-01-01`);
      to = minDate(to, `${y}-12-31`);
    }
    const label = y && m && !screen.from && !screen.to
      ? `${MONTH_NAMES[Number(m) - 1].toUpperCase()}/${y}`
      : y && !m && !screen.from && !screen.to
        ? `ANO ${y}`
        : from || to
          ? `${from ? br(from) : 'INÍCIO'} A ${to ? br(to) : 'HOJE'}`
          : 'TODO O PERÍODO';
    return { from, to, label, year: y || 'ALL', month: m, monthly: !m && !screen.from && !screen.to };
  }
  return { from: '', to: '', label: 'TODO O PERÍODO', monthly: true };
}

function maxDate(a, b) { return !a ? b : a > b ? a : b; }
function minDate(a, b) { return !a ? b : a < b ? a : b; }
function spanDays(from, to) {
  if (!from || !to) return Infinity;
  return (new Date(to) - new Date(from)) / 86400000 + 1;
}

// Só o mês (filtro de mês sem ano) também vale para "Igual aos filtros da tela".
export function recordsInRange(records, { from, to, month } = {}) {
  return records
    .filter((r) => {
      const d = String(r.record_date || '').slice(0, 10);
      if (from && d < from) return false;
      if (to && d > to) return false;
      if (month && d.slice(5, 7) !== month) return false;
      return true;
    })
    .sort((a, b) => String(a.record_date).localeCompare(String(b.record_date)));
}

export function isImpracticable(r) {
  return (
    (Number(r.rainfall_mm) || 0) >= 10 ||
    r.work_impact === 'PARALISACAO_TOTAL' ||
    r.work_impact === 'IMPACTO_PARCIAL' ||
    r.afternoon_weather === 'IMPRATICAVEL'
  );
}

// Uma linha por mês, em ordem cronológica.
export function monthlyRows(records) {
  const map = new Map();
  records.forEach((r) => {
    const d = String(r.record_date || '').slice(0, 10);
    const key = d.slice(0, 7);
    if (key.length < 7) return;
    if (!map.has(key)) {
      const [y, m] = key.split('-');
      map.set(key, { key, label: `${MONTH_NAMES[Number(m) - 1]}/${y}`, bulletins: 0, dates: new Set(), rainyDays: 0, mm: 0, maxMm: 0, maxDate: '', impracticable: 0, hoursLost: 0 });
    }
    const row = map.get(key);
    const mm = Number(r.rainfall_mm) || 0;
    row.bulletins += 1;
    row.dates.add(d);
    if (mm > 0) row.rainyDays += 1;
    row.mm = Number((row.mm + mm).toFixed(1));
    if (mm > row.maxMm) {
      row.maxMm = mm;
      row.maxDate = d;
    }
    if (isImpracticable(r)) row.impracticable += 1;
    row.hoursLost = Number((row.hoursLost + (Number(r.hours_lost) || 0)).toFixed(1));
  });
  return [...map.values()]
    .sort((a, b) => a.key.localeCompare(b.key))
    .map(({ dates, ...row }) => ({ ...row, days: dates.size }));
}
