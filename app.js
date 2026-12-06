import { $, $$, h, icon, iconButton, hydrateIcons, toast, menu, closeMenu, dialog, confirmDialog } from './ui.js';
import { Viewer, loadPdf, pdfjs } from './viewer.js';
import { tools, INKS, STAMPS, MARKUP, initAnnots, selected, select, removeAnnot, editNote, markSelection, selectionRects, hitTest, toBase, addAnnot, uid } from './annots.js';
import * as ops from './pdfops.js';
import * as reading from './reading.js';
import * as feat from './features.js';

const state = { tabs: [], active: null, store: {} };
const current = () => state.active;
const settings = () => state.store.settings;

/* ================= persistence ================= */
let saveTimer;
function saveStore() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => window.host.storeSet(state.store), 300);
}
function persistDoc(tab) {
  if (!tab.path) return;
  state.store.docs[tab.path] = { page: tab.viewer.page, bookmarks: tab.bookmarks, mode: tab.viewer.mode, fit: tab.viewer.fit, scale: tab.viewer.scale };
  const r = state.store.recent.find((x) => x.path === tab.path);
  if (r) { r.page = tab.viewer.page; r.pages = tab.doc.numPages; }
  saveStore();
}
function persistSession() {
  state.store.session = state.tabs.map((t) => t.path).filter(Boolean);
  saveStore();
}

/* ================= tab model ================= */
class Tab {
  constructor(props) {
    Object.assign(this, { id: uid(), annots: [], bookmarks: [], password: '', history: [], hIndex: -1, formsDirty: false, formsTouched: false, extraDirty: false }, props);
  }
  get dirty() { return !this.readOnly && (this.history[this.hIndex] !== this.saved || this.formsDirty || this.extraDirty); }
  snapshot() { return { bytes: this.bytes, annots: structuredClone(this.annots) }; }
  resetHistory() { this.history = [this.snapshot()]; this.hIndex = 0; this.saved = null; }
  record() {
    this.history = this.history.slice(0, this.hIndex + 1);
    this.history.push(this.snapshot());
    if (this.history.length > 40) this.history.shift();
    this.hIndex = this.history.length - 1;
    this.changed();
  }
  touch() { this.extraDirty = true; this.changed(); }
  changed() { renderTabs(); updateToolbar(); updateSpine(); if (sidebarTab === 'notes') renderSidebar(); }
  async reload(bytes) {
    const old = this.doc;
    this.doc = await loadPdf(bytes);
    await this.viewer.setDocument(this.doc);
    this.formsTouched = this.formsDirty = false;
    old?.destroy();
    thumbCache.delete(this.id);
    outlineCache.delete(this.id);
    if (current() === this) { renderSidebar(); updateToolbar(); updateSpine(); }
  }
  async restore(index) {
    const snap = this.history[index];
    if (!snap) return;
    this.hIndex = index;
    this.annots = structuredClone(snap.annots);
    select(null);
    if (snap.bytes !== this.bytes) { this.bytes = snap.bytes; await this.reload(snap.bytes); }
    else this.viewer.redrawAnnots();
    this.changed();
  }
  undo() { if (this.hIndex > 0) return this.restore(this.hIndex - 1); }
  redo() { if (this.hIndex < this.history.length - 1) return this.restore(this.hIndex + 1); }
  async replace(bytes, annots) {
    this.bytes = bytes;
    this.annots = annots;
    await this.reload(bytes);
    this.record();
  }
  async bakeForms() {
    if (!this.formsTouched) return;
    const old = this.bytes, baked = await this.doc.saveDocument();
    for (const s of this.history) if (s.bytes === old) s.bytes = baked;
    this.bytes = baked;
    this.extraDirty = true;
    await this.reload(baked);
  }
  viewports() { return this.viewer.pages.map((p) => p.proxy.getViewport({ scale: 1 })); }
  async export({ plain = false, flatten = false, skipRedact = false } = {}) {
    let bytes = this.formsTouched ? await this.doc.saveDocument() : this.bytes;
    if (this.readOnly) return bytes;
    const annots = skipRedact ? this.annots.filter((a) => a.type !== 'redact') : this.annots;
    if (annots.length) bytes = await ops.writeAnnots(bytes, annots, this.viewports(), { flatten });
    if (!plain && this.password) bytes = await ops.encrypt(bytes, this.password);
    return bytes;
  }
  async flattenOwn() {
    if (!this.annots.length) return;
    await this.bakeForms();
    await this.replace(await ops.writeAnnots(this.bytes, this.annots.filter((a) => a.type !== 'redact'), this.viewports(), { flatten: true }), []);
  }
}

/* ================= open / save / close ================= */
const fileName = (p) => p.split(/[\\/]/).pop();
const opening = new Set();

async function askPassword(name, wrong) {
  const r = await dialog({ title: wrong ? 'Wrong password, try again' : 'Password needed', message: `${name} is protected.`, fields: [{ name: 'pw', label: 'Password', type: 'password' }], actions: [{ id: 'ok', label: 'Open', primary: true }] });
  return r?.pw;
}

async function openPath(path) {
  const existing = state.tabs.find((t) => t.path === path);
  if (existing) return activate(existing);
  if (opening.has(path)) return;
  opening.add(path);
  try {
    let bytes = await window.host.readFile(path);
    let password = '', doc;
    for (;;) {
      try { doc = await loadPdf(bytes, password || undefined); break; }
      catch (e) {
        if (e?.name !== 'PasswordException') throw e;
        password = await askPassword(fileName(path), e.code === 2);
        if (password === undefined) return;
      }
    }
    const perms = await doc.getPermissions();
    const allowed = (flag) => !perms || perms.includes(pdfjs.PermissionFlag[flag]);
    const tab = new Tab({ path, name: fileName(path), password, readOnly: !allowed('MODIFY_CONTENTS'), noPrint: !allowed('PRINT'), noCopy: !allowed('COPY') });
    if (!tab.readOnly) {
      try {
        let clean = bytes;
        if (perms || password) clean = await ops.decrypt(bytes, password);
        const found = await ops.readAnnots(clean);
        tab.annots = found.annots;
        if (found.bytes !== bytes) { await doc.destroy(); doc = await loadPdf(found.bytes); bytes = found.bytes; }
      } catch (e) {
        console.error(e);
        tab.readOnly = true;
      }
    }
    tab.bytes = bytes;
    tab.doc = doc;
    const saved = state.store.docs[path] || {};
    tab.bookmarks = saved.bookmarks || [];
    tab.viewer = new Viewer(tab, {
      defaultMode: saved.mode || settings().mode, defaultFit: 'fit' in saved ? saved.fit : settings().fit,
      onState: () => { if (current() === tab) { updateToolbar(); updateSpine(); updateSidebarCurrent(); clearTimeout(tab.timer); tab.timer = setTimeout(() => persistDoc(tab), 600); } },
      onForm: () => { tab.formsDirty = tab.formsTouched = true; renderTabs(); updateToolbar(); },
      onRendered: (p) => reading.paintPage(tab.viewer, p),
    });
    if (saved.scale && !tab.viewer.fit) tab.viewer.scale = saved.scale;
    state.tabs.push(tab);
    $('#views').append(tab.viewer.el);
    activate(tab);
    await tab.viewer.setDocument(doc);
    tab.resetHistory();
    tab.saved = tab.history[0];
    if (tab.viewer.fit) { tab.viewer.scale = 0; tab.viewer.applyFit(); }
    tab.viewer.goTo(saved.page || 0, { record: false });
    remember(tab);
    persistSession();
    tab.changed();
    renderSidebar();
    if (tab.readOnly) toast('This PDF restricts editing, so markup tools are off.');
  } catch (e) {
    console.error(e);
    toast(`Could not open ${fileName(path)}. The file may be damaged, moved, or not a PDF.`, { kind: 'error', ms: 7000 });
  } finally { opening.delete(path); }
}

async function openDialog() {
  for (const p of await window.host.openDialog()) await openPath(p);
}

async function remember(tab) {
  const recent = state.store.recent;
  const old = recent.find((r) => r.path === tab.path);
  const entry = { path: tab.path, name: tab.name, pages: tab.doc.numPages, page: tab.viewer.page, opened: Date.now(), pinned: old?.pinned || false, thumb: old?.thumb };
  if (old) recent.splice(recent.indexOf(old), 1);
  recent.unshift(entry);
  const extra = recent.filter((r) => !r.pinned).slice(30);
  for (const r of extra) recent.splice(recent.indexOf(r), 1);
  try {
    if (!tab.password) {
      const page = await tab.doc.getPage(1);
      const vp = page.getViewport({ scale: 1 });
      const viewport = page.getViewport({ scale: 300 / vp.width });
      const c = h('canvas', { width: 300, height: Math.min(420, Math.round(viewport.height)) });
      await page.render({ canvasContext: c.getContext('2d'), viewport }).promise;
      entry.thumb = c.toDataURL('image/jpeg', 0.75);
    } else delete entry.thumb;
  } catch { /* thumbnail is optional */ }
  saveStore();
}

async function save(tab = current(), as = false) {
  if (!tab) return false;
  if (tab.readOnly) { toast('This PDF does not allow editing.'); return false; }
  if (tab.annots.some((a) => a.type === 'redact')) {
    const r = await dialog({ title: 'Redaction marks are not applied', message: 'The marked content is still in the document. Apply redactions to actually remove it.', actions: [{ id: 'anyway', label: 'Save without removing' }, { id: 'apply', label: 'Apply redactions', primary: true }] });
    if (!r) return false;
    if (r.action === 'apply') { await feat.applyRedactions(); return false; }
  }
  let path = tab.path;
  if (as || !path) path = await window.host.saveDialog({ defaultPath: path || tab.name });
  if (!path) return false;
  try {
    const snap = tab.history[tab.hIndex];
    await window.host.writeFile(path, await tab.export());
    tab.path = path;
    tab.name = fileName(path);
    tab.saved = snap;
    tab.formsDirty = tab.extraDirty = false;
    remember(tab);
    persistDoc(tab);
    persistSession();
    tab.changed();
    toast('Saved ' + tab.name);
    return true;
  } catch (e) {
    console.error(e);
    // Files received from other Android apps are often read-only: offer a new location instead
    if (window.host.android && !as) { toast('This file is read-only here. Choose where to save a copy.'); return save(tab, true); }
    toast('Could not save. Close the file in other programs, or use “Save as”.', { kind: 'error', ms: 7000 });
    return false;
  }
}

async function confirmLeave(tab) {
  if (!tab.dirty) return true;
  activate(tab);
  const r = await dialog({ title: 'Save changes?', message: `${tab.name} has unsaved changes.`, actions: [{ id: 'discard', label: 'Discard', danger: true }, { id: 'save', label: 'Save', primary: true }] });
  if (!r) return false;
  return r.action === 'discard' || save(tab);
}

async function closeTab(tab = current()) {
  if (!tab || !await confirmLeave(tab)) return;
  persistDoc(tab);
  if (current() === tab) { reading.stopSpeech(); reading.stopAutoScroll(); reading.closeFind(); }
  const i = state.tabs.indexOf(tab);
  state.tabs.splice(i, 1);
  tab.viewer.destroy();
  tab.doc.destroy();
  thumbCache.delete(tab.id);
  persistSession();
  if (current() === tab) activate(state.tabs[Math.min(i, state.tabs.length - 1)] || null);
  else renderTabs();
}

function activate(tab) {
  if (state.active !== tab) {
    reading.stopSpeech();
    reading.stopAutoScroll();
    if (!$('#findbar').hidden) reading.closeFind();
    hideSelectionBar();
    select(null);
  }
  state.active = tab;
  for (const t of state.tabs) t.viewer.el.hidden = t !== tab;
  document.body.classList.toggle('at-home', !tab);
  if (!tab) renderHome();
  renderTabs();
  updateToolbar();
  renderSidebar();
  updateSpine();
}

function renderTabs() {
  $('#btn-home').classList.toggle('on', !current());
  $('#tabs').replaceChildren(...state.tabs.map((t) => {
    const el = h('div', {
      class: 'tab' + (t === current() ? ' on' : ''), role: 'tab', tabindex: '0', title: t.path || t.name, 'aria-selected': String(t === current()),
      onclick: () => activate(t),
      onkeydown: (e) => { if (e.key === 'Enter') activate(t); },
      onauxclick: (e) => { if (e.button === 1) closeTab(t); },
      oncontextmenu: (e) => {
        e.preventDefault();
        menu({ x: e.clientX, y: e.clientY }, [
          { label: 'Close', icon: 'x', onClick: () => closeTab(t) },
          { label: 'Close others', onClick: async () => { for (const o of [...state.tabs]) if (o !== t) await closeTab(o); } },
          { label: window.host.revealLabel || 'Show in folder', icon: 'folder-open', disabled: !t.path, onClick: () => window.host.reveal(t.path) },
          ...(window.host.android ? [] : [{ label: 'Copy file path', icon: 'copy', disabled: !t.path, onClick: () => window.host.copyText(t.path) }]),
        ]);
      },
    });
    el.append(h('span', { class: 'tab-name' }, t.name.replace(/\.pdf$/i, '')), t.dirty ? h('i', { class: 'dot', title: 'Unsaved changes' }) : '',
      iconButton('x', 'Close tab (Ctrl+W)', (e) => { e.stopPropagation(); closeTab(t); }, 'tab-x'));
    return el;
  }));
  $('.tab.on')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

/* ================= commands ================= */
const v = () => current()?.viewer;
const COMMANDS = [
  ['open', 'Open file', 'folder-open', 'Ctrl+O', openDialog],
  ['save', 'Save', 'save', 'Ctrl+S', () => save()],
  ['saveas', 'Save as', 'download', 'Ctrl+Shift+S', () => save(current(), true)],
  ['print', 'Print', 'printer', 'Ctrl+P', feat.print],
  ['find', 'Find in document', 'search', 'Ctrl+F', reading.openFind],
  '-Pages',
  ['organise', 'Organise pages (reorder, delete, insert, extract)', 'layout-grid', '', feat.organise],
  ['merge', 'Merge PDFs', 'merge', '', feat.mergeFiles],
  ['split', 'Split document', 'scissors', '', feat.splitDocument],
  ['rotl', 'Rotate this page left', 'rotate-ccw', '', () => feat.rotatePages(270)],
  ['rotr', 'Rotate this page right', 'rotate-cw', '', () => feat.rotatePages(90)],
  ['crop', 'Crop pages', 'crop', '', feat.startCrop],
  ['numbers', 'Header, footer and page numbers', 'hash', '', feat.pageNumbers],
  ['watermark', 'Add watermark', 'droplet', '', feat.watermark],
  '-Document',
  ['ocr', 'Recognise text in scans (OCR)', 'scan-text', '', feat.ocr],
  ['sign', 'Sign document', 'signature', '', () => setTool('signature')],
  ['redact', 'Apply redactions', 'shield-ban', '', feat.applyRedactions],
  ['protect', 'Password protection', 'lock', '', feat.protect],
  ['compress', 'Reduce file size', 'package-minus', '', feat.compress],
  ['flatten', 'Flatten markup and forms', 'square-stack', '', feat.flattenAll],
  ['props', 'Document properties', 'info', 'Ctrl+D', feat.properties],
  '-Export and create',
  ['images', 'Export pages as images', 'images', '', feat.exportImages],
  ['text', 'Export text', 'file-text', '', () => current()?.noCopy ? toast('This PDF does not allow copying text.') : feat.exportText()],
  ['notes', 'Export highlights and notes', 'message-square-text', '', feat.exportNotes],
  ['fromimages', 'Create PDF from images', 'image', '', feat.createFromImages],
  ['blank', 'New blank PDF', 'file-plus', '', feat.newBlank],
  '-Reading',
  ['bookmark', 'Bookmark this page', 'bookmark', 'Ctrl+B', toggleBookmark],
  ['aloud', 'Read aloud', 'volume-2', '', () => current() && reading.readAloud()],
  ['autoscroll', 'Auto-scroll', 'arrow-down-to-line', '', reading.toggleAutoScroll],
  ['ruler', 'Reading ruler', 'rectangle-horizontal', '', reading.toggleRuler],
  ['focus', 'Focus mode', 'focus', 'F8', toggleFocus],
  ['present', 'Presentation', 'presentation', 'F5', reading.startPresentation],
  ['full', 'Full screen', 'maximize', 'F11', () => window.host.fullscreen(!isFull)],
  ['rotview', 'Rotate view', 'rotate-cw', '', () => v()?.rotate(90)],
  '-Application',
  ['theme', 'Change theme', 'sun', '', () => themeMenu($('#btn-command'))],
  ['settings', 'Settings', 'settings', 'Ctrl+,', openSettings],
  ['shortcuts', 'Keyboard shortcuts', 'keyboard', '', showShortcuts],
];
const command = (id) => COMMANDS.find((c) => c[0] === id);

async function share() {
  const tab = current();
  if (!tab) return toast('Open a document first.');
  if (tab.annots.some((a) => a.type === 'redact') && !await confirmDialog('Redaction marks are not applied', 'The marked content is still in the file you are about to share.', 'Share anyway', true)) return;
  try { await window.host.share(tab.name, await tab.export()); }
  catch (e) { console.error(e); toast('Could not prepare the file for sharing.', { kind: 'error' }); }
}

function toolsMenu(anchor) {
  menu(anchor, COMMANDS.slice(COMMANDS.indexOf('-Pages')).map((c) => typeof c === 'string' ? { heading: c.slice(1) } : { label: c[1].replace(/ \(.*/, ''), icon: c[2], hint: c[3], onClick: c[4] }));
}

function openPalette() {
  if ($('.palette')) return;
  closeMenu();
  const input = h('input', { placeholder: 'Type a command or a page number', 'aria-label': 'Command' });
  const list = h('div', { class: 'palette-list', role: 'listbox' });
  const veil = h('div', { class: 'veil top', onpointerdown: (e) => { if (e.target === veil) veil.remove(); } }, h('div', { class: 'palette' }, input, list));
  let shown = [], at = 0;
  const run = (c) => { veil.remove(); c[4](); };
  const draw = () => {
    const q = input.value.toLowerCase().trim();
    shown = COMMANDS.filter((c) => typeof c !== 'string' && q.split(/\s+/).every((w) => c[1].toLowerCase().includes(w)));
    if (/^\d+$/.test(q) && v()) shown = [['goto', `Go to page ${q}`, 'arrow-right', '', () => v().goTo(+q - 1)]];
    at = Math.min(at, Math.max(0, shown.length - 1));
    list.replaceChildren(...shown.map((c, i) => h('button', { class: i === at ? 'on' : '', role: 'option', html: `${icon(c[2], 16)}<span>${c[1]}</span><small>${c[3]}</small>`, onclick: () => run(c) })));
    if (!shown.length) list.append(h('p', {}, 'No matching command.'));
    $('.on', list)?.scrollIntoView({ block: 'nearest' });
  };
  input.addEventListener('input', () => { at = 0; draw(); });
  input.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Escape') veil.remove();
    else if (e.key === 'ArrowDown') { at = (at + 1) % Math.max(1, shown.length); draw(); e.preventDefault(); }
    else if (e.key === 'ArrowUp') { at = (at - 1 + shown.length) % Math.max(1, shown.length); draw(); e.preventDefault(); }
    else if (e.key === 'Enter' && shown[at]) run(shown[at]);
  });
  $('#modal-root').append(veil);
  draw();
  input.focus();
}

/* ================= toolbar ================= */
const bar = {};
const layoutMenu = (anchor) => v() && menu(anchor, [['continuous', 'Continuous scroll', 'rows-3'], ['single', 'Single page', 'file'], ['spread', 'Two pages', 'columns-2'], ['book', 'Book (cover alone)', 'book-open']]
  .map(([id, label, ic]) => ({ label, icon: ic, checked: v().mode === id, onClick: () => v().setMode(id) })));
function buildToolbar() {
  const sep = () => h('span', { class: 'sep' });
  const btn = (key, ic, title, fn, cls) => (bar[key] = iconButton(ic, title, fn, cls || 'tbtn'));
  bar.page = h('input', { class: 'page-input', 'aria-label': 'Page number', inputmode: 'numeric', onchange: (e) => { v().goTo((parseInt(e.target.value, 10) || 1) - 1); e.target.blur(); }, onfocus: (e) => e.target.select() });
  bar.total = h('span', { class: 'page-total' });
  bar.zoom = h('button', {
    class: 'tbtn zoom-label', title: 'Zoom options', onclick: (e) => menu(e.currentTarget, [
      { label: 'Fit width', icon: 'move-horizontal', hint: 'Ctrl+1', checked: v().fit === 'width', onClick: () => v().setFit('width') },
      { label: 'Fit page', icon: 'scan', hint: 'Ctrl+2', checked: v().fit === 'page', onClick: () => v().setFit('page') }, '-',
      ...[50, 75, 100, 125, 150, 200, 300, 400].map((z) => ({ label: z + '%', onClick: () => v().setScale(z / 100) })),
    ]),
  });
  $('#toolbar').replaceChildren(
    btn('side', 'panel-left', 'Sidebar (F4)', () => toggleSidebar()), sep(),
    btn('prev', 'chevron-up', 'Previous page', () => v().step(-1)), bar.page, bar.total, btn('next', 'chevron-down', 'Next page', () => v().step(1)),
    btn('back', 'arrow-left', 'Back (Alt+Left)', () => v().back(), 'tbtn opt'), btn('fwd', 'arrow-right', 'Forward (Alt+Right)', () => v().forward(), 'tbtn opt'), sep(),
    btn('zout', 'minus', 'Zoom out (Ctrl+-)', () => v().setScale(v().scale / 1.15)), bar.zoom, btn('zin', 'plus', 'Zoom in (Ctrl++)', () => v().setScale(v().scale * 1.15)), sep(),
    btn('mode', 'rows-3', 'Page layout', (e) => layoutMenu(e.currentTarget)),
    btn('paper', 'paint-bucket', 'Page colour', (e) => paperMenu(e.currentTarget)),
    h('span', { class: 'grow' }),
    btn('undo', 'undo-2', 'Undo (Ctrl+Z)', () => current().undo()), btn('redo', 'redo-2', 'Redo (Ctrl+Y)', () => current().redo()), sep(),
    btn('find', 'search', 'Find (Ctrl+F)', reading.openFind),
    btn('mark', 'bookmark', 'Bookmark this page (Ctrl+B)', toggleBookmark),
    btn('aloud', 'volume-2', 'Read aloud', () => reading.readAloud(), 'tbtn opt'),
    btn('present', 'presentation', 'Presentation (F5)', reading.startPresentation, 'tbtn opt'),
    btn('theme', 'sun', 'Theme', (e) => themeMenu(e.currentTarget)),
    btn('print', 'printer', 'Print (Ctrl+P)', feat.print), sep(),
    h('button', { class: 'btn quiet', id: 'btn-tools', html: icon('layout-grid', 16) + '<span>All tools</span>', onclick: (e) => toolsMenu(e.currentTarget) }),
    (bar.save = h('button', { class: 'btn primary', html: icon('save', 16) + '<span>Save</span>', title: 'Save (Ctrl+S)', onclick: () => save() })),
  );
}

function updateToolbar() {
  const tab = current();
  if (!tab?.viewer.pages.length) return;
  const view = tab.viewer;
  if (document.activeElement !== bar.page) bar.page.value = view.page + 1;
  bar.total.textContent = 'of ' + view.pages.length;
  bar.zoom.textContent = Math.round(view.scale * 100) + '%';
  bar.prev.disabled = view.page === 0;
  bar.next.disabled = view.page === view.pages.length - 1;
  bar.back.disabled = !view.history.length;
  bar.fwd.disabled = !view.future.length;
  bar.undo.disabled = tab.hIndex <= 0;
  bar.redo.disabled = tab.hIndex >= tab.history.length - 1;
  bar.save.disabled = !tab.dirty;
  bar.mark.classList.toggle('on', tab.bookmarks.some((b) => b.page === view.page));
  $('#dock').classList.toggle('locked', !!tab.readOnly);
}

/* ================= appearance ================= */
const THEMES = [['system', window.host.android ? 'Match system' : 'Match Windows'], ['light', 'Daylight'], ['dark', 'Lamp (dark)'], ['sepia', 'Sepia'], ['midnight', 'Midnight (black)']];
const CHROME = { light: ['#f6faf8', '#13271f'], dark: ['#161e1b', '#e5efeb'], sepia: ['#f1e8d6', '#3d3020'], midnight: ['#000000', '#d9dbe4'] };
const darkQuery = matchMedia('(prefers-color-scheme: dark)');
function applyTheme() {
  let t = settings().theme;
  if (t === 'system') t = darkQuery.matches ? 'dark' : 'light';
  document.documentElement.dataset.theme = t;
  window.host.overlay(...CHROME[t]);
  $('#views').dataset.paper = settings().paper;
}
darkQuery.addEventListener('change', applyTheme);
const themeMenu = (anchor) => menu(anchor, THEMES.map(([id, label]) => ({ label, checked: settings().theme === id, onClick: () => { settings().theme = id; applyTheme(); saveStore(); } })));
const paperMenu = (anchor) => menu(anchor, [['white', 'Original'], ['warm', 'Warm paper'], ['mint', 'Soft green'], ['night', 'Night (inverted)']]
  .map(([id, label]) => ({ label, checked: settings().paper === id, onClick: () => { settings().paper = id; applyTheme(); saveStore(); } })));

let isFull = false;
function toggleFocus() {
  document.body.classList.toggle('focus');
  if (document.body.classList.contains('focus')) toast(window.host.ipad ? 'Focus mode. Tap the cross at the top right to bring the tools back.' : window.host.android ? 'Focus mode. Use Back to bring the tools back.' : 'Focus mode. Press F8 or Esc to bring the tools back.');
}

async function openSettings() {
  const s = settings();
  const r = await dialog({
    title: 'Settings',
    fields: [
      { name: 'theme', label: 'Theme', type: 'select', value: s.theme, options: THEMES },
      { name: 'mode', label: 'Open documents as', type: 'select', value: s.mode, options: [['continuous', 'Continuous scroll'], ['single', 'Single page'], ['spread', 'Two pages'], ['book', 'Book']] },
      { name: 'fit', label: 'Default zoom', type: 'select', value: s.fit, options: [['width', 'Fit width'], ['page', 'Fit page']] },
      { name: 'author', label: 'Name on your comments', value: s.author },
      { name: 'restore', label: 'Reopen last session’s tabs on start', type: 'checkbox', value: s.restore },
    ],
    body: h('p', { class: 'dialog-msg' }, window.host.defaultAppNote || (window.host.android ? 'To make AloPatra your default: open a PDF from your file manager, choose AloPatra, then “Always”.' : 'To make AloPatra your default PDF app: Windows Settings, Apps, Default apps, search “.pdf”.')),
    actions: [{ id: 'clear', label: 'Clear recent files' }, { id: 'ok', label: 'Save settings', primary: true }],
  });
  if (!r) return;
  if (r.action === 'clear') { state.store.recent.forEach((x) => forget(x.path)); state.store.recent = []; state.store.docs = {}; saveStore(); if (!current()) renderHome(); return toast('Recent files cleared.'); }
  const { action, ...values } = r;
  Object.assign(s, values);
  applyTheme();
  saveStore();
}

function showShortcuts() {
  const rows = [['Open, save, print', 'Ctrl+O, Ctrl+S, Ctrl+P'], ['Command search', 'Ctrl+K'], ['Find', 'Ctrl+F'], ['Zoom', 'Ctrl and + / − / wheel'], ['Fit width, fit page', 'Ctrl+1, Ctrl+2'],
    ['Previous, next page', '← →'], ['First, last page', 'Home, End'], ['Back, forward', 'Alt+← →'], ['Next, previous tab', 'Ctrl+Tab, Ctrl+Shift+Tab'], ['Close tab', 'Ctrl+W'], ['Bookmark page', 'Ctrl+B'],
    ['Undo, redo', 'Ctrl+Z, Ctrl+Y'], ['Select, pan', 'V, G'], ['Highlight, underline, strike', 'H, U, S'], ['Pen, marker, eraser', 'P, M, E'], ['Text box, note', 'T, N'], ['Delete selected markup', 'Delete'],
    ['Sidebar, presentation', 'F4, F5'], ['Focus mode, full screen', 'F8, F11']];
  dialog({ title: 'Keyboard shortcuts', body: h('dl', { class: 'facts' }, rows.flatMap(([a, b]) => [h('dt', {}, a), h('dd', {}, b)])), actions: [{ id: 'ok', label: 'Done', primary: true }], cancel: false });
}

/* ================= markup dock ================= */
const DOCK = [
  ['select', 'mouse-pointer-2', 'Select (V)'], ['hand', 'hand', 'Pan (G)'], '|',
  ['highlight', 'highlighter', 'Highlight text (H)'], ['underline', 'underline', 'Underline (U)'], ['strikeout', 'strikethrough', 'Strike through (S)'], ['squiggly', 'spline', 'Squiggly underline'], '|',
  ['ink', 'pen-line', 'Pen (P)'], ['marker', 'pencil', 'Marker (M)'], ['eraser', 'eraser', 'Eraser (E)'], ['shapes', 'square', 'Shapes'], '|',
  ['text', 'type', 'Text box (T)'], ['note', 'sticky-note', 'Sticky note (N)'], ['signature', 'signature', 'Signature'], ['stamp', 'stamp', 'Stamp'], ['image', 'image', 'Insert image'], '|',
  ['whiteout', 'file', 'Whiteout (covers, does not remove)'], ['redact', 'shield-ban', 'Redact'], ['measure', 'ruler', 'Measure distance'], ['snapshot', 'camera', 'Snapshot to clipboard'],
];
const SHAPES = [['rect', 'Rectangle', 'square'], ['ellipse', 'Ellipse', 'circle'], ['line', 'Line', 'slash'], ['arrow', 'Arrow', 'move-up-right']];
let lastShape = 'rect';

function buildDock() {
  $('#dock').replaceChildren(...DOCK.map((d) => {
    if (d === '|') return h('span', { class: 'sep' });
    const [id, ic, title] = d;
    return h('button', {
      class: 'dbtn', 'data-tool': id, title, 'aria-label': title, html: icon(ic, 19) + '<i></i>',
      onclick: (e) => {
        if (id === 'shapes') return menu(e.currentTarget, SHAPES.map(([sid, label, sic]) => ({ label, icon: sic, onClick: () => setTool(sid) })));
        setTool(id);
      },
    });
  }));
  syncDock();
}

function syncDock() {
  const cur = tools.current;
  const isShape = SHAPES.some((s) => s[0] === cur);
  for (const b of $$('#dock .dbtn')) {
    const id = b.dataset.tool;
    const key = id === 'shapes' ? lastShape : id;
    const on = id === cur || (id === 'shapes' && isShape);
    b.classList.toggle('on', on);
    b.setAttribute('aria-pressed', String(on));
    if (id === 'shapes') b.innerHTML = icon(SHAPES.find((s) => s[0] === lastShape)[2], 19) + '<i></i>';
    b.querySelector('i').style.background = !['eraser', 'signature', 'whiteout', 'redact'].includes(id) && tools.settings[key]?.color || 'transparent';
  }
  $('#views').dataset.tool = cur;
}

function setTool(id) {
  const tab = current();
  if (tab?.readOnly && !['select', 'hand', 'snapshot'].includes(id)) return toast('This PDF does not allow editing.');
  if ((id === 'signature' || id === 'image') && !tools.place) {
    return id === 'signature' ? feat.signature() : feat.pickImage();
  }
  if (id !== 'signature' && id !== 'image') tools.place = null;
  // Applying a markup tool to text that is already selected
  if (MARKUP.includes(id) && tab && selectionRects(tab.viewer).length) { markSelection(id); hideSelectionBar(); return; }
  tools.current = id;
  if (SHAPES.some((s) => s[0] === id)) lastShape = id;
  select(null);
  syncDock();
  renderOptions();
}

function renderOptions() {
  const box = $('#tool-options');
  const id = tools.current, s = tools.settings[id];
  if (!s || id === 'eraser' || id === 'whiteout') { box.hidden = true; return; }
  const kids = [];
  const set = (k, val) => { s[k] = val; syncDock(); renderOptions(); };
  const slider = (label, key, min, max, step, show) => {
    const out = h('output', {}, show(s[key]));
    return h('label', {}, label, h('input', { type: 'range', min: String(min), max: String(max), step: String(step), value: String(s[key]), oninput: (e) => { s[key] = +e.target.value; out.textContent = show(s[key]); } }), out);
  };
  if (id === 'redact') kids.push(h('span', {}, 'Drag over content, then'), h('button', { class: 'btn primary', onclick: feat.applyRedactions }, 'Apply redactions'));
  else {
    kids.push(h('div', { class: 'swatches' }, INKS.map((c) => h('button', { class: 'swatch' + (s.color === c ? ' on' : ''), style: `--c:${c}`, title: c, 'aria-label': 'Colour ' + c, onclick: () => set('color', c) })),
      h('input', { type: 'color', value: s.color, title: 'Custom colour', onchange: (e) => set('color', e.target.value) })));
  }
  if ('width' in s) kids.push(slider('Thickness', 'width', 0.5, id === 'marker' ? 28 : 12, 0.5, (x) => x + ' pt'));
  if ('fontSize' in s) kids.push(slider('Size', 'fontSize', 7, 48, 1, (x) => x + ' pt'));
  if (['highlight', 'marker', 'ink', 'rect', 'ellipse'].includes(id)) kids.push(slider('Opacity', 'opacity', 0.15, 1, 0.05, (x) => Math.round(x * 100) + '%'));
  if ('fill' in s) kids.push(h('label', {}, h('input', { type: 'checkbox', checked: s.fill, onchange: (e) => s.fill = e.target.checked }), 'Filled'));
  if (id === 'stamp') {
    kids.push(h('select', { 'aria-label': 'Stamp', onchange: async (e) => {
      if (e.target.value !== '+') return set('label', e.target.value);
      const r = await dialog({ title: 'Custom stamp', fields: [{ name: 'label', label: 'Stamp text', value: '' }] });
      if (r?.label.trim()) set('label', r.label.trim().toUpperCase()); else renderOptions();
    } }, [...new Set([...STAMPS, s.label])].map((x) => h('option', { value: x, selected: x === s.label }, x)), h('option', { value: '+' }, 'Custom…')),
    h('label', {}, h('input', { type: 'checkbox', checked: s.date, onchange: (e) => s.date = e.target.checked }), 'Add date'));
  }
  if (id === 'measure') {
    kids.push(h('label', {}, '1 mm on paper =', h('input', { type: 'number', class: 'num', min: '0.001', step: 'any', value: String(s.perMm), onchange: (e) => s.perMm = +e.target.value || 1 }),
      h('input', { class: 'num', value: s.unit, 'aria-label': 'Unit', onchange: (e) => s.unit = e.target.value || 'mm' })));
  }
  box.replaceChildren(...kids);
  box.hidden = false;
}

/* ================= selection popup and context menu ================= */
let selBar = null;
function hideSelectionBar() { selBar?.remove(); selBar = null; }

function showSelectionBar(x, y) {
  hideSelectionBar();
  const tab = current();
  const found = selectionRects(tab.viewer);
  if (!found.length) return;
  const text = found.map((f) => f.text).join(' ');
  const done = () => { hideSelectionBar(); getSelection().removeAllRanges(); };
  const b = (ic, title, fn) => iconButton(ic, title, () => { fn(); hideSelectionBar(); });
  const kids = [];
  if (!tab.readOnly) {
    kids.push(...INKS.slice(0, 5).map((c) => h('button', { class: 'swatch', style: `--c:${c}`, title: 'Highlight', 'aria-label': 'Highlight in ' + c, onclick: () => { markSelection('highlight', c); done(); } })), h('span', { class: 'sep' }),
      b('underline', 'Underline', () => markSelection('underline')), b('strikethrough', 'Strike through', () => markSelection('strikeout')),
      b('message-square-text', 'Highlight and comment', () => { const made = markSelection('highlight'); if (made?.[0]) editNote(made[0]); }), h('span', { class: 'sep' }));
  }
  if (!tab.noCopy) kids.push(b('copy', 'Copy', () => { window.host.copyText(getSelection().toString()); toast('Copied.'); }));
  kids.push(b('search', 'Search the web', () => window.host.openExternal('https://www.google.com/search?q=' + encodeURIComponent(text.slice(0, 300)))),
    b('book-a', 'Define', () => window.host.openExternal('https://www.google.com/search?q=define+' + encodeURIComponent(text.slice(0, 100)))),
    b('languages', 'Translate (opens browser)', () => window.host.openExternal('https://translate.google.com/?sl=auto&tl=bn&op=translate&text=' + encodeURIComponent(text.slice(0, 1500)))),
    b('volume-2', 'Read aloud', () => reading.readAloud(text)));
  selBar = h('div', { class: 'selbar', onpointerdown: (e) => e.preventDefault() }, kids);
  document.body.append(selBar);
  const r = selBar.getBoundingClientRect();
  selBar.style.left = Math.max(8, Math.min(x - r.width / 2, innerWidth - r.width - 8)) + 'px';
  selBar.style.top = (y - r.height - 14 < 96 ? y + 18 : y - r.height - 14) + 'px';
}

function wireViews() {
  const views = $('#views');
  let down = null;
  views.addEventListener('pointerdown', (e) => {
    down = [e.clientX, e.clientY];
    reading.stopAutoScroll();
    if (!e.target.closest('.draw-layer')) select(null);
    const layer = e.target.closest('.textLayer');
    if (layer) layer.classList.add('selecting');
    if (tools.current === 'hand' && e.button === 0) {
      const el = v().el, sx = el.scrollLeft, sy = el.scrollTop, x = e.clientX, y = e.clientY;
      e.preventDefault();
      views.classList.add('grabbing');
      const move = (ev) => { el.scrollLeft = sx - (ev.clientX - x); el.scrollTop = sy - (ev.clientY - y); };
      addEventListener('pointermove', move);
      addEventListener('pointerup', () => { removeEventListener('pointermove', move); views.classList.remove('grabbing'); }, { once: true });
    }
  });
  addEventListener('pointerup', (e) => {
    $$('.textLayer.selecting').forEach((l) => l.classList.remove('selecting'));
    const tab = current();
    if (!tab || !down || e.button !== 0 || e.target.closest?.('.selbar, #dock, #tool-options, .menu, .veil')) return;
    const moved = Math.hypot(e.clientX - down[0], e.clientY - down[1]);
    const inView = e.target.closest?.('#views');
    down = null;
    setTimeout(() => {
      const has = !getSelection().isCollapsed && selectionRects(tab.viewer).length;
      if (has) {
        if (MARKUP.includes(tools.current)) markSelection(tools.current);
        else if (tools.current === 'select') showSelectionBar(e.clientX, e.clientY);
        return;
      }
      hideSelectionBar();
      // A plain click on highlighted text selects that markup
      if (inView && moved < 4 && tools.current === 'select' && !e.target.closest('.annot, a, input, textarea, select, .annotationLayer section')) {
        const page = e.target.closest('.page');
        const svg = page?.querySelector('.draw-layer');
        if (!svg) return;
        const hit = hitTest(tab.annots.filter((a) => a.page === +page.dataset.page && MARKUP.includes(a.type)), toBase(svg, e.clientX, e.clientY));
        if (hit) { select(hit.id); annotMenu(hit, e.clientX, e.clientY); }
      }
    });
  });
  views.addEventListener('contextmenu', (e) => {
    const tab = current(), page = e.target.closest('.page');
    if (!tab || !page || e.target.closest('textarea, input')) return;
    if (!window.host.android) { e.preventDefault(); hideSelectionBar(); }
    const index = +page.dataset.page;
    const svg = page.querySelector('.draw-layer');
    const pt = svg && toBase(svg, e.clientX, e.clientY);
    const hit = pt && hitTest(tab.annots.filter((a) => a.page === index), pt);
    if (hit) { e.preventDefault(); select(hit.id); return annotMenu(hit, e.clientX, e.clientY); }
    if (window.host.android) return;
    const text = getSelection().toString();
    menu({ x: e.clientX, y: e.clientY }, [
      { label: 'Copy', icon: 'copy', hint: 'Ctrl+C', disabled: !text || tab.noCopy, onClick: () => window.host.copyText(text) },
      { label: 'Add note here', icon: 'sticky-note', disabled: tab.readOnly || !pt, onClick: async () => {
        const r = await dialog({ title: 'Add note', fields: [{ name: 'text', label: `Page ${index + 1}`, type: 'textarea' }] });
        if (r?.text.trim()) addAnnot({ type: 'note', page: index, x: pt[0], y: pt[1], text: r.text, ...tools.settings.note });
      } },
      { label: 'Bookmark this page', icon: 'bookmark', onClick: () => { tab.viewer.page = index; toggleBookmark(); } }, '-',
      { label: 'Fit width', icon: 'move-horizontal', onClick: () => tab.viewer.setFit('width') },
      { label: 'Rotate view', icon: 'rotate-cw', onClick: () => tab.viewer.rotate(90) },
    ]);
  });
}

function annotMenu(a, x, y) {
  const tab = current();
  if (tab.readOnly) return;
  menu({ x, y }, [
    { label: a.type === 'note' ? 'Edit note' : a.comment ? 'Edit comment' : 'Add comment', icon: 'message-square-text', onClick: () => editNote(a) },
    { label: 'Change colour', icon: 'paint-bucket', disabled: a.type === 'image', onClick: () => {
      setTimeout(() => menu({ x, y }, INKS.map((c, i) => ({ label: ['Yellow', 'Green', 'Blue', 'Pink', 'Orange', 'Red', 'Forest', 'Royal blue', 'Violet', 'Black', 'White'][i], checked: a.color === c, onClick: () => { a.color = c; tab.viewer.redrawAnnots(a.page); tab.record(); } }))));
    } },
    { label: 'Duplicate', icon: 'copy', disabled: !!a.rects, onClick: () => {
      const c = structuredClone(a);
      delete c.id;
      if (c.paths) c.paths = c.paths.map((p) => p.map(([px, py]) => [px + 12, py + 12]));
      else if (c.x1 != null) { c.x1 += 12; c.y1 += 12; c.x2 += 12; c.y2 += 12; } else { c.x += 12; c.y += 12; }
      select(addAnnot(c).id);
    } },
    { label: 'Delete', icon: 'trash-2', hint: 'Del', onClick: () => removeAnnot(a.id) },
  ]);
}

/* ================= sidebar ================= */
let sidebarTab = 'pages';
const thumbCache = new Map(), outlineCache = new Map();
const SIDE = [['pages', 'layout-grid', 'Pages'], ['outline', 'list', 'Contents'], ['bookmarks', 'bookmark', 'Bookmarks'], ['notes', 'message-square-text', 'Markup'], ['search', 'search', 'Search results']];

function buildSidebar() {
  $('.side-tabs').replaceChildren(...SIDE.map(([id, ic, label]) => h('button', { class: 'tbtn', role: 'tab', 'data-side': id, title: label, 'aria-label': label, html: icon(ic, 17), onclick: () => showSidebar(id) })));
}
function toggleSidebar(force) {
  const el = $('#sidebar');
  el.hidden = force === undefined ? !el.hidden : !force;
  settings().sidebar = !el.hidden;
  saveStore();
  renderSidebar();
}
function showSidebar(id) { sidebarTab = id; toggleSidebar(true); }

function toggleBookmark() {
  const tab = current();
  if (!tab) return;
  const page = tab.viewer.page;
  const i = tab.bookmarks.findIndex((b) => b.page === page);
  if (i >= 0) tab.bookmarks.splice(i, 1);
  else tab.bookmarks.push({ page, title: `Page ${page + 1}` });
  tab.bookmarks.sort((a, b) => a.page - b.page);
  toast(i >= 0 ? 'Bookmark removed.' : `Page ${page + 1} bookmarked.`);
  persistDoc(tab);
  updateToolbar();
  updateSpine();
  if (sidebarTab === 'bookmarks') renderSidebar();
}

let sideToken = 0, thumbObserver;
async function renderSidebar() {
  const tab = current(), body = $('#side-body'), token = ++sideToken;
  $$('.side-tabs button').forEach((b) => { const on = b.dataset.side === sidebarTab; b.classList.toggle('on', on); b.setAttribute('aria-selected', String(on)); });
  thumbObserver?.disconnect();
  body.replaceChildren();
  if (!tab?.viewer.pages.length || $('#sidebar').hidden) return;
  const title = SIDE.find((s) => s[0] === sidebarTab)[2];
  body.append(h('h3', {}, title));
  const empty = (msg) => body.append(h('p', { class: 'empty' }, msg));
  const row = (main, sub, onclick, extra) => h('div', { class: 'side-row' }, h('button', { onclick }, h('span', {}, main), h('small', {}, sub)), extra || '');

  if (sidebarTab === 'pages') {
    if (!thumbCache.has(tab.id)) thumbCache.set(tab.id, new Map());
    const cache = thumbCache.get(tab.id);
    thumbObserver = new IntersectionObserver((entries) => entries.forEach(async (e) => {
      if (!e.isIntersecting) return;
      thumbObserver.unobserve(e.target);
      const i = +e.target.dataset.i, p = tab.viewer.pages[i];
      if (!p) return;
      if (!cache.has(i)) {
        const viewport = p.proxy.getViewport({ scale: 260 / Math.max(p.w, p.h) });
        const c = h('canvas', { width: Math.ceil(viewport.width), height: Math.ceil(viewport.height) });
        try { await p.proxy.render({ canvasContext: c.getContext('2d'), viewport }).promise; } catch { return; }
        cache.set(i, c.toDataURL('image/jpeg', 0.8));
      }
      e.target.querySelector('img').src = cache.get(i);
    }), { root: body, rootMargin: '300px' });
    const grid = h('div', { class: 'thumbs' }, tab.viewer.pages.map((p, i) => h('button', { class: 'thumb', 'data-i': String(i), onclick: () => tab.viewer.goTo(i), 'aria-label': `Page ${i + 1}` },
      h('img', { alt: '', style: `aspect-ratio:${p.w}/${p.h}`, src: cache.get(i) || 'data:image/gif;base64,R0lGODlhAQABAIAAAP///wAAACH5BAEAAAAALAAAAAABAAEAAAICRAEAOw==' }), h('span', {}, i + 1))));
    body.append(grid);
    $$('.thumb', grid).forEach((t) => thumbObserver.observe(t));
    updateSidebarCurrent(true);
  } else if (sidebarTab === 'outline') {
    if (!outlineCache.has(tab.id)) outlineCache.set(tab.id, await tab.doc.getOutline());
    if (token !== sideToken) return;
    const outline = outlineCache.get(tab.id);
    if (!outline?.length) return empty('This document has no table of contents.');
    const tree = (items, depth) => items.map((it) => {
      const link = h('button', { class: 'outline-link', onclick: async () => {
        if (it.url) return window.host.openExternal(it.url);
        const i = await tab.viewer.destinationPage(it.dest);
        if (i != null) tab.viewer.goTo(i);
      } }, it.title);
      if (!it.items?.length) return h('div', { class: 'outline-leaf' }, link);
      return h('details', { open: depth < 1 }, h('summary', {}, link), tree(it.items, depth + 1));
    });
    body.append(h('div', { class: 'outline' }, tree(outline, 0)));
  } else if (sidebarTab === 'bookmarks') {
    if (!tab.bookmarks.length) return empty('No bookmarks yet. Press Ctrl+B on a page to add one.');
    body.append(...tab.bookmarks.map((b) => row(b.title, `Page ${b.page + 1}`, () => tab.viewer.goTo(b.page), h('span', {},
      iconButton('pencil', 'Rename', async () => {
        const r = await dialog({ title: 'Rename bookmark', fields: [{ name: 't', label: 'Name', value: b.title }] });
        if (r?.t.trim()) { b.title = r.t.trim(); persistDoc(tab); renderSidebar(); }
      }),
      iconButton('trash-2', 'Remove', () => { tab.bookmarks.splice(tab.bookmarks.indexOf(b), 1); persistDoc(tab); renderSidebar(); updateToolbar(); updateSpine(); })))));
  } else if (sidebarTab === 'notes') {
    if (!tab.annots.length) return empty('Highlights, notes and drawings you add will be listed here.');
    const names = { highlight: 'Highlight', underline: 'Underline', strikeout: 'Strike through', squiggly: 'Squiggly', ink: 'Drawing', marker: 'Marker', rect: 'Rectangle', ellipse: 'Ellipse', line: 'Line', arrow: 'Arrow', measure: 'Measurement', text: 'Text box', note: 'Note', stamp: 'Stamp', image: 'Image', whiteout: 'Whiteout', redact: 'Redaction mark' };
    body.append(...[...tab.annots].sort((a, b) => a.page - b.page).map((a) => {
      const el = row(a.comment || a.text || a.label || names[a.type], `${names[a.type]}, page ${a.page + 1}`, () => { tab.viewer.goTo(a.page); select(a.id); }, iconButton('trash-2', 'Delete', () => removeAnnot(a.id)));
      el.style.setProperty('--mark', a.color || 'var(--accent)');
      el.classList.add('marked');
      return el;
    }));
  } else {
    if (!reading.search.matches.length) return empty(reading.search.query ? 'No matches.' : 'Press Ctrl+F and search to list matches here.');
    body.append(...reading.search.matches.slice(0, 500).map((m, i) => h('div', { class: 'side-row result' + (i === reading.search.index ? ' on' : '') },
      h('button', { onclick: () => reading.go(i) }, h('span', {}, '…' + m.before, h('mark', {}, m.hit), m.after + '…'), h('small', {}, `Page ${m.page + 1}`)))));
  }
}

function updateSidebarCurrent(jump) {
  const tab = current();
  if (!tab || sidebarTab !== 'pages' || $('#sidebar').hidden) return;
  const el = $(`.thumb[data-i="${tab.viewer.page}"]`);
  if (!el || (el.classList.contains('on') && !jump)) return;
  $('.thumb.on')?.classList.remove('on');
  el.classList.add('on');
  el.scrollIntoView({ block: 'nearest' });
}

/* ================= document map along the right edge ================= */
function updateSpine() {
  const tab = current();
  if (!tab?.viewer.pages.length) return;
  const total = tab.viewer.pages.length;
  const thumb = $('#spine-thumb');
  thumb.style.top = tab.viewer.page / total * 100 + '%';
  thumb.style.height = `max(18px, ${100 / total}%)`;
  thumb.dataset.page = tab.viewer.page + 1;
  const mark = (page, frac, color, kind) => h('i', { class: kind, style: `top:${(page + frac) / total * 100}%;background:${color}` });
  const marks = [];
  for (const a of tab.annots) {
    const y = a.rects?.[0]?.[1] ?? a.paths?.[0]?.[0]?.[1] ?? a.y ?? a.y1 ?? 0;
    marks.push(mark(a.page, y / tab.viewer.pages[a.page].h, a.color || '#888', 'a'));
  }
  for (const b of tab.bookmarks) marks.push(mark(b.page, 0, 'var(--accent)', 'b'));
  for (const m of reading.search.matches.slice(0, 800)) marks.push(mark(m.page, 0.5, '#ff8a00', 's'));
  $('#spine-marks').replaceChildren(...marks);
}
function wireSpine() {
  $('#spine').addEventListener('pointerdown', (e) => {
    const jump = (ev) => {
      const r = $('#spine').getBoundingClientRect(), total = v().pages.length;
      v().goTo(Math.floor((ev.clientY - r.top) / r.height * total), { record: false });
    };
    jump(e);
    addEventListener('pointermove', jump);
    addEventListener('pointerup', () => removeEventListener('pointermove', jump), { once: true });
  });
}

/* ================= home ================= */
// On iPad the app keeps its own copy of each file; drop it once the file leaves the list and is not open
const forget = (path) => { if (window.host.discard && !state.tabs.some((t) => t.path === path)) window.host.discard(path); };
function renderHome() {
  const recent = state.store.recent;
  const card = (r) => h('div', { class: 'card' },
    h('button', { class: 'card-open', title: r.path, onclick: async () => {
      if (await window.host.exists(r.path)) return openPath(r.path);
      toast('That file has been moved or deleted.');
      recent.splice(recent.indexOf(r), 1); saveStore(); renderHome();
    } },
      h('div', { class: 'cover' }, r.thumb ? h('img', { src: r.thumb, alt: '' }) : h('span', { html: icon('lock', 28) })),
      h('strong', {}, r.name.replace(/\.pdf$/i, '')),
      h('small', {}, r.page ? `Page ${r.page + 1} of ${r.pages}` : `${r.pages} page${r.pages === 1 ? '' : 's'}`),
      h('span', { class: 'progress' }, h('i', { style: `width:${r.page ? (r.page + 1) / r.pages * 100 : 0}%` }))),
    h('div', { class: 'card-tools' },
      iconButton('pin', r.pinned ? 'Unpin' : 'Pin to top', () => { r.pinned = !r.pinned; saveStore(); renderHome(); }, 'tbtn' + (r.pinned ? ' on' : '')),
      iconButton('x', 'Remove from list', () => { recent.splice(recent.indexOf(r), 1); forget(r.path); saveStore(); renderHome(); })));
  const action = (ic, title, sub, fn) => h('button', { class: 'action', onclick: fn }, h('span', { class: 'action-icon', html: icon(ic, 22) }), h('span', {}, h('strong', {}, title), h('small', {}, sub)));
  const pinned = recent.filter((r) => r.pinned), others = recent.filter((r) => !r.pinned);
  const hour = new Date().getHours();
  $('#home').replaceChildren(h('div', { class: 'home-inner' },
    h('div', { class: 'brand' }, h('img', { src: 'icon.svg', alt: '' }), h('span', {}, h('strong', {}, 'AloPatra'), h('span', { class: 'bn', lang: 'bn' }, 'আলোপত্র'))),
    h('header', {}, h('h1', {}, hour < 5 ? 'Late night reading' : hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening'),
      h('p', {}, recent.length ? 'Pick up where you left off, or open something new.' : window.host.android ? `Open a PDF from your ${window.host.device} to start.` : 'Open a PDF, or drop one anywhere on this window.'),
      h('div', { class: 'home-buttons' }, h('button', { class: 'btn primary big', html: icon('folder-open') + '<span>Open a PDF</span>', onclick: openDialog }),
        h('button', { class: 'btn big', html: icon('settings') + '<span>Settings</span>', onclick: openSettings }))),
    h('div', { class: 'actions' },
      action('merge', 'Merge PDFs', 'Join several files into one', feat.mergeFiles),
      action('images', 'Images to PDF', 'Turn photos or scans into a document', feat.createFromImages),
      action('file-plus', 'Blank PDF', 'Start with an empty A4 page', feat.newBlank),
      window.host.android ? '' : action('keyboard', 'Shortcuts', 'Work without the mouse', showShortcuts)),
    pinned.length ? h('section', {}, h('h2', {}, 'Pinned'), h('div', { class: 'cards' }, pinned.map(card))) : '',
    others.length ? h('section', {}, h('h2', {}, 'Recent'), h('div', { class: 'cards' }, others.map(card))) : ''));
}

/* ================= keyboard, drag and drop ================= */
function onKey(e) {
  if ($('#modal-root').childElementCount || $('.present')) return;
  const ctrl = e.ctrlKey || e.metaKey, k = e.key.toLowerCase(), tab = current();
  const typing = e.target.matches('input:not([type=checkbox]):not([type=range]), textarea, select');
  const go = (fn) => { e.preventDefault(); fn(); };
  if (ctrl) {
    if (k === 'o') return go(openDialog);
    if (k === 'k') return go(openPalette);
    if (k === ',') return go(openSettings);
    if (!tab) return;
    if (k === 's') return go(() => save(tab, e.shiftKey));
    if (k === 'p') return go(feat.print);
    if (k === 'f') return go(reading.openFind);
    if (k === 'w') return go(() => closeTab());
    if (k === 'b') return go(toggleBookmark);
    if (k === 'd') return go(feat.properties);
    if (k === '=' || k === '+') return go(() => v().setScale(v().scale * 1.15));
    if (k === '-') return go(() => v().setScale(v().scale / 1.15));
    if (k === '0') return go(() => v().setScale(1));
    if (k === '1') return go(() => v().setFit('width'));
    if (k === '2') return go(() => v().setFit('page'));
    if (k === 'tab') return go(() => activate(state.tabs[(state.tabs.indexOf(tab) + (e.shiftKey ? -1 : 1) + state.tabs.length) % state.tabs.length]));
    if (!typing && k === 'z') return go(() => e.shiftKey ? tab.redo() : tab.undo());
    if (!typing && k === 'y') return go(() => tab.redo());
    return;
  }
  if (e.key === 'F11') return go(() => window.host.fullscreen(!isFull));
  if (e.key === 'F8') return go(toggleFocus);
  if (e.key === 'F4') return go(() => toggleSidebar());
  if (e.key === 'F5') return go(reading.startPresentation);
  if (!tab || typing) return;
  if (e.key === 'Escape') {
    closeMenu(); hideSelectionBar();
    if (reading.autoScrolling()) return reading.stopAutoScroll();
    if (!$('#ruler').hidden) return reading.toggleRuler();
    if (!$('#findbar').hidden) return reading.closeFind();
    if (document.body.classList.contains('focus')) return toggleFocus();
    if (isFull) return window.host.fullscreen(false);
    if (selected) return select(null);
    return setTool('select');
  }
  if ((e.key === 'Delete' || e.key === 'Backspace') && selected) return go(() => removeAnnot(selected));
  if (e.altKey) {
    if (e.key === 'ArrowLeft') return go(() => v().back());
    if (e.key === 'ArrowRight') return go(() => v().forward());
    return;
  }
  if (reading.autoScrolling() && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) return go(() => reading.autoSpeed(e.key === 'ArrowUp' ? -10 : 10));
  const el = v().el;
  const wide = el.scrollWidth > el.clientWidth + 2;
  if ((e.key === 'ArrowRight' && !wide) || (e.key === 'PageDown' && v().mode === 'single')) return go(() => v().step(1));
  if ((e.key === 'ArrowLeft' && !wide) || (e.key === 'PageUp' && v().mode === 'single')) return go(() => v().step(-1));
  if (e.key === 'Home') return go(() => v().goTo(0));
  if (e.key === 'End') return go(() => v().goTo(v().pages.length - 1));
  if (['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', ' '].includes(e.key) && !e.target.closest('button, summary')) {
    const dir = e.key === 'ArrowUp' || e.key === 'PageUp' || (e.key === ' ' && e.shiftKey) ? -1 : 1;
    return go(() => el.scrollBy({ top: dir * (e.key.startsWith('Arrow') ? 70 : el.clientHeight * 0.88) }));
  }
  const toolKey = { v: 'select', g: 'hand', h: 'highlight', u: 'underline', s: 'strikeout', p: 'ink', m: 'marker', e: 'eraser', t: 'text', n: 'note' }[k];
  if (toolKey) go(() => setTool(toolKey));
}

function wireDrop() {
  const hint = $('#drop-hint');
  let depth = 0;
  const isFiles = (e) => e.dataTransfer?.types.includes('Files');
  addEventListener('dragenter', (e) => { if (isFiles(e)) { depth++; hint.hidden = false; } });
  addEventListener('dragleave', (e) => { if (isFiles(e) && --depth <= 0) hint.hidden = true; });
  addEventListener('dragover', (e) => e.preventDefault());
  addEventListener('drop', async (e) => {
    e.preventDefault();
    depth = 0;
    hint.hidden = true;
    for (const f of [...e.dataTransfer.files]) {
      if (/\.pdf$/i.test(f.name)) await openPath(window.host.pathFor(f));
      else toast(`${f.name} is not a PDF.`);
    }
  });
}

async function closeApp() {
  if ($('#modal-root').childElementCount) return;
  // Android only sends the app to the background, so open documents stay as they are
  if (window.host.android) { state.tabs.forEach(persistDoc); return window.host.closeNow(); }
  for (const t of [...state.tabs]) if (!await confirmLeave(t)) return;
  state.tabs.forEach(persistDoc);
  clearTimeout(saveTimer);
  await window.host.storeSet(state.store);
  window.host.closeNow();
}

/* ================= start ================= */
async function init() {
  const stored = await window.host.storeGet();
  state.store = {
    recent: [], docs: {}, session: [], signatures: [], ...stored,
    settings: { theme: 'system', paper: 'white', mode: 'continuous', fit: 'width', author: '', restore: true, sidebar: !window.host.android, ...stored.settings },
  };
  const context = { tab: current, setTool, openPath, store: state.store, saveStore, persistDoc, showSidebar };
  initAnnots({ tab: current, setTool, author: () => settings().author || 'AloPatra', region: feat.region });
  feat.initFeatures({ ...context, refreshUI: () => { renderTabs(); updateToolbar(); } });
  reading.initReading({ ...context, searchChanged: () => { updateSpine(); if (sidebarTab === 'search') renderSidebar(); } });

  hydrateIcons();
  buildToolbar();
  buildDock();
  buildSidebar();
  wireViews();
  wireSpine();
  wireDrop();
  $('#sidebar').hidden = window.host.android || !settings().sidebar;
  applyTheme();
  $('#btn-home').onclick = () => activate(null);
  $('#btn-new-tab').onclick = openDialog;
  $('#btn-command').onclick = openPalette;
  addEventListener('keydown', onKey);
  addEventListener('scroll', (e) => { if (e.target.classList?.contains('view')) hideSelectionBar(); }, true);
  window.host.on('open-path', openPath);
  window.host.on('close-request', closeApp);
  window.host.on('fullscreen', (on) => { isFull = on; document.body.classList.toggle('fullscreen', on); });
  activate(null);

  if (window.host.android) {
    COMMANDS.splice(COMMANDS.indexOf('-Document') + 1, 0, ['share', 'Share this PDF', 'upload', '', share]);
    // a phone toolbar has room for little, so what it drops moves into All tools
    for (const id of ['shortcuts', 'full', 'saveas']) COMMANDS.splice(COMMANDS.findIndex((c) => c[0] === id), 1);
    COMMANDS.splice(COMMANDS.indexOf('-Document') + 1, 0,
      ['saveas', 'Save a copy', 'download', '', () => save(current(), true)],
      ['print', 'Print', 'printer', '', feat.print]);
    COMMANDS.splice(COMMANDS.indexOf('-Reading') + 1, 0,
      ['layout', 'Page layout', 'rows-3', '', () => layoutMenu($('#btn-command'))],
      ['paper', 'Page colour', 'paint-bucket', '', () => paperMenu($('#btn-command'))]);
    // print now lives under Document; drop the original entry so the palette lists it once
    COMMANDS.splice(COMMANDS.findIndex((c) => c[0] === 'print'), 1);
    const { initMobile } = await import('./mobile.js');
    initMobile({
      tab: current, goHome: () => activate(null), closeSidebar: () => toggleSidebar(false), showSelectionBar, hideSelectionBar, setTool,
      toolNow: () => tools.current, applyMarkup: () => markSelection(tools.current), closeApp,
      selectionExists: () => !!current() && !getSelection().isCollapsed && selectionRects(current().viewer).length > 0,
    });
  }

  const session = [...state.store.session];
  const args = await window.host.ready();
  if (settings().restore) for (const p of session) if (await window.host.exists(p)) await openPath(p);
  for (const p of args) await openPath(p);
}
init();
