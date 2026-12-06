// Renders the two layers of the Android adaptive icon from the Emerald artwork
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path');
const svg = fs.readFileSync(path.join(__dirname, '..', 'build', 'icon.svg'), 'utf8');
const defs = svg.match(/<defs>[\s\S]*<\/defs>/)[0];
const art = svg.slice(svg.indexOf('<path d="M250'), svg.lastIndexOf('</svg>'));
const wrap = (body, box) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${box}" width="432" height="432">${defs}${body}</svg>`;
const layers = {
  ic_background: wrap('<rect width="1024" height="1024" fill="url(#bg)"/><rect width="1024" height="1024" fill="url(#glow)"/>', '0 0 1024 1024'),
  // the artwork sits inside the centre safe zone that launcher masks never cut
  ic_foreground: wrap(art, '-98 -86 1228 1228'),
};
(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 432, height: 432 } });
  for (const [name, body] of Object.entries(layers)) {
    await page.setContent('<style>body{margin:0}svg{display:block}</style>' + body);
    await page.screenshot({ path: path.join(__dirname, 'res', 'mipmap-xxxhdpi', name + '.png'), omitBackground: true });
  }
  await browser.close();
})();
