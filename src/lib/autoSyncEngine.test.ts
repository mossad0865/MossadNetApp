import test from 'node:test';
import assert from 'node:assert/strict';
import type { PortalProfile } from '../types/netwatch';
import {
  canDeviceAutoSyncMikrotik,
  classifyAutoSyncError,
  computeNextAutoSyncDelayMs,
  computePortalProfileDelta,
  computeUnreachableBackoffMs,
  formatNextSyncCountdownArabic,
  hasPortalProfileChanged,
  isWithinUnreachableBackoff,
  sanitizeAutoSyncPreferences,
  shouldClaimRefreshRequest,
} from './autoSyncEngine';

function makeProfile(overrides: Partial<PortalProfile> = {}): PortalProfile {
  return {
    accessKey: 'a'.repeat(48),
    customerId: 'cust_1',
    phone: '01012345678',
    fullName: 'أحمد محمود',
    location: 'الشارع الرئيسي',
    comment: '',
    umUsername: 'ahmed01',
    umPassword: '123',
    portalUrl: 'http://10.10.10.1/user',
    wispName: 'Mossad Net',
    supportPhone: '01000000000',
    profile: '100GB-Home',
    rateLimit: '10M/10M',
    price: '150',
    validity: '30d',
    endTime: '2026-12-30',
    downloadUsed: 5_000_000_000,
    uploadUsed: 500_000_000,
    transferLimit: 100_000_000_000,
    uptimeUsed: '12h30m',
    uptimeLimit: '',
    status: 'active',
    online: true,
    framedIp: '10.10.10.50',
    enabled: true,
    lastSyncedAt: '2026-12-17T06:00:00.000Z',
    ...overrides,
  };
}

test('hasPortalProfileChanged ignores ephemeral lastSyncedAt timestamps so unchanged users incur 0 Firestore writes', () => {
  const prev = makeProfile({ lastSyncedAt: '2026-12-17T06:00:00.000Z' });
  const next = makeProfile({ lastSyncedAt: '2026-12-17T06:15:00.000Z' });
  assert.equal(hasPortalProfileChanged(prev, next), false);
});

test('hasPortalProfileChanged detects usage, online status, package, phone, or enabled changes', () => {
  const base = makeProfile();
  assert.equal(hasPortalProfileChanged(base, makeProfile({ downloadUsed: base.downloadUsed + 1024 })), true);
  assert.equal(hasPortalProfileChanged(base, makeProfile({ uploadUsed: base.uploadUsed + 512 })), true);
  assert.equal(hasPortalProfileChanged(base, makeProfile({ online: false })), true);
  assert.equal(hasPortalProfileChanged(base, makeProfile({ profile: '200GB-Home' })), true);
  assert.equal(hasPortalProfileChanged(base, makeProfile({ status: 'expired' })), true);
  assert.equal(hasPortalProfileChanged(base, makeProfile({ enabled: false })), true);
  assert.equal(hasPortalProfileChanged(base, makeProfile({ comment: 'تم التجديد' })), true);
});

test('computePortalProfileDelta writes ONLY changed and newly added subscribers and preserves unchanged lastSyncedAt', () => {
  const unchangedOld = makeProfile({
    accessKey: '1'.repeat(48),
    umUsername: 'user1',
    phone: '01011111111',
    lastSyncedAt: '2026-12-17T05:00:00.000Z',
  });
  const changedOld = makeProfile({
    accessKey: '2'.repeat(48),
    umUsername: 'user2',
    phone: '01022222222',
    downloadUsed: 1_000_000,
    lastSyncedAt: '2026-12-17T05:00:00.000Z',
  });

  const incoming = [
    makeProfile({
      accessKey: '1'.repeat(48),
      umUsername: 'user1',
      phone: '01011111111',
      lastSyncedAt: '2026-12-17T06:15:00.000Z',
    }),
    makeProfile({
      accessKey: '2'.repeat(48),
      umUsername: 'user2',
      phone: '01022222222',
      downloadUsed: 2_500_000,
      lastSyncedAt: '2026-12-17T06:15:00.000Z',
    }),
    makeProfile({
      accessKey: '3'.repeat(48),
      umUsername: 'user3',
      phone: '01033333333',
      lastSyncedAt: '2026-12-17T06:15:00.000Z',
    }),
  ];

  const plan = computePortalProfileDelta([unchangedOld, changedOld], incoming);
  assert.equal(plan.deltaUpsert.length, 2);
  assert.equal(plan.addedCount, 1);
  assert.equal(plan.changedCount, 1);
  assert.equal(plan.unchangedCount, 1);
  assert.equal(plan.merged.length, 3);

  const mergedUser1 = plan.merged.find((p) => p.umUsername === 'user1');
  assert.equal(mergedUser1?.lastSyncedAt, '2026-12-17T05:00:00.000Z');
  const mergedUser2 = plan.merged.find((p) => p.umUsername === 'user2');
  assert.equal(mergedUser2?.downloadUsed, 2_500_000);
});

test('computePortalProfileDelta produces 0 writes when all subscribers are identical', () => {
  const existing = [
    makeProfile({ accessKey: '1'.repeat(48), umUsername: 'u1' }),
    makeProfile({ accessKey: '2'.repeat(48), umUsername: 'u2' }),
  ];
  const incoming = [
    makeProfile({ accessKey: '1'.repeat(48), umUsername: 'u1', lastSyncedAt: '2026-12-17T09:00:00.000Z' }),
    makeProfile({ accessKey: '2'.repeat(48), umUsername: 'u2', lastSyncedAt: '2026-12-17T09:00:00.000Z' }),
  ];
  const plan = computePortalProfileDelta(existing, incoming);
  assert.equal(plan.deltaUpsert.length, 0);
  assert.equal(plan.unchangedCount, 2);
  assert.equal(plan.toDeleteAccessKeys.length, 0);
});

test('computeNextAutoSyncDelayMs honors 15m/30m schedule and backs off gently up to 60m on repeated LAN failures', () => {
  assert.equal(computeNextAutoSyncDelayMs(15, 0), 15 * 60_000);
  assert.equal(computeNextAutoSyncDelayMs(30, 0), 30 * 60_000);
  assert.equal(computeNextAutoSyncDelayMs(15, 1), 15 * 60_000);
  assert.equal(computeNextAutoSyncDelayMs(15, 2), 30 * 60_000);
  assert.equal(computeNextAutoSyncDelayMs(30, 3), 60 * 60_000);
  assert.equal(computeNextAutoSyncDelayMs(30, 10), 60 * 60_000);
});

test('shouldClaimRefreshRequest claims pending orders, skips fresh processing orders, and recovers stale processing orders', () => {
  const now = 1_700_000_000_000;
  assert.equal(shouldClaimRefreshRequest('pending', now - 2000, now), true);
  assert.equal(shouldClaimRefreshRequest('processing', now - 5000, now), false);
  assert.equal(shouldClaimRefreshRequest('processing', now - 30_000, now), true);
  assert.equal(shouldClaimRefreshRequest('done', now - 1000, now), false);
  assert.equal(shouldClaimRefreshRequest('pending', now - 15 * 60_000, now), false);
});

test('canDeviceAutoSyncMikrotik allows Android native, Windows Desktop EXE, and local LAN hosts, and rejects public web origins', () => {
  assert.equal(canDeviceAutoSyncMikrotik({ isNativeAndroid: true, isWindowsDesktop: false, hostname: 'localhost' }), true);
  assert.equal(canDeviceAutoSyncMikrotik({ isNativeAndroid: false, isWindowsDesktop: true, hostname: '127.0.0.1' }), true);
  assert.equal(canDeviceAutoSyncMikrotik({ isNativeAndroid: false, isWindowsDesktop: false, hostname: '192.168.1.50' }), true);
  assert.equal(canDeviceAutoSyncMikrotik({ isNativeAndroid: false, isWindowsDesktop: false, hostname: 'ais-pre-example.run.app' }), false);
});

test('sanitizeAutoSyncPreferences clamps invalid intervals to 15m and preserves defaults', () => {
  const cleaned = sanitizeAutoSyncPreferences({
    enabled: false,
    intervalMinutes: 99 as unknown as 15,
    instantRefreshEnabled: true,
  });
  assert.deepEqual(cleaned, {
    enabled: false,
    intervalMinutes: 15,
    instantRefreshEnabled: true,
  });
  const thirty = sanitizeAutoSyncPreferences({ intervalMinutes: 30 });
  assert.equal(thirty.intervalMinutes, 30);
  assert.equal(thirty.enabled, true);
});

test('classifyAutoSyncError separates credential errors from temporary LAN unreachable errors', () => {
  assert.equal(classifyAutoSyncError('cannot log in: invalid user name or password'), 'error');
  assert.equal(classifyAutoSyncError('EHOSTUNREACH 10.10.10.1:8728'), 'lan_unreachable');
  assert.equal(classifyAutoSyncError('Failed to fetch'), 'lan_unreachable');
});

test('formatNextSyncCountdownArabic formats remaining seconds cleanly', () => {
  const now = Date.parse('2026-12-17T10:00:00.000Z');
  assert.equal(formatNextSyncCountdownArabic('2026-12-17T10:14:30.000Z', now), '14:30 د');
  assert.equal(formatNextSyncCountdownArabic('2026-12-17T10:00:45.000Z', now), '45 ث');
  assert.equal(formatNextSyncCountdownArabic('2026-12-17T10:00:02.000Z', now), 'الآن');
});

test('computeUnreachableBackoffMs backs off exponentially 30s -> 60s -> 120s -> 240s -> 300s cap', () => {
  assert.equal(computeUnreachableBackoffMs(0), 0);
  assert.equal(computeUnreachableBackoffMs(1), 30_000);
  assert.equal(computeUnreachableBackoffMs(2), 60_000);
  assert.equal(computeUnreachableBackoffMs(3), 120_000);
  assert.equal(computeUnreachableBackoffMs(4), 240_000);
  assert.equal(computeUnreachableBackoffMs(5), 300_000);
  assert.equal(computeUnreachableBackoffMs(20), 300_000);

  const now = 1_700_000_000_000;
  assert.equal(isWithinUnreachableBackoff(0, now), false);
  assert.equal(isWithinUnreachableBackoff(now - 1, now), false);
  assert.equal(isWithinUnreachableBackoff(now + 15_000, now), true);
});

