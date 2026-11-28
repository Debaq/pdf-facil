// Word o Excel a PDF: el texto sigue siendo texto. Todo en el equipo (ver js/office.js).
import { h, icon, baseName, plural, formatSize, UserError } from '../util.js';
import { openPdf, lazyThumb, pdfBlob } from '../pdf.js';
import { dropZone, runJob, finish, showError, choice, tip, bindDrop } from '../ui.js';
import { officeKind, isOfficeFile, OLD_MSG, readWorkbook, wordToPdf, excelToPdf } from '../office.js';

export const ACCEPT = '.docx,.xlsx,.xlsm,.ods,.doc,.xls,.odt,.rtf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.oasis.opendocument.spreadsheet,application/msword,application/vnd.ms-excel';

const AVISO = 'La conversión es aproximada: textos, tablas y fotos simples quedan bien; diseños complejos (columnas, cuadros de texto, encabezados especiales) pueden cambiar. Para un resultado exacto, en Word/Excel/Google Docs usa Archivo → Guardar como PDF (o Compartir → Imprimir → Guardar PDF en el celular).';

function kindError(kind, name) {
  if (kind === 'oldword') return new UserError(/\.(odt|rtf)$/i.test(name) ? `Los archivos .${name.split('.').pop().toLowerCase()} no se pueden leer aquí. Ábrelo en Word o LibreOffice y guárdalo como .docx, o usa "Guardar como PDF".` : OLD_MSG('Word'));
  if (kind === 'oldexcel') return new UserError(OLD_MSG('Excel'));
  return new UserError(`"${name}" no es un documento de Word ni una planilla de Excel. Sirven .docx y .xlsx.`);
}

export default {
  id: 'office',
  title: 'Word o Excel a PDF',
  desc: 'Pasa un Word o una hoja de cálculo (Excel) a PDF',
  icon: 'office',
  color: '#0284c7',
  accepts: 'office',

  render(shell, ctx) {
    let file = null;
    let kind = null; // 'word' | 'excel'
    let book = null;
    const picked = new Set();
    let size = 'doc';
    let out = null; // { file, src, pages }
    let token = 0;
    let timer = 0;

    const zone = dropZone({
      accept: ACCEPT,
      multiple: false,
      title: 'Elige el documento de Word o la planilla de Excel',
      hint: 'Sirven .docx (Word) y .xlsx (Excel). El archivo no sale de tu equipo.',
      onFiles: (fl) => load(fl[0]),
    });
    zone.querySelector('input').setAttribute('accept', ACCEPT);

    async function load(f) {
      const k = officeKind(f);
      if (k !== 'word' && k !== 'excel') return showError(kindError(k, f.name));
      if (k === 'excel') {
        const b = await runJob('Abriendo la planilla…', () => readWorkbook(f));
        if (!b) return;
        if (b.sheets.every((s) => s.empty)) return showError(new UserError('La planilla no tiene datos para pasar a PDF.'));
        book = b;
        picked.clear();
        b.sheets.filter((s) => !s.empty && !s.hidden).forEach((s) => picked.add(s.name));
        if (!picked.size) b.sheets.filter((s) => !s.empty).forEach((s) => picked.add(s.name));
        size = 'a4';
      } else {
        book = null;
        size = 'doc';
      }
      file = f;
      kind = k;
      out = null;
      draw();
      regenerate(0);
    }

    // ----- Pantalla de opciones y vista previa -----
    const status = h('div', { class: 'office-status', 'aria-live': 'polite' });
    const grid = h('div', { class: 'page-grid office-grid' });
    const optsHost = h('div', { class: 'options' });
    const work = h(
      'section',
      { class: 'work office-work' },
      h('div', { class: 'notice office-aviso' }, icon('aviso'), h('p', {}, AVISO)),
      h('p', { class: 'office-file' }, icon('office', 'inline'), h('strong', { class: 'office-name' }), h('button', { class: 'btn btn-ghost btn-sm', type: 'button', onClick: () => { file = null; out = null; token++; draw(); } }, 'Cambiar archivo')),
      optsHost,
      status,
      grid,
    );
    bindDrop(work, (fl) => { const f = [...fl].find(isOfficeFile); if (f) load(f); });

    function drawOptions() {
      const groups = [];
      if (kind === 'excel') {
        const list = book.sheets.map((s) => {
          const box = h('input', { type: 'checkbox', checked: picked.has(s.name), disabled: s.empty });
          box.addEventListener('change', () => {
            if (box.checked) picked.add(s.name);
            else picked.delete(s.name);
            regenerate();
          });
          return h('label', { class: 'check-row office-sheet' }, box, h('span', {}, h('strong', {}, s.name), h('small', { class: 'muted' }, s.empty ? '  (vacía)' : `  ${plural(s.rows, 'fila', 'filas')} × ${plural(s.cols, 'columna', 'columnas')}`)));
        });
        groups.push(h('div', { class: 'option-group' }, h('h3', {}, 'Hojas que quieres incluir'), h('div', { class: 'office-sheets' }, list), h('p', { class: 'muted small' }, 'Las hojas anchas salen en horizontal y ajustadas al ancho de la hoja. Las filas no se parten entre páginas.')));
      }
      groups.push(
        h(
          'div',
          { class: 'option-group' },
          h('h3', {}, 'Tamaño de la hoja'),
          choice(
            [...(kind === 'word' ? [{ value: 'doc', label: 'Como el documento', desc: 'Respeta el tamaño del Word' }] : []), { value: 'a4', label: 'A4', desc: 'La más común' }, { value: 'carta', label: 'Carta', desc: 'Tamaño americano' }],
            size,
            (v) => { size = v; regenerate(); },
          ),
        ),
      );
      optsHost.replaceChildren(...groups);
    }

    function regenerate(delay = 250) {
      clearTimeout(timer);
      const my = ++token;
      out = null;
      grid.replaceChildren();
      actions();
      if (kind === 'excel' && !picked.size) {
        status.replaceChildren(tip('aviso', 'Marca al menos una hoja.'));
        return;
      }
      status.replaceChildren(h('p', { class: 'muted office-wait' }, 'Preparando la vista previa…'));
      timer = setTimeout(async () => {
        let res;
        try {
          res = await (kind === 'word' ? wordToPdf(file, { size }) : excelToPdf(book, [...picked], { size }));
        } catch (e) {
          if (my !== token) return;
          console.error(e);
          status.replaceChildren(h('div', { class: 'notice' }, icon('aviso'), h('p', {}, e instanceof UserError ? e.message : 'No se pudo convertir este archivo. Prueba con "Guardar como PDF" desde Word o Excel.')));
          return;
        }
        if (my !== token) return;
        const pf = new File([pdfBlob(res.bytes)], `${baseName(file.name)}.pdf`, { type: 'application/pdf' });
        let src;
        try {
          src = await openPdf(pf);
        } catch (e) {
          status.replaceChildren(h('div', { class: 'notice' }, icon('aviso'), h('p', {}, 'No se pudo armar la vista previa.')));
          return;
        }
        if (my !== token) return;
        out = { file: pf, src, pages: res.pages };
        status.replaceChildren(h('p', { class: 'office-info' }, icon('check', 'inline'), ` Así quedará: ${plural(res.pages, 'página', 'páginas')} (${formatSize(pf.size)}). El texto se podrá seleccionar y buscar.`));
        const cards = [];
        for (let i = 1; i <= src.numPages; i++) {
          const th = h('div', { class: 'thumb' });
          lazyThumb(th, src, i, 220);
          cards.push(h('div', { class: 'page-card' }, h('div', { class: 'thumb-wrap' }, th), h('p', { class: 'page-label' }, `Página ${i}`)));
        }
        grid.replaceChildren(...cards);
        actions();
      }, delay);
    }

    async function go() {
      if (!out) return;
      shell.setStep(3);
      finish({ blob: out.file, name: out.file.name, onMore: () => shell.setStep(2), onMenu: ctx.goMenu });
    }

    function actions() {
      shell.setActions(
        out && h('p', { class: 'action-info' }, plural(out.pages, 'página', 'páginas')),
        out && h('button', { class: 'btn btn-soft btn-lg', type: 'button', onClick: async () => { const { openViewerOverlay } = await import('./ver.js'); openViewerOverlay(out.file); } }, icon('visor'), 'Ver en grande'),
        h('button', { class: 'btn btn-primary btn-lg', disabled: !out, onClick: go }, icon('descargar'), 'Crear PDF y descargar'),
      );
    }

    function draw() {
      if (!file) {
        shell.setStep(1);
        shell.main.replaceChildren(zone);
        shell.setActions();
        return;
      }
      shell.setStep(2);
      work.querySelector('.office-name').textContent = file.name;
      drawOptions();
      if (shell.main.firstChild !== work) shell.main.replaceChildren(work);
      actions();
    }

    draw();
    if (ctx.initialFiles?.length) load(ctx.initialFiles[0]);
  },
};
