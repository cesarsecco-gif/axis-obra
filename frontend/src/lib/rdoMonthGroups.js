// Agrupa as folhas de RDO por mês para a lista "RDOs no intervalo".
// Cada mês traz o resumo (total, finalizadas, rascunho) e as semanas do calendário
// (segunda a domingo), com os dias fora do mês como null.

import { isFinalRdo, inPeriod } from './rdoCounts';

export const MONTH_NAMES_PT = [
  'Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho',
  'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro'
];

export const WEEKDAYS_PT = ['Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb', 'Dom'];

const pad = (n) => String(n).padStart(2, '0');

// "2026-11" -> "Novembro de 2026"
export function monthTitle(month) {
  const [y, m] = String(month || '').split('-').map(Number);
  if (!y || !m) return '';
  return `${MONTH_NAMES_PT[m - 1]} de ${y}`;
}

function daysInMonth(y, m) {
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

// 0 = segunda ... 6 = domingo
function weekdayMon(y, m, d) {
  return (new Date(Date.UTC(y, m - 1, d)).getUTCDay() + 6) % 7;
}

// Lista de meses "AAAA-MM" entre duas datas (inclusive).
function monthsBetween(from, to) {
  const out = [];
  let [y, m] = from.slice(0, 7).split('-').map(Number);
  const [ty, tm] = to.slice(0, 7).split('-').map(Number);
  while (y < ty || (y === ty && m <= tm)) {
    out.push(`${y}-${pad(m)}`);
    m += 1;
    if (m > 12) { m = 1; y += 1; }
    if (out.length > 240) break; // proteção contra intervalos absurdos
  }
  return out;
}

/**
 * @param {Array} rdos folhas da obra (qualquer período)
 * @param {{fromDate?: string, toDate?: string}} period
 * @returns {Array<{month, title, total, finalCount, draftCount, weeks}>} meses do mais recente ao mais antigo
 */
export function groupRdosByMonth(rdos, { fromDate = '', toDate = '' } = {}) {
  const byDate = new Map();
  for (const r of rdos || []) {
    if (!r?.rdo_date || !inPeriod(r.rdo_date, fromDate, toDate)) continue;
    byDate.set(r.rdo_date, r);
  }
  if (byDate.size === 0) return [];

  const dates = [...byDate.keys()].sort();
  const first = fromDate || dates[0];
  const last = toDate || dates[dates.length - 1];
  // Só mostra meses que têm pelo menos uma folha.
  const months = monthsBetween(first, last).filter((mk) => dates.some((d) => d.startsWith(mk)));

  return months
    .map((mk) => {
      const [y, m] = mk.split('-').map(Number);
      const total = daysInMonth(y, m);
      const cells = [];
      for (let i = 0; i < weekdayMon(y, m, 1); i++) cells.push(null);
      let count = 0;
      let finalCount = 0;
      for (let d = 1; d <= total; d++) {
        const date = `${mk}-${pad(d)}`;
        const rec = byDate.get(date) || null;
        if (rec) {
          count += 1;
          if (isFinalRdo(rec)) finalCount += 1;
        }
        cells.push({ date, day: d, rec, inRange: inPeriod(date, fromDate, toDate) });
      }
      while (cells.length % 7) cells.push(null);
      const weeks = [];
      for (let i = 0; i < cells.length; i += 7) weeks.push(cells.slice(i, i + 7));
      return {
        month: mk,
        title: monthTitle(mk),
        total: count,
        finalCount,
        draftCount: count - finalCount,
        weeks
      };
    })
    .reverse();
}
