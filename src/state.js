// Central document state + undo/redo.
//
// The model is deliberately simple:
//   bytes  – the PDF *without* our markup (but with any page edits applied)
//   annots – array (one per page) of markup objects in PDF coordinates
// Saving = bytes + annots drawn on top. Undo = restore an earlier {bytes, annots}.

export const state = {
  doc: null,            // pdf.js PDFDocumentProxy
  bytes: null,          // Uint8Array
  annots: [],           // Array<Array<Markup>>
  name: '',             // display file name
  path: null,           // full path on disk (desktop app only)
  dirty: false,
  encrypted: false,
  tool: 'select',
  selected: null,       // { page, id }
  sidebar: true,
};

const listeners = new Set();
export function onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); }
export function emit(what) { for (const fn of listeners) fn(what); }

let nextId = 1;
export const newId = () => `m${nextId++}`;

/* ---------- History ---------- */
const undoStack = [];
const redoStack = [];
const LIMIT = 100;

function cloneAnnots(annots) {
  // Data URLs etc. are immutable strings, so a structural copy is cheap.
  return annots.map((page) => page.map((a) => JSON.parse(JSON.stringify(a))));
}
function snapshot() {
  return { bytes: state.bytes, annots: cloneAnnots(state.annots) };
}

/** Call BEFORE mutating state.annots / state.bytes. */
export function checkpoint() {
  undoStack.push(snapshot());
  if (undoStack.length > LIMIT) undoStack.shift();
  redoStack.length = 0;
  markDirty();
}

/** Drop the last checkpoint (e.g. a drag that didn't actually move anything). */
export function discardCheckpoint() { undoStack.pop(); }

export function resetHistory() {
  undoStack.length = 0;
  redoStack.length = 0;
}

export const canUndo = () => undoStack.length > 0;
export const canRedo = () => redoStack.length > 0;

/** Returns the snapshot to apply, or null. Caller reloads the PDF if bytes changed. */
export function undo() {
  if (!undoStack.length) return null;
  redoStack.push(snapshot());
  const s = undoStack.pop();
  markDirty();
  return s;
}
export function redo() {
  if (!redoStack.length) return null;
  undoStack.push(snapshot());
  const s = redoStack.pop();
  markDirty();
  return s;
}

export function markDirty(v = true) {
  state.dirty = v;
  window.__dirty = v;
  emit('dirty');
}

export function findAnnot(page, id) {
  return state.annots[page]?.find((a) => a.id === id) || null;
}

export function hasMarkup() {
  return state.annots.some((p) => p.length);
}

/* ---------- Settings (persisted) ---------- */
const SETTINGS_KEY = 'pdftool.settings.v1';
const defaults = {
  theme: 'dark',
  tools: {
    highlight: { color: '#ffe14d', opacity: 0.5 },
    pen: { color: '#e5484d', width: 2, opacity: 1 },
    text: { color: '#111111', size: 14 },
    shape: { color: '#e5484d', width: 2, kind: 'rect' },
    stamp: { color: '#1f4fd1', size: 11, format: 'datetime' },
  },
  signer: { name: '', email: '' },
  stampSignatures: true,
  sidebar: true,
};
function load() {
  try {
    const s = JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}');
    return {
      ...defaults, ...s,
      tools: Object.fromEntries(Object.entries(defaults.tools).map(([k, v]) => [k, { ...v, ...(s.tools?.[k] || {}) }])),
      signer: { ...defaults.signer, ...(s.signer || {}) },
    };
  } catch {
    return structuredClone(defaults);
  }
}
export const settings = load();
export function saveSettings() {
  try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings)); } catch { /* storage full/blocked */ }
}

/* ---------- Saved signatures ---------- */
const SIG_KEY = 'pdftool.signatures.v1';
export function getSignatures() {
  try { return JSON.parse(localStorage.getItem(SIG_KEY) || '[]'); } catch { return []; }
}
export function setSignatures(list) {
  try { localStorage.setItem(SIG_KEY, JSON.stringify(list)); } catch { /* ignore */ }
}

/* ---------- Recent files ---------- */
const RECENT_KEY = 'pdftool.recent.v1';
export function getRecent() {
  try { return JSON.parse(localStorage.getItem(RECENT_KEY) || '[]'); } catch { return []; }
}
export function addRecent(path, name) {
  if (!path) return;
  const list = getRecent().filter((r) => r.path !== path);
  list.unshift({ path, name, at: Date.now() });
  try { localStorage.setItem(RECENT_KEY, JSON.stringify(list.slice(0, 8))); } catch { /* ignore */ }
}
export function removeRecent(path) {
  try { localStorage.setItem(RECENT_KEY, JSON.stringify(getRecent().filter((r) => r.path !== path))); } catch { /* ignore */ }
}
