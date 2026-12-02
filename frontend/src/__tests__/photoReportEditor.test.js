import { describe, it, expect } from 'vitest';
import { inRange, defaultReportDate } from '../components/PhotoReportEditor';

describe('relatório por data ou período', () => {
  it('filtra pelo dia ou pelo período, com as pontas incluídas', () => {
    expect(inRange('2026-12-01', '2026-12-01', '2026-12-01')).toBe(true);
    expect(inRange('2026-12-02', '2026-12-01', '2026-12-01')).toBe(false);
    expect(inRange('2026-11-30', '2026-11-01', '2026-11-30')).toBe(true);
    expect(inRange('', '2026-11-01', '2026-11-30')).toBe(false);
  });
  it('data padrão é a da foto mais recente escolhida', () => {
    const photos = [{ id: 1, taken_at: '2026-11-03' }, { id: 2, taken_at: '2026-11-20' }];
    expect(defaultReportDate(photos, [1, 2])).toBe('2026-11-20');
  });
});
