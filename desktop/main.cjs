'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const https = require('node:https');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { app, BrowserWindow, Menu, Notification, Tray, dialog, ipcMain, nativeImage, safeStorage, shell } = require('electron');
const { installNode16FetchPolyfill } = require('./fetchPolyfill.cjs');
const { resolveStartupExecutablePath, syncWindowsStartupScript } = require('./startupHelper.cjs');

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
let tray = null;
let isQuitting = false;
let trayNoticeShown = false;
let traySyncLabel = 'المزامنة التلقائية مع Firebase نشطة';
let desktopPrefs = {
  minimizeToTray: true,
  autoStartWithWindows: true,
};

function getPrefsFilePath() {
  return path.join(app.getPath('userData'), 'desktop-prefs.json');
}

function getSavedAuthFilePath() {
  return path.join(app.getPath('userData'), 'saved-auth.dat');
}

function stripPasswordsFromAuthPayload(payload) {
  const obj = payload && typeof payload === 'object' ? payload : {};
  return {
    lastTab: obj.lastTab === 'admin' ? 'admin' : 'customer',
    admin: {
      email: obj.admin && typeof obj.admin.email === 'string' ? obj.admin.email : '',
      password: '',
      remember: Boolean(obj.admin && obj.admin.remember),
      autoLogin: false,
    },
    customer: {
      identifier: obj.customer && typeof obj.customer.identifier === 'string' ? obj.customer.identifier : '',
      password: '',
      remember: Boolean(obj.customer && obj.customer.remember),
      autoLogin: false,
    },
  };
}

function readSavedAuthFile() {
  try {
    const file = getSavedAuthFilePath();
    if (!fs.existsSync(file)) return null;
    const raw = fs.readFileSync(file, 'utf8').trim();
    if (!raw) return null;
    const envelope = JSON.parse(raw);
    if (!envelope || typeof envelope.data !== 'string') return null;
    if (envelope.enc === 'dpapi') {
      if (!safeStorage || !safeStorage.isEncryptionAvailable()) return null;
      const decrypted = safeStorage.decryptString(Buffer.from(envelope.data, 'base64'));
      return JSON.parse(decrypted);
    }
    const decoded = Buffer.from(envelope.data, 'base64').toString('utf8');
    return stripPasswordsFromAuthPayload(JSON.parse(decoded));
  } catch {
    return null;
  }
}

function writeSavedAuthFile(payload) {
  try {
    fs.mkdirSync(app.getPath('userData'), { recursive: true });
    let envelope;
    if (safeStorage && safeStorage.isEncryptionAvailable()) {
      const json = JSON.stringify(payload || {});
      const encryptedBuf = safeStorage.encryptString(json);
      envelope = { enc: 'dpapi', data: encryptedBuf.toString('base64') };
    } else {
      // Never write plaintext passwords when OS encryption (DPAPI) is unavailable
      const strippedJson = JSON.stringify(stripPasswordsFromAuthPayload(payload));
      envelope = { enc: 'hints', data: Buffer.from(strippedJson, 'utf8').toString('base64') };
    }
    fs.writeFileSync(getSavedAuthFilePath(), JSON.stringify(envelope), 'utf8');
    return { ok: true };
  } catch {
    return { ok: false };
  }
}

function clearSavedAuthFile() {
  try {
    const file = getSavedAuthFilePath();
    if (fs.existsSync(file)) fs.unlinkSync(file);
    return { ok: true };
  } catch {
    return { ok: false };
  }
}

function loadDesktopPrefs() {
  try {
    const file = getPrefsFilePath();
    if (fs.existsSync(file)) {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
      desktopPrefs = {
        minimizeToTray:
          typeof parsed.minimizeToTray === 'boolean' ? parsed.minimizeToTray : true,
        autoStartWithWindows:
          typeof parsed.autoStartWithWindows === 'boolean' ? parsed.autoStartWithWindows : true,
      };
    } else {
      // First launch: persist default prefs (auto-start + tray background enabled)
      desktopPrefs = { minimizeToTray: true, autoStartWithWindows: true };
      fs.mkdirSync(app.getPath('userData'), { recursive: true });
      fs.writeFileSync(getPrefsFilePath(), JSON.stringify(desktopPrefs, null, 2), 'utf8');
    }
  } catch {
    desktopPrefs = { minimizeToTray: true, autoStartWithWindows: true };
  }
  return desktopPrefs;
}

function applyAutoStartSetting(enabled) {
  try {
    if (process.platform === 'win32' && app.isPackaged) {
      const exePath = resolveStartupExecutablePath(process.env, process.execPath);
      if (exePath) {
        app.setLoginItemSettings({
          openAtLogin: Boolean(enabled),
          path: exePath,
          args: ['--background'],
        });
        syncWindowsStartupScript({
          enabled: Boolean(enabled),
          exePath,
          appDataDir: app.getPath('appData'),
        });
      }
    }
  } catch {
    // Non-fatal on restricted Windows accounts
  }
}

function saveDesktopPrefs(patch) {
  desktopPrefs = {
    minimizeToTray:
      typeof patch?.minimizeToTray === 'boolean'
        ? patch.minimizeToTray
        : desktopPrefs.minimizeToTray,
    autoStartWithWindows:
      typeof patch?.autoStartWithWindows === 'boolean'
        ? patch.autoStartWithWindows
        : desktopPrefs.autoStartWithWindows,
  };
  try {
    fs.mkdirSync(app.getPath('userData'), { recursive: true });
    fs.writeFileSync(getPrefsFilePath(), JSON.stringify(desktopPrefs, null, 2), 'utf8');
  } catch {
    // Ignore disk permission issues
  }
  applyAutoStartSetting(desktopPrefs.autoStartWithWindows);
  refreshTrayMenu();
  return desktopPrefs;
}

function showMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (!mainWindow.isVisible()) mainWindow.show();
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.focus();
}

function refreshTrayMenu() {
  if (!tray) return;
  tray.setToolTip(`Mossad Net — ${traySyncLabel}`);
  const menu = Menu.buildFromTemplate([
    {
      label: `Mossad Net — ${traySyncLabel}`,
      enabled: false,
    },
    { type: 'separator' },
    {
      label: 'فتح Mossad Net',
      click: () => showMainWindow(),
    },
    {
      label: 'الاستمرار في الخلفية عند الإغلاق (Tray)',
      type: 'checkbox',
      checked: desktopPrefs.minimizeToTray,
      click: (item) => {
        saveDesktopPrefs({ minimizeToTray: Boolean(item.checked) });
      },
    },
    {
      label: 'تشغيل تلقائي مع بدء ويندوز',
      type: 'checkbox',
      checked: desktopPrefs.autoStartWithWindows,
      click: (item) => {
        saveDesktopPrefs({ autoStartWithWindows: Boolean(item.checked) });
      },
    },
    { type: 'separator' },
    {
      label: 'إغلاق نهائي',
      click: () => {
        isQuitting = true;
        app.quit();
      },
    },
  ]);
  tray.setContextMenu(menu);
}

function setupSystemTray() {
  if (tray) return;
  try {
    const icoPath = path.join(__dirname, 'build-resources', 'icon.ico');
    const pngPath = path.join(__dirname, 'build-resources', 'icon.png');
    const chosen = fs.existsSync(icoPath) ? icoPath : pngPath;
    const icon = fs.existsSync(chosen)
      ? nativeImage.createFromPath(chosen)
      : nativeImage.createEmpty();
    tray = new Tray(icon);
    tray.on('click', () => showMainWindow());
    tray.on('double-click', () => showMainWindow());
    refreshTrayMenu();
  } catch {
    tray = null;
  }
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    showMainWindow();
  });
}

const TRUSTED_UPDATE_HOSTS = new Set([
  'github.com',
  'www.github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
  'github-releases.githubusercontent.com',
]);

function isTrustedUpdateUrl(urlStr) {
  if (typeof urlStr !== 'string') return false;
  try {
    const parsed = new URL(urlStr.trim());
    return parsed.protocol === 'https:' && TRUSTED_UPDATE_HOSTS.has(parsed.hostname.toLowerCase());
  } catch {
    return false;
  }
}

function downloadHttpsFile(urlStr, destPath, onProgress, expectedSha256 = '', maxRedirects = 7) {
  return new Promise((resolve, reject) => {
    if (!isTrustedUpdateUrl(urlStr)) {
      reject(new Error('رابط التحديث يجب أن يكون HTTPS من نطاقات GitHub الموثوقة فقط.'));
      return;
    }

    const cleanExpectedSha =
      typeof expectedSha256 === 'string' && /^[a-f0-9]{64}$/i.test(expectedSha256.trim())
        ? expectedSha256.trim().toLowerCase()
        : '';

    const requestNext = (currentUrl, redirectsLeft) => {
      if (!isTrustedUpdateUrl(currentUrl)) {
        reject(new Error('تم رفض رابط أو إعادة توجيه خارج نطاقات GitHub الموثوقة.'));
        return;
      }

      const req = https.get(
        currentUrl,
        {
          headers: {
            'User-Agent': 'MossadNet-Windows-Updater',
            Accept: 'application/octet-stream,*/*',
          },
          timeout: 30000,
        },
        (res) => {
          const status = res.statusCode || 0;
          if ([301, 302, 303, 307, 308].includes(status)) {
            const loc = res.headers.location;
            res.resume();
            if (!loc || !isTrustedUpdateUrl(String(loc))) {
              reject(new Error('تم رفض إعادة توجيه غير آمنة أو خارج GitHub أثناء تنزيل التحديث.'));
              return;
            }
            if (redirectsLeft <= 0) {
              reject(new Error('عدد إعادة التوجيهات تجاوز الحد المسموح.'));
              return;
            }
            requestNext(String(loc).trim(), redirectsLeft - 1);
            return;
          }

          if (status < 200 || status >= 300) {
            res.resume();
            reject(new Error(`تعذر تنزيل ملف التحديث من GitHub (HTTP ${status}).`));
            return;
          }

          const totalBytes = Number.parseInt(String(res.headers['content-length'] || '0'), 10) || 0;
          let downloadedBytes = 0;
          let headerBytes = Buffer.alloc(0);
          let checkedPeHeader = false;
          let lastEmit = 0;
          let lastPct = -1;
          const sha256 = crypto.createHash('sha256');

          const out = fs.createWriteStream(destPath);
          const fail = (err) => {
            try {
              out.destroy();
            } catch {}
            try {
              if (fs.existsSync(destPath)) fs.unlinkSync(destPath);
            } catch {}
            reject(err);
          };

          res.on('data', (chunk) => {
            if (!checkedPeHeader) {
              headerBytes = Buffer.concat([headerBytes, chunk]);
              if (headerBytes.length >= 2) {
                // Windows PE executables start with 'MZ' (0x4D 0x5A)
                if (headerBytes[0] !== 0x4d || headerBytes[1] !== 0x5a) {
                  res.destroy();
                  fail(new Error('الملف الذي تم تنزيله ليس ملف تشغيل Windows EXE صالحاً.'));
                  return;
                }
                checkedPeHeader = true;
              }
            }
            sha256.update(chunk);
            downloadedBytes += chunk.length;
            const now = Date.now();
            const percent =
              totalBytes > 0 ? Math.min(100, Math.round((downloadedBytes * 100) / totalBytes)) : -1;
            if (percent !== lastPct && (now - lastEmit >= 150 || percent === 100)) {
              lastEmit = now;
              lastPct = percent;
              if (onProgress) onProgress({ percent, downloadedBytes, totalBytes });
            }
          });

          res.on('error', fail);
          out.on('error', fail);
          out.on('finish', () => {
            out.close(() => {
              if (downloadedBytes < 1024 * 256 || !checkedPeHeader) {
                fail(new Error('حجم ملف التحديث غير مكتمل.'));
                return;
              }
              if (cleanExpectedSha) {
                const actualSha = sha256.digest('hex').toLowerCase();
                if (actualSha !== cleanExpectedSha) {
                  fail(new Error('فشل التحقق من سلامة ملف التحديث (عدم تطابق SHA-256).'));
                  return;
                }
              }
              if (onProgress) onProgress({ percent: 100, downloadedBytes, totalBytes: downloadedBytes });
              resolve(destPath);
            });
          });

          res.pipe(out);
        }
      );

      req.on('timeout', () => {
        req.destroy(new Error('انتهت مهلة تنزيل التحديث.'));
      });
      req.on('error', (err) => reject(err));
    };

    requestNext(urlStr, maxRedirects);
  });
}

function registerDesktopUpdateIpc() {
  ipcMain.handle('mossad:get-app-info', () => ({
    isDesktop: true,
    version: app.getVersion(),
    isPortable: Boolean(process.env.PORTABLE_EXECUTABLE_FILE),
    platform: process.platform,
  }));

  ipcMain.handle('mossad:download-and-install-update', async (_event, payload) => {
    const rawUrl = payload && typeof payload.url === 'string' ? payload.url.trim() : '';
    const rawVer = payload && typeof payload.version === 'string' ? payload.version.replace(/[^0-9.]/g, '') : 'latest';
    const expectedSha256 = payload && typeof payload.sha256 === 'string' ? payload.sha256.trim() : '';
    const isPortable = Boolean(process.env.PORTABLE_EXECUTABLE_FILE);
    const updatesDir = path.join(app.getPath('userData'), 'updates');
    fs.mkdirSync(updatesDir, { recursive: true });

    const fileName = isPortable
      ? `Mossad-Net-Portable-${rawVer || 'latest'}.exe`
      : `Mossad-Net-Setup-${rawVer || 'latest'}.exe`;
    const destPath = path.join(updatesDir, fileName);

    await downloadHttpsFile(
      rawUrl,
      destPath,
      (prog) => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('mossad:update-progress', prog);
        }
      },
      expectedSha256
    );

    const safeCmdPath = (p) => String(p).replace(/[%"]/g, '');
    const helperBat = path.join(updatesDir, `apply-update-${crypto.randomBytes(6).toString('hex')}.cmd`);
    if (isPortable && process.env.PORTABLE_EXECUTABLE_FILE) {
      const targetExe = safeCmdPath(process.env.PORTABLE_EXECUTABLE_FILE);
      const safeDest = safeCmdPath(destPath);
      const script = [
        '@echo off',
        'ping 127.0.0.1 -n 3 >nul',
        `copy /Y "${safeDest}" "${targetExe}" >nul`,
        `start "" "${targetExe}"`,
        `del /F /Q "${safeDest}" >nul 2>&1`,
        'del "%~f0" >nul 2>&1',
      ].join('\r\n');
      fs.writeFileSync(helperBat, script, 'utf8');
    } else {
      const safeDest = safeCmdPath(destPath);
      const script = [
        '@echo off',
        'ping 127.0.0.1 -n 3 >nul',
        `start "" "${safeDest}"`,
        'del "%~f0" >nul 2>&1',
      ].join('\r\n');
      fs.writeFileSync(helperBat, script, 'utf8');
    }

    const child = spawn('cmd.exe', ['/c', helperBat], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    });
    child.unref();

    setTimeout(() => {
      isQuitting = true;
      app.quit();
    }, 600);

    return {
      ok: true,
      status: 'installer_opened',
      message: isPortable
        ? 'تم تنزيل النسخة الجديدة بنجاح — جاري استبدال وإعادة تشغيل Mossad Net تلقائياً.'
        : 'تم تنزيل مثبّت التحديث بنجاح — جاري إغلاق البرنامج وفتح التثبيت تلقائياً.',
    };
  });

  ipcMain.handle('mossad:get-desktop-prefs', () => ({ ...desktopPrefs }));

  ipcMain.handle('mossad:set-desktop-prefs', (_event, patch) => {
    return saveDesktopPrefs(patch && typeof patch === 'object' ? patch : {});
  });

  ipcMain.handle('mossad:set-sync-status', (_event, payload) => {
    if (payload && typeof payload.label === 'string' && payload.label.trim()) {
      traySyncLabel = payload.label.trim().slice(0, 90);
      refreshTrayMenu();
    }
    return { ok: true };
  });

  ipcMain.handle('mossad:get-saved-auth', () => readSavedAuthFile());
  ipcMain.handle('mossad:save-auth', (_event, payload) => writeSavedAuthFile(payload));
  ipcMain.handle('mossad:clear-saved-auth', () => clearSavedAuthFile());

  ipcMain.handle('mossad:show-notification', (_event, payload) => {
    const title =
      payload && typeof payload.title === 'string' && payload.title.trim()
        ? payload.title.trim().slice(0, 120)
        : 'Mossad Net';
    const body =
      payload && typeof payload.body === 'string'
        ? payload.body.trim().slice(0, 300)
        : '';
    try {
      if (Notification && typeof Notification.isSupported === 'function' && Notification.isSupported()) {
        const icoPath = path.join(__dirname, 'build-resources', 'icon.ico');
        const n = new Notification({
          title,
          body,
          icon: fs.existsSync(icoPath) ? icoPath : undefined,
        });
        n.on('click', () => showMainWindow());
        n.show();
        return { ok: true };
      }
    } catch {
      // fallback to tray balloon on legacy Windows 7
    }
    try {
      if (tray && process.platform === 'win32' && typeof tray.displayBalloon === 'function') {
        tray.displayBalloon({
          title,
          content: body || title,
        });
        return { ok: true };
      }
    } catch {
      // ignore
    }
    return { ok: false };
  });
}

async function createMainWindow() {
  process.env.MOSSAD_DESKTOP_EMBED = '1';
  process.env.NODE_ENV = 'production';
  process.env.NETWATCH_ALLOW_PRIVATE_LAN = 'true';
  const { startDesktopServer } = require(path.join(__dirname, 'build', 'backend.cjs'));
  const wwwDir = path.join(__dirname, 'build', 'www');

  serverHandle = await startDesktopServer(wwwDir);

  const startHidden = process.argv.includes('--background') && desktopPrefs.minimizeToTray;

  mainWindow = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 900,
    minHeight: 620,
    show: !startHidden,
    title: 'Mossad Net',
    backgroundColor: '#020617',
    autoHideMenuBar: true,
    icon: path.join(__dirname, 'build-resources', 'icon.ico'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
    },
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('http://') || url.startsWith('https://')) {
      void shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  await mainWindow.loadURL(serverHandle.url);

  mainWindow.on('close', (event) => {
    if (!isQuitting && desktopPrefs.minimizeToTray && tray) {
      event.preventDefault();
      mainWindow.hide();
      if (!trayNoticeShown && process.platform === 'win32' && typeof tray.displayBalloon === 'function') {
        trayNoticeShown = true;
        try {
          tray.displayBalloon({
            title: 'Mossad Net يعمل في الخلفية',
            content: 'المزامنة التلقائية مع Firebase والرد الفوري على العملاء مستمران بصمت من شريط المهام.',
          });
        } catch {
          // Non-fatal on some Windows themes
        }
      }
    }
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

app.on('before-quit', () => {
  isQuitting = true;
});

app.whenReady().then(async () => {
  try {
    loadDesktopPrefs();
    applyAutoStartSetting(desktopPrefs.autoStartWithWindows);
    registerDesktopUpdateIpc();
    setupSystemTray();
    await createMainWindow();
  } catch (err) {
    dialog.showErrorBox(
      'Mossad Net — خطأ في التشغيل',
      `تعذر تشغيل التطبيق المحلي:\n${err instanceof Error ? err.message : String(err)}`
    );
    isQuitting = true;
    app.quit();
  }
});

app.on('window-all-closed', async () => {
  if (!isQuitting && desktopPrefs.minimizeToTray && tray) {
    return;
  }
  if (tray) {
    tray.destroy();
    tray = null;
  }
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
