// Controle de "última requisição": cada pedido recebe um bilhete; só o bilhete mais recente
// pode atualizar a tela. Evita que uma resposta antiga (de outra obra ou data) substitua a atual.
export function createLatestGate() {
  let seq = 0;
  let key = null;
  return {
    next(newKey) {
      seq += 1;
      key = newKey;
      return { seq, key: newKey };
    },
    isCurrent(ticket) {
      return Boolean(ticket) && ticket.seq === seq;
    },
    currentKey() {
      return key;
    }
  };
}
