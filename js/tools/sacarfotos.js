// Sacar las fotos que hay dentro de un PDF (las imágenes incrustadas), sin tocar el archivo.
// Los JPEG salen tal cual estaban (sin recomprimir); las demás se guardan como PNG.
import { h, icon, plural, baseName, formatSize, download, nextFrame } from '../util.js';
import { openPdf, libDoc } from '../pdf.js';
import { dropZone, runJob, finish, tip, showError } from '../ui.js';

const MIN_SIDE = 64; // las imágenes más chicas (viñetas, líneas, logos mínimos) se ignoran

const N = (s) => PDFLib.PDFName.of(s);
const num = (v) => (v && typeof v.asNumber === 'function' ? v.asNumber() : null);

function filters(dict) {
  const f = dict.lookup(N('Filter'));
  if (!f) return [];
  if (f instanceof PDFLib.PDFName) return [f.decodeText()];
  if (f instanceof PDFLib.PDFArray) return f.asArray().map((x) => x.decodeText?.() ?? '');
  return ['?'];
}

/** Canales de color (1 = gris, 3 = color) o null si no se sabe convertir. */
function channels(dict) {
  const cs = dict.lookup(N('ColorSpace'));
  if (cs instanceof PDFLib.PDFName) return { DeviceRGB: 3, DeviceGray: 1 }[cs.decodeText()] ?? null;
  if (cs instanceof PDFLib.PDFArray) {
    const kind = cs.lookup(0)?.decodeText?.();
    if (kind === 'ICCBased') {
      const n = num(cs.lookup(1)?.dict?.lookup(N('N')));
      return n === 1 || n === 3 ? n : null;
    }
    if (kind === 'CalRGB') return 3;
    if (kind === 'CalGray') return 1;
  }
  return null;
}

/** Imágenes que son máscara o transparencia de otra: no son fotos por sí solas. */
function maskRefs(lib) {
  const set = new Set();
  for (const [, obj] of lib.context.enumerateIndirectObjects()) {
    if (!(obj instanceof PDFLib.PDFRawStream)) continue;
    if (obj.dict.lookup(N('Subtype')) !== N('Image')) continue;
    for (const key of ['SMask', 'Mask']) {
      const v = obj.dict.get(N(key));
      if (v instanceof PDFLib.PDFRef) set.add(v);
    }
  }
  return set;
}

/** Lista las fotos exportables: { ref, obj, w, h, ch, kind, size, predictor, colors, columns }. */
export function listPhotos(lib) {
  const masks = maskRefs(lib);
  const out = [];
  for (const [ref, obj] of lib.context.enumerateIndirectObjects()) {
    if (!(obj instanceof PDFLib.PDFRawStream)) continue;
    const d = obj.dict;
    if (d.lookup(N('Subtype')) !== N('Image')) continue;
    if (masks.has(ref) || d.lookup(N('ImageMask'))?.asBoolean?.()) continue;
    const w = num(d.lookup(N('Width')));
    const hh = num(d.lookup(N('Height')));
    if (!w || !hh || w < MIN_SIDE || hh < MIN_SIDE) continue;
    const f = filters(d);
    if (f.length !== 1) continue;
    if (f[0] === 'DCTDecode') {
      out.push({ ref, obj, w, h: hh, kind: 'jpg', size: obj.contents.length });
    } else if (f[0] === 'FlateDecode') {
      const ch = channels(d);
      if (!ch || num(d.lookup(N('BitsPerComponent'))) !== 8 || d.lookup(N('Decode'))) continue;
      const parms = d.lookup(N('DecodeParms'));
      const dp = parms instanceof PDFLib.PDFDict ? parms : parms instanceof PDFLib.PDFArray ? parms.lookup(0) : null;
      const predictor = num(dp?.lookup?.(N('Predictor'))) || 1;
      if (predictor > 1 && predictor < 10) continue; // TIFF: raro, no se soporta
      out.push({ ref, obj, w, h: hh, ch, kind: 'png', size: obj.contents.length, predictor, columns: num(dp?.lookup?.(N('Columns'))) || w });
    }
  }
  return out;
}

async function inflate(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** Deshace los filtros PNG (Predictor 10-15) de los datos ya descomprimidos. */
function unpredict(raw, bpp, rowBytes, rows) {
  const out = new Uint8Array(rowBytes * rows);
  for (let y = 0; y < rows; y++) {
    const type = raw[y * (rowBytes + 1)];
    const src = y * (rowBytes + 1) + 1;
    const dst = y * rowBytes;
    for (let i = 0; i < rowBytes; i++) {
      const x = raw[src + i];
      const a = i >= bpp ? out[dst + i - bpp] : 0;
      const b = y ? out[dst - rowBytes + i] : 0;
      const c = y && i >= bpp ? out[dst - rowBytes + i - bpp] : 0;
      let v;
      if (type === 0) v = x;
      else if (type === 1) v = x + a;
      else if (type === 2) v = x + b;
      else if (type === 3) v = x + ((a + b) >> 1);
      else {
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        v = x + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c);
      }
      out[dst + i] = v & 255;
    }
  }
  return out;
}

/** Convierte una imagen Flate (RGB o gris, 8 bits) en un PNG. */
async function flateToPng(img) {
  let raw = await inflate(img.obj.contents);
  const rowBytes = img.w * img.ch;
  if (img.predictor >= 10) {
    if (img.columns !== img.w || raw.length < (rowBytes + 1) * img.h) throw new Error('datos incompletos');
    raw = unpredict(raw, img.ch, rowBytes, img.h);
  }
  if (raw.length < rowBytes * img.h) throw new Error('datos incompletos');
  const data = new ImageData(img.w, img.h);
  const px = data.data;
  for (let i = 0, j = 0; i < img.w * img.h; i++, j += img.ch) {
    const k = i * 4;
    if (img.ch === 3) {
      px[k] = raw[j]; px[k + 1] = raw[j + 1]; px[k + 2] = raw[j + 2];
    } else {
      px[k] = px[k + 1] = px[k + 2] = raw[j];
    }
    px[k + 3] = 255;
  }
  const canvas = document.createElement('canvas');
  canvas.width = img.w;
  canvas.height = img.h;
  canvas.getContext('2d').putImageData(data, 0, 0);
  const blob = await new Promise((r) => canvas.toBlob(r, 'image/png'));
  canvas.width = canvas.height = 0;
  if (!blob) throw new Error('no se pudo crear el PNG');
  return blob;
}

export default {
  id: 'sacarfotos',
  title: 'Sacar las fotos',
  desc: 'Bajar las fotos que hay dentro de un PDF',
  icon: 'sacarfotos',
  color: '#8b5e34',
  accepts: 'pdf',

  render(shell, ctx) {
    let src = null;
    let photos = []; // { name, blob, url, w, h, size, ext }
    const isPdf = (f) => /\.pdf$/i.test(f.name) || f.type === 'application/pdf';

    async function open(files) {
      const res = await runJob('Buscando las fotos…', async (b) => {
        let s;
        try {
          s = await openPdf(files[0]);
        } catch (e) {
          showError(e);
          return null;
        }
        const lib = await libDoc(s);
        const list = listPhotos(lib);
        const found = [];
        for (let i = 0; i < list.length; i++) {
          b.progress(i, list.length, `Foto ${i + 1} de ${list.length}`);
          const img = list[i];
          try {
            const blob = img.kind === 'jpg' ? new Blob([img.obj.contents], { type: 'image/jpeg' }) : await flateToPng(img);
            found.push({ blob, w: img.w, h: img.h, size: blob.size, ext: img.kind });
          } catch {
            // imagen rara: se salta
          }
          if (i % 3 === 0) await nextFrame();
        }
        return { s, found };
      });
      if (!res) return;
      photos.forEach((p) => URL.revokeObjectURL(p.url));
      src = res.s;
      const pad = String(res.found.length).length;
      photos = res.found.map((p, i) => ({ ...p, url: URL.createObjectURL(p.blob), name: `${baseName(src.name)} - foto ${String(i + 1).padStart(Math.max(2, pad), '0')}.${p.ext}` }));
      draw();
    }

    async function downloadAll() {
      const zipBlob = await runJob('Juntando las fotos en un .zip…', async () => {
        const zip = new JSZip();
        for (const p of photos) zip.file(p.name, p.blob, { compression: 'STORE' });
        return zip.generateAsync({ type: 'blob' });
      });
      if (!zipBlob) return;
      shell.setStep(3);
      finish({
        blob: zipBlob,
        name: `${baseName(src.name)} (fotos).zip`,
        extra: h('p', { class: 'small' }, `Dentro del .zip hay ${plural(photos.length, 'foto', 'fotos')}. Haz doble clic en el .zip para abrirlo.`),
        onMore: () => shell.setStep(2),
        onMenu: ctx.goMenu,
      });
    }

    const zone = dropZone({ accept: 'application/pdf,.pdf', multiple: false, title: 'Elige el PDF del que quieres sacar las fotos', filter: isPdf, onFiles: open });

    function draw() {
      if (!src) {
        shell.setStep(1);
        shell.main.replaceChildren(zone);
        shell.setActions();
        return;
      }
      shell.setStep(2);
      if (!photos.length) {
        shell.main.replaceChildren(
          h(
            'section',
            { class: 'work' },
            h(
              'div',
              { class: 'empty-photos' },
              h('div', { class: 'result-icon' }, icon('aviso')),
              h('h2', {}, 'Este PDF no tiene fotos adentro'),
              h('p', {}, 'Parece que solo trae texto y dibujos. Si lo que quieres es una imagen de cada página, usa "PDF a fotos": convierte las páginas completas.'),
              h('div', { class: 'result-actions' },
                h('button', { class: 'btn btn-primary btn-lg', onClick: () => document.dispatchEvent(new CustomEvent('pdffacil:continuar', { detail: { file: new File([src.bytes], src.name, { type: 'application/pdf' }), tool: 'pdfafoto' } })) }, icon('flecha'), 'Abrir en "PDF a fotos"'),
                h('button', { class: 'btn btn-ghost', onClick: () => { src = null; draw(); } }, 'Usar otro PDF'),
              ),
            ),
          ),
        );
        shell.setActions();
        return;
      }
      const grid = h(
        'div',
        { class: 'page-grid photo-grid' },
        photos.map((p, i) =>
          h(
            'div',
            { class: 'page-card' },
            h('div', { class: 'thumb-wrap' }, h('div', { class: 'thumb' }, h('img', { src: p.url, alt: `Foto ${i + 1}` }))),
            h('p', { class: 'page-label' }, `Foto ${i + 1}`),
            h('p', { class: 'photo-meta' }, `${p.w} × ${p.h} px`, h('br'), `${formatSize(p.size)} · ${p.ext.toUpperCase()}`),
            h('div', { class: 'page-tools' }, h('button', { class: 'btn btn-soft btn-sm', onClick: () => download(p.blob, p.name) }, icon('descargar'), 'Descargar esta')),
          ),
        ),
      );
      shell.main.replaceChildren(
        h(
          'section',
          { class: 'work' },
          h(
            'div',
            { class: 'toolbar' },
            tip('mano', h('strong', {}, `Encontré ${plural(photos.length, 'foto', 'fotos')}.`), ' Baja la que quieras o todas juntas. Las fotos salen con su calidad original.'),
            h('span', { class: 'spacer' }),
            h('button', { class: 'btn btn-ghost', onClick: () => { src = null; draw(); } }, 'Usar otro PDF'),
          ),
          grid,
        ),
      );
      shell.setActions(
        h('p', { class: 'action-info' }, plural(photos.length, 'foto', 'fotos')),
        h('button', { class: 'btn btn-primary btn-lg', onClick: downloadAll }, icon('zip'), 'Descargar todas (.zip)'),
      );
    }

    draw();
    if (ctx.initialFiles?.length) open(ctx.initialFiles);
  },
};
