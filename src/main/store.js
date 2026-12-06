const fs = require('fs');
const path = require('path');
const os = require('os');
const { app } = require('electron');

const DEFAULT_REPO = 'vGamerLTv/CIRCO_LAUNCHER-';
const DEFAULT_MC_VERSION = '26.2';
const DEFAULT_FABRIC_VERSION = '0.20.1';

function getBaseLauncherDir() {
  const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
  return path.join(appData, '.circolauncher');
}

function ensureDirs() {
  const base = getBaseLauncherDir();
  const dirs = [
    base,
    path.join(base, 'instances', 'circo-v'),
    path.join(base, 'meta'),
    path.join(base, 'libraries'),
    path.join(base, 'assets', 'indexes'),
    path.join(base, 'assets', 'objects'),
    path.join(base, 'runtimes'),
    path.join(base, 'skins'),
    path.join(base, 'temp')
  ];
  for (const d of dirs) {
    fs.mkdirSync(d, { recursive: true });
  }
  return base;
}

function getConfigPath() {
  return path.join(getBaseLauncherDir(), 'config.json');
}

function getDefaultRamMb() {
  return 6144;
}

function getDefaultModrinthSource() {
  const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
  const candidate = path.join(appData, 'ModrinthApp', 'profiles', 'EL CIRCO DE COMEDIANTES V');
  return fs.existsSync(candidate) ? candidate : '';
}

const DEFAULT_CONFIG = {
  repo: DEFAULT_REPO,
  mcVersion: DEFAULT_MC_VERSION,
  fabricVersion: DEFAULT_FABRIC_VERSION,
  ramMb: getDefaultRamMb(),
  javaPath: '',
  closeLauncherOnPlay: true,
  customInstanceDir: '',
  accounts: [],
  activeAccountId: null,
  savedSkins: [],
  activeSkinPreset: {
    variant: 'classic', // 'classic' (4px) | 'slim' (3px)
    localPath: '',
    publicUrl: '',
    capeUrl: '',
    capeId: '',
    secondLayer: true
  },
  // Guardado únicamente en la PC local del admin cuando lo ingresa en el Panel Admin
  adminConfig: {
    githubToken: '',
    sourceProfileDir: getDefaultModrinthSource(),
    lastPublishedVersion: '1.0.0',
    includeFolders: ['mods', 'config', 'resourcepacks', 'shaderpacks']
  }
};

let cachedConfig = null;

function loadConfig() {
  ensureDirs();
  const cfgPath = getConfigPath();
  if (!fs.existsSync(cfgPath)) {
    cachedConfig = structuredClone(DEFAULT_CONFIG);
    saveConfig(cachedConfig);
    return cachedConfig;
  }
  try {
    const raw = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
    cachedConfig = {
      ...structuredClone(DEFAULT_CONFIG),
      ...raw,
      activeSkinPreset: {
        ...DEFAULT_CONFIG.activeSkinPreset,
        ...(raw.activeSkinPreset || {})
      },
      adminConfig: {
        ...DEFAULT_CONFIG.adminConfig,
        ...(raw.adminConfig || {})
      }
    };
    if (!cachedConfig.adminConfig.sourceProfileDir) {
      cachedConfig.adminConfig.sourceProfileDir = getDefaultModrinthSource();
    }
    return cachedConfig;
  } catch (err) {
    cachedConfig = structuredClone(DEFAULT_CONFIG);
    return cachedConfig;
  }
}

function saveConfig(nextConfig) {
  ensureDirs();
  cachedConfig = nextConfig;
  fs.writeFileSync(getConfigPath(), JSON.stringify(cachedConfig, null, 2), 'utf8');
  return cachedConfig;
}

function updateConfig(patch) {
  const current = cachedConfig || loadConfig();
  const updated = {
    ...current,
    ...patch
  };
  return saveConfig(updated);
}

function getInstanceDir() {
  const cfg = cachedConfig || loadConfig();
  if (cfg.customInstanceDir && fs.existsSync(cfg.customInstanceDir)) {
    return cfg.customInstanceDir;
  }
  return path.join(getBaseLauncherDir(), 'instances', 'circo-v');
}

module.exports = {
  DEFAULT_REPO,
  DEFAULT_MC_VERSION,
  DEFAULT_FABRIC_VERSION,
  getBaseLauncherDir,
  ensureDirs,
  loadConfig,
  saveConfig,
  updateConfig,
  getInstanceDir,
  getDefaultModrinthSource
};
