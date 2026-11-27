// PDF a texto o Word: saca el texto para copiarlo, o lo baja como .txt y como .docx básico.
// El .docx se arma a mano con JSZip (párrafos; los títulos, en negrita, se detectan por el tamaño de la letra).
import { h, icon, plural, baseName, formatSize, toast } from '../util.js';
import { openPdf, lazyThumb } from '../pdf.js';
import { readDocText, emptyPages, setOcrPage, plainText } from '../textopdf.js';
import { ocrPages } from './ocr.js';
import { dropZone, runJob, finish, showError } from '../ui.js';

const esc = (s) => s.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

/** Arma el .docx: [Content_Types].xml, _rels/.rels, word/document.xml (+ estilos y relaciones mínimas). */
export async function buildDocx(doc, title) {
  const body = doc.body || 11;
  const paras = [];
  for (const pg of doc.pages) {
    for (const p of pg.paras) {
      const text = esc(p.text);
      if (p.heading) {
        const sz = Math.max(24, Math.min(44, Math.round(((p.size / body) * 22) / 2) * 2));
        paras.push(`<w:p><w:pPr><w:keepNext/><w:spacing w:before="280" w:after="100"/></w:pPr><w:r><w:rPr><w:b/><w:sz w:val="${sz}"/><w:szCs w:val="${sz}"/></w:rPr><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`);
      } else paras.push(`<w:p><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`);
    }
  }
  if (!paras.length) paras.push('<w:p/>');
  const zip = new JSZip();
  zip.file('[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>');
  zip.file('_rels/.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>');
  zip.file('word/_rels/document.xml.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>');
  zip.file('word/styles.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:styles xmlns:w="${W}"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:cs="Calibri"/><w:sz w:val="22"/><w:szCs w:val="22"/><w:lang w:val="es-CL"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="140" w:line="264" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults></w:styles>`);
  zip.file('word/document.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:document xmlns:w="${W}"><w:body>${paras.join('')}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1417" w:right="1417" w:bottom="1417" w:left="1417" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr></w:body></w:document>`);
  return zip.generateAsync({ type: 'blob', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', compression: 'DEFLATE' });
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = h('textarea', { style: { position: 'fixed', top: '0', left: '0', opacity: '0' } });
    ta.value = text;
    document.body.append(ta);
    ta.select();
    let ok = false;
    try {
      ok = document.execCommand('copy');
    } catch {
      /* sin permiso */
    }
    ta.remove();
    return ok;
  }
}

export default {
  id: 'texto',
  title: 'PDF a texto o Word',
  desc: 'Sacar el texto para copiarlo o abrirlo en Word',
  icon: 'textodoc',
  color: '#047857',
  accepts: 'pdf',

  render(shell, ctx) {
    let src = null;
    let doc = null;
    const isPdf = (f) => /\.pdf$/i.test(f.name) || f.type === 'application/pdf';

    async function open(files) {
      const r = await runJob('Leyendo el texto…', async (b) => {
        try {
          const s = await openPdf(files[0]);
          return { s, d: await readDocText(s, (i, n) => b.progress(i, n)) };
        } catch (e) {
          showError(e);
          return null;
        }
      });
      if (!r) return;
      src = r.s;
      doc = r.d;
      draw();
    }

    async function runOcr() {
      const pages = emptyPages(doc);
      const res = await runJob('Leyendo las letras…', (b) => ocrPages(src, pages, b));
      if (!res) return;
      for (const [p, paras] of res) setOcrPage(doc, p, paras);
      toast('Listo, ya leí esas páginas.', 'ok');
      draw();
    }

    const fullText = () => plainText(doc);
    const hasText = () => doc.pages.some((p) => p.paras.length);

    async function copyAll() {
      toast((await copyText(fullText())) ? 'Texto copiado. Ya puedes pegarlo (Ctrl+V).' : 'No se pudo copiar. Selecciona el texto con el mouse y copia.', 'ok');
    }
    const saveTxt = () => finish({ blob: new Blob(['﻿' + fullText()], { type: 'text/plain;charset=utf-8' }), name: `${baseName(src.name)}.txt`, onMore: () => {}, onMenu: ctx.goMenu });
    async function saveDocx() {
      const blob = await runJob('Armando el documento Word…', () => buildDocx(doc, baseName(src.name)));
      if (blob) finish({ blob, name: `${baseName(src.name)}.docx`, extra: h('p', { class: 'small' }, 'Revisa el resultado: tablas, columnas y fotos no quedan iguales.'), onMore: () => {}, onMenu: ctx.goMenu });
    }

    const zone = dropZone({ accept: 'application/pdf,.pdf', multiple: false, title: 'Elige el PDF del que quieres sacar el texto', filter: isPdf, onFiles: open });

    function draw() {
      if (!src) {
        shell.setStep(1);
        shell.main.replaceChildren(zone);
        shell.setActions();
        return;
      }
      shell.setStep(2);
      const empty = emptyPages(doc);
      const thumb = h('div', { class: 'thumb' });
      lazyThumb(thumb, src, 1, 200);
      const pagesEl = h('div', { class: 'txt-pages' });
      doc.pages.forEach((pg, i) => {
        pagesEl.append(
          h(
            'section',
            { class: 'txt-page', 'data-page': i + 1 },
            h('h3', {}, `Página ${i + 1}`, pg.ocr ? h('small', {}, ' (leída con OCR, puede tener errores)') : null),
            pg.paras.length
              ? h('div', { class: 'txt-body' }, pg.paras.map((p) => h('p', { class: p.heading ? 'txt-head' : null }, p.text)))
              : h('p', { class: 'muted' }, 'Esta página no tiene texto (puede ser una foto o un escaneo).'),
          ),
        );
      });
      shell.main.replaceChildren(
        h(
          'section',
          { class: 'work narrow txt-work' },
          h(
            'div',
            { class: 'file-summary' },
            h('div', { class: 'thumb-wrap' }, thumb),
            h('div', {}, h('p', { class: 'file-name' }, src.name), h('p', { class: 'muted' }, `${plural(src.numPages, 'página', 'páginas')} · ${formatSize(src.size)}`),
              h('button', { class: 'btn btn-ghost', onClick: () => { src = doc = null; draw(); } }, 'Usar otro PDF')),
          ),
          h('div', { class: 'notice' }, icon('aviso'), h('p', {}, h('strong', {}, 'El formato no queda igual. '), 'Las tablas, columnas y fotos se pierden; esto sirve para copiar el texto.')),
          empty.length
            ? h(
                'div',
                { class: 'notice txt-ocr' },
                icon('ocr'),
                h('div', {}, h('p', {}, h('strong', {}, `${plural(empty.length, 'página no tiene', 'páginas no tienen')} texto`), ` (${empty.length > 6 ? empty.slice(0, 6).join(', ') + '…' : empty.join(', ')}): parecen escaneos.`),
                  h('button', { class: 'btn btn-soft txt-ocr-btn', onClick: runOcr }, icon('ocr'), 'Leer con OCR')),
              )
            : null,
          pagesEl,
        ),
      );
      shell.setActions(
        h('button', { class: 'btn btn-soft btn-lg txt-copy', disabled: !hasText(), onClick: copyAll }, icon('copiar'), 'Copiar todo'),
        h('button', { class: 'btn btn-soft btn-lg txt-txt', disabled: !hasText(), onClick: saveTxt }, icon('descargar'), 'Bajar .txt'),
        h('button', { class: 'btn btn-primary btn-lg', disabled: !hasText(), onClick: saveDocx }, icon('descargar'), 'Bajar Word (.docx)'),
      );
    }

    draw();
    if (ctx.initialFiles?.length) open(ctx.initialFiles);
  },
};
