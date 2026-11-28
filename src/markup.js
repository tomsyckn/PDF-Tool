// Geometry for markup objects. All coordinates are PDF user-space points
// (origin bottom-left, y up) of the *unrotated* page, so markup follows the
// page when it is rotated and maps 1:1 onto the saved file.
//
// Types:
//   highlight { rects: [[x,y,w,h]...], color, opacity }
//   ink       { points: [x,y,x,y...], color, width, opacity }
//   rect / ellipse { x,y,w,h, color, width }
//   line / arrow   { x1,y1,x2,y2, color, width }
//   text      { x, y, rot, text, size, color }
//   image     { x, y, rot, w, h, src }
//   signature { x, y, rot, w, h, src, stamp?: string, certify?: bool, signer?: {name,email} }
//
// For text/image/signature, (x, y) is the corner that appears top-left on
// screen and `rot` is the page's rotation when it was placed, so the object is
// drawn upright even on pages stored sideways (typical for scans). Their
// geometry is described in a local frame: +u = visual right, +v = visual up,
// with the object occupying u ∈ [0, w], v ∈ [-h, 0].

/** Rotate a vector counter-clockwise by a multiple of 90°. */
export function rotPt(rot, [u, v]) {
  switch (((rot % 360) + 360) % 360) {
    case 90: return [-v, u];
    case 180: return [-u, -v];
    case 270: return [v, -u];
    default: return [u, v];
  }
}
export const isOriented = (a) => a.type === 'text' || a.type === 'image' || a.type === 'signature';
export function toLocal(a, [px, py]) {
  return rotPt(360 - (a.rot || 0), [px - a.x, py - a.y]);
}
export function fromLocal(a, [u, v]) {
  const [dx, dy] = rotPt(a.rot || 0, [u, v]);
  return [a.x + dx, a.y + dy];
}
/** Local-frame box {u, v, w, h} (v = bottom) for oriented objects. */
export function localBox(a) {
  if (a.type === 'text') {
    const lines = textLines(a);
    const w = Math.max(8, ...lines.map((l) => textWidth(l, a.size)));
    const h = lines.length * a.size * LINE_HEIGHT;
    return { u: 0, v: -h, w, h };
  }
  const sh = a.type === 'signature' ? stampHeight(a) : 0;
  return { u: 0, v: -a.h - sh, w: a.w, h: a.h + sh };
}

export const LINE_HEIGHT = 1.2;
/** Baseline of the first line, as a fraction of font size below the top edge. */
export const BASELINE = 0.95;

let measureCtx;
export function textWidth(str, size) {
  measureCtx ||= document.createElement('canvas').getContext('2d');
  measureCtx.font = `${size}px Helvetica, Arial, sans-serif`;
  return measureCtx.measureText(str).width;
}

export function textLines(a) {
  return String(a.text ?? '').split('\n');
}

/** Font size of the date/time line printed under a signature. */
export function stampSize(a) {
  if (!a.stamp) return 0;
  const longest = Math.max(...a.stamp.split('\n').map((s) => s.length));
  return Math.max(4, Math.min(9, a.w / (longest * 0.5)));
}
export function stampHeight(a) {
  if (!a.stamp) return 0;
  return stampSize(a) * LINE_HEIGHT * a.stamp.split('\n').length + 2;
}

export function bbox(a) {
  switch (a.type) {
    case 'highlight': {
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (const [x, y, w, h] of a.rects) {
        x0 = Math.min(x0, x); y0 = Math.min(y0, y);
        x1 = Math.max(x1, x + w); y1 = Math.max(y1, y + h);
      }
      return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
    }
    case 'ink': {
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (let i = 0; i < a.points.length; i += 2) {
        x0 = Math.min(x0, a.points[i]); x1 = Math.max(x1, a.points[i]);
        y0 = Math.min(y0, a.points[i + 1]); y1 = Math.max(y1, a.points[i + 1]);
      }
      const p = a.width / 2;
      return { x: x0 - p, y: y0 - p, w: x1 - x0 + 2 * p, h: y1 - y0 + 2 * p };
    }
    case 'line':
    case 'arrow': {
      const p = a.width / 2 + (a.type === 'arrow' ? arrowSize(a) / 2 : 0);
      return {
        x: Math.min(a.x1, a.x2) - p, y: Math.min(a.y1, a.y2) - p,
        w: Math.abs(a.x2 - a.x1) + 2 * p, h: Math.abs(a.y2 - a.y1) + 2 * p,
      };
    }
    case 'text':
    case 'image':
    case 'signature': {
      const b = localBox(a);
      const pts = [[b.u, b.v], [b.u + b.w, b.v], [b.u, b.v + b.h], [b.u + b.w, b.v + b.h]].map((p) => fromLocal(a, p));
      const xs = pts.map((p) => p[0]);
      const ys = pts.map((p) => p[1]);
      const x = Math.min(...xs);
      const y = Math.min(...ys);
      return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
    }
    default:
      return { x: a.x, y: a.y, w: a.w, h: a.h };
  }
}

export function translate(a, dx, dy) {
  switch (a.type) {
    case 'highlight':
      a.rects = a.rects.map(([x, y, w, h]) => [x + dx, y + dy, w, h]);
      break;
    case 'ink':
      for (let i = 0; i < a.points.length; i += 2) { a.points[i] += dx; a.points[i + 1] += dy; }
      break;
    case 'line':
    case 'arrow':
      a.x1 += dx; a.x2 += dx; a.y1 += dy; a.y2 += dy;
      break;
    default:
      a.x += dx; a.y += dy;
  }
}

export const isResizable = (a) => ['rect', 'ellipse', 'image', 'signature', 'text'].includes(a.type);
export const keepsAspect = (a) => a.type === 'image' || a.type === 'signature';

/** Smooth SVG path through ink points. flipY negates y (for pdf-lib's drawSvgPath). */
export function inkPath(points, flipY = false) {
  const n = points.length / 2;
  const X = (i) => points[2 * i];
  const Y = (i) => (flipY ? -points[2 * i + 1] : points[2 * i + 1]);
  const f = (v) => Math.round(v * 100) / 100;
  if (n === 0) return '';
  if (n === 1) return `M${f(X(0))} ${f(Y(0))}l0.01 0`;
  let d = `M${f(X(0))} ${f(Y(0))}`;
  for (let i = 1; i < n - 1; i++) {
    const mx = (X(i) + X(i + 1)) / 2;
    const my = (Y(i) + Y(i + 1)) / 2;
    d += `Q${f(X(i))} ${f(Y(i))} ${f(mx)} ${f(my)}`;
  }
  d += `L${f(X(n - 1))} ${f(Y(n - 1))}`;
  return d;
}

export function arrowSize(a) {
  return Math.max(7, a.width * 4);
}
/** Triangle points for an arrow head at (x2,y2). */
export function arrowHead(a) {
  const len = arrowSize(a);
  const ang = Math.atan2(a.y2 - a.y1, a.x2 - a.x1);
  const spread = Math.PI / 7;
  return [
    [a.x2, a.y2],
    [a.x2 - len * Math.cos(ang - spread), a.y2 - len * Math.sin(ang - spread)],
    [a.x2 - len * Math.cos(ang + spread), a.y2 - len * Math.sin(ang + spread)],
  ];
}
/** Where the arrow's shaft should stop so it doesn't poke through the head. */
export function arrowShaftEnd(a) {
  const len = arrowSize(a) * 0.8;
  const ang = Math.atan2(a.y2 - a.y1, a.x2 - a.x1);
  return [a.x2 - len * Math.cos(ang), a.y2 - len * Math.sin(ang)];
}

/** Simplify ink points (drop points closer than `tol` to the previous one). */
export function simplify(points, tol) {
  if (points.length <= 4) return points;
  const out = [points[0], points[1]];
  for (let i = 2; i < points.length - 2; i += 2) {
    const dx = points[i] - out[out.length - 2];
    const dy = points[i + 1] - out[out.length - 1];
    if (dx * dx + dy * dy >= tol * tol) out.push(points[i], points[i + 1]);
  }
  out.push(points[points.length - 2], points[points.length - 1]);
  return out;
}

export function hexToRgb01(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex || '');
  const n = m ? parseInt(m[1], 16) : 0;
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

export function formatStamp(date = new Date(), format = 'datetime') {
  const d = date.toLocaleDateString(undefined, { year: 'numeric', month: '2-digit', day: '2-digit' });
  if (format === 'date') return d;
  const t = date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit', timeZoneName: 'short' });
  return `${d} ${t}`;
}
