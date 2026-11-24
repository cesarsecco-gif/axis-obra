// Estado de uma carga de dados: diferencia carregando, carregado, vazio e erro.
// - status 'loading' sem data: primeira carga (mostrar skeleton, nunca zero).
// - status 'loading' com data: atualização (manter os dados anteriores e indicar "Atualizando").
// - status 'ready': dados recebidos (podem ser vazios ou zero; quem exibe decide).
// - status 'error': a busca falhou (nunca tratar como lista vazia).
// key identifica a seleção (obra, filtros). Dados de outra key não são reaproveitados,
// para não misturar a obra anterior com a nova. seq identifica a requisição: só a resposta
// da última requisição é aceita, então uma resposta atrasada nunca sobrescreve a mais nova.

export const initialLoadState = { status: 'loading', data: null, error: '', key: null, seq: 0 };

export function startLoad(prev, key, seq = (prev?.seq || 0) + 1) {
  const sameSelection = prev && prev.key === key;
  return {
    status: 'loading',
    data: sameSelection ? prev.data : null,
    error: '',
    key,
    seq
  };
}

export function finishLoad(prev, seq, data) {
  if (prev.seq !== seq) return prev;
  return { ...prev, status: 'ready', data, error: '' };
}

export function failLoad(prev, seq, error) {
  if (prev.seq !== seq) return prev;
  return {
    ...prev,
    status: 'error',
    error: (error && error.message) || String(error || 'Erro desconhecido')
  };
}

export const isFirstLoad = (state) => state.status === 'loading' && state.data == null;
export const isRefreshing = (state) => state.status === 'loading' && state.data != null;
