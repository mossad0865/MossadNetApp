import { doc, serverTimestamp, setDoc } from 'firebase/firestore';
import { db, firebaseApp } from './firebase';

const VAPID_STORAGE_KEY = 'mossad_fcm_vapid_key_v1';
const FCM_TOKEN_STORAGE_KEY = 'mossad_fcm_device_token_v1';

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

export interface FcmRegistrationResult {
  ok: boolean;
  token?: string;
  permission: NotificationPermission | 'unsupported';
  message: string;
}

/**
 * Requests browser Notification permission, registers `/firebase-messaging-sw.js`,
 * retrieves a real Firebase Cloud Messaging device token (when VAPID key is configured),
 * and persists it under `/fcmTokens/{docId}` for admin push alerts.
 */
export async function registerAdminFcmPush(opts: {
  uid: string;
  vapidKey?: string;
  platform: 'web' | 'android' | 'desktop';
  isDemo?: boolean;
}): Promise<FcmRegistrationResult> {
  if (typeof window === 'undefined' || !('Notification' in window)) {
    return {
      ok: false,
      permission: 'unsupported',
      message: 'المتصفح أو الجهاز الحالي لا يدعم إشعارات الويب (Web Push).',
    };
  }

  const permission = await Notification.requestPermission();
  if (permission !== 'granted') {
    return {
      ok: false,
      permission,
      message: 'تم رفض إذن الإشعارات — فعّل الإشعارات من إعدادات المتصفح أو الهاتف أولاً.',
    };
  }

  const cleanVapid = (opts.vapidKey || loadSavedVapidKey()).trim();
  if (cleanVapid) saveVapidKey(cleanVapid);

  if (opts.isDemo) {
    const demoToken = `demo_fcm_${opts.uid}_${Date.now().toString(36)}`;
    window.localStorage.setItem(FCM_TOKEN_STORAGE_KEY, demoToken);
    return {
      ok: true,
      token: demoToken,
      permission,
      message: 'تم تفعيل إشعارات الدفع (وضع تجريبي) بنجاح.',
    };
  }

  try {
    const messagingMod = await import('firebase/messaging');
    const supported = await messagingMod.isSupported();
    if (!supported) {
      return {
        ok: true,
        permission,
        message: 'تم تفعيل الإشعارات المحلية (المتصفح لا يدعم FCM Push في الخلفية).',
      };
    }

    let swReg: ServiceWorkerRegistration | undefined;
    if ('serviceWorker' in navigator) {
      swReg = await navigator.serviceWorker.register('/firebase-messaging-sw.js');
    }

    const messaging = messagingMod.getMessaging(firebaseApp);
    const token = await messagingMod.getToken(messaging, {
      vapidKey: cleanVapid || undefined,
      serviceWorkerRegistration: swReg,
    });

    if (!token) {
      return {
        ok: false,
        permission,
        message: 'تعذر الحصول على رمز FCM — تأكد من إدخال مفتاح VAPID (Web Push Certificate) من Firebase Console.',
      };
    }

    window.localStorage.setItem(FCM_TOKEN_STORAGE_KEY, token);
    const tokenDocId = `${opts.uid}_${opts.platform}`.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 120);
    await setDoc(doc(db, 'fcmTokens', tokenDocId), {
      uid: opts.uid,
      token: token.slice(0, 512),
      platform: opts.platform,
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
      ok: false,
      permission,
      message: `تم منح إذن الإشعارات، لكن تعذر استخراج FCM Token: ${msg}`,
    };
  }
}

export function showLocalTestNotification(title: string, body: string): boolean {
  if (typeof window === 'undefined' || !('Notification' in window)) return false;
  if (Notification.permission !== 'granted') return false;
  try {
    new Notification(title, {
      body,
      icon: '/pwa-192x192.png',
      dir: 'rtl',
      lang: 'ar',
    });
    return true;
  } catch {
    return false;
  }
}
