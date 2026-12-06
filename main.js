const { app, BrowserWindow, ipcMain, dialog, shell, protocol, net, clipboard, ClipboardItem, nativeTheme, Menu } = require('electron');
const path = require('path');
const fs = require('fs');
const fsp = fs.promises;
const { pathToFileURL } = require('url');

const APP_DIR = path.join(__dirname, 'app');
protocol.registerSchemesAsPrivileged([{ scheme: 'alopatra', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } }]);
if (process.env.ALOPATRA_USER_DATA) app.setPath('userData', process.env.ALOPATRA_USER_DATA);

let win = null;
let allowClose = false;
let ready = false;
const pending = [];

const pdfArgs = (argv) => argv.slice(1).filter((a) => /\.pdf$/i.test(a) && fs.existsSync(a)).map((a) => path.resolve(a));

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', (_e, argv) => {
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.focus();
    pdfArgs(argv).forEach(openInRenderer);
  });
  app.whenReady().then(start);
}

function openInRenderer(p) {
  if (ready && win) win.webContents.send('open-path', p);
  else pending.push(p);
}

function start() {
  protocol.handle('alopatra', (req) => {
    const rel = decodeURIComponent(new URL(req.url).pathname);
    const file = path.normalize(path.join(APP_DIR, rel));
    if (!file.startsWith(APP_DIR + path.sep)) return new Response('Not found', { status: 404 });
    return net.fetch(pathToFileURL(file).toString());
  });
  Menu.setApplicationMenu(null);
  pending.push(...pdfArgs(process.argv));
  createWindow();
}

function createWindow() {
  const state = readJson('window.json', { width: 1360, height: 880 });
  const dark = nativeTheme.shouldUseDarkColors;
  win = new BrowserWindow({
    width: state.width, height: state.height, x: state.x, y: state.y,
    minWidth: 900, minHeight: 600,
    backgroundColor: dark ? '#0e1412' : '#e1ebe7',
    icon: path.join(__dirname, 'build', 'icon.png'),
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: dark ? '#161e1b' : '#f6faf8', symbolColor: dark ? '#e5efeb' : '#13271f', height: 42 },
    show: false,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, spellcheck: true },
  });
  if (state.maximized) win.maximize();
  win.once('ready-to-show', () => win.show());
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.on('close', (e) => {
    writeJson('window.json', { ...win.getNormalBounds(), maximized: win.isMaximized() });
    if (!allowClose && ready) { e.preventDefault(); win.webContents.send('close-request'); }
  });
  win.on('enter-full-screen', () => win.webContents.send('fullscreen', true));
  win.on('leave-full-screen', () => win.webContents.send('fullscreen', false));
  win.loadURL('alopatra://app/index.html');
}

app.on('window-all-closed', () => app.quit());

function dataPath(n) { return path.join(app.getPath('userData'), n); }
function readJson(n, fallback) { try { return JSON.parse(fs.readFileSync(dataPath(n), 'utf8')); } catch { return fallback; } }
function writeJson(n, v) { try { fs.mkdirSync(app.getPath('userData'), { recursive: true }); fs.writeFileSync(dataPath(n), JSON.stringify(v)); } catch (e) { console.error(e); } }

async function atomicWrite(file, bytes) {
  const tmp = `${file}.${process.pid}.tmp`;
  await fsp.writeFile(tmp, Buffer.from(bytes));
  try { await fsp.rename(tmp, file); }
  catch (e) { await fsp.rm(tmp, { force: true }); throw e; }
}

ipcMain.handle('ready', () => { ready = true; return pending.splice(0); });
ipcMain.handle('store-get', () => readJson('store.json', {}));
ipcMain.handle('store-set', (_e, v) => writeJson('store.json', v));
ipcMain.handle('open-dialog', async (_e, opts = {}) => {
  const r = await dialog.showOpenDialog(win, {
    title: opts.title || 'Open PDF',
    properties: opts.directory ? ['openDirectory', 'createDirectory'] : ['openFile', ...(opts.multi === false ? [] : ['multiSelections'])],
    filters: opts.filters || [{ name: 'PDF documents', extensions: ['pdf'] }],
  });
  return r.canceled ? [] : r.filePaths;
});
ipcMain.handle('save-dialog', async (_e, opts) => {
  const r = await dialog.showSaveDialog(win, { defaultPath: opts.defaultPath, filters: opts.filters || [{ name: 'PDF documents', extensions: ['pdf'] }] });
  return r.canceled ? null : r.filePath;
});
ipcMain.handle('read-file', async (_e, p) => new Uint8Array(await fsp.readFile(p)));
ipcMain.handle('write-file', (_e, p, bytes) => atomicWrite(p, bytes));
ipcMain.handle('write-into', async (_e, dir, name, bytes) => {
  // never overwrites: adds a number if the name is taken
  const safe = path.basename(name);
  const ext = path.extname(safe), stem = safe.slice(0, -ext.length || undefined);
  let target = path.join(dir, safe);
  for (let i = 2; fs.existsSync(target); i++) target = path.join(dir, `${stem} (${i})${ext}`);
  await atomicWrite(target, bytes);
  return target;
});
ipcMain.handle('exists', (_e, p) => fs.existsSync(p));
ipcMain.handle('reveal', (_e, p) => shell.showItemInFolder(p));
ipcMain.handle('open-external', (_e, url) => { if (/^(https?:|mailto:)/i.test(url)) shell.openExternal(url); });
ipcMain.handle('copy-text', (_e, text) => clipboard.writeText(text));
ipcMain.handle('capture', async (_e, r) => {
  const img = await win.webContents.capturePage({ x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) });
  await clipboard.write([new ClipboardItem({ 'image/png': new Blob([img.toPNG()], { type: 'image/png' }) })]);
});
ipcMain.handle('overlay', (_e, color, symbolColor) => { try { win.setTitleBarOverlay({ color, symbolColor, height: 42 }); } catch { /* not supported on this OS */ } });
ipcMain.handle('fullscreen', (_e, on) => win.setFullScreen(on));
ipcMain.handle('print', () => new Promise((resolve) => win.webContents.print({ printBackground: true }, (ok, reason) => resolve({ ok, reason }))));
ipcMain.handle('close-now', () => { allowClose = true; win.close(); });
