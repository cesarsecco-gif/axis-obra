import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';

const apiRequest = vi.fn();
vi.mock('../api', () => ({
  apiRequest: (...args) => apiRequest(...args),
  formatDateBR: (iso) => (iso ? iso.split('-').reverse().join('/') : '')
}));

import RdoBatchConfirmModal from '../components/RdoBatchConfirmModal';

const preview = {
  project: { id: 1, code: 'PR-317', name: 'Obra teste' },
  mode: 'all_days',
  from_date: '2026-11-01',
  to_date: '2026-11-30',
  days_in_scope: 30,
  to_create: { count: 28, dates: [] },
  with_photos: 10,
  without_photos: 18,
  sundays: { count: 5, dates: ['2026-11-01', '2026-11-08', '2026-11-15', '2026-11-22', '2026-11-29'] },
  holidays: { count: 1, items: [{ date: '2026-11-02', name: 'Finados' }] },
  rain_days: { count: 2, dates: ['2026-11-10', '2026-11-11'] },
  existing: { count: 2, final_count: 1, draft_count: 1, dates: ['2026-11-05', '2026-11-06'] },
  closed_month: { count: 0, dates: [] },
  existing_rule: 'ignore'
};

const request = { project_id: 1, fromDate: '2026-11-01', toDate: '2026-11-30', include_empty: true, defaults: { weather: 'BOM' } };

const batchCalls = () => apiRequest.mock.calls.filter(([path]) => path === '/api/rdo/batch');

beforeEach(() => {
  apiRequest.mockReset();
});
afterEach(cleanup);

const renderModal = (props = {}) =>
  render(
    <RdoBatchConfirmModal
      request={request}
      projectLabel="PR-317 — Obra teste"
      onClose={props.onClose || vi.fn()}
      onFinished={props.onFinished || vi.fn()}
    />
  );

describe('RdoBatchConfirmModal', () => {
  it('mostra a prévia correta e não gera nada antes da confirmação', async () => {
    apiRequest.mockResolvedValueOnce(preview);
    renderModal();
    expect(await screen.findByTestId('batch-to-create')).toHaveProperty('textContent', '28 folhas');
    expect(apiRequest).toHaveBeenCalledWith('/api/rdo/batch/preview', expect.objectContaining({ method: 'POST' }));
    expect(JSON.parse(apiRequest.mock.calls[0][1].body)).toEqual({
      project_id: 1, fromDate: '2026-11-01', toDate: '2026-11-30', include_empty: true
    });
    expect(screen.getByTestId('batch-project').textContent).toBe('PR-317 — Obra teste');
    expect(screen.getByTestId('batch-period').textContent).toBe('01/11/2026 até 30/11/2026');
    expect(screen.getByTestId('batch-with-photos').textContent).toBe('10');
    expect(screen.getByTestId('batch-without-photos').textContent).toBe('18');
    expect(screen.getByTestId('batch-sundays').textContent).toMatch(/^5/);
    expect(screen.getByTestId('batch-rain').textContent).toMatch(/^2/);
    expect(screen.getByTestId('batch-existing').textContent).toMatch(/2 folhas já existem.*ignoradas/s);
    expect(screen.getByRole('button', { name: /gerar 28 RDOs/i })).toBeTruthy();
    expect(batchCalls()).toHaveLength(0);
  });

  it('cancelar fecha sem criar, alterar ou remover RDOs', async () => {
    apiRequest.mockResolvedValueOnce(preview);
    const onClose = vi.fn();
    const onFinished = vi.fn();
    renderModal({ onClose, onFinished });
    await screen.findByTestId('batch-to-create');
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onFinished).not.toHaveBeenCalled();
    expect(apiRequest).toHaveBeenCalledTimes(1); // só a prévia
    expect(batchCalls()).toHaveLength(0);
  });

  it('Esc também cancela sem gerar', async () => {
    apiRequest.mockResolvedValueOnce(preview);
    const onClose = vi.fn();
    renderModal({ onClose });
    await screen.findByTestId('batch-to-create');
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(batchCalls()).toHaveLength(0);
  });

  it('confirmar envia a quantidade aprovada e mostra o resumo do resultado', async () => {
    apiRequest.mockResolvedValueOnce(preview).mockResolvedValueOnce({
      created: Array.from({ length: 28 }, (_, i) => `2026-11-${String(i + 1).padStart(2, '0')}`),
      skipped: ['2026-11-05', '2026-11-06'],
      skipped_existing: ['2026-11-05', '2026-11-06'],
      skipped_closed: [],
      failed_count: 0
    });
    const onFinished = vi.fn();
    const onClose = vi.fn();
    renderModal({ onFinished, onClose });
    fireEvent.click(await screen.findByRole('button', { name: /gerar 28 RDOs/i }));
    expect(await screen.findByTestId('result-created')).toHaveProperty('textContent', '28');
    expect(screen.getByTestId('result-skipped').textContent).toBe('2');
    expect(screen.getByTestId('result-failed').textContent).toBe('0');
    const body = JSON.parse(batchCalls()[0][1].body);
    expect(body).toMatchObject({ project_id: 1, include_empty: true, expected_create_count: 28, defaults: { weather: 'BOM' } });
    expect(batchCalls()).toHaveLength(1);
    fireEvent.click(screen.getAllByRole('button', { name: 'Fechar' }).at(-1));
    expect(onFinished).toHaveBeenCalledWith(expect.objectContaining({ ok: true }));
    expect(onClose).toHaveBeenCalled();
  });

  it('prévia desatualizada (409) informa que nada foi gravado', async () => {
    const conflict = Object.assign(new Error('A prévia mudou'), { status: 409, data: { to_create_count: 27 } });
    apiRequest.mockResolvedValueOnce(preview).mockRejectedValueOnce(conflict);
    renderModal();
    fireEvent.click(await screen.findByRole('button', { name: /gerar 28 RDOs/i }));
    expect(await screen.findByText(/Nada foi gravado/)).toBeTruthy();
    expect(screen.getByTestId('result-created').textContent).toBe('0');
    expect(screen.getByRole('button', { name: 'Atualizar prévia' })).toBeTruthy();
  });

  it('falha no servidor mostra as folhas que falharam e nenhuma criada', async () => {
    const fail = Object.assign(new Error('Falha ao gerar'), { status: 500, data: { failed_count: 28 } });
    apiRequest.mockResolvedValueOnce(preview).mockRejectedValueOnce(fail);
    renderModal();
    fireEvent.click(await screen.findByRole('button', { name: /gerar 28 RDOs/i }));
    await waitFor(() => expect(screen.getByTestId('result-failed').textContent).toBe('28'));
    expect(screen.getByText(/Nenhuma folha foi criada/)).toBeTruthy();
  });

  it('sem folhas novas, o botão de confirmação fica desabilitado', async () => {
    apiRequest.mockResolvedValueOnce({ ...preview, to_create: { count: 0, dates: [] }, with_photos: 0, without_photos: 0 });
    renderModal();
    expect(await screen.findByText(/Não há folha nova para criar/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Confirmar geração' }).disabled).toBe(true);
  });

  it('erro na prévia oferece Tentar novamente e não gera nada', async () => {
    apiRequest.mockRejectedValueOnce(new Error('Erro HTTP 500')).mockResolvedValueOnce(preview);
    renderModal();
    fireEvent.click(await screen.findByRole('button', { name: /Tentar novamente/ }));
    expect(await screen.findByTestId('batch-to-create')).toBeTruthy();
    expect(batchCalls()).toHaveLength(0);
  });
});
