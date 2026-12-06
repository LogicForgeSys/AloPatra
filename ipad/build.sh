#!/bin/sh
# Builds the iPad web app into ipad/out/site (host that folder on any HTTPS site). Needs "npm run vendor" first.
set -e
cd "$(dirname "$0")"
rm -rf out && mkdir -p out/site
cp -r ../app/. out/site/
W=out/site
# Safari: compatibility build of pdf.js and only the self-contained OCR engines
cp ../node_modules/pdfjs-dist/legacy/build/pdf.min.mjs ../node_modules/pdfjs-dist/legacy/build/pdf.worker.min.mjs $W/vendor/pdfjs/
find $W/vendor/tess/core -type f ! -name '*.wasm.js' -delete
cp web/ipad-host.js ../android/web/mobile.js $W/js/
cp ../android/web/mobile.css $W/css/
cp web/manifest.webmanifest web/_headers $W/
cp -r web/icons $W/
python3 - "$W" <<'PY'
import sys, os, json, hashlib
root = sys.argv[1]
p = root + '/index.html'
s = open(p, encoding='utf-8').read()
head = '''<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no, viewport-fit=cover">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-title" content="AloPatra">
<meta name="apple-mobile-web-app-status-bar-style" content="default">
<link rel="apple-touch-icon" href="icons/apple-touch-icon.png">
<link rel="manifest" href="manifest.webmanifest">'''
assert '<meta charset="utf-8">' in s
s = s.replace('<meta charset="utf-8">', head)
s = s.replace('<link rel="stylesheet" href="css/app.css">', '<link rel="stylesheet" href="css/app.css">\n<link rel="stylesheet" href="css/mobile.css">')
s = s.replace('<script src="vendor/qpdf/qpdf.js"></script>', '<script src="js/ipad-host.js"></script>\n<script src="vendor/qpdf/qpdf.js"></script>')
open(p, 'w', encoding='utf-8').write(s)
files = []
for d, _, names in os.walk(root):
    for n in names:
        files.append(os.path.relpath(os.path.join(d, n), root).replace(os.sep, '/'))
files = sorted(files)
h = hashlib.sha256()
for f in files: h.update(f.encode()); h.update(open(os.path.join(root, f), 'rb').read())
version = h.hexdigest()[:10]
sw = open('web/sw.js').read().replace('__VERSION__', version).replace('__FILES__', json.dumps(['./'] + files))
open(root + '/sw.js', 'w').write(sw)
print(len(files), 'files, version', version)
PY
du -sh out/site
