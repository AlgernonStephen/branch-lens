import { contextBridge, ipcRenderer, webUtils } from 'electron';
import { createDesktopBridge } from './bridge.js';

contextBridge.exposeInMainWorld('branchLensDesktop', Object.freeze(createDesktopBridge({
    platform: process.platform,
    getPathForFile: file => webUtils.getPathForFile(file),
    invoke: (channel, ...args) => ipcRenderer.invoke(channel, ...args),
    on: (channel, listener) => { ipcRenderer.on(channel, listener); },
    off: (channel, listener) => { ipcRenderer.removeListener(channel, listener); }
})));
