// Genera sw-precache.js: lista de archivos que la app guarda para funcionar sin internet
// y una versión calculada con el contenido (si algo cambia, la app se actualiza sola).
// Uso: node scripts/precache.mjs
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';

const root = new URL('..', import.meta.url).pathname;
const INCLUDE = ['index.html', 'manifest.webmanifest', 'css', 'js', 'icons', 'vendor'];
// cmaps (fuentes asiáticas) pesan 1,7 MB y casi nunca se usan: se guardan solo cuando hacen falta.
// El lector de letras (OCR, ~14 MB) tampoco: se guarda la primera vez que se usa.
const EXCLUDE = [/^vendor\/pdfjs\/cmaps\//, /^vendor\/tesseract\//, /LICENSE/, /\.map$/, /icon-maskable\.svg$/];

const files = [];
const walk = (p) => {
  const st = statSync(join(root, p));
  if (st.isDirectory()) for (const f of readdirSync(join(root, p))) walk(join(p, f));
  else if (!EXCLUDE.some((r) => r.test(p))) files.push(p);
};
INCLUDE.forEach(walk);
files.sort();

const hash = createHash('sha256');
for (const f of files) hash.update(f).update(readFileSync(join(root, f)));
const version = hash.digest('hex').slice(0, 12);

const list = ['./', ...files].map((f) => `  '${f.split('\\').join('/')}',`).join('\n');
writeFileSync(join(root, 'sw-precache.js'), `// Generado por scripts/precache.mjs. No editar a mano.\nself.PRECACHE_VERSION = '${version}';\nself.PRECACHE = [\n${list}\n];\n`);
const swPath = join(root, 'sw.js');
const sw = readFileSync(swPath, 'utf8').replace(/^const VERSION = '[^']*'; \/\/ VERSION$/m, `const VERSION = '${version}'; // VERSION`);
writeFileSync(swPath, sw);
console.log(`sw-precache.js y sw.js: ${files.length} archivos, versión ${version}`);
