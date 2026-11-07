// Utilitários de imagem do Registro Fotográfico: compressão no navegador antes do upload
// e formatação de tamanho de arquivo.
//
// Resolução alvo: lado maior de 2048 px, JPEG qualidade 0,82.
// No relatório fotográfico (A4), uma foto ocupa no máximo ~17 cm de largura (1 foto por página);
// 2048 px nessa largura dão ~300 dpi, e nos layouts de 2 a 6 fotos por página sobra resolução.
// Uma foto de celular de 12 MP (4000×3000, 3–6 MB) cai para algo entre 300 KB e 900 KB.

export const PHOTO_MAX_DIMENSION = 2048;
export const PHOTO_JPEG_QUALITY = 0.82;

// Formatos que não devem ser recomprimidos (GIF animado, SVG vetorial).
const SKIP_TYPES = ['image/gif', 'image/svg+xml'];

export function formatBytes(bytes) {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n <= 0) return '';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / (1024 * 1024)).toLocaleString('pt-BR', { maximumFractionDigits: 1, minimumFractionDigits: 1 })} MB`;
}

function loadImage(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => resolve({ img, url });
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('Não foi possível ler a imagem.'));
    };
    img.src = url;
  });
}

/**
 * Redimensiona (lado maior ≤ PHOTO_MAX_DIMENSION) e comprime a foto para JPEG.
 * Mantém o arquivo original quando ele já é menor que o resultado ou quando o formato não se aplica.
 * Retorna { file, originalSize, width, height, compressed }.
 */
export async function compressPhoto(file, { maxDimension = PHOTO_MAX_DIMENSION, quality = PHOTO_JPEG_QUALITY } = {}) {
  const originalSize = file.size;
  if (!file.type.startsWith('image/') || SKIP_TYPES.includes(file.type)) {
    return { file, originalSize, width: null, height: null, compressed: false };
  }

  let loaded;
  try {
    loaded = await loadImage(file);
  } catch {
    // Formato que o navegador não decodifica (ex.: HEIC em alguns navegadores): envia como está.
    return { file, originalSize, width: null, height: null, compressed: false };
  }

  const { img, url } = loaded;
  try {
    // Os navegadores atuais já aplicam a orientação EXIF ao desenhar a imagem.
    const srcW = img.naturalWidth;
    const srcH = img.naturalHeight;
    const scale = Math.min(1, maxDimension / Math.max(srcW, srcH));
    const width = Math.max(1, Math.round(srcW * scale));
    const height = Math.max(1, Math.round(srcH * scale));

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    // Fundo branco para PNGs com transparência (JPEG não tem canal alfa).
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, width, height);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, 0, 0, width, height);

    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality));
    if (!blob || (blob.size >= originalSize && scale === 1)) {
      return { file, originalSize, width: srcW, height: srcH, compressed: false };
    }

    const baseName = (file.name || 'foto').replace(/\.[^/.]+$/, '');
    const out = new File([blob], `${baseName}.jpg`, { type: 'image/jpeg', lastModified: file.lastModified || Date.now() });
    return { file: out, originalSize, width, height, compressed: true };
  } finally {
    URL.revokeObjectURL(url);
  }
}

// Celular/tablet: qualquer tela de toque. Não basta '(pointer: coarse)': alguns Android
// (ex.: Samsung com caneta/teclado) informam ponteiro principal 'fine'.
export function isTouchDevice() {
  if (typeof window === 'undefined') return false;
  const nav = window.navigator || {};
  if (nav.userAgentData && nav.userAgentData.mobile) return true;
  if (/Android|iPhone|iPad|iPod|Mobile/i.test(nav.userAgent || '')) return true;
  if (window.matchMedia && (window.matchMedia('(pointer: coarse)').matches || window.matchMedia('(any-pointer: coarse)').matches)) {
    return true;
  }
  return (nav.maxTouchPoints || 0) > 0;
}
