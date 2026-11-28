// Partir un PDF en varias partes de páginas seguidas, de tres formas:
// - por peso (para enviarlas por correo): el peso se mide de verdad, se arma el PDF y se mira cuánto pesa;
// - cada cierta cantidad de páginas;
// - por capítulos, según el índice (marcadores) del PDF.
import { h, icon, plural, baseName, formatSize, nextFrame, UserError } from '../util.js';
import { openPdf, lazyThumb, libDoc } from '../pdf.js';
import { dropZone, runJob, finish, choice, showError, tip } from '../ui.js';

const MB = 1024 * 1024;

/** Arma un PDF con las páginas [from, to] (desde 0, inclusive) y devuelve sus bytes. */
async function build(lib, from, to) {
  const out = await PDFLib.PDFDocument.create();
  const idx = [];
  for (let i = from; i <= to; i++) idx.push(i);
  const pages = await out.copyPages(lib, idx);
  pages.forEach((p) => out.addPage(p));
  out.setProducer('PDF Fácil');
  out.setCreator('PDF Fácil');
  return out.save();
}

/**
 * Parte el documento en trozos de páginas seguidas, cada uno de peso <= max.
 * Para cada trozo busca cuántas páginas caben: parte de una estimación (peso medio por página),
 * sube al doble mientras quepa y luego afina a la mitad. Son pocas pruebas por trozo.
 */
async function split(lib, total, srcSize, max, onProgress) {
  const parts = [];
  const avg = srcSize / total;
  let s = 0;
  while (s < total) {
    onProgress(s, total);
    const n = total - s;
    let lo = 0; // páginas que se sabe que caben
    let hi = n + 1; // páginas que se sabe que no caben
    let loBytes = null;
    let oneBytes = null; // la página sola, por si no cabe ni ella
    let probe = Math.min(n, Math.max(1, Math.floor(max / avg)));
    while (hi - lo > 1) {
      const bytes = await build(lib, s, s + probe - 1);
      if (bytes.length <= max) {
        lo = probe;
        loBytes = bytes;
      } else {
        hi = probe;
        if (probe === 1) oneBytes = bytes;
      }
      probe = hi === n + 1 ? Math.min(n, lo * 2) : Math.floor((lo + hi) / 2);
      await nextFrame();
    }
    if (lo === 0) parts.push({ from: s, to: s, bytes: oneBytes, tooBig: true });
    else parts.push({ from: s, to: s + lo - 1, bytes: loBytes, tooBig: false });
    s += Math.max(lo, 1);
  }
  onProgress(total, total);
  return parts;
}

export default {
  id: 'partir',
  title: 'Partir PDF',
  desc: 'En partes por peso (para el correo), cada N páginas o por capítulos',
  icon: 'partir',
  color: '#65a30d',
  accepts: 'pdf',

  render(shell, ctx) {
    let src = null;
    let mode = 'peso'; // 'peso' | 'paginas' | 'indice'
    let every = 2; // páginas por parte en el modo 'paginas'
    let chapters = null; // [{ title, from }] del índice, o [] si no tiene
    let sizeSel = '10';
    let custom = '15';
    let parts = null; // null = aún no se calculan
    let maxUsed = 0;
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
      parts = null;
      chapters = await readChapters(s).catch(() => []);
      if (mode === 'indice' && !chapters.length) mode = 'peso';
      draw();
    }

    /** Capítulos del índice (primer nivel): título y página donde empieza (desde 0), en orden y sin repetidos. */
    async function readChapters(s) {
      const outline = (await s.doc.getOutline()) || [];
      const out = [];
      for (const it of outline) {
        let dest = it.dest;
        if (typeof dest === 'string') dest = await s.doc.getDestination(dest);
        if (!Array.isArray(dest) || dest[0] == null) continue;
        const from = typeof dest[0] === 'number' ? dest[0] : await s.doc.getPageIndex(dest[0]);
        if (from >= 0 && from < s.numPages) out.push({ title: (it.title || '').trim() || 'Sin título', from });
      }
      out.sort((a, b) => a.from - b.from);
      return out.filter((c, i) => i === 0 || c.from !== out[i - 1].from);
    }

    /** Rangos [from, to] según el modo por páginas o por índice. */
    function plannedRanges() {
      const n = src.numPages;
      if (mode === 'paginas') {
        const r = [];
        for (let a = 0; a < n; a += every) r.push({ from: a, to: Math.min(n, a + every) - 1 });
        return r;
      }
      const r = [];
      if (chapters[0].from > 0) r.push({ from: 0, to: chapters[0].from - 1, title: 'Inicio' });
      chapters.forEach((c, i) => r.push({ from: c.from, to: (chapters[i + 1]?.from ?? n) - 1, title: c.title }));
      return r;
    }

    const maxBytes = () => {
      if (sizeSel !== 'otro') return Number(sizeSel) * MB;
      const v = parseFloat(String(custom).replace(',', '.'));
      return Number.isFinite(v) && v >= 0.5 ? Math.floor(v * MB) : 0;
    };

    async function calculate() {
      if (mode !== 'peso') {
        const ranges = plannedRanges();
        const res = await runJob('Armando las partes…', async (b) => {
          const lib = await libDoc(src);
          const out = [];
          for (let i = 0; i < ranges.length; i++) {
            b.progress(i, ranges.length, `Parte ${i + 1} de ${ranges.length}`);
            out.push({ ...ranges[i], bytes: await build(lib, ranges[i].from, ranges[i].to), tooBig: false });
            await nextFrame();
          }
          return out;
        });
        if (!res) return;
        parts = res;
        draw();
        shell.main.querySelector('.parts-holder')?.scrollIntoView({ block: 'start', behavior: 'smooth' });
        return;
      }
      const max = maxBytes();
      if (!max) return showError(new UserError('Escribe un número de MB válido (por ejemplo 10).'));
      const res = await runJob('Calculando las partes…', async (b) => {
        if (src.size <= max) return [{ from: 0, to: src.numPages - 1, bytes: null, tooBig: false, whole: true }];
        const lib = await libDoc(src);
        return split(lib, src.numPages, src.size, max, (d, t) => b.progress(d, t, `Revisando la página ${Math.min(d + 1, t)} de ${t}`));
      });
      if (!res) return;
      parts = res;
      maxUsed = max;
      draw();
      shell.main.querySelector('.parts-holder')?.scrollIntoView({ block: 'start', behavior: 'smooth' });
    }

    async function download() {
      const zipBlob = await runJob('Preparando el .zip…', async (b) => {
        const zip = new JSZip();
        const base = baseName(src.name);
        const pad = String(parts.length).length;
        parts.forEach((p, i) => {
          b.progress(i, parts.length);
          // Por capítulos, el nombre lleva el título (sin caracteres que los sistemas no aceptan en nombres de archivo).
          const t = p.title && p.title.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60);
          zip.file(t ? `${base} - ${String(i + 1).padStart(pad, '0')} ${t}.pdf` : `${base} (parte ${i + 1} de ${parts.length}).pdf`, p.bytes);
        });
        return zip.generateAsync({ type: 'blob', compression: 'STORE' });
      });
      if (!zipBlob) return;
      shell.setStep(3);
      finish({
        blob: zipBlob,
        name: `${baseName(src.name)} (partes).zip`,
        extra: h('p', { class: 'small' }, `Dentro hay ${plural(parts.length, 'PDF', 'PDF')}, uno por parte. Descomprime el .zip y adjunta cada parte a un correo.`),
        onMore: () => shell.setStep(2),
        onMenu: ctx.goMenu,
      });
    }

    const zone = dropZone({
      accept: 'application/pdf,.pdf',
      multiple: false,
      title: 'Elige el PDF que quieres partir',
      hint: 'Por peso (cuando el correo no deja enviarlo), cada cierta cantidad de páginas o por capítulos.',
      filter: isPdf,
      onFiles: open,
    });

    function fileCard() {
      if (src._thumb === undefined) {
        src._thumb = h('div', { class: 'thumb' });
        lazyThumb(src._thumb, src, 1, 200);
      }
      return h(
        'div',
        { class: 'file-summary' },
        h('div', { class: 'thumb-wrap' }, src._thumb),
        h(
          'div',
          {},
          h('p', { class: 'file-name' }, src.name),
          h('p', { class: 'file-size' }, formatSize(src.size)),
          h('p', { class: 'muted' }, plural(src.numPages, 'página', 'páginas')),
          h('button', { class: 'btn btn-ghost', onClick: () => { src = null; parts = null; draw(); } }, 'Usar otro PDF'),
        ),
      );
    }

    function sizePicker() {
      const picker = choice(
        [
          { value: '5', label: '5 MB', desc: 'Para correos con límite bajo' },
          { value: '10', label: '10 MB (recomendado)', desc: 'Entra en casi todos los correos' },
          { value: '20', label: '20 MB', desc: '' },
          { value: '25', label: '25 MB', desc: 'El máximo de Gmail y Outlook' },
          { value: 'otro', label: 'Otro tamaño', desc: 'Tú eliges cuántos MB' },
        ],
        sizeSel,
        (v) => {
          sizeSel = v;
          parts = null;
          draw();
        },
        { className: 'vertical size-choice' },
      );
      const box = [picker];
      if (sizeSel === 'otro') {
        const input = h('input', { type: 'number', class: 'input', min: '0.5', step: '0.5', value: custom, 'aria-label': 'Tamaño máximo en MB' });
        input.addEventListener('input', () => {
          custom = input.value;
          if (parts) {
            // Cambió el número: las partes calculadas ya no valen (se actualiza sin redibujar para no perder el cursor).
            parts = null;
            shell.main.querySelector('.parts-holder')?.replaceChildren();
            setButtons();
          }
        });
        box.push(h('label', { class: 'custom-mb' }, 'Máximo por parte:', input, 'MB'));
      }
      return box;
    }

    function modePicker() {
      return choice(
        [
          { value: 'peso', label: 'Por peso', desc: 'Para enviarlo por correo' },
          { value: 'paginas', label: 'Cada cierta cantidad de páginas', desc: 'Por ejemplo, de a 2 páginas' },
          chapters?.length
            ? { value: 'indice', label: 'Por capítulos', desc: `Según el índice del PDF (${plural(chapters.length, 'capítulo', 'capítulos')})` }
            : null,
        ].filter(Boolean),
        mode,
        (v) => {
          mode = v;
          parts = null;
          draw();
        },
        { className: 'vertical size-choice' },
      );
    }

    function everyPicker() {
      const val = h('span', { class: 'stepper-val' }, String(every));
      const info = h('p', { class: 'muted' });
      const set = (v, init = false) => {
        every = Math.max(1, Math.min(src.numPages, v));
        val.textContent = String(every);
        const n = Math.ceil(src.numPages / every);
        info.textContent = `Quedan ${plural(n, 'parte', 'partes')}` + (src.numPages % every ? ` (la última con ${plural(src.numPages % every, 'página', 'páginas')})` : '') + '.';
        if (parts && !init) {
          parts = null;
          shell.main.querySelector('.parts-holder')?.replaceChildren();
          setButtons();
        }
      };
      set(every, true);
      return [
        h('div', { class: 'option-group row-between' }, h('h3', {}, 'Páginas por parte'),
          h('div', { class: 'stepper' }, h('button', { class: 'icon-btn', 'aria-label': 'Menos', onClick: () => set(every - 1) }, '−'), val, h('button', { class: 'icon-btn', 'aria-label': 'Más', onClick: () => set(every + 1) }, '+'))),
        info,
      ];
    }

    function partsView() {
      const many = parts.length > 1;
      if (!many && mode !== 'peso') {
        return h('div', { class: 'notice ok' }, icon('check'), h('p', {}, h('strong', {}, 'Queda en una sola parte. '), 'Elige menos páginas por parte para partirlo.'));
      }
      if (!many) {
        return h(
          'div',
          { class: 'notice ok' },
          icon('check'),
          h('p', {}, h('strong', {}, 'No hace falta partirlo. '), `Este PDF pesa ${formatSize(src.size)} y ya cabe en ${formatSize(maxUsed)}. Puedes enviarlo tal cual.`),
        );
      }
      const big = parts.filter((p) => p.tooBig);
      return [
        h('h3', {}, `Quedaría en ${plural(parts.length, 'parte', 'partes')}`),
        h(
          'ol',
          { class: 'parts-list' },
          parts.map((p, i) =>
            h(
              'li',
              { class: `part-row${p.tooBig ? ' too-big' : ''}` },
              h('span', { class: 'part-num' }, String(i + 1)),
              h(
                'span',
                { class: 'part-pages' },
                h('strong', {}, p.title ? `${i + 1}. ${p.title}` : `Parte ${i + 1}`),
                h('small', {}, p.from === p.to ? `página ${p.from + 1}` : `páginas ${p.from + 1} a ${p.to + 1}`),
              ),
              h('span', { class: 'part-size' }, formatSize(p.bytes.length)),
            ),
          ),
        ),
        big.length > 0 &&
          h(
            'div',
            { class: 'notice' },
            icon('aviso'),
            h(
              'p',
              {},
              h('strong', {}, big.length === 1 ? `La página ${big[0].from + 1} ya pesa más que ${formatSize(maxUsed)} ` : `${big.length} páginas pesan cada una más que ${formatSize(maxUsed)} `),
              `(${big.length === 1 ? formatSize(big[0].bytes.length) : big.map((p) => `la ${p.from + 1}: ${formatSize(p.bytes.length)}`).join(', ')}). No se puede partir una página, así que ${big.length === 1 ? 'queda' : 'quedan'} sola${big.length === 1 ? '' : 's'} y pasará${big.length === 1 ? '' : 'n'} del máximo. Prueba antes con "Achicar PDF" para que pese menos.`,
            ),
          ),
        tip('zip', 'Se descarga un solo archivo .zip con todas las partes adentro.'),
      ];
    }

    function draw() {
      if (!src) {
        shell.setStep(1);
        shell.main.replaceChildren(zone);
        shell.setActions();
        return;
      }
      shell.setStep(2);
      shell.main.replaceChildren(
        h(
          'section',
          { class: 'work narrow' },
          fileCard(),
          h('h3', {}, '¿Cómo lo quieres partir?'),
          modePicker(),
          ...(mode === 'peso' ? [h('h3', {}, '¿Cuánto puede pesar cada parte?'), ...sizePicker()] : mode === 'paginas' ? everyPicker() : [h('p', { class: 'muted' }, 'Cada capítulo del índice queda en su propio PDF, con el título en el nombre.')]),
          h('div', { class: 'parts-holder' }, parts && partsView()),
        ),
      );
      setButtons();
    }

    function setButtons() {
      if (!parts) {
        shell.setActions(h('button', { class: 'btn btn-primary btn-lg', onClick: calculate }, icon('partir'), 'Ver cómo quedaría'));
      } else if (parts.length > 1) {
        shell.setActions(h('button', { class: 'btn btn-primary btn-lg', onClick: download }, icon('descargar'), `Descargar .zip (${plural(parts.length, 'parte', 'partes')})`));
      } else {
        shell.setActions(h('button', { class: 'btn btn-soft btn-lg', onClick: ctx.goMenu }, 'Volver al menú'));
      }
    }

    draw();
    if (ctx.initialFiles?.length) open(ctx.initialFiles);
  },
};
