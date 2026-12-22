// Livros de ocorrências (2026-12-22): vários livros por obra, um por tema.
// Uma ocorrência pode estar em mais de um livro. O livro da obra principal aceita as sub-obras.

export const BOOK_COLORS = {
  indigo: { label: 'Anil', dot: 'bg-indigo-500', chip: 'bg-indigo-50 text-indigo-800 border-indigo-200', bar: 'bg-indigo-600' },
  sky: { label: 'Azul', dot: 'bg-sky-500', chip: 'bg-sky-50 text-sky-800 border-sky-200', bar: 'bg-sky-600' },
  teal: { label: 'Turquesa', dot: 'bg-teal-500', chip: 'bg-teal-50 text-teal-800 border-teal-200', bar: 'bg-teal-600' },
  emerald: { label: 'Verde', dot: 'bg-emerald-500', chip: 'bg-emerald-50 text-emerald-800 border-emerald-200', bar: 'bg-emerald-600' },
  amber: { label: 'Amarelo', dot: 'bg-amber-500', chip: 'bg-amber-50 text-amber-800 border-amber-200', bar: 'bg-amber-500' },
  orange: { label: 'Laranja', dot: 'bg-orange-500', chip: 'bg-orange-50 text-orange-800 border-orange-200', bar: 'bg-orange-600' },
  rose: { label: 'Vermelho', dot: 'bg-rose-500', chip: 'bg-rose-50 text-rose-800 border-rose-200', bar: 'bg-rose-600' },
  violet: { label: 'Roxo', dot: 'bg-violet-500', chip: 'bg-violet-50 text-violet-800 border-violet-200', bar: 'bg-violet-600' },
  slate: { label: 'Cinza', dot: 'bg-slate-500', chip: 'bg-slate-100 text-slate-800 border-slate-300', bar: 'bg-slate-700' }
};

export const bookColor = (book) => BOOK_COLORS[book?.color] || BOOK_COLORS.indigo;

// O livro aceita ocorrências da própria obra e, se for obra principal, das sub-obras dela.
export function bookAcceptsProject(book, projectId, projects = []) {
  if (!book || !projectId) return false;
  if (Number(book.project_id) === Number(projectId)) return true;
  const project = projects.find((p) => Number(p.id) === Number(projectId));
  return Boolean(project?.parent_id) && Number(project.parent_id) === Number(book.project_id);
}

export const booksOfOccurrence = (books, occId) =>
  (books || []).filter((b) => (b.occurrence_ids || []).some((id) => Number(id) === Number(occId)));

// Ocorrências do livro que estão na lista carregada (filtro de obra atual) e quantas ficaram de fora.
export function bookItems(book, occurrences) {
  const ids = new Set((book?.occurrence_ids || []).map(Number));
  const items = (occurrences || []).filter((oc) => ids.has(Number(oc.id)));
  return { items, hidden: ids.size - items.length };
}

// Diferença entre os livros marcados no formulário e os livros em que a ocorrência já está.
export function bookChanges(books, occId, chosenIds) {
  const chosen = new Set((chosenIds || []).map(Number));
  const current = new Set(booksOfOccurrence(books, occId).map((b) => Number(b.id)));
  return {
    add: [...chosen].filter((id) => !current.has(id)),
    remove: [...current].filter((id) => !chosen.has(id))
  };
}

const normalize = (value) => String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

// Ocorrências que podem entrar no livro e ainda não estão nele, filtradas pela busca.
export function bookCandidates(book, occurrences, projects, query = '') {
  const inBook = new Set((book?.occurrence_ids || []).map(Number));
  const q = normalize(query.trim());
  return (occurrences || []).filter((oc) => {
    if (inBook.has(Number(oc.id)) || !bookAcceptsProject(book, oc.project_id, projects)) return false;
    if (!q) return true;
    if (/^#?\d+$/.test(q)) return String(oc.id) === q.replace('#', '');
    return normalize([oc.title, oc.description, oc.location_area, oc.responsible, oc.project_code].join(' ')).includes(q);
  });
}
