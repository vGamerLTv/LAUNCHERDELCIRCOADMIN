# Circo Launcher — El Circo de Comediantes V

Código fuente oficial del launcher de escritorio (Electron) para **Minecraft 26.2 + Fabric 0.20.1**.

## Estructura del proyecto
- `src/main/main.js` — Proceso principal, ventana Electron, IPC handlers y auto-updater.
- `src/main/minecraft.js` — Descargador e iniciador nativo de Minecraft 26.2, Fabric 0.20.1 y Java 25.
- `src/main/modpack.js` — Sincronizador turbo (multi-conexión), publicador Delta a GitHub Releases y Noticias.
- `src/main/auth.js` — Autenticación Microsoft (Premium) y Offline (No-Premium).
- `src/main/skins.js` — Gestor de skins, capas y subida a MineSkin/Catbox para SkinsRestorer.
- `src/main/store.js` — Configuración local (`%APPDATA%\.circolauncher\config.json`).
- `src/preload/preload.js` — Puente seguro `window.circoApi`.
- `src/renderer/` — Interfaz HTML/CSS/JS y visor 3D (`skinview3d`).
- `assets/` — Íconos (`icon.ico`, `icon.png`) y banner.

## Cómo ejecutar y compilar en otra PC
1. Instala **Node.js 20+** (LTS).
2. Instala las dependencias:
   ```bash
   npm install
   ```
3. Para probar en modo desarrollo:
   ```bash
   npm start
   ```
4. Para compilar el `.exe` (Instalador y Portable en `dist/`):
   ```bash
   npm run build:win
   ```
5. Para publicar una nueva versión del Launcher a `CIRCO_LAUNCHER-`:
   ```bash
   set GH_TOKEN=tu_token_github
   npm run publish:win
   ```
