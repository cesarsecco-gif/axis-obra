import React from 'react';
import { it, vi, expect, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import { apiRequest } from '../api';
import AppVersion from '../components/AppVersion';

vi.mock('../api', () => ({ apiRequest: vi.fn() }));
afterEach(cleanup);

it('atualiza a versão do servidor ao recuperar o foco sem recarregar a página', async () => {
  apiRequest.mockResolvedValueOnce({ numero: '50' }).mockResolvedValueOnce({ numero: '54' });
  render(<AppVersion />);
  await screen.findByText('v50');
  fireEvent.focus(window);
  expect(await screen.findByText('v54')).toBeTruthy();
  expect(apiRequest).toHaveBeenLastCalledWith('/api/versao', { cache: 'no-store' });
});
