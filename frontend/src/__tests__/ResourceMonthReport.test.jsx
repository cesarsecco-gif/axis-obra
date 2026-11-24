import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';

const apiRequest = vi.fn();
vi.mock('../api', () => ({ apiRequest: (...args) => apiRequest(...args) }));

import ResourceMonthReport from '../components/ResourceMonthReport';

afterEach(() => {
  cleanup();
  apiRequest.mockReset();
});

const projects = [
  { id: 1, code: 'PR-317', name: 'Rodovia' },
  { id: 2, code: 'PR-445', name: 'Outra' }
];

describe('relatório mensal nos módulos Funcionários e Equipamentos', () => {
  it.each([
    ['EMPLOYEE', '/api/employees/report', 'FUNCIONÁRIOS'],
    ['EQUIPMENT', '/api/equipments/report', 'EQUIPAMENTOS E MÁQUINAS']
  ])('%s busca o relatório do próprio módulo para a obra e o mês escolhidos', async (kind, endpoint, title) => {
    apiRequest.mockResolvedValue({
      report: { month: '2026-10', rows: [{ code: 'X', name: 'Ana', anterior: true, atual: false, mobilizado: false, desmobilizado: true, incomplete: false, notes: [] }] },
      settings: {},
      project: projects[1]
    });
    render(<ResourceMonthReport kind={kind} projects={projects} selectedProjectId="2" />);
    fireEvent.click(screen.getByText('Relatório mensal'));
    expect(screen.getByRole('dialog', { name: `Relatório ${title}` })).toBeTruthy();
    expect(screen.getByLabelText('Obra').value).toBe('2');
    fireEvent.change(screen.getByLabelText('Mês'), { target: { value: '2026-10' } });
    fireEvent.click(screen.getByText('Gerar relatório'));
    await waitFor(() => expect(screen.getByText(/OUTUBRO\/2026 · 1/)).toBeTruthy());
    expect(apiRequest).toHaveBeenCalledWith(`${endpoint}?projectId=2&month=2026-10`);
    expect(apiRequest.mock.calls.some(([p]) => p.includes('/api/rdo'))).toBe(false);
    expect(screen.getByText(/Desmobilizados: 1/)).toBeTruthy();
    expect(screen.getByText('Imprimir / PDF')).toBeTruthy();
  });
});
