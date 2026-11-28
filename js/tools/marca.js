// Marca de agua: un texto como "CONFIDENCIAL" o "COPIA" sobre todas las páginas.
import { h, icon, baseName, toast } from '../util.js';
import { openPdf, pdfBlob, libDoc, viewport1 } from '../pdf.js';
import { dropZone, runJob, finish, showError, choice } from '../ui.js';
import { createViewer, toPdf } from '../viewer.js';

const COLORS = { gris: [0.45, 0.45, 0.45], rojo: [0.8, 0.12, 0.12], azul: [0.12, 0.3, 0.75] };
const OPACITY = { suave: 0.15, media: 0.28, fuerte: 0.45 };
const QUICK = ['CONFIDENCIAL', 'COPIA', 'BORRADOR', 'NO VÁLIDO', 'PAGADO', 'MUESTRA'];
const CAP = 0.72;
const ANGLE = 45;

/** Ancho de un texto de tamaño 1 en Helvetica Bold (aproximación para la vista previa). */
let measureCtx;
function previewWidth(text) {
  measureCtx ??= document.createElement('canvas').getContext('2d');
  measureCtx.font = 'bold 100px Helvetica, Arial, "Liberation Sans", sans-serif';
  return measureCtx.measureText(text).width / 100;
}

/**
 * Dónde va cada copia del texto (centro y tamaño, en puntos tal como se ve la hoja).
 * `w1` = ancho del texto a tamaño 1.
 */
function placements(vp, w1, mode) {
  const W = vp.width;
  const H = vp.height;
  if (mode === 'diagonal') {
    const size = Math.min((0.78 * Math.hypot(W, H)) / w1, 0.3 * Math.min(W, H));
    return [{ cx: W / 2, cy: H / 2, size }];
  }
  const size = Math.min(W, H) * 0.055;
  const tw = w1 * size;
  const stepX = tw + size * 3;
  const stepY = size * 5.5;
  const out = [];
  let row = 0;
  for (let cy = -H * 0.2; cy < H * 1.2; cy += stepY, row++) {
    for (let cx = -W * 0.3 + (row % 2) * (stepX / 2); cx < W * 1.3; cx += stepX) out.push({ cx, cy, size });
  }
  return out;
}

/** Pone la marca de agua de texto en todas las páginas de `src`. opt = { text, mode, color, strength }. Devuelve los bytes. */
export async function marcaPdf(src, opt, onProgress) {
  const out = await libDoc(src, { fresh: true });
  const font = await out.embedFont(PDFLib.StandardFonts.HelveticaBold);
  let text = '';
  for (const ch of opt.text.trim()) {
    try {
      font.encodeText(ch);
      text += ch;
    } catch {
      text += '?';
    }
  }
  const w1 = font.widthOfTextAtSize(text, 1);
  const [r, g, bl] = COLORS[opt.color];
  const rad = (ANGLE * Math.PI) / 180;
  const d = { x: Math.cos(rad), y: -Math.sin(rad) }; // dirección del texto en pantalla (y hacia abajo)
  const up = { x: -Math.sin(rad), y: -Math.cos(rad) }; // "hacia arriba" de las letras
  for (let p = 1; p <= src.numPages; p++) {
    onProgress?.(p - 1, src.numPages);
    const vp = await viewport1(src, p);
    const page = out.getPage(p - 1);
    for (const pl of placements(vp, w1, opt.mode)) {
      const tw = w1 * pl.size;
      const sx = pl.cx - (d.x * tw) / 2 - (up.x * pl.size * CAP) / 2;
      const sy = pl.cy - (d.y * tw) / 2 - (up.y * pl.size * CAP) / 2;
      const a = toPdf(vp, sx, sy);
      page.drawText(text, {
        x: a.x,
        y: a.y,
        size: pl.size,
        font,
        color: PDFLib.rgb(r, g, bl),
        opacity: OPACITY[opt.strength],
        rotate: PDFLib.degrees(vp.rotation + ANGLE),
      });
    }
  }
  onProgress?.(1, 1, 'Guardando…');
  return out.save();
}

export default {
  id: 'marca',
  title: 'Marca de agua',
  desc: 'Escribir "COPIA" o "CONFIDENCIAL" en las hojas',
  icon: 'marca',
  color: '#57606f',
  accepts: 'pdf',

  render(shell, ctx) {
    let src = null;
    let viewer = null;
    const opt = { text: 'CONFIDENCIAL', mode: 'diagonal', color: 'gris', strength: 'media' };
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

    function preview() {
      if (!viewer?.vp || !opt.text.trim()) {
        viewer?.layer.replaceChildren();
        return;
      }
      const vp = viewer.vp;
      const NS = 'http://www.w3.org/2000/svg';
      const svg = document.createElementNS(NS, 'svg');
      svg.setAttribute('viewBox', `0 0 ${vp.width} ${vp.height}`);
      svg.setAttribute('class', 'wm-preview');
      const fill = `rgb(${COLORS[opt.color].map((c) => Math.round(c * 255)).join(',')})`;
      for (const p of placements(vp, previewWidth(opt.text), opt.mode)) {
        const t = document.createElementNS(NS, 'text');
        t.setAttribute('x', p.cx);
        t.setAttribute('y', p.cy + (p.size * CAP) / 2);
        t.setAttribute('text-anchor', 'middle');
        t.setAttribute('font-size', p.size);
        t.setAttribute('fill', fill);
        t.setAttribute('fill-opacity', OPACITY[opt.strength]);
        t.setAttribute('transform', `rotate(${-ANGLE} ${p.cx} ${p.cy})`);
        t.textContent = opt.text;
        svg.append(t);
      }
      viewer.layer.replaceChildren(svg);
    }

    async function save() {
      if (!opt.text.trim()) return toast('Escribe el texto de la marca de agua.', 'error');
      const bytes = await runJob('Poniendo la marca de agua…', (b) => marcaPdf(src, opt, (d, t, msg) => b.progress(d, t, msg)));
      if (!bytes) return;
      shell.setStep(3);
      finish({ blob: pdfBlob(bytes), name: `${baseName(src.name)} (con marca de agua).pdf`, onMore: () => shell.setStep(2), onMenu: ctx.goMenu });
    }

    const zone = dropZone({ accept: 'application/pdf,.pdf', multiple: false, title: 'Elige el PDF al que le quieres poner marca de agua', filter: isPdf, onFiles: open });

    function draw() {
      if (!src) {
        shell.setStep(1);
        shell.main.replaceChildren(zone);
        shell.setActions();
        return;
      }
      shell.setStep(2);
      viewer = createViewer(src, { onPage: preview, compact: true, pan: true });
      const input = h('input', { type: 'text', class: 'input wide', value: opt.text, maxlength: '40', 'aria-label': 'Texto de la marca' });
      input.addEventListener('input', () => {
        opt.text = input.value;
        preview();
      });
      const chips = h(
        'div',
        { class: 'chips' },
        QUICK.map((q) => h('button', { class: 'chip', onClick: () => { input.value = opt.text = q; preview(); } }, q)),
      );
      const panel = h(
        'div',
        { class: 'side-panel' },
        h('div', { class: 'option-group' }, h('h3', {}, '¿Qué dice?'), input, chips),
        h('div', { class: 'option-group' }, h('h3', {}, 'Forma'), choice(
          [
            { value: 'diagonal', label: 'Grande, cruzada' },
            { value: 'repetida', label: 'Repetida en toda la hoja' },
          ],
          opt.mode,
          (v) => { opt.mode = v; preview(); },
          { className: 'compact' },
        )),
        h('div', { class: 'option-group' }, h('h3', {}, 'Color'), choice(
          [
            { value: 'gris', label: 'Gris' },
            { value: 'rojo', label: 'Rojo' },
            { value: 'azul', label: 'Azul' },
          ],
          opt.color,
          (v) => { opt.color = v; preview(); },
          { className: 'compact' },
        )),
        h('div', { class: 'option-group' }, h('h3', {}, 'Qué tanto se nota'), choice(
          [
            { value: 'suave', label: 'Poco' },
            { value: 'media', label: 'Medio' },
            { value: 'fuerte', label: 'Mucho' },
          ],
          opt.strength,
          (v) => { opt.strength = v; preview(); },
          { className: 'compact' },
        )),
        h('button', { class: 'btn btn-ghost', onClick: () => { src = null; draw(); } }, 'Usar otro PDF'),
      );
      shell.main.replaceChildren(h('section', { class: 'split' }, panel, viewer.el));
      shell.setActions(h('p', { class: 'action-info' }, 'Se pone en todas las páginas.'), h('button', { class: 'btn btn-primary btn-lg', onClick: save }, icon('descargar'), 'Poner marca y descargar'));
    }

    draw();
    if (ctx.initialFiles?.length) open(ctx.initialFiles);
  },
};
