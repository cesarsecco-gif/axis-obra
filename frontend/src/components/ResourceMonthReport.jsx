import React, { useState } from 'react';
import { FileText, X, Printer, AlertTriangle } from 'lucide-react';
import { apiRequest } from '../api';
import { projectOptionLabel, isGroup } from '../lib/projectTree';
import { resourceReportHtml, REPORT_KINDS, monthTitle } from '../lib/resourceReports';

// Relatório mensal do módulo (Funcionários ou Equipamentos), independente do RDO: escolhe obra e mês,
// confere o resumo e abre a impressão (Imprimir / Salvar em PDF). Calculado com o histórico de movimentações.
const ENDPOINT = { EMPLOYEE: '/api/employees/report', EQUIPMENT: '/api/equipments/report' };

const currentMonth = () => new Date().toISOString().slice(0, 7);

export default function ResourceMonthReport({ kind, projects = [], selectedProjectId }) {
  const cfg = REPORT_KINDS[kind];
  const defaultProject = selectedProjectId && selectedProjectId !== 'ALL' ? String(selectedProjectId) : String(projects[0]?.id || '');
  const [open, setOpen] = useState(false);
  const [projectId, setProjectId] = useState(defaultProject);
  const [month, setMonth] = useState(currentMonth());
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const show = () => {
    setProjectId(defaultProject);
    setData(null);
    setError('');
    setOpen(true);
  };

  const load = async (pid = projectId, m = month) => {
    setData(null);
    setError('');
    if (!pid || !/^\d{4}-\d{2}$/.test(m)) return;
    setLoading(true);
    try {
      setData(await apiRequest(`${ENDPOINT[kind]}?projectId=${pid}&month=${m}`));
    } catch (err) {
      setError(err.message || 'Erro ao gerar o relatório.');
    } finally {
      setLoading(false);
    }
  };

  const print = () => {
    if (!data) return;
    const win = window.open('', '_blank', 'width=1000,height=880');
    if (!win) {
      setError('Habilite pop-ups para abrir o relatório.');
      return;
    }
    win.document.write(resourceReportHtml(data, { kind, origin: window.location.origin }));
    win.document.close();
  };

  const rows = data?.report?.rows || [];
  const count = (k) => rows.filter((r) => r[k]).length;
  const incomplete = rows.filter((r) => r.incomplete);

  return (
    <>
      <button
        type="button"
        onClick={show}
        className="inline-flex items-center justify-center gap-2 px-3.5 py-2.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 font-semibold text-sm shadow-sm transition"
      >
        <FileText className="w-4 h-4" />
        Relatório mensal
      </button>

      {open && (
        <div className="fixed inset-0 z-[60] bg-slate-950/60 backdrop-blur-sm flex items-start sm:items-center justify-center p-2 sm:p-4 overflow-y-auto" role="dialog" aria-label={`Relatório ${cfg.title}`}>
          <div className="bg-white rounded-2xl shadow-xl w-full max-w-lg border border-slate-200">
            <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200">
              <h3 className="font-bold text-slate-900 text-sm flex items-center gap-2">
                <FileText className="w-4 h-4 text-amber-600" /> Relatório mensal · {cfg.title}
              </h3>
              <button type="button" onClick={() => setOpen(false)} className="text-slate-400 hover:text-slate-600" aria-label="Fechar">
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-5 space-y-4 text-xs">
              <p className="text-slate-500">
                Montado com o histórico de movimentações da obra no mês: período anterior, período atual, mobilizados e desmobilizados.
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="space-y-1">
                  <span className="font-semibold text-slate-700">Obra</span>
                  <select
                    value={projectId}
                    onChange={(e) => {
                      setProjectId(e.target.value);
                      setData(null);
                    }}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm"
                    aria-label="Obra"
                  >
                    <option value="">Selecione…</option>
                    {projects.map((p) => (
                      <option key={p.id} value={String(p.id)}>
                        {isGroup(p) ? `${projectOptionLabel(p)} · consolidado` : projectOptionLabel(p)}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="space-y-1">
                  <span className="font-semibold text-slate-700">Mês</span>
                  <input
                    type="month"
                    value={month}
                    onChange={(e) => {
                      setMonth(e.target.value);
                      setData(null);
                    }}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm"
                    aria-label="Mês"
                  />
                </label>
              </div>

              {error && <p className="p-2.5 rounded-lg bg-rose-50 border border-rose-200 text-rose-700">{error}</p>}

              {data && (
                <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 space-y-1.5">
                  <div className="font-bold text-slate-800">
                    {monthTitle(data.report.month)} · {rows.length} {cfg.unit}
                  </div>
                  <div className="text-slate-600">
                    Período anterior: {count('anterior')} · Período atual: {count('atual')} · Mobilizados: {count('mobilizado')} · Desmobilizados:{' '}
                    {count('desmobilizado')}
                  </div>
                  {data.report.consolidated && (
                    <p className="text-slate-600">
                      Consolidado das sub-obras {data.report.sub_obras.join(', ')}. Troca entre sub-obras aparece como transferência
                      interna na observação e não conta como mobilização.
                    </p>
                  )}
                  {incomplete.length > 0 && (
                    <p className="text-amber-800 flex gap-1.5">
                      <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                      {incomplete.length} sem data de entrada registrada (histórico incompleto). Registre em Movimentações.
                    </p>
                  )}
                </div>
              )}
            </div>

            <div className="flex items-center justify-end gap-2 px-5 py-4 border-t border-slate-200">
              <button type="button" onClick={() => setOpen(false)} className="px-4 py-2 rounded-lg border border-slate-300 text-sm font-semibold">
                Fechar
              </button>
              {data ? (
                <button type="button" onClick={print} className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-amber-500 hover:bg-amber-600 text-slate-950 text-sm font-bold">
                  <Printer className="w-4 h-4" /> Imprimir / PDF
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => load()}
                  disabled={!projectId || !month || loading}
                  className="px-4 py-2 rounded-lg bg-slate-900 text-white text-sm font-bold disabled:opacity-50"
                >
                  {loading ? 'Gerando…' : 'Gerar relatório'}
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
}
