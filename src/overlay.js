// Draws markup on top of each rendered page (one <svg> per page) and handles
// all mouse/pen interaction for the markup tools.

import { state, settings, checkpoint, discardCheckpoint, newId, findAnnot, emit } from './state.js';
import { viewer, eventBus, pageView } from './viewer.js';
import * as M from './markup.js';
import { $ } from './ui.js';

const NS = 'http://www.w3.org/2000/svg';
function S(tag, attrs = {}) {
  const el = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) if (v != null) el.setAttribute(k, v);
  return el;
}

/** CSS pixels per PDF point at the current zoom. */
const ppu = () => (viewer?.currentScale || 1) * (96 / 72);

/* ======================================================================
 * Rendering
 * ==================================================================== */

function layerFor(i, create = true) {
  const pv = pageView(i);
  if (!pv?.div || !pv.pdfPage) return null;
  let svg = pv.div.querySelector(':scope > svg.markup-layer');
  if (!svg && create) {
    svg = S('svg', { class: 'markup-layer', preserveAspectRatio: 'none' });
    svg.append(S('g'));
    pv.div.append(svg);
  }
  if (svg) {
    svg.dataset.page = i;
    const vp = pv.viewport.clone({ scale: 1 });
    svg.setAttribute('viewBox', `0 0 ${vp.width} ${vp.height}`);
    svg.firstChild.setAttribute('transform', `matrix(${vp.transform.join(' ')})`);
  }
  return svg;
}

export function renderPage(i) {
  const svg = layerFor(i);
  if (!svg) return;
  const g = svg.firstChild;
  const items = (state.annots[i] || []).map((a) => drawAnnot(a));
  const sel = state.selected?.page === i ? findAnnot(i, state.selected.id) : null;
  if (sel) items.push(drawSelection(sel));
  g.replaceChildren(...items);
}

export function renderAll() {
  if (!state.doc) return;
  for (let i = 0; i < state.doc.numPages; i++) renderPage(i);
}

function hitWidth(w) {
  return Math.max(w, 10 / ppu());
}

export function drawAnnot(a) {
  const g = S('g', { class: 'm', 'data-id': a.id });
  switch (a.type) {
    case 'highlight': {
      g.setAttribute('opacity', a.opacity ?? 0.5);
      g.style.mixBlendMode = 'multiply';
      for (const [x, y, w, h] of a.rects) g.append(S('rect', { x, y, width: w, height: h, fill: a.color }));
      break;
    }
    case 'ink': {
      const d = M.inkPath(a.points);
      g.append(S('path', { d, fill: 'none', stroke: 'transparent', 'stroke-width': hitWidth(a.width), 'stroke-linecap': 'round' }));
      g.append(S('path', {
        d, fill: 'none', stroke: a.color, 'stroke-width': a.width, opacity: a.opacity ?? 1,
        'stroke-linecap': 'round', 'stroke-linejoin': 'round',
      }));
      break;
    }
    case 'rect':
    case 'ellipse': {
      const shape = (attrs) => a.type === 'rect'
        ? S('rect', { x: a.x, y: a.y, width: a.w, height: a.h, ...attrs })
        : S('ellipse', { cx: a.x + a.w / 2, cy: a.y + a.h / 2, rx: a.w / 2, ry: a.h / 2, ...attrs });
      g.append(shape({ fill: 'none', stroke: 'transparent', 'stroke-width': hitWidth(a.width) }));
      g.append(shape({ fill: 'none', stroke: a.color, 'stroke-width': a.width }));
      break;
    }
    case 'line':
    case 'arrow': {
      const [ex, ey] = a.type === 'arrow' ? M.arrowShaftEnd(a) : [a.x2, a.y2];
      g.append(S('line', { x1: a.x1, y1: a.y1, x2: a.x2, y2: a.y2, stroke: 'transparent', 'stroke-width': hitWidth(a.width) }));
      g.append(S('line', { x1: a.x1, y1: a.y1, x2: ex, y2: ey, stroke: a.color, 'stroke-width': a.width, 'stroke-linecap': 'round' }));
      if (a.type === 'arrow') {
        g.append(S('polygon', { points: M.arrowHead(a).map((p) => p.join(',')).join(' '), fill: a.color }));
      }
      break;
    }
    case 'text': {
      const b = M.localBox(a);
      const og = S('g', { transform: orient(a) });
      og.append(S('rect', { class: 'm hit-box', x: b.u, y: b.v, width: b.w, height: b.h, fill: 'transparent' }));
      const t = S('text', {
        transform: 'scale(1 -1)',
        'font-family': 'Helvetica, Arial, sans-serif', 'font-size': a.size, fill: a.color,
      });
      t.style.whiteSpace = 'pre';
      M.textLines(a).forEach((line, i) => {
        const ts = S('tspan', { x: 0, y: a.size * (M.BASELINE + i * M.LINE_HEIGHT) });
        ts.textContent = line || ' ';
        t.append(ts);
      });
      og.append(t);
      g.append(og);
      break;
    }
    case 'image':
    case 'signature': {
      const b = M.localBox(a);
      const og = S('g', { transform: orient(a) });
      og.append(S('rect', { class: 'm hit-box', x: b.u, y: b.v, width: b.w, height: b.h, fill: 'transparent' }));
      const ig = S('g', { transform: 'scale(1 -1)' });
      ig.append(S('image', { href: a.src, width: a.w, height: a.h, preserveAspectRatio: 'none' }));
      if (a.stamp) {
        const fs = M.stampSize(a);
        const t = S('text', { 'font-family': 'Helvetica, Arial, sans-serif', 'font-size': fs, fill: a.stampColor || '#1f2937' });
        a.stamp.split('\n').forEach((line, i) => {
          const ts = S('tspan', { x: 0, y: a.h + 1 + fs * (M.BASELINE + i * M.LINE_HEIGHT) });
          ts.textContent = line;
          t.append(ts);
        });
        ig.append(t);
      }
      og.append(ig);
      g.append(og);
      break;
    }
  }
  return g;
}

const orient = (a) => `translate(${a.x} ${a.y}) rotate(${a.rot || 0})`;

function drawSelection(a) {
  const g = S('g', { class: 'selection' });
  const pad = 3 / ppu();
  const r = 5.5 / ppu();
  if (M.isOriented(a)) {
    const b = M.localBox(a);
    g.setAttribute('transform', orient(a));
    g.append(S('rect', { class: 'sel-box', x: b.u - pad, y: b.v - pad, width: b.w + 2 * pad, height: b.h + 2 * pad }));
    g.append(S('circle', { class: 'handle', cx: b.u + b.w + pad, cy: b.v - pad, r, 'data-handle': 'se' }));
    return g;
  }
  const b = M.bbox(a);
  g.append(S('rect', { class: 'sel-box', x: b.x - pad, y: b.y - pad, width: b.w + 2 * pad, height: b.h + 2 * pad }));
  if (a.type === 'line' || a.type === 'arrow') {
    g.append(S('circle', { class: 'handle', cx: a.x1, cy: a.y1, r, 'data-handle': 'p1' }));
    g.append(S('circle', { class: 'handle', cx: a.x2, cy: a.y2, r, 'data-handle': 'p2' }));
  } else if (M.isResizable(a)) {
    g.append(S('circle', { class: 'handle', cx: b.x + b.w + pad, cy: b.y - pad, r, 'data-handle': 'se' }));
  }
  return g;
}

/** Rotation of a page as displayed (its /Rotate value). */
export function pageRotation(page) {
  return pageView(page)?.viewport?.rotation || 0;
}

/* ======================================================================
 * Coordinates
 * ==================================================================== */

function toPdf(svg, ev) {
  const ctm = svg.firstChild.getScreenCTM();
  if (!ctm) return null;
  const p = new DOMPoint(ev.clientX, ev.clientY).matrixTransform(ctm.inverse());
  return [p.x, p.y];
}
function toClient(svg, x, y) {
  const p = new DOMPoint(x, y).matrixTransform(svg.firstChild.getScreenCTM());
  return [p.x, p.y];
}

/* ======================================================================
 * Selection API
 * ==================================================================== */

export function select(page, id) {
  const prev = state.selected;
  state.selected = id ? { page, id } : null;
  if (prev && prev.page !== page) renderPage(prev.page);
  if (page != null) renderPage(page);
  emit('selection');
}
export function deselect() {
  if (!state.selected) return;
  const p = state.selected.page;
  state.selected = null;
  renderPage(p);
  emit('selection');
}
export function getSelected() {
  return state.selected ? findAnnot(state.selected.page, state.selected.id) : null;
}
export function deleteSelected() {
  const s = state.selected;
  if (!s) return;
  checkpoint();
  state.annots[s.page] = state.annots[s.page].filter((a) => a.id !== s.id);
  state.selected = null;
  renderPage(s.page);
  emit('selection');
}
/** Apply a change to the selected markup (with undo). */
export function updateSelected(fn, { record = true } = {}) {
  const a = getSelected();
  if (!a) return;
  if (record) checkpoint();
  fn(a);
  renderPage(state.selected.page);
}
export function nudgeSelected(dx, dy) {
  updateSelected((a) => M.translate(a, dx, dy));
}

function addAnnot(page, a, { selectIt = false } = {}) {
  checkpoint();
  a.id = newId();
  (state.annots[page] ||= []).push(a);
  if (selectIt) select(page, a.id);
  else renderPage(page);
  return a;
}

/* ======================================================================
 * Tools
 * ==================================================================== */

const DRAW_TOOLS = new Set(['pen', 'shape', 'text', 'stamp', 'place']);

export function applyToolClass() {
  const c = $('#viewerContainer');
  c.className = c.className.replace(/\btool-\S+/g, '').trim();
  const t = state.placing ? 'place' : state.tool;
  c.classList.add(`tool-${t}`);
  if (DRAW_TOOLS.has(t)) c.classList.add('tool-draw');
}

let editor = null; // active text editor

export function initOverlay() {
  eventBus.on('pagerendered', (e) => renderPage(e.pageNumber - 1));
  eventBus.on('scalechanging', () => {
    commitEditor();
    requestAnimationFrame(renderAll);
  });

  // pdf.js removes unknown children when it re-renders a page; put ours back
  // straight away so markup never flickers while zooming.
  new MutationObserver((muts) => {
    for (const m of muts) {
      for (const n of m.removedNodes) {
        if (n.classList?.contains('markup-layer') && m.target.isConnected && !n.isConnected) {
          m.target.append(n);
        }
      }
    }
  }).observe($('#viewer'), { childList: true, subtree: true });

  const root = $('#viewer');
  root.addEventListener('pointerdown', onPointerDown);
  root.addEventListener('dblclick', onDoubleClick);
  root.addEventListener('pointermove', onHoverMove);
  document.addEventListener('pointermove', movePlacementGhost);
}

function pageTarget(e) {
  const pageDiv = e.target.closest?.('.page');
  if (!pageDiv) return null;
  const svg = pageDiv.querySelector(':scope > svg.markup-layer');
  if (!svg) return null;
  return { pageDiv, svg, page: +svg.dataset.page };
}

function markupTarget(e) {
  const el = e.target.closest?.('.m');
  if (!el || el.closest('.selection')) return null;
  const g = el.closest('g.m[data-id]') || el;
  return g.dataset.id;
}

/** Generic pointer drag; callbacks receive PDF coordinates. */
function drag(e, svg, onMove, onUp) {
  let last = toPdf(svg, e);
  const move = (ev) => {
    const evs = ev.getCoalescedEvents?.() || [ev];
    for (const ce of evs.length ? evs : [ev]) {
      const p = toPdf(svg, ce);
      if (p) { last = p; onMove(p, ce); }
    }
  };
  const up = (ev) => {
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', up);
    window.removeEventListener('pointercancel', up);
    onUp?.(toPdf(svg, ev) || last, ev);
  };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', up);
  window.addEventListener('pointercancel', up);
}

function onPointerDown(e) {
  if (e.button !== 0) return;
  if (editor && !editor.el.contains(e.target)) commitEditor();
  const t = pageTarget(e);
  if (!t) return;
  const { svg, page } = t;
  const p = toPdf(svg, e);
  if (!p) return;

  if (state.placing) { e.preventDefault(); return finishPlacement(page, p); }

  switch (state.tool) {
    case 'select': return selectDown(e, svg, page, p);
    case 'eraser': return eraserDown(e, svg, page);
    case 'pen': return penDown(e, svg, page, p);
    case 'shape': return shapeDown(e, svg, page, p, settings.tools.shape.kind);
    case 'highlight': return highlightDown(e, svg, page, p);
    case 'text': {
      e.preventDefault();
      const hit = (state.annots[page] || []).find((a) => a.type === 'text' && inside(M.bbox(a), p));
      return openEditor(page, svg, hit || null, p);
    }
    case 'stamp': {
      e.preventDefault();
      const cfg = settings.tools.stamp;
      const rot = pageRotation(page);
      const [x, y] = M.fromLocal({ x: p[0], y: p[1], rot }, [0, cfg.size * 0.6]);
      const a = addAnnot(page, {
        type: 'text', x, y, rot, size: cfg.size, color: cfg.color,
        text: M.formatStamp(new Date(), cfg.format),
      }, { selectIt: true });
      emit('placed', a);
      return;
    }
  }
}

const inside = (b, [x, y]) => x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h;

/* ---- Select / move / resize ---- */
function selectDown(e, svg, page, p) {
  const handle = e.target.closest?.('.handle')?.dataset.handle;
  if (handle && state.selected?.page === page) {
    e.preventDefault();
    return resizeDrag(e, svg, page, handle);
  }
  const id = markupTarget(e);
  if (!id) {
    deselect();
    return; // let the browser select text / use form fields
  }
  e.preventDefault();
  select(page, id);
  const a = findAnnot(page, id);
  let prev = p;
  let moved = false;
  const start = [e.clientX, e.clientY];
  drag(e, svg, (q, ev) => {
    if (!moved) {
      if (Math.hypot(ev.clientX - start[0], ev.clientY - start[1]) < 3) return;
      moved = true;
      checkpoint();
    }
    M.translate(a, q[0] - prev[0], q[1] - prev[1]);
    prev = q;
    renderPage(page);
  });
}

function resizeDrag(e, svg, page, handle) {
  const a = getSelected();
  if (!a) return;
  checkpoint();
  const orig = JSON.parse(JSON.stringify(a));
  let changed = false;
  const ol = M.isOriented(orig) ? M.localBox(orig) : null;
  drag(e, svg, ([px, py]) => {
    changed = true;
    if (handle === 'p1') { a.x1 = px; a.y1 = py; }
    else if (handle === 'p2') { a.x2 = px; a.y2 = py; }
    else if (ol) {
      const [u] = M.toLocal(orig, [px, py]);
      if (a.type === 'text') {
        a.size = Math.max(4, Math.min(200, Math.round(orig.size * Math.max(0.05, u / ol.w) * 10) / 10));
      } else {
        a.w = Math.max(8, u);
        a.h = a.w * (orig.h / orig.w);
      }
    } else {
      const top = orig.y + orig.h;
      a.w = Math.max(4, px - orig.x);
      a.h = Math.max(4, top - py);
      a.y = top - a.h;
    }
    renderPage(page);
  }, () => { if (!changed) discardCheckpoint(); emit('selection'); });
}

function onDoubleClick(e) {
  if (state.tool !== 'select') return;
  const t = pageTarget(e);
  const id = t && markupTarget(e);
  if (!id) return;
  const a = findAnnot(t.page, id);
  if (a?.type === 'text') openEditor(t.page, t.svg, a);
}

/* ---- Eraser ---- */
function eraserDown(e, svg, page) {
  e.preventDefault();
  let recorded = false;
  const erase = (pg, id) => {
    if (!recorded) { checkpoint(); recorded = true; }
    state.annots[pg] = state.annots[pg].filter((a) => a.id !== id);
    if (state.selected?.id === id) state.selected = null;
    renderPage(pg);
  };
  const id = markupTarget(e);
  if (id) erase(page, id);
  drag(e, svg, (_q, ev) => {
    const el = document.elementFromPoint(ev.clientX, ev.clientY);
    const g = el?.closest?.('g.m[data-id]');
    const s = el?.closest?.('svg.markup-layer');
    if (g && s) erase(+s.dataset.page, g.dataset.id);
  });
}

/* ---- Pen ---- */
function penDown(e, svg, page, p) {
  e.preventDefault();
  const cfg = settings.tools.pen;
  const points = [...p];
  const path = S('path', {
    fill: 'none', stroke: cfg.color, 'stroke-width': cfg.width, opacity: cfg.opacity ?? 1,
    'stroke-linecap': 'round', 'stroke-linejoin': 'round', d: M.inkPath(points),
  });
  svg.firstChild.append(path);
  drag(e, svg, (q) => {
    points.push(q[0], q[1]);
    path.setAttribute('d', M.inkPath(points));
  }, () => {
    path.remove();
    addAnnot(page, {
      type: 'ink', points: M.simplify(points, 0.6 / ppu()).map((v) => Math.round(v * 100) / 100),
      color: cfg.color, width: cfg.width, opacity: cfg.opacity ?? 1,
    });
  });
}

/* ---- Shapes & box highlights ---- */
function shapeDown(e, svg, page, p, kind) {
  e.preventDefault();
  const cfg = kind === 'highlight' ? settings.tools.highlight : settings.tools.shape;
  const tmp = { id: 'tmp', type: kind, color: cfg.color, width: cfg.width || 2, opacity: cfg.opacity };
  const g = svg.firstChild;
  let el = null;
  let end = p;
  const update = (q, ev) => {
    end = q;
    let [x2, y2] = q;
    if (ev?.shiftKey) {
      if (kind === 'line' || kind === 'arrow') {
        const ang = Math.round(Math.atan2(y2 - p[1], x2 - p[0]) / (Math.PI / 4)) * (Math.PI / 4);
        const len = Math.hypot(x2 - p[0], y2 - p[1]);
        x2 = p[0] + len * Math.cos(ang); y2 = p[1] + len * Math.sin(ang);
      } else {
        const s = Math.max(Math.abs(x2 - p[0]), Math.abs(y2 - p[1]));
        x2 = p[0] + Math.sign(x2 - p[0] || 1) * s; y2 = p[1] + Math.sign(y2 - p[1] || 1) * s;
      }
      end = [x2, y2];
    }
    if (kind === 'line' || kind === 'arrow') Object.assign(tmp, { x1: p[0], y1: p[1], x2, y2 });
    else if (kind === 'highlight') tmp.rects = [[Math.min(p[0], x2), Math.min(p[1], y2), Math.abs(x2 - p[0]), Math.abs(y2 - p[1])]];
    else Object.assign(tmp, { x: Math.min(p[0], x2), y: Math.min(p[1], y2), w: Math.abs(x2 - p[0]), h: Math.abs(y2 - p[1]) });
    const n = drawAnnot(tmp);
    if (el) el.replaceWith(n); else g.append(n);
    el = n;
  };
  drag(e, svg, update, (q, ev) => {
    el?.remove();
    if (Math.hypot(end[0] - p[0], end[1] - p[1]) * ppu() < 4) return; // just a click
    const a = { ...tmp };
    delete a.id;
    if (kind === 'highlight') { delete a.width; }
    else delete a.opacity;
    addAnnot(page, a);
  });
}

/* ---- Highlighter ---- */
function highlightDown(e, svg, page, p) {
  const onText = e.target.closest?.('.textLayer') && e.target.tagName === 'SPAN';
  if (!onText) return shapeDown(e, svg, page, p, 'highlight');
  // Let the browser select text, then turn the selection into highlights.
  window.addEventListener('pointerup', () => setTimeout(highlightSelection, 0), { once: true });
}

export function highlightSelection() {
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || !sel.rangeCount) return false;
  const pages = [...document.querySelectorAll('#viewer .page')]
    .map((div) => ({ div, svg: div.querySelector(':scope > svg.markup-layer'), r: div.getBoundingClientRect() }))
    .filter((x) => x.svg);
  const perPage = new Map();
  for (let i = 0; i < sel.rangeCount; i++) {
    for (const r of sel.getRangeAt(i).getClientRects()) {
      if (r.width < 1 || r.height < 1) continue;
      const cx = r.left + r.width / 2;
      const cy = r.top + r.height / 2;
      const pg = pages.find(({ r: pr }) => cx >= pr.left && cx <= pr.right && cy >= pr.top && cy <= pr.bottom);
      if (!pg || r.height > pg.r.height * 0.3) continue;
      const a = toPdf(pg.svg, { clientX: r.left, clientY: r.top });
      const b = toPdf(pg.svg, { clientX: r.right, clientY: r.bottom });
      if (!a || !b) continue;
      const rect = [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.abs(b[0] - a[0]), Math.abs(b[1] - a[1])];
      const page = +pg.svg.dataset.page;
      if (!perPage.has(page)) perPage.set(page, []);
      perPage.get(page).push(rect);
    }
  }
  if (!perPage.size) return false;
  const cfg = settings.tools.highlight;
  checkpoint();
  for (const [page, rects] of perPage) {
    (state.annots[page] ||= []).push({ id: newId(), type: 'highlight', rects: mergeRects(rects), color: cfg.color, opacity: cfg.opacity });
    renderPage(page);
  }
  sel.removeAllRanges();
  return true;
}

/** Merge overlapping rectangles on the same text line. */
function mergeRects(rects) {
  const out = [];
  rects.sort((a, b) => b[1] - a[1] || a[0] - b[0]);
  for (const r of rects) {
    const last = out[out.length - 1];
    if (last && Math.abs(last[1] - r[1]) < r[3] * 0.5 && Math.abs(last[3] - r[3]) < r[3] * 0.5 && r[0] <= last[0] + last[2] + 2) {
      const x0 = Math.min(last[0], r[0]);
      const x1 = Math.max(last[0] + last[2], r[0] + r[2]);
      const y0 = Math.min(last[1], r[1]);
      const y1 = Math.max(last[1] + last[3], r[1] + r[3]);
      out[out.length - 1] = [x0, y0, x1 - x0, y1 - y0];
    } else out.push([...r]);
  }
  return out.map((r) => r.map((v) => Math.round(v * 100) / 100));
}

/* ---- Hover feedback for the eraser ---- */
function onHoverMove() { /* CSS handles cursors; reserved for future hover effects */ }

/* ======================================================================
 * Text editor (textarea floating over the page)
 * ==================================================================== */

function openEditor(page, svg, existing, p) {
  commitEditor();
  const cfg = settings.tools.text;
  const a = existing
    ? { ...existing }
    : (() => {
        const rot = pageRotation(page);
        const [x, y] = M.fromLocal({ x: p[0], y: p[1], rot }, [0, cfg.size * 0.6]);
        return { type: 'text', x, y, rot, size: cfg.size, color: cfg.color, text: '' };
      })();
  const [cx, cy] = toClient(svg, a.x, a.y);
  const host = $('#viewer');
  const hr = host.getBoundingClientRect();
  const fs = a.size * ppu();
  const ta = document.createElement('textarea');
  ta.className = 'text-editor';
  ta.spellcheck = true;
  ta.value = a.text;
  Object.assign(ta.style, {
    left: `${cx - hr.left - 2}px`, top: `${cy - hr.top - 2}px`,
    fontSize: `${fs}px`, color: a.color, padding: '1px',
  });
  const fit = () => {
    ta.style.width = '0px';
    ta.style.height = '0px';
    ta.style.width = `${Math.max(fs * 4, ta.scrollWidth + fs)}px`;
    ta.style.height = `${ta.scrollHeight + 2}px`;
  };
  ta.addEventListener('input', fit);
  ta.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Escape') { e.preventDefault(); commitEditor(); }
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); commitEditor(); }
  });
  ta.addEventListener('blur', () => setTimeout(() => { if (editor?.el === ta) commitEditor(); }, 0));
  host.append(ta);
  editor = { el: ta, page, existing, a };
  if (existing) {
    // Hide the original while editing.
    svg.querySelector(`g.m[data-id="${existing.id}"]`)?.setAttribute('visibility', 'hidden');
  }
  fit();
  ta.focus({ preventScroll: true });
  ta.select();
  setTimeout(() => { if (document.activeElement !== ta && editor?.el === ta) ta.focus({ preventScroll: true }); }, 0);
}

export function commitEditor() {
  if (!editor) return;
  const { el, page, existing, a } = editor;
  editor = null;
  const text = el.value.replace(/\s+$/, '');
  el.remove();
  if (existing) {
    if (text === existing.text) { renderPage(page); return; }
    checkpoint();
    if (!text) state.annots[page] = state.annots[page].filter((x) => x.id !== existing.id);
    else findAnnot(page, existing.id).text = text;
    renderPage(page);
  } else if (text) {
    addAnnot(page, { ...a, text });
  }
}

export function isEditing() { return !!editor; }

/* ======================================================================
 * Placing images & signatures
 * ==================================================================== */

let ghost = null;

/** spec: { type:'image'|'signature', src, aspect (h/w), width, ...extra } */
export function startPlacement(spec) {
  cancelPlacement();
  state.placing = spec;
  ghost = document.createElement('img');
  ghost.className = 'place-ghost';
  ghost.src = spec.src;
  ghost.hidden = true;
  document.body.append(ghost);
  applyToolClass();
  emit('tool');
}
export function cancelPlacement() {
  if (!state.placing) return;
  state.placing = null;
  ghost?.remove();
  ghost = null;
  applyToolClass();
  emit('tool');
}
function movePlacementGhost(e) {
  if (!ghost || !state.placing) return;
  const onPage = e.target.closest?.('#viewer .page');
  ghost.hidden = !onPage;
  const w = state.placing.width * ppu();
  const h = w * state.placing.aspect;
  Object.assign(ghost.style, { width: `${w}px`, height: `${h}px`, left: `${e.clientX - w / 2}px`, top: `${e.clientY - h / 2}px` });
}
function finishPlacement(page, [px, py]) {
  const spec = state.placing;
  const w = spec.width;
  const h = w * spec.aspect;
  const { aspect, width, ...rest } = spec;
  cancelPlacement();
  const rot = pageRotation(page);
  const [x, y] = M.fromLocal({ x: px, y: py, rot }, [-w / 2, h / 2]);
  const a = addAnnot(page, { ...rest, x, y, rot, w, h }, { selectIt: true });
  emit('placed', a);
}

/* Re-export for the exporter */
export { M };
