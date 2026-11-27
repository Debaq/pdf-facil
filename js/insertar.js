// Ventanas para insertar o reemplazar páginas en "Ordenar páginas":
// elegir de dónde vienen (otro PDF o fotos), ver sus miniaturas y decidir cuáles y dónde.
import { h, icon, plural } from './util.js';
import { modal, dropZone, showError, runJob } from './ui.js';
import { openPdf, lazyThumb, isImageFile } from './pdf.js';

const isPdf = (f) => /\.pdf$/i.test(f.name) || f.type === 'application/pdf';
const COLOR = '#7c4dde';

/** Opciones de "dónde": al principio, después de cada página, al final. */
function positionSelect(total, value) {
  const sel = h('select', { class: 'input ins-select', 'aria-label': 'Dónde poner las páginas' });
  const opts = [['0', 'Al principio (antes de la página 1)']];
  for (let i = 1; i < total; i++) opts.push([String(i), `Después de la página ${i}`]);
  if (total > 0) opts.push([String(total), `Al final (después de la página ${total})`]);
  for (const [v, t] of opts) sel.append(h('option', { value: v }, t));
  sel.value = String(Math.max(0, Math.min(total, value)));
  return sel;
}

/** Ventana simple para la hoja en blanco: solo pregunta dónde. Resuelve con la posición o null. */
export function askBlank(total, pos) {
  return new Promise((resolve) => {
    let done = false;
    const end = (v) => { if (!done) { done = true; m.close(); resolve(v); } };
    const sel = positionSelect(total, pos);
    const m = modal(
      h(
        'div',
        { class: 'ins' },
        h('h2', {}, 'Agregar una hoja en blanco'),
        h('p', { class: 'muted' }, 'Queda del mismo tamaño que la página de al lado.'),
        h('label', { class: 'ins-field' }, h('span', {}, '¿Dónde la pongo?'), sel),
        h('div', { class: 'ins-actions' },
          h('button', { class: 'btn btn-ghost', onClick: () => end(null) }, 'Cancelar'),
          h('button', { class: 'btn btn-primary', onClick: () => end(Number(sel.value)) }, icon('mas'), 'Agregar hoja en blanco'),
        ),
      ),
    );
    m.el.style.setProperty('--tool', COLOR);
  });
}

/** Menú de una página: tres botones claros. Resuelve con 'blanco' | 'otro' | 'reemplazar' | null. */
export function pageMenu(n) {
  return new Promise((resolve) => {
    let done = false;
    const end = (v) => { if (!done) { done = true; m.close(); resolve(v); } };
    const big = (ic, title, small, v) => h('button', { class: 'ins-big', onClick: () => end(v) }, icon(ic), h('span', {}, h('strong', {}, title), h('small', {}, small)));
    const m = modal(
      h(
        'div',
        { class: 'ins' },
        h('h2', {}, `Página ${n}`),
        big('mas', 'Agregar hoja en blanco', `Después de la página ${n}`, 'blanco'),
        big('fotos', 'Agregar páginas de otro PDF o fotos', `Después de la página ${n}`, 'otro'),
        big('girar', 'Reemplazar esta página', 'Por una página de otro PDF o por una foto', 'reemplazar'),
        h('div', { class: 'ins-actions' }, h('button', { class: 'btn btn-ghost', onClick: () => end(null) }, 'Cancelar')),
      ),
    );
    m.el.style.setProperty('--tool', COLOR);
  });
}

/**
 * Elegir páginas de otro PDF o fotos.
 * mode 'agregar': varias, y se elige la posición. mode 'reemplazar': solo una.
 * Resuelve con { items: [{ src, index } | { file }], pos, sheet } o null.
 */
export function pickPages({ mode, total, pos, n }) {
  return new Promise((resolve) => {
    const replace = mode === 'reemplazar';
    let done = false;
    const end = (v) => { if (!done) { done = true; m.close(); resolve(v); } };
    let entries = []; // { key, src?, index?, file?, url?, label }
    const selected = new Set();
    let sheet = 'a4';

    const body = h('div', { class: 'ins' });
    const m = modal(body, { className: 'modal-wide' });
    m.el.style.setProperty('--tool', COLOR);

    async function load(files) {
      const found = [];
      await runJob('Abriendo…', async (b) => {
        let i = 0;
        for (const f of files) {
          b.progress(i++, files.length, f.name);
          try {
            if (isPdf(f)) {
              const src = await openPdf(f);
              for (let p = 0; p < src.numPages; p++) found.push({ key: `${found.length}`, src, index: p, label: `${f.name} · pág. ${p + 1}` });
            } else if (isImageFile(f)) {
              found.push({ key: `${found.length}`, file: f, url: URL.createObjectURL(f), label: f.name });
            }
          } catch (e) {
            showError(e);
          }
        }
      });
      if (!found.length) return;
      entries = found;
      selected.clear();
      if (replace || entries.length === 1) selected.add(entries[0].key);
      draw();
    }

    const title = replace ? `Reemplazar la página ${n}` : 'Agregar páginas de otro PDF o fotos';
    const zone = dropZone({
      accept: 'application/pdf,.pdf,image/*',
      multiple: !replace,
      title: replace ? 'Elige el PDF o la foto que va a ocupar su lugar' : 'Elige el PDF o las fotos que quieres agregar',
      hint: 'Después vas a ver sus páginas y eliges cuáles usar.',
      filter: (f) => isPdf(f) || isImageFile(f),
      onFiles: load,
    });

    function intro() {
      body.replaceChildren(
        h('h2', {}, title),
        zone,
        h('div', { class: 'ins-actions' }, h('button', { class: 'btn btn-ghost', onClick: () => end(null) }, 'Cancelar')),
      );
    }

    function draw() {
      const grid = h('div', { class: 'page-grid selectable ins-grid' });
      const cardEls = new Map();
      for (const e of entries) {
        const thumb = h('div', { class: 'thumb' });
        if (e.src) lazyThumb(thumb, e.src, e.index + 1, 130);
        else thumb.append(h('img', { src: e.url, alt: e.label, draggable: 'false' }));
        const el = h(
          'button',
          {
            class: 'page-card' + (selected.has(e.key) ? ' selected' : ''),
            'aria-pressed': String(selected.has(e.key)),
            onClick: () => {
              if (replace) selected.clear();
              selected.has(e.key) ? selected.delete(e.key) : selected.add(e.key);
              refresh();
            },
          },
          h('div', { class: 'thumb-wrap' }, thumb, h('span', { class: 'check-mark' }, icon('check'))),
          h('p', { class: 'page-label ins-label' }, e.label),
        );
        cardEls.set(e.key, el);
        grid.append(el);
      }
      const sel = replace ? null : positionSelect(total, pos);
      const sheetSel = h('select', { class: 'input ins-select', 'aria-label': 'Tamaño de hoja para las fotos', onChange: (ev) => (sheet = ev.target.value) },
        h('option', { value: 'a4' }, 'Hoja A4'), h('option', { value: 'carta' }, 'Hoja Carta'), h('option', { value: 'foto' }, 'Del tamaño de la foto'));
      sheetSel.value = sheet;
      const sheetRow = h('label', { class: 'ins-field' }, h('span', {}, 'Las fotos quedan en:'), sheetSel);
      const count = h('span', { class: 'ins-count' });
      const go = h('button', { class: 'btn btn-primary', onClick: () => {
        const items = entries.filter((e) => selected.has(e.key)).map((e) => (e.src ? { src: e.src, index: e.index } : { file: e.file, url: e.url }));
        end({ items, pos: sel ? Number(sel.value) : null, sheet });
      } });
      function refresh() {
        for (const [k, el] of cardEls) {
          el.classList.toggle('selected', selected.has(k));
          el.setAttribute('aria-pressed', String(selected.has(k)));
        }
        const k = selected.size;
        count.textContent = replace ? (k ? 'Página elegida' : 'Toca la página que quieres usar') : (k ? plural(k, 'página elegida', 'páginas elegidas') : 'Toca las páginas que quieres agregar');
        go.disabled = !k;
        go.replaceChildren(icon(replace ? 'girar' : 'mas'), replace ? 'Reemplazar' : (k ? `Agregar ${plural(k, 'página', 'páginas')}` : 'Agregar'));
        sheetRow.hidden = !entries.some((e) => e.file && selected.has(e.key));
      }
      body.replaceChildren(
        h('h2', {}, title),
        h('p', { class: 'muted' }, replace ? 'Toca la página (o la foto) que va a tomar su lugar.' : 'Toca las páginas que quieres agregar. Se marcan con un ✓.'),
        !replace && h('div', { class: 'ins-bar' },
          h('button', { class: 'btn btn-soft', onClick: () => { entries.forEach((e) => selected.add(e.key)); refresh(); } }, 'Elegir todas'),
          h('button', { class: 'btn btn-soft', onClick: () => { selected.clear(); refresh(); } }, 'Ninguna'),
        ),
        grid,
        sel && h('label', { class: 'ins-field' }, h('span', {}, '¿Dónde las pongo?'), sel),
        sheetRow,
        h('div', { class: 'ins-actions' },
          count,
          h('button', { class: 'btn btn-ghost', onClick: intro }, 'Elegir otro archivo'),
          h('button', { class: 'btn btn-ghost', onClick: () => end(null) }, 'Cancelar'),
          go,
        ),
      );
      refresh();
    }

    intro();
  });
}
