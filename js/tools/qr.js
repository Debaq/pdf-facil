// Crear QR: enlace o texto, tarjeta de presentación (contacto), WiFi, WhatsApp, ubicación, evento, correo y SMS.
// Se muestra en grande para que lo escaneen, se baja como imagen, como hoja para imprimir y recortar, como cartel
// para pegar o como tarjetas de presentación. Color y logo al centro opcionales.
// Los últimos quedan en "Mis QR" (solo en este equipo).
import { h, icon, toast, download, plural } from '../util.js';
import { modal, choice, tip } from '../ui.js';
import { cargarQr, matrix, qrCanvas, drawQrPdf, drawLogoPdf, safe, fit, wrapPdf, MM, SHEETS } from '../qrcore.js';
import { elegirImagen } from '../imagen-qr.js';

const KEY = 'pdffacil.misqr';
const MAX_SAVED = 12;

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
  ubicacion: {
    label: 'Ubicación',
    desc: 'Abre el mapa en el lugar, para llegar fácil',
    icon: 'flecha',
    fields: [{ key: 'lugar', label: 'Dirección o lugar', ph: 'Ej.: Av. Ramón Picarte 123, Valdivia', area: true }],
    encode: (f) => (f.lugar?.trim() ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(f.lugar.trim().replace(/\s+/g, ' '))}` : ''),
    title: (f) => (f.lugar || '').trim().replace(/\s+/g, ' '),
  },
  evento: {
    label: 'Evento',
    desc: 'Al escanearlo, el celular ofrece agregarlo al calendario',
    icon: 'calendario',
    fields: [
      { key: 'titulo', label: 'Nombre del evento', ph: 'Ej.: Reunión de apoderados' },
      { key: 'fecha', label: 'Fecha', type: 'date' },
      { key: 'desde', label: 'Hora de inicio (opcional)', type: 'time' },
      { key: 'hasta', label: 'Hora de término (opcional)', type: 'time' },
      { key: 'lugar', label: 'Lugar (opcional)', ph: 'Ej.: Sala 3, Edificio Central' },
      { key: 'detalle', label: 'Detalle (opcional)', ph: '', area: true },
    ],
    encode: (f) => {
      if (!f.titulo?.trim() || !/^\d{4}-\d{2}-\d{2}$/.test(f.fecha || '')) return '';
      const e = (x) => String(x || '').trim().replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/([,;])/g, '\\$1');
      const d = f.fecha.replace(/-/g, '');
      const t = (x) => x.replace(':', '') + '00';
      const lines = ['BEGIN:VEVENT', `SUMMARY:${e(f.titulo)}`];
      if (f.desde) {
        lines.push(`DTSTART:${d}T${t(f.desde)}`);
        let end = f.hasta && f.hasta > f.desde ? f.hasta : null;
        if (!end) {
          // Sin hora de término: una hora después (sin pasar de medianoche)
          const [hh, mm] = f.desde.split(':').map(Number);
          end = `${String(Math.min(23, hh + 1)).padStart(2, '0')}:${hh >= 23 ? '59' : String(mm).padStart(2, '0')}`;
        }
        lines.push(`DTEND:${d}T${t(end)}`);
      } else {
        const next = new Date(`${f.fecha}T12:00:00`);
        next.setDate(next.getDate() + 1);
        lines.push(`DTSTART;VALUE=DATE:${d}`, `DTEND;VALUE=DATE:${next.toISOString().slice(0, 10).replace(/-/g, '')}`);
      }
      if (f.lugar?.trim()) lines.push(`LOCATION:${e(f.lugar)}`);
      if (f.detalle?.trim()) lines.push(`DESCRIPTION:${e(f.detalle)}`);
      lines.push('END:VEVENT');
      return lines.join('\n');
    },
    title: (f) => (f.titulo || '').trim(),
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

// Colores del código (todos oscuros, para que se lea bien sobre blanco)
const QR_COLORS = {
  negro: { label: 'Negro', hex: '#000000', rgb: [0, 0, 0] },
  azul: { label: 'Azul', hex: '#1a3fa8', rgb: [0.102, 0.247, 0.659] },
  verde: { label: 'Verde', hex: '#0f6e3a', rgb: [0.059, 0.431, 0.227] },
  rojo: { label: 'Rojo', hex: '#b3261e', rgb: [0.702, 0.149, 0.118] },
  morado: { label: 'Morado', hex: '#5b2a86', rgb: [0.357, 0.165, 0.525] },
};
const pdfColor = (c) => PDFLib.rgb(...QR_COLORS[c].rgb);

// Título e instrucción por defecto del cartel
const CARTEL = {
  texto: ['Escanea aquí', 'Apunta la cámara de tu celular al código'],
  contacto: ['Guarda mi contacto', 'Apunta la cámara de tu celular al código'],
  wifi: ['WiFi para visitas', 'Apunta la cámara de tu celular al código para conectarte'],
  whatsapp: ['Escríbenos por WhatsApp', 'Apunta la cámara de tu celular al código'],
  ubicacion: ['¿Cómo llegar?', 'Apunta la cámara de tu celular al código para abrir el mapa'],
  evento: ['', 'Apunta la cámara de tu celular para agregarlo a tu calendario'],
  correo: ['Escríbenos', 'Apunta la cámara de tu celular al código'],
  sms: ['Envíanos un mensaje', 'Apunta la cámara de tu celular al código'],
};

/** Datos que se escriben bajo el código en el cartel. */
function detailLines(type, f, showKey) {
  const t = (x) => (x || '').trim();
  switch (type) {
    case 'wifi':
      return [t(f.red) && `Red: ${t(f.red)}`, showKey && t(f.clave) && `Clave: ${t(f.clave)}`].filter(Boolean);
    case 'evento': {
      if (!f.fecha) return [];
      let d = new Intl.DateTimeFormat('es-CL', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }).format(new Date(`${f.fecha}T12:00:00`));
      d = d.charAt(0).toUpperCase() + d.slice(1);
      if (f.desde) d += f.hasta ? `, de ${f.desde} a ${f.hasta}` : `, ${f.desde} h`;
      return [d, t(f.lugar)].filter(Boolean);
    }
    case 'ubicacion':
      return [t(f.lugar).replace(/\s+/g, ' ')];
    case 'contacto':
      return [[t(f.nombre), t(f.apellidos)].filter(Boolean).join(' '), t(f.telefono), t(f.correo)].filter(Boolean);
    case 'whatsapp':
    case 'sms':
      return [t(f.telefono)].filter(Boolean);
    case 'correo':
      return [t(f.para)].filter(Boolean);
    default:
      return t(f.texto).length <= 70 ? [t(f.texto)] : [];
  }
}

/** Incrusta el logo (si hay) en el PDF. */
const embedLogo = async (doc, st) => (st.logo ? (st.logo.data.startsWith('data:image/jpeg') ? doc.embedJpg(st.logo.data) : doc.embedPng(st.logo.data)) : null);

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
function remember(type, fields, label, color) {
  const key = JSON.stringify([type, fields]);
  const list = loadSaved().filter((x) => JSON.stringify([x.type, x.fields]) !== key);
  list.unshift({ id: Date.now().toString(36), type, fields, label, color, t: Date.now() });
  writeSaved(list.slice(0, MAX_SAVED));
}

// ---------- Dibujo ----------
const GRIDS = { 1: [1, 1], 6: [2, 3], 12: [3, 4], 24: [4, 6] };

async function sheetPdf(mat, label, per, paper, st) {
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
  const logo = await embedLogo(doc, st);
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const x0 = margin + c * cw;
      const y0 = H - margin - (r + 1) * ch;
      const qx = x0 + (cw - size) / 2;
      const qy = y0 + labelH + (ch - labelH - size) / 2;
      drawQrPdf(page, mat, qx, qy, size, pdfColor(st.color));
      if (logo) drawLogoPdf(page, logo, qx, qy, size);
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

/**
 * Hoja de 10 tarjetas de presentación (85 × 55 mm).
 * Una cara: datos a la izquierda y QR a la derecha. Dos caras: página 1 con los datos (y el logo),
 * página 2 con el QR grande, en espejo para imprimir por los dos lados (dar vuelta por el borde largo).
 * st.design: 'simple' | 'color' (franja y nombre del color elegido).
 */
async function cardsPdf(mat, lines, paper, st) {
  const doc = await PDFLib.PDFDocument.create();
  const bold = await doc.embedFont(PDFLib.StandardFonts.HelveticaBold);
  const reg = await doc.embedFont(PDFLib.StandardFonts.Helvetica);
  const logo = await embedLogo(doc, st);
  const [W, H] = SHEETS[paper];
  const cw = 85 * MM;
  const ch = 55 * MM;
  const cols = 2;
  const rows = 5;
  const mx = (W - cols * cw) / 2;
  const my = (H - rows * ch) / 2;
  const gray = PDFLib.rgb(0.75, 0.75, 0.75);
  const ink = PDFLib.rgb(0.1, 0.1, 0.1);
  const soft = PDFLib.rgb(0.35, 0.35, 0.35);
  const accent = st.design === 'color' ? pdfColor(st.color === 'negro' ? 'azul' : st.color) : ink;
  const qrCol = pdfColor(st.color);
  const pad = 5 * MM;
  const two = st.sides === '2';
  const cell = (page, fn, mirror = false) => {
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const cc = mirror ? cols - 1 - c : c;
        const x0 = mx + cc * cw;
        const y0 = H - my - (r + 1) * ch;
        page.drawRectangle({ x: x0, y: y0, width: cw, height: ch, borderColor: gray, borderWidth: 0.4, borderDashArray: [3, 3] });
        fn(x0, y0);
      }
    }
  };
  const writeLines = (page, x0, y0, tw, top) => {
    let y = top;
    lines.forEach((l, i) => {
      const f = i === 0 ? bold : reg;
      let s = i === 0 ? (two ? 13 : 11) : i <= 2 ? 8.5 : 7.5;
      const raw = safe(f, l);
      // El nombre se achica hasta 7 pt para que quepa entero; recién ahí se corta con "…".
      if (i === 0) while (s > 7 && f.widthOfTextAtSize(raw, s) > tw) s -= 0.5;
      const t = fit(f, raw, s, tw);
      page.drawText(t, { x: x0, y, size: s, font: f, color: i === 0 ? accent : soft });
      y -= i === 0 ? s + 5 : 11;
    });
  };
  const band = (page, x0, y0) => st.design === 'color' && page.drawRectangle({ x: x0, y: y0, width: 2.5 * MM, height: ch, color: accent });
  const logoAt = (page, x, yTop, maxW, maxH) => {
    const k = Math.min(maxW / logo.width, maxH / logo.height);
    page.drawImage(logo, { x, y: yTop - logo.height * k, width: logo.width * k, height: logo.height * k });
    return logo.height * k;
  };

  const front = doc.addPage([W, H]);
  if (!two) {
    const qs = 32 * MM; // 3,2 cm: se escanea bien y deja espacio para los datos
    cell(front, (x0, y0) => {
      band(front, x0, y0);
      const lx = x0 + pad + (st.design === 'color' ? 2 * MM : 0);
      drawQrPdf(front, mat, x0 + cw - pad - qs, y0 + (ch - qs) / 2, qs, qrCol);
      let top = y0 + ch - pad;
      if (logo) top -= logoAt(front, lx, top, 22 * MM, 9 * MM) + 2.5 * MM;
      writeLines(front, lx, y0, x0 + cw - qs - 2 * pad - lx, top - 10);
    });
  } else {
    cell(front, (x0, y0) => {
      band(front, x0, y0);
      const lx = x0 + pad + (st.design === 'color' ? 2.5 * MM : 0);
      let top = y0 + ch - pad - 2;
      if (logo) top -= logoAt(front, lx, top, 30 * MM, 12 * MM) + 3 * MM;
      writeLines(front, lx, y0, x0 + cw - pad - lx, top - 12);
    });
    const back = doc.addPage([W, H]);
    const qs = 36 * MM;
    const note = 'Escanea para guardar mi contacto';
    cell(
      back,
      (x0, y0) => {
        const qx = x0 + (cw - qs) / 2;
        const qy = y0 + ch - pad - qs + 1 * MM;
        drawQrPdf(back, mat, qx, qy, qs, qrCol);
        if (logo) drawLogoPdf(back, logo, qx, qy, qs);
        back.drawText(note, { x: x0 + (cw - reg.widthOfTextAtSize(note, 7.5)) / 2, y: y0 + 3 * MM, size: 7.5, font: reg, color: soft });
      },
      true,
    );
  }
  doc.setTitle(lines[0] || 'Tarjetas de presentación');
  doc.setProducer('PDF Fácil');
  doc.setCreator('PDF Fácil');
  return doc.save();
}

/** Cartel A4/Carta para pegar: título grande, instrucción, el QR al centro y los datos debajo. */
async function cartelPdf(mat, paper, st, title, instr, details) {
  const doc = await PDFLib.PDFDocument.create();
  const bold = await doc.embedFont(PDFLib.StandardFonts.HelveticaBold);
  const reg = await doc.embedFont(PDFLib.StandardFonts.Helvetica);
  const logo = await embedLogo(doc, st);
  const [W, H] = SHEETS[paper];
  const page = doc.addPage([W, H]);
  const m = 18 * MM;
  const maxW = W - 2 * m;
  const ink = PDFLib.rgb(0.1, 0.1, 0.1);
  const soft = PDFLib.rgb(0.35, 0.35, 0.35);
  const accent = pdfColor(st.color);
  // Franja de color arriba y abajo
  page.drawRectangle({ x: 0, y: H - 9 * MM, width: W, height: 9 * MM, color: accent });
  page.drawRectangle({ x: 0, y: 0, width: W, height: 6 * MM, color: accent });
  let y = H - 9 * MM - 14 * MM;
  // Título: lo más grande que quepa en 2 líneas
  const t = safe(bold, title.trim());
  if (t) {
    let size = 54;
    let lines = wrapPdf(bold, t, size, maxW);
    while (size > 22 && (lines.length > 2 || lines.some((l) => bold.widthOfTextAtSize(l, size) > maxW))) {
      size -= 2;
      lines = wrapPdf(bold, t, size, maxW);
    }
    for (const l of lines.slice(0, 2)) {
      const tl = fit(bold, l, size, maxW);
      y -= size * 0.8;
      page.drawText(tl, { x: (W - bold.widthOfTextAtSize(tl, size)) / 2, y, size, font: bold, color: ink });
      y -= size * 0.35;
    }
    y -= 6 * MM;
  }
  if (instr.trim()) {
    const size = 15;
    for (const l of wrapPdf(reg, safe(reg, instr.trim()), size, maxW).slice(0, 2)) {
      y -= size;
      page.drawText(l, { x: (W - reg.widthOfTextAtSize(l, size)) / 2, y, size, font: reg, color: soft });
      y -= 5;
    }
    y -= 8 * MM;
  }
  // Datos abajo (de abajo hacia arriba) y el QR en el espacio que queda
  const ds = 17;
  const dl = details.map((d) => fit(reg, safe(reg, d), ds, maxW));
  const bottom = 6 * MM + 14 * MM + dl.length * (ds + 8);
  const qs = Math.min(maxW * 0.78, y - bottom - 6 * MM);
  const qx = (W - qs) / 2;
  const qy = y - qs;
  drawQrPdf(page, mat, qx, qy, qs, accent);
  if (logo) drawLogoPdf(page, logo, qx, qy, qs);
  let dy = qy - 10 * MM;
  dl.forEach((d, i) => {
    const f = i === 0 && details.length > 1 ? bold : reg;
    const tl = fit(f, safe(f, details[i]), ds, maxW);
    dy -= ds;
    page.drawText(tl, { x: (W - f.widthOfTextAtSize(tl, ds)) / 2, y: dy, size: ds, font: f, color: ink });
    dy -= 8;
  });
  doc.setTitle(title || 'Cartel con QR');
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
    let out = 'pantalla'; // 'pantalla' | 'imagen' | 'hoja' | 'cartel' | 'tarjetas'
    let per = '12';
    let paper = 'a4';
    let mat = null;
    // Estilo: color del código y logo al centro ({ data, aspect, img }); diseño y caras de las tarjetas
    const st = { color: 'negro', logo: null, design: 'color', sides: '1' };
    let cartelTitle = null; // null = el de por defecto según el tipo
    let cartelInstr = null;
    let showKey = true;
    const qrOpts = (size) => ({ color: QR_COLORS[st.color].hex, logo: st.logo?.img || null, size });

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
                h('button', { class: 'qrt-saved-pick', onClick: () => open(s.type, s.fields, s.label, s.color) }, icon(TYPES[s.type].icon), h('span', {}, h('strong', {}, s.label || TYPES[s.type].title(s.fields) || TYPES[s.type].label), h('small', {}, TYPES[s.type].label))),
                h('button', { class: 'btn btn-ghost btn-sm', title: 'Mostrar en pantalla', 'aria-label': 'Mostrar en pantalla', onClick: async () => { await ready; const t = TYPES[s.type].encode(s.fields); if (lib && t) showBig(matrix(lib, t), s.label || TYPES[s.type].title(s.fields), { color: QR_COLORS[s.color || 'negro'].hex }); } }, icon('ojo')),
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

    function open(k, f, l, color) {
      type = k;
      fields = { ...f };
      label = l || '';
      labelTouched = !!l;
      cartelTitle = cartelInstr = null;
      if (color && QR_COLORS[color]) st.color = color;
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
          // Con logo encima se usa la corrección más alta ('H'): el código se sigue leyendo aunque el logo tape una parte.
          mat = matrix(lib, text, st.logo ? 'H' : 'M');
          prev.replaceChildren(h('img', { src: qrCanvas(mat, label, 600, qrOpts()).toDataURL('image/png'), alt: 'Vista previa del código QR' }));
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
        { value: 'cartel', label: 'Cartel para pegar', desc: 'Una hoja con título grande, el código y los datos' },
        { value: 'hoja', label: 'Hoja para imprimir', desc: 'Varios códigos iguales para recortar' },
        type === 'contacto' && { value: 'tarjetas', label: 'Tarjetas de presentación', desc: '10 tarjetas de 8,5 × 5,5 cm por hoja, con tus datos y el código' },
      ].filter(Boolean);
      const outPick = choice(outs, out, (v) => { out = v; drawForm(); }, { className: 'vertical size-choice' });
      const [defTitle, defInstr] = CARTEL[type];
      const titleIn = h('input', { type: 'text', class: 'stamp-in', placeholder: 'Ej.: WiFi para visitas', value: cartelTitle ?? (defTitle || t.title(fields)) });
      titleIn.addEventListener('input', () => (cartelTitle = titleIn.value));
      const instrIn = h('input', { type: 'text', class: 'stamp-in', value: cartelInstr ?? defInstr });
      instrIn.addEventListener('input', () => (cartelInstr = instrIn.value));
      const keyChk = h('input', { type: 'checkbox', checked: showKey });
      keyChk.addEventListener('change', () => (showKey = keyChk.checked));
      const paperPick = h('div', { class: 'option-group' }, h('h3', {}, 'Papel'), choice([{ value: 'a4', label: 'A4' }, { value: 'carta', label: 'Carta' }], paper, (v) => (paper = v), { className: 'compact' }));
      const sheetOpts =
        out === 'hoja'
          ? h('div', { class: 'qrt-sheet' }, h('div', { class: 'option-group' }, h('h3', {}, '¿Cuántos por hoja?'), choice([{ value: '1', label: '1 grande' }, { value: '6', label: '6' }, { value: '12', label: '12' }, { value: '24', label: '24' }], per, (v) => (per = v), { className: 'compact' })), paperPick)
          : out === 'cartel'
            ? h('div', { class: 'qrt-sheet qrt-col' },
                h('label', { class: 'md-row' }, h('span', {}, 'Título del cartel'), titleIn),
                h('label', { class: 'md-row' }, h('span', {}, 'Instrucción'), instrIn),
                type === 'wifi' && h('label', { class: 'check-row' }, keyChk, h('span', {}, 'Escribir también la clave en el cartel')),
                paperPick)
            : out === 'tarjetas'
              ? h('div', { class: 'qrt-sheet qrt-col' },
                  h('div', { class: 'option-group' }, h('h3', {}, 'Diseño'), choice([{ value: 'color', label: 'Con color' }, { value: 'simple', label: 'Simple' }], st.design, (v) => (st.design = v), { className: 'compact' })),
                  h('div', { class: 'option-group' }, h('h3', {}, 'Caras'), choice([{ value: '1', label: 'Una cara', desc: 'Datos y código juntos' }, { value: '2', label: 'Dos caras', desc: 'Datos adelante, código atrás' }], st.sides, (v) => { st.sides = v; drawForm(); }, { className: 'compact' })),
                  st.sides === '2' && h('p', { class: 'muted small' }, 'Imprime por los dos lados, dando vuelta la hoja por el borde largo.'),
                  paperPick)
              : null;
      // Estilo: color y logo
      const logoBtns = st.logo
        ? [h('img', { src: st.logo.data, alt: 'Logo', class: 'qrt-logo-mini' }), h('button', { class: 'btn btn-ghost btn-sm', onClick: () => { st.logo = null; drawForm(); } }, icon('cerrar'), 'Quitar logo')]
        : [h('button', { class: 'btn btn-soft btn-sm', onClick: pickLogo }, icon('imagen'), 'Poner un logo al centro')];
      const styleBox = h(
        'div',
        { class: 'qrt-style' },
        h('div', { class: 'option-group' }, h('h3', {}, 'Color del código'),
          h('div', { class: 'qrt-colors', role: 'radiogroup' }, Object.entries(QR_COLORS).map(([k, c]) =>
            h('button', { class: `qrt-color${st.color === k ? ' on' : ''}`, style: { background: c.hex }, title: c.label, 'aria-label': c.label, 'aria-pressed': String(st.color === k), onClick: () => { st.color = k; drawForm(); } })))),
        h('div', { class: 'qrt-logo-row' }, ...logoBtns),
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
            styleBox,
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

    async function pickLogo() {
      const r = await elegirImagen();
      if (!r) return;
      const img = new Image();
      img.src = r.data;
      await img.decode();
      st.logo = { ...r, img };
      drawForm();
    }

    function setButtons() {
      if (!type) return shell.setActions();
      const lbl = { pantalla: 'Mostrar en grande', imagen: 'Descargar imagen', hoja: 'Descargar hoja (PDF)', cartel: 'Descargar cartel (PDF)', tarjetas: 'Descargar tarjetas (PDF)' }[out];
      const ic = { pantalla: 'ojo', imagen: 'descargar', hoja: 'imprimir', cartel: 'imprimir', tarjetas: 'imprimir' }[out];
      shell.setActions(h('button', { class: 'btn btn-primary btn-lg', disabled: !mat, onClick: go }, icon(ic), lbl));
    }

    async function go() {
      if (!mat) return;
      remember(type, fields, labelTouched ? label : '', st.color);
      if (out === 'pantalla') return showBig(mat, label, qrOpts());
      if (out === 'imagen') {
        const c = qrCanvas(mat, label, 1000, qrOpts());
        const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
        download(blob, `QR ${name()}.png`);
        shell.setStep(3);
        return toast('Listo: se descargó la imagen del código.', 'ok');
      }
      let bytes;
      if (out === 'hoja') bytes = await sheetPdf(mat, label, Number(per), paper, st);
      else if (out === 'cartel') {
        const [defTitle, defInstr] = CARTEL[type];
        bytes = await cartelPdf(mat, paper, st, cartelTitle ?? (defTitle || TYPES[type].title(fields)), cartelInstr ?? defInstr, detailLines(type, fields, showKey));
      } else {
        const full = [fields.nombre, fields.apellidos].map((s) => (s || '').trim()).filter(Boolean).join(' ');
        const lines = [full || fields.empresa || '', fields.cargo, full && fields.empresa, fields.telefono, fields.correo, fields.web].map((s) => (s || '').trim()).filter(Boolean);
        bytes = await cardsPdf(mat, lines, paper, st);
      }
      download(new Blob([bytes], { type: 'application/pdf' }), `${{ hoja: 'Hoja QR', cartel: 'Cartel', tarjetas: 'Tarjetas' }[out]} ${name()}.pdf`);
      shell.setStep(3);
      toast(
        out === 'hoja' ? `Listo: se descargó la hoja con ${plural(Number(per), 'código', 'códigos')}.` : out === 'cartel' ? 'Listo: se descargó el cartel.' : `Listo: se descargaron las tarjetas. Imprímelas al 100 % (sin "ajustar a la página")${st.sides === '2' ? ', por los dos lados' : ''}.`,
        'ok',
      );
    }

    /** Pantalla blanca con el código en grande, para que otro lo escanee. */
    function showBig(m, text, opts = {}) {
      const img = h('img', { src: qrCanvas(m, '', 1000, opts).toDataURL('image/png'), alt: 'Código QR' });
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
