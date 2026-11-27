// Varias páginas por hoja (y folleto): imprimir ahorrando papel, con vista previa en vivo.
import { h, icon, baseName, plural } from '../util.js';
import { openPdf, pdfBlob, libDoc, renderPage } from '../pdf.js';
import { dropZone, runJob, finish, showError, choice, tip } from '../ui.js';

const SHEETS = { a4: { w: 595.28, h: 841.89 }, carta: { w: 612, h: 792 } };
// Grillas: columnas x filas. Si hay más columnas que filas, la hoja va apaisada.
const MODES = {
  2: { cols: 2, rows: 1, label: '2 páginas', desc: 'Hoja apaisada' },
  4: { cols: 2, rows: 2, label: '4 páginas', desc: 'Hoja vertical' },
  6: { cols: 3, rows: 2, label: '6 páginas', desc: 'Hoja apaisada' },
  9: { cols: 3, rows: 3, label: '9 páginas', desc: 'Hoja vertical' },
  folleto: { cols: 2, rows: 1, label: 'Folleto', desc: 'Para doblar al medio' },
};
const MARGIN = 20;
const GAP = 10;

const norm = (a) => ((Math.round(a) % 360) + 360) % 360;

/** Orden del cuadernillo: caras de salida [izquierda, derecha] (índices desde 0, null = en blanco). */
function bookletFaces(n) {
  const total = Math.ceil(n / 4) * 4;
  const pg = (i) => (i < n ? i : null);
  const faces = [];
  for (let i = 0; i < total / 4; i++) {
    faces.push([pg(total - 1 - 2 * i), pg(2 * i)]);
    faces.push([pg(2 * i + 1), pg(total - 2 - 2 * i)]);
  }
  return faces;
}

/** Hojas de papel que se gastan. */
function paperCount(n, mode) {
  if (mode === 'folleto') return Math.ceil(n / 4);
  return Math.ceil(n / (MODES[mode].cols * MODES[mode].rows));
}

/** Grupos de páginas (índices) para cada cara de salida. */
function groups(n, mode) {
  if (mode === 'folleto') return bookletFaces(n);
  const k = MODES[mode].cols * MODES[mode].rows;
  const out = [];
  for (let s = 0; s < n; s += k) out.push(Array.from({ length: k }, (_, i) => (s + i < n ? s + i : null)));
  return out;
}

/** Arma el PDF de salida. limit = máximo de caras (para la vista previa). */
async function build(src, opt, limit = Infinity, onProgress) {
  const lib = await libDoc(src);
  const out = await PDFLib.PDFDocument.create();
  const { cols, rows } = MODES[opt.mode];
  const base = SHEETS[opt.sheet];
  const landscape = cols > rows;
  const W = landscape ? base.h : base.w;
  const H = landscape ? base.w : base.h;
  const cw = (W - 2 * MARGIN - (cols - 1) * GAP) / cols;
  const ch = (H - 2 * MARGIN - (rows - 1) * GAP) / rows;
  const embedded = new Map();
  const embed = async (i) => {
    if (embedded.has(i)) return embedded.get(i);
    const p = lib.getPage(i);
    const cb = p.getCropBox();
    const e = await out.embedPage(p, { left: cb.x, bottom: cb.y, right: cb.x + cb.width, top: cb.y + cb.height });
    const r = { e, rot: norm(p.getRotation().angle) };
    embedded.set(i, r);
    return r;
  };
  const all = groups(src.numPages, opt.mode).slice(0, limit);
  for (let f = 0; f < all.length; f++) {
    onProgress?.(f, all.length);
    const sheet = out.addPage([W, H]);
    for (let c = 0; c < all[f].length; c++) {
      const idx = all[f][c];
      if (idx === null) continue;
      const { e, rot } = await embed(idx);
      const odd = rot === 90 || rot === 270;
      const dw = odd ? e.height : e.width;
      const dh = odd ? e.width : e.height;
      const s = Math.min(cw / dw, ch / dh);
      const col = c % cols;
      const row = Math.floor(c / cols);
      const cx = MARGIN + col * (cw + GAP) + cw / 2;
      const cy = H - MARGIN - row * (ch + GAP) - ch / 2;
      const w = e.width * s;
      const hh = e.height * s;
      const th = (-rot * Math.PI) / 180;
      const x = cx - ((w / 2) * Math.cos(th) - (hh / 2) * Math.sin(th));
      const y = cy - ((w / 2) * Math.sin(th) + (hh / 2) * Math.cos(th));
      sheet.drawPage(e, { x, y, width: w, height: hh, rotate: PDFLib.degrees(-rot) });
      if (opt.border) {
        sheet.drawRectangle({ x: cx - (dw * s) / 2, y: cy - (dh * s) / 2, width: dw * s, height: dh * s, borderColor: PDFLib.rgb(0.45, 0.45, 0.45), borderWidth: 0.5 });
      }
    }
  }
  out.setProducer('PDF Fácil');
  out.setCreator('PDF Fácil');
  return out.save();
}

/** Dibujito de cómo quedan las páginas en la hoja. */
function scheme(mode) {
  const { cols, rows } = MODES[mode];
  const land = cols > rows;
  const W = land ? 64 : 46;
  const H = land ? 46 : 64;
  const cw = (W - 8 - (cols - 1) * 3) / cols;
  const ch = (H - 8 - (rows - 1) * 3) / rows;
  let cells = '';
  let n = 1;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const x = 4 + c * (cw + 3);
      const y = 4 + r * (ch + 3);
      const label = mode === 'folleto' ? (c === 0 ? '4' : '1') : n++;
      cells += `<rect x="${x}" y="${y}" width="${cw}" height="${ch}" rx="1.5" fill="currentColor" fill-opacity=".14" stroke="currentColor" stroke-width="1"/><text x="${x + cw / 2}" y="${y + ch / 2 + 3.5}" text-anchor="middle" font-size="${cols * rows > 4 ? 8 : 11}" font-weight="700" fill="currentColor">${label}</text>`;
    }
  }
  const fold = mode === 'folleto' ? `<path d="M${W / 2} 1v${H - 2}" stroke="currentColor" stroke-dasharray="2 2" stroke-width="1"/>` : '';
  const span = h('span', { class: 'nup-scheme', 'aria-hidden': 'true' });
  span.innerHTML = `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}"><rect x=".5" y=".5" width="${W - 1}" height="${H - 1}" rx="3" fill="#fff" stroke="currentColor" stroke-width="1.5"/>${cells}${fold}</svg>`;
  return span;
}

export default {
  id: 'nup',
  title: 'Varias páginas por hoja',
  desc: 'Imprimir ahorrando papel',
  icon: 'nup',
  color: '#4d7c0f',
  accepts: 'pdf',

  render(shell, ctx) {
    let src = null;
    let prev = null;
    let timer = 0;
    let token = 0;
    const opt = { mode: '4', sheet: 'a4', border: true };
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
      const bytes = await runJob('Armando las hojas…', async (b) => {
        const r = await build(src, opt, Infinity, (d, t) => b.progress(d, t));
        b.progress(1, 1, 'Guardando…');
        return r;
      });
      if (!bytes) return;
      shell.setStep(3);
      const suf = opt.mode === 'folleto' ? 'folleto' : `${opt.mode} por hoja`;
      finish({ blob: pdfBlob(bytes), name: `${baseName(src.name)} (${suf}).pdf`, onMore: () => shell.setStep(2), onMenu: ctx.goMenu });
    }

    function draw() {
      if (!src) {
        shell.setStep(1);
        shell.main.replaceChildren(zone);
        shell.setActions();
        return;
      }
      shell.setStep(2);
      const summary = h('p', { class: 'nup-summary' });
      const help = h('div', { class: 'nup-help' });
      const grid = h('div', { class: 'nup-previews' });
      const modeBox = h('div', { class: 'nup-modes', role: 'radiogroup', 'aria-label': 'Páginas por hoja' });

      const renderModes = () =>
        modeBox.replaceChildren(
          ...Object.keys(MODES).map((m) =>
            h(
              'button',
              {
                class: `nup-mode${opt.mode === m ? ' selected' : ''}`,
                role: 'radio',
                'aria-checked': String(opt.mode === m),
                onClick: () => {
                  opt.mode = m;
                  renderModes();
                  update();
                },
              },
              scheme(m),
              h('strong', {}, MODES[m].label),
              h('small', {}, MODES[m].desc),
            ),
          ),
        );

      function update() {
        const n = src.numPages;
        const papel = paperCount(n, opt.mode);
        summary.replaceChildren(
          icon('check'),
          h('span', {}, 'Usarás ', h('strong', {}, plural(papel, 'hoja', 'hojas')), ` en vez de ${plural(n, 'hoja', 'hojas')}.`),
        );
        summary.classList.toggle('same', papel >= n);
        if (opt.mode === 'folleto') {
          const blanks = Math.ceil(n / 4) * 4 - n;
          help.replaceChildren(
            tip('aviso', 'Imprímelo ', h('strong', {}, 'por las dos caras'), ', voltear por el ', h('strong', {}, 'borde corto'), '. Después junta las hojas, dóblalas al medio y quedan como un librito.'),
            blanks ? h('p', { class: 'muted small' }, `Se agregan ${plural(blanks, 'página en blanco', 'páginas en blanco')} al final para completar el cuadernillo.`) : null,
          );
        } else {
          help.replaceChildren(papel > 1 ? h('p', { class: 'muted small' }, 'Si además imprimes por las dos caras, gastas la mitad de hojas.') : null);
        }
        schedule();
      }

      function schedule() {
        clearTimeout(timer);
        timer = setTimeout(refresh, 200);
      }

      async function refresh() {
        const my = ++token;
        try {
          const limit = opt.mode === 'folleto' ? 4 : 3;
          const bytes = await build(src, opt, limit);
          const ps = await openPdf(new File([bytes], 'vista.pdf', { type: 'application/pdf' }));
          if (my !== token) {
            ps.doc.destroy?.();
            return;
          }
          const nodes = [];
          const dpr = Math.min(window.devicePixelRatio || 1, 2);
          for (let i = 1; i <= ps.numPages; i++) {
            const canvas = await renderPage(ps, i, { width: 520 * dpr });
            canvas.className = 'nup-canvas';
            const cap = opt.mode === 'folleto' ? `Hoja ${Math.ceil(i / 2)}, ${i % 2 ? 'cara de adelante' : 'cara de atrás'}` : `Hoja ${i}`;
            nodes.push(h('figure', { class: 'nup-fig' }, canvas, h('figcaption', {}, cap)));
          }
          if (my !== token) {
            ps.doc.destroy?.();
            return;
          }
          prev?.doc.destroy?.();
          prev = ps;
          grid.replaceChildren(...nodes);
        } catch (e) {
          console.error(e);
        }
      }

      const sheetChoice = choice(
        [
          { value: 'a4', label: 'A4' },
          { value: 'carta', label: 'Carta' },
        ],
        opt.sheet,
        (v) => {
          opt.sheet = v;
          update();
        },
        { className: 'compact' },
      );
      const border = h('input', { type: 'checkbox' });
      border.checked = opt.border;
      border.addEventListener('change', () => {
        opt.border = border.checked;
        update();
      });
      renderModes();
      const panel = h(
        'div',
        { class: 'side-panel' },
        h('div', { class: 'option-group' }, h('h3', {}, '¿Cuántas páginas por hoja?'), modeBox),
        summary,
        help,
        h('div', { class: 'option-group' }, h('h3', {}, 'Tamaño de la hoja'), sheetChoice),
        h('label', { class: 'check-row' }, border, h('span', {}, 'Con borde fino alrededor de cada página')),
        h('button', { class: 'btn btn-ghost', onClick: () => { src = null; draw(); } }, 'Usar otro PDF'),
      );
      const right = h('div', { class: 'nup-right' }, h('h3', {}, 'Así quedarán las primeras hojas'), grid);
      shell.main.replaceChildren(h('section', { class: 'split' }, panel, right));
      shell.setActions(h('p', { class: 'action-info' }, 'Cambia las opciones y mira cómo queda.'), h('button', { class: 'btn btn-primary btn-lg', onClick: save }, icon('descargar'), 'Armar y descargar'));
      update();
    }

    const zone = dropZone({ accept: 'application/pdf,.pdf', multiple: false, title: 'Elige el PDF que quieres imprimir', filter: isPdf, onFiles: open });
    draw();
    if (ctx.initialFiles?.length) open(ctx.initialFiles);
  },
};
