const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('tvAPI', {
  connect: (ip, port) => ipcRenderer.invoke('adb:connect', ip, port),
  disconnect: (target) => ipcRenderer.invoke('adb:disconnect', target),
  devices: () => ipcRenderer.invoke('adb:devices'),
  scan: (port) => ipcRenderer.invoke('adb:scan', port),
  deviceInfo: (serial) => ipcRenderer.invoke('adb:device-info', serial),
  install: (serial, apkPath) => ipcRenderer.invoke('adb:install', serial, apkPath),
  push: (serial, localPath, remoteDir) => ipcRenderer.invoke('adb:push', serial, localPath, remoteDir),
  pushMany: (serial, localPaths, remoteDir) => ipcRenderer.invoke('adb:push-many', serial, localPaths, remoteDir),
  listRemote: (serial, remoteDir) => ipcRenderer.invoke('adb:list-remote', serial, remoteDir),
  fixInstall: (serial) => ipcRenderer.invoke('adb:fix-install', serial),
  startServer: () => ipcRenderer.invoke('adb:start-server'),
  selectApk: () => ipcRenderer.invoke('dialog:select-apk'),
  selectFile: () => ipcRenderer.invoke('dialog:select-file'),
  selectFiles: () => ipcRenderer.invoke('dialog:select-files'),
  // 拖拽进窗口的 File 对象 → 本机绝对路径
  getPathForFile: (file) => {
    try { return webUtils.getPathForFile(file); } catch (_) { return ''; }
  },
  openExternal: (url) => ipcRenderer.invoke('shell:open-external', url),
  appInfo: () => ipcRenderer.invoke('app:info'),
  openLog: () => ipcRenderer.invoke('app:open-log'),
  onLog: (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('adb:log', listener);
    return () => ipcRenderer.removeListener('adb:log', listener);
  },
  onProgress: (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('adb:progress', listener);
    return () => ipcRenderer.removeListener('adb:progress', listener);
  },
  onScanProgress: (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('adb:scan-progress', listener);
    return () => ipcRenderer.removeListener('adb:scan-progress', listener);
  },
  onBatchProgress: (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('adb:batch-progress', listener);
    return () => ipcRenderer.removeListener('adb:batch-progress', listener);
  },
});
