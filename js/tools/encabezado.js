// Encabezado y pie de página: texto arriba y/o abajo de cada hoja, con vista previa en vivo.
import { h, icon, baseName, UserError } from '../util.js';
import { openPdf, pdfBlob, libDoc, viewport1 } from '../pdf.js';
import { dropZone, runJob, finish, showError, choice, tip } from '../ui.js';
import { createViewer, toPdf } from '../viewer.js';

const SIZES = { chico: 9, mediano: 11 };
const BASELINE = 0.946;
const CAP = 0.72;
const SLOTS = ['izq', 'centro', 'der'];
const SLOT_LABEL = { izq: 'Izquierda', centro: 'Centro', der: 'Derecha' };
const VARS = [
  { label: 'Nombre del documento', text: '{nombre}' },
  { label: 'Fecha de hoy', text: '{fecha}' },
  { label: 'Página X de Y', text: 'Página {pagina} de {total}' },
];
// Comillas, guiones y otros que Helvetica no trae: se cambian por uno parecido.
const SWAPS = { '“': '"', '”': '"', '„': '"', '‘': "'", '’': "'", '‚': "'", '–': '-', '—': '-', '−': '-', '‐': '-', '‑': '-', '…': '...', ' ': ' ', '\t': ' ', '→': '->', '←': '<-', '≤': '<=', '≥': '>=', '№': 'N°', '✓': 'v', '✔': 'v' };

const today = () => {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getDate())}-${p(d.getMonth() + 1)}-${d.getFullYear()}`;
};

/** Deja solo caracteres que la letra Helvetica puede dibujar. Devuelve { text, bad } (bad = hubo reemplazos por "?"). */
export function clean(text, charset) {
  let bad = false;
  let out = '';
  for (const ch of text.replace(/[\r\n]+/g, ' ')) {
    const cp = ch.codePointAt(0);
    if (cp >= 32 && charset.has(cp)) {
      out += ch;
      continue;
    }
    const sw = SWAPS[ch];
    if (sw !== undefined) {
      out += sw;
      continue;
    }
    const base = ch.normalize('NFD').replace(/[̀-ͯ]/g, '');
    if (base !== ch && [...base].every((c) => charset.has(c.codePointAt(0)))) {
      out += base;
      continue;
    }
    if (cp < 32 || (cp >= 0x200b && cp <= 0x200f) || cp === 0xfe0f) continue;
    out += '?';
    bad = true;
  }
  return { text: out, bad };
}

export default {
  id: 'encabezado',
  title: 'Encabezado y pie de página',
  desc: 'Poner un texto arriba o abajo de cada hoja',
  icon: 'encabezado',
  color: '#0369a1',
  accepts: 'pdf',

  render(shell, ctx) {
    let src = null;
    let viewer = null;
    let font = null;
    let charset = new Set();
    const opt = {
      size: 'chico',
      skipFirst: false,
      top: { izq: '', centro: '', der: '' },
      bottom: { izq: '', centro: 'Página {pagina} de {total}', der: '' },
    };
    let lastInput = null;
    const isPdf = (f) => /\.pdf$/i.test(f.name) || f.type === 'application/pdf';
    const margin = (vp) => Math.max(14, Math.min(34, 0.05 * Math.min(vp.width, vp.height)));

    const expand = (tpl, p) =>
      tpl
        .replaceAll('{nombre}', baseName(src.name))
        .replaceAll('{fecha}', today())
        .replaceAll('{pagina}', String(p))
        .replaceAll('{total}', String(src.numPages));
    /** Texto final (limpio) de una casilla en la página p. */
    const finalText = (tpl, p) => clean(expand(tpl, p), charset);
    const rows = () => [['top', opt.top], ['bottom', opt.bottom]];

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
      const meas = await PDFLib.PDFDocument.create();
      font = await meas.embedFont(PDFLib.StandardFonts.Helvetica);
      charset = new Set(font.getCharacterSet());
      draw();
    }

    /** Avisos sobre lo escrito (caracteres cambiados, texto muy largo). */
    function warnings() {
      const out = [];
      let bad = false;
      let crowded = false;
      const size = SIZES[opt.size];
      const vp = viewer?.vp;
      for (const [, row] of rows()) {
        let total = 0;
        for (const s of SLOTS) {
          const r = finalText(row[s], src.numPages);
          if (r.bad) bad = true;
          if (r.text) total += font.widthOfTextAtSize(r.text, size) + 12;
        }
        if (vp && total > vp.width - 2 * margin(vp)) crowded = true;
      }
      if (bad) out.push('Hay letras o símbolos que el PDF no puede mostrar; se reemplazan por "?".');
      if (crowded) out.push('Hay demasiado texto en una línea: se va a encimar. Acórtalo o muévelo a otra casilla.');
      return out;
    }

    function preview() {
      if (!viewer?.vp) return;
      const p = viewer.page;
      const vp = viewer.vp;
      const nodes = [];
      if (opt.skipFirst && p === 1) {
        nodes.push(h('div', { class: 'preview-note' }, 'La portada va sin encabezado ni pie'));
      } else {
        const size = SIZES[opt.size];
        const m = margin(vp);
        for (const [where, row] of rows()) {
          for (const s of SLOTS) {
            const { text } = finalText(row[s], p);
            if (!text) continue;
            const baseY = where === 'top' ? m + size * CAP : vp.height - m;
            const span = h('span', { class: 'num-preview', style: { fontSize: `${size * viewer.scale}px`, top: `${(baseY - size * BASELINE) * viewer.scale}px` } }, text);
            if (s === 'izq') span.style.left = `${m * viewer.scale}px`;
            else if (s === 'der') span.style.right = `${m * viewer.scale}px`;
            else {
              span.style.left = '50%';
              span.style.transform = 'translateX(-50%)';
            }
            nodes.push(span);
          }
        }
      }
      viewer.layer.replaceChildren(...nodes);
      warnBox?.replaceChildren(...warnings().map((w) => tip('aviso', w)));
    }
    let warnBox = null;

    async function save() {
      const any = rows().some(([, r]) => SLOTS.some((s) => r[s].trim()));
      if (!any) {
        showError(new UserError('Escribe algo arriba o abajo antes de guardar.'));
        return;
      }
      const bytes = await runJob('Poniendo el texto…', async (b) => {
        const out = await libDoc(src, { fresh: true });
        const f = await out.embedFont(PDFLib.StandardFonts.Helvetica);
        const cs = new Set(f.getCharacterSet());
        const size = SIZES[opt.size];
        for (let p = 1; p <= src.numPages; p++) {
          b.progress(p - 1, src.numPages);
          if (opt.skipFirst && p === 1) continue;
          const vp = await viewport1(src, p);
          const m = margin(vp);
          const page = out.getPage(p - 1);
          for (const [where, row] of rows()) {
            for (const s of SLOTS) {
              const { text } = clean(expand(row[s], p), cs);
              if (!text.trim()) continue;
              const tw = f.widthOfTextAtSize(text, size);
              const X = s === 'izq' ? m : s === 'der' ? vp.width - m - tw : (vp.width - tw) / 2;
              const Y = where === 'top' ? m + size * CAP : vp.height - m;
              const a = toPdf(vp, X, Y);
              page.drawText(text, { x: a.x, y: a.y, size, font: f, color: PDFLib.rgb(0.2, 0.2, 0.2), rotate: PDFLib.degrees(vp.rotation) });
            }
          }
        }
        b.progress(1, 1, 'Guardando…');
        return out.save();
      });
      if (!bytes) return;
      shell.setStep(3);
      finish({ blob: pdfBlob(bytes), name: `${baseName(src.name)} (con encabezado).pdf`, onMore: () => shell.setStep(2), onMenu: ctx.goMenu });
    }

    function insertVar(text) {
      const inp = lastInput;
      if (!inp) {
        // Sin casilla elegida: va al centro de abajo
        const el = panel.querySelector('input[data-row="bottom"][data-slot="centro"]');
        el?.focus();
        return insertVar(text);
      }
      const a = inp.selectionStart ?? inp.value.length;
      const z = inp.selectionEnd ?? a;
      inp.value = inp.value.slice(0, a) + text + inp.value.slice(z);
      inp.setSelectionRange(a + text.length, a + text.length);
      inp.dispatchEvent(new Event('input'));
      inp.focus();
    }

    function rowFields(where, title, hint) {
      const row = where === 'top' ? opt.top : opt.bottom;
      return h(
        'div',
        { class: 'option-group' },
        h('h3', {}, title),
        h('p', { class: 'muted small' }, hint),
        h(
          'div',
          { class: 'hf-slots' },
          SLOTS.map((s) => {
            const inp = h('input', { class: 'input hf-input', type: 'text', value: row[s], maxlength: '120', autocomplete: 'off', 'aria-label': `${title}, ${SLOT_LABEL[s].toLowerCase()}`, 'data-row': where, 'data-slot': s });
            inp.addEventListener('focus', () => { lastInput = inp; });
            inp.addEventListener('input', () => {
              row[s] = inp.value;
              preview();
            });
            return h('label', { class: 'hf-slot' }, h('span', { class: 'hf-slot-name' }, SLOT_LABEL[s]), inp);
          }),
        ),
      );
    }

    let panel = null;
    const zone = dropZone({ accept: 'application/pdf,.pdf', multiple: false, title: 'Elige el PDF al que quieres poner encabezado o pie', filter: isPdf, onFiles: open });

    function draw() {
      if (!src) {
        shell.setStep(1);
        shell.main.replaceChildren(zone);
        shell.setActions();
        return;
      }
      shell.setStep(2);
      lastInput = null;
      viewer = createViewer(src, { onPage: preview, compact: true, pan: true });
      const skip = h('input', { type: 'checkbox' });
      skip.checked = opt.skipFirst;
      skip.addEventListener('change', () => {
        opt.skipFirst = skip.checked;
        preview();
      });
      warnBox = h('div', { class: 'hf-warn' });
      panel = h(
        'div',
        { class: 'side-panel' },
        rowFields('top', 'Arriba de la hoja', 'Encabezado. Déjalo vacío si no lo quieres.'),
        rowFields('bottom', 'Abajo de la hoja', 'Pie de página.'),
        h(
          'div',
          { class: 'option-group' },
          h('h3', {}, 'Agregar al texto'),
          h('p', { class: 'muted small' }, 'Toca una casilla y luego uno de estos botones.'),
          h('div', { class: 'chips' }, VARS.map((v) => h('button', { class: 'chip', type: 'button', onClick: () => insertVar(v.text) }, '+ ' + v.label))),
        ),
        h('div', { class: 'option-group' }, h('h3', {}, 'Tamaño de letra'), choice(
          [
            { value: 'chico', label: 'Chico' },
            { value: 'mediano', label: 'Mediano' },
          ],
          opt.size,
          (v) => { opt.size = v; preview(); },
          { className: 'compact' },
        )),
        h('label', { class: 'check-row' }, skip, h('span', {}, 'No ponerlo en la primera página (portada)')),
        warnBox,
        h('button', { class: 'btn btn-ghost', onClick: () => { src = null; draw(); } }, 'Usar otro PDF'),
      );
      shell.main.replaceChildren(h('section', { class: 'split' }, panel, viewer.el));
      shell.setActions(h('p', { class: 'action-info' }, 'Así se verá. Revisa otras páginas en la columna de miniaturas.'), h('button', { class: 'btn btn-primary btn-lg', onClick: save }, icon('descargar'), 'Poner texto y descargar'));
    }

    draw();
    if (ctx.initialFiles?.length) open(ctx.initialFiles);
  },
};
