const fs = require('fs');
const path = require('path');
const os = require('os');
const { app, BrowserWindow, ipcMain, dialog, shell, clipboard } = require('electron');
const { autoUpdater } = require('electron-updater');

const {
  loadConfig,
  updateConfig,
  getInstanceDir,
  getBaseLauncherDir
} = require('./store');

const {
  createOfflineAccount,
  loginMicrosoft,
  ensureFreshAccount,
  refreshMinecraftProfile
} = require('./auth');

const {
  uploadSkinBufferToPublicUrl,
  saveSkinBufferLocally,
  readLocalSkinAsDataUrl,
  fetchSkinByMinecraftNick,
  importSkinFromUrl,
  uploadSkinToMojangAccount,
  setMojangActiveCape
} = require('./skins');

const {
  verifyAdminPassword,
  scanLocalProfileSummary,
  checkModpackStatus,
  syncModpack,
  publishModpackUpdate,
  fetchServerNews,
  publishServerNews,
  deleteServerNews
} = require('./modpack');

const { prepareAndLaunchMinecraft } = require('./minecraft');

let mainWindow = null;
let activeGameProcess = null;
let adminSessionUnlocked = false;

function sendToUi(channel, payload) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(channel, payload);
  }
}

function sanitizeConfigForUi(cfg) {
  const safe = structuredClone(cfg);
  // Solo enviar adminConfig completo si la sesión Admin fue desbloqueada
  if (!adminSessionUnlocked) {
    safe.adminConfig = {
      hasToken: Boolean(cfg.adminConfig?.githubToken),
      sourceProfileDir: cfg.adminConfig?.sourceProfileDir || '',
      lastPublishedVersion: cfg.adminConfig?.lastPublishedVersion || '1.0.0',
      includeFolders: cfg.adminConfig?.includeFolders || ['mods', 'config', 'resourcepacks', 'shaderpacks']
    };
  }
  // Adjuntar dataUrl de skins guardadas localmente para renderizado inmediato en 3D
  safe.savedSkins = (cfg.savedSkins || []).map((s) => ({
    ...s,
    dataUrl: readLocalSkinAsDataUrl(s.localPath) || s.publicUrl || ''
  }));
  if (safe.activeSkinPreset?.localPath) {
    safe.activeSkinPreset.dataUrl = readLocalSkinAsDataUrl(safe.activeSkinPreset.localPath) || '';
  }
  return safe;
}

function setupAutoUpdater() {
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;

  autoUpdater.on('checking-for-update', () => {
    sendToUi('event:appUpdate', { state: 'checking', message: 'Buscando actualizaciones del launcher...' });
  });
  autoUpdater.on('update-available', (info) => {
    sendToUi('event:appUpdate', {
      state: 'available',
      version: info.version,
      message: `Descargando nueva versión del Launcher (v${info.version})...`
    });
  });
  autoUpdater.on('update-not-available', () => {
    sendToUi('event:appUpdate', { state: 'up-to-date', message: 'Launcher actualizado.' });
  });
  autoUpdater.on('download-progress', (prog) => {
    sendToUi('event:appUpdate', {
      state: 'downloading',
      percent: Math.round(prog.percent || 0),
      message: `Descargando actualización del Launcher (${Math.round(prog.percent || 0)}%)...`
    });
  });
  autoUpdater.on('update-downloaded', (info) => {
    sendToUi('event:appUpdate', {
      state: 'downloaded',
      version: info.version,
      message: `¡Launcher v${info.version} listo! Haz clic para reiniciar y actualizar.`
    });
  });
  autoUpdater.on('error', (err) => {
    sendToUi('event:appUpdate', { state: 'idle', message: '', debug: err?.message });
  });

  if (app.isPackaged) {
    setTimeout(() => {
      autoUpdater.checkForUpdates().catch(() => {});
    }, 2500);
  }
}

function createMainWindow() {
  mainWindow = new BrowserWindow({
    width: 1220,
    height: 760,
    minWidth: 1020,
    minHeight: 660,
    frame: false,
    backgroundColor: '#0e0f14',
    title: 'Circo Launcher — El Circo de Comediantes V',
    icon: path.join(__dirname, '..', '..', 'assets', 'icon.ico'),
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload', 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });

  mainWindow.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
}

// ======================= REGISTRO DE IPC HANDLERS =======================

function registerIpcHandlers() {
  ipcMain.handle('win:minimize', () => {
    if (mainWindow) mainWindow.minimize();
  });
  ipcMain.handle('win:toggleMaximize', () => {
    if (!mainWindow) return false;
    if (mainWindow.isMaximized()) {
      mainWindow.unmaximize();
      return false;
    }
    mainWindow.maximize();
    return true;
  });
  ipcMain.handle('win:close', () => {
    if (mainWindow) mainWindow.close();
  });

  ipcMain.handle('app:getInitialState', () => {
    const cfg = loadConfig();
    const totalMemMb = Math.floor(os.totalmem() / (1024 * 1024));
    return {
      appVersion: app.getVersion(),
      isPackaged: app.isPackaged,
      totalMemMb,
      instanceDir: getInstanceDir(),
      baseLauncherDir: getBaseLauncherDir(),
      isGameRunning: Boolean(activeGameProcess),
      adminUnlocked: adminSessionUnlocked,
      config: sanitizeConfigForUi(cfg)
    };
  });

  ipcMain.handle('config:update', (_e, patch) => {
    const cfg = loadConfig();
    const allowed = {};
    for (const k of ['ramMb', 'javaPath', 'closeLauncherOnPlay', 'customInstanceDir', 'repo', 'mcVersion', 'fabricVersion']) {
      if (Object.prototype.hasOwnProperty.call(patch, k)) {
        allowed[k] = patch[k];
      }
    }
    const next = updateConfig({ ...cfg, ...allowed });
    return {
      instanceDir: getInstanceDir(),
      config: sanitizeConfigForUi(next)
    };
  });

  ipcMain.handle('dialog:pickFolder', async (_e, defaultPath) => {
    const res = await dialog.showOpenDialog(mainWindow, {
      title: 'Seleccionar carpeta',
      defaultPath: defaultPath || undefined,
      properties: ['openDirectory']
    });
    if (res.canceled || !res.filePaths?.length) return null;
    return res.filePaths[0];
  });

  ipcMain.handle('dialog:pickSkinPng', async () => {
    const res = await dialog.showOpenDialog(mainWindow, {
      title: 'Seleccionar archivo de Skin (.png)',
      filters: [{ name: 'Skin de Minecraft (PNG)', extensions: ['png'] }],
      properties: ['openFile']
    });
    if (res.canceled || !res.filePaths?.length) return null;
    return res.filePaths[0];
  });

  ipcMain.handle('dialog:pickImageFile', async () => {
    const res = await dialog.showOpenDialog(mainWindow, {
      title: 'Seleccionar imagen para la Noticia',
      filters: [{ name: 'Imágenes', extensions: ['png', 'jpg', 'jpeg', 'webp'] }],
      properties: ['openFile']
    });
    if (res.canceled || !res.filePaths?.length) return null;
    return res.filePaths[0];
  });

  ipcMain.handle('shell:openInstanceFolder', async () => {
    const dir = getInstanceDir();
    fs.mkdirSync(dir, { recursive: true });
    await shell.openPath(dir);
    return true;
  });

  ipcMain.handle('shell:openExternal', async (_e, url) => {
    if (typeof url === 'string' && (url.startsWith('https://') || url.startsWith('http://'))) {
      await shell.openExternal(url);
    }
    return true;
  });

  ipcMain.handle('clipboard:write', (_e, text) => {
    clipboard.writeText(String(text || ''));
    return true;
  });

  // ---- CUENTAS ----
  ipcMain.handle('auth:loginOffline', (_e, username) => {
    const acc = createOfflineAccount(username);
    const cfg = loadConfig();
    const filtered = (cfg.accounts || []).filter((a) => a.id !== acc.id);
    const next = updateConfig({
      accounts: [acc, ...filtered],
      activeAccountId: acc.id
    });
    return sanitizeConfigForUi(next);
  });

  ipcMain.handle('auth:loginMicrosoft', async () => {
    const acc = await loginMicrosoft(mainWindow);
    const cfg = loadConfig();
    const filtered = (cfg.accounts || []).filter((a) => a.id !== acc.id);

    // Si tiene skin activa en Mojang, actualizar también la vista previa si no había preset local
    const activeMojangSkin = (acc.skins || []).find((s) => s.state === 'ACTIVE') || acc.skins?.[0];
    const activeMojangCape = (acc.capes || []).find((c) => c.state === 'ACTIVE');
    const nextPreset = { ...cfg.activeSkinPreset };
    if (activeMojangSkin?.url && !nextPreset.localPath) {
      nextPreset.publicUrl = activeMojangSkin.url;
      nextPreset.variant = (activeMojangSkin.variant || '').toLowerCase() === 'slim' ? 'slim' : 'classic';
    }
    if (activeMojangCape?.url) {
      nextPreset.capeUrl = activeMojangCape.url;
      nextPreset.capeId = activeMojangCape.id;
    }

    const next = updateConfig({
      accounts: [acc, ...filtered],
      activeAccountId: acc.id,
      activeSkinPreset: nextPreset
    });
    return sanitizeConfigForUi(next);
  });

  ipcMain.handle('auth:selectAccount', (_e, accountId) => {
    const cfg = loadConfig();
    const found = (cfg.accounts || []).find((a) => a.id === accountId);
    if (!found) throw new Error('Cuenta no encontrada.');
    const next = updateConfig({ activeAccountId: found.id });
    return sanitizeConfigForUi(next);
  });

  ipcMain.handle('auth:removeAccount', (_e, accountId) => {
    const cfg = loadConfig();
    const remaining = (cfg.accounts || []).filter((a) => a.id !== accountId);
    const nextActive = cfg.activeAccountId === accountId ? (remaining[0]?.id || null) : cfg.activeAccountId;
    const next = updateConfig({
      accounts: remaining,
      activeAccountId: nextActive
    });
    return sanitizeConfigForUi(next);
  });

  ipcMain.handle('auth:refreshActiveAccount', async () => {
    const cfg = loadConfig();
    const active = (cfg.accounts || []).find((a) => a.id === cfg.activeAccountId);
    if (!active || active.type !== 'microsoft') {
      return sanitizeConfigForUi(cfg);
    }
    const refreshed = await refreshMinecraftProfile(active);
    const updatedAccounts = cfg.accounts.map((a) => (a.id === refreshed.id ? refreshed : a));
    const next = updateConfig({ accounts: updatedAccounts });
    return sanitizeConfigForUi(next);
  });

  // ---- SKINS Y CAPAS ----
  ipcMain.handle('skins:importFile', async (_e, filePath) => {
    if (!filePath || !fs.existsSync(filePath)) {
      throw new Error('Archivo de skin no encontrado.');
    }
    const buf = fs.readFileSync(filePath);
    if (buf.length < 64 || buf[0] !== 0x89 || buf[1] !== 0x50) {
      throw new Error('El archivo seleccionado no es una imagen PNG válida.');
    }
    const label = path.basename(filePath, '.png');
    const saved = saveSkinBufferLocally(buf, label);

    const cfg = loadConfig();
    let publicUrl = '';
    let uploadWarning = '';
    try {
      publicUrl = await uploadSkinBufferToPublicUrl(buf, cfg.activeSkinPreset?.variant || 'classic');
    } catch (err) {
      uploadWarning = err.message;
    }
    const entry = {
      id: saved.id,
      name: label,
      localPath: saved.localPath,
      publicUrl,
      variant: cfg.activeSkinPreset?.variant || 'classic',
      addedAt: Date.now()
    };

    const deduped = [entry, ...(cfg.savedSkins || []).filter((s) => s.id !== entry.id)];
    const next = updateConfig({
      savedSkins: deduped,
      activeSkinPreset: {
        ...cfg.activeSkinPreset,
        localPath: saved.localPath,
        publicUrl: publicUrl || cfg.activeSkinPreset.publicUrl
      }
    });

    return {
      skin: { ...entry, dataUrl: saved.dataUrl },
      uploadWarning,
      config: sanitizeConfigForUi(next)
    };
  });

  ipcMain.handle('skins:importUrl', async (_e, rawUrl) => {
    const imported = await importSkinFromUrl(rawUrl);
    const cfg = loadConfig();
    const entry = {
      id: imported.id,
      name: imported.name,
      localPath: imported.localPath,
      publicUrl: imported.publicUrl,
      variant: cfg.activeSkinPreset?.variant || 'classic',
      addedAt: Date.now()
    };
    const deduped = [entry, ...(cfg.savedSkins || []).filter((s) => s.id !== entry.id)];
    const next = updateConfig({
      savedSkins: deduped,
      activeSkinPreset: {
        ...cfg.activeSkinPreset,
        localPath: imported.localPath,
        publicUrl: imported.publicUrl
      }
    });
    return {
      skin: { ...entry, dataUrl: imported.dataUrl },
      config: sanitizeConfigForUi(next)
    };
  });

  ipcMain.handle('skins:fetchByNick', async (_e, nick) => {
    const fetched = await fetchSkinByMinecraftNick(nick);
    const cfg = loadConfig();
    const entry = {
      id: fetched.id,
      name: fetched.name,
      localPath: fetched.localPath,
      publicUrl: fetched.publicUrl,
      variant: fetched.variant,
      addedAt: Date.now()
    };
    const deduped = [entry, ...(cfg.savedSkins || []).filter((s) => s.id !== entry.id)];
    const next = updateConfig({
      savedSkins: deduped,
      activeSkinPreset: {
        ...cfg.activeSkinPreset,
        localPath: fetched.localPath,
        publicUrl: fetched.publicUrl,
        variant: fetched.variant,
        capeUrl: fetched.capeUrl || cfg.activeSkinPreset.capeUrl
      }
    });
    return {
      skin: { ...entry, dataUrl: fetched.dataUrl },
      config: sanitizeConfigForUi(next)
    };
  });

  ipcMain.handle('skins:generatePublicLink', async (_e, localPath) => {
    const cfg = loadConfig();
    const targetPath = localPath || cfg.activeSkinPreset?.localPath;
    if (!targetPath || !fs.existsSync(targetPath)) {
      throw new Error('Primero sube o selecciona una skin para generar su enlace.');
    }
    const buf = fs.readFileSync(targetPath);
    const publicUrl = await uploadSkinBufferToPublicUrl(buf, cfg.activeSkinPreset?.variant || 'classic');

    const updatedSkins = (cfg.savedSkins || []).map((s) =>
      s.localPath === targetPath ? { ...s, publicUrl } : s
    );
    const next = updateConfig({
      savedSkins: updatedSkins,
      activeSkinPreset: {
        ...cfg.activeSkinPreset,
        publicUrl
      }
    });
    return {
      publicUrl,
      config: sanitizeConfigForUi(next)
    };
  });

  ipcMain.handle('skins:saveActivePreset', (_e, presetPatch) => {
    const cfg = loadConfig();
    const mergedPreset = {
      ...cfg.activeSkinPreset,
      ...presetPatch
    };
    // Si la skin actual está en la galería, recordar también su variante (slim / classic)
    const updatedSkins = (cfg.savedSkins || []).map((s) =>
      s.localPath && s.localPath === mergedPreset.localPath
        ? { ...s, variant: mergedPreset.variant }
        : s
    );
    const next = updateConfig({
      savedSkins: updatedSkins,
      activeSkinPreset: mergedPreset
    });
    return sanitizeConfigForUi(next);
  });

  ipcMain.handle('skins:deleteSaved', (_e, skinId) => {
    const cfg = loadConfig();
    const remaining = (cfg.savedSkins || []).filter((s) => s.id !== skinId);
    const next = updateConfig({ savedSkins: remaining });
    return sanitizeConfigForUi(next);
  });

  ipcMain.handle('skins:applyToMojang', async (_e, { localPath, variant }) => {
    const cfg = loadConfig();
    const active = (cfg.accounts || []).find((a) => a.id === cfg.activeAccountId);
    if (!active || active.type !== 'microsoft') {
      throw new Error('Debes tener una cuenta Microsoft (Premium) activa para subir la skin directamente a Mojang.');
    }
    const targetPath = localPath || cfg.activeSkinPreset?.localPath;
    if (!targetPath || !fs.existsSync(targetPath)) {
      throw new Error('Selecciona o sube una skin primero.');
    }
    const updatedAcc = await uploadSkinToMojangAccount(active, targetPath, variant || cfg.activeSkinPreset?.variant);
    const updatedAccounts = cfg.accounts.map((a) => (a.id === updatedAcc.id ? updatedAcc : a));
    const next = updateConfig({ accounts: updatedAccounts });
    return sanitizeConfigForUi(next);
  });

  ipcMain.handle('skins:setMojangCape', async (_e, capeId) => {
    const cfg = loadConfig();
    const active = (cfg.accounts || []).find((a) => a.id === cfg.activeAccountId);
    if (!active || active.type !== 'microsoft') {
      throw new Error('La activación oficial en servidores Mojang requiere cuenta Microsoft Premium.');
    }
    const updatedAcc = await setMojangActiveCape(active, capeId);
    const activeCape = (updatedAcc.capes || []).find((c) => c.state === 'ACTIVE');
    const updatedAccounts = cfg.accounts.map((a) => (a.id === updatedAcc.id ? updatedAcc : a));
    const next = updateConfig({
      accounts: updatedAccounts,
      activeSkinPreset: {
        ...cfg.activeSkinPreset,
        capeId: activeCape?.id || '',
        capeUrl: activeCape?.url || ''
      }
    });
    return sanitizeConfigForUi(next);
  });

  // ---- MODPACK Y EJECUCIÓN DEL JUEGO ----
  ipcMain.handle('modpack:checkStatus', async () => {
    const cfg = loadConfig();
    return checkModpackStatus(cfg.repo, getInstanceDir());
  });

  ipcMain.handle('modpack:sync', async () => {
    const cfg = loadConfig();
    const res = await syncModpack({
      repo: cfg.repo,
      instanceDir: getInstanceDir(),
      onProgress: (p) => sendToUi('event:progress', p),
      onLog: (l) => sendToUi('event:gameLog', l)
    });
    if (res.manifest) {
      updateConfig({
        mcVersion: res.manifest.mcVersion || cfg.mcVersion,
        fabricVersion: res.manifest.fabricVersion || cfg.fabricVersion
      });
    }
    return res;
  });

  ipcMain.handle('modpack:reinstall', async () => {
    const cfg = loadConfig();
    const instDir = getInstanceDir();
    // Limpiar carpetas gestionadas y estado para forzar reinstalación limpia (preservando saves y screenshots)
    for (const target of ['mods', 'config', 'resourcepacks', 'shaderpacks', 'options.txt', 'debug-profile.json', 'servers.dat', 'circo-modpack-state.json']) {
      const p = path.join(instDir, target);
      if (fs.existsSync(p)) {
        fs.rmSync(p, { recursive: true, force: true });
      }
    }
    const res = await syncModpack({
      repo: cfg.repo,
      instanceDir: instDir,
      onProgress: (p) => sendToUi('event:progress', p),
      onLog: (l) => sendToUi('event:gameLog', l)
    });
    if (res.manifest) {
      updateConfig({
        mcVersion: res.manifest.mcVersion || cfg.mcVersion,
        fabricVersion: res.manifest.fabricVersion || cfg.fabricVersion
      });
    }
    return res;
  });

  ipcMain.handle('game:launch', async () => {
    if (activeGameProcess) {
      throw new Error('Minecraft ya se encuentra en ejecución.');
    }

    const cfg = loadConfig();
    let account = (cfg.accounts || []).find((a) => a.id === cfg.activeAccountId);
    if (!account) {
      throw new Error('Primero inicia sesión con una cuenta (Premium o No-Premium).');
    }

    // Si es cuenta Microsoft, refrescar token si expiró
    if (account.type === 'microsoft') {
      sendToUi('event:progress', { phase: 'Verificando sesión de Microsoft...', percent: 2 });
      account = await ensureFreshAccount(account);
      const updatedAccounts = cfg.accounts.map((a) => (a.id === account.id ? account : a));
      updateConfig({ accounts: updatedAccounts });
    }

    const instanceDir = getInstanceDir();

    // Sincronizar automáticamente el Modpack antes de abrir el juego
    const syncRes = await syncModpack({
      repo: cfg.repo,
      instanceDir,
      onProgress: (p) => sendToUi('event:progress', p),
      onLog: (l) => sendToUi('event:gameLog', l)
    });

    const latestCfg = loadConfig();
    const mcVersion = syncRes?.manifest?.mcVersion || latestCfg.mcVersion;
    const fabricVersion = syncRes?.manifest?.fabricVersion || latestCfg.fabricVersion;

    sendToUi('event:gameState', { running: true });

    try {
      activeGameProcess = await prepareAndLaunchMinecraft({
        mcVersion,
        fabricVersion,
        ramMb: latestCfg.ramMb,
        javaPath: latestCfg.javaPath,
        instanceDir,
        account,
        onProgress: (p) => sendToUi('event:progress', p),
        onLog: (line) => sendToUi('event:gameLog', line),
        onExit: (code) => {
          activeGameProcess = null;
          sendToUi('event:gameState', { running: false, exitCode: code });
          sendToUi('event:progress', { phase: 'Listo para jugar', percent: 0 });
          if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.isVisible()) {
            mainWindow.show();
          }
        }
      });

      if (latestCfg.closeLauncherOnPlay && mainWindow) {
        setTimeout(() => {
          if (activeGameProcess && mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.hide();
          }
        }, 4000);
      }

      return { launched: true };
    } catch (err) {
      activeGameProcess = null;
      sendToUi('event:gameState', { running: false, exitCode: -1 });
      throw err;
    }
  });

  ipcMain.handle('game:stop', () => {
    if (activeGameProcess) {
      activeGameProcess.kill();
      activeGameProcess = null;
      sendToUi('event:gameState', { running: false });
    }
    return true;
  });

  // ---- NOTICIAS DEL SERVIDOR ----
  ipcMain.handle('news:fetch', async () => {
    const cfg = loadConfig();
    return fetchServerNews(cfg.repo);
  });

  ipcMain.handle('admin:publishNews', async (_e, payload) => {
    if (!adminSessionUnlocked) {
      throw new Error('Debes desbloquear el Modo Admin primero.');
    }
    const cfg = loadConfig();
    const token = (payload.githubToken ?? cfg.adminConfig?.githubToken ?? '').trim();
    return publishServerNews({
      repo: cfg.repo,
      githubToken: token,
      title: payload.title,
      titleColor: payload.titleColor || '#ffffff',
      body: payload.body,
      imagePath: payload.imagePath || '',
      imageUrl: payload.imageUrl || ''
    });
  });

  ipcMain.handle('admin:deleteNews', async (_e, payload) => {
    if (!adminSessionUnlocked) {
      throw new Error('Debes desbloquear el Modo Admin primero.');
    }
    const cfg = loadConfig();
    const token = (payload?.githubToken ?? cfg.adminConfig?.githubToken ?? '').trim();
    return deleteServerNews({
      repo: cfg.repo,
      githubToken: token
    });
  });

  // ---- AUTO-ACTUALIZADOR APP ----
  ipcMain.handle('updater:check', async () => {
    if (!app.isPackaged) {
      return { packaged: false, message: 'Modo desarrollo activo.' };
    }
    await autoUpdater.checkForUpdates();
    return { packaged: true };
  });

  ipcMain.handle('updater:install', () => {
    autoUpdater.quitAndInstall(false, true);
  });

  ipcMain.handle('app:factoryReset', () => {
    if (activeGameProcess) {
      try { activeGameProcess.kill(); } catch (_) {}
      activeGameProcess = null;
    }
    const baseDir = getBaseLauncherDir();
    if (fs.existsSync(baseDir)) {
      fs.rmSync(baseDir, { recursive: true, force: true });
    }
    app.relaunch();
    app.exit(0);
    return true;
  });

  // ---- PANEL ADMIN ----
  ipcMain.handle('admin:unlock', (_e, password) => {
    if (!verifyAdminPassword(password)) {
      throw new Error('Contraseña de administrador incorrecta.');
    }
    adminSessionUnlocked = true;
    return {
      unlocked: true,
      config: sanitizeConfigForUi(loadConfig())
    };
  });

  ipcMain.handle('admin:saveConfig', (_e, adminPatch) => {
    if (!adminSessionUnlocked) {
      throw new Error('Debes desbloquear el Modo Admin primero.');
    }
    const cfg = loadConfig();
    const nextAdmin = {
      ...cfg.adminConfig,
      ...adminPatch
    };
    const next = updateConfig({ adminConfig: nextAdmin });
    return sanitizeConfigForUi(next);
  });

  ipcMain.handle('admin:scanProfile', (_e, { sourceDir, includeFolders }) => {
    if (!adminSessionUnlocked) {
      throw new Error('Debes desbloquear el Modo Admin primero.');
    }
    const cfg = loadConfig();
    const dir = sourceDir || cfg.adminConfig?.sourceProfileDir;
    const folders = includeFolders || cfg.adminConfig?.includeFolders;
    return scanLocalProfileSummary(dir, folders);
  });

  ipcMain.handle('admin:publishModpack', async (_e, payload) => {
    if (!adminSessionUnlocked) {
      throw new Error('Debes desbloquear el Modo Admin primero.');
    }
    const cfg = loadConfig();
    const token = (payload.githubToken ?? cfg.adminConfig?.githubToken ?? '').trim();
    const sourceDir = payload.sourceDir || cfg.adminConfig?.sourceProfileDir;
    const includeFolders = payload.includeFolders || cfg.adminConfig?.includeFolders;
    const version = payload.version || '1.0.0';
    const mcVersion = payload.mcVersion || cfg.mcVersion;
    const fabricVersion = payload.fabricVersion || cfg.fabricVersion;

    // Guardar configuración local del admin en su PC
    updateConfig({
      mcVersion,
      fabricVersion,
      adminConfig: {
        ...cfg.adminConfig,
        githubToken: token,
        sourceProfileDir: sourceDir,
        lastPublishedVersion: version,
        includeFolders
      }
    });

    const result = await publishModpackUpdate({
      repo: cfg.repo,
      githubToken: token,
      sourceDir,
      version,
      mcVersion,
      fabricVersion,
      changelog: payload.changelog || '',
      includeFolders,
      forceFullRebuild: Boolean(payload.forceFullRebuild),
      onProgress: (p) => sendToUi('event:progress', p)
    });

    return {
      result,
      config: sanitizeConfigForUi(loadConfig())
    };
  });
}

app.whenReady().then(() => {
  loadConfig();
  registerIpcHandlers();
  createMainWindow();
  setupAutoUpdater();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createMainWindow();
    }
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
