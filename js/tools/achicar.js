// Achicar el peso de un PDF. Dos formas:
//  - "imagenes" (recomendado): recomprime solo las fotos de adentro; el texto queda nítido.
//  - "paginas": convierte cada página en una foto liviana (para escaneos; el texto pierde nitidez).
// Antes de achicar muestra cuánto pesaría con cada nivel, y al final se descarga solo si conviene.
import { h, icon, plural, baseName, formatSize, nextFrame } from '../util.js';
import { openPdf, lazyThumb, renderPage, pageSize, pdfBlob, canvasToBlob, libDoc } from '../pdf.js';
import { dropZone, runJob, finish, choice, showError, modal, hooks } from '../ui.js';
import { estimate, compressImages } from '../compress.js';

const PAGE_LEVELS = {
  poco: { dpi: 150, q: 0.8 },
  medio: { dpi: 110, q: 0.62 },
  mucho: { dpi: 80, q: 0.45 },
};

/** Estimación del modo "páginas": prueba con 1 o 2 páginas y multiplica. */
async function estimatePages(src) {
  const sample = [...new Set([1, Math.ceil(src.numPages / 2)])];
  const res = { poco: 0, medio: 0, mucho: 0 };
  for (const p of sample) {
    const base = await renderPage(src, p, { scale: PAGE_LEVELS.poco.dpi / 72, maxPixels: 12e6 });
    for (const l in PAGE_LEVELS) {
      const k = PAGE_LEVELS[l].dpi / PAGE_LEVELS.poco.dpi;
      const c = document.createElement('canvas');
      c.width = Math.round(base.width * k);
      c.height = Math.round(base.height * k);
      c.getContext('2d').drawImage(base, 0, 0, c.width, c.height);
      res[l] += (await canvasToBlob(c, 'image/jpeg', PAGE_LEVELS[l].q)).size;
    }
    await nextFrame();
  }
  for (const l in res) res[l] = (res[l] / sample.length) * src.numPages + 2000 + src.numPages * 400;
  return res;
}

export default {
  id: 'achicar',
  title: 'Achicar PDF',
  desc: 'Que pese menos para enviarlo',
  icon: 'achicar',
  color: '#0b8fc4',
  accepts: 'pdf',

  render(shell, ctx) {
    let src = null;
    let mode = 'imagenes';
    let level = 'medio';
    const est = { imagenes: undefined, paginas: undefined }; // undefined = sin calcular, null = no hay fotos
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
      est.imagenes = est.paginas = undefined;
      mode = 'imagenes';
      draw();
      computeEstimate();
    }

    async function computeEstimate() {
      const m = mode;
      const s = src;
      if (est[m] !== undefined) return;
      try {
        const r = m === 'imagenes' ? await estimate(await libDoc(s), s.size) : await estimatePages(s);
        if (src !== s) return; // cambiaron de PDF mientras se calculaba
        est[m] = r;
      } catch (e) {
        console.error(e);
        est[m] = 'error';
      }
      if (src) draw();
    }

    async function go() {
      let bytes;
      if (mode === 'imagenes') {
        bytes = await runJob('Achicando las fotos del PDF…', async (b) => {
          const lib = await libDoc(src, { fresh: true });
          await compressImages(lib, level, (d, t) => b.progress(d, t, `Foto ${d + 1} de ${t}`));
          b.progress(1, 1, 'Guardando…');
          return lib.save({ useObjectStreams: true });
        });
      } else {
        const { dpi, q } = PAGE_LEVELS[level];
        bytes = await runJob('Achicando tu PDF…', async (b) => {
          const out = await PDFLib.PDFDocument.create();
          for (let i = 1; i <= src.numPages; i++) {
            b.progress(i - 1, src.numPages, `Página ${i} de ${src.numPages}`);
            const size = await pageSize(src, i);
            const canvas = await renderPage(src, i, { scale: dpi / 72, maxPixels: 12e6 });
            const jpg = await canvasToBlob(canvas, 'image/jpeg', q);
            const emb = await out.embedJpg(new Uint8Array(await jpg.arrayBuffer()));
            out.addPage([size.width, size.height]).drawImage(emb, { x: 0, y: 0, width: size.width, height: size.height });
            canvas.width = canvas.height = 0;
            await nextFrame();
          }
          b.progress(1, 1, 'Guardando…');
          out.setProducer('PDF Fácil');
          return out.save();
        });
      }
      if (!bytes) return;

      const saved = 1 - bytes.length / src.size;
      if (saved < 0.05) {
        const m = modal(
          h(
            'div',
            { class: 'result' },
            h('div', { class: 'result-icon warn' }, icon('aviso')),
            h('h2', {}, 'No se pudo achicar más'),
            h('p', {}, `Pesa ${formatSize(src.size)} y con esta opción quedaría casi igual. No descargamos nada.`),
            h('p', { class: 'small muted' }, mode === 'imagenes' ? 'Prueba con "Al máximo" o con "Toda la página como foto".' : 'Prueba con "Al máximo".'),
            h('button', { class: 'btn btn-primary btn-lg', onClick: () => m.close() }, 'Entendido'),
          ),
        );
        return;
      }
      const blob = pdfBlob(bytes);
      const name = `${baseName(src.name)} (achicado).pdf`;
      const compare = () =>
        h(
          'div',
          { class: 'compare' },
          h('div', {}, h('small', {}, 'Antes'), h('strong', {}, formatSize(src.size))),
          h('span', { class: 'compare-arrow' }, '→'),
          h('div', { class: 'compare-new' }, h('small', {}, 'Ahora'), h('strong', {}, formatSize(bytes.length))),
          h('span', { class: 'compare-pct' }, `${Math.round(saved * 100)}% menos`),
        );
      // Se muestra el resultado y la persona decide si descargarlo.
      const m = modal(
        h(
          'div',
          { class: 'result' },
          h('div', { class: 'result-icon ok' }, icon('check')),
          h('h2', {}, 'Así quedó'),
          compare(),
          h(
            'div',
            { class: 'result-actions' },
            h('button', { class: 'btn btn-soft', onClick: () => m.close() }, 'Probar otra opción'),
            h(
              'button',
              {
                class: 'btn btn-primary btn-lg',
                onClick: () => {
                  m.close();
                  shell.setStep(3);
                  finish({ blob, name, extra: compare(), onMore: () => shell.setStep(2), onMenu: ctx.goMenu });
                },
              },
              icon('descargar'),
              hooks.recipe && !hooks.recipe.last ? 'Quedó bien, seguir' : 'Descargar',
            ),
          ),
        ),
      );
    }

    const zone = dropZone({
      accept: 'application/pdf,.pdf',
      multiple: false,
      title: 'Elige el PDF que quieres achicar',
      hint: 'Sirve sobre todo para PDF con fotos o escaneados.',
      filter: isPdf,
      onFiles: open,
    });

    const estLabel = (l) => {
      const e = est[mode];
      if (e === undefined) return h('span', { class: 'est calc' }, 'calculando…');
      if (e === null || e === 'error') return null;
      const v = e[l];
      if (v >= src.size * 0.95) return h('span', { class: 'est none' }, 'casi igual');
      return h('span', { class: 'est' }, `≈ ${formatSize(v)}`);
    };

    function draw() {
      if (!src) {
        shell.setStep(1);
        shell.main.replaceChildren(zone);
        shell.setActions();
        return;
      }
      shell.setStep(2);
      // La miniatura se crea una sola vez por PDF (draw se repite al llegar las estimaciones).
      if (src._thumb === undefined) {
        src._thumb = h('div', { class: 'thumb' });
        lazyThumb(src._thumb, src, 1, 200);
      }
      const thumb = src._thumb;
      const noImages = mode === 'imagenes' && est.imagenes === null;
      const levels = choice(
        [
          { value: 'poco', label: 'Un poco', desc: mode === 'imagenes' ? 'Las fotos se ven igual' : 'Se ve casi igual que el original' },
          { value: 'medio', label: 'Bastante (recomendado)', desc: 'Buen equilibrio entre peso y calidad' },
          { value: 'mucho', label: 'Al máximo', desc: mode === 'imagenes' ? 'Fotos más livianas, algo menos nítidas' : 'Lo más liviano; se verá más borroso' },
        ],
        level,
        (v) => (level = v),
        { className: 'vertical' },
      );
      // Agrega el peso estimado a cada opción
      levels.querySelectorAll('.choice-opt').forEach((el, i) => {
        const lab = estLabel(['poco', 'medio', 'mucho'][i]);
        if (lab) el.append(lab);
      });
      shell.main.replaceChildren(
        h(
          'section',
          { class: 'work narrow' },
          h(
            'div',
            { class: 'file-summary' },
            h('div', { class: 'thumb-wrap' }, thumb),
            h(
              'div',
              {},
              h('p', { class: 'file-name' }, src.name),
              h('p', { class: 'file-size' }, formatSize(src.size)),
              h('p', { class: 'muted' }, plural(src.numPages, 'página', 'páginas')),
              h('button', { class: 'btn btn-ghost', onClick: () => { src = null; draw(); } }, 'Usar otro PDF'),
            ),
          ),
          h('h3', {}, '¿Cómo lo achico?'),
          choice(
            [
              { value: 'imagenes', label: 'Achicar solo las fotos (recomendado)', desc: 'El texto queda nítido y se puede copiar.' },
              { value: 'paginas', label: 'Toda la página como foto', desc: 'Para escaneos. El texto se ve menos nítido y no se puede copiar.' },
            ],
            mode,
            (v) => {
              mode = v;
              draw();
              computeEstimate();
            },
            { className: 'vertical' },
          ),
          noImages
            ? h('div', { class: 'notice' }, icon('aviso'), h('p', {}, h('strong', {}, 'Este PDF casi no tiene fotos que achicar. '), 'Si es un escaneo, prueba con "Toda la página como foto".'))
            : [h('h3', {}, '¿Cuánto?'), levels, h('p', { class: 'muted small' }, 'Los pesos son aproximados. Al terminar ves el resultado y decides si lo descargas.')],
          mode === 'paginas' &&
            h('div', { class: 'notice' }, icon('aviso'), h('p', {}, h('strong', {}, 'Ojo: '), 'cada página queda como una foto. El texto ya no se podrá copiar ni buscar. Tu archivo original no cambia.')),
        ),
      );
      shell.setActions(h('button', { class: 'btn btn-primary btn-lg', disabled: noImages, onClick: go }, icon('achicar'), 'Achicar'));
    }

    draw();
    if (ctx.initialFiles?.length) open(ctx.initialFiles);
  },
};
