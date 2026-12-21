import React, { useState } from 'react';
import { Printer, ArrowLeft, Lock, Unlock, Save, CheckCircle2, AlertTriangle, Sparkles } from 'lucide-react';
import { apiRequest } from '../api';
import { reportLaudosText } from '../lib/reportLaudos';

// RDO próprio do relatório fotográfico (opção escolhida pelo cesar em 2026-12-21):
// "Gerar RDO" cria uma folha salva por dia com foto escolhida no relatório, só com os serviços e laudos
// dessas fotos e numeração do relatório. Cada folha tem rascunho, finalização e reabertura próprias.
// Cabeçalho, efetivo e pluviometria vêm da folha diária do dia (copiados ao finalizar).

const brDate = (iso) => (iso ? String(iso).slice(0, 10).split('-').reverse().join('/') : '');
const WEATHER = [
  { key: '', label: 'Da folha do dia' },
  { key: 'BOM', label: 'BOM' },
  { key: 'INSTAVEL', label: 'INSTÁVEL' },
  { key: 'CHUVOSO', label: 'CHUVOSO' },
  { key: 'IMPRATICAVEL', label: 'IMPRATICÁVEL' }
];

function parseLines(raw) {
  if (Array.isArray(raw)) return raw.map((s) => String(s || '').trim()).filter(Boolean);
  try {
    const v = JSON.parse(raw || '[]');
    return Array.isArray(v) ? v.map((s) => String(s || '').trim()).filter(Boolean) : [];
  } catch {
    return [];
  }
}

function parseJsonArray(raw) {
  if (Array.isArray(raw)) return raw;
  try {
    const v = JSON.parse(raw || '[]');
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

export function sheetPrintRecord(sheet) {
  return {
    rdo: { ...sheet, emission_report: sheet.report_title, emission_report_total: sheet.report_total },
    date: sheet.rdo_date,
    lines: parseLines(sheet.services_developed)
  };
}

function StatusTag({ sheet }) {
  if (sheet.status === 'final') {
    return (
      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200">
        <Lock className="w-3 h-3" /> Finalizada
      </span>
    );
  }
  return <span className="inline-flex px-2 py-0.5 rounded-md text-[11px] font-bold bg-amber-50 text-amber-700 border border-amber-200">Rascunho</span>;
}

export function SheetEditor({ sheet, perms, onSaved, onPrint, onBack }) {
  const isFinal = sheet.status === 'final';
  const [linesText, setLinesText] = useState(parseLines(sheet.services_developed).join('\n'));
  const [weather, setWeather] = useState(sheet.weather_own ? sheet.weather_condition : '');
  const [contractor, setContractor] = useState(sheet.contractor_notes || '');
  const [supervisor, setSupervisor] = useState(sheet.supervisor_notes || '');
  const [fiscal, setFiscal] = useState(sheet.fiscal_notes || '');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const send = async (body) => {
    setBusy(true);
    setError('');
    try {
      const res = await apiRequest(`/api/rdo/report-sheets/${sheet.id}`, { method: 'PUT', body: JSON.stringify(body) });
      onSaved(res);
    } catch (err) {
      setError(err.message || 'Erro ao salvar a folha.');
    } finally {
      setBusy(false);
    }
  };

  const save = (status) =>
    send({
      services_developed: linesText.split('\n').map((s) => s.trim()).filter(Boolean),
      photo_services_base: parseJsonArray(sheet.photo_services_base),
      weather_condition: weather,
      contractor_notes: contractor,
      supervisor_notes: supervisor,
      fiscal_notes: fiscal,
      status
    });

  const field = 'w-full px-3 py-2 rounded-lg border border-slate-300 text-sm disabled:bg-slate-50 disabled:text-slate-700';
  const editable = !isFinal && perms.canEdit;

  return (
    <div className="space-y-3">
      {onBack && (
        <button type="button" onClick={onBack} className="inline-flex items-center gap-1 text-xs font-bold text-indigo-700 hover:underline">
          <ArrowLeft className="w-3.5 h-3.5" /> Voltar às folhas
        </button>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <div className="text-sm font-bold text-slate-900">
          Folha {sheet.folio_number} de {sheet.report_total} · {brDate(sheet.rdo_date)}
        </div>
        <StatusTag sheet={sheet} />
        {sheet.daily_rdo_id ? (
          <span className="text-[11px] text-slate-500">Base: folha diária nº {sheet.daily_folio_number}</span>
        ) : (
          <span className="text-[11px] text-slate-500">Base: prévia do dia (sem folha diária)</span>
        )}
      </div>
      {(sheet.pending_updates || []).length > 0 && (
        <div className="p-2.5 rounded-lg bg-amber-50 border border-amber-200 text-amber-800 text-xs">
          <div className="font-bold flex items-center gap-1">
            <AlertTriangle className="w-3.5 h-3.5" /> As fotos mudaram depois da finalização
          </div>
          <ul className="list-disc ml-4">
            {sheet.pending_updates.map((u, i) => (
              <li key={i}>{u.text}</li>
            ))}
          </ul>
          <div>Reabra a folha para aplicar.</div>
        </div>
      )}
      {error && <div className="p-2.5 rounded-lg bg-rose-50 border border-rose-200 text-rose-700 text-xs font-semibold">{error}</div>}

      <div>
        <label className="block text-xs font-semibold text-slate-700 mb-1">Serviços desenvolvidos no dia (um por linha)</label>
        <textarea rows={6} disabled={!editable} value={linesText} onChange={(e) => setLinesText(e.target.value.toUpperCase())} className={field} />
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div>
          <label className="block text-xs font-semibold text-slate-700 mb-1">Tempo (clima)</label>
          <select disabled={!editable} value={weather} onChange={(e) => setWeather(e.target.value)} className={field}>
            {WEATHER.map((w) => (
              <option key={w.key} value={w.key}>
                {w.key ? w.label : `${w.label} (${sheet.weather_own ? '—' : sheet.weather_condition || 'BOM'})`}
              </option>
            ))}
          </select>
        </div>
      </div>
      <div>
        <label className="block text-xs font-semibold text-slate-700 mb-1">Observações da contratada</label>
        <textarea rows={2} disabled={!editable} value={contractor} onChange={(e) => setContractor(e.target.value)} className={field} />
        {sheet.report_laudos_text && (
          <p className="mt-1 text-[11px] text-indigo-700">
            Sai impresso logo após: {reportLaudosText(sheet.report_laudos)} <span className="text-slate-500">(o laudo se edita na foto)</span>
          </p>
        )}
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div>
          <label className="block text-xs font-semibold text-slate-700 mb-1">Observações da supervisora</label>
          <textarea rows={2} disabled={!editable} value={supervisor} onChange={(e) => setSupervisor(e.target.value)} className={field} />
        </div>
        <div>
          <label className="block text-xs font-semibold text-slate-700 mb-1">Observações do fiscal</label>
          <textarea rows={2} disabled={!editable} value={fiscal} onChange={(e) => setFiscal(e.target.value)} className={field} />
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2 pt-1">
        {editable && (
          <button type="button" disabled={busy} onClick={() => save('draft')} className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-300 text-xs font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-50">
            <Save className="w-4 h-4" /> Salvar rascunho
          </button>
        )}
        {editable && perms.canFinalize && (
          <button type="button" disabled={busy} onClick={() => save('final')} className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-bold disabled:opacity-50">
            <CheckCircle2 className="w-4 h-4" /> Finalizar folha
          </button>
        )}
        {isFinal && perms.canReopen && (
          <>
            <input
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="Motivo da reabertura"
              className="px-3 py-2 rounded-lg border border-slate-300 text-xs min-w-[200px]"
            />
            <button
              type="button"
              disabled={busy || !reason.trim()}
              onClick={() => send({ status: 'draft', reopened_reason: reason.trim() })}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-amber-300 text-amber-800 text-xs font-bold hover:bg-amber-50 disabled:opacity-50"
            >
              <Unlock className="w-4 h-4" /> Reabrir
            </button>
          </>
        )}
        <button type="button" onClick={() => onPrint([sheetPrintRecord(sheet)])} className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-slate-900 hover:bg-slate-800 text-amber-400 text-xs font-bold">
          <Printer className="w-4 h-4" /> Imprimir folha
        </button>
      </div>
    </div>
  );
}

// Módulo 2 com um relatório escolhido no campo "Relatório fotográfico": a folha do relatório no dia aberto.
export function ReportSheetDayPanel({ payload, date, perms = {}, onPayload, onPrint, onGenerate, generating }) {
  if (!payload) return <div className="bg-white p-4 rounded-xl border border-slate-200 text-xs text-slate-500">Carregando folhas do relatório...</div>;
  const sheet = payload.sheets.find((s) => s.rdo_date === date);
  const missing = payload.days_without_sheet || [];
  return (
    <div className="bg-white p-3.5 sm:p-4 rounded-xl border border-indigo-200 shadow-xs space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="text-xs text-slate-700">
          <span className="font-bold text-indigo-700">RDO do relatório "{payload.report.title}"</span> · {payload.total} folha(s), {payload.finalized} finalizada(s)
        </div>
        <div className="flex flex-wrap gap-2">
          {missing.length > 0 && perms.canCreate && (
            <button
              type="button"
              disabled={generating}
              onClick={onGenerate}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold disabled:opacity-50"
            >
              <Sparkles className="w-4 h-4" />
              {payload.total ? `Gerar folhas que faltam (${missing.length})` : `Gerar RDO do relatório (${missing.length} folha(s))`}
            </button>
          )}
          {payload.total > 0 && (
            <button
              type="button"
              onClick={() => onPrint(payload.sheets.map(sheetPrintRecord))}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-slate-900 hover:bg-slate-800 text-amber-400 text-xs font-bold"
            >
              <Printer className="w-4 h-4" /> Imprimir todas
            </button>
          )}
        </div>
      </div>
      {sheet ? (
        <SheetEditor key={`${sheet.id}-${sheet.status}-${sheet.services_developed}`} sheet={sheet} perms={perms} onPrint={onPrint} onSaved={onPayload} />
      ) : (
        <div className="p-3 rounded-lg border border-dashed border-slate-300 text-xs text-slate-600">
          {missing.includes(date)
            ? `O relatório tem foto em ${brDate(date)}, mas a folha ainda não foi gerada.`
            : `O relatório não tem foto escolhida (marcada como Serviço executado) em ${brDate(date)}. Escolha no calendário um dia com folha.`}
        </div>
      )}
    </div>
  );
}
