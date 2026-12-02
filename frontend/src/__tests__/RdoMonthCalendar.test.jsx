import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import RdoMonthCalendar from '../components/RdoMonthCalendar';
import { groupRdosByMonth } from '../lib/rdoMonthGroups';

afterEach(cleanup);

const rdos = [
  { id: 1, rdo_date: '2026-10-31', folio_number: 31, status: 'draft' },
  { id: 2, rdo_date: '2026-11-01', folio_number: 1, status: 'final' },
  { id: 3, rdo_date: '2026-11-02', folio_number: 2, status: 'final' },
  { id: 4, rdo_date: '2026-11-03', folio_number: 3, status: 'draft' }
];

describe('groupRdosByMonth', () => {
  it('agrupa por mês, do mais recente ao mais antigo, com resumo', () => {
    const groups = groupRdosByMonth(rdos, { fromDate: '2026-10-01', toDate: '2026-11-30' });
    expect(groups.map((g) => g.month)).toEqual(['2026-11', '2026-10']);
    expect(groups[0]).toMatchObject({ title: 'Novembro de 2026', total: 3, finalCount: 2, draftCount: 1 });
    expect(groups[1]).toMatchObject({ total: 1, finalCount: 0, draftCount: 1 });
  });

  it('monta semanas de segunda a domingo', () => {
    const [nov] = groupRdosByMonth(rdos, { fromDate: '2026-11-01', toDate: '2026-11-30' });
    // 01/11/2026 é domingo: 6 vazios antes dele
    expect(nov.weeks[0].slice(0, 6)).toEqual([null, null, null, null, null, null]);
    expect(nov.weeks[0][6].date).toBe('2026-11-01');
    expect(nov.weeks.every((w) => w.length === 7)).toBe(true);
  });

  it('ignora folhas fora do intervalo e meses sem folha', () => {
    expect(groupRdosByMonth(rdos, { fromDate: '2026-12-01', toDate: '2026-12-31' })).toEqual([]);
    const groups = groupRdosByMonth(rdos, { fromDate: '2026-09-01', toDate: '2026-11-30' });
    expect(groups.map((g) => g.month)).toEqual(['2026-11', '2026-10']);
  });
});

describe('RdoMonthCalendar', () => {
  const props = { rdos, fromDate: '2026-10-01', toDate: '2026-11-30', currentDate: '2026-11-02' };

  it('abre o mês do dia selecionado e mostra os outros recolhidos', () => {
    render(<RdoMonthCalendar {...props} onSelectDate={() => {}} />);
    expect(screen.getByRole('button', { name: /Novembro de 2026/ }).getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByRole('button', { name: /Outubro de 2026/ }).getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByLabelText(/31\/10\/2026/)).toBeNull();
  });

  it('toque em um dia abre a folha', () => {
    const onSelectDate = vi.fn();
    render(<RdoMonthCalendar {...props} onSelectDate={onSelectDate} />);
    fireEvent.click(screen.getByLabelText('03/11/2026, RDO nº 3, Rascunho'));
    expect(onSelectDate).toHaveBeenCalledWith('2026-11-03');
    fireEvent.click(screen.getByLabelText('10/11/2026, sem folha'));
    expect(onSelectDate).toHaveBeenCalledWith('2026-11-10');
  });

  it('filtro mostra a contagem e expande meses recolhidos', () => {
    render(<RdoMonthCalendar {...props} onSelectDate={() => {}} />);
    expect(screen.getByRole('button', { name: 'Rascunhos (2)' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Abrir todos os meses' }));
    expect(screen.getByLabelText('31/10/2026, RDO nº 31, Rascunho')).toBeTruthy();
  });
});
