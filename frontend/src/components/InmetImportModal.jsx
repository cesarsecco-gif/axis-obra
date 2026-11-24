import React, { useEffect, useMemo, useState } from 'react';
import { CloudRain, Upload, X, FileText, AlertTriangle, Lock } from 'lucide-react';
import { apiRequest, formatDateBR } from '../api';
import { parseInmetCsv } from '../lib/inmetCsv';

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const fmt = (v) => (v === null || v === undefined ? '—' : (Number(v) || 0).toFixed(1).replace('.', ','));
const WEEKDAYS = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'];
const weekday = (iso) => {
  const [y, m, d] = String(iso).split('-').map(Number);
  return WEEKDAYS[new Date(y, m - 1, d).getDay()] || '';
};
const monthLabel = (ym) => {
  const [y, m] = String(ym).split('-');
  return `${m}/${y}`;
};

const STATUS = {
  new: { label: 'Novo', cls: 'bg-emerald-100 text-emerald-800' },
  diff: { label: 'Diferente', cls: 'bg-amber-100 text-amber-800' },
  same: { label: 'Igual', cls: 'bg-slate-100 text-slate-600' },
  no_data: { label: 'Sem dado', cls: 'bg-rose-100 text-rose-700' }
};

export const stationLabel = (s) => (s ? `${s.name}${s.code && !s.name.includes(s.code) ? ` (${s.code})` : ''}` : '');

// Base que a obra usa hoje (último vínculo já em vigor)
export function currentLink(links, today = new Date().toISOString().slice(0, 10)) {
  const valid = (links || []).filter((l) => l.valid_from <= today);
  return valid.length ? valid[valid.length - 1] : null;
}

export default function InmetImportModal({ selectedProjectId, canManageStations, onClose, onImported }) {
  const [stations, setStations] = useState(null);
  const [stationId, setStationId] = useState('');
  const [parsed, setParsed] = useState(null);
  const [fileName, setFileName] = useState('');
  const [preview, setPreview] = useState(null);
  const [mode, setMode] = useState('KEEP');
  const [busy, setBusy] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [error, setError] = useState('');
  const [info, setInfo] = useState('');

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const list = await apiRequest('/api/rain-stations');
        let def = '';
        if (selectedProjectId && selectedProjectId !== 'ALL') {
          const links = await apiRequest(`/api/rain-stations/project/${selectedProjectId}`).catch(() => []);
          def = currentLink(links)?.station_id || '';
        }
        if (!def) def = list.find((s) => s.kind === 'INMET')?.id || '';
        if (!alive) return;
        setStations(list);
        setStationId(def ? String(def) : '');
      } catch (err) {
        if (alive) setError(err.message);
      }
    })();
    return () => {
      alive = false;
    };
  }, [selectedProjectId]);

  const station = useMemo(() => (stations || []).find((s) => String(s.id) === String(stationId)) || null, [stations, stationId]);
  const fileStation = useMemo(
    () => (parsed?.stationCode ? (stations || []).find((s) => (s.code || '').toUpperCase() === parsed.stationCode) : null),
    [parsed, stations]
  );
  const mismatch = Boolean(parsed?.stationCode && station && (station.code || '').toUpperCase() !== parsed.stationCode);

  // Conferência no servidor sempre que base ou arquivo mudam
  useEffect(() => {
    if (!parsed || !stationId) {
      setPreview(null);
      return;
    }
    let alive = true;
    setBusy(true);
    setError('');
    apiRequest(`/api/rain-stations/${stationId}/import/preview`, { method: 'POST', body: JSON.stringify({ records: parsed.rows }) })
      .then((p) => alive && setPreview(p))
      .catch((err) => alive && setError(err.message))
      .finally(() => alive && setBusy(false));
    return () => {
      alive = false;
    };
  }, [parsed, stationId]);

  const readFile = (file) => {
    if (!file) return;
    setError('');
    setInfo('');
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const result = parseInmetCsv(String(reader.result || ''));
        setFileName(file.name);
        setParsed(result);
        setMode('KEEP');
        // Base escolhida não é a estação do arquivo: troca para a base certa, se existir
        const match = result.stationCode && (stations || []).find((s) => (s.code || '').toUpperCase() === result.stationCode);
        if (match && String(match.id) !== String(stationId)) {
          setStationId(String(match.id));
          if (stationId) setInfo(`O arquivo é da estação ${result.stationCode}. A base foi trocada para ${stationLabel(match)}.`);
        }
      } catch (err) {
        setParsed(null);
        setError(err.message);
      }
    };
    reader.readAsText(file, 'ISO-8859-1');
  };

  const createFileStation = async () => {
    setBusy(true);
    setError('');
    try {
      const name = `INMET - ${parsed.stationCode}${parsed.stationName ? ` ${parsed.stationName}` : ''}`;
      const created = await apiRequest('/api/rain-stations', {
        method: 'POST',
        body: JSON.stringify({ name, code: parsed.stationCode, kind: 'INMET' })
      });
      setStations((prev) => [...(prev || []), created]);
      setStationId(String(created.id));
      setInfo(`Base ${stationLabel(created)} criada. Vincule as obras a ela em "Bases".`);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const counts = preview?.counts || { new: 0, diff: 0, same: 0, no_data: 0 };
  const toWrite = counts.new + (mode === 'UPDATE' ? counts.diff : 0);
  const existingDays = counts.diff + counts.same;
  const totalMm = parsed ? parsed.rows.filter((r) => !r.no_data).reduce((a, r) => a + (Number(r.rainfall_mm) || 0), 0) : 0;

  const confirm = async () => {
    setBusy(true);
    setError('');
    try {
      const result = await apiRequest(`/api/rain-stations/${stationId}/import`, {
        method: 'POST',
        body: JSON.stringify({ records: parsed.rows, mode, source_file: fileName })
      });
      onImported(result, station);
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  };

  const step = parsed ? 'CHECK' : 'FILE';

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/65 backdrop-blur-xs flex items-center justify-center p-4 overflow-y-auto">
      <div className="bg-white rounded-2xl max-w-3xl w-full p-6 shadow-xl border border-slate-200 my-8 max-h-[92vh] flex flex-col">
        <div className="flex items-start justify-between gap-3 pb-3 border-b border-slate-200 shrink-0">
          <div className="flex items-start gap-2.5">
            <div className="p-2 rounded-lg bg-sky-100 text-sky-700">
              <CloudRain className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-lg font-bold text-slate-900">Importar chuva do INMET</h3>
              <p className="text-xs text-slate-500">
                {step === 'FILE'
                  ? 'Envie o CSV baixado do portal do INMET. Nada é gravado antes da conferência.'
                  : 'Confira os dias antes de gravar.'}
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
        {info && (
          <div className="mt-3 p-3 rounded-lg bg-sky-50 border border-sky-200 text-sky-800 text-xs font-medium shrink-0">{info}</div>
        )}

        <div className="mt-4 space-y-4 overflow-y-auto flex-1 pr-1">
          <div>
            <label htmlFor="inmet-station" className="block text-xs font-bold text-slate-700 mb-1">
              Base pluviométrica de destino
            </label>
            {stations === null ? (
              <div className="h-9 rounded-lg bg-slate-100 animate-pulse" />
            ) : (
              <select
                id="inmet-station"
                value={stationId}
                onChange={(e) => {
                  setStationId(e.target.value);
                  setInfo('');
                }}
                className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm bg-white font-medium"
              >
                <option value="">{stations.length ? 'Selecione a base...' : 'Nenhuma base cadastrada'}</option>
                {stations.map((s) => (
                  <option key={s.id} value={s.id}>
                    {stationLabel(s)} · {s.links_total === 1 ? 'usada por 1 obra' : `usada por ${s.links_total} obras`}
                  </option>
                ))}
              </select>
            )}
            <p className="text-[11px] text-slate-500 mt-1">
              A chuva fica gravada na base, e todas as obras ligadas a ela recebem os dias. Gerencie em &ldquo;Bases&rdquo;.
            </p>
          </div>

          {step === 'FILE' && (
            <>
              <label
                htmlFor="inmet-csv-input"
                onDragOver={(e) => {
                  e.preventDefault();
                  setDragging(true);
                }}
                onDragLeave={() => setDragging(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setDragging(false);
                  readFile(e.dataTransfer.files?.[0]);
                }}
                className={`cursor-pointer border-2 border-dashed rounded-xl p-6 text-center flex flex-col items-center gap-1.5 transition ${
                  dragging ? 'border-sky-600 bg-sky-100' : 'border-sky-400 bg-sky-50/40'
                }`}
              >
                <input
                  id="inmet-csv-input"
                  type="file"
                  accept=".csv,.txt"
                  className="hidden"
                  onChange={(e) => {
                    readFile(e.target.files?.[0]);
                    e.target.value = '';
                  }}
                />
                <Upload className="w-7 h-7 text-sky-600" />
                <span className="text-sm font-bold text-slate-800">Arraste o arquivo .CSV aqui ou toque para escolher</span>
                <span className="text-xs text-slate-500">Aceita dados diários (leitura 12 UTC) ou horários, separados por ; ou ,</span>
              </label>
              <p className="text-xs text-slate-500">
                Não tem o arquivo? Baixe em{' '}
                <a href="https://tempo.inmet.gov.br/TabelaEstacoes/" target="_blank" rel="noreferrer" className="font-bold underline text-sky-700">
                  tempo.inmet.gov.br
                </a>
                .
              </p>
            </>
          )}

          {step === 'CHECK' && (
            <>
              <div className="flex items-center gap-2 border border-slate-200 rounded-xl px-3 py-2 text-sm">
                <FileText className="w-4 h-4 text-slate-500 shrink-0" />
                <span className="font-semibold text-slate-800 min-w-0 break-all">{fileName}</span>
                <label htmlFor="inmet-csv-input2" className="ml-auto text-sky-700 font-semibold text-xs cursor-pointer whitespace-nowrap">
                  Trocar arquivo
                  <input
                    id="inmet-csv-input2"
                    type="file"
                    accept=".csv,.txt"
                    className="hidden"
                    onChange={(e) => {
                      readFile(e.target.files?.[0]);
                      e.target.value = '';
                    }}
                  />
                </label>
              </div>

              {mismatch && (
                <div className="p-3 rounded-lg bg-amber-50 border border-amber-200 text-amber-900 text-xs flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                  <div className="space-y-1.5">
                    <p>
                      O arquivo é da estação <strong>{parsed.stationCode}</strong>
                      {parsed.stationName ? ` (${parsed.stationName})` : ''}, mas a base escolhida é {stationLabel(station)}.
                    </p>
                    {fileStation ? (
                      <button type="button" onClick={() => setStationId(String(fileStation.id))} className="font-bold underline">
                        Usar a base {stationLabel(fileStation)}
                      </button>
                    ) : canManageStations ? (
                      <button type="button" onClick={createFileStation} disabled={busy} className="font-bold underline">
                        Criar a base {parsed.stationCode}
                      </button>
                    ) : null}
                  </div>
                </div>
              )}

              {!stationId && (
                <div className="p-3 rounded-lg bg-amber-50 border border-amber-200 text-amber-900 text-xs space-y-1.5">
                  <p>Escolha a base que vai receber estes dados.</p>
                  {parsed.stationCode && canManageStations && !fileStation && (
                    <button type="button" onClick={createFileStation} disabled={busy} className="font-bold underline">
                      Criar a base {parsed.stationCode}
                      {parsed.stationName ? ` ${parsed.stationName}` : ''}
                    </button>
                  )}
                </div>
              )}

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                {[
                  ['Estação no arquivo', parsed.stationCode || parsed.stationName || 'Não informada'],
                  ['Período', `${formatDateBR(parsed.firstDate)} a ${formatDateBR(parsed.lastDate)}`],
                  ['Chuva no período', `${fmt(totalMm)} mm`],
                  ['Tipo de arquivo', parsed.granularity === 'HORARIO' ? 'Horário' : 'Diário (total na Tarde)']
                ].map(([k, v]) => (
                  <div key={k} className="bg-slate-50 rounded-lg px-3 py-2 min-w-0">
                    <span className="block text-[10px] uppercase tracking-wider text-slate-500 font-bold">{k}</span>
                    <span className="block text-sm font-bold text-slate-900 break-words">{v}</span>
                  </div>
                ))}
              </div>

              {preview && (
                <>
                  <p className="text-xs text-slate-600">
                    Obras que recebem estes dados:{' '}
                    {preview.projects.length ? (
                      <strong>{preview.projects.map((p) => p.code || p.name).join(', ')}</strong>
                    ) : (
                      <span className="text-amber-700 font-semibold">nenhuma obra usa esta base ainda (vincule em &ldquo;Bases&rdquo;).</span>
                    )}
                  </p>

                  <div className="flex flex-wrap gap-1.5" aria-label="Resumo da conferência">
                    <span className="px-2.5 py-0.5 rounded-full text-xs font-bold bg-emerald-100 text-emerald-800">{plural(counts.new, 'novo', 'novos')}</span>
                    {counts.diff > 0 && (
                      <span className="px-2.5 py-0.5 rounded-full text-xs font-bold bg-amber-100 text-amber-800">{plural(counts.diff, 'diferente', 'diferentes')} da base</span>
                    )}
                    {counts.same > 0 && (
                      <span className="px-2.5 py-0.5 rounded-full text-xs font-bold bg-slate-100 text-slate-600">{plural(counts.same, 'igual', 'iguais')}</span>
                    )}
                    {counts.no_data > 0 && (
                      <span className="px-2.5 py-0.5 rounded-full text-xs font-bold bg-rose-100 text-rose-700">{plural(counts.no_data, 'dia', 'dias')} sem dado no INMET</span>
                    )}
                  </div>

                  {existingDays > 0 && (
                    <fieldset className="border border-slate-200 rounded-xl p-3 space-y-2">
                      <legend className="text-xs font-bold text-slate-800 px-1">
                        {existingDays === 1 ? 'A base já tem 1 desses dias. O que fazer com ele?' : `A base já tem ${existingDays} desses dias. O que fazer com eles?`}
                      </legend>
                      <label className="flex items-start gap-2 text-sm cursor-pointer">
                        <input type="radio" name="inmet-mode" checked={mode === 'KEEP'} onChange={() => setMode('KEEP')} className="mt-1" />
                        <span>
                          Manter o que já está gravado
                          <span className="block text-xs text-slate-500">{counts.new === 1 ? 'Grava só o dia novo.' : `Grava só os ${counts.new} dias novos.`}</span>
                        </span>
                      </label>
                      <label className={`flex items-start gap-2 text-sm ${counts.diff ? 'cursor-pointer' : 'opacity-50'}`}>
                        <input
                          type="radio"
                          name="inmet-mode"
                          checked={mode === 'UPDATE'}
                          disabled={!counts.diff}
                          onChange={() => setMode('UPDATE')}
                          className="mt-1"
                        />
                        <span>
                          Atualizar a chuva pelo INMET
                          <span className="block text-xs text-slate-500">
                            Troca os mm {counts.diff === 1 ? 'do dia diferente' : `dos ${counts.diff} dias diferentes`}. Situação, observações e ajustes locais de cada obra não mudam.
                          </span>
                        </span>
                      </label>
                    </fieldset>
                  )}

                  {preview.locked_months.length > 0 && (
                    <p className="text-xs text-slate-600 flex items-start gap-1.5">
                      <Lock className="w-3.5 h-3.5 mt-0.5 shrink-0" />
                      <span>
                        Mês fechado no RDO, que não muda:{' '}
                        {preview.locked_months.map((l) => `${l.project_code} ${monthLabel(l.month)}`).join(', ')}.
                      </span>
                    </p>
                  )}

                  <div className="max-h-64 overflow-y-auto border border-slate-200 rounded-xl">
                    <table className="w-full text-xs border-collapse">
                      <thead className="bg-slate-100 sticky top-0">
                        <tr>
                          <th className="py-2 px-3 text-left">Dia</th>
                          <th className="py-2 px-3 text-right">INMET (mm)</th>
                          <th className="py-2 px-3 text-right">Na base (mm)</th>
                          <th className="py-2 px-3 text-left">Situação</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-200 tabular-nums">
                        {preview.days.map((d) => (
                          <tr key={d.record_date}>
                            <td className="py-1.5 px-3 font-medium whitespace-nowrap">
                              {formatDateBR(d.record_date).slice(0, 5)} {weekday(d.record_date)}
                            </td>
                            <td className="py-1.5 px-3 text-right">{d.status === 'no_data' ? 'sem dado' : fmt(d.file_mm)}</td>
                            <td className="py-1.5 px-3 text-right">{fmt(d.base_mm)}</td>
                            <td className="py-1.5 px-3">
                              <span className={`px-2 py-0.5 rounded-full text-[11px] font-bold ${STATUS[d.status].cls}`}>
                                {d.status === 'no_data' ? 'Não importa' : STATUS[d.status].label}
                              </span>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  {counts.no_data > 0 && (
                    <p className="text-[11px] text-slate-500">
                      &ldquo;Sem dado&rdquo; é quando a estação do INMET falhou naquele dia (-9999 ou vazio). Esses dias não são gravados como
                      0 mm; lance à mão, se tiver a medição.
                    </p>
                  )}
                </>
              )}
              {busy && !preview && <div className="h-24 rounded-xl bg-slate-100 animate-pulse" aria-label="Conferindo" />}
            </>
          )}
        </div>

        <div className="flex justify-end gap-2 pt-4 border-t border-slate-200 shrink-0 flex-wrap">
          <button
            type="button"
            onClick={step === 'CHECK' ? () => { setParsed(null); setPreview(null); setInfo(''); } : onClose}
            className="px-4 py-2 rounded-lg border border-slate-300 text-slate-700 text-sm font-medium hover:bg-slate-50"
          >
            {step === 'CHECK' ? 'Voltar' : 'Cancelar'}
          </button>
          <button
            type="button"
            disabled={busy || step !== 'CHECK' || !preview || toWrite === 0}
            onClick={confirm}
            className="px-5 py-2 rounded-lg bg-sky-600 hover:bg-sky-700 text-white font-bold text-sm shadow-sm disabled:opacity-50"
          >
            {step !== 'CHECK' || !preview
              ? 'Gravar dias'
              : toWrite === 0
                ? 'Nada novo para gravar'
                : busy
                  ? 'Gravando...'
                  : mode === 'UPDATE' && counts.diff
                    ? `Gravar ${plural(toWrite, 'dia', 'dias')} (${plural(counts.new, 'novo', 'novos')}, ${plural(counts.diff, 'atualizado', 'atualizados')})`
                    : `Gravar ${plural(toWrite, 'dia novo', 'dias novos')}`}
          </button>
        </div>
      </div>
    </div>
  );
}
