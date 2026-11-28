// The slim options bar under the toolbar: colors, thickness, font size, etc.
// Shows settings for the active tool, or for the selected markup.

import { state, settings, saveSettings, checkpoint } from './state.js';
import { $, h } from './ui.js';
import { icon } from './icons.js';
import { getSelected, deleteSelected, updateSelected, renderPage } from './overlay.js';
import { getDigitalId } from './certificate.js';
import { stampText, setupDigitalIdDialog } from './signature.js';

const HL = ['#ffe14d', '#7ee787', '#7cc4ff', '#ff9bd2', '#ffb057'];
const INK = ['#e5484d', '#f76b15', '#ffd60a', '#2fb36b', '#1f4fd1', '#8e4ec6', '#111111', '#ffffff'];
const SIZES = [8, 9, 10, 11, 12, 14, 16, 18, 20, 24, 28, 32, 40, 48, 64];

function colors(palette, current, onPick) {
  const wrap = h('div', { class: 'swatches' });
  const paint = (c) => wrap.querySelectorAll('.swatch:not(.swatch-custom)').forEach((s) => s.classList.toggle('active', s.dataset.c === c));
  for (const c of palette) {
    wrap.append(h('button', {
      class: `swatch ${c.toLowerCase() === (current || '').toLowerCase() ? 'active' : ''}`, 'data-c': c, style: { background: c }, 'aria-label': c,
      onclick: () => { paint(c); onPick(c); },
    }));
  }
  const custom = h('input', { type: 'color', value: current || '#000000' });
  custom.addEventListener('change', () => { paint(null); onPick(custom.value); });
  wrap.append(h('label', { class: 'swatch swatch-custom', 'data-tip': 'Custom color' }, custom));
  return wrap;
}

function slider(label, { min, max, step, value, fmt = (v) => v, onStart, onInput }) {
  const val = h('span', { class: 'val' }, fmt(value));
  const input = h('input', { type: 'range', min, max, step, value });
  input.addEventListener('pointerdown', () => onStart?.());
  input.addEventListener('keydown', () => onStart?.());
  input.addEventListener('input', () => { val.textContent = fmt(+input.value); onInput(+input.value); });
  return h('div', { class: 'btn-group' }, h('span', { class: 'label' }, label), input, val);
}

function sizeSelect(value, onPick) {
  const sel = h('select', { class: 'size-select', style: { height: '30px', borderRadius: '6px', border: '1px solid var(--border)', background: 'var(--input)', color: 'var(--text)', font: 'inherit' } },
    ...[...new Set([...SIZES, Math.round(value)])].sort((a, b) => a - b).map((s) => h('option', { value: s, selected: Math.round(value) === s }, `${s} pt`)));
  sel.addEventListener('change', () => onPick(+sel.value));
  return h('div', { class: 'btn-group' }, h('span', { class: 'label' }, 'Size'), sel);
}

function seg(options, value, onPick) {
  const wrap = h('div', { class: 'seg' });
  for (const o of options) {
    wrap.append(h('button', {
      class: `btn sm ${o.value === value ? 'active' : ''}`, 'data-tip': o.tip || o.label,
      onclick: (e) => { wrap.querySelectorAll('button').forEach((b) => b.classList.toggle('active', b === e.currentTarget)); onPick(o.value); },
    }, o.icon ? icon(o.icon) : null, o.icon ? null : o.label));
  }
  return wrap;
}

const hint = (text) => h('span', { class: 'muted' }, text);
const sep = () => h('span', { class: 'sep' });

/* ---------- Tool settings ---------- */
function toolControls(tool) {
  const t = settings.tools;
  const save = () => saveSettings();
  switch (tool) {
    case 'highlight':
      return [
        h('span', { class: 'label' }, 'Highlighter'), colors(HL, t.highlight.color, (c) => { t.highlight.color = c; save(); }),
        sep(), hint('Select text to highlight it, or drag a box anywhere.'),
      ];
    case 'pen':
      return [
        h('span', { class: 'label' }, 'Pen'), colors(INK, t.pen.color, (c) => { t.pen.color = c; save(); }),
        sep(), slider('Thickness', { min: 0.5, max: 16, step: 0.5, value: t.pen.width, fmt: (v) => `${v}`, onInput: (v) => { t.pen.width = v; save(); } }),
        slider('Opacity', { min: 0.1, max: 1, step: 0.05, value: t.pen.opacity, fmt: (v) => `${Math.round(v * 100)}%`, onInput: (v) => { t.pen.opacity = v; save(); } }),
      ];
    case 'shape':
      return [
        seg([
          { value: 'rect', icon: 'Square', tip: 'Rectangle' },
          { value: 'ellipse', icon: 'Circle', tip: 'Ellipse' },
          { value: 'line', icon: 'Minus', tip: 'Line' },
          { value: 'arrow', icon: 'MoveUpRight', tip: 'Arrow' },
        ], t.shape.kind, (v) => { t.shape.kind = v; save(); }),
        sep(), colors(INK, t.shape.color, (c) => { t.shape.color = c; save(); }),
        sep(), slider('Thickness', { min: 0.5, max: 12, step: 0.5, value: t.shape.width, onInput: (v) => { t.shape.width = v; save(); } }),
        hint('Hold Shift for squares, circles and straight angles.'),
      ];
    case 'text':
      return [
        h('span', { class: 'label' }, 'Text'), colors(INK, t.text.color, (c) => { t.text.color = c; save(); }),
        sep(), sizeSelect(t.text.size, (v) => { t.text.size = v; save(); }),
        sep(), hint('Click to type. Click outside or press Esc when done.'),
      ];
    case 'stamp':
      return [
        seg([{ value: 'date', label: 'Date' }, { value: 'datetime', label: 'Date & time' }], t.stamp.format, (v) => { t.stamp.format = v; save(); }),
        sep(), colors(INK, t.stamp.color, (c) => { t.stamp.color = c; save(); }),
        sep(), sizeSelect(t.stamp.size, (v) => { t.stamp.size = v; save(); }),
        sep(), hint('Click where the stamp should go.'),
      ];
    case 'eraser':
      return [hint('Click or drag across markup to remove it.')];
    case 'hand':
      return [hint('Drag to move around the page. Tip: hold Space with any tool to pan.')];
    default:
      return [hint('Select text to copy it · Click markup to move, resize or recolor it · Double-click text boxes to edit')];
  }
}

/* ---------- Selected markup ---------- */
function selectedControls(a) {
  const page = state.selected.page;
  const items = [];
  const typeName = { highlight: 'Highlight', ink: 'Drawing', rect: 'Rectangle', ellipse: 'Ellipse', line: 'Line', arrow: 'Arrow', text: 'Text', image: 'Image', signature: 'Signature' }[a.type];
  items.push(h('span', { class: 'label' }, typeName));
  const setColor = (c) => updateSelected((x) => { x.color = c; });
  let started = false;
  const startOnce = () => { if (!started) { checkpoint(); started = true; } };
  const live = (fn) => (v) => { const s = getSelected(); if (s) { fn(s, v); renderPage(page); } };

  if (a.type === 'highlight') items.push(colors(HL, a.color, setColor));
  if (['ink', 'rect', 'ellipse', 'line', 'arrow', 'text'].includes(a.type)) items.push(colors(INK, a.color, setColor));
  if (['ink', 'rect', 'ellipse', 'line', 'arrow'].includes(a.type)) {
    items.push(sep(), slider('Thickness', { min: 0.5, max: 16, step: 0.5, value: a.width, onStart: startOnce, onInput: live((s, v) => { s.width = v; }) }));
  }
  if (a.type === 'text') {
    items.push(sep(), sizeSelect(a.size, (v) => updateSelected((x) => { x.size = v; })));
    items.push(hint('Double-click to edit the text.'));
  }
  if (a.type === 'signature') {
    items.push(sep(),
      h('label', { class: 'check' }, h('input', {
        type: 'checkbox', checked: !!a.stamp,
        onchange: (e) => updateSelected((x) => { x.stamp = e.target.checked ? stampText() : null; }),
      }), 'Date & time stamp'),
      h('label', { class: 'check', 'data-tip': 'Seal the file with your Digital ID when saving, so any later change is detectable' }, h('input', {
        type: 'checkbox', checked: !!a.certify,
        onchange: async (e) => {
          const on = e.target.checked;
          if (on && !getDigitalId() && !(await setupDigitalIdDialog())) { e.target.checked = false; return; }
          updateSelected((x) => { x.certify = on; });
        },
      }), icon('ShieldCheck'), 'Tamper-evident'));
  }
  items.push(sep(), h('button', { class: 'btn sm danger', 'data-tip': 'Delete (Del)', onclick: deleteSelected }, icon('Trash2')));
  return items;
}

export function renderProps() {
  const bar = $('#propsbar');
  let content = null;
  if (!state.doc) content = null;
  else if (state.placing) content = [hint(state.placing.type === 'signature' ? 'Click on the page to place your signature. Press Esc to cancel.' : 'Click on the page to place the image. Press Esc to cancel.')];
  else {
    const sel = getSelected();
    if (sel && (state.tool === 'select' || state.tool === 'eraser' || state.tool === 'hand' || state.tool === 'stamp')) content = selectedControls(sel);
    else content = toolControls(state.tool);
  }
  bar.hidden = !content;
  if (content) bar.replaceChildren(...content);
}
