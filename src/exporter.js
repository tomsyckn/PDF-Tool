// Turns the current document + markup into a standard PDF.
//
// Markup is "flattened": drawn into the page content itself, the same way
// Adobe's "Fill & Sign" does. That makes the result look identical in Edge,
// Chrome, Firefox, Adobe Reader, phones and printers, because every viewer
// draws page content but many ignore or restyle annotation objects.

import {
  PDFDocument, StandardFonts, rgb, degrees, BlendMode, LineCapStyle,
  pushGraphicsState, popGraphicsState,
} from 'pdf-lib';
import { state } from './state.js';
import * as M from './markup.js';

const color = (hex) => rgb(...M.hexToRgb01(hex));

/** Current base PDF including any form fields the user filled in. */
export async function currentBaseBytes() {
  const doc = state.doc;
  if (doc && doc.annotationStorage?.size > 0) {
    return new Uint8Array(await doc.saveDocument());
  }
  return state.bytes;
}

export async function loadForEdit(bytes) {
  return PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false, throwOnInvalidObject: false });
}

/** Characters Helvetica (WinAnsi) can't encode are replaced so saving never fails. */
function makeSanitizer(font) {
  const ok = new Map();
  return (str) => [...str].map((ch) => {
    if (!ok.has(ch)) {
      try { font.encodeText(ch); ok.set(ch, true); } catch { ok.set(ch, false); }
    }
    return ok.get(ch) ? ch : '?';
  }).join('');
}

function dataUrlBytes(src) {
  const b64 = src.slice(src.indexOf(',') + 1);
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/**
 * Build a pdf-lib document with all markup drawn in.
 * Returns { pdf, signatures } where signatures lists the certify-requested
 * signature placements (page index + rectangle) for digital signing.
 */
export async function buildPdf({ annots = state.annots } = {}) {
  const base = await currentBaseBytes();
  const pdf = await loadForEdit(base);
  const pages = pdf.getPages();
  let font = null;
  let sanitize = (s) => s;
  const images = new Map();
  const signatures = [];

  const getFont = async () => {
    if (!font) {
      font = await pdf.embedFont(StandardFonts.Helvetica);
      sanitize = makeSanitizer(font);
    }
    return font;
  };
  const getImage = async (src) => {
    if (!images.has(src)) {
      const bytes = dataUrlBytes(src);
      const isJpg = /^data:image\/jpe?g/i.test(src);
      images.set(src, isJpg ? await pdf.embedJpg(bytes) : await pdf.embedPng(bytes));
    }
    return images.get(src);
  };

  for (let i = 0; i < pages.length; i++) {
    const list = annots[i];
    if (!list?.length) continue;
    const page = pages[i];

    // Isolate the original content in q/Q so any graphics state it leaves
    // behind can't shift or scale what we draw on top.
    const start = pdf.context.register(pdf.context.contentStream([pushGraphicsState()]));
    const end = pdf.context.register(pdf.context.contentStream([popGraphicsState()]));
    page.node.wrapContentStreams(start, end);

    for (const a of list) {
      switch (a.type) {
        case 'highlight':
          for (const [x, y, w, h] of a.rects) {
            page.drawRectangle({ x, y, width: w, height: h, color: color(a.color), opacity: a.opacity ?? 0.5, blendMode: BlendMode.Multiply });
          }
          break;
        case 'ink':
          page.drawSvgPath(M.inkPath(a.points, true), {
            x: 0, y: 0, borderColor: color(a.color), borderWidth: a.width,
            borderOpacity: a.opacity ?? 1, borderLineCap: LineCapStyle.Round,
          });
          break;
        case 'rect':
          page.drawRectangle({ x: a.x, y: a.y, width: a.w, height: a.h, borderColor: color(a.color), borderWidth: a.width });
          break;
        case 'ellipse':
          page.drawEllipse({ x: a.x + a.w / 2, y: a.y + a.h / 2, xScale: a.w / 2, yScale: a.h / 2, borderColor: color(a.color), borderWidth: a.width });
          break;
        case 'line':
        case 'arrow': {
          const [ex, ey] = a.type === 'arrow' ? M.arrowShaftEnd(a) : [a.x2, a.y2];
          page.drawLine({ start: { x: a.x1, y: a.y1 }, end: { x: ex, y: ey }, thickness: a.width, color: color(a.color), lineCap: LineCapStyle.Round });
          if (a.type === 'arrow') {
            const pts = M.arrowHead(a);
            const d = `M${pts[0][0]} ${-pts[0][1]}L${pts[1][0]} ${-pts[1][1]}L${pts[2][0]} ${-pts[2][1]}Z`;
            page.drawSvgPath(d, { x: 0, y: 0, color: color(a.color) });
          }
          break;
        }
        case 'text': {
          const f = await getFont();
          M.textLines(a).forEach((line, li) => {
            if (!line) return;
            const [x, y] = M.fromLocal(a, [0, -a.size * (M.BASELINE + li * M.LINE_HEIGHT)]);
            page.drawText(sanitize(line), { x, y, size: a.size, font: f, color: color(a.color), rotate: degrees(a.rot || 0) });
          });
          break;
        }
        case 'image':
        case 'signature': {
          const img = await getImage(a.src);
          const [x, y] = M.fromLocal(a, [0, -a.h]);
          page.drawImage(img, { x, y, width: a.w, height: a.h, rotate: degrees(a.rot || 0) });
          if (a.stamp) {
            const f = await getFont();
            const fs = M.stampSize(a);
            a.stamp.split('\n').forEach((line, li) => {
              const [sx, sy] = M.fromLocal(a, [0, -a.h - 1 - fs * (M.BASELINE + li * M.LINE_HEIGHT)]);
              page.drawText(sanitize(line), { x: sx, y: sy, size: fs, font: f, color: color(a.stampColor || '#1f2937'), rotate: degrees(a.rot || 0) });
            });
          }
          if (a.type === 'signature' && a.certify) {
            const b = M.bbox(a);
            signatures.push({ page: i, rect: [b.x, b.y, b.x + b.w, b.y + b.h], signer: a.signer });
          }
          break;
        }
      }
    }
  }

  pdf.setProducer('PDF Tool');
  pdf.setModificationDate(new Date());
  return { pdf, signatures };
}

/** Plain save (no digital signature). */
export async function exportBytes() {
  const { pdf, signatures } = await buildPdf();
  const bytes = await pdf.save({ useObjectStreams: signatures.length === 0 });
  return { bytes, pdf, signatures };
}
