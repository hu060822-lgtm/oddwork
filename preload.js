// 給畫面用的小橋：只開放 AI 對時間、日文轉羅馬拼音和自動更新
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('singalong', {
  aiTime: job => ipcRenderer.invoke('ai:time', job),
  aiCancel: () => ipcRenderer.invoke('ai:cancel'),
  onAiProgress: cb => {
    const h = (_e, m) => cb(m);
    ipcRenderer.on('ai:progress', h);
    return () => ipcRenderer.removeListener('ai:progress', h);
  },
  romaji: lines => ipcRenderer.invoke('ja:romaji', lines),
  version: () => ipcRenderer.invoke('app:version'),
  updateState: () => ipcRenderer.invoke('update:state'),
  installUpdate: () => ipcRenderer.invoke('update:install'),
  onUpdate: cb => {
    const h = (_e, m) => cb(m);
    ipcRenderer.on('update', h);
    return () => ipcRenderer.removeListener('update', h);
  }
});
