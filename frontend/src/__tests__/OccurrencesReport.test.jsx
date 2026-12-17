import React from 'react';
import { it, expect, vi, afterEach } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import OccurrencesView from '../components/OccurrencesView';

vi.mock('../api', async (importOriginal) => ({
  ...(await importOriginal()),
  apiRequest: async url => url === '/api/report-settings'
    ? { contractor_representative: 'Representante teste', supervisor_engineer: 'Supervisor teste', fiscal_engineer: 'Fiscal teste' }
    : url.startsWith('/api/occurrences?') ? [
      {id:1, title:'Placa', occurrence_date:'2025-01-01', status:'ABERTA', type:'Obra', severity:'ALTA'},
      {id:2, title:'Asfalto', occurrence_date:'2025-01-02', status:'RESOLVIDA', resolved_at:'2025-01-03', type:'Obra', severity:'ALTA'}
    ] : []
}));

afterEach(cleanup);

it('omite as três assinaturas na prévia usada para imprimir o relatório interno', async () => {
  const { container } = render(
    <OccurrencesView projects={[]} selectedProjectId="ALL" currentUser={{ id: 1, role: 'ADMIN' }} />
  );
  fireEvent.click(await screen.findByText('Relatórios por Status'));
  const report = container.querySelector('#occurrences-printable-report');
  expect(report.textContent).toContain('RELATÓRIO DE OCORRÊNCIAS POR STATUS');
  expect(report.textContent).not.toMatch(/Responsável Técnico \/ Contratada|Supervisora de Obras|Fiscal do Contrato/);
});

it('recalcula o resumo da seleção e bloqueia a saída de períodos inválidos', async () => {
  const { container } = render(
    <OccurrencesView projects={[]} selectedProjectId="ALL" currentUser={{ id: 1, role: 'ADMIN' }} />
  );
  fireEvent.click(await screen.findByText('Relatórios por Status'));
  const report = container.querySelector('#occurrences-printable-report');
  expect(report.textContent).toContain('1 (50%)');
  fireEvent.click(screen.getByLabelText(/#1 · .*Placa/));
  expect(report.textContent).toContain('1 (100%)');
  expect(report.textContent).not.toContain('Placa');
  fireEvent.click(screen.getByLabelText(/Somente estatísticas/));
  expect(report.textContent).not.toContain('Asfalto');
  expect(report.textContent).toContain('1 (100%)');
  fireEvent.change(screen.getByLabelText('Data inicial do relatório'), {target:{value:'2025-01-10'}});
  fireEvent.change(screen.getByLabelText('Data final do relatório'), {target:{value:'2025-01-01'}});
  expect(screen.getByRole('alert')).toBeTruthy();
  expect(screen.getByText(/Exportar Excel/).disabled).toBe(true);
  fireEvent.click(screen.getByText('Limpar filtros e seleção'));
  expect(report.textContent).toContain('1 (50%)');
});

it('exporta para Excel a mesma seleção, sem fichas no modo estatístico', async () => {
  const download = vi.fn(() => 'blob:teste');
  vi.stubGlobal('URL', class extends URL { static createObjectURL = download; static revokeObjectURL = vi.fn(); });
  vi.stubGlobal('Blob', (await import('node:buffer')).Blob);
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  try {
    render(<OccurrencesView projects={[]} selectedProjectId="ALL" currentUser={{ id: 1, role: 'ADMIN' }} />);
    fireEvent.click(await screen.findByText('Relatórios por Status'));
    fireEvent.click(screen.getByLabelText(/#1 · .*Placa/));
    const exportButton = screen.getByText(/Exportar Excel/);
    fireEvent.click(exportButton);
    const detail = await download.mock.calls[0][0].text();
    expect(detail).toContain('Asfalto');
    expect(detail).not.toContain('Placa');
    fireEvent.click(screen.getByLabelText(/Somente estatísticas/));
    fireEvent.click(exportButton);
    const summary = await download.mock.calls[1][0].text();
    expect(summary).toContain('Atendimento: 100%');
    expect(summary).not.toMatch(/Placa|Asfalto|Fotos Anexadas/);
  } finally {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});
