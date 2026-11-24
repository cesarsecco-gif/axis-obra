import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor, act } from '@testing-library/react';

const apiRequest = vi.fn();
vi.mock('../api', () => ({
  apiRequest: (...args) => apiRequest(...args),
  can: () => true,
  formatDateBR: (iso) => (iso ? iso.split('-').reverse().join('/') : ''),
  formatCurrency: (v) => String(v)
}));

import RdoResourcesPanel from '../components/RdoResourcesPanel';
import RdoView from '../components/RdoView';

afterEach(() => {
  cleanup();
  apiRequest.mockReset();
});

const resourcesWith = (date, name) => ({
  date,
  frozen: false,
  employees: name ? [{ id: 1, name, role: 'Pedreiro', company: 'Axis' }] : [],
  equipments: [],
  movements: [],
  totals: { employees: name ? 1 : 0, employees_by_role: name ? [{ label: 'Pedreiro', count: 1 }] : [], equipments: 0, equipments_by_category: [] },
  history_incomplete_count: 0
});

describe('RdoResourcesPanel', () => {
  it('mostra a relação com totais por função', () => {
    render(<RdoResourcesPanel resources={resourcesWith('2026-11-02', 'Maria Teste')} />);
    expect(screen.getByText('Maria Teste')).toBeTruthy();
    expect(screen.getByText('1 Pedreiro')).toBeTruthy();
    expect(screen.getByText(/RASCUNHO/)).toBeTruthy();
  });

  it('avisa quando não há recursos na data', () => {
    render(<RdoResourcesPanel resources={resourcesWith('2026-11-02', null)} />);
    expect(screen.getByText(/Nenhum funcionário ou equipamento alocado nesta obra em 02\/11\/2026/)).toBeTruthy();
  });
});

describe('RdoView: respostas antigas não substituem a obra/data atual', () => {
  it('a resposta atrasada do dia anterior é descartada', async () => {
    const pending = {};
    apiRequest.mockImplementation((path) => {
      const m = /\/api\/rdo\/by-date\?projectId=(\d+)&date=([\d-]+)/.exec(path);
      if (m) {
        return new Promise((resolve) => {
          pending[m[2]] = (name) =>
            resolve({
              exists: false,
              project_id: Number(m[1]),
              rdo_date: m[2],
              services_developed: '[]',
              settings: {},
              resources: resourcesWith(m[2], name)
            });
        });
      }
      if (path.startsWith('/api/rdo/photo-dates')) return Promise.resolve({ dates: [] });
      if (path.startsWith('/api/rdo?')) return Promise.resolve([]);
      return Promise.resolve({});
    });

    render(
      <RdoView
        projects={[{ id: 1, code: 'PR-317', name: 'Obra' }]}
        selectedProjectId="1"
        currentUser={{ id: 1, name: 'Admin', role: 'ADMIN', permissions: 'ALL' }}
      />
    );
    await waitFor(() => expect(pending['2026-11-01']).toBeTruthy());
    fireEvent.click(screen.getByTitle('Dia Seguinte'));
    await waitFor(() => expect(pending['2026-11-02']).toBeTruthy());

    // Chega primeiro a resposta do dia atual e depois a do dia anterior (atrasada).
    await act(async () => pending['2026-11-02']('Funcionário do dia 2'));
    await waitFor(() => expect(screen.getByText('Funcionário do dia 2')).toBeTruthy());
    await act(async () => pending['2026-11-01']('Funcionário do dia 1'));
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByText('Funcionário do dia 1')).toBeNull();
    expect(screen.getByText('Funcionário do dia 2')).toBeTruthy();
  });
});
