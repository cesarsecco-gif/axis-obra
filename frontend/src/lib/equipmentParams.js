// Categorias e status operacionais de equipamentos (Configurações > Campos de Equipamentos).
import { useCallback, useEffect, useState } from 'react';
import { apiRequest } from '../api';

// Classes completas (o Tailwind só gera as classes que aparecem escritas no código).
export const COLOR_BADGE = {
  blue: 'bg-blue-100 text-blue-800 border-blue-300',
  sky: 'bg-sky-100 text-sky-800 border-sky-300',
  indigo: 'bg-indigo-100 text-indigo-800 border-indigo-300',
  emerald: 'bg-emerald-100 text-emerald-800 border-emerald-300',
  amber: 'bg-amber-100 text-amber-800 border-amber-300',
  orange: 'bg-orange-100 text-orange-800 border-orange-300',
  rose: 'bg-rose-100 text-rose-800 border-rose-300',
  purple: 'bg-purple-100 text-purple-800 border-purple-300',
  slate: 'bg-slate-100 text-slate-800 border-slate-300'
};

export const COLOR_OPTIONS = [
  ['blue', 'Azul'],
  ['sky', 'Azul Claro'],
  ['indigo', 'Índigo'],
  ['emerald', 'Verde'],
  ['amber', 'Amarelo / Âmbar'],
  ['orange', 'Laranja'],
  ['rose', 'Vermelho / Rosa'],
  ['purple', 'Roxo'],
  ['slate', 'Cinza']
];

// Como o sistema trata cada status no painel e no RDO.
export const BEHAVIORS = [
  { value: 'OPERACAO', label: 'Em operação', hint: 'Conta como em operação no painel e no custo diário; entra no RDO mesmo sem data de mobilização.' },
  { value: 'DISPONIVEL', label: 'Parado / disponível', hint: 'Na obra, mas parado. Entra no RDO só se tiver data de mobilização.' },
  { value: 'MANUTENCAO', label: 'Em manutenção', hint: 'Conta no cartão Em Manutenção e sai do RDO de hoje em diante.' },
  { value: 'INDISPONIVEL', label: 'Indisponível / bloqueado', hint: 'Sai do RDO de hoje em diante e dos alertas de manutenção.' }
];

export const behaviorLabel = (b) => (BEHAVIORS.find((x) => x.value === b) || {}).label || '—';

export const badgeClass = (color) => COLOR_BADGE[color] || COLOR_BADGE.slate;

// Nome curto da categoria (sem o parêntese de exemplos).
export const shortLabel = (label) => String(label || '').split(' (')[0];

// Carrega as duas listas. Devolve { categories, statuses, loading, error, reload }.
export function useEquipmentParams() {
  const [state, setState] = useState({ categories: [], statuses: [], loading: true, error: '' });
  const reload = useCallback(async () => {
    setState((s) => ({ ...s, loading: true, error: '' }));
    try {
      const rows = await apiRequest('/api/equipment-params');
      setState({
        categories: rows.filter((r) => r.group_key === 'CATEGORY'),
        statuses: rows.filter((r) => r.group_key === 'STATUS'),
        loading: false,
        error: ''
      });
    } catch (err) {
      setState((s) => ({ ...s, loading: false, error: err.message }));
    }
  }, []);
  useEffect(() => {
    reload();
  }, [reload]);
  return { ...state, reload };
}
