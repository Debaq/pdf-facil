// Piezas de interfaz compartidas por todas las herramientas.
import { h, icon, toast, UserError, formatSize, download } from './util.js';

const STEPS = ['Elige', 'Revisa', 'Descarga'];

/**
 * Marco de una herramienta: barra superior con "Volver", pasos 1-2-3,
 * zona principal y barra de acciones fija abajo.
 */
export function toolShell(tool, { onBack }) {
  const stepEls = STEPS.map((s, i) =>
    h('li', { class: 'step' }, h('span', { class: 'step-num' }, String(i + 1)), h('span', { class: 'step-label' }, s)),
  );
  const main = h('main', { class: 'tool-main' });
  const actions = h('div', { class: 'actionbar-inner' });
  const actionbar = h('footer', { class: 'actionbar', hidden: true }, actions);
  const root = h(
    'div',
    { class: 'tool', style: { '--tool': tool.color } },
    h(
      'header',
      { class: 'topbar' },
      h('button', { class: 'btn btn-back', onClick: onBack }, icon('atras'), h('span', {}, 'Volver')),
      h('div', { class: 'topbar-title' }, h('span', { class: 'tool-badge' }, icon(tool.icon)), h('h1', {}, tool.title)),
      h('ol', { class: 'steps', 'aria-label': 'Pasos' }, stepEls),
    ),
    main,
    actionbar,
  );
  return {
    root,
    main,
    setStep(n) {
      stepEls.forEach((el, i) => {
        el.classList.toggle('active', i === n - 1);
        el.classList.toggle('done', i < n - 1);
      });
    },
    setActions(...nodes) {
      actions.replaceChildren(...nodes.flat().filter(Boolean));
      actionbar.hidden = nodes.flat().filter(Boolean).length === 0;
    },
  };
}

/** Zona grande para soltar o elegir archivos. */
export function dropZone({ accept, multiple = true, title, hint, filter, onFiles }) {
  const input = h('input', { type: 'file', accept, multiple, hidden: true });
  const handle = (list) => {
    const files = [...list];
    const ok = filter ? files.filter(filter) : files;
    if (ok.length < files.length) toast(`Se ignoraron ${files.length - ok.length} archivo(s) que no sirven aquí.`, 'error');
    if (ok.length) {
      for (const f of ok) if (/\.pdf$/i.test(f.name) || f.type === 'application/pdf') hooks.onPdf?.(f);
      onFiles(multiple ? ok : ok.slice(0, 1));
    }
  };
  input.addEventListener('change', () => {
    handle(input.files);
    input.value = '';
  });
  const zone = h(
    'div',
    { class: 'dropzone', tabindex: '0', role: 'button', onClick: () => input.click() },
    h('div', { class: 'dropzone-icon' }, icon('subir')),
    h('p', { class: 'dropzone-title' }, title),
    h('p', { class: 'dropzone-or' }, 'Arrastra los archivos aquí, o'),
    h('span', { class: 'btn btn-primary btn-lg' }, icon('mas'), multiple ? 'Elegir archivos' : 'Elegir archivo'),
    hint && h('p', { class: 'dropzone-hint' }, hint),
    input,
  );
  zone.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      input.click();
    }
  });
  bindDrop(zone, handle);
  return zone;
}

/** Botón chico "Agregar más" que abre el selector. */
export function addMoreButton({ accept, label, filter, onFiles, multiple = true }) {
  const input = h('input', { type: 'file', accept, multiple, hidden: true });
  input.addEventListener('change', () => {
    const files = [...input.files].filter(filter || (() => true));
    input.value = '';
    if (files.length) {
      for (const f of files) if (/\.pdf$/i.test(f.name) || f.type === 'application/pdf') hooks.onPdf?.(f);
      onFiles(files);
    }
  });
  return h('button', { class: 'btn btn-soft', onClick: () => input.click() }, icon('mas'), label, input);
}

/** Permite soltar archivos sobre un elemento cualquiera. */
export function bindDrop(el, handle) {
  let depth = 0;
  el.addEventListener('dragenter', (e) => {
    if (!e.dataTransfer?.types?.includes('Files')) return;
    e.preventDefault();
    depth++;
    el.classList.add('dragover');
  });
  el.addEventListener('dragover', (e) => {
    if (e.dataTransfer?.types?.includes('Files')) e.preventDefault();
  });
  el.addEventListener('dragleave', () => {
    if (--depth <= 0) {
      depth = 0;
      el.classList.remove('dragover');
    }
  });
  el.addEventListener('drop', (e) => {
    if (!e.dataTransfer?.files?.length) return;
    e.preventDefault();
    depth = 0;
    el.classList.remove('dragover');
    handle(e.dataTransfer.files);
  });
}

/** Ventana encima de todo. Devuelve { el, close }. */
export function modal(content, { dismissable = true, className = '' } = {}) {
  const box = h('div', { class: `modal ${className}`, role: 'dialog', 'aria-modal': 'true' }, content);
  const back = h('div', { class: 'modal-back' }, box);
  const close = () => {
    back.classList.add('closing');
    document.removeEventListener('keydown', onKey);
    setTimeout(() => back.remove(), 160);
  };
  const onKey = (e) => e.key === 'Escape' && dismissable && close();
  if (dismissable) back.addEventListener('click', (e) => e.target === back && close());
  document.addEventListener('keydown', onKey);
  document.body.append(back);
  return { el: box, close };
}

/** Ventana de "trabajando..." con barra de progreso. */
export function busy(text) {
  const label = h('p', { class: 'busy-text' }, text);
  const bar = h('div', { class: 'progress-bar' });
  const detail = h('p', { class: 'busy-detail' }, 'Esto ocurre en tu equipo, no se sube nada.');
  const m = modal(h('div', { class: 'busy' }, h('div', { class: 'spinner' }), label, h('div', { class: 'progress' }, bar), detail), {
    dismissable: false,
  });
  return {
    progress(done, total, msg) {
      bar.style.width = `${Math.round((done / Math.max(total, 1)) * 100)}%`;
      if (msg) detail.textContent = msg;
    },
    close: m.close,
  };
}

/** Ejecuta un trabajo mostrando "trabajando..." y errores amables. */
export async function runJob(text, fn) {
  const b = busy(text);
  try {
    return await fn(b);
  } catch (e) {
    console.error(e);
    showError(e);
    return null;
  } finally {
    b.close();
  }
}

export function showError(e) {
  const msg = e instanceof UserError ? e.message : 'Algo salió mal. Prueba de nuevo, y si sigue pasando, prueba con otro archivo.';
  const m = modal(
    h(
      'div',
      { class: 'result result-error' },
      h('div', { class: 'result-icon' }, icon('aviso')),
      h('h2', {}, 'No se pudo'),
      h('p', {}, msg),
      h('button', { class: 'btn btn-primary btn-lg', onClick: () => m.close() }, 'Entendido'),
    ),
  );
}

/**
 * Descarga el resultado y muestra la pantalla de "¡Listo!".
 * extra: nodo opcional con información adicional (ej. comparación de tamaños).
 */
export const hooks = { recipe: null, onPdf: null }; // los conecta app.js (atajos y recientes)

const MIMES = { pdf: 'application/pdf', zip: 'application/zip', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', txt: 'text/plain' };

/** Botón "Enviar (WhatsApp, correo…)" si el equipo puede compartir archivos; si no, null. */
export function shareButton(blob, name, { label = 'Enviar (WhatsApp, correo…)', cls = 'btn btn-primary btn-lg share-btn' } = {}) {
  try {
    const ext = name.split('.').pop().toLowerCase();
    const file = new File([blob], name, { type: MIMES[ext] || blob.type || 'application/octet-stream' });
    if (!navigator.share || !navigator.canShare?.({ files: [file] })) return null;
    return h(
      'button',
      {
        class: cls,
        onClick: async () => {
          try {
            await navigator.share({ files: [file], title: name });
          } catch (e) {
            if (e?.name === 'AbortError') return; // la persona canceló
            console.error(e);
            toast('No se pudo abrir el menú de enviar. El archivo ya está en tus Descargas.');
          }
        },
      },
      icon('compartir'),
      label,
    );
  } catch {
    return null;
  }
}

export function finish({ blob, name, extra, onMore, onMenu }) {
  const isPdf = name.toLowerCase().endsWith('.pdf');
  const rc = isPdf ? hooks.recipe : null;
  // Atajo en marcha y quedan pasos: no se descarga todavía, se ofrece seguir con el siguiente.
  if (rc && !rc.last) {
    const m = modal(
      h(
        'div',
        { class: 'result' },
        h('div', { class: 'result-icon ok' }, icon('check')),
        h('h2', {}, `Paso ${rc.step} de ${rc.total} listo`),
        h('p', {}, `${rc.title}: sigue "${rc.nextTitle}".`),
        h('p', { class: 'result-file' }, icon('descargar'), h('strong', {}, name), h('span', {}, formatSize(blob.size))),
        h('button', { class: 'btn btn-primary btn-lg continue-btn', onClick: () => { m.close(); rc.next(new File([blob], name, { type: 'application/pdf' })); } }, icon('flecha'), `Seguir: ${rc.nextTitle}`),
        h(
          'div',
          { class: 'result-actions' },
          h('button', { class: 'btn btn-soft', onClick: () => { m.close(); onMore?.(); } }, 'Volver a editar este paso'),
          h('button', { class: 'btn btn-soft', onClick: () => { m.close(); rc.cancel(); onMenu?.(); } }, 'Cancelar el atajo'),
        ),
      ),
    );
    return m;
  }
  download(blob, name);
  if (isPdf) hooks.onPdf?.(new File([blob], name, { type: 'application/pdf' }));
  if (rc) {
    extra = h('div', {}, h('p', { class: 'recipe-done' }, icon('check'), ` Atajo "${rc.title}" completo.`), extra);
    rc.done();
  }
  const m = modal(
    h(
      'div',
      { class: 'result' },
      h('div', { class: 'result-icon ok' }, icon('check')),
      h('h2', {}, '¡Listo!'),
      h('p', {}, 'Tu archivo se descargó:'),
      h('p', { class: 'result-file' }, icon(name.endsWith('.zip') ? 'zip' : 'descargar'), h('strong', {}, name), h('span', {}, formatSize(blob.size))),
      shareButton(blob, name),
      extra,
      h('p', { class: 'muted small' }, 'Lo encuentras en tu carpeta de Descargas.'),
      // Encadenar: el resultado pasa a otra herramienta sin tener que volver a cargarlo.
      isPdf &&
        h(
          'button',
          {
            class: 'btn btn-primary btn-lg continue-btn',
            onClick: () => {
              m.close();
              document.dispatchEvent(new CustomEvent('pdffacil:continuar', { detail: { file: new File([blob], name, { type: 'application/pdf' }) } }));
            },
          },
          icon('flecha'),
          'Seguir con este PDF en otra herramienta',
        ),
      isPdf &&
        h(
          'button',
          {
            class: 'btn btn-soft view-result-btn',
            onClick: async () => {
              const { openViewerOverlay } = await import('./tools/ver.js');
              const file = new File([blob], name, { type: 'application/pdf' });
              openViewerOverlay(file, { onContinue: () => m.close() });
            },
          },
          icon('visor'),
          'Ver el resultado',
        ),
      h(
        'div',
        { class: 'result-actions' },
        h('button', { class: 'btn btn-soft', onClick: () => download(blob, name) }, icon('descargar'), 'Descargar otra vez'),
        h('button', { class: 'btn btn-soft', onClick: () => { m.close(); onMore?.(); } }, 'Seguir editando'),
        h('button', { class: isPdf ? 'btn btn-soft' : 'btn btn-primary', onClick: () => { m.close(); onMenu?.(); } }, 'Volver al menú'),
      ),
    ),
  );
  return m;
}

/** Grupo de opciones grandes (una sola elegida). */
export function choice(options, value, onChange, { className = '' } = {}) {
  const wrap = h('div', { class: `choice ${className}`, role: 'radiogroup' });
  const render = () => {
    wrap.replaceChildren(
      ...options.map((o) =>
        h(
          'button',
          {
            class: `choice-opt${o.value === value ? ' selected' : ''}`,
            role: 'radio',
            'aria-checked': String(o.value === value),
            onClick: () => {
              value = o.value;
              render();
              onChange(value);
            },
          },
          h('span', { class: 'choice-dot' }),
          h('span', { class: 'choice-text' }, h('strong', {}, o.label), o.desc && h('small', {}, o.desc)),
        ),
      ),
    );
  };
  render();
  return wrap;
}

/** Hace que los hijos de `el` se puedan arrastrar para reordenar. */
export function makeSortable(el, onOrder) {
  return Sortable.create(el, {
    animation: 180,
    ghostClass: 'drag-ghost',
    chosenClass: 'drag-chosen',
    dragClass: 'drag-moving',
    delay: 120,
    delayOnTouchOnly: true,
    filter: '.no-drag',
    preventOnFilter: false,
    draggable: '.sortable-item',
    onEnd: () => onOrder([...el.querySelectorAll('.sortable-item')].map((c) => c.dataset.id)),
  });
}

/** Mensaje de ayuda con ícono. */
export const tip = (iconName, ...text) => h('p', { class: 'tip' }, icon(iconName), h('span', {}, ...text));
