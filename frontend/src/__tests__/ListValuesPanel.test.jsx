import React, { useState } from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';

vi.mock('../api', () => ({
  apiRequest: vi.fn(),
  getStoredToken: () => '',
  getStoredUser: () => null,
  can: () => true
}));

import { ListValuesPanel, pendingListDecisions } from '../components/SpreadsheetImport';

// Formato devolvido por /api/equipments/import/preview em "lists"
const lists = [
  {
    field: 'category',
    label: 'Categoria',
    group: 'CATEGORY',
    matched: [],
    new: [
      { key: 'caminhaobasculante', value: 'CAMINHÃO BASCULANTE', count: 7, lines: [9, 10, 11, 12, 13, 14, 15] },
      { key: 'compressordear', value: 'COMPRESSOR DE AR', count: 1, lines: [2] }
    ],
    similar: [
      {
        key: 'caminhaobasculamte',
        value: 'CAMINHAO BASCULAMTE',
        count: 1,
        lines: [16],
        similar: [{ kind: 'NEW', key: 'caminhaobasculante', label: 'CAMINHÃO BASCULANTE', score: 0.94 }]
      },
      {
        key: 'concretagen',
        value: 'Concretagen',
        count: 1,
        lines: [17],
        similar: [{ kind: 'EXISTING', code: 'CONCRETAGEM', label: 'Concretagem (Betoneira, Vibrador, Bomba)', score: 0.91 }]
      }
    ]
  },
  {
    field: 'status',
    label: 'Status',
    group: 'STATUS',
    matched: [{ code: 'EM_MANUTENCAO', label: 'Em Manutenção', count: 1, spellings: ['Em manutencão'] }],
    new: [{ key: 'paradoaguardandopeca', value: 'Parado aguardando peça', count: 1, lines: [18] }],
    similar: []
  }
];

function Harness({ onChange }) {
  const [decisions, setDecisions] = useState({});
  const onDecide = (field, key, value) => {
    const next = { ...decisions, [field]: { ...(decisions[field] || {}), [key]: value } };
    setDecisions(next);
    onChange(next);
  };
  return <ListValuesPanel lists={lists} decisions={decisions} onDecide={onDecide} />;
}

afterEach(cleanup);

describe('ListValuesPanel', () => {
  it('mostra novos, parecidos e grafias reconhecidas', () => {
    render(<Harness onChange={() => {}} />);
    expect(screen.getByText(/2 valores novos serão cadastrados/)).toBeTruthy();
    expect(screen.getByText(/2 valores parecidos/)).toBeTruthy();
    expect(screen.getAllByText('"CAMINHAO BASCULAMTE"').length).toBeGreaterThan(0);
    expect(screen.getByText(/nova, também desta planilha/)).toBeTruthy();
    expect(screen.getByText(/já cadastrada/)).toBeTruthy();
    expect(screen.getByText(/"Em manutencão"/)).toBeTruthy();
  });

  it('cada parecido precisa de decisão antes de importar', () => {
    let decisions = {};
    render(<Harness onChange={(d) => (decisions = d)} />);
    expect(pendingListDecisions(lists, decisions)).toBe(2);
    fireEvent.click(screen.getByLabelText(/Concretagem \(Betoneira/));
    expect(decisions.category.concretagen).toEqual({ action: 'USE', code: 'CONCRETAGEM' });
    expect(pendingListDecisions(lists, decisions)).toBe(1);
    fireEvent.click(screen.getByLabelText(/Cadastrar "CAMINHAO BASCULAMTE"/));
    expect(decisions.category.caminhaobasculamte.action).toBe('CREATE');
    expect(pendingListDecisions(lists, decisions)).toBe(0);
  });

  it('status novo deixa escolher como conta no painel e no RDO', () => {
    let decisions = {};
    render(<Harness onChange={(d) => (decisions = d)} />);
    fireEvent.change(screen.getByDisplayValue('Parado / disponível'), { target: { value: 'MANUTENCAO' } });
    expect(decisions.status.paradoaguardandopeca).toEqual({ action: 'CREATE', behavior: 'MANUTENCAO' });
  });
});
