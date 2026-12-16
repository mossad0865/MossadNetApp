'use strict';

const fs = require('node:fs');
const https = require('node:https');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { app, BrowserWindow, dialog, ipcMain, shell } = require('electron');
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

function downloadHttpsFile(urlStr, destPath, onProgress, maxRedirects = 7) {
  return new Promise((resolve, reject) => {
    if (typeof urlStr !== 'string' || !urlStr.toLowerCase().startsWith('https://')) {
      reject(new Error('رابط التحديث يجب أن يبدأ بـ https:// فقط.'));
      return;
    }

    const requestNext = (currentUrl, redirectsLeft) => {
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
            if (!loc || !String(loc).toLowerCase().startsWith('https://')) {
              reject(new Error('تم رفض إعادة توجيه غير آمنة أثناء تنزيل التحديث.'));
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
          let checkedPeHeader = false;
          let lastEmit = 0;
          let lastPct = -1;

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
            if (!checkedPeHeader && chunk.length >= 2) {
              // Windows PE executables start with 'MZ' (0x4D 0x5A)
              if (chunk[0] !== 0x4d || chunk[1] !== 0x5a) {
                res.destroy();
                fail(new Error('الملف الذي تم تنزيله ليس ملف تشغيل Windows EXE صالحاً.'));
                return;
              }
              checkedPeHeader = true;
            }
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
              if (downloadedBytes < 1024 * 256) {
                fail(new Error('حجم ملف التحديث غير مكتمل.'));
                return;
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
    const isPortable = Boolean(process.env.PORTABLE_EXECUTABLE_FILE);
    const updatesDir = path.join(os.tmpdir(), 'mossad-net-updates');
    fs.mkdirSync(updatesDir, { recursive: true });

    const fileName = isPortable
      ? `Mossad-Net-Portable-${rawVer || 'latest'}.exe`
      : `Mossad-Net-Setup-${rawVer || 'latest'}.exe`;
    const destPath = path.join(updatesDir, fileName);

    await downloadHttpsFile(rawUrl, destPath, (prog) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('mossad:update-progress', prog);
      }
    });

    const helperBat = path.join(updatesDir, `apply-update-${Date.now()}.cmd`);
    if (isPortable && process.env.PORTABLE_EXECUTABLE_FILE) {
      const targetExe = process.env.PORTABLE_EXECUTABLE_FILE;
      const script = [
        '@echo off',
        'ping 127.0.0.1 -n 3 >nul',
        `copy /Y "${destPath}" "${targetExe}" >nul`,
        `start "" "${targetExe}"`,
        `del /F /Q "${destPath}" >nul 2>&1`,
        'del "%~f0" >nul 2>&1',
      ].join('\r\n');
      fs.writeFileSync(helperBat, script, 'utf8');
    } else {
      const script = [
        '@echo off',
        'ping 127.0.0.1 -n 3 >nul',
        `start "" "${destPath}"`,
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
      preload: path.join(__dirname, 'preload.cjs'),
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
    registerDesktopUpdateIpc();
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
