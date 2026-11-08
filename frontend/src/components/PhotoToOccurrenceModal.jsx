// Usar fotos do Registro Fotográfico em ocorrências: abrir uma nova (já preenchida com os dados da foto)
// ou anexar a uma ocorrência existente da mesma obra. A foto não é enviada de novo: o servidor
// reaproveita o mesmo arquivo e guarda de qual registro ela veio.
import React, { useEffect, useMemo, useState } from 'react';
import { X, AlertTriangle, Plus, Link2, Search, Send, ArrowLeft, Check } from 'lucide-react';
import { apiRequest, formatDateBR } from '../api';
import OccurrenceFlowModal from './OccurrenceFlowModal';

const PHASES = [
  { code: 'REGISTRO', label: 'Registro', hint: 'Constatado', on: 'bg-rose-50 border-rose-500 text-rose-800' },
  { code: 'TRATATIVA', label: 'Tratativa', hint: 'Em execução', on: 'bg-amber-50 border-amber-500 text-amber-800' },
  { code: 'CONCLUSAO', label: 'Conclusão', hint: 'Resolvido', on: 'bg-emerald-50 border-emerald-500 text-emerald-800' }
];

const BADGE = {
  slate: 'bg-slate-100 text-slate-700 border-slate-300',
  amber: 'bg-amber-100 text-amber-800 border-amber-300',
  orange: 'bg-orange-100 text-orange-800 border-orange-300',
  rose: 'bg-rose-100 text-rose-800 border-rose-300',
  emerald: 'bg-emerald-100 text-emerald-800 border-emerald-300',
  sky: 'bg-sky-100 text-sky-800 border-sky-300',
  indigo: 'bg-indigo-100 text-indigo-800 border-indigo-300',
  purple: 'bg-purple-100 text-purple-800 border-purple-300'
};
const RESOLVED_FALLBACK = ['RESOLVIDA', 'CONCLUIDA', 'ATENDIDA', 'FECHADA'];
const CHOICE_KEY = 'axis.fotoOcorrencia.escolha';
const MAX_PHOTOS = 20;

const readChoice = () => {
  try {
    const v = window.localStorage.getItem(CHOICE_KEY);
    return v === 'EXISTING' ? 'EXISTING' : 'NEW';
  } catch {
    return 'NEW';
  }
};
const saveChoice = (v) => {
  try {
    window.localStorage.setItem(CHOICE_KEY, v);
  } catch {
    /* navegador sem armazenamento local */
  }
};

const norm = (s) =>
  String(s || '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .trim();
const daysBetween = (a, b) => {
  const da = new Date(String(a || '').slice(0, 10));
  const dbb = new Date(String(b || '').slice(0, 10));
  if (Number.isNaN(da.getTime()) || Number.isNaN(dbb.getTime())) return Infinity;
  return Math.abs(da - dbb) / 86400000;
};
const sameSector = (a, b) => {
  const x = norm(a);
  const y = norm(b);
  return Boolean(x && y && (x === y || x.includes(y) || y.includes(x)));
};

function Thumbs({ photos }) {
  const shown = photos.slice(0, 4);
  return (
    <div className="flex shrink-0">
      {shown.map((p, i) => (
        <img
          key={p.id}
          src={p.image_url}
          alt={p.title}
          className={`w-14 h-11 object-cover rounded-lg border-2 border-white shadow-xs ${i ? '-ml-4' : ''}`}
        />
      ))}
      {photos.length > shown.length && (
        <span className="-ml-4 w-11 h-11 rounded-lg border-2 border-white bg-slate-900 text-amber-400 text-xs font-bold flex items-center justify-center">
          +{photos.length - shown.length}
        </span>
      )}
    </div>
  );
}

export default function PhotoToOccurrenceModal({
  photos: inputPhotos,
  currentUser,
  canCreate = true,
  canAttach = true,
  onClose,
  onDone
}) {
  // Fotos de obras diferentes não vão juntas: fica a obra da primeira foto.
  const projectId = inputPhotos[0]?.project_id;
  const photos = useMemo(
    () => inputPhotos.filter((p) => String(p.project_id) === String(projectId)).slice(0, MAX_PHOTOS),
    [inputPhotos, projectId]
  );
  const droppedOtherProject = inputPhotos.some((p) => String(p.project_id) !== String(projectId));
  const droppedOverLimit = inputPhotos.filter((p) => String(p.project_id) === String(projectId)).length > MAX_PHOTOS;
  const first = photos[0] || {};
  const latestDate = photos.map((p) => String(p.taken_at || '').slice(0, 10)).sort().pop() || '';
  const location = first.location_area || '';

  const [step, setStep] = useState('CHOOSE'); // CHOOSE | NEW | EXISTING
  const [choice, setChoice] = useState(() => (!canCreate ? 'EXISTING' : !canAttach ? 'NEW' : readChoice()));
  const [params, setParams] = useState([]);
  const [occurrences, setOccurrences] = useState([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [forwardTarget, setForwardTarget] = useState(null);

  useEffect(() => {
    let alive = true;
    Promise.all([
      apiRequest('/api/occurrence-params').catch(() => []),
      apiRequest(`/api/occurrences?projectId=${projectId}`).catch(() => [])
    ]).then(([p, o]) => {
      if (!alive) return;
      setParams(Array.isArray(p) ? p : []);
      setOccurrences(Array.isArray(o) ? o : []);
      setLoading(false);
    });
    return () => {
      alive = false;
    };
  }, [projectId]);

  const group = (key) => params.filter((p) => p.group_key === key);
  const types = group('TYPE');
  const severities = group('SEVERITY');
  const statuses = group('STATUS');
  const sectors = group('SECTOR');
  const resolvedCodes = useMemo(() => {
    const s = new Set(RESOLVED_FALLBACK);
    statuses.forEach((st) => st.is_resolved && s.add(st.code));
    return s;
  }, [params]);
  const paramInfo = (key, code) => {
    const f = group(key).find((p) => p.code === code || p.label === code);
    return { label: f?.label || code || '—', badge: BADGE[f?.color] || BADGE.slate };
  };
  const statusInfo = (code) => ({ ...paramInfo('STATUS', code), resolved: resolvedCodes.has(String(code || '').toUpperCase()) });
  const isOpen = (o) => !resolvedCodes.has(String(o.status || '').toUpperCase());

  // Ocorrências em aberto que combinam com a foto (mesmo setor ou mesma semana)
  const reasonsFor = (o) => {
    const r = [];
    if (location && sameSector(o.location_area, location)) r.push('mesmo setor');
    if (latestDate && daysBetween(o.occurrence_date, latestDate) <= 7) r.push('mesma semana');
    return r;
  };
  const similarOpen = occurrences.filter((o) => isOpen(o) && reasonsFor(o).length > 0);

  // ---------------- Nova ocorrência ----------------
  const defaultStatus = statuses.find((s) => s.code === 'ABERTA')?.code || statuses.find((s) => !s.is_resolved)?.code || 'ABERTA';
  const sectorMatch = sectors.find((s) => sameSector(s.label, location));
  const describeOrigin = () => {
    const author = first.author_name ? `, foto de ${first.author_name}` : '';
    const dates = [...new Set(photos.map((p) => formatDateBR(p.taken_at)))].join(', ');
    return `Constatado no Registro Fotográfico de ${dates}${author}. `;
  };
  const [form, setForm] = useState(null);
  useEffect(() => {
    if (loading || form) return;
    setForm({
      title: first.title || '',
      type: '',
      severity: '',
      status: defaultStatus,
      occurrence_date: latestDate,
      due_date: '',
      location_area: sectorMatch?.label || location,
      description: describeOrigin() + (photos.length === 1 && first.description ? first.description : '')
    });
  }, [loading]);

  const createOccurrence = async (forward) => {
    if (!form.title.trim() || !form.type || !form.severity || !form.description.trim()) {
      setError('Preencha título, tipo, severidade e descrição.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const occ = await apiRequest('/api/occurrences', {
        method: 'POST',
        body: JSON.stringify({
          project_id: projectId,
          ...form,
          responsible: currentUser?.name,
          library_photos: photos.map((p) => ({ photo_id: p.id, phase: 'REGISTRO' }))
        })
      });
      saveChoice('NEW');
      if (forward) setForwardTarget(occ);
      else onDone?.({ occurrence: occ, created: true, added: photos.length });
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  // ---------------- Ocorrência existente ----------------
  const [query, setQuery] = useState('');
  const [onlyOpen, setOnlyOpen] = useState(true);
  const [targetId, setTargetId] = useState(null);
  const [phase, setPhase] = useState('REGISTRO');
  const [caption, setCaption] = useState(first.title || '');
  const [note, setNote] = useState('');

  const photoIds = useMemo(() => new Set(photos.map((p) => Number(p.id))), [photos]);
  const alreadyIn = (o) => (o.photos || []).filter((ph) => photoIds.has(Number(ph.source_photo_id))).length;

  const listed = useMemo(() => {
    const q = norm(query);
    const rows = occurrences
      .filter((o) => (onlyOpen ? isOpen(o) : true))
      .filter((o) => !q || norm(`#${o.id} ${o.title} ${o.location_area} ${o.description}`).includes(q))
      .map((o) => ({ o, reasons: reasonsFor(o) }));
    const byDate = (a, b) => String(b.o.occurrence_date).localeCompare(String(a.o.occurrence_date)) || b.o.id - a.o.id;
    return {
      suggested: rows.filter((r) => r.reasons.length).sort((a, b) => b.reasons.length - a.reasons.length || byDate(a, b)),
      others: rows.filter((r) => !r.reasons.length).sort(byDate)
    };
  }, [occurrences, query, onlyOpen, params]);

  useEffect(() => {
    if (step === 'EXISTING' && targetId === null) {
      const firstFree = [...listed.suggested, ...listed.others].find((r) => alreadyIn(r.o) < photos.length);
      if (firstFree) setTargetId(firstFree.o.id);
    }
  }, [step, listed]);

  const attachToExisting = async () => {
    if (!targetId) return setError('Escolha a ocorrência.');
    setBusy(true);
    setError('');
    try {
      const occ = await apiRequest(`/api/occurrences/${targetId}/photos/from-library`, {
        method: 'POST',
        body: JSON.stringify({
          photo_ids: photos.map((p) => p.id),
          phase,
          caption: photos.length === 1 ? caption : undefined,
          note
        })
      });
      saveChoice('EXISTING');
      onDone?.({ occurrence: occ, created: false, added: occ.added, skipped: occ.skipped });
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  // ---------------- Encaminhar depois de criar ----------------
  if (forwardTarget) {
    return (
      <OccurrenceFlowModal
        occurrence={forwardTarget}
        currentUser={currentUser}
        statusInfo={statusInfo}
        initialMode="ASSIGN"
        onChanged={(o) => setForwardTarget(o)}
        onClose={() => onDone?.({ occurrence: forwardTarget, created: true, added: photos.length })}
      />
    );
  }

  const qty = photos.length === 1 ? '1 foto' : `${photos.length} fotos`;
  const dates = [...new Set(photos.map((p) => formatDateBR(p.taken_at)))].join(', ');
  const target = occurrences.find((o) => o.id === targetId);

  const inputCls =
    'mt-1 w-full px-3 py-2 rounded-lg border border-slate-300 text-sm text-slate-900 bg-white outline-none focus:ring-2 focus:ring-amber-500';
  const prefilled = 'bg-amber-50/60 border-amber-300';
  const FromPhoto = () => (
    <span className="ml-1.5 align-middle text-[9px] font-black uppercase tracking-wide px-1.5 py-px rounded bg-amber-100 text-amber-800 border border-amber-300">
      da foto
    </span>
  );

  const renderRow = ({ o, reasons }) => {
    const sev = paramInfo('SEVERITY', o.severity);
    const st = paramInfo('STATUS', o.status);
    const inIt = alreadyIn(o);
    const full = inIt >= photos.length;
    const on = targetId === o.id;
    return (
      <button
        key={o.id}
        type="button"
        disabled={full}
        onClick={() => setTargetId(o.id)}
        className={`w-full text-left grid grid-cols-[18px_1fr] sm:grid-cols-[18px_1fr_auto] gap-x-3 gap-y-1 items-center rounded-xl border px-3 py-2.5 transition ${
          on ? 'border-amber-500 bg-amber-50 ring-1 ring-amber-500' : 'border-slate-200 bg-white hover:border-slate-300'
        } ${full ? 'opacity-50 cursor-not-allowed' : ''}`}
      >
        <span className={`w-4 h-4 rounded-full border-2 ${on ? 'border-[5px] border-amber-500' : 'border-slate-400'}`} />
        <span className="min-w-0">
          <b className="block text-sm text-slate-900 truncate">
            #{o.id} · {o.title}
          </b>
          <span className="block text-[11px] text-slate-500 truncate">
            {formatDateBR(o.occurrence_date)} por {o.author_name || '—'}
            {o.assignee_name ? ` · com ${o.assignee_name}` : ''}
            {o.location_area ? ` · ${o.location_area}` : ''} · {(o.photos || []).length} foto(s)
          </span>
        </span>
        <span className="col-start-2 sm:col-start-3 flex flex-wrap gap-1 sm:justify-end">
          {full ? (
            <span className="text-[10px] font-bold px-1.5 py-0.5 rounded border bg-slate-100 text-slate-600 border-slate-300">já anexada</span>
          ) : (
            reasons.map((r) => (
              <span key={r} className="text-[10px] font-bold px-1.5 py-0.5 rounded border bg-amber-100 text-amber-800 border-amber-300">
                {r}
              </span>
            ))
          )}
          <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded border ${sev.badge}`}>{sev.label}</span>
          <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded border ${st.badge}`}>{st.label}</span>
        </span>
      </button>
    );
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-end sm:items-center justify-center sm:p-4"
      onClick={onClose}
    >
      <div
        className="bg-white w-full sm:max-w-2xl rounded-t-2xl sm:rounded-2xl shadow-2xl border border-slate-200 max-h-[92vh] flex flex-col"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label="Usar em ocorrência"
      >
        <div className="flex items-center gap-3 px-5 py-3.5 border-b border-slate-100">
          {step !== 'CHOOSE' && (
            <button
              type="button"
              onClick={() => {
                setError('');
                setStep('CHOOSE');
              }}
              className="p-1.5 -ml-1.5 rounded-lg hover:bg-slate-100 text-slate-500"
              aria-label="Voltar"
            >
              <ArrowLeft className="w-4 h-4" />
            </button>
          )}
          <h3 className="text-base font-bold text-slate-900 mr-auto">
            {step === 'CHOOSE' && 'Usar em ocorrência'}
            {step === 'NEW' && 'Nova ocorrência'}
            {step === 'EXISTING' && `Anexar ${qty} a uma ocorrência`}
          </h3>
          <button type="button" onClick={onClose} className="p-1.5 rounded-lg hover:bg-slate-100 text-slate-400" aria-label="Fechar">
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-5 space-y-4 overflow-y-auto">
          {/* Origem das fotos */}
          <div className="flex items-center gap-3 rounded-xl border border-slate-200 bg-slate-50 p-2.5">
            <Thumbs photos={photos} />
            <div className="min-w-0">
              <b className="block text-sm text-slate-900">
                {qty} de {dates}
              </b>
              <span className="block text-xs text-slate-500 truncate">
                {first.project_code} {location ? `· ${location}` : ''} {first.author_name ? `· por ${first.author_name}` : ''}
              </span>
            </div>
          </div>

          {(droppedOtherProject || droppedOverLimit) && (
            <p className="text-xs font-medium text-amber-800 bg-amber-50 border border-amber-200 rounded-lg p-2.5">
              {droppedOtherProject
                ? `Só vão as fotos da obra ${first.project_code || ''}. Fotos de outra obra ficaram de fora.`
                : `Só as primeiras ${MAX_PHOTOS} fotos vão nesta vez.`}
            </p>
          )}

          {error && <p className="text-xs font-semibold text-rose-700 bg-rose-50 border border-rose-200 rounded-lg p-2.5">{error}</p>}

          {step === 'CHOOSE' && (
            <>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3" role="radiogroup" aria-label="Destino das fotos">
                {[
                  ['NEW', Plus, 'Abrir nova ocorrência', 'O formulário abre com obra, data, setor e as fotos já preenchidos.'],
                  ['EXISTING', Link2, 'Anexar a uma existente', 'Junta as fotos a uma ocorrência desta obra.']
                ].map(([code, Icon, label, hint]) => {
                  const allowed = code === 'NEW' ? canCreate : canAttach;
                  return (
                  <button
                    key={code}
                    type="button"
                    role="radio"
                    aria-checked={choice === code}
                    disabled={!allowed}
                    title={allowed ? undefined : 'Seu perfil não permite esta opção'}
                    onClick={() => setChoice(code)}
                    className={`text-left rounded-xl border-2 p-3.5 transition flex sm:flex-col gap-3 sm:gap-2 disabled:opacity-40 disabled:cursor-not-allowed ${
                      choice === code ? 'border-amber-500 bg-amber-50' : 'border-slate-200 hover:border-slate-300'
                    }`}
                  >
                    <span className="w-9 h-9 rounded-lg bg-slate-900 text-amber-400 flex items-center justify-center shrink-0">
                      <Icon className="w-4 h-4" />
                    </span>
                    <span>
                      <b className="block text-sm text-slate-900">{label}</b>
                      <span className="block text-xs text-slate-500 mt-0.5">{hint}</span>
                    </span>
                  </button>
                  );
                })}
              </div>
              {!loading && similarOpen.length > 0 && (
                <p className="flex gap-2 items-start text-xs text-slate-600 bg-slate-100 rounded-lg p-2.5">
                  <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
                  <span>
                    {similarOpen.length === 1
                      ? 'Já existe 1 ocorrência em aberto nesta obra'
                      : `Já existem ${similarOpen.length} ocorrências em aberto nesta obra`}{' '}
                    no mesmo setor ou na mesma semana da foto. Confira antes de abrir uma nova.
                  </span>
                </p>
              )}
            </>
          )}

          {step === 'NEW' && form && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              <label className="sm:col-span-2 block text-xs font-bold text-slate-700">
                Título * {form.title === first.title && first.title ? <FromPhoto /> : null}
                <input
                  id="pto-title"
                  value={form.title}
                  onChange={(e) => setForm({ ...form, title: e.target.value })}
                  className={`${inputCls} ${form.title === first.title && first.title ? prefilled : ''}`}
                />
              </label>
              <label className="block text-xs font-bold text-slate-700">
                Categoria / Tipo *
                <select id="pto-type" value={form.type} onChange={(e) => setForm({ ...form, type: e.target.value })} className={inputCls}>
                  <option value="">Selecione…</option>
                  {types.map((t) => (
                    <option key={t.id} value={t.code}>
                      {t.label}
                    </option>
                  ))}
                </select>
              </label>
              <label className="block text-xs font-bold text-slate-700">
                Severidade *
                <select
                  id="pto-severity"
                  value={form.severity}
                  onChange={(e) => setForm({ ...form, severity: e.target.value })}
                  className={inputCls}
                >
                  <option value="">Selecione…</option>
                  {severities.map((s) => (
                    <option key={s.id} value={s.code}>
                      {s.label}
                    </option>
                  ))}
                </select>
              </label>
              <label className="block text-xs font-bold text-slate-700">
                Data da ocorrência * <FromPhoto />
                <input
                  id="pto-date"
                  type="date"
                  value={form.occurrence_date}
                  onChange={(e) => setForm({ ...form, occurrence_date: e.target.value })}
                  className={`${inputCls} ${prefilled}`}
                />
              </label>
              <label className="block text-xs font-bold text-slate-700">
                Prazo limite
                <input
                  id="pto-due"
                  type="date"
                  value={form.due_date}
                  onChange={(e) => setForm({ ...form, due_date: e.target.value })}
                  className={inputCls}
                />
              </label>
              <label className="block text-xs font-bold text-slate-700">
                Setor / Frente {location ? <FromPhoto /> : null}
                <select
                  id="pto-sector"
                  value={form.location_area}
                  onChange={(e) => setForm({ ...form, location_area: e.target.value })}
                  className={`${inputCls} ${location ? prefilled : ''}`}
                >
                  <option value="">—</option>
                  {form.location_area && !sectors.some((s) => s.label === form.location_area) && (
                    <option value={form.location_area}>{form.location_area}</option>
                  )}
                  {sectors.map((s) => (
                    <option key={s.id} value={s.label}>
                      {s.label}
                    </option>
                  ))}
                </select>
              </label>
              <label className="block text-xs font-bold text-slate-700">
                Status
                <select id="pto-status" value={form.status} onChange={(e) => setForm({ ...form, status: e.target.value })} className={inputCls}>
                  {statuses
                    .filter((s) => !s.is_resolved)
                    .map((s) => (
                      <option key={s.id} value={s.code}>
                        {s.label}
                      </option>
                    ))}
                </select>
              </label>
              <label className="sm:col-span-2 block text-xs font-bold text-slate-700">
                Descrição *
                <textarea
                  id="pto-desc"
                  rows={3}
                  value={form.description}
                  onChange={(e) => setForm({ ...form, description: e.target.value })}
                  className={`${inputCls} ${prefilled}`}
                />
              </label>
              <div className="sm:col-span-2">
                <span className="block text-xs font-bold text-slate-700 mb-1.5">Fotos da ocorrência ({photos.length})</span>
                <div className="flex flex-wrap gap-2">
                  {photos.map((p) => (
                    <div key={p.id} className="w-24 rounded-lg border border-slate-200 overflow-hidden bg-slate-50">
                      <img src={p.image_url} alt={p.title} className="w-full h-14 object-cover" />
                      <div className="p-1 space-y-0.5">
                        <span className="inline-block text-[8.5px] font-black px-1 rounded border bg-rose-100 text-rose-800 border-rose-300">
                          REGISTRO
                        </span>
                        <span className="block text-[9.5px] text-slate-600 truncate" title={p.title}>
                          {p.title}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}

          {step === 'EXISTING' && (
            <div className="space-y-3.5">
              <div className="flex flex-wrap gap-2">
                <label className="relative flex-1 min-w-[180px]">
                  <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    id="pto-search"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder="Buscar por título, número ou setor"
                    className="w-full pl-9 pr-3 py-2 rounded-lg border border-slate-300 text-sm outline-none focus:ring-2 focus:ring-amber-500"
                  />
                </label>
                <select
                  id="pto-only-open"
                  value={onlyOpen ? 'OPEN' : 'ALL'}
                  onChange={(e) => setOnlyOpen(e.target.value === 'OPEN')}
                  className="px-3 py-2 rounded-lg border border-slate-300 text-sm bg-white outline-none focus:ring-2 focus:ring-amber-500"
                >
                  <option value="OPEN">Só em aberto</option>
                  <option value="ALL">Todas</option>
                </select>
              </div>

              {loading ? (
                <p className="text-sm text-slate-500">Carregando ocorrências da obra…</p>
              ) : listed.suggested.length + listed.others.length === 0 ? (
                <p className="text-sm text-slate-500 bg-slate-50 border border-slate-200 rounded-lg p-3">
                  Nenhuma ocorrência {onlyOpen ? 'em aberto ' : ''}encontrada nesta obra.{' '}
                  {canCreate && (
                    <button type="button" className="font-semibold text-amber-700 underline" onClick={() => setStep('NEW')}>
                      Abrir nova ocorrência
                    </button>
                  )}
                </p>
              ) : (
                <div className="space-y-2 max-h-[38vh] overflow-y-auto pr-0.5">
                  {listed.suggested.length > 0 && (
                    <p className="text-[10.5px] font-black uppercase tracking-wider text-slate-500">Sugeridas para esta foto</p>
                  )}
                  {listed.suggested.map(renderRow)}
                  {listed.others.length > 0 && (
                    <p className="text-[10.5px] font-black uppercase tracking-wider text-slate-500 pt-1">
                      {listed.suggested.length ? 'Outras nesta obra' : 'Ocorrências desta obra'}
                    </p>
                  )}
                  {listed.others.map(renderRow)}
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div>
                  <span className="block text-xs font-bold text-slate-700">Fase das fotos</span>
                  <div className="mt-1 grid grid-cols-3 gap-1.5" role="radiogroup" aria-label="Fase das fotos">
                    {PHASES.map((p) => (
                      <button
                        key={p.code}
                        type="button"
                        role="radio"
                        aria-checked={phase === p.code}
                        onClick={() => setPhase(p.code)}
                        className={`rounded-lg border px-2 py-1.5 text-left transition ${
                          phase === p.code ? `${p.on} ring-1 ring-current` : 'border-slate-200 text-slate-600 hover:bg-slate-50'
                        }`}
                      >
                        <b className="block text-xs">{p.label}</b>
                        <span className="block text-[10px] opacity-80">{p.hint}</span>
                      </button>
                    ))}
                  </div>
                </div>
                {photos.length === 1 ? (
                  <label className="block text-xs font-bold text-slate-700">
                    Legenda
                    <input id="pto-caption" value={caption} onChange={(e) => setCaption(e.target.value)} className={`${inputCls} ${prefilled}`} />
                  </label>
                ) : (
                  <p className="text-xs text-slate-500 self-end pb-2">Cada foto leva o próprio título como legenda.</p>
                )}
              </div>
              <label className="block text-xs font-bold text-slate-700">
                Observação para o dono e o responsável (opcional)
                <textarea
                  id="pto-note"
                  rows={2}
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  placeholder="Ex.: a trinca avançou, ver foto de hoje."
                  className={inputCls}
                />
              </label>
            </div>
          )}
        </div>

        <div className="flex flex-wrap justify-end gap-2 px-5 py-3.5 border-t border-slate-100 bg-slate-50 rounded-b-2xl">
          <button type="button" onClick={onClose} className="px-4 py-2 rounded-lg border border-slate-300 bg-white text-sm font-semibold text-slate-700 hover:bg-slate-100">
            Cancelar
          </button>
          {step === 'CHOOSE' && (
            <button
              type="button"
              disabled={loading || photos.length === 0}
              onClick={() => {
                setError('');
                setStep(choice);
              }}
              className="px-4 py-2 rounded-lg bg-slate-900 text-white text-sm font-bold hover:bg-slate-800 disabled:opacity-50"
            >
              Continuar
            </button>
          )}
          {step === 'NEW' && (
            <>
              <button
                type="button"
                disabled={busy || !form}
                onClick={() => createOccurrence(false)}
                className="px-4 py-2 rounded-lg border border-slate-300 bg-white text-sm font-bold text-slate-800 hover:bg-slate-100 disabled:opacity-50"
              >
                Salvar
              </button>
              <button
                type="button"
                disabled={busy || !form}
                onClick={() => createOccurrence(true)}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-amber-500 text-slate-950 text-sm font-bold hover:bg-amber-600 disabled:opacity-50"
              >
                <Send className="w-4 h-4" />
                Salvar e encaminhar
              </button>
            </>
          )}
          {step === 'EXISTING' && (
            <button
              type="button"
              disabled={busy || !target}
              onClick={attachToExisting}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-amber-500 text-slate-950 text-sm font-bold hover:bg-amber-600 disabled:opacity-50"
            >
              {busy ? <Check className="w-4 h-4" /> : <Link2 className="w-4 h-4" />}
              {target ? `Anexar à #${target.id}` : 'Anexar'}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
