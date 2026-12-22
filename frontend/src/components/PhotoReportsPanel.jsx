import React, { useEffect, useState } from 'react';
import { ClipboardList, FileText, Pencil, Plus, Printer, Trash2, X } from 'lucide-react';
import { apiRequest, formatDateBR } from '../api';

// Lista dos relatórios fotográficos criados (cada um com suas fotos e o RDO vinculado).
export default function PhotoReportsPanel({ projectId, canEdit, canExport, reloadKey = 0, onClose, onNew, onEdit, onOpen }) {
  const [reports, setReports] = useState(null);
  const [error, setError] = useState('');
  const [busyId, setBusyId] = useState(null);

  useEffect(() => {
    let alive = true;
    const qs = projectId && projectId !== 'ALL' ? `?projectId=${encodeURIComponent(projectId)}` : '';
    setError('');
    apiRequest(`/api/photos/reports${qs}`)
      .then((rows) => alive && setReports(Array.isArray(rows) ? rows : []))
      .catch((err) => alive && (setError(err.message), setReports([])));
    return () => {
      alive = false;
    };
  }, [projectId, reloadKey]);

  const remove = async (r) => {
    if (!window.confirm(`Excluir o relatório "${r.title}"? As fotos continuam na galeria.`)) return;
    setBusyId(r.id);
    try {
      await apiRequest(`/api/photos/reports/${r.id}`, { method: 'DELETE' });
      setReports((prev) => prev.filter((x) => x.id !== r.id));
    } catch (err) {
      setError(err.message);
    } finally {
      setBusyId(null);
    }
  };

  const iconBtn = 'inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border text-xs font-bold disabled:opacity-40';

  return (
    <div className="fixed inset-0 z-[55] bg-slate-950/70 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4" onClick={onClose}>
      <div
        className="bg-white rounded-2xl max-w-3xl w-full max-h-[90vh] flex flex-col shadow-2xl border border-slate-200"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-label="Relatórios fotográficos"
      >
        <div className="p-4 sm:p-5 border-b border-slate-200 flex items-start justify-between gap-3">
          <div>
            <h3 className="text-base font-bold text-slate-900 inline-flex items-center gap-2">
              <FileText className="w-5 h-5 text-indigo-600" />
              Relatórios fotográficos
            </h3>
            <p className="text-xs text-slate-500">
              Só as fotos escolhidas nos relatórios vão para o RDO (o laudo, ou o título sem laudo, vira serviço na folha do dia de cada foto). O relatório do mês (fotos com ★) continua no botão Relatório Fotográfico.
            </p>
          </div>
          <div className="flex items-center gap-2">
            {canEdit && (
              <button type="button" onClick={onNew} className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold">
                <Plus className="w-4 h-4" />
                Novo relatório
              </button>
            )}
            <button type="button" onClick={onClose} className="text-slate-400 hover:text-slate-600" aria-label="Fechar">
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>
        <div className="flex-1 overflow-y-auto p-4 sm:p-5 space-y-2">
          {error && <p className="text-xs text-rose-600">{error}</p>}
          {reports === null && <p className="text-sm text-slate-500 text-center py-8">Carregando relatórios...</p>}
          {reports && reports.length === 0 && !error && (
            <p className="text-sm text-slate-500 text-center py-8">
              Nenhum relatório criado ainda. Use &ldquo;Novo relatório&rdquo; ou marque fotos na galeria e escolha &ldquo;Criar relatório&rdquo;.
            </p>
          )}
          {(reports || []).map((r) => (
            <div key={r.id} className="flex flex-wrap items-center gap-3 border border-slate-200 rounded-xl px-3 py-2.5">
              <div className="min-w-0 flex-1">
                <div className="font-bold text-sm text-slate-900 truncate">{r.title}</div>
                <div className="text-xs text-slate-500">
                  {r.period_start ? `${formatDateBR(r.period_start)} a ${formatDateBR(r.report_date)}` : formatDateBR(r.report_date)} · {r.project_code} — {r.project_name} · {r.photo_count} foto(s)
                </div>
                <div className="text-xs mt-0.5 inline-flex items-center gap-1 text-slate-600">
                  <ClipboardList className="w-3.5 h-3.5 text-amber-600" />
                  {r.rdo_id ? (
                    <span>
                      RDO folha nº {r.rdo_folio} de {formatDateBR(r.rdo_date)}
                      {r.rdo_status === 'final' ? ' (finalizada)' : ' (rascunho)'}
                    </span>
                  ) : (
                    <span className="text-slate-400">Sem RDO vinculado</span>
                  )}
                </div>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {canExport && (
                  <button type="button" onClick={() => onOpen(r)} className={`${iconBtn} border-slate-800 bg-slate-900 text-amber-400`}>
                    <Printer className="w-3.5 h-3.5" />
                    Gerar
                  </button>
                )}
                {canEdit && (
                  <button type="button" onClick={() => onEdit(r)} className={`${iconBtn} border-slate-300 text-slate-700 hover:bg-slate-50`}>
                    <Pencil className="w-3.5 h-3.5" />
                    Editar
                  </button>
                )}
                {canEdit && (
                  <button type="button" disabled={busyId === r.id} onClick={() => remove(r)} className={`${iconBtn} border-rose-200 text-rose-700 hover:bg-rose-50`} aria-label={`Excluir ${r.title}`}>
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
