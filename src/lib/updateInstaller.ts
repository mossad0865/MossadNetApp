import { Capacitor } from '@capacitor/core';
import { MousaadNetwork } from './nativeBridge';
import {
  BUILD_APP_VERSION,
  BUILD_APP_VERSION_CODE,
  normalizeSemver,
  sanitizeReleaseUrl,
  type AppRuntimePlatform,
} from './appUpdates';

export interface UpdateDownloadProgress {
  percent: number;
  downloadedBytes: number;
  totalBytes: number;
}

export interface NativeAppRuntimeInfo {
  platform: AppRuntimePlatform;
  version: string;
  versionCode: number;
  isNativeAndroid: boolean;
  isWindowsDesktop: boolean;
  isPortableWindows: boolean;
}

export interface DesktopBackgroundPrefs {
  minimizeToTray: boolean;
  autoStartWithWindows: boolean;
}

interface MossadDesktopBridge {
  isDesktop: boolean;
  platform: string;
  getAppInfo: () => Promise<{
    isDesktop: boolean;
    version: string;
    isPortable: boolean;
    platform: string;
  }>;
  downloadAndInstallUpdate: (payload: {
    url: string;
    version: string;
  }) => Promise<{ ok: boolean; status: string; message: string }>;
  onUpdateProgress: (cb: (data: UpdateDownloadProgress) => void) => () => void;
  getDesktopPrefs?: () => Promise<DesktopBackgroundPrefs>;
  setDesktopPrefs?: (
    patch: Partial<DesktopBackgroundPrefs>
  ) => Promise<DesktopBackgroundPrefs>;
  setSyncStatus?: (payload: {
    active: boolean;
    label: string;
    lastSyncAt?: string | null;
  }) => Promise<{ ok: boolean }>;
  getSavedAuth?: () => Promise<Record<string, unknown> | null>;
  saveAuth?: (payload: unknown) => Promise<{ ok: boolean }>;
  clearSavedAuth?: () => Promise<{ ok: boolean }>;
}

declare global {
  interface Window {
    mossadDesktop?: MossadDesktopBridge;
  }
}

/**
 * Detects the active runtime platform (Android APK, Windows Setup/Portable EXE, or Web)
 * and resolves the real installed version number.
 */
export async function getRuntimeAppInfo(): Promise<NativeAppRuntimeInfo> {
  // Allow safe preview query override ?appVersion=0.9.0 ONLY on web/demo for testing
  const urlOverride =
    typeof window !== 'undefined'
      ? normalizeSemver(new URLSearchParams(window.location.search).get('appVersion'))
      : '';

  if (typeof window !== 'undefined' && window.mossadDesktop?.isDesktop) {
    try {
      const info = await window.mossadDesktop.getAppInfo();
      return {
        platform: info.isPortable ? 'windows-portable' : 'windows-setup',
        version: normalizeSemver(info.version) || BUILD_APP_VERSION,
        versionCode: BUILD_APP_VERSION_CODE,
        isNativeAndroid: false,
        isWindowsDesktop: true,
        isPortableWindows: Boolean(info.isPortable),
      };
    } catch {
      return {
        platform: 'windows-setup',
        version: BUILD_APP_VERSION,
        versionCode: BUILD_APP_VERSION_CODE,
        isNativeAndroid: false,
        isWindowsDesktop: true,
        isPortableWindows: false,
      };
    }
  }

  if (Capacitor.isNativePlatform()) {
    try {
      const info = await MousaadNetwork.getAppInfo();
      return {
        platform: 'android',
        version: normalizeSemver(info.versionName) || BUILD_APP_VERSION,
        versionCode: Number(info.versionCode || BUILD_APP_VERSION_CODE),
        isNativeAndroid: true,
        isWindowsDesktop: false,
        isPortableWindows: false,
      };
    } catch {
      return {
        platform: 'android',
        version: BUILD_APP_VERSION,
        versionCode: BUILD_APP_VERSION_CODE,
        isNativeAndroid: true,
        isWindowsDesktop: false,
        isPortableWindows: false,
      };
    }
  }

  return {
    platform: 'web',
    version: urlOverride || BUILD_APP_VERSION,
    versionCode: BUILD_APP_VERSION_CODE,
    isNativeAndroid: false,
    isWindowsDesktop: false,
    isPortableWindows: false,
  };
}

/**
 * Executes native in-app download + installation on Android APK and Windows EXE,
 * or triggers direct HTTPS download on Web browsers.
 */
export async function downloadAndInstallAppUpdate(opts: {
  url: string;
  version: string;
  onProgress?: (progress: UpdateDownloadProgress) => void;
}): Promise<{ ok: boolean; status: string; message: string }> {
  const safeUrl = sanitizeReleaseUrl(opts.url);
  if (!safeUrl) {
    throw new Error('لا يوجد رابط تحميل HTTPS صالح لهذا الإصدار. تأكد من إدخال مستودع GitHub أو رابط الملف.');
  }

  // 1) Windows Desktop Electron (Setup or Portable EXE)
  if (typeof window !== 'undefined' && window.mossadDesktop?.isDesktop) {
    const unsubscribe = opts.onProgress
      ? window.mossadDesktop.onUpdateProgress(opts.onProgress)
      : () => {};
    try {
      return await window.mossadDesktop.downloadAndInstallUpdate({
        url: safeUrl,
        version: opts.version,
      });
    } finally {
      unsubscribe();
    }
  }

  // 2) Android Native APK
  if (Capacitor.isNativePlatform()) {
    let listenerHandle: { remove: () => Promise<void> } | null = null;
    if (opts.onProgress) {
      try {
        listenerHandle = await MousaadNetwork.addListener(
          'updateDownloadProgress',
          opts.onProgress
        );
      } catch {
        // Progress events are best-effort
      }
    }
    try {
      return await MousaadNetwork.downloadAndInstallApk({ url: safeUrl });
    } finally {
      if (listenerHandle) {
        await listenerHandle.remove().catch(() => {});
      }
    }
  }

  // 3) Web browser fallback: trigger direct download via anchor without window.open popup blocking
  const link = document.createElement('a');
  link.href = safeUrl;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);

  return {
    ok: true,
    status: 'browser_download',
    message: 'تم فتح رابط تحميل الإصدار الجديد من GitHub Releases.',
  };
}
