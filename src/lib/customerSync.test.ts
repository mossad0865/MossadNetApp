import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CUSTOMER_REFRESH_INTERVAL_OPTIONS,
  DEFAULT_CUSTOMER_AUTO_REFRESH,
  formatCountdownArabic,
  MIN_REFRESH_ORDER_GAP_MS,
  sanitizeAutoRefreshPref,
  shouldThrottleRefreshOrder,
} from './customerSync';

test('CUSTOMER_REFRESH_INTERVAL_OPTIONS includes 30s, 1m, 5m, and 30m intervals', () => {
  const values = CUSTOMER_REFRESH_INTERVAL_OPTIONS.map((o) => o.value);
  assert.deepEqual(values, [30, 60, 300, 1800]);
});

test('sanitizeAutoRefreshPref validates allowed intervals and falls back safely', () => {
  assert.deepEqual(sanitizeAutoRefreshPref(null), DEFAULT_CUSTOMER_AUTO_REFRESH);
  assert.deepEqual(
    sanitizeAutoRefreshPref({ enabled: false, intervalSec: 30 }),
    { enabled: false, intervalSec: 30 }
  );
  assert.deepEqual(
    sanitizeAutoRefreshPref({ enabled: true, intervalSec: 1800 }),
    { enabled: true, intervalSec: 1800 }
  );
  assert.deepEqual(
    sanitizeAutoRefreshPref({ enabled: true, intervalSec: 999 as unknown as 60 }),
    { enabled: true, intervalSec: 60 }
  );
});

test('formatCountdownArabic formats seconds and minutes cleanly', () => {
  assert.equal(formatCountdownArabic(0), '0 ث');
  assert.equal(formatCountdownArabic(28), '28 ث');
  assert.equal(formatCountdownArabic(60), '1 د');
  assert.equal(formatCountdownArabic(65), '1 د 05 ث');
  assert.equal(formatCountdownArabic(1800), '30 د');
  assert.equal(formatCountdownArabic(-4), '0 ث');
});

test('shouldThrottleRefreshOrder prevents duplicate rapid Firestore refresh orders', () => {
  const now = 1_700_000_000_000;
  assert.equal(shouldThrottleRefreshOrder(0, now), false);
  assert.equal(shouldThrottleRefreshOrder(now - 3_000, now), true);
  assert.equal(shouldThrottleRefreshOrder(now - MIN_REFRESH_ORDER_GAP_MS, now), false);
  assert.equal(shouldThrottleRefreshOrder(now - 25_000, now), false);
});
