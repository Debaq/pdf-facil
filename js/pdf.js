// Lectura (pdf.js) y escritura (pdf-lib) de PDF. Todo ocurre en el navegador.
import * as pdfjs from '../vendor/pdfjs/pdf.min.mjs';
import { UserError, nextFrame } from './util.js';

const BASE = new URL('../vendor/pdfjs/', import.meta.url).href;
pdfjs.GlobalWorkerOptions.workerSrc = `${BASE}pdf.worker.min.mjs`;

/** Capa de texto de pdf.js (texto seleccionable sobre la página). */
export const TextLayer = pdfjs.TextLayer;

const isPdfFile = (f) => f.type === 'application/pdf' || /\.pdf$/i.test(f.name);
export const isImageFile = (f) => f.type.startsWith('image/') || /\.(jpe?g|png|webp|gif|bmp|avif)$/i.test(f.name);

/** El PDF pide contraseña. `wrong` = se dio una contraseña y no era. */
export class NeedsPassword extends UserError {
  constructor(name, wrong) {
    super(wrong ? 'Esa contraseña no es la correcta.' : `"${name}" tiene contraseña.`);
    this.wrong = wrong;
  }
}

/**
 * Abre un PDF. Devuelve una "fuente" con los bytes originales (para pdf-lib)
 * y el documento de pdf.js (para dibujar miniaturas).
 * Con `allowLocked`, un PDF con contraseña lanza NeedsPassword en vez de un aviso.
 */
export async function openPdf(file, { password, allowLocked = false } = {}) {
  if (!isPdfFile(file)) throw new UserError(`"${file.name}" no es un PDF.`);
  const bytes = new Uint8Array(await file.arrayBuffer());
  let doc;
  try {
    doc = await pdfjs.getDocument({
      data: bytes.slice(), // pdf.js se queda con la copia
      password,
      cMapUrl: `${BASE}cmaps/`,
      cMapPacked: true,
      standardFontDataUrl: `${BASE}standard_fonts/`,
      wasmUrl: `${BASE}wasm/`,
      iccUrl: `${BASE}iccs/`,
      enableXfa: false,
    }).promise;
  } catch (e) {
    if (e?.name === 'PasswordException') {
      if (allowLocked) throw new NeedsPassword(file.name, e.code === pdfjs.PasswordResponses.INCORRECT_PASSWORD);
      throw new UserError(`"${file.name}" tiene contraseña. Quítasela primero con la herramienta "Contraseña" del menú.`);
    }
    throw new UserError(`"${file.name}" no se pudo abrir. Puede que esté dañado o que no sea un PDF de verdad.`);
  }
  return { name: file.name, size: file.size, bytes, doc, numPages: doc.numPages, lib: null };
}

/** Vista de la página a escala 1 (puntos, origen arriba-izquierda, con su rotación). */
export async function viewport1(src, pageNum) {
  const page = await src.doc.getPage(pageNum);
  return page.getViewport({ scale: 1 });
}

/** ¿La página ya tiene texto seleccionable? */
export async function pageHasText(src, pageNum) {
  const page = await src.doc.getPage(pageNum);
  const tc = await page.getTextContent();
  return tc.items.reduce((n, it) => n + (it.str?.trim().length || 0), 0) > 20;
}

/** Tamaño de la página en puntos, ya considerando su rotación propia. */
export async function pageSize(src, pageNum) {
  const page = await src.doc.getPage(pageNum);
  const vp = page.getViewport({ scale: 1 });
  return { width: vp.width, height: vp.height };
}

/**
 * Dibuja una página en un canvas. Usa `width` (px) o `scale`.
 * `maxPixels` evita canvas gigantes que el navegador no soporta.
 */
export async function renderPage(src, pageNum, { width, scale, maxPixels = 16e6 } = {}) {
  const page = await src.doc.getPage(pageNum);
  const base = page.getViewport({ scale: 1 });
  let s = scale ?? width / base.width;
  const px = base.width * base.height * s * s;
  if (px > maxPixels) s *= Math.sqrt(maxPixels / px);
  const viewport = page.getViewport({ scale: s });
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.floor(viewport.width));
  canvas.height = Math.max(1, Math.floor(viewport.height));
  await page.render({ canvas, viewport, background: '#ffffff' }).promise;
  page.cleanup();
  return canvas;
}

// ---- Miniaturas perezosas: se dibujan solo cuando aparecen en pantalla, de a una.
let queue = Promise.resolve();
const observer = new IntersectionObserver(
  (entries) => {
    for (const e of entries) {
      if (!e.isIntersecting) continue;
      observer.unobserve(e.target);
      const job = e.target._thumbJob;
      queue = queue.then(job).catch(() => {});
    }
  },
  { rootMargin: '400px' },
);

/** Coloca en `holder` la miniatura de la página cuando sea visible. */
export function lazyThumb(holder, src, pageNum, width = 220) {
  holder.classList.add('loading');
  holder._thumbJob = async () => {
    if (!holder.isConnected) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const canvas = await renderPage(src, pageNum, { width: width * dpr });
    holder.replaceChildren(canvas);
    holder.classList.remove('loading');
  };
  observer.observe(holder);
}

/**
 * Documento de pdf-lib para escribir. Si el PDF trae restricciones (cifrado sin
 * contraseña de apertura), primero se le quitan con qpdf; si no, saldría ilegible.
 */
export async function libDoc(src, { fresh = false } = {}) {
  if (src.lib && !fresh) return src.lib;
  let lib;
  try {
    lib = await PDFLib.PDFDocument.load(src.bytes, { ignoreEncryption: true, updateMetadata: false });
    if (lib.isEncrypted) {
      const { decrypt } = await import('./qpdf.js');
      src.bytes = await decrypt(src.bytes, '');
      lib = await PDFLib.PDFDocument.load(src.bytes, { updateMetadata: false });
    }
  } catch (e) {
    if (e instanceof UserError) throw e;
    throw new UserError(`No se pudo procesar "${src.name}". Puede que esté protegido o dañado.`);
  }
  if (!fresh) src.lib = lib;
  return lib;
}

/**
 * Arma un PDF nuevo con las páginas indicadas, en ese orden.
 * refs: [{ src, index (desde 0), rotate (0/90/180/270 extra) }]
 * o bien { make: async (out) => página ya agregada a out, rotate } para hojas creadas al vuelo.
 */
export async function buildPdf(refs, onProgress) {
  const out = await PDFLib.PDFDocument.create();
  // Copiar todas las páginas de cada fuente de una vez evita duplicar fuentes e imágenes.
  const copied = new Map();
  const bySrc = new Map();
  for (const r of refs) {
    if (r.make) continue; // página creada al vuelo (hoja en blanco, foto)
    if (!bySrc.has(r.src)) bySrc.set(r.src, new Set());
    bySrc.get(r.src).add(r.index);
  }
  let done = 0;
  for (const [src, set] of bySrc) {
    const lib = await libDoc(src);
    const indices = [...set];
    const pages = await out.copyPages(lib, indices);
    indices.forEach((idx, i) => copied.set(srcKey(src, idx), pages[i]));
    done += indices.length;
    onProgress?.(done, refs.length);
    await nextFrame();
  }
  for (const r of refs) {
    const page = r.make ? await r.make(out) : copied.get(srcKey(r.src, r.index));
    if (r.rotate) page.setRotation(PDFLib.degrees((page.getRotation().angle + r.rotate) % 360));
    if (!r.make) out.addPage(page);
  }
  out.setProducer('PDF Fácil');
  out.setCreator('PDF Fácil');
  return out.save();
}

const srcIds = new WeakMap();
let srcCounter = 0;
function srcKey(src, idx) {
  if (!srcIds.has(src)) srcIds.set(src, ++srcCounter);
  return `${srcIds.get(src)}:${idx}`;
}

export const pdfBlob = (bytes) => new Blob([bytes], { type: 'application/pdf' });

export function canvasToBlob(canvas, type = 'image/jpeg', quality = 0.9) {
  return new Promise((res, rej) => canvas.toBlob((b) => (b ? res(b) : rej(new Error('canvas vacío'))), type, quality));
}

/** Campos de formulario (widgets) de una página, según pdf.js. */
export async function pageFields(src, pageNum) {
  const page = await src.doc.getPage(pageNum);
  const anns = await page.getAnnotations({ intent: 'display' });
  return anns.filter((a) => a.annotationType === 20 && a.fieldName && ['Tx', 'Btn', 'Ch'].includes(a.fieldType) && !a.pushButton);
}

/** Trozos de texto de una página con su posición (coordenadas PDF). */
export async function pageTextItems(src, pageNum) {
  const page = await src.doc.getPage(pageNum);
  const tc = await page.getTextContent();
  return tc.items.filter((it) => it.str);
}
