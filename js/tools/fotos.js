// Convertir fotos (JPG, PNG, ...) en un PDF.
import { h, icon, plural, newId, baseName, UserError } from '../util.js';
import { isImageFile, pdfBlob, canvasToBlob } from '../pdf.js';
import { dropZone, addMoreButton, runJob, finish, makeSortable, tip, bindDrop, choice } from '../ui.js';

export const SHEETS = {
  a4: [595.28, 841.89],
  carta: [612, 792],
};
const MAX_SIDE = 2800; // px: suficiente para imprimir bien sin que pese de más

export async function decode(file) {
  try {
    // 'from-image' respeta la orientación EXIF de las fotos del celular.
    return await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    const url = URL.createObjectURL(file);
    try {
      const img = new Image();
      img.src = url;
      await img.decode();
      return img;
    } catch {
      throw new UserError(`No se pudo leer la foto "${file.name}". Si es una foto de iPhone (HEIC), envíatela como JPG o saca una captura de pantalla.`);
    } finally {
      URL.revokeObjectURL(url);
    }
  }
}

/** Dibuja la foto (girada y achicada si hace falta) y la devuelve como JPEG. */
export async function toJpeg(item) {
  const bmp = await decode(item.file);
  const w0 = bmp.width;
  const h0 = bmp.height;
  const k = Math.min(1, MAX_SIDE / Math.max(w0, h0));
  const w = Math.round(w0 * k);
  const hh = Math.round(h0 * k);
  const side = item.rotate % 180 !== 0;
  const c = document.createElement('canvas');
  c.width = side ? hh : w;
  c.height = side ? w : hh;
  const g = c.getContext('2d');
  g.fillStyle = '#fff'; // fondo blanco para PNG transparentes
  g.fillRect(0, 0, c.width, c.height);
  g.translate(c.width / 2, c.height / 2);
  g.rotate((item.rotate * Math.PI) / 180);
  g.drawImage(bmp, -w / 2, -hh / 2, w, hh);
  bmp.close?.();
  const blob = await canvasToBlob(c, 'image/jpeg', 0.9);
  return { bytes: new Uint8Array(await blob.arrayBuffer()), width: c.width, height: c.height };
}

/** Agrega a `out` una página con la foto. sheet: 'a4' | 'carta' | 'foto'. Devuelve la página. */
export async function addPhotoPage(out, file, sheet = 'a4', rotate = 0) {
  const img = await toJpeg({ file, rotate });
  const emb = await out.embedJpg(img.bytes);
  let pw, ph;
  if (sheet === 'foto') {
    pw = (img.width * 72) / 150;
    ph = (img.height * 72) / 150;
  } else {
    [pw, ph] = SHEETS[sheet];
    if (img.width > img.height) [pw, ph] = [ph, pw];
  }
  const page = out.addPage([pw, ph]);
  const m = sheet !== 'foto' ? 28 : 0;
  const k = Math.min((pw - 2 * m) / img.width, (ph - 2 * m) / img.height);
  const dw = img.width * k;
  const dh = img.height * k;
  page.drawImage(emb, { x: (pw - dw) / 2, y: (ph - dh) / 2, width: dw, height: dh });
  return page;
}

export default {
  id: 'fotos',
  title: 'Fotos a PDF',
  desc: 'Fotos o escaneos convertidos en un PDF',
  icon: 'fotos',
  color: '#13a05f',
  accepts: 'image',

  render(shell, ctx) {
    let items = []; // { id, file, url, rotate }
    let sheet = 'a4';
    let margin = 'si';

    function add(files) {
      for (const f of files) items.push({ id: newId(), file: f, url: URL.createObjectURL(f), rotate: 0 });
      draw();
    }

    const grid = h('div', { class: 'page-grid' });
    makeSortable(grid, (order) => {
      items = order.map((id) => items.find((it) => it.id === id));
      draw();
    });

    const cards = new Map();
    function card(it) {
      if (cards.has(it.id)) return cards.get(it.id);
      const el = h(
        'div',
        { class: 'page-card sortable-item', 'data-id': it.id },
        h('div', { class: 'thumb-wrap' }, h('div', { class: 'thumb' }, h('img', { src: it.url, alt: it.file.name, draggable: 'false' }))),
        h('p', { class: 'page-label' }),
        h(
          'div',
          { class: 'page-tools no-drag' },
          h('button', { class: 'icon-btn', title: 'Girar', 'aria-label': 'Girar foto', onClick: () => { it.rotate = (it.rotate + 90) % 360; draw(); } }, icon('girar')),
          h('button', { class: 'icon-btn danger', title: 'Quitar', 'aria-label': 'Quitar foto', onClick: () => { items = items.filter((x) => x !== it); URL.revokeObjectURL(it.url); cards.delete(it.id); draw(); } }, icon('borrar')),
        ),
      );
      cards.set(it.id, el);
      return el;
    }

    const zone = dropZone({
      accept: 'image/*',
      title: 'Elige las fotos que quieres convertir en PDF',
      hint: 'Sirven fotos del celular, escaneos o capturas (JPG, PNG, WEBP…). Puedes elegir varias.',
      filter: isImageFile,
      onFiles: add,
    });
    const options = h(
      'div',
      { class: 'options' },
      h('div', { class: 'option-group' }, h('h3', {}, 'Tamaño de la hoja'), choice(
        [
          { value: 'a4', label: 'A4', desc: 'La más común' },
          { value: 'carta', label: 'Carta', desc: 'Tamaño americano' },
          { value: 'foto', label: 'Igual a la foto', desc: 'Sin bordes blancos' },
        ],
        sheet,
        (v) => { sheet = v; marginGroup.hidden = v === 'foto'; },
      )),
      h('div', { class: 'option-group' }, h('h3', {}, 'Borde blanco'), choice(
        [
          { value: 'si', label: 'Con borde', desc: 'Se ve ordenado al imprimir' },
          { value: 'no', label: 'Sin borde', desc: 'La foto lo más grande posible' },
        ],
        margin,
        (v) => (margin = v),
      )),
    );
    const marginGroup = options.children[1];

    const work = h(
      'section',
      { class: 'work' },
      tip('mano', 'Arrastra las fotos para cambiar el orden. Cada foto será una página.'),
      h('div', { class: 'toolbar' }, addMoreButton({ accept: 'image/*', label: 'Agregar más fotos', filter: isImageFile, onFiles: add })),
      grid,
      options,
    );
    bindDrop(work, (fl) => add([...fl].filter(isImageFile)));

    async function go() {
      const bytes = await runJob('Creando el PDF…', async (b) => {
        const out = await PDFLib.PDFDocument.create();
        for (let i = 0; i < items.length; i++) {
          b.progress(i, items.length, `Foto ${i + 1} de ${items.length}`);
          const img = await toJpeg(items[i]);
          const emb = await out.embedJpg(img.bytes);
          let pw, ph;
          if (sheet === 'foto') {
            // 150 ppp: tamaño razonable de página para la resolución de la foto
            pw = (img.width * 72) / 150;
            ph = (img.height * 72) / 150;
          } else {
            [pw, ph] = SHEETS[sheet];
            if (img.width > img.height) [pw, ph] = [ph, pw]; // hoja apaisada para fotos apaisadas
          }
          const page = out.addPage([pw, ph]);
          const m = sheet !== 'foto' && margin === 'si' ? 28 : 0;
          const k = Math.min((pw - 2 * m) / img.width, (ph - 2 * m) / img.height);
          const dw = img.width * k;
          const dh = img.height * k;
          page.drawImage(emb, { x: (pw - dw) / 2, y: (ph - dh) / 2, width: dw, height: dh });
        }
        b.progress(1, 1, 'Guardando…');
        out.setProducer('PDF Fácil');
        out.setCreator('PDF Fácil');
        return out.save();
      });
      if (!bytes) return;
      shell.setStep(3);
      const name = items.length === 1 ? `${baseName(items[0].file.name)}.pdf` : 'Fotos.pdf';
      finish({ blob: pdfBlob(bytes), name, onMore: () => shell.setStep(2), onMenu: ctx.goMenu });
    }

    function draw() {
      if (!items.length) {
        shell.setStep(1);
        shell.main.replaceChildren(zone);
        shell.setActions();
        return;
      }
      shell.setStep(2);
      grid.replaceChildren(
        ...items.map((it, i) => {
          const el = card(it);
          el.querySelector('.page-label').textContent = `Página ${i + 1}`;
          el.querySelector('.thumb').style.transform = it.rotate ? `rotate(${it.rotate}deg)` : '';
          el.classList.toggle('rotated-side', it.rotate % 180 !== 0);
          return el;
        }),
      );
      if (shell.main.firstChild !== work) shell.main.replaceChildren(work);
      shell.setActions(
        h('p', { class: 'action-info' }, plural(items.length, 'foto', 'fotos')),
        h('button', { class: 'btn btn-primary btn-lg', onClick: go }, icon('descargar'), 'Crear PDF y descargar'),
      );
    }

    draw();
    if (ctx.initialFiles?.length) add(ctx.initialFiles);
  },
};
