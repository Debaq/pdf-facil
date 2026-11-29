// Etiquetas con QR: una hoja de etiquetas adhesivas donde CADA etiqueta lleva un QR distinto, a partir de una lista
// (pegada o desde Excel/CSV). El PDF sale con el QR vectorial y el texto con fuentes estándar.
import { h, icon, toast, download, plural, UserError } from '../util.js';
import { choice, dropZone, runJob, showError, tip } from '../ui.js';
import { cargarQr, matrix, drawQrPdf, safe, fit, MM, SHEETS } from '../qrcore.js';
import { readWorkbook } from '../office.js';
import { openPdf, renderPage } from '../pdf.js';

const MAX_ROWS = 5000;
const EXAMPLE = 'EQ-001; Centrífuga; Laboratorio 2\nEQ-002; Microscopio; Laboratorio 1\nEQ-003; Balanza; Bodega';

// ---------- Hojas de etiquetas (mm). ml/mt = margen izquierdo/superior, gx/gy = espacio entre etiquetas ----------
const FORMATS = [
  { id: 'a4-3x7', group: 'A4', paper: 'a4', cols: 3, rows: 7, w: 70, h: 42.3, ml: 0, mt: 0.45, gx: 0, gy: 0 },
  { id: 'a4-3x8', group: 'A4', paper: 'a4', cols: 3, rows: 8, w: 70, h: 37, ml: 0, mt: 0.5, gx: 0, gy: 0 },
  { id: 'a4-2x7', group: 'A4', paper: 'a4', cols: 2, rows: 7, w: 99.1, h: 38.1, ml: 4.65, mt: 15.15, gx: 2.5, gy: 0 },
  { id: 'a4-2x4', group: 'A4', paper: 'a4', cols: 2, rows: 4, w: 99.1, h: 67.7, ml: 4.65, mt: 13, gx: 2.5, gy: 0 },
  { id: 'a4-4x10', group: 'A4', paper: 'a4', cols: 4, rows: 10, w: 48.5, h: 25.4, ml: 8, mt: 21.5, gx: 0, gy: 0 },
  { id: 'a4-5x13', group: 'A4', paper: 'a4', cols: 5, rows: 13, w: 38, h: 21.2, ml: 4.75, mt: 10.7, gx: 2.5, gy: 0 },
  { id: 'carta-3x10', group: 'Carta', paper: 'carta', cols: 3, rows: 10, w: 66.7, h: 25.4, ml: 4.76, mt: 12.7, gx: 3.18, gy: 0, note: 'tipo 5160' },
  { id: 'carta-2x10', group: 'Carta', paper: 'carta', cols: 2, rows: 10, w: 101.6, h: 25.4, ml: 4.76, mt: 12.7, gx: 3.18, gy: 0, note: 'tipo 5161' },
  { id: 'custom', group: 'Otro', paper: 'a4', cols: 3, rows: 8, w: 0, h: 0, ml: 0, mt: 0, gx: 0, gy: 0 },
];
const nf = (n) => String(Math.round(n * 100) / 100).replace('.', ',');
const fmtLabel = (f) => (f.id === 'custom' ? 'Personalizado (tú eliges filas, columnas y márgenes)' : `${f.group} ${f.cols} × ${f.rows} · ${nf(f.w)} × ${nf(f.h)} mm${f.note ? ` · ${f.note}` : ''} · ${f.cols * f.rows} por hoja`);

// ---------- Lectura de la lista ----------
/** Separa texto en filas y columnas (acepta comillas, como un CSV). */
function parseDelimited(text, d) {
  const rows = [];
  let row = [];
  let cell = '';
  let q = false;
  const s = text.replace(/^﻿/, '');
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (q) {
      if (ch === '"') {
        if (s[i + 1] === '"') { cell += '"'; i++; } else q = false;
      } else cell += ch;
    } else if (ch === '"' && cell === '') q = true;
    else if (ch === d) { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && s[i + 1] === '\n') i++;
      row.push(cell); rows.push(row); row = []; cell = '';
    } else cell += ch;
  }
  row.push(cell);
  rows.push(row);
  return rows;
}
function parseText(text) {
  const lines = text.split(/\r\n|\n|\r/).filter((l) => l.trim());
  if (!lines.length) return [];
  let d = null;
  for (const c of ['\t', ';', ',']) {
    if (lines.filter((l) => l.includes(c)).length >= Math.max(1, lines.length * 0.6)) { d = c; break; }
  }
  return d ? parseDelimited(text, d) : lines.map((l) => [l]);
}
/** Deja la tabla limpia: textos recortados, sin filas vacías, todas del mismo ancho, sin columnas vacías. */
function clean(rows) {
  let out = rows.map((r) => r.map((c) => String(c ?? '').replace(/\s+/g, ' ').trim())).filter((r) => r.some(Boolean));
  const n = out.reduce((m, r) => Math.max(m, r.length), 0);
  out = out.map((r) => [...r, ...Array(n - r.length).fill('')]);
  const keep = [...Array(n).keys()].filter((c) => out.some((r) => r[c]));
  return out.map((r) => keep.map((c) => r[c]));
}
const isNum = (s) => /^[\d\s.,:/-]+$/.test(s) && /\d/.test(s);
const isUrl = (s) => /^(https?:\/\/|www\.)\S+$/i.test(s) || /^[\w-]+(\.[\w-]+)+\/\S*$/i.test(s);
/** ¿La primera fila parece de títulos (Código, Nombre…)? */
function looksHeader(rows) {
  if (rows.length < 2) return false;
  const a = rows[0];
  if (a.some((c) => !c || isNum(c) || isUrl(c) || c.length > 40)) return false;
  const b = rows[1];
  return b.some((c, i) => isNum(c) || isUrl(c) || (/\d/.test(c) && !/\d/.test(a[i])));
}
// "www.algo.cl" sin https:// se completa, para que el celular lo abra como página (igual que en "Crear QR")
const urlish = (s) => (/^(www\.)?[\w-]+(\.[\w-]+)+(\/\S*)?$/i.test(s) && !/\s/.test(s) && !/^\d+([.,]\d+)*$/.test(s) ? `https://${s}` : s);

async function readTextFile(file) {
  const buf = await file.arrayBuffer();
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch {
    return new TextDecoder('windows-1252').decode(buf);
  }
}

// ---------- Cuántos datos aguanta un QR (corrección M, bytes por versión 1 a 20) ----------
const CAP = [14, 26, 42, 62, 84, 106, 122, 152, 180, 213, 251, 287, 331, 362, 412, 450, 504, 560, 624, 666];
const MAX_BYTES = 2331;
const enc = new TextEncoder();
function qrModules(text) {
  const n = enc.encode(text).length;
  if (n > MAX_BYTES) return Infinity;
  const v = CAP.findIndex((c) => n <= c);
  return 17 + 4 * (v < 0 ? 21 : v + 1);
}

// ---------- Diseño de la hoja ----------
function geometry(f) {
  const [W, H] = SHEETS[f.paper];
  return { W, H, cols: f.cols, rows: f.rows, w: f.w * MM, h: f.h * MM, ml: f.ml * MM, mt: f.mt * MM, gx: f.gx * MM, gy: f.gy * MM };
}
/** Medidas de lo que va dentro de una etiqueta (en pt). */
function inner(g) {
  const hmm = g.h / MM;
  // Margen interno de 2 a 4 mm: deja el blanco que necesita el QR alrededor para leerse bien, y lo aleja
  // del borde de la hoja (muchas impresoras no imprimen los primeros 3-4 mm).
  const pad = Math.min(4, Math.max(2, hmm * 0.1)) * MM;
  const qr = Math.max(8 * MM, Math.min(g.h - 2 * pad, g.w * 0.5));
  const textW = g.w - 3 * pad - qr;
  const withText = textW >= 10 * MM;
  const maxLines = hmm < 24 ? 1 : hmm < 32 ? 2 : 3;
  const fs = Math.min(13, Math.max(6, hmm * 0.36));
  return { pad, qr, textW, withText, maxLines, fs };
}

/**
 * Arma el PDF. items = [{ qr, lines }]. start = número de etiqueta donde empieza (1 = la primera).
 * Con `soloPrimera` solo arma la primera hoja (para la vista previa).
 */
async function buildPdf(lib, items, f, { start = 1, cut = false, soloPrimera = false } = {}) {
  const g = geometry(f);
  const per = g.cols * g.rows;
  const off = Math.min(Math.max(1, start), per) - 1;
  if (soloPrimera) items = items.slice(0, per - off);
  const doc = await PDFLib.PDFDocument.create();
  const bold = await doc.embedFont(PDFLib.StandardFonts.HelveticaBold);
  const reg = await doc.embedFont(PDFLib.StandardFonts.Helvetica);
  const m = inner(g);
  const gray = PDFLib.rgb(0.7, 0.7, 0.7);
  const cache = new Map();
  const pages = Math.max(1, Math.ceil((off + items.length) / per));
  for (let p = 0; p < pages; p++) doc.addPage([g.W, g.H]);
  items.forEach((it, k) => {
    const i = off + k;
    const page = doc.getPage(Math.floor(i / per));
    const pos = i % per;
    const c = pos % g.cols;
    const r = Math.floor(pos / g.cols);
    const x0 = g.ml + c * (g.w + g.gx);
    const y0 = g.H - g.mt - (r + 1) * g.h - r * g.gy;
    if (cut) page.drawRectangle({ x: x0, y: y0, width: g.w, height: g.h, borderColor: gray, borderWidth: 0.4, borderDashArray: [3, 3] });
    let mat = cache.get(it.qr);
    if (!mat) {
      try {
        mat = matrix(lib, it.qr, 'M');
      } catch {
        throw new UserError(`El texto de la fila ${it.n ?? k + 1} es demasiado largo para un código QR. Acórtalo y vuelve a intentar.`);
      }
      if (cache.size < 300) cache.set(it.qr, mat);
    }
    const qx = m.withText ? x0 + m.pad : x0 + (g.w - m.qr) / 2;
    drawQrPdf(page, mat, qx, y0 + (g.h - m.qr) / 2, m.qr);
    if (!m.withText) return;
    const lines = it.lines.filter(Boolean).slice(0, m.maxLines);
    if (!lines.length) return;
    const sizes = lines.map((_, j) => (j === 0 ? m.fs : m.fs * 0.8));
    const texts = lines.map((l, j) => {
      const font = j === 0 ? bold : reg;
      const raw = safe(font, l);
      let s = sizes[j];
      while (s > 5.5 && font.widthOfTextAtSize(raw, s) > m.textW) s -= 0.5;
      sizes[j] = s;
      return fit(font, raw, s, m.textW);
    });
    const total = sizes.reduce((a, s) => a + s * 1.25, 0);
    let y = y0 + g.h / 2 + total / 2;
    const tx = x0 + m.pad * 2 + m.qr;
    texts.forEach((t, j) => {
      y -= sizes[j] * 1.25;
      page.drawText(t, { x: tx, y: y + sizes[j] * 0.28, size: sizes[j], font: j === 0 ? bold : reg, color: j === 0 ? PDFLib.rgb(0.05, 0.05, 0.05) : PDFLib.rgb(0.3, 0.3, 0.3) });
    });
  });
  doc.setTitle('Etiquetas con QR');
  doc.setProducer('PDF Fácil');
  doc.setCreator('PDF Fácil');
  return { bytes: await doc.save(), pages };
}

// ---------- Herramienta ----------
export default {
  id: 'etiquetas',
  title: 'Etiquetas con QR',
  desc: 'Una hoja de etiquetas, cada una con su propio QR',
  icon: 'etiquetas',
  color: '#0f766e',
  accepts: 'none',

  render(shell) {
    let lib = null;
    const ready = cargarQr()
      .then((l) => (lib = l))
      .catch(() => toast('No pude preparar los códigos QR. Cierra y abre la app otra vez.', 'error'));

    // Lista
    let source = ''; // nombre del archivo (para mostrar)
    let book = null; // Excel: { XLSX, sheets }
    let sheetIdx = 0;
    let raw = []; // filas tal como llegaron
    let hasHeader = false;
    let numbering = false;
    let prefix = '';
    // Qué va dónde (índices de columna)
    let qrCols = [0];
    let lineCols = [0, 1, 2];
    // Formato
    let fmtId = 'a4-3x8';
    const custom = { paper: 'a4', cols: 3, rows: 8, mt: 10, ml: 10, mr: 10, mb: 10 };
    let start = 1;
    let cut = false;
    let onForm = false;

    // ---- Datos derivados
    const body = () => (hasHeader ? raw.slice(1) : raw);
    const base = () => (raw[0] ? raw[0].length : 0);
    const ncols = () => base() + (numbering ? 1 : 0);
    const colName = (c) => (numbering && c === base() ? 'Número' : hasHeader && raw[0][c] ? raw[0][c] : `Columna ${c + 1}`);
    const cell = (row, i, c) => (c < base() ? row[c] : `${prefix}${i + 1}`);
    function format() {
      const f = FORMATS.find((x) => x.id === fmtId);
      if (f.id !== 'custom') return f;
      const [W, H] = SHEETS[custom.paper];
      const cols = Math.max(1, custom.cols | 0);
      const rows = Math.max(1, custom.rows | 0);
      const w = Math.max(5, (W / MM - custom.ml - custom.mr) / cols);
      const hh = Math.max(5, (H / MM - custom.mt - custom.mb) / rows);
      return { ...f, paper: custom.paper, cols, rows, w, h: hh, ml: custom.ml, mt: custom.mt, gx: 0, gy: 0 };
    }
    function items() {
      const qs = qrCols.filter((c) => c < ncols()).sort((a, b) => a - b);
      return body().map((row, i) => {
        const parts = qs.map((c) => [colName(c), cell(row, i, c)]).filter(([, v]) => v);
        const qr = qs.length <= 1 ? urlish(parts[0]?.[1] || '') : parts.map(([n, v]) => `${n}: ${v}`).join(' · ');
        return { qr, lines: lineCols.map((c) => (c >= 0 && c < ncols() ? cell(row, i, c) : '')), n: i + 1 + (hasHeader ? 1 : 0) };
      });
    }
    /** Elecciones por omisión: el QR en la columna con enlaces (o la primera) y el texto con las demás. */
    function defaults() {
      const n = ncols();
      const rows = body().slice(0, 20);
      const urlCol = [...Array(base()).keys()].find((c) => rows.some((r) => isUrl(r[c])));
      qrCols = [urlCol ?? 0];
      if (n === 1) {
        lineCols = [0, -1, -1];
        return;
      }
      const others = [...Array(n).keys()].filter((c) => c !== urlCol);
      lineCols = [...others.slice(0, 3), -1, -1, -1].slice(0, 3);
    }

    // ---- Paso 1: la lista
    const area = h('textarea', { class: 'stamp-in etq-area', rows: '8', placeholder: `Una etiqueta por línea. Por ejemplo:\n\n${EXAMPLE}`, spellcheck: 'false', 'aria-label': 'Lista de etiquetas' });
    area.addEventListener('input', setButtons);

    function drawInput() {
      onForm = false;
      shell.setStep(1);
      const zone = dropZone({
        accept: '.xlsx,.xlsm,.ods,.csv,.tsv,.txt',
        multiple: false,
        title: 'O sube tu lista de Excel o CSV',
        hint: 'Se usa la primera hoja (puedes elegir otra después)',
        filter: (f) => /\.(xlsx|xlsm|ods|csv|tsv|txt)$/i.test(f.name),
        onFiles: ([f]) => loadFile(f),
      });
      shell.main.replaceChildren(
        h(
          'section',
          { class: 'work etq-in' },
          h('div', { class: 'etq-paste' }, h('h3', {}, 'Pega tu lista'), h('p', { class: 'muted small' }, 'Una línea por etiqueta. Si la copiaste de Excel, también sirve: las columnas se separan solas.'), area),
          zone,
        ),
      );
      setButtons();
    }

    async function loadFile(file) {
      const res = await runJob('Leyendo tu lista…', async () => {
        if (/\.(xlsx|xlsm|ods)$/i.test(file.name)) {
          const b = await readWorkbook(file);
          const first = b.sheets.findIndex((s) => !s.empty && !s.hidden);
          const idx = first >= 0 ? first : b.sheets.findIndex((s) => !s.empty);
          if (idx < 0) throw new UserError('Este archivo no tiene datos.');
          return { b, idx };
        }
        return { rows: parseText(await readTextFile(file)) };
      });
      if (!res) return;
      source = file.name;
      if (res.b) {
        book = res.b;
        sheetIdx = res.idx;
        if (!setRaw(sheetRows())) return;
      } else {
        book = null;
        if (!setRaw(res.rows)) return;
      }
      drawForm();
    }
    const sheetRows = () => book.XLSX.utils.sheet_to_json(book.sheets[sheetIdx].ws, { header: 1, raw: false, defval: '', blankrows: false });
    function setRaw(rows) {
      const c = clean(rows);
      if (!c.length) {
        showError(new UserError('No encontré nada en la lista. Revisa que tenga al menos una línea con texto.'));
        return false;
      }
      if (c.length > MAX_ROWS) {
        toast(`La lista es muy larga: se usan las primeras ${MAX_ROWS} filas.`, 'error');
        c.length = MAX_ROWS;
      }
      raw = c;
      hasHeader = looksHeader(c);
      numbering = false;
      prefix = '';
      start = 1;
      defaults();
      return true;
    }

    // ---- Paso 2: elegir y revisar
    const prev = h('div', { class: 'etq-prev' });
    const info = h('p', { class: 'muted small etq-info' });
    const warn = h('div', { class: 'etq-warn', hidden: true });
    let token = 0;
    let timer = 0;
    let problem = false;

    function check(label, value, onChange, cls = '') {
      const i = h('input', { type: 'checkbox', checked: value });
      i.addEventListener('change', () => onChange(i.checked));
      return h('label', { class: `etq-check ${cls}`.trim() }, i, h('span', {}, label));
    }
    const colOptions = (sel) => [h('option', { value: '-1', selected: sel === -1 }, '(ninguna)'), ...[...Array(ncols()).keys()].map((c) => h('option', { value: String(c), selected: sel === c }, colName(c)))];

    function drawForm() {
      onForm = true;
      shell.setStep(2);
      const n = body().length;
      const sample = (c) => {
        if (c >= base() || (hasHeader && raw[0][c])) return '';
        const v = body().find((r) => r[c])?.[c];
        return v ? ` (ej.: ${v.length > 18 ? `${v.slice(0, 18)}…` : v})` : '';
      };
      const sheetSel =
        book &&
        book.sheets.filter((s) => !s.empty).length > 1 &&
        h(
          'label',
          { class: 'md-row' },
          h('span', {}, 'Hoja del Excel'),
          h('select', { class: 'stamp-in', onChange: (e) => { sheetIdx = Number(e.target.value); if (setRaw(sheetRows())) drawForm(); } }, book.sheets.map((s, i) => !s.empty && h('option', { value: String(i), selected: i === sheetIdx }, s.name))),
        );
      const headChk = check('La primera fila son títulos (Código, Nombre…)', hasHeader, (v) => {
        hasHeader = v && raw.length > 1;
        if (v && !hasHeader) toast('Necesitas al menos una fila de datos.', 'error');
        defaults();
        drawForm();
      });
      const qrBox = h(
        'div',
        { class: 'etq-chips' },
        [...Array(ncols()).keys()].map((c) =>
          check(`${colName(c)}${sample(c)}`, qrCols.includes(c), (v) => {
            qrCols = v ? [...qrCols, c] : qrCols.filter((x) => x !== c);
            if (!qrCols.length) {
              qrCols = [c];
              drawForm();
            } else update();
          }, 'etq-chip'),
        ),
      );
      const lineSels = [0, 1, 2].map((j) =>
        h('label', { class: 'md-row' }, h('span', {}, j === 0 ? 'Línea 1 (en negrita)' : `Línea ${j + 1}`), h('select', { class: 'stamp-in', onChange: (e) => { lineCols[j] = Number(e.target.value); update(); } }, colOptions(lineCols[j]))),
      );
      const numChk = check('Mi lista no tiene códigos: agregar números (1, 2, 3…)', numbering, (v) => {
        numbering = v;
        if (v) {
          qrCols = [base()];
          lineCols = [base(), base() > 0 ? 0 : -1, base() > 1 ? 1 : -1];
        } else defaults();
        drawForm();
      });
      const prefIn = numbering && h('label', { class: 'md-row' }, h('span', {}, 'Empezar cada número con (opcional)'), h('input', { type: 'text', class: 'stamp-in', value: prefix, placeholder: 'Ej.: CAJA-', onInput: (e) => { prefix = e.target.value; update(); } }));

      const fmtSel = h(
        'select',
        { class: 'stamp-in', 'aria-label': 'Tamaño de la etiqueta', onChange: (e) => { fmtId = e.target.value; drawForm(); } },
        [['A4', 'Hojas A4'], ['Carta', 'Hojas Carta'], ['Otro', 'Otro']].map(([g, t]) => h('optgroup', { label: t }, FORMATS.filter((x) => x.group === g).map((x) => h('option', { value: x.id, selected: x.id === fmtId }, fmtLabel(x))))),
      );
      const num = (key, label, min = 0, step = 1) =>
        h('label', { class: 'md-row' }, h('span', {}, label), h('input', { type: 'number', class: 'stamp-in', min: String(min), step: String(step), inputmode: 'decimal', value: String(custom[key]), onInput: (e) => { custom[key] = Math.max(min, Number(e.target.value) || 0); update(); } }));
      const customBox =
        fmtId === 'custom' &&
        h(
          'div',
          { class: 'etq-custom' },
          h('div', { class: 'option-group' }, h('h3', {}, 'Papel'), choice([{ value: 'a4', label: 'A4' }, { value: 'carta', label: 'Carta' }], custom.paper, (v) => { custom.paper = v; update(); }, { className: 'compact' })),
          h('div', { class: 'etq-grid2' }, num('cols', 'Columnas', 1), num('rows', 'Filas', 1), num('mt', 'Margen arriba (mm)', 0, 0.5), num('mb', 'Margen abajo (mm)', 0, 0.5), num('ml', 'Margen izquierdo (mm)', 0, 0.5), num('mr', 'Margen derecho (mm)', 0, 0.5)),
        );
      const startIn = h('input', { type: 'number', class: 'stamp-in etq-start', min: '1', inputmode: 'numeric', value: String(start), 'aria-label': 'Empezar en la etiqueta número', onInput: (e) => { start = Math.max(1, Math.floor(Number(e.target.value)) || 1); update(); } });
      const cutChk = check('Dibujar líneas de corte (para papel normal)', cut, (v) => { cut = v; update(); });

      shell.main.replaceChildren(
        h(
          'section',
          { class: 'work etq-work' },
          h(
            'div',
            { class: 'etq-form' },
            h('div', { class: 'etq-block' }, h('div', { class: 'qrt-head' }, h('h3', {}, 'Tu lista'), h('button', { class: 'btn btn-ghost btn-sm', onClick: drawInput }, 'Cambiar lista')), h('p', { class: 'muted small' }, `${source ? `${source}: ` : ''}${plural(n, 'etiqueta', 'etiquetas')}, ${plural(base(), 'columna', 'columnas')}.`), sheetSel, headChk),
            h('div', { class: 'etq-block' }, h('h3', {}, '¿Qué va en el código QR?'), h('p', { class: 'muted small' }, 'Marca una columna (por ejemplo el enlace o el código). Si marcas varias, el QR junta todo: "Código: X · Nombre: Y".'), qrBox, numChk, prefIn),
            h('div', { class: 'etq-block' }, h('h3', {}, '¿Qué texto va escrito?'), h('p', { class: 'muted small' }, 'Hasta 3 líneas. En etiquetas chicas caben menos.'), ...lineSels),
            h('div', { class: 'etq-block' }, h('h3', {}, 'Tamaño de la etiqueta'), h('p', { class: 'muted small' }, 'Elige el de tu hoja adhesiva (viene en la caja).'), fmtSel, customBox),
            h('div', { class: 'etq-block' }, h('h3', {}, 'Para imprimir'), h('label', { class: 'md-row' }, h('span', {}, 'Empezar en la etiqueta número'), startIn, h('small', { class: 'muted' }, 'Sirve para usar una hoja que ya está a medias: 1 es la primera etiqueta, arriba a la izquierda.')), cutChk),
          ),
          h('div', { class: 'etq-side' }, h('h3', {}, 'Así se verá'), prev, info, warn, tip('imprimir', 'Imprime al 100 % (sin "ajustar a la página") para que las etiquetas calcen.')),
        ),
      );
      update();
    }

    function update() {
      const f = format();
      const per = f.cols * f.rows;
      const its = items();
      const useful = its.filter((x) => x.qr);
      const off = Math.min(start, per) - 1;
      const total = Math.ceil((off + useful.length) / per) || 1;
      // Avisos
      const qmm = inner(geometry(f)).qr / MM;
      const tooBig = [];
      const dense = [];
      for (const it of useful) {
        const mods = qrModules(it.qr);
        if (mods === Infinity) tooBig.push(it.n);
        else if (qmm / mods < 0.3) dense.push(it.n);
      }
      const empty = its.length - useful.length;
      const list = (a) => (a.length > 6 ? `${a.slice(0, 6).join(', ')} y ${a.length - 6} más` : a.join(', '));
      const msgs = [];
      if (tooBig.length) msgs.push(['err', `No cabe en un QR (texto demasiado largo). Fila${tooBig.length > 1 ? 's' : ''} de tu lista: ${list(tooBig)}. Acórtalo.`]);
      if (dense.length) msgs.push(['warn', `Texto muy largo para una etiqueta tan chica: el QR saldría muy apretado y costaría leerlo. Fila${dense.length > 1 ? 's' : ''} de tu lista: ${list(dense)}. Prueba con una etiqueta más grande o un texto más corto.`]);
      if (empty) msgs.push(['warn', `${plural(empty, 'fila queda', 'filas quedan')} sin QR porque la columna elegida está vacía: no se imprime${empty > 1 ? 'n' : ''}.`]);
      if (start > per) msgs.push(['warn', `Esta hoja tiene ${per} etiquetas: se empieza en la última (${per}).`]);
      warn.replaceChildren(...msgs.map(([k, t]) => h('p', { class: `etq-msg ${k}` }, icon('aviso'), h('span', {}, t))));
      warn.hidden = !msgs.length;
      problem = tooBig.length > 0 || !useful.length;
      info.textContent = useful.length ? `Hoja 1 de ${total} · ${plural(useful.length, 'etiqueta', 'etiquetas')} en total` : 'No hay nada que imprimir: elige una columna con datos para el QR.';
      setButtons();
      // Vista previa real: se arma la primera hoja del PDF y se dibuja con el mismo lector del visor
      const my = ++token;
      clearTimeout(timer);
      timer = setTimeout(async () => {
        if (!useful.length) return prev.replaceChildren(h('p', { class: 'muted' }, 'Aquí verás la hoja.'));
        await ready;
        if (!lib || my !== token) return;
        let src;
        try {
          const { bytes } = await buildPdf(lib, useful.filter((x) => qrModules(x.qr) !== Infinity), f, { start, cut, soloPrimera: true });
          if (my !== token) return;
          src = await openPdf(new File([bytes], 'etiquetas.pdf', { type: 'application/pdf' }));
          const canvas = await renderPage(src, 1, { width: 760 });
          if (my === token) {
            canvas.className = 'etq-sheet';
            canvas.setAttribute('role', 'img');
            canvas.setAttribute('aria-label', 'Vista previa de la primera hoja de etiquetas');
            prev.replaceChildren(canvas);
          }
        } catch (e) {
          console.error(e);
          if (my === token) prev.replaceChildren(h('p', { class: 'muted' }, 'No pude dibujar la vista previa.'));
        } finally {
          src?.doc?.destroy?.();
        }
      }, 120);
    }

    function setButtons() {
      if (!onForm) {
        return shell.setActions(h('button', { class: 'btn btn-primary btn-lg', disabled: !area.value.trim(), onClick: usePasted }, icon('flecha'), 'Seguir'));
      }
      shell.setActions(h('button', { class: 'btn btn-primary btn-lg', disabled: problem, onClick: go }, icon('descargar'), 'Descargar etiquetas (PDF)'));
    }

    function usePasted() {
      source = '';
      book = null;
      if (setRaw(parseText(area.value))) drawForm();
    }

    async function go() {
      await ready;
      if (!lib) return;
      const f = format();
      const useful = items().filter((x) => x.qr);
      const res = await runJob('Armando las etiquetas…', async () => buildPdf(lib, useful, f, { start, cut }));
      if (!res) return;
      download(new Blob([res.bytes], { type: 'application/pdf' }), 'Etiquetas QR.pdf');
      shell.setStep(3);
      toast(`Listo: ${plural(useful.length, 'etiqueta', 'etiquetas')} en ${plural(res.pages, 'hoja', 'hojas')}. Imprime al 100 % (sin "ajustar a la página").`, 'ok');
    }

    drawInput();
  },
};
