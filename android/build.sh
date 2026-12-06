#!/bin/sh
# Builds AloPatra.apk. Needs: JDK, aapt2, dalvik-exchange (dx), zipalign, apksigner, an android.jar, and "npm run vendor".
set -e
cd "$(dirname "$0")"
ANDROID_JAR=${ANDROID_JAR:-/usr/lib/android-sdk/platforms/android-23/android.jar}
DX=${DX:-dalvik-exchange}
rm -rf out && mkdir -p out/assets/www out/classes out/res
cp -r ../app/. out/assets/www/
W=out/assets/www
# phones: use the compatibility build of pdf.js and only the self-contained OCR engines
cp ../node_modules/pdfjs-dist/legacy/build/pdf.min.mjs ../node_modules/pdfjs-dist/legacy/build/pdf.worker.min.mjs $W/vendor/pdfjs/
find $W/vendor/tess/core -type f ! -name '*.wasm.js' -delete
for f in $W/vendor/tess/lang/*.gz; do mv "$f" "$f.bin"; done
cp web/android-host.js web/mobile.js $W/js/
cp web/mobile.css $W/css/
python3 - "$W/index.html" <<'PY'
import sys
p = sys.argv[1]
s = open(p, encoding='utf-8').read()
s = s.replace('<meta charset="utf-8">', '<meta charset="utf-8">\n<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no">')
s = s.replace('<link rel="stylesheet" href="css/app.css">', '<link rel="stylesheet" href="css/app.css">\n<link rel="stylesheet" href="css/mobile.css">')
s = s.replace('<script src="vendor/qpdf/qpdf.js"></script>', '<script src="js/android-host.js"></script>\n<script src="vendor/qpdf/qpdf.js"></script>')
open(p, 'w', encoding='utf-8').write(s)
PY
aapt2 compile --dir res -o out/res/res.zip
aapt2 link -I "$ANDROID_JAR" --manifest AndroidManifest.xml -A out/assets -o out/base.apk out/res/res.zip
javac -nowarn -source 8 -target 8 -bootclasspath "$ANDROID_JAR" -d out/classes java/com/arnob/alopatra/*.java
$DX --dex --min-sdk-version=26 --output=out/classes.dex out/classes
(cd out && zip -q base.apk classes.dex)
zipalign -f 4 out/base.apk out/aligned.apk
[ -f alopatra.keystore ] || keytool -genkeypair -keystore alopatra.keystore -storepass alopatra -keypass alopatra -alias alopatra -keyalg RSA -keysize 2048 -validity 10000 -dname "CN=AloPatra"
apksigner sign --ks alopatra.keystore --ks-pass pass:alopatra --key-pass pass:alopatra --out out/AloPatra.apk out/aligned.apk
apksigner verify out/AloPatra.apk
ls -l out/AloPatra.apk
