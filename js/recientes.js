// Archivos recientes: se guardan SOLO en este equipo (IndexedDB), con opción para no guardar nada.
import { openPdf, renderPage } from './pdf.js';
import { canvasToBlob } from './pdf.js';

const DB = 'pdffacil-recientes';
const STORE = 'archivos';
export const MAX_ITEMS = 8;
export const MAX_TOTAL = 80 * 1024 * 1024; // espacio total
const MAX_ONE = 40 * 1024 * 1024; // un archivo más grande que esto no se guarda
const MAX_THUMB = 25 * 1024 * 1024; // más grande: se guarda sin miniatura (no frena nada)
const KEY = 'pdffacil.recientes';

export const enabled = () => {
  try { return localStorage.getItem(KEY) !== 'off'; } catch { return true; }
};

let dbp;
function db() {
  dbp ||= new Promise((res, rej) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE, { keyPath: 'id' });
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
  return dbp;
}
const tx = async (mode, fn) => {
  const d = await db();
  return new Promise((res, rej) => {
    const t = d.transaction(STORE, mode);
    const out = fn(t.objectStore(STORE));
    t.oncomplete = () => res(out?.result);
    t.onerror = t.onabort = () => rej(t.error);
  });
};

export async function list() {
  try {
    const all = (await tx('readonly', (s) => s.getAll())) || [];
    return all.sort((a, b) => b.date - a.date);
  } catch { return []; }
}

async function prune() {
  const all = await list();
  let total = 0;
  const drop = [];
  all.forEach((it, i) => {
    total += it.size;
    if (i >= MAX_ITEMS || total > MAX_TOTAL) drop.push(it.id);
  });
  if (drop.length) await tx('readwrite', (s) => drop.forEach((id) => s.delete(id)));
}

async function thumbOf(file) {
  try {
    const src = await openPdf(file);
    const canvas = await renderPage(src, 1, { width: 160 });
    const blob = await canvasToBlob(canvas, 'image/jpeg', 0.7);
    src.doc.destroy?.();
    return blob;
  } catch { return null; }
}

const pendingKeys = new Set();
/** Guarda un PDF en recientes. Corre "cuando haya tiempo" para no frenar la apertura. */
export function add(file) {
  if (!enabled() || !file || file.size > MAX_ONE || !('indexedDB' in window)) return;
  const id = `${file.name}|${file.size}`;
  if (pendingKeys.has(id)) return;
  pendingKeys.add(id);
  setTimeout(async () => {
    try {
      if (!enabled()) return;
      const thumb = file.size <= MAX_THUMB ? await thumbOf(file) : null;
      if (!enabled()) return;
      await tx('readwrite', (s) => s.put({ id, name: file.name, size: file.size, date: Date.now(), thumb, blob: new Blob([file], { type: 'application/pdf' }) }));
      await prune();
    } catch (e) {
      console.warn('No se pudo guardar en recientes', e);
    } finally {
      pendingKeys.delete(id);
    }
  }, 1500);
}

export const remove = (id) => tx('readwrite', (s) => s.delete(id)).catch(() => {});
export const clear = () => tx('readwrite', (s) => s.clear()).catch(() => {});

export async function setEnabled(on) {
  try { localStorage.setItem(KEY, on ? 'on' : 'off'); } catch {}
  if (!on) await clear();
}
