import { localDate } from '../lib/occurrenceReport';
import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import {
  FileText,
  Calendar as CalendarIcon,
  ChevronLeft,
  ChevronRight,
  Save,
  Printer,
  Sparkles,
  RefreshCw,
  Plus,
  Trash2,
  CheckCircle2,
  Building2,
  Lock,
  Unlock,
  Download,
  FileSpreadsheet,
  Check,
  X,
  AlertTriangle,
  AlertCircle,
  CalendarDays,
  FileStack,
  ClipboardCheck,
  Layers
} from 'lucide-react';
import { apiRequest, formatDateBR, can } from '../api';
import { useLoadState } from '../lib/useLoadState';
import { isFirstLoad, isRefreshing } from '../lib/loadState';
import { countRdos, finalOfTotalLabel, draftLabel, isFinalRdo, inPeriod } from '../lib/rdoCounts';
import { SkeletonBlock, LoadError, RefreshingBadge, EmptyState } from './LoadStates';
import RdoBatchConfirmModal from './RdoBatchConfirmModal';
import RdoMonthCalendar from './RdoMonthCalendar';
import MonthClosingModal from './MonthClosingModal';
import { ReportSheetDayPanel, sheetPrintRecord } from './RdoReportSheets';
import RecurringRdoActivitiesModal from './RecurringRdoActivitiesModal';
import { createLatestGate } from '../lib/latestGate';
import { parseReportLaudos, reportLaudosText } from '../lib/reportLaudos';

// photo_services vem como texto JSON da folha; undefined = tela sem base (o servidor não mexe na lista).
function photoServicesBase(raw) {
  if (Array.isArray(raw)) return raw;
  if (typeof raw !== 'string') return undefined;
  try {
    const v = JSON.parse(raw || '[]');
    return Array.isArray(v) ? v : undefined;
  } catch {
    return undefined;
  }
}

const WEEKDAYS = [
  { key: 0, label: 'DOM' },
  { key: 1, label: 'SEG' },
  { key: 2, label: 'TER' },
  { key: 3, label: 'QUA' },
  { key: 4, label: 'QUI' },
  { key: 5, label: 'SEX' },
  { key: 6, label: 'SÁB' }
];

const MONTHS_LIST = [
  { key: 'ALL', label: 'Todos os Meses' },
  { key: '01', label: '01 — Janeiro' },
  { key: '02', label: '02 — Fevereiro' },
  { key: '03', label: '03 — Março' },
  { key: '04', label: '04 — Abril' },
  { key: '05', label: '05 — Maio' },
  { key: '06', label: '06 — Junho' },
  { key: '07', label: '07 — Julho' },
  { key: '08', label: '08 — Agosto' },
  { key: '09', label: '09 — Setembro' },
  { key: '10', label: '10 — Outubro' },
  { key: '11', label: '11 — Novembro' },
  { key: '12', label: '12 — Dezembro' }
];

const WEATHER_CHOICES = [
  { key: 'BOM', label: 'BOM' },
  { key: 'INSTAVEL', label: 'INSTÁVEL' },
  { key: 'CHUVOSO', label: 'CHUVOSO' },
  { key: 'IMPRATICAVEL', label: 'IMPRATICÁVEL' }
];

// Precipitação no padrão da folha: "12,4 mm".
function formatMm(value) {
  if (value === null || value === undefined || value === '') return '';
  return `${Number(value).toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} mm`;
}

// Situação do dia (D2): trabalhado, parcial ou paralisado, com motivo.
const DAY_STATUS_CHOICES = [
  { key: 'TRABALHADO', label: 'TRABALHADO' },
  { key: 'PARCIAL', label: 'PARCIAL' },
  { key: 'PARALISADO', label: 'PARALISADO' }
];
export const STOPPAGE_REASONS = [
  { key: 'CHUVA', label: 'Chuva' },
  { key: 'FERIADO', label: 'Feriado' },
  { key: 'MANUTENCAO', label: 'Manutenção de equipamento' },
  { key: 'FALTA_MATERIAL', label: 'Falta de material' },
  { key: 'LIBERACAO_FISCALIZACAO', label: 'Liberação da fiscalização' },
  { key: 'OUTRO', label: 'Outro' }
];
const reasonLabel = (key) => (STOPPAGE_REASONS.find((r) => r.key === key)?.label || key || '').toUpperCase();

// Texto impresso nas observações da contratada para dia parcial ou paralisado.
export function stoppageNote(rdo) {
  if (!rdo || !rdo.day_status || rdo.day_status === 'TRABALHADO') return '';
  const detail = String(rdo.stoppage_detail || '').trim().toUpperCase();
  const motivo = `${reasonLabel(rdo.stoppage_reason || 'OUTRO')}${detail ? ` (${detail})` : ''}`;
  if (rdo.day_status === 'PARALISADO') return `DIA PARALISADO. MOTIVO: ${motivo}.`;
  const hours = Number(rdo.pluviometry?.hours_lost) || 0;
  return `PARALISAÇÃO PARCIAL. MOTIVO: ${motivo}${hours > 0 ? ` – ${String(hours).replace('.', ',')} H PARADAS` : ''}.`;
}

const monthLabel = (ym) => {
  const [y, m] = String(ym || '').split('-');
  return y && m ? `${m}/${y}` : '';
};

const WEATHER_LABELS = { BOM: 'BOM', INSTAVEL: 'INSTÁVEL', CHUVOSO: 'CHUVOSO', IMPRATICAVEL: 'IMPRATICÁVEL' };

function brDate(iso) {
  if (!iso || typeof iso !== 'string') return '';
  return iso.split('-').reverse().join('/');
}

function parseServices(raw) {
  if (!raw) return [];
  if (Array.isArray(raw)) return raw;
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return parsed;
    } catch {
      return raw.split('\n').map((s) => s.trim()).filter(Boolean);
    }
  }
  return [];
}

// Bloco "Profissionais/Equipamentos em atividade, Suficiente?, Presente?, Engenheiro preposto".
// Configuração sem a chave (emissões antigas, gravadas antes dela existir) continua mostrando o bloco.
const showResourcesBlock = (settings) => {
  const v = settings?.rdo_show_resources_block;
  return v === undefined || v === null ? true : Number(v) === 1;
};

const normService = (v) => String(v || '').trim().replace(/\s+/g, ' ').toUpperCase();
// Depois de salvar: o servidor devolve as atividades do dia e as descartadas já gravadas.
const savedRecurringState = (res) => ({
  recurring_for_day: Array.isArray(res?.recurring_for_day) ? res.recurring_for_day : [],
  recurring_ignored: Array.isArray(res?.recurring_ignored) ? res.recurring_ignored.map(Number) : [],
  recurring_unignored: []
});

const SIGNATORY_LABELS = [
  ['CONTRACT_MANAGER', 'Gerente de contrato'],
  ['REPRESENTATIVE', 'Engenheiro preposto'],
  ['SUPERVISOR_ENGINEER', 'Eng. da supervisora'],
  ['FISCAL_ENGINEER', 'Eng. fiscal do DER']
];

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

// Painel "Fontes deste dia": de onde vem cada informação da folha (fotos, efetivo, equipamentos,
// pluviometria e responsáveis). Não sai na impressão.
function SourcesPanel({ rdo, isLocked, missingPhotoServices, onInclude }) {
  const [open, setOpen] = useState(true);
  const wf = rdo.work_force_detail || {};
  const eq = rdo.equipment_detail || {};
  const sig = rdo.signatories || {};
  const stopped = rdo.day_status === 'PARALISADO';
  const mm = rdo.precipitation_mm;
  const hasMm = mm !== null && mm !== undefined && mm !== '';
  const chip = 'inline-flex items-center px-1.5 py-0.5 rounded bg-slate-100 text-slate-700 text-[10px] font-semibold';
  const card = 'rounded-lg border border-slate-200 bg-white p-2.5 space-y-1.5 min-w-0';
  const title = 'text-[10px] font-bold uppercase text-slate-500 flex items-center justify-between gap-2';

  return (
    <div className="bg-white p-3 sm:p-4 rounded-2xl border border-slate-200 shadow-xs print:hidden">
      <button
        type="button"
        onClick={() => setOpen(!open)}
        className="w-full flex items-center justify-between gap-2 text-left"
        aria-expanded={open}
      >
        <span className="text-xs font-bold text-slate-800 flex items-center gap-2">
          <Layers className="w-4 h-4 text-sky-600" /> Fontes deste dia
          {missingPhotoServices.length > 0 && !isLocked && (
            <span className="px-1.5 py-0.5 rounded-full bg-amber-100 text-amber-800 text-[10px] font-bold">
              {plural(missingPhotoServices.length, 'serviço novo', 'serviços novos')} nas fotos
            </span>
          )}
        </span>
        <span className="text-[11px] font-semibold text-slate-500">{open ? 'Ocultar' : 'Mostrar'}</span>
      </button>

      {open && (
        <div className="mt-3 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2 text-xs">
          <div className={card}>
            <div className={title}>
              <span>Fotos · Mód. 1</span>
              <span className="font-mono text-slate-900">{rdo.photos_count || 0}</span>
            </div>
            {(rdo.suggested_services || []).length === 0 ? (
              <p className="text-[11px] text-slate-500">Nenhuma foto com título neste dia.</p>
            ) : (
              <ul className="space-y-1">
                {(rdo.suggested_services || []).map((sv) => {
                  const missing = missingPhotoServices.includes(sv);
                  return (
                    <li key={sv} className="flex items-start justify-between gap-1.5 text-[11px]">
                      <span className={`min-w-0 break-words ${missing ? 'text-slate-900 font-semibold' : 'text-slate-500'}`}>{sv}</span>
                      {missing && !isLocked ? (
                        <button
                          type="button"
                          onClick={() => onInclude([sv])}
                          className="shrink-0 text-[10px] font-bold text-emerald-700 hover:underline"
                        >
                          Incluir
                        </button>
                      ) : (
                        <Check className="w-3.5 h-3.5 shrink-0 text-emerald-600" aria-label="Já está na folha" />
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
            {missingPhotoServices.length > 1 && !isLocked && (
              <button
                type="button"
                onClick={() => onInclude(missingPhotoServices)}
                className="text-[10px] font-bold text-emerald-700 hover:underline"
              >
                Incluir todos ({missingPhotoServices.length})
              </button>
            )}
          </div>

          <div className={card}>
            <div className={title}>
              <span>Profissionais · Mód. 4</span>
              <span className="font-mono text-slate-900">{rdo.work_force_count ?? 0}</span>
            </div>
            {stopped && <p className="text-[11px] text-amber-700">Dia paralisado: a folha mostra 0.</p>}
            <div className="flex flex-wrap gap-1">
              {(wf.by_role || []).map((r) => (
                <span key={r.label} className={chip}>
                  {r.count} {r.label}
                </span>
              ))}
              {(wf.by_role || []).length === 0 && <span className="text-[11px] text-slate-500">Ninguém ativo na obra nesta data.</span>}
            </div>
            {(wf.started_today > 0 || wf.left_today > 0) && (
              <p className="text-[10px] text-slate-500">
                {wf.started_today > 0 ? `${plural(wf.started_today, 'entrou', 'entraram')} hoje. ` : ''}
                {wf.left_today > 0 ? `${plural(wf.left_today, 'saiu', 'saíram')} hoje (ontem foi o último dia).` : ''}
              </p>
            )}
          </div>

          <div className={card}>
            <div className={title}>
              <span>Equipamentos · Mód. 5</span>
              <span className="font-mono text-slate-900">{rdo.equipment_count ?? 0}</span>
            </div>
            {stopped && <p className="text-[11px] text-amber-700">Dia paralisado: a folha mostra 0.</p>}
            <div className="flex flex-wrap gap-1">
              {(eq.by_category || []).map((c) => (
                <span key={c.label} className={chip}>
                  {c.count} {c.label}
                </span>
              ))}
              {(eq.by_category || []).length === 0 && (
                <span className="text-[11px] text-slate-500">Nenhum equipamento mobilizado nesta data.</span>
              )}
            </div>
            {eq.in_maintenance_today > 0 && (
              <p className="text-[10px] text-amber-700">
                {plural(eq.in_maintenance_today, 'equipamento', 'equipamentos')} da obra em manutenção / indisponível neste dia.
              </p>
            )}
          </div>

          <div className={card}>
            <div className={title}>
              <span>Pluviometria · Mód. 7</span>
              <span className="font-mono text-slate-900 whitespace-nowrap shrink-0">{hasMm ? `${String(mm).replace('.', ',')} mm` : '—'}</span>
            </div>
            {hasMm ? (
              <p className="text-[11px] text-slate-600">
                Clima sugerido: <strong>{WEATHER_LABELS[rdo.suggested_weather] || '—'}</strong>
                {rdo.weather_manual ? ' (ajustado à mão na folha)' : ''}
              </p>
            ) : (
              <p className="text-[11px] text-rose-700">Sem lançamento de chuva neste dia. O mês só fecha com todos os dias lançados.</p>
            )}
          </div>

          <div className={card}>
            <div className={title}>
              <span>Responsáveis · Mód. 8</span>
            </div>
            <ul className="space-y-0.5">
              {SIGNATORY_LABELS.map(([key, label]) => (
                <li key={key} className="text-[11px] leading-tight">
                  <span className="text-slate-500">{label}: </span>
                  <span className={sig[key] ? 'font-semibold text-slate-900' : 'text-rose-700'}>{sig[key] || 'não cadastrado'}</span>
                </li>
              ))}
            </ul>
          </div>
        </div>
      )}
    </div>
  );
}

export default function RdoView({ projects, selectedProjectId, currentUser }) {
  // Permissões do perfil de acesso (o servidor também confere)
  const canCreateRdo = can(currentUser, 'RDO', 'create');
  const canEditRdo = can(currentUser, 'RDO', 'edit');
  const canDeleteRdo = can(currentUser, 'RDO', 'delete');
  const canFinalizeRdo = can(currentUser, 'RDO', 'finalize');
  const canReopenRdo = can(currentUser, 'RDO', 'reopen');
  const canBatchRdo = can(currentUser, 'RDO', 'batch');
  const [targetProjectId, setTargetProjectId] = useState(
    selectedProjectId !== 'ALL' ? selectedProjectId : (projects[0]?.id || '')
  );

  // A folha abre no dia local, inclusive depois das 21h no Brasil.
  const [today] = useState(() => localDate(new Date()));
  const [year, month] = today.split('-');
  const [selectedYear, setSelectedYear] = useState(year);
  const [selectedMonth, setSelectedMonth] = useState(month);
  const [fromDate, setFromDate] = useState(today.slice(0, 7) + '-01');
  const [toDate, setToDate] = useState(() => localDate(new Date(Number(year), Number(month), 0)));
  const [currentDate, setCurrentDate] = useState(today);
  const [calendarOpen, setCalendarOpen] = useState(false);
  const [calMonth, setCalMonth] = useState(Number(month) - 1);
  const [calYear, setCalYear] = useState(Number(year));
  const calendarRef = useRef(null);

  // Loading & Action states
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [batchActionLoading, setBatchActionLoading] = useState(false);
  const [successMessage, setSuccessMessage] = useState('');
  const [errorMessage, setErrorMessage] = useState('');
  const [validationIssues, setValidationIssues] = useState([]);

  // Campo "Relatório fotográfico" do Módulo 2: vazio = folha diária; um relatório = RDO próprio dele.
  const [reportOptions, setReportOptions] = useState([]);
  const [reportId, setReportId] = useState('');
  const [reportPayload, setReportPayload] = useState(null);
  const [reportGenerating, setReportGenerating] = useState(false);

  // Lista de RDOs e resumo de fotos por data da obra: carregando / pronto / erro, sempre da obra
  // selecionada (dados de outra obra nunca aparecem enquanto a nova carrega).
  const [rdoListState, runRdoListLoad] = useLoadState();
  const rdoListMatches = rdoListState.key === String(targetProjectId) && rdoListState.data;
  const existingRdos = useMemo(() => (rdoListMatches ? rdoListState.data.list : []), [rdoListMatches, rdoListState.data]);
  const photoDatesSummary = useMemo(
    () => (rdoListMatches ? rdoListState.data.photoDates : []),
    [rdoListMatches, rdoListState.data]
  );

  // State of the selected day's RDO
  const [dayExists, setDayExists] = useState(false);
  const [rdoData, setRdoData] = useState({
    id: null,
    project_id: '',
    project_code: '',
    project_name: '',
    folio_number: 1,
    rdo_date: '',
    weather_condition: 'BOM',
    weather_manual: 0,
    suggested_weather: null,
    precipitation_mm: null,
    precipitation_input: '',
    day_status: 'TRABALHADO',
    stoppage_reason: '',
    stoppage_detail: '',
    month_closure: null,
    work_code: '',
    work_force_count: 0,
    work_force_detail: null,
    equipment_count: 0,
    equipment_detail: null,
    work_force_sufficient: 1,
    representative_engineer: '',
    representative_present: 1,
    contractor_notes: '',
    supervisor_notes: '',
    fiscal_notes: '',
    services_developed: [],
    recurring_suggestions: [],
    recurring_for_day: [],
    recurring_ignored: [],
    recurring_unignored: [],
    status: 'draft',
    final_signature: '',
    finalized_at: '',
    reopened_reason: '',
    photos_count: 0,
    available_photos: [],
    suggested_services: [],
    settings: {}
  });

  // 12 lines slots per page (reduzido de 20 para 12 conforme solicitado)
  const [servicesLines, setServicesLines] = useState(Array(12).fill(''));

  // Batch Generation Modal State
  const [batchModalOpen, setBatchModalOpen] = useState(false);
  const [batchDefaults, setBatchDefaults] = useState({
    professionals: '',
    sufficient: 'SIM',
    present: 'SIM',
    contractorNotes: '',
    weather: 'BOM'
  });
  const [includeEmptyBatch, setIncludeEmptyBatch] = useState(false);
  const [recurringActivitiesOpen, setRecurringActivitiesOpen] = useState(false);
  const [recurringReviewOpen, setRecurringReviewOpen] = useState(false);

  // Export Modal State
  const [exportModalOpen, setExportModalOpen] = useState(false);
  const [exportScope, setExportScope] = useState('period'); // 'month' | 'period' | 'current'

  // Sync calMonth/calYear when currentDate changes
  useEffect(() => {
    if (currentDate) {
      const [y, m] = currentDate.split('-').map(Number);
      if (y && m) {
        setCalYear(y);
        setCalMonth(m - 1);
      }
    }
  }, [currentDate]);

  // Close calendar popover on outside click
  useEffect(() => {
    function handleClickOutside(e) {
      if (calendarRef.current && !calendarRef.current.contains(e.target)) {
        setCalendarOpen(false);
      }
    }
    if (calendarOpen) {
      document.addEventListener('mousedown', handleClickOutside);
    }
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
    };
  }, [calendarOpen]);

  // Update targetProjectId if prop changes
  useEffect(() => {
    if (selectedProjectId !== 'ALL' && selectedProjectId) {
      setTargetProjectId(selectedProjectId);
    } else if (!targetProjectId && projects.length > 0) {
      setTargetProjectId(projects[0].id);
    }
  }, [selectedProjectId, projects, targetProjectId]);

  // Maps for fast O(1) calendar indicators
  const rdosMap = useMemo(() => {
    const map = new Map();
    existingRdos.forEach((r) => map.set(r.rdo_date, r));
    return map;
  }, [existingRdos]);

  const photoDatesMap = useMemo(() => {
    const map = new Map();
    photoDatesSummary.forEach((p) => map.set(p.date, p.photo_count));
    return map;
  }, [photoDatesSummary]);

  // Load existing RDO records and photo dates summary for the project
  const loadExistingRdos = useCallback(
    (pid) => {
      if (!pid) return Promise.resolve();
      return runRdoListLoad(String(pid), async () => {
        const [list, pDates] = await Promise.all([
          apiRequest(`/api/rdo?projectId=${pid}&order=ASC`),
          apiRequest(`/api/rdo/photo-dates?projectId=${pid}`)
        ]);
        return { list: list || [], photoDates: pDates.dates || [] };
      });
    },
    [runRdoListLoad]
  );

  // Só a resposta da última obra/data pedida pode preencher a tela: uma resposta antiga que chega
  // depois (troca rápida de dia ou de obra) é descartada.
  const dayGateRef = useRef(null);
  if (!dayGateRef.current) dayGateRef.current = createLatestGate();

  // Load RDO detail for current date
  const loadRdoForDate = useCallback(async (date, pid) => {
    if (!pid || !date) return;
    const ticket = dayGateRef.current.next(`${pid}|${date}`);
    setLoading(true);
    setErrorMessage('');
    setValidationIssues([]);
    try {
      const data = await apiRequest(`/api/rdo/by-date?projectId=${pid}&date=${date}`);
      if (!dayGateRef.current.isCurrent(ticket)) return;
      setDayExists(Boolean(data.exists));

      const parsedServices = parseServices(data.services_developed);

      // Ensure at least 12 slots (multiple of 12 for pages)
      const initialSlots = Array(Math.max(12, Math.ceil(parsedServices.length / 12) * 12)).fill('');
      parsedServices.forEach((s, idx) => {
        initialSlots[idx] = s;
      });

      setRdoData({
        ...data,
        services_developed: parsedServices,
        recurring_suggestions: Array.isArray(data.recurring_suggestions) ? data.recurring_suggestions : [],
        recurring_for_day: Array.isArray(data.recurring_for_day) ? data.recurring_for_day : [],
        recurring_ignored: Array.isArray(data.recurring_ignored) ? data.recurring_ignored.map(Number) : [],
        recurring_unignored: [],
        weather_condition: data.weather_condition || 'BOM',
        status: data.status || 'draft'
      });
      setServicesLines(initialSlots);
    } catch (err) {
      if (!dayGateRef.current.isCurrent(ticket)) return;
      setErrorMessage(err.message || 'Erro ao carregar RDO desta data.');
    } finally {
      if (dayGateRef.current.isCurrent(ticket)) setLoading(false);
    }
  }, []);

  // When project or current date changes, fetch data
  useEffect(() => {
    if (targetProjectId) {
      loadExistingRdos(targetProjectId);
    }
  }, [targetProjectId, loadExistingRdos]);

  useEffect(() => {
    if (targetProjectId && currentDate) {
      loadRdoForDate(currentDate, targetProjectId);
    }
  }, [targetProjectId, currentDate, loadRdoForDate]);

  // Efetivo dinâmico: ao voltar para a tela (outra aba/janela), atualiza só o número de profissionais
  // com o quadro atual do Módulo 4, sem descartar o que está sendo digitado na folha.
  useEffect(() => {
    if (!targetProjectId || !currentDate) return undefined;
    const refreshWorkForce = async () => {
      if (document.visibilityState === 'hidden') return;
      const key = `${targetProjectId}|${currentDate}`;
      try {
        const data = await apiRequest(`/api/rdo/by-date?projectId=${targetProjectId}&date=${currentDate}`);
        // Resposta de outra obra/data (o usuário já trocou): descarta.
        if (dayGateRef.current.currentKey() !== key) return;
        setRdoData((prev) => {
          if (prev.rdo_date !== currentDate || String(prev.project_id) !== String(targetProjectId)) return prev;
          // Pluviometria lançada ou alterada em outra tela: atualiza a precipitação e, se o clima
          // não foi ajustado à mão, também o clima sugerido.
          const followsPluviometry = prev.status !== 'final' && !prev.weather_manual && data.suggested_weather;
          return {
            ...prev,
            work_force_count: data.work_force_count,
            work_force_detail: data.work_force_detail,
            equipment_count: data.equipment_count,
            equipment_detail: data.equipment_detail,
            resources: data.resources,
            pending_updates: data.pending_updates || prev.pending_updates,
            precipitation_mm: data.precipitation_mm,
            suggested_weather: data.suggested_weather,
            pluviometry: data.pluviometry,
            rain_station_name: data.rain_station_name,
            precipitation_input: data.precipitation_mm == null ? prev.precipitation_input : '',
            weather_condition: followsPluviometry ? data.suggested_weather : prev.weather_condition
          };
        });
      } catch {
        // silencioso: a próxima carga da folha corrige
      }
    };
    window.addEventListener('focus', refreshWorkForce);
    document.addEventListener('visibilitychange', refreshWorkForce);
    return () => {
      window.removeEventListener('focus', refreshWorkForce);
      document.removeEventListener('visibilitychange', refreshWorkForce);
    };
  }, [targetProjectId, currentDate]);

  // Handle Quick Year / Month Filter Changes
  const handleYearFilterChange = (yr) => {
    setSelectedYear(yr);
    if (yr === 'ALL') {
      setFromDate('2024-01-01');
      setToDate('2030-12-31');
    } else {
      if (selectedMonth === 'ALL') {
        setFromDate(`${yr}-01-01`);
        setToDate(`${yr}-12-31`);
      } else {
        const lastDay = new Date(Number(yr), Number(selectedMonth), 0).getDate();
        setFromDate(`${yr}-${selectedMonth}-01`);
        setToDate(`${yr}-${selectedMonth}-${String(lastDay).padStart(2, '0')}`);
      }
    }
  };

  const handleMonthFilterChange = (mo) => {
    setSelectedMonth(mo);
    const yr = selectedYear === 'ALL' ? year : selectedYear;
    if (mo === 'ALL') {
      setFromDate(`${yr}-01-01`);
      setToDate(`${yr}-12-31`);
    } else {
      const lastDay = new Date(Number(yr), Number(mo), 0).getDate();
      setFromDate(`${yr}-${mo}-01`);
      setToDate(`${yr}-${mo}-${String(lastDay).padStart(2, '0')}`);
    }
  };

  // Day navigation handlers
  const handleShiftDate = (days) => {
    const [y, m, d] = currentDate.split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d));
    dt.setUTCDate(dt.getUTCDate() + days);
    setCurrentDate(dt.toISOString().slice(0, 10));
  };

  const handleSetToday = () => {
    const now = localDate(new Date());
    setCurrentDate(now);
  };

  useEffect(() => {
    setReportId('');
    setReportPayload(null);
    setReportOptions([]);
    if (!targetProjectId || targetProjectId === 'ALL') return;
    let alive = true;
    apiRequest(`/api/photos/reports?projectId=${targetProjectId}`)
      .then((list) => alive && setReportOptions(Array.isArray(list) ? list : []))
      .catch(() => alive && setReportOptions([]));
    return () => {
      alive = false;
    };
  }, [targetProjectId]);

  const loadReportPayload = useCallback(async (rid) => {
    if (!rid) {
      setReportPayload(null);
      return;
    }
    try {
      setReportPayload(await apiRequest(`/api/rdo/report-sheets?reportId=${rid}`));
    } catch (err) {
      setErrorMessage(err.message || 'Erro ao carregar as folhas do relatório.');
    }
  }, []);

  useEffect(() => {
    setReportPayload(null);
    loadReportPayload(reportId);
  }, [reportId, loadReportPayload]);

  // Ao escolher o relatório, abre a primeira folha dele se o dia aberto não tem folha.
  const reportJumpRef = useRef('');
  useEffect(() => {
    if (!reportId || !reportPayload || reportJumpRef.current === reportId) return;
    reportJumpRef.current = reportId;
    const dates = (reportPayload.sheets || []).map((sh) => sh.rdo_date);
    if (dates.length && !dates.includes(currentDate)) setCurrentDate(dates[0]);
  }, [reportId, reportPayload, currentDate]);
  useEffect(() => {
    if (!reportId) reportJumpRef.current = '';
  }, [reportId]);

  const handleGenerateReportSheets = async () => {
    setReportGenerating(true);
    try {
      setReportPayload(await apiRequest('/api/rdo/report-sheets/generate', { method: 'POST', body: JSON.stringify({ report_id: Number(reportId) }) }));
    } catch (err) {
      setErrorMessage(err.message || 'Erro ao gerar as folhas do relatório.');
    } finally {
      setReportGenerating(false);
    }
  };

  // Calendário e contagem: folhas diárias ou, com relatório escolhido, as folhas dele.
  const calendarRdos = useMemo(
    () => (reportId ? (reportPayload?.sheets || []).map((sh) => ({ id: sh.id, rdo_date: sh.rdo_date, folio_number: sh.folio_number, status: sh.status })) : existingRdos),
    [reportId, reportPayload, existingRdos]
  );

  // Filtered RDO pills within interval
  const filteredRdos = useMemo(() => {
    return calendarRdos.filter((r) => inPeriod(r.rdo_date, fromDate, toDate));
  }, [calendarRdos, fromDate, toDate]);

  // Contagem do intervalo: mesma regra do painel (lib/rdoCounts), mesmo escopo da lista acima.
  const periodCounts = useMemo(() => countRdos(calendarRdos, { fromDate, toDate }), [calendarRdos, fromDate, toDate]);

  // Count how many photo dates exist in current selected period
  const photoDatesInPeriod = useMemo(() => {
    return photoDatesSummary.filter((p) => {
      if (fromDate && p.date < fromDate) return false;
      if (toDate && p.date > toDate) return false;
      return true;
    });
  }, [photoDatesSummary, fromDate, toDate]);

  // Total days in selected period
  const totalDaysInPeriod = useMemo(() => {
    if (!fromDate || !toDate || fromDate > toDate) return 0;
    const start = new Date(fromDate + 'T12:00:00Z');
    const end = new Date(toDate + 'T12:00:00Z');
    return Math.round((+end - +start) / 86400000) + 1;
  }, [fromDate, toDate]);

  // Check validation issues for finalizing RDO
  const checkRdoIssues = () => {
    const issues = [];
    if (!rdoData.weather_condition) {
      issues.push('Selecione a condição climática do dia (BOM, INSTÁVEL, CHUVOSO ou IMPRATICÁVEL).');
    }
    if (rdoData.work_force_count === null || rdoData.work_force_count === undefined || rdoData.work_force_count === '') {
      issues.push('Informe a quantidade de profissionais em atividade (ou 0 caso não tenha havido expediente).');
    }
    if (rdoData.work_force_sufficient === undefined || rdoData.work_force_sufficient === null) {
      issues.push('Informe se a equipe de trabalho foi suficiente (SIM / NÃO).');
    }
    if (rdoData.representative_present === undefined || rdoData.representative_present === null) {
      issues.push('Informe se o engenheiro preposto esteve presente na obra (SIM / NÃO).');
    }
    if ((rdoData.recurring_suggestions || []).length > 0) {
      issues.push('Revise as sugestões de atividades recorrentes: inclua ou ignore cada uma antes de finalizar.');
    }

    const cleanLines = servicesLines.map((s) => String(s || '').trim()).filter(Boolean);
    const photoCount = rdoData.photos_count || 0;

    if (photoCount === 0 && cleanLines.length === 0 && !String(rdoData.contractor_notes || '').trim()) {
      issues.push('Dia sem fotos e sem serviços: informe nas Observações da Contratada o motivo (chuva, domingo, feriado, etc.).');
    }

    return issues;
  };

  // ============================================================================
  // ACTION A: CREATE SINGLE RDO FOR CURRENT DAY
  // ============================================================================
  const handleCreateRdoForCurrentDate = async () => {
    setSaving(true);
    setErrorMessage('');
    setSuccessMessage('');
    try {
      const suggested = rdoData.suggested_services || [];
      const cleanServices = suggested.length > 0 ? suggested : [];

      const payload = {
        project_id: targetProjectId,
        folio_number: rdoData.folio_number || 1,
        rdo_date: currentDate,
        weather_condition: rdoData.weather_condition || 'BOM',
        weather_manual: rdoData.weather_manual ? 1 : 0,
        day_status: rdoData.day_status || 'TRABALHADO',
        stoppage_reason: rdoData.stoppage_reason || '',
        stoppage_detail: rdoData.stoppage_detail || '',
        precipitation_mm:
          rdoData.precipitation_mm === null || rdoData.precipitation_mm === undefined
            ? rdoData.precipitation_input === ''
              ? null
              : rdoData.precipitation_input
            : undefined,
        work_code: rdoData.work_code || '',
        work_force_count: Number(rdoData.work_force_count) || 0,
        work_force_sufficient: rdoData.work_force_sufficient ? 1 : 0,
        representative_engineer:
          rdoData.representative_engineer || rdoData.signatories?.REPRESENTATIVE || rdoData.settings?.contractor_representative || '',
        representative_present: rdoData.representative_present ? 1 : 0,
        contractor_notes: rdoData.contractor_notes || '',
        supervisor_notes: rdoData.supervisor_notes || rdoData.settings?.regional_superintendency || 'DER/PR SUPERINTENDÊNCIA REGIONAL NOROESTE',
        fiscal_notes: rdoData.fiscal_notes || '',
        services_developed: cleanServices,
        recurring_suggestions: rdoData.recurring_suggestions || [],
        recurring_ignored: rdoData.recurring_ignored || [],
        recurring_unignored: rdoData.recurring_unignored || [],
        status: 'draft'
      };

      const res = await apiRequest('/api/rdo', {
        method: 'POST',
        body: JSON.stringify(payload)
      });

      setDayExists(true);
      setRdoData((prev) => ({
        ...prev,
        ...res,
        services_developed: cleanServices,
        recurring_suggestions: res.recurring_suggestions || [],
        ...savedRecurringState(res),
        status: 'draft'
      }));

      const newSlots = Array(Math.max(12, Math.ceil(cleanServices.length / 12) * 12)).fill('');
      cleanServices.forEach((s, idx) => {
        newSlots[idx] = s;
      });
      setServicesLines(newSlots);

      setSuccessMessage(`RDO Folha Nº ${res.folio_number} criado com sucesso em modo Rascunho!`);
      setTimeout(() => setSuccessMessage(''), 4000);
      loadExistingRdos(targetProjectId);
    } catch (err) {
      setErrorMessage(err.message || 'Erro ao criar RDO.');
    } finally {
      setSaving(false);
    }
  };

  // ============================================================================
  // GERAÇÃO EM LOTE: as três entradas (dias com fotos, todos os dias, modal com padrões)
  // abrem a mesma confirmação com prévia. Nada é gravado antes do "Confirmar geração".
  // ============================================================================
  const STANDARD_BATCH_DEFAULTS = { weather: 'BOM', sufficient: 'SIM', present: 'SIM', contractorNotes: '' };
  const [batchConfirm, setBatchConfirm] = useState(null);

  const openBatchConfirm = (includeEmpty, defaults = STANDARD_BATCH_DEFAULTS) => {
    setErrorMessage('');
    setBatchConfirm({
      project_id: targetProjectId,
      fromDate,
      toDate,
      include_empty: includeEmpty,
      defaults
    });
  };

  // ACTION B: dias com fotos do período
  const handleGenerateRdoForPhotoDaysInPeriod = () => openBatchConfirm(false);

  // ACTION C: todos os dias do período (envio mensal completo)
  const handleGenerateCompleteRdoForEveryDayInPeriod = () => openBatchConfirm(true);

  // Depois da geração (com sucesso ou não), recarrega a lista. A folha aberta só muda se houve criação.
  const handleBatchFinished = async (result) => {
    setBatchActionLoading(true);
    try {
      await loadExistingRdos(targetProjectId);
      const created = result?.created || [];
      if (created.length > 0) {
        setCurrentDate(created[0]);
      } else {
        await loadRdoForDate(currentDate, targetProjectId);
      }
    } finally {
      setBatchActionLoading(false);
    }
  };

  // Save RDO as Draft or Final
  const handleSaveRdo = async (newStatus = 'draft', reopenReason = '') => {
    setSaving(true);
    setErrorMessage('');
    setSuccessMessage('');
    setValidationIssues([]);
    try {
      const cleanServices = servicesLines.map((s) => String(s || '').trim()).filter(Boolean);

      const payload = {
        project_id: targetProjectId,
        folio_number: rdoData.folio_number || 1,
        rdo_date: currentDate,
        weather_condition: rdoData.weather_condition || 'BOM',
        weather_manual: rdoData.weather_manual ? 1 : 0,
        day_status: rdoData.day_status || 'TRABALHADO',
        stoppage_reason: rdoData.stoppage_reason || '',
        stoppage_detail: rdoData.stoppage_detail || '',
        precipitation_mm:
          rdoData.precipitation_mm === null || rdoData.precipitation_mm === undefined
            ? rdoData.precipitation_input === ''
              ? null
              : rdoData.precipitation_input
            : undefined,
        work_code: rdoData.work_code || '',
        work_force_count: Number(rdoData.work_force_count) || 0,
        work_force_sufficient: rdoData.work_force_sufficient ? 1 : 0,
        representative_engineer: rdoData.representative_engineer || '',
        representative_present: rdoData.representative_present ? 1 : 0,
        contractor_notes: rdoData.contractor_notes || '',
        supervisor_notes: rdoData.supervisor_notes || '',
        fiscal_notes: rdoData.fiscal_notes || '',
        services_developed: cleanServices,
        // Serviços das fotos quando a folha foi carregada: o servidor reaplica o que as fotos mudaram depois.
        photo_services_base: photoServicesBase(rdoData.photo_services),
        recurring_suggestions: rdoData.recurring_suggestions || [],
        recurring_ignored: rdoData.recurring_ignored || [],
        recurring_unignored: rdoData.recurring_unignored || [],
        status: newStatus,
        reopened_reason: reopenReason
      };

      const res = await apiRequest('/api/rdo', {
        method: 'POST',
        body: JSON.stringify(payload)
      });

      setDayExists(true);
      // O servidor pode ter ajustado a lista (foto renomeada/excluída enquanto a tela estava aberta).
      const savedServices = res.services_developed !== undefined ? parseServices(res.services_developed) : cleanServices;
      if (savedServices.join('\n') !== cleanServices.join('\n')) {
        const slots = Array(Math.max(servicesLines.length, Math.ceil(savedServices.length / 12) * 12, 12)).fill('');
        savedServices.forEach((sv, idx) => {
          slots[idx] = sv;
        });
        setServicesLines(slots);
      }
      setRdoData((prev) => ({
        ...prev,
        ...res,
        services_developed: savedServices,
        recurring_suggestions: res.recurring_suggestions || [],
        ...savedRecurringState(res),
        status: res.status || newStatus
      }));

      if (newStatus === 'final') {
        setSuccessMessage(`RDO Folha Nº ${res.folio_number} FINALIZADO com sucesso! Folha bloqueada para edições.`);
      } else {
        setSuccessMessage(
          reopenReason
            ? `RDO Folha Nº ${res.folio_number} reaberto para correções.`
            : `RDO Folha Nº ${res.folio_number} salvo em Rascunho com sucesso!`
        );
      }
      setTimeout(() => setSuccessMessage(''), 4000);
      loadExistingRdos(targetProjectId);
    } catch (err) {
      setErrorMessage(err.message || 'Erro ao salvar RDO.');
    } finally {
      setSaving(false);
    }
  };

  // Finalize RDO (with issue verification)
  const handleFinalizeRdo = () => {
    const issues = checkRdoIssues();
    if (issues.length > 0) {
      setValidationIssues(issues);
      return;
    }
    handleSaveRdo('final');
  };

  // Reopen RDO for editing
  const handleReopenRdo = () => {
    const reason = window.prompt('Informe o motivo da reabertura desta folha (fica registrado no histórico):', '');
    if (reason === null) return;
    if (!reason.trim()) {
      alert('O motivo da reabertura é obrigatório.');
      return;
    }
    handleSaveRdo('draft', reason.trim());
  };

  // Sync services from photo catalog for current day
  const handleSyncWithPhotos = async () => {
    setSyncing(true);
    setErrorMessage('');
    try {
      const res = await apiRequest('/api/rdo/sync-services', {
        method: 'POST',
        body: JSON.stringify({ project_id: targetProjectId, rdo_date: currentDate })
      });
      const incoming = res.services || [];
      if (incoming.length === 0) {
        alert('Nenhuma fotografia registrada nesta data para esta obra.');
      } else {
        const newSlots = Array(Math.max(12, Math.ceil(incoming.length / 12) * 12)).fill('');
        incoming.forEach((s, idx) => {
          newSlots[idx] = s;
        });
        setServicesLines(newSlots);
        setSuccessMessage(`${incoming.length} serviço(s) sincronizado(s) das fotografias do dia!`);
        setTimeout(() => setSuccessMessage(''), 4000);
      }
    } catch (err) {
      setErrorMessage(err.message);
    } finally {
      setSyncing(false);
    }
  };

  // Delete current RDO
  const handleDeleteRdo = async () => {
    if (!rdoData.id) return;
    if (!confirm(`Deseja realmente excluir a Folha Nº ${rdoData.folio_number} (${brDate(currentDate)})?`)) {
      return;
    }
    try {
      setLoading(true);
      await apiRequest(`/api/rdo/${rdoData.id}`, { method: 'DELETE' });
      setSuccessMessage(`RDO da data ${brDate(currentDate)} excluído com sucesso.`);
      setTimeout(() => setSuccessMessage(''), 4000);
      await loadExistingRdos(targetProjectId);
      await loadRdoForDate(currentDate, targetProjectId);
    } catch (err) {
      setErrorMessage(err.message || 'Erro ao excluir RDO.');
    } finally {
      setLoading(false);
    }
  };

  // Open Batch Generation Modal (Header Button)
  const handleOpenBatchModal = () => {
    setBatchModalOpen(true);
  };

  // Modal de padrões do lote: segue para a confirmação com prévia (não grava nada aqui).
  const handleExecuteBatchModal = () => {
    setBatchModalOpen(false);
    openBatchConfirm(includeEmptyBatch, batchDefaults);
  };

  // Line changes
  const handleLineTextChange = (index, value) => {
    if (rdoData.status === 'final') return;
    const updated = [...servicesLines];
    updated[index] = value;
    setServicesLines(updated);
  };

  // Apaga a linha e sobe as de baixo. Se era uma atividade recorrente, ela fica como descartada neste dia.
  const handleRemoveLine = (index) => {
    if (isLocked) return;
    const text = servicesLines[index];
    const rule = (rdoData.recurring_for_day || []).find((r) => normService(r.activity) === normService(text));
    setServicesLines((prev) => {
      const next = prev.filter((_, i) => i !== index);
      while (next.length < 12 || next.length % 12 !== 0) next.push('');
      return next;
    });
    if (rule) markRecurring(rule, 'ignored');
  };

  const handleAddLine = () => {
    if (rdoData.status === 'final') return;
    setServicesLines((prev) => [...prev, '']);
  };

  const handleAddNextPage = () => {
    if (rdoData.status === 'final') return;
    setServicesLines((prev) => [...prev, ...Array(12).fill('')]);
  };

  // Project metadata
  const currentProject = useMemo(() => {
    return projects.find((p) => String(p.id) === String(targetProjectId)) || projects[0] || {};
  }, [projects, targetProjectId]);

  // Cabeçalho, contrato e assinaturas de uma folha. Usa as configurações gravadas na própria folha
  // (cópia congelada de um mês fechado) ou, se não houver, as configurações atuais.
  const sheetHeaderFor = (rdo) => {
    const cs = rdo?.settings || {};
    const sig = rdo?.signatories || {};
    const bannerMode = cs.banner_mode || 'TEXT';
    const bannerImageUrl = cs.banner_image_url || '';
    const bannerTextAlign = cs.banner_text_align || 'CENTER';
    return {
      contractSettings: cs,
      contractorCompany: cs.contractor_company || 'Consórcio Rodovia PR-317 Iguaraçu Maringá',
      supervisorCompany: cs.supervisor_company || 'Iguatemi Consultoria e Serviços de Engenharia LTDA.',
      contractNumber: rdo?.work_code || cs.contract_number || 'CO141/2025 - DT',
      // Responsáveis vigentes na data da folha (Configurações › Responsáveis e assinaturas).
      // Sem cadastro por obra, usa os nomes gerais de Configurações.
      contractorManager: sig.CONTRACT_MANAGER || cs.contractor_manager || '',
      supervisorEngineer: sig.SUPERVISOR_ENGINEER || cs.supervisor_engineer || '',
      fiscalEngineer: sig.FISCAL_ENGINEER || cs.fiscal_engineer || '',
      bannerMode,
      bannerImageUrl,
      bannerText:
        cs.banner_text ||
        'AXIS OBRA ENGENHARIA E CONSTRUÇÕES LTDA\nSUPERINTENDÊNCIA DE ENGENHARIA E CONTROLE DE QUALIDADE',
      bannerTextAlign,
      bannerFontSize: cs.banner_font_size || 'MEDIUM',
      bannerBold: cs.banner_bold !== undefined ? Boolean(cs.banner_bold) : true,
      bannerItalic: Boolean(cs.banner_italic),
      bannerUnderline: Boolean(cs.banner_underline),
      bannerColor: cs.banner_color || '#0f172a',
      bannerAlignCss: bannerTextAlign === 'LEFT' ? 'left' : bannerTextAlign === 'RIGHT' ? 'right' : 'center',
      showBannerImg: (bannerMode === 'IMAGE' || bannerMode === 'BOTH') && Boolean(bannerImageUrl),
      showBannerTxt: bannerMode === 'TEXT' || bannerMode === 'BOTH' || !bannerImageUrl
    };
  };
  const {
    contractSettings,
    contractorCompany,
    supervisorCompany,
    contractNumber,
    contractorManager,
    supervisorEngineer,
    fiscalEngineer,
    bannerImageUrl,
    bannerText,
    bannerFontSize,
    bannerBold,
    bannerItalic,
    bannerUnderline,
    bannerColor,
    bannerAlignCss,
    showBannerImg,
    showBannerTxt
  } = sheetHeaderFor(rdoData);

  const dateParts = useMemo(() => {
    if (!currentDate) return { day: '01', month: '01', year, weekdayKey: 1 };
    const [y, m, d] = currentDate.split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d));
    return {
      day: String(d).padStart(2, '0'),
      month: String(m).padStart(2, '0'),
      year: String(y),
      weekdayKey: dt.getUTCDay()
    };
  }, [currentDate]);

  const totalPages = Math.max(1, Math.ceil(servicesLines.length / 12));
  const monthClosure = rdoData.month_closure || null;
  const isLocked = rdoData.status === 'final' || Boolean(monthClosure);

  // Serviços vindos das fotos do dia (Módulo 1) que ainda não estão nas linhas da folha.
  const photoServiceSet = new Set((rdoData.suggested_services || []).map(normService));
  const lineServiceSet = new Set(servicesLines.map(normService).filter(Boolean));
  const missingPhotoServices = (rdoData.suggested_services || []).filter((sv) => !lineServiceSet.has(normService(sv)));
  const includePhotoServices = (list) => {
    if (isLocked || !list.length) return;
    setServicesLines((prev) => {
      const next = [...prev];
      list.forEach((sv) => {
        const free = next.findIndex((l) => !String(l || '').trim());
        if (free >= 0) next[free] = sv;
        else next.push(sv);
      });
      const pages = Math.max(1, Math.ceil(next.length / 12));
      while (next.length < pages * 12) next.push('');
      return next;
    });
  };
  // Estado de uma atividade recorrente na folha: ignored = descartada; included/pending/removed vêm das linhas.
  const markRecurring = (suggestion, state) => {
    const id = Number(suggestion.id);
    const hasId = Number.isInteger(id);
    setRdoData((prev) => ({
      ...prev,
      // Ignorada aqui não volta quando a regra for aplicada em folhas existentes.
      recurring_ignored: hasId
        ? state === 'ignored'
          ? [...new Set([...(prev.recurring_ignored || []), id])]
          : (prev.recurring_ignored || []).filter((x) => Number(x) !== id)
        : prev.recurring_ignored || [],
      recurring_unignored: hasId
        ? state === 'ignored'
          ? (prev.recurring_unignored || []).filter((x) => Number(x) !== id)
          : [...new Set([...(prev.recurring_unignored || []), id])]
        : prev.recurring_unignored || [],
      recurring_suggestions: (prev.recurring_suggestions || []).filter((item) =>
        String(item.id ?? item.activity) !== String(suggestion.id ?? suggestion.activity)
      )
    }));
  };
  const resolveRecurringSuggestion = (suggestion, include) => {
    if (isLocked) return;
    const activity = String(suggestion.activity || suggestion.name || '').trim();
    if (include) {
      if (activity) {
        setServicesLines((prev) => {
          if (prev.some((line) => normService(line) === normService(activity))) return prev;
          const next = [...prev];
          const free = next.findIndex((line) => !String(line || '').trim());
          if (free >= 0) next[free] = activity;
          else next.push(activity);
          return next;
        });
      }
      markRecurring(suggestion, 'included');
    } else {
      // Ignorar ou remover depois de incluída: tira a linha da folha e sobe as de baixo.
      if (activity) {
        setServicesLines((prev) => {
          if (!prev.some((line) => normService(line) === normService(activity))) return prev;
          const next = prev.filter((line) => normService(line) !== normService(activity));
          while (next.length < 12 || next.length % 12 !== 0) next.push('');
          return next;
        });
      }
      markRecurring(suggestion, 'ignored');
    }
  };
  // Painel de atividades recorrentes: pendentes primeiro, depois as que já foram resolvidas (para rever).
  const recurringRows = (() => {
    const pendingKeys = new Set((rdoData.recurring_suggestions || []).map((sg) => String(sg.id ?? sg.activity)));
    const ignored = new Set((rdoData.recurring_ignored || []).map(Number));
    const all = [...(rdoData.recurring_suggestions || [])];
    (rdoData.recurring_for_day || []).forEach((r) => {
      if (!all.some((a) => String(a.id ?? a.activity) === String(r.id ?? r.activity))) all.push(r);
    });
    return all.map((sg) => {
      const key = String(sg.id ?? sg.activity);
      const onSheet = lineServiceSet.has(normService(sg.activity || sg.name));
      const state = pendingKeys.has(key) ? 'pending' : onSheet ? 'included' : ignored.has(Number(sg.id)) ? 'ignored' : 'absent';
      return { ...sg, state };
    });
  })();
  const recurringPending = recurringRows.filter((r) => r.state === 'pending').length;
  const recurringServiceSet = new Set((rdoData.recurring_for_day || []).map((r) => normService(r.activity)));
  const [closingOpen, setClosingOpen] = useState(false);
  const [refreshingMonth, setRefreshingMonth] = useState(false);
  const [applyUpdatesReason, setApplyUpdatesReason] = useState('');
  const [pendingBusy, setPendingBusy] = useState(false);

  // Rotina de atualização: roda nas folhas do mês exibido (fotos e chuvas lançadas depois).
  const handleRefreshMonth = async () => {
    const month = String(currentDate || '').slice(0, 7);
    if (!targetProjectId || !month) return;
    setRefreshingMonth(true);
    setErrorMessage('');
    try {
      const res = await apiRequest('/api/rdo/refresh-month', {
        method: 'POST',
        body: JSON.stringify({ project_id: Number(targetProjectId), month })
      });
      const parts = [`${res.updated} ${res.updated === 1 ? 'folha atualizada' : 'folhas atualizadas'} de ${res.checked}`];
      if (res.final_with_updates) parts.push(`${res.final_with_updates} finalizada(s) com atualização para revisar (ponto laranja no calendário)`);
      setSuccessMessage(`${monthLabel(month)}: ${parts.join('; ')}.`);
      await loadExistingRdos(targetProjectId);
      await loadRdoForDate(currentDate, targetProjectId);
    } catch (err) {
      setErrorMessage(err.message || 'Não foi possível atualizar as folhas do mês.');
    } finally {
      setRefreshingMonth(false);
    }
  };

  const handleApplyUpdates = async () => {
    if (!rdoData.id) return;
    setPendingBusy(true);
    setErrorMessage('');
    try {
      await apiRequest(`/api/rdo/${rdoData.id}/apply-updates`, {
        method: 'POST',
        body: JSON.stringify({ reason: applyUpdatesReason.trim() })
      });
      setApplyUpdatesReason('');
      setSuccessMessage(`Folha Nº ${rdoData.folio_number} reaberta com as atualizações. Confira e finalize de novo.`);
      await loadExistingRdos(targetProjectId);
      await loadRdoForDate(currentDate, targetProjectId);
    } catch (err) {
      setErrorMessage(err.message || 'Não foi possível aplicar as atualizações.');
    } finally {
      setPendingBusy(false);
    }
  };

  const handleDismissUpdates = async () => {
    if (!rdoData.id) return;
    setPendingBusy(true);
    try {
      await apiRequest(`/api/rdo/${rdoData.id}/dismiss-updates`, { method: 'POST' });
      await loadExistingRdos(targetProjectId);
      await loadRdoForDate(currentDate, targetProjectId);
    } catch (err) {
      setErrorMessage(err.message || 'Não foi possível manter a folha como está.');
    } finally {
      setPendingBusy(false);
    }
  };

  // ============================================================================
  // CUSTOM CALENDAR GRID GENERATION (MONTH VIEW WITH PHOTO DOTS & RDO HIGHLIGHT)
  // ============================================================================
  const calendarDays = useMemo(() => {
    const firstDay = new Date(calYear, calMonth, 1);
    const lastDay = new Date(calYear, calMonth + 1, 0);
    const daysInMonth = lastDay.getDate();
    const startWeekday = firstDay.getDay(); // 0 = Sun, 1 = Mon...

    const cells = [];

    // Leading days from previous month
    const prevMonthLastDay = new Date(calYear, calMonth, 0).getDate();
    for (let i = startWeekday - 1; i >= 0; i--) {
      const dNum = prevMonthLastDay - i;
      const prevDate = new Date(calYear, calMonth - 1, dNum);
      const iso = prevDate.toISOString().slice(0, 10);
      cells.push({
        dayNumber: dNum,
        dateKey: iso,
        isCurrentMonth: false
      });
    }

    // Days in current month
    for (let d = 1; d <= daysInMonth; d++) {
      const iso = `${calYear}-${String(calMonth + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
      cells.push({
        dayNumber: d,
        dateKey: iso,
        isCurrentMonth: true
      });
    }

    // Trailing days from next month to complete grid rows of 7
    const remaining = 7 - (cells.length % 7);
    if (remaining < 7) {
      for (let d = 1; d <= remaining; d++) {
        const nextDate = new Date(calYear, calMonth + 1, d);
        const iso = nextDate.toISOString().slice(0, 10);
        cells.push({
          dayNumber: d,
          dateKey: iso,
          isCurrentMonth: false
        });
      }
    }

    return cells;
  }, [calYear, calMonth]);

  const calMonthName = useMemo(() => {
    const names = [
      'janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho',
      'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'
    ];
    return names[calMonth] || '';
  }, [calMonth]);

  const handlePrevCalMonth = () => {
    if (calMonth === 0) {
      setCalMonth(11);
      setCalYear((y) => y - 1);
    } else {
      setCalMonth((m) => m - 1);
    }
  };

  const handleNextCalMonth = () => {
    if (calMonth === 11) {
      setCalMonth(0);
      setCalYear((y) => y + 1);
    } else {
      setCalMonth((m) => m + 1);
    }
  };

  // ============================================================================
  // PRINT / EXPORT A4 SHEET (FAITHFUL OFFICIAL DER/PR APPROVED LAYOUT)
  // ============================================================================
  const handlePrintA4Rdo = (customRecords = null) => {
    const printWin = window.open('', '_blank', 'width=1120,height=880');
    if (!printWin) {
      alert('Habilite pop-ups para gerar a impressão do Diário de Obras.');
      return;
    }

    const recordsToPrint = customRecords || [
      {
        rdo: rdoData,
        date: currentDate,
        lines: servicesLines.map((s) => String(s || '').trim())
      }
    ];

    let fullHtmlPages = '';

    recordsToPrint.forEach(({ rdo, date, lines }) => {
      const {
        contractorCompany,
        supervisorCompany,
        contractNumber,
        contractorManager,
        supervisorEngineer,
        fiscalEngineer,
        bannerImageUrl,
        bannerText,
        bannerFontSize,
        bannerBold,
        bannerItalic,
        bannerUnderline,
        bannerColor,
        bannerAlignCss,
        showBannerImg,
        showBannerTxt
      } = sheetHeaderFor(rdo.settings ? rdo : { ...rdo, settings: rdoData.settings });
      const [y, m, d] = date.split('-').map(Number);
      const dt = new Date(Date.UTC(y, m - 1, d));
      const dayStr = String(d).padStart(2, '0');
      const monthStr = String(m).padStart(2, '0');
      const yearStr = String(y);
      const weekdayIdx = dt.getUTCDay();

      // Dia paralisado sem serviço lançado: a linha 1 registra o motivo.
      const hasService = lines.some((l) => String(l || '').trim());
      const idleLine =
        rdo.day_status === 'PARALISADO' && !hasService
          ? `SEM ATIVIDADE – ${reasonLabel(rdo.stoppage_reason || 'OUTRO')}${
              rdo.stoppage_detail ? ` (${String(rdo.stoppage_detail).toUpperCase()})` : ''
            }`
          : '';
      const activeLines = idleLine ? [idleLine] : lines.length > 0 ? lines : Array(12).fill('');
      const laudosHtml = reportLaudosText(rdo.report_laudos)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
      const contractorNotesText = [stoppageNote(rdo), rdo.contractor_notes || '', laudosHtml].filter(Boolean).join(' ');
      const emissionTag = rdo.month_closure
        ? `EMISSÃO ${monthLabel(rdo.month_closure.month)} · REV. ${String(rdo.month_closure.revision).padStart(2, '0')} - `
        : '';
      const reportTag = rdo.emission_report
        ? `RELATÓRIO FOTOGRÁFICO "${String(rdo.emission_report).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}" - `
        : '';
      const pCount = Math.max(1, Math.ceil(activeLines.length / 12));

      for (let pIdx = 0; pIdx < pCount; pIdx++) {
        const pageLines = activeLines.slice(pIdx * 12, (pIdx + 1) * 12);
        while (pageLines.length < 12) {
          pageLines.push('');
        }

        const linesRowsHtml = pageLines
          .map((text, idx) => {
            const num = pIdx * 12 + idx + 1;
            return `
              <div class="service-row">
                <span class="service-num">${num}</span>
                <span class="service-text">${text || ''}</span>
              </div>
            `;
          })
          .join('');

        const weatherBom = rdo.weather_condition === 'BOM' ? 'bg-active' : '';
        const weatherInstavel = rdo.weather_condition === 'INSTAVEL' ? 'bg-active' : '';
        const weatherChuvoso = rdo.weather_condition === 'CHUVOSO' ? 'bg-active' : '';
        const weatherImpraticavel = rdo.weather_condition === 'IMPRATICAVEL' ? 'bg-active' : '';

        const weekdayCells = ['DOM', 'SEG', 'TER', 'QUA', 'QUI', 'SEX', 'SÁB']
          .map((wName, idx) => {
            const active = idx === weekdayIdx ? 'bg-active' : '';
            return `<div class="day-box ${active}">${wName}</div>`;
          })
          .join('');

        const sufficSim = rdo.work_force_sufficient ? 'bg-active' : '';
        const sufficNao = !rdo.work_force_sufficient ? 'bg-active' : '';
        const presSim = rdo.representative_present ? 'bg-active' : '';
        const presNao = !rdo.representative_present ? 'bg-active' : '';

        const isFinal = rdo.status === 'final';
        const pageTitle = pIdx === 0 ? 'SERVIÇOS DESENVOLVIDOS NO DIA:' : 'SERVIÇOS DESENVOLVIDOS NO DIA: (CONTINUAÇÃO)';

        const originUrl = window.location.origin;
        const resolveImgUrl = (url) => {
          if (!url) return '';
          if (url.startsWith('data:') || url.startsWith('http')) return url;
          return `${originUrl}${url.startsWith('/') ? '' : '/'}${url}`;
        };

        const printFontSize =
          bannerFontSize === 'SMALL' ? '11px' : bannerFontSize === 'LARGE' ? '16px' : '13px';

        const bannerContentHtml = `
          ${
            showBannerImg
              ? `<img src="${resolveImgUrl(bannerImageUrl)}" class="rdo-banner-img" alt="Banner" />`
              : ''
          }
          ${
            showBannerTxt && bannerText
              ? `<div class="rdo-banner-text" style="
                  font-size: ${printFontSize};
                  font-weight: ${bannerBold ? '700' : '400'};
                  font-style: ${bannerItalic ? 'italic' : 'normal'};
                  text-decoration: ${bannerUnderline ? 'underline' : 'none'};
                  color: ${bannerColor};
                  text-align: ${bannerAlignCss};
                ">${String(bannerText)
                  .replace(/&/g, '&amp;')
                  .replace(/</g, '&lt;')
                  .replace(/>/g, '&gt;')
                  .replace(/\n/g, '<br/>')}</div>`
              : ''
          }
        `;

        fullHtmlPages += `
          <div class="sheet">
            <!-- Header Banner (Same criterion as Photo Report / Module 8) -->
            <div class="rdo-top-bar" style="text-align: ${bannerAlignCss};">
              ${bannerContentHtml}
            </div>

            <!-- Top Identification Grid -->
            <div class="grid-ident">
              <div class="cell-half">
                <div class="sub-cell">
                  <span class="label">EMPRESA</span>
                  <div class="val-text">${contractorCompany}</div>
                </div>
                <div class="sub-cell">
                  <span class="label">TEMPO (CLIMA)</span>
                  <div class="weather-row">
                    <span class="w-item ${weatherBom}">BOM</span>
                    <span class="w-item ${weatherInstavel}">INSTÁVEL</span>
                    <span class="w-item ${weatherChuvoso}">CHUVOSO</span>
                    <span class="w-item ${weatherImpraticavel}">IMPRATICÁVEL</span>
                  </div>
                  <div class="precip-line">Precipitação: <span class="precip-val">${
                    rdo.precipitation_mm !== null && rdo.precipitation_mm !== undefined
                      ? formatMm(rdo.precipitation_mm)
                      : '&nbsp;'.repeat(10) + 'mm'
                  }</span></div>
                </div>
                <div class="sub-cell">
                  <span class="label">CÓDIGO</span>
                  <div class="val-text">${rdo.work_code || currentProject.code || ''}</div>
                </div>
              </div>

              <div class="cell-half">
                <div class="row-flex-sub">
                  <div class="box-folio">
                    <span class="label">Nº DA FOLHA:</span>
                    <div class="box-num">${rdo.folio_number || 1}</div>
                  </div>
                  <div class="box-date">
                    <span class="label">DATA (dd/mm/aaaa)</span>
                    <div class="date-digits">
                      <span>${dayStr}</span>
                      <span>${monthStr}</span>
                      <span>${yearStr}</span>
                    </div>
                  </div>
                </div>

                <div class="sub-cell">
                  <span class="label">CONTRATO Nº</span>
                  <div class="val-text">${contractNumber}</div>
                </div>

                <div class="sub-cell">
                  <span class="label">SUPERVISORA</span>
                  <div class="val-text">${supervisorCompany}</div>
                </div>

                <div class="sub-cell">
                  <span class="label">DIA DA SEMANA</span>
                  <div class="week-days-row">
                    ${weekdayCells}
                  </div>
                </div>
              </div>
            </div>

            <!-- Services Section Header -->
            <div class="section-banner">
              ${pageTitle}
            </div>

            <!-- 12 Service Lines -->
            <div class="services-block">
              ${linesRowsHtml}
            </div>

            <!-- Workforce & Representative -->
            ${showResourcesBlock(rdo.settings || rdoData.settings) ? `
            <div class="workforce-grid">
              <div class="wf-left">
                <div class="wf-row wf-inline">
                  <span class="label">PROFISSIONAIS EM ATIVIDADE: <span class="wf-num">${rdo.work_force_count ?? ''}</span></span>
                </div>
                <div class="wf-row wf-inline">
                  <span class="label">EQUIPAMENTOS EM ATIVIDADE: <span class="wf-num">${rdo.equipment_count ?? ''}</span></span>
                </div>
                <div class="wf-row" style="margin-top: 4px;">
                  <span class="label">ENGENHEIRO PREPOSTO</span>
                  <div class="val-box">${rdo.representative_engineer || contractorManager}</div>
                </div>
              </div>

              <div class="wf-right">
                <div class="check-group">
                  <span class="check-label">SUFICIENTE?</span>
                  <span class="check-box ${sufficSim}">SIM</span>
                  <span class="check-box ${sufficNao}">NÃO</span>
                </div>
                <div class="check-group" style="margin-top: 4px;">
                  <span class="check-label">PRESENTE?</span>
                  <span class="check-box ${presSim}">SIM</span>
                  <span class="check-box ${presNao}">NÃO</span>
                </div>
              </div>
            </div>` : ''}

            <!-- Notes 1: Contratada -->
            <div class="notes-block">
              <div class="notes-header">OBSERVAÇÕES DA CONTRATADA:</div>
              <div class="notes-content">${contractorNotesText}</div>
            </div>

            <!-- Notes 2: Supervisora -->
            <div class="notes-block">
              <div class="notes-header">OBSERVAÇÕES DA SUPERVISORA:</div>
              <div class="notes-content">${rdo.supervisor_notes || ''}</div>
            </div>

            <!-- Notes 3: Fiscal -->
            <div class="notes-block">
              <div class="notes-header">OBSERVAÇÕES DO FISCAL DO DER/PR:</div>
              <div class="notes-content">${rdo.fiscal_notes || ''}</div>
            </div>

            <!-- Signatures Footer -->
            <div class="signatures-grid">
              <div class="sig-col">
                <span class="sig-title">GERENTE DE CONTRATO DA EXECUTORA</span>
                <span class="sig-name">${contractorManager}</span>
              </div>
              <div class="sig-col">
                <span class="sig-title">ENGENHEIRO DA SUPERVISORA</span>
                <span class="sig-name">${supervisorEngineer}</span>
              </div>
              <div class="sig-col">
                <span class="sig-title">ENGENHEIRO FISCAL DO DER</span>
                <span class="sig-name">${fiscalEngineer}</span>
              </div>
            </div>

            <div class="page-footer-note">
              ${isFinal ? '' : 'RASCUNHO - '}${reportTag}FOLHA ${rdo.folio_number || 1}${rdo.emission_report_total ? ` DE ${rdo.emission_report_total}` : ''} - ${emissionTag}PÁGINA ${pIdx + 1} DE ${pCount}
            </div>
          </div>
        `;
      }
    });

    printWin.document.write(`
      <!doctype html>
      <html lang="pt-BR">
        <head>
          <meta charset="utf-8" />
          <title>Diário de Obras — Folha Nº ${rdoData.folio_number || 1}</title>
          <style>
            @page {
              size: A4 portrait;
              margin: 6mm 8mm;
            }
            * {
              box-sizing: border-box;
              -webkit-print-color-adjust: exact !important;
              print-color-adjust: exact !important;
            }
            body {
              font-family: Arial, Helvetica, sans-serif;
              color: #000;
              margin: 0;
              padding: 0;
              font-size: 9px;
              background: #f8fafc;
            }
            @media print {
              .no-print {
                display: none !important;
              }
              body {
                margin: 0 !important;
                padding: 0 !important;
                background: #fff !important;
              }
              .sheet {
                page-break-after: always !important;
                break-after: page !important;
                page-break-inside: avoid !important;
                break-inside: avoid !important;
                margin: 0 auto !important;
                height: 282mm !important;
                max-height: 282mm !important;
                box-shadow: none !important;
              }
              .sheet:last-child {
                page-break-after: auto !important;
                break-after: auto !important;
              }
            }
            .toolbar {
              background: #0f172a;
              color: #fff;
              padding: 10px 20px;
              display: flex;
              justify-content: space-between;
              align-items: center;
            }
            .toolbar button {
              background: #f59e0b;
              color: #0f172a;
              border: none;
              padding: 7px 18px;
              border-radius: 6px;
              font-weight: bold;
              font-size: 13px;
              cursor: pointer;
            }
            .sheet {
              width: 194mm;
              max-width: 194mm;
              height: 282mm;
              max-height: 282mm;
              margin: 10px auto;
              background: #fff;
              padding: 0;
              page-break-after: always;
              page-break-inside: avoid;
              break-after: page;
              break-inside: avoid;
              display: flex;
              flex-direction: column;
              justify-content: space-between;
              overflow: hidden;
            }
            .sheet:last-child {
              page-break-after: auto;
              break-after: auto;
            }

            .rdo-top-bar {
              display: flex;
              flex-direction: column;
              justify-content: center;
              border: 1px solid #000;
              padding: 4px 8px;
              margin-bottom: 2px;
              min-height: 12mm;
              max-height: 22mm;
              overflow: hidden;
            }
            .rdo-banner-img {
              max-height: 16mm;
              max-width: 100%;
              object-fit: contain;
              margin: 0 auto;
              display: block;
            }
            .rdo-banner-text {
              line-height: 1.25;
              white-space: pre-line;
              width: 100%;
            }

            .grid-ident {
              display: flex;
              border: 1px solid #000;
              border-top: none;
            }
            .cell-half {
              flex: 1;
              display: flex;
              flex-direction: column;
            }
            .cell-half:first-child {
              border-right: 1px solid #000;
            }
            .sub-cell {
              border-bottom: 1px solid #000;
              padding: 1.5px 5px;
              min-height: 22px;
            }
            .sub-cell:last-child {
              border-bottom: none;
            }
            .label {
              display: block;
              font-size: 7px;
              color: #444;
              font-weight: bold;
              text-transform: uppercase;
              line-height: 1;
            }
            .val-text {
              font-size: 8.5px;
              font-weight: bold;
              white-space: nowrap;
              overflow: hidden;
              text-overflow: ellipsis;
              line-height: 1.2;
            }

            .weather-row {
              display: flex;
              gap: 2px;
              margin-top: 1px;
            }
            .w-item {
              flex: 1;
              border: 1px solid #000;
              text-align: center;
              font-size: 6.5px;
              padding: 1.5px 0;
              font-weight: bold;
            }

            .row-flex-sub {
              display: flex;
              border-bottom: 1px solid #000;
            }
            .box-folio {
              flex: 1;
              border-right: 1px solid #000;
              padding: 1.5px 5px;
              text-align: center;
            }
            .box-folio .box-num {
              font-size: 11px;
              font-weight: 900;
              line-height: 1.1;
            }
            .box-date {
              flex: 1.2;
              padding: 1.5px 5px;
              text-align: center;
            }
            .date-digits {
              display: flex;
              justify-content: center;
              gap: 3px;
              font-weight: bold;
              font-size: 8.5px;
              margin-top: 1px;
            }
            .date-digits span {
              border: 1px solid #666;
              padding: 0.5px 3px;
            }

            .week-days-row {
              display: flex;
              gap: 2px;
              margin-top: 1px;
            }
            .day-box {
              flex: 1;
              border: 1px solid #000;
              text-align: center;
              font-size: 6.5px;
              padding: 1.5px 0;
              font-weight: bold;
            }

            .bg-active {
              background: #047857 !important;
              color: #fff !important;
            }

            .section-banner {
              border: 1px solid #000;
              border-top: none;
              background: #f1f5f9;
              font-weight: 900;
              font-size: 8px;
              padding: 2.5px 5px;
              letter-spacing: 0.5px;
            }

            .services-block {
              border: 1px solid #000;
              border-top: none;
              display: flex;
              flex-direction: column;
            }
            .service-row {
              display: flex;
              border-bottom: 1px solid #ccc;
              height: 7.0mm;
              max-height: 7.0mm;
              line-height: 7.0mm;
              overflow: hidden;
            }
            .service-row:last-child {
              border-bottom: none;
            }
            .service-num {
              width: 24px;
              text-align: center;
              font-size: 9px;
              font-weight: bold;
              border-right: 1px solid #ccc;
              color: #444;
              flex-shrink: 0;
            }
            .service-text {
              flex: 1;
              padding-left: 6px;
              font-size: 11px;
              font-weight: bold;
              text-transform: uppercase;
              overflow: hidden;
              white-space: nowrap;
              text-overflow: ellipsis;
            }

            .workforce-grid {
              display: flex;
              border: 1px solid #000;
              border-top: none;
              padding: 4px 6px;
            }
            .wf-left {
              flex: 1.2;
              border-right: 1px solid #000;
              padding-right: 6px;
            }
            .wf-right {
              flex: 0.8;
              padding-left: 6px;
              display: flex;
              flex-direction: column;
              justify-content: center;
            }
            .wf-row {
              display: flex;
              align-items: center;
              justify-content: space-between;
            }
            .wf-inline {
              justify-content: flex-start;
              min-height: 17px;
            }
            .wf-num {
              font-size: 9px;
              margin-left: 3px;
              color: #000;
            }
            .precip-line {
              margin-top: 2px;
              font-size: 7.5px;
              font-weight: bold;
            }
            .precip-val {
              display: inline-block;
              min-width: 48px;
              border-bottom: 1px solid #000;
              padding: 0 4px;
              font-size: 8px;
            }
            .val-box {
              border: 1px solid #000;
              padding: 2px 6px;
              font-weight: bold;
              font-size: 9px;
              min-width: 65px;
              text-align: center;
            }
            .check-group {
              display: flex;
              align-items: center;
              justify-content: flex-end;
              gap: 4px;
            }
            .check-label {
              font-size: 7.5px;
              font-weight: bold;
            }
            .check-box {
              border: 1px solid #000;
              padding: 2px 7px;
              font-size: 7px;
              font-weight: bold;
            }

            .notes-block {
              border: 1px solid #000;
              border-top: none;
              padding: 4px 6px;
              min-height: 38px;
            }
            .notes-header {
              font-size: 7.5px;
              font-weight: 900;
              margin-bottom: 2px;
            }
            .notes-content {
              font-size: 8.5px;
              line-height: 1.25;
              white-space: pre-wrap;
              max-height: 32px;
              overflow: hidden;
            }

            .signatures-grid {
              border: 1px solid #000;
              border-top: none;
              display: flex;
              text-align: center;
            }
            .sig-col {
              flex: 1;
              padding: 6px 4px 3px 4px;
              border-right: 1px solid #000;
              display: flex;
              flex-direction: column;
              justify-content: space-between;
            }
            .sig-col:last-child {
              border-right: none;
            }
            .sig-title {
              display: block;
              font-size: 7px;
              font-weight: bold;
              margin-bottom: 14px;
              text-transform: uppercase;
            }
            .sig-name {
              display: block;
              font-size: 8px;
              font-weight: bold;
              border-top: 1px solid #000;
              padding-top: 2px;
            }

            .page-footer-note {
              text-align: right;
              font-size: 7px;
              color: #444;
              margin-top: 1px;
              font-style: italic;
            }
          </style>
        </head>
        <body>
          <div class="toolbar no-print">
            <div>
              <strong>AXIS OBRA • Diário de Obras Oficial (Padrão DER/PR)</strong>
              <span style="margin-left: 12px; font-size: 11px; opacity: 0.8;">${recordsToPrint.length} folha(s) gerada(s)</span>
            </div>
            <button onclick="window.print()">Imprimir / Salvar em PDF</button>
          </div>
          ${fullHtmlPages}
          <script>
            window.onload = function() {
              setTimeout(function() { window.print(); }, 400);
            };
          </script>
        </body>
      </html>
    `);
    printWin.document.close();
  };

  // Export scope execution
  const handleExportScope = async (fmt) => {
    let records = [];

    if (exportScope === 'current') {
      records = [
        {
          rdo: rdoData,
          date: currentDate,
          lines: servicesLines.map((s) => String(s || '').trim()).filter(Boolean)
        }
      ];
    } else {
      let filtered = [...existingRdos];
      if (exportScope === 'month') {
        const ym = fromDate.slice(0, 7);
        filtered = filtered.filter((r) => r.rdo_date.startsWith(ym));
      } else {
        filtered = filtered.filter((r) => r.rdo_date >= fromDate && r.rdo_date <= toDate);
      }

      if (filtered.length === 0) {
        alert('Nenhum RDO encontrado para a seleção de exportação.');
        return;
      }

      setLoading(true);
      try {
        records = await Promise.all(
          filtered.map(async (rec) => {
            const detail = await apiRequest(`/api/rdo/by-date?projectId=${rec.project_id}&date=${rec.rdo_date}`);
            const lines = parseServices(detail.services_developed);
            return {
              rdo: detail,
              date: rec.rdo_date,
              lines
            };
          })
        );
      } catch (err) {
        alert('Erro ao carregar dados para exportação: ' + err.message);
        setLoading(false);
        return;
      }
      setLoading(false);
    }

    if (fmt === 'pdf') {
      handlePrintA4Rdo(records);
      setExportModalOpen(false);
    } else if (fmt === 'xlsx') {
      let csv = '\uFEFF';
      csv += 'Nº RDO;Data;Dia da Semana;Status;Clima;Precipitação (mm);Profissionais;Equipamentos;Equipe Suficiente;Preposto Presente;Serviços do Dia;Observações Contratada;Observações Supervisora;Observações Fiscal\n';
      records.forEach(({ rdo, date, lines }) => {
        const [y, m, d] = date.split('-').map(Number);
        const dt = new Date(Date.UTC(y, m - 1, d));
        const wName = ['DOM', 'SEG', 'TER', 'QUA', 'QUI', 'SEX', 'SÁB'][dt.getUTCDay()];
        const lineStr = lines.join(' | ').replace(/;/g, ',');
        const row = [
          rdo.folio_number || 1,
          brDate(date),
          wName,
          rdo.status === 'final' ? 'Finalizado' : 'Rascunho',
          rdo.weather_condition || 'BOM',
          rdo.precipitation_mm !== null && rdo.precipitation_mm !== undefined
            ? String(rdo.precipitation_mm).replace('.', ',')
            : '',
          rdo.work_force_count ?? 0,
          rdo.equipment_count ?? '',
          rdo.work_force_sufficient ? 'SIM' : 'NÃO',
          rdo.representative_present ? 'SIM' : 'NÃO',
          `"${lineStr}"`,
          `"${[rdo.contractor_notes || '', reportLaudosText(rdo.report_laudos)].filter(Boolean).join(' ').replace(/"/g, '""')}"`,
          `"${String(rdo.supervisor_notes || '').replace(/"/g, '""')}"`,
          `"${String(rdo.fiscal_notes || '').replace(/"/g, '""')}"`
        ];
        csv += row.join(';') + '\n';
      });

      const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.setAttribute('href', url);
      link.setAttribute('download', `RDOs-${targetProjectId}-${exportScope}.csv`);
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      setExportModalOpen(false);
    }
  };

  return (
    <div className="space-y-5">
      {/* =========================================================================
          TOP ACTIONS & CONTROLS BAR
         ========================================================================= */}
      <div className="bg-white p-4 sm:p-5 rounded-2xl border border-slate-200 shadow-xs flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <div className="flex items-start sm:items-center gap-2.5">
            <div className="p-2 rounded-xl bg-amber-500/10 text-amber-600 shrink-0">
              <FileText className="w-6 h-6" />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-lg sm:text-xl font-bold text-slate-900">2. RDO — Registro Diário de Obras</h2>
                <span className="px-2 py-0.5 rounded text-[11px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-300">
                  Padrão DER/PR
                </span>
              </div>
              <p className="text-xs text-slate-500 mt-0.5">
                Acompanhamento diário oficial de serviços, clima, efetivo e ocorrências vinculadas às fotografias da obra.
              </p>
            </div>
          </div>
        </div>

        {/* Global Batch & Export buttons */}
        <div className="grid grid-cols-1 sm:flex sm:flex-wrap items-center gap-2 w-full lg:w-auto">
          {canEditRdo && (
            <button type="button" onClick={() => setRecurringActivitiesOpen(true)} className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2.5 sm:py-2 rounded-xl bg-violet-700 hover:bg-violet-800 text-white text-xs font-bold shadow-xs transition">
              <CalendarDays className="w-4 h-4 text-violet-200" /> Atividades recorrentes
            </button>
          )}
          {canEditRdo && (
            <button type="button" onClick={handleRefreshMonth} disabled={refreshingMonth} title="Aplica fotos e pluviometria lançadas depois nas folhas do mês" className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2.5 sm:py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-xs font-bold shadow-xs transition disabled:opacity-50">
              <RefreshCw className={`w-4 h-4 text-slate-500 ${refreshingMonth ? 'animate-spin' : ''}`} /> {refreshingMonth ? 'Atualizando…' : 'Atualizar folhas do mês'}
            </button>
          )}
          {canBatchRdo && (
          <button
            type="button"
            onClick={handleOpenBatchModal}
            className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2.5 sm:py-2 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-bold shadow-xs transition"
          >
            <Sparkles className="w-4 h-4 text-amber-300" />
            Gerar RDOs em Lote
          </button>
          )}

          <button
            type="button"
            onClick={() => setClosingOpen(true)}
            className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2.5 sm:py-2 rounded-xl bg-indigo-700 hover:bg-indigo-800 text-white text-xs font-bold shadow-xs transition"
          >
            <ClipboardCheck className="w-4 h-4 text-indigo-200" />
            Fechamento do mês
          </button>

          <button
            type="button"
            onClick={() => setExportModalOpen(true)}
            className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2.5 sm:py-2 rounded-xl bg-sky-700 hover:bg-sky-800 text-white text-xs font-bold shadow-xs transition"
          >
            <Download className="w-4 h-4 text-sky-200" />
            Exportar PDF / Excel
          </button>

          <button
            type="button"
            onClick={() => {
              if (!reportId) return handlePrintA4Rdo();
              const sheet = (reportPayload?.sheets || []).find((sh) => sh.rdo_date === currentDate);
              if (sheet) handlePrintA4Rdo([sheetPrintRecord(sheet)]);
              else if (reportPayload?.sheets?.length) handlePrintA4Rdo(reportPayload.sheets.map(sheetPrintRecord));
              else alert('Este relatório ainda não tem folhas RDO. Gere as folhas primeiro.');
            }}
            className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2.5 sm:py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-amber-400 text-xs font-bold shadow-xs transition"
          >
            <Printer className="w-4 h-4" />
            Visualizar Folha Oficial
          </button>
        </div>
      </div>

      {/* Notifications */}
      {successMessage && (
        <div className="p-3.5 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs font-semibold flex items-center gap-2 shadow-xs">
          <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
          {successMessage}
        </div>
      )}

      {errorMessage && (
        <div className="p-3.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-xs font-semibold flex items-center gap-2 shadow-xs">
          <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
          {errorMessage}
        </div>
      )}

      {/* Validation Issues Alert */}
      {validationIssues.length > 0 && (
        <div className="p-4 rounded-xl bg-amber-50 border border-amber-300 text-amber-900 text-xs space-y-2 shadow-xs">
          <div className="font-bold flex items-center gap-2 text-sm text-amber-800">
            <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
            Itens pendentes para finalização da folha:
          </div>
          <ul className="list-disc pl-5 space-y-1 font-medium">
            {validationIssues.map((issue, idx) => (
              <li key={idx}>{issue}</li>
            ))}
          </ul>
        </div>
      )}

      {/* =========================================================================
          ITEM 1: FILTER INTERVAL WITH RAPID YEAR & MONTH SELECTORS
         ========================================================================= */}
      <div className="bg-white p-3.5 sm:p-4 rounded-xl border border-slate-200 shadow-xs space-y-3">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          {/* Obra selector */}
          <div className="flex items-center gap-2 min-w-0">
            <Building2 className="w-4 h-4 text-amber-500 shrink-0" />
            <span className="text-xs font-bold text-slate-700 shrink-0">Obra:</span>
            <select
              value={targetProjectId}
              onChange={(e) => setTargetProjectId(e.target.value)}
              className="w-full sm:w-auto max-w-full truncate px-3 py-1.5 rounded-lg border border-slate-300 text-xs font-semibold bg-white"
            >
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.code} — {p.name}
                </option>
              ))}
            </select>
          </div>

          {/* Quick Year & Month Selectors + Date Range */}
          <div className="flex flex-col sm:flex-row sm:flex-wrap sm:items-center gap-2.5">
            <div className="grid grid-cols-2 sm:flex items-center gap-2">
              <div className="flex items-center gap-1.5 text-xs text-slate-700 font-bold">
                <span className="shrink-0">Ano:</span>
                <select
                  value={selectedYear}
                  onChange={(e) => handleYearFilterChange(e.target.value)}
                  className="w-full sm:w-auto border border-slate-300 rounded-lg px-2 py-1.5 sm:py-1 text-xs font-semibold bg-white"
                >
                  <option value="ALL">Todos os Anos</option>
                  {Array.from(new Set([year, '2026', '2025', '2024', ...existingRdos.map(r => r.rdo_date.slice(0,4))]))
                    .sort().reverse().map(y => <option key={y} value={y}>{y}</option>)}
                </select>
              </div>

              <div className="flex items-center gap-1.5 text-xs text-slate-700 font-bold">
                <span className="shrink-0">Mês:</span>
                <select
                  value={selectedMonth}
                  onChange={(e) => handleMonthFilterChange(e.target.value)}
                  className="w-full sm:w-auto border border-slate-300 rounded-lg px-2 py-1.5 sm:py-1 text-xs font-semibold bg-white"
                >
                  {MONTHS_LIST.map((m) => (
                    <option key={m.key} value={m.key}>
                      {m.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="grid grid-cols-2 sm:flex items-center gap-2 text-xs text-slate-600 sm:border-l sm:border-slate-200 sm:pl-2">
              <div className="flex items-center gap-1">
                <span className="font-bold shrink-0">De:</span>
                <input
                  type="date"
                  value={fromDate}
                  onChange={(e) => setFromDate(e.target.value)}
                  className="w-full sm:w-auto border border-slate-300 rounded-lg px-2 py-1.5 sm:py-1 text-xs font-semibold"
                />
              </div>
              <div className="flex items-center gap-1">
                <span className="font-bold shrink-0">até:</span>
                <input
                  type="date"
                  value={toDate}
                  onChange={(e) => setToDate(e.target.value)}
                  className="w-full sm:w-auto border border-slate-300 rounded-lg px-2 py-1.5 sm:py-1 text-xs font-semibold"
                />
              </div>
            </div>
          </div>
        </div>

        {/* Relatório fotográfico: o RDO fica vinculado ao relatório escolhido (folhas próprias dele) */}
        <div className="flex flex-wrap items-center gap-2 min-w-0 pt-2 border-t border-slate-100">
          <FileText className="w-4 h-4 text-indigo-500 shrink-0" />
          <span className="text-xs font-bold text-slate-700 shrink-0">Relatório fotográfico:</span>
          <select
            data-testid="rdo-report-select"
            value={reportId}
            onChange={(e) => setReportId(e.target.value)}
            disabled={!targetProjectId || targetProjectId === 'ALL'}
            className={`w-full sm:w-auto max-w-full truncate px-3 py-1.5 rounded-lg border text-xs font-semibold bg-white ${
              reportId ? 'border-indigo-400 text-indigo-800' : 'border-slate-300'
            }`}
          >
            <option value="">Folha diária (todas as fotos de relatório)</option>
            {reportOptions.map((r) => (
              <option key={r.id} value={r.id}>
                {r.title} · {r.period_start ? `${brDate(r.period_start)} a ${brDate(r.report_date)}` : brDate(r.report_date)}
                {Number(r.rdo_sheet_count) > 0 ? ` · ${r.rdo_sheet_count} folha(s)` : ' · sem RDO'}
              </option>
            ))}
          </select>
          {reportId && (
            <span className="text-[11px] text-indigo-700">O RDO abaixo é o deste relatório: folhas, numeração e finalização próprias.</span>
          )}
        </div>

        {/* Existing RDO Pills Bar */}
        <div className="pt-2 border-t border-slate-100">
          <div className="flex flex-wrap items-center justify-between gap-1 mb-2">
            <div className="text-xs text-slate-700 flex flex-wrap items-center gap-x-1.5 gap-y-1">
              <CalendarDays className="w-3.5 h-3.5 text-emerald-600" aria-hidden="true" />
              <span className="font-bold">RDOs no intervalo:</span>
              {rdoListMatches && rdoListState.status !== 'error' ? (
                <span data-testid="rdo-period-counts">
                  {periodCounts.total === 0
                    ? 'nenhuma folha'
                    : `${finalOfTotalLabel(periodCounts)} • ${draftLabel(periodCounts)}`}
                </span>
              ) : rdoListState.status === 'error' ? (
                <span className="text-rose-700 font-semibold">contagem indisponível</span>
              ) : (
                <SkeletonBlock className="inline-block h-3 w-40 align-middle" />
              )}
              {isRefreshing(rdoListState) && <RefreshingBadge />}
            </div>
            <span className="text-[11px] text-slate-400">
              Toque em um dia para abrir e editar
            </span>
          </div>
          <p data-testid="rdo-period-scope" className="text-[11px] text-slate-500 mb-2">
            Escopo da contagem: obra <strong>{currentProject.code || '—'}</strong>
            {reportId && reportPayload ? <> • relatório <strong>{reportPayload.report.title}</strong></> : null} • de <strong>{brDate(fromDate)}</strong> até <strong>{brDate(toDate)}</strong> • status: rascunho e finalizado
          </p>

          {rdoListState.status === 'error' ? (
            <LoadError
              compact
              title={
                rdoListMatches
                  ? 'Não foi possível atualizar a lista de RDOs. A lista abaixo é da última carga.'
                  : 'Não foi possível carregar os RDOs desta obra.'
              }
              message={rdoListState.error}
              onRetry={() => loadExistingRdos(targetProjectId)}
            />
          ) : null}

          {!rdoListMatches && isFirstLoad(rdoListState) ? (
            <div role="status" aria-live="polite" className="flex flex-wrap gap-2 p-1">
              <span className="sr-only">Carregando RDOs da obra...</span>
              {Array.from({ length: 6 }).map((_, i) => (
                <SkeletonBlock key={i} className="h-7 w-36 rounded-lg" />
              ))}
            </div>
          ) : !rdoListMatches ? null : (
          <>
          {filteredRdos.length === 0 ? (
            <EmptyState>Nenhum RDO cadastrado nesta obra entre {brDate(fromDate)} e {brDate(toDate)}. Utilize as opções de criação abaixo.</EmptyState>
          ) : (
            <RdoMonthCalendar
              rdos={filteredRdos}
              fromDate={fromDate}
              toDate={toDate}
              currentDate={currentDate}
              onSelectDate={setCurrentDate}
            />
          )}
          </>
          )}
        </div>
      </div>

      {reportId ? (
        <ReportSheetDayPanel
          payload={reportPayload}
          date={currentDate}
          perms={{ canCreate: canCreateRdo, canEdit: canEditRdo, canFinalize: canFinalizeRdo, canReopen: canReopenRdo }}
          onPayload={(res) => setReportPayload(res)}
          onPrint={(records) => handlePrintA4Rdo(records)}
          onGenerate={handleGenerateReportSheets}
          generating={reportGenerating}
        />
      ) : (
      <>
      {/* =========================================================================
          ITEM 2: INTERACTIVE CUSTOM CALENDAR POPOVER & NAVIGATION
          - Ponto colorido para dias com registro fotográfico (🟠)
          - Destaque em verde para dias em que já foi gerado RDO (🟢)
         ========================================================================= */}
      <div className="bg-white p-3.5 sm:p-4 rounded-xl border border-slate-200 shadow-xs flex flex-col md:flex-row md:items-center justify-between gap-3 relative">
        <div className="flex flex-wrap items-center justify-between sm:justify-start gap-2 w-full md:w-auto">
          <div className="flex items-center gap-1 bg-slate-50 p-1 rounded-xl border border-slate-200 relative" ref={calendarRef}>
            <button
              type="button"
              onClick={() => handleShiftDate(-1)}
              className="p-2 sm:p-1.5 rounded-lg hover:bg-white text-slate-600 hover:text-slate-900 transition"
              title="Dia Anterior"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>

            {/* Date button that triggers the custom calendar */}
            <button
              type="button"
              onClick={() => setCalendarOpen((v) => !v)}
              className="flex items-center gap-1.5 px-2.5 py-1.5 sm:py-1 rounded-lg hover:bg-white text-xs font-bold text-slate-800 transition"
              title="Abrir calendário interativo com marcações de fotos e RDOs"
            >
              <CalendarIcon className="w-4 h-4 text-amber-500" />
              <span>{brDate(currentDate)}</span>
            </button>

            <button
              type="button"
              onClick={() => handleShiftDate(1)}
              className="p-2 sm:p-1.5 rounded-lg hover:bg-white text-slate-600 hover:text-slate-900 transition"
              title="Dia Seguinte"
            >
              <ChevronRight className="w-4 h-4" />
            </button>

            <button
              type="button"
              onClick={handleSetToday}
              className="px-2.5 py-1.5 sm:py-1 text-[11px] font-bold rounded-md bg-white text-slate-700 hover:bg-slate-100 border border-slate-200 shadow-2xs ml-1"
            >
              Hoje
            </button>

            {/* =====================================================================
                CUSTOM CALENDAR POPOVER (POPUP COM MARCAÇÕES)
               ===================================================================== */}
            {calendarOpen && (
              <div className="absolute top-full left-0 mt-2 z-50 w-72 max-w-[calc(100vw-2rem)] bg-white rounded-2xl shadow-2xl border border-slate-200 p-3 space-y-2 animate-in fade-in zoom-in-95">
                {/* Calendar Header with Month/Year Navigation */}
                <div className="flex items-center justify-between pb-1 border-b border-slate-100">
                  <span className="text-xs font-black text-slate-900 capitalize">
                    {calMonthName} de {calYear}
                  </span>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={handlePrevCalMonth}
                      className="p-1.5 rounded-md hover:bg-slate-100 text-slate-600"
                      title="Mês Anterior"
                    >
                      <ChevronLeft className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={handleNextCalMonth}
                      className="p-1.5 rounded-md hover:bg-slate-100 text-slate-600"
                      title="Próximo Mês"
                    >
                      <ChevronRight className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                {/* Weekday column headers */}
                <div className="grid grid-cols-7 text-center font-bold text-[10px] text-slate-400">
                  <span>D</span>
                  <span>S</span>
                  <span>T</span>
                  <span>Q</span>
                  <span>Q</span>
                  <span>S</span>
                  <span>S</span>
                </div>

                {/* Days Grid */}
                <div className="grid grid-cols-7 gap-1">
                  {calendarDays.map((cell, idx) => {
                    const hasRdo = rdosMap.has(cell.dateKey);
                    const needsReview = (rdosMap.get(cell.dateKey)?.pending_updates || []).length > 0;
                    const photoCount = photoDatesMap.get(cell.dateKey) || 0;
                    const hasPhotos = photoCount > 0;
                    const isSelected = cell.dateKey === currentDate;

                    return (
                      <button
                        key={idx}
                        type="button"
                        onClick={() => {
                          setCurrentDate(cell.dateKey);
                          setCalendarOpen(false);
                        }}
                        title={`${brDate(cell.dateKey)}${hasRdo ? ' • RDO Gerado' : ''}${hasPhotos ? ` • ${photoCount} foto(s)` : ''}${needsReview ? ' • atualização para revisar' : ''}`}
                        className={`h-8 rounded-lg flex flex-col items-center justify-center relative text-xs font-bold transition ${
                          !cell.isCurrentMonth
                            ? 'text-slate-300 hover:text-slate-500'
                            : isSelected
                            ? 'ring-2 ring-blue-500 font-black'
                            : 'text-slate-700 hover:bg-slate-100'
                        } ${
                          hasRdo
                            ? 'bg-emerald-100 text-emerald-900 border border-emerald-400 hover:bg-emerald-200'
                            : ''
                        }`}
                      >
                        <span className="leading-tight">{cell.dayNumber}</span>
                        {needsReview && (
                          <span className="w-2 h-2 rounded-full absolute top-0.5 right-0.5 bg-orange-500 ring-1 ring-white" aria-label="Atualização para revisar" />
                        )}
                        {/* Ponto indicador de Registro Fotográfico */}
                        {hasPhotos && (
                          <span
                            className={`w-1.5 h-1.5 rounded-full absolute bottom-1 ${
                              hasRdo ? 'bg-amber-600' : 'bg-amber-500'
                            }`}
                          />
                        )}
                      </button>
                    );
                  })}
                </div>

                {/* Legend Footer */}
                <div className="pt-2 border-t border-slate-100 flex items-center justify-between text-[10px] text-slate-500">
                  <div className="flex items-center gap-2">
                    <span className="flex items-center gap-1">
                      <span className="w-2.5 h-2.5 rounded bg-emerald-100 border border-emerald-400 inline-block" />
                      <span>RDO gerado</span>
                    </span>
                    <span className="flex items-center gap-1">
                      <span className="w-2 h-2 rounded-full bg-amber-500 inline-block" />
                      <span>Com fotos</span>
                    </span>
                    <span className="flex items-center gap-1">
                      <span className="w-2 h-2 rounded-full bg-orange-500 inline-block" />
                      <span>Revisar</span>
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      handleSetToday();
                      setCalendarOpen(false);
                    }}
                    className="font-bold text-blue-600 hover:underline"
                  >
                    Hoje
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* =====================================================================
              ITEM 3: APROVADO — STATUS BADGE & PHOTO COUNT (EXATAMENTE COMO NA FOTO 3)
             ===================================================================== */}
          <div className="flex flex-wrap items-center gap-2">
            {dayExists ? (
              isLocked ? (
                <span className="px-3 py-1 rounded-full text-xs font-bold bg-emerald-100 text-emerald-800 border border-emerald-300 flex items-center gap-1">
                  <Lock className="w-3 h-3 text-emerald-700" />
                  Folha Nº {rdoData.folio_number} — FINALIZADO
                </span>
              ) : (
                <span className="px-3 py-1 rounded-full text-xs font-bold bg-amber-100 text-amber-800 border border-amber-300 flex items-center gap-1">
                  <Unlock className="w-3 h-3 text-amber-700" />
                  Folha Nº {rdoData.folio_number} — RASCUNHO
                </span>
              )
            ) : (
              <span className="px-3 py-1 rounded-full text-xs font-bold bg-slate-100 text-slate-600 border border-slate-300">
                Sem RDO criado para esta data
              </span>
            )}

            <span className="text-xs text-slate-600">
              Fotos no dia: <strong className="text-slate-900">{rdoData.photos_count || 0}</strong>
            </span>

            {dayExists && canDeleteRdo && !isLocked && (
              <button
                type="button"
                onClick={handleDeleteRdo}
                className="p-1.5 rounded-lg text-rose-500 hover:bg-rose-50 hover:text-rose-700 transition"
                title="Excluir este RDO"
              >
                <Trash2 className="w-4 h-4" />
              </button>
            )}
          </div>
        </div>

        {/* Action Buttons for current day */}
        <div className="grid grid-cols-1 sm:flex sm:flex-wrap items-center gap-2 w-full md:w-auto">
          {dayExists && !isLocked && canEditRdo && (
            <>
              <button
                type="button"
                onClick={handleSyncWithPhotos}
                disabled={syncing}
                className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl border border-sky-300 bg-sky-50 hover:bg-sky-100 text-sky-800 text-xs font-bold shadow-xs transition"
                title="Sincroniza os serviços a partir das fotos deste dia"
              >
                <RefreshCw className={`w-3.5 h-3.5 text-sky-600 ${syncing ? 'animate-spin' : ''}`} />
                Sincronizar com Fotos
              </button>

              <button
                type="button"
                onClick={() => handleSaveRdo('draft')}
                disabled={saving}
                className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-xs font-bold shadow-xs transition"
              >
                <Save className="w-3.5 h-3.5 text-slate-600" />
                Salvar Rascunho
              </button>

              {canFinalizeRdo && (
              <button
                type="button"
                onClick={handleFinalizeRdo}
                disabled={saving}
                className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-bold shadow-xs transition"
              >
                <Check className="w-4 h-4 text-emerald-200" />
                Finalizar RDO
              </button>
              )}
            </>
          )}

          {dayExists && isLocked && !monthClosure && canReopenRdo && (
            <button
              type="button"
              onClick={handleReopenRdo}
              disabled={saving}
              className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-xl border border-amber-300 bg-amber-50 hover:bg-amber-100 text-amber-900 text-xs font-bold shadow-xs transition"
            >
              <Unlock className="w-3.5 h-3.5 text-amber-700" />
              Reabrir para Correções
            </button>
          )}
        </div>
      </div>

      {/* =========================================================================
          ITEM 4: THREE CLEAR CREATION OPTIONS WHEN NO RDO EXISTS (FOTO 4)
          a) Criar RDO para a data atual
          b) Gerar RDO para todos os dias do período selecionado com fotos
          c) Gerar RDO de todos os dias do período (para envio mensal completo)
         ========================================================================= */}
      {!dayExists && (
        <div className="bg-white p-6 sm:p-8 rounded-2xl border border-slate-200 shadow-xs text-center space-y-5">
          <div className="w-14 h-14 mx-auto rounded-2xl bg-amber-50 border border-amber-200 flex items-center justify-center text-amber-600">
            <FileText className="w-7 h-7" />
          </div>

          <div className="max-w-xl mx-auto space-y-1">
            <h3 className="text-base font-bold text-slate-900">
              Nenhum Diário de Obras criado para {brDate(currentDate)}
            </h3>
            <p className="text-xs text-slate-500">
              O sistema não cria RDOs fictícios automaticamente para dias vazios. Escolha abaixo como deseja gerar:
            </p>
          </div>

          {/* Details Card */}
          <div className="p-3 bg-slate-50 border border-slate-200 rounded-xl max-w-lg mx-auto text-xs text-slate-700 space-y-1 text-left">
            <div>
              Fotos registradas nesta data: <strong>{rdoData.photos_count || 0} foto(s)</strong>
            </div>
            {rdoData.suggested_services?.length > 0 && (
              <div className="text-[11px] text-emerald-700 font-semibold truncate">
                Serviços detectados: {rdoData.suggested_services.join(', ')}
              </div>
            )}
            <div>
              Esta data será a <strong>Folha Nº {rdoData.folio_number || 1}</strong> do mês (a numeração recomeça em 1 todo mês).
            </div>
            <div className="text-slate-500 pt-1 border-t border-slate-200 text-[11px]">
              Período selecionado no filtro: <strong>{brDate(fromDate)}</strong> até <strong>{brDate(toDate)}</strong> ({totalDaysInPeriod} dias • {photoDatesInPeriod.length} com fotos)
            </div>
          </div>

          {/* Three Explicit Creation Buttons */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3 max-w-3xl mx-auto pt-2">
            {/* Opção A: Apenas a data selecionada */}
            <button
              type="button"
              onClick={handleCreateRdoForCurrentDate}
              disabled={saving || batchActionLoading || !canCreateRdo}
              className="disabled:opacity-50 disabled:cursor-not-allowed p-4 rounded-xl border border-emerald-300 bg-emerald-50 hover:bg-emerald-100 text-emerald-950 font-bold text-xs flex flex-col items-center justify-between gap-2 shadow-xs transition group text-center"
            >
              <div className="flex items-center gap-1.5 text-emerald-700 font-black">
                <Plus className="w-4 h-4" />
                <span>Opção A: Criar Este Dia</span>
              </div>
              <p className="text-[11px] font-normal text-emerald-800">
                Gera o RDO da Folha Nº {rdoData.folio_number || 1} apenas para {brDate(currentDate)}.
              </p>
              <span className="mt-1 px-3 py-1 rounded-lg bg-emerald-700 text-white text-[11px] font-bold group-hover:bg-emerald-800">
                Criar RDO do Dia
              </span>
            </button>

            {/* Opção B: Dias com fotos do período */}
            <button
              type="button"
              onClick={handleGenerateRdoForPhotoDaysInPeriod}
              disabled={saving || batchActionLoading || !canBatchRdo}
              className="disabled:opacity-50 disabled:cursor-not-allowed p-4 rounded-xl border border-sky-300 bg-sky-50 hover:bg-sky-100 text-sky-950 font-bold text-xs flex flex-col items-center justify-between gap-2 shadow-xs transition group text-center"
            >
              <div className="flex items-center gap-1.5 text-sky-700 font-black">
                <Sparkles className="w-4 h-4" />
                <span>Opção B: Dias com Fotos</span>
              </div>
              <p className="text-[11px] font-normal text-sky-800">
                Gera RDOs para os {photoDatesInPeriod.length} dias do período que possuem fotos registradas. Mostra a prévia antes de gravar.
              </p>
              <span className="mt-1 px-3 py-1 rounded-lg bg-sky-700 text-white text-[11px] font-bold group-hover:bg-sky-800">
                Gerar RDOs com Fotos
              </span>
            </button>

            {/* Opção C: Todos os dias do período (completo com dias sem fotos) */}
            <button
              type="button"
              onClick={handleGenerateCompleteRdoForEveryDayInPeriod}
              disabled={saving || batchActionLoading || !canBatchRdo}
              className="disabled:opacity-50 disabled:cursor-not-allowed p-4 rounded-xl border border-amber-300 bg-amber-50 hover:bg-amber-100 text-amber-950 font-bold text-xs flex flex-col items-center justify-between gap-2 shadow-xs transition group text-center"
            >
              <div className="flex items-center gap-1.5 text-amber-800 font-black">
                <FileStack className="w-4 h-4 text-amber-600" />
                <span>Opção C: Período Completo</span>
              </div>
              <p className="text-[11px] font-normal text-amber-900">
                Gera todas as folhas ({totalDaysInPeriod} dias), incluindo domingos e chuvas, para envio mensal completo. Mostra a prévia antes de gravar.
              </p>
              <span className="mt-1 px-3 py-1 rounded-lg bg-amber-600 text-slate-950 text-[11px] font-bold group-hover:bg-amber-700 group-hover:text-white">
                Gerar Período Completo
              </span>
            </button>
          </div>
        </div>
      )}

      {/* =========================================================================
          OFFICIAL DER/PR TEMPLATE VIEW (APPROVED LAYOUT)
         ========================================================================= */}
      {dayExists && monthClosure && (
        <div className="p-3.5 rounded-xl bg-indigo-50 border border-indigo-200 text-indigo-900 text-xs font-semibold flex flex-wrap items-center gap-2">
          <Lock className="w-4 h-4 text-indigo-600 shrink-0" />
          <span className="flex-1 min-w-0">
            Mês {monthLabel(monthClosure.month)} fechado em {brDate(String(monthClosure.closed_at || '').slice(0, 10))}
            {monthClosure.retroactive ? ' (registrado como já entregue)' : ''}. Esta folha mostra os dados da emissão Rev.{' '}
            {String(monthClosure.revision).padStart(2, '0')}. Para alterar, reabra o mês no Fechamento do mês.
          </span>
          <button type="button" onClick={() => setClosingOpen(true)} className="text-indigo-700 underline font-bold">
            Abrir fechamento
          </button>
        </div>
      )}

      {dayExists && (rdoData.auto_changes || []).length > 0 && (
        <section role="status" className="rounded-xl border border-sky-200 bg-sky-50 p-4 space-y-2">
          <h3 className="text-sm font-bold text-sky-950">Folha {rdoData.folio_number} · {brDate(currentDate)} · rascunho atualizado automaticamente</h3>
          <ul className="space-y-1 text-xs text-sky-900">
            {rdoData.auto_changes.map((c, i) => (
              <li key={`${c.at}-${i}`}>{c.text} <span className="text-sky-700/70">({new Date(c.at).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })})</span></li>
            ))}
          </ul>
          <p className="text-[11px] text-sky-800">Confira os serviços e o clima abaixo. O aviso some quando você salvar a folha.</p>
        </section>
      )}

      {dayExists && (rdoData.pending_updates || []).length > 0 && (
        <section className="rounded-xl border border-orange-200 bg-orange-50 p-4 space-y-3" aria-labelledby="pending-updates-title">
          <h3 id="pending-updates-title" className="text-sm font-bold text-orange-950">
            Folha {rdoData.folio_number} · {brDate(currentDate)} · finalizada · {rdoData.pending_updates.length === 1 ? '1 atualização disponível' : `${rdoData.pending_updates.length} atualizações disponíveis`}
          </h3>
          <ul className="space-y-1 text-xs text-orange-900 list-disc pl-4">
            {rdoData.pending_updates.map((item) => <li key={item.key}>{item.text}</li>)}
          </ul>
          {canReopenRdo ? (
            <div className="flex flex-col sm:flex-row gap-2">
              <input
                id="pending-updates-reason"
                value={applyUpdatesReason}
                onChange={(e) => setApplyUpdatesReason(e.target.value)}
                placeholder="Motivo da reabertura (obrigatório)"
                className="flex-1 rounded-lg border border-orange-300 bg-white px-3 py-1.5 text-xs"
              />
              <div className="flex gap-2">
                <button type="button" disabled={!applyUpdatesReason.trim() || pendingBusy} onClick={handleApplyUpdates} className="rounded-lg bg-orange-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-orange-700 disabled:opacity-50">Reabrir e aplicar</button>
                <button type="button" disabled={pendingBusy} onClick={handleDismissUpdates} className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-50">Manter como está</button>
              </div>
            </div>
          ) : (
            <p className="text-[11px] text-orange-800">Peça a um Engenheiro ou Administrador para reabrir e aplicar.</p>
          )}
        </section>
      )}

      {dayExists && recurringRows.length > 0 && (
        <section className="rounded-xl border border-violet-200 bg-violet-50 p-4 space-y-3" aria-labelledby="recurring-suggestions-title">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <h3 id="recurring-suggestions-title" className="text-sm font-bold text-violet-950">
                {recurringPending > 0 ? 'Sugestões recorrentes para este dia' : 'Atividades recorrentes deste dia'}
              </h3>
              <p className="mt-1 text-xs text-violet-800">
                {recurringPending > 0
                  ? 'Ainda não são serviços confirmados. Para cada item, escolha incluir no RDO ou ignorar.'
                  : `${recurringRows.filter((r) => r.state === 'included').length} na folha, ${recurringRows.filter((r) => r.state !== 'included').length} fora. Você pode rever a escolha a qualquer momento.`}
                {isLocked && ' Folha finalizada: reabra para alterar.'}
              </p>
            </div>
            {recurringPending === 0 && (
              <button
                type="button"
                onClick={() => setRecurringReviewOpen((v) => !v)}
                className="rounded-lg border border-violet-300 bg-white px-3 py-1.5 text-xs font-bold text-violet-800 hover:bg-violet-100"
                aria-expanded={recurringReviewOpen}
              >
                {recurringReviewOpen ? 'Fechar' : 'Rever sugestões'}
              </button>
            )}
          </div>
          {(recurringPending > 0 || recurringReviewOpen) && (
          <ul className="space-y-2">
            {recurringRows.map((suggestion, index) => (
              <li key={suggestion.id ?? `${suggestion.activity}-${index}`} className="flex flex-col sm:flex-row sm:items-center gap-2 rounded-lg border border-violet-200 bg-white p-3">
                <span className="flex-1 text-xs font-semibold text-slate-800">{suggestion.activity || suggestion.name}</span>
                {suggestion.state !== 'pending' && (
                  <span
                    className={`self-start sm:self-auto rounded px-1.5 py-0.5 text-[10px] font-bold uppercase border ${
                      suggestion.state === 'included'
                        ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                        : 'bg-slate-50 text-slate-500 border-slate-200'
                    }`}
                  >
                    {suggestion.state === 'included' ? 'Na folha' : suggestion.state === 'ignored' ? 'Ignorada' : 'Fora da folha'}
                  </span>
                )}
                <div className="flex gap-2">
                  {suggestion.state !== 'included' && (
                    <button type="button" disabled={isLocked} onClick={() => resolveRecurringSuggestion(suggestion, true)} className="rounded-lg bg-emerald-700 px-3 py-1.5 text-xs font-bold text-white hover:bg-emerald-800 disabled:opacity-50">Incluir</button>
                  )}
                  {suggestion.state === 'pending' && (
                    <button type="button" disabled={isLocked} onClick={() => resolveRecurringSuggestion(suggestion, false)} className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-50">Ignorar</button>
                  )}
                  {suggestion.state === 'included' && (
                    <button type="button" disabled={isLocked} onClick={() => resolveRecurringSuggestion(suggestion, false)} className="rounded-lg border border-red-200 px-3 py-1.5 text-xs font-bold text-red-700 hover:bg-red-50 disabled:opacity-50">Remover da folha</button>
                  )}
                </div>
              </li>
            ))}
          </ul>
          )}
          {recurringPending === 0 && !recurringReviewOpen && !isLocked && (
            <p className="text-[11px] text-violet-700">Para tirar uma linha da folha, use também o × ao lado dela.</p>
          )}
        </section>
      )}

      {dayExists && (
        <div className="bg-white p-3 sm:p-4 rounded-2xl border border-slate-200 shadow-xs space-y-2.5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[10px] font-bold text-slate-500 uppercase mr-1">Situação do dia</span>
            {DAY_STATUS_CHOICES.map((st) => {
              const active = (rdoData.day_status || 'TRABALHADO') === st.key;
              return (
                <button
                  key={st.key}
                  type="button"
                  disabled={isLocked}
                  onClick={() =>
                    setRdoData({
                      ...rdoData,
                      day_status: st.key,
                      stoppage_reason: st.key === 'TRABALHADO' ? '' : rdoData.stoppage_reason || 'CHUVA',
                      stoppage_detail: st.key === 'TRABALHADO' ? '' : rdoData.stoppage_detail || ''
                    })
                  }
                  className={`px-3 py-1.5 rounded border text-[11px] font-bold transition ${
                    active
                      ? st.key === 'TRABALHADO'
                        ? 'bg-emerald-700 border-emerald-700 text-white'
                        : 'bg-amber-600 border-amber-600 text-white'
                      : 'bg-white border-slate-300 text-slate-700 hover:bg-slate-50'
                  } ${isLocked ? 'cursor-default' : ''}`}
                >
                  {st.label}
                </button>
              );
            })}
          </div>
          {rdoData.day_status && rdoData.day_status !== 'TRABALHADO' && (
            <div className="grid grid-cols-1 sm:grid-cols-[220px_1fr] gap-2">
              <label className="text-[11px] font-bold text-slate-600">
                Motivo
                <select
                  disabled={isLocked}
                  value={rdoData.stoppage_reason || 'OUTRO'}
                  onChange={(e) => setRdoData({ ...rdoData, stoppage_reason: e.target.value })}
                  className="mt-1 w-full px-2 py-1.5 rounded border border-slate-300 text-xs bg-white"
                >
                  {STOPPAGE_REASONS.map((r) => (
                    <option key={r.key} value={r.key}>
                      {r.label}
                    </option>
                  ))}
                </select>
              </label>
              <label className="text-[11px] font-bold text-slate-600">
                Detalhe
                <input
                  type="text"
                  disabled={isLocked}
                  value={rdoData.stoppage_detail || ''}
                  onChange={(e) => setRdoData({ ...rdoData, stoppage_detail: e.target.value })}
                  placeholder="Ex.: Finados, quebra da escavadeira EC-02"
                  className="mt-1 w-full px-2 py-1.5 rounded border border-slate-300 text-xs bg-white"
                />
              </label>
              <p className="sm:col-span-2 text-[10px] text-slate-500">
                Sai impresso nas observações da contratada: <strong>{stoppageNote(rdoData)}</strong>
                {rdoData.day_status === 'PARALISADO' ? ' Profissionais em atividade: 0.' : ''}
              </p>
            </div>
          )}
        </div>
      )}

      {dayExists && (
        <SourcesPanel
          rdo={rdoData}
          isLocked={isLocked}
          missingPhotoServices={missingPhotoServices}
          onInclude={includePhotoServices}
        />
      )}

      {dayExists && (
        <div className="bg-slate-100 p-2 sm:p-6 rounded-2xl border border-slate-300 flex justify-center">
          <div className="bg-white w-full max-w-[850px] p-3 sm:p-8 rounded-xl shadow-md border border-slate-300 space-y-3 font-sans text-xs">
            
            {/* Header: Banner Customizável (Configurado no Módulo 8 - mesmo critério do Relatório Fotográfico) */}
            <div
              className="border border-slate-900 p-2.5 sm:p-3 flex flex-col justify-center gap-1.5 min-h-[56px]"
              style={{ textAlign: bannerAlignCss }}
            >
              {showBannerImg && (
                <img
                  src={bannerImageUrl}
                  alt="Banner do Relatório"
                  className="max-h-16 max-w-full object-contain mx-auto"
                />
              )}
              {showBannerTxt && bannerText && (
                <div
                  style={{
                    fontSize:
                      bannerFontSize === 'SMALL'
                        ? '12px'
                        : bannerFontSize === 'LARGE'
                        ? '18px'
                        : '14px',
                    fontWeight: bannerBold ? '700' : '400',
                    fontStyle: bannerItalic ? 'italic' : 'normal',
                    textDecoration: bannerUnderline ? 'underline' : 'none',
                    color: bannerColor,
                    whiteSpace: 'pre-line',
                    textAlign: bannerAlignCss
                  }}
                >
                  {bannerText}
                </div>
              )}
            </div>

            {/* Top Information Grid */}
            <div className="grid grid-cols-1 md:grid-cols-2 border border-slate-900 divide-y md:divide-y-0 md:divide-x divide-slate-900">
              {/* Left Column */}
              <div className="divide-y divide-slate-900">
                <div className="p-2">
                  <span className="block text-[10px] font-bold text-slate-500 uppercase">EMPRESA</span>
                  <div className="font-bold text-xs text-slate-900 break-words">{contractorCompany}</div>
                </div>

                <div className="p-2">
                  <div className="flex flex-wrap items-center justify-between gap-1 mb-1.5">
                    <span className="text-[10px] font-bold text-slate-500 uppercase">TEMPO (CLIMA)</span>
                    {rdoData.weather_manual ? (
                      <span className="flex items-center gap-1">
                        <span className="text-[10px] font-bold text-amber-800 bg-amber-100 px-1.5 rounded">Ajustado à mão</span>
                        {rdoData.suggested_weather && !isLocked && (
                          <button
                            type="button"
                            onClick={() => setRdoData({ ...rdoData, weather_condition: rdoData.suggested_weather, weather_manual: 0 })}
                            className="text-[10px] font-semibold text-emerald-700 hover:underline"
                          >
                            Usar sugestão ({WEATHER_LABELS[rdoData.suggested_weather] || rdoData.suggested_weather})
                          </button>
                        )}
                      </span>
                    ) : rdoData.suggested_weather ? (
                      <span className="text-[10px] font-medium text-sky-700 bg-sky-50 px-1.5 rounded">Sugerido pela pluviometria</span>
                    ) : null}
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5">
                    {WEATHER_CHOICES.map((w) => {
                      const isActive = rdoData.weather_condition === w.key;
                      return (
                        <button
                          key={w.key}
                          type="button"
                          disabled={isLocked}
                          onClick={() =>
                            setRdoData({
                              ...rdoData,
                              weather_condition: w.key,
                              weather_manual: w.key !== (rdoData.suggested_weather || 'BOM') ? 1 : 0
                            })
                          }
                          className={`py-1.5 sm:py-1 text-center font-bold text-[10px] rounded border transition ${
                            isActive
                              ? 'bg-emerald-700 text-white border-emerald-700 shadow-2xs'
                              : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                          } ${isLocked ? 'cursor-default' : ''}`}
                        >
                          {w.label}
                        </button>
                      );
                    })}
                  </div>
                  {rdoData.precipitation_mm !== null && rdoData.precipitation_mm !== undefined ? (
                    <div className="mt-1.5 flex flex-wrap items-baseline gap-x-2 gap-y-0.5 rounded border border-sky-200 bg-sky-50 px-2 py-1 text-sky-800">
                      <span className="text-[11px] font-bold">
                        Precipitação: <span className="font-mono text-xs text-slate-900">{formatMm(rdoData.precipitation_mm)}</span>
                      </span>
                      {rdoData.pluviometry && (
                        <span className="text-[10px] text-sky-700">
                          {rdoData.pluviometry.station_name && <strong>{rdoData.pluviometry.station_name} · </strong>}
                          manhã {formatMm(rdoData.pluviometry.morning_mm)} · tarde {formatMm(rdoData.pluviometry.afternoon_mm)} · noite{' '}
                          {formatMm(rdoData.pluviometry.night_mm)}
                          {Number(rdoData.pluviometry.hours_lost) > 0
                            ? ` · ${String(rdoData.pluviometry.hours_lost).replace('.', ',')} h paradas`
                            : ''}
                        </span>
                      )}
                    </div>
                  ) : (
                    <div className="mt-1.5 rounded border border-amber-200 bg-amber-50 px-2 py-1 text-[10px] font-semibold text-amber-800 flex flex-wrap items-center gap-2">
                      <span>Precipitação:</span>
                      <input
                        type="number"
                        min="0"
                        step="0.1"
                        disabled={isLocked}
                        value={rdoData.precipitation_input ?? ''}
                        onChange={(e) => setRdoData({ ...rdoData, precipitation_input: e.target.value })}
                        placeholder="—"
                        aria-label="Precipitação do dia em mm"
                        className="w-20 px-1.5 py-0.5 rounded border border-amber-300 bg-white text-xs font-mono text-slate-900"
                      />
                      <span>mm</span>
                      <span className="font-medium">
                        {rdoData.project_code} · {formatDateBR(currentDate)} · {' '}
                        {monthClosure ? 'Sem medição na emissão do mês fechado.' : rdoData.rain_station_name
                          ? `Sem leitura na base ${rdoData.rain_station_name} nesta data.`
                          : 'Sem boletim local nem base vinculada nesta data. Confira Pluviometria → Bases.'}
                        {!isLocked && ' Preencha apenas se tiver uma medição. Ao salvar, ela será registrada no módulo 7.'}
                      </span>
                    </div>
                  )}
                </div>

                <div className="p-2">
                  <span className="block text-[10px] font-bold text-slate-500 uppercase">CÓDIGO</span>
                  <input
                    type="text"
                    disabled={isLocked}
                    value={rdoData.work_code || ''}
                    onChange={(e) => setRdoData({ ...rdoData, work_code: e.target.value })}
                    placeholder="Código do lote / trecho"
                    className="w-full bg-transparent font-semibold text-xs outline-none disabled:text-slate-800"
                  />
                </div>
              </div>

              {/* Right Column */}
              <div className="divide-y divide-slate-900">
                <div className="grid grid-cols-2 divide-x divide-slate-900">
                  <div className="p-2 text-center">
                    <span className="block text-[10px] font-bold text-slate-500 uppercase">Nº DA FOLHA:</span>
                    <input
                      type="number"
                      readOnly
                      value={rdoData.folio_number || 1}
                      title="Numerado pelo sistema: a primeira folha do mês é a Folha 1, na ordem das datas."
                      className="w-full text-center font-black text-sm outline-none bg-transparent cursor-default text-slate-900"
                    />
                  </div>
                  <div className="p-2 text-center">
                    <span className="block text-[10px] font-bold text-slate-500 uppercase">DATA (dd/mm/aaaa)</span>
                    <div className="flex items-center justify-center gap-1 sm:gap-2 mt-0.5 font-bold text-xs">
                      <span className="border border-slate-300 px-1.5 py-0.5 rounded bg-slate-50">{dateParts.day}</span>
                      <span>/</span>
                      <span className="border border-slate-300 px-1.5 py-0.5 rounded bg-slate-50">{dateParts.month}</span>
                      <span>/</span>
                      <span className="border border-slate-300 px-1.5 py-0.5 rounded bg-slate-50">{dateParts.year}</span>
                    </div>
                  </div>
                </div>

                <div className="p-2">
                  <span className="block text-[10px] font-bold text-slate-500 uppercase">CONTRATO Nº</span>
                  <div className="font-bold text-xs text-slate-900 break-words">{contractNumber}</div>
                </div>

                <div className="p-2">
                  <span className="block text-[10px] font-bold text-slate-500 uppercase">SUPERVISORA</span>
                  <div className="font-bold text-xs text-slate-900 break-words">{supervisorCompany}</div>
                </div>

                <div className="p-2">
                  <span className="block text-[10px] font-bold text-slate-500 uppercase mb-1">DIA DA SEMANA</span>
                  <div className="grid grid-cols-7 gap-1">
                    {WEEKDAYS.map((wd) => {
                      const isActive = wd.key === dateParts.weekdayKey;
                      return (
                        <div
                          key={wd.key}
                          className={`py-1 sm:py-0.5 text-center font-bold text-[9px] sm:text-[10px] rounded border ${
                            isActive
                              ? 'bg-emerald-700 text-white border-emerald-700'
                              : 'bg-white text-slate-600 border-slate-300'
                          }`}
                        >
                          {wd.label}
                        </div>
                      );
                    })}
                  </div>
                </div>
              </div>
            </div>

            {/* Section Header: SERVIÇOS DESENVOLVIDOS NO DIA */}
            <div className="border border-slate-900 bg-slate-50 p-2 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <span className="font-extrabold text-xs text-slate-900 tracking-wide uppercase">
                SERVIÇOS DESENVOLVIDOS NO DIA:
              </span>
              <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
                <span className="text-[11px] text-slate-500 font-semibold">
                  {servicesLines.length} linhas ({totalPages} pág.)
                </span>
                {!isLocked && (
                  <>
                    <button
                      type="button"
                      onClick={handleAddLine}
                      className="px-2.5 py-1 sm:py-0.5 rounded bg-white hover:bg-slate-100 border border-slate-300 text-[11px] font-bold text-slate-700"
                    >
                      + 1 Linha
                    </button>
                    <button
                      type="button"
                      onClick={handleAddNextPage}
                      className="px-2.5 py-1 sm:py-0.5 rounded bg-emerald-50 hover:bg-emerald-100 border border-emerald-300 text-[11px] font-bold text-emerald-800"
                    >
                      + Abrir Nova Folha (12 linhas)
                    </button>
                  </>
                )}
              </div>
            </div>

            {/* The 12 Lines Table */}
            <div className="border border-slate-900 divide-y divide-slate-200">
              {servicesLines.map((lineText, idx) => {
                const isNewPageBoundary = idx > 0 && idx % 12 === 0;
                return (
                  <React.Fragment key={idx}>
                    {isNewPageBoundary && (
                      <div className="bg-amber-100/70 p-1.5 text-center font-bold text-[10px] text-amber-900 border-y border-amber-300">
                        --- Quebra de Página: Folha {rdoData.folio_number} • Página {Math.floor(idx / 12) + 1} de {totalPages} ---
                      </div>
                    )}
                    <div className="flex items-center hover:bg-slate-50 transition">
                      <span className="w-8 text-center font-bold text-[11px] text-slate-500 border-r border-slate-200 py-2 sm:py-1.5 select-none">
                        {idx + 1}
                      </span>
                      <input
                        type="text"
                        disabled={isLocked}
                        value={lineText}
                        onChange={(e) => handleLineTextChange(idx, e.target.value)}
                        placeholder={idx === 0 && !isLocked ? 'Ex: EXECUÇÃO DE BSTC Ø0,60' : ''}
                        className="flex-1 min-w-0 px-2.5 sm:px-3 py-2 sm:py-1.5 text-[11px] font-semibold text-slate-900 bg-transparent outline-none focus:bg-amber-50/40 uppercase disabled:text-slate-900"
                      />
                      {String(lineText || '').trim() && (() => {
                        const fromPhoto = photoServiceSet.has(normService(lineText));
                        const fromRecurring = !fromPhoto && recurringServiceSet.has(normService(lineText));
                        return (
                          <span
                            className={`mr-2 px-1.5 py-0.5 rounded text-[9px] font-bold uppercase print:hidden ${
                              fromPhoto
                                ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                                : fromRecurring
                                ? 'bg-violet-50 text-violet-700 border border-violet-200'
                                : 'bg-slate-50 text-slate-400 border border-slate-200'
                            }`}
                            title={fromPhoto ? 'Veio do título de uma foto do dia (Módulo 1)' : fromRecurring ? 'Atividade recorrente deste dia' : 'Digitada na folha'}
                          >
                            {fromPhoto ? 'foto' : fromRecurring ? 'recorrente' : 'digitada'}
                          </span>
                        );
                      })()}
                      {String(lineText || '').trim() && !isLocked && (
                        <button
                          type="button"
                          onClick={() => handleRemoveLine(idx)}
                          className="mr-2 rounded p-1 text-slate-400 hover:bg-red-50 hover:text-red-600 print:hidden"
                          title="Remover esta linha da folha"
                          aria-label={`Remover linha ${idx + 1}`}
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </React.Fragment>
                );
              })}
            </div>

            {/* Workforce & Representative (opcional, em Configurações) */}
            {showResourcesBlock(rdoData.settings) && (
            <div className="grid grid-cols-1 md:grid-cols-2 border border-slate-900 divide-y md:divide-y-0 md:divide-x divide-slate-900 p-2.5 sm:p-2 gap-2.5 sm:gap-2">
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-bold text-[11px] text-slate-700">PROFISSIONAIS EM ATIVIDADE:</span>
                  <input
                    type="number"
                    readOnly
                    disabled={isLocked}
                    value={rdoData.work_force_count ?? 0}
                    title="Calculado automaticamente pelo Cadastro de Funcionários (Módulo 4)"
                    className="w-24 px-2 py-1 sm:py-0.5 border border-slate-900 font-bold text-center text-xs bg-slate-100 cursor-not-allowed disabled:text-slate-900"
                  />
                </div>
                <p className="text-[10px] text-slate-500 leading-tight -mt-1 print:hidden">
                  Automático e sempre atualizado: profissionais da obra com início até esta data e sem data de fim (ou fim a partir desta data), conforme o Módulo 4.
                </p>
                <div className="flex items-center justify-between gap-2">
                  <span className="font-bold text-[11px] text-slate-700">EQUIPAMENTOS EM ATIVIDADE:</span>
                  <input
                    type="number"
                    readOnly
                    disabled={isLocked}
                    value={rdoData.equipment_count ?? 0}
                    title="Calculado automaticamente pelo Cadastro de Equipamentos (Módulo 5)"
                    className="w-24 px-2 py-1 sm:py-0.5 border border-slate-900 font-bold text-center text-xs bg-slate-100 cursor-not-allowed disabled:text-slate-900"
                  />
                </div>
                <p className="text-[10px] text-slate-500 leading-tight -mt-1 print:hidden">
                  Automático: equipamentos da obra mobilizados até esta data e não desmobilizados antes dela, conforme o Módulo 5.
                </p>

                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-1.5 sm:gap-2">
                  <span className="font-bold text-[11px] text-slate-700">ENGENHEIRO PREPOSTO:</span>
                  <input
                    type="text"
                    disabled={isLocked}
                    value={rdoData.representative_engineer || ''}
                    onChange={(e) => setRdoData({ ...rdoData, representative_engineer: e.target.value })}
                    placeholder="Nome do preposto"
                    className="flex-1 px-2 py-1 sm:py-0.5 border border-slate-900 font-bold text-xs disabled:text-slate-900"
                  />
                </div>
              </div>

              <div className="space-y-2 pl-0 md:pl-2 pt-2.5 md:pt-0">
                <div className="flex items-center justify-between sm:justify-end gap-3">
                  <span className="font-bold text-[11px] text-slate-700">SUFICIENTE?</span>
                  <div className="inline-flex gap-1">
                    <button
                      type="button"
                      disabled={isLocked}
                      onClick={() => setRdoData({ ...rdoData, work_force_sufficient: 1 })}
                      className={`px-3 py-1 sm:py-0.5 text-[10px] font-bold border rounded ${
                        rdoData.work_force_sufficient
                          ? 'bg-emerald-700 text-white border-emerald-700'
                          : 'bg-white text-slate-700 border-slate-300'
                      }`}
                    >
                      SIM
                    </button>
                    <button
                      type="button"
                      disabled={isLocked}
                      onClick={() => setRdoData({ ...rdoData, work_force_sufficient: 0 })}
                      className={`px-3 py-1 sm:py-0.5 text-[10px] font-bold border rounded ${
                        !rdoData.work_force_sufficient
                          ? 'bg-emerald-700 text-white border-emerald-700'
                          : 'bg-white text-slate-700 border-slate-300'
                      }`}
                    >
                      NÃO
                    </button>
                  </div>
                </div>

                <div className="flex items-center justify-between sm:justify-end gap-3">
                  <span className="font-bold text-[11px] text-slate-700">PRESENTE?</span>
                  <div className="inline-flex gap-1">
                    <button
                      type="button"
                      disabled={isLocked}
                      onClick={() => setRdoData({ ...rdoData, representative_present: 1 })}
                      className={`px-3 py-1 sm:py-0.5 text-[10px] font-bold border rounded ${
                        rdoData.representative_present
                          ? 'bg-emerald-700 text-white border-emerald-700'
                          : 'bg-white text-slate-700 border-slate-300'
                      }`}
                    >
                      SIM
                    </button>
                    <button
                      type="button"
                      disabled={isLocked}
                      onClick={() => setRdoData({ ...rdoData, representative_present: 0 })}
                      className={`px-3 py-1 sm:py-0.5 text-[10px] font-bold border rounded ${
                        !rdoData.representative_present
                          ? 'bg-emerald-700 text-white border-emerald-700'
                          : 'bg-white text-slate-700 border-slate-300'
                      }`}
                    >
                      NÃO
                    </button>
                  </div>
                </div>
              </div>
            </div>
            )}

            {/* Observações da Contratada */}
            <div className="border border-slate-900 p-2.5 space-y-1.5">
              <span className="block font-bold text-[10px] text-slate-800 uppercase">
                OBSERVAÇÕES DA CONTRATADA:
              </span>
              <textarea
                rows={3}
                disabled={isLocked}
                value={rdoData.contractor_notes || ''}
                onChange={(e) => setRdoData({ ...rdoData, contractor_notes: e.target.value })}
                placeholder="Ex: Serviços complementares, paralisações por chuva ou motivo do dia sem fotos..."
                className="w-full text-xs font-medium outline-none bg-transparent resize-y disabled:text-slate-900"
              />
              {parseReportLaudos(rdoData.report_laudos).length > 0 && (
                <div className="border-t border-dashed border-slate-300 pt-1.5 text-xs text-slate-800">
                  <span className="block text-[10px] font-bold text-indigo-700">
                    Laudos das fotos deste dia (sai impresso logo após as observações; o laudo se edita na foto):
                  </span>
                  {reportLaudosText(rdoData.report_laudos)}
                </div>
              )}
            </div>

            {/* Observações da Supervisora */}
            <div className="border border-slate-900 p-2.5 space-y-1.5">
              <span className="block font-bold text-[10px] text-slate-800 uppercase">
                OBSERVAÇÕES DA SUPERVISORA:
              </span>
              <textarea
                rows={3}
                disabled={isLocked}
                value={rdoData.supervisor_notes || ''}
                onChange={(e) => setRdoData({ ...rdoData, supervisor_notes: e.target.value })}
                placeholder="Ex: DER/PR SUPERINTENDÊNCIA REGIONAL NOROESTE"
                className="w-full text-xs font-medium outline-none bg-transparent resize-y disabled:text-slate-900"
              />
            </div>

            {/* Observações do Fiscal do DER/PR */}
            <div className="border border-slate-900 p-2.5 space-y-1.5">
              <span className="block font-bold text-[10px] text-slate-800 uppercase">
                OBSERVAÇÕES DO FISCAL DO DER/PR:
              </span>
              <textarea
                rows={3}
                disabled={isLocked}
                value={rdoData.fiscal_notes || ''}
                onChange={(e) => setRdoData({ ...rdoData, fiscal_notes: e.target.value })}
                placeholder="Registros e determinações da fiscalização..."
                className="w-full text-xs font-medium outline-none bg-transparent resize-y disabled:text-slate-900"
              />
            </div>

            {/* Signatures Footer */}
            <div className="border border-slate-900 grid grid-cols-1 sm:grid-cols-3 divide-y sm:divide-y-0 sm:divide-x divide-slate-900 text-center p-3 gap-3 sm:gap-0">
              <div className="space-y-3 py-1 sm:py-0">
                <span className="block text-[9px] font-bold text-slate-600 uppercase">
                  GERENTE DE CONTRATO DA EXECUTORA
                </span>
                <span className="block font-bold text-xs text-slate-900 border-t border-slate-400 pt-1 mx-2">
                  {contractorManager}
                </span>
              </div>

              <div className="space-y-3 py-1 sm:py-0">
                <span className="block text-[9px] font-bold text-slate-600 uppercase">
                  ENGENHEIRO DA SUPERVISORA
                </span>
                <span className="block font-bold text-xs text-slate-900 border-t border-slate-400 pt-1 mx-2">
                  {supervisorEngineer}
                </span>
              </div>

              <div className="space-y-3 py-1 sm:py-0">
                <span className="block text-[9px] font-bold text-slate-600 uppercase">
                  ENGENHEIRO FISCAL DO DER
                </span>
                <span className="block font-bold text-xs text-slate-900 border-t border-slate-400 pt-1 mx-2">
                  {fiscalEngineer}
                </span>
              </div>
            </div>

            {/* Page Footer */}
            <div className="text-right text-[10px] text-slate-500 italic pt-1">
              {isLocked ? '' : 'RASCUNHO - '}FOLHA {rdoData.folio_number || 1} - PÁGINA 1 DE {totalPages}
            </div>
          </div>
        </div>
      )}

      </>
      )}

      {/* =========================================================================
          BATCH GENERATION MODAL (GERAR RDOS EM LOTE)
         ========================================================================= */}
      {batchModalOpen && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white w-full max-w-xl rounded-2xl shadow-2xl border border-slate-200 overflow-hidden space-y-4 p-6">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <div className="flex items-center gap-2">
                <Sparkles className="w-5 h-5 text-emerald-600" />
                <h3 className="font-bold text-slate-900 text-base">
                  Gerar RDOs em Lote — {currentProject.code || currentProject.name}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setBatchModalOpen(false)}
                className="p-1 rounded-lg text-slate-400 hover:text-slate-700"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <p className="text-xs text-slate-600">
              Cria rascunhos de RDO para o período filtrado ({brDate(fromDate)} até {brDate(toDate)}). Antes de gravar, você confere a prévia com a quantidade de folhas. RDOs já existentes são ignorados: não são alterados, finalizados nem duplicados.
            </p>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
              <div>
                <label className="block font-bold text-slate-700 mb-1">
                  Profissionais em atividade:
                </label>
                <p className="w-full px-3 py-2 border border-slate-200 bg-slate-50 rounded-lg text-slate-600">
                  Calculado automaticamente para cada dia pelo Cadastro de Funcionários (Módulo 4).
                </p>
              </div>

              <div>
                <label className="block font-bold text-slate-700 mb-1">
                  Clima padrão caso não haja chuva:
                </label>
                <select
                  value={batchDefaults.weather}
                  onChange={(e) => setBatchDefaults({ ...batchDefaults, weather: e.target.value })}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg outline-none bg-white font-medium"
                >
                  <option value="BOM">BOM</option>
                  <option value="INSTAVEL">INSTÁVEL</option>
                  <option value="CHUVOSO">CHUVOSO</option>
                  <option value="IMPRATICAVEL">IMPRATICÁVEL</option>
                </select>
              </div>

              <div>
                <label className="block font-bold text-slate-700 mb-1">
                  Equipe suficiente?
                </label>
                <select
                  value={batchDefaults.sufficient}
                  onChange={(e) => setBatchDefaults({ ...batchDefaults, sufficient: e.target.value })}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg outline-none bg-white font-medium"
                >
                  <option value="SIM">SIM</option>
                  <option value="NAO">NÃO</option>
                </select>
              </div>

              <div>
                <label className="block font-bold text-slate-700 mb-1">
                  Preposto presente?
                </label>
                <select
                  value={batchDefaults.present}
                  onChange={(e) => setBatchDefaults({ ...batchDefaults, present: e.target.value })}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg outline-none bg-white font-medium"
                >
                  <option value="SIM">SIM</option>
                  <option value="NAO">NÃO</option>
                </select>
              </div>
            </div>

            <div>
              <label className="block font-bold text-slate-700 text-xs mb-1">
                Observações iniciais da contratada (opcional):
              </label>
              <textarea
                rows={2}
                value={batchDefaults.contractorNotes}
                onChange={(e) => setBatchDefaults({ ...batchDefaults, contractorNotes: e.target.value })}
                placeholder="Texto inicial para todos os dias do lote..."
                className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs outline-none"
              />
            </div>

            <label className="flex items-center gap-2 text-xs font-semibold text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={includeEmptyBatch}
                onChange={(e) => setIncludeEmptyBatch(e.target.checked)}
                className="rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
              />
              Incluir também dias sem fotos no intervalo do período (geração completa de todos os dias)
            </label>

            <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-200">
              <button
                type="button"
                onClick={() => setBatchModalOpen(false)}
                className="px-4 py-2 rounded-xl border border-slate-300 text-xs font-bold text-slate-700 hover:bg-slate-50 transition"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={handleExecuteBatchModal}
                className="px-5 py-2 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-bold shadow-xs transition disabled:opacity-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 focus-visible:ring-offset-2"
              >
                Revisar prévia do lote
              </button>
            </div>
          </div>
        </div>
      )}

      {batchConfirm && (
        <RdoBatchConfirmModal
          request={batchConfirm}
          projectLabel={`${currentProject.code || ''}${currentProject.name ? ` — ${currentProject.name}` : ''}`}
          onClose={() => setBatchConfirm(null)}
          onFinished={handleBatchFinished}
        />
      )}

      {/* =========================================================================
          EXPORT MODAL (PDF / EXCEL)
         ========================================================================= */}
      {exportModalOpen && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white w-full max-w-lg rounded-2xl shadow-2xl border border-slate-200 overflow-hidden space-y-4 p-6">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <div className="flex items-center gap-2">
                <Download className="w-5 h-5 text-sky-600" />
                <h3 className="font-bold text-slate-900 text-base">Exportar Diário de Obras (RDO)</h3>
              </div>
              <button
                type="button"
                onClick={() => setExportModalOpen(false)}
                className="p-1 rounded-lg text-slate-400 hover:text-slate-700"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="space-y-3 text-xs">
              <div>
                <label className="block font-bold text-slate-700 mb-1">
                  Escopo de Exportação:
                </label>
                <select
                  value={exportScope}
                  onChange={(e) => setExportScope(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg outline-none bg-white font-medium"
                >
                  <option value="period">Período selecionado ({brDate(fromDate)} até {brDate(toDate)})</option>
                  <option value="month">Mês inteiro ({fromDate.slice(0, 7)})</option>
                  <option value="current">Apenas a folha atual ({brDate(currentDate)})</option>
                </select>
              </div>

              <div className="p-3 bg-slate-50 border border-slate-200 rounded-xl space-y-1">
                <div className="font-bold text-slate-800">
                  {exportScope === 'current'
                    ? `Será exportada a Folha Nº ${rdoData.folio_number || 1} de ${brDate(currentDate)}.`
                    : exportScope === 'month'
                    ? `Serão exportadas todas as folhas cadastradas para o mês ${fromDate.slice(0, 7)}.`
                    : `Serão exportadas todas as folhas cadastradas entre ${brDate(fromDate)} e ${brDate(toDate)}.`}
                </div>
                <div className="text-slate-500">
                  No formato PDF, cada folha segue o modelo oficial padrão DER/PR em formato A4.
                </div>
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-200">
              <button
                type="button"
                onClick={() => setExportModalOpen(false)}
                className="px-4 py-2 rounded-xl border border-slate-300 text-xs font-bold text-slate-700 hover:bg-slate-50 transition"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={() => handleExportScope('xlsx')}
                className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-900 text-amber-400 text-xs font-bold shadow-xs transition flex items-center gap-1.5"
              >
                <FileSpreadsheet className="w-4 h-4 text-emerald-400" />
                Exportar Excel (.csv)
              </button>
              <button
                type="button"
                onClick={() => handleExportScope('pdf')}
                className="px-4 py-2 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-bold shadow-xs transition flex items-center gap-1.5"
              >
                <Printer className="w-4 h-4 text-amber-300" />
                Gerar PDF Oficial
              </button>
            </div>
          </div>
        </div>
      )}

      <MonthClosingModal
        isOpen={closingOpen}
        onClose={() => setClosingOpen(false)}
        projectId={targetProjectId}
        projects={projects}
        initialMonth={String(currentDate || '').slice(0, 7)}
        canFinalize={canFinalizeRdo}
        canReopen={canReopenRdo}
        onPrint={(records) => handlePrintA4Rdo(records)}
        onGoToDate={(d) => setCurrentDate(d)}
        onChanged={() => {
          if (targetProjectId) {
            loadExistingRdos(targetProjectId);
            loadRdoForDate(currentDate, targetProjectId);
          }
        }}
      />
      {recurringActivitiesOpen && (
        <RecurringRdoActivitiesModal
          projectId={targetProjectId}
          projectLabel={`${currentProject.code || ''} — ${currentProject.name || 'Obra'}`}
          canApplyToFinal={canReopenRdo}
          onClose={() => setRecurringActivitiesOpen(false)}
          onChanged={() => loadRdoForDate(currentDate, targetProjectId)}
        />
      )}
    </div>
  );
}
