import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeEndTimeFromValidity,
  formatPackageExpiryArabic,
  formatPackageValidityArabic,
  parseMikrotikValidityToSeconds,
  parseRouterOsDate,
} from './packageExpiry';

test('parseMikrotikValidityToSeconds parses RouterOS v6/v7 durations and Arabic labels', () => {
  assert.equal(parseMikrotikValidityToSeconds('4w2d'), 30 * 86400);
  assert.equal(parseMikrotikValidityToSeconds('30d'), 30 * 86400);
  assert.equal(parseMikrotikValidityToSeconds('1w'), 7 * 86400);
  assert.equal(parseMikrotikValidityToSeconds('1d 12:00:00'), 36 * 3600);
  assert.equal(parseMikrotikValidityToSeconds('30 يوم'), 30 * 86400);
  assert.equal(parseMikrotikValidityToSeconds('شهر'), 30 * 86400);
  assert.equal(parseMikrotikValidityToSeconds('unlimited'), 0);
  assert.equal(parseMikrotikValidityToSeconds('0s'), 0);
});

test('formatPackageValidityArabic turns MikroTik duration codes into Arabic labels', () => {
  assert.equal(formatPackageValidityArabic('4w2d'), '30 يوم');
  assert.equal(formatPackageValidityArabic('1w'), '7 أيام');
  assert.equal(formatPackageValidityArabic('1d'), 'يوم واحد');
  assert.equal(formatPackageValidityArabic('2d'), 'يومان');
  assert.equal(formatPackageValidityArabic('unlimited'), 'غير محدود');
});

test('parseRouterOsDate parses v6, v7, and ISO dates accurately', () => {
  const v6 = parseRouterOsDate('dec/28/2026 14:30:00');
  assert.ok(v6);
  assert.equal(v6.getFullYear(), 2026);
  assert.equal(v6.getMonth(), 11);
  assert.equal(v6.getDate(), 28);
  assert.equal(v6.getHours(), 14);
  assert.equal(v6.getMinutes(), 30);

  const v7 = parseRouterOsDate('2027-01-15 09:05:00');
  assert.ok(v7);
  assert.equal(v7.getFullYear(), 2027);
  assert.equal(v7.getMonth(), 0);
  assert.equal(v7.getDate(), 15);

  assert.equal(parseRouterOsDate('not-yet-running'), null);
  assert.equal(parseRouterOsDate('unlimited'), null);
});

test('computeEndTimeFromValidity adds package duration cleanly', () => {
  const start = new Date(2026, 11, 1, 10, 0, 0); // 2026-12-01 10:00
  assert.equal(computeEndTimeFromValidity('4w2d', start), '2026-12-31 10:00');
  assert.equal(computeEndTimeFromValidity('unlimited', start), '');
  assert.equal(computeEndTimeFromValidity('', start, 30), '2026-12-31 10:00');
});

test('formatPackageExpiryArabic renders countdowns, warnings, expired, and validity fallbacks', () => {
  const now = new Date(2026, 11, 28, 12, 0, 0);

  const ok = formatPackageExpiryArabic('2027-01-17 12:00', '30d', now);
  assert.equal(ok.hasDate, true);
  assert.equal(ok.tone, 'ok');
  assert.equal(ok.remainingLabel, 'متبقي 20 يوم');

  const warn = formatPackageExpiryArabic('2026-12-30 12:00', '30d', now);
  assert.equal(warn.tone, 'warning');
  assert.equal(warn.remainingLabel, 'متبقي يومان');

  const exp = formatPackageExpiryArabic('2026-12-25 12:00', '30d', now);
  assert.equal(exp.tone, 'expired');
  assert.ok(exp.remainingLabel.includes('منتهية'));

  const notStarted = formatPackageExpiryArabic('not-yet-running', '4w2d', now);
  assert.equal(notStarted.dateLabel, 'يبدأ عند أول اتصال');
  assert.equal(notStarted.remainingLabel, 'المدة: 30 يوم');

  const fallback = formatPackageExpiryArabic('', '4w2d', now);
  assert.equal(fallback.hasDate, false);
  assert.equal(fallback.dateLabel, 'مدة الباقة: 30 يوم');
});
