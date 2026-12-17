import React, { useState, useEffect } from 'react';
import {
  Wrench,
  Plus,
  Edit3,
  Trash2,
  Building2,
  X,
  CheckCircle2,
  AlertCircle,
  Settings,
  Truck,
  History
} from 'lucide-react';
import { apiRequest, can, formatCurrency, formatDateBR } from '../api';
import SpreadsheetActions from './SpreadsheetImport';
import ResourceMovementsModal from './ResourceMovementsModal';
import ResourceMonthReport from './ResourceMonthReport';
import { useEquipmentParams, badgeClass, shortLabel } from '../lib/equipmentParams';

export default function EquipmentsView({ projects, treeProjects, selectedProjectId, currentUser, onRefreshDashboard }) {
  const canCreate = can(currentUser, 'EQUIPMENTS', 'create');
  const canEdit = can(currentUser, 'EQUIPMENTS', 'edit');
  const canDelete = can(currentUser, 'EQUIPMENTS', 'delete');
  const todayIso = new Date().toISOString().slice(0, 10);
  const plus15Iso = new Date(Date.now() + 15 * 86400000).toISOString().slice(0, 10);
  const [equipments, setEquipments] = useState([]);
  const [loading, setLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('ALL');
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [showModal, setShowModal] = useState(false);
  const [editingItem, setEditingItem] = useState(null);
  const [error, setError] = useState('');
  // Histórico de movimentações (mobilização, transferência, empréstimo, manutenção...) do equipamento escolhido
  const [movementsFor, setMovementsFor] = useState(null);
  // Categorias e status vêm de Configurações > Campos de Equipamentos
  const { categories, statuses, reload: reloadParams } = useEquipmentParams();
  const statusByCode = Object.fromEntries(statuses.map((s) => [s.code, s]));
  const behaviorOf = (code) => (statusByCode[code] || {}).behavior || '';

  const initialForm = {
    code: '',
    name: '',
    category: 'PESADO',
    brand: '',
    model: '',
    serial_number: '',
    ownership: 'PROPRIO',
    supplier: 'Patrimônio Axis',
    daily_cost: 150,
    status: 'OPERACIONAL',
    last_maintenance: new Date().toISOString().slice(0, 10),
    next_maintenance: '2026-12-15',
    project_id: selectedProjectId !== 'ALL' ? selectedProjectId : (projects[0]?.id || ''),
    mobilized_at: new Date().toISOString().slice(0, 10),
    demobilized_at: '',
    notes: ''
  };

  const [form, setForm] = useState(initialForm);

  const loadEquipments = async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (selectedProjectId && selectedProjectId !== 'ALL') params.set('projectId', selectedProjectId);
      const data = await apiRequest(`/api/equipments?${params.toString()}`);
      setEquipments(data);
    } catch (err) {
      console.error(err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadEquipments();
  }, [selectedProjectId]);

  const openCreateModal = () => {
    setEditingItem(null);
    setError('');
    setForm({
      ...initialForm,
      code: `EQP-00${equipments.length + 8}`,
      // Começa na primeira categoria da lista e no primeiro status que conta como em operação
      category: categories.some((c) => c.code === initialForm.category) ? initialForm.category : categories[0]?.code || '',
      status: statusByCode[initialForm.status] ? initialForm.status : (statuses.find((st) => st.behavior === 'OPERACAO') || statuses[0] || {}).code || '',
      project_id: selectedProjectId !== 'ALL' ? selectedProjectId : (projects[0]?.id || '')
    });
    setShowModal(true);
  };

  const openEditModal = (eq) => {
    setEditingItem(eq);
    setError('');
    setForm({
      code: eq.code,
      name: eq.name,
      category: eq.category,
      brand: eq.brand || '',
      model: eq.model || '',
      serial_number: eq.serial_number || '',
      ownership: eq.ownership || 'PROPRIO',
      supplier: eq.supplier || '',
      daily_cost: eq.daily_cost || 0,
      status: eq.status || 'OPERACIONAL',
      last_maintenance: eq.last_maintenance || '',
      next_maintenance: eq.next_maintenance || '',
      project_id: eq.project_id || '',
      mobilized_at: eq.mobilized_at || '',
      demobilized_at: eq.demobilized_at || '',
      notes: eq.notes || '',
      movement_date: new Date().toISOString().slice(0, 10),
      movement_notes: ''
    });
    setShowModal(true);
  };

  // Mudança de obra ou de situação (em operação x manutenção) num cadastro existente vira movimentação
  // com data, para não perder o histórico.
  const projectChanged = Boolean(editingItem && editingItem.project_id && String(form.project_id || '') !== String(editingItem.project_id));
  const isStopped = (code) => ['MANUTENCAO', 'INDISPONIVEL'].includes(behaviorOf(code));
  const situationChanged = Boolean(editingItem && isStopped(editingItem.status) !== isStopped(form.status));
  const datesFromMovements = Boolean(editingItem && editingItem.movement_count > 0 && !projectChanged);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');
    if (form.mobilized_at && form.demobilized_at && form.demobilized_at < form.mobilized_at) {
      setError('A desmobilização não pode ser antes da mobilização.');
      return;
    }
    try {
      if (editingItem) {
        await apiRequest(`/api/equipments/${editingItem.id}`, {
          method: 'PUT',
          body: JSON.stringify(form)
        });
      } else {
        await apiRequest('/api/equipments', {
          method: 'POST',
          body: JSON.stringify(form)
        });
      }
      setShowModal(false);
      await loadEquipments();
      if (onRefreshDashboard) onRefreshDashboard();
    } catch (err) {
      setError(err.message);
    }
  };

  const handleDelete = async (id) => {
    if (!window.confirm('Deseja excluir este equipamento do sistema?')) return;
    try {
      await apiRequest(`/api/equipments/${id}`, { method: 'DELETE' });
      await loadEquipments();
      if (onRefreshDashboard) onRefreshDashboard();
    } catch (err) {
      alert(err.message);
    }
  };

  const filtered = equipments.filter((eq) => {
    if (categoryFilter !== 'ALL' && eq.category !== categoryFilter) return false;
    if (statusFilter !== 'ALL' && eq.status !== statusFilter) return false;
    if (!searchQuery.trim()) return true;
    const q = searchQuery.toLowerCase();
    return (
      eq.code?.toLowerCase().includes(q) ||
      eq.name?.toLowerCase().includes(q) ||
      eq.brand?.toLowerCase().includes(q) ||
      eq.model?.toLowerCase().includes(q) ||
      eq.supplier?.toLowerCase().includes(q)
    );
  });

  const operationalCount = filtered.filter((e) => behaviorOf(e.status) === 'OPERACAO').length;
  const maintenanceCount = filtered.filter((e) => behaviorOf(e.status) === 'MANUTENCAO').length;
  const rentedCount = filtered.filter((e) => e.ownership === 'LOCADO').length;
  const totalDailyCost = filtered
    .filter((e) => behaviorOf(e.status) === 'OPERACAO' || e.ownership === 'LOCADO')
    .reduce((acc, cur) => acc + (Number(cur.daily_cost) || 0), 0);
  // Sem permissão de ver custos o servidor envia null: mostra "—"
  const totalDailyCostHidden = filtered.some((e) => e.daily_cost === null);

  const getCategoryLabel = (val) => shortLabel(categories.find((c) => c.code === val)?.label) || val;

  if (loading && !equipments.length) return <div role="status">Carregando dados…</div>;

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 bg-white p-5 rounded-xl border border-slate-200 shadow-sm">
        <div>
          <div className="flex items-center gap-2.5">
            <div className="p-2 rounded-lg bg-cyan-500/10 text-cyan-600">
              <Wrench className="w-6 h-6" />
            </div>
            <h2 className="text-xl font-bold text-slate-900">5. Cadastro de Equipamentos e Maquinário</h2>
          </div>
          <p className="text-sm text-slate-500 mt-1">
            Controle patrimonial e de locação de máquinas pesadas, gruas, betoneiras, manutenção preventiva e alocação em obras.
          </p>
        </div>

        <div className="flex flex-wrap items-center md:justify-end gap-2 md:max-w-[620px]">
          <ResourceMonthReport kind="EQUIPMENT" projects={treeProjects || projects} selectedProjectId={selectedProjectId} />
          <SpreadsheetActions
            resource="equipments"
            projects={projects}
            selectedProjectId={selectedProjectId}
            onImported={() => {
              loadEquipments();
              reloadParams();
              if (onRefreshDashboard) onRefreshDashboard();
            }}
          />
          {canCreate && (
            <button
              onClick={openCreateModal}
              className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-amber-500 hover:bg-amber-600 text-slate-950 font-semibold text-sm shadow-sm transition"
            >
              <Plus className="w-4 h-4" />
              Cadastrar Equipamento
            </button>
          )}
        </div>
      </div>

      {/* KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white p-4 rounded-xl border border-slate-200 shadow-sm flex items-center justify-between">
          <div>
            <p className="text-xs font-medium text-slate-500">Total de Equipamentos</p>
            <p className="text-2xl font-bold text-slate-900 mt-0.5">{filtered.length}</p>
          </div>
          <div className="p-2.5 rounded-lg bg-slate-100 text-slate-700">
            <Truck className="w-5 h-5" />
          </div>
        </div>
        <div className="bg-white p-4 rounded-xl border border-slate-200 shadow-sm flex items-center justify-between">
          <div>
            <p className="text-xs font-medium text-slate-500">Em Operação</p>
            <p className="text-2xl font-bold text-emerald-600 mt-0.5">{operationalCount}</p>
          </div>
          <div className="p-2.5 rounded-lg bg-emerald-50 text-emerald-600">
            <CheckCircle2 className="w-5 h-5" />
          </div>
        </div>
        <div className="bg-white p-4 rounded-xl border border-slate-200 shadow-sm flex items-center justify-between">
          <div>
            <p className="text-xs font-medium text-slate-500">Em Manutenção / Locados</p>
            <p className="text-2xl font-bold text-amber-600 mt-0.5">
              {maintenanceCount} <span className="text-sm font-normal text-slate-400">/</span> {rentedCount} locados
            </p>
          </div>
          <div className="p-2.5 rounded-lg bg-amber-50 text-amber-600">
            <Settings className="w-5 h-5" />
          </div>
        </div>
        <div className="bg-white p-4 rounded-xl border border-slate-200 shadow-sm flex items-center justify-between">
          <div>
            <p className="text-xs font-medium text-slate-500">Custo Diário do Parque</p>
            <p className="text-xl font-bold text-slate-900 mt-0.5">{formatCurrency(totalDailyCostHidden ? null : totalDailyCost)}</p>
          </div>
          <div className="p-2.5 rounded-lg bg-cyan-50 text-cyan-600">
            <AlertCircle className="w-5 h-5" />
          </div>
        </div>
      </div>

      {/* Filters */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-3 bg-white p-4 rounded-xl border border-slate-200 shadow-sm">
        <input
          type="text"
          placeholder="Buscar por TAG/Código, nome, marca, modelo ou locadora..."
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          className="px-3.5 py-2 rounded-lg border border-slate-300 text-sm outline-none focus:ring-2 focus:ring-amber-500"
        />
        <select
          value={categoryFilter}
          onChange={(e) => setCategoryFilter(e.target.value)}
          className="px-3 py-2 rounded-lg border border-slate-300 text-sm bg-white outline-none focus:ring-2 focus:ring-amber-500"
        >
          <option value="ALL">Todas as Categorias</option>
          {categories.map((c) => (
            <option key={c.code} value={c.code}>
              {c.label}
            </option>
          ))}
        </select>
        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          className="px-3 py-2 rounded-lg border border-slate-300 text-sm bg-white outline-none focus:ring-2 focus:ring-amber-500"
        >
          <option value="ALL">Todos os Status Operacionais</option>
          {statuses.map((st) => (
            <option key={st.code} value={st.code}>
              {st.label}
            </option>
          ))}
        </select>
      </div>

      {/* Table */}
      <div className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden">
        {loading ? (
          <div className="text-center py-12 text-slate-500">Carregando parque de equipamentos...</div>
        ) : filtered.length === 0 ? (
          <div className="text-center py-14 p-6">
            <Wrench className="w-12 h-12 text-slate-300 mx-auto mb-3" />
            <h3 className="text-base font-semibold text-slate-800">Nenhum equipamento encontrado</h3>
            <p className="text-sm text-slate-500 mt-1">
              Cadastre novos equipamentos ou ajuste os filtros selecionados. Para cadastrar vários de uma vez, use <strong>Baixar modelo</strong>, preencha a planilha e clique em <strong>Importar</strong>.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="table-cards w-full text-left border-collapse">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-bold uppercase tracking-wider text-slate-500">
                  <th className="py-3.5 px-4">TAG / Equipamento</th>
                  <th className="py-3.5 px-4">Marca / Modelo / Série</th>
                  <th className="py-3.5 px-4">Propriedade / Locadora</th>
                  <th className="py-3.5 px-4">Obra Alocada</th>
                  <th className="py-3.5 px-4">Manutenção Preventiva</th>
                  <th className="py-3.5 px-4">Custo/Dia</th>
                  <th className="py-3.5 px-4">Status</th>
                  <th className="py-3.5 px-4 text-right">Ações</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 text-sm">
                {filtered.map((eq) => {
                  const stParam = statusByCode[eq.status];
                  const st = { label: stParam ? stParam.label : eq.status, badge: badgeClass(stParam && stParam.color) };
                  const blocked = behaviorOf(eq.status) === 'INDISPONIVEL';
                  return (
                    <tr key={eq.id} className="hover:bg-slate-50/80 transition">
                      <td className="py-3.5 px-4">
                        <div className="flex items-center gap-2">
                          <span className="px-2 py-0.5 rounded bg-slate-900 text-amber-400 font-mono text-xs font-bold">
                            {eq.code}
                          </span>
                          <span className="font-bold text-slate-900">{eq.name}</span>
                        </div>
                        <div className="text-xs text-slate-500 mt-0.5">{getCategoryLabel(eq.category)}</div>
                        {eq.notes && <div className="text-[11px] text-slate-400 mt-0.5 line-clamp-1">{eq.notes}</div>}
                      </td>

                      <td data-label="Marca / Modelo / Série" className="py-3.5 px-4">
                        <div className="font-medium text-slate-800">
                          {eq.brand || '—'} {eq.model ? `• ${eq.model}` : ''}
                        </div>
                        {eq.serial_number && (
                          <div className="text-xs text-slate-400 font-mono">S/N: {eq.serial_number}</div>
                        )}
                      </td>

                      <td data-label="Propriedade / Locadora" className="py-3.5 px-4">
                        <span
                          className={`inline-block px-2 py-0.5 rounded text-[11px] font-bold ${
                            eq.ownership === 'LOCADO'
                              ? 'bg-purple-100 text-purple-800'
                              : 'bg-slate-100 text-slate-700'
                          }`}
                        >
                          {eq.ownership === 'LOCADO' ? 'LOCADO' : 'PRÓPRIO'}
                        </span>
                        <div className="text-xs text-slate-500 mt-0.5">{eq.supplier || 'Patrimônio Axis'}</div>
                      </td>

                      <td data-label="Obra alocada" className="py-3.5 px-4">
                        {eq.project_name ? (
                          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-semibold bg-amber-50 text-amber-800 border border-amber-200">
                            <Building2 className="w-3.5 h-3.5" />
                            {eq.project_code} — {eq.project_name}
                          </span>
                        ) : (
                          <span className="text-xs text-slate-400 italic">Pátio Central</span>
                        )}
                        {eq.mobilized_at && (
                          <div className="text-[11px] text-slate-500 mt-0.5">
                            Desde {formatDateBR(eq.mobilized_at)}
                            {eq.demobilized_at ? ` até ${formatDateBR(eq.demobilized_at)}` : ''}
                          </div>
                        )}
                        {eq.history_incomplete && (
                          <div className="text-[10px] font-semibold text-amber-700 mt-0.5" title="Sem data de mobilização registrada: registre em Movimentações">
                            Histórico incompleto
                          </div>
                        )}
                      </td>

                      <td data-label="Manutenção preventiva" className="py-3.5 px-4 text-xs">
                        <div className="text-slate-600">Última: {formatDateBR(eq.last_maintenance)}</div>
                        <div
                          className={`font-semibold mt-0.5 ${
                            !blocked && eq.next_maintenance && eq.next_maintenance < todayIso
                              ? 'text-rose-700'
                              : !blocked && eq.next_maintenance && eq.next_maintenance <= plus15Iso
                              ? 'text-amber-700'
                              : 'text-slate-800'
                          }`}
                        >
                          Próxima: {formatDateBR(eq.next_maintenance)}
                          {!blocked && eq.next_maintenance && eq.next_maintenance < todayIso && ' (Atrasada)'}
                          {!blocked && eq.next_maintenance && eq.next_maintenance >= todayIso && eq.next_maintenance <= plus15Iso && ' (Próxima)'}
                        </div>
                      </td>

                      <td data-label="Custo/dia" className="py-3.5 px-4 font-semibold text-slate-800">{formatCurrency(eq.daily_cost)}</td>

                      <td data-label="Status" className="py-3.5 px-4">
                        <span className={`inline-block px-2.5 py-0.5 rounded-full text-xs font-bold border ${st.badge}`}>
                          {st.label}
                        </span>
                      </td>

                      <td className="py-3.5 px-4 text-right">
                        <div className="inline-flex items-center gap-1">
                          <button
                            onClick={() => setMovementsFor(eq)}
                            className="p-1.5 text-slate-500 hover:text-sky-700 hover:bg-sky-50 rounded-lg transition"
                            title="Movimentações (mobilização, transferência, empréstimo, manutenção)"
                            aria-label={`Movimentações de ${eq.code}`}
                          >
                            <History className="w-4 h-4" />
                          </button>
                          {canEdit && (
                            <button
                              onClick={() => openEditModal(eq)}
                              className="p-1.5 text-slate-500 hover:text-slate-900 hover:bg-slate-100 rounded-lg transition"
                              title="Editar equipamento"
                            >
                              <Edit3 className="w-4 h-4" />
                            </button>
                          )}
                          {canDelete && (
                            <button
                              onClick={() => handleDelete(eq.id)}
                              className="p-1.5 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-lg transition"
                              title="Excluir equipamento"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Modal */}
      {showModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-white rounded-2xl max-w-2xl w-full p-6 shadow-xl border border-slate-200 my-8">
            <div className="flex items-center justify-between pb-4 border-b border-slate-200">
              <h3 className="text-lg font-bold text-slate-900">
                {editingItem ? 'Editar Equipamento' : 'Cadastrar Novo Equipamento'}
              </h3>
              <button onClick={() => setShowModal(false)} className="text-slate-400 hover:text-slate-600">
                <X className="w-5 h-5" />
              </button>
            </div>

            {error && (
              <div className="mt-4 p-3 rounded-lg bg-rose-50 border border-rose-200 text-rose-700 text-xs font-medium">
                {error}
              </div>
            )}

            <form onSubmit={handleSubmit} className="mt-4 space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Código / TAG *</label>
                  <input
                    type="text"
                    required
                    placeholder="EQP-008"
                    value={form.code}
                    onChange={(e) => setForm({ ...form, code: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm font-mono uppercase"
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Nome / Descrição do Equipamento *</label>
                  <input
                    type="text"
                    required
                    placeholder="Ex: Retroescavadeira 4x4 ou Gerador Diesel 150 kVA"
                    value={form.name}
                    onChange={(e) => setForm({ ...form, name: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Categoria *</label>
                  <select
                    value={form.category}
                    onChange={(e) => setForm({ ...form, category: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm bg-white"
                  >
                    {categories.map((c) => (
                      <option key={c.code} value={c.code}>
                        {c.label}
                      </option>
                    ))}
                    {form.category && !categories.some((c) => c.code === form.category) && (
                      <option value={form.category}>{form.category}</option>
                    )}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Obra Alocada *</label>
                  <select
                    required
                    value={form.project_id}
                    onChange={(e) => setForm({ ...form, project_id: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm bg-white"
                  >
                    <option value="">Selecione a obra...</option>
                    {projects.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.code} — {p.name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Fabricante / Marca</label>
                  <input
                    type="text"
                    placeholder="Ex: Caterpillar, Bosch..."
                    value={form.brand}
                    onChange={(e) => setForm({ ...form, brand: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Modelo</label>
                  <input
                    type="text"
                    placeholder="Ex: 416F2"
                    value={form.model}
                    onChange={(e) => setForm({ ...form, model: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Nº de Série</label>
                  <input
                    type="text"
                    placeholder="S/N"
                    value={form.serial_number}
                    onChange={(e) => setForm({ ...form, serial_number: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Propriedade</label>
                  <select
                    value={form.ownership}
                    onChange={(e) => setForm({ ...form, ownership: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm bg-white"
                  >
                    <option value="PROPRIO">Patrimônio Próprio</option>
                    <option value="LOCADO">Equipamento Locado</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Fornecedor / Locadora</label>
                  <input
                    type="text"
                    placeholder="Nome da locadora"
                    value={form.supplier}
                    onChange={(e) => setForm({ ...form, supplier: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Custo Diário (R$)</label>
                  <input
                    type="number"
                    step="0.01"
                    value={form.daily_cost}
                    onChange={(e) => setForm({ ...form, daily_cost: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Status Atual</label>
                  <select
                    value={form.status}
                    onChange={(e) => setForm({ ...form, status: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm bg-white"
                  >
                    {statuses.map((st) => (
                      <option key={st.code} value={st.code}>
                        {st.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Última Manutenção</label>
                  <input
                    type="date"
                    value={form.last_maintenance}
                    onChange={(e) => setForm({ ...form, last_maintenance: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Próxima Preventiva</label>
                  <input
                    type="date"
                    value={form.next_maintenance}
                    onChange={(e) => setForm({ ...form, next_maintenance: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm"
                  />
                </div>
              </div>

              {(projectChanged || situationChanged) && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 p-3 rounded-lg bg-sky-50 border border-sky-200">
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">
                      {projectChanged ? 'Data da transferência *' : 'Data da mudança de situação *'}
                    </label>
                    <input
                      type="date"
                      required
                      value={form.movement_date}
                      onChange={(e) => setForm({ ...form, movement_date: e.target.value })}
                      className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm bg-white"
                    />
                    <p className="text-[11px] text-slate-500 mt-1">
                      {projectChanged
                        ? 'Primeiro dia na nova obra. A obra anterior fica no histórico até o dia anterior.'
                        : 'Primeiro dia na nova situação. A manutenção não tira o equipamento da obra, só o deixa indisponível.'}
                    </p>
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">Motivo / observação</label>
                    <input
                      type="text"
                      value={form.movement_notes}
                      onChange={(e) => setForm({ ...form, movement_notes: e.target.value })}
                      className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm bg-white"
                    />
                  </div>
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Mobilizado na obra em</label>
                  <input
                    type="date"
                    disabled={datesFromMovements}
                    value={form.mobilized_at}
                    onChange={(e) => setForm({ ...form, mobilized_at: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Desmobilizado em</label>
                  <input
                    type="date"
                    min={form.mobilized_at || undefined}
                    disabled={datesFromMovements && Boolean(editingItem?.demobilized_at)}
                    value={form.demobilized_at}
                    onChange={(e) => setForm({ ...form, demobilized_at: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm"
                  />
                </div>
                <p className="sm:col-span-2 text-[11px] text-slate-500 -mt-2">
                  O RDO conta o equipamento em atividade nos dias entre a mobilização e a desmobilização (último dia na obra). Deixe a
                  desmobilização em branco enquanto ele estiver na obra.
                  {datesFromMovements
                    ? ' As datas deste cadastro vêm das movimentações: para corrigir, use o botão Movimentações na lista.'
                    : ''}
                </p>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Observações Técnicas / Laudo NR-12</label>
                <input
                  type="text"
                  placeholder="Observações sobre estado de conservação, horímetro ou manutenção..."
                  value={form.notes}
                  onChange={(e) => setForm({ ...form, notes: e.target.value })}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm"
                />
              </div>

              <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
                <button
                  type="button"
                  onClick={() => setShowModal(false)}
                  className="px-4 py-2 rounded-lg border border-slate-300 text-slate-700 text-sm font-medium hover:bg-slate-50"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  className="px-5 py-2 rounded-lg bg-amber-500 hover:bg-amber-600 text-slate-950 font-semibold text-sm shadow-sm"
                >
                  {editingItem ? 'Salvar Alterações' : 'Cadastrar Equipamento'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
      <ResourceMovementsModal
        isOpen={Boolean(movementsFor)}
        onClose={() => setMovementsFor(null)}
        resourceType="EQUIPMENT"
        resource={movementsFor}
        projects={projects}
        statuses={statuses}
        canEdit={canEdit}
        onChanged={() => {
          loadEquipments();
          if (onRefreshDashboard) onRefreshDashboard();
        }}
      />
    </div>
  );
}

