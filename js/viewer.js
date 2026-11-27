// Visor de una página en grande + tira de miniaturas para cambiar de página.
// Las herramientas dibujan encima en `layer`, usando coordenadas de 0 a 1 respecto de la hoja.
import { h } from './util.js';
import { renderPage, lazyThumb, viewport1 } from './pdf.js';

export function createViewer(src, { onPage, badge, compact = false } = {}) {
  const canvasHolder = h('div', { class: 'stage-canvas' });
  const layer = h('div', { class: 'stage-layer' });
  const stage = h('div', { class: 'stage' }, canvasHolder, layer);
  const stageWrap = h('div', { class: 'stage-wrap' }, stage);
  const strip = h('div', { class: 'strip', role: 'list', 'aria-label': 'Páginas' });
  const pageInfo = h('p', { class: 'stage-info' });
  const el = h('div', { class: `viewer${compact ? ' compact' : ''}` }, strip, h('div', { class: 'stage-col' }, stageWrap, pageInfo));

  const v = {
    el,
    layer,
    stage,
    page: 1,
    vp: null, // viewport a escala 1 de la página actual (puntos)
    scale: 1, // px de pantalla por punto PDF
    goTo,
    refreshBadges,
    numPages: src.numPages,
  };

  const items = [];
  if (src.numPages > 1) {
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

  let token = 0;
  async function goTo(n) {
    const my = ++token;
    v.page = n;
    items.forEach((it, i) => it.classList.toggle('active', i === n - 1));
    items[n - 1]?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    pageInfo.textContent = src.numPages > 1 ? `Página ${n} de ${src.numPages}` : '';
    const vp = await viewport1(src, n);
    // Tamaño que entra en pantalla
    const availW = Math.max(200, stageWrap.clientWidth - 8);
    // Alto disponible: desde donde empieza la hoja hasta la barra de abajo (~100 px), sin pasarse.
    const top = stageWrap.getBoundingClientRect().top + window.scrollY;
    const availH = Math.max(280, window.innerHeight - top - 130);
    const scale = Math.min(availW / vp.width, availH / vp.height, 2.5);
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const canvas = await renderPage(src, n, { scale: scale * dpr });
    if (my !== token) return; // el usuario ya cambió de página
    canvas.style.width = `${vp.width * scale}px`;
    canvas.style.height = `${vp.height * scale}px`;
    stage.style.width = canvas.style.width;
    stage.style.height = canvas.style.height;
    canvasHolder.replaceChildren(canvas);
    v.vp = vp;
    v.scale = scale;
    onPage?.(n);
  }

  let resizeTimer;
  const ro = new ResizeObserver(() => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => el.isConnected && v.vp && goTo(v.page), 200);
  });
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
