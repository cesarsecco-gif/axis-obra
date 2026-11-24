// Fluxo de atendimento de uma ocorrência: trilha de etapas + ações conforme quem está vendo.
// Dono: atribuir / trocar responsável, aceitar e encerrar, marcar como não atendida, cobrar.
// Responsável atual: responder e devolver ao dono, ou encaminhar a outro responsável.
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { X, ArrowRight, Camera, Image as ImageIcon, Send, CheckCircle2, RotateCcw, BellRing, UserPlus, Lock, Clock } from 'lucide-react';
import { apiRequest, formatDateBR } from '../api';
import { compressPhoto, formatBytes, isTouchDevice } from '../imageUtils';
import { readGpsFromFile } from '../exifGps';

const PRIORITIES = [
  { code: 'BAIXA', label: 'Baixa', on: 'bg-slate-100 border-slate-400 text-slate-800' },
  { code: 'NORMAL', label: 'Normal', on: 'bg-sky-50 border-sky-500 text-sky-800' },
  { code: 'ALTA', label: 'Alta', on: 'bg-orange-50 border-orange-500 text-orange-800' },
  { code: 'URGENTE', label: 'Urgente', on: 'bg-rose-50 border-rose-500 text-rose-800' }
];
const PRIORITY_BADGE = {
  BAIXA: 'bg-slate-100 text-slate-700 border-slate-300',
  NORMAL: 'bg-sky-50 text-sky-800 border-sky-200',
  ALTA: 'bg-orange-50 text-orange-800 border-orange-200',
  URGENTE: 'bg-rose-50 text-rose-800 border-rose-200'
};
const OUTCOME_TEXT = {
  RETURNED: 'Respondida e devolvida ao dono',
  FORWARDED: 'Respondida e encaminhada',
  REASSIGNED: 'Responsável trocado pelo dono',
  CANCELLED: 'Encerrada pelo dono'
};
const KIND_TEXT = { ASSIGN: 'Atribuída', REASSIGN: 'Responsável trocado', FORWARD: 'Encaminhada', REOPEN: 'Não atendida, devolvida' };

export function formatDateTime(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit' });
}

function durationText(fromIso, toIso) {
  if (!fromIso) return '';
  const ms = (toIso ? new Date(toIso) : new Date()) - new Date(fromIso);
  if (!Number.isFinite(ms) || ms < 0) return '';
  const h = Math.floor(ms / 3600000);
  if (h < 1) return `${Math.max(1, Math.round(ms / 60000))} min`;
  if (h < 48) return `${h}h`;
  return `${Math.floor(h / 24)}d ${h % 24}h`;
}

const initials = (name) =>
  String(name || '?')
    .split(' ')
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0])
    .join('')
    .toUpperCase();

function Avatar({ name, tone = 'bg-slate-700' }) {
  return (
    <span className={`inline-flex items-center justify-center w-6 h-6 rounded-full text-[10px] font-black text-white shrink-0 ${tone}`}>
      {initials(name)}
    </span>
  );
}

function fileToDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

// Destino (responsável, prioridade, prazo, orientação) usado ao atribuir e ao encaminhar.
function TargetFields({ users, excludeIds, value, onChange, guidanceLabel, guidanceRequired }) {
  const options = users.filter((u) => !excludeIds.includes(u.id));
  return (
    <div className="space-y-3">
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <label className="block text-xs font-bold text-slate-600">
          Responsável
          <select
            value={value.to_user_id}
            onChange={(e) => onChange({ ...value, to_user_id: e.target.value })}
            className="mt-1 w-full px-3 py-2 rounded-lg border border-slate-300 text-sm bg-white font-medium text-slate-900 outline-none focus:ring-2 focus:ring-amber-500"
          >
            <option value="">Escolha quem vai atender</option>
            {options.map((u) => (
              <option key={u.id} value={u.id}>
                {u.name}
                {u.job_title ? ` · ${u.job_title}` : ''}
              </option>
            ))}
          </select>
        </label>
        <label className="block text-xs font-bold text-slate-600">
          Prazo para atendimento
          <input
            type="date"
            value={value.due_date}
            onChange={(e) => onChange({ ...value, due_date: e.target.value })}
            className="mt-1 w-full px-3 py-2 rounded-lg border border-slate-300 text-sm font-medium text-slate-900 outline-none focus:ring-2 focus:ring-amber-500"
          />
        </label>
      </div>
      <div>
        <span className="block text-xs font-bold text-slate-600 mb-1">Grau de prioridade</span>
        <div className="grid grid-cols-4 gap-1.5">
          {PRIORITIES.map((p) => (
            <button
              key={p.code}
              type="button"
              onClick={() => onChange({ ...value, priority: p.code })}
              className={`py-1.5 rounded-lg border text-xs font-bold transition ${
                value.priority === p.code ? p.on : 'border-slate-200 text-slate-500 hover:bg-slate-50'
              }`}
            >
              {p.label}
            </button>
          ))}
        </div>
      </div>
      <label className="block text-xs font-bold text-slate-600">
        {guidanceLabel}
        {guidanceRequired ? ' *' : ' (opcional)'}
        <textarea
          rows={2}
          value={value.guidance}
          onChange={(e) => onChange({ ...value, guidance: e.target.value })}
          className="mt-1 w-full px-3 py-2 rounded-lg border border-slate-300 text-sm font-medium text-slate-900 outline-none focus:ring-2 focus:ring-amber-500"
          placeholder="O que a pessoa precisa fazer"
        />
      </label>
    </div>
  );
}

const emptyTarget = { to_user_id: '', priority: 'NORMAL', due_date: '', guidance: '' };

export default function OccurrenceFlowModal({ occurrence, currentUser, statusInfo, onClose, onChanged, initialMode = null }) {
  const [occ, setOcc] = useState(occurrence);
  const [steps, setSteps] = useState([]);
  const [history, setHistory] = useState([]);
  const [users, setUsers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [mode, setMode] = useState(initialMode); // null | ASSIGN | RESPOND | ACCEPT | REJECT
  const [respondAction, setRespondAction] = useState('RETURN');
  const [target, setTarget] = useState(emptyTarget);
  const [response, setResponse] = useState('');
  const [reason, setReason] = useState('');
  const [note, setNote] = useState('');
  const [photos, setPhotos] = useState([]); // [{ base64, size, originalSize, name }]
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [info, setInfo] = useState('');
  const cameraRef = useRef(null);
  const galleryRef = useRef(null);

  const isAdmin = currentUser?.permissions === 'ALL';
  const isOwner = Number(occ.user_id) === Number(currentUser?.id);
  const isAssignee = occ.assigned_to && Number(occ.assigned_to) === Number(currentUser?.id);
  const ownerPowers = isOwner || isAdmin;
  const assigneePowers = Boolean(occ.assigned_to) && (isAssignee || isAdmin);
  const resolved = Boolean(statusInfo?.(occ.status)?.resolved);
  const awaitingOwner = occ.status === 'AGUARDANDO_VALIDACAO' && !occ.assigned_to;
  const st = statusInfo?.(occ.status) || { label: occ.status, badge: 'bg-slate-100 text-slate-700 border-slate-300' };

  const load = async () => {
    try {
      const [s, u, h] = await Promise.all([
        apiRequest(`/api/occurrences/${occ.id}/steps`),
        apiRequest(`/api/occurrences/${occ.id}/assignable-users`),
        apiRequest(`/api/occurrences/${occ.id}/history`).catch(() => [])
      ]);
      setSteps(Array.isArray(s) ? s : []);
      setHistory(Array.isArray(h) ? h : []);
      setUsers(Array.isArray(u) ? u : []);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, [occ.id]);

  const lastResponder = useMemo(() => {
    const r = [...steps].reverse().find((s) => s.outcome === 'RETURNED');
    return r ? { id: r.to_user_id, name: r.to_user_name } : null;
  }, [steps]);

  const openMode = (m) => {
    setError('');
    setInfo('');
    setMode(m);
    setResponse('');
    setReason('');
    setNote('');
    setPhotos([]);
    setRespondAction('RETURN');
    setTarget(
      m === 'REJECT' && lastResponder ? { ...emptyTarget, to_user_id: String(lastResponder.id || '') } : emptyTarget
    );
  };

  const addFiles = async (fileList) => {
    const files = Array.from(fileList || []).slice(0, 10);
    const next = [];
    for (const f of files) {
      try {
        // GPS lido do original: a compressão apaga o EXIF
        const gps = await readGpsFromFile(f);
        const r = await compressPhoto(f);
        next.push({ base64: await fileToDataUrl(r.file), size: r.file.size, originalSize: r.originalSize, name: f.name, gps });
      } catch {
        /* ignora arquivo ilegível */
      }
    }
    setPhotos((prev) => [...prev, ...next].slice(0, 20));
  };

  const run = async (path, body, success) => {
    setBusy(true);
    setError('');
    try {
      const updated = await apiRequest(path, { method: 'POST', body: JSON.stringify(body) });
      if (updated && updated.id) {
        setOcc(updated);
        onChanged?.(updated);
      }
      setMode(null);
      setInfo(success);
      await load();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const submit = () => {
    if (mode === 'ASSIGN') {
      if (!target.to_user_id) return setError('Escolha o responsável.');
      return run(`/api/occurrences/${occ.id}/flow/assign`, target, 'Responsável definido. Ele recebeu um alerta.');
    }
    if (mode === 'REJECT') {
      if (!reason.trim()) return setError('Explique por que a ocorrência não foi atendida.');
      if (!target.to_user_id) return setError('Escolha quem vai continuar o atendimento.');
      return run(`/api/occurrences/${occ.id}/flow/assign`, { ...target, reason }, 'Ocorrência devolvida para atendimento.');
    }
    if (mode === 'ACCEPT') {
      return run(`/api/occurrences/${occ.id}/flow/accept`, { note }, 'Atendimento aceito. Ocorrência encerrada.');
    }
    if (mode === 'RESPOND') {
      if (!response.trim()) return setError('Descreva o atendimento realizado.');
      const body = { action: respondAction, response, photos: photos.map((p) => ({
        base64: p.base64,
        ...(p.gps ? { latitude: p.gps.latitude, longitude: p.gps.longitude, gps_source: 'EXIF' } : {})
      })) };
      if (respondAction === 'FORWARD') {
        if (!target.to_user_id) return setError('Escolha o novo responsável.');
        if (!target.guidance.trim()) return setError('Escreva a orientação para o próximo responsável.');
        Object.assign(body, target);
      }
      return run(
        `/api/occurrences/${occ.id}/flow/respond`,
        body,
        respondAction === 'RETURN' ? 'Atendimento enviado ao dono para validação.' : 'Ocorrência encaminhada.'
      );
    }
    return null;
  };

  const remind = async () => {
    setError('');
    try {
      await apiRequest(`/api/occurrences/${occ.id}/flow/remind`, { method: 'POST', body: '{}' });
      setInfo('O responsável recebeu um alerta de cobrança.');
    } catch (err) {
      setError(err.message);
    }
  };

  const holderName = occ.assigned_to ? occ.assignee_name : occ.author_name;
  const submitLabel = {
    ASSIGN: 'Atribuir',
    REJECT: 'Devolver para atendimento',
    ACCEPT: 'Aceitar e encerrar',
    RESPOND: respondAction === 'RETURN' ? 'Devolver ao dono' : 'Encaminhar'
  }[mode];

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-950/60 p-0 sm:p-4" role="dialog" aria-modal="true">
      <div className="bg-white w-full sm:max-w-5xl max-h-[96vh] sm:max-h-[92vh] rounded-t-2xl sm:rounded-2xl shadow-2xl flex flex-col overflow-hidden">
        {/* Cabeçalho */}
        <div className="px-5 py-4 border-b border-slate-200 flex items-start justify-between gap-3">
          <div className="min-w-0 space-y-1.5">
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className="font-mono text-slate-500">OC-{String(occ.id).padStart(4, '0')}</span>
              <span className={`px-2 py-0.5 rounded-md font-bold border ${st.badge}`}>{st.label}</span>
              {occ.step_priority && occ.assigned_to && (
                <span className={`px-2 py-0.5 rounded-md font-bold border ${PRIORITY_BADGE[occ.step_priority] || ''}`}>
                  Prioridade {PRIORITIES.find((p) => p.code === occ.step_priority)?.label}
                </span>
              )}
            </div>
            <h2 className="text-lg font-black text-slate-900 leading-snug">{occ.title}</h2>
            <p className="text-xs text-slate-500">
              {occ.project_code} — {occ.project_name} · Aberta por <b className="text-slate-700">{occ.author_name || '—'}</b> em{' '}
              {formatDateBR(occ.occurrence_date)}
            </p>
          </div>
          <button type="button" onClick={onClose} className="p-2 rounded-lg hover:bg-slate-100 text-slate-500" aria-label="Fechar">
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_300px]">
          {/* Trilha */}
          <div className="p-5 space-y-4 min-w-0">
            <p className="text-sm text-slate-600 leading-relaxed">{occ.description}</p>
            <div className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
              Trilha de atendimento {steps.length ? `· ${steps.length} etapa(s)` : ''}
            </div>
            {loading ? (
              <p className="text-sm text-slate-500">Carregando trilha...</p>
            ) : steps.length === 0 ? (
              <div className="p-4 rounded-xl border border-dashed border-slate-300 text-sm text-slate-500">
                Ainda sem responsável. {ownerPowers && !resolved ? 'Atribua alguém para iniciar o atendimento.' : 'A ocorrência está com o dono.'}
              </div>
            ) : (
              <ol className="space-y-0">
                {steps.map((s, idx) => {
                  const open = !s.outcome;
                  const last = idx === steps.length - 1;
                  return (
                    <li key={s.id} className="grid grid-cols-[30px_minmax(0,1fr)] gap-3 relative pb-4">
                      {!last && <span className="absolute left-[14px] top-8 bottom-0 w-0.5 bg-slate-200" aria-hidden="true" />}
                      <span
                        className={`w-[30px] h-[30px] rounded-full flex items-center justify-center text-xs font-black border-2 ${
                          open ? 'bg-amber-400 border-amber-400 text-slate-950' : 'bg-slate-900 border-slate-900 text-white'
                        }`}
                      >
                        {s.seq}
                      </span>
                      <div
                        className={`rounded-xl border p-3.5 space-y-2 min-w-0 ${
                          open ? 'border-amber-400 ring-4 ring-amber-100' : 'border-slate-200'
                        }`}
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-1.5 text-xs font-semibold text-slate-800">
                            <Avatar name={s.from_user_name} />
                            {s.from_user_name}
                            <ArrowRight className="w-3.5 h-3.5 text-slate-400" />
                            <Avatar name={s.to_user_name} tone="bg-sky-700" />
                            {s.to_user_name}
                            <span className="text-slate-400 font-medium">· {KIND_TEXT[s.kind] || s.kind}</span>
                          </div>
                          <span className={`px-2 py-0.5 rounded-md text-[11px] font-bold border ${PRIORITY_BADGE[s.priority] || ''}`}>
                            Prioridade {PRIORITIES.find((p) => p.code === s.priority)?.label || s.priority}
                          </span>
                        </div>
                        <div className="flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-slate-500">
                          <span>
                            Recebida <b className="text-slate-700 font-mono">{formatDateTime(s.received_at)}</b>
                          </span>
                          {s.due_date && (
                            <span className={open && s.due_date < new Date().toISOString().slice(0, 10) ? 'text-rose-600 font-bold' : ''}>
                              Prazo <b className="font-mono">{formatDateBR(s.due_date)}</b>
                            </span>
                          )}
                          {s.viewed_at && (
                            <span>
                              Visualizada <b className="text-slate-700 font-mono">{formatDateTime(s.viewed_at)}</b>
                            </span>
                          )}
                          {s.responded_at ? (
                            <span>
                              {OUTCOME_TEXT[s.outcome] || 'Respondida'} <b className="text-slate-700 font-mono">{formatDateTime(s.responded_at)}</b>
                            </span>
                          ) : (
                            <span className="text-amber-700 font-bold">Resposta pendente</span>
                          )}
                          <span>
                            Tempo com {s.to_user_name?.split(' ')[0]}: <b className="text-slate-700">{durationText(s.received_at, s.responded_at)}</b>
                          </span>
                        </div>
                        {s.guidance && (
                          <div className="text-xs bg-indigo-50 text-slate-800 rounded-lg px-3 py-2 whitespace-pre-line">
                            <b className="text-indigo-700">Orientação:</b> {s.guidance}
                          </div>
                        )}
                        {s.response && (
                          <div className="text-sm text-slate-800 whitespace-pre-line">
                            <b>{['REASSIGNED', 'CANCELLED'].includes(s.outcome) ? 'Nota:' : 'Atendimento:'}</b> {s.response}
                          </div>
                        )}
                        {s.photos?.length > 0 && (
                          <div className="flex flex-wrap gap-2">
                            {s.photos.map((p) => (
                              <a key={p.id} href={p.image_url} target="_blank" rel="noreferrer" className="relative block">
                                <img src={p.image_url} alt="Foto do atendimento" className="w-20 h-16 object-cover rounded-lg border border-slate-200" />
                                {p.file_size ? (
                                  <span className="absolute bottom-1 right-1 text-[9px] font-mono bg-slate-900/75 text-white px-1 rounded">
                                    {formatBytes(p.file_size)}
                                  </span>
                                ) : null}
                              </a>
                            ))}
                          </div>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ol>
            )}

            {/* Fotos reaproveitadas do Registro Fotográfico */}
            {(occ.photos || []).some((p) => p.source_photo_id && p.source_origin === 'GALERIA') && (
              <div className="space-y-2">
                <div className="text-[11px] font-bold uppercase tracking-wider text-slate-400">Fotos do Registro Fotográfico</div>
                <div className="flex flex-wrap gap-2">
                  {occ.photos
                    .filter((p) => p.source_photo_id && p.source_origin === 'GALERIA')
                    .map((p) => (
                      <a key={p.id} href={p.image_url} target="_blank" rel="noreferrer" className="block w-28 rounded-lg border border-slate-200 overflow-hidden bg-white">
                        <img src={p.image_url} alt={p.caption || 'Foto do Registro Fotográfico'} className="w-full h-16 object-cover" />
                        <span className="block px-1.5 py-1 text-[10px] text-slate-600 leading-tight">
                          {formatDateBR(p.source_taken_at)}
                          {p.source_author_name ? ` · ${p.source_author_name}` : ''}
                        </span>
                      </a>
                    ))}
                </div>
              </div>
            )}

            {history.length > 0 && (
              <div className="space-y-2">
                <div className="text-[11px] font-bold uppercase tracking-wider text-slate-400">Histórico</div>
                <ol className="space-y-1.5 border-l-2 border-slate-200 ml-1.5 pl-3">
                  {[...history].reverse().map((h) => {
                    const statusChanged = h.from_status && h.to_status && h.from_status !== h.to_status;
                    return (
                      <li key={h.id} className="text-xs text-slate-700">
                        <span className="text-slate-400">{formatDateTime(h.changed_at && !h.changed_at.endsWith('Z') ? `${h.changed_at.replace(' ', 'T')}Z` : h.changed_at)}</span>{' '}
                        {h.note
                          ? h.user_name && !h.note.startsWith(h.user_name)
                            ? `${h.user_name}: ${h.note}`
                            : h.note
                          : `${h.user_name || 'Sistema'}${statusChanged ? ' mudou o status' : ''}`}
                        {statusChanged && (
                          <span className="text-slate-500">
                            {' '}
                            ({statusInfo?.(h.from_status)?.label || h.from_status} → {statusInfo?.(h.to_status)?.label || h.to_status})
                          </span>
                        )}
                      </li>
                    );
                  })}
                </ol>
              </div>
            )}
          </div>

          {/* Lateral: situação + ações */}
          <aside className="border-t lg:border-t-0 lg:border-l border-slate-200 bg-slate-50 p-5 space-y-4">
            <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5 text-xs">
              <dt className="text-slate-500">Dono</dt>
              <dd className="text-right font-semibold text-slate-800">{occ.author_name || '—'}</dd>
              <dt className="text-slate-500">Com quem está</dt>
              <dd className="text-right font-semibold text-slate-800">{resolved ? 'Encerrada' : holderName || '—'}</dd>
              {occ.assigned_to && occ.step_due_date && (
                <>
                  <dt className="text-slate-500">Prazo da etapa</dt>
                  <dd className="text-right font-semibold text-slate-800 font-mono">{formatDateBR(occ.step_due_date)}</dd>
                </>
              )}
              <dt className="text-slate-500">Tempo total</dt>
              <dd className="text-right font-semibold text-slate-800">
                {durationText(occ.created_at ? occ.created_at.replace(' ', 'T') + (occ.created_at.includes('Z') ? '' : 'Z') : '', null) || '—'}
              </dd>
            </dl>

            {info && <div className="text-xs font-semibold text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-lg p-2.5">{info}</div>}
            {error && <div className="text-xs font-semibold text-rose-700 bg-rose-50 border border-rose-200 rounded-lg p-2.5">{error}</div>}

            {!mode && (
              <div className="space-y-2">
                {resolved ? (
                  <div className="text-xs text-slate-500 flex items-start gap-2">
                    <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" /> Ocorrência encerrada. A trilha fica guardada como registro.
                  </div>
                ) : (
                  <>
                    {assigneePowers && (
                      <>
                        <div className="text-[11px] font-bold uppercase tracking-wider text-slate-400">Suas ações</div>
                        <button type="button" onClick={() => openMode('RESPOND')} className="w-full flex items-center justify-center gap-2 px-3 py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-sm font-bold">
                          <Send className="w-4 h-4" /> Registrar atendimento
                        </button>
                        <p className="text-[11px] text-slate-500">Depois de enviada, a resposta não pode ser editada.</p>
                      </>
                    )}
                    {ownerPowers && awaitingOwner && (
                      <>
                        <div className="text-[11px] font-bold uppercase tracking-wider text-slate-400">Validar o atendimento</div>
                        <button type="button" onClick={() => openMode('ACCEPT')} className="w-full flex items-center justify-center gap-2 px-3 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-bold">
                          <CheckCircle2 className="w-4 h-4" /> Aceitar e encerrar
                        </button>
                        <button type="button" onClick={() => openMode('REJECT')} className="w-full flex items-center justify-center gap-2 px-3 py-2.5 rounded-xl border border-rose-300 text-rose-700 hover:bg-rose-50 text-sm font-bold">
                          <RotateCcw className="w-4 h-4" /> Não atendida
                        </button>
                      </>
                    )}
                    {ownerPowers && !awaitingOwner && (
                      <>
                        <div className="text-[11px] font-bold uppercase tracking-wider text-slate-400">Ações do dono</div>
                        <button type="button" onClick={() => openMode('ASSIGN')} className="w-full flex items-center justify-center gap-2 px-3 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 text-sm font-bold">
                          <UserPlus className="w-4 h-4" /> {occ.assigned_to ? 'Trocar responsável' : 'Atribuir responsável'}
                        </button>
                        {occ.assigned_to && (
                          <button type="button" onClick={remind} className="w-full flex items-center justify-center gap-2 px-3 py-2.5 rounded-xl border border-slate-300 text-slate-700 hover:bg-white text-sm font-bold">
                            <BellRing className="w-4 h-4" /> Cobrar o responsável
                          </button>
                        )}
                      </>
                    )}
                    {!assigneePowers && !ownerPowers && (
                      <div className="text-xs text-slate-500 border border-dashed border-slate-300 rounded-xl p-3 flex gap-2">
                        <Lock className="w-4 h-4 shrink-0" />
                        Você pode ver a ocorrência e a trilha. Só o dono, o responsável atual e os administradores agem sobre ela.
                      </div>
                    )}
                  </>
                )}
              </div>
            )}

            {mode && (
              <div className="space-y-3">
                <div className="text-sm font-black text-slate-900">
                  {mode === 'ASSIGN' && (occ.assigned_to ? 'Trocar responsável' : 'Atribuir responsável')}
                  {mode === 'REJECT' && 'Não atendida'}
                  {mode === 'ACCEPT' && 'Aceitar atendimento'}
                  {mode === 'RESPOND' && 'Registrar atendimento'}
                </div>

                {mode === 'RESPOND' && (
                  <>
                    <label className="block text-xs font-bold text-slate-600">
                      Descrição do atendimento *
                      <textarea rows={4} value={response} onChange={(e) => setResponse(e.target.value)} className="mt-1 w-full px-3 py-2 rounded-lg border border-slate-300 text-sm font-medium text-slate-900 outline-none focus:ring-2 focus:ring-amber-500" placeholder="O que foi feito" />
                    </label>
                    <div>
                      <span className="block text-xs font-bold text-slate-600 mb-1">Fotos do atendimento</span>
                      <div className="grid grid-cols-2 gap-2">
                        {isTouchDevice() && (
                          <button type="button" onClick={() => cameraRef.current?.click()} className="flex items-center justify-center gap-1.5 py-2 rounded-lg border-2 border-dashed border-slate-300 text-xs font-bold text-slate-600 hover:bg-white">
                            <Camera className="w-4 h-4" /> Tirar foto
                          </button>
                        )}
                        <button type="button" onClick={() => galleryRef.current?.click()} className={`flex items-center justify-center gap-1.5 py-2 rounded-lg border-2 border-dashed border-slate-300 text-xs font-bold text-slate-600 hover:bg-white ${isTouchDevice() ? '' : 'col-span-2'}`}>
                          <ImageIcon className="w-4 h-4" /> {isTouchDevice() ? 'Galeria' : 'Escolher fotos'}
                        </button>
                      </div>
                      <input ref={cameraRef} type="file" accept="image/*" capture="environment" className="hidden" onChange={(e) => { addFiles(e.target.files); e.target.value = ''; }} />
                      <input ref={galleryRef} type="file" accept="image/*" multiple className="hidden" onChange={(e) => { addFiles(e.target.files); e.target.value = ''; }} />
                      {photos.length > 0 && (
                        <div className="flex flex-wrap gap-2 mt-2">
                          {photos.map((p, i) => (
                            <div key={i} className="relative">
                              <img src={p.base64} alt="" className="w-16 h-14 object-cover rounded-lg border border-slate-200" />
                              <span className="absolute bottom-0.5 left-0.5 text-[9px] font-mono bg-slate-900/75 text-white px-1 rounded">{formatBytes(p.size)}</span>
                              <button type="button" onClick={() => setPhotos((prev) => prev.filter((_, j) => j !== i))} className="absolute -top-1.5 -right-1.5 w-5 h-5 rounded-full bg-rose-600 text-white text-xs font-bold" aria-label="Remover foto">
                                ×
                              </button>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                    <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label="Destino">
                      {[
                        ['RETURN', 'Devolver ao dono', `${occ.author_name || 'O dono'} decide se foi atendida`],
                        ['FORWARD', 'Encaminhar a outro', 'Outra pessoa continua']
                      ].map(([code, label, hint]) => (
                        <button key={code} type="button" role="radio" aria-checked={respondAction === code} onClick={() => setRespondAction(code)} className={`text-left p-2.5 rounded-xl border-2 transition ${respondAction === code ? 'border-amber-500 bg-amber-50' : 'border-slate-200 bg-white'}`}>
                          <b className="block text-xs text-slate-900">{label}</b>
                          <span className="block text-[11px] text-slate-500">{hint}</span>
                        </button>
                      ))}
                    </div>
                    {respondAction === 'FORWARD' && (
                      <TargetFields users={users} excludeIds={[Number(occ.assigned_to)]} value={target} onChange={setTarget} guidanceLabel="Orientação para o atendimento" guidanceRequired />
                    )}
                  </>
                )}

                {mode === 'ASSIGN' && (
                  <TargetFields users={users} excludeIds={occ.assigned_to ? [Number(occ.assigned_to)] : []} value={target} onChange={setTarget} guidanceLabel="Orientação" />
                )}

                {mode === 'REJECT' && (
                  <>
                    <label className="block text-xs font-bold text-slate-600">
                      Por que não foi atendida? *
                      <textarea rows={2} value={reason} onChange={(e) => setReason(e.target.value)} className="mt-1 w-full px-3 py-2 rounded-lg border border-slate-300 text-sm font-medium text-slate-900 outline-none focus:ring-2 focus:ring-amber-500" />
                    </label>
                    <TargetFields users={users} excludeIds={[]} value={target} onChange={setTarget} guidanceLabel="Orientação" />
                  </>
                )}

                {mode === 'ACCEPT' && (
                  <label className="block text-xs font-bold text-slate-600">
                    Comentário de encerramento (opcional)
                    <input value={note} onChange={(e) => setNote(e.target.value)} className="mt-1 w-full px-3 py-2 rounded-lg border border-slate-300 text-sm font-medium text-slate-900 outline-none focus:ring-2 focus:ring-amber-500" placeholder="Ex.: conferido em campo" />
                  </label>
                )}

                <div className="flex gap-2 pt-1">
                  <button type="button" onClick={() => setMode(null)} disabled={busy} className="flex-1 px-3 py-2.5 rounded-xl border border-slate-300 text-sm font-bold text-slate-700 hover:bg-white">
                    Cancelar
                  </button>
                  <button type="button" onClick={submit} disabled={busy} className={`flex-1 px-3 py-2.5 rounded-xl text-sm font-bold disabled:opacity-60 ${mode === 'ACCEPT' ? 'bg-emerald-600 text-white hover:bg-emerald-700' : 'bg-amber-500 text-slate-950 hover:bg-amber-400'}`}>
                    {busy ? 'Enviando...' : submitLabel}
                  </button>
                </div>
              </div>
            )}

            {!mode && !resolved && occ.assigned_to && occ.step_received_at && (
              <p className="text-[11px] text-slate-500 flex items-center gap-1.5">
                <Clock className="w-3.5 h-3.5" /> Com {occ.assignee_name} há {durationText(occ.step_received_at, null)}
              </p>
            )}
          </aside>
        </div>
      </div>
    </div>
  );
}
