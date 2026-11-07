import React, { useEffect, useState } from 'react';
import { Sparkles, X } from 'lucide-react';
import { apiRequest } from '../api';

// Número da versão (v PR.fotos.rdo.ocorrencias.cadastros.geral, do versao.json), o mesmo sistema do AXIS Orçamento.
// Clique abre as novidades de cada atualização.
let versaoCache = null;

function formatarData(iso) {
  if (!iso) return '';
  return iso.split('-').reverse().join('/');
}

function NovidadesModal({ onClose }) {
  const [dados, setDados] = useState(null);
  const [erro, setErro] = useState('');

  useEffect(() => {
    apiRequest('/api/novidades')
      .then(setDados)
      .catch((e) => setErro(e.message));
  }, []);

  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-slate-950/70" onClick={onClose} />
      <div className="relative w-full max-w-lg bg-white rounded-2xl shadow-2xl p-5 text-slate-900">
        <div className="flex items-center justify-between mb-2">
          <h3 className="font-bold flex items-center gap-2">
            <Sparkles className="w-4 h-4 text-amber-600" /> Novidades{dados?.numero ? ` · v${dados.numero}` : ''}
          </h3>
          <button onClick={onClose} className="p-1 rounded text-slate-400 hover:text-slate-700" aria-label="Fechar">
            <X className="w-5 h-5" />
          </button>
        </div>
        <p className="text-xs text-slate-500 mb-3">
          v merge · Fotos · RDO e chuvas · Ocorrências · Cadastros · Geral. Cada casa conta quantas vezes o módulo já
          foi atualizado.
        </p>
        <div className="max-h-[60vh] overflow-y-auto space-y-3 pr-1">
          {erro && <p className="text-sm text-red-600">{erro}</p>}
          {!dados && !erro && <p className="text-sm text-slate-500">Carregando...</p>}
          {dados && dados.historico.length === 0 && <p className="text-sm text-slate-500">Sem histórico.</p>}
          {dados?.historico.map((h) => (
            <div key={h.pr} className="border-b border-slate-100 pb-3 last:border-0">
              <div className="text-sm">
                <b>v{h.numero}</b>{' '}
                <span className="text-xs text-slate-500">
                  PR #{h.pr} · {formatarData(h.data)}
                  {h.modulos_txt?.length ? ` · ${h.modulos_txt.join(', ')}` : ''}
                </span>
              </div>
              <ul className="list-disc pl-5 mt-1 text-sm text-slate-700 space-y-0.5">
                {(h.novidades || []).map((n, i) => (
                  <li key={i}>{n}</li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

export default function AppVersion() {
  const [versao, setVersao] = useState(versaoCache);
  const [aberto, setAberto] = useState(false);

  useEffect(() => {
    if (versaoCache) return;
    apiRequest('/api/versao')
      .then((v) => {
        versaoCache = v;
        setVersao(v);
      })
      .catch(() => {});
  }, []);

  if (!versao?.numero) return null;

  const iniciado = versao.iniciado_em ? new Date(versao.iniciado_em).toLocaleString('pt-BR') : '';
  return (
    <>
      <button
        type="button"
        onClick={() => setAberto(true)}
        className="block text-[10px] text-slate-400 hover:text-white hover:underline leading-tight mt-0.5 text-left"
        title={`Versão ${versao.numero} (merge · Fotos · RDO e chuvas · Ocorrências · Cadastros · Geral)${
          iniciado ? `\nNo ar desde ${iniciado}` : ''
        }${versao.commit ? `, commit ${versao.commit}` : ''}\nClique para ver as novidades`}
      >
        v{versao.numero}
      </button>
      {aberto && <NovidadesModal onClose={() => setAberto(false)} />}
    </>
  );
}
