import { describe, it, expect } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { initialLoadState, startLoad, finishLoad, failLoad, isFirstLoad, isRefreshing } from '../lib/loadState';
import { useLoadState } from '../lib/useLoadState';
import { countRdos, finalOfTotalLabel, draftLabel } from '../lib/rdoCounts';

const deferred = () => {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

describe('loadState', () => {
  it('pendente, vazio, zero e erro são estados diferentes', () => {
    const loading = startLoad(initialLoadState, 'obra-1', 1);
    expect(isFirstLoad(loading)).toBe(true);
    expect(loading.data).toBeNull();

    const empty = finishLoad(loading, 1, []);
    const zero = finishLoad(loading, 1, { total: 0 });
    const error = failLoad(loading, 1, new Error('HTTP 500'));

    expect(empty.status).toBe('ready');
    expect(empty.data).toEqual([]);
    expect(zero.status).toBe('ready');
    expect(zero.data).toEqual({ total: 0 });
    expect(error.status).toBe('error');
    expect(error.data).toBeNull();
    expect(error.error).toBe('HTTP 500');
  });

  it('atualização da mesma seleção mantém os dados anteriores e marca como atualizando', () => {
    const ready = finishLoad(startLoad(initialLoadState, 'obra-1', 1), 1, { total: 5 });
    const refresh = startLoad(ready, 'obra-1', 2);
    expect(isRefreshing(refresh)).toBe(true);
    expect(refresh.data).toEqual({ total: 5 });
  });

  it('trocar de obra descarta os dados da obra anterior', () => {
    const ready = finishLoad(startLoad(initialLoadState, 'obra-1', 1), 1, { total: 5 });
    const other = startLoad(ready, 'obra-2', 2);
    expect(other.data).toBeNull();
    expect(isFirstLoad(other)).toBe(true);
  });

  it('resposta atrasada de uma requisição anterior é ignorada', () => {
    const first = startLoad(initialLoadState, 'obra-1', 1);
    const second = startLoad(first, 'obra-2', 2);
    expect(finishLoad(second, 1, { total: 99 })).toBe(second);
    expect(failLoad(second, 1, new Error('x'))).toBe(second);
  });
});

describe('useLoadState', () => {
  it('ao trocar de obra, a resposta lenta da obra anterior não sobrescreve a nova', async () => {
    const { result } = renderHook(() => useLoadState());
    const slowA = deferred();
    const fastB = deferred();

    let pA;
    let pB;
    act(() => {
      pA = result.current[1]('A', () => slowA.promise);
    });
    act(() => {
      pB = result.current[1]('B', () => fastB.promise);
    });
    await act(async () => {
      fastB.resolve({ obra: 'B', total: 2 });
      await pB;
    });
    await act(async () => {
      slowA.resolve({ obra: 'A', total: 7 });
      await pA;
    });
    const [state] = result.current;
    expect(state.key).toBe('B');
    expect(state.status).toBe('ready');
    expect(state.data).toEqual({ obra: 'B', total: 2 });
  });

  it('falha da API vira estado de erro, não lista vazia', async () => {
    const { result } = renderHook(() => useLoadState());
    await act(async () => {
      await result.current[1]('A', () => Promise.reject(new Error('Erro HTTP 502')));
    });
    expect(result.current[0].status).toBe('error');
    expect(result.current[0].data).toBeNull();
    expect(result.current[0].error).toBe('Erro HTTP 502');
  });
});

describe('rdoCounts', () => {
  const list = [
    { rdo_date: '2026-10-31', status: 'final' },
    { rdo_date: '2026-11-01', status: 'final' },
    { rdo_date: '2026-11-02', status: 'draft' },
    { rdo_date: '2026-11-03', status: 'draft' },
    { rdo_date: '2026-12-01', status: 'final' }
  ];

  it('conta finalizadas e rascunhos só dentro do período', () => {
    const c = countRdos(list, { fromDate: '2026-11-01', toDate: '2026-11-30' });
    expect(c).toEqual({ total: 3, finalCount: 1, draftCount: 2 });
    expect(finalOfTotalLabel(c)).toBe('1 finalizada de 3 folhas');
    expect(draftLabel(c)).toBe('2 em rascunho');
  });

  it('sem período conta todas as datas, como o painel', () => {
    expect(countRdos(list)).toEqual({ total: 5, finalCount: 3, draftCount: 2 });
  });

  it('qualquer status diferente de final conta como rascunho (mesma regra do servidor)', () => {
    expect(countRdos([{ rdo_date: '2026-11-01', status: 'reaberto' }])).toEqual({ total: 1, finalCount: 0, draftCount: 1 });
  });
});
