import React from 'react';
import { AlertCircle, RefreshCw, Inbox } from 'lucide-react';

// Blocos visuais padronizados para carregando, vazio, erro e atualização.

export function SkeletonBlock({ className = '' }) {
  return <span aria-hidden="true" className={`block rounded bg-slate-200 animate-pulse ${className}`} />;
}

export function LoadingNotice({ label = 'Carregando...' }) {
  return (
    <div role="status" aria-live="polite" className="flex items-center gap-2 text-xs text-slate-500">
      <RefreshCw className="w-3.5 h-3.5 animate-spin text-slate-400" aria-hidden="true" />
      <span>{label}</span>
    </div>
  );
}

export function RefreshingBadge({ label = 'Atualizando...' }) {
  return (
    <span
      role="status"
      aria-live="polite"
      className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-sky-50 border border-sky-200 text-sky-800 text-[11px] font-bold"
    >
      <RefreshCw className="w-3 h-3 animate-spin" aria-hidden="true" />
      {label}
    </span>
  );
}

export function LoadError({ title = 'Não foi possível carregar os dados.', message, onRetry, compact = false }) {
  return (
    <div
      role="alert"
      className={`rounded-xl border border-rose-200 bg-rose-50 text-rose-900 ${compact ? 'p-3' : 'p-5'} flex flex-col sm:flex-row sm:items-center gap-3 justify-between`}
    >
      <div className="flex items-start gap-2 text-xs">
        <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" aria-hidden="true" />
        <div>
          <p className="font-bold">{title}</p>
          {message && <p className="mt-0.5 text-rose-800">Detalhe: {message}</p>}
        </div>
      </div>
      {onRetry && (
        <button
          type="button"
          onClick={onRetry}
          className="shrink-0 inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg bg-rose-700 hover:bg-rose-800 text-white text-xs font-bold focus:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-rose-500"
        >
          <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
          Tentar novamente
        </button>
      )}
    </div>
  );
}

export function EmptyState({ children }) {
  return (
    <div className="p-3 rounded-xl bg-slate-50 border border-dashed border-slate-300 text-center text-xs text-slate-500 flex items-center justify-center gap-2">
      <Inbox className="w-4 h-4 text-slate-400 shrink-0" aria-hidden="true" />
      <span>{children}</span>
    </div>
  );
}
