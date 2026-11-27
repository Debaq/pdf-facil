// Motor del escáner: detectar la hoja en una foto, enderezarla (perspectiva) y limpiarla.
// Todo en JavaScript puro, sin librerías: la foto no sale del equipo.

/** Carga una foto (respetando la orientación del celular) en un canvas de lado máximo `maxSide`. */
export async function loadPhoto(file, maxSide = 3000) {
  let bmp;
  try {
    bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    throw new Error('foto');
  }
  const k = Math.min(1, maxSide / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas');
  c.width = Math.round(bmp.width * k);
  c.height = Math.round(bmp.height * k);
  c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
  bmp.close?.();
  return c;
}

function grayOf(canvas, maxSide) {
  const k = Math.min(1, maxSide / Math.max(canvas.width, canvas.height));
  const w = Math.max(1, Math.round(canvas.width * k));
  const h = Math.max(1, Math.round(canvas.height * k));
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const g = c.getContext('2d', { willReadFrequently: true });
  g.drawImage(canvas, 0, 0, w, h);
  const d = g.getImageData(0, 0, w, h).data;
  const gray = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) gray[i] = 0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2];
  return { gray, rgba: d, w, h, k };
}

/**
 * Qué tan distinto es cada píxel del color de la mesa (medido en el borde de la foto).
 * Sirve para no perder partes oscuras o de color de la hoja (por ejemplo, la franja de una cédula).
 */
function differsFromTable(rgba, w, h) {
  const B = Math.max(2, Math.round(Math.min(w, h) * 0.02));
  const rs = [], gs = [], bs = [];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (x >= B && y >= B && x < w - B && y < h - B) continue;
      const i = (y * w + x) * 4;
      rs.push(rgba[i]); gs.push(rgba[i + 1]); bs.push(rgba[i + 2]);
    }
  }
  const med = (a) => a.sort((p, q) => p - q)[a.length >> 1];
  const mr = med(rs), mg = med(gs), mb = med(bs);
  const dist = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) {
    const j = i * 4;
    dist[i] = Math.hypot(rgba[j] - mr, rgba[j + 1] - mg, rgba[j + 2] - mb);
  }
  const blurred = boxBlur(dist, w, h, 2);
  // Cuánto varía la mesa misma (en el borde): el umbral queda por encima de eso
  const border = [];
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (x < B || y < B || x >= w - B || y >= h - B) border.push(blurred[y * w + x]);
  border.sort((p, q) => p - q);
  const thr = Math.max(45, border[(border.length * 0.95) | 0] * 1.6);
  return { dist: blurred, thr };
}

function boxBlur(src, w, h, r) {
  const tmp = new Float32Array(w * h);
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    let acc = 0;
    for (let x = -r; x <= r; x++) acc += src[y * w + Math.min(w - 1, Math.max(0, x))];
    for (let x = 0; x < w; x++) {
      tmp[y * w + x] = acc / (2 * r + 1);
      acc += src[y * w + Math.min(w - 1, x + r + 1)] - src[y * w + Math.max(0, x - r)];
    }
  }
  for (let x = 0; x < w; x++) {
    let acc = 0;
    for (let y = -r; y <= r; y++) acc += tmp[Math.min(h - 1, Math.max(0, y)) * w + x];
    for (let y = 0; y < h; y++) {
      out[y * w + x] = acc / (2 * r + 1);
      acc += tmp[Math.min(h - 1, y + r + 1) * w + x] - tmp[Math.max(0, y - r) * w + x];
    }
  }
  return out;
}

function otsu(gray) {
  const hist = new Uint32Array(256);
  for (const v of gray) hist[Math.min(255, Math.max(0, v | 0))]++;
  const total = gray.length;
  let sum = 0;
  for (let i = 0; i < 256; i++) sum += i * hist[i];
  let sumB = 0, wB = 0, best = 0, t = 128;
  for (let i = 0; i < 256; i++) {
    wB += hist[i];
    if (!wB) continue;
    const wF = total - wB;
    if (!wF) break;
    sumB += i * hist[i];
    const mB = sumB / wB;
    const mF = (sum - sumB) / wF;
    const between = wB * wF * (mB - mF) ** 2;
    if (between > best) {
      best = between;
      t = i;
    }
  }
  return t;
}

/**
 * Busca la hoja (lo claro más grande) y devuelve sus 4 esquinas normalizadas (0..1):
 * [arriba-izq, arriba-der, abajo-der, abajo-izq]. Si no la encuentra, devuelve casi toda la foto.
 */
export function detectQuad(canvas) {
  const { gray, rgba, w, h } = grayOf(canvas, 420);
  const blur = boxBlur(gray, w, h, 2);
  const t = otsu(blur);
  // Primero: claro O de otro color que la mesa. Si eso no da una hoja razonable, solo lo claro.
  const diff = differsFromTable(rgba, w, h);
  const both = new Uint8Array(w * h);
  const bright = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) {
    bright[i] = blur[i] > t ? 1 : 0;
    both[i] = bright[i] || diff.dist[i] > diff.thr ? 1 : 0;
  }
  return findSheet(both, w, h) || findSheet(bright, w, h) || defaultQuad();
}

/** Componente conexa más grande de `fg` → 4 esquinas normalizadas, o null si no parece una hoja. */
function findSheet(fg, w, h) {
  // Componente conexa clara más grande (que no sea solo el borde de la foto)
  const label = new Int32Array(w * h).fill(-1);
  const stack = new Int32Array(w * h);
  let bestId = -1, bestSize = 0, bestTouches = 0;
  let id = 0;
  for (let i = 0; i < w * h; i++) {
    if (label[i] !== -1 || !fg[i]) continue;
    let sp = 0, size = 0, touches = 0;
    stack[sp++] = i;
    label[i] = id;
    while (sp) {
      const p = stack[--sp];
      size++;
      const x = p % w, y = (p / w) | 0;
      if (x === 0 || y === 0 || x === w - 1 || y === h - 1) touches++;
      if (x > 0 && label[p - 1] === -1 && fg[p - 1]) { label[p - 1] = id; stack[sp++] = p - 1; }
      if (x < w - 1 && label[p + 1] === -1 && fg[p + 1]) { label[p + 1] = id; stack[sp++] = p + 1; }
      if (y > 0 && label[p - w] === -1 && fg[p - w]) { label[p - w] = id; stack[sp++] = p - w; }
      if (y < h - 1 && label[p + w] === -1 && fg[p + w]) { label[p + w] = id; stack[sp++] = p + w; }
    }
    if (size > bestSize) {
      bestSize = size;
      bestId = id;
      bestTouches = touches;
    }
    id++;
  }
  const area = bestSize / (w * h);
  // Si "la hoja" ocupa casi toda la foto y toca mucho el borde, no hay contraste con el fondo.
  if (bestId < 0 || area < 0.08 || (area > 0.93 && bestTouches > (w + h) * 0.8)) return null;

  // Esquinas: puntos extremos en las diagonales
  let tl = [0, 0, Infinity], tr = [0, 0, -Infinity], br = [0, 0, -Infinity], bl = [0, 0, Infinity];
  for (let p = 0; p < w * h; p++) {
    if (label[p] !== bestId) continue;
    const x = p % w, y = (p / w) | 0;
    const s = x + y, d = x - y;
    if (s < tl[2]) tl = [x, y, s];
    if (s > br[2]) br = [x, y, s];
    if (d > tr[2]) tr = [x, y, d];
    if (d < bl[2]) bl = [x, y, d];
  }
  const q = [tl, tr, br, bl].map(([x, y]) => [(x + 0.5) / w, (y + 0.5) / h]);
  if (quadArea(q) < 0.07) return null;
  // Si la "hoja" toca mucho el borde de la foto, probablemente se mezcló con la mesa
  if (bestTouches > (w + h) * 0.5) return null;
  return q;
}

export const defaultQuad = () => [[0.03, 0.03], [0.97, 0.03], [0.97, 0.97], [0.03, 0.97]];

function quadArea(q) {
  let a = 0;
  for (let i = 0; i < 4; i++) {
    const [x1, y1] = q[i];
    const [x2, y2] = q[(i + 1) % 4];
    a += x1 * y2 - x2 * y1;
  }
  return Math.abs(a) / 2;
}

const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);

/** Homografía del cuadrado unidad a un cuadrilátero (Heckbert). */
function squareToQuad([[x0, y0], [x1, y1], [x2, y2], [x3, y3]]) {
  const dx1 = x1 - x2, dx2 = x3 - x2, dx3 = x0 - x1 + x2 - x3;
  const dy1 = y1 - y2, dy2 = y3 - y2, dy3 = y0 - y1 + y2 - y3;
  if (Math.abs(dx3) < 1e-9 && Math.abs(dy3) < 1e-9) {
    return { a: x1 - x0, b: x3 - x0, c: x0, d: y1 - y0, e: y3 - y0, f: y0, g: 0, h: 0 };
  }
  const den = dx1 * dy2 - dx2 * dy1;
  const g = (dx3 * dy2 - dx2 * dy3) / den;
  const h = (dx1 * dy3 - dx3 * dy1) / den;
  return { a: x1 - x0 + g * x1, b: x3 - x0 + h * x3, c: x0, d: y1 - y0 + g * y1, e: y3 - y0 + h * y3, f: y0, g, h };
}

/** Inversa: punto de la foto → (u, v) en el cuadrado unidad. */
function quadToSquare(m) {
  const { a, b, c, d, e, f, g, h } = m;
  // Matriz [[a b c] [d e f] [g h 1]] → adjunta
  const A = e - f * h, B = c * h - b, C = b * f - c * e;
  const D = f * g - d, E = a - c * g, F = c * d - a * f;
  const G = d * h - e * g, H = b * g - a * h, I = a * e - b * d;
  return (x, y) => {
    const w = G * x + H * y + I;
    return [(A * x + B * y + C) / w, (D * x + E * y + F) / w];
  };
}

export const SIDES = ['top', 'right', 'bottom', 'left'];
export const emptyExtra = () => ({ top: [], right: [], bottom: [], left: [] });

/** Posición a lo largo de su lado (0..1) de un punto extra. */
function sideParam(inv, side, [x, y]) {
  const [u, v] = inv(x, y);
  const t = side === 'top' || side === 'bottom' ? u : v;
  return Math.min(0.995, Math.max(0.005, t));
}

/**
 * Contorno completo en orden (para dibujarlo): esquinas y puntos extra.
 * Cada punto dice a qué lado pertenece el tramo que empieza en él.
 */
export function outline(quad, extra) {
  const inv = quadToSquare(squareToQuad(quad));
  const sorted = (side, desc) =>
    (extra?.[side] || [])
      .map((p, i) => ({ p, i, t: sideParam(inv, side, p) }))
      .sort((a, b) => (desc ? b.t - a.t : a.t - b.t))
      .map(({ p, i }) => ({ x: p[0], y: p[1], kind: 'extra', side, i, next: side }));
  const c = (i, next) => ({ x: quad[i][0], y: quad[i][1], kind: 'corner', i, next });
  return [c(0, 'top'), ...sorted('top'), c(1, 'right'), ...sorted('right'), c(2, 'bottom'), ...sorted('bottom', true), c(3, 'left'), ...sorted('left', true)];
}

/**
 * Endereza: lleva el cuadrilátero `quadN` (0..1) de la foto a un rectángulo.
 * Con puntos extra en los bordes (`extraN`), sigue los bordes doblados o curvos.
 * Si la proporción se parece a una hoja A4/Carta, la ajusta exacta.
 */
export function warp(canvas, quadN, maxSide = 2480, extraN = null) {
  const W0 = canvas.width, H0 = canvas.height;
  const q = quadN.map(([x, y]) => [x * W0, y * H0]);
  const m = squareToQuad(q);
  const inv = quadToSquare(m);
  const at = (u, v) => {
    const den = m.g * u + m.h * v + 1;
    return [(m.a * u + m.b * v + m.c) / den, (m.d * u + m.e * v + m.f) / den];
  };
  // Cada lado: cuánto se aparta el borde real de la línea recta, a lo largo del lado.
  const disp = {};
  const lens = {};
  const ends = { top: [q[0], q[1]], right: [q[1], q[2]], bottom: [q[3], q[2]], left: [q[0], q[3]] };
  for (const side of SIDES) {
    const pts = (extraN?.[side] || []).map(([x, y]) => [x * W0, y * H0]);
    const knots = [{ t: 0, dx: 0, dy: 0, p: ends[side][0] }];
    for (const p of pts) {
      const t = sideParam(inv, side, p);
      const base = side === 'top' ? at(t, 0) : side === 'bottom' ? at(t, 1) : side === 'left' ? at(0, t) : at(1, t);
      knots.push({ t, dx: p[0] - base[0], dy: p[1] - base[1], p });
    }
    knots.push({ t: 1, dx: 0, dy: 0, p: ends[side][1] });
    knots.sort((a, b) => a.t - b.t);
    disp[side] = knots;
    lens[side] = knots.slice(1).reduce((L, k, i) => L + dist(knots[i].p, k.p), 0);
  }
  const bent = SIDES.some((sd) => disp[sd].length > 2);
  let w = Math.max(lens.top, lens.bottom);
  let h = Math.max(lens.left, lens.right);
  const ratio = h / w;
  // Hojas A4/Carta (tolerancia 9 %) y cédulas o tarjetas ID-1 de 85,6 × 54 mm (5 %)
  for (const [target, tol] of [[1.4142, 0.09], [1.2941, 0.09], [1 / 1.4142, 0.09], [1 / 1.2941, 0.09], [1 / 1.5858, 0.05], [1.5858, 0.05]]) {
    if (Math.abs(ratio / target - 1) < tol) {
      h = w * target;
      break;
    }
  }
  const k = Math.min(maxSide / Math.max(w, h), 1.15);
  const W = Math.max(1, Math.round(w * k));
  const H = Math.max(1, Math.round(h * k));
  const src = canvas.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, W0, H0).data;
  const out = new ImageData(W, H);
  const o = out.data;
  // Desplazamientos de cada borde muestreados por columna (arriba/abajo) y por fila (izq/der).
  const sample = (knots, n) => {
    const dx = new Float32Array(n), dy = new Float32Array(n);
    if (knots.length === 2) return { dx, dy };
    let k = 0;
    for (let i = 0; i < n; i++) {
      const t = (i + 0.5) / n;
      while (k < knots.length - 2 && knots[k + 1].t < t) k++;
      const a = knots[k], b = knots[k + 1];
      const f = (t - a.t) / Math.max(1e-6, b.t - a.t);
      dx[i] = a.dx + (b.dx - a.dx) * f;
      dy[i] = a.dy + (b.dy - a.dy) * f;
    }
    return { dx, dy };
  };
  const T = sample(disp.top, W), Bo = sample(disp.bottom, W), L = sample(disp.left, H), R = sample(disp.right, H);
  for (let v = 0; v < H; v++) {
    const vv = (v + 0.5) / H;
    for (let u = 0; u < W; u++) {
      const uu = (u + 0.5) / W;
      const den = m.g * uu + m.h * vv + 1;
      let X = (m.a * uu + m.b * vv + m.c) / den - 0.5;
      let Y = (m.d * uu + m.e * vv + m.f) / den - 0.5;
      if (bent) {
        // Mezcla de Coons: cada borde arrastra la imagen según qué tan cerca está
        X += (1 - vv) * T.dx[u] + vv * Bo.dx[u] + (1 - uu) * L.dx[v] + uu * R.dx[v];
        Y += (1 - vv) * T.dy[u] + vv * Bo.dy[u] + (1 - uu) * L.dy[v] + uu * R.dy[v];
      }
      if (X < 0) X = 0; else if (X > W0 - 1.001) X = W0 - 1.001;
      if (Y < 0) Y = 0; else if (Y > H0 - 1.001) Y = H0 - 1.001;
      const xi = X | 0, yi = Y | 0, fx = X - xi, fy = Y - yi;
      const i00 = (yi * W0 + xi) * 4, i10 = i00 + 4, i01 = i00 + W0 * 4, i11 = i01 + 4;
      const j = (v * W + u) * 4;
      for (let c = 0; c < 3; c++) {
        const top = src[i00 + c] + (src[i10 + c] - src[i00 + c]) * fx;
        const bot = src[i01 + c] + (src[i11 + c] - src[i01 + c]) * fx;
        o[j + c] = top + (bot - top) * fy;
      }
      o[j + 3] = 255;
    }
  }
  const c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  c.getContext('2d').putImageData(out, 0, 0);
  return c;
}

/**
 * Brillo del papel en cada zona (para quitar sombras): máximo por bloques,
 * suavizado, y leído después con interpolación.
 */
function paperLight(gray, w, h) {
  const B = Math.max(8, Math.round(Math.max(w, h) / 40));
  const bw = Math.ceil(w / B), bh = Math.ceil(h / B);
  const grid = new Float32Array(bw * bh);
  for (let by = 0; by < bh; by++) {
    for (let bx = 0; bx < bw; bx++) {
      // percentil alto aproximado: máximo de promedios 2x2 (ignora puntos sueltos)
      let mx = 0;
      for (let y = by * B; y < Math.min(h - 1, (by + 1) * B); y += 2) {
        for (let x = bx * B; x < Math.min(w - 1, (bx + 1) * B); x += 2) {
          const i = y * w + x;
          const a = (gray[i] + gray[i + 1] + gray[i + w] + gray[i + w + 1]) / 4;
          if (a > mx) mx = a;
        }
      }
      grid[by * bw + bx] = mx;
    }
  }
  // Suavizar y evitar valores muy bajos (bloques sin papel)
  const sm = boxBlur(boxBlur(grid, bw, bh, 1), bw, bh, 1);
  let med = [...sm].sort((a, b) => a - b)[(sm.length * 0.6) | 0] || 200;
  for (let i = 0; i < sm.length; i++) sm[i] = Math.max(sm[i], med * 0.55, 40);
  return (x, y) => {
    const gx = Math.min(bw - 1.001, Math.max(0, x / B - 0.5));
    const gy = Math.min(bh - 1.001, Math.max(0, y / B - 0.5));
    const xi = gx | 0, yi = gy | 0, fx = gx - xi, fy = gy - yi;
    const a = sm[yi * bw + xi], b = sm[yi * bw + Math.min(bw - 1, xi + 1)];
    const c = sm[Math.min(bh - 1, yi + 1) * bw + xi], d = sm[Math.min(bh - 1, yi + 1) * bw + Math.min(bw - 1, xi + 1)];
    return (a + (b - a) * fx) * (1 - fy) + (c + (d - c) * fx) * fy;
  };
}

export const FILTERS = ['documento', 'gris', 'color', 'original'];

export const DEFAULT_ADJ = { brillo: 0, contraste: 0 };

/**
 * Limpia la hoja enderezada según el modo. Modifica y devuelve el canvas.
 * adj.brillo y adj.contraste van de -50 a 50 (0 = automático).
 */
export function enhance(canvas, mode, adj = DEFAULT_ADJ) {
  const br = adj?.brillo || 0;
  const ct = adj?.contraste || 0;
  // Ajuste lineal común (gris, color, sin cambios)
  const kc = 1 + ct / 80; // 0,4 .. 1,6
  const lin = (v) => (v - 128) * kc + 128 + br * 1.6;
  if (mode === 'original') {
    if (!br && !ct) return canvas;
    const g = canvas.getContext('2d', { willReadFrequently: true });
    const img = g.getImageData(0, 0, canvas.width, canvas.height);
    const d = img.data;
    for (let i = 0; i < d.length; i += 4) for (let c = 0; c < 3; c++) d[i + c] = lin(d[i + c]);
    g.putImageData(img, 0, 0);
    return canvas;
  }
  // Documento: el brillo corre la ventana blanco/negro; el contraste la achica o agranda.
  const center = 0.7 - br * 0.005;
  const half = 0.18 * (1 - ct * 0.012);
  const lo = center - half, span = 2 * half;
  const linear = br !== 0 || ct !== 0;
  const w = canvas.width, h = canvas.height;
  const g = canvas.getContext('2d', { willReadFrequently: true });
  const img = g.getImageData(0, 0, w, h);
  const d = img.data;
  const gray = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) gray[i] = 0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2];
  const light = paperLight(gray, w, h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      const bg = light(x, y);
      const j = i * 4;
      if (mode === 'color') {
        const k = 250 / bg;
        for (let c = 0; c < 3; c++) d[j + c] = linear ? lin(Math.min(255, d[j + c] * k)) : Math.min(255, d[j + c] * k);
      } else {
        const r = gray[i] / bg; // 1 = papel, 0 = negro
        let v;
        if (mode === 'documento') {
          const t = Math.min(1, Math.max(0, (r - lo) / span));
          v = 255 * t * t * (3 - 2 * t); // curva suave: papel blanco, tinta negra
        } else {
          v = Math.min(255, 255 * Math.pow(Math.min(1, r * 1.04), 1.3));
          if (linear) v = lin(v);
        }
        d[j] = d[j + 1] = d[j + 2] = v;
      }
    }
  }
  g.putImageData(img, 0, 0);
  return canvas;
}

/** Gira un canvas en múltiplos de 90°. */
export function rotateCanvas(canvas, deg) {
  if (!deg) return canvas;
  const c = document.createElement('canvas');
  const side = deg % 180 !== 0;
  c.width = side ? canvas.height : canvas.width;
  c.height = side ? canvas.width : canvas.height;
  const g = c.getContext('2d');
  g.translate(c.width / 2, c.height / 2);
  g.rotate((deg * Math.PI) / 180);
  g.drawImage(canvas, -canvas.width / 2, -canvas.height / 2);
  return c;
}

/** Foto + { quad, extra, mode, adj, rotate } → canvas final. */
export function processPage(photo, { quad, extra, mode, adj, rotate = 0 }, maxSide) {
  return rotateCanvas(enhance(warp(photo, quad, maxSide, extra), mode, adj), rotate);
}
