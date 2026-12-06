const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { spawn, execFileSync } = require('child_process');
const AdmZip = require('adm-zip');
const { getBaseLauncherDir } = require('./store');

const MOJANG_VERSION_MANIFEST = 'https://piston-meta.mojang.com/mc/game/version_manifest_v2.json';
const MOJANG_JAVA_RUNTIMES = 'https://launchermeta.mojang.com/v1/products/java-runtime/2ec0cc96c44e5a76b9c8b7c39df7210883d12871/all.json';

function sha1File(filePath) {
  const hash = crypto.createHash('sha1');
  hash.update(fs.readFileSync(filePath));
  return hash.digest('hex');
}

async function fetchJson(url) {
  const res = await fetch(url, {
    headers: { 'User-Agent': 'CircoLauncher/1.0.0' }
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} al consultar ${url}`);
  }
  return res.json();
}

async function downloadFile(url, destPath, expectedSha1 = null) {
  if (fs.existsSync(destPath)) {
    if (!expectedSha1) return;
    try {
      if (sha1File(destPath).toLowerCase() === expectedSha1.toLowerCase()) return;
    } catch (_) {}
  }

  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  const tmpPath = `${destPath}.part_${process.pid}_${Math.random().toString(36).slice(2, 8)}`;

  let lastErr = null;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await fetch(url, {
        headers: { 'User-Agent': 'CircoLauncher/1.0.0' }
      });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      const ab = await res.arrayBuffer();
      const buf = Buffer.from(ab);
      if (expectedSha1) {
        const got = crypto.createHash('sha1').update(buf).digest('hex');
        if (got.toLowerCase() !== expectedSha1.toLowerCase()) {
          throw new Error(`SHA1 inválido para ${path.basename(destPath)}`);
        }
      }
      fs.writeFileSync(tmpPath, buf);
      fs.renameSync(tmpPath, destPath);
      return;
    } catch (err) {
      lastErr = err;
      try {
        if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
      } catch (_) {}
      if (attempt < 3) {
        await new Promise((r) => setTimeout(r, 400 * attempt));
      }
    }
  }
  throw new Error(`Fallo descargando ${url}: ${lastErr?.message || lastErr}`);
}

async function runPool(items, concurrency, worker) {
  let index = 0;
  const runners = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (true) {
      const current = index++;
      if (current >= items.length) break;
      await worker(items[current], current);
    }
  });
  await Promise.all(runners);
}

function mavenToPath(coord) {
  let ext = 'jar';
  let main = coord;
  if (coord.includes('@')) {
    const parts = coord.split('@');
    main = parts[0];
    ext = parts[1];
  }
  const segs = main.split(':');
  const [group, artifact, version, classifier] = segs;
  const groupPath = group.replace(/\./g, '/');
  const fileName = classifier
    ? `${artifact}-${version}-${classifier}.${ext}`
    : `${artifact}-${version}.${ext}`;
  return `${groupPath}/${artifact}/${version}/${fileName}`;
}

function getMavenKey(coord) {
  const main = coord.split('@')[0];
  const segs = main.split(':');
  // group:artifact[:classifier] — permite que Fabric reemplace versiones repetidas como ASM
  return segs.length >= 4 ? `${segs[0]}:${segs[1]}:${segs[3]}` : `${segs[0]}:${segs[1]}`;
}

function isRuleAllowed(rules) {
  if (!Array.isArray(rules) || rules.length === 0) return true;
  let allowed = false;
  for (const rule of rules) {
    let matches = true;
    if (rule.features) {
      // No activamos demo ni quickPlay ni custom_resolution por defecto
      matches = false;
    }
    if (matches && rule.os) {
      if (rule.os.name && rule.os.name !== 'windows') {
        matches = false;
      }
      if (rule.os.arch) {
        const isX86Rule = rule.os.arch === 'x86';
        const sysIsX64 = process.arch === 'x64' || process.arch === 'arm64';
        if (isX86Rule && sysIsX64) matches = false;
      }
    }
    if (matches) {
      allowed = rule.action === 'allow';
    }
  }
  return allowed;
}

function checkJavaMajor(javaBin) {
  try {
    const out = execFileSync(javaBin, ['-version'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      timeout: 6000
    });
    const combined = String(out || '');
    return parseJavaMajor(combined);
  } catch (err) {
    const stderr = String(err?.stderr || '') + String(err?.stdout || '');
    return parseJavaMajor(stderr);
  }
}

function parseJavaMajor(versionOutput) {
  const m = versionOutput.match(/version\s+"(\d+)(?:\.(\d+))?/i);
  if (!m) return 0;
  const first = parseInt(m[1], 10);
  if (first === 1 && m[2]) return parseInt(m[2], 10);
  return first;
}

async function resolveJavaRuntime(requiredMajor = 25, customJavaPath = '', onProgress = () => {}) {
  if (customJavaPath && fs.existsSync(customJavaPath)) {
    return customJavaPath;
  }

  const baseDir = getBaseLauncherDir();
  const runtimeComponent = requiredMajor >= 25 ? 'java-runtime-epsilon' : 'java-runtime-delta';
  const managedJavaw = path.join(baseDir, 'runtimes', runtimeComponent, 'bin', 'javaw.exe');
  if (fs.existsSync(managedJavaw)) {
    return managedJavaw;
  }

  // Buscar Java >= requiredMajor instalado en Windows (ej. C:\Program Files\Java\jdk-25...)
  const candidates = [];
  const programFiles = process.env['ProgramFiles'] || 'C:\\Program Files';
  for (const vendorDir of ['Java', 'Eclipse Adoptium', 'Microsoft', 'BellSoft', 'Zulu']) {
    const fullVendor = path.join(programFiles, vendorDir);
    if (fs.existsSync(fullVendor)) {
      try {
        for (const sub of fs.readdirSync(fullVendor)) {
          const javaw = path.join(fullVendor, sub, 'bin', 'javaw.exe');
          const javaExe = path.join(fullVendor, sub, 'bin', 'java.exe');
          if (fs.existsSync(javaw) && fs.existsSync(javaExe)) {
            candidates.push({ javaw, javaExe });
          }
        }
      } catch (_) {}
    }
  }

  for (const c of candidates) {
    if (checkJavaMajor(c.javaExe) >= requiredMajor) {
      return c.javaw;
    }
  }

  // También verificar si Modrinth ya descargó el runtime de Java 25 en la PC
  const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
  const modrinthRuntimes = path.join(appData, 'ModrinthApp', 'meta', 'java_versions');
  if (fs.existsSync(modrinthRuntimes)) {
    try {
      for (const dir of fs.readdirSync(modrinthRuntimes)) {
        const jw = path.join(modrinthRuntimes, dir, 'bin', 'javaw.exe');
        const je = path.join(modrinthRuntimes, dir, 'bin', 'java.exe');
        if (fs.existsSync(jw) && fs.existsSync(je) && checkJavaMajor(je) >= requiredMajor) {
          return jw;
        }
      }
    } catch (_) {}
  }

  // Descargar automáticamente el Java Runtime oficial de Mojang (ej. java-runtime-epsilon = Java 25)
  onProgress({ phase: 'Descargando Java ' + requiredMajor + ' oficial...', percent: 2 });
  const allRuntimes = await fetchJson(MOJANG_JAVA_RUNTIMES);
  const win64 = allRuntimes['windows-x64'] || {};
  const compList = win64[runtimeComponent];
  if (!compList || compList.length === 0) {
    throw new Error(`No se encontró el runtime oficial ${runtimeComponent} para Windows x64.`);
  }

  const manifestUrl = compList[0].manifest.url;
  const runtimeManifest = await fetchJson(manifestUrl);
  const runtimeRoot = path.join(baseDir, 'runtimes', runtimeComponent);
  const entries = Object.entries(runtimeManifest.files || {});
  const fileTasks = [];

  for (const [relPath, info] of entries) {
    const target = path.join(runtimeRoot, relPath);
    if (info.type === 'directory') {
      fs.mkdirSync(target, { recursive: true });
    } else if (info.type === 'file' && info.downloads?.raw?.url) {
      fileTasks.push({
        url: info.downloads.raw.url,
        sha1: info.downloads.raw.sha1,
        dest: target
      });
    }
  }

  let done = 0;
  await runPool(fileTasks, 20, async (task) => {
    await downloadFile(task.url, task.dest, task.sha1);
    done++;
    if (done % 15 === 0 || done === fileTasks.length) {
      onProgress({
        phase: `Instalando Java ${requiredMajor} (${done}/${fileTasks.length})`,
        percent: Math.round((done / fileTasks.length) * 100)
      });
    }
  });

  if (!fs.existsSync(managedJavaw)) {
    throw new Error('Java se descargó pero no se encontró javaw.exe.');
  }
  return managedJavaw;
}

function tryCopyFromLocalCaches(relType, relPath, destPath, expectedSha1) {
  if (fs.existsSync(destPath)) {
    if (!expectedSha1) return true;
    try {
      if (sha1File(destPath).toLowerCase() === expectedSha1.toLowerCase()) return true;
    } catch (_) {}
  }

  const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
  const cacheRoots = [
    relType === 'assets'
      ? path.join(appData, 'ModrinthApp', 'meta', 'assets', 'objects')
      : path.join(appData, 'ModrinthApp', 'meta', 'libraries'),
    relType === 'assets'
      ? path.join(appData, '.minecraft', 'assets', 'objects')
      : path.join(appData, '.minecraft', 'libraries')
  ];

  for (const root of cacheRoots) {
    const candidate = path.join(root, relPath);
    if (fs.existsSync(candidate)) {
      try {
        if (!expectedSha1 || sha1File(candidate).toLowerCase() === expectedSha1.toLowerCase()) {
          fs.mkdirSync(path.dirname(destPath), { recursive: true });
          fs.copyFileSync(candidate, destPath);
          return true;
        }
      } catch (_) {}
    }
  }
  return false;
}

function replacePlaceholders(arg, vars) {
  return arg.replace(/\$\{([^}]+)\}/g, (_, key) => {
    return Object.prototype.hasOwnProperty.call(vars, key) ? vars[key] : `\${${key}}`;
  });
}

function flattenArgs(argList, vars) {
  const result = [];
  for (const item of argList || []) {
    if (typeof item === 'string') {
      result.push(replacePlaceholders(item, vars));
    } else if (item && typeof item === 'object') {
      if (!isRuleAllowed(item.rules)) continue;
      const values = Array.isArray(item.value) ? item.value : [item.value];
      for (const v of values) {
        if (typeof v === 'string') {
          result.push(replacePlaceholders(v, vars));
        }
      }
    }
  }
  return result;
}

async function prepareAndLaunchMinecraft({
  mcVersion,
  fabricVersion,
  ramMb,
  javaPath,
  instanceDir,
  account,
  onProgress = () => {},
  onLog = () => {},
  onExit = () => {}
}) {
  const baseDir = getBaseLauncherDir();
  const metaDir = path.join(baseDir, 'meta');
  const librariesDir = path.join(baseDir, 'libraries');
  const assetsDir = path.join(baseDir, 'assets');
  const nativesDir = path.join(baseDir, 'temp', `natives-${mcVersion}`);

  for (const sub of ['', 'java', 'jna', 'lwjgl', 'netty']) {
    fs.mkdirSync(path.join(nativesDir, sub), { recursive: true });
  }
  fs.mkdirSync(instanceDir, { recursive: true });

  // 1. Obtener manifiesto Vanilla de Mojang
  onProgress({ phase: `Verificando Minecraft ${mcVersion}...`, percent: 5 });
  const vanillaCachePath = path.join(metaDir, `vanilla-${mcVersion}.json`);
  let vanillaJson;
  if (fs.existsSync(vanillaCachePath)) {
    vanillaJson = JSON.parse(fs.readFileSync(vanillaCachePath, 'utf8'));
  } else {
    const manifest = await fetchJson(MOJANG_VERSION_MANIFEST);
    const entry = (manifest.versions || []).find((v) => v.id === mcVersion);
    if (!entry) {
      throw new Error(`No se encontró la versión de Minecraft ${mcVersion} en Mojang.`);
    }
    vanillaJson = await fetchJson(entry.url);
    fs.writeFileSync(vanillaCachePath, JSON.stringify(vanillaJson, null, 2), 'utf8');
  }

  // 2. Obtener perfil de Fabric Loader
  onProgress({ phase: `Verificando Fabric Loader ${fabricVersion}...`, percent: 10 });
  const fabricCachePath = path.join(metaDir, `fabric-${mcVersion}-${fabricVersion}.json`);
  let fabricJson;
  if (fs.existsSync(fabricCachePath)) {
    fabricJson = JSON.parse(fs.readFileSync(fabricCachePath, 'utf8'));
  } else {
    const fabUrl = `https://meta.fabricmc.net/v2/versions/loader/${encodeURIComponent(mcVersion)}/${encodeURIComponent(fabricVersion)}/profile/json`;
    fabricJson = await fetchJson(fabUrl);
    fs.writeFileSync(fabricCachePath, JSON.stringify(fabricJson, null, 2), 'utf8');
  }

  // 3. Resolver Java Runtime requerido (Java 25 para MC 26.2)
  const requiredJavaMajor = vanillaJson?.javaVersion?.majorVersion || 25;
  const resolvedJavaw = await resolveJavaRuntime(requiredJavaMajor, javaPath, onProgress);
  onLog(`[Launcher] Usando Java: ${resolvedJavaw}`);

  // 4. Descargar el cliente base de Minecraft (.jar)
  const clientJarPath = path.join(metaDir, 'clients', `${mcVersion}.jar`);
  const clientDl = vanillaJson?.downloads?.client;
  if (!clientDl?.url) {
    throw new Error('El manifiesto de Minecraft no contiene URL del cliente.');
  }
  onProgress({ phase: `Verificando cliente Minecraft ${mcVersion}...`, percent: 18 });
  await downloadFile(clientDl.url, clientJarPath, clientDl.sha1);

  // 5. Combinar y deduplicar librerías (Fabric tiene prioridad sobre Vanilla en conflictos de versión como ASM)
  const mergedLibsMap = new Map();
  const rawLibs = [...(vanillaJson.libraries || []), ...(fabricJson.libraries || [])];

  for (const lib of rawLibs) {
    if (!isRuleAllowed(lib.rules)) continue;
    const key = lib.name ? getMavenKey(lib.name) : Math.random().toString();
    mergedLibsMap.set(key, lib);
  }

  const libTasks = [];
  const classpathEntries = [];

  for (const lib of mergedLibsMap.values()) {
    if (lib.downloads?.artifact) {
      const art = lib.downloads.artifact;
      const relPath = art.path || mavenToPath(lib.name);
      const dest = path.join(librariesDir, relPath);
      classpathEntries.push(dest);
      libTasks.push({
        relPath,
        dest,
        url: art.url,
        sha1: art.sha1 || null,
        extract: Boolean(lib.extract)
      });
    } else if (lib.name) {
      const relPath = mavenToPath(lib.name);
      const baseUrl = (lib.url || 'https://libraries.minecraft.net/').replace(/\/?$/, '/');
      const dest = path.join(librariesDir, relPath);
      classpathEntries.push(dest);
      libTasks.push({
        relPath,
        dest,
        url: baseUrl + relPath,
        sha1: lib.sha1 || null,
        extract: false
      });
    }

    // Soporte retrocompatible si alguna librería trae classifiers natives-windows
    const winClassifier = lib.downloads?.classifiers?.['natives-windows'];
    if (winClassifier?.url) {
      const relPath = winClassifier.path;
      const dest = path.join(librariesDir, relPath);
      libTasks.push({
        relPath,
        dest,
        url: winClassifier.url,
        sha1: winClassifier.sha1 || null,
        extract: true
      });
    }
  }

  let libsDone = 0;
  await runPool(libTasks, 20, async (task) => {
    if (!tryCopyFromLocalCaches('libraries', task.relPath, task.dest, task.sha1)) {
      await downloadFile(task.url, task.dest, task.sha1);
    }
    if (task.extract) {
      try {
        const zip = new AdmZip(task.dest);
        for (const entry of zip.getEntries()) {
          if (entry.isDirectory || entry.entryName.startsWith('META-INF/')) continue;
          if (entry.entryName.endsWith('.dll')) {
            const outDll = path.join(nativesDir, path.basename(entry.entryName));
            const outJavaDll = path.join(nativesDir, 'java', path.basename(entry.entryName));
            const data = entry.getData();
            fs.writeFileSync(outDll, data);
            fs.writeFileSync(outJavaDll, data);
          }
        }
      } catch (_) {}
    }
    libsDone++;
    if (libsDone % 10 === 0 || libsDone === libTasks.length) {
      onProgress({
        phase: `Verificando librerías (${libsDone}/${libTasks.length})`,
        percent: 20 + Math.round((libsDone / Math.max(1, libTasks.length)) * 30)
      });
    }
  });

  classpathEntries.push(clientJarPath);

  // 6. Verificar e instalar Assets de Minecraft (sonidos, idiomas, íconos)
  const assetIndexInfo = vanillaJson.assetIndex;
  const assetIndexPath = path.join(assetsDir, 'indexes', `${assetIndexInfo.id}.json`);
  await downloadFile(assetIndexInfo.url, assetIndexPath, assetIndexInfo.sha1);

  const assetIndexData = JSON.parse(fs.readFileSync(assetIndexPath, 'utf8'));
  const objectsEntries = Object.values(assetIndexData.objects || {});
  const missingAssets = [];

  for (const obj of objectsEntries) {
    const hash = obj.hash;
    const sub = hash.slice(0, 2);
    const rel = `${sub}/${hash}`;
    const dest = path.join(assetsDir, 'objects', sub, hash);
    if (!fs.existsSync(dest)) {
      if (!tryCopyFromLocalCaches('assets', rel, dest, hash)) {
        missingAssets.push({
          hash,
          dest,
          url: `https://resources.download.minecraft.net/${sub}/${hash}`
        });
      }
    }
  }

  if (missingAssets.length > 0) {
    let assetsDone = 0;
    await runPool(missingAssets, 24, async (item) => {
      await downloadFile(item.url, item.dest, item.hash);
      assetsDone++;
      if (assetsDone % 25 === 0 || assetsDone === missingAssets.length) {
        onProgress({
          phase: `Descargando recursos de Minecraft (${assetsDone}/${missingAssets.length})`,
          percent: 50 + Math.round((assetsDone / missingAssets.length) * 45)
        });
      }
    });
  }

  onProgress({ phase: 'Iniciando Minecraft ' + mcVersion + '...', percent: 98 });

  // 7. Construir argumentos JVM y de Juego exactos para MC 26.2 + Fabric
  const versionName = fabricJson.id || `fabric-loader-${fabricVersion}-${mcVersion}`;
  const mainClass = fabricJson.mainClass || vanillaJson.mainClass;
  const cpString = Array.from(new Set(classpathEntries)).join(path.delimiter);

  const vars = {
    auth_player_name: account.username,
    version_name: versionName,
    game_directory: instanceDir,
    assets_root: assetsDir,
    assets_index_name: assetIndexInfo.id,
    auth_uuid: account.uuid.replace(/-/g, ''),
    auth_access_token: account.accessToken || '0',
    clientid: '0',
    auth_xuid: account.xuid || '0',
    user_type: account.type === 'microsoft' ? 'msa' : 'legacy',
    version_type: 'CircoLauncher',
    natives_directory: nativesDir,
    launcher_name: 'CircoLauncher',
    launcher_version: '1.0.0',
    classpath: cpString
  };

  const vanillaJvm = vanillaJson.arguments?.jvm || [
    '-Djava.library.path=${natives_directory}',
    '-cp',
    '${classpath}'
  ];
  const fabricJvm = fabricJson.arguments?.jvm || [];
  const vanillaGame = vanillaJson.arguments?.game || [];
  const fabricGame = fabricJson.arguments?.game || [];

  const jvmArgs = [
    `-Xms1024M`,
    `-Xmx${Math.max(2048, Number(ramMb) || 4096)}M`,
    ...flattenArgs(vanillaJvm, vars),
    ...flattenArgs(fabricJvm, vars)
  ];

  const gameArgs = [
    ...flattenArgs(vanillaGame, vars),
    ...flattenArgs(fabricGame, vars)
  ];

  const fullArgs = [...jvmArgs, mainClass, ...gameArgs];
  onLog(`[Launcher] Ejecutando ${mainClass} con ${ramMb} MB RAM para ${account.username} (${account.type})`);

  const child = spawn(resolvedJavaw, fullArgs, {
    cwd: instanceDir,
    detached: false,
    windowsHide: false
  });

  child.stdout.on('data', (chunk) => {
    onLog(chunk.toString('utf8'));
  });
  child.stderr.on('data', (chunk) => {
    onLog(chunk.toString('utf8'));
  });
  child.on('error', (err) => {
    onLog(`[Error Proceso] ${err.message}`);
    onExit(-1);
  });
  child.on('close', (code) => {
    onLog(`[Launcher] Minecraft finalizó con código ${code}`);
    onExit(code ?? 0);
  });

  onProgress({ phase: '¡Juego en ejecución!', percent: 100 });
  return child;
}

module.exports = {
  prepareAndLaunchMinecraft,
  resolveJavaRuntime
};
