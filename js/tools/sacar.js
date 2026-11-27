// Sacar algunas páginas a un PDF nuevo, o separar cada página en su propio PDF.
import { h, icon, plural, baseName, toast } from '../util.js';
import { openPdf, lazyThumb, buildPdf, pdfBlob } from '../pdf.js';
import { dropZone, runJob, finish, tip, showError } from '../ui.js';

/** "1-3, 5, 8-" -> Set de índices desde 0. Devuelve null si no se entiende. */
function parseRanges(text, max) {
  const out = new Set();
  const parts = text.split(/[,;\s]+/).filter(Boolean);
  for (const part of parts) {
    const m = part.match(/^(\d*)\s*[-–a]\s*(\d*)$/) || part.match(/^(\d+)$/);
    if (!m) return null;
    let a, b;
    if (m.length === 2) a = b = +m[1];
    else {
      a = m[1] ? +m[1] : 1;
      b = m[2] ? +m[2] : max;
    }
    if (a > b) [a, b] = [b, a];
    for (let i = Math.max(1, a); i <= Math.min(max, b); i++) out.add(i - 1);
  }
  return out;
}

export default {
  id: 'sacar',
  title: 'Sacar páginas',
  desc: 'Quedarte solo con algunas páginas',
  icon: 'sacar',
  color: '#e08a00',
  accepts: 'pdf',

  render(shell, ctx) {
    let src = null;
    let selected = new Set();
    const cards = [];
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
      selected = new Set();
      buildGrid();
      draw();
    }

    const grid = h('div', { class: 'page-grid selectable' });
    const rangeInput = h('input', { type: 'text', class: 'input', placeholder: 'Ej: 1-3, 7', 'aria-label': 'Páginas a elegir' });
    rangeInput.addEventListener('keydown', (e) => e.key === 'Enter' && applyRange());
    function applyRange() {
      const set = parseRanges(rangeInput.value, src.numPages);
      if (!set || !set.size) return toast('No entendí esas páginas. Escribe por ejemplo: 1-3, 7', 'error');
      selected = set;
      draw();
    }

    function buildGrid() {
      cards.length = 0;
      for (let i = 0; i < src.numPages; i++) {
        const thumb = h('div', { class: 'thumb' });
        lazyThumb(thumb, src, i + 1, 170);
        const el = h(
          'button',
          {
            class: 'page-card',
            'aria-pressed': 'false',
            onClick: () => {
              selected.has(i) ? selected.delete(i) : selected.add(i);
              draw();
            },
          },
          h('div', { class: 'thumb-wrap' }, thumb, h('span', { class: 'check-mark' }, icon('check'))),
          h('p', { class: 'page-label' }, `Página ${i + 1}`),
        );
        cards.push(el);
      }
      grid.replaceChildren(...cards);
    }

    const zone = dropZone({
      accept: 'application/pdf,.pdf',
      multiple: false,
      title: 'Elige el PDF del que quieres sacar páginas',
      filter: isPdf,
      onFiles: open,
    });
    const work = h(
      'section',
      { class: 'work' },
      tip('mano', h('strong', {}, 'Toca las páginas que quieres sacar.'), ' Se marcan con un ', icon('check', 'inline'), '.'),
      h(
        'div',
        { class: 'toolbar' },
        h('button', { class: 'btn btn-soft', onClick: () => { selected = new Set(cards.map((_, i) => i)); draw(); } }, 'Elegir todas'),
        h('button', { class: 'btn btn-soft', onClick: () => { selected = new Set(); draw(); } }, 'Ninguna'),
        h('span', { class: 'toolbar-sep' }, 'o escribe:'),
        rangeInput,
        h('button', { class: 'btn btn-soft', onClick: applyRange }, 'Marcar esas'),
        h('span', { class: 'spacer' }),
        h('button', { class: 'btn btn-ghost', onClick: () => { src = null; draw(); } }, 'Usar otro PDF'),
      ),
      grid,
    );

    const ordered = () => [...selected].sort((a, b) => a - b);

    async function extract() {
      const idx = ordered();
      const bytes = await runJob('Sacando las páginas…', (b) => buildPdf(idx.map((index) => ({ src, index })), (d, t) => b.progress(d, t)));
      if (!bytes) return;
      shell.setStep(3);
      const label = idx.length === 1 ? `página ${idx[0] + 1}` : `${idx.length} páginas`;
      finish({ blob: pdfBlob(bytes), name: `${baseName(src.name)} (${label}).pdf`, onMore: () => shell.setStep(2), onMenu: ctx.goMenu });
    }

    async function splitEach() {
      const idx = selected.size ? ordered() : cards.map((_, i) => i);
      const zipBlob = await runJob('Separando páginas…', async (b) => {
        const zip = new JSZip();
        const name = baseName(src.name);
        const pad = String(src.numPages).length;
        for (let k = 0; k < idx.length; k++) {
          b.progress(k, idx.length, `Página ${idx[k] + 1}`);
          const bytes = await buildPdf([{ src, index: idx[k] }]);
          zip.file(`${name} - página ${String(idx[k] + 1).padStart(pad, '0')}.pdf`, bytes);
        }
        b.progress(1, 1, 'Comprimiendo en un .zip…');
        return zip.generateAsync({ type: 'blob' });
      });
      if (!zipBlob) return;
      shell.setStep(3);
      finish({
        blob: zipBlob,
        name: `${baseName(src.name)} (páginas separadas).zip`,
        extra: h('p', { class: 'small' }, `Dentro del .zip hay ${plural(idx.length, 'PDF', 'PDF')}, uno por página. Haz doble clic en el .zip para abrirlo.`),
        onMore: () => shell.setStep(2),
        onMenu: ctx.goMenu,
      });
    }

    function draw() {
      if (!src) {
        shell.setStep(1);
        shell.main.replaceChildren(zone);
        shell.setActions();
        return;
      }
      shell.setStep(2);
      cards.forEach((c, i) => {
        c.classList.toggle('selected', selected.has(i));
        c.setAttribute('aria-pressed', String(selected.has(i)));
      });
      if (shell.main.firstChild !== work) shell.main.replaceChildren(work);
      const n = selected.size;
      shell.setActions(
        h('p', { class: 'action-info' }, n ? `${plural(n, 'página elegida', 'páginas elegidas')} de ${src.numPages}` : `${plural(src.numPages, 'página', 'páginas')}`),
        h('button', { class: 'btn btn-soft btn-lg', onClick: splitEach }, icon('zip'), n ? 'Cada una en su propio PDF' : 'Separar todas las páginas'),
        n
          ? h('button', { class: 'btn btn-primary btn-lg', onClick: extract }, icon('descargar'), n === 1 ? 'Sacar esta página' : `Sacar estas ${n} páginas`)
          : h('button', { class: 'btn btn-primary btn-lg', disabled: true }, 'Toca las páginas que quieres'),
      );
    }

    draw();
    if (ctx.initialFiles?.length) open(ctx.initialFiles);
  },
};
