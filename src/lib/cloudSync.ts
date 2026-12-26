import {
  DEFAULT_LOCAL_ADMIN_VAULT,
  type LocalAdminVault,
} from './adminVault';
import {
  computePortalAccessKey,
  DEFAULT_PORTAL_CONFIG,
  normalizePortalIdentifier,
  resolveCustomerPortalPassword,
  sanitizePortalUrl,
} from './customerPortal';
import type { PortalConfig, PortalProfile } from '../types/netwatch';

const PORTAL_KEY_RE = /^[a-f0-9]{48}$/;
const SAFE_ID_RE = /^[a-zA-Z0-9_-]{1,128}$/;

export function isValidCloudAccessKey(key: unknown): key is string {
  return typeof key === 'string' && PORTAL_KEY_RE.test(key);
}

export function sanitizeCloudCustomerId(seed: string | undefined, fallbackSeed = 'user'): string {
  const cleaned = String(seed || fallbackSeed || 'user')
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .slice(0, 64);
  if (cleaned && SAFE_ID_RE.test(cleaned)) {
    return cleaned;
  }
  const fallback = String(fallbackSeed || 'user')
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .slice(0, 48);
  return fallback ? `cust_${fallback}` : `cust_${Date.now().toString(36)}`;
}

function clampNonNegativeInt(val: unknown): number {
  const n = Number(val);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.round(n);
}

function trimSlice(val: unknown, maxLen: number): string {
  return String(val ?? '').trim().slice(0, maxLen);
}

export interface SanitizedCloudPortalProfile {
  profile: PortalProfile;
  firestoreData: Record<string, unknown>;
}

/**
 * Guarantees a PortalProfile strictly satisfies every field, type, regex, and length
 * constraint in `firestore.rules` (`isValidPortalProfile`) so batch writes never abort.
 */
export function sanitizePortalProfileForCloud(
  raw: PortalProfile,
  config: PortalConfig = DEFAULT_PORTAL_CONFIG,
  updatedAtSentinel?: unknown
): SanitizedCloudPortalProfile | null {
  const umUsername = trimSlice(raw.umUsername || raw.phone || raw.fullName, 80);
  if (!umUsername) return null;

  const phone = trimSlice(raw.phone, 32);
  const fullName = trimSlice(raw.fullName, 120) || umUsername;

  let accessKey = String(raw.accessKey || '').trim().toLowerCase();
  if (!PORTAL_KEY_RE.test(accessKey)) {
    const loginId = normalizePortalIdentifier(phone || umUsername);
    const { password } = resolveCustomerPortalPassword(umUsername, config);
    accessKey = computePortalAccessKey(loginId, password);
  }
  if (!PORTAL_KEY_RE.test(accessKey)) {
    return null;
  }

  const customerId = sanitizeCloudCustomerId(raw.customerId, umUsername);
  const portalUrl = sanitizePortalUrl(raw.portalUrl || config.customerPortalUrl).slice(0, 200);
  const status: PortalProfile['status'] =
    raw.status === 'expired' || raw.status === 'disabled' ? raw.status : 'active';
  const lastSyncedAt = trimSlice(raw.lastSyncedAt || new Date().toISOString(), 64) || new Date().toISOString();

  const normalized: PortalProfile = {
    accessKey,
    customerId,
    phone,
    fullName,
    location: trimSlice(raw.location, 160) || undefined,
    comment: trimSlice(raw.comment, 200) || undefined,
    umUsername,
    umPassword: trimSlice(raw.umPassword, 80),
    portalUrl,
    wispName: trimSlice(raw.wispName || config.wispName, 80) || undefined,
    supportPhone: trimSlice(raw.supportPhone || config.supportPhone, 32) || undefined,
    profile: trimSlice(raw.profile, 80),
    rateLimit: trimSlice(raw.rateLimit, 64),
    price: trimSlice(raw.price, 32) || undefined,
    validity: trimSlice(raw.validity, 48) || undefined,
    endTime: trimSlice(raw.endTime, 64) || undefined,
    downloadUsed: clampNonNegativeInt(raw.downloadUsed),
    uploadUsed: clampNonNegativeInt(raw.uploadUsed),
    transferLimit: clampNonNegativeInt(raw.transferLimit),
    uptimeUsed: trimSlice(raw.uptimeUsed, 64) || '00:00:00',
    uptimeLimit: trimSlice(raw.uptimeLimit, 64) || undefined,
    status,
    online: Boolean(raw.online),
    framedIp: trimSlice(raw.framedIp, 45) || undefined,
    portalPassword: trimSlice(raw.portalPassword, 32) || undefined,
    portalPasswordHint: trimSlice(raw.portalPasswordHint, 32) || undefined,
    previousAccessKey: isValidCloudAccessKey(raw.previousAccessKey) ? raw.previousAccessKey : undefined,
    migratedToKey: isValidCloudAccessKey(raw.migratedToKey) ? raw.migratedToKey : undefined,
    enabled: raw.enabled !== false,
    customerPaused: raw.status === 'disabled' ? Boolean(raw.customerPaused) : false,
    lat:
      typeof raw.lat === 'number' && Number.isFinite(raw.lat) && raw.lat >= -90 && raw.lat <= 90
        ? raw.lat
        : undefined,
    lng:
      typeof raw.lng === 'number' && Number.isFinite(raw.lng) && raw.lng >= -180 && raw.lng <= 180
        ? raw.lng
        : undefined,
    lastSyncedAt,
    updatedAt: raw.updatedAt,
  };

  const firestoreData: Record<string, unknown> = {
    accessKey: normalized.accessKey,
    customerId: normalized.customerId,
    phone: normalized.phone,
    fullName: normalized.fullName,
    umUsername: normalized.umUsername,
    portalUrl: normalized.portalUrl,
    profile: normalized.profile,
    rateLimit: normalized.rateLimit,
    downloadUsed: normalized.downloadUsed,
    uploadUsed: normalized.uploadUsed,
    transferLimit: normalized.transferLimit,
    uptimeUsed: normalized.uptimeUsed,
    status: normalized.status,
    online: normalized.online,
    enabled: normalized.enabled,
    customerPaused: Boolean(normalized.customerPaused),
    lastSyncedAt: normalized.lastSyncedAt,
  };

  if (normalized.location) firestoreData.location = normalized.location;
  if (normalized.comment) firestoreData.comment = normalized.comment;
  if (normalized.wispName) firestoreData.wispName = normalized.wispName;
  if (normalized.supportPhone) firestoreData.supportPhone = normalized.supportPhone;
  if (normalized.price) firestoreData.price = normalized.price;
  if (normalized.validity) firestoreData.validity = normalized.validity;
  if (normalized.endTime) firestoreData.endTime = normalized.endTime;
  if (normalized.uptimeLimit) firestoreData.uptimeLimit = normalized.uptimeLimit;
  if (normalized.framedIp) firestoreData.framedIp = normalized.framedIp;
  if (normalized.portalPassword) firestoreData.portalPassword = normalized.portalPassword;
  if (normalized.portalPasswordHint) firestoreData.portalPasswordHint = normalized.portalPasswordHint;
  if (normalized.previousAccessKey) firestoreData.previousAccessKey = normalized.previousAccessKey;
  if (normalized.migratedToKey) firestoreData.migratedToKey = normalized.migratedToKey;
  if (normalized.lat !== undefined) firestoreData.lat = normalized.lat;
  if (normalized.lng !== undefined) firestoreData.lng = normalized.lng;
  if (updatedAtSentinel !== undefined) firestoreData.updatedAt = updatedAtSentinel;

  return { profile: normalized, firestoreData };
}

const VALID_PROTOCOLS = new Set<LocalAdminVault['mikrotikProtocol']>([
  'api',
  'api-ssl',
  'rest-https',
  'rest-http',
]);

const VALID_UM_VERSIONS = new Set<LocalAdminVault['usermanVersion']>(['auto', 'v7', 'v6']);

/**
 * Serializes LocalAdminVault strictly according to `isValidAdminVault` in `firestore.rules`.
 */
export function sanitizeAdminVaultForCloud(
  vault: LocalAdminVault,
  updatedBy?: string,
  updatedAtSentinel?: unknown
): Record<string, unknown> {
  const mikrotikHost = trimSlice(vault.mikrotikHost, 160) || DEFAULT_LOCAL_ADMIN_VAULT.mikrotikHost;
  const mikrotikPort = Math.min(
    65535,
    Math.max(1, Math.round(Number(vault.mikrotikPort) || DEFAULT_LOCAL_ADMIN_VAULT.mikrotikPort))
  );
  const mikrotikProtocol: LocalAdminVault['mikrotikProtocol'] = VALID_PROTOCOLS.has(
    vault.mikrotikProtocol
  )
    ? vault.mikrotikProtocol
    : 'api';
  const mikrotikUsername =
    trimSlice(vault.mikrotikUsername, 80) || DEFAULT_LOCAL_ADMIN_VAULT.mikrotikUsername;
  const mikrotikPassword = String(vault.mikrotikPassword ?? '').slice(0, 160);
  const usermanUrl = sanitizePortalUrl(
    vault.usermanUrl || `http://${mikrotikHost}/userman`
  ).slice(0, 240);
  const usermanUseSameCreds = Boolean(vault.usermanUseSameCreds);
  const usermanUsername = usermanUseSameCreds
    ? mikrotikUsername
    : trimSlice(vault.usermanUsername, 80) || mikrotikUsername;
  const usermanPassword = usermanUseSameCreds
    ? mikrotikPassword
    : String(vault.usermanPassword ?? '').slice(0, 160);
  const usermanVersion: LocalAdminVault['usermanVersion'] = VALID_UM_VERSIONS.has(
    vault.usermanVersion
  )
    ? vault.usermanVersion
    : 'auto';

  const payload: Record<string, unknown> = {
    setupCompleted: Boolean(vault.setupCompleted),
    mikrotikHost,
    mikrotikPort,
    mikrotikProtocol,
    mikrotikUsername,
    mikrotikPassword,
    usermanUrl,
    usermanUseSameCreds,
    usermanUsername,
    usermanPassword,
    usermanVersion,
    autoConnectOnOpen: vault.autoConnectOnOpen !== false,
  };

  const cleanActor = trimSlice(updatedBy, 160);
  if (cleanActor) payload.updatedBy = cleanActor;
  if (updatedAtSentinel !== undefined) payload.updatedAt = updatedAtSentinel;

  return payload;
}

/**
 * Hydrates LocalAdminVault from a Firestore `/adminVault/main` document.
 */
export function hydrateAdminVaultFromCloud(
  data: Record<string, unknown>,
  savedAtIso?: string
): LocalAdminVault {
  const mikrotikHost =
    trimSlice(data.mikrotikHost, 160) || DEFAULT_LOCAL_ADMIN_VAULT.mikrotikHost;
  const rawProto = String(data.mikrotikProtocol || 'api') as LocalAdminVault['mikrotikProtocol'];
  const mikrotikProtocol: LocalAdminVault['mikrotikProtocol'] = VALID_PROTOCOLS.has(rawProto)
    ? rawProto
    : 'api';
  const mikrotikUsername =
    trimSlice(data.mikrotikUsername, 80) || DEFAULT_LOCAL_ADMIN_VAULT.mikrotikUsername;
  const mikrotikPassword = String(data.mikrotikPassword ?? '').slice(0, 160);
  const usermanUseSameCreds = data.usermanUseSameCreds !== false;
  const rawVer = String(data.usermanVersion || 'auto') as LocalAdminVault['usermanVersion'];
  const usermanVersion: LocalAdminVault['usermanVersion'] = VALID_UM_VERSIONS.has(rawVer)
    ? rawVer
    : 'auto';

  return {
    setupCompleted: Boolean(data.setupCompleted),
    mikrotikHost,
    mikrotikPort: Math.min(65535, Math.max(1, Math.round(Number(data.mikrotikPort) || 8728))),
    mikrotikProtocol,
    mikrotikUsername,
    mikrotikPassword,
    usermanUrl: sanitizePortalUrl(
      String(data.usermanUrl || `http://${mikrotikHost}/userman`)
    ).slice(0, 240),
    usermanUseSameCreds,
    usermanUsername: usermanUseSameCreds
      ? mikrotikUsername
      : trimSlice(data.usermanUsername, 80) || mikrotikUsername,
    usermanPassword: usermanUseSameCreds
      ? mikrotikPassword
      : String(data.usermanPassword ?? '').slice(0, 160),
    usermanVersion,
    autoConnectOnOpen: data.autoConnectOnOpen !== false,
    savedAt: savedAtIso || new Date().toISOString(),
  };
}

/**
 * Determines whether an admin device with existing local data should auto-seed
 * an initially empty Firestore collection rather than overwriting local data with [].
 */
export function shouldAutoSeedEmptyCloud(
  cloudCount: number,
  localCount: number,
  alreadySeededInSession: boolean
): boolean {
  return cloudCount === 0 && localCount > 0 && !alreadySeededInSession;
}

/**
 * Formats Firestore sync errors into clear, actionable Arabic feedback for the admin.
 */
export function formatCloudSyncError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err || '');
  const lower = raw.toLowerCase();
  if (lower.includes('permission-denied') || lower.includes('insufficient permissions')) {
    return 'تم رفض الكتابة على Firebase (تحقق أن حسابك مضاف ضمن المدراء في الإعدادات).';
  }
  if (lower.includes('unavailable') || lower.includes('offline') || lower.includes('network')) {
    return 'لا يوجد اتصال بالإنترنت حالياً — تم الحفظ محلياً ويمكنك الضغط على «رفع كل البيانات إلى Firebase» عند عودة الإنترنت.';
  }
  if (lower.includes('unauthenticated')) {
    return 'انتهت جلسة تسجيل الدخول — أعد تسجيل الدخول بحساب الإدارة للمزامنة مع Firebase.';
  }
  return raw ? `تعذر المزامنة السحابية: ${raw}` : 'تعذر المزامنة مع Firebase حالياً.';
}
