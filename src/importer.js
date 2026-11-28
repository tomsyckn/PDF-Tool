// Converts anything the user opens into PDF bytes.

import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import * as UTIF from 'utif2';
import { extOf, stripExt, IMAGE_EXT, TEXT_EXT, OFFICE_EXT, isApp, convertOffice, readPath } from './platform.js';

const LETTER = [612, 792];

export class ImportError extends Error {}

/** entry: { name, bytes, path? } → Uint8Array (PDF) */
export async function toPdfBytes(entry) {
  const ext = extOf(entry.name);
  if (ext === 'pdf' || isPdf(entry.bytes)) return entry.bytes;
  if (IMAGE_EXT.includes(ext)) return imagesToPdf([entry]);
  if (TEXT_EXT.includes(ext)) return textToPdf(new TextDecoder().decode(entry.bytes));
  if (OFFICE_EXT.includes(ext)) {
    if (!isApp || !entry.path) {
      throw new ImportError('Word, Excel and PowerPoint files can be opened in the installed Windows app (it uses Microsoft Office or LibreOffice to convert them).');
    }
    const pdfPath = await convertOffice(entry.path);
    return (await readPath(pdfPath)).bytes;
  }
  throw new ImportError(`“${entry.name}” isn’t a file type PDF Tool can open.`);
}

export function isPdf(bytes) {
  // %PDF can appear a little after the start in some real-world files.
  const head = new TextDecoder('latin1').decode(bytes.subarray(0, 1024));
  return head.includes('%PDF-');
}

/** Name for the resulting document. */
export function pdfName(name) {
  return `${stripExt(name)}.pdf`;
}

/* ---------------- Images ---------------- */

async function decodeImages(entry) {
  const ext = extOf(entry.name);
  if (ext === 'tif' || ext === 'tiff') {
    const ifds = UTIF.decode(entry.bytes);
    return ifds.map((ifd) => {
      UTIF.decodeImage(entry.bytes, ifd);
      const rgba = UTIF.toRGBA8(ifd);
      const c = document.createElement('canvas');
      c.width = ifd.width;
      c.height = ifd.height;
      c.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(rgba.buffer, rgba.byteOffset, rgba.byteLength), ifd.width, ifd.height), 0, 0);
      return { canvas: c, jpeg: false };
    }).filter((x) => x.canvas.width > 0);
  }
  const type = { jpg: 'image/jpeg', jpeg: 'image/jpeg', jfif: 'image/jpeg', png: 'image/png', gif: 'image/gif', bmp: 'image/bmp', webp: 'image/webp' }[ext];
  // createImageBitmap applies the photo's EXIF rotation, so phone pictures come out upright.
  const bmp = await createImageBitmap(new Blob([entry.bytes], { type }), { imageOrientation: 'from-image' });
  const c = document.createElement('canvas');
  c.width = bmp.width;
  c.height = bmp.height;
  c.getContext('2d').drawImage(bmp, 0, 0);
  bmp.close?.();
  return [{ canvas: c, jpeg: type === 'image/jpeg' || type === 'image/webp' }];
}

function canvasBytes(canvas, jpeg) {
  return new Promise((res) => canvas.toBlob(async (b) => res(new Uint8Array(await b.arrayBuffer())), jpeg ? 'image/jpeg' : 'image/png', 0.9));
}

export async function imagesToPdf(entries) {
  const pdf = await PDFDocument.create();
  for (const entry of entries) {
    for (const { canvas, jpeg } of await decodeImages(entry)) {
      const bytes = await canvasBytes(canvas, jpeg);
      const img = jpeg ? await pdf.embedJpg(bytes) : await pdf.embedPng(bytes);
      // 96 dpi, scaled down to fit on a Letter page if it's bigger than that.
      let w = canvas.width * 0.75;
      let h = canvas.height * 0.75;
      const [lw, lh] = w > h ? [LETTER[1], LETTER[0]] : LETTER;
      const s = Math.min(1, lw / w, lh / h);
      w *= s; h *= s;
      const page = pdf.addPage([w, h]);
      page.drawImage(img, { x: 0, y: 0, width: w, height: h });
    }
  }
  if (!pdf.getPageCount()) throw new ImportError('No images could be read.');
  pdf.setProducer('PDF Tool');
  return pdf.save();
}

/* ---------------- Plain text ---------------- */

export async function textToPdf(text) {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const size = 11;
  const lh = size * 1.35;
  const margin = 60;
  const maxW = LETTER[0] - margin * 2;
  const safe = (s) => [...s].map((ch) => { try { font.encodeText(ch); return ch; } catch { return ch === '\t' ? '    ' : '?'; } }).join('');
  const lines = [];
  for (const raw of text.replace(/\r\n?/g, '\n').split('\n')) {
    const words = safe(raw).split(/(\s+)/);
    let line = '';
    for (const w of words) {
      if (font.widthOfTextAtSize(line + w, size) > maxW && line) {
        lines.push(line.trimEnd());
        line = w.trimStart();
        while (font.widthOfTextAtSize(line, size) > maxW) {
          let cut = line.length - 1;
          while (cut > 1 && font.widthOfTextAtSize(line.slice(0, cut), size) > maxW) cut--;
          lines.push(line.slice(0, cut));
          line = line.slice(cut);
        }
      } else line += w;
    }
    lines.push(line);
  }
  let page, y;
  for (const l of lines) {
    if (!page || y < margin) { page = pdf.addPage(LETTER); y = LETTER[1] - margin - size; }
    if (l) page.drawText(l, { x: margin, y, size, font, color: rgb(0.1, 0.1, 0.12) });
    y -= lh;
  }
  if (!page) pdf.addPage(LETTER);
  pdf.setProducer('PDF Tool');
  return pdf.save();
}

/* ---------------- Combining ---------------- */

/** Merge several PDFs (bytes) into one. */
export async function mergePdfs(list) {
  const out = await PDFDocument.create();
  for (const bytes of list) {
    const src = await PDFDocument.load(bytes, { ignoreEncryption: true });
    const pages = await out.copyPages(src, src.getPageIndices());
    pages.forEach((p) => out.addPage(p));
  }
  out.setProducer('PDF Tool');
  return out.save();
}

export async function blankPdf() {
  const pdf = await PDFDocument.create();
  pdf.addPage(LETTER);
  pdf.setProducer('PDF Tool');
  return pdf.save();
}
