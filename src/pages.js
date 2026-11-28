// Page thumbnails sidebar and page operations (rotate, delete, move, insert, extract).

import { PDFDocument, degrees } from 'pdf-lib';
import { state, checkpoint } from './state.js';
import { $, h, toast, withBusy, confirmDialog } from './ui.js';
import { viewer, eventBus } from './viewer.js';
import { currentBaseBytes, loadForEdit, buildPdf } from './exporter.js';

let reloadDoc = async () => {};
let thumbObserver = null;
const rendered = new Set();
let selection = new Set();
let anchorIndex = 0;

export function initPages({ reload }) {
  reloadDoc = reload;
  eventBus.on('pagechanging', ({ pageNumber }) => {
    markCurrent(pageNumber - 1);
    // A single selection follows the page you're looking at.
    if (selection.size <= 1) { selection = new Set([pageNumber - 1]); paintSelection(); }
  });
  const thumbs = $('#thumbs');
  thumbs.addEventListener('keydown', (e) => {
    if ((e.key === 'Delete' || e.key === 'Backspace') && selection.size) { e.preventDefault(); deletePages(); }
    if ((e.key === 'a' || e.key === 'A') && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      selection = new Set([...Array(state.doc.numPages).keys()]);
      paintSelection();
    }
  });
}

/* ---------------- Thumbnails ---------------- */

export function buildThumbs() {
  const box = $('#thumbs');
  thumbObserver?.disconnect();
  rendered.clear();
  box.replaceChildren();
  if (!state.doc) return;
  selection = new Set([Math.max(0, (viewer.currentPageNumber || 1) - 1)]);
  thumbObserver = new IntersectionObserver((entries) => {
    for (const en of entries) if (en.isIntersecting) renderThumb(+en.target.dataset.index);
  }, { root: box, rootMargin: '300px 0px' });
  const doc = state.doc;
  for (let i = 0; i < doc.numPages; i++) {
    const canvas = h('canvas', { width: 140, height: 181 });
    const t = h('div', { class: 'thumb', 'data-index': i },
      h('div', { class: 'frame' }, canvas),
      h('div', { class: 'num' }, String(i + 1)));
    t.addEventListener('pointerdown', (e) => thumbPointerDown(e, i));
    box.append(t);
    thumbObserver.observe(t);
  }
  markCurrent((viewer.currentPageNumber || 1) - 1);
  paintSelection();
}

async function renderThumb(i) {
  if (rendered.has(i) || !state.doc) return;
  rendered.add(i);
  const doc = state.doc;
  try {
    const page = await doc.getPage(i + 1);
    if (doc !== state.doc) return;
    const vp1 = page.getViewport({ scale: 1 });
    const cssW = vp1.width >= vp1.height ? 140 : Math.round(140 * Math.min(1, (vp1.width / vp1.height) / 0.75));
    const scale = cssW / vp1.width;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const vp = page.getViewport({ scale: scale * dpr });
    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil(vp.width);
    canvas.height = Math.ceil(vp.height);
    canvas.style.width = `${Math.round(vp.width / dpr)}px`;
    canvas.style.height = `${Math.round(vp.height / dpr)}px`;
    await page.render({ canvasContext: canvas.getContext('2d'), viewport: vp, annotationMode: 1 }).promise;
    const slot = $(`#thumbs .thumb[data-index="${i}"] canvas`);
    if (slot && doc === state.doc) slot.replaceWith(canvas);
  } catch (e) {
    rendered.delete(i);
    console.warn('thumb', i, e);
  }
}

function markCurrent(i) {
  const box = $('#thumbs');
  box.querySelectorAll('.thumb.current').forEach((t) => t.classList.remove('current'));
  const t = box.querySelector(`.thumb[data-index="${i}"]`);
  if (!t) return;
  t.classList.add('current');
  const br = box.getBoundingClientRect();
  const tr = t.getBoundingClientRect();
  if (tr.top < br.top || tr.bottom > br.bottom) t.scrollIntoView({ block: 'nearest' });
}

function paintSelection() {
  $('#thumbs').querySelectorAll('.thumb').forEach((t) => t.classList.toggle('selected', selection.has(+t.dataset.index)));
}

/** Pages the page tools should act on: the thumbnail selection, or the current page. */
export function targetPages() {
  const valid = [...selection].filter((i) => i < (state.doc?.numPages || 0));
  return valid.length ? valid.sort((a, b) => a - b) : [Math.max(0, viewer.currentPageNumber - 1)];
}

function thumbPointerDown(e, i) {
  if (e.button !== 0) return;
  $('#thumbs').focus({ preventScroll: true });
  if (e.shiftKey) {
    const [a, b] = [Math.min(anchorIndex, i), Math.max(anchorIndex, i)];
    selection = new Set(Array.from({ length: b - a + 1 }, (_, k) => a + k));
  } else if (e.ctrlKey || e.metaKey) {
    if (selection.has(i)) selection.delete(i); else selection.add(i);
    anchorIndex = i;
  } else {
    if (!selection.has(i)) selection = new Set([i]);
    anchorIndex = i;
    viewer.currentPageNumber = i + 1;
  }
  paintSelection();

  // Drag to reorder (pointer-based so it works inside the Windows webview).
  const startY = e.clientY;
  let dragging = false;
  let line = null;
  let target = null;
  const box = $('#thumbs');
  const onMove = (ev) => {
    if (!dragging) {
      if (Math.abs(ev.clientY - startY) < 6) return;
      dragging = true;
      if (!selection.has(i)) { selection = new Set([i]); paintSelection(); }
      box.querySelectorAll('.thumb.selected').forEach((t) => t.classList.add('dragging'));
      line = h('div', { class: 'thumb-drop-line' });
    }
    const thumbs = [...box.querySelectorAll('.thumb')];
    target = thumbs.length;
    for (const t of thumbs) {
      const r = t.getBoundingClientRect();
      if (ev.clientY < r.top + r.height / 2) { target = +t.dataset.index; break; }
    }
    const before = thumbs[target];
    if (before) box.insertBefore(line, before); else box.append(line);
    // Auto-scroll near edges.
    const br = box.getBoundingClientRect();
    if (ev.clientY < br.top + 30) box.scrollTop -= 12;
    else if (ev.clientY > br.bottom - 30) box.scrollTop += 12;
  };
  const onUp = () => {
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onUp);
    line?.remove();
    box.querySelectorAll('.dragging').forEach((t) => t.classList.remove('dragging'));
    if (dragging && target != null) movePages([...selection].sort((a, b) => a - b), target);
    else if (!e.shiftKey && !e.ctrlKey && !e.metaKey) { selection = new Set([i]); paintSelection(); }
  };
  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', onUp);
}

/* ---------------- Page operations ---------------- */

function guardEncrypted() {
  if (state.encrypted) {
    toast('This PDF is password-protected, so its pages can’t be changed. Use Print ▸ Microsoft Print to PDF to make an unprotected copy first.', { type: 'error', timeout: 7000 });
    return true;
  }
  return false;
}

/**
 * Load the current file in pdf-lib, let `fn` change it, and make that the new
 * document. fn(pdf, annots) returns { annots, page } (page = where to show).
 */
async function editPages(label, fn) {
  if (guardEncrypted()) return;
  await withBusy(label, async () => {
    const pdf = await loadForEdit(await currentBaseBytes());
    const annots = state.annots.map((p) => p.slice());
    const res = await fn(pdf, annots);
    if (!res) return;
    const bytes = await pdf.save();
    checkpoint();
    state.bytes = bytes;
    state.annots = res.annots;
    state.selected = null;
    await reloadDoc({ keepView: true, page: res.page });
    if (res.select) { selection = new Set(res.select); paintSelection(); }
  });
}

export function rotatePages(delta, indices = targetPages()) {
  return editPages('Rotating…', (pdf, annots) => {
    for (const i of indices) {
      const p = pdf.getPage(i);
      p.setRotation(degrees((((p.getRotation().angle + delta) % 360) + 360) % 360));
    }
    return { annots, page: viewer.currentPageNumber, select: indices };
  });
}

export async function deletePages(indices = targetPages()) {
  const n = state.doc.numPages;
  if (indices.length >= n) { toast('A PDF needs at least one page.', { type: 'error' }); return; }
  if (!(await confirmDialog('Delete pages?', `Delete ${indices.length === 1 ? `page ${indices[0] + 1}` : `${indices.length} pages`}? You can undo this.`, { ok: 'Delete', danger: true }))) return;
  return editPages('Deleting pages…', (pdf, annots) => {
    for (const i of [...indices].sort((a, b) => b - a)) {
      pdf.removePage(i);
      annots.splice(i, 1);
    }
    return { annots, page: Math.min(indices[0] + 1, n - indices.length), select: [] };
  });
}

export function movePages(indices, target) {
  const n = state.doc.numPages;
  const moving = new Set(indices);
  const rest = [...Array(n).keys()].filter((i) => !moving.has(i));
  const insertAt = rest.filter((i) => i < target).length;
  const order = [...rest.slice(0, insertAt), ...indices, ...rest.slice(insertAt)];
  if (order.every((v, k) => v === k)) return;
  return editPages('Moving pages…', (pdf, annots) => {
    const pages = pdf.getPages();
    for (let i = n - 1; i >= 0; i--) pdf.removePage(i);
    order.forEach((src) => pdf.addPage(pages[src]));
    const newAnnots = order.map((src) => annots[src] || []);
    return { annots: newAnnots, page: insertAt + 1, select: indices.map((_, k) => insertAt + k) };
  });
}

/** Insert pages from other PDFs (already converted to bytes) after `after`. */
export function insertPdfPages(pdfBytesList, after = viewer.currentPageNumber - 1) {
  return editPages('Inserting pages…', async (pdf, annots) => {
    let at = after + 1;
    const start = at;
    for (const bytes of pdfBytesList) {
      const src = await PDFDocument.load(bytes, { ignoreEncryption: true });
      const copied = await pdf.copyPages(src, src.getPageIndices());
      for (const p of copied) {
        pdf.insertPage(at, p);
        annots.splice(at, 0, []);
        at++;
      }
    }
    return { annots, page: start + 1, select: Array.from({ length: at - start }, (_, k) => start + k) };
  });
}

export function insertBlankPage(after = viewer.currentPageNumber - 1) {
  return editPages('Adding page…', (pdf, annots) => {
    const ref = pdf.getPage(Math.max(0, after));
    const { width, height } = ref.getSize();
    pdf.insertPage(after + 1, [width, height]);
    annots.splice(after + 1, 0, []);
    return { annots, page: after + 2, select: [after + 1] };
  });
}

/** A new PDF containing only `indices` (with markup drawn in). */
export async function extractPages(indices = targetPages()) {
  const { pdf: full } = await buildPdf();
  const out = await PDFDocument.create();
  const copied = await out.copyPages(full, indices);
  copied.forEach((p) => out.addPage(p));
  out.setProducer('PDF Tool');
  return out.save();
}

export function describePages(indices) {
  const ranges = [];
  for (const i of indices) {
    const last = ranges[ranges.length - 1];
    if (last && last[1] === i - 1) last[1] = i; else ranges.push([i, i]);
  }
  return ranges.map(([a, b]) => (a === b ? `${a + 1}` : `${a + 1}-${b + 1}`)).join(',');
}
