// Word y Excel a PDF, todo en el equipo.
// Word: docx-preview dibuja el documento como HTML; luego se recorre ese HTML (textos, fondos, bordes y fotos
// con sus posiciones reales) y se escribe un PDF con pdf-lib: el texto queda como texto (seleccionable y nítido).
// Excel: SheetJS lee las hojas, se arma una tabla HTML y se escribe igual, ajustada al ancho de la hoja.
import { UserError, nextFrame } from './util.js';

const BASE = new URL('../vendor/office/', import.meta.url).href;
const SHEETS = { a4: [595.28, 841.89], carta: [612, 792] };
const PT = 0.75; // 1 px CSS = 0,75 pt

// ---------- Librerías (solo se cargan al usar esta herramienta) ----------
const loaded = new Map();
function loadScript(name) {
  if (!loaded.has(name)) {
    loaded.set(
      name,
      new Promise((resolve, reject) => {
        const s = document.createElement('script');
        s.src = BASE + name;
        s.onload = resolve;
        s.onerror = () => {
          loaded.delete(name);
          reject(new UserError('No se pudo cargar el lector de documentos. Revisa tu conexión y vuelve a intentar.'));
        };
        document.head.append(s);
      }),
    );
  }
  return loaded.get(name);
}
const loadDocx = async () => (await loadScript('docx-preview.min.js'), window.docx);
const loadXlsx = async () => (await loadScript('xlsx.core.min.js'), window.XLSX);

export const OLD_MSG = (what) => `Este es un archivo antiguo de ${what}, que no se puede leer aquí. Ábrelo en ${what} y guárdalo como ${what === 'Word' ? '.docx' : '.xlsx'}, o usa "Guardar como PDF".`;

/** 'word' | 'excel' | 'oldword' | 'oldexcel' | null según el nombre del archivo. */
export function officeKind(file) {
  const n = file.name.toLowerCase();
  if (/\.docx?m?$/.test(n) && !/\.doc$/.test(n)) return 'word';
  if (/\.(xlsx|xlsm|ods)$/.test(n)) return 'excel';
  if (/\.doc$/.test(n)) return 'oldword';
  if (/\.(xls|xlsb)$/.test(n)) return 'oldexcel';
  if (/\.(odt|rtf)$/.test(n)) return 'oldword';
  return null;
}
export const isOfficeFile = (f) => officeKind(f) !== null || /officedocument|ms-excel|msword|opendocument/.test(f.type);

// ---------- Escritura del PDF ----------
const num = (v) => (Number.isFinite(v) ? v : 0);

function parseColor(c) {
  const m = /rgba?\(([^)]+)\)/.exec(c || '');
  if (!m) return null;
  const p = m[1].split(/[ ,/]+/).filter(Boolean).map(Number);
  const a = p.length > 3 ? p[3] : 1;
  if (a <= 0.02) return null;
  return { r: p[0] / 255, g: p[1] / 255, b: p[2] / 255, a };
}

const REPLACE = { ' ': ' ', '→': '->', '←': '<-', '✓': 'v', '✔': 'v', '•': '•', '●': '•', '▪': '-', '■': '-', '‣': '>', '−': '-', '‐': '-', '‑': '-', '⁃': '-', '​': '', '­': '' };

class PdfOut {
  constructor() {
    this.L = PDFLib;
  }
  async init() {
    this.doc = await this.L.PDFDocument.create();
    this.fonts = new Map();
    this.sets = new Map();
    this.images = new Map();
  }
  font(kind, bold, italic) {
    const S = this.L.StandardFonts;
    const name =
      kind === 'mono' ? (bold ? (italic ? S.CourierBoldOblique : S.CourierBold) : italic ? S.CourierOblique : S.Courier)
      : kind === 'serif' ? (bold ? (italic ? S.TimesRomanBoldItalic : S.TimesRomanBold) : italic ? S.TimesRomanItalic : S.TimesRoman)
      : bold ? (italic ? S.HelveticaBoldOblique : S.HelveticaBold) : italic ? S.HelveticaOblique : S.Helvetica;
    if (!this.fonts.has(name)) {
      const f = this.doc.embedStandardFont(name);
      this.fonts.set(name, f);
      this.sets.set(name, new Set(f.getCharacterSet()));
    }
    return { f: this.fonts.get(name), set: this.sets.get(name) };
  }
  /** Deja solo letras que la fuente estándar sabe escribir (tildes y ñ sí). */
  clean(str, set) {
    let out = '';
    for (const ch of str) {
      const cp = ch.codePointAt(0);
      let c = ch;
      if (REPLACE[ch] !== undefined) c = REPLACE[ch];
      else if (cp >= 0xf000 && cp <= 0xf0ff) c = cp === 0xf0b7 || cp === 0xf0a7 || cp === 0xf0d8 ? '•' : String.fromCodePoint(cp - 0xf000);
      for (const k of c) {
        const kc = k.codePointAt(0);
        if (set.has(kc)) out += k;
        else {
          const base = k.normalize('NFD').replace(/[̀-ͯ]/g, '');
          out += [...base].every((b) => set.has(b.codePointAt(0))) ? base : '';
        }
      }
    }
    return out;
  }
  addPage(wPt, hPt) {
    const page = this.doc.addPage([wPt, hPt]);
    return { page, w: wPt, h: hPt };
  }

  async embedImage(src) {
    if (this.images.has(src)) return this.images.get(src);
    let emb = null;
    try {
      const blob = await (await fetch(src)).blob();
      const bytes = new Uint8Array(await blob.arrayBuffer());
      if (blob.type === 'image/jpeg') emb = await this.doc.embedJpg(bytes);
      else if (blob.type === 'image/png') emb = await this.doc.embedPng(bytes);
      else throw new Error('otro');
    } catch {
      try {
        const img = new Image();
        img.src = src;
        await img.decode();
        const k = Math.min(1, 2400 / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
        const c = document.createElement('canvas');
        c.width = Math.max(1, Math.round((img.naturalWidth || 300) * k));
        c.height = Math.max(1, Math.round((img.naturalHeight || 150) * k));
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
        const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
        emb = await this.doc.embedPng(new Uint8Array(await blob.arrayBuffer()));
      } catch {
        emb = null;
      }
    }
    this.images.set(src, emb);
    return emb;
  }

  /**
   * Dibuja en `pg` los elementos de la ventana vertical [from, to) (px del origen),
   * llevándolos a `top` (px de la hoja). k = pt por px. Los elementos cortados por el borde se recortan.
   */
  async draw(pg, items, from, to, { dy = 0, left = 0, k = PT } = {}) {
    const L = this.L;
    const X = (x) => (x + left) * k;
    const Y = (y) => pg.h - (y + dy) * k;
    for (const it of items) {
      if (it.t === 'rect') {
        const y0 = Math.max(it.y, from);
        const y1 = Math.min(it.y + it.h, to);
        if (y1 - y0 <= 0.01) continue;
        pg.page.drawRectangle({ x: X(it.x), y: Y(y1), width: it.w * k, height: (y1 - y0) * k, color: this.L.rgb(it.c.r, it.c.g, it.c.b), opacity: it.c.a < 1 ? it.c.a : undefined, borderWidth: 0 });
      } else if (it.t === 'img') {
        const cy = it.y + it.h / 2;
        if (cy < from || cy >= to || !it.emb) continue;
        pg.page.drawImage(it.emb, { x: X(it.x), y: Y(it.y + it.h), width: it.w * k, height: it.h * k });
      } else if (it.t === 'text') {
        const cy = (it.top + it.bottom) / 2;
        if (cy < from || cy >= to) continue;
        const { f, set } = this.font(it.kind, it.bold, it.italic);
        const str = this.clean(it.str, set);
        if (!str.trim()) continue;
        const size = Math.max(1, it.size * k);
        const natural = f.widthOfTextAtSize(str.trimEnd(), size);
        const want = (it.right - it.left) * k;
        const squeeze = natural > 0 && want > 0 ? Math.max(55, Math.min(150, (want / natural) * 100)) : 100;
        const baseY = Y(it.base);
        if (!pg.keys) pg.keys = new Map();
        let key = pg.keys.get(f);
        if (!key) {
          key = pg.page.node.newFontDictionary(f.name, f.ref);
          pg.keys.set(f, key);
        }
        const col = it.color || { r: 0, g: 0, b: 0 };
        pg.page.pushOperators(
          L.pushGraphicsState(),
          L.beginText(),
          L.setFillingRgbColor(col.r, col.g, col.b),
          L.setFontAndSize(key, size),
          L.setCharacterSqueeze(squeeze),
          L.setTextMatrix(1, 0, 0, 1, X(it.left), baseY),
          L.showText(f.encodeText(str)),
          L.endText(),
          L.popGraphicsState(),
        );
        const lw = Math.max(0.4, size * 0.055);
        const x0 = X(it.left);
        const x1 = X(it.right);
        if (it.under) pg.page.drawRectangle({ x: x0, y: baseY - size * 0.14, width: x1 - x0, height: lw, color: L.rgb(col.r, col.g, col.b), borderWidth: 0 });
        if (it.strike) pg.page.drawRectangle({ x: x0, y: baseY + size * 0.28, width: x1 - x0, height: lw, color: L.rgb(col.r, col.g, col.b), borderWidth: 0 });
      }
    }
  }

  async save() {
    this.doc.setProducer('PDF Fácil');
    this.doc.setCreator('PDF Fácil');
    return this.doc.save();
  }
}

// ---------- Recorrer el HTML y sacar lo que hay que dibujar ----------
const ascCache = new Map();
let measureCtx;
function ascent(fontCss, fallbackH) {
  if (ascCache.has(fontCss)) return ascCache.get(fontCss);
  measureCtx ??= document.createElement('canvas').getContext('2d');
  measureCtx.font = fontCss;
  const m = measureCtx.measureText('Hxgp');
  const a = m.fontBoundingBoxAscent;
  const d = m.fontBoundingBoxDescent;
  const r = a && d ? a / (a + d) : 0.8;
  ascCache.set(fontCss, r);
  return r;
}

function fontKind(family) {
  const f = family.toLowerCase().replace(/sans-serif|sans serif|\bsans\b/g, ' ');
  if (/courier|mono|consolas|menlo|lucida console/.test(f)) return 'mono';
  if (/times|serif|georgia|cambria|garamond|palatino|book antiqua|constantia|caladea|liberation serif/.test(f)) return 'serif';
  return 'sans';
}

// Los números y viñetas de las listas son texto "generado" por CSS (::before con contadores): se calculan
// los contadores a mano y se vuelven texto real, para que se vean en el PDF y se puedan leer.
function toStyle(n, style) {
  const alpha = (v, base) => { let o = ''; for (let x = v; x > 0; x = Math.floor((x - 1) / 26)) o = String.fromCharCode(base + ((x - 1) % 26)) + o; return o; };
  const roman = (v) => { const t = [[1000, 'M'], [900, 'CM'], [500, 'D'], [400, 'CD'], [100, 'C'], [90, 'XC'], [50, 'L'], [40, 'XL'], [10, 'X'], [9, 'IX'], [5, 'V'], [4, 'IV'], [1, 'I']]; let o = ''; for (const [k, r] of t) while (v >= k) { o += r; v -= k; } return o; };
  switch ((style || 'decimal').trim()) {
    case 'lower-alpha': case 'lower-latin': return n > 0 ? alpha(n, 97) : String(n);
    case 'upper-alpha': case 'upper-latin': return n > 0 ? alpha(n, 65) : String(n);
    case 'lower-roman': return n > 0 ? roman(n).toLowerCase() : String(n);
    case 'upper-roman': return n > 0 ? roman(n) : String(n);
    case 'decimal-leading-zero': return String(n).padStart(2, '0');
    default: return String(n);
  }
}

function materializePseudo(root) {
  const style = document.createElement('style');
  style.textContent = '.o-nopb::before{content:none!important}';
  root.prepend(style);
  const counters = new Map();
  const each = (v, fn) => {
    if (!v || v === 'none') return;
    const t = v.trim().split(/\s+/);
    for (let i = 0; i < t.length; i++) {
      const n = parseInt(t[i + 1], 10);
      if (!Number.isNaN(n)) { fn(t[i], n); i++; } else fn(t[i], undefined);
    }
  };
  for (const el of root.querySelectorAll('*')) {
    if (el.tagName === 'STYLE') continue;
    const ecs = getComputedStyle(el);
    each(ecs.counterReset, (n, v) => counters.set(n, v ?? 0));
    each(ecs.counterSet, (n, v) => counters.set(n, v ?? 0));
    const cs = getComputedStyle(el, '::before');
    let c = cs.content;
    if (!c || c === 'none' || c === 'normal') continue;
    each(cs.counterIncrement, (n, v) => counters.set(n, (counters.get(n) || 0) + (v ?? 1)));
    const unq = (q) => q.replace(/\\([0-9a-f]{1,6}) ?/gi, (_, hx) => String.fromCodePoint(parseInt(hx, 16))).replace(/\\(.)/g, '$1');
    let text = '';
    c.replace(/"((?:[^"\\]|\\.)*)"|counters?\(([^,)]+)(?:,\s*(?:"[^"]*"\s*,?\s*)?([a-z-]+))?\)|attr\([^)]*\)/g, (all, q, name, st) => {
      if (q !== undefined) text += unq(q);
      else if (name) text += toStyle(counters.get(name.trim()) || 0, st);
      return '';
    });
    if (!text.trim()) continue;
    const span = document.createElement('span');
    span.textContent = text;
    for (const p of ['fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'color', 'display', 'textAlign', 'whiteSpace']) span.style[p] = cs[p];
    for (const p of ['minWidth', 'marginLeft', 'marginRight', 'paddingRight', 'paddingLeft']) if (cs[p] && cs[p] !== 'auto') span.style[p] = cs[p];
    if (cs.width && cs.width !== 'auto' && cs.display !== 'inline') span.style.width = cs.width;
    el.classList.add('o-nopb');
    el.prepend(span);
  }
}

/**
 * Saca de `root` todo lo dibujable. Coordenadas en px relativas a su esquina superior izquierda.
 * zonas: 'h' (encabezado), 'f' (pie), 'b' (cuerpo).
 */
function collect(root) {
  const rr = root.getBoundingClientRect();
  const items = [];
  const blocks = [];
  const rel = (r) => ({ x: r.left - rr.left, y: r.top - rr.top, w: r.width, h: r.height });
  const pushRect = (zone, r, c) => {
    if (r.w > 0.2 && r.h > 0.2) items.push({ t: 'rect', zone, x: r.x, y: r.y, w: r.w, h: r.h, c });
  };

  function decoration(el) {
    let under = false;
    let strike = false;
    for (let e = el; e && e !== root; e = e.parentElement) {
      const d = getComputedStyle(e).textDecorationLine || '';
      if (d.includes('underline')) under = true;
      if (d.includes('line-through')) strike = true;
      const disp = getComputedStyle(e).display;
      if (disp !== 'inline' && !disp.startsWith('inline-')) break;
    }
    return { under, strike };
  }

  function text(node, zone, el, cs) {
    const s = node.nodeValue;
    if (!s || !s.trim()) return;
    const size = parseFloat(cs.fontSize) || 16;
    const weight = parseInt(cs.fontWeight, 10) || (cs.fontWeight === 'bold' ? 700 : 400);
    const italic = /italic|oblique/.test(cs.fontStyle);
    const family = cs.fontFamily;
    const css = `${cs.fontStyle} ${cs.fontWeight} ${size}px ${family}`;
    const asc = ascent(css);
    const color = parseColor(cs.color) || { r: 0, g: 0, b: 0, a: 1 };
    const deco = decoration(el);
    const tt = cs.textTransform;
    const range = document.createRange();
    const re = /\S+/g;
    let m;
    while ((m = re.exec(s))) {
      range.setStart(node, m.index);
      range.setEnd(node, m.index + m[0].length);
      const rects = [...range.getClientRects()].filter((r) => r.width > 0 && r.height > 0);
      if (!rects.length) continue;
      const base = { t: 'text', zone, size, bold: weight >= 600, italic, kind: fontKind(family), color, under: deco.under, strike: deco.strike };
      const cased = (str) => (tt === 'uppercase' ? str.toUpperCase() : tt === 'lowercase' ? str.toLowerCase() : str);
      const add = (str, r) => {
        const o = { ...base, str: cased(str), left: r.left - rr.left, right: r.right - rr.left, top: r.top - rr.top, bottom: r.bottom - rr.top };
        o.base = o.top + (o.bottom - o.top) * asc;
        items.push(o);
        const hh = o.bottom - o.top;
        blocks.push({ zone, top: o.top + hh * 0.18, bottom: o.bottom - hh * 0.18 });
      };
      if (rects.length === 1) {
        add(m[0] + (/\s/.test(s[m.index + m[0].length] || '') ? ' ' : ''), rects[0]);
      } else {
        // palabra partida en dos líneas: se reparte letra por letra
        let cur = '';
        let curTop = null;
        let box = null;
        const flush = () => {
          if (cur) add(cur, box);
          cur = '';
          box = null;
        };
        for (let i = 0; i < m[0].length; i++) {
          range.setStart(node, m.index + i);
          range.setEnd(node, m.index + i + 1);
          const r = range.getClientRects()[0];
          if (!r) continue;
          if (curTop !== null && Math.abs(r.top - curTop) > 2) flush();
          curTop = r.top;
          cur += m[0][i];
          box = box ? { left: Math.min(box.left, r.left), right: Math.max(box.right, r.right), top: Math.min(box.top, r.top), bottom: Math.max(box.bottom, r.bottom) } : { left: r.left, right: r.right, top: r.top, bottom: r.bottom };
        }
        flush();
      }
    }
  }

  function visit(el, zone) {
    const tag = el.tagName;
    if (tag === 'STYLE' || tag === 'SCRIPT' || tag === 'SVG' || tag === 'svg' || tag === 'CANVAS') return;
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden') return;
    if (el !== root) {
      const inline = cs.display === 'inline';
      const rects = inline ? [...el.getClientRects()].map((r) => rel(r)) : [rel(el.getBoundingClientRect())];
      const bg = parseColor(cs.backgroundColor);
      if (bg) for (const r of rects) pushRect(zone, r, bg);
      if (!inline) {
        const r = rects[0];
        const inTable = tag === 'TD' || tag === 'TH' || tag === 'TABLE';
        for (const [side, w, st, col] of [
          ['top', cs.borderTopWidth, cs.borderTopStyle, cs.borderTopColor],
          ['bottom', cs.borderBottomWidth, cs.borderBottomStyle, cs.borderBottomColor],
          ['left', cs.borderLeftWidth, cs.borderLeftStyle, cs.borderLeftColor],
          ['right', cs.borderRightWidth, cs.borderRightStyle, cs.borderRightColor],
        ]) {
          const bw = parseFloat(w);
          const c = parseColor(col);
          if (!(bw > 0) || st === 'none' || st === 'hidden' || !c) continue;
          const t = Math.max(bw, 0.6);
          const sh = inTable ? t / 2 : 0;
          if (side === 'top') pushRect(zone, { x: r.x, y: r.y - sh, w: r.w, h: t }, c);
          else if (side === 'bottom') pushRect(zone, { x: r.x, y: r.y + r.h - t + sh, w: r.w, h: t }, c);
          else if (side === 'left') pushRect(zone, { x: r.x - sh, y: r.y, w: t, h: r.h }, c);
          else pushRect(zone, { x: r.x + r.w - t + sh, y: r.y, w: t, h: r.h }, c);
        }
      }
      if (tag === 'TR') blocks.push({ zone, top: rects[0].y, bottom: rects[0].y + rects[0].h, row: true });
      if (tag === 'IMG') {
        const r = rects[0];
        if (r.w > 1 && r.h > 1) {
          items.push({ t: 'img', zone, x: r.x, y: r.y, w: r.w, h: r.h, src: el.currentSrc || el.src, el });
          // las fotos flotantes no empujan el texto: no cuentan para cortar páginas
          if (!el.closest('[data-pf-float]')) blocks.push({ zone, top: r.y, bottom: r.y + r.h });
        }
        return;
      }
    }
    for (const n of el.childNodes) {
      if (n.nodeType === 3) text(n, zone, el, cs);
      else if (n.nodeType === 1) visit(n, el === root && (n.tagName === 'HEADER' || n.tagName === 'FOOTER') ? (n.tagName === 'HEADER' ? 'h' : 'f') : zone);
    }
  }
  visit(root, 'b');
  return { items, blocks, rr };
}

/** Parte la altura en páginas sin cortar líneas, fotos ni filas. Devuelve [{from, to}]. */
function paginate(blocks, start, end, heightFor) {
  const wins = [];
  let from = start;
  let guard = 0;
  while (from < end - 0.5 && guard++ < 2000) {
    const H = heightFor(wins.length);
    let cut = from + H;
    if (cut >= end - 0.5) {
      wins.push({ from, to: end });
      break;
    }
    for (let changed = true, n = 0; changed && n < 200; n++) {
      changed = false;
      for (const b of blocks) {
        if (b.top < cut - 0.01 && b.bottom > cut + 0.01 && b.top > from + H * 0.2) {
          cut = b.top;
          changed = true;
        }
      }
    }
    wins.push({ from, to: cut });
    // la página siguiente empieza donde sigue el contenido (sin el hueco en blanco)
    const next = blocks.filter((b) => b.top >= cut - 0.01).reduce((a, b) => Math.min(a, b.top), Infinity);
    from = Number.isFinite(next) ? Math.min(next, cut + H) : end;
    if (from < cut) from = cut;
    if (next === Infinity) break;
  }
  if (!wins.length) wins.push({ from: start, to: Math.max(end, start + 1) });
  return wins;
}

async function attachImages(pdf, items) {
  for (const it of items) if (it.t === 'img') it.emb = await pdf.embedImage(it.src);
}

// ---------- Fotos flotantes (timbres, firmas, logos) ----------
// docx-preview corre las fotos flotantes desde el párrafo aunque en Word se midan desde la hoja o el margen
// (un timbre en el pie quedaba fuera de la hoja; un logo del encabezado, corrido). Se lee el .docx para saber
// desde dónde se mide cada una, si va detrás del texto, y se ubican donde van en la hoja.
const EMU = 9525; // 1 px CSS
const WP_NS = 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing';
const R_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

async function floatingAnchors(buf) {
  const out = new Map(); // base64 de la foto -> [cómo va cada vez que aparece]
  if (!window.JSZip) return out;
  let zip;
  try {
    zip = await JSZip.loadAsync(buf);
  } catch {
    return out;
  }
  const parts = Object.keys(zip.files).filter((n) => /^word\/(document|header\d*|footer\d*)\.xml$/.test(n));
  for (const name of parts) {
    const xml = new DOMParser().parseFromString(await zip.file(name).async('string'), 'application/xml');
    const anchors = [...xml.getElementsByTagNameNS(WP_NS, 'anchor'), ...xml.getElementsByTagNameNS(WP_NS, 'inline')];
    if (!xml.getElementsByTagNameNS(WP_NS, 'anchor').length) continue;
    const relsFile = zip.file(name.replace(/^word\/(.*)$/, 'word/_rels/$1.rels'));
    if (!relsFile) continue;
    const rels = new DOMParser().parseFromString(await relsFile.async('string'), 'application/xml');
    const target = new Map([...rels.getElementsByTagName('Relationship')].map((r) => [r.getAttribute('Id'), r.getAttribute('Target')]));
    for (const a of anchors) {
      const blip = [...a.getElementsByTagName('*')].find((e) => e.localName === 'blip');
      const t = blip && target.get(blip.getAttributeNS(R_NS, 'embed'));
      if (!t) continue;
      const media = zip.file(new URL(t, `http://x/${name}`).pathname.slice(1));
      if (!media) continue;
      const axis = (tag) => {
        const p = a.getElementsByTagNameNS(WP_NS, tag)[0];
        if (!p) return null;
        const off = p.getElementsByTagNameNS(WP_NS, 'posOffset')[0];
        const al = p.getElementsByTagNameNS(WP_NS, 'align')[0];
        return { rel: p.getAttribute('relativeFrom') || 'page', off: off ? parseInt(off.textContent, 10) / EMU : 0, align: al ? al.textContent.trim() : null };
      };
      const ext = a.getElementsByTagNameNS(WP_NS, 'extent')[0];
      const key = await media.async('base64');
      if (!out.has(key)) out.set(key, []);
      out.get(key).push({
        inline: a.localName === 'inline', // en la línea del texto: docx-preview ya la deja bien
        free: a.getElementsByTagNameNS(WP_NS, 'wrapNone').length > 0, // delante o detrás del texto, sin ajuste
        behind: a.getAttribute('behindDoc') === '1',
        part: /header/.test(name) ? 'h' : /footer/.test(name) ? 'f' : 'b',
        h: axis('positionH'),
        v: axis('positionV'),
        w: ext ? parseInt(ext.getAttribute('cx'), 10) / EMU : 0,
        hh: ext ? parseInt(ext.getAttribute('cy'), 10) / EMU : 0,
      });
    }
  }
  return out;
}

/** Posición (px desde la esquina de la hoja) de una foto flotante; null si se mide desde el párrafo. */
function anchorPos(info, w, h, page) {
  const { PW, PH, ml, mr, mt, mb } = page;
  const place = (ax, size, start, end, full) => {
    if (!ax) return null;
    let box;
    if (ax.rel === 'page') box = [0, full];
    else if (ax.rel === 'margin' || ax.rel === 'column') box = [start, full - end];
    else if (ax.rel === 'leftMargin' || ax.rel === 'topMargin' || ax.rel === 'insideMargin') box = [0, start];
    else if (ax.rel === 'rightMargin' || ax.rel === 'bottomMargin' || ax.rel === 'outsideMargin') box = [full - end, full];
    else return null; // paragraph, line, character: docx-preview ya lo deja cerca
    if (ax.align === 'center') return (box[0] + box[1] - size) / 2;
    if (ax.align === 'right' || ax.align === 'bottom' || ax.align === 'outside') return box[1] - size;
    if (ax.align) return box[0];
    return box[0] + ax.off;
  };
  return { x: place(info.h, w, ml, mr, PW), y: place(info.v, h, mt, mb, PH) };
}

function makeHost() {
  const host = document.createElement('div');
  host.setAttribute('aria-hidden', 'true');
  host.style.cssText = 'position:absolute;left:-30000px;top:0;visibility:visible;pointer-events:none;background:#fff;color:#000;';
  document.body.append(host);
  return host;
}

// ---------- Word ----------
export async function wordToPdf(file, { size = 'doc', onProgress } = {}) {
  const [docx, buf] = await Promise.all([loadDocx(), file.arrayBuffer()]);
  if (new Uint8Array(buf, 0, 2).join() !== '80,75') throw new UserError(`"${file.name}" no parece un documento de Word (.docx).`);
  const floats = await floatingAnchors(buf.slice(0)).catch(() => new Map());
  const host = makeHost();
  try {
    try {
      await docx.renderAsync(buf, host, null, { className: 'docx', inWrapper: true, ignoreWidth: false, ignoreHeight: false, breakPages: true, renderHeaders: true, renderFooters: true, renderFootnotes: true, renderEndnotes: true, useBase64URL: true, ignoreLastRenderedPageBreak: true });
    } catch (e) {
      console.error(e);
      throw new UserError(`No se pudo leer "${file.name}". Puede estar dañado o protegido con contraseña.`);
    }
    const over = document.createElement('style');
    over.textContent = '.docx-wrapper{background:none!important;padding:0!important;display:block!important}.docx-wrapper>section.docx{box-shadow:none!important;margin:0 0 20px 0!important}';
    host.prepend(over);
    const secs = [...host.querySelectorAll('section.docx')];
    if (!secs.length) throw new UserError('El documento está vacío.');
    if (size !== 'doc') {
      const [w, hh] = SHEETS[size];
      for (const s of secs) {
        const land = parseFloat(getComputedStyle(s).width) > parseFloat(getComputedStyle(s).minHeight);
        const [pw, ph] = land ? [hh, w] : [w, hh];
        s.style.width = `${pw / PT}px`;
        s.style.minHeight = `${ph / PT}px`;
        s.style.boxSizing = 'border-box';
      }
    }
    materializePseudo(host);
    // fotos sin ajuste (caja de 0×0): el navegador estira la línea hasta el pie de la foto; un membrete de hoja
    // completa en el encabezado lo dejaba más alto que la hoja (y salían miles de hojas en blanco)
    for (const img of host.querySelectorAll('div > img')) {
      const d = img.parentElement;
      if (d.style.width === '0px' && d.style.height === '0px') d.style.verticalAlign = 'top';
    }
    const floatInfo = [];
    if (floats.size) {
      for (const img of host.querySelectorAll('img')) {
        const d = img.parentElement;
        const list = d?.tagName === 'DIV' && floats.get((img.getAttribute('src') || '').split(',')[1]);
        if (!list) continue;
        // la misma foto puede estar varias veces: se distingue por el tamaño y por si va sin ajuste (caja de 0×0)
        const free = d.style.width === '0px' && d.style.height === '0px';
        const iw = parseFloat(img.style.width) || 0;
        const ih = parseFloat(img.style.height) || 0;
        const near = (x) => x.free === free && Math.abs(x.w - iw) < 2 && Math.abs(x.hh - ih) < 2;
        const info = list.find(near) || list.find((x) => x.free === free && !x.inline);
        if (!info || info.inline) continue;
        if (info.free) d.dataset.pfFloat = '1'; // no ocupa lugar en el texto
        img.dataset.pfFloat = String(floatInfo.push(info) - 1);
      }
    }
    await Promise.all([...host.querySelectorAll('img')].map((i) => i.decode?.().catch(() => {})));
    await document.fonts?.ready;
    await nextFrame();
    const pdf = new PdfOut();
    await pdf.init();
    let pages = 0;
    for (let si = 0; si < secs.length; si++) {
      onProgress?.(si, secs.length, `Hoja ${si + 1} de ${secs.length}`);
      await nextFrame();
      const sec = secs[si];
      const cs = getComputedStyle(sec);
      const sr = sec.getBoundingClientRect();
      const PH = parseFloat(cs.minHeight) || sr.height;
      const PW = sr.width;
      const mb = parseFloat(cs.paddingBottom) || 0;
      const mt = parseFloat(cs.paddingTop) || 0;
      const { items, blocks } = collect(sec);
      const geo = { PW, PH, ml: parseFloat(cs.paddingLeft) || 0, mr: parseFloat(cs.paddingRight) || 0, mt, mb };
      for (const it of items) {
        if (it.t !== 'img' || !it.el.dataset.pfFloat) continue;
        const info = floatInfo[+it.el.dataset.pfFloat];
        const pos = anchorPos(info, it.w, it.h, geo);
        if (info.part === 'b' && !info.free) {
          // en el cuerpo con el texto alrededor: docx-preview la deja en la línea y el texto sigue después;
          // solo se corre de lado si está sola en su párrafo (si no, quedaría encima de las letras)
          const par = it.el.closest('p');
          if (pos.x !== null && par && !par.textContent.trim()) it.x = pos.x;
          continue;
        }
        if (pos.x !== null) it.x = pos.x;
        if (pos.y === null) {
          // alto medido desde el párrafo: en el encabezado o pie igual va detrás del texto, como en Word
          if (info.part !== 'b') it.back = true;
          continue;
        }
        it.at = it.y; // dónde está el párrafo que la sostiene (para saber en qué hoja va)
        it.y = pos.y;
        it.zone = info.part === 'b' ? 'pb' : 'p';
        it.back = info.part !== 'b' || info.behind;
      }
      await attachImages(pdf, items);
      const art = sec.querySelector(':scope > article');
      const foot = sec.querySelector(':scope > footer');
      const artTop = art ? art.getBoundingClientRect().top - sr.top : mt;
      const secH = sr.height;
      let limit = PH - mb;
      let footDy = 0;
      if (foot) {
        // como en Word: el pie va dentro del margen de abajo, a la altura que tenga el margen
        const fr = foot.getBoundingClientRect();
        const fTop = Math.max(PH - Math.min(mb * 0.5, 50) - fr.height, artTop + 100);
        footDy = fTop - (fr.top - sr.top);
        limit = Math.min(limit, fTop - 6);
      }
      const body = blocks.filter((b) => b.zone === 'b');
      const bodyEnd = body.reduce((a, b) => Math.max(a, b.bottom), artTop);
      // si el encabezado o el pie dejan poco lugar, igual se usa al menos un tercio de la hoja
      const wins = paginate(body, artTop, bodyEnd, () => Math.max(limit - artTop, PH / 3));
      const hdr = items.filter((i) => i.zone === 'h' && !i.back);
      const ftr = items.filter((i) => i.zone === 'f' && !i.back);
      const hdrBack = items.filter((i) => i.zone === 'h' && i.back);
      const ftrBack = items.filter((i) => i.zone === 'f' && i.back);
      const bod = items.filter((i) => i.zone === 'b');
      const fixed = items.filter((i) => i.zone === 'p');
      const fixedBody = items.filter((i) => i.zone === 'pb');
      for (const [wi, w] of wins.entries()) {
        const pg = pdf.addPage(PW * PT, PH * PT);
        // fotos fijas en la hoja: las del encabezado o pie van en todas y detrás de todo (como en Word);
        // las del cuerpo, en la hoja de su párrafo, detrás o delante del texto según estén marcadas
        const last = wi === wins.length - 1;
        const here = fixedBody.filter((i) => (wi === 0 || i.at >= wins[wi - 1].to) && (last || i.at < w.to));
        await pdf.draw(pg, fixed, -1e9, 1e9, { dy: 0 });
        await pdf.draw(pg, hdrBack, -1e9, 1e9, { dy: 0 });
        await pdf.draw(pg, ftrBack, -1e9, 1e9, { dy: footDy });
        await pdf.draw(pg, hdr, -1e9, 1e9, { dy: 0 });
        // el pie queda abajo de cada hoja
        await pdf.draw(pg, ftr, -1e9, 1e9, { dy: footDy });
        await pdf.draw(pg, here.filter((i) => i.back), -1e9, 1e9, { dy: 0 });
        await pdf.draw(pg, bod, w.from, w.to, { dy: artTop - w.from });
        await pdf.draw(pg, here.filter((i) => !i.back), -1e9, 1e9, { dy: 0 });
        pages++;
      }
    }
    onProgress?.(1, 1, 'Guardando…');
    return { bytes: await pdf.save(), pages };
  } finally {
    host.remove();
  }
}

// ---------- Excel ----------
export async function readWorkbook(file) {
  const XLSX = await loadXlsx();
  const buf = await file.arrayBuffer();
  const head = new Uint8Array(buf, 0, 4);
  if (head[0] === 0xd0 && head[1] === 0xcf) throw new UserError(OLD_MSG('Excel'));
  let wb;
  const origErr = console.error;
  console.error = (...a) => { if (!/^ODS number format/.test(String(a[0]))) origErr(...a); }; // aviso inofensivo de la librería
  try {
    wb = XLSX.read(buf, { type: 'array', cellDates: true, cellNF: true, cellText: true, cellStyles: true });
  } catch (e) {
    console.error(e);
    throw new UserError(`No se pudo leer "${file.name}". Puede estar dañado o protegido con contraseña.`);
  } finally {
    console.error = origErr;
  }
  const sheets = wb.SheetNames.map((name) => {
    const ws = wb.Sheets[name];
    const used = usedRange(XLSX, ws);
    return { name, ws, used, empty: !used, rows: used ? used.e.r - used.s.r + 1 : 0, cols: used ? used.e.c - used.s.c + 1 : 0, hidden: wb.Workbook?.Sheets?.find((s) => s.name === name)?.Hidden > 0 };
  });
  return { XLSX, sheets };
}

function usedRange(XLSX, ws) {
  let r0 = Infinity, r1 = -1, c0 = Infinity, c1 = -1;
  for (const k of Object.keys(ws)) {
    if (k[0] === '!') continue;
    const cell = ws[k];
    if (cell.v === undefined || cell.v === null || (cell.t === 's' && String(cell.v).trim() === '')) continue;
    const a = XLSX.utils.decode_cell(k);
    r0 = Math.min(r0, a.r); r1 = Math.max(r1, a.r); c0 = Math.min(c0, a.c); c1 = Math.max(c1, a.c);
  }
  return r1 < 0 ? null : { s: { r: 0, c: 0 }, e: { r: r1, c: c1 }, firstRow: r0, firstCol: c0 };
}

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

let tw;
function textWidth(str, font) {
  tw ??= document.createElement('canvas').getContext('2d');
  tw.font = font;
  return tw.measureText(str).width;
}

function sheetModel(XLSX, sh) {
  const ws = sh.ws;
  const R = sh.used.e.r;
  const C = sh.used.e.c;
  const cols = [];
  const explicit = [];
  for (let c = 0; c <= C; c++) {
    const d = ws['!cols']?.[c];
    explicit[c] = !!(d && (d.wpx || d.wch || d.hidden));
    let w = d?.wpx ?? (d?.wch ? Math.round(d.wch * 7 + 5) : 64);
    if (d?.hidden) w = 0;
    cols.push(Math.min(Math.max(w, d?.hidden ? 0 : 24), 520));
  }
  // columnas sin ancho en el archivo (o formatos que no lo traen, como .ods): se ajustan al contenido.
  // Números y fechas no se parten: la columna se ensancha si no caben (como el "####" de Excel, pero legible).
  const fitted = new Array(C + 1).fill(0);
  for (const k of Object.keys(ws)) {
    if (k[0] === '!') continue;
    const x = ws[k];
    const a = XLSX.utils.decode_cell(k);
    if (a.c > C || !cols[a.c]) continue;
    const t = String(x.w ?? x.v ?? '');
    if (!t) continue;
    const isNum = x.t === 'n' || x.t === 'd' || x.t === 'b';
    const need = Math.max(...t.split('\n').map((l) => textWidth(l, `${a.r === 0 ? 'bold ' : ''}13px Arial`))) + 14;
    if (isNum && need > cols[a.c]) cols[a.c] = Math.min(Math.ceil(need), 520);
    if (!explicit[a.c]) fitted[a.c] = Math.max(fitted[a.c], Math.min(need, 260));
  }
  for (let c = 0; c <= C; c++) if (!explicit[c] && cols[c]) cols[c] = Math.max(cols[c], Math.ceil(fitted[c]));
  const rows = [];
  for (let r = 0; r <= R; r++) {
    const d = ws['!rows']?.[r];
    rows.push(d?.hidden ? 0 : Math.max(d?.hpx ?? 20, 18));
  }
  const merges = (ws['!merges'] || []).map((m) => ({ ...m }));
  const cell = (r, c) => ws[XLSX.utils.encode_cell({ r, c })];
  // ¿la primera fila es un encabezado? (varios textos y nada más)
  let header = false;
  if (R >= 1) {
    const cs = [];
    for (let c = 0; c <= C; c++) {
      const x = cell(0, c);
      if (x && x.v !== undefined && String(x.v).trim() !== '') cs.push(x);
    }
    header = cs.length >= 2 && cs.length >= (C + 1) / 2 && cs.every((x) => x.t === 's') && !merges.some((m) => m.s.r === 0);
  }
  return { cols, rows, merges, cell, R, C, header };
}

/** Une los pedazos de un rango de columnas [a,b] en una tabla HTML con su ancho natural. */
function buildTable(model, a, b) {
  const { cols, rows, merges, cell, R, header } = model;
  const covered = new Set();
  const origin = new Map();
  for (const m of merges) {
    origin.set(`${m.s.r},${m.s.c}`, m);
    for (let r = m.s.r; r <= m.e.r; r++) for (let c = m.s.c; c <= m.e.c; c++) if (r !== m.s.r || c !== m.s.c) covered.add(`${r},${c}`);
  }
  const vis = [];
  for (let c = a; c <= b; c++) if (cols[c] > 0) vis.push(c);
  const W = vis.reduce((s, c) => s + cols[c], 0);
  let html = `<table style="border-collapse:collapse;table-layout:fixed;width:${W}px;font:13px/1.25 Arial,Helvetica,sans-serif;color:#000;background:#fff"><colgroup>${vis.map((c) => `<col style="width:${cols[c]}px">`).join('')}</colgroup>`;
  for (let r = 0; r <= R; r++) {
    if (rows[r] === 0) continue;
    html += `<tr style="height:${rows[r]}px">`;
    for (let i = 0; i < vis.length; i++) {
      const c = vis[i];
      if (covered.has(`${r},${c}`)) {
        const mm = merges.find((q) => r >= q.s.r && r <= q.e.r && c >= q.s.c && c <= q.e.c);
        if (mm && mm.s.c >= a) continue; // la celda de origen ya la cubre
      }
      const x = cell(r, c);
      const m = origin.get(`${r},${c}`);
      let span = 1;
      let rspan = 1;
      if (m) {
        span = vis.filter((v) => v >= m.s.c && v <= Math.min(m.e.c, b)).length;
        rspan = m.e.r - m.s.r + 1;
      }
      const txt = x ? (x.w ?? (x.v instanceof Date ? x.v.toLocaleDateString('es-CL') : String(x.v ?? ''))) : '';
      // texto largo con celdas vacías a la derecha: se extiende, como en Excel
      if (!m && x && x.t === 's' && txt) {
        const need = textWidth(txt, '13px Arial') + 10;
        let have = cols[c];
        while (need > have && i + span < vis.length) {
          const nc = vis[i + span];
          const nx = cell(r, nc);
          if ((nx && nx.v !== undefined && String(nx.v) !== '') || covered.has(`${r},${nc}`) || origin.has(`${r},${nc}`)) break;
          have += cols[nc];
          span++;
        }
      }
      const isNum = x && (x.t === 'n' || x.t === 'd');
      const head = header && r === 0;
      const align = head ? 'left' : isNum ? 'right' : x && (x.t === 'b' || x.t === 'e') ? 'center' : 'left';
      const wrap = !(x && x.t === 's' && span > 1) && /\n/.test(txt) ? 'pre-wrap' : span > 1 || isNum ? 'nowrap' : 'normal';
      html += `<td${span > 1 ? ` colspan="${span}"` : ''}${rspan > 1 ? ` rowspan="${rspan}"` : ''} style="border:1px solid #c9ced6;padding:2px 5px;text-align:${align};vertical-align:bottom;white-space:${wrap};overflow-wrap:anywhere;overflow:hidden;${head ? 'font-weight:700;background:#e9eef5;' : ''}">${esc(txt)}</td>`;
      i += span - 1;
    }
    html += '</tr>';
  }
  return { html: html + '</table>', width: W };
}

export async function excelToPdf(book, picked, { size = 'a4', onProgress } = {}) {
  const { XLSX, sheets } = book;
  const [pw, ph] = SHEETS[size === 'carta' ? 'carta' : 'a4'];
  const M = 36; // margen en pt
  const pdf = new PdfOut();
  await pdf.init();
  const host = makeHost();
  let pages = 0;
  try {
    const chosen = sheets.filter((s) => picked.includes(s.name) && !s.empty);
    for (let si = 0; si < chosen.length; si++) {
      const sh = chosen[si];
      onProgress?.(si, chosen.length, `Hoja "${sh.name}"`);
      await nextFrame();
      const model = sheetModel(XLSX, sh);
      const total = model.cols.reduce((s, w) => s + w, 0);
      const cwP = (pw - 2 * M) / PT;
      const cwL = (ph - 2 * M) / PT;
      const land = total > cwP / 0.85;
      const [PWt, PHt] = land ? [ph, pw] : [pw, ph];
      const cw = land ? cwL : cwP;
      const bandMax = cw / 0.6;
      // franjas de columnas (si son demasiadas para que se lea, se reparten en varias hojas hacia el costado)
      const bands = [];
      if (total <= bandMax) bands.push([0, model.C]);
      else {
        let a = 0;
        let acc = 0;
        for (let c = 0; c <= model.C; c++) {
          if (acc + model.cols[c] > bandMax && c > a) {
            bands.push([a, c - 1]);
            a = c;
            acc = 0;
          }
          acc += model.cols[c];
        }
        bands.push([a, model.C]);
      }
      for (const [a, b] of bands) {
        host.replaceChildren();
        const t = buildTable(model, a, b);
        const wrap = document.createElement('div');
        wrap.style.cssText = `width:${t.width}px`;
        wrap.innerHTML = t.html;
        host.append(wrap);
        await nextFrame();
        const table = wrap.firstChild;
        const { items, blocks } = collect(table);
        await attachImages(pdf, items);
        const k = PT * Math.min(1, cw / Math.max(t.width, 1));
        const Hpx = (PHt - 2 * M) / k;
        const trs = blocks.filter((x) => x.row);
        const head = model.header ? trs[0] : null;
        const hh = head ? head.bottom - head.top : 0;
        const end = trs.reduce((m, x) => Math.max(m, x.bottom), 0);
        const wins = paginate(trs, 0, end, (i) => (i === 0 || !head ? Hpx : Hpx - hh));
        wins.forEach((w) => (w.to = Math.max(w.to, w.from + 1)));
        const headItems = head ? items.filter((i) => (i.t === 'text' ? i.top : i.y) < head.bottom - 1 && (i.t === 'text' ? i.bottom : i.y + i.h) > head.top) : [];
        for (let wi = 0; wi < wins.length; wi++) {
          const w = wins[wi];
          const pg = pdf.addPage(PWt, PHt);
          const top = M / k + (wi > 0 && head ? hh : 0);
          if (wi > 0 && head) await pdf.draw(pg, headItems, head.top, head.bottom, { dy: M / k - head.top, left: M / k, k });
          await pdf.draw(pg, items, w.from, w.to, { dy: top - w.from, left: M / k, k });
          pages++;
        }
      }
    }
    onProgress?.(1, 1, 'Guardando…');
    return { bytes: await pdf.save(), pages };
  } finally {
    host.remove();
  }
}
