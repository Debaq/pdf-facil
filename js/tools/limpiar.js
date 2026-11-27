// Limpiar escaneos: quita las hojas en blanco y endereza las páginas torcidas.
// Las páginas que no se tocan se copian tal cual; solo las enderezadas se rehacen como imagen.
import { h, icon, plural, baseName, nextFrame } from '../util.js';
import { openPdf, lazyThumb, libDoc, renderPage, canvasToBlob, viewport1, pdfBlob } from '../pdf.js';
import { dropZone, runJob, finish, tip, showError } from '../ui.js';

const DPI = 200; // resolución de las páginas rehechas
const ANALYZE_W = 900; // ancho (px) con que se mira cada página
const MARGIN = 0.06; // se ignora este borde (sombras del escáner)
const BLANK_INK = 0.0001; // proporción mínima de "tinta" para no ser hoja en blanco
const MIN_SKEW = 0.4; // grados desde los que se endereza
const MAX_ANGLE = 10;

const fmtAngle = (a) => `${Math.abs(a).toFixed(1).replace('.', ',')}°`;

/**
 * Mide una página dibujada en un canvas: cuánta tinta tiene (sin contar manchas sueltas)
 * y cuántos grados está torcida (positivo = el texto sube hacia la derecha).
 */
export function analyzeCanvas(canvas) {
  const W = canvas.width;
  const H = canvas.height;
  const px = canvas.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, W, H).data;
  const x0 = Math.floor(W * MARGIN);
  const x1 = Math.ceil(W * (1 - MARGIN));
  const y0 = Math.floor(H * MARGIN);
  const y1 = Math.ceil(H * (1 - MARGIN));
  const iw = x1 - x0;
  const ih = y1 - y0;
  const gray = new Uint8Array(iw * ih);
  const hist = new Uint32Array(256);
  for (let y = 0; y < ih; y++) {
    for (let x = 0; x < iw; x++) {
      const k = ((y + y0) * W + x + x0) * 4;
      const g = (px[k] * 77 + px[k + 1] * 150 + px[k + 2] * 29) >> 8;
      gray[y * iw + x] = g;
      hist[g]++;
    }
  }
  // Color del papel = la mediana; tinta = bastante más oscuro que eso
  let med = 0;
  for (let acc = 0, g = 0; g < 256; g++) {
    acc += hist[g];
    if (acc >= gray.length / 2) { med = g; break; }
  }
  const thr = Math.min(170, med * 0.62);
  const ink = new Uint8Array(iw * ih);
  for (let i = 0; i < ink.length; i++) ink[i] = gray[i] < thr ? 1 : 0;
  // Tinta "limpia": un punto aislado (ruido del escáner) no cuenta
  const pts = [];
  for (let y = 1; y < ih - 1; y++) {
    for (let x = 1; x < iw - 1; x++) {
      const i = y * iw + x;
      if (!ink[i]) continue;
      const n = ink[i - 1] + ink[i + 1] + ink[i - iw] + ink[i + iw] + ink[i - iw - 1] + ink[i - iw + 1] + ink[i + iw - 1] + ink[i + iw + 1];
      if (n >= 2) pts.push(x, y);
    }
  }
  const count = pts.length / 2;
  const inkRatio = count / (iw * ih);
  const res = { inkRatio, blank: inkRatio < BLANK_INK, angle: 0, skewed: false };
  if (res.blank || count < 1500 || inkRatio > 0.3) return res;

  // Ángulo: con el texto derecho, las filas de tinta quedan bien marcadas (perfil muy "picudo").
  const step = Math.max(1, Math.floor(count / 40000));
  const sx = [];
  const sy = [];
  for (let i = 0; i < count; i += step) { sx.push(pts[i * 2]); sy.push(pts[i * 2 + 1]); }
  const bins = new Float64Array(iw + ih + 8);
  const score = (deg) => {
    const r = (deg * Math.PI) / 180;
    const s = Math.sin(r);
    const c = Math.cos(r);
    bins.fill(0);
    const off = iw * Math.abs(s) + 2;
    for (let i = 0; i < sx.length; i++) bins[(sy[i] * c + sx[i] * s + off) | 0]++;
    let t = 0;
    for (let i = 0; i < bins.length; i++) t += bins[i] * bins[i];
    return t;
  };
  let best = 0;
  let bestS = -1;
  let sum = 0;
  let n = 0;
  for (let a = -MAX_ANGLE; a <= MAX_ANGLE + 1e-9; a += 0.5) {
    const sc = score(a);
    sum += sc;
    n++;
    if (sc > bestS) { bestS = sc; best = a; }
  }
  const mean = sum / n;
  const refine = (center, span, stepDeg) => {
    for (let a = center - span; a <= center + span + 1e-9; a += stepDeg) {
      const sc = score(a);
      if (sc > bestS) { bestS = sc; best = a; }
    }
  };
  refine(best, 0.5, 0.1);
  refine(best, 0.1, 0.02);
  // Solo se confía si el pico se destaca (si no, es una foto o un dibujo sin líneas de texto)
  const sharp = bestS / mean;
  res.angle = best;
  res.sharp = sharp;
  res.raw = best;
  res.skewed = Math.abs(best) >= MIN_SKEW && Math.abs(best) < MAX_ANGLE - 0.2 && sharp > 1.25;
  if (!res.skewed) res.angle = 0;
  return res;
}

export default {
  id: 'limpiar',
  title: 'Limpiar escaneos',
  desc: 'Quitar hojas en blanco y enderezar páginas torcidas',
  icon: 'limpiar',
  color: '#4d7c0f',
  accepts: 'pdf',

  render(shell, ctx) {
    let src = null;
    let info = []; // por página: { blank, skewed, angle }
    let removed = new Set();
    let fixed = new Set();
    const cards = [];
    const isPdf = (f) => /\.pdf$/i.test(f.name) || f.type === 'application/pdf';

    async function open(files) {
      const s = await runJob('Abriendo…', async () => {
        try {
          return await openPdf(files[0]);
        } catch (e) {
          showError(e);
          return null;
        }
      });
      if (!s) return;
      const res = await runJob('Revisando las páginas…', async (b) => {
        const out = [];
        for (let p = 1; p <= s.numPages; p++) {
          b.progress(p - 1, s.numPages, `Página ${p} de ${s.numPages}`);
          const canvas = await renderPage(s, p, { width: ANALYZE_W });
          out.push(analyzeCanvas(canvas));
          canvas.width = canvas.height = 0;
          await nextFrame();
        }
        return out;
      });
      if (!res) return;
      src = s;
      info = res;
      removed = new Set(info.flatMap((r, i) => (r.blank ? [i] : [])));
      fixed = new Set(info.flatMap((r, i) => (r.skewed && !r.blank ? [i] : [])));
      buildGrid();
      draw();
    }

    const grid = h('div', { class: 'page-grid clean-grid' });
    const toggleFix = h('input', { type: 'checkbox' });
    toggleFix.addEventListener('change', () => {
      fixed = toggleFix.checked ? new Set(info.flatMap((r, i) => (r.skewed && !removed.has(i) ? [i] : []))) : new Set();
      draw();
    });

    function buildGrid() {
      cards.length = 0;
      for (let i = 0; i < src.numPages; i++) {
        const thumb = h('div', { class: 'thumb' });
        lazyThumb(thumb, src, i + 1, 170);
        const tag = h('span', { class: 'clean-tag' });
        const skew = info[i].skewed
          ? h('button', { class: 'clean-skew', onClick: (e) => { e.stopPropagation(); fixed.has(i) ? fixed.delete(i) : fixed.add(i); draw(); } })
          : null;
        const toggle = () => {
          removed.has(i) ? removed.delete(i) : removed.add(i);
          if (removed.has(i)) fixed.delete(i);
          draw();
        };
        const el = h(
          'div',
          { class: 'page-card', role: 'button', tabindex: '0', onClick: toggle, onKeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); } } },
          h('div', { class: 'thumb-wrap' }, thumb, h('span', { class: 'clean-strike' })),
          h('p', { class: 'page-label' }, `Página ${i + 1}`),
          tag,
          skew,
        );
        el._tag = tag;
        el._skew = skew;
        cards.push(el);
      }
      grid.replaceChildren(...cards);
    }

    const counts = () => ({
      blanks: [...removed].filter((i) => info[i].blank).length,
      others: [...removed].filter((i) => !info[i].blank).length,
      straight: [...fixed].filter((i) => !removed.has(i)).length,
    });

    async function save() {
      const keep = [];
      for (let i = 0; i < src.numPages; i++) if (!removed.has(i)) keep.push(i);
      const c = counts();
      const bytes = await runJob('Limpiando…', async (b) => {
        const lib = await libDoc(src);
        const out = await PDFLib.PDFDocument.create();
        const plain = keep.filter((i) => !fixed.has(i));
        const copied = new Map();
        if (plain.length) (await out.copyPages(lib, plain)).forEach((pg, k) => copied.set(plain[k], pg));
        for (let k = 0; k < keep.length; k++) {
          const i = keep[k];
          b.progress(k, keep.length, `Página ${i + 1} de ${src.numPages}`);
          if (!fixed.has(i)) {
            out.addPage(copied.get(i));
            continue;
          }
          const vp = await viewport1(src, i + 1);
          const page = await renderPage(src, i + 1, { scale: DPI / 72, maxPixels: 20e6 });
          const canvas = document.createElement('canvas');
          canvas.width = page.width;
          canvas.height = page.height;
          const g = canvas.getContext('2d');
          g.fillStyle = '#fff';
          g.fillRect(0, 0, canvas.width, canvas.height);
          g.imageSmoothingQuality = 'high';
          g.translate(canvas.width / 2, canvas.height / 2);
          g.rotate((info[i].angle * Math.PI) / 180); // gira el contenido para dejar el texto derecho
          g.drawImage(page, -page.width / 2, -page.height / 2);
          page.width = page.height = 0;
          const jpg = await canvasToBlob(canvas, 'image/jpeg', 0.85);
          canvas.width = canvas.height = 0;
          const img = await out.embedJpg(new Uint8Array(await jpg.arrayBuffer()));
          out.addPage([vp.width, vp.height]).drawImage(img, { x: 0, y: 0, width: vp.width, height: vp.height });
          await nextFrame();
        }
        out.setProducer('PDF Fácil');
        out.setCreator('PDF Fácil');
        b.progress(1, 1, 'Guardando…');
        return out.save();
      });
      if (!bytes) return;
      shell.setStep(3);
      const parts = [];
      if (c.blanks) parts.push(`se ${c.blanks === 1 ? 'quitó' : 'quitaron'} ${plural(c.blanks, 'página en blanco', 'páginas en blanco')}`);
      if (c.others) parts.push(`se ${c.others === 1 ? 'quitó' : 'quitaron'} ${plural(c.others, 'página que elegiste', 'páginas que elegiste')}`);
      if (c.straight) parts.push(`se ${c.straight === 1 ? 'enderezó' : 'enderezaron'} ${c.straight}`);
      const text = parts.join(' y ');
      finish({
        blob: pdfBlob(bytes),
        name: `${baseName(src.name)} (limpio).pdf`,
        extra: h('p', { class: 'small' }, text.charAt(0).toUpperCase() + text.slice(1) + '.'),
        onMore: () => shell.setStep(2),
        onMenu: ctx.goMenu,
      });
    }

    const zone = dropZone({ accept: 'application/pdf,.pdf', multiple: false, title: 'Elige el PDF escaneado que quieres limpiar', filter: isPdf, onFiles: open });
    const fixLabel = h('label', { class: 'check-row' }, toggleFix, h('span', {}, 'Enderezar las páginas torcidas'));
    const work = h(
      'section',
      { class: 'work' },
      tip('mano', h('strong', {}, 'Revisa las páginas.'), ' Las hojas en blanco se quitan solas. Toca una página para cambiar si se quita o se queda.'),
      h(
        'div',
        { class: 'toolbar' },
        fixLabel,
        h('span', { class: 'spacer' }),
        h('button', { class: 'btn btn-ghost', onClick: () => { src = null; draw(); } }, 'Usar otro PDF'),
      ),
      grid,
    );

    function draw() {
      if (!src) {
        shell.setStep(1);
        shell.main.replaceChildren(zone);
        shell.setActions();
        return;
      }
      shell.setStep(2);
      const anySkew = info.some((r) => r.skewed);
      toggleFix.checked = [...fixed].some((i) => !removed.has(i));
      fixLabel.hidden = !anySkew;
      cards.forEach((c, i) => {
        const rm = removed.has(i);
        c.classList.toggle('removed', rm);
        c.setAttribute('aria-pressed', String(rm));
        let label = '';
        if (rm) label = info[i].blank ? 'En blanco: se quita' : 'Se quita';
        else if (info[i].blank) label = 'Parece en blanco: se queda';
        c._tag.textContent = label;
        c._tag.hidden = !label;
        c._tag.classList.toggle('bad', rm);
        if (c._skew) {
          const on = fixed.has(i) && !rm;
          c._skew.hidden = rm;
          c._skew.classList.toggle('on', on);
          c._skew.textContent = on ? `Torcida ${fmtAngle(info[i].angle)}: se endereza` : `Torcida ${fmtAngle(info[i].angle)}: se deja`;
        }
      });
      if (shell.main.firstChild !== work) shell.main.replaceChildren(work);
      const c = counts();
      const left = src.numPages - removed.size;
      const nothing = !removed.size && !c.straight;
      const bits = [];
      if (removed.size) bits.push(plural(removed.size, 'página se quita', 'páginas se quitan'));
      if (c.straight) bits.push(plural(c.straight, 'página se endereza', 'páginas se enderezan'));
      const idle = info.some((r) => r.blank || r.skewed) ? 'Sin cambios por ahora' : 'Todo se ve en orden: no hay hojas en blanco ni páginas torcidas';
      shell.setActions(
        h('p', { class: 'action-info' }, nothing ? idle : bits.join(' · ')),
        nothing || !left
          ? h('button', { class: 'btn btn-primary btn-lg', disabled: true }, left ? 'No hay nada que limpiar' : 'Deja al menos una página')
          : h('button', { class: 'btn btn-primary btn-lg', onClick: save }, icon('descargar'), 'Limpiar y descargar'),
      );
    }

    draw();
    if (ctx.initialFiles?.length) open(ctx.initialFiles);
  },
};
