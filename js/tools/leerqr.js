// Leer QR: ver qué dice un código QR ANTES de abrirlo. Con la cámara, desde una foto o desde un PDF.
// Explica en simple de qué tipo es (enlace, contacto, WiFi, WhatsApp, teléfono, correo, ubicación, evento o texto)
// y ofrece la acción adecuada. Usa BarcodeDetector del navegador si puede; si no, jsQR (vendor/jsqr), cargada recién al usarla.
import { h, icon, toast, download, plural, baseName } from '../util.js';
import { modal, bindDrop, runJob, tip, showError } from '../ui.js';
import { openPdf, renderPage, isImageFile } from '../pdf.js';
import { hasCamera } from '../camara.js';

const KEY = 'pdffacil.leidos';
const MAX_SAVED = 10;
const touch = matchMedia('(pointer: coarse)').matches;

// ---------- Detector ----------
let nativo; // undefined = sin probar, null = no sirve, objeto = BarcodeDetector listo
async function nativeDetector() {
  if (nativo !== undefined) return nativo;
  nativo = null;
  try {
    if ('BarcodeDetector' in window) {
      const f = await BarcodeDetector.getSupportedFormats();
      if (f.includes('qr_code')) nativo = new BarcodeDetector({ formats: ['qr_code'] });
    }
  } catch { nativo = null; }
  return nativo;
}

let jsqrP = null;
function cargarJsQr() {
  if (window.jsQR) return Promise.resolve(window.jsQR);
  jsqrP ??= new Promise((ok, fail) => {
    const s = document.createElement('script');
    s.src = new URL('../../vendor/jsqr/jsQR.js', import.meta.url).href;
    s.onload = () => (window.jsQR ? ok(window.jsQR) : fail(new Error('jsQR')));
    s.onerror = () => { jsqrP = null; fail(new Error('jsQR')); };
    document.head.append(s);
  });
  return jsqrP;
}

/** Códigos QR de una imagen (canvas, video o bitmap). Devuelve textos únicos, en orden de aparición. */
async function detect(source) {
  const nat = await nativeDetector();
  if (nat) {
    try {
      const r = await nat.detect(source);
      const out = r.map((c) => c.rawValue).filter((t) => t);
      if (out.length) return [...new Set(out)];
      // Si el nativo no ve nada, igual se prueba con jsQR (a veces ve QR que el nativo no).
    } catch { /* se sigue con jsQR */ }
  }
  let lib;
  try { lib = await cargarJsQr(); } catch { return nat ? [] : null; }
  const canvas = toCanvas(source);
  return scanJs(lib, canvas);
}

function toCanvas(src) {
  if (src instanceof HTMLCanvasElement) return src;
  const c = document.createElement('canvas');
  c.width = src.videoWidth || src.naturalWidth || src.width;
  c.height = src.videoHeight || src.naturalHeight || src.height;
  c.getContext('2d', { willReadFrequently: true }).drawImage(src, 0, 0);
  return c;
}

function scanJs(lib, canvas) {
  const found = [];
  const g = canvas.getContext('2d', { willReadFrequently: true });
  const run = (x, y, w, hh) => {
    // jsQR ve un código por pasada: al encontrarlo se lo tapa en blanco y se vuelve a mirar.
    for (let i = 0; i < 8; i++) {
      const d = g.getImageData(x, y, w, hh);
      const r = lib(d.data, w, hh, { inversionAttempts: 'attemptBoth' });
      if (!r) break;
      if (r.data && !found.includes(r.data)) found.push(r.data);
      const p = r.location;
      const xs = [p.topLeftCorner, p.topRightCorner, p.bottomLeftCorner, p.bottomRightCorner].map((q) => q.x);
      const ys = [p.topLeftCorner, p.topRightCorner, p.bottomLeftCorner, p.bottomRightCorner].map((q) => q.y);
      const pad = 6;
      const x0 = Math.max(0, Math.floor(Math.min(...xs)) - pad);
      const y0 = Math.max(0, Math.floor(Math.min(...ys)) - pad);
      g.fillStyle = '#fff';
      g.fillRect(x + x0, y + y0, Math.ceil(Math.max(...xs)) + pad - x0, Math.ceil(Math.max(...ys)) + pad - y0);
    }
  };
  const W = canvas.width;
  const H = canvas.height;
  run(0, 0, W, H);
  // Si no apareció nada, se mira por cuadrantes (un QR chico dentro de una imagen grande).
  if (!found.length && W > 600 && H > 600) {
    const w = Math.ceil(W * 0.6);
    const hh = Math.ceil(H * 0.6);
    for (const [x, y] of [[0, 0], [W - w, 0], [0, H - hh], [W - w, H - hh]]) run(x, y, w, hh);
  }
  return found;
}

async function bitmapOf(file) {
  try { return await createImageBitmap(file, { imageOrientation: 'from-image' }); } catch { return null; }
}

// ---------- Interpretar el contenido ----------
const SHORTENERS = new Set(['bit.ly', 'tinyurl.com', 'cutt.ly', 't.co', 'goo.gl', 'is.gd', 'ow.ly', 'buff.ly', 'rebrand.ly', 'shorturl.at', 'tiny.cc', 'rb.gy', 'bit.do', 'lnkd.in', 'v.gd', 'qrco.de', 'l.ead.me', 'qr.link', 'qrs.ly', 'hyperurl.co', 'urlz.fr', 'x.co', 'soo.gd', 'shorte.st', 'adf.ly', 'cli.re', 't.ly']);

const isIp = (host) => /^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.includes(':') || /^\[.*\]$/.test(host);

/** Analiza una dirección web y devuelve { url, host, avisos[] }. */
function analyzeUrl(raw, assumed) {
  let u;
  try { u = new URL(raw); } catch { return null; }
  const host = u.hostname.replace(/^\[|\]$/g, '');
  const avisos = [];
  if (assumed) avisos.push('El código no trae "https://" al inicio. Se abrirá como https://.');
  else if (u.protocol === 'http:') avisos.push('Esta dirección empieza con "http" y no "https": la conexión no es segura. No escribas claves ni datos de tarjetas ahí.');
  const base = host.replace(/^www\./, '');
  if (SHORTENERS.has(base)) avisos.push('Es un enlace acortado: no se ve a qué página lleva realmente. Ábrelo solo si confías en quien te lo dio.');
  if (host.split('.').some((p) => p.startsWith('xn--'))) avisos.push('El nombre del sitio tiene caracteres raros (parecidos a letras normales). A veces se usa para imitar a un sitio conocido. Revísalo con cuidado.');
  if (isIp(host)) avisos.push('La dirección es solo números (una IP), sin nombre de sitio. Es poco común en sitios de confianza.');
  if (u.username || u.password) avisos.push('La dirección trae un usuario antes de la arroba. Es una técnica para disfrazar el sitio verdadero: no la abras.');
  return { url: u, host, avisos };
}

const unescapeVc = (s) => String(s).replace(/\\([nN,;\\:])/g, (m, c) => (c === 'n' || c === 'N' ? '\n' : c));
const escapeVc = (s) => String(s || '').replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/([,;])/g, '\\$1');

function parseVcard(text) {
  const lines = text.replace(/\r/g, '').replace(/\n[ \t]/g, '').split('\n');
  const c = { tels: [], correos: [], webs: [], dirs: [] };
  for (const l of lines) {
    const i = l.indexOf(':');
    if (i < 0) continue;
    const key = l.slice(0, i).split(';')[0].toUpperCase().replace(/^ITEM\d+\./, '');
    const val = l.slice(i + 1);
    if (key === 'FN') c.nombre = unescapeVc(val).trim();
    else if (key === 'N' && !c.n) c.n = val.split(';').map((s) => unescapeVc(s).trim());
    else if (key === 'ORG') c.empresa = val.split(';').map(unescapeVc).filter(Boolean).join(', ');
    else if (key === 'TITLE') c.cargo = unescapeVc(val);
    else if (key === 'TEL') c.tels.push(unescapeVc(val).trim());
    else if (key === 'EMAIL') c.correos.push(unescapeVc(val).trim());
    else if (key === 'URL') c.webs.push(unescapeVc(val).trim());
    else if (key === 'ADR') c.dirs.push(val.split(';').map(unescapeVc).map((s) => s.trim()).filter(Boolean).join(', '));
    else if (key === 'NOTE') c.nota = unescapeVc(val);
  }
  if (!c.nombre && c.n) c.nombre = [c.n[1], c.n[0]].filter(Boolean).join(' ');
  return c;
}

function parseMecard(text) {
  const body = text.slice(7);
  const parts = [];
  let cur = '';
  for (let i = 0; i < body.length; i++) {
    if (body[i] === '\\' && i + 1 < body.length) { cur += body[++i]; continue; }
    if (body[i] === ';') { parts.push(cur); cur = ''; } else cur += body[i];
  }
  if (cur) parts.push(cur);
  const c = { tels: [], correos: [], webs: [], dirs: [] };
  for (const p of parts) {
    const i = p.indexOf(':');
    if (i < 0) continue;
    const k = p.slice(0, i).toUpperCase();
    const v = p.slice(i + 1).trim();
    if (!v) continue;
    if (k === 'N') c.nombre = v.includes(',') ? v.split(',').reverse().map((s) => s.trim()).filter(Boolean).join(' ') : v;
    else if (k === 'TEL') c.tels.push(v);
    else if (k === 'EMAIL') c.correos.push(v);
    else if (k === 'URL') c.webs.push(v);
    else if (k === 'ADR') c.dirs.push(v.replace(/,+/g, ', ').replace(/,\s*$/, '').trim());
    else if (k === 'ORG') c.empresa = v;
    else if (k === 'NOTE') c.nota = v;
  }
  return c;
}

function vcfOf(c) {
  const l = ['BEGIN:VCARD', 'VERSION:3.0', `FN:${escapeVc(c.nombre || 'Contacto')}`, `N:;${escapeVc(c.nombre || 'Contacto')};;;`];
  if (c.empresa) l.push(`ORG:${escapeVc(c.empresa)}`);
  if (c.cargo) l.push(`TITLE:${escapeVc(c.cargo)}`);
  c.tels.forEach((t) => l.push(`TEL:${t}`));
  c.correos.forEach((t) => l.push(`EMAIL:${t}`));
  c.webs.forEach((t) => l.push(`URL:${t}`));
  c.dirs.forEach((t) => l.push(`ADR:;;${escapeVc(t)};;;;`));
  if (c.nota) l.push(`NOTE:${escapeVc(c.nota)}`);
  l.push('END:VCARD');
  return l.join('\r\n');
}

function parseWifi(text) {
  const body = text.slice(5);
  const f = {};
  let cur = '';
  const parts = [];
  for (let i = 0; i < body.length; i++) {
    if (body[i] === '\\' && i + 1 < body.length) { cur += body[++i]; continue; }
    if (body[i] === ';') { parts.push(cur); cur = ''; } else cur += body[i];
  }
  if (cur) parts.push(cur);
  for (const p of parts) {
    const i = p.indexOf(':');
    if (i > 0) f[p.slice(0, i).toUpperCase()] = p.slice(i + 1);
  }
  return { red: f.S || '', clave: f.P || '', tipo: (f.T || '').toUpperCase(), oculta: f.H === 'true' };
}

function parseEvent(text) {
  const v = text.replace(/\r/g, '').replace(/\n[ \t]/g, '');
  const get = (k) => {
    const m = v.match(new RegExp(`^${k}[^:\\n]*:(.*)$`, 'mi'));
    return m ? unescapeVc(m[1]).trim() : '';
  };
  const date = (s) => {
    const m = s.match(/^(\d{4})(\d\d)(\d\d)(?:T(\d\d)(\d\d))?/);
    if (!m) return s;
    const d = new Date(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0));
    return m[4] ? d.toLocaleString('es', { dateStyle: 'full', timeStyle: 'short' }) : d.toLocaleDateString('es', { dateStyle: 'full' });
  };
  return { titulo: get('SUMMARY'), inicio: date(get('DTSTART')), fin: date(get('DTEND')), lugar: get('LOCATION'), detalle: get('DESCRIPTION') };
}

/** Qué es lo que dice el código. */
export function interpret(text) {
  const t = text.trim();
  const low = t.toLowerCase();
  if (/^BEGIN:VCARD/i.test(t)) return { kind: 'contacto', text, c: parseVcard(t) };
  if (/^MECARD:/i.test(t)) return { kind: 'contacto', text, c: parseMecard(t) };
  if (/^WIFI:/i.test(t)) return { kind: 'wifi', text, w: parseWifi(t) };
  if (/BEGIN:VEVENT/i.test(t)) return { kind: 'evento', text, e: parseEvent(t) };
  if (/^geo:/i.test(t)) {
    const m = t.match(/^geo:(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/i);
    if (m) return { kind: 'ubicacion', text, lat: m[1], lon: m[2] };
  }
  if (/^tel:/i.test(t)) return { kind: 'telefono', text, num: t.slice(4).trim() };
  if (/^(smsto|sms|mms|mmsto):/i.test(t)) {
    const rest = t.replace(/^[a-z]+:/i, '');
    const [num, ...msg] = rest.includes('?') ? [rest.split('?')[0]] : rest.split(':');
    let mensaje = msg.join(':');
    const q = rest.match(/[?&]body=([^&]*)/i);
    if (q) { try { mensaje = decodeURIComponent(q[1]); } catch { mensaje = q[1]; } }
    return { kind: 'sms', text, num: num.trim(), mensaje };
  }
  if (/^mailto:/i.test(t)) {
    let u;
    try { u = new URL(t); } catch { u = null; }
    const para = decodeURIComponent(t.slice(7).split('?')[0]);
    return { kind: 'correo', text, para, asunto: u?.searchParams.get('subject') || '', cuerpo: u?.searchParams.get('body') || '' };
  }
  if (/^matmsg:/i.test(t)) {
    const g = (k) => (t.match(new RegExp(`${k}:([^;]*)`, 'i')) || [])[1] || '';
    return { kind: 'correo', text, para: g('TO'), asunto: g('SUB'), cuerpo: g('BODY') };
  }
  if (/^whatsapp:\/\/send/i.test(t)) {
    const q = (k) => (t.match(new RegExp(`[?&]${k}=([^&]*)`, 'i')) || [])[1];
    const dec = (s) => { try { return decodeURIComponent(s || ''); } catch { return s || ''; } };
    return { kind: 'whatsapp', text, num: dec(q('phone')), mensaje: dec(q('text')) };
  }
  if (/^https?:\/\//i.test(t) && !/\s/.test(t)) {
    const a = analyzeUrl(t);
    if (a) {
      const wa = /^(wa\.me|api\.whatsapp\.com|(www\.)?whatsapp\.com)$/i.test(a.host) ? waFromUrl(a.url) : null;
      if (wa) return { kind: 'whatsapp', text, num: wa.num, mensaje: wa.mensaje, avisos: a.avisos, url: t };
      return { kind: 'enlace', text, a };
    }
  }
  // Dirección sin "https://": www.algo.cl o algo.cl/ruta
  if (/^(www\.)?[\p{L}\d-]+(\.[\p{L}\d-]+)+(\/\S*)?$/u.test(t) && !/^\d+([.,]\d+)*$/.test(t)) {
    const a = analyzeUrl(`https://${t}`, true);
    if (a) return { kind: 'enlace', text, a };
  }
  if (/^[a-z][a-z0-9+.-]*:/i.test(t) && !/\s/.test(t) && !/^[a-z]:\\/i.test(t)) return { kind: 'raro', text, esquema: t.split(':')[0].toLowerCase() };
  if (low) return { kind: 'texto', text };
  return { kind: 'texto', text };
}

function waFromUrl(u) {
  let num = '';
  let mensaje = u.searchParams.get('text') || '';
  if (/^wa\.me$/i.test(u.hostname)) num = u.pathname.replace(/\D/g, '');
  else num = (u.searchParams.get('phone') || '').replace(/\D/g, '');
  if (!num && !mensaje) return null;
  return { num, mensaje };
}

// ---------- Historial ----------
const loadSaved = () => {
  try {
    const l = JSON.parse(localStorage.getItem(KEY) || '[]');
    return Array.isArray(l) ? l.filter((x) => x && typeof x.text === 'string') : [];
  } catch { return []; }
};
const writeSaved = (l) => { try { localStorage.setItem(KEY, JSON.stringify(l)); } catch { /* lleno o bloqueado */ } };
function remember(texts) {
  let list = loadSaved();
  for (const text of texts) list = [{ text, t: Date.now() }, ...list.filter((x) => x.text !== text)];
  writeSaved(list.slice(0, MAX_SAVED));
}

// ---------- Ayudas de pantalla ----------
async function copyText(text, msg = 'Copiado.') {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const ta = h('textarea', { style: { position: 'fixed', opacity: '0' } });
    ta.value = text;
    document.body.append(ta);
    ta.select();
    try { document.execCommand('copy'); } catch { /* sin permiso */ }
    ta.remove();
  }
  toast(msg, 'ok');
}

const short = (s, n = 60) => (s.length > n ? `${s.slice(0, n - 1)}…` : s).replace(/\s+/g, ' ');

/** Enlace con apariencia de botón. Los https/http abren en pestaña nueva. */
function linkBtn(href, label, ic, { cls = 'btn btn-primary btn-lg', blank = false, onClick } = {}) {
  return h('a', { class: cls, href, target: blank ? '_blank' : undefined, rel: blank ? 'noopener noreferrer' : undefined, onClick }, icon(ic), label);
}

const KINDS = {
  enlace: { label: 'Enlace a una página web', ic: 'compartir' },
  contacto: { label: 'Tarjeta de contacto', ic: 'formulario' },
  wifi: { label: 'Red WiFi', ic: 'wifi' },
  whatsapp: { label: 'Mensaje de WhatsApp', ic: 'compartir' },
  telefono: { label: 'Número de teléfono', ic: 'voz' },
  sms: { label: 'Mensaje de texto (SMS)', ic: 'nota' },
  correo: { label: 'Correo electrónico', ic: 'texto' },
  ubicacion: { label: 'Ubicación en el mapa', ic: 'buscar' },
  evento: { label: 'Evento de calendario', ic: 'calendario' },
  raro: { label: 'Enlace de un tipo especial', ic: 'aviso' },
  texto: { label: 'Texto', ic: 'textodoc' },
};

const row = (k, v) => v && h('div', { class: 'lq-row' }, h('span', { class: 'lq-k' }, k), h('span', { class: 'lq-v' }, v));

/** Tarjeta con la explicación y las acciones de un código leído. */
function resultCard(r, { page, onDone } = {}) {
  const info = KINDS[r.kind];
  const done = (m) => onDone?.(m);
  const body = [];
  const acts = [];
  let warns = r.avisos || [];

  if (r.kind === 'enlace') {
    const { url, host, avisos } = r.a;
    warns = avisos;
    body.push(h('p', { class: 'lq-lead' }, 'Este código lleva a:'), h('p', { class: 'lq-domain' }, host.replace(/^www\./, '')), h('p', { class: 'lq-full' }, url.href));
    const href = url.href;
    acts.push(linkBtn(href, 'Abrir', 'flecha', { blank: true, onClick: () => done() }), copyBtn(href, 'Copiar enlace', done));
  } else if (r.kind === 'contacto') {
    const c = r.c;
    body.push(row('Nombre', c.nombre), row('Cargo', c.cargo), row('Empresa', c.empresa), ...c.tels.map((t) => row('Teléfono', t)), ...c.correos.map((t) => row('Correo', t)), ...c.webs.map((t) => row('Web', t)), ...c.dirs.map((t) => row('Dirección', t)), row('Nota', c.nota));
    const vcf = /^BEGIN:VCARD/i.test(r.text.trim()) ? r.text.trim().replace(/\r?\n/g, '\r\n') : vcfOf(c);
    acts.push(
      h('button', { class: 'btn btn-primary btn-lg', onClick: () => { download(new Blob([vcf], { type: 'text/vcard' }), `${baseName(c.nombre || 'Contacto')}.vcf`); toast('Listo: se descargó el contacto. Ábrelo para guardarlo en tus contactos.', 'ok'); done(); } }, icon('descargar'), 'Guardar contacto'),
    );
  } else if (r.kind === 'wifi') {
    const w = r.w;
    const tipo = { WPA: 'WPA (con clave)', WPA2: 'WPA2 (con clave)', WEP: 'WEP (con clave, antigua)', NOPASS: 'Sin clave (abierta)', '': 'No indicado' }[w.tipo] || w.tipo;
    const open = w.tipo === 'NOPASS' || (!w.clave && !w.tipo);
    if (open) warns = ['Esta red no tiene clave: cualquiera puede conectarse y ver lo que hagas ahí. Evita entrar a tu banco o poner claves.'];
    else if (w.tipo === 'WEP') warns = ['Esta red usa un cifrado muy antiguo y fácil de romper.'];
    let shown = false;
    const keyEl = h('span', { class: 'lq-v lq-secret' }, '••••••••');
    const toggle = h('button', { class: 'btn btn-soft', onClick: () => { shown = !shown; keyEl.textContent = shown ? w.clave : '••••••••'; toggle.replaceChildren(icon(shown ? 'datos' : 'ojo'), shown ? 'Ocultar clave' : 'Mostrar clave'); } }, icon('ojo'), 'Mostrar clave');
    body.push(row('Red', w.red), row('Tipo', tipo), w.oculta && row('Red oculta', 'Sí'), w.clave && h('div', { class: 'lq-row' }, h('span', { class: 'lq-k' }, 'Clave'), keyEl));
    if (w.clave) acts.push(toggle, copyBtn(w.clave, 'Copiar clave', done, 'Clave copiada.', 'btn btn-primary btn-lg'));
    acts.push(copyBtn(w.red, 'Copiar nombre de la red', done, 'Nombre copiado.', 'btn btn-soft'));
    body.push(h('p', { class: 'muted small' }, 'Para conectarte, busca esta red en los ajustes de WiFi de tu equipo y escribe la clave.'));
  } else if (r.kind === 'whatsapp') {
    body.push(row('Número', r.num ? `+${String(r.num).replace(/^\+/, '')}` : 'No indicado'), row('Mensaje', r.mensaje));
    body.push(h('p', { class: 'muted small' }, 'Se abrirá WhatsApp con este chat. No se envía nada hasta que tú lo mandes.'));
    const href = r.url || `https://wa.me/${String(r.num).replace(/\D/g, '')}${r.mensaje ? `?text=${encodeURIComponent(r.mensaje)}` : ''}`;
    acts.push(linkBtn(href, 'Abrir WhatsApp', 'flecha', { blank: true, onClick: () => done() }), copyBtn(String(r.num), 'Copiar número', done, 'Número copiado.'));
  } else if (r.kind === 'telefono') {
    body.push(row('Número', r.num));
    body.push(h('p', { class: 'muted small' }, 'En el celular, "Llamar" abre el marcador con el número listo; no llama solo.'));
    acts.push(linkBtn(`tel:${r.num.replace(/[^\d+*#]/g, '')}`, 'Llamar', 'voz', { onClick: () => done() }), copyBtn(r.num, 'Copiar número', done, 'Número copiado.'));
  } else if (r.kind === 'sms') {
    body.push(row('Para', r.num), row('Mensaje', r.mensaje));
    body.push(h('p', { class: 'muted small' }, 'Se abrirá tu app de mensajes con el texto listo. No se envía hasta que tú lo mandes.'));
    acts.push(linkBtn(`sms:${r.num}${r.mensaje ? `?body=${encodeURIComponent(r.mensaje)}` : ''}`, 'Escribir mensaje', 'nota', { onClick: () => done() }), copyBtn(r.num, 'Copiar número', done, 'Número copiado.'));
  } else if (r.kind === 'correo') {
    body.push(row('Para', r.para), row('Asunto', r.asunto), row('Mensaje', r.cuerpo));
    body.push(h('p', { class: 'muted small' }, 'Se abrirá tu programa de correo con el mensaje ya escrito. No se envía hasta que tú lo mandes.'));
    const q = [r.asunto && `subject=${encodeURIComponent(r.asunto)}`, r.cuerpo && `body=${encodeURIComponent(r.cuerpo)}`].filter(Boolean).join('&');
    acts.push(linkBtn(`mailto:${r.para}${q ? `?${q}` : ''}`, 'Escribir correo', 'texto', { onClick: () => done() }), copyBtn(r.para, 'Copiar correo', done, 'Correo copiado.'));
  } else if (r.kind === 'ubicacion') {
    body.push(row('Latitud', r.lat), row('Longitud', r.lon));
    const osm = `https://www.openstreetmap.org/?mlat=${r.lat}&mlon=${r.lon}#map=17/${r.lat}/${r.lon}`;
    acts.push(linkBtn(osm, 'Ver en el mapa', 'flecha', { blank: true, onClick: () => done() }), copyBtn(`${r.lat}, ${r.lon}`, 'Copiar coordenadas', done, 'Coordenadas copiadas.'));
    if (touch) acts.push(linkBtn(`geo:${r.lat},${r.lon}`, 'Abrir en mi app de mapas', 'buscar', { cls: 'btn btn-soft', onClick: () => done() }));
  } else if (r.kind === 'evento') {
    const e = r.e;
    body.push(row('Evento', e.titulo), row('Empieza', e.inicio), row('Termina', e.fin), row('Lugar', e.lugar), row('Detalle', e.detalle));
    const ics = /BEGIN:VCALENDAR/i.test(r.text) ? r.text : `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//PDF Facil//ES\r\n${r.text.trim().replace(/\r?\n/g, '\r\n')}\r\nEND:VCALENDAR`;
    acts.push(h('button', { class: 'btn btn-primary btn-lg', onClick: () => { download(new Blob([ics], { type: 'text/calendar' }), `${baseName(e.titulo || 'Evento')}.ics`); toast('Listo: se descargó el evento. Ábrelo para agregarlo a tu calendario.', 'ok'); done(); } }, icon('descargar'), 'Guardar en el calendario'));
  } else if (r.kind === 'raro') {
    warns = [`Este código no es una página web normal: empieza con "${r.esquema}:". Por seguridad, aquí no se abre.`];
    body.push(h('p', { class: 'lq-text' }, r.text));
    acts.push(copyBtn(r.text, 'Copiar', done));
  } else {
    body.push(h('p', { class: 'lq-text' }, r.text));
    acts.push(copyBtn(r.text, 'Copiar texto', done));
  }

  return h(
    'article',
    { class: `lq-card lq-${r.kind}` },
    h('div', { class: 'lq-head' }, h('span', { class: 'qrt-icon' }, icon(info.ic)), h('div', {}, h('strong', {}, info.label), page && h('small', {}, `Encontrado en la página ${page}`))),
    h('div', { class: 'lq-body' }, ...body),
    ...warns.map((w) => h('p', { class: 'md-warn lq-warn' }, icon('aviso'), w)),
    h('div', { class: 'lq-acts' }, ...acts),
    r.kind !== 'texto' && h('details', { class: 'lq-raw' }, h('summary', {}, 'Ver el contenido exacto'), h('pre', {}, r.text)),
  );
}

function copyBtn(text, label, done, msg = 'Copiado.', cls = 'btn btn-soft') {
  return h('button', { class: cls, onClick: () => { copyText(text, msg); done?.(); } }, icon('copiar'), label);
}

// ---------- Herramienta ----------
export default {
  id: 'leerqr',
  title: 'Leer QR',
  desc: 'Ve qué dice un código QR antes de abrirlo',
  icon: 'leerqr',
  color: '#0e7490',
  accepts: 'pdf',

  render(shell, ctx) {
    const input = h('input', { type: 'file', accept: 'image/*,application/pdf,.pdf', hidden: true });
    input.addEventListener('change', () => {
      const f = [...input.files];
      input.value = '';
      if (f.length) readFiles(f);
    });
    const photoInput = h('input', { type: 'file', accept: 'image/*', hidden: true });
    photoInput.addEventListener('change', () => {
      const f = [...photoInput.files];
      photoInput.value = '';
      if (f.length) readFiles(f);
    });
    const pdfInput = h('input', { type: 'file', accept: 'application/pdf,.pdf', hidden: true });
    pdfInput.addEventListener('change', () => {
      const f = [...pdfInput.files];
      pdfInput.value = '';
      if (f.length) readFiles(f);
    });

    // ---- Paso 1: elegir de dónde leer
    function drawStart() {
      shell.setStep(1);
      const saved = loadSaved();
      const cam = hasCamera();
      const opt = (ic, title, small, onClick, extra = '') => h('button', { class: `qrt-card lq-opt${extra}`, onClick }, h('span', { class: 'qrt-icon' }, icon(ic)), h('span', {}, h('strong', {}, title), h('small', {}, small)));
      const savedBox =
        saved.length > 0 &&
        h(
          'div',
          { class: 'qrt-saved lq-saved' },
          h('div', { class: 'lq-saved-head' }, h('h3', {}, 'Leídos hace poco'), h('button', { class: 'btn btn-ghost btn-sm', onClick: () => { writeSaved([]); drawStart(); } }, icon('borrar'), 'Borrar lista')),
          h('p', { class: 'muted small' }, 'Solo se guardan en este equipo.'),
          h(
            'div',
            { class: 'qrt-saved-list' },
            saved.map((s) => {
              const r = interpret(s.text);
              return h(
                'div',
                { class: 'qrt-saved-row' },
                h('button', { class: 'qrt-saved-pick', onClick: () => showResults([{ text: s.text }], { fromHistory: true }) }, icon(KINDS[r.kind].ic), h('span', {}, h('strong', {}, r.kind === 'wifi' ? `WiFi: ${r.w.red}` : r.kind === 'contacto' ? r.c.nombre || 'Contacto' : r.kind === 'evento' ? r.e.titulo || 'Evento' : short(s.text, 70)), h('small', {}, KINDS[r.kind].label))),
                h('button', { class: 'btn btn-ghost btn-sm', title: 'Quitar de la lista', 'aria-label': 'Quitar de la lista', onClick: () => { writeSaved(loadSaved().filter((x) => x.text !== s.text)); drawStart(); } }, icon('cerrar')),
              );
            }),
          ),
        );
      const zone = h(
        'section',
        { class: 'work narrow lq-start' },
        h('h3', {}, '¿Dónde está el código QR?'),
        h(
          'div',
          { class: 'qrt-grid' },
          cam && opt('camara', 'Usar la cámara', touch ? 'Apunta el celular al código' : 'Muestra el código a la cámara', openCamera, ' lq-cam'),
          opt('imagen', 'Una foto o captura', 'Una imagen guardada en este equipo', () => photoInput.click()),
          opt('visor', 'Un PDF', 'Busca códigos en todas las páginas', () => pdfInput.click()),
        ),
        !cam && tip('aviso', 'La cámara no está disponible aquí. Puedes elegir una foto o un PDF.'),
        h('p', { class: 'muted small lq-drop' }, 'También puedes arrastrar aquí una foto o un PDF.'),
        tip('candado', 'Lo que dice el código se ve aquí primero. No se abre nada hasta que tú lo decidas.'),
        savedBox,
        input,
        photoInput,
        pdfInput,
      );
      bindDrop(zone, (files) => readFiles([...files]));
      shell.main.replaceChildren(zone);
      shell.setActions();
    }

    // ---- Resultados
    /** items: [{ text, page?, file? }] */
    function showResults(items, { fromHistory = false, title } = {}) {
      shell.setStep(2);
      const done = () => shell.setStep(3);
      const cards = items.map((it) => resultCard(interpret(it.text), { page: it.page, onDone: done }));
      if (!fromHistory) remember(items.map((i) => i.text));
      shell.main.replaceChildren(
        h(
          'section',
          { class: 'work narrow lq-results' },
          h('h3', {}, title || (items.length === 1 ? 'Esto dice el código' : `Encontré ${plural(items.length, 'código', 'códigos')}`)),
          ...cards,
        ),
      );
      shell.setActions(h('button', { class: 'btn btn-primary btn-lg', onClick: drawStart }, icon('qr'), 'Leer otro código'));
      window.scrollTo?.({ top: 0 });
    }

    function noneFound(msg) {
      shell.setStep(2);
      shell.main.replaceChildren(
        h(
          'section',
          { class: 'work narrow' },
          h('div', { class: 'lq-none' }, icon('aviso'), h('h3', {}, 'No encontré ningún código QR'), h('p', {}, msg)),
          tip('mano', 'Prueba con una foto más nítida, de frente, con el código entero y bien iluminado.'),
        ),
      );
      shell.setActions(h('button', { class: 'btn btn-primary btn-lg', onClick: drawStart }, icon('atras'), 'Intentar de nuevo'));
    }

    async function readFiles(files) {
      const imgs = files.filter(isImageFile);
      const pdfs = files.filter((f) => /\.pdf$/i.test(f.name) || f.type === 'application/pdf');
      if (!imgs.length && !pdfs.length) return toast('Elige una foto o un PDF.', 'error');
      const items = [];
      let noReader = false;
      await runJob('Buscando códigos QR…', async (b) => {
        let n = 0;
        const total = imgs.length + pdfs.length;
        for (const f of imgs) {
          b.progress(n++, total, f.name);
          const bmp = await bitmapOf(f);
          if (!bmp) continue;
          const r = await detectBig(bmp);
          bmp.close?.();
          if (r === null) noReader = true;
          else r.forEach((text) => items.push({ text, file: f.name }));
        }
        for (const f of pdfs) {
          b.progress(n++, total, f.name);
          const src = await openPdf(f);
          try {
            for (let p = 1; p <= src.numPages; p++) {
              b.progress(n - 1 + p / src.numPages, total, `${f.name}: página ${p} de ${src.numPages}`);
              const canvas = await renderPage(src, p, { width: 2000 });
              const r = await detect(canvas);
              if (r === null) { noReader = true; break; }
              r.forEach((text) => items.push({ text, page: p, file: f.name }));
              canvas.width = canvas.height = 0;
            }
          } finally {
            src.doc.destroy?.();
          }
        }
      });
      if (noReader) return showError(new Error('lector'));
      if (!items.length) {
        return noneFound(pdfs.length && !imgs.length ? 'Revisé todas las páginas del PDF y no vi ningún código QR.' : 'No logré ver un código QR en la imagen.');
      }
      // El mismo texto repetido en varias páginas se junta (se muestra la primera página).
      const seen = new Map();
      for (const it of items) if (!seen.has(it.text)) seen.set(it.text, { ...it, pages: [it.page] }); else seen.get(it.text).pages.push(it.page);
      const list = [...seen.values()].map((it) => ({ ...it, page: it.pages.filter(Boolean).length ? [...new Set(it.pages)].join(', ') : undefined }));
      showResults(list);
    }

    /** Lee una imagen; si es muy grande la achica, y si no encuentra nada prueba también con otro tamaño. */
    async function detectBig(bmp) {
      const sizes = [2400, 1200];
      for (const max of sizes) {
        const k = Math.min(1, max / Math.max(bmp.width, bmp.height));
        const c = document.createElement('canvas');
        c.width = Math.max(1, Math.round(bmp.width * k));
        c.height = Math.max(1, Math.round(bmp.height * k));
        const g = c.getContext('2d', { willReadFrequently: true });
        g.fillStyle = '#fff';
        g.fillRect(0, 0, c.width, c.height);
        g.drawImage(bmp, 0, 0, c.width, c.height);
        const r = await detect(c);
        if (r === null) return null;
        if (r.length) return r;
        if (k === 1 && max === sizes[0] && Math.max(bmp.width, bmp.height) <= sizes[1]) break;
      }
      return [];
    }

    // ---- Cámara en vivo
    function openCamera() {
      let stream = null;
      let devices = [];
      let current = 0;
      let closed = false;
      let busyFrame = false;
      let timer = null;
      const video = h('video', { class: 'cam-video', autoplay: true, playsinline: true, muted: true });
      const status = h('p', { class: 'cam-status' }, 'Abriendo la cámara…');
      const switchBtn = h('button', { class: 'btn btn-soft', hidden: true, onClick: () => start((current + 1) % devices.length) }, icon('girar'), 'Cambiar cámara');
      const cancel = h('button', { class: 'btn btn-ghost btn-lg', onClick: () => close() }, 'Cancelar');
      const guide = h('div', { class: 'lq-guide', 'aria-hidden': 'true' });
      const m = modal(h('div', { class: 'cam lq-camwrap' }, h('div', { class: 'cam-view' }, video, guide), status, h('div', { class: 'result-actions' }, cancel, switchBtn)), { className: `modal-cam${touch ? ' cam-full' : ''}`, dismissable: false });
      const onKey = (e) => e.key === 'Escape' && close();
      document.addEventListener('keydown', onKey);

      function stop() {
        clearInterval(timer);
        stream?.getTracks().forEach((t) => t.stop());
        stream = null;
      }
      function close() {
        if (closed) return;
        closed = true;
        stop();
        document.removeEventListener('keydown', onKey);
        m.close();
      }

      async function start(i = 0) {
        stop();
        try {
          const size = { width: { ideal: 1920 }, height: { ideal: 1080 } };
          const constraints = devices[i]?.deviceId ? { video: { deviceId: { exact: devices[i].deviceId }, ...size } } : { video: { facingMode: { ideal: 'environment' }, ...size } };
          stream = await navigator.mediaDevices.getUserMedia({ ...constraints, audio: false });
        } catch (e) {
          if (closed) return;
          const n = e?.name;
          toast(n === 'NotAllowedError' || n === 'SecurityError' ? 'No diste permiso para usar la cámara. Puedes activarlo en el candado de la barra de direcciones.' : n === 'NotFoundError' || n === 'OverconstrainedError' ? 'No encontré ninguna cámara en este equipo. Puedes elegir una foto.' : n === 'NotReadableError' ? 'La cámara está ocupada por otro programa (¿una videollamada?). Ciérralo e intenta de nuevo.' : 'No se pudo abrir la cámara. Puedes elegir una foto.', 'error');
          close();
          return;
        }
        if (closed) return stop();
        current = i;
        video.srcObject = stream;
        await video.play().catch(() => {});
        if (!devices.length) {
          try {
            devices = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput');
            const active = stream?.getVideoTracks()[0]?.getSettings().deviceId;
            current = Math.max(0, devices.findIndex((d) => d.deviceId === active));
          } catch { devices = []; }
        }
        switchBtn.hidden = devices.length < 2;
        status.textContent = 'Apunta al código QR. Se lee solo.';
        timer = setInterval(tick, 250);
      }

      const probe = document.createElement('canvas');
      async function tick() {
        if (busyFrame || closed || !video.videoWidth) return;
        busyFrame = true;
        try {
          let r;
          const nat = await nativeDetector();
          if (nat) r = await detect(video);
          else {
            // Sin detector nativo se mira un cuadro reducido (más rápido).
            const k = Math.min(1, 900 / Math.max(video.videoWidth, video.videoHeight));
            probe.width = Math.round(video.videoWidth * k);
            probe.height = Math.round(video.videoHeight * k);
            probe.getContext('2d', { willReadFrequently: true }).drawImage(video, 0, 0, probe.width, probe.height);
            r = await detect(probe);
          }
          if (r === null) {
            toast('No pude preparar el lector de códigos QR. Cierra y abre la app otra vez.', 'error');
            return close();
          }
          if (r.length && !closed) {
            if (navigator.vibrate) navigator.vibrate(60);
            close();
            showResults(r.map((text) => ({ text })));
          }
        } finally {
          busyFrame = false;
        }
      }
      start();
    }

    drawStart();
    if (ctx?.initialFiles?.length) readFiles(ctx.initialFiles);
  },
};
