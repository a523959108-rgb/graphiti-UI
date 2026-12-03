const {contextBridge,ipcRenderer}=require('electron');
contextBridge.exposeInMainWorld('services', {call:(action, data)=>ipcRenderer.invoke('setup',action,data)});
