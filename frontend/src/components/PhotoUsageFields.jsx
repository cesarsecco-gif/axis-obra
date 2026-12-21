import React from 'react';
import { AlertTriangle, ClipboardList, Star } from 'lucide-react';
import { phaseTag, ORIGIN_LABELS } from '../lib/photoUsage';

const monthName = (iso) => {
  const m = String(iso || '').match(/^(\d{4})-(\d{2})/);
  if (!m) return '';
  const names = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
  return `${names[Number(m[2]) - 1]}/${m[1]}`;
};
const dayBR = (iso) => {
  const m = String(iso || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? `${m[3]}/${m[2]}` : '';
};

function UsageCheck({ checked, onToggle, icon: Icon, title, detail, id }) {
  return (
    <label htmlFor={id} className="flex items-start gap-2.5 cursor-pointer">
      <input id={id} type="checkbox" checked={checked} onChange={(e) => onToggle(e.target.checked)} className="mt-0.5 w-4 h-4 accent-indigo-600" />
      <span className="text-xs">
        <span className="font-bold text-slate-800 inline-flex items-center gap-1">
          <Icon className="w-3.5 h-3.5 text-indigo-600" />
          {title}
        </span>
        <span className="block text-slate-500">{detail}</span>
      </span>
    </label>
  );
}

// Quadro "Uso desta foto" do editor: relatório do mês (★), serviço no RDO e ocorrências em que é evidência.
export default function PhotoUsageFields({ inReport, isService, takenAt, occurrences = [], origin, onChange, onOpenOccurrence }) {
  return (
    <div className="p-3 rounded-lg border border-slate-200 bg-slate-50 space-y-2.5">
      <div className="text-xs font-bold text-slate-800">Uso desta foto</div>
      <UsageCheck
        id="usage-in-report"
        checked={!!inReport}
        onToggle={(v) => onChange({ in_report: v ? 1 : 0 })}
        icon={Star}
        title="Relatório fotográfico"
        detail={inReport ? `Entra no relatório de ${monthName(takenAt) || 'seu mês'}` : 'Fica fora do relatório do mês'}
      />
      <UsageCheck
        id="usage-is-service"
        checked={!!isService}
        onToggle={(v) => onChange({ is_service: v ? 1 : 0 })}
        icon={ClipboardList}
        title="Serviço executado"
        detail={isService ? `Se a foto estiver num relatório fotográfico criado, o título vira serviço e o laudo vai para as observações do RDO de ${dayBR(takenAt) || 'seu dia'}` : 'Não gera serviço no RDO'}
      />
      <div className="flex items-start gap-2.5">
        <AlertTriangle className="w-4 h-4 text-rose-600 mt-0.5 shrink-0" />
        <div className="text-xs min-w-0">
          <div className="font-bold text-slate-800">Evidência de ocorrência</div>
          {occurrences.length === 0 ? (
            <div className="text-slate-500">Não está em nenhuma ocorrência.</div>
          ) : (
            <ul className="space-y-0.5">
              {occurrences.map((o) => (
                <li key={o.id} className="flex flex-wrap items-center gap-1.5">
                  <span className={`px-1.5 py-0.5 rounded border text-[11px] font-bold ${phaseTag(o.phase).cls}`}>
                    Oc. #{o.id} · {phaseTag(o.phase).label}
                  </span>
                  <span className="text-slate-600 truncate">{o.title}</span>
                  {onOpenOccurrence && (
                    <button type="button" onClick={() => onOpenOccurrence(o.id)} className="text-indigo-600 font-bold hover:underline">
                      Abrir
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
      {origin && ORIGIN_LABELS[origin] && <div className="text-[11px] text-slate-400">{ORIGIN_LABELS[origin]}</div>}
    </div>
  );
}
