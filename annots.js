import { h, icon, menu, dialog, toast } from './ui.js';

export const INKS = ['#ffd43b', '#8ce99a', '#74c0fc', '#faa2c1', '#ffa94d', '#e03131', '#2f9e44', '#1c64f2', '#7048e8', '#111827', '#ffffff'];
export const STAMPS = ['APPROVED', 'REVIEWED', 'DRAFT', 'FINAL', 'CONFIDENTIAL', 'SIGN HERE', 'NOT APPROVED', 'VOID'];

export const tools = {
  current: 'select',
  settings: {
    highlight: { color: '#ffd43b', opacity: 0.55 }, underline: { color: '#2f9e44', opacity: 1 },
    strikeout: { color: '#e03131', opacity: 1 }, squiggly: { color: '#e03131', opacity: 1 },
    ink: { color: '#1c64f2', opacity: 1, width: 2 }, marker: { color: '#ffd43b', opacity: 0.45, width: 12 },
    rect: { color: '#e03131', opacity: 1, width: 2, fill: false }, ellipse: { color: '#e03131', opacity: 1, width: 2, fill: false },
    line: { color: '#111827', opacity: 1, width: 2 }, arrow: { color: '#e03131', opacity: 1, width: 2 },
    text: { color: '#111827', opacity: 1, fontSize: 14 }, note: { color: '#ffd43b', opacity: 1 },
    stamp: { color: '#c92a2a', opacity: 0.9, label: 'APPROVED', date: true },
    eraser: {}, whiteout: { color: '#ffffff', opacity: 1 }, redact: { color: '#000000', opacity: 1 },
    measure: { color: '#7048e8', opacity: 1, width: 1.2, perMm: 1, unit: 'mm' },
  },
  place: null, // pending signature or image
};
export const MARKUP = ['highlight', 'underline', 'strikeout', 'squiggly'];
const BOXED = ['rect', 'ellipse', 'text', 'stamp', 'image', 'whiteout', 'redact'];
const LINES = ['line', 'arrow', 'measure'];
export const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);

let ctx; // { tab(), setTool(), author(), changed(), onSelect }
export const initAnnots = (c) => { ctx = c; };
export let selected = null;

const measurer = document.createElement('canvas').getContext('2d');
export function wrapText(text, size, width) {
  measurer.font = `${size}px Helvetica, Arial, sans-serif`;
  const lines = [];
  for (const para of String(text).split('\n')) {
    let line = '';
    for (let word of para.split(/(?<= )/)) {
      if (line && measurer.measureText(line + word).width > width) { lines.push(line); line = ''; }
      while (measurer.measureText(word).width > width && word.length > 1) {
        let n = word.length - 1;
        while (n > 1 && measurer.measureText(word.slice(0, n)).width > width) n--;
        lines.push(word.slice(0, n)); word = word.slice(n);
      }
      line += word;
    }
    lines.push(line);
  }
  return lines;
}

export const measureLabel = (a) => `${(Math.hypot(a.x2 - a.x1, a.y2 - a.y1) * 25.4 / 72 * (a.perMm || 1)).toFixed(1)} ${a.unit || 'mm'}`;

export function arrowHead(a) {
  const ang = Math.atan2(a.y2 - a.y1, a.x2 - a.x1), len = 7 + a.width * 2.5;
  return [[a.x2 - len * Math.cos(ang - 0.45), a.y2 - len * Math.sin(ang - 0.45)], [a.x2, a.y2], [a.x2 - len * Math.cos(ang + 0.45), a.y2 - len * Math.sin(ang + 0.45)]];
}

export function squigglePoints([x, y, w, ht]) {
  const pts = [], base = y + ht - 1;
  for (let i = 0, up = false; ; i += 2, up = !up) {
    pts.push([x + Math.min(i, w), base + (up ? -1.4 : 1)]);
    if (i >= w) return pts;
  }
}

export function bounds(a) {
  if (BOXED.includes(a.type)) return { x: a.x, y: a.y, w: a.w, h: a.h };
  if (a.type === 'note') return { x: a.x, y: a.y, w: 20, h: 20 };
  let pts;
  if (a.rects) pts = a.rects.flatMap(([x, y, w, ht]) => [[x, y], [x + w, y + ht]]);
  else if (a.paths) pts = a.paths.flat();
  else pts = [[a.x1, a.y1], [a.x2, a.y2]];
  const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
  const pad = (a.width || 0) / 2 + (a.type === 'arrow' ? 8 : 0);
  const x = Math.min(...xs) - pad, y = Math.min(...ys) - pad;
  return { x, y, w: Math.max(...xs) + pad - x, h: Math.max(...ys) + pad - y };
}

const NS = 'http://www.w3.org/2000/svg';
function s(tag, attrs, text) {
  const el = document.createElementNS(NS, tag);
  for (const k in attrs) el.setAttribute(k, attrs[k]);
  if (text != null) el.textContent = text;
  return el;
}

function shape(a) {
  const g = s('g', { class: 'annot annot-' + a.type, 'data-id': a.id, opacity: a.opacity ?? 1 });
  const stroke = { stroke: a.color, 'stroke-width': a.width || 1.2, fill: 'none', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' };
  switch (a.type) {
    case 'highlight':
      g.removeAttribute('opacity');
      for (const [x, y, w, ht] of a.rects) g.append(s('rect', { x, y, width: w, height: ht, fill: a.color, 'fill-opacity': a.opacity, rx: 1.5 }));
      break;
    case 'underline': for (const [x, y, w, ht] of a.rects) g.append(s('line', { x1: x, y1: y + ht - 1, x2: x + w, y2: y + ht - 1, ...stroke })); break;
    case 'strikeout': for (const [x, y, w, ht] of a.rects) g.append(s('line', { x1: x, y1: y + ht * 0.55, x2: x + w, y2: y + ht * 0.55, ...stroke })); break;
    case 'squiggly': for (const r of a.rects) g.append(s('polyline', { points: squigglePoints(r).join(' '), ...stroke, 'stroke-width': 1 })); break;
    case 'ink': case 'marker': for (const p of a.paths) g.append(s('polyline', { points: (p.length === 1 ? [p[0], p[0]] : p).join(' '), ...stroke })); break;
    case 'rect': g.append(s('rect', { x: a.x, y: a.y, width: a.w, height: a.h, ...stroke, fill: a.fill ? a.color : 'none' })); break;
    case 'ellipse': g.append(s('ellipse', { cx: a.x + a.w / 2, cy: a.y + a.h / 2, rx: a.w / 2, ry: a.h / 2, ...stroke, fill: a.fill ? a.color : 'none' })); break;
    case 'line': case 'arrow': case 'measure':
      g.append(s('line', { x1: a.x1, y1: a.y1, x2: a.x2, y2: a.y2, ...stroke }));
      if (a.type === 'arrow') g.append(s('polyline', { points: arrowHead(a).join(' '), ...stroke }));
      if (a.type === 'measure') {
        for (const [x, y] of [[a.x1, a.y1], [a.x2, a.y2]]) g.append(s('circle', { cx: x, cy: y, r: 2.2, fill: a.color }));
        g.append(s('text', { x: (a.x1 + a.x2) / 2, y: (a.y1 + a.y2) / 2 - 5, 'text-anchor': 'middle', 'font-size': 10, fill: a.color, stroke: '#fff', 'stroke-width': 3, 'paint-order': 'stroke' }, measureLabel(a)));
      }
      break;
    case 'text': {
      g.append(s('rect', { x: a.x, y: a.y, width: a.w, height: a.h, fill: 'transparent' }));
      wrapText(a.text, a.fontSize, a.w - 4).forEach((line, i) => g.append(s('text', { x: a.x + 2, y: a.y + a.fontSize * (0.95 + i * 1.25), 'font-size': a.fontSize, fill: a.color, 'font-family': 'Helvetica, Arial, sans-serif', 'xml:space': 'preserve' }, line)));
      break;
    }
    case 'note':
      g.append(s('path', { d: `M${a.x} ${a.y}h20v14l-6 6h-14z`, fill: a.color, stroke: '#5c4a00', 'stroke-width': 0.8 }),
        s('path', { d: `M${a.x + 4} ${a.y + 6}h12M${a.x + 4} ${a.y + 10}h12M${a.x + 4} ${a.y + 14}h6`, stroke: '#5c4a00', 'stroke-width': 1.1, fill: 'none' }),
        s('title', {}, a.text));
      break;
    case 'stamp': {
      g.append(s('rect', { x: a.x + 1.5, y: a.y + 1.5, width: a.w - 3, height: a.h - 3, rx: 6, fill: 'none', stroke: a.color, 'stroke-width': 2.5 }),
        s('rect', { x: a.x, y: a.y, width: a.w, height: a.h, fill: 'transparent' }));
      const big = Math.min(a.h * (a.sub ? 0.46 : 0.58), (a.w - 16) / (a.label.length * 0.68));
      g.append(s('text', { x: a.x + a.w / 2, y: a.y + a.h * (a.sub ? 0.52 : 0.69), 'text-anchor': 'middle', 'font-size': big, 'font-weight': 700, fill: a.color, 'font-family': 'Helvetica, Arial, sans-serif' }, a.label));
      if (a.sub) g.append(s('text', { x: a.x + a.w / 2, y: a.y + a.h * 0.82, 'text-anchor': 'middle', 'font-size': a.h * 0.2, fill: a.color, 'font-family': 'Helvetica, Arial, sans-serif' }, a.sub));
      break;
    }
    case 'image': g.append(s('image', { x: a.x, y: a.y, width: a.w, height: a.h, href: a.dataUrl, preserveAspectRatio: 'none' })); break;
    case 'whiteout': g.append(s('rect', { x: a.x, y: a.y, width: a.w, height: a.h, fill: a.color })); break;
    case 'redact': g.append(s('rect', { x: a.x, y: a.y, width: a.w, height: a.h, fill: '#000', 'fill-opacity': 0.72, stroke: '#ff3b30', 'stroke-width': 1.5, 'stroke-dasharray': '4 3' })); break;
  }
  return g;
}

export function drawLayer(viewer, p) {
  const r = viewer.rotation, turned = r % 180 !== 0;
  const svg = s('svg', { class: 'draw-layer', viewBox: `0 0 ${turned ? p.h : p.w} ${turned ? p.w : p.h}`, preserveAspectRatio: 'none' });
  const transform = { 0: '', 90: `translate(${p.h} 0) rotate(90)`, 180: `translate(${p.w} ${p.h}) rotate(180)`, 270: `translate(0 ${p.w}) rotate(270)` }[r];
  const g = s('g', { class: 'root', transform });
  svg.append(g);
  const list = viewer.tab.annots.filter((a) => a.page === p.index);
  for (const a of list) g.append(shape(a));
  const sel = list.find((a) => a.id === selected);
  if (sel) {
    const b = bounds(sel);
    g.append(s('rect', { class: 'sel-box', x: b.x - 2, y: b.y - 2, width: b.w + 4, height: b.h + 4 }));
    if (!MARKUP.includes(sel.type) && sel.type !== 'note') g.append(s('circle', { class: 'sel-handle', cx: b.x + b.w + 2, cy: b.y + b.h + 2, r: 4.5 }));
  }
  svg.addEventListener('pointerdown', (e) => pointerDown(e, viewer, p, svg));
  return svg;
}

export function toBase(svg, x, y) {
  const pt = new DOMPoint(x, y).matrixTransform(svg.querySelector('.root').getScreenCTM().inverse());
  return [Math.round(pt.x * 100) / 100, Math.round(pt.y * 100) / 100];
}

function distToSegment([px, py], [ax, ay], [bx, by]) {
  const dx = bx - ax, dy = by - ay, len = dx * dx + dy * dy;
  const t = len ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len)) : 0;
  return Math.hypot(px - ax - t * dx, py - ay - t * dy);
}

export function hitTest(list, pt) {
  const [x, y] = pt;
  const inside = (r, pad = 2) => x >= r.x - pad && x <= r.x + r.w + pad && y >= r.y - pad && y <= r.y + r.h + pad;
  for (let i = list.length - 1; i >= 0; i--) {
    const a = list[i], tol = (a.width || 2) / 2 + 4;
    if (a.rects) { if (a.rects.some(([rx, ry, w, ht]) => inside({ x: rx, y: ry, w, h: ht }))) return a; }
    else if (a.paths) { if (a.paths.some((p) => p.some((q, j) => distToSegment(pt, q, p[j + 1] || q) <= tol))) return a; }
    else if (LINES.includes(a.type)) { if (distToSegment(pt, [a.x1, a.y1], [a.x2, a.y2]) <= tol) return a; }
    else if (inside(bounds(a))) return a;
  }
  return null;
}

export function select(id) {
  if (selected === id) return;
  selected = id;
  ctx.tab()?.viewer.redrawAnnots();
}

export function addAnnot(a, { record = true } = {}) {
  const tab = ctx.tab();
  const item = { id: uid(), author: ctx.author(), created: Date.now(), ...a };
  tab.annots.push(item);
  tab.viewer.redrawAnnots(item.page);
  if (record) tab.record();
  return item;
}

export function removeAnnot(id, record = true) {
  const tab = ctx.tab();
  const i = tab.annots.findIndex((a) => a.id === id);
  if (i < 0) return;
  const [a] = tab.annots.splice(i, 1);
  if (selected === id) selected = null;
  tab.viewer.redrawAnnots(a.page);
  if (record) tab.record();
}

export async function editNote(a) {
  const r = await dialog({
    title: a.type === 'note' ? 'Note' : 'Comment',
    fields: [{ name: 'text', label: `Page ${a.page + 1}`, type: 'textarea', rows: 6, value: a.type === 'note' ? a.text : a.comment || '' }],
    actions: [{ id: 'delete', label: 'Delete', danger: true }, { id: 'save', label: 'Save', primary: true }],
  });
  if (!r) return;
  if (r.action === 'delete') return removeAnnot(a.id);
  if (a.type === 'note') a.text = r.text; else a.comment = r.text;
  ctx.tab().viewer.redrawAnnots(a.page);
  ctx.tab().record();
}

function editTextInline(viewer, p, svg, a, isNew) {
  const m = svg.querySelector('.root').getScreenCTM(), host = p.el.getBoundingClientRect();
  const at = new DOMPoint(a.x, a.y).matrixTransform(m);
  const k = viewer.scale * 96 / 72;
  const area = h('textarea', { class: 'inline-text', spellcheck: 'true', placeholder: 'Type here' });
  area.value = a.text;
  Object.assign(area.style, { left: at.x - host.left + 'px', top: at.y - host.top + 'px', width: a.w * k + 'px', height: Math.max(a.h * k, 34) + 'px', fontSize: a.fontSize * k + 'px', color: a.color });
  svg.querySelector(`[data-id="${a.id}"]`)?.setAttribute('visibility', 'hidden');
  p.el.append(area);
  const grow = () => { area.style.height = 'auto'; area.style.height = area.scrollHeight + 'px'; };
  area.addEventListener('input', grow);
  area.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Escape') area.blur(); });
  area.addEventListener('blur', () => {
    const text = area.value.replace(/\s+$/, '');
    area.remove();
    const tab = viewer.tab;
    if (!tab.annots.includes(a)) { if (isNew && text) tab.annots.push(a); else return; }
    const changed = isNew || a.text !== text;
    a.text = text;
    if (!text) tab.annots.splice(tab.annots.indexOf(a), 1);
    else a.h = wrapText(text, a.fontSize, a.w - 4).length * a.fontSize * 1.25 + 4;
    viewer.redrawAnnots(a.page);
    if (changed && (text || !isNew)) tab.record();
  });
  area.focus({ preventScroll: true });
  grow();
}

function pointerDown(e, viewer, p, svg) {
  if (e.button !== 0 || !e.isPrimary) return;
  const tab = viewer.tab, tool = tools.current;
  if (tool === 'hand') return;
  const start = toBase(svg, e.clientX, e.clientY);
  const g = svg.querySelector('.root');
  const list = () => tab.annots.filter((a) => a.page === p.index);
  const set = tools.settings[tool] || {};
  const before = structuredClone(tab.annots);

  const drag = (move, up) => {
    e.preventDefault();
    const mv = (ev) => move(toBase(svg.isConnected ? svg : p.el.querySelector('.draw-layer'), ev.clientX, ev.clientY), ev);
    const end = (ev) => {
      removeEventListener('pointermove', mv); removeEventListener('pointerup', end); removeEventListener('pointercancel', end);
      // A cancelled gesture (for example a second finger starting a pinch) leaves no trace
      if (ev.type === 'pointercancel') { tab.annots = before; viewer.redrawAnnots(p.index); return; }
      up?.(ev);
    };
    addEventListener('pointermove', mv);
    addEventListener('pointerup', end);
    addEventListener('pointercancel', end);
  };

  // Move / resize an existing annotation
  if (tool === 'select') {
    const handle = e.target.classList.contains('sel-handle');
    const id = e.target.closest('.annot')?.dataset.id;
    const a = handle || e.target.classList.contains('sel-box') ? tab.annots.find((x) => x.id === selected) : tab.annots.find((x) => x.id === id);
    if (!a || MARKUP.includes(a.type)) return;
    select(a.id);
    const orig = structuredClone(a), b = bounds(orig);
    let moved = false;
    drag(([x, y]) => {
      const dx = x - start[0], dy = y - start[1];
      if (!moved && Math.hypot(dx, dy) < 2) return;
      moved = true;
      if (handle) {
        let sx = Math.max(8, b.w + dx) / Math.max(b.w, 1), sy = Math.max(8, b.h + dy) / Math.max(b.h, 1);
        if (a.type === 'image' || a.type === 'stamp') sy = sx;
        if (BOXED.includes(a.type)) { a.w = orig.w * sx; a.h = orig.h * sy; }
        else if (a.paths) a.paths = orig.paths.map((path) => path.map(([px, py]) => [b.x + (px - b.x) * sx, b.y + (py - b.y) * sy]));
        else { a.x2 = orig.x2 + dx; a.y2 = orig.y2 + dy; }
        if (a.type === 'text') a.h = wrapText(a.text, a.fontSize, a.w - 4).length * a.fontSize * 1.25 + 4;
      } else if (a.paths) a.paths = orig.paths.map((path) => path.map(([px, py]) => [px + dx, py + dy]));
      else if (LINES.includes(a.type)) Object.assign(a, { x1: orig.x1 + dx, y1: orig.y1 + dy, x2: orig.x2 + dx, y2: orig.y2 + dy });
      else Object.assign(a, { x: orig.x + dx, y: orig.y + dy });
      viewer.redrawAnnots(p.index);
    }, () => {
      if (moved) tab.record();
      else if (a.type === 'note') editNote(a);
      else if (a.type === 'text' && e.detail === 2) editTextInline(viewer, p, p.el.querySelector('.draw-layer'), a, false);
    });
    return;
  }

  if (tab.readOnly) return;

  if (tool === 'eraser') {
    let erased = false;
    const erase = (pt) => { const hit = hitTest(list(), pt); if (hit) { removeAnnot(hit.id, false); erased = true; } };
    erase(start);
    drag(erase, () => { if (erased) tab.record(); });
    return;
  }

  if (tool === 'ink' || tool === 'marker') {
    const a = { id: uid(), type: tool, page: p.index, paths: [[start]], author: ctx.author(), created: Date.now(), ...set };
    tab.annots.push(a);
    let node = shape(a);
    g.append(node);
    drag((pt) => {
      const path = a.paths[0], last = path[path.length - 1];
      if (Math.hypot(pt[0] - last[0], pt[1] - last[1]) < 0.7) return;
      path.push(pt);
      node.firstChild.setAttribute('points', path.join(' '));
    }, () => tab.record());
    return;
  }

  if (['rect', 'ellipse', 'whiteout', 'redact', 'line', 'arrow', 'measure', 'snapshot', 'crop'].includes(tool)) {
    const isLine = LINES.includes(tool);
    const a = { id: uid(), type: tool, page: p.index, author: ctx.author(), created: Date.now(), ...set };
    let node = null, last = start;
    const update = (pt, ev) => {
      last = pt;
      let [x, y] = pt;
      if (ev?.shiftKey) {
        const dx = x - start[0], dy = y - start[1];
        if (isLine) Math.abs(dx) > Math.abs(dy) ? y = start[1] : x = start[0];
        else { const d = Math.max(Math.abs(dx), Math.abs(dy)); x = start[0] + d * Math.sign(dx); y = start[1] + d * Math.sign(dy); }
      }
      if (isLine) Object.assign(a, { x1: start[0], y1: start[1], x2: x, y2: y });
      else Object.assign(a, { x: Math.min(start[0], x), y: Math.min(start[1], y), w: Math.abs(x - start[0]), h: Math.abs(y - start[1]) });
      const next = tool === 'snapshot' || tool === 'crop' ? s('rect', { class: 'marquee', x: a.x, y: a.y, width: a.w, height: a.h }) : shape(a);
      node ? node.replaceWith(next) : g.append(next);
      node = next;
    };
    drag(update, () => {
      const big = isLine ? Math.hypot(last[0] - start[0], last[1] - start[1]) > 4 : a.w > 4 && a.h > 4;
      if (!big) return node?.remove();
      if (tool === 'snapshot' || tool === 'crop') {
        const r = node.getBoundingClientRect();
        node.remove();
        return ctx.region(tool, p.index, a, r);
      }
      tab.annots.push(a);
      viewer.redrawAnnots(p.index);
      tab.record();
    });
    return;
  }

  e.preventDefault();
  if (tool === 'text') {
    const existing = hitTest(list().filter((a) => a.type === 'text'), start);
    const a = existing || { id: uid(), type: 'text', page: p.index, x: start[0], y: start[1] - set.fontSize / 2, w: Math.min(220, Math.max(60, p.w - start[0] - 8)), h: set.fontSize * 1.25 + 4, text: '', author: ctx.author(), created: Date.now(), ...set };
    editTextInline(viewer, p, svg, a, !existing);
  } else if (tool === 'note') {
    dialog({ title: 'Add note', fields: [{ name: 'text', label: `Page ${p.index + 1}`, type: 'textarea', rows: 5 }], actions: [{ id: 'ok', label: 'Add note', primary: true }] }).then((r) => {
      if (!r?.text.trim()) return;
      addAnnot({ type: 'note', page: p.index, x: start[0] - 10, y: start[1] - 10, text: r.text, ...tools.settings.note });
    });
  } else if (tool === 'stamp') {
    const st = tools.settings.stamp;
    const w = Math.max(110, st.label.length * 13 + 30), ht = st.date ? 46 : 36;
    addAnnot({ type: 'stamp', page: p.index, x: start[0] - w / 2, y: start[1] - ht / 2, w, h: ht, label: st.label, sub: st.date ? new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '', color: st.color, opacity: st.opacity });
  } else if ((tool === 'signature' || tool === 'image') && tools.place) {
    const { dataUrl, ratio } = tools.place;
    const w = Math.min(tool === 'signature' ? 150 : 260, p.w * 0.6), ht = w / ratio;
    const a = addAnnot({ type: 'image', page: p.index, x: start[0] - w / 2, y: start[1] - ht / 2, w, h: ht, dataUrl, opacity: 1 });
    tools.place = null;
    ctx.setTool('select');
    select(a.id);
  }
}

/* ---------- text markup ---------- */

// Rectangles (in page coordinates) covered by the current text selection
export function selectionRects(viewer) {
  const sel = getSelection();
  if (!sel.rangeCount || sel.isCollapsed) return [];
  const range = sel.getRangeAt(0);
  const out = [];
  for (const p of viewer.pages) {
    if (!p.textDivs || !range.intersectsNode(p.el)) continue;
    const svg = p.el.querySelector('.draw-layer');
    if (!svg) continue;
    const rects = [], words = [];
    for (const div of p.textDivs) {
      const node = div.firstChild;
      if (!node || node.nodeType !== 3 || !range.intersectsNode(node)) continue;
      const sub = document.createRange();
      sub.selectNodeContents(node);
      if (range.startContainer === node) sub.setStart(node, range.startOffset);
      if (range.endContainer === node) sub.setEnd(node, range.endOffset);
      if (sub.collapsed) continue;
      words.push(sub.toString());
      for (const c of sub.getClientRects()) {
        if (c.width < 0.5) continue;
        const [x1, y1] = toBase(svg, c.left, c.top), [x2, y2] = toBase(svg, c.right, c.bottom);
        rects.push([Math.min(x1, x2), Math.min(y1, y2), Math.abs(x2 - x1), Math.abs(y2 - y1)]);
      }
    }
    const merged = [];
    for (const r of rects) {
      const m = merged[merged.length - 1];
      if (m && Math.abs(m[1] + m[3] / 2 - (r[1] + r[3] / 2)) < m[3] * 0.4 && r[0] - (m[0] + m[2]) < m[3] && r[0] >= m[0] - 1) {
        const top = Math.min(m[1], r[1]), bottom = Math.max(m[1] + m[3], r[1] + r[3]);
        m[2] = Math.max(m[0] + m[2], r[0] + r[2]) - m[0]; m[1] = top; m[3] = bottom - top;
      } else merged.push([...r]);
    }
    if (merged.length) out.push({ page: p.index, rects: merged, text: words.join(' ').replace(/\s+/g, ' ').trim() });
  }
  return out;
}

export function markSelection(type, color) {
  const tab = ctx.tab();
  if (tab.readOnly) return toast('This PDF does not allow editing.');
  const found = selectionRects(tab.viewer);
  const made = found.map((f) => addAnnot({ type, ...f, ...tools.settings[type], ...(color ? { color } : {}) }, { record: false }));
  if (made.length) tab.record();
  getSelection().removeAllRanges();
  return made;
}
