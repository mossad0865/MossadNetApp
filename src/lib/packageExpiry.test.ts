import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeEndTimeFromDuration,
  evaluatePackageExpiry,
  extractLatestV6PaymentByUser,
  formatExpiryDateDisplay,
  formatMikrotikValidityArabic,
  parseMikrotikDate,
  parseMikrotikDurationMs,
  pickEffectiveValidity,
  resolveMikrotikUserEndTime,
  selectBestV7UserProfiles,
} from './packageExpiry';
import { preservePortalMetadataOnPull } from './usermanMeta';
import type { PortalProfile } from '../types/netwatch';

test('parseMikrotikDate parses RouterOS v6/v7 classic, ISO, SQL, and DMY date formats cleanly', () => {
  const ros6 = parseMikrotikDate('dec/31/2026 23:59:00');
  assert.ok(ros6);
  assert.equal(formatExpiryDateDisplay(ros6), '2026/12/31');

  const ros7 = parseMikrotikDate('2027-01-15 14:30:00');
  assert.ok(ros7);
  assert.equal(formatExpiryDateDisplay(ros7), '2027/01/15');

  const dmy = parseMikrotikDate('05/02/2027');
  assert.ok(dmy);
  assert.equal(formatExpiryDateDisplay(dmy), '2027/02/05');

  const arabicDigits = parseMikrotikDate('٢٠٢٧-٠٣-٢٠ ١٢:٠٠:٠٠');
  assert.ok(arabicDigits);
  assert.equal(formatExpiryDateDisplay(arabicDigits), '2027/03/20');

  assert.equal(parseMikrotikDate('unlimited'), null);
  assert.equal(parseMikrotikDate('none'), null);
  assert.equal(parseMikrotikDate('غير محدد'), null);
  assert.equal(parseMikrotikDate('Not known'), null);
  assert.equal(parseMikrotikDate('unknown'), null);
  assert.equal(parseMikrotikDate('Not set'), null);

  const dotDate = parseMikrotikDate('2027.04.15 10:20:30');
  assert.ok(dotDate);
  assert.equal(formatExpiryDateDisplay(dotDate), '2027/04/15');

  const monthSpace = parseMikrotikDate('mar 28 2027 14:30:00');
  assert.ok(monthSpace);
  assert.equal(formatExpiryDateDisplay(monthSpace), '2027/03/28');
});

test('parseMikrotikDurationMs parses RouterOS durations and Arabic labels accurately', () => {
  const DAY = 24 * 60 * 60 * 1000;
  assert.equal(parseMikrotikDurationMs('30d'), 30 * DAY);
  assert.equal(parseMikrotikDurationMs('4w2d'), 30 * DAY);
  assert.equal(parseMikrotikDurationMs('1w3d 12:00:00'), 10 * DAY + 12 * 3600 * 1000);
  assert.equal(parseMikrotikDurationMs('18d12h30m'), 18 * DAY + 12.5 * 3600 * 1000);
  assert.equal(parseMikrotikDurationMs('30 يوم'), 30 * DAY);
  assert.equal(parseMikrotikDurationMs('أسبوع'), 7 * DAY);
  assert.equal(parseMikrotikDurationMs('شهر'), 30 * DAY);
  assert.equal(parseMikrotikDurationMs('unlimited'), null);
  assert.equal(parseMikrotikDurationMs('0s'), null);
});

test('selectBestV7UserProfiles picks active profile while aggregating furthest expiry across stacked packages', () => {
  const rows = [
    { user: 'Ahmed', profile: 'Old-10M', state: 'used', endTime: '2026-01-01 00:00:00' },
    { user: 'ahmed', profile: 'Home-20M', state: 'running-active', endTime: '2027-01-20 23:59:00' },
    { user: 'ahmed', profile: 'Home-20M', state: 'waiting', endTime: '2027-02-19 23:59:00' },
    { user: 'ahmed', profile: 'Home-20M', state: 'waiting', endTime: '2027-03-21 23:59:00' },
    { user: 'SARA', profile: 'Home-10M', state: 'waiting', endTime: '' },
  ];

  const map = selectBestV7UserProfiles(rows);
  assert.equal(map.get('ahmed')?.profile, 'Home-20M');
  assert.equal(map.get('ahmed')?.state, 'running-active');
  assert.equal(map.get('ahmed')?.endTime, '2027-03-21 23:59:00');
  assert.equal(map.get('sara')?.profile, 'Home-10M');
  assert.equal(map.get('sara')?.endTime, '');

  // Queued waiting profiles without explicit end-time extend an active row's real end-time
  const queuedRows = [
    { user: 'omar', profile: 'Home-10M', state: 'running-active', endTime: '2027-01-20 12:00:00' },
    { user: 'omar', profile: 'Home-10M', state: 'waiting', endTime: '' },
    { user: 'omar', profile: 'Home-10M', state: 'waiting', endTime: '' },
  ];
  const validityMap = new Map<string, string>([['home-10m', '30d']]);
  const queuedMap = selectBestV7UserProfiles(queuedRows, validityMap);
  assert.equal(queuedMap.get('omar')?.endTime, '2027-03-21 12:00:00');
});

test('resolveMikrotikUserEndTime prioritizes direct MikroTik fields and uses v6 payment+validity fallback only when profile is active', () => {
  const nowMs = new Date(2026, 11, 28, 12, 0, 0).getTime(); // 2026-12-28 12:00:00

  // 1. till-time takes top priority over actual-profile-end-time, v7 end-time, and payment fallback
  const tillWins = resolveMikrotikUserEndTime({
    userRow: {
      'till-time': 'mar/28/2027 14:30:00',
      'actual-profile-end-time': 'jan/10/2027 18:00:00',
      'actual-profile': '10M-Month',
    },
    v7UserProfile: { endTime: 'jan/20/2027 23:59:00', state: 'running-active' },
    profileValidity: '30d',
    latestV6Payment: new Date(2026, 11, 20, 14, 30, 0),
    nowMs,
  });
  assert.equal(tillWins, '2027-03-28 14:30:00');

  // 2. RouterOS v7 direct end-time
  const v7 = resolveMikrotikUserEndTime({
    userRow: {},
    v7UserProfile: { endTime: 'jan/20/2027 23:59:00', state: 'running-active' },
    nowMs,
  });
  assert.equal(v7, '2027-01-20 23:59:00');

  // 3. RouterOS v6 actual-profile-end-time
  const v6Direct = resolveMikrotikUserEndTime({
    userRow: { 'actual-profile-end-time': 'jan/10/2027 18:00:00' },
    nowMs,
  });
  assert.equal(v6Direct, '2027-01-10 18:00:00');

  // 4. Must NOT fabricate from left-time or start-time alone, nor from payment when user has no active profile
  assert.equal(
    resolveMikrotikUserEndTime({
      userRow: { 'actual-profile-left': '10d', 'start-time': '2026-12-20 08:00:00' },
      profileValidity: '30d',
      latestV6Payment: new Date(2026, 11, 20, 14, 30, 0),
      nowMs,
    }),
    ''
  );

  // 5. RouterOS v6 Port 8728 fallback: active actual-profile + latestV6Payment + finite validity
  const v6PaymentFallback = resolveMikrotikUserEndTime({
    userRow: { username: 'ahmed', 'actual-profile': '10M-Month' },
    profileValidity: '30d',
    latestV6Payment: new Date(2026, 11, 20, 14, 30, 0),
    nowMs,
  });
  assert.equal(v6PaymentFallback, '2027-01-19 14:30:00');

  // 6. Unlimited literal
  const unlim = resolveMikrotikUserEndTime({
    userRow: { 'till-time': 'unlimited' },
    nowMs,
  });
  assert.equal(unlim, 'unlimited');
});

test('evaluatePackageExpiry calculates live remaining days, Arabic grammar, urgency tones, and renewal fallback when MikroTik endTime is blank', () => {
  const nowMs = new Date(2026, 11, 28, 10, 0, 0).getTime(); // 2026-12-28 10:00

  // Active (18 days left)
  const active = evaluatePackageExpiry({ endTime: '2027-01-15 23:59:00', nowMs });
  assert.equal(active.status, 'active');
  assert.equal(active.daysRemaining, 18);
  assert.equal(active.headline, 'باقي 18 يوم');
  assert.equal(active.formattedDate, '2027/01/15');
  assert.equal(active.tone, 'emerald');
  assert.equal(active.isEstimated, false);
  assert.equal(active.source, 'mikrotik');

  // Stacked packages (90 days left -> 3 months ahead)
  const stacked = evaluatePackageExpiry({ endTime: '2027-03-28 23:59:00', nowMs });
  assert.equal(stacked.status, 'active');
  assert.equal(stacked.daysRemaining, 90);
  assert.equal(stacked.formattedDate, '2027/03/28');
  assert.equal(stacked.isEstimated, false);

  // Expiring soon (3 days left)
  const soon = evaluatePackageExpiry({ endTime: '2026-12-31 23:59:00', nowMs });
  assert.equal(soon.status, 'expiring_soon');
  assert.equal(soon.daysRemaining, 3);
  assert.equal(soon.headline, 'باقي 3 أيام');
  assert.equal(soon.tone, 'amber');

  // 1 day left
  const oneDay = evaluatePackageExpiry({ endTime: '2026-12-29 23:59:00', nowMs });
  assert.equal(oneDay.headline, 'باقي يوم واحد');

  // Expires today
  const today = evaluatePackageExpiry({ endTime: '2026-12-28 23:59:00', nowMs });
  assert.equal(today.status, 'expires_today');
  assert.equal(today.daysRemaining, 0);
  assert.equal(today.headline, 'تنتهي اليوم');
  assert.equal(today.tone, 'amber');

  // Expired 2 days ago
  const expired = evaluatePackageExpiry({ endTime: '2026-12-26 09:00:00', nowMs });
  assert.equal(expired.status, 'expired');
  assert.equal(expired.headline, 'منتهية منذ يومين');
  assert.equal(expired.tone, 'rose');

  // Blank endTime + no renewedAt remains unknown
  const unknown = evaluatePackageExpiry({
    endTime: '',
    validity: '30d',
    nowMs,
  });
  assert.equal(unknown.status, 'unknown');
  assert.equal(unknown.isEstimated, false);
  assert.equal(unknown.source, 'none');

  // Blank endTime + approved renewal timestamp computes expiry from renewal + validity
  const fromRenewal = evaluatePackageExpiry({
    endTime: '',
    validity: '30d',
    renewedAt: '2026-12-20 10:00:00',
    nowMs,
  });
  assert.equal(fromRenewal.status, 'active');
  assert.equal(fromRenewal.daysRemaining, 22);
  assert.equal(fromRenewal.formattedDate, '2027/01/19');
  assert.equal(fromRenewal.isEstimated, true);
  assert.equal(fromRenewal.source, 'renewal');

  // Direct MikroTik endTime always wins over renewedAt
  const directWins = evaluatePackageExpiry({
    endTime: '2027-02-10 23:59:00',
    validity: '30d',
    renewedAt: '2026-12-20 10:00:00',
    nowMs,
  });
  assert.equal(directWins.formattedDate, '2027/02/10');
  assert.equal(directWins.source, 'mikrotik');
  assert.equal(directWins.isEstimated, false);

  // Helper sanity check
  assert.equal(computeEndTimeFromDuration('30d', nowMs), '2027-01-27 10:00:00');
});

test('preservePortalMetadataOnPull preserves existing endTime and validity when MikroTik returns blank, and prefers fresh endTime when non-empty', () => {
  const prev: PortalProfile = {
    accessKey: 'a'.repeat(48),
    customerId: 'cust_1',
    phone: '01012345678',
    fullName: 'أحمد',
    umUsername: 'ahmed',
    umPassword: '',
    portalUrl: 'http://10.10.10.1/user',
    profile: 'Home-10M',
    rateLimit: '10M/10M',
    validity: '30d',
    endTime: '2027-01-20 23:59:00',
    downloadUsed: 0,
    uploadUsed: 0,
    transferLimit: 0,
    uptimeUsed: '0s',
    status: 'active',
    online: false,
    enabled: true,
    lastSyncedAt: '2026-12-28T00:00:00.000Z',
  };
  const map = new Map<string, PortalProfile>([['ahmed', prev]]);

  const blankPull = preservePortalMetadataOnPull({ ...prev, endTime: '', validity: '' }, map);
  assert.equal(blankPull.endTime, '2027-01-20 23:59:00');
  assert.equal(blankPull.validity, '30d');

  const freshPull = preservePortalMetadataOnPull(
    { ...prev, endTime: '2027-02-20 23:59:00', validity: '30d' },
    map
  );
  assert.equal(freshPull.endTime, '2027-02-20 23:59:00');
});

test('formatMikrotikValidityArabic formats RouterOS and Arabic durations cleanly and round-trips with parseMikrotikDurationMs', () => {
  const DAY = 24 * 60 * 60 * 1000;
  const HOUR = 60 * 60 * 1000;
  assert.equal(formatMikrotikValidityArabic('4w2d'), '30 يوم');
  assert.equal(formatMikrotikValidityArabic('30d'), '30 يوم');
  assert.equal(formatMikrotikValidityArabic('1w'), '7 أيام');
  assert.equal(formatMikrotikValidityArabic('2d'), 'يومان');
  assert.equal(formatMikrotikValidityArabic('1d'), 'يوم واحد');
  assert.equal(formatMikrotikValidityArabic('12h'), '12 ساعة');
  assert.equal(formatMikrotikValidityArabic('2h'), 'ساعتان');
  assert.equal(formatMikrotikValidityArabic('1h'), 'ساعة واحدة');
  assert.equal(formatMikrotikValidityArabic('unlimited'), 'مفتوحة');
  assert.equal(formatMikrotikValidityArabic('غير محدد'), '');

  // Lossless round-trip into parseMikrotikDurationMs
  assert.equal(parseMikrotikDurationMs(formatMikrotikValidityArabic('4w2d')), 30 * DAY);
  assert.equal(parseMikrotikDurationMs(formatMikrotikValidityArabic('2d')), 2 * DAY);
  assert.equal(parseMikrotikDurationMs(formatMikrotikValidityArabic('1d')), DAY);
  assert.equal(parseMikrotikDurationMs(formatMikrotikValidityArabic('2h')), 2 * HOUR);
  assert.equal(parseMikrotikDurationMs(formatMikrotikValidityArabic('1h')), HOUR);
});

test('pickEffectiveValidity skips unlimited/blank literals when a concrete fallback exists', () => {
  assert.equal(pickEffectiveValidity('unlimited', '30 يوم'), '30 يوم');
  assert.equal(pickEffectiveValidity('غير محدد', '0s', '4w2d'), '4w2d');
  assert.equal(pickEffectiveValidity('unlimited', 'غير محدد'), 'unlimited');
  assert.equal(pickEffectiveValidity('', 'none', undefined), '');
});

test('extractLatestV6PaymentByUser extracts latest payment date without affecting resolveMikrotikUserEndTime', () => {
  const payments = [
    { user: 'Ahmed', 'trans-end': 'nov/15/2026 10:00:00' },
    { user: 'ahmed', 'trans-end': 'dec/20/2026 14:30:00' },
    { username: 'sara', time: 'dec/25/2026 09:00:00' },
  ];
  const latestMap = extractLatestV6PaymentByUser(payments);
  assert.equal(latestMap.size, 2);

  // Payment history must NOT fabricate package expiry
  const endTime = resolveMikrotikUserEndTime({
    userRow: { username: 'ahmed' },
    profileValidity: '4w2d',
    latestV6Payment: latestMap.get('ahmed'),
  });
  assert.equal(endTime, '');
});

test('evaluatePackageExpiry uses consistent calendar days for recently expired packages', () => {
  // Expired yesterday at 23:59, checked today at 08:00 (~8 hours later) => "منتهية منذ يوم"
  const morningNow = new Date(2026, 11, 28, 8, 0, 0).getTime();
  const expiredYesterday = evaluatePackageExpiry({
    endTime: '2026-12-27 23:59:00',
    nowMs: morningNow,
  });
  assert.equal(expiredYesterday.status, 'expired');
  assert.equal(expiredYesterday.daysRemaining, -1);
  assert.equal(expiredYesterday.headline, 'منتهية منذ يوم');

  // Expired earlier today at 06:00, checked today at 08:00 => "منتهية اليوم"
  const expiredEarlierToday = evaluatePackageExpiry({
    endTime: '2026-12-28 06:00:00',
    nowMs: morningNow,
  });
  assert.equal(expiredEarlierToday.status, 'expired');
  assert.equal(expiredEarlierToday.daysRemaining, 0);
  assert.equal(expiredEarlierToday.headline, 'منتهية اليوم');
});
