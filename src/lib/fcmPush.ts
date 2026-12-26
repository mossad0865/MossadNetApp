import { doc, serverTimestamp, setDoc } from 'firebase/firestore';
import { db, firebaseApp } from './firebase';
import {
  isNativeAndroidNetworkAvailable,
  nativeGetNotificationPermission,
  nativeRequestNotificationPermission,
  nativeShowLocalNotification,
} from './nativeBridge';
import type { NotificationSeverity } from './notificationEngine';

const VAPID_STORAGE_KEY = 'mossad_fcm_vapid_key_v1';
const FCM_TOKEN_STORAGE_KEY = 'mossad_fcm_device_token_v1';

export type NotificationPlatform = 'web' | 'android' | 'desktop';
export type UnifiedNotificationPermission = NotificationPermission | 'unsupported';

export function detectNotificationPlatform(): NotificationPlatform {
  if (isNativeAndroidNetworkAvailable()) return 'android';
  if (
    typeof window !== 'undefined' &&
    Boolean((window as unknown as { mossadDesktop?: { isDesktop?: boolean } }).mossadDesktop?.isDesktop)
  ) {
    return 'desktop';
  }
  return 'web';
}

export function loadSavedVapidKey(): string {
  try {
    if (typeof window === 'undefined') return '';
    return window.localStorage.getItem(VAPID_STORAGE_KEY) || '';
  } catch {
    return '';
  }
}

export function saveVapidKey(key: string): void {
  try {
    if (typeof window === 'undefined') return;
    window.localStorage.setItem(VAPID_STORAGE_KEY, key.trim());
  } catch {
    // ignore
  }
}

export function loadSavedFcmToken(): string {
  try {
    if (typeof window === 'undefined') return '';
    return window.localStorage.getItem(FCM_TOKEN_STORAGE_KEY) || '';
  } catch {
    return '';
  }
}

export async function getUnifiedNotificationPermission(): Promise<UnifiedNotificationPermission> {
  if (isNativeAndroidNetworkAvailable()) {
    const res = await nativeGetNotificationPermission();
    if (res) return res.granted ? 'granted' : res.denied ? 'denied' : 'default';
  }
  if (typeof window === 'undefined' || !('Notification' in window)) {
    return 'unsupported';
  }
  return Notification.permission;
}

export async function requestUnifiedNotificationPermission(): Promise<UnifiedNotificationPermission> {
  if (isNativeAndroidNetworkAvailable()) {
    const res = await nativeRequestNotificationPermission();
    if (res) return res.granted ? 'granted' : 'denied';
  }
  if (typeof window === 'undefined' || !('Notification' in window)) {
    return 'unsupported';
  }
  try {
    return await Notification.requestPermission();
  } catch {
    return Notification.permission;
  }
}

export interface FcmRegistrationResult {
  ok: boolean;
  token?: string;
  permission: UnifiedNotificationPermission;
  message: string;
}

/**
 * Requests OS/browser Notification permission, registers `/firebase-messaging-sw.js`,
 * retrieves a real Firebase Cloud Messaging device token (when VAPID key is configured),
 * and persists it under `/fcmTokens/{docId}` for admin push alerts.
 */
export async function registerAdminFcmPush(opts: {
  uid: string;
  vapidKey?: string;
  platform?: NotificationPlatform;
}): Promise<FcmRegistrationResult> {
  const platform = opts.platform || detectNotificationPlatform();
  const permission = await requestUnifiedNotificationPermission();

  if (permission === 'unsupported') {
    return {
      ok: false,
      permission: 'unsupported',
      message: 'المتصفح أو الجهاز الحالي لا يدعم إشعارات النظام.',
    };
  }

  if (permission !== 'granted') {
    return {
      ok: false,
      permission,
      message: 'تم رفض إذن الإشعارات — فعّل الإشعارات من إعدادات المتصفح أو الهاتف أولاً.',
    };
  }

  const cleanVapid = (opts.vapidKey || loadSavedVapidKey()).trim();
  if (cleanVapid) saveVapidKey(cleanVapid);

  if (platform === 'android') {
    return {
      ok: true,
      permission,
      message: 'تم تفعيل إشعارات الأندرويد الفورية (تنبيهات النظام + الصوت والاهتزاز) بنجاح.',
    };
  }

  try {
    const messagingMod = await import('firebase/messaging');
    const supported = await messagingMod.isSupported();
    if (!supported) {
      return {
        ok: true,
        permission,
        message: 'تم تفعيل إشعارات الجهاز المحلية (المتصفح لا يدعم FCM Push في الخلفية).',
      };
    }

    let swReg: ServiceWorkerRegistration | undefined;
    if ('serviceWorker' in navigator) {
      swReg = await navigator.serviceWorker.register('/firebase-messaging-sw.js');
    }

    if (!cleanVapid) {
      return {
        ok: true,
        permission,
        message:
          'تم تفعيل إشعارات الجهاز الفورية بنجاح! (أدخل مفتاح VAPID الاختياري إذا كنت ترغب في إشعارات الخلفية عند إغلاق المتصفح).',
      };
    }

    const messaging = messagingMod.getMessaging(firebaseApp);
    const token = await messagingMod.getToken(messaging, {
      vapidKey: cleanVapid,
      serviceWorkerRegistration: swReg,
    });

    if (!token) {
      return {
        ok: false,
        permission,
        message:
          'تم منح إذن الإشعارات، لكن تعذر الحصول على رمز FCM — تأكد من صحة مفتاح VAPID من Firebase Console.',
      };
    }

    try {
      window.localStorage.setItem(FCM_TOKEN_STORAGE_KEY, token);
    } catch {
      // ignore
    }
    const tokenDocId = `${opts.uid}_${platform}`.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 120);
    await setDoc(doc(db, 'fcmTokens', tokenDocId), {
      uid: opts.uid,
      token: token.slice(0, 512),
      platform,
      updatedAt: serverTimestamp(),
    });

    return {
      ok: true,
      token,
      permission,
      message: 'تم تسجيل جهازك لاستقبال إشعارات Push الفورية (FCM) بنجاح.',
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      ok: true,
      permission,
      message: `تم تفعيل إشعارات الجهاز المحلية بنجاح (ملاحظة FCM: ${msg})`,
    };
  }
}

export interface ForegroundPushPayload {
  title: string;
  body: string;
  data?: Record<string, string>;
}

/**
 * Subscribes to foreground Firebase Cloud Messaging messages (`onMessage`)
 * safely when running on a supported web browser.
 */
export function subscribeForegroundFcmMessages(
  onPush: (payload: ForegroundPushPayload) => void
): () => void {
  if (typeof window === 'undefined' || isNativeAndroidNetworkAvailable()) {
    return () => {};
  }
  let active = true;
  let unsubscribeFn: (() => void) | null = null;

  void (async () => {
    try {
      const messagingMod = await import('firebase/messaging');
      const supported = await messagingMod.isSupported();
      if (!supported || !active) return;
      const messaging = messagingMod.getMessaging(firebaseApp);
      unsubscribeFn = messagingMod.onMessage(messaging, (msg) => {
        if (!active) return;
        const title = msg.notification?.title || msg.data?.title || 'إشعار جديد — Mossad Net';
        const body = msg.notification?.body || msg.data?.body || '';
        onPush({
          title,
          body,
          data: msg.data,
        });
      });
    } catch {
      // FCM messaging unavailable in this browser/context — local real-time notifications still work
    }
  })();

  return () => {
    active = false;
    if (unsubscribeFn) {
      try {
        unsubscribeFn();
      } catch {
        // ignore
      }
    }
  };
}

/**
 * Dispatches a real OS notification across all platforms:
 * 1) Native Android Capacitor APK (high-priority heads-up channel)
 * 2) Windows Electron Desktop IPC (supports tray balloon fallback)
 * 3) PWA / Android Chrome ServiceWorkerRegistration.showNotification()
 * 4) Standard Browser Notification API
 */
export async function dispatchSystemNotification(opts: {
  title: string;
  body: string;
  tag?: string;
  severity?: NotificationSeverity;
  data?: Record<string, unknown>;
}): Promise<boolean> {
  if (typeof window === 'undefined') return false;

  // 1. Native Android APK
  if (isNativeAndroidNetworkAvailable()) {
    const ok = await nativeShowLocalNotification({
      title: opts.title,
      body: opts.body,
      tag: opts.tag,
      severity: opts.severity || 'info',
    });
    if (ok) return true;
  }

  // 2. Windows Electron Desktop bridge
  const desktopApi = (
    window as unknown as {
      mossadDesktop?: {
        showNotification?: (payload: {
          title: string;
          body: string;
          severity?: string;
        }) => Promise<{ ok?: boolean }>;
      };
    }
  ).mossadDesktop;
  if (desktopApi?.showNotification) {
    try {
      const res = await desktopApi.showNotification({
        title: opts.title,
        body: opts.body,
        severity: opts.severity || 'info',
      });
      if (res?.ok) return true;
    } catch {
      // fallback to standard web Notification below
    }
  }

  if (!('Notification' in window) || Notification.permission !== 'granted') {
    return false;
  }

  const notifOptions: NotificationOptions = {
    body: opts.body,
    icon: '/pwa-192x192.png',
    badge: '/pwa-192x192.png',
    dir: 'rtl',
    lang: 'ar',
    tag: opts.tag || `mossad-${Date.now()}`,
    data: opts.data || {},
  };

  // 3. Service Worker notification (required on Android Chrome / mobile PWAs where `new Notification` throws)
  if ('serviceWorker' in navigator) {
    try {
      const reg = await navigator.serviceWorker.getRegistration();
      if (reg && typeof reg.showNotification === 'function') {
        await reg.showNotification(opts.title, notifOptions);
        return true;
      }
    } catch {
      // fallback to direct constructor below
    }
  }

  // 4. Direct Web Notification API
  try {
    new Notification(opts.title, notifOptions);
    return true;
  } catch {
    return false;
  }
}

let sharedAudioCtx: AudioContext | null = null;

/**
 * Plays a gentle, zero-asset synthesized notification chime using Web Audio API.
 * Gracefully no-ops if AudioContext is unavailable or blocked by autoplay policy.
 */
export function playNotificationChime(severity: NotificationSeverity = 'info'): void {
  if (typeof window === 'undefined') return;
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    if (!sharedAudioCtx) {
      sharedAudioCtx = new AudioCtx();
    }
    if (sharedAudioCtx.state === 'suspended') {
      void sharedAudioCtx.resume().catch(() => {});
    }

    const now = sharedAudioCtx.currentTime;
    const notes: Array<{ freq: number; start: number; dur: number; gain: number }> =
      severity === 'critical'
        ? [
            { freq: 880, start: 0, dur: 0.13, gain: 0.12 },
            { freq: 660, start: 0.15, dur: 0.13, gain: 0.12 },
            { freq: 880, start: 0.3, dur: 0.18, gain: 0.12 },
          ]
        : severity === 'warning'
          ? [
              { freq: 740, start: 0, dur: 0.14, gain: 0.1 },
              { freq: 587.33, start: 0.16, dur: 0.18, gain: 0.1 },
            ]
          : severity === 'success'
            ? [
                { freq: 587.33, start: 0, dur: 0.11, gain: 0.09 },
                { freq: 880, start: 0.12, dur: 0.18, gain: 0.09 },
              ]
            : [
                { freq: 659.25, start: 0, dur: 0.12, gain: 0.08 },
                { freq: 783.99, start: 0.13, dur: 0.15, gain: 0.08 },
              ];

    for (const n of notes) {
      const osc = sharedAudioCtx.createOscillator();
      const gainNode = sharedAudioCtx.createGain();
      osc.type = severity === 'critical' ? 'triangle' : 'sine';
      osc.frequency.setValueAtTime(n.freq, now + n.start);
      gainNode.gain.setValueAtTime(0.001, now + n.start);
      gainNode.gain.exponentialRampToValueAtTime(n.gain, now + n.start + 0.02);
      gainNode.gain.exponentialRampToValueAtTime(0.001, now + n.start + n.dur);
      osc.connect(gainNode);
      gainNode.connect(sharedAudioCtx.destination);
      osc.start(now + n.start);
      osc.stop(now + n.start + n.dur + 0.02);
    }
  } catch {
    // Autoplay or AudioContext unavailable — silent fallback
  }
}

export function triggerNotificationVibration(severity: NotificationSeverity = 'info'): void {
  if (typeof navigator === 'undefined' || typeof navigator.vibrate !== 'function') return;
  try {
    if (severity === 'critical') {
      navigator.vibrate([180, 90, 180, 90, 220]);
    } else if (severity === 'warning') {
      navigator.vibrate([140, 70, 140]);
    } else {
      navigator.vibrate(100);
    }
  } catch {
    // ignore unsupported vibration API
  }
}
