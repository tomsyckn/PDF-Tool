import * as pdfjs from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { EventBus, PDFLinkService, PDFFindController, PDFViewer } from 'pdfjs-dist/web/pdf_viewer.mjs';
import 'pdfjs-dist/web/pdf_viewer.css';
import { state } from './state.js';
import { $, modal, h } from './ui.js';

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

const BASE = import.meta.env.BASE_URL || '/';
export const DOC_OPTIONS = {
  cMapUrl: `${BASE}cmaps/`,
  cMapPacked: true,
  standardFontDataUrl: `${BASE}standard_fonts/`,
  isEvalSupported: false,
  enableXfa: false,
};

export const eventBus = new EventBus();
export let viewer;
let linkService;
let findController;

export function initViewer() {
  linkService = new PDFLinkService({ eventBus, externalLinkTarget: 2 /* BLANK */ });
  findController = new PDFFindController({ eventBus, linkService });
  viewer = new PDFViewer({
    container: $('#viewerContainer'),
    viewer: $('#viewer'),
    eventBus,
    linkService,
    findController,
    textLayerMode: 1,
    annotationMode: pdfjs.AnnotationMode.ENABLE_FORMS,
    removePageBorders: true,
    maxCanvasPixels: 2 ** 25,
  });
  linkService.setViewer(viewer);
  return viewer;
}

/** Ask for a password (used for protected PDFs). */
function passwordPrompt(reason) {
  const input = h('input', { type: 'password', autocomplete: 'off' });
  const body = h('div', {},
    h('p', {}, reason === pdfjs.PasswordResponses.INCORRECT_PASSWORD ? 'That password was not correct. Try again.' : 'This document is protected. Enter its password to open it.'),
    h('div', { class: 'field' }, h('label', {}, 'Password'), input));
  return modal({ title: 'Password required', body, buttons: [{ label: 'Cancel', value: null }, { label: 'Open', primary: true, value: () => input.value }] });
}

/** Load bytes with pdf.js (handles passwords). Does not touch the viewer. */
export async function loadPdf(bytes) {
  const task = pdfjs.getDocument({ ...DOC_OPTIONS, data: bytes.slice() });
  let usedPassword = false;
  let cancelled = false;
  task.onPassword = async (update, reason) => {
    const pw = await passwordPrompt(reason);
    if (pw == null) { cancelled = true; task.destroy(); return; }
    usedPassword = true;
    update(pw);
  };
  let doc;
  try {
    doc = await task.promise;
  } catch (e) {
    if (cancelled) return null;
    throw e;
  }
  doc._usedPassword = usedPassword;
  return doc;
}

/**
 * Show a document in the viewer. Keeps the current page/zoom when `keepView`.
 */
export async function showDocument(doc, { keepView = false, page } = {}) {
  const prev = keepView && viewer.pdfDocument
    ? { page: viewer.currentPageNumber, scale: viewer.currentScaleValue, top: $('#viewerContainer').scrollTop }
    : null;
  const old = state.doc;
  state.doc = doc;
  viewer.setDocument(doc);
  linkService.setDocument(doc, null);
  await new Promise((resolve) => eventBus.on('pagesinit', resolve, { once: true }));
  if (prev) {
    viewer.currentScaleValue = prev.scale;
    const target = Math.min(page || prev.page, doc.numPages);
    if (page) viewer.currentPageNumber = target;
    else $('#viewerContainer').scrollTop = prev.top;
  } else {
    viewer.currentScaleValue = 'auto';
    if (page) viewer.currentPageNumber = page;
  }
  if (old && old !== doc) old.destroy().catch(() => {});
}

export function closeViewer() {
  const old = state.doc;
  viewer.setDocument(null);
  linkService.setDocument(null, null);
  state.doc = null;
  old?.destroy().catch(() => {});
}

/* ---------- Zoom ---------- */
const STEPS = [0.25, 0.33, 0.5, 0.67, 0.75, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4, 5];
export function zoomIn() {
  const s = viewer.currentScale;
  viewer.currentScale = STEPS.find((x) => x > s + 0.01) ?? 5;
}
export function zoomOut() {
  const s = viewer.currentScale;
  viewer.currentScale = [...STEPS].reverse().find((x) => x < s - 0.01) ?? 0.25;
}
export function setZoom(value) {
  viewer.currentScaleValue = value;
}

/* ---------- Find ---------- */
export function find(query, { again = false, previous = false, caseSensitive = false } = {}) {
  eventBus.dispatch('find', {
    source: null,
    type: again ? 'again' : '',
    query,
    caseSensitive,
    entireWord: false,
    highlightAll: true,
    findPrevious: previous,
    matchDiacritics: false,
  });
}
export function clearFind() {
  eventBus.dispatch('findbarclose', { source: null });
}

export function pageView(index) {
  return viewer?.getPageView(index);
}

export { pdfjs };
