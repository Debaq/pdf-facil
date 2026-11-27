// Sacar el texto de un PDF ya ordenado: líneas, párrafos y títulos (por tamaño de letra).
// Lo usan "PDF a texto o Word", "Leer en voz alta" e "Índice o marcadores".
// Todas las cajas (box) vienen en puntos de la vista de la página a escala 1 (origen arriba-izquierda).
import { pageTextItems, viewport1 } from './pdf.js';
import { nextFrame } from './util.js';

const median = (a) => (a.length ? [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)] : 0);

/** Líneas de una página, de arriba abajo, con su texto, tamaño de letra y caja. */
export async function pageLines(src, pageNum) {
  const items = await pageTextItems(src, pageNum);
  const vp = await viewport1(src, pageNum);
  const raw = items
    .map((it) => {
      const [a, b, , , x, y] = it.transform;
      return { str: it.str, x, y, w: it.width || 0, size: Math.hypot(a, b) || it.height || 10 };
    })
    .filter((it) => it.size > 0.5);
  raw.sort((p, q) => q.y - p.y || p.x - q.x);
  const rows = [];
  for (const it of raw) {
    const row = rows.find((r) => Math.abs(r.y - it.y) <= 0.4 * Math.min(r.size, it.size));
    if (row) row.items.push(it);
    else rows.push({ y: it.y, size: it.size, items: [it] });
  }
  const lines = [];
  for (const r of rows) {
    r.items.sort((p, q) => p.x - q.x);
    let text = '';
    let prev = null;
    const weight = new Map();
    for (const it of r.items) {
      if (prev && !/\s$/.test(text) && !/^\s/.test(it.str) && it.x - (prev.x + prev.w) > 0.2 * Math.min(prev.size, it.size)) text += ' ';
      text += it.str;
      prev = it;
      const k = Math.round(it.size * 2) / 2;
      weight.set(k, (weight.get(k) || 0) + it.str.trim().length);
    }
    text = text.replace(/\s+/g, ' ').trim();
    if (!text) continue;
    const size = [...weight.entries()].sort((p, q) => q[1] - p[1])[0]?.[0] || r.size;
    const x0 = r.items[0].x;
    const last = r.items[r.items.length - 1];
    const x1 = Math.max(x0 + 1, last.x + last.w);
    const c1 = vp.convertToViewportPoint(x0, r.y - 0.22 * size);
    const c2 = vp.convertToViewportPoint(x1, r.y + 0.9 * size);
    lines.push({
      text,
      size,
      y: r.y,
      box: { x: Math.min(c1[0], c2[0]), y: Math.min(c1[1], c2[1]), w: Math.abs(c2[0] - c1[0]), h: Math.abs(c2[1] - c1[1]) },
    });
  }
  return lines;
}

const unionBox = (bs) => {
  const x0 = Math.min(...bs.map((b) => b.x));
  const y0 = Math.min(...bs.map((b) => b.y));
  const x1 = Math.max(...bs.map((b) => b.x + b.w));
  const y1 = Math.max(...bs.map((b) => b.y + b.h));
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
};

/** Junta líneas en párrafos: corta por espacio vertical grande o por cambio de tamaño de letra. */
export function groupParagraphs(lines, body) {
  const paras = [];
  let cur = null;
  let prev = null;
  for (const ln of lines) {
    const gap = prev ? prev.y - ln.y : 0;
    const sizeJump = prev && Math.abs(ln.size - prev.size) > 0.15 * prev.size;
    if (!cur || gap > 1.55 * prev.size || sizeJump || gap < -2) {
      cur = { lines: [ln] };
      paras.push(cur);
    } else cur.lines.push(ln);
    prev = ln;
  }
  return paras.map((p) => {
    let text = '';
    for (const ln of p.lines) {
      if (!text) text = ln.text;
      else if (/[A-Za-zÁÉÍÓÚÜÑáéíóúüñ]-$/.test(text) && /^[a-záéíóúüñ]/.test(ln.text)) text = text.slice(0, -1) + ln.text;
      else text += ' ' + ln.text;
    }
    const size = median(p.lines.map((l) => l.size));
    return { text, size, heading: body > 0 && size >= body * 1.15 && text.length <= 140, box: unionBox(p.lines.map((l) => l.box)) };
  });
}

/**
 * Lee todo el texto del PDF. Devuelve { pages: [{ lines, paras, ocr }], body }.
 * Se guarda en src para no repetirlo.
 */
export async function readDocText(src, onProgress) {
  if (src._text) return src._text;
  const pages = [];
  const weight = new Map();
  for (let p = 1; p <= src.numPages; p++) {
    onProgress?.(p - 1, src.numPages);
    const lines = await pageLines(src, p);
    for (const l of lines) {
      const k = Math.round(l.size * 2) / 2;
      weight.set(k, (weight.get(k) || 0) + l.text.length);
    }
    pages.push({ lines, paras: [], ocr: false });
    if (p % 4 === 0) await nextFrame();
  }
  const body = [...weight.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || 0;
  pages.forEach((pg) => (pg.paras = groupParagraphs(pg.lines, body)));
  src._text = { pages, body };
  return src._text;
}

/** Páginas (desde 1) sin texto casi nada de texto: escaneos. */
export const emptyPages = (doc) => doc.pages.map((pg, i) => (pg.paras.reduce((n, p) => n + p.text.length, 0) < 20 && !pg.ocr ? i + 1 : 0)).filter(Boolean);

/** Guarda lo que leyó el OCR para una página: paras = [{ text, box }]. */
export function setOcrPage(doc, pageNum, paras) {
  const pg = doc.pages[pageNum - 1];
  pg.ocr = true;
  pg.paras = paras.map((p) => ({ text: p.text, size: doc.body || 11, heading: false, box: p.box }));
}

/** Texto plano de todo el documento (una línea en blanco entre párrafos). */
export function plainText(doc, { withPages = true } = {}) {
  const out = [];
  doc.pages.forEach((pg, i) => {
    if (!pg.paras.length) return;
    if (withPages) out.push(`--- Página ${i + 1} ---`);
    out.push(pg.paras.map((p) => p.text).join('\n\n'));
  });
  return out.join('\n\n');
}
