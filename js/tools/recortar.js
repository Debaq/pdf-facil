// Recortar márgenes: un recuadro que se arrastra sobre la hoja.
import { h, icon, baseName, toast } from '../util.js';
import { openPdf, pdfBlob, libDoc, viewport1, renderPage } from '../pdf.js';
import { dropZone, runJob, finish, showError, choice, tip } from '../ui.js';
import { createViewer, toPdf } from '../viewer.js';

const FULL = { x0: 0, y0: 0, x1: 1, y1: 1 };
const MIN = 0.06;
const isFull = (r) => r.x0 <= 0.001 && r.y0 <= 0.001 && r.x1 >= 0.999 && r.y1 >= 0.999;

/** Busca dónde hay contenido (lo que no es blanco) en la página. */
async function contentBounds(src, pageNum) {
  const c = await renderPage(src, pageNum, { width: 500 });
  const g = c.getContext('2d', { willReadFrequently: true });
  const { width: w, height: hh } = c;
  const d = g.getImageData(0, 0, w, hh).data;
  let x0 = w, y0 = hh, x1 = -1, y1 = -1;
  for (let y = 0; y < hh; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      if (d[i] < 235 || d[i + 1] < 235 || d[i + 2] < 235) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
    }
  }
  if (x1 < 0) return null;
  const m = 0.015; // un poquito de aire alrededor
  return { x0: Math.max(0, x0 / w - m), y0: Math.max(0, y0 / hh - m), x1: Math.min(1, (x1 + 1) / w + m), y1: Math.min(1, (y1 + 1) / hh + m) };
}

export default {
  id: 'recortar',
  title: 'Recortar márgenes',
  desc: 'Quitar bordes blancos o partes que sobran',
  icon: 'recortar',
  color: '#c2410c',
  accepts: 'pdf',

  render(shell, ctx) {
    let src = null;
    let viewer = null;
    let mode = 'todas';
    let common = { ...FULL };
    let perPage = {};
    const isPdf = (f) => /\.pdf$/i.test(f.name) || f.type === 'application/pdf';
    const current = () => (mode === 'todas' ? common : (perPage[viewer.page] ??= { ...FULL }));
    const setCurrent = (r) => {
      if (mode === 'todas') common = r;
      else perPage[viewer.page] = r;
    };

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
      common = { ...FULL };
      perPage = {};
      draw();
    }

    function drawBox() {
      if (!viewer?.vp) return;
      const r = current();
      const box = h('div', { class: 'crop-box' });
      const place = () => Object.assign(box.style, { left: `${r.x0 * 100}%`, top: `${r.y0 * 100}%`, width: `${(r.x1 - r.x0) * 100}%`, height: `${(r.y1 - r.y0) * 100}%` });
      place();
      const handles = ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw'].map((d) => h('span', { class: `crop-h crop-${d}`, 'data-d': d }));
      box.append(...handles, h('span', { class: 'crop-grid' }));
      box.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        const d = e.target.dataset.d || 'move';
        const L = viewer.layer.getBoundingClientRect();
        const s = { x: e.clientX, y: e.clientY, r: { ...r } };
        box.setPointerCapture(e.pointerId);
        const move = (ev) => {
          const dx = (ev.clientX - s.x) / L.width;
          const dy = (ev.clientY - s.y) / L.height;
          const o = s.r;
          if (d === 'move') {
            const w = o.x1 - o.x0;
            const hh = o.y1 - o.y0;
            r.x0 = Math.min(Math.max(0, o.x0 + dx), 1 - w);
            r.y0 = Math.min(Math.max(0, o.y0 + dy), 1 - hh);
            r.x1 = r.x0 + w;
            r.y1 = r.y0 + hh;
          } else {
            if (d.includes('w')) r.x0 = Math.min(Math.max(0, o.x0 + dx), o.x1 - MIN);
            if (d.includes('e')) r.x1 = Math.max(Math.min(1, o.x1 + dx), o.x0 + MIN);
            if (d.includes('n')) r.y0 = Math.min(Math.max(0, o.y0 + dy), o.y1 - MIN);
            if (d.includes('s')) r.y1 = Math.max(Math.min(1, o.y1 + dy), o.y0 + MIN);
          }
          place();
        };
        const up = () => {
          box.removeEventListener('pointermove', move);
          box.removeEventListener('pointerup', up);
          box.removeEventListener('pointercancel', cancel);
          refresh();
        };
        // Cancelado (entró un segundo dedo para hacer zoom): el recuadro vuelve a como estaba.
        const cancel = () => {
          Object.assign(r, s.r);
          place();
          up();
        };
        box.addEventListener('pointermove', move);
        box.addEventListener('pointerup', up);
        box.addEventListener('pointercancel', cancel);
      });
      viewer.layer.replaceChildren(box);
    }

    async function auto() {
      const r = await runJob('Buscando los bordes…', () => contentBounds(src, viewer.page));
      if (r === null) return toast('Esta página está en blanco.', 'error');
      if (!r) return;
      setCurrent(r);
      drawBox();
      refresh();
      toast(mode === 'todas' ? 'Listo. Revisa otras páginas por si alguna queda cortada.' : 'Listo.', 'ok');
    }

    function refresh() {
      viewer?.refreshBadges();
      const any = mode === 'todas' ? !isFull(common) : Object.values(perPage).some((r) => !isFull(r));
      shell.setActions(
        h('p', { class: 'action-info' }, any ? 'Se guarda solo lo que está dentro del recuadro.' : 'Arrastra los bordes del recuadro.'),
        h('button', { class: 'btn btn-primary btn-lg', disabled: !any, onClick: save }, icon('descargar'), 'Recortar y descargar'),
      );
    }

    async function save() {
      const bytes = await runJob('Recortando…', async (b) => {
        const out = await libDoc(src, { fresh: true });
        for (let p = 1; p <= src.numPages; p++) {
          b.progress(p - 1, src.numPages);
          const r = mode === 'todas' ? common : perPage[p];
          if (!r || isFull(r)) continue;
          const vp = await viewport1(src, p);
          const a = toPdf(vp, r.x0 * vp.width, r.y0 * vp.height);
          const c = toPdf(vp, r.x1 * vp.width, r.y1 * vp.height);
          const x = Math.min(a.x, c.x);
          const y = Math.min(a.y, c.y);
          const w = Math.abs(a.x - c.x);
          const hh = Math.abs(a.y - c.y);
          const page = out.getPage(p - 1);
          page.setMediaBox(x, y, w, hh);
          page.setCropBox(x, y, w, hh);
        }
        b.progress(1, 1, 'Guardando…');
        return out.save();
      });
      if (!bytes) return;
      shell.setStep(3);
      finish({ blob: pdfBlob(bytes), name: `${baseName(src.name)} (recortado).pdf`, onMore: () => shell.setStep(2), onMenu: ctx.goMenu });
    }

    const zone = dropZone({ accept: 'application/pdf,.pdf', multiple: false, title: 'Elige el PDF que quieres recortar', hint: 'Sirve para quitar bordes blancos, o cortar una parte de un escaneo.', filter: isPdf, onFiles: open });

    function draw() {
      if (!src) {
        shell.setStep(1);
        shell.main.replaceChildren(zone);
        shell.setActions();
        return;
      }
      shell.setStep(2);
      viewer = createViewer(src, {
        onPage: drawBox,
        compact: true,
        badge: (p) => (mode === 'pagina' && perPage[p] && !isFull(perPage[p]) ? '✂' : ''),
      });
      const panel = h(
        'div',
        { class: 'side-panel' },
        tip('mano', 'Arrastra las esquinas o los lados del recuadro. Lo de afuera (oscuro) se quita.'),
        h('button', { class: 'btn btn-soft btn-lg', onClick: auto }, icon('magia'), 'Quitar bordes blancos solo'),
        h('button', { class: 'btn btn-ghost', onClick: () => { setCurrent({ ...FULL }); drawBox(); refresh(); } }, icon('deshacer'), 'Volver a la hoja completa'),
        src.numPages > 1 &&
          h('div', { class: 'option-group' }, h('h3', {}, '¿A qué páginas?'), choice(
            [
              { value: 'todas', label: 'Igual en todas', desc: 'El mismo recorte para todo el PDF' },
              { value: 'pagina', label: 'Cada una distinta', desc: 'Recortas página por página' },
            ],
            mode,
            (v) => {
              mode = v;
              drawBox();
              refresh();
            },
            { className: 'vertical' },
          )),
        h('button', { class: 'btn btn-ghost', onClick: () => { src = null; draw(); } }, 'Usar otro PDF'),
      );
      shell.main.replaceChildren(h('section', { class: 'split hoja-primero fill-screen' }, panel, viewer.el));
      refresh();
    }

    draw();
    if (ctx.initialFiles?.length) open(ctx.initialFiles);
  },
};
