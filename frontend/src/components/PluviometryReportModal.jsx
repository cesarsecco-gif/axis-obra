import React, { useMemo, useState } from 'react';
import { FileSpreadsheet, Printer, X } from 'lucide-react';
import { formatDateBR } from '../api';
import { MONTH_NAMES, PERIODS, REPORT_TYPES, recordsInRange, reportRange } from '../lib/pluviometryReport';

const field = 'w-full mt-1 px-3 py-2 rounded-lg border border-slate-300 text-sm bg-white outline-none focus:ring-2 focus:ring-amber-500';
const label = 'block text-[11px] font-bold uppercase tracking-wider text-slate-500';

// Mês mais recente com boletim (ou o mês atual) para começar o formulário.
function latestMonth(records, today) {
  const last = records.reduce((acc, r) => (String(r.record_date) > acc ? String(r.record_date) : acc), '');
  if (last) return { year: last.slice(0, 4), month: last.slice(5, 7) };
  return { year: String(today.getFullYear()), month: String(today.getMonth() + 1).padStart(2, '0') };
}

export default function PluviometryReportModal({ records, screen, years, onClose, onGenerate, today = new Date() }) {
  const hasScreenFilter = screen.year !== 'ALL' || screen.month !== 'ALL' || screen.from || screen.to;
  const start = latestMonth(records, today);
  const [cfg, setCfg] = useState({
    type: 'COMPLETO',
    period: hasScreenFilter ? 'SCREEN' : 'MONTH',
    year: start.year,
    month: start.month,
    from: screen.from || '',
    to: screen.to || ''
  });
  const set = (patch) => setCfg((prev) => ({ ...prev, ...patch }));

  const range = useMemo(() => reportRange(cfg, today, screen), [cfg, screen, today]);
  const rows = useMemo(() => recordsInRange(records, range), [records, range]);
  const totalMm = rows.reduce((acc, r) => acc + (Number(r.rainfall_mm) || 0), 0);
  const type = REPORT_TYPES.find((t) => t.value === cfg.type);
  const invalid = cfg.period === 'CUSTOM' && !cfg.from && !cfg.to;
  const yearOptions = years.includes(cfg.year) ? years : [...years, cfg.year].sort((a, b) => b.localeCompare(a));

  const generate = (format) => onGenerate({ ...cfg, range, rows }, format);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4" role="dialog" aria-modal="true" aria-labelledby="pluv-report-title">
      <div className="w-full max-w-xl max-h-[92vh] overflow-y-auto bg-white rounded-2xl shadow-xl">
        <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200">
          <h3 id="pluv-report-title" className="text-base font-bold text-slate-900">Gerar relatório de pluviometria</h3>
          <button type="button" onClick={onClose} className="p-1 rounded-lg text-slate-500 hover:bg-slate-100" aria-label="Fechar">
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-5 space-y-5">
          <fieldset>
            <legend className={label}>Tipo de relatório</legend>
            <div className="mt-2 grid grid-cols-1 sm:grid-cols-2 gap-2">
              {REPORT_TYPES.map((t) => (
                <label
                  key={t.value}
                  className={`flex gap-2 p-3 rounded-lg border cursor-pointer text-sm ${cfg.type === t.value ? 'border-amber-500 bg-amber-50' : 'border-slate-200 hover:bg-slate-50'}`}
                >
                  <input type="radio" name="pluv-type" value={t.value} checked={cfg.type === t.value} onChange={() => set({ type: t.value })} className="mt-0.5" />
                  <span>
                    <span className="block font-semibold text-slate-900">{t.label}</span>
                    <span className="block text-xs text-slate-500">{t.hint}</span>
                  </span>
                </label>
              ))}
            </div>
          </fieldset>

          <div className="space-y-3">
            <label className={label}>
              Período
              <select value={cfg.period} onChange={(e) => set({ period: e.target.value })} className={field} aria-label="Período">
                {PERIODS.filter((p) => p.value !== 'SCREEN' || hasScreenFilter).map((p) => (
                  <option key={p.value} value={p.value}>{p.label}</option>
                ))}
              </select>
            </label>

            {(cfg.period === 'MONTH' || cfg.period === 'YEAR') && (
              <div className="grid grid-cols-2 gap-3">
                {cfg.period === 'MONTH' && (
                  <label className={label}>
                    Mês
                    <select value={cfg.month} onChange={(e) => set({ month: e.target.value })} className={field} aria-label="Mês">
                      {MONTH_NAMES.map((name, i) => {
                        const code = String(i + 1).padStart(2, '0');
                        return <option key={code} value={code}>{name}</option>;
                      })}
                    </select>
                  </label>
                )}
                <label className={label}>
                  Ano
                  <select value={cfg.year} onChange={(e) => set({ year: e.target.value })} className={field} aria-label="Ano">
                    {yearOptions.map((y) => <option key={y} value={y}>{y}</option>)}
                  </select>
                </label>
              </div>
            )}

            {cfg.period === 'CUSTOM' && (
              <div className="grid grid-cols-2 gap-3">
                <label className={label}>
                  De
                  <input type="date" value={cfg.from} onChange={(e) => set({ from: e.target.value })} className={field} aria-label="Data inicial" />
                </label>
                <label className={label}>
                  Até
                  <input type="date" value={cfg.to} onChange={(e) => set({ to: e.target.value })} className={field} aria-label="Data final" />
                </label>
              </div>
            )}
          </div>

          <div role="status" className={`p-3 rounded-lg text-sm ${rows.length ? 'bg-sky-50 text-sky-900 border border-sky-200' : 'bg-amber-50 text-amber-900 border border-amber-200'}`}>
            {invalid ? (
              'Informe a data inicial, a final ou as duas.'
            ) : rows.length ? (
              <>
                <strong>{type.label}</strong> de <strong>{range.label.toLowerCase()}</strong>: {rows.length} {rows.length === 1 ? 'boletim' : 'boletins'},{' '}
                {totalMm.toFixed(1).replace('.', ',')} mm, de {formatDateBR(rows[0].record_date)} a {formatDateBR(rows[rows.length - 1].record_date)}.
              </>
            ) : (
              <>Nenhum boletim em {range.label.toLowerCase()}. Escolha outro período.</>
            )}
          </div>
        </div>

        <div className="flex flex-wrap justify-end gap-2 px-5 py-4 border-t border-slate-200 bg-slate-50 rounded-b-2xl">
          <button type="button" onClick={onClose} className="px-4 py-2 rounded-lg border border-slate-300 text-sm font-semibold text-slate-700 hover:bg-white">
            Cancelar
          </button>
          <button
            type="button"
            disabled={invalid || !rows.length}
            onClick={() => generate('xls')}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-semibold disabled:opacity-40"
          >
            <FileSpreadsheet className="w-4 h-4" />
            Excel (.xls)
          </button>
          <button
            type="button"
            disabled={invalid || !rows.length}
            onClick={() => generate('pdf')}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-slate-900 hover:bg-slate-800 text-amber-400 text-sm font-semibold disabled:opacity-40"
          >
            <Printer className="w-4 h-4" />
            PDF
          </button>
        </div>
      </div>
    </div>
  );
}
