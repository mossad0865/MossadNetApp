import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeOverviewStats,
  computeSnmpRateBps,
  detectBulkClientDrop,
  evaluateDeviceDebounce,
  filterClients,
  filterDevices,
  formatBps,
  formatBytes,
  formatUptime,
  isAgentHeartbeatStale,
  validateDeviceInput,
  type DebounceState,
} from './metrics';
import { DEMO_CLIENTS, DEMO_DEVICE_STATES, DEMO_DEVICES } from '../data/demoSeed';

test('evaluateDeviceDebounce marks DOWN only after 3 consecutive failures and UP after 1 success', () => {
  let state: DebounceState = { status: 'up', consecutiveFailures: 0 };

  let res = evaluateDeviceDebounce(state, false);
  assert.equal(res.next.status, 'up');
  assert.equal(res.changed, false);
  state = res.next;

  res = evaluateDeviceDebounce(state, false);
  assert.equal(res.next.status, 'up');
  assert.equal(res.changed, false);
  state = res.next;

  res = evaluateDeviceDebounce(state, false);
  assert.equal(res.next.status, 'down');
  assert.equal(res.changed, true);
  state = res.next;

  // 1 success recovers immediately
  res = evaluateDeviceDebounce(state, true);
  assert.equal(res.next.status, 'up');
  assert.equal(res.next.consecutiveFailures, 0);
  assert.equal(res.changed, true);
});

test('computeSnmpRateBps calculates normal delta and handles 32-bit counter wrap', () => {
  // Normal: 1,250,000 bytes over 10s = 1,000,000 bps (1 Mbps)
  assert.equal(computeSnmpRateBps(1_000_000, 2_250_000, 10, 32), 1_000_000);

  // 32-bit wrap: 2^32 - 500 -> 500 = 1000 bytes over 1s = 8000 bps
  const nearMax = 2 ** 32 - 500;
  assert.equal(computeSnmpRateBps(nearMax, 500, 1, 32), 8000);
});

test('detectBulkClientDrop detects simultaneous offline drop on a single tower', () => {
  const prev = Array.from({ length: 6 }, (_, i) => ({
    ...DEMO_CLIENTS[0],
    id: `c-${i}`,
    deviceId: 'dev-twr-east',
    online: true,
  }));
  const curr = prev.map((c, i) => ({ ...c, online: i === 0 })); // 5 dropped
  const drops = detectBulkClientDrop(prev, curr, 5);
  assert.equal(drops.length, 1);
  assert.equal(drops[0].deviceId, 'dev-twr-east');
  assert.equal(drops[0].droppedCount, 5);
});

test('isAgentHeartbeatStale triggers when heartbeat exceeds 2 minutes', () => {
  const now = Date.parse('2026-12-13T12:00:00Z');
  assert.equal(isAgentHeartbeatStale('2026-12-13T11:59:00Z', now), false);
  assert.equal(isAgentHeartbeatStale('2026-12-13T11:57:30Z', now), true);
  assert.equal(isAgentHeartbeatStale(null, now), true);
});

test('validateDeviceInput rejects invalid IP and empty required fields', () => {
  assert.ok(
    validateDeviceInput({
      name: '',
      ip: '10.10.0.1',
      type: 'mikrotik',
      role: 'core',
      site: 'Main',
      pollMode: 'api',
      enabled: true,
    })
  );
  assert.ok(
    validateDeviceInput({
      name: 'Router',
      ip: '999.999.1.1',
      type: 'mikrotik',
      role: 'core',
      site: 'Main',
      pollMode: 'api',
      enabled: true,
    })
  );
  assert.equal(
    validateDeviceInput({
      name: 'RB4011-Test',
      ip: '10.10.50.1',
      type: 'mikrotik',
      role: 'tower',
      site: 'برج الغرب',
      pollMode: 'api',
      enabled: true,
    }),
    null
  );
});

test('formatting and filtering helpers behave deterministically', () => {
  assert.equal(formatBps(1_500_000_000), '1.50 Gbps');
  assert.equal(formatBytes(2 * 1024 ** 3), '2.00 GB');
  assert.equal(formatUptime(90_000), '1ي 1س');

  const stats = computeOverviewStats(DEMO_DEVICES, DEMO_DEVICE_STATES);
  assert.equal(stats.total, DEMO_DEVICES.length);
  assert.equal(stats.down, 2);

  const northOnly = filterDevices(DEMO_DEVICES, DEMO_DEVICE_STATES, {
    search: '',
    site: 'برج الشمال',
    role: 'all',
    type: 'all',
    status: 'all',
  });
  assert.ok(northOnly.length >= 3);
  assert.ok(northOnly.every((d) => d.site === 'برج الشمال'));

  const weakClients = filterClients(DEMO_CLIENTS, {
    search: '',
    kind: 'all',
    status: 'all',
    weakSignalOnly: true,
    signalThresholdDbm: -75,
  });
  assert.ok(weakClients.length >= 3);
  assert.ok(weakClients.every((c) => (c.signalDbm ?? 0) <= -75));
});
