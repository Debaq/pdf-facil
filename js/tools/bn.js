// Blanco y negro para imprimir: pasa el PDF a grises para ahorrar tinta de color.
// Modo "texto nítido": reescribe los colores del contenido y pasa las imágenes a gris (el texto sigue siendo texto).
// Modo "como imagen": cada página como foto en gris. Si el modo nítido no puede con el PDF, se cae solo a este.
import { h, icon, baseName, plural } from '../util.js';
import { openPdf, pdfBlob, libDoc, renderPage, viewport1, canvasToBlob } from '../pdf.js';
import { dropZone, runJob, finish, showError, choice, tip } from '../ui.js';

class Fallback extends Error {}

const { PDFName, PDFRef, PDFDict, PDFArray, PDFRawStream, PDFNumber, PDFHexString, PDFString, decodePDFRawStream } = PDFLib;
const N = (s) => PDFName.of(s);
const nameOf = (o) => (o instanceof PDFName ? o.toString().slice(1) : null);
const lum = (r, g, b) => 0.299 * r + 0.587 * g + 0.114 * b;
const fmt = (v) => String(Math.round(Math.min(1, Math.max(0, v)) * 10000) / 10000);
const cmykGray = (c, m, y, k) => lum((1 - c) * (1 - k), (1 - m) * (1 - k), (1 - y) * (1 - k));

const bin2str = (u8) => {
  let s = '';
  for (let i = 0; i < u8.length; i += 8192) s += String.fromCharCode.apply(null, u8.subarray(i, i + 8192));
  return s;
};
const str2bin = (s) => {
  const u = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i) & 255;
  return u;
};

// ---------------- Lectura del contenido de la página ----------------
const WS = new Set([' ', '\n', '\r', '\t', '\f', '\0']);
const DELIM = new Set(['(', ')', '<', '>', '[', ']', '{', '}', '/', '%']);
const NUM = /^[+-]?(\d+\.?\d*|\.\d+)$/;

/** Parte el contenido en piezas { t: 'num'|'name'|'str'|'op'|'p', s, e, v }. */
function tokenize(t) {
  const out = [];
  const n = t.length;
  let i = 0;
  while (i < n) {
    const c = t[i];
    if (WS.has(c)) { i++; continue; }
    if (c === '%') { while (i < n && t[i] !== '\n' && t[i] !== '\r') i++; continue; }
    const s = i;
    if (c === '(') {
      let d = 0;
      do {
        if (t[i] === '\\') i++;
        else if (t[i] === '(') d++;
        else if (t[i] === ')') d--;
        i++;
      } while (d > 0 && i < n);
      out.push({ t: 'str', s, e: i });
    } else if (c === '<' && t[i + 1] === '<') { i += 2; out.push({ t: 'p', s, e: i, v: '<<' }); }
    else if (c === '>' && t[i + 1] === '>') { i += 2; out.push({ t: 'p', s, e: i, v: '>>' }); }
    else if (c === '<') { while (i < n && t[i] !== '>') i++; i++; out.push({ t: 'str', s, e: i }); }
    else if ('[]{}'.includes(c)) { i++; out.push({ t: 'p', s, e: i, v: c }); }
    else if (c === ')' || c === '>') { i++; }
    else if (c === '/') {
      i++;
      while (i < n && !WS.has(t[i]) && !DELIM.has(t[i])) i++;
      out.push({ t: 'name', s, e: i, v: t.slice(s + 1, i) });
    } else {
      while (i < n && !WS.has(t[i]) && !DELIM.has(t[i])) i++;
      const v = t.slice(s, i);
      out.push(NUM.test(v) ? { t: 'num', s, e: i, v: parseFloat(v) } : { t: 'op', s, e: i, v });
    }
  }
  return out;
}

const streamBytes = (st) => (st instanceof PDFRawStream ? decodePDFRawStream(st).decode() : st.getUnencodedContents());

/** Familia de color de un espacio de color (objeto ya resuelto): 'gray' | 'rgb' | 'cmyk'. Lo raro avisa con Fallback. */
function csKind(ctx, cs) {
  cs = ctx.lookup(cs);
  const nm = nameOf(cs);
  if (nm) {
    if (nm === 'DeviceGray' || nm === 'G' || nm === 'CalGray') return 'gray';
    if (nm === 'DeviceRGB' || nm === 'RGB' || nm === 'CalRGB') return 'rgb';
    if (nm === 'DeviceCMYK' || nm === 'CMYK') return 'cmyk';
    throw new Fallback('espacio de color ' + nm);
  }
  if (cs instanceof PDFArray) {
    const k = nameOf(ctx.lookup(cs.get(0)));
    if (k === 'CalGray') return 'gray';
    if (k === 'CalRGB') return 'rgb';
    if (k === 'ICCBased') {
      const st = ctx.lookup(cs.get(1));
      const nn = st?.dict?.get(N('N'));
      const v = nn instanceof PDFNumber ? nn.asNumber() : 0;
      if (v === 1) return 'gray';
      if (v === 3) return 'rgb';
      if (v === 4) return 'cmyk';
    }
    throw new Fallback('espacio de color ' + k);
  }
  throw new Fallback('espacio de color desconocido');
}
const KCOUNT = { gray: 1, rgb: 3, cmyk: 4 };
const toGray = (kind, v) => (kind === 'gray' ? v[0] : kind === 'rgb' ? lum(v[0], v[1], v[2]) : cmykGray(v[0], v[1], v[2], v[3]));

/** Reescribe los colores de un contenido a gris. Devuelve { text, xobjs } (nombres usados con Do). */
function rewriteColors(ctx, text, res) {
  const toks = tokenize(text);
  const csDict = res && ctx.lookup(res.get(N('ColorSpace')));
  const kindByName = (name) => {
    const nm = name;
    if (['DeviceGray', 'DeviceRGB', 'DeviceCMYK', 'G', 'RGB', 'CMYK', 'CalGray', 'CalRGB'].includes(nm)) return csKind(ctx, N(nm));
    const v = csDict instanceof PDFDict ? csDict.get(N(nm)) : null;
    if (!v) throw new Fallback('espacio de color sin definir ' + nm);
    return csKind(ctx, v);
  };
  let fill = null;
  let stroke = null;
  const stack = [];
  const xobjs = [];
  const edits = [];
  let args = [];
  for (const tk of toks) {
    if (tk.t !== 'op') { args.push(tk); continue; }
    const op = tk.v;
    const nums = args.filter((a) => a.t === 'num');
    const first = args.length ? args[0].s : tk.s;
    const rep = (str) => edits.push([first, tk.e, str]);
    const isStroke = op === 'RG' || op === 'K' || op === 'G' || op === 'SC' || op === 'SCN' || op === 'CS';
    switch (op) {
      case 'q': stack.push([fill, stroke]); break;
      case 'Q': if (stack.length) [fill, stroke] = stack.pop(); break;
      case 'g': fill = 'gray'; break;
      case 'G': stroke = 'gray'; break;
      case 'rg': case 'RG':
        if (nums.length !== 3 || args.length !== 3) throw new Fallback('rg raro');
        rep(`${fmt(lum(nums[0].v, nums[1].v, nums[2].v))} ${isStroke ? 'G' : 'g'}`);
        if (isStroke) stroke = 'gray'; else fill = 'gray';
        break;
      case 'k': case 'K':
        if (nums.length !== 4 || args.length !== 4) throw new Fallback('k raro');
        rep(`${fmt(cmykGray(nums[0].v, nums[1].v, nums[2].v, nums[3].v))} ${isStroke ? 'G' : 'g'}`);
        if (isStroke) stroke = 'gray'; else fill = 'gray';
        break;
      case 'cs': case 'CS': {
        const nm = args[args.length - 1];
        if (!nm || nm.t !== 'name') throw new Fallback('cs raro');
        if (nm.v === 'Pattern') throw new Fallback('patrones');
        const k = kindByName(nm.v);
        edits.push([nm.s, tk.e, `0 ${isStroke ? 'G' : 'g'}`]);
        if (isStroke) stroke = k; else fill = k;
        break;
      }
      case 'sc': case 'scn': case 'SC': case 'SCN': {
        if (args.length && args[args.length - 1].t === 'name') throw new Fallback('patrones');
        if (nums.length !== args.length) throw new Fallback('color raro');
        let kind = isStroke ? stroke : fill;
        if (!kind) kind = { 1: 'gray', 3: 'rgb', 4: 'cmyk' }[nums.length];
        if (!kind || KCOUNT[kind] !== nums.length) throw new Fallback('color con otro espacio');
        rep(`${fmt(toGray(kind, nums.map((a) => a.v)))} ${isStroke ? 'G' : 'g'}`);
        if (isStroke) stroke = 'gray'; else fill = 'gray';
        break;
      }
      case 'sh': throw new Fallback('degradados');
      case 'BI': throw new Fallback('imagen dentro del texto');
      case 'Do': {
        const nm = args[args.length - 1];
        if (nm?.t === 'name') xobjs.push(nm.v);
        break;
      }
      default:
    }
    args = [];
  }
  let out = '';
  let pos = 0;
  for (const [s, e, str] of edits) {
    out += text.slice(pos, s) + str;
    pos = e;
  }
  return { text: out + text.slice(pos), xobjs };
}

// ---------------- Imágenes ----------------
const filtersOf = (ctx, dict) => {
  const f = ctx.lookup(dict.get(N('Filter')));
  if (!f) return [];
  if (f instanceof PDFArray) return f.asArray().map((x) => nameOf(ctx.lookup(x)));
  return [nameOf(f)];
};
const num = (ctx, v) => {
  const x = ctx.lookup(v);
  return x instanceof PDFNumber ? x.asNumber() : NaN;
};

async function decodeJpegToGray(bytes, w, hh) {
  const bmp = await createImageBitmap(new Blob([bytes], { type: 'image/jpeg' }), { imageOrientation: 'none', colorSpaceConversion: 'none' });
  if (bmp.width !== w || bmp.height !== hh) throw new Fallback('JPEG de otro tamaño');
  const c = document.createElement('canvas');
  c.width = w;
  c.height = hh;
  const g = c.getContext('2d', { willReadFrequently: true });
  g.drawImage(bmp, 0, 0);
  const id = g.getImageData(0, 0, w, hh);
  const d = id.data;
  for (let i = 0; i < d.length; i += 4) {
    const y = Math.round(lum(d[i], d[i + 1], d[i + 2]));
    d[i] = d[i + 1] = d[i + 2] = y;
  }
  g.putImageData(id, 0, 0);
  const blob = await canvasToBlob(c, 'image/jpeg', 0.9);
  return new Uint8Array(await blob.arrayBuffer());
}

/** Pasa una imagen a gris. Devuelve false si ya era gris o es una máscara. Lo que no sabe hacer avisa con Fallback. */
async function convertImage(ctx, ref, st) {
  const dict = st.dict;
  if (ctx.lookup(dict.get(N('ImageMask')))?.toString() === 'true') return false;
  const w = num(ctx, dict.get(N('Width')));
  const hh = num(ctx, dict.get(N('Height')));
  const bpc = num(ctx, dict.get(N('BitsPerComponent')));
  if (!(w > 0 && hh > 0)) throw new Fallback('imagen sin tamaño');
  if (dict.get(N('Mask')) && ctx.lookup(dict.get(N('Mask'))) instanceof PDFArray) throw new Fallback('imagen con color transparente');
  const csObj = ctx.lookup(dict.get(N('ColorSpace')));
  if (!csObj) throw new Fallback('imagen sin espacio de color');
  const isIndexed = csObj instanceof PDFArray && nameOf(ctx.lookup(csObj.get(0))) === 'Indexed';
  const filters = filtersOf(ctx, dict);
  const dec = ctx.lookup(dict.get(N('Decode')));

  if (isIndexed) {
    const base = csKind(ctx, csObj.get(1));
    if (base === 'gray') return false;
    const hival = num(ctx, csObj.get(2));
    const lk = ctx.lookup(csObj.get(3));
    const raw = lk instanceof PDFHexString || lk instanceof PDFString ? lk.asBytes() : lk ? streamBytes(lk) : null;
    const k = KCOUNT[base];
    if (!raw || !(hival >= 0) || raw.length < (hival + 1) * k) throw new Fallback('paleta rara');
    const pal = new Uint8Array(hival + 1);
    for (let i = 0; i <= hival; i++) {
      const v = [...raw.subarray(i * k, i * k + k)].map((x) => x / 255);
      pal[i] = Math.round(toGray(base, v) * 255);
    }
    const hex = [...pal].map((x) => x.toString(16).padStart(2, '0')).join('');
    dict.set(N('ColorSpace'), ctx.obj([N('Indexed'), N('DeviceGray'), hival, PDFHexString.of(hex)]));
    return true;
  }

  const kind = csKind(ctx, csObj);
  if (kind === 'gray') return false;
  if (dec instanceof PDFArray && dec.asArray().some((x, i) => num(ctx, x) !== i % 2)) throw new Fallback('imagen con Decode');
  if (bpc !== 8) throw new Fallback('imagen de ' + bpc + ' bits');

  const keep = {};
  for (const key of ['SMask', 'Mask', 'Interpolate']) {
    const v = dict.get(N(key));
    if (v) keep[key] = v;
  }
  const base = { Type: N('XObject'), Subtype: N('Image'), Width: w, Height: hh, BitsPerComponent: 8, ...keep };
  let ns;
  if (filters.length === 1 && (filters[0] === 'DCTDecode' || filters[0] === 'DCT')) {
    if (kind !== 'rgb') throw new Fallback('JPEG en CMYK');
    const jpg = await decodeJpegToGray(st.getContents(), w, hh);
    ns = ctx.stream(jpg, { ...base, ColorSpace: N('DeviceRGB'), Filter: N('DCTDecode') });
  } else if (filters.every((f) => ['FlateDecode', 'Fl', 'LZWDecode', 'LZW', 'ASCII85Decode', 'A85', 'ASCIIHexDecode', 'AHx', 'RunLengthDecode', 'RL'].includes(f))) {
    const px = streamBytes(st);
    const k = KCOUNT[kind];
    if (px.length < w * hh * k) throw new Fallback('imagen con datos raros');
    const g = new Uint8Array(w * hh);
    for (let i = 0, j = 0; i < g.length; i++, j += k) g[i] = Math.round(255 * toGray(kind, kind === 'rgb' ? [px[j] / 255, px[j + 1] / 255, px[j + 2] / 255] : [px[j] / 255, px[j + 1] / 255, px[j + 2] / 255, px[j + 3] / 255]));
    ns = ctx.flateStream(g, { ...base, ColorSpace: N('DeviceGray') });
  } else {
    throw new Fallback('imagen ' + filters.join('+'));
  }
  ctx.assign(ref, ns);
  return true;
}

// ---------------- Páginas ----------------
async function convertDoc(lib, onProgress) {
  const ctx = lib.context;
  const seen = new Set();

  const grayArr = (arr) => {
    const v = arr.asArray().map((x) => num(ctx, x));
    if (v.some((x) => Number.isNaN(x)) || ![1, 3, 4].includes(v.length)) return null;
    return ctx.obj([toGray({ 1: 'gray', 3: 'rgb', 4: 'cmyk' }[v.length], v)]);
  };

  async function doXObject(res, name) {
    const xd = res && ctx.lookup(res.get(N('XObject')));
    const ref = xd instanceof PDFDict ? xd.get(N(name)) : null;
    if (!(ref instanceof PDFRef) || seen.has(ref.toString())) return;
    seen.add(ref.toString());
    const st = ctx.lookup(ref);
    const sub = nameOf(ctx.lookup(st?.dict?.get(N('Subtype'))));
    if (sub === 'Image') await convertImage(ctx, ref, st);
    else if (sub === 'Form') await doForm(ref, st, res);
  }

  async function doForm(ref, st, parentRes) {
    const res = ctx.lookup(st.dict.get(N('Resources'))) || parentRes;
    const { text, xobjs } = rewriteColors(ctx, bin2str(streamBytes(st)), res);
    const ns = ctx.flateStream(str2bin(text));
    for (const [k, v] of st.dict.entries()) {
      if (!['Length', 'Filter', 'DecodeParms', 'DL'].includes(nameOf(k))) ns.dict.set(k, v);
    }
    ctx.assign(ref, ns);
    for (const nm of xobjs) await doXObject(res, nm);
  }

  async function doAnnot(a) {
    const sub = nameOf(ctx.lookup(a.get(N('Subtype'))));
    if (sub === 'Link') { a.delete(N('C')); return; }
    for (const key of ['C', 'IC']) {
      const v = ctx.lookup(a.get(N(key)));
      if (v instanceof PDFArray) {
        const g = grayArr(v);
        if (g) a.set(N(key), g); else a.delete(N(key));
      }
    }
    const da = ctx.lookup(a.get(N('DA')));
    if (da instanceof PDFString || da instanceof PDFHexString) {
      const s = da.decodeText();
      const ns = s
        .replace(/([\d.]+)\s+([\d.]+)\s+([\d.]+)\s+rg/g, (_, r, g, b) => `${fmt(lum(+r, +g, +b))} g`)
        .replace(/([\d.]+)\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)\s+k/g, (_, c, m, y, k) => `${fmt(cmykGray(+c, +m, +y, +k))} g`);
      if (ns !== s) a.set(N('DA'), PDFString.of(ns));
    }
    const mk = ctx.lookup(a.get(N('MK')));
    if (mk instanceof PDFDict) {
      for (const key of ['BC', 'BG']) {
        const v = ctx.lookup(mk.get(N(key)));
        if (v instanceof PDFArray) { const g = grayArr(v); if (g) mk.set(N(key), g); else mk.delete(N(key)); }
      }
    }
    const ap = ctx.lookup(a.get(N('AP')));
    if (ap instanceof PDFDict) {
      for (const state of ['N', 'D', 'R']) {
        const e = ap.get(N(state));
        const o = ctx.lookup(e);
        const list = o instanceof PDFDict && !(o instanceof PDFRawStream) && !o.dict ? [...o.entries()].map(([, v]) => v) : [e];
        for (const r of list) {
          if (!(r instanceof PDFRef) || seen.has(r.toString())) continue;
          seen.add(r.toString());
          const st = ctx.lookup(r);
          if (st?.dict) await doForm(r, st, null);
        }
      }
    }
  }

  const pages = lib.getPages();
  for (let i = 0; i < pages.length; i++) {
    onProgress?.(i, pages.length);
    const node = pages[i].node;
    const res = node.Resources();
    const c = ctx.lookup(node.get(N('Contents')));
    const parts = c instanceof PDFArray ? c.asArray().map((x) => ctx.lookup(x)) : c ? [c] : [];
    const text = parts.map((p) => bin2str(streamBytes(p))).join('\n');
    const { text: nt, xobjs } = rewriteColors(ctx, text, res);
    node.set(N('Contents'), ctx.register(ctx.flateStream(str2bin(nt))));
    for (const nm of xobjs) await doXObject(res, nm);
    const annots = ctx.lookup(node.get(N('Annots')));
    if (annots instanceof PDFArray) {
      for (const r of annots.asArray()) {
        const a = ctx.lookup(r);
        if (a instanceof PDFDict) await doAnnot(a);
      }
    }
    await new Promise((r) => setTimeout(r, 0));
  }
}

/** Fracción de píxeles con color en un canvas. */
function colorShare(canvas) {
  const d = canvas.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, canvas.width, canvas.height).data;
  let n = 0;
  for (let i = 0; i < d.length; i += 4) {
    const mx = Math.max(d[i], d[i + 1], d[i + 2]);
    const mn = Math.min(d[i], d[i + 1], d[i + 2]);
    if (mx - mn > 28) n++;
  }
  return n / (d.length / 4);
}

/** Modo nítido. Devuelve los bytes, o lanza Fallback si el PDF no se puede convertir con seguridad. */
async function sharpMode(src, onProgress) {
  const lib = await libDoc(src, { fresh: true });
  try {
    await convertDoc(lib, onProgress);
  } catch (e) {
    if (e instanceof Fallback) throw e;
    console.warn('modo nítido falló', e);
    throw new Fallback(String(e?.message || e));
  }
  lib.setProducer('PDF Fácil');
  const bytes = await lib.save();
  // Revisión: se mira que de verdad no quede color en algunas páginas.
  const check = await openPdf(new File([bytes], 'x.pdf', { type: 'application/pdf' }));
  try {
    const n = check.numPages;
    const pick = [...new Set([1, Math.ceil(n / 2), n])];
    for (const p of pick) {
      const cv = await renderPage(check, p, { width: 360 });
      if (colorShare(cv) > 0.0005) throw new Fallback('quedó color en la página ' + p);
    }
  } finally {
    check.doc.destroy?.();
  }
  return bytes;
}

/** Modo imagen: cada página como foto en gris a 200 ppp. */
async function imageMode(src, onProgress) {
  const out = await PDFLib.PDFDocument.create();
  for (let p = 1; p <= src.numPages; p++) {
    onProgress?.(p - 1, src.numPages);
    const vp = await viewport1(src, p);
    const cv = await renderPage(src, p, { scale: 200 / 72 });
    const g = cv.getContext('2d', { willReadFrequently: true });
    const id = g.getImageData(0, 0, cv.width, cv.height);
    const d = id.data;
    for (let i = 0; i < d.length; i += 4) d[i] = d[i + 1] = d[i + 2] = Math.round(lum(d[i], d[i + 1], d[i + 2]));
    g.putImageData(id, 0, 0);
    const blob = await canvasToBlob(cv, 'image/jpeg', 0.85);
    const img = await out.embedJpg(new Uint8Array(await blob.arrayBuffer()));
    out.addPage([vp.width, vp.height]).drawImage(img, { x: 0, y: 0, width: vp.width, height: vp.height });
    cv.width = cv.height = 1;
    await new Promise((r) => setTimeout(r, 0));
  }
  out.setProducer('PDF Fácil');
  out.setCreator('PDF Fácil');
  return out.save();
}

export default {
  id: 'bn',
  title: 'Blanco y negro para imprimir',
  desc: 'Pasar a grises para gastar menos tinta',
  icon: 'bn',
  color: '#334155',
  accepts: 'pdf',

  render(shell, ctx) {
    let src = null;
    let mode = 'nitido';
    const isPdf = (f) => /\.pdf$/i.test(f.name) || f.type === 'application/pdf';

    async function open(files) {
      const s = await runJob('Abriendo…', async () => {
        try {
          return await openPdf(files[0]);
        } catch (e) {
          showError(e);
          return null;
        }
      });
      if (!s) return;
      src = s;
      draw();
    }

    async function save() {
      let fell = null;
      const bytes = await runJob('Pasando a blanco y negro…', async (b) => {
        if (mode === 'nitido') {
          try {
            return await sharpMode(src, (d, t) => b.progress(d, t));
          } catch (e) {
            if (!(e instanceof Fallback)) throw e;
            console.warn('Cae al modo imagen:', e.message);
            fell = e.message;
          }
        }
        return imageMode(src, (d, t) => b.progress(d, t, 'Pasando a gris…'));
      });
      if (!bytes) return;
      shell.setStep(3);
      let extra = null;
      if (fell) extra = tip('aviso', 'Este PDF tiene cosas que no se pueden pasar a gris conservando el texto, así que cada página quedó como imagen en gris. El texto ya no se puede seleccionar.');
      else if (mode === 'imagen') extra = tip('aviso', 'Cada página quedó como imagen en gris: el texto ya no se puede seleccionar.');
      finish({ blob: pdfBlob(bytes), name: `${baseName(src.name)} (blanco y negro).pdf`, extra, onMore: () => shell.setStep(2), onMenu: ctx.goMenu });
    }

    const zone = dropZone({ accept: 'application/pdf,.pdf', multiple: false, title: 'Elige el PDF que quieres pasar a blanco y negro', filter: isPdf, onFiles: open });

    function draw() {
      if (!src) {
        shell.setStep(1);
        shell.main.replaceChildren(zone);
        shell.setActions();
        return;
      }
      shell.setStep(2);
      const before = h('div', { class: 'bn-slot' });
      const after = h('div', { class: 'bn-slot' });
      (async () => {
        try {
          const dpr = Math.min(window.devicePixelRatio || 1, 2);
          const cv = await renderPage(src, 1, { width: 520 * dpr });
          cv.className = 'nup-canvas';
          const cv2 = document.createElement('canvas');
          cv2.width = cv.width;
          cv2.height = cv.height;
          cv2.getContext('2d').drawImage(cv, 0, 0);
          cv2.className = 'nup-canvas bn-gray';
          before.replaceChildren(cv);
          after.replaceChildren(cv2);
        } catch (e) {
          console.error(e);
        }
      })();
      const panel = h(
        'div',
        { class: 'side-panel' },
        h('div', { class: 'option-group' }, h('h3', {}, '¿Cómo lo pasamos?'), choice(
          [
            { value: 'nitido', label: 'Mantener texto nítido', desc: 'Recomendado: el texto sigue siendo texto y el PDF pesa poco' },
            { value: 'imagen', label: 'Como imagen', desc: 'Cada hoja como foto en gris (200 ppp). Más simple, pero el texto no se puede copiar' },
          ],
          mode,
          (v) => { mode = v; },
        )),
        tip('mano', 'Si el PDF no se puede pasar sin perder el texto, se hace como imagen y te lo avisamos.'),
        h('button', { class: 'btn btn-ghost', onClick: () => { src = null; draw(); } }, 'Usar otro PDF'),
      );
      const right = h(
        'div',
        { class: 'nup-right' },
        h('h3', {}, 'Primera página, antes y después'),
        h('div', { class: 'nup-previews' }, h('figure', { class: 'nup-fig' }, before, h('figcaption', {}, 'Antes')), h('figure', { class: 'nup-fig' }, after, h('figcaption', {}, 'Después'))),
      );
      shell.main.replaceChildren(h('section', { class: 'split' }, panel, right));
      shell.setActions(h('p', { class: 'action-info' }, plural(src.numPages, 'página', 'páginas')), h('button', { class: 'btn btn-primary btn-lg', onClick: save }, icon('descargar'), 'Pasar a blanco y negro'));
    }

    draw();
    if (ctx.initialFiles?.length) open(ctx.initialFiles);
  },
};
