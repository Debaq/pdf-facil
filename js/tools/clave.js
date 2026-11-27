// Poner o quitar la contraseña de un PDF. Detecta solo cuál de las dos corresponde.
import { h, icon, baseName, formatSize } from '../util.js';
import { openPdf, pdfBlob, NeedsPassword, lazyThumb } from '../pdf.js';
import { dropZone, runJob, finish, showError } from '../ui.js';

export default {
  id: 'clave',
  title: 'Contraseña',
  desc: 'Poner o quitar la contraseña de un PDF',
  icon: 'candado',
  color: '#b91c1c',
  accepts: 'pdf',

  render(shell, ctx) {
    let file = null;
    let locked = false;
    let src = null; // solo si no tiene contraseña (para la miniatura)
    const isPdf = (f) => /\.pdf$/i.test(f.name) || f.type === 'application/pdf';

    async function open(files) {
      const f = files[0];
      const r = await runJob('Abriendo…', async () => {
        try {
          return { src: await openPdf(f, { allowLocked: true }) };
        } catch (e) {
          if (e instanceof NeedsPassword) return { locked: true };
          showError(e);
          return null;
        }
      });
      if (!r) return;
      file = f;
      locked = !!r.locked;
      src = r.src || null;
      draw();
    }

    function passInput(placeholder) {
      const input = h('input', { type: 'password', class: 'input big', placeholder, autocomplete: 'new-password' });
      const eye = h('button', { class: 'icon-btn', type: 'button', title: 'Mostrar u ocultar', 'aria-label': 'Mostrar contraseña', onClick: () => (input.type = input.type === 'password' ? 'text' : 'password') }, icon('ojo'));
      return { input, el: h('div', { class: 'pass-field' }, input, eye) };
    }

    function fileCard(lockedNow) {
      const thumb = h('div', { class: 'thumb' });
      if (src) lazyThumb(thumb, src, 1, 200);
      else thumb.append(h('div', { class: 'locked-thumb' }, icon('candado')));
      return h(
        'div',
        { class: 'file-summary' },
        h('div', { class: 'thumb-wrap' }, thumb),
        h(
          'div',
          {},
          h('p', { class: 'file-name' }, file.name),
          h('p', { class: 'muted' }, formatSize(file.size)),
          h('p', { class: `lock-state ${lockedNow ? 'on' : 'off'}` }, icon(lockedNow ? 'candado' : 'abierto'), lockedNow ? 'Tiene contraseña' : 'No tiene contraseña'),
          h('button', { class: 'btn btn-ghost', onClick: () => { file = null; draw(); } }, 'Usar otro PDF'),
        ),
      );
    }

    async function remove(pass, errEl) {
      errEl.textContent = '';
      if (!pass) return (errEl.textContent = 'Escribe la contraseña.');
      const bytes = await runJob('Quitando la contraseña…', async () => {
        try {
          await openPdf(file, { password: pass, allowLocked: true }); // comprueba la contraseña
          const { decrypt } = await import('../qpdf.js');
          return await decrypt(new Uint8Array(await file.arrayBuffer()), pass);
        } catch (e) {
          if (e instanceof NeedsPassword || /correcta/.test(e.message)) {
            errEl.textContent = 'Esa contraseña no es la correcta. Revisa mayúsculas y minúsculas.';
            return null;
          }
          throw e;
        }
      });
      if (!bytes) return;
      shell.setStep(3);
      finish({ blob: pdfBlob(bytes), name: `${baseName(file.name)} (sin contraseña).pdf`, extra: h('p', { class: 'small' }, 'Ahora se abre sin pedir contraseña.'), onMore: () => shell.setStep(2), onMenu: ctx.goMenu });
    }

    async function add(p1, p2, errEl) {
      errEl.textContent = '';
      if (p1.length < 4) return (errEl.textContent = 'La contraseña debe tener al menos 4 letras o números.');
      if (p1 !== p2) return (errEl.textContent = 'Las dos contraseñas no son iguales. Escríbelas de nuevo.');
      const bytes = await runJob('Poniendo la contraseña…', async () => {
        const { encrypt } = await import('../qpdf.js');
        return encrypt(src.bytes, p1);
      });
      if (!bytes) return;
      shell.setStep(3);
      finish({ blob: pdfBlob(bytes), name: `${baseName(file.name)} (con contraseña).pdf`, extra: h('p', { class: 'small' }, 'Al abrirlo, va a pedir la contraseña.'), onMore: () => shell.setStep(2), onMenu: ctx.goMenu });
    }

    const zone = dropZone({
      accept: 'application/pdf,.pdf',
      multiple: false,
      title: 'Elige el PDF',
      hint: 'Si tiene contraseña, te ayudo a quitarla. Si no tiene, te ayudo a ponerle una.',
      filter: isPdf,
      onFiles: open,
    });

    function draw() {
      if (!file) {
        shell.setStep(1);
        shell.main.replaceChildren(zone);
        shell.setActions();
        return;
      }
      shell.setStep(2);
      const err = h('p', { class: 'field-error', role: 'alert' });
      if (locked) {
        const p = passInput('Contraseña del PDF');
        const go = () => remove(p.input.value, err);
        p.input.addEventListener('keydown', (e) => e.key === 'Enter' && go());
        shell.main.replaceChildren(
          h('section', { class: 'work narrow' }, fileCard(true), h('h3', {}, 'Escribe la contraseña para quitársela'), p.el, err,
            h('p', { class: 'muted small' }, 'Necesitas saber la contraseña: esto no sirve para abrir PDF ajenos.')),
        );
        shell.setActions(h('button', { class: 'btn btn-primary btn-lg', onClick: go }, icon('abierto'), 'Quitar contraseña y descargar'));
        setTimeout(() => p.input.focus(), 50);
      } else {
        const a = passInput('Contraseña nueva');
        const b = passInput('Repite la contraseña');
        const go = () => add(a.input.value, b.input.value, err);
        b.input.addEventListener('keydown', (e) => e.key === 'Enter' && go());
        shell.main.replaceChildren(
          h('section', { class: 'work narrow' }, fileCard(false), h('h3', {}, 'Elige una contraseña'), a.el, b.el, err,
            h('div', { class: 'notice' }, icon('aviso'), h('p', {}, h('strong', {}, 'Anótala en un lugar seguro. '), 'Si la olvidas, nadie podrá abrir el PDF, ni siquiera con esta herramienta.'))),
        );
        shell.setActions(h('button', { class: 'btn btn-primary btn-lg', onClick: go }, icon('candado'), 'Poner contraseña y descargar'));
        setTimeout(() => a.input.focus(), 50);
      }
    }

    draw();
    if (ctx.initialFiles?.length) open(ctx.initialFiles);
  },
};
