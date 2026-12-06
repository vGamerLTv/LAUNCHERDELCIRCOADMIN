const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('circoApi', {
  // Controles de ventana
  minimizeWindow: () => ipcRenderer.invoke('win:minimize'),
  toggleMaximizeWindow: () => ipcRenderer.invoke('win:toggleMaximize'),
  closeWindow: () => ipcRenderer.invoke('win:close'),

  // Sistema, Configuración y Diálogos
  getInitialState: () => ipcRenderer.invoke('app:getInitialState'),
  updateSettings: (patch) => ipcRenderer.invoke('config:update', patch),
  pickFolder: (defaultPath) => ipcRenderer.invoke('dialog:pickFolder', defaultPath),
  pickSkinPng: () => ipcRenderer.invoke('dialog:pickSkinPng'),
  pickImageFile: () => ipcRenderer.invoke('dialog:pickImageFile'),
  openInstanceFolder: () => ipcRenderer.invoke('shell:openInstanceFolder'),
  openExternalUrl: (url) => ipcRenderer.invoke('shell:openExternal', url),
  copyToClipboard: (text) => ipcRenderer.invoke('clipboard:write', text),

  // Cuentas (Microsoft Premium y Offline No-Premium)
  loginMicrosoft: () => ipcRenderer.invoke('auth:loginMicrosoft'),
  loginOffline: (username) => ipcRenderer.invoke('auth:loginOffline', username),
  selectAccount: (accountId) => ipcRenderer.invoke('auth:selectAccount', accountId),
  removeAccount: (accountId) => ipcRenderer.invoke('auth:removeAccount', accountId),
  refreshActiveAccount: () => ipcRenderer.invoke('auth:refreshActiveAccount'),

  // Skins, Capas y Generador de Link para SkinsRestorer / NPC
  importSkinFile: (filePath) => ipcRenderer.invoke('skins:importFile', filePath),
  importSkinUrl: (url) => ipcRenderer.invoke('skins:importUrl', url),
  fetchSkinByNick: (nick) => ipcRenderer.invoke('skins:fetchByNick', nick),
  generatePublicLink: (localPath) => ipcRenderer.invoke('skins:generatePublicLink', localPath),
  saveActiveSkinPreset: (preset) => ipcRenderer.invoke('skins:saveActivePreset', preset),
  deleteSavedSkin: (skinId) => ipcRenderer.invoke('skins:deleteSaved', skinId),
  applySkinToMojang: (payload) => ipcRenderer.invoke('skins:applyToMojang', payload),
  setMojangCape: (capeId) => ipcRenderer.invoke('skins:setMojangCape', capeId),

  // Modpack y Ejecución de Minecraft
  checkModpackStatus: () => ipcRenderer.invoke('modpack:checkStatus'),
  syncModpackOnly: () => ipcRenderer.invoke('modpack:sync'),
  reinstallModpack: () => ipcRenderer.invoke('modpack:reinstall'),
  launchGame: () => ipcRenderer.invoke('game:launch'),
  stopGame: () => ipcRenderer.invoke('game:stop'),

  // Noticias del servidor
  fetchServerNews: () => ipcRenderer.invoke('news:fetch'),
  publishServerNews: (payload) => ipcRenderer.invoke('admin:publishNews', payload),
  deleteServerNews: (payload) => ipcRenderer.invoke('admin:deleteNews', payload),

  // Auto-actualizador y Reset de fábrica
  checkAppUpdate: () => ipcRenderer.invoke('updater:check'),
  installAppUpdate: () => ipcRenderer.invoke('updater:install'),
  factoryResetLauncher: () => ipcRenderer.invoke('app:factoryReset'),

  // Panel Admin (Protegido con contraseña + Token local)
  unlockAdmin: (password) => ipcRenderer.invoke('admin:unlock', password),
  saveAdminConfig: (adminPatch) => ipcRenderer.invoke('admin:saveConfig', adminPatch),
  scanAdminProfile: (payload) => ipcRenderer.invoke('admin:scanProfile', payload),
  publishModpack: (payload) => ipcRenderer.invoke('admin:publishModpack', payload),

  // Eventos en tiempo real hacia la UI
  onProgress: (cb) => {
    const handler = (_e, data) => cb(data);
    ipcRenderer.on('event:progress', handler);
    return () => ipcRenderer.removeListener('event:progress', handler);
  },
  onGameLog: (cb) => {
    const handler = (_e, line) => cb(line);
    ipcRenderer.on('event:gameLog', handler);
    return () => ipcRenderer.removeListener('event:gameLog', handler);
  },
  onGameState: (cb) => {
    const handler = (_e, state) => cb(state);
    ipcRenderer.on('event:gameState', handler);
    return () => ipcRenderer.removeListener('event:gameState', handler);
  },
  onAppUpdateStatus: (cb) => {
    const handler = (_e, info) => cb(info);
    ipcRenderer.on('event:appUpdate', handler);
    return () => ipcRenderer.removeListener('event:appUpdate', handler);
  }
});
