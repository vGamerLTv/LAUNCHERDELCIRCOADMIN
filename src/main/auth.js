const crypto = require('crypto');
const { BrowserWindow, session } = require('electron');

// Cliente oficial público de Xbox/Minecraft para flujo OAuth2 Desktop
const MS_CLIENT_ID = '00000000402b5328';
const MS_REDIRECT_URI = 'https://login.live.com/oauth20_desktop.srf';
const MS_SCOPE = 'service::user.auth.xboxlive.com::MBI_SSL';

/**
 * Genera el UUID v3 estándar de Minecraft Offline ("OfflinePlayer:<username>")
 * idéntico al que calcula PaperMC / Spigot en servidores No-Premium.
 */
function generateOfflineUuid(username) {
  const md5Bytes = crypto.createHash('md5').update(`OfflinePlayer:${username}`, 'utf8').digest();
  md5Bytes[6] = (md5Bytes[6] & 0x0f) | 0x30; // version 3
  md5Bytes[8] = (md5Bytes[8] & 0x3f) | 0x80; // variant RFC4122
  const hex = md5Bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

function createOfflineAccount(username) {
  const clean = (username || '').trim();
  if (!/^[a-zA-Z0-9_]{3,16}$/.test(clean)) {
    throw new Error('El nombre de usuario debe tener entre 3 y 16 caracteres (letras, números o guion bajo).');
  }
  const uuid = generateOfflineUuid(clean);
  return {
    id: `offline_${uuid}`,
    type: 'offline',
    username: clean,
    uuid,
    accessToken: '0',
    xuid: '0',
    skins: [],
    capes: [],
    createdAt: Date.now()
  };
}

function openMicrosoftOAuthWindow(parentWindow) {
  return new Promise((resolve, reject) => {
    const authPartition = `persist:msauth_${Date.now()}`;
    const authSession = session.fromPartition(authPartition);
    const authorizeUrl =
      `https://login.live.com/oauth20_authorize.srf` +
      `?client_id=${encodeURIComponent(MS_CLIENT_ID)}` +
      `&response_type=code` +
      `&scope=${encodeURIComponent(MS_SCOPE)}` +
      `&redirect_uri=${encodeURIComponent(MS_REDIRECT_URI)}` +
      `&prompt=select_account`;

    const win = new BrowserWindow({
      width: 520,
      height: 680,
      parent: parentWindow || undefined,
      modal: Boolean(parentWindow),
      title: 'Iniciar sesión con Microsoft — Circo Launcher',
      autoHideMenuBar: true,
      backgroundColor: '#121318',
      webPreferences: {
        nodeIntegration: false,
        contextIsolation: true,
        session: authSession
      }
    });

    let settled = false;

    const handleRedirect = (urlStr) => {
      if (settled) return;
      if (!urlStr.startsWith(MS_REDIRECT_URI)) return;
      try {
        const parsed = new URL(urlStr);
        const code = parsed.searchParams.get('code');
        const error = parsed.searchParams.get('error');
        if (code) {
          settled = true;
          win.close();
          resolve(code);
        } else if (error) {
          settled = true;
          win.close();
          reject(new Error(parsed.searchParams.get('error_description') || 'Inicio de sesión cancelado.'));
        }
      } catch (err) {
        settled = true;
        win.close();
        reject(err);
      }
    };

    win.webContents.on('will-redirect', (_event, url) => handleRedirect(url));
    win.webContents.on('will-navigate', (_event, url) => handleRedirect(url));
    win.webContents.on('did-navigate', (_event, url) => handleRedirect(url));

    win.on('closed', () => {
      if (!settled) {
        settled = true;
        reject(new Error('Ventana de inicio de sesión cerrada por el usuario.'));
      }
    });

    win.loadURL(authorizeUrl);
  });
}

async function exchangeMsToken(params) {
  const body = new URLSearchParams({
    client_id: MS_CLIENT_ID,
    redirect_uri: MS_REDIRECT_URI,
    scope: MS_SCOPE,
    ...params
  });

  const res = await fetch('https://login.live.com/oauth20_token.srf', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString()
  });

  const data = await res.json();
  if (!res.ok || !data.access_token) {
    throw new Error(data.error_description || 'Error al obtener token de Microsoft.');
  }
  return data;
}

async function authenticateMinecraftChain(msAccessToken, msRefreshToken) {
  // 1. Xbox Live Auth
  const xblRes = await fetch('https://user.auth.xboxlive.com/user/authenticate', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json'
    },
    body: JSON.stringify({
      Properties: {
        AuthMethod: 'RPS',
        SiteName: 'user.auth.xboxlive.com',
        RpsTicket: msAccessToken
      },
      RelyingParty: 'http://auth.xboxlive.com',
      TokenType: 'JWT'
    })
  });
  if (!xblRes.ok) {
    throw new Error('No se pudo autenticar con Xbox Live.');
  }
  const xblData = await xblRes.json();
  const xblToken = xblData.Token;
  const uhs = xblData?.DisplayClaims?.xui?.[0]?.uhs;

  // 2. XSTS Token para Minecraft Services
  const xstsRes = await fetch('https://xsts.auth.xboxlive.com/xsts/authorize', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json'
    },
    body: JSON.stringify({
      Properties: {
        SandboxId: 'RETAIL',
        UserTokens: [xblToken]
      },
      RelyingParty: 'rp://api.minecraftservices.com/',
      TokenType: 'JWT'
    })
  });

  const xstsData = await xstsRes.json();
  if (!xstsRes.ok || !xstsData.Token) {
    if (xstsData?.XErr === 2148916233) {
      throw new Error('Esta cuenta de Microsoft no tiene un perfil de Xbox creado.');
    }
    if (xstsData?.XErr === 2148916238) {
      throw new Error('Cuenta menor de edad: requiere aprobación familiar en Xbox.');
    }
    throw new Error('Error al autorizar XSTS para Minecraft.');
  }

  const xstsToken = xstsData.Token;
  const xuid = xstsData?.DisplayClaims?.xui?.[0]?.xid || '0';

  // 3. Minecraft Access Token
  const mcAuthRes = await fetch('https://api.minecraftservices.com/authentication/login_with_xbox', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json'
    },
    body: JSON.stringify({
      identityToken: `XBL3.0 x=${uhs};${xstsToken}`
    })
  });
  if (!mcAuthRes.ok) {
    throw new Error('Error al iniciar sesión en los servicios de Minecraft.');
  }
  const mcAuthData = await mcAuthRes.json();
  const mcAccessToken = mcAuthData.access_token;
  const expiresAt = Date.now() + (mcAuthData.expires_in || 86400) * 1000 - 60000;

  // 4. Obtener perfil de Minecraft Java (UUID, Nick, Skins y Capas oficiales)
  const profileRes = await fetch('https://api.minecraftservices.com/minecraft/profile', {
    headers: {
      Authorization: `Bearer ${mcAccessToken}`
    }
  });

  if (profileRes.status === 404) {
    throw new Error('Esta cuenta de Microsoft no posee Minecraft: Java Edition comprado (puedes ingresar como No-Premium).');
  }
  if (!profileRes.ok) {
    throw new Error('No se pudo obtener el perfil de Minecraft Java.');
  }

  const profile = await profileRes.json();
  const rawUuid = profile.id;
  const formattedUuid = rawUuid.includes('-')
    ? rawUuid
    : `${rawUuid.slice(0, 8)}-${rawUuid.slice(8, 12)}-${rawUuid.slice(12, 16)}-${rawUuid.slice(16, 20)}-${rawUuid.slice(20, 32)}`;

  return {
    id: `microsoft_${formattedUuid}`,
    type: 'microsoft',
    username: profile.name,
    uuid: formattedUuid,
    accessToken: mcAccessToken,
    msRefreshToken,
    expiresAt,
    xuid,
    skins: profile.skins || [],
    capes: profile.capes || [],
    createdAt: Date.now()
  };
}

async function loginMicrosoft(parentWindow) {
  const code = await openMicrosoftOAuthWindow(parentWindow);
  const msTokens = await exchangeMsToken({
    grant_type: 'authorization_code',
    code
  });
  return authenticateMinecraftChain(msTokens.access_token, msTokens.refresh_token);
}

async function ensureFreshAccount(account) {
  if (!account || account.type !== 'microsoft') {
    return account;
  }
  if (account.expiresAt && Date.now() < account.expiresAt && account.accessToken) {
    return account;
  }
  if (!account.msRefreshToken) {
    throw new Error('La sesión de Microsoft expiró. Por favor vuelve a iniciar sesión.');
  }
  const msTokens = await exchangeMsToken({
    grant_type: 'refresh_token',
    refresh_token: account.msRefreshToken
  });
  return authenticateMinecraftChain(msTokens.access_token, msTokens.refresh_token || account.msRefreshToken);
}

async function refreshMinecraftProfile(account) {
  if (!account || account.type !== 'microsoft') return account;
  const fresh = await ensureFreshAccount(account);
  const profileRes = await fetch('https://api.minecraftservices.com/minecraft/profile', {
    headers: { Authorization: `Bearer ${fresh.accessToken}` }
  });
  if (profileRes.ok) {
    const profile = await profileRes.json();
    fresh.username = profile.name || fresh.username;
    fresh.skins = profile.skins || [];
    fresh.capes = profile.capes || [];
  }
  return fresh;
}

module.exports = {
  generateOfflineUuid,
  createOfflineAccount,
  loginMicrosoft,
  ensureFreshAccount,
  refreshMinecraftProfile
};
