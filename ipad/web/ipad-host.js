// Gives the reader the same window.host it has on Windows, backed by the browser (Safari on iPad).
// Files live inside the app (IndexedDB). "Share" hands a copy to the iPad share sheet, which can save it to Files.
(() => {
  const handlers = {};
  const baseName = (p) => p.split(/[\\/]/).pop();
  const mimeOf = (name) => /\.pdf$/i.test(name) ? 'application/pdf' : /\.png$/i.test(name) ? 'image/png' : /\.jpe?g$/i.test(name) ? 'image/jpeg' : /\.(md|txt)$/i.test(name) ? 'text/plain' : 'application/octet-stream';
  const uid = () => Math.random().toString(36).slice(2, 8) + Date.now().toString(36).slice(-4);

  /* ---- storage ---- */
  let dbp;
  const db = () => dbp ||= new Promise((res, rej) => {
    const open = indexedDB.open('alopatra', 1);
    open.onupgradeneeded = () => { open.result.createObjectStore('files'); open.result.createObjectStore('kv'); };
    open.onsuccess = () => res(open.result);
    open.onerror = () => rej(open.error);
  });
  const tx = async (store, mode, fn) => {
    const d = await db();
    return new Promise((res, rej) => {
      const t = d.transaction(store, mode), s = t.objectStore(store);
      let out;
      Promise.resolve(fn(s)).then((r) => { out = r; });
      t.oncomplete = () => res(out);
      t.onerror = t.onabort = () => rej(t.error || new Error('Storage failed.'));
    });
  };
  const req = (r) => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
  const putFile = (path, bytes) => tx('files', 'readwrite', (s) => { s.put(bytes.slice().buffer, path); });
  const getFile = (path) => tx('files', 'readonly', (s) => req(s.get(path)));
  const filesIn = async (prefix) => {
    const names = await tx('files', 'readonly', (s) => req(s.getAllKeys(IDBKeyRange.bound(prefix, prefix + '￿'))));
    return Promise.all(names.map(async (p) => ({ name: baseName(p), bytes: new Uint8Array(await getFile(p)) })));
  };

  /* ---- hand a file over to the share sheet (falls back to a download) ---- */
  async function deliver(files) {
    const list = files.map((f) => new File([f.bytes], f.name, { type: mimeOf(f.name) }));
    if (navigator.canShare?.({ files: list })) {
      try { await navigator.share({ files: list }); return; }
      catch (e) { if (e?.name === 'AbortError') return; }
    }
    for (const file of list) {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(file);
      a.download = file.name;
      document.body.append(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 60000);
    }
  }

  /* ---- file picker ---- */
  function pick(accept, multiple) {
    return new Promise((res) => {
      const input = document.createElement('input');
      input.type = 'file'; input.accept = accept; input.multiple = multiple; input.style.display = 'none';
      input.onchange = () => { res([...input.files]); input.remove(); };
      input.oncancel = () => { res([]); input.remove(); };
      document.body.append(input);
      input.click();
    });
  }

  window.__alo = { emit(channel, value) { handlers[channel]?.(channel === 'fullscreen' ? !!value : value); } };

  window.host = {
    android: true,      // "touch app" layout
    ipad: true,
    device: 'iPad',
    revealLabel: 'Share',
    defaultAppNote: 'iPad does not let web apps become the default PDF app. Open PDFs from inside AloPatra, and use Share to send a finished copy to Files.',
    ready: async () => [],
    storeGet: async () => { try { return (await tx('kv', 'readonly', (s) => req(s.get('store')))) || {}; } catch { return {}; } },
    storeSet: async (v) => { try { await tx('kv', 'readwrite', (s) => { s.put(v, 'store'); }); } catch (e) { console.error(e); } },
    openDialog: async (opts = {}) => {
      if (opts.directory) return ['folder/' + uid()];
      const images = opts.filters?.[0]?.extensions.includes('png');
      const files = await pick(images ? 'image/png,image/jpeg' : 'application/pdf,.pdf', opts.multi !== false);
      const paths = [];
      for (const f of files) {
        const path = `lib/${uid()}/${f.name}`;
        await putFile(path, new Uint8Array(await f.arrayBuffer()));
        paths.push(path);
      }
      return paths;
    },
    saveDialog: async (opts) => `lib/${uid()}/${baseName(opts.defaultPath || 'Document.pdf')}`,
    readFile: async (path) => {
      const data = await getFile(path);
      if (!data) throw new Error('The file cannot be read.');
      return new Uint8Array(data);
    },
    writeFile: async (path, bytes) => { await putFile(path, bytes); },
    writeInto: async (folder, name, bytes) => { const path = `${folder}/${name}`; await putFile(path, bytes); return path; },
    exists: async (path) => (await tx('files', 'readonly', (s) => req(s.count(path)))) > 0,
    discard: async (path) => { try { await tx('files', 'readwrite', (s) => { s.delete(path); }); } catch { /* already gone */ } },
    reveal: async (path) => {
      const folder = path.startsWith('folder/') ? path.slice(0, path.lastIndexOf('/') + 1) : '';
      if (folder) return deliver(await filesIn(folder));
      return deliver([{ name: baseName(path), bytes: await window.host.readFile(path) }]);
    },
    share: async (name, bytes) => deliver([{ name, bytes }]),
    printPdf: async (name, bytes) => deliver([{ name, bytes }]),   // the share sheet has a Print action
    openExternal: async (url) => { window.open(url, '_blank', 'noopener'); },
    copyText: async (text) => { try { await navigator.clipboard.writeText(text); } catch { /* blocked */ } },
    capture: async () => {},
    overlay: async (color) => {
      for (const m of document.querySelectorAll('meta[name=theme-color]')) m.remove();
      const m = document.createElement('meta'); m.name = 'theme-color'; m.content = color; document.head.append(m);
    },
    fullscreen: async () => {},
    print: async () => ({ ok: false }),
    closeNow: async () => {},
    pathFor: () => '',
    on: (channel, fn) => { handlers[channel] = fn; },
  };
  document.documentElement.classList.add('android', 'ipad'); // "android" is the shared touch layout

  // Work offline: the service worker keeps a copy of the whole app
  if ('serviceWorker' in navigator) addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => {}));

  // Keep what people make safe from Safari clearing site data
  navigator.storage?.persist?.().catch(() => {});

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
