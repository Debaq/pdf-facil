// Comparar dos versiones de un PDF: marca en rojo lo que se quitó y en verde lo que se agregó.
// Compara el texto palabra por palabra (todo el documento, sin importar los saltos de línea).
// Si un PDF es un escaneo (sin texto), compara las hojas como imagen y marca las zonas distintas.
import { h, icon, baseName, plural, formatSize, nextFrame } from '../util.js';
import { openPdf, pdfBlob, renderPage, viewport1, pageTextItems } from '../pdf.js';
import { dropZone, runJob, finish, showError, tip, modal } from '../ui.js';
import { rectToView } from '../viewer.js';

const isPdf = (f) => /\.pdf$/i.test(f.name) || f.type === 'application/pdf';
const MIN_TEXT = 5; // menos palabras que esto en todo el PDF = escaneo
const MAX_D = 3000; // tope de diferencias para el cálculo exacto

// ---------- Texto con posiciones ----------

/** Palabras de todo el documento: { text, page, rects: [{x0,y0,x1,y1}] } (rects en 0..1 de la hoja). */
async function extractWords(src, onProgress) {
  const words = [];
  for (let p = 1; p <= src.numPages; p++) {
    onProgress?.(p - 1, src.numPages);
    const vp = await viewport1(src, p);
    const items = await pageTextItems(src, p);
    let cur = null; // palabra que podría seguir en el próximo trozo
    let prev = null;
    for (const it of items) {
      const str = it.str;
      const [, b, c, d, e, f] = it.transform;
      const fh = Math.hypot(c, d) || it.height || 10;
      const rotated = Math.abs(b) > 0.01;
      let last = null;
      for (const m of str.matchAll(/\S+/g)) {
        let rect = null;
        if (!rotated && str.length) {
          const a = m.index / str.length;
          const z = (m.index + m[0].length) / str.length;
          const r = rectToView(vp, [e + it.width * a - 0.5, f - fh * 0.25, e + it.width * z + 0.5, f + fh * 0.9]);
          rect = {
            x0: Math.max(0, Math.min(r[0], r[2]) / vp.width),
            y0: Math.max(0, Math.min(r[1], r[3]) / vp.height),
            x1: Math.min(1, Math.max(r[0], r[2]) / vp.width),
            y1: Math.min(1, Math.max(r[1], r[3]) / vp.height),
          };
        }
        const text = m[0].normalize('NFC');
        const joins = m.index === 0 && cur && prev && Math.abs(prev.f - f) < fh * 0.3 && Math.abs(e - prev.end) < fh * 0.25;
        if (joins) {
          cur.text += text;
          if (rect) cur.rects.push(rect);
          last = cur;
        } else {
          last = { text, page: p, rects: rect ? [rect] : [] };
          words.push(last);
        }
        cur = last;
      }
      // La palabra sigue en el próximo trozo solo si este termina pegado a ella.
      const endsOpen = last && /\S$/.test(str) && !it.hasEOL;
      if (!endsOpen) cur = null;
      prev = { end: e + it.width, f };
    }
    await nextFrame();
  }
  return words;
}

// ---------- Diferencias (Myers) ----------

/** Devuelve [{ t: '=' | '-' | '+', i, j }] con i/j = posición en A/B. */
function diffWords(A, B) {
  let p = 0;
  while (p < A.length && p < B.length && A[p] === B[p]) p++;
  let s = 0;
  while (s < A.length - p && s < B.length - p && A[A.length - 1 - s] === B[B.length - 1 - s]) s++;
  const a = A.slice(p, A.length - s);
  const b = B.slice(p, B.length - s);
  const N = a.length;
  const M = b.length;
  const ops = [];
  for (let i = 0; i < p; i++) ops.push({ t: '=', i, j: i });

  const middle = [];
  if (N === 0) for (let j = 0; j < M; j++) middle.push({ t: '+', i: 0, j });
  else if (M === 0) for (let i = 0; i < N; i++) middle.push({ t: '-', i, j: 0 });
  else {
    const max = Math.min(N + M, MAX_D);
    const off = max + 1;
    const V = new Int32Array(2 * max + 3);
    const trace = [];
    let found = -1;
    for (let d = 0; d <= max && found < 0; d++) {
      trace.push(V.slice(off - d - 1, off + d + 2));
      for (let k = -d; k <= d; k += 2) {
        let x = k === -d || (k !== d && V[off + k - 1] < V[off + k + 1]) ? V[off + k + 1] : V[off + k - 1] + 1;
        let y = x - k;
        while (x < N && y < M && a[x] === b[y]) { x++; y++; }
        V[off + k] = x;
        if (x >= N && y >= M) { found = d; break; }
      }
    }
    if (found < 0) {
      // Demasiado distintos: se toma todo como quitado y agregado.
      for (let i = 0; i < N; i++) middle.push({ t: '-', i, j: 0 });
      for (let j = 0; j < M; j++) middle.push({ t: '+', i: N, j });
    } else {
      let x = N;
      let y = M;
      const rev = [];
      for (let d = found; d > 0; d--) {
        const snap = trace[d];
        const g = (k) => snap[k + d + 1];
        const k = x - y;
        const pk = k === -d || (k !== d && g(k - 1) < g(k + 1)) ? k + 1 : k - 1;
        const px = g(pk);
        const py = px - pk;
        while (x > px && y > py) { rev.push({ t: '=', i: x - 1, j: y - 1 }); x--; y--; }
        if (x === px) { rev.push({ t: '+', i: x, j: y - 1 }); y--; } else { rev.push({ t: '-', i: x - 1, j: y }); x--; }
      }
      while (x > 0 && y > 0) { rev.push({ t: '=', i: x - 1, j: y - 1 }); x--; y--; }
      middle.push(...rev.reverse());
    }
  }
  for (const o of middle) ops.push({ t: o.t, i: o.i + p, j: o.j + p });
  for (let k = 0; k < s; k++) ops.push({ t: '=', i: A.length - s + k, j: B.length - s + k });
  return ops;
}

/** Une recuadros de palabras seguidas en la misma línea. */
function mergeRects(rects) {
  const out = [];
  for (const r of rects) {
    const l = out[out.length - 1];
    if (l && Math.abs(l.y0 - r.y0) < 0.004 && r.x0 - l.x1 < 0.02 && r.x0 >= l.x0 - 0.001) {
      l.x1 = Math.max(l.x1, r.x1);
      l.y1 = Math.max(l.y1, r.y1);
    } else out.push({ ...r });
  }
  return out;
}

/**
 * Cambios de texto: cada tramo seguido de palabras quitadas (en la anterior) o agregadas (en la nueva)
 * es un cambio. Un tramo no cruza de una página a otra.
 */
function textChanges(wa, wb) {
  const ops = diffWords(wa.map((w) => w.text), wb.map((w) => w.text));
  const changes = [];
  let run = null;
  const pageAt = (arr, i) => (arr[Math.min(Math.max(i, 0), arr.length - 1)] || { page: 1 }).page;
  for (const o of ops) {
    if (o.t === '=') { run = null; continue; }
    const w = o.t === '-' ? wa[o.i] : wb[o.j];
    if (!run || run.kind !== (o.t === '-' ? 'del' : 'ins') || run.page !== w.page) {
      run = {
        kind: o.t === '-' ? 'del' : 'ins',
        page: w.page,
        // Página equivalente en el otro documento (la palabra que queda justo en ese lugar)
        other: o.t === '-' ? pageAt(wb, o.j) : pageAt(wa, o.i),
        words: [],
      };
      changes.push(run);
    }
    run.words.push(w);
  }
  for (const c of changes) {
    c.text = c.words.map((w) => w.text).join(' ');
    c.rects = mergeRects(c.words.flatMap((w) => w.rects));
    c.pA = c.kind === 'del' ? c.page : c.other;
    c.pB = c.kind === 'del' ? c.other : c.page;
    delete c.words;
  }
  return changes;
}

// ---------- Comparación visual (escaneos) ----------

const CELL = 12;
async function visualChanges(a, b, onProgress) {
  const changes = [];
  const total = Math.max(a.numPages, b.numPages);
  for (let p = 1; p <= total; p++) {
    onProgress?.(p - 1, total);
    if (p > a.numPages || p > b.numPages) {
      const only = p > a.numPages ? 'B' : 'A';
      changes.push({ kind: 'diff', page: p, pA: Math.min(p, a.numPages), pB: Math.min(p, b.numPages), rects: [{ x0: 0, y0: 0, x1: 1, y1: 1 }], only, text: `La página ${p} solo está en la versión ${only === 'B' ? 'nueva' : 'anterior'}` });
      continue;
    }
    const ca = await renderPage(a, p, { width: 700 });
    const cb0 = await renderPage(b, p, { width: 700 });
    const cb = document.createElement('canvas');
    cb.width = ca.width;
    cb.height = ca.height;
    cb.getContext('2d').drawImage(cb0, 0, 0, ca.width, ca.height);
    const W = ca.width;
    const H = ca.height;
    const da = ca.getContext('2d').getImageData(0, 0, W, H).data;
    const db = cb.getContext('2d').getImageData(0, 0, W, H).data;
    const gw = Math.ceil(W / CELL);
    const gh = Math.ceil(H / CELL);
    const grid = new Uint8Array(gw * gh);
    const cnt = new Uint16Array(gw * gh);
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const i = (y * W + x) * 4;
        const la = da[i] * 0.3 + da[i + 1] * 0.59 + da[i + 2] * 0.11;
        const lb = db[i] * 0.3 + db[i + 1] * 0.59 + db[i + 2] * 0.11;
        if (Math.abs(la - lb) > 50) cnt[((y / CELL) | 0) * gw + ((x / CELL) | 0)]++;
      }
    }
    for (let i = 0; i < grid.length; i++) grid[i] = cnt[i] > 6 ? 1 : 0;
    ca.width = cb.width = cb0.width = 0;
    // Zonas: celdas marcadas que se tocan (con 2 celdas de holgura) forman una sola zona.
    const seen = new Uint8Array(grid.length);
    for (let s = 0; s < grid.length; s++) {
      if (!grid[s] || seen[s]) continue;
      let x0 = gw, y0 = gh, x1 = 0, y1 = 0;
      const stack = [s];
      seen[s] = 1;
      while (stack.length) {
        const c = stack.pop();
        const cx = c % gw;
        const cy = (c / gw) | 0;
        x0 = Math.min(x0, cx); x1 = Math.max(x1, cx); y0 = Math.min(y0, cy); y1 = Math.max(y1, cy);
        for (let dy = -2; dy <= 2; dy++) {
          for (let dx = -2; dx <= 2; dx++) {
            const nx = cx + dx;
            const ny = cy + dy;
            if (nx < 0 || ny < 0 || nx >= gw || ny >= gh) continue;
            const n = ny * gw + nx;
            if (grid[n] && !seen[n]) { seen[n] = 1; stack.push(n); }
          }
        }
      }
      const r = { x0: Math.max(0, (x0 * CELL - 4) / W), y0: Math.max(0, (y0 * CELL - 4) / H), x1: Math.min(1, ((x1 + 1) * CELL + 4) / W), y1: Math.min(1, ((y1 + 1) * CELL + 4) / H) };
      changes.push({ kind: 'diff', page: p, pA: p, pB: p, rects: [r], text: `Zona distinta en la página ${p}` });
    }
    await nextFrame();
  }
  return changes;
}

// ---------- Resumen ----------

const listPages = (pages) => {
  const l = [...new Set(pages)].sort((x, y) => x - y);
  if (l.length <= 1) return String(l[0] ?? '');
  return `${l.slice(0, -1).join(', ')} y ${l[l.length - 1]}`;
};

function summarize(changes, mode) {
  if (!changes.length) return '';
  const pages = changes.map((c) => c.page);
  const where = new Set(pages).size === 1 ? `en la página ${listPages(pages)}` : `en las páginas ${listPages(pages)}`;
  if (mode === 'visual') return `${plural(changes.length, 'zona distinta', 'zonas distintas')} ${where}.`;
  const ins = changes.filter((c) => c.kind === 'ins').length;
  const del = changes.length - ins;
  return `${plural(changes.length, 'cambio', 'cambios')}: ${plural(ins, 'agregado', 'agregados')}, ${plural(del, 'quitado', 'quitados')}, ${where}.`;
}

// ---------- Informe en PDF ----------

async function buildReport(nameA, nameB, changes, mode, summary) {
  const doc = await PDFLib.PDFDocument.create();
  const font = await doc.embedFont(PDFLib.StandardFonts.Helvetica);
  const bold = await doc.embedFont(PDFLib.StandardFonts.HelveticaBold);
  const clean = (s) => [...s].map((c) => (c.charCodeAt(0) < 256 && c.charCodeAt(0) >= 32 ? c : /\s/.test(c) ? ' ' : '?')).join('');
  const W = 595;
  const H = 842;
  const M = 50;
  let page = doc.addPage([W, H]);
  let y = H - M;
  const line = (text, { size = 11, f = font, color = PDFLib.rgb(0.1, 0.1, 0.1), indent = 0 } = {}) => {
    const maxW = W - 2 * M - indent;
    let cur = '';
    const out = [];
    for (const w of clean(text).split(' ')) {
      const t = cur ? `${cur} ${w}` : w;
      if (f.widthOfTextAtSize(t, size) > maxW && cur) { out.push(cur); cur = w; } else cur = t;
    }
    out.push(cur);
    for (const l of out) {
      if (y < M + size) { page = doc.addPage([W, H]); y = H - M; }
      page.drawText(l, { x: M + indent, y, size, font: f, color });
      y -= size * 1.45;
    }
  };
  line('Comparación de dos versiones', { size: 20, f: bold });
  y -= 6;
  line(`Versión anterior: ${nameA}`);
  line(`Versión nueva: ${nameB}`);
  y -= 6;
  line(summary || 'No hay diferencias.', { size: 13, f: bold });
  y -= 8;
  const red = PDFLib.rgb(0.8, 0.15, 0.15);
  const green = PDFLib.rgb(0.05, 0.55, 0.3);
  changes.forEach((c, i) => {
    if (mode === 'visual') return line(`${i + 1}. ${c.text}`, { indent: 8 });
    const q = c.text.length > 400 ? `${c.text.slice(0, 400)}...` : c.text;
    line(`${i + 1}. ${c.kind === 'del' ? 'Quitado' : 'Agregado'} (página ${c.page} de la versión ${c.kind === 'del' ? 'anterior' : 'nueva'}): "${q}"`, { indent: 8, color: c.kind === 'del' ? red : green });
  });
  doc.setProducer('PDF Fácil');
  doc.setCreator('PDF Fácil');
  return doc.save();
}

// ---------- Herramienta ----------

export default {
  id: 'comparar',
  title: 'Comparar dos versiones',
  desc: 'Ver qué cambió entre un PDF y su versión nueva',
  icon: 'comparar',
  color: '#4d7c0f',
  accepts: 'pdf',

  render(shell, ctx) {
    const side = { a: null, b: null }; // PDF abiertos: anterior (a) y nueva (b)
    let mode = 'text';
    let changes = [];
    let summary = '';
    let cur = -1;
    let panes = null;
    let pageNo = { a: 1, b: 1 };

    async function open(which, files) {
      const s = await runJob('Abriendo…', async () => {
        try {
          return await openPdf(files[0]);
        } catch (e) {
          showError(e);
          return null;
        }
      });
      if (!s) return false;
      side[which] = s;
      return true;
    }

    // ----- Paso 1: elegir las dos versiones -----
    function slot(which, label, hint) {
      const s = side[which];
      if (!s) {
        return h('div', { class: `cmp-slot ${which}` }, h('h2', { class: 'cmp-slot-title' }, label),
          dropZone({ accept: 'application/pdf,.pdf', multiple: false, title: hint, filter: isPdf, onFiles: async (f) => { if (await open(which, f)) drawSetup(); } }));
      }
      return h('div', { class: `cmp-slot ${which}` }, h('h2', { class: 'cmp-slot-title' }, label),
        h('div', { class: 'cmp-file' },
          h('div', { class: 'cmp-file-icon' }, icon('pdfafoto')),
          h('strong', { class: 'cmp-file-name' }, s.name),
          h('span', { class: 'muted' }, `${plural(s.numPages, 'página', 'páginas')} · ${formatSize(s.size)}`),
          h('button', { class: 'btn btn-soft', onClick: () => { side[which] = null; drawSetup(); } }, icon('girar'), 'Cambiar')));
    }

    function drawSetup() {
      mode = 'text';
      panes = null;
      shell.setStep(1);
      shell.main.replaceChildren(
        h('div', { class: 'cmp-setup' },
          slot('a', '1. Versión anterior', 'Elige el PDF viejo (el de antes)'),
          slot('b', '2. Versión nueva', 'Elige el PDF nuevo (el que cambió)')),
        tip('ojo', 'Te muestro lado a lado qué se quitó (en rojo) y qué se agregó (en verde). Nada se sube a internet.'));
      shell.setActions(
        h('p', { class: 'action-info' }, !side.a ? 'Falta la versión anterior' : !side.b ? 'Falta la versión nueva' : 'Todo listo'),
        h('button', { class: 'btn btn-primary btn-lg', disabled: !(side.a && side.b), onClick: () => start('text') }, icon('comparar'), 'Comparar'));
    }

    // ----- Cálculo -----
    async function start(want) {
      const res = await runJob('Comparando…', async (b) => {
        if (want === 'visual') {
          return { mode: 'visual', changes: await visualChanges(side.a, side.b, (d, t) => b.progress(d, t, `Página ${d + 1} de ${t}`)) };
        }
        const wa = await extractWords(side.a, (d, t) => b.progress(d / 2, t, `Leyendo la versión anterior: página ${d + 1} de ${t}`));
        const wb = await extractWords(side.b, (d, t) => b.progress(t / 2 + d / 2, t, `Leyendo la versión nueva: página ${d + 1} de ${t}`));
        if (wa.length < MIN_TEXT || wb.length < MIN_TEXT) return { scan: true };
        b.progress(1, 1, 'Buscando diferencias…');
        await nextFrame();
        return { mode: 'text', changes: textChanges(wa, wb) };
      });
      if (!res) return;
      if (res.scan) return askVisual();
      mode = res.mode;
      changes = res.changes;
      summary = summarize(changes, mode);
      cur = -1;
      drawResult();
    }

    function askVisual() {
      const m = modal(h('div', { class: 'result' },
        h('div', { class: 'result-icon' }, icon('aviso')),
        h('h2', {}, 'Parece un escaneo'),
        h('p', {}, 'Uno de los PDF no tiene texto que pueda leer (es una foto o un escaneo). Puedo compararlos mirando las hojas como imagen y marcar las zonas que se ven distintas.'),
        h('button', { class: 'btn btn-primary btn-lg', onClick: () => { m.close(); start('visual'); } }, icon('ojo'), 'Comparar mirando las hojas'),
        h('button', { class: 'btn btn-ghost', onClick: () => m.close() }, 'Cancelar')));
    }

    // ----- Paso 2: ver las diferencias -----
    function makePane(which, title, src) {
      const canvasHolder = h('div', { class: 'stage-canvas' });
      const layer = h('div', { class: 'stage-layer' });
      const stage = h('div', { class: 'stage cmp-stage' }, canvasHolder, layer);
      const missing = h('div', { class: 'cmp-missing', hidden: true });
      const pageLabel = h('span', { class: 'cmp-pane-page' });
      const head = h('div', { class: 'cmp-pane-head' }, h('strong', {}, title), h('span', { class: 'muted small cmp-pane-name' }, src.name), pageLabel);
      const body = h('div', { class: 'cmp-pane-body' }, stage, missing);
      const el = h('div', { class: `cmp-pane ${which}` }, head, body);
      return { which, src, el, body, stage, canvasHolder, layer, missing, pageLabel, token: 0 };
    }

    async function showPane(pane, n) {
      const my = ++pane.token;
      const { src } = pane;
      if (n > src.numPages || n < 1) {
        pane.stage.hidden = true;
        pane.missing.hidden = false;
        pane.missing.textContent = `Esta versión no tiene la página ${n}.`;
        pane.pageLabel.textContent = `${plural(src.numPages, 'página', 'páginas')} en total`;
        return;
      }
      pane.pageLabel.textContent = `Página ${n} de ${src.numPages}`;
      pane.stage.hidden = false;
      pane.missing.hidden = true;
      const vp = await viewport1(src, n);
      const availW = Math.max(160, pane.body.clientWidth - 2);
      const scale = Math.min(availW / vp.width, 2.2);
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const canvas = await renderPage(src, n, { scale: scale * dpr });
      if (my !== pane.token) return;
      canvas.style.width = `${vp.width * scale}px`;
      canvas.style.height = `${vp.height * scale}px`;
      pane.stage.style.width = canvas.style.width;
      pane.stage.style.height = canvas.style.height;
      pane.canvasHolder.replaceChildren(canvas);
      drawMarks(pane, n);
    }

    function drawMarks(pane, n) {
      const marks = [];
      changes.forEach((c, i) => {
        const mine = mode === 'visual' ? true : pane.which === 'a' ? c.kind === 'del' : c.kind === 'ins';
        const myPage = pane.which === 'a' ? c.pA : c.pB;
        if (!mine || myPage !== n) return;
        if (c.only && c.only !== pane.which.toUpperCase()) return;
        for (const r of c.rects) {
          marks.push(h('div', { class: `cmp-mark ${c.kind}${i === cur ? ' current' : ''}`, 'data-change': i, style: { left: `${r.x0 * 100}%`, top: `${r.y0 * 100}%`, width: `${(r.x1 - r.x0) * 100}%`, height: `${(r.y1 - r.y0) * 100}%` } }));
        }
      });
      pane.layer.replaceChildren(...marks);
    }

    function showPages(pa, pb) {
      pageNo = { a: pa, b: pb };
      showPane(panes.a, pa);
      showPane(panes.b, pb);
    }

    function goChange(i) {
      if (!changes.length) return;
      cur = (i + changes.length) % changes.length;
      const c = changes[cur];
      showPages(c.pA, c.pB);
      updateBar();
      // Llevar la vista hasta la marca destacada, cuando ya esté dibujada.
      const t0 = Date.now();
      const tick = () => {
        const mark = panes.a.layer.querySelector('.current') || panes.b.layer.querySelector('.current');
        if (mark) mark.scrollIntoView({ block: 'center', behavior: 'smooth' });
        else if (Date.now() - t0 < 3000) setTimeout(tick, 100);
      };
      tick();
    }

    function movePage(d) {
      const p = Math.max(1, Math.min(Math.max(side.a.numPages, side.b.numPages), Math.min(pageNo.a, pageNo.b) + d));
      cur = -1;
      showPages(p, p);
      updateBar();
    }

    function updateBar() {
      const many = changes.length > 0;
      shell.setActions(
        h('p', { class: 'action-info' }, many ? (cur >= 0 ? `Cambio ${cur + 1} de ${changes.length}` : `${plural(changes.length, 'cambio', 'cambios')} por ver`) : 'Sin diferencias'),
        many && h('button', { class: 'btn btn-soft btn-lg cmp-prev', onClick: () => goChange(cur < 0 ? changes.length - 1 : cur - 1) }, icon('atras'), 'Cambio anterior'),
        many && h('button', { class: 'btn btn-primary btn-lg cmp-next', onClick: () => goChange(cur + 1) }, 'Cambio siguiente', icon('flecha')),
        h('button', { class: 'btn btn-soft cmp-report', onClick: report }, icon('descargar'), 'Descargar informe'));
    }

    function drawResult() {
      shell.setStep(2);
      panes = { a: makePane('a', 'Versión anterior', side.a), b: makePane('b', 'Versión nueva', side.b) };
      const legend = mode === 'visual'
        ? h('p', { class: 'cmp-legend' }, h('span', { class: 'cmp-chip diff' }, 'Zonas distintas'))
        : h('p', { class: 'cmp-legend' }, h('span', { class: 'cmp-chip del' }, 'Quitado (en la anterior)'), h('span', { class: 'cmp-chip ins' }, 'Agregado (en la nueva)'));
      const head = h('div', { class: `cmp-summary${changes.length ? '' : ' same'}` },
        icon(changes.length ? 'comparar' : 'check'),
        h('div', { class: 'cmp-summary-body' },
          h('h2', { class: 'cmp-summary-text' }, changes.length ? summary : mode === 'visual' ? 'Las hojas se ven iguales.' : 'No hay diferencias en el texto.'),
          !changes.length && mode === 'text' && h('p', { class: 'muted' }, 'Las dos versiones dicen lo mismo. Si cambió una imagen o el diseño, prueba "Comparar mirando las hojas".'),
          legend),
        h('div', { class: 'cmp-summary-btns' },
          mode === 'text' && h('button', { class: 'btn btn-soft btn-sm', onClick: () => start('visual') }, icon('ojo'), 'Comparar mirando las hojas'),
          h('button', { class: 'btn btn-ghost btn-sm', onClick: drawSetup }, 'Elegir otras versiones')));
      const pager = h('div', { class: 'cmp-pager' },
        h('button', { class: 'btn btn-soft btn-sm', onClick: () => movePage(-1) }, icon('atras'), 'Página anterior'),
        h('button', { class: 'btn btn-soft btn-sm', onClick: () => movePage(1) }, 'Página siguiente', icon('flecha')));
      shell.main.replaceChildren(head, pager, h('div', { class: 'cmp-panes' }, panes.a.el, panes.b.el));
      updateBar();
      const first = changes[0];
      requestAnimationFrame(() => requestAnimationFrame(() => showPages(first ? first.pA : 1, first ? first.pB : 1)));
    }

    // Al cambiar el tamaño de la ventana se vuelven a dibujar las hojas.
    let rt;
    window.addEventListener('resize', () => {
      clearTimeout(rt);
      rt = setTimeout(() => panes && panes.a.el.isConnected && showPages(pageNo.a, pageNo.b), 250);
    });

    async function report() {
      const bytes = await runJob('Armando el informe…', () => buildReport(side.a.name, side.b.name, changes, mode, summary));
      if (!bytes) return;
      finish({ blob: pdfBlob(bytes), name: `Comparación ${baseName(side.a.name)} y ${baseName(side.b.name)}.pdf`, onMore: () => shell.setStep(2), onMenu: ctx.goMenu });
    }

    drawSetup();
    (async () => {
      const f = ctx.initialFiles || [];
      if (f[0] && (await open('a', [f[0]]))) drawSetup();
      if (f[1] && (await open('b', [f[1]]))) {
        drawSetup();
        start('text');
      }
    })();
  },
};
