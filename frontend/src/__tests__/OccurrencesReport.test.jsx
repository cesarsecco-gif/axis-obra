import React from 'react';
import { it, expect, vi, afterEach } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import OccurrencesView from '../components/OccurrencesView';

vi.mock('../api', async (importOriginal) => ({
  ...(await importOriginal()),
  apiRequest: async url => url === '/api/report-settings'
    ? { contractor_representative: 'Representante teste', supervisor_engineer: 'Supervisor teste', fiscal_engineer: 'Fiscal teste' }
    : []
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
