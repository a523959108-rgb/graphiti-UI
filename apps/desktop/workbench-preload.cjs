const {contextBridge, ipcRenderer} = require('electron');
if (process.isMainFrame) {
  contextBridge.exposeInMainWorld('graphitiWorkbench', {
    openModelSettings: () => ipcRenderer.invoke('workbench:open-model-settings')
  });
}
