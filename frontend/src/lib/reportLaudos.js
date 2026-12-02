// Laudos das fotos dos relatórios fotográficos ligados à folha RDO do dia (opção A).
// Aceita a lista já lida (array) ou o texto JSON gravado na folha/na emissão do mês.
export function parseReportLaudos(raw) {
  if (Array.isArray(raw)) return raw;
  try {
    const v = JSON.parse(raw || '[]');
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

// Texto que sai nas observações da contratada.
export function reportLaudosText(raw) {
  return parseReportLaudos(raw)
    .map((r) => {
      const n = Number(r.photo_count) || 0;
      const head = `RELATÓRIO FOTOGRÁFICO "${r.title}" (${n} foto${n === 1 ? '' : 's'})`;
      const laudos = Array.isArray(r.laudos) ? r.laudos : [];
      if (!laudos.length) return `${head}.`;
      return `${head}: ${laudos.map((l) => (l.title ? `${l.title}: ${l.laudo}` : l.laudo)).join('; ')}.`;
    })
    .join(' ');
}
