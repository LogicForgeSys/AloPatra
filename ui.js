import icons from '../vendor/icons.js';

export const $ = (s, root = document) => root.querySelector(s);
export const $$ = (s, root = document) => [...root.querySelectorAll(s)];

export function icon(name, size = 18) {
  return `<svg class="ic" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icons[name] || ''}</svg>`;
}

export function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (k === 'html') el.innerHTML = v;
    else if (k in el && typeof v !== 'string') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid);
  return el;
}

export function iconButton(name, title, onclick, cls = 'tbtn') {
  return h('button', { class: cls, title, 'aria-label': title, html: icon(name), onclick });
}

export function hydrateIcons(root = document) {
  for (const el of $$('[data-icon]', root)) { el.innerHTML = icon(el.dataset.icon); el.removeAttribute('data-icon'); }
}

export function toast(message, { action, onAction, ms = 3800, kind = '' } = {}) {
  const t = h('div', { class: 'toast ' + kind }, h('span', {}, message));
  if (action) t.append(h('button', { onclick: () => { onAction(); t.remove(); } }, action));
  $('#toasts').append(t);
  setTimeout(() => t.remove(), action ? 8000 : ms);
}

// Popup menu. items: {label, icon, hint, onClick, checked, disabled} or '-'
export function menu(anchor, items) {
  closeMenu();
  const box = h('div', { class: 'menu', role: 'menu' });
  for (const it of items) {
    if (it === '-') { box.append(h('hr')); continue; }
    if (it.heading) { box.append(h('div', { class: 'menu-heading' }, it.heading)); continue; }
    box.append(h('button', {
      role: 'menuitem', disabled: !!it.disabled,
      html: `${icon(it.checked ? 'check' : it.icon || '', 16)}<span></span><small></small>`,
      onclick: () => { closeMenu(); it.onClick(); },
    }));
    box.lastChild.querySelector('span').textContent = it.label;
    box.lastChild.querySelector('small').textContent = it.hint || '';
  }
  $('#menu-root').append(box);
  const r = anchor.getBoundingClientRect ? anchor.getBoundingClientRect() : { left: anchor.x, right: anchor.x, top: anchor.y, bottom: anchor.y };
  const b = box.getBoundingClientRect();
  let x = Math.min(r.left, innerWidth - b.width - 8), y = r.bottom + 6;
  if (y + b.height > innerHeight - 8) y = Math.max(8, r.top - b.height - 6);
  if (y + b.height > innerHeight - 8) y = 8;
  box.style.left = Math.max(8, x) + 'px';
  box.style.top = y + 'px';
  setTimeout(() => addEventListener('pointerdown', outside, true));
}
function outside(e) { if (!e.target.closest('.menu')) closeMenu(); }
export function closeMenu() { removeEventListener('pointerdown', outside, true); $('#menu-root').replaceChildren(); }

/**
 * Dialog. fields: {name, label, type, value, options, hint, min, max, step, placeholder}
 * Resolves with {action, ...values} or null if cancelled.
 */
export function dialog({ title, message, fields = [], body, actions = [{ id: 'ok', label: 'OK', primary: true }], wide = false, cancel = true, onOpen }) {
  return new Promise((resolve) => {
    const inputs = {};
    const form = h('form', { class: 'alo-dialog' + (wide ? ' wide' : ''), role: 'dialog', 'aria-modal': 'true' });
    const veil = h('div', { class: 'veil' }, form);
    const done = (v) => { veil.remove(); removeEventListener('keydown', onKey, true); resolve(v); };
    const values = () => Object.fromEntries(Object.entries(inputs).map(([k, el]) => [k, el.type === 'checkbox' ? el.checked : ['number', 'range'].includes(el.type) ? Number(el.value) : el.value]));
    form.append(h('h2', {}, title));
    if (message) form.append(h('p', { class: 'dialog-msg' }, message));
    for (const f of fields) {
      let input;
      if (f.type === 'select') {
        input = h('select', {}, f.options.map(([v, l]) => h('option', { value: v }, l)));
        if (f.value != null) input.value = f.value;
      } else if (f.type === 'textarea') {
        input = h('textarea', { rows: f.rows || 4, placeholder: f.placeholder });
        input.value = f.value ?? '';
      } else {
        input = h('input', { type: f.type || 'text', placeholder: f.placeholder, min: f.min?.toString(), max: f.max?.toString(), step: f.step?.toString() });
        if (f.type === 'checkbox') input.checked = !!f.value; else input.value = f.value ?? '';
      }
      input.name = f.name;
      inputs[f.name] = input;
      form.append(h('label', { class: 'field' + (f.type === 'checkbox' ? ' check' : '') },
        ...(f.type === 'checkbox' ? [input, h('span', {}, f.label)] : [h('span', {}, f.label), input]),
        f.hint ? h('small', {}, f.hint) : null));
    }
    if (body) form.append(body);
    const foot = h('div', { class: 'dialog-actions' });
    if (cancel) foot.append(h('button', { type: 'button', class: 'btn', onclick: () => done(null) }, typeof cancel === 'string' ? cancel : 'Cancel'));
    for (const a of actions) foot.append(h('button', { type: a.primary ? 'submit' : 'button', class: 'btn' + (a.primary ? ' primary' : '') + (a.danger ? ' danger' : ''), onclick: a.primary ? null : () => done({ action: a.id, ...values() }) }, a.label));
    form.append(foot);
    form.addEventListener('submit', (e) => { e.preventDefault(); done({ action: actions.find((a) => a.primary)?.id, ...values() }); });
    const onKey = (e) => { if (e.key === 'Escape' && $('#modal-root').lastChild === veil) { e.stopPropagation(); done(null); } };
    addEventListener('keydown', onKey, true);
    $('#modal-root').append(veil);
    onOpen?.(form, done);
    (form.querySelector('input:not([type=checkbox]), textarea, select') || form.querySelector('.primary'))?.focus();
  });
}

export const confirmDialog = async (title, message, label = 'Continue', danger = false) =>
  !!(await dialog({ title, message, actions: [{ id: 'ok', label, primary: true, danger }] }));

export function busy(title) {
  const text = h('p', { class: 'dialog-msg' }, 'Working…');
  const bar = h('progress');
  let cancelled = false;
  const veil = h('div', { class: 'veil' }, h('div', { class: 'alo-dialog' }, h('h2', {}, title), text, bar,
    h('div', { class: 'dialog-actions' }, h('button', { class: 'btn', onclick: (e) => { cancelled = true; e.target.disabled = true; text.textContent = 'Stopping…'; } }, 'Stop'))));
  $('#modal-root').append(veil);
  return {
    update(msg, done, total) { if (!cancelled) text.textContent = msg; if (total) { bar.max = total; bar.value = done; } },
    get cancelled() { return cancelled; },
    close() { veil.remove(); },
  };
}

// "1-3, 5, 8-" -> zero-based indices
export function parseRange(str, total) {
  if (!str.trim() || str.trim().toLowerCase() === 'all') return Array.from({ length: total }, (_, i) => i);
  const out = [];
  for (const part of str.split(',')) {
    const m = part.trim().match(/^(\d+)?\s*(-)?\s*(\d+)?$/);
    if (!m || (!m[1] && !m[3])) throw new Error(`“${part.trim()}” is not a page range. Try 1-3, 5, 8-`);
    const a = m[1] ? +m[1] : 1, b = m[2] ? (m[3] ? +m[3] : total) : a;
    if (a < 1 || b > total || a > b) throw new Error(`Pages must be between 1 and ${total}.`);
    for (let i = a; i <= b; i++) out.push(i - 1);
  }
  return out;
}
