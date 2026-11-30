// Arranque: portada (probar / instalar), menú y navegación entre herramientas.
import { h, icon, toast } from './util.js';
import { toolShell, modal, bindDrop, hooks } from './ui.js';
import * as recientes from './recientes.js';
import { isImageFile } from './pdf.js';
import { isOfficeFile } from './office.js';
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
import encabezado from './tools/encabezado.js';
import igualar from './tools/igualar.js';
import bn from './tools/bn.js';
import indice from './tools/indice.js';
import texto from './tools/texto.js';
import voz from './tools/voz.js';
import certificado from './tools/certificado.js';
import verificar from './tools/verificar.js';
import pdfa from './tools/pdfa.js';
import ver from './tools/ver.js';
import office from './tools/office.js';
import lote from './tools/lote.js';
import qr from './tools/qr.js';
import leerqr from './tools/leerqr.js';
import etiquetas from './tools/etiquetas.js';

// Todas las herramientas en una sola clasificación por lo que la persona quiere hacer (como iLovePDF o Smallpdf).
// Arriba del menú hay botones para filtrar por tema; al abrir se ven solo las más usadas.
const CATEGORIES = [
  { id: 'ver', chip: 'Ver', title: 'Ver y leer', tools: [ver, voz, comparar] },
  { id: 'organizar', chip: 'Organizar', title: 'Organizar', tools: [juntar, ordenar, sacar, partir, nup, igualar, indice] },
  { id: 'firmar', chip: 'Firmar', title: 'Firmar y escribir', tools: [firmar, escribir, numerar, marca, encabezado, formulario, certificado, verificar] },
  { id: 'convertir', chip: 'Convertir', title: 'Convertir', tools: [fotos, office, pdfafoto, ocr, texto, sacarfotos, escanear, pdfa] },
  { id: 'mejorar', chip: 'Mejorar', title: 'Mejorar', tools: [achicar, recortar, limpiar, bn, reparar, lote] },
  { id: 'seguridad', chip: 'Seguridad', title: 'Seguridad', tools: [clave, tapar, datos] },
  { id: 'qr', chip: 'QR', title: 'Códigos QR', tools: [qr, leerqr, etiquetas] },
];
// Las que se ven al abrir (filtro "Más usadas").
const POPULAR = new Set([ver, juntar, ordenar, sacar, firmar, escribir, numerar, marca, fotos, office, pdfafoto, ocr, achicar, recortar, clave].map((t) => t.id));
const TOOLS = CATEGORIES.flatMap((c) => c.tools);
const app = document.getElementById('app');

// Palabras que usa la gente para pedir cada cosa (sin tildes ni mayúsculas; se comparan normalizadas).
const KEYWORDS = {
  ver: 'ver abrir leer mirar hojear visor visualizar buscar palabra imprimir previsualizar vista previa lector mostrar mirar un pdf buscar en el pdf zoom agrandar',
  juntar: 'unir pegar juntar combinar fusionar mezclar agrupar varios en uno anexar agregar',
  ordenar: 'ordenar mover cambiar orden reordenar girar rotar dar vuelta voltear paginas acomodar insertar agregar pagina hoja en blanco reemplazar cambiar una pagina poner pagina meter pagina sustituir',
  sacar: 'sacar una hoja borrar pagina eliminar quitar extraer separar hoja paginas cortar',
  fotos: 'foto fotos imagen imagenes jpg jpeg png a pdf convertir fotografia galeria',
  pdfafoto: 'pdf a foto imagen jpg png guardar como imagen convertir exportar',
  achicar: 'achicar mas chico pesa mucho pesado comprimir reducir peso tamano liviano grande correo enviar',
  firmar: 'firma firmar firmo garabato rubrica autografo sello',
  escribir: 'escribir texto agregar escribir encima rellenar llenar completar anotar cuadro mis datos nombre rut direccion telefono correo deshacer logo imagen foto qr codigo qr enlace insertar imagen timbre',
  numerar: 'numerar numeros numero de pagina paginar enumerar foliar',
  marca: 'marca de agua sello borrador confidencial logo texto de fondo',
  ocr: 'texto copiar word buscar buscable reconocer leer letras ocr seleccionar escaneado',
  recortar: 'recortar bordes margenes cortar quitar bordes ajustar',
  clave: 'clave contrasena password proteger candado bloquear cifrar encriptar quitar clave abrir',
  formulario: 'formulario rellenar llenar campos completar casillas mis datos rut nombre direccion autocompletar',
  tapar: 'tapar ocultar censurar borrar datos tachar negro rut privado',
  escanear: 'escanear escaner camara foto de una hoja documento sacar foto escaneo cedula carnet',
  nup: 'varias paginas en una hoja imprimir ahorrar papel folleto miniaturas 2 por hoja',
  comparar: 'comparar diferencias cambios versiones revisar dos pdf',
  limpiar: 'limpiar escaneo hojas en blanco enderezar torcidas paginas vacias',
  sacarfotos: 'sacar fotos imagenes extraer del pdf guardar las fotos',
  partir: 'dividir separar partir correo cortar en partes pesa mucho gmail limite cada paginas de a dos cada n paginas capitulos indice marcadores secciones',
  datos: 'datos ocultos autor metadatos privacidad propiedades quitar informacion fechas',
  encabezado: 'encabezado pie de pagina texto arriba abajo titulo nombre fecha numero pagina cabecera pie membrete poner texto en cada hoja',
  igualar: 'igualar tamano hojas a4 carta oficio mismo tamano distinto tamano escaneos mezclados hojas chicas grandes uniformar',
  bn: 'blanco y negro grises gris escala de grises imprimir tinta color ahorrar tinta sin color monocromo b n',
  pdfa: 'pdf/a pdfa pdf a archivar archivo larga duracion estado plataforma tramite oficial conservar norma iso',
  reparar: 'reparar arreglar roto danado no abre corrupto no se puede abrir',
  indice: 'indice marcadores marcador contenido tabla de contenido capitulos secciones saltar navegar panel lateral titulos bookmarks',
  texto: 'texto copiar word docx txt convertir a word sacar el texto pasar a word editar contenido copiar y pegar',
  certificado: 'certificado firma digital firma electronica avanzada p12 pfx token rut sello digital firmar con certificado firma avanzada validez legal notaria tramite',
  verificar: 'verificar validar revisar firma digital firmado certificado autenticidad es valido firma electronica avanzada fea comprobar firmas quien firmo',
  office: 'word excel docx xlsx documento planilla hoja de calculo convertir word pasar a pdf office libreoffice ods pasar word a pdf guardar como pdf',
  qr: 'qr codigo qr crear qr generar qr cartel afiche letrero ubicacion mapa direccion evento calendario logo color tarjeta de presentacion tarjeta de visita contacto vcard wifi clave wifi red whatsapp enlace link compartir informacion escanear codigo',
  leerqr: 'leer qr escanear qr lector qr que dice este qr abrir codigo qr seguro decodificar lector de codigos',
  etiquetas: 'etiquetas etiqueta adhesiva stickers inventario equipos lista excel muchos qr distintos codigos rotular credenciales invitaciones activo fijo',
  lote: 'varios muchos todos a la vez lote masivo en grupo carpeta achicar varios numerar varios marca de agua varios contrasena varios',
  voz: 'voz leer en voz alta audio escuchar lector narrar hablar parlante oir dictar lectura',
};
const STOP = new Set('de quiero quieres necesito necesitas como puedo puedes hacer para por con sin una uno unos unas los las del que mi mis mi tu su este esta ese esa pdf archivo archivos documento documentos dos tres varios algo cosa favor'.split(' '));
const norm = (t) => t.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9ñ ]+/g, ' ').trim();
const stem = (w) => w.replace(/(ando|iendo|ar|er|ir|as|es|os|a|e|o|s)$/, '');

// ---------- Atajos (recetas): encadenan herramientas, el resultado de una pasa solo a la siguiente ----------
const RECIPES = [
  { id: 'correo', title: 'Preparar para enviar por correo', desc: 'Juntar, achicar y quitar datos ocultos', steps: ['juntar', 'achicar', 'datos'], icon: 'achicar', color: '#0e8f6f' },
  { id: 'escanear-firmar', title: 'Escanear y firmar', desc: 'Foto de la hoja y luego tu firma', steps: ['escanear', 'firmar'], icon: 'firma', color: '#4f46e5' },
  { id: 'escaneo-limpio', title: 'Escaneo limpio y liviano', desc: 'Quitar hojas en blanco y achicar', steps: ['limpiar', 'achicar'], icon: 'limpiar', color: '#c2410c' },
];
let recipe = null; // { def, idx }
const toolById = (id) => TOOLS.find((t) => t.id === id);

function syncRecipeHook() {
  if (!recipe) {
    hooks.recipe = null;
    return;
  }
  const { def, idx } = recipe;
  const n = def.steps.length;
  const nextId = def.steps[idx + 1];
  hooks.recipe = {
    title: def.title,
    step: idx + 1,
    total: n,
    last: idx >= n - 1,
    nextTitle: nextId ? toolById(nextId).title : '',
    next(file) {
      recipe.idx++;
      recipe.file = file; // el archivo que entra al paso siguiente (sirve para "Saltar este paso")
      syncRecipeHook();
      document.dispatchEvent(new CustomEvent('pdffacil:continuar', { detail: { file, tool: nextId } }));
    },
    cancel: cancelRecipe,
    done: cancelRecipe,
  };
}
function cancelRecipe() {
  recipe = null;
  document.querySelector('.recipe-bar')?.replaceChildren();
  document.querySelector('.recipe-bar')?.setAttribute('hidden', '');
  syncRecipeHook();
}
function startRecipe(def) {
  recipe = { def, idx: 0 };
  syncRecipeHook();
  location.hash = `#/${def.steps[0]}`;
}

// ---------- Buscador ----------
const toolWords = (t) => ({
  title: norm(t.title).split(' '),
  keys: norm(KEYWORDS[t.id] || '').split(' ').filter(Boolean),
  desc: norm(t.desc).split(' '),
});
const wordHit = (w, q) => w.length >= 2 && (w.startsWith(q) || (w.length >= 4 && q.startsWith(w)) || (stem(w).length >= 3 && stem(w) === stem(q)));
function searchTools(query) {
  const qs = norm(query).split(' ').filter((q) => q.length >= 2 && !STOP.has(q));
  if (!qs.length) return [];
  return TOOLS.map((t) => {
    const { title, keys, desc } = toolWords(t);
    let score = 0;
    for (const q of qs) {
      if (title.some((w) => wordHit(w, q))) score += 3;
      if (keys.some((w) => wordHit(w, q))) score += 2;
      if (desc.some((w) => wordHit(w, q))) score += 1;
    }
    return { t, score };
  })
    .filter((r) => r.score > 0)
    .sort((a, b) => b.score - a.score)
    .map((r) => r.t);
}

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
    pendingIsResult = false;
    if (openInViewer()) return;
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
      if (openInViewer()) return;
      if (location.hash !== '#/menu') location.hash = '#/menu';
      else render();
    } catch (e) {
      console.warn('No se pudieron recuperar los archivos compartidos', e);
    }
  })();
}

// "Seguir con este PDF en otra herramienta" (desde la pantalla de ¡Listo!)
let pendingIsResult = false;

/** Un solo PDF abierto desde el sistema o compartido: se ve directo en el visor (que ofrece "Hacer algo con este PDF"). */
function openInViewer() {
  if (pendingFiles?.length !== 1 || !acceptsFile(ver, pendingFiles[0])) return false;
  if (location.hash === '#/ver') render();
  else location.hash = '#/ver';
  return true;
}
document.addEventListener('pdffacil:continuar', (e) => {
  pendingFiles = [e.detail.file];
  pendingIsResult = true;
  const target = e.detail.tool ? `#/${e.detail.tool}` : '#/menu'; // una herramienta puede derivar a otra
  if (location.hash === target) render();
  else location.hash = target;
});

hooks.onPdf = (f) => recientes.add(f);

const acceptsFile = (tool, f) => (tool.accepts === 'image' ? isImageFile(f) : tool.accepts === 'office' ? isOfficeFile(f) : /\.pdf$/i.test(f.name) || f.type === 'application/pdf');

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

// ---------- Recientes ----------
function fmtDate(ms) {
  const d = new Date(ms);
  const hoy = new Date();
  const ayer = new Date(Date.now() - 864e5);
  if (d.toDateString() === hoy.toDateString()) return `hoy ${d.toLocaleTimeString('es-CL', { hour: '2-digit', minute: '2-digit' })}`;
  if (d.toDateString() === ayer.toDateString()) return 'ayer';
  return d.toLocaleDateString('es-CL', { day: 'numeric', month: 'short' });
}

function recentsSection() {
  const sec = h('section', { class: 'tool-group recents', hidden: true });
  if (!recientes.enabled()) return sec;
  const draw = async () => {
    const items = await recientes.list();
    sec.hidden = !items.length;
    const urls = [];
    sec.replaceChildren(
      h('div', { class: 'recents-head' }, h('h2', { class: 'group-title' }, 'Recientes'), h('button', { class: 'btn btn-ghost btn-sm', onClick: async () => { await recientes.clear(); draw(); } }, 'Borrar todos')),
      h(
        'div',
        { class: 'recents-row' },
        items.map((it) => {
          const url = it.thumb ? URL.createObjectURL(it.thumb) : null;
          if (url) urls.push(url);
          return h(
            'div',
            { class: 'recent-card' },
            h(
              'button',
              {
                class: 'recent-open',
                title: `Abrir ${it.name}`,
                onClick: () => {
                  pendingFiles = [new File([it.blob], it.name, { type: 'application/pdf' })];
                  pendingIsResult = false;
                  openInViewer();
                },
              },
              h('span', { class: 'recent-thumb' }, url ? h('img', { src: url, alt: '' }) : icon('pdfafoto')),
              h('span', { class: 'recent-name' }, it.name),
              h('small', {}, `${fmtDate(it.date)} · ${(it.size / 1048576 >= 1 ? (it.size / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(it.size / 1024)) + ' KB')}`),
            ),
            h('button', { class: 'icon-btn recent-del', title: 'Quitar de recientes', 'aria-label': `Quitar ${it.name} de recientes`, onClick: async () => { await recientes.remove(it.id); draw(); } }, icon('cerrar')),
          );
        }),
      ),
    );
    sec._urls?.forEach((u) => URL.revokeObjectURL(u));
    sec._urls = urls;
  };
  draw();
  return sec;
}

function recientesToggle(recentsEl) {
  const cb = h('input', { type: 'checkbox', checked: !recientes.enabled() });
  cb.addEventListener('change', async () => {
    await recientes.setEnabled(!cb.checked);
    if (cb.checked) { recentsEl.hidden = true; recentsEl.replaceChildren(); toast('Listo: no se guardará nada y se borraron los recientes.', 'ok'); }
    else { toast('Se guardarán tus últimos PDF solo en este equipo.', 'ok'); }
  });
  return h('label', { class: 'check-row recents-toggle small muted' }, cb, h('span', {}, 'No guardar archivos recientes (privacidad)'));
}

const MAX_FAVS = 6;
function loadFavs() {
  try {
    const a = JSON.parse(localStorage.getItem('pdffacil.favs') || '[]');
    return new Set(a.filter((id) => typeof id === 'string' && toolById(id)).slice(0, MAX_FAVS));
  } catch { return new Set(); }
}

function menu() {
  const favs = loadFavs();
  const saveFavs = () => { try { localStorage.setItem('pdffacil.favs', JSON.stringify([...favs])); } catch {} };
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
    const fav = favs.has(t.id);
    return h(
      'div',
      { class: 'tool-wrap' },
      h(
        'a',
        { class: `tool-card${off ? ' off' : ''}`, href: `#/${t.id}`, style: { '--tool': t.color }, title: off ? 'Esta herramienta no usa ese tipo de archivo' : null },
        h('span', { class: 'tool-card-icon' }, icon(t.icon)),
        h('span', { class: 'tool-card-text' }, h('strong', {}, t.title), h('small', {}, t.desc)),
      ),
      h(
        'button',
        {
          class: 'fav-btn',
          type: 'button',
          'data-fav': t.id,
          'aria-pressed': String(fav),
          'aria-label': `Favorita: ${t.title}`,
          title: fav ? 'Quitar de mis favoritas' : 'Marcar como favorita',
          onClick: (e) => { e.preventDefault(); e.stopPropagation(); toggleFav(t.id); },
        },
        icon('estrella'),
      ),
    );
  };
  const favSec = h('section', { class: 'fav-group', hidden: true });
  const drawFavs = () => {
    const list = [...favs].map(toolById).filter(Boolean);
    favSec.hidden = !list.length;
    favSec.replaceChildren(...(list.length ? [h('h2', { class: 'group-title' }, 'Mis favoritas'), h('div', { class: 'tool-grid' }, list.map(card))] : []));
  };
  const toggleFav = (id) => {
    if (favs.has(id)) favs.delete(id);
    else if (favs.size >= MAX_FAVS) { toast(`Puedes tener hasta ${MAX_FAVS} favoritas. Quita una para agregar otra.`, 'warn'); return; }
    else favs.add(id);
    saveFavs();
    drawFavs();
    root.querySelectorAll('.fav-btn').forEach((b) => {
      const on = favs.has(b.dataset.fav);
      b.setAttribute('aria-pressed', String(on));
      b.title = on ? 'Quitar de mis favoritas' : 'Marcar como favorita';
    });
  };
  // Filtro por tema. Se recuerda solo mientras la app está abierta: al volver a abrirla parte en "Más usadas".
  const FILTERS = [{ id: 'usadas', chip: 'Más usadas' }, { id: 'todas', chip: 'Todas' }, ...CATEGORIES];
  let filter = sessionStorage.getItem('pdffacil.filtro');
  if (!FILTERS.some((f) => f.id === filter)) filter = 'usadas';
  const chips = h(
    'div',
    { class: 'cat-chips', role: 'toolbar', 'aria-label': 'Ver herramientas por tema' },
    FILTERS.map((f) => h('button', { class: 'cat-chip', type: 'button', 'data-f': f.id, onClick: () => setFilter(f.id, true) }, f.chip)),
  );
  const toolsArea = h('div', { class: 'tools-area' });
  const section = (c, tools) => h('section', { class: 'tool-group' }, h('h2', { class: 'group-title' }, c.title), h('div', { class: 'tool-grid' }, tools.map(card)));
  const drawTools = () => {
    let parts;
    if (filter === 'usadas') {
      parts = CATEGORIES.map((c) => [c, c.tools.filter((t) => POPULAR.has(t.id))]).filter(([, l]) => l.length).map(([c, l]) => section(c, l));
      parts.push(h('button', { class: 'all-tools-btn', type: 'button', onClick: () => setFilter('todas', true) }, h('span', {}, 'Ver todas las herramientas'), h('small', {}, `${TOOLS.length} en total`), icon('flecha', 'extras-arrow')));
    } else if (filter === 'todas') parts = CATEGORIES.map((c) => section(c, c.tools));
    else parts = [section(CATEGORIES.find((c) => c.id === filter), CATEGORIES.find((c) => c.id === filter).tools)];
    toolsArea.replaceChildren(...parts);
    shortcuts.hidden = !(filter === 'usadas' || filter === 'todas');
  };
  const setFilter = (id, user) => {
    filter = id;
    try { sessionStorage.setItem('pdffacil.filtro', id); } catch {}
    chips.querySelectorAll('.cat-chip').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.f === id)));
    drawTools();
    if (user) {
      const on = chips.querySelector(`[data-f="${id}"]`);
      on.scrollIntoView({ block: 'nearest', inline: 'center', behavior: 'smooth' });
      // Si los botones quedaron pegados arriba, volver al comienzo de la lista.
      if (chips.getBoundingClientRect().top <= 1) toolsArea.scrollIntoView({ block: 'start' });
    }
  };
  // Atajos
  const shortcuts = h(
    'section',
    { class: 'recipe-group' },
    h('h2', { class: 'group-title' }, icon('atajo', 'inline'), ' Atajos'),
    h(
      'div',
      { class: 'tool-grid' },
      RECIPES.map((r) =>
        h(
          'button',
          { class: 'tool-card recipe-card', style: { '--tool': r.color }, onClick: () => startRecipe(r) },
          h('span', { class: 'tool-card-icon' }, icon(r.icon)),
          h('span', { class: 'tool-card-text' }, h('strong', {}, r.title), h('small', {}, r.desc), h('small', { class: 'recipe-steps' }, r.steps.map((id) => toolById(id).title).join(' → '))),
        ),
      ),
    ),
  );
  const recents = recentsSection();
  // Orden: recientes, favoritas, filtro por tema, herramientas y atajos.
  drawFavs();
  setFilter(filter, false);
  const body = h('div', { class: 'menu-body' }, recents, favSec, chips, toolsArea, shortcuts);
  // Buscador
  const results = h('div', { class: 'search-results', hidden: true, 'aria-live': 'polite' });
  const input = h('input', { class: 'input search-input', type: 'search', placeholder: 'Ej: unir, firmar, achicar…', autocomplete: 'off', autocapitalize: 'none', spellcheck: 'false', enterkeyhint: 'go', 'aria-label': '¿Qué quieres hacer?' });
  let found = [];
  const doSearch = () => {
    const q = input.value.trim();
    body.hidden = !!q;
    results.hidden = !q;
    if (!q) return;
    found = searchTools(q);
    results.replaceChildren(
      ...(found.length
        ? [h('p', { class: 'muted small search-hint' }, found.length === 1 ? 'Encontré esto (Enter lo abre):' : 'Encontré esto (Enter abre el primero):'), h('div', { class: 'tool-grid' }, found.map((t, i) => { const c = card(t); if (i === 0) c.querySelector('.tool-card').classList.add('best'); return c; }))]
        : [h('div', { class: 'search-empty' }, h('p', {}, h('strong', {}, 'No encontré nada con eso.')), h('p', { class: 'muted' }, 'Prueba con otra palabra, por ejemplo: "unir", "firmar", "achicar", "foto" o "clave". También puedes mirar todas las herramientas.'), h('button', { class: 'btn btn-soft', onClick: () => { input.value = ''; setFilter('todas', false); doSearch(); } }, 'Ver todas las herramientas'))]),
    );
  };
  input.addEventListener('input', doSearch);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && found[0] && input.value.trim()) { e.preventDefault(); location.hash = `#/${found[0].id}`; }
    else if (e.key === 'Escape') { input.value = ''; doSearch(); }
  });
  const search = h('div', { class: 'search-box' }, icon('buscar'), input);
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
    search,
    banner,
    results,
    body,
    recientesToggle(recents),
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
  if (recipe && recipe.def.steps[recipe.idx] === tool.id) {
    const { def, idx } = recipe;
    shell.root.insertBefore(
      h(
        'div',
        { class: 'recipe-bar' },
        icon('atajo'),
        h('span', {}, h('strong', {}, def.title), ` — Paso ${idx + 1} de ${def.steps.length}: ${tool.title}`, idx < def.steps.length - 1 ? ` (después: ${toolById(def.steps[idx + 1]).title})` : ' (último paso)'),
        recipe.file && idx < def.steps.length - 1 && h('button', { class: 'btn btn-ghost btn-sm', title: 'Seguir al paso siguiente con el mismo archivo', onClick: () => hooks.recipe.next(recipe.file) }, 'Saltar este paso'),
        h('button', { class: 'btn btn-ghost btn-sm', onClick: () => { cancelRecipe(); render(); } }, 'Cancelar atajo'),
      ),
      shell.main,
    );
  } else if (recipe) cancelRecipe();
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
  if (!tool && recipe) cancelRecipe(); // volver al menú abandona el atajo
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
