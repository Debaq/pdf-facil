// Reparar un PDF que no abre o está dañado.
// 1) qpdf reconstruye el índice interno y reescribe el archivo (se conserva el texto).
// 2) Si no alcanza, pdf.js (que tolera mucho) lo lee y se arma un PDF nuevo con cada página como imagen.
import { h, icon, plural, baseName, formatSize, nextFrame } from '../util.js';
import { openPdf, renderPage, pageSize, pdfBlob, canvasToBlob, NeedsPassword } from '../pdf.js';
import { dropZone, runJob, finish, showError } from '../ui.js';

const DPI = 150;
const asFile = (bytes, name) => new File([bytes], name, { type: 'application/pdf' });

/** ¿Pdf.js logra abrirlo? Devuelve la fuente, o null. */
async function tryOpen(bytes, name) {
  try {
    const s = await openPdf(asFile(bytes, name));
    return s.numPages > 0 ? s : null;
  } catch {
    return null;
  }
}

/**
 * Plan B: pdf-lib lee el archivo de corrido (sin fiarse del índice) y lo guarda de nuevo.
 * Si el final del archivo se cortó y se perdió el "catálogo", arma uno nuevo con las páginas que sí quedaron.
 */
async function rebuildWithPdfLib(bytes) {
  const { PDFParser, PDFDocument, PDFDict, PDFName } = PDFLib;
  const attempt = async (data) => {
    const context = await PDFParser.forBytesWithOptions(data, Infinity, false).parseDocument();
    let cut = false;
    if (!context.trailerInfo.Root) {
      const pages = [];
      for (const [ref, obj] of context.enumerateIndirectObjects()) {
        if (obj instanceof PDFDict && obj.get(PDFName.of('Type'))?.toString() === '/Page') pages.push([ref, obj]);
      }
      if (!pages.length) throw new Error('sin páginas');
      const pagesRef = context.nextRef();
      context.assign(pagesRef, context.obj({ Type: 'Pages', Kids: pages.map((p) => p[0]), Count: pages.length }));
      for (const [, d] of pages) {
        d.set(PDFName.of('Parent'), pagesRef);
        if (!d.get(PDFName.of('MediaBox'))) d.set(PDFName.of('MediaBox'), context.obj([0, 0, 595, 842]));
      }
      context.trailerInfo.Root = context.register(context.obj({ Type: 'Catalog', Pages: pagesRef }));
      cut = true;
    }
    // Si el archivo estaba cortado, una página puede apuntar a contenido que se perdió: queda en blanco.
    const isStream = (o) => o && typeof o.getContents === 'function';
    for (const [, obj] of context.enumerateIndirectObjects()) {
      if (!(obj instanceof PDFDict) || obj.get(PDFName.of('Type'))?.toString() !== '/Page') continue;
      const c = obj.get(PDFName.of('Contents'));
      if (c instanceof PDFLib.PDFArray) {
        for (let i = c.size() - 1; i >= 0; i--) if (!isStream(context.lookup(c.get(i)))) c.remove(i);
      } else if (c && !isStream(context.lookup(c))) obj.delete(PDFName.of('Contents'));
    }
    const doc = new PDFDocument(context, true, false);
    doc.setProducer('PDF Fácil');
    return { bytes: await doc.save(), cut };
  };
  try {
    return await attempt(bytes);
  } catch {
    // Quizá el archivo está cortado a la mitad de un objeto: se descarta esa última parte.
    const end = new TextDecoder('latin1').decode(bytes).lastIndexOf('endobj');
    if (end < 0) return null;
    try {
      return await attempt(bytes.subarray(0, end + 6));
    } catch {
      return null;
    }
  }
}

/** Plan C: cada página legible pasa a ser una imagen dentro de un PDF nuevo. */
export async function rebuildAsImages(src, onProgress) {
  const out = await PDFLib.PDFDocument.create();
  let recovered = 0;
  for (let i = 1; i <= src.numPages; i++) {
    onProgress(i - 1, src.numPages, `Página ${i} de ${src.numPages}`);
    try {
      const size = await pageSize(src, i);
      const canvas = await renderPage(src, i, { scale: DPI / 72, maxPixels: 12e6 });
      const jpg = await canvasToBlob(canvas, 'image/jpeg', 0.85);
      canvas.width = canvas.height = 0;
      const emb = await out.embedJpg(new Uint8Array(await jpg.arrayBuffer()));
      out.addPage([size.width, size.height]).drawImage(emb, { x: 0, y: 0, width: size.width, height: size.height });
      recovered++;
    } catch (e) {
      console.warn('página no recuperable', i, e);
    }
    await nextFrame();
  }
  if (!recovered) return null;
  out.setProducer('PDF Fácil');
  return { bytes: await out.save(), recovered, total: src.numPages };
}

export default {
  id: 'reparar',
  title: 'Reparar PDF',
  desc: 'Arreglar un PDF que no abre o da error',
  icon: 'reparar',
  color: '#0e7490',
  accepts: 'pdf',

  render(shell, ctx) {
    let file = null;
    let outcome = null; // { kind: 'ok' | 'sano' | 'imagen' | 'fallo', bytes, recovered, total, reason }
    const isPdf = (f) => /\.pdf$/i.test(f.name) || f.type === 'application/pdf';

    function open(files) {
      file = files[0];
      outcome = null;
      draw();
    }

    async function repairNow() {
      const res = await runJob('Reparando tu PDF…', async (b) => {
        const bytes = new Uint8Array(await file.arrayBuffer());
        const head = new TextDecoder('latin1').decode(bytes.subarray(0, Math.min(bytes.length, 2048)));
        if (!bytes.length) return { kind: 'fallo', reason: 'El archivo está vacío.' };
        if (!head.includes('%PDF-')) return { kind: 'fallo', reason: 'Este archivo no parece ser un PDF (por dentro es otra cosa), así que no hay nada que reparar.' };

        // Un PDF con contraseña de apertura no está dañado: decirlo claro (pdf.js sí lo reconoce).
        try {
          await openPdf(file, { allowLocked: true });
        } catch (e) {
          if (e instanceof NeedsPassword) return { kind: 'fallo', locked: true, reason: 'Este PDF no está dañado: tiene contraseña. Quítasela primero con la herramienta "Contraseña" y vuelve a intentarlo.' };
        }

        b.progress(0, 3, 'Reconstruyendo el archivo…');
        let locked = false;
        try {
          const { repair } = await import('../qpdf.js');
          const r = await repair(bytes);
          locked = !!r.encrypted;
          if (r.bytes) {
            const ok = await tryOpen(r.bytes, file.name);
            if (ok) {
              const original = await tryOpen(bytes, file.name);
              return { kind: r.warnings || !original ? 'ok' : 'sano', bytes: r.bytes, total: ok.numPages };
            }
          }
        } catch (e) {
          console.warn('qpdf no pudo', e);
        }

        b.progress(1, 3, 'Probando otra forma…');
        try {
          const r = await rebuildWithPdfLib(bytes);
          const ok = r && (await tryOpen(r.bytes, file.name));
          if (ok) return { kind: 'ok', bytes: r.bytes, total: ok.numPages, cut: r.cut };
        } catch (e) {
          console.warn('pdf-lib no pudo', e);
        }

        b.progress(1.5, 3, 'Rescatando las páginas una por una…');
        const src = await tryOpen(bytes, file.name);
        if (!src) {
          return {
            kind: 'fallo',
            locked,
            reason: locked
              ? 'Este PDF tiene contraseña. Quítasela primero con la herramienta "Contraseña" y vuelve a intentarlo.'
              : 'El archivo está demasiado dañado: ni siquiera se puede leer una página.',
          };
        }
        const rebuilt = await rebuildAsImages(src, (d, t, msg) => b.progress(1.5 + (d / t) * 1.5, 3, msg));
        if (!rebuilt) return { kind: 'fallo', reason: 'Se pudo abrir el archivo, pero ninguna página se pudo recuperar.' };
        return { kind: 'imagen', ...rebuilt };
      });
      if (!res) return;
      outcome = res;
      draw();
    }

    function download() {
      shell.setStep(3);
      finish({
        blob: pdfBlob(outcome.bytes),
        name: `${baseName(file.name)} (reparado).pdf`,
        onMore: () => draw(),
        onMenu: ctx.goMenu,
      });
    }

    const zone = dropZone({
      accept: 'application/pdf,.pdf',
      multiple: false,
      title: 'Elige el PDF que no abre',
      hint: 'Aunque dé error al abrirlo, elígelo igual: probamos arreglarlo.',
      filter: isPdf,
      onFiles: open,
    });

    function fileCard() {
      return h(
        'div',
        { class: 'file-summary' },
        h('div', { class: 'broken-thumb' }, icon('reparar')),
        h(
          'div',
          {},
          h('p', { class: 'file-name' }, file.name),
          h('p', { class: 'file-size' }, formatSize(file.size)),
          h('button', { class: 'btn btn-ghost', onClick: () => { file = null; outcome = null; draw(); } }, 'Usar otro PDF'),
        ),
      );
    }

    function resultCard() {
      const { kind } = outcome;
      if (kind === 'fallo') {
        return h(
          'div',
          { class: 'repair-result bad' },
          h('div', { class: 'result-icon warn' }, icon('aviso')),
          h('h2', {}, outcome.locked ? 'Este PDF tiene contraseña' : 'No se pudo reparar'),
          h('p', {}, outcome.reason),
          outcome.locked ? null : h('p', { class: 'muted small' }, 'Tu archivo original no se tocó. Si tienes otra copia del documento, prueba con esa.'),
        );
      }
      const title = kind === 'imagen' ? `Se recuperaron ${plural(outcome.recovered, 'página', 'páginas')} como imagen` : kind === 'sano' ? 'Este PDF no tenía daños' : 'Se reparó';
      const text =
        kind === 'imagen'
          ? `El archivo estaba muy dañado, así que cada página se rescató como una foto${outcome.recovered < outcome.total ? `. Ojo: ${plural(outcome.total - outcome.recovered, 'página no se pudo recuperar', 'páginas no se pudieron recuperar')}` : ''}.`
          : kind === 'sano'
            ? `No encontramos nada roto, pero lo reescribimos de todos modos. Tiene ${plural(outcome.total, 'página', 'páginas')}.`
            : `Ahora el PDF abre bien y tiene ${plural(outcome.total, 'página', 'páginas')}. El texto sigue siendo texto.${outcome.cut ? ' El archivo estaba cortado: se rescató lo que se pudo leer, así que pueden faltar páginas del final.' : ''}`;
      return h(
        'div',
        { class: `repair-result ${kind === 'imagen' ? 'warn' : 'good'}` },
        h('div', { class: `result-icon ${kind === 'imagen' ? 'warn' : 'ok'}` }, icon(kind === 'imagen' ? 'aviso' : 'check')),
        h('h2', {}, title),
        h('p', {}, text),
        kind === 'imagen' && h('div', { class: 'notice' }, icon('aviso'), h('p', {}, h('strong', {}, 'Ojo: '), 'el texto ya no se puede copiar ni buscar. Si lo necesitas, pásalo por "Texto en escaneos" (OCR).')),
        h('p', { class: 'muted small' }, `El PDF reparado pesa ${formatSize(outcome.bytes.length)}.`),
      );
    }

    function draw() {
      if (!file) {
        shell.setStep(1);
        shell.main.replaceChildren(zone);
        shell.setActions();
        return;
      }
      if (!outcome) {
        shell.setStep(2);
        shell.main.replaceChildren(
          h(
            'section',
            { class: 'work narrow' },
            fileCard(),
            h('h3', {}, 'Lo voy a arreglar así'),
            h('p', { class: 'tip' }, icon('reparar'), h('span', {}, 'Primero se reconstruye el archivo y se conserva todo el texto. Si el daño es muy grande, se rescatan las páginas como imágenes.')),
            h('p', { class: 'muted small' }, 'Tu archivo original no cambia: se crea uno nuevo.'),
          ),
        );
        shell.setActions(h('button', { class: 'btn btn-primary btn-lg', onClick: repairNow }, icon('reparar'), 'Reparar'));
        return;
      }
      shell.setStep(outcome.kind === 'fallo' ? 2 : 3);
      shell.main.replaceChildren(h('section', { class: 'work narrow' }, fileCard(), resultCard()));
      shell.setActions(
        outcome.kind === 'fallo'
          ? h('button', { class: 'btn btn-primary btn-lg', onClick: () => { file = null; outcome = null; draw(); } }, 'Elegir otro PDF')
          : h('button', { class: 'btn btn-primary btn-lg', onClick: download }, icon('descargar'), 'Descargar PDF reparado'),
      );
    }

    draw();
    if (ctx.initialFiles?.length) open(ctx.initialFiles);
  },
};
