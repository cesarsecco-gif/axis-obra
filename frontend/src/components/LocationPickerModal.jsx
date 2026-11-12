import React, { useState } from 'react';
import { Crosshair, MapPin, Trash2, X } from 'lucide-react';
import PhotoMap from './PhotoMap';
import { formatCoords, getDeviceLocation } from '../exifGps';

// Marcar ou ajustar no mapa a localização de uma foto.
// value: { latitude, longitude } | null. onSave(null) remove a localização.
export default function LocationPickerModal({ title, value, center, onSave, onClose, saving = false }) {
  const [point, setPoint] = useState(value || null);
  const [source, setSource] = useState('MANUAL');
  const [locating, setLocating] = useState(false);
  const [error, setError] = useState('');

  const useDevice = async () => {
    setError('');
    setLocating(true);
    try {
      const loc = await getDeviceLocation();
      setPoint({ latitude: loc.latitude, longitude: loc.longitude });
      setSource('DEVICE');
    } catch (err) {
      setError(err.message);
    } finally {
      setLocating(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[60] bg-slate-950/70 backdrop-blur-xs flex items-center justify-center p-4" onClick={onClose}>
      <div
        className="bg-white rounded-2xl max-w-2xl w-full p-5 shadow-2xl border border-slate-200 space-y-3"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <h3 className="text-base font-bold text-slate-900 inline-flex items-center gap-2">
              <MapPin className="w-5 h-5 text-amber-600" />
              {value ? 'Ajustar localização no mapa' : 'Marcar localização no mapa'}
            </h3>
            {title && <p className="text-xs text-slate-500 mt-0.5 line-clamp-1">{title}</p>}
          </div>
          <button type="button" onClick={onClose} className="text-slate-400 hover:text-slate-600" aria-label="Fechar">
            <X className="w-5 h-5" />
          </button>
        </div>

        <p className="text-xs text-slate-600">
          Toque no mapa onde a foto foi tirada ou arraste o pino. Use o botão no canto do mapa para trocar para satélite.
        </p>

        <PhotoMap
          value={point}
          center={center}
          satellite
          className="h-[55vh] min-h-[280px]"
          onPick={(lat, lng) => {
            setPoint({ latitude: Number(lat.toFixed(7)), longitude: Number(lng.toFixed(7)) });
            setSource('MANUAL');
          }}
        />

        {error && <p className="text-xs font-medium text-rose-700 bg-rose-50 border border-rose-200 rounded-lg p-2">{error}</p>}

        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs text-slate-600 mr-auto font-mono">
            {point ? formatCoords(point.latitude, point.longitude) : 'Nenhum ponto marcado'}
          </span>
          <button
            type="button"
            onClick={useDevice}
            disabled={locating}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-300 text-slate-700 text-xs font-semibold hover:bg-slate-50 disabled:opacity-50"
          >
            <Crosshair className="w-4 h-4 text-amber-600" />
            {locating ? 'Localizando...' : 'Usar minha localização'}
          </button>
          {value && (
            <button
              type="button"
              onClick={() => onSave(null)}
              disabled={saving}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-rose-200 text-rose-700 text-xs font-semibold hover:bg-rose-50 disabled:opacity-50"
            >
              <Trash2 className="w-4 h-4" />
              Remover
            </button>
          )}
          <button
            type="button"
            disabled={!point || saving}
            onClick={() => onSave({ ...point, gps_source: source })}
            className="px-4 py-2 rounded-lg bg-amber-500 hover:bg-amber-600 text-slate-950 text-xs font-bold disabled:opacity-50"
          >
            {saving ? 'Salvando...' : 'Confirmar localização'}
          </button>
        </div>
      </div>
    </div>
  );
}
