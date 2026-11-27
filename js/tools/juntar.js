// Juntar varios PDF en uno.
import { h, icon, plural, formatSize, newId, toast } from '../util.js';
import { openPdf, lazyThumb, buildPdf, pdfBlob } from '../pdf.js';
import { dropZone, addMoreButton, runJob, finish, makeSortable, tip, bindDrop, showError } from '../ui.js';

export default {
  id: 'juntar',
  title: 'Juntar PDF',
  desc: 'Varios PDF en uno solo',
  icon: 'juntar',
  color: '#3b6fe0',
  accepts: 'pdf',

  render(shell, ctx) {
    let items = []; // { id, src }
    const isPdf = (f) => /\.pdf$/i.test(f.name) || f.type === 'application/pdf';

    async function add(files) {
      await runJob('Abriendo archivos…', async (b) => {
        let i = 0;
        for (const f of files) {
          b.progress(i++, files.length, f.name);
          try {
            items.push({ id: newId(), src: await openPdf(f) });
          } catch (e) {
            showError(e);
          }
        }
      });
      draw();
    }

    const list = h('div', { class: 'file-list' });
    makeSortable(list, (order) => {
      items = order.map((id) => items.find((it) => it.id === id));
      draw();
    });

    function card(it, n) {
      const thumb = h('div', { class: 'thumb' });
      lazyThumb(thumb, it.src, 1, 180);
      return h(
        'div',
        { class: 'file-card sortable-item', 'data-id': it.id },
        h('span', { class: 'order-badge' }, String(n)),
        h(
          'button',
          {
            class: 'icon-btn danger no-drag corner',
            title: 'Quitar este PDF',
            'aria-label': `Quitar ${it.src.name}`,
            onClick: () => {
              items = items.filter((x) => x !== it);
              draw();
            },
          },
          icon('cerrar'),
        ),
        thumb,
        h('p', { class: 'file-name', title: it.src.name }, it.src.name),
        h('p', { class: 'file-meta' }, `${plural(it.src.numPages, 'página', 'páginas')} · ${formatSize(it.src.size)}`),
      );
    }

    const more = addMoreButton({ accept: 'application/pdf,.pdf', label: 'Agregar otro PDF', filter: isPdf, onFiles: add });
    const zone = dropZone({
      accept: 'application/pdf,.pdf',
      title: 'Elige los PDF que quieres juntar',
      hint: 'Puedes elegir varios a la vez: mantén apretada la tecla Ctrl mientras haces clic.',
      filter: isPdf,
      onFiles: add,
    });
    const work = h(
      'section',
      { class: 'work' },
      tip('mano', 'Arrastra las tarjetas para cambiar el orden. ', h('strong', {}, 'El número 1 va primero.')),
      list,
      h('div', { class: 'row' }, more),
    );
    bindDrop(work, (fl) => add([...fl].filter(isPdf)));

    async function go() {
      const refs = items.flatMap((it) => Array.from({ length: it.src.numPages }, (_, i) => ({ src: it.src, index: i })));
      const bytes = await runJob('Juntando tus PDF…', (b) => buildPdf(refs, (d, t) => b.progress(d, t)));
      if (!bytes) return;
      shell.setStep(3);
      finish({ blob: pdfBlob(bytes), name: 'PDF juntado.pdf', onMore: () => shell.setStep(2), onMenu: ctx.goMenu });
    }

    function draw() {
      if (!items.length) {
        shell.setStep(1);
        shell.main.replaceChildren(zone);
        shell.setActions();
        return;
      }
      shell.setStep(2);
      list.replaceChildren(...items.map((it, i) => card(it, i + 1)));
      shell.main.replaceChildren(work);
      const pages = items.reduce((s, it) => s + it.src.numPages, 0);
      shell.setActions(
        h('p', { class: 'action-info' }, `${plural(items.length, 'PDF', 'PDF')} · ${plural(pages, 'página', 'páginas')} en total`),
        items.length < 2
          ? h('button', { class: 'btn btn-primary btn-lg', disabled: true }, 'Agrega al menos 2 PDF')
          : h('button', { class: 'btn btn-primary btn-lg', onClick: go }, icon('juntar'), `Juntar y descargar`),
      );
    }

    draw();
    if (ctx.initialFiles?.length) add(ctx.initialFiles);
    else if (ctx.initialFiles) toast('Ese archivo no sirve para esta herramienta.', 'error');
  },
};
