import React, { useCallback, useEffect, useState } from 'react';
import { X, History, ArrowRightLeft, AlertTriangle, RefreshCw, Ban } from 'lucide-react';
import { apiRequest } from '../api';

// Histórico de movimentações de um funcionário ou equipamento entre obras (entrada, saída,
// transferência, empréstimo, devolução, manutenção e retorno), com registro retroativo.
//
// Regra das datas: a data efetiva é o PRIMEIRO DIA na nova situação. Numa saída em 16/03,
// o último dia na obra é 15/03. Numa transferência A -> B em 16/03, conta em A até 15/03 e em B
// a partir de 16/03.

const brDate = (iso) => (iso ? String(iso).slice(0, 10).split('-').reverse().join('/') : '');
const brDateTime = (iso) => {
  if (!iso) return '';
  const d = new Date(String(iso).includes('T') ? iso : `${String(iso).replace(' ', 'T')}Z`);
  return Number.isNaN(+d) ? iso : `${d.toLocaleDateString('pt-BR')} ${d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}`;
};
const dayBefore = (iso) => {
  if (!iso) return '';
  const [y, m, d] = iso.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  dt.setUTCDate(dt.getUTCDate() - 1);
  return dt.toISOString().slice(0, 10);
};
const SOURCE_LABEL = { MANUAL: 'lançada à mão', CADASTRO: 'pelo cadastro', IMPORTACAO: 'pela importação', MIGRACAO: 'migração das datas antigas' };
const EXIT_TYPES = ['SAIDA', 'TRANSFERENCIA', 'EMPRESTIMO', 'DEVOLUCAO'];

export default function ResourceMovementsModal({ isOpen, onClose, resourceType, resource, projects = [], statuses = [], canEdit, onChanged }) {
  const base = resourceType === 'EMPLOYEE' ? '/api/employees' : '/api/equipments';
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [warnings, setWarnings] = useState([]);
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState({ movement_type: '', effective_date: '', to_project_id: '', status_code: '', notes: '' });
  const [cancelling, setCancelling] = useState(null); // { id, reason }

  const load = useCallback(async () => {
    if (!resource?.id) return;
    setLoading(true);
    setError('');
    try {
      const res = await apiRequest(`${base}/${resource.id}/movements`);
      setData(res);
    } catch (err) {
      setError(err.message || 'Erro ao carregar as movimentações.');
    } finally {
      setLoading(false);
    }
  }, [base, resource?.id]);

  useEffect(() => {
    if (isOpen) {
      setWarnings([]);
      setCancelling(null);
      setForm({ movement_type: '', effective_date: new Date().toISOString().slice(0, 10), to_project_id: '', status_code: '', notes: '' });
      load();
    }
  }, [isOpen, load]);

  if (!isOpen || !resource) return null;

  const types = data?.types || [];
  const def = types.find((t) => t.key === form.movement_type);
  const isStatus = def?.kind === 'STATUS';
  const needsTo = def && def.kind === 'ALLOC' && def.to === true;
  const optionalTo = def && def.to === 'optional';
  const wantedBehaviors = form.movement_type === 'MANUTENCAO' ? ['MANUTENCAO', 'INDISPONIVEL'] : ['OPERACAO', 'DISPONIVEL'];
  const statusOptions = statuses.filter((s) => wantedBehaviors.includes(s.behavior));
  const title = resourceType === 'EMPLOYEE' ? resource.name : `${resource.code} — ${resource.name}`;

  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    setWarnings([]);
    try {
      const res = await apiRequest(`${base}/${resource.id}/movements`, {
        method: 'POST',
        body: JSON.stringify({
          movement_type: form.movement_type,
          effective_date: form.effective_date,
          to_project_id: form.to_project_id ? Number(form.to_project_id) : null,
          status_code: isStatus ? form.status_code : '',
          notes: form.notes
        })
      });
      setData(res);
      setWarnings(res.warnings || []);
      setForm((f) => ({ ...f, movement_type: '', to_project_id: '', status_code: '', notes: '' }));
      onChanged && onChanged();
    } catch (err) {
      setError(err.message || 'Não foi possível registrar.');
    } finally {
      setBusy(false);
    }
  };

  const cancelMovement = async () => {
    setBusy(true);
    setError('');
    try {
      const res = await apiRequest(`${base}/${resource.id}/movements/${cancelling.id}/cancel`, {
        method: 'POST',
        body: JSON.stringify({ reason: cancelling.reason })
      });
      setData(res);
      setWarnings(res.warnings || []);
      setCancelling(null);
      onChanged && onChanged();
    } catch (err) {
      setError(err.message || 'Não foi possível cancelar.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[60] bg-slate-950/60 backdrop-blur-sm flex items-start sm:items-center justify-center p-2 sm:p-4 overflow-y-auto" role="dialog" aria-label="Movimentações">
      <div className="bg-white w-full max-w-3xl rounded-2xl shadow-2xl border border-slate-200 my-4">
        <div className="flex items-start justify-between gap-3 px-5 py-4 border-b border-slate-200">
          <div className="min-w-0">
            <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
              <History className="w-4 h-4 text-sky-600" /> Movimentações
            </h2>
            <p className="text-xs text-slate-600 truncate">{title}</p>
          </div>
          <button type="button" onClick={onClose} className="p-1.5 rounded-lg hover:bg-slate-100 text-slate-500" aria-label="Fechar">
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-5 space-y-4">
          {error && <div className="p-3 rounded-lg bg-rose-50 border border-rose-200 text-rose-800 text-xs font-semibold">{error}</div>}
          {warnings.map((w) => (
            <div key={w} className="p-2.5 rounded-lg bg-amber-50 border border-amber-200 text-amber-900 text-xs flex gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0" /> {w}
            </div>
          ))}

          {loading && !data ? (
            <div className="text-xs text-slate-500 flex items-center gap-2">
              <RefreshCw className="w-4 h-4 animate-spin" /> Carregando histórico...
            </div>
          ) : data ? (
            <>
              {data.history_incomplete && (
                <div className="p-3 rounded-lg bg-amber-50 border border-amber-200 text-amber-900 text-xs">
                  <strong>Histórico incompleto:</strong> não há data de {resourceType === 'EMPLOYEE' ? 'entrada' : 'mobilização'} registrada na obra atual.
                  O RDO continua contando este cadastro pela regra antiga, mas sem data confiável. Registre a entrada com a data correta para
                  completar o histórico.
                </div>
              )}

              <div>
                <div className="text-[10px] font-bold uppercase text-slate-500 mb-1.5">Períodos nas obras</div>
                {data.intervals.length === 0 ? (
                  <p className="text-xs text-slate-500">Nenhum período registrado.</p>
                ) : (
                  <ul className="space-y-1">
                    {data.intervals.map((iv, i) => (
                      <li key={i} className="text-xs flex flex-wrap gap-x-2">
                        <span className="font-semibold text-slate-900">{iv.project_name}</span>
                        <span className="text-slate-600">
                          {iv.unknown_start ? 'desde data não registrada' : `de ${brDate(iv.from)}`} {iv.last_day ? `até ${brDate(iv.last_day)} (último dia)` : 'até hoje'}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              <div className="rounded-xl border border-slate-200 overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="text-left text-[10px] uppercase text-slate-500 bg-slate-50">
                      <th className="px-3 py-2">Data efetiva</th>
                      <th className="px-2 py-2">Movimentação</th>
                      <th className="px-2 py-2">Obras / situação</th>
                      <th className="px-2 py-2">Observação</th>
                      <th className="px-2 py-2">Lançado por</th>
                      <th className="px-3 py-2" />
                    </tr>
                  </thead>
                  <tbody>
                    {data.movements.length === 0 && (
                      <tr>
                        <td colSpan={6} className="px-3 py-3 text-slate-500">
                          Nenhuma movimentação registrada.
                        </td>
                      </tr>
                    )}
                    {data.movements.map((m) => (
                      <tr key={m.id} className={`border-t border-slate-100 align-top ${m.cancelled_at ? 'text-slate-400 line-through' : ''}`}>
                        <td className="px-3 py-2 font-mono whitespace-nowrap">{brDate(m.effective_date)}</td>
                        <td className="px-2 py-2 font-semibold">{m.type_label}</td>
                        <td className="px-2 py-2">
                          {m.status_label
                            ? m.status_label
                            : [m.from_project_name && `de ${m.from_project_name}`, m.to_project_name && `para ${m.to_project_name}`].filter(Boolean).join(' ')}
                          {EXIT_TYPES.includes(m.movement_type) && m.from_project_id ? (
                            <div className="text-[10px] text-slate-500 no-underline">último dia na origem: {brDate(dayBefore(m.effective_date))}</div>
                          ) : null}
                        </td>
                        <td className="px-2 py-2">
                          {m.notes}
                          {m.cancelled_at && <div className="text-[10px] text-rose-700 no-underline">Cancelada por {m.cancelled_by_name}: {m.cancel_reason}</div>}
                        </td>
                        <td className="px-2 py-2 text-[11px]">
                          {m.created_by_name || '—'}
                          <div className="text-[10px] text-slate-500">
                            {brDateTime(m.created_at)} · {SOURCE_LABEL[m.source] || m.source}
                          </div>
                        </td>
                        <td className="px-3 py-2 text-right">
                          {canEdit && !m.cancelled_at && (
                            <button
                              type="button"
                              onClick={() => setCancelling({ id: m.id, reason: '' })}
                              className="text-[11px] font-semibold text-rose-700 hover:underline inline-flex items-center gap-1"
                              title="Cancelar movimentação (fica no histórico)"
                            >
                              <Ban className="w-3 h-3" /> Cancelar
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {cancelling && (
                <div className="rounded-xl border border-rose-200 bg-rose-50 p-3 space-y-2">
                  <label className="block text-xs font-bold text-rose-900">
                    Motivo do cancelamento (a movimentação continua no histórico, riscada)
                    <input
                      type="text"
                      value={cancelling.reason}
                      onChange={(e) => setCancelling({ ...cancelling, reason: e.target.value })}
                      className="mt-1 w-full px-2.5 py-1.5 rounded border border-rose-300 bg-white text-xs"
                    />
                  </label>
                  <div className="flex justify-end gap-2">
                    <button type="button" onClick={() => setCancelling(null)} className="px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-xs font-semibold">
                      Voltar
                    </button>
                    <button
                      type="button"
                      disabled={busy || !cancelling.reason.trim()}
                      onClick={cancelMovement}
                      className="px-3 py-1.5 rounded-lg bg-rose-600 text-white text-xs font-bold disabled:opacity-50"
                    >
                      Cancelar movimentação
                    </button>
                  </div>
                </div>
              )}

              {canEdit && (
                <form onSubmit={submit} className="rounded-xl border border-slate-200 p-4 space-y-3">
                  <div className="text-[10px] font-bold uppercase text-slate-500 flex items-center gap-1.5">
                    <ArrowRightLeft className="w-3.5 h-3.5" /> Registrar movimentação (pode ser retroativa)
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <label className="text-[11px] font-bold text-slate-600 sm:col-span-2">
                      Tipo
                      <select
                        required
                        value={form.movement_type}
                        onChange={(e) => setForm({ ...form, movement_type: e.target.value, to_project_id: '', status_code: '' })}
                        className="mt-1 w-full px-2.5 py-1.5 rounded border border-slate-300 bg-white text-xs"
                      >
                        <option value="">Selecione...</option>
                        {types.map((t) => (
                          <option key={t.key} value={t.key}>
                            {t.label}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="text-[11px] font-bold text-slate-600">
                      Data efetiva
                      <input
                        type="date"
                        required
                        value={form.effective_date}
                        onChange={(e) => setForm({ ...form, effective_date: e.target.value })}
                        className="mt-1 w-full px-2.5 py-1.5 rounded border border-slate-300 bg-white text-xs"
                      />
                    </label>
                  </div>
                  {def && (
                    <p className="text-[11px] text-slate-500">
                      {isStatus
                        ? form.movement_type === 'MANUTENCAO'
                          ? `Fica indisponível a partir de ${brDate(form.effective_date)}, sem sair da obra.`
                          : `Volta a contar como disponível a partir de ${brDate(form.effective_date)}.`
                        : EXIT_TYPES.includes(form.movement_type)
                        ? `A data efetiva é o primeiro dia fora da obra de origem: o último dia lá será ${brDate(dayBefore(form.effective_date))}. A obra de origem é a obra onde ${resourceType === 'EMPLOYEE' ? 'o funcionário' : 'o equipamento'} está nesta data.`
                        : `Conta na obra a partir de ${brDate(form.effective_date)} (inclusive).`}
                    </p>
                  )}
                  {(needsTo || optionalTo) && (
                    <label className="block text-[11px] font-bold text-slate-600">
                      Obra de destino{optionalTo ? ' (em branco = volta para a obra que emprestou)' : ''}
                      <select
                        required={needsTo}
                        value={form.to_project_id}
                        onChange={(e) => setForm({ ...form, to_project_id: e.target.value })}
                        className="mt-1 w-full px-2.5 py-1.5 rounded border border-slate-300 bg-white text-xs"
                      >
                        <option value="">{optionalTo ? 'Obra que emprestou' : 'Selecione a obra...'}</option>
                        {projects.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.code} — {p.name}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                  {isStatus && (
                    <label className="block text-[11px] font-bold text-slate-600">
                      Status (Configurações › Campos de Equipamentos)
                      <select
                        value={form.status_code}
                        onChange={(e) => setForm({ ...form, status_code: e.target.value })}
                        className="mt-1 w-full px-2.5 py-1.5 rounded border border-slate-300 bg-white text-xs"
                      >
                        <option value="">Padrão</option>
                        {statusOptions.map((s) => (
                          <option key={s.code} value={s.code}>
                            {s.label}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                  <label className="block text-[11px] font-bold text-slate-600">
                    Motivo / observação
                    <input
                      type="text"
                      value={form.notes}
                      onChange={(e) => setForm({ ...form, notes: e.target.value })}
                      placeholder="Ex.: transferido para reforçar a frente de pavimentação"
                      className="mt-1 w-full px-2.5 py-1.5 rounded border border-slate-300 bg-white text-xs"
                    />
                  </label>
                  <div className="flex justify-end">
                    <button
                      type="submit"
                      disabled={busy || !form.movement_type}
                      className="px-4 py-2 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold disabled:opacity-50"
                    >
                      {busy ? 'Registrando...' : 'Registrar movimentação'}
                    </button>
                  </div>
                </form>
              )}
            </>
          ) : null}
        </div>
      </div>
    </div>
  );
}
