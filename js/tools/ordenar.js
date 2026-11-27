// Ordenar, girar y borrar páginas de uno o más PDF.
import { h, icon, plural, newId, baseName, toast } from '../util.js';
import { openPdf, lazyThumb, buildPdf, pdfBlob } from '../pdf.js';
import { dropZone, addMoreButton, runJob, finish, makeSortable, tip, bindDrop, showError } from '../ui.js';

export default {
  id: 'ordenar',
  title: 'Ordenar páginas',
  desc: 'Mover, girar o borrar páginas',
  icon: 'ordenar',
  color: '#7c4dde',
  accepts: 'pdf',

  render(shell, ctx) {
    let pages = []; // { id, src, index, rotate }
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
      lazyThumb(thumb, p.src, p.index + 1, 170);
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
          h('button', { class: 'icon-btn danger', title: 'Borrar', 'aria-label': 'Borrar página', onClick: () => change(() => (pages = pages.filter((x) => x.id !== p.id))) }, icon('borrar')),
        ),
      );
      cards.set(p.id, el);
      return el;
    }

    const undoBtn = h('button', { class: 'btn btn-soft', onClick: () => { if (history.length) { pages = history.pop(); draw(); toast('Cambio deshecho'); } } }, icon('deshacer'), 'Deshacer');
    const rotAll = h('button', { class: 'btn btn-soft', onClick: () => change(() => pages.forEach((p) => (p.rotate = (p.rotate + 90) % 360))) }, icon('girar'), 'Girar todas');
    const more = addMoreButton({ accept: 'application/pdf,.pdf', label: 'Agregar páginas de otro PDF', filter: isPdf, onFiles: add });

    const zone = dropZone({
      accept: 'application/pdf,.pdf',
      multiple: false,
      title: 'Elige el PDF que quieres ordenar',
      hint: 'Después vas a ver todas sus páginas y podrás moverlas, girarlas o borrarlas.',
      filter: isPdf,
      onFiles: add,
    });
    const work = h(
      'section',
      { class: 'work' },
      tip('mano', 'Arrastra una página para moverla. Usa ', icon('girar', 'inline'), ' para girarla y ', icon('borrar', 'inline'), ' para borrarla.'),
      h('div', { class: 'toolbar' }, undoBtn, rotAll, more),
      grid,
    );
    bindDrop(work, (fl) => add([...fl].filter(isPdf)));

    async function go() {
      const bytes = await runJob('Guardando tu PDF…', (b) => buildPdf(pages, (d, t) => b.progress(d, t)));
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
