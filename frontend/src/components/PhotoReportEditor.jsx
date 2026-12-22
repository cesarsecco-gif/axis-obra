import React, { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, Check, FileText, X } from 'lucide-react';
import { apiRequest, formatDateBR } from '../api';
import { USAGE_FILTERS, isEvidence, matchesUsage } from '../lib/photoUsage';
import { operationalProjects } from '../lib/projectTree';

const WEEKDAYS = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'];
const dayLabel = (iso) => {
  const d = new Date(`${iso}T12:00:00Z`);
  if (Number.isNaN(d.getTime())) return iso;
  return `${WEEKDAYS[d.getUTCDay()]}, ${iso.slice(8, 10)}/${iso.slice(5, 7)}`;
};
const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

// Foto dentro do dia ou do período (datas AAAA-MM-DD).
export function inRange(takenAt, from, to) {
  const d = String(takenAt || '').slice(0, 10);
  return Boolean(d) && d >= from && d <= to;
}

// Agrupa as fotos por dia (ordem crescente), para a tela de escolha.
export function groupByDay(photos) {
  const map = new Map();
  [...(photos || [])]
    .sort((a, b) => String(a.taken_at).localeCompare(String(b.taken_at)) || a.id - b.id)
    .forEach((p) => {
      const d = String(p.taken_at || '').slice(0, 10);
      if (!map.has(d)) map.set(d, []);
      map.get(d).push(p);
    });
  return [...map.entries()].map(([date, items]) => ({ date, items }));
}

// Data padrão de um relatório novo: a da foto mais recente escolhida (ou hoje).
export function defaultReportDate(photos, ids) {
  const set = new Set(ids || []);
  const dates = (photos || []).filter((p) => set.has(p.id)).map((p) => String(p.taken_at || '').slice(0, 10)).filter(Boolean).sort();
  return dates.pop() || today();
}

// Criar ou editar um relatório fotográfico: obra, título, data e as fotos (uma foto pode estar em vários relatórios).
export default function PhotoReportEditor({ photos, projects, report = null, initialPhotoIds = [], defaultProjectId = null, onClose, onSaved }) {
  const editing = Boolean(report && report.id);
  const firstSelected = (photos || []).find((p) => initialPhotoIds.includes(p.id));
  const obras = useMemo(() => operationalProjects(projects || []), [projects]);
  const [projectId, setProjectId] = useState(() =>
    String(report?.project_id || firstSelected?.project_id || (obras.some((o) => String(o.id) === String(defaultProjectId)) ? defaultProjectId : obras[0]?.id || ''))
  );
  const [title, setTitle] = useState(report?.title || '');
  // Por data (um dia) ou por período (início e fim). A folha RDO vinculada é a da data (ou da data final).
  const startDate = report?.report_date || defaultReportDate(photos, initialPhotoIds);
  const [mode, setMode] = useState(report?.period_start ? 'PERIODO' : 'DATA');
  const [reportDate, setReportDate] = useState(startDate);
  const [periodStart, setPeriodStart] = useState(report?.period_start || `${startDate.slice(0, 8)}01`);
  const [periodEnd, setPeriodEnd] = useState(startDate);
  const [selected, setSelected] = useState(() => {
    const ids = editing ? report.photo_ids || [] : initialPhotoIds;
    return Object.fromEntries(ids.map((id) => [id, true]));
  });
  const [order] = useState(() => (editing ? report.photo_ids || [] : initialPhotoIds));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  // Fotos da obra inteira, de qualquer etapa e origem (evidências de ocorrência incluídas), sem depender
  // do filtro de etapa/obra aplicado na galeria. Enquanto carrega, usa as que a galeria já tem.
  const [loaded, setLoaded] = useState({ projectId: null, list: [] });
  const [loadError, setLoadError] = useState('');
  useEffect(() => {
    if (!projectId) return undefined;
    let alive = true;
    setLoadError('');
    apiRequest(`/api/photos?projectId=${encodeURIComponent(projectId)}`)
      .then((rows) => alive && setLoaded({ projectId: String(projectId), list: Array.isArray(rows) ? rows : [] }))
      .catch((err) => alive && setLoadError(err.message));
    return () => {
      alive = false;
    };
  }, [projectId]);
  const obraPhotos = useMemo(() => {
    const source = loaded.projectId === String(projectId) ? loaded.list : photos || [];
    return source.filter((p) => String(p.project_id) === String(projectId));
  }, [loaded, photos, projectId]);
  const [usage, setUsage] = useState('ALL');
  const [onlyChosen, setOnlyChosen] = useState(false);
  const from = mode === 'PERIODO' ? periodStart : reportDate;
  const to = mode === 'PERIODO' ? periodEnd : reportDate;
  const rangeError = !from || !to ? 'Informe a data.' : from > to ? 'A data inicial não pode ser depois da final.' : '';

  // Só as fotos do dia ou do período entram (e aparecem para escolher).
  const rangePhotos = useMemo(
    () => (rangeError ? [] : obraPhotos.filter((p) => inRange(p.taken_at, from, to))),
    [obraPhotos, from, to, rangeError]
  );
  const chosenPhotos = rangePhotos.filter((p) => selected[p.id]);
  const visible = onlyChosen ? chosenPhotos : rangePhotos.filter((p) => matchesUsage(p, usage));
  const evidenceCount = rangePhotos.filter(isEvidence).length;
  const outside = obraPhotos.filter((p) => selected[p.id] && !rangePhotos.includes(p)).length;
  const days = useMemo(() => groupByDay(visible), [visible]);

  const setMany = (items, value) =>
    setSelected((prev) => {
      const next = { ...prev };
      items.forEach((p) => {
        next[p.id] = value;
      });
      return next;
    });

  const changeProject = (value) => {
    setProjectId(value);
    setSelected({});
  };

  const save = async (openAfter) => {
    setError('');
    const ids = chosenPhotos.map((p) => p.id);
    // Mantém a ordem original de quem já estava; as novas entram pela data.
    const pos = new Map(order.map((id, i) => [id, i]));
    const sortedIds = [...ids].sort((a, b) => {
      const pa = pos.has(a) ? pos.get(a) : Infinity;
      const pb = pos.has(b) ? pos.get(b) : Infinity;
      if (pa !== pb) return pa - pb;
      const fa = obraPhotos.find((p) => p.id === a);
      const fb = obraPhotos.find((p) => p.id === b);
      return String(fa?.taken_at).localeCompare(String(fb?.taken_at)) || a - b;
    });
    if (!title.trim()) return setError('Dê um título ao relatório.');
    if (rangeError) return setError(rangeError);
    if (!sortedIds.length) return setError('Escolha ao menos uma foto.');
    setSaving(true);
    try {
      const dates = mode === 'PERIODO' && from !== to ? { period_start: from, period_end: to } : { report_date: to, period_start: '', period_end: '' };
      const body = JSON.stringify({ project_id: Number(projectId), title: title.trim(), ...dates, photo_ids: sortedIds });
      const saved = editing
        ? await apiRequest(`/api/photos/reports/${report.id}`, { method: 'PUT', body })
        : await apiRequest('/api/photos/reports', { method: 'POST', body });
      onSaved?.(saved, { openReport: openAfter });
    } catch (err) {
      setError(err.message);
      setSaving(false);
    }
  };

  const btn = 'px-3 py-1.5 rounded-lg border border-slate-300 text-xs font-bold text-slate-700 hover:bg-slate-50';
  const input = 'w-full px-3 py-2 rounded-lg border border-slate-300 text-sm bg-white';

  return (
    <div className="fixed inset-0 z-[56] bg-slate-950/70 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4" onClick={onClose}>
      <div
        className="bg-white rounded-2xl max-w-4xl w-full max-h-[94vh] flex flex-col shadow-2xl border border-slate-200"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-label={editing ? 'Editar relatório fotográfico' : 'Novo relatório fotográfico'}
      >
        <div className="p-4 sm:p-5 border-b border-slate-200 space-y-3">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h3 className="text-base font-bold text-slate-900 inline-flex items-center gap-2">
                <FileText className="w-5 h-5 text-indigo-600" />
                {editing ? 'Editar relatório fotográfico' : 'Novo relatório fotográfico'}
              </h3>
              <p className="text-xs text-slate-500">
                Só as fotos escolhidas vão para o RDO: o laudo de cada uma (ou o título, sem laudo) vira serviço na folha do dia da foto. Uma foto pode estar em mais de um relatório.
              </p>
            </div>
            <button type="button" onClick={onClose} className="text-slate-400 hover:text-slate-600" aria-label="Fechar">
              <X className="w-5 h-5" />
            </button>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label htmlFor="pre-title" className="block text-xs font-semibold text-slate-700 mb-1">Título do relatório *</label>
              <input id="pre-title" className={input} value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Ex.: Vistoria da drenagem km 12" maxLength={200} />
            </div>
            <div>
              <label htmlFor="pre-obra" className="block text-xs font-semibold text-slate-700 mb-1">Obra *</label>
              <select id="pre-obra" className={input} value={projectId} onChange={(e) => changeProject(e.target.value)} disabled={editing}>
                {obras.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.code} — {o.name}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <div className="flex flex-wrap items-end gap-3">
            <div role="radiogroup" aria-label="Relatório por data ou por período" className="inline-flex rounded-lg border border-slate-300 p-0.5 bg-slate-50">
              {[
                ['DATA', 'Por data'],
                ['PERIODO', 'Por período']
              ].map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  role="radio"
                  aria-checked={mode === id}
                  onClick={() => setMode(id)}
                  className={`px-3 py-1.5 rounded-md text-xs font-bold ${mode === id ? 'bg-indigo-600 text-white' : 'text-slate-700 hover:bg-white'}`}
                >
                  {label}
                </button>
              ))}
            </div>
            {mode === 'DATA' ? (
              <div>
                <label htmlFor="pre-date" className="block text-xs font-semibold text-slate-700 mb-1">Data *</label>
                <input id="pre-date" type="date" className={`${input} w-40`} value={reportDate} onChange={(e) => setReportDate(e.target.value)} />
              </div>
            ) : (
              <>
                <div>
                  <label htmlFor="pre-from" className="block text-xs font-semibold text-slate-700 mb-1">De *</label>
                  <input id="pre-from" type="date" className={`${input} w-40`} value={periodStart} onChange={(e) => setPeriodStart(e.target.value)} />
                </div>
                <div>
                  <label htmlFor="pre-to" className="block text-xs font-semibold text-slate-700 mb-1">Até *</label>
                  <input id="pre-to" type="date" className={`${input} w-40`} value={periodEnd} onChange={(e) => setPeriodEnd(e.target.value)} />
                </div>
              </>
            )}
            <p className="text-xs text-slate-500 pb-2">
              {rangeError ? (
                <span className="text-rose-600">{rangeError}</span>
              ) : (
                <>Fotos escolhidas vão para a folha RDO do dia de cada uma; a folha de <b>{formatDateBR(to)}</b> cita o relatório.</>
              )}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <label htmlFor="pre-usage" className="sr-only">Finalidade</label>
            <select
              id="pre-usage"
              value={usage}
              onChange={(e) => setUsage(e.target.value)}
              disabled={onlyChosen}
              className="px-3 py-1.5 rounded-lg border border-slate-300 text-sm bg-white disabled:opacity-50"
            >
              {USAGE_FILTERS.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.id === 'EVIDENCE' ? `${f.label} (${evidenceCount})` : f.label}
                </option>
              ))}
            </select>
            <label className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-700">
              <input type="checkbox" checked={onlyChosen} onChange={(e) => setOnlyChosen(e.target.checked)} />
              Só as escolhidas
            </label>
            <span className="flex-1" />
            {!onlyChosen && (
              <>
                <button type="button" className={btn} onClick={() => setMany(visible, true)}>
                  Marcar todas
                </button>
                <button type="button" className={btn} onClick={() => setMany(visible, false)}>
                  Desmarcar
                </button>
              </>
            )}
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-4 sm:p-5 space-y-4">
          {loadError && <p className="text-xs text-rose-600">Não foi possível carregar todas as fotos da obra: {loadError}</p>}
          {outside > 0 && (
            <p className="text-xs text-amber-700">
              {outside} foto(s) escolhida(s) antes ficam fora porque não são {mode === 'PERIODO' ? 'deste período' : 'desta data'}.
            </p>
          )}
          {days.length === 0 && (
            <p className="text-sm text-slate-500 text-center py-10">
              {onlyChosen
                ? 'Nenhuma foto escolhida ainda.'
                : usage === 'ALL'
                  ? `Nenhuma foto desta obra ${mode === 'PERIODO' ? 'neste período' : 'nesta data'}.`
                  : `Nenhuma foto com essa finalidade ${mode === 'PERIODO' ? 'neste período' : 'nesta data'}.`}
            </p>
          )}
          {days.map(({ date, items }) => {
            const n = items.filter((p) => selected[p.id]).length;
            return (
              <div key={date} className="grid grid-cols-1 sm:grid-cols-[110px_1fr] gap-2 sm:gap-3 border-t border-slate-100 pt-3 first:border-t-0 first:pt-0">
                <div className="text-xs">
                  <div className="font-bold text-slate-900 text-sm">{dayLabel(date)}</div>
                  <div className={n ? 'text-indigo-700 font-semibold' : 'text-slate-400'}>
                    {n} de {items.length} escolhida(s)
                  </div>
                </div>
                <div className="flex flex-wrap gap-2">
                  {items.map((p) => {
                    const on = !!selected[p.id];
                    const ev = isEvidence(p);
                    return (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => setSelected((prev) => ({ ...prev, [p.id]: !prev[p.id] }))}
                        aria-pressed={on}
                        title={`${p.title}${p.description ? ` — Laudo: ${p.description}` : ''}`}
                        className={`relative w-24 sm:w-28 rounded-lg overflow-hidden border-2 transition ${
                          on ? 'border-indigo-600' : 'border-transparent opacity-50 hover:opacity-80'
                        }`}
                      >
                        <img src={p.image_url} alt={p.title} className="w-full aspect-[4/3] object-cover bg-slate-200" loading="lazy" />
                        <span
                          className={`absolute top-1 left-1 w-5 h-5 rounded flex items-center justify-center border ${
                            on ? 'bg-indigo-600 border-indigo-600 text-white' : 'bg-white/90 border-slate-300 text-transparent'
                          }`}
                        >
                          <Check className="w-3.5 h-3.5" />
                        </span>
                        {ev && (
                          <span className="absolute bottom-6 right-1 inline-flex items-center gap-0.5 px-1 rounded bg-rose-600 text-white text-[9px] font-bold">
                            <AlertTriangle className="w-2.5 h-2.5" />
                            {Array.isArray(p.occurrences) && p.occurrences.length ? `Oc. #${p.occurrences[0].id}` : 'Oc.'}
                          </span>
                        )}
                        <span className="block px-1 py-0.5 text-[10px] text-slate-700 truncate text-left bg-white">{p.title}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>

        <div className="p-4 sm:px-5 border-t border-slate-200 flex flex-wrap items-center justify-between gap-3">
          <span className="text-sm text-slate-700">
            <b>{chosenPhotos.length} foto(s)</b> no relatório
            {error && <span className="block text-xs text-rose-600">{error}</span>}
          </span>
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={onClose} className="px-4 py-2 rounded-lg border border-slate-300 text-sm font-semibold text-slate-700 hover:bg-slate-50">
              Cancelar
            </button>
            <button
              type="button"
              disabled={saving}
              onClick={() => save(false)}
              className="px-4 py-2 rounded-lg border border-indigo-600 text-indigo-700 text-sm font-bold hover:bg-indigo-50 disabled:opacity-50"
            >
              Salvar
            </button>
            <button
              type="button"
              disabled={saving}
              onClick={() => save(true)}
              className="px-4 py-2 rounded-lg bg-amber-500 hover:bg-amber-600 text-slate-950 text-sm font-bold disabled:opacity-50"
            >
              {saving ? 'Salvando...' : 'Salvar e gerar relatório'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
