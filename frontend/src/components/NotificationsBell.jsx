// Sino de alertas do topo: ocorrências atribuídas, encaminhadas, devolvidas, cobradas e com prazo vencido.
import React, { useEffect, useRef, useState } from 'react';
import { Bell, CheckCheck } from 'lucide-react';
import { apiRequest } from '../api';

function formatDateTime(iso) {
  const d = new Date(iso);
  if (!iso || Number.isNaN(d.getTime())) return '';
  return d.toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
}

const KIND_STYLE = {
  ASSIGNED: ['bg-amber-500 text-slate-950', '→'],
  FORWARDED: ['bg-indigo-100 text-indigo-700', '↪'],
  RETURNED: ['bg-sky-100 text-sky-700', '↩'],
  REASSIGNED: ['bg-slate-200 text-slate-700', '⇄'],
  ACCEPTED: ['bg-emerald-100 text-emerald-700', '✓'],
  CLOSED: ['bg-slate-200 text-slate-700', '■'],
  REMINDER: ['bg-orange-100 text-orange-700', '!'],
  OVERDUE: ['bg-rose-100 text-rose-700', '!'],
  PHOTOS_ADDED: ['bg-amber-100 text-amber-800', '+']
};

const POLL_MS = 60 * 1000;

export default function NotificationsBell({ onOpenOccurrence, align = 'right' }) {
  const [open, setOpen] = useState(false);
  const [data, setData] = useState({ unread: 0, items: [] });
  const boxRef = useRef(null);

  const load = async () => {
    try {
      const res = await apiRequest('/api/notifications');
      if (res && Array.isArray(res.items)) setData(res);
    } catch {
      /* sem alertas se a chamada falhar */
    }
  };

  useEffect(() => {
    load();
    const t = setInterval(() => {
      if (document.visibilityState === 'visible') load();
    }, POLL_MS);
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    if (!open) return undefined;
    const onDoc = (e) => {
      if (boxRef.current && !boxRef.current.contains(e.target)) setOpen(false);
    };
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
  }, [open]);

  const markRead = async (ids) => {
    try {
      await apiRequest('/api/notifications/read', { method: 'POST', body: JSON.stringify(ids ? { ids } : {}) });
    } catch {
      /* ignora */
    }
    load();
  };

  const openItem = (n) => {
    if (!n.read_at) markRead([n.id]);
    setOpen(false);
    if (n.occurrence_id) onOpenOccurrence?.(n.occurrence_id, n.project_id);
  };

  return (
    <div className="relative" ref={boxRef}>
      <button
        type="button"
        onClick={() => {
          setOpen((v) => !v);
          if (!open) load();
        }}
        className="relative p-2 rounded-lg bg-slate-100 border border-slate-200 text-slate-700 hover:bg-slate-200 transition"
        aria-label={data.unread ? `${data.unread} alertas não lidos` : 'Alertas'}
        title="Alertas"
      >
        <Bell className="w-4 h-4" />
        {data.unread > 0 && (
          <span className="absolute -top-1.5 -right-1.5 min-w-[18px] h-[18px] px-1 rounded-full bg-rose-600 text-white text-[10px] font-black flex items-center justify-center border-2 border-white">
            {data.unread > 99 ? '99+' : data.unread}
          </span>
        )}
      </button>

      {open && (
        <div
          className={`fixed left-2 right-2 top-16 sm:absolute sm:top-auto sm:mt-2 sm:w-[380px] ${
            align === 'right' ? 'sm:left-auto sm:right-0' : 'sm:right-auto sm:left-0'
          } bg-white rounded-xl border border-slate-200 shadow-2xl z-50 overflow-hidden`}
        >
          <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between">
            <span className="text-sm font-black text-slate-900">Alertas</span>
            {data.unread > 0 && (
              <button type="button" onClick={() => markRead(null)} className="text-xs font-bold text-slate-500 hover:text-slate-900 flex items-center gap-1">
                <CheckCheck className="w-3.5 h-3.5" /> Marcar todos como lidos
              </button>
            )}
          </div>
          <div className="max-h-[60vh] overflow-y-auto">
            {data.items.length === 0 ? (
              <p className="px-4 py-6 text-sm text-slate-500 text-center">
                Nenhum alerta. Quando alguém passar uma ocorrência para você, ela aparece aqui.
              </p>
            ) : (
              data.items.map((n) => {
                const [tone, icon] = KIND_STYLE[n.kind] || KIND_STYLE.CLOSED;
                return (
                  <button
                    key={n.id}
                    type="button"
                    onClick={() => openItem(n)}
                    className={`w-full text-left grid grid-cols-[30px_minmax(0,1fr)] gap-3 px-4 py-3 border-b border-slate-100 hover:bg-slate-50 ${
                      n.read_at ? '' : 'bg-amber-50/70'
                    }`}
                  >
                    <span className={`w-[30px] h-[30px] rounded-lg flex items-center justify-center text-sm font-black ${tone}`}>{icon}</span>
                    <span className="min-w-0">
                      <span className="block text-[13px] text-slate-800 leading-snug">{n.message}</span>
                      <span className="block text-[11px] text-slate-500 mt-0.5">
                        {n.project_name ? `${n.project_name} · ` : ''}
                        {formatDateTime(n.created_at)}
                      </span>
                    </span>
                  </button>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
}
