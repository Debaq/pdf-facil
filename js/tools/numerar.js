// Numerar las páginas de un PDF, con vista previa en vivo.
import { h, icon, baseName } from '../util.js';
import { openPdf, pdfBlob, libDoc, viewport1 } from '../pdf.js';
import { dropZone, runJob, finish, showError, choice } from '../ui.js';
import { createViewer, toPdf } from '../viewer.js';

const POSITIONS = ['arriba-izq', 'arriba-centro', 'arriba-der', 'abajo-izq', 'abajo-centro', 'abajo-der'];
const SIZES = { chico: 9, normal: 11, grande: 14 };
const BASELINE = 0.946;
const CAP = 0.72;

const FORMATS = {
  n: (n) => `${n}`,
  pagina: (n) => `Página ${n}`,
  nde: (n, t) => `${n} de ${t}`,
  paginade: (n, t) => `Página ${n} de ${t}`,
};
/** Texto del número para la página p (opt = { format, start, skipFirst }), o null si no lleva. */
export function numLabel(opt, numPages, p) {
  if (opt.skipFirst && p === 1) return null;
  const idx = p - (opt.skipFirst ? 2 : 1);
  const total = opt.start + numPages - (opt.skipFirst ? 1 : 0) - 1;
  return FORMATS[opt.format](opt.start + idx, total);
}
const margin = (vp) => Math.max(14, Math.min(34, 0.05 * Math.min(vp.width, vp.height)));

/** Pone el número en cada página de `src`. opt = { pos, format, size, start, skipFirst }. Devuelve los bytes del PDF nuevo. */
export async function numerarPdf(src, opt, onProgress) {
  const out = await libDoc(src, { fresh: true });
  const font = await out.embedFont(PDFLib.StandardFonts.Helvetica);
  const size = SIZES[opt.size];
  const [v, hz] = opt.pos.split('-');
  for (let p = 1; p <= src.numPages; p++) {
    onProgress?.(p - 1, src.numPages);
    const text = numLabel(opt, src.numPages, p);
    if (!text) continue;
    const vp = await viewport1(src, p);
    const m = margin(vp);
    const tw = font.widthOfTextAtSize(text, size);
    const X = hz === 'izq' ? m : hz === 'der' ? vp.width - m - tw : (vp.width - tw) / 2;
    const Y = v === 'arriba' ? m + size * CAP : vp.height - m;
    const a = toPdf(vp, X, Y);
    out.getPage(p - 1).drawText(text, { x: a.x, y: a.y, size, font, color: PDFLib.rgb(0.2, 0.2, 0.2), rotate: PDFLib.degrees(vp.rotation) });
  }
  onProgress?.(1, 1, 'Guardando…');
  return out.save();
}

export default {
  id: 'numerar',
  title: 'Numerar páginas',
  desc: 'Poner el número en cada página',
  icon: 'numerar',
  color: '#a16207',
  accepts: 'pdf',

  render(shell, ctx) {
    let src = null;
    let viewer = null;
    const opt = { pos: 'abajo-centro', format: 'n', size: 'normal', start: 1, skipFirst: false };
    const isPdf = (f) => /\.pdf$/i.test(f.name) || f.type === 'application/pdf';

    const label = (p) => numLabel(opt, src.numPages, p);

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

    function preview() {
      if (!viewer?.vp) return;
      const text = label(viewer.page);
      if (!text) {
        viewer.layer.replaceChildren(h('div', { class: 'preview-note' }, 'Esta página va sin número'));
        return;
      }
      const vp = viewer.vp;
      const size = SIZES[opt.size];
      const m = margin(vp);
      const [v, hz] = opt.pos.split('-');
      const baseY = v === 'arriba' ? m + size * CAP : vp.height - m;
      const span = h('span', { class: 'num-preview', style: { fontSize: `${size * viewer.scale}px`, top: `${(baseY - size * BASELINE) * viewer.scale}px` } }, text);
      if (hz === 'izq') span.style.left = `${m * viewer.scale}px`;
      else if (hz === 'der') span.style.right = `${m * viewer.scale}px`;
      else {
        span.style.left = '50%';
        span.style.transform = 'translateX(-50%)';
      }
      viewer.layer.replaceChildren(span);
    }

    async function save() {
      const bytes = await runJob('Numerando…', (b) => numerarPdf(src, opt, (d, t, msg) => b.progress(d, t, msg)));
      if (!bytes) return;
      shell.setStep(3);
      finish({ blob: pdfBlob(bytes), name: `${baseName(src.name)} (numerado).pdf`, onMore: () => shell.setStep(2), onMenu: ctx.goMenu });
    }

    function posPicker() {
      const wrap = h('div', { class: 'pos-picker', role: 'radiogroup', 'aria-label': 'Posición' });
      const render = () =>
        wrap.replaceChildren(
          h('div', { class: 'pos-sheet' }, h('span', { class: 'pos-lines' })),
          ...POSITIONS.map((p) =>
            h('button', {
              class: `pos-dot pos-${p}${opt.pos === p ? ' selected' : ''}`,
              role: 'radio',
              'aria-checked': String(opt.pos === p),
              title: p.replace('-', ' ').replace('izq', 'izquierda').replace('der', 'derecha'),
              onClick: () => {
                opt.pos = p;
                render();
                preview();
              },
            }, opt.pos === p ? '1' : ''),
          ),
        );
      render();
      return wrap;
    }

    function stepper() {
      const val = h('span', { class: 'stepper-val' }, String(opt.start));
      const set = (n) => {
        opt.start = Math.max(0, Math.min(9999, n));
        val.textContent = String(opt.start);
        preview();
      };
      return h('div', { class: 'stepper' }, h('button', { class: 'icon-btn', 'aria-label': 'Menos', onClick: () => set(opt.start - 1) }, '−'), val, h('button', { class: 'icon-btn', 'aria-label': 'Más', onClick: () => set(opt.start + 1) }, '+'));
    }

    const zone = dropZone({ accept: 'application/pdf,.pdf', multiple: false, title: 'Elige el PDF que quieres numerar', filter: isPdf, onFiles: open });

    function draw() {
      if (!src) {
        shell.setStep(1);
        shell.main.replaceChildren(zone);
        shell.setActions();
        return;
      }
      shell.setStep(2);
      viewer = createViewer(src, { onPage: preview, compact: true, pan: true });
      const skip = h('input', { type: 'checkbox' });
      skip.addEventListener('change', () => {
        opt.skipFirst = skip.checked;
        preview();
      });
      const panel = h(
        'div',
        { class: 'side-panel' },
        h('div', { class: 'option-group' }, h('h3', {}, '¿Dónde va el número?'), h('p', { class: 'muted small' }, 'Toca un punto de la hoja.'), posPicker()),
        h('div', { class: 'option-group' }, h('h3', {}, '¿Cómo se ve?'), choice(
          [
            { value: 'n', label: '1' },
            { value: 'pagina', label: 'Página 1' },
            { value: 'nde', label: '1 de 10' },
            { value: 'paginade', label: 'Página 1 de 10' },
          ],
          opt.format,
          (v) => { opt.format = v; preview(); },
          { className: 'compact' },
        )),
        h('div', { class: 'option-group' }, h('h3', {}, 'Tamaño'), choice(
          [
            { value: 'chico', label: 'Chico' },
            { value: 'normal', label: 'Normal' },
            { value: 'grande', label: 'Grande' },
          ],
          opt.size,
          (v) => { opt.size = v; preview(); },
          { className: 'compact' },
        )),
        h('div', { class: 'option-group row-between' }, h('h3', {}, 'Empezar en el número'), stepper()),
        h('label', { class: 'check-row' }, skip, h('span', {}, 'No numerar la primera página (portada)')),
        h('button', { class: 'btn btn-ghost', onClick: () => { src = null; draw(); } }, 'Usar otro PDF'),
      );
      shell.main.replaceChildren(h('section', { class: 'split' }, panel, viewer.el));
      shell.setActions(h('p', { class: 'action-info' }, 'Así se verá. Revisa otras páginas en la columna de miniaturas.'), h('button', { class: 'btn btn-primary btn-lg', onClick: save }, icon('descargar'), 'Numerar y descargar'));
    }

    draw();
    if (ctx.initialFiles?.length) open(ctx.initialFiles);
  },
};
