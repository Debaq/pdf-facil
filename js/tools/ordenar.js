// Ordenar, girar y borrar páginas de uno o más PDF.
import { h, icon, plural, newId, baseName, toast } from '../util.js';
import { openPdf, lazyThumb, buildPdf, pdfBlob, pageSize } from '../pdf.js';
import { addPhotoPage } from './fotos.js';
import { askBlank, pageMenu, pickPages } from '../insertar.js';
import { dropZone, runJob, finish, makeSortable, tip, bindDrop, showError } from '../ui.js';

export default {
  id: 'ordenar',
  title: 'Ordenar páginas',
  desc: 'Mover, girar o borrar páginas',
  icon: 'ordenar',
  color: '#7c4dde',
  accepts: 'pdf',

  render(shell, ctx) {
    let pages = []; // { id, src, index, rotate } | { id, blank: {w,h}, rotate } | { id, photo: {file,url,sheet}, rotate }
    let history = [];
    let firstName = null;
    const cards = new Map(); // id -> elemento (se reutiliza para no redibujar miniaturas)
    const isPdf = (f) => /\.pdf$/i.test(f.name) || f.type === 'application/pdf';

    const snapshot = () => {
      history.push(pages.map((p) => ({ ...p })));
      if (history.length > 50) history.shift();
    };
    const change = (fn) => {
      snapshot();
      fn();
      draw();
    };

    async function add(files) {
      const added = [];
      await runJob('Abriendo…', async (b) => {
        let i = 0;
        for (const f of files) {
          b.progress(i++, files.length, f.name);
          try {
            const src = await openPdf(f);
            firstName ??= src.name;
            for (let p = 0; p < src.numPages; p++) added.push({ id: newId(), src, index: p, rotate: 0 });
          } catch (e) {
            showError(e);
          }
        }
      });
      if (added.length) {
        if (pages.length) snapshot();
        pages.push(...added);
      }
      draw();
    }

    const grid = h('div', { class: 'page-grid' });
    makeSortable(grid, (order) => change(() => (pages = order.map((id) => pages.find((p) => p.id === id)))));

    function card(p) {
      if (cards.has(p.id)) return cards.get(p.id);
      const thumb = h('div', { class: 'thumb' });
      if (p.blank) thumb.append(h('div', { class: 'blank-sheet', style: { 'aspect-ratio': `${p.blank.w} / ${p.blank.h}` } }, h('span', {}, 'Hoja en blanco')));
      else if (p.photo) thumb.append(h('img', { src: p.photo.url, alt: p.photo.file.name, draggable: 'false' }));
      else lazyThumb(thumb, p.src, p.index + 1, 170);
      const el = h(
        'div',
        { class: 'page-card sortable-item', 'data-id': p.id },
        h('div', { class: 'thumb-wrap' }, thumb),
        h('p', { class: 'page-label' }),
        h(
          'div',
          { class: 'page-tools no-drag' },
          // Se busca por id: tras "Deshacer" los objetos de página son copias nuevas.
          h('button', { class: 'icon-btn', title: 'Girar', 'aria-label': 'Girar página', onClick: () => change(() => { const q = pages.find((x) => x.id === p.id); q.rotate = (q.rotate + 90) % 360; }) }, icon('girar')),
          h('button', { class: 'icon-btn', title: 'Insertar o reemplazar', 'aria-label': 'Insertar o reemplazar página', onClick: () => pageActions(p.id) }, icon('mas')),
          h('button', { class: 'icon-btn danger', title: 'Borrar', 'aria-label': 'Borrar página', onClick: () => change(() => (pages = pages.filter((x) => x.id !== p.id))) }, icon('borrar')),
        ),
      );
      cards.set(p.id, el);
      return el;
    }

    const undoBtn = h('button', { class: 'btn btn-soft', onClick: () => { if (history.length) { pages = history.pop(); draw(); toast('Cambio deshecho'); } } }, icon('deshacer'), 'Deshacer');
    const rotAll = h('button', { class: 'btn btn-soft', onClick: () => change(() => pages.forEach((p) => (p.rotate = (p.rotate + 90) % 360))) }, icon('girar'), 'Girar todas');
    // ---- Insertar / reemplazar ----
    const idxOf = (id) => pages.findIndex((x) => x.id === id);
    /** Tamaño (puntos) que debe tener una hoja en blanco puesta en la posición pos (junto a la vecina). */
    async function neighborSize(pos) {
      const nb = pages[pos - 1] || pages[pos];
      if (!nb) return { w: 595.28, h: 841.89 };
      let w = 595.28, hh = 841.89;
      if (nb.blank) ({ w, h: hh } = nb.blank);
      else if (nb.src) ({ width: w, height: hh } = await pageSize(nb.src, nb.index + 1));
      return nb.rotate % 180 !== 0 ? { w: hh, h: w } : { w, h: hh };
    }
    const fromItem = (it, sheet) => (it.src ? { id: newId(), src: it.src, index: it.index, rotate: 0 } : { id: newId(), photo: { file: it.file, url: it.url, sheet }, rotate: 0 });
    async function addBlank(pos) {
      const size = await neighborSize(pos);
      change(() => pages.splice(pos, 0, { id: newId(), blank: size, rotate: 0 }));
      toast('Hoja en blanco agregada');
    }
    async function addFrom(pos) {
      const r = await pickPages({ mode: 'agregar', total: pages.length, pos });
      if (!r) return;
      const news = r.items.map((it) => fromItem(it, r.sheet));
      change(() => pages.splice(r.pos, 0, ...news));
      toast(`${plural(news.length, 'página agregada', 'páginas agregadas')}`);
    }
    async function replaceAt(id) {
      const r = await pickPages({ mode: 'reemplazar', total: pages.length, n: idxOf(id) + 1 });
      if (!r || !r.items.length) return;
      const np = fromItem(r.items[0], r.sheet);
      change(() => { const i = idxOf(id); if (i >= 0) pages[i] = np; });
      toast('Página reemplazada');
    }
    async function pageActions(id) {
      const n = idxOf(id) + 1;
      const what = await pageMenu(n);
      if (what === 'blanco') await addBlank(n);
      else if (what === 'otro') await addFrom(n);
      else if (what === 'reemplazar') await replaceAt(id);
    }
    const blankBtn = h('button', { class: 'btn btn-soft ins-btn', onClick: async () => { const pos = await askBlank(pages.length, pages.length); if (pos != null) addBlank(pos); } }, icon('mas'), 'Agregar hoja en blanco');
    const more = h('button', { class: 'btn btn-soft ins-btn', onClick: () => addFrom(pages.length) }, icon('fotos'), 'Agregar páginas de otro PDF o fotos');

    const zone = dropZone({
      accept: 'application/pdf,.pdf',
      multiple: false,
      title: 'Elige el PDF que quieres ordenar',
      hint: 'Después vas a ver todas sus páginas y podrás moverlas, girarlas, borrarlas, agregar hojas o cambiar una por otra.',
      filter: isPdf,
      onFiles: add,
    });
    const work = h(
      'section',
      { class: 'work' },
      tip('mano', 'Arrastra una página para moverla. Usa ', icon('girar', 'inline'), ' para girarla, ', icon('borrar', 'inline'), ' para borrarla y ', icon('mas', 'inline'), ' para agregar una hoja o cambiar esa página por otra.'),
      h('div', { class: 'toolbar' }, undoBtn, rotAll, blankBtn, more),
      grid,
    );
    bindDrop(work, (fl) => add([...fl].filter(isPdf)));

    const refs = () => pages.map((p) => (p.blank
      ? { rotate: p.rotate, make: async (out) => out.addPage([p.blank.w, p.blank.h]) }
      : p.photo
        ? { rotate: p.rotate, make: (out) => addPhotoPage(out, p.photo.file, p.photo.sheet) }
        : p));
    async function go() {
      const bytes = await runJob('Guardando tu PDF…', (b) => buildPdf(refs(), (d, t) => b.progress(d, t)));
      if (!bytes) return;
      shell.setStep(3);
      finish({ blob: pdfBlob(bytes), name: `${baseName(firstName)} (ordenado).pdf`, onMore: () => shell.setStep(2), onMenu: ctx.goMenu });
    }

    function draw() {
      if (!pages.length && !history.length) {
        shell.setStep(1);
        shell.main.replaceChildren(zone);
        shell.setActions();
        return;
      }
      shell.setStep(2);
      const els = pages.map((p, i) => {
        const el = card(p);
        el.querySelector('.page-label').textContent = `Página ${i + 1}`;
        el.querySelector('.thumb').style.transform = p.rotate ? `rotate(${p.rotate}deg)` : '';
        el.classList.toggle('rotated-side', p.rotate % 180 !== 0);
        return el;
      });
      grid.replaceChildren(...els);
      if (!pages.length) grid.append(h('p', { class: 'empty' }, 'Borraste todas las páginas. Usa "Deshacer" para recuperarlas.'));
      undoBtn.disabled = !history.length;
      if (shell.main.firstChild !== work) shell.main.replaceChildren(work);
      shell.setActions(
        h('p', { class: 'action-info' }, plural(pages.length, 'página', 'páginas')),
        h('button', { class: 'btn btn-primary btn-lg', disabled: !pages.length, onClick: go }, icon('descargar'), 'Guardar y descargar'),
      );
    }

    draw();
    if (ctx.initialFiles?.length) add(ctx.initialFiles);
  },
};
