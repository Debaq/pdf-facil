// Convertir cada página de un PDF en una imagen.
import { h, icon, plural, baseName, download } from '../util.js';
import { openPdf, lazyThumb, renderPage, canvasToBlob } from '../pdf.js';
import { dropZone, runJob, finish, tip, choice, showError } from '../ui.js';

export default {
  id: 'pdfafoto',
  title: 'PDF a fotos',
  desc: 'Cada página como una imagen',
  icon: 'pdfafoto',
  color: '#d6407e',
  accepts: 'pdf',

  render(shell, ctx) {
    let src = null;
    let format = 'jpg';
    let quality = 'normal';
    const isPdf = (f) => /\.pdf$/i.test(f.name) || f.type === 'application/pdf';

    const grid = h('div', { class: 'page-grid' });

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
      grid.replaceChildren(
        ...Array.from({ length: src.numPages }, (_, i) => {
          const thumb = h('div', { class: 'thumb' });
          lazyThumb(thumb, src, i + 1, 170);
          return h(
            'div',
            { class: 'page-card' },
            h('div', { class: 'thumb-wrap' }, thumb),
            h('p', { class: 'page-label' }, `Página ${i + 1}`),
            h('div', { class: 'page-tools' }, h('button', { class: 'btn btn-soft btn-sm', onClick: () => one(i) }, icon('descargar'), 'Solo esta')),
          );
        }),
      );
      draw();
    }

    const ext = () => (format === 'png' ? 'png' : 'jpg');
    const fileName = (i) => `${baseName(src.name)} - página ${String(i + 1).padStart(String(src.numPages).length, '0')}.${ext()}`;

    async function renderImage(i) {
      const dpi = quality === 'alta' ? 300 : 150;
      const canvas = await renderPage(src, i + 1, { scale: dpi / 72, maxPixels: 30e6 });
      return format === 'png' ? canvasToBlob(canvas, 'image/png') : canvasToBlob(canvas, 'image/jpeg', 0.9);
    }

    async function one(i) {
      const blob = await runJob(`Convirtiendo la página ${i + 1}…`, () => renderImage(i));
      if (blob) download(blob, fileName(i));
    }

    async function all() {
      if (src.numPages === 1) {
        const blob = await runJob('Convirtiendo…', () => renderImage(0));
        if (!blob) return;
        shell.setStep(3);
        finish({ blob, name: fileName(0), onMore: () => shell.setStep(2), onMenu: ctx.goMenu });
        return;
      }
      const zipBlob = await runJob('Convirtiendo páginas…', async (b) => {
        const zip = new JSZip();
        for (let i = 0; i < src.numPages; i++) {
          b.progress(i, src.numPages, `Página ${i + 1} de ${src.numPages}`);
          zip.file(fileName(i), await renderImage(i));
        }
        b.progress(1, 1, 'Juntando todo en un .zip…');
        return zip.generateAsync({ type: 'blob' });
      });
      if (!zipBlob) return;
      shell.setStep(3);
      finish({
        blob: zipBlob,
        name: `${baseName(src.name)} (imágenes).zip`,
        extra: h('p', { class: 'small' }, `Dentro del .zip hay ${src.numPages} imágenes. Haz doble clic en el .zip para abrirlo.`),
        onMore: () => shell.setStep(2),
        onMenu: ctx.goMenu,
      });
    }

    const zone = dropZone({
      accept: 'application/pdf,.pdf',
      multiple: false,
      title: 'Elige el PDF que quieres convertir en fotos',
      filter: isPdf,
      onFiles: open,
    });
    const work = h(
      'section',
      { class: 'work' },
      h(
        'div',
        { class: 'options' },
        h('div', { class: 'option-group' }, h('h3', {}, 'Tipo de imagen'), choice(
          [
            { value: 'jpg', label: 'JPG', desc: 'Más liviana, ideal para enviar' },
            { value: 'png', label: 'PNG', desc: 'Más nítida, pesa más' },
          ],
          format,
          (v) => (format = v),
        )),
        h('div', { class: 'option-group' }, h('h3', {}, 'Calidad'), choice(
          [
            { value: 'normal', label: 'Normal', desc: 'Para ver en pantalla' },
            { value: 'alta', label: 'Alta', desc: 'Para imprimir' },
          ],
          quality,
          (v) => (quality = v),
        )),
      ),
      h('div', { class: 'toolbar' }, tip('mano', 'Puedes bajar todas juntas o solo una página con "Solo esta".'), h('span', { class: 'spacer' }), h('button', { class: 'btn btn-ghost', onClick: () => { src = null; draw(); } }, 'Usar otro PDF')),
      grid,
    );

    function draw() {
      if (!src) {
        shell.setStep(1);
        shell.main.replaceChildren(zone);
        shell.setActions();
        return;
      }
      shell.setStep(2);
      if (shell.main.firstChild !== work) shell.main.replaceChildren(work);
      shell.setActions(
        h('p', { class: 'action-info' }, plural(src.numPages, 'página', 'páginas')),
        h('button', { class: 'btn btn-primary btn-lg', onClick: all }, icon('descargar'), src.numPages === 1 ? 'Descargar la imagen' : `Descargar las ${src.numPages} imágenes`),
      );
    }

    draw();
    if (ctx.initialFiles?.length) open(ctx.initialFiles);
  },
};
