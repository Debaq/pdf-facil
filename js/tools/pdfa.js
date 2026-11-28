// PDF/A para archivar: prepara el PDF siguiendo las reglas de PDF/A-2b (versión "básica", sin certificar).
// Modo "Mantener el texto": conserva el contenido, agrega metadatos XMP + perfil de color sRGB y quita lo prohibido.
// Modo "Como imagen": rehace cada página como foto (200 ppp) y le pone lo mismo. Sirve cuando faltan fuentes.
import { h, icon, plural, baseName, formatSize, UserError } from '../util.js';
import { openPdf, lazyThumb, libDoc, pdfBlob, renderPage, viewport1, canvasToBlob } from '../pdf.js';
import { dropZone, runJob, finish, choice } from '../ui.js';

const { PDFName, PDFDict, PDFArray, PDFNumber, PDFString, PDFHexString, PDFDocument } = PDFLib;
const N = (s) => PDFName.of(s);
const safe = (fn, fallback) => {
  try {
    return fn();
  } catch {
    return fallback;
  }
};
const nameOf = (o) => (o instanceof PDFName ? o.toString().slice(1) : '');
const dictOf = (o) => (o instanceof PDFDict ? o : o?.dict instanceof PDFDict ? o.dict : null);
const look = (d, key) => safe(() => d.lookup(N(key)), undefined);
const lookDict = (d, key) => safe(() => d.lookupMaybe(N(key), PDFDict), undefined);
const lookArr = (d, key) => safe(() => d.lookupMaybe(N(key), PDFArray), undefined);

// Acciones que PDF/A-2 no permite (y las "Named" que sí: solo las de pasar de página)
const ACT_JS = ['JavaScript'];
const ACT_MEDIA = ['Sound', 'Movie', 'Rendition', 'GoTo3DView'];
const ACT_OTHER = ['Launch', 'ResetForm', 'ImportData', 'Hide', 'SetOCGState', 'Trans'];
const NAMED_OK = ['NextPage', 'PrevPage', 'FirstPage', 'LastPage'];
const ANNOT_MEDIA = ['Movie', 'Sound', 'Screen', 'RichMedia', '3D'];
const ICC_URL = new URL('../../vendor/icc/sRGB2014.icc', import.meta.url).href;

/** Revisa una acción (y las que encadena). Devuelve la lista de lo prohibido: [{ kind: 'js'|'media'|'other' }]. */
function badActions(a, depth = 0) {
  if (!(a instanceof PDFDict) || depth > 8) return [];
  const out = [];
  const s = nameOf(look(a, 'S'));
  if (ACT_JS.includes(s)) out.push('js');
  else if (ACT_MEDIA.includes(s)) out.push('media');
  else if (ACT_OTHER.includes(s)) out.push('other');
  else if (s === 'Named' && !NAMED_OK.includes(nameOf(look(a, 'N')))) out.push('other');
  const next = look(a, 'Next');
  if (next instanceof PDFArray) for (let i = 0; i < next.size(); i++) out.push(...badActions(safe(() => next.lookup(i, PDFDict)), depth + 1));
  else out.push(...badActions(next, depth + 1));
  return out;
}

const hasCmyk = (v, depth = 0) => {
  if (depth > 3 || !v) return false;
  if (v instanceof PDFName) return v.toString() === '/DeviceCMYK';
  if (v instanceof PDFArray) return v.asArray().some((x) => hasCmyk(x, depth + 1));
  if (v instanceof PDFDict) return v.values().some((x) => hasCmyk(x, depth + 1));
  return false;
};

function treeCount(node, depth = 0) {
  if (!node || depth > 20) return 0;
  let n = lookArr(node, 'Names') ? Math.floor(lookArr(node, 'Names').size() / 2) : 0;
  const kids = lookArr(node, 'Kids');
  if (kids) for (let i = 0; i < kids.size(); i++) n += treeCount(safe(() => kids.lookup(i, PDFDict)), depth + 1);
  return n;
}

/**
 * Revisa el PDF. Con `fix` también corrige en `lib` todo lo que PDF/A-2 prohíbe.
 * Devuelve cuántas cosas encontró de cada tipo.
 */
function inspect(lib, fix) {
  const r = { efObjs: 0, tree: 0, annotFiles: 0, fonts: 0, missing: new Set(), js: 0, files: 0, other: 0, media: 0, forms: 0, cmyk: false, tweaks: 0 };
  const count = (kinds) => kinds.forEach((k) => (r[k]++));
  const cat = lib.catalog;

  for (const [, obj] of lib.context.enumerateIndirectObjects()) {
    const d = dictOf(obj);
    if (!d) continue;
    const type = nameOf(look(d, 'Type'));

    if (type === 'Font') {
      const sub = nameOf(look(d, 'Subtype'));
      if (sub !== 'Type0') {
        r.fonts++;
        const fd = lookDict(d, 'FontDescriptor');
        const embedded = sub === 'Type3' || (fd && (fd.has(N('FontFile')) || fd.has(N('FontFile2')) || fd.has(N('FontFile3'))));
        if (!embedded) r.missing.add(nameOf(look(d, 'BaseFont')).replace(/^[A-Z]{6}\+/, '') || 'sin nombre');
      }
    }

    // Acciones en esta pieza (enlaces, marcadores, campos…)
    const a = lookDict(d, 'A');
    if (a) {
      const bad = badActions(a);
      if (bad.length) {
        count(bad);
        if (fix) d.delete(N('A'));
      }
    }
    const aa = lookDict(d, 'AA');
    if (aa) {
      for (const k of aa.keys()) {
        const bad = badActions(safe(() => aa.lookup(k, PDFDict)));
        if (bad.length) count(bad);
        else r.tweaks++;
      }
      if (fix) d.delete(N('AA'));
    }
    if (d.has(N('EF'))) {
      r.efObjs++;
      if (fix) d.delete(N('EF'));
    }
    if (fix && d.has(N('AF'))) d.delete(N('AF'));

    // Cosas de imágenes y de archivo
    if (d.has(N('Alternates')) || d.has(N('OPI'))) {
      r.other++;
      if (fix) {
        d.delete(N('Alternates'));
        d.delete(N('OPI'));
      }
    }
    if (look(d, 'Interpolate')?.toString() === 'true') {
      r.other++;
      if (fix) d.set(N('Interpolate'), lib.context.obj(false));
    }
    const filt = look(d, 'Filter');
    const filters = filt instanceof PDFArray ? filt.asArray().map((x) => nameOf(safe(() => lib.context.lookup(x)))) : [nameOf(filt)];
    if (filters.includes('LZWDecode')) r.other++; // qpdf lo recomprime al final
    if (!r.cmyk && d.values().some((v) => hasCmyk(v))) r.cmyk = true;
  }

  // Catálogo: JavaScript global, adjuntos, firmas de uso, acción al abrir…
  const names = lookDict(cat, 'Names');
  const jsTree = names && lookDict(names, 'JavaScript');
  if (jsTree) {
    r.js += Math.max(1, treeCount(jsTree));
    if (fix) names.delete(N('JavaScript'));
  }
  const efTree = names && lookDict(names, 'EmbeddedFiles');
  if (efTree) {
    r.tree = Math.max(1, treeCount(efTree));
    if (fix) names.delete(N('EmbeddedFiles'));
  }
  if (names && fix) {
    names.delete(N('AlternatePresentations'));
    names.delete(N('Renditions'));
  }
  const open = look(cat, 'OpenAction');
  if (open instanceof PDFDict) {
    const bad = badActions(open);
    if (bad.length) {
      count(bad);
      if (fix) cat.delete(N('OpenAction'));
    }
  }
  const form = lookDict(cat, 'AcroForm');
  if (form) {
    r.forms = lookArr(form, 'Fields')?.size() || 0;
    if (fix) {
      form.delete(N('NeedAppearances'));
      form.delete(N('XFA'));
    }
  }
  if (fix) {
    ['Perms', 'Requirements', 'Collection', 'AF', 'NeedsRendering', 'AA'].forEach((k) => cat.delete(N(k)));
    const oc = lookDict(cat, 'OCProperties');
    if (oc) {
      lookDict(oc, 'D')?.delete(N('AS'));
      const cfgs = lookArr(oc, 'Configs');
      if (cfgs) for (let i = 0; i < cfgs.size(); i++) safe(() => cfgs.lookup(i, PDFDict))?.delete(N('AS'));
    }
  }

  // Anotaciones de cada página
  for (const page of safe(() => lib.getPages(), [])) {
    const arr = lookArr(page.node, 'Annots');
    if (!arr) continue;
    for (let i = arr.size() - 1; i >= 0; i--) {
      const an = safe(() => arr.lookup(i, PDFDict));
      if (!an) continue;
      const sub = nameOf(look(an, 'Subtype'));
      let drop = false;
      if (ANNOT_MEDIA.includes(sub)) {
        r.media++;
        drop = true;
      } else if (sub === 'FileAttachment') {
        r.annotFiles++;
        drop = true;
      } else if (!['Link', 'Popup', 'Widget'].includes(sub) && !lookDict(an, 'AP')) {
        r.other++; // nota sin dibujo propio: no se puede archivar
        drop = true;
      }
      if (drop) {
        if (fix) arr.remove(i);
        continue;
      }
      if (fix && sub !== 'Popup') {
        // Las notas deben poder imprimirse y no estar ocultas
        const f = look(an, 'F') instanceof PDFNumber ? look(an, 'F').asNumber() : 0;
        const nf = (f | 4) & ~(1 | 2 | 32);
        if (nf !== f) an.set(N('F'), PDFNumber.of(nf));
      }
    }
  }
  r.files = Math.max(r.efObjs, r.tree) + r.annotFiles;
  return r;
}

// ---------- Metadatos ----------
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const iso = (d) => d.toISOString().replace(/\.\d+Z$/, 'Z');
const hex16 = () => [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('');

/** Lee el diccionario Info (título, autor, fechas…) de un documento. */
function readInfo(lib) {
  const g = (fn) => safe(() => fn.call(lib), undefined);
  return {
    title: g(lib.getTitle),
    author: g(lib.getAuthor),
    subject: g(lib.getSubject),
    keywords: g(lib.getKeywords),
    creator: g(lib.getCreator),
    producer: g(lib.getProducer),
    created: g(lib.getCreationDate),
    modified: g(lib.getModificationDate),
  };
}

/** Texto XMP con la marca PDF/A-2b, coherente con el diccionario Info. */
function buildXmp(m) {
  const li = (tag, v) => (v ? `<${tag}>${esc(v)}</${tag}>` : '');
  const alt = (tag, v) => (v ? `<${tag}><rdf:Alt><rdf:li xml:lang="x-default">${esc(v)}</rdf:li></rdf:Alt></${tag}>` : '');
  const seq = (tag, v) => (v ? `<${tag}><rdf:Seq><rdf:li>${esc(v)}</rdf:li></rdf:Seq></${tag}>` : '');
  return `<?xpacket begin="﻿" id="W5M0MpCehiHzreSzNTczkc9d"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/">
<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
<rdf:Description rdf:about="" xmlns:pdfaid="http://www.aiim.org/pdfa/ns/id/">
<pdfaid:part>2</pdfaid:part>
<pdfaid:conformance>B</pdfaid:conformance>
</rdf:Description>
<rdf:Description rdf:about="" xmlns:dc="http://purl.org/dc/elements/1.1/">
<dc:format>application/pdf</dc:format>
${alt('dc:title', m.title)}
${seq('dc:creator', m.author)}
${alt('dc:description', m.subject)}
</rdf:Description>
<rdf:Description rdf:about="" xmlns:pdf="http://ns.adobe.com/pdf/1.3/">
${li('pdf:Producer', m.producer)}
${li('pdf:Keywords', m.keywords)}
</rdf:Description>
<rdf:Description rdf:about="" xmlns:xmp="http://ns.adobe.com/xap/1.0/">
${li('xmp:CreatorTool', m.creator)}
<xmp:CreateDate>${iso(m.created)}</xmp:CreateDate>
<xmp:ModifyDate>${iso(m.modified)}</xmp:ModifyDate>
<xmp:MetadataDate>${iso(m.modified)}</xmp:MetadataDate>
</rdf:Description>
</rdf:RDF>
</x:xmpmeta>
<?xpacket end="w"?>`;
}

let iccCache;
async function loadIcc() {
  if (!iccCache) {
    const res = await fetch(ICC_URL);
    if (!res.ok) throw new UserError('No se pudo cargar el perfil de color. Revisa tu conexión e intenta otra vez.');
    iccCache = new Uint8Array(await res.arrayBuffer());
  }
  return iccCache;
}

/** Pone en `lib` los metadatos (Info + XMP), el perfil de color y el identificador de archivo. */
async function markPdfa(lib, info, fallbackTitle) {
  const now = new Date();
  now.setMilliseconds(0);
  const m = {
    title: info.title?.trim() || fallbackTitle,
    author: info.author?.trim() || '',
    subject: info.subject?.trim() || '',
    keywords: info.keywords?.trim() || '',
    creator: info.creator?.trim() || 'PDF Fácil',
    producer: info.producer?.trim() || 'PDF Fácil',
    created: info.created instanceof Date && !isNaN(info.created) ? info.created : now,
    modified: now,
  };
  lib.setTitle(m.title);
  m.author ? lib.setAuthor(m.author) : null;
  m.subject ? lib.setSubject(m.subject) : null;
  m.keywords ? lib.setKeywords([m.keywords]) : null;
  lib.setCreator(m.creator);
  lib.setProducer(m.producer);
  lib.setCreationDate(m.created);
  lib.setModificationDate(m.modified);

  const ctx = lib.context;
  const xmp = new TextEncoder().encode(buildXmp(m));
  lib.catalog.set(N('Metadata'), ctx.register(ctx.stream(xmp, { Type: 'Metadata', Subtype: 'XML' })));

  const icc = ctx.register(ctx.flateStream(await loadIcc(), { N: 3, Alternate: 'DeviceRGB' }));
  const intent = ctx.obj({
    Type: 'OutputIntent',
    S: 'GTS_PDFA1',
    OutputConditionIdentifier: PDFString.of('sRGB IEC61966-2.1'),
    Info: PDFString.of('sRGB IEC61966-2.1'),
    RegistryName: PDFString.of('http://www.color.org'),
    DestOutputProfile: icc,
  });
  lib.catalog.set(N('OutputIntents'), ctx.obj([ctx.register(intent)]));

  if (!ctx.trailerInfo.ID) {
    const id = hex16();
    ctx.trailerInfo.ID = ctx.obj([PDFHexString.of(id), PDFHexString.of(id)]);
  }
}

/** Guarda `lib` y lo reescribe limpio con qpdf (sin objetos borrados, sin LZW, ID incluido). */
async function saveClean(lib) {
  const saved = await lib.save({ useObjectStreams: false, updateFieldAppearances: false });
  const { rewriteArchive } = await import('../qpdf.js');
  return rewriteArchive(saved);
}

/** Vuelve a abrir el resultado y comprueba lo que la app promete. Devuelve la lista de fallas. */
async function verify(bytes, pages) {
  const bad = [];
  const lib = await PDFDocument.load(bytes, { updateMetadata: false });
  if (lib.isEncrypted) bad.push('tiene cifrado');
  if (lib.getPageCount() !== pages) bad.push('cambió el número de páginas');
  const meta = look(lib.catalog, 'Metadata');
  let xml = '';
  try {
    const raw = meta?.getContents?.();
    xml = new TextDecoder().decode(raw);
    const doc = new DOMParser().parseFromString(xml, 'application/xml');
    if (doc.querySelector('parsererror')) bad.push('los metadatos XMP están mal formados');
    const part = doc.getElementsByTagName('pdfaid:part')[0]?.textContent;
    const conf = doc.getElementsByTagName('pdfaid:conformance')[0]?.textContent;
    if (part !== '2' || conf !== 'B') bad.push('falta la marca PDF/A-2b');
    const title = doc.getElementsByTagName('dc:title')[0]?.textContent?.trim();
    if (title && title !== lib.getTitle()?.trim()) bad.push('el título no coincide con los metadatos');
  } catch {
    bad.push('no se pudieron leer los metadatos XMP');
  }
  if (meta && look(meta.dict ?? meta, 'Filter')) bad.push('los metadatos están comprimidos');
  const oi = lookArr(lib.catalog, 'OutputIntents');
  const first = oi && safe(() => oi.lookup(0, PDFDict));
  if (!first || nameOf(look(first, 'S')) !== 'GTS_PDFA1' || !look(first, 'DestOutputProfile')) bad.push('falta el perfil de color');
  if (!lib.context.trailerInfo.ID) bad.push('falta el identificador del archivo');
  const left = inspect(lib, false);
  if (left.js || left.files || left.media || left.other) bad.push('quedó algo prohibido (programas, adjuntos o acciones)');
  return bad;
}

/** Cada página como foto (200 ppp, JPEG) en un documento nuevo. */
async function pagesAsImages(src, onProgress) {
  const out = await PDFDocument.create();
  for (let p = 1; p <= src.numPages; p++) {
    onProgress(p - 1, src.numPages);
    const canvas = await renderPage(src, p, { scale: 200 / 72 });
    const jpg = new Uint8Array(await (await canvasToBlob(canvas, 'image/jpeg', 0.85)).arrayBuffer());
    canvas.width = canvas.height = 0;
    const vp = await viewport1(src, p);
    const page = out.addPage([vp.width, vp.height]);
    page.drawImage(await out.embedJpg(jpg), { x: 0, y: 0, width: vp.width, height: vp.height });
  }
  return out;
}

export default {
  id: 'pdfa',
  title: 'PDF/A para archivar',
  desc: 'Preparar el PDF para plataformas que piden PDF/A',
  icon: 'pdfa',
  color: '#4d5fc4',
  accepts: 'pdf',

  render(shell, ctx) {
    let src = null;
    let base = null; // bytes ya limpios (sin cifrado ni objetos sueltos)
    let found = null; // resultado de inspect()
    let restricted = false;
    let mode = 'texto';
    const isPdf = (f) => /\.pdf$/i.test(f.name) || f.type === 'application/pdf';

    async function open(files) {
      const r = await runJob('Revisando el PDF…', async () => {
        const s = await openPdf(files[0]);
        const raw = await PDFDocument.load(s.bytes, { ignoreEncryption: true, updateMetadata: false }).catch(() => null);
        const wasLocked = !!raw?.isEncrypted;
        await libDoc(s, { fresh: true }); // quita las restricciones si las hay (deja s.bytes sin cifrar)
        const { rewriteArchive } = await import('../qpdf.js');
        const bytes = await rewriteArchive(s.bytes);
        const lib = await PDFDocument.load(bytes, { updateMetadata: false });
        return { s, bytes, wasLocked, found: inspect(lib, false) };
      });
      if (!r) return;
      src = r.s;
      base = r.bytes;
      found = r.found;
      restricted = r.wasLocked;
      mode = found.missing.size || found.cmyk ? 'imagen' : 'texto';
      draw();
    }

    async function go() {
      const chosen = mode;
      const res = await runJob('Preparando el PDF/A…', async (b) => {
        const original = await PDFDocument.load(base, { updateMetadata: false });
        const info = readInfo(original);
        const fallback = baseName(src.name);
        let lib;
        if (chosen === 'texto') {
          b.progress(0, 3, 'Quitando lo que PDF/A no permite…');
          lib = original;
          inspect(lib, true);
        } else {
          lib = await pagesAsImages(src, (d, t) => b.progress(d / t, 3, `Pasando a imagen: página ${d + 1} de ${t}…`));
        }
        b.progress(1, 3, 'Agregando metadatos y perfil de color…');
        await markPdfa(lib, info, fallback);
        b.progress(2, 3, 'Guardando y comprobando…');
        const bytes = await saveClean(lib);
        const bad = await verify(bytes, src.numPages);
        if (bad.length) throw new UserError(`No se pudo dejar el archivo en orden (${bad.join('; ')}), así que no se descargó nada. Prueba el modo "Como imagen".`);
        return bytes;
      });
      if (!res) return;
      shell.setStep(3);
      finish({
        blob: pdfBlob(res),
        name: `${baseName(src.name)} (PDF-A).pdf`,
        extra: h(
          'div',
          { class: 'pdfa-final' },
          h(
            'div',
            { class: 'notice ok' },
            icon('check'),
            h(
              'p',
              {},
              h('strong', {}, 'Revisado: '),
              `lleva la marca PDF/A-2b, el perfil de color sRGB y no tiene programas ni adjuntos. Pesa ${formatSize(res.length)}.`,
              chosen === 'imagen' ? ' Las páginas quedaron como imagen: el texto ya no se puede copiar ni buscar.' : '',
            ),
          ),
          h('div', { class: 'notice' }, icon('aviso'), h('p', {}, h('strong', {}, 'Ojo: '), `PDF Fácil prepara el archivo siguiendo las reglas de PDF/A-2b, pero no puede certificarlo. ${chosen === 'imagen' ? 'Si la plataforma lo rechaza, pregunta en ella qué versión de PDF/A pide.' : 'Si la plataforma lo rechaza, prueba el modo "Como imagen".'}`)),
        ),
        onMore: () => shell.setStep(2),
        onMenu: ctx.goMenu,
      });
    }

    const zone = dropZone({
      accept: 'application/pdf,.pdf',
      multiple: false,
      title: 'Elige el PDF que quieres archivar',
      hint: 'Sirve para plataformas (del Estado, trámites) que piden el documento en formato PDF/A.',
      filter: isPdf,
      onFiles: open,
    });

    /** Filas de lo que tiene el PDF: { kind: 'ok'|'fix'|'bad', label, text } */
    function rowsOf() {
      const f = found;
      const rows = [];
      const miss = [...f.missing];
      rows.push(
        miss.length
          ? { kind: 'bad', label: 'Letras (fuentes)', text: `${miss.length === 1 ? 'Falta 1 fuente' : `Faltan ${miss.length} fuentes`} dentro del archivo: ${miss.slice(0, 4).join(', ')}${miss.length > 4 ? '…' : ''}` }
          : { kind: 'ok', label: 'Letras (fuentes)', text: f.fonts ? `Todas guardadas dentro del archivo (${f.fonts})` : 'No usa letras (solo imágenes)' },
      );
      rows.push(restricted ? { kind: 'fix', label: 'Protección', text: 'Tiene restricciones (por ejemplo no copiar): se quitan' } : { kind: 'ok', label: 'Protección', text: 'Sin contraseña ni restricciones' });
      rows.push(f.js ? { kind: 'fix', label: 'JavaScript', text: `${plural(f.js, 'programa', 'programas')}: se quita` } : { kind: 'ok', label: 'JavaScript', text: 'No tiene' });
      rows.push(f.files ? { kind: 'fix', label: 'Archivos adjuntos', text: `${plural(f.files, 'archivo', 'archivos')} adentro: se quita(n)` } : { kind: 'ok', label: 'Archivos adjuntos', text: 'No tiene' });
      rows.push(f.other ? { kind: 'fix', label: 'Acciones y otros detalles', text: `${plural(f.other, 'cosa', 'cosas')} que PDF/A no permite: se arreglan` } : { kind: 'ok', label: 'Acciones y otros detalles', text: 'Nada que arreglar' });
      rows.push(f.media ? { kind: 'fix', label: 'Sonido y video', text: `${plural(f.media, 'elemento', 'elementos')}: se quitan` } : { kind: 'ok', label: 'Sonido y video', text: 'No tiene' });
      rows.push(f.forms ? { kind: 'ok', label: 'Formulario', text: `${plural(f.forms, 'campo', 'campos')}: se conservan como están` } : { kind: 'ok', label: 'Formulario', text: 'No tiene' });
      if (f.cmyk) rows.push({ kind: 'bad', label: 'Colores', text: 'Usa colores de imprenta (CMYK): PDF/A con perfil sRGB puede rechazarlo' });
      return rows;
    }

    const rowEl = (r) =>
      h('li', { class: `pdfa-row ${r.kind}` }, h('span', { class: 'pdfa-mark' }, icon(r.kind === 'ok' ? 'check' : 'aviso')), h('span', { class: 'pdfa-text' }, h('strong', {}, r.label), h('small', {}, r.text)));

    const actionBtn = () => h('button', { class: 'btn btn-primary btn-lg', onClick: go }, icon('pdfa'), 'Preparar PDF/A y descargar');

    function draw() {
      if (!src) {
        shell.setStep(1);
        shell.main.replaceChildren(zone);
        shell.setActions();
        return;
      }
      shell.setStep(2);
      if (src._thumb === undefined) {
        src._thumb = h('div', { class: 'thumb' });
        lazyThumb(src._thumb, src, 1, 200);
      }
      const noText = found.missing.size > 0;
      const options = [{ value: 'imagen', label: 'Como imagen (más seguro)', desc: 'Cada hoja pasa a ser una foto. Casi siempre la aceptan, pero el texto ya no se puede copiar ni buscar.' }];
      if (!noText) options.unshift({ value: 'texto', label: 'Mantener el texto (recomendado)', desc: 'El PDF sigue igual: el texto se puede copiar y buscar.' });
      if (noText) mode = 'imagen';
      const modeBox = choice(options, mode, (v) => (mode = v), { className: 'vertical' });
      shell.main.replaceChildren(
        h(
          'section',
          { class: 'work narrow pdfa' },
          h(
            'div',
            { class: 'file-summary' },
            h('div', { class: 'thumb-wrap' }, src._thumb),
            h(
              'div',
              {},
              h('p', { class: 'file-name' }, src.name),
              h('p', { class: 'file-size' }, formatSize(src.size)),
              h('p', { class: 'muted' }, plural(src.numPages, 'página', 'páginas')),
              h('button', { class: 'btn btn-ghost', onClick: () => { src = null; draw(); } }, 'Usar otro PDF'),
            ),
          ),
          h('h3', {}, 'Esto tiene tu PDF'),
          h('ul', { class: 'pdfa-list' }, rowsOf().map(rowEl)),
          noText && h('div', { class: 'notice' }, icon('aviso'), h('p', {}, h('strong', {}, 'Faltan letras dentro del archivo. '), 'Con eso el PDF no cumple PDF/A si se deja como texto, así que se hará como imagen.')),
          !noText && found.cmyk && h('div', { class: 'notice' }, icon('aviso'), h('p', {}, 'Tiene colores de imprenta. Es mejor el modo imagen; el de texto puede ser rechazado.')),
          h('h3', {}, '¿Cómo lo preparo?'),
          modeBox,
          h('p', { class: 'muted small' }, 'Se crea un archivo nuevo; el original no cambia. PDF Fácil sigue las reglas de PDF/A-2b pero no puede certificarlo.'),
        ),
      );
      shell.setActions(actionBtn());
    }

    draw();
    if (ctx.initialFiles?.length) open(ctx.initialFiles);
  },
};
