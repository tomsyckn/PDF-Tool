import { icon, hydrateIcons } from './icons.js';

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else if (k === 'html') el.innerHTML = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) {
    if (c == null || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

/* ---------------- Toasts ---------------- */
export function toast(message, { type = 'info', timeout = 3500, action } = {}) {
  const ico = { ok: 'Check', error: 'CircleAlert', info: 'Info' }[type] || 'Info';
  const el = h('div', { class: `toast ${type}` }, icon(ico), h('span', {}, message));
  if (action) {
    el.append(h('button', { class: 'btn', onclick: () => { action.run(); el.remove(); } }, action.label));
  }
  $('#toasts').append(el);
  if (timeout) setTimeout(() => el.remove(), timeout);
  return el;
}

/* ---------------- Busy overlay ---------------- */
let busyCount = 0;
export function busy(text = 'Working…') {
  busyCount++;
  $('#busyText').textContent = text;
  $('#busy').hidden = false;
  return () => {
    busyCount = Math.max(0, busyCount - 1);
    if (!busyCount) $('#busy').hidden = true;
  };
}
export async function withBusy(text, fn) {
  const done = busy(text);
  // Let the overlay paint before heavy synchronous work starts.
  await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
  try { return await fn(); } finally { done(); }
}

/* ---------------- Modals ---------------- */
/**
 * modal({ title, body, buttons:[{label, value, primary, danger}], wide, onOpen })
 * Resolves with the clicked button's value (or null when dismissed).
 * A button may have `validate()` that returns false to keep the dialog open.
 */
export function modal({ title, body, buttons = [{ label: 'OK', value: true, primary: true }], wide = false, onOpen, dismissable = true }) {
  return new Promise((resolve) => {
    const prevFocus = document.activeElement;
    const close = (value) => {
      backdrop.remove();
      document.removeEventListener('keydown', onKey, true);
      prevFocus?.focus?.();
      resolve(value);
    };
    const foot = h('div', { class: 'modal-foot' });
    for (const b of buttons) {
      foot.append(
        h('button', {
          class: `btn ${b.primary ? 'primary' : b.danger ? 'secondary danger' : 'secondary'}`,
          onclick: async () => {
            if (b.validate && (await b.validate()) === false) return;
            close(typeof b.value === 'function' ? b.value() : b.value);
          },
        }, b.label),
      );
    }
    const bodyEl = typeof body === 'string' ? h('div', { html: body }) : body;
    const dlg = h('div', { class: `modal ${wide ? 'wide' : ''}`, role: 'dialog', 'aria-modal': 'true' },
      h('div', { class: 'modal-head' }, h('h2', {}, title),
        dismissable ? h('button', { class: 'btn sm', onclick: () => close(null), 'aria-label': 'Close' }, icon('X')) : null),
      h('div', { class: 'modal-body' }, bodyEl),
      buttons.length ? foot : null,
    );
    const backdrop = h('div', { class: 'modal-backdrop' }, dlg);
    if (dismissable) backdrop.addEventListener('mousedown', (e) => { if (e.target === backdrop) close(null); });
    const onKey = (e) => {
      if (e.key === 'Escape' && dismissable) { e.stopPropagation(); close(null); }
      else if (e.key === 'Enter' && e.target.tagName !== 'TEXTAREA' && e.target.tagName !== 'BUTTON') {
        const primary = foot.querySelector('.btn.primary');
        if (primary) { e.preventDefault(); primary.click(); }
      }
    };
    document.addEventListener('keydown', onKey, true);
    hydrateIcons(dlg);
    $('#modalRoot').append(backdrop);
    onOpen?.(dlg, close);
    const first = dlg.querySelector('input:not([type=checkbox]), select, textarea') || foot.querySelector('.btn.primary');
    setTimeout(() => first?.focus(), 30);
  });
}

export function confirmDialog(title, message, { ok = 'OK', cancel = 'Cancel', danger = false, extra } = {}) {
  const buttons = [{ label: cancel, value: false }];
  if (extra) buttons.push(extra);
  buttons.push({ label: ok, value: true, primary: true, danger });
  return modal({ title, body: h('p', {}, message), buttons });
}

export function alertDialog(title, message) {
  return modal({ title, body: typeof message === 'string' ? h('p', {}, message) : message, buttons: [{ label: 'OK', value: true, primary: true }] });
}

export async function promptDialog(title, label, { value = '', type = 'text', ok = 'OK', note } = {}) {
  const input = h('input', { type, value });
  const body = h('div', {}, note ? h('p', { class: 'muted' }, note) : null, h('div', { class: 'field' }, h('label', {}, label), input));
  const res = await modal({ title, body, buttons: [{ label: 'Cancel', value: null }, { label: ok, primary: true, value: () => input.value }] });
  return res;
}

/* ---------------- Dropdown menus ---------------- */
let openMenu = null;
export function closeMenu() {
  openMenu?.remove();
  openMenu = null;
}
/**
 * items: [{label, icon, hint, desc, run, danger, disabled} | 'sep' | {title} | HTMLElement]
 */
export function showMenu(anchor, items, { align = 'left' } = {}) {
  closeMenu();
  const menu = h('div', { class: 'menu', role: 'menu' });
  for (const it of items) {
    if (!it) continue;
    if (it === 'sep') menu.append(h('div', { class: 'menu-sep' }));
    else if (it instanceof Node) menu.append(it);
    else if (it.title) menu.append(h('div', { class: 'menu-title' }, it.title));
    else {
      const label = h('span', {}, it.label, it.desc ? h('span', { class: 'desc' }, it.desc) : null);
      menu.append(h('button', {
        class: `menu-item ${it.danger ? 'danger' : ''}`, role: 'menuitem', disabled: it.disabled,
        onclick: () => { closeMenu(); it.run?.(); },
      }, it.icon ? icon(it.icon) : null, label, it.hint ? h('span', { class: 'hint' }, it.hint) : null));
    }
  }
  document.body.append(menu);
  const r = anchor.getBoundingClientRect();
  const mw = menu.offsetWidth;
  let left = align === 'right' ? r.right - mw : r.left;
  left = Math.max(8, Math.min(left, window.innerWidth - mw - 8));
  let top = r.bottom + 6;
  if (top + menu.offsetHeight > window.innerHeight - 8) top = Math.max(8, r.top - menu.offsetHeight - 6);
  Object.assign(menu.style, { left: `${left}px`, top: `${top}px` });
  openMenu = menu;
  setTimeout(() => menu.querySelector('.menu-item')?.focus(), 0);
  return menu;
}
document.addEventListener('mousedown', (e) => { if (openMenu && !openMenu.contains(e.target)) closeMenu(); }, true);
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && openMenu) { closeMenu(); e.stopPropagation(); } }, true);
window.addEventListener('blur', closeMenu);
window.addEventListener('resize', closeMenu);

/* ---------------- Tooltips ---------------- */
export function initTooltips() {
  const tip = $('#tooltip');
  let timer;
  document.addEventListener('mouseover', (e) => {
    const t = e.target.closest?.('[data-tip]');
    clearTimeout(timer);
    if (!t) { tip.hidden = true; return; }
    timer = setTimeout(() => {
      tip.textContent = t.dataset.tip;
      tip.hidden = false;
      const r = t.getBoundingClientRect();
      let left = r.left + r.width / 2 - tip.offsetWidth / 2;
      left = Math.max(6, Math.min(left, window.innerWidth - tip.offsetWidth - 6));
      let top = r.bottom + 8;
      if (top + tip.offsetHeight > window.innerHeight) top = r.top - tip.offsetHeight - 8;
      tip.style.left = `${left}px`;
      tip.style.top = `${top}px`;
    }, 450);
  });
  document.addEventListener('mousedown', () => { clearTimeout(timer); tip.hidden = true; }, true);
}

export function readFileAsDataURL(blob) {
  return new Promise((res, rej) => {
    const r = new FileReader();
    r.onload = () => res(r.result);
    r.onerror = rej;
    r.readAsDataURL(blob);
  });
}

export function loadImage(src) {
  return new Promise((res, rej) => {
    const img = new Image();
    img.onload = () => res(img);
    img.onerror = () => rej(new Error('Could not read image'));
    img.src = src;
  });
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
