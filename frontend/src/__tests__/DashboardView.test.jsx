import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import DashboardView from '../components/DashboardView';

afterEach(cleanup);

const admin = { id: 1, name: 'Admin', role: 'ADMIN', permissions: 'ALL' };

const baseData = (overrides = {}) => ({
  projectsCount: 1,
  employeesCount: 3,
  activeEmployeesCount: 2,
  equipmentsCount: 1,
  operationalEquipmentsCount: 1,
  photosCount: 4,
  openOccurrencesCount: 0,
  criticalOccurrencesCount: 0,
  totalRainfallMm: 0,
  totalHoursLostRain: 0,
  rdoStats: { total: 92, finalCount: 1, draftCount: 91, currentMonth: '2026-11', currentMonthFinalCount: 0, currentMonthDraftCount: 20 },
  alerts: { expiringAso: [], dueMaintenances: [], overdueOccurrences: [], myPendingOccurrencesCount: 0 },
  recentPhotos: [],
  recentOccurrences: [],
  recentPluviometry: [],
  projectsSummary: [{ id: 1, code: 'PR-317', name: 'Obra teste', progress: 10, assignedUsers: [] }],
  ...overrides
});

const renderDash = (dashboardState, props = {}) =>
  render(
    <DashboardView
      dashboardState={dashboardState}
      currentUser={admin}
      selectedProjectId="1"
      onRetry={props.onRetry || vi.fn()}
      onNavigate={vi.fn()}
      onSelectProject={vi.fn()}
      onOpenOccurrence={vi.fn()}
    />
  );

describe('DashboardView', () => {
  it('enquanto carrega mostra skeleton e nenhum zero definitivo', () => {
    const { container } = renderDash({ status: 'loading', data: null, error: '' });
    expect(screen.getAllByTestId('kpi-skeleton').length).toBeGreaterThan(0);
    expect(screen.queryByTestId('kpi-rdo')).toBeNull();
    expect(container.textContent).not.toMatch(/\b0\b/);
  });

  it('falha de carregamento mostra erro com Tentar novamente (não é "sem registros")', () => {
    const onRetry = vi.fn();
    renderDash({ status: 'error', data: null, error: 'Erro HTTP 500' }, { onRetry });
    expect(screen.getByRole('alert').textContent).toMatch(/Não foi possível carregar/);
    expect(screen.queryByText(/Nenhuma folha/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Tentar novamente/ }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('resposta sem registros informa que não há folhas no escopo', () => {
    renderDash({ status: 'ready', data: baseData({ rdoStats: { total: 0, finalCount: 0, draftCount: 0, currentMonth: '2026-11', currentMonthFinalCount: 0, currentMonthDraftCount: 0 } }), error: '' });
    expect(screen.getByTestId('kpi-rdo').textContent).toBe('Nenhuma folha');
    expect(screen.getByText(/Nenhum RDO cadastrado em obra PR-317/)).toBeTruthy();
  });

  it('valor zero (com folhas) é diferente de sem registros', () => {
    renderDash({ status: 'ready', data: baseData({ rdoStats: { total: 3, finalCount: 0, draftCount: 3, currentMonth: '2026-11', currentMonthFinalCount: 0, currentMonthDraftCount: 0 } }), error: '' });
    expect(screen.getByTestId('kpi-rdo').textContent).toBe('0 finalizadas de 3 folhas');
  });

  it('mostra o escopo dos contadores de RDO e o mês do alerta', () => {
    renderDash({ status: 'ready', data: baseData(), error: '' });
    expect(screen.getByTestId('kpi-rdo').textContent).toBe('1 finalizada de 92 folhas');
    expect(screen.getByText(/91 em rascunho • todas as datas, obra PR-317/)).toBeTruthy();
    expect(screen.getByText(/20 RDO\(s\) em rascunho neste mês \(nov\/2026\)/)).toBeTruthy();
  });

  it('durante atualização mantém os dados e indica que está atualizando', () => {
    renderDash({ status: 'loading', data: baseData(), error: '' });
    expect(screen.getByTestId('kpi-rdo').textContent).toBe('1 finalizada de 92 folhas');
    expect(screen.getByText('Atualizando indicadores...')).toBeTruthy();
  });

  it('falha na atualização mantém os dados anteriores com aviso', () => {
    renderDash({ status: 'error', data: baseData(), error: 'Erro HTTP 503' });
    expect(screen.getByTestId('kpi-rdo').textContent).toBe('1 finalizada de 92 folhas');
    expect(screen.getByRole('alert').textContent).toMatch(/última carga/);
  });
});

it('mostra os turnos e a precipitação no formato brasileiro', () => {
  renderDash({ status: 'ready', data: baseData({
    recentPluviometry: [{ id: 1, record_date: '2026-09-22', morning_weather: 'SOL', afternoon_weather: 'CHUVA_FRACA', rainfall_mm: 2.4 }]
  }), error: '' });
  expect(screen.getByText('CHUVA FRACA')).toBeTruthy();
  expect(screen.getByText('2,4 mm')).toBeTruthy();
});
