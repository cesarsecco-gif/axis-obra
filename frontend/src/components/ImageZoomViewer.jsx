import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Maximize2, X, ZoomIn, ZoomOut } from 'lucide-react';

const MIN_SCALE = 1;
const MAX_SCALE = 6;

const clamp = (v, min, max) => Math.min(max, Math.max(min, v));

/**
 * Visualizador de foto em tela cheia, com zoom e arrasto.
 *
 * - Clique / duplo toque na foto alterna entre ajustada e 2,5x no ponto clicado.
 * - Roda do mouse, botões + / − ou pinça (dois dedos) ajustam o zoom.
 * - Com zoom, arrastar move a foto.
 * - Setas do teclado / botões laterais trocam de foto quando houver mais de uma.
 * - Esc ou o X fecham.
 *
 * images: [{ src, title?, caption? }]
 */
export default function ImageZoomViewer({ images, index = 0, onClose, onIndexChange }) {
  const [current, setCurrent] = useState(index);
  const [scale, setScale] = useState(1);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const stageRef = useRef(null);
  const pointers = useRef(new Map());
  const gesture = useRef(null);
  const moved = useRef(false);

  const total = images?.length || 0;
  const img = total ? images[clamp(current, 0, total - 1)] : null;

  useEffect(() => setCurrent(index), [index]);

  const reset = useCallback(() => {
    setScale(1);
    setOffset({ x: 0, y: 0 });
  }, []);

  const go = useCallback(
    (delta) => {
      if (total < 2) return;
      setCurrent((c) => {
        const next = (c + delta + total) % total;
        onIndexChange?.(next);
        return next;
      });
      reset();
    },
    [total, onIndexChange, reset]
  );

  // Zoom mantendo fixo o ponto (px, py) relativo ao centro do palco
  const zoomAt = useCallback((nextScale, px = 0, py = 0) => {
    setScale((prev) => {
      const s = clamp(nextScale, MIN_SCALE, MAX_SCALE);
      setOffset((o) => {
        if (s === 1) return { x: 0, y: 0 };
        const k = s / prev;
        return { x: px - (px - o.x) * k, y: py - (py - o.y) * k };
      });
      return s;
    });
  }, []);

  const pointFromEvent = (e) => {
    const r = stageRef.current?.getBoundingClientRect();
    if (!r) return { x: 0, y: 0 };
    return { x: e.clientX - r.left - r.width / 2, y: e.clientY - r.top - r.height / 2 };
  };

  useEffect(() => {
    const onKey = (e) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose?.();
      } else if (e.key === 'ArrowRight') go(1);
      else if (e.key === 'ArrowLeft') go(-1);
      else if (e.key === '+' || e.key === '=') zoomAt(scale * 1.5);
      else if (e.key === '-') zoomAt(scale / 1.5);
      else if (e.key === '0') reset();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose, go, zoomAt, reset, scale]);

  // Roda do mouse precisa de listener não-passivo para impedir a rolagem da página
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return undefined;
    const onWheel = (e) => {
      e.preventDefault();
      const p = pointFromEvent(e);
      zoomAt(scale * (e.deltaY < 0 ? 1.25 : 0.8), p.x, p.y);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [scale, zoomAt]);

  const downOnImage = useRef(false);

  const onPointerDown = (e) => {
    if (pointers.current.size === 0) downOnImage.current = e.target?.tagName === 'IMG';
    e.currentTarget.setPointerCapture?.(e.pointerId);
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    moved.current = false;
    if (pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()];
      gesture.current = {
        type: 'pinch',
        dist: Math.hypot(a.x - b.x, a.y - b.y),
        scale,
      };
    } else {
      gesture.current = { type: 'pan', x: e.clientX, y: e.clientY, ox: offset.x, oy: offset.y };
    }
  };

  const onPointerMove = (e) => {
    if (!pointers.current.has(e.pointerId)) return;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const g = gesture.current;
    if (!g) return;
    if (g.type === 'pinch' && pointers.current.size >= 2) {
      const [a, b] = [...pointers.current.values()];
      const dist = Math.hypot(a.x - b.x, a.y - b.y);
      if (g.dist > 0) {
        moved.current = true;
        const s = clamp(g.scale * (dist / g.dist), MIN_SCALE, MAX_SCALE);
        setScale(s);
        if (s === 1) setOffset({ x: 0, y: 0 });
      }
    } else if (g.type === 'pan') {
      const dx = e.clientX - g.x;
      const dy = e.clientY - g.y;
      if (Math.abs(dx) + Math.abs(dy) > 4) moved.current = true;
      if (scale > 1) setOffset({ x: g.ox + dx, y: g.oy + dy });
      else if (Math.abs(dx) > 60 && Math.abs(dy) < 50 && total > 1) {
        // Deslizar para o lado troca de foto quando não há zoom
        gesture.current = null;
        go(dx < 0 ? 1 : -1);
      }
    }
  };

  const onPointerUp = (e) => {
    pointers.current.delete(e.pointerId);
    const wasTap = !moved.current && gesture.current?.type === 'pan';
    if (pointers.current.size === 0) {
      gesture.current = null;
      if (wasTap && downOnImage.current) {
        const p = pointFromEvent(e);
        if (scale > 1) reset();
        else zoomAt(2.5, p.x, p.y);
      } else if (wasTap && scale === 1) {
        // Toque no fundo escuro (fora da foto) fecha
        onClose?.();
      }
    } else if (pointers.current.size === 1) {
      const [rest] = [...pointers.current.values()];
      gesture.current = { type: 'pan', x: rest.x, y: rest.y, ox: offset.x, oy: offset.y };
    }
  };

  if (!img) return null;

  const btn =
    'p-2.5 rounded-full bg-slate-900/80 text-white hover:bg-amber-500 hover:text-slate-950 transition disabled:opacity-40 disabled:hover:bg-slate-900/80 disabled:hover:text-white';

  return (
    <div
      className="fixed inset-0 z-[80] bg-slate-950/95 flex flex-col select-none"
      role="dialog"
      aria-modal="true"
      aria-label="Foto ampliada"
    >
      {/* Barra superior */}
      <div className="flex items-center justify-between gap-3 px-4 py-3 text-white shrink-0">
        <div className="min-w-0">
          {total > 1 && (
            <p className="text-[11px] font-bold uppercase tracking-wider text-amber-400">
              Foto {current + 1} de {total}
            </p>
          )}
          {img.title && <p className="text-sm font-semibold truncate">{img.title}</p>}
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <button type="button" className={btn} onClick={() => zoomAt(scale / 1.5)} disabled={scale <= MIN_SCALE} title="Diminuir zoom (−)" aria-label="Diminuir zoom">
            <ZoomOut className="w-4 h-4" />
          </button>
          <span className="w-12 text-center text-xs font-mono text-slate-300">{Math.round(scale * 100)}%</span>
          <button type="button" className={btn} onClick={() => zoomAt(scale * 1.5)} disabled={scale >= MAX_SCALE} title="Aumentar zoom (+)" aria-label="Aumentar zoom">
            <ZoomIn className="w-4 h-4" />
          </button>
          <button type="button" className={btn} onClick={reset} disabled={scale === 1} title="Ajustar à tela (0)" aria-label="Ajustar à tela">
            <Maximize2 className="w-4 h-4" />
          </button>
          <button type="button" className={btn} onClick={onClose} title="Fechar (Esc)" aria-label="Fechar">
            <X className="w-5 h-5" />
          </button>
        </div>
      </div>

      {/* Palco */}
      <div
        ref={stageRef}
        className={`relative flex-1 overflow-hidden touch-none ${scale > 1 ? 'cursor-grab active:cursor-grabbing' : 'cursor-zoom-in'}`}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={(e) => {
          pointers.current.delete(e.pointerId);
          if (pointers.current.size === 0) gesture.current = null;
        }}
      >
        <img
          key={img.src}
          src={img.src}
          alt={img.title || 'Foto'}
          draggable={false}
          className="absolute inset-0 m-auto max-w-full max-h-full object-contain will-change-transform"
          style={{
            transform: `translate(${offset.x}px, ${offset.y}px) scale(${scale})`,
            transition: gesture.current ? 'none' : 'transform 120ms ease-out',
          }}
        />

        {total > 1 && (
          <>
            <button
              type="button"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={() => go(-1)}
              className={`${btn} absolute left-3 top-1/2 -translate-y-1/2`}
              title="Foto anterior (←)"
              aria-label="Foto anterior"
            >
              <ChevronLeft className="w-6 h-6" />
            </button>
            <button
              type="button"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={() => go(1)}
              className={`${btn} absolute right-3 top-1/2 -translate-y-1/2`}
              title="Próxima foto (→)"
              aria-label="Próxima foto"
            >
              <ChevronRight className="w-6 h-6" />
            </button>
          </>
        )}
      </div>

      <div className="px-4 py-2 text-center text-[11px] text-slate-400 shrink-0">
        {img.caption ? <span className="text-slate-300">{img.caption} · </span> : null}
        Clique na foto para aproximar · role o mouse ou use dois dedos para o zoom · arraste para mover
      </div>
    </div>
  );
}
