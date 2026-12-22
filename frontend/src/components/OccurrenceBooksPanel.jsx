import React, { useMemo, useState } from 'react';
import { BookOpen, Plus, Printer, Pencil, Trash2, ArrowLeft, X, Search, Check, ImageOff, FilePlus } from 'lucide-react';
import { apiRequest, formatDateBR } from '../api';
import { BOOK_COLORS, bookColor, bookItems, bookCandidates } from '../lib/occurrenceBooks';

// Livros de ocorrências (2026-12-22, pedido do cesar): livros por tema (drenagem, não conformidades,
// inacabados...). A mesma ocorrência pode estar em mais de um livro; cada livro imprime o próprio relatório.

// Miniatura da primeira foto da ocorrência; clique amplia (galeria com todas as fotos)
function OccThumb({ oc, onPreview, size = 'w-14 h-14' }) {
  const photos = Array.isArray(oc.photos) ? oc.photos : [];
  if (!photos.length) {
    return (
      <span className={`${size} shrink-0 rounded-md border border-dashed border-slate-300 bg-slate-50 flex items-center justify-center`} title="Sem foto">
        <ImageOff className="w-4 h-4 text-slate-300" aria-label="Sem foto" />
      </span>
    );
  }
  return (
    <button
      type="button"
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        onPreview?.(oc, 0);
      }}
      title="Ampliar foto"
      className={`${size} shrink-0 relative rounded-md overflow-hidden border border-slate-200 bg-slate-100 hover:ring-2 hover:ring-indigo-400 transition`}
    >
      <img src={photos[0].image_url} alt={photos[0].caption || oc.title} loading="lazy" className="w-full h-full object-cover" />
      {photos.length > 1 && (
        <span className="absolute bottom-0 right-0 px-1 rounded-tl bg-slate-900/75 text-[10px] font-bold text-white">+{photos.length - 1}</span>
      )}
    </button>
  );
}

const projectLabel = (p) => `${p.code} — ${p.name}${p.is_group ? ' (obra principal: inclui as sub-obras)' : ''}`;

function BookForm({ book, projects, defaultProjectId, onCancel, onSaved }) {
  const [name, setName] = useState(book?.name || '');
  const [description, setDescription] = useState(book?.description || '');
  const [color, setColor] = useState(book?.color || 'indigo');
  const [projectId, setProjectId] = useState(String(book?.project_id || defaultProjectId || projects[0]?.id || ''));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const submit = async (e) => {
    e.preventDefault();
    setError('');
    setSaving(true);
    try {
      const body = { name, description, color, ...(book ? {} : { project_id: Number(projectId) }) };
      const saved = await apiRequest(book ? `/api/occurrence-books/${book.id}` : '/api/occurrence-books', {
        method: book ? 'PUT' : 'POST',
        body: JSON.stringify(body)
      });
      onSaved(saved);
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4" role="dialog" aria-modal="true" aria-label={book ? 'Editar livro' : 'Novo livro'}>
      <form onSubmit={submit} className="w-full max-w-md bg-white rounded-xl shadow-xl p-5 space-y-3 text-sm">
        <div className="flex items-center justify-between">
          <h3 className="text-base font-bold text-slate-900">{book ? 'Editar livro' : 'Novo livro de ocorrências'}</h3>
          <button type="button" onClick={onCancel} className="p-1 text-slate-400 hover:text-slate-700" aria-label="Fechar">
            <X className="w-5 h-5" />
          </button>
        </div>
        <label className="block font-semibold text-slate-700">
          Nome do livro
          <input
            autoFocus
            required
            maxLength={120}
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Ex.: Drenagem, Não conformidades, Inacabados"
            className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 font-normal"
          />
        </label>
        <label className="block font-semibold text-slate-700">
          Descrição (opcional, sai no relatório)
          <textarea
            rows={2}
            maxLength={1000}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="Ex.: Pendências de sarjetas, bocas de lobo e bueiros"
            className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 font-normal"
          />
        </label>
        {book ? (
          <p className="text-xs text-slate-500">Obra: {book.project_code} — {book.project_name}</p>
        ) : (
          <label className="block font-semibold text-slate-700">
            Obra do livro
            <select value={projectId} onChange={(e) => setProjectId(e.target.value)} className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-2 py-2 font-normal">
              {projects.map((p) => (
                <option key={p.id} value={p.id}>{projectLabel(p)}</option>
              ))}
            </select>
          </label>
        )}
        <fieldset>
          <legend className="font-semibold text-slate-700 mb-1">Cor</legend>
          <div className="flex flex-wrap gap-2">
            {Object.entries(BOOK_COLORS).map(([key, c]) => (
              <button
                key={key}
                type="button"
                onClick={() => setColor(key)}
                aria-pressed={color === key}
                title={c.label}
                aria-label={c.label}
                className={`w-7 h-7 rounded-full ${c.dot} flex items-center justify-center ring-offset-2 ${color === key ? 'ring-2 ring-slate-900' : ''}`}
              >
                {color === key && <Check className="w-4 h-4 text-white" />}
              </button>
            ))}
          </div>
        </fieldset>
        {error && <p role="alert" className="text-xs font-semibold text-rose-700">{error}</p>}
        <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
          <button type="button" onClick={onCancel} className="px-4 py-2 rounded-lg border border-slate-300 text-slate-700 font-medium hover:bg-slate-50">
            Cancelar
          </button>
          <button type="submit" disabled={saving || !name.trim()} className="px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white font-semibold">
            {saving ? 'Salvando...' : book ? 'Salvar' : 'Criar livro'}
          </button>
        </div>
      </form>
    </div>
  );
}

export default function OccurrenceBooksPanel({
  books,
  occurrences,
  projects,
  selectedProjectId,
  canCreate,
  canEdit,
  canDelete,
  isResolved,
  statusInfo,
  onBooksChanged,
  onPrint,
  onOpenOccurrence,
  onCreateOccurrence,
  onPreviewPhotos
}) {
  const [openId, setOpenId] = useState(null);
  const [formBook, setFormBook] = useState(null); // null fechado | {} novo | livro
  const [adding, setAdding] = useState(false);
  const [query, setQuery] = useState('');
  const [picked, setPicked] = useState(() => new Set());
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const book = books.find((b) => b.id === openId) || null;
  const formProjects = useMemo(() => {
    if (selectedProjectId && selectedProjectId !== 'ALL') {
      const sel = projects.find((p) => String(p.id) === String(selectedProjectId));
      const parent = sel?.parent_id && projects.find((p) => Number(p.id) === Number(sel.parent_id));
      return [sel, parent].filter(Boolean);
    }
    return projects;
  }, [projects, selectedProjectId]);

  const replaceBook = (saved) => onBooksChanged(books.some((b) => b.id === saved.id) ? books.map((b) => (b.id === saved.id ? saved : b)) : [...books, saved]);

  const changeItems = async (body) => {
    setBusy(true);
    setError('');
    try {
      replaceBook(await apiRequest(`/api/occurrence-books/${book.id}/items`, { method: 'PUT', body: JSON.stringify(body) }));
      return true;
    } catch (err) {
      setError(err.message);
      return false;
    } finally {
      setBusy(false);
    }
  };

  const deleteBook = async () => {
    setBusy(true);
    setError('');
    try {
      await apiRequest(`/api/occurrence-books/${book.id}`, { method: 'DELETE' });
      onBooksChanged(books.filter((b) => b.id !== book.id));
      setOpenId(null);
      setConfirmDelete(false);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const form = formBook && (
    <BookForm
      book={formBook.id ? formBook : null}
      projects={formProjects}
      defaultProjectId={selectedProjectId !== 'ALL' ? selectedProjectId : ''}
      onCancel={() => setFormBook(null)}
      onSaved={(saved) => {
        replaceBook(saved);
        setFormBook(null);
        setOpenId(saved.id);
      }}
    />
  );

  if (!book) {
    return (
      <div className="space-y-4">
        <div className="bg-white p-4 rounded-xl border border-slate-200 shadow-sm flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h3 className="text-base font-bold text-slate-900 flex items-center gap-2">
              <BookOpen className="w-5 h-5 text-indigo-600" />
              Livros de ocorrências
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Monte um livro por tema ou serviço (drenagem, não conformidades, inacabados...). A mesma ocorrência pode estar em mais de um livro, e cada livro imprime o próprio relatório.
            </p>
          </div>
          {canCreate && (
            <button
              type="button"
              onClick={() => setFormBook({})}
              disabled={!formProjects.length}
              className="shrink-0 inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white text-sm font-semibold"
            >
              <Plus className="w-4 h-4" />
              Novo livro
            </button>
          )}
        </div>

        {books.length === 0 ? (
          <div className="bg-white p-8 rounded-xl border border-dashed border-slate-300 text-center text-sm text-slate-500">
            Nenhum livro nesta obra ainda.{canCreate ? ' Clique em “Novo livro” para criar o primeiro.' : ''}
          </div>
        ) : (
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {books.map((b) => {
              const { items, hidden } = bookItems(b, occurrences);
              const resolved = items.filter(isResolved).length;
              const c = bookColor(b);
              return (
                <button
                  key={b.id}
                  type="button"
                  onClick={() => {
                    setOpenId(b.id);
                    setAdding(false);
                    setError('');
                  }}
                  className="flex flex-col text-left bg-white rounded-xl border border-slate-200 shadow-sm hover:shadow-md transition overflow-hidden"
                >
                  <div className={`h-1.5 w-full shrink-0 ${c.bar}`} />
                  <div className="p-4 space-y-1.5 w-full">
                    <div className="flex items-start justify-between gap-2">
                      <span className="font-bold text-slate-900">{b.name}</span>
                      <span className={`shrink-0 px-2 py-0.5 rounded-full border text-[11px] font-bold ${c.chip}`}>{b.project_code}</span>
                    </div>
                    {b.description && <p className="text-xs text-slate-500 line-clamp-2">{b.description}</p>}
                    <p className="text-xs text-slate-700">
                      <strong className="tabular-nums">{items.length}</strong> ocorrência(s) ·{' '}
                      <span className="text-amber-700 font-semibold">{items.length - resolved} em aberto</span> ·{' '}
                      <span className="text-emerald-700 font-semibold">{resolved} atendida(s)</span>
                    </p>
                    {hidden > 0 && <p className="text-[11px] text-slate-400">+{hidden} de outra sub-obra (fora do filtro de obra)</p>}
                  </div>
                </button>
              );
            })}
          </div>
        )}
        {form}
      </div>
    );
  }

  const { items, hidden } = bookItems(book, occurrences);
  const c = bookColor(book);
  const candidates = adding ? bookCandidates(book, occurrences, projects, query) : [];
  const togglePick = (id) =>
    setPicked((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  return (
    <div className="space-y-4">
      <div className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden">
        <div className={`h-1.5 w-full shrink-0 ${c.bar}`} />
        <div className="p-4 flex flex-col md:flex-row md:items-start justify-between gap-3">
          <div className="min-w-0">
            <button type="button" onClick={() => { setOpenId(null); setConfirmDelete(false); }} className="inline-flex items-center gap-1 text-xs font-semibold text-indigo-700 hover:text-indigo-900 mb-1">
              <ArrowLeft className="w-3.5 h-3.5" />
              Todos os livros
            </button>
            <h3 className="text-lg font-bold text-slate-900 flex items-center gap-2">
              <BookOpen className="w-5 h-5 text-slate-500" />
              {book.name}
            </h3>
            <p className="text-xs text-slate-500">
              {book.project_code} — {book.project_name}
              {book.project_is_group ? ' · inclui as sub-obras' : ''} · {items.length} ocorrência(s)
            </p>
            {book.description && <p className="text-sm text-slate-700 mt-1 whitespace-pre-line">{book.description}</p>}
          </div>
          <div className="flex flex-wrap gap-2 shrink-0">
            {canEdit && (
              <button type="button" onClick={() => { setAdding((v) => !v); setPicked(new Set()); setQuery(''); }} className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold">
                <Plus className="w-4 h-4" />
                Adicionar ocorrências
              </button>
            )}
            {onCreateOccurrence && (
              <button type="button" onClick={() => onCreateOccurrence(book)} className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold">
                <FilePlus className="w-4 h-4" />
                Registrar ocorrência no livro
              </button>
            )}
            <button type="button" disabled={!items.length} onClick={() => onPrint(book)} className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-slate-950 text-xs font-bold">
              <Printer className="w-4 h-4" />
              Relatório do livro
            </button>
            {canEdit && (
              <button type="button" onClick={() => setFormBook(book)} className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-300 text-slate-700 hover:bg-slate-50 text-xs font-semibold">
                <Pencil className="w-3.5 h-3.5" />
                Editar
              </button>
            )}
            {canDelete && (
              <button type="button" onClick={() => setConfirmDelete(true)} className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-rose-200 text-rose-700 hover:bg-rose-50 text-xs font-semibold">
                <Trash2 className="w-3.5 h-3.5" />
                Excluir
              </button>
            )}
          </div>
        </div>
        {confirmDelete && (
          <div role="alert" className="mx-4 mb-4 p-3 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-900 flex flex-wrap items-center gap-2">
            <span className="flex-1">Excluir o livro “{book.name}”? As ocorrências continuam no sistema; só a lista do livro é apagada.</span>
            <button type="button" disabled={busy} onClick={deleteBook} className="px-3 py-1.5 rounded-lg bg-rose-600 text-white font-bold disabled:opacity-50">Excluir livro</button>
            <button type="button" onClick={() => setConfirmDelete(false)} className="px-3 py-1.5 rounded-lg border border-rose-300 font-semibold">Cancelar</button>
          </div>
        )}
        {error && <p role="alert" className="mx-4 mb-4 text-xs font-semibold text-rose-700">{error}</p>}
      </div>

      {adding && (
        <div className="bg-indigo-50 rounded-xl border border-indigo-200 p-4 space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-center gap-2">
            <div className="relative flex-1">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                autoFocus
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Buscar por número, título, setor, responsável..."
                className="w-full pl-9 pr-3 py-2 rounded-lg border border-slate-300 text-sm bg-white"
              />
            </div>
            <button type="button" onClick={() => setPicked(new Set(candidates.map((oc) => oc.id)))} className="px-3 py-2 rounded-lg border border-slate-300 bg-white text-xs font-semibold">
              Marcar todas ({candidates.length})
            </button>
            <button
              type="button"
              disabled={busy || !picked.size}
              onClick={async () => {
                if (await changeItems({ add: [...picked] })) {
                  setPicked(new Set());
                  setAdding(false);
                }
              }}
              className="px-4 py-2 rounded-lg bg-indigo-600 text-white text-xs font-bold disabled:opacity-50"
            >
              Adicionar {picked.size || ''} ao livro
            </button>
          </div>
          <div className="max-h-[28rem] overflow-auto bg-white rounded-lg border border-slate-200 divide-y">
            {candidates.length === 0 ? (
              <p className="p-3 text-xs text-slate-500">Nenhuma ocorrência para adicionar{query ? ' com essa busca' : ''}.</p>
            ) : (
              candidates.map((oc) => (
                <div key={oc.id} className={`flex items-center gap-3 p-2 text-xs hover:bg-slate-50 ${picked.has(oc.id) ? 'bg-indigo-50/70' : ''}`}>
                  <OccThumb oc={oc} onPreview={onPreviewPhotos} />
                  <label className="flex-1 min-w-0 flex items-center gap-2 cursor-pointer self-stretch">
                    <input type="checkbox" checked={picked.has(oc.id)} onChange={() => togglePick(oc.id)} />
                    <span className="min-w-0">
                      <span className="block font-semibold text-slate-800 truncate">{oc.title}</span>
                      <span className="block text-slate-500">
                        <span className="font-mono">#{oc.id}</span> · {formatDateBR(oc.occurrence_date)} · {oc.project_code}
                        {oc.location_area ? ` · ${oc.location_area}` : ''}
                      </span>
                      {oc.description && <span className="block text-slate-400 truncate">{oc.description}</span>}
                    </span>
                  </label>
                </div>
              ))
            )}
          </div>
        </div>
      )}

      <div className="bg-white rounded-xl border border-slate-200 shadow-sm divide-y">
        {items.length === 0 ? (
          <p className="p-6 text-center text-sm text-slate-500">
            Livro vazio.{canEdit ? ' Use “Adicionar ocorrências”, “Registrar ocorrência no livro” ou marque o livro ao editar uma ocorrência.' : ''}
          </p>
        ) : (
          items.map((oc) => {
            const st = statusInfo(oc.status);
            return (
              <div key={oc.id} className="flex items-center gap-3 p-3 text-sm">
                <OccThumb oc={oc} onPreview={onPreviewPhotos} size="w-12 h-12" />
                <button type="button" onClick={() => onOpenOccurrence(oc)} className="flex-1 min-w-0 text-left flex flex-wrap items-center gap-x-3 gap-y-1">
                  <span className="font-mono text-xs text-slate-500">#{oc.id}</span>
                  <span className="text-xs text-slate-500 tabular-nums">{formatDateBR(oc.occurrence_date)}</span>
                  <span className="text-xs text-slate-500">{oc.project_code}</span>
                  <span className="font-semibold text-slate-900 truncate">{oc.title}</span>
                  {oc.location_area && <span className="text-xs text-slate-500">{oc.location_area}</span>}
                </button>
                <span className={`shrink-0 px-2 py-0.5 rounded-full border text-[11px] font-bold ${st.badge || ''}`}>{st.label}</span>
                {canEdit && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => changeItems({ remove: [oc.id] })}
                    className="shrink-0 px-2 py-1 rounded-lg text-xs font-semibold text-rose-700 hover:bg-rose-50 disabled:opacity-50"
                    title="Tirar do livro (a ocorrência continua no sistema)"
                  >
                    Tirar do livro
                  </button>
                )}
              </div>
            );
          })
        )}
        {hidden > 0 && (
          <p className="p-3 text-xs text-slate-500">
            +{hidden} ocorrência(s) de outra sub-obra. Escolha a obra principal no filtro de obra para ver o livro inteiro.
          </p>
        )}
      </div>
      {form}
    </div>
  );
}
