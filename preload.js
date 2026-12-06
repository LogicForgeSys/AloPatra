const { contextBridge, ipcRenderer, webUtils } = require('electron');
const call = (name) => (...args) => ipcRenderer.invoke(name, ...args);
contextBridge.exposeInMainWorld('host', {
  ready: call('ready'), storeGet: call('store-get'), storeSet: call('store-set'),
  openDialog: call('open-dialog'), saveDialog: call('save-dialog'),
  readFile: call('read-file'), writeFile: call('write-file'), writeInto: call('write-into'),
  exists: call('exists'), reveal: call('reveal'), openExternal: call('open-external'),
  copyText: call('copy-text'), capture: call('capture'),
  overlay: call('overlay'), fullscreen: call('fullscreen'), print: call('print'), closeNow: call('close-now'),
  pathFor: (file) => webUtils.getPathForFile(file),
  on: (channel, fn) => { if (['open-path', 'close-request', 'fullscreen'].includes(channel)) ipcRenderer.on(channel, (_e, ...a) => fn(...a)); },
});
