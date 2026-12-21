// Laudos das fotos que vão para a folha RDO do dia: fotos de serviço do dia e relatórios fotográficos ligados à data (opção A).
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
      if (r.kind === 'fotos') {
        // Fotos avulsas do dia com "Serviço executado": o laudo acompanha o serviço.
        const ls = Array.isArray(r.laudos) ? r.laudos : [];
        return `LAUDOS DAS FOTOS DO DIA: ${ls.map((l) => (l.title ? `${l.title}: ${l.laudo}` : l.laudo)).join('; ')}.`;
      }
      const n = Number(r.photo_count) || 0;
      const head = `RELATÓRIO FOTOGRÁFICO "${r.title}" (${n} foto${n === 1 ? '' : 's'})`;
      const laudos = Array.isArray(r.laudos) ? r.laudos : [];
      if (!laudos.length) return `${head}.`;
      return `${head}: ${laudos.map((l) => (l.title ? `${l.title}: ${l.laudo}` : l.laudo)).join('; ')}.`;
    })
    .join(' ');
}
