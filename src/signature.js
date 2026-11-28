// Signature creation (draw / type / upload), the Sign menu, and Digital ID UI.

import { settings, saveSettings, getSignatures, setSignatures, state } from './state.js';
import { h, modal, toast, showMenu, withBusy, readFileAsDataURL, loadImage, alertDialog, confirmDialog } from './ui.js';
import { icon } from './icons.js';
import { startPlacement } from './overlay.js';
import { formatStamp } from './markup.js';
import * as Cert from './certificate.js';
import { pickFiles, saveFile, isApp } from './platform.js';

const TYPE_FONTS = ['Segoe Script', 'Ink Free', 'Lucida Handwriting', 'Brush Script MT'];

/* ---------------- Image helpers ---------------- */

/** Crop transparent/white margins and return a PNG data URL. */
function trimCanvas(src, { pad = 6, whiteToAlpha = false } = {}) {
  const ctx = src.getContext('2d', { willReadFrequently: true });
  const { width: w, height: hgt } = src;
  const img = ctx.getImageData(0, 0, w, hgt);
  const d = img.data;
  if (whiteToAlpha) {
    for (let i = 0; i < d.length; i += 4) {
      const lum = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
      if (lum > 215) d[i + 3] = 0;
      else if (lum > 160) d[i + 3] = Math.min(d[i + 3], Math.round(((215 - lum) / 55) * 255));
    }
    ctx.putImageData(img, 0, 0);
  }
  let x0 = w, y0 = hgt, x1 = -1, y1 = -1;
  for (let y = 0; y < hgt; y++) {
    for (let x = 0; x < w; x++) {
      if (d[(y * w + x) * 4 + 3] > 10) {
        if (x < x0) x0 = x; if (x > x1) x1 = x;
        if (y < y0) y0 = y; if (y > y1) y1 = y;
      }
    }
  }
  if (x1 < 0) return null;
  x0 = Math.max(0, x0 - pad); y0 = Math.max(0, y0 - pad);
  x1 = Math.min(w - 1, x1 + pad); y1 = Math.min(hgt - 1, y1 + pad);
  const cw = x1 - x0 + 1, ch = y1 - y0 + 1;
  const scale = Math.min(1, 900 / cw);
  const out = document.createElement('canvas');
  out.width = Math.round(cw * scale);
  out.height = Math.round(ch * scale);
  const octx = out.getContext('2d');
  octx.imageSmoothingQuality = 'high';
  octx.drawImage(src, x0, y0, cw, ch, 0, 0, out.width, out.height);
  return { src: out.toDataURL('image/png'), aspect: out.height / out.width };
}

/* ---------------- Draw pad ---------------- */

function makePad(colorRef) {
  const canvas = h('canvas', { class: 'sig-pad' });
  let ctx, dpr = 1, drawing = false, pts = [], strokes = 0;
  const resize = () => {
    dpr = Math.max(2, window.devicePixelRatio || 1);
    const r = canvas.getBoundingClientRect();
    canvas.width = Math.round(r.width * dpr);
    canvas.height = Math.round(r.height * dpr);
    ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
  };
  const pos = (e) => {
    const r = canvas.getBoundingClientRect();
    return { x: (e.clientX - r.left) * dpr, y: (e.clientY - r.top) * dpr, t: e.timeStamp, p: e.pressure || 0.5 };
  };
  let lastW = 0;
  canvas.addEventListener('pointerdown', (e) => {
    if (!ctx) resize();
    canvas.setPointerCapture(e.pointerId);
    drawing = true;
    pts = [pos(e)];
    lastW = 2.6 * dpr;
    strokes++;
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!drawing) return;
    for (const ev of e.getCoalescedEvents?.() || [e]) {
      const p = pos(ev);
      const prev = pts[pts.length - 1];
      const dist = Math.hypot(p.x - prev.x, p.y - prev.y);
      if (dist < 1) continue;
      // Faster strokes are thinner, like a real pen.
      const v = dist / Math.max(1, p.t - prev.t);
      const target = Math.max(1.3, Math.min(3.4, 3.6 - v * 0.9)) * dpr * (e.pointerType === 'pen' ? 0.6 + p.p : 1);
      const w = lastW * 0.7 + target * 0.3;
      pts.push(p);
      const n = pts.length;
      ctx.strokeStyle = colorRef.value;
      ctx.lineWidth = w;
      ctx.beginPath();
      if (n >= 3) {
        const a = pts[n - 3], b = pts[n - 2], c = pts[n - 1];
        ctx.moveTo((a.x + b.x) / 2, (a.y + b.y) / 2);
        ctx.quadraticCurveTo(b.x, b.y, (b.x + c.x) / 2, (b.y + c.y) / 2);
      } else {
        ctx.moveTo(prev.x, prev.y);
        ctx.lineTo(p.x, p.y);
      }
      ctx.stroke();
      lastW = w;
    }
  });
  const end = () => {
    if (drawing && pts.length === 1) {
      ctx.fillStyle = colorRef.value;
      ctx.beginPath();
      ctx.arc(pts[0].x, pts[0].y, 1.6 * dpr, 0, Math.PI * 2);
      ctx.fill();
    }
    drawing = false;
  };
  canvas.addEventListener('pointerup', end);
  canvas.addEventListener('pointercancel', end);
  return {
    canvas,
    init: resize,
    clear() { if (ctx) ctx.clearRect(0, 0, canvas.width, canvas.height); strokes = 0; },
    isEmpty: () => strokes === 0,
    result: () => trimCanvas(canvas),
  };
}

function renderTyped(text, font, color) {
  const c = document.createElement('canvas');
  const size = 140;
  const ctx = c.getContext('2d');
  ctx.font = `${size}px "${font}", cursive`;
  const w = Math.ceil(ctx.measureText(text).width) + size;
  c.width = w;
  c.height = Math.round(size * 1.8);
  const ctx2 = c.getContext('2d');
  ctx2.font = `${size}px "${font}", cursive`;
  ctx2.fillStyle = color;
  ctx2.textBaseline = 'middle';
  ctx2.fillText(text, size / 2, c.height / 2);
  return trimCanvas(c, { pad: 10 });
}

/* ---------------- Create-signature dialog ---------------- */

export async function createSignatureDialog() {
  const color = { value: '#111827' };
  const pad = makePad(color);
  let tab = 'draw';
  let typedFont = TYPE_FONTS[0];
  let uploaded = null;

  const inkBtn = (c, label) => h('button', {
    class: `swatch ${c === color.value ? 'active' : ''}`, style: { background: c }, title: label,
    onclick: (e) => { color.value = c; e.target.parentNode.querySelectorAll('.swatch').forEach((s) => s.classList.toggle('active', s === e.target)); refreshTyped(); },
  });
  const drawPane = h('div', {},
    h('div', { class: 'sig-pad-wrap' },
      pad.canvas, h('div', { class: 'sig-line' }), h('div', { class: 'sig-x' }, '×'),
      h('div', { class: 'ink-colors' }, inkBtn('#111827', 'Black'), inkBtn('#1d3fbf', 'Blue')),
      h('div', { class: 'sig-pad-tools' }, h('button', { class: 'btn', onclick: () => pad.clear() }, 'Clear'))),
    h('p', { class: 'muted small', style: { margin: '8px 2px 0' } }, 'Sign with your mouse, touchpad, touchscreen or pen.'));

  const nameInput = h('input', { type: 'text', value: settings.signer.name || '', placeholder: 'Your full name' });
  const previews = h('div', { class: 'type-previews' });
  const refreshTyped = () => {
    previews.replaceChildren(...TYPE_FONTS.map((f) => h('div', {
      class: `type-preview ${f === typedFont ? 'active' : ''}`,
      style: { fontFamily: `"${f}", cursive`, color: color.value },
      onclick: () => { typedFont = f; refreshTyped(); },
    }, nameInput.value || 'Your Name')));
  };
  nameInput.addEventListener('input', refreshTyped);
  refreshTyped();
  const typePane = h('div', { hidden: true }, h('div', { class: 'field' }, h('label', {}, 'Name'), nameInput), previews);

  const uploadPreview = h('div', { class: 'upload-box' },
    icon('Upload'), h('div', { class: 'muted' }, 'Use a photo or scan of your signature on white paper.'),
    h('button', {
      class: 'btn secondary', onclick: async () => {
        const [f] = await pickFiles({ multiple: false, filter: 'image' });
        if (!f) return;
        const url = await readFileAsDataURL(new Blob([f.bytes]));
        const img = await loadImage(url);
        const c = document.createElement('canvas');
        const s = Math.min(1, 1600 / img.width);
        c.width = Math.round(img.width * s);
        c.height = Math.round(img.height * s);
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
        uploaded = trimCanvas(c, { whiteToAlpha: true });
        uploadPreview.replaceChildren(uploaded ? h('img', { src: uploaded.src }) : h('div', {}, 'Nothing found in that image.'),
          h('button', { class: 'btn secondary', onclick: () => { uploaded = null; tabs.querySelector('[data-t=upload]').click(); } }, 'Choose another'));
      },
    }, 'Choose image…'));
  const uploadPane = h('div', { hidden: true }, uploadPreview);

  const panes = { draw: drawPane, type: typePane, upload: uploadPane };
  const tabs = h('div', { class: 'tabs' }, ...['draw', 'type', 'upload'].map((t) => h('button', {
    'data-t': t, class: t === tab ? 'active' : '',
    onclick: (e) => {
      tab = t;
      tabs.querySelectorAll('button').forEach((b) => b.classList.toggle('active', b === e.target));
      Object.entries(panes).forEach(([k, p]) => { p.hidden = k !== t; });
      if (t === 'draw') setTimeout(pad.init, 0);
    },
  }, { draw: 'Draw', type: 'Type', upload: 'Upload image' }[t])));

  const saveBox = h('input', { type: 'checkbox', checked: true });
  const body = h('div', {}, tabs, drawPane, typePane, uploadPane,
    h('label', { class: 'check', style: { marginTop: '12px' } }, saveBox, 'Remember this signature on this computer'));

  const getResult = () => {
    if (tab === 'draw') return pad.isEmpty() ? null : pad.result();
    if (tab === 'type') {
      const name = nameInput.value.trim();
      if (!name) return null;
      settings.signer.name = name;
      saveSettings();
      return renderTyped(name, typedFont, color.value);
    }
    return uploaded;
  };

  let result = null;
  const ok = await modal({
    title: 'Create signature', body, wide: true,
    onOpen: () => setTimeout(pad.init, 30),
    buttons: [
      { label: 'Cancel', value: false },
      {
        label: 'Use signature', primary: true, value: true,
        validate: () => {
          result = getResult();
          if (!result) { toast(tab === 'type' ? 'Type your name first.' : tab === 'draw' ? 'Draw your signature first.' : 'Choose an image first.', { type: 'error' }); return false; }
          return true;
        },
      },
    ],
  });
  if (!ok || !result) return null;
  const sig = { id: `s${Date.now()}`, ...result, created: Date.now() };
  if (saveBox.checked) setSignatures([sig, ...getSignatures()].slice(0, 6));
  return sig;
}

/* ---------------- Placing ---------------- */

export function stampText() {
  const when = formatStamp(new Date(), 'datetime');
  const name = Cert.getDigitalId()?.name || settings.signer.name;
  return name ? `Signed by ${name}\n${when}` : `Signed ${when}`;
}

export async function placeSignature(sig) {
  let certify = !!settings.certifyNext;
  if (certify && !Cert.getDigitalId()) {
    const id = await setupDigitalIdDialog();
    if (!id) certify = false;
  }
  startPlacement({
    type: 'signature', src: sig.src, aspect: sig.aspect, width: 150,
    stamp: settings.stampSignatures ? stampText() : null,
    certify,
  });
  toast('Click on the page where the signature should go. Esc to cancel.', { timeout: 3000 });
}

/* ---------------- Sign menu ---------------- */

export function showSignMenu(anchor) {
  const sigs = getSignatures();
  const items = [{ title: sigs.length ? 'Your signatures' : 'Signatures' }];
  for (const s of sigs) {
    items.push(h('div', { class: 'menu-sig' },
      h('button', { class: 'menu-item', onclick: () => { document.querySelector('.menu')?.remove(); placeSignature(s); } }, h('img', { src: s.src, alt: 'Saved signature' })),
      h('button', {
        class: 'btn sm danger', 'data-tip': 'Forget this signature',
        onclick: (e) => { e.stopPropagation(); setSignatures(getSignatures().filter((x) => x.id !== s.id)); e.target.closest('.menu-sig').remove(); },
      }, icon('Trash2'))));
  }
  items.push({
    label: sigs.length ? 'Create new signature…' : 'Create your signature…', icon: 'Pencil',
    run: async () => { const s = await createSignatureDialog(); if (s) placeSignature(s); },
  });
  items.push('sep');
  const toggle = (label, desc, key, onEnable) => h('label', { class: 'menu-item', style: { cursor: 'pointer' } },
    h('input', {
      type: 'checkbox', checked: !!settings[key], style: { accentColor: 'var(--accent)' },
      onchange: async (e) => {
        settings[key] = e.target.checked;
        saveSettings();
        if (e.target.checked && onEnable) { if (!(await onEnable())) { settings[key] = false; e.target.checked = false; saveSettings(); } }
      },
    }),
    h('span', {}, label, h('span', { class: 'desc' }, desc)));
  items.push(toggle('Add date & time stamp', 'Printed under the signature', 'stampSignatures'));
  items.push(toggle('Tamper-evident (Digital ID)', 'Certifies the file; any later change is detectable', 'certifyNext',
    async () => Cert.getDigitalId() || (await setupDigitalIdDialog())));
  items.push('sep');
  items.push({ label: 'Digital ID…', icon: 'KeyRound', run: manageDigitalIdDialog });
  if (state.doc) items.push({ label: 'Verify signatures in this file', icon: 'ShieldCheck', run: verifyDialog });
  showMenu(anchor, items);
}

/* ---------------- Digital ID dialogs ---------------- */

export async function setupDigitalIdDialog() {
  const name = h('input', { type: 'text', value: settings.signer.name || '', placeholder: 'e.g. Jane Smith' });
  const email = h('input', { type: 'email', value: settings.signer.email || '', placeholder: 'Optional' });
  const org = h('input', { type: 'text', placeholder: 'Optional' });
  const pw = h('input', { type: 'password', autocomplete: 'new-password' });
  const pw2 = h('input', { type: 'password', autocomplete: 'new-password' });
  const body = h('div', {},
    h('div', { class: 'notice' }, icon('ShieldCheck'), h('div', {},
      'A Digital ID lets you seal a signed PDF. Anyone who opens it in Adobe Reader (or uses ',
      h('em', {}, 'Verify signatures'), ' here) can see who signed it, when, and whether a single byte has changed since.')),
    h('div', { class: 'field' }, h('label', {}, 'Your name (as it should appear)'), name),
    h('div', { class: 'field' }, h('label', {}, 'Email'), email),
    h('div', { class: 'field' }, h('label', {}, 'Organization'), org),
    h('div', { class: 'field' }, h('label', {}, 'Choose a password to protect your Digital ID'), pw),
    h('div', { class: 'field' }, h('label', {}, 'Confirm password'), pw2),
    h('p', { class: 'muted small' }, 'Stored only on this computer. Already have a certificate (.pfx / .p12) from work? Use “Import” instead.'));
  const res = await modal({
    title: 'Set up your Digital ID', body,
    buttons: [
      { label: 'Import .pfx / .p12…', value: 'import' },
      { label: 'Cancel', value: null },
      {
        label: 'Create Digital ID', primary: true, value: 'create',
        validate: () => {
          if (!name.value.trim()) { toast('Enter your name.', { type: 'error' }); return false; }
          if (pw.value.length < 4) { toast('Use a password with at least 4 characters.', { type: 'error' }); return false; }
          if (pw.value !== pw2.value) { toast('The passwords do not match.', { type: 'error' }); return false; }
          return true;
        },
      },
    ],
  });
  if (res === 'import') return importDigitalIdDialog();
  if (res !== 'create') return null;
  settings.signer = { name: name.value.trim(), email: email.value.trim() };
  saveSettings();
  const id = await withBusy('Creating your Digital ID…', () =>
    Cert.createDigitalId({ name: name.value.trim(), email: email.value.trim(), org: org.value.trim(), password: pw.value }));
  toast('Digital ID created. Back it up from Sign ▸ Digital ID.', { type: 'ok', timeout: 5000 });
  return id;
}

export async function importDigitalIdDialog() {
  const [f] = await pickFiles({ multiple: false, filter: 'cert' });
  if (!f) return null;
  if (!/\.(p12|pfx)$/i.test(f.name)) { alertDialog('Not a Digital ID', 'Choose a .pfx or .p12 certificate file.'); return null; }
  for (;;) {
    const pw = h('input', { type: 'password' });
    const ok = await modal({
      title: 'Import Digital ID', body: h('div', {}, h('p', {}, f.name), h('div', { class: 'field' }, h('label', {}, 'Certificate password'), pw)),
      buttons: [{ label: 'Cancel', value: null }, { label: 'Import', primary: true, value: () => pw.value }],
    });
    if (ok == null) return null;
    try {
      const id = Cert.importDigitalId(f.bytes, ok);
      toast(`Imported Digital ID for ${id.name}.`, { type: 'ok' });
      return id;
    } catch (e) {
      toast(/password|mac/i.test(e.message) ? 'Wrong password, try again.' : e.message, { type: 'error' });
    }
  }
}

export async function manageDigitalIdDialog() {
  const id = Cert.getDigitalId();
  if (!id) return setupDigitalIdDialog();
  const fmt = (d) => new Date(d).toLocaleDateString();
  const body = h('div', {},
    h('div', { class: 'info-grid' },
      h('div', {}, 'Name'), h('div', {}, id.name),
      h('div', {}, 'Email'), h('div', {}, id.email || '—'),
      h('div', {}, 'Issued by'), h('div', {}, id.selfSigned ? 'Self-signed (created in PDF Tool)' : id.issuer),
      h('div', {}, 'Valid'), h('div', {}, `${fmt(id.validFrom)} – ${fmt(id.validTo)}`),
      h('div', {}, 'Fingerprint'), h('div', { style: { fontFamily: 'monospace', fontSize: '12px' } }, id.fingerprint)),
    h('p', { class: 'muted small', style: { marginTop: '14px' } },
      'Back up your Digital ID somewhere safe. If it is lost, documents you already sealed stay valid, but you can’t sign as the same ID again.'));
  const res = await modal({
    title: 'Your Digital ID', body,
    buttons: [
      { label: 'Remove', value: 'remove', danger: true },
      { label: 'Replace / import…', value: 'replace' },
      { label: 'Back up…', value: 'backup' },
      { label: 'Done', value: null, primary: true },
    ],
  });
  if (res === 'backup') {
    const bytes = Cert.exportDigitalId();
    const saved = await saveFile(bytes, { suggestedName: `${id.name.replace(/[^\w ]+/g, '')} Digital ID.p12`, saveAs: true, filterName: 'Digital ID', ext: 'p12' });
    if (saved) toast(isApp ? `Saved ${saved.name}. Keep it with its password.` : 'Downloaded your Digital ID backup.', { type: 'ok' });
  } else if (res === 'remove') {
    if (await confirmDialog('Remove Digital ID?', 'You will not be able to sign as this ID again unless you have a backup.', { ok: 'Remove', danger: true })) {
      Cert.removeDigitalId();
      settings.certifyNext = false;
      saveSettings();
      toast('Digital ID removed.');
    }
  } else if (res === 'replace') {
    const r = await modal({ title: 'Replace Digital ID', body: h('p', {}, 'Create a new self-signed ID, or import one from a .pfx / .p12 file?'), buttons: [{ label: 'Cancel', value: null }, { label: 'Import file…', value: 'import' }, { label: 'Create new', value: 'create', primary: true }] });
    if (r === 'import') await importDigitalIdDialog();
    else if (r === 'create') await setupDigitalIdDialog();
  }
}

/** Ask for the Digital ID password (remembered until the app closes). */
export async function askDigitalIdPassword() {
  const remembered = Cert.rememberedPassword();
  if (remembered && Cert.checkPassword(remembered)) return remembered;
  for (;;) {
    const pw = h('input', { type: 'password' });
    const res = await modal({
      title: 'Seal with your Digital ID',
      body: h('div', {}, h('p', {}, `Enter the password for ${Cert.getDigitalId()?.name}’s Digital ID.`), h('div', { class: 'field' }, h('label', {}, 'Password'), pw)),
      buttons: [{ label: 'Cancel', value: null }, { label: 'Sign & save', primary: true, value: () => pw.value }],
    });
    if (res == null) return null;
    if (Cert.checkPassword(res)) { Cert.rememberPassword(res); return res; }
    toast('Wrong password, try again.', { type: 'error' });
  }
}

export async function verifyDialog() {
  const bytes = state.originalBytes || state.bytes;
  const results = Cert.verifySignatures(bytes);
  if (!results.length) {
    return alertDialog('No digital signatures', 'This file has no tamper-evident digital signatures. (Signatures drawn or typed on the page are visual only.)');
  }
  const rows = results.map((r) => {
    const good = r.intact && r.coversWholeFile;
    const status = r.error ? `Could not check: ${r.error}`
      : !r.intact ? 'INVALID: the signed content has been altered.'
        : !r.coversWholeFile ? 'Signature is valid, but the file was changed after signing (additional edits were appended).'
          : 'Valid: the document has not been changed since it was signed.';
    return h('div', { class: `notice ${good ? 'good' : 'bad'}` },
      icon(good ? 'ShieldCheck' : 'CircleAlert'),
      h('div', {},
        h('strong', {}, r.name || 'Unknown signer'), r.email ? h('span', { class: 'muted' }, ` <${r.email}>`) : null,
        h('div', {}, status),
        h('div', { class: 'muted small' },
          r.signedAt ? `Signed ${new Date(r.signedAt).toLocaleString()}` : '',
          r.reason ? ` · “${r.reason}”` : '',
          r.selfSigned ? ' · Self-signed ID: confirm the fingerprint with the signer if identity matters.' : r.issuer ? ` · Issued by ${r.issuer}` : '')));
  });
  return modal({ title: 'Digital signatures', body: h('div', {}, ...rows), buttons: [{ label: 'Close', value: true, primary: true }] });
}
