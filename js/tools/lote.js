// Varios PDF a la vez: se eligen varios PDF, una sola acción (achicar, numerar, marca de agua o contraseña)
// y se aplica a todos. Salen en un .zip (o el PDF suelto si es uno solo). Un error en un archivo no frena a los demás.
import { h, icon, plural, baseName, formatSize, newId, toast } from '../util.js';
import { openPdf, lazyThumb, pdfBlob, NeedsPassword } from '../pdf.js';
import { dropZone, addMoreButton, runJob, finish, choice, modal, bindDrop } from '../ui.js';
import { achicarImagenes, achicarPaginas } from './achicar.js';
import { numerarPdf } from './numerar.js';
import { marcaPdf } from './marca.js';

const POSITIONS = ['arriba-izq', 'arriba-centro', 'arriba-der', 'abajo-izq', 'abajo-centro', 'abajo-der'];

const ACTIONS = [
  { value: 'achicar', label: 'Achicar', desc: 'Que pesen menos para enviarlos', suffix: 'achicado', zip: 'PDF achicados', verb: 'Achicando' },
  { value: 'numerar', label: 'Numerar páginas', desc: 'Poner el número en cada página', suffix: 'numerado', zip: 'PDF numerados', verb: 'Numerando' },
  { value: 'marca', label: 'Marca de agua', desc: 'Escribir "COPIA" o "CONFIDENCIAL" en las hojas', suffix: 'con marca de agua', zip: 'PDF con marca de agua', verb: 'Poniendo la marca de agua a' },
  { value: 'clave', label: 'Poner contraseña', desc: 'La misma contraseña para todos', suffix: 'con contraseña', zip: 'PDF con contraseña', verb: 'Poniendo la contraseña a' },
];

const isPdf = (f) => /\.pdf$/i.test(f.name) || f.type === 'application/pdf';

export default {
  id: 'lote',
  title: 'Varios PDF a la vez',
  desc: 'Achicar, numerar, marca de agua o contraseña a todos juntos',
  icon: 'lote',
  color: '#0f766e',
  accepts: 'pdf',

  render(shell, ctx) {
    let items = []; // { id, file, src (null si no se pudo abrir), locked, error }
    let action = 'achicar';
    const opt = {
      achicar: { mode: 'imagenes', level: 'medio' },
      numerar: { pos: 'abajo-centro', format: 'n', size: 'normal', start: 1, skipFirst: false },
      marca: { text: 'CONFIDENCIAL', mode: 'diagonal', color: 'gris', strength: 'media' },
      clave: { p1: '', p2: '' },
    };

    // ---------- Agregar archivos ----------
    async function add(files) {
      await runJob('Abriendo archivos…', async (b) => {
        let i = 0;
        for (const f of files) {
          b.progress(i++, files.length, f.name);
          const it = { id: newId(), file: f, src: null, locked: false, error: null };
          try {
            it.src = await openPdf(f, { allowLocked: true });
          } catch (e) {
            if (e instanceof NeedsPassword) it.locked = true;
            else it.error = 'no se pudo abrir (puede estar dañado)';
          }
          items.push(it);
        }
      });
      draw();
    }

    // ---------- Lista de archivos ----------
    const list = h('div', { class: 'lote-list' });

    function row(it) {
      const thumb = h('div', { class: 'thumb lote-thumb' });
      if (it.src) lazyThumb(thumb, it.src, 1, 90);
      else thumb.append(h('div', { class: 'locked-thumb' }, icon(it.locked ? 'candado' : 'aviso')));
      const meta = it.src
        ? `${plural(it.src.numPages, 'página', 'páginas')} · ${formatSize(it.file.size)}`
        : `${formatSize(it.file.size)} · ${it.locked ? 'tiene contraseña (se saltará)' : it.error}`;
      return h(
        'div',
        { class: `lote-row${it.src ? '' : ' bad'}`, 'data-id': it.id },
        thumb,
        h('div', { class: 'lote-info' }, h('p', { class: 'file-name', title: it.file.name }, it.file.name), h('p', { class: 'file-meta' }, meta)),
        h('button', { class: 'icon-btn danger', type: 'button', title: 'Quitar este PDF', 'aria-label': `Quitar ${it.file.name}`, onClick: () => { items = items.filter((x) => x !== it); draw(); } }, icon('cerrar')),
      );
    }

    const more = addMoreButton({ accept: 'application/pdf,.pdf', label: 'Agregar otro PDF', filter: isPdf, onFiles: add });
    const clear = h('button', { class: 'btn btn-ghost', type: 'button', onClick: () => { items = []; draw(); } }, 'Quitar todos');

    // ---------- Opciones de cada acción ----------
    const optsBox = h('div', { class: 'lote-opts' });
    const err = h('p', { class: 'field-error', role: 'alert' });

    function passField(placeholder, key) {
      const input = h('input', { type: 'password', class: 'input big', placeholder, autocomplete: 'new-password', value: opt.clave[key] });
      input.addEventListener('input', () => (opt.clave[key] = input.value));
      const eye = h('button', { class: 'icon-btn', type: 'button', title: 'Mostrar u ocultar', 'aria-label': 'Mostrar contraseña', onClick: () => (input.type = input.type === 'password' ? 'text' : 'password') }, icon('ojo'));
      return h('div', { class: 'pass-field' }, input, eye);
    }

    function posPicker() {
      const o = opt.numerar;
      const wrap = h('div', { class: 'pos-picker', role: 'radiogroup', 'aria-label': 'Posición' });
      const render = () =>
        wrap.replaceChildren(
          h('div', { class: 'pos-sheet' }, h('span', { class: 'pos-lines' })),
          ...POSITIONS.map((p) =>
            h('button', {
              class: `pos-dot pos-${p}${o.pos === p ? ' selected' : ''}`,
              type: 'button',
              role: 'radio',
              'aria-checked': String(o.pos === p),
              title: p.replace('-', ' ').replace('izq', 'izquierda').replace('der', 'derecha'),
              onClick: () => { o.pos = p; render(); },
            }, o.pos === p ? '1' : ''),
          ),
        );
      render();
      return wrap;
    }

    function drawOpts() {
      err.textContent = '';
      let kids;
      if (action === 'achicar') {
        const o = opt.achicar;
        kids = [
          h('h3', {}, '¿Cómo los achico?'),
          choice(
            [
              { value: 'imagenes', label: 'Achicar solo las fotos (recomendado)', desc: 'El texto queda nítido y se puede copiar.' },
              { value: 'paginas', label: 'Toda la página como foto', desc: 'Para escaneos. El texto se ve menos nítido y no se puede copiar.' },
            ],
            o.mode,
            (v) => { o.mode = v; },
            { className: 'vertical' },
          ),
          h('h3', {}, '¿Cuánto?'),
          choice(
            [
              { value: 'poco', label: 'Un poco', desc: 'Se ven casi igual' },
              { value: 'medio', label: 'Bastante (recomendado)', desc: 'Buen equilibrio entre peso y calidad' },
              { value: 'mucho', label: 'Al máximo', desc: 'Lo más liviano; algo menos nítido' },
            ],
            o.level,
            (v) => { o.level = v; },
            { className: 'vertical' },
          ),
          h('p', { class: 'muted small' }, 'Si un PDF no se puede achicar, se deja igual y te lo aviso al final.'),
        ];
      } else if (action === 'numerar') {
        const o = opt.numerar;
        const skip = h('input', { type: 'checkbox' });
        skip.checked = o.skipFirst;
        skip.addEventListener('change', () => (o.skipFirst = skip.checked));
        kids = [
          h('h3', {}, '¿Dónde va el número?'),
          h('p', { class: 'muted small' }, 'Toca un punto de la hoja.'),
          posPicker(),
          h('h3', {}, '¿Cómo se ve?'),
          choice(
            [
              { value: 'n', label: '1' },
              { value: 'pagina', label: 'Página 1' },
              { value: 'nde', label: '1 de 10' },
              { value: 'paginade', label: 'Página 1 de 10' },
            ],
            o.format,
            (v) => { o.format = v; },
            { className: 'compact' },
          ),
          h('label', { class: 'check-row' }, skip, h('span', {}, 'No numerar la primera página (portada)')),
        ];
      } else if (action === 'marca') {
        const o = opt.marca;
        const input = h('input', { type: 'text', class: 'input wide', value: o.text, maxlength: '40', 'aria-label': 'Texto de la marca' });
        input.addEventListener('input', () => (o.text = input.value));
        const chips = h('div', { class: 'chips' }, ['CONFIDENCIAL', 'COPIA', 'BORRADOR', 'MUESTRA'].map((q) => h('button', { class: 'chip', type: 'button', onClick: () => { input.value = o.text = q; } }, q)));
        kids = [
          h('h3', {}, '¿Qué dice?'),
          input,
          chips,
          h('h3', {}, 'Color'),
          choice([{ value: 'gris', label: 'Gris' }, { value: 'rojo', label: 'Rojo' }, { value: 'azul', label: 'Azul' }], o.color, (v) => { o.color = v; }, { className: 'compact' }),
          h('h3', {}, 'Qué tanto se nota'),
          choice([{ value: 'suave', label: 'Poco' }, { value: 'media', label: 'Medio' }, { value: 'fuerte', label: 'Mucho' }], o.strength, (v) => { o.strength = v; }, { className: 'compact' }),
          h('h3', {}, 'Forma'),
          choice([{ value: 'diagonal', label: 'Grande, cruzada' }, { value: 'repetida', label: 'Repetida' }], o.mode, (v) => { o.mode = v; }, { className: 'compact' }),
        ];
      } else {
        kids = [
          h('h3', {}, 'Elige una contraseña'),
          passField('Contraseña nueva', 'p1'),
          passField('Repite la contraseña', 'p2'),
          h('div', { class: 'notice' }, icon('aviso'), h('p', {}, h('strong', {}, 'Anótala en un lugar seguro. '), 'Es la misma para todos los PDF. Si la olvidas, nadie podrá abrirlos.')),
        ];
      }
      optsBox.replaceChildren(...kids, err);
    }

    // ---------- Proceso ----------
    /** Aplica la acción a un PDF ya abierto. Devuelve { bytes, name, note, same }. */
    async function run1(it, onP) {
      const A = ACTIONS.find((a) => a.value === action);
      const outName = `${baseName(it.file.name)} (${A.suffix}).pdf`;
      if (action === 'achicar') {
        const o = opt.achicar;
        const bytes = o.mode === 'imagenes' ? await achicarImagenes(it.src, o.level, onP) : await achicarPaginas(it.src, o.level, onP);
        if (1 - bytes.length / it.file.size < 0.05) {
          return { bytes: new Uint8Array(await it.file.arrayBuffer()), name: it.file.name, note: `no se pudo achicar más (${formatSize(it.file.size)}); se dejó el original`, same: true };
        }
        return { bytes, name: outName, note: `${formatSize(it.file.size)} → ${formatSize(bytes.length)} (${Math.round((1 - bytes.length / it.file.size) * 100)}% menos)` };
      }
      if (action === 'numerar') return { bytes: await numerarPdf(it.src, opt.numerar, onP), name: outName, note: 'numerado' };
      if (action === 'marca') return { bytes: await marcaPdf(it.src, opt.marca, onP), name: outName, note: 'marca de agua puesta' };
      const { encrypt } = await import('../qpdf.js');
      onP(0, 1, 'Poniendo la contraseña…');
      return { bytes: await encrypt(it.src.bytes, opt.clave.p1), name: outName, note: 'con contraseña' };
    }

    function validate() {
      err.textContent = '';
      if (action === 'marca' && !opt.marca.text.trim()) {
        toast('Escribe el texto de la marca de agua.', 'error');
        return false;
      }
      if (action === 'clave') {
        const { p1, p2 } = opt.clave;
        if (p1.length < 4) {
          err.textContent = 'La contraseña debe tener al menos 4 letras o números.';
          return false;
        }
        if (p1 !== p2) {
          err.textContent = 'Las dos contraseñas no son iguales. Escríbelas de nuevo.';
          return false;
        }
      }
      return true;
    }

    async function go() {
      if (!validate()) return;
      const A = ACTIONS.find((a) => a.value === action);
      const batch = items.slice();
      const results = []; // { it, out?, same?, text }
      await runJob(`${A.verb} tus PDF…`, async (b) => {
        const n = batch.length;
        for (let i = 0; i < n; i++) {
          const it = batch[i];
          const head = `Archivo ${i + 1} de ${n}: ${it.file.name}`;
          b.progress(i, n, head);
          if (!it.src) {
            results.push({ it, text: it.locked ? 'saltado: tiene contraseña' : `saltado: ${it.error}` });
            continue;
          }
          try {
            const r = await run1(it, (d, t, msg) => b.progress(i + Math.min(d / Math.max(t, 1), 1), n, msg ? `${head} — ${msg}` : head));
            results.push({ it, out: r, same: r.same, text: r.note });
          } catch (e) {
            console.error(e);
            results.push({ it, text: `error: ${e?.userMessage || (e?.constructor?.name === 'UserError' ? e.message : 'no se pudo procesar este archivo')}` });
          }
        }
        b.progress(n, n, 'Preparando la descarga…');
      });
      if (results.length !== batch.length) return; // falló el trabajo entero (ya se avisó)

      const outs = results.filter((r) => r.out);
      const summary = summaryNode(results);
      if (!outs.length) {
        const m = modal(
          h('div', { class: 'result' },
            h('div', { class: 'result-icon warn' }, icon('aviso')),
            h('h2', {}, 'No se pudo con ninguno'),
            summary,
            h('button', { class: 'btn btn-primary btn-lg', onClick: () => m.close() }, 'Entendido'),
          ),
        );
        return;
      }
      let blob, name;
      if (outs.length === 1) {
        blob = pdfBlob(outs[0].out.bytes);
        name = outs[0].out.name;
      } else {
        const zip = new JSZip();
        const used = new Set();
        for (const r of outs) {
          let nm = r.out.name;
          for (let k = 2; used.has(nm.toLowerCase()); k++) nm = r.out.name.replace(/\.pdf$/i, ` (${k}).pdf`);
          used.add(nm.toLowerCase());
          zip.file(nm, r.out.bytes);
        }
        blob = await zip.generateAsync({ type: 'blob', compression: 'STORE' });
        name = `${A.zip}.zip`;
      }
      shell.setStep(3);
      finish({ blob, name, extra: summary, onMore: () => shell.setStep(2), onMenu: ctx.goMenu });
    }

    function summaryNode(results) {
      const okN = results.filter((r) => r.out).length;
      const bad = results.length - okN;
      return h(
        'div',
        { class: 'lote-summary' },
        h('p', { class: 'lote-count' }, `${plural(okN, 'archivo listo', 'archivos listos')}${bad ? ` · ${plural(bad, 'sin procesar', 'sin procesar')}` : ''}`),
        h(
          'ul',
          {},
          results.map((r) =>
            h(
              'li',
              { class: r.out && !r.same ? 'ok' : r.out ? 'same' : 'bad' },
              icon(r.out && !r.same ? 'check' : 'aviso'),
              h('span', {}, h('strong', {}, r.it.file.name), h('small', {}, r.text)),
            ),
          ),
        ),
      );
    }

    // ---------- Pantalla ----------
    const zone = dropZone({
      accept: 'application/pdf,.pdf',
      title: 'Elige los PDF a los que quieres hacerles lo mismo',
      hint: 'Puedes elegir varios a la vez: mantén apretada la tecla Ctrl mientras haces clic.',
      filter: isPdf,
      onFiles: add,
    });

    const actionChoice = h('div', {});
    function drawChoice() {
      actionChoice.replaceChildren(
        choice(ACTIONS.map(({ value, label, desc }) => ({ value, label, desc })), action, (v) => { action = v; drawOpts(); drawActions(); }, { className: 'vertical lote-actions' }),
      );
    }
    const left = h('div', { class: 'lote-col' }, h('h3', {}, 'Tus PDF'), list, h('div', { class: 'row' }, more, clear));
    const right = h('div', { class: 'lote-col' }, h('h3', {}, '¿Qué quieres hacer con todos?'), actionChoice, optsBox);
    const work = h('section', { class: 'work lote' }, h('div', { class: 'lote-grid' }, left, right));
    bindDrop(work, (fl) => add([...fl].filter(isPdf)));

    function drawActions() {
      const usable = items.filter((i) => i.src).length;
      const A = ACTIONS.find((a) => a.value === action);
      shell.setActions(
        h('p', { class: 'action-info' }, `${plural(items.length, 'PDF', 'PDF')}${usable < items.length ? ` · ${items.length - usable} se saltará` : ''}`),
        h('button', { class: 'btn btn-primary btn-lg lote-go', disabled: !items.length, onClick: go }, icon('descargar'), `${A.label} a todos y descargar`),
      );
    }

    function draw() {
      if (!items.length) {
        shell.setStep(1);
        shell.main.replaceChildren(zone);
        shell.setActions();
        return;
      }
      shell.setStep(2);
      list.replaceChildren(...items.map(row));
      clear.hidden = items.length < 2;
      if (!optsBox.childNodes.length) {
        drawChoice();
        drawOpts();
      }
      if (shell.main.firstChild !== work) shell.main.replaceChildren(work);
      drawActions();
    }

    draw();
    if (ctx.initialFiles?.length) add(ctx.initialFiles);
    else if (ctx.initialFiles) toast('Ese archivo no sirve para esta herramienta.', 'error');
  },
};
