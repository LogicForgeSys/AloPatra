import * as pdfjs from '../vendor/pdfjs/pdf.min.mjs';
import { h } from './ui.js';
import { drawLayer } from './annots.js';

pdfjs.GlobalWorkerOptions.workerSrc = new URL('../vendor/pdfjs/pdf.worker.min.mjs', import.meta.url).href;
export { pdfjs };

export const loadPdf = (bytes, password) => pdfjs.getDocument({
  data: bytes.slice(), password,
  cMapUrl: new URL('../vendor/pdfjs/cmaps/', import.meta.url).href, cMapPacked: true,
  standardFontDataUrl: new URL('../vendor/pdfjs/standard_fonts/', import.meta.url).href,
  isEvalSupported: false,
}).promise;

const PT = 96 / 72; // CSS px per PDF point at 100%
const GAP = 18;

export class Viewer {
  constructor(tab, hooks) {
    this.tab = tab;
    this.hooks = hooks;
    this.scale = 1;
    this.fit = hooks.defaultFit || 'width'; // 'width' | 'page' | null
    this.mode = hooks.defaultMode || 'continuous'; // continuous | single | spread | book
    this.rotation = 0;
    this.page = 0;
    this.pages = [];
    this.history = [];
    this.future = [];
    this.el = h('div', { class: 'view', tabindex: '0' });
    this.inner = h('div', { class: 'pages' });
    this.el.append(this.inner);
    this.el.addEventListener('scroll', () => this.onScroll(), { passive: true });
    this.el.addEventListener('wheel', (e) => this.onWheel(e), { passive: false });
    this.resizer = new ResizeObserver(() => { if (this.fit && this.el.clientWidth) this.applyFit(); });
    this.resizer.observe(this.el);
  }

  async setDocument(doc) {
    const keep = this.pages.length ? this.position() : null;
    this.cancelAll();
    this.doc = doc;
    this.pages = [];
    this.textCache = new Map();
    for (let i = 0; i < doc.numPages; i++) {
      const proxy = await doc.getPage(i + 1);
      const vp = proxy.getViewport({ scale: 1 });
      this.pages.push({ index: i, proxy, w: vp.width, h: vp.height, el: null, state: 'empty' });
    }
    this.build();
    if (keep) this.restore(keep);
  }

  cancelAll() {
    this.observer?.disconnect();
    for (const p of this.pages) { p.task?.cancel(); p.textLayer?.cancel(); }
  }

  destroy() { this.cancelAll(); this.resizer.disconnect(); this.el.remove(); }

  build() {
    this.cancelAll();
    this.inner.replaceChildren();
    this.inner.className = 'pages mode-' + this.mode;
    this.observer = new IntersectionObserver((entries) => {
      for (const e of entries) {
        const p = this.pages[+e.target.dataset.page];
        if (e.isIntersecting) this.render(p); else this.release(p);
      }
    }, { root: this.el, rootMargin: '900px 0px' });

    let row = null;
    this.pages.forEach((p, i) => {
      p.el = h('div', { class: 'page', 'data-page': String(i) });
      p.state = 'empty';
      const paired = this.mode === 'spread' || this.mode === 'book';
      const startsRow = !paired || (this.mode === 'spread' ? i % 2 === 0 : i === 0 || i % 2 === 1);
      if (startsRow) { row = h('div', { class: 'row' }); this.inner.append(row); }
      row.append(p.el);
    });
    this.layout();
    for (const p of this.pages) this.observer.observe(p.el);
    this.showSingle();
  }

  dims(p) {
    const turned = this.rotation % 180 !== 0;
    return { w: (turned ? p.h : p.w) * this.scale * PT, h: (turned ? p.w : p.h) * this.scale * PT };
  }

  layout() {
    for (const p of this.pages) {
      const d = this.dims(p);
      p.el.style.width = d.w + 'px';
      p.el.style.height = d.h + 'px';
    }
  }

  applyFit() {
    if (!this.pages.length || !this.el.clientWidth) return;
    const p = this.pages[this.page] || this.pages[0];
    const turned = this.rotation % 180 !== 0;
    const paired = this.mode === 'spread' || this.mode === 'book';
    // In two-page layouts, fit the whole row; page sizes can differ
    const row = paired && p.el ? [...p.el.parentElement.children].map((el) => this.pages[+el.dataset.page]) : [p];
    let w = row.reduce((sum, q) => sum + (turned ? q.h : q.w), 0);
    const ht = Math.max(...row.map((q) => turned ? q.w : q.h));
    if (paired && row.length === 1) w *= 2;
    const availW = this.el.clientWidth - (window.host.android ? 16 : 64) - (paired ? GAP : 0), availH = this.el.clientHeight - 40;
    let s = availW / (w * PT);
    if (this.fit === 'page') s = Math.min(s, availH / (ht * PT));
    else s = Math.min(s, 1.75);
    if (Math.abs(s - this.scale) > 0.004) this.setScale(s, true);
  }

  setScale(s, fromFit = false, anchor) {
    s = Math.min(8, Math.max(0.15, s));
    if (!fromFit) this.fit = null;
    const pos = this.position(anchor);
    this.scale = s;
    this.layout();
    this.restore(pos);
    // Stretch the old bitmaps immediately, re-render sharply once zooming settles
    clearTimeout(this.zoomTimer);
    this.zoomTimer = setTimeout(() => this.refresh(), 140);
    this.hooks.onState();
  }

  setFit(fit) { this.fit = fit; this.applyFit(); this.hooks.onState(); }

  setMode(mode) {
    const page = this.page;
    this.mode = mode;
    this.build();
    this.page = page;
    if (this.fit) { this.scale = 0; this.applyFit(); }
    this.goTo(page, { record: false });
    this.hooks.onState();
  }

  rotate(delta) {
    this.rotation = (this.rotation + delta + 360) % 360;
    this.layout();
    if (this.fit) this.applyFit();
    this.refresh();
  }

  position(anchor) {
    const p = this.pages[this.page];
    if (!p?.el?.offsetHeight) return { page: this.page, fy: 0, fx: 0.5, ay: 0, ax: this.el.clientWidth / 2 };
    const vr = this.el.getBoundingClientRect(), r = p.el.getBoundingClientRect();
    const ax = anchor ? anchor.x - vr.left : vr.width / 2, ay = anchor ? anchor.y - vr.top : 0;
    return { page: this.page, ax, ay, fx: (vr.left + ax - r.left) / r.width, fy: (vr.top + ay - r.top) / r.height };
  }

  restore({ page, ax, ay, fx, fy }) {
    const p = this.pages[Math.min(page, this.pages.length - 1)];
    if (!p) return;
    this.page = p.index;
    this.showSingle();
    const vr = this.el.getBoundingClientRect(), r = p.el.getBoundingClientRect();
    this.el.scrollTop += r.top + fy * r.height - (vr.top + ay);
    this.el.scrollLeft += r.left + fx * r.width - (vr.left + ax);
  }

  showSingle() {
    if (this.mode !== 'single') return;
    [...this.inner.children].forEach((row, i) => row.hidden = i !== this.page);
  }

  goTo(index, { record = true, offset = 0 } = {}) {
    index = Math.max(0, Math.min(this.pages.length - 1, index));
    if (record && index !== this.page) { this.history.push(this.page); this.future = []; }
    this.page = index;
    this.showSingle();
    const p = this.pages[index];
    if (p?.el) {
      const top = p.el.getBoundingClientRect().top - this.el.getBoundingClientRect().top;
      this.el.scrollTop += top - 14 + offset * p.el.offsetHeight;
    }
    this.hooks.onState();
  }

  step(dir) {
    const paired = this.mode === 'spread' || this.mode === 'book';
    this.goTo(this.page + dir * (paired ? 2 : 1), { record: false });
  }
  back() { if (this.history.length) { this.future.push(this.page); this.goTo(this.history.pop(), { record: false }); } }
  forward() { if (this.future.length) { this.history.push(this.page); this.goTo(this.future.pop(), { record: false }); } }

  onScroll() {
    if (this.raf) return;
    this.raf = requestAnimationFrame(() => {
      this.raf = 0;
      if (this.mode !== 'single' && this.el.clientHeight) {
        const vr = this.el.getBoundingClientRect(), line = vr.top + vr.height * 0.35;
        let lo = 0, hi = this.pages.length - 1;
        while (lo < hi) {
          const mid = (lo + hi) >> 1;
          if (this.pages[mid].el.getBoundingClientRect().bottom < line) lo = mid + 1; else hi = mid;
        }
        this.page = lo;
        if (this.el.scrollTop + this.el.clientHeight >= this.el.scrollHeight - 2 && this.el.scrollTop > 0) this.page = this.pages.length - 1;
      }
      this.hooks.onState();
    });
  }

  onWheel(e) {
    if (e.ctrlKey) {
      e.preventDefault();
      this.setScale(this.scale * Math.exp(-e.deltaY * 0.0016), false, { x: e.clientX, y: e.clientY });
    } else if (this.mode === 'single') {
      const atEnd = this.el.scrollTop + this.el.clientHeight >= this.el.scrollHeight - 2;
      const atStart = this.el.scrollTop <= 1;
      if (Date.now() - (this.lastFlip || 0) < 260) return;
      if ((e.deltaY > 0 && atEnd && this.page < this.pages.length - 1) || (e.deltaY < 0 && atStart && this.page > 0)) {
        e.preventDefault();
        this.lastFlip = Date.now();
        this.goTo(this.page + Math.sign(e.deltaY), { record: false });
        this.el.scrollTop = e.deltaY > 0 ? 0 : this.el.scrollHeight;
      }
    }
  }

  refresh() {
    for (const p of this.pages) if (p.state !== 'empty') { p.state = 'stale'; }
    if (!this.el.clientHeight) return;
    const vr = this.el.getBoundingClientRect();
    for (const p of this.pages) {
      if (p.state !== 'stale') continue;
      const r = p.el.getBoundingClientRect();
      if (r.height && r.bottom > vr.top - 900 && r.top < vr.bottom + 900) this.render(p); else this.release(p);
    }
  }

  release(p) {
    if (p.state === 'empty') return;
    p.task?.cancel();
    p.textLayer?.cancel();
    p.el.replaceChildren();
    p.state = 'empty';
    p.textDivs = null;
  }

  async render(p) {
    if (p.state === 'ready' || p.state === 'rendering') return;
    p.task?.cancel();
    p.state = 'rendering';
    const ticket = (p.ticket = (p.ticket || 0) + 1);
    const stale = () => p.ticket !== ticket || p.state === 'empty';
    try {
      const rotation = (p.proxy.rotate + this.rotation) % 360;
      const viewport = p.proxy.getViewport({ scale: this.scale * PT, rotation });
      let ratio = window.devicePixelRatio || 1;
      ratio = Math.min(ratio, Math.sqrt((window.host.android ? 8e6 : 16e6) / (viewport.width * viewport.height))); // cap bitmap size
      const canvas = h('canvas', { class: 'page-canvas' });
      canvas.width = Math.floor(viewport.width * ratio);
      canvas.height = Math.floor(viewport.height * ratio);
      p.task = p.proxy.render({
        canvasContext: canvas.getContext('2d', { alpha: false }), viewport,
        transform: [ratio, 0, 0, ratio, 0, 0],
        annotationMode: pdfjs.AnnotationMode.ENABLE_FORMS,
        annotationStorage: this.doc.annotationStorage,
      });
      await p.task.promise;
      if (stale()) return;

      const textDiv = h('div', { class: 'textLayer' });
      const searchDiv = h('div', { class: 'search-layer' });
      const formDiv = h('div', { class: 'annotationLayer' });
      p.el.style.setProperty('--scale-factor', viewport.scale);
      const text = await this.textContent(p.index);
      p.textLayer = new pdfjs.TextLayer({ textContentSource: text, container: textDiv, viewport });
      p.el.replaceChildren(canvas, searchDiv, textDiv);
      await p.textLayer.render();
      if (stale()) return;
      p.textDivs = p.textLayer.textDivs;
      textDiv.append(h('div', { class: 'endOfContent' }));

      const annotations = await p.proxy.getAnnotations({ intent: 'display' });
      if (stale()) return;
      if (annotations.length) {
        const flat = viewport.clone({ dontFlip: true });
        p.el.append(formDiv);
        const layer = new pdfjs.AnnotationLayer({ div: formDiv, page: p.proxy, viewport: flat });
        await layer.render({
          viewport: flat, div: formDiv, page: p.proxy, annotations, renderForms: true,
          linkService: this.linkService(), annotationStorage: this.doc.annotationStorage,
          imageResourcesPath: 'vendor/pdfjs/web/images/',
        });
        formDiv.addEventListener('input', () => this.hooks.onForm());
        formDiv.addEventListener('change', () => this.hooks.onForm());
      }
      if (stale()) return;
      p.el.append(drawLayer(this, p));
      p.state = 'ready';
      this.hooks.onRendered(p);
    } catch (err) {
      if (err?.name === 'RenderingCancelledException' || err?.name === 'AbortException' || stale()) return;
      console.error(err);
      p.state = 'ready';
      p.el.replaceChildren(h('div', { class: 'page-error' }, 'This page could not be displayed.'));
    }
  }

  async textContent(i) {
    if (!this.textCache.has(i)) this.textCache.set(i, await this.pages[i].proxy.getTextContent());
    return this.textCache.get(i);
  }

  redrawAnnots(index) {
    for (const p of this.pages) {
      if (index != null && p.index !== index) continue;
      const old = p.el?.querySelector('.draw-layer');
      if (old) old.replaceWith(drawLayer(this, p));
    }
  }

  async destinationPage(dest) {
    if (typeof dest === 'string') dest = await this.doc.getDestination(dest);
    if (!Array.isArray(dest)) return null;
    return typeof dest[0] === 'object' ? this.doc.getPageIndex(dest[0]) : dest[0];
  }

  linkService() {
    const go = async (dest) => { const i = await this.destinationPage(dest); if (i != null) this.goTo(i); };
    return {
      externalLinkEnabled: true, externalLinkTarget: 0, isInPresentationMode: false,
      getDestinationHash: () => '#', getAnchorUrl: () => '#', setHash() {}, eventBus: { dispatch() {} },
      goToDestination: go,
      executeNamedAction: (a) => {
        if (a === 'NextPage') this.step(1); else if (a === 'PrevPage') this.step(-1);
        else if (a === 'FirstPage') this.goTo(0); else if (a === 'LastPage') this.goTo(this.pages.length - 1);
      },
      executeSetOCGState() {}, cachePageRef() {},
      addLinkAttributes: (link, url) => {
        link.href = '#';
        link.title = url;
        link.onclick = (e) => { e.preventDefault(); window.host.openExternal(url); };
      },
    };
  }
}
