import React, { useEffect, useState } from 'react';
import { Database, X, Trash2, Link2, Plus } from 'lucide-react';
import { projectOptionLabel, isGroup } from '../lib/projectTree';
import { apiRequest, formatDateBR } from '../api';
import { stationLabel } from './InmetImportModal';

const SINCE_START = '0000-01-01';

// Sugestões de estações automáticas do INMET no Paraná
const INMET_PRESETS = [
  { code: 'A835', name: 'INMET - A835 Maringá (PR)' },
  { code: 'A807', name: 'INMET - A807 Curitiba (PR)' },
  { code: 'B803', name: 'INMET - B803 Campina da Lagoa (PR)' },
  { code: 'A819', name: 'INMET - A819 Castro (PR)' },
  { code: 'A869', name: 'INMET - A869 Cidade Gaúcha (PR)' },
  { code: 'A876', name: 'INMET - A876 Clevelândia (PR)' },
  { code: 'B806', name: 'INMET - B806 Colombo (PR)' },
  { code: 'A849', name: 'INMET - A849 Diamante do Norte (PR)' },
  { code: 'A820', name: 'INMET - A820 Mal. Cândido Rondon (PR)' },
  { code: 'A855', name: 'INMET - A855 Planalto (PR)' },
  { code: 'A874', name: 'INMET - A874 São Mateus do Sul (PR)' }
];

const KIND_LABEL = { INMET: 'Estação INMET', OBRA: 'Pluviômetro da obra' };
const since = (d) => (!d || d === SINCE_START ? 'desde o início' : `desde ${formatDateBR(d)}`);

export default function RainStationsModal({ projects, selectedProjectId, canManage, canLink, onClose, onChanged }) {
  const [stations, setStations] = useState(null);
  const [projectId, setProjectId] = useState(selectedProjectId !== 'ALL' ? String(selectedProjectId) : String(projects[0]?.id || ''));
  const [links, setLinks] = useState([]);
  const [linkForm, setLinkForm] = useState({ station_id: '', valid_from: '' });
  const [newStation, setNewStation] = useState({ name: '', code: '', kind: 'INMET', city: '' });
  const [showNew, setShowNew] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const loadStations = () =>
    apiRequest('/api/rain-stations')
      .then(setStations)
      .catch((err) => setError(err.message));

  const loadLinks = (pid) => {
    if (!pid) return setLinks([]);
    apiRequest(`/api/rain-stations/project/${pid}`)
      .then(setLinks)
      .catch((err) => setError(err.message));
  };

  useEffect(() => {
    loadStations();
  }, []);
  useEffect(() => {
    loadLinks(projectId);
  }, [projectId]);

  const run = async (fn) => {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await fn();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const syncText = (r) => {
    const parts = [];
    if (r.created) parts.push(`${r.created} ${r.created === 1 ? 'dia recebido' : 'dias recebidos'}`);
    if (r.updated) parts.push(`${r.updated} ${r.updated === 1 ? 'dia atualizado' : 'dias atualizados'}`);
    if (r.removed) parts.push(`${r.removed} ${r.removed === 1 ? 'dia retirado' : 'dias retirados'}`);
    if (r.locked) parts.push(`${r.locked} em mês fechado sem mudança`);
    return parts.length ? `Chuva da obra atualizada: ${parts.join(', ')}.` : 'Vínculo salvo. Nenhum dia mudou.';
  };

  const addLink = () =>
    run(async () => {
      if (!linkForm.station_id) throw new Error('Escolha a base.');
      const r = await apiRequest(`/api/rain-stations/project/${projectId}`, { method: 'POST', body: JSON.stringify(linkForm) });
      setLinks(r.links);
      setLinkForm({ station_id: '', valid_from: '' });
      setNotice(syncText(r));
      await loadStations();
      onChanged();
    });

  const removeLink = (l) => {
    if (!window.confirm(`Tirar a base ${l.station_name} desta obra? Os dias que vieram dela e não foram ajustados à mão saem da obra (meses fechados não mudam).`)) return;
    return run(async () => {
      const r = await apiRequest(`/api/rain-stations/project/${projectId}/${l.id}`, { method: 'DELETE' });
      setLinks(r.links);
      setNotice(syncText(r));
      await loadStations();
      onChanged();
    });
  };

  const createStation = () =>
    run(async () => {
      if (!newStation.name.trim()) throw new Error('Informe o nome da base.');
      await apiRequest('/api/rain-stations', { method: 'POST', body: JSON.stringify(newStation) });
      setNewStation({ name: '', code: '', kind: 'INMET', city: '' });
      setShowNew(false);
      setNotice('Base cadastrada.');
      await loadStations();
    });

  const deleteStation = (s) => {
    if (!window.confirm(`Excluir a base ${s.name} e os ${s.days} dias gravados nela?`)) return;
    return run(async () => {
      await apiRequest(`/api/rain-stations/${s.id}`, { method: 'DELETE' });
      setNotice(`Base ${s.name} excluída.`);
      await loadStations();
    });
  };

  const project = projects.find((p) => String(p.id) === String(projectId));

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/65 backdrop-blur-xs flex items-center justify-center p-4 overflow-y-auto">
      <div className="bg-white rounded-2xl max-w-3xl w-full p-6 shadow-xl border border-slate-200 my-8 max-h-[92vh] flex flex-col">
        <div className="flex items-start justify-between gap-3 pb-3 border-b border-slate-200 shrink-0">
          <div className="flex items-start gap-2.5">
            <div className="p-2 rounded-lg bg-sky-100 text-sky-700">
              <Database className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-lg font-bold text-slate-900">Bases pluviométricas</h3>
              <p className="text-xs text-slate-500">
                Uma base é uma estação do INMET ou um pluviômetro do canteiro. Várias obras podem usar a mesma base.
              </p>
            </div>
          </div>
          <button type="button" onClick={onClose} className="text-slate-400 hover:text-slate-600" aria-label="Fechar">
            <X className="w-5 h-5" />
          </button>
        </div>

        {error && (
          <div role="alert" className="mt-3 p-3 rounded-lg bg-rose-50 border border-rose-200 text-rose-700 text-xs font-medium shrink-0">
            {error}
          </div>
        )}
        {notice && (
          <div className="mt-3 p-3 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs font-medium shrink-0">{notice}</div>
        )}

        <div className="mt-4 space-y-5 overflow-y-auto flex-1 pr-1">
          {/* Base de chuva da obra */}
          <section className="space-y-2">
            <h4 className="text-sm font-bold text-slate-900 flex items-center gap-1.5">
              <Link2 className="w-4 h-4 text-sky-600" /> Base de chuva da obra
            </h4>
            <select
              aria-label="Obra"
              value={projectId}
              onChange={(e) => setProjectId(e.target.value)}
              className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm bg-white font-medium"
            >
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {projectOptionLabel(p)}
                </option>
              ))}
            </select>
            {isGroup(project) && (
              <p className="text-xs text-sky-800 bg-sky-50 border border-sky-200 rounded-lg px-3 py-2">
                A base da obra principal vale para todas as sub-obras que não têm base própria. Impacto na obra, horas perdidas
                e observações continuam sendo lançados em cada sub-obra.
              </p>
            )}
            {links.length > 0 && links[0].from_parent && (
              <p className="text-xs text-sky-800 bg-sky-50 border border-sky-200 rounded-lg px-3 py-2">
                Esta sub-obra usa a base da obra principal. Para trocar a base de todas as sub-obras, escolha a principal acima;
                para usar outra base só nesta sub-obra, escolha a base abaixo.
              </p>
            )}
            {links.length === 0 ? (
              <p className="text-xs text-slate-500">
                {project?.code || 'Esta obra'} ainda não usa nenhuma base. No primeiro lançamento manual, o sistema cria o pluviômetro da obra.
              </p>
            ) : (
              <ul className="divide-y divide-slate-200 border border-slate-200 rounded-xl">
                {links.map((l) => (
                  <li key={l.id} className="flex items-center gap-2 px-3 py-2 text-sm">
                    <div className="min-w-0">
                      <div className="font-semibold text-slate-900">{l.station_name}</div>
                      <div className="text-xs text-slate-500">
                        {since(l.valid_from)}
                        {l.valid_to ? ` até ${formatDateBR(l.valid_to)} (exclusive)` : ''} · {KIND_LABEL[l.station_kind] || l.station_kind}
                      </div>
                    </div>
                    {canLink && !l.from_parent && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => removeLink(l)}
                        className="ml-auto p-1.5 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-lg"
                        title="Tirar este vínculo"
                        aria-label={`Tirar vínculo com ${l.station_name}`}
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            )}
            {canLink && (
              <div className="grid grid-cols-1 sm:grid-cols-[1fr_auto_auto] gap-2 items-end">
                <div>
                  <label htmlFor="link-station" className="block text-[11px] font-bold text-slate-600 mb-1">
                    {links.length && links[0].from_parent ? 'Usar base própria nesta sub-obra' : links.length ? 'Trocar para a base' : 'Usar a base'}
                  </label>
                  <select
                    id="link-station"
                    value={linkForm.station_id}
                    onChange={(e) => setLinkForm({ ...linkForm, station_id: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm bg-white"
                  >
                    <option value="">Selecione...</option>
                    {(stations || []).map((s) => (
                      <option key={s.id} value={s.id}>
                        {stationLabel(s)}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label htmlFor="link-from" className="block text-[11px] font-bold text-slate-600 mb-1">
                    A partir de (vazio = desde o início)
                  </label>
                  <input
                    id="link-from"
                    type="date"
                    value={linkForm.valid_from}
                    onChange={(e) => setLinkForm({ ...linkForm, valid_from: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm bg-white"
                  />
                </div>
                <button
                  type="button"
                  disabled={busy || !projectId}
                  onClick={addLink}
                  className="px-4 py-2 rounded-lg bg-sky-600 hover:bg-sky-700 text-white font-bold text-sm disabled:opacity-50"
                >
                  Vincular
                </button>
              </div>
            )}
            <p className="text-[11px] text-slate-500">
              A troca vale a partir da data escolhida, para não mudar meses já emitidos. Dias que a obra ajustou à mão continuam como estão.
            </p>
          </section>

          {/* Bases cadastradas */}
          <section className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <h4 className="text-sm font-bold text-slate-900">Bases cadastradas</h4>
              {canManage && !showNew && (
                <button type="button" onClick={() => setShowNew(true)} className="inline-flex items-center gap-1 text-xs font-bold text-sky-700">
                  <Plus className="w-3.5 h-3.5" /> Nova base
                </button>
              )}
            </div>

            {showNew && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 p-3 bg-slate-50 border border-slate-200 rounded-xl">
                <div className="sm:col-span-2">
                  <label htmlFor="ns-name" className="block text-[11px] font-bold text-slate-600 mb-1">Nome</label>
                  <input
                    id="ns-name"
                    list="inmet-presets"
                    value={newStation.name}
                    onChange={(e) => {
                      const preset = INMET_PRESETS.find((p) => p.name === e.target.value);
                      setNewStation({ ...newStation, name: e.target.value, code: preset ? preset.code : newStation.code });
                    }}
                    placeholder="Ex.: INMET - A835 Maringá (PR) ou Pluviômetro km 12"
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm bg-white"
                  />
                  <datalist id="inmet-presets">
                    {INMET_PRESETS.map((p) => (
                      <option key={p.code} value={p.name} />
                    ))}
                  </datalist>
                </div>
                <div>
                  <label htmlFor="ns-kind" className="block text-[11px] font-bold text-slate-600 mb-1">Tipo</label>
                  <select
                    id="ns-kind"
                    value={newStation.kind}
                    onChange={(e) => setNewStation({ ...newStation, kind: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm bg-white"
                  >
                    <option value="INMET">Estação INMET</option>
                    <option value="OBRA">Pluviômetro da obra</option>
                  </select>
                </div>
                <div>
                  <label htmlFor="ns-code" className="block text-[11px] font-bold text-slate-600 mb-1">Código da estação</label>
                  <input
                    id="ns-code"
                    value={newStation.code}
                    onChange={(e) => setNewStation({ ...newStation, code: e.target.value.toUpperCase() })}
                    placeholder="Ex.: A835"
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm bg-white"
                  />
                </div>
                <div className="sm:col-span-2 flex justify-end gap-2">
                  <button type="button" onClick={() => setShowNew(false)} className="px-3 py-1.5 rounded-lg border border-slate-300 text-sm">
                    Cancelar
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={createStation}
                    className="px-4 py-1.5 rounded-lg bg-sky-600 text-white font-bold text-sm disabled:opacity-50"
                  >
                    Cadastrar base
                  </button>
                </div>
              </div>
            )}

            {stations === null ? (
              <div className="h-24 rounded-xl bg-slate-100 animate-pulse" />
            ) : stations.length === 0 ? (
              <p className="text-xs text-slate-500">Nenhuma base cadastrada ainda.</p>
            ) : (
              <div className="overflow-x-auto border border-slate-200 rounded-xl">
                <table className="w-full text-xs border-collapse">
                  <thead className="bg-slate-100">
                    <tr>
                      <th className="py-2 px-3 text-left">Base</th>
                      <th className="py-2 px-3 text-left">Tipo</th>
                      <th className="py-2 px-3 text-left">Dados até</th>
                      <th className="py-2 px-3 text-left">Obras que usam</th>
                      {canManage && <th className="py-2 px-3" />}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {stations.map((s) => (
                      <tr key={s.id}>
                        <td className="py-2 px-3 font-semibold text-slate-900">{stationLabel(s)}</td>
                        <td className="py-2 px-3 whitespace-nowrap">{KIND_LABEL[s.kind] || s.kind}</td>
                        <td className="py-2 px-3 whitespace-nowrap">{s.last_date ? `${formatDateBR(s.last_date)} (${s.days} dias)` : 'sem dados'}</td>
                        <td className="py-2 px-3">
                          {s.links.length
                            ? s.links.map((l) => `${l.project_code}${l.valid_from !== SINCE_START ? ` (${since(l.valid_from)})` : ''}`).join(' · ')
                            : s.links_total
                              ? `${s.links_total} obra(s)`
                              : '—'}
                        </td>
                        {canManage && (
                          <td className="py-2 px-3 text-right">
                            {s.links_total === 0 && (
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => deleteStation(s)}
                                className="p-1 text-slate-400 hover:text-rose-600"
                                aria-label={`Excluir base ${s.name}`}
                                title="Excluir base (sem obras vinculadas)"
                              >
                                <Trash2 className="w-4 h-4" />
                              </button>
                            )}
                          </td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>

        <div className="flex justify-end pt-4 border-t border-slate-200 shrink-0">
          <button type="button" onClick={onClose} className="px-4 py-2 rounded-lg border border-slate-300 text-slate-700 text-sm font-medium hover:bg-slate-50">
            Fechar
          </button>
        </div>
      </div>
    </div>
  );
}
