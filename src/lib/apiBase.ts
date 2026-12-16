import { Capacitor } from '@capacitor/core';
import { isNativeAndroidNetworkAvailable } from './nativeBridge';

/**
 * Returns the base URL for /api/* requests when using Web / Local Bridge mode.
 * On the installed Android APK, MikroTik, User Manager, and LAN scanning run
 * directly on-device via the native MousaadNetwork plugin (no remote cloud proxy required),
 * unless the user explicitly enables a Local PC Bridge.
 */
export function resolveApiBaseUrl(useLocalBridge: boolean, localBridgeUrl: string): string {
  if (useLocalBridge) {
    return localBridgeUrl.trim().replace(/\/+$/, '');
  }
  if (import.meta.env.VITE_API_BASE_URL && Capacitor.isNativePlatform()) {
    return String(import.meta.env.VITE_API_BASE_URL).replace(/\/+$/, '');
  }
  return '';
}

export function isAndroidNativeApp(): boolean {
  return Capacitor.isNativePlatform();
}

export function shouldUseDirectNativeNetwork(useLocalBridge: boolean): boolean {
  return !useLocalBridge && isNativeAndroidNetworkAvailable();
}

/**
 * Translates raw browser network errors (like "Failed to fetch") into clear Arabic guidance.
 */
export function formatConnectionError(err: unknown, context: { useLocalBridge?: boolean; localBridgeUrl?: string } = {}): string {
  const raw = err instanceof Error ? err.message : String(err ?? '');
  const lower = raw.toLowerCase();
  if (lower.includes('failed to fetch') || lower.includes('networkerror') || lower.includes('load failed')) {
    if (context.useLocalBridge) {
      return `تعذر الوصول إلى الجسر المحلي (${context.localBridgeUrl || 'http://127.0.0.1:8787'}). تأكد أن الجسر يعمل على جهاز الكمبيوتر بالأمر: python -m netwatch_agent.main --bridge --lan وأنك على نفس شبكة الواي فاي.`;
    }
    if (Capacitor.isNativePlatform()) {
      return 'تعذر الاتصال المباشر من الهاتف. تأكد أنك متصل بنفس شبكة الواي فاي مع الميكروتيك وأن خدمة API (منفذ 8728) مفعلة في IP -> Services.';
    }
    return 'تعذر الوصول إلى خادم الاتصال (/api). إذا كنت تفتح التطبيق من متصفح عادي للوصول لراوتر داخلي (192.168.x.x)، شغّل الجسر المحلي أو استخدم تطبيق الأندرويد APK المثبّت على الهاتف للاتصال المباشر.';
  }
  return raw || 'تعذر إتمام الاتصال.';
}
