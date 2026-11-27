// Igualar el tamaño de las hojas: todas en A4, Carta o como la primera.
import { h, icon, baseName, plural } from '../util.js';
import { openPdf, pdfBlob, libDoc, renderPage, pageSize } from '../pdf.js';
import { dropZone, runJob, finish, showError, choice, tip } from '../ui.js';

const SHEETS = { a4: { w: 595.28, h: 841.89, name: 'A4' }, carta: { w: 612, h: 792, name: 'Carta' } };
const KNOWN = [...Object.values(SHEETS), { w: 419.53, h: 595.28, name: 'A5' }, { w: 841.89, h: 1190.55, name: 'A3' }, { w: 612, h: 936, name: 'Oficio' }];
const TOL = 3; // puntos de diferencia que no cuentan (≈1 mm)
const norm = (a) => ((Math.round(a) % 360) + 360) % 360;
const mm = (pt) => Math.round((pt * 25.4) / 72);

/** Nombre corriente de un tamaño (en puntos), orientación aparte. */
function sizeName(w, hh) {
  const [a, b] = w < hh ? [w, hh] : [hh, w];
  for (const s of KNOWN) {
    if (Math.abs(a - s.w) < TOL && Math.abs(b - s.h) < TOL) return s.name;
  }
  return `${mm(a)} × ${mm(b)} mm`;
}

/** Tamaño de destino para una página (apaisada o vertical según ella). */
function targetFor(opt, first, dw, dh) {
  const base = opt.size === 'primera' ? { w: Math.min(first.width, first.height), h: Math.max(first.width, first.height) } : SHEETS[opt.size];
  return dw > dh ? { W: base.h, H: base.w } : { W: base.w, H: base.h };
}

const matches = (opt, first, d) => {
  const t = targetFor(opt, first, d.width, d.height);
  return Math.abs(d.width - t.W) < TOL && Math.abs(d.height - t.H) < TOL;
};

/** Arma el PDF con todas las hojas del mismo tamaño. limit = máximo de páginas (para la vista previa). */
async function build(src, sizes, opt, limit = Infinity, onProgress) {
  const lib = await libDoc(src);
  const out = await PDFLib.PDFDocument.create();
  const n = Math.min(src.numPages, limit);
  for (let i = 0; i < n; i++) {
    onProgress?.(i, n);
    const d = sizes[i];
    if (matches(opt, sizes[0], d)) {
      const [cp] = await out.copyPages(lib, [i]);
      out.addPage(cp);
      continue;
    }
    const p = lib.getPage(i);
    const cb = p.getCropBox();
    const e = await out.embedPage(p, { left: cb.x, bottom: cb.y, right: cb.x + cb.width, top: cb.y + cb.height });
    const rot = norm(p.getRotation().angle);
    const odd = rot === 90 || rot === 270;
    const dw = odd ? e.height : e.width;
    const dh = odd ? e.width : e.height;
    const { W, H } = targetFor(opt, sizes[0], dw, dh);
    const s = Math.min(W / dw, H / dh);
    const w = e.width * s;
    const hh = e.height * s;
    const th = (-rot * Math.PI) / 180;
    const cx = W / 2;
    const cy = H / 2;
    const x = cx - ((w / 2) * Math.cos(th) - (hh / 2) * Math.sin(th));
    const y = cy - ((w / 2) * Math.sin(th) + (hh / 2) * Math.cos(th));
    const sheet = out.addPage([W, H]);
    sheet.drawPage(e, { x, y, width: w, height: hh, rotate: PDFLib.degrees(-rot) });
  }
  out.setProducer('PDF Fácil');
  out.setCreator('PDF Fácil');
  return out.save();
}

export default {
  id: 'igualar',
  title: 'Igualar tamaño de hojas',
  desc: 'Dejar todas las hojas en A4 o Carta',
  icon: 'igualar',
  color: '#6d28d9',
  accepts: 'pdf',

  render(shell, ctx) {
    let src = null;
    let sizes = [];
    let prev = null;
    let timer = 0;
    let token = 0;
    const opt = { size: 'a4' };
    const isPdf = (f) => /\.pdf$/i.test(f.name) || f.type === 'application/pdf';

    async function open(files) {
      const s = await runJob('Abriendo…', async () => {
        try {
          const s = await openPdf(files[0]);
          const sz = [];
          for (let p = 1; p <= s.numPages; p++) sz.push(await pageSize(s, p));
          return { s, sz };
        } catch (e) {
          showError(e);
          return null;
        }
      });
      if (!s) return;
      src = s.s;
      sizes = s.sz;
      opt.size = 'a4';
      draw();
    }

    async function save() {
      const bytes = await runJob('Igualando las hojas…', async (b) => {
        const r = await build(src, sizes, opt, Infinity, (d, t) => b.progress(d, t));
        b.progress(1, 1, 'Guardando…');
        return r;
      });
      if (!bytes) return;
      shell.setStep(3);
      finish({ blob: pdfBlob(bytes), name: `${baseName(src.name)} (${opt.size === 'primera' ? 'mismo tamaño' : SHEETS[opt.size].name}).pdf`, onMore: () => shell.setStep(2), onMenu: ctx.goMenu });
    }

    const zone = dropZone({ accept: 'application/pdf,.pdf', multiple: false, title: 'Elige el PDF con hojas de distinto tamaño', filter: isPdf, onFiles: open });

    function draw() {
      if (!src) {
        shell.setStep(1);
        shell.main.replaceChildren(zone);
        shell.setActions();
        return;
      }
      shell.setStep(2);
      const n = src.numPages;
      // Tamaños que trae el PDF, del más común al menos común
      const counts = new Map();
      for (const d of sizes) {
        const k = sizeName(d.width, d.height);
        counts.set(k, (counts.get(k) || 0) + 1);
      }
      const found = [...counts.entries()].sort((a, b) => b[1] - a[1]);
      const foundBox = h('div', { class: 'chips ig-found' }, found.map(([k, c]) => h('span', { class: 'chip static' }, `${k}: ${plural(c, 'página', 'páginas')}`)));
      const summary = h('p', { class: 'nup-summary' });
      const grid = h('div', { class: 'nup-previews' });

      function update() {
        const diff = sizes.filter((d) => !matches(opt, sizes[0], d)).length;
        const lbl = opt.size === 'primera' ? 'la primera página' : SHEETS[opt.size].name;
        summary.replaceChildren(
          icon(diff ? 'aviso' : 'check'),
          h('span', {}, diff ? [h('strong', {}, `${diff} de ${plural(n, 'página', 'páginas')}`), ` ${diff === 1 ? 'tiene' : 'tienen'} otro tamaño que ${lbl}. Se van a ajustar.`] : ['Todas las páginas ya tienen el tamaño de ', h('strong', {}, lbl), '. No hace falta cambiar nada.']),
        );
        summary.classList.toggle('same', diff === 0);
        clearTimeout(timer);
        timer = setTimeout(refresh, 200);
      }

      async function refresh() {
        const my = ++token;
        try {
          const bytes = await build(src, sizes, opt, 3);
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
            nodes.push(h('figure', { class: 'nup-fig' }, canvas, h('figcaption', {}, `Página ${i}`)));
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

      const sizeChoice = choice(
        [
          { value: 'a4', label: 'A4', desc: '21 × 29,7 cm, lo más usado en Chile' },
          { value: 'carta', label: 'Carta', desc: '21,6 × 27,9 cm' },
          { value: 'primera', label: 'Como la primera página', desc: 'Todas igual que la hoja 1' },
        ],
        opt.size,
        (v) => { opt.size = v; update(); },
        { className: 'compact' },
      );
      const panel = h(
        'div',
        { class: 'side-panel' },
        h('div', { class: 'option-group' }, h('h3', {}, 'Tamaños que tiene tu PDF'), foundBox),
        h('div', { class: 'option-group' }, h('h3', {}, '¿En qué tamaño quedan todas?'), sizeChoice),
        summary,
        tip('mano', 'Cada hoja queda vertical u horizontal según como esté. El contenido se achica o agranda sin deformarse y queda centrado.'),
        h('button', { class: 'btn btn-ghost', onClick: () => { src = null; draw(); } }, 'Usar otro PDF'),
      );
      shell.main.replaceChildren(h('section', { class: 'split' }, panel, h('div', { class: 'nup-right' }, h('h3', {}, 'Así quedan las primeras hojas'), grid)));
      shell.setActions(h('p', { class: 'action-info' }, `${plural(n, 'página', 'páginas')} en total`), h('button', { class: 'btn btn-primary btn-lg', onClick: save }, icon('descargar'), 'Igualar y descargar'));
      update();
    }

    draw();
    if (ctx.initialFiles?.length) open(ctx.initialFiles);
  },
};
