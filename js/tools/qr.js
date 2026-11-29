// Crear QR: enlace o texto, tarjeta de presentación (contacto), WiFi, WhatsApp, correo y SMS.
// Se muestra en grande para que lo escaneen, se baja como imagen, como hoja para imprimir y recortar,
// o como tarjetas de presentación. Los últimos quedan en "Mis QR" (solo en este equipo).
import { h, icon, toast, download, plural } from '../util.js';
import { modal, choice, tip } from '../ui.js';
import { cargarQr } from '../imagen-qr.js';

const KEY = 'pdffacil.misqr';
const MAX_SAVED = 12;
const MM = 72 / 25.4;
const SHEETS = { a4: [595.28, 841.89], carta: [612, 792] };

// ---------- Tipos de QR ----------
const TYPES = {
  texto: {
    label: 'Enlace o texto',
    desc: 'Una página web, un mensaje, un número',
    icon: 'qr',
    fields: [{ key: 'texto', label: 'Enlace o texto', ph: 'Ej.: www.mi-sitio.cl', area: true }],
    encode: (f) => {
      const t = (f.texto || '').trim();
      // "www.algo.cl" o "algo.cl/x" sin https:// → se agrega, para que el celular lo abra como página.
      if (/^(www\.)?[\w-]+(\.[\w-]+)+(\/\S*)?$/i.test(t) && !/\s/.test(t) && !/^\d+([.,]\d+)*$/.test(t)) return `https://${t}`;
      return t;
    },
    title: (f) => (f.texto || '').trim(),
  },
  contacto: {
    label: 'Tarjeta de presentación',
    desc: 'Al escanearlo, el celular ofrece guardar el contacto',
    icon: 'formulario',
    fields: [
      { key: 'nombre', label: 'Nombre', ph: 'Ej.: María' },
      { key: 'apellidos', label: 'Apellidos', ph: 'Ej.: González Soto' },
      { key: 'cargo', label: 'Cargo o profesión', ph: 'Ej.: Tecnóloga Médica' },
      { key: 'empresa', label: 'Empresa o institución', ph: 'Ej.: Universidad Austral' },
      { key: 'telefono', label: 'Teléfono', ph: 'Ej.: +56 9 1234 5678', type: 'tel' },
      { key: 'correo', label: 'Correo', ph: 'Ej.: maria@correo.cl', type: 'email' },
      { key: 'web', label: 'Página web', ph: 'Ej.: www.mi-sitio.cl' },
      { key: 'direccion', label: 'Dirección', ph: 'Ej.: Av. Siempre Viva 123, Valdivia' },
    ],
    encode: (f) => {
      const e = (s) => String(s || '').trim().replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/([,;])/g, '\\$1');
      const full = [f.nombre, f.apellidos].map((s) => (s || '').trim()).filter(Boolean).join(' ');
      const lines = ['BEGIN:VCARD', 'VERSION:3.0', `N:${e(f.apellidos)};${e(f.nombre)};;;`, `FN:${e(full)}`];
      if (f.empresa?.trim()) lines.push(`ORG:${e(f.empresa)}`);
      if (f.cargo?.trim()) lines.push(`TITLE:${e(f.cargo)}`);
      if (f.telefono?.trim()) lines.push(`TEL;TYPE=CELL:${f.telefono.replace(/[^\d+]/g, '')}`);
      if (f.correo?.trim()) lines.push(`EMAIL:${e(f.correo)}`);
      if (f.web?.trim()) lines.push(`URL:${e(TYPES.texto.encode({ texto: f.web }))}`);
      if (f.direccion?.trim()) lines.push(`ADR;TYPE=WORK:;;${e(f.direccion)};;;;`);
      lines.push('END:VCARD');
      return full || f.telefono?.trim() || f.correo?.trim() ? lines.join('\n') : '';
    },
    title: (f) => [f.nombre, f.apellidos].map((s) => (s || '').trim()).filter(Boolean).join(' ') || f.empresa || '',
  },
  wifi: {
    label: 'WiFi',
    desc: 'Al escanearlo, el celular se conecta solo',
    icon: 'wifi',
    fields: [
      { key: 'red', label: 'Nombre de la red (WiFi)', ph: 'Ej.: Casa_5G' },
      { key: 'clave', label: 'Clave', ph: 'Déjala vacía si la red no tiene clave' },
    ],
    encode: (f) => {
      const e = (s) => String(s || '').replace(/([\\;,:"])/g, '\\$1');
      if (!f.red?.trim()) return '';
      return f.clave ? `WIFI:T:WPA;S:${e(f.red)};P:${e(f.clave)};;` : `WIFI:T:nopass;S:${e(f.red)};;`;
    },
    title: (f) => (f.red ? `WiFi: ${f.red}` : ''),
  },
  whatsapp: {
    label: 'WhatsApp',
    desc: 'Abre un chat contigo, con un mensaje listo',
    icon: 'compartir',
    fields: [
      { key: 'telefono', label: 'Número de WhatsApp', ph: 'Ej.: +56 9 1234 5678', type: 'tel' },
      { key: 'mensaje', label: 'Mensaje (opcional)', ph: 'Ej.: Hola, quiero más información', area: true },
    ],
    encode: (f) => {
      let n = (f.telefono || '').replace(/\D/g, '');
      if (!n) return '';
      if (/^9\d{8}$/.test(n)) n = `56${n}`; // celular chileno sin el +56
      return `https://wa.me/${n}${f.mensaje?.trim() ? `?text=${encodeURIComponent(f.mensaje.trim())}` : ''}`;
    },
    title: (f) => (f.telefono ? `WhatsApp ${f.telefono}` : ''),
  },
  correo: {
    label: 'Correo',
    desc: 'Abre un correo nuevo ya escrito',
    icon: 'texto',
    fields: [
      { key: 'para', label: 'Para', ph: 'Ej.: contacto@correo.cl', type: 'email' },
      { key: 'asunto', label: 'Asunto (opcional)', ph: 'Ej.: Consulta' },
      { key: 'mensaje', label: 'Mensaje (opcional)', ph: '', area: true },
    ],
    encode: (f) => {
      if (!f.para?.trim()) return '';
      const q = [f.asunto?.trim() && `subject=${encodeURIComponent(f.asunto.trim())}`, f.mensaje?.trim() && `body=${encodeURIComponent(f.mensaje.trim())}`].filter(Boolean).join('&');
      return `mailto:${f.para.trim()}${q ? `?${q}` : ''}`;
    },
    title: (f) => f.para || '',
  },
  sms: {
    label: 'Mensaje de texto (SMS)',
    desc: 'Abre un SMS ya escrito',
    icon: 'nota',
    fields: [
      { key: 'telefono', label: 'Número', ph: 'Ej.: +56 9 1234 5678', type: 'tel' },
      { key: 'mensaje', label: 'Mensaje (opcional)', ph: '', area: true },
    ],
    encode: (f) => (f.telefono?.trim() ? `SMSTO:${f.telefono.replace(/[^\d+]/g, '')}:${(f.mensaje || '').trim()}` : ''),
    title: (f) => (f.telefono ? `SMS ${f.telefono}` : ''),
  },
};

// ---------- Mis QR (en este equipo) ----------
const loadSaved = () => {
  try {
    const l = JSON.parse(localStorage.getItem(KEY) || '[]');
    return Array.isArray(l) ? l.filter((x) => x && TYPES[x.type]) : [];
  } catch {
    return [];
  }
};
const writeSaved = (l) => {
  try {
    localStorage.setItem(KEY, JSON.stringify(l));
  } catch { /* lleno o bloqueado: no se guarda */ }
};
function remember(type, fields, label) {
  const key = JSON.stringify([type, fields]);
  const list = loadSaved().filter((x) => JSON.stringify([x.type, x.fields]) !== key);
  list.unshift({ id: Date.now().toString(36), type, fields, label, t: Date.now() });
  writeSaved(list.slice(0, MAX_SAVED));
}

// ---------- Dibujo ----------
/** Matriz del QR (nivel de corrección M). Lanza error si el texto no cabe. */
function matrix(lib, text) {
  const qr = lib(0, 'M');
  qr.addData(text, 'Byte');
  qr.make();
  const n = qr.getModuleCount();
  const m = [];
  for (let r = 0; r < n; r++) {
    const row = [];
    for (let c = 0; c < n; c++) row.push(qr.isDark(r, c));
    m.push(row);
  }
  return m;
}

/** Canvas con el QR (margen blanco de 4 módulos) y, si hay, el texto debajo. */
function qrCanvas(mat, label, size = 1000) {
  const n = mat.length;
  const quiet = 4;
  const px = Math.max(2, Math.floor(size / (n + 2 * quiet)));
  const side = (n + 2 * quiet) * px;
  const fs = Math.round(side * 0.055);
  const lines = label ? wrapCanvas(label, side * 0.9, fs) : [];
  const extra = lines.length ? Math.round(lines.length * fs * 1.25 + fs * 0.6) : 0;
  const c = document.createElement('canvas');
  c.width = side;
  c.height = side + extra;
  const g = c.getContext('2d');
  g.fillStyle = '#fff';
  g.fillRect(0, 0, c.width, c.height);
  g.fillStyle = '#000';
  for (let r = 0; r < n; r++) for (let q = 0; q < n; q++) if (mat[r][q]) g.fillRect((q + quiet) * px, (r + quiet) * px, px, px);
  if (lines.length) {
    g.font = `600 ${fs}px system-ui, sans-serif`;
    g.textAlign = 'center';
    g.textBaseline = 'top';
    lines.forEach((l, i) => g.fillText(l, side / 2, side - quiet * px * 0.4 + i * fs * 1.25));
  }
  return c;
}
function wrapCanvas(text, maxW, fs) {
  const g = document.createElement('canvas').getContext('2d');
  g.font = `600 ${fs}px system-ui, sans-serif`;
  const out = [];
  let line = '';
  for (const w of text.split(/\s+/)) {
    const t = line ? `${line} ${w}` : w;
    if (g.measureText(t).width <= maxW || !line) line = t;
    else {
      out.push(line);
      line = w;
    }
  }
  if (line) out.push(line);
  return out.slice(0, 2);
}

/** Dibuja el QR en una página del PDF como rectángulos (vectorial: nítido a cualquier tamaño). */
function drawQrPdf(page, mat, x, y, size) {
  const n = mat.length;
  const m = size / n;
  const black = PDFLib.rgb(0, 0, 0);
  for (let r = 0; r < n; r++) {
    let c = 0;
    while (c < n) {
      if (!mat[r][c]) {
        c++;
        continue;
      }
      let e = c;
      while (e < n && mat[r][e]) e++;
      // +0.02 para que no queden rayitas blancas entre módulos al imprimir
      page.drawRectangle({ x: x + c * m, y: y + size - (r + 1) * m, width: (e - c) * m + 0.02, height: m + 0.02, color: black });
      c = e;
    }
  }
}

/** Texto que la fuente estándar del PDF puede escribir (lo demás se cambia por "?"). */
function safe(font, s) {
  let out = '';
  for (const ch of s) {
    try {
      font.encodeText(ch);
      out += ch;
    } catch {
      out += '?';
    }
  }
  return out;
}
/** Recorta el texto con "…" para que quepa en `maxW` puntos. */
function fit(font, s, size, maxW) {
  if (font.widthOfTextAtSize(s, size) <= maxW) return s;
  while (s.length > 1 && font.widthOfTextAtSize(`${s}…`, size) > maxW) s = s.slice(0, -1);
  return `${s.trimEnd()}…`;
}

const GRIDS = { 1: [1, 1], 6: [2, 3], 12: [3, 4], 24: [4, 6] };

async function sheetPdf(mat, label, per, paper) {
  const doc = await PDFLib.PDFDocument.create();
  const font = await doc.embedFont(PDFLib.StandardFonts.HelveticaBold);
  const [W, H] = SHEETS[paper];
  const page = doc.addPage([W, H]);
  const [cols, rows] = GRIDS[per];
  const margin = 10 * MM;
  const cw = (W - 2 * margin) / cols;
  const ch = (H - 2 * margin) / rows;
  const fs = Math.max(7, Math.min(16, cw / 14));
  const text = label ? safe(font, label) : '';
  const labelH = text ? fs * 1.8 : 0;
  const size = Math.min(cw, ch - labelH) * 0.82;
  const gray = PDFLib.rgb(0.75, 0.75, 0.75);
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const x0 = margin + c * cw;
      const y0 = H - margin - (r + 1) * ch;
      const qx = x0 + (cw - size) / 2;
      const qy = y0 + labelH + (ch - labelH - size) / 2;
      drawQrPdf(page, mat, qx, qy, size);
      if (text) {
        const t = fit(font, text, fs, cw * 0.92);
        page.drawText(t, { x: x0 + (cw - font.widthOfTextAtSize(t, fs)) / 2, y: qy - fs * 1.3, size: fs, font, color: PDFLib.rgb(0.1, 0.1, 0.1) });
      }
    }
  }
  // Líneas de corte suaves entre las celdas
  if (per > 1) {
    for (let c = 0; c <= cols; c++) page.drawLine({ start: { x: margin + c * cw, y: margin }, end: { x: margin + c * cw, y: H - margin }, thickness: 0.4, color: gray, dashArray: [3, 3] });
    for (let r = 0; r <= rows; r++) page.drawLine({ start: { x: margin, y: margin + r * ch }, end: { x: W - margin, y: margin + r * ch }, thickness: 0.4, color: gray, dashArray: [3, 3] });
  }
  doc.setTitle(label || 'Códigos QR');
  doc.setProducer('PDF Fácil');
  doc.setCreator('PDF Fácil');
  return doc.save();
}

/** Hoja de 10 tarjetas de presentación (85 × 55 mm): datos a la izquierda, QR a la derecha. */
async function cardsPdf(mat, lines, paper) {
  const doc = await PDFLib.PDFDocument.create();
  const bold = await doc.embedFont(PDFLib.StandardFonts.HelveticaBold);
  const reg = await doc.embedFont(PDFLib.StandardFonts.Helvetica);
  const [W, H] = SHEETS[paper];
  const page = doc.addPage([W, H]);
  const cw = 85 * MM;
  const ch = 55 * MM;
  const cols = 2;
  const rows = 5;
  const mx = (W - cols * cw) / 2;
  const my = (H - rows * ch) / 2;
  const gray = PDFLib.rgb(0.75, 0.75, 0.75);
  const ink = PDFLib.rgb(0.1, 0.1, 0.1);
  const soft = PDFLib.rgb(0.35, 0.35, 0.35);
  const pad = 5 * MM;
  const qs = 32 * MM; // 3,2 cm: se escanea bien y deja espacio para los datos
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const x0 = mx + c * cw;
      const y0 = H - my - (r + 1) * ch;
      page.drawRectangle({ x: x0, y: y0, width: cw, height: ch, borderColor: gray, borderWidth: 0.4, borderDashArray: [3, 3] });
      drawQrPdf(page, mat, x0 + cw - pad - qs, y0 + (ch - qs) / 2, qs);
      const tw = cw - qs - 3 * pad;
      let y = y0 + ch - pad - 11;
      lines.forEach((l, i) => {
        const f = i === 0 ? bold : reg;
        let s = i === 0 ? 11 : i <= 2 ? 8 : 7.5;
        const raw = safe(f, l);
        // El nombre se achica hasta 7 pt para que quepa entero; recién ahí se corta con "…".
        if (i === 0) while (s > 7 && f.widthOfTextAtSize(raw, s) > tw) s -= 0.5;
        const t = fit(f, raw, s, tw);
        page.drawText(t, { x: x0 + pad, y, size: s, font: f, color: i === 0 ? ink : soft });
        y -= i === 0 ? 14 : 11;
      });
    }
  }
  doc.setTitle(lines[0] || 'Tarjetas de presentación');
  doc.setProducer('PDF Fácil');
  doc.setCreator('PDF Fácil');
  return doc.save();
}

// ---------- Herramienta ----------
export default {
  id: 'qr',
  title: 'Crear QR',
  desc: 'Enlace, tarjeta de presentación, WiFi o WhatsApp',
  icon: 'qr',
  color: '#0e7490',
  accepts: 'none',

  render(shell, ctx) {
    let lib = null;
    let type = null;
    let fields = {};
    let label = '';
    let labelTouched = false;
    let out = 'pantalla'; // 'pantalla' | 'imagen' | 'hoja' | 'tarjetas'
    let per = '12';
    let paper = 'a4';
    let mat = null;

    const ready = cargarQr()
      .then((l) => (lib = l))
      .catch(() => toast('No pude preparar los códigos QR. Cierra y abre la app otra vez.', 'error'));

    const name = () => (label || TYPES[type].title(fields) || 'QR').replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 50) || 'QR';

    // ---- Paso 1: qué tipo de QR
    function drawTypes() {
      type = null;
      shell.setStep(1);
      const saved = loadSaved();
      const savedBox =
        saved.length > 0 &&
        h(
          'div',
          { class: 'qrt-saved' },
          h('h3', {}, 'Mis QR'),
          h('p', { class: 'muted small' }, 'Los últimos que creaste. Quedan solo en este equipo.'),
          h(
            'div',
            { class: 'qrt-saved-list' },
            saved.map((s) =>
              h(
                'div',
                { class: 'qrt-saved-row' },
                h('button', { class: 'qrt-saved-pick', onClick: () => open(s.type, s.fields, s.label) }, icon(TYPES[s.type].icon), h('span', {}, h('strong', {}, s.label || TYPES[s.type].title(s.fields) || TYPES[s.type].label), h('small', {}, TYPES[s.type].label))),
                h('button', { class: 'btn btn-ghost btn-sm', title: 'Mostrar en pantalla', 'aria-label': 'Mostrar en pantalla', onClick: async () => { await ready; const t = TYPES[s.type].encode(s.fields); if (lib && t) showBig(matrix(lib, t), s.label || TYPES[s.type].title(s.fields)); } }, icon('ojo')),
                h('button', { class: 'btn btn-ghost btn-sm', title: 'Quitar de la lista', 'aria-label': 'Quitar de la lista', onClick: () => { writeSaved(loadSaved().filter((x) => x.id !== s.id)); drawTypes(); } }, icon('cerrar')),
              ),
            ),
          ),
        );
      shell.main.replaceChildren(
        h(
          'section',
          { class: 'work narrow' },
          h('h3', {}, '¿Qué quieres que haga el código QR?'),
          h(
            'div',
            { class: 'qrt-grid' },
            Object.entries(TYPES).map(([k, t]) =>
              h('button', { class: 'qrt-card', 'data-tipo': k, onClick: () => open(k, {}, '') }, h('span', { class: 'qrt-icon' }, icon(t.icon)), h('span', {}, h('strong', {}, t.label), h('small', {}, t.desc))),
            ),
          ),
          savedBox,
        ),
      );
      shell.setActions();
    }

    function open(k, f, l) {
      type = k;
      fields = { ...f };
      label = l || '';
      labelTouched = !!l;
      if (type !== 'contacto' && out === 'tarjetas') out = 'pantalla';
      drawForm();
    }

    // ---- Paso 2: datos, vista previa y cómo lo quieres
    const prev = h('div', { class: 'qr-prev qrt-prev' });
    const warn = h('p', { class: 'md-warn', hidden: true });
    const labelIn = h('input', { type: 'text', class: 'stamp-in', placeholder: 'Ej.: Escanéame', 'aria-label': 'Texto debajo del código' });
    labelIn.addEventListener('input', () => {
      label = labelIn.value;
      labelTouched = true;
      update();
    });

    function update() {
      const t = TYPES[type];
      if (!labelTouched) {
        label = t.title(fields).slice(0, 60);
        labelIn.value = label;
      }
      const text = lib ? t.encode(fields) : '';
      mat = null;
      warn.hidden = true;
      if (!lib) prev.replaceChildren(h('p', { class: 'muted' }, 'Preparando…'));
      else if (!text) prev.replaceChildren(h('p', { class: 'muted' }, type === 'contacto' ? 'Escribe al menos el nombre, un teléfono o un correo.' : 'Completa los datos y aquí verás el código.'));
      else {
        try {
          mat = matrix(lib, text);
          prev.replaceChildren(h('img', { src: qrCanvas(mat, label, 600).toDataURL('image/png'), alt: 'Vista previa del código QR' }));
        } catch {
          prev.replaceChildren();
          warn.replaceChildren(icon('aviso'), 'Es demasiado texto para un código QR. Acórtalo.');
          warn.hidden = false;
        }
      }
      setButtons();
    }

    function drawForm() {
      shell.setStep(2);
      const t = TYPES[type];
      const inputs = t.fields.map((f) => {
        const inp = f.area
          ? h('textarea', { class: 'stamp-in qr-in', rows: '3', placeholder: f.ph, autocomplete: 'off', spellcheck: 'false' })
          : h('input', { type: f.type || 'text', class: 'stamp-in', placeholder: f.ph, autocomplete: 'off', inputmode: f.type === 'tel' ? 'tel' : undefined });
        inp.value = fields[f.key] || '';
        inp.addEventListener('input', () => {
          fields[f.key] = inp.value;
          update();
        });
        return h('label', { class: 'md-row' }, h('span', {}, f.label), inp);
      });
      labelIn.value = label;
      const outs = [
        { value: 'pantalla', label: 'Mostrar en grande', desc: 'Para que lo escaneen desde tu pantalla' },
        { value: 'imagen', label: 'Imagen (PNG)', desc: 'Para mandarla por WhatsApp o ponerla en un documento' },
        { value: 'hoja', label: 'Hoja para imprimir', desc: 'Varios códigos iguales para recortar' },
        type === 'contacto' && { value: 'tarjetas', label: 'Tarjetas de presentación', desc: '10 tarjetas de 8,5 × 5,5 cm por hoja, con tus datos y el código' },
      ].filter(Boolean);
      const outPick = choice(outs, out, (v) => { out = v; drawForm(); }, { className: 'vertical size-choice' });
      const sheetOpts =
        (out === 'hoja' || out === 'tarjetas') &&
        h(
          'div',
          { class: 'qrt-sheet' },
          out === 'hoja' && h('div', { class: 'option-group' }, h('h3', {}, '¿Cuántos por hoja?'), choice([{ value: '1', label: '1 grande' }, { value: '6', label: '6' }, { value: '12', label: '12' }, { value: '24', label: '24' }], per, (v) => (per = v), { className: 'compact' })),
          h('div', { class: 'option-group' }, h('h3', {}, 'Papel'), choice([{ value: 'a4', label: 'A4' }, { value: 'carta', label: 'Carta' }], paper, (v) => (paper = v), { className: 'compact' })),
        );
      shell.main.replaceChildren(
        h(
          'section',
          { class: 'work qrt-work' },
          h(
            'div',
            { class: 'qrt-form' },
            h('div', { class: 'qrt-head' }, h('span', { class: 'qrt-icon' }, icon(t.icon)), h('h3', {}, t.label), h('button', { class: 'btn btn-ghost btn-sm', onClick: drawTypes }, 'Cambiar tipo')),
            type === 'wifi' && tip('mano', 'Escribe el nombre y la clave exactamente como están (mayúsculas incluidas).'),
            ...inputs,
            h('label', { class: 'md-row' }, h('span', {}, 'Texto debajo del código (opcional)'), labelIn),
          ),
          h(
            'div',
            { class: 'qrt-side' },
            prev,
            warn,
            h('h3', {}, '¿Cómo lo quieres?'),
            outPick,
            sheetOpts,
          ),
        ),
      );
      update();
    }

    function setButtons() {
      if (!type) return shell.setActions();
      const lbl = { pantalla: 'Mostrar en grande', imagen: 'Descargar imagen', hoja: 'Descargar hoja (PDF)', tarjetas: 'Descargar tarjetas (PDF)' }[out];
      const ic = { pantalla: 'ojo', imagen: 'descargar', hoja: 'imprimir', tarjetas: 'imprimir' }[out];
      shell.setActions(h('button', { class: 'btn btn-primary btn-lg', disabled: !mat, onClick: go }, icon(ic), lbl));
    }

    async function go() {
      if (!mat) return;
      remember(type, fields, labelTouched ? label : '');
      if (out === 'pantalla') return showBig(mat, label);
      if (out === 'imagen') {
        const c = qrCanvas(mat, label, 1000);
        const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
        download(blob, `QR ${name()}.png`);
        shell.setStep(3);
        return toast('Listo: se descargó la imagen del código.', 'ok');
      }
      let bytes;
      if (out === 'hoja') bytes = await sheetPdf(mat, label, Number(per), paper);
      else {
        const full = [fields.nombre, fields.apellidos].map((s) => (s || '').trim()).filter(Boolean).join(' ');
        const lines = [full || fields.empresa || '', fields.cargo, full && fields.empresa, fields.telefono, fields.correo, fields.web].map((s) => (s || '').trim()).filter(Boolean);
        bytes = await cardsPdf(mat, lines, paper);
      }
      download(new Blob([bytes], { type: 'application/pdf' }), `${out === 'hoja' ? 'Hoja QR' : 'Tarjetas'} ${name()}.pdf`);
      shell.setStep(3);
      toast(out === 'hoja' ? `Listo: se descargó la hoja con ${plural(Number(per), 'código', 'códigos')}.` : 'Listo: se descargaron las tarjetas. Imprímelas al 100 % (sin "ajustar a la página").', 'ok');
    }

    /** Pantalla blanca con el código en grande, para que otro lo escanee. */
    function showBig(m, text) {
      const img = h('img', { src: qrCanvas(m, '', 1000).toDataURL('image/png'), alt: 'Código QR' });
      let lock = null;
      navigator.wakeLock?.request('screen').then((l) => (lock = l)).catch(() => {});
      const box = modal(
        h('div', { class: 'qrt-big' }, img, text && h('p', { class: 'qrt-big-label' }, text), h('p', { class: 'muted small' }, 'Sube el brillo de la pantalla si cuesta leerlo.'), h('button', { class: 'btn btn-soft btn-lg', onClick: () => box.close() }, 'Cerrar')),
        { className: 'qrt-big-modal' },
      );
      const obs = new MutationObserver(() => {
        if (!box.el.isConnected) {
          obs.disconnect();
          lock?.release().catch(() => {});
        }
      });
      obs.observe(document.body, { childList: true });
    }

    drawTypes();
    ready.then(() => type && update());
  },
};
