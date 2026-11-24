import React, { useEffect, useState } from 'react';
import { Crosshair, Edit3, Loader2, MapPin, Trash2, X } from 'lucide-react';
import { apiRequest } from '../api';
import { formatCoords, getDeviceLocation, GPS_SOURCE_LABELS } from '../exifGps';
import LocationPickerModal from './LocationPickerModal';
import PhotoUsageFields from './PhotoUsageFields';
import { isInReport, isServicePhoto } from '../lib/photoUsage';

const hasPoint = (f) =>
  f && f.latitude !== null && f.latitude !== undefined && f.latitude !== '' && Number.isFinite(Number(f.latitude));

// Editor da foto do Registro Fotográfico aberto de dentro da ocorrência ("Editar foto").
// Mesmos dados do editor da galeria: título, data, etapa, local, coordenadas e uso da foto.
export default function GalleryPhotoEditModal({ photoId, canEdit = true, onClose, onSaved }) {
  const [photo, setPhoto] = useState(null);
  const [form, setForm] = useState(null);
  const [stages, setStages] = useState([]);
  const [loadError, setLoadError] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [picking, setPicking] = useState(false);
  const [locMsg, setLocMsg] = useState('');

  useEffect(() => {
    let cancelled = false;
    Promise.all([apiRequest(`/api/photos/${photoId}`), apiRequest('/api/occurrence-params?group=PHOTO_STAGE').catch(() => [])])
      .then(([ph, st]) => {
        if (cancelled) return;
        setPhoto(ph);
        setStages(Array.isArray(st) ? st : []);
        setForm({
          title: ph.title || '',
          taken_at: String(ph.taken_at || '').slice(0, 10),
          stage: ph.stage || '',
          location_area: ph.location_area || '',
          latitude: hasPoint(ph) ? Number(ph.latitude) : null,
          longitude: hasPoint(ph) ? Number(ph.longitude) : null,
          gps_source: hasPoint(ph) ? ph.gps_source || 'MANUAL' : '',
          in_report: isInReport(ph) ? 1 : 0,
          is_service: isServicePhoto(ph) ? 1 : 0
        });
      })
      .catch((err) => !cancelled && setLoadError(err.message));
    return () => {
      cancelled = true;
    };
  }, [photoId]);

  const save = async () => {
    if (!form.title.trim()) {
      setError('Informe o título da foto.');
      return;
    }
    setError('');
    setSaving(true);
    try {
      const updated = await apiRequest(`/api/photos/${photoId}`, {
        method: 'PUT',
        body: JSON.stringify({
          title: form.title,
          taken_at: form.taken_at,
          stage: form.stage,
          location_area: form.location_area,
          latitude: hasPoint(form) ? form.latitude : '',
          longitude: hasPoint(form) ? form.longitude : '',
          gps_source: hasPoint(form) ? form.gps_source : '',
          in_report: form.in_report,
          is_service: form.is_service
        })
      });
      onSaved?.(updated);
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  };

  const input = 'w-full px-3 py-2 rounded-lg border border-slate-300 text-sm bg-white disabled:bg-slate-50';

  return (
    <div className="fixed inset-0 z-[55] bg-slate-950/70 backdrop-blur-xs flex items-center justify-center p-4" onClick={onClose}>
      <div
        className="bg-white rounded-2xl max-w-3xl w-full max-h-[92vh] overflow-y-auto p-5 shadow-2xl border border-slate-200 space-y-4"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-label="Editar foto"
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <h3 className="text-base font-bold text-slate-900 inline-flex items-center gap-2">
              <Edit3 className="w-5 h-5 text-indigo-600" />
              Editar foto
            </h3>
            <p className="text-xs text-slate-500">A foto fica no Registro Fotográfico; o que mudar aqui vale em todos os lugares em que ela é usada.</p>
          </div>
          <button type="button" onClick={onClose} className="text-slate-400 hover:text-slate-600" aria-label="Fechar">
            <X className="w-5 h-5" />
          </button>
        </div>

        {loadError && <div className="p-3 rounded-lg bg-rose-50 border border-rose-200 text-sm text-rose-700">{loadError}</div>}
        {!loadError && !form && (
          <div className="py-10 flex items-center justify-center gap-2 text-sm text-slate-500">
            <Loader2 className="w-4 h-4 animate-spin" />
            Carregando a foto...
          </div>
        )}

        {form && photo && (
          <>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="space-y-3">
                <img src={photo.image_url} alt={form.title} className="w-full max-h-64 object-contain rounded-lg bg-slate-900" />
                <div className="space-y-1">
                  <div className="text-xs font-semibold text-slate-700">Localização no mapa</div>
                  {hasPoint(form) ? (
                    <div className="text-xs text-slate-600 inline-flex items-center gap-1.5">
                      <MapPin className="w-3.5 h-3.5 text-emerald-600" />
                      {formatCoords(form.latitude, form.longitude)}
                      <span className="text-slate-400">· {GPS_SOURCE_LABELS?.[form.gps_source] || form.gps_source}</span>
                    </div>
                  ) : (
                    <div className="text-xs text-amber-700 inline-flex items-center gap-1.5">
                      <MapPin className="w-3.5 h-3.5" />
                      Sem localização
                    </div>
                  )}
                  {canEdit && (
                    <div className="flex flex-wrap gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() => setPicking(true)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-900 text-white text-xs font-bold hover:bg-slate-800"
                      >
                        <MapPin className="w-3.5 h-3.5 text-amber-400" />
                        {hasPoint(form) ? 'Ajustar no mapa' : 'Marcar no mapa'}
                      </button>
                      <button
                        type="button"
                        onClick={async () => {
                          setLocMsg('');
                          try {
                            const loc = await getDeviceLocation();
                            setForm((prev) => ({ ...prev, latitude: loc.latitude, longitude: loc.longitude, gps_source: 'DEVICE' }));
                          } catch (err) {
                            setLocMsg(err.message);
                          }
                        }}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 text-slate-700 text-xs font-bold hover:bg-slate-50"
                      >
                        <Crosshair className="w-3.5 h-3.5" />
                        Usar minha localização
                      </button>
                      {hasPoint(form) && (
                        <button
                          type="button"
                          onClick={() => setForm((prev) => ({ ...prev, latitude: null, longitude: null, gps_source: '' }))}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 text-slate-500 text-xs font-bold hover:text-rose-600"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          Remover
                        </button>
                      )}
                    </div>
                  )}
                  {locMsg && <div className="text-xs text-rose-600">{locMsg}</div>}
                </div>
              </div>

              <div className="space-y-3">
                <div>
                  <label htmlFor="gpe-title" className="block text-xs font-semibold text-slate-700 mb-1">Título</label>
                  <input id="gpe-title" className={input} value={form.title} disabled={!canEdit} onChange={(e) => setForm({ ...form, title: e.target.value })} />
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label htmlFor="gpe-date" className="block text-xs font-semibold text-slate-700 mb-1">Data</label>
                    <input id="gpe-date" type="date" className={input} value={form.taken_at} disabled={!canEdit} onChange={(e) => setForm({ ...form, taken_at: e.target.value })} />
                  </div>
                  <div>
                    <label htmlFor="gpe-stage" className="block text-xs font-semibold text-slate-700 mb-1">Etapa</label>
                    <select id="gpe-stage" className={input} value={form.stage} disabled={!canEdit} onChange={(e) => setForm({ ...form, stage: e.target.value })}>
                      {!stages.some((s) => s.code === form.stage) && <option value={form.stage}>{form.stage}</option>}
                      {stages.map((s) => (
                        <option key={s.code} value={s.code}>
                          {s.label}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
                <div>
                  <label htmlFor="gpe-area" className="block text-xs font-semibold text-slate-700 mb-1">Local / frente</label>
                  <input id="gpe-area" className={input} value={form.location_area} disabled={!canEdit} onChange={(e) => setForm({ ...form, location_area: e.target.value })} />
                </div>
                <PhotoUsageFields
                  inReport={form.in_report}
                  isService={form.is_service}
                  takenAt={form.taken_at}
                  occurrences={photo.occurrences || []}
                  origin={photo.origin}
                  onChange={(patch) => canEdit && setForm((prev) => ({ ...prev, ...patch }))}
                />
              </div>
            </div>

            {!canEdit && (
              <p className="text-xs text-slate-500">Seu perfil não permite editar fotos do Registro Fotográfico.</p>
            )}
            {error && <div className="p-2.5 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-700">{error}</div>}
            <div className="flex justify-end gap-2">
              <button type="button" onClick={onClose} className="px-4 py-2 rounded-lg border border-slate-300 text-sm font-semibold text-slate-700 hover:bg-slate-50">
                {canEdit ? 'Cancelar' : 'Fechar'}
              </button>
              {canEdit && (
                <button
                  type="button"
                  onClick={save}
                  disabled={saving}
                  className="px-4 py-2 rounded-lg bg-amber-500 hover:bg-amber-600 text-slate-950 text-sm font-bold disabled:opacity-50"
                >
                  {saving ? 'Salvando...' : 'Salvar'}
                </button>
              )}
            </div>
          </>
        )}
      </div>

      {picking && form && (
        <LocationPickerModal
          title={form.title}
          value={hasPoint(form) ? { latitude: Number(form.latitude), longitude: Number(form.longitude) } : null}
          onClose={() => setPicking(false)}
          onSave={(loc) => {
            setForm((prev) => ({
              ...prev,
              latitude: loc ? loc.latitude : null,
              longitude: loc ? loc.longitude : null,
              gps_source: loc ? loc.gps_source || 'MANUAL' : ''
            }));
            setPicking(false);
          }}
        />
      )}
    </div>
  );
}
