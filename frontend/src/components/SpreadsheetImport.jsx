import React, { useMemo, useRef, useState } from 'react';
import {
  Download,
  Upload,
  FileSpreadsheet,
  X,
  ChevronDown,
  ChevronRight,
  CheckCircle2,
  AlertTriangle,
  Copy,
  PlusCircle,
  ArrowLeft,
  Tags
} from 'lucide-react';
import { apiRequest, getStoredToken, getStoredUser, can } from '../api';
import { BEHAVIORS, behaviorLabel } from '../lib/equipmentParams';

// Baixa um arquivo de uma rota autenticada.
async function downloadFile(path, fallbackName) {
  const response = await fetch(path, { headers: { Authorization: `Bearer ${getStoredToken()}` } });
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    throw new Error(data.error || `Erro HTTP ${response.status}`);
  }
  const disposition = response.headers.get('content-disposition') || '';
  const match = disposition.match(/filename="([^"]+)"/);
  const blob = await response.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = match ? match[1] : fallbackName;
  a.click();
  URL.revokeObjectURL(url);
}

// Gera um CSV (separador ;, com BOM para o Excel abrir com acentos) e baixa.
function downloadCsv(fileName, header, rows) {
  const esc = (v) => {
    const s = String(v ?? '');
    return /[";\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const text = '﻿' + [header, ...rows].map((r) => r.map(esc).join(';')).join('\r\n');
  const url = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  a.click();
  URL.revokeObjectURL(url);
}

const STATUS_INFO = {
  NEW: { label: 'Novo', badge: 'bg-emerald-100 text-emerald-800 border-emerald-300', icon: PlusCircle },
  EXISTS: { label: 'Já existe', badge: 'bg-amber-100 text-amber-800 border-amber-300', icon: Copy },
  DUP_FILE: { label: 'Repetido na planilha', badge: 'bg-purple-100 text-purple-800 border-purple-300', icon: Copy },
  ERROR: { label: 'Com erro', badge: 'bg-rose-100 text-rose-800 border-rose-300', icon: AlertTriangle }
};

const ACTION_LABELS = {
  CREATE: 'Importar',
  IGNORE: 'Ignorar',
  UPDATE: 'Atualizar',
  MERGE: 'Mesclar'
};

const RESOURCES = {
  employees: {
    moduleKey: 'EMPLOYEES',
    noun: 'funcionário',
    nounPlural: 'funcionários',
    keyField: 'cpf',
    keyLabel: 'CPF',
    fileName: 'funcionarios'
  },
  equipments: {
    moduleKey: 'EQUIPMENTS',
    noun: 'equipamento',
    nounPlural: 'equipamentos',
    keyField: 'code',
    keyLabel: 'Código / TAG',
    fileName: 'equipamentos'
  }
};

const STEPS = [
  { key: 'FILE', label: 'Arquivo' },
  { key: 'REVIEW', label: 'Conferência' },
  { key: 'RESULT', label: 'Resultado' }
];

function StepIndicator({ step }) {
  const current = step === 'MAPPING' ? 'FILE' : step;
  const idx = STEPS.findIndex((s) => s.key === current);
  return (
    <div className="flex items-center gap-1.5 text-[11px] font-bold">
      {STEPS.map((s, i) => (
        <span
          key={s.key}
          className={`px-2 py-0.5 rounded-full border ${
            i === idx
              ? 'bg-[#1e3a5f] text-white border-[#1e3a5f]'
              : i < idx
                ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                : 'bg-white text-slate-400 border-slate-200'
          }`}
        >
          {i + 1}. {s.label}
        </span>
      ))}
    </div>
  );
}

const linesText = (lines) => {
  const shown = lines.slice(0, 6).join(', ');
  return `${lines.length === 1 ? 'linha' : 'linhas'} ${shown}${lines.length > 6 ? ` e mais ${lines.length - 6}` : ''}`;
};

// Valores de categoria/status da planilha conferidos com Configurações: parecidos (o usuário decide),
// novos (cadastrados ao importar) e reconhecidos com outra grafia.
export function ListValuesPanel({ lists, decisions, onDecide }) {
  const relevant = (lists || []).filter((l) => l.similar.length || l.new.length || l.matched.some((m) => m.spellings.length));
  if (!relevant.length) return null;
  return (
    <div className="space-y-3" data-testid="list-values-panel">
      {relevant.map((l) => {
        const dec = decisions[l.field] || {};
        const isStatus = l.group === 'STATUS';
        return (
          <div key={l.field} className="rounded-xl border border-slate-200 overflow-hidden">
            <div className="px-3 py-2 bg-slate-50 border-b border-slate-200 flex items-center gap-2 text-xs font-bold text-slate-700">
              <Tags className="w-3.5 h-3.5 text-slate-500" /> {l.label}: conferência com a lista de Configurações
            </div>
            <div className="p-3 space-y-3 text-xs">
              {l.similar.length > 0 && (
                <div className="space-y-2">
                  <p className="font-semibold text-amber-900 flex items-center gap-1.5">
                    <AlertTriangle className="w-3.5 h-3.5 text-amber-600" />
                    {l.similar.length === 1 ? '1 valor parecido' : `${l.similar.length} valores parecidos`} com outro já existente. Escolha o que fazer:
                  </p>
                  {l.similar.map((p) => {
                    const d = dec[p.key] || {};
                    const choose = (value) => onDecide(l.field, p.key, value);
                    const radio = (checked, onChange, children) => (
                      <label className="flex items-start gap-1.5 cursor-pointer">
                        <input type="radio" name={`lst-${l.field}-${p.key}`} checked={checked} onChange={onChange} className="mt-0.5" />
                        <span>{children}</span>
                      </label>
                    );
                    return (
                      <div key={p.key} className={`p-2.5 rounded-lg border ${d.action ? 'border-slate-200 bg-white' : 'border-amber-300 bg-amber-50'}`}>
                        <p className="mb-1.5">
                          <strong className="text-slate-900">"{p.value}"</strong>{' '}
                          <span className="text-slate-500">({p.count} {linesText(p.lines)})</span>
                        </p>
                        <div className="flex flex-col gap-1 pl-1">
                          {p.similar.map((sim) =>
                            sim.kind === 'EXISTING' ? (
                              <React.Fragment key={`e-${sim.code}`}>
                                {radio(d.action === 'USE' && d.code === sim.code, () => choose({ action: 'USE', code: sim.code }), (
                                  <>
                                    Usar <strong>"{sim.label}"</strong> <span className="text-slate-500">(já cadastrada)</span>
                                  </>
                                ))}
                              </React.Fragment>
                            ) : (
                              <React.Fragment key={`n-${sim.key}`}>
                                {radio(d.action === 'SAME_AS' && d.key === sim.key, () => choose({ action: 'SAME_AS', key: sim.key }), (
                                  <>
                                    Usar <strong>"{sim.label}"</strong> <span className="text-slate-500">(nova, também desta planilha)</span>
                                  </>
                                ))}
                              </React.Fragment>
                            )
                          )}
                          {radio(d.action === 'CREATE', () => choose({ action: 'CREATE', behavior: isStatus ? d.behavior || 'DISPONIVEL' : undefined }), (
                            <>
                              Cadastrar <strong>"{p.value}"</strong> como nova opção
                            </>
                          ))}
                          {isStatus && d.action === 'CREATE' && (
                            <BehaviorSelect value={d.behavior || 'DISPONIVEL'} onChange={(b) => choose({ action: 'CREATE', behavior: b })} />
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {l.new.length > 0 && (
                <div className="space-y-1.5">
                  <p className="font-semibold text-emerald-800 flex items-center gap-1.5">
                    <PlusCircle className="w-3.5 h-3.5 text-emerald-600" />
                    {l.new.length === 1 ? '1 valor novo será cadastrado' : `${l.new.length} valores novos serão cadastrados`} em Configurações ao importar:
                  </p>
                  {isStatus ? (
                    <div className="space-y-1.5">
                      {l.new.map((p) => (
                        <div key={p.key} className="flex flex-wrap items-center gap-2">
                          <span className="px-2 py-0.5 rounded-md border bg-emerald-50 border-emerald-200 text-emerald-900 font-semibold">
                            {p.value} · {p.count}
                          </span>
                          <BehaviorSelect
                            value={(dec[p.key] || {}).behavior || 'DISPONIVEL'}
                            onChange={(b) => onDecide(l.field, p.key, { action: 'CREATE', behavior: b })}
                          />
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="flex flex-wrap gap-1.5">
                      {l.new.map((p) => (
                        <span
                          key={p.key}
                          title={linesText(p.lines)}
                          className="px-2 py-0.5 rounded-md border bg-emerald-50 border-emerald-200 text-emerald-900 font-semibold"
                        >
                          {p.value} <span className="font-normal text-emerald-700">· {p.count}</span>
                        </span>
                      ))}
                    </div>
                  )}
                  <p className="text-[11px] text-slate-500">
                    O número é a quantidade de linhas. Só entra na lista o valor usado por alguma linha importada; depois dá para renomear, mudar a cor ou juntar em Configurações › Campos de Equipamentos.
                  </p>
                </div>
              )}

              {l.matched.some((m) => m.spellings.length) && (
                <div className="space-y-1">
                  <p className="font-semibold text-slate-700 flex items-center gap-1.5">
                    <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" /> Reconhecidos com outra grafia (acento ou maiúsculas):
                  </p>
                  <ul className="pl-5 list-disc text-slate-600">
                    {l.matched
                      .filter((m) => m.spellings.length)
                      .map((m) => (
                        <li key={m.code}>
                          {m.spellings.map((sp) => `"${sp}"`).join(', ')} → <strong>{m.label}</strong>
                        </li>
                      ))}
                  </ul>
                </div>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}

function BehaviorSelect({ value, onChange }) {
  return (
    <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-600">
      Conta como
      <select
        value={value}
        onChange={(e) => onChange(e.target.value)}
        title={BEHAVIORS.find((b) => b.value === value)?.hint}
        className="px-1.5 py-0.5 rounded border border-slate-300 bg-white text-[11px]"
      >
        {BEHAVIORS.map((b) => (
          <option key={b.value} value={b.value}>
            {b.label}
          </option>
        ))}
      </select>
    </label>
  );
}

// Quantos valores parecidos ainda não têm decisão.
export const pendingListDecisions = (lists, decisions) =>
  (lists || []).reduce((n, l) => n + l.similar.filter((p) => !((decisions[l.field] || {})[p.key] || {}).action).length, 0);

function ImportModal({ resource, projects, selectedProjectId, onClose, onImported }) {
  const cfg = RESOURCES[resource];
  const user = getStoredUser();
  const canEdit = can(user, cfg.moduleKey, 'edit');
  const fileInput = useRef(null);

  const [step, setStep] = useState('FILE');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [projectId, setProjectId] = useState(
    selectedProjectId && selectedProjectId !== 'ALL' ? String(selectedProjectId) : projects.length === 1 ? String(projects[0].id) : ''
  );
  // Sem obra de destino, toda linha precisa da coluna "Obra" preenchida
  const needsProject = (map, p) =>
    !projectId &&
    (map.project === undefined || map.project === '' || (p?.rows || []).some((r) => !String(r.cells[Number(map.project)] ?? '').trim()));
  const NEEDS_PROJECT_MSG = 'Há linhas sem a coluna "Obra" preenchida. Escolha a obra de destino antes de continuar.';
  const [file, setFile] = useState(null);
  const [dragOver, setDragOver] = useState(false);
  const [parsed, setParsed] = useState(null);
  const [mapping, setMapping] = useState({});
  const [mappedRows, setMappedRows] = useState([]);
  const [analysis, setAnalysis] = useState(null);
  const [filter, setFilter] = useState('ALL');
  const [bulkAction, setBulkAction] = useState('IGNORE');
  const [actions, setActions] = useState({});
  const [chosenInGroup, setChosenInGroup] = useState({});
  const [expanded, setExpanded] = useState({});
  const [result, setResult] = useState(null);
  const [listDecisions, setListDecisions] = useState({});
  const decideList = (field, key, value) =>
    setListDecisions((prev) => ({ ...prev, [field]: { ...(prev[field] || {}), [key]: value } }));

  const fieldLabels = useMemo(() => {
    const map = { project_id: 'Obra' };
    (parsed?.fields || []).forEach((f) => (map[f.key] = f.label));
    return map;
  }, [parsed]);

  const projectCode = (id) => (projects.find((p) => Number(p.id) === Number(id)) || {}).code || id || '—';
  const showValue = (field, v) => (field === 'project_id' ? projectCode(v) : v === '' || v === null || v === undefined ? '—' : String(v));

  const buildRows = (p, map) =>
    p.rows.map((r) => {
      const obj = { __line: r.line };
      Object.entries(map).forEach(([key, idx]) => {
        if (idx !== '' && idx !== undefined && idx !== null) obj[key] = r.cells[Number(idx)] ?? '';
      });
      return obj;
    });

  const runPreview = async (rows) => {
    const data = await apiRequest(`/api/${resource}/import/preview`, {
      method: 'POST',
      body: JSON.stringify({ rows, default_project_id: projectId ? Number(projectId) : null })
    });
    // Repetidos na planilha: por padrão vale a primeira linha de cada grupo
    const chosen = {};
    data.rows.forEach((r) => {
      if (r.dup_group && chosen[r.dup_group] === undefined) chosen[r.dup_group] = r.index;
    });
    setChosenInGroup(chosen);
    setActions({});
    setBulkAction('IGNORE');
    setFilter('ALL');
    setListDecisions({});
    setAnalysis(data);
    setStep('REVIEW');
  };

  const handleAnalyze = async () => {
    if (!file) return setError('Escolha o arquivo da planilha.');
    setBusy(true);
    setError('');
    try {
      const fd = new FormData();
      fd.append('file', file);
      const p = await apiRequest(`/api/${resource}/import/parse`, { method: 'POST', body: fd });
      if (!p.rows.length) throw new Error('A planilha não tem linhas preenchidas abaixo do cabeçalho.');
      setParsed(p);
      setMapping(p.mapping);
      if (needsProject(p.mapping, p)) throw new Error(NEEDS_PROJECT_MSG);
      const missingRequired = p.fields.some((f) => f.required && p.mapping[f.key] === undefined);
      if (p.recognized || !missingRequired) {
        const rows = buildRows(p, p.mapping);
        setMappedRows(rows);
        if (p.recognized) {
          await runPreview(rows);
          return;
        }
      }
      setStep('MAPPING');
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const handleMappingContinue = async () => {
    const missing = parsed.fields.filter((f) => f.required && (mapping[f.key] === undefined || mapping[f.key] === ''));
    if (missing.length) return setError(`Escolha a coluna de: ${missing.map((f) => f.label).join(', ')}.`);
    if (needsProject(mapping, parsed)) return setError(NEEDS_PROJECT_MSG);
    setBusy(true);
    setError('');
    try {
      const rows = buildRows(parsed, mapping);
      setMappedRows(rows);
      await runPreview(rows);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  // Ação efetiva de cada linha, considerando a ação em lote, as escolhas por linha e os repetidos.
  const effectiveAction = (r) => {
    if (r.status === 'ERROR') return 'ERROR';
    if (r.dup_group && chosenInGroup[r.dup_group] !== r.index) return 'IGNORE';
    if (!r.existing) return 'CREATE';
    const a = actions[r.index] || bulkAction;
    return !canEdit && a !== 'IGNORE' ? 'IGNORE' : a;
  };

  const counts = useMemo(() => {
    const c = { CREATE: 0, UPDATE: 0, MERGE: 0, IGNORE: 0, ERROR: 0 };
    (analysis?.rows || []).forEach((r) => (c[effectiveAction(r)] += 1));
    return c;
  }, [analysis, actions, bulkAction, chosenInGroup]);

  const toImport = counts.CREATE + counts.UPDATE + counts.MERGE;
  const listPending = pendingListDecisions(analysis?.lists, listDecisions);

  const handleCommit = async () => {
    setBusy(true);
    setError('');
    try {
      const decisions = analysis.rows.filter((r) => r.status !== 'ERROR').map((r) => ({ index: r.index, action: effectiveAction(r) }));
      const data = await apiRequest(`/api/${resource}/import/commit`, {
        method: 'POST',
        body: JSON.stringify({ rows: mappedRows, default_project_id: projectId ? Number(projectId) : null, decisions, list_decisions: listDecisions })
      });
      setResult(data);
      setStep('RESULT');
      if (onImported) onImported();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const downloadErrors = () => {
    const fields = parsed.fields;
    const errorRows = analysis.rows.filter((r) => r.status === 'ERROR');
    downloadCsv(
      `${cfg.fileName}_linhas_com_erro.csv`,
      [...fields.map((f) => f.label), 'Linha original', 'Motivo do erro'],
      errorRows.map((r) => {
        const raw = mappedRows[r.index] || {};
        return [...fields.map((f) => raw[f.key] ?? ''), r.line, r.errors.join(' ')];
      })
    );
  };

  const downloadReport = () => {
    downloadCsv(
      `relatorio_importacao_${cfg.fileName}.csv`,
      ['Linha', 'Resultado', 'Detalhe'],
      result.results.map((r) => [r.line, { CREATE: 'Criado', UPDATE: 'Atualizado', MERGE: 'Mesclado', IGNORE: 'Ignorado', ERROR: 'Erro' }[r.action] || r.action, r.message])
    );
  };

  const visibleRows = (analysis?.rows || []).filter((r) => filter === 'ALL' || r.status === filter);

  const pickFile = (f) => {
    if (!f) return;
    if (!/\.(xlsx|csv|txt)$/i.test(f.name)) {
      setError('Envie um arquivo Excel (.xlsx) ou CSV.');
      return;
    }
    setError('');
    setFile(f);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-sm p-2 sm:p-4">
      <div className="bg-white rounded-2xl shadow-2xl border border-slate-200 w-full max-w-5xl max-h-[94vh] flex flex-col">
        <div className="px-5 py-3.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <FileSpreadsheet className="w-5 h-5 text-emerald-600" />
            <h3 className="font-bold text-slate-900">
              {step === 'RESULT' ? 'Importação concluída' : `Importar ${cfg.nounPlural}`}
            </h3>
          </div>
          <div className="flex items-center gap-3">
            <StepIndicator step={step} />
            <button onClick={onClose} className="p-1 rounded hover:bg-slate-100 text-slate-500" title="Fechar">
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        <div className="p-5 overflow-y-auto flex-1 space-y-4">
          {error && (
            <div className="p-3 rounded-lg bg-rose-50 border border-rose-200 text-rose-800 text-sm">{error}</div>
          )}

          {step === 'FILE' && (
            <>
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">Obra de destino</label>
                <select
                  value={projectId}
                  onChange={(e) => setProjectId(e.target.value)}
                  className="w-full sm:w-auto min-w-[280px] px-3 py-2 rounded-lg border border-slate-300 text-sm bg-white"
                >
                  <option value="">Usar a coluna "Obra" da planilha</option>
                  {projects.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.code} — {p.name}
                    </option>
                  ))}
                </select>
                <p className="text-[11px] text-slate-500 mt-1">
                  Linhas com a coluna "Obra" preenchida vão para a obra indicada nela. As demais vão para a obra escolhida aqui.
                </p>
              </div>

              <div
                onDragOver={(e) => {
                  e.preventDefault();
                  setDragOver(true);
                }}
                onDragLeave={() => setDragOver(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setDragOver(false);
                  pickFile(e.dataTransfer.files?.[0]);
                }}
                onClick={() => fileInput.current?.click()}
                className={`cursor-pointer rounded-xl border-2 border-dashed p-8 text-center transition ${
                  dragOver ? 'border-emerald-500 bg-emerald-50' : 'border-slate-300 hover:border-slate-400 bg-slate-50'
                }`}
              >
                <Upload className="w-8 h-8 mx-auto text-slate-400 mb-2" />
                {file ? (
                  <p className="text-sm font-semibold text-slate-800">{file.name}</p>
                ) : (
                  <p className="text-sm font-semibold text-slate-700">Arraste o arquivo aqui ou clique para escolher</p>
                )}
                <p className="text-xs text-slate-500 mt-1">.xlsx ou .csv · até 5.000 linhas</p>
                <input
                  ref={fileInput}
                  type="file"
                  accept=".xlsx,.csv,.txt,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv"
                  className="hidden"
                  onChange={(e) => pickFile(e.target.files?.[0])}
                />
              </div>

              <div className="flex flex-wrap items-center gap-3 text-xs text-slate-600">
                <span>Não tem a planilha?</span>
                <button
                  type="button"
                  onClick={() => downloadFile(`/api/${resource}/import/template`, `modelo_${cfg.fileName}.xlsx`).catch((e) => setError(e.message))}
                  className="inline-flex items-center gap-1 font-semibold text-emerald-700 hover:underline"
                >
                  <Download className="w-3.5 h-3.5" /> Baixar modelo (.xlsx)
                </button>
                <button
                  type="button"
                  onClick={() => downloadFile(`/api/${resource}/import/template?format=csv`, `modelo_${cfg.fileName}.csv`).catch((e) => setError(e.message))}
                  className="inline-flex items-center gap-1 font-semibold text-slate-600 hover:underline"
                >
                  <Download className="w-3.5 h-3.5" /> Modelo em CSV
                </button>
              </div>
            </>
          )}

          {step === 'MAPPING' && parsed && (
            <>
              <p className="text-sm text-slate-600">
                As colunas de <strong>{parsed.file_name}</strong> não seguem exatamente o modelo. Indique qual coluna da planilha
                corresponde a cada campo. Os campos com * são obrigatórios.
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {parsed.fields.map((f) => (
                  <div key={f.key}>
                    <label className="block text-xs font-bold text-slate-700 mb-1">
                      {f.label} {f.required && <span className="text-rose-600">*</span>}
                    </label>
                    <select
                      value={mapping[f.key] ?? ''}
                      onChange={(e) => setMapping({ ...mapping, [f.key]: e.target.value === '' ? undefined : Number(e.target.value) })}
                      className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm bg-white"
                    >
                      <option value="">(não importar)</option>
                      {parsed.headers.map((h, i) => (
                        <option key={i} value={i}>
                          {h || `Coluna ${i + 1}`}
                        </option>
                      ))}
                    </select>
                  </div>
                ))}
              </div>
            </>
          )}

          {step === 'REVIEW' && analysis && (
            <>
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs text-slate-500 mr-1">
                  {parsed?.file_name} · {analysis.summary.total} linhas
                </span>
                {[
                  ['ALL', `Todas (${analysis.summary.total})`, 'bg-slate-100 text-slate-700 border-slate-300'],
                  ['NEW', `${analysis.summary.new} Novos`, STATUS_INFO.NEW.badge],
                  ['EXISTS', `${analysis.summary.exists} Já existem`, STATUS_INFO.EXISTS.badge],
                  ['DUP_FILE', `${analysis.summary.dup_file} Repetidos na planilha`, STATUS_INFO.DUP_FILE.badge],
                  ['ERROR', `${analysis.summary.error} Com erro`, STATUS_INFO.ERROR.badge]
                ].map(([key, label, cls]) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setFilter(key)}
                    className={`px-2.5 py-1 rounded-lg border text-xs font-bold ${cls} ${filter === key ? 'ring-2 ring-offset-1 ring-[#1e3a5f]' : 'opacity-80 hover:opacity-100'}`}
                  >
                    {label}
                  </button>
                ))}
              </div>

              <ListValuesPanel lists={analysis.lists} decisions={listDecisions} onDecide={decideList} />

              {analysis.summary.exists + analysis.summary.dup_file > 0 && (
                <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-sm space-y-1.5">
                  <p className="font-semibold text-amber-900">
                    Para todos os {cfg.nounPlural} que já existem no sistema ({cfg.keyLabel} já cadastrado):
                  </p>
                  <div className="flex flex-wrap gap-4 text-xs">
                    {[
                      ['IGNORE', 'Ignorar', 'mantém o cadastro atual'],
                      ['UPDATE', 'Atualizar', 'substitui pelos dados da planilha'],
                      ['MERGE', 'Mesclar', 'só preenche o que está vazio']
                    ].map(([value, label, hint]) => (
                      <label
                        key={value}
                        className={`inline-flex items-center gap-1.5 ${!canEdit && value !== 'IGNORE' ? 'opacity-40 cursor-not-allowed' : 'cursor-pointer'}`}
                      >
                        <input
                          type="radio"
                          name="bulk"
                          disabled={!canEdit && value !== 'IGNORE'}
                          checked={bulkAction === value}
                          onChange={() => {
                            setBulkAction(value);
                            setActions({});
                          }}
                        />
                        <strong>{label}</strong> <span className="text-slate-500">({hint})</span>
                      </label>
                    ))}
                  </div>
                  {!canEdit && <p className="text-[11px] text-amber-800">Seu perfil não pode alterar cadastros existentes, então eles serão ignorados.</p>}
                  <p className="text-[11px] text-amber-800">Campos vazios na planilha nunca apagam o que já está cadastrado.</p>
                </div>
              )}

              <div className="overflow-x-auto border border-slate-200 rounded-xl">
                <table className="w-full text-xs border-collapse">
                  <thead className="bg-slate-100 text-slate-700 font-bold border-b border-slate-200">
                    <tr>
                      <th className="py-2 px-2 text-left w-6"></th>
                      <th className="py-2 px-2 text-left">Linha</th>
                      <th className="py-2 px-2 text-left">Nome</th>
                      <th className="py-2 px-2 text-left">{cfg.keyLabel}</th>
                      <th className="py-2 px-2 text-left">Situação</th>
                      <th className="py-2 px-2 text-left">Ação</th>
                      <th className="py-2 px-2 text-left">O que muda</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {visibleRows.length === 0 && (
                      <tr>
                        <td colSpan={7} className="py-6 text-center text-slate-400">
                          Nenhuma linha neste filtro.
                        </td>
                      </tr>
                    )}
                    {visibleRows.map((r) => {
                      const info = STATUS_INFO[r.status];
                      const action = effectiveAction(r);
                      const changes = action === 'MERGE' ? r.merge_changes : action === 'UPDATE' ? r.changes : [];
                      const isOpen = expanded[r.index];
                      const canExpand = r.existing || r.errors.length || r.warnings.length;
                      return (
                        <React.Fragment key={r.index}>
                          <tr className={action === 'IGNORE' || action === 'ERROR' ? 'bg-slate-50/60 text-slate-500' : ''}>
                            <td className="py-2 px-2">
                              {canExpand ? (
                                <button type="button" onClick={() => setExpanded({ ...expanded, [r.index]: !isOpen })} className="text-slate-400 hover:text-slate-700">
                                  {isOpen ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
                                </button>
                              ) : null}
                            </td>
                            <td className="py-2 px-2 font-mono">{r.line}</td>
                            <td className="py-2 px-2 font-semibold text-slate-900">{r.data.name || <em className="text-slate-400">(sem nome)</em>}</td>
                            <td className="py-2 px-2 font-mono">{r.data[cfg.keyField] || '—'}</td>
                            <td className="py-2 px-2">
                              <span className={`inline-block px-2 py-0.5 rounded-md border text-[11px] font-bold ${info.badge}`}>
                                {r.status === 'ERROR' ? `Erro: ${r.errors[0]}` : info.label}
                              </span>
                              {r.status === 'DUP_FILE' && r.existing && (
                                <span className={`ml-1 inline-block px-2 py-0.5 rounded-md border text-[11px] font-bold ${STATUS_INFO.EXISTS.badge}`}>Já existe</span>
                              )}
                            </td>
                            <td className="py-2 px-2">
                              {r.status === 'ERROR' ? (
                                <span className="text-rose-700 font-semibold">Não importa</span>
                              ) : (
                                <div className="flex flex-col gap-1">
                                  {r.dup_group && (
                                    <label className="inline-flex items-center gap-1 cursor-pointer">
                                      <input
                                        type="radio"
                                        name={`grp-${r.dup_group}`}
                                        checked={chosenInGroup[r.dup_group] === r.index}
                                        onChange={() => setChosenInGroup({ ...chosenInGroup, [r.dup_group]: r.index })}
                                      />
                                      Usar esta linha
                                    </label>
                                  )}
                                  {r.existing && !(r.dup_group && chosenInGroup[r.dup_group] !== r.index) ? (
                                    <select
                                      value={action}
                                      onChange={(e) => setActions({ ...actions, [r.index]: e.target.value })}
                                      className="px-2 py-1 rounded border border-slate-300 bg-white text-xs"
                                    >
                                      <option value="IGNORE">Ignorar</option>
                                      {canEdit && <option value="UPDATE">Atualizar</option>}
                                      {canEdit && <option value="MERGE">Mesclar</option>}
                                    </select>
                                  ) : (
                                    <span className={action === 'CREATE' ? 'text-emerald-700 font-semibold' : ''}>{ACTION_LABELS[action]}</span>
                                  )}
                                </div>
                              )}
                            </td>
                            <td className="py-2 px-2 text-slate-600">
                              {r.existing && (action === 'UPDATE' || action === 'MERGE')
                                ? changes.length
                                  ? changes.map((c) => fieldLabels[c.field] || c.field).join(', ')
                                  : 'Nada muda'
                                : ''}
                            </td>
                          </tr>
                          {isOpen && (
                            <tr className="bg-slate-50">
                              <td></td>
                              <td colSpan={6} className="py-2 px-2 space-y-1">
                                {r.errors.map((e, i) => (
                                  <p key={`e${i}`} className="text-rose-700">• {e}</p>
                                ))}
                                {r.warnings.map((w, i) => (
                                  <p key={`w${i}`} className="text-amber-700">• {w}</p>
                                ))}
                                {r.status === 'DUP_FILE' && (
                                  <p className="text-purple-700">• O mesmo {cfg.keyLabel} aparece nas linhas {r.dup_lines.join(', ')}. Só a linha escolhida será usada.</p>
                                )}
                                {r.existing && (
                                  <div>
                                    <p className="font-semibold text-slate-700 mb-1">
                                      Cadastro atual: {r.existing.name} · {cfg.keyLabel} {r.existing[cfg.keyField]} · obra {projectCode(r.existing.project_id)}
                                    </p>
                                    {(action === 'MERGE' ? r.merge_changes : r.changes).length === 0 ? (
                                      <p className="text-slate-500">A planilha não traz nada diferente do cadastro atual.</p>
                                    ) : (
                                      <table className="text-xs">
                                        <tbody>
                                          {(action === 'MERGE' ? r.merge_changes : r.changes).map((c) => (
                                            <tr key={c.field}>
                                              <td className="pr-3 py-0.5 font-semibold text-slate-600">{fieldLabels[c.field] || c.field}</td>
                                              <td className="pr-2 py-0.5 text-slate-500 line-through">{showValue(c.field, c.from)}</td>
                                              <td className="pr-2 py-0.5">→</td>
                                              <td className="py-0.5 font-semibold text-slate-900">{showValue(c.field, c.to)}</td>
                                            </tr>
                                          ))}
                                        </tbody>
                                      </table>
                                    )}
                                    {action === 'IGNORE' && <p className="text-slate-500 mt-1">Com "Ignorar", nada disso é aplicado.</p>}
                                  </div>
                                )}
                              </td>
                            </tr>
                          )}
                        </React.Fragment>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </>
          )}

          {step === 'RESULT' && result && (
            <div className="space-y-3">
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                {[
                  ['Criados', result.created, 'text-emerald-700 bg-emerald-50 border-emerald-200'],
                  ['Atualizados', result.updated, 'text-sky-700 bg-sky-50 border-sky-200'],
                  ['Ignorados', result.ignored, 'text-slate-700 bg-slate-50 border-slate-200'],
                  ['Com erro', result.error, 'text-rose-700 bg-rose-50 border-rose-200']
                ].map(([label, n, cls]) => (
                  <div key={label} className={`p-3 rounded-xl border ${cls}`}>
                    <p className="text-2xl font-bold">{n}</p>
                    <p className="text-xs font-semibold">{label}</p>
                  </div>
                ))}
              </div>
              {result.options && (result.options.created.length > 0 || result.options.mapped.length > 0) && (
                <div className="p-3 rounded-xl border border-slate-200 bg-slate-50 text-xs space-y-1.5">
                  {[...new Set(result.options.created.map((c) => c.label))].map((label) => {
                    const items = result.options.created.filter((c) => c.label === label);
                    return (
                      <p key={label}>
                        <strong className="text-emerald-800">
                          {label} cadastrada{items.length === 1 ? '' : 's'} em Configurações ({items.length}):
                        </strong>{' '}
                        {items.map((c) => `${c.value}${c.behavior ? ` (${behaviorLabel(c.behavior).toLowerCase()})` : ''}`).join(' · ')}
                      </p>
                    );
                  })}
                  {result.options.mapped.length > 0 && (
                    <p>
                      <strong className="text-slate-800">Trocados pela opção escolhida:</strong>{' '}
                      {result.options.mapped.map((m) => `"${m.from}" → "${m.to}"`).join(' · ')}
                    </p>
                  )}
                </div>
              )}
              {resource === 'employees' && result.created + result.updated > 0 && (
                <p className="text-sm text-slate-600 flex items-center gap-1.5">
                  <CheckCircle2 className="w-4 h-4 text-emerald-600" /> O efetivo do RDO das obras afetadas foi recalculado.
                </p>
              )}
            </div>
          )}
        </div>

        <div className="px-5 py-3 border-t border-slate-200 flex flex-wrap items-center justify-between gap-2">
          <div>
            {step === 'REVIEW' && analysis?.summary.error > 0 && (
              <button type="button" onClick={downloadErrors} className="inline-flex items-center gap-1 text-xs font-semibold text-rose-700 hover:underline">
                <Download className="w-3.5 h-3.5" /> Baixar linhas com erro
              </button>
            )}
            {step === 'RESULT' && (
              <button type="button" onClick={downloadReport} className="inline-flex items-center gap-1 text-xs font-semibold text-slate-700 hover:underline">
                <Download className="w-3.5 h-3.5" /> Baixar relatório da importação
              </button>
            )}
          </div>
          <div className="flex gap-2">
            {step === 'FILE' && (
              <>
                <button type="button" onClick={onClose} className="px-4 py-2 rounded-lg border border-slate-300 text-slate-700 text-sm font-medium hover:bg-slate-50">
                  Cancelar
                </button>
                <button
                  type="button"
                  disabled={busy || !file}
                  onClick={handleAnalyze}
                  className="px-4 py-2 rounded-lg bg-amber-500 hover:bg-amber-600 disabled:opacity-50 text-slate-950 font-semibold text-sm"
                >
                  {busy ? 'Analisando...' : 'Analisar →'}
                </button>
              </>
            )}
            {step === 'MAPPING' && (
              <>
                <button type="button" onClick={() => setStep('FILE')} className="inline-flex items-center gap-1 px-4 py-2 rounded-lg border border-slate-300 text-slate-700 text-sm font-medium hover:bg-slate-50">
                  <ArrowLeft className="w-4 h-4" /> Voltar
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={handleMappingContinue}
                  className="px-4 py-2 rounded-lg bg-amber-500 hover:bg-amber-600 disabled:opacity-50 text-slate-950 font-semibold text-sm"
                >
                  {busy ? 'Analisando...' : 'Analisar →'}
                </button>
              </>
            )}
            {step === 'REVIEW' && (
              <>
                <button
                  type="button"
                  onClick={() => setStep(parsed?.recognized ? 'FILE' : 'MAPPING')}
                  className="inline-flex items-center gap-1 px-4 py-2 rounded-lg border border-slate-300 text-slate-700 text-sm font-medium hover:bg-slate-50"
                >
                  <ArrowLeft className="w-4 h-4" /> Voltar
                </button>
                <button
                  type="button"
                  disabled={busy || toImport === 0 || listPending > 0}
                  onClick={handleCommit}
                  className="px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white font-semibold text-sm"
                  title={`${counts.CREATE} novos · ${counts.UPDATE + counts.MERGE} atualizados · ${counts.IGNORE} ignorados`}
                >
                  {busy
                    ? 'Importando...'
                    : listPending > 0
                      ? `Decida ${listPending} valor${listPending === 1 ? '' : 'es'} parecido${listPending === 1 ? '' : 's'}`
                      : `Importar ${toImport} registro${toImport === 1 ? '' : 's'}`}
                </button>
              </>
            )}
            {step === 'RESULT' && (
              <button type="button" onClick={onClose} className="px-4 py-2 rounded-lg bg-[#1e3a5f] text-white font-semibold text-sm">
                Concluir
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

// Botões do cabeçalho do módulo: baixar modelo, exportar lista e importar planilha.
export default function SpreadsheetActions({ resource, projects, selectedProjectId, onImported }) {
  const cfg = RESOURCES[resource];
  const user = getStoredUser();
  const canCreate = can(user, cfg.moduleKey, 'create');
  const [open, setOpen] = useState(false);

  const fail = (err) => alert(`Não foi possível baixar o arquivo: ${err.message}`);
  const exportQuery = selectedProjectId && selectedProjectId !== 'ALL' ? `?projectId=${selectedProjectId}` : '';

  const btn = 'inline-flex items-center justify-center gap-1.5 px-3 py-2.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 font-semibold text-sm shadow-sm transition';

  return (
    <>
      <button
        type="button"
        className={btn}
        title="Planilha modelo para preencher e importar"
        onClick={() => downloadFile(`/api/${resource}/import/template`, `modelo_${cfg.fileName}.xlsx`).catch(fail)}
      >
        <Download className="w-4 h-4" /> Baixar modelo
      </button>
      <button
        type="button"
        className={btn}
        title="Baixa a lista atual no mesmo formato do modelo (dá para corrigir e importar de volta)"
        onClick={() => downloadFile(`/api/${resource}/export${exportQuery}`, `${cfg.fileName}.xlsx`).catch(fail)}
      >
        <FileSpreadsheet className="w-4 h-4" /> Exportar
      </button>
      {canCreate && (
        <button type="button" className={btn} onClick={() => setOpen(true)}>
          <Upload className="w-4 h-4" /> Importar
        </button>
      )}
      {open && (
        <ImportModal
          resource={resource}
          projects={projects}
          selectedProjectId={selectedProjectId}
          onClose={() => setOpen(false)}
          onImported={onImported}
        />
      )}
    </>
  );
}
