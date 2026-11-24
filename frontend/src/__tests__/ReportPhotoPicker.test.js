import { describe, it, expect } from 'vitest';
import { onePerDay, monthTitle } from '../components/ReportPhotoPicker';

const days = [
  { date: '2026-11-20', items: [{ id: 1 }, { id: 2 }, { id: 3 }] },
  { date: '2026-11-22', items: [{ id: 4 }, { id: 5 }] },
  { date: '2026-11-24', items: [{ id: 6, origin: 'OCORRENCIA', occurrences: [{ id: 12 }] }, { id: 7 }] }
];

describe('1 por dia', () => {
  it('mantém a primeira já marcada e desmarca as outras do dia', () => {
    const r = onePerDay(days, { 1: false, 2: true, 3: true, 4: false, 5: false, 6: false, 7: false });
    expect([1, 2, 3].filter((id) => r[id])).toEqual([2]);
  });
  it('sem nenhuma marcada, marca a primeira que não é evidência', () => {
    const r = onePerDay(days, {});
    expect([4, 5].filter((id) => r[id])).toEqual([4]);
    expect([6, 7].filter((id) => r[id])).toEqual([7]);
  });
  it('nome do mês', () => {
    expect(monthTitle('2026-11')).toBe('novembro de 2026');
  });
});
