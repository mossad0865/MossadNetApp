import test from 'node:test';
import assert from 'node:assert/strict';
import {
  formatV7UserComment,
  parseV7UserComment,
  portalProfileToUserManInput,
  preservePortalMetadataOnPull,
  splitFullNameForUserMan,
} from './usermanMeta';
import type { PortalProfile } from '../types/netwatch';

test('splitFullNameForUserMan splits Arabic multi-part names cleanly for MikroTik v6', () => {
  assert.deepEqual(splitFullNameForUserMan('أحمد ناصر محمود'), {
    firstName: 'أحمد',
    lastName: 'ناصر محمود',
  });
  assert.deepEqual(splitFullNameForUserMan('كريم'), {
    firstName: 'كريم',
    lastName: '',
  });
  assert.deepEqual(splitFullNameForUserMan('   '), {
    firstName: '',
    lastName: '',
  });
});

test('formatV7UserComment and parseV7UserComment round-trip fullName, phone, location, and comment', () => {
  const encoded = formatV7UserComment({
    fullName: 'أحمد ناصر محمود',
    phone: '01012345678',
    location: 'شارع الجمهورية — برج 4',
    comment: 'دفع يوم 5 من كل شهر',
  });
  const decoded = parseV7UserComment(encoded);
  assert.equal(decoded.fullName, 'أحمد ناصر محمود');
  assert.equal(decoded.phone, '01012345678');
  assert.equal(decoded.location, 'شارع الجمهورية — برج 4');
  assert.equal(decoded.comment, 'دفع يوم 5 من كل شهر');
});

test('parseV7UserComment extracts plain phone and name from legacy unstructured comments', () => {
  const decoded = parseV7UserComment('سارة عبدالرحمن - 01198765432');
  assert.equal(decoded.phone, '01198765432');
  assert.equal(decoded.fullName, 'سارة عبدالرحمن');
});

test('portalProfileToUserManInput maps PortalProfile fields accurately', () => {
  const profile: PortalProfile = {
    accessKey: 'a'.repeat(48),
    customerId: 'cust_ahmed',
    phone: '01055556666',
    fullName: 'أحمد ناصر محمود',
    location: 'برج النيل',
    comment: 'عميل VIP',
    umUsername: 'ahmed.nasser',
    umPassword: 'secret',
    portalUrl: 'http://10.10.10.1/user',
    profile: '10M-Monthly',
    rateLimit: '4M/10M',
    downloadUsed: 0,
    uploadUsed: 0,
    transferLimit: 0,
    uptimeUsed: '0s',
    status: 'active',
    online: false,
    enabled: true,
    lastSyncedAt: '2026-12-16T00:00:00Z',
  };

  const payload = portalProfileToUserManInput(profile, 'ahmed.old');
  assert.equal(payload.umUsername, 'ahmed.nasser');
  assert.equal(payload.previousUsername, 'ahmed.old');
  assert.equal(payload.firstName, 'أحمد');
  assert.equal(payload.lastName, 'ناصر محمود');
  assert.equal(payload.phone, '01055556666');
  assert.equal(payload.location, 'برج النيل');
  assert.equal(payload.comment, 'عميل VIP');
  assert.equal(payload.enabled, true);
});

test('preservePortalMetadataOnPull keeps existing phone/comment if MikroTik field is blank but prefers MikroTik when non-empty', () => {
  const existing: PortalProfile = {
    accessKey: 'a'.repeat(48),
    customerId: 'cust_ahmed',
    phone: '01011112222',
    fullName: 'أحمد ناصر',
    location: 'الشارع الرئيسي',
    comment: 'ملاحظة محفوظة',
    umUsername: 'ahmed.nasser',
    umPassword: '123',
    portalUrl: 'http://10.10.10.1/user',
    profile: '10M',
    rateLimit: '10M',
    downloadUsed: 10,
    uploadUsed: 5,
    transferLimit: 100,
    uptimeUsed: '1h',
    status: 'active',
    online: true,
    enabled: true,
    lastSyncedAt: '2026-12-15T00:00:00Z',
  };
  const map = new Map([[existing.umUsername, existing]]);

  const blankIncoming: PortalProfile = {
    ...existing,
    phone: '',
    location: '',
    comment: '',
  };
  const preserved = preservePortalMetadataOnPull(blankIncoming, map);
  assert.equal(preserved.phone, '01011112222');
  assert.equal(preserved.location, 'الشارع الرئيسي');
  assert.equal(preserved.comment, 'ملاحظة محفوظة');

  const updatedIncoming: PortalProfile = {
    ...existing,
    phone: '01099998888',
    comment: 'محدث من الميكروتيك',
  };
  const preferred = preservePortalMetadataOnPull(updatedIncoming, map);
  assert.equal(preferred.phone, '01099998888');
  assert.equal(preferred.comment, 'محدث من الميكروتيك');

  // Self-paused subscriber stays marked customerPaused while disabled in MikroTik, and keeps portal enabled
  const pausedExisting: PortalProfile = {
    ...existing,
    status: 'disabled',
    customerPaused: true,
    enabled: true,
  };
  const pausedMap = new Map([[pausedExisting.umUsername, pausedExisting]]);
  const stillDisabledPull = preservePortalMetadataOnPull(
    { ...existing, status: 'disabled', online: false },
    pausedMap
  );
  assert.equal(stillDisabledPull.customerPaused, true);
  assert.equal(stillDisabledPull.enabled, true);
  assert.equal(portalProfileToUserManInput(stillDisabledPull).enabled, false);

  // Once re-enabled in MikroTik, customerPaused clears automatically
  const resumedPull = preservePortalMetadataOnPull(
    { ...existing, status: 'active', online: true },
    pausedMap
  );
  assert.equal(resumedPull.customerPaused, false);
  assert.equal(portalProfileToUserManInput(resumedPull).enabled, true);
});

test('preservePortalMetadataOnPull keeps existing endTime, validity, price, and GPS when MikroTik omits them', () => {
  const existing: PortalProfile = {
    accessKey: 'b'.repeat(48),
    customerId: 'cust_sara',
    phone: '01022223333',
    fullName: 'سارة علي',
    umUsername: 'sara.ali',
    umPassword: '123',
    portalUrl: 'http://10.10.10.1/user',
    profile: '20M-Monthly',
    rateLimit: '5M/20M',
    price: '250 ج.م',
    validity: '4w2d',
    endTime: '2027-01-27 16:00:00',
    lat: 30.0444,
    lng: 31.2357,
    downloadUsed: 100,
    uploadUsed: 50,
    transferLimit: 0,
    uptimeUsed: '2h',
    status: 'active',
    online: true,
    enabled: true,
    lastSyncedAt: '2026-12-28T00:00:00Z',
  };
  const map = new Map([[existing.umUsername, existing]]);

  // Simulate RouterOS v6 pull where end-time, validity, price, and GPS are absent
  const v6Pull: PortalProfile = {
    ...existing,
    endTime: undefined,
    validity: undefined,
    price: undefined,
    rateLimit: '',
    lat: undefined,
    lng: undefined,
  };
  const preserved = preservePortalMetadataOnPull(v6Pull, map);
  assert.equal(preserved.endTime, '2027-01-27 16:00:00');
  assert.equal(preserved.validity, '4w2d');
  assert.equal(preserved.price, '250 ج.م');
  assert.equal(preserved.rateLimit, '5M/20M');
  assert.equal(preserved.lat, 30.0444);
  assert.equal(preserved.lng, 31.2357);

  // When MikroTik returns a real new endTime (e.g. RouterOS v7 renewal), prefer the new one
  const v7Renewed = preservePortalMetadataOnPull(
    { ...v6Pull, endTime: '2027-02-26 16:00:00', validity: '30d' },
    map
  );
  assert.equal(v7Renewed.endTime, '2027-02-26 16:00:00');
  assert.equal(v7Renewed.validity, '30d');

  // When MikroTik returns "unlimited" for validity on the same profile, keep previously known concrete validity
  const unlimitedPull = preservePortalMetadataOnPull(
    { ...v6Pull, validity: 'unlimited' },
    map
  );
  assert.equal(unlimitedPull.validity, '4w2d');

  // When the subscriber changed to a different profile with blank endTime/price/rateLimit, do NOT carry over stale old-profile values
  const switchedProfile = preservePortalMetadataOnPull(
    { ...v6Pull, profile: '50M-VIP', endTime: undefined, price: undefined, rateLimit: '' },
    map
  );
  assert.equal(switchedProfile.endTime, undefined);
  assert.equal(switchedProfile.price, undefined);
  assert.equal(switchedProfile.rateLimit, '');
});
