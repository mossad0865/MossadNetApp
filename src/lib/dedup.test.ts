import test from 'node:test';
import assert from 'node:assert/strict';
import {
  canonicalSubscriberKey,
  deduplicateDevicesByIp,
  findDuplicatePortalProfiles,
  findExistingDeviceByIp,
  normalizeAdminInviteEmail,
  planPortalBatchSync,
} from './dedup';
import { computePortalAccessKey } from './customerPortal';
import type { Device, PortalProfile } from '../types/netwatch';

function makeProfile(overrides: Partial<PortalProfile> = {}): PortalProfile {
  const phone = overrides.phone ?? '01012345678';
  const pass = '0000';
  return {
    accessKey: overrides.accessKey ?? computePortalAccessKey(phone, pass),
    customerId: 'cust_ahmed',
    phone,
    fullName: 'أحمد سعد',
    umUsername: overrides.umUsername ?? 'ahmed.s',
    umPassword: '123',
    portalUrl: 'http://10.10.10.1/user',
    profile: '10M-Month',
    rateLimit: '4M/10M',
    downloadUsed: 1024,
    uploadUsed: 512,
    transferLimit: 100_000_000,
    uptimeUsed: '1h',
    status: 'active',
    online: false,
    enabled: true,
    lastSyncedAt: '2026-04-01T10:00:00.000Z',
    ...overrides,
  };
}

function makeDevice(overrides: Partial<Device> = {}): Device {
  return {
    id: 'dev-1',
    name: 'Core CCR',
    ip: '10.10.10.1',
    type: 'mikrotik',
    role: 'core',
    site: 'البرج الرئيسي',
    parentId: null,
    pollMode: 'api',
    enabled: true,
    maintenanceMode: false,
    updatedAt: '2026-04-01T10:00:00.000Z',
    ...overrides,
  };
}

test('canonicalSubscriberKey normalizes umUsername and falls back to phone', () => {
  assert.equal(
    canonicalSubscriberKey({ umUsername: '  Ahmed.S  ', phone: '01012345678', accessKey: 'a'.repeat(48) }),
    'u:ahmed.s'
  );
  assert.equal(
    canonicalSubscriberKey({ umUsername: '', phone: '+20 101 234 5678', accessKey: 'b'.repeat(48) }),
    'p:01012345678'
  );
});

test('findDuplicatePortalProfiles keeps freshest record and marks old accessKeys stale', () => {
  const oldKey = computePortalAccessKey('01012345678', '0000');
  const newKey = computePortalAccessKey('01012345678', 'ahmed.s');

  const older = makeProfile({
    accessKey: oldKey,
    lastSyncedAt: '2026-04-01T08:00:00.000Z',
  });
  const newer = makeProfile({
    accessKey: newKey,
    lastSyncedAt: '2026-04-02T12:00:00.000Z',
  });
  const other = makeProfile({
    accessKey: computePortalAccessKey('01199998888', '0000'),
    umUsername: 'karim.n',
    phone: '01199998888',
    fullName: 'كريم ناصر',
  });

  const result = findDuplicatePortalProfiles([older, newer, other]);
  assert.equal(result.unique.length, 2);
  assert.equal(result.duplicateGroups, 1);
  assert.deepEqual(result.staleAccessKeys, [oldKey]);
  assert.equal(
    result.unique.find((p) => p.umUsername === 'ahmed.s')?.accessKey,
    newKey
  );
});

test('planPortalBatchSync prevents subscriber count doubling when password mode changes or second admin re-syncs', () => {
  const keyFixed = computePortalAccessKey('01012345678', '0000');
  const keyUsername = computePortalAccessKey('01012345678', 'ahmed.s');
  const keyOldDup = computePortalAccessKey('01012345678', '9999');

  // Existing Firestore already has 2 duplicated docs for ahmed.s
  const existing = [
    makeProfile({ accessKey: keyFixed, lastSyncedAt: '2026-04-01T08:00:00.000Z' }),
    makeProfile({ accessKey: keyOldDup, lastSyncedAt: '2026-03-20T08:00:00.000Z' }),
  ];

  // Second admin re-syncs ahmed.s with new password mode (username) + adds a new user
  const incoming = [
    makeProfile({ accessKey: keyUsername, lastSyncedAt: '2026-04-03T09:00:00.000Z' }),
    makeProfile({
      accessKey: computePortalAccessKey('01233334444', 'mona.k'),
      umUsername: 'mona.k',
      phone: '01233334444',
      fullName: 'منى كامل',
      lastSyncedAt: '2026-04-03T09:00:00.000Z',
    }),
  ];

  const plan = planPortalBatchSync(existing, incoming);
  assert.equal(plan.toUpsert.length, 2);
  assert.equal(plan.merged.length, 2);
  assert.equal(plan.addedCount, 1);
  assert.equal(plan.updatedCount, 1);
  assert.equal(plan.replacedCount, 2);
  assert.deepEqual(new Set(plan.toDeleteAccessKeys), new Set([keyFixed, keyOldDup]));
});

test('deduplicateDevicesByIp and findExistingDeviceByIp prevent duplicate devices on same IP', () => {
  const d1 = makeDevice({ id: 'dev-old', ip: '10.10.10.1', updatedAt: '2026-04-01T08:00:00.000Z' });
  const d2 = makeDevice({ id: 'dev-new', ip: ' 10.10.10.1 ', updatedAt: '2026-04-02T09:00:00.000Z' });
  const d3 = makeDevice({ id: 'dev-ap', ip: '10.10.10.2', name: 'Sector North' });

  const dedup = deduplicateDevicesByIp([d1, d2, d3]);
  assert.equal(dedup.unique.length, 2);
  assert.deepEqual(dedup.duplicateIds, ['dev-old']);
  assert.equal(findExistingDeviceByIp([d1, d3], '10.10.10.1')?.id, 'dev-old');
  assert.equal(findExistingDeviceByIp([d1, d3], '10.10.10.1', 'dev-old'), undefined);
});

test('normalizeAdminInviteEmail validates and lowercases emails safely', () => {
  assert.equal(normalizeAdminInviteEmail('  Partner@Gmail.COM '), 'partner@gmail.com');
  assert.equal(normalizeAdminInviteEmail('bad-email'), '');
  assert.equal(normalizeAdminInviteEmail('bad/path@gmail.com'), '');
});
