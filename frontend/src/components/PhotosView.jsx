import { localDate } from '../lib/occurrenceReport';
import { matchesPhotoDate } from '../lib/photoDates';
import React, { useState, useEffect, useMemo } from 'react';
import ImageZoomViewer from './ImageZoomViewer';
import {
  Camera,
  Plus,
  Edit3,
  Trash2,
  MapPin,
  Calendar,
  User,
  Upload,
  Eye,
  X,
  Sun,
  Cloud,
  CloudRain,
  Clock,
  Sparkles,
  Building2,
  FolderOpen,
  ChevronDown,
  ChevronRight,
  Layers,
  CopyCheck,
  Images,
  ArrowUpDown,
  ArrowDown,
  ArrowUp,
  FileText,
  FileSpreadsheet,
  HardDrive,
  AlertTriangle,
  ZoomIn,
  CheckSquare,
  CheckCircle2,
  Map as MapIcon,
  LayoutGrid,
  Crosshair,
  ExternalLink,
  Star,
  ClipboardList
} from 'lucide-react';
import PhotoUsageFields from './PhotoUsageFields';
import ReportPhotoPicker from './ReportPhotoPicker';
import { USAGE_FILTERS, matchesUsage, usageCounts, isInReport, isServicePhoto, feedsRdo, phaseTag } from '../lib/photoUsage';
import { apiRequest, formatDateBR, can } from '../api';
import { compressPhoto, formatBytes, isTouchDevice, PHOTO_MAX_DIMENSION } from '../imageUtils';
import PhotoReportModal from './PhotoReportModal';
import PhotoReportsPanel from './PhotoReportsPanel';
import PhotoReportEditor from './PhotoReportEditor';
import PhotoToOccurrenceModal from './PhotoToOccurrenceModal';
import PhotoMap from './PhotoMap';
import LocationPickerModal from './LocationPickerModal';
import { readGpsFromFile, getDeviceLocation, hasGps, formatCoords, googleMapsUrl, GPS_SOURCE_LABELS } from '../exifGps';

const MAX_OCC_PHOTOS = 20;

// Classes completas (literais) para o Tailwind gerar o CSS das cores configuráveis.
const STAGE_COLOR_CLASSES = {
  slate: 'bg-slate-100 text-slate-800 border-slate-300',
  amber: 'bg-amber-100 text-amber-800 border-amber-300',
  orange: 'bg-orange-100 text-orange-800 border-orange-300',
  rose: 'bg-rose-100 text-rose-800 border-rose-300',
  emerald: 'bg-emerald-100 text-emerald-800 border-emerald-300',
  sky: 'bg-sky-100 text-sky-800 border-sky-300',
  blue: 'bg-blue-100 text-blue-800 border-blue-300',
  indigo: 'bg-indigo-100 text-indigo-800 border-indigo-300',
  purple: 'bg-purple-100 text-purple-800 border-purple-300',
  cyan: 'bg-cyan-100 text-cyan-800 border-cyan-300'
};

// Opções padrão, usadas apenas enquanto a configuração (Configurações Gerais > Etapa Construtiva)
// não carrega ou se ela estiver vazia.
const DEFAULT_STAGES = [
  { value: 'TERRAPLANAGEM', label: 'Terraplanagem', color: STAGE_COLOR_CLASSES.amber },
  { value: 'FUNDACAO', label: 'Fundação', color: STAGE_COLOR_CLASSES.sky },
  { value: 'ESTRUTURA', label: 'Estrutura / Concreto', color: STAGE_COLOR_CLASSES.indigo },
  { value: 'ALVENARIA', label: 'Alvenaria / Vedação', color: STAGE_COLOR_CLASSES.orange },
  { value: 'INSTALACOES', label: 'Instalações (Elét/Hidr)', color: STAGE_COLOR_CLASSES.sky },
  { value: 'COBERTURA', label: 'Cobertura', color: STAGE_COLOR_CLASSES.purple },
  { value: 'ACABAMENTO', label: 'Acabamento / Revestimento', color: STAGE_COLOR_CLASSES.emerald },
  { value: 'SEGURANCA', label: 'Segurança do Trabalho (NR-18)', color: STAGE_COLOR_CLASSES.rose },
  { value: 'VISTORIA', label: 'Vistoria Geral', color: STAGE_COLOR_CLASSES.slate }
];

const WEATHER_LABELS = {
  PENDENTE: { label: 'Aguardando pluviometria', icon: Clock, color: 'text-amber-600' },
  IMPRATICAVEL: { label: 'Impraticável', icon: CloudRain, color: 'text-rose-600' },
  SEM_EXPEDIENTE: { label: 'Sem expediente', icon: Clock, color: 'text-slate-500' },
  SOL: { label: 'Ensolarado', icon: Sun, color: 'text-amber-500' },
  NUBLADO: { label: 'Nublado', icon: Cloud, color: 'text-slate-500' },
  CHUVA_FRACA: { label: 'Chuva Fraca', icon: CloudRain, color: 'text-blue-500' },
  CHUVA_FORTE: { label: 'Chuva Forte', icon: CloudRain, color: 'text-indigo-600' }
};

function AutoWeatherPreview({ projectId, date }) {
  const [label, setLabel] = useState('');
  useEffect(() => {
    if (!projectId || !date) return;
    let active = true;
    const refresh = async () => {
      if (document.hidden) return;
      try {
        const params = new URLSearchParams({ projectId, date });
        const data = await apiRequest('/api/photos/weather-preview?' + params);
        if (active) setLabel(WEATHER_LABELS[data.condition].label);
      } catch {
        if (active) setLabel('Não foi possível consultar o clima');
      }
    };
    refresh();
    const timer = setInterval(refresh, 60000);
    window.addEventListener('focus', refresh);
    return () => {
      active = false;
      clearInterval(timer);
      window.removeEventListener('focus', refresh);
    };
  }, [projectId, date]);
  return <p className="mt-1 text-xs text-sky-800" role="status">
    {projectId && date ? label || 'Consultando…' : 'Selecione obra e data'}. Atualiza com o Módulo 7.
  </p>;
}

const MONTH_NAMES = [
  'Janeiro',
  'Fevereiro',
  'Março',
  'Abril',
  'Maio',
  'Junho',
  'Julho',
  'Agosto',
  'Setembro',
  'Outubro',
  'Novembro',
  'Dezembro'
];

// Onde cada campo da foto aparece depois de salvo (legenda abaixo do campo).
const FIELD_DESTINATIONS = {
  title: 'Vai para: relatório fotográfico (Serviço) e carimbo da foto. No RDO só entra se a foto não tiver laudo (e estiver num relatório fotográfico criado).',
  location: 'Vai para: relatório fotográfico (Local) e carimbo da foto. Em branco, o relatório imprime "Canteiro".',
  description: 'Vai para: relatório fotográfico, logo após o título, e é o texto da linha de serviço do RDO do dia da foto quando ela está num relatório fotográfico criado (e marcada como Serviço executado).'
};

function FieldHint({ children }) {
  return <p className="mt-1 text-[11px] leading-snug text-slate-500">{children}</p>;
}

function cleanFileNameToTitle(filename) {
  if (!filename) return '';
  const withoutExt = filename.replace(/\.[^/.]+$/, '');
  const cleaned = withoutExt.replace(/[-_]+/g, ' ').trim();
  if (!cleaned) return '';
  return cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
}

export default function PhotosView({ projects, selectedProjectId, onRefreshDashboard, currentUser, onOpenOccurrence }) {
  const canCreatePhoto = can(currentUser, 'PHOTOS', 'create');
  const canEditPhoto = can(currentUser, 'PHOTOS', 'edit');
  const canDeletePhoto = can(currentUser, 'PHOTOS', 'delete');
  const canExportPhoto = can(currentUser, 'PHOTOS', 'export');
  // Usar fotos em ocorrências: quem pode abrir ou editar ocorrências (o servidor também confere)
  const canCreateOcc = can(currentUser, 'OCCURRENCES', 'create');
  const canEditOcc = can(currentUser, 'OCCURRENCES', 'edit');
  const canUseInOcc = canCreateOcc || canEditOcc;
  const canSeeOcc = can(currentUser, 'OCCURRENCES', 'view');
  const [selectMode, setSelectMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState([]);
  const [occPhotos, setOccPhotos] = useState(null); // fotos levadas para a janela "Usar em ocorrência"
  const [occToast, setOccToast] = useState(null); // { text, occurrence }
  const [photos, setPhotos] = useState([]);
  const [loading, setLoading] = useState(true);

  // Filters & Grouping
  const [stageFilter, setStageFilter] = useState('ALL');
  const [selectedYear, setYearFilter] = useState('ALL');
  const [selectedMonth, setMonthFilter] = useState('ALL');
  const [dateMode, setDateMode] = useState('monthly');
  const [day, setDay] = useState('');
  const [from, setFrom] = useState('');
  const [until, setUntil] = useState('');
  const yearFilter = dateMode === 'monthly' ? selectedYear : 'ALL';
  const monthFilter = dateMode === 'monthly' ? selectedMonth : 'ALL';
  const start = dateMode === 'day' ? day : dateMode === 'range' ? from : '';
  const end = dateMode === 'day' ? day : dateMode === 'range' ? until : '';
  const dateLabel = start && start === end ? `DATA: ${formatDateBR(start)}`
    : start && end ? `PERÍODO: ${formatDateBR(start)} A ${formatDateBR(end)}`
    : start ? `A PARTIR DE ${formatDateBR(start)}` : end ? `ATÉ ${formatDateBR(end)}` : '';
  const [groupBy, setGroupBy] = useState('MONTH_YEAR'); // 'MONTH_YEAR' | 'YEAR' | 'DATE' | 'STAGE' | 'NONE'
  const [sortOrder, setSortOrder] = useState('DESC'); // 'DESC' (Mais recentes) | 'ASC' (Mais antigas / Cronológica)
  const [searchQuery, setSearchQuery] = useState('');
  const [usageFilter, setUsageFilter] = useState('ALL'); // finalidade: ALL | REPORT | EVIDENCE | UNUSED
  const [flagMsg, setFlagMsg] = useState('');
  const [pickerMonth, setPickerMonth] = useState(null); // tela "Escolher fotos do relatório do mês" (AAAA-MM)
  const [collapsedGroups, setCollapsedGroups] = useState({});
  // Grade de fotos ou mapa com as fotos que têm localização
  const [viewMode, setViewMode] = useState('GRID'); // 'GRID' | 'MAP'
  // Marcar localização no mapa: { kind: 'batch', itemId } | { kind: 'edit' } | { kind: 'photo', photo }
  const [locationPicker, setLocationPicker] = useState(null);
  const [savingLocation, setSavingLocation] = useState(false);
  const [locationMsg, setLocationMsg] = useState('');

  // Modal & Edit States
  const [showModal, setShowModal] = useState(false);
  const [showReportModal, setShowReportModal] = useState(false);
  // Relatórios fotográficos criados: lista, editor (novo ou existente) e o relatório aberto para gerar
  const [showReportsPanel, setShowReportsPanel] = useState(false);
  const [reportEditor, setReportEditor] = useState(null); // { report, initialPhotoIds }
  const [openedReport, setOpenedReport] = useState(null); // { report, photos }
  const [reportsReloadKey, setReportsReloadKey] = useState(0);
  const [editingPhoto, setEditingPhoto] = useState(null);
  const [lightboxPhoto, setLightboxPhoto] = useState(null);
  // Visualizador em tela cheia com zoom: { images: [{ src, title, caption }], index }
  const [zoomView, setZoomView] = useState(null);
  const [submitting, setSubmitting] = useState(false);
  const [submitProgress, setSubmitProgress] = useState('');
  const [error, setError] = useState('');

  // Etapas Construtivas configuráveis (Configurações Gerais > Campos Personalizáveis)
  const [STAGES, setStages] = useState(DEFAULT_STAGES);
  const defaultStageCode = STAGES.some((st) => st.value === 'ESTRUTURA')
    ? 'ESTRUTURA'
    : STAGES[0]?.value || 'ESTRUTURA';

  // Common batch defaults (for New Photo Batch) & single Edit form
  const initialCommonForm = {
    project_id: selectedProjectId !== 'ALL' ? selectedProjectId : (projects[0]?.id || ''),
    taken_at: localDate(new Date()),
    weather_condition: 'AUTO',
    default_stage: defaultStageCode,
    default_location_area: '',
    // Used when editing a single existing photo:
    title: '',
    description: '',
    stage: defaultStageCode,
    location_area: '',
    // Localização no mapa da foto em edição
    latitude: null,
    longitude: null,
    gps_source: '',
    // Finalidades da foto em edição (galeria única)
    in_report: 1,
    is_service: 1,
    occurrences: [],
    origin: ''
  };

  const [form, setForm] = useState(initialCommonForm);


  useEffect(() => {
    let cancelled = false;
    apiRequest('/api/occurrence-params?group=PHOTO_STAGE')
      .then((rows) => {
        if (cancelled || !Array.isArray(rows) || rows.length === 0) return;
        const loaded = rows.map((r) => ({
          value: r.code,
          label: r.label,
          color: STAGE_COLOR_CLASSES[r.color] || STAGE_COLOR_CLASSES.slate
        }));
        setStages(loaded);
        // Se a etapa padrão do formulário foi removida da configuração, usa a primeira disponível.
        setForm((prev) => {
          const codes = loaded.map((st) => st.value);
          const next = { ...prev };
          if (!codes.includes(prev.default_stage)) next.default_stage = codes[0];
          if (!codes.includes(prev.stage)) next.stage = codes[0];
          return next;
        });
      })
      .catch((err) => console.error('Erro ao carregar etapas construtivas:', err));
    return () => {
      cancelled = true;
    };
  }, []);

  // Queue of photos when creating (supports 1 or many photos in the same batch)
  // Each item: { id, file, base64, previewUrl, title, stage, location_area, description }
  const [batchItems, setBatchItems] = useState([]);

  // Single file replacement when editing an existing photo
  const [selectedFile, setSelectedFile] = useState(null);
  const [previewUrl, setPreviewUrl] = useState('');
  const [generatedBase64, setGeneratedBase64] = useState('');
  // Info da foto de substituição (edição): tamanho original x otimizado
  const [selectedFileInfo, setSelectedFileInfo] = useState(null);
  // Otimização das imagens em andamento (redimensionamento no navegador)
  const [optimizing, setOptimizing] = useState(0);
  // Dimensões (px) da imagem aberta no lightbox
  const [lightboxDims, setLightboxDims] = useState(null);
  const showCameraButton = useMemo(() => isTouchDevice(), []);

  useEffect(() => {
    if (!editingPhoto) {
      if (selectedProjectId !== 'ALL') {
        setForm((prev) => ({ ...prev, project_id: selectedProjectId }));
      } else if (!form.project_id && projects.length > 0) {
        setForm((prev) => ({ ...prev, project_id: projects[0].id }));
      }
    }
  }, [selectedProjectId, projects, editingPhoto]);

  const loadPhotos = async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (selectedProjectId && selectedProjectId !== 'ALL') params.set('projectId', selectedProjectId);
      if (stageFilter && stageFilter !== 'ALL') params.set('stage', stageFilter);
      const data = await apiRequest(`/api/photos?${params.toString()}`);
      setPhotos(data);
    } catch (err) {
      console.error(err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadPhotos();
  }, [selectedProjectId, stageFilter]);

  const hasAutoWeather = photos.some(photo => photo.weather_auto);
  useEffect(() => {
    if (!hasAutoWeather) return;
    let active = true;
    let busy = false;
    const refresh = async () => {
      if (document.hidden || busy) return;
      busy = true;
      try {
        const params = new URLSearchParams({ weatherOnly: '1', projectId: selectedProjectId || 'ALL', stage: stageFilter });
        const rows = await apiRequest('/api/photos?' + params);
        if (!active) return;
        const conditions = new Map(rows.map(row => [row.id, row.weather_condition]));
        setPhotos(prev => {
          const changed = photo => photo.weather_auto && conditions.has(photo.id)
            && conditions.get(photo.id) !== photo.weather_condition;
          if (!prev.some(changed)) return prev;
          return prev.map(photo => changed(photo) ? { ...photo, weather_condition: conditions.get(photo.id) } : photo);
        });
      } catch (err) {
        console.warn('Falha ao consultar clima das fotos', err);
      } finally { busy = false; }
    };
    const timer = setInterval(refresh, 60000);
    window.addEventListener('focus', refresh);
    return () => {
      active = false;
      clearInterval(timer);
      window.removeEventListener('focus', refresh);
    };
  }, [hasAutoWeather, selectedProjectId, stageFilter]);

  const openCreateModal = () => {
    setEditingPhoto(null);
    setError('');
    setSubmitProgress('');
    setForm({
      ...initialCommonForm,
      project_id: selectedProjectId !== 'ALL' ? selectedProjectId : (projects[0]?.id || '')
    });
    setBatchItems([]);
    setLocationMsg('');
    setSelectedFile(null);
    setSelectedFileInfo(null);
    setGeneratedBase64('');
    setPreviewUrl('');
    setShowModal(true);
  };

  const openEditModal = (photo) => {
    setEditingPhoto(photo);
    setError('');
    setSubmitProgress('');
    setForm({
      ...initialCommonForm,
      project_id: photo.project_id,
      title: photo.title || '',
      description: photo.description || '',
      stage: photo.stage || defaultStageCode,
      location_area: photo.location_area || '',
      taken_at: String(photo.taken_at || '').slice(0, 10),
      weather_condition: photo.weather_auto ? 'AUTO' : photo.weather_condition || 'SOL',
      latitude: hasGps(photo) ? Number(photo.latitude) : null,
      longitude: hasGps(photo) ? Number(photo.longitude) : null,
      gps_source: hasGps(photo) ? photo.gps_source || 'MANUAL' : '',
      in_report: isInReport(photo) ? 1 : 0,
      is_service: isServicePhoto(photo) ? 1 : 0,
      occurrences: Array.isArray(photo.occurrences) ? photo.occurrences : [],
      origin: photo.origin || 'GALERIA'
    });
    setLocationMsg('');
    setSelectedFile(null);
    setSelectedFileInfo(null);
    setGeneratedBase64('');
    setPreviewUrl(photo.image_url || '');
    setShowModal(true);
  };

  const readAsDataURL = (file) =>
    new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = reject;
      reader.readAsDataURL(file);
    });

  // Handle selecting multiple files (or a camera capture) in Create Mode.
  // Cada imagem é redimensionada/comprimida no navegador antes de entrar na fila.
  const handleBatchFilesChange = async (e, { fromCamera = false } = {}) => {
    const files = Array.from(e.target.files || []);
    // Reset input so selecting the same file again works if needed
    e.target.value = '';
    if (files.length === 0) return;

    setOptimizing((n) => n + files.length);
    for (let index = 0; index < files.length; index++) {
      const original = files[index];
      try {
        // O GPS é lido do arquivo original: a compressão redesenha a foto e apaga o EXIF.
        const gps = await readGpsFromFile(original);
        const result = await compressPhoto(original);
        const preview = await readAsDataURL(result.file);
        const autoTitle = cleanFileNameToTitle(original.name) || '';
        const itemId = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}-${index}`;
        if (!gps && fromCamera) fillDeviceLocation(itemId);
        setBatchItems((prev) => [
          ...prev,
          {
            id: itemId,
            latitude: gps ? gps.latitude : null,
            longitude: gps ? gps.longitude : null,
            gps_source: gps ? 'EXIF' : '',
            file: result.file,
            base64: '',
            previewUrl: preview,
            title: autoTitle || `Registro Fotográfico #${prev.length + 1}`,
            stage: form.default_stage || defaultStageCode,
            location_area: form.default_location_area || '',
            description: '',
            originalSize: result.originalSize,
            size: result.file.size,
            width: result.width,
            height: result.height,
            compressed: result.compressed
          }
        ]);
      } catch (err) {
        console.error('Falha ao preparar imagem:', err);
        setError(`Não foi possível ler a imagem "${original.name}".`);
      } finally {
        setOptimizing((n) => n - 1);
      }
    }
  };

  const updateBatchItem = (itemId, field, value) => {
    setBatchItems((prev) =>
      prev.map((item) => (item.id === itemId ? { ...item, [field]: value } : item))
    );
  };

  const setBatchItemLocation = (itemId, loc) => {
    setBatchItems((prev) =>
      prev.map((item) =>
        item.id === itemId
          ? {
              ...item,
              latitude: loc ? loc.latitude : null,
              longitude: loc ? loc.longitude : null,
              gps_source: loc ? loc.gps_source : ''
            }
          : item
      )
    );
  };

  // Foto tirada agora pela câmera e sem GPS no arquivo: usa a localização do celular.
  const fillDeviceLocation = async (itemId) => {
    try {
      const loc = await getDeviceLocation();
      setBatchItems((prev) =>
        prev.map((item) =>
          item.id === itemId && !hasGps(item)
            ? { ...item, latitude: loc.latitude, longitude: loc.longitude, gps_source: 'DEVICE' }
            : item
        )
      );
    } catch (err) {
      setLocationMsg(err.message);
    }
  };

  // Lote: localização do celular em todas as fotos que ficaram sem GPS.
  const fillDeviceLocationForMissing = async () => {
    setLocationMsg('');
    try {
      const loc = await getDeviceLocation();
      setBatchItems((prev) =>
        prev.map((item) =>
          hasGps(item) ? item : { ...item, latitude: loc.latitude, longitude: loc.longitude, gps_source: 'DEVICE' }
        )
      );
    } catch (err) {
      setLocationMsg(err.message);
    }
  };

  // Foto já salva: grava a localização marcada no mapa (vinda do lightbox).
  const savePhotoLocation = async (photo, loc) => {
    setSavingLocation(true);
    try {
      const updated = await apiRequest(`/api/photos/${photo.id}`, {
        method: 'PUT',
        body: JSON.stringify(
          loc
            ? { latitude: loc.latitude, longitude: loc.longitude, gps_source: loc.gps_source || 'MANUAL' }
            : { latitude: '', longitude: '' }
        )
      });
      setPhotos((prev) => prev.map((p) => (p.id === photo.id ? { ...p, ...updated } : p)));
      setLightboxPhoto((prev) => (prev && prev.id === photo.id ? { ...prev, ...updated } : prev));
      setLocationPicker(null);
    } catch (err) {
      alert(err.message);
    } finally {
      setSavingLocation(false);
    }
  };

  const removeBatchItem = (itemId) => {
    setBatchItems((prev) => prev.filter((item) => item.id !== itemId));
  };

  const applyDefaultsToAllBatchItems = () => {
    setBatchItems((prev) =>
      prev.map((item) => ({
        ...item,
        stage: form.default_stage,
        location_area: form.default_location_area || item.location_area
      }))
    );
  };

  // Handle single file replacement in Edit Mode (também otimiza a imagem)
  const handleEditFileChange = async (e, { fromCamera = false } = {}) => {
    const original = e.target.files?.[0];
    e.target.value = '';
    if (!original) return;
    setOptimizing((n) => n + 1);
    try {
      const gps = await readGpsFromFile(original);
      const result = await compressPhoto(original);
      if (gps) {
        setForm((prev) => ({ ...prev, latitude: gps.latitude, longitude: gps.longitude, gps_source: 'EXIF' }));
        setLocationMsg('A foto nova tem GPS: a localização foi atualizada.');
      } else if (fromCamera) {
        getDeviceLocation()
          .then((loc) => {
            setForm((prev) => ({ ...prev, latitude: loc.latitude, longitude: loc.longitude, gps_source: 'DEVICE' }));
            setLocationMsg('Localização atualizada com a posição do celular.');
          })
          .catch((err) => setLocationMsg(err.message));
      }
      setSelectedFile(result.file);
      setSelectedFileInfo({
        originalSize: result.originalSize,
        size: result.file.size,
        width: result.width,
        height: result.height,
        compressed: result.compressed
      });
      setGeneratedBase64('');
      setPreviewUrl(await readAsDataURL(result.file));
    } catch (err) {
      console.error('Falha ao preparar imagem:', err);
      setError(`Não foi possível ler a imagem "${original.name}".`);
    } finally {
      setOptimizing((n) => n - 1);
    }
  };

  const buildStampedSvgBase64 = ({ projectId, title, locationArea, stage, takenAt }) => {
    const proj = projects.find((p) => Number(p.id) === Number(projectId)) || projects[0];
    const titleText = title || 'Inspeção de Execução de Serviço em Campo';
    const areaText = locationArea || 'Setor Principal • Canteiro de Obras';
    const stageText = stage || 'ESTRUTURA';
    const dateText = formatDateBR(takenAt);

    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 500" width="800" height="500">
      <defs>
        <linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stop-color="#0f172a"/>
          <stop offset="100%" stop-color="#1e3a8a"/>
        </linearGradient>
      </defs>
      <rect width="800" height="500" fill="url(#g)"/>
      <g stroke="#f59e0b" stroke-width="2" fill="none" opacity="0.35">
        <rect x="60" y="90" width="680" height="270" stroke-dasharray="8,6"/>
        <line x1="60" y1="180" x2="740" y2="180"/>
        <line x1="60" y1="270" x2="740" y2="270"/>
        <line x1="280" y1="90" x2="280" y2="360"/>
        <line x1="520" y1="90" x2="520" y2="360"/>
      </g>
      <rect x="30" y="25" width="210" height="36" rx="6" fill="#f59e0b"/>
      <text x="135" y="49" font-family="Arial, sans-serif" font-size="14" font-weight="bold" fill="#0f172a" text-anchor="middle">${stageText}</text>
      <rect x="0" y="380" width="800" height="120" fill="rgba(15,23,42,0.92)"/>
      <line x1="0" y1="380" x2="800" y2="380" stroke="#f59e0b" stroke-width="3"/>
      <text x="30" y="418" font-family="Arial, sans-serif" font-size="21" font-weight="bold" fill="#ffffff">${titleText.replace(/[<>&"]/g, '')}</text>
      <text x="30" y="448" font-family="Arial, sans-serif" font-size="15" fill="#cbd5e1">${(proj?.name || 'Obra Axis').replace(/[<>&"]/g, '')} • ${areaText.replace(/[<>&"]/g, '')}</text>
      <text x="30" y="478" font-family="Consolas, monospace" font-size="13" fill="#f59e0b">AXIS OBRA RDO • DATA: ${dateText} • REGISTRO DE CAMPO</text>
    </svg>`;

    return `data:image/svg+xml;base64,${btoa(unescape(encodeURIComponent(svg)))}`;
  };

  const addDemoStampedPhotoToBatch = () => {
    const nextNum = batchItems.length + 1;
    const defaultTitle = `Vistoria Técnica de Execução #${nextNum}`;
    const b64 = buildStampedSvgBase64({
      projectId: form.project_id,
      title: defaultTitle,
      locationArea: form.default_location_area,
      stage: form.default_stage,
      takenAt: form.taken_at
    });

    setBatchItems((prev) => [
      ...prev,
      {
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        file: null,
        base64: b64,
        previewUrl: b64,
        title: defaultTitle,
        stage: form.default_stage || defaultStageCode,
        location_area: form.default_location_area || '',
        description: ''
      }
    ]);
  };

  const generateEditStampedImage = () => {
    const b64 = buildStampedSvgBase64({
      projectId: form.project_id,
      title: form.title,
      locationArea: form.location_area,
      stage: form.stage,
      takenAt: form.taken_at
    });
    setSelectedFile(null);
    setSelectedFileInfo(null);
    setGeneratedBase64(b64);
    setPreviewUrl(b64);
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');

    if (!form.project_id) {
      setError('Selecione a obra vinculada.');
      return;
    }

    // MODE A: EDITING SINGLE PHOTO
    if (editingPhoto) {
      if (!form.title.trim()) {
        setError('Informe o título do registro fotográfico.');
        return;
      }

      setSubmitting(true);
      try {
        const url = `/api/photos/${editingPhoto.id}`;
        if (selectedFile) {
          const fd = new FormData();
          fd.append('project_id', form.project_id);
          fd.append('title', form.title);
          fd.append('description', form.description);
          fd.append('stage', form.stage);
          fd.append('location_area', form.location_area);
          fd.append('taken_at', form.taken_at);
          fd.append('weather_condition', form.weather_condition);
          fd.append('latitude', hasGps(form) ? form.latitude : '');
          fd.append('longitude', hasGps(form) ? form.longitude : '');
          fd.append('gps_source', hasGps(form) ? form.gps_source : '');
          fd.append('in_report', form.in_report ? '1' : '0');
          fd.append('is_service', form.is_service ? '1' : '0');
          fd.append('image', selectedFile);

          await apiRequest(url, { method: 'PUT', body: fd });
        } else {
          await apiRequest(url, {
            method: 'PUT',
            body: JSON.stringify({
              project_id: form.project_id,
              title: form.title,
              description: form.description,
              stage: form.stage,
              location_area: form.location_area,
              taken_at: form.taken_at,
              weather_condition: form.weather_condition,
              latitude: hasGps(form) ? form.latitude : '',
              longitude: hasGps(form) ? form.longitude : '',
              gps_source: hasGps(form) ? form.gps_source : '',
              in_report: form.in_report ? 1 : 0,
              is_service: form.is_service ? 1 : 0,
              ...(generatedBase64 ? { image_base64: generatedBase64 } : {})
            })
          });
        }

        setShowModal(false);
        setEditingPhoto(null);
        await loadPhotos();
        if (onRefreshDashboard) onRefreshDashboard();
      } catch (err) {
        setError(err.message);
      } finally {
        setSubmitting(false);
      }
      return;
    }

    // MODE B: CREATING 1 OR MULTIPLE PHOTOS OF THE SAME DAY
    if (batchItems.length === 0) {
      setError('Selecione pelo menos uma foto do dispositivo ou clique em "+ Gerar Foto com Carimbo".');
      return;
    }

    const emptyTitleItem = batchItems.find((item) => !item.title || !item.title.trim());
    if (emptyTitleItem) {
      setError('Todas as fotos da lista precisam ter um título preenchido.');
      return;
    }

    setSubmitting(true);
    try {
      for (let i = 0; i < batchItems.length; i++) {
        const item = batchItems[i];
        setSubmitProgress(`Salvando foto ${i + 1} de ${batchItems.length}...`);

        if (item.file) {
          const fd = new FormData();
          fd.append('project_id', form.project_id);
          fd.append('title', item.title.trim());
          fd.append('description', item.description || '');
          fd.append('stage', item.stage || form.default_stage || defaultStageCode);
          fd.append('location_area', item.location_area || '');
          fd.append('taken_at', form.taken_at);
          fd.append('weather_condition', form.weather_condition);
          if (hasGps(item)) {
            fd.append('latitude', item.latitude);
            fd.append('longitude', item.longitude);
            fd.append('gps_source', item.gps_source || 'MANUAL');
          }
          fd.append('image', item.file);

          await apiRequest('/api/photos', {
            method: 'POST',
            body: fd
          });
        } else {
          const finalBase64 = buildStampedSvgBase64({
            projectId: form.project_id,
            title: item.title.trim(),
            locationArea: item.location_area,
            stage: item.stage,
            takenAt: form.taken_at
          });

          await apiRequest('/api/photos', {
            method: 'POST',
            body: JSON.stringify({
              project_id: form.project_id,
              title: item.title.trim(),
              description: item.description || '',
              stage: item.stage || form.default_stage || defaultStageCode,
              location_area: item.location_area || '',
              taken_at: form.taken_at,
              weather_condition: form.weather_condition,
              ...(hasGps(item)
                ? { latitude: item.latitude, longitude: item.longitude, gps_source: item.gps_source || 'MANUAL' }
                : {}),
              image_base64: finalBase64
            })
          });
        }
      }

      setShowModal(false);
      setBatchItems([]);
      setSubmitProgress('');
      await loadPhotos();
      if (onRefreshDashboard) onRefreshDashboard();
    } catch (err) {
      setError(err.message);
    } finally {
      setSubmitting(false);
      setSubmitProgress('');
    }
  };

  const handleDelete = async (id) => {
    if (!window.confirm('Deseja realmente excluir este registro fotográfico?')) return;
    try {
      await apiRequest(`/api/photos/${id}`, { method: 'DELETE' });
      await loadPhotos();
      if (onRefreshDashboard) onRefreshDashboard();
    } catch (err) {
      alert(err.message);
    }
  };

  const getStageBadge = (stageValue) => {
    const found = STAGES.find((s) => s.value === stageValue);
    return found || { label: stageValue, color: 'bg-slate-100 text-slate-700 border-slate-300' };
  };

  // Extract distinct years available in photos
  const availableYears = useMemo(() => {
    const yearsSet = new Set([String(new Date().getFullYear())]);
    photos.forEach((p) => {
      const y = String(p.taken_at || '').slice(0, 4);
      if (y && y.length === 4) yearsSet.add(y);
    });
    return Array.from(yearsSet).sort((a, b) => b.localeCompare(a));
  }, [photos]);

  // Filter and sort photos by search, year, month, and sortOrder (sem o filtro de finalidade)
  const periodPhotos = useMemo(() => {
    const filtered = photos.filter((p) => {
      const dateStr = String(p.taken_at || '').slice(0, 10);
      const [year, month] = dateStr.split('-');

      if (!matchesPhotoDate(dateStr, start, end)) return false;
      if (yearFilter !== 'ALL' && year !== yearFilter) return false;
      if (monthFilter !== 'ALL' && month !== monthFilter) return false;

      if (!searchQuery.trim()) return true;
      const q = searchQuery.toLowerCase();
      return (
        p.title?.toLowerCase().includes(q) ||
        p.description?.toLowerCase().includes(q) ||
        p.location_area?.toLowerCase().includes(q) ||
        p.project_name?.toLowerCase().includes(q)
      );
    });

    return [...filtered].sort((a, b) => {
      const dateA = String(a.taken_at || '');
      const dateB = String(b.taken_at || '');
      if (dateA !== dateB) {
        return sortOrder === 'ASC'
          ? dateA.localeCompare(dateB)
          : dateB.localeCompare(dateA);
      }
      return sortOrder === 'ASC'
        ? Number(a.id) - Number(b.id)
        : Number(b.id) - Number(a.id);
    });
  }, [photos, start, end, yearFilter, monthFilter, searchQuery, sortOrder]);

  // Finalidade (Todas / No relatório / Evidências / Sem uso) por cima do período
  const usageTotals = useMemo(() => usageCounts(periodPhotos), [periodPhotos]);
  const filteredPhotos = useMemo(
    () => (usageFilter === 'ALL' ? periodPhotos : periodPhotos.filter((p) => matchesUsage(p, usageFilter))),
    [periodPhotos, usageFilter]
  );
  // O relatório fotográfico leva só as fotos com ★ do período filtrado
  const reportPhotos = useMemo(() => periodPhotos.filter(isInReport), [periodPhotos]);

  // Abre a escolha das fotos do relatório no mês do filtro (ou no mês mais recente com fotos)
  const openReportPicker = () => {
    const filtered = yearFilter !== 'ALL' && monthFilter !== 'ALL' ? `${yearFilter}-${monthFilter}` : '';
    const latest = photos.map((p) => String(p.taken_at || '').slice(0, 7)).sort().pop() || '';
    setShowReportModal(false);
    setPickerMonth(filtered || (start || end).slice(0, 7) || latest);
  };
  const handlePickerSaved = ({ on, off, month, openReport }) => {
    const onSet = new Set(on);
    const offSet = new Set(off);
    setPhotos((prev) =>
      prev.map((p) => (onSet.has(p.id) ? { ...p, in_report: 1 } : offSet.has(p.id) ? { ...p, in_report: 0 } : p))
    );
    setPickerMonth(null);
    const n = on.length + off.length;
    setFlagMsg(n ? `Relatório atualizado: ${on.length} foto(s) incluída(s), ${off.length} retirada(s).` : '');
    if (openReport) {
      const [y, m] = String(month).split('-');
      if (y && m) {
        setDateMode('monthly');
        setYearFilter(y);
        setMonthFilter(m);
      }
      setShowReportModal(true);
    }
  };

  // Abre um relatório criado para gerar o PDF / Excel (busca as fotos dele no servidor)
  const openSavedReport = async (report) => {
    setFlagMsg('');
    try {
      const full = await apiRequest(`/api/photos/reports/${report.id}`);
      setOpenedReport({ report: full, photos: full.photos || [] });
    } catch (err) {
      setFlagMsg(err.message);
    }
  };
  const handleReportSaved = (saved, { openReport }) => {
    setReportEditor(null);
    setReportsReloadKey((k) => k + 1);
    if (selectMode) exitSelectMode();
    setFlagMsg(`Relatório "${saved.title}" salvo com ${saved.photo_ids?.length || saved.photo_count || 0} foto(s).`);
    if (openReport) openSavedReport(saved);
    else setShowReportsPanel(true);
  };

  // Liga/desliga fotos no relatório do mês (★)
  const setReportFlag = async (ids, inReport) => {
    if (!ids.length) return;
    setFlagMsg('');
    try {
      await apiRequest('/api/photos/report-flags', {
        method: 'POST',
        body: JSON.stringify({ photo_ids: ids, in_report: inReport })
      });
      const set = new Set(ids);
      setPhotos((prev) => prev.map((p) => (set.has(p.id) ? { ...p, in_report: inReport ? 1 : 0 } : p)));
      setLightboxPhoto((prev) => (prev && set.has(prev.id) ? { ...prev, in_report: inReport ? 1 : 0 } : prev));
      if (ids.length > 1) {
        setFlagMsg(`${ids.length} fotos ${inReport ? 'colocadas no' : 'tiradas do'} relatório.`);
      }
    } catch (err) {
      setFlagMsg(err.message);
    }
  };

  // Soma do tamanho dos arquivos (para acompanhar o armazenamento)
  const filteredStorageBytes = useMemo(
    () => filteredPhotos.reduce((sum, p) => sum + (Number(p.file_size) || 0), 0),
    [filteredPhotos]
  );

  // Fotos com localização (visão Mapa) e centro sugerido para marcar uma foto nova
  const mappedPhotos = useMemo(() => filteredPhotos.filter(hasGps), [filteredPhotos]);
  const mapPoints = useMemo(
    () =>
      mappedPhotos.map((p) => ({
        id: p.id,
        latitude: Number(p.latitude),
        longitude: Number(p.longitude),
        title: p.title,
        subtitle: `${formatDateBR(p.taken_at)}${p.location_area ? ` • ${p.location_area}` : ''} • ${p.project_code || ''}`,
        thumb: p.image_url,
        // Evidência de ocorrência: moldura vermelha no mapa
        color: Array.isArray(p.occurrences) && p.occurrences.length ? '#e11d48' : undefined
      })),
    [mappedPhotos]
  );
  const mapCenter = useMemo(() => {
    const withGps = photos.filter(hasGps);
    if (!withGps.length) return undefined;
    const last = withGps[0]; // lista vem da mais recente para a mais antiga
    return [Number(last.latitude), Number(last.longitude)];
  }, [photos]);

  // Group filtered photos according to groupBy mode
  const groupedPhotos = useMemo(() => {
    if (groupBy === 'NONE') {
      return [
        {
          key: 'ALL',
          title: 'Todos os Registros Fotográficos',
          subtitle: `${filteredPhotos.length} foto(s) exibida(s)`,
          items: filteredPhotos
        }
      ];
    }

    const map = new Map();

    filteredPhotos.forEach((photo) => {
      const dateStr = String(photo.taken_at || '').slice(0, 10);
      const [year = 'Sem Data', month = '01'] = dateStr.split('-');
      const monthIdx = Math.max(0, Math.min(11, Number(month) - 1));
      const monthName = MONTH_NAMES[monthIdx] || month;

      let groupKey = 'ALL';
      let groupTitle = 'Registros';
      let groupSubtitle = '';

      if (groupBy === 'MONTH_YEAR') {
        groupKey = `${year}-${month}`;
        groupTitle = `${monthName} de ${year}`;
        groupSubtitle = `Competência ${month}/${year}`;
      } else if (groupBy === 'YEAR') {
        groupKey = year;
        groupTitle = `Ano ${year}`;
        groupSubtitle = `Registros acumulados em ${year}`;
      } else if (groupBy === 'DATE') {
        groupKey = dateStr;
        groupTitle = `Data: ${formatDateBR(dateStr)}`;
        groupSubtitle = `${monthName} de ${year}`;
      } else if (groupBy === 'STAGE') {
        const stInfo = getStageBadge(photo.stage);
        groupKey = photo.stage || 'OUTROS';
        groupTitle = `Etapa: ${stInfo.label}`;
        groupSubtitle = 'Agrupamento por disciplina construtiva';
      }

      if (!map.has(groupKey)) {
        map.set(groupKey, {
          key: groupKey,
          title: groupTitle,
          subtitle: groupSubtitle,
          items: []
        });
      }
      map.get(groupKey).items.push(photo);
    });

    return Array.from(map.values());
  }, [filteredPhotos, groupBy]);

  const toggleSelected = (photoId) => {
    setSelectedIds((prev) => {
      if (prev.includes(photoId)) return prev.filter((id) => id !== photoId);
      if (prev.length >= MAX_OCC_PHOTOS) return prev;
      return [...prev, photoId];
    });
  };
  const exitSelectMode = () => {
    setSelectMode(false);
    setSelectedIds([]);
  };
  const selectedPhotos = useMemo(
    () => selectedIds.map((id) => photos.find((p) => p.id === id)).filter(Boolean),
    [selectedIds, photos]
  );
  const selectedProjectsCount = new Set(selectedPhotos.map((p) => p.project_id)).size;

  const handleOccurrenceDone = ({ occurrence, created, added, skipped }) => {
    setOccPhotos(null);
    exitSelectMode();
    const qty = added === 1 ? '1 foto' : `${added} fotos`;
    setOccToast({
      occurrence,
      text: created
        ? `Ocorrência #${occurrence.id} aberta com ${qty} do Registro Fotográfico`
        : `${qty} ${added === 1 ? 'anexada' : 'anexadas'} à ocorrência #${occurrence.id}${skipped ? ` (${skipped} já estava${skipped > 1 ? 'm' : ''} nela)` : ''}`
    });
    loadPhotos();
    onRefreshDashboard?.();
  };

  useEffect(() => {
    if (!occToast) return undefined;
    const t = setTimeout(() => setOccToast(null), 9000);
    return () => clearTimeout(t);
  }, [occToast]);

  const toggleGroupCollapse = (key) => {
    setCollapsedGroups((prev) => ({
      ...prev,
      [key]: !prev[key]
    }));
  };

  // Linha "Localização no mapa" do envio e da edição de foto.
  const renderLocationRow = ({ point, onMark, onDevice, onClear }) => {
    const ok = hasGps(point);
    return (
      <div
        className={`flex flex-wrap items-center gap-2 rounded-lg border px-3 py-2 text-xs ${
          ok ? 'bg-emerald-50 border-emerald-200 text-emerald-900' : 'bg-slate-50 border-slate-200 text-slate-600'
        }`}
      >
        <MapPin className={`w-4 h-4 shrink-0 ${ok ? 'text-emerald-600' : 'text-slate-400'}`} />
        <span className="mr-auto">
          {ok ? (
            <>
              <strong>{GPS_SOURCE_LABELS[point.gps_source] || 'Localização'}</strong>
              <span className="font-mono ml-1.5">{formatCoords(point.latitude, point.longitude)}</span>
            </>
          ) : (
            <strong>Sem localização no mapa</strong>
          )}
        </span>
        <button
          type="button"
          onClick={onMark}
          className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-white border border-slate-300 text-slate-700 font-semibold hover:bg-slate-100"
        >
          <MapIcon className="w-3.5 h-3.5 text-amber-600" />
          {ok ? 'Ajustar no mapa' : 'Marcar no mapa'}
        </button>
        {!ok && (
          <button
            type="button"
            onClick={onDevice}
            className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-white border border-slate-300 text-slate-700 font-semibold hover:bg-slate-100"
          >
            <Crosshair className="w-3.5 h-3.5 text-amber-600" />
            Minha localização
          </button>
        )}
        {ok && onClear && (
          <button
            type="button"
            onClick={onClear}
            className="p-1 rounded-md text-slate-400 hover:text-rose-600"
            title="Remover localização"
            aria-label="Remover localização"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        )}
      </div>
    );
  };

  const renderPhotoCard = (photo) => {
    const badge = getStageBadge(photo.stage);
    const weatherInfo = WEATHER_LABELS[photo.weather_condition] || WEATHER_LABELS.SOL;
    const WeatherIcon = weatherInfo.icon;
    const isSelected = selectMode && selectedIds.includes(photo.id);
    const linkedOccs = canSeeOcc && Array.isArray(photo.occurrences) ? photo.occurrences : [];

    return (
      <div
        key={photo.id}
        className={`bg-white rounded-xl border overflow-hidden shadow-sm hover:shadow-md transition flex flex-col ${
          isSelected ? 'border-amber-500 ring-2 ring-amber-500' : 'border-slate-200'
        }`}
      >
        <div
          className="relative h-52 bg-slate-900 cursor-pointer group overflow-hidden"
          onClick={() => {
            if (selectMode) {
              toggleSelected(photo.id);
              return;
            }
            setLightboxDims(null);
            setLightboxPhoto(photo);
          }}
        >
          <img
            src={photo.image_url}
            alt={photo.title}
            className="w-full h-full object-cover group-hover:scale-105 transition duration-300"
          />
          <div className="absolute inset-0 bg-gradient-to-t from-slate-950/75 via-transparent to-slate-950/30 opacity-80 group-hover:opacity-100 transition" />
          {selectMode ? (
            <span
              className={`absolute top-3 left-3 w-7 h-7 rounded-lg border-2 flex items-center justify-center ${
                isSelected ? 'bg-amber-500 border-amber-500 text-slate-950' : 'bg-slate-900/40 border-white text-transparent'
              }`}
              aria-hidden="true"
            >
              <CheckCircle2 className="w-4 h-4" />
            </span>
          ) : (
            <span
              className={`absolute top-3 left-3 px-2.5 py-1 rounded-md text-xs font-bold border ${badge.color}`}
            >
              {badge.label}
            </span>
          )}
          <div className={`absolute top-3 right-3 flex items-center gap-1.5 ${selectMode ? 'hidden' : ''}`}>
            {canEditPhoto ? (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setReportFlag([photo.id], !isInReport(photo));
                }}
                className={`p-2 rounded-lg shadow-sm transition border ${
                  isInReport(photo)
                    ? 'bg-indigo-600 border-indigo-600 text-white hover:bg-indigo-500'
                    : 'bg-white/85 border-white text-slate-500 hover:text-indigo-600'
                }`}
                title={isInReport(photo) ? 'No relatório do mês (toque para tirar)' : 'Fora do relatório do mês (toque para incluir)'}
                aria-label={isInReport(photo) ? 'Tirar do relatório do mês' : 'Pôr no relatório do mês'}
                aria-pressed={isInReport(photo)}
              >
                <Star className={`w-4 h-4 ${isInReport(photo) ? 'fill-current' : ''}`} />
              </button>
            ) : (
              isInReport(photo) && (
                <span className="p-2 rounded-lg bg-indigo-600 text-white" title="No relatório do mês">
                  <Star className="w-4 h-4 fill-current" />
                </span>
              )
            )}
            {canUseInOcc && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setOccPhotos([photo]);
                }}
                className="p-2 rounded-lg bg-amber-500 text-slate-950 hover:bg-amber-400 shadow-sm transition"
                title="Usar em ocorrência"
                aria-label="Usar em ocorrência"
              >
                <AlertTriangle className="w-4 h-4" />
              </button>
            )}
            {canEditPhoto && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  openEditModal(photo);
                }}
                className="p-2 rounded-lg bg-slate-900/75 text-white hover:bg-amber-500 hover:text-slate-950 transition"
                title="Editar registro fotográfico"
              >
                <Edit3 className="w-4 h-4" />
              </button>
            )}
            <button
              type="button"
              className="p-2 rounded-lg bg-slate-900/75 text-white hover:bg-amber-500 hover:text-slate-950 transition"
              title="Ampliar imagem"
            >
              <Eye className="w-4 h-4" />
            </button>
          </div>
          <div className="absolute bottom-3 left-3 right-3 flex items-center justify-between text-xs text-white font-medium">
            <span className="inline-flex items-center gap-1.5">
              <span className="inline-flex items-center gap-1 bg-slate-900/75 px-2 py-1 rounded">
                <Building2 className="w-3.5 h-3.5 text-amber-400" />
                {photo.project_code}
              </span>
              {hasGps(photo) && (
                <span
                  className="inline-flex items-center bg-emerald-600/90 px-1.5 py-1 rounded"
                  title="Foto com localização no mapa"
                  aria-label="Foto com localização no mapa"
                >
                  <MapPin className="w-3.5 h-3.5 text-white" />
                </span>
              )}
            </span>
            <span className="inline-flex items-center gap-1.5">
              {photo.file_size > 0 && (
                <span
                  className="inline-flex items-center gap-1 bg-slate-900/75 px-2 py-1 rounded"
                  title="Tamanho do arquivo armazenado"
                >
                  <HardDrive className="w-3.5 h-3.5 text-amber-400" />
                  {formatBytes(photo.file_size)}
                </span>
              )}
              <span className="inline-flex items-center gap-1 bg-slate-900/75 px-2 py-1 rounded">
                <Calendar className="w-3.5 h-3.5 text-amber-400" />
                {formatDateBR(photo.taken_at)}
              </span>
            </span>
          </div>
        </div>

        <div className="p-4 flex-1 flex flex-col justify-between space-y-3">
          <div>
            <h3 className="font-bold text-slate-900 text-base line-clamp-1">{photo.title}</h3>
            <p className="text-xs font-medium text-amber-700 mt-0.5">{photo.project_name}</p>
            <div className="flex flex-wrap gap-1.5 mt-2">
              {isInReport(photo) ? (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-bold bg-indigo-50 text-indigo-700 border border-indigo-200">
                  <Star className="w-3 h-3 fill-current" />
                  Relatório
                </span>
              ) : (
                <span className="inline-flex items-center px-2 py-0.5 rounded-md text-[11px] font-semibold text-slate-500 border border-slate-200">
                  Fora do relatório
                </span>
              )}
              {feedsRdo(photo) && (
                <span
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-bold bg-sky-50 text-sky-800 border border-sky-200"
                  title="Está num relatório fotográfico criado: o laudo (ou o título, sem laudo) vira serviço no RDO do dia"
                >
                  <ClipboardList className="w-3 h-3" />
                  RDO
                </span>
              )}
              {linkedOccs.map((o) => (
                <button
                  key={o.id}
                  type="button"
                  onClick={() => onOpenOccurrence?.(o.id, photo.project_id)}
                  className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-bold border hover:brightness-95 transition ${phaseTag(o.phase).cls}`}
                  title={`Abrir ocorrência: ${o.title}`}
                >
                  <AlertTriangle className="w-3 h-3" />
                  Oc. #{o.id} · {phaseTag(o.phase).label}
                </button>
              ))}
            </div>
            {photo.description && (
              <p className="text-xs text-slate-600 mt-2 line-clamp-2 leading-relaxed">
                {photo.description}
              </p>
            )}
          </div>

          <div className="pt-3 border-t border-slate-100 space-y-1.5 text-xs text-slate-500">
            {photo.location_area && (
              <div className="flex items-center gap-1.5">
                <MapPin className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                <span className="truncate">{photo.location_area}</span>
              </div>
            )}
            <div className="flex items-center justify-between">
              <span className="flex items-center gap-1.5 truncate">
                <User className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                {photo.author_name || 'Equipe Técnica'}
              </span>
              <div className="flex items-center gap-1.5">
                <span className="inline-flex items-center gap-1 text-slate-600 mr-1" title={weatherInfo.label + (photo.weather_auto && photo.weather_condition !== 'PENDENTE' ? ' · Pluviometria' : '')}>
                  <WeatherIcon aria-label={weatherInfo.label} className={`w-3.5 h-3.5 ${weatherInfo.color}`} />
                </span>
                {canEditPhoto && (
                  <button
                    onClick={() => openEditModal(photo)}
                    className="p-1 text-slate-400 hover:text-slate-900 rounded transition"
                    title="Editar registro"
                  >
                    <Edit3 className="w-4 h-4" />
                  </button>
                )}
                {canDeletePhoto && (
                  <button
                    onClick={() => handleDelete(photo.id)}
                    className="p-1 text-slate-400 hover:text-rose-600 rounded transition"
                    title="Excluir foto"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>
    );
  };

  return (
    <div className="space-y-6">
      {/* Header Bar */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 bg-white p-5 rounded-xl border border-slate-200 shadow-sm">
        <div>
          <div className="flex items-center gap-2.5">
            <div className="p-2 rounded-lg bg-amber-500/10 text-amber-600">
              <Camera className="w-6 h-6" />
            </div>
            <h2 className="text-xl font-bold text-slate-900">1. Registro Fotográfico de Obras</h2>
          </div>
          <p className="text-sm text-slate-500 mt-1">
            Acompanhamento visual com upload múltiplo de fotos do dia e agrupamento por Ano, Mês, Data ou Etapa.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {(canUseInOcc || canEditPhoto) && (
            <button
              type="button"
              onClick={() => (selectMode ? exitSelectMode() : setSelectMode(true))}
              className={`inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg font-semibold text-sm shadow-sm transition border ${
                selectMode
                  ? 'bg-amber-50 border-amber-400 text-amber-900'
                  : 'bg-white border-slate-300 text-slate-700 hover:bg-slate-50'
              }`}
              title="Marcar várias fotos para pôr no relatório ou usar em uma ocorrência"
            >
              <CheckSquare className="w-4 h-4" />
              {selectMode ? 'Sair da seleção' : 'Selecionar fotos'}
            </button>
          )}
          {canEditPhoto && (
            <button
              type="button"
              onClick={openReportPicker}
              className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white font-semibold text-sm shadow-sm transition"
              title="Escolher, dia por dia, as fotos que entram no relatório do mês"
            >
              <Star className="w-4 h-4" />
              Escolher fotos do relatório
            </button>
          )}
          {(canExportPhoto || canEditPhoto) && (
            <button
              type="button"
              onClick={() => setShowReportsPanel(true)}
              className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-white border border-indigo-300 text-indigo-700 hover:bg-indigo-50 font-semibold text-sm shadow-sm transition"
              title="Relatórios fotográficos criados, cada um com suas fotos e um RDO vinculado"
            >
              <FileText className="w-4 h-4" />
              Relatórios criados
            </button>
          )}
          {canExportPhoto && (
            <button
              type="button"
              onClick={() => setShowReportModal(true)}
              className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-amber-400 font-semibold text-sm shadow-sm transition border border-slate-800"
            >
              <FileText className="w-4 h-4" />
              Relatório Fotográfico (PDF / Excel)
            </button>
          )}

          {canCreatePhoto && (
            <button
              onClick={openCreateModal}
              className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-amber-500 hover:bg-amber-600 text-slate-950 font-semibold text-sm shadow-sm transition"
            >
              <Plus className="w-4 h-4" />
              Novo Registro Fotográfico (Individual ou Lote)
            </button>
          )}
        </div>
      </div>

      {/* Filters & Period Grouping Bar */}
      <div className="bg-white p-4 rounded-xl border border-slate-200 shadow-sm space-y-3">
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-6 gap-3">
          {/* Search */}
          <div className="lg:col-span-2">
            <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-400 mb-1">
              Pesquisa Rápida
            </label>
            <input
              type="text"
              placeholder="Buscar por título, pavimento, descrição ou obra..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="w-full px-3.5 py-2 rounded-lg border border-slate-300 text-sm focus:ring-2 focus:ring-amber-500 outline-none"
            />
          </div>

          <label className="block">
            <span className="block text-[11px] font-bold uppercase tracking-wider text-slate-400 mb-1">Filtrar por</span>
            <select className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm bg-white"
              value={dateMode} onChange={e => setDateMode(e.target.value)}>
              <option value="monthly">Mês / Ano</option>
              <option value="day">Data específica</option>
              <option value="range">Período</option>
            </select>
          </label>
          {dateMode === 'monthly' ? <>
          {/* Year Filter */}
          <div>
            <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-400 mb-1">
              Filtrar por Ano
            </label>
            <select
              value={yearFilter}
              onChange={(e) => setYearFilter(e.target.value)}
              className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm bg-white focus:ring-2 focus:ring-amber-500 outline-none"
            >
              <option value="ALL">Todos os Anos</option>
              {availableYears.map((yr) => (
                <option key={yr} value={yr}>
                  Ano {yr}
                </option>
              ))}
            </select>
          </div>

          {/* Month Filter */}
          <div>
            <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-400 mb-1">
              Filtrar por Mês
            </label>
            <select
              value={monthFilter}
              onChange={(e) => setMonthFilter(e.target.value)}
              className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm bg-white focus:ring-2 focus:ring-amber-500 outline-none"
            >
              <option value="ALL">Todos os Meses</option>
              {MONTH_NAMES.map((mName, idx) => {
                const mCode = String(idx + 1).padStart(2, '0');
                return (
                  <option key={mCode} value={mCode}>
                    {mCode} — {mName}
                  </option>
                );
              })}
            </select>
          </div>

          </> : (
            <div className="sm:col-span-2">
              <div className="flex items-end gap-2">
                <label className="flex-1 min-w-0">
                  <span className="block text-[11px] font-bold uppercase tracking-wider text-slate-400 mb-1">
                    {dateMode === 'day' ? 'Data da foto' : 'Data inicial'}
                  </span>
                  <input type="date" value={start} onChange={e => dateMode === 'day' ? setDay(e.target.value) : setFrom(e.target.value)}
                    className="w-full min-w-0 px-2 py-2 rounded-lg border border-slate-300 text-sm" />
                </label>
                {dateMode === 'range' && (
                  <label className="flex-1 min-w-0">
                    <span className="block text-[11px] font-bold uppercase tracking-wider text-slate-400 mb-1">Data final</span>
                    <input type="date" value={until} min={from || undefined} onChange={e => setUntil(e.target.value)}
                      className="w-full min-w-0 px-2 py-2 rounded-lg border border-slate-300 text-sm" />
                  </label>
                )}
                <button type="button" className="py-2 text-xs font-semibold text-indigo-700"
                  onClick={() => { setDay(''); setFrom(''); setUntil(''); }}>Limpar</button>
              </div>
              {end && start > end && <p role="alert" className="text-xs text-red-700 mt-1">A data final deve ser igual ou posterior à inicial.</p>}
            </div>
          )}

          {/* Stage Filter */}
          <div>
            <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-400 mb-1">
              Etapa Construtiva
            </label>
            <select
              value={stageFilter}
              onChange={(e) => setStageFilter(e.target.value)}
              className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm bg-white focus:ring-2 focus:ring-amber-500 outline-none"
            >
              <option value="ALL">Todas as Etapas</option>
              {STAGES.map((st) => (
                <option key={st.value} value={st.value}>
                  {st.label}
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* Finalidade da foto (galeria única) */}
        <div className="pt-3 border-t border-slate-100 flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-1.5 text-xs font-bold text-slate-600">
            <Star className="w-4 h-4 text-indigo-600" />
            Finalidade:
          </span>
          {USAGE_FILTERS.filter((f) => f.id !== 'EVIDENCE' || canSeeOcc).map((f) => (
            <button
              key={f.id}
              type="button"
              onClick={() => setUsageFilter(f.id)}
              aria-pressed={usageFilter === f.id}
              className={`px-3 py-1.5 rounded-full text-xs font-semibold border transition ${
                usageFilter === f.id
                  ? 'bg-indigo-600 border-indigo-600 text-white'
                  : 'bg-white border-slate-300 text-slate-700 hover:bg-slate-50'
              }`}
            >
              {f.label} ({usageTotals[f.id]})
            </button>
          ))}
          {flagMsg && <span className="text-xs text-slate-600">{flagMsg}</span>}
        </div>

        {/* Grouping & Sorting Selector Row */}
        <div className="pt-3 border-t border-slate-100 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1.5 text-xs font-bold text-slate-600">
              <Layers className="w-4 h-4 text-amber-600" />
              Agrupar registros por:
            </span>
            {[
              { id: 'MONTH_YEAR', label: 'Mês / Ano' },
              { id: 'YEAR', label: 'Ano' },
              { id: 'DATE', label: 'Dia / Data' },
              { id: 'STAGE', label: 'Etapa da Obra' },
              { id: 'NONE', label: 'Sem Agrupamento' }
            ].map((mode) => (
              <button
                key={mode.id}
                type="button"
                onClick={() => setGroupBy(mode.id)}
                className={`px-3 py-1 rounded-lg text-xs font-semibold transition border ${
                  groupBy === mode.id
                    ? 'bg-slate-900 text-amber-400 border-slate-900 shadow-2xs'
                    : 'bg-slate-50 text-slate-600 border-slate-200 hover:bg-slate-100'
                }`}
              >
                {mode.label}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-3">
            {/* Grade x Mapa */}
            <div className="inline-flex items-center rounded-lg bg-slate-100 p-0.5 border border-slate-200">
              <button
                type="button"
                onClick={() => setViewMode('GRID')}
                className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-bold transition ${
                  viewMode === 'GRID' ? 'bg-white text-slate-900 shadow-2xs' : 'text-slate-500 hover:text-slate-900'
                }`}
              >
                <LayoutGrid className="w-3.5 h-3.5 text-amber-600" />
                Grade
              </button>
              <button
                type="button"
                onClick={() => setViewMode('MAP')}
                className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-bold transition ${
                  viewMode === 'MAP' ? 'bg-white text-slate-900 shadow-2xs' : 'text-slate-500 hover:text-slate-900'
                }`}
                title="Ver as fotos no mapa pela localização"
              >
                <MapIcon className="w-3.5 h-3.5 text-amber-600" />
                Mapa
              </button>
            </div>

            {/* Sort Order Toggle */}
            <div className="inline-flex items-center rounded-lg bg-slate-100 p-0.5 border border-slate-200">
              <button
                type="button"
                onClick={() => setSortOrder('DESC')}
                className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-bold transition ${
                  sortOrder === 'DESC'
                    ? 'bg-white text-slate-900 shadow-2xs'
                    : 'text-slate-500 hover:text-slate-900'
                }`}
                title="Exibir fotos mais recentes primeiro (Ordem Decrescente)"
              >
                <ArrowDown className="w-3.5 h-3.5 text-amber-600" />
                Mais Recentes
              </button>
              <button
                type="button"
                onClick={() => setSortOrder('ASC')}
                className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-bold transition ${
                  sortOrder === 'ASC'
                    ? 'bg-white text-slate-900 shadow-2xs'
                    : 'text-slate-500 hover:text-slate-900'
                }`}
                title="Exibir fotos mais antigas primeiro (Ordem Cronológica / Crescente)"
              >
                <ArrowUp className="w-3.5 h-3.5 text-amber-600" />
                Mais Antigas (Cronológica)
              </button>
            </div>

            <div className="text-xs text-slate-500 font-medium">
              Exibindo <strong>{filteredPhotos.length}</strong> registro(s) em{' '}
              <strong>{groupedPhotos.length}</strong> período(s)/grupo(s)
              {filteredStorageBytes > 0 && (
                <span className="ml-2 inline-flex items-center gap-1 text-slate-600" title="Soma do tamanho dos arquivos das fotos exibidas">
                  <HardDrive className="w-3.5 h-3.5 text-amber-600" />
                  <strong>{formatBytes(filteredStorageBytes)}</strong> em arquivos
                  {filteredPhotos.length > 0 && <> (média {formatBytes(filteredStorageBytes / filteredPhotos.length)}/foto)</>}
                </span>
              )}
            </div>
          </div>
        </div>
      </div>

      {occToast && (
        <div className="sticky top-2 z-30 flex flex-wrap items-center gap-3 bg-emerald-900 text-emerald-50 rounded-xl px-4 py-3 shadow-lg text-sm font-semibold" role="status">
          <CheckCircle2 className="w-5 h-5 text-emerald-300 shrink-0" />
          <span className="mr-auto">{occToast.text}</span>
          {canSeeOcc && (
            <button
              type="button"
              onClick={() => onOpenOccurrence?.(occToast.occurrence.id, occToast.occurrence.project_id)}
              className="font-bold text-emerald-300 hover:text-white underline-offset-2 hover:underline"
            >
              Abrir ocorrência
            </button>
          )}
          <button type="button" onClick={() => setOccToast(null)} className="text-emerald-300 hover:text-white" aria-label="Fechar aviso">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {selectMode && (
        <div className="sticky top-2 z-30 flex flex-wrap items-center gap-3 bg-slate-900 text-white rounded-xl px-4 py-3 shadow-lg">
          <span className="mr-auto text-sm">
            <b>
              {selectedIds.length === 0
                ? 'Toque nas fotos para marcar'
                : selectedIds.length === 1
                  ? '1 foto marcada'
                  : `${selectedIds.length} fotos marcadas`}
            </b>
            {selectedIds.length >= MAX_OCC_PHOTOS && (
              <span className="block text-xs text-amber-300">Máximo de {MAX_OCC_PHOTOS} fotos por vez.</span>
            )}
            {selectedProjectsCount > 1 && (
              <span className="block text-xs text-amber-300">As fotos são de obras diferentes. Só vão as da primeira obra marcada.</span>
            )}
          </span>
          <button type="button" onClick={exitSelectMode} className="px-3 py-1.5 rounded-lg border border-slate-700 text-slate-300 hover:text-white text-xs font-bold">
            Cancelar
          </button>
          {canEditPhoto && (
            <>
              <button
                type="button"
                disabled={selectedIds.length === 0}
                onClick={async () => {
                  await setReportFlag(selectedIds, true);
                  exitSelectMode();
                }}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-indigo-600 text-white text-xs font-bold hover:bg-indigo-500 disabled:opacity-40"
              >
                <Star className="w-4 h-4" />
                Pôr no relatório
              </button>
              <button
                type="button"
                disabled={selectedIds.length === 0}
                onClick={async () => {
                  await setReportFlag(selectedIds, false);
                  exitSelectMode();
                }}
                className="px-3.5 py-1.5 rounded-lg border border-slate-600 text-slate-200 text-xs font-bold hover:text-white disabled:opacity-40"
              >
                Tirar do relatório
              </button>
              <button
                type="button"
                disabled={selectedIds.length === 0}
                onClick={() => setReportEditor({ report: null, initialPhotoIds: [...selectedIds] })}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-white text-indigo-700 text-xs font-bold hover:bg-indigo-50 disabled:opacity-40"
                title="Cria um relatório fotográfico só com as fotos marcadas, com um RDO vinculado"
              >
                <FileText className="w-4 h-4" />
                Criar relatório
              </button>
            </>
          )}
          {canUseInOcc && (
            <button
              type="button"
              disabled={selectedIds.length === 0}
              onClick={() => setOccPhotos(selectedPhotos)}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-amber-500 text-slate-950 text-xs font-bold hover:bg-amber-400 disabled:opacity-40"
            >
              <AlertTriangle className="w-4 h-4" />
              Usar em ocorrência
            </button>
          )}
        </div>
      )}

      {/* Grouped Photo Sections */}
      {!loading && viewMode === 'MAP' ? (
        <div className="bg-white p-4 rounded-xl border border-slate-200 shadow-sm space-y-3">
          <div className="flex flex-wrap items-center gap-2 text-xs text-slate-600">
            <MapIcon className="w-4 h-4 text-amber-600" />
            <span className="mr-auto">
              <strong>{mappedPhotos.length}</strong> de <strong>{filteredPhotos.length}</strong> foto(s) do filtro com localização.
              {filteredPhotos.length - mappedPhotos.length > 0 && (
                <> As outras {filteredPhotos.length - mappedPhotos.length} não aparecem no mapa: abra a foto e use &ldquo;Marcar no mapa&rdquo;.</>
              )}
            </span>
          </div>
          {mappedPhotos.length === 0 ? (
            <div className="text-center py-14 rounded-xl border border-dashed border-slate-300">
              <MapPin className="w-10 h-10 text-slate-300 mx-auto mb-2" />
              <h3 className="text-sm font-semibold text-slate-800">Nenhuma foto com localização neste filtro</h3>
              <p className="text-xs text-slate-500 mt-1 max-w-md mx-auto">
                As fotos novas trazem o GPS do celular automaticamente. Nas antigas, abra a foto e marque o ponto no mapa.
              </p>
            </div>
          ) : (
            <PhotoMap
              points={mapPoints}
              onOpen={(id) => {
                const ph = photos.find((p) => p.id === id);
                if (ph) {
                  setLightboxDims(null);
                  setLightboxPhoto(ph);
                }
              }}
              className="h-[70vh] min-h-[360px]"
            />
          )}
        </div>
      ) : loading ? (
        <div className="text-center py-12 bg-white rounded-xl border border-slate-200 text-slate-500">
          Carregando galeria técnica da obra...
        </div>
      ) : filteredPhotos.length === 0 ? (
        <div className="text-center py-14 bg-white rounded-xl border border-slate-200 p-6">
          <Camera className="w-12 h-12 text-slate-300 mx-auto mb-3" />
          <h3 className="text-base font-semibold text-slate-800">Nenhum registro fotográfico encontrado</h3>
          <p className="text-sm text-slate-500 mt-1">
            Ajuste os filtros de Ano/Mês/Etapa ou clique em &ldquo;Novo Registro Fotográfico&rdquo;.
          </p>
        </div>
      ) : (
        <div className="space-y-6">
          {groupedPhotos.map((group) => {
            const isCollapsed = !!collapsedGroups[group.key];
            return (
              <div key={group.key} className="space-y-3">
                {groupBy !== 'NONE' && (
                  <button
                    type="button"
                    onClick={() => toggleGroupCollapse(group.key)}
                    className="w-full flex items-center justify-between bg-white hover:bg-slate-50 px-4 py-3 rounded-xl border border-slate-200 shadow-2xs transition text-left"
                  >
                    <div className="flex items-center gap-3">
                      <div className="p-2 rounded-lg bg-slate-900 text-amber-400">
                        <FolderOpen className="w-4 h-4" />
                      </div>
                      <div>
                        <h3 className="text-sm font-bold text-slate-900">{group.title}</h3>
                        {group.subtitle && (
                          <p className="text-xs text-slate-500">{group.subtitle}</p>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center gap-2.5">
                      <span className="px-2.5 py-1 rounded-full text-xs font-bold bg-amber-100 text-amber-800 border border-amber-200">
                        {group.items.length} foto(s)
                      </span>
                      {isCollapsed ? (
                        <ChevronRight className="w-4 h-4 text-slate-400" />
                      ) : (
                        <ChevronDown className="w-4 h-4 text-slate-400" />
                      )}
                    </div>
                  </button>
                )}

                {!isCollapsed && (
                  <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
                    {group.items.map((photo) => renderPhotoCard(photo))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* =====================================================================
          MODAL: CREATE (MULTI-PHOTO BATCH OF THE DAY) OR EDIT (SINGLE PHOTO)
         ===================================================================== */}
      {showModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-white rounded-2xl max-w-4xl w-full p-6 shadow-xl border border-slate-200 my-8 max-h-[92vh] flex flex-col">
            {/* Modal Header */}
            <div className="flex items-center justify-between pb-4 border-b border-slate-200 shrink-0">
              <div className="flex items-center gap-2.5">
                <div className="p-2 rounded-lg bg-amber-500/10 text-amber-600">
                  {editingPhoto ? <Edit3 className="w-5 h-5" /> : <Images className="w-5 h-5" />}
                </div>
                <div>
                  <h3 className="text-lg font-bold text-slate-900">
                    {editingPhoto
                      ? 'Editar Registro Fotográfico de Obra'
                      : 'Novo Registro Fotográfico (Envio Rápido de 1 ou Várias Fotos do Dia)'}
                  </h3>
                  {!editingPhoto && (
                    <p className="text-xs text-slate-500">
                      Defina a Obra e a Data do dia, selecione quantas fotos quiser de uma vez e personalize as opções de cada foto abaixo.
                    </p>
                  )}
                </div>
              </div>
              <button onClick={() => setShowModal(false)} className="text-slate-400 hover:text-slate-600">
                <X className="w-5 h-5" />
              </button>
            </div>

            {error && (
              <div className="mt-4 p-3 rounded-lg bg-rose-50 border border-rose-200 text-rose-700 text-xs font-medium shrink-0">
                {error}
              </div>
            )}

            <form onSubmit={handleSubmit} className="mt-4 space-y-5 overflow-y-auto pr-1 flex-1">
              {editingPhoto ? (
                /* -------------------------------------------------------------
                   MODO EDIÇÃO INDIVIDUAL DE REGISTRO EXISTENTE
                   ------------------------------------------------------------- */
                <>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">Obra Vinculada *</label>
                      <select
                        required
                        value={form.project_id}
                        onChange={(e) => setForm({ ...form, project_id: e.target.value })}
                        className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm bg-white"
                      >
                        <option value="">Selecione a obra...</option>
                        {projects.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.code} — {p.name}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">Etapa Construtiva *</label>
                      <select
                        value={form.stage}
                        onChange={(e) => setForm({ ...form, stage: e.target.value })}
                        className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm bg-white"
                      >
                        {form.stage && !STAGES.some((st) => st.value === form.stage) && (
                          <option value={form.stage}>{form.stage} (etapa removida)</option>
                        )}
                        {STAGES.map((s) => (
                          <option key={s.value} value={s.value}>
                            {s.label}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">Título do Registro Fotográfico *</label>
                    <input
                      type="text"
                      required
                      value={form.title}
                      onChange={(e) => setForm({ ...form, title: e.target.value })}
                      className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm"
                    />
                    <FieldHint>{FIELD_DESTINATIONS.title}</FieldHint>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">Localização / Setor / Bloco</label>
                      <input
                        type="text"
                        value={form.location_area}
                        onChange={(e) => setForm({ ...form, location_area: e.target.value })}
                        className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm"
                      />
                      <FieldHint>{FIELD_DESTINATIONS.location}</FieldHint>
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">Data do Registro *</label>
                      <input
                        type="date"
                        required
                        value={form.taken_at}
                        onChange={(e) => setForm({ ...form, taken_at: e.target.value })}
                        className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">Condição Climática</label>
                      <select
                        value={form.weather_condition}
                        onChange={(e) => setForm({ ...form, weather_condition: e.target.value })}
                        className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm bg-white"
                      >
                        <option value="AUTO">Automático · Pluviometria</option>
                        <option value="SOL">Ensolarado</option>
                        <option value="NUBLADO">Nublado</option>
                        <option value="CHUVA_FRACA">Chuva Fraca</option>
                        <option value="CHUVA_FORTE">Chuva Forte</option>
                      </select>
                      {form.weather_condition === 'AUTO' && (
                        <AutoWeatherPreview key={form.project_id + '/' + form.taken_at} projectId={form.project_id} date={form.taken_at} />
                      )}
                    </div>
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">Laudo / Observações Técnicas</label>
                    <textarea
                      rows={2}
                      value={form.description}
                      onChange={(e) => setForm({ ...form, description: e.target.value })}
                      className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm"
                    />
                    <FieldHint>{FIELD_DESTINATIONS.description}</FieldHint>
                  </div>

                  <PhotoUsageFields
                    inReport={form.in_report}
                    isService={form.is_service}
                    takenAt={form.taken_at}
                    occurrences={canSeeOcc ? form.occurrences : []}
                    origin={form.origin}
                    onChange={(patch) => setForm((prev) => ({ ...prev, ...patch }))}
                    onOpenOccurrence={onOpenOccurrence ? (id) => onOpenOccurrence(id, form.project_id) : undefined}
                  />

                  <div className="space-y-1">
                    <label className="block text-xs font-semibold text-slate-700">Localização no Mapa</label>
                    {renderLocationRow({
                      point: form,
                      onMark: () => setLocationPicker({ kind: 'edit' }),
                      onDevice: async () => {
                        setLocationMsg('');
                        try {
                          const loc = await getDeviceLocation();
                          setForm((prev) => ({ ...prev, latitude: loc.latitude, longitude: loc.longitude, gps_source: 'DEVICE' }));
                        } catch (err) {
                          setLocationMsg(err.message);
                        }
                      },
                      onClear: () => setForm((prev) => ({ ...prev, latitude: null, longitude: null, gps_source: '' }))
                    })}
                    {locationMsg && <p className="text-xs font-medium text-amber-800">{locationMsg}</p>}
                  </div>

                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <label className="block text-xs font-semibold text-slate-700">
                        Substituir Fotografia (Opcional)
                      </label>
                      <button
                        type="button"
                        onClick={generateEditStampedImage}
                        className="inline-flex items-center gap-1.5 text-xs font-semibold text-amber-700 hover:text-amber-800 bg-amber-50 hover:bg-amber-100 px-2.5 py-1 rounded-md border border-amber-200 transition"
                      >
                        <Sparkles className="w-3.5 h-3.5" />
                        Atualizar Carimbo Técnico
                      </button>
                    </div>

                    <div className="border-2 border-dashed border-slate-300 rounded-xl p-4 text-center hover:border-amber-500 transition">
                      <input
                        id="photo-edit-upload-input"
                        type="file"
                        accept="image/*"
                        onChange={handleEditFileChange}
                        className="hidden"
                      />
                      <label
                        htmlFor="photo-edit-upload-input"
                        className="cursor-pointer flex flex-col items-center justify-center gap-1"
                      >
                        <Upload className="w-6 h-6 text-slate-400" />
                        <span className="text-xs font-semibold text-slate-700">
                          Clique caso queira enviar uma nova foto para substituir a atual
                        </span>
                      </label>
                      {showCameraButton && (
                        <>
                          <input
                            id="photo-edit-camera-input"
                            type="file"
                            accept="image/*"
                            capture="environment"
                            onChange={(e) => handleEditFileChange(e, { fromCamera: true })}
                            className="hidden"
                          />
                          <label
                            htmlFor="photo-edit-camera-input"
                            className="mt-3 cursor-pointer inline-flex items-center justify-center gap-2 px-4 py-2 rounded-lg bg-slate-900 text-amber-400 text-sm font-semibold"
                          >
                            <Camera className="w-4 h-4" />
                            Tirar foto com a câmera
                          </label>
                        </>
                      )}
                    </div>

                    {optimizing > 0 && (
                      <p className="text-xs font-semibold text-amber-700">Otimizando imagem...</p>
                    )}
                    {selectedFileInfo && (
                      <p className="text-xs text-slate-500">
                        Nova foto: <strong>{formatBytes(selectedFileInfo.size)}</strong>
                        {selectedFileInfo.width && ` • ${selectedFileInfo.width} × ${selectedFileInfo.height} px`}
                        {selectedFileInfo.compressed && ` (original ${formatBytes(selectedFileInfo.originalSize)})`}
                      </p>
                    )}
                    {!selectedFileInfo && !generatedBase64 && editingPhoto.file_size > 0 && (
                      <p className="text-xs text-slate-500">
                        Foto atual: <strong>{formatBytes(editingPhoto.file_size)}</strong>
                      </p>
                    )}

                    {previewUrl && (
                      <button
                        type="button"
                        onClick={() =>
                          setZoomView({ images: [{ src: previewUrl, title: editingPhoto.title }], index: 0 })
                        }
                        title="Clique para ampliar a foto"
                        className="group mt-3 relative w-full rounded-xl overflow-hidden border border-slate-200 h-44 bg-slate-900 cursor-zoom-in"
                      >
                        <img src={previewUrl} alt="Preview" className="w-full h-full object-contain" />
                        <span className="absolute top-2 right-2 inline-flex items-center gap-1 px-2 py-1 rounded-md bg-slate-900/80 text-white text-[11px] font-bold group-hover:bg-amber-500 group-hover:text-slate-950 transition">
                          <ZoomIn className="w-3.5 h-3.5" /> Ampliar
                        </span>
                      </button>
                    )}
                  </div>
                </>
              ) : (
                /* -------------------------------------------------------------
                   MODO CRIAÇÃO EM LOTE (VÁRIAS FOTOS DO MESMO DIA)
                   ------------------------------------------------------------- */
                <>
                  {/* 1. Dados Comuns do Dia */}
                  <div className="bg-slate-50 p-4 rounded-xl border border-slate-200 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-xs font-bold uppercase tracking-wider text-slate-700">
                        1. Dados Comuns do Lote (Mesma Obra e Mesmo Dia)
                      </span>
                      {batchItems.length > 1 && (
                        <button
                          type="button"
                          onClick={applyDefaultsToAllBatchItems}
                          className="inline-flex items-center gap-1.5 text-xs font-semibold text-amber-700 hover:text-amber-800 bg-amber-100/80 hover:bg-amber-100 px-2.5 py-1 rounded-md border border-amber-300 transition"
                        >
                          <CopyCheck className="w-3.5 h-3.5" />
                          Aplicar Etapa e Setor Padrão a Todas as {batchItems.length} Fotos
                        </button>
                      )}
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
                      <div className="lg:col-span-2">
                        <label className="block text-xs font-semibold text-slate-700 mb-1">Obra Vinculada *</label>
                        <select
                          required
                          value={form.project_id}
                          onChange={(e) => setForm({ ...form, project_id: e.target.value })}
                          className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm bg-white"
                        >
                          <option value="">Selecione a obra...</option>
                          {projects.map((p) => (
                            <option key={p.id} value={p.id}>
                              {p.code} — {p.name}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div>
                        <label className="block text-xs font-semibold text-slate-700 mb-1">Data das Fotos *</label>
                        <input
                          type="date"
                          required
                          value={form.taken_at}
                          onChange={(e) => setForm({ ...form, taken_at: e.target.value })}
                          className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm bg-white"
                        />
                      </div>

                      <div>
                        <label className="block text-xs font-semibold text-slate-700 mb-1">Clima do Dia</label>
                        <select
                          value={form.weather_condition}
                          onChange={(e) => setForm({ ...form, weather_condition: e.target.value })}
                          className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm bg-white"
                        >
                          <option value="AUTO">Automático · Pluviometria</option>
                          <option value="SOL">Ensolarado</option>
                          <option value="NUBLADO">Nublado</option>
                          <option value="CHUVA_FRACA">Chuva Fraca</option>
                          <option value="CHUVA_FORTE">Chuva Forte</option>
                        </select>
                        {form.weather_condition === 'AUTO' && (
                          <AutoWeatherPreview key={form.project_id + '/' + form.taken_at} projectId={form.project_id} date={form.taken_at} />
                        )}
                      </div>

                      <div>
                        <label className="block text-xs font-semibold text-slate-700 mb-1">Etapa Padrão</label>
                        <select
                          value={form.default_stage}
                          onChange={(e) => setForm({ ...form, default_stage: e.target.value })}
                          className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm bg-white"
                        >
                          {STAGES.map((s) => (
                            <option key={s.value} value={s.value}>
                              {s.label}
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>

                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">
                        Localização / Setor / Bloco Padrão (pré-preenche novas fotos adicionadas)
                      </label>
                      <input
                        type="text"
                        placeholder="Ex: Torre A - 10º Pavimento (você poderá alterar individualmente em cada foto abaixo)"
                        value={form.default_location_area}
                        onChange={(e) => setForm({ ...form, default_location_area: e.target.value })}
                        className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm bg-white"
                      />
                    </div>
                  </div>

                  {/* 2. Dropzone de Seleção Múltipla */}
                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <label className="block text-xs font-bold uppercase tracking-wider text-slate-700">
                        2. Selecionar Fotografias ({batchItems.length} adicionada{batchItems.length === 1 ? '' : 's'})
                      </label>
                      <button
                        type="button"
                        onClick={addDemoStampedPhotoToBatch}
                        className="inline-flex items-center gap-1.5 text-xs font-semibold text-amber-700 hover:text-amber-800 bg-amber-50 hover:bg-amber-100 px-2.5 py-1 rounded-md border border-amber-200 transition"
                      >
                        <Sparkles className="w-3.5 h-3.5" />
                        + Adicionar Foto com Carimbo Técnico
                      </button>
                    </div>

                    <div className="border-2 border-dashed border-amber-400 bg-amber-50/30 rounded-xl p-5 text-center hover:bg-amber-50/60 transition">
                      <input
                        id="photo-batch-upload-input"
                        type="file"
                        accept="image/*"
                        multiple
                        onChange={handleBatchFilesChange}
                        className="hidden"
                      />
                      <label
                        htmlFor="photo-batch-upload-input"
                        className="cursor-pointer flex flex-col items-center justify-center gap-1.5"
                      >
                        <Upload className="w-7 h-7 text-amber-600" />
                        <span className="text-sm font-bold text-slate-800">
                          Clique aqui para selecionar UMA ou VÁRIAS fotos de uma só vez
                        </span>
                        <span className="text-xs text-slate-500">
                          Você pode selecionar múltiplos arquivos (Ctrl/Shift ou galeria do celular) e editar os dados de cada foto abaixo.
                        </span>
                      </label>
                      {showCameraButton && (
                        <>
                          <input
                            id="photo-batch-camera-input"
                            type="file"
                            accept="image/*"
                            capture="environment"
                            onChange={(e) => handleBatchFilesChange(e, { fromCamera: true })}
                            className="hidden"
                          />
                          <label
                            htmlFor="photo-batch-camera-input"
                            className="mt-3 cursor-pointer inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-slate-900 text-amber-400 text-sm font-bold"
                          >
                            <Camera className="w-4 h-4" />
                            Tirar foto com a câmera
                          </label>
                        </>
                      )}
                    </div>
                    <p className="text-[11px] text-slate-500">
                      As fotos são redimensionadas automaticamente (lado maior até {PHOTO_MAX_DIMENSION} px, JPEG) antes do envio,
                      mantendo qualidade de impressão no relatório fotográfico.
                    </p>
                    {optimizing > 0 && (
                      <p className="text-xs font-semibold text-amber-700">
                        Otimizando {optimizing} foto(s)...
                      </p>
                    )}
                  </div>

                  {/* 3. Lista de Fotos Selecionadas com Edição Individual */}
                  {batchItems.length > 0 && (
                    <div className="space-y-3">
                      <div className="flex items-center justify-between">
                        <h4 className="text-xs font-bold uppercase tracking-wider text-slate-600">
                          3. Personalizar Opções de Cada Foto ({batchItems.length})
                        </h4>
                        <button
                          type="button"
                          onClick={() => setBatchItems([])}
                          className="text-xs text-rose-600 hover:text-rose-700 font-semibold"
                        >
                          Limpar fila de fotos
                        </button>
                      </div>

                      {batchItems.some((b) => !hasGps(b)) && (
                        <div className="flex flex-wrap items-center gap-2 rounded-lg bg-amber-50 border border-amber-200 px-3 py-2 text-xs text-amber-900">
                          <MapPin className="w-4 h-4 text-amber-600 shrink-0" />
                          <span className="mr-auto">
                            <strong>{batchItems.filter((b) => !hasGps(b)).length} foto(s) sem localização.</strong>{' '}
                            O celular pode não gravar o GPS (ou o navegador remove ao escolher da galeria). Marque no mapa ou use a localização atual.
                          </span>
                          <button
                            type="button"
                            onClick={fillDeviceLocationForMissing}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-white border border-amber-300 font-semibold hover:bg-amber-100"
                          >
                            <Crosshair className="w-3.5 h-3.5 text-amber-600" />
                            Usar minha localização nelas
                          </button>
                        </div>
                      )}
                      {locationMsg && <p className="text-xs font-medium text-amber-800">{locationMsg}</p>}

                      <div className="space-y-3">
                        {batchItems.map((item, idx) => (
                          <div
                            key={item.id}
                            className="p-4 rounded-xl bg-white border border-slate-200 shadow-2xs flex flex-col md:flex-row gap-4 items-start"
                          >
                            {/* Thumbnail */}
                            <div
                              role="button"
                              tabIndex={0}
                              title="Clique para ampliar a foto"
                              aria-label={`Ampliar foto #${idx + 1}`}
                              onClick={() =>
                                setZoomView({
                                  images: batchItems.map((b, i) => ({
                                    src: b.previewUrl,
                                    title: `Foto #${i + 1} — ${b.title || 'Sem título'}`,
                                    caption: b.width ? `${b.width}×${b.height} px` : '',
                                  })),
                                  index: idx,
                                })
                              }
                              onKeyDown={(e) => {
                                if (e.key === 'Enter' || e.key === ' ') {
                                  e.preventDefault();
                                  e.currentTarget.click();
                                }
                              }}
                              className="group w-full md:w-44 h-36 rounded-lg overflow-hidden bg-slate-900 shrink-0 relative border border-slate-200 cursor-zoom-in focus:outline-none focus:ring-2 focus:ring-amber-500"
                            >
                              <img
                                src={item.previewUrl}
                                alt={item.title}
                                className="w-full h-full object-cover group-hover:scale-105 transition duration-300"
                              />
                              <span className="absolute top-2 right-2 p-1.5 rounded-md bg-slate-900/80 text-white opacity-80 group-hover:opacity-100 group-hover:bg-amber-500 group-hover:text-slate-950 transition">
                                <ZoomIn className="w-3.5 h-3.5" />
                              </span>
                              <span className="absolute top-2 left-2 px-2 py-0.5 rounded bg-slate-900/80 text-amber-400 font-mono text-[11px] font-bold">
                                Foto #{idx + 1}
                              </span>
                              {item.size > 0 && (
                                <span
                                  className="absolute bottom-2 left-2 right-2 px-2 py-0.5 rounded bg-slate-900/80 text-white text-[10px] font-medium text-center"
                                  title={item.compressed ? `Original: ${formatBytes(item.originalSize)}` : 'Arquivo enviado sem alteração'}
                                >
                                  {formatBytes(item.size)}
                                  {item.width ? ` • ${item.width}×${item.height}` : ''}
                                  {item.compressed && ` (era ${formatBytes(item.originalSize)})`}
                                </span>
                              )}
                            </div>

                            {/* Individual Fields */}
                            <div className="flex-1 w-full space-y-3">
                              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                                <div className="sm:col-span-2">
                                  <label className="block text-[11px] font-bold text-slate-600 mb-1">
                                    Título da Foto #{idx + 1} *
                                  </label>
                                  <input
                                    type="text"
                                    required
                                    placeholder="Ex: Armação da viga V-12 ou Concretagem P-04"
                                    value={item.title}
                                    onChange={(e) => updateBatchItem(item.id, 'title', e.target.value)}
                                    className="w-full px-3 py-1.5 rounded-lg border border-slate-300 text-sm"
                                  />
                                  <FieldHint>{FIELD_DESTINATIONS.title}</FieldHint>
                                </div>

                                <div>
                                  <label className="block text-[11px] font-bold text-slate-600 mb-1">
                                    Etapa Construtiva *
                                  </label>
                                  <select
                                    value={item.stage}
                                    onChange={(e) => updateBatchItem(item.id, 'stage', e.target.value)}
                                    className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 text-sm bg-white"
                                  >
                                    {STAGES.map((s) => (
                                      <option key={s.value} value={s.value}>
                                        {s.label}
                                      </option>
                                    ))}
                                  </select>
                                </div>
                              </div>

                              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                                <div>
                                  <label className="block text-[11px] font-bold text-slate-600 mb-1">
                                    Localização / Setor / Pavimento desta Foto
                                  </label>
                                  <input
                                    type="text"
                                    placeholder="Ex: Bloco A - 8º Pavimento"
                                    value={item.location_area}
                                    onChange={(e) => updateBatchItem(item.id, 'location_area', e.target.value)}
                                    className="w-full px-3 py-1.5 rounded-lg border border-slate-300 text-xs"
                                  />
                                  <FieldHint>{FIELD_DESTINATIONS.location}</FieldHint>
                                </div>

                                <div>
                                  <label className="block text-[11px] font-bold text-slate-600 mb-1">
                                    Laudo / Observação Individual
                                  </label>
                                  <input
                                    type="text"
                                    placeholder="Observações específicas desta imagem..."
                                    value={item.description}
                                    onChange={(e) => updateBatchItem(item.id, 'description', e.target.value)}
                                    className="w-full px-3 py-1.5 rounded-lg border border-slate-300 text-xs"
                                  />
                                  <FieldHint>{FIELD_DESTINATIONS.description}</FieldHint>
                                </div>
                              </div>

                              {renderLocationRow({
                                point: item,
                                onMark: () => setLocationPicker({ kind: 'batch', itemId: item.id }),
                                onDevice: async () => {
                                  setLocationMsg('');
                                  try {
                                    const loc = await getDeviceLocation();
                                    setBatchItemLocation(item.id, { ...loc, gps_source: 'DEVICE' });
                                  } catch (err) {
                                    setLocationMsg(err.message);
                                  }
                                },
                                onClear: () => setBatchItemLocation(item.id, null)
                              })}
                            </div>

                            {/* Remove Photo from Batch */}
                            <button
                              type="button"
                              onClick={() => removeBatchItem(item.id)}
                              className="p-2 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-lg transition self-end md:self-start"
                              title="Remover esta foto do lote"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </>
              )}

              {/* Modal Footer */}
              <div className="flex items-center justify-between pt-4 border-t border-slate-200 shrink-0">
                <div className="text-xs text-slate-500 font-medium">
                  {submitProgress ? (
                    <span className="text-amber-700 font-bold">{submitProgress}</span>
                  ) : !editingPhoto ? (
                    `${batchItems.length} foto(s) pronta(s) para registro na data ${formatDateBR(form.taken_at)}`
                  ) : null}
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setShowModal(false)}
                    className="px-4 py-2 rounded-lg border border-slate-300 text-slate-700 text-sm font-medium hover:bg-slate-50"
                  >
                    Cancelar
                  </button>
                  <button
                    type="submit"
                    disabled={submitting || optimizing > 0}
                    className="px-5 py-2 rounded-lg bg-amber-500 hover:bg-amber-600 text-slate-950 font-bold text-sm shadow-sm disabled:opacity-50"
                  >
                    {submitting
                      ? submitProgress || 'Salvando...'
                      : editingPhoto
                      ? 'Salvar Alterações'
                      : batchItems.length > 1
                      ? `Salvar ${batchItems.length} Registros Fotográficos`
                      : 'Salvar Registro Fotográfico'}
                  </button>
                </div>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Lightbox Modal */}
      {lightboxPhoto && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/85 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => setLightboxPhoto(null)}
        >
          <div
            className="bg-slate-900 rounded-2xl max-w-5xl w-full max-h-[94vh] overflow-y-auto border border-slate-700 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="relative bg-black flex items-center justify-center max-h-[65vh]">
              <img
                src={lightboxPhoto.image_url}
                alt={lightboxPhoto.title}
                title="Clique para ver em tela cheia com zoom"
                onClick={() =>
                  setZoomView({ images: [{ src: lightboxPhoto.image_url, title: lightboxPhoto.title }], index: 0 })
                }
                className="max-h-[65vh] w-auto object-contain cursor-zoom-in"
                onLoad={(e) =>
                  setLightboxDims({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })
                }
              />
              <div className="absolute top-4 right-4 flex flex-wrap justify-end items-center gap-2">
                {canUseInOcc && (
                  <button
                    onClick={() => {
                      const target = lightboxPhoto;
                      setLightboxPhoto(null);
                      setOccPhotos([target]);
                    }}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-amber-500 text-slate-950 hover:bg-amber-400 text-xs font-bold transition"
                  >
                    <AlertTriangle className="w-3.5 h-3.5" />
                    Usar em ocorrência
                  </button>
                )}
                {canEditPhoto && (
                  <button
                    onClick={() => {
                      const target = lightboxPhoto;
                      setLightboxPhoto(null);
                      openEditModal(target);
                    }}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-slate-900/85 text-white hover:bg-amber-500 hover:text-slate-950 text-xs font-bold transition"
                  >
                    <Edit3 className="w-3.5 h-3.5" />
                    Editar Registro
                  </button>
                )}
                <button
                  onClick={() =>
                    setZoomView({ images: [{ src: lightboxPhoto.image_url, title: lightboxPhoto.title }], index: 0 })
                  }
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-slate-900/85 text-white hover:bg-amber-500 hover:text-slate-950 text-xs font-bold transition"
                  title="Tela cheia com zoom"
                >
                  <ZoomIn className="w-3.5 h-3.5" />
                  Ampliar
                </button>
                <button
                  onClick={() => setLightboxPhoto(null)}
                  className="p-2 rounded-full bg-slate-900/85 text-white hover:bg-amber-500 hover:text-slate-950 transition"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>
            <div className="p-5 text-white grid grid-cols-1 md:grid-cols-5 gap-5">
            <div className="space-y-2 md:col-span-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-bold uppercase tracking-wider px-2.5 py-1 rounded bg-amber-500 text-slate-950">
                  {getStageBadge(lightboxPhoto.stage).label}
                </span>
                <span className="text-xs text-slate-300">
                  Data: {formatDateBR(lightboxPhoto.taken_at)} • Registrado por: {lightboxPhoto.author_name || 'Engenharia'}
                </span>
              </div>
              <h3 className="text-lg font-bold">{lightboxPhoto.title}</h3>
              <p className="text-sm text-amber-400 font-medium">
                {lightboxPhoto.project_code} — {lightboxPhoto.project_name}{' '}
                {lightboxPhoto.location_area ? `• ${lightboxPhoto.location_area}` : ''}
              </p>
              {lightboxPhoto.description && (
                <p className="text-sm text-slate-300 pt-1 leading-relaxed">{lightboxPhoto.description}</p>
              )}
              {(lightboxPhoto.file_size > 0 || lightboxDims) && (
                <p className="text-xs text-slate-400 pt-1 inline-flex items-center gap-1.5">
                  <HardDrive className="w-3.5 h-3.5 text-amber-400" />
                  Arquivo: {lightboxPhoto.file_size > 0 ? formatBytes(lightboxPhoto.file_size) : '—'}
                  {lightboxDims && ` • ${lightboxDims.w} × ${lightboxDims.h} px`}
                </p>
              )}
            </div>

            {/* Localização da foto no mapa */}
            <div className="md:col-span-2 space-y-2">
              {hasGps(lightboxPhoto) ? (
                <>
                  <PhotoMap
                    key={`lb-${lightboxPhoto.id}-${lightboxPhoto.latitude}-${lightboxPhoto.longitude}`}
                    points={[
                      {
                        id: lightboxPhoto.id,
                        latitude: Number(lightboxPhoto.latitude),
                        longitude: Number(lightboxPhoto.longitude),
                        title: lightboxPhoto.title
                      }
                    ]}
                    className="h-48 border-slate-700"
                  />
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <span className="text-slate-300 mr-auto">
                      <MapPin className="w-3.5 h-3.5 text-emerald-400 inline -mt-0.5 mr-1" />
                      <span className="font-mono">{formatCoords(lightboxPhoto.latitude, lightboxPhoto.longitude)}</span>
                      <span className="block text-[11px] text-slate-400">
                        {GPS_SOURCE_LABELS[lightboxPhoto.gps_source] || 'Localização'}
                      </span>
                    </span>
                    <button
                      type="button"
                      onClick={() => setLocationPicker({ kind: 'photo', photo: lightboxPhoto })}
                      className="px-2.5 py-1.5 rounded-lg bg-slate-800 border border-slate-700 text-slate-200 font-semibold hover:bg-slate-700"
                    >
                      Ajustar
                    </button>
                    <a
                      href={googleMapsUrl(lightboxPhoto.latitude, lightboxPhoto.longitude)}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-amber-500 text-slate-950 font-bold hover:bg-amber-400"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                      Abrir no Google Maps
                    </a>
                  </div>
                </>
              ) : (
                <div className="h-full min-h-[8rem] rounded-xl border border-dashed border-slate-700 flex flex-col items-center justify-center gap-2 p-4 text-center">
                  <MapPin className="w-6 h-6 text-slate-500" />
                  <p className="text-xs text-slate-400">Esta foto não tem localização.</p>
                  <button
                    type="button"
                    onClick={() => setLocationPicker({ kind: 'photo', photo: lightboxPhoto })}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-500 text-slate-950 text-xs font-bold hover:bg-amber-400"
                  >
                    <MapIcon className="w-3.5 h-3.5" />
                    Marcar no mapa
                  </button>
                </div>
              )}
            </div>
            </div>
          </div>
        </div>
      )}

      {locationPicker && (() => {
        let value = null;
        let title = '';
        if (locationPicker.kind === 'batch') {
          const item = batchItems.find((b) => b.id === locationPicker.itemId);
          value = hasGps(item) ? { latitude: Number(item.latitude), longitude: Number(item.longitude) } : null;
          title = item?.title || '';
        } else if (locationPicker.kind === 'edit') {
          value = hasGps(form) ? { latitude: Number(form.latitude), longitude: Number(form.longitude) } : null;
          title = form.title;
        } else {
          const ph = locationPicker.photo;
          value = hasGps(ph) ? { latitude: Number(ph.latitude), longitude: Number(ph.longitude) } : null;
          title = ph.title;
        }
        const pickCenter =
          locationPicker.kind === 'batch'
            ? (() => {
                const other = batchItems.find((b) => hasGps(b));
                return other ? [Number(other.latitude), Number(other.longitude)] : mapCenter;
              })()
            : mapCenter;
        return (
          <LocationPickerModal
            title={title}
            value={value}
            center={pickCenter}
            saving={savingLocation}
            onClose={() => setLocationPicker(null)}
            onSave={(loc) => {
              if (locationPicker.kind === 'batch') {
                setBatchItemLocation(locationPicker.itemId, loc);
                setLocationPicker(null);
              } else if (locationPicker.kind === 'edit') {
                setForm((prev) => ({
                  ...prev,
                  latitude: loc ? loc.latitude : null,
                  longitude: loc ? loc.longitude : null,
                  gps_source: loc ? loc.gps_source : ''
                }));
                setLocationPicker(null);
              } else {
                savePhotoLocation(locationPicker.photo, loc);
              }
            }}
          />
        );
      })()}

      {zoomView && (
        <ImageZoomViewer images={zoomView.images} index={zoomView.index} onClose={() => setZoomView(null)} />
      )}

      {occPhotos && occPhotos.length > 0 && (
        <PhotoToOccurrenceModal
          photos={occPhotos}
          currentUser={currentUser}
          canCreate={canCreateOcc}
          canAttach={canEditOcc}
          onClose={() => setOccPhotos(null)}
          onDone={handleOccurrenceDone}
        />
      )}

      {pickerMonth !== null && (
        <ReportPhotoPicker
          photos={photos}
          initialMonth={pickerMonth}
          onClose={() => setPickerMonth(null)}
          onSaved={handlePickerSaved}
        />
      )}

      {showReportsPanel && (
        <PhotoReportsPanel
          projectId={selectedProjectId}
          canEdit={canEditPhoto}
          canExport={canExportPhoto}
          reloadKey={reportsReloadKey}
          onClose={() => setShowReportsPanel(false)}
          onNew={() => {
            setShowReportsPanel(false);
            setReportEditor({ report: null, initialPhotoIds: [] });
          }}
          onEdit={(report) => {
            setShowReportsPanel(false);
            setReportEditor({ report, initialPhotoIds: [] });
          }}
          onOpen={(report) => {
            setShowReportsPanel(false);
            openSavedReport(report);
          }}
        />
      )}

      {reportEditor && (
        <PhotoReportEditor
          photos={photos}
          projects={projects}
          report={reportEditor.report}
          initialPhotoIds={reportEditor.initialPhotoIds}
          defaultProjectId={selectedProjectId}
          onClose={() => setReportEditor(null)}
          onSaved={handleReportSaved}
        />
      )}

      {openedReport && (
        <PhotoReportModal
          key={`report-${openedReport.report.id}`}
          isOpen
          onClose={() => setOpenedReport(null)}
          photos={openedReport.photos}
          projects={projects}
          selectedProjectId={String(openedReport.report.project_id)}
          yearFilter={String(openedReport.report.report_date).slice(0, 4)}
          monthFilter={String(openedReport.report.report_date).slice(5, 7)}
          customReport={openedReport.report}
        />
      )}

      {/* Report Configuration & Export Modal (PDF / Excel) */}
      <PhotoReportModal
        isOpen={showReportModal}
        onClose={() => setShowReportModal(false)}
        photos={reportPhotos}
        totalInPeriod={periodPhotos.length}
        onChoosePhotos={canEditPhoto ? openReportPicker : null}
        projects={projects}
        selectedProjectId={selectedProjectId}
        dateLabel={dateLabel}
        yearFilter={yearFilter}
        monthFilter={monthFilter}
      />
    </div>
  );
}
