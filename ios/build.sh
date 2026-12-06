#!/bin/sh
# Prepares ios/www (the web app inside the iOS shell). Needs "npm run vendor" first.
# On a Mac: brew install xcodegen && cd ios && xcodegen generate && open AloPatra.xcodeproj
set -e
cd "$(dirname "$0")"
rm -rf www && mkdir -p www
cp -r ../app/. www/
W=www
# compatibility build of pdf.js and only the self-contained OCR engines
cp ../node_modules/pdfjs-dist/legacy/build/pdf.min.mjs ../node_modules/pdfjs-dist/legacy/build/pdf.worker.min.mjs $W/vendor/pdfjs/
find $W/vendor/tess/core -type f ! -name '*.wasm.js' -delete
cp web/ios-host.js web/mobile.js $W/js/
cp web/mobile.css $W/css/
python3 - "$W/index.html" <<'PY'
import sys
p = sys.argv[1]
s = open(p, encoding='utf-8').read()
s = s.replace('<meta charset="utf-8">', '<meta charset="utf-8">\n<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no">')
s = s.replace("'self'", "'self' alopatra:")
s = s.replace('<link rel="stylesheet" href="css/app.css">', '<link rel="stylesheet" href="css/app.css">\n<link rel="stylesheet" href="css/mobile.css">')
assert '<script src="vendor/qpdf/qpdf.js"></script>' in s
s = s.replace('<script src="vendor/qpdf/qpdf.js"></script>', '<script src="js/ios-host.js"></script>\n<script src="vendor/qpdf/qpdf.js"></script>')
open(p, 'w', encoding='utf-8').write(s)
PY
du -sh www
