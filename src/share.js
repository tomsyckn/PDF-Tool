// Printing and sharing.

import { state } from './state.js';
import { $, h, toast, withBusy, showMenu } from './ui.js';
import { pdfjs, DOC_OPTIONS } from './viewer.js';
import { isApp, isHostedPreview, writeTemp, revealInFolder, emailWithOutlook, openUrl, downloadBytes, stripExt } from './platform.js';

let getBytes = async () => state.bytes; // set by main: produces the final PDF (markup included)

export function initShare({ finalBytes }) {
  getBytes = finalBytes;
}

const pdfFileName = () => (state.name ? `${stripExt(state.name)}.pdf` : 'document.pdf');

/* ---------------- Print ---------------- */

/**
 * Renders every page (with markup) to an image at print resolution and opens
 * the system print dialog. "Microsoft Print to PDF" in that dialog gives a
 * flattened, unprotected copy.
 */
export async function printDocument() {
  if (isHostedPreview) {
    // The web preview's sandbox blocks printing; hand over the PDF instead.
    const bytes = await withBusy('Preparing PDF…', getBytes);
    if (await downloadBytes(bytes, pdfFileName())) toast('Printing is blocked in the web preview. Open the downloaded PDF to print it; the Windows app prints directly.', { timeout: 7000 });
    return;
  }
  const root = $('#printRoot');
  root.replaceChildren();
  let doc;
  await withBusy('Preparing to print…', async () => {
    const bytes = await getBytes();
    doc = await pdfjs.getDocument({ ...DOC_OPTIONS, data: bytes }).promise;
    const DPI = 200;
    for (let i = 1; i <= doc.numPages; i++) {
      $('#busyText').textContent = `Preparing page ${i} of ${doc.numPages}…`;
      const page = await doc.getPage(i);
      const vp = page.getViewport({ scale: DPI / 72 });
      const canvas = document.createElement('canvas');
      canvas.width = Math.ceil(vp.width);
      canvas.height = Math.ceil(vp.height);
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvasContext: ctx, viewport: vp, intent: 'print', annotationMode: pdfjs.AnnotationMode.ENABLE_STORAGE }).promise;
      const blob = await new Promise((r) => canvas.toBlob(r, 'image/jpeg', 0.92));
      const img = h('img', { src: URL.createObjectURL(blob) });
      await img.decode().catch(() => {});
      root.append(h('div', { class: 'print-page' }, img));
      page.cleanup();
    }
  });
  doc?.destroy();
  const cleanup = () => {
    root.querySelectorAll('img').forEach((i) => URL.revokeObjectURL(i.src));
    root.replaceChildren();
  };
  window.addEventListener('afterprint', () => setTimeout(cleanup, 500), { once: true });
  setTimeout(() => window.print(), 50);
}

/* ---------------- Share menu ---------------- */

export function showShareMenu(anchor, { saveAs }) {
  const items = [
    { title: 'Send' },
    { label: 'Share…', icon: 'Share2', desc: 'Teams, Outlook, Mail, nearby devices, other apps', run: shareSheet },
    { label: 'Email as attachment', icon: 'Mail', desc: isApp ? 'Opens a new Outlook message with the PDF attached' : 'Downloads the PDF and opens your mail app', run: emailFile },
    { label: 'Show file in folder', icon: 'FolderSearch', desc: 'Drag it into Teams, a chat, or a website', run: showInFolder },
    'sep',
    { title: 'Save' },
    { label: 'Save a copy as PDF…', icon: 'FileDown', run: saveAs },
    { label: 'Print / Microsoft Print to PDF…', icon: 'Printer', run: printDocument },
  ];
  showMenu(anchor, items);
}

async function sharedCopy() {
  const bytes = await getBytes();
  const name = pdfFileName();
  if (isApp) return { bytes, name, path: await writeTemp(name, bytes) };
  return { bytes, name };
}

/** Windows' own Share panel (lists Teams, Outlook, Mail, Nearby Share…). */
export async function shareSheet() {
  const { bytes, name, path } = await withBusy('Preparing…', sharedCopy);
  const file = new File([bytes], name, { type: 'application/pdf' });
  if (!isHostedPreview && navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title: name });
      return;
    } catch (e) {
      if (e.name === 'AbortError') return;
    }
  }
  // Fallback: put the file where the user can drag it anywhere.
  if (path) {
    await revealInFolder(path);
    toast('The PDF is selected in File Explorer. Drag it into Teams, an email or a chat.', { type: 'info', timeout: 7000 });
  } else {
    await downloadBytes(bytes, name);
    toast('Downloaded. Attach it from your Downloads folder.', { timeout: 5000 });
  }
}

export async function emailFile() {
  const { bytes, name, path } = await withBusy('Preparing email…', sharedCopy);
  const subject = stripExt(name);
  if (isApp) {
    try {
      await emailWithOutlook(path, subject);
      return;
    } catch {
      // No (classic) Outlook. Use the Share panel, which includes Mail / new Outlook.
      const file = new File([bytes], name, { type: 'application/pdf' });
      if (navigator.canShare?.({ files: [file] })) {
        try { await navigator.share({ files: [file], title: name }); return; } catch (e) { if (e.name === 'AbortError') return; }
      }
      await revealInFolder(path);
      await openUrl(`mailto:?subject=${encodeURIComponent(subject)}`);
      toast('A new email is opening. Drag the selected PDF from File Explorer into it.', { timeout: 8000 });
      return;
    }
  }
  if (!(await downloadBytes(bytes, name))) return;
  if (isHostedPreview) { toast('Downloaded the PDF. Attach it to an email from your Downloads folder.', { timeout: 6000 }); return; }
  window.location.href = `mailto:?subject=${encodeURIComponent(subject)}`;
  toast('Downloaded the PDF. Attach it to the new email from Downloads.', { timeout: 6000 });
}

export async function showInFolder() {
  if (!isApp) {
    const bytes = await getBytes();
    await downloadBytes(bytes, pdfFileName());
    return;
  }
  if (state.path && !state.dirty) return revealInFolder(state.path);
  const { path } = await withBusy('Preparing…', sharedCopy);
  await revealInFolder(path);
  if (state.dirty) toast('Showing a temporary copy that includes your changes. Use Save to update the original.', { timeout: 6000 });
}

