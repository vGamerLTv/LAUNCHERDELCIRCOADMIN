/* global skinview3d */

let appState = {
  appVersion: '1.0.0',
  instanceDir: '',
  isGameRunning: false,
  adminUnlocked: false,
  config: null
};

let homeViewer = null;
let editorViewer = null;
let walkingEnabled = true;
let secondLayerEnabled = true;
let toastTimer = null;

// ==================== GENERADOR LOCAL DE TEXTURAS BASE (100% OFFLINE SAFE) ====================

function createDefaultSteveDataUrl() {
  const c = document.createElement('canvas');
  c.width = 64;
  c.height = 64;
  const ctx = c.getContext('2d');

  // Cabeza (piel cálida + cabello + ojos estilo Circo/Steve)
  ctx.fillStyle = '#d69c72';
  ctx.fillRect(8, 8, 8, 8); // frente cara
  ctx.fillRect(0, 8, 8, 8);
  ctx.fillRect(16, 8, 8, 8);
  ctx.fillRect(24, 8, 8, 8);
  ctx.fillRect(8, 0, 8, 8);
  ctx.fillRect(16, 0, 8, 8);

  // Cabello oscuro
  ctx.fillStyle = '#3b2618';
  ctx.fillRect(8, 0, 8, 8);
  ctx.fillRect(8, 8, 8, 2);
  ctx.fillRect(0, 8, 8, 3);
  ctx.fillRect(16, 8, 8, 3);
  ctx.fillRect(24, 8, 8, 8);

  // Ojos y nariz roja de comediante sutil
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(9, 11, 2, 1);
  ctx.fillRect(13, 11, 2, 1);
  ctx.fillStyle = '#2d4b8e';
  ctx.fillRect(10, 11, 1, 1);
  ctx.fillRect(13, 11, 1, 1);
  ctx.fillStyle = '#a46444';
  ctx.fillRect(11, 12, 2, 1);
  ctx.fillStyle = '#733d26';
  ctx.fillRect(10, 14, 4, 1);

  // Torso (chaqueta vinotinto / circo)
  ctx.fillStyle = '#9e1f2c';
  ctx.fillRect(20, 20, 8, 12);
  ctx.fillRect(16, 20, 4, 12);
  ctx.fillRect(28, 20, 4, 12);
  ctx.fillRect(32, 20, 8, 12);
  ctx.fillStyle = '#ffb703';
  ctx.fillRect(23, 21, 2, 10); // solapa dorada

  // Brazos derecho e izquierdo
  const drawLimb = (ox, oy, topCol, mainCol) => {
    ctx.fillStyle = topCol;
    ctx.fillRect(ox + 4, oy, 4, 4);
    ctx.fillRect(ox + 8, oy, 4, 4);
    ctx.fillStyle = mainCol;
    ctx.fillRect(ox, oy + 4, 16, 12);
  };
  drawLimb(40, 16, '#9e1f2c', '#9e1f2c');
  ctx.fillStyle = '#d69c72';
  ctx.fillRect(40, 25, 16, 3); // manos
  drawLimb(32, 48, '#9e1f2c', '#9e1f2c');
  ctx.fillStyle = '#d69c72';
  ctx.fillRect(32, 57, 16, 3);

  // Piernas (pantalón oscuro)
  drawLimb(0, 16, '#23283b', '#23283b');
  drawLimb(16, 48, '#23283b', '#23283b');

  return c.toDataURL('image/png');
}

function createPresetCapeDataUrl(bgHex, accentHex, symbolType) {
  const c = document.createElement('canvas');
  c.width = 64;
  c.height = 32;
  const ctx = c.getContext('2d');

  // Frente y reverso de la capa (x:1..11, y:1..17)
  ctx.fillStyle = bgHex;
  ctx.fillRect(0, 0, 22, 18);

  // Borde dorado/acento
  ctx.fillStyle = accentHex;
  ctx.fillRect(1, 1, 10, 1);
  ctx.fillRect(1, 16, 10, 1);
  ctx.fillRect(1, 1, 1, 16);
  ctx.fillRect(10, 1, 1, 16);

  // Emblema central (x:3..8, y:4..12)
  ctx.fillStyle = accentHex;
  if (symbolType === 'circo') {
    // Letra "V" del Circo de Comediantes V
    ctx.fillRect(3, 4, 2, 6);
    ctx.fillRect(7, 4, 2, 6);
    ctx.fillRect(4, 10, 4, 2);
    ctx.fillRect(5, 12, 2, 2);
  } else if (symbolType === 'crown') {
    ctx.fillRect(3, 6, 6, 5);
    ctx.fillRect(3, 4, 1, 2);
    ctx.fillRect(5, 4, 2, 2);
    ctx.fillRect(8, 4, 1, 2);
  } else if (symbolType === 'heart') {
    ctx.fillRect(3, 5, 2, 3);
    ctx.fillRect(7, 5, 2, 3);
    ctx.fillRect(4, 7, 4, 4);
    ctx.fillRect(5, 11, 2, 2);
  } else {
    ctx.fillRect(4, 5, 4, 8);
  }

  return c.toDataURL('image/png');
}

const DEFAULT_SKIN_DATA_URL = createDefaultSteveDataUrl();

function cleanError(err) {
  const msg = String(err?.message || err || 'Error desconocido');
  return msg.replace(/^Error invoking remote method '[^']+':\s*(Error:\s*)?/i, '').trim();
}

// ==================== UTILIDADES UI ====================

function showToast(msg) {
  const el = document.getElementById('toastBanner');
  el.textContent = msg;
  el.classList.remove('hidden');
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.classList.add('hidden');
  }, 3600);
}

function appendLog(line) {
  const pre = document.getElementById('consoleOutput');
  pre.textContent += (line.endsWith('\n') ? line : line + '\n');
  pre.scrollTop = pre.scrollHeight;
}

function getActiveAccount() {
  const cfg = appState.config;
  if (!cfg || !Array.isArray(cfg.accounts)) return null;
  return cfg.accounts.find((a) => a.id === cfg.activeAccountId) || null;
}

function getCurrentSkinSource() {
  const preset = appState.config?.activeSkinPreset;
  if (preset?.dataUrl) return preset.dataUrl;
  if (preset?.publicUrl) return preset.publicUrl;
  const acc = getActiveAccount();
  if (acc?.type === 'microsoft' && acc.skins?.length) {
    const active = acc.skins.find((s) => s.state === 'ACTIVE') || acc.skins[0];
    if (active?.url) return active.url;
  }
  return DEFAULT_SKIN_DATA_URL;
}

function getCurrentVariant() {
  return appState.config?.activeSkinPreset?.variant === 'slim' ? 'slim' : 'classic';
}

function getCurrentCapeSource() {
  const preset = appState.config?.activeSkinPreset;
  if (preset?.capeUrl) return preset.capeUrl;
  return null;
}

// ==================== VISOR 3D SKINVIEW3D & AVATAR 2D ====================

function init3DViewers() {
  const homeCanvas = document.getElementById('homeSkinCanvas');
  const editorCanvas = document.getElementById('editorSkinCanvas');

  if (typeof skinview3d === 'undefined') {
    return;
  }

  homeViewer = new skinview3d.SkinViewer({
    canvas: homeCanvas,
    width: 210,
    height: 230,
    skin: getCurrentSkinSource()
  });
  homeViewer.animation = new skinview3d.IdleAnimation();
  homeViewer.autoRotate = true;
  homeViewer.autoRotateSpeed = 0.55;
  homeViewer.zoom = 0.85;

  editorViewer = new skinview3d.SkinViewer({
    canvas: editorCanvas,
    width: 280,
    height: 360,
    skin: getCurrentSkinSource()
  });
  editorViewer.animation = new skinview3d.WalkingAnimation();
  editorViewer.zoom = 0.88;
}

function refreshViewersAndAvatar() {
  const skinSrc = getCurrentSkinSource();
  const modelType = getCurrentVariant(); // 'classic' | 'slim'
  const capeSrc = getCurrentCapeSource();
  const acc = getActiveAccount();

  if (homeViewer) {
    homeViewer.loadSkin(skinSrc, { model: modelType }).catch(() => {
      homeViewer.loadSkin(DEFAULT_SKIN_DATA_URL);
    });
    if (capeSrc && acc?.type === 'microsoft') {
      homeViewer.loadCape(capeSrc).catch(() => {});
    } else {
      homeViewer.loadCape(null);
    }
    homeViewer.nameTag = null;
  }

  if (editorViewer) {
    editorViewer.loadSkin(skinSrc, { model: modelType }).then(() => {
      applySecondLayerVisibility(secondLayerEnabled);
    }).catch(() => {
      editorViewer.loadSkin(DEFAULT_SKIN_DATA_URL);
    });
    if (capeSrc && acc?.type === 'microsoft') {
      editorViewer.loadCape(capeSrc).catch(() => {});
    } else {
      editorViewer.loadCape(null);
    }
    editorViewer.nameTag = null;
  }

  // Dibujar cara 2D pixelada en el avatar de la barra lateral
  const avatarCanvas = document.getElementById('avatarCanvas');
  const ctx = avatarCanvas.getContext('2d');
  ctx.imageSmoothingEnabled = false;
  const img = new Image();
  img.crossOrigin = 'anonymous';
  img.onload = () => {
    ctx.clearRect(0, 0, 40, 40);
    ctx.drawImage(img, 8, 8, 8, 8, 0, 0, 40, 40);
    // Capa exterior del sombrero (hat layer x:40, y:8)
    ctx.drawImage(img, 40, 8, 8, 8, 0, 0, 40, 40);
  };
  img.src = skinSrc;
}

function applySecondLayerVisibility(visible) {
  if (!editorViewer?.playerObject?.skin) return;
  const s = editorViewer.playerObject.skin;
  for (const part of ['head', 'body', 'rightArm', 'leftArm', 'rightLeg', 'leftLeg']) {
    if (s[part]?.outerLayer) {
      s[part].outerLayer.visible = visible;
    }
  }
}

// ==================== RENDERIZADO DE ESTADO EN LA INTERFAZ ====================

function renderAllState() {
  const cfg = appState.config;
  if (!cfg) return;

  document.getElementById('appVersionBadge').textContent = `v${appState.appVersion}`;
  document.getElementById('heroMcTag').textContent = `Minecraft ${cfg.mcVersion || '26.2'}`;
  document.getElementById('heroFabricTag').textContent = `Fabric ${cfg.fabricVersion || '0.20.1'}`;
  document.getElementById('repoLabelText').textContent = cfg.repo;

  // Cuenta activa
  const acc = getActiveAccount();
  const nameEl = document.getElementById('sidebarAccountName');
  const typeEl = document.getElementById('sidebarAccountType');
  if (acc) {
    nameEl.textContent = acc.username;
    typeEl.textContent = acc.type === 'microsoft' ? 'Cuenta Premium' : 'Cuenta No-Premium';
  } else {
    nameEl.textContent = 'Iniciar Sesión';
    typeEl.textContent = 'Premium o No-Premium';
  }

  // Lista de cuentas en el modal
  const accContainer = document.getElementById('accountsListContainer');
  accContainer.innerHTML = '';
  if (!cfg.accounts?.length) {
    accContainer.innerHTML = '<p class="tiny-hint">Aún no has agregado ninguna cuenta.</p>';
  } else {
    for (const a of cfg.accounts) {
      const row = document.createElement('div');
      row.className = `account-row-item ${a.id === cfg.activeAccountId ? 'active' : ''}`;
      row.innerHTML = `
        <div>
          <strong>${escapeHtml(a.username)}</strong>
          <div class="tiny-hint" style="margin:0">${a.type === 'microsoft' ? '🟢 Microsoft Premium' : '🎭 No-Premium (Offline)'}</div>
        </div>
        <div class="btn-row" style="margin:0">
          ${a.id === cfg.activeAccountId
            ? '<span class="tag tag-green">Activa</span>'
            : `<button type="button" class="secondary-btn btn-use-acc" data-id="${a.id}">Usar</button>`}
          <button type="button" class="danger-btn btn-del-acc" data-id="${a.id}" title="Eliminar cuenta">✕</button>
        </div>
      `;
      accContainer.appendChild(row);
    }
  }

  // Radios de variante de skin (classic vs slim)
  const variant = getCurrentVariant();
  for (const r of document.querySelectorAll('input[name="skinVariant"]')) {
    r.checked = r.value === variant;
  }

  // Link público actual
  const pubUrl = cfg.activeSkinPreset?.publicUrl || '';
  document.getElementById('outputSkinPublicUrl').value = pubUrl;
  const quickCopyBtn = document.getElementById('btnQuickCopySkinUrl');
  if (pubUrl) {
    quickCopyBtn.classList.remove('hidden');
  } else {
    quickCopyBtn.classList.add('hidden');
  }
  document.getElementById('homeSkinLinkInfo').innerHTML =
    'Tienes tu enlace directo <code>.png</code> <strong>listo</strong> para pegar, Busca a Navajas.';

  // Galería de Capas (combinar capas oficiales Microsoft si es Premium + presets 3D)
  renderCapesGallery();
  renderSavedSkinsGallery();

  // Opciones
  const ramSlider = document.getElementById('ramSlider');
  ramSlider.value = cfg.ramMb || 4096;
  document.getElementById('ramValueLabel').textContent = `${ramSlider.value} MB`;
  document.getElementById('inputInstanceDir').value = appState.instanceDir || '';
  document.getElementById('inputJavaPath').value = cfg.javaPath || '';
  document.getElementById('chkCloseOnPlay').checked = Boolean(cfg.closeLauncherOnPlay);

  // Estado del botón Admin
  const navAdminBtn = document.getElementById('navAdminBtn');
  if (appState.adminUnlocked) {
    navAdminBtn.classList.remove('hidden');
    if (cfg.adminConfig) {
      document.getElementById('adminGithubToken').value = cfg.adminConfig.githubToken || '';
      document.getElementById('adminSourceDir').value = cfg.adminConfig.sourceProfileDir || '';
      document.getElementById('adminModpackVersion').value = cfg.adminConfig.lastPublishedVersion || '1.0.0';
      document.getElementById('adminMcVersion').value = cfg.mcVersion || '26.2';
      document.getElementById('adminFabricVersion').value = cfg.fabricVersion || '0.20.1';
    }
  }

  refreshViewersAndAvatar();
}

function renderCapesGallery() {
  const box = document.getElementById('capesPanelBox');
  const container = document.getElementById('capeGallery');
  container.innerHTML = '';

  const acc = getActiveAccount();
  // Ocultar por completo el menú de Capas a cuentas No-Premium
  if (!acc || acc.type !== 'microsoft') {
    box.classList.add('hidden');
    return;
  }

  box.classList.remove('hidden');
  const activeUrl = appState.config?.activeSkinPreset?.capeUrl || '';
  const allCapes = [{ id: '', name: 'Sin Capa', url: '', official: true }];

  if (Array.isArray(acc.capes)) {
    for (const mcCape of acc.capes) {
      allCapes.push({
        id: mcCape.id,
        name: mcCape.alias || 'Capa Oficial',
        url: mcCape.url,
        official: true
      });
    }
  }

  for (const cape of allCapes) {
    const card = document.createElement('div');
    const isSelected = cape.url === activeUrl;
    card.className = `cape-item ${isSelected ? 'active' : ''}`;
    card.innerHTML = `
      <div class="cape-item-title">${escapeHtml(cape.name)}</div>
      <div class="cape-badge">${cape.url ? 'Oficial Mojang' : 'Ninguna'}</div>
    `;
    card.addEventListener('click', async () => {
      try {
        appState.config = await window.circoApi.setMojangCape(cape.id);
        showToast(cape.id ? `Capa "${cape.name}" equipada en tu cuenta` : 'Capa desactivada');
        renderAllState();
      } catch (err) {
        showToast(cleanError(err));
      }
    });
    container.appendChild(card);
  }
}

function renderSavedSkinsGallery() {
  const container = document.getElementById('savedSkinsGallery');
  container.innerHTML = '';
  const skins = appState.config?.savedSkins || [];

  if (skins.length === 0) {
    container.innerHTML = '<p class="tiny-hint">Las skins que subas aparecerán guardadas aquí.</p>';
    return;
  }

  const activeLocal = appState.config?.activeSkinPreset?.localPath;
  for (const s of skins) {
    const card = document.createElement('div');
    card.className = `saved-skin-card ${s.localPath === activeLocal ? 'active' : ''}`;
    card.innerHTML = `
      <button type="button" class="delete-mini-btn" title="Quitar de guardadas">✕</button>
      <canvas width="48" height="48" class="skin-thumb"></canvas>
      <div class="saved-skin-title">${escapeHtml(s.name || 'Skin')}</div>
      <div class="tiny-hint" style="margin:0">${s.variant === 'slim' ? 'Delgado 3px' : 'Clásico 4px'}</div>
    `;

    // Renderizar cara en miniatura
    const thumb = card.querySelector('canvas');
    const tctx = thumb.getContext('2d');
    tctx.imageSmoothingEnabled = false;
    const img = new Image();
    img.onload = () => {
      tctx.drawImage(img, 8, 8, 8, 8, 0, 0, 48, 48);
      tctx.drawImage(img, 40, 8, 8, 8, 0, 0, 48, 48);
    };
    img.src = s.dataUrl || DEFAULT_SKIN_DATA_URL;

    card.querySelector('.delete-mini-btn').addEventListener('click', async (ev) => {
      ev.stopPropagation();
      appState.config = await window.circoApi.deleteSavedSkin(s.id);
      renderAllState();
    });

    card.addEventListener('click', async () => {
      appState.config = await window.circoApi.saveActiveSkinPreset({
        localPath: s.localPath,
        publicUrl: s.publicUrl || '',
        variant: s.variant || 'classic'
      });
      renderAllState();
      showToast(`Skin "${s.name}" seleccionada`);
    });

    container.appendChild(card);
  }
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// ==================== FALLBACK LIGHT-DISMISS PARA <dialog closedby="any"> ====================

function setupDialogLightDismissFallback() {
  if (!('closedBy' in HTMLDialogElement.prototype)) {
    const outside = (e, dialog) => {
      const r = dialog.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    for (const dialog of document.querySelectorAll('dialog[closedby="any"]')) {
      let pressedOutside = false;
      dialog.addEventListener('pointerdown', (e) => {
        pressedOutside = outside(e, dialog);
      });
      dialog.addEventListener('pointerup', (e) => {
        if (pressedOutside && outside(e, dialog)) {
          dialog.close();
        }
      });
    }
  }
}

// ==================== CONEXIÓN DE EVENTOS ====================

function switchTab(tabId) {
  for (const btn of document.querySelectorAll('.nav-item')) {
    btn.classList.toggle('active', btn.dataset.tab === tabId);
  }
  for (const sec of document.querySelectorAll('.tab-view')) {
    sec.classList.toggle('active', sec.id === `tab-${tabId}`);
  }
}

async function refreshRemoteModpackInfo() {
  const tagEl = document.getElementById('heroModpackTag');
  const detailEl = document.getElementById('modpackDetailText');
  try {
    const status = await window.circoApi.checkModpackStatus();
    if (!status.published) {
      tagEl.textContent = status.localVersion ? `Versión ${status.localVersion}` : 'Sin versión';
      detailEl.textContent = status.localVersion
        ? `Actualizado — Versión ${status.localVersion}`
        : 'Sin modpack publicado todavía.';
      return;
    }
    if (status.needsUpdate) {
      tagEl.textContent = `Nueva versión ${status.remoteVersion}`;
      detailEl.textContent = `Nueva versión ${status.remoteVersion} disponible.`;
    } else {
      tagEl.textContent = `Actualizado v${status.remoteVersion}`;
      detailEl.textContent = `Actualizado — Versión ${status.remoteVersion}.`;
    }
  } catch (err) {
    tagEl.textContent = 'Sin conexión';
    detailEl.textContent = cleanError(err);
  }
}

function linkifyText(rawText) {
  const escaped = escapeHtml(rawText || '');
  return escaped.replace(/(https?:\/\/[^\s<]+)/gi, (url) => {
    return `<a href="${url}" class="news-link" data-external-url="${url}">${url}</a>`;
  });
}

async function loadServerNews() {
  const titleEl = document.getElementById('newsTitle');
  const bodyEl = document.getElementById('newsBody');
  const dateEl = document.getElementById('newsDate');
  const imgWrap = document.getElementById('newsImageWrap');
  const imgEl = document.getElementById('newsImage');
  try {
    const news = await window.circoApi.fetchServerNews();
    if (!news || !news.title) {
      titleEl.textContent = '📰 Noticias del Servidor';
      bodyEl.textContent = 'Aún no hay noticias publicadas. Aquí aparecerán los anuncios y eventos oficiales de El Circo de Comediantes V.';
      dateEl.textContent = '';
      imgWrap.classList.add('hidden');
      imgEl.removeAttribute('src');
      return;
    }
    titleEl.textContent = `📰 ${news.title}`;
    titleEl.style.color = news.titleColor || '#ffffff';
    bodyEl.innerHTML = linkifyText(news.body || '');
    if (news.publishedAt) {
      dateEl.textContent = new Date(news.publishedAt).toLocaleDateString('es-ES', {
        day: '2-digit',
        month: 'short',
        year: 'numeric'
      });
    }
    if (news.imageUrl) {
      imgEl.src = news.imageUrl;
      imgWrap.classList.remove('hidden');
    } else {
      imgWrap.classList.add('hidden');
    }
  } catch (_) {}
}

function bindUiEvents() {
  // Ventana
  document.getElementById('btnMinimize').addEventListener('click', () => window.circoApi.minimizeWindow());
  document.getElementById('btnMaximize').addEventListener('click', () => window.circoApi.toggleMaximizeWindow());
  document.getElementById('btnClose').addEventListener('click', () => window.circoApi.closeWindow());

  // Navegación lateral
  for (const btn of document.querySelectorAll('.nav-item')) {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  }
  document.getElementById('btnGoToSkins').addEventListener('click', () => switchTab('skins'));
  document.getElementById('btnOpenFolder').addEventListener('click', () => window.circoApi.openInstanceFolder());

  // Modal de Cuentas
  const accountsDialog = document.getElementById('accountsDialog');
  document.getElementById('openAccountsBtn').addEventListener('click', () => {
    accountsDialog.showModal();
  });
  accountsDialog.addEventListener('close', () => {
    accountsDialog.returnValue = '';
  });

  document.getElementById('btnOfflineLogin').addEventListener('click', async () => {
    const input = document.getElementById('offlineUsernameInput');
    try {
      appState.config = await window.circoApi.loginOffline(input.value);
      input.value = '';
      renderAllState();
      accountsDialog.close();
      showToast('¡Sesión No-Premium iniciada!');
    } catch (err) {
      showToast(err.message);
    }
  });

  document.getElementById('offlineUsernameInput').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      document.getElementById('btnOfflineLogin').click();
    }
  });

  document.getElementById('btnMicrosoftLogin').addEventListener('click', async () => {
    const btn = document.getElementById('btnMicrosoftLogin');
    btn.disabled = true;
    btn.textContent = 'Abriendo ventana de Microsoft...';
    try {
      appState.config = await window.circoApi.loginMicrosoft();
      renderAllState();
      accountsDialog.close();
      showToast('¡Cuenta Microsoft Premium conectada con éxito!');
    } catch (err) {
      showToast(err.message);
    } finally {
      btn.disabled = false;
      btn.textContent = 'Iniciar sesión con Microsoft';
    }
  });

  document.getElementById('accountsListContainer').addEventListener('click', async (e) => {
    const useBtn = e.target.closest('.btn-use-acc');
    const delBtn = e.target.closest('.btn-del-acc');
    if (useBtn) {
      appState.config = await window.circoApi.selectAccount(useBtn.dataset.id);
      renderAllState();
      showToast('Cuenta cambiada');
    } else if (delBtn) {
      appState.config = await window.circoApi.removeAccount(delBtn.dataset.id);
      renderAllState();
    }
  });

  // Camerino de Skins
  document.getElementById('btnUploadSkinPc').addEventListener('click', async () => {
    const filePath = await window.circoApi.pickSkinPng();
    if (!filePath) return;
    showToast('Subiendo skin y generando enlace .PNG...');
    try {
      const res = await window.circoApi.importSkinFile(filePath);
      appState.config = res.config;
      renderAllState();
      if (res.uploadWarning) {
        showToast('Skin cargada localmente (pulsa Generar Link si necesitas URL).');
      } else {
        showToast('¡Skin cargada y enlace .PNG directo generado!');
      }
    } catch (err) {
      showToast(err.message);
    }
  });

  document.getElementById('btnLoadFromUrl').addEventListener('click', async () => {
    const val = document.getElementById('inputSkinUrlOrNick').value.trim();
    if (!val) return showToast('Pega primero un enlace .png o de Imgur.');
    try {
      const res = await window.circoApi.importSkinUrl(val);
      appState.config = res.config;
      renderAllState();
      showToast('¡Skin importada desde enlace!');
    } catch (err) {
      showToast(err.message);
    }
  });

  document.getElementById('btnLoadFromNick').addEventListener('click', async () => {
    const val = document.getElementById('inputSkinUrlOrNick').value.trim();
    if (!val) return showToast('Escribe el Nick de un jugador Premium.');
    try {
      const res = await window.circoApi.fetchSkinByNick(val);
      appState.config = res.config;
      renderAllState();
      showToast(`¡Skin de ${val} cargada!`);
    } catch (err) {
      showToast(cleanError(err));
    }
  });

  for (const radio of document.querySelectorAll('input[name="skinVariant"]')) {
    radio.addEventListener('change', async (e) => {
      appState.config = await window.circoApi.saveActiveSkinPreset({ variant: e.target.value });
      renderAllState();
    });
  }

  document.getElementById('btnGenerateSkinUrl').addEventListener('click', async () => {
    const btn = document.getElementById('btnGenerateSkinUrl');
    btn.disabled = true;
    btn.textContent = 'Subiendo...';
    try {
      const res = await window.circoApi.generatePublicLink();
      appState.config = res.config;
      renderAllState();
      await window.circoApi.copyToClipboard(res.publicUrl);
      showToast('¡Enlace .PNG generado y copiado al portapapeles!');
    } catch (err) {
      showToast(err.message);
    } finally {
      btn.disabled = false;
      btn.textContent = '☁️ Generar Link';
    }
  });

  const copySkinLinkHandler = async () => {
    const url = document.getElementById('outputSkinPublicUrl').value.trim();
    if (!url) return showToast('Primero sube una skin o genera su enlace .PNG.');
    await window.circoApi.copyToClipboard(url);
    showToast('¡Enlace .PNG copiado! Ya puedes pegarlo en el NPC del servidor.');
  };
  document.getElementById('btnCopySkinUrl').addEventListener('click', copySkinLinkHandler);
  document.getElementById('btnQuickCopySkinUrl').addEventListener('click', copySkinLinkHandler);

  document.getElementById('btnApplyMojangSkin').addEventListener('click', async () => {
    const btn = document.getElementById('btnApplyMojangSkin');
    btn.disabled = true;
    try {
      appState.config = await window.circoApi.applySkinToMojang({
        variant: getCurrentVariant()
      });
      renderAllState();
      showToast('¡Skin aplicada oficialmente en tu cuenta Microsoft de Minecraft!');
    } catch (err) {
      showToast(err.message);
    } finally {
      btn.disabled = false;
    }
  });

  // Controles del Espejo 3D
  document.getElementById('btnToggleWalk').addEventListener('click', (e) => {
    walkingEnabled = !walkingEnabled;
    e.currentTarget.classList.toggle('active', walkingEnabled);
    e.currentTarget.textContent = walkingEnabled ? '🚶 Animación: ON' : '🧍 Animación: OFF';
    if (editorViewer) {
      editorViewer.animation = walkingEnabled ? new skinview3d.WalkingAnimation() : null;
    }
  });

  document.getElementById('btnToggleLayer').addEventListener('click', (e) => {
    secondLayerEnabled = !secondLayerEnabled;
    e.currentTarget.classList.toggle('active', secondLayerEnabled);
    e.currentTarget.textContent = secondLayerEnabled ? '🧥 2da Capa: ON' : '🧥 2da Capa: OFF';
    applySecondLayerVisibility(secondLayerEnabled);
  });

  document.getElementById('btnResetCamera').addEventListener('click', () => {
    if (editorViewer) editorViewer.resetCameraPose();
  });

  // Consola
  document.getElementById('btnClearLogs').addEventListener('click', () => {
    document.getElementById('consoleOutput').textContent = '';
  });
  document.getElementById('btnCopyLogs').addEventListener('click', async () => {
    await window.circoApi.copyToClipboard(document.getElementById('consoleOutput').textContent);
    showToast('Registro copiado al portapapeles');
  });

  // Opciones
  const ramSlider = document.getElementById('ramSlider');
  ramSlider.addEventListener('input', () => {
    document.getElementById('ramValueLabel').textContent = `${ramSlider.value} MB`;
  });
  ramSlider.addEventListener('change', async () => {
    const res = await window.circoApi.updateSettings({ ramMb: Number(ramSlider.value) });
    appState.config = res.config;
    showToast(`Memoria RAM ajustada a ${ramSlider.value} MB`);
  });

  document.getElementById('btnPickInstanceDir').addEventListener('click', async () => {
    const picked = await window.circoApi.pickFolder(appState.instanceDir);
    if (!picked) return;
    const res = await window.circoApi.updateSettings({ customInstanceDir: picked });
    appState.instanceDir = res.instanceDir;
    appState.config = res.config;
    renderAllState();
    refreshRemoteModpackInfo();
    showToast('Carpeta de instancia actualizada');
  });

  document.getElementById('btnResetInstanceDir').addEventListener('click', async () => {
    const res = await window.circoApi.updateSettings({ customInstanceDir: '' });
    appState.instanceDir = res.instanceDir;
    appState.config = res.config;
    renderAllState();
    refreshRemoteModpackInfo();
    showToast('Restaurada la carpeta por defecto de Circo Launcher');
  });

  document.getElementById('btnSaveSettings').addEventListener('click', async () => {
    const javaPath = document.getElementById('inputJavaPath').value.trim();
    const closeLauncherOnPlay = document.getElementById('chkCloseOnPlay').checked;
    const res = await window.circoApi.updateSettings({ javaPath, closeLauncherOnPlay });
    appState.config = res.config;
    showToast('Opciones guardadas correctamente');
  });

  document.getElementById('chkCloseOnPlay').addEventListener('change', async (e) => {
    const res = await window.circoApi.updateSettings({ closeLauncherOnPlay: e.target.checked });
    appState.config = res.config;
  });

  document.getElementById('btnCheckLauncherUpdate').addEventListener('click', async () => {
    const res = await window.circoApi.checkAppUpdate();
    if (!res.packaged) {
      document.getElementById('launcherUpdateStatusText').textContent = res.message;
    }
  });

  document.getElementById('appUpdateBtn').addEventListener('click', () => {
    window.circoApi.installAppUpdate();
  });
  document.getElementById('btnInstallLauncherUpdate').addEventListener('click', () => {
    window.circoApi.installAppUpdate();
  });

  // Modpack & JUGAR
  document.getElementById('btnCheckModpack').addEventListener('click', () => {
    refreshRemoteModpackInfo();
    showToast('Estado del Modpack verificado');
  });

  document.getElementById('btnSyncOnly').addEventListener('click', async () => {
    const btn = document.getElementById('btnSyncOnly');
    btn.disabled = true;
    try {
      await window.circoApi.syncModpackOnly();
      await refreshRemoteModpackInfo();
      showToast('¡Paquete actualizado correctamente!');
    } catch (err) {
      showToast(cleanError(err));
    } finally {
      btn.disabled = false;
    }
  });

  document.getElementById('btnReinstallPack').addEventListener('click', async () => {
    const btn = document.getElementById('btnReinstallPack');
    btn.disabled = true;
    btn.textContent = 'Reinstalando...';
    try {
      await window.circoApi.reinstallModpack();
      await refreshRemoteModpackInfo();
      showToast('¡Paquete reinstalado desde cero correctamente!');
    } catch (err) {
      showToast(cleanError(err));
    } finally {
      btn.disabled = false;
      btn.textContent = 'Reinstalar';
    }
  });

  // Abrir imagen de noticia en grande (zoom lightbox)
  const lightboxDialog = document.getElementById('imageLightboxDialog');
  document.getElementById('newsImage').addEventListener('click', (e) => {
    const src = e.currentTarget.getAttribute('src');
    if (!src) return;
    document.getElementById('lightboxImage').src = src;
    lightboxDialog.showModal();
  });

  // Reinstalar Launcher de 0
  const factoryResetDialog = document.getElementById('factoryResetDialog');
  document.getElementById('btnFactoryResetLauncher').addEventListener('click', () => {
    factoryResetDialog.showModal();
  });
  document.getElementById('btnConfirmFactoryReset').addEventListener('click', async () => {
    await window.circoApi.factoryResetLauncher();
  });

  // Abrir links clickeables dentro de Noticias en el navegador del usuario
  document.getElementById('newsBody').addEventListener('click', (e) => {
    const link = e.target.closest('a[data-external-url]');
    if (link) {
      e.preventDefault();
      window.circoApi.openExternalUrl(link.dataset.externalUrl);
    }
  });

  document.getElementById('btnPlayGame').addEventListener('click', async () => {
    if (!getActiveAccount()) {
      accountsDialog.showModal();
      showToast('Primero elige o ingresa tu cuenta para jugar');
      return;
    }
    const playBtn = document.getElementById('btnPlayGame');
    playBtn.disabled = true;
    document.getElementById('playBtnLabel').textContent = 'PREPARANDO...';
    try {
      await window.circoApi.launchGame();
    } catch (err) {
      playBtn.disabled = false;
      document.getElementById('playBtnLabel').textContent = 'JUGAR AHORA';
      showToast(err.message);
      appendLog(`[Error] ${err.message}`);
    }
  });

  document.getElementById('btnStopGame').addEventListener('click', async () => {
    await window.circoApi.stopGame();
  });

  // ==================== MODO ADMIN ====================
  const adminDialog = document.getElementById('adminUnlockDialog');
  document.getElementById('btnOpenAdminDialog').addEventListener('click', () => {
    if (appState.adminUnlocked) {
      switchTab('admin');
      return;
    }
    document.getElementById('adminUnlockError').textContent = '';
    document.getElementById('adminPasswordInput').value = '';
    adminDialog.showModal();
  });
  adminDialog.addEventListener('close', () => {
    adminDialog.returnValue = '';
  });

  const confirmUnlockAdmin = async () => {
    const pwd = document.getElementById('adminPasswordInput').value;
    try {
      const res = await window.circoApi.unlockAdmin(pwd);
      appState.adminUnlocked = res.unlocked;
      appState.config = res.config;
      adminDialog.close();
      renderAllState();
      switchTab('admin');
      showToast('👑 Modo Administrador desbloqueado');
      triggerAdminScan();
    } catch (err) {
      document.getElementById('adminUnlockError').textContent = err.message;
    }
  };

  document.getElementById('btnConfirmAdminUnlock').addEventListener('click', confirmUnlockAdmin);
  document.getElementById('adminPasswordInput').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      confirmUnlockAdmin();
    }
  });

  document.getElementById('btnToggleTokenVis').addEventListener('click', () => {
    const inp = document.getElementById('adminGithubToken');
    inp.type = inp.type === 'password' ? 'text' : 'password';
  });

  document.getElementById('btnSaveAdminToken').addEventListener('click', async () => {
    const token = document.getElementById('adminGithubToken').value.trim();
    appState.config = await window.circoApi.saveAdminConfig({ githubToken: token });
    showToast('Token guardado de forma segura en tu PC');
  });

  document.getElementById('btnPickAdminSource').addEventListener('click', async () => {
    const cur = document.getElementById('adminSourceDir').value;
    const picked = await window.circoApi.pickFolder(cur);
    if (!picked) return;
    document.getElementById('adminSourceDir').value = picked;
    await window.circoApi.saveAdminConfig({ sourceProfileDir: picked });
    triggerAdminScan();
  });

  document.getElementById('btnScanAdminSource').addEventListener('click', triggerAdminScan);

  document.getElementById('btnPublishModpack').addEventListener('click', async () => {
    const btn = document.getElementById('btnPublishModpack');
    const includeFolders = getSelectedAdminFolders();
    if (includeFolders.length === 0) {
      return showToast('Selecciona al menos una carpeta para sincronizar.');
    }

    btn.disabled = true;
    btn.textContent = '⏳ Empaquetando y subiendo a GitHub Releases...';
    try {
      const payload = {
        githubToken: document.getElementById('adminGithubToken').value.trim(),
        sourceDir: document.getElementById('adminSourceDir').value.trim(),
        version: document.getElementById('adminModpackVersion').value.trim(),
        mcVersion: document.getElementById('adminMcVersion').value.trim(),
        fabricVersion: document.getElementById('adminFabricVersion').value.trim(),
        changelog: document.getElementById('adminChangelog').value.trim(),
        includeFolders,
        forceFullRebuild: document.getElementById('adminForceFull').checked
      };
      const res = await window.circoApi.publishModpack(payload);
      appState.config = res.config;
      renderAllState();
      await refreshRemoteModpackInfo();
      showToast(
        `¡Modpack v${res.result.version} publicado! (${res.result.uploadedArchivesCount} paquetes subidos, ${res.result.reusedArchivesCount} reutilizados)`
      );
    } catch (err) {
      showToast(err.message);
      appendLog(`[Admin Error] ${err.message}`);
    } finally {
      btn.disabled = false;
      btn.textContent = '🚀 Publicar Actualización del Modpack en la Nube';
    }
  });

  document.getElementById('btnPickAdminNewsImg').addEventListener('click', async () => {
    const picked = await window.circoApi.pickImageFile();
    if (picked) {
      document.getElementById('adminNewsImage').value = picked;
    }
  });

  document.getElementById('btnPublishNews').addEventListener('click', async () => {
    const btn = document.getElementById('btnPublishNews');
    const title = document.getElementById('adminNewsTitle').value.trim();
    const titleColor = document.getElementById('adminNewsColor').value || '#ffb703';
    const imgInput = document.getElementById('adminNewsImage').value.trim();
    const body = document.getElementById('adminNewsBody').value.trim();
    const isUrl = /^https?:\/\//i.test(imgInput);

    btn.disabled = true;
    btn.textContent = 'Subiendo noticia...';
    try {
      await window.circoApi.publishServerNews({
        githubToken: document.getElementById('adminGithubToken').value.trim(),
        title,
        titleColor,
        body,
        imagePath: isUrl ? '' : imgInput,
        imageUrl: isUrl ? imgInput : ''
      });
      await loadServerNews();
      showToast('¡Noticia publicada en el Inicio para todos los jugadores!');
    } catch (err) {
      showToast(cleanError(err));
    } finally {
      btn.disabled = false;
      btn.textContent = 'Subir Noticia';
    }
  });

  document.getElementById('btnDeleteNews').addEventListener('click', async () => {
    const btn = document.getElementById('btnDeleteNews');
    btn.disabled = true;
    try {
      await window.circoApi.deleteServerNews({
        githubToken: document.getElementById('adminGithubToken').value.trim()
      });
      document.getElementById('adminNewsTitle').value = '';
      document.getElementById('adminNewsImage').value = '';
      document.getElementById('adminNewsBody').value = '';
      await loadServerNews();
      showToast('Noticia eliminada correctamente');
    } catch (err) {
      showToast(cleanError(err));
    } finally {
      btn.disabled = false;
    }
  });

  // Listeners de progreso, consola y estado del proceso en tiempo real
  window.circoApi.onProgress(({ phase, percent }) => {
    document.getElementById('statusPhaseText').textContent = phase || '';
    const pct = Math.max(0, Math.min(100, Number(percent) || 0));
    document.getElementById('mainProgressBar').value = pct;
    document.getElementById('statusPercentText').textContent = pct > 0 ? `${pct}%` : '';
  });

  window.circoApi.onGameLog((line) => {
    appendLog(line);
  });

  window.circoApi.onGameState(({ running }) => {
    appState.isGameRunning = running;
    const playBtn = document.getElementById('btnPlayGame');
    const stopBtn = document.getElementById('btnStopGame');
    const playLabel = document.getElementById('playBtnLabel');
    if (running) {
      playBtn.disabled = true;
      playLabel.textContent = 'EN EJECUCIÓN';
      stopBtn.classList.remove('hidden');
    } else {
      playBtn.disabled = false;
      playLabel.textContent = 'JUGAR AHORA';
      stopBtn.classList.add('hidden');
    }
  });

  window.circoApi.onAppUpdateStatus((info) => {
    const statusText = document.getElementById('launcherUpdateStatusText');
    const pill = document.getElementById('appUpdateBtn');
    const installBtn = document.getElementById('btnInstallLauncherUpdate');
    if (statusText && info.message) {
      statusText.textContent = info.message;
    }
    if (info.state === 'downloaded') {
      pill.textContent = `Instalar v${info.version} y reiniciar`;
      pill.classList.remove('hidden');
      installBtn.classList.remove('hidden');
      showToast(`¡Actualización v${info.version} lista! Haz clic en "Instalar y reiniciar".`);
    }
  });
}

function getSelectedAdminFolders() {
  return Array.from(document.querySelectorAll('.admin-folder-chk:checked')).map((el) => el.value);
}

async function triggerAdminScan() {
  const box = document.getElementById('adminScanSummary');
  const sourceDir = document.getElementById('adminSourceDir').value.trim();
  const includeFolders = getSelectedAdminFolders();
  try {
    const sum = await window.circoApi.scanAdminProfile({ sourceDir, includeFolders });
    const parts = Object.entries(sum.categories).map(
      ([cat, info]) => `<strong>${cat}</strong>: ${info.filesCount} archivos (${info.sizeMb} MB)`
    );
    box.innerHTML =
      `✅ Total detectado: <strong>${sum.totalFiles} archivos (${sum.totalMb} MB)</strong><br>` +
      parts.join(' • ') +
      (sum.hasServersDat ? ' • <strong>servers.dat</strong> incluido' : '');
  } catch (err) {
    box.textContent = `⚠️ ${err.message}`;
  }
}

// ==================== ARRANQUE INICIAL ====================

window.addEventListener('DOMContentLoaded', async () => {
  setupDialogLightDismissFallback();
  const init = await window.circoApi.getInitialState();
  appState = { ...appState, ...init };
  init3DViewers();
  bindUiEvents();
  renderAllState();
  refreshRemoteModpackInfo();
  loadServerNews();
});
