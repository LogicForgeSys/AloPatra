// Page tools, security, export, OCR, signatures, printing
import { $, h, icon, iconButton, toast, dialog, confirmDialog, busy, parseRange } from './ui.js';
import { loadPdf, pdfjs } from './viewer.js';
import { tools, addAnnot, select, uid } from './annots.js';
import * as ops from './pdfops.js';

let ctx;
export const initFeatures = (c) => { ctx = c; };

const baseName = (n) => n.replace(/\.pdf$/i, '');
const need = () => {
  const tab = ctx.tab();
  if (!tab) toast('Open a document first.');
  return tab;
};
const needEdit = () => {
  const tab = need();
  if (tab?.readOnly) { toast('This PDF does not allow editing.'); return null; }
  return tab;
};
async function guard(fn) {
  try { return await fn(); }
  catch (e) { console.error(e); toast(e.message || 'That did not work.', { kind: 'error', ms: 7000 }); }
}
const viewports = (tab) => tab.viewer.pages.map((p) => p.proxy.getViewport({ scale: 1 }));

// "Show in folder" on Windows; on Android only a PDF can be handed on to another app
const revealable = (path) => !window.host.android ? { action: 'Show in folder', onAction: () => window.host.reveal(path) }
  : /\.pdf$/i.test(path) || window.host.ipad ? { action: 'Share', onAction: () => window.host.reveal(path) } : {};

async function saveAs(name, bytes, filters) {
  const path = await window.host.saveDialog({ defaultPath: name, filters });
  if (!path) return null;
  await window.host.writeFile(path, bytes);
  toast('Saved ' + path.split(/[\\/]/).pop(), revealable(path));
  return path;
}

async function chooseFolder() {
  return (await window.host.openDialog({ title: 'Choose a folder', directory: true }))[0];
}

// Bytes of another PDF, asking for its password if needed
async function readPlain(path) {
  let bytes = await window.host.readFile(path);
  const doc = await ops.PL.PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false });
  if (doc.isEncrypted) {
    const name = path.split(/[\\/]/).pop();
    const r = await dialog({ title: 'Password needed', message: name + ' is protected.', fields: [{ name: 'pw', label: 'Password', type: 'password' }] });
    if (!r) throw new Error('Cancelled.');
    bytes = await ops.decrypt(bytes, r.pw);
  }
  return bytes;
}

/* ---------- merge, split, create ---------- */
export async function mergeFiles() {
  const tab = ctx.tab();
  const items = [];
  if (tab) items.push({ name: tab.name, tab });
  const add = async () => { for (const p of await window.host.openDialog({ title: 'Add PDFs to merge' })) items.push({ name: p.split(/[\\/]/).pop(), path: p }); };
  if (!tab) await add();
  if (!items.length) return;
  const list = h('ul', { class: 'file-list' });
  const draw = () => list.replaceChildren(...items.map((it, i) => h('li', {}, h('span', {}, it.name),
    iconButton('chevron-up', 'Move up', () => { if (i) { [items[i - 1], items[i]] = [items[i], items[i - 1]]; draw(); } }),
    iconButton('chevron-down', 'Move down', () => { if (i < items.length - 1) { [items[i + 1], items[i]] = [items[i], items[i + 1]]; draw(); } }),
    iconButton('x', 'Remove', () => { items.splice(i, 1); draw(); }))));
  draw();
  const more = h('button', { type: 'button', class: 'btn', onclick: async () => { await add(); draw(); } }, 'Add files…');
  const r = await dialog({ title: 'Merge PDFs', message: 'Files are joined from top to bottom.', body: h('div', {}, list, more), actions: [{ id: 'ok', label: 'Merge', primary: true }] });
  if (!r) return;
  if (items.length < 2) return toast('Add at least two files to merge.');
  await guard(async () => {
    const files = {};
    for (let i = 0; i < items.length; i++) files[`f${i}.pdf`] = items[i].tab ? await items[i].tab.export({ flatten: false, plain: true }) : await readPlain(items[i].path);
    const out = await ops.qpdf(['--empty', '--pages', ...items.flatMap((_, i) => [`f${i}.pdf`, '1-z']), '--'], files);
    const path = await saveAs('Merged.pdf', out);
    if (path) ctx.openPath(path);
  });
}

export async function splitDocument() {
  const tab = need();
  if (!tab) return;
  const r = await dialog({
    title: 'Split document',
    fields: [
      { name: 'how', label: 'Split', type: 'select', options: [['every', 'Every N pages'], ['ranges', 'At these ranges (one file each)']] },
      { name: 'value', label: 'N, or ranges separated by ;', value: '1', hint: `Ranges example: 1-3; 4-8; 9-   (document has ${tab.doc.numPages} pages)` },
    ],
    actions: [{ id: 'ok', label: 'Split', primary: true }],
  });
  if (!r) return;
  await guard(async () => {
    const total = tab.doc.numPages;
    let groups = [];
    if (r.how === 'every') {
      const size = parseInt(r.value, 10);
      if (!(size >= 1)) throw new Error('Enter a whole number of pages, 1 or more.');
      for (let i = 0; i < total; i += size) groups.push(Array.from({ length: Math.min(size, total - i) }, (_, k) => i + k));
    } else groups = r.value.split(';').filter((s) => s.trim()).map((s) => parseRange(s, total));
    const dir = await chooseFolder();
    if (!dir) return;
    const source = await tab.export({ plain: true });
    const job = busy('Splitting');
    let first;
    try {
      for (let i = 0; i < groups.length && !job.cancelled; i++) {
        job.update(`Part ${i + 1} of ${groups.length}`, i, groups.length);
        const out = await ops.assemble({ 'in.pdf': source }, groups[i].map((p) => ({ file: 'in.pdf', page: p })));
        const target = await window.host.writeInto(dir, `${baseName(tab.name)} - part ${i + 1}.pdf`, out);
        first ||= target;
      }
    } finally { job.close(); }
    if (first) toast('Split files saved.', revealable(first));
  });
}

export async function createFromImages() {
  const paths = await window.host.openDialog({ title: 'Choose images', filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg'] }] });
  if (!paths.length) return;
  await guard(async () => {
    const images = [];
    for (const p of paths) images.push({ bytes: await window.host.readFile(p), type: /\.png$/i.test(p) ? 'png' : 'jpg' });
    const path = await saveAs('Images.pdf', await ops.imagesToPdf(images));
    if (path) ctx.openPath(path);
  });
}

export async function newBlank() {
  await guard(async () => {
    const path = await saveAs('Untitled.pdf', await ops.blankPdf(595.28, 841.89));
    if (path) ctx.openPath(path);
  });
}

/* ---------- page organiser ---------- */
export async function organise() {
  const tab = needEdit();
  if (!tab) return;
  // Bake form values first so they travel with their pages
  await tab.bakeForms();
  const files = { 'in.pdf': tab.bytes };
  const thumbs = new Map();
  let plan = tab.viewer.pages.map((p) => ({ file: 'in.pdf', page: p.index, rotate: 0, key: uid() }));
  const picked = new Set();
  const docs = { 'in.pdf': tab.doc };
  let dragFrom = null, anchor = null;

  const grid = h('div', { class: 'org-grid' });
  const status = h('span', { class: 'org-status' });
  const close = () => veil.remove();

  async function thumb(item) {
    const k = item.file + ':' + item.page;
    if (!thumbs.has(k)) {
      const page = await docs[item.file].getPage(item.page + 1);
      const vp = page.getViewport({ scale: 1 });
      const viewport = page.getViewport({ scale: 220 / Math.max(vp.width, vp.height) });
      const c = h('canvas', { width: Math.ceil(viewport.width), height: Math.ceil(viewport.height) });
      await page.render({ canvasContext: c.getContext('2d'), viewport }).promise;
      thumbs.set(k, c.toDataURL('image/jpeg', 0.8));
    }
    return thumbs.get(k);
  }

  function draw() {
    grid.replaceChildren(...plan.map((item, i) => {
      const img = h('img', { alt: `Page ${i + 1}`, draggable: 'false', style: `transform:rotate(${item.rotate}deg)${item.rotate % 180 ? ' scale(.75)' : ''}` });
      thumb(item).then((src) => img.src = src);
      return h('button', {
        class: 'org-cell' + (picked.has(item.key) ? ' picked' : ''), draggable: 'true', 'aria-pressed': picked.has(item.key) ? 'true' : 'false',
        onclick: (e) => {
          if (e.shiftKey && anchor != null) for (let k = Math.min(anchor, i); k <= Math.max(anchor, i); k++) picked.add(plan[k].key);
          else picked.has(item.key) ? picked.delete(item.key) : picked.add(item.key);
          anchor = i;
          draw();
        },
        ondragstart: (e) => { dragFrom = i; e.dataTransfer.setData('application/x-alopatra-page', String(i)); },
        ondragover: (e) => { e.preventDefault(); e.currentTarget.classList.add('over'); },
        ondragleave: (e) => e.currentTarget.classList.remove('over'),
        ondrop: (e) => {
          e.preventDefault(); e.stopPropagation();
          if (dragFrom == null) return;
          const moving = picked.has(plan[dragFrom].key) ? plan.filter((p) => picked.has(p.key)) : [plan[dragFrom]];
          const after = i > dragFrom;
          const rest = plan.filter((p) => !moving.includes(p));
          let at = rest.indexOf(item);
          if (at < 0) return draw();
          rest.splice(at + (after ? 1 : 0), 0, ...moving);
          plan = rest; dragFrom = null;
          draw();
        },
      }, h('div', { class: 'org-thumb' }, img), h('span', {}, i + 1));
    }));
    status.textContent = picked.size ? `${picked.size} selected of ${plan.length}` : `${plan.length} pages. ${window.host.android ? 'Tap to select, then use the buttons above.' : 'Click to select, drag to reorder.'}`;
  }

  const chosen = () => plan.filter((p) => picked.has(p.key));
  const some = () => { if (!picked.size) toast('Select one or more pages first.'); return picked.size > 0; };
  const insertAt = () => { const idx = plan.reduce((m, p, i) => picked.has(p.key) ? i + 1 : m, 0); return idx || plan.length; };

  // Touch screens cannot drag thumbnails, so offer buttons that move the selection
  const shift = (d) => {
    if (!some()) return;
    const order = d < 0 ? plan.map((_, i) => i) : plan.map((_, i) => i).reverse();
    for (const i of order) if (picked.has(plan[i].key) && plan[i + d] && !picked.has(plan[i + d].key)) [plan[i], plan[i + d]] = [plan[i + d], plan[i]];
    draw();
  };
  const actions = [
    ...(window.host.android ? [['arrow-left', 'Move earlier', () => shift(-1)], ['arrow-right', 'Move later', () => shift(1)]] : []),
    ['rotate-ccw', 'Rotate left', () => { if (some()) { chosen().forEach((p) => p.rotate = (p.rotate + 270) % 360); draw(); } }],
    ['rotate-cw', 'Rotate right', () => { if (some()) { chosen().forEach((p) => p.rotate = (p.rotate + 90) % 360); draw(); } }],
    ['copy', 'Duplicate', () => { if (some()) { plan = plan.flatMap((p) => picked.has(p.key) ? [p, { ...p, key: uid() }] : [p]); draw(); } }],
    ['trash-2', 'Delete', () => {
      if (!some()) return;
      if (picked.size >= plan.length) return toast('A document needs at least one page.');
      plan = plan.filter((p) => !picked.has(p.key)); picked.clear(); draw();
    }],
    ['file-plus', 'Blank page', () => guard(async () => {
      const name = `blank${Object.keys(files).length}.pdf`;
      const ref = tab.viewer.pages[0];
      files[name] = await ops.blankPdf(ref.w, ref.h);
      docs[name] = await loadPdf(files[name]);
      plan.splice(insertAt(), 0, { file: name, page: 0, rotate: 0, key: uid() });
      draw();
    })],
    ['upload', 'Insert PDF', () => guard(async () => {
      for (const path of await window.host.openDialog({ title: 'Insert pages from PDF' })) {
        const name = `ins${Object.keys(files).length}.pdf`;
        files[name] = await readPlain(path);
        docs[name] = await loadPdf(files[name]);
        plan.splice(insertAt(), 0, ...Array.from({ length: docs[name].numPages }, (_, i) => ({ file: name, page: i, rotate: 0, key: uid() })));
      }
      draw();
    })],
    ['file-output', 'Extract', () => guard(async () => {
      if (!some()) return;
      const out = await ops.assemble(files, chosen());
      await saveAs(baseName(tab.name) + ' - pages.pdf', out);
    })],
    ['check', 'Select all', () => { picked.size === plan.length ? picked.clear() : plan.forEach((p) => picked.add(p.key)); draw(); }],
  ];

  const apply = () => guard(async () => {
    const unchanged = plan.length === tab.doc.numPages && plan.every((p, i) => p.file === 'in.pdf' && p.page === i && !p.rotate);
    if (unchanged) return close();
    const out = await ops.assemble(files, plan);
    const annots = [];
    plan.forEach((p, i) => {
      if (p.file !== 'in.pdf') return;
      for (const a of tab.annots.filter((x) => x.page === p.page)) annots.push({ ...structuredClone(a), id: uid(), page: i });
    });
    const rotated = plan.some((p) => p.rotate && tab.annots.some((a) => p.file === 'in.pdf' && a.page === p.page));
    const bookmarks = tab.bookmarks.map((b) => ({ ...b, page: plan.findIndex((p) => p.file === 'in.pdf' && p.page === b.page) })).filter((b) => b.page >= 0);
    close();
    await tab.replace(out, annots, rotated);
    tab.bookmarks = bookmarks;
    ctx.persistDoc(tab);
    toast('Pages updated. Save to keep the changes.');
  });

  const veil = h('div', { class: 'sheet' },
    h('header', {}, h('h2', {}, 'Organise pages'),
      ...actions.map(([ic, label, fn]) => h('button', { class: 'btn quiet', html: icon(ic, 16) + `<span>${label}</span>`, onclick: fn }))),
    grid,
    h('footer', {}, status, h('button', { class: 'btn', onclick: close }, 'Cancel'), h('button', { class: 'btn primary', onclick: apply }, 'Apply changes')));
  $('#modal-root').append(veil);
  draw();
}

export async function rotatePages(delta) {
  const tab = needEdit();
  if (!tab) return;
  await guard(async () => {
    await tab.bakeForms();
    const plan = tab.viewer.pages.map((p) => ({ file: 'in.pdf', page: p.index, rotate: p.index === tab.viewer.page ? delta : 0 }));
    const page = tab.viewer.page;
    const had = tab.annots.some((a) => a.page === page);
    if (had) return toast('Rotate before marking up this page, or use “Rotate view”.');
    await tab.replace(await ops.assemble({ 'in.pdf': tab.bytes }, plan), tab.annots);
  });
}

/* ---------- stamping tools ---------- */
async function pageRangeTool(tab, title, fields, label, work) {
  const r = await dialog({ title, fields: [...fields, { name: 'range', label: 'Pages', value: 'all', hint: 'all, or for example 1-3, 7' }], actions: [{ id: 'ok', label, primary: true }] });
  if (!r) return;
  await guard(async () => {
    const indices = parseRange(r.range, tab.doc.numPages);
    await tab.bakeForms();
    await tab.replace(await work(r, indices), tab.annots);
    toast(window.host.android ? 'Applied. Undo with the arrow button, save to keep.' : 'Applied. Undo with Ctrl+Z, save to keep.');
  });
}

export async function watermark() {
  const tab = needEdit();
  if (!tab) return;
  await pageRangeTool(tab, 'Add watermark', [
    { name: 'text', label: 'Text', value: 'CONFIDENTIAL' },
    { name: 'color', label: 'Colour', type: 'color', value: '#8a8f9c' },
    { name: 'opacity', label: 'Opacity (%)', type: 'number', value: 22, min: 5, max: 100 },
    { name: 'angle', label: 'Angle (degrees)', type: 'number', value: 45, min: -90, max: 90 },
  ], 'Add watermark', (r, indices) => ops.decorate(tab.bytes, viewports(tab), indices, async (c, { w, h: ht }) => {
    const size = Math.min(110, w * 1.1 / Math.max(4, r.text.length * 0.62));
    c.alpha(r.opacity / 100);
    const rad = r.angle * Math.PI / 180;
    await c.text(r.text, w / 2 + Math.sin(rad) * size * 0.35, ht / 2 + Math.cos(rad) * size * 0.35, size, r.color, { bold: true, align: 'center', angle: r.angle });
  }));
}

export async function pageNumbers() {
  const tab = needEdit();
  if (!tab) return;
  await pageRangeTool(tab, 'Header, footer and page numbers', [
    { name: 'header', label: 'Header text', placeholder: 'Optional' },
    { name: 'footer', label: 'Footer text', value: 'Page {n} of {total}', hint: '{n} page number, {total} page count' },
    { name: 'align', label: 'Alignment', type: 'select', options: [['center', 'Centre'], ['left', 'Left'], ['right', 'Right']] },
    { name: 'start', label: 'First number', type: 'number', value: 1 },
    { name: 'size', label: 'Font size', type: 'number', value: 10, min: 6, max: 36 },
  ], 'Add', (r, indices) => ops.decorate(tab.bytes, viewports(tab), indices, async (c, { index, w, h: ht, total }) => {
    const fill = (s) => s.replaceAll('{n}', index + r.start).replaceAll('{total}', total + r.start - 1);
    const x = r.align === 'left' ? 36 : r.align === 'right' ? w - 36 : w / 2;
    await c.text(fill(r.header), x, 28, r.size, '#333333', { align: r.align });
    await c.text(fill(r.footer), x, ht - 22, r.size, '#333333', { align: r.align });
  }));
}

export function startCrop() {
  if (!needEdit()) return;
  ctx.setTool('crop');
  toast('Drag a box around the area to keep.');
}

export async function region(kind, page, rect, screen) {
  if (kind === 'snapshot') {
    await guard(async () => {
      await window.host.capture({ x: screen.left, y: screen.top, width: screen.width, height: screen.height });
      toast('Snapshot copied to the clipboard.');
    });
    return;
  }
  const tab = ctx.tab();
  ctx.setTool('select');
  const r = await dialog({
    title: 'Crop pages', message: 'Cropping hides the outside area. The hidden content stays in the file, so use redaction for anything private.',
    fields: [{ name: 'which', label: 'Apply to', type: 'select', options: [['one', 'This page'], ['all', 'All pages']] }],
    actions: [{ id: 'ok', label: 'Crop', primary: true }],
  });
  if (!r) return;
  await guard(async () => {
    if (tab.annots.some((a) => r.which === 'all' || a.page === page)) await tab.flattenOwn();
    await tab.bakeForms();
    const list = r.which === 'all' ? tab.viewer.pages.map((p) => p.index) : [page];
    await tab.replace(await ops.cropPages(tab.bytes, viewports(tab), { base: page, list }, rect), tab.annots);
  });
}

export async function applyRedactions() {
  const tab = needEdit();
  if (!tab) return;
  const marks = tab.annots.filter((a) => a.type === 'redact');
  if (!marks.length) { ctx.setTool('redact'); return toast('Drag over what you want removed, then choose “Apply redactions” again.'); }
  const pages = [...new Set(marks.map((a) => a.page))];
  if (!await confirmDialog('Apply redactions?', `${pages.length} page(s) will be turned into flat images with the marked areas blacked out, so the hidden text is removed from the file. Their text will no longer be selectable, and links and fillable form fields are removed. Save to a new file to keep your original.`, 'Redact', true)) return;
  await guard(async () => {
    const job = busy('Redacting');
    try {
      const flat = await loadPdf(await tab.export({ plain: true, flatten: true, skipRedact: true }));
      const replacements = new Map();
      for (const i of pages) {
        job.update(`Page ${i + 1}`);
        const page = await flat.getPage(i + 1);
        const canvas = await ops.renderPage(page, 200);
        const g = canvas.getContext('2d');
        g.fillStyle = '#000';
        const k = 200 / 72;
        for (const m of marks.filter((a) => a.page === i)) g.fillRect(m.x * k, m.y * k, m.w * k, m.h * k);
        const vp = page.getViewport({ scale: 1 });
        replacements.set(i, { jpeg: canvas.toDataURL('image/jpeg', 0.92), w: vp.width, h: vp.height });
      }
      // Other pages keep their editable markup; redacted pages have theirs baked into the image
      await tab.bakeForms();
      const out = await ops.replaceWithImages(tab.bytes, replacements);
      const annots = tab.annots.filter((a) => !pages.includes(a.page));
      await tab.replace(out, annots);
      tab.resetHistory(); // undo must not bring the removed content back
      tab.path = null;
      tab.name = baseName(tab.name) + ' (redacted).pdf';
      ctx.refreshUI();
      toast('Redacted. Use Save to write the new file.');
    } finally { job.close(); }
  });
}

export async function flattenAll() {
  const tab = needEdit();
  if (!tab) return;
  if (!await confirmDialog('Flatten document?', 'Markup and form fields become part of the page and can no longer be edited.', 'Flatten')) return;
  await guard(async () => {
    await tab.flattenOwn();
    await tab.bakeForms();
    await tab.replace(await ops.flattenForms(tab.bytes), []);
  });
}

/* ---------- security and properties ---------- */
export async function protect() {
  const tab = need();
  if (!tab || !needEdit()) return;
  if (tab.password) {
    if (!await confirmDialog('Remove password?', 'The next save will write this document without a password.', 'Remove password')) return;
    tab.password = '';
    tab.touch();
    return toast('Password will be removed when you save.');
  }
  const r = await dialog({
    title: 'Protect with a password', message: 'AES-256 encryption is applied when you save. A forgotten password cannot be recovered.',
    fields: [{ name: 'a', label: 'Password', type: 'password' }, { name: 'b', label: 'Repeat password', type: 'password' }],
    actions: [{ id: 'ok', label: 'Set password', primary: true }],
  });
  if (!r) return;
  if (!r.a || r.a !== r.b) return toast('The two passwords must match and cannot be empty.', { kind: 'error' });
  tab.password = r.a;
  tab.touch();
  toast('Password set. Save the document to apply it.');
}

export async function properties() {
  const tab = need();
  if (!tab) return;
  const { info } = await tab.doc.getMetadata();
  const p = tab.viewer.pages[tab.viewer.page];
  const mm = (v) => Math.round(v * 25.4 / 72);
  const date = (d) => pdfjs.PDFDateString.toDateObject(d)?.toLocaleString() || 'Unknown';
  const facts = [['File', window.host.android ? tab.name : tab.path || tab.name], ['Size', (tab.bytes.length / 1048576).toFixed(2) + ' MB'], ['Pages', tab.doc.numPages], ['Page size', `${mm(p.w)} × ${mm(p.h)} mm`],
    ['PDF version', info.PDFFormatVersion], ['Producer', info.Producer || 'Unknown'], ['Created', date(info.CreationDate)], ['Modified', date(info.ModDate)], ['Password', tab.password ? 'Protected' : 'None']];
  const r = await dialog({
    title: 'Document properties',
    body: h('dl', { class: 'facts' }, facts.flatMap(([k, v]) => [h('dt', {}, k), h('dd', {}, String(v ?? 'Unknown'))])),
    fields: ['Title', 'Author', 'Subject', 'Keywords'].map((k) => ({ name: k.toLowerCase(), label: k, value: info[k] || '' })),
    actions: tab.readOnly ? [] : [{ id: 'ok', label: 'Update details', primary: true }],
    cancel: 'Close',
  });
  if (!r) return;
  if (['title', 'author', 'subject', 'keywords'].every((k) => r[k] === (info[k[0].toUpperCase() + k.slice(1)] || ''))) return;
  await guard(async () => { await tab.bakeForms(); await tab.replace(await ops.setMetadata(tab.bytes, r), tab.annots); });
}

/* ---------- export ---------- */
export async function exportImages() {
  const tab = need();
  if (!tab) return;
  const r = await dialog({
    title: 'Export pages as images',
    fields: [
      { name: 'range', label: 'Pages', value: 'all' },
      { name: 'type', label: 'Format', type: 'select', options: [['png', 'PNG'], ['jpg', 'JPEG']] },
      { name: 'dpi', label: 'Resolution', type: 'select', value: '150', options: [['96', 'Screen (96 dpi)'], ['150', 'Good (150 dpi)'], ['300', 'Print (300 dpi)']] },
    ],
    actions: [{ id: 'ok', label: 'Choose folder', primary: true }],
  });
  if (!r) return;
  await guard(async () => {
    const indices = parseRange(r.range, tab.doc.numPages);
    const dir = await chooseFolder();
    if (!dir) return;
    const job = busy('Exporting images');
    let first;
    try {
      const flat = await loadPdf(await tab.export({ plain: true, flatten: true }));
      for (let k = 0; k < indices.length && !job.cancelled; k++) {
        job.update(`Page ${indices[k] + 1}`, k, indices.length);
        const canvas = await ops.renderPage(await flat.getPage(indices[k] + 1), +r.dpi);
        const blob = await new Promise((res) => canvas.toBlob(res, r.type === 'png' ? 'image/png' : 'image/jpeg', 0.92));
        const target = await window.host.writeInto(dir, `${baseName(tab.name)} - page ${indices[k] + 1}.${r.type}`, new Uint8Array(await blob.arrayBuffer()));
        first ||= target;
      }
    } finally { job.close(); }
    if (first) toast('Images saved.', revealable(first));
  });
}

export async function exportText() {
  const tab = need();
  if (!tab) return;
  await guard(async () => {
    let out = '';
    for (let i = 0; i < tab.doc.numPages; i++) {
      const c = await tab.viewer.textContent(i);
      out += c.items.map((it) => it.str === undefined ? '' : it.str + (it.hasEOL ? '\n' : '')).join('').trimEnd() + '\n\n';
    }
    if (!out.trim()) return toast('No text found. For scanned pages, run “Recognise text (OCR)” first.');
    await saveAs(baseName(tab.name) + '.txt', new TextEncoder().encode(out), [{ name: 'Text', extensions: ['txt'] }]);
  });
}

export async function exportNotes() {
  const tab = need();
  if (!tab) return;
  const rows = [...tab.annots].filter((a) => a.text || a.comment).sort((a, b) => a.page - b.page);
  if (!rows.length) return toast('There are no highlights or notes to export yet.');
  let md = `# Notes from ${tab.name}\n`, page = -1;
  for (const a of rows) {
    if (a.page !== page) md += `\n## Page ${(page = a.page) + 1}\n\n`;
    if (a.type === 'note' || a.type === 'text') md += `- ${a.type === 'note' ? 'Note' : 'Text box'}: ${a.text}\n`;
    else md += `- “${a.text || ''}”${a.comment ? `\n  - ${a.comment}` : ''}\n`;
  }
  await guard(() => saveAs(baseName(tab.name) + ' - notes.md', new TextEncoder().encode(md), [{ name: 'Markdown', extensions: ['md'] }]));
}

export async function compress() {
  const tab = need();
  if (!tab || !needEdit()) return;
  const r = await dialog({
    title: 'Reduce file size', message: `Current size: ${(tab.bytes.length / 1048576).toFixed(2)} MB. The result is saved as a copy.`,
    fields: [{ name: 'how', label: 'Method', type: 'select', options: [['lossless', 'Lossless: same quality, keeps text'], ['150', 'Strong: pages become images (150 dpi)'], ['100', 'Smallest: pages become images (100 dpi)']] }],
    actions: [{ id: 'ok', label: 'Reduce', primary: true }],
  });
  if (!r) return;
  await guard(async () => {
    const source = await tab.export({ plain: true, flatten: r.how !== 'lossless' });
    let out;
    const job = busy('Reducing size');
    try {
      if (r.how === 'lossless') out = await ops.optimise(source);
      else {
        const doc = await loadPdf(source);
        const pages = new Map();
        for (let i = 0; i < doc.numPages && !job.cancelled; i++) {
          job.update(`Page ${i + 1} of ${doc.numPages}`, i, doc.numPages);
          const page = await doc.getPage(i + 1), vp = page.getViewport({ scale: 1 });
          pages.set(i, { jpeg: (await ops.renderPage(page, +r.how)).toDataURL('image/jpeg', r.how === '150' ? 0.72 : 0.6), w: vp.width, h: vp.height });
        }
        if (job.cancelled) return;
        out = await ops.replaceWithImages(source, pages);
      }
    } finally { job.close(); }
    if (out.length >= source.length) return toast('This file is already compact; that method would not make it smaller.');
    if (tab.password) out = await ops.encrypt(out, tab.password);
    toast(`Reduced from ${(source.length / 1048576).toFixed(2)} MB to ${(out.length / 1048576).toFixed(2)} MB.`);
    await saveAs(baseName(tab.name) + ' - small.pdf', out);
  });
}

/* ---------- printing ---------- */
export async function print() {
  const tab = need();
  if (!tab) return;
  if (tab.noPrint) return toast('This PDF does not allow printing.');
  // Android has its own print preview with page selection
  if (window.host.printPdf) return guard(async () => window.host.printPdf(tab.name, await tab.export({ plain: true, flatten: true })));
  const r = await dialog({ title: 'Print', fields: [{ name: 'range', label: 'Pages', value: 'all', hint: `all, or for example 1-3, 7 (current page: ${tab.viewer.page + 1})` }], actions: [{ id: 'ok', label: 'Choose printer', primary: true }] });
  if (!r) return;
  await guard(async () => {
    const indices = parseRange(r.range, tab.doc.numPages);
    const root = $('#print-root');
    const job = busy('Preparing to print');
    const urls = [];
    try {
      const flat = await loadPdf(await tab.export({ plain: true, flatten: true }));
      for (let k = 0; k < indices.length && !job.cancelled; k++) {
        job.update(`Page ${indices[k] + 1}`, k, indices.length);
        const canvas = await ops.renderPage(await flat.getPage(indices[k] + 1), 180);
        const blob = await new Promise((res) => canvas.toBlob(res, 'image/jpeg', 0.92));
        const img = h('img');
        img.src = URL.createObjectURL(blob);
        urls.push(img.src);
        await img.decode();
        root.append(h('div', { class: 'print-page' }, img));
      }
      if (job.cancelled) return;
      job.close();
      await window.host.print();
    } finally { job.close(); root.replaceChildren(); urls.forEach(URL.revokeObjectURL); }
  });
}

/* ---------- OCR ---------- */
export async function ocr() {
  const tab = needEdit();
  if (!tab) return;
  const r = await dialog({
    title: 'Recognise text (OCR)', message: `Reads scanned pages on this ${window.host.device || 'computer'} (nothing is uploaded) and adds an invisible text layer, so you can search, select and highlight.`,
    fields: [
      { name: 'lang', label: 'Language', type: 'select', options: [['eng', 'English'], ['ben', 'Bangla'], ['eng+ben', 'English and Bangla']] },
      { name: 'range', label: 'Pages', value: String(tab.viewer.page + 1), hint: 'all, or for example 1-3, 7. Pages that already have text are skipped.' },
    ],
    actions: [{ id: 'ok', label: 'Start', primary: true }],
  });
  if (!r) return;
  await guard(async () => {
    const indices = parseRange(r.range, tab.doc.numPages);
    await tab.bakeForms();
    const job = busy('Recognising text');
    let worker;
    try {
      const { createWorker } = (await import('../vendor/tess/tesseract.esm.min.js')).default;
      const dir = new URL('../vendor/tess/', import.meta.url).href;
      worker = await createWorker(r.lang.split('+'), 1, { workerPath: dir + 'worker.min.js', corePath: dir + 'core', langPath: dir + 'lang', workerBlobURL: false, cacheMethod: 'none' });
      const doc = await ops.load(tab.bytes);
      let done = 0, skipped = 0;
      for (let k = 0; k < indices.length && !job.cancelled; k++) {
        const i = indices[k];
        job.update(`Page ${i + 1} (${k + 1} of ${indices.length})`, k, indices.length);
        if ((await tab.viewer.textContent(i)).items.some((it) => it.str?.trim())) { skipped++; continue; }
        const page = tab.viewer.pages[i].proxy;
        const canvas = await ops.renderPage(page, 220);
        const { data } = await worker.recognize(canvas, { pdfTextOnly: true }, { pdf: true, text: true });
        if (!data.text.trim() || !data.pdf) continue;
        // Lay the invisible text page over the original, following the page's rotation
        const [overlay] = await doc.embedPdf(new Uint8Array(data.pdf));
        const vp = page.getViewport({ scale: 1 });
        const inv = ops.inverse(vp.transform);
        const target = doc.getPage(i);
        target.node.normalize();
        const matrix = [inv[0] * vp.width / overlay.width, inv[1] * vp.width / overlay.width, -inv[2] * vp.height / overlay.height, -inv[3] * vp.height / overlay.height,
          inv[2] * vp.height + inv[4], inv[3] * vp.height + inv[5]];
        const key = target.node.newXObject('Ocr', overlay.ref);
        const { pushGraphicsState, popGraphicsState, concatTransformationMatrix, drawObject } = ops.PL;
        const q = doc.context.register(doc.context.contentStream([pushGraphicsState()]));
        const Q = doc.context.register(doc.context.contentStream([popGraphicsState()]));
        target.node.wrapContentStreams(q, Q);
        target.node.addContentStream(doc.context.register(doc.context.contentStream([pushGraphicsState(), concatTransformationMatrix(...matrix), drawObject(key), popGraphicsState()])));
        done++;
      }
      if (done) await tab.replace(await doc.save(), tab.annots);
      toast(done ? `Added searchable text to ${done} page(s). Save to keep it.` : skipped ? 'Those pages already contain text.' : 'No text was recognised.');
    } finally { await worker?.terminate(); job.close(); }
  });
}

/* ---------- signatures and images ---------- */
const MIME = (p) => /\.png$/i.test(p) ? 'image/png' : 'image/jpeg';
async function fileDataUrl(path) {
  const blob = new Blob([await window.host.readFile(path)], { type: MIME(path) });
  return new Promise((res) => { const f = new FileReader(); f.onload = () => res(f.result); f.readAsDataURL(blob); });
}
async function normalise(url, max = 1800) {
  const img = new Image();
  img.src = url;
  await img.decode();
  const k = Math.min(1, max / Math.max(img.width, img.height));
  const c = h('canvas', { width: Math.round(img.width * k), height: Math.round(img.height * k) });
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  return { dataUrl: c.toDataURL(url.startsWith('data:image/jpeg') ? 'image/jpeg' : 'image/png', 0.9), ratio: c.width / c.height };
}

export async function pickImage() {
  if (!needEdit()) return;
  const [path] = await window.host.openDialog({ title: 'Choose an image', multi: false, filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg'] }] });
  if (!path) return;
  await guard(async () => {
    tools.place = await normalise(await fileDataUrl(path));
    ctx.setTool('image');
    toast('Click on the page to place the image.');
  });
}

function trim(canvas) {
  const { width, height } = canvas;
  const d = canvas.getContext('2d').getImageData(0, 0, width, height).data;
  let x1 = width, y1 = height, x2 = -1, y2 = -1;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) if (d[(y * width + x) * 4 + 3] > 8) { x1 = Math.min(x1, x); x2 = Math.max(x2, x); y1 = Math.min(y1, y); y2 = Math.max(y2, y); }
  if (x2 < 0) return null;
  const c = h('canvas', { width: x2 - x1 + 13, height: y2 - y1 + 13 });
  c.getContext('2d').drawImage(canvas, x1 - 6, y1 - 6, c.width, c.height, 0, 0, c.width, c.height);
  return { dataUrl: c.toDataURL('image/png'), ratio: c.width / c.height };
}

export async function signature() {
  if (!needEdit()) return;
  const saved = ctx.store.signatures ||= [];
  const pad = h('canvas', { class: 'sig-pad', width: 900, height: 300 });
  const g = pad.getContext('2d');
  let drawn = false, ink = '#10245c';
  pad.addEventListener('pointerdown', (e) => {
    pad.setPointerCapture(e.pointerId);
    const at = (ev) => { const r = pad.getBoundingClientRect(); return [(ev.clientX - r.left) * pad.width / r.width, (ev.clientY - r.top) * pad.height / r.height]; };
    let last = at(e);
    Object.assign(g, { strokeStyle: ink, lineWidth: 5, lineCap: 'round', lineJoin: 'round' });
    const move = (ev) => { const p = at(ev); g.beginPath(); g.moveTo(...last); g.lineTo(...p); g.stroke(); last = p; drawn = true; typed.value = ''; };
    pad.addEventListener('pointermove', move);
    pad.addEventListener('pointerup', () => pad.removeEventListener('pointermove', move), { once: true });
  });
  const typed = h('input', {
    placeholder: 'Or type your name', oninput: () => {
      g.clearRect(0, 0, pad.width, pad.height);
      let size = 130;
      do g.font = `italic ${size}px "Segoe Script", "Brush Script MT", Newsreader, cursive`; while (g.measureText(typed.value).width > pad.width - 60 && (size -= 6) > 30);
      g.fillStyle = ink; g.textBaseline = 'middle'; g.fillText(typed.value, 30, pad.height / 2);
      drawn = !!typed.value;
    },
  });
  const use = (sig, close) => {
    close(null);
    tools.place = sig;
    ctx.setTool('signature');
    toast('Click on the page to place your signature.');
  };
  let closer;
  const list = h('div', { class: 'sig-list' });
  const drawSaved = () => list.replaceChildren(...saved.map((s, i) => h('div', { class: 'sig-saved' },
    h('button', { type: 'button', title: 'Use this signature', onclick: () => use(s, closer) }, h('img', { src: s.dataUrl, alt: 'Saved signature' })),
    iconButton('trash-2', 'Delete signature', (e) => { e.preventDefault(); saved.splice(i, 1); ctx.saveStore(); drawSaved(); }))));
  drawSaved();
  const body = h('div', { class: 'sig' }, list, pad,
    h('div', { class: 'sig-row' }, typed,
      h('button', { type: 'button', class: 'btn', onclick: () => { g.clearRect(0, 0, pad.width, pad.height); typed.value = ''; drawn = false; } }, 'Clear'),
      h('button', { type: 'button', class: 'btn', onclick: () => guard(async () => {
        const [path] = await window.host.openDialog({ title: 'Choose a signature image', multi: false, filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg'] }] });
        if (!path) return;
        const sig = await normalise(await fileDataUrl(path), 900);
        saved.unshift(sig); saved.splice(6); ctx.saveStore();
        use(sig, closer);
      }) }, 'Import image')));
  const r = await dialog({
    title: 'Sign', message: 'This places a picture of your signature. It is not a certificate-based digital signature.', body, wide: true,
    fields: [{ name: 'keep', label: `Remember this signature on this ${window.host.device || 'computer'}`, type: 'checkbox', value: true }],
    actions: [{ id: 'ok', label: 'Use signature', primary: true }],
    onOpen: (_f, done) => closer = done,
  });
  if (!r) return;
  const sig = drawn && trim(pad);
  if (!sig) return toast('Draw or type a signature first.');
  if (r.keep) { saved.unshift(sig); saved.splice(6); ctx.saveStore(); }
  tools.place = sig;
  ctx.setTool('signature');
  toast('Click on the page to place your signature.');
}
