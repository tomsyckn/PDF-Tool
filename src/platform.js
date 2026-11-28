// Everything that differs between the installed Windows app (Tauri) and a
// plain browser tab (used for development/testing) lives here.

export const isApp = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
/** Running as a hosted web preview inside claude.ai (sandboxed: no print/share). */
export const isHostedPreview = !isApp && typeof window !== 'undefined' && typeof window.claude?.use === 'function';
let hostDownloads;
function getHostDownloads() {
  hostDownloads ||= window.claude.use('downloads').catch(() => null);
  return hostDownloads;
}
if (isHostedPreview) getHostDownloads();

let tauri = null;
async function T() {
  if (!tauri) {
    const [core, dialog, opener, win, webview, event] = await Promise.all([
      import('@tauri-apps/api/core'),
      import('@tauri-apps/plugin-dialog'),
      import('@tauri-apps/plugin-opener'),
      import('@tauri-apps/api/window'),
      import('@tauri-apps/api/webview'),
      import('@tauri-apps/api/event'),
    ]);
    tauri = { core, dialog, opener, win, webview, event };
  }
  return tauri;
}

export const PDF_EXT = ['pdf'];
export const IMAGE_EXT = ['png', 'jpg', 'jpeg', 'gif', 'bmp', 'webp', 'tif', 'tiff', 'jfif'];
export const TEXT_EXT = ['txt', 'md', 'log'];
export const OFFICE_EXT = ['doc', 'docx', 'docm', 'rtf', 'odt', 'xls', 'xlsx', 'xlsm', 'ods', 'csv', 'ppt', 'pptx', 'pptm', 'odp', 'pps', 'ppsx'];
export const ALL_EXT = [...PDF_EXT, ...IMAGE_EXT, ...TEXT_EXT, ...OFFICE_EXT];

export function extOf(name = '') {
  const m = /\.([^.\\/]+)$/.exec(name);
  return m ? m[1].toLowerCase() : '';
}
export function baseName(path = '') {
  return path.split(/[\\/]/).pop();
}
export function stripExt(name = '') {
  return name.replace(/\.[^.\\/]+$/, '');
}

/**
 * A file the app is working with: { name, path?, bytes }.
 * `path` only exists in the desktop app.
 */
export async function readPath(path) {
  const { core } = await T();
  const buf = await core.invoke('read_file', { path });
  return { name: baseName(path), path, bytes: new Uint8Array(buf) };
}

/** Ask the user for files to open. */
export async function pickFiles({ multiple = true, filter = 'all' } = {}) {
  const exts = { pdf: PDF_EXT, image: IMAGE_EXT, cert: ['pfx', 'p12'] }[filter] || ALL_EXT;
  const label = { pdf: 'PDF documents', image: 'Images', cert: 'Digital ID (.pfx, .p12)' }[filter];
  if (isApp) {
    const { dialog } = await T();
    const filters = filter === 'all'
      ? [
          { name: 'All supported files', extensions: ALL_EXT },
          { name: 'PDF documents', extensions: PDF_EXT },
          { name: 'Images', extensions: IMAGE_EXT },
          { name: 'Office documents', extensions: OFFICE_EXT },
        ]
      : [{ name: label, extensions: exts }];
    const res = await dialog.open({ multiple, filters });
    if (!res) return [];
    const paths = Array.isArray(res) ? res : [res];
    return Promise.all(paths.map(readPath));
  }
  return new Promise((resolve) => {
    const input = document.getElementById('fileInput');
    input.multiple = multiple;
    input.accept = exts.map((e) => '.' + e).join(',');
    input.value = '';
    input.onchange = async () => {
      const files = [...input.files];
      resolve(await Promise.all(files.map(fileToEntry)));
    };
    input.oncancel = () => resolve([]);
    input.click();
  });
}

export async function fileToEntry(file) {
  return { name: file.name, bytes: new Uint8Array(await file.arrayBuffer()), file };
}

/**
 * Save bytes. With `path` and !saveAs, writes straight to that path.
 * Returns { path, name } or null if cancelled.
 */
export async function saveFile(bytes, { path, suggestedName = 'document.pdf', saveAs = false, filterName = 'PDF document', ext = 'pdf' } = {}) {
  if (isApp) {
    const { dialog } = await T();
    let target = path;
    if (!target || saveAs) {
      target = await dialog.save({
        defaultPath: path && saveAs ? path.replace(/[^\\/]+$/, suggestedName) : suggestedName,
        filters: [{ name: filterName, extensions: [ext] }],
      });
      if (!target) return null;
      if (!target.toLowerCase().endsWith('.' + ext)) target += '.' + ext;
    }
    await writePath(target, bytes);
    return { path: target, name: baseName(target) };
  }
  if ((await downloadBytes(bytes, suggestedName)) === false) return null;
  return { name: suggestedName };
}

export async function writePath(path, bytes) {
  const { core } = await T();
  await core.invoke('write_file', bytes, { headers: { path: encodeURIComponent(path) } });
}

export async function pickFolder() {
  if (!isApp) return null;
  const { dialog } = await T();
  return dialog.open({ directory: true });
}

export function joinPath(dir, name) {
  const sep = dir.includes('\\') ? '\\' : '/';
  return dir.replace(/[\\/]+$/, '') + sep + name;
}

export async function downloadBytes(bytes, name, type = 'application/pdf') {
  if (isHostedPreview) {
    const dl = await getHostDownloads();
    if (!dl) throw new Error('Saving files is not available in this preview.');
    try {
      await dl.save({ filename: name, data: new Blob([bytes], { type }) });
    } catch (e) {
      if (e?.code === 'declined') return false;
      throw new Error(e?.message || 'The file could not be saved.');
    }
    return true;
  }
  const url = URL.createObjectURL(new Blob([bytes], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
  return true;
}

/** Write to %TEMP%\PDF Tool\name and return the full path. */
export async function writeTemp(name, bytes) {
  const { core } = await T();
  const path = await core.invoke('temp_path', { name });
  await writePath(path, bytes);
  return path;
}

export async function revealInFolder(path) {
  const { opener } = await T();
  await opener.revealItemInDir(path);
}

export async function openUrl(url) {
  if (isApp) {
    const { opener } = await T();
    return opener.openUrl(url);
  }
  window.open(url, '_blank');
}

export async function convertOffice(path) {
  const { core } = await T();
  return core.invoke('convert_office', { path });
}

export async function emailWithOutlook(path, subject) {
  const { core } = await T();
  return core.invoke('email_with_outlook', { path, subject });
}

export async function startupFiles() {
  if (!isApp) return [];
  const { core } = await T();
  return core.invoke('startup_files');
}

/** Files opened from Explorer while the app is already running. */
export async function onOpenFilesRequest(cb) {
  if (!isApp) return;
  const { event } = await T();
  await event.listen('open-files', (e) => cb(e.payload));
}

/** Drag & drop of files from Explorer onto the window. */
export async function onFileDrop({ enter, leave, drop }) {
  if (isApp) {
    const { webview } = await T();
    await webview.getCurrentWebview().onDragDropEvent((e) => {
      const t = e.payload.type;
      if (t === 'enter' || t === 'over') enter();
      else if (t === 'leave') leave();
      else if (t === 'drop') { leave(); drop({ paths: e.payload.paths }); }
    });
    return;
  }
  let depth = 0;
  const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
  window.addEventListener('dragenter', (e) => { if (hasFiles(e)) { depth++; enter(); } });
  window.addEventListener('dragleave', (e) => { if (hasFiles(e) && --depth <= 0) { depth = 0; leave(); } });
  window.addEventListener('dragover', (e) => { if (hasFiles(e)) e.preventDefault(); });
  window.addEventListener('drop', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    depth = 0;
    leave();
    drop({ files: [...e.dataTransfer.files] });
  });
}

export async function setWindowTitle(title) {
  document.title = title;
  if (!isApp) return;
  const { win } = await T();
  win.getCurrentWindow().setTitle(title).catch(() => {});
}

/** cb() returns true if it's OK to close. */
export async function onCloseRequested(cb) {
  if (isApp) {
    const { win } = await T();
    const w = win.getCurrentWindow();
    await w.onCloseRequested(async (event) => {
      event.preventDefault();
      if (await cb()) await w.destroy();
    });
  } else {
    window.addEventListener('beforeunload', (e) => {
      if (window.__dirty) { e.preventDefault(); e.returnValue = ''; }
    });
  }
}
