// Escanear con el celular: foto → detectar la hoja → enderezar y limpiar → PDF de varias hojas.
import { h, icon, newId, plural, toast, nextFrame, UserError } from '../util.js';
import { pdfBlob, canvasToBlob, isImageFile } from '../pdf.js';
import { runJob, finish, makeSortable, tip, choice, showError, bindDrop } from '../ui.js';
import { loadPhoto, detectQuad, defaultQuad, processPage, rotateCanvas, outline, SIDES, DEFAULT_ADJ } from '../scan.js';
import { capturePhoto, hasCamera } from '../camara.js';

const SHEETS = { a4: [595.28, 841.89], carta: [612, 792] };
const SHEET_MM = { a4: [210, 297], carta: [215.9, 279.4] };
const MM = 72 / 25.4; // puntos por milímetro
const CARD = [85.6, 53.98]; // cédula / tarjeta (ID-1)
const KINDS = [
  { value: 'hoja', label: 'Hoja completa' },
  { value: 'tarjeta', label: 'Cédula/carnet' },
  { value: 'otro', label: 'Otro tamaño' },
];

/** Tamaño real en mm (ya girado) de un escaneo que no es hoja completa; null si es hoja completa. */
function realSize(p) {
  const side = p.rotate % 180 !== 0;
  const w = side ? p.h : p.w;
  const hh = side ? p.w : p.h;
  if (p.kind === 'tarjeta') return w >= hh ? [...CARD] : [CARD[1], CARD[0]];
  if (p.kind === 'otro') {
    const W = (p.cm || 10) * 10;
    return [W, (W * hh) / w];
  }
  return null;
}

/** Al escanear: si tiene proporción de cédula, se marca como tal. */
function guessKind(w, hh) {
  const r = Math.max(w, hh) / Math.min(w, hh);
  return Math.abs(r / 1.5858 - 1) < 0.05 ? 'tarjeta' : 'hoja';
}

/** Lo mismo pero mirando las esquinas detectadas en la foto (antes de procesar). */
function looksLikeCard(photo, q) {
  const P = q.map(([x, y]) => [x * photo.width, y * photo.height]);
  const d = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  const w = Math.max(d(P[0], P[1]), d(P[3], P[2]));
  const hh = Math.max(d(P[0], P[3]), d(P[1], P[2]));
  return guessKind(w, hh) === 'tarjeta';
}
// Una cédula en "Documento" (blanco y negro duro) pierde la foto: parte en "Color".
const modeFor = (photo, q, mode) => (looksLikeCard(photo, q) && mode === 'documento' ? 'color' : mode);
const MODES = [
  { value: 'documento', label: 'Documento', desc: 'Blanco y negro nítido' },
  { value: 'boleta', label: 'Boleta', desc: 'Letra pálida, bien negra' },
  { value: 'gris', label: 'Gris', desc: 'Suave, para fotos' },
  { value: 'color', label: 'Color', desc: 'Con sus colores' },
  { value: 'original', label: 'Sin cambios', desc: 'Solo enderezada' },
];
const touch = matchMedia('(pointer: coarse)').matches;
// En el celular se usa la cámara del teléfono (mejor foto); en el PC, la webcam en vivo.
const webcam = !touch && hasCamera();
const canShoot = touch || webcam;

async function readPhoto(file, maxSide) {
  try {
    return await loadPhoto(file, maxSide);
  } catch {
    throw new UserError(`No se pudo leer la foto "${file.name}". Si es de iPhone (HEIC), envíatela como JPG.`);
  }
}

export default {
  id: 'escanear',
  title: 'Escanear',
  desc: 'Foto de una hoja → PDF derechito y limpio',
  icon: 'escanear',
  color: '#0d9488',
  accepts: 'image',

  render(shell, ctx) {
    let pages = []; // { id, file, quad, mode, rotate, blob, thumb, w, h }
    let sheet = 'a4';
    let together = true; // cédulas y objetos: varios en la misma hoja
    let layout = null; // { sig, sheets }
    let lastMode = 'documento';
    let lastAdj = { ...DEFAULT_ADJ };
    let lastClean = true; // quitar dedos y sombras de los bordes

    // ---------- Entradas de fotos ----------
    const camInput = h('input', { type: 'file', accept: 'image/*', capture: 'environment', hidden: true });
    const galInput = h('input', { type: 'file', accept: 'image/*', multiple: true, hidden: true });
    // cont = flujo continuo (sin editor entre foto y foto); si no, una sola con el editor de bordes
    let cont = true;
    camInput.addEventListener('change', async () => {
      const f = camInput.files[0];
      camInput.value = '';
      if (!f) return;
      if (cont) {
        await addMany([f], { silent: true });
        showCont();
      } else editNew(f);
    });
    galInput.addEventListener('change', () => {
      const fs = [...galInput.files].filter(isImageFile);
      galInput.value = '';
      if (fs.length === 1) editNew(fs[0]);
      else if (fs.length) addMany(fs);
    });
    /** Escanear seguidas: en el PC la cámara queda abierta; en el celular se vuelve a abrir con un toque. */
    const takePhoto = async () => {
      cont = true;
      if (touch) return camInput.click();
      if (!webcam) return galInput.click();
      const f = await capturePhoto({ many: true });
      if (Array.isArray(f) && f.length) {
        await addMany(f, { silent: true });
        finishBatch();
      }
    };
    /** Una sola foto, con el editor de bordes antes de guardarla. */
    const takeOne = async () => {
      cont = false;
      if (touch) return camInput.click();
      const f = await capturePhoto();
      if (f) editNew(f);
    };
    /** Al terminar de sacar fotos: si son solo cédulas, directo a armar las hojas. */
    const finishBatch = () => (pages.length && sheet !== 'foto' && pages.every((p) => realSize(p)) ? showLayout() : showList());
    const pickPhotos = () => galInput.click();

    /** Varias fotos de una vez: se procesan solas; después se puede ajustar cada una. */
    async function addMany(files, { silent = false } = {}) {
      await runJob('Escaneando las fotos…', async (b) => {
        for (let i = 0; i < files.length; i++) {
          b.progress(i, files.length, `Foto ${i + 1} de ${files.length}`);
          try {
            const photo = await readPhoto(files[i], 3000);
            const quad = detectQuad(photo);
            const isCard = looksLikeCard(photo, quad);
            const page = { id: newId(), file: files[i], quad, mode: modeFor(photo, quad, lastMode), adj: { ...lastAdj }, rotate: 0, clean: lastClean && !isCard, review: JSON.stringify(quad) === JSON.stringify(defaultQuad()) };
            await bake(page, photo);
            pages.push(page);
          } catch (e) {
            showError(e);
          }
          await nextFrame();
        }
      });
      if (silent) return;
      showList();
      if (files.length > 1) toast('Listo. Toca una hoja si quieres ajustar sus bordes.', 'ok');
    }

    /** Procesa a resolución final y guarda como JPEG (no se guardan imágenes gigantes en memoria). */
    async function bake(page, photo) {
      photo ??= await readPhoto(page.file, 3000);
      const c = processPage(photo, { quad: page.quad, extra: page.extra, mode: page.mode, adj: page.adj, clean: page.clean && page.kind !== 'tarjeta' }, 2480);
      page.blob = await canvasToBlob(c, 'image/jpeg', ['documento', 'boleta', 'gris'].includes(page.mode) ? 0.82 : 0.86);
      page.w = c.width;
      page.h = c.height;
      page.kind ??= guessKind(c.width, c.height);
      const t = document.createElement('canvas');
      const k = 300 / Math.max(c.width, c.height);
      t.width = Math.round(c.width * k);
      t.height = Math.round(c.height * k);
      t.getContext('2d').drawImage(c, 0, 0, t.width, t.height);
      page.thumb = t.toDataURL('image/jpeg', 0.8);
      c.width = c.height = 0;
    }

    // ---------- Editor de bordes ----------
    async function editNew(file) {
      const photo = await runJob('Buscando la hoja…', async () => {
        try {
          return await readPhoto(file, 2000);
        } catch (e) {
          showError(e);
          return null;
        }
      });
      if (!photo) return;
      const quad = detectQuad(photo);
      openEditor({ id: newId(), file, quad, mode: modeFor(photo, quad, lastMode), adj: { ...lastAdj }, rotate: 0, clean: lastClean && !looksLikeCard(photo, quad) }, photo, true);
    }

    async function editExisting(page) {
      const photo = await runJob('Abriendo…', () => readPhoto(page.file, 2000));
      if (photo) openEditor(page, photo, false);
    }

    function openEditor(page, photo, isNew) {
      shell.setStep(2);
      const quad = page.quad.map((p) => [...p]);
      const extra = Object.fromEntries(SIDES.map((sd) => [sd, (page.extra?.[sd] || []).map((p) => [...p])]));
      const adj = { ...DEFAULT_ADJ, ...(page.adj || lastAdj) };
      let mode = page.mode;
      let rotate = page.rotate;
      let clean = page.clean ?? lastClean;
      const clamp01 = (v) => Math.min(1, Math.max(0, v));

      // Foto con el contorno de la hoja
      const shown = h('canvas', { class: 'scan-photo' });
      shown.width = photo.width;
      shown.height = photo.height;
      shown.getContext('2d').drawImage(photo, 0, 0);
      const NS = 'http://www.w3.org/2000/svg';
      const svg = document.createElementNS(NS, 'svg');
      svg.setAttribute('viewBox', '0 0 1 1');
      svg.setAttribute('preserveAspectRatio', 'none');
      svg.setAttribute('class', 'scan-svg');
      const shade = document.createElementNS(NS, 'path');
      shade.setAttribute('class', 'scan-shade');
      shade.setAttribute('fill-rule', 'evenodd');
      const poly = document.createElementNS(NS, 'polygon');
      poly.setAttribute('class', 'scan-poly');
      svg.append(shade, poly);
      const handleLayer = h('div', { class: 'scan-handles' });
      const loupe = h('canvas', { class: 'scan-loupe', width: 240, height: 240, hidden: true });
      const box = h('div', { class: 'scan-box' }, shown, svg, handleLayer, loupe);

      const drawOutline = () => {
        const pts = outline(quad, extra);
        const str = pts.map((p) => `${p.x},${p.y}`).join(' ');
        poly.setAttribute('points', str);
        shade.setAttribute('d', `M0,0H1V1H0Z M${pts.map((p) => `${p.x},${p.y}`).join(' L')} Z`);
        return pts;
      };

      // Puntos: 4 esquinas (fijas) + los que se agregan en los bordes
      const pointRef = (ref) => (ref.kind === 'corner' ? quad[ref.i] : extra[ref.side][ref.i]);
      function drawHandles() {
        const pts = drawOutline();
        handleLayer.replaceChildren(
          ...pts.map((ref) => {
            const el = h('span', {
              class: `scan-handle${ref.kind === 'extra' ? ' extra' : ''}`,
              title: ref.kind === 'extra' ? 'Doble clic para quitar este punto' : 'Esquina',
              style: { left: `${ref.x * 100}%`, top: `${ref.y * 100}%` },
            });
            el.addEventListener('pointerdown', (e) => grab(e, el, ref));
            return el;
          }),
        );
      }

      const lg = loupe.getContext('2d');
      const showLoupe = ([x, y]) => {
        const Z = 3;
        const rect = box.getBoundingClientRect();
        const px = (photo.width / rect.width) * (loupe.width / 2 / Z); // media ventana en px de la foto
        lg.fillStyle = '#222';
        lg.fillRect(0, 0, loupe.width, loupe.height);
        lg.drawImage(photo, x * photo.width - px, y * photo.height - px, px * 2, px * 2, 0, 0, loupe.width, loupe.height);
        lg.strokeStyle = '#0d9488';
        lg.lineWidth = 3;
        lg.beginPath();
        lg.moveTo(loupe.width / 2, 0); lg.lineTo(loupe.width / 2, loupe.height);
        lg.moveTo(0, loupe.height / 2); lg.lineTo(loupe.width, loupe.height / 2);
        lg.stroke();
        loupe.hidden = false;
        // La lupa va al lado contrario del dedo para que no la tape
        loupe.style.left = x < 0.5 ? 'auto' : '8px';
        loupe.style.right = x < 0.5 ? '8px' : 'auto';
        loupe.style.top = y < 0.5 ? 'auto' : '8px';
        loupe.style.bottom = y < 0.5 ? '8px' : 'auto';
      };

      // Doble clic / doble toque (sirve igual con mouse y con el dedo)
      let lastTap = { t: 0, x: 0, y: 0, key: null };
      const isDouble = (e, key) => {
        const now = performance.now();
        const dbl = now - lastTap.t < 380 && Math.hypot(e.clientX - lastTap.x, e.clientY - lastTap.y) < 24 && lastTap.key === key;
        lastTap = dbl ? { t: 0, x: 0, y: 0, key: null } : { t: now, x: e.clientX, y: e.clientY, key };
        return dbl;
      };

      function grab(e, el, ref) {
        e.preventDefault();
        e.stopPropagation();
        if (ref.kind === 'extra' && isDouble(e, `${ref.side}${ref.i}`)) {
          extra[ref.side].splice(ref.i, 1);
          drawHandles();
          updatePreview();
          return;
        }
        el.setPointerCapture(e.pointerId);
        el.classList.add('active');
        const p = pointRef(ref);
        const move = (ev) => {
          const r = box.getBoundingClientRect();
          p[0] = clamp01((ev.clientX - r.left) / r.width);
          p[1] = clamp01((ev.clientY - r.top) / r.height);
          el.style.left = `${p[0] * 100}%`;
          el.style.top = `${p[1] * 100}%`;
          drawOutline();
          showLoupe(p);
        };
        const up = () => {
          el.removeEventListener('pointermove', move);
          el.removeEventListener('pointerup', up);
          el.removeEventListener('pointercancel', up);
          el.classList.remove('active');
          loupe.hidden = true;
          drawHandles(); // el orden de los puntos puede cambiar
          updatePreview();
        };
        el.addEventListener('pointermove', move);
        el.addEventListener('pointerup', up);
        el.addEventListener('pointercancel', up);
        showLoupe(p);
      }

      // Doble clic sobre un borde: agrega un punto ahí
      box.addEventListener('pointerdown', (e) => {
        if (e.target.closest('.scan-handle')) return;
        if (!isDouble(e, 'borde')) return;
        const r = box.getBoundingClientRect();
        const P = [(e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height];
        const pts = outline(quad, extra);
        let best = null;
        for (let k = 0; k < pts.length; k++) {
          const a = pts[k], b = pts[(k + 1) % pts.length];
          // distancia en píxeles de pantalla al tramo a→b
          const ax = a.x * r.width, ay = a.y * r.height, bx = b.x * r.width, by = b.y * r.height;
          const px = P[0] * r.width, py = P[1] * r.height;
          const L2 = (bx - ax) ** 2 + (by - ay) ** 2 || 1;
          const t = Math.max(0, Math.min(1, ((px - ax) * (bx - ax) + (py - ay) * (by - ay)) / L2));
          const d = Math.hypot(px - (ax + t * (bx - ax)), py - (ay + t * (by - ay)));
          if (!best || d < best.d) best = { d, side: a.next };
        }
        if (!best || best.d > 28) return toast('Haz doble clic justo sobre la línea del borde para agregar un punto.');
        extra[best.side].push([clamp01(P[0]), clamp01(P[1])]);
        drawHandles();
        updatePreview();
      });
      drawHandles();

      // Vista previa del resultado
      const preview = h('canvas', { class: 'scan-preview' });
      let prevTimer;
      const state = () => ({ quad, extra, mode, adj, rotate, clean });
      const updatePreview = (delay = 60) => {
        clearTimeout(prevTimer);
        prevTimer = setTimeout(() => {
          const c = processPage(photo, state(), 900);
          preview.width = c.width;
          preview.height = c.height;
          preview.getContext('2d').drawImage(c, 0, 0);
        }, delay);
      };
      updatePreview();

      const cleanBox = h('input', { type: 'checkbox', checked: clean });
      const cleanRow = h('label', { class: 'check-row scan-clean', title: 'Borra dedos y sombras oscuras que quedaron pegados al borde de la hoja' }, cleanBox, h('span', {}, 'Limpiar bordes (dedos y sombras)'));
      const syncClean = () => (cleanRow.hidden = mode === 'original');
      cleanBox.addEventListener('change', () => { clean = cleanBox.checked; updatePreview(); });
      const modes = choice(MODES, mode, (v) => { mode = v; syncClean(); updatePreview(); }, { className: 'compact scan-modes' });
      syncClean();

      // Brillo y contraste
      const slider = (key, label, left, right) => {
        const out = h('output', { class: 'slider-val' }, '');
        const input = h('input', { type: 'range', min: '-50', max: '50', step: '1', value: String(adj[key]), 'aria-label': label });
        const show = () => (out.textContent = adj[key] > 0 ? `+${adj[key]}` : String(adj[key]));
        input.addEventListener('input', () => {
          adj[key] = Number(input.value);
          show();
          updatePreview(120);
        });
        input.addEventListener('dblclick', () => {
          adj[key] = 0;
          input.value = '0';
          show();
          updatePreview();
        });
        show();
        return { input, el: h('label', { class: 'slider' }, h('span', { class: 'slider-head' }, h('strong', {}, label), out), input, h('span', { class: 'slider-ends' }, h('small', {}, left), h('small', {}, right))) };
      };
      const sBr = slider('brillo', 'Brillo', 'Más oscuro', 'Más claro');
      const sCt = slider('contraste', 'Contraste', 'Más suave', 'Más marcado');
      const resetAdj = () => {
        Object.assign(adj, DEFAULT_ADJ);
        sBr.input.value = sCt.input.value = '0';
        sBr.input.dispatchEvent(new Event('input'));
        sCt.input.dispatchEvent(new Event('input'));
      };

      const resetEdges = (q) => {
        quad.splice(0, 4, ...q);
        for (const sd of SIDES) extra[sd] = [];
        drawHandles();
        updatePreview();
      };
      const left = h(
        'div',
        { class: 'scan-left' },
        tip('mano', 'Arrastra los puntos hasta las esquinas de la hoja. ', h('strong', {}, '¿Hoja doblada o curva?'), ' Haz doble clic sobre el borde para agregar un punto y llévalo hasta el borde real.'),
        box,
        h(
          'div',
          { class: 'toolbar' },
          h('button', { class: 'btn btn-soft btn-sm', onClick: () => resetEdges(detectQuad(photo)) }, icon('magia'), 'Detectar de nuevo'),
          h('button', { class: 'btn btn-soft btn-sm', onClick: () => resetEdges([[0, 0], [1, 0], [1, 1], [0, 1]]) }, 'Toda la foto'),
          h('button', { class: 'btn btn-ghost btn-sm', onClick: () => { for (const sd of SIDES) extra[sd] = []; drawHandles(); updatePreview(); } }, 'Quitar puntos extra'),
        ),
      );
      const right = h(
        'div',
        { class: 'scan-right' },
        h('h3', {}, 'Así queda'),
        h('div', { class: 'scan-preview-box' }, preview),
        h('button', { class: 'btn btn-soft btn-sm', onClick: () => { rotate = (rotate + 90) % 360; updatePreview(); } }, icon('girar'), 'Girar'),
        h('h3', { class: 'scan-modes-title' }, 'Cómo se ve'),
        modes,
        cleanRow,
        h('div', { class: 'sliders' }, sBr.el, sCt.el, h('button', { class: 'btn btn-ghost btn-sm', onClick: resetAdj }, icon('deshacer'), 'Restablecer')),
      );
      shell.main.replaceChildren(h('section', { class: 'scan-editor' }, left, right));

      const done = async () => {
        const ok = await runJob('Enderezando y limpiando…', async () => {
          Object.assign(page, { quad, extra, mode, rotate, clean, review: false, adj: { ...adj } });
          if (!looksLikeCard(photo, quad)) lastClean = clean;
          if (!looksLikeCard(photo, quad)) lastMode = mode;
          lastAdj = { ...adj };
          await bake(page);
          return true;
        });
        if (!ok) return;
        if (isNew) pages.push(page);
        showList();
      };
      shell.setActions(
        h('button', { class: 'btn btn-ghost', onClick: () => (pages.length ? showList() : showStart()) }, isNew ? 'Descartar esta foto' : 'Cancelar'),
        h('button', { class: 'btn btn-primary btn-lg', onClick: done }, icon('check'), isNew ? 'Usar esta hoja' : 'Guardar cambios'),
      );
    }

    // ---------- Lista de hojas ----------
    const grid = h('div', { class: 'page-grid' });
    makeSortable(grid, (order) => {
      pages = order.map((id) => pages.find((p) => p.id === id));
      showList();
    });

    /** Qué es cada escaneo: hoja completa, cédula u otro tamaño (con ancho real en cm). */
    function kindPicker(p) {
      const sel = h('select', { class: 'kind-select', 'aria-label': 'Qué es' }, KINDS.map((k) => h('option', { value: k.value }, k.label)));
      sel.value = p.kind || 'hoja';
      const cm = h('input', { type: 'number', class: 'kind-cm', min: '2', max: '60', step: '0.5', value: String(p.cm || 10), 'aria-label': 'Ancho real en centímetros' });
      const cmRow = h('label', { class: 'kind-cm-row', hidden: sel.value !== 'otro' }, 'Ancho real', cm, 'cm');
      sel.addEventListener('change', () => {
        p.kind = sel.value;
        cmRow.hidden = p.kind !== 'otro';
        refreshActions();
        // Una cédula en blanco y negro duro pierde la foto: pasarla a color.
        if (p.kind === 'tarjeta' && (p.mode === 'documento' || p.clean)) {
          const toColor = p.mode === 'documento';
          if (toColor) p.mode = 'color';
          runJob(toColor ? 'Pasando a color…' : 'Ajustando…', () => bake(p)).then(() => {
            showList();
            if (toColor) toast('La pasé a color. Puedes cambiarlo tocando la imagen.', 'ok');
          });
        }
      });
      cm.addEventListener('input', () => (p.cm = Math.max(2, Math.min(60, Number(cm.value) || 10))));
      return h('div', { class: 'kind no-drag' }, sel, cmRow);
    }

    const hasObjects = () => sheet !== 'foto' && pages.some((p) => realSize(p));
    function refreshActions() {
      const objs = hasObjects();
      shell.setActions(
        h('p', { class: 'action-info' }, plural(pages.length, 'escaneo', 'escaneos')),
        objs
          ? h('button', { class: 'btn btn-primary btn-lg', onClick: showLayout }, icon('flecha'), 'Armar las hojas')
          : h('button', { class: 'btn btn-primary btn-lg', onClick: () => build(simpleSheets()) }, icon('descargar'), 'Crear PDF'),
      );
    }

    /** Cambia el modo de TODAS las hojas de una vez (vuelve a procesarlas desde la foto). */
    function allModes() {
      const same = pages.length && pages.every((p) => p.mode === pages[0].mode) ? pages[0].mode : '';
      return choice(MODES, same, async (v) => {
        lastMode = v;
        await runJob('Cambiando cómo se ven…', async (b) => {
          for (let i = 0; i < pages.length; i++) {
            b.progress(i, pages.length, `Hoja ${i + 1} de ${pages.length}`);
            pages[i].mode = v;
            await bake(pages[i]);
            await nextFrame();
          }
        });
        showList();
      }, { className: 'compact scan-modes scan-modes-all' });
    }

    /** Pantalla entre foto y foto en el celular: la cámara solo se abre con un toque. */
    function showCont() {
      if (!pages.length) return showStart();
      shell.setStep(1);
      const last = pages[pages.length - 1];
      shell.main.replaceChildren(
        h(
          'section',
          { class: 'work scan-cont' },
          h('div', { class: 'scan-cont-last' }, h('img', { src: last.thumb, alt: 'Última hoja', style: { transform: last.rotate ? `rotate(${last.rotate}deg)` : '' } })),
          h('p', { class: 'scan-cont-count' }, plural(pages.length, 'escaneo', 'escaneos')),
          last.review && h('p', { class: 'scan-cont-warn' }, 'No se vieron bien los bordes de esta. Después la ajustas.'),
          h('button', { class: 'btn btn-primary btn-lg scan-another', onClick: () => { cont = true; camInput.click(); } }, icon('camara'), 'Siguiente foto'),
          camInput,
          galInput,
        ),
      );
      shell.setActions(
        h('button', { class: 'btn btn-ghost', onClick: () => { pages.pop(); showCont(); } }, icon('deshacer'), 'Repetir la última'),
        h('button', { class: 'btn btn-primary btn-lg', onClick: finishBatch }, icon('check'), 'Terminar'),
      );
    }

    function showList() {
      if (!pages.length) return showStart();
      shell.setStep(2);
      grid.replaceChildren(
        ...pages.map((p, i) =>
          h(
            'div',
            { class: `page-card sortable-item${p.rotate % 180 ? ' rotated-side' : ''}`, 'data-id': p.id },
            h('button', { class: 'thumb-wrap no-drag scan-thumb-btn', title: 'Ajustar bordes', onClick: () => editExisting(p) }, h('div', { class: 'thumb', style: { transform: p.rotate ? `rotate(${p.rotate}deg)` : '' } }, h('img', { src: p.thumb, alt: `Hoja ${i + 1}`, draggable: 'false' }))),
            h('p', { class: 'page-label' }, `Escaneo ${i + 1}`),
            p.review && h('button', { class: 'scan-review no-drag', onClick: () => editExisting(p) }, icon('recortar'), 'Revisa los bordes'),
            kindPicker(p),
            h(
              'div',
              { class: 'page-tools no-drag' },
              h('button', { class: 'icon-btn', title: 'Ajustar bordes', 'aria-label': 'Ajustar bordes', onClick: () => editExisting(p) }, icon('recortar')),
              h('button', { class: 'icon-btn', title: 'Girar', 'aria-label': 'Girar hoja', onClick: () => { p.rotate = (p.rotate + 90) % 360; showList(); } }, icon('girar')),
              h('button', { class: 'icon-btn danger', title: 'Quitar', 'aria-label': 'Quitar hoja', onClick: () => { pages = pages.filter((x) => x !== p); showList(); } }, icon('borrar')),
            ),
          ),
        ),
      );
      const work = h(
        'section',
        { class: 'work' },
        tip('mano', 'Arrastra para ordenar. Toca uno para ajustar sus bordes. ', h('strong', {}, '¿Cédula o algo chico?'), ' Elige qué es: se guarda a tamaño real y puedes juntar varios en una hoja.'),
        h(
          'div',
          { class: 'toolbar' },
          h('button', { class: `btn btn-primary${touch ? ' btn-lg scan-another' : ''}`, onClick: canShoot ? takePhoto : pickPhotos }, icon(canShoot ? 'camara' : 'fotos'), canShoot ? (touch ? 'Sacar otra hoja' : 'Sacar otra foto') : 'Agregar otra foto'),
          canShoot && h('button', { class: 'btn btn-soft', onClick: pickPhotos }, icon('fotos'), touch ? 'Elegir de la galería' : 'Elegir fotos'),
        ),
        grid,
        h('div', { class: 'options' }, h('div', { class: 'option-group' }, h('h3', {}, 'Cómo se ven (todas)'), allModes()), h('div', { class: 'option-group' }, h('h3', {}, 'Tamaño de la hoja'), choice(
          [
            { value: 'a4', label: 'A4' },
            { value: 'carta', label: 'Carta' },
            { value: 'foto', label: 'Igual a lo escaneado' },
          ],
          sheet,
          (v) => {
            sheet = v;
            refreshActions();
          },
          { className: 'compact' },
        ))),
        camInput,
        galInput,
      );
      bindDrop(work, (fl) => addMany([...fl].filter(isImageFile)));
      shell.main.replaceChildren(work);
      refreshActions();
    }

    // ---------- Armar las hojas (cédulas y objetos a tamaño real) ----------
    const simpleSheets = () => pages.map((p) => (realSize(p) ? { objs: [{ p, x: 0, y: 0, w: realSize(p)[0], h: realSize(p)[1] }], own: true } : { full: p }));
    const signature = () => JSON.stringify([sheet, together, pages.map((p) => [p.id, p.kind, p.cm, p.rotate])]);

    /** Acomoda solo: en columna, desde arriba, a tamaño real; si no cabe, hoja nueva. */
    function autoLayout() {
      const [SW, SH] = SHEET_MM[sheet];
      const M = 15, G = 10;
      const sheets = [];
      let cur = null;
      let y = M;
      for (const p of pages) {
        const sz = realSize(p);
        if (!sz) {
          cur = null;
          sheets.push({ full: p });
          continue;
        }
        const k = Math.min(1, (SW - 2 * M) / sz[0], (SH - 2 * M) / sz[1]); // si es más grande que la hoja, se achica
        const w = sz[0] * k, hh = sz[1] * k;
        if (!cur || !together || y + hh > SH - M) {
          cur = { objs: [] };
          sheets.push(cur);
          y = M;
        }
        cur.objs.push({ p, x: (SW - w) / 2, y, w, h: hh });
        y += hh + G;
      }
      layout = { sig: signature(), sheets };
    }

    function objImg(o) {
      // La miniatura está sin girar: se gira con CSS dentro del recuadro
      const side = o.p.rotate % 180 !== 0;
      const style = side
        ? { width: `${(o.h / o.w) * 100}%`, height: `${(o.w / o.h) * 100}%`, transform: `translate(-50%, -50%) rotate(${o.p.rotate}deg)` }
        : { width: '100%', height: '100%', transform: `translate(-50%, -50%) rotate(${o.p.rotate}deg)` };
      return h('img', { src: o.p.thumb, alt: '', draggable: 'false', style });
    }

    function showLayout() {
      if (!layout || layout.sig !== signature()) autoLayout();
      const [SW, SH] = SHEET_MM[sheet];
      const row = h('div', { class: 'sheets' });
      const draw = () => {
        row.replaceChildren(
          ...layout.sheets.map((sh, n) => {
            const paper = h('div', { class: 'paper', style: { aspectRatio: `${SW} / ${SH}` } });
            if (sh.full) {
              paper.classList.add('full');
              paper.append(h('img', { src: sh.full.thumb, alt: '', class: 'paper-full', style: { transform: sh.full.rotate ? `rotate(${sh.full.rotate}deg)` : '' } }));
            } else {
              for (const o of sh.objs) {
                const el = h('div', { class: 'paper-obj', title: 'Arrastra para mover', style: { left: `${(o.x / SW) * 100}%`, top: `${(o.y / SH) * 100}%`, width: `${(o.w / SW) * 100}%`, height: `${(o.h / SH) * 100}%` } }, objImg(o));
                el.addEventListener('pointerdown', (e) => {
                  e.preventDefault();
                  el.setPointerCapture(e.pointerId);
                  el.classList.add('moving');
                  const r = paper.getBoundingClientRect();
                  const s0 = { x: e.clientX, y: e.clientY, ox: o.x, oy: o.y };
                  const move = (ev) => {
                    o.x = Math.max(0, Math.min(SW - o.w, s0.ox + ((ev.clientX - s0.x) / r.width) * SW));
                    o.y = Math.max(0, Math.min(SH - o.h, s0.oy + ((ev.clientY - s0.y) / r.height) * SH));
                    el.style.left = `${(o.x / SW) * 100}%`;
                    el.style.top = `${(o.y / SH) * 100}%`;
                  };
                  const up = () => {
                    el.removeEventListener('pointermove', move);
                    el.removeEventListener('pointerup', up);
                    el.classList.remove('moving');
                  };
                  el.addEventListener('pointermove', move);
                  el.addEventListener('pointerup', up);
                });
                paper.append(el);
              }
            }
            return h('div', { class: 'sheet' }, paper, h('p', { class: 'page-label' }, `Hoja ${n + 1}${sh.full ? ' · completa' : ''}`));
          }),
        );
      };
      draw();
      shell.setStep(2);
      shell.main.replaceChildren(
        h(
          'section',
          { class: 'work' },
          tip('mano', h('strong', {}, 'Así quedan las hojas. '), 'Las cédulas y objetos están a tamaño real: arrástralos para acomodarlos.'),
          h(
            'div',
            { class: 'toolbar' },
            choice(
              [
                { value: true, label: 'Varios en la misma hoja' },
                { value: false, label: 'Cada uno en su hoja' },
              ],
              together,
              (v) => {
                together = v;
                autoLayout();
                draw();
              },
              { className: 'compact' },
            ),
            h('button', { class: 'btn btn-soft', onClick: () => { autoLayout(); draw(); } }, icon('magia'), 'Acomodar solo'),
          ),
          row,
        ),
      );
      shell.setActions(
        h('button', { class: 'btn btn-ghost', onClick: showList }, icon('atras'), 'Volver a los escaneos'),
        h('button', { class: 'btn btn-primary btn-lg', onClick: () => build(layout.sheets) }, icon('descargar'), 'Crear PDF'),
      );
    }

    /** JPEG ya girado de un escaneo (y su tamaño en px). */
    async function rotatedJpg(p) {
      if (!p.rotate) return { bytes: new Uint8Array(await p.blob.arrayBuffer()), w: p.w, h: p.h };
      const bmp = await createImageBitmap(p.blob);
      const c0 = document.createElement('canvas');
      c0.width = bmp.width;
      c0.height = bmp.height;
      c0.getContext('2d').drawImage(bmp, 0, 0);
      const c = rotateCanvas(c0, p.rotate);
      return { bytes: new Uint8Array(await (await canvasToBlob(c, 'image/jpeg', 0.85)).arrayBuffer()), w: c.width, h: c.height };
    }

    async function build(sheets) {
      const bytes = await runJob('Armando el PDF…', async (b) => {
        const out = await PDFLib.PDFDocument.create();
        const cache = new Map();
        const embed = async (p) => {
          if (!cache.has(p)) {
            const j = await rotatedJpg(p);
            cache.set(p, { img: await out.embedJpg(j.bytes), w: j.w, h: j.h });
          }
          return cache.get(p);
        };
        for (let i = 0; i < sheets.length; i++) {
          b.progress(i, sheets.length, `Hoja ${i + 1} de ${sheets.length}`);
          const sh = sheets[i];
          if (sh.full) {
            // Hoja completa: ocupa la hoja (o su propio tamaño con "Igual a lo escaneado")
            const { img, w, h: hh } = await embed(sh.full);
            let pw, ph;
            if (sheet === 'foto') {
              pw = (w * 72) / 200;
              ph = (hh * 72) / 200;
            } else {
              [pw, ph] = SHEETS[sheet];
              if (w > hh) [pw, ph] = [ph, pw];
            }
            const k = Math.min(pw / w, ph / hh);
            out.addPage([pw, ph]).drawImage(img, { x: (pw - w * k) / 2, y: (ph - hh * k) / 2, width: w * k, height: hh * k });
          } else if (sh.own) {
            // "Igual a lo escaneado": cada objeto en una página de su tamaño real
            const o = sh.objs[0];
            const { img } = await embed(o.p);
            out.addPage([o.w * MM, o.h * MM]).drawImage(img, { x: 0, y: 0, width: o.w * MM, height: o.h * MM });
          } else {
            // Objetos a tamaño real sobre la hoja, donde los dejó la persona
            const [SW, SH] = SHEET_MM[sheet];
            const page = out.addPage([SW * MM, SH * MM]);
            for (const o of sh.objs) {
              const { img } = await embed(o.p);
              page.drawImage(img, { x: o.x * MM, y: (SH - o.y - o.h) * MM, width: o.w * MM, height: o.h * MM });
            }
          }
          await nextFrame();
        }
        out.setProducer('PDF Fácil');
        out.setCreator('PDF Fácil');
        return out.save();
      });
      if (!bytes) return;
      shell.setStep(3);
      finish({
        blob: pdfBlob(bytes),
        name: `Escaneo ${new Date().toLocaleDateString('es-CL').replaceAll('/', '-')}.pdf`,
        extra: h('p', { class: 'small' }, '¿Quieres poder buscar y copiar el texto? Toca "Seguir con este PDF" y elige "Texto buscable".'),
        onMore: () => (hasObjects() ? showLayout() : showList()),
        onMenu: ctx.goMenu,
      });
    }

    // ---------- Inicio ----------
    function showStart() {
      shell.setStep(1);
      const zone = h(
        'div',
        { class: 'dropzone scan-start' },
        h('div', { class: 'dropzone-icon' }, icon('escanear')),
        h('p', { class: 'dropzone-title' }, canShoot ? 'Saca una foto a la hoja' : 'Elige la foto de una hoja'),
        h('div', { class: 'scan-start-actions' },
          canShoot && h('button', { class: 'btn btn-primary btn-lg', onClick: takePhoto }, icon('camara'), 'Escanear varias seguidas'),
          canShoot && h('button', { class: 'btn btn-soft btn-lg', onClick: takeOne }, icon('recortar'), 'Una sola, con ajustes'),
          h('button', { class: `btn ${canShoot ? 'btn-soft' : 'btn-primary'} btn-lg`, onClick: pickPhotos }, icon('fotos'), touch ? 'Elegir de la galería' : 'Elegir fotos'),
        ),
        h('ul', { class: 'scan-tips' },
          h('li', {}, 'Pon la hoja sobre una mesa oscura.'),
          h('li', {}, 'Con buena luz, y que se vea la hoja entera.'),
          h('li', {}, canShoot ? 'Saca todas las hojas seguidas. Los ajustes se hacen al final.' : 'Desde el celular se abre la cámara directo.')),
        camInput,
        galInput,
      );
      bindDrop(zone, (fl) => {
        const fs = [...fl].filter(isImageFile);
        if (fs.length === 1) editNew(fs[0]);
        else if (fs.length) addMany(fs);
      });
      shell.main.replaceChildren(zone);
      shell.setActions();
    }

    showStart();
    if (ctx.initialFiles?.length) addMany(ctx.initialFiles);
  },
};
