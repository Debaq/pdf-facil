// Editor visual para firmar y escribir sobre un PDF (lo usan "Firmar" y "Escribir en el PDF").
import { h, icon, newId, baseName, toast, plural } from './util.js';
import { openPdf, pdfBlob, libDoc, viewport1 } from './pdf.js';
import { dropZone, runJob, finish, showError, tip } from './ui.js';
import { createViewer, pointIn, toPdf } from './viewer.js';
import { askSignature, savedSignature, forgetSignature } from './firma-pad.js';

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

const today = () => new Date().toLocaleDateString('es-CL', { day: '2-digit', month: '2-digit', year: 'numeric' });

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
      let signature = savedSignature();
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
        draw();
        if (start === 'firma') setTimeout(startSignature, 300);
      }

      // ---------- Barra de herramientas ----------
      const tipBox = h('div', { class: 'edit-tip' });
      const setTip = () => {
        if (placing) {
          const what = { firma: 'la firma', texto: 'el texto', fecha: 'la fecha', check: 'el ✓', cruz: 'la ✗' }[placing.kind];
          tipBox.replaceChildren(
            tip('mano', h('strong', {}, `Toca en la hoja donde quieres poner ${what}.`)),
            h('button', { class: 'btn btn-ghost', onClick: () => { placing = null; refresh(); } }, 'Cancelar'),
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
      async function startSignature(force = false) {
        if (asking) return; // ya hay una ventana de firma abierta
        if (!signature || force) {
          asking = true;
          const s = await askSignature();
          asking = false;
          if (!s) return;
          signature = s;
        }
        const img = new Image();
        img.src = signature;
        await img.decode();
        placing = { kind: 'firma', img: signature, aspect: img.width / img.height };
        refresh();
      }

      const toolbar = h(
        'div',
        { class: 'edit-toolbar' },
        h('button', { class: 'tool-btn', onClick: () => startSignature() }, icon('firma'), h('span', {}, 'Firma')),
        h('button', { class: 'tool-btn', onClick: () => { placing = { kind: 'texto' }; refresh(); } }, icon('texto'), h('span', {}, 'Texto')),
        h('button', { class: 'tool-btn', onClick: () => { placing = { kind: 'fecha' }; refresh(); } }, icon('calendario'), h('span', {}, 'Fecha')),
        h('button', { class: 'tool-btn', onClick: () => { placing = { kind: 'check', img: stampImage('check'), aspect: 1 }; refresh(); } }, icon('check'), h('span', {}, 'Marca ✓')),
        h('button', { class: 'tool-btn', onClick: () => { placing = { kind: 'cruz', img: stampImage('cruz'), aspect: 1 }; refresh(); } }, icon('cerrar'), h('span', {}, 'Marca ✗')),
      );
      const sigTools = h('div', { class: 'sig-tools' });
      const refreshSigTools = () => {
        sigTools.replaceChildren(
          ...(signature
            ? [
                h('img', { src: signature, alt: 'Tu firma', class: 'sig-mini' }),
                h('button', { class: 'btn btn-ghost btn-sm', onClick: () => startSignature(true) }, 'Cambiar firma'),
                savedSignature() && h('button', { class: 'btn btn-ghost btn-sm', onClick: () => { forgetSignature(); toast('Tu firma ya no queda guardada en este equipo.'); refreshSigTools(); } }, 'Olvidar firma guardada'),
              ]
            : []
          ).filter(Boolean),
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
        const p = pointIn(viewer.layer, e);
        const it = { id: newId(), page: viewer.page, kind: placing.kind };
        if (placing.img) {
          const w = placing.kind === 'firma' ? 0.28 : 0.045;
          const hh = (w * viewer.vp.width) / placing.aspect / viewer.vp.height;
          Object.assign(it, { type: 'img', img: placing.img, aspect: placing.aspect, w, x: clamp(p.x - w / 2, 0, 1 - w), y: clamp(p.y - hh / 2, 0, 1 - hh) });
        } else {
          Object.assign(it, { type: 'text', text: placing.kind === 'fecha' ? today() : '', size: 12, color: 'negro', x: p.x, y: clamp(p.y - 0.01, 0, 0.98) });
        }
        items.push(it);
        selected = it.id;
        placing = null;
        refresh();
        if (it.type === 'text' && !it.text) {
          const ed = viewer.layer.querySelector(`[data-id="${it.id}"] .text-edit`);
          ed?.focus();
          setTimeout(() => ed?.isConnected && document.activeElement !== ed && ed.focus(), 0);
        }
      }

      const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

      function dragItem(e, it, el, mode) {
        e.preventDefault();
        e.stopPropagation();
        selected = it.id;
        el.classList.add('selected');
        const r = viewer.layer.getBoundingClientRect();
        const s = { x: e.clientX, y: e.clientY, ix: it.x, iy: it.y, iw: it.w };
        const target = e.currentTarget;
        target.setPointerCapture(e.pointerId);
        let moved = false;
        const move = (ev) => {
          const dx = (ev.clientX - s.x) / r.width;
          const dy = (ev.clientY - s.y) / r.height;
          if (Math.abs(dx) + Math.abs(dy) > 0.002) moved = true;
          if (mode === 'resize') {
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
          if (!moved && it.type === 'text') el.querySelector('.text-edit')?.focus();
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
        if (it.type === 'img') {
          el = h(
            'div',
            { class: `item item-img${isSel ? ' selected' : ''}`, 'data-id': it.id },
            h('img', { src: it.img, alt: '', draggable: 'false' }),
            del,
            h('span', { class: 'item-resize', title: 'Cambiar tamaño', onPointerdown: (e) => dragItem(e, it, el, 'resize') }),
            isSel && it.kind === 'firma' && src.numPages > 1 &&
              h('div', { class: 'item-bar below', onPointerdown: (e) => e.stopPropagation() },
                h('button', { class: 'btn btn-sm btn-soft', onClick: () => copyToAll(it) }, 'Poner en todas las páginas')),
          );
          el.addEventListener('pointerdown', (e) => dragItem(e, it, el, 'move'));
        } else {
          const edit = h('div', { class: 'text-edit', contenteditable: 'plaintext-only', spellcheck: 'false', 'data-placeholder': 'Escribe aquí' });
          if (edit.contentEditable !== 'plaintext-only') edit.contentEditable = 'true';
          edit.textContent = it.text;
          edit.addEventListener('input', () => (it.text = edit.innerText.replace(/\n$/, '')));
          edit.addEventListener('focus', () => {
            if (selected !== it.id) {
              selected = it.id;
              viewer.layer.querySelectorAll('.item.selected').forEach((x) => x !== el && x.classList.remove('selected'));
              el.classList.add('selected');
              el.querySelector('.item-bar')?.removeAttribute('hidden');
            }
          });
          edit.addEventListener('pointerdown', (e) => e.stopPropagation());
          const sizeBtn = (d, label) => h('button', { class: 'bar-btn', title: d > 0 ? 'Letra más grande' : 'Letra más chica', onClick: () => { it.size = clamp(it.size + d, 6, 72); place(el, it); } }, label);
          el = h(
            'div',
            { class: `item item-text${isSel ? ' selected' : ''}`, 'data-id': it.id, style: { fontFamily: FONT } },
            h('span', { class: 'item-move', title: 'Mover', onPointerdown: (e) => dragItem(e, it, el, 'move') }, icon('mover')),
            edit,
            del,
            h('div', { class: 'item-bar', hidden: !isSel, onPointerdown: (e) => e.stopPropagation() },
              sizeBtn(-2, 'A−'), sizeBtn(2, 'A+'),
              ...Object.keys(COLORS).map((c) => h('button', { class: 'bar-color', title: c, style: { background: css(c) }, onClick: () => { it.color = c; place(el, it); } })),
            ),
          );
        }
        place(el, it);
        return el;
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
        setTip();
        refreshSigTools();
        renderLayer();
        viewer?.refreshBadges();
        const n = items.filter((it) => it.type === 'img' || it.text.trim()).length;
        shell.setActions(
          h('p', { class: 'action-info' }, n ? `${plural(n, 'cosa agregada', 'cosas agregadas')}` : 'Aún no agregas nada'),
          h('button', { class: 'btn btn-primary btn-lg', disabled: !n, onClick: save }, icon('descargar'), 'Guardar y descargar'),
        );
      }

      // ---------- Guardar ----------
      async function save() {
        const bytes = await runJob('Guardando tu PDF…', async (b) => {
          const out = await libDoc(src, { fresh: true });
          const font = await out.embedFont(PDFLib.StandardFonts.Helvetica);
          const embedded = new Map();
          const list = items.filter((it) => it.type === 'img' || it.text.trim());
          for (let i = 0; i < list.length; i++) {
            const it = list[i];
            b.progress(i, list.length);
            const vp = await viewport1(src, it.page);
            const page = out.getPage(it.page - 1);
            const rot = PDFLib.degrees(vp.rotation);
            const X = it.x * vp.width;
            const Y = it.y * vp.height;
            if (it.type === 'img') {
              if (!embedded.has(it.img)) embedded.set(it.img, await out.embedPng(it.img));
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
        if (e.key === 'Escape' && placing) {
          placing = null;
          refresh();
        }
        const it = items.find((x) => x.id === selected);
        if ((e.key === 'Delete' || e.key === 'Backspace') && it && it.type === 'img' && !document.activeElement?.isContentEditable) remove(it);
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
          h('section', { class: 'work' }, h('div', { class: 'edit-head' }, toolbar, sigTools), tipBox, viewer.el),
        );
        refresh();
      }

      draw();
      if (ctx.initialFiles?.length) open(ctx.initialFiles);
    },
  };
}
