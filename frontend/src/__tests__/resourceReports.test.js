import { describe, it, expect } from 'vitest';
import { equipmentReportHtml, employeeReportHtml, paginateRows, ROWS_PER_PAGE, bannerHtml } from '../lib/resourceReports';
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
  report: { month: '2026-11', generated_at: '2026-12-01T10:00:00Z', rows, rule: 'PERÍODO ANTERIOR: alocado no último dia do mês anterior.' },
  settings: { contract_number: 'CO141/2025 - DT', contractor_company: 'Consórcio X', banner_text: 'AXIS', banner_mode: 'TEXT' },
  project: { id: 1, code: 'PR-317', name: 'Rodovia' },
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
    expect(html).toContain('GERADO EM 01/12/2026');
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

});

describe('relatório FUNCIONÁRIOS (módulo Funcionários)', () => {
  const emp = (over = {}) => ({
    employee_id: 1,
    code: '0042',
    name: 'Ana <Silva>',
    role: 'Pedreiro',
    company: 'Axis',
    anterior: true,
    atual: true,
    mobilizado: false,
    desmobilizado: false,
    incomplete: false,
    notes: [],
    ...over
  });

  it('usa MATRÍCULA, NOME, FUNÇÃO, EMPRESA e as mesmas quatro colunas de quantidades', () => {
    const html = employeeReportHtml(
      reportData([emp(), emp({ employee_id: 2, code: '', name: 'Bruno', anterior: false, atual: false, mobilizado: true, desmobilizado: true })])
    );
    expect(html).toContain('<div class="eqr-title">FUNCIONÁRIOS</div>');
    for (const h of ['MATRÍCULA', 'NOME', 'FUNÇÃO', 'EMPRESA', 'PERÍODO ANTERIOR', 'PERÍODO ATUAL', 'MOBILIZADO', 'DESMOBILIZADO']) expect(html).toContain(h);
    const cells = bodyCells(html);
    expect(cells[0]).toEqual(['0042', 'Ana &lt;Silva&gt;', 'Pedreiro', 'Axis', 'SIM', 'SIM', '', '']);
    expect(cells[1]).toEqual(['—', 'Bruno', 'Pedreiro', 'Axis', '', '', 'X', 'X']);
    expect(html).not.toMatch(/R\$|diária/i);
  });

  it('histórico incompleto e mês sem ninguém', () => {
    const html = employeeReportHtml(reportData([emp({ anterior: null, atual: null, incomplete: true, notes: ['Sem data de entrada registrada'] })]));
    expect(bodyCells(html)[0].slice(1, 6)).toEqual(['Ana &lt;Silva&gt; *', 'Pedreiro', 'Axis', '—', '—']);
    expect(html).toContain('funcionário sem data de entrada');
    expect(employeeReportHtml(reportData([]))).toContain('Nenhum funcionário alocado na obra neste mês.');
  });
});

describe('banner dos relatórios', () => {
  it('usa o banner próprio com a formatação escolhida e escapa o texto', () => {
    const html = employeeReportHtml(
      reportData([], {
        banner: { mode: 'BOTH', image_url: '/uploads/b.png', text: 'CONSÓRCIO <X>\nFUNCIONÁRIOS', text_align: 'LEFT', font_size: 'LARGE', bold: 0, italic: 1, underline: 1, color: '#123456' }
      }),
      { origin: 'https://axis.test' }
    );
    expect(html).toContain('src="https://axis.test/uploads/b.png"');
    expect(html).toContain('CONSÓRCIO &lt;X&gt;<br/>FUNCIONÁRIOS');
    expect(html).toMatch(/text-align:left;font-size:15px;font-weight:400;font-style:italic;text-decoration:underline;color:#123456/);
    expect(html).not.toContain('>AXIS<');
  });

  it('sem banner próprio cai no banner padrão das configurações', () => {
    const html = equipmentReportHtml(reportData([]));
    expect(html).toContain('>AXIS</div>');
  });

  it('modo imagem sem imagem mostra o texto; cor inválida não entra no estilo', () => {
    const html = bannerHtml({ mode: 'IMAGE', image_url: '', text: 'T', color: 'red;background:url(x)' });
    expect(html).toContain('>T</div>');
    expect(html).toContain('color:#0f172a');
    expect(html).not.toContain('<img');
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
