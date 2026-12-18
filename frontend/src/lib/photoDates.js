// Usa a data registrada na foto sem conversão de fuso horário.
export function matchesPhotoDate(takenAt, start, end) {
  if (!start && !end) return true;
  const day = String(takenAt || '').slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(day) && (!start || day >= start) && (!end || day <= end);
}
