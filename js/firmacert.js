// Firma digital con certificado (.p12/.pfx): actualización incremental del PDF + CMS adbe.pkcs7.detached.
// Todo ocurre en este equipo. node-forge se carga recién cuando se usa (vendor/forge).
import { UserError } from './util.js';

const SIG_BYTES = 16384; // espacio reservado para la firma (en bytes; en el PDF ocupa el doble en hex)
const BR_WIDTH = 60; // ancho fijo del texto de /ByteRange para poder rellenarlo después
const { PDFName, PDFRef, PDFDict, PDFArray, PDFNumber, PDFHexString, PDFString } = PDFLib;
const enc = new TextEncoder();
const latin1 = (s) => Uint8Array.from(s, (c) => c.charCodeAt(0) & 0xff);

let forgePromise = null;
export function loadForge() {
  if (globalThis.forge) return Promise.resolve(globalThis.forge);
  forgePromise ??= new Promise((res, rej) => {
    const s = document.createElement('script');
    s.src = new URL('../vendor/forge/forge.min.js', import.meta.url).href;
    s.onload = () => (globalThis.forge ? res(globalThis.forge) : rej(new Error('forge no cargó')));
    s.onerror = () => { forgePromise = null; rej(new UserError('No se pudo cargar el módulo de firmas. Si estás sin internet, abre la aplicación una vez con internet y vuelve a intentar.')); };
    document.head.append(s);
  });
  return forgePromise;
}

const binStr = (u8) => { let s = ''; for (let i = 0; i < u8.length; i += 8192) s += String.fromCharCode.apply(null, u8.subarray(i, i + 8192)); return s; };
const fmtDate = (d) => d.toLocaleDateString('es-CL', { day: '2-digit', month: '2-digit', year: 'numeric' });
// forge entrega los textos UTF-8 como bytes sueltos: se vuelven a juntar para que salgan bien las tildes y la ñ.
const fixUtf8 = (s) => { try { return decodeURIComponent(escape(s)); } catch { return s; } };
const attr = (list, ...names) => { for (const n of names) { const f = list.getField(n); if (f?.value) return fixUtf8(String(f.value)); } return ''; };
const RUT_RE = /\b(\d{1,2}(?:\.\d{3}){2}|\d{7,8})\s*-\s*[\dkK]\b/;

/** Lee el .p12 con su clave. Devuelve { cert, key, chain, info }. Lanza UserError si algo falla. */
export async function readP12(file, password) {
  const forge = await loadForge();
  const bytes = new Uint8Array(await file.arrayBuffer());
  let p12;
  try {
    const asn1 = forge.asn1.fromDer(forge.util.createBuffer(binStr(bytes)));
    p12 = forge.pkcs12.pkcs12FromAsn1(asn1, false, password);
  } catch (e) {
    const msg = String(e?.message || e);
    if (/password|MAC|decrypt|padding/i.test(msg)) throw new UserError('La clave del certificado no es correcta. Revisa que esté bien escrita (se distingue entre mayúsculas y minúsculas).');
    if (/Too few bytes|Cannot read|asn1|ASN|DER/i.test(msg)) throw new UserError('Ese archivo no parece un certificado .p12 o .pfx.');
    throw new UserError('No se pudo abrir el certificado. Puede que use un formato que esta herramienta aún no entiende.');
  }
  const keyBags = [
    ...(p12.getBags({ bagType: forge.pki.oids.pkcs8ShroudedKeyBag })[forge.pki.oids.pkcs8ShroudedKeyBag] || []),
    ...(p12.getBags({ bagType: forge.pki.oids.keyBag })[forge.pki.oids.keyBag] || []),
  ];
  const certs = (p12.getBags({ bagType: forge.pki.oids.certBag })[forge.pki.oids.certBag] || []).map((b) => b.cert).filter(Boolean);
  const key = keyBags.find((b) => b.key)?.key;
  if (!key || !certs.length) throw new UserError('El archivo no trae una clave privada con su certificado. Para firmar se necesita un .p12 o .pfx completo.');
  if (!key.n) throw new UserError('Este certificado usa un tipo de clave (curva elíptica) que esta herramienta aún no sabe usar. Por ahora solo funcionan los certificados con clave RSA.');
  const cert = certs.find((c) => c.publicKey?.n && c.publicKey.n.equals(key.n)) || certs[0];
  const chain = certs.filter((c) => c !== cert);
  return { cert, key, chain, info: certInfo(cert) };
}

export function certInfo(cert) {
  const sub = cert.subject;
  const iss = cert.issuer;
  const name = attr(sub, 'CN') || attr(sub, 'O') || 'Sin nombre';
  const hay = [...sub.attributes.map((a) => fixUtf8(String(a.value || '')))];
  const san = cert.getExtension('subjectAltName');
  for (const a of san?.altNames || []) hay.push(String(a.value || ''));
  let rut = '';
  for (const t of [attr(sub, 'serialNumber'), ...hay]) {
    const m = RUT_RE.exec(t);
    if (m) { rut = m[0].replace(/\s+/g, ''); break; }
  }
  const now = new Date();
  const from = cert.validity.notBefore;
  const to = cert.validity.notAfter;
  const email = attr(sub, 'emailAddress') || (san?.altNames || []).find((a) => a.type === 1)?.value || '';
  return {
    name,
    rut,
    email,
    org: attr(sub, 'O'),
    issuer: attr(iss, 'CN') || attr(iss, 'O') || 'Desconocido',
    selfSigned: cert.isIssuer(cert),
    from,
    to,
    expired: now > to,
    notYet: now < from,
    fromText: fmtDate(from),
    toText: fmtDate(to),
  };
}

// ---------------------------------------------------------------- PDF

/** Cantidad de firmas digitales que el PDF ya trae (cuenta diccionarios con /ByteRange y /Contents). */
export function countSignatures(doc) {
  let n = 0;
  for (const [, o] of doc.context.enumerateIndirectObjects()) {
    if (o instanceof PDFDict && o.has(PDFName.of('ByteRange')) && o.has(PDFName.of('Contents'))) n++;
  }
  return n;
}

async function loadForSigning(bytes, name) {
  try {
    return await PDFLib.PDFDocument.load(bytes, { updateMetadata: false });
  } catch (e) {
    if (e instanceof PDFLib.EncryptedPDFError || /encrypt/i.test(String(e?.message))) {
      throw new UserError(`"${name}" tiene contraseña. Quítasela primero con la herramienta "Contraseña" del menú y luego fírmalo.`);
    }
    throw new UserError(`No se pudo procesar "${name}". Puede que esté dañado; prueba antes con la herramienta "Reparar".`);
  }
}

export async function inspectPdf(bytes, name) {
  const doc = await loadForSigning(bytes, name);
  return { signatures: countSignatures(doc), pages: doc.getPageCount() };
}

/** Texto -> cadena PDF en hex UTF-16BE (sirve para cualquier letra). */
const pdfText = (s) => '<FEFF' + [...s].map((c) => c.charCodeAt(0).toString(16).padStart(4, '0')).join('').toUpperCase() + '>';

class Out {
  constructor(base) { this.parts = []; this.pos = base; }
  add(x) { const u = typeof x === 'string' ? latin1(x) : x; this.parts.push(u); this.pos += u.length; return this; }
}
const objBytes = (o) => { const u = new Uint8Array(o.sizeInBytes()); o.copyBytesInto(u, 0); return u; };

function startxrefInfo(bytes) {
  const tail = binStr(bytes.subarray(Math.max(0, bytes.length - 2048)));
  const m = [...tail.matchAll(/startxref\s+(\d+)/g)].pop();
  if (!m) throw new UserError('El PDF está dañado (no se encuentra su índice). Prueba antes con "Reparar".');
  const prev = Number(m[1]);
  const at = binStr(bytes.subarray(prev, prev + 8));
  const isStream = !/^xref/.test(at);
  // /Size de la última revisión: los números de objeto nuevos deben empezar después (pdf-lib no cuenta los flujos de objetos).
  const head = binStr(bytes.subarray(prev, Math.min(bytes.length, prev + 4096)));
  const dict = isStream ? head : head.slice(head.indexOf('trailer'));
  const size = Number(/\/Size\s+(\d+)/.exec(dict)?.[1] || 0);
  return { prev, isStream, size };
}

function cornerRect(vw, vh, w, hh, corner, margin) {
  const right = corner.endsWith('der');
  const top = corner.startsWith('arriba');
  return { x: right ? vw - margin - w : margin, y: top ? vh - margin - hh : margin, w, h: hh };
}

/**
 * Firma el PDF. opts: { cert, key, chain, info, visible: null | { page (0..), corner, signature (dataURL|null) }, reason }
 * Devuelve Uint8Array con el PDF firmado (el original intacto + una actualización incremental).
 */
export async function signPdf(bytes, name, opts) {
  const forge = await loadForge();
  const { info } = opts;
  const doc = await loadForSigning(bytes, name);
  const ctx = doc.context;
  const trailer = ctx.trailerInfo;
  const { prev, isStream, size: origSize } = startxrefInfo(bytes);
  ctx.largestObjectNumber = Math.max(ctx.largestObjectNumber, origSize - 1);
  const origLargest = ctx.largestObjectNumber;
  const prior = countSignatures(doc);
  const now = new Date();

  const changed = new Set(); // referencias de objetos existentes que se reescriben
  const cat = ctx.lookup(trailer.Root, PDFDict);
  const getDict = (owner, ownerRef, key) => {
    const v = owner.get(PDFName.of(key));
    if (v instanceof PDFRef) { changed.add(v); return ctx.lookup(v, PDFDict); }
    if (v instanceof PDFDict) { changed.add(ownerRef); return v; }
    return null;
  };

  // Campo de firma + widget
  const sigRef = ctx.nextRef();
  const pageIdx = opts.visible ? opts.visible.page : 0;
  const page = doc.getPage(pageIdx);
  const widget = ctx.obj({ Type: 'Annot', Subtype: 'Widget', FT: 'Sig', T: PDFString.of(`Firma${prior + 1}`), V: sigRef, P: page.ref, F: 132 });
  const widgetRef = ctx.register(widget);
  const rect = [0, 0, 0, 0];

  if (opts.visible) {
    const v = opts.visible;
    const font = await doc.embedFont(PDFLib.StandardFonts.Helvetica);
    const bold = await doc.embedFont(PDFLib.StandardFonts.HelveticaBold);
    await font.embed();
    await bold.embed();
    const safe = (f, s) => [...s].map((c) => { try { f.encodeText(c); return c; } catch { return '?'; } }).join('');
    const cb = page.getCropBox();
    const R = ((page.getRotation().angle % 360) + 360) % 360;
    const vw = R % 180 ? cb.height : cb.width;
    const vh = R % 180 ? cb.width : cb.height;
    const bw = Math.min(236, vw - 20);
    const lines = [];
    const size = 8;
    const wrap = (text, f, sz, max) => {
      const out = [];
      let cur = '';
      for (const w of text.split(' ')) {
        const t = cur ? `${cur} ${w}` : w;
        if (f.widthOfTextAtSize(t, sz) > max && cur) { out.push(cur); cur = w; } else cur = t;
      }
      if (cur) out.push(cur);
      return out.slice(0, 2);
    };
    const hasImg = !!v.signature;
    const textX = hasImg ? 64 : 8;
    const maxW = bw - textX - 6;
    lines.push({ t: 'Firmado digitalmente por', f: font, sz: 7 });
    for (const l of wrap(safe(font, info.name), bold, 9, maxW)) lines.push({ t: l, f: bold, sz: 9 });
    if (info.rut) lines.push({ t: `RUT: ${info.rut}`, f: font, sz: size });
    lines.push({ t: `Fecha: ${fmtDate(now)} ${now.toLocaleTimeString('es-CL', { hour: '2-digit', minute: '2-digit' })}`, f: font, sz: size });
    const bh = Math.max(hasImg ? 56 : 0, 14 + lines.reduce((a, l) => a + l.sz + 3, 0));
    const r = cornerRect(vw, vh, bw, bh, v.corner, 18);
    // Visual (origen abajo-izquierda) -> espacio de la página sin girar
    let ux, uy, uw, uh;
    if (R === 0) { ux = r.x; uy = r.y; uw = r.w; uh = r.h; }
    else if (R === 90) { ux = cb.width - (r.y + r.h); uy = r.x; uw = r.h; uh = r.w; }
    else if (R === 180) { ux = cb.width - (r.x + r.w); uy = cb.height - (r.y + r.h); uw = r.w; uh = r.h; }
    else { ux = r.y; uy = cb.height - (r.x + r.w); uw = r.h; uh = r.w; }
    rect[0] = cb.x + ux; rect[1] = cb.y + uy; rect[2] = cb.x + ux + uw; rect[3] = cb.y + uy + uh;
    const matrix = { 0: [1, 0, 0, 1, 0, 0], 90: [0, 1, -1, 0, 0, 0], 180: [-1, 0, 0, -1, 0, 0], 270: [0, -1, 1, 0, 0, 0] }[R];
    // Contenido
    let cs = `q 0.95 0.97 1 rg 0 0 ${bw} ${bh} re f 0.12 0.25 0.69 RG 1 w 0.5 0.5 ${bw - 1} ${bh - 1} re S Q\n`;
    const xobj = {};
    if (hasImg) {
      const png = await doc.embedPng(Uint8Array.from(atob(v.signature.split(',')[1]), (c) => c.charCodeAt(0)));
      await png.embed();
      xobj.Im1 = png.ref;
      const k = Math.min(52 / png.width, (bh - 8) / png.height);
      cs += `q ${png.width * k} 0 0 ${png.height * k} 6 ${(bh - png.height * k) / 2} cm /Im1 Do Q\n`;
    }
    let y = bh - 8;
    cs += 'BT 0.1 0.1 0.1 rg\n';
    for (const l of lines) {
      y -= l.sz;
      cs += `/${l.f === bold ? 'F2' : 'F1'} ${l.sz} Tf 1 0 0 1 ${textX} ${y.toFixed(2)} Tm ${l.f.encodeText(safe(l.f, l.t))} Tj\n`;
      y -= 3;
    }
    cs += 'ET\n';
    const ap = ctx.stream(cs, { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, bw, bh], Matrix: matrix, Resources: { Font: { F1: font.ref, F2: bold.ref }, XObject: xobj } });
    widget.set(PDFName.of('AP'), ctx.obj({ N: ctx.register(ap) }));
  }
  widget.set(PDFName.of('Rect'), ctx.obj(rect));

  // La página enlaza el widget
  const annots = page.node.get(PDFName.of('Annots'));
  if (annots instanceof PDFRef) { const a = ctx.lookup(annots, PDFArray); a.push(widgetRef); changed.add(annots); }
  else if (annots instanceof PDFArray) { annots.push(widgetRef); changed.add(page.ref); }
  else { page.node.set(PDFName.of('Annots'), ctx.obj([widgetRef])); changed.add(page.ref); }

  // Formulario del documento
  let acro = getDict(cat, trailer.Root, 'AcroForm');
  if (!acro) { acro = ctx.obj({}); cat.set(PDFName.of('AcroForm'), acro); changed.add(trailer.Root); }
  const fields = acro.get(PDFName.of('Fields'));
  if (fields instanceof PDFRef) { ctx.lookup(fields, PDFArray).push(widgetRef); changed.add(fields); }
  else if (fields instanceof PDFArray) fields.push(widgetRef);
  else acro.set(PDFName.of('Fields'), ctx.obj([widgetRef]));
  acro.set(PDFName.of('SigFlags'), PDFNumber.of(3));

  // ---- Escribir la actualización
  const out = new Out(bytes.length);
  const last = bytes[bytes.length - 1];
  if (last !== 10 && last !== 13) out.add('\n');
  const offsets = new Map(); // número -> { off, gen }
  const writeObj = (ref, body) => {
    offsets.set(ref.objectNumber, { off: out.pos, gen: ref.generationNumber });
    out.add(`${ref.objectNumber} ${ref.generationNumber} obj\n`).add(body).add('\nendobj\n');
  };
  for (const ref of changed) writeObj(ref, objBytes(ctx.lookup(ref)));
  for (const [ref, o] of ctx.enumerateIndirectObjects()) {
    if (ref.objectNumber > origLargest && ref.objectNumber !== sigRef.objectNumber) writeObj(ref, objBytes(o));
  }
  // Diccionario de la firma, con los huecos para /ByteRange y /Contents
  offsets.set(sigRef.objectNumber, { off: out.pos, gen: 0 });
  const nameHex = pdfText(info.name);
  const reason = opts.reason ? `/Reason ${pdfText(opts.reason)} ` : '';
  const md = `D:${now.getUTCFullYear()}${String(now.getUTCMonth() + 1).padStart(2, '0')}${String(now.getUTCDate()).padStart(2, '0')}${String(now.getUTCHours()).padStart(2, '0')}${String(now.getUTCMinutes()).padStart(2, '0')}${String(now.getUTCSeconds()).padStart(2, '0')}Z`;
  out.add(`${sigRef.objectNumber} 0 obj\n<< /Type /Sig /Filter /Adobe.PPKLite /SubFilter /adbe.pkcs7.detached /Name ${nameHex} ${reason}/M (${md}) /ByteRange [`);
  const brPos = out.pos;
  out.add(' '.repeat(BR_WIDTH));
  out.add('] /Contents <');
  const contentsStart = out.pos - 1; // posición de '<'
  out.add('0'.repeat(SIG_BYTES * 2));
  out.add('> >>\nendobj\n');
  const contentsEnd = contentsStart + 1 + SIG_BYTES * 2 + 1; // después de '>'

  // Tabla de referencias cruzadas
  const size = ctx.largestObjectNumber + 1;
  const extra = [];
  if (trailer.Info) extra.push(`/Info ${trailer.Info.objectNumber} ${trailer.Info.generationNumber} R`);
  if (trailer.ID) extra.push(`/ID ${new TextDecoder('latin1').decode(objBytes(trailer.ID))}`);
  const root = `/Root ${trailer.Root.objectNumber} ${trailer.Root.generationNumber} R`;
  const nums = [...offsets.keys()].sort((a, b) => a - b);
  const xrefPos = out.pos;
  if (!isStream) {
    let s = 'xref\n';
    for (let i = 0; i < nums.length;) {
      let j = i;
      while (j + 1 < nums.length && nums[j + 1] === nums[j] + 1) j++;
      s += `${nums[i]} ${j - i + 1}\n`;
      for (let k = i; k <= j; k++) { const e = offsets.get(nums[k]); s += `${String(e.off).padStart(10, '0')} ${String(e.gen).padStart(5, '0')} n \n`; }
      i = j + 1;
    }
    out.add(s + `trailer\n<< /Size ${size} ${root} /Prev ${prev} ${extra.join(' ')} >>\nstartxref\n${xrefPos}\n%%EOF\n`);
  } else {
    const xnum = size;
    offsets.set(xnum, { off: xrefPos, gen: 0 });
    const all = [...offsets.keys()].sort((a, b) => a - b);
    const idx = [];
    const data = [];
    for (let i = 0; i < all.length;) {
      let j = i;
      while (j + 1 < all.length && all[j + 1] === all[j] + 1) j++;
      idx.push(all[i], j - i + 1);
      for (let k = i; k <= j; k++) { const e = offsets.get(all[k]); data.push(1, (e.off >>> 24) & 255, (e.off >>> 16) & 255, (e.off >>> 8) & 255, e.off & 255, (e.gen >> 8) & 255, e.gen & 255); }
      i = j + 1;
    }
    out.add(`${xnum} 0 obj\n<< /Type /XRef /Size ${xnum + 1} /W [1 4 2] /Index [${idx.join(' ')}] ${root} /Prev ${prev} ${extra.join(' ')} /Length ${data.length} >>\nstream\n`);
    out.add(Uint8Array.from(data));
    out.add(`\nendstream\nendobj\nstartxref\n${xrefPos}\n%%EOF\n`);
  }

  const file = new Uint8Array(out.pos);
  file.set(bytes, 0);
  let p = bytes.length;
  for (const part of out.parts) { file.set(part, p); p += part.length; }

  // ---- ByteRange y firma
  const br = `0 ${contentsStart} ${contentsEnd} ${file.length - contentsEnd}`;
  file.set(latin1(br.padEnd(BR_WIDTH, ' ')), brPos);
  const signed = new Uint8Array(contentsStart + (file.length - contentsEnd));
  signed.set(file.subarray(0, contentsStart), 0);
  signed.set(file.subarray(contentsEnd), contentsStart);
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', signed));
  const cms = buildCms(forge, opts, digest, now);
  if (cms.length > SIG_BYTES) throw new UserError('La firma de este certificado es más grande de lo previsto (cadena de certificados muy larga).');
  const hex = [...cms].map((b) => b.toString(16).padStart(2, '0')).join('').toUpperCase().padEnd(SIG_BYTES * 2, '0');
  file.set(latin1(hex), contentsStart + 1);
  return file;
}

/** CMS SignedData desacoplado, SHA-256. El digest ya está calculado (no se carga el PDF entero como texto). */
function buildCms(forge, { cert, key, chain }, digest, now) {
  const p7 = forge.pkcs7.createSignedData();
  p7.content = forge.util.createBuffer('');
  p7.addCertificate(cert);
  chain.forEach((c) => p7.addCertificate(c));
  p7.addSigner({
    key,
    certificate: cert,
    digestAlgorithm: forge.pki.oids.sha256,
    authenticatedAttributes: [
      { type: forge.pki.oids.contentType, value: forge.pki.oids.data },
      { type: forge.pki.oids.messageDigest },
      { type: forge.pki.oids.signingTime, value: now },
    ],
  });
  // forge vuelve a codificar en UTF-8 el nombre del emisor; como lo lee en bruto, tildes y ñ saldrían dobles
  // y el visor no encontraría el certificado. Se le entrega el texto ya decodificado.
  p7.signers[0].issuer = cert.issuer.attributes.map((a) => (a.valueTagClass === forge.asn1.Type.UTF8 ? { ...a, value: fixUtf8(String(a.value)) } : a));
  // forge calcula el digest del contenido; aquí entrega el que ya tenemos (la primera instancia es la del contenido).
  const orig = forge.md.sha256.create;
  let n = 0;
  forge.md.sha256.create = () => {
    if (n++ === 0) return { start() { return this; }, update() {}, digest: () => forge.util.createBuffer(binStr(digest)) };
    return orig();
  };
  try {
    p7.sign({ detached: true });
  } finally {
    forge.md.sha256.create = orig;
  }
  return latin1(forge.asn1.toDer(p7.toAsn1()).getBytes());
}
