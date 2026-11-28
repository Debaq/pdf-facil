// qpdf (compilado a WebAssembly) para poner y quitar contraseñas. Se carga solo cuando hace falta.
import { UserError } from './util.js';

const BASE = new URL('../vendor/qpdf/', import.meta.url).href;
let factoryPromise;

function loadFactory() {
  factoryPromise ??= new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = `${BASE}qpdf.js`;
    s.onload = () => resolve(window.Module); // qpdf.js define la fábrica en `Module`
    s.onerror = () => reject(new UserError('No se pudo cargar la herramienta de contraseñas. Revisa tu conexión e intenta otra vez.'));
    document.head.append(s);
  });
  return factoryPromise;
}

/** Ejecuta qpdf con `args` sobre /in.pdf y devuelve { code, log, out }. */
async function run(args, input) {
  const factory = await loadFactory();
  const log = [];
  const q = await factory({
    locateFile: () => `${BASE}qpdf.wasm`,
    print: (t) => log.push(t),
    printErr: (t) => log.push(t),
  });
  q.FS.writeFile('/in.pdf', input);
  let code;
  try {
    code = q.callMain(args);
  } catch (e) {
    code = typeof e?.status === 'number' ? e.status : 2;
    if (typeof e?.status !== 'number') log.push(String(e?.message || e));
  }
  let out = null;
  try {
    out = q.FS.readFile('/out.pdf');
  } catch {
    /* sin salida */
  }
  return { code, log: log.join('\n'), out };
}

/** Quita la contraseña (o las restricciones). Lanza UserError si la contraseña no sirve. */
export async function decrypt(bytes, password) {
  const r = await run([`--password=${password}`, '--decrypt', '/in.pdf', '/out.pdf'], bytes);
  if (r.out && r.code !== 2) return r.out; // 3 = terminó con advertencias, igual sirve
  if (/invalid password/i.test(r.log)) throw new UserError('Esa contraseña no es la correcta.');
  throw new UserError('No se pudo quitar la protección de este PDF.');
}

/** Pone contraseña (AES-256). Quien la tenga puede abrir, imprimir y copiar. */
export async function encrypt(bytes, password) {
  const r = await run(['--encrypt', `--user-password=${password}`, `--owner-password=${password}`, '--bits=256', '--', '/in.pdf', '/out.pdf'], bytes);
  if (r.out && r.code !== 2) return r.out;
  throw new UserError('No se pudo poner la contraseña a este PDF.');
}

/** Reescribe el PDF limpio (índice interno nuevo, sin objetos sueltos). */
export async function rewrite(bytes) {
  const r = await run(['--object-streams=generate', '/in.pdf', '/out.pdf'], bytes);
  return r.out && r.code !== 2 ? r.out : bytes;
}

/** Reescritura para archivar: sin flujos de objetos, datos con Flate (decodifica LZW) y sin objetos sueltos. */
export async function rewriteArchive(bytes) {
  const r = await run(['--object-streams=disable', '--stream-data=compress', '--decode-level=generalized', '/in.pdf', '/out.pdf'], bytes);
  return r.out && r.code !== 2 ? r.out : bytes;
}

/**
 * Intenta reparar un PDF dañado: qpdf reconstruye el índice interno y reescribe el archivo.
 * Devuelve { bytes, warnings, log }, o { bytes: null, log } si no pudo.
 */
export async function repair(bytes) {
  const r = await run(['--object-streams=generate', '/in.pdf', '/out.pdf'], bytes);
  if (r.out && r.out.length > 0 && r.code !== 2) return { bytes: r.out, warnings: r.code === 3 || /WARNING/i.test(r.log), log: r.log };
  return { bytes: null, warnings: true, code: r.code, log: r.log, encrypted: /password/i.test(r.log) };
}
