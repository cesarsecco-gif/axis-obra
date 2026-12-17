import { expect, it } from 'vitest';
import { matchesReport, period, initialFilters, breakdown } from '../lib/occurrenceReport';

const row = { id: 12, title: 'Sinalização', responsible: 'Ana', occurrence_date: '2024-02-01',
  due_date: '2024-02-29', photos: [{ id: 1 }] };
const matches = (filters, resolved = false) => matchesReport(row, { ...initialFilters, ...filters },
  '2024-02-29','2024-02-29','2024-03-01',resolved);

it('calcula períodos inclusivos na virada do ano e em fevereiro bissexto', () => {
  expect(period('previous', new Date(2024,2,31))).toEqual(['2024-02-01','2024-02-29']);
  expect(period(7, new Date(2025,0,1))).toEqual(['2024-12-26','2025-01-01']);
});
it('cruza filtros e distingue vencimento, ocorrência e resolução ausente', () => {
  const filters = { date:'due_date', deadline:'late', responsible:'Ana', photos:'yes', query:'sinalizacao' };
  expect(matches(filters)).toBe(true);
  expect(matches(filters, true)).toBe(false);
  expect(matches({ ...filters, query:'#12' })).toBe(true);
  expect(matches({ ...filters, photos:'no' })).toBe(false);
  expect(matches({ date:'resolved_at' }, true)).toBe(false);
  expect(matches({})).toBe(false);
});
it('agrupa por mês de vencimento e conta as atendidas', () => {
  expect(breakdown([row,{...row,id:13}], {group:'month',date:'due_date'}, r => r.id === 13))
    .toEqual([{ label:'2024-02', total:2, resolved:1 }]);
});
