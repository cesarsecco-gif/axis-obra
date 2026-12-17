export const dateFields = { occurrence_date: 'Ocorrência', due_date: 'Vencimento', resolved_at: 'Resolução' };
export const dimensions = {
  status: 'Status', type: 'Tipo', severity: 'Severidade', responsible: 'Responsável',
  location_area: 'Setor', project_code: 'Obra', month: 'Mês do período'
};
export const initialFilters = {
  date: 'occurrence_date', query: '', responsible: '', location_area: '', project_code: '',
  deadline: '', photos: '', group: 'status', summaryOnly: false
};

export function localDate(date) {
  return [date.getFullYear(), date.getMonth()+1, date.getDate()].map(n => String(n).padStart(2, '0')).join('-');
}

export function period(key, now = new Date()) {
  const day = new Date(now);
  if (key === 'previous') {
    day.setDate(1);
    day.setMonth(day.getMonth()-1);
    return [localDate(day), localDate(new Date(now.getFullYear(), now.getMonth(), 0))];
  }
  if (key === 'month') day.setDate(1);
  else day.setDate(day.getDate() - Number(key) + 1);
  return [localDate(day), localDate(now)];
}

const normalize = value => String(value).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
export function matchesReport(row, filters, from, to, today, resolved) {
  const date = row[filters.date]?.slice(0, 10);
  if ((from || to) && (!date || (from && date < from) || (to && date > to))) return false;
  if (filters.date === 'resolved_at' && (from || to) && !resolved) return false;
  for (const field of ['responsible', 'location_area', 'project_code']) {
    if (filters[field] && row[field] !== filters[field]) return false;
  }
  if (filters.deadline === 'late' && (resolved || !row.due_date || row.due_date.slice(0,10) >= today)) return false;
  if (filters.deadline === 'none' && row.due_date) return false;
  if (filters.photos && Boolean(row.photos?.length) !== (filters.photos === 'yes')) return false;
  const q = normalize(filters.query.trim());
  if (/^#?\d+$/.test(q)) return String(row.id) === q.replace('#', '');
  return !q || normalize([row.title, row.description, row.action_taken, row.project_name, row.responsible, row.location_area].join(' ')).includes(q);
}

export function breakdown(rows, filters, isResolved, resolve) {
  const groups = new Map();
  const field = filters.group;
  for (const row of rows) {
    const key = field === 'month' ? row[filters.date]?.slice(0,7) : row[field];
    const label = !key ? 'Não informado' : ['status','type','severity'].includes(field)
      ? resolve(field.toUpperCase(), key).label : key;
    const group = groups.get(label) || { label, total: 0, resolved: 0 };
    group.total++;
    if (isResolved(row)) group.resolved++;
    groups.set(label, group);
  }
  return [...groups.values()].sort((a,b) => field === 'month' ? a.label.localeCompare(b.label) : b.total-a.total);
}
