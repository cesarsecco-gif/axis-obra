import { describe, it, expect } from 'vitest';
import { parseInmetCsv, parseInmetNumber } from '../lib/inmetCsv';

const HOURLY = `REGIAO:;S
UF:;PR
ESTACAO:;MARINGA
CODIGO (WMO):;A835
Data;Hora UTC;PRECIPITAÇÃO TOTAL, HORÁRIO (mm);TEMPERATURA MÁXIMA NA HORA ANT. (AUT) (°C);TEMPERATURA MÍNIMA NA HORA ANT. (AUT) (°C)
2026/10/01;0900 UTC;1,2;20,1;18,0
2026/10/01;1300 UTC;3,0;27,5;24,0
2026/10/01;2000 UTC;0,4;22,0;19,5
2026/10/02;0900 UTC;-9999;-9999;-9999
2026/10/02;1300 UTC;;;
2026/10/03;1300 UTC;0;30;21
`;

describe('parseInmetCsv', () => {
  it('lê o CSV horário do INMET: estação, turnos, temperaturas e dia sem dado', () => {
    const r = parseInmetCsv(HOURLY);
    expect(r.stationCode).toBe('A835');
    expect(r.stationName).toBe('MARINGA');
    expect(r.granularity).toBe('HORARIO');
    expect(r.firstDate).toBe('2026-10-01');
    expect(r.lastDate).toBe('2026-10-03');
    const d1 = r.rows[0];
    expect(d1).toMatchObject({ rainfall_mm: 4.6, morning_mm: 1.2, afternoon_mm: 3, night_mm: 0.4, temperature_min: 18, temperature_max: 27.5, no_data: false });
    expect(r.rows[1]).toMatchObject({ record_date: '2026-10-02', no_data: true });
    expect(r.rows[2]).toMatchObject({ rainfall_mm: 0, no_data: false });
  });

  it('arquivo diário põe o total do dia na Tarde', () => {
    const r = parseInmetCsv('Data;Chuva (mm)\n05/10/2026;12,5\n06/10/2026;0\n');
    expect(r.granularity).toBe('DIARIO');
    expect(r.rows[0]).toMatchObject({ record_date: '2026-10-05', rainfall_mm: 12.5, afternoon_mm: 12.5 });
  });

  it('avisa quando o arquivo não tem as colunas esperadas', () => {
    expect(() => parseInmetCsv('a;b\n1;2')).toThrow(/Precipitação/);
  });

  it('-9999 e vazio não viram zero', () => {
    expect(parseInmetNumber('-9999')).toBeNull();
    expect(parseInmetNumber('')).toBeNull();
    expect(parseInmetNumber('0')).toBe(0);
    expect(parseInmetNumber('"2,4"')).toBe(2.4);
  });
});
