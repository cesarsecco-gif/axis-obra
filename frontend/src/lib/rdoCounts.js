// Regra única de contagem das folhas de RDO, usada no painel e no módulo de RDO.
// É a mesma regra do servidor (/api/dashboard): folha com status 'final' é finalizada;
// qualquer outro status conta como rascunho.

export const isFinalRdo = (rdo) => rdo?.status === 'final';

export function inPeriod(date, fromDate, toDate) {
  if (!date) return false;
  if (fromDate && date < fromDate) return false;
  if (toDate && date > toDate) return false;
  return true;
}

// Conta as folhas de uma lista (já restrita a uma obra) dentro do período.
export function countRdos(list, { fromDate = '', toDate = '' } = {}) {
  let total = 0;
  let finalCount = 0;
  for (const r of list || []) {
    if (!inPeriod(r.rdo_date, fromDate, toDate)) continue;
    total += 1;
    if (isFinalRdo(r)) finalCount += 1;
  }
  return { total, finalCount, draftCount: total - finalCount };
}

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

export const folhas = (n) => plural(n, 'folha', 'folhas');

// "1 finalizada de 92 folhas" — o número só aparece quando a contagem terminou.
export function finalOfTotalLabel({ finalCount, total }) {
  return `${finalCount} ${finalCount === 1 ? 'finalizada' : 'finalizadas'} de ${folhas(total)}`;
}

export function draftLabel({ draftCount }) {
  return `${draftCount} em rascunho`;
}

const MONTHS_PT = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];

// "2026-11" -> "nov/2026"
export function monthLabel(month) {
  const [y, m] = String(month || '').split('-').map(Number);
  if (!y || !m) return '';
  return `${MONTHS_PT[m - 1]}/${y}`;
}
