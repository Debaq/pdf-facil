// Verificar las firmas digitales de un PDF recibido. Todo ocurre en este equipo.
import { h, icon, baseName, formatSize, plural, UserError } from '../util.js';
import { openPdf, lazyThumb } from '../pdf.js';
import { dropZone, runJob, finish, showError } from '../ui.js';
import { verifyPdfSignatures, buildReport, fmtDateTime } from '../verificarfirmas.js';

export default {
  id: 'verificar',
  title: 'Verificar firmas',
  desc: 'Revisa si un PDF tiene firma digital y si es válida',
  icon: 'verificar',
  color: '#0f766e',
  accepts: 'pdf',

  render(shell, ctx) {
    let src = null;
    let result = null;
    const isPdf = (f) => /\.pdf$/i.test(f.name) || f.type === 'application/pdf';

    async function open(files) {
      const f = files[0];
      const r = await runJob('Revisando las firmas…', async () => {
        try {
          const bytes = new Uint8Array(await f.arrayBuffer());
          if (!/%PDF-/.test(String.fromCharCode(...bytes.subarray(0, 1024)))) {
            showError(new UserError(`"${f.name}" no parece un PDF de verdad.`));
            return null;
          }
          const res = await verifyPdfSignatures(bytes);
          // La miniatura es un lujo: si el PDF no se puede dibujar (ej. tiene contraseña), igual se muestran las firmas.
          let s = { name: f.name, size: f.size, numPages: 0, doc: null };
          try { s = await openPdf(f); } catch { /* sin miniatura */ }
          return { res, s };
        } catch (e) {
          showError(e);
          return null;
        }
      });
      if (!r) return;
      src = r.s;
      result = r.res;
      draw();
    }

    const zone = dropZone({
      accept: 'application/pdf,.pdf',
      multiple: false,
      title: 'Elige el PDF que quieres revisar',
      hint: 'Te digo si tiene firmas digitales, de quién son y si siguen siendo válidas.',
      filter: isPdf,
      onFiles: open,
    });

    const row = (k, v) => v && h('div', { class: 'vf-row' }, h('span', {}, k), h('strong', {}, v));
    const note = (kind, text) => h('p', { class: `vf-note ${kind}` }, icon(kind === 'good' ? 'check' : 'aviso'), h('span', {}, text));

    function card(s, i, total) {
      const cls = s.status === 'ok' ? 'ok' : s.status === 'bad' ? 'bad' : 'unk';
      const now = new Date();
      const notes = [];
      if (s.kind === 'firma') {
        if (s.validAtSigning === true) notes.push(note('good', 'El certificado estaba vigente cuando se firmó.'));
        if (s.validAtSigning === false) notes.push(note('warn', 'El certificado NO estaba vigente en la fecha de la firma.'));
        if (s.to && now > s.to && s.validAtSigning !== false) notes.push(note('soft', 'Hoy el certificado ya venció. Es normal: lo que importa es que estaba vigente al firmar.'));
        if (s.selfSigned) notes.push(note('soft', 'Es un certificado propio, no lo emitió una entidad certificadora. Sirve para saber que el documento no cambió, pero no prueba por sí solo la identidad.'));
      }
      if (s.laterChanges) {
        notes.push(note('warn', s.laterSignatures
          ? 'Después de esta firma se agregaron cambios al archivo (por ejemplo otra firma o anotaciones). Mira abajo las firmas que vienen después.'
          : 'Después de esta firma se agregaron cambios al archivo (por ejemplo otra firma o anotaciones). Esos cambios no están cubiertos por esta firma.'));
      }
      return h(
        'article',
        { class: `vf-card ${cls}` },
        h(
          'div',
          { class: 'vf-head' },
          icon(s.status === 'ok' ? 'check' : s.status === 'bad' ? 'cerrar' : 'aviso', 'vf-badge'),
          h('div', {}, h('p', { class: 'vf-kicker' }, s.kind === 'timestamp' ? 'Sello de tiempo' : total > 1 ? `Firma ${i + 1} de ${total}` : 'Firma'), h('p', { class: 'vf-headline' }, s.headline)),
        ),
        h(
          'div',
          { class: 'vf-rows' },
          row('A nombre de', s.name),
          row('RUT', s.rut),
          row('Organización', s.org),
          row('Correo', s.email),
          row('Certificado emitido por', s.issuer && s.issuer + (s.selfSigned ? ' (certificado propio)' : '')),
          row('Firmada el', s.signedAt ? fmtDateTime(s.signedAt) : ''),
          row('El certificado vale', s.fromText ? `del ${s.fromText} al ${s.toText}` : ''),
          row('Motivo', s.reason),
          row('Lugar', s.location),
        ),
        notes.length ? h('div', { class: 'vf-notes' }, notes) : null,
      );
    }

    function summary() {
      const sigs = result.signatures;
      if (!sigs.length) {
        return h(
          'div',
          { class: 'vf-summary none' },
          icon('aviso', 'vf-sum-ico'),
          h('div', {}, h('h2', {}, 'Este PDF no tiene firmas digitales'), h('p', {}, 'Una firma dibujada o escaneada no es una firma digital.'), result.empty ? h('p', { class: 'muted small' }, 'Tiene un espacio para firmar, pero está vacío (nadie ha firmado).') : null),
        );
      }
      const bad = sigs.filter((s) => s.status === 'bad').length;
      const ok = sigs.filter((s) => s.status === 'ok').length;
      const cls = bad ? 'bad' : ok === sigs.length ? 'ok' : 'unk';
      const title = bad
        ? (sigs.length === 1 ? 'La firma NO es válida' : `${plural(bad, 'firma NO es válida', 'firmas NO son válidas')}`)
        : ok === sigs.length
          ? (sigs.length === 1 ? 'La firma es válida' : `Las ${sigs.length} firmas son válidas`)
          : 'No se pudo comprobar todo';
      const sub = bad
        ? 'El documento fue modificado o la firma está dañada. No te fíes de este archivo.'
        : ok === sigs.length
          ? (sigs.some((s) => s.laterChanges && !s.laterSignatures) ? 'Lo que se firmó está intacto, pero después de firmar se agregaron cambios al archivo (mira el aviso abajo).' : 'Este PDF no cambió desde que se firmó.')
          : 'Algunas firmas usan un formato que esta herramienta no sabe revisar.';
      return h(
        'div',
        { class: `vf-summary ${cls}` },
        icon(bad ? 'cerrar' : ok === sigs.length ? 'check' : 'aviso', 'vf-sum-ico'),
        h('div', {}, h('p', { class: 'vf-count' }, `Este PDF tiene ${plural(sigs.length, 'firma digital', 'firmas digitales')}`), h('h2', {}, title), h('p', {}, sub)),
      );
    }

    async function report() {
      const out = await runJob('Preparando el informe…', async () => {
        try { return await buildReport(src.name, result); } catch (e) { showError(e); return null; }
      });
      if (!out) return;
      shell.setStep(3);
      finish({
        blob: new Blob([out], { type: 'application/pdf' }),
        name: `${baseName(src.name)} (informe de firmas).pdf`,
        onMore: () => shell.setStep(2),
        onMenu: ctx.goMenu,
      });
    }

    const work = h('section', { class: 'work vf-work' });

    function draw() {
      if (!src) {
        shell.setStep(1);
        shell.main.replaceChildren(zone);
        shell.setActions();
        return;
      }
      shell.setStep(2);
      const thumb = h('div', { class: 'thumb' });
      if (src.doc) lazyThumb(thumb, src, 1, 160);
      const sigs = result.signatures;
      work.replaceChildren(
        h(
          'div',
          { class: 'file-summary' },
          src.doc ? h('div', { class: 'thumb-wrap' }, thumb) : null,
          h('div', {}, h('p', { class: 'file-name' }, src.name), h('p', { class: 'muted' }, `${formatSize(src.size)}${src.numPages ? ` · ${plural(src.numPages, 'página', 'páginas')}` : ''}`), h('button', { class: 'btn btn-ghost', onClick: () => { src = null; result = null; draw(); } }, 'Revisar otro PDF')),
        ),
        summary(),
        ...sigs.map((s, i) => card(s, i, sigs.length)),
        h(
          'div',
          { class: 'tip vf-honest' },
          icon('mano'),
          h('p', {}, h('strong', {}, 'Lo que esta revisión no puede saber. '), 'Comprobé que el documento no cambió y a nombre de quién está la firma, pero no puedo saber si quien emitió el certificado es una entidad de confianza (no tengo una lista de autoridades). Si el documento es importante, ábrelo también en Adobe Acrobat o pregunta a quien lo emitió.'),
        ),
      );
      if (shell.main.firstChild !== work) shell.main.replaceChildren(work);
      shell.setActions(
        h('p', { class: 'action-info' }, sigs.length ? plural(sigs.length, 'firma revisada', 'firmas revisadas') : 'Sin firmas digitales'),
        h('button', { class: 'btn btn-primary btn-lg', onClick: report }, icon('descargar'), 'Descargar informe'),
      );
    }

    draw();
    if (ctx.initialFiles?.length) open(ctx.initialFiles);
  },
};
