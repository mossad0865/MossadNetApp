import { isNativeAndroidNetworkAvailable, MousaadNetwork } from './nativeBridge';

export type SavedLoginTab = 'customer' | 'admin';

export interface SavedAuthState {
  lastTab: SavedLoginTab;
  admin: {
    email: string;
    password: string;
    remember: boolean;
    autoLogin: boolean;
  };
  customer: {
    identifier: string;
    password: string;
    remember: boolean;
    autoLogin: boolean;
  };
}

export const SAVED_AUTH_LOCAL_KEY = 'mossad_saved_auth_v1';
const NATIVE_AUTH_PREF_KEY = 'saved_auth_v1';

export const EMPTY_SAVED_AUTH_STATE: SavedAuthState = {
  lastTab: 'customer',
  admin: {
    email: '',
    password: '',
    remember: true,
    autoLogin: false,
  },
  customer: {
    identifier: '',
    password: '',
    remember: true,
    autoLogin: false,
  },
};

export function sanitizeSavedAuthState(raw: unknown): SavedAuthState {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const adminRaw =
    obj.admin && typeof obj.admin === 'object' ? (obj.admin as Record<string, unknown>) : {};
  const custRaw =
    obj.customer && typeof obj.customer === 'object'
      ? (obj.customer as Record<string, unknown>)
      : {};

  const lastTab: SavedLoginTab = obj.lastTab === 'admin' ? 'admin' : 'customer';

  const adminEmail = typeof adminRaw.email === 'string' ? adminRaw.email.trim().slice(0, 160) : '';
  const adminPass = typeof adminRaw.password === 'string' ? adminRaw.password.slice(0, 160) : '';
  const adminRemember = typeof adminRaw.remember === 'boolean' ? adminRaw.remember : true;
  const adminAutoLogin =
    Boolean(adminRaw.autoLogin) && adminRemember && Boolean(adminEmail) && Boolean(adminPass);

  const custId =
    typeof custRaw.identifier === 'string' ? custRaw.identifier.trim().slice(0, 120) : '';
  const custPass = typeof custRaw.password === 'string' ? custRaw.password.slice(0, 120) : '';
  const custRemember = typeof custRaw.remember === 'boolean' ? custRaw.remember : true;
  const custAutoLogin =
    Boolean(custRaw.autoLogin) && custRemember && Boolean(custId) && Boolean(custPass);

  return {
    lastTab,
    admin: {
      email: adminEmail,
      password: adminRemember ? adminPass : '',
      remember: adminRemember,
      autoLogin: adminAutoLogin,
    },
    customer: {
      identifier: custId,
      password: custRemember ? custPass : '',
      remember: custRemember,
      autoLogin: custAutoLogin,
    },
  };
}

/**
 * Updates saved auth state when user explicitly signs out:
 * disables automatic re-login and wipes stored passwords while preserving
 * the email/phone hint so signing back in is fast and never loops.
 */
export function applyExplicitLogoutToSavedAuth(prev: SavedAuthState): SavedAuthState {
  return {
    lastTab: prev.lastTab,
    admin: {
      email: prev.admin.email,
      password: '',
      remember: prev.admin.remember,
      autoLogin: false,
    },
    customer: {
      identifier: prev.customer.identifier,
      password: '',
      remember: prev.customer.remember,
      autoLogin: false,
    },
  };
}

/**
 * Strips all plaintext passwords and disables auto-login before writing non-secret
 * UI hints to browser `localStorage` (prevents plaintext credential exposure on Web/Desktop/Android).
 * Full auto-login credentials are ONLY persisted in OS-encrypted native storage
 * (Windows DPAPI or Android Keystore AES-GCM).
 */
export function stripPasswordsForLocalStorage(state: SavedAuthState): SavedAuthState {
  const clean = sanitizeSavedAuthState(state);
  return {
    lastTab: clean.lastTab,
    admin: {
      email: clean.admin.email,
      password: '',
      remember: clean.admin.remember,
      autoLogin: false,
    },
    customer: {
      identifier: clean.customer.identifier,
      password: '',
      remember: clean.customer.remember,
      autoLogin: false,
    },
  };
}

/**
 * Loads remembered login hints synchronously from localStorage (non-secret prefill only).
 */
export function loadSavedAuthSync(): SavedAuthState {
  if (typeof window === 'undefined' || !window.localStorage) {
    return sanitizeSavedAuthState(null);
  }
  try {
    const raw = window.localStorage.getItem(SAVED_AUTH_LOCAL_KEY);
    if (!raw) return sanitizeSavedAuthState(null);
    return stripPasswordsForLocalStorage(sanitizeSavedAuthState(JSON.parse(raw)));
  } catch {
    return sanitizeSavedAuthState(null);
  }
}

/**
 * Loads remembered login state from the strongest encrypted store on the current device:
 * 1) Windows Desktop EXE: DPAPI-encrypted `%APPDATA%\Mossad Net\saved-auth.dat`
 * 2) Android Native APK: Android Keystore AES-GCM encrypted `SharedPreferences`
 * 3) Web / fallback: non-secret hints only from `localStorage` (Firebase Auth persists its own session in IndexedDB)
 */
export async function loadSavedAuth(): Promise<SavedAuthState> {
  // 1) Windows Desktop Electron (DPAPI encrypted)
  if (typeof window !== 'undefined' && window.mossadDesktop?.getSavedAuth) {
    try {
      const fromDisk = await window.mossadDesktop.getSavedAuth();
      if (fromDisk && typeof fromDisk === 'object') {
        const clean = sanitizeSavedAuthState(fromDisk);
        try {
          window.localStorage.setItem(
            SAVED_AUTH_LOCAL_KEY,
            JSON.stringify(stripPasswordsForLocalStorage(clean))
          );
        } catch {
          // ignore
        }
        return clean;
      }
    } catch {
      // fall through
    }
  }

  // 2) Android Native Encrypted SharedPreferences
  if (isNativeAndroidNetworkAvailable() && typeof MousaadNetwork.getAuthStorage === 'function') {
    try {
      const res = await MousaadNetwork.getAuthStorage({ key: NATIVE_AUTH_PREF_KEY });
      if (res && typeof res.value === 'string' && res.value.trim()) {
        const clean = sanitizeSavedAuthState(JSON.parse(res.value));
        try {
          window.localStorage.setItem(
            SAVED_AUTH_LOCAL_KEY,
            JSON.stringify(stripPasswordsForLocalStorage(clean))
          );
        } catch {
          // ignore
        }
        return clean;
      }
    } catch {
      // fall through
    }
  }

  // 3) LocalStorage fallback (non-secret hints only)
  return loadSavedAuthSync();
}

/**
 * Saves remembered login state safely:
 * - Only non-secret email/phone hints are written to browser `localStorage` (passwords stripped).
 * - Full credentials (when remember=true) are stored ONLY in OS-encrypted native storage
 *   (Windows DPAPI on PC, Android Keystore AES-GCM on phone).
 */
export async function persistSavedAuth(next: SavedAuthState): Promise<SavedAuthState> {
  const clean = sanitizeSavedAuthState(next);
  const localHints = stripPasswordsForLocalStorage(clean);

  if (typeof window !== 'undefined' && window.localStorage) {
    try {
      window.localStorage.setItem(SAVED_AUTH_LOCAL_KEY, JSON.stringify(localHints));
    } catch {
      // ignore quota errors
    }
  }

  if (typeof window !== 'undefined' && window.mossadDesktop?.saveAuth) {
    try {
      await window.mossadDesktop.saveAuth(clean);
    } catch {
      // ignore IPC failure
    }
  }

  if (isNativeAndroidNetworkAvailable() && typeof MousaadNetwork.setAuthStorage === 'function') {
    try {
      await MousaadNetwork.setAuthStorage({
        key: NATIVE_AUTH_PREF_KEY,
        value: JSON.stringify(clean),
      });
    } catch {
      // ignore native failure
    }
  }

  return clean;
}
