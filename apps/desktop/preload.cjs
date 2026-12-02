const {contextBridge,ipcRenderer}=require('electron');
contextBridge.exposeInMainWorld('services', {call:action=>ipcRenderer.invoke('setup',action)});
