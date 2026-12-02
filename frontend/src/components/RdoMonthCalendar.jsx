import React, { useEffect, useMemo, useState } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { groupRdosByMonth, WEEKDAYS_PT } from '../lib/rdoMonthGroups';
import { isFinalRdo } from '../lib/rdoCounts';

const FILTERS = [
  { key: 'all', label: 'Todas' },
  { key: 'draft', label: 'Rascunhos' },
  { key: 'final', label: 'Finalizadas' }
];

const brDate = (iso) => (iso ? iso.split('-').reverse().join('/') : '');

function matchesFilter(rec, filter) {
  if (!rec) return false;
  if (filter === 'draft') return !isFinalRdo(rec);
  if (filter === 'final') return isFinalRdo(rec);
  return true;
}

function DayCell({ cell, active, filter, onSelect }) {
  if (!cell) return <div aria-hidden="true" />;
  const { rec, day, date, inRange } = cell;

  if (!rec) {
    if (!inRange) {
      return (
        <div className="h-11 sm:h-12 rounded-md flex items-start justify-start p-1 text-[11px] text-slate-300" aria-hidden="true">
          {day}
        </div>
      );
    }
    return (
      <button
        type="button"
        onClick={() => onSelect(date)}
        title={`${brDate(date)} — sem folha`}
        aria-label={`${brDate(date)}, sem folha`}
        className={`h-11 sm:h-12 rounded-md border border-dashed p-1 text-left text-[11px] font-semibold transition ${
          active
            ? 'border-slate-400 bg-white text-slate-800 ring-2 ring-slate-800 ring-offset-1'
            : 'border-slate-200 text-slate-400 hover:bg-slate-50 hover:text-slate-600'
        } ${filter !== 'all' ? 'opacity-40' : ''}`}
      >
        {day}
      </button>
    );
  }

  const isFinal = isFinalRdo(rec);
  const dim = !matchesFilter(rec, filter);
  const status = isFinal ? 'Finalizado' : 'Rascunho';
  return (
    <button
      type="button"
      onClick={() => onSelect(date)}
      title={`${brDate(date)} • RDO nº ${rec.folio_number} • ${status}`}
      aria-label={`${brDate(date)}, RDO nº ${rec.folio_number}, ${status}`}
      aria-pressed={active}
      data-status={isFinal ? 'final' : 'draft'}
      className={`h-11 sm:h-12 rounded-md border p-1 text-left flex flex-col justify-between transition ${
        isFinal
          ? 'bg-emerald-50 hover:bg-emerald-100 border-emerald-300 text-emerald-900'
          : 'bg-amber-50 hover:bg-amber-100 border-amber-300 text-amber-900'
      } ${active ? 'ring-2 ring-slate-800 ring-offset-1 font-black' : ''} ${dim && !active ? 'opacity-30' : ''}`}
    >
      <span className="flex items-center justify-between gap-0.5 leading-none">
        <span className="text-xs sm:text-[13px] font-black">{day}</span>
        <span
          className={`w-1.5 h-1.5 rounded-full shrink-0 ${isFinal ? 'bg-emerald-500' : 'bg-amber-500'}`}
          aria-hidden="true"
        />
      </span>
      <span className="text-[9px] sm:text-[10px] font-semibold opacity-75 leading-none truncate">
        nº {rec.folio_number}
      </span>
    </button>
  );
}

function MonthSection({ group, open, onToggle, currentDate, filter, onSelect }) {
  const pct = group.total ? Math.round((group.finalCount / group.total) * 100) : 0;
  return (
    <section className="border border-slate-200 rounded-lg overflow-hidden" data-testid={`rdo-month-${group.month}`}>
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        className="w-full flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 bg-slate-50 hover:bg-slate-100 text-left transition"
      >
        <span className="flex items-center gap-1.5 text-sm font-black text-slate-800">
          {open ? <ChevronDown className="w-4 h-4" aria-hidden="true" /> : <ChevronRight className="w-4 h-4" aria-hidden="true" />}
          {group.title}
        </span>
        <span className="flex flex-wrap items-center gap-1.5 text-[11px] font-bold">
          <span className="text-slate-600">{group.total} {group.total === 1 ? 'folha' : 'folhas'}</span>
          <span className="px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-800">
            {group.finalCount} {group.finalCount === 1 ? 'finalizada' : 'finalizadas'}
          </span>
          {group.draftCount > 0 && (
            <span className="px-1.5 py-0.5 rounded bg-amber-100 text-amber-800">
              {group.draftCount} em rascunho
            </span>
          )}
        </span>
        <span className="ml-auto flex items-center gap-1.5 text-[10px] font-bold text-slate-500 min-w-[96px]">
          <span className="flex-1 h-1.5 rounded-full bg-slate-200 overflow-hidden" aria-hidden="true">
            <span className="block h-full bg-emerald-500" style={{ width: `${pct}%` }} />
          </span>
          {pct}%
        </span>
      </button>
      {open && (
        <div className="p-2">
          <div className="grid grid-cols-7 gap-1 mb-1">
            {WEEKDAYS_PT.map((w) => (
              <div key={w} className="text-[10px] font-bold text-slate-400 uppercase text-center">
                {w}
              </div>
            ))}
          </div>
          <div className="grid grid-cols-7 gap-1">
            {group.weeks.flat().map((cell, i) => (
              <DayCell
                key={cell ? cell.date : `empty-${i}`}
                cell={cell}
                active={cell?.date === currentDate}
                filter={filter}
                onSelect={onSelect}
              />
            ))}
          </div>
        </div>
      )}
    </section>
  );
}

/**
 * Folhas de RDO do intervalo agrupadas por mês, em calendário (segunda a domingo).
 * Abre por padrão o mês do dia selecionado (ou o mais recente).
 */
export default function RdoMonthCalendar({ rdos, fromDate, toDate, currentDate, onSelectDate }) {
  const groups = useMemo(() => groupRdosByMonth(rdos, { fromDate, toDate }), [rdos, fromDate, toDate]);
  const [filter, setFilter] = useState('all');
  const [openMonths, setOpenMonths] = useState(() => new Set());
  const currentMonth = String(currentDate || '').slice(0, 7);

  // Sempre deixa aberto o mês do dia selecionado (quando ele está no intervalo);
  // se não houver, o mês mais recente.
  useEffect(() => {
    if (groups.length === 0) return;
    const target = groups.some((g) => g.month === currentMonth) ? currentMonth : groups[0].month;
    setOpenMonths((prev) => (prev.has(target) ? prev : new Set(prev).add(target)));
  }, [groups, currentMonth]);

  const counts = useMemo(() => {
    let draft = 0;
    let final = 0;
    for (const g of groups) {
      draft += g.draftCount;
      final += g.finalCount;
    }
    return { all: draft + final, draft, final };
  }, [groups]);

  const toggle = (month) =>
    setOpenMonths((prev) => {
      const next = new Set(prev);
      if (next.has(month)) next.delete(month);
      else next.add(month);
      return next;
    });

  const allOpen = groups.length > 0 && groups.every((g) => openMonths.has(g.month));

  return (
    <div className="space-y-2" data-testid="rdo-month-calendar">
      <div className="flex flex-wrap items-center gap-2">
        <div className="inline-flex rounded-lg border border-slate-200 bg-slate-50 p-0.5" role="group" aria-label="Filtrar folhas">
          {FILTERS.map((f) => (
            <button
              key={f.key}
              type="button"
              onClick={() => setFilter(f.key)}
              aria-pressed={filter === f.key}
              className={`px-2.5 py-1 rounded-md text-[11px] font-bold transition ${
                filter === f.key ? 'bg-white shadow-2xs text-slate-900' : 'text-slate-500 hover:text-slate-800'
              }`}
            >
              {f.label} ({counts[f.key]})
            </button>
          ))}
        </div>
        <span className="flex items-center gap-2 text-[10px] text-slate-500">
          <span className="flex items-center gap-1"><span className="w-2 h-2 rounded-sm bg-emerald-400" />Finalizada</span>
          <span className="flex items-center gap-1"><span className="w-2 h-2 rounded-sm bg-amber-400" />Rascunho</span>
          <span className="flex items-center gap-1"><span className="w-2 h-2 rounded-sm border border-dashed border-slate-400" />Sem folha</span>
          <span className="flex items-center gap-1"><span className="w-2 h-2 rounded-sm ring-2 ring-slate-800" />Aberta</span>
        </span>
        {groups.length > 1 && (
          <button
            type="button"
            onClick={() => setOpenMonths(allOpen ? new Set() : new Set(groups.map((g) => g.month)))}
            className="ml-auto text-[11px] font-bold text-slate-500 hover:text-slate-800 underline-offset-2 hover:underline"
          >
            {allOpen ? 'Recolher meses' : 'Abrir todos os meses'}
          </button>
        )}
      </div>
      <div className="space-y-2 max-h-[28rem] overflow-y-auto pr-0.5">
        {groups.map((g) => (
          <MonthSection
            key={g.month}
            group={g}
            open={openMonths.has(g.month)}
            onToggle={() => toggle(g.month)}
            currentDate={currentDate}
            filter={filter}
            onSelect={onSelectDate}
          />
        ))}
      </div>
    </div>
  );
}
