// Tapar datos de verdad (redactar): lo tapado desaparece del archivo, no solo se cubre.
// Las páginas con algo tapado se convierten en imagen; las demás quedan intactas.
import { h, icon, baseName, plural, toast, newId, nextFrame } from '../util.js';
import { openPdf, pdfBlob, libDoc, renderPage, canvasToBlob, viewport1, pageTextItems } from '../pdf.js';
import { dropZone, runJob, finish, showError, tip } from '../ui.js';
import { createViewer, pointIn, rectToView } from '../viewer.js';

const DPI = 200;
// Minúsculas y sin tildes, letra por letra (mantiene las posiciones).
const fold = (s) => [...s].map((c) => c.normalize('NFD')[0].toLowerCase()).join('');

export default {
  id: 'tapar',
  title: 'Tapar datos',
  desc: 'Borrar de verdad un RUT, una dirección o un monto',
  icon: 'tapar',
  color: '#1f2937',
  accepts: 'pdf',

  render(shell, ctx) {
    let src = null;
    let viewer = null;
    let boxes = []; // { id, page, x0, y0, x1, y1 } en 0..1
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
      src = s;
      boxes = [];
      draw();
    }

    function drawBoxes() {
      if (!viewer?.vp) return;
      viewer.layer.replaceChildren(
        ...boxes
          .filter((b) => b.page === viewer.page)
          .map((b) =>
            h(
              'div',
              { class: 'redact', style: { left: `${b.x0 * 100}%`, top: `${b.y0 * 100}%`, width: `${(b.x1 - b.x0) * 100}%`, height: `${(b.y1 - b.y0) * 100}%` } },
              h('button', { class: 'item-del', title: 'Quitar', 'aria-label': 'Quitar', onPointerdown: (e) => e.stopPropagation(), onClick: () => { boxes = boxes.filter((x) => x !== b); refresh(); } }, icon('cerrar')),
            ),
          ),
      );
    }

    // Dibujar un recuadro arrastrando sobre la hoja
    function onDown(e) {
      if (e.target !== viewer.layer) return;
      e.preventDefault();
      const s = pointIn(viewer.layer, e);
      const box = h('div', { class: 'redact drawing' });
      viewer.layer.append(box);
      viewer.layer.setPointerCapture(e.pointerId);
      let cur = s;
      const place = () => {
        Object.assign(box.style, {
          left: `${Math.min(s.x, cur.x) * 100}%`,
          top: `${Math.min(s.y, cur.y) * 100}%`,
          width: `${Math.abs(cur.x - s.x) * 100}%`,
          height: `${Math.abs(cur.y - s.y) * 100}%`,
        });
      };
      const move = (ev) => {
        const p = pointIn(viewer.layer, ev);
        cur = { x: Math.max(0, Math.min(1, p.x)), y: Math.max(0, Math.min(1, p.y)) };
        place();
      };
      const end = () => {
        viewer.layer.removeEventListener('pointermove', move);
        viewer.layer.removeEventListener('pointerup', up);
        viewer.layer.removeEventListener('pointercancel', cancel);
      };
      // Cancelado (por ejemplo, entró un segundo dedo para hacer zoom): no se tapa nada.
      const cancel = () => {
        end();
        box.remove();
      };
      const up = () => {
        end();
        const b = { id: newId(), page: viewer.page, x0: Math.min(s.x, cur.x), y0: Math.min(s.y, cur.y), x1: Math.max(s.x, cur.x), y1: Math.max(s.y, cur.y) };
        if (b.x1 - b.x0 > 0.008 && b.y1 - b.y0 > 0.004) boxes.push(b);
        refresh();
      };
      viewer.layer.addEventListener('pointermove', move);
      viewer.layer.addEventListener('pointerup', up);
      viewer.layer.addEventListener('pointercancel', cancel);
    }

    async function search(text) {
      const q = fold(text.trim());
      if (q.length < 2) return toast('Escribe al menos 2 letras o números.', 'error');
      const found = await runJob('Buscando…', async (b) => {
        const add = [];
        for (let p = 1; p <= src.numPages; p++) {
          b.progress(p - 1, src.numPages);
          const vp = await viewport1(src, p);
          for (const it of await pageTextItems(src, p)) {
            const str = fold(it.str);
            const [, bb, cc, dd, e, f] = it.transform;
            if (Math.abs(bb) > 0.01) continue; // texto girado: se tapa a mano
            const fh = Math.hypot(cc, dd) || it.height || 10;
            for (let i = str.indexOf(q); i >= 0; i = str.indexOf(q, i + 1)) {
              const a = i / str.length;
              const z = (i + q.length) / str.length;
              const r = rectToView(vp, [e + it.width * a - 1, f - fh * 0.28, e + it.width * z + 1, f + fh * 0.92]);
              add.push({
                id: newId(),
                page: p,
                x0: Math.max(0, Math.min(r[0], r[2]) / vp.width),
                y0: Math.max(0, Math.min(r[1], r[3]) / vp.height),
                x1: Math.min(1, Math.max(r[0], r[2]) / vp.width),
                y1: Math.min(1, Math.max(r[1], r[3]) / vp.height),
              });
            }
          }
        }
        return add;
      });
      if (!found) return;
      if (!found.length) return toast(`No encontré "${text.trim()}" como texto en el PDF. Si es un escaneo, táparlo a mano.`, 'error');
      boxes.push(...found);
      refresh();
      const pages = new Set(found.map((b) => b.page)).size;
      toast(`Tapé ${plural(found.length, 'vez', 'veces')} "${text.trim()}" en ${plural(pages, 'página', 'páginas')}. Revisa que esté bien.`, 'ok');
      if (!found.some((b) => b.page === viewer.page)) viewer.goTo(found[0].page);
    }

    async function save() {
      const bytes = await runJob('Tapando…', async (b) => {
        const lib = await libDoc(src);
        const out = await PDFLib.PDFDocument.create();
        const pagesWith = new Set(boxes.map((x) => x.page));
        const keep = [];
        for (let p = 1; p <= src.numPages; p++) if (!pagesWith.has(p)) keep.push(p - 1);
        const copied = keep.length ? await out.copyPages(lib, keep) : [];
        let k = 0;
        for (let p = 1; p <= src.numPages; p++) {
          b.progress(p - 1, src.numPages, `Página ${p} de ${src.numPages}`);
          if (!pagesWith.has(p)) {
            out.addPage(copied[k++]);
            continue;
          }
          const vp = await viewport1(src, p);
          const canvas = await renderPage(src, p, { scale: DPI / 72, maxPixels: 20e6 });
          const g = canvas.getContext('2d');
          g.fillStyle = '#000';
          for (const x of boxes.filter((x) => x.page === p)) {
            g.fillRect(Math.floor(x.x0 * canvas.width), Math.floor(x.y0 * canvas.height), Math.ceil((x.x1 - x.x0) * canvas.width) + 1, Math.ceil((x.y1 - x.y0) * canvas.height) + 1);
          }
          const jpg = await canvasToBlob(canvas, 'image/jpeg', 0.9);
          canvas.width = canvas.height = 0;
          const img = await out.embedJpg(new Uint8Array(await jpg.arrayBuffer()));
          out.addPage([vp.width, vp.height]).drawImage(img, { x: 0, y: 0, width: vp.width, height: vp.height });
          await nextFrame();
        }
        // Sin datos ocultos del original (autor, título, programa…)
        out.setProducer('PDF Fácil');
        out.setCreator('PDF Fácil');
        b.progress(1, 1, 'Guardando…');
        return out.save();
      });
      if (!bytes) return;
      shell.setStep(3);
      finish({
        blob: pdfBlob(bytes),
        name: `${baseName(src.name)} (tapado).pdf`,
        extra: h('p', { class: 'small' }, 'Lo tapado ya no está en el archivo: no se puede destapar ni copiar.'),
        onMore: () => shell.setStep(2),
        onMenu: ctx.goMenu,
      });
    }

    function refresh() {
      drawBoxes();
      viewer?.refreshBadges();
      const pages = new Set(boxes.map((b) => b.page)).size;
      shell.setActions(
        h('p', { class: 'action-info' }, boxes.length ? `${plural(boxes.length, 'recuadro', 'recuadros')} en ${plural(pages, 'página', 'páginas')}` : 'Arrastra sobre la hoja para tapar'),
        h('button', { class: 'btn btn-primary btn-lg', disabled: !boxes.length, onClick: save }, icon('tapar'), 'Tapar y descargar'),
      );
    }

    const zone = dropZone({ accept: 'application/pdf,.pdf', multiple: false, title: 'Elige el PDF con datos que quieres tapar', filter: isPdf, onFiles: open });

    function draw() {
      if (!src) {
        shell.setStep(1);
        shell.main.replaceChildren(zone);
        shell.setActions();
        return;
      }
      shell.setStep(2);
      viewer = createViewer(src, {
        onPage: drawBoxes,
        compact: true,
        badge: (p) => {
          const n = boxes.filter((b) => b.page === p).length;
          return n ? String(n) : '';
        },
      });
      viewer.layer.addEventListener('pointerdown', onDown);
      viewer.layer.classList.add('drawable');
      const input = h('input', { type: 'text', class: 'input wide', placeholder: 'Ej: 12.345.678-9', 'aria-label': 'Texto a tapar' });
      const go = () => search(input.value);
      input.addEventListener('keydown', (e) => e.key === 'Enter' && go());
      const panel = h(
        'div',
        { class: 'side-panel' },
        tip('mano', 'Arrastra sobre la hoja para dibujar un recuadro negro encima de lo que quieres tapar.'),
        h('div', { class: 'option-group' }, h('h3', {}, 'O busca el dato'), h('p', { class: 'muted small' }, 'Se tapa en todas las páginas donde aparezca.'), input,
          h('button', { class: 'btn btn-soft', style: { marginTop: '10px' }, onClick: go }, icon('tapar'), 'Buscar y tapar')),
        h('button', { class: 'btn btn-ghost', onClick: () => { if (boxes.length) { boxes = []; refresh(); } } }, icon('deshacer'), 'Quitar todos los recuadros'),
        h('div', { class: 'notice' }, icon('aviso'), h('p', {}, 'Las páginas donde tapes algo quedan como imagen, para que el dato desaparezca de verdad. Las demás no cambian.')),
        h('button', { class: 'btn btn-ghost', onClick: () => { src = null; draw(); } }, 'Usar otro PDF'),
      );
      shell.main.replaceChildren(h('section', { class: 'split hoja-primero fill-screen' }, panel, viewer.el));
      refresh();
    }

    draw();
    if (ctx.initialFiles?.length) open(ctx.initialFiles);
  },
};
