// Ver PDF: un visor para leer, buscar y hojear. Todas las páginas en una columna (o en modo libro: pantalla limpia, una página a la vez, como un lector de libros), con zoom (botones, Ctrl+rueda, pellizco),
// miniaturas, índice, buscador, texto seleccionable y enlaces. Las páginas se dibujan solo cuando están cerca de la pantalla.
import { h, icon, download, toast, nextFrame } from '../util.js';
import { openPdf, NeedsPassword, lazyThumb, renderPage, pageTextItems, TextLayer } from '../pdf.js';
import { rectToView } from '../viewer.js';
import { pageLines } from '../textopdf.js';
import { dropZone, busy, showError, modal, shareButton } from '../ui.js';

const MIN_S = 0.15; // px de pantalla por punto PDF (zoom mínimo ~ 11 %)
const MAX_S = 6;
const MAX_ALIVE = 14; // tope de páginas dibujadas a la vez (memoria)
const MAX_PIXELS = 9e6;
const COLOR = '#0f766e';
const POS_KEY = 'pdffacil.ver.libros'; // por archivo: página donde se quedó leyendo en modo libro
const THEME_KEY = 'pdffacil.ver.tema';
const TWO_KEY = 'pdffacil.ver.dos';
const VIEW_KEY = 'pdffacil.ver.vista'; // modo libro: 'texto' (se acomoda a la pantalla) o 'pagina' (la hoja tal cual)
const FONT_KEY = 'pdffacil.ver.letra';
const CHUNK = 8; // la vista de texto se arma de a tramos de 8 páginas del PDF
const THEMES = { claro: 'Claro', sepia: 'Sepia', noche: 'Noche' };
const BOOK_FOOT = 22; // alto reservado abajo para "Página 12 de 300"
const lsGet = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, v); } catch { /* sin permiso para guardar */ } };
function readPos() {
  try { return JSON.parse(lsGet(POS_KEY) || '{}') || {}; } catch { return {}; }
}
/** Guarda en qué página quedó un libro (solo en este equipo; se conservan los últimos 60). */
function savePos(id, page, reading) {
  const all = readPos();
  all[id] = { p: page, b: reading ? 1 : 0, t: Date.now() };
  const keys = Object.keys(all);
  if (keys.length > 60) keys.sort((a, b) => all[a].t - all[b].t).slice(0, keys.length - 60).forEach((k) => delete all[k]);
  lsSet(POS_KEY, JSON.stringify(all));
}
const isPdf = (f) => /\.pdf$/i.test(f.name) || f.type === 'application/pdf';
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const MARKS = /[̀-ͯ]/;

/** Minúsculas y sin tildes, conservando el largo del texto (para ubicar coincidencias). */
function foldText(s) {
  let out = '';
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    let n = c.normalize('NFD');
    n = [...n].filter((x) => !MARKS.test(x)).join('').toLowerCase();
    out += n.length === 1 ? n : c;
  }
  return out;
}

/**
 * Párrafos de una página para la vista de texto del modo libro. Corta por espacio vertical, cambio de tamaño de letra,
 * sangría de primera línea, línea anterior corta que termina en punto, o viñetas. Quita los números de página sueltos.
 */
function flowParas(lines, pageH, body) {
  const NUM = /^[\s\-–—·|]*(p[áa]g(ina|\.)?\s*)?\d{1,4}([\s\-–—·|]*(de|\/)\s*\d{1,4})?[\s\-–—·|]*$/i;
  lines = lines.filter((l) => !((l.box.y < pageH * 0.08 || l.box.y + l.box.h > pageH * 0.92) && NUM.test(l.text)));
  if (!lines.length) return [];
  const xs = lines.map((l) => l.box.x).sort((a, b) => a - b);
  const ends = lines.map((l) => l.box.x + l.box.w).sort((a, b) => a - b);
  const left = xs[Math.floor(xs.length * 0.1)];
  const right = ends[Math.floor(ends.length * 0.9)];
  const paras = [];
  let cur = null;
  let prev = null;
  for (const ln of lines) {
    let cut = !cur;
    if (prev && !cut) {
      const gap = prev.y - ln.y;
      const dx = ln.box.x - prev.box.x;
      const prevShort = prev.box.x + prev.box.w < right - 0.12 * (right - left);
      cut =
        gap > 1.55 * prev.size ||
        gap < -2 ||
        Math.abs(ln.size - prev.size) > 0.15 * prev.size ||
        (dx > 0.6 * ln.size && dx < 6 * ln.size) ||
        (prevShort && /[.!?:;…»”"')\]]$/.test(prev.text)) ||
        /^([•▪●◦■□–—*-]|\d{1,3}[.)]|[a-zA-Z][.)])\s/.test(ln.text);
    }
    if (cut) {
      cur = { lines: [ln] };
      paras.push(cur);
    } else cur.lines.push(ln);
    prev = ln;
  }
  return paras.map((pa) => {
    let text = '';
    for (const ln of pa.lines) {
      if (!text) text = ln.text;
      else if (/[A-Za-zÁÉÍÓÚÜÑáéíóúüñ]-$/.test(text) && /^[a-záéíóúüñ]/.test(ln.text)) text = text.slice(0, -1) + ln.text;
      else text += ' ' + ln.text;
    }
    const size = pa.lines.map((l) => l.size).sort((a, b) => a - b)[pa.lines.length >> 1];
    return { text, heading: body > 0 && size >= body * 1.15 && text.length <= 140 };
  });
}

/** Pide la contraseña en una ventana. Devuelve el texto escrito o null si cancela. */
function askPassword(name, wrong) {
  return new Promise((resolve) => {
    const input = h('input', { type: 'password', class: 'input big', placeholder: 'Contraseña', autocomplete: 'off', style: { width: '100%' } });
    const err = h('p', { class: 'field-error' }, wrong ? 'Esa contraseña no es la correcta.' : '');
    let done = false;
    const end = (v) => {
      if (done) return;
      done = true;
      m.close();
      resolve(v);
    };
    const m = modal(
      h(
        'div',
        { class: 'result' },
        h('div', { class: 'result-icon brand' }, icon('candado')),
        h('h2', {}, 'Este PDF tiene contraseña'),
        h('p', { class: 'muted' }, `Escribe la contraseña de "${name}" para poder verlo.`),
        input,
        err,
        h(
          'div',
          { class: 'result-actions' },
          h('button', { class: 'btn btn-soft', onClick: () => end(null) }, 'Cancelar'),
          h('button', { class: 'btn btn-primary vz-pass-ok', onClick: () => end(input.value) }, 'Abrir'),
        ),
      ),
      { dismissable: true },
    );
    input.addEventListener('keydown', (e) => e.key === 'Enter' && end(input.value));
    new MutationObserver((_, o) => { if (!document.body.contains(m.el)) { o.disconnect(); end(null); } }).observe(document.body, { childList: true });
    setTimeout(() => input.focus(), 50);
  });
}

/** Abre un PDF para ver, pidiendo la contraseña si hace falta. null si no se pudo o se canceló. */
export async function openForView(file) {
  let password;
  let wrong = false;
  for (;;) {
    const b = busy('Abriendo…');
    try {
      return await openPdf(file, { password, allowLocked: true });
    } catch (e) {
      b.close();
      if (!(e instanceof NeedsPassword)) {
        showError(e);
        return null;
      }
      password = await askPassword(file.name, wrong);
      if (password == null) return null;
      wrong = true;
      continue;
    } finally {
      b.close();
    }
  }
}

function printPdf(file) {
  const fallback = () => {
    download(file, file.name);
    toast('Tu equipo no puede imprimir desde aquí. Se descargó el PDF: ábrelo e imprímelo desde ahí.', 'warn');
  };
  const mobile = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
  if (mobile || navigator.pdfViewerEnabled === false) return fallback();
  try {
    const url = URL.createObjectURL(new Blob([file], { type: 'application/pdf' }));
    const frame = h('iframe', { src: url, class: 'vz-print-frame', title: 'Impresión', 'aria-hidden': 'true' });
    frame.addEventListener('load', () => {
      try {
        frame.contentWindow.focus();
        frame.contentWindow.print();
      } catch {
        fallback();
      }
    });
    document.body.append(frame);
    setTimeout(() => { frame.remove(); URL.revokeObjectURL(url); }, 120_000);
  } catch {
    fallback();
  }
}

/**
 * Arma el visor para un PDF ya abierto. Devuelve { el, actions, destroy }.
 * `actions` son los botones de abajo (Imprimir, Enviar, Descargar, Hacer algo).
 */
function mountViewer(src, file, { onOther, onContinue } = {}) {
  const compact = matchMedia('(max-width: 600px)').matches;
  const PAD = compact ? 6 : 16;
  const GAP = compact ? 8 : 14;
  const N = src.numPages;
  const doc = src.doc;
  const dpr = () => Math.min(window.devicePixelRatio || 1, 3);

  let vps = []; // viewport a escala 1 de cada página
  let s = 1; // px de pantalla por punto PDF
  let mode = 'auto'; // auto (ancho, sin pasarse), width, page, custom
  let cur = 1;
  let tops = [];
  let ready = false;
  let destroyed = false;
  const recs = []; // por página: { box, canvas, rendered, wanted, ... }
  const need = new Set();
  let running = 0;
  let book = false; // modo libro: pantalla limpia, una página a la vez (o dos enfrentadas) y se pasa de hoja
  let two = false; // en modo libro, dos páginas lado a lado
  let twoPref = lsGet(TWO_KEY) === '1';
  let theme = THEMES[lsGet(THEME_KEY)] ? lsGet(THEME_KEY) : 'claro';
  let chromeTimer;
  let lastWheelFlip = 0;
  let swipe = null; // modo libro: deslizar con un dedo pasa de hoja
  const bookId = `${file.name}|${file.size}|${src.numPages}`;
  let shown = []; // páginas a la vista en modo libro

  // ---------- Piezas de la pantalla ----------
  const pagesEl = h('div', { class: 'vz-pages' });
  const scroller = h('div', { class: 'vz-scroll', tabindex: '0', role: 'document', 'aria-label': 'Páginas del PDF' }, pagesEl);

  const pageInput = h('input', { class: 'input vz-pageno', type: 'number', min: '1', max: String(N), value: '1', inputmode: 'numeric', 'aria-label': 'Ir a la página', enterkeyhint: 'go' });
  const btn = (cls, ic, label, onClick, text) => h('button', { class: `icon-btn ${cls}`, type: 'button', title: label, 'aria-label': label, onClick }, icon(ic), text && h('span', { class: 'lbl' }, text));
  const zoomLabel = h('span', { class: 'vz-zoom-label', 'aria-live': 'polite' }, '100 %');

  const sideBtn = btn('vz-side-btn', 'panel', 'Mostrar u ocultar miniaturas e índice', () => toggleSide());
  const prevBtn = btn('vz-prev vz-pn', 'arriba', 'Página anterior', () => step(-1));
  const nextBtn = btn('vz-next vz-pn', 'abajo', 'Página siguiente', () => step(1));
  const zoomOut = btn('vz-zoom-out', 'menos', 'Achicar', () => zoomBy(1 / 1.25));
  const zoomIn = btn('vz-zoom-in', 'mas', 'Agrandar', () => zoomBy(1.25));
  const fitW = h('button', { class: 'btn btn-soft btn-sm vz-fit-width vz-desk', type: 'button', onClick: () => fit('width') }, 'Ajustar al ancho');
  const fitP = h('button', { class: 'btn btn-soft btn-sm vz-fit-page vz-desk', type: 'button', onClick: () => fit('page') }, 'Página entera');
  const bookBtn = h('button', { class: 'btn btn-soft btn-sm vz-book-btn vz-desk', type: 'button', 'aria-pressed': 'false', title: 'Leer como un libro: pantalla limpia, una página a la vez, y sigue donde quedaste', hidden: N < 2, onClick: () => toggleBook() }, icon('libro'), 'Modo libro');
  const bookItem = h('button', { class: 'vz-menu-item vz-m-book', type: 'button', hidden: N < 2, onClick: () => { closeMenu(); toggleBook(); } }, 'Modo libro');
  const navPrev = h('button', { class: 'vz-nav vz-nav-prev', type: 'button', hidden: true, title: 'Hoja anterior', 'aria-label': 'Hoja anterior', onClick: () => step(-1) }, icon('chevizq'));
  const navNext = h('button', { class: 'vz-nav vz-nav-next', type: 'button', hidden: true, title: 'Hoja siguiente', 'aria-label': 'Hoja siguiente', onClick: () => step(1) }, icon('chevder'));
  const searchBtn = btn('vz-search-btn', 'buscar', 'Buscar en el PDF', () => toggleSearch());
  const moreBtn = btn('vz-more-btn', 'puntos', 'Más opciones', () => toggleMenu());

  const bar = h(
    'div',
    { class: 'vz-bar' },
    sideBtn,
    h('div', { class: 'vz-pagebox' }, prevBtn, h('span', { class: 'vz-word' }, 'Página'), pageInput, h('span', { class: 'vz-of' }, h('span', { class: 'vz-sl' }, '/'), h('span', { class: 'vz-of-word' }, ' de '), h('b', { class: 'vz-total' }, String(N))), nextBtn),
    h('div', { class: 'vz-zoombox' }, zoomOut, zoomLabel, zoomIn),
    fitW,
    fitP,
    bookBtn,
    h('span', { class: 'vz-spacer' }),
    searchBtn,
    moreBtn,
  );

  // Menú "⋯" (en celular junta lo que no cabe en la barra)
  const menu = h(
    'div',
    { class: 'vz-menu', hidden: true },
    h('button', { class: 'vz-menu-item vz-m-width', type: 'button', onClick: () => { closeMenu(); fit('width'); } }, 'Ajustar al ancho'),
    h('button', { class: 'vz-menu-item vz-m-page', type: 'button', onClick: () => { closeMenu(); fit('page'); } }, 'Página entera'),
    bookItem,
    onOther && h('button', { class: 'vz-menu-item vz-m-other', type: 'button', onClick: () => { closeMenu(); onOther(); } }, 'Abrir otro PDF'),
  );
  function toggleMenu() { menu.hidden = !menu.hidden; }
  function closeMenu() { menu.hidden = true; }

  // Buscador
  const searchInput = h('input', { class: 'input vz-search-input', type: 'search', placeholder: 'Buscar en el PDF…', autocomplete: 'off', autocapitalize: 'none', spellcheck: 'false', enterkeyhint: 'search', 'aria-label': 'Buscar en el PDF' });
  const countEl = h('span', { class: 'vz-count', 'aria-live': 'polite' });
  const searchNote = h('div', { class: 'vz-search-note', hidden: true });
  const sPrev = btn('vz-hit-prev', 'arriba', 'Resultado anterior', () => stepHit(-1));
  const sNext = btn('vz-hit-next', 'abajo', 'Resultado siguiente', () => stepHit(1));
  const sClose = btn('vz-search-close', 'cerrar', 'Cerrar la búsqueda', () => toggleSearch(false));
  const searchBar = h('div', { class: 'vz-searchbar', hidden: true }, h('div', { class: 'vz-searchrow' }, searchInput, countEl, sPrev, sNext, sClose), searchNote);

  // Panel lateral
  const thumbsList = h('div', { class: 'vz-thumbs', role: 'list' });
  const outlineList = h('div', { class: 'vz-outline' });
  const tabThumbs = h('button', { class: 'vz-tab vz-tab-thumbs active', type: 'button', role: 'tab', onClick: () => showTab('thumbs') }, 'Miniaturas');
  const tabOutline = h('button', { class: 'vz-tab vz-tab-outline', type: 'button', role: 'tab', onClick: () => showTab('outline') }, 'Índice');
  const side = h('aside', { class: 'vz-side', hidden: true }, h('div', { class: 'vz-tabs', role: 'tablist' }, tabThumbs, tabOutline), thumbsList, outlineList);
  const sideBack = h('div', { class: 'vz-side-back', hidden: true, onClick: () => toggleSide(false) });

  // Modo libro, vista de texto: el texto del PDF reacomodado a la pantalla, con letra del tamaño que se quiera
  const lastChunk = Math.floor((N - 1) / CHUNK);
  const flowIn = h('div', { class: 'vz-flow-in', lang: 'es' });
  const flowEl = h('div', { class: 'vz-flow', hidden: true }, flowIn);
  let flow = false;
  let viewPref = lsGet(VIEW_KEY) === 'pagina' ? 'pagina' : 'texto';
  let fontPx = clamp(Number(lsGet(FONT_KEY)) || 19, 13, 44);
  let fChunk = -1; // tramo cargado
  let fCol = 0; // pantalla que se ve dentro del tramo
  let fCols = 1;
  let fStep = 1; // ancho de una pantalla
  let fToken = 0;
  let fBusy = false;
  let fAnchors = []; // dónde empieza cada página del PDF: { p, col }
  let fFigs = []; // páginas sin texto, que se muestran como imagen: [caja, página]
  let fRanges = []; // coincidencias de la búsqueda en el texto
  let lastQ = '';
  const linesCache = [];
  const viewBtn = h('button', { class: 'btn btn-soft btn-sm vz-view-btn', type: 'button', title: 'Cambiar entre el texto acomodado a la pantalla y la hoja tal como es', onClick: () => { setView(flow ? 'pagina' : 'texto'); setChrome(true); } }, 'Ver hoja original');
  const fontMinus = h('button', { class: 'btn btn-soft btn-sm vz-font-minus', type: 'button', title: 'Letra más chica', 'aria-label': 'Letra más chica', onClick: () => setFont(-2) }, 'A−');
  const fontPlus = h('button', { class: 'btn btn-soft btn-sm vz-font-plus', type: 'button', title: 'Letra más grande', 'aria-label': 'Letra más grande', onClick: () => setFont(2) }, 'A+');

  // Controles del modo libro (aparecen al tocar el centro de la hoja)
  const themeBtn = h('button', { class: 'btn btn-soft btn-sm vz-theme-btn', type: 'button', title: 'Cambiar el color del papel', onClick: () => setTheme(Object.keys(THEMES)[(Object.keys(THEMES).indexOf(theme) + 1) % 3]) }, `Fondo: ${THEMES[theme]}`);
  const twoBtn = h('button', { class: 'btn btn-soft btn-sm vz-two-btn vz-desk', type: 'button', 'aria-pressed': String(twoPref), hidden: N < 3, onClick: () => { twoPref = !twoPref; lsSet(TWO_KEY, twoPref ? '1' : '0'); twoBtn.setAttribute('aria-pressed', String(twoPref)); bookFit('page'); } }, 'Dos páginas');
  const bookTop = h(
    'div',
    { class: 'vz-booktop' },
    h('button', { class: 'btn btn-soft btn-sm vz-book-exit', type: 'button', onClick: () => toggleBook(false) }, icon('atras'), 'Salir'),
    h('span', { class: 'vz-book-title' }, file.name.replace(/\.pdf$/i, '')),
    btn('vz-book-index', 'panel', 'Índice y miniaturas', () => { setChrome(false); toggleSide(); }),
    btn('vz-book-search', 'buscar', 'Buscar en el libro', () => { setChrome(false); toggleSearch(true); }),
  );
  const slider = h('input', { class: 'vz-slider', type: 'range', min: '1', max: String(N), value: '1', 'aria-label': 'Avanzar por el libro' });
  const sliderLabel = h('span', { class: 'vz-slider-label' });
  const bookBottom = h('div', { class: 'vz-bookbottom' }, h('div', { class: 'vz-bookrow' }, slider, sliderLabel), h('div', { class: 'vz-bookrow vz-bookopts' }, viewBtn, fontMinus, fontPlus, twoBtn, themeBtn));
  const foot = h('div', { class: 'vz-foot', hidden: true });
  const pageLabel = (n) => `Página ${n} de ${N} · ${Math.round((n / N) * 100)} %`;
  slider.addEventListener('input', () => { sliderLabel.textContent = pageLabel(Number(slider.value)); setChrome(true); });
  slider.addEventListener('change', () => { goPage(Number(slider.value)); setChrome(true, true); });
  function setChrome(on, auto) {
    clearTimeout(chromeTimer);
    el.classList.toggle('chrome', on);
    if (on && auto) chromeTimer = setTimeout(() => setChrome(false), 4500);
  }
  function setTheme(name) {
    theme = name;
    lsSet(THEME_KEY, name);
    el.dataset.theme = name;
    themeBtn.textContent = `Fondo: ${THEMES[name]}`;
    setChrome(true);
  }
  const stage = h('div', { class: 'vz-stage' }, scroller, flowEl, navPrev, navNext, foot);
  const body = h('div', { class: 'vz-body' }, side, sideBack, stage);
  const el = h('div', { class: 'vz', style: { '--tool': COLOR, '--vz-pad': `${PAD}px`, '--vz-gap': `${GAP}px` } }, bar, menu, searchBar, body, bookTop, bookBottom);
  el.dataset.theme = theme;

  // ---------- Medidas ----------
  function applySize() {
    tops = [];
    let y = PAD;
    for (let i = 0; i < N; i++) {
      const vp = vps[i];
      const box = recs[i].box;
      box.style.width = `${vp.width * s}px`;
      box.style.height = `${vp.height * s}px`;
      tops[i] = y;
      y += vp.height * s + GAP;
    }
    pagesEl.style.setProperty('--total-scale-factor', String(s));
    zoomLabel.textContent = `${Math.round((s / (96 / 72)) * 100)} %`;
  }
  const pageAt = (y) => {
    let lo = 0;
    let hi = N - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (tops[mid] <= y) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  };
  const medianW = () => [...vps].map((v) => v.width).sort((a, b) => a - b)[N >> 1] || 600;

  function anchorAt(fx, fy) {
    const cx = scroller.scrollLeft + fx;
    const cy = scroller.scrollTop + fy;
    if (book) return { fx: cx / (scroller.scrollWidth || 1), fy: cy / (scroller.scrollHeight || 1) };
    const i = pageAt(cy);
    const box = recs[i].box;
    return { i, fx: (cx - box.offsetLeft) / (box.offsetWidth || 1), fy: (cy - tops[i]) / (vps[i].height * s || 1) };
  }
  function restoreAnchor(a, fx, fy) {
    if (book) {
      scroller.scrollLeft = a.fx * scroller.scrollWidth - fx;
      scroller.scrollTop = a.fy * scroller.scrollHeight - fy;
      return;
    }
    const box = recs[a.i].box;
    scroller.scrollLeft = box.offsetLeft + a.fx * box.offsetWidth - fx;
    scroller.scrollTop = tops[a.i] + a.fy * vps[a.i].height * s - fy;
  }

  /** Cambia el zoom dejando fijo el punto (fx, fy) de la ventana del visor. */
  function setScale(ns, fx = scroller.clientWidth / 2, fy = scroller.clientHeight / 2, anchor = null) {
    ns = clamp(ns, MIN_S, MAX_S);
    const a = anchor || anchorAt(fx, fy);
    s = ns;
    applySize();
    restoreAnchor(a, fx, fy);
    update();
  }
  function zoomBy(r) {
    mode = 'custom';
    setScale(s * r);
  }
  function fitScale(m) {
    const cw = scroller.clientWidth - 2 * PAD;
    if (book) {
      const list = pagesOf(spreadOf(cur - 1));
      // Una página sola (la tapa) ocupa lo mismo que ocuparía dentro de una hoja abierta
      const w = two && list.length === 1 ? 2 * vps[list[0]].width : list.reduce((a, i) => a + vps[i].width, 0);
      const hh = Math.max(...list.map((i) => vps[i].height));
      return m === 'width' ? (cw - 2) / w : Math.min((cw - 2) / w, (scroller.clientHeight - 2 * PAD - BOOK_FOOT - 2) / hh);
    }
    if (m === 'page') {
      const vp = vps[cur - 1];
      return Math.min(cw / vp.width, (scroller.clientHeight - 2 * PAD) / vp.height);
    }
    const w = cw / medianW();
    return m === 'auto' ? Math.min(w, 1.4) : w;
  }
  function fit(m) {
    if (book) return bookFit(m);
    mode = m;
    const keep = cur;
    s = clamp(fitScale(m), MIN_S, MAX_S);
    applySize();
    scroller.scrollLeft = 0;
    scroller.scrollTop = Math.max(0, tops[keep - 1] - PAD / 2);
    update();
  }

  // ---------- Modo libro ----------
  /** Número de hoja abierta en la que cae la página i (la tapa va sola; después 2-3, 4-5…). */
  const spreadOf = (i) => (two ? Math.ceil(i / 2) : i);
  function pagesOf(k) {
    if (k < 0 || k > spreadOf(N - 1)) return [];
    if (!two) return [k];
    return k === 0 ? [0] : [2 * k - 1, 2 * k].filter((i) => i < N);
  }
  /** Dos páginas enfrentadas solo si se pidió ("Dos páginas") y la pantalla no es de celular. */
  const calcTwo = () => twoPref && N >= 3 && !compact;
  const TURN = ['vz-left', 'vz-right', 'vz-single', 'vz-turn-next', 'vz-turn-prev', 'vz-fade'];
  /** Deja a la vista solo la hoja abierta de la página actual. dir: 1 o -1 anima el paso de hoja. */
  function showSpread(dir = 0) {
    const list = pagesOf(spreadOf(cur - 1));
    for (const i of shown) if (!list.includes(i)) recs[i].box.hidden = true;
    shown = list;
    list.forEach((i, n) => {
      const b = recs[i].box;
      b.classList.remove(...TURN);
      b.hidden = false;
      b.classList.add(list.length === 2 ? (n === 0 ? 'vz-left' : 'vz-right') : 'vz-single');
      if (dir) {
        void b.offsetWidth; // reinicia la animación
        const turns = dir > 0 ? n === list.length - 1 : n === 0;
        b.classList.add(turns ? (dir > 0 ? 'vz-turn-next' : 'vz-turn-prev') : 'vz-fade');
      }
    });
  }
  function bookFit(m = mode, dir = 0) {
    mode = m === 'auto' ? 'page' : m;
    two = calcTwo();
    showSpread(dir);
    s = clamp(fitScale(mode), MIN_S, MAX_S);
    applySize();
    scroller.scrollLeft = 0;
    scroller.scrollTop = 0;
    onPageChange();
    update();
  }
  function toggleBook(force) {
    const on = force ?? !book;
    if (on === book || !ready) return;
    book = on;
    closeMenu();
    toggleSide(false);
    el.classList.toggle('book', on);
    pagesEl.classList.toggle('vz-book', on);
    bookBtn.setAttribute('aria-pressed', String(on));
    bookItem.textContent = on ? 'Salir del modo libro' : 'Modo libro';
    if (on) {
      recs.forEach((r) => { r.box.hidden = true; });
      shown = [];
      // Sigue donde quedó la última vez (si no se avanzó ya por otro lado)
      const saved = readPos()[bookId];
      if (cur === 1 && saved?.p > 1 && saved.p <= N) {
        cur = saved.p;
        toast(`Sigues donde quedaste: página ${cur}`);
      }
      foot.hidden = false;
      bookFit('page');
      setChrome(true, true);
      if (viewPref === 'texto') setView('texto', false);
      else syncViewUi();
    } else {
      flowOff();
      savePos(bookId, cur, false);
      setChrome(false);
      foot.hidden = true;
      recs.forEach((r) => { r.box.hidden = false; r.box.classList.remove(...TURN); });
      shown = [];
      fit('auto');
      onPageChange();
      if (!compact && N > 1) toggleSide(true);
    }
    scroller.focus({ preventScroll: true });
  }
  /** Avanza o retrocede: una página en la columna, una hoja en modo libro. */
  function step(d) {
    if (!book) return goPage(cur + d);
    if (flow) return flowStep(d);
    const p = pagesOf(spreadOf(cur - 1) + d);
    if (p.length) goPage(p[0] + 1);
  }

  // ---------- Modo libro: vista de texto ----------
  const colOf = (left, base) => Math.max(0, Math.round((left - base) / fStep));
  const anchorCol = (p) => fAnchors.find((a) => a.p === p)?.col ?? 0;

  /** Arma los párrafos de un tramo. Un párrafo cortado por el salto de página se vuelve a unir. */
  async function flowNodes(c) {
    const from = c * CHUNK;
    const to = Math.min(N, from + CHUNK);
    const pages = [];
    const weight = new Map();
    for (let i = from; i < to; i++) {
      const lines = (linesCache[i] ||= await pageLines(src, i + 1).catch(() => []));
      for (const l of lines) {
        const k = Math.round(l.size * 2) / 2;
        weight.set(k, (weight.get(k) || 0) + l.text.length);
      }
      pages.push(lines);
    }
    const body = [...weight.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || 0;
    const nodes = [];
    const figs = [];
    let last = null;
    pages.forEach((lines, k) => {
      const i = from + k;
      const anc = h('span', { class: 'vz-anc', 'data-p': String(i) });
      const paras = flowParas(lines, vps[i].height, body);
      if (paras.reduce((n, p) => n + p.text.length, 0) < 15) {
        // Página sin texto (tapa, lámina, escaneo): se muestra la hoja como imagen
        const fig = h('div', { class: 'vz-flow-fig' }, anc);
        nodes.push(fig);
        figs.push([fig, i]);
        last = null;
        return;
      }
      paras.forEach((p, j) => {
        if (j === 0 && last && !last.heading && !p.heading && !/[.!?:…»”"]$/.test(last.text) && /^[a-záéíóúüñ]/.test(p.text)) {
          const hyphen = /[A-Za-zÁÉÍÓÚÜÑáéíóúüñ]-$/.test(last.text);
          if (hyphen) last.el.lastChild.data = last.el.lastChild.data.slice(0, -1);
          last.el.append(anc, (hyphen ? '' : ' ') + p.text);
          last.text = p.text;
          return;
        }
        const node = h(p.heading ? 'h3' : 'p', { class: p.heading ? 'vz-flow-h' : 'vz-flow-p' }, j === 0 ? anc : null, p.text);
        nodes.push(node);
        last = { el: node, text: p.text, heading: p.heading };
      });
    });
    return { nodes, figs };
  }

  /** Mide la pantalla y reparte el texto en pantallas (columnas del ancho de la vista). */
  function flowLayout() {
    const cw = flowEl.clientWidth;
    const padX = Math.round(Math.max(compact ? 20 : 32, (cw - 700) / 2));
    const W = cw - 2 * padX;
    const Hc = flowEl.clientHeight - 30 - 44;
    flowEl.style.padding = `30px ${padX}px 44px`;
    flowIn.style.columnWidth = `${W}px`;
    flowIn.style.columnGap = `${2 * padX}px`;
    flowIn.style.fontSize = `${fontPx}px`;
    for (const [fig, i] of fFigs) {
      const r = vps[i].width / vps[i].height;
      const w = Math.max(40, Math.min(W, (Hc - 4) * r));
      fig.style.width = `${w}px`;
      fig.style.height = `${w / r}px`;
    }
    fStep = cw || 1;
    fCols = Math.max(1, Math.round((flowIn.scrollWidth + 2 * padX) / fStep));
    const base = flowIn.getBoundingClientRect().left;
    fAnchors = [...flowIn.querySelectorAll('.vz-anc')].map((a) => ({ p: Number(a.dataset.p), col: colOf(a.getBoundingClientRect().left, base) }));
  }

  function flowShow(col) {
    fCol = clamp(col, 0, fCols - 1);
    flowIn.style.transform = `translateX(${-fCol * fStep}px)`;
    let p = fChunk * CHUNK;
    for (const a of fAnchors) if (a.col <= fCol) p = Math.max(p, a.p);
    cur = p + 1;
    onPageChange();
  }

  async function flowLoad(c, where = {}) {
    const my = ++fToken;
    fBusy = true;
    try {
      if (fChunk < 0) flowIn.replaceChildren(h('p', { class: 'vz-flow-wait' }, 'Preparando el texto…'));
      const built = await flowNodes(c);
      if (my !== fToken || !flow || destroyed) return;
      fChunk = c;
      fFigs = built.figs;
      flowIn.style.transform = '';
      flowIn.replaceChildren(...built.nodes);
      flowLayout();
      paintFlowHits();
      flowShow(where.last ? fCols - 1 : where.page != null ? anchorCol(where.page) : 0);
      drawFigs(my);
    } finally {
      if (my === fToken) fBusy = false;
    }
  }

  async function drawFigs(my) {
    for (const [fig, i] of fFigs) {
      const canvas = await renderPage(src, i + 1, { scale: ((parseFloat(fig.style.width) || 300) / vps[i].width) * dpr(), maxPixels: MAX_PIXELS }).catch(() => null);
      if (!canvas) continue;
      if (my !== fToken || !flow || destroyed) {
        canvas.width = 0;
        canvas.height = 0;
        return;
      }
      canvas.className = 'vz-flow-img';
      fig.append(canvas);
    }
  }

  function flowStep(d) {
    if (fBusy || fChunk < 0) return;
    const n = fCol + d;
    if (n < 0) {
      if (fChunk > 0) flowLoad(fChunk - 1, { last: true });
    } else if (n >= fCols) {
      if (fChunk < lastChunk) flowLoad(fChunk + 1);
    } else flowShow(n);
  }
  function flowGo(n) {
    if (fBusy) return;
    const c = Math.floor((n - 1) / CHUNK);
    if (c === fChunk) flowShow(anchorCol(n - 1));
    else flowLoad(c, { page: n - 1 });
  }

  /** Vuelve a repartir el texto (cambió la pantalla o la letra) sin perder el párrafo que se estaba leyendo. */
  function flowRelayout() {
    if (!flow || fBusy || fChunk < 0) return;
    const base = flowIn.getBoundingClientRect().left;
    const blocks = [...flowIn.children];
    const keep = blocks.find((b) => colOf(b.getBoundingClientRect().left, base) >= fCol) || blocks[blocks.length - 1];
    flowLayout();
    flowShow(keep ? colOf(keep.getBoundingClientRect().left, flowIn.getBoundingClientRect().left) : 0);
  }
  function setFont(d) {
    fontPx = clamp(fontPx + d, 13, 44);
    lsSet(FONT_KEY, String(fontPx));
    flowRelayout();
    setChrome(true);
  }

  function syncViewUi() {
    viewBtn.textContent = flow ? 'Ver hoja original' : 'Ver solo texto';
    fontMinus.hidden = fontPlus.hidden = !flow;
    twoBtn.hidden = flow || N < 3 || compact;
  }
  function flowOff() {
    flow = false;
    fToken++;
    fBusy = false;
    fChunk = -1;
    fFigs = [];
    flowEl.hidden = true;
    scroller.hidden = false;
    el.classList.remove('flow');
    flowIn.replaceChildren();
    clearFlowHits();
    syncViewUi();
  }
  /** Cambia la vista del modo libro: 'texto' (acomodado a la pantalla) o 'pagina' (la hoja tal cual). */
  async function setView(v, save = true) {
    if (save) {
      viewPref = v;
      lsSet(VIEW_KEY, v);
    }
    if ((v === 'texto') === flow) return syncViewUi();
    if (v !== 'texto') {
      flowOff();
      if (book) bookFit('page');
      return;
    }
    flow = true;
    fChunk = -1;
    scroller.hidden = true;
    flowEl.hidden = false;
    el.classList.add('flow');
    syncViewUi();
    flowIn.style.transform = '';
    flowIn.replaceChildren(h('p', { class: 'vz-flow-wait' }, 'Preparando el texto…'));
    if (await checkTextless()) {
      if (!flow) return;
      toast('Este PDF no tiene texto (son fotos de hojas): se muestran las hojas tal cual.', 'warn');
      flowOff();
      if (book) bookFit('page');
      return;
    }
    if (!flow) return;
    await flowLoad(Math.floor((cur - 1) / CHUNK), { page: cur - 1 });
  }

  // Búsqueda dentro de la vista de texto (resaltado del navegador)
  const canMark = typeof Highlight !== 'undefined' && !!window.CSS?.highlights;
  function clearFlowHits() {
    fRanges = [];
    if (!canMark) return;
    CSS.highlights.delete('vz-hit');
    CSS.highlights.delete('vz-hit-cur');
  }
  function paintFlowHits() {
    clearFlowHits();
    if (!flow || !hits.length || !lastQ) return;
    let p = fChunk * CHUNK;
    const w = document.createTreeWalker(flowIn, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
    for (let n = w.nextNode(); n; n = w.nextNode()) {
      if (n.nodeType === 1) {
        if (n.classList.contains('vz-anc')) p = Number(n.dataset.p);
        continue;
      }
      const f = foldText(n.data);
      let at = 0;
      while ((at = f.indexOf(lastQ, at)) !== -1) {
        const r = new Range();
        r.setStart(n, at);
        r.setEnd(n, at + lastQ.length);
        fRanges.push({ p, range: r });
        at += lastQ.length;
      }
    }
    if (canMark && fRanges.length) CSS.highlights.set('vz-hit', new Highlight(...fRanges.map((r) => r.range)));
  }
  async function flowReveal() {
    const x = hits[hitIdx];
    if (!x || fBusy) return;
    if (Math.floor(x.page / CHUNK) !== fChunk) await flowLoad(Math.floor(x.page / CHUNK), { page: x.page });
    else paintFlowHits();
    if (!flow) return;
    const cand = fRanges.filter((r) => r.p === x.page);
    const t = cand[(hitsByPage.get(x.page) || []).indexOf(x)] || cand[0];
    const rc = t?.range.getClientRects()[0];
    if (rc) {
      if (canMark) CSS.highlights.set('vz-hit-cur', new Highlight(t.range));
      flowShow(colOf(rc.left, flowIn.getBoundingClientRect().left));
    } else flowShow(anchorCol(x.page));
    setCount();
  }

  // Tocar los lados de la hoja pasa de hoja; tocar el centro muestra u oculta los controles
  const onTap = (host) => (e) => {
    if (!book || e.target.closest?.('a') || String(getSelection() || '')) return;
    const r = host.getBoundingClientRect();
    const f = (e.clientX - r.left) / r.width;
    const fitsW = host === flowEl || scroller.scrollWidth <= scroller.clientWidth + 1;
    if (fitsW && f < 0.28) step(-1);
    else if (fitsW && f > 0.72) step(1);
    else setChrome(!el.classList.contains('chrome'));
  };
  scroller.addEventListener('click', onTap(scroller));
  flowEl.addEventListener('click', onTap(flowEl));
  flowEl.addEventListener('wheel', (e) => {
    if (e.ctrlKey || e.metaKey) return;
    e.preventDefault();
    const now = Date.now();
    const d = Math.abs(e.deltaY) >= Math.abs(e.deltaX) ? e.deltaY : e.deltaX;
    if (Math.abs(d) >= 4 && now - lastWheelFlip > 380) {
      lastWheelFlip = now;
      step(d > 0 ? 1 : -1);
    }
  }, { passive: false });
  flowEl.addEventListener('touchstart', (e) => { swipe = e.touches.length === 1 ? { x: e.touches[0].clientX, y: e.touches[0].clientY, t: Date.now() } : null; }, { passive: true });
  flowEl.addEventListener('touchend', (e) => { trySwipe(e, true); swipe = null; }, { passive: true });
  /** Deslizar con un dedo hacia un lado pasa de hoja. */
  function trySwipe(e, fitsW) {
    if (!swipe || !book || e.type !== 'touchend' || e.changedTouches.length !== 1) return;
    const dx = e.changedTouches[0].clientX - swipe.x;
    const dy = e.changedTouches[0].clientY - swipe.y;
    if (fitsW && Date.now() - swipe.t < 700 && Math.abs(dx) > 45 && Math.abs(dx) > Math.abs(dy) * 1.5 && !String(getSelection() || '')) step(dx < 0 ? 1 : -1);
  }

  // ---------- Gestos de zoom (pellizco y Ctrl+rueda): se ve al instante y se rehace nítido al soltar ----------
  let gest = null;
  function gestStart(fx, fy) {
    gest = { fx0: fx, fy0: fy, r: 1, anchor: anchorAt(fx, fy), fx, fy };
    pagesEl.style.transformOrigin = `${scroller.scrollLeft + fx}px ${scroller.scrollTop + fy}px`;
  }
  function gestMove(r, fx, fy) {
    gest.r = clamp(r, MIN_S / s, MAX_S / s);
    gest.fx = fx;
    gest.fy = fy;
    pagesEl.style.transform = `translate(${fx - gest.fx0}px, ${fy - gest.fy0}px) scale(${gest.r})`;
  }
  function gestEnd() {
    if (!gest) return;
    const g = gest;
    gest = null;
    pagesEl.style.transform = '';
    pagesEl.style.transformOrigin = '';
    mode = 'custom';
    if (Math.abs(g.r - 1) < 0.005 && Math.abs(g.fx - g.fx0) < 1 && Math.abs(g.fy - g.fy0) < 1) return;
    setScale(s * g.r, g.fx, g.fy, g.anchor);
  }

  let wheelTimer;
  scroller.addEventListener(
    'wheel',
    (e) => {
      if (!(e.ctrlKey || e.metaKey)) {
        // Modo libro: si la hoja cabe entera, la rueda pasa de hoja
        if (book && Math.abs(e.deltaY) > Math.abs(e.deltaX) && scroller.scrollHeight <= scroller.clientHeight + 1) {
          e.preventDefault();
          const now = Date.now();
          if (Math.abs(e.deltaY) >= 4 && now - lastWheelFlip > 380) {
            lastWheelFlip = now;
            step(e.deltaY > 0 ? 1 : -1);
          }
        }
        return;
      }
      e.preventDefault();
      const r = scroller.getBoundingClientRect();
      const fx = e.clientX - r.left;
      const fy = e.clientY - r.top;
      if (!gest) gestStart(fx, fy);
      const k = e.deltaMode === 1 ? 0.05 : 0.0025;
      gestMove(gest.r * Math.exp(-e.deltaY * k), gest.fx0, gest.fy0);
      clearTimeout(wheelTimer);
      wheelTimer = setTimeout(gestEnd, 180);
    },
    { passive: false },
  );

  let pinch = null;
  const mid = (t) => {
    const r = scroller.getBoundingClientRect();
    return { x: (t[0].clientX + t[1].clientX) / 2 - r.left, y: (t[0].clientY + t[1].clientY) / 2 - r.top, d: Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY) };
  };
  scroller.addEventListener(
    'touchstart',
    (e) => {
      swipe = book && e.touches.length === 1 ? { x: e.touches[0].clientX, y: e.touches[0].clientY, t: Date.now() } : null;
      if (e.touches.length === 2) {
        const m = mid(e.touches);
        pinch = { d0: Math.max(m.d, 1) };
        if (gest) gestEnd();
        gestStart(m.x, m.y);
      }
    },
    { passive: true },
  );
  scroller.addEventListener(
    'touchmove',
    (e) => {
      if (!pinch || e.touches.length < 2) return;
      if (e.cancelable) e.preventDefault();
      const m = mid(e.touches);
      gestMove(m.d / pinch.d0, m.x, m.y);
    },
    { passive: false },
  );
  const pinchEnd = (e) => {
    if (pinch && e.touches.length < 2) {
      pinch = null;
      gestEnd();
    } else trySwipe(e, scroller.scrollWidth <= scroller.clientWidth + 1);
    swipe = null;
  };
  scroller.addEventListener('touchend', pinchEnd, { passive: true });
  scroller.addEventListener('touchcancel', pinchEnd, { passive: true });

  // ---------- Dibujar solo lo que se ve ----------
  function release(i) {
    const r = recs[i];
    r.wanted = false;
    need.delete(i);
    if (r.canvas) {
      r.canvas.width = 0;
      r.canvas.height = 0;
      r.canvas.remove();
      r.canvas = null;
    }
    r.rendered = 0;
    r.tl?.cancel?.();
    r.tl = null;
    r.deco = false;
    r.text.replaceChildren();
    r.links.replaceChildren();
    r.hl.replaceChildren();
    r.box.classList.remove('has-canvas');
  }

  function update() {
    if (!ready || destroyed || flow) return;
    const top = scroller.scrollTop;
    const hgt = scroller.clientHeight;
    let list = [];
    if (book) {
      // La hoja abierta y las vecinas, para que pasar de hoja sea inmediato
      const k = spreadOf(cur - 1);
      list = [...pagesOf(k), ...pagesOf(k + 1), ...pagesOf(k - 1)];
    } else {
      const c = pageAt(top + Math.min(hgt * 0.4, 320)) + 1;
      if (c !== cur) {
        cur = c;
        onPageChange();
      }
      const lo = pageAt(top - hgt);
      const hi = pageAt(top + hgt * 2);
      const midY = top + hgt / 2;
      for (let i = lo; i <= hi; i++) list.push(i);
      if (list.length > MAX_ALIVE) {
        list.sort((a, b) => Math.abs(tops[a] - midY) - Math.abs(tops[b] - midY));
        list = list.slice(0, MAX_ALIVE);
      }
    }
    const want = new Set(list);
    for (let i = 0; i < N; i++) {
      if (!want.has(i) && (recs[i].canvas || recs[i].wanted)) release(i);
    }
    const target = s * dpr();
    for (const i of list) {
      const r = recs[i];
      r.wanted = true;
      if ((!r.canvas || r.rendered !== target) && !r.busy) need.add(i);
      if (r.canvas && !r.deco && !r.box.hidden) {
        r.deco = true;
        decorate(i);
      }
    }
    pump();
  }

  function pump() {
    while (running < 2 && need.size) {
      const midY = scroller.scrollTop + scroller.clientHeight / 2;
      const far = (i) => (book ? Math.abs(i - (cur - 1)) : Math.abs(tops[i] - midY));
      let best = null;
      for (const i of need) if (best === null || far(i) < far(best)) best = i;
      need.delete(best);
      renderOne(best);
    }
  }

  async function renderOne(i) {
    const r = recs[i];
    if (!r.wanted || r.busy) return;
    r.busy = true;
    running++;
    const target = s * dpr();
    try {
      const canvas = await renderPage(src, i + 1, { scale: target / 1, maxPixels: MAX_PIXELS }).catch(() => null);
      if (destroyed || !r.wanted || !canvas) {
        if (canvas) { canvas.width = 0; canvas.height = 0; }
        return;
      }
      canvas.className = 'vz-canvas';
      const old = r.canvas;
      r.box.insertBefore(canvas, r.box.firstChild);
      if (old) { old.width = 0; old.height = 0; old.remove(); }
      r.canvas = canvas;
      r.rendered = target;
      r.box.classList.add('has-canvas');
      if (!r.deco && !r.box.hidden) {
        r.deco = true;
        decorate(i);
      }
      paintHits(i);
    } finally {
      r.busy = false;
      running--;
      if (r.wanted && r.rendered !== s * dpr()) need.add(i);
      pump();
    }
  }

  /** Texto seleccionable y enlaces de una página (una sola vez mientras está dibujada). */
  async function decorate(i) {
    const r = recs[i];
    try {
      const page = await doc.getPage(i + 1);
      if (!r.wanted) return;
      const vp = vps[i];
      try {
        const tl = new TextLayer({ textContentSource: page.streamTextContent(), container: r.text, viewport: page.getViewport({ scale: 1 }) });
        r.tl = tl;
        await tl.render();
      } catch {
        /* sin capa de texto: se sigue viendo bien */
      }
      if (!r.wanted) return;
      const anns = await page.getAnnotations({ intent: 'display' });
      if (!r.wanted) return;
      for (const a of anns) {
        if (a.annotationType !== 2 || !a.rect) continue;
        const url = a.url || a.unsafeUrl;
        if (!url && !a.dest) continue;
        const [x1, y1, x2, y2] = rectToView(vp, a.rect);
        const link = h('a', {
          class: 'vz-link',
          style: { left: `${(Math.min(x1, x2) / vp.width) * 100}%`, top: `${(Math.min(y1, y2) / vp.height) * 100}%`, width: `${(Math.abs(x2 - x1) / vp.width) * 100}%`, height: `${(Math.abs(y2 - y1) / vp.height) * 100}%` },
        });
        if (url && /^(https?:|mailto:|tel:)/i.test(url)) {
          link.href = url;
          link.target = '_blank';
          link.rel = 'noopener noreferrer';
          link.title = url;
        } else if (a.dest) {
          link.href = '#';
          link.title = 'Ir a esa parte';
          link.addEventListener('click', (e) => { e.preventDefault(); jumpDest(a.dest); });
        } else continue;
        r.links.append(link);
      }
    } catch (e) {
      console.warn('capa de página', e);
    }
  }

  // ---------- Navegación ----------
  function goPage(n, y = 0) {
    n = clamp(Math.round(n) || 1, 1, N);
    if (book && flow) {
      flowGo(n);
      toggleSide(false);
      return;
    }
    if (book) {
      const dir = Math.sign(spreadOf(n - 1) - spreadOf(cur - 1));
      cur = n;
      if (mode === 'custom') {
        showSpread(dir);
        scroller.scrollLeft = 0;
        scroller.scrollTop = 0;
        onPageChange();
        update();
      } else bookFit(mode, dir);
      if (y) scroller.scrollTop = Math.max(0, recs[n - 1].box.offsetTop + y * s - PAD);
      toggleSide(false);
      return;
    }
    scroller.scrollTop = Math.max(0, tops[n - 1] - PAD / 2 + y * s);
    update();
    if (compact) toggleSide(false);
  }
  function onPageChange() {
    if (document.activeElement !== pageInput) pageInput.value = String(cur);
    prevBtn.disabled = flow ? fChunk <= 0 && fCol <= 0 : book ? spreadOf(cur - 1) <= 0 : cur <= 1;
    nextBtn.disabled = flow ? fChunk >= lastChunk && fCol >= fCols - 1 : book ? spreadOf(cur - 1) >= spreadOf(N - 1) : cur >= N;
    navPrev.hidden = !book || prevBtn.disabled;
    navNext.hidden = !book || nextBtn.disabled;
    if (book) {
      foot.textContent = sliderLabel.textContent = pageLabel(cur);
      slider.value = String(cur);
      savePos(bookId, cur, true);
    }
    thumbsList.querySelectorAll('.vz-thumb.active').forEach((t) => t.classList.remove('active'));
    const t = thumbsList.children[cur - 1];
    if (t) {
      t.classList.add('active');
      if (!side.hidden && thumbsList.clientHeight) {
        const top = t.offsetTop - thumbsList.offsetTop;
        if (top < thumbsList.scrollTop || top + t.offsetHeight > thumbsList.scrollTop + thumbsList.clientHeight) thumbsList.scrollTop = top - 20;
      }
    }
  }
  pageInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      goPage(Number(pageInput.value));
      pageInput.blur();
    }
  });
  pageInput.addEventListener('change', () => goPage(Number(pageInput.value)));
  pageInput.addEventListener('focus', () => pageInput.select());

  async function resolveDest(dest) {
    let d = dest;
    if (typeof d === 'string') d = await doc.getDestination(d);
    if (!Array.isArray(d)) return null;
    const page = typeof d[0] === 'object' && d[0] !== null ? await doc.getPageIndex(d[0]) : d[0];
    let y = 0;
    const kind = d[1]?.name;
    const vp = vps[clamp(page, 0, N - 1)];
    if (kind === 'XYZ' && typeof d[3] === 'number') y = vp.convertToViewportPoint(0, d[3])[1];
    else if (kind === 'FitH' && typeof d[2] === 'number') y = vp.convertToViewportPoint(0, d[2])[1];
    return { page: clamp(page, 0, N - 1) + 1, y: Math.max(0, y) };
  }
  async function jumpDest(dest) {
    try {
      const r = await resolveDest(dest);
      if (r) goPage(r.page, r.y);
    } catch {
      toast('No se pudo ir a ese lugar.');
    }
  }

  // ---------- Panel lateral ----------
  let thumbsBuilt = false;
  let outlineBuilt = false;
  function toggleSide(force) {
    const open = force ?? side.hidden;
    side.hidden = !open;
    sideBack.hidden = !(open && (compact || book));
    el.classList.toggle('side-open', open);
    sideBtn.setAttribute('aria-pressed', String(open));
    if (open) showTab(tabOutline.classList.contains('active') ? 'outline' : 'thumbs');
  }
  function showTab(name) {
    tabThumbs.classList.toggle('active', name === 'thumbs');
    tabOutline.classList.toggle('active', name === 'outline');
    thumbsList.hidden = name !== 'thumbs';
    outlineList.hidden = name !== 'outline';
    if (name === 'thumbs') buildThumbs();
    else buildOutline();
  }
  function buildThumbs() {
    if (thumbsBuilt) return;
    thumbsBuilt = true;
    for (let i = 0; i < N; i++) {
      const th = h('div', { class: 'thumb' });
      lazyThumb(th, src, i + 1, 120);
      thumbsList.append(h('button', { class: 'vz-thumb', type: 'button', role: 'listitem', title: `Ir a la página ${i + 1}`, onClick: () => goPage(i + 1) }, th, h('span', { class: 'vz-thumb-n' }, String(i + 1))));
    }
    onPageChange();
  }
  async function buildOutline() {
    if (outlineBuilt) return;
    outlineBuilt = true;
    outlineList.replaceChildren(h('p', { class: 'muted small vz-outline-empty' }, 'Buscando el índice…'));
    let outline = null;
    try {
      outline = await doc.getOutline();
    } catch {
      /* sin índice */
    }
    if (!outline?.length) {
      outlineList.replaceChildren(h('p', { class: 'muted vz-outline-empty' }, 'Este PDF no tiene índice.'));
      return;
    }
    const rows = [];
    let count = 0;
    const walk = (items, level) => {
      for (const it of items) {
        if (count++ > 2000) return;
        const url = it.url && /^(https?:|mailto:)/i.test(it.url) ? it.url : null;
        const row = h(
          url ? 'a' : 'button',
          {
            class: 'vz-outline-item',
            style: { 'padding-left': `${10 + Math.min(level, 4) * 16}px` },
            type: url ? null : 'button',
            href: url,
            target: url ? '_blank' : null,
            rel: url ? 'noopener noreferrer' : null,
            onClick: url ? null : () => it.dest && jumpDest(it.dest),
          },
          (it.title || '').trim() || 'Sin título',
        );
        rows.push(row);
        if (it.items?.length) walk(it.items, level + 1);
      }
    };
    walk(outline, 0);
    outlineList.replaceChildren(...rows);
  }

  // ---------- Buscador ----------
  const texts = []; // por página: { f: texto sin tildes, parts: [{ it, from, len }] }
  let searchToken = 0;
  let hits = [];
  let hitIdx = -1;
  let textless = null; // null = sin revisar
  const hitsByPage = new Map();

  async function pageText(i) {
    if (texts[i]) return texts[i];
    let f = '';
    const parts = [];
    try {
      const items = await pageTextItems(src, i + 1);
      for (const it of items) {
        const t = foldText(it.str);
        parts.push({ it, from: f.length, len: t.length });
        f += t;
        if (it.hasEOL) f += ' ';
      }
    } catch {
      /* página sin texto */
    }
    return (texts[i] = { f, parts, chars: f.replace(/\s/g, '').length });
  }

  function hitRects(i, h0) {
    const { parts } = texts[i];
    const vp = vps[i];
    const out = [];
    for (const p of parts) {
      const a = Math.max(h0.from, p.from);
      const b = Math.min(h0.to, p.from + p.len);
      if (b <= a || !p.len) continue;
      const [ta, tb, , td, e, f] = p.it.transform;
      const w = p.it.width || 0;
      const ht = p.it.height || Math.hypot(ta, tb) || Math.abs(td) || 10;
      const x0 = e + (w * (a - p.from)) / p.len;
      const x1 = e + (w * (b - p.from)) / p.len;
      const [vx1, vy1, vx2, vy2] = rectToView(vp, [x0, f - ht * 0.2, x1, f + ht * 0.85]);
      out.push({ l: Math.min(vx1, vx2), t: Math.min(vy1, vy2), w: Math.abs(vx2 - vx1), h: Math.abs(vy2 - vy1) });
    }
    return out;
  }
  function paintHits(i) {
    const r = recs[i];
    r.hl.replaceChildren();
    const list = hitsByPage.get(i);
    if (!list) return;
    const vp = vps[i];
    for (const hh of list) {
      for (const q of hitRects(i, hh)) {
        r.hl.append(
          h('div', {
            class: `vz-hl${hits[hitIdx] === hh ? ' cur' : ''}`,
            style: { left: `${(q.l / vp.width) * 100}%`, top: `${(q.t / vp.height) * 100}%`, width: `${(q.w / vp.width) * 100}%`, height: `${(q.h / vp.height) * 100}%` },
          }),
        );
      }
    }
  }
  const repaintAll = () => {
    recs.forEach((r, i) => r.wanted && paintHits(i));
    if (flow) paintFlowHits();
  };

  function setCount() {
    if (!searchInput.value.trim()) countEl.textContent = '';
    else if (!hits.length) countEl.textContent = 'Sin resultados';
    else countEl.textContent = `${hitIdx + 1} de ${hits.length}`;
    sPrev.disabled = sNext.disabled = hits.length < 2;
  }

  async function checkTextless() {
    if (textless !== null) return textless;
    let chars = 0;
    for (let i = 0; i < Math.min(N, 5); i++) chars += (await pageText(i)).chars;
    textless = chars < 15;
    return textless;
  }
  function showNote(kind) {
    if (!kind) {
      searchNote.hidden = true;
      searchNote.replaceChildren();
      return;
    }
    searchNote.hidden = false;
    searchNote.replaceChildren(
      h('p', {}, 'Este PDF no tiene texto que se pueda buscar: parece un escaneo (fotos de hojas).'),
      h('button', { class: 'btn btn-primary btn-sm vz-ocr-btn', type: 'button', onClick: () => document.dispatchEvent(new CustomEvent('pdffacil:continuar', { detail: { file, tool: 'ocr' } })) }, icon('ocr'), 'Texto buscable (OCR)'),
    );
  }

  async function runSearch() {
    const q = foldText(searchInput.value.replace(/\s+/g, ' ').trim());
    const my = ++searchToken;
    lastQ = q;
    hits = [];
    hitIdx = -1;
    hitsByPage.clear();
    repaintAll();
    setCount();
    showNote(false);
    if (!q) return;
    if (await checkTextless()) {
      if (my === searchToken) {
        countEl.textContent = '';
        showNote(true);
      }
      return;
    }
    countEl.textContent = 'Buscando…';
    const found = [];
    for (let i = 0; i < N; i++) {
      const t = await pageText(i);
      if (my !== searchToken) return;
      let at = 0;
      while ((at = t.f.indexOf(q, at)) !== -1) {
        found.push({ page: i, from: at, to: at + q.length });
        at += q.length;
      }
      if (i % 8 === 7) {
        countEl.textContent = `Buscando… ${Math.round(((i + 1) / N) * 100)} %`;
        await nextFrame();
        if (my !== searchToken) return;
      }
    }
    hits = found;
    for (const x of hits) {
      if (!hitsByPage.has(x.page)) hitsByPage.set(x.page, []);
      hitsByPage.get(x.page).push(x);
    }
    // Primera coincidencia desde la página que se está viendo
    hitIdx = hits.length ? Math.max(0, hits.findIndex((x) => x.page >= cur - 1)) : -1;
    if (hits.length && hits.findIndex((x) => x.page >= cur - 1) === -1) hitIdx = 0;
    setCount();
    repaintAll();
    if (hitIdx >= 0) revealHit();
  }

  function revealHit() {
    const x = hits[hitIdx];
    if (!x) return;
    if (flow) return void flowReveal();
    const rects = hitRects(x.page, x);
    const q = rects[0];
    const hgt = scroller.clientHeight;
    if (book) {
      if (!shown.includes(x.page)) goPage(x.page + 1);
      const box = recs[x.page].box;
      if (q) {
        const left = box.offsetLeft + q.l * s;
        const top = box.offsetTop + q.t * s;
        if (top < scroller.scrollTop + 20 || top + q.h * s > scroller.scrollTop + hgt - 20) scroller.scrollTop = Math.max(0, top - hgt * 0.35);
        if (left < scroller.scrollLeft + 20 || left + q.w * s > scroller.scrollLeft + scroller.clientWidth - 20) scroller.scrollLeft = Math.max(0, left - scroller.clientWidth / 3);
      }
      update();
      repaintAll();
      setCount();
      return;
    }
    if (q) {
      scroller.scrollTop = Math.max(0, tops[x.page] + q.t * s - hgt * 0.35);
      const left = recs[x.page].box.offsetLeft + q.l * s;
      if (left < scroller.scrollLeft + 20 || left + q.w * s > scroller.scrollLeft + scroller.clientWidth - 20) scroller.scrollLeft = Math.max(0, left - scroller.clientWidth / 3);
    } else scroller.scrollTop = Math.max(0, tops[x.page] - PAD / 2);
    update();
    repaintAll();
    setCount();
  }
  function stepHit(d) {
    if (!hits.length) return;
    hitIdx = (hitIdx + d + hits.length) % hits.length;
    revealHit();
  }
  function toggleSearch(force) {
    const open = force ?? searchBar.hidden;
    searchBar.hidden = !open;
    searchBtn.setAttribute('aria-pressed', String(open));
    if (open) {
      searchInput.focus();
      searchInput.select();
      checkTextless().then((t) => t && !searchBar.hidden && showNote(true));
    } else {
      searchToken++;
      hits = [];
      hitIdx = -1;
      hitsByPage.clear();
      repaintAll();
      showNote(false);
      searchInput.value = '';
      setCount();
      scroller.focus({ preventScroll: true });
    }
    scrollerResized();
  }
  let searchTimer;
  searchInput.addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(runSearch, 350);
  });
  searchInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      clearTimeout(searchTimer);
      if (searchInput.dataset.last === searchInput.value && hits.length) stepHit(e.shiftKey ? -1 : 1);
      else {
        searchInput.dataset.last = searchInput.value;
        runSearch();
      }
    } else if (e.key === 'Escape') {
      e.stopPropagation();
      toggleSearch(false);
    }
  });
  searchInput.addEventListener('input', () => { searchInput.dataset.last = ''; });

  // ---------- Teclado ----------
  /** Esc: cierra lo que esté abierto (menú, búsqueda, panel en celular). true si cerró algo. */
  function escape() {
    if (!menu.hidden) closeMenu();
    else if (!searchBar.hidden) toggleSearch(false);
    else if (!side.hidden && (compact || book)) toggleSide(false);
    else if (book) toggleBook(false);
    else return false;
    return true;
  }
  const onKey = (e) => {
    if (destroyed || !el.isConnected) return document.removeEventListener('keydown', onKey);
    if ([...document.querySelectorAll('.modal-back')].some((m) => el.compareDocumentPosition(m) & Node.DOCUMENT_POSITION_FOLLOWING)) return;
    const t = e.target;
    const typing = t instanceof HTMLElement && (t.matches('input, textarea, select') || t.isContentEditable);
    if ((e.ctrlKey || e.metaKey) && (e.key === 'f' || e.key === 'F')) {
      e.preventDefault();
      toggleSearch(true);
      return;
    }
    if (typing || e.altKey) return;
    if ((e.ctrlKey || e.metaKey) && !['+', '-', '=', '0'].includes(e.key)) return;
    const hgt = scroller.clientHeight;
    const fitsW = scroller.scrollWidth <= scroller.clientWidth + 1;
    if (flow) {
      // Vista de texto: todas las teclas de moverse pasan de pantalla; + y - cambian la letra
      const k = e.key;
      if (['ArrowRight', 'ArrowDown', 'PageDown'].includes(k) || (k === ' ' && !e.shiftKey)) step(1);
      else if (['ArrowLeft', 'ArrowUp', 'PageUp'].includes(k) || k === ' ') step(-1);
      else if (k === 'Home') goPage(1);
      else if (k === 'End') goPage(N);
      else if (k === '+' || k === '=') setFont(2);
      else if (k === '-') setFont(-2);
      else if (k === 'Escape') escape();
      else return;
      e.preventDefault();
      return;
    }
    if (book) {
      // Modo libro: las teclas de avanzar pasan de hoja (las flechas arriba/abajo, solo si la hoja cabe entera)
      const k = e.key;
      const fitsH = scroller.scrollHeight <= scroller.clientHeight + 1;
      const fwd = k === 'PageDown' || (k === ' ' && !e.shiftKey) || (fitsH && k === 'ArrowDown');
      const back = k === 'PageUp' || (k === ' ' && e.shiftKey) || (fitsH && k === 'ArrowUp');
      if (fwd || back || k === 'Home' || k === 'End') {
        e.preventDefault();
        if (k === 'Home') goPage(1);
        else if (k === 'End') goPage(N);
        else step(fwd ? 1 : -1);
        return;
      }
    }
    let used = true;
    switch (e.key) {
      case 'ArrowDown': scroller.scrollBy(0, 70); break;
      case 'ArrowUp': scroller.scrollBy(0, -70); break;
      case 'PageDown': scroller.scrollBy(0, hgt * 0.9); break;
      case 'PageUp': scroller.scrollBy(0, -hgt * 0.9); break;
      case ' ': scroller.scrollBy(0, e.shiftKey ? -hgt * 0.9 : hgt * 0.9); break;
      case 'Home': scroller.scrollTo(0, 0); break;
      case 'End': scroller.scrollTo(0, scroller.scrollHeight); break;
      case 'ArrowRight': if (fitsW) step(1); else scroller.scrollBy(70, 0); break;
      case 'ArrowLeft': if (fitsW) step(-1); else scroller.scrollBy(-70, 0); break;
      case '+': case '=': zoomBy(1.25); break;
      case '-': zoomBy(1 / 1.25); break;
      case '0': fit(book ? 'page' : 'width'); break;
      case 'Escape': used = escape(); break;
      default: used = false;
    }
    if (used) e.preventDefault();
  };
  document.addEventListener('keydown', onKey);
  document.addEventListener('pointerdown', (e) => {
    if (!menu.hidden && !menu.contains(e.target) && !moreBtn.contains(e.target)) closeMenu();
  });

  scroller.addEventListener('scroll', () => {
    if (scroller._raf) return;
    scroller._raf = requestAnimationFrame(() => {
      scroller._raf = 0;
      update();
    });
  }, { passive: true });

  // ---------- Tamaño de la ventana ----------
  let resizeTimer;
  let lastW = 0;
  let lastH = 0;
  function scrollerResized() {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      if (destroyed || !el.isConnected) return;
      if (flow) return flowRelayout();
      if (!scroller.clientWidth) return;
      const w = scroller.clientWidth;
      const hh = scroller.clientHeight;
      if (!ready) return;
      if (book) {
        if (mode !== 'custom' && (w !== lastW || hh !== lastH)) bookFit();
        else update();
      } else if (w !== lastW && (mode === 'auto' || mode === 'width')) fit(mode);
      else if ((w !== lastW || hh !== lastH) && mode === 'page') fit('page');
      else update();
      lastW = w;
      lastH = hh;
    }, 120);
  }
  const ro = new ResizeObserver(scrollerResized);
  ro.observe(scroller);
  ro.observe(flowEl);

  // ---------- Armado inicial ----------
  (async () => {
    for (let i = 0; i < N; i += 25) {
      const part = await Promise.all(Array.from({ length: Math.min(25, N - i) }, (_, k) => doc.getPage(i + k + 1).then((p) => p.getViewport({ scale: 1 }))));
      vps.push(...part);
      if (destroyed) return;
    }
    for (let i = 0; i < N; i++) {
      const text = h('div', { class: 'vz-text textLayer' });
      const links = h('div', { class: 'vz-links' });
      const hl = h('div', { class: 'vz-hls' });
      const box = h('div', { class: 'vz-page', 'data-page': String(i + 1), role: 'img', 'aria-label': `Página ${i + 1} de ${N}` }, h('span', { class: 'vz-ph' }, `Página ${i + 1}`), hl, text, links);
      recs.push({ box, canvas: null, rendered: 0, wanted: false, busy: false, deco: false, text, links, hl, tl: null });
    }
    pagesEl.replaceChildren(...recs.map((r) => r.box));
    // Esperar a que el visor esté en pantalla para medir su ancho
    for (let k = 0; k < 60 && !(scroller.clientWidth > 0); k++) await nextFrame();
    if (destroyed) return;
    ready = true;
    lastW = scroller.clientWidth;
    lastH = scroller.clientHeight;
    s = clamp(fitScale('auto'), MIN_S, MAX_S);
    applySize();
    update();
    onPageChange();
    if (!compact && N > 1) toggleSide(true);
    // Un libro que se estaba leyendo se abre directo en modo libro, en la página donde quedó
    if (readPos()[bookId]?.b && N > 1) toggleBook(true);
    scroller.focus({ preventScroll: true });
  })();

  // ---------- Acciones de abajo ----------
  const act = (cls, ic, label, onClick) => h('button', { class: `btn btn-soft ${cls}`, type: 'button', onClick }, icon(ic), h('span', { class: 'lbl' }, label));
  const share = shareButton(file, file.name, { label: 'Enviar', cls: 'btn btn-soft vz-share' });
  const actions = [
    onOther && h('button', { class: 'btn btn-ghost vz-other vz-desk', type: 'button', onClick: onOther }, 'Abrir otro PDF'),
    act('vz-print', 'imprimir', 'Imprimir', () => printPdf(file)),
    share,
    act('vz-download', 'descargar', 'Descargar', () => download(file, file.name)),
    h('button', { class: 'btn btn-primary vz-continue', type: 'button', onClick: () => { onContinue?.(); document.dispatchEvent(new CustomEvent('pdffacil:continuar', { detail: { file } })); } }, icon('flecha'), h('span', { class: 'lbl' }, 'Hacer algo con este PDF')),
  ].filter(Boolean);

  function destroy() {
    destroyed = true;
    ro.disconnect();
    document.removeEventListener('keydown', onKey);
    clearTimeout(searchTimer);
    clearTimeout(wheelTimer);
    clearTimeout(chromeTimer);
    recs.forEach((r, i) => r.canvas && release(i));
    src.doc.destroy?.();
  }
  // Datos de apoyo para pruebas
  el._vz = { get scale() { return s; }, get cur() { return cur; }, get tops() { return tops; }, get mode() { return mode; }, get book() { return book; }, get two() { return two; }, get shown() { return shown; }, get flow() { return { on: flow, chunk: fChunk, col: fCol, cols: fCols, font: fontPx, busy: fBusy }; } };
  return { el, actions, destroy, escape };
}

/** Abre el visor encima de lo que se está haciendo (por ejemplo desde "¡Listo!"). Al cerrar, todo sigue como estaba. */
export async function openViewerOverlay(file, { onContinue } = {}) {
  const src = await openForView(file);
  if (!src) return null;
  let v;
  const close = () => {
    window.removeEventListener('keydown', onEsc, true);
    v.destroy();
    back.remove();
  };
  // Esc cierra primero lo del visor (búsqueda, panel) y después el visor; no debe cerrar la ventana de "¡Listo!" de abajo.
  const onEsc = (e) => {
    if (e.key !== 'Escape' || e.target?.matches?.('input')) return;
    if ([...document.querySelectorAll('.modal-back')].some((m) => back.compareDocumentPosition(m) & Node.DOCUMENT_POSITION_FOLLOWING)) return;
    e.stopImmediatePropagation();
    if (!v.escape()) close();
  };
  v = mountViewer(src, file, { onContinue: () => { close(); onContinue?.(); } });
  const back = h(
    'div',
    { class: 'tool vz-tool vz-open vz-overlay', style: { '--tool': COLOR } },
    h('header', { class: 'topbar' }, h('button', { class: 'btn btn-back vz-close', type: 'button', onClick: close }, icon('atras'), h('span', {}, 'Cerrar')), h('div', { class: 'topbar-title' }, h('span', { class: 'tool-badge' }, icon('visor')), h('h1', {}, file.name))),
    h('main', { class: 'tool-main' }, v.el),
    h('footer', { class: 'actionbar' }, h('div', { class: 'actionbar-inner' }, v.actions)),
  );
  document.body.append(back);
  window.addEventListener('keydown', onEsc, true);
  return { close };
}

export default {
  id: 'ver',
  title: 'Ver PDF',
  desc: 'Leer un PDF, buscar palabras e imprimir',
  icon: 'visor',
  color: COLOR,
  accepts: 'pdf',

  render(shell, ctx) {
    let viewer = null;
    shell.root.classList.add('vz-tool');

    async function open(files) {
      const f = files[0];
      const src = await openForView(f);
      if (!src) return;
      viewer?.destroy();
      viewer = mountViewer(src, f, { onOther: reset });
      shell.root.classList.add('vz-open');
      shell.main.replaceChildren(viewer.el);
      shell.setActions(viewer.actions);
      document.title = `${f.name} · Ver PDF`;
    }
    function reset() {
      viewer?.destroy();
      viewer = null;
      shell.root.classList.remove('vz-open');
      shell.setActions();
      shell.main.replaceChildren(zone);
    }

    const zone = dropZone({
      accept: 'application/pdf,.pdf',
      multiple: false,
      title: 'Elige el PDF que quieres ver',
      hint: 'Se abre aquí mismo, en tu equipo. No se sube a ningún lado.',
      filter: isPdf,
      onFiles: open,
    });
    shell.main.append(zone);
    shell.setStep(1);
    const first = ctx.initialFiles?.find(isPdf);
    if (first) open([first]);
  },
};
