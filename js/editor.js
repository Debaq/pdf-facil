// Editor visual para firmar y escribir sobre un PDF (lo usan "Firmar" y "Escribir en el PDF").
import { h, icon, newId, baseName, toast, plural } from './util.js';
import { openPdf, pdfBlob, libDoc, viewport1 } from './pdf.js';
import { dropZone, runJob, finish, showError, tip } from './ui.js';
import { createViewer, pointIn, toPdf } from './viewer.js';
import { savedSignatures, sessionSignatures, rememberSignature } from './firma-pad.js';
import { pickSignature, pickStamp, fechaCL } from './sellos.js';
import { elegirImagen, pedirQr } from './imagen-qr.js';
import { loadDatos, listaDatos, editarDatos, borrarDatos, rutValido, AVISO_RUT } from './misdatos.js';

const COLORS = { negro: [0.1, 0.1, 0.1], azul: [0.1, 0.25, 0.66], rojo: [0.78, 0.12, 0.12] };
const css = (c) => `rgb(${COLORS[c].map((v) => Math.round(v * 255)).join(',')})`;
const FONT = 'Helvetica, Arial, "Liberation Sans", sans-serif';
// Medidas de Helvetica/Arial con line-height 1.2: dónde cae la línea base de la 1.ª línea.
const BASELINE = 0.946;
const LINE = 1.2;

/** Dibuja un ✓ o ✗ como imagen PNG. */
function stampImage(kind, color = 'azul') {
  const c = document.createElement('canvas');
  c.width = c.height = 160;
  const g = c.getContext('2d');
  g.strokeStyle = css(color);
  g.lineWidth = 22;
  g.lineCap = 'round';
  g.lineJoin = 'round';
  g.beginPath();
  if (kind === 'check') {
    g.moveTo(28, 86); g.lineTo(66, 124); g.lineTo(134, 38);
  } else {
    g.moveTo(36, 36); g.lineTo(124, 124); g.moveTo(124, 36); g.lineTo(36, 124);
  }
  g.stroke();
  return c.toDataURL('image/png');
}

const today = () => fechaCL();
const HL_COLOR = [1, 0.92, 0.1];
const NOTE_PAD = 6; // puntos
const MAX_UNDO = 60;
const snap = (list) => list.map((it) => ({ ...it }));
const sameItem = (a, b) => { const ka = Object.keys(a); return ka.length === Object.keys(b).length && ka.every((k) => a[k] === b[k]); };
const sameState = (a, b) => a.length === b.length && a.every((it, i) => sameItem(it, b[i]));
const hasContent = (it) => (it.type === 'text' || it.type === 'note' ? !!it.text.trim() : true);

/** Parte el texto en líneas que caben en `maxW` puntos. */
function wrapLines(font, text, size, maxW) {
  const out = [];
  for (const para of text.split('\n')) {
    let line = '';
    for (const word of para.split(' ')) {
      const t = line ? `${line} ${word}` : word;
      if (font.widthOfTextAtSize(t, size) <= maxW || !line) {
        line = t;
        while (font.widthOfTextAtSize(line, size) > maxW && line.length > 1) {
          let k = line.length - 1;
          while (k > 1 && font.widthOfTextAtSize(line.slice(0, k), size) > maxW) k--;
          out.push(line.slice(0, k));
          line = line.slice(k);
        }
      } else {
        out.push(line);
        line = word;
      }
    }
    out.push(line);
  }
  return out;
}

/** Reemplaza caracteres que la fuente estándar del PDF no puede escribir. */
function safeText(font, s) {
  let out = '';
  for (const ch of s) {
    try {
      font.encodeText(ch);
      out += ch;
    } catch {
      out += ch === '\t' ? '    ' : '?';
    }
  }
  return out;
}

export function editorTool({ id, title, desc, iconName, color, start }) {
  return {
    id,
    title,
    desc,
    icon: iconName,
    color,
    accepts: 'pdf',

    render(shell, ctx) {
      let src = null;
      let viewer = null;
      let items = [];
      let selected = null;
      let placing = null; // { kind, img?, aspect?, text? }
      let lastSignature = null;
      // Historial para deshacer / rehacer (por documento): cada paso es una copia de la lista de cosas.
      let undoStack = [];
      let redoStack = [];
      let lastState = [];
      let textTimer = null;
      const resetHistory = () => { undoStack = []; redoStack = []; lastState = snap(items); clearTimeout(textTimer); };
      function commit() {
        clearTimeout(textTimer);
        const cur = snap(items);
        if (sameState(cur, lastState)) return;
        undoStack.push(lastState);
        if (undoStack.length > MAX_UNDO) undoStack.shift();
        redoStack = [];
        lastState = cur;
        updateUndoBtns();
      }
      function restore(state) {
        items = snap(state);
        lastState = snap(state);
        if (!items.some((x) => x.id === selected)) selected = null;
        placing = null;
        refresh();
      }
      function undo() {
        commit();
        if (!undoStack.length) return;
        redoStack.push(lastState);
        restore(undoStack.pop());
      }
      function redo() {
        commit();
        if (!redoStack.length) return;
        undoStack.push(lastState);
        restore(redoStack.pop());
      }
      const isPdf = (f) => /\.pdf$/i.test(f.name) || f.type === 'application/pdf';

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
        items = [];
        selected = null;
        resetHistory();
        draw();
        if (start === 'firma') setTimeout(startSignature, 300);
      }

      // ---------- Barra de herramientas ----------
      const tipBox = h('div', { class: 'edit-tip' });
      const setTip = () => {
        if (placing) {
          const what = { firma: 'la firma', texto: 'el texto', fecha: 'la fecha', check: 'el ✓', cruz: 'la ✗', sello: 'el sello', nota: 'la nota', imagen: 'la imagen', qr: 'el código QR' }[placing.kind];
          const drag = placing.kind === 'hl' || placing.kind === 'flecha';
          const msg = placing.kind === 'hl' ? 'Arrastra sobre el texto que quieres resaltar.' : placing.kind === 'flecha' ? 'Arrastra desde donde sale la flecha hasta donde apunta.' : `Toca en la hoja donde quieres poner ${what}.`;
          tipBox.replaceChildren(
            tip('mano', h('strong', {}, msg)),
            h('button', { class: 'btn btn-ghost', onClick: () => { placing = null; refresh(); } }, drag ? 'Listo' : 'Cancelar'),
          );
          tipBox.classList.add('placing');
        } else {
          tipBox.classList.remove('placing');
          tipBox.replaceChildren(
            tip('mano', items.length ? 'Arrastra lo que pusiste para moverlo. Tócalo para cambiarlo o borrarlo.' : 'Elige arriba qué quieres agregar y después toca en la hoja.'),
          );
        }
      };

      let asking = false;
      async function startSignature() {
        if (asking) return; // ya hay una ventana de firma abierta
        asking = true;
        const data = await pickSignature();
        asking = false;
        if (!data) return;
        placeSignature(data);
      }
      /** Deja lista una firma para tocar la hoja donde va (también la de "Usar otra vez"). */
      async function placeSignature(data) {
        lastSignature = data;
        rememberSignature(data);
        const img = new Image();
        img.src = data;
        await img.decode();
        placing = { kind: 'firma', img: data, aspect: img.width / img.height };
        refresh();
      }
      async function startStamp() {
        if (asking) return;
        asking = true;
        const st = await pickStamp();
        asking = false;
        if (!st) return;
        placing = { kind: 'sello', img: st.data, aspect: st.aspect };
        refresh();
      }
      async function startImage() {
        // Sin el candado `asking`: si el navegador no avisa cuando se cancela el selector de archivos,
        // quedaría puesto y bloquearía Firma, Sello y QR.
        const r = await elegirImagen();
        if (!r) return;
        placing = { kind: 'imagen', img: r.data, aspect: r.aspect };
        refresh();
      }
      async function startQr() {
        if (asking) return;
        asking = true;
        const r = await pedirQr();
        asking = false;
        if (!r) return;
        placing = { kind: 'qr', img: r.data, aspect: 1 };
        refresh();
      }
      const startPlacing = (p) => () => {
        placing = p;
        refresh();
      };

      const undoBtn = h('button', { class: 'tool-btn', 'data-act': 'deshacer', title: 'Deshacer (Ctrl+Z)', onClick: undo }, icon('deshacer'), h('span', {}, 'Deshacer'));
      const redoBtn = h('button', { class: 'tool-btn', 'data-act': 'rehacer', title: 'Rehacer (Ctrl+Mayús+Z)', onClick: redo }, icon('deshacer'), h('span', {}, 'Rehacer'));
      redoBtn.querySelector('.ico')?.classList.add('flip');
      const updateUndoBtns = () => {
        undoBtn.disabled = !undoStack.length;
        redoBtn.disabled = !redoStack.length;
        const ab = document.querySelectorAll('.act-undo-row [data-act=deshacer-bar], .act-undo-row [data-act=rehacer-bar]');
        ab.forEach((b) => (b.disabled = b.dataset.act === 'deshacer-bar' ? !undoStack.length : !redoStack.length));
      };
      const misDatosBtn = h('button', { class: 'tool-btn', 'data-act': 'misdatos', onClick: () => toggleDatos() }, icon('formulario'), h('span', {}, 'Mis datos'));
      const datosStrip = h('div', { class: 'md-strip', hidden: true });
      let datosOpen = false;
      function drawDatos() {
        datosStrip.hidden = !datosOpen;
        if (!datosOpen) return;
        const list = listaDatos();
        const chips = list.map((d) =>
          h('button', { class: 'md-chip', 'data-dato': d.key, title: `Poner: ${d.value}`, onClick: () => {
            if (d.key === 'rut' && !rutValido(d.value)) toast(AVISO_RUT, 'error');
            placing = { kind: 'texto', text: d.value };
            refresh();
          } }, h('small', {}, d.label), h('span', {}, d.value)));
        datosStrip.replaceChildren(
          ...chips,
          h('button', { class: 'btn btn-ghost btn-sm', onClick: async () => { await editarDatos(); drawDatos(); } }, icon('texto'), 'Editar mis datos'),
          ...(list.length ? [h('button', { class: 'btn btn-ghost btn-sm', onClick: () => { borrarDatos(); toast('Se borraron tus datos de este equipo.'); drawDatos(); } }, icon('borrar'), 'Borrar mis datos de este equipo')] : []),
        );
      }
      async function toggleDatos() {
        if (!datosOpen && !listaDatos().length) {
          await editarDatos(); // todavía no hay nada guardado: se ofrece guardarlos ahí mismo
          if (!listaDatos().length) return;
        }
        datosOpen = !datosOpen;
        drawDatos();
      }
      const toolbar = h(
        'div',
        { class: 'edit-toolbar' },
        h('div', { class: 'undo-group' }, undoBtn, redoBtn),
        h('button', { class: 'tool-btn', onClick: () => startSignature() }, icon('firma'), h('span', {}, 'Firma')),
        h('button', { class: 'tool-btn', onClick: () => startStamp() }, icon('sello'), h('span', {}, 'Sello')),
        h('button', { class: 'tool-btn', 'data-act': 'imagen', onClick: () => startImage() }, icon('imagen'), h('span', {}, 'Imagen')),
        h('button', { class: 'tool-btn', 'data-act': 'qr', onClick: () => startQr() }, icon('qr'), h('span', {}, 'QR')),
        h('button', { class: 'tool-btn', onClick: startPlacing({ kind: 'texto' }) }, icon('texto'), h('span', {}, 'Texto')),
        h('button', { class: 'tool-btn', onClick: startPlacing({ kind: 'fecha' }) }, icon('calendario'), h('span', {}, 'Fecha')),
        h('button', { class: 'tool-btn', onClick: () => { placing = { kind: 'check', img: stampImage('check'), aspect: 1 }; refresh(); } }, icon('check'), h('span', {}, 'Marca ✓')),
        h('button', { class: 'tool-btn', onClick: () => { placing = { kind: 'cruz', img: stampImage('cruz'), aspect: 1 }; refresh(); } }, icon('cerrar'), h('span', {}, 'Marca ✗')),
        h('button', { class: 'tool-btn', onClick: startPlacing({ kind: 'hl' }) }, icon('resaltar'), h('span', {}, 'Resaltar')),
        h('button', { class: 'tool-btn', onClick: startPlacing({ kind: 'flecha' }) }, icon('flecha'), h('span', {}, 'Flecha')),
        h('button', { class: 'tool-btn', onClick: startPlacing({ kind: 'nota' }) }, icon('nota'), h('span', {}, 'Nota')),
        misDatosBtn,
      );
      const sigTools = h('div', { class: 'sig-tools' });
      const refreshSigTools = () => {
        const n = savedSignatures().length + sessionSignatures().length;
        sigTools.replaceChildren(
          ...[
            lastSignature &&
              h('button', { class: 'sig-again', title: 'Poner esta firma otra vez (en esta u otra página)', onClick: () => placeSignature(lastSignature) },
                h('img', { src: lastSignature, alt: 'Última firma usada', class: 'sig-mini' }), 'Usar otra vez'),
            n > 0 && h('button', { class: 'btn btn-ghost btn-sm', onClick: () => startSignature() }, `Mis firmas (${n})`),
          ].filter(Boolean),
        );
      };

      // ---------- Elementos sobre la hoja ----------
      function onLayerDown(e) {
        if (e.target !== viewer.layer) return;
        e.preventDefault(); // si no, el clic le quita el foco al texto recién creado
        if (!placing) {
          selected = null;
          renderLayer();
          return;
        }
        if (placing.kind === 'hl' || placing.kind === 'flecha') return startShape(e);
        // Se pone al levantar el dedo (no al apoyarlo): así, si entra un segundo dedo para hacer zoom,
        // llega un pointercancel y no queda nada puesto por error.
        const layer = viewer.layer;
        layer.setPointerCapture(e.pointerId);
        const end = () => {
          layer.removeEventListener('pointerup', up);
          layer.removeEventListener('pointercancel', end);
        };
        const up = (ev) => {
          end();
          if (placing) placeAt(pointIn(layer, ev));
        };
        layer.addEventListener('pointerup', up);
        layer.addEventListener('pointercancel', end);
      }

      function placeAt(raw) {
        const p = { x: clamp(raw.x, 0, 1), y: clamp(raw.y, 0, 1) };
        const it = { id: newId(), page: viewer.page, kind: placing.kind };
        if (placing.kind === 'nota') {
          Object.assign(it, { type: 'note', text: '', size: 11, w: 0.26, x: clamp(p.x - 0.02, 0, 0.74), y: clamp(p.y - 0.02, 0, 0.95) });
        } else if (placing.img) {
          let w = { firma: 0.28, sello: 0.24, imagen: 0.3, qr: 0.2 }[placing.kind] ?? 0.045;
          let hh = (w * viewer.vp.width) / placing.aspect / viewer.vp.height;
          if (hh > 0.5) { w *= 0.5 / hh; hh = 0.5; } // imágenes muy altas: que no tapen toda la hoja
          Object.assign(it, { type: 'img', img: placing.img, aspect: placing.aspect, w, x: clamp(p.x - w / 2, 0, 1 - w), y: clamp(p.y - hh / 2, 0, 1 - hh) });
        } else {
          Object.assign(it, { type: 'text', text: placing.kind === 'fecha' ? today() : placing.text || '', size: 12, color: 'negro', x: p.x, y: clamp(p.y - 0.01, 0, 0.98) });
        }
        items.push(it);
        selected = it.id;
        placing = null;
        refresh();
        if ((it.type === 'text' || it.type === 'note') && !it.text) {
          const focusText = () => {
            const ed = viewer.layer.querySelector(`[data-id="${it.id}"] .text-edit`);
            ed?.focus();
            setTimeout(() => ed?.isConnected && document.activeElement !== ed && ed.focus(), 0);
          };
          // Celular: con la hoja entera la letra se ve de 6-7 px y no se puede escribir. Se acerca al lugar tocado.
          if (window.innerWidth <= 600 && viewer.zoom < 1.9) {
            const r = viewer.layer.getBoundingClientRect();
            viewer.zoomTo(2.5, r.left + p.x * r.width, r.top + p.y * r.height).then(focusText);
          } else {
            focusText();
          }
        }
      }

      const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

      // Resaltador y flecha: se crean arrastrando sobre la hoja.
      function startShape(e) {
        const layer = viewer.layer;
        const p0 = pointIn(layer, e);
        const kind = placing.kind;
        const it = kind === 'hl'
          ? { id: newId(), page: viewer.page, kind, type: 'hl', x: p0.x, y: p0.y, w: 0, h: 0 }
          : { id: newId(), page: viewer.page, kind, type: 'arrow', x1: p0.x, y1: p0.y, x2: p0.x, y2: p0.y, color: 'rojo' };
        items.push(it);
        layer.setPointerCapture(e.pointerId);
        const move = (ev) => {
          const p = pointIn(layer, ev);
          const px = clamp(p.x, 0, 1);
          const py = clamp(p.y, 0, 1);
          if (kind === 'hl') {
            it.x = Math.min(p0.x, px); it.y = Math.min(p0.y, py);
            it.w = Math.abs(px - p0.x); it.h = Math.abs(py - p0.y);
          } else {
            it.x2 = px; it.y2 = py;
          }
          renderLayer();
        };
        const up = () => {
          layer.removeEventListener('pointermove', move);
          layer.removeEventListener('pointerup', up);
          layer.removeEventListener('pointercancel', up);
          const tiny = kind === 'hl' ? it.w < 0.008 || it.h < 0.004 : Math.hypot((it.x2 - it.x1) * viewer.vp.width, (it.y2 - it.y1) * viewer.vp.height) < 12;
          if (tiny) items = items.filter((x) => x !== it);
          else selected = it.id;
          refresh(); // (refresh guarda el paso en el historial)
        };
        layer.addEventListener('pointermove', move);
        layer.addEventListener('pointerup', up);
        layer.addEventListener('pointercancel', up);
      }

      function dragItem(e, it, el, mode) {
        e.preventDefault();
        e.stopPropagation();
        selected = it.id;
        el.classList.add('selected');
        const r = viewer.layer.getBoundingClientRect();
        const s = { x: e.clientX, y: e.clientY, ix: it.x, iy: it.y, iw: it.w, ih: it.h };
        const target = e.currentTarget;
        target.setPointerCapture(e.pointerId);
        let moved = false;
        const move = (ev) => {
          const dx = (ev.clientX - s.x) / r.width;
          const dy = (ev.clientY - s.y) / r.height;
          if (Math.abs(dx) + Math.abs(dy) > 0.002) moved = true;
          if (mode === 'resize' && it.type === 'hl') {
            it.w = clamp(s.iw + dx, 0.008, 1 - it.x);
            it.h = clamp(s.ih + dy, 0.004, 1 - it.y);
          } else if (mode === 'resize' && it.type === 'note') {
            it.w = clamp(s.iw + dx, 0.08, 1 - it.x);
          } else if (mode === 'resize') {
            it.w = clamp(s.iw + dx, 0.03, 1 - it.x);
            const hh = (it.w * r.width) / it.aspect / r.height;
            if (it.y + hh > 1) it.w = ((1 - it.y) * r.height * it.aspect) / r.width;
          } else {
            const bw = el.offsetWidth / r.width;
            const bh = el.offsetHeight / r.height;
            it.x = clamp(s.ix + dx, 0, Math.max(0, 1 - bw));
            it.y = clamp(s.iy + dy, 0, Math.max(0, 1 - bh));
          }
          place(el, it);
        };
        const up = () => {
          target.removeEventListener('pointermove', move);
          target.removeEventListener('pointerup', up);
          target.removeEventListener('pointercancel', up);
          renderLayer();
          if (moved) commit();
          if (!moved && (it.type === 'text' || it.type === 'note')) el.querySelector('.text-edit')?.focus();
        };
        target.addEventListener('pointermove', move);
        target.addEventListener('pointerup', up);
        target.addEventListener('pointercancel', up);
      }

      function place(el, it) {
        el.style.left = `${it.x * 100}%`;
        el.style.top = `${it.y * 100}%`;
        if (it.type === 'img') {
          el.style.width = `${it.w * 100}%`;
          el.style.aspectRatio = String(it.aspect);
        } else if (it.type === 'hl') {
          el.style.width = `${it.w * 100}%`;
          el.style.height = `${it.h * 100}%`;
        } else if (it.type === 'note') {
          el.style.width = `${it.w * 100}%`;
          el.style.fontSize = `${it.size * viewer.scale}px`;
          el.style.padding = `${NOTE_PAD * viewer.scale}px`;
        } else {
          el.style.fontSize = `${it.size * viewer.scale}px`;
          el.style.color = css(it.color);
        }
      }

      const remove = (it) => {
        items = items.filter((x) => x !== it);
        selected = null;
        refresh();
      };

      function itemEl(it) {
        const isSel = selected === it.id;
        const del = h('button', { class: 'item-del', title: 'Borrar', 'aria-label': 'Borrar', onPointerdown: (e) => e.stopPropagation(), onClick: () => remove(it) }, icon('cerrar'));
        let el;
        if (it.type === 'arrow') return arrowEl(it);
        if (it.type === 'hl') {
          el = h(
            'div',
            { class: `item item-hl${isSel ? ' selected' : ''}`, 'data-id': it.id },
            del,
            h('span', { class: 'item-resize', title: 'Cambiar tamaño', onPointerdown: (e) => dragItem(e, it, el, 'resize') }),
          );
          el.addEventListener('pointerdown', (e) => dragItem(e, it, el, 'move'));
        } else if (it.type === 'img') {
          el = h(
            'div',
            { class: `item item-img${isSel ? ' selected' : ''}`, 'data-id': it.id },
            h('img', { src: it.img, alt: '', draggable: 'false' }),
            del,
            h('span', { class: 'item-resize', title: 'Cambiar tamaño', onPointerdown: (e) => dragItem(e, it, el, 'resize') }),
            isSel && ['firma', 'sello', 'imagen', 'qr'].includes(it.kind) && src.numPages > 1 &&
              h('div', { class: 'item-bar below', onPointerdown: (e) => e.stopPropagation() },
                h('button', { class: 'btn btn-sm btn-soft', onClick: () => copyToAll(it) }, 'Poner en todas las páginas')),
          );
          el.addEventListener('pointerdown', (e) => dragItem(e, it, el, 'move'));
        } else {
          const edit = h('div', { class: 'text-edit', contenteditable: 'plaintext-only', spellcheck: 'false', 'data-placeholder': 'Escribe aquí' });
          if (edit.contentEditable !== 'plaintext-only') edit.contentEditable = 'true';
          edit.textContent = it.text;
          edit.addEventListener('input', () => {
            it.text = edit.innerText.replace(/\n$/, '');
            updateSaveState();
            clearTimeout(textTimer);
            textTimer = setTimeout(commit, 800);
          });
          edit.addEventListener('blur', () => commit());
          edit.addEventListener('focus', () => {
            if (selected !== it.id) {
              selected = it.id;
              viewer.layer.querySelectorAll('.item.selected').forEach((x) => x !== el && x.classList.remove('selected'));
              el.classList.add('selected');
              el.querySelector('.item-bar')?.removeAttribute('hidden');
            }
          });
          edit.addEventListener('pointerdown', (e) => e.stopPropagation());
          const sizeBtn = (d, label) => h('button', { class: 'bar-btn', title: d > 0 ? 'Letra más grande' : 'Letra más chica', onClick: () => { it.size = clamp(it.size + d, 6, 72); place(el, it); commit(); } }, label);
          el = h(
            'div',
            { class: `item ${it.type === 'note' ? 'item-note' : 'item-text'}${isSel ? ' selected' : ''}`, 'data-id': it.id, style: { fontFamily: FONT } },
            h('span', { class: 'item-move', title: 'Mover', onPointerdown: (e) => dragItem(e, it, el, 'move') }, icon('mover')),
            edit,
            del,
            it.type === 'note' && h('span', { class: 'item-resize', title: 'Cambiar ancho', onPointerdown: (e) => dragItem(e, it, el, 'resize') }),
            h('div', { class: 'item-bar', hidden: !isSel, onPointerdown: (e) => e.stopPropagation() },
              sizeBtn(-2, 'A−'), sizeBtn(2, 'A+'),
              ...(it.type === 'note' ? [] : Object.keys(COLORS).map((c) => h('button', { class: 'bar-color', title: c, style: { background: css(c) }, onClick: () => { it.color = c; place(el, it); commit(); } }))),
            ),
          );
        }
        place(el, it);
        return el;
      }

      function arrowEl(it) {
        const NS = 'http://www.w3.org/2000/svg';
        const vp = viewer.vp;
        const sc = viewer.scale;
        const isSel = selected === it.id;
        const P = (k) => [it[`x${k}`] * vp.width, it[`y${k}`] * vp.height];
        const svgEl = (tag, attrs) => {
          const n = document.createElementNS(NS, tag);
          for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, String(v));
          return n;
        };
        const svg = svgEl('svg', { viewBox: `0 0 ${vp.width} ${vp.height}`, preserveAspectRatio: 'none', class: 'arrow-svg' });
        const col = css(it.color);
        const shaft = svgEl('line', { stroke: col, 'stroke-width': 3, 'stroke-linecap': 'round' });
        const head = svgEl('path', { stroke: col, 'stroke-width': 3, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', fill: 'none' });
        const hit = svgEl('line', { stroke: 'transparent', 'stroke-width': 18 / sc, class: 'arrow-hit', 'stroke-linecap': 'round' });
        const h1 = svgEl('circle', { r: 9 / sc, class: 'arrow-handle' });
        const h2 = svgEl('circle', { r: 9 / sc, class: 'arrow-handle' });
        svg.append(shaft, head, hit);
        if (isSel) svg.append(h1, h2);
        const anchor = h('div', { class: 'arrow-anchor', onPointerdown: (e) => e.stopPropagation() });
        const geo = () => {
          const [x1, y1] = P(1);
          const [x2, y2] = P(2);
          for (const n of [shaft, hit]) { n.setAttribute('x1', x1); n.setAttribute('y1', y1); n.setAttribute('x2', x2); n.setAttribute('y2', y2); }
          const ang = Math.atan2(y2 - y1, x2 - x1);
          const L = 16;
          const pt = (d) => `${x2 - L * Math.cos(ang + d)} ${y2 - L * Math.sin(ang + d)}`;
          head.setAttribute('d', `M ${pt(0.5)} L ${x2} ${y2} L ${pt(-0.5)}`);
          h1.setAttribute('cx', x1); h1.setAttribute('cy', y1);
          h2.setAttribute('cx', x2); h2.setAttribute('cy', y2);
          anchor.style.left = `${((it.x1 + it.x2) / 2) * 100}%`;
          anchor.style.top = `${((it.y1 + it.y2) / 2) * 100}%`;
        };
        geo();
        const drag = (e, mode) => {
          e.preventDefault();
          e.stopPropagation();
          selected = it.id;
          const r = viewer.layer.getBoundingClientRect();
          const s0 = { x: e.clientX, y: e.clientY, ...it };
          const target = e.currentTarget;
          target.setPointerCapture(e.pointerId);
          const move = (ev) => {
            const dx = (ev.clientX - s0.x) / r.width;
            const dy = (ev.clientY - s0.y) / r.height;
            if (mode === 'p1' || mode === 'p2') {
              const k = mode === 'p1' ? 1 : 2;
              it[`x${k}`] = clamp(s0[`x${k}`] + dx, 0, 1);
              it[`y${k}`] = clamp(s0[`y${k}`] + dy, 0, 1);
            } else {
              const ddx = clamp(dx, -Math.min(s0.x1, s0.x2), 1 - Math.max(s0.x1, s0.x2));
              const ddy = clamp(dy, -Math.min(s0.y1, s0.y2), 1 - Math.max(s0.y1, s0.y2));
              it.x1 = s0.x1 + ddx; it.x2 = s0.x2 + ddx; it.y1 = s0.y1 + ddy; it.y2 = s0.y2 + ddy;
            }
            geo();
          };
          const up = () => {
            target.removeEventListener('pointermove', move);
            target.removeEventListener('pointerup', up);
            target.removeEventListener('pointercancel', up);
            renderLayer();
            commit();
          };
          target.addEventListener('pointermove', move);
          target.addEventListener('pointerup', up);
          target.addEventListener('pointercancel', up);
        };
        hit.addEventListener('pointerdown', (e) => drag(e, 'move'));
        shaft.addEventListener('pointerdown', (e) => drag(e, 'move'));
        h1.addEventListener('pointerdown', (e) => drag(e, 'p1'));
        h2.addEventListener('pointerdown', (e) => drag(e, 'p2'));
        if (isSel) {
          anchor.append(
            h('div', { class: 'item-bar' }, ...Object.keys(COLORS).map((c) => h('button', { class: 'bar-color', title: c, style: { background: css(c) }, onClick: () => { it.color = c; renderLayer(); commit(); } }))),
            h('button', { class: 'item-del arrow-del', title: 'Borrar', 'aria-label': 'Borrar', onClick: () => remove(it) }, icon('cerrar')),
          );
        }
        return h('div', { class: `item item-arrow${isSel ? ' selected' : ''}`, 'data-id': it.id }, svg, anchor);
      }

      function copyToAll(it) {
        let n = 0;
        for (let p = 1; p <= src.numPages; p++) {
          if (p === it.page) continue;
          items.push({ ...it, id: newId(), page: p });
          n++;
        }
        toast(`Firma puesta en ${plural(n, 'página más', 'páginas más')}.`, 'ok');
        refresh();
      }

      function renderLayer() {
        if (!viewer?.vp) return;
        viewer.layer.classList.toggle('placing', !!placing);
        viewer.layer.replaceChildren(...items.filter((it) => it.page === viewer.page).map(itemEl));
      }

      function refresh() {
        commit();
        setTip();
        drawDatos();
        updateUndoBtns();
        refreshSigTools();
        renderLayer();
        viewer?.refreshBadges();
        // En el celular el Deshacer también va en la barra de abajo, siempre a mano.
        const actU = h('button', { class: 'btn btn-soft btn-sm act-undo', 'data-act': 'deshacer-bar', 'aria-label': 'Deshacer', disabled: !undoStack.length, onClick: undo }, icon('deshacer'), h('span', { class: 'lbl' }, 'Deshacer'));
        const actR = h('button', { class: 'btn btn-soft btn-sm act-undo', 'data-act': 'rehacer-bar', 'aria-label': 'Rehacer', disabled: !redoStack.length, onClick: redo }, icon('deshacer'), h('span', { class: 'lbl' }, 'Rehacer'));
        actR.querySelector('.ico')?.classList.add('flip');
        shell.setActions(
          h('div', { class: 'act-undo-row' }, actU, actR),
          actInfo,
          saveBtn,
        );
        updateSaveState();
      }
      // Botón Guardar y contador: se actualizan también mientras se escribe (sin redibujar la barra).
      const actInfo = h('p', { class: 'action-info' });
      const saveBtn = h('button', { class: 'btn btn-primary btn-lg', onClick: () => save() }, icon('descargar'), 'Guardar y descargar');
      function updateSaveState() {
        const n = items.filter(hasContent).length;
        actInfo.textContent = n ? plural(n, 'cosa agregada', 'cosas agregadas') : 'Aún no agregas nada';
        saveBtn.disabled = !n;
      }

      // ---------- Guardar ----------
      async function save() {
        const bytes = await runJob('Guardando tu PDF…', async (b) => {
          const out = await libDoc(src, { fresh: true });
          const font = await out.embedFont(PDFLib.StandardFonts.Helvetica);
          const embedded = new Map();
          const list = items.filter(hasContent);
          for (let i = 0; i < list.length; i++) {
            const it = list[i];
            b.progress(i, list.length);
            const vp = await viewport1(src, it.page);
            const page = out.getPage(it.page - 1);
            const rot = PDFLib.degrees(vp.rotation);
            const X = it.x * vp.width;
            const Y = it.y * vp.height;
            if (it.type === 'hl') {
              const w = it.w * vp.width;
              const hh = it.h * vp.height;
              const a = toPdf(vp, X, Y + hh);
              // Multiplicar: lo de abajo (el texto) sigue negro y legible, el fondo se tiñe de amarillo.
              page.drawRectangle({ x: a.x, y: a.y, width: w, height: hh, rotate: rot, color: PDFLib.rgb(...HL_COLOR), opacity: 0.8, blendMode: PDFLib.BlendMode.Multiply });
            } else if (it.type === 'arrow') {
              const [x1, y1] = [it.x1 * vp.width, it.y1 * vp.height];
              const [x2, y2] = [it.x2 * vp.width, it.y2 * vp.height];
              const [r, g, bl] = COLORS[it.color];
              const ang = Math.atan2(y2 - y1, x2 - x1);
              const seg = (ax, ay, bx, by) => page.drawLine({ start: toPdf(vp, ax, ay), end: toPdf(vp, bx, by), thickness: 2.2, color: PDFLib.rgb(r, g, bl), lineCap: PDFLib.LineCapStyle.Round });
              seg(x1, y1, x2, y2);
              for (const d of [0.5, -0.5]) seg(x2, y2, x2 - 16 * Math.cos(ang + d), y2 - 16 * Math.sin(ang + d));
            } else if (it.type === 'note') {
              const w = it.w * vp.width;
              const lines = wrapLines(font, safeText(font, it.text), it.size, w - 2 * NOTE_PAD);
              const hh = lines.length * it.size * LINE + 2 * NOTE_PAD;
              const a = toPdf(vp, X, Y + hh);
              page.drawRectangle({ x: a.x, y: a.y, width: w, height: hh, rotate: rot, color: PDFLib.rgb(1, 0.96, 0.6), borderColor: PDFLib.rgb(0.82, 0.68, 0.1), borderWidth: 0.8 });
              lines.forEach((line, k) => {
                if (!line) return;
                const t = toPdf(vp, X + NOTE_PAD, Y + NOTE_PAD + it.size * (BASELINE + k * LINE));
                page.drawText(line, { x: t.x, y: t.y, size: it.size, font, color: PDFLib.rgb(0.1, 0.1, 0.1), rotate: rot });
              });
            } else if (it.type === 'img') {
              if (!embedded.has(it.img)) embedded.set(it.img, it.img.startsWith('data:image/jpeg') ? await out.embedJpg(it.img) : await out.embedPng(it.img));
              const w = it.w * vp.width;
              const hh = w / it.aspect;
              const a = toPdf(vp, X, Y + hh); // esquina de abajo a la izquierda, tal como se ve
              page.drawImage(embedded.get(it.img), { x: a.x, y: a.y, width: w, height: hh, rotate: rot });
            } else {
              const [r, g, bl] = COLORS[it.color];
              safeText(font, it.text).split('\n').forEach((line, k) => {
                if (!line) return;
                const a = toPdf(vp, X, Y + it.size * (BASELINE + k * LINE));
                page.drawText(line, { x: a.x, y: a.y, size: it.size, font, color: PDFLib.rgb(r, g, bl), rotate: rot });
              });
            }
          }
          b.progress(1, 1, 'Guardando…');
          return out.save();
        });
        if (!bytes) return;
        shell.setStep(3);
        finish({ blob: pdfBlob(bytes), name: `${baseName(src.name)} (${id === 'firmar' ? 'firmado' : 'editado'}).pdf`, onMore: () => shell.setStep(2), onMenu: ctx.goMenu });
      }

      const zone = dropZone({
        accept: 'application/pdf,.pdf',
        multiple: false,
        title: start === 'firma' ? 'Elige el PDF que quieres firmar' : 'Elige el PDF en el que quieres escribir',
        hint: start === 'firma' ? 'Después dibujas tu firma y la pones donde quieras.' : 'Sirve para rellenar formularios: escribe nombre, RUT, fecha, marca casillas…',
        filter: isPdf,
        onFiles: open,
      });

      document.addEventListener('keydown', (e) => {
        if (!viewer?.el.isConnected) return;
        if ((e.ctrlKey || e.metaKey) && !e.altKey && ['z', 'y'].includes(e.key.toLowerCase())) {
          const a = document.activeElement;
          // Dentro de un texto o de una ventana, Ctrl+Z es del propio campo.
          if (a?.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(a?.tagName || '') || document.querySelector('.modal-back')) return;
          e.preventDefault();
          if (e.key.toLowerCase() === 'y' || e.shiftKey) redo();
          else undo();
          return;
        }
        if (e.key === 'Escape' && placing) {
          placing = null;
          refresh();
        }
        const it = items.find((x) => x.id === selected);
        if ((e.key === 'Delete' || e.key === 'Backspace') && it && it.type !== 'text' && it.type !== 'note' && !document.activeElement?.isContentEditable) remove(it);
      });

      function draw() {
        if (!src) {
          shell.setStep(1);
          shell.main.replaceChildren(zone);
          shell.setActions();
          return;
        }
        shell.setStep(2);
        viewer = createViewer(src, {
          onPage: () => renderLayer(),
          badge: (p) => {
            const n = items.filter((it) => it.page === p).length;
            return n ? String(n) : '';
          },
        });
        viewer.layer.addEventListener('pointerdown', onLayerDown);
        viewer.layer.classList.add('free'); // los botones de cada elemento pueden salirse de la hoja
        shell.main.replaceChildren(
          h('section', { class: 'work fill-screen' }, h('div', { class: 'edit-head' }, toolbar, sigTools), datosStrip, tipBox, viewer.el),
        );
        refresh();
      }

      draw();
      if (ctx.initialFiles?.length) open(ctx.initialFiles);
    },
  };
}
