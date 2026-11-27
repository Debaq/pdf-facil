// Escanear con el celular: foto → detectar la hoja → enderezar y limpiar → PDF de varias hojas.
import { h, icon, newId, plural, toast, nextFrame, UserError } from '../util.js';
import { pdfBlob, canvasToBlob, isImageFile } from '../pdf.js';
import { runJob, finish, makeSortable, tip, choice, showError, bindDrop } from '../ui.js';
import { loadPhoto, detectQuad, defaultQuad, processPage, rotateCanvas } from '../scan.js';
import { capturePhoto, hasCamera } from '../camara.js';

const SHEETS = { a4: [595.28, 841.89], carta: [612, 792] };
const MODES = [
  { value: 'documento', label: 'Documento', desc: 'Blanco y negro nítido' },
  { value: 'gris', label: 'Gris', desc: 'Suave, para fotos' },
  { value: 'color', label: 'Color', desc: 'Con sus colores' },
  { value: 'original', label: 'Sin cambios', desc: 'Solo enderezada' },
];
const touch = matchMedia('(pointer: coarse)').matches;
// En el celular se usa la cámara del teléfono (mejor foto); en el PC, la webcam en vivo.
const webcam = !touch && hasCamera();
const canShoot = touch || webcam;

async function readPhoto(file, maxSide) {
  try {
    return await loadPhoto(file, maxSide);
  } catch {
    throw new UserError(`No se pudo leer la foto "${file.name}". Si es de iPhone (HEIC), envíatela como JPG.`);
  }
}

export default {
  id: 'escanear',
  title: 'Escanear',
  desc: 'Foto de una hoja → PDF derechito y limpio',
  icon: 'escanear',
  color: '#0d9488',
  accepts: 'image',

  render(shell, ctx) {
    let pages = []; // { id, file, quad, mode, rotate, blob, thumb, w, h }
    let sheet = 'a4';
    let lastMode = 'documento';

    // ---------- Entradas de fotos ----------
    const camInput = h('input', { type: 'file', accept: 'image/*', capture: 'environment', hidden: true });
    const galInput = h('input', { type: 'file', accept: 'image/*', multiple: true, hidden: true });
    camInput.addEventListener('change', () => {
      const f = camInput.files[0];
      camInput.value = '';
      if (f) editNew(f);
    });
    galInput.addEventListener('change', () => {
      const fs = [...galInput.files].filter(isImageFile);
      galInput.value = '';
      if (fs.length === 1) editNew(fs[0]);
      else if (fs.length) addMany(fs);
    });
    const takePhoto = async () => {
      if (touch) return camInput.click();
      if (!webcam) return galInput.click();
      const f = await capturePhoto();
      if (f) editNew(f);
    };
    const pickPhotos = () => galInput.click();

    /** Varias fotos de una vez: se procesan solas; después se puede ajustar cada una. */
    async function addMany(files) {
      await runJob('Escaneando las fotos…', async (b) => {
        for (let i = 0; i < files.length; i++) {
          b.progress(i, files.length, `Foto ${i + 1} de ${files.length}`);
          try {
            const photo = await readPhoto(files[i], 3000);
            const page = { id: newId(), file: files[i], quad: detectQuad(photo), mode: lastMode, rotate: 0 };
            await bake(page, photo);
            pages.push(page);
          } catch (e) {
            showError(e);
          }
          await nextFrame();
        }
      });
      showList();
      if (files.length > 1) toast('Listo. Toca una hoja si quieres ajustar sus bordes.', 'ok');
    }

    /** Procesa a resolución final y guarda como JPEG (no se guardan imágenes gigantes en memoria). */
    async function bake(page, photo) {
      photo ??= await readPhoto(page.file, 3000);
      const c = processPage(photo, page.quad, page.mode, 0, 2480);
      page.blob = await canvasToBlob(c, 'image/jpeg', page.mode === 'documento' || page.mode === 'gris' ? 0.82 : 0.86);
      page.w = c.width;
      page.h = c.height;
      const t = document.createElement('canvas');
      const k = 300 / Math.max(c.width, c.height);
      t.width = Math.round(c.width * k);
      t.height = Math.round(c.height * k);
      t.getContext('2d').drawImage(c, 0, 0, t.width, t.height);
      page.thumb = t.toDataURL('image/jpeg', 0.8);
      c.width = c.height = 0;
    }

    // ---------- Editor de bordes ----------
    async function editNew(file) {
      const photo = await runJob('Buscando la hoja…', async () => {
        try {
          return await readPhoto(file, 2000);
        } catch (e) {
          showError(e);
          return null;
        }
      });
      if (!photo) return;
      openEditor({ id: newId(), file, quad: detectQuad(photo), mode: lastMode, rotate: 0 }, photo, true);
    }

    async function editExisting(page) {
      const photo = await runJob('Abriendo…', () => readPhoto(page.file, 2000));
      if (photo) openEditor(page, photo, false);
    }

    function openEditor(page, photo, isNew) {
      shell.setStep(2);
      const quad = page.quad.map((p) => [...p]);
      let mode = page.mode;
      let rotate = page.rotate;

      // Foto con las 4 esquinas
      const shown = h('canvas', { class: 'scan-photo' });
      shown.width = photo.width;
      shown.height = photo.height;
      shown.getContext('2d').drawImage(photo, 0, 0);
      const NS = 'http://www.w3.org/2000/svg';
      const svg = document.createElementNS(NS, 'svg');
      svg.setAttribute('viewBox', '0 0 1 1');
      svg.setAttribute('preserveAspectRatio', 'none');
      svg.setAttribute('class', 'scan-svg');
      const shade = document.createElementNS(NS, 'path');
      shade.setAttribute('class', 'scan-shade');
      shade.setAttribute('fill-rule', 'evenodd');
      const poly = document.createElementNS(NS, 'polygon');
      poly.setAttribute('class', 'scan-poly');
      svg.append(shade, poly);
      const handles = quad.map((_, i) => h('span', { class: 'scan-handle', 'data-i': i, 'aria-label': 'Esquina' }));
      const loupe = h('canvas', { class: 'scan-loupe', width: 240, height: 240, hidden: true });
      const box = h('div', { class: 'scan-box' }, shown, svg, ...handles, loupe);
      const drawQuad = () => {
        const pts = quad.map(([x, y]) => `${x},${y}`).join(' ');
        poly.setAttribute('points', pts);
        shade.setAttribute('d', `M0,0H1V1H0Z M${quad.map(([x, y]) => `${x},${y}`).join(' L')} Z`);
        handles.forEach((el, i) => Object.assign(el.style, { left: `${quad[i][0] * 100}%`, top: `${quad[i][1] * 100}%` }));
      };
      drawQuad();

      const lg = loupe.getContext('2d');
      const showLoupe = (i) => {
        const [x, y] = quad[i];
        const Z = 3;
        const rect = box.getBoundingClientRect();
        const px = (photo.width / rect.width) * (loupe.width / 2 / Z); // media ventana en px de la foto
        lg.fillStyle = '#222';
        lg.fillRect(0, 0, loupe.width, loupe.height);
        lg.drawImage(photo, x * photo.width - px, y * photo.height - px, px * 2, px * 2, 0, 0, loupe.width, loupe.height);
        lg.strokeStyle = '#0d9488';
        lg.lineWidth = 3;
        lg.beginPath();
        lg.moveTo(loupe.width / 2, 0); lg.lineTo(loupe.width / 2, loupe.height);
        lg.moveTo(0, loupe.height / 2); lg.lineTo(loupe.width, loupe.height / 2);
        lg.stroke();
        loupe.hidden = false;
        // La lupa va al lado contrario del dedo para que no la tape
        loupe.style.left = x < 0.5 ? 'auto' : '8px';
        loupe.style.right = x < 0.5 ? '8px' : 'auto';
        loupe.style.top = y < 0.5 ? 'auto' : '8px';
        loupe.style.bottom = y < 0.5 ? '8px' : 'auto';
      };

      handles.forEach((el, i) => {
        el.addEventListener('pointerdown', (e) => {
          e.preventDefault();
          el.setPointerCapture(e.pointerId);
          el.classList.add('active');
          const move = (ev) => {
            const r = box.getBoundingClientRect();
            quad[i] = [Math.min(1, Math.max(0, (ev.clientX - r.left) / r.width)), Math.min(1, Math.max(0, (ev.clientY - r.top) / r.height))];
            drawQuad();
            showLoupe(i);
          };
          const up = () => {
            el.removeEventListener('pointermove', move);
            el.removeEventListener('pointerup', up);
            el.removeEventListener('pointercancel', up);
            el.classList.remove('active');
            loupe.hidden = true;
            updatePreview();
          };
          el.addEventListener('pointermove', move);
          el.addEventListener('pointerup', up);
          el.addEventListener('pointercancel', up);
          showLoupe(i);
        });
      });

      // Vista previa del resultado
      const preview = h('canvas', { class: 'scan-preview' });
      let prevTimer;
      const updatePreview = () => {
        clearTimeout(prevTimer);
        prevTimer = setTimeout(() => {
          const c = processPage(photo, quad, mode, rotate, 900);
          preview.width = c.width;
          preview.height = c.height;
          preview.getContext('2d').drawImage(c, 0, 0);
        }, 60);
      };
      updatePreview();

      const modes = choice(MODES, mode, (v) => { mode = v; updatePreview(); }, { className: 'compact scan-modes' });

      const left = h(
        'div',
        { class: 'scan-left' },
        tip('mano', 'Arrastra los puntos hasta las esquinas de la hoja.'),
        box,
        h(
          'div',
          { class: 'toolbar' },
          h('button', { class: 'btn btn-soft btn-sm', onClick: () => { quad.splice(0, 4, ...detectQuad(photo)); drawQuad(); updatePreview(); } }, icon('magia'), 'Detectar de nuevo'),
          h('button', { class: 'btn btn-soft btn-sm', onClick: () => { quad.splice(0, 4, ...defaultQuad().map(([x, y]) => [x < 0.5 ? 0 : 1, y < 0.5 ? 0 : 1])); drawQuad(); updatePreview(); } }, 'Toda la foto'),
        ),
      );
      const right = h(
        'div',
        { class: 'scan-right' },
        h('h3', {}, 'Así queda'),
        h('div', { class: 'scan-preview-box' }, preview),
        h('button', { class: 'btn btn-soft btn-sm', onClick: () => { rotate = (rotate + 90) % 360; updatePreview(); } }, icon('girar'), 'Girar'),
        h('h3', {}, 'Cómo se ve'),
        modes,
      );
      shell.main.replaceChildren(h('section', { class: 'scan-editor' }, left, right));

      const done = async () => {
        const ok = await runJob('Enderezando y limpiando…', async () => {
          Object.assign(page, { quad, mode, rotate });
          lastMode = mode;
          await bake(page);
          return true;
        });
        if (!ok) return;
        if (isNew) pages.push(page);
        showList();
      };
      shell.setActions(
        h('button', { class: 'btn btn-ghost', onClick: () => (pages.length ? showList() : showStart()) }, isNew ? 'Descartar esta foto' : 'Cancelar'),
        h('button', { class: 'btn btn-primary btn-lg', onClick: done }, icon('check'), isNew ? 'Usar esta hoja' : 'Guardar cambios'),
      );
    }

    // ---------- Lista de hojas ----------
    const grid = h('div', { class: 'page-grid' });
    makeSortable(grid, (order) => {
      pages = order.map((id) => pages.find((p) => p.id === id));
      showList();
    });

    function showList() {
      if (!pages.length) return showStart();
      shell.setStep(2);
      grid.replaceChildren(
        ...pages.map((p, i) =>
          h(
            'div',
            { class: `page-card sortable-item${p.rotate % 180 ? ' rotated-side' : ''}`, 'data-id': p.id },
            h('button', { class: 'thumb-wrap no-drag scan-thumb-btn', title: 'Ajustar bordes', onClick: () => editExisting(p) }, h('div', { class: 'thumb', style: { transform: p.rotate ? `rotate(${p.rotate}deg)` : '' } }, h('img', { src: p.thumb, alt: `Hoja ${i + 1}`, draggable: 'false' }))),
            h('p', { class: 'page-label' }, `Hoja ${i + 1}`),
            h(
              'div',
              { class: 'page-tools no-drag' },
              h('button', { class: 'icon-btn', title: 'Ajustar bordes', 'aria-label': 'Ajustar bordes', onClick: () => editExisting(p) }, icon('recortar')),
              h('button', { class: 'icon-btn', title: 'Girar', 'aria-label': 'Girar hoja', onClick: () => { p.rotate = (p.rotate + 90) % 360; showList(); } }, icon('girar')),
              h('button', { class: 'icon-btn danger', title: 'Quitar', 'aria-label': 'Quitar hoja', onClick: () => { pages = pages.filter((x) => x !== p); showList(); } }, icon('borrar')),
            ),
          ),
        ),
      );
      const work = h(
        'section',
        { class: 'work' },
        tip('mano', 'Arrastra las hojas para ordenarlas. Toca una para ajustar sus bordes.'),
        h(
          'div',
          { class: 'toolbar' },
          h('button', { class: 'btn btn-primary', onClick: canShoot ? takePhoto : pickPhotos }, icon(canShoot ? 'camara' : 'fotos'), canShoot ? 'Sacar otra foto' : 'Agregar otra foto'),
          canShoot && h('button', { class: 'btn btn-soft', onClick: pickPhotos }, icon('fotos'), touch ? 'Elegir de la galería' : 'Elegir fotos'),
        ),
        grid,
        h('div', { class: 'options' }, h('div', { class: 'option-group' }, h('h3', {}, 'Tamaño de la hoja'), choice(
          [
            { value: 'a4', label: 'A4' },
            { value: 'carta', label: 'Carta' },
            { value: 'foto', label: 'Igual a lo escaneado' },
          ],
          sheet,
          (v) => (sheet = v),
          { className: 'compact' },
        ))),
        camInput,
        galInput,
      );
      bindDrop(work, (fl) => addMany([...fl].filter(isImageFile)));
      shell.main.replaceChildren(work);
      shell.setActions(
        h('p', { class: 'action-info' }, plural(pages.length, 'hoja', 'hojas')),
        h('button', { class: 'btn btn-primary btn-lg', onClick: build }, icon('descargar'), 'Crear PDF'),
      );
    }

    async function build() {
      const bytes = await runJob('Armando el PDF…', async (b) => {
        const out = await PDFLib.PDFDocument.create();
        for (let i = 0; i < pages.length; i++) {
          b.progress(i, pages.length, `Hoja ${i + 1} de ${pages.length}`);
          const p = pages[i];
          let jpg = new Uint8Array(await p.blob.arrayBuffer());
          let w = p.w, hh = p.h;
          if (p.rotate) {
            const bmp = await createImageBitmap(p.blob);
            const c0 = document.createElement('canvas');
            c0.width = bmp.width;
            c0.height = bmp.height;
            c0.getContext('2d').drawImage(bmp, 0, 0);
            const c = rotateCanvas(c0, p.rotate);
            jpg = new Uint8Array(await (await canvasToBlob(c, 'image/jpeg', 0.85)).arrayBuffer());
            w = c.width;
            hh = c.height;
          }
          const img = await out.embedJpg(jpg);
          let pw, ph;
          if (sheet === 'foto') {
            pw = (w * 72) / 200;
            ph = (hh * 72) / 200;
          } else {
            [pw, ph] = SHEETS[sheet];
            if (w > hh) [pw, ph] = [ph, pw];
          }
          const k = Math.min(pw / w, ph / hh);
          out.addPage([pw, ph]).drawImage(img, { x: (pw - w * k) / 2, y: (ph - hh * k) / 2, width: w * k, height: hh * k });
          await nextFrame();
        }
        out.setProducer('PDF Fácil');
        out.setCreator('PDF Fácil');
        return out.save();
      });
      if (!bytes) return;
      shell.setStep(3);
      finish({
        blob: pdfBlob(bytes),
        name: `Escaneo ${new Date().toLocaleDateString('es-CL').replaceAll('/', '-')}.pdf`,
        extra: h('p', { class: 'small' }, '¿Quieres poder buscar y copiar el texto? Toca "Seguir con este PDF" y elige "Texto buscable".'),
        onMore: showList,
        onMenu: ctx.goMenu,
      });
    }

    // ---------- Inicio ----------
    function showStart() {
      shell.setStep(1);
      const zone = h(
        'div',
        { class: 'dropzone scan-start' },
        h('div', { class: 'dropzone-icon' }, icon('escanear')),
        h('p', { class: 'dropzone-title' }, canShoot ? 'Saca una foto a la hoja' : 'Elige la foto de una hoja'),
        h('div', { class: 'scan-start-actions' },
          canShoot && h('button', { class: 'btn btn-primary btn-lg', onClick: takePhoto }, icon('camara'), touch ? 'Sacar foto' : 'Usar la cámara'),
          h('button', { class: `btn ${canShoot ? 'btn-soft' : 'btn-primary'} btn-lg`, onClick: pickPhotos }, icon('fotos'), touch ? 'Elegir de la galería' : 'Elegir fotos'),
        ),
        h('ul', { class: 'scan-tips' },
          h('li', {}, 'Pon la hoja sobre una mesa oscura.'),
          h('li', {}, 'Con buena luz, y que se vea la hoja entera.'),
          h('li', {}, canShoot ? 'Después puedes agregar más hojas.' : 'Desde el celular se abre la cámara directo.')),
        camInput,
        galInput,
      );
      bindDrop(zone, (fl) => {
        const fs = [...fl].filter(isImageFile);
        if (fs.length === 1) editNew(fs[0]);
        else if (fs.length) addMany(fs);
      });
      shell.main.replaceChildren(zone);
      shell.setActions();
    }

    showStart();
    if (ctx.initialFiles?.length) addMany(ctx.initialFiles);
  },
};
