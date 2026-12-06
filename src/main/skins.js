const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { getBaseLauncherDir } = require('./store');
const { ensureFreshAccount } = require('./auth');

/**
 * Convierte enlaces de páginas Imgur (ej. imgur.com/abc) a enlace directo .png
 */
function normalizeSkinUrl(rawUrl) {
  const trimmed = (rawUrl || '').trim();
  if (!trimmed) return '';
  try {
    const u = new URL(trimmed);
    if (u.hostname === 'imgur.com' || u.hostname === 'www.imgur.com') {
      const parts = u.pathname.split('/').filter(Boolean);
      const id = parts[parts.length - 1];
      if (id && !id.includes('.')) {
        return `https://i.imgur.com/${id}.png`;
      }
    }
    return trimmed;
  } catch (_) {
    return trimmed;
  }
}

/**
 * Sube un buffer PNG a MineSkin (el mismo backend oficial de SkinsRestorer, devuelve URL textures.minecraft.net)
 * con respaldo automático a Catbox/Litterbox para que el NPC Barbería de Navajas siempre lo acepte.
 */
async function uploadSkinBufferToPublicUrl(pngBuffer, variant = 'classic') {
  const errors = [];

  // Opción 1: MineSkin API (genera enlace oficial https://textures.minecraft.net/texture/...)
  try {
    const form = new FormData();
    form.append('variant', variant === 'slim' ? 'slim' : 'classic');
    form.append('visibility', '1');
    form.append('file', new Blob([pngBuffer], { type: 'image/png' }), 'skin.png');

    const res = await fetch('https://api.mineskin.org/generate/upload', {
      method: 'POST',
      headers: { 'User-Agent': 'CircoLauncher/1.0.2' },
      body: form
    });
    if (res.ok) {
      const data = await res.json();
      const texUrl = data?.data?.texture?.url;
      if (texUrl && texUrl.startsWith('http')) {
        return texUrl.replace(/^http:\/\//i, 'https://');
      }
    }
    errors.push(`MineSkin HTTP ${res.status}`);
  } catch (err) {
    errors.push(`MineSkin: ${err.message}`);
  }

  // Opción 2: Catbox.moe (enlace directo permanente https://files.catbox.moe/xxxxxx.png)
  try {
    const form = new FormData();
    form.append('reqtype', 'fileupload');
    form.append('fileToUpload', new Blob([pngBuffer], { type: 'image/png' }), 'skin.png');

    const res = await fetch('https://catbox.moe/user/api.php', {
      method: 'POST',
      headers: { 'User-Agent': 'CircoLauncher/1.0.2' },
      body: form
    });
    if (res.ok) {
      const text = (await res.text()).trim();
      if (text.startsWith('https://') && text.endsWith('.png')) {
        return text;
      }
    }
    errors.push(`Catbox HTTP ${res.status}`);
  } catch (err) {
    errors.push(`Catbox: ${err.message}`);
  }

  // Opción 3: Litterbox (72h directo .png)
  try {
    const form = new FormData();
    form.append('reqtype', 'fileupload');
    form.append('time', '72h');
    form.append('fileToUpload', new Blob([pngBuffer], { type: 'image/png' }), 'skin.png');

    const res = await fetch('https://litterbox.catbox.moe/resources/internals/api.php', {
      method: 'POST',
      headers: { 'User-Agent': 'CircoLauncher/1.0.2' },
      body: form
    });
    if (res.ok) {
      const text = (await res.text()).trim();
      if (text.startsWith('https://') && text.endsWith('.png')) {
        return text;
      }
    }
    errors.push(`Litterbox HTTP ${res.status}`);
  } catch (err) {
    errors.push(`Litterbox: ${err.message}`);
  }

  throw new Error(`No se pudo generar el link público .png (${errors.join(', ')}).`);
}

function saveSkinBufferLocally(pngBuffer, label = 'Skin') {
  const skinsDir = path.join(getBaseLauncherDir(), 'skins');
  fs.mkdirSync(skinsDir, { recursive: true });
  const hash = crypto.createHash('sha1').update(pngBuffer).digest('hex').slice(0, 12);
  const filePath = path.join(skinsDir, `skin_${hash}.png`);
  fs.writeFileSync(filePath, pngBuffer);
  return {
    id: `skin_${hash}`,
    name: label,
    localPath: filePath,
    dataUrl: `data:image/png;base64,${pngBuffer.toString('base64')}`
  };
}

function readLocalSkinAsDataUrl(filePath) {
  if (!filePath || !fs.existsSync(filePath)) return null;
  const buf = fs.readFileSync(filePath);
  return `data:image/png;base64,${buf.toString('base64')}`;
}

/**
 * Obtiene la skin y capa oficial de cualquier nick Premium desde Mojang API
 */
async function fetchSkinByMinecraftNick(nickname) {
  const clean = (nickname || '').trim();
  if (!clean) throw new Error('Ingresa un nick de Minecraft válido.');

  const profRes = await fetch(`https://api.mojang.com/users/profiles/minecraft/${encodeURIComponent(clean)}`);
  if (!profRes.ok) {
    throw new Error(`No se encontró ningún jugador Premium llamado "${clean}".`);
  }
  const prof = await profRes.json();

  const sessRes = await fetch(`https://sessionserver.mojang.com/session/minecraft/profile/${prof.id}`);
  if (!sessRes.ok) {
    throw new Error('No se pudieron obtener las texturas de Mojang.');
  }
  const sessData = await sessRes.json();
  const texProp = (sessData.properties || []).find((p) => p.name === 'textures');
  if (!texProp) {
    throw new Error('Este perfil no tiene texturas públicas.');
  }

  const decoded = JSON.parse(Buffer.from(texProp.value, 'base64').toString('utf8'));
  const skinObj = decoded?.textures?.SKIN;
  const capeObj = decoded?.textures?.CAPE;
  if (!skinObj?.url) {
    throw new Error('El jugador no tiene una skin personalizada.');
  }

  const imgRes = await fetch(skinObj.url);
  const pngBuffer = Buffer.from(await imgRes.arrayBuffer());
  const saved = saveSkinBufferLocally(pngBuffer, prof.name);

  return {
    ...saved,
    publicUrl: skinObj.url,
    variant: skinObj?.metadata?.model === 'slim' ? 'slim' : 'classic',
    capeUrl: capeObj?.url || ''
  };
}

/**
 * Descarga una skin desde cualquier URL (.png o Imgur), la guarda localmente y devuelve su dataUrl
 */
async function importSkinFromUrl(rawUrl) {
  const directUrl = normalizeSkinUrl(rawUrl);
  if (!directUrl.startsWith('http://') && !directUrl.startsWith('https://')) {
    throw new Error('Ingresa un enlace válido http:// o https://');
  }
  const res = await fetch(directUrl, {
    headers: { 'User-Agent': 'CircoLauncher/1.0' }
  });
  if (!res.ok) {
    throw new Error(`No se pudo descargar la imagen (HTTP ${res.status}).`);
  }
  const buf = Buffer.from(await res.arrayBuffer());
  // Validar firma PNG (89 50 4E 47)
  if (buf.length < 64 || buf[0] !== 0x89 || buf[1] !== 0x50 || buf[2] !== 0x4e || buf[3] !== 0x47) {
    throw new Error('El enlace no apunta a un archivo .PNG válido.');
  }
  const saved = saveSkinBufferLocally(buf, 'Skin desde URL');
  return {
    ...saved,
    publicUrl: directUrl
  };
}

/**
 * Si el jugador inició sesión con cuenta Microsoft Premium, sube la skin directamente a Mojang
 */
async function uploadSkinToMojangAccount(account, localPngPath, variant = 'classic') {
  const fresh = await ensureFreshAccount(account);
  const pngBuffer = fs.readFileSync(localPngPath);

  const form = new FormData();
  form.append('variant', variant === 'slim' ? 'slim' : 'classic');
  form.append('file', new Blob([pngBuffer], { type: 'image/png' }), 'skin.png');

  const res = await fetch('https://api.minecraftservices.com/minecraft/profile/skins', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${fresh.accessToken}`
    },
    body: form
  });

  if (!res.ok) {
    const txt = await res.text();
    throw new Error(`Error aplicando skin en Mojang (${res.status}): ${txt}`);
  }

  const updatedProfile = await res.json();
  fresh.skins = updatedProfile.skins || fresh.skins;
  fresh.capes = updatedProfile.capes || fresh.capes;
  return fresh;
}

/**
 * Equipa o quita una capa oficial en una cuenta Microsoft Premium
 */
async function setMojangActiveCape(account, capeIdOrEmpty) {
  const fresh = await ensureFreshAccount(account);
  if (!capeIdOrEmpty) {
    const res = await fetch('https://api.minecraftservices.com/minecraft/profile/capes/active', {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${fresh.accessToken}` }
    });
    if (!res.ok && res.status !== 204) {
      throw new Error(`No se pudo quitar la capa (${res.status}).`);
    }
  } else {
    const res = await fetch('https://api.minecraftservices.com/minecraft/profile/capes/active', {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${fresh.accessToken}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ capeId: capeIdOrEmpty })
    });
    if (!res.ok) {
      throw new Error(`No se pudo activar la capa (${res.status}).`);
    }
  }

  const profRes = await fetch('https://api.minecraftservices.com/minecraft/profile', {
    headers: { Authorization: `Bearer ${fresh.accessToken}` }
  });
  if (profRes.ok) {
    const prof = await profRes.json();
    fresh.skins = prof.skins || fresh.skins;
    fresh.capes = prof.capes || fresh.capes;
  }
  return fresh;
}

module.exports = {
  normalizeSkinUrl,
  uploadSkinBufferToPublicUrl,
  saveSkinBufferLocally,
  readLocalSkinAsDataUrl,
  fetchSkinByMinecraftNick,
  importSkinFromUrl,
  uploadSkinToMojangAccount,
  setMojangActiveCape
};
