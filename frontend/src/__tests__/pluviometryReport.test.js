import { describe, it, expect } from 'vitest';
import { reportRange, recordsInRange, monthlyRows } from '../lib/pluviometryReport';

const today = new Date(2026, 11, 31);
const recs = [
  { record_date: '2026-11-03', rainfall_mm: 12, hours_lost: 2 },
  { record_date: '2026-11-20', rainfall_mm: 0 },
  { record_date: '2026-12-01', rainfall_mm: 4.5, work_impact: 'IMPACTO_PARCIAL' },
  { record_date: '2026-12-30', rainfall_mm: 31 }
];

describe('reportRange', () => {
  it('um mês vai do dia 1 ao último dia', () => {
    expect(reportRange({ period: 'MONTH', year: '2026', month: '02' }, today)).toMatchObject({ from: '2026-02-01', to: '2026-02-28', label: 'FEVEREIRO/2026' });
  });
  it('um ano usa gráfico mensal', () => {
    expect(reportRange({ period: 'YEAR', year: '2026' }, today)).toMatchObject({ from: '2026-01-01', to: '2026-12-31', monthly: true });
  });
  it('últimos 7 dias contam hoje', () => {
    expect(reportRange({ period: 'LAST7' }, today)).toMatchObject({ from: '2026-12-25', to: '2026-12-31' });
  });
  it('intervalo invertido é posto em ordem', () => {
    expect(reportRange({ period: 'CUSTOM', from: '2026-12-10', to: '2026-11-01' }, today)).toMatchObject({ from: '2026-11-01', to: '2026-12-10', label: '01/11/2026 A 10/12/2026' });
  });
  it('filtros da tela juntam ano, mês e datas', () => {
    expect(reportRange({ period: 'SCREEN' }, today, { year: '2026', month: '12', from: '2026-12-15', to: '' })).toMatchObject({ from: '2026-12-15', to: '2026-12-31' });
    expect(reportRange({ period: 'SCREEN' }, today, { year: 'ALL', month: 'ALL', from: '', to: '' }).label).toBe('TODO O PERÍODO');
  });
});

describe('recordsInRange e monthlyRows', () => {
  it('filtra o período e resume por mês', () => {
    const rows = recordsInRange(recs, { from: '2026-11-01', to: '2026-12-31' });
    expect(rows).toHaveLength(4);
    const months = monthlyRows(rows);
    expect(months.map((m) => m.label)).toEqual(['Novembro/2026', 'Dezembro/2026']);
    expect(months[0]).toMatchObject({ bulletins: 2, rainyDays: 1, mm: 12, maxDate: '2026-11-03', impracticable: 1, hoursLost: 2 });
    expect(months[1]).toMatchObject({ mm: 35.5, maxMm: 31, impracticable: 2 });
  });
  it('só o mês (sem ano) da tela', () => {
    expect(recordsInRange(recs, { month: '12' })).toHaveLength(2);
  });
});
