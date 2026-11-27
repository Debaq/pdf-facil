// Quitar los datos ocultos de un PDF: autor, programa, fechas, XMP, adjuntos, JavaScript y comentarios.
// Muestra lo que encuentra, deja elegir qué quitar y, al terminar, vuelve a revisar el resultado.
import { h, icon, plural, baseName, formatSize, UserError } from '../util.js';
import { openPdf, lazyThumb, libDoc, pdfBlob } from '../pdf.js';
import { dropZone, runJob, finish, showError } from '../ui.js';

const N = (s) => PDFLib.PDFName.of(s);
const STD = ['Title', 'Author', 'Subject', 'Keywords', 'Creator', 'Producer', 'CreationDate', 'ModDate'];
// Qué claves del diccionario "Info" borra cada casilla
const INFO_KEYS = {
  title: ['Title'],
  author: ['Author'],
  subject: ['Subject'],
  keywords: ['Keywords'],
  program: ['Creator', 'Producer'],
  dates: ['CreationDate', 'ModDate'],
};

// ---------- Lectura de la estructura interna ----------
const safe = (fn, fallback) => {
  try {
    return fn();
  } catch {
    return fallback;
  }
};
const valText = (o) => {
  if (!o) return '';
  if (typeof o.decodeText === 'function') return safe(() => o.decodeText(), '');
  if (typeof o.asString === 'function') return safe(() => o.asString(), '');
  return '';
};
const subtype = (d) => safe(() => d.lookup(N('Subtype'))?.toString(), '');
const infoDict = (lib) => safe(() => (lib.context.trailerInfo.Info ? lib.context.lookup(lib.context.trailerInfo.Info, PDFLib.PDFDict) : undefined), undefined);
const namesDict = (lib) => safe(() => lib.catalog.lookupMaybe(N('Names'), PDFLib.PDFDict), undefined);
const pagesOf = (lib) => safe(() => lib.getPages(), []);
const annotsOf = (page) => safe(() => page.node.lookupMaybe(N('Annots'), PDFLib.PDFArray), undefined);
const annotAt = (arr, i) => safe(() => arr.lookupMaybe(i, PDFLib.PDFDict), undefined);

/** ¿Es una acción de JavaScript (o encadena una)? */
function isJsAction(d, depth = 0) {
  if (!d || depth > 8 || !(d instanceof PDFLib.PDFDict)) return false;
  if (safe(() => d.lookup(N('S'))?.toString(), '') === '/JavaScript') return true;
  const next = d.lookup(N('Next'));
  if (next instanceof PDFLib.PDFArray) return [...Array(next.size()).keys()].some((i) => isJsAction(safe(() => next.lookup(i, PDFLib.PDFDict)), depth + 1));
  return isJsAction(next, depth + 1);
}

/** Recorre un árbol de nombres (Names/Kids) y entrega cada par [nombre, valor]. */
function walkTree(node, fn, depth = 0) {
  if (!node || depth > 20) return;
  const arr = safe(() => node.lookupMaybe(N('Names'), PDFLib.PDFArray));
  if (arr) for (let i = 0; i + 1 < arr.size(); i += 2) fn(valText(arr.lookup(i)), safe(() => arr.lookup(i + 1)));
  const kids = safe(() => node.lookupMaybe(N('Kids'), PDFLib.PDFArray));
  if (kids) for (let i = 0; i < kids.size(); i++) walkTree(safe(() => kids.lookup(i, PDFLib.PDFDict)), fn, depth + 1);
}

const fileNameOf = (fs, fallback) => {
  if (fs instanceof PDFLib.PDFDict) return valText(fs.lookup(N('UF'))) || valText(fs.lookup(N('F'))) || fallback || 'archivo';
  return fallback || 'archivo';
};

/** Cuenta los scripts dentro de un diccionario de acciones adicionales (/AA); con `remove` también los borra. */
function scrubAA(owner, remove) {
  let n = 0;
  const aa = safe(() => owner.lookupMaybe(N('AA'), PDFLib.PDFDict));
  if (aa) {
    for (const key of aa.keys()) {
      if (isJsAction(safe(() => aa.lookup(key, PDFLib.PDFDict)))) {
        n++;
        if (remove) aa.delete(key);
      }
    }
  }
  return n;
}
function scrubA(owner, remove) {
  const a = safe(() => owner.lookupMaybe(N('A'), PDFLib.PDFDict));
  if (a && isJsAction(a)) {
    if (remove) owner.delete(N('A'));
    return 1;
  }
  return 0;
}

/** Revisa el PDF y devuelve lo que tiene escondido. */
function scan(lib) {
  const r = { info: {}, extra: {}, xmp: false, files: [], js: 0, annots: 0 };
  const info = infoDict(lib);
  if (info) {
    for (const [k, v] of info.entries()) {
      const key = k.decodeText();
      const val = valText(lib.context.lookup(v)).trim();
      if (!val) continue;
      if (STD.includes(key)) r.info[key] = val;
      else r.extra[key] = val;
    }
  }
  const pages = pagesOf(lib);
  r.xmp = !!lib.catalog.get(N('Metadata')) || pages.some((p) => p.node.get(N('Metadata')));
  const names = namesDict(lib);
  const ef = safe(() => names?.lookupMaybe(N('EmbeddedFiles'), PDFLib.PDFDict));
  if (ef) walkTree(ef, (name, fs) => r.files.push(fileNameOf(fs, name)));
  if (!r.files.length && lib.catalog.get(N('AF'))) r.files.push('archivo asociado');
  const jsTree = safe(() => names?.lookupMaybe(N('JavaScript'), PDFLib.PDFDict));
  if (jsTree) walkTree(jsTree, () => r.js++);
  if (isJsAction(safe(() => lib.catalog.lookup(N('OpenAction'), PDFLib.PDFDict)))) r.js++;
  r.js += scrubAA(lib.catalog, false);
  for (const page of pages) {
    r.js += scrubAA(page.node, false);
    const arr = annotsOf(page);
    if (!arr) continue;
    for (let i = 0; i < arr.size(); i++) {
      const a = annotAt(arr, i);
      if (!a) continue;
      const st = subtype(a);
      r.js += scrubAA(a, false) + scrubA(a, false);
      if (st === '/FileAttachment') r.files.push(fileNameOf(safe(() => a.lookup(N('FS'))), valText(a.lookup(N('Contents')))));
      else if (!['/Link', '/Widget', '/Popup'].includes(st)) r.annots++;
    }
  }
  return r;
}

/** ¿Queda algo de esta categoría en el resultado de scan()? */
function has(r, id) {
  if (INFO_KEYS[id]) return INFO_KEYS[id].some((k) => r.info[k]);
  if (id === 'extra') return Object.keys(r.extra).length > 0;
  if (id === 'xmp') return r.xmp;
  if (id === 'files') return r.files.length > 0;
  if (id === 'js') return r.js > 0;
  if (id === 'annots') return r.annots > 0;
  return false;
}

/** Quita de `lib` lo que está marcado en `sel`. */
function clean(lib, sel) {
  const info = infoDict(lib);
  if (info) {
    for (const id of Object.keys(INFO_KEYS)) if (sel.has(id)) INFO_KEYS[id].forEach((k) => info.delete(N(k)));
    if (sel.has('extra')) for (const k of info.keys()) if (!STD.includes(k.decodeText())) info.delete(k);
  }
  const names = namesDict(lib);
  const pages = pagesOf(lib);
  if (sel.has('xmp')) {
    lib.catalog.delete(N('Metadata'));
    pages.forEach((p) => p.node.delete(N('Metadata')));
  }
  if (sel.has('files')) {
    names?.delete(N('EmbeddedFiles'));
    lib.catalog.delete(N('AF'));
  }
  if (sel.has('js')) {
    names?.delete(N('JavaScript'));
    if (isJsAction(safe(() => lib.catalog.lookup(N('OpenAction'), PDFLib.PDFDict)))) lib.catalog.delete(N('OpenAction'));
    scrubAA(lib.catalog, true);
  }
  for (const page of pages) {
    if (sel.has('js')) scrubAA(page.node, true);
    const arr = annotsOf(page);
    if (!arr) continue;
    for (let i = arr.size() - 1; i >= 0; i--) {
      const a = annotAt(arr, i);
      if (!a) continue;
      const st = subtype(a);
      if (sel.has('js')) {
        scrubAA(a, true);
        scrubA(a, true);
      }
      const drop = st === '/FileAttachment' ? sel.has('files') : !['/Link', '/Widget'].includes(st) && sel.has('annots');
      if (drop) arr.remove(i);
    }
  }
}

// ---------- Presentación ----------
const fmtDate = (s) => {
  const m = /^D:(\d{4})(\d\d)?(\d\d)?(\d\d)?(\d\d)?/.exec(s || '');
  if (!m) return s || '';
  return `${m[3] || '01'}-${m[2] || '01'}-${m[1]}${m[4] ? ` ${m[4]}:${m[5] || '00'}` : ''}`;
};
const short = (s, n = 70) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** Filas de la pantalla: id, título y lo que se encontró (null = no tiene). */
function rowsOf(r) {
  const i = r.info;
  const join = (...a) => a.filter(Boolean).join(' · ') || null;
  return [
    { id: 'title', label: 'Título', found: i.Title ? short(i.Title) : null },
    { id: 'author', label: 'Autor', found: i.Author ? short(i.Author) : null },
    { id: 'subject', label: 'Asunto', found: i.Subject ? short(i.Subject) : null },
    { id: 'keywords', label: 'Palabras clave', found: i.Keywords ? short(i.Keywords) : null },
    { id: 'program', label: 'Programa que lo creó', found: join(i.Creator && short(i.Creator, 40), i.Producer && short(i.Producer, 40)) },
    {
      id: 'dates',
      label: 'Fechas de creación y modificación',
      found: join(i.CreationDate && `creado ${fmtDate(i.CreationDate)}`, i.ModDate && `modificado ${fmtDate(i.ModDate)}`),
    },
    { id: 'extra', label: 'Otros datos del archivo', found: Object.keys(r.extra).length ? short(Object.entries(r.extra).map(([k, v]) => `${k}: ${v}`).join(' · ')) : null },
    { id: 'xmp', label: 'Metadatos XMP', hint: 'Información extra que dejan algunos programas', found: r.xmp ? 'Tiene' : null },
    {
      id: 'files',
      label: 'Archivos adjuntos',
      hint: 'Archivos metidos dentro del PDF',
      found: r.files.length ? short(`${plural(r.files.length, 'archivo', 'archivos')}: ${r.files.join(', ')}`, 90) : null,
    },
    { id: 'js', label: 'JavaScript', hint: 'Programas que se ejecutan al abrir el PDF', found: r.js ? plural(r.js, 'programa', 'programas') : null },
    {
      id: 'annots',
      label: 'Comentarios y notas',
      hint: 'Notas, resaltados y dibujos que alguien agregó (no toca los enlaces ni los campos de formulario)',
      found: r.annots ? plural(r.annots, 'comentario', 'comentarios') : null,
    },
  ];
}

export default {
  id: 'datos',
  title: 'Quitar datos ocultos',
  desc: 'Borrar autor, fechas y otros datos escondidos',
  icon: 'datos',
  color: '#be123c',
  accepts: 'pdf',

  render(shell, ctx) {
    let src = null;
    let found = null; // resultado de scan()
    let checked = new Set();
    const isPdf = (f) => /\.pdf$/i.test(f.name) || f.type === 'application/pdf';

    async function open(files) {
      const r = await runJob('Revisando el PDF…', async () => {
        try {
          const s = await openPdf(files[0]);
          const lib = await libDoc(s, { fresh: true });
          return { s, found: scan(lib) };
        } catch (e) {
          showError(e);
          return null;
        }
      });
      if (!r) return;
      src = r.s;
      found = r.found;
      // Todo lo encontrado se marca para quitar, salvo los comentarios.
      checked = new Set(rowsOf(found).filter((x) => x.found && x.id !== 'annots').map((x) => x.id));
      draw();
    }

    async function go() {
      const sel = new Set(checked);
      const res = await runJob('Quitando los datos ocultos…', async (b) => {
        b.progress(0, 3, 'Limpiando…');
        const lib = await libDoc(src, { fresh: true });
        clean(lib, sel);
        const saved = await lib.save({ useObjectStreams: false });
        b.progress(1, 3, 'Borrando lo que quedó suelto…');
        // pdf-lib deja los objetos borrados dentro del archivo; qpdf reescribe y los elimina de verdad.
        const { rewrite } = await import('../qpdf.js');
        const bytes = await rewrite(saved);
        if (bytes === saved) throw new UserError('No se pudo comprobar que los datos se borraron, así que no se descargó nada. Prueba de nuevo.');
        b.progress(2, 3, 'Comprobando el resultado…');
        const check = await PDFLib.PDFDocument.load(bytes, { updateMetadata: false });
        const after = scan(check);
        const left = [...sel].filter((id) => has(after, id));
        if (left.length || check.getPageCount() !== src.numPages) throw new UserError('No se pudieron borrar todos los datos elegidos, así que no se descargó nada.');
        return bytes;
      });
      if (!res) return;
      const labels = rowsOf(found).filter((x) => sel.has(x.id)).map((x) => x.label.toLowerCase());
      shell.setStep(3);
      finish({
        blob: pdfBlob(res),
        name: `${baseName(src.name)} (sin datos ocultos).pdf`,
        extra: h(
          'div',
          { class: 'notice ok' },
          icon('check'),
          h('p', {}, h('strong', {}, 'Comprobado: '), `ya no tiene ${labels.join(', ')}. Pesa ${formatSize(res.length)}.`),
        ),
        onMore: () => shell.setStep(2),
        onMenu: ctx.goMenu,
      });
    }

    const zone = dropZone({
      accept: 'application/pdf,.pdf',
      multiple: false,
      title: 'Elige el PDF que quieres limpiar',
      hint: 'Sirve para enviar un documento sin dejar rastros de quién lo hizo ni con qué.',
      filter: isPdf,
      onFiles: open,
    });

    function row(r) {
      const on = checked.has(r.id);
      if (!r.found) {
        return h('li', { class: 'data-row none' }, h('span', { class: 'data-none' }, icon('check')), h('span', { class: 'data-text' }, h('strong', {}, r.label), h('small', {}, 'No tiene')));
      }
      const box = h('input', { type: 'checkbox', checked: on, id: `d-${r.id}` });
      box.addEventListener('change', () => {
        box.checked ? checked.add(r.id) : checked.delete(r.id);
        shell.setActions(actionBtn());
      });
      return h(
        'li',
        { class: 'data-row' },
        h('label', { for: `d-${r.id}` }, box, h('span', { class: 'data-text' }, h('strong', {}, r.label), h('small', { class: 'data-value' }, r.found), r.hint && h('small', { class: 'muted' }, r.hint))),
      );
    }

    const actionBtn = () =>
      h('button', { class: 'btn btn-primary btn-lg', disabled: checked.size === 0, onClick: go }, icon('datos'), checked.size ? 'Quitar lo marcado y descargar' : 'Marca algo para quitar');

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
      const rows = rowsOf(found);
      const withData = rows.filter((r) => r.found);
      const none = rows.filter((r) => !r.found);
      shell.main.replaceChildren(
        h(
          'section',
          { class: 'work narrow' },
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
          withData.length
            ? [h('h3', {}, 'Esto tiene escondido tu PDF'), h('p', { class: 'muted small' }, 'Lo marcado se va a borrar. Desmarca lo que quieras conservar.'), h('ul', { class: 'data-list' }, withData.map(row))]
            : h('div', { class: 'notice ok' }, icon('check'), h('p', {}, h('strong', {}, 'Este PDF no tiene datos ocultos. '), 'No hace falta limpiarlo.')),
          none.length > 0 && withData.length > 0 && [h('h3', {}, 'Esto no tiene'), h('ul', { class: 'data-list' }, none.map(row))],
        ),
      );
      shell.setActions(withData.length ? actionBtn() : h('button', { class: 'btn btn-soft btn-lg', onClick: ctx.goMenu }, 'Volver al menú'));
    }

    draw();
    if (ctx.initialFiles?.length) open(ctx.initialFiles);
  },
};
