// Mis firmas guardadas y sellos listos (Recibido, Copia fiel, Aprobado, Pagado, Nombre + RUT).
// Todo se guarda solo en este equipo (localStorage).
import { h, icon, toast } from './util.js';
import { modal, choice } from './ui.js';
import { askSignature, savedSignatures, deleteSignature, forgetAllSignatures, saveSignature, sessionSignatures, forgetSessionSignature, MAX_SIGNATURES } from './firma-pad.js';

const pad2 = (n) => String(n).padStart(2, '0');
/** Fecha chilena: 27-11-2026. */
export const fechaCL = (d = new Date()) => `${pad2(d.getDate())}-${pad2(d.getMonth() + 1)}-${d.getFullYear()}`;
const isoToday = () => {
  const d = new Date();
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
};
const isoToCL = (iso) => (/^\d{4}-\d{2}-\d{2}$/.test(iso) ? iso.split('-').reverse().join('-') : fechaCL());

const STAMP_KEY = 'pdffacil.sello';
const INK = { azul: '#1a3fa8', rojo: '#c21f1f' };
const FONT = 'Helvetica, Arial, "Liberation Sans", sans-serif';

const loadPrefs = () => {
  try {
    return { name: '', rut: '', color: 'azul', ...JSON.parse(localStorage.getItem(STAMP_KEY) || '{}') };
  } catch {
    return { name: '', rut: '', color: 'azul' };
  }
};
const savePrefs = (p) => {
  try {
    localStorage.setItem(STAMP_KEY, JSON.stringify(p));
  } catch { /* se ignora */ }
};

export const STAMPS = [
  { id: 'recibido', label: 'Recibido', lines: ['RECIBIDO'], date: true },
  { id: 'copia', label: 'Copia fiel', lines: ['COPIA FIEL', 'DEL ORIGINAL'], date: false },
  { id: 'aprobado', label: 'Aprobado', lines: ['APROBADO'], date: false },
  { id: 'pagado', label: 'Pagado', lines: ['PAGADO'], date: true },
  { id: 'persona', label: 'Nombre + RUT', lines: null, date: false },
];

/** Dibuja un sello de timbre en un canvas grande (se ve nítido al imprimir). Devuelve { data, aspect }. */
export function renderStamp({ kind, color = 'azul', date = null, name = '', rut = '' }) {
  const def = STAMPS.find((s) => s.id === kind);
  const W = 1200;
  const inner = W - 2 * 64; // ancho útil del texto
  const rows = []; // { text, size, weight }
  if (kind === 'persona') {
    rows.push({ text: (name || 'Nombre Apellido').toUpperCase(), size: 100, weight: 800 });
    rows.push({ text: `RUT ${rut || '00.000.000-0'}`, size: 84, weight: 700 });
  } else {
    def.lines.forEach((t, i) => rows.push({ text: t, size: i === 0 ? 190 : 80, weight: 800 }));
  }
  if (date) rows.push({ text: date, size: 96, weight: 700, rule: true });
  const c = document.createElement('canvas');
  const g = c.getContext('2d');
  // Ajusta cada línea al ancho útil y mide el alto.
  let H = 2 * 64;
  for (const r of rows) {
    g.font = `${r.weight} ${r.size}px ${FONT}`;
    const w = g.measureText(r.text).width;
    if (w > inner) r.size = Math.floor((r.size * inner) / w);
    r.h = r.size * 1.25 + (r.rule ? 30 : 0);
    H += r.h;
  }
  H = Math.round(H);
  c.width = W;
  c.height = H;
  const ink = INK[color] || INK.azul;
  g.strokeStyle = ink;
  g.fillStyle = ink;
  g.lineJoin = 'round';
  g.lineWidth = 18;
  g.beginPath();
  g.roundRect(14, 14, W - 28, H - 28, 44);
  g.stroke();
  g.lineWidth = 6;
  g.beginPath();
  g.roundRect(44, 44, W - 88, H - 88, 28);
  g.stroke();
  g.textAlign = 'center';
  g.textBaseline = 'alphabetic';
  let y = 64;
  for (const r of rows) {
    if (r.rule) {
      g.lineWidth = 5;
      g.beginPath();
      g.moveTo(140, y + 8);
      g.lineTo(W - 140, y + 8);
      g.stroke();
      y += 30;
    }
    g.font = `${r.weight} ${r.size}px ${FONT}`;
    g.fillText(r.text, W / 2, y + r.size * 1.0);
    y += r.size * 1.25;
  }
  return { data: c.toDataURL('image/png'), aspect: W / H };
}

/** Ventana genérica que resuelve con un valor; cerrar afuera / Escape resuelve null. */
function ask(build, className = '') {
  return new Promise((resolve) => {
    let done = false;
    const finish = (v) => {
      if (done) return;
      done = true;
      m.close();
      resolve(v);
    };
    const m = modal(build(finish), { className });
    const obs = new MutationObserver(() => {
      if (!m.el.isConnected) {
        obs.disconnect();
        if (!done) {
          done = true;
          resolve(null);
        }
      }
    });
    obs.observe(document.body, { childList: true });
  });
}

/**
 * Elegir una firma: las usadas ahora (aunque no se hayan guardado) y las guardadas en el equipo, o crear una nueva.
 * Resuelve con un dataURL PNG o null.
 */
export function pickSignature() {
  if (!savedSignatures().length && !sessionSignatures().length) return askSignature();
  return ask((finish) => {
    const body = h('div', { class: 'sig' });
    const card = (data, title, del, extra) =>
      h(
        'div',
        { class: 'saved-card' },
        h('button', { class: 'saved-pick', title, onClick: () => finish(data) }, h('img', { src: data, alt: title })),
        h('button', { class: 'saved-del', title: del.title, 'aria-label': del.title, onClick: del.run }, icon(del.icon)),
        extra,
      );
    const render = () => {
      const recent = sessionSignatures();
      const list = savedSignatures();
      const parts = [h('h2', {}, 'Mis firmas'), h('p', {}, 'Toca la que quieres usar.')];
      if (recent.length) {
        parts.push(
          h('h3', { class: 'saved-sub' }, 'Usadas ahora (sin guardar)'),
          h(
            'div',
            { class: 'saved-grid' },
            ...recent.map((data, i) =>
              card(
                data,
                `Usar esta firma`,
                { title: 'Quitar de esta lista', icon: 'cerrar', run: () => { forgetSessionSignature(data); render(); } },
                h('button', {
                  class: 'btn btn-ghost btn-sm saved-save',
                  onClick: () => {
                    if (saveSignature(data)) toast('Firma guardada en este equipo.', 'ok');
                    else toast(`Ya tienes ${MAX_SIGNATURES} firmas guardadas. Borra una para guardar esta.`, 'error');
                    render();
                  },
                }, 'Guardar en este equipo'),
              ),
            ),
          ),
          h('p', { class: 'muted saved-note' }, 'Se olvidan al cerrar la app, salvo que las guardes.'),
        );
      }
      if (list.length || !recent.length) {
        if (recent.length) parts.push(h('h3', { class: 'saved-sub' }, 'Guardadas en este equipo'));
        parts.push(
          h(
            'div',
            { class: 'saved-grid' },
            ...list.map((f, i) =>
              card(f.data, `Usar la firma ${i + 1}`, { title: 'Borrar esta firma guardada', icon: 'borrar', run: () => { deleteSignature(f.id); toast('Firma borrada de este equipo.'); render(); } }),
            ),
            !list.length && h('p', { class: 'muted' }, 'No quedan firmas guardadas.'),
          ),
          h('p', { class: 'muted saved-note' }, `Guardadas en este equipo: ${list.length} de ${MAX_SIGNATURES}. No se envían a ningún lado.`),
        );
      }
      parts.push(
        h(
          'div',
          { class: 'result-actions' },
          list.length > 0 && h('button', { class: 'btn btn-ghost', onClick: () => { forgetAllSignatures(); toast('Se borraron todas tus firmas guardadas.'); render(); } }, icon('borrar'), 'Borrar todas las guardadas'),
          h('button', { class: 'btn btn-soft btn-lg', onClick: async () => { const s = await askSignature(); if (s) finish(s); } }, icon('firma'), 'Hacer una firma nueva'),
        ),
      );
      body.replaceChildren(...parts);
    };
    render();
    return body;
  }, 'modal-wide');
}

/** Elegir y armar un sello. Resuelve con { data, aspect } o null. */
export function pickStamp() {
  return ask((finish) => {
    const prefs = loadPrefs();
    let kind = 'recibido';
    let color = prefs.color;
    let withDate = true;
    const dateIn = h('input', { type: 'date', value: isoToday(), class: 'stamp-in' });
    const dateChk = h('input', { type: 'checkbox', checked: true });
    const nameIn = h('input', { type: 'text', value: prefs.name, placeholder: 'Ej.: Ana Pérez Soto', class: 'stamp-in', autocomplete: 'off' });
    const rutIn = h('input', { type: 'text', value: prefs.rut, placeholder: 'Ej.: 12.345.678-9', class: 'stamp-in', autocomplete: 'off' });
    const who = h('div', { class: 'stamp-who' }, h('label', {}, h('span', {}, 'Nombre'), nameIn), h('label', {}, h('span', {}, 'RUT'), rutIn), h('button', { class: 'btn btn-ghost btn-sm', onClick: () => { nameIn.value = ''; rutIn.value = ''; savePrefs({ name: '', rut: '', color }); toast('Se borraron tu nombre y RUT guardados.'); update(); } }, icon('borrar'), 'Borrar mis datos guardados'));
    const big = h('img', { class: 'stamp-big', alt: 'Vista previa del sello' });
    const kinds = h('div', { class: 'stamp-kinds' });
    const cfg = (k) => ({ kind: k, color, name: nameIn.value.trim(), rut: rutIn.value.trim() });
    const update = () => {
      withDate = dateChk.checked;
      who.hidden = kind !== 'persona';
      dateIn.disabled = !withDate;
      big.src = renderStamp({ ...cfg(kind), date: withDate ? isoToCL(dateIn.value) : null }).data;
      kinds.replaceChildren(
        ...STAMPS.map((s) =>
          h(
            'button',
            { class: `stamp-kind${s.id === kind ? ' selected' : ''}`, onClick: () => { kind = s.id; withDate = s.date; dateChk.checked = withDate; update(); } },
            h('img', { src: renderStamp({ ...cfg(s.id), date: s.id === kind && withDate ? isoToCL(dateIn.value) : null }).data, alt: '' }),
            h('span', {}, s.label),
          ),
        ),
      );
    };
    dateChk.addEventListener('change', update);
    dateIn.addEventListener('input', update);
    nameIn.addEventListener('input', update);
    rutIn.addEventListener('input', update);
    const colors = choice([{ value: 'azul', label: 'Azul' }, { value: 'rojo', label: 'Rojo' }], color, (v) => { color = v; update(); }, { className: 'inks' });
    update();
    return h(
      'div',
      { class: 'sig stamp-pane' },
      h('h2', {}, 'Sellos'),
      kinds,
      h('div', { class: 'stamp-prev' }, big),
      who,
      h('div', { class: 'sig-row stamp-opts' }, h('span', { class: 'muted' }, 'Color:'), colors, h('label', { class: 'check-row' }, dateChk, h('span', {}, 'Con fecha')), dateIn),
      h(
        'div',
        { class: 'result-actions' },
        h('button', { class: 'btn btn-ghost', onClick: () => finish(null) }, 'Cancelar'),
        h(
          'button',
          {
            class: 'btn btn-primary btn-lg',
            onClick: () => {
              if (kind === 'persona' && !nameIn.value.trim()) return toast('Escribe tu nombre para este sello.', 'error');
              savePrefs({ name: nameIn.value.trim(), rut: rutIn.value.trim(), color });
              finish(renderStamp({ ...cfg(kind), date: withDate ? isoToCL(dateIn.value) : null }));
            },
          },
          icon('check'),
          'Usar este sello',
        ),
      ),
    );
  }, 'modal-wide');
}

/** Nombre y RUT guardados para el sello "Nombre + RUT" (los comparte "Mis datos"). */
export const getStampPerson = () => {
  const { name, rut } = loadPrefs();
  return { name, rut };
};
export const setStampPerson = (name, rut) => savePrefs({ ...loadPrefs(), name, rut });
