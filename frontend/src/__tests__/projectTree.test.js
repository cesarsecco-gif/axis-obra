import { describe, it, expect } from 'vitest';
import { buildProjectTree, resolveProjectScope, groupTotals, operationalProjects } from '../lib/projectTree';

const projects = [
  { id: 1, code: 'CO 141/2025', name: 'Duplicação', parent_id: 10, budget: 12000000, progress: 15, employeesCount: 65, equipmentsCount: 45 },
  { id: 2, code: 'OBR-2026-002', name: 'Sinalização', parent_id: 10, budget: 0, progress: 0 },
  { id: 3, code: 'OBR-2026-003', name: 'Outra' },
  { id: 10, code: 'PR-317', name: 'Rodovia PR-317', is_group: 1 }
];

describe('árvore de obras', () => {
  it('agrupa sub-obras na principal e separa as obras sem principal', () => {
    const { groups, standalone } = buildProjectTree(projects);
    expect(groups).toHaveLength(1);
    expect(groups[0].group.code).toBe('PR-317');
    expect(groups[0].children.map((c) => c.id)).toEqual([1, 2]);
    expect(groups[0].accessible).toBe(true);
    expect(standalone.map((p) => p.id)).toEqual([3]);
  });

  it('quem vê só a sub-obra recebe a principal como título', () => {
    const { groups } = buildProjectTree([{ id: 1, code: 'CO', name: 'Dup', parent_id: 10, parent_code: 'PR-317', parent_name: 'Rodovia' }]);
    expect(groups[0].accessible).toBe(false);
    expect(groups[0].group.code).toBe('PR-317');
  });

  it('principal nunca entra nas obras de lançamento', () => {
    expect(operationalProjects(projects).map((p) => p.id)).toEqual([1, 2, 3]);
  });
});

describe('filtro global', () => {
  it('principal = todas as sub-obras dela', () => {
    const s = resolveProjectScope('10', projects);
    expect(s.viewProjectId).toBe('ALL');
    expect(s.scopeGroupId).toBe(10);
    expect(s.scopeProjects.map((p) => p.id)).toEqual([1, 2]);
  });
  it('sub-obra funciona como uma obra comum', () => {
    const s = resolveProjectScope('2', projects);
    expect(s.viewProjectId).toBe('2');
    expect(s.scopeGroupId).toBe(null);
  });
  it('todas = todas as obras de lançamento', () => {
    expect(resolveProjectScope('ALL', projects).scopeProjects).toHaveLength(3);
  });
});

describe('números da principal', () => {
  it('soma orçamento e pesa o avanço pelo orçamento', () => {
    const t = groupTotals(projects.filter((p) => p.parent_id === 10));
    expect(t.budget).toBe(12000000);
    expect(t.progress).toBe(15);
    expect(t.employees).toBe(65);
  });
  it('sem orçamento usa média simples', () => {
    expect(groupTotals([{ progress: 10 }, { progress: 30 }]).progress).toBe(20);
  });
});
