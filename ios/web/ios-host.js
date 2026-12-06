// Gives the reader the same window.host it has on Windows, backed by the native iOS shell (WKWebView).
// Paths are relative to the app's Documents folder, which the Files app shows under AloPatra.
(() => {
  const handlers = {};
  const baseName = (p) => p.split(/[\\/]/).pop();
  const native = (cmd, args = {}) => window.webkit.messageHandlers.alo.postMessage({ cmd, ...args });
  const device = window.__aloDevice || 'iPad';

  const toBase64 = (part) => new Promise((res, rej) => {
    const reader = new FileReader();
    reader.onload = () => res(String(reader.result).split(',')[1] || '');
    reader.onerror = () => rej(reader.error);
    reader.readAsDataURL(new Blob([part]));
  });
  // Send bytes to the native side in pieces small enough for the message channel
  async function put(path, bytes) {
    const size = 3 * 1024 * 1024;
    for (let i = 0, first = true; first || i < bytes.length; i += size, first = false) {
      const error = await native('write', { path, data: await toBase64(bytes.subarray(i, i + size)), first, last: i + size >= bytes.length });
      if (error) throw new Error(error);
    }
  }
  // Unsaved bytes (an export, a print job) are parked in scratch space first
  const park = async (name, bytes) => { const path = 'tmp/' + baseName(name); await put(path, bytes); return path; };

  window.__alo = { emit(channel, value) { handlers[channel]?.(channel === 'fullscreen' ? !!value : value); } };

  window.host = {
    android: true,      // "touch app" layout
    ipad: true,         // no Back button: show an exit cross; Share works for every file
    ios: true,
    device,
    revealLabel: 'Share',
    defaultAppNote: 'To open a PDF here from the Files app, touch and hold it, tap Share, then choose AloPatra. Your files are kept in the Files app under On My ' + device + ', in the AloPatra folder.',
    ready: async () => (await native('ready')).args,
    storeGet: async () => { try { return JSON.parse(await native('storeGet')); } catch { return {}; } },
    storeSet: async (v) => { await native('storeSet', { value: JSON.stringify(v) }); },
    openDialog: async (opts = {}) => {
      if (opts.directory) return [await native('newFolder')];
      const images = !!opts.filters?.[0]?.extensions.includes('png');
      return native('pick', { images, multi: opts.multi !== false });
    },
    saveDialog: async (opts) => native('newPath', { name: baseName(opts.defaultPath || 'Document.pdf') }),
    readFile: async (path) => {
      const r = await fetch('alopatra://app/_file?p=' + encodeURIComponent(path));
      if (!r.ok) throw new Error('The file cannot be read.');
      return new Uint8Array(await r.arrayBuffer());
    },
    writeFile: async (path, bytes) => put(path, bytes),
    writeInto: async (folder, name, bytes) => { const path = folder + '/' + name; await put(path, bytes); return path; },
    exists: async (path) => native('exists', { path }),
    // no discard: files live in the Files app, so removing one from Recent must never delete it
    reveal: async (path) => native('share', { path }),
    share: async (name, bytes) => native('share', { path: await park(name, bytes) }),
    printPdf: async (name, bytes) => native('print', { path: await park(name, bytes) }),
    openExternal: async (url) => native('open', { url }),
    copyText: async (text) => native('copy', { text }),
    capture: async () => {},
    overlay: async (color, symbols) => native('bars', { color, dark: parseInt(String(symbols).slice(1, 3), 16) < 128 }),
    fullscreen: async () => {},
    print: async () => ({ ok: false }),
    closeNow: async () => {},
    pathFor: () => '',
    on: (channel, fn) => { handlers[channel] = fn; },
  };
  document.documentElement.classList.add('android', 'ipad', 'ios'); // "android" is the shared touch layout

  // Hardware keyboard: Command does what Ctrl does on Windows
  const remap = new Set(['s', 'o', 'f', 'p', 'b', 'd', 'k', 'e', 'w', 't', ',', '+', '=', '-', '0']);
  addEventListener('keydown', (e) => {
    if (!e.metaKey || e.ctrlKey || e.__alo) return;
    const key = e.key.toLowerCase(), typing = e.target.closest?.('input, textarea, select, [contenteditable]');
    if (!(remap.has(key) || (!typing && (key === 'z' || key === 'y')))) return;
    e.preventDefault(); e.stopImmediatePropagation();
    const again = new KeyboardEvent('keydown', { key: e.key, code: e.code, ctrlKey: true, shiftKey: e.shiftKey, altKey: e.altKey, bubbles: true, cancelable: true });
    again.__alo = true;
    (e.target || document).dispatchEvent(again);
  }, true);
})();
