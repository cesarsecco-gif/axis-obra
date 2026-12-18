import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';

const apiRequest = vi.fn();
vi.mock('../api', () => ({ apiRequest: (...args) => apiRequest(...args) }));

import ResourceReportBannerSettings from '../components/ResourceReportBannerSettings';

afterEach(() => {
  cleanup();
  apiRequest.mockReset();
});

const settings = { banner_mode: 'TEXT', banner_text: 'AXIS OBRA LTDA\nRELATÓRIO FOTOGRÁFICO', banner_bold: 1 };

describe('Configurações › banner dos relatórios de Equipamentos e Funcionários', () => {
  it('começa no padrão; banner próprio é salvo no relatório escolhido', async () => {
    const onSaved = vi.fn();
    apiRequest.mockResolvedValue({ resource_report_banners: { EMPLOYEE: { use_default: false } } });
    render(<ResourceReportBannerSettings settings={settings} onSaved={onSaved} />);

    expect(screen.getByLabelText(/Usar o banner padrão/).checked).toBe(true);
    expect(screen.getByTestId('banner-preview').innerHTML).toContain('RELATÓRIO FOTOGRÁFICO');

    fireEvent.click(screen.getByRole('tab', { name: /Funcionários/ }));
    fireEvent.click(screen.getByLabelText(/Banner próprio/));
    // Sugestão inicial: 1ª linha do padrão + nome do relatório.
    expect(screen.getByLabelText('Texto do banner').value).toBe('AXIS OBRA LTDA\nRELATÓRIO MENSAL DE FUNCIONÁRIOS');
    fireEvent.change(screen.getByLabelText('Texto do banner'), { target: { value: 'EFETIVO <OBRA>' } });
    fireEvent.click(screen.getByTitle('Alinhar à direita'));
    const preview = screen.getByTestId('banner-preview').innerHTML;
    expect(preview).toContain('EFETIVO &lt;OBRA&gt;');
    expect(preview).toMatch(/text-align: ?right/);

    fireEvent.click(screen.getByText(/Salvar banner de Funcionários/));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    const [path, opts] = apiRequest.mock.calls[0];
    expect(path).toBe('/api/report-settings/resource-banner/EMPLOYEE');
    const body = JSON.parse(opts.body);
    expect(body).toMatchObject({ use_default: false, mode: 'TEXT', text: 'EFETIVO <OBRA>', text_align: 'RIGHT' });
    expect(body.image_base64).toBeUndefined();
  });

  it('sem permissão de alterar, não mostra o botão salvar', () => {
    render(<ResourceReportBannerSettings settings={settings} canEdit={false} />);
    expect(screen.queryByText(/Salvar banner/)).toBeNull();
  });
});

it('configura o banner do PDF pluviométrico separadamente', async () => {
  apiRequest.mockResolvedValue({ resource_report_banners: {} });
  render(<ResourceReportBannerSettings settings={settings} />);
  fireEvent.click(screen.getByRole('tab', { name: 'Pluviometria' }));
  fireEvent.click(screen.getByLabelText(/Banner próprio/));
  expect(screen.getByLabelText('Texto do banner').value).toContain('RELATÓRIO PLUVIOMÉTRICO');
  fireEvent.change(screen.getByLabelText('Texto do banner'), { target: { value: 'CHUVA & OBRA' } });
  expect(screen.getByTestId('banner-preview').textContent).toContain('CHUVA & OBRA');
  fireEvent.click(screen.getByText(/Salvar banner de Pluviometria/));
  await screen.findByText(/Pluviometria salvo/);
  const [url, opts] = apiRequest.mock.calls[0];
  expect(url).toBe('/api/report-settings/resource-banner/PLUVIOMETRY');
  expect(JSON.parse(opts.body)).toMatchObject({ use_default: false, text: 'CHUVA & OBRA' });
});
