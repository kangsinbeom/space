import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('office', {
  act: (action: unknown) => ipcRenderer.invoke('office:act', action),
  getState: () => ipcRenderer.invoke('office:getState'),
  subscribe: (fn: (state: unknown) => void) => {
    const listener = (_event: unknown, state: unknown) => fn(state);
    ipcRenderer.on('office:state', listener);
    return () => { ipcRenderer.removeListener('office:state', listener); };
  },
  pickFolder: () => ipcRenderer.invoke('office:pickFolder'),
  testNotification: () => ipcRenderer.invoke('office:testNotification'),
  openNotificationSettings: () => ipcRenderer.invoke('office:openNotificationSettings'),
});
