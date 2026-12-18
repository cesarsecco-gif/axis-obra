import React, { useEffect, useMemo, useState } from 'react';
import { apiRequest, formatDateBR } from '../api';
import {
  allowedSources,
  sources,
  presets,
  defaults,
  bounds,
  record,
  filterRecords,
  buildReport,
} from '../lib/reportCenter';
import { localDate } from '../lib/occurrenceReport';
import { pdfFile, wordFile, excelFile } from '../lib/reportFiles';

const fields = 'w-full mt-1 block border border-slate-300 rounded-lg bg-white px-3 py-2 text-sm font-normal';
const panel = 'p-4 bg-white border rounded-xl space-y-3 min-w-0';
const button = 'px-3 py-2 font-semibold rounded-lg bg-slate-100 hover:bg-slate-200 disabled:opacity-40';
const groups = {
  module: 'Módulo',
  project: 'Obra',
  status: 'Situação ou etapa',
  responsible: 'Responsável ou autor',
};
const ranges = {
  all: 'Todo o período',
  7: 'Últimos 7 dias',
  30: 'Últimos 30 dias',
  month: 'Este mês',
  previous: 'Mês anterior',
  custom: 'Personalizado',
};
const exporters = { pdf: pdfFile, docx: wordFile, xlsx: excelFile };
const toggle = (list, value) => (list.includes(value) ? list.filter((x) => x !== value) : [...list, value]);
function read(key) {
  try {
    return JSON.parse(localStorage.getItem(key) || '[]');
  } catch {
    return [];
  }
}

export default function ReportCenter({ user, projects, projectId }) {
  const allowed = allowedSources(user);
  const scope = projects.filter((p) => projectId === 'ALL' || String(p.id) === String(projectId));
  const storage = 'axis:reports:' + user.id;
  const [templates, setTemplates] = useState(() => read(storage));
  const [history, setHistory] = useState(() => read(storage + ':history'));
  const [config, setConfig] = useState({ ...defaults, modules: [allowed[0]] });
  const [chosen, setChosen] = useState(null);
  const [rows, setRows] = useState([]);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [retry, setRetry] = useState(0);
  const [query, setQuery] = useState('');
  const [excluded, setExcluded] = useState([]);
  const [hidden, setHidden] = useState([]);
  const [preview, setPreview] = useState('');
  const [limit, setLimit] = useState(30);
  const ids = scope.map((p) => String(p.id)).filter((id) => !chosen || chosen.includes(id));
  const modules = config.modules.filter((k) => allowed.includes(k));
  const signature = modules.join(',');
  const update = (patch) => setConfig((prev) => ({ ...prev, ...patch }));
  const dates = bounds(config);
  const invalid = dates[0] && dates[1] && dates[0] > dates[1];
  const matches = useMemo(
    () => filterRecords(rows, config, ids, query, dates),
    [rows, config, ids.join(','), query, dates.join()],
  );
  const excludedKeys = useMemo(() => new Set(excluded), [excluded]);
  const selected = matches.filter((r) => !excludedKeys.has(r.key));
  const hasPhotos = selected.some((r) => r.images.length);
  const blocked =
    loading ||
    busy ||
    error ||
    invalid ||
    !selected.length ||
    !(config.details || config.chart || config.summary);
  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    const request = (path) => apiRequest(path, { signal: controller.signal });
    setLoading(true);
    setError('');
    setRows([]);
    async function load() {
      const resolved = new Set(['RESOLVIDA', 'CONCLUIDA', 'ATENDIDA', 'FECHADA']);
      if (modules.includes('OCCURRENCES')) {
        const params = await request('/api/occurrence-params?group=STATUS');
        params.filter((p) => p.is_resolved).forEach((p) => resolved.add(p.code));
      }
      const result = await Promise.all(
        modules.map(async (key) => {
          const data = await request(
            '/api/' + sources[key][1] + '?projectId=' + encodeURIComponent(projectId),
          );
          return data.map((row) => record(key, row, resolved));
        }),
      );
      if (active) setRows(result.flat());
    }
    load()
      .catch((e) => {
        if (active) setError(e.message);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, [signature, projectId, retry]);
  useEffect(
    () => () => {
      if (preview) URL.revokeObjectURL(preview);
    },
    [preview],
  );

  function apply(template) {
    setConfig({
      ...defaults,
      ...template,
      title: template.title || template.name,
      modules: template.modules.filter((k) => allowed.includes(k)),
    });
    setExcluded([]);
    setHidden([]);
    setQuery('');
    setNotice('');
    setLimit(30);
  }
  function persist(items, isHistory = false) {
    try {
      localStorage.setItem(storage + (isHistory ? ':history' : ''), JSON.stringify(items));
      if (isHistory) setHistory(items);
      else {
        setTemplates(items);
        setNotice('Modelos atualizados neste navegador.');
      }
    } catch {
      setNotice('Não foi possível salvar neste navegador.');
    }
  }
  async function generate(type) {
    if (blocked) return;
    setBusy(true);
    setNotice('');
    try {
      const report = buildReport(
        selected,
        { ...config, groupTitle: 'Registros por ' + groups[config.group].toLowerCase() },
        dates,
        new Set(hidden),
      );
      const blob = await exporters[type === 'preview' ? 'pdf' : type](report);
      const url = URL.createObjectURL(blob);
      if (type === 'preview') {
        setPreview(url);
        return;
      }
      const link = document.createElement('a');
      link.href = url;
      link.download =
        'AXIS-' + localDate(new Date()) + '-' + config.title.replace(/[^\p{L}\d_-]+/gu, '-') + '.' + type;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 60000);
      persist(
        [
          { title: config.title, type, count: selected.length, time: new Date().toISOString() },
          ...history,
        ].slice(0, 50),
        true,
      );
    } catch (e) {
      setNotice('Falha na geração. ' + e.message);
    } finally {
      setBusy(false);
    }
  }
  const check = (key, label) => (
    <label key={key} className="flex gap-2 items-center">
      <input type="checkbox" checked={!!config[key]} onChange={(e) => update({ [key]: e.target.checked })} />
      {label}
    </label>
  );
  const select = (key, label, options) => (
    <label>
      {label}
      <select className={fields} value={config[key]} onChange={(e) => update({ [key]: e.target.value })}>
        {Object.entries(options).map(([k, v]) => (
          <option key={k} value={k}>
            {v}
          </option>
        ))}
      </select>
    </label>
  );
  return (
    <div className="space-y-4 text-sm text-slate-800">
      <div className="rounded-xl bg-slate-900 p-5 text-white">
        <h2 className="text-xl font-bold">Central de Relatórios</h2>
        <p className="my-2 text-slate-300">
          Escolha um modelo ou combine os registros das obras selecionadas.
        </p>
        <div className="flex flex-wrap gap-2">
          {presets
            .filter((p) => p.modules.some((k) => allowed.includes(k)))
            .map((p) => (
              <button
                key={p.name}
                className="rounded-lg px-3 py-2 bg-slate-700 hover:bg-slate-600"
                onClick={() => apply(p)}
              >
                {p.name}
              </button>
            ))}
        </div>
      </div>
      <div className="grid gap-4 lg:grid-cols-[320px_minmax(0,1fr)]">
        <aside className="space-y-3 min-w-0">
          <section className={panel}>
            <h3 className="font-bold">1. Obras e fontes</h3>
            <details>
              <summary className="cursor-pointer text-indigo-800">Obras selecionadas ({ids.length})</summary>
              <button className={button} onClick={() => setChosen(null)}>
                Todas
              </button>{' '}
              <button className={button} onClick={() => setChosen([])}>
                Nenhuma
              </button>
              {scope.map((p) => (
                <label className="block my-2" key={p.id}>
                  <input
                    type="checkbox"
                    checked={ids.includes(String(p.id))}
                    onChange={() => setChosen(toggle(ids, String(p.id)))}
                  />{' '}
                  {p.code} · {p.name}
                </label>
              ))}
            </details>
            {allowed.map((k) => (
              <label className="flex gap-2" key={k}>
                <input
                  type="checkbox"
                  checked={modules.includes(k)}
                  onChange={() => update({ modules: toggle(modules, k), open: false })}
                />
                {sources[k][0]}
              </label>
            ))}
            {modules.length === 1 && modules[0] === 'OCCURRENCES' && check('open', 'Somente em aberto')}
            {select('range', 'Período', ranges)}
            {config.range === 'custom' && (
              <div className="space-y-2">
                {['from', 'to'].map((k) => (
                  <label key={k}>
                    {k === 'from' ? 'De' : 'Até'}
                    <input
                      type="date"
                      className={fields}
                      value={config[k]}
                      onChange={(e) => update({ [k]: e.target.value })}
                    />
                  </label>
                ))}
              </div>
            )}
            {invalid && <p role="alert">Período invertido. Confira as datas.</p>}
            {modules.some((k) => !sources[k][2]) && (
              <p className="text-xs">
                Funcionários e equipamentos refletem a posição atual, independente do período.
              </p>
            )}
          </section>
          <section className={panel}>
            <h3 className="font-bold">2. Apresentação</h3>
            {Object.entries({ title: 'Título', header: 'Cabeçalho', footer: 'Rodapé' }).map(([k, label]) => (
              <label className="block" key={k}>
                {label}
                <input
                  className={fields}
                  maxLength={60}
                  value={config[k]}
                  onChange={(e) => update({ [k]: e.target.value })}
                />
              </label>
            ))}
            {check('summary', 'Indicadores')}
            {check('chart', 'Gráfico de quantidade')}
            {config.chart && select('group', 'Agrupar por', groups)}
            {check('details', 'Fichas individuais')}
            {config.details && check('notes', 'Detalhes e observações')}
            {config.details && hasPhotos && check('images', 'Incluir fotografias')}
            <button
              className={button}
              disabled={!config.title.trim() || !modules.length}
              onClick={() =>
                persist([
                  { ...config, name: config.title },
                  ...templates.filter((t) => t.title !== config.title),
                ])
              }
            >
              Salvar modelo pelo título
            </button>
            <p className="text-xs text-slate-500">
              Salva filtros de período, fontes e apresentação neste navegador. O mesmo título substitui o
              modelo anterior.
            </p>
            {templates.map((t) => (
              <div key={t.title} className="flex justify-between gap-2">
                <button className="text-indigo-700 break-all" onClick={() => apply(t)}>
                  {t.title}
                </button>
                <button onClick={() => persist(templates.filter((x) => x !== t))}>Excluir</button>
              </div>
            ))}
          </section>
        </aside>
        <div className="space-y-4 min-w-0">
          <section className={panel}>
            <h3 className="font-bold">
              3. Seleção · {selected.length} de {matches.length} registros
            </h3>
            <input
              aria-label="Buscar registros"
              className={fields}
              placeholder="Buscar por obra, situação, responsável ou texto"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            <div className="flex flex-wrap gap-2 text-xs">
              <button
                className={button}
                onClick={() => {
                  const found = new Set(matches.map((r) => r.key));
                  setExcluded(excluded.filter((k) => !found.has(k)));
                }}
              >
                Marcar resultados
              </button>
              <button
                className={button}
                onClick={() => setExcluded([...new Set([...excluded, ...matches.map((r) => r.key)])])}
              >
                Desmarcar resultados
              </button>
              <button className={button} onClick={() => setRetry(retry + 1)}>
                Atualizar dados
              </button>
            </div>
            <p className="text-xs text-slate-500">
              O arquivo inclui apenas os registros marcados que correspondem à busca e aos filtros.
            </p>
            {loading ? (
              <p>Carregando…</p>
            ) : error ? (
              <p role="alert">{error}</p>
            ) : !matches.length ? (
              <p>Nenhum registro. Confira as fontes, as obras e o período.</p>
            ) : (
              <div className="divide-y max-h-[490px] overflow-y-auto">
                {matches.slice(0, limit).map((r) => (
                  <div key={r.key} className="py-3">
                    <label className="flex gap-3 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={!excludedKeys.has(r.key)}
                        onChange={() => setExcluded(toggle(excluded, r.key))}
                      />
                      <span className="min-w-0 break-words">
                        <span className="block text-xs text-slate-500">
                          {r.date ? formatDateBR(r.date) : 'Atual'} · {r.project} · {r.module} · {r.status}
                        </span>
                        {r.title}
                      </span>
                    </label>
                    {config.images && config.details && !excludedKeys.has(r.key) && (
                      <div className="flex flex-wrap gap-2 ml-6">
                        {r.images.map((src, i) => (
                          <label key={i} className="relative">
                            <img
                              src={src}
                              loading="lazy"
                              alt={'Foto ' + (i + 1)}
                              className="h-20 w-24 object-cover rounded mt-2"
                            />
                            <input
                              className="absolute top-3 left-1"
                              type="checkbox"
                              checked={!hidden.includes(r.key + ':' + i)}
                              onChange={() => setHidden(toggle(hidden, r.key + ':' + i))}
                            />
                          </label>
                        ))}
                      </div>
                    )}
                  </div>
                ))}
                {matches.length > limit && (
                  <button className={button} onClick={() => setLimit(limit + 30)}>
                    Mostrar mais
                  </button>
                )}
              </div>
            )}
          </section>
          <section className={panel}>
            <h3 className="font-bold">4. Conferir e exportar</h3>
            <div className="flex flex-wrap gap-2">
              <button
                className="bg-amber-400 px-3 py-2 rounded-lg font-bold disabled:opacity-50"
                disabled={!!blocked}
                onClick={() => generate('preview')}
              >
                Prévia A4
              </button>
              {Object.entries({ pdf: 'PDF', xlsx: 'Excel', docx: 'Word' }).map(([type, label]) => (
                <button className={button} key={type} disabled={!!blocked} onClick={() => generate(type)}>
                  {label}
                </button>
              ))}
            </div>
            {!config.summary && !config.chart && !config.details && <p>Escolha pelo menos uma seção.</p>}
            <p role="status">{busy ? 'Preparando arquivo…' : notice}</p>
            <details>
              <summary className="cursor-pointer">
                Últimas exportações neste navegador ({history.length})
              </summary>
              {history.map((h) => (
                <p key={h.time} className="text-xs py-2 border-b">
                  {new Date(h.time).toLocaleString('pt-BR')} · {h.title} · {h.count} registros ·{' '}
                  {h.type.toUpperCase()}
                </p>
              ))}
            </details>
          </section>
        </div>
      </div>
      {preview && (
        <div
          role="dialog"
          aria-label="Prévia A4"
          className="fixed inset-0 z-[100] bg-slate-900 p-4 flex flex-col gap-2"
        >
          <button className={button + ' self-end'} onClick={() => setPreview('')}>
            Fechar prévia
          </button>
          <iframe title="Relatório em PDF" className="flex-1 w-full" src={preview} />
        </div>
      )}
    </div>
  );
}
