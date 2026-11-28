// Ventana para crear la firma: dibujarla con el mouse/dedo o subir una foto de ella.
import { h, icon, toast } from './util.js';
import { modal, choice } from './ui.js';

const OLD_KEY = 'pdffacil.firma'; // versión anterior: una sola firma
const KEY = 'pdffacil.firmas'; // lista de { id, data }
export const MAX_SIGNATURES = 5;
const INKS = { negro: '#1c1c1c', azul: '#1a3fa8' };

function readList() {
  try {
    const list = JSON.parse(localStorage.getItem(KEY) || 'null');
    if (Array.isArray(list)) return list.filter((x) => x && typeof x.data === 'string');
  } catch { /* se ignora */ }
  // Migra la firma única de antes para no perderla.
  try {
    const old = localStorage.getItem(OLD_KEY);
    if (old) {
      const list = [{ id: 'f' + Date.now().toString(36), data: old }];
      localStorage.setItem(KEY, JSON.stringify(list));
      localStorage.removeItem(OLD_KEY);
      return list;
    }
  } catch { /* se ignora */ }
  return [];
}
const writeList = (list) => localStorage.setItem(KEY, JSON.stringify(list));

/** Firmas guardadas en este equipo (la más nueva al final). */
export const savedSignatures = () => readList();
/** Guarda una firma. Si ya hay MAX_SIGNATURES, devuelve false y no guarda. */
export function saveSignature(data) {
  const list = readList();
  if (list.some((x) => x.data === data)) return true;
  if (list.length >= MAX_SIGNATURES) return false;
  list.push({ id: 'f' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5), data });
  try {
    writeList(list);
  } catch {
    return false;
  }
  return true;
}
export const deleteSignature = (id) => writeList(readList().filter((x) => x.id !== id));
export const forgetAllSignatures = () => {
  localStorage.removeItem(KEY);
  localStorage.removeItem(OLD_KEY);
};

/** Recorta el canvas a lo dibujado (con un margen) y devuelve un PNG transparente. */
function trimToPng(canvas) {
  const g = canvas.getContext('2d');
  const { width: w, height: hh } = canvas;
  const data = g.getImageData(0, 0, w, hh).data;
  let x0 = w, y0 = hh, x1 = -1, y1 = -1;
  for (let y = 0; y < hh; y++) {
    for (let x = 0; x < w; x++) {
      if (data[(y * w + x) * 4 + 3] > 10) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
    }
  }
  if (x1 < 0) return null;
  const pad = 6;
  x0 = Math.max(0, x0 - pad); y0 = Math.max(0, y0 - pad);
  x1 = Math.min(w - 1, x1 + pad); y1 = Math.min(hh - 1, y1 + pad);
  const out = document.createElement('canvas');
  out.width = x1 - x0 + 1;
  out.height = y1 - y0 + 1;
  out.getContext('2d').drawImage(canvas, x0, y0, out.width, out.height, 0, 0, out.width, out.height);
  return out.toDataURL('image/png');
}

/** Foto de una firma en papel: lo claro se vuelve transparente y la tinta toma el color elegido. */
async function photoToSignature(file, ink) {
  const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
  const k = Math.min(1, 1400 / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas');
  c.width = Math.round(bmp.width * k);
  c.height = Math.round(bmp.height * k);
  const g = c.getContext('2d');
  g.drawImage(bmp, 0, 0, c.width, c.height);
  const img = g.getImageData(0, 0, c.width, c.height);
  const d = img.data;
  // Umbral según el brillo promedio (el papel suele ser lo más común).
  let sum = 0;
  for (let i = 0; i < d.length; i += 4) sum += 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
  const thr = (sum / (d.length / 4)) * 0.72;
  const [r, gg, b] = [1, 3, 5].map((o) => parseInt(INKS[ink].slice(o, o + 2), 16));
  for (let i = 0; i < d.length; i += 4) {
    const lum = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
    const a = lum < thr ? Math.min(255, (thr - lum) * 4 + 120) : 0;
    d[i] = r; d[i + 1] = gg; d[i + 2] = b; d[i + 3] = a;
  }
  g.putImageData(img, 0, 0);
  return trimToPng(c);
}

/** Abre la ventana. Resuelve con un dataURL PNG o null si se cancela. */
export function askSignature() {
  return new Promise((resolve) => {
    let ink = 'negro';
    let mode = 'dibujar';
    let done = false;
    const finish = (val) => {
      if (done) return;
      done = true;
      m.close();
      resolve(val);
    };

    // En celular (o pantalla baja) la ventana ocupa toda la pantalla y el recuadro de firma usa todo el espacio libre.
    const full = matchMedia('(max-width: 760px), (max-height: 560px)').matches;

    // --- Dibujar
    const canvas = h('canvas', { class: 'sig-canvas', width: 1400, height: 480 });
    const g = canvas.getContext('2d');
    // Pantalla completa: el canvas toma la forma del recuadro (si no, el trazo se vería estirado).
    // Al girar el teléfono se rehace, conservando lo ya dibujado.
    const fitCanvas = () => {
      const r = canvas.getBoundingClientRect();
      if (r.width < 50 || r.height < 50) return;
      const k = 3; // 3 px del canvas por px de pantalla: firma nítida (el trazo se engruesa igual, ver lineK)
      const w = Math.round(r.width * k);
      const hh = Math.round(r.height * k);
      if (Math.abs(w - canvas.width) < 2 && Math.abs(hh - canvas.height) < 2) return;
      let old = null;
      if (!empty) {
        old = document.createElement('canvas');
        old.width = canvas.width;
        old.height = canvas.height;
        old.getContext('2d').drawImage(canvas, 0, 0);
      }
      canvas.width = w;
      canvas.height = hh;
      if (old) {
        const f = Math.min(w / old.width, hh / old.height);
        g.drawImage(old, (w - old.width * f) / 2, (hh - old.height * f) / 2, old.width * f, old.height * f);
      }
    };
    let drawing = false, last = null, empty = true;
    // El grosor del trazo se pensó para el canvas de 1400 px mostrado a ~700 px (2 px por px de pantalla).
    const lineK = () => canvas.width / (canvas.clientWidth || canvas.width / 2) / 2;
    const pos = (e) => {
      const r = canvas.getBoundingClientRect();
      return { x: ((e.clientX - r.left) / r.width) * canvas.width, y: ((e.clientY - r.top) / r.height) * canvas.height };
    };
    canvas.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      canvas.setPointerCapture(e.pointerId);
      drawing = true;
      last = pos(e);
      g.beginPath();
      g.arc(last.x, last.y, 2.5 * lineK(), 0, Math.PI * 2);
      g.fillStyle = INKS[ink];
      g.fill();
      empty = false;
      hint.hidden = true;
    });
    canvas.addEventListener('pointermove', (e) => {
      if (!drawing) return;
      const p = pos(e);
      g.strokeStyle = INKS[ink];
      g.lineWidth = (e.pressure && e.pointerType === 'pen' ? 3 + e.pressure * 6 : 5.5) * lineK();
      g.lineCap = 'round';
      g.lineJoin = 'round';
      g.beginPath();
      g.moveTo(last.x, last.y);
      g.lineTo(p.x, p.y);
      g.stroke();
      last = p;
    });
    const stop = () => (drawing = false);
    canvas.addEventListener('pointerup', stop);
    canvas.addEventListener('pointercancel', stop);
    const hint = h('p', { class: 'sig-hint' }, full ? 'Firma aquí con el dedo' : 'Firma aquí con el mouse o con el dedo');
    const clear = () => {
      g.clearRect(0, 0, canvas.width, canvas.height);
      empty = true;
      hint.hidden = false;
    };
    const drawPane = h(
      'div',
      { class: 'sig-pane' },
      h('div', { class: 'sig-box' }, canvas, hint, h('span', { class: 'sig-line' })),
      h('button', { class: 'btn btn-ghost', onClick: clear }, icon('borrar'), 'Borrar y empezar de nuevo'),
    );
    const rotateTip = full && h('p', { class: 'sig-rotate muted small' }, 'Consejo: gira el teléfono para tener más espacio.');

    // --- Subir foto
    let photoData = null;
    const preview = h('div', { class: 'sig-photo-preview' }, h('p', { class: 'muted' }, 'Saca una foto a tu firma en un papel blanco y elígela aquí.'));
    const input = h('input', { type: 'file', accept: 'image/*', hidden: true });
    let photoFile = null;
    const processPhoto = async () => {
      if (!photoFile) return;
      try {
        photoData = await photoToSignature(photoFile, ink);
        preview.replaceChildren(photoData ? h('img', { src: photoData, alt: 'Firma' }) : h('p', {}, 'No encontré una firma en esa foto. Prueba con más luz.'));
      } catch {
        preview.replaceChildren(h('p', {}, 'No se pudo leer esa imagen.'));
      }
    };
    input.addEventListener('change', () => {
      photoFile = input.files[0];
      input.value = '';
      processPhoto();
    });
    const photoPane = h('div', { class: 'sig-pane', hidden: true }, preview, h('button', { class: 'btn btn-soft', onClick: () => input.click() }, icon('subir'), 'Elegir foto de mi firma'), input);

    const tabs = choice(
      [
        { value: 'dibujar', label: 'Dibujarla' },
        { value: 'foto', label: 'Subir una foto' },
      ],
      mode,
      (v) => {
        mode = v;
        drawPane.hidden = v !== 'dibujar';
        photoPane.hidden = v !== 'foto';
      },
      { className: 'tabs' },
    );
    const inks = choice(
      [
        { value: 'negro', label: 'Negro' },
        { value: 'azul', label: 'Azul' },
      ],
      ink,
      (v) => {
        ink = v;
        canvas.style.setProperty('--ink', INKS[v]);
        processPhoto();
      },
      { className: 'inks' },
    );
    const remember = h('input', { type: 'checkbox' });

    const m = modal(
      h(
        'div',
        { class: 'sig' },
        h('h2', {}, 'Tu firma'),
        tabs,
        rotateTip,
        drawPane,
        photoPane,
        h('div', { class: 'sig-row' }, h('span', { class: 'muted' }, 'Color:'), inks),
        h('label', { class: 'check-row' }, remember, h('span', {}, 'Guardar esta firma en este equipo (no se envía a ningún lado)')),
        h(
          'div',
          { class: 'result-actions' },
          h('button', { class: 'btn btn-ghost', onClick: () => finish(null) }, 'Cancelar'),
          h(
            'button',
            {
              class: 'btn btn-primary btn-lg',
              onClick: () => {
                const data = mode === 'dibujar' ? (empty ? null : trimToPng(canvas)) : photoData;
                if (!data) return toast(mode === 'dibujar' ? 'Primero dibuja tu firma en el recuadro.' : 'Primero elige una foto de tu firma.', 'error');
                if (remember.checked && !saveSignature(data)) toast(`Ya tienes ${MAX_SIGNATURES} firmas guardadas. Borra una para guardar esta.`, 'error');
                finish(data);
              },
            },
            icon('check'),
            'Usar esta firma',
          ),
        ),
      ),
      { className: full ? 'modal-wide sig-full' : 'modal-wide' },
    );
    let ro = null;
    if (full) {
      ro = new ResizeObserver(() => fitCanvas());
      ro.observe(canvas);
    }
    // Cerrar con Escape o clic afuera también cuenta como cancelar.
    const obs = new MutationObserver(() => {
      if (!m.el.isConnected) {
        obs.disconnect();
        ro?.disconnect();
        if (!done) {
          done = true;
          resolve(null);
        }
      }
    });
    obs.observe(document.body, { childList: true });
  });
}
