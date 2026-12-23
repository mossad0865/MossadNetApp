import { DEFAULT_LOCAL_ADMIN_VAULT, type LocalAdminVault } from './adminVault';
import { sanitizePortalUrl } from './customerPortal';
import type { RouterProfile } from '../types/netwatch';

const ROUTER_CREDS_STORAGE_KEY = 'mossad_router_local_creds_v1';
const ACTIVE_ROUTER_ID_KEY = 'mossad_active_router_id_v1';

export interface LocalRouterSecrets {
  mikrotikPassword: string;
  usermanPassword: string;
  usermanUseSameCreds: boolean;
  usermanUsername: string;
}

export function loadLocalRouterSecretsMap(): Record<string, LocalRouterSecrets> {
  try {
    if (typeof window === 'undefined') return {};
    const raw = window.localStorage.getItem(ROUTER_CREDS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, LocalRouterSecrets>) : {};
  } catch {
    return {};
  }
}

export function saveLocalRouterSecrets(routerId: string, secrets: LocalRouterSecrets): void {
  try {
    if (typeof window === 'undefined' || !routerId) return;
    const all = loadLocalRouterSecretsMap();
    all[routerId] = secrets;
    window.localStorage.setItem(ROUTER_CREDS_STORAGE_KEY, JSON.stringify(all));
  } catch {
    // ignore quota errors
  }
}

export function deleteLocalRouterSecrets(routerId: string): void {
  try {
    if (typeof window === 'undefined' || !routerId) return;
    const all = loadLocalRouterSecretsMap();
    delete all[routerId];
    window.localStorage.setItem(ROUTER_CREDS_STORAGE_KEY, JSON.stringify(all));
  } catch {
    // ignore
  }
}

export function loadActiveRouterId(): string {
  try {
    if (typeof window === 'undefined') return '';
    return window.localStorage.getItem(ACTIVE_ROUTER_ID_KEY) || '';
  } catch {
    return '';
  }
}

export function saveActiveRouterId(routerId: string): void {
  try {
    if (typeof window === 'undefined') return;
    window.localStorage.setItem(ACTIVE_ROUTER_ID_KEY, routerId);
  } catch {
    // ignore
  }
}

/**
 * Strips any secret fields before writing a RouterProfile to Firestore `routerProfiles/{id}`.
 */
export function sanitizeRouterProfileForCloud(
  profile: RouterProfile,
  updatedAtSentinel?: unknown
): Record<string, unknown> {
  const host = (profile.host || '10.10.10.1').trim().slice(0, 160) || '10.10.10.1';
  const payload: Record<string, unknown> = {
    name: (profile.name || host).trim().slice(0, 80) || host,
    host,
    port: Math.min(65535, Math.max(1, Math.round(Number(profile.port) || 8728))),
    protocol:
      profile.protocol === 'api-ssl' ||
      profile.protocol === 'rest-https' ||
      profile.protocol === 'rest-http'
        ? profile.protocol
        : 'api',
    username: (profile.username || 'admin').trim().slice(0, 80) || 'admin',
    usermanUrl: sanitizePortalUrl(profile.usermanUrl || `http://${host}/userman`).slice(0, 240),
    usermanVersion:
      profile.usermanVersion === 'v7' || profile.usermanVersion === 'v6'
        ? profile.usermanVersion
        : 'auto',
    isDefault: Boolean(profile.isDefault),
    enabled: profile.enabled !== false,
  };
  if (profile.site?.trim()) payload.site = profile.site.trim().slice(0, 80);
  if (profile.notes?.trim()) payload.notes = profile.notes.trim().slice(0, 200);
  if (updatedAtSentinel !== undefined) payload.updatedAt = updatedAtSentinel;
  return payload;
}

/**
 * Converts a selected RouterProfile + local device secrets into a LocalAdminVault
 * so switching active routers immediately updates MikroTik Explorer, User Manager, and Auto-Sync.
 */
export function routerProfileToAdminVault(
  profile: RouterProfile,
  secrets?: Partial<LocalRouterSecrets>,
  fallbackVault: LocalAdminVault = DEFAULT_LOCAL_ADMIN_VAULT
): LocalAdminVault {
  const useSame = secrets?.usermanUseSameCreds ?? true;
  const mkPass = secrets?.mikrotikPassword ?? fallbackVault.mikrotikPassword ?? '';
  return {
    setupCompleted: true,
    mikrotikHost: profile.host,
    mikrotikPort: profile.port,
    mikrotikProtocol: profile.protocol,
    mikrotikUsername: profile.username,
    mikrotikPassword: mkPass,
    usermanUrl: profile.usermanUrl,
    usermanUseSameCreds: useSame,
    usermanUsername: useSame ? profile.username : secrets?.usermanUsername || profile.username,
    usermanPassword: useSame ? mkPass : secrets?.usermanPassword ?? mkPass,
    usermanVersion: profile.usermanVersion,
    autoConnectOnOpen: fallbackVault.autoConnectOnOpen,
    savedAt: new Date().toISOString(),
  };
}
