// 練唱機的 Windows 外殼：開一個視窗載入 app/index.html。
// 歌曲和音檔存在這台電腦的使用者資料夾裡（Electron 的 IndexedDB），不會上傳。
const { app, BrowserWindow, Menu, ipcMain, shell, utilityProcess } = require('electron');
const path = require('path');

if (!app.requestSingleInstanceLock()) app.quit();

let win = null;

function createWindow() {
  win = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 820,
    minHeight: 560,
    backgroundColor: '#1b080c',
    title: '練唱機',
    icon: path.join(__dirname, 'build', 'icon.png'),
    autoHideMenuBar: true,
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, preload: path.join(__dirname, 'preload.js') }
  });
  win.loadFile(path.join(__dirname, 'app', 'index.html'));
  // 外部連結用系統瀏覽器開，視窗本身不會被導到別的網頁
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https:\/\//.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    if (!url.startsWith('file://')) e.preventDefault();
  });
  win.on('closed', () => { win = null; });
}

// ---------- AI 自動對時間 ----------
// 語音辨識在獨立的背景程序裡跑；模型第一次用時從 Hugging Face 下載，存在使用者資料夾。
let aiProc = null;
ipcMain.handle('ai:time', (event, job) => new Promise((resolve, reject) => {
  if (aiProc) aiProc.kill();
  const proc = utilityProcess.fork(path.join(__dirname, 'ai', 'asr-worker.js'), [], { serviceName: '練唱機 AI' });
  aiProc = proc;
  let finished = false;
  proc.on('message', msg => {
    if (msg.type === 'progress') { if (!event.sender.isDestroyed()) event.sender.send('ai:progress', msg); return; }
    finished = true;
    proc.kill();
    if (aiProc === proc) aiProc = null;
    if (msg.type === 'done') resolve({ chunks: msg.chunks, times: msg.times });
    else reject(new Error(msg.message));
  });
  proc.on('exit', () => {
    if (aiProc === proc) aiProc = null;
    if (!finished) reject(new Error('已停止'));
  });
  proc.postMessage(Object.assign({}, job, { cacheDir: path.join(app.getPath('userData'), 'models') }));
}));
ipcMain.handle('ai:cancel', () => { if (aiProc) { aiProc.kill(); aiProc = null; } });

// 日文歌詞 → 羅馬拼音
ipcMain.handle('ja:romaji', (_e, lines) => require('./ai/japanese.js').romajiLines(Array.isArray(lines) ? lines : []));

app.on('second-instance', () => {
  if (win) { if (win.isMinimized()) win.restore(); win.focus(); }
});

app.whenReady().then(() => {
  Menu.setApplicationMenu(null);
  createWindow();
});

app.on('window-all-closed', () => { if (aiProc) aiProc.kill(); app.quit(); });
