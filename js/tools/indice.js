// Índice (marcadores) del PDF: el panel lateral para saltar a cada sección.
// Lista editable de "Título → página", con sugerencias a partir del texto. Si ya hay índice, se muestra y se puede cambiar.
import { h, icon, plural, baseName, formatSize, newId, toast } from '../util.js';
import { openPdf, lazyThumb, libDoc, pdfBlob } from '../pdf.js';
import { readDocText } from '../textopdf.js';
import { dropZone, runJob, finish, showError, modal, tip } from '../ui.js';

const N = (s) => PDFLib.PDFName.of(s);
const TITLE_RE = /^(anexo|cap[ií]tulo|t[ií]tulo|secci[oó]n|parte|art[ií]culo|cl[aá]usula|unidad|m[oó]dulo|introducci[oó]n|conclusi[oó]n|conclusiones|bibliograf[ií]a|referencias|resumen|ap[eé]ndice|presentaci[oó]n|[ií]ndice)\b/i;

/** Lee el índice que ya trae el PDF y lo deja como lista plana con nivel 0 o 1. */
async function readOutline(src) {
  let outline;
  try {
    outline = await src.doc.getOutline();
  } catch {
    return [];
  }
  const out = [];
  const walk = async (items, level) => {
    for (const it of items || []) {
      let page = 1;
      try {
        let dest = it.dest;
        if (typeof dest === 'string') dest = await src.doc.getDestination(dest);
        if (Array.isArray(dest)) page = (typeof dest[0] === 'object' && dest[0] ? (await src.doc.getPageIndex(dest[0])) : dest[0]) + 1;
      } catch {
        /* destino roto: queda en la página 1 */
      }
      out.push({ id: newId(), title: (it.title || '').trim() || 'Sin título', page: Math.min(Math.max(1, page), src.numPages), level: Math.min(level, 1) });
      await walk(it.items, level + 1);
    }
  };
  await walk(outline, 0);
  return out;
}

/** Escribe el índice en el documento (Outlines/First/Last/Next/Prev/Parent/Count/Dest). */
function writeOutline(lib, entries) {
  const ctx = lib.context;
  if (!entries.length) {
    lib.catalog.delete(N('Outlines'));
    return;
  }
  const pages = lib.getPages();
  const top = [];
  for (const e of entries) {
    const node = { e, kids: [], ref: ctx.nextRef() };
    if (e.level >= 1 && top.length) top[top.length - 1].kids.push(node);
    else top.push(node);
  }
  const rootRef = ctx.nextRef();
  const countAll = (n) => n.kids.length + n.kids.reduce((s, k) => s + countAll(k), 0);
  const fill = (nodes, parentRef) => {
    nodes.forEach((n, i) => {
      const d = ctx.obj({});
      d.set(N('Title'), PDFLib.PDFHexString.fromText(n.e.title || 'Sin título'));
      d.set(N('Parent'), parentRef);
      if (i > 0) d.set(N('Prev'), nodes[i - 1].ref);
      if (i < nodes.length - 1) d.set(N('Next'), nodes[i + 1].ref);
      if (n.kids.length) {
        d.set(N('First'), n.kids[0].ref);
        d.set(N('Last'), n.kids[n.kids.length - 1].ref);
        d.set(N('Count'), PDFLib.PDFNumber.of(countAll(n)));
      }
      const pg = pages[Math.min(Math.max(n.e.page, 1), pages.length) - 1];
      d.set(N('Dest'), ctx.obj([pg.ref, N('XYZ'), null, null, null]));
      ctx.assign(n.ref, d);
      fill(n.kids, n.ref);
    });
  };
  fill(top, rootRef);
  const root = ctx.obj({});
  root.set(N('Type'), N('Outlines'));
  root.set(N('First'), top[0].ref);
  root.set(N('Last'), top[top.length - 1].ref);
  root.set(N('Count'), PDFLib.PDFNumber.of(top.reduce((s, n) => s + 1 + countAll(n), 0)));
  ctx.assign(rootRef, root);
  lib.catalog.set(N('Outlines'), rootRef);
  lib.catalog.set(N('PageMode'), N('UseOutlines'));
}

/** Propone entradas a partir del texto: letra más grande que el resto o palabras típicas de título. */
async function suggest(src, onProgress) {
  const doc = await readDocText(src, onProgress);
  const sizes = new Set();
  const cand = [];
  doc.pages.forEach((pg, i) => {
    for (const ln of pg.lines) {
      const t = ln.text;
      if (t.length > 100 || t.length < 3 || /^[\d\s.,-]+$/.test(t)) continue;
      const big = doc.body > 0 && ln.size >= doc.body * 1.2;
      const word = TITLE_RE.test(t) && t.length <= 70 && !/[.;,]$/.test(t) && ln.size >= doc.body * 0.98;
      const letters = t.replace(/[^A-Za-zÁÉÍÓÚÜÑáéíóúüñ]/g, '');
      const caps = letters.length >= 4 && t.length <= 60 && letters === letters.toUpperCase() && !/[.;,]$/.test(t) && ln.size >= doc.body * 1.05;
      if (!big && !word && !caps) continue;
      if (big) sizes.add(Math.round(ln.size * 2) / 2);
      cand.push({ title: t, page: i + 1, size: ln.size, big });
    }
  });
  // Quita encabezados que se repiten en muchas páginas
  const seen = new Map();
  cand.forEach((c) => seen.set(c.title, (seen.get(c.title) || 0) + 1));
  const rep = src.numPages > 3 ? 3 : 99;
  const list = cand.filter((c) => seen.get(c.title) < rep);
  const biggest = Math.max(0, ...list.filter((c) => c.big).map((c) => c.size));
  return list.slice(0, 80).map((c) => ({ id: newId(), title: c.title, page: c.page, level: c.big && c.size < biggest * 0.8 ? 1 : 0 }));
}

export default {
  id: 'indice',
  title: 'Índice o marcadores',
  desc: 'Crear el índice lateral para saltar a cada parte',
  icon: 'indice',
  color: '#b45309',
  accepts: 'pdf',

  render(shell, ctx) {
    let src = null;
    let entries = [];
    let hadOutline = 0;
    const isPdf = (f) => /\.pdf$/i.test(f.name) || f.type === 'application/pdf';

    async function open(files) {
      const r = await runJob('Abriendo…', async () => {
        try {
          const s = await openPdf(files[0]);
          return { s, e: await readOutline(s) };
        } catch (e) {
          showError(e);
          return null;
        }
      });
      if (!r) return;
      src = r.s;
      entries = r.e;
      hadOutline = r.e.length;
      draw();
    }

    function pickPage(entry, after) {
      const grid = h('div', { class: 'idx-pick-grid' });
      for (let p = 1; p <= src.numPages; p++) {
        const th = h('div', { class: 'thumb' });
        lazyThumb(th, src, p, 120);
        grid.append(
          h('button', { class: `idx-pick${p === entry.page ? ' selected' : ''}`, onClick: () => { entry.page = p; m.close(); after(); } }, th, h('span', {}, `Página ${p}`)),
        );
      }
      const m = modal(h('div', { class: 'idx-pick-box' }, h('h2', {}, 'Elige a qué página lleva'), h('p', { class: 'muted' }, entry.title), grid), { className: 'idx-pick-modal' });
    }

    async function doSuggest() {
      const found = await runJob('Buscando títulos en el texto…', (b) => suggest(src, (i, n) => b.progress(i, n)));
      if (!found) return;
      const add = found.filter((f) => !entries.some((e) => e.title === f.title && e.page === f.page));
      if (!add.length) {
        toast(found.length ? 'Esos títulos ya están en la lista.' : 'No encontré títulos claros. Agrégalos a mano.', 'info');
        return;
      }
      entries = [...entries, ...add];
      toast(`Agregué ${plural(add.length, 'entrada', 'entradas')}. Revísalas y corrige lo que haga falta.`, 'ok');
      draw();
    }

    async function save() {
      const bytes = await runJob('Guardando el índice…', async () => {
        const lib = await libDoc(src, { fresh: true });
        writeOutline(lib, entries.map((e) => ({ ...e, title: e.title.trim() })));
        return lib.save();
      });
      if (!bytes) return;
      shell.setStep(3);
      finish({
        blob: pdfBlob(bytes),
        name: `${baseName(src.name)} (con índice).pdf`,
        extra: h('p', { class: 'small' }, entries.length ? 'Al abrirlo, el índice aparece al costado. Toca un título para saltar a esa parte.' : 'Se quitó el índice del PDF.'),
        onMore: () => shell.setStep(2),
        onMenu: ctx.goMenu,
      });
    }

    const zone = dropZone({ accept: 'application/pdf,.pdf', multiple: false, title: 'Elige el PDF al que quieres ponerle índice', filter: isPdf, onFiles: open });

    function row(e, i) {
      const th = h('div', { class: 'thumb' });
      lazyThumb(th, src, e.page, 72);
      const title = h('input', { class: 'input idx-title', type: 'text', value: e.title, 'aria-label': 'Título', placeholder: 'Título' });
      title.addEventListener('input', () => (e.title = title.value));
      const page = h('input', { class: 'input idx-page', type: 'number', min: 1, max: src.numPages, value: e.page, 'aria-label': 'Página' });
      page.addEventListener('change', () => {
        e.page = Math.min(src.numPages, Math.max(1, parseInt(page.value, 10) || 1));
        draw();
      });
      const move = (d) => {
        const j = i + d;
        if (j < 0 || j >= entries.length) return;
        [entries[i], entries[j]] = [entries[j], entries[i]];
        draw();
      };
      return h(
        'li',
        { class: `idx-row level-${e.level}` },
        h('button', { class: 'idx-thumb', title: 'Elegir otra página', 'aria-label': `Página ${e.page}: elegir otra`, onClick: () => pickPage(e, draw) }, th),
        h('div', { class: 'idx-fields' }, title, h('label', { class: 'idx-pagelab' }, h('span', {}, 'Página'), page)),
        h(
          'div',
          { class: 'idx-btns' },
          h('button', { class: 'icon-btn', 'aria-label': 'Subir', title: 'Subir', disabled: i === 0, onClick: () => move(-1) }, icon('arriba')),
          h('button', { class: 'icon-btn', 'aria-label': 'Bajar', title: 'Bajar', disabled: i === entries.length - 1, onClick: () => move(1) }, icon('abajo')),
          h('button', { class: `icon-btn${e.level ? ' on' : ''}`, 'aria-label': e.level ? 'Quitar sangría (nivel principal)' : 'Hacer subtítulo (sangría)', title: e.level ? 'Es un subtítulo: tocar para volverlo título principal' : 'Hacer subtítulo', disabled: i === 0, onClick: () => { e.level = e.level ? 0 : 1; draw(); } }, icon('sangria')),
          h('button', { class: 'icon-btn', 'aria-label': 'Quitar', title: 'Quitar', onClick: () => { entries.splice(i, 1); draw(); } }, icon('borrar')),
        ),
      );
    }

    function draw() {
      if (!src) {
        shell.setStep(1);
        shell.main.replaceChildren(zone);
        shell.setActions();
        return;
      }
      shell.setStep(2);
      const thumb = h('div', { class: 'thumb' });
      lazyThumb(thumb, src, 1, 200);
      const list = h('ol', { class: 'idx-list' }, entries.map(row));
      shell.main.replaceChildren(
        h(
          'section',
          { class: 'work narrow idx-work' },
          h(
            'div',
            { class: 'file-summary' },
            h('div', { class: 'thumb-wrap' }, thumb),
            h('div', {}, h('p', { class: 'file-name' }, src.name), h('p', { class: 'muted' }, `${plural(src.numPages, 'página', 'páginas')} · ${formatSize(src.size)}`),
              h('button', { class: 'btn btn-ghost', onClick: () => { src = null; draw(); } }, 'Usar otro PDF')),
          ),
          hadOutline
            ? h('div', { class: 'notice ok' }, icon('check'), h('p', {}, h('strong', {}, `Este PDF ya tiene un índice (${plural(hadOutline, 'entrada', 'entradas')}). `), 'Aquí abajo puedes cambiarlo; al guardar se reemplaza por esta lista.'))
            : tip('indice', 'El índice es la lista que aparece al costado del PDF para saltar a cada parte.'),
          h(
            'div',
            { class: 'idx-bar' },
            h('button', { class: 'btn btn-soft', onClick: doSuggest }, icon('magia'), 'Sugerir a partir del texto'),
            h('button', { class: 'btn btn-soft', onClick: () => { entries.push({ id: newId(), title: 'Nueva entrada', page: 1, level: 0 }); draw(); const t = shell.main.querySelector('.idx-list')?.lastElementChild?.querySelector('.idx-title'); t?.focus(); t?.select(); } }, icon('mas'), 'Agregar entrada'),
            entries.length ? h('button', { class: 'btn btn-ghost', onClick: () => { entries = []; draw(); } }, 'Vaciar la lista') : null,
          ),
          entries.length
            ? list
            : h('p', { class: 'muted idx-empty' }, 'Todavía no hay entradas. Toca "Sugerir a partir del texto" o "Agregar entrada".'),
        ),
      );
      shell.setActions(
        h('p', { class: 'action-info' }, entries.length ? plural(entries.length, 'entrada', 'entradas') : hadOutline ? 'Se quitará el índice del PDF' : 'Sin entradas'),
        h('button', { class: 'btn btn-primary btn-lg', disabled: !entries.length && !hadOutline, onClick: save }, icon('descargar'), entries.length || !hadOutline ? 'Guardar con índice' : 'Quitar el índice y descargar'),
      );
    }

    draw();
    if (ctx.initialFiles?.length) open(ctx.initialFiles);
  },
};
