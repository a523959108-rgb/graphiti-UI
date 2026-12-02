const {app,BrowserWindow,ipcMain,shell} = require('electron');
const path=require('node:path');
const {pathToFileURL}=require('node:url');
const {createManager}=require('./managed/service.cjs');
const host = "127.0.0.1";
const setupPage=pathToFileURL(path.join(__dirname,'setup.html')).href;
let window,manager,progress='准备安装',ready=false;
function show() {
  if(window && !window.isDestroyed()){window.show();return;}
  window=new BrowserWindow({width:920,height:760,title:'Graphiti 服务中心',webPreferences:{preload:path.join(__dirname,'preload.cjs'),contextIsolation:true,sandbox:true,nodeIntegration:false}});
  window.webContents.setWindowOpenHandler(()=>({action:'deny'}));
  window.webContents.on('will-navigate',(event,url)=>{if(url!==setupPage)event.preventDefault();});
  window.loadFile(path.join(__dirname,'setup.html'));
}
if(!app.requestSingleInstanceLock())app.quit();
else {
 app.on('second-instance',show);
 app.whenReady().then(()=>{
   manager=createManager(app,text=>{progress=text;});
   ipcMain.handle('setup',async(event,action)=>{
     if(event.senderFrame?.url!==setupPage || event.sender!==window.webContents) throw Error('无权管理服务');
     if(action==='status')return {progress,ready};
     if(action==='start'){ready=false;try{await manager.start();ready=true;progress='本地记忆服务已就绪';return true;}catch(e){progress=e.message;throw e;}}
     if(action==='logs'){await shell.openPath(manager.root);return;}
     if(!ready)throw Error('请先启动并检查服务');
     const endpoint=new URL(manager.url);
     if(endpoint.hostname!==host)throw Error('服务地址无效');
     if(action==='browser')return shell.openExternal(endpoint.href);
     if(action==='desktop'){const w=new BrowserWindow({width:1280,height:840,webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false}});await w.loadURL(endpoint.href);return;}
     throw Error('未知操作');
   });
   show();
 });
 app.on('window-all-closed',()=>app.quit());
}
