// Texto buscable (OCR): lee las letras de un PDF escaneado y agrega una capa de texto
// invisible, para poder buscar (Ctrl+F) y copiar. La página se ve igual que antes.
import { h, icon, baseName, plural, formatSize, UserError } from '../util.js';
import { openPdf, pdfBlob, libDoc, viewport1, renderPage, pageHasText, lazyThumb } from '../pdf.js';
import { dropZone, runJob, finish, showError } from '../ui.js';
import { toPdf } from '../viewer.js';

export const BASE = new URL('../../vendor/tesseract/', import.meta.url).href;
const DPI = 300;

let tessPromise;
export function loadTesseract() {
  tessPromise ??= new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = `${BASE}tesseract.min.js`;
    s.onload = () => resolve(window.Tesseract);
    s.onerror = () => {
      tessPromise = null;
      reject(new Error('tesseract'));
    };
    document.head.append(s);
  });
  return tessPromise;
}

/** Crea el lector de letras en español (logger recibe el progreso de tesseract). */
export async function createOcrWorker(logger) {
  const T = await loadTesseract();
  return T.createWorker('spa', 1, {
    workerPath: `${BASE}worker.min.js`,
    corePath: `${BASE}core/`,
    langPath: `${BASE}lang/`,
    workerBlobURL: false,
    gzip: true,
    logger,
  });
}

/** Agrega una línea de texto invisible que ocupa exactamente el recuadro dado. */
export function invisibleLine(page, fontKey, font, text, { x, y, width, size, angle }) {
  const natural = font.widthOfTextAtSize(text, size);
  if (natural <= 0) return;
  const L = PDFLib;
  const rad = (angle * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  page.pushOperators(
    L.pushGraphicsState(),
    L.beginText(),
    L.setFontAndSize(fontKey, size),
    L.setTextRenderingMode(L.TextRenderingMode.Invisible),
    L.setCharacterSqueeze(Math.max(10, Math.min(400, (width / natural) * 100))),
    L.setTextMatrix(cos, sin, -sin, cos, x, y),
    L.showText(font.encodeText(text)),
    L.endText(),
    L.popGraphicsState(),
  );
}

export function cleanText(font, s) {
  let out = '';
  for (const ch of s.replace(/\s+/g, ' ').trim()) {
    try {
      font.encodeText(ch);
      out += ch;
    } catch {
      out += ' ';
    }
  }
  return out.trim();
}

/**
 * Lee con OCR (español) solo las páginas indicadas y devuelve un Map página -> [{ text, box }]
 * (párrafos; box en puntos de la vista a escala 1). b = progreso de runJob.
 */
export async function ocrPages(src, pages, b) {
  let worker;
  try {
    b.progress(0, pages.length, 'Preparando el lector (la primera vez tarda un poco más)…');
    const cur = { i: 0, p: 0 };
    const T = await loadTesseract();
    worker = await T.createWorker('spa', 1, {
      workerPath: `${BASE}worker.min.js`,
      corePath: `${BASE}core/`,
      langPath: `${BASE}lang/`,
      workerBlobURL: false,
      gzip: true,
      logger: (m) => {
        if (m.status === 'recognizing text') b.progress(cur.i + m.progress, pages.length, `Página ${cur.p} (${cur.i + 1} de ${pages.length})…`);
      },
    });
    const result = new Map();
    for (let i = 0; i < pages.length; i++) {
      const p = pages[i];
      cur.i = i;
      cur.p = p;
      b.progress(i, pages.length, `Página ${p} (${i + 1} de ${pages.length})…`);
      const vp = await viewport1(src, p);
      const canvas = await renderPage(src, p, { scale: DPI / 72, maxPixels: 14e6 });
      const k = canvas.width / vp.width;
      const { data } = await worker.recognize(canvas, {}, { blocks: true });
      canvas.width = canvas.height = 0;
      const paras = [];
      for (const block of data.blocks || []) {
        for (const para of block.paragraphs) {
          const text = para.text.replace(/\s+/g, ' ').trim();
          if (!text || para.confidence < 30) continue;
          const bb = para.bbox;
          paras.push({ text, box: { x: bb.x0 / k, y: bb.y0 / k, w: (bb.x1 - bb.x0) / k, h: (bb.y1 - bb.y0) / k } });
        }
      }
      result.set(p, paras);
    }
    return result;
  } catch (e) {
    if (e instanceof UserError) throw e;
    console.error(e);
    throw new UserError('No se pudo cargar el lector de letras. La primera vez necesita internet para descargarlo.');
  } finally {
    worker?.terminate();
  }
}

export default {
  id: 'ocr',
  title: 'Texto buscable (OCR)',
  desc: 'Que un escaneo se pueda buscar y copiar',
  icon: 'ocr',
  color: '#a21caf',
  accepts: 'pdf',

  render(shell, ctx) {
    let src = null;
    let withText = []; // páginas que ya tienen texto
    const isPdf = (f) => /\.pdf$/i.test(f.name) || f.type === 'application/pdf';

    async function open(files) {
      const r = await runJob('Revisando el PDF…', async (b) => {
        try {
          const s = await openPdf(files[0]);
          const t = [];
          for (let p = 1; p <= s.numPages; p++) {
            b.progress(p - 1, s.numPages);
            if (await pageHasText(s, p)) t.push(p);
          }
          return { s, t };
        } catch (e) {
          showError(e);
          return null;
        }
      });
      if (!r) return;
      src = r.s;
      withText = r.t;
      draw();
    }

    async function go() {
      const todo = [];
      for (let p = 1; p <= src.numPages; p++) if (!withText.includes(p)) todo.push(p);
      let worker;
      const bytes = await runJob('Leyendo las letras…', async (b) => {
        b.progress(0, 1, 'Preparando el lector (la primera vez tarda un poco más)…');
        let T;
        try {
          T = await loadTesseract();
          worker = await T.createWorker('spa', 1, {
            workerPath: `${BASE}worker.min.js`,
            corePath: `${BASE}core/`,
            langPath: `${BASE}lang/`,
            workerBlobURL: false,
            gzip: true,
            logger: (m) => {
              if (m.status === 'recognizing text' && b.current) b.progress(b.current.i + m.progress, todo.length, `Página ${b.current.p} (${b.current.i + 1} de ${todo.length})…`);
            },
          });
        } catch (e) {
          console.error(e);
          throw new UserError('No se pudo cargar el lector de letras. La primera vez necesita internet para descargarlo.');
        }
        const out = await libDoc(src, { fresh: true });
        const font = await out.embedFont(PDFLib.StandardFonts.Helvetica);
        for (let i = 0; i < todo.length; i++) {
          const p = todo[i];
          b.current = { i, p };
          b.progress(i, todo.length, `Página ${p} (${i + 1} de ${todo.length})…`);
          const vp = await viewport1(src, p);
          const canvas = await renderPage(src, p, { scale: DPI / 72, maxPixels: 14e6 });
          const k = canvas.width / vp.width; // px de la imagen por punto
          const { data } = await worker.recognize(canvas, {}, { blocks: true });
          canvas.width = canvas.height = 0;
          const page = out.getPage(p - 1);
          const fontKey = page.node.newFontDictionary(font.name, font.ref);
          for (const block of data.blocks || []) {
            for (const para of block.paragraphs) {
              for (const line of para.lines) {
                const text = cleanText(font, line.text);
                if (!text || line.confidence < 30) continue;
                const bb = line.bbox;
                const hPx = bb.y1 - bb.y0;
                const size = Math.max(2, (hPx / k) * 0.8);
                const bl = line.baseline?.y0 ? (line.baseline.y0 + line.baseline.y1) / 2 : bb.y1 - hPx * 0.2;
                const a = toPdf(vp, bb.x0 / k, bl / k);
                invisibleLine(page, fontKey, font, text, { x: a.x, y: a.y, width: (bb.x1 - bb.x0) / k, size, angle: vp.rotation });
              }
            }
          }
        }
        b.progress(1, 1, 'Guardando…');
        return out.save();
      });
      worker?.terminate();
      if (!bytes) return;
      shell.setStep(3);
      finish({
        blob: pdfBlob(bytes),
        name: `${baseName(src.name)} (buscable).pdf`,
        extra: h('p', { class: 'small' }, 'Ábrelo y prueba buscar una palabra con Ctrl+F, o selecciona texto para copiarlo. Puede tener errores si el escaneo está borroso.'),
        onMore: () => shell.setStep(2),
        onMenu: ctx.goMenu,
      });
    }

    const zone = dropZone({
      accept: 'application/pdf,.pdf',
      multiple: false,
      title: 'Elige el PDF escaneado',
      hint: 'Sirve para documentos escaneados o fotos de hojas, en español.',
      filter: isPdf,
      onFiles: open,
    });

    function draw() {
      if (!src) {
        shell.setStep(1);
        shell.main.replaceChildren(zone);
        shell.setActions();
        return;
      }
      shell.setStep(2);
      const pending = src.numPages - withText.length;
      const thumb = h('div', { class: 'thumb' });
      lazyThumb(thumb, src, 1, 200);
      shell.main.replaceChildren(
        h(
          'section',
          { class: 'work narrow' },
          h(
            'div',
            { class: 'file-summary' },
            h('div', { class: 'thumb-wrap' }, thumb),
            h('div', {}, h('p', { class: 'file-name' }, src.name), h('p', { class: 'muted' }, `${plural(src.numPages, 'página', 'páginas')} · ${formatSize(src.size)}`),
              h('button', { class: 'btn btn-ghost', onClick: () => { src = null; draw(); } }, 'Usar otro PDF')),
          ),
          pending === 0
            ? h('div', { class: 'notice ok' }, icon('check'), h('p', {}, h('strong', {}, 'Este PDF ya tiene texto. '), 'Ya se puede buscar y copiar; no hace falta hacer nada.'))
            : h(
                'div',
                { class: 'ocr-info' },
                h('p', {}, `Voy a leer ${plural(pending, 'página', 'páginas')}.`, withText.length ? ` (${plural(withText.length, 'página ya tiene', 'páginas ya tienen')} texto y se ${withText.length === 1 ? 'deja' : 'dejan'} igual.)` : ''),
                h('p', { class: 'muted small' }, `Tarda unos segundos por página. La primera vez descarga el lector de letras (unos 6 MB); después funciona sin internet.`),
              ),
          h('div', { class: 'notice' }, icon('aviso'), h('p', {}, 'Las hojas se ven igual que antes. Lo nuevo es que el texto se puede buscar y copiar.')),
        ),
      );
      shell.setActions(
        pending
          ? h('button', { class: 'btn btn-primary btn-lg', onClick: go }, icon('ocr'), 'Leer el texto y descargar')
          : h('button', { class: 'btn btn-primary btn-lg', onClick: ctx.goMenu }, 'Volver al menú'),
      );
    }

    draw();
    if (ctx.initialFiles?.length) open(ctx.initialFiles);
  },
};
