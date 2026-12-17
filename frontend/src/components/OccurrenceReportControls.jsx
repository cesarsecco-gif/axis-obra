import React from 'react';
import { dateFields, dimensions, period } from '../lib/occurrenceReport';
import { formatDateBR } from '../api';

const input = 'block w-full mt-1 rounded-lg border border-slate-300 bg-white px-2 py-2 font-normal';
const button = 'rounded-lg border border-slate-300 px-3 py-1.5 hover:bg-slate-100';

export default function OccurrenceReportControls({ filters, setFilters, setPeriod, reset, rows, matches, selected, setSelected, count, invalid }) {
  const update = (field, value) => setFilters(prev => ({ ...prev, [field]: value }));
  const select = (field, title, options) => (
    <label key={field}>{title}
      <select className={input} value={filters[field]} onChange={e => update(field, e.target.value)}>
        {Object.entries(options).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </select>
    </label>
  );
  const toggle = id => {
    const next = new Set(selected ?? matches.map(row => row.id));
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setSelected(next);
  };
  return <section className="space-y-3 text-xs font-semibold text-slate-700">
    <div className="flex flex-wrap items-end gap-2">
      {select('date', 'Usar data de', dateFields)}
      {[[7,'Últimos 7 dias'],[30,'Últimos 30 dias'],['month','Este mês até hoje'],['previous','Mês anterior']].map(([key,title]) =>
        <button key={key} className={button} onClick={() => setPeriod(period(key))}>{title}</button>)}
      <button className={button} onClick={() => setPeriod(['',''])}>Todo o período</button>
      <button className="ml-auto py-2 text-indigo-700" onClick={reset}>Limpar filtros e seleção</button>
    </div>
    {invalid && <p role="alert" className="text-rose-700">A data inicial deve ser anterior ou igual à final.</p>}
    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
      <label className="sm:col-span-2">Buscar ocorrência
        <input className={input} placeholder="Número, título, descrição ou providência" value={filters.query} onChange={e => update('query', e.target.value)} />
      </label>
      {['project_code','responsible','location_area'].map(field => select(field, dimensions[field], {
        '': 'Todos', ...Object.fromEntries([...new Set(rows.map(row => row[field]).filter(Boolean))].sort().map(value => [value,value]))
      }))}
      {select('deadline','Prazo',{'':'Todos',late:'Abertas vencidas',none:'Sem prazo'})}
      {select('photos','Evidências',{'':'Todas',yes:'Com fotos',no:'Sem fotos'})}
      {select('group','Estatísticas por',dimensions)}
    </div>
    <details className="rounded-lg border border-indigo-200 bg-indigo-50 p-3">
      <summary className="cursor-pointer text-indigo-900">Selecionar ocorrências · {count} de {matches.length} no relatório</summary>
      <p className="my-2 font-normal">Só entram itens marcados que atendem aos filtros. {selected === null ? 'Todos os resultados são incluídos automaticamente.' : 'Seleção manual ativa.'}</p>
      <div className="flex flex-wrap gap-2 mb-2">
        <button className={button} onClick={() => setSelected(null)}>Todos os resultados</button>
        <button className={button} onClick={() => setSelected(new Set())}>Desmarcar tudo</button>
        <button className={button} onClick={() => setSelected(new Set([...(selected ?? []), ...matches.map(row => row.id)]))}>Adicionar filtrados</button>
      </div>
      <div className="max-h-56 overflow-auto bg-white divide-y">
        {matches.map(row => <label key={row.id} className="flex gap-2 p-2 cursor-pointer">
          <input type="checkbox" checked={selected === null || selected.has(row.id)} onChange={() => toggle(row.id)} />
          #{row.id} · {formatDateBR(row.occurrence_date)} · {row.project_code} · {row.title}
        </label>)}
      </div>
    </details>
    <label className="flex gap-2"><input type="checkbox" checked={filters.summaryOnly} onChange={e => update('summaryOnly', e.target.checked)} />Somente estatísticas, sem fichas nem fotos</label>
  </section>;
}
