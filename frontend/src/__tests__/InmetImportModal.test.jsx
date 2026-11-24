import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';

const apiRequest = vi.fn();
vi.mock('../api', () => ({
  apiRequest: (...args) => apiRequest(...args),
  formatDateBR: (iso) => (iso ? iso.split('-').reverse().join('/') : '')
}));

import InmetImportModal from '../components/InmetImportModal';

const stations = [
  { id: 1, name: 'INMET - A835 Maringá (PR)', code: 'A835', kind: 'INMET', links_total: 2, links: [] },
  { id: 2, name: 'Pluviômetro da obra CO 141', code: null, kind: 'OBRA', links_total: 1, links: [] }
];
const preview = {
  station: stations[0],
  counts: { new: 1, diff: 1, same: 0, no_data: 1 },
  days: [
    { record_date: '2026-10-01', status: 'new', file_mm: 4.6, base_mm: null },
    { record_date: '2026-10-02', status: 'no_data', file_mm: null, base_mm: null },
    { record_date: '2026-10-03', status: 'diff', file_mm: 3, base_mm: 2 }
  ],
  projects: [{ id: 1, code: 'CO 141/2025' }, { id: 2, code: 'CO 155/2025' }],
  locked_months: []
};

const CSV = 'CODIGO (WMO):;A835\nData;Hora UTC;PRECIPITACAO TOTAL (mm)\n2026/10/01;1300 UTC;4,6\n2026/10/02;1300 UTC;-9999\n2026/10/03;1300 UTC;3\n';

beforeEach(() => {
  apiRequest.mockReset();
  apiRequest.mockImplementation((path) => {
    if (path === '/api/rain-stations') return Promise.resolve(stations);
    if (path === '/api/rain-stations/project/1') return Promise.resolve([{ id: 9, station_id: 2, valid_from: '0000-01-01' }]);
    if (path.endsWith('/import/preview')) return Promise.resolve(preview);
    if (path.endsWith('/import')) return Promise.resolve({ created: 1, updated: 0 });
    return Promise.reject(new Error('rota inesperada ' + path));
  });
});
afterEach(cleanup);

const pickFile = () => {
  const file = new File([CSV], 'INMET_A835.CSV', { type: 'text/csv' });
  fireEvent.change(screen.getByLabelText(/Arraste o arquivo/i), { target: { files: [file] } });
};

describe('InmetImportModal', () => {
  it('abre com a base da obra, troca para a estação do arquivo e confere antes de gravar', async () => {
    const onImported = vi.fn();
    render(<InmetImportModal selectedProjectId={1} canManageStations onClose={() => {}} onImported={onImported} />);
    await waitFor(() => expect(screen.getByLabelText(/Base pluviométrica de destino/i).value).toBe('2'));

    pickFile();
    await screen.findByText(/A base foi trocada para INMET - A835/i);
    expect(screen.getByLabelText(/Base pluviométrica de destino/i).value).toBe('1');
    await screen.findByText('1 novo');
    expect(screen.getByText(/CO 141\/2025, CO 155\/2025/)).toBeTruthy();
    expect(screen.getByText('sem dado')).toBeTruthy();

    // Padrão: manter o que já está gravado
    const gravar = screen.getByRole('button', { name: /Gravar 1 dia novo/ });
    fireEvent.click(screen.getByLabelText(/Atualizar a chuva pelo INMET/i));
    expect(screen.getByRole('button', { name: /Gravar 2 dias \(1 novo, 1 atualizado\)/ })).toBeTruthy();
    fireEvent.click(screen.getByLabelText(/Manter o que já está gravado/i));
    fireEvent.click(gravar);

    await waitFor(() => expect(onImported).toHaveBeenCalled());
    const call = apiRequest.mock.calls.find(([p]) => p === '/api/rain-stations/1/import');
    const body = JSON.parse(call[1].body);
    expect(body.mode).toBe('KEEP');
    expect(body.records.find((r) => r.record_date === '2026-10-02').no_data).toBe(true);
  });
});
