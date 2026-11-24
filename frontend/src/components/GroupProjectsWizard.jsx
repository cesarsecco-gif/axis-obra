import React, { useMemo, useState } from 'react';
import { FolderTree, X, ArrowRight } from 'lucide-react';
import { apiRequest } from '../api';

// Assistente "Organizar em obra principal": cria a principal e coloca obras existentes dentro.
// Nada do que já foi lançado muda (RDO, folhas, fechamentos, fotos, movimentações): as obras
// só ganham a principal acima delas e mantêm o código.
const isManager = (u) => /gestor|administrador/i.test(u.role_in_project || '') || u.role === 'ADMIN';

export default function GroupProjectsWizard({ projects, users = [], onClose, onDone }) {
  const [selected, setSelected] = useState(() => projects.map((p) => Number(p.id)));
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [copyFrom, setCopyFrom] = useState(() => String(projects[0]?.id || ''));
  const [renames, setRenames] = useState(() => Object.fromEntries(projects.map((p) => [p.id, p.name])));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const chosen = projects.filter((p) => selected.includes(Number(p.id)));

  // Pessoas das obras escolhidas: gestores ganham a principal; as demais seguem só na obra delas
  const people = useMemo(() => {
    const map = new Map();
    for (const p of chosen) {
      for (const u of p.assignedUsers || []) {
        const cur = map.get(u.id) || { ...u, obras: [] };
        cur.obras.push(p.code);
        if (isManager(u)) cur.manager = true;
        map.set(u.id, cur);
      }
    }
    return [...map.values()].sort((a, b) => a.name.localeCompare(b.name));
  }, [chosen]);
  const [grant, setGrant] = useState(null); // null = padrão (gestores)
  const granted = grant || people.filter((u) => u.manager).map((u) => u.id);

  const toggle = (list, id) => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);
  const source = chosen.find((p) => String(p.id) === copyFrom) || chosen[0];

  const submit = async () => {
    setError('');
    if (!code.trim() || !name.trim()) return setError('Informe o código e o nome da obra principal.');
    if (chosen.length === 0) return setError('Escolha ao menos uma obra.');
    setSaving(true);
    try {
      await apiRequest('/api/projects/group', {
        method: 'POST',
        body: JSON.stringify({
          code,
          name,
          child_ids: chosen.map((p) => p.id),
          copy_from_id: source?.id,
          renames: Object.fromEntries(chosen.map((p) => [p.id, renames[p.id] || p.name])),
          grant_user_ids: granted
        })
      });
      onDone();
    } catch (err) {
      setError(err.message);
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4 overflow-y-auto">
      <div className="bg-white rounded-2xl max-w-3xl w-full p-6 shadow-xl border border-slate-200 my-8 space-y-5">
        <div className="flex items-start justify-between gap-3 pb-4 border-b border-slate-200">
          <div className="flex items-start gap-3">
            <div className="p-2 rounded-lg bg-amber-500/10 text-amber-600">
              <FolderTree className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-lg font-bold text-slate-900">Organizar em obra principal</h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Cria a obra principal e coloca as obras escolhidas dentro dela como sub-obras. Nenhum RDO, folha, fechamento,
                foto ou movimentação muda, e cada sub-obra mantém o código dela.
              </p>
            </div>
          </div>
          <button onClick={onClose} className="text-slate-400 hover:text-slate-600" disabled={saving}>
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-[1fr_auto_1fr] gap-4 items-start">
          <div className="space-y-2">
            <span className="text-xs font-bold uppercase tracking-wider text-slate-500">Obras que viram sub-obras</span>
            {projects.map((p) => {
              const on = selected.includes(Number(p.id));
              return (
                <div key={p.id} className={`rounded-lg border p-3 space-y-2 ${on ? 'border-amber-400 bg-amber-50/50' : 'border-slate-200'}`}>
                  <label className="flex items-start gap-2 text-sm cursor-pointer">
                    <input
                      type="checkbox"
                      checked={on}
                      onChange={() => setSelected(toggle(selected, Number(p.id)))}
                      className="mt-1"
                    />
                    <span className="min-w-0">
                      <span className="px-2 py-0.5 rounded bg-slate-900 text-amber-400 font-mono text-[11px] font-bold">{p.code}</span>
                      <span className="block font-semibold text-slate-900 mt-1">{p.name}</span>
                      <span className="block text-[11px] text-slate-500">
                        {p.client} · {(p.assignedUsers || []).length} usuário(s) · {p.employeesCount || 0} func ·{' '}
                        {p.equipmentsCount || 0} eqp
                      </span>
                    </span>
                  </label>
                  {on && (
                    <label className="block text-[11px] text-slate-600">
                      Nome como sub-obra
                      <input
                        type="text"
                        value={renames[p.id] || ''}
                        onChange={(e) => setRenames({ ...renames, [p.id]: e.target.value })}
                        className="mt-0.5 w-full px-2.5 py-1.5 rounded-lg border border-slate-300 text-sm"
                      />
                    </label>
                  )}
                </div>
              );
            })}
          </div>

          <ArrowRight className="hidden md:block w-6 h-6 text-slate-400 mt-10" />

          <div className="space-y-3">
            <span className="text-xs font-bold uppercase tracking-wider text-slate-500">Obra principal</span>
            <label className="block text-xs font-semibold text-slate-700">
              Código *
              <input
                type="text"
                value={code}
                onChange={(e) => setCode(e.target.value)}
                placeholder="Ex.: PR-317"
                className="mt-1 w-full px-3 py-2 rounded-lg border border-slate-300 text-sm font-mono uppercase"
              />
            </label>
            <label className="block text-xs font-semibold text-slate-700">
              Nome *
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Ex.: RODOVIA PR-317 · IGUARAÇU–MARINGÁ"
                className="mt-1 w-full px-3 py-2 rounded-lg border border-slate-300 text-sm"
              />
            </label>
            <label className="block text-xs font-semibold text-slate-700">
              Copiar cliente e local de
              <select
                value={copyFrom}
                onChange={(e) => setCopyFrom(e.target.value)}
                className="mt-1 w-full px-3 py-2 rounded-lg border border-slate-300 text-sm bg-white"
              >
                {chosen.map((p) => (
                  <option key={p.id} value={String(p.id)}>
                    {p.code} — {p.client}
                  </option>
                ))}
              </select>
            </label>
            {source && (
              <p className="text-[11px] text-slate-500">
                Cliente {source.client} · {source.address} — {source.city}/{source.state}. O prazo da principal vai do início
                mais cedo ao término mais tarde das sub-obras. Sub-obra com outro cliente ou local continua com os dela.
              </p>
            )}
          </div>
        </div>

        <div className="rounded-lg border border-slate-200 p-3 space-y-2">
          <span className="text-xs font-bold uppercase tracking-wider text-slate-500">Acesso à obra principal</span>
          <p className="text-[11px] text-slate-500">
            Quem receber a principal passa a ver todas as sub-obras dela. Quem não estiver marcado continua vendo só a obra em
            que já está. Administradores já veem tudo pelo perfil.
          </p>
          <div className="flex flex-col gap-1.5">
            {people.map((u) => (
              <label key={u.id} className="flex items-start gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={granted.includes(u.id)}
                  onChange={() => setGrant(toggle(granted, u.id))}
                  className="mt-1"
                />
                <span>
                  <strong>{u.name}</strong>{' '}
                  <span className="text-xs text-slate-500">
                    ({u.role_in_project || u.role}) · hoje em {u.obras.join(', ')}
                  </span>
                </span>
              </label>
            ))}
            {people.length === 0 && <span className="text-xs text-slate-400">As obras escolhidas não têm usuários vinculados.</span>}
          </div>
        </div>

        {error && <div className="p-3 rounded-lg bg-rose-50 border border-rose-200 text-rose-700 text-xs font-medium">{error}</div>}

        <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            className="px-4 py-2 rounded-lg border border-slate-300 text-slate-700 text-sm font-medium hover:bg-slate-50"
          >
            Cancelar
          </button>
          <button
            type="button"
            onClick={submit}
            disabled={saving || chosen.length === 0}
            className="px-5 py-2 rounded-lg bg-amber-500 hover:bg-amber-600 text-slate-950 font-semibold text-sm shadow-sm disabled:opacity-40"
          >
            {saving ? 'Organizando…' : `Organizar ${chosen.length} obra(s) em ${code.trim().toUpperCase() || 'obra principal'}`}
          </button>
        </div>
      </div>
    </div>
  );
}
