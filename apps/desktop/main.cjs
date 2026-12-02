const {app, BrowserWindow, ipcMain, shell} = require('electron');
const path = require('node:path');
const {pathToFileURL} = require('node:url');
const {createManager} = require('./managed/service.cjs');

const setupFile = path.join(__dirname, 'setup.html');
const setupPage = pathToFileURL(setupFile).href;
let setupWindow;
let manager;
let progress = '请选择要使用的记忆库';
let endpoint;
let busy = false;

function showSetup() {
  if (setupWindow && !setupWindow.isDestroyed()) {
    setupWindow.show();
    return;
  }
  setupWindow = new BrowserWindow({
    width: 920, height: 760, title: 'Graphiti 服务中心',
    webPreferences: {preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false}
  });
  setupWindow.webContents.setWindowOpenHandler(() => ({action:'deny'}));
  setupWindow.webContents.on('will-navigate', (event, target) => { if (target !== setupPage) event.preventDefault(); });
  setupWindow.loadFile(setupFile);
}

async function handleSetup(event, action) {
  if (event.senderFrame?.url !== setupPage || event.sender !== setupWindow.webContents) throw Error('无权管理服务');
  if (action === 'status') return {progress, ready: Boolean(endpoint), busy, downloading:manager.downloading};
  if (action === 'pause') return manager.pause();
  if (action === 'logs') return shell.openPath(manager.root);
  if (action === 'start' || action === 'existing') {
    if (busy) return;
    busy = true;
    endpoint = undefined;
    try {
      endpoint = await manager.start(action);
      progress = action === 'existing' ? '已有库工作台已启动，请在「状态」核对 MCP 连接' : '本地记忆服务已就绪';
    } catch (error) {
      progress = error.message;
    } finally {
      busy = false;
    }
    return;
  }
  if (!endpoint) throw Error('请先启动控制台服务');
  if (action === 'browser') return shell.openExternal(endpoint);
  if (action !== 'desktop') throw Error('未知操作');
  const workbench = new BrowserWindow({
    width: 1280, height: 840, webPreferences: {sandbox:true, contextIsolation:true, nodeIntegration:false}
  });
  workbench.webContents.setWindowOpenHandler(() => ({action:'deny'}));
  workbench.webContents.on('will-navigate', (event,target) => {
    if (new URL(target).origin !== endpoint) event.preventDefault();
  });
  await workbench.loadURL(endpoint);
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', showSetup);
  app.whenReady().then(() => {
    manager = createManager(app, text => { progress = text; });
    ipcMain.handle('setup', handleSetup);
    showSetup();
  });
  app.on('window-all-closed', () => app.quit());
}
