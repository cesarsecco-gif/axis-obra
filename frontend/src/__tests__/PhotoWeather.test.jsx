import React from 'react';
import { it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import PhotosView from '../components/PhotosView';

vi.mock('../api', async importOriginal => ({
  ...(await importOriginal()),
  can: () => true,
  apiRequest: async path => {
    if (path.includes('weatherOnly=1')) return [{ id: 1, weather_condition: 'CHUVA_FRACA' }];
    if (path.startsWith('/api/photos?')) return [{
      id: 1, title: 'Pista', stage: 'ESTRUTURA', project_id: 1, taken_at: '2026-12-01',
      weather_auto: true, weather_condition: 'PENDENTE', image_url: '/teste.png'
    }];
    return [];
  }
}));

afterEach(cleanup);
it('a galeria aberta reflete a medição ao recuperar o foco', async () => {
  render(<PhotosView projects={[{ id: 1, name: 'Teste' }]} selectedProjectId="1" currentUser={{ id: 1, role: 'ADMIN' }} />);
  expect(await screen.findByTitle('Aguardando pluviometria')).toBeTruthy();
  fireEvent.focus(window);
  expect(await screen.findByTitle('Chuva Fraca · Pluviometria')).toBeTruthy();
});
