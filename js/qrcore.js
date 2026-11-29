// Lo común para dibujar códigos QR: matriz, imagen (canvas) y dibujo vectorial en un PDF (pdf-lib).
// Lo usan "Crear QR", "Etiquetas con QR" y lo que venga. La librería (vendor/qrcode) se carga con cargarQr().
export { cargarQr } from './imagen-qr.js';

/** Puntos PDF por milímetro. */
export const MM = 72 / 25.4;
/** Tamaños de hoja en puntos [ancho, alto]. */
export const SHEETS = { a4: [595.28, 841.89], carta: [612, 792] };

/**
 * Matriz del QR (true = módulo negro). `ecc`: corrección de errores 'L' | 'M' | 'Q' | 'H'
 * ('H' aguanta un logo encima). Lanza error si el texto no cabe.
 */
export function matrix(lib, text, ecc = 'M') {
  const qr = lib(0, ecc);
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

/**
 * Canvas con el QR (margen blanco de 4 módulos) y, si hay, el texto debajo.
 * opts.color: color de los módulos (oscuro, para que se lea). opts.logo: imagen ya cargada (img o ImageBitmap)
 * que se pone al centro sobre un recuadro blanco; usar con matriz de corrección 'H'.
 */
export function qrCanvas(mat, label, size = 1000, { color = '#000', logo = null } = {}) {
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
  g.fillStyle = color;
  for (let r = 0; r < n; r++) for (let q = 0; q < n; q++) if (mat[r][q]) g.fillRect((q + quiet) * px, (r + quiet) * px, px, px);
  if (logo) {
    const box = logoBox(quiet * px, n * px);
    g.fillStyle = '#fff';
    g.beginPath();
    if (g.roundRect) g.roundRect(box.bx, box.by, box.bs, box.bs, box.bs * 0.12);
    else g.rect(box.bx, box.by, box.bs, box.bs);
    g.fill();
    const k = Math.min(box.is / logo.width, box.is / logo.height);
    const w = logo.width * k;
    const hh = logo.height * k;
    g.drawImage(logo, box.cx - w / 2, box.cy - hh / 2, w, hh);
  }
  if (lines.length) {
    g.fillStyle = '#111';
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

/** Recuadro del logo al centro del QR: fondo blanco del 26 % del lado y logo del 21 %. (x0, lado) del área de módulos. */
function logoBox(x0, side) {
  const bs = side * 0.26;
  return { bx: x0 + (side - bs) / 2, by: x0 + (side - bs) / 2, bs, is: side * 0.21, cx: x0 + side / 2, cy: x0 + side / 2 };
}

/** Pone un logo (imagen ya incrustada con pdf-lib) al centro de un QR dibujado con drawQrPdf en (x, y, size). */
export function drawLogoPdf(page, image, x, y, size) {
  const bs = size * 0.26;
  const is = size * 0.21;
  page.drawRectangle({ x: x + (size - bs) / 2, y: y + (size - bs) / 2, width: bs, height: bs, color: PDFLib.rgb(1, 1, 1) });
  const k = Math.min(is / image.width, is / image.height);
  const w = image.width * k;
  const hh = image.height * k;
  page.drawImage(image, { x: x + (size - w) / 2, y: y + (size - hh) / 2, width: w, height: hh });
}

/**
 * Dibuja el QR en una página del PDF (vectorial: nítido a cualquier tamaño). `color`: PDFLib.rgb.
 * Todo el código es UNA sola figura: si cada fila fuera un rectángulo aparte, los visores (pdf.js) dejan
 * rayitas claras entre filas y algunos lectores de QR ya no lo reconocen.
 */
export function drawQrPdf(page, mat, x, y, size, color = null) {
  const n = mat.length;
  const m = size / n;
  const f = (v) => +v.toFixed(3);
  let d = '';
  for (let r = 0; r < n; r++) {
    let c = 0;
    while (c < n) {
      if (!mat[r][c]) {
        c++;
        continue;
      }
      let e = c;
      while (e < n && mat[r][e]) e++;
      d += `M${f(c * m)} ${f(r * m)}h${f((e - c) * m)}v${f(m)}h${f(-(e - c) * m)}z`;
      c = e;
    }
  }
  // drawSvgPath: origen arriba a la izquierda (x, y + size) y el eje y hacia abajo, como en SVG.
  page.drawSvgPath(d, { x, y: y + size, color: color || PDFLib.rgb(0, 0, 0), borderWidth: 0 });
}

/** Texto que la fuente estándar del PDF puede escribir (lo demás se cambia por "?"). */
export function safe(font, s) {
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
/** Parte un texto en líneas que caben en `maxW` puntos (palabras enteras; una palabra larga se deja sola). */
export function wrapPdf(font, text, size, maxW) {
  const out = [];
  for (const para of String(text).split('\n')) {
    let line = '';
    for (const w of para.split(/\s+/).filter(Boolean)) {
      const t = line ? `${line} ${w}` : w;
      if (font.widthOfTextAtSize(t, size) <= maxW || !line) line = t;
      else {
        out.push(line);
        line = w;
      }
    }
    out.push(line);
  }
  return out;
}

/** Recorta el texto con "…" para que quepa en `maxW` puntos. */
export function fit(font, s, size, maxW) {
  if (font.widthOfTextAtSize(s, size) <= maxW) return s;
  while (s.length > 1 && font.widthOfTextAtSize(`${s}…`, size) > maxW) s = s.slice(0, -1);
  return `${s.trimEnd()}…`;
}

