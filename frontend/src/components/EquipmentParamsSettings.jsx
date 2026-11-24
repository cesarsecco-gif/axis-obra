import React, { useMemo, useState } from 'react';
import { Edit2, Trash2, Info } from 'lucide-react';
import { apiRequest } from '../api';
import { useEquipmentParams, COLOR_OPTIONS, BEHAVIORS, badgeClass, behaviorLabel } from '../lib/equipmentParams';
import { LoadingNotice, LoadError } from './LoadStates';

const GROUPS = [
  { key: 'CATEGORY', label: '1. Categoria de Equipamento' },
  { key: 'STATUS', label: '2. Status Operacional' }
];

// Configurações > Campos de Equipamentos: listas usadas no Módulo 5 e na importação por planilha.
export default function EquipmentParamsSettings({ canEdit }) {
  const { categories, statuses, loading, error, reload } = useEquipmentParams();
  const [group, setGroup] = useState('CATEGORY');
  const [editing, setEditing] = useState(null);
  const [label, setLabel] = useState('');
  const [color, setColor] = useState('blue');
  const [behavior, setBehavior] = useState('OPERACAO');
  const [formError, setFormError] = useState('');
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(null); // { param, replaceWith, error }

  const list = group === 'CATEGORY' ? categories : statuses;
  const groupLabel = GROUPS.find((g) => g.key === group).label;
  const isStatus = group === 'STATUS';
  const replaceOptions = useMemo(() => (deleting ? list.filter((p) => p.id !== deleting.param.id) : []), [deleting, list]);

  const resetForm = () => {
    setEditing(null);
    setLabel('');
    setColor('blue');
    setBehavior('OPERACAO');
    setFormError('');
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!label.trim()) return;
    setSaving(true);
    setFormError('');
    try {
      if (editing) {
        await apiRequest(`/api/equipment-params/${editing.id}`, {
          method: 'PUT',
          body: JSON.stringify({ label: label.trim(), color, behavior })
        });
      } else {
        await apiRequest('/api/equipment-params', {
          method: 'POST',
          body: JSON.stringify({ group_key: group, label: label.trim(), color, behavior })
        });
      }
      resetForm();
      await reload();
    } catch (err) {
      setFormError(err.message);
    } finally {
      setSaving(false);
    }
  };

  const startDelete = async (param) => {
    if (param.usage_count === 0) {
      if (!window.confirm(`Excluir a opção "${param.label}"?`)) return;
      try {
        await apiRequest(`/api/equipment-params/${param.id}`, { method: 'DELETE' });
        await reload();
      } catch (err) {
        alert(err.message);
      }
      return;
    }
    setDeleting({ param, replaceWith: '', error: '' });
  };

  const confirmMove = async () => {
    if (!deleting.replaceWith) return setDeleting({ ...deleting, error: 'Escolha para qual opção os equipamentos vão.' });
    try {
      await apiRequest(`/api/equipment-params/${deleting.param.id}?replace_with=${deleting.replaceWith}`, { method: 'DELETE' });
      setDeleting(null);
      await reload();
    } catch (err) {
      setDeleting({ ...deleting, error: err.message });
    }
  };

  return (
    <div className="bg-white p-6 rounded-b-2xl border border-slate-200 shadow-sm space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 pb-3">
        <div className="flex flex-wrap gap-1.5">
          {GROUPS.map((g) => (
            <button
              key={g.key}
              type="button"
              onClick={() => {
                setGroup(g.key);
                resetForm();
                setDeleting(null);
              }}
              className={`px-3.5 py-1.5 rounded-lg text-xs font-bold transition ${
                group === g.key ? 'bg-[#1e3a5f] text-white shadow-xs' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
              }`}
            >
              {g.label}
            </button>
          ))}
        </div>
      </div>

      <div className="p-3 rounded-xl bg-sky-50/70 border border-sky-200 text-sky-900 text-xs flex items-start gap-2.5">
        <Info className="w-4 h-4 text-sky-600 shrink-0 mt-0.5" />
        <p className="leading-relaxed">
          Estas listas aparecem no cadastro de equipamentos (Módulo 5) e na planilha modelo. Na importação, valores que não
          estão aqui são cadastrados automaticamente; os parecidos com uma opção existente são mostrados para você decidir.
          {isStatus && ' O comportamento diz como cada status conta no painel e no RDO.'}
        </p>
      </div>

      {canEdit && (
        <form onSubmit={handleSubmit} className="p-4 bg-slate-50 rounded-xl border border-slate-200 flex flex-wrap items-end gap-3">
          <div className="flex-1 min-w-[200px]">
            <label className="block text-xs font-bold text-slate-700 mb-1">
              {editing ? `Editar "${editing.label}"` : `Nova opção para ${groupLabel}`}
            </label>
            <input
              type="text"
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              placeholder={isStatus ? 'Ex: Aguardando peça, Em mobilização...' : 'Ex: Caminhão Basculante, Rolo Compactador...'}
              className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm bg-white"
              required
            />
          </div>
          {isStatus && (
            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1">Comportamento</label>
              <select
                value={behavior}
                onChange={(e) => setBehavior(e.target.value)}
                title={BEHAVIORS.find((b) => b.value === behavior)?.hint}
                className="px-3 py-2 rounded-lg border border-slate-300 text-xs bg-white font-medium"
              >
                {BEHAVIORS.map((b) => (
                  <option key={b.value} value={b.value}>
                    {b.label}
                  </option>
                ))}
              </select>
            </div>
          )}
          <div>
            <label className="block text-xs font-bold text-slate-700 mb-1">Cor / Badge</label>
            <select
              value={color}
              onChange={(e) => setColor(e.target.value)}
              className="px-3 py-2 rounded-lg border border-slate-300 text-xs bg-white font-medium"
            >
              {COLOR_OPTIONS.map(([value, name]) => (
                <option key={value} value={value}>
                  {name}
                </option>
              ))}
            </select>
          </div>
          <button
            type="submit"
            disabled={saving}
            className="px-4 py-2 rounded-lg bg-sky-600 hover:bg-sky-700 disabled:opacity-60 text-white font-bold text-xs shadow-xs transition"
          >
            {editing ? 'Atualizar Opção' : 'Adicionar Opção'}
          </button>
          {editing && (
            <button
              type="button"
              onClick={resetForm}
              className="px-3 py-2 rounded-lg border border-slate-300 text-slate-600 text-xs font-medium hover:bg-slate-100"
            >
              Cancelar
            </button>
          )}
          {isStatus && (
            <p className="basis-full text-[11px] text-slate-500">{BEHAVIORS.find((b) => b.value === behavior)?.hint}</p>
          )}
          {formError && <p className="basis-full text-xs text-rose-700 font-semibold">{formError}</p>}
        </form>
      )}

      {error ? (
        <LoadError message={error} onRetry={reload} />
      ) : (
        <div className="overflow-x-auto border border-slate-200 rounded-xl">
          <table className="w-full text-xs border-collapse">
            <thead className="bg-slate-100 text-slate-700 font-bold border-b border-slate-200">
              <tr>
                <th className="py-2.5 px-3 text-left">Nome da Opção</th>
                <th className="py-2.5 px-3 text-center">Código Interno</th>
                <th className="py-2.5 px-3 text-center">Amostra Visual</th>
                {isStatus && <th className="py-2.5 px-3 text-center">Comportamento</th>}
                <th className="py-2.5 px-3 text-center">Em uso</th>
                {canEdit && <th className="py-2.5 px-3 text-right">Ações</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200">
              {loading && list.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-6 px-3">
                    <LoadingNotice label="Carregando opções..." />
                  </td>
                </tr>
              ) : list.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-6 text-center text-slate-400">
                    Nenhuma opção cadastrada neste grupo.
                  </td>
                </tr>
              ) : (
                list.map((param) => (
                  <React.Fragment key={param.id}>
                    <tr className="hover:bg-slate-50">
                      <td className="py-2.5 px-3 font-semibold text-slate-900">{param.label}</td>
                      <td className="py-2.5 px-3 text-center font-mono text-[11px] text-slate-500">{param.code}</td>
                      <td className="py-2.5 px-3 text-center">
                        <span className={`inline-block px-2 py-0.5 rounded-md text-[11px] font-bold border ${badgeClass(param.color)}`}>
                          {param.label}
                        </span>
                      </td>
                      {isStatus && <td className="py-2.5 px-3 text-center text-slate-600">{behaviorLabel(param.behavior)}</td>}
                      <td className="py-2.5 px-3 text-center text-slate-600 whitespace-nowrap">
                        {param.usage_count ? `${param.usage_count} equip.` : <span className="text-slate-400">—</span>}
                      </td>
                      {canEdit && (
                        <td className="py-2.5 px-3 text-right">
                          <div className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => {
                                setEditing(param);
                                setLabel(param.label);
                                setColor(param.color || 'blue');
                                setBehavior(param.behavior || 'DISPONIVEL');
                                setFormError('');
                              }}
                              className="p-1 text-slate-500 hover:text-slate-900 hover:bg-slate-100 rounded"
                              title="Editar"
                            >
                              <Edit2 className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => startDelete(param)}
                              className="p-1 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded"
                              title="Excluir"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </td>
                      )}
                    </tr>
                    {deleting && deleting.param.id === param.id && (
                      <tr className="bg-rose-50/60">
                        <td colSpan={6} className="py-3 px-3">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-rose-900 font-semibold">
                              "{param.label}" está em {param.usage_count} equipamento(s). Mover para:
                            </span>
                            <select
                              value={deleting.replaceWith}
                              onChange={(e) => setDeleting({ ...deleting, replaceWith: e.target.value, error: '' })}
                              className="px-2 py-1.5 rounded border border-slate-300 bg-white text-xs"
                            >
                              <option value="">Escolha a opção...</option>
                              {replaceOptions.map((o) => (
                                <option key={o.id} value={o.id}>
                                  {o.label}
                                </option>
                              ))}
                            </select>
                            <button
                              type="button"
                              onClick={confirmMove}
                              className="px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold"
                            >
                              Mover e excluir
                            </button>
                            <button
                              type="button"
                              onClick={() => setDeleting(null)}
                              className="px-3 py-1.5 rounded-lg border border-slate-300 text-slate-600 text-xs font-medium hover:bg-white"
                            >
                              Cancelar
                            </button>
                          </div>
                          <p className="text-[11px] text-slate-500 mt-1">
                            O nome "{param.label}" continua sendo reconhecido nas próximas importações como a opção escolhida.
                          </p>
                          {deleting.error && <p className="text-xs text-rose-700 font-semibold mt-1">{deleting.error}</p>}
                        </td>
                      </tr>
                    )}
                  </React.Fragment>
                ))
              )}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
