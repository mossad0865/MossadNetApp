import type { PortalProfile } from '../types/netwatch';
import { planPortalBatchSync } from './dedup';

export type AutoSyncIntervalMinutes = 15 | 30;

export interface AutoSyncPreferences {
  enabled: boolean;
  intervalMinutes: AutoSyncIntervalMinutes;
  instantRefreshEnabled: boolean;
}

export type AutoSyncStatusKind =
  | 'idle'
  | 'syncing'
  | 'lan_unreachable'
  | 'unconfigured'
  | 'error';

export interface AutoSyncRuntimeStatus {
  status: AutoSyncStatusKind;
  lastSyncAt: string | null;
  lastChangedCount: number;
  lastTotalCount: number;
  lastUnchangedCount: number;
  instantRepliesCount: number;
  nextSyncAt: string | null;
  consecutiveFailures: number;
  message: string | null;
}

export interface PortalDeltaPlan {
  merged: PortalProfile[];
  deltaUpsert: PortalProfile[];
  toDeleteAccessKeys: string[];
  addedCount: number;
  changedCount: number;
  unchangedCount: number;
  totalIncoming: number;
}

export const AUTO_SYNC_PREF_STORAGE_KEY = 'mossad_auto_sync_pref_v1';

export const DEFAULT_AUTO_SYNC_PREFS: AutoSyncPreferences = {
  enabled: true,
  intervalMinutes: 15,
  instantRefreshEnabled: true,
};

export const INITIAL_AUTO_SYNC_STATUS: AutoSyncRuntimeStatus = {
  status: 'idle',
  lastSyncAt: null,
  lastChangedCount: 0,
  lastTotalCount: 0,
  lastUnchangedCount: 0,
  instantRepliesCount: 0,
  nextSyncAt: null,
  consecutiveFailures: 0,
  message: null,
};

export function sanitizeAutoSyncPreferences(
  raw: Partial<AutoSyncPreferences> | null | undefined
): AutoSyncPreferences {
  const interval: AutoSyncIntervalMinutes = raw?.intervalMinutes === 30 ? 30 : 15;
  return {
    enabled: typeof raw?.enabled === 'boolean' ? raw.enabled : DEFAULT_AUTO_SYNC_PREFS.enabled,
    intervalMinutes: interval,
    instantRefreshEnabled:
      typeof raw?.instantRefreshEnabled === 'boolean'
        ? raw.instantRefreshEnabled
        : DEFAULT_AUTO_SYNC_PREFS.instantRefreshEnabled,
  };
}

export function loadAutoSyncPreferences(): AutoSyncPreferences {
  if (typeof window === 'undefined' || !window.localStorage) {
    return { ...DEFAULT_AUTO_SYNC_PREFS };
  }
  try {
    const raw = window.localStorage.getItem(AUTO_SYNC_PREF_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_AUTO_SYNC_PREFS };
    return sanitizeAutoSyncPreferences(JSON.parse(raw) as Partial<AutoSyncPreferences>);
  } catch {
    return { ...DEFAULT_AUTO_SYNC_PREFS };
  }
}

export function saveAutoSyncPreferences(
  next: Partial<AutoSyncPreferences>
): AutoSyncPreferences {
  const clean = sanitizeAutoSyncPreferences(next);
  if (typeof window !== 'undefined' && window.localStorage) {
    try {
      window.localStorage.setItem(AUTO_SYNC_PREF_STORAGE_KEY, JSON.stringify(clean));
    } catch {
      // Ignore storage quota errors
    }
  }
  return clean;
}

function normStr(v: string | undefined | null): string {
  return (v ?? '').trim();
}

function normNum(v: number | undefined | null): number {
  const n = Number(v ?? 0);
  return Number.isFinite(n) ? Math.max(0, Math.round(n)) : 0;
}

/**
 * Determines whether a subscriber's operational data actually changed compared to the
 * currently stored Firestore snapshot. Ignores ephemeral sync timestamps (`lastSyncedAt`, `updatedAt`)
 * so unchanged subscribers incur ZERO Firestore write operations.
 */
export function hasPortalProfileChanged(
  prev: PortalProfile | undefined,
  next: PortalProfile
): boolean {
  if (!prev) return true;
  if (prev.accessKey !== next.accessKey) return true;
  if (normStr(prev.umUsername).toLowerCase() !== normStr(next.umUsername).toLowerCase()) return true;
  if (normStr(prev.umPassword) !== normStr(next.umPassword)) return true;
  if (normStr(prev.fullName) !== normStr(next.fullName)) return true;
  if (normStr(prev.phone) !== normStr(next.phone)) return true;
  if (normStr(prev.location) !== normStr(next.location)) return true;
  if (normStr(prev.comment) !== normStr(next.comment)) return true;
  if (normStr(prev.profile) !== normStr(next.profile)) return true;
  if (normStr(prev.rateLimit) !== normStr(next.rateLimit)) return true;
  if (normStr(prev.price) !== normStr(next.price)) return true;
  if (normStr(prev.validity) !== normStr(next.validity)) return true;
  if (normStr(prev.endTime) !== normStr(next.endTime)) return true;
  if (normStr(prev.uptimeUsed) !== normStr(next.uptimeUsed)) return true;
  if (normStr(prev.uptimeLimit) !== normStr(next.uptimeLimit)) return true;
  if (normStr(prev.framedIp) !== normStr(next.framedIp)) return true;
  if (normStr(prev.portalUrl) !== normStr(next.portalUrl)) return true;
  if (normStr(prev.wispName) !== normStr(next.wispName)) return true;
  if (normStr(prev.supportPhone) !== normStr(next.supportPhone)) return true;
  if (normStr(prev.portalPassword) !== normStr(next.portalPassword)) return true;
  if (normStr(prev.portalPasswordHint) !== normStr(next.portalPasswordHint)) return true;
  if (prev.status !== next.status) return true;
  if (Boolean(prev.online) !== Boolean(next.online)) return true;
  if (Boolean(prev.enabled) !== Boolean(next.enabled)) return true;
  if (Boolean(prev.customerPaused) !== Boolean(next.customerPaused)) return true;
  if (normNum(prev.downloadUsed) !== normNum(next.downloadUsed)) return true;
  if (normNum(prev.uploadUsed) !== normNum(next.uploadUsed)) return true;
  if (normNum(prev.transferLimit) !== normNum(next.transferLimit)) return true;
  return false;
}

/**
 * Computes a quota-safe delta sync plan:
 * - Deduplicates & matches subscribers canonically via `planPortalBatchSync`.
 * - Filters `toUpsert` to ONLY newly added or actually changed subscribers (`deltaUpsert`).
 * - Preserves original `lastSyncedAt` on unchanged subscribers in `merged` so UI stays truthful.
 */
export function computePortalProfileDelta(
  existing: PortalProfile[],
  incoming: PortalProfile[]
): PortalDeltaPlan {
  const basePlan = planPortalBatchSync(existing, incoming);
  const existingByKey = new Map<string, PortalProfile>();
  for (const item of existing) {
    if (item && item.accessKey) {
      existingByKey.set(item.accessKey, item);
    }
  }

  const deltaUpsert: PortalProfile[] = [];
  const deltaKeySet = new Set<string>();
  let addedCount = 0;
  let changedCount = 0;
  let unchangedCount = 0;

  for (const candidate of basePlan.toUpsert) {
    const prev = existingByKey.get(candidate.accessKey);
    if (!prev) {
      addedCount += 1;
      deltaUpsert.push(candidate);
      deltaKeySet.add(candidate.accessKey);
    } else if (hasPortalProfileChanged(prev, candidate)) {
      changedCount += 1;
      deltaUpsert.push(candidate);
      deltaKeySet.add(candidate.accessKey);
    } else {
      unchangedCount += 1;
    }
  }

  // Keep existing objects for unchanged records so their lastSyncedAt isn't falsely bumped
  const merged = basePlan.merged.map((item) => {
    if (deltaKeySet.has(item.accessKey)) return item;
    return existingByKey.get(item.accessKey) ?? item;
  });

  return {
    merged,
    deltaUpsert,
    toDeleteAccessKeys: basePlan.toDeleteAccessKeys,
    addedCount,
    changedCount,
    unchangedCount,
    totalIncoming: basePlan.toUpsert.length,
  };
}

/**
 * Calculates delay in ms until the next automatic sync cycle.
 * Uses gentle capped backoff (max 60 min) when the router LAN is repeatedly unreachable
 * so mobile battery isn't wasted when the admin leaves the office Wi-Fi.
 */
export function computeNextAutoSyncDelayMs(
  intervalMinutes: AutoSyncIntervalMinutes,
  consecutiveFailures: number
): number {
  const baseMinutes = intervalMinutes === 30 ? 30 : 15;
  const failures = Math.max(0, Math.floor(consecutiveFailures));
  if (failures <= 1) {
    return baseMinutes * 60_000;
  }
  const backedOffMinutes = Math.min(60, baseMinutes * 2);
  return backedOffMinutes * 60_000;
}

/**
 * Determines whether this admin device should claim and fulfill a customer refresh request.
 * Prevents duplicate work across multiple open admin devices (e.g., Windows PC EXE + Admin Phone)
 * while still allowing recovery if a previous admin closed mid-flight (> 25s stale).
 */
export function shouldClaimRefreshRequest(
  status: string,
  requestedAtMs: number | null,
  nowMs: number,
  options?: { staleProcessingMs?: number; maxAgeMs?: number }
): boolean {
  const staleProcessingMs = options?.staleProcessingMs ?? 25_000;
  const maxAgeMs = options?.maxAgeMs ?? 10 * 60_000;

  if (requestedAtMs !== null && Number.isFinite(requestedAtMs)) {
    const age = nowMs - requestedAtMs;
    if (age > maxAgeMs) return false;
  }

  if (status === 'pending') return true;
  if (status === 'processing' && requestedAtMs !== null && Number.isFinite(requestedAtMs)) {
    return nowMs - requestedAtMs >= staleProcessingMs;
  }
  return false;
}

/**
 * Exponential cooldown (30s -> 60s -> 120s -> 240s -> 300s max) applied when a mobile/desktop
 * admin device cannot reach the private LAN MikroTik, preventing infinite Firestore
 * pending -> processing -> pending write storms.
 */
export function computeUnreachableBackoffMs(consecutiveFailures: number): number {
  if (!Number.isFinite(consecutiveFailures) || consecutiveFailures <= 0) return 0;
  const n = Math.floor(consecutiveFailures);
  const shift = Math.min(4, n - 1);
  return Math.min(300_000, 30_000 * (1 << shift));
}

export function isWithinUnreachableBackoff(blockedUntilMs: number, nowMs: number): boolean {
  return Number.isFinite(blockedUntilMs) && blockedUntilMs > nowMs;
}

/**
 * Detects whether the current runtime environment can directly reach a private LAN MikroTik router.
 * - Android Native APK: true (direct TCP socket via Capacitor bridge)
 * - Windows Desktop EXE: true (embedded local Express backend with private LAN access)
 * - Local dev / LAN web server (localhost / 127.0.0.1 / RFC1918 IP): true
 * - Public hosted cloud origin opened in a regular browser: false (cloud cannot dial private 10.x LAN)
 */
export function canDeviceAutoSyncMikrotik(env: {
  isNativeAndroid: boolean;
  isWindowsDesktop: boolean;
  hostname?: string;
}): boolean {
  if (env.isNativeAndroid || env.isWindowsDesktop) return true;
  const host = (env.hostname ?? '').trim().toLowerCase();
  if (!host) return false;
  if (host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]') {
    return true;
  }
  if (
    /^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host) ||
    /^192\.168\.\d{1,3}\.\d{1,3}$/.test(host) ||
    /^172\.(1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}$/.test(host)
  ) {
    return true;
  }
  return false;
}

/**
 * Classifies a MikroTik pull error into a gentle LAN-unreachable state vs a real credential error.
 */
export function classifyAutoSyncError(errorMessage: string): 'lan_unreachable' | 'error' {
  const lower = (errorMessage || '').toLowerCase();
  if (
    lower.includes('invalid user name or password') ||
    lower.includes('cannot log in') ||
    lower.includes('login failed') ||
    lower.includes('unauthorized') ||
    lower.includes('كلمة المرور') ||
    lower.includes('بيانات الدخول')
  ) {
    return 'error';
  }
  return 'lan_unreachable';
}

/**
 * Formats remaining milliseconds until next auto-sync in clean Arabic tabular style.
 */
export function formatNextSyncCountdownArabic(nextSyncAtIso: string | null, nowMs: number): string {
  if (!nextSyncAtIso) return '—';
  const targetMs = Date.parse(nextSyncAtIso);
  if (!Number.isFinite(targetMs)) return '—';
  const diffSec = Math.max(0, Math.round((targetMs - nowMs) / 1000));
  if (diffSec <= 5) return 'الآن';
  const mins = Math.floor(diffSec / 60);
  const secs = diffSec % 60;
  if (mins >= 60) {
    const hrs = Math.floor(mins / 60);
    const remMins = mins % 60;
    return remMins > 0 ? `${hrs} س ${remMins} د` : `${hrs} ساعة`;
  }
  if (mins > 0) {
    return `${mins}:${String(secs).padStart(2, '0')} د`;
  }
  return `${secs} ث`;
}
