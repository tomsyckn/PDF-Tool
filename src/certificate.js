// Tamper-evident digital signatures (PKCS#7 / "adbe.pkcs7.detached", the
// same kind Adobe Acrobat creates).
//
// A "Digital ID" is a private key + certificate stored in a password
// protected .p12 bundle in the app's local storage. Users can create one
// here (self-signed) or import one issued by their employer / a CA.

import './polyfills.js';
import forge from 'node-forge';
import { pdflibAddPlaceholder } from '@signpdf/placeholder-pdf-lib';
import signpdfModule from '@signpdf/signpdf';
import { P12Signer } from '@signpdf/signer-p12';

const signpdf = signpdfModule.default ?? signpdfModule;
const KEY = 'pdftool.digitalid.v1';

export function getDigitalId() {
  try { return JSON.parse(localStorage.getItem(KEY) || 'null'); } catch { return null; }
}
export function removeDigitalId() {
  localStorage.removeItem(KEY);
  sessionPassword = null;
}
function storeId(id) {
  localStorage.setItem(KEY, JSON.stringify(id));
}

function certSummary(cert) {
  const get = (name) => cert.subject.getField(name)?.value || '';
  return {
    name: get('CN'),
    email: get('E') || cert.subject.getField({ name: 'emailAddress' })?.value || '',
    org: get('O'),
    issuer: cert.issuer.getField('CN')?.value || '',
    selfSigned: cert.isIssuer(cert),
    validFrom: cert.validity.notBefore.toISOString(),
    validTo: cert.validity.notAfter.toISOString(),
    fingerprint: forge.md.sha256.create().update(forge.asn1.toDer(forge.pki.certificateToAsn1(cert)).getBytes()).digest().toHex().toUpperCase().match(/.{2}/g).slice(0, 8).join(':'),
  };
}

async function generateKeyPair() {
  // WebCrypto is native and fast; forge's pure-JS fallback can take a few seconds.
  try {
    const kp = await crypto.subtle.generateKey(
      { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
      true, ['sign', 'verify'],
    );
    const pkcs8 = new Uint8Array(await crypto.subtle.exportKey('pkcs8', kp.privateKey));
    let bin = '';
    for (const b of pkcs8) bin += String.fromCharCode(b);
    const privateKey = forge.pki.privateKeyFromAsn1(forge.asn1.fromDer(bin));
    const publicKey = forge.pki.setRsaPublicKey(privateKey.n, privateKey.e);
    return { privateKey, publicKey };
  } catch {
    return forge.pki.rsa.generateKeyPair({ bits: 2048, e: 0x10001 });
  }
}

/** Create a self-signed Digital ID valid for 10 years. */
export async function createDigitalId({ name, email, org, password }) {
  const keys = await generateKeyPair();
  const cert = forge.pki.createCertificate();
  cert.publicKey = keys.publicKey;
  cert.serialNumber = '01' + forge.util.bytesToHex(forge.random.getBytesSync(15));
  cert.validity.notBefore = new Date(Date.now() - 60_000);
  cert.validity.notAfter = new Date(Date.now() + 10 * 365.25 * 864e5);
  const attrs = [{ name: 'commonName', value: name }];
  if (org) attrs.push({ name: 'organizationName', value: org });
  if (email) attrs.push({ name: 'emailAddress', value: email });
  cert.setSubject(attrs);
  cert.setIssuer(attrs);
  cert.setExtensions([
    { name: 'basicConstraints', cA: false },
    { name: 'keyUsage', digitalSignature: true, nonRepudiation: true },
    { name: 'extKeyUsage', emailProtection: true },
    { name: 'subjectKeyIdentifier' },
  ]);
  cert.sign(keys.privateKey, forge.md.sha256.create());
  const p12 = forge.pkcs12.toPkcs12Asn1(keys.privateKey, [cert], password, { algorithm: '3des', friendlyName: name });
  const id = { p12: forge.util.encode64(forge.asn1.toDer(p12).getBytes()), created: new Date().toISOString(), imported: false, ...certSummary(cert) };
  storeId(id);
  sessionPassword = password;
  return id;
}

/** Open a .p12/.pfx and return { key, cert, chain } (throws on wrong password). */
function openP12(p12b64, password) {
  const der = forge.util.decode64(p12b64);
  const p12 = forge.pkcs12.pkcs12FromAsn1(forge.asn1.fromDer(der), password);
  const keyBags = [
    ...(p12.getBags({ bagType: forge.pki.oids.pkcs8ShroudedKeyBag })[forge.pki.oids.pkcs8ShroudedKeyBag] || []),
    ...(p12.getBags({ bagType: forge.pki.oids.keyBag })[forge.pki.oids.keyBag] || []),
  ];
  const certs = (p12.getBags({ bagType: forge.pki.oids.certBag })[forge.pki.oids.certBag] || []).map((b) => b.cert).filter(Boolean);
  const key = keyBags[0]?.key;
  if (!key || !certs.length) throw new Error('This file does not contain a private key and certificate.');
  const cert = certs.find((c) => c.publicKey.n?.equals?.(key.n)) || certs[0];
  return { key, cert, chain: certs };
}

/** Import a .p12/.pfx file (bytes) issued elsewhere. */
export function importDigitalId(bytes, password) {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  const p12 = forge.util.encode64(bin);
  const { cert } = openP12(p12, password);
  const id = { p12, created: new Date().toISOString(), imported: true, ...certSummary(cert) };
  storeId(id);
  sessionPassword = password;
  return id;
}

export function checkPassword(password) {
  const id = getDigitalId();
  if (!id) return false;
  try { openP12(id.p12, password); return true; } catch { return false; }
}

/** Raw .p12 bytes for backing up the Digital ID. */
export function exportDigitalId() {
  const id = getDigitalId();
  if (!id) return null;
  const bin = forge.util.decode64(id.p12);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

let sessionPassword = null;
export const rememberedPassword = () => sessionPassword;
export const rememberPassword = (pw) => { sessionPassword = pw; };

/**
 * Digitally sign a pdf-lib document. Must be the very last step before
 * writing the file: any later change breaks the signature (that's the point).
 */
export async function signPdf(pdf, { page, rect, password, reason = 'I have reviewed and signed this document', location = '' }) {
  const id = getDigitalId();
  if (!id) throw new Error('No Digital ID has been set up.');
  pdflibAddPlaceholder({
    pdfDoc: pdf,
    pdfPage: pdf.getPage(page),
    reason,
    contactInfo: id.email || '',
    name: id.name,
    location,
    signingTime: new Date(),
    widgetRect: rect,
    appName: 'PDF Tool',
    signatureLength: 16384,
  });
  const unsigned = await pdf.save({ useObjectStreams: false });
  const p12 = Buffer.from(forge.util.decode64(id.p12), 'binary');
  const signer = new P12Signer(p12, { passphrase: password });
  const signed = await signpdf.sign(Buffer.from(unsigned), signer);
  return new Uint8Array(signed);
}

/* ------------------------------------------------------------------ */
/* Verification                                                        */
/* ------------------------------------------------------------------ */

function latin1(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return s;
}

/**
 * Check every digital signature in a PDF.
 * Returns [{ name, signedAt, reason, intact, coversWholeFile, trusted, selfSigned, error }]
 */
export function verifySignatures(bytes) {
  const raw = latin1(bytes);
  const results = [];
  const re = /\/ByteRange\s*\[\s*(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s*\]/g;
  let m;
  while ((m = re.exec(raw))) {
    const [a, b, c, d] = m.slice(1).map(Number);
    const r = { intact: false, coversWholeFile: c + d === bytes.length, error: null };
    try {
      // The signature itself is the hex string between the two signed ranges.
      const hole = raw.slice(a + b, c).trim();
      const hex = hole.replace(/^</, '').replace(/>$/, '').replace(/(00)+$/, '');
      const der = forge.util.hexToBytes(hex.length % 2 ? hex + '0' : hex);
      const msg = forge.pkcs7.messageFromAsn1(forge.asn1.fromDer(der, { strict: false }));
      const cert = msg.certificates[0];
      const info = certSummary(cert);
      r.name = info.name;
      r.email = info.email;
      r.issuer = info.issuer;
      r.selfSigned = info.selfSigned;

      const signerInfo = msg.rawCapture;
      const attrsAsn1 = signerInfo.authenticatedAttributes;
      const digestOid = forge.asn1.derToOid(signerInfo.digestAlgorithm);
      const mdName = { [forge.pki.oids.sha256]: 'sha256', [forge.pki.oids.sha1]: 'sha1', [forge.pki.oids.sha384]: 'sha384', [forge.pki.oids.sha512]: 'sha512' }[digestOid] || 'sha256';
      const mdOf = () => forge.md[mdName].create();

      // 1. Hash of the signed byte ranges must match the messageDigest attribute.
      const contentMd = mdOf();
      contentMd.update(raw.slice(a, a + b));
      contentMd.update(raw.slice(c, c + d));
      let expected = null;
      for (const attr of attrsAsn1 || []) {
        const oid = forge.asn1.derToOid(attr.value[0].value);
        if (oid === forge.pki.oids.messageDigest) expected = attr.value[1].value[0].value;
        if (oid === forge.pki.oids.signingTime) {
          const v = attr.value[1].value[0];
          r.signedAt = v.type === forge.asn1.Type.UTCTIME ? forge.asn1.utcTimeToDate(v.value) : forge.asn1.generalizedTimeToDate(v.value);
        }
      }
      const digestOk = expected != null && expected === contentMd.digest().bytes();

      // 2. The signer's key must have signed those attributes.
      let sigOk = false;
      if (attrsAsn1) {
        const set = forge.asn1.create(forge.asn1.Class.UNIVERSAL, forge.asn1.Type.SET, true, attrsAsn1);
        const attrMd = mdOf().update(forge.asn1.toDer(set).getBytes());
        sigOk = cert.publicKey.verify(attrMd.digest().bytes(), signerInfo.signature);
      }
      r.intact = digestOk && sigOk;
    } catch (e) {
      r.error = e.message || String(e);
    }
    // Pull /Name and /Reason from the signature dictionary if present.
    const dict = raw.slice(Math.max(0, m.index - 4000), m.index + 4000);
    r.reason = /\/Reason\s*\(([^)]*)\)/.exec(dict)?.[1];
    r.name ||= /\/Name\s*\(([^)]*)\)/.exec(dict)?.[1];
    results.push(r);
  }
  return results;
}

export function hasSignatures(bytes) {
  return /\/ByteRange\s*\[/.test(latin1(bytes.subarray(0, Math.min(bytes.length, bytes.length))));
}
