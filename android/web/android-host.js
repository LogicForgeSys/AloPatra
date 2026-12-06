// Gives the reader the same window.host it has on Windows, backed by the Android bridge (window.AloNative)
(() => {
  const native = window.AloNative;
  const handlers = {}, waiting = new Map(), utterances = new Map();
  let seq = 0;
  window.__alo = {
    emit(channel, value) { handlers[channel]?.(channel === 'fullscreen' ? !!value : value); },
    resolve(id, result) { waiting.get(id)?.(result); waiting.delete(id); },
    spoken(id) { const u = utterances.get(id); utterances.delete(id); u?.onend?.(); },
  };
  const ask = (fn) => new Promise((res) => { const id = 'r' + (++seq); waiting.set(id, res); fn(id); });
  const mimeOf = (name) => /\.pdf$/i.test(name) ? 'application/pdf' : /\.png$/i.test(name) ? 'image/png' : /\.jpe?g$/i.test(name) ? 'image/jpeg' : /\.(md|txt)$/i.test(name) ? 'text/plain' : 'application/octet-stream';
  const baseName = (p) => p.split(/[\\/]/).pop();

  // Send bytes to the native side in pieces small enough for the bridge
  function stage(bytes) {
    const size = 384 * 1024;
    for (let i = 0, first = true; first || i < bytes.length; i += size, first = false) {
      const part = bytes.subarray(i, i + size);
      let bin = '';
      for (let k = 0; k < part.length; k += 0x8000) bin += String.fromCharCode.apply(null, part.subarray(k, k + 0x8000));
      const error = native.writeChunk(btoa(bin), first);
      if (error) throw new Error(error);
    }
  }

  window.host = {
    android: true,
    device: 'phone',
    revealLabel: 'Share',
    ready: async () => JSON.parse(native.ready()),
    storeGet: async () => { try { return JSON.parse(native.storeGet()); } catch { return {}; } },
    storeSet: async (v) => native.storeSet(JSON.stringify(v)),
    openDialog: (opts = {}) => {
      if (opts.directory) return ask((id) => native.pickFolder(id));
      const images = opts.filters?.[0]?.extensions.includes('png');
      return ask((id) => native.pickFiles(id, images ? 'image/*' : 'application/pdf', opts.multi !== false));
    },
    saveDialog: async (opts) => {
      const name = baseName(opts.defaultPath || 'Document.pdf');
      return (await ask((id) => native.createFile(id, name, mimeOf(name))))[0] || null;
    },
    readFile: async (path) => {
      const r = await fetch('/_file?p=' + encodeURIComponent(path));
      if (!r.ok) throw new Error('The file cannot be read.');
      return new Uint8Array(await r.arrayBuffer());
    },
    writeFile: async (path, bytes) => {
      stage(bytes);
      const error = native.writeCommit(path);
      if (error) throw new Error(error);
    },
    writeInto: async (folder, name, bytes) => {
      stage(bytes);
      const path = native.writeInto(folder, name, mimeOf(name));
      if (!path) throw new Error('Could not write into that folder.');
      return path;
    },
    exists: async (path) => native.exists(path),
    reveal: async (path) => {
      if (!/\.pdf$/i.test(path)) return;
      stage(await window.host.readFile(path));
      native.shareStaged(baseName(path));
    },
    share: async (name, bytes) => { stage(bytes); native.shareStaged(name); },
    printPdf: async (name, bytes) => { stage(bytes); native.printStaged(name); },
    openExternal: async (url) => native.openExternal(url),
    copyText: async (text) => native.copyText(text),
    capture: async () => {},
    overlay: async (color, symbols) => {
      // dark symbols are needed on light bars
      native.bars(color, parseInt(symbols.slice(1, 3), 16) < 128);
    },
    fullscreen: async (on) => native.fullscreen(!!on),
    print: async () => ({ ok: false }),
    closeNow: async () => native.close(),
    pathFor: () => '',
    on: (channel, fn) => { handlers[channel] = fn; },
  };

  // Android's WebView has no speech engine of its own, so route read-aloud to the system voice
  const speech = {
    speak(u) {
      const id = 'u' + (++seq);
      utterances.set(id, u);
      if (!native.speak(id, u.text, u.rate || 1, u.voice?.name || '')) utterances.delete(id);
    },
    cancel() { utterances.clear(); native.stopSpeaking(); },
    getVoices() { try { return JSON.parse(native.voices()).map((name) => ({ name })); } catch { return []; } },
  };
  Object.defineProperty(window, 'speechSynthesis', { value: speech, configurable: true });
  window.SpeechSynthesisUtterance = class { constructor(text) { this.text = text; this.rate = 1; } };
  document.documentElement.classList.add('android');
})();
