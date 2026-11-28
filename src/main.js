import './polyfills.js';
import './styles.css';

import {
  state, settings, saveSettings, onChange, emit, markDirty, resetHistory, undo, redo, canUndo, canRedo,
  hasMarkup, getRecent, addRecent, removeRecent,
} from './state.js';
import { $, $$, h, toast, modal, confirmDialog, alertDialog, showMenu, withBusy, initTooltips } from './ui.js';
import { hydrateIcons, icon } from './icons.js';
import {
  initViewer, viewer, eventBus, loadPdf, showDocument, closeViewer, zoomIn, zoomOut, setZoom, find, clearFind,
} from './viewer.js';
import {
  initOverlay, renderAll, applyToolClass, deselect, deleteSelected, nudgeSelected, getSelected,
  commitEditor, isEditing, cancelPlacement, startPlacement, highlightSelection,
} from './overlay.js';
import { renderProps } from './props.js';
import { initPages, buildThumbs, rotatePages, deletePages, insertPdfPages, insertBlankPage, extractPages, targetPages, describePages } from './pages.js';
import { initShare, printDocument, showShareMenu } from './share.js';
import { buildPdf, currentBaseBytes } from './exporter.js';
import { toPdfBytes, imagesToPdf, mergePdfs, blankPdf, pdfName, ImportError } from './importer.js';
import { showSignMenu, askDigitalIdPassword, verifyDialog, manageDigitalIdDialog } from './signature.js';
import { signPdf, hasSignatures } from './certificate.js';
import {
  isApp, isHostedPreview, pickFiles, saveFile, readPath, fileToEntry, extOf, stripExt, baseName, setWindowTitle, onCloseRequested,
  onFileDrop, startupFiles, onOpenFilesRequest, pickFolder, joinPath, writePath, IMAGE_EXT,
} from './platform.js';

/* ======================================================================
 * Boot
 * ==================================================================== */

hydrateIcons();
initTooltips();
applyTheme(settings.theme);
initViewer();
initOverlay();
initPages({ reload: reloadDocument });
initShare({ finalBytes: () => finalBytes({ certify: false }) });
setTool('select');
if (!settings.sidebar) $('#sidebar').classList.add('collapsed');
renderRecent();
updateTitle();
wireToolbar();
wireViewerEvents();
wireKeyboard();
wireFileDrop();
onChange(refreshUi);
refreshUi();

onCloseRequested(async () => confirmDiscard());
onOpenFilesRequest((paths) => openPaths(paths));
startupFiles().then((paths) => { if (paths.length) openPaths(paths); }).catch(() => {});

/* ======================================================================
 * Opening documents
 * ==================================================================== */

/** Returns true if it's OK to throw away the current document. */
async function confirmDiscard() {
  commitEditor();
  if (!state.doc || !state.dirty) return true;
  const res = await modal({
    title: 'Save changes?',
    body: h('p', {}, `Do you want to save your changes to “${state.name}”?`),
    buttons: [
      { label: 'Cancel', value: 'cancel' },
      { label: 'Don’t save', value: 'discard' },
      { label: 'Save', value: 'save', primary: true },
    ],
  });
  if (res === 'save') return (await save()) === true;
  return res === 'discard';
}

async function openPaths(paths) {
  try {
    const entries = await Promise.all(paths.map(readPath));
    await openEntries(entries);
  } catch (e) {
    showError('Could not open file', e);
  }
}

/** entries: [{name, bytes, path?}] — several files are combined into one PDF. */
async function openEntries(entries, { combine = entries.length > 1 } = {}) {
  if (!entries.length) return;
  if (!(await confirmDiscard())) return;
  try {
    let bytes, name, path = null;
    await withBusy(entries.length > 1 ? 'Combining files…' : 'Opening…', async () => {
      if (combine) {
        const allImages = entries.every((e) => IMAGE_EXT.includes(extOf(e.name)));
        bytes = allImages ? await imagesToPdf(entries) : await mergePdfs(await convertAll(entries));
        name = allImages ? 'Images.pdf' : 'Combined.pdf';
      } else {
        const e = entries[0];
        bytes = await toPdfBytes(e);
        name = pdfName(e.name);
        // Only write back to the original if it was a PDF.
        if (extOf(e.name) === 'pdf') path = e.path || null;
      }
    });
    await openBytes(bytes, { name, path, isNew: combine || !path && extOf(entries[0].name) !== 'pdf' });
    if (path) addRecent(path, name);
    if (combine) toast(`Combined ${entries.length} files. Save to keep the result.`, { type: 'ok' });
  } catch (e) {
    showError('Could not open file', e);
  }
}

async function convertAll(entries) {
  const out = [];
  for (const e of entries) {
    $('#busyText').textContent = `Converting ${e.name}…`;
    out.push(await toPdfBytes(e));
  }
  return out;
}

async function openBytes(bytes, { name, path = null, isNew = false }) {
  const doc = await loadPdf(bytes);
  if (!doc) return;
  watchForms(doc);
  state.bytes = bytes;
  state.originalBytes = bytes;
  state.annots = Array.from({ length: doc.numPages }, () => []);
  state.name = name;
  state.path = path;
  state.selected = null;
  state.encrypted = doc._usedPassword || looksEncrypted(bytes);
  state.signed = hasSignatures(bytes);
  resetHistory();
  markDirty(!!isNew);
  document.body.classList.add('has-doc');
  await showDocument(doc);
  buildThumbs();
  setTool('select');
  updateTitle();
  refreshUi();
  $('#viewerContainer').focus({ preventScroll: true });
  if (state.signed) {
    toast('This document is digitally signed. Saving changes will invalidate the signature.', {
      timeout: 7000, action: { label: 'Verify', run: verifyDialog },
    });
  }
}

function looksEncrypted(bytes) {
  const tail = new TextDecoder('latin1').decode(bytes.subarray(Math.max(0, bytes.length - 65536)));
  return /\/Encrypt\s/.test(tail);
}

/** Re-display state.bytes (after page edits, undo, …). */
/** Typing into a PDF form field counts as an unsaved change. */
function watchForms(doc) {
  doc.annotationStorage.onSetModified = () => { if (!state.dirty) markDirty(true); };
}

async function reloadDocument({ keepView = true, page } = {}) {
  const doc = await loadPdf(state.bytes);
  if (!doc) return;
  watchForms(doc);
  while (state.annots.length < doc.numPages) state.annots.push([]);
  state.annots.length = doc.numPages;
  await showDocument(doc, { keepView, page });
  buildThumbs();
  updateTitle();
  refreshUi();
}

async function closeDocument() {
  if (!(await confirmDiscard())) return;
  closeViewer();
  Object.assign(state, { bytes: null, originalBytes: null, annots: [], name: '', path: null, selected: null });
  resetHistory();
  markDirty(false);
  document.body.classList.remove('has-doc');
  $('#thumbs').replaceChildren();
  updateTitle();
  renderRecent();
  renderProps();
}

/* ======================================================================
 * Saving
 * ==================================================================== */

/**
 * The final PDF: original + page edits + form values + markup, optionally
 * sealed with the user's Digital ID. Returns null if the user cancelled.
 */
async function finalBytes({ certify = true } = {}) {
  commitEditor();
  if (state.encrypted) {
    if (hasMarkup()) throw new ImportError('This PDF is password-protected, so markup can’t be saved into it. Use Print ▸ “Microsoft Print to PDF” to create a copy that includes your markup.');
    return currentBaseBytes();
  }
  if (!state.dirty && !hasMarkup() && !(state.doc?.annotationStorage?.size > 0)) return state.bytes;
  const { pdf, signatures } = await buildPdf();
  if (certify && signatures.length) {
    const password = await askDigitalIdPassword();
    if (password == null) return null;
    if (signatures.length > 1) toast('Only one tamper-evident seal can be added per save; the first signature was used.', { timeout: 6000 });
    const s = signatures[0];
    return signPdf(pdf, { page: s.page, rect: s.rect, password });
  }
  return pdf.save();
}

async function save({ saveAs = false } = {}) {
  if (!state.doc) return false;
  try {
    if (state.signed && !state.warnedSigned && state.dirty) {
      state.warnedSigned = true;
      const ok = await confirmDialog('Document is digitally signed',
        'Saving your changes will break the existing digital signature in this file. Save anyway? (Choose “Save a copy” to keep the original intact.)',
        { ok: 'Save anyway', danger: true });
      if (!ok) return false;
    }
    const bytes = await withBusy('Saving…', () => finalBytes());
    if (!bytes) return false;
    const target = await saveFile(bytes, {
      path: state.path, saveAs: saveAs || !state.path,
      suggestedName: state.name || 'document.pdf',
    });
    if (!target) return false;
    if (target.path) { state.path = target.path; addRecent(target.path, target.name); }
    state.name = target.name;
    markDirty(false);
    updateTitle();
    toast(isApp ? `Saved ${target.name}` : `Downloaded ${target.name}`, { type: 'ok' });
    return true;
  } catch (e) {
    showError('Could not save', e);
    return false;
  }
}

/* ======================================================================
 * Tools & UI state
 * ==================================================================== */

function setTool(tool) {
  commitEditor();
  cancelPlacement();
  if (tool !== 'select' && tool !== 'eraser') deselect();
  state.tool = tool;
  $$('#tools .tool').forEach((b) => b.classList.toggle('active', b.dataset.tool === tool));
  applyToolClass();
  renderProps();
}

function refreshUi(what) {
  const has = !!state.doc;
  $('[data-action="undo"]').disabled = !canUndo();
  $('[data-action="redo"]').disabled = !canRedo();
  if (what === 'dirty') updateTitle();
  if (what === 'selection' || what === 'tool') renderProps();
  if (what === 'placed') setTool('select');
  if (has) {
    $('#pageCount').textContent = `/ ${state.doc.numPages}`;
  }
}

function updateTitle() {
  const el = $('#docTitle');
  el.replaceChildren();
  if (isHostedPreview) el.append(h('span', { class: 'badge', title: 'Browser preview of the Windows app' }, 'Web preview'));
  if (!state.doc) { setWindowTitle('PDF Tool'); return; }
  el.append(h('span', {}, state.name));
  if (state.dirty) el.append(h('span', { class: 'dirty', title: 'Unsaved changes' }, '●'));
  if (state.signed) el.append(h('button', { class: 'badge', style: { cursor: 'pointer' }, onclick: verifyDialog }, 'Digitally signed'));
  if (state.encrypted) el.append(h('span', { class: 'badge' }, 'Protected'));
  setWindowTitle(`${state.dirty ? '• ' : ''}${state.name} – PDF Tool`);
}

function applyTheme(theme) {
  document.documentElement.dataset.theme = theme;
}

function renderRecent() {
  const box = $('#recent');
  const list = isApp ? getRecent() : [];
  box.replaceChildren();
  if (!list.length) return;
  box.append(h('h3', {}, 'Recent'));
  for (const r of list) {
    box.append(h('button', {
      class: 'recent-item',
      onclick: async () => {
        try { await openEntries([await readPath(r.path)]); } catch {
          removeRecent(r.path);
          renderRecent();
          toast(`“${r.name}” was moved or deleted.`, { type: 'error' });
        }
      },
    }, icon('FileText'), h('div', {}, h('div', {}, r.name), h('div', { class: 'path' }, r.path))));
  }
}

function showError(title, e) {
  console.error(e);
  const msg = e instanceof ImportError ? e.message : (e?.message || String(e));
  const friendly = /Invalid PDF|InvalidPDFException|bad XRef/i.test(msg) ? 'This file appears to be damaged or isn’t a valid PDF.' : msg;
  alertDialog(title, friendly);
}

/* ======================================================================
 * Toolbar
 * ==================================================================== */

const actions = {
  open: async () => openEntries(await pickFiles({ multiple: true }), { combine: false }).catch((e) => showError('Could not open', e)),
  save: () => save(),
  saveAs: () => save({ saveAs: true }),
  print: () => printDocument().catch((e) => showError('Could not print', e)),
  shareMenu: (btn) => showShareMenu(btn, { saveAs: () => save({ saveAs: true }) }),
  search: () => openFind(),
  theme: () => { settings.theme = settings.theme === 'dark' ? 'light' : 'dark'; saveSettings(); applyTheme(settings.theme); },
  help: showHelp,
  moreMenu: (btn) => showMoreMenu(btn),
  sidebar: () => {
    const sb = $('#sidebar');
    sb.classList.toggle('collapsed');
    settings.sidebar = !sb.classList.contains('collapsed');
    saveSettings();
    setTimeout(() => viewer.update(), 0);
  },
  prevPage: () => viewer.previousPage(),
  nextPage: () => viewer.nextPage(),
  zoomIn, zoomOut,
  rotateLeft: () => rotatePages(-90),
  rotateRight: () => rotatePages(90),
  signMenu: (btn) => showSignMenu(btn),
  insertImage: insertImage,
  undo: doUndo,
  redo: doRedo,
  insertPages: insertPagesFromFiles,
  insertBlank: () => insertBlankPage(),
  extractPages: extractSelected,
  deletePages: () => deletePages(),
  findPrev: () => find($('#findInput').value, { again: true, previous: true, caseSensitive: $('#findCase').checked }),
  findNext: () => find($('#findInput').value, { again: true, caseSensitive: $('#findCase').checked }),
  closeFind,
  combine: combineFiles,
  imagesToPdf: async () => {
    const files = await pickFiles({ multiple: true, filter: 'image' });
    if (files.length) openEntries(files, { combine: true });
  },
  blankDoc: async () => {
    if (!(await confirmDiscard())) return;
    openBytes(await blankPdf(), { name: 'Untitled.pdf', isNew: true });
  },
};

function wireToolbar() {
  document.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-action]');
    if (btn && actions[btn.dataset.action]) actions[btn.dataset.action](btn);
    const tool = e.target.closest('[data-tool]');
    if (tool) setTool(tool.dataset.tool);
  });
  $('#zoomSelect').addEventListener('change', (e) => setZoom(e.target.value));
  $('#pageInput').addEventListener('change', (e) => {
    const n = parseInt(e.target.value, 10);
    if (n >= 1 && n <= state.doc.numPages) viewer.currentPageNumber = n;
    else e.target.value = viewer.currentPageNumber;
  });
  $('#pageInput').addEventListener('focus', (e) => e.target.select());
  let findTimer;
  $('#findInput').addEventListener('input', (e) => {
    clearTimeout(findTimer);
    findTimer = setTimeout(() => find(e.target.value, { caseSensitive: $('#findCase').checked }), 200);
  });
  $('#findCase').addEventListener('change', () => find($('#findInput').value, { caseSensitive: $('#findCase').checked }));
  $('#findInput').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); find(e.target.value, { again: true, previous: e.shiftKey, caseSensitive: $('#findCase').checked }); }
    if (e.key === 'Escape') { e.preventDefault(); closeFind(); }
  });
}

function wireViewerEvents() {
  eventBus.on('pagechanging', ({ pageNumber }) => { $('#pageInput').value = pageNumber; });
  eventBus.on('pagesinit', () => { $('#pageCount').textContent = `/ ${state.doc?.numPages || 0}`; $('#pageInput').value = viewer.currentPageNumber; });
  eventBus.on('scalechanging', ({ scale, presetValue }) => {
    const sel = $('#zoomSelect');
    const match = [...sel.options].find((o) => o.value === presetValue || (!presetValue && Math.abs(+o.value - scale) < 0.001));
    const custom = sel.querySelector('option[value=custom]');
    if (match) { sel.value = match.value; custom.hidden = true; }
    else { custom.textContent = `${Math.round(scale * 100)}%`; custom.hidden = false; sel.value = 'custom'; }
  });
  eventBus.on('updatefindmatchescount', ({ matchesCount }) => {
    $('#findCount').textContent = matchesCount.total ? `${matchesCount.current} of ${matchesCount.total}` : '';
  });
  eventBus.on('updatefindcontrolstate', ({ state: s, matchesCount }) => {
    if (s === 1 /* NOT_FOUND */) $('#findCount').textContent = 'No matches';
    else if (matchesCount?.total) $('#findCount').textContent = `${matchesCount.current} of ${matchesCount.total}`;
  });

  const container = $('#viewerContainer');
  // Ctrl + mouse wheel / touchpad pinch zooms around the pointer.
  container.addEventListener('wheel', (e) => {
    if (!e.ctrlKey || !state.doc) return;
    e.preventDefault();
    const factor = Math.exp(-e.deltaY * (e.deltaMode ? 0.05 : 0.0025));
    if (viewer.updateScale) viewer.updateScale({ scaleFactor: factor, origin: [e.clientX, e.clientY], drawingDelay: 250 });
    else viewer.currentScale = Math.min(5, Math.max(0.25, viewer.currentScale * factor));
  }, { passive: false });

  // Hand tool / hold Space to pan.
  container.addEventListener('pointerdown', (e) => {
    if (!(state.tool === 'hand' || spaceDown) || e.button !== 0) return;
    e.preventDefault();
    const sx = e.clientX, sy = e.clientY, sl = container.scrollLeft, st = container.scrollTop;
    container.classList.add('panning');
    const move = (ev) => { container.scrollLeft = sl - (ev.clientX - sx); container.scrollTop = st - (ev.clientY - sy); };
    const up = () => { container.classList.remove('panning'); window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  }, true);

  // Right-click on selected text offers highlight / copy.
  container.addEventListener('contextmenu', (e) => {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || !e.target.closest('.textLayer')) return;
    e.preventDefault();
    const anchor = h('div', { style: { position: 'fixed', left: `${e.clientX}px`, top: `${e.clientY}px` } });
    document.body.append(anchor);
    showMenu(anchor, [
      { label: 'Highlight', icon: 'Highlighter', run: () => highlightSelection() },
      { label: 'Copy', icon: 'Copy', hint: 'Ctrl+C', run: () => navigator.clipboard?.writeText(sel.toString()) },
    ]);
    anchor.remove();
  });
}

/* ======================================================================
 * Keyboard
 * ==================================================================== */

let spaceDown = false;
const typing = (e) => e.target.closest?.('input, textarea, select, [contenteditable]');

function wireKeyboard() {
  document.addEventListener('keydown', (e) => {
    if ($('.modal-backdrop')) return;
    const ctrl = e.ctrlKey || e.metaKey;
    const k = e.key.toLowerCase();
    if (ctrl && k === 'o') { e.preventDefault(); actions.open(); return; }
    if (!state.doc) return;
    if (ctrl && k === 's') { e.preventDefault(); save({ saveAs: e.shiftKey }); return; }
    if (ctrl && k === 'p') { e.preventDefault(); actions.print(); return; }
    if (ctrl && k === 'f') { e.preventDefault(); openFind(); return; }
    if (ctrl && (k === '=' || k === '+')) { e.preventDefault(); zoomIn(); return; }
    if (ctrl && k === '-') { e.preventDefault(); zoomOut(); return; }
    if (ctrl && k === '0') { e.preventDefault(); setZoom('page-width'); return; }
    if (typing(e) || isEditing()) return;
    if (ctrl && k === 'z') { e.preventDefault(); e.shiftKey ? doRedo() : doUndo(); return; }
    if (ctrl && k === 'y') { e.preventDefault(); doRedo(); return; }
    if (e.key === 'Escape') {
      if (state.placing) cancelPlacement();
      else if (getSelected()) deselect();
      else if (state.tool !== 'select') setTool('select');
      return;
    }
    if ((e.key === 'Delete' || e.key === 'Backspace') && getSelected()) { e.preventDefault(); deleteSelected(); return; }
    if (getSelected() && e.key.startsWith('Arrow')) {
      e.preventDefault();
      const d = e.shiftKey ? 10 : 1;
      // Nudge in screen directions; PDF y points up.
      const map = { ArrowLeft: [-d, 0], ArrowRight: [d, 0], ArrowUp: [0, d], ArrowDown: [0, -d] };
      nudgeSelected(...map[e.key]);
      return;
    }
    if (e.key === ' ' && !spaceDown) {
      spaceDown = true;
      $('#viewerContainer').classList.add('tool-hand');
      e.preventDefault();
      return;
    }
    if (ctrl || e.altKey) return;
    const toolKeys = { v: 'select', h: 'hand', l: 'highlight', p: 'pen', t: 'text', s: 'shape', e: 'eraser', d: 'stamp' };
    if (toolKeys[k]) { setTool(toolKeys[k]); return; }
    if (e.key === 'PageDown' || (e.key === 'ArrowRight' && !getSelected())) { viewer.nextPage(); e.preventDefault(); }
    if (e.key === 'PageUp' || (e.key === 'ArrowLeft' && !getSelected())) { viewer.previousPage(); e.preventDefault(); }
    if (e.key === 'Home' && !typing(e)) { viewer.currentPageNumber = 1; e.preventDefault(); }
    if (e.key === 'End' && !typing(e)) { viewer.currentPageNumber = state.doc.numPages; e.preventDefault(); }
  });
  document.addEventListener('keyup', (e) => {
    if (e.key === ' ' && spaceDown) {
      spaceDown = false;
      applyToolClass();
    }
  });
}

/* ======================================================================
 * Undo / redo
 * ==================================================================== */

async function applySnapshot(s) {
  if (!s) return;
  commitEditor();
  state.selected = null;
  const bytesChanged = s.bytes !== state.bytes;
  state.bytes = s.bytes;
  state.annots = s.annots;
  if (bytesChanged) await reloadDocument({ keepView: true });
  else renderAll();
  emit('selection');
  refreshUi();
}
function doUndo() { commitEditor(); applySnapshot(undo()); }
function doRedo() { commitEditor(); applySnapshot(redo()); }

/* ======================================================================
 * Find
 * ==================================================================== */

function openFind() {
  if (!state.doc) return;
  $('#findbar').hidden = false;
  const input = $('#findInput');
  const sel = window.getSelection()?.toString().trim();
  if (sel && sel.length < 80) input.value = sel;
  input.focus();
  input.select();
  if (input.value) find(input.value, { caseSensitive: $('#findCase').checked });
}
function closeFind() {
  $('#findbar').hidden = true;
  $('#findCount').textContent = '';
  clearFind();
  $('#viewerContainer').focus({ preventScroll: true });
}

/* ======================================================================
 * Files: drop, insert, combine, extract
 * ==================================================================== */

function wireFileDrop() {
  onFileDrop({
    enter: () => { $('#dropOverlay').hidden = false; },
    leave: () => { $('#dropOverlay').hidden = true; },
    drop: async ({ paths, files }) => {
      try {
        const entries = paths ? await Promise.all(paths.map(readPath)) : await Promise.all(files.map(fileToEntry));
        if (!entries.length) return;
        if (state.doc) {
          const choice = await modal({
            title: entries.length > 1 ? `${entries.length} files dropped` : `“${entries[0].name}”`,
            body: h('p', {}, 'Open as a new document, or add the pages to the current one?'),
            buttons: [
              { label: 'Cancel', value: null },
              { label: 'Add pages here', value: 'insert' },
              { label: 'Open', value: 'open', primary: true },
            ],
          });
          if (choice === 'insert') return insertEntries(entries);
          if (choice !== 'open') return;
        }
        await openEntries(entries);
      } catch (e) {
        showError('Could not open', e);
      }
    },
  });
}

async function insertEntries(entries) {
  try {
    const list = await withBusy('Converting…', () => convertAll(entries));
    await insertPdfPages(list);
    toast(`Added pages from ${entries.length === 1 ? entries[0].name : `${entries.length} files`}.`, { type: 'ok' });
  } catch (e) {
    showError('Could not insert', e);
  }
}

async function insertPagesFromFiles() {
  const files = await pickFiles({ multiple: true });
  if (files.length) insertEntries(files);
}

async function combineFiles() {
  const files = await pickFiles({ multiple: true });
  if (!files.length) return;
  if (files.length === 1) toast('Tip: select several files (hold Ctrl) to combine them.', { timeout: 5000 });
  openEntries(files, { combine: files.length > 1 });
}

async function extractSelected() {
  const pages = targetPages();
  try {
    const bytes = await withBusy('Extracting…', () => extractPages(pages));
    const name = `${stripExt(state.name)} (page${pages.length > 1 ? 's' : ''} ${describePages(pages)}).pdf`;
    const res = await saveFile(bytes, { suggestedName: name, saveAs: true });
    if (res) toast(`Saved ${res.name}`, { type: 'ok' });
  } catch (e) {
    showError('Could not extract pages', e);
  }
}

async function splitAllPages() {
  if (!isApp) { toast('Splitting into separate files is available in the Windows app.', { type: 'error' }); return; }
  const dir = await pickFolder();
  if (!dir) return;
  try {
    await withBusy('Splitting…', async () => {
      const n = state.doc.numPages;
      const digits = String(n).length;
      for (let i = 0; i < n; i++) {
        $('#busyText').textContent = `Saving page ${i + 1} of ${n}…`;
        const bytes = await extractPages([i]);
        await writePath(joinPath(dir, `${stripExt(state.name)} - page ${String(i + 1).padStart(digits, '0')}.pdf`), bytes);
      }
    });
    toast(`Saved ${state.doc.numPages} files.`, { type: 'ok' });
  } catch (e) {
    showError('Could not split', e);
  }
}

async function insertImage() {
  const [f] = await pickFiles({ multiple: false, filter: 'image' });
  if (!f) return;
  try {
    const blob = new Blob([f.bytes]);
    const bmp = await createImageBitmap(blob, { imageOrientation: 'from-image' });
    const scale = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
    const c = document.createElement('canvas');
    c.width = Math.round(bmp.width * scale);
    c.height = Math.round(bmp.height * scale);
    c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
    const jpeg = /\.(jpe?g|jfif|webp)$/i.test(f.name);
    const src = c.toDataURL(jpeg ? 'image/jpeg' : 'image/png', 0.9);
    startPlacement({ type: 'image', src, aspect: c.height / c.width, width: Math.min(220, c.width * 0.75) });
    toast('Click on the page to place the image.', { timeout: 2500 });
  } catch (e) {
    showError('Could not read image', e);
  }
}

/* ======================================================================
 * Menus & dialogs
 * ==================================================================== */

function showMoreMenu(btn) {
  const has = !!state.doc;
  showMenu(btn, [
    { title: 'Create' },
    { label: 'Combine files into one PDF…', icon: 'Files', run: combineFiles },
    { label: 'Images to PDF…', icon: 'Images', run: actions.imagesToPdf },
    { label: 'New blank document', icon: 'FilePlus', run: actions.blankDoc },
    has && 'sep',
    has && { title: 'Pages' },
    has && { label: 'Insert pages from file…', icon: 'FilePlus2', run: insertPagesFromFiles },
    has && { label: 'Insert blank page', icon: 'FilePlus', run: () => insertBlankPage() },
    has && { label: 'Extract selected pages…', icon: 'FileOutput', run: extractSelected },
    has && isApp && { label: 'Split into single pages…', icon: 'Scissors', run: splitAllPages },
    has && { label: 'Rotate all pages', icon: 'RotateCw', run: () => rotatePages(90, [...Array(state.doc.numPages).keys()]) },
    'sep',
    { title: 'Signatures' },
    { label: 'Digital ID…', icon: 'KeyRound', run: manageDigitalIdDialog },
    has && { label: 'Verify signatures', icon: 'ShieldCheck', run: verifyDialog },
    has && 'sep',
    has && { label: 'Document properties', icon: 'Info', run: showProperties },
    has && { label: 'Close document', icon: 'X', run: closeDocument },
  ].filter(Boolean), { align: 'right' });
}

async function showProperties() {
  const { info, metadata } = await state.doc.getMetadata().catch(() => ({ info: {} }));
  const page = await state.doc.getPage(Math.max(1, viewer.currentPageNumber));
  const vp = page.getViewport({ scale: 1 });
  const size = `${(vp.width / 72).toFixed(2)} × ${(vp.height / 72).toFixed(2)} in`;
  const fmtDate = (d) => { try { return d ? new Date(d.replace(/^D:(\d{4})(\d\d)(\d\d)(\d\d)?(\d\d)?.*/, '$1-$2-$3T$4:$5')).toLocaleString() : '—'; } catch { return d; } };
  const rows = [
    ['File', state.name], ['Location', state.path || '—'], ['Pages', state.doc.numPages], ['Page size', size],
    ['Title', info.Title || metadata?.get?.('dc:title') || '—'], ['Author', info.Author || '—'],
    ['Created by', info.Creator || '—'], ['Produced by', info.Producer || '—'],
    ['Created', fmtDate(info.CreationDate)], ['Modified', fmtDate(info.ModDate)],
    ['PDF version', info.PDFFormatVersion || '—'], ['File size', `${(state.bytes.length / 1024).toFixed(0)} KB`],
  ];
  alertDialog('Document properties', h('div', { class: 'info-grid' }, ...rows.flatMap(([k, v]) => [h('div', {}, k), h('div', { style: { wordBreak: 'break-all' } }, String(v))])));
}

function showHelp() {
  const rows = [
    ['Open', 'Ctrl+O'], ['Save / Save a copy', 'Ctrl+S / Ctrl+Shift+S'], ['Print', 'Ctrl+P'], ['Find', 'Ctrl+F'],
    ['Undo / Redo', 'Ctrl+Z / Ctrl+Y'], ['Zoom', 'Ctrl + wheel, Ctrl+ +/−, Ctrl+0'],
    ['Select', 'V'], ['Pan', 'H or hold Space'], ['Highlighter', 'L'], ['Pen', 'P'], ['Text', 'T'], ['Shapes', 'S'],
    ['Eraser', 'E'], ['Date stamp', 'D'], ['Delete selected markup', 'Del'], ['Nudge selected markup', 'Arrow keys (Shift = ×10)'],
    ['Next / previous page', 'PgDn / PgUp'],
  ];
  modal({
    title: 'PDF Tool', wide: true,
    body: h('div', {},
      h('p', { class: 'muted' }, 'Free and open source. No ads, no accounts, no tracking. Your documents never leave this computer.'),
      h('table', { class: 'kbd-table' }, ...rows.map(([a, b]) => h('tr', {}, h('td', {}, a), h('td', {}, ...b.split(' / ').flatMap((x, i) => [i ? ' / ' : '', h('kbd', {}, x)]))))),
      h('p', { class: 'muted small', style: { marginTop: '14px' } },
        'Markup and signatures are drawn into the saved file, so they look the same in Edge, Chrome, Firefox, Adobe Reader and on phones. ',
        'Tamper-evident signatures can be checked here (Sign ▸ Verify) or in Adobe Reader.')),
    buttons: [{ label: 'Close', value: true, primary: true }],
  });
}

// Exposed for automated tests.
window.__pdftool = { state, openBytes, finalBytes, setTool, save };
