import React, { useCallback, useEffect, useState } from 'react';
import { X, Lock, CheckCircle2, AlertTriangle, XCircle, RefreshCw, Printer, Camera, Unlock, History, Truck } from 'lucide-react';
import { apiRequest } from '../api';
import PhotoReportModal from './PhotoReportModal';
import { equipmentReportHtml } from '../lib/resourceReports';

// Fechamento do mês do RDO: confere o mês, congela a emissão (RDO + relatório fotográfico +
// relatório Equipamentos e Máquinas) e guarda as revisões. Mês fechado não muda mais, mesmo se responsáveis, cabeçalho,
// efetivo ou pluviometria forem alterados depois.

const MONTHS = ['Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho', 'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro'];
const monthName = (ym) => {
  const [y, m] = String(ym || '').split('-');
  return y && m ? `${MONTHS[Number(m) - 1]}/${y}` : ym;
};
const brDate = (iso) => (iso ? String(iso).slice(0, 10).split('-').reverse().join('/') : '');
const brDateTime = (iso) => {
  if (!iso) return '';
  const d = new Date(iso);
  return Number.isNaN(+d) ? iso : `${d.toLocaleDateString('pt-BR')} ${d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}`;
};
const rev = (n) => `Rev. ${String(n).padStart(2, '0')}`;
const SIG_FIELDS = [
  { key: 'CONTRACT_MANAGER', label: 'Gerente de contrato da executora' },
  { key: 'SUPERVISOR_ENGINEER', label: 'Engenheiro da supervisora' },
  { key: 'FISCAL_ENGINEER', label: 'Engenheiro fiscal do DER' }
];

function parseServices(raw) {
  if (Array.isArray(raw)) return raw.map((s) => String(s || '').trim()).filter(Boolean);
  try {
    const arr = JSON.parse(raw || '[]');
    return Array.isArray(arr) ? arr.map((s) => String(s || '').trim()).filter(Boolean) : [];
  } catch {
    return [];
  }
}

function CheckRow({ state, label, detail, children }) {
  const icon =
    state === 'ok' ? (
      <CheckCircle2 className="w-4 h-4 text-emerald-600" />
    ) : state === 'warn' ? (
      <AlertTriangle className="w-4 h-4 text-amber-600" />
    ) : (
      <XCircle className="w-4 h-4 text-rose-600" />
    );
  return (
    <div className="flex items-start gap-2 py-2 border-b border-dashed border-slate-200 last:border-b-0">
      <span className="mt-0.5 shrink-0">{icon}</span>
      <div className="flex-1 min-w-0">
        <div className="text-xs font-semibold text-slate-800">{label}</div>
        {children}
      </div>
      <span className="text-[11px] font-mono text-slate-500 shrink-0">{detail}</span>
    </div>
  );
}

export default function MonthClosingModal({
  isOpen,
  onClose,
  projectId,
  projects,
  initialMonth,
  canFinalize,
  canReopen,
  onPrint,
  onGoToDate,
  onChanged
}) {
  const [month, setMonth] = useState(initialMonth);
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [reopenReason, setReopenReason] = useState('');
  const [showReopen, setShowReopen] = useState(false);
  const [showRegister, setShowRegister] = useState(false);
  const [registerSig, setRegisterSig] = useState({});
  const [photoReport, setPhotoReport] = useState(null); // { snapshot, meta }
  const [eqUnavailable, setEqUnavailable] = useState(null); // { closure, reason }

  useEffect(() => {
    if (isOpen) setMonth(initialMonth);
  }, [isOpen, initialMonth]);

  const load = useCallback(async () => {
    if (!projectId || !month) return;
    setLoading(true);
    setError('');
    try {
      const res = await apiRequest(`/api/rdo/months?projectId=${projectId}&month=${month}`);
      setData(res);
      setRegisterSig({
        CONTRACT_MANAGER: res.summary?.signatories?.CONTRACT_MANAGER || '',
        SUPERVISOR_ENGINEER: res.summary?.signatories?.SUPERVISOR_ENGINEER || '',
        FISCAL_ENGINEER: res.summary?.signatories?.FISCAL_ENGINEER || ''
      });
    } catch (err) {
      setError(err.message || 'Erro ao carregar o mês.');
    } finally {
      setLoading(false);
    }
  }, [projectId, month]);

  useEffect(() => {
    if (isOpen) {
      setShowReopen(false);
      setShowRegister(false);
      setNotice('');
      setEqUnavailable(null);
      load();
    }
  }, [isOpen, load]);

  if (!isOpen) return null;

  const run = async (fn, okMsg) => {
    setBusy(true);
    setError('');
    try {
      await fn();
      setNotice(okMsg);
      setShowReopen(false);
      setShowRegister(false);
      setReopenReason('');
      await load();
      onChanged && onChanged();
    } catch (err) {
      setError(err.message || 'Não foi possível concluir.');
    } finally {
      setBusy(false);
    }
  };

  const closeMonth = () =>
    run(
      () => apiRequest('/api/rdo/months/close', { method: 'POST', body: JSON.stringify({ project_id: Number(projectId), month }) }),
      `${monthName(month)} fechado e emitido. Use os botões RDO e Fotográfico para imprimir a emissão.`
    );

  const reopenMonth = () =>
    run(
      () =>
        apiRequest('/api/rdo/months/reopen', {
          method: 'POST',
          body: JSON.stringify({ project_id: Number(projectId), month, reason: reopenReason })
        }),
      `${monthName(month)} reaberto. Ao fechar de novo, a emissão sai como nova revisão.`
    );

  const registerDelivered = () =>
    run(
      () =>
        apiRequest('/api/rdo/months/register-delivered', {
          method: 'POST',
          body: JSON.stringify({ project_id: Number(projectId), month, signatories: registerSig })
        }),
      `${monthName(month)} registrado como já entregue, com os nomes informados.`
    );

  const loadSnapshot = (closureId) => apiRequest(`/api/rdo/months/${closureId}/snapshot`);

  const printRdo = async (closure) => {
    setError('');
    try {
      const res = await loadSnapshot(closure.id);
      const snap = res.snapshot || {};
      const meta = { ...closure };
      const records = (snap.rdos || []).map((r) => ({
        rdo: { ...r, settings: snap.settings, month_closure: meta },
        date: r.rdo_date,
        lines: parseServices(r.services_developed)
      }));
      if (records.length === 0) {
        setError('Esta emissão não tem folhas.');
        return;
      }
      onPrint(records);
    } catch (err) {
      setError(err.message || 'Erro ao abrir a emissão.');
    }
  };

  const openPhotoReport = async (closure) => {
    setError('');
    try {
      const res = await loadSnapshot(closure.id);
      setPhotoReport({ snapshot: res.snapshot || {}, meta: closure });
    } catch (err) {
      setError(err.message || 'Erro ao abrir a emissão.');
    }
  };

  // Relatório EQUIPAMENTOS E MÁQUINAS: de uma emissão (só a cópia gravada) ou prévia do mês aberto.
  const openEquipmentReport = async (closureRow) => {
    setError('');
    setEqUnavailable(null);
    // Abre a janela antes da busca para o navegador não bloquear o pop-up.
    const win = window.open('', '_blank', 'width=1000,height=880');
    if (!win) {
      setError('Habilite pop-ups para abrir o relatório Equipamentos e Máquinas.');
      return;
    }
    try {
      const res = closureRow
        ? await apiRequest(`/api/rdo/months/${closureRow.id}/equipment-report`)
        : await apiRequest(`/api/rdo/equipment-report?projectId=${projectId}&month=${month}`);
      if (!res.available) {
        win.close();
        setEqUnavailable({ closure: closureRow, reason: res.reason });
        return;
      }
      win.document.write(equipmentReportHtml(res, { origin: window.location.origin }));
      win.document.close();
    } catch (err) {
      win.close();
      setError(err.message || 'Erro ao abrir o relatório Equipamentos e Máquinas.');
    }
  };

  const closure = data?.closure || null;
  const history = data?.history || [];
  const missingRdo = data?.missing_rdo || [];
  const missingPrec = data?.missing_precipitation || [];
  const drafts = data?.drafts || [];
  const s = data?.summary || {};
  const blockers = [missingRdo.length > 0, missingPrec.length > 0, (data?.missing_signatories_count || 0) > 0].filter(Boolean).length;
  const okCount = data ? 6 - blockers - (drafts.length > 0 ? 1 : 0) : 0;
  const outdated = data?.resources_outdated || [];
  const noResources = data?.final_without_resources || [];
  const eqIncomplete = data?.equipment_report_incomplete || [];

  const dayLinks = (dates) => (
    <div className="flex flex-wrap gap-1 mt-1">
      {dates.slice(0, 12).map((d) => (
        <button
          key={d}
          type="button"
          onClick={() => {
            onGoToDate(d);
            onClose();
          }}
          className="px-1.5 py-0.5 rounded bg-slate-100 hover:bg-slate-200 text-[10px] font-mono text-slate-700"
        >
          {d.slice(8, 10)}
        </button>
      ))}
      {dates.length > 12 && <span className="text-[10px] text-slate-500">+{dates.length - 12}</span>}
    </div>
  );

  const [py, pm] = String(month || '').split('-');

  return (
    <div className="fixed inset-0 z-[60] bg-slate-950/60 backdrop-blur-sm flex items-start sm:items-center justify-center p-2 sm:p-4 overflow-y-auto">
      <div className="bg-white w-full max-w-4xl rounded-2xl shadow-2xl border border-slate-200 my-4">
        <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-4 border-b border-slate-200">
          <div className="min-w-0">
            <h2 className="text-base font-bold text-slate-900">Fechamento do mês</h2>
            <p className="text-[11px] text-slate-500">
              Confere o mês, emite o RDO, o relatório fotográfico e o Equipamentos e Máquinas juntos e congela o que foi entregue.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <input
              type="month"
              value={month}
              onChange={(e) => e.target.value && setMonth(e.target.value)}
              className="px-2.5 py-1.5 rounded-lg border border-slate-300 text-xs font-semibold"
              aria-label="Mês"
            />
            <button type="button" onClick={onClose} className="p-1.5 rounded-lg hover:bg-slate-100 text-slate-500" aria-label="Fechar">
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        <div className="p-5 space-y-4">
          {notice && <div className="p-3 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs font-semibold">{notice}</div>}
          {error && <div className="p-3 rounded-lg bg-rose-50 border border-rose-200 text-rose-800 text-xs font-semibold">{error}</div>}
          {eqUnavailable && (
            <div className="p-3 rounded-lg bg-amber-50 border border-amber-300 text-amber-900 text-xs space-y-1" role="alert">
              <div className="font-bold flex items-center gap-1.5">
                <AlertTriangle className="w-4 h-4" /> Relatório Equipamentos e Máquinas indisponível para{' '}
                {eqUnavailable.closure ? `${monthName(eqUnavailable.closure.month)} · ${rev(eqUnavailable.closure.revision)}` : monthName(month)}
              </div>
              <p>{eqUnavailable.reason}</p>
              <p>Nenhum relatório foi gerado com os cadastros de hoje, para não parecer um registro daquele mês.</p>
            </div>
          )}

          {loading || !data ? (
            <div className="text-xs text-slate-500 flex items-center gap-2">
              <RefreshCw className="w-4 h-4 animate-spin" /> Carregando {monthName(month)}...
            </div>
          ) : (
            <>
              {closure ? (
                <div className="p-3.5 rounded-xl bg-indigo-50 border border-indigo-200 text-indigo-900 text-xs flex flex-wrap items-center gap-2">
                  <Lock className="w-4 h-4 text-indigo-600 shrink-0" />
                  <span className="flex-1 min-w-0 font-semibold">
                    {monthName(month)} fechado · {rev(closure.revision)} · emitido em {brDateTime(closure.closed_at)} por{' '}
                    {closure.closed_by || '—'}
                    {closure.retroactive ? ' · registrado como já entregue' : ''}
                  </span>
                  <button type="button" onClick={() => printRdo(closure)} className="px-2.5 py-1 rounded-lg bg-white border border-indigo-200 font-bold inline-flex items-center gap-1">
                    <Printer className="w-3.5 h-3.5" /> RDO
                  </button>
                  <button type="button" onClick={() => openPhotoReport(closure)} className="px-2.5 py-1 rounded-lg bg-white border border-indigo-200 font-bold inline-flex items-center gap-1">
                    <Camera className="w-3.5 h-3.5" /> Fotográfico
                  </button>
                  <button
                    type="button"
                    onClick={() => openEquipmentReport(closure)}
                    className="px-2.5 py-1 rounded-lg bg-white border border-indigo-200 font-bold inline-flex items-center gap-1"
                  >
                    <Truck className="w-3.5 h-3.5" /> Equipamentos e Máquinas
                  </button>
                  {canReopen && (
                    <button
                      type="button"
                      onClick={() => setShowReopen((v) => !v)}
                      className="px-2.5 py-1 rounded-lg bg-amber-50 border border-amber-300 text-amber-900 font-bold inline-flex items-center gap-1"
                    >
                      <Unlock className="w-3.5 h-3.5" /> Reabrir mês
                    </button>
                  )}
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-[1.3fr_1fr] gap-4">
                  <div className="rounded-xl border border-slate-200 p-4">
                    <div className="flex items-center justify-between">
                      <span className="text-[10px] font-bold uppercase text-slate-500">Pronto para emitir</span>
                      <span className="text-xs font-mono font-bold">
                        {okCount} de 6
                      </span>
                    </div>
                    <div className="h-2 rounded bg-slate-200 overflow-hidden my-2">
                      <div className="h-full bg-emerald-600" style={{ width: `${(okCount / 6) * 100}%` }} />
                    </div>
                    <CheckRow state={missingRdo.length ? 'bad' : 'ok'} label={`RDO em todos os ${data.days} dias`} detail={`${data.rdo_count}/${data.days}`}>
                      {missingRdo.length > 0 && dayLinks(missingRdo)}
                    </CheckRow>
                    <CheckRow
                      state={missingPrec.length ? 'bad' : 'ok'}
                      label="Precipitação em todos os dias (Pluviometria ou digitada na folha)"
                      detail={`${data.days - missingPrec.length}/${data.days}`}
                    >
                      {missingPrec.length > 0 && dayLinks(missingPrec)}
                    </CheckRow>
                    <CheckRow
                      state={drafts.length ? 'warn' : 'ok'}
                      label={drafts.length ? 'Folhas em rascunho: serão finalizadas ao fechar' : 'Folhas finalizadas'}
                      detail={`${data.rdo_count - drafts.length}/${data.rdo_count}`}
                    >
                      {drafts.length > 0 && dayLinks(drafts)}
                    </CheckRow>
                    <CheckRow
                      state={data.missing_signatories_count ? 'bad' : 'ok'}
                      label="Responsáveis com nome em todos os dias"
                      detail={data.missing_signatories_count ? `${data.missing_signatories_count} faltando` : 'ok'}
                    >
                      {data.missing_signatories_count > 0 && (
                        <div className="text-[10px] text-rose-700 mt-0.5">
                          {[...new Set(data.missing_signatories.map((m) => m.role))].join(', ')} · Configurações › Responsáveis e assinaturas
                        </div>
                      )}
                    </CheckRow>
                    <CheckRow state="ok" label="Fotos do mês" detail={`${data.photos_count} fotos`} />
                    <CheckRow
                      state={eqIncomplete.length ? 'warn' : 'ok'}
                      label={
                        eqIncomplete.length
                          ? 'Equipamentos e Máquinas: equipamento sem data de mobilização (sai marcado como histórico incompleto)'
                          : 'Equipamentos e Máquinas: gerado junto com a emissão'
                      }
                      detail={`${data.equipment_report_rows ?? 0} equip.`}
                    >
                      {eqIncomplete.length > 0 && <div className="text-[10px] text-amber-800 mt-0.5">{eqIncomplete.slice(0, 10).join(', ')} · registre a mobilização em Equipamentos › Movimentações</div>}
                      <button type="button" onClick={() => openEquipmentReport(null)} className="mt-1 text-[10px] font-bold text-sky-700 hover:underline">
                        Ver prévia
                      </button>
                    </CheckRow>
                    {(outdated.length > 0 || noResources.length > 0) && (
                      <CheckRow
                        state="warn"
                        label={
                          outdated.length
                            ? 'Folhas finalizadas com relação de recursos diferente das movimentações atuais (a emissão usa a relação congelada de cada folha)'
                            : 'Folhas finalizadas antes do registro da relação de recursos (a emissão grava a relação atual)'
                        }
                        detail={`${outdated.length + noResources.length} folha(s)`}
                      >
                        {dayLinks([...outdated, ...noResources].sort())}
                      </CheckRow>
                    )}
                    <CheckRow state="ok" label="Cabeçalho e logos" detail="atuais" />
                    <div className="flex flex-wrap justify-end gap-2 mt-3">
                      {canFinalize && (
                        <button
                          type="button"
                          onClick={() => setShowRegister((v) => !v)}
                          className="px-3 py-2 rounded-lg border border-slate-300 bg-white text-xs font-semibold"
                        >
                          Registrar mês já entregue
                        </button>
                      )}
                      {canFinalize && (
                        <button
                          type="button"
                          onClick={closeMonth}
                          disabled={busy || !data.can_close}
                          className="px-4 py-2 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-bold disabled:opacity-50"
                        >
                          {busy ? 'Fechando...' : 'Fechar e emitir'}
                        </button>
                      )}
                    </div>
                    {!data.can_close && (
                      <p className="text-[10px] text-slate-500 text-right mt-1">Libera quando os itens em vermelho forem resolvidos.</p>
                    )}
                  </div>

                  <div className="rounded-xl border border-slate-200 p-4 space-y-3 text-xs">
                    <span className="text-[10px] font-bold uppercase text-slate-500">Resumo de {monthName(month)}</span>
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <div className="text-[10px] text-slate-500">Precipitação</div>
                        <div className="font-mono text-xl font-semibold">{String(s.precipitation_mm ?? 0).replace('.', ',')}</div>
                        <div className="text-[10px] text-slate-500">mm no mês</div>
                      </div>
                      <div>
                        <div className="text-[10px] text-slate-500">Efetivo médio</div>
                        <div className="font-mono text-xl font-semibold">{s.avg_work_force ?? 0}</div>
                        <div className="text-[10px] text-slate-500">dias com atividade</div>
                      </div>
                      <div>
                        <div className="text-[10px] text-slate-500">Equipamentos médio</div>
                        <div className="font-mono text-xl font-semibold">{s.avg_equipment ?? 0}</div>
                        <div className="text-[10px] text-slate-500">dias com atividade</div>
                      </div>
                    </div>
                    <div>
                      <div className="text-[10px] text-slate-500">Clima</div>
                      <div className="font-semibold">
                        {s.weather?.BOM || 0} bons · {s.weather?.INSTAVEL || 0} instáveis · {s.weather?.CHUVOSO || 0} chuvosos ·{' '}
                        {s.weather?.IMPRATICAVEL || 0} impraticáveis
                      </div>
                    </div>
                    <div>
                      <div className="text-[10px] text-slate-500">Situação dos dias</div>
                      <div className="font-semibold">
                        {s.day_status?.TRABALHADO || 0} trabalhados · {s.day_status?.PARCIAL || 0} parciais · {s.day_status?.PARALISADO || 0}{' '}
                        paralisados
                      </div>
                    </div>
                    <div>
                      <div className="text-[10px] text-slate-500">Assinam no fim do mês</div>
                      <div className="font-semibold">
                        {[s.signatories?.CONTRACT_MANAGER, s.signatories?.SUPERVISOR_ENGINEER, s.signatories?.FISCAL_ENGINEER]
                          .filter(Boolean)
                          .join(' · ') || '—'}
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {showReopen && closure && (
                <div className="rounded-xl border border-amber-300 bg-amber-50 p-4 space-y-2">
                  <label className="block text-xs font-bold text-amber-900">
                    Motivo da reabertura (fica registrado no histórico)
                    <input
                      type="text"
                      value={reopenReason}
                      onChange={(e) => setReopenReason(e.target.value)}
                      placeholder="Ex.: serviço do dia 14 faltando"
                      className="mt-1 w-full px-2.5 py-1.5 rounded border border-amber-300 bg-white text-xs"
                    />
                  </label>
                  <p className="text-[11px] text-amber-800">
                    A emissão {rev(closure.revision)} fica guardada no histórico. O mês volta a aceitar alterações e, ao fechar de novo, sai
                    como {rev(closure.revision + 1)}.
                  </p>
                  <div className="flex justify-end gap-2">
                    <button type="button" onClick={() => setShowReopen(false)} className="px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-xs font-semibold">
                      Cancelar
                    </button>
                    <button
                      type="button"
                      onClick={reopenMonth}
                      disabled={busy || !reopenReason.trim()}
                      className="px-3 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-600 text-slate-950 text-xs font-bold disabled:opacity-50"
                    >
                      Reabrir {monthName(month)}
                    </button>
                  </div>
                </div>
              )}

              {showRegister && !closure && (
                <div className="rounded-xl border border-slate-300 bg-slate-50 p-4 space-y-3">
                  <p className="text-xs text-slate-700">
                    Para meses entregues antes do fechamento existir. Grava o mês como está hoje, sem exigir o checklist, com os nomes que
                    assinaram a entrega. Depois disso, mudanças nos cadastros não alteram mais {monthName(month)}.
                  </p>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                    {SIG_FIELDS.map((f) => (
                      <label key={f.key} className="text-[11px] font-bold text-slate-600">
                        {f.label}
                        <input
                          type="text"
                          value={registerSig[f.key] || ''}
                          onChange={(e) => setRegisterSig({ ...registerSig, [f.key]: e.target.value })}
                          className="mt-1 w-full px-2.5 py-1.5 rounded border border-slate-300 bg-white text-xs"
                        />
                      </label>
                    ))}
                  </div>
                  <div className="flex justify-end gap-2">
                    <button type="button" onClick={() => setShowRegister(false)} className="px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-xs font-semibold">
                      Cancelar
                    </button>
                    <button
                      type="button"
                      onClick={registerDelivered}
                      disabled={busy || data.rdo_count === 0}
                      className="px-3 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold disabled:opacity-50"
                    >
                      Registrar {monthName(month)} como entregue
                    </button>
                  </div>
                </div>
              )}

              <div className="rounded-xl border border-slate-200">
                <div className="px-4 py-2.5 border-b border-slate-200 text-[10px] font-bold uppercase text-slate-500 flex items-center gap-1.5">
                  <History className="w-3.5 h-3.5" /> Meses emitidos desta obra
                </div>
                {history.length === 0 ? (
                  <p className="px-4 py-3 text-xs text-slate-500">Nenhum mês fechado ainda.</p>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-xs">
                      <thead>
                        <tr className="text-left text-[10px] uppercase text-slate-500">
                          <th className="px-4 py-2">Mês</th>
                          <th className="px-2 py-2">Situação</th>
                          <th className="px-2 py-2">Emitido em</th>
                          <th className="px-2 py-2">Por</th>
                          <th className="px-4 py-2" />
                        </tr>
                      </thead>
                      <tbody>
                        {history.map((h) => (
                          <tr key={h.id} className={`border-t border-slate-100 ${h.status === 'CLOSED' ? '' : 'text-slate-400'}`}>
                            <td className="px-4 py-2 font-semibold">
                              <button type="button" onClick={() => setMonth(h.month)} className="hover:underline">
                                {monthName(h.month)}
                              </button>
                            </td>
                            <td className="px-2 py-2">
                              {h.status === 'CLOSED' ? (
                                <span className="px-2 py-0.5 rounded-full bg-indigo-100 text-indigo-800 text-[10px] font-bold">
                                  Fechado · {rev(h.revision)}
                                  {h.retroactive ? ' · já entregue' : ''}
                                </span>
                              ) : (
                                <span className="text-[11px]">
                                  {rev(h.revision)} substituída · {h.reopen_reason}
                                </span>
                              )}
                            </td>
                            <td className="px-2 py-2 font-mono text-[11px]">{brDateTime(h.closed_at)}</td>
                            <td className="px-2 py-2">{h.closed_by}</td>
                            <td className="px-4 py-2 text-right whitespace-nowrap">
                              <button type="button" onClick={() => printRdo(h)} className="px-2 py-1 rounded border border-slate-300 font-semibold mr-1">
                                RDO
                              </button>
                              <button type="button" onClick={() => openPhotoReport(h)} className="px-2 py-1 rounded border border-slate-300 font-semibold mr-1">
                                Fotográfico
                              </button>
                              <button type="button" onClick={() => openEquipmentReport(h)} className="px-2 py-1 rounded border border-slate-300 font-semibold">
                                Equip. e Máquinas
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      </div>

      {photoReport && (
        <PhotoReportModal
          isOpen
          onClose={() => setPhotoReport(null)}
          photos={photoReport.snapshot.photos || []}
          projects={photoReport.snapshot.project ? [photoReport.snapshot.project] : projects}
          selectedProjectId={photoReport.snapshot.project?.id || projectId}
          yearFilter={String(photoReport.meta.month).slice(0, 4) || py}
          monthFilter={String(photoReport.meta.month).slice(5, 7) || pm}
          frozenSettings={photoReport.snapshot.settings || {}}
          frozenLabel={`Emissão ${monthName(photoReport.meta.month)} · ${rev(photoReport.meta.revision)}`}
        />
      )}
    </div>
  );
}
