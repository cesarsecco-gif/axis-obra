import React, { useCallback, useEffect, useState } from 'react';
import { CalendarDays, Check, Pencil, Plus, Trash2, X } from 'lucide-react';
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
  active: true
});

export default function RecurringRdoActivitiesModal({ projectId, projectLabel, onClose, onChanged }) {
  const [items, setItems] = useState([]);
  const [form, setForm] = useState(emptyForm);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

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
      await apiRequest(endpoint, {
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
      setForm(emptyForm());
      await loadItems();
      onChanged?.();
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
    active: Boolean(item.active)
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
            Cadastre serviços que devem ser lembrados em dias específicos, como vigilância aos domingos e feriados. Ao gerar folhas, eles aparecem como <strong>sugestões pendentes</strong>, não como trabalho confirmado. As regras aplicam-se somente a novas folhas; não alteram RDOs existentes.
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
            <div className="flex flex-wrap justify-end gap-2">
              {form.id && <button type="button" onClick={() => setForm(emptyForm())} className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-semibold text-slate-600">Cancelar edição</button>}
              <button type="submit" disabled={saving} className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-700 px-4 py-2 text-xs font-bold text-white hover:bg-emerald-800 disabled:opacity-50">{form.id ? <Check className="w-4 h-4" /> : <Plus className="w-4 h-4" />}{saving ? 'Salvando…' : form.id ? 'Salvar alterações' : 'Adicionar atividade'}</button>
            </div>
          </form>
        </div>
      </div>
    </div>
  );
}
