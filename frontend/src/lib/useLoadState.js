import { useCallback, useRef, useState } from 'react';
import { initialLoadState, startLoad, finishLoad, failLoad } from './loadState';

// Hook que executa uma busca e guarda o estado (carregando / pronto / erro) com a regra de
// loadState.js. run(key, fetcher) devolve os dados ou undefined em caso de falha.
export function useLoadState() {
  const [state, setState] = useState(initialLoadState);
  const seqRef = useRef(0);

  const run = useCallback(async (key, fetcher) => {
    const seq = ++seqRef.current;
    setState((prev) => startLoad(prev, key, seq));
    try {
      const data = await fetcher();
      setState((prev) => finishLoad(prev, seq, data));
      return data;
    } catch (err) {
      setState((prev) => failLoad(prev, seq, err));
      return undefined;
    }
  }, []);

  const reset = useCallback(() => {
    seqRef.current += 1;
    setState({ ...initialLoadState, seq: seqRef.current });
  }, []);

  return [state, run, reset];
}
