import type { Device, PortalProfile } from '../types/netwatch';
import { normalizePortalIdentifier } from './customerPortal';

/**
 * Returns the canonical identity key for a subscriber in the Customer Portal,
 * independent of their hashed `accessKey` (which changes whenever password mode
 * or portal password changes).
 *
 * Priority:
 *  1. Normalized MikroTik User Manager username (`umUsername`)
 *  2. Normalized phone number (`phone`)
 *  3. Fallback to `accessKey`
 */
export function canonicalSubscriberKey(
  profile: Pick<PortalProfile, 'umUsername' | 'phone' | 'accessKey'>
): string {
  const normUser = String(profile.umUsername || '')
    .trim()
    .toLowerCase();
  if (normUser) return `u:${normUser}`;

  const normPhone = normalizePortalIdentifier(profile.phone || '');
  if (normPhone) return `p:${normPhone}`;

  return `k:${String(profile.accessKey || '').trim().toLowerCase()}`;
}

function profileFreshnessMs(p: PortalProfile): number {
  const raw = p.updatedAt || p.lastSyncedAt || '';
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) ? parsed : 0;
}

/**
 * Picks the winning record when multiple PortalProfile documents belong to the
 * same subscriber (same `umUsername` or `phone` under different `accessKey`s).
 */
function pickPreferredProfile(a: PortalProfile, b: PortalProfile): PortalProfile {
  // Always discard superseded password-migrated documents in favor of active ones
  const aMigrated = Boolean(a.migratedToKey);
  const bMigrated = Boolean(b.migratedToKey);
  if (aMigrated !== bMigrated) return bMigrated ? a : b;

  const aMs = profileFreshnessMs(a);
  const bMs = profileFreshnessMs(b);
  if (bMs !== aMs) return bMs > aMs ? b : a;

  // Prefer enabled profile over disabled on timestamp tie
  if (a.enabled !== b.enabled) return b.enabled ? b : a;

  // Prefer profile with a phone number populated
  const aHasPhone = Boolean((a.phone || '').trim());
  const bHasPhone = Boolean((b.phone || '').trim());
  if (aHasPhone !== bHasPhone) return bHasPhone ? b : a;

  // Prefer profile with higher recorded usage or non-empty package
  const aHasProfile = Boolean((a.profile || '').trim());
  const bHasProfile = Boolean((b.profile || '').trim());
  if (aHasProfile !== bHasProfile) return bHasProfile ? b : a;

  return b;
}

export interface PortalDedupResult {
  unique: PortalProfile[];
  staleAccessKeys: string[];
  duplicateGroups: number;
}

/**
 * Detects and removes duplicate PortalProfile records sharing the same canonical
 * subscriber identity (`umUsername`, or normalized `phone`).
 * Returns the deduplicated list and all superseded `accessKey` doc IDs that
 * should be deleted from Firestore.
 */
export function findDuplicatePortalProfiles(profiles: PortalProfile[]): PortalDedupResult {
  const groups = new Map<string, PortalProfile[]>();

  for (const p of profiles) {
    if (!p || !p.accessKey) continue;
    const key = canonicalSubscriberKey(p);
    const list = groups.get(key);
    if (list) list.push(p);
    else groups.set(key, [p]);
  }

  const unique: PortalProfile[] = [];
  const staleAccessKeys: string[] = [];
  let duplicateGroups = 0;

  for (const list of groups.values()) {
    if (list.length === 1) {
      unique.push(list[0]);
      continue;
    }

    duplicateGroups += 1;
    let winner = list[0];
    for (let i = 1; i < list.length; i++) {
      winner = pickPreferredProfile(winner, list[i]);
    }
    unique.push(winner);

    const seenStale = new Set<string>();
    for (const item of list) {
      if (item.accessKey !== winner.accessKey && !seenStale.has(item.accessKey)) {
        seenStale.add(item.accessKey);
        staleAccessKeys.push(item.accessKey);
      }
    }
  }

  return { unique, staleAccessKeys, duplicateGroups };
}

export interface PortalBatchSyncPlan {
  toUpsert: PortalProfile[];
  toDeleteAccessKeys: string[];
  merged: PortalProfile[];
  addedCount: number;
  updatedCount: number;
  replacedCount: number;
}

/**
 * Computes an atomic, duplicate-free batch sync plan for Customer Portal profiles.
 * - Deduplicates incoming profiles first.
 * - Matches against existing profiles by canonical identity (`umUsername` / `phone`),
 *   NOT just `accessKey`.
 * - Any existing document for the same subscriber whose `accessKey` changed is
 *   scheduled in `toDeleteAccessKeys` so re-syncing or changing the portal password
 *   mode NEVER doubles the subscriber count in Firestore.
 */
export function planPortalBatchSync(
  existing: PortalProfile[],
  incoming: PortalProfile[]
): PortalBatchSyncPlan {
  // 1. Deduplicate incoming batch first
  const dedupedIncoming = findDuplicatePortalProfiles(incoming).unique;

  // 2. Index existing profiles by canonical key (array because Firestore may already hold duplicates)
  const existingByCanonical = new Map<string, PortalProfile[]>();
  for (const item of existing) {
    if (!item || !item.accessKey) continue;
    const key = canonicalSubscriberKey(item);
    const list = existingByCanonical.get(key);
    if (list) list.push(item);
    else existingByCanonical.set(key, [item]);
  }

  const toDeleteSet = new Set<string>();
  const toUpsert: PortalProfile[] = [];
  const incomingCanonicalKeys = new Set<string>();

  let addedCount = 0;
  let updatedCount = 0;
  let replacedCount = 0;

  for (const next of dedupedIncoming) {
    const key = canonicalSubscriberKey(next);
    incomingCanonicalKeys.add(key);
    const matches = existingByCanonical.get(key) || [];

    if (matches.length === 0) {
      addedCount += 1;
    } else {
      updatedCount += 1;
      for (const old of matches) {
        if (old.accessKey !== next.accessKey) {
          toDeleteSet.add(old.accessKey);
          replacedCount += 1;
        }
      }
    }
    toUpsert.push(next);
  }

  // Build final merged view: untouched existing records (deduped) + upserted incoming records
  const untouched: PortalProfile[] = [];
  for (const [key, list] of existingByCanonical.entries()) {
    if (incomingCanonicalKeys.has(key)) continue;
    untouched.push(...list);
  }
  const untouchedDedup = findDuplicatePortalProfiles(untouched);
  for (const staleKey of untouchedDedup.staleAccessKeys) {
    toDeleteSet.add(staleKey);
    replacedCount += 1;
  }

  // Never delete a key that we are actively writing in this same batch
  const upsertKeys = new Set(toUpsert.map((p) => p.accessKey));
  for (const k of upsertKeys) {
    toDeleteSet.delete(k);
  }

  const merged = [...toUpsert, ...untouchedDedup.unique];

  return {
    toUpsert,
    toDeleteAccessKeys: Array.from(toDeleteSet),
    merged,
    addedCount,
    updatedCount,
    replacedCount,
  };
}

/**
 * Normalizes a device IP address for canonical matching.
 */
export function normalizeDeviceIp(ip: string): string {
  return String(ip || '').trim().toLowerCase();
}

/**
 * Finds an existing device matching the same normalized IP (ignoring `excludeId`).
 */
export function findExistingDeviceByIp(
  devices: Device[],
  ip: string,
  excludeId?: string
): Device | undefined {
  const target = normalizeDeviceIp(ip);
  if (!target) return undefined;
  return devices.find(
    (d) => d.id !== excludeId && normalizeDeviceIp(d.ip) === target
  );
}

export interface DeviceDedupResult {
  unique: Device[];
  duplicateIds: string[];
}

/**
 * Detects duplicate devices sharing the exact same IP address.
 * Keeps the most recently updated (or enabled) record per IP and returns the
 * extra duplicate IDs for clean deletion.
 */
export function deduplicateDevicesByIp(devices: Device[]): DeviceDedupResult {
  const byIp = new Map<string, Device[]>();
  const noIp: Device[] = [];

  for (const d of devices) {
    const ip = normalizeDeviceIp(d.ip);
    if (!ip) {
      noIp.push(d);
      continue;
    }
    const list = byIp.get(ip);
    if (list) list.push(d);
    else byIp.set(ip, [d]);
  }

  const unique: Device[] = [...noIp];
  const duplicateIds: string[] = [];

  for (const list of byIp.values()) {
    if (list.length === 1) {
      unique.push(list[0]);
      continue;
    }

    const sorted = [...list].sort((a, b) => {
      const aMs = Date.parse(a.updatedAt || '') || 0;
      const bMs = Date.parse(b.updatedAt || '') || 0;
      if (bMs !== aMs) return bMs - aMs;
      if (a.enabled !== b.enabled) return b.enabled ? 1 : -1;
      return a.id.localeCompare(b.id);
    });

    unique.push(sorted[0]);
    for (let i = 1; i < sorted.length; i++) {
      duplicateIds.push(sorted[i].id);
    }
  }

  return { unique, duplicateIds };
}

/**
 * Validates and normalizes an admin invite email address for Firestore document IDs.
 */
export function normalizeAdminInviteEmail(raw: string): string {
  const clean = String(raw || '').trim().toLowerCase();
  if (!clean || clean.length < 3 || clean.length > 160) return '';
  if (!/^[^/\s@]+@[^/\s@]+\.[^/\s@]+$/.test(clean)) return '';
  return clean;
}
