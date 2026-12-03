const {app, BrowserWindow, ipcMain, shell} = require('electron');
const path = require('node:path');
const {pathToFileURL} = require('node:url');
const {createManager} = require('./managed/service.cjs');

const setupFile = path.join(__dirname, 'setup.html');
const setupPage = pathToFileURL(setupFile).href;
const workbenchOrigins = new WeakMap();
let setupWindow;
let setupReady;
let manager;
let progress = '请选择要使用的记忆库';
let endpoint;
let currentMode;
let busy = false;

function showSetup() {
  if (setupWindow && !setupWindow.isDestroyed()) {
    if (setupWindow.isMinimized()) setupWindow.restore();
    setupWindow.show();
    return setupReady;
  }
  setupWindow = new BrowserWindow({
    width: 920, height: 760, title: 'Graphiti 服务中心',
    webPreferences: {preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false}
  });
  setupWindow.webContents.setWindowOpenHandler(() => ({action:'deny'}));
  setupWindow.webContents.on('will-navigate', (event, target) => { if (target !== setupPage) event.preventDefault(); });
  setupReady = setupWindow.loadFile(setupFile);
  return setupReady;
}

async function handleSetup(event, action, input) {
  if (event.senderFrame?.url !== setupPage || event.sender !== setupWindow.webContents) throw Error('无权管理服务');
  if (action === 'modelForm') return manager.modelForm();
  if (action === 'status') return {progress, currentMode, ready: Boolean(endpoint), busy, downloading:manager.downloading};
  if (action === 'pause') return manager.pause();
  if (action === 'logs') return shell.openPath(manager.root);
  if (['start','existing','external','test'].includes(action)) {
    if (busy) throw Error('另一项操作正在进行。');
    const previousProgress = progress;
    busy = true;
    try {
      const result = await manager.start(action,input);
      if (action === 'test') {
        return result;
      }
      endpoint = result;
      currentMode = action;
      progress = action === 'existing' ? '已有库工作台已启动，请在「状态」核对 MCP 连接' : '本地记忆服务已就绪';
    } catch (error) {
      progress = error.message;
      throw Error(progress);
    } finally {
      if (action === 'test') progress = previousProgress;
      busy = false;
    }
    return;
  }
  if (!endpoint) throw Error('请先启动控制台服务');
  if (action === 'browser') return shell.openExternal(endpoint);
  if (action !== 'desktop') throw Error('未知操作');
  const origin = new URL(endpoint).origin;
  const workbench = new BrowserWindow({
    width: 1280, height: 840, webPreferences: {preload: path.join(__dirname, 'workbench-preload.cjs'), sandbox:true, contextIsolation:true, nodeIntegration:false}
  });
  workbenchOrigins.set(workbench.webContents, origin);
  workbench.webContents.setWindowOpenHandler(() => ({action:'deny'}));
  workbench.webContents.on('will-navigate', (event,target) => {
    if (new URL(target).origin !== origin) event.preventDefault();
  });
  await workbench.loadURL(endpoint);
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', showSetup);
  app.whenReady().then(async () => {
    manager = createManager(app, text => { progress = text; });
    const restored=await manager.restore().catch(()=>null);
    if (restored) {
      endpoint=restored.endpoint;
      currentMode=restored.part === 'console' ? 'start' : restored.part;
      progress='工作台已就绪';
    }
    ipcMain.handle('setup', handleSetup);
    ipcMain.handle('workbench:open-model-settings', async event => {
      const frame = event.senderFrame;
      const origin = workbenchOrigins.get(event.sender);
      if (!origin || !frame || frame !== event.sender.mainFrame || new URL(frame.url).origin !== origin) {
        throw Error('无权打开模型设置');
      }
      await showSetup();
      const center = setupWindow;
      if (!center.isDestroyed()) {
        center.webContents.send('setup:show-models');
        center.focus();
      }
    });
    showSetup();
  });
  app.on('window-all-closed', () => app.quit());
}
