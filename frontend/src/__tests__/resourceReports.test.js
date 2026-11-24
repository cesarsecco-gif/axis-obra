import { describe, it, expect } from 'vitest';
import { equipmentReportHtml, rdoResourcesAnnexHtml, paginateRows, ROWS_PER_PAGE, resourcesStatusText } from '../lib/resourceReports';
import { createLatestGate } from '../lib/latestGate';

const row = (over = {}) => ({
  equipment_id: 1,
  code: 'ROL-01',
  description: 'Rolo compactador – CAT CS56 – Rolos',
  anterior: true,
  atual: true,
  mobilizado: false,
  desmobilizado: false,
  incomplete: false,
  notes: [],
  ...over
});
const reportData = (rows, extra = {}) => ({
  report: { month: '2026-11', rows, rule: 'PERÍODO ANTERIOR: alocado no último dia do mês anterior.' },
  settings: { contract_number: 'CO141/2025 - DT', contractor_company: 'Consórcio X', banner_text: 'AXIS', banner_mode: 'TEXT' },
  project: { id: 1, code: 'PR-317', name: 'Rodovia' },
  closure: { id: 9, revision: 2, status: 'CLOSED', month: '2026-11' },
  preview: false,
  ...extra
});
const bodyCells = (html) => {
  const tbody = html.split('<tbody>')[1].split('</tbody>')[0];
  return [...tbody.matchAll(/<tr>([\s\S]*?)<\/tr>/g)].map((m) => [...m[1].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map((c) => c[1].trim()));
};

describe('relatório EQUIPAMENTOS E MÁQUINAS', () => {
  it('segue a estrutura: título, CÓDIGO, DESCRIÇÃO e QUANTIDADES com as quatro colunas', () => {
    const html = equipmentReportHtml(reportData([row()]));
    expect(html).toContain('EQUIPAMENTOS E MÁQUINAS');
    for (const h of ['CÓDIGO', 'DESCRIÇÃO', 'QUANTIDADES', 'PERÍODO ANTERIOR', 'PERÍODO ATUAL', 'MOBILIZADO', 'DESMOBILIZADO']) expect(html).toContain(h);
    expect(html).toContain('NOVEMBRO/2026');
    expect(html).toContain('PR-317 - Rodovia');
    expect(html).toContain('EMISSÃO REV. 02');
    expect(html).toContain('PÁGINA 1 DE 1');
    expect(html).not.toMatch(/R\$|custo/i);
  });

  it('marca SIM e X nas colunas certas, uma linha por equipamento', () => {
    const html = equipmentReportHtml(
      reportData([
        row({ equipment_id: 1, code: 'A-1', anterior: true, atual: true }),
        row({ equipment_id: 2, code: 'B-2', anterior: false, atual: false, mobilizado: true, desmobilizado: true }),
        row({ equipment_id: 3, code: 'C-3', anterior: true, atual: false, desmobilizado: true })
      ])
    );
    const cells = bodyCells(html);
    expect(cells.map((c) => c[0])).toEqual(['A-1', 'B-2', 'C-3']);
    expect(cells[0].slice(2)).toEqual(['SIM', 'SIM', '', '']);
    expect(cells[1].slice(2)).toEqual(['', '', 'X', 'X']);
    expect(cells[2].slice(2)).toEqual(['SIM', '', '', 'X']);
  });

  it('histórico incompleto: sem SIM presumido, com * e aviso', () => {
    const html = equipmentReportHtml(reportData([row({ anterior: null, atual: null, incomplete: true, notes: ['Sem data de mobilização registrada'] })]));
    const cells = bodyCells(html);
    expect(cells[0][0]).toBe('ROL-01 *');
    expect(cells[0].slice(2, 4)).toEqual(['—', '—']);
    expect(html).toContain('histórico incompleto');
  });

  it('pagina e repete o cabeçalho da tabela em cada página', () => {
    const rows = Array.from({ length: ROWS_PER_PAGE + 5 }, (_, i) => row({ equipment_id: i + 1, code: `EQ-${i + 1}` }));
    expect(paginateRows(rows)).toHaveLength(2);
    const html = equipmentReportHtml(reportData(rows));
    expect(html.match(/PERÍODO ANTERIOR<\/th>/g)).toHaveLength(2);
    expect(html).toContain('PÁGINA 1 DE 2');
    expect(html).toContain('PÁGINA 2 DE 2');
  });

  it('prévia de mês aberto sai marcada como PRÉVIA', () => {
    const html = equipmentReportHtml(reportData([row()], { closure: null, preview: true }));
    expect(html).toContain('PRÉVIA');
    expect(html).not.toContain('EMISSÃO REV.');
  });
});

const resources = (over = {}) => ({
  date: '2026-11-10',
  frozen: true,
  frozen_at: '2026-11-10T20:00:00Z',
  employees: [{ id: 1, name: 'Ana <Silva>', role: 'Pedreiro', company: 'Axis', history_incomplete: false }],
  equipments: [{ id: 5, code: 'ROL-01', name: 'Rolo', model: 'CAT', category_label: 'Rolos', status_label: 'Em Manutenção', available: false, history_incomplete: true }],
  movements: [{ id: 3, resource_type: 'EMPLOYEE', resource_label: 'Ana', text: 'Entrou na obra', notes: 'Admissão', direction: 'IN' }],
  totals: {
    employees: 1,
    employees_by_role: [{ label: 'Pedreiro', count: 1 }],
    equipments: 1,
    equipments_available: 0,
    equipments_unavailable: 1,
    equipments_by_category: [{ label: 'Rolos', count: 1 }]
  },
  history_incomplete_count: 1,
  ...over
});

describe('anexo da folha do RDO (relação de recursos)', () => {
  it('lista funcionários, equipamentos, totais e movimentações do dia, com escape de HTML', () => {
    const html = rdoResourcesAnnexHtml({ rdo: { folio_number: 7, resources: resources() }, date: '2026-11-10', projectLabel: 'PR-317 - Rodovia' });
    expect(html).toContain('ANEXO DA FOLHA Nº 7');
    expect(html).toContain('10/11/2026');
    expect(html).toContain('Ana &lt;Silva&gt;');
    expect(html).toContain('Total geral: 1');
    expect(html).toContain('Pedreiro: 1');
    expect(html).toContain('Rolos: 1');
    expect(html).toContain('Em Manutenção (indisponível)');
    expect(html).toContain('Entrou na obra');
    expect(html).toContain('ROL-01 *');
    expect(html).toContain('Relação congelada na finalização');
  });

  it('mostra mensagem clara quando não há recursos na data', () => {
    const html = rdoResourcesAnnexHtml({
      rdo: { folio_number: 1, resources: resources({ employees: [], equipments: [], movements: [], totals: { employees: 0, equipments: 0 }, history_incomplete_count: 0 }) },
      date: '2026-11-10'
    });
    expect(html).toContain('Nenhum funcionário alocado na obra nesta data.');
    expect(html).toContain('Nenhum equipamento alocado na obra nesta data.');
    expect(html).toContain('Nenhuma movimentação registrada neste dia.');
  });

  it('emissão antiga sem relação não inventa lista', () => {
    const html = rdoResourcesAnnexHtml({ rdo: { folio_number: 2 }, date: '2026-09-01' });
    expect(html).toContain('não registrada nesta emissão');
    expect(html).not.toContain('<table');
  });

  it('rascunho e folha finalizada sem cópia são identificados', () => {
    expect(resourcesStatusText({ frozen: false })).toMatch(/RASCUNHO/);
    expect(resourcesStatusText({ frozen: false, snapshot_missing: true })).toMatch(/Reabra e finalize/);
  });
});

describe('controle da última requisição', () => {
  it('só o pedido mais recente pode atualizar a tela', () => {
    const gate = createLatestGate();
    const a = gate.next('1|2026-11-01');
    const b = gate.next('2|2026-11-01');
    expect(gate.isCurrent(a)).toBe(false);
    expect(gate.isCurrent(b)).toBe(true);
    expect(gate.currentKey()).toBe('2|2026-11-01');
  });
});
