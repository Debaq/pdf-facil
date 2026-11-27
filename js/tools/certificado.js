// Firmar un PDF con tu certificado digital (.p12 / .pfx). Todo ocurre en este equipo.
import { h, icon, baseName, formatSize, UserError } from '../util.js';
import { openPdf, pdfBlob, lazyThumb } from '../pdf.js';
import { dropZone, runJob, finish, showError, choice } from '../ui.js';
import { readP12, signPdf, inspectPdf } from '../firmacert.js';
import { savedSignatures } from '../firma-pad.js';

const CORNERS = [
  { value: 'abajo-der', label: 'Abajo a la derecha' },
  { value: 'abajo-izq', label: 'Abajo a la izquierda' },
  { value: 'arriba-der', label: 'Arriba a la derecha' },
  { value: 'arriba-izq', label: 'Arriba a la izquierda' },
];

export default {
  id: 'certificado',
  title: 'Firmar con certificado',
  desc: 'Firma digital con tu certificado .p12 o .pfx',
  icon: 'certificado',
  color: '#1e40af',
  accepts: 'pdf',

  render(shell, ctx) {
    let src = null;
    let nsig = 0;
    let p12File = null;
    let cert = null; // { cert, key, chain, info }
    let visible = true;
    let page = 1;
    let corner = 'abajo-der';
    let useSig = false;
    let sigIdx = 0;
    let reason = '';
    const isPdf = (f) => /\.pdf$/i.test(f.name) || f.type === 'application/pdf';

    async function open(files) {
      const r = await runJob('Abriendo…', async () => {
        try {
          const s = await openPdf(files[0]);
          const meta = await inspectPdf(s.bytes, s.name);
          return { s, meta };
        } catch (e) {
          showError(e);
          return null;
        }
      });
      if (!r) return;
      src = r.s;
      nsig = r.meta.signatures;
      page = src.numPages;
      draw();
    }

    // ---- Certificado
    const fileInput = h('input', { type: 'file', accept: '.p12,.pfx,application/x-pkcs12', hidden: true });
    const passInput = h('input', { type: 'password', class: 'input big', placeholder: 'Clave de tu certificado', autocomplete: 'off', 'aria-label': 'Clave del certificado' });
    const eye = h('button', { class: 'icon-btn', type: 'button', title: 'Mostrar u ocultar', 'aria-label': 'Mostrar clave', onClick: () => (passInput.type = passInput.type === 'password' ? 'text' : 'password') }, icon('ojo'));
    const certMsg = h('div', { class: 'cert-msg', 'aria-live': 'polite' });
    const certName = h('p', { class: 'muted' });
    const readBtn = h('button', { class: 'btn btn-primary', onClick: readCert }, icon('candado'), 'Abrir mi certificado');
    fileInput.addEventListener('change', () => {
      p12File = fileInput.files[0] || null;
      fileInput.value = '';
      cert = null;
      certMsg.replaceChildren();
      certName.textContent = p12File ? p12File.name : '';
      refresh();
      if (p12File) passInput.focus();
    });
    passInput.addEventListener('keydown', (e) => e.key === 'Enter' && readCert());
    passInput.addEventListener('input', () => { if (cert) { cert = null; certMsg.replaceChildren(); refresh(); } });

    async function readCert() {
      if (!p12File) return fileInput.click();
      certMsg.replaceChildren();
      const r = await runJob('Abriendo tu certificado…', async () => {
        try {
          return await readP12(p12File, passInput.value);
        } catch (e) {
          certMsg.replaceChildren(h('div', { class: 'notice' }, icon('aviso'), h('p', {}, e instanceof UserError ? e.message : 'No se pudo abrir el certificado.')));
          if (!(e instanceof UserError)) console.error(e);
          return null;
        }
      });
      cert = r;
      if (r) showCert(r.info);
      refresh();
    }

    function showCert(i) {
      const row = (k, v) => v && h('div', { class: 'cert-row' }, h('span', {}, k), h('strong', {}, v));
      const bad = i.expired || i.notYet;
      certMsg.replaceChildren(
        h(
          'div',
          { class: `cert-card${bad ? ' bad' : ''}` },
          h('p', { class: 'cert-title' }, icon(bad ? 'alerta' : 'check'), bad ? (i.expired ? 'Este certificado está vencido' : 'Este certificado todavía no empieza a valer') : 'Certificado listo'),
          row('A nombre de', i.name),
          row('RUT', i.rut),
          row('Correo', i.email),
          row('Emitido por', i.issuer + (i.selfSigned ? ' (certificado propio, sin entidad reconocida)' : '')),
          row('Vale desde', i.fromText),
          row('Vale hasta', i.toText),
          bad && h('p', { class: 'cert-warn' }, i.expired ? `Venció el ${i.toText}. Una firma hecha con un certificado vencido no sirve: renuévalo con quien te lo emitió o usa otro.` : `Empieza a valer el ${i.fromText}.`),
        ),
      );
    }

    // ---- Apariencia
    const sigs = () => savedSignatures();
    const looks = h('div', { class: 'option-group' });
    function drawLooks() {
      const kids = [
        h('h3', {}, '¿Se ve la firma en la hoja?'),
        choice(
          [
            { value: 'si', label: 'Sí, con un recuadro', desc: 'Dice quién firmó y cuándo' },
            { value: 'no', label: 'No, solo firma por dentro', desc: 'El visor la muestra en su panel de firmas' },
          ],
          visible ? 'si' : 'no',
          (v) => { visible = v === 'si'; drawLooks(); },
        ),
      ];
      if (visible) {
        const pageSel = h('select', { class: 'input ins-select', 'aria-label': 'Página de la firma', onChange: (e) => (page = Number(e.target.value)) });
        for (let i = 1; i <= src.numPages; i++) pageSel.append(h('option', { value: i }, i === src.numPages ? `Página ${i} (la última)` : `Página ${i}`));
        pageSel.value = String(page);
        const cornerSel = h('select', { class: 'input ins-select', 'aria-label': 'Esquina de la firma', onChange: (e) => (corner = e.target.value) }, CORNERS.map((c) => h('option', { value: c.value }, c.label)));
        cornerSel.value = corner;
        kids.push(h('div', { class: 'cert-grid' }, h('label', { class: 'ins-field' }, h('span', {}, 'En la página'), pageSel), h('label', { class: 'ins-field' }, h('span', {}, 'En la esquina'), cornerSel)));
        const list = sigs();
        if (list.length) {
          const chk = h('input', { type: 'checkbox', checked: useSig });
          chk.addEventListener('change', () => { useSig = chk.checked; drawLooks(); });
          kids.push(h('label', { class: 'check-row' }, chk, h('span', {}, 'Incluir mi firma dibujada (la que guardaste en "Firmar")')));
          if (useSig) {
            const img = h('img', { class: 'cert-sig', src: list[Math.min(sigIdx, list.length - 1)].data, alt: 'Tu firma' });
            const row = h('div', { class: 'cert-sigs' }, list.map((s, i) => h('button', { class: `cert-sig-btn${i === sigIdx ? ' on' : ''}`, type: 'button', 'aria-label': `Firma ${i + 1}`, onClick: () => { sigIdx = i; drawLooks(); } }, h('img', { src: s.data, alt: '' }))));
            if (list.length > 1) kids.push(row); else kids.push(img);
          }
        }
      }
      looks.replaceChildren(...kids);
    }

    const goBtn = h('button', { class: 'btn btn-primary btn-lg', onClick: go }, icon('certificado'), 'Firmar y descargar');

    async function go() {
      const list = sigs();
      const out = await runJob('Firmando…', async () => {
        try {
          return await signPdf(src.bytes, src.name, {
            ...cert,
            reason: reason.trim(),
            visible: visible ? { page: page - 1, corner, signature: useSig && list.length ? list[Math.min(sigIdx, list.length - 1)].data : null } : null,
          });
        } catch (e) {
          showError(e);
          return null;
        }
      });
      if (!out) return;
      shell.setStep(3);
      finish({
        blob: pdfBlob(out),
        name: `${baseName(src.name)} (firmado).pdf`,
        extra: h('p', { class: 'small' }, 'Ábrelo en tu lector de PDF (Adobe, Okular, el navegador…) y mira el panel de firmas para comprobarla. No lo modifiques después: cualquier cambio invalida la firma.'),
        onMore: () => shell.setStep(2),
        onMenu: ctx.goMenu,
      });
    }

    const zone = dropZone({
      accept: 'application/pdf,.pdf',
      multiple: false,
      title: 'Elige el PDF que quieres firmar con tu certificado',
      hint: 'Necesitas tu archivo de certificado (.p12 o .pfx) y su clave.',
      filter: isPdf,
      onFiles: open,
    });

    const work = h('section', { class: 'work cert-work' });

    function refresh() {
      const bad = !cert || cert.info.expired || cert.info.notYet;
      goBtn.disabled = bad;
      readBtn.disabled = !p12File;
    }

    function draw() {
      if (!src) {
        shell.setStep(1);
        shell.main.replaceChildren(zone);
        shell.setActions();
        return;
      }
      shell.setStep(2);
      const thumb = h('div', { class: 'thumb' });
      lazyThumb(thumb, src, 1, 160);
      const reasonInput = h('input', { type: 'text', class: 'input cert-reason', placeholder: 'Ej: Apruebo el contrato', maxlength: '80', value: reason, 'aria-label': 'Motivo de la firma (opcional)' });
      reasonInput.addEventListener('input', () => (reason = reasonInput.value));
      drawLooks();
      work.replaceChildren(...[
        h(
          'div',
          { class: 'file-summary' },
          h('div', { class: 'thumb-wrap' }, thumb),
          h('div', {}, h('p', { class: 'file-name' }, src.name), h('p', { class: 'muted' }, `${formatSize(src.size)} · ${src.numPages} ${src.numPages === 1 ? 'página' : 'páginas'}`), h('button', { class: 'btn btn-ghost', onClick: () => { src = null; draw(); } }, 'Usar otro PDF')),
        ),
        nsig > 0 ? h('div', { class: 'notice ok' }, icon('check'), h('p', {}, `Este PDF ya tiene ${nsig === 1 ? 'una firma digital' : nsig + ' firmas digitales'}. Se agrega tu firma como otra más, sin tocar las anteriores: seguirán siendo válidas.`)) : null,
        h('div', { class: 'option-group' },
          h('h3', {}, '1. Tu certificado'),
          h('div', { class: 'notice ok cert-privacy' }, icon('candado'), h('p', {}, 'Tu certificado y tu clave se usan solo aquí, en este equipo. No se envían a ninguna parte y la clave no se guarda: al cerrar la página se olvida.')),
          h('div', { class: 'cert-pick' }, h('button', { class: 'btn btn-soft', onClick: () => fileInput.click() }, icon('subir'), p12File ? 'Elegir otro archivo' : 'Elegir mi archivo .p12 o .pfx'), certName, fileInput),
          h('div', { class: 'pass-field' }, passInput, eye),
          h('div', {}, readBtn),
          certMsg,
        ),
        looks,
        h('div', { class: 'option-group' }, h('h3', {}, 'Motivo (opcional)'), reasonInput),
        h(
          'div',
          { class: 'tip cert-honest' },
          icon('mano'),
          h('p', {}, h('strong', {}, 'Qué significa esta firma. '), 'Demuestra que el documento no se cambió después de firmar y quién lo firmó con este certificado. Que sea Firma Electrónica Avanzada depende de quién emitió tu certificado (un proveedor acreditado). Si el lector de PDF dice "identidad desconocida", es porque ese lector no reconoce a quien emitió el certificado; la firma igual protege el documento.'),
        ),
      ].filter(Boolean));
      if (shell.main.firstChild !== work) shell.main.replaceChildren(work);
      shell.setActions(h('p', { class: 'action-info' }, nsig ? 'Se agrega una firma más' : 'Una firma digital'), goBtn);
      refresh();
    }

    draw();
    if (ctx.initialFiles?.length) open(ctx.initialFiles);
  },
};
