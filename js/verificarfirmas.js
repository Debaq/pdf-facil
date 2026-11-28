// Revisar las firmas digitales de un PDF: quién firmó, si el documento cambió y si la firma está intacta.
// Todo ocurre en este equipo. No se comprueba la confianza en el emisor (no hay lista de autoridades).
import { loadForge, certInfo } from './firmacert.js';

const binStr = (u8) => { let s = ''; for (let i = 0; i < u8.length; i += 8192) s += String.fromCharCode.apply(null, u8.subarray(i, i + 8192)); return s; };
const latin1 = (s) => Uint8Array.from(s, (c) => c.charCodeAt(0) & 0xff);
const fixUtf8 = (s) => { try { return decodeURIComponent(escape(s)); } catch { return s; } };

const HASHES = {
  '1.3.14.3.2.26': { name: 'SHA-1', md: 'sha1' },
  '2.16.840.1.101.3.4.2.1': { name: 'SHA-256', md: 'sha256' },
  '2.16.840.1.101.3.4.2.2': { name: 'SHA-384', md: 'sha384' },
  '2.16.840.1.101.3.4.2.3': { name: 'SHA-512', md: 'sha512' },
};
const OID_SIGNED_DATA = '1.2.840.113549.1.7.2';
const OID_MESSAGE_DIGEST = '1.2.840.113549.1.9.4';
const OID_SIGNING_TIME = '1.2.840.113549.1.9.5';
const OID_RSA_PSS = '1.2.840.113549.1.1.10';

// ---------------------------------------------------------------- lectura de textos del PDF

/** Lee un texto del diccionario de la firma: (…) o <…>. Devuelve '' si no está. */
function pdfString(dict, key) {
  const m = new RegExp(`/${key}(?![A-Za-z0-9_.])\\s*`).exec(dict);
  if (!m) return '';
  let i = m.index + m[0].length;
  let raw = '';
  if (dict[i] === '(') {
    let depth = 0;
    for (; i < dict.length; i++) {
      const c = dict[i];
      if (c === '\\') {
        const n = dict[++i];
        if (n === 'n') raw += '\n'; else if (n === 'r') raw += '\r'; else if (n === 't') raw += '\t';
        else if (n === 'b') raw += '\b'; else if (n === 'f') raw += '\f';
        else if (/[0-7]/.test(n)) { let o = n; while (o.length < 3 && /[0-7]/.test(dict[i + 1])) o += dict[++i]; raw += String.fromCharCode(parseInt(o, 8) & 255); }
        else if (n === '\n' || n === '\r') { if (n === '\r' && dict[i + 1] === '\n') i++; }
        else raw += n;
        continue;
      }
      if (c === '(') { if (depth++ === 0) continue; }
      if (c === ')') { if (--depth === 0) break; }
      raw += c;
    }
  } else if (dict[i] === '<' && dict[i + 1] !== '<') {
    const end = dict.indexOf('>', i);
    if (end < 0) return '';
    const h = dict.slice(i + 1, end).replace(/\s+/g, '');
    for (let k = 0; k < h.length; k += 2) raw += String.fromCharCode(parseInt(h.slice(k, k + 2).padEnd(2, '0'), 16));
  } else return '';
  if (raw.startsWith('\xFE\xFF')) {
    let s = '';
    for (let k = 2; k + 1 < raw.length; k += 2) s += String.fromCharCode((raw.charCodeAt(k) << 8) | raw.charCodeAt(k + 1));
    return s.trim();
  }
  if (raw.startsWith('\xEF\xBB\xBF')) return fixUtf8(raw.slice(3)).trim();
  return raw.trim();
}

const pdfName = (dict, key) => new RegExp(`/${key}(?![A-Za-z0-9_.])\\s*/([^\\s/<>\\[\\]()]+)`).exec(dict)?.[1] || '';

/** D:20240315123000+03'00' -> Date */
export function parsePdfDate(s) {
  const m = /^D?:?(\d{4})(\d{2})?(\d{2})?(\d{2})?(\d{2})?(\d{2})?\s*(Z|[+-]\d{2}'?(?:\d{2}'?)?)?/.exec(s || '');
  if (!m) return null;
  const [, y, mo = '01', d = '01', hh = '00', mi = '00', ss = '00', tz = 'Z'] = m;
  let off = 0;
  const t = /([+-])(\d{2})'?(\d{2})?/.exec(tz);
  if (t) off = (t[1] === '-' ? -1 : 1) * (Number(t[2]) * 60 + Number(t[3] || 0));
  const dt = new Date(Date.UTC(+y, +mo - 1, +d, +hh, +mi, +ss) - off * 60000);
  return isNaN(dt) ? null : dt;
}

// ---------------------------------------------------------------- criptografía

async function subtleHash(alg, parts) {
  let total = 0;
  for (const p of parts) total += p.length;
  const all = new Uint8Array(total);
  let o = 0;
  for (const p of parts) { all.set(p, o); o += p.length; }
  return new Uint8Array(await crypto.subtle.digest(alg, all));
}
const sameBytes = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);

/** Abre el CMS (PKCS#7) de /Contents. Devuelve las piezas que hacen falta para verificar. */
function parseCms(forge, u8) {
  const A = forge.asn1;
  const asn1 = A.fromDer(forge.util.createBuffer(binStr(u8)), { strict: false, parseAllBytes: false });
  if (A.derToOid(asn1.value[0].value) !== OID_SIGNED_DATA) throw new Error('no es signedData');
  const sd = asn1.value[1].value[0].value;
  const encap = sd[2];
  let k = 3;
  let certNodes = [];
  while (sd[k] && sd[k].tagClass === A.Class.CONTEXT_SPECIFIC) { if (sd[k].type === 0) certNodes = sd[k].value; k++; }
  const signerInfos = sd[k];
  if (!signerInfos || !signerInfos.value.length) throw new Error('sin firmante');
  const si = signerInfos.value[0].value;
  let j = 2;
  const sid = si[1];
  const digestOid = A.derToOid(si[j++].value[0].value);
  let attrs = null;
  if (si[j].tagClass === A.Class.CONTEXT_SPECIFIC && si[j].type === 0) attrs = si[j++];
  const sigAlgOid = A.derToOid(si[j++].value[0].value);
  const signature = si[j++].value;
  // contenido incluido (solo en adbe.pkcs7.sha1)
  let eContent = null;
  const ec = encap.value[1]?.value?.[0];
  if (ec) eContent = Array.isArray(ec.value) ? ec.value.map((x) => x.value).join('') : ec.value;
  const certs = [];
  for (const n of certNodes) { try { certs.push(forge.pki.certificateFromAsn1(n)); } catch { /* clave o formato que forge no entiende */ } }
  return { A, sid, digestOid, attrs, sigAlgOid, signature, eContent, certs };
}

function pickSignerCert(forge, cms) {
  const { sid, certs, A } = cms;
  if (sid.tagClass === A.Class.UNIVERSAL) {
    const ser = forge.util.bytesToHex(sid.value[1].value || '').replace(/^0+/, '');
    return certs.find((c) => c.serialNumber.replace(/^0+/, '') === ser) || null;
  }
  const ski = forge.util.bytesToHex(sid.value || '');
  return certs.find((c) => { const e = c.getExtension('subjectKeyIdentifier'); return e && forge.util.bytesToHex(e.subjectKeyIdentifier || '') === ski; }) || null;
}

function attrValue(cms, oid) {
  if (!cms.attrs) return null;
  for (const a of cms.attrs.value) {
    if (cms.A.derToOid(a.value[0].value) === oid) return a.value[1].value[0];
  }
  return null;
}

// ---------------------------------------------------------------- búsqueda de firmas en el PDF

/** Encuentra los diccionarios de firma buscando /ByteRange + /Contents directamente en los bytes. */
export function findSignatures(bytes) {
  const text = binStr(bytes);
  const out = [];
  const re = /\/ByteRange\s*\[\s*(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s*\]/g;
  let m;
  while ((m = re.exec(text))) {
    const [a, b, c, d] = m.slice(1).map(Number);
    const brIdx = m.index;
    // /Contents ocupa exactamente el hueco entre los dos tramos: <…hex…>
    if (!(a === 0 && b > 0 && c > b + 1 && c <= bytes.length && text[b] === '<' && text[c - 1] === '>')) {
      // Rangos en cero: campo de firma sin firmar. Otro caso raro se informa como dañado.
      if (a === 0 && b === 0 && c === 0 && d === 0) out.push({ empty: true, range: [a, b, c, d] });
      else if (a === 0 && b > 0 && c > b) out.push({ broken: true, range: [a, b, c, d] });
      continue;
    }
    const hexTxt = text.slice(b + 1, c - 1).replace(/\s+/g, '');
    const start = Math.max(0, text.lastIndexOf(' obj', Math.min(brIdx, b)));
    let end = text.indexOf('endobj', Math.max(brIdx, c));
    if (end < 0) end = Math.min(text.length, c + 4000);
    const dict = text.slice(start, Math.min(brIdx, b)) + ' ' + m[0] + ' ' + text.slice(c, end);
    const evenHex = hexTxt.length % 2 ? hexTxt.slice(0, -1) : hexTxt;
    const cont = new Uint8Array(evenHex.length / 2);
    for (let i = 0; i < cont.length; i++) cont[i] = parseInt(evenHex.slice(i * 2, i * 2 + 2), 16);
    out.push({
      range: [a, b, c, d],
      contents: cont,
      empty: !cont.some((x) => x),
      subFilter: pdfName(dict, 'SubFilter'),
      type: pdfName(dict, 'Type'),
      reason: pdfString(dict, 'Reason'),
      location: pdfString(dict, 'Location'),
      contact: pdfString(dict, 'ContactInfo'),
      signerName: pdfString(dict, 'Name'),
      m: parsePdfDate(pdfString(dict, 'M')),
    });
  }
  return out;
}

// ---------------------------------------------------------------- verificación

const fmtDay = (d) => d.toLocaleDateString('es-CL', { day: '2-digit', month: '2-digit', year: 'numeric' });
export const fmtDateTime = (d) => `${fmtDay(d)} ${d.toLocaleTimeString('es-CL', { hour: '2-digit', minute: '2-digit' })}`;

async function verifyOne(forge, sig, bytes, later) {
  const r = {
    kind: /RFC3161/i.test(sig.subFilter) || sig.type === 'DocTimeStamp' ? 'timestamp' : 'firma',
    subFilter: sig.subFilter,
    reason: sig.reason,
    location: sig.location,
    status: 'unknown', // ok | bad | unknown
    headline: '',
    laterChanges: false,
    laterSignatures: later,
    name: '', rut: '', org: '', email: '', issuer: '', selfSigned: false,
    from: null, to: null, fromText: '', toText: '', validAtSigning: null,
    signedAt: sig.m,
  };
  const [a, b, c, d] = sig.range;
  const bad = (why) => { r.status = 'bad'; r.headline = 'La firma NO es válida: el documento fue modificado o la firma está dañada'; r.why = why; };
  if (sig.broken || c + d > bytes.length) { bad('rango'); return r; }
  // ¿Se agregó algo después de lo que cubre la firma?
  const tail = bytes.subarray(c + d);
  if (tail.some((x) => x > 32)) r.laterChanges = true;
  if (r.kind === 'timestamp') {
    r.headline = 'Sello de tiempo del documento. Esta herramienta no puede comprobarlo.';
    return r;
  }

  let cms;
  try { cms = parseCms(forge, sig.contents); } catch (e) {
    console.warn('CMS', e);
    r.headline = 'No se pudo leer esta firma (formato que esta herramienta no entiende)';
    return r;
  }
  // Datos del certificado
  const cert = pickSignerCert(forge, cms);
  if (cert) {
    const i = certInfo(cert);
    Object.assign(r, { name: i.name, rut: i.rut, org: i.org, email: i.email, issuer: i.issuer, selfSigned: i.selfSigned, from: i.from, to: i.to, fromText: i.fromText, toText: i.toText });
  } else if (sig.signerName) r.name = sig.signerName;

  // Fecha de la firma: la que va firmada dentro del PKCS#7 y, si no, la del PDF (/M)
  const st = attrValue(cms, OID_SIGNING_TIME);
  if (st) {
    try { r.signedAt = st.type === cms.A.Type.GENERALIZEDTIME ? cms.A.generalizedTimeToDate(st.value) : cms.A.utcTimeToDate(st.value); } catch { /* usa /M */ }
  }
  if (r.signedAt && r.from && r.to) r.validAtSigning = r.signedAt >= r.from && r.signedAt <= r.to;

  // Qué algoritmos usa
  const hash = HASHES[cms.digestOid];
  if (!hash) { r.headline = 'Esta firma usa un algoritmo que esta herramienta no sabe comprobar'; return r; }
  if (cms.sigAlgOid === OID_RSA_PSS || /^1\.2\.840\.10045/.test(cms.sigAlgOid)) { r.headline = 'Esta firma usa un tipo de clave (curva elíptica o RSA-PSS) que esta herramienta aún no sabe comprobar'; return r; }
  if (!cert || !cert.publicKey?.n) {
    r.headline = cert ? 'El certificado usa un tipo de clave que esta herramienta aún no sabe comprobar' : 'La firma no trae el certificado de quien firmó, así que no se puede comprobar';
    return r;
  }

  // 1) Los bytes del PDF que cubre la firma
  const covered = [bytes.subarray(a, a + b), bytes.subarray(c, c + d)];
  const docHash = await subtleHash(hash.name, covered);
  let signedContent = docHash; // lo que firma el PKCS#7 (o su resumen)
  let digestOk = true;
  const hasInside = cms.eContent != null && cms.eContent.length > 0;
  if (hasInside) {
    // adbe.pkcs7.sha1: dentro de la firma viene el SHA-1 del documento
    const inside = latin1(cms.eContent);
    digestOk = /pkcs7\.sha1/i.test(sig.subFilter) && sameBytes(inside, await subtleHash('SHA-1', covered));
    signedContent = inside;
  }
  // 2) El resumen firmado (messageDigest) debe ser el del contenido
  let toVerify;
  if (cms.attrs) {
    const md = attrValue(cms, OID_MESSAGE_DIGEST);
    const mdBytes = md ? latin1(md.value) : null;
    const expected = hasInside ? await subtleHash(hash.name, [signedContent]) : docHash;
    if (!mdBytes || !sameBytes(mdBytes, expected)) digestOk = false;
    // 3) La firma RSA sobre los atributos firmados (se codifican como SET para firmar)
    const A = cms.A;
    const der = A.toDer(A.create(A.Class.UNIVERSAL, A.Type.SET, true, cms.attrs.value)).getBytes();
    const m = forge.md[hash.md].create();
    m.update(der);
    toVerify = m.digest().getBytes();
  } else {
    toVerify = binStr(signedContent);
  }
  let sigOk = false;
  try { sigOk = cert.publicKey.verify(toVerify, cms.signature); } catch { sigOk = false; }

  r.digestOk = digestOk;
  r.sigOk = sigOk;
  if (digestOk && sigOk) {
    r.status = 'ok';
    r.headline = 'Firma válida: el documento no cambió desde que se firmó';
  } else bad(!digestOk ? 'digest' : 'firma');
  return r;
}

/** Revisa todas las firmas. Devuelve { signatures: [...], empty: n } */
export async function verifyPdfSignatures(bytes) {
  const forge = await loadForge();
  const found = findSignatures(bytes);
  const real = found.filter((s) => !s.empty);
  const signatures = [];
  for (const s of real) {
    const later = real.filter((o) => o !== s && o.range[1] > s.range[2]).length;
    try {
      signatures.push(await verifyOne(forge, s, bytes, later));
    } catch (e) {
      console.error(e);
      signatures.push({ kind: 'firma', status: 'unknown', headline: 'No se pudo revisar esta firma', reason: '', location: '', laterChanges: false, laterSignatures: 0 });
    }
  }
  signatures.sort((x, y) => (x.signedAt?.getTime() ?? 0) - (y.signedAt?.getTime() ?? 0));
  return { signatures, empty: found.filter((s) => s.empty).length };
}

// ---------------------------------------------------------------- informe en PDF

/** Informe corto en PDF con el resultado. */
export async function buildReport(fileName, result) {
  const { PDFDocument, StandardFonts, rgb } = PDFLib;
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const safe = (s) => [...String(s ?? '')].map((c) => { try { font.encodeText(c); return c; } catch { return '?'; } }).join('');
  const W = 595, H = 842, M = 50;
  let page = doc.addPage([W, H]);
  let y = H - M;
  const line = (text, { f = font, size = 11, color = rgb(0.16, 0.13, 0.1), indent = 0, gap = 4 } = {}) => {
    const maxW = W - 2 * M - indent;
    const rows = [];
    let cur = '';
    for (const w of safe(text).split(/\s+/)) {
      const t = cur ? `${cur} ${w}` : w;
      if (f.widthOfTextAtSize(t, size) > maxW && cur) { rows.push(cur); cur = w; } else cur = t;
    }
    rows.push(cur);
    for (const r of rows) {
      if (y < M + size) { page = doc.addPage([W, H]); y = H - M; }
      page.drawText(r, { x: M + indent, y: y - size, size, font: f, color });
      y -= size + gap;
    }
  };
  line('Informe de firmas digitales', { f: bold, size: 18, gap: 8 });
  line(`Archivo: ${fileName}`);
  line(`Revisado el ${fmtDateTime(new Date())} con PDF Fácil (en este equipo, sin subir nada).`, { size: 9, color: rgb(0.45, 0.4, 0.36), gap: 10 });
  if (!result.signatures.length) line('Este PDF no tiene firmas digitales. Una firma dibujada o escaneada no es una firma digital.', { f: bold });
  result.signatures.forEach((s, i) => {
    y -= 8;
    const col = s.status === 'ok' ? rgb(0.07, 0.5, 0.3) : s.status === 'bad' ? rgb(0.75, 0.15, 0.15) : rgb(0.65, 0.4, 0);
    line(`${s.kind === 'timestamp' ? 'Sello de tiempo' : 'Firma'} ${i + 1}`, { f: bold, size: 13, gap: 4 });
    line(s.headline, { f: bold, color: col, gap: 5 });
    const row = (k, v) => v && line(`${k}: ${v}`, { indent: 10, gap: 3 });
    row('A nombre de', s.name);
    row('RUT', s.rut);
    row('Organización', s.org);
    row('Certificado emitido por', s.issuer && s.issuer + (s.selfSigned ? ' (certificado propio)' : ''));
    row('Firmado el', s.signedAt ? fmtDateTime(s.signedAt) : '');
    row('Certificado vale', s.fromText ? `del ${s.fromText} al ${s.toText}` : '');
    if (s.validAtSigning != null) row('Al firmar', s.validAtSigning ? 'el certificado estaba vigente' : 'el certificado NO estaba vigente');
    row('Motivo', s.reason);
    row('Lugar', s.location);
    if (s.laterChanges) line('Después de esta firma se agregaron cambios al archivo (por ejemplo otra firma o anotaciones).', { indent: 10, color: rgb(0.65, 0.4, 0) });
  });
  y -= 12;
  line('Importante: esta revisión comprueba que el documento no cambió y quién figura en el certificado, pero no puede saber si quien emitió el certificado es una entidad de confianza (no tiene una lista de autoridades). Para eso, ábrelo también en Adobe Acrobat.', { size: 9, color: rgb(0.45, 0.4, 0.36) });
  return await doc.save();
}
