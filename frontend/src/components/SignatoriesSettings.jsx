import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Shield, RefreshCw, Edit2, Undo2, Check, X } from 'lucide-react';
import { apiRequest } from '../api';
import { projectOptionLabel } from '../lib/projectTree';

// Responsáveis que assinam os relatórios de cada obra, com período de vigência.
// Cada folha do RDO usa quem estava valendo na data dela, então trocar o fiscal
// a partir de 01/10 não altera as folhas de setembro.

const brDate = (iso) => (iso ? iso.split('-').reverse().join('/') : '');
const dayBefore = (iso) => {
  const [y, m, d] = iso.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  dt.setUTCDate(dt.getUTCDate() - 1);
  return dt.toISOString().slice(0, 10);
};
const firstOfNextMonth = () => {
  const now = new Date();
  return new Date(Date.UTC(now.getFullYear(), now.getMonth() + 1, 1)).toISOString().slice(0, 10);
};

// Os campos ficam dentro do formulário de Configurações: Enter não deve salvar o formulário inteiro.
const stopEnter = (e) => {
  if (e.key === 'Enter') e.preventDefault();
};

export default function SignatoriesSettings({ projects, selectedProjectId, canEdit }) {
  const initialProject =
    selectedProjectId && selectedProjectId !== 'ALL' ? String(selectedProjectId) : String(projects[0]?.id || '');
  const [projectId, setProjectId] = useState(initialProject);
  const [roles, setRoles] = useState([]);
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [form, setForm] = useState(null); // { role_key, name, valid_from }
  const [editing, setEditing] = useState(null); // { id, name }
  const [inheritedFrom, setInheritedFrom] = useState(null); // obra principal de onde vêm os nomes
  const [canInherit, setCanInherit] = useState(false);

  useEffect(() => {
    if (!projectId && projects[0]) setProjectId(String(projects[0].id));
  }, [projects, projectId]);

  const load = useCallback(async () => {
    if (!projectId) return;
    setLoading(true);
    setError('');
    try {
      const data = await apiRequest(`/api/signatories?projectId=${projectId}`);
      setRoles(data.roles || []);
      setItems(data.items || []);
      setInheritedFrom(data.inherited_from || null);
      setCanInherit(Boolean(data.can_inherit));
    } catch (err) {
      setError(err.message || 'Erro ao carregar os responsáveis.');
    } finally {
      setLoading(false);
    }
  }, [projectId]);

  useEffect(() => {
    load();
  }, [load]);

  const flash = (msg) => {
    setNotice(msg);
    setTimeout(() => setNotice(''), 4000);
  };

  const byRole = useMemo(() => {
    const map = {};
    roles.forEach((r) => {
      map[r.key] = items.filter((i) => i.role_key === r.key);
    });
    return map;
  }, [roles, items]);

  const roleLabel = (key) => roles.find((r) => r.key === key)?.label || key;

  const submitChange = async () => {
    if (!form) return;
    setError('');
    try {
      const data = await apiRequest('/api/signatories', {
        method: 'POST',
        body: JSON.stringify({ project_id: Number(projectId), ...form })
      });
      setItems(data.items || []);
      flash(`${roleLabel(form.role_key)}: ${form.name} vale a partir de ${brDate(form.valid_from)}.`);
      setForm(null);
    } catch (err) {
      setError(err.message || 'Erro ao trocar o responsável.');
    }
  };

  const submitRename = async () => {
    if (!editing) return;
    setError('');
    try {
      const data = await apiRequest(`/api/signatories/${editing.id}`, {
        method: 'PUT',
        body: JSON.stringify({ name: editing.name })
      });
      setItems(data.items || []);
      setEditing(null);
      flash('Nome corrigido.');
    } catch (err) {
      setError(err.message || 'Erro ao corrigir o nome.');
    }
  };

  const undoChange = async (row) => {
    setError('');
    try {
      const data = await apiRequest(`/api/signatories/${row.id}`, { method: 'DELETE' });
      setItems(data.items || []);
      flash(`Troca desfeita: ${roleLabel(row.role_key)} volta a ser o responsável anterior.`);
    } catch (err) {
      setError(err.message || 'Erro ao desfazer a troca.');
    }
  };

  // Sub-obra que usa os da principal: troca de nomes é feita na principal
  const editable = canEdit && !inheritedFrom;
  const setInherit = async (inherit) => {
    setError('');
    try {
      await apiRequest('/api/signatories/inherit', {
        method: 'PUT',
        body: JSON.stringify({ project_id: Number(projectId), inherit })
      });
      setForm(null);
      setEditing(null);
      await load();
      flash(inherit ? 'Esta sub-obra passou a usar os responsáveis da obra principal.' : 'Esta sub-obra passou a ter responsáveis próprios (começa com os da principal).');
    } catch (err) {
      setError(err.message || 'Erro ao mudar a origem dos responsáveis.');
    }
  };

  const currentOf = (key) => (byRole[key] || []).find((r) => !r.valid_to);

  return (
    <div className="space-y-4 p-4 rounded-xl border border-slate-200 bg-slate-50/50">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-2">
        <h3 className="text-xs font-bold uppercase tracking-wider text-slate-700 flex items-center gap-2">
          <Shield className="w-4 h-4 text-sky-600" />
          Responsáveis e assinaturas da obra
        </h3>
        <select
          value={projectId}
          onChange={(e) => {
            setProjectId(e.target.value);
            setForm(null);
            setEditing(null);
          }}
          className="px-2.5 py-1.5 rounded-lg border border-slate-300 text-xs bg-white font-semibold max-w-full"
          aria-label="Obra"
        >
          {projects.map((p) => (
            <option key={p.id} value={p.id}>
              {projectOptionLabel(p)}
            </option>
          ))}
        </select>
      </div>

      {canInherit && (
        <div className="p-3 rounded-lg border border-amber-200 bg-amber-50 text-xs text-amber-900 flex flex-wrap items-center justify-between gap-2">
          <span>
            {inheritedFrom ? (
              <>
                Esta sub-obra usa os responsáveis da obra principal <strong>{inheritedFrom.code}</strong>. Para trocar um nome,
                escolha {inheritedFrom.code} acima: a troca vale para todas as sub-obras que usam os da principal.
              </>
            ) : (
              <>Esta sub-obra tem responsáveis próprios, diferentes dos da obra principal.</>
            )}
          </span>
          {canEdit && (
            <button
              type="button"
              onClick={() => setInherit(!inheritedFrom)}
              className="px-2.5 py-1 rounded-lg border border-amber-400 bg-white font-semibold hover:bg-amber-100"
            >
              {inheritedFrom ? 'Usar responsáveis próprios' : 'Usar os da obra principal'}
            </button>
          )}
        </div>
      )}

      <p className="text-[11px] text-slate-500 leading-snug">
        Cada folha do RDO usa os nomes que valiam na data dela. Para trocar alguém, informe a partir de quando o novo
        nome vale: o anterior fica até o dia anterior e as folhas já feitas não mudam.
      </p>

      {notice && (
        <div className="p-2.5 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs font-semibold">{notice}</div>
      )}
      {error && <div className="p-2.5 rounded-lg bg-rose-50 border border-rose-200 text-rose-800 text-xs font-semibold">{error}</div>}

      {loading ? (
        <div className="text-xs text-slate-500 flex items-center gap-2">
          <RefreshCw className="w-3.5 h-3.5 animate-spin" /> Carregando...
        </div>
      ) : (
        <div className="space-y-3">
          {roles.map((role) => {
            const rows = byRole[role.key] || [];
            const current = currentOf(role.key);
            return (
              <div key={role.key} className="rounded-lg border border-slate-200 bg-white">
                <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 border-b border-slate-100">
                  <span className="text-[11px] font-bold uppercase text-slate-600">{role.label}</span>
                  {editable && (
                    <button
                      type="button"
                      onClick={() => {
                        setEditing(null);
                        setForm({ role_key: role.key, name: '', valid_from: firstOfNextMonth() });
                      }}
                      className="text-[11px] font-bold text-amber-700 hover:underline"
                    >
                      Trocar responsável
                    </button>
                  )}
                </div>

                {rows.length === 0 && <div className="px-3 py-2 text-xs text-slate-500">Nenhum nome cadastrado.</div>}

                {rows.map((row) => {
                  const isCurrent = !row.valid_to;
                  const isEditing = editing?.id === row.id;
                  return (
                    <div
                      key={row.id}
                      className={`flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-xs border-b last:border-b-0 border-slate-100 ${
                        isCurrent ? '' : 'text-slate-400'
                      }`}
                    >
                      {isEditing ? (
                        <input
                          type="text"
                          value={editing.name}
                          onChange={(e) => setEditing({ ...editing, name: e.target.value })}
                          onKeyDown={stopEnter}
                          className="flex-1 min-w-[160px] px-2 py-1 rounded border border-slate-300 text-xs bg-white"
                          aria-label="Nome corrigido"
                        />
                      ) : (
                        <span className={`flex-1 min-w-[160px] ${isCurrent ? 'font-bold text-slate-900' : ''}`}>{row.name}</span>
                      )}
                      <span className="font-mono text-[11px]">
                        {row.valid_from ? `de ${brDate(row.valid_from)}` : 'desde o início'}
                        {row.valid_to ? ` até ${brDate(row.valid_to)}` : ''}
                      </span>
                      {isCurrent && (
                        <span className="px-1.5 py-0.5 rounded-full bg-emerald-100 text-emerald-800 text-[10px] font-bold">atual</span>
                      )}
                      {editable && isEditing && (
                        <span className="flex items-center gap-1">
                          <button type="button" onClick={submitRename} className="p-1 rounded text-emerald-700 hover:bg-emerald-50" aria-label="Salvar nome">
                            <Check className="w-4 h-4" />
                          </button>
                          <button type="button" onClick={() => setEditing(null)} className="p-1 rounded text-slate-500 hover:bg-slate-100" aria-label="Cancelar">
                            <X className="w-4 h-4" />
                          </button>
                        </span>
                      )}
                      {editable && !isEditing && (
                        <span className="flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => {
                              setForm(null);
                              setEditing({ id: row.id, name: row.name });
                            }}
                            title="Corrigir a grafia do nome (não troca a pessoa)"
                            className="p-1 rounded text-slate-500 hover:bg-slate-100"
                            aria-label="Corrigir nome"
                          >
                            <Edit2 className="w-3.5 h-3.5" />
                          </button>
                          {isCurrent && rows.length > 1 && (
                            <button
                              type="button"
                              onClick={() => undoChange(row)}
                              title="Desfazer esta troca: o responsável anterior volta a valer"
                              className="p-1 rounded text-slate-500 hover:bg-slate-100"
                              aria-label="Desfazer troca"
                            >
                              <Undo2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </span>
                      )}
                    </div>
                  );
                })}

                {form?.role_key === role.key && (
                  <div className="px-3 py-3 bg-amber-50/60 border-t border-amber-200 space-y-2">
                    <div className="grid grid-cols-1 sm:grid-cols-[1fr_160px] gap-2">
                      <label className="text-[11px] font-bold text-slate-700">
                        Novo nome
                        <input
                          type="text"
                          value={form.name}
                          onChange={(e) => setForm({ ...form, name: e.target.value })}
                          onKeyDown={stopEnter}
                          placeholder="Nome completo"
                          className="mt-1 w-full px-2.5 py-1.5 rounded border border-slate-300 text-xs bg-white font-medium"
                        />
                      </label>
                      <label className="text-[11px] font-bold text-slate-700">
                        Vale a partir de
                        <input
                          type="date"
                          value={form.valid_from}
                          onChange={(e) => setForm({ ...form, valid_from: e.target.value })}
                          onKeyDown={stopEnter}
                          className="mt-1 w-full px-2.5 py-1.5 rounded border border-slate-300 text-xs bg-white"
                        />
                      </label>
                    </div>
                    {current && form.valid_from && (
                      <p className="text-[11px] text-slate-600">
                        {current.name} fica até {brDate(dayBefore(form.valid_from))}. Folhas a partir de {brDate(form.valid_from)}{' '}
                        passam a mostrar o novo nome.
                      </p>
                    )}
                    <div className="flex justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => setForm(null)}
                        className="px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-xs font-semibold"
                      >
                        Cancelar
                      </button>
                      <button
                        type="button"
                        onClick={submitChange}
                        disabled={!form.name.trim() || !form.valid_from}
                        className="px-3 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-600 text-slate-950 text-xs font-bold disabled:opacity-50"
                      >
                        Salvar troca
                      </button>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
