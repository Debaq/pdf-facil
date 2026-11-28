// Leer en voz alta: el navegador lee el PDF párrafo por párrafo (speechSynthesis, local) y lo va resaltando en la hoja.
import { h, icon, plural, toast } from '../util.js';
import { openPdf } from '../pdf.js';
import { readDocText, emptyPages, setOcrPage } from '../textopdf.js';
import { ocrPages } from './ocr.js';
import { dropZone, runJob, showError, choice } from '../ui.js';
import { createViewer } from '../viewer.js';

const RATES = { lenta: 0.75, normal: 1, rapida: 1.3 };
const LANG_ORDER = ['es-CL', 'es-419', 'es-MX', 'es-AR', 'es-US', 'es-CO', 'es-PE', 'es-ES'];
const hasSynth = () => typeof window.speechSynthesis !== 'undefined' && typeof window.SpeechSynthesisUtterance !== 'undefined';

const isEs = (v) => /^es\b|^es[-_]/i.test(v.lang || '');
function langRank(v) {
  const i = LANG_ORDER.findIndex((l) => (v.lang || '').replace('_', '-').toLowerCase() === l.toLowerCase());
  return i < 0 ? LANG_ORDER.length : i;
}
/** Voces en español primero (es-CL, es-419… y las del equipo antes que las de internet), luego las demás. */
function sortVoices(list) {
  const es = list.filter(isEs).sort((a, b) => langRank(a) - langRank(b) || (b.localService ? 1 : 0) - (a.localService ? 1 : 0) || a.name.localeCompare(b.name));
  const rest = list.filter((v) => !isEs(v)).sort((a, b) => a.name.localeCompare(b.name));
  return { es, rest };
}

/** Parte un párrafo largo en trozos de frases (el navegador corta las lecturas muy largas). */
function chunks(text) {
  const parts = text.match(/[^.!?…;:]+[.!?…;:]*\s*/g) || [text];
  const out = [];
  let cur = '';
  for (const p of parts) {
    if (cur && (cur + p).length > 220) {
      out.push(cur.trim());
      cur = '';
    }
    cur += p;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

export default {
  id: 'voz',
  title: 'Leer en voz alta',
  desc: 'Que el equipo te lea el PDF en voz alta',
  icon: 'voz',
  color: '#7e22ce',
  accepts: 'pdf',

  render(shell, ctx) {
    let src = null;
    let doc = null;
    let viewer = null;
    let units = []; // { page, para }
    let cur = 0;
    let playing = false;
    let token = 0;
    let rateKey = 'normal';
    let voice = null;
    let voices = [];
    const keep = []; // el navegador puede olvidar las lecturas si no se guardan
    const isPdf = (f) => /\.pdf$/i.test(f.name) || f.type === 'application/pdf';
    let els = {};

    const stop = () => {
      playing = false;
      token++;
      if (hasSynth()) speechSynthesis.cancel();
    };
    const onLeave = () => {
      if (!shell.main.isConnected) {
        stop();
        window.removeEventListener('hashchange', onLeave);
      }
    };
    window.addEventListener('hashchange', onLeave);
    window.addEventListener('pagehide', stop);

    const rebuildUnits = () => {
      units = [];
      doc.pages.forEach((pg, i) => pg.paras.forEach((p) => units.push({ page: i + 1, para: p })));
      cur = Math.min(cur, Math.max(0, units.length - 1));
    };

    async function open(files) {
      const r = await runJob('Leyendo el texto…', async (b) => {
        try {
          const s = await openPdf(files[0]);
          return { s, d: await readDocText(s, (i, n) => b.progress(i, n)) };
        } catch (e) {
          showError(e);
          return null;
        }
      });
      if (!r) return;
      src = r.s;
      doc = r.d;
      cur = 0;
      rebuildUnits();
      draw();
    }

    // ---------- Lectura ----------
    function speak(i) {
      if (!units.length) return;
      speechSynthesis.cancel();
      const my = ++token;
      cur = Math.max(0, Math.min(units.length - 1, i));
      showUnit();
      const parts = chunks(units[cur].para.text);
      let k = 0;
      const next = () => {
        if (my !== token) return;
        if (!viewer?.el.isConnected) return stop();
        if (k >= parts.length) {
          if (cur + 1 < units.length) speak(cur + 1);
          else {
            playing = false;
            updateControls();
          }
          return;
        }
        const u = new SpeechSynthesisUtterance(parts[k++]);
        u.lang = voice?.lang || 'es-CL';
        if (voice) u.voice = voice;
        u.rate = RATES[rateKey];
        u.onend = next;
        u.onerror = (e) => {
          if (my !== token || e.error === 'interrupted' || e.error === 'canceled') return;
          playing = false;
          updateControls();
          toast('No se pudo leer en voz alta con esta voz. Prueba con otra.', 'error');
        };
        keep.push(u);
        if (keep.length > 8) keep.shift();
        speechSynthesis.speak(u);
      };
      next();
    }

    function go(i) {
      cur = Math.max(0, Math.min(units.length - 1, i));
      if (playing) speak(cur);
      else showUnit();
    }
    function toggle() {
      if (!units.length) return;
      if (!playing && !voice && hasSynth()) {
        els.noEs.hidden = false;
        els.noEs.scrollIntoView({ block: 'center' });
        toast('Primero hace falta instalar una voz (mira el aviso).', 'error');
        return;
      }
      if (playing) {
        stop();
        updateControls();
        return;
      }
      playing = true;
      updateControls();
      speak(cur);
    }

    // ---------- Pantalla ----------
    function paintBoxes() {
      if (!viewer?.vp) return;
      const page = viewer.page;
      const s = viewer.scale;
      const boxes = [];
      units.forEach((u, i) => {
        if (u.page !== page) return;
        const b = u.para.box;
        boxes.push(
          h('div', {
            class: `voz-box${i === cur ? ' active' : ''}`,
            'data-i': i,
            style: { left: `${b.x * s - 3}px`, top: `${b.y * s - 2}px`, width: `${b.w * s + 6}px`, height: `${b.h * s + 4}px` },
            title: 'Leer desde aquí',
            onClick: () => go(i),
          }),
        );
      });
      viewer.layer.replaceChildren(...boxes);
      const empty = !units.some((u) => u.page === page);
      els.empty.hidden = !empty;
      els.emptyMsg.textContent = doc.pages[page - 1]?.ocr ? 'En esta página el OCR no encontró letras.' : 'Esta página no tiene texto (parece una foto o un escaneo).';
    }

    function showUnit() {
      const u = units[cur];
      if (!u) return;
      if (viewer.page !== u.page) viewer.goTo(u.page);
      else paintBoxes();
      els.now.textContent = u.para.text;
      els.pos.textContent = `Párrafo ${cur + 1} de ${units.length} · Página ${u.page}`;
      els.pageSel.value = String(viewer.page);
      updateControls();
    }

    function onPage(n) {
      els.pageSel.value = String(n);
      const u = units[cur];
      if (u && u.page !== n) {
        const j = units.findIndex((x) => x.page >= n);
        const ni = j < 0 ? units.length - 1 : j;
        if (ni !== cur && units[ni].page === n) {
          cur = ni;
          els.now.textContent = units[cur].para.text;
          els.pos.textContent = `Párrafo ${cur + 1} de ${units.length} · Página ${units[cur].page}`;
          if (playing) speak(cur);
        }
      }
      paintBoxes();
    }

    function updateControls() {
      if (!els.play) return;
      const none = !units.length || !hasSynth();
      els.play.replaceChildren(icon(playing ? 'pausa' : 'play'), playing ? 'Pausa' : 'Reproducir');
      els.play.disabled = none;
      els.prev.disabled = none || cur <= 0;
      els.next.disabled = none || cur >= units.length - 1;
      els.play.classList.toggle('playing', playing);
    }

    async function runOcr() {
      stop();
      const pages = emptyPages(doc);
      const res = await runJob('Leyendo las letras…', (b) => ocrPages(src, pages, b));
      if (!res) return;
      for (const [p, paras] of res) setOcrPage(doc, p, paras);
      const keepPage = viewer.page;
      rebuildUnits();
      const j = units.findIndex((x) => x.page >= keepPage);
      cur = j < 0 ? 0 : j;
      toast('Listo, ya leí esas páginas.', 'ok');
      draw(keepPage);
    }

    function loadVoices() {
      if (!hasSynth()) return;
      voices = speechSynthesis.getVoices();
      const { es, rest } = sortVoices(voices);
      const prevURI = voice?.voiceURI;
      voice = [...es, ...rest].find((v) => v.voiceURI === prevURI) || es[0] || rest[0] || null;
      if (!els.voiceSel) return;
      const opt = (v) => h('option', { value: v.voiceURI }, `${v.name} (${v.lang})${v.localService ? '' : ' · necesita internet'}`);
      els.voiceSel.replaceChildren(
        ...(es.length ? [h('optgroup', { label: 'Español' }, es.map(opt))] : []),
        ...(rest.length ? [h('optgroup', { label: 'Otros idiomas' }, rest.map(opt))] : []),
      );
      if (voice) els.voiceSel.value = voice.voiceURI;
      els.voiceBox.hidden = !voices.length;
      els.noEs.hidden = !hasSynth() ? true : es.length > 0;
      els.noEs.querySelector('.voz-noes-title').textContent = voices.length ? 'No encontré una voz en español en este equipo.' : 'No encontré voces para leer en este equipo.';
    }

    const zone = dropZone({ accept: 'application/pdf,.pdf', multiple: false, title: 'Elige el PDF que quieres escuchar', filter: isPdf, onFiles: open });

    function draw(startPage = 1) {
      stop();
      if (!src) {
        shell.setStep(1);
        shell.main.replaceChildren(zone);
        shell.setActions();
        return;
      }
      shell.setStep(2);
      viewer = createViewer(src, { onPage, compact: true, pan: true });
      els = {};
      els.now = h('p', { class: 'voz-now' }, 'Toca "Reproducir" para empezar.');
      els.pos = h('p', { class: 'muted small voz-pos' }, units.length ? `Párrafo ${cur + 1} de ${units.length}` : 'No hay texto para leer');
      els.pageSel = h('select', { class: 'input', 'aria-label': 'Empezar desde la página' }, Array.from({ length: src.numPages }, (_, i) => h('option', { value: i + 1 }, `Página ${i + 1}`)));
      els.pageSel.addEventListener('change', () => viewer.goTo(parseInt(els.pageSel.value, 10)));
      els.voiceSel = h('select', { class: 'input', 'aria-label': 'Voz' });
      els.voiceSel.addEventListener('change', () => {
        voice = voices.find((v) => v.voiceURI === els.voiceSel.value) || voice;
        if (playing) speak(cur);
      });
      els.voiceBox = h('div', { class: 'option-group' }, h('h3', {}, 'Voz'), els.voiceSel);
      els.noEs = h(
        'div',
        { class: 'notice voz-noes', hidden: true },
        icon('aviso'),
        h(
          'div',
          {},
          h('p', { class: 'voz-noes-title' }, h('strong', {}, '')),
          h('p', {}, h('strong', {}, 'En Windows: '), 'Configuración > Hora e idioma > Voz > "Agregar voces" > elige Español.'),
          h('p', {}, h('strong', {}, 'En Android: '), 'Configuración > busca "Salida de texto a voz" > Motor de Google > Instalar datos de voz > Español.'),
          h('p', { class: 'muted small' }, 'Después de instalarla, cierra y vuelve a abrir esta página.'),
        ),
      );
      els.emptyMsg = h('p', {});
      els.empty = h('div', { class: 'notice voz-empty', hidden: true }, icon('aviso'), h('div', {}, els.emptyMsg, h('button', { class: 'btn btn-soft voz-ocr-btn', onClick: runOcr }, icon('ocr'), 'Leer con OCR')));
      const panel = h(
        'div',
        { class: 'side-panel voz-panel' },
        hasSynth() ? null : h('div', { class: 'notice' }, icon('aviso'), h('p', {}, 'Este navegador no puede leer en voz alta. Prueba con Chrome o Edge.')),
        els.noEs,
        els.empty,
        h('div', { class: 'option-group voz-nowbox' }, h('h3', {}, 'Leyendo'), els.now, els.pos),
        h('div', { class: 'option-group' }, h('h3', {}, 'Empezar desde'), els.pageSel),
        h('div', { class: 'option-group' }, h('h3', {}, 'Velocidad'), choice(
          [
            { value: 'lenta', label: 'Lenta' },
            { value: 'normal', label: 'Normal' },
            { value: 'rapida', label: 'Rápida' },
          ],
          rateKey,
          (v) => {
            rateKey = v;
            if (playing) speak(cur);
          },
          { className: 'compact' },
        )),
        els.voiceBox,
        h('button', { class: 'btn btn-ghost', onClick: () => { stop(); src = doc = null; draw(); } }, 'Usar otro PDF'),
      );
      shell.main.replaceChildren(h('section', { class: 'split voz-split' }, panel, viewer.el));
      els.prev = h('button', { class: 'btn btn-soft btn-lg voz-prev', onClick: () => go(cur - 1) }, icon('atras'), 'Anterior');
      els.play = h('button', { class: 'btn btn-primary btn-lg voz-play', onClick: toggle });
      els.next = h('button', { class: 'btn btn-soft btn-lg voz-next', onClick: () => go(cur + 1) }, 'Siguiente', icon('flecha'));
      shell.setActions(els.prev, els.play, els.next);
      loadVoices();
      updateControls();
      if (startPage > 1) viewer.goTo(startPage);
    }

    if (hasSynth()) speechSynthesis.addEventListener?.('voiceschanged', loadVoices);
    draw();
    if (ctx.initialFiles?.length) open(ctx.initialFiles);
  },
};
