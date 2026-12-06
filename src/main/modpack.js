const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const AdmZip = require('adm-zip');
const { getBaseLauncherDir, DEFAULT_MC_VERSION, DEFAULT_FABRIC_VERSION } = require('./store');

// Hash SHA-256 de la clave de desbloqueo local del Modo Admin ("admincirco")
const ADMIN_PASS_SHA256 = crypto.createHash('sha256').update('admincirco', 'utf8').digest('hex');

const ALREADY_COMPRESSED_EXTS = new Set([
  '.jar', '.zip', '.png', '.jpg', '.jpeg', '.webp', '.ogg', '.mp3', '.flac', '.gz', '.dat'
]);

function verifyAdminPassword(inputPassword) {
  const hash = crypto.createHash('sha256').update(String(inputPassword || '').trim(), 'utf8').digest('hex');
  return hash === ADMIN_PASS_SHA256;
}

function sha256Buffer(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function sha256File(filePath) {
  const hash = crypto.createHash('sha256');
  hash.update(fs.readFileSync(filePath));
  return hash.digest('hex');
}

function walkFilesRecursive(rootDir, relPrefix = '') {
  const results = [];
  if (!fs.existsSync(rootDir)) return results;

  const entries = fs.readdirSync(rootDir, { withFileTypes: true });
  for (const entry of entries) {
    // Ignorar cachés temporales o archivos bloqueados irrelevantes
    if (entry.name.endsWith('.lock') || entry.name === '.DS_Store' || entry.name === 'Thumbs.db') {
      continue;
    }
    const fullPath = path.join(rootDir, entry.name);
    const relPath = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      results.push(...walkFilesRecursive(fullPath, relPath));
    } else if (entry.isFile()) {
      const stat = fs.statSync(fullPath);
      results.push({
        fullPath,
        relPath: relPath.replace(/\\/g, '/'),
        size: stat.size
      });
    }
  }
  return results;
}

function scanLocalProfileSummary(sourceDir, includeFolders = ['mods', 'config', 'resourcepacks', 'shaderpacks']) {
  if (!sourceDir || !fs.existsSync(sourceDir)) {
    throw new Error('La carpeta de origen seleccionada no existe.');
  }

  const summary = {
    sourceDir,
    categories: {},
    totalFiles: 0,
    totalBytes: 0,
    hasServersDat: fs.existsSync(path.join(sourceDir, 'servers.dat'))
  };

  for (const folder of includeFolders) {
    const dirPath = path.join(sourceDir, folder);
    const files = walkFilesRecursive(dirPath, folder);
    const bytes = files.reduce((acc, f) => acc + f.size, 0);
    summary.categories[folder] = {
      filesCount: files.length,
      sizeMb: Number((bytes / (1024 * 1024)).toFixed(2))
    };
    summary.totalFiles += files.length;
    summary.totalBytes += bytes;
  }

  summary.totalMb = Number((summary.totalBytes / (1024 * 1024)).toFixed(2));
  return summary;
}

async function fetchRemoteManifest(repo) {
  const url = `https://github.com/${repo}/releases/download/modpack-latest/modpack-manifest.json?t=${Date.now()}`;
  const res = await fetch(url, {
    headers: {
      'User-Agent': 'CircoLauncher/1.0.0',
      'Cache-Control': 'no-cache'
    }
  });
  if (res.status === 404) {
    return null;
  }
  if (!res.ok) {
    throw new Error(`No se pudo consultar el manifiesto del modpack (HTTP ${res.status}).`);
  }
  return res.json();
}

function getLocalModpackStatePath(instanceDir) {
  return path.join(instanceDir, 'circo-modpack-state.json');
}

function readLocalModpackState(instanceDir) {
  const p = getLocalModpackStatePath(instanceDir);
  if (!fs.existsSync(p)) return null;
  try {
    return JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch (_) {
    return null;
  }
}

async function checkModpackStatus(repo, instanceDir) {
  const localState = readLocalModpackState(instanceDir);
  let remote = null;
  try {
    remote = await fetchRemoteManifest(repo);
  } catch (err) {
    return {
      published: false,
      offlineError: err.message,
      localVersion: localState?.version || null
    };
  }

  if (!remote) {
    return {
      published: false,
      localVersion: localState?.version || null
    };
  }

  // Verificación rápida de versión + conteo de mods faltantes
  let missingOrChanged = 0;
  for (const mf of remote.managedFiles || []) {
    const localFile = path.join(instanceDir, mf.path);
    if (!fs.existsSync(localFile)) {
      missingOrChanged++;
    } else if (fs.statSync(localFile).size !== mf.size) {
      missingOrChanged++;
    }
  }

  const versionDiffers = localState?.version !== remote.version;
  return {
    published: true,
    remoteVersion: remote.version,
    localVersion: localState?.version || null,
    mcVersion: remote.mcVersion || DEFAULT_MC_VERSION,
    fabricVersion: remote.fabricVersion || DEFAULT_FABRIC_VERSION,
    changelog: remote.changelog || '',
    publishedAt: remote.publishedAt || null,
    totalFiles: (remote.managedFiles || []).length,
    needsUpdate: versionDiffers || missingOrChanged > 0,
    missingOrChanged
  };
}

async function downloadBufferFast(url, expectedSize = 0, onBytes = () => {}) {
  let totalSize = Number(expectedSize) || 0;
  let supportsRange = false;

  try {
    const headRes = await fetch(url, {
      method: 'HEAD',
      headers: { 'User-Agent': 'CircoLauncher/1.0.1' }
    });
    if (headRes.ok) {
      const len = Number(headRes.headers.get('content-length')) || 0;
      if (len > 0) totalSize = len;
      const acceptRanges = (headRes.headers.get('accept-ranges') || '').toLowerCase();
      supportsRange = acceptRanges === 'bytes' && totalSize > 8 * 1024 * 1024;
    }
  } catch (_) {}

  if (supportsRange && totalSize > 0) {
    const partsCount = totalSize > 80 * 1024 * 1024 ? 6 : 4;
    const chunkSize = Math.ceil(totalSize / partsCount);
    const partBuffers = new Array(partsCount);

    await Promise.all(
      Array.from({ length: partsCount }, async (_, idx) => {
        const start = idx * chunkSize;
        const end = Math.min(totalSize - 1, (idx + 1) * chunkSize - 1);
        if (start > end) {
          partBuffers[idx] = Buffer.alloc(0);
          return;
        }

        const res = await fetch(url, {
          headers: {
            'User-Agent': 'CircoLauncher/1.0.1',
            Range: `bytes=${start}-${end}`
          }
        });
        if (!res.ok && res.status !== 206) {
          throw new Error(`HTTP ${res.status}`);
        }

        const chunks = [];
        if (res.body && typeof res.body.getReader === 'function') {
          const reader = res.body.getReader();
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            chunks.push(Buffer.from(value));
            onBytes(value.byteLength);
          }
        } else {
          const buf = Buffer.from(await res.arrayBuffer());
          chunks.push(buf);
          onBytes(buf.length);
        }
        partBuffers[idx] = Buffer.concat(chunks);
      })
    );

    return Buffer.concat(partBuffers);
  }

  const res = await fetch(url, {
    headers: { 'User-Agent': 'CircoLauncher/1.0.1' }
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }
  const chunks = [];
  if (res.body && typeof res.body.getReader === 'function') {
    const reader = res.body.getReader();
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(Buffer.from(value));
      onBytes(value.byteLength);
    }
  } else {
    const buf = Buffer.from(await res.arrayBuffer());
    chunks.push(buf);
    onBytes(buf.length);
  }
  return Buffer.concat(chunks);
}

/**
 * Sincroniza el modpack en la PC del jugador descargando únicamente los paquetes necesarios.
 */
async function syncModpack({ repo, instanceDir, onProgress = () => {}, onLog = () => {} }) {
  fs.mkdirSync(instanceDir, { recursive: true });
  onProgress({ phase: 'Consultando versión del Modpack...', percent: 2 });

  const manifest = await fetchRemoteManifest(repo);
  if (!manifest) {
    onLog('[Modpack] Aún no hay un modpack publicado en GitHub Releases; se usará la carpeta local.');
    return { skipped: true };
  }

  const managedMap = new Map();
  for (const mf of manifest.managedFiles || []) {
    managedMap.set(mf.path, mf);
  }

  // 1. Limpiar mods antiguos en instanceDir/mods que hayan sido eliminados o reemplazados en la nueva versión
  const modsDir = path.join(instanceDir, 'mods');
  if (fs.existsSync(modsDir)) {
    const existingMods = walkFilesRecursive(modsDir, 'mods');
    for (const em of existingMods) {
      if (!managedMap.has(em.relPath)) {
        try {
          fs.unlinkSync(em.fullPath);
          onLog(`[Modpack] Mod antiguo eliminado: ${em.relPath}`);
        } catch (_) {}
      }
    }
  }

  // 2. Detectar qué archivos faltan o cambiaron mediante SHA-256
  onProgress({ phase: 'Comprobando archivos locales...', percent: 8 });
  const neededPaths = new Set();

  for (const [relPath, mf] of managedMap.entries()) {
    const targetPath = path.join(instanceDir, relPath);
    if (!fs.existsSync(targetPath)) {
      neededPaths.add(relPath);
      continue;
    }
    const stat = fs.statSync(targetPath);
    if (stat.size !== mf.size || sha256File(targetPath) !== mf.sha256) {
      neededPaths.add(relPath);
    }
  }

  // También verificar seedFiles (como servers.dat) que solo se copian si no existen aún
  const seedNeeded = new Set();
  for (const sf of manifest.seedOnceFiles || []) {
    const targetPath = path.join(instanceDir, sf.path);
    if (!fs.existsSync(targetPath)) {
      seedNeeded.add(sf.path);
    }
  }

  if (neededPaths.size === 0 && seedNeeded.size === 0) {
    fs.writeFileSync(
      getLocalModpackStatePath(instanceDir),
      JSON.stringify({ version: manifest.version, syncedAt: new Date().toISOString() }, null, 2),
      'utf8'
    );
    onProgress({ phase: 'Modpack actualizado', percent: 100 });
    return { updated: false, version: manifest.version, manifest };
  }

  onLog(`[Modpack] Archivos por instalar o actualizar: ${neededPaths.size + seedNeeded.size}`);

  // 3. Seleccionar únicamente los archivos ZIP remotos que contienen algún archivo necesitado
  const archivesToDownload = (manifest.archives || []).filter((arch) => {
    return (arch.files || []).some((f) => {
      if (neededPaths.has(f.path)) {
        const expected = managedMap.get(f.path);
        return expected && expected.sha256 === f.sha256;
      }
      if (seedNeeded.has(f.path)) return true;
      return false;
    });
  });

  const tempDir = path.join(getBaseLauncherDir(), 'temp');
  fs.mkdirSync(tempDir, { recursive: true });

  const totalBytesAll = archivesToDownload.reduce((acc, a) => acc + (Number(a.size) || 0), 0);
  let totalReceivedAll = 0;
  let lastProgressAt = 0;

  // Descargar todos los paquetes en paralelo (multi-conexión por archivo)
  await Promise.all(
    archivesToDownload.map(async (arch) => {
      const zipBuf = await downloadBufferFast(arch.url, arch.size, (deltaBytes) => {
        totalReceivedAll += deltaBytes;
        const now = Date.now();
        if (now - lastProgressAt > 180) {
          lastProgressAt = now;
          const mbDone = (totalReceivedAll / (1024 * 1024)).toFixed(1);
          const mbTotal = Math.max(0.1, totalBytesAll / (1024 * 1024)).toFixed(1);
          const pct = totalBytesAll > 0 ? 10 + Math.round((totalReceivedAll / totalBytesAll) * 80) : 50;
          onProgress({
            phase: `Descargando Modpack (turbo): ${mbDone} / ${mbTotal} MB`,
            percent: Math.min(90, pct)
          });
        }
      });

      if (arch.sha256 && sha256Buffer(zipBuf) !== arch.sha256) {
        throw new Error(`Integridad SHA-256 inválida en ${arch.name}`);
      }

      onProgress({
        phase: `Extrayendo ${arch.name}...`,
        percent: 93
      });

      const zip = new AdmZip(zipBuf);
      for (const entry of zip.getEntries()) {
        if (entry.isDirectory) continue;
        const entryPath = entry.entryName.replace(/\\/g, '/');
        if (neededPaths.has(entryPath)) {
          const expected = managedMap.get(entryPath);
          const data = entry.getData();
          if (!expected || sha256Buffer(data) === expected.sha256) {
            const outFile = path.join(instanceDir, entryPath);
            fs.mkdirSync(path.dirname(outFile), { recursive: true });
            fs.writeFileSync(outFile, data);
            neededPaths.delete(entryPath);
          }
        } else if (seedNeeded.has(entryPath)) {
          const outFile = path.join(instanceDir, entryPath);
          if (!fs.existsSync(outFile)) {
            fs.mkdirSync(path.dirname(outFile), { recursive: true });
            fs.writeFileSync(outFile, entry.getData());
          }
          seedNeeded.delete(entryPath);
        }
      }
    })
  );

  fs.writeFileSync(
    getLocalModpackStatePath(instanceDir),
    JSON.stringify({ version: manifest.version, syncedAt: new Date().toISOString() }, null, 2),
    'utf8'
  );

  onProgress({ phase: `¡Modpack v${manifest.version} listo!`, percent: 100 });
  onLog(`[Modpack] Sincronización completada a versión ${manifest.version}`);
  return { updated: true, version: manifest.version, manifest };
}

// ======================= PANEL ADMIN: PUBLICADOR GITHUB RELEASES =======================

function buildZipBufferForFiles(fileItems) {
  const zip = new AdmZip();
  for (const item of fileItems) {
    const data = fs.readFileSync(item.fullPath);
    zip.addFile(item.relPath, data);
    const ext = path.extname(item.relPath).toLowerCase();
    if (ALREADY_COMPRESSED_EXTS.has(ext)) {
      const entry = zip.getEntry(item.relPath);
      if (entry) entry.header.method = 0; // STORE sin recomprimir JAR/PNG/ZIP
    }
  }
  return zip.toBuffer();
}

async function githubApi(url, token, options = {}) {
  const res = await fetch(url, {
    ...options,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'User-Agent': 'CircoLauncher-Admin/1.0.0',
      ...(options.headers || {})
    }
  });
  return res;
}

async function ensureGithubRelease(repo, tag, name, body, token) {
  const checkRes = await githubApi(
    `https://api.github.com/repos/${repo}/releases/tags/${encodeURIComponent(tag)}`,
    token
  );
  if (checkRes.ok) {
    const existing = await checkRes.json();
    // Actualizar descripción si existe
    const patchRes = await githubApi(
      `https://api.github.com/repos/${repo}/releases/${existing.id}`,
      token,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, body, draft: false, prerelease: false })
      }
    );
    return patchRes.ok ? patchRes.json() : existing;
  }

  // Si el repositorio está completamente vacío (sin commits aún), crear un README inicial vía Contents API
  const createRes = await githubApi(`https://api.github.com/repos/${repo}/releases`, token, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      tag_name: tag,
      name,
      body,
      draft: false,
      prerelease: false
    })
  });

  if (!createRes.ok) {
    const errText = await createRes.text();
    if (errText.includes('Repository is empty')) {
      const readmeContent = Buffer.from(
        '# El Circo de Comediantes V — Launcher & Modpack\nRepositorio oficial de distribución del Launcher y Modpack.\n',
        'utf8'
      ).toString('base64');
      await githubApi(`https://api.github.com/repos/${repo}/contents/README.md`, token, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: 'Inicializar repositorio Circo Launcher',
          content: readmeContent
        })
      });
      const retryRes = await githubApi(`https://api.github.com/repos/${repo}/releases`, token, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          tag_name: tag,
          name,
          body,
          draft: false,
          prerelease: false
        })
      });
      if (!retryRes.ok) {
        throw new Error(`Error creando release ${tag}: ${await retryRes.text()}`);
      }
      return retryRes.json();
    }
    throw new Error(`Error creando release ${tag} (${createRes.status}): ${errText}`);
  }
  return createRes.json();
}

async function uploadReleaseAsset(release, assetName, buffer, contentType, token) {
  // Si ya existe un asset con el mismo nombre en ese release, eliminarlo primero
  const existingAsset = (release.assets || []).find((a) => a.name === assetName);
  if (existingAsset) {
    await githubApi(
      `https://api.github.com/repos/${release.url.split('/repos/')[1].split('/releases')[0]}/releases/assets/${existingAsset.id}`,
      token,
      { method: 'DELETE' }
    );
  }

  const uploadBase = release.upload_url.split('{')[0];
  const uploadUrl = `${uploadBase}?name=${encodeURIComponent(assetName)}`;

  const res = await fetch(uploadUrl, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'Content-Type': contentType,
      'Content-Length': String(buffer.length),
      'User-Agent': 'CircoLauncher-Admin/1.0.0'
    },
    body: buffer
  });

  if (!res.ok) {
    throw new Error(`Fallo subiendo ${assetName} (${res.status}): ${await res.text()}`);
  }
  const uploaded = await res.json();
  return uploaded.browser_download_url;
}

function sameFileSet(filesA, filesB) {
  if (!Array.isArray(filesA) || !Array.isArray(filesB) || filesA.length !== filesB.length) {
    return false;
  }
  const mapA = new Map(filesA.map((f) => [f.path, f.sha256]));
  for (const fb of filesB) {
    if (mapA.get(fb.path) !== fb.sha256) return false;
  }
  return true;
}

/**
 * Empaqueta la instancia local del Admin y publica los cambios (con soporte Delta inteligente) en GitHub Releases.
 */
async function publishModpackUpdate({
  repo,
  githubToken,
  sourceDir,
  version,
  mcVersion,
  fabricVersion,
  changelog = '',
  includeFolders = ['mods', 'config', 'resourcepacks', 'shaderpacks'],
  forceFullRebuild = false,
  onProgress = () => {}
}) {
  const cleanToken = (githubToken || '').trim();
  if (!cleanToken) {
    throw new Error('Debes ingresar tu Token de GitHub en el Panel Admin.');
  }
  if (!sourceDir || !fs.existsSync(sourceDir)) {
    throw new Error('La carpeta de origen del Modpack no existe.');
  }
  const cleanVersion = (version || '').trim();
  if (!cleanVersion) {
    throw new Error('Ingresa un número de versión para el Modpack (ej. 1.0.1).');
  }

  onProgress({ phase: 'Escaneando archivos y calculando hashes SHA-256...', percent: 5 });

  const previousManifest = forceFullRebuild ? null : await fetchRemoteManifest(repo).catch(() => null);
  const categoryFiles = new Map();
  const allManagedFiles = [];

  for (const folder of includeFolders) {
    const dirPath = path.join(sourceDir, folder);
    const scanned = walkFilesRecursive(dirPath, folder);
    const enriched = scanned.map((item) => {
      const sha256 = sha256File(item.fullPath);
      const meta = { path: item.relPath, sha256, size: item.size };
      allManagedFiles.push(meta);
      return { ...item, sha256 };
    });
    if (enriched.length > 0) {
      categoryFiles.set(folder, enriched);
    }
  }

  // También incluir carpetas ligeras útiles si existen en la instancia (fancymenu_data, bivrik)
  const extraItems = [];
  for (const extraFolder of ['fancymenu_data', 'bivrik']) {
    const p = path.join(sourceDir, extraFolder);
    if (fs.existsSync(p) && !includeFolders.includes(extraFolder)) {
      for (const item of walkFilesRecursive(p, extraFolder)) {
        const sha256 = sha256File(item.fullPath);
        allManagedFiles.push({ path: item.relPath, sha256, size: item.size });
        extraItems.push({ ...item, sha256 });
      }
    }
  }

  // Incluir options.txt, debug-profile.json (F3) y servers.dat como archivos gestionados para que siempre se actualicen
  for (const cfgName of ['servers.dat', 'options.txt', 'debug-profile.json']) {
    const cfgPath = path.join(sourceDir, cfgName);
    if (fs.existsSync(cfgPath)) {
      const sha256 = sha256File(cfgPath);
      const size = fs.statSync(cfgPath).size;
      allManagedFiles.push({ path: cfgName, sha256, size });
      extraItems.push({
        fullPath: cfgPath,
        relPath: cfgName,
        size,
        sha256
      });
    }
  }
  const seedOnceFiles = [];

  if (extraItems.length > 0) {
    categoryFiles.set('extras', extraItems);
  }

  // Planificar paquetes: reutilizar archivos sin cambios de la versión previa o crear delta rápido
  const archivesForManifest = [];
  const pendingUploads = [];
  const prevArchives = previousManifest?.archives || [];
  const safeVerTag = cleanVersion.replace(/[^a-zA-Z0-9._-]/g, '_');

  for (const [cat, items] of categoryFiles.entries()) {
    const itemMetas = items.map((i) => ({ path: i.relPath, sha256: i.sha256, size: i.size }));

    if (cat === 'mods') {
      const prevModsBase = !forceFullRebuild
        ? prevArchives.find((a) => a.category === 'mods-base' || a.category === 'mods')
        : null;
      if (prevModsBase) {
        const baseMap = new Map((prevModsBase.files || []).map((f) => [f.path, f.sha256]));
        const deltaItems = items.filter((i) => baseMap.get(i.relPath) !== i.sha256);
        const deltaBytes = deltaItems.reduce((acc, f) => acc + f.size, 0);
        const totalModsBytes = items.reduce((acc, f) => acc + f.size, 0);

        if (deltaItems.length === 0) {
          archivesForManifest.push(prevModsBase);
          continue;
        }
        // Si cambió menos del 40% del tamaño de mods, conservar mods-base y subir únicamente un parche ligero
        if (deltaBytes < totalModsBytes * 0.4) {
          archivesForManifest.push(prevModsBase);
          pendingUploads.push({
            category: 'mods-patch',
            assetName: `mods-patch-${safeVerTag}.zip`,
            items: deltaItems,
            metas: deltaItems.map((i) => ({ path: i.relPath, sha256: i.sha256, size: i.size }))
          });
          continue;
        }
      }

      pendingUploads.push({
        category: 'mods-base',
        assetName: `mods-base-${safeVerTag}.zip`,
        items,
        metas: itemMetas
      });
      continue;
    }

    const prevCatArch = prevArchives.find((a) => a.category === cat);
    if (prevCatArch && !forceFullRebuild && sameFileSet(prevCatArch.files, itemMetas)) {
      archivesForManifest.push(prevCatArch);
    } else {
      pendingUploads.push({
        category: cat,
        assetName: `${cat}-${safeVerTag}.zip`,
        items,
        metas: itemMetas
      });
    }
  }

  onProgress({
    phase: `Creando Release modpack-v${safeVerTag} en GitHub...`,
    percent: 20
  });

  const versionRelease = await ensureGithubRelease(
    repo,
    `modpack-v${safeVerTag}`,
    `Modpack El Circo de Comediantes V — v${cleanVersion}`,
    changelog || `Actualización automática del Modpack v${cleanVersion} (Minecraft ${mcVersion} - Fabric ${fabricVersion}).`,
    cleanToken
  );

  let upIndex = 0;
  for (const job of pendingUploads) {
    upIndex++;
    const pctBase = 25 + Math.round(((upIndex - 1) / Math.max(1, pendingUploads.length)) * 60);
    onProgress({
      phase: `Empaquetando ${job.assetName} (${job.items.length} archivos)...`,
      percent: pctBase
    });

    const zipBuf = buildZipBufferForFiles(job.items);
    const zipSha256 = sha256Buffer(zipBuf);
    const sizeMb = (zipBuf.length / (1024 * 1024)).toFixed(1);

    onProgress({
      phase: `Subiendo ${job.assetName} (${sizeMb} MB) a GitHub Releases...`,
      percent: pctBase + Math.round(30 / Math.max(1, pendingUploads.length))
    });

    const downloadUrl = await uploadReleaseAsset(
      versionRelease,
      job.assetName,
      zipBuf,
      'application/zip',
      cleanToken
    );

    archivesForManifest.push({
      name: job.assetName,
      category: job.category,
      url: downloadUrl,
      sha256: zipSha256,
      size: zipBuf.length,
      files: job.metas
    });
  }

  onProgress({ phase: 'Actualizando manifiesto global (modpack-latest)...', percent: 90 });

  const newManifest = {
    version: cleanVersion,
    mcVersion: mcVersion || DEFAULT_MC_VERSION,
    fabricVersion: fabricVersion || DEFAULT_FABRIC_VERSION,
    changelog,
    publishedAt: new Date().toISOString(),
    archives: archivesForManifest,
    managedFiles: allManagedFiles,
    seedOnceFiles
  };

  const latestPointerRelease = await ensureGithubRelease(
    repo,
    'modpack-latest',
    'Manifiesto Activo del Modpack (No borrar)',
    `Apunta automáticamente a la última versión publicada del Modpack (**v${cleanVersion}**).`,
    cleanToken
  );

  const manifestBuf = Buffer.from(JSON.stringify(newManifest, null, 2), 'utf8');
  await uploadReleaseAsset(
    latestPointerRelease,
    'modpack-manifest.json',
    manifestBuf,
    'application/json',
    cleanToken
  );

  onProgress({ phase: `¡Modpack v${cleanVersion} publicado con éxito!`, percent: 100 });
  return {
    version: cleanVersion,
    uploadedArchivesCount: pendingUploads.length,
    reusedArchivesCount: archivesForManifest.length - pendingUploads.length,
    totalManagedFiles: allManagedFiles.length
  };
}

async function fetchServerNews(repo) {
  const url = `https://github.com/${repo}/releases/download/modpack-latest/news.json?t=${Date.now()}`;
  const res = await fetch(url, {
    headers: {
      'User-Agent': 'CircoLauncher/1.0.2',
      'Cache-Control': 'no-cache'
    }
  });
  if (res.status === 404) return null;
  if (!res.ok) return null;
  return res.json();
}

async function publishServerNews({ repo, githubToken, title, titleColor = '#ffffff', body, imagePath = '', imageUrl = '' }) {
  const cleanToken = (githubToken || '').trim();
  if (!cleanToken) {
    throw new Error('Debes ingresar tu Token de GitHub en el Panel Admin.');
  }
  const cleanTitle = (title || '').trim();
  const cleanBody = (body || '').trim();
  if (!cleanTitle) {
    throw new Error('Escribe un título para la noticia.');
  }

  const pointerRelease = await ensureGithubRelease(
    repo,
    'modpack-latest',
    'Manifiesto Activo del Modpack y Noticias (No borrar)',
    'Release automático para manifiesto de Modpack y Noticias del servidor.',
    cleanToken
  );

  let finalImageUrl = (imageUrl || '').trim();
  if (imagePath && fs.existsSync(imagePath)) {
    const ext = (path.extname(imagePath) || '.png').toLowerCase();
    const imgBuf = fs.readFileSync(imagePath);
    const contentType = ext === '.jpg' || ext === '.jpeg' ? 'image/jpeg' : (ext === '.webp' ? 'image/webp' : 'image/png');
    const assetName = `news-banner-${Date.now()}${ext}`;
    finalImageUrl = await uploadReleaseAsset(pointerRelease, assetName, imgBuf, contentType, cleanToken);
  }

  const newsObj = {
    title: cleanTitle,
    titleColor: /^#[0-9a-fA-F]{6}$/.test(titleColor || '') ? titleColor : '#ffffff',
    body: cleanBody,
    imageUrl: finalImageUrl,
    publishedAt: new Date().toISOString()
  };

  const newsBuf = Buffer.from(JSON.stringify(newsObj, null, 2), 'utf8');
  await uploadReleaseAsset(pointerRelease, 'news.json', newsBuf, 'application/json', cleanToken);
  return newsObj;
}

async function deleteServerNews({ repo, githubToken }) {
  const cleanToken = (githubToken || '').trim();
  if (!cleanToken) {
    throw new Error('Debes ingresar tu Token de GitHub en el Panel Admin.');
  }
  const checkRes = await githubApi(
    `https://api.github.com/repos/${repo}/releases/tags/modpack-latest`,
    cleanToken
  );
  if (!checkRes.ok) return { deleted: true };
  const release = await checkRes.json();
  const newsAsset = (release.assets || []).find((a) => a.name === 'news.json');
  if (newsAsset) {
    await githubApi(
      `https://api.github.com/repos/${repo}/releases/assets/${newsAsset.id}`,
      cleanToken,
      { method: 'DELETE' }
    );
  }
  return { deleted: true };
}

module.exports = {
  verifyAdminPassword,
  scanLocalProfileSummary,
  checkModpackStatus,
  syncModpack,
  publishModpackUpdate,
  fetchServerNews,
  publishServerNews,
  deleteServerNews
};
