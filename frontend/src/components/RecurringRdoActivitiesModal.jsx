import React, { useCallback, useEffect, useState } from 'react';
import { CalendarDays, Check, CopyCheck, Pencil, Plus, Trash2, X } from 'lucide-react';
import { apiRequest } from '../api';

const WEEKDAYS = [
  { value: 0, label: 'Dom' },
  { value: 1, label: 'Seg' },
  { value: 2, label: 'Ter' },
  { value: 3, label: 'Qua' },
  { value: 4, label: 'Qui' },
  { value: 5, label: 'Sex' },
  { value: 6, label: 'Sáb' }
];
const emptyForm = () => ({
  id: null,
  activity: '',
  days_of_week: [],
  applies_to_holidays: false,
  valid_from: '',
  valid_to: '',
  active: true,
  apply_existing: false
});

const today = () => new Date().toISOString().slice(0, 10);
const brDate = (iso) => (iso ? iso.split('-').reverse().join('/') : '');

// Linhas da prévia: grupo devolvido pelo servidor, rótulo e o que acontece com as folhas dele.
const PREVIEW_ROWS = [
  { key: 'apply', label: 'Recebem a atividade', tone: 'text-emerald-700 font-bold' },
  { key: 'final_skipped', label: 'Finalizadas (ficam como estão)', tone: 'text-slate-500' },
  { key: 'already', label: 'Já têm a atividade nos serviços', tone: 'text-slate-500' },
  { key: 'pending', label: 'Já têm a sugestão pendente', tone: 'text-slate-500' },
  { key: 'ignored', label: 'Sugestão ignorada antes nesta folha', tone: 'text-slate-500' },
  { key: 'closed', label: 'Mês fechado (reabra no Fechamento do mês)', tone: 'text-amber-700 font-semibold' }
];

function ApplyToExistingDialog({ rule, canApplyToFinal, onClose, onApplied }) {
  const [from, setFrom] = useState(rule.valid_from || '');
  const [to, setTo] = useState(rule.valid_to && rule.valid_to < today() ? rule.valid_to : today());
  const [mode, setMode] = useState('include');
  const [includeFinal, setIncludeFinal] = useState(false);
  const [preview, setPreview] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState(null);

  const body = () => JSON.stringify({ from, to, mode, include_final: includeFinal && mode === 'include' });

  useEffect(() => {
    if (!from || !to) { setPreview(null); return undefined; }
    let alive = true;
    setError('');
    apiRequest(`/api/rdo/recurring-activities/${rule.id}/apply-preview`, { method: 'POST', body: body() })
      .then((res) => { if (alive) setPreview(res); })
      .catch((err) => { if (alive) { setPreview(null); setError(err.message || 'Não foi possível montar a prévia.'); } });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rule.id, from, to, mode, includeFinal]);

  const apply = async () => {
    setBusy(true);
    setError('');
    try {
      const res = await apiRequest(`/api/rdo/recurring-activities/${rule.id}/apply`, { method: 'POST', body: body() });
      setDone(res.applied || 0);
      onApplied?.();
    } catch (err) {
      setError(err.message || 'Não foi possível aplicar a atividade.');
    } finally {
      setBusy(false);
    }
  };

  const count = preview?.apply?.length || 0;

  return (
    <div className="fixed inset-0 z-[80] bg-black/60 flex items-center justify-center p-3 sm:p-5" role="dialog" aria-modal="true" aria-labelledby="apply-recurring-title">
      <div className="bg-white w-full max-w-xl max-h-[92vh] rounded-2xl shadow-2xl border border-slate-200 overflow-hidden flex flex-col">
        <div className="flex items-start justify-between gap-3 px-5 py-4 border-b border-slate-200">
          <div className="min-w-0">
            <h3 id="apply-recurring-title" className="font-bold text-slate-900 break-words">Aplicar “{rule.activity}” em folhas existentes</h3>
            <p className="text-xs text-slate-500 mt-0.5">Nenhuma folha nova é criada. Você confere a prévia antes de gravar.</p>
          </div>
          <button type="button" onClick={onClose} className="p-2 rounded-lg text-slate-500 hover:bg-slate-100" aria-label="Fechar"><X className="w-5 h-5" /></button>
        </div>
        <div className="overflow-y-auto p-5 space-y-4">
          {done !== null ? (
            <div role="status" className="rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-900">
              Atividade aplicada em <strong>{done}</strong> {done === 1 ? 'folha' : 'folhas'}. Cada folha registrou a mudança no histórico.
            </div>
          ) : (
            <>
              <div className="grid grid-cols-2 gap-3">
                <label className="text-xs font-semibold text-slate-700">De<input type="date" value={from} onChange={(e) => setFrom(e.target.value)} className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 font-normal" /></label>
                <label className="text-xs font-semibold text-slate-700">Até<input type="date" value={to} onChange={(e) => setTo(e.target.value)} className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 font-normal" /></label>
              </div>
              <fieldset className="space-y-2">
                <legend className="text-xs font-bold uppercase tracking-wide text-slate-600 mb-1">Como a atividade entra nas folhas</legend>
                <label className={`flex items-start gap-2 rounded-lg border p-3 text-xs ${mode === 'include' ? 'border-violet-400 bg-violet-50' : 'border-slate-200'}`}>
                  <input type="radio" name="apply-mode" checked={mode === 'include'} onChange={() => setMode('include')} className="mt-0.5" />
                  <span><strong>Incluir direto em Serviços desenvolvidos</strong> (recomendado). A folha já fica pronta, sem abrir dia a dia.</span>
                </label>
                <label className={`flex items-start gap-2 rounded-lg border p-3 text-xs ${mode === 'suggest' ? 'border-violet-400 bg-violet-50' : 'border-slate-200'}`}>
                  <input type="radio" name="apply-mode" checked={mode === 'suggest'} onChange={() => setMode('suggest')} className="mt-0.5" />
                  <span><strong>Como sugestão pendente</strong>. Cada folha mostra Incluir ou Ignorar e só finaliza depois de decidir. Não vale para folhas finalizadas.</span>
                </label>
              </fieldset>
              {mode === 'include' && canApplyToFinal && (
                <label className="flex items-start gap-2 text-xs text-slate-700">
                  <input type="checkbox" checked={includeFinal} onChange={(e) => setIncludeFinal(e.target.checked)} className="mt-0.5" />
                  <span><strong>Incluir folhas finalizadas.</strong> A folha continua finalizada e o histórico registra quem aplicou e quando.</span>
                </label>
              )}
              {error && <div role="alert" className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800">{error}</div>}
              {preview && (
                <section className="space-y-2" aria-live="polite">
                  <h4 className="text-xs font-bold uppercase tracking-wide text-slate-600">Prévia</h4>
                  <div className="rounded-lg border border-slate-200 divide-y divide-slate-200 text-xs">
                    {PREVIEW_ROWS.filter((row) => row.key === 'apply' || (preview[row.key] || []).length > 0).map((row) => (
                      <div key={row.key} className="flex items-center justify-between gap-3 px-3 py-2">
                        <span className={row.tone}>{row.label}</span>
                        <span className="font-mono font-bold tabular-nums">{(preview[row.key] || []).length}</span>
                      </div>
                    ))}
                  </div>
                  {count > 0 && (
                    <details className="text-xs text-slate-600">
                      <summary className="cursor-pointer">{count === 1 ? "Ver a data" : `Ver as ${count} datas`}</summary>
                      <p className="mt-1 leading-relaxed">{preview.apply.map((r) => brDate(r.rdo_date)).join(' · ')}</p>
                    </details>
                  )}
                </section>
              )}
            </>
          )}
        </div>
        <div className="flex flex-wrap justify-end gap-2 px-5 py-3 border-t border-slate-200 bg-slate-50">
          <button type="button" onClick={onClose} className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-semibold text-slate-600">{done !== null ? 'Fechar' : 'Cancelar'}</button>
          {done === null && (
            <button type="button" onClick={apply} disabled={busy || count === 0} className="rounded-lg bg-violet-700 px-4 py-2 text-xs font-bold text-white hover:bg-violet-800 disabled:opacity-50">
              {busy ? 'Aplicando…' : `Aplicar em ${count} ${count === 1 ? 'folha' : 'folhas'}`}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

export default function RecurringRdoActivitiesModal({ projectId, projectLabel, canApplyToFinal = false, onClose, onChanged }) {
  const [items, setItems] = useState([]);
  const [form, setForm] = useState(emptyForm);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [applyRule, setApplyRule] = useState(null);

  const loadItems = useCallback(async () => {
    setLoading(true);
    try {
      const rows = await apiRequest(`/api/rdo/recurring-activities?projectId=${projectId}`);
      setItems(rows || []);
      setError('');
    } catch (err) {
      setError(err.message || 'Não foi possível carregar as atividades recorrentes.');
    } finally {
      setLoading(false);
    }
  }, [projectId]);

  useEffect(() => { loadItems(); }, [loadItems]);

  const toggleDay = (day) => {
    setForm((current) => ({
      ...current,
      days_of_week: current.days_of_week.includes(day)
        ? current.days_of_week.filter((value) => value !== day)
        : [...current.days_of_week, day].sort((a, b) => a - b)
    }));
  };

  const save = async (event) => {
    event.preventDefault();
    setError('');
    if (!form.activity.trim()) return setError('Informe o nome da atividade.');
    if (!form.days_of_week.length && !form.applies_to_holidays) {
      return setError('Selecione ao menos um dia da semana ou a opção de feriados nacionais.');
    }
    setSaving(true);
    try {
      const method = form.id ? 'PUT' : 'POST';
      const endpoint = form.id
        ? `/api/rdo/recurring-activities/${form.id}`
        : '/api/rdo/recurring-activities';
      const saved = await apiRequest(endpoint, {
        method,
        body: JSON.stringify({
          project_id: Number(projectId),
          activity: form.activity.trim(),
          days_of_week: form.days_of_week,
          applies_to_holidays: form.applies_to_holidays,
          valid_from: form.valid_from,
          valid_to: form.valid_to,
          active: form.active
        })
      });
      const wantsApply = form.apply_existing;
      setForm(emptyForm());
      await loadItems();
      onChanged?.();
      if (wantsApply && saved?.id) setApplyRule(saved);
    } catch (err) {
      setError(err.message || 'Não foi possível salvar a atividade.');
    } finally {
      setSaving(false);
    }
  };

  const remove = async (item) => {
    if (!confirm(`Excluir a atividade recorrente “${item.activity}”? As folhas já criadas não serão alteradas.`)) return;
    setError('');
    try {
      await apiRequest(`/api/rdo/recurring-activities/${item.id}`, { method: 'DELETE' });
      if (form.id === item.id) setForm(emptyForm());
      await loadItems();
      onChanged?.();
    } catch (err) {
      setError(err.message || 'Não foi possível excluir a atividade.');
    }
  };

  const edit = (item) => setForm({
    id: item.id,
    activity: item.activity,
    days_of_week: item.days_of_week || [],
    applies_to_holidays: Boolean(item.applies_to_holidays),
    valid_from: item.valid_from || '',
    valid_to: item.valid_to || '',
    active: Boolean(item.active),
    apply_existing: false
  });

  const scheduleLabel = (item) => {
    const days = (item.days_of_week || []).map((day) => WEEKDAYS.find((value) => value.value === day)?.label).filter(Boolean);
    if (item.applies_to_holidays) days.push('Feriados nacionais');
    return days.join(', ') || 'Sem dias selecionados';
  };

  return (
    <div className="fixed inset-0 z-[70] bg-black/60 backdrop-blur-xs flex items-center justify-center p-3 sm:p-5" role="dialog" aria-modal="true" aria-labelledby="recurring-rdo-title">
      <div className="bg-white w-full max-w-3xl max-h-[92vh] rounded-2xl shadow-2xl border border-slate-200 overflow-hidden flex flex-col">
        <div className="flex items-center justify-between gap-3 px-5 py-4 border-b border-slate-200">
          <div className="min-w-0">
            <h3 id="recurring-rdo-title" className="font-bold text-slate-900">Atividades recorrentes do RDO</h3>
            <p className="text-xs text-slate-500 mt-0.5 truncate">{projectLabel} · sugestões para os dias aplicáveis</p>
          </div>
          <button type="button" onClick={onClose} className="p-2 rounded-lg text-slate-500 hover:bg-slate-100" aria-label="Fechar">
            <X className="w-5 h-5" />
          </button>
        </div>
        <div className="overflow-y-auto p-5 space-y-5">
          <div className="rounded-xl border border-sky-200 bg-sky-50 p-3 text-xs text-sky-900">
            Cadastre serviços que devem ser lembrados em dias específicos, como vigilância aos domingos e feriados. Em folhas novas eles aparecem como <strong>sugestões pendentes</strong>, não como trabalho confirmado. Para folhas que já existem, use <strong>Aplicar em folhas existentes</strong> em cada regra.
          </div>
          {error && <div role="alert" className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800">{error}</div>}
          <section className="space-y-2">
            <h4 className="text-xs font-bold uppercase tracking-wide text-slate-600 flex items-center gap-2"><CalendarDays className="w-4 h-4" /> Regras cadastradas</h4>
            {loading ? <p className="text-xs text-slate-500">Carregando…</p> : items.length === 0 ? (
              <p className="text-xs text-slate-500 rounded-lg border border-dashed border-slate-300 p-3">Ainda não há atividades recorrentes nesta obra.</p>
            ) : (
              <div className="space-y-2">
                {items.map((item) => (
                  <div key={item.id} className={`rounded-xl border p-3 flex flex-col sm:flex-row sm:items-center gap-3 ${item.active ? 'border-slate-200 bg-white' : 'border-slate-100 bg-slate-50 opacity-70'}`}>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="font-semibold text-sm text-slate-900 break-words">{item.activity}</span>
                        {!item.active && <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-200 text-slate-600">Inativa</span>}
                      </div>
                      <p className="text-xs text-slate-500 mt-1">{scheduleLabel(item)}{item.valid_from || item.valid_to ? ` · ${item.valid_from || 'sem início'} a ${item.valid_to || 'sem término'}` : ''}</p>
                    </div>
                    <div className="flex items-center gap-1 self-end sm:self-auto">
                      {item.active && (
                        <button type="button" onClick={() => setApplyRule(item)} className="inline-flex items-center gap-1.5 rounded-lg border border-violet-200 bg-violet-50 px-2.5 py-1.5 text-xs font-bold text-violet-800 hover:bg-violet-100">
                          <CopyCheck className="w-4 h-4" /> Aplicar em folhas existentes
                        </button>
                      )}
                      <button type="button" onClick={() => edit(item)} className="p-2 rounded-lg text-slate-600 hover:bg-slate-100" aria-label={`Editar ${item.activity}`}><Pencil className="w-4 h-4" /></button>
                      <button type="button" onClick={() => remove(item)} className="p-2 rounded-lg text-rose-600 hover:bg-rose-50" aria-label={`Excluir ${item.activity}`}><Trash2 className="w-4 h-4" /></button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
          <form onSubmit={save} className="border-t border-slate-200 pt-4 space-y-4">
            <h4 className="text-sm font-bold text-slate-900">{form.id ? 'Editar atividade' : 'Cadastrar atividade'}</h4>
            <div>
              <label htmlFor="recurring-activity-name" className="block text-xs font-semibold text-slate-700 mb-1">Nome/descrição do serviço</label>
              <input id="recurring-activity-name" maxLength={160} required value={form.activity} onChange={(e) => setForm({ ...form, activity: e.target.value })} placeholder="Ex.: Vigilância patrimonial da obra" className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
            </div>
            <div>
              <span className="block text-xs font-semibold text-slate-700 mb-2">Aplicar nos dias da semana</span>
              <div className="flex flex-wrap gap-2">
                {WEEKDAYS.map((day) => {
                  const selected = form.days_of_week.includes(day.value);
                  return <button key={day.value} type="button" onClick={() => toggleDay(day.value)} aria-pressed={selected} className={`rounded-lg border px-3 py-1.5 text-xs font-semibold ${selected ? 'bg-emerald-700 text-white border-emerald-700' : 'bg-white text-slate-600 border-slate-300 hover:bg-slate-50'}`}>{day.label}</button>;
                })}
              </div>
            </div>
            <label className="flex items-start gap-2 text-xs text-slate-700">
              <input type="checkbox" checked={form.applies_to_holidays} onChange={(e) => setForm({ ...form, applies_to_holidays: e.target.checked })} className="mt-0.5 rounded border-slate-300 text-emerald-700" />
              <span>Aplicar também nos feriados nacionais reconhecidos pelo sistema (inclui Sexta-feira Santa).</span>
            </label>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <label className="text-xs font-semibold text-slate-700">Vigente a partir de (opcional)<input type="date" value={form.valid_from} onChange={(e) => setForm({ ...form, valid_from: e.target.value })} className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 font-normal" /></label>
              <label className="text-xs font-semibold text-slate-700">Vigente até (opcional)<input type="date" value={form.valid_to} onChange={(e) => setForm({ ...form, valid_to: e.target.value })} className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 font-normal" /></label>
            </div>
            <label className="flex items-center gap-2 text-xs text-slate-700"><input type="checkbox" checked={form.active} onChange={(e) => setForm({ ...form, active: e.target.checked })} className="rounded border-slate-300 text-emerald-700" />Regra ativa</label>
            {form.active && (
              <label className="flex items-start gap-2 text-xs text-slate-700">
                <input type="checkbox" checked={form.apply_existing} onChange={(e) => setForm({ ...form, apply_existing: e.target.checked })} className="mt-0.5 rounded border-slate-300 text-violet-700" />
                <span><strong>Aplicar também nas folhas já existentes dentro da vigência.</strong> Ao salvar, abre a prévia antes de gravar.</span>
              </label>
            )}
            <div className="flex flex-wrap justify-end gap-2">
              {form.id && <button type="button" onClick={() => setForm(emptyForm())} className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-semibold text-slate-600">Cancelar edição</button>}
              <button type="submit" disabled={saving} className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-700 px-4 py-2 text-xs font-bold text-white hover:bg-emerald-800 disabled:opacity-50">{form.id ? <Check className="w-4 h-4" /> : <Plus className="w-4 h-4" />}{saving ? 'Salvando…' : form.id ? 'Salvar alterações' : 'Adicionar atividade'}</button>
            </div>
          </form>
        </div>
      </div>
      {applyRule && (
        <ApplyToExistingDialog
          rule={applyRule}
          canApplyToFinal={canApplyToFinal}
          onClose={() => setApplyRule(null)}
          onApplied={() => { loadItems(); onChanged?.(); }}
        />
      )}
    </div>
  );
}
