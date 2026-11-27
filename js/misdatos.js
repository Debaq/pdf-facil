// "Mis datos": nombre, RUT, dirección, etc. guardados una vez en este equipo (localStorage)
// para ponerlos con un toque en el editor o rellenar formularios.
import { h, icon, toast } from './util.js';
import { modal } from './ui.js';
import { getStampPerson, setStampPerson } from './sellos.js';

const KEY = 'pdffacil.misdatos';

export const CAMPOS = [
  { key: 'nombre', label: 'Nombre completo', ph: 'Ej.: Ana María Pérez Soto' },
  { key: 'rut', label: 'RUT', ph: 'Ej.: 12.345.678-9' },
  { key: 'direccion', label: 'Dirección', ph: 'Ej.: Los Aromos 123, depto. 4' },
  { key: 'comuna', label: 'Comuna o ciudad', ph: 'Ej.: Valdivia' },
  { key: 'telefono', label: 'Teléfono', ph: 'Ej.: +56 9 1234 5678' },
  { key: 'correo', label: 'Correo', ph: 'Ej.: ana@correo.cl' },
];

const empty = () => ({ fields: {}, extras: [] });

export function loadDatos() {
  try {
    const d = JSON.parse(localStorage.getItem(KEY) || 'null');
    if (d && typeof d === 'object') return { fields: { ...(d.fields || {}) }, extras: Array.isArray(d.extras) ? d.extras.filter((e) => e && e.label) : [] };
  } catch { /* se ignora */ }
  return empty();
}

function saveDatos(d) {
  try {
    localStorage.setItem(KEY, JSON.stringify(d));
  } catch { /* se ignora */ }
}

/** Datos con valor, como lista { key, label, value }. */
export function listaDatos(d = loadDatos()) {
  const out = [];
  for (const c of CAMPOS) {
    const v = (d.fields[c.key] || '').trim();
    if (v) out.push({ key: c.key, label: c.label, value: v });
  }
  d.extras.forEach((e, i) => {
    const v = (e.value || '').trim();
    if (v) out.push({ key: `extra${i}`, label: e.label, value: v, extra: true });
  });
  return out;
}

/** Propuesta desde el sello "Nombre + RUT" si Mis datos está vacío. */
export function propuestaDesdeSello() {
  const d = loadDatos();
  if (listaDatos(d).length) return d;
  const { name, rut } = getStampPerson();
  if (name) d.fields.nombre = name;
  if (rut) d.fields.rut = rut;
  return d;
}

/** Valida un RUT chileno (módulo 11). */
export function rutValido(s) {
  const t = String(s).replace(/[.\s-]/g, '').toUpperCase();
  if (!/^\d{6,9}[\dK]$/.test(t)) return false;
  const body = t.slice(0, -1);
  let sum = 0;
  let m = 2;
  for (let i = body.length - 1; i >= 0; i--) {
    sum += Number(body[i]) * m;
    m = m === 7 ? 2 : m + 1;
  }
  const r = 11 - (sum % 11);
  const dv = r === 11 ? '0' : r === 10 ? 'K' : String(r);
  return t.slice(-1) === dv;
}

export const AVISO_RUT = 'Este RUT parece tener un error: revisa los números y el dígito de después del guion.';

/** Ventana para guardar o cambiar mis datos. Resuelve cuando se cierra (true si se guardó algo). */
export function editarDatos() {
  return new Promise((resolve) => {
    const d = propuestaDesdeSello();
    const fromStamp = !listaDatos(loadDatos()).length && listaDatos(d).length;
    let saved = false;
    const inputs = {};
    const rutWarn = h('p', { class: 'md-warn', hidden: true }, icon('aviso'), AVISO_RUT);
    const checkRut = () => (rutWarn.hidden = !inputs.rut.value.trim() || rutValido(inputs.rut.value));
    const rows = CAMPOS.map((c) => {
      const inp = h('input', { type: 'text', class: 'stamp-in', placeholder: c.ph, autocomplete: 'off', value: d.fields[c.key] || '', 'data-dato': c.key });
      inputs[c.key] = inp;
      return h('label', { class: 'md-row' }, h('span', {}, c.label), inp);
    });
    inputs.rut.addEventListener('input', checkRut);
    const extrasBox = h('div', { class: 'md-extras' });
    const extras = d.extras.map((e) => ({ ...e }));
    const drawExtras = () =>
      extrasBox.replaceChildren(
        ...extras.map((e, i) =>
          h('div', { class: 'md-extra' },
            h('input', { type: 'text', class: 'stamp-in', placeholder: 'Etiqueta (ej.: Profesión)', value: e.label, 'aria-label': 'Etiqueta', onInput: (ev) => (e.label = ev.target.value) }),
            h('input', { type: 'text', class: 'stamp-in', placeholder: 'Valor', value: e.value, 'aria-label': 'Valor', onInput: (ev) => (e.value = ev.target.value) }),
            h('button', { class: 'btn btn-ghost btn-sm', title: 'Quitar', 'aria-label': 'Quitar', onClick: () => { extras.splice(i, 1); drawExtras(); } }, icon('cerrar'))),
        ),
      );
    drawExtras();
    const close = (v) => {
      m.close();
      resolve(v);
    };
    const m = modal(
      h('div', { class: 'sig md-pane' },
        h('h2', {}, 'Mis datos'),
        h('p', { class: 'muted' }, fromStamp ? 'Tomé tu nombre y RUT de tu sello. Revisa y completa lo que quieras.' : 'Guárdalos una vez y ponlos con un toque. Quedan solo en este equipo.'),
        ...rows,
        rutWarn,
        h('h3', { class: 'md-sub' }, 'Otros datos'),
        extrasBox,
        h('button', { class: 'btn btn-soft btn-sm', onClick: () => { extras.push({ label: '', value: '' }); drawExtras(); extrasBox.querySelector('.md-extra:last-child input')?.focus(); } }, icon('mas'), 'Agregar dato'),
        h('div', { class: 'result-actions' },
          h('button', { class: 'btn btn-ghost', 'data-act': 'borrar', onClick: () => { borrarDatos(); toast('Se borraron tus datos de este equipo.'); close(true); } }, icon('borrar'), 'Borrar mis datos de este equipo'),
          h('button', { class: 'btn btn-ghost', onClick: () => close(saved) }, 'Cancelar'),
          h('button', { class: 'btn btn-primary btn-lg', 'data-act': 'guardar', onClick: () => {
            const nd = { fields: {}, extras: extras.filter((e) => e.label.trim() && e.value.trim()).map((e) => ({ label: e.label.trim(), value: e.value.trim() })) };
            for (const c of CAMPOS) nd.fields[c.key] = inputs[c.key].value.trim();
            saveDatos(nd);
            // Coherencia con el sello "Nombre + RUT": solo completa lo que esté vacío.
            const st = getStampPerson();
            if ((!st.name && nd.fields.nombre) || (!st.rut && nd.fields.rut)) setStampPerson(st.name || nd.fields.nombre, st.rut || nd.fields.rut);
            saved = true;
            if (nd.fields.rut && !rutValido(nd.fields.rut)) toast('Guardado. Ojo: el RUT parece tener un error, revísalo.', 'error');
            else toast('Tus datos quedaron guardados en este equipo.', 'ok');
            close(true);
          } }, icon('check'), 'Guardar'),
        ),
      ),
      { className: 'modal-wide', dismissable: true },
    );
    checkRut();
    const obs = new MutationObserver(() => {
      if (!m.el.isConnected) {
        obs.disconnect();
        resolve(saved);
      }
    });
    obs.observe(document.body, { childList: true });
  });
}

/** Borra mis datos (y el nombre/RUT del sello, para que no queden copias sueltas). */
export function borrarDatos() {
  try {
    localStorage.removeItem(KEY);
  } catch { /* se ignora */ }
  setStampPerson('', '');
}

// ---------- Emparejar con campos de formulario ----------
const norm = (s) =>
  String(s || '')
    .replace(/([a-záéíóúñ])([A-ZÁÉÍÓÚÑ])/g, '$1 $2')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

const REGLAS = [
  { key: 'rut', re: /\b(rut|run)\b/ },
  { key: 'correo', re: /\b(correo|email|e mail|mail)\b/ },
  { key: 'telefono', re: /\b(telefono|fono|celular|movil|tel)\b/ },
  { key: 'direccion', re: /\b(direccion|domicilio)\b/ },
  { key: 'comuna', re: /\b(comuna|ciudad)\b/ },
  { key: 'apellidos', re: /^(?!.*\bnombres?\b).*\bapellidos?\b/ },
  { key: 'nombre', re: /\bnombres?\b/ },
];
const EXCLUIR_NOMBRE = /\b(padre|madre|apoderado|empresa|razon|institucion|colegio|archivo|usuario|calle|fantasia|conyuge|hijo|hija)\b/;

function partirNombre(full) {
  const w = full.trim().split(/\s+/);
  if (w.length < 2) return { nombres: full.trim(), apellidos: '' };
  const k = w.length >= 4 ? 2 : w.length === 3 ? 1 : 1;
  return { nombres: w.slice(0, k).join(' '), apellidos: w.slice(k).join(' ') };
}

/** Decide qué dato corresponde a cada campo de texto. campos: [{ name, label, value }]. Devuelve [{ name, label, dato, value }]. */
export function emparejar(campos, d = loadDatos()) {
  const datos = d.fields;
  const hayApellido = campos.some((c) => /\bapellidos?\b/.test(norm(`${c.name} ${c.label}`)) && !/\bnombres?\b/.test(norm(`${c.name} ${c.label}`)));
  const out = [];
  const extras = d.extras.filter((e) => norm(e.label).length >= 3 && e.value.trim());
  for (const c of campos) {
    if ((c.value || '').trim()) continue;
    const t = norm(`${c.label} ${c.name}`);
    const last = norm(c.label || c.name);
    // Datos propios: la etiqueta aparece en el nombre del campo.
    const ex = extras.find((e) => last.includes(norm(e.label)) || norm(e.label) === last);
    let hit = null;
    for (const r of REGLAS) if (r.re.test(t) && !(r.key === 'nombre' && EXCLUIR_NOMBRE.test(t))) { hit = r.key; break; }
    if (ex && !hit) { out.push({ name: c.name, label: c.label, dato: ex.label, value: ex.value.trim() }); continue; }
    if (!hit) continue;
    let value = '';
    let dato = CAMPOS.find((x) => x.key === hit)?.label || 'Apellidos';
    if (hit === 'nombre') {
      const nm = (datos.nombre || '').trim();
      if (!nm) continue;
      const completo = /\b(completo|apellido)/.test(t) || /nombre y apellido/.test(t);
      value = completo || !hayApellido ? nm : partirNombre(nm).nombres;
      dato = completo || !hayApellido ? 'Nombre completo' : 'Nombre';
    } else if (hit === 'apellidos') {
      const nm = (datos.nombre || '').trim();
      value = nm ? partirNombre(nm).apellidos : '';
      dato = 'Apellidos';
    } else value = (datos[hit] || '').trim();
    if (value) out.push({ name: c.name, label: c.label, dato, value });
  }
  return out;
}
