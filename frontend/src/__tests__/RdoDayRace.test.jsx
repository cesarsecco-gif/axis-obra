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

import RdoView from '../components/RdoView';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  apiRequest.mockReset();
});

describe('RdoView: respostas antigas não substituem a obra/data atual', () => {
  it('a resposta atrasada do dia anterior é descartada', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 11, 1, 22, 30));
    const pending = {};
    apiRequest.mockImplementation((path) => {
      const m = /\/api\/rdo\/by-date\?projectId=(\d+)&date=([\d-]+)/.exec(path);
      if (m) {
        return new Promise((resolve) => {
          pending[m[2]] = (name) =>
            resolve({
              exists: true,
              precipitation_mm: m[2].endsWith('02') ? 7.4 : null,
              pluviometry: { station_name: 'Base PR', morning_mm: 7.4, afternoon_mm: 0, night_mm: 0 },
              status: 'draft',
              project_id: Number(m[1]),
              rdo_date: m[2],
              services_developed: '[]',
              settings: {},
              work_force_count: 1,
              work_force_detail: { by_role: [{ label: name, count: 1 }] }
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
    await waitFor(() => expect(pending['2026-12-01']).toBeTruthy());
    fireEvent.click(screen.getByTitle('Dia Seguinte'));
    await waitFor(() => expect(pending['2026-12-02']).toBeTruthy());

    // Chega primeiro a resposta do dia atual e depois a do dia anterior (atrasada).
    await act(async () => pending['2026-12-02']('Pedreiro do dia 2'));
    await waitFor(() => expect(screen.getByText('1 Pedreiro do dia 2')).toBeTruthy());
    await act(async () => pending['2026-12-01']('Pedreiro do dia 1'));
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.getByText(/Base PR/)).toBeTruthy();
    expect(screen.queryByText('1 Pedreiro do dia 1')).toBeNull();
    expect(screen.getByText('1 Pedreiro do dia 2')).toBeTruthy();
  });
});
