import React, { useEffect, useRef } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import 'leaflet.markercluster';
import 'leaflet.markercluster/dist/MarkerCluster.css';
import 'leaflet.markercluster/dist/MarkerCluster.Default.css';

// Mapa do Registro Fotográfico (Leaflet + OpenStreetMap, satélite Esri). Sem custo e sem chave de API.
//
// Modos:
//  - points: fotos como pinos com miniatura (agrupados quando próximos) — onOpen(id) ao tocar em "Abrir foto";
//  - value + onPick: um pino editável (toque no mapa ou arraste o pino para marcar a posição).

export const DEFAULT_CENTER = [-24.6, -51.6]; // Paraná, quando ainda não há nenhuma foto com localização
const DEFAULT_ZOOM = 7;

function baseLayers() {
  const street = L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19,
    attribution: '&copy; colaboradores do OpenStreetMap'
  });
  const satellite = L.tileLayer(
    'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
    { maxZoom: 19, attribution: 'Imagens &copy; Esri, Maxar, Earthstar Geographics' }
  );
  return { Mapa: street, 'Satélite': satellite };
}

const escapeHtml = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

const pinIcon = L.divIcon({
  className: 'axis-pin',
  html: '<span class="axis-pin-dot"></span>',
  iconSize: [28, 28],
  iconAnchor: [14, 28]
});

function thumbIcon(url, color) {
  const c = /^#[0-9a-f]{6}$/i.test(color || '') ? color : '';
  return L.divIcon({
    className: 'axis-thumb-pin',
    html: `<span class="axis-thumb-img" style="background-image:url('${encodeURI(url || '')}')${
      c ? `;border-color:${c};--pin:${c}` : ''
    }"></span>`,
    iconSize: [44, 52],
    iconAnchor: [22, 52],
    popupAnchor: [0, -48]
  });
}

export default function PhotoMap({
  points = [],
  onOpen,
  openLabel = 'Abrir foto',
  value = null,
  onPick,
  center,
  satellite = false,
  className = 'h-64',
  fitKey
}) {
  const elRef = useRef(null);
  const mapRef = useRef(null);
  const groupRef = useRef(null);
  const pickRef = useRef(null);
  const onPickRef = useRef(onPick);
  const onOpenRef = useRef(onOpen);
  onPickRef.current = onPick;
  onOpenRef.current = onOpen;

  // Cria o mapa uma vez.
  useEffect(() => {
    const layers = baseLayers();
    const start = value ? [value.latitude, value.longitude] : center || DEFAULT_CENTER;
    const map = L.map(elRef.current, {
      center: start,
      zoom: value ? 17 : center ? 14 : DEFAULT_ZOOM,
      layers: [satellite ? layers['Satélite'] : layers.Mapa],
      attributionControl: true
    });
    map.attributionControl.setPrefix(false);
    L.control.layers(layers, null, { position: 'topright' }).addTo(map);
    mapRef.current = map;

    if (onPickRef.current) {
      map.on('click', (e) => onPickRef.current?.(e.latlng.lat, e.latlng.lng));
    }

    // Leaflet precisa recalcular o tamanho quando o mapa abre dentro de um modal.
    const ro = new ResizeObserver(() => map.invalidateSize());
    ro.observe(elRef.current);
    return () => {
      ro.disconnect();
      map.remove();
      mapRef.current = null;
      groupRef.current = null;
      pickRef.current = null;
    };
  }, []);

  // Pinos das fotos.
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (groupRef.current) {
      groupRef.current.remove();
      groupRef.current = null;
    }
    if (!points.length) return;
    const group = L.markerClusterGroup({ showCoverageOnHover: false, maxClusterRadius: 45 });
    points.forEach((p) => {
      const m = L.marker([p.latitude, p.longitude], { icon: p.thumb ? thumbIcon(p.thumb, p.color) : pinIcon, title: p.title });
      if (onOpenRef.current) {
        const html = `
          <div class="axis-popup">
            ${p.thumb ? `<img src="${encodeURI(p.thumb)}" alt="" />` : ''}
            <strong>${escapeHtml(p.title)}</strong>
            ${p.subtitle ? `<span>${escapeHtml(p.subtitle)}</span>` : ''}
            <button type="button" data-photo-id="${escapeHtml(p.id)}">${escapeHtml(openLabel)}</button>
          </div>`;
        m.bindPopup(html, { minWidth: 200, maxWidth: 240 });
        m.on('popupopen', (e) => {
          const btn = e.popup.getElement()?.querySelector('button[data-photo-id]');
          if (btn) btn.onclick = () => onOpenRef.current?.(p.id);
        });
      }
      group.addLayer(m);
    });
    group.addTo(map);
    groupRef.current = group;
    if (points.length === 1) {
      map.setView([points[0].latitude, points[0].longitude], 17);
    } else {
      map.fitBounds(group.getBounds(), { padding: [40, 40], maxZoom: 17 });
    }
    // fitKey: refaz o enquadramento quando os filtros mudam.
  }, [points, fitKey, openLabel]);

  // Pino editável (marcar localização).
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !onPick) return;
    if (!value) {
      if (pickRef.current) {
        pickRef.current.remove();
        pickRef.current = null;
      }
      return;
    }
    const ll = [value.latitude, value.longitude];
    if (!pickRef.current) {
      const m = L.marker(ll, { icon: pinIcon, draggable: true }).addTo(map);
      m.on('dragend', () => {
        const pos = m.getLatLng();
        onPickRef.current?.(pos.lat, pos.lng);
      });
      pickRef.current = m;
    } else {
      pickRef.current.setLatLng(ll);
    }
    if (!map.getBounds().contains(ll)) map.setView(ll, Math.max(map.getZoom(), 16));
  }, [value?.latitude, value?.longitude]);

  return <div ref={elRef} className={`w-full rounded-xl overflow-hidden border border-slate-200 z-0 ${className}`} />;
}
