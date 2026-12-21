import React, { useEffect, useState } from 'react';
import { X, Printer, FileText } from 'lucide-react';
import { apiRequest } from '../api';

// RDO emitido pelo relatório fotográfico criado: uma folha por dia com foto escolhida no relatório,
// só com os serviços e laudos dessas fotos. Clima, efetivo e cabeçalho vêm da folha diária do dia.
// A numeração é do próprio relatório (1..n), então pode haver mais de um RDO para o mesmo dia.

const brDate = (iso) => (iso ? String(iso).slice(0, 10).split('-').reverse().join('/') : '');

export async function buildReportRdoRecords(reportId) {
  const data = await apiRequest(`/api/photos/reports/${reportId}/rdo-sheets`);
  const records = await Promise.all(
    (data.sheets || []).map(async (sheet) => {
      const detail = await apiRequest(`/api/rdo/by-date?projectId=${sheet.project_id}&date=${sheet.date}`);
      return {
        rdo: {
          ...detail,
          folio_number: sheet.folio,
          report_laudos: sheet.report_laudos,
          emission_report: data.report?.title || '',
          emission_report_total: data.total
        },
        date: sheet.date,
        lines: sheet.services
      };
    })
  );
  return { report: data.report, records };
}

export default function RdoByReportModal({ isOpen, onClose, projectId, onPrint }) {
  const [reports, setReports] = useState([]);
  const [loading, setLoading] = useState(false);
  const [busyId, setBusyId] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!isOpen || !projectId) return;
    let alive = true;
    setLoading(true);
    setError('');
    apiRequest(`/api/photos/reports?projectId=${projectId}`)
      .then((list) => alive && setReports(Array.isArray(list) ? list : []))
      .catch((err) => alive && setError(err.message || 'Erro ao carregar os relatórios.'))
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
  }, [isOpen, projectId]);

  if (!isOpen) return null;

  const generate = async (rep) => {
    setBusyId(rep.id);
    setError('');
    try {
      const { records } = await buildReportRdoRecords(rep.id);
      if (!records.length) {
        setError(`"${rep.title}" não tem foto marcada como Serviço executado: não há folha para emitir.`);
        return;
      }
      onPrint(records);
    } catch (err) {
      setError(err.message || 'Erro ao gerar o RDO do relatório.');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-3" onClick={onClose}>
      <div className="w-full max-w-2xl max-h-[90vh] overflow-y-auto rounded-2xl bg-white shadow-xl" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-start justify-between gap-3 p-4 border-b border-slate-100">
          <div>
            <h3 className="text-base font-bold text-slate-900 flex items-center gap-2">
              <FileText className="w-5 h-5 text-indigo-600" />
              RDO por relatório fotográfico
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Uma folha por dia com foto escolhida no relatório, só com os serviços e laudos dessas fotos. Clima e cabeçalho vêm da folha do dia; a
              numeração é do relatório.
            </p>
          </div>
          <button type="button" onClick={onClose} className="p-1 text-slate-400 hover:text-slate-700" aria-label="Fechar">
            <X className="w-5 h-5" />
          </button>
        </div>
        <div className="p-4 space-y-2.5">
          {error && <div className="p-2.5 rounded-lg bg-rose-50 border border-rose-200 text-rose-700 text-xs font-semibold">{error}</div>}
          {loading ? (
            <div className="text-xs text-slate-500">Carregando relatórios...</div>
          ) : reports.length === 0 ? (
            <div className="text-xs text-slate-500">Nenhum relatório fotográfico criado nesta obra. Crie no Registro Fotográfico.</div>
          ) : (
            reports.map((rep) => (
              <div key={rep.id} className="flex flex-wrap items-center justify-between gap-2 p-3 rounded-xl border border-slate-200">
                <div className="min-w-0">
                  <div className="text-sm font-bold text-slate-900">{rep.title}</div>
                  <div className="text-xs text-slate-500">
                    {rep.period_start ? `${brDate(rep.period_start)} a ${brDate(rep.report_date)}` : brDate(rep.report_date)} · {rep.project_code} ·{' '}
                    {rep.photo_count} foto(s)
                  </div>
                </div>
                <button
                  type="button"
                  disabled={busyId !== null}
                  onClick={() => generate(rep)}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-slate-900 hover:bg-slate-800 text-amber-400 text-xs font-bold disabled:opacity-50"
                >
                  <Printer className="w-4 h-4" />
                  {busyId === rep.id ? 'Gerando...' : 'Gerar RDO'}
                </button>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
