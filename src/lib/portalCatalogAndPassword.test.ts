import test from 'node:test';
import assert from 'node:assert/strict';
import type { UserManProfile } from '../data/mikrotikDemo';
import type { PortalConfig, PortalProfile } from '../types/netwatch';
import { computePortalAccessKey } from './customerPortal';
import {
  DEFAULT_DEMO_PACKAGES,
  buildAdminPasswordResetProfile,
  buildCustomerPasswordMigratedProfile,
  buildFirestorePasswordMigrationPayload,
  buildPublicPortalCatalogPayload,
  extractPackagesFromPortalProfiles,
  mergeMikrotikProfilesIntoCatalog,
  resolveMatchedLoginIdentifier,
  resolveVisiblePortalPassword,
  sanitizePortalPackages,
  shouldPublishCatalogAfterMerge,
  validateCustomerPasswordChange,
} from './portalCatalogAndPassword';
import { findDuplicatePortalProfiles } from './dedup';
import { preservePortalMetadataOnPull } from './usermanMeta';

const BASE_CONFIG: PortalConfig = {
  wispName: 'Mossad Net',
  supportPhone: '01000000000',
  whatsappSupportPhone: '01011112222',
  vodafoneCashNumber: '01099998888',
  instapayHandle: 'mossad@instapay',
  fawryCode: '78901',
  customerPortalUrl: 'http://10.10.10.1/user',
  defaultPasswordMode: 'fixed',
  defaultFixedPassword: '0000',
  routerHost: '192.168.88.1',
  routerApiPort: 8728,
  usermanUrl: 'http://192.168.88.1/userman',
};

function makeProfile(overrides: Partial<PortalProfile> = {}): PortalProfile {
  const phone = overrides.phone ?? '01012345678';
  const umUsername = overrides.umUsername ?? 'ahmed_home';
  const accessKey =
    overrides.accessKey ?? computePortalAccessKey(phone, '0000');
  return {
    accessKey,
    customerId: 'cust_ahmed_home',
    umUsername,
    umPassword: 'pass123',
    fullName: 'أحمد محمد',
    phone,
    portalUrl: 'http://10.10.10.1/user',
    profile: 'Home-10M-150GB',
    rateLimit: '10M/10M',
    status: 'active',
    online: true,
    downloadUsed: 38 * 1024 ** 3,
    uploadUsed: 4 * 1024 ** 3,
    transferLimit: 150 * 1024 ** 3,
    uptimeUsed: '1d00:00:00',
    enabled: true,
    portalPassword: '0000',
    portalPasswordHint: 'افتراضي',
    lastSyncedAt: '2026-06-01T10:00:00.000Z',
    ...overrides,
  };
}

test('sanitizePortalPackages deduplicates IDs, clamps prices/lengths, and drops empty profileName', () => {
  const result = sanitizePortalPackages([
    null,
    { id: 'bad', profileName: '   ' },
    {
      id: 'pkg 1!',
      profileName: 'Home-10M',
      displayName: 'باقة 10 ميجا',
      priceEgp: -50,
      speedLabel: '10M',
      quotaLabel: '150 GB',
      validityLabel: '30 يوم',
      sortOrder: 5,
    },
    {
      id: 'pkg 1!',
      profileName: 'Home-20M',
      displayName: 'باقة 20 ميجا',
      priceEgp: 9_999_999,
      speedLabel: '20M',
      quotaLabel: '250 GB',
      validityLabel: '30 يوم',
      enabled: false,
      sortOrder: 2,
    },
  ]);

  assert.equal(result.length, 2);
  assert.equal(result[0].profileName, 'Home-20M');
  assert.equal(result[0].priceEgp, 1_000_000);
  assert.equal(result[0].enabled, false);
  assert.notEqual(result[0].id, result[1].id);
  assert.equal(result[1].profileName, 'Home-10M');
  assert.equal(result[1].priceEgp, 0);
  assert.equal(result[1].enabled, true);
});

test('mergeMikrotikProfilesIntoCatalog preserves existing admin pricing & adds new profiles', () => {
  const umProfiles: UserManProfile[] = [
    {
      id: '*1',
      name: 'Home-10M-150GB',
      nameForUsers: 'Home 10M',
      price: 180,
      rateLimit: '10M/10M',
      transferLimit: 150 * 1024 ** 3,
      validity: '30d',
      startsWhen: 'assigned',
      overrideSharedUsers: '1',
    },
    {
      id: '*2',
      name: 'Fiber-50M-1TB',
      nameForUsers: 'Fiber 50M',
      price: 650,
      rateLimit: '50M/50M',
      transferLimit: 1024 * 1024 ** 3,
      validity: '30d',
      startsWhen: 'assigned',
      overrideSharedUsers: '1',
    },
  ];

  const { packages, added, updated } = mergeMikrotikProfilesIntoCatalog(
    umProfiles,
    DEFAULT_DEMO_PACKAGES
  );

  assert.equal(added, 1);
  assert.equal(updated, 0);
  assert.equal(packages.length, DEFAULT_DEMO_PACKAGES.length + 1);

  const existingHome = packages.find((p) => p.profileName === 'Home-10M-150GB');
  assert.ok(existingHome);
  assert.equal(existingHome.priceEgp, 200);
  assert.equal(existingHome.displayName, DEFAULT_DEMO_PACKAGES[0].displayName);

  const fiber = packages.find((p) => p.profileName === 'Fiber-50M-1TB');
  assert.ok(fiber);
  assert.equal(fiber.priceEgp, 650);
  assert.equal(fiber.speedLabel, '50M/50M');
  assert.equal(fiber.quotaLabel, '1024 GB');
  assert.equal(fiber.validityLabel, '30 يوم');
});

test('buildPublicPortalCatalogPayload includes safe payment details and strips all admin secrets', () => {
  const { catalog, firestoreData } = buildPublicPortalCatalogPayload(
    BASE_CONFIG,
    DEFAULT_DEMO_PACKAGES
  );

  assert.equal(catalog.wispName, 'Mossad Net');
  assert.equal(catalog.vodafoneCashNumber, '01099998888');
  assert.equal(catalog.instapayHandle, 'mossad@instapay');
  assert.equal(catalog.fawryCode, '78901');
  assert.equal(catalog.packages.length, 3);

  assert.equal('defaultFixedPassword' in firestoreData, false);
  assert.equal('routerHost' in firestoreData, false);
  assert.equal('usermanUrl' in firestoreData, false);
  assert.equal('defaultPasswordMode' in firestoreData, false);
});

test('validateCustomerPasswordChange enforces old password verification, Arabic digit normalization, and rules', () => {
  const profile = makeProfile();

  assert.equal(validateCustomerPasswordChange(profile, '', '5678', '5678').ok, false);

  const wrongOld = validateCustomerPasswordChange(profile, '9999', '5678', '5678');
  assert.equal(wrongOld.ok, false);
  assert.match(wrongOld.error || '', /الحالية غير صحيحة/);

  assert.equal(validateCustomerPasswordChange(profile, '0000', '123', '123').ok, false);
  assert.equal(validateCustomerPasswordChange(profile, '0000', '5678', '5679').ok, false);
  assert.equal(validateCustomerPasswordChange(profile, '0000', '0000', '0000').ok, false);

  const validArabic = validateCustomerPasswordChange(profile, '٠٠٠٠', '٥٦٧٨', '٥٦٧٨');
  assert.equal(validArabic.ok, true);
  assert.equal(validArabic.matchedLoginId, '01012345678');
  assert.equal(validArabic.normalizedNewPassword, '5678');
  assert.equal(
    validArabic.newAccessKey,
    computePortalAccessKey('01012345678', '5678')
  );
});

test('resolveMatchedLoginIdentifier works when customer logs in with umUsername instead of phone', () => {
  const userKey = computePortalAccessKey('ahmed_home', '2468');
  const profile = makeProfile({ phone: '', accessKey: userKey, portalPassword: '2468' });

  assert.equal(resolveMatchedLoginIdentifier(profile, '2468'), 'ahmed_home');
  assert.equal(resolveMatchedLoginIdentifier(profile, '0000'), null);
});

test('buildCustomerPasswordMigratedProfile preserves subscriber fields & lastSyncedAt verbatim', () => {
  const existing = makeProfile({
    location: 'شارع النيل',
    comment: 'VIP',
    endTime: '2026-07-01',
  });
  const newKey = computePortalAccessKey('01012345678', '7788');
  const migrated = buildCustomerPasswordMigratedProfile(existing, newKey, '7788');

  assert.equal(migrated.accessKey, newKey);
  assert.equal(migrated.previousAccessKey, existing.accessKey);
  assert.equal(migrated.migratedToKey, undefined);
  assert.equal(migrated.portalPassword, '7788');
  assert.equal(migrated.portalPasswordHint, 'مخصص');
  assert.equal(migrated.lastSyncedAt, existing.lastSyncedAt);
  assert.equal(migrated.downloadUsed, existing.downloadUsed);
  assert.equal(migrated.transferLimit, existing.transferLimit);
  assert.equal(migrated.profile, existing.profile);
  assert.equal(migrated.location, 'شارع النيل');
});

test('resolveVisiblePortalPassword & buildAdminPasswordResetProfile expose custom password and reset to default', () => {
  const customProfile = makeProfile({
    accessKey: computePortalAccessKey('01012345678', '9191'),
    portalPassword: '9191',
    portalPasswordHint: 'مخصص',
    previousAccessKey: 'old_key_123',
  });

  const visible = resolveVisiblePortalPassword(customProfile, BASE_CONFIG);
  assert.equal(visible.password, '9191');
  assert.equal(visible.isCustom, true);

  const { profile: resetProfile, resetPassword } = buildAdminPasswordResetProfile(
    customProfile,
    BASE_CONFIG,
    '2026-06-05T12:00:00.000Z'
  );
  assert.equal(resetPassword, '0000');
  assert.equal(resetProfile.portalPassword, '0000');
  assert.equal(resetProfile.accessKey, computePortalAccessKey('01012345678', '0000'));
  assert.equal(resetProfile.previousAccessKey, undefined);
  assert.equal(resetProfile.migratedToKey, undefined);
  assert.equal(resetProfile.enabled, true);
  assert.equal(resolveVisiblePortalPassword(resetProfile, BASE_CONFIG).isCustom, false);
});

test('findDuplicatePortalProfiles always discards superseded migratedToKey tombstones', () => {
  const newKey = computePortalAccessKey('01012345678', '7788');
  const oldTombstone = makeProfile({
    enabled: false,
    migratedToKey: newKey,
    updatedAt: '2026-06-10T12:00:00.000Z',
  });
  const activeMigrated = makeProfile({
    accessKey: newKey,
    previousAccessKey: oldTombstone.accessKey,
    portalPassword: '7788',
    portalPasswordHint: 'مخصص',
    updatedAt: '2026-06-10T11:59:00.000Z',
  });

  const dedup = findDuplicatePortalProfiles([oldTombstone, activeMigrated]);
  assert.equal(dedup.unique.length, 1);
  assert.equal(dedup.unique[0].accessKey, newKey);
  assert.deepEqual(dedup.staleAccessKeys, [oldTombstone.accessKey]);
});

test('preservePortalMetadataOnPull keeps customer custom portalPassword and accessKey across MikroTik pulls', () => {
  const customKey = computePortalAccessKey('01012345678', '5544');
  const existing = makeProfile({
    accessKey: customKey,
    portalPassword: '5544',
    portalPasswordHint: 'مخصص',
    phone: '01012345678',
  });
  const map = new Map<string, PortalProfile>([[existing.umUsername.toLowerCase(), existing]]);

  const freshlyPulled = makeProfile({
    accessKey: computePortalAccessKey('01012345678', '0000'),
    portalPassword: '0000',
    portalPasswordHint: 'افتراضي',
    downloadUsed: 80 * 1024 ** 3,
    phone: '',
  });

  const merged = preservePortalMetadataOnPull(freshlyPulled, map);
  assert.equal(merged.accessKey, customKey);
  assert.equal(merged.portalPassword, '5544');
  assert.equal(merged.portalPasswordHint, 'مخصص');
  assert.equal(merged.phone, '01012345678');
  assert.equal(merged.downloadUsed, 80 * 1024 ** 3);
});

test('buildPublicPortalCatalogPayload.firestoreData strictly matches firestore.rules isValidPortalCatalog keys', () => {
  const ALLOWED_KEYS = new Set([
    'wispName',
    'supportPhone',
    'whatsappSupportPhone',
    'vodafoneCashNumber',
    'instapayHandle',
    'fawryCode',
    'packages',
    'updatedAt',
  ]);

  const sentinel = { _methodName: 'serverTimestamp' };
  const payload = buildPublicPortalCatalogPayload(BASE_CONFIG, DEFAULT_DEMO_PACKAGES, sentinel);
  const { firestoreData } = payload;

  // Verify the wrapper object itself would fail rules (regression guard for the old bug)
  assert.equal('catalog' in payload && 'firestoreData' in payload, true);
  assert.equal('catalog' in firestoreData, false);
  assert.equal('firestoreData' in firestoreData, false);

  // Verify firestoreData has required keys and ONLY allowed keys
  assert.equal(typeof firestoreData.wispName, 'string');
  assert.ok((firestoreData.wispName as string).length >= 1);
  assert.equal(Array.isArray(firestoreData.packages), true);
  assert.equal((firestoreData.packages as unknown[]).length, 3);
  assert.equal(firestoreData.updatedAt, sentinel);
  for (const key of Object.keys(firestoreData)) {
    assert.ok(ALLOWED_KEYS.has(key), `Unexpected Firestore catalog key: ${key}`);
  }
});

test('mergeMikrotikProfilesIntoCatalog preserves hidden (enabled: false) flag and custom prices on repeated auto-sync', () => {
  const adminCustomized = [
    {
      ...DEFAULT_DEMO_PACKAGES[0],
      displayName: 'باقة المنزل المخصّصة',
      priceEgp: 275,
      enabled: false,
    },
  ];
  const umProfiles: UserManProfile[] = [
    {
      id: '*1',
      name: 'Home-10M-150GB',
      nameForUsers: 'Home 10M',
      price: 150,
      rateLimit: '10M/10M',
      transferLimit: 150 * 1024 ** 3,
      validity: '30d',
      startsWhen: 'assigned',
      overrideSharedUsers: '1',
    },
  ];

  const merged = mergeMikrotikProfilesIntoCatalog(umProfiles, adminCustomized);
  assert.equal(merged.added, 0);
  assert.equal(merged.updated, 0);
  assert.equal(merged.packages.length, 1);
  assert.equal(merged.packages[0].priceEgp, 275);
  assert.equal(merged.packages[0].displayName, 'باقة المنزل المخصّصة');
  assert.equal(merged.packages[0].enabled, false);
  assert.equal(shouldPublishCatalogAfterMerge(merged, true), false);
  assert.equal(shouldPublishCatalogAfterMerge(merged, false), true);
});

test('extractPackagesFromPortalProfiles derives unique packages from subscribers without overwriting existing catalog', () => {
  const profiles: PortalProfile[] = [
    makeProfile({
      profile: 'Home-10M-150GB',
      price: '180 ج.م',
      rateLimit: '10M/10M',
      transferLimit: 150 * 1024 ** 3,
    }),
    makeProfile({
      phone: '01099990000',
      umUsername: 'sara_net',
      profile: 'Super-25M-300GB',
      price: '٣٢٠ ج.م',
      rateLimit: '25M/25M',
      transferLimit: 300 * 1024 ** 3,
      validity: '30 يوم',
    }),
    makeProfile({
      phone: '01088880000',
      umUsername: 'ali_net',
      profile: 'Super-25M-300GB',
      price: '320',
    }),
  ];

  const res = extractPackagesFromPortalProfiles(profiles, [DEFAULT_DEMO_PACKAGES[0]]);
  assert.equal(res.added, 1);
  assert.equal(res.packages.length, 2);

  const existing = res.packages.find((p) => p.profileName === 'Home-10M-150GB');
  assert.equal(existing?.priceEgp, 200); // preserved

  const extracted = res.packages.find((p) => p.profileName === 'Super-25M-300GB');
  assert.ok(extracted);
  assert.equal(extracted.priceEgp, 320);
  assert.equal(extracted.speedLabel, '25M/25M');
  assert.equal(extracted.quotaLabel, '300 GB');
  assert.equal(extracted.enabled, true);
});

test('buildFirestorePasswordMigrationPayload strips disallowed/legacy fields and matches firestore.rules allowlist', () => {
  const oldKey = computePortalAccessKey('01012345678', '0000');
  const newKey = computePortalAccessKey('01012345678', '9876');
  const sentinel = { _methodName: 'serverTimestamp' };

  const rawPrev: Record<string, unknown> = {
    accessKey: oldKey,
    customerId: 'cust-01012345678',
    phone: '01012345678',
    fullName: 'أحمد ناصر',
    umUsername: '01012345678',
    umPassword: 'secret-legacy-router-pass',
    portalUrl: 'http://10.10.10.1/user',
    profile: 'Home-10M',
    downloadUsed: 1024,
    uploadUsed: 512,
    transferLimit: 100000,
    uptimeUsed: '1h',
    status: 'active',
    online: true,
    enabled: true,
    lastSyncedAt: '2026-06-10T10:00:00.000Z',
    migratedToKey: 'should-be-stripped',
    unknownLegacyField: 'bad',
  };

  const payload = buildFirestorePasswordMigrationPayload(rawPrev, oldKey, newKey, '9876', sentinel);
  assert.equal(payload.accessKey, newKey);
  assert.equal(payload.previousAccessKey, oldKey);
  assert.equal(payload.portalPassword, '9876');
  assert.equal(payload.portalPasswordHint, 'مخصص');
  assert.equal(payload.enabled, true);
  assert.equal(payload.updatedAt, sentinel);
  assert.equal(payload.umUsername, '01012345678');
  assert.equal(payload.downloadUsed, 1024);
  assert.equal('umPassword' in payload, false);
  assert.equal('migratedToKey' in payload, false);
  assert.equal('unknownLegacyField' in payload, false);
});


