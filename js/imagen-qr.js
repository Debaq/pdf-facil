// Imagen del equipo y código QR para ponerlos en la hoja (los usa el editor de "Escribir en el PDF" y "Firmar").
// La librería de QR (vendor/qrcode) se carga recién cuando se abre la ventana del QR.
import { h, icon, toast } from './util.js';
import { modal } from './ui.js';

const MAX_SIDE = 2000; // lado más grande permitido (más que eso solo infla el PDF)

/** Devuelve { data, aspect } con la imagen lista (orientación corregida y tamaño razonable), o null si no se pudo leer. */
export async function prepararImagen(file) {
  let bmp;
  try {
    bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    return null;
  }
  const k = Math.min(1, MAX_SIDE / Math.max(bmp.width, bmp.height));
  const w = Math.max(1, Math.round(bmp.width * k));
  const hh = Math.max(1, Math.round(bmp.height * k));
  const c = document.createElement('canvas');
  c.width = w;
  c.height = hh;
  const g = c.getContext('2d', { willReadFrequently: true });
  g.drawImage(bmp, 0, 0, w, hh);
  bmp.close?.();
  // ¿Tiene partes transparentes? Solo entonces (o si ya era PNG) se conserva como PNG.
  let alpha = false;
  if (/png|webp|gif|avif/i.test(file.type)) {
    const d = g.getImageData(0, 0, w, hh).data;
    for (let i = 3; i < d.length; i += 4) if (d[i] < 250) { alpha = true; break; }
  }
  const png = alpha || /png/i.test(file.type);
  if (!png) {
    // Los JPEG no tienen transparencia: se pone fondo blanco por si acaso.
    const c2 = document.createElement('canvas');
    c2.width = w;
    c2.height = hh;
    const g2 = c2.getContext('2d');
    g2.fillStyle = '#fff';
    g2.fillRect(0, 0, w, hh);
    g2.drawImage(c, 0, 0);
    return { data: c2.toDataURL('image/jpeg', 0.88), aspect: w / hh };
  }
  return { data: c.toDataURL('image/png'), aspect: w / hh };
}

/** Abre el selector de archivos (galería o cámara en el celular). Debe llamarse directo desde un toque. */
export function elegirImagen() {
  return new Promise((resolve) => {
    const inp = h('input', { type: 'file', accept: 'image/jpeg,image/png,image/webp,image/*', hidden: true });
    let done = false;
    const fin = (v) => { if (!done) { done = true; inp.remove(); resolve(v); } };
    inp.addEventListener('change', async () => {
      const f = inp.files?.[0];
      if (!f) return fin(null);
      const r = await prepararImagen(f);
      if (!r) toast('No pude leer esa imagen. Prueba con una foto JPG o PNG.', 'error');
      fin(r);
    });
    inp.addEventListener('cancel', () => fin(null));
    document.body.append(inp);
    inp.click();
  });
}

let qrLib = null;
export async function cargarQr() {
  if (!qrLib) {
    const [m, u] = await Promise.all([
      import('../vendor/qrcode/qrcode.mjs'),
      import('../vendor/qrcode/qrcode_UTF8.mjs'),
    ]);
    m.default.stringToBytes = u.stringToBytes; // para que tildes y ñ salgan bien
    qrLib = m.default;
  }
  return qrLib;
}

/** Dibuja el QR (nivel de corrección M) como PNG cuadrado, negro sobre blanco y con margen blanco. */
export function qrADataUrl(qrcode, text) {
  const qr = qrcode(0, 'M');
  qr.addData(text, 'Byte');
  qr.make();
  const n = qr.getModuleCount();
  const quiet = 4;
  const px = Math.max(4, Math.ceil(800 / (n + 2 * quiet)));
  const size = (n + 2 * quiet) * px;
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d');
  g.fillStyle = '#fff';
  g.fillRect(0, 0, size, size);
  g.fillStyle = '#000';
  for (let r = 0; r < n; r++) for (let q = 0; q < n; q++) if (qr.isDark(r, q)) g.fillRect((q + quiet) * px, (r + quiet) * px, px, px);
  return c.toDataURL('image/png');
}

/** Ventana para escribir el enlace o texto del QR. Devuelve { data, aspect: 1 } o null. */
export async function pedirQr() {
  let qrcode;
  try {
    qrcode = await cargarQr();
  } catch {
    toast('No pude preparar el código QR. Cierra y abre la app otra vez.', 'error');
    return null;
  }
  return new Promise((resolve) => {
    let data = null;
    let m;
    const close = (v) => { m.close(); resolve(v); };
    const inp = h('textarea', { class: 'stamp-in qr-in', rows: '3', placeholder: 'Ej.: https://www.mi-sitio.cl', 'aria-label': 'Enlace o texto', autocomplete: 'off', spellcheck: 'false' });
    const prev = h('div', { class: 'qr-prev' });
    const warn = h('p', { class: 'md-warn', hidden: true });
    const ok = h('button', { class: 'btn btn-primary btn-lg', 'data-act': 'poner-qr', disabled: true, onClick: () => data && close({ data, aspect: 1 }) }, icon('check'), 'Poner en la hoja');
    const draw = () => {
      const t = inp.value.trim();
      data = null;
      warn.hidden = true;
      if (!t) {
        prev.replaceChildren(h('p', { class: 'muted' }, 'Aquí verás el código.'));
      } else {
        try {
          data = qrADataUrl(qrcode, t);
          prev.replaceChildren(h('img', { src: data, alt: 'Vista previa del código QR' }));
        } catch {
          prev.replaceChildren();
          warn.replaceChildren(icon('aviso'), 'El texto es demasiado largo para un código QR. Acórtalo.');
          warn.hidden = false;
        }
      }
      ok.disabled = !data;
    };
    inp.addEventListener('input', draw);
    m = modal(
      h('div', { class: 'sig qr-pane' },
        h('h2', {}, 'Código QR'),
        h('p', { class: 'muted' }, 'Escribe un enlace (ej.: una página web) o un texto. Al apuntar la cámara del celular al código, se abre o se lee.'),
        inp,
        warn,
        prev,
        h('div', { class: 'result-actions' },
          h('button', { class: 'btn btn-ghost', onClick: () => close(null) }, 'Cancelar'),
          ok,
        ),
      ),
      { dismissable: true },
    );
    draw();
    setTimeout(() => inp.focus(), 50);
  });
}
