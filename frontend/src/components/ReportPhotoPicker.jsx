import React, { useMemo, useState } from 'react';
import { AlertTriangle, Check, Star, X } from 'lucide-react';
import { apiRequest } from '../api';
import { isInReport, isEvidence } from '../lib/photoUsage';

const MONTHS = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
const WEEKDAYS = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'];

export const monthKey = (iso) => String(iso || '').slice(0, 7);
export const monthTitle = (key) => {
  const [y, m] = String(key || '').split('-');
  return m ? `${MONTHS[Number(m) - 1]} de ${y}` : '';
};
const dayLabel = (iso) => {
  const d = new Date(`${iso}T12:00:00Z`);
  if (Number.isNaN(d.getTime())) return iso;
  return `${WEEKDAYS[d.getUTCDay()]}, ${iso.slice(8, 10)}/${iso.slice(5, 7)}`;
};

// "1 por dia": em cada dia fica uma foto marcada. Mantém a primeira que já estava marcada;
// se nenhuma estava, marca a primeira foto que não é evidência de ocorrência (ou a primeira do dia).
export function onePerDay(days, selected) {
  const next = { ...selected };
  days.forEach(({ items }) => {
    const keep = items.find((p) => next[p.id]) || items.find((p) => !isEvidence(p)) || items[0];
    items.forEach((p) => {
      next[p.id] = keep && p.id === keep.id;
    });
  });
  return next;
}

// Escolher as fotos do relatório fotográfico do mês, dia por dia (★ = entra no relatório).
export default function ReportPhotoPicker({ photos, initialMonth, onClose, onSaved }) {
  const months = useMemo(() => {
    const set = new Set((photos || []).map((p) => monthKey(p.taken_at)).filter((k) => /^\d{4}-\d{2}$/.test(k)));
    return [...set].sort((a, b) => b.localeCompare(a));
  }, [photos]);
  const [month, setMonth] = useState(months.includes(initialMonth) ? initialMonth : months[0] || '');
  const [selected, setSelected] = useState(() => Object.fromEntries((photos || []).map((p) => [p.id, isInReport(p)])));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const days = useMemo(() => {
    const map = new Map();
    (photos || [])
      .filter((p) => monthKey(p.taken_at) === month)
      .sort((a, b) => String(a.taken_at).localeCompare(String(b.taken_at)) || a.id - b.id)
      .forEach((p) => {
        const d = String(p.taken_at).slice(0, 10);
        if (!map.has(d)) map.set(d, []);
        map.get(d).push(p);
      });
    return [...map.entries()].map(([date, items]) => ({ date, items }));
  }, [photos, month]);

  const monthPhotos = useMemo(() => days.flatMap((d) => d.items), [days]);
  const chosen = monthPhotos.filter((p) => selected[p.id]).length;
  const changed = (photos || []).filter((p) => !!selected[p.id] !== isInReport(p));

  const setAll = (value) =>
    setSelected((prev) => {
      const next = { ...prev };
      monthPhotos.forEach((p) => {
        next[p.id] = value;
      });
      return next;
    });

  const save = async (andReport) => {
    setError('');
    setSaving(true);
    try {
      const on = changed.filter((p) => selected[p.id]).map((p) => p.id);
      const off = changed.filter((p) => !selected[p.id]).map((p) => p.id);
      if (on.length) await apiRequest('/api/photos/report-flags', { method: 'POST', body: JSON.stringify({ photo_ids: on, in_report: true }) });
      if (off.length) await apiRequest('/api/photos/report-flags', { method: 'POST', body: JSON.stringify({ photo_ids: off, in_report: false }) });
      onSaved?.({ on, off, month, openReport: andReport });
    } catch (err) {
      setError(err.message);
      setSaving(false);
    }
  };

  const btn = 'px-3 py-1.5 rounded-lg border border-slate-300 text-xs font-bold text-slate-700 hover:bg-slate-50';

  return (
    <div className="fixed inset-0 z-[55] bg-slate-950/70 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4" onClick={onClose}>
      <div
        className="bg-white rounded-2xl max-w-4xl w-full max-h-[94vh] flex flex-col shadow-2xl border border-slate-200"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-label="Escolher fotos do relatório"
      >
        <div className="p-4 sm:p-5 border-b border-slate-200 space-y-3">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h3 className="text-base font-bold text-slate-900 inline-flex items-center gap-2">
                <Star className="w-5 h-5 text-indigo-600 fill-current" />
                Fotos do relatório do mês
              </h3>
              <p className="text-xs text-slate-500">
                Toque nas fotos que entram no relatório fotográfico. Fotos com a marca vermelha são evidências de ocorrência.
              </p>
            </div>
            <button type="button" onClick={onClose} className="text-slate-400 hover:text-slate-600" aria-label="Fechar">
              <X className="w-5 h-5" />
            </button>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <label htmlFor="rpp-month" className="sr-only">Mês</label>
            <select
              id="rpp-month"
              value={month}
              onChange={(e) => setMonth(e.target.value)}
              className="px-3 py-1.5 rounded-lg border border-slate-300 text-sm bg-white"
            >
              {months.map((k) => (
                <option key={k} value={k}>
                  {monthTitle(k)}
                </option>
              ))}
            </select>
            <span className="flex-1" />
            <button type="button" className={btn} onClick={() => setSelected((prev) => onePerDay(days, prev))} title="Deixa uma foto marcada em cada dia">
              1 por dia
            </button>
            <button type="button" className={btn} onClick={() => setAll(true)}>
              Todas
            </button>
            <button type="button" className={btn} onClick={() => setAll(false)}>
              Nenhuma
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-4 sm:p-5 space-y-4">
          {days.length === 0 && <p className="text-sm text-slate-500 text-center py-10">Nenhuma foto neste mês.</p>}
          {days.map(({ date, items }) => {
            const n = items.filter((p) => selected[p.id]).length;
            return (
              <div key={date} className="grid grid-cols-1 sm:grid-cols-[110px_1fr] gap-2 sm:gap-3 border-t border-slate-100 pt-3 first:border-t-0 first:pt-0">
                <div className="text-xs">
                  <div className="font-bold text-slate-900 text-sm">{dayLabel(date)}</div>
                  <div className={n ? 'text-indigo-700 font-semibold' : 'text-slate-400'}>
                    {n} de {items.length} no relatório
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
                        title={`${p.title}${ev ? ' (evidência de ocorrência)' : ''}`}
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
                          <span className="absolute bottom-1 right-1 inline-flex items-center gap-0.5 px-1 rounded bg-rose-600 text-white text-[9px] font-bold">
                            <AlertTriangle className="w-2.5 h-2.5" />
                            Oc.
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
            <b>{chosen} de {monthPhotos.length} fotos</b> no relatório de {monthTitle(month)}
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
