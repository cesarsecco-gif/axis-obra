// Obra principal e sub-obras: a principal (is_group) só agrupa; os lançamentos
// (RDO, fotos, ocorrências, chuva, recursos) ficam sempre numa sub-obra ou obra comum.

export const isGroup = (p) => Boolean(p && Number(p.is_group));

// Obras onde se lança alguma coisa (tudo menos as principais)
export const operationalProjects = (projects = []) => projects.filter((p) => !isGroup(p));

// Árvore para o filtro global e para a Gestão de Obras.
// groups: [{ group, children, accessible }] — accessible = false quando a pessoa
// vê só a sub-obra (a principal aparece só como título).
// standalone: obras sem principal.
export function buildProjectTree(projects = []) {
  const byId = new Map(projects.map((p) => [Number(p.id), p]));
  const groups = new Map();
  const ensure = (id, fallback) => {
    if (!groups.has(id)) {
      const group = byId.get(id) || fallback;
      groups.set(id, { group, children: [], accessible: byId.has(id) });
    }
    return groups.get(id);
  };
  const standalone = [];
  for (const p of projects) {
    if (isGroup(p)) ensure(Number(p.id));
    else if (p.parent_id) {
      ensure(Number(p.parent_id), { id: Number(p.parent_id), code: p.parent_code || '', name: p.parent_name || '', is_group: 1 }).children.push(p);
    } else standalone.push(p);
  }
  return { groups: [...groups.values()], standalone };
}

// O que cada módulo recebe a partir do filtro global:
// - obra comum ou sub-obra: ela mesma
// - obra principal: "todas" limitado às sub-obras dela (scopeGroupId vai no cabeçalho X-Obra-Scope)
// - todas: todas as obras de lançamento
export function resolveProjectScope(selectedProjectId, projects = []) {
  const ops = operationalProjects(projects);
  if (!selectedProjectId || selectedProjectId === 'ALL') {
    return { viewProjectId: 'ALL', scopeProjects: ops, scopeGroupId: null };
  }
  const selected = projects.find((p) => String(p.id) === String(selectedProjectId));
  if (selected && isGroup(selected)) {
    return {
      viewProjectId: 'ALL',
      scopeProjects: ops.filter((p) => Number(p.parent_id) === Number(selected.id)),
      scopeGroupId: Number(selected.id)
    };
  }
  return { viewProjectId: String(selectedProjectId), scopeProjects: ops, scopeGroupId: null };
}

// Números da principal: orçamento somado; avanço pesado pelo orçamento (sem orçamento, média simples)
export function groupTotals(children = []) {
  const budget = children.reduce((s, c) => s + (Number(c.budget) || 0), 0);
  const employees = children.reduce((s, c) => s + (Number(c.employeesCount) || 0), 0);
  const equipments = children.reduce((s, c) => s + (Number(c.equipmentsCount) || 0), 0);
  let progress = 0;
  if (children.length) {
    progress =
      budget > 0
        ? children.reduce((s, c) => s + (Number(c.progress) || 0) * (Number(c.budget) || 0), 0) / budget
        : children.reduce((s, c) => s + (Number(c.progress) || 0), 0) / children.length;
  }
  return { budget, employees, equipments, progress: Math.round(progress) };
}

// Rótulo de uma obra nas listas: "CO 141/2025 — Duplicação"
export const projectLabel = (p) => (p ? `${p.code} — ${p.name}` : '');

// Lista em ordem de árvore (principal seguida das sub-obras) para telas que aceitam a principal:
// responsáveis que assinam, base pluviométrica e relatórios consolidados de recursos.
// Com o filtro numa principal, só ela e as sub-obras dela.
export function treeOrderedProjects(projects = [], scopeGroupId = null) {
  const { groups, standalone } = buildProjectTree(projects);
  const out = [];
  for (const { group, children, accessible } of groups) {
    if (scopeGroupId && Number(group.id) !== Number(scopeGroupId)) continue;
    if (accessible) out.push(group);
    out.push(...children);
  }
  if (!scopeGroupId) out.push(...standalone);
  return out;
}

export const projectOptionLabel = (p) =>
  isGroup(p) ? `${p.code} — ${p.name} (obra principal)` : p.parent_id ? `  └ ${p.code} — ${p.name}` : `${p.code} — ${p.name}`;
