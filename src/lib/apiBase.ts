import { Capacitor } from '@capacitor/core';

const DEFAULT_CLOUD_API_URL =
  import.meta.env.VITE_API_BASE_URL ||
  'https://ais-pre-ttwff3gpl6fmdaxupeuvh2-132102761216.europe-west1.run.app';

/**
 * Returns the base URL for /api/* requests.
 * - On Web (browser): uses same-origin '' unless Local Bridge is enabled.
 * - Inside the installed Android APK (Capacitor): uses the configured Local Bridge URL
 *   or falls back to the deployed cloud API server so Public IP / DDNS MikroTik connections work immediately.
 */
export function resolveApiBaseUrl(useLocalBridge: boolean, localBridgeUrl: string): string {
  if (useLocalBridge) {
    return localBridgeUrl.trim().replace(/\/+$/, '');
  }
  if (Capacitor.isNativePlatform()) {
    return DEFAULT_CLOUD_API_URL.replace(/\/+$/, '');
  }
  return '';
}

export function isAndroidNativeApp(): boolean {
  return Capacitor.isNativePlatform();
}
