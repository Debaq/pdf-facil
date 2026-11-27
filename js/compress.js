// Achicar "inteligente": recomprime solo las fotos que hay dentro del PDF.
// El texto y los dibujos no se tocan, así que siguen nítidos y se pueden copiar.
import { nextFrame } from './util.js';

// Escalones para "que pese menos de…": de mejor calidad a más liviano.
export const IMG_LADDER = [
  { maxSide: 2600, q: 0.88 },
  { maxSide: 2200, q: 0.8 },
  { maxSide: 1800, q: 0.72 },
  { maxSide: 1500, q: 0.64 },
  { maxSide: 1200, q: 0.55 },
  { maxSide: 1000, q: 0.46 },
  { maxSide: 800, q: 0.38 },
  { maxSide: 600, q: 0.3 },
];

/**
 * Busca el escalón de mejor calidad cuyo resultado pesa <= limit.
 * try(i) devuelve el peso (bytes) del escalón i. Devuelve { index, size, smallest } (index -1 si ninguno cumple).
 */
export async function searchLadder(n, limit, tryStep) {
  const sizes = {};
  const test = async (i) => (sizes[i] ??= await tryStep(i));
  if ((await test(0)) <= limit) return { index: 0, smallest: 0 };
  if ((await test(n - 1)) > limit) return { index: -1, smallest: n - 1 };
  let lo = 0, hi = n - 1; // lo no cumple, hi cumple
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if ((await test(mid)) <= limit) hi = mid; else lo = mid;
  }
  return { index: hi, smallest: n - 1 };
}

export const IMG_LEVELS = {
  poco: { maxSide: 2400, q: 0.82 },
  medio: { maxSide: 1700, q: 0.7 },
  mucho: { maxSide: 1100, q: 0.55 },
};

const N = (s) => PDFLib.PDFName.of(s);
const num = (v) => (v && typeof v.asNumber === 'function' ? v.asNumber() : null);

function filters(dict) {
  const f = dict.lookup(N('Filter'));
  if (!f) return [];
  if (f instanceof PDFLib.PDFName) return [f.decodeText()];
  if (f instanceof PDFLib.PDFArray) return f.asArray().map((x) => x.decodeText?.() ?? '');
  return ['?'];
}

/** Canales de color (1 = gris, 3 = color) o null si es un espacio de color que no conviene tocar. */
function channels(dict) {
  const cs = dict.lookup(N('ColorSpace'));
  if (cs instanceof PDFLib.PDFName) return { DeviceRGB: 3, DeviceGray: 1 }[cs.decodeText()] ?? null;
  if (cs instanceof PDFLib.PDFArray) {
    const kind = cs.lookup(0)?.decodeText?.();
    if (kind === 'ICCBased') {
      const n = num(cs.lookup(1)?.dict?.lookup(N('N')));
      return n === 1 || n === 3 ? n : null;
    }
    if (kind === 'CalRGB') return 3;
    if (kind === 'CalGray') return 1;
  }
  return null;
}

/** Lista las imágenes que se pueden recomprimir, de la más pesada a la más liviana. */
export function listImages(lib) {
  const out = [];
  let total = 0;
  for (const [ref, obj] of lib.context.enumerateIndirectObjects()) {
    if (!(obj instanceof PDFLib.PDFRawStream)) continue;
    const d = obj.dict;
    if (d.lookup(N('Subtype')) !== N('Image')) continue;
    const size = obj.contents.length;
    total += size;
    // Máscaras, rangos de color y transparencias por color exacto: mejor no tocarlas.
    if (d.lookup(N('ImageMask'))?.asBoolean?.() || d.lookup(N('Decode')) || d.lookup(N('Mask')) instanceof PDFLib.PDFArray) continue;
    const w = num(d.lookup(N('Width')));
    const h = num(d.lookup(N('Height')));
    const bpc = num(d.lookup(N('BitsPerComponent')));
    const ch = channels(d);
    const f = filters(d);
    if (!w || !h || bpc !== 8 || !ch || size < 20_000) continue;
    let kind = null;
    if (f.length === 1 && f[0] === 'DCTDecode') kind = 'jpeg';
    else if (f.length === 1 && f[0] === 'FlateDecode' && !(num(d.lookup(N('DecodeParms'))?.lookup?.(N('Predictor'))) > 1)) kind = 'flate';
    if (!kind) continue;
    out.push({ ref, obj, w, h, ch, kind, size });
  }
  out.sort((a, b) => b.size - a.size);
  return { images: out, imageBytes: total };
}

async function inflate(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** Decodifica una imagen del PDF a algo dibujable en un canvas. */
async function decode(img) {
  if (img.kind === 'jpeg') {
    return createImageBitmap(new Blob([img.obj.contents], { type: 'image/jpeg' }));
  }
  const raw = await inflate(img.obj.contents);
  if (raw.length < img.w * img.h * img.ch) throw new Error('datos incompletos');
  const data = new ImageData(img.w, img.h);
  const px = data.data;
  for (let i = 0, j = 0; i < img.w * img.h; i++, j += img.ch) {
    const k = i * 4;
    if (img.ch === 3) {
      px[k] = raw[j]; px[k + 1] = raw[j + 1]; px[k + 2] = raw[j + 2];
    } else {
      px[k] = px[k + 1] = px[k + 2] = raw[j];
    }
    px[k + 3] = 255;
  }
  return createImageBitmap(data);
}

async function encode(bmp, { maxSide, q }) {
  const k = Math.min(1, maxSide / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(bmp.width * k));
  c.height = Math.max(1, Math.round(bmp.height * k));
  const g = c.getContext('2d');
  g.imageSmoothingQuality = 'high';
  g.drawImage(bmp, 0, 0, c.width, c.height);
  const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', q));
  c.width = c.height = 0;
  return { bytes: new Uint8Array(await blob.arrayBuffer()), width: Math.round(bmp.width * k), height: Math.round(bmp.height * k) };
}

/**
 * Estima cuánto pesaría el PDF con cada nivel, probando con algunas de las imágenes más pesadas.
 * Devuelve { poco, medio, mucho } en bytes, o null si no hay fotos que achicar.
 */
export async function estimate(lib, fileSize) {
  const { images } = listImages(lib);
  if (!images.length) return null;
  const all = images.reduce((s, i) => s + i.size, 0);
  const sample = images.slice(0, 6);
  const sampleSize = sample.reduce((s, i) => s + i.size, 0);
  const res = {};
  const after = { poco: 0, medio: 0, mucho: 0 };
  for (const img of sample) {
    let bmp;
    try {
      bmp = await decode(img);
    } catch {
      for (const l in after) after[l] += img.size;
      continue;
    }
    for (const l in IMG_LEVELS) {
      const e = await encode(bmp, IMG_LEVELS[l]);
      after[l] += Math.min(img.size, e.bytes.length);
    }
    bmp.close?.();
    await nextFrame();
  }
  for (const l in after) {
    const ratio = after[l] / sampleSize;
    res[l] = Math.max(fileSize * 0.02, fileSize - all + all * ratio);
  }
  return res;
}

/** `level` es 'poco' | 'medio' | 'mucho' o un objeto { maxSide, q }. */
/** Recomprime las imágenes de `lib` (lo modifica). Devuelve cuántas se cambiaron. */
export async function compressImages(lib, level, onProgress) {
  const { images } = listImages(lib);
  const ctx = lib.context;
  let changed = 0;
  for (let i = 0; i < images.length; i++) {
    const img = images[i];
    onProgress?.(i, images.length);
    let bmp;
    try {
      bmp = await decode(img);
    } catch {
      continue; // imagen rara: se deja como estaba
    }
    const e = await encode(bmp, typeof level === 'string' ? IMG_LEVELS[level] : level);
    bmp.close?.();
    if (e.bytes.length > img.size * 0.9) continue; // no vale la pena
    const d = img.obj.dict;
    const s = ctx.stream(e.bytes, {
      Type: 'XObject',
      Subtype: 'Image',
      Width: e.width,
      Height: e.height,
      ColorSpace: 'DeviceRGB',
      BitsPerComponent: 8,
      Filter: 'DCTDecode',
    });
    for (const key of ['SMask', 'Mask', 'Interpolate', 'Intent', 'Name']) {
      const v = d.get(N(key));
      if (v) s.dict.set(N(key), v);
    }
    ctx.assign(img.ref, s);
    changed++;
    if (i % 3 === 0) await nextFrame();
  }
  return changed;
}
