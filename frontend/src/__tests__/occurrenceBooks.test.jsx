import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';

const apiRequest = vi.fn();
vi.mock('../api', () => ({
  apiRequest: (...args) => apiRequest(...args),
  formatDateBR: (iso) => (iso ? iso.split('-').reverse().join('/') : '')
}));

import OccurrenceBooksPanel from '../components/OccurrenceBooksPanel';
import { bookAcceptsProject, bookChanges, bookCandidates, bookItems } from '../lib/occurrenceBooks';

const projects = [
  { id: 10, code: 'PR-317', name: 'Principal', is_group: 1 },
  { id: 1, code: 'OBR-1', name: 'Pavimento', parent_id: 10 },
  { id: 2, code: 'OBR-2', name: 'Sinalização', parent_id: 10 },
  { id: 3, code: 'OBR-3', name: 'Outra' }
];
const occurrences = [
  { id: 1, project_id: 1, project_code: 'OBR-1', title: 'Sarjeta quebrada', occurrence_date: '2026-12-01', status: 'ABERTA' },
  { id: 2, project_id: 2, project_code: 'OBR-2', photos: [{ id: 5, image_url: '/u/a.jpg' }, { id: 6, image_url: '/u/b.jpg' }], title: 'Placa torta', occurrence_date: '2026-12-02', status: 'RESOLVIDA' },
  { id: 3, project_id: 3, project_code: 'OBR-3', title: 'Bueiro entupido', occurrence_date: '2026-12-03', status: 'ABERTA' }
];
const drenagem = { id: 7, project_id: 10, project_code: 'PR-317', project_name: 'Principal', project_is_group: 1, name: 'Drenagem', color: 'sky', occurrence_ids: [1, 99] };
const inacabados = { id: 8, project_id: 1, project_code: 'OBR-1', project_name: 'Pavimento', name: 'Inacabados', color: 'rose', occurrence_ids: [] };

describe('regras dos livros', () => {
  it('livro da principal aceita sub-obras; livro da sub-obra só ela', () => {
    expect(bookAcceptsProject(drenagem, 2, projects)).toBe(true);
    expect(bookAcceptsProject(drenagem, 3, projects)).toBe(false);
    expect(bookAcceptsProject(inacabados, 1, projects)).toBe(true);
    expect(bookAcceptsProject(inacabados, 2, projects)).toBe(false);
  });
  it('itens fora do filtro de obra contam como ocultos', () => {
    const { items, hidden } = bookItems(drenagem, occurrences);
    expect(items.map((o) => o.id)).toEqual([1]);
    expect(hidden).toBe(1);
  });
  it('diferença entre livros marcados e atuais', () => {
    expect(bookChanges([drenagem, inacabados], 1, [8])).toEqual({ add: [8], remove: [7] });
  });
  it('candidatos: só da obra do livro, fora do livro, com busca', () => {
    expect(bookCandidates(drenagem, occurrences, projects).map((o) => o.id)).toEqual([2]);
    expect(bookCandidates(drenagem, occurrences, projects, 'sarjeta')).toEqual([]);
    expect(bookCandidates(inacabados, occurrences, projects, '#1').map((o) => o.id)).toEqual([1]);
  });
});

describe('OccurrenceBooksPanel', () => {
  beforeEach(() => apiRequest.mockReset());
  afterEach(cleanup);

  const props = (over = {}) => ({
    books: [drenagem, inacabados],
    occurrences,
    projects,
    selectedProjectId: 'ALL',
    canCreate: true,
    canEdit: true,
    canDelete: true,
    isResolved: (oc) => oc.status === 'RESOLVIDA',
    statusInfo: (code) => ({ label: code, badge: '' }),
    onBooksChanged: vi.fn(),
    onPrint: vi.fn(),
    onOpenOccurrence: vi.fn(),
    ...over
  });

  it('mostra os livros e abre um para adicionar ocorrências', async () => {
    const p = props();
    apiRequest.mockResolvedValue({ ...drenagem, occurrence_ids: [1, 2, 99] });
    render(<OccurrenceBooksPanel {...p} />);
    expect(screen.getByText('Drenagem')).toBeTruthy();
    expect(screen.getByText('Inacabados')).toBeTruthy();
    fireEvent.click(screen.getByText('Drenagem'));
    expect(screen.getByText('Sarjeta quebrada')).toBeTruthy();
    expect(screen.getByText(/de outra sub-obra/)).toBeTruthy();
    fireEvent.click(screen.getByText('Adicionar ocorrências'));
    fireEvent.click(screen.getByLabelText(/Placa torta/));
    fireEvent.click(screen.getByText(/ao livro/));
    await waitFor(() => expect(apiRequest).toHaveBeenCalledWith('/api/occurrence-books/7/items', { method: 'PUT', body: JSON.stringify({ add: [2] }) }));
    expect(p.onBooksChanged).toHaveBeenCalled();
    fireEvent.click(screen.getByText('Relatório do livro'));
    expect(p.onPrint).toHaveBeenCalledWith(drenagem);
  });

  it('cria um livro novo na obra escolhida', async () => {
    const p = props({ books: [], selectedProjectId: '1' });
    apiRequest.mockResolvedValue({ ...inacabados, id: 9, name: 'Não conformidades' });
    render(<OccurrenceBooksPanel {...p} />);
    fireEvent.click(screen.getByText('Novo livro'));
    fireEvent.change(screen.getByPlaceholderText(/Drenagem, Não conformidades/), { target: { value: 'Não conformidades' } });
    fireEvent.click(screen.getByText('Criar livro'));
    await waitFor(() => expect(apiRequest).toHaveBeenCalled());
    const [url, opts] = apiRequest.mock.calls[0];
    expect(url).toBe('/api/occurrence-books');
    expect(JSON.parse(opts.body)).toMatchObject({ name: 'Não conformidades', project_id: 1, color: 'indigo' });
  });

  it('miniatura amplia a foto e o livro registra ocorrência nova', () => {
    const p = props({ onCreateOccurrence: vi.fn(), onPreviewPhotos: vi.fn() });
    render(<OccurrenceBooksPanel {...p} />);
    fireEvent.click(screen.getByText('Drenagem'));
    fireEvent.click(screen.getByText('Registrar ocorrência no livro'));
    expect(p.onCreateOccurrence).toHaveBeenCalledWith(drenagem);
    fireEvent.click(screen.getByText('Adicionar ocorrências'));
    expect(screen.getByText('+1')).toBeTruthy();
    fireEvent.click(screen.getByTitle('Ampliar foto'));
    expect(p.onPreviewPhotos).toHaveBeenCalledWith(expect.objectContaining({ id: 2 }), 0);
    expect(screen.getByLabelText(/Placa torta/).checked).toBe(false);
  });
});
