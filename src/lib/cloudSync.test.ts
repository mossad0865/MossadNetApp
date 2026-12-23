import test from 'node:test';
import assert from 'node:assert/strict';
import {
  formatCloudSyncError,
  hydrateAdminVaultFromCloud,
  isValidCloudAccessKey,
  sanitizeAdminVaultForCloud,
  sanitizeCloudCustomerId,
  sanitizePortalProfileForCloud,
  shouldAutoSeedEmptyCloud,
} from './cloudSync';
import {
  computePortalAccessKey,
  DEFAULT_PORTAL_CONFIG,
} from './customerPortal';
import { DEFAULT_LOCAL_ADMIN_VAULT, type LocalAdminVault } from './adminVault';
import type { PortalProfile } from '../types/netwatch';

test('sanitizeAdminVaultForCloud & hydrateAdminVaultFromCloud preserve router & userman settings across devices', () => {
  const input: LocalAdminVault = {
    ...DEFAULT_LOCAL_ADMIN_VAULT,
    setupCompleted: true,
    mikrotikHost: ' 192.168.88.1 ',
    mikrotikPort: 8728,
    mikrotikProtocol: 'api',
    mikrotikUsername: ' boss_admin ',
    mikrotikPassword: 'SecretRouterPass!2026',
    usermanUrl: '192.168.88.1/userman',
    usermanUseSameCreds: false,
    usermanUsername: ' um_manager ',
    usermanPassword: 'UmPass#99',
    usermanVersion: 'v6',
    autoConnectOnOpen: true,
  };

  const cloudDoc = sanitizeAdminVaultForCloud(input, 'mohs76766@gmail.com');
  assert.equal(cloudDoc.setupCompleted, true);
  assert.equal(cloudDoc.mikrotikHost, '192.168.88.1');
  assert.equal(cloudDoc.mikrotikPort, 8728);
  assert.equal(cloudDoc.mikrotikUsername, 'boss_admin');
  assert.equal(cloudDoc.mikrotikPassword, 'SecretRouterPass!2026');
  assert.equal(cloudDoc.usermanUrl, 'http://192.168.88.1/userman');
  assert.equal(cloudDoc.usermanUseSameCreds, false);
  assert.equal(cloudDoc.usermanUsername, 'um_manager');
  assert.equal(cloudDoc.usermanPassword, 'UmPass#99');
  assert.equal(cloudDoc.usermanVersion, 'v6');
  assert.equal(cloudDoc.updatedBy, 'mohs76766@gmail.com');

  // Hydrating on a fresh phone restores exact credentials
  const hydrated = hydrateAdminVaultFromCloud(cloudDoc, '2026-12-17T10:00:00.000Z');
  assert.equal(hydrated.setupCompleted, true);
  assert.equal(hydrated.mikrotikHost, '192.168.88.1');
  assert.equal(hydrated.mikrotikPassword, 'SecretRouterPass!2026');
  assert.equal(hydrated.usermanUsername, 'um_manager');
  assert.equal(hydrated.usermanPassword, 'UmPass#99');
  assert.equal(hydrated.usermanVersion, 'v6');
  assert.equal(hydrated.savedAt, '2026-12-17T10:00:00.000Z');
});

test('sanitizeAdminVaultForCloud mirrors MikroTik creds when usermanUseSameCreds is true and clamps bad ports', () => {
  const input: LocalAdminVault = {
    ...DEFAULT_LOCAL_ADMIN_VAULT,
    setupCompleted: true,
    mikrotikHost: '10.10.10.1',
    mikrotikPort: 999999,
    mikrotikUsername: 'admin',
    mikrotikPassword: 'mk-password',
    usermanUseSameCreds: true,
    usermanUsername: 'old_um',
    usermanPassword: 'old_pass',
  };

  const cloudDoc = sanitizeAdminVaultForCloud(input);
  assert.equal(cloudDoc.mikrotikPort, 65535);
  assert.equal(cloudDoc.usermanUsername, 'admin');
  assert.equal(cloudDoc.usermanPassword, 'mk-password');
});

test('sanitizePortalProfileForCloud enforces all firestore.rules constraints and matches cross-device customer login key', () => {
  const brokenProfile: PortalProfile = {
    accessKey: 'bad-key',
    customerId: 'عميل #12 / خطأ!',
    phone: '+20 101-234-5678',
    fullName: '   ',
    location: '   ',
    comment: 'دفع يوم 5',
    umUsername: 'ahmed_5678',
    umPassword: 'pw',
    portalUrl: '10.10.10.1/user',
    profile: 'باقة 20 ميجا',
    rateLimit: '5M/20M',
    downloadUsed: Number.NaN,
    uploadUsed: -500,
    transferLimit: Number.POSITIVE_INFINITY,
    uptimeUsed: '',
    status: 'active',
    online: true,
    enabled: true,
    lastSyncedAt: '',
  };

  const res = sanitizePortalProfileForCloud(brokenProfile, DEFAULT_PORTAL_CONFIG);
  assert.ok(res, 'profile should be recoverable and valid');
  assert.equal(isValidCloudAccessKey(res.profile.accessKey), true);
  assert.match(res.profile.customerId, /^[a-zA-Z0-9_-]{1,128}$/);
  assert.equal(res.profile.fullName, 'ahmed_5678');
  assert.equal(res.profile.downloadUsed, 0);
  assert.equal(res.profile.uploadUsed, 0);
  assert.equal(res.profile.transferLimit, 0);
  assert.equal(res.profile.uptimeUsed, '00:00:00');
  assert.equal(res.firestoreData.portalUrl, 'http://10.10.10.1/user');
  assert.equal('location' in res.firestoreData, false, 'empty optional fields must be omitted');
  assert.equal('umPassword' in res.firestoreData, false, 'subscriber umPassword must never be written to public portalProfiles');
  assert.equal(res.firestoreData.comment, 'دفع يوم 5');

  // Verify Phone 2 customer login with local Egyptian phone + default 0000 produces the EXACT SAME Firestore doc key
  const phone2Key = computePortalAccessKey('٠١٠١٢٣٤٥٦٧٨', '٠٠٠٠');
  assert.equal(res.profile.accessKey, phone2Key);
});

test('sanitizeCloudCustomerId always returns a valid Firestore ID string', () => {
  assert.match(sanitizeCloudCustomerId('أحمد علي'), /^[a-zA-Z0-9_-]+$/);
  assert.match(sanitizeCloudCustomerId(''), /^[a-zA-Z0-9_-]+$/);
  assert.equal(sanitizeCloudCustomerId('cust_ahmed-1'), 'cust_ahmed-1');
});

test('shouldAutoSeedEmptyCloud triggers only once when cloud is empty and local has saved data', () => {
  assert.equal(shouldAutoSeedEmptyCloud(0, 25, false), true);
  assert.equal(shouldAutoSeedEmptyCloud(0, 25, true), false);
  assert.equal(shouldAutoSeedEmptyCloud(10, 25, false), false);
  assert.equal(shouldAutoSeedEmptyCloud(0, 0, false), false);
});

test('formatCloudSyncError returns friendly Arabic messages for permission and offline errors', () => {
  assert.match(formatCloudSyncError(new Error('FirebaseError: Missing or insufficient permissions.')), /رفض الكتابة/);
  assert.match(formatCloudSyncError(new Error('client is offline / unavailable')), /لا يوجد اتصال/);
  assert.match(formatCloudSyncError(new Error('unauthenticated')), /انتهت جلسة/);
});
