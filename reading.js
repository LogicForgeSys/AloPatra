// Search, read aloud, presentation, auto-scroll, reading ruler
import { $, h, icon, iconButton, toast } from './ui.js';

let ctx;
export const initReading = (c) => { ctx = c; };

/* ---------- search ---------- */
export const search = { query: '', matchCase: false, whole: false, matches: [], index: -1, token: 0 };

async function pageText(viewer, i) {
  const content = await viewer.textContent(i);
  const parts = [], starts = [];
  let text = '';
  // Same filtering as the text layer, so item numbers line up with textDivs
  for (const item of content.items) {
    if (item.str === undefined) continue;
    starts.push(text.length);
    parts.push(item.str);
    text += item.str + (item.hasEOL ? ' ' : '');
  }
  return { text, parts, starts };
}

export function openFind() {
  const tab = ctx.tab();
  if (!tab) return;
  const bar = $('#findbar');
  if (!bar.hidden) { bar.querySelector('input').select(); return; }
  const input = h('input', { type: 'search', placeholder: 'Find in document', value: search.query, 'aria-label': 'Find in document' });
  const count = h('span', { class: 'find-count' });
  const toggle = (key, label, title) => {
    const b = h('button', { class: 'chip' + (search[key] ? ' on' : ''), title, onclick: () => { search[key] = !search[key]; b.classList.toggle('on'); run(); } }, label);
    return b;
  };
  let timer;
  const run = () => runSearch(input.value);
  input.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(run, 220); });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); input.value === search.query ? step(e.shiftKey ? -1 : 1) : run(); }
    if (e.key === 'Escape') { e.stopPropagation(); closeFind(); }
  });
  bar.replaceChildren(input, count, toggle('matchCase', 'Aa', 'Match case'), toggle('whole', 'Word', 'Whole words only'),
    iconButton('chevron-up', 'Previous match (Shift+Enter)', () => step(-1)), iconButton('chevron-down', 'Next match (Enter)', () => step(1)),
    iconButton('list', 'List all matches', () => ctx.showSidebar('search')), iconButton('x', 'Close', closeFind));
  bar.hidden = false;
  input.focus();
  if (search.query) run();
}

export function closeFind() {
  document.activeElement?.blur();
  $('#findbar').hidden = true;
  search.token++;
  search.matches = [];
  search.index = -1;
  paintAll();
  ctx.searchChanged();
}

export async function runSearch(query) {
  const tab = ctx.tab();
  const token = ++search.token;
  search.query = query;
  search.matches = [];
  search.index = -1;
  paintAll();
  updateCount(!!query);
  if (query.trim()) {
    const esc = query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
    const re = new RegExp(search.whole ? `(?<![\\p{L}\\p{N}_])${esc}(?![\\p{L}\\p{N}_])` : esc, search.matchCase ? 'gu' : 'giu');
    for (let i = 0; i < tab.viewer.pages.length; i++) {
      const { text } = await pageText(tab.viewer, i);
      if (token !== search.token) return;
      for (const m of text.matchAll(re)) {
        search.matches.push({ page: i, start: m.index, end: m.index + m[0].length, before: text.slice(Math.max(0, m.index - 36), m.index), hit: m[0], after: text.slice(m.index + m[0].length, m.index + m[0].length + 48) });
      }
      if (search.matches.length > 5000) break;
    }
    if (search.matches.length) {
      const from = search.matches.findIndex((m) => m.page >= tab.viewer.page);
      await go(from < 0 ? 0 : from);
    }
  }
  paintAll();
  updateCount(false);
  ctx.searchChanged();
}

function updateCount(running) {
  const el = $('.find-count');
  if (!el) return;
  el.textContent = running ? 'Searching…' : !search.query ? '' : search.matches.length ? `${search.index + 1} of ${search.matches.length}` : 'No matches';
}

export function step(d) {
  if (search.matches.length) go((search.index + d + search.matches.length) % search.matches.length);
}

export async function go(i) {
  search.index = i;
  const m = search.matches[i];
  const viewer = ctx.tab().viewer;
  const p = viewer.pages[m.page];
  if (viewer.page !== m.page || viewer.mode === 'single') viewer.goTo(m.page, { record: false });
  await viewer.render(p);
  paintAll();
  p.el.querySelector('.hit.current')?.scrollIntoView({ block: 'center', inline: 'nearest' });
  updateCount(false);
}

function paintAll() {
  const viewer = ctx.tab()?.viewer;
  if (viewer) for (const p of viewer.pages) paintPage(viewer, p);
}

export async function paintPage(viewer, p) {
  const layer = p.el?.querySelector('.search-layer');
  if (!layer) return;
  const list = search.matches.map((m, i) => [m, i]).filter(([m]) => m.page === p.index);
  if (!list.length || !p.textDivs) return layer.replaceChildren();
  const { parts, starts } = await pageText(viewer, p.index);
  const nodes = [];
  const base = p.el.getBoundingClientRect();
  for (const [m, i] of list) {
    for (let k = 0; k < parts.length; k++) {
      const s = starts[k], e = s + parts[k].length;
      if (e <= m.start || s >= m.end) continue;
      const node = p.textDivs[k]?.firstChild;
      if (!node || node.nodeType !== 3) continue;
      const range = document.createRange();
      range.setStart(node, Math.max(0, m.start - s));
      range.setEnd(node, Math.min(node.length, m.end - s));
      for (const r of range.getClientRects()) {
        nodes.push(h('div', { class: 'hit' + (i === search.index ? ' current' : ''), style: `left:${(r.left - base.left) / base.width * 100}%;top:${(r.top - base.top) / base.height * 100}%;width:${r.width / base.width * 100}%;height:${r.height / base.height * 100}%` }));
      }
    }
  }
  layer.replaceChildren(...nodes);
}

/* ---------- read aloud ---------- */
const tts = { list: [], i: 0, page: 0, playing: false, rate: 1, voice: '', run: 0 };

export async function readAloud(text) {
  if (!window.speechSynthesis) return toast(`Speech is not available on this ${window.host.device || 'computer'}.`);
  const tab = ctx.tab();
  stopSpeech();
  tts.tab = tab;
  if (text) { tts.page = -1; tts.list = sentences(text); }
  else {
    tts.page = tab.viewer.page;
    if (!(await loadSpeechPage())) return toast('No readable text from this page onwards. For scans, run “Recognise text (OCR)” first.');
  }
  tts.i = 0;
  tts.playing = true;
  renderPlayer();
  speak();
}

const sentences = (t) => (t.replace(/\s+/g, ' ').match(/[^.!?।]+[.!?।]*["')\]]*\s*/g) || []).map((s) => s.trim()).filter(Boolean);

async function loadSpeechPage() {
  const viewer = tts.tab.viewer;
  for (; tts.page < viewer.pages.length; tts.page++) {
    tts.list = sentences((await pageText(viewer, tts.page)).text);
    if (tts.list.length) { viewer.goTo(tts.page, { record: false }); return true; }
  }
  return false;
}

function speak() {
  const run = ++tts.run;
  speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(tts.list[tts.i]);
  u.rate = tts.rate;
  const v = speechSynthesis.getVoices().find((x) => x.name === tts.voice);
  if (v) u.voice = v;
  u.onend = async () => {
    if (run !== tts.run || !tts.playing) return;
    if (++tts.i >= tts.list.length) {
      if (tts.page < 0) return stopSpeech();
      tts.page++;
      tts.i = 0;
      if (!(await loadSpeechPage()) || run !== tts.run) return stopSpeech();
    }
    renderPlayer();
    speak();
  };
  speechSynthesis.speak(u);
}

function renderPlayer() {
  const box = $('#player');
  const voices = speechSynthesis.getVoices();
  const rate = h('select', { title: 'Speed', onchange: (e) => { tts.rate = +e.target.value; if (tts.playing) speak(); } }, [0.75, 1, 1.25, 1.5, 1.75, 2].map((r) => h('option', { value: r }, r + '×')));
  rate.value = tts.rate;
  const voice = h('select', { title: 'Voice', class: 'voice', onchange: (e) => { tts.voice = e.target.value; if (tts.playing) speak(); } },
    h('option', { value: '' }, 'Default voice'), voices.map((v) => h('option', { value: v.name }, v.name)));
  voice.value = tts.voice;
  const jump = (d) => { tts.i = Math.max(0, Math.min(tts.list.length - 1, tts.i + d)); renderPlayer(); if (tts.playing) speak(); };
  box.replaceChildren(
    iconButton('skip-back', 'Previous sentence', () => jump(-1)),
    iconButton(tts.playing ? 'pause' : 'play', tts.playing ? 'Pause' : 'Play', () => {
      tts.playing = !tts.playing;
      if (tts.playing) speak(); else { tts.run++; speechSynthesis.cancel(); }
      renderPlayer();
    }),
    iconButton('skip-forward', 'Next sentence', () => jump(1)),
    h('p', {}, tts.list[tts.i] || ''), rate, voice, iconButton('x', 'Stop reading', stopSpeech));
  box.hidden = false;
}

export function stopSpeech() {
  tts.run++;
  tts.playing = false;
  window.speechSynthesis?.cancel();
  $('#player').hidden = true;
}

/* ---------- auto scroll ---------- */
const auto = { on: false, speed: 40, raf: 0 };
export function toggleAutoScroll() {
  if (auto.on) return stopAutoScroll();
  const viewer = ctx.tab()?.viewer;
  if (!viewer) return;
  if (viewer.mode === 'single') viewer.setMode('continuous');
  auto.on = true;
  let last = performance.now(), carry = 0;
  const tick = (now) => {
    if (!auto.on || ctx.tab()?.viewer !== viewer) return stopAutoScroll();
    carry += auto.speed * Math.min(100, now - last) / 1000;
    last = now;
    const px = Math.floor(carry);
    if (px) { viewer.el.scrollTop += px; carry -= px; }
    auto.raf = requestAnimationFrame(tick);
  };
  auto.raf = requestAnimationFrame(tick);
  toast(window.host.android ? 'Auto-scroll on. Touch the page to stop.' : 'Auto-scroll on. Up and Down arrows change speed, Esc stops.');
}
export function stopAutoScroll() { auto.on = false; cancelAnimationFrame(auto.raf); }
export const autoScrolling = () => auto.on;
export const autoSpeed = (d) => { auto.speed = Math.max(10, Math.min(300, auto.speed + d)); };

/* ---------- reading ruler ---------- */
export function toggleRuler() {
  const r = $('#ruler');
  r.hidden = !r.hidden;
  if (!r.hidden) r.style.top = '40%';
}
addEventListener('pointermove', (e) => {
  const r = $('#ruler');
  if (!r || r.hidden) return;
  r.style.top = e.clientY - $('#stage').getBoundingClientRect().top - 18 + 'px';
});

/* ---------- presentation ---------- */
let show = null;
export async function startPresentation() {
  const tab = ctx.tab();
  if (!tab || show) return;
  const canvas = h('canvas');
  const dot = h('div', { class: 'laser', hidden: true });
  const num = h('div', { class: 'show-num' });
  const veil = h('div', { class: 'present' }, canvas, dot, num);
  show = { veil, page: tab.viewer.page, task: null, laser: false };
  const draw = async () => {
    const p = tab.viewer.pages[show.page];
    const rotation = (p.proxy.rotate + tab.viewer.rotation) % 360;
    const base = p.proxy.getViewport({ scale: 1, rotation });
    const scale = Math.min(innerWidth / base.width, innerHeight / base.height) * devicePixelRatio;
    const viewport = p.proxy.getViewport({ scale, rotation });
    show.task?.cancel();
    canvas.width = viewport.width; canvas.height = viewport.height;
    canvas.style.width = viewport.width / devicePixelRatio + 'px';
    num.textContent = `${show.page + 1} / ${tab.viewer.pages.length}`;
    show.task = p.proxy.render({ canvasContext: canvas.getContext('2d'), viewport });
    await show.task.promise.catch(() => {});
  };
  const turn = (d) => { const n = Math.max(0, Math.min(tab.viewer.pages.length - 1, show.page + d)); if (n !== show.page) { show.page = n; draw(); } };
  const end = () => {
    if (!show) return;
    removeEventListener('keydown', key, true);
    removeEventListener('resize', draw);
    const page = show.page;
    show = null;
    veil.remove();
    window.host.fullscreen(false);
    setTimeout(() => tab.viewer.goTo(page, { record: false }), 250);
  };
  const key = (e) => {
    e.preventDefault(); e.stopPropagation();
    if (e.key === 'Escape') end();
    else if (['ArrowRight', 'ArrowDown', 'PageDown', ' ', 'Enter'].includes(e.key)) turn(1);
    else if (['ArrowLeft', 'ArrowUp', 'PageUp', 'Backspace'].includes(e.key)) turn(-1);
    else if (e.key === 'Home') turn(-1e9);
    else if (e.key === 'End') turn(1e9);
    else if (e.key.toLowerCase() === 'l') { show.laser = !show.laser; dot.hidden = !show.laser; veil.classList.toggle('pointing', show.laser); }
  };
  veil.addEventListener('click', (e) => turn(window.host.android && e.clientX < innerWidth / 3 ? -1 : 1));
  veil.addEventListener('contextmenu', (e) => { e.preventDefault(); turn(-1); });
  veil.addEventListener('pointermove', (e) => { dot.style.left = e.clientX + 'px'; dot.style.top = e.clientY + 'px'; });
  addEventListener('keydown', key, true);
  addEventListener('resize', draw);
  document.body.append(veil);
  window.host.fullscreen(true);
  toast(window.host.ipad ? 'Tap to go forward, tap the left side to go back. Tap the cross to exit.' : window.host.android ? 'Tap to go forward, tap the left side to go back. Back exits.' : 'Click or arrow keys to move, L for laser pointer, Esc to exit.');
  draw();
}
