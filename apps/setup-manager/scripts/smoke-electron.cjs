// Run the packaged main/preload/renderer with the installed Electron runtime.
// The bootstrap remains unpackaged so updates stay disabled. Point it at the
// actual bundled Sender with a unique, disposable profile and no remote pairing.
const electron = require('electron');
const path = require('node:path');
const fs = require('node:fs');

if (typeof electron === 'string') {
  const { spawnSync } = require('node:child_process');
  const temp = fs.realpathSync(require('node:os').tmpdir());
  const userData = fs.mkdtempSync(path.join(temp, 'frc-electron-smoke-'));
  let status = 1;
  try {
    const result = spawnSync(electron, ['--no-sandbox', '--disable-gpu', __filename], {
      env: { ...process.env, FRC_SMOKE_USER_DATA: userData, FRC_SMOKE_ASAR: path.resolve(process.argv[2]) },
      stdio: 'inherit', timeout: 45000, windowsHide: true,
    });
    if (result.error) console.error(result.error);
    status = result.status ?? 1;
  } finally {
    const resolved = fs.realpathSync(userData);
    if (path.dirname(resolved) !== temp || !path.basename(resolved).startsWith('frc-electron-smoke-')) {
      throw new Error('Unexpected smoke test profile');
    }
    fs.rmSync(resolved, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
  process.exitCode = status;
} else {
  const { app, session } = electron;
  const profile = process.env.FRC_SMOKE_USER_DATA;
  const resources = path.dirname(process.env.FRC_SMOKE_ASAR);
  const binary = path.join(resources, 'sender', 'frc-pitwall-sender.exe');
  if (!fs.existsSync(binary)) throw new Error('Bundled Sender not found');
  Object.defineProperty(process, 'resourcesPath', { value: resources });
  app.setPath('userData', profile);
  const room = path.basename(profile);
  const config = path.join(profile, 'sender', 'data');
  fs.mkdirSync(config, { recursive: true });
  fs.writeFileSync(path.join(config, 'sender-config.json'), JSON.stringify({
    roomName: room, udpPort: 58192, platformBaseUrl: 'http://127.0.0.1:59998',
  }));
  process.env.SIGNALING_URL = 'ws://127.0.0.1:59998/ws';
  process.env.WEBRTC_ICE_SERVERS = '[{"urls":["stun:127.0.0.1:59997"]}]';
  let configReads = 0;
  app.whenReady().then(() => {
    session.defaultSession.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] }, (details, callback) => {
      const url = new URL(details.url);
      if (!['localhost', '127.0.0.1'].includes(url.hostname)) return callback({ cancel: true });
      // Exercise the renderer retry path on every packaged build. The port
      // checked below exists only in this profile, never in UI defaults.
      if (url.pathname === '/api/config' && details.method === 'GET') {
        configReads++;
        if (configReads === 1) return callback({ cancel: true });
      }
      callback({});
    });
  });

  async function waitForSender() {
    for (let i = 0; i < 80; i++) {
      const result = await fetch('http://127.0.0.1:8099/api/status', { signal: AbortSignal.timeout(500) })
        .then(response => response.json()).catch(() => null);
      if (result?.roomName === room) {
        const debug = await (await fetch('http://127.0.0.1:8099/api/debug')).json();
        if (debug.version !== 'v' + require(path.join(process.env.FRC_SMOKE_ASAR, 'package.json')).version) {
          throw new Error('Bundled Sender version mismatch');
        }
        console.log('BUNDLED_SENDER_OK', debug.version);
        return;
      }
      await new Promise(resolve => setTimeout(resolve, 125));
    }
    throw new Error('Bundled Sender not ready on the test profile');
  }
  async function waitForSettings(win) {
    for (let attempt = 0; attempt < 60; attempt++) {
      const ready = await win.webContents.executeJavaScript(`
        (() => {
          const port = Array.from(document.querySelectorAll('input')).find(input => input.value === '58192');
          const gate = document.querySelector('dialog:modal[aria-label="디바이스 페어링"]');
          const code = gate?.querySelector('input[aria-label="페어링 코드"]');
          if (!document.body.innerText.includes('Online') || !port || !code) return false;
          code.focus();
          port.focus();
          if (document.activeElement !== code) throw new Error('Focus escaped the pairing dialog');
          gate.requestClose();
          if (!gate.open) throw new Error('Pairing gate was dismissed without pairing');
          return true;
        })()
      `);
      if (ready) {
        if (configReads < 2) throw new Error('Expected the failed settings request to be retried');
        console.log('ELECTRON_SETTINGS_OK');
        console.log('ELECTRON_SETTINGS_RETRY_OK');
        console.log('ELECTRON_PAIRING_GATE_OK');
        return;
      }
      await new Promise(resolve => setTimeout(resolve, 150));
    }
    throw new Error('Renderer did not read the test UDP port from the bundled Sender');
  }

  const fail = (error) => { console.error(error); app.exit(1); };
  process.on('uncaughtException', fail);
  process.on('unhandledRejection', fail);
  const deadline = setTimeout(() => fail(new Error('Electron renderer/quit timed out.')), 30000);
  app.on('quit', () => { clearTimeout(deadline); console.log('ELECTRON_QUIT'); });
  app.on('browser-window-created', (_event, win) => {
    win.show = () => {}; // Never steal focus during packaging checks.
    win.webContents.once('did-finish-load', async () => {
      try {
        const rendered = await win.webContents.executeJavaScript('({ title: document.title, text: document.body.innerText.slice(0,120), preload: typeof window.electronAPI })');
        if (!rendered.text || rendered.preload !== 'object') throw new Error(JSON.stringify(rendered));
        console.log('ELECTRON_RENDERED', JSON.stringify({ electron: process.versions.electron, ...rendered }));
        await waitForSender();
        await waitForSettings(win);
        app.quit();
      } catch (error) { fail(error); }
    });
    win.webContents.on('did-fail-load', (_event, code, description) => fail(new Error(`${code}: ${description}`)));
  });
  require(path.join(process.env.FRC_SMOKE_ASAR, 'electron', 'main.cjs'));
}
