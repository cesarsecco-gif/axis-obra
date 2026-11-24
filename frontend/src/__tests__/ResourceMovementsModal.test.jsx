import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';

const apiRequest = vi.fn();
vi.mock('../api', () => ({ apiRequest: (...args) => apiRequest(...args) }));

import ResourceMovementsModal from '../components/ResourceMovementsModal';

afterEach(() => {
  cleanup();
  apiRequest.mockReset();
});

const history = (extra = {}) => ({
  movements: [
    { id: 1, movement_type: 'ENTRADA', type_label: 'Mobilização (entrada na obra)', effective_date: '2026-03-01', to_project_id: 1, to_project_name: 'PR-317 - Obra', from_project_name: '', created_by_name: 'Cesar', created_at: '2026-03-01T10:00:00Z', source: 'MANUAL', cancelled_at: '' }
  ],
  intervals: [{ project_id: 1, project_name: 'PR-317 - Obra', from: '2026-03-01', last_day: '', unknown_start: false }],
  history_incomplete: false,
  types: [
    { key: 'TRANSFERENCIA', label: 'Transferência entre obras', kind: 'ALLOC', from: true, to: true },
    { key: 'MANUTENCAO', label: 'Entrada em manutenção / indisponível', kind: 'STATUS' }
  ],
  ...extra
});

describe('ResourceMovementsModal', () => {
  it('mostra o histórico e registra transferência com data efetiva e obra de destino', async () => {
    apiRequest.mockResolvedValueOnce(history());
    apiRequest.mockResolvedValueOnce({ ...history(), warnings: ['Obra PR-317: o mês 03/2026 está fechado'] });
    render(
      <ResourceMovementsModal
        isOpen
        onClose={() => {}}
        resourceType="EQUIPMENT"
        resource={{ id: 7, code: 'ROL-01', name: 'Rolo' }}
        projects={[{ id: 1, code: 'PR-317', name: 'Obra' }, { id: 2, code: 'PR-999', name: 'Outra' }]}
        canEdit
      />
    );
    await waitFor(() => expect(screen.getByText('Mobilização (entrada na obra)')).toBeTruthy());
    expect(screen.getByText(/até hoje/)).toBeTruthy();

    fireEvent.change(screen.getByLabelText('Tipo'), { target: { value: 'TRANSFERENCIA' } });
    fireEvent.change(screen.getByLabelText('Data efetiva'), { target: { value: '2026-03-16' } });
    expect(screen.getByText(/o último dia lá será 15\/03\/2026/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText(/Obra de destino/), { target: { value: '2' } });
    fireEvent.click(screen.getByText('Registrar movimentação'));

    await waitFor(() => expect(apiRequest).toHaveBeenCalledTimes(2));
    const [path, opts] = apiRequest.mock.calls[1];
    expect(path).toBe('/api/equipments/7/movements');
    expect(JSON.parse(opts.body)).toMatchObject({ movement_type: 'TRANSFERENCIA', effective_date: '2026-03-16', to_project_id: 2 });
    await waitFor(() => expect(screen.getByText(/está fechado/)).toBeTruthy());
  });

  it('avisa quando o histórico está incompleto', async () => {
    apiRequest.mockResolvedValueOnce(history({ history_incomplete: true, intervals: [], movements: [] }));
    render(<ResourceMovementsModal isOpen onClose={() => {}} resourceType="EMPLOYEE" resource={{ id: 3, name: 'Ana' }} canEdit={false} />);
    await waitFor(() => expect(screen.getByText(/Histórico incompleto/)).toBeTruthy());
    expect(screen.queryByText('Registrar movimentação')).toBeNull();
  });
});
