// Visor de una página en grande + tira de miniaturas para cambiar de página.
// Las herramientas dibujan encima en `layer`, usando coordenadas de 0 a 1 respecto de la hoja.
//
// Zoom: botones − / +, Ctrl+rueda (o pellizco del touchpad) y, en pantallas táctiles, pellizcar o mover
// la hoja con DOS dedos. Un dedo queda para la herramienta (dibujar, mover, tocar). Cuando entra el
// segundo dedo, al primero se le manda un `pointercancel` para que la herramienta suelte lo que empezó.
// Con `pan: true` (vistas previas donde no hay nada que tocar) un dedo desplaza la página como siempre.
import { h, icon } from './util.js';
import { renderPage, lazyThumb, viewport1 } from './pdf.js';

const MAX_ZOOM = 5;
const STEP = 1.5;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

export function createViewer(src, { onPage, badge, compact = false, pan = false } = {}) {
  const canvasHolder = h('div', { class: 'stage-canvas' });
  const layer = h('div', { class: `stage-layer${pan ? ' pan' : ''}` });
  const stage = h('div', { class: 'stage' }, canvasHolder, layer);
  const stageWrap = h('div', { class: 'stage-wrap' }, stage);
  const strip = h('div', { class: 'strip', role: 'list', 'aria-label': 'Páginas' });

  // ---------- Barra: página anterior / siguiente y zoom ----------
  const multi = src.numPages > 1;
  const pageInfo = h('span', { class: 'stage-info' });
  const prevBtn = h('button', { class: 'icon-btn stage-nav', title: 'Página anterior', 'aria-label': 'Página anterior', onClick: () => v.page > 1 && goTo(v.page - 1) }, icon('atras'));
  const nextBtn = h('button', { class: 'icon-btn stage-nav', title: 'Página siguiente', 'aria-label': 'Página siguiente', onClick: () => v.page < src.numPages && goTo(v.page + 1) }, icon('atras', 'flip'));
  const zoomOut = h('button', { class: 'icon-btn', title: 'Alejar', 'aria-label': 'Alejar', onClick: () => zoomAround(zoom / STEP) }, icon('menos'));
  const zoomIn = h('button', { class: 'icon-btn', title: 'Acercar', 'aria-label': 'Acercar', onClick: () => zoomAround(zoom * STEP) }, icon('mas'));
  const zoomPct = h('span', { class: 'zoom-pct', 'aria-live': 'polite' }, '100 %');
  const fitBtn = h('button', { class: 'btn btn-soft btn-sm zoom-fit', hidden: true, title: 'Ver la hoja entera', onClick: () => zoomAround(1) }, icon('achicar'), h('span', { class: 'lbl' }, 'Ver la hoja entera'));
  const hint = h('span', { class: 'zoom-hint' }, pan ? '' : 'Con dos dedos: acercar y mover la hoja');
  const bar = h(
    'div',
    { class: 'stage-bar' },
    multi && h('div', { class: 'stage-pages' }, prevBtn, pageInfo, nextBtn),
    h('div', { class: 'zoom-box' }, zoomOut, zoomPct, zoomIn),
    fitBtn,
    hint,
  );
  const stageCol = h('div', { class: 'stage-col' }, bar, stageWrap);
  const el = h('div', { class: `viewer${compact ? ' compact' : ''}` }, strip, stageCol);

  let zoom = 1; // 1 = la hoja entera a la vista

  const v = {
    el,
    layer,
    stage,
    page: 1,
    vp: null, // viewport a escala 1 de la página actual (puntos)
    scale: 1, // px de pantalla por punto PDF
    goTo,
    refreshBadges,
    /** Acerca o aleja dejando quieto el punto de pantalla (fx, fy) (o el centro). Resuelve al terminar. */
    zoomTo: (z, fx, fy) => zoomAround(z, fx, fy),
    numPages: src.numPages,
    get zoom() {
      return zoom;
    },
  };

  const items = [];
  if (multi) {
    for (let i = 1; i <= src.numPages; i++) {
      const thumb = h('div', { class: 'thumb' });
      lazyThumb(thumb, src, i, 96);
      const b = h('span', { class: 'strip-badge', hidden: true });
      const it = h('button', { class: 'strip-item', role: 'listitem', title: `Página ${i}`, onClick: () => goTo(i) }, thumb, h('span', { class: 'strip-num' }, String(i)), b);
      it._badge = b;
      items.push(it);
    }
    strip.replaceChildren(...items);
  } else {
    el.classList.add('single');
  }

  function refreshBadges() {
    if (!badge) return;
    items.forEach((it, i) => {
      const t = badge(i + 1);
      it._badge.hidden = !t;
      it._badge.textContent = t || '';
    });
  }

  // Modo "pantalla fija" (celular vertical en Firmar, Escribir, Tapar, Recortar): el CSS le da al recuadro de la
  // hoja todo el alto libre y marca --fill: 1. La hoja entera tiene que caber en ese recuadro.
  const fillMode = () => getComputedStyle(stageWrap).getPropertyValue('--fill').trim() === '1';

  /** Escala con la que la hoja entera entra en pantalla. En celular/tablet manda el ancho. */
  function fitScale(vp) {
    if (fillMode()) {
      const w = Math.max(150, stageWrap.clientWidth - 14);
      const hh = Math.max(150, stageWrap.clientHeight - 14);
      return Math.min(w / vp.width, hh / vp.height, 2.5);
    }
    const availW = Math.max(200, stageCol.clientWidth - 12);
    let availH;
    if (window.innerWidth <= 860) {
      // La hoja suele quedar debajo de otras cosas: no se mide desde donde empieza, se usa casi toda la pantalla.
      availH = Math.max(window.innerHeight * 0.78, 460);
    } else {
      // Alto disponible: desde donde empieza la hoja hasta la barra de abajo (~100 px), sin pasarse.
      const top = stageWrap.getBoundingClientRect().top + window.scrollY;
      availH = Math.max(280, window.innerHeight - top - 130);
    }
    return Math.min(availW / vp.width, availH / vp.height, 2.5);
  }

  let token = 0;
  /** Muestra la página n. Con `keep` no se mueve el desplazamiento (cambios de zoom). Devuelve false si quedó obsoleta. */
  async function goTo(n, { keep = false } = {}) {
    const my = ++token;
    v.page = n;
    items.forEach((it, i) => it.classList.toggle('active', i === n - 1));
    if (!keep) items[n - 1]?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    pageInfo.replaceChildren(h('span', { class: 'pi-long' }, 'Página '), `${n} de ${src.numPages}`);
    prevBtn.disabled = n <= 1;
    nextBtn.disabled = n >= src.numPages;
    const vp = await viewport1(src, n);
    const fit = fitScale(vp);
    const scale = fit * zoom;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const canvas = await renderPage(src, n, { scale: scale * dpr });
    if (my !== token) return false; // el usuario ya cambió de página o de zoom
    canvas.style.width = `${vp.width * scale}px`;
    canvas.style.height = `${vp.height * scale}px`;
    stage.style.width = canvas.style.width;
    stage.style.height = canvas.style.height;
    stage.style.transform = '';
    stageWrap.classList.remove('gesturing');
    canvasHolder.replaceChildren(canvas);
    const zoomed = zoom > 1.001;
    stageWrap.classList.toggle('zoomed', zoomed);
    // Con zoom, la hoja se mueve dentro de un recuadro del tamaño que tenía entera.
    stageWrap.style.height = zoomed && !fillMode() ? `${Math.round(vp.height * fit) + 16}px` : '';
    if (!keep) stageWrap.scrollTop = 0;
    fitBtn.hidden = !zoomed;
    zoomOut.disabled = !zoomed;
    zoomIn.disabled = zoom >= MAX_ZOOM - 0.001;
    zoomPct.textContent = `${Math.round(zoom * 100)} %`;
    v.vp = vp;
    v.scale = scale;
    onPage?.(n);
    return true;
  }

  /**
   * Fija el zoom en z. (rx, ry) es el punto de la hoja (0..1) que tiene que quedar bajo el punto de
   * pantalla m. m0 es dónde estaba ese punto al empezar (para los gestos que además mueven la hoja).
   */
  async function commitZoom(z, rx, ry, m, m0 = m) {
    z = clamp(z, 1, MAX_ZOOM);
    if (Math.abs(z - zoom) < 0.02 * zoom) {
      // Casi sin cambio de zoom: solo se movió la hoja.
      stage.style.transform = '';
      stageWrap.classList.remove('gesturing');
      const dx = m.x - m0.x;
      const dy = m.y - m0.y;
      if (zoom > 1.001) {
        stageWrap.scrollLeft -= dx;
        stageWrap.scrollTop -= dy;
      } else {
        window.scrollBy(0, -dy);
      }
      return;
    }
    zoom = z;
    if (!(await goTo(v.page, { keep: true }))) return;
    const r = stage.getBoundingClientRect();
    stageWrap.scrollLeft += r.left + rx * r.width - m.x;
    stageWrap.scrollTop += r.top + ry * r.height - m.y;
  }

  /** Zoom desde los botones: deja quieto el centro de lo que se ve (o el punto dado). */
  function zoomAround(z, fx, fy) {
    if (!v.vp) return Promise.resolve();
    const r = stage.getBoundingClientRect();
    if (fx == null) {
      const w = stageWrap.getBoundingClientRect();
      fx = (Math.max(r.left, w.left, 0) + Math.min(r.right, w.right, window.innerWidth)) / 2;
      fy = (Math.max(r.top, w.top, 0) + Math.min(r.bottom, w.bottom, window.innerHeight)) / 2;
    }
    return commitZoom(z, (fx - r.left) / r.width, (fy - r.top) / r.height, { x: fx, y: fy });
  }

  // Vista inmediata mientras dura el gesto: se escala con CSS y al soltar se redibuja nítido.
  function preview(k, tx, ty) {
    stageWrap.classList.add('gesturing');
    stage.style.transformOrigin = '0 0';
    stage.style.transform = `translate(${tx}px, ${ty}px) scale(${k})`;
  }

  // ---------- Ctrl+rueda (y pellizco del touchpad, que llega igual) ----------
  let wheel = null;
  let wheelTimer;
  stageWrap.addEventListener(
    'wheel',
    (e) => {
      if (!e.ctrlKey || !v.vp) return;
      e.preventDefault();
      if (!wheel) {
        const r = stage.getBoundingClientRect();
        wheel = { z0: zoom, k: 1, r, px: e.clientX - r.left, py: e.clientY - r.top, m: { x: e.clientX, y: e.clientY } };
      }
      wheel.k = clamp(wheel.z0 * wheel.k * Math.exp(-e.deltaY * 0.0025), 1, MAX_ZOOM) / wheel.z0;
      preview(wheel.k, wheel.px * (1 - wheel.k), wheel.py * (1 - wheel.k));
      clearTimeout(wheelTimer);
      wheelTimer = setTimeout(() => {
        const w = wheel;
        wheel = null;
        commitZoom(w.z0 * w.k, w.px / w.r.width, w.py / w.r.height, w.m);
      }, 160);
    },
    { passive: false },
  );

  // ---------- Dos dedos: pellizcar y mover ----------
  const touches = new Map(); // pointerId -> { x, y, target }
  const swallow = new Set(); // dedos que son del gesto: la herramienta no los ve
  let gest = null;
  let cancelling = false;

  const mid = () => {
    const [a, b] = [...touches.values()];
    return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, d: Math.hypot(a.x - b.x, a.y - b.y) || 1 };
  };

  /** Avisa a la herramienta que el dedo `id` ya no es suyo (como si el navegador lo cancelara). */
  function cancelTool(id, t) {
    let target = t.target;
    for (let n = target; n && n !== stageWrap; n = n.parentElement) {
      if (n.hasPointerCapture?.(id)) {
        target = n;
        break;
      }
    }
    if (!target?.isConnected) target = layer;
    cancelling = true;
    try {
      target.dispatchEvent(new PointerEvent('pointercancel', { pointerId: id, pointerType: 'touch', isPrimary: true, bubbles: true, clientX: t.x, clientY: t.y }));
    } finally {
      cancelling = false;
    }
    try {
      if (target.hasPointerCapture?.(id)) target.releasePointerCapture(id);
    } catch { /* se ignora */ }
  }

  function startGesture() {
    const m = mid();
    const r = stage.getBoundingClientRect();
    gest = { m0: m, d0: m.d, z0: zoom, r, px: m.x - r.left, py: m.y - r.top, k: 1, m };
  }
  function moveGesture() {
    if (!gest || touches.size < 2) return;
    const m = mid();
    gest.k = clamp((gest.z0 * m.d) / gest.d0, 1, MAX_ZOOM) / gest.z0;
    gest.m = m;
    preview(gest.k, m.x - gest.m0.x + gest.px * (1 - gest.k), m.y - gest.m0.y + gest.py * (1 - gest.k));
  }
  function endGesture() {
    const g = gest;
    gest = null;
    if (!g) return;
    // El punto de la hoja que estaba bajo los dedos al empezar queda bajo los dedos al terminar.
    commitZoom(g.z0 * g.k, g.px / g.r.width, g.py / g.r.height, g.m, g.m0);
  }

  function onWinMove(e) {
    const t = touches.get(e.pointerId);
    if (!t) return;
    t.x = e.clientX;
    t.y = e.clientY;
    if (swallow.has(e.pointerId)) {
      e.stopPropagation();
      moveGesture();
    }
  }
  function onWinUp(e) {
    if (cancelling || !touches.has(e.pointerId)) return;
    touches.delete(e.pointerId);
    if (swallow.delete(e.pointerId)) e.stopPropagation();
    if (gest && touches.size < 2) endGesture(); // el dedo que queda sigue tragado hasta que se levante
    if (!touches.size) {
      window.removeEventListener('pointermove', onWinMove, true);
      window.removeEventListener('pointerup', onWinUp, true);
      window.removeEventListener('pointercancel', onWinUp, true);
    }
  }

  stageWrap.addEventListener(
    'pointerdown',
    (e) => {
      if (e.pointerType !== 'touch' || !v.vp) return;
      touches.set(e.pointerId, { x: e.clientX, y: e.clientY, target: e.target });
      if (touches.size === 1) {
        window.addEventListener('pointermove', onWinMove, true);
        window.addEventListener('pointerup', onWinUp, true);
        window.addEventListener('pointercancel', onWinUp, true);
      }
      if (gest || touches.size < 2) return;
      // Segundo dedo: empieza el gesto. Ni este dedo ni el primero siguen llegando a la herramienta.
      e.stopPropagation();
      e.preventDefault();
      for (const [id, t] of touches) {
        if (id !== e.pointerId && !swallow.has(id)) cancelTool(id, t);
        swallow.add(id);
      }
      startGesture();
    },
    true,
  );

  // ---------- Tamaño de la ventana ----------
  let resizeTimer;
  let lastSize = '';
  const ro = new ResizeObserver(() => {
    // Sin pantalla fija solo importa el ancho (el alto cambia con el zoom). Con pantalla fija, también el alto.
    const size = fillMode() ? `${stageWrap.clientWidth}x${stageWrap.clientHeight}` : String(stageCol.clientWidth);
    if (size === lastSize) return;
    lastSize = size;
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => el.isConnected && v.vp && goTo(v.page, { keep: true }), 200);
  });
  ro.observe(stageCol);
  ro.observe(stageWrap);

  // Primera página cuando el visor ya está en pantalla (para medir el ancho).
  requestAnimationFrame(() => requestAnimationFrame(() => goTo(1)));
  return v;
}

/** Posición de un evento de puntero en coordenadas 0..1 de la hoja. */
export function pointIn(layer, e) {
  const r = layer.getBoundingClientRect();
  return { x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height };
}

/**
 * Convierte un punto de la hoja tal como se ve (puntos, origen arriba-izquierda)
 * al sistema del PDF (origen abajo-izquierda, sin la rotación de la página).
 */
export const toPdf = (vp, x, y) => {
  const [px, py] = vp.convertToPdfPoint(x, y);
  return { x: px, y: py };
};

/** Recuadro del PDF [x1, y1, x2, y2] → recuadro tal como se ve (puntos, origen arriba-izquierda). */
export const rectToView = (vp, [x1, y1, x2, y2]) => [...vp.convertToViewportPoint(x1, y1), ...vp.convertToViewportPoint(x2, y2)];
