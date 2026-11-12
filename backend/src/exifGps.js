// Leitura das coordenadas GPS (EXIF) de uma foto JPEG, sem dependências.
// O mesmo algoritmo existe em frontend/src/exifGps.js (o navegador lê o GPS antes de comprimir a foto).
const fs = require('node:fs');

const MAX_HEAD_BYTES = 512 * 1024; // o bloco EXIF (APP1) fica no começo do arquivo

function parseGpsFromView(dv) {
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

function readGpsFromFile(filePath) {
  let fd;
  try {
    fd = fs.openSync(filePath, 'r');
    const buf = Buffer.alloc(MAX_HEAD_BYTES);
    const n = fs.readSync(fd, buf, 0, MAX_HEAD_BYTES, 0);
    return parseGpsFromView(new DataView(buf.buffer, buf.byteOffset, n));
  } catch {
    return null;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

module.exports = { readGpsFromFile, parseGpsFromView };
