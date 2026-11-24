import { describe, it, expect } from 'vitest';
import { matchesUsage, usageCounts, isInReport, isServicePhoto, isEvidence, phaseTag } from '../lib/photoUsage';

const galeria = { id: 1, in_report: 1, is_service: 1, origin: 'GALERIA', occurrences: [] };
const foraDoRelatorio = { id: 2, in_report: 0, is_service: 1, origin: 'GALERIA', occurrences: [] };
const evidencia = { id: 3, in_report: 0, is_service: 0, origin: 'OCORRENCIA', occurrences: [{ id: 12, phase: 'REGISTRO' }] };
const semUso = { id: 4, in_report: 0, is_service: 0, origin: 'GALERIA', occurrences: [] };
const antiga = { id: 5 }; // foto de antes da galeria única: continua no relatório e no RDO

describe('finalidades das fotos', () => {
  it('fotos antigas sem as colunas continuam no relatório e no RDO', () => {
    expect(isInReport(antiga)).toBe(true);
    expect(isServicePhoto(antiga)).toBe(true);
    expect(isEvidence(antiga)).toBe(false);
  });

  it('filtra por finalidade', () => {
    const list = [galeria, foraDoRelatorio, evidencia, semUso, antiga];
    expect(list.filter((p) => matchesUsage(p, 'REPORT')).map((p) => p.id)).toEqual([1, 5]);
    expect(list.filter((p) => matchesUsage(p, 'EVIDENCE')).map((p) => p.id)).toEqual([3]);
    expect(list.filter((p) => matchesUsage(p, 'UNUSED')).map((p) => p.id)).toEqual([4]);
    expect(usageCounts(list)).toEqual({ ALL: 5, REPORT: 2, EVIDENCE: 1, UNUSED: 1 });
  });

  it('selo da fase da ocorrência', () => {
    expect(phaseTag('CONCLUSAO').label).toBe('Conclusão');
    expect(phaseTag('XYZ').label).toBe('Constatado');
  });
});
