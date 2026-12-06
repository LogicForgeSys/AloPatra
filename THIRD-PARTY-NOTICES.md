# Third-party software

AloPatra is built on these open-source projects. Each keeps its own license, and the full license text ships inside the package listed here (`node_modules/<package>/LICENSE`) after `npm install`.

| Project | Used for | License |
|---|---|---|
| [pdf.js](https://github.com/mozilla/pdf.js) (`pdfjs-dist`) | Rendering, text layer, forms | Apache-2.0 |
| [pdf-lib](https://github.com/Hopding/pdf-lib) | Writing annotations and pages | MIT |
| [qpdf-wasm](https://github.com/neslinesli93/qpdf-wasm) (`@neslinesli93/qpdf-wasm`) | Page assembly, AES-256 encryption, optimising | ISC (qpdf itself: Apache-2.0) |
| [Tesseract.js](https://github.com/naptha/tesseract.js) and `tesseract.js-core` | Offline text recognition | Apache-2.0 |
| `@tesseract.js-data/eng`, `@tesseract.js-data/ben` | English and Bangla language data | MIT (Tesseract trained data: Apache-2.0) |
| [Lucide](https://lucide.dev) (`lucide-static`) | Icons | ISC |
| [Figtree](https://fonts.google.com/specimen/Figtree) and [Newsreader](https://fonts.google.com/specimen/Newsreader) (`@fontsource-variable`) | Fonts | SIL OFL 1.1 |
| [Electron](https://www.electronjs.org) and electron-builder | Windows app shell and packaging | MIT |

Run `npm run vendor` to copy the runtime libraries into `app/vendor`. They are not stored in this repository.
