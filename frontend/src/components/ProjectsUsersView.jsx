import React, { useState, useEffect } from 'react';
import {
  Building2,
  Users,
  Plus,
  Edit3,
  Shield,
  MapPin,
  Calendar,
  Check,
  X,
  Lock,
  Briefcase,
  Trash2,
  AlertTriangle,
  FolderTree,
  CornerDownRight
} from 'lucide-react';
import { apiRequest, formatCurrency, formatDateBR, can } from '../api';
import { buildProjectTree, groupTotals, isGroup } from '../lib/projectTree';
import GroupProjectsWizard from './GroupProjectsWizard';

const PROJECT_STATUSES = {
  PLANEJAMENTO: { label: 'Em Planejamento', badge: 'bg-sky-100 text-sky-800 border-sky-300' },
  EM_ANDAMENTO: { label: 'Em Execução', badge: 'bg-emerald-100 text-emerald-800 border-emerald-300' },
  PAUSADA: { label: 'Paralisada / Pausada', badge: 'bg-amber-100 text-amber-800 border-amber-300' },
  CONCLUIDA: { label: 'Concluída / Entregue', badge: 'bg-slate-200 text-slate-800 border-slate-300' }
};

const ROLE_LABELS = {
  ADMIN: { label: 'Administrador Geral (Acesso Total)', badge: 'bg-amber-500 text-slate-950 font-bold' },
  ENGENHEIRO: { label: 'Engenheiro Civil / Residente', badge: 'bg-indigo-100 text-indigo-800 font-semibold' },
  ENCARREGADO: { label: 'Mestre de Obras / Encarregado', badge: 'bg-emerald-100 text-emerald-800 font-semibold' },
  FISCAL: { label: 'Fiscal de Obra / Cliente', badge: 'bg-purple-100 text-purple-800 font-semibold' }
};

export default function ProjectsUsersView({
  currentUser,
  onProjectsUpdated
}) {
  const [activeTab, setActiveTab] = useState('PROJECTS'); // 'PROJECTS' | 'USERS_MATRIX'
  const [projects, setProjects] = useState([]);
  const [users, setUsers] = useState([]);
  const [loading, setLoading] = useState(true);

  const [showProjectModal, setShowProjectModal] = useState(false);
  const [editingProject, setEditingProject] = useState(null);
  const [error, setError] = useState('');

  const canCreateProject = can(currentUser, 'PROJECTS', 'create');
  const canEditProject = can(currentUser, 'PROJECTS', 'edit');
  const canLinkTeam = can(currentUser, 'PROJECTS', 'link_team');
  const allProjectsAccess = currentUser?.permissions === 'ALL' || currentUser?.role_info?.scope === 'ALL';
  // Exclusão de obra: somente o Administrador
  const isAdmin = currentUser?.permissions === 'ALL';

  const [deleteTarget, setDeleteTarget] = useState(null); // { project, summary }
  const [deleteCode, setDeleteCode] = useState('');
  const [deleteError, setDeleteError] = useState('');
  const [deleting, setDeleting] = useState(false);
  const [deleteNotice, setDeleteNotice] = useState('');

  const openDeleteProject = async (proj) => {
    setDeleteCode('');
    setDeleteError('');
    setDeleteTarget({ project: proj, summary: null });
    try {
      const data = await apiRequest(`/api/projects/${proj.id}/delete-summary`);
      setDeleteTarget({ project: proj, summary: data.summary });
    } catch (err) {
      setDeleteError(err.message);
    }
  };

  const handleDeleteProject = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    setDeleteError('');
    try {
      const data = await apiRequest(`/api/projects/${deleteTarget.project.id}`, {
        method: 'DELETE',
        body: JSON.stringify({ confirm_code: deleteCode })
      });
      setDeleteNotice(
        `Obra ${data.project.code} — ${data.project.name} excluída. ${data.summary.files_deleted} arquivo(s) removido(s) do armazenamento.`
      );
      setDeleteTarget(null);
      await loadData();
      if (onProjectsUpdated) onProjectsUpdated();
    } catch (err) {
      setDeleteError(err.message);
    } finally {
      setDeleting(false);
    }
  };

  const initialProjectForm = {
    code: '',
    name: '',
    client: '',
    address: '',
    city: 'São Paulo',
    state: 'SP',
    start_date: '2026-02-01',
    expected_end_date: '2027-06-30',
    status: 'EM_ANDAMENTO',
    progress: 15,
    budget: 12000000,
    area_m2: 6500,
    description: '',
    assignedUserIds: [],
    is_group: 0,
    parent_id: '',
    inherit_info: true
  };

  const [projectForm, setProjectForm] = useState(initialProjectForm);
  const [showWizard, setShowWizard] = useState(false);
  const projectTree = buildProjectTree(projects);
  const groupOptions = projects.filter(isGroup);
  const formParent = projectForm.parent_id ? projects.find((p) => String(p.id) === String(projectForm.parent_id)) : null;
  const inheritsInfo = Boolean(formParent) && Boolean(projectForm.inherit_info);
  const infoValue = (k) => (inheritsInfo ? formParent[k] || '' : projectForm[k]);
  // Assistente: obras comuns que ainda não estão numa principal
  const groupableProjects = projects.filter((p) => !isGroup(p) && !p.parent_id);


  const loadData = async () => {
    setLoading(true);
    try {
      // A lista completa de usuários é restrita ao Administrador
      const [projData, usersData] = await Promise.all([
        apiRequest('/api/projects'),
        canLinkTeam || can(currentUser, 'ACCOUNTS') ? apiRequest('/api/users') : Promise.resolve([currentUser])
      ]);
      setProjects(projData);
      setUsers(usersData);
    } catch (err) {
      console.error(err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadData();
  }, [currentUser?.id]);

  // kind: 'PROJECT' | 'GROUP' | 'SUB' (sub-obra já dentro de uma principal)
  const openCreateProject = (kind = 'PROJECT', parent = null) => {
    setEditingProject(null);
    setError('');
    const base = { ...initialProjectForm, code: `OBR-2026-00${projects.length + 1}` };
    if (kind === 'GROUP') Object.assign(base, { code: '', is_group: 1, progress: 0, budget: 0, area_m2: 0 });
    if (kind === 'SUB' && parent) {
      Object.assign(base, {
        code: `${parent.code}-`,
        name: `${parent.name} `,
        parent_id: String(parent.id),
        inherit_info: true,
        start_date: parent.start_date || base.start_date,
        expected_end_date: parent.expected_end_date || base.expected_end_date,
        progress: 0,
        budget: 0,
        area_m2: 0
      });
    }
    setProjectForm(base);
    setShowProjectModal(true);
  };

  const openEditProject = (proj) => {
    setEditingProject(proj);
    setError('');
    setProjectForm({
      code: proj.code,
      name: proj.name,
      client: proj.client,
      address: proj.address,
      city: proj.city,
      state: proj.state,
      start_date: proj.start_date || '',
      expected_end_date: proj.expected_end_date || '',
      status: proj.status || 'EM_ANDAMENTO',
      progress: proj.progress || 0,
      budget: proj.budget || 0,
      area_m2: proj.area_m2 || 0,
      description: proj.description || '',
      assignedUserIds: (proj.assignedUsers || []).map((u) => u.id),
      is_group: Number(proj.is_group) ? 1 : 0,
      parent_id: proj.parent_id ? String(proj.parent_id) : '',
      inherit_info: Boolean(Number(proj.inherit_info))
    });
    setShowProjectModal(true);
  };

  const handleSaveProject = async (e) => {
    e.preventDefault();
    setError('');
    const payload = {
      ...projectForm,
      client: infoValue('client'),
      address: infoValue('address'),
      city: infoValue('city'),
      state: infoValue('state'),
      parent_id: projectForm.parent_id ? Number(projectForm.parent_id) : null,
      inherit_info: inheritsInfo
    };
    try {
      if (editingProject) {
        await apiRequest(`/api/projects/${editingProject.id}`, {
          method: 'PUT',
          body: JSON.stringify(payload)
        });
      } else {
        await apiRequest('/api/projects', {
          method: 'POST',
          body: JSON.stringify(payload)
        });
      }
      setShowProjectModal(false);
      await loadData();
      if (onProjectsUpdated) onProjectsUpdated();
    } catch (err) {
      setError(err.message);
    }
  };

  const handleToggleUserProject = async (projectId, user, isCurrentlyAssigned) => {
    if (!canLinkTeam) {
      alert('Seu perfil não permite alterar a equipe das obras.');
      return;
    }
    try {
      if (isCurrentlyAssigned) {
        await apiRequest(`/api/projects/${projectId}/users/${user.id}`, {
          method: 'DELETE'
        });
      } else {
        await apiRequest(`/api/projects/${projectId}/users`, {
          method: 'POST',
          body: JSON.stringify({
            user_id: user.id,
            role_in_project: user.role === 'ENCARREGADO' ? 'Mestre / Encarregado' : 'Engenheiro Responsável',
            can_edit: 1
          })
        });
      }
      await loadData();
      if (onProjectsUpdated) onProjectsUpdated();
    } catch (err) {
      alert(err.message);
    }
  };

  // Equipe por obra: principal seguida das sub-obras dela
  const matrixProjects = [
    ...projectTree.groups.flatMap(({ group, children, accessible }) => (accessible ? [group, ...children] : children)),
    ...projectTree.standalone
  ];

  const renderGroupCard = ({ group, children }) => {
    const st = PROJECT_STATUSES[group.status] || PROJECT_STATUSES.EM_ANDAMENTO;
    const t = groupTotals(children);
    return (
      <div key={`g-${group.id}`} className="lg:col-span-2 bg-white rounded-xl border-2 border-amber-300 p-5 shadow-sm space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="px-2.5 py-0.5 rounded bg-slate-900 text-amber-400 font-mono text-xs font-bold">{group.code}</span>
              <span className="px-2.5 py-0.5 rounded-full text-xs font-bold bg-amber-100 text-amber-900 border border-amber-300 inline-flex items-center gap-1">
                <FolderTree className="w-3.5 h-3.5" /> Obra principal
              </span>
              <span className={`px-2.5 py-0.5 rounded-full text-xs font-bold border ${st.badge}`}>{st.label}</span>
            </div>
            <h3 className="text-lg font-bold text-slate-900 mt-1.5">{group.name}</h3>
            <p className="text-xs text-slate-500">
              Cliente: {group.client} · {group.address} — {group.city}/{group.state} · {formatDateBR(group.start_date)} a{' '}
              {formatDateBR(group.expected_end_date)}
            </p>
          </div>
          <div className="flex items-center gap-1">
            {canEditProject && (
              <button
                onClick={() => openEditProject(group)}
                className="p-2 text-slate-500 hover:text-slate-900 hover:bg-slate-100 rounded-lg transition"
                title="Editar dados da obra principal (cliente e local valem para as sub-obras que usam os da principal)"
              >
                <Edit3 className="w-4 h-4" />
              </button>
            )}
            {isAdmin && (
              <button
                onClick={() => openDeleteProject(group)}
                disabled={children.length > 0}
                className="p-2 text-slate-400 hover:text-rose-700 hover:bg-rose-50 rounded-lg transition disabled:opacity-30 disabled:hover:bg-transparent disabled:hover:text-slate-400"
                title={children.length > 0 ? 'Tire as sub-obras antes de excluir a obra principal' : 'Excluir obra principal'}
              >
                <Trash2 className="w-4 h-4" />
              </button>
            )}
          </div>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
          <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-100">
            <span className="text-slate-400 block">Orçamento (soma)</span>
            <strong className="text-slate-800">{formatCurrency(t.budget)}</strong>
          </div>
          <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-100">
            <span className="text-slate-400 block">Efetivo / Equip.</span>
            <strong className="text-slate-800">
              {t.employees} func • {t.equipments} eqp
            </strong>
          </div>
          <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-100">
            <span className="text-slate-400 block">Avanço físico (pelo orçamento)</span>
            <strong className="text-slate-800">{t.progress}%</strong>
          </div>
          <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-100">
            <span className="text-slate-400 block">Sub-obras</span>
            <strong className="text-slate-800">{children.length}</strong>
          </div>
        </div>

        <div className="space-y-2">
          {children.map((c) => {
            const cst = PROJECT_STATUSES[c.status] || PROJECT_STATUSES.EM_ANDAMENTO;
            return (
              <div key={c.id} className="flex items-start gap-2 sm:gap-3 border border-slate-200 rounded-lg px-3 py-2.5">
                <CornerDownRight className="w-4 h-4 text-slate-400 shrink-0 mt-1" />
                <div className="min-w-0 flex-1 flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-3">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="px-2 py-0.5 rounded bg-slate-900 text-amber-400 font-mono text-[11px] font-bold">{c.code}</span>
                    <span className={`px-2 py-0.5 rounded-full text-[11px] font-bold border ${cst.badge}`}>{cst.label}</span>
                    <strong className="text-sm text-slate-900 basis-full sm:basis-auto break-words">{c.name}</strong>
                  </div>
                  <p className="text-[11px] text-slate-500 mt-0.5">
                    Cliente {c.client}
                    {Number(c.inherit_info) ? ' (da principal)' : ''} · {c.employeesCount || 0} func · {c.equipmentsCount || 0} eqp ·{' '}
                    {(c.assignedUsers || []).length} usuário(s) com acesso direto
                  </p>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <div className="flex-1 sm:flex-none sm:w-20 h-2 bg-slate-100 rounded-full overflow-hidden">
                    <div className="h-full bg-amber-500" style={{ width: `${Math.min(100, Math.max(0, c.progress || 0))}%` }} />
                  </div>
                  <span className="text-xs font-bold text-amber-600 w-9">{c.progress || 0}%</span>
                  {canEditProject && (
                    <button
                      onClick={() => openEditProject(c)}
                      className="p-1.5 text-slate-500 hover:text-slate-900 hover:bg-slate-100 rounded-lg"
                      title="Editar sub-obra"
                    >
                      <Edit3 className="w-4 h-4" />
                    </button>
                  )}
                  {isAdmin && (
                    <button
                      onClick={() => openDeleteProject(c)}
                      className="p-1.5 text-slate-400 hover:text-rose-700 hover:bg-rose-50 rounded-lg"
                      title="Excluir sub-obra e todos os seus registros"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  )}
                </div>
                </div>
              </div>
            );
          })}
          {canCreateProject && (
            <button
              type="button"
              onClick={() => openCreateProject('SUB', group)}
              className="w-full flex items-center gap-2 border border-dashed border-amber-400 rounded-lg px-3 py-2.5 text-sm font-semibold text-amber-800 hover:bg-amber-50"
            >
              <Plus className="w-4 h-4" /> Nova sub-obra em {group.code}
            </button>
          )}
        </div>

        <div className="pt-3 border-t border-slate-200 space-y-2">
          <span className="text-xs font-bold uppercase tracking-wider text-slate-600 flex items-center gap-1.5">
            <Users className="w-3.5 h-3.5 text-amber-600" />
            Acesso à obra principal e a todas as sub-obras ({(group.assignedUsers || []).length})
          </span>
          <div className="flex flex-wrap gap-1.5">
            {(group.assignedUsers || []).map((u) => (
              <span
                key={u.id}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs bg-slate-100 text-slate-800 border border-slate-200"
              >
                <span className="w-2 h-2 rounded-full bg-emerald-500" />
                <span className="font-semibold">{u.name}</span>
                <span className="text-[11px] text-slate-500">({u.role_in_project || u.role})</span>
              </span>
            ))}
            {(group.assignedUsers || []).length === 0 && (
              <span className="text-xs text-slate-400">Ninguém com acesso pela principal. Vincule em Equipe por Obra.</span>
            )}
          </div>
        </div>
      </div>
    );
  };

  const renderProjectCard = (proj) => {
    const st = PROJECT_STATUSES[proj.status] || PROJECT_STATUSES.EM_ANDAMENTO;
    return (
              <div
                key={proj.id}
                className="bg-white rounded-xl border border-slate-200 p-5 shadow-sm flex flex-col justify-between space-y-4"
              >
                <div className="space-y-3">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="px-2.5 py-0.5 rounded bg-slate-900 text-amber-400 font-mono text-xs font-bold">
                          {proj.code}
                        </span>
                        <span className={`px-2.5 py-0.5 rounded-full text-xs font-bold border ${st.badge}`}>
                          {st.label}
                        </span>
                        {proj.parent_id && (
                          <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-amber-50 text-amber-800 border border-amber-300">
                            Sub-obra de {proj.parent_code}
                          </span>
                        )}
                      </div>
                      <h3 className="text-lg font-bold text-slate-900 mt-1.5 break-words">{proj.name}</h3>
                      <p className="text-xs font-medium text-slate-500">Cliente: {proj.client}</p>
                    </div>

                    <div className="flex items-center gap-1 shrink-0">
                      {canEditProject && (
                      <button
                        onClick={() => openEditProject(proj)}
                        className="p-2 text-slate-500 hover:text-slate-900 hover:bg-slate-100 rounded-lg transition"
                        title="Editar dados e avanço físico da obra"
                      >
                        <Edit3 className="w-4 h-4" />
                      </button>
                      )}
                      {isAdmin && (
                      <button
                        onClick={() => openDeleteProject(proj)}
                        className="p-2 text-slate-400 hover:text-rose-700 hover:bg-rose-50 rounded-lg transition"
                        title="Excluir obra e todos os seus registros"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                      )}
                    </div>
                  </div>

                  {proj.description && (
                    <p className="text-xs text-slate-600 leading-relaxed">{proj.description}</p>
                  )}

                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 pt-1 text-xs">
                    <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-100">
                      <span className="text-slate-400 block">Orçamento Previsto</span>
                      <strong className="text-slate-800">{formatCurrency(proj.budget)}</strong>
                    </div>
                    <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-100">
                      <span className="text-slate-400 block">Área Construída</span>
                      <strong className="text-slate-800">{proj.area_m2 || 0} m²</strong>
                    </div>
                    <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-100 col-span-2 sm:col-span-1">
                      <span className="text-slate-400 block">Efetivo / Equip.</span>
                      <strong className="text-slate-800">
                        {proj.employeesCount || 0} func • {proj.equipmentsCount || 0} eqp
                      </strong>
                    </div>
                  </div>

                  {/* Progress Bar */}
                  <div className="space-y-1">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-semibold text-slate-700">Avanço Físico Acumulado</span>
                      <span className="font-bold text-amber-600">{proj.progress}%</span>
                    </div>
                    <div className="w-full h-2.5 bg-slate-100 rounded-full overflow-hidden">
                      <div
                        className="h-full bg-amber-500 rounded-full transition-all duration-500"
                        style={{ width: `${Math.min(100, Math.max(0, proj.progress || 0))}%` }}
                      />
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-4 text-xs text-slate-500 pt-1">
                    <span className="inline-flex items-center gap-1">
                      <MapPin className="w-3.5 h-3.5 text-slate-400" />
                      {proj.address} — {proj.city}/{proj.state}
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <Calendar className="w-3.5 h-3.5 text-slate-400" />
                      Prazo: {formatDateBR(proj.start_date)} até {formatDateBR(proj.expected_end_date)}
                    </span>
                  </div>
                </div>

                {/* Linked Users Section */}
                <div className="pt-4 border-t border-slate-200 space-y-2.5">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold uppercase tracking-wider text-slate-600 flex items-center gap-1.5">
                      <Users className="w-3.5 h-3.5 text-amber-600" />
                      Usuários com Acesso a esta Obra ({(proj.assignedUsers || []).length})
                    </span>
                    {canLinkTeam && (
                      <button
                        onClick={() => setActiveTab('USERS_MATRIX')}
                        className="text-xs font-semibold text-amber-600 hover:text-amber-700 underline"
                      >
                        Gerenciar Permissões
                      </button>
                    )}
                  </div>

                  <div className="flex flex-wrap gap-1.5">
                    {(proj.assignedUsers || []).map((u) => (
                      <span
                        key={u.id}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs bg-slate-100 text-slate-800 border border-slate-200"
                      >
                        <span className="w-2 h-2 rounded-full bg-emerald-500" />
                        <span className="font-semibold">{u.name}</span>
                        <span className="text-[11px] text-slate-500">({u.role_in_project || u.role})</span>
                      </span>
                    ))}
                  </div>
                </div>
              </div>
    );
  };

  if (loading && !projects.length) return <div role="status">Carregando dados…</div>;

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 bg-white p-5 rounded-xl border border-slate-200 shadow-sm">
        <div>
          <div className="flex items-center gap-2.5">
            <div className="p-2 rounded-lg bg-amber-500/10 text-amber-600">
              <Building2 className="w-6 h-6" />
            </div>
            <h2 className="text-xl font-bold text-slate-900">6. Gestão de Obras</h2>
          </div>
          <p className="text-sm text-slate-500 mt-1">
            Cadastro das obras, avanço físico e equipe vinculada a cada obra. As contas de usuário ficam no Módulo 9 — Gestão de Contas.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-lg bg-slate-100 p-1 border border-slate-200">
            <button
              onClick={() => setActiveTab('PROJECTS')}
              className={`px-3.5 py-1.5 rounded-md text-xs font-bold transition ${
                activeTab === 'PROJECTS'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Obras ({projects.filter((p) => !isGroup(p)).length})
            </button>
            <button
              onClick={() => setActiveTab('USERS_MATRIX')}
              className={`px-3.5 py-1.5 rounded-md text-xs font-bold transition ${
                activeTab === 'USERS_MATRIX'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Equipe por Obra ({users.filter((u) => u.active !== 0).length})
            </button>
          </div>

          {isAdmin && groupableProjects.length >= 1 && (
            <button
              onClick={() => setShowWizard(true)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-amber-400 bg-amber-50 hover:bg-amber-100 text-amber-900 font-semibold text-xs transition"
              title="Criar uma obra principal e colocar obras existentes dentro dela"
            >
              <FolderTree className="w-4 h-4" />
              Organizar em obra principal
            </button>
          )}
          {canCreateProject && (
            <button
              onClick={() => openCreateProject('GROUP')}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 font-semibold text-xs transition"
            >
              <Plus className="w-4 h-4" />
              Nova obra principal
            </button>
          )}
          {canCreateProject && (
            <button
              onClick={() => openCreateProject('PROJECT')}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-amber-500 hover:bg-amber-600 text-slate-950 font-semibold text-xs shadow-sm transition"
            >
              <Plus className="w-4 h-4" />
              Nova Obra
            </button>
          )}
        </div>
      </div>

      {/* Permission Banner for Non-Admin */}
      {!allProjectsAccess && (
        <div className="bg-indigo-50 border border-indigo-200 rounded-xl p-4 flex items-start gap-3">
          <Lock className="w-5 h-5 text-indigo-600 shrink-0 mt-0.5" />
          <div className="text-xs text-indigo-900 leading-relaxed">
            <strong>Modo de Acesso Restrito por Obra Ativo:</strong> Você está autenticado como{' '}
            <strong>{currentUser.name}</strong> ({currentUser.role_info?.name || currentUser.role}). Você visualiza e opera
            exclusivamente nas <strong>{projects.length} obra(s)</strong> às quais foi vinculado.
          </div>
        </div>
      )}

      {deleteNotice && (
        <div className="p-3 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs font-medium flex items-center justify-between gap-2">
          <span>{deleteNotice}</span>
          <button onClick={() => setDeleteNotice('')} className="text-emerald-600 hover:text-emerald-900">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {loading ? (
        <div className="text-center py-12 bg-white rounded-xl border border-slate-200 text-slate-500">
          Carregando obras e vínculos de usuários...
        </div>
      ) : activeTab === 'PROJECTS' ? (
        /* TAB 1: PROJECTS CARDS + LINKED USERS */
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          {projectTree.groups.map((entry) =>
            entry.accessible ? renderGroupCard(entry) : entry.children.map((proj) => renderProjectCard(proj))
          )}
          {projectTree.standalone.map((proj) => renderProjectCard(proj))}
        </div>
      ) : (
        /* TAB 2: USER-PROJECT ACCESS MATRIX */
        <div className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden">
          <div className="p-5 border-b border-slate-200 bg-slate-50/60 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h3 className="text-base font-bold text-slate-900 flex items-center gap-2">
                <Shield className="w-5 h-5 text-amber-600" />
                Equipe por Obra
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                {canLinkTeam
                  ? 'Clique nas obras para vincular ou desvincular cada pessoa. O que cada uma pode fazer é definido pelo perfil de acesso.'
                  : 'Pessoas e obras às quais estão vinculadas.'}
              </p>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-bold uppercase tracking-wider text-slate-500">
                  <th className="py-3.5 px-4">Usuário / Credencial</th>
                  <th className="py-3.5 px-4">Perfil de Acesso</th>
                  <th className="py-3.5 px-4">Obras Vinculadas (Clique para Ativar/Desativar Vínculo)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 text-sm">
                {users.filter((u) => u.active !== 0).map((u) => {
                  const roleInfo = u.role_info || { name: u.role, color: '#475569' };
                  const fullAccess = u.role === 'ADMIN' || roleInfo.scope === 'ALL';
                  const userProjIds = (u.projects || []).map((p) => Number(p.id));
                  const isCurrent = Number(u.id) === Number(currentUser?.id);

                  return (
                    <tr key={u.id} className={isCurrent ? 'bg-amber-50/40' : 'hover:bg-slate-50'}>
                      <td className="py-4 px-4">
                        <div className="flex items-center gap-2">
                          <span className={`font-bold ${u.active === 0 ? 'text-slate-400 line-through' : 'text-slate-900'}`}>
                            {u.name}
                          </span>
                          {u.active === 0 && (
                            <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-rose-100 text-rose-700">
                              INATIVO
                            </span>
                          )}
                          {isCurrent && (
                            <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-500 text-slate-950">
                              VOCÊ
                            </span>
                          )}
                        </div>
                        <div className="text-xs text-slate-500 mt-0.5">
                          {u.email} {u.crea_cft ? `• ${u.crea_cft}` : ''}
                        </div>
                      </td>

                      <td className="py-4 px-4">
                        <span className="inline-block px-2.5 py-1 rounded-md text-xs font-bold text-white" style={{ background: roleInfo.color }}>
                          {roleInfo.name}
                        </span>
                      </td>

                      <td className="py-4 px-4">
                        {fullAccess ? (
                          <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-amber-800 bg-amber-50 px-3 py-1.5 rounded-lg border border-amber-200">
                            <Check className="w-4 h-4 text-amber-600" />
                            Acesso a Todas as Obras (definido pelo perfil)
                          </span>
                        ) : (
                          <div className="flex flex-wrap gap-2">
                            {matrixProjects.map((proj) => {
                              const assigned = userProjIds.includes(Number(proj.id));
                              const viaGroup = !assigned && proj.parent_id && userProjIds.includes(Number(proj.parent_id));
                              if (viaGroup) {
                                return (
                                  <span
                                    key={proj.id}
                                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold border bg-emerald-50/60 text-emerald-700 border-emerald-200 border-dashed"
                                    title={`Acesso pela obra principal ${proj.parent_code}`}
                                  >
                                    <Check className="w-3.5 h-3.5 text-emerald-500" />
                                    <span>
                                      {proj.code} — {proj.name} (pela principal)
                                    </span>
                                  </span>
                                );
                              }
                              return (
                                <button
                                  key={proj.id}
                                  type="button"
                                  disabled={!canLinkTeam}
                                  onClick={() => handleToggleUserProject(proj.id, u, assigned)}
                                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold border transition ${
                                    assigned
                                      ? 'bg-emerald-50 text-emerald-800 border-emerald-300 hover:bg-emerald-100'
                                      : 'bg-slate-50 text-slate-400 border-slate-200 hover:bg-slate-100 hover:text-slate-600'
                                  } ${!canLinkTeam ? 'cursor-default' : 'cursor-pointer'}`}
                                  title={
                                    canLinkTeam
                                      ? assigned
                                        ? 'Clique para remover acesso a esta obra'
                                        : 'Clique para conceder acesso a esta obra'
                                      : ''
                                  }
                                >
                                  {assigned ? (
                                    <Check className="w-3.5 h-3.5 text-emerald-600" />
                                  ) : (
                                    <X className="w-3.5 h-3.5 text-slate-300" />
                                  )}
                                  <span>
                                    {isGroup(proj) ? `${proj.code} — ${proj.name} (principal + sub-obras)` : `${proj.code} — ${proj.name}`}
                                  </span>
                                </button>
                              );
                            })}
                          </div>
                        )}
                      </td>

                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Modal: Excluir obra (somente Administrador) */}
      {deleteTarget && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-white rounded-2xl max-w-lg w-full p-6 shadow-xl border border-rose-200 my-8">
            <div className="flex items-start justify-between gap-3 pb-4 border-b border-slate-200">
              <div className="flex items-start gap-3">
                <div className="p-2 rounded-full bg-rose-100 text-rose-700">
                  <AlertTriangle className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-lg font-bold text-slate-900">Excluir obra</h3>
                  <p className="text-xs text-slate-600 mt-0.5">
                    <span className="font-mono font-bold">{deleteTarget.project.code}</span> — {deleteTarget.project.name}
                  </p>
                </div>
              </div>
              <button onClick={() => setDeleteTarget(null)} className="text-slate-400 hover:text-slate-600" disabled={deleting}>
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="mt-4 space-y-4 text-sm">
              <p className="p-3 rounded-lg bg-rose-50 border border-rose-200 text-rose-800 text-xs font-medium">
                Esta ação é permanente e não pode ser desfeita. A obra e todos os registros abaixo serão apagados,
                inclusive os arquivos de imagem no armazenamento. Se precisar guardar algo, faça o backup antes.
              </p>

              {!deleteTarget.summary && !deleteError && (
                <p className="text-xs text-slate-500">Levantando os registros da obra…</p>
              )}

              {deleteTarget.summary && (
                <ul className="grid grid-cols-2 gap-2 text-xs">
                  {[
                    ['Registros fotográficos', deleteTarget.summary.photos],
                    ['Ocorrências', deleteTarget.summary.occurrences],
                    ['Fotos de ocorrências', deleteTarget.summary.occurrence_photos],
                    ['RDOs', deleteTarget.summary.rdos],
                    ['Registros de pluviometria', deleteTarget.summary.pluviometry],
                    ['Vínculos de equipe', deleteTarget.summary.team_links]
                  ].map(([label, n]) => (
                    <li key={label} className="p-2.5 rounded-lg bg-slate-50 border border-slate-100 flex justify-between">
                      <span className="text-slate-600">{label}</span>
                      <strong className="text-slate-900">{n}</strong>
                    </li>
                  ))}
                  <li className="col-span-2 p-2.5 rounded-lg bg-slate-50 border border-slate-100 flex justify-between">
                    <span className="text-slate-600">Arquivos no armazenamento</span>
                    <strong className="text-slate-900">
                      {deleteTarget.summary.files} ({(deleteTarget.summary.files_bytes / (1024 * 1024)).toFixed(2)} MB)
                    </strong>
                  </li>
                  {(deleteTarget.summary.employees_unlinked > 0 || deleteTarget.summary.equipments_unlinked > 0) && (
                    <li className="col-span-2 text-slate-500">
                      {deleteTarget.summary.employees_unlinked} funcionário(s) e {deleteTarget.summary.equipments_unlinked}{' '}
                      equipamento(s) não são apagados: continuam cadastrados, apenas sem obra vinculada.
                    </li>
                  )}
                </ul>
              )}

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Para confirmar, digite o código da obra: <span className="font-mono">{deleteTarget.project.code}</span>
                </label>
                <input
                  type="text"
                  autoFocus
                  value={deleteCode}
                  onChange={(e) => setDeleteCode(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm font-mono uppercase"
                />
              </div>

              {deleteError && (
                <div className="p-3 rounded-lg bg-rose-50 border border-rose-200 text-rose-700 text-xs font-medium">
                  {deleteError}
                </div>
              )}

              <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
                <button
                  type="button"
                  onClick={() => setDeleteTarget(null)}
                  disabled={deleting}
                  className="px-4 py-2 rounded-lg border border-slate-300 text-slate-700 text-sm font-medium hover:bg-slate-50"
                >
                  Cancelar
                </button>
                <button
                  type="button"
                  onClick={handleDeleteProject}
                  disabled={
                    deleting ||
                    deleteCode.trim().toUpperCase() !== String(deleteTarget.project.code).trim().toUpperCase()
                  }
                  className="px-5 py-2 rounded-lg bg-rose-600 hover:bg-rose-700 text-white font-semibold text-sm shadow-sm disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  {deleting ? 'Excluindo…' : 'Excluir obra definitivamente'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Modal: Create / Edit Project */}
      {showProjectModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-white rounded-2xl max-w-2xl w-full p-6 shadow-xl border border-slate-200 my-8">
            <div className="flex items-center justify-between pb-4 border-b border-slate-200">
              <h3 className="text-lg font-bold text-slate-900">
                {projectForm.is_group
                  ? editingProject
                    ? 'Editar obra principal'
                    : 'Nova obra principal'
                  : formParent
                    ? editingProject
                      ? 'Editar sub-obra'
                      : `Nova sub-obra em ${formParent.code}`
                    : editingProject
                      ? 'Editar Dados da Obra'
                      : 'Cadastrar Nova Obra'}
              </h3>
              <button onClick={() => setShowProjectModal(false)} className="text-slate-400 hover:text-slate-600">
                <X className="w-5 h-5" />
              </button>
            </div>

            {error && (
              <div className="mt-4 p-3 rounded-lg bg-rose-50 border border-rose-200 text-rose-700 text-xs font-medium">
                {error}
              </div>
            )}

            <form onSubmit={handleSaveProject} className="mt-4 space-y-4">
              {projectForm.is_group ? (
                <p className="p-3 rounded-lg bg-amber-50 border border-amber-200 text-amber-900 text-xs">
                  A obra principal só agrupa: RDO, fotos, ocorrências, chuva, funcionários e equipamentos são lançados nas
                  sub-obras. Orçamento e avanço físico da principal são calculados a partir das sub-obras. Cliente e local
                  valem para as sub-obras que usam os dados da principal.
                </p>
              ) : (
                (groupOptions.length > 0 || formParent) && (
                  <div className="p-3 rounded-lg border border-slate-200 bg-slate-50 space-y-2">
                    <label className="block text-xs font-semibold text-slate-700">Obra principal</label>
                    <select
                      value={projectForm.parent_id}
                      onChange={(e) => setProjectForm({ ...projectForm, parent_id: e.target.value })}
                      className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm bg-white"
                    >
                      <option value="">Nenhuma (obra independente)</option>
                      {groupOptions.map((g) => (
                        <option key={g.id} value={String(g.id)}>
                          {g.code} — {g.name}
                        </option>
                      ))}
                    </select>
                    {formParent && (
                      <label className="flex items-start gap-2 text-xs text-slate-700">
                        <input
                          type="checkbox"
                          checked={Boolean(projectForm.inherit_info)}
                          onChange={(e) => setProjectForm({ ...projectForm, inherit_info: e.target.checked })}
                          className="mt-0.5"
                        />
                        <span>
                          <strong>Usar cliente e local da obra principal</strong>
                          <span className="text-slate-500">
                            {' '}
                            · {formParent.client} · {formParent.city}/{formParent.state}. Mudou na principal, muda aqui.
                          </span>
                        </span>
                      </label>
                    )}
                    {formParent && (
                      <p className="text-[11px] text-slate-500">
                        Quem tem acesso a {formParent.code} também vê esta sub-obra. O RDO, as fotos e os relatórios continuam
                        sendo desta sub-obra, com o código dela.
                      </p>
                    )}
                  </div>
                )
              )}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Código da Obra *</label>
                  <input
                    type="text"
                    required
                    value={projectForm.code}
                    onChange={(e) => setProjectForm({ ...projectForm, code: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm font-mono uppercase"
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Nome do Empreendimento / Obra *</label>
                  <input
                    type="text"
                    required
                    placeholder="Ex: Edifício Comercial Paulista Corporate"
                    value={projectForm.name}
                    onChange={(e) => setProjectForm({ ...projectForm, name: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Cliente / Contratante *</label>
                  <input
                    type="text"
                    required
                    value={infoValue('client')}
                    disabled={inheritsInfo}
                    onChange={(e) => setProjectForm({ ...projectForm, client: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm disabled:bg-slate-100 disabled:text-slate-500"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Status da Obra</label>
                  <select
                    value={projectForm.status}
                    onChange={(e) => setProjectForm({ ...projectForm, status: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm bg-white"
                  >
                    <option value="PLANEJAMENTO">Em Planejamento</option>
                    <option value="EM_ANDAMENTO">Em Execução</option>
                    <option value="PAUSADA">Paralisada / Pausada</option>
                    <option value="CONCLUIDA">Concluída</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-4 gap-4">
                <div className="sm:col-span-2">
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Endereço do Canteiro *</label>
                  <input
                    type="text"
                    required
                    value={infoValue('address')}
                    disabled={inheritsInfo}
                    onChange={(e) => setProjectForm({ ...projectForm, address: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm disabled:bg-slate-100 disabled:text-slate-500"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Cidade *</label>
                  <input
                    type="text"
                    required
                    value={infoValue('city')}
                    disabled={inheritsInfo}
                    onChange={(e) => setProjectForm({ ...projectForm, city: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm disabled:bg-slate-100 disabled:text-slate-500"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">UF *</label>
                  <input
                    type="text"
                    maxLength={2}
                    required
                    value={infoValue('state')}
                    disabled={inheritsInfo}
                    onChange={(e) => setProjectForm({ ...projectForm, state: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm disabled:bg-slate-100 disabled:text-slate-500 uppercase"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-4 gap-4">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Data de Início</label>
                  <input
                    type="date"
                    value={projectForm.start_date}
                    onChange={(e) => setProjectForm({ ...projectForm, start_date: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Previsão Término</label>
                  <input
                    type="date"
                    value={projectForm.expected_end_date}
                    onChange={(e) => setProjectForm({ ...projectForm, expected_end_date: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm"
                  />
                </div>
                <div className={projectForm.is_group ? 'hidden' : ''}>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Avanço Físico (%)</label>
                  <input
                    type="number"
                    min="0"
                    max="100"
                    value={projectForm.progress}
                    onChange={(e) => setProjectForm({ ...projectForm, progress: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm"
                  />
                </div>
                <div className={projectForm.is_group ? 'hidden' : ''}>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Área (m²)</label>
                  <input
                    type="number"
                    value={projectForm.area_m2}
                    onChange={(e) => setProjectForm({ ...projectForm, area_m2: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm"
                  />
                </div>
              </div>

              <div className={projectForm.is_group ? 'hidden' : ''}>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Orçamento Total Previsto (R$)</label>
                <input
                  type="number"
                  step="1000"
                  value={projectForm.budget}
                  onChange={(e) => setProjectForm({ ...projectForm, budget: e.target.value })}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Escopo / Memorial Resumido</label>
                <textarea
                  rows={2}
                  value={projectForm.description}
                  onChange={(e) => setProjectForm({ ...projectForm, description: e.target.value })}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm"
                />
              </div>

              {!editingProject && (
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                    Vincular Usuários Responsáveis a esta Obra:
                  </label>
                  <div className="flex flex-wrap gap-2">
                    {users
                      .filter((u) => u.role !== 'ADMIN')
                      .map((u) => {
                        const checked = projectForm.assignedUserIds.includes(u.id);
                        return (
                          <button
                            key={u.id}
                            type="button"
                            onClick={() => {
                              const next = checked
                                ? projectForm.assignedUserIds.filter((id) => id !== u.id)
                                : [...projectForm.assignedUserIds, u.id];
                              setProjectForm({ ...projectForm, assignedUserIds: next });
                            }}
                            className={`px-3 py-1.5 rounded-lg text-xs font-semibold border transition ${
                              checked
                                ? 'bg-amber-500 text-slate-950 border-amber-500'
                                : 'bg-slate-50 text-slate-700 border-slate-300'
                            }`}
                          >
                            {u.name} ({u.role})
                          </button>
                        );
                      })}
                  </div>
                </div>
              )}

              <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
                <button
                  type="button"
                  onClick={() => setShowProjectModal(false)}
                  className="px-4 py-2 rounded-lg border border-slate-300 text-slate-700 text-sm font-medium hover:bg-slate-50"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  className="px-5 py-2 rounded-lg bg-amber-500 hover:bg-amber-600 text-slate-950 font-semibold text-sm shadow-sm"
                >
                  {editingProject
                    ? 'Salvar Alterações'
                    : projectForm.is_group
                      ? 'Criar obra principal'
                      : formParent
                        ? 'Criar sub-obra'
                        : 'Cadastrar Obra'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {showWizard && (
        <GroupProjectsWizard
          projects={groupableProjects}
          users={users}
          onClose={() => setShowWizard(false)}
          onDone={async () => {
            setShowWizard(false);
            await loadData();
            if (onProjectsUpdated) onProjectsUpdated();
          }}
        />
      )}
    </div>
  );
}

