import React from 'react';
import {
  Building2,
  Camera,
  ClipboardList,
  AlertTriangle,
  HardHat,
  Wrench,
  CloudRain,
  ArrowRight,
  Users,
  Calendar,
  MapPin,
  ShieldCheck,
  BellRing,
  Clock,
  CheckCircle2
} from 'lucide-react';
import { can, formatDateBR } from '../api';
import { finalOfTotalLabel, draftLabel, monthLabel } from '../lib/rdoCounts';
import { isFirstLoad, isRefreshing } from '../lib/loadState';
import { SkeletonBlock, LoadError, RefreshingBadge, EmptyState } from './LoadStates';

const KPI_SKELETON_COUNT = 6;

function DashboardSkeleton() {
  return (
    <div className="space-y-6" role="status" aria-live="polite" aria-busy="true">
      <span className="sr-only">Carregando indicadores do painel...</span>
      <div className="rounded-2xl p-6 bg-slate-800 space-y-3">
        <SkeletonBlock className="h-4 w-48 bg-slate-600" />
        <SkeletonBlock className="h-6 w-72 bg-slate-600" />
        <SkeletonBlock className="h-3 w-96 max-w-full bg-slate-600" />
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
        {Array.from({ length: KPI_SKELETON_COUNT }).map((_, i) => (
          <div key={i} data-testid="kpi-skeleton" className="bg-white p-5 rounded-xl border border-slate-200 space-y-2">
            <SkeletonBlock className="h-3 w-40" />
            <SkeletonBlock className="h-7 w-24" />
            <SkeletonBlock className="h-3 w-32" />
          </div>
        ))}
      </div>
      <p className="text-xs text-slate-500 text-center">Carregando indicadores do painel...</p>
    </div>
  );
}

const label = value => String(value || '—').replaceAll('_', ' ').replace('CRITICA', 'CRÍTICA').replace('PAVIMENTACAO', 'PAVIMENTAÇÃO');
const rain = value => Number(value || 0).toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const photoTitle = photo => /^\d{16,}$/.test(photo.title) ? `Foto de ${formatDateBR(photo.taken_at)} · ${photo.project_code || 'Obra'}` : photo.title;

export default function DashboardView({
  dashboardState,
  currentUser,
  selectedProjectId = 'ALL',
  onRetry,
  onNavigate,
  onSelectProject,
  onOpenOccurrence
}) {
  const state = dashboardState || { status: 'loading', data: null, error: '' };
  const dashboard = state.data;

  // Primeira carga: skeleton, nunca zero.
  if (!dashboard && isFirstLoad(state)) return <DashboardSkeleton />;

  // Falha sem dados anteriores: explica e oferece nova tentativa (não é "sem registros").
  if (!dashboard) {
    return (
      <LoadError
        title="Não foi possível carregar os indicadores do painel."
        message={state.error}
        onRetry={onRetry}
      />
    );
  }

  const refreshing = isRefreshing(state);
  const refreshFailed = state.status === 'error';

  const rdoStats = dashboard.rdoStats || {
    total: 0,
    finalCount: 0,
    draftCount: 0,
    currentMonth: '',
    currentMonthFinalCount: 0,
    currentMonthDraftCount: 0
  };
  const projectsSummary = dashboard.projectsSummary || [];
  const singleProject = selectedProjectId !== 'ALL' && projectsSummary.length === 1 ? projectsSummary[0] : null;
  const scopeLabel = singleProject
    ? `obra ${singleProject.code}`
    : projectsSummary.length === 1
    ? `sua obra ${projectsSummary[0].code}`
    : `todas as suas ${projectsSummary.length} obras`;
  const currentMonthText = monthLabel(rdoStats.currentMonth);
  const alerts = dashboard.alerts || {
    expiringAso: [],
    dueMaintenances: [],
    overdueOccurrences: [],
    myPendingOccurrencesCount: 0
  };

  const kpis = [
    {
      title: '1. Registros Fotográficos',
      value: dashboard.photosCount,
      subtitle: dashboard.photosCount === 0 ? `Nenhuma foto registrada em ${scopeLabel}` : 'Fotos técnicas de evolução',
      icon: Camera,
      color: 'bg-amber-500/10 text-amber-600',
      nav: 'PHOTOS'
    },
    {
      title: '2. Diário de Obras (RDO)',
      // Escopo: todas as folhas (todas as datas) das obras do painel. Mesma regra do módulo RDO:
      // status 'final' = finalizada; qualquer outro = rascunho.
      value: rdoStats.total === 0 ? 'Nenhuma folha' : finalOfTotalLabel(rdoStats),
      valueClass: 'text-lg',
      subtitle:
        rdoStats.total === 0
          ? `Nenhum RDO cadastrado em ${scopeLabel}`
          : rdoStats.draftCount > 0
          ? `${draftLabel(rdoStats)} • todas as datas, ${scopeLabel}`
          : `Todas finalizadas • todas as datas, ${scopeLabel}`,
      icon: ClipboardList,
      color: 'bg-emerald-500/10 text-emerald-600',
      nav: 'RDO',
      testId: 'kpi-rdo'
    },
    {
      title: '3. Ocorrências Abertas',
      value: dashboard.openOccurrencesCount,
      subtitle: `${dashboard.criticalOccurrencesCount} de severidade alta/crítica`,
      icon: AlertTriangle,
      color: 'bg-rose-500/10 text-rose-600',
      nav: 'OCCURRENCES'
    },
    {
      title: '4. Efetivo de Funcionários',
      value: `${dashboard.activeEmployeesCount} / ${dashboard.employeesCount}`,
      subtitle: 'Colaboradores ativos em campo',
      icon: HardHat,
      color: 'bg-indigo-500/10 text-indigo-600',
      nav: 'EMPLOYEES'
    },
    {
      title: '5. Parque de Equipamentos',
      value: `${dashboard.operationalEquipmentsCount} / ${dashboard.equipmentsCount}`,
      subtitle: 'Máquinas em operação',
      icon: Wrench,
      color: 'bg-cyan-500/10 text-cyan-600',
      nav: 'EQUIPMENTS'
    },
    {
      title: '6. Obras do Usuário',
      value: dashboard.projectsCount,
      subtitle: currentUser?.role === 'ADMIN' ? 'Acesso Total (Admin)' : 'Obras Vinculadas ao Perfil',
      icon: Building2,
      color: 'bg-blue-500/10 text-blue-600',
      nav: 'PROJECTS'
    },
    {
      title: '7. Chuva acumulada (soma das obras)',
      value: `${rain(dashboard.totalRainfallMm)} mm`,
      subtitle: `${dashboard.totalHoursLostRain}h paralisadas por chuva`,
      icon: CloudRain,
      color: 'bg-sky-500/10 text-sky-600',
      nav: 'PLUVIOMETRY'
    }
  ].filter((kpi) => can(currentUser, kpi.nav));

  const visibleOverdueOcc = can(currentUser, 'OCCURRENCES') ? alerts.overdueOccurrences || [] : [];
  const visibleExpiringAso = can(currentUser, 'EMPLOYEES') ? alerts.expiringAso || [] : [];
  const visibleDueMaint = can(currentUser, 'EQUIPMENTS') ? alerts.dueMaintenances || [] : [];
  const draftRdosThisMonth = can(currentUser, 'RDO') ? rdoStats.currentMonthDraftCount || 0 : 0;
  const myPendingOcc = can(currentUser, 'OCCURRENCES') ? alerts.myPendingOccurrencesCount || 0 : 0;

  const totalAlertItems =
    visibleOverdueOcc.length +
    visibleExpiringAso.length +
    visibleDueMaint.length +
    (draftRdosThisMonth > 0 ? 1 : 0) +
    (myPendingOcc > 0 ? 1 : 0);

  return (
    <div className="space-y-6">
      {/* Welcome & Role Access Context Banner */}
      <div className="bg-gradient-to-r from-slate-900 via-slate-800 to-slate-900 rounded-2xl p-6 text-white shadow-md border border-slate-700 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="space-y-1.5">
          <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-amber-500/20 border border-amber-400/30 text-amber-300 text-xs font-bold">
            <ShieldCheck className="w-3.5 h-3.5" />
            Perfil Ativo: {currentUser?.role_info?.name || currentUser?.role} • {currentUser?.crea_cft || 'Credencial Verificada'}
          </div>
          <h2 className="text-2xl font-bold tracking-tight">
            Painel de Controle — {currentUser?.name}
          </h2>
          <p className="text-xs sm:text-sm text-slate-300 max-w-3xl">
            {currentUser?.role === 'ADMIN'
              ? 'Você possui privilégios de Administrador Geral e visualiza os indicadores consolidados de todas as obras cadastradas.'
              : `Seu usuário possui acesso vinculado a ${dashboard.projectsCount} obra(s). Todos os módulos abaixo exibem exclusivamente os registros das suas obras.`}
          </p>
        </div>

        <div className="flex flex-wrap gap-2 shrink-0">
          {can(currentUser, 'PHOTOS', 'create') && (
            <button
              onClick={() => onNavigate('PHOTOS')}
              className="px-3.5 py-2 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-xs transition"
            >
              + Nova Foto de Obra
            </button>
          )}
          {can(currentUser, 'OCCURRENCES', 'create') && (
            <button
              onClick={() => onNavigate('OCCURRENCES')}
              className="px-3.5 py-2 rounded-lg bg-white/10 hover:bg-white/20 text-white font-semibold text-xs border border-white/15 transition"
            >
              + Registrar Ocorrência
            </button>
          )}
          {can(currentUser, 'PLUVIOMETRY', 'create') && (
            <button
              onClick={() => onNavigate('PLUVIOMETRY')}
              className="px-3.5 py-2 rounded-lg bg-white/10 hover:bg-white/20 text-white font-semibold text-xs border border-white/15 transition"
            >
              + Lançar Pluviometria
            </button>
          )}
        </div>
      </div>

      {(refreshing || refreshFailed) && (
        <div className="space-y-2">
          {refreshing && (
            <div className="flex justify-end">
              <RefreshingBadge label="Atualizando indicadores..." />
            </div>
          )}
          {refreshFailed && (
            <LoadError
              compact
              title="Não foi possível atualizar o painel. Os números abaixo são da última carga."
              message={state.error}
              onRetry={onRetry}
            />
          )}
        </div>
      )}

      {projectsSummary.length === 0 && (
        <EmptyState>Nenhuma obra vinculada ao seu usuário. Os indicadores aparecem quando houver obra vinculada.</EmptyState>
      )}

      {/* Modules KPI Grid */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
        {kpis.map((kpi) => {
          const Icon = kpi.icon;
          return (
            <button
              type="button"
              key={kpi.title}
              onClick={() => onNavigate(kpi.nav)}
              className="text-left w-full bg-white p-5 rounded-xl border border-slate-200 shadow-sm hover:shadow-md hover:border-amber-400 transition cursor-pointer group flex items-start justify-between focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 focus-visible:ring-offset-2"
            >
              <div>
                <p className="text-xs font-bold uppercase tracking-wider text-slate-500 group-hover:text-amber-600 transition">
                  {kpi.title}
                </p>
                <p data-testid={kpi.testId} className={`${kpi.valueClass || 'text-2xl'} font-extrabold text-slate-900 mt-1`}>{kpi.value}</p>
                <p className="text-xs text-slate-500 mt-1 flex items-center gap-1">
                  {kpi.subtitle}
                  <ArrowRight className="w-3 h-3 opacity-0 group-hover:opacity-100 translate-x-0 group-hover:translate-x-1 transition text-amber-600" />
                </p>
              </div>
              <div className={`p-3 rounded-xl ${kpi.color}`}>
                <Icon className="w-6 h-6" aria-hidden="true" />
              </div>
            </button>
          );
        })}
      </div>

      {/* Central de Alertas Operacionais */}
      {totalAlertItems === 0 ? (
        <div className="bg-emerald-50/70 border border-emerald-200 rounded-xl px-5 py-3.5 flex items-center gap-3 text-emerald-900 text-xs font-semibold">
          <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0" />
          <span>Tudo em dia — nenhum ASO vencendo, manutenção atrasada, RDO em rascunho no mês ou ocorrência vencida.</span>
        </div>
      ) : (
        <div className="bg-white rounded-xl border border-amber-200 shadow-sm p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-base font-bold text-slate-900 flex items-center gap-2">
              <BellRing className="w-5 h-5 text-amber-600" />
              Central de Alertas Operacionais
            </h3>
            <div className="flex flex-wrap gap-2 text-xs">
              {myPendingOcc > 0 && (
                <button
                  type="button"
                  onClick={() => onNavigate('OCCURRENCES')}
                  className="px-2.5 py-1 rounded-full bg-indigo-50 text-indigo-800 border border-indigo-200 font-bold hover:bg-indigo-100 transition"
                >
                  {myPendingOcc} ocorrência(s) sob sua responsabilidade
                </button>
              )}
              {draftRdosThisMonth > 0 && (
                <button
                  type="button"
                  onClick={() => onNavigate('RDO')}
                  className="px-2.5 py-1 rounded-full bg-amber-50 text-amber-800 border border-amber-200 font-bold hover:bg-amber-100 transition"
                >
                  {draftRdosThisMonth} RDO(s) em rascunho neste mês ({currentMonthText})
                </button>
              )}
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            {/* Ocorrências Atrasadas */}
            {visibleOverdueOcc.length > 0 && (
              <div className="rounded-xl border border-rose-200 bg-rose-50/40 p-3.5 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-extrabold uppercase tracking-wider text-rose-800 flex items-center gap-1.5">
                    <AlertTriangle className="w-3.5 h-3.5" />
                    Ocorrências Vencidas ({visibleOverdueOcc.length})
                  </span>
                  <button
                    type="button"
                    onClick={() => onNavigate('OCCURRENCES')}
                    className="text-[11px] font-bold text-rose-700 hover:underline"
                  >
                    Abrir →
                  </button>
                </div>
                <div className="space-y-1.5">
                  {visibleOverdueOcc.slice(0, 4).map((oc) => (
                    <button
                      key={oc.id}
                      type="button"
                      onClick={() =>
                        onOpenOccurrence ? onOpenOccurrence(oc.id, oc.project_id) : onNavigate('OCCURRENCES')
                      }
                      className="w-full text-left bg-white hover:bg-rose-50 px-2.5 py-2 rounded-lg border border-rose-100 transition"
                    >
                      <div className="text-xs font-bold text-slate-900 line-clamp-1">
                        #{oc.id} {oc.title}
                      </div>
                      <div className="text-[11px] text-rose-700 flex items-center justify-between mt-0.5">
                        <span>{oc.project_code}</span>
                        <span className="font-semibold">Prazo: {formatDateBR(oc.due_date)}</span>
                      </div>
                    </button>
                  ))}
                </div>
              </div>
            )}

            {/* ASO Vencido / Vencendo em 30 dias */}
            {visibleExpiringAso.length > 0 && (
              <div className="rounded-xl border border-amber-200 bg-amber-50/40 p-3.5 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-extrabold uppercase tracking-wider text-amber-900 flex items-center gap-1.5">
                    <HardHat className="w-3.5 h-3.5" />
                    ASO Vencido / 30 dias ({visibleExpiringAso.length})
                  </span>
                  <button
                    type="button"
                    onClick={() => onNavigate('EMPLOYEES')}
                    className="text-[11px] font-bold text-amber-800 hover:underline"
                  >
                    Ver equipe →
                  </button>
                </div>
                <div className="space-y-1.5">
                  {visibleExpiringAso.slice(0, 4).map((emp) => (
                    <div
                      key={emp.id}
                      onClick={() => onNavigate('EMPLOYEES')}
                      className="bg-white hover:bg-amber-50 px-2.5 py-2 rounded-lg border border-amber-100 cursor-pointer transition"
                    >
                      <div className="text-xs font-bold text-slate-900 line-clamp-1">{emp.name}</div>
                      <div className="text-[11px] flex items-center justify-between mt-0.5">
                        <span className="text-slate-500">{emp.project_code || emp.role}</span>
                        <span className={emp.expired ? 'font-bold text-rose-700' : 'font-semibold text-amber-800'}>
                          {emp.expired ? 'Vencido: ' : 'Vence: '}
                          {formatDateBR(emp.aso_expiry)}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Manutenções Preventivas */}
            {visibleDueMaint.length > 0 && (
              <div className="rounded-xl border border-cyan-200 bg-cyan-50/40 p-3.5 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-extrabold uppercase tracking-wider text-cyan-900 flex items-center gap-1.5">
                    <Clock className="w-3.5 h-3.5" />
                    Manutenção Preventiva ({visibleDueMaint.length})
                  </span>
                  <button
                    type="button"
                    onClick={() => onNavigate('EQUIPMENTS')}
                    className="text-[11px] font-bold text-cyan-800 hover:underline"
                  >
                    Ver parque →
                  </button>
                </div>
                <div className="space-y-1.5">
                  {visibleDueMaint.slice(0, 4).map((eq) => (
                    <div
                      key={eq.id}
                      onClick={() => onNavigate('EQUIPMENTS')}
                      className="bg-white hover:bg-cyan-50 px-2.5 py-2 rounded-lg border border-cyan-100 cursor-pointer transition"
                    >
                      <div className="text-xs font-bold text-slate-900 line-clamp-1">
                        {eq.code} — {eq.name}
                      </div>
                      <div className="text-[11px] flex items-center justify-between mt-0.5">
                        <span className="text-slate-500">{eq.project_code || 'Pátio'}</span>
                        <span className={eq.overdue ? 'font-bold text-rose-700' : 'font-semibold text-cyan-800'}>
                          {eq.overdue ? 'Atrasada: ' : 'Prevista: '}
                          {formatDateBR(eq.next_maintenance)}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Accessible Obras Overview */}
      <div className="bg-white rounded-xl border border-slate-200 shadow-sm p-5 space-y-4">
        <div className="flex items-center justify-between">
          <div>
            <h3 className="text-base font-bold text-slate-900">Obras sob Gerenciamento do Usuário</h3>
            <p className="text-xs text-slate-500">
              Clique em uma obra para filtrar todo o sistema ou gerencie os vínculos de usuários
            </p>
          </div>
          {can(currentUser, 'PROJECTS') && (
            <button
              onClick={() => onNavigate('PROJECTS')}
              className="text-xs font-bold text-amber-600 hover:text-amber-700 inline-flex items-center gap-1"
            >
              Gerenciar Obras
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          {(dashboard.projectsSummary || []).map((proj) => (
            <div
              key={proj.id}
              className="rounded-xl border border-slate-200 p-4 hover:border-amber-400 transition flex flex-col justify-between bg-slate-50/50"
            >
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="px-2 py-0.5 rounded bg-slate-900 text-amber-400 font-mono text-xs font-bold">
                    {proj.code}
                  </span>
                  <span className="text-xs font-bold text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded border border-emerald-200">
                    {proj.progress}% concluído
                  </span>
                </div>
                <h4 className="font-bold text-slate-900 text-base">{proj.name}</h4>
                <p className="text-xs text-slate-500 flex items-center gap-1">
                  <MapPin className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                  {proj.city}/{proj.state} • {proj.client}
                </p>

                <div className="w-full h-2 bg-slate-200 rounded-full overflow-hidden">
                  <div
                    className="h-full bg-amber-500 rounded-full"
                    style={{ width: `${proj.progress || 0}%` }}
                  />
                </div>

                <div className="grid grid-cols-2 gap-2 pt-2 text-xs">
                  <div className="bg-white p-2 rounded border border-slate-200">
                    <span className="text-slate-400 block text-[11px]">Efetivo Ativo</span>
                    <strong className="text-slate-800">{proj.activeEmployees} colaboradores</strong>
                  </div>
                  <div className="bg-white p-2 rounded border border-slate-200">
                    <span className="text-slate-400 block text-[11px]">Equipamentos</span>
                    <strong className="text-slate-800">{proj.equipmentsCount} alocados</strong>
                  </div>
                  <div className="bg-white p-2 rounded border border-slate-200">
                    <span className="text-slate-400 block text-[11px]">Ocorrências Abertas</span>
                    <strong className={proj.openOccurrences > 0 ? 'text-rose-600' : 'text-emerald-600'}>
                      {proj.openOccurrences} pendências
                    </strong>
                  </div>
                  <div className="bg-white p-2 rounded border border-slate-200">
                    <span className="text-slate-400 block text-[11px]">Chuva Acumulada</span>
                    <strong className="text-sky-700">{rain(proj.totalRainfallMm)} mm</strong>
                  </div>
                </div>
              </div>

              <div className="pt-3 mt-3 border-t border-slate-200 flex items-center justify-between">
                <div className="flex items-center gap-1 text-[11px] text-slate-500">
                  <Users className="w-3.5 h-3.5 text-slate-400" />
                  {(proj.assignedUsers || []).length} usuários vinculados
                </div>
                <button
                  onClick={() => onSelectProject(String(proj.id))}
                  className="text-xs font-bold text-amber-600 hover:text-amber-800"
                >
                  Focar nesta Obra →
                </button>
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Bottom Split: Recent Photos + Recent Occurrences & Pluviometry */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Recent Photos */}
        {can(currentUser, 'PHOTOS') && (
          <div className="bg-white rounded-xl border border-slate-200 shadow-sm p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-slate-900 flex items-center gap-2">
                <Camera className="w-4 h-4 text-amber-600" />
                Últimos Registros Fotográficos
              </h3>
              <button
                onClick={() => onNavigate('PHOTOS')}
                className="text-xs font-bold text-amber-600 hover:text-amber-700"
              >
                Ver Galeria Completa →
              </button>
            </div>

            {(dashboard.recentPhotos || []).length === 0 && (
              <EmptyState>Nenhuma foto registrada em {scopeLabel}.</EmptyState>
            )}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {(dashboard.recentPhotos || []).map((photo) => (
                <div
                  key={photo.id}
                  onClick={() => onNavigate('PHOTOS')}
                  className="group rounded-xl border border-slate-200 overflow-hidden cursor-pointer hover:border-amber-400 transition"
                >
                  <div className="h-32 bg-slate-900 relative overflow-hidden">
                    <img
                      src={photo.image_url}
                      alt={photoTitle(photo)}
                      className="w-full h-full object-cover group-hover:scale-105 transition"
                    />
                    <span className="absolute top-2 left-2 px-2 py-0.5 rounded text-[10px] font-bold bg-amber-500 text-slate-950">
                      {label(photo.stage)}
                    </span>
                  </div>
                  <div className="p-2.5">
                    <div className="text-xs font-bold text-slate-900 line-clamp-1">{photoTitle(photo)}</div>
                    <div className="text-[11px] text-slate-500 flex items-center justify-between mt-1">
                      <span>{photo.project_code}</span>
                      <span>{formatDateBR(photo.taken_at)}</span>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Recent Occurrences & Pluviometry */}
        <div className="space-y-6">
          {can(currentUser, 'OCCURRENCES') && (
            <div className="bg-white rounded-xl border border-slate-200 shadow-sm p-5 space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-base font-bold text-slate-900 flex items-center gap-2">
                  <AlertTriangle className="w-4 h-4 text-rose-600" />
                  Últimas Ocorrências de Campo
                </h3>
                <button
                  onClick={() => onNavigate('OCCURRENCES')}
                  className="text-xs font-bold text-amber-600 hover:text-amber-700"
                >
                  Ver Todas →
                </button>
              </div>

              {(dashboard.recentOccurrences || []).length === 0 && (
                <EmptyState>Nenhuma ocorrência registrada em {scopeLabel}.</EmptyState>
              )}
              <div className="divide-y divide-slate-100">
                {(dashboard.recentOccurrences || []).slice(0, 3).map((occ) => (
                  <div
                    key={occ.id}
                    onClick={() =>
                      onOpenOccurrence ? onOpenOccurrence(occ.id, occ.project_id) : onNavigate('OCCURRENCES')
                    }
                    className="py-2.5 flex items-start justify-between gap-3 cursor-pointer hover:bg-slate-50 -mx-2 px-2 rounded-lg transition"
                  >
                    <div>
                      <div className="flex items-center gap-2">
                        <span
                          className={`px-2 py-0.5 rounded text-[10px] font-bold ${
                            occ.severity === 'ALTA' || occ.severity === 'CRITICA'
                              ? 'bg-rose-100 text-rose-800'
                              : 'bg-amber-100 text-amber-800'
                          }`}
                        >
                          {label(occ.severity)}
                        </span>
                        <span className="text-xs font-bold text-slate-900 line-clamp-1">{occ.title}</span>
                      </div>
                      <p className="text-xs text-slate-500 mt-0.5">
                        {occ.project_code} • {formatDateBR(occ.occurrence_date)} • Resp: {occ.responsible}
                      </p>
                    </div>
                    <span
                      className={`shrink-0 px-2 py-0.5 rounded text-[10px] font-bold ${
                        occ.status === 'RESOLVIDA'
                          ? 'bg-emerald-100 text-emerald-800'
                          : 'bg-amber-50 text-amber-800 border border-amber-200'
                      }`}
                    >
                      {label(occ.status)}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {can(currentUser, 'PLUVIOMETRY') && (
            <div className="bg-white rounded-xl border border-slate-200 shadow-sm p-5 space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-base font-bold text-slate-900 flex items-center gap-2">
                  <CloudRain className="w-4 h-4 text-sky-600" />
                  Boletim Pluviométrico Recente
                </h3>
                <button
                  onClick={() => onNavigate('PLUVIOMETRY')}
                  className="text-xs font-bold text-amber-600 hover:text-amber-700"
                >
                  Ver Histórico →
                </button>
              </div>

              {(dashboard.recentPluviometry || []).length === 0 && (
                <EmptyState>Nenhum lançamento de pluviometria em {scopeLabel}.</EmptyState>
              )}
              <div className="divide-y divide-slate-100">
                {(dashboard.recentPluviometry || []).slice(0, 3).map((pl) => (
                  <div key={pl.id} className="py-2 flex items-center justify-between gap-3 text-xs">
                    <div className="min-w-0 sm:flex sm:items-center sm:gap-3">
                      <div className="flex items-center gap-2 whitespace-nowrap">
                        <Calendar className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                        <span className="font-bold text-slate-800">{formatDateBR(pl.record_date)}</span>
                        <span className="text-slate-500 truncate">({pl.project_code})</span>
                      </div>
                      <span className="block text-slate-600 mt-0.5 sm:mt-0 pl-5 sm:pl-0 break-words">
                        M: <strong>{label(pl.morning_weather)}</strong> / T: <strong>{label(pl.afternoon_weather)}</strong>
                      </span>
                    </div>
                    <div className="shrink-0">
                      <span className="px-2 py-0.5 rounded bg-sky-50 text-sky-700 font-bold border border-sky-200 whitespace-nowrap">
                        {rain(pl.rainfall_mm)} mm
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
