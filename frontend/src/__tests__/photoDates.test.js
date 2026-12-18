import { expect, it } from 'vitest';
import { matchesPhotoDate } from '../lib/photoDates';

it('filtra o dia registrado sem deslocar a data pelo fuso', () => {
  const day = '2026-12-31';
  expect(matchesPhotoDate(day + 'T23:55:00-03:00', day, day)).toBe(true);
  expect(matchesPhotoDate('2027-01-01', day, day)).toBe(false);
});
it('inclui os extremos na virada do ano', () => {
  const dates = ['2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02', null];
  expect(dates.filter(d => matchesPhotoDate(d, dates[1], dates[2]))).toEqual(dates.slice(1, 3));
  expect(dates.filter(d => matchesPhotoDate(d, dates[2], dates[1]))).toEqual([]);
});
it('aceita um limite e restaura fotos sem data ao limpar', () => {
  expect(matchesPhotoDate(null, '', '')).toBe(true);
  expect(matchesPhotoDate('2026-12-01', '', '2026-12-02')).toBe(true);
  expect(matchesPhotoDate('2026-12-01', '2026-12-02', '')).toBe(false);
});
