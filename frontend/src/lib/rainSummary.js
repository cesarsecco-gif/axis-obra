// Leituras diárias antigas, sem divisão por turno, são atribuídas à tarde.
export function afternoonRain(record) {
  const afternoon = Number(record.afternoon_mm) || 0;
  if (afternoon || Number(record.morning_mm) || Number(record.night_mm)) return afternoon;
  return Number(record.rainfall_mm) || 0;
}

export function bulletinSummary(records) {
  const dates = new Set(records.map(r => r.record_date)).size;
  return `${records.length} ${records.length === 1 ? 'boletim' : 'boletins'} em ${dates} ${dates === 1 ? 'data' : 'datas'}`;
}
