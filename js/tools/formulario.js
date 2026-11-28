// Rellenar los campos de un formulario PDF escribiendo directo sobre la hoja.
import { h, icon, baseName, plural, toast } from '../util.js';
import { openPdf, pdfBlob, libDoc, pageFields } from '../pdf.js';
import { dropZone, runJob, finish, showError, tip } from '../ui.js';
import { createViewer, rectToView } from '../viewer.js';
import { loadDatos, listaDatos, editarDatos, emparejar, rutValido, AVISO_RUT } from '../misdatos.js';

export default {
  id: 'formulario',
  title: 'Rellenar formulario',
  desc: 'Completar los campos de un PDF rellenable',
  icon: 'formulario',
  color: '#2563eb',
  accepts: 'pdf',

  render(shell, ctx) {
    let src = null;
    let viewer = null;
    let fieldsByPage = {}; // página -> campos (de pdf.js)
    let values = {}; // nombre del campo -> valor
    let touched = new Set();
    let flatten = false;
    let file = null;
    const isPdf = (f) => /\.pdf$/i.test(f.name) || f.type === 'application/pdf';

    async function open(files) {
      const r = await runJob('Buscando los campos…', async (b) => {
        try {
          const s = await openPdf(files[0]);
          const byPage = {};
          for (let p = 1; p <= s.numPages; p++) {
            b.progress(p - 1, s.numPages);
            const f = await pageFields(s, p);
            if (f.length) byPage[p] = f;
          }
          return { s, byPage };
        } catch (e) {
          showError(e);
          return null;
        }
      });
      if (!r) return;
      file = files[0];
      src = r.s;
      fieldsByPage = r.byPage;
      values = {};
      touched = new Set();
      for (const list of Object.values(fieldsByPage)) {
        for (const f of list) {
          if (f.fieldType === 'Btn' && f.checkBox) values[f.fieldName] ??= f.fieldValue && f.fieldValue !== 'Off';
          else if (f.fieldType === 'Btn' && f.radioButton) {
            if (f.fieldValue === f.buttonValue) values[f.fieldName] = f.buttonValue;
          } else values[f.fieldName] ??= Array.isArray(f.fieldValue) ? f.fieldValue[0] ?? '' : f.fieldValue ?? '';
        }
      }
      draw();
    }

    const set = (name, v) => {
      values[name] = v;
      touched.add(name);
      refreshActions();
    };

    function overlay() {
      if (!viewer?.vp) return;
      const vp = viewer.vp;
      const els = (fieldsByPage[viewer.page] || []).map((f) => {
        const [x1, y1, x2, y2] = rectToView(vp, f.rect);
        const L = Math.min(x1, x2), T = Math.min(y1, y2), W = Math.abs(x2 - x1), H = Math.abs(y2 - y1);
        const style = { left: `${(L / vp.width) * 100}%`, top: `${(T / vp.height) * 100}%`, width: `${(W / vp.width) * 100}%`, height: `${(H / vp.height) * 100}%` };
        const fs = `${Math.max(9, Math.min(H * 0.62, 15)) * viewer.scale}px`;
        const label = f.alternativeText || f.fieldName.split('.').pop().replace(/\[\d+\]/g, '').replace(/_/g, ' ');
        let el;
        if (f.fieldType === 'Tx') {
          el = h(f.multiLine ? 'textarea' : 'input', { class: 'ff ff-text', title: label, 'aria-label': label, disabled: f.readOnly, maxlength: f.maxLen || null, style: { ...style, fontSize: fs } });
          el.value = values[f.fieldName] ?? '';
          el.addEventListener('input', () => set(f.fieldName, el.value));
        } else if (f.fieldType === 'Btn' && f.checkBox) {
          el = h('button', { class: `ff ff-check${values[f.fieldName] ? ' on' : ''}`, title: label, 'aria-label': label, 'aria-pressed': String(!!values[f.fieldName]), disabled: f.readOnly, style }, icon('check'));
          el.addEventListener('click', () => {
            set(f.fieldName, !values[f.fieldName]);
            overlay();
          });
        } else if (f.fieldType === 'Btn' && f.radioButton) {
          const on = values[f.fieldName] === f.buttonValue;
          el = h('button', { class: `ff ff-radio${on ? ' on' : ''}`, title: `${label}: ${f.buttonValue}`, 'aria-label': `${label}: ${f.buttonValue}`, disabled: f.readOnly, style }, h('span'));
          el.addEventListener('click', () => {
            set(f.fieldName, f.buttonValue);
            overlay();
          });
        } else if (f.fieldType === 'Ch') {
          el = h(
            'select',
            { class: 'ff ff-select', title: label, 'aria-label': label, disabled: f.readOnly, style: { ...style, fontSize: fs } },
            h('option', { value: '' }, ''),
            (f.options || []).map((o) => h('option', { value: o.exportValue }, o.displayValue ?? o.exportValue)),
          );
          el.value = values[f.fieldName] ?? '';
          el.addEventListener('change', () => set(f.fieldName, el.value));
        }
        return el;
      });
      viewer.layer.replaceChildren(...els.filter(Boolean));
    }

    const reviewBox = h('div', { class: 'md-review', hidden: true });

    // Rellena con "Mis datos" lo que se pueda emparejar, sin pisar lo que ya escribió la persona.
    async function fillWithMine() {
      if (!listaDatos().length) {
        await editarDatos();
        if (!listaDatos().length) return;
      }
      const seen = new Set();
      const campos = [];
      for (const list of Object.values(fieldsByPage)) {
        for (const f of list) {
          if (f.fieldType !== 'Tx' || f.readOnly || seen.has(f.fieldName)) continue;
          seen.add(f.fieldName);
          const label = f.alternativeText || f.fieldName.split('.').pop().replace(/\[\d+\]/g, '').replace(/_/g, ' ');
          campos.push({ name: f.fieldName, label, value: touched.has(f.fieldName) ? 'x' : values[f.fieldName] });
        }
      }
      const hits = emparejar(campos, loadDatos());
      for (const m of hits) set(m.name, m.value);
      overlay();
      const rutBad = hits.some((m) => m.dato === 'RUT' && !rutValido(m.value));
      reviewBox.hidden = false;
      reviewBox.replaceChildren(
        h('p', {}, h('strong', {}, hits.length ? `Rellené ${plural(hits.length, 'campo', 'campos')} con tus datos. Revísalos:` : 'No encontré campos que coincidan con tus datos. Puedes escribirlos tú.')),
        ...(hits.length ? [h('ul', {}, ...hits.map((m) => h('li', { 'data-campo': m.name }, h('strong', {}, `${m.label}: `), m.value)))] : []),
        ...(rutBad ? [h('p', { class: 'md-warn' }, icon('aviso'), AVISO_RUT)] : []),
      );
    }

    async function save() {
      const bytes = await runJob('Guardando el formulario…', async () => {
        const lib = await libDoc(src, { fresh: true });
        const form = lib.getForm();
        const font = await lib.embedFont(PDFLib.StandardFonts.Helvetica);
        const safe = (s) => [...String(s)].map((ch) => { try { font.encodeText(ch); return ch; } catch { return '?'; } }).join('');
        let failed = 0;
        for (const name of touched) {
          const v = values[name];
          try {
            const fld = form.getField(name);
            if (fld instanceof PDFLib.PDFTextField) fld.setText(safe(v || ''));
            else if (fld instanceof PDFLib.PDFCheckBox) v ? fld.check() : fld.uncheck();
            else if (fld instanceof PDFLib.PDFRadioGroup) fld.select(v);
            else if (fld instanceof PDFLib.PDFDropdown || fld instanceof PDFLib.PDFOptionList) v ? fld.select(v) : fld.clear();
          } catch (e) {
            console.warn('campo', name, e);
            failed++;
          }
        }
        form.updateFieldAppearances(font);
        if (flatten) form.flatten();
        if (failed) toast(`${plural(failed, 'campo no se pudo', 'campos no se pudieron')} guardar.`, 'error');
        const out = await lib.save();
        if (!flatten) return out;
        // pdf-lib deja huecos en el índice al fijar el formulario: qpdf lo reescribe limpio.
        const { rewrite } = await import('../qpdf.js');
        return rewrite(out);
      });
      if (!bytes) return;
      shell.setStep(3);
      finish({ blob: pdfBlob(bytes), name: `${baseName(src.name)} (rellenado).pdf`, onMore: () => shell.setStep(2), onMenu: ctx.goMenu });
    }

    function refreshActions() {
      shell.setActions(
        h('p', { class: 'action-info' }, touched.size ? `${plural(touched.size, 'campo completado', 'campos completados')}` : 'Toca los recuadros celestes para escribir'),
        h('button', { class: 'btn btn-primary btn-lg', disabled: !touched.size, onClick: save }, icon('descargar'), 'Guardar y descargar'),
      );
    }

    const zone = dropZone({
      accept: 'application/pdf,.pdf',
      multiple: false,
      title: 'Elige el formulario PDF',
      hint: 'Sirve para PDF con campos rellenables (por ejemplo, formularios oficiales).',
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
      const total = Object.values(fieldsByPage).reduce((n, l) => n + new Set(l.map((f) => f.fieldName)).size, 0);
      if (!total) {
        shell.main.replaceChildren(
          h(
            'section',
            { class: 'work narrow' },
            h('div', { class: 'notice' }, icon('aviso'), h('p', {}, h('strong', {}, 'Este PDF no tiene campos para rellenar. '), 'No pasa nada: puedes escribir encima donde quieras con "Escribir en el PDF".')),
            h('div', { class: 'row' },
              h('button', { class: 'btn btn-primary btn-lg', onClick: () => document.dispatchEvent(new CustomEvent('pdffacil:continuar', { detail: { file, tool: 'escribir' } })) }, icon('texto'), 'Abrirlo en "Escribir en el PDF"'),
              h('button', { class: 'btn btn-ghost', onClick: () => { src = null; draw(); } }, 'Usar otro PDF')),
          ),
        );
        shell.setActions();
        return;
      }
      viewer = createViewer(src, { pan: true, onPage: overlay, badge: (p) => (fieldsByPage[p] ? String(new Set(fieldsByPage[p].map((f) => f.fieldName)).size) : '') });
      const flat = h('input', { type: 'checkbox' });
      flat.addEventListener('change', () => (flatten = flat.checked));
      const pages = Object.keys(fieldsByPage).length;
      shell.main.replaceChildren(
        h(
          'section',
          { class: 'work' },
          tip('mano', h('strong', {}, `Este formulario tiene ${plural(total, 'campo', 'campos')}`), pages > 1 ? ` en ${pages} páginas (el número en cada miniatura). ` : '. ', 'Toca los recuadros celestes y escribe.'),
          h('div', { class: 'row' }, h('button', { class: 'btn btn-soft', 'data-act': 'rellenar', onClick: fillWithMine }, icon('formulario'), 'Rellenar con mis datos'), h('button', { class: 'btn btn-ghost btn-sm', onClick: () => editarDatos() }, 'Cambiar mis datos')),
          reviewBox,
          h('label', { class: 'check-row' }, flat, h('span', {}, 'Que no se pueda cambiar después (deja las respuestas fijas)')),
          viewer.el,
        ),
      );
      viewer.refreshBadges();
      refreshActions();
      // Ir a la primera página que tenga campos
      const first = Math.min(...Object.keys(fieldsByPage).map(Number));
      if (first > 1) setTimeout(() => viewer.goTo(first), 100);
    }

    draw();
    if (ctx.initialFiles?.length) open(ctx.initialFiles);
  },
};
