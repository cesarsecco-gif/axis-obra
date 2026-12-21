// Galeria única: finalidades de cada foto do Registro Fotográfico.
// in_report (★): entra no relatório fotográfico do mês. is_service: o título vira serviço no RDO do dia.
// Evidência: foto ligada a uma ou mais ocorrências (ou enviada por uma).

export const OCC_PHASE_TAGS = {
  REGISTRO: { label: 'Constatado', cls: 'bg-rose-50 text-rose-800 border-rose-200' },
  TRATATIVA: { label: 'Tratativa', cls: 'bg-amber-50 text-amber-800 border-amber-200' },
  CONCLUSAO: { label: 'Conclusão', cls: 'bg-emerald-50 text-emerald-800 border-emerald-200' },
  ATENDIMENTO: { label: 'Atendimento', cls: 'bg-sky-50 text-sky-800 border-sky-200' }
};

export const phaseTag = (phase) => OCC_PHASE_TAGS[phase] || OCC_PHASE_TAGS.REGISTRO;

export const isInReport = (p) => Number(p?.in_report ?? 1) === 1;
export const isServicePhoto = (p) => Number(p?.is_service ?? 1) === 1;
// Vai para o RDO do dia: "Serviço executado" e escolhida em algum relatório fotográfico criado.
// Sem report_count (resposta antiga), considera só a marcação.
export const feedsRdo = (p) => isServicePhoto(p) && (p?.report_count === undefined || Number(p.report_count) > 0);
export const isEvidence = (p) =>
  (Array.isArray(p?.occurrences) && p.occurrences.length > 0) || (!!p?.origin && p.origin !== 'GALERIA');

export const USAGE_FILTERS = [
  { id: 'ALL', label: 'Todas' },
  { id: 'REPORT', label: '★ No relatório' },
  { id: 'EVIDENCE', label: 'Evidências de ocorrência' },
  { id: 'UNUSED', label: 'Sem uso' }
];

export function matchesUsage(photo, filter) {
  if (filter === 'REPORT') return isInReport(photo);
  if (filter === 'EVIDENCE') return isEvidence(photo);
  if (filter === 'UNUSED') return !isInReport(photo) && !isEvidence(photo) && !isServicePhoto(photo);
  return true;
}

export function usageCounts(list) {
  const counts = { ALL: 0, REPORT: 0, EVIDENCE: 0, UNUSED: 0 };
  (list || []).forEach((p) => {
    counts.ALL += 1;
    if (matchesUsage(p, 'REPORT')) counts.REPORT += 1;
    if (matchesUsage(p, 'EVIDENCE')) counts.EVIDENCE += 1;
    if (matchesUsage(p, 'UNUSED')) counts.UNUSED += 1;
  });
  return counts;
}

// Origem da foto, para o rodapé do editor.
export const ORIGIN_LABELS = {
  GALERIA: 'Enviada no Registro Fotográfico',
  OCORRENCIA: 'Enviada pela ocorrência',
  ATENDIMENTO: 'Enviada no atendimento da ocorrência'
};
