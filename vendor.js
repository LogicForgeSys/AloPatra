// Copies the runtime libraries the app needs from node_modules into app/vendor
const fs = require('fs'), path = require('path');
const root = path.join(__dirname, '..'), nm = path.join(root, 'node_modules'), out = path.join(root, 'app', 'vendor');
const cp = (from, to) => { fs.mkdirSync(path.dirname(path.join(out, to)), { recursive: true }); fs.cpSync(path.join(nm, from), path.join(out, to), { recursive: true }); };
fs.rmSync(out, { recursive: true, force: true });
cp('pdfjs-dist/build/pdf.min.mjs', 'pdfjs/pdf.min.mjs');
cp('pdfjs-dist/build/pdf.worker.min.mjs', 'pdfjs/pdf.worker.min.mjs');
cp('pdfjs-dist/cmaps', 'pdfjs/cmaps');
cp('pdfjs-dist/standard_fonts', 'pdfjs/standard_fonts');
cp('pdfjs-dist/web/pdf_viewer.css', 'pdfjs/web/pdf_viewer.css');
cp('pdfjs-dist/web/images', 'pdfjs/web/images');
cp('pdf-lib/dist/pdf-lib.esm.min.js', 'pdf-lib.js');
cp('@neslinesli93/qpdf-wasm/dist/qpdf.js', 'qpdf/qpdf.js');
cp('@neslinesli93/qpdf-wasm/dist/qpdf.wasm', 'qpdf/qpdf.wasm');
cp('tesseract.js/dist/tesseract.esm.min.js', 'tess/tesseract.esm.min.js');
cp('tesseract.js/dist/worker.min.js', 'tess/worker.min.js');
for (const f of fs.readdirSync(path.join(nm, 'tesseract.js-core'))) if (/lstm\.wasm(\.js)?$|lstm\.js$/.test(f)) cp('tesseract.js-core/' + f, 'tess/core/' + f);
for (const l of ['eng', 'ben']) cp(`@tesseract.js-data/${l}/4.0.0_best_int/${l}.traineddata.gz`, `tess/lang/${l}.traineddata.gz`);
cp('@fontsource-variable/figtree/files/figtree-latin-wght-normal.woff2', 'fonts/figtree.woff2');
cp('@fontsource-variable/newsreader/files/newsreader-latin-opsz-normal.woff2', 'fonts/newsreader.woff2');

const names = ('panel-left chevron-left chevron-right chevron-up chevron-down plus minus x search sun moon save printer ellipsis home file-text folder-open ' +
 'mouse-pointer-2 hand highlighter underline strikethrough spline pen-line pencil eraser square circle slash move-up-right type sticky-note stamp signature image ' +
 'ruler camera paint-bucket shield-ban undo-2 redo-2 rotate-cw rotate-ccw layout-grid bookmark list message-square-text book-open rows-3 columns-2 file ' +
 'maximize minimize presentation volume-2 play pause square-stack skip-back skip-forward focus arrow-down-to-line scan-text lock lock-open scissors merge ' +
 'droplet hash crop info settings keyboard command trash-2 copy download upload file-plus star pin check external-link languages book-a zoom-in zoom-out ' +
 'move-horizontal scan arrow-left arrow-right images package-minus form-input file-output grip-vertical rectangle-horizontal text-select').split(/\s+/);
const icons = {};
for (const n of names) {
  const f = path.join(nm, 'lucide-static', 'icons', n + '.svg');
  if (!fs.existsSync(f)) { console.warn('missing icon', n); continue; }
  icons[n] = fs.readFileSync(f, 'utf8').replace(/^[\s\S]*?<svg[\s\S]*?>/, '').replace(/<\/svg>\s*$/, '').replace(/\s+/g, ' ').trim();
}
fs.writeFileSync(path.join(out, 'icons.js'), 'export default ' + JSON.stringify(icons) + ';\n');
cp('@fontsource/noto-serif-bengali/files/noto-serif-bengali-bengali-600-normal.woff2', 'fonts/bengali.woff2');
console.log('vendor ready');
