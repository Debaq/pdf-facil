// Achicar el peso de un PDF. Dos formas:
//  - "imagenes" (recomendado): recomprime solo las fotos de adentro; el texto queda nítido.
//  - "paginas": convierte cada página en una foto liviana (para escaneos; el texto pierde nitidez).
// Antes de achicar muestra cuánto pesaría con cada nivel, y al final se descarga solo si conviene.
import { h, icon, plural, baseName, formatSize, nextFrame } from '../util.js';
import { openPdf, lazyThumb, renderPage, pageSize, pdfBlob, canvasToBlob, libDoc } from '../pdf.js';
import { dropZone, runJob, finish, choice, showError, modal, hooks } from '../ui.js';
import { estimate, compressImages, IMG_LADDER, searchLadder } from '../compress.js';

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

const PAGE_LADDER = [
  { dpi: 200, q: 0.85 },
  { dpi: 160, q: 0.78 },
  { dpi: 130, q: 0.7 },
  { dpi: 105, q: 0.6 },
  { dpi: 85, q: 0.5 },
  { dpi: 70, q: 0.42 },
  { dpi: 55, q: 0.34 },
];

async function buildImages(src, step, onP) {
  const lib = await libDoc(src, { fresh: true });
  await compressImages(lib, IMG_LADDER[step], (d, t) => onP(d / t, `Foto ${d + 1} de ${t}`));
  return lib.save({ useObjectStreams: true });
}

async function buildPages(src, step, onP) {
  const { dpi, q } = PAGE_LADDER[step];
  const out = await PDFLib.PDFDocument.create();
  for (let i = 1; i <= src.numPages; i++) {
    onP((i - 1) / src.numPages, `Página ${i} de ${src.numPages}`);
    const size = await pageSize(src, i);
    const canvas = await renderPage(src, i, { scale: dpi / 72, maxPixels: 12e6 });
    const jpg = await canvasToBlob(canvas, 'image/jpeg', q);
    const emb = await out.embedJpg(new Uint8Array(await jpg.arrayBuffer()));
    out.addPage([size.width, size.height]).drawImage(emb, { x: 0, y: 0, width: size.width, height: size.height });
    canvas.width = canvas.height = 0;
    await nextFrame();
  }
  out.setProducer('PDF Fácil');
  return out.save();
}

/** Achica las fotos de `src` con un nivel ('poco' | 'medio' | 'mucho'). Devuelve los bytes. */
export async function achicarImagenes(src, level, onProgress) {
  const lib = await libDoc(src, { fresh: true });
  await compressImages(lib, level, (d, t) => onProgress?.(d, t, `Foto ${d + 1} de ${t}`));
  onProgress?.(1, 1, 'Guardando…');
  return lib.save({ useObjectStreams: true });
}

/** Convierte cada página de `src` en una foto liviana ('poco' | 'medio' | 'mucho'). Devuelve los bytes. */
export async function achicarPaginas(src, level, onProgress) {
  const { dpi, q } = PAGE_LEVELS[level];
  const out = await PDFLib.PDFDocument.create();
  for (let i = 1; i <= src.numPages; i++) {
    onProgress?.(i - 1, src.numPages, `Página ${i} de ${src.numPages}`);
    const size = await pageSize(src, i);
    const canvas = await renderPage(src, i, { scale: dpi / 72, maxPixels: 12e6 });
    const jpg = await canvasToBlob(canvas, 'image/jpeg', q);
    const emb = await out.embedJpg(new Uint8Array(await jpg.arrayBuffer()));
    out.addPage([size.width, size.height]).drawImage(emb, { x: 0, y: 0, width: size.width, height: size.height });
    canvas.width = canvas.height = 0;
    await nextFrame();
  }
  onProgress?.(1, 1, 'Guardando…');
  out.setProducer('PDF Fácil');
  return out.save();
}

/** Prueba escalones hasta quedarse con el de mejor calidad que pesa <= limit. { ok, bytes (el mejor o el más chico) } */
async function searchTarget(src, kind, limit, b) {
  const ladder = kind === 'imagenes' ? IMG_LADDER : PAGE_LADDER;
  const build = kind === 'imagenes' ? buildImages : buildPages;
  const MAXT = 5;
  let tries = 0;
  const cache = {};
  const r = await searchLadder(ladder.length, limit, async (i) => {
    const bytes = await build(src, i, (f, msg) => b.progress(Math.min(tries + f, MAXT - 0.01), MAXT, `Probando… ${msg}`));
    cache[i] = bytes;
    tries++;
    b.progress(Math.min(tries, MAXT), MAXT, `Probando… ${formatSize(bytes.length)}`);
    return bytes.length;
  });
  if (r.index >= 0) return { ok: true, bytes: cache[r.index] };
  return { ok: false, bytes: cache[r.smallest] };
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
    let target = null; // MB elegidos para "que pese menos de…" (null = modo normal)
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
      if (mode === 'imagenes') bytes = await runJob('Achicando las fotos del PDF…', (b) => achicarImagenes(src, level, (d, t, msg) => b.progress(d, t, msg)));
      else bytes = await runJob('Achicando tu PDF…', (b) => achicarPaginas(src, level, (d, t, msg) => b.progress(d, t, msg)));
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
      present(bytes, null);
    }

    const okNote = (bytes, limit) =>
      h('p', { class: 'notice ok-note', 'data-target-ok': '1' }, icon('check'), ` Cumplido: pesa ${formatSize(bytes.length)}, menos de ${formatSize(limit)}.`);

    function info(title, kids, buttons, kind = 'warn') {
      const m = modal(h('div', { class: 'result' }, h('div', { class: `result-icon ${kind}` }, icon(kind === 'ok' ? 'check' : 'aviso')), h('h2', {}, title), ...kids, h('div', { class: 'result-actions' }, ...buttons(() => m.close()))));
      return m;
    }

    async function goTarget() {
      const limit = Math.round(target * 1024 * 1024);
      const lim = formatSize(limit);
      if (src.size <= limit) {
        info('Ya pesa menos', [h('p', {}, `Tu PDF pesa ${formatSize(src.size)}, que ya es menos de ${lim}. No hace falta achicarlo.`)], (close) => [h('button', { class: 'btn btn-primary btn-lg', onClick: close }, 'Entendido')]);
        return;
      }
      const r1 = await runJob('Probando…', (b) => searchTarget(src, 'imagenes', limit, b));
      if (!r1) return;
      if (r1.ok) return present(r1.bytes, okNote(r1.bytes, limit));
      const imgBytes = r1.bytes.length < src.size * 0.95 ? r1.bytes : null;
      const ask = (reachedMsg) =>
        info(
          `Solo con las fotos no llega a ${lim}`,
          [
            h('p', {}, reachedMsg),
            h('p', { class: 'small muted' }, 'Puedo probar convirtiendo cada página en una foto. Cabe en menos peso, pero el texto se verá menos nítido y no se podrá copiar.'),
          ],
          (close) => [
            h('button', { class: 'btn btn-primary btn-lg', 'data-act': 'paginas', onClick: () => { close(); tryPages(imgBytes); } }, 'Probar con toda la página como foto'),
            imgBytes && h('button', { class: 'btn btn-soft', 'data-act': 'quedar', onClick: () => { close(); present(imgBytes, noteFail(imgBytes, limit)); } }, `Quedarme con el más chico (${formatSize(imgBytes.length)})`),
            h('button', { class: 'btn btn-ghost', onClick: close }, 'Cancelar'),
          ],
        );
      ask(imgBytes ? `Lo más que se pudo achicar fue a ${formatSize(imgBytes.length)}.` : 'Este PDF casi no tiene fotos que achicar.');
    }

    const noteFail = (bytes, limit) =>
      h('p', { class: 'notice', 'data-target-fail': '1' }, icon('aviso'), ` No se logró bajar de ${formatSize(limit)}. Es lo más chico que se pudo: ${formatSize(bytes.length)}.`);

    async function tryPages(imgBytes) {
      const limit = Math.round(target * 1024 * 1024);
      const r2 = await runJob('Probando…', (b) => searchTarget(src, 'paginas', limit, b));
      if (!r2) return;
      if (r2.ok) return present(r2.bytes, okNote(r2.bytes, limit));
      let best = r2.bytes;
      if (imgBytes && imgBytes.length < best.length) best = imgBytes;
      if (best.length >= src.size * 0.95) {
        info('No se pudo llegar', [h('p', {}, `No hubo forma de dejarlo bajo ${formatSize(limit)}; este PDF ya es lo más liviano que se puede. Prueba con un límite más grande.`)], (close) => [h('button', { class: 'btn btn-primary btn-lg', onClick: close }, 'Entendido')]);
        return;
      }
      info(
        'No se pudo llegar a ese peso',
        [h('p', {}, `Lo más chico que logré fue ${formatSize(best.length)}, y tú pedías menos de ${formatSize(limit)}.`)],
        (close) => [
          h('button', { class: 'btn btn-primary btn-lg', 'data-act': 'quedar', onClick: () => { close(); present(best, noteFail(best, limit)); } }, `Ver el más chico (${formatSize(best.length)})`),
          h('button', { class: 'btn btn-ghost', onClick: close }, 'Cancelar'),
        ],
      );
    }

    function present(bytes, note) {
      const saved = 1 - bytes.length / src.size;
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
          note,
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

    function targetBox() {
      const chips = [1, 2, 5, 10].map((mb) =>
        h('button', { class: 'chip', type: 'button', 'data-mb': mb, 'aria-pressed': String(target === mb), onClick: () => { target = target === mb ? null : mb; draw(); } }, `${mb} MB`),
      );
      const custom = h('input', {
        class: 'input', type: 'number', min: '0.1', step: '0.1', inputmode: 'decimal', placeholder: 'Otro (MB)', 'aria-label': 'Peso máximo en MB',
        value: target != null && ![1, 2, 5, 10].includes(target) ? String(target) : '',
        onInput: (e) => {
          const v = parseFloat(String(e.target.value).replace(',', '.'));
          target = v > 0 ? v : null;
          document.querySelectorAll('.target-chips .chip').forEach((c) => c.setAttribute('aria-pressed', String(Number(c.dataset.mb) === target)));
          const bt = document.querySelector('.achicar-go');
          if (bt) bt.disabled = target == null && noImagesNow();
          document.querySelector('.normal-only').hidden = target != null;
          document.querySelector('.target-only').hidden = target == null;
        },
      });
      return h('div', { class: 'target-box' }, h('strong', {}, 'O que pese menos de…'), h('div', { class: 'target-chips' }, ...chips, custom));
    }
    const noImagesNow = () => mode === 'imagenes' && est.imagenes === null;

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
          targetBox(),
          h('p', { class: 'muted small target-only', hidden: target == null }, 'Probaré varios niveles y me quedo con la mejor calidad que cumpla el peso pedido. Primero solo las fotos; si no alcanza, te lo aviso.'),
          h('div', { class: 'normal-only', hidden: target != null },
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
        ),
      );
      shell.setActions(h('button', { class: 'btn btn-primary btn-lg achicar-go', disabled: target == null && noImages, onClick: () => (target != null ? goTarget() : go()) }, icon('achicar'), 'Achicar'));
    }

    draw();
    if (ctx.initialFiles?.length) open(ctx.initialFiles);
  },
};
