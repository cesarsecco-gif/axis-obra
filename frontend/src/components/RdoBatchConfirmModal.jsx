import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, Sparkles, X, XCircle } from 'lucide-react';
import { apiRequest, formatDateBR } from '../api';
import { LoadError, LoadingNotice } from './LoadStates';

// Confirmação da geração de RDOs em lote.
// 1. Busca a prévia no servidor (POST /api/rdo/batch/preview, somente leitura).
// 2. Mostra obra, período, quantidade de folhas, dias com e sem fotos, domingos, feriados,
//    chuva e as folhas que já existem (que serão ignoradas).
// 3. Só chama POST /api/rdo/batch depois do clique em "Gerar N RDOs", enviando a quantidade
//    aprovada; se o servidor calcular outra quantidade, nada é gravado.
// 4. Mostra o resumo: criadas, ignoradas e falhas.

const brDate = (iso) => (iso ? formatDateBR(iso) : '—');
const rdosLabel = (n) => `${n} ${n === 1 ? 'RDO' : 'RDOs'}`;
const sheetsLabel = (n) => `${n} ${n === 1 ? 'folha' : 'folhas'}`;

function DateList({ dates, max = 8 }) {
  if (!dates || dates.length === 0) return null;
  const shown = dates.slice(0, max).map(brDate).join(', ');
  const rest = dates.length - max;
  return (
    <span className="block text-[11px] text-slate-500 mt-0.5">
      {shown}
      {rest > 0 ? ` e mais ${rest}` : ''}
    </span>
  );
}

function Row({ label, value, children, testId }) {
  return (
    <div className="flex items-start justify-between gap-3 py-1.5 border-b border-slate-100 last:border-0">
      <dt className="text-slate-600">{label}</dt>
      <dd className="text-right font-bold text-slate-900" data-testid={testId}>
        {value}
        {children}
      </dd>
    </div>
  );
}

export default function RdoBatchConfirmModal({ request, projectLabel, onClose, onFinished }) {
  const [phase, setPhase] = useState('preview-loading'); // preview-loading | preview | preview-error | running | result
  const [preview, setPreview] = useState(null);
  const [previewError, setPreviewError] = useState('');
  const [result, setResult] = useState(null);
  const dialogRef = useRef(null);
  const cancelRef = useRef(null);
  const finishedRef = useRef(false);

  const previewBody = {
    project_id: request.project_id,
    fromDate: request.fromDate,
    toDate: request.toDate,
    include_empty: Boolean(request.include_empty)
  };

  const loadPreview = useCallback(async () => {
    setPhase('preview-loading');
    setPreviewError('');
    try {
      const data = await apiRequest('/api/rdo/batch/preview', {
        method: 'POST',
        body: JSON.stringify(previewBody)
      });
      setPreview(data);
      setPhase('preview');
    } catch (err) {
      setPreviewError(err.message || 'Erro ao calcular a prévia.');
      setPhase('preview-error');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [request.project_id, request.fromDate, request.toDate, request.include_empty]);

  useEffect(() => {
    loadPreview();
  }, [loadPreview]);

  useEffect(() => {
    cancelRef.current?.focus();
  }, [phase]);

  const close = useCallback(() => {
    if (phase === 'running') return;
    if (result && !finishedRef.current) {
      finishedRef.current = true;
      onFinished?.(result);
    }
    onClose();
  }, [phase, result, onClose, onFinished]);

  // Esc fecha (menos durante a geração) e Tab fica dentro da janela.
  useEffect(() => {
    const onKey = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        close();
      } else if (e.key === 'Tab' && dialogRef.current) {
        const focusable = dialogRef.current.querySelectorAll('button:not([disabled]), [href], [tabindex]:not([tabindex="-1"])');
        if (focusable.length === 0) return;
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [close]);

  const toCreate = preview?.to_create?.count ?? 0;

  const confirm = async () => {
    if (!preview || toCreate === 0) return;
    setPhase('running');
    try {
      const res = await apiRequest('/api/rdo/batch', {
        method: 'POST',
        body: JSON.stringify({
          ...previewBody,
          defaults: request.defaults || {},
          expected_create_count: toCreate
        })
      });
      setResult({
        ok: true,
        created: res.created || [],
        skippedExisting: res.skipped_existing || [],
        skippedClosed: res.skipped_closed || [],
        failedCount: Number(res.failed_count || 0)
      });
    } catch (err) {
      const changed = err.status === 409;
      setResult({
        ok: false,
        changed,
        message: err.message || 'Erro na geração do lote.',
        created: [],
        skippedExisting: [],
        skippedClosed: [],
        failedCount: changed ? 0 : Number(err.data?.failed_count ?? toCreate)
      });
    }
    setPhase('result');
  };

  const existing = preview?.existing || { count: 0, final_count: 0, draft_count: 0, dates: [] };
  const closed = preview?.closed_month || { count: 0, dates: [] };
  const allDays = preview?.mode === 'all_days';

  return (
    <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4">
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="rdo-batch-confirm-title"
        className="bg-white w-full max-w-xl max-h-[90vh] overflow-y-auto rounded-2xl shadow-2xl border border-slate-200 p-6 space-y-4"
      >
        <div className="flex items-center justify-between border-b border-slate-200 pb-3">
          <div className="flex items-center gap-2">
            <Sparkles className="w-5 h-5 text-emerald-600" aria-hidden="true" />
            <h3 id="rdo-batch-confirm-title" className="font-bold text-slate-900 text-base">
              {phase === 'result' ? 'Resultado da geração em lote' : 'Confirmar geração de RDOs em lote'}
            </h3>
          </div>
          <button
            type="button"
            onClick={close}
            disabled={phase === 'running'}
            aria-label="Fechar"
            className="p-1 rounded-lg text-slate-400 hover:text-slate-700 disabled:opacity-40 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500"
          >
            <X className="w-5 h-5" aria-hidden="true" />
          </button>
        </div>

        {phase === 'preview-loading' && <LoadingNotice label="Calculando a prévia do lote. Nada é gravado nesta etapa..." />}

        {phase === 'preview-error' && (
          <LoadError title="Não foi possível calcular a prévia. Nenhuma folha foi criada." message={previewError} onRetry={loadPreview} />
        )}

        {(phase === 'preview' || phase === 'running') && preview && (
          <div className="space-y-3 text-xs">
            <dl className="rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-1">
              <Row label="Obra" value={projectLabel || `${preview.project?.code || ''} — ${preview.project?.name || ''}`} testId="batch-project" />
              <Row label="Período" value={`${brDate(preview.from_date)} até ${brDate(preview.to_date)}`} testId="batch-period" />
              <Row
                label="Tipo de geração"
                value={allDays ? 'Todos os dias do período' : 'Somente dias com fotos'}
              />
              <Row label="Folhas que serão criadas" value={sheetsLabel(toCreate)} testId="batch-to-create" />
              <Row label="Dias com fotos" value={preview.with_photos} testId="batch-with-photos" />
              <Row label="Dias sem fotos" value={preview.without_photos} testId="batch-without-photos" />
              {allDays && (
                <>
                  <Row label="Domingos incluídos" value={preview.sundays?.count ?? 0} testId="batch-sundays">
                    <DateList dates={preview.sundays?.dates} />
                  </Row>
                  <Row label="Feriados nacionais incluídos (nascem como dia paralisado)" value={preview.holidays?.count ?? 0}>
                    {(preview.holidays?.items || []).length > 0 && (
                      <span className="block text-[11px] text-slate-500 mt-0.5">
                        {preview.holidays.items.map((h) => `${brDate(h.date)} (${h.name})`).join(', ')}
                      </span>
                    )}
                  </Row>
                </>
              )}
              <Row label="Dias com chuva na pluviometria" value={preview.rain_days?.count ?? 0} testId="batch-rain">
                <DateList dates={preview.rain_days?.dates} />
              </Row>
            </dl>

            {existing.count > 0 && (
              <div role="note" data-testid="batch-existing" className="rounded-xl border-2 border-amber-400 bg-amber-50 p-3 text-amber-900 flex gap-2">
                <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" aria-hidden="true" />
                <div>
                  <p className="font-bold">
                    Atenção: {sheetsLabel(existing.count)} já {existing.count === 1 ? 'existe' : 'existem'} neste período ({existing.final_count} finalizada(s), {existing.draft_count} em rascunho).
                  </p>
                  <p className="mt-0.5">
                    Essas folhas serão <strong>ignoradas</strong>: não serão alteradas, finalizadas nem duplicadas.
                  </p>
                  <DateList dates={existing.dates} />
                </div>
              </div>
            )}

            {closed.count > 0 && (
              <div role="note" className="rounded-xl border border-indigo-300 bg-indigo-50 p-3 text-indigo-900">
                <p className="font-bold">{closed.count} dia(s) pertencem a mês fechado e serão ignorados.</p>
                <DateList dates={closed.dates} />
              </div>
            )}

            {existing.count === 0 && closed.count === 0 && (
              <p className="text-slate-600">Regra para folhas existentes: são ignoradas (nenhuma folha neste período).</p>
            )}

            {toCreate === 0 && (
              <p role="status" className="rounded-xl border border-slate-300 bg-white p-3 font-semibold text-slate-700">
                Não há folha nova para criar neste período. Nada será gravado.
              </p>
            )}

            <p className="text-slate-500">
              As folhas novas nascem em rascunho. Nada é gravado até você clicar em confirmar.
            </p>
          </div>
        )}

        {phase === 'result' && result && (
          <div className="space-y-3 text-xs" role="status" aria-live="polite">
            {result.ok ? (
              <div className="rounded-xl border border-emerald-300 bg-emerald-50 p-3 text-emerald-900 flex gap-2">
                <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" aria-hidden="true" />
                <p className="font-bold">Geração concluída.</p>
              </div>
            ) : (
              <div className="rounded-xl border border-rose-300 bg-rose-50 p-3 text-rose-900 flex gap-2">
                <XCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" aria-hidden="true" />
                <div>
                  <p className="font-bold">{result.changed ? 'A prévia ficou desatualizada. Nada foi gravado.' : 'A geração falhou. Nenhuma folha foi criada.'}</p>
                  <p className="mt-0.5">Detalhe: {result.message}</p>
                </div>
              </div>
            )}
            <dl className="rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-1">
              <Row label="Folhas criadas" value={result.created.length} testId="result-created" />
              <Row label="Ignoradas (já existiam)" value={result.skippedExisting.length} testId="result-skipped" />
              <Row label="Ignoradas (mês fechado)" value={result.skippedClosed.length} />
              <Row label="Falharam" value={result.failedCount} testId="result-failed" />
            </dl>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-end gap-2 pt-3 border-t border-slate-200">
          {phase === 'result' ? (
            <>
              {result?.changed && (
                <button
                  type="button"
                  onClick={() => {
                    setResult(null);
                    loadPreview();
                  }}
                  className="px-4 py-2 rounded-xl border border-slate-300 text-xs font-bold text-slate-700 hover:bg-slate-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500"
                >
                  Atualizar prévia
                </button>
              )}
              <button
                ref={cancelRef}
                type="button"
                onClick={close}
                className="px-5 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 focus-visible:ring-offset-2"
              >
                Fechar
              </button>
            </>
          ) : (
            <>
              <button
                ref={cancelRef}
                type="button"
                onClick={close}
                disabled={phase === 'running'}
                className="px-4 py-2 rounded-xl border border-slate-300 text-xs font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={confirm}
                disabled={phase !== 'preview' || toCreate === 0}
                aria-label={phase === 'preview' && toCreate > 0 ? `Confirmar geração: gerar ${rdosLabel(toCreate)}` : 'Confirmar geração'}
                className="px-5 py-2 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-bold shadow-xs transition disabled:opacity-50 disabled:cursor-not-allowed focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 focus-visible:ring-offset-2"
              >
                {phase === 'running'
                  ? 'Gerando...'
                  : phase === 'preview' && toCreate > 0
                  ? `Gerar ${rdosLabel(toCreate)}`
                  : 'Confirmar geração'}
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
