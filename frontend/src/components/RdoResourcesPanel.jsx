import React, { useState } from 'react';
import { Users, Truck, ArrowRightLeft, Lock, AlertTriangle } from 'lucide-react';
import { brDate, resourcesStatusText } from '../lib/resourceReports';

// Relação detalhada dos recursos da obra na data do RDO: funcionários (nome, função, empresa),
// equipamentos (código, descrição, situação no dia), totais e movimentações efetivas do dia.
// Na impressão sai como anexo da folha (a folha oficial não muda).
export default function RdoResourcesPanel({ resources, dayStatus }) {
  const [open, setOpen] = useState(true);
  if (!resources) return null;
  const t = resources.totals || {};
  const employees = resources.employees || [];
  const equipments = resources.equipments || [];
  const movements = resources.movements || [];
  const empty = employees.length === 0 && equipments.length === 0;
  const chip = 'inline-flex items-center px-1.5 py-0.5 rounded bg-slate-100 text-slate-700 text-[10px] font-semibold';
  const th = 'px-2 py-1.5 text-left text-[10px] uppercase text-slate-500 font-bold';
  const td = 'px-2 py-1.5 align-top';

  return (
    <section className="bg-white p-3 sm:p-4 rounded-2xl border border-slate-200 shadow-xs print:hidden" aria-label="Relação de recursos do dia">
      <button type="button" onClick={() => setOpen(!open)} className="w-full flex items-center justify-between gap-2 text-left" aria-expanded={open}>
        <span className="text-xs font-bold text-slate-800 flex flex-wrap items-center gap-2">
          <Users className="w-4 h-4 text-emerald-600" /> Relação de recursos do dia
          <span className="text-[10px] font-semibold text-slate-500">
            {t.employees || 0} funcionário(s) · {t.equipments || 0} equipamento(s)
            {movements.length ? ` · ${movements.length} movimentação(ões)` : ''}
          </span>
          {resources.frozen && (
            <span className="px-1.5 py-0.5 rounded-full bg-indigo-100 text-indigo-800 text-[10px] font-bold inline-flex items-center gap-1">
              <Lock className="w-3 h-3" /> congelada
            </span>
          )}
        </span>
        <span className="text-[11px] font-semibold text-slate-500">{open ? 'Ocultar' : 'Mostrar'}</span>
      </button>

      {open && (
        <div className="mt-3 space-y-3 text-xs">
          <p className={`text-[11px] ${resources.snapshot_missing ? 'text-amber-800' : 'text-slate-500'}`}>
            {resourcesStatusText(resources)} Sai na impressão como anexo da folha.
          </p>
          {dayStatus === 'PARALISADO' && (
            <p className="text-[11px] text-amber-700">Dia paralisado: a folha registra 0 em atividade; a lista mostra quem estava alocado na obra.</p>
          )}
          {resources.history_incomplete_count > 0 && (
            <p className="text-[11px] text-amber-800 flex gap-1.5">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
              {resources.history_incomplete_count} cadastro(s) sem data de entrada registrada (histórico incompleto, marcados com *). Registre a
              entrada em Funcionários/Equipamentos › Movimentações.
            </p>
          )}

          {empty ? (
            <p className="p-3 rounded-lg bg-slate-50 border border-slate-200 text-slate-600">
              Nenhum funcionário ou equipamento alocado nesta obra em {brDate(resources.date)}.
            </p>
          ) : (
            <div className="grid grid-cols-1 xl:grid-cols-2 gap-3">
              <div className="rounded-lg border border-slate-200 overflow-x-auto">
                <div className="px-2 py-1.5 border-b border-slate-200 font-bold text-slate-700 flex items-center gap-1.5">
                  <Users className="w-3.5 h-3.5" /> Funcionários ({t.employees || 0})
                </div>
                {employees.length === 0 ? (
                  <p className="px-2 py-2 text-slate-500">Nenhum funcionário alocado nesta data.</p>
                ) : (
                  <table className="w-full">
                    <thead>
                      <tr>
                        <th className={th}>Nome</th>
                        <th className={th}>Função</th>
                        <th className={th}>Empresa</th>
                      </tr>
                    </thead>
                    <tbody>
                      {employees.map((e) => (
                        <tr key={e.id} className="border-t border-slate-100">
                          <td className={`${td} font-semibold text-slate-900`}>
                            {e.name}
                            {e.history_incomplete ? ' *' : ''}
                          </td>
                          <td className={td}>{e.role}</td>
                          <td className={td}>{e.company || '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
                <div className="px-2 py-1.5 border-t border-slate-200 flex flex-wrap gap-1">
                  {(t.employees_by_role || []).map((r) => (
                    <span key={r.label} className={chip}>
                      {r.count} {r.label}
                    </span>
                  ))}
                  <span className="text-[10px] font-bold text-slate-800 ml-auto">Total: {t.employees || 0}</span>
                </div>
              </div>

              <div className="rounded-lg border border-slate-200 overflow-x-auto">
                <div className="px-2 py-1.5 border-b border-slate-200 font-bold text-slate-700 flex items-center gap-1.5">
                  <Truck className="w-3.5 h-3.5" /> Equipamentos ({t.equipments || 0})
                </div>
                {equipments.length === 0 ? (
                  <p className="px-2 py-2 text-slate-500">Nenhum equipamento alocado nesta data.</p>
                ) : (
                  <table className="w-full">
                    <thead>
                      <tr>
                        <th className={th}>Código/TAG</th>
                        <th className={th}>Descrição</th>
                        <th className={th}>Situação no dia</th>
                      </tr>
                    </thead>
                    <tbody>
                      {equipments.map((e) => (
                        <tr key={e.id} className="border-t border-slate-100">
                          <td className={`${td} font-mono whitespace-nowrap`}>
                            {e.code}
                            {e.history_incomplete ? ' *' : ''}
                          </td>
                          <td className={td}>
                            {e.name}
                            <div className="text-[10px] text-slate-500">{[e.model, e.category_label].filter(Boolean).join(' · ')}</div>
                          </td>
                          <td className={`${td} ${e.available ? 'text-emerald-700' : 'text-amber-700 font-semibold'}`}>{e.status_label || '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
                <div className="px-2 py-1.5 border-t border-slate-200 flex flex-wrap gap-1">
                  {(t.equipments_by_category || []).map((r) => (
                    <span key={r.label} className={chip}>
                      {r.count} {r.label}
                    </span>
                  ))}
                  <span className="text-[10px] font-bold text-slate-800 ml-auto">
                    Total: {t.equipments || 0} ({t.equipments_available || 0} disponíveis)
                  </span>
                </div>
              </div>
            </div>
          )}

          <div className="rounded-lg border border-slate-200">
            <div className="px-2 py-1.5 border-b border-slate-200 font-bold text-slate-700 flex items-center gap-1.5">
              <ArrowRightLeft className="w-3.5 h-3.5" /> Movimentações do dia
            </div>
            {movements.length === 0 ? (
              <p className="px-2 py-2 text-slate-500">Nenhuma movimentação registrada neste dia.</p>
            ) : (
              <ul className="divide-y divide-slate-100">
                {movements.map((m) => (
                  <li key={`${m.resource_type}-${m.id}`} className="px-2 py-1.5 flex flex-wrap gap-x-2">
                    <span
                      className={`text-[10px] font-bold px-1.5 rounded ${
                        m.direction === 'IN' ? 'bg-emerald-100 text-emerald-800' : m.direction === 'OUT' ? 'bg-rose-100 text-rose-800' : 'bg-amber-100 text-amber-800'
                      }`}
                    >
                      {m.direction === 'IN' ? 'ENTRADA' : m.direction === 'OUT' ? 'SAÍDA' : 'SITUAÇÃO'}
                    </span>
                    <span className="font-semibold text-slate-900">{m.resource_label}</span>
                    <span className="text-slate-700">{m.text}</span>
                    {m.notes && <span className="text-slate-500 italic">— {m.notes}</span>}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
