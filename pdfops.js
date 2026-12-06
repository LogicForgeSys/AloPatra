import * as PL from '../vendor/pdf-lib.js';
import { wrapText, arrowHead, squigglePoints, bounds, measureLabel } from './annots.js';
const { PDFDocument, PDFName, PDFHexString, PDFRawStream, PDFArray, PDFDict, PDFRef, StandardFonts, decodePDFRawStream, degrees } = PL;
export { PL };

/* ---------- qpdf: page assembly, encryption, optimisation ---------- */
export async function qpdf(args, files) {
  let log = '';
  const mod = await window.Module({
    locateFile: () => new URL('../vendor/qpdf/qpdf.wasm', import.meta.url).href,
    noInitialRun: true, print: (t) => { log += t + '\n'; }, printErr: (t) => { log += t + '\n'; },
  });
  for (const [name, bytes] of Object.entries(files)) mod.FS.writeFile(name, bytes.slice());
  let code = 0;
  try { code = mod.callMain([...args, 'out.pdf']) ?? 0; } catch (e) { code = e.status ?? 2; }
  // 0 = success, 3 = success with warnings
  if (code !== 0 && code !== 3) throw new Error(log.includes('invalid password') ? 'Wrong password.' : 'The PDF could not be processed. ' + log.split('\n')[0]);
  return mod.FS.readFile('out.pdf');
}
export const decrypt = (bytes, password) => qpdf([`--password=${password}`, '--decrypt', 'in.pdf'], { 'in.pdf': bytes });
export const encrypt = (bytes, password) => qpdf(['in.pdf', '--encrypt', password, password + '·owner·' + Math.random().toString(36).slice(2), '256', '--'], { 'in.pdf': bytes });
export const optimise = (bytes) => qpdf(['in.pdf', '--object-streams=generate', '--compress-streams=y', '--recompress-flate', '--compression-level=9'], { 'in.pdf': bytes });

/**
 * Build a new document from a page plan.
 * plan: [{ file: name, page: zeroBasedIndex, rotate: 0|90|180|270 }]; files must include "in.pdf" (the primary document).
 */
export function assemble(files, plan, primary = 'in.pdf') {
  const spec = [];
  for (const item of plan) {
    const last = spec[spec.length - 1];
    if (last && last.file === item.file) last.pages.push(item.page + 1);
    else spec.push({ file: item.file, pages: [item.page + 1] });
  }
  const rotations = {};
  plan.forEach((item, i) => { if (item.rotate) (rotations[item.rotate] ||= []).push(i + 1); });
  const args = [primary,
    ...Object.entries(rotations).map(([deg, pages]) => `--rotate=+${deg}:${pages.join(',')}`),
    '--pages', ...spec.flatMap((s) => [s.file, s.pages.join(',')]), '--'];
  return qpdf(args, files);
}

export async function blankPdf(w, h) {
  const d = await PDFDocument.create();
  d.addPage([w, h]);
  return d.save();
}

export const load = (bytes) => PDFDocument.load(bytes, { updateMetadata: false });

/* ---------- drawing into PDF pages ---------- */
const n = (v) => (Math.round(v * 1000) / 1000).toString();
const rgbOf = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);

// pdf.js viewport transform maps PDF space -> view space; we draw in view space, so invert it
export function inverse([a, b, c, d, e, f]) {
  const det = a * d - b * c;
  return [d / det, -b / det, -c / det, a / det, (c * f - d * e) / det, (b * e - a * f) / det];
}
const apply = ([a, b, c, d, e, f], [x, y]) => [a * x + c * y + e, b * x + d * y + f];

async function textImage(text, size, color, bold) {
  const k = 4, c = document.createElement('canvas'), g = c.getContext('2d');
  const font = `${bold ? 700 : 400} ${size * k}px Helvetica, Arial, "Nirmala UI", sans-serif`;
  g.font = font;
  c.width = Math.ceil(g.measureText(text).width) + 4;
  c.height = Math.ceil(size * k * 1.4);
  g.font = font; g.fillStyle = color; g.textBaseline = 'alphabetic';
  g.fillText(text, 2, size * k);
  return { url: c.toDataURL('image/png'), w: c.width / k, h: c.height / k, baseline: size, pad: 2 / k };
}

export class Painter {
  constructor(doc) { this.doc = doc; this.fonts = {}; this.images = new Map(); this.count = 0; }

  async font(bold) {
    const key = bold ? 'bold' : 'regular';
    return this.fonts[key] ||= await this.doc.embedFont(bold ? StandardFonts.HelveticaBold : StandardFonts.Helvetica);
  }

  async image(dataUrl) {
    if (!this.images.has(dataUrl)) this.images.set(dataUrl, dataUrl.startsWith('data:image/jpeg') ? await this.doc.embedJpg(dataUrl) : await this.doc.embedPng(dataUrl));
    return this.images.get(dataUrl);
  }

  canvas(inv) {
    const painter = this;
    const ops = [`q ${inv.map(n).join(' ')} cm`];
    const res = { ExtGState: {}, XObject: {}, Font: {} };
    const pts = (list) => list.map(([x, y], i) => `${n(x)} ${n(y)} ${i ? 'l' : 'm'}`).join(' ');
    const colour = (hex, op) => `${rgbOf(hex).map(n).join(' ')} ${op}`;
    const c = {
      ops, res,
      save() { ops.push('q'); },
      restore() { ops.push('Q'); },
      alpha(a, blend) {
        const name = `G${++painter.count}`;
        res.ExtGState[name] = { Type: 'ExtGState', ca: a, CA: a, ...(blend ? { BM: blend } : {}) };
        ops.push(`/${name} gs`);
      },
      fillRect(x, y, w, h, color) { ops.push(`${colour(color, 'rg')} ${n(x)} ${n(y)} ${n(w)} ${n(h)} re f`); },
      strokeRect(x, y, w, h, color, width) { ops.push(`${colour(color, 'RG')} ${n(width)} w ${n(x)} ${n(y)} ${n(w)} ${n(h)} re S`); },
      poly(list, color, width) { ops.push(`${colour(color, 'RG')} ${n(width)} w 1 J 1 j ${pts(list.length === 1 ? [list[0], list[0]] : list)} S`); },
      fillPoly(list, color) { ops.push(`${colour(color, 'rg')} ${pts(list)} h f`); },
      ellipse(cx, cy, rx, ry, color, width, fill) {
        const k = 0.5522847;
        ops.push(`${colour(color, 'RG')} ${colour(color, 'rg')} ${n(width)} w ${n(cx + rx)} ${n(cy)} m`,
          `${n(cx + rx)} ${n(cy + ry * k)} ${n(cx + rx * k)} ${n(cy + ry)} ${n(cx)} ${n(cy + ry)} c`,
          `${n(cx - rx * k)} ${n(cy + ry)} ${n(cx - rx)} ${n(cy + ry * k)} ${n(cx - rx)} ${n(cy)} c`,
          `${n(cx - rx)} ${n(cy - ry * k)} ${n(cx - rx * k)} ${n(cy - ry)} ${n(cx)} ${n(cy - ry)} c`,
          `${n(cx + rx * k)} ${n(cy - ry)} ${n(cx + rx)} ${n(cy - ry * k)} ${n(cx + rx)} ${n(cy)} c`, fill ? 'B' : 'S');
      },
      async draw(dataUrl, x, y, w, h) {
        const img = await painter.image(dataUrl);
        const name = `I${++painter.count}`;
        res.XObject[name] = img.ref;
        ops.push(`q ${n(w)} 0 0 ${n(-h)} ${n(x)} ${n(y + h)} cm /${name} Do Q`);
      },
      // y is the baseline. align: 'left' | 'center' | 'right'. angle in degrees (counter-clockwise on screen)
      async text(str, x, y, size, color, { bold = false, align = 'left', angle = 0 } = {}) {
        if (!str) return;
        const font = await painter.font(bold);
        const shift = (w) => (align === 'center' ? w / 2 : align === 'right' ? w : 0);
        const rad = angle * Math.PI / 180, cos = Math.cos(rad), sin = Math.sin(rad);
        try {
          const encoded = font.encodeText(str).toString();
          const w = font.widthOfTextAtSize(str, size), name = `F${bold ? 'B' : 'R'}`;
          res.Font[name] = font.ref;
          ops.push(`BT /${name} ${n(size)} Tf ${colour(color, 'rg')} ${n(cos)} ${n(-sin)} ${n(-sin)} ${n(-cos)} ${n(x - shift(w) * cos)} ${n(y + shift(w) * sin)} Tm ${encoded} Tj ET`);
        } catch {
          // Characters outside the built-in font (e.g. Bangla) are drawn as an image
          const t = await textImage(str, size, color, bold);
          ops.push(`q ${n(cos)} ${n(-sin)} ${n(sin)} ${n(cos)} ${n(x)} ${n(y)} cm`);
          await c.draw(t.url, -shift(t.w) - t.pad, -t.baseline, t.w, t.h);
          ops.push('Q');
        }
      },
      form(bbox) {
        ops.push('Q');
        const resources = Object.fromEntries(Object.entries(res).filter(([, v]) => Object.keys(v).length));
        return painter.doc.context.register(painter.doc.context.flateStream(ops.join('\n'), { Type: 'XObject', Subtype: 'Form', FormType: 1, BBox: bbox, Resources: resources }));
      },
    };
    return c;
  }

  // Draw a form XObject on top of the page content
  stamp(page, formRef) {
    const { context } = this.doc;
    if (!page.__wrapped) {
      page.node.normalize();
      const push = context.register(context.contentStream([PL.pushGraphicsState()]));
      const pop = context.register(context.contentStream([PL.popGraphicsState()]));
      page.node.wrapContentStreams(push, pop);
      page.__wrapped = true;
    }
    const key = page.node.newXObject('AloPatra', formRef);
    page.node.addContentStream(context.register(context.contentStream([PL.pushGraphicsState(), PL.drawObject(key), PL.popGraphicsState()])));
  }
}

async function paintAnnot(c, a) {
  c.save();
  const op = a.opacity ?? 1;
  if (a.type === 'highlight') c.alpha(op, 'Multiply'); else if (a.type === 'marker') c.alpha(op, 'Multiply'); else c.alpha(op);
  const width = a.width || 1.2;
  switch (a.type) {
    case 'highlight': for (const r of a.rects) c.fillRect(...r, a.color); break;
    case 'underline': for (const [x, y, w, h] of a.rects) c.poly([[x, y + h - 1], [x + w, y + h - 1]], a.color, 1.2); break;
    case 'strikeout': for (const [x, y, w, h] of a.rects) c.poly([[x, y + h * 0.55], [x + w, y + h * 0.55]], a.color, 1.2); break;
    case 'squiggly': for (const r of a.rects) c.poly(squigglePoints(r), a.color, 1); break;
    case 'ink': case 'marker': for (const p of a.paths) c.poly(p, a.color, width); break;
    case 'rect': if (a.fill) c.fillRect(a.x, a.y, a.w, a.h, a.color); c.strokeRect(a.x, a.y, a.w, a.h, a.color, width); break;
    case 'ellipse': c.ellipse(a.x + a.w / 2, a.y + a.h / 2, a.w / 2, a.h / 2, a.color, width, a.fill); break;
    case 'line': case 'arrow': case 'measure':
      c.poly([[a.x1, a.y1], [a.x2, a.y2]], a.color, width);
      if (a.type === 'arrow') c.poly(arrowHead(a), a.color, width);
      if (a.type === 'measure') {
        for (const [x, y] of [[a.x1, a.y1], [a.x2, a.y2]]) c.ellipse(x, y, 2.2, 2.2, a.color, 0.5, true);
        await c.text(measureLabel(a), (a.x1 + a.x2) / 2, (a.y1 + a.y2) / 2 - 5, 10, a.color, { align: 'center' });
      }
      break;
    case 'text': {
      const lines = wrapText(a.text, a.fontSize, a.w - 4);
      for (let i = 0; i < lines.length; i++) await c.text(lines[i], a.x + 2, a.y + a.fontSize * (0.95 + i * 1.25), a.fontSize, a.color);
      break;
    }
    case 'note':
      c.fillPoly([[a.x, a.y], [a.x + 20, a.y], [a.x + 20, a.y + 14], [a.x + 14, a.y + 20], [a.x, a.y + 20]], a.color);
      for (const [dy, len] of [[6, 12], [10, 12], [14, 6]]) c.poly([[a.x + 4, a.y + dy], [a.x + 4 + len, a.y + dy]], '#5c4a00', 1.1);
      break;
    case 'stamp': {
      c.strokeRect(a.x + 1.5, a.y + 1.5, a.w - 3, a.h - 3, a.color, 2.5);
      const big = Math.min(a.h * (a.sub ? 0.46 : 0.58), (a.w - 16) / (a.label.length * 0.68));
      await c.text(a.label, a.x + a.w / 2, a.y + a.h * (a.sub ? 0.52 : 0.69), big, a.color, { bold: true, align: 'center' });
      if (a.sub) await c.text(a.sub, a.x + a.w / 2, a.y + a.h * 0.82, a.h * 0.2, a.color, { align: 'center' });
      break;
    }
    case 'image': await c.draw(a.dataUrl, a.x, a.y, a.w, a.h); break;
    case 'whiteout': c.fillRect(a.x, a.y, a.w, a.h, a.color); break;
    case 'redact': c.strokeRect(a.x, a.y, a.w, a.h, '#ff3b30', 1.5); break; // only a mark until applied
  }
  c.restore();
}

const SUBTYPES = { highlight: 'Highlight', underline: 'Underline', strikeout: 'StrikeOut', squiggly: 'Squiggly', ink: 'Ink', marker: 'Ink', rect: 'Square', ellipse: 'Circle', line: 'Line', arrow: 'Line', measure: 'Line', text: 'FreeText', note: 'Text' };

/** Write annotations into a PDF. viewports[i] is the pdf.js scale-1 viewport of page i. */
export async function writeAnnots(bytes, annots, viewports, { flatten = false } = {}) {
  const doc = await load(bytes);
  const painter = new Painter(doc);
  const pages = doc.getPages();
  for (const a of annots) {
    const page = pages[a.page];
    if (!page) continue;
    const inv = inverse(viewports[a.page].transform);
    const canvas = painter.canvas(inv);
    await paintAnnot(canvas, a);
    const b = bounds(a);
    const m = a.type === 'measure' ? 40 : 3;
    const corners = [[b.x - m, b.y - m], [b.x + b.w + m, b.y - m], [b.x - m, b.y + b.h + m], [b.x + b.w + m, b.y + b.h + m]].map((p) => apply(inv, p));
    const xs = corners.map((p) => p[0]), ys = corners.map((p) => p[1]);
    const rect = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
    const form = canvas.form(rect);
    if (flatten) { painter.stamp(page, form); continue; }

    const dict = {
      Type: 'Annot', Subtype: SUBTYPES[a.type] || 'Stamp', Rect: rect, F: 4, AP: { N: form },
      NM: PDFHexString.fromText(a.id), T: PDFHexString.fromText(a.author || 'AloPatra'),
      Contents: PDFHexString.fromText(a.text || a.comment || a.label || ''),
      C: rgbOf(a.color || '#000000'), CA: a.opacity ?? 1,
      AloPatraData: doc.context.register(doc.context.flateStream(new TextEncoder().encode(JSON.stringify(a)))),
    };
    if (a.rects) dict.QuadPoints = a.rects.flatMap(([x, y, w, h]) => [[x, y], [x + w, y], [x, y + h], [x + w, y + h]].flatMap((p) => apply(inv, p)));
    if (a.paths) dict.InkList = a.paths.map((p) => p.flatMap((q) => apply(inv, q)));
    if (a.x1 != null) dict.L = [...apply(inv, [a.x1, a.y1]), ...apply(inv, [a.x2, a.y2])];
    if (a.type === 'text') dict.DA = PL.PDFString.of(`/Helv ${a.fontSize} Tf ${rgbOf(a.color).map(n).join(' ')} rg`);
    if (a.type === 'note') dict.Name = 'Note';
    page.node.addAnnot(doc.context.register(doc.context.obj(dict)));
  }
  // Uncompressed objects keep the "AloPatraData" marker findable when the file is reopened
  return doc.save({ useObjectStreams: false });
}

/** Pull AloPatra's own annotations back out of a saved file so they stay editable. */
export async function readAnnots(bytes) {
  const needle = new TextEncoder().encode('/AloPatraData');
  let found = false;
  for (let i = bytes.indexOf(47); i >= 0 && !found; i = bytes.indexOf(47, i + 1)) found = needle.every((b, j) => bytes[i + j] === b);
  if (!found) return { bytes, annots: [] };
  const doc = await load(bytes);
  const annots = [];
  doc.getPages().forEach((page, index) => {
    const list = page.node.Annots();
    if (!list) return;
    for (let i = list.size() - 1; i >= 0; i--) {
      const ref = list.get(i);
      const dict = doc.context.lookup(ref);
      const data = dict instanceof PDFDict && dict.lookup(PDFName.of('AloPatraData'));
      if (!(data instanceof PDFRawStream)) continue;
      try {
        const a = JSON.parse(new TextDecoder().decode(decodePDFRawStream(data).decode()));
        annots.unshift({ ...a, page: index });
      } catch { continue; }
      const ap = dict.lookup(PDFName.of('AP'));
      if (ap instanceof PDFDict && ap.get(PDFName.of('N')) instanceof PDFRef) doc.context.delete(ap.get(PDFName.of('N')));
      doc.context.delete(dict.get(PDFName.of('AloPatraData')));
      if (ref instanceof PDFRef) doc.context.delete(ref);
      list.remove(i);
    }
  });
  return { bytes: await doc.save(), annots };
}

/* ---------- document-wide tools ---------- */
export async function decorate(bytes, viewports, indices, painterFn) {
  const doc = await load(bytes);
  const painter = new Painter(doc);
  const pages = doc.getPages();
  for (const i of indices) {
    const vp = viewports[i];
    const canvas = painter.canvas(inverse(vp.transform));
    await painterFn(canvas, { index: i, w: vp.width, h: vp.height, total: pages.length });
    const box = pages[i].getMediaBox();
    painter.stamp(pages[i], canvas.form([box.x, box.y, box.x + box.width, box.y + box.height]));
  }
  return doc.save();
}

export async function cropPages(bytes, viewports, indices, rect) {
  const doc = await load(bytes);
  const base = viewports[indices.base];
  for (const i of indices.list) {
    const vp = viewports[i], inv = inverse(vp.transform);
    // Keep the same relative area on pages of other sizes
    const sx = vp.width / base.width, sy = vp.height / base.height;
    const a = apply(inv, [rect.x * sx, rect.y * sy]), b = apply(inv, [(rect.x + rect.w) * sx, (rect.y + rect.h) * sy]);
    doc.getPage(i).setCropBox(Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.abs(b[0] - a[0]), Math.abs(b[1] - a[1]));
  }
  return doc.save();
}

export async function setMetadata(bytes, m) {
  const doc = await load(bytes);
  doc.setTitle(m.title); doc.setAuthor(m.author); doc.setSubject(m.subject);
  doc.setKeywords(m.keywords ? [m.keywords] : []);
  doc.setModificationDate(new Date());
  return doc.save();
}

export async function flattenForms(bytes) {
  const doc = await load(bytes);
  doc.getForm().flatten();
  return doc.save();
}

export async function imagesToPdf(images) { // [{bytes, type:'png'|'jpg'}]
  const doc = await PDFDocument.create();
  for (const im of images) {
    const img = im.type === 'png' ? await doc.embedPng(im.bytes) : await doc.embedJpg(im.bytes);
    const k = Math.min(1, 842 / Math.max(img.width, img.height));
    const w = img.width * k, h = img.height * k;
    doc.addPage([w, h]).drawImage(img, { x: 0, y: 0, width: w, height: h });
  }
  return doc.save();
}

/**
 * Rebuild a document, replacing selected pages with flat images.
 * replacements: Map pageIndex -> { jpeg: dataUrl, w, h }
 * Only objects reachable from kept pages are copied, so replaced content is really gone.
 */
export async function replaceWithImages(bytes, replacements) {
  const src = await load(bytes);
  try { src.getForm().flatten(); } catch { /* damaged form: fields are dropped below */ }
  src.getPages().forEach((page, i) => {
    const list = page.node.Annots();
    if (!list) return;
    if (replacements.has(i)) { page.node.delete(PDFName.of('Annots')); return; }
    for (let j = list.size() - 1; j >= 0; j--) {
      const d = src.context.lookup(list.get(j));
      const type = d instanceof PDFDict && String(d.get(PDFName.of('Subtype')));
      if (type === '/Link' || type === '/Widget') list.remove(j); // these can reference removed pages
    }
  });
  const out = await PDFDocument.create();
  const keep = src.getPageIndices().filter((i) => !replacements.has(i));
  const copied = await out.copyPages(src, keep);
  let next = 0;
  for (const i of src.getPageIndices()) {
    const r = replacements.get(i);
    if (!r) { out.addPage(copied[next++]); continue; }
    const img = await out.embedJpg(r.jpeg);
    out.addPage([r.w, r.h]).drawImage(img, { x: 0, y: 0, width: r.w, height: r.h });
  }
  return out.save();
}

export async function renderPage(page, dpi) {
  const viewport = page.getViewport({ scale: dpi / 72 });
  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(viewport.width);
  canvas.height = Math.ceil(viewport.height);
  await page.render({ canvasContext: canvas.getContext('2d', { alpha: false }), viewport, intent: 'print' }).promise;
  return canvas;
}
