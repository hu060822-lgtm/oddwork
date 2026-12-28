// 練唱機的 Windows 外殼：開一個視窗載入 app/index.html。
// 歌曲和音檔存在這台電腦的使用者資料夾裡（Electron 的 IndexedDB），不會上傳。
const { app, BrowserWindow, Menu, ipcMain, shell, utilityProcess } = require('electron');
const path = require('path');
const fs = require('fs');

if (!app.requestSingleInstanceLock()) app.quit();

let win = null;

// 記住視窗大小和位置
const stateFile = () => path.join(app.getPath('userData'), 'window.json');
function loadBounds() {
  try { return JSON.parse(fs.readFileSync(stateFile(), 'utf8')); } catch (_) { return {}; }
}
function saveBounds() {
  if (!win) return;
  try { fs.writeFileSync(stateFile(), JSON.stringify(Object.assign(win.getNormalBounds(), { max: win.isMaximized() }))); } catch (_) { /* 存不了就算了 */ }
}

function createWindow() {
  const b = loadBounds();
  win = new BrowserWindow({
    width: b.width || 1280,
    height: b.height || 820,
    x: b.x,
    y: b.y,
    minWidth: 820,
    minHeight: 560,
    backgroundColor: '#1b080c',
    title: '練唱機',
    icon: path.join(__dirname, 'build', 'icon.png'),
    autoHideMenuBar: true,
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, preload: path.join(__dirname, 'preload.js') }
  });
  if (b.max) win.maximize();
  win.on('close', saveBounds);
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

// ---------- 自動更新 ----------
// 安裝版每次開啟（之後每 6 小時）會到 GitHub Releases 檢查新版，有就在背景下載，關掉程式時安裝。
// 免安裝版沒辦法自己更新，只會提醒有新版。
let updateState = null;
function sendUpdate(m) {
  updateState = m;
  if (win && !win.webContents.isDestroyed()) win.webContents.send('update', m);
}
function setupUpdates() {
  if (!app.isPackaged) return;
  let autoUpdater;
  try { autoUpdater = require('electron-updater').autoUpdater; } catch (_) { return; }
  const portable = !!process.env.PORTABLE_EXECUTABLE_DIR;
  autoUpdater.autoDownload = !portable;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.on('update-available', i => sendUpdate(portable ? { state: 'portable', version: i.version } : { state: 'downloading', version: i.version, percent: 0 }));
  autoUpdater.on('download-progress', p => sendUpdate(Object.assign({}, updateState, { state: 'downloading', percent: p.percent })));
  autoUpdater.on('update-downloaded', i => sendUpdate({ state: 'ready', version: i.version }));
  autoUpdater.on('error', () => { /* 沒網路或 GitHub 連不上時，下次再試 */ });
  const check = () => autoUpdater.checkForUpdates().catch(() => {});
  check();
  setInterval(check, 6 * 3600 * 1000);
  ipcMain.handle('update:install', () => { if (!portable) autoUpdater.quitAndInstall(); });
}
ipcMain.handle('update:state', () => updateState);
ipcMain.handle('app:version', () => app.getVersion());

app.whenReady().then(() => {
  Menu.setApplicationMenu(null);
  createWindow();
  setupUpdates();
});

app.on('window-all-closed', () => { if (aiProc) aiProc.kill(); app.quit(); });
