// Cámara en vivo (webcam del PC o cámara del celular) para el escáner.
// Muestra un contorno cuando ve una hoja, y al sacar la foto devuelve un File.
import { h, icon, toast } from './util.js';
import { modal } from './ui.js';
import { detectQuad, defaultQuad } from './scan.js';

export const hasCamera = () => !!navigator.mediaDevices?.getUserMedia && window.isSecureContext;
const touch = matchMedia('(pointer: coarse)').matches;
const AUTO_KEY = 'pdffacil.camara.auto';

function cameraError(e) {
  const n = e?.name;
  if (n === 'NotAllowedError' || n === 'SecurityError') return 'No diste permiso para usar la cámara. Puedes activarlo en el candado de la barra de direcciones.';
  if (n === 'NotFoundError' || n === 'OverconstrainedError') return 'No encontré ninguna cámara en este equipo. Puedes elegir una foto.';
  if (n === 'NotReadableError') return 'La cámara está ocupada por otro programa (¿una videollamada?). Ciérralo e intenta de nuevo.';
  return 'No se pudo abrir la cámara. Puedes elegir una foto.';
}

// Se pide la mayor resolución posible (4K); el navegador entrega la mejor que tenga la cámara.
const SIZE = { width: { ideal: 3840 }, height: { ideal: 2160 } };

const isDefault = (q) => JSON.stringify(q) === JSON.stringify(defaultQuad());

/**
 * Abre la cámara. Resuelve con un File (JPEG), o null si se cancela.
 * Con { many: true } la ventana NO se cierra entre fotos: cada disparo se acumula (contador y
 * miniatura de la última) y "Terminar" resuelve con un arreglo de File (vacío si no hubo ninguna).
 * "Descartar todo" resuelve null (Escape con fotos hechas equivale a Terminar).
 */
export function capturePhoto({ many = false } = {}) {
  return new Promise(async (resolve) => {
    let stream = null;
    let devices = [];
    let current = 0;
    let done = false;
    let timer = null;
    const burst = many;
    // Disparo automático cuando la hoja está quieta (solo en "varias hojas"). Se recuerda; en el celular parte encendido.
    const savedAuto = localStorage.getItem(AUTO_KEY);
    let auto = savedAuto === null ? touch : savedAuto === '1';
    let imageCapture = null; // foto a resolución completa (Chrome en Android); si no, se usa el cuadro del video
    let shooting = false;
    const shots = []; // File[]
    let thumbUrl = null;
    let still = { q: null, since: 0, armed: true, shotQ: null };

    const video = h('video', { class: 'cam-video', autoplay: true, playsinline: true, muted: true });
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 1 1');
    svg.setAttribute('preserveAspectRatio', 'none');
    svg.setAttribute('class', 'cam-outline');
    const poly = document.createElementNS(NS, 'polygon');
    svg.append(poly);
    const status = h('p', { class: 'cam-status' }, 'Abriendo la cámara…');
    const switchBtn = h('button', { class: 'btn btn-soft', hidden: true, onClick: () => start((current + 1) % devices.length) }, icon('girar'), 'Cambiar cámara');
    const shootBtn = h('button', { class: 'btn btn-primary btn-lg cam-shoot', disabled: true, onClick: shoot }, icon('camara'), 'Sacar foto');
    const cancelBtn = h('button', { class: 'btn btn-ghost', onClick: () => finish(null) }, 'Cancelar');
    const doneBtn = h('button', { class: 'btn btn-primary btn-lg cam-done', hidden: !burst, onClick: () => finish(shots.slice()) }, icon('check'), 'Terminar');
    const counter = h('strong', { class: 'cam-count' }, '');
    const thumb = h('img', { class: 'cam-thumb', alt: 'Última hoja', hidden: true });
    const autoBox = h('input', { type: 'checkbox', checked: auto });
    const autoRow = h('label', { class: 'check-row cam-opt', hidden: !burst }, autoBox, h('span', {}, 'Sacar sola cuando la hoja esté quieta'));
    const batch = h('div', { class: 'cam-batch', hidden: true }, thumb, counter);
    autoBox.addEventListener('change', () => {
      auto = autoBox.checked;
      localStorage.setItem(AUTO_KEY, auto ? '1' : '0');
      still = { q: null, since: 0, armed: true, shotQ: null };
    });
    function refreshUi() {
      const n = shots.length;
      batch.hidden = !n;
      counter.textContent = n === 1 ? '1 escaneo' : `${n} escaneos`;
      doneBtn.replaceChildren(icon('check'), n ? `Terminar (${n})` : 'Terminar');
      cancelBtn.textContent = n ? 'Descartar todo' : 'Cancelar';
      shootBtn.lastChild.textContent = n ? 'Sacar otra hoja' : 'Sacar foto';
    }

    const m = modal(
      h(
        'div',
        { class: 'cam' },
        h('div', { class: 'cam-view' }, video, svg),
        status,
        h('div', { class: 'cam-opts' }, autoRow),
        batch,
        h('div', { class: 'result-actions' }, cancelBtn, switchBtn, shootBtn, doneBtn),
      ),
      { className: `modal-cam${touch ? ' cam-full' : ''}`, dismissable: false },
    );

    const onKey = (e) => {
      if ((e.key === ' ' || e.key === 'Enter') && !shootBtn.disabled) {
        e.preventDefault();
        shoot();
      } else if (e.key === 'Escape') finish(burst && shots.length ? shots.slice() : null);
    };
    document.addEventListener('keydown', onKey);

    function stop() {
      clearInterval(timer);
      stream?.getTracks().forEach((t) => t.stop());
      stream = null;
    }

    function finish(file) {
      if (done) return;
      done = true;
      stop();
      document.removeEventListener('keydown', onKey);
      if (thumbUrl) URL.revokeObjectURL(thumbUrl);
      m.close();
      resolve(file);
    }

    // Mira la imagen cada tanto y dibuja el contorno de la hoja si la encuentra.
    const probe = document.createElement('canvas');
    function watch() {
      clearInterval(timer);
      timer = setInterval(() => {
        if (!video.videoWidth) return;
        const k = 360 / Math.max(video.videoWidth, video.videoHeight);
        probe.width = Math.round(video.videoWidth * k);
        probe.height = Math.round(video.videoHeight * k);
        probe.getContext('2d').drawImage(video, 0, 0, probe.width, probe.height);
        const q = detectQuad(probe);
        const found = !isDefault(q);
        poly.setAttribute('points', found ? q.map(([x, y]) => `${x},${y}`).join(' ') : '');
        status.textContent = found ? (auto ? 'Hoja encontrada. Quieta un momento y se saca sola.' : 'Hoja encontrada. Saca la foto cuando esté quieta.') : 'Pon la hoja frente a la cámara, sobre algo oscuro.';
        status.classList.toggle('ok', found);
        if (auto && burst) autoShoot(found ? q : null);
      }, 350);
    }

    // Disparo automático: el contorno se mantiene quieto ~1,5 s. Después de sacar, espera a que
    // la hoja se cambie (se pierda o se mueva bastante) antes de volver a disparar.
    const moved = (a, b) => (a && b ? Math.max(...a.map((p, i) => Math.hypot(p[0] - b[i][0], p[1] - b[i][1]))) : Infinity);
    function autoShoot(q) {
      if (!q) { still = { q: null, since: 0, armed: true, shotQ: null }; return; }
      if (!still.armed && moved(q, still.shotQ) > 0.06) still.armed = true;
      if (!still.q || moved(q, still.q) > 0.015) { still.q = q; still.since = performance.now(); return; }
      if (still.armed && performance.now() - still.since >= 1500 && !shootBtn.disabled) {
        still.armed = false;
        still.shotQ = q;
        shoot();
      }
    }

    async function start(i = 0) {
      stop();
      shootBtn.disabled = true;
      try {
        const constraints = devices[i]?.deviceId
          ? { video: { deviceId: { exact: devices[i].deviceId }, ...SIZE } }
          : { video: { facingMode: { ideal: 'environment' }, ...SIZE } };
        stream = await navigator.mediaDevices.getUserMedia({ ...constraints, audio: false });
      } catch (e) {
        if (done) return;
        toast(cameraError(e), 'error');
        finish(null);
        return;
      }
      if (done) return stop();
      current = i;
      imageCapture = null;
      try {
        const track = stream.getVideoTracks()[0];
        if (typeof ImageCapture === 'function' && track) imageCapture = new ImageCapture(track);
      } catch { imageCapture = null; }
      video.srcObject = stream;
      await video.play().catch(() => {});
      // Ya con permiso, se puede saber cuántas cámaras hay.
      if (!devices.length) {
        devices = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput');
        const active = stream.getVideoTracks()[0]?.getSettings().deviceId;
        current = Math.max(0, devices.findIndex((d) => d.deviceId === active));
      }
      switchBtn.hidden = devices.length < 2;
      shootBtn.disabled = false;
      status.textContent = 'Pon la hoja frente a la cámara, sobre algo oscuro.';
      watch();
    }

    /** Cuadro actual del video como JPEG. */
    function frameBlob() {
      const c = document.createElement('canvas');
      c.width = video.videoWidth;
      c.height = video.videoHeight;
      c.getContext('2d').drawImage(video, 0, 0);
      return new Promise((r) => c.toBlob(r, 'image/jpeg', 0.92));
    }

    async function shoot() {
      if (!video.videoWidth || shooting) return;
      shooting = true;
      shootBtn.disabled = true;
      m.el.classList.remove('flash');
      void m.el.offsetWidth;
      m.el.classList.add('flash');
      let blob = null;
      // Foto a resolución completa del sensor cuando se puede (más nítida que el video).
      if (imageCapture) {
        try {
          const b = await imageCapture.takePhoto();
          if (b?.size) blob = b;
        } catch { imageCapture = null; }
      }
      blob ??= await frameBlob();
      shooting = false;
      if (done) return;
      shootBtn.disabled = false;
      const file = new File([blob], `camara-${Date.now()}.jpg`, { type: blob.type || 'image/jpeg' });
      if (!burst) return finish(file);
      shots.push(file);
      if (thumbUrl) URL.revokeObjectURL(thumbUrl);
      thumbUrl = URL.createObjectURL(blob);
      thumb.src = thumbUrl;
      thumb.hidden = false;
      refreshUi();
    }

    start();
  });
}
