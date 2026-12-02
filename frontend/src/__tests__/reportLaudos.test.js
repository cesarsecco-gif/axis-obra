import { describe, it, expect } from 'vitest';
import { parseReportLaudos, reportLaudosText } from '../lib/reportLaudos';

describe('laudos dos relatórios fotográficos no RDO', () => {
  const list = [
    { report_id: 1, title: 'Drenagem', photo_count: 2, laudos: [{ title: 'Descida', laudo: 'trinca' }, { title: '', laudo: 'ok' }] },
    { report_id: 2, title: 'Sarjeta', photo_count: 1, laudos: [] }
  ];
  it('monta o texto das observações', () => {
    expect(reportLaudosText(list)).toBe('RELATÓRIO FOTOGRÁFICO "Drenagem" (2 fotos): Descida: trinca; ok. RELATÓRIO FOTOGRÁFICO "Sarjeta" (1 foto).');
  });
  it('aceita o JSON gravado na folha e texto inválido', () => {
    expect(parseReportLaudos(JSON.stringify(list))).toHaveLength(2);
    expect(parseReportLaudos('x')).toEqual([]);
    expect(reportLaudosText(undefined)).toBe('');
  });
});
