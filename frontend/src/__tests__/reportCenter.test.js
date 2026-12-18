import { it, expect } from 'vitest';
import { allowedSources, buildReport, record, defaults, filterRecords } from '../lib/reportCenter';

const data = {
  id: 4,
  project_id: 2,
  project_code: 'PR',
  status: 'ABERTA',
  title: 'Sinalização',
  occurrence_date: '2026-01-01',
  photos: [{ image_url: '/a' }, { image_url: '/b' }],
};
const occ = record('OCCURRENCES', data, new Set(['ATENDIDA']));
const employee = record('EMPLOYEES', { ...data, name: 'Teste', cpf: 'privado', daily_rate: 123 });
const dates = ['2026-01-01', '2026-01-31'];

it('exige permissão de exportação nas fontes com essa regra', () => {
  expect(
    allowedSources({
      permissions: {
        OCCURRENCES: { view: true },
        PHOTOS: { view: true, special: { export: true } },
        RDO: { view: true },
      },
    }),
  ).toEqual(['PHOTOS', 'RDO']);
  expect(allowedSources({ permissions: 'ALL' })).toHaveLength(6);
});

it('restringe obra e período, mantendo a posição atual sem dados de custo ou CPF', () => {
  const rows = [occ, employee];
  expect(filterRecords(rows, {}, ['3'], '', dates)).toEqual([]);
  expect(filterRecords(rows, {}, ['2'], 'sinalizacao', dates)).toEqual([occ]);
  expect(filterRecords(rows, {}, ['2'], '', ['2026-02-01', ''])).toEqual([employee]);
  expect(JSON.stringify(employee)).not.toMatch(/privado|123/);
});

it('reconhece encerramento configurado e filtra pendências', () => {
  const done = record('OCCURRENCES', { ...data, status: 'VERIFICADA' }, new Set(['VERIFICADA']));
  expect(filterRecords([occ, done], { open: true }, ['2'], '', dates)).toEqual([occ]);
});

it('seleciona fotos e mantém os totais restritos ao resultado', () => {
  const report = buildReport([occ], { ...defaults, images: true }, dates, new Set(['OCCURRENCES:4:0']));
  expect(report.items[0].images).toEqual(['/b']);
  expect(report.groups).toEqual([['Ocorrências', 1]]);
  expect(report.metrics).toContain('Ocorrências abertas: 1');
  expect(buildReport([occ], { ...defaults, details: false }, dates, new Set()).items).toEqual([]);
});
