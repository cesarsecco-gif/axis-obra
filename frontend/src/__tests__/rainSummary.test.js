import { expect, it } from 'vitest';
import { afternoonRain, bulletinSummary } from '../lib/rainSummary';

it('distingue boletins de duas obras na mesma data', () => {
  const records = [1, 2].map(project_id => ({ project_id, record_date: '2026-09-22' }));
  expect(bulletinSummary(records)).toBe('2 boletins em 1 data');
  expect(bulletinSummary([])).toBe('0 boletins em 0 datas');
});

it('não repete na tarde a chuva de outros turnos', () => {
  expect(afternoonRain({ morning_mm: 5, afternoon_mm: 0, rainfall_mm: 5 })).toBe(0);
  expect(afternoonRain({ night_mm: 3, rainfall_mm: 3 })).toBe(0);
  expect(afternoonRain({ morning_mm: 3, afternoon_mm: 2, rainfall_mm: 5 })).toBe(2);
  expect(afternoonRain({ rainfall_mm: 7 })).toBe(7);
});
