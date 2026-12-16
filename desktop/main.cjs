'use strict';

const os = require('node:os');
const path = require('node:path');
const { app, BrowserWindow, dialog, shell } = require('electron');
const { installNode16FetchPolyfill } = require('./fetchPolyfill.cjs');

// Ensure global fetch() is available on Electron 22's Node 16 runtime (Windows 7 compatible)
installNode16FetchPolyfill();

// Windows 7 (6.1.x) and Windows 8/8.1 (6.2.x/6.3.x) often have legacy WDDM 1.1 GPUs;
// disabling hardware acceleration avoids blank/black Chromium windows on Windows 7.
const winRelease = os.release();
if (process.platform === 'win32' && /^(6\.1|6\.2|6\.3)\./.test(winRelease)) {
  app.disableHardwareAcceleration();
}

let mainWindow = null;
let serverHandle = null;

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });
}

async function createMainWindow() {
  process.env.MOSSAD_DESKTOP_EMBED = '1';
  process.env.NODE_ENV = 'production';
  process.env.NETWATCH_ALLOW_PRIVATE_LAN = 'true';
  const { startDesktopServer } = require(path.join(__dirname, 'build', 'backend.cjs'));
  const wwwDir = path.join(__dirname, 'build', 'www');

  serverHandle = await startDesktopServer(wwwDir);

  mainWindow = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 900,
    minHeight: 620,
    title: 'Mossad Net',
    backgroundColor: '#020617',
    autoHideMenuBar: true,
    icon: path.join(__dirname, 'build-resources', 'icon.ico'),
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('http://') || url.startsWith('https://')) {
      void shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  await mainWindow.loadURL(serverHandle.url);

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

app.whenReady().then(async () => {
  try {
    await createMainWindow();
  } catch (err) {
    dialog.showErrorBox(
      'Mossad Net — خطأ في التشغيل',
      `تعذر تشغيل التطبيق المحلي:\n${err instanceof Error ? err.message : String(err)}`
    );
    app.quit();
  }
});

app.on('window-all-closed', async () => {
  if (serverHandle) {
    try {
      await serverHandle.close();
    } catch {
      // ignore close errors during shutdown
    }
    serverHandle = null;
  }
  app.quit();
});
