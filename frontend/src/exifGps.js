// Leitura das coordenadas GPS (EXIF) de uma foto JPEG, sem dependências.
// Lida ANTES da compressão (compressPhoto redesenha a foto num canvas e o EXIF se perde).
// O mesmo algoritmo existe em backend/src/exifGps.js (recuperação das fotos já enviadas).

const MAX_HEAD_BYTES = 512 * 1024; // o bloco EXIF (APP1) fica no começo do arquivo

export function parseGpsFromView(dv) {
  try {
    if (dv.byteLength < 4 || dv.getUint16(0) !== 0xffd8) return null;
    let offset = 2;
    while (offset + 4 <= dv.byteLength) {
      if (dv.getUint8(offset) !== 0xff) return null;
      const marker = dv.getUint8(offset + 1);
      if (marker === 0xda || marker === 0xd9) return null;
      const size = dv.getUint16(offset + 2);
      if (
        marker === 0xe1 &&
        offset + 10 <= dv.byteLength &&
        dv.getUint32(offset + 4) === 0x45786966 && // "Exif"
        dv.getUint16(offset + 8) === 0
      ) {
        return parseTiff(dv, offset + 10);
      }
      offset += 2 + size;
    }
  } catch {
    return null;
  }
  return null;
}

function parseTiff(dv, tiff) {
  const order = dv.getUint16(tiff);
  if (order !== 0x4949 && order !== 0x4d4d) return null;
  const le = order === 0x4949;
  const u16 = (o) => dv.getUint16(o, le);
  const u32 = (o) => dv.getUint32(o, le);
  if (u16(tiff + 2) !== 42) return null;

  const findEntry = (ifd, tag) => {
    const count = u16(ifd);
    for (let i = 0; i < count; i++) {
      const e = ifd + 2 + i * 12;
      if (u16(e) === tag) return e;
    }
    return null;
  };

  const ifd0 = tiff + u32(tiff + 4);
  const gpsPtr = findEntry(ifd0, 0x8825);
  if (gpsPtr === null) return null;
  const gpsIfd = tiff + u32(gpsPtr + 8);

  const ref = (tag) => {
    const e = findEntry(gpsIfd, tag);
    return e === null ? '' : String.fromCharCode(dv.getUint8(e + 8));
  };
  const dms = (tag) => {
    const e = findEntry(gpsIfd, tag);
    if (e === null || u16(e + 2) !== 5 || u32(e + 4) < 3) return null; // RATIONAL x3
    const base = tiff + u32(e + 8);
    const r = (k) => {
      const den = u32(base + k * 8 + 4);
      return den ? u32(base + k * 8) / den : 0;
    };
    return r(0) + r(1) / 60 + r(2) / 3600;
  };

  let lat = dms(2);
  let lng = dms(4);
  if (lat === null || lng === null || !Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  if (ref(1) === 'S') lat = -lat;
  if (ref(3) === 'W') lng = -lng;
  if (Math.abs(lat) > 90 || Math.abs(lng) > 180 || (lat === 0 && lng === 0)) return null;
  return { latitude: Number(lat.toFixed(7)), longitude: Number(lng.toFixed(7)) };
}

/** Retorna { latitude, longitude } ou null quando a foto não tem GPS (ou não é JPEG). */
export async function readGpsFromFile(file) {
  try {
    if (!file || !/jpe?g/i.test(file.type || file.name || '')) return null;
    const buf = await file.slice(0, MAX_HEAD_BYTES).arrayBuffer();
    return parseGpsFromView(new DataView(buf));
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Utilitários de localização (mapa do Registro Fotográfico)
// ---------------------------------------------------------------------------
export const GPS_SOURCE_LABELS = {
  EXIF: 'GPS da foto',
  DEVICE: 'Localização do celular no envio',
  MANUAL: 'Marcada no mapa'
};

export const hasGps = (p) =>
  p && p.latitude !== null && p.latitude !== undefined && p.latitude !== '' &&
  p.longitude !== null && p.longitude !== undefined && p.longitude !== '' &&
  Number.isFinite(Number(p.latitude)) && Number.isFinite(Number(p.longitude));

export const formatCoords = (lat, lng) =>
  `${Number(lat).toFixed(6)}, ${Number(lng).toFixed(6)}`;

export const googleMapsUrl = (lat, lng) =>
  `https://www.google.com/maps/search/?api=1&query=${Number(lat).toFixed(7)},${Number(lng).toFixed(7)}`;

/** Localização atual do aparelho. Rejeita com mensagem em português. */
export function getDeviceLocation() {
  return new Promise((resolve, reject) => {
    if (typeof window !== 'undefined' && !window.isSecureContext) {
      reject(new Error('A localização do aparelho só funciona com o sistema aberto em HTTPS.'));
      return;
    }
    if (!navigator.geolocation) {
      reject(new Error('Este navegador não informa a localização.'));
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) =>
        resolve({
          latitude: Number(pos.coords.latitude.toFixed(7)),
          longitude: Number(pos.coords.longitude.toFixed(7)),
          accuracy: pos.coords.accuracy
        }),
      (err) =>
        reject(
          new Error(
            err.code === 1
              ? 'Permissão de localização negada. Libere a localização para este site no navegador.'
              : 'Não foi possível obter a localização do aparelho.'
          )
        ),
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 60000 }
    );
  });
}
