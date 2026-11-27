// Arranque: portada (probar / instalar), menú y navegación entre herramientas.
import { h, icon, toast } from './util.js';
import { toolShell, modal, bindDrop } from './ui.js';
import { isImageFile } from './pdf.js';
import juntar from './tools/juntar.js';
import ordenar from './tools/ordenar.js';
import sacar from './tools/sacar.js';
import fotos from './tools/fotos.js';
import pdfafoto from './tools/pdfafoto.js';
import achicar from './tools/achicar.js';
import firmar from './tools/firmar.js';
import escribir from './tools/escribir.js';
import numerar from './tools/numerar.js';
import marca from './tools/marca.js';
import ocr from './tools/ocr.js';
import recortar from './tools/recortar.js';
import clave from './tools/clave.js';
import formulario from './tools/formulario.js';
import tapar from './tools/tapar.js';
import escanear from './tools/escanear.js';
import nup from './tools/nup.js';
import comparar from './tools/comparar.js';
import limpiar from './tools/limpiar.js';
import sacarfotos from './tools/sacarfotos.js';
import partir from './tools/partir.js';
import datos from './tools/datos.js';
import reparar from './tools/reparar.js';

// El menú se muestra en grupos para que no sea una lista larga.
const GROUPS = [
  { title: 'Armar', tools: [juntar, ordenar, sacar] },
  { title: 'Firmar y escribir', tools: [firmar, escribir, numerar, marca] },
  { title: 'Convertir', tools: [fotos, pdfafoto, ocr] },
  { title: 'Ajustar', tools: [achicar, recortar, clave] },
];
// Herramientas menos usadas: en una sección plegable al final, para no recargar el menú.
const EXTRAS = [escanear, formulario, tapar, nup, comparar, limpiar, sacarfotos, partir, datos, reparar];
const TOOLS = [...GROUPS.flatMap((g) => g.tools), ...EXTRAS];
const app = document.getElementById('app');
let appVersion = ''; // la informa el service worker; se muestra al pie del menú

// ---------- Instalación ----------
let installPrompt = null;
const isStandalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;

window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  installPrompt = e;
  document.body.classList.add('can-install');
});
window.addEventListener('appinstalled', () => {
  installPrompt = null;
  document.body.classList.remove('can-install');
  toast('¡Listo! PDF Fácil quedó instalado. Lo encuentras en tus aplicaciones.', 'ok');
});

function installHelp() {
  const ua = navigator.userAgent;
  const ios = /iPhone|iPad|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const android = /Android/.test(ua);
  const firefox = /Firefox\//.test(ua);
  const safariMac = /Safari\//.test(ua) && !/Chrome|Chromium|Edg\//.test(ua) && !ios;
  let steps;
  if (ios) steps = ['Toca el botón Compartir (el cuadrado con una flecha hacia arriba).', 'Elige "Agregar a inicio".', 'Toca "Agregar". Aparecerá el ícono en tu pantalla.'];
  else if (android) steps = ['Toca el menú ⋮ (arriba a la derecha).', 'Elige "Instalar aplicación" o "Agregar a pantalla de inicio".'];
  else if (firefox) steps = ['Firefox no permite instalar aplicaciones web.', 'Abre esta misma página en Chrome o Edge para instalarla.', 'O usa "Probar ahora": funciona igual, solo que dentro del navegador.'];
  else if (safariMac) steps = ['En el menú de arriba, elige Archivo.', 'Haz clic en "Agregar al Dock".'];
  else steps = ['Busca el ícono de instalar en la barra de direcciones (una pantallita con una flecha), a la derecha.', 'Si no está: abre el menú ⋮ → "Transmitir, guardar y compartir" → "Instalar página como aplicación".', 'Si ya la instalaste, búscala como "PDF Fácil" en tus aplicaciones.'];
  const m = modal(
    h(
      'div',
      { class: 'result' },
      h('div', { class: 'result-icon brand' }, icon('instalar')),
      h('h2', {}, 'Cómo instalar'),
      h('ol', { class: 'install-steps' }, steps.map((s) => h('li', {}, s))),
      h('button', { class: 'btn btn-primary btn-lg', onClick: () => m.close() }, 'Entendido'),
    ),
  );
}

async function install() {
  if (!installPrompt) return installHelp();
  installPrompt.prompt();
  const { outcome } = await installPrompt.userChoice;
  installPrompt = null;
  document.body.classList.remove('can-install');
  if (outcome !== 'accepted') toast('No pasa nada: puedes seguir usándolo aquí mismo.');
}

// ---------- Archivos abiertos desde el sistema ("Abrir con PDF Fácil") o soltados en el menú ----------
let pendingFiles = null;
if ('launchQueue' in window) {
  window.launchQueue.setConsumer(async (params) => {
    if (!params.files?.length) return;
    pendingFiles = await Promise.all(params.files.map((fh) => fh.getFile()));
    location.hash = '#/menu';
    route();
  });
}

// ---- Compartir hacia PDF Fácil (Web Share Target) ----
// Desde el celular: Compartir → "PDF Fácil". El service worker (sw.js) guarda los archivos recibidos
// y vuelve a abrir la app con ?compartido=1; aquí se recuperan, se borran del almacenamiento y se usan como pendingFiles.
if (new URLSearchParams(location.search).get('compartido') === '1') {
  history.replaceState(null, '', `${location.pathname}${location.hash || '#/menu'}`); // saca la marca de la dirección
  (async () => {
    try {
      const cache = await caches.open('compartido-pdffacil');
      const reqs = (await cache.keys()).sort((a, b) => a.url.localeCompare(b.url, undefined, { numeric: true }));
      const files = [];
      for (const r of reqs) {
        const res = await cache.match(r);
        const name = decodeURIComponent(res.headers.get('x-nombre') || 'archivo.pdf');
        files.push(new File([await res.blob()], name, { type: res.headers.get('content-type') || '' }));
        await cache.delete(r);
      }
      if (!files.length) return;
      pendingFiles = files;
      pendingIsResult = false;
      if (location.hash !== '#/menu') location.hash = '#/menu';
      else render();
    } catch (e) {
      console.warn('No se pudieron recuperar los archivos compartidos', e);
    }
  })();
}

// "Seguir con este PDF en otra herramienta" (desde la pantalla de ¡Listo!)
let pendingIsResult = false;
document.addEventListener('pdffacil:continuar', (e) => {
  pendingFiles = [e.detail.file];
  pendingIsResult = true;
  const target = e.detail.tool ? `#/${e.detail.tool}` : '#/menu'; // una herramienta puede derivar a otra
  if (location.hash === target) render();
  else location.hash = target;
});

const acceptsFile = (tool, f) => (tool.accepts === 'image' ? isImageFile(f) : /\.pdf$/i.test(f.name) || f.type === 'application/pdf');

function takeFiles(tool) {
  if (!pendingFiles) return undefined;
  const files = pendingFiles.filter((f) => acceptsFile(tool, f));
  pendingFiles = null;
  pendingIsResult = false;
  return files;
}

// ---------- Pantallas ----------
function landing() {
  document.title = 'PDF Fácil';
  const perks = [
    ['candado', 'Privado', 'Tus archivos no se suben a ningún lado. Todo pasa en tu equipo.'],
    ['wifi', 'Sin internet', 'Una vez instalado, funciona aunque no tengas conexión.'],
    ['regalo', 'Gratis y sin publicidad', 'Sin cuentas, sin límites, sin letra chica.'],
  ];
  return h(
    'div',
    { class: 'landing' },
    h(
      'div',
      { class: 'landing-hero' },
      h('img', { class: 'landing-logo', src: 'icons/icon.svg', alt: '', width: 112, height: 112 }),
      h('h1', {}, 'PDF Fácil'),
      h('p', { class: 'landing-sub' }, 'Junta, firma, ordena y arregla tus PDF', h('br'), 'sin complicarte.'),
      h(
        'div',
        { class: 'landing-actions' },
        h('a', { class: 'big-choice try', href: '#/menu' }, icon('probar'), h('span', {}, h('strong', {}, 'Probar ahora'), h('small', {}, 'Úsalo aquí, en el navegador'))),
        h('button', { class: 'big-choice install', onClick: install }, icon('instalar'), h('span', {}, h('strong', {}, 'Instalar'), h('small', {}, 'Queda como una aplicación en tu equipo'))),
      ),
    ),
    h('ul', { class: 'perks' }, perks.map(([ic, t, d]) => h('li', {}, icon(ic), h('div', {}, h('strong', {}, t), h('p', {}, d))))),
    h('div', { class: 'landing-preview' }, h('p', { class: 'muted' }, 'Lo que puedes hacer:'), h('div', { class: 'mini-tools' }, TOOLS.map((t) => h('span', { class: 'mini-tool', style: { '--tool': t.color } }, icon(t.icon), t.title)))),
  );
}

function menu() {
  document.title = 'PDF Fácil';
  const names = pendingFiles?.length ? (pendingFiles.length === 1 ? pendingFiles[0].name : `${pendingFiles.length} archivos`) : '';
  const banner = pendingFiles?.length
    ? h(
        'div',
        { class: 'pending' },
        icon(pendingIsResult ? 'flecha' : 'descargar'),
        h('p', {}, pendingIsResult ? 'Sigues con ' : 'Abriste ', h('strong', {}, names), pendingIsResult ? '. ¿Qué hacemos ahora?' : `. ¿Qué quieres hacer con ${pendingFiles.length === 1 ? 'él' : 'ellos'}?`),
        h('button', { class: 'btn btn-ghost btn-sm', onClick: () => { pendingFiles = null; pendingIsResult = false; render(); } }, 'Soltar'),
      )
    : null;
  const card = (t) => {
    const off = pendingFiles?.length && !pendingFiles.some((f) => acceptsFile(t, f));
    return h(
      'a',
      { class: `tool-card${off ? ' off' : ''}`, href: `#/${t.id}`, style: { '--tool': t.color }, title: off ? 'Esta herramienta no usa ese tipo de archivo' : null },
      h('span', { class: 'tool-card-icon' }, icon(t.icon)),
      h('span', { class: 'tool-card-text' }, h('strong', {}, t.title), h('small', {}, t.desc)),
    );
  };
  const extras = h(
    'details',
    { class: 'tool-group extras', open: localStorage.getItem('pdffacil.extras') === '1' },
    h('summary', { class: 'extras-summary' }, h('span', {}, 'Más herramientas'), h('small', {}, `${EXTRAS.length} más`), icon('flecha', 'extras-arrow')),
    h('div', { class: 'tool-grid' }, EXTRAS.map(card)),
  );
  extras.addEventListener('toggle', () => localStorage.setItem('pdffacil.extras', extras.open ? '1' : '0'));
  const grid = [
    ...GROUPS.map((g) => h('section', { class: 'tool-group' }, h('h2', { class: 'group-title' }, g.title), h('div', { class: 'tool-grid' }, g.tools.map(card)))),
    extras,
  ];
  const root = h(
    'div',
    { class: 'menu' },
    h(
      'header',
      { class: 'menu-head' },
      h('a', { class: 'brand', href: isStandalone() ? '#/menu' : '#/' }, h('img', { src: 'icons/icon.svg', alt: '', width: 36, height: 36 }), 'PDF Fácil'),
      !isStandalone() && h('button', { class: 'btn btn-soft install-btn', onClick: install }, icon('instalar'), 'Instalar'),
    ),
    h('h1', { class: 'menu-title' }, '¿Qué quieres hacer?'),
    banner,
    grid,
    h('p', { class: 'menu-foot muted small' }, icon('candado', 'inline'), ' Tus archivos nunca salen de tu equipo.'),
    h('p', { class: 'app-version muted small' }, appVersion ? `versión ${appVersion}` : ''),
  );
  // Si sueltan archivos en el menú, se guardan y se pide elegir herramienta.
  bindDrop(root, (fl) => {
    pendingFiles = [...fl];
    render();
  });
  return root;
}

function toolScreen(tool) {
  document.title = `${tool.title} · PDF Fácil`;
  const shell = toolShell(tool, { onBack: goMenu });
  tool.render(shell, { initialFiles: takeFiles(tool), goMenu });
  return shell.root;
}

function goMenu() {
  location.hash = '#/menu';
}

function render() {
  const path = location.hash.replace(/^#\/?/, '');
  let view;
  const tool = TOOLS.find((t) => t.id === path);
  // Las ventanas (trabajando, ¡listo!) se agregan al body: toman el color de la herramienta.
  document.body.style.setProperty('--tool', tool ? tool.color : 'var(--brand)');
  if (tool) view = toolScreen(tool);
  else if (path === 'menu' || isStandalone()) view = menu();
  else view = landing();
  app.replaceChildren(view);
  window.scrollTo(0, 0);
}
const route = render;

window.addEventListener('hashchange', () => {
  render();
  applyUpdateIfIdle();
});
// Evita que el navegador abra un archivo soltado fuera de una zona válida.
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', (e) => e.preventDefault());

render();

// ---------- Funcionar sin internet ----------
// ---------- Actualizaciones ----------
// Al publicar una versión nueva: se busca al abrir, al volver a la ventana y cada 30 min.
// Cuando llega, se recarga sola si estás en la portada o el menú; si estás trabajando,
// espera a que vuelvas al menú para no perder lo que estás haciendo.
let updatePending = false;

function applyUpdateIfIdle() {
  const path = location.hash.replace(/^#\/?/, '');
  if (updatePending && !TOOLS.some((t) => t.id === path) && !document.querySelector('.modal-back')) location.reload();
}

if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  const hadController = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController) return; // primera instalación: no hay nada viejo que reemplazar
    updatePending = true;
    applyUpdateIfIdle();
    if (updatePending) toast('Hay una versión nueva de PDF Fácil. Se aplicará cuando vuelvas al menú.');
  });
  navigator.serviceWorker.addEventListener('message', (e) => {
    if (e.data?.version) {
      appVersion = e.data.version;
      const el = document.querySelector('.app-version');
      if (el) el.textContent = `versión ${appVersion}`;
    }
  });
  navigator.serviceWorker
    .register('sw.js', { updateViaCache: 'none' })
    .then((reg) => {
      const check = () => reg.update().catch(() => {});
      setInterval(check, 30 * 60 * 1000);
      document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && check());
      navigator.serviceWorker.ready.then((r) => r.active?.postMessage('version'));
    })
    .catch((e) => console.warn('SW no registrado', e));
}
