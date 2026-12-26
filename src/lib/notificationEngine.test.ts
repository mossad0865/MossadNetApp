import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_NOTIFICATION_PREFS,
  buildAdminSnapshotNotifications,
  buildCustomerSnapshotNotifications,
  clearReadNotifications,
  countUnreadNotifications,
  markAllNotificationsRead,
  markNotificationRead,
  mergeIncomingNotifications,
  normalizeNotificationPrefs,
  type CustomerControlOrderSnapshot,
} from './notificationEngine';
import type {
  BillingInvoice,
  NetworkAlert,
  NetworkAnnouncement,
  PortalProfile,
  RenewalRequest,
  SupportTicket,
} from '../types/netwatch';

const NOW_ISO = '2026-05-10T12:00:00.000Z';
const NOW_MS = Date.parse(NOW_ISO);

function makeProfile(overrides: Partial<PortalProfile> = {}): PortalProfile {
  return {
    accessKey: '01012345678',
    customerId: 'cust_1',
    umUsername: 'ahmed_5678',
    umPassword: '123',
    portalUrl: 'http://192.168.88.1/user',
    rateLimit: '20M/5M',
    fullName: 'أحمد محمود',
    phone: '01012345678',
    profile: 'باقة 20 ميجا',
    price: '220',
    status: 'active',
    enabled: true,
    online: true,
    downloadUsed: 10 * 1024 ** 3,
    uploadUsed: 2 * 1024 ** 3,
    transferLimit: 100 * 1024 ** 3,
    uptimeUsed: '10h',
    endTime: '2026-06-01',
    lastSyncedAt: NOW_ISO,
    ...overrides,
  };
}

test('buildAdminSnapshotNotifications covers alerts, renewals, tickets, overdue billing, and stale agent', () => {
  const alerts: NetworkAlert[] = [
    {
      id: 'a1',
      deviceId: 'd1',
      deviceName: 'برج الميدان',
      level: 'critical',
      kind: 'device_down',
      message: 'انقطاع الجهاز بالكامل',
      ts: NOW_ISO,
    },
    {
      id: 'a2',
      deviceId: 'd2',
      deviceName: 'راوتر فرعي',
      level: 'warning',
      kind: 'high_cpu',
      message: 'معالج مرتفع',
      ts: NOW_ISO,
      resolvedAt: NOW_ISO, // resolved — must be excluded
    },
  ];

  const renewals: RenewalRequest[] = [
    {
      id: 'r1',
      accessKey: '01012345678',
      umUsername: 'ahmed',
      customerName: 'أحمد علي',
      phone: '01012345678',
      requestedProfile: 'باقة 20 ميجا',
      amountEgp: 220,
      paymentMethod: 'vodafone_cash',
      status: 'pending',
      createdAt: NOW_ISO,
    },
    {
      id: 'r2',
      accessKey: '01099999999',
      umUsername: 'sara',
      customerName: 'سارة حسن',
      phone: '01099999999',
      requestedProfile: 'باقة 30 ميجا',
      amountEgp: 300,
      paymentMethod: 'instapay',
      status: 'approved',
      executionStatus: 'completed',
      createdAt: NOW_ISO,
    },
  ];

  const tickets: SupportTicket[] = [
    {
      id: 't1',
      accessKey: '01012345678',
      umUsername: 'ahmed',
      customerName: 'أحمد علي',
      phone: '01012345678',
      category: 'no_internet',
      description: 'الإنترنت فاصل تماماً منذ ساعة',
      status: 'open',
      createdAt: NOW_ISO,
      updatedAt: NOW_ISO,
    },
  ];

  const invoices: BillingInvoice[] = [
    {
      id: 'inv1',
      customerName: 'كريم طارق',
      umUsername: 'kareem_1',
      phone: '0111',
      packageName: '20M',
      amountEgp: 250,
      paidAmountEgp: 50,
      status: 'overdue',
      paymentMethod: 'cash',
      settledToAdmin: false,
      dueDate: '2026-05-01',
      createdAt: NOW_ISO,
    },
  ];

  const items = buildAdminSnapshotNotifications({
    alerts,
    renewalRequests: renewals,
    supportTickets: tickets,
    invoices,
    agentHeartbeat: {
      agentId: 'openwrt-main',
      hostname: 'openwrt-ap',
      version: '2.0.0',
      mode: 'live',
      paused: false,
      lastHeartbeat: new Date(NOW_MS - 10 * 60 * 1000).toISOString(), // 10 min stale
      devicesMonitored: 5,
    },
    mode: 'firebase',
    nowMs: NOW_MS,
  });

  assert.equal(items.length, 6);
  assert.ok(items.some((i) => i.category === 'network' && i.severity === 'critical'));
  assert.ok(items.some((i) => i.dedupKey === 'renewal:pending:r1'));
  assert.ok(items.some((i) => i.dedupKey === 'renewal:exec:r2:completed' && i.severity === 'success'));
  assert.ok(items.some((i) => i.dedupKey === 'ticket:open:t1' && i.severity === 'critical'));
  assert.ok(items.some((i) => i.category === 'billing' && i.body.includes('200 ج.م')));
  assert.ok(items.some((i) => i.category === 'agent' && i.severity === 'critical'));
});

test('buildCustomerSnapshotNotifications covers announcements, renewal completion, ticket reply, control order, and quota tiers', () => {
  const announcements: NetworkAnnouncement[] = [
    {
      id: 'ann1',
      title: 'صيانة طارئة',
      message: 'صيانة 15 دقيقة على خط الفايبر',
      severity: 'outage',
      active: true,
      createdAt: NOW_ISO,
    },
    {
      id: 'ann2',
      title: 'إعلان قديم',
      message: 'مغلق',
      severity: 'info',
      active: false,
      createdAt: NOW_ISO,
    },
  ];

  const renewalRequest: RenewalRequest = {
    id: 'r10',
    accessKey: '01012345678',
    umUsername: 'ahmed_5678',
    customerName: 'أحمد محمود',
    phone: '01012345678',
    requestedProfile: 'باقة 30 ميجا',
    amountEgp: 300,
    paymentMethod: 'vodafone_cash',
    status: 'approved',
    executionStatus: 'completed',
    createdAt: NOW_ISO,
  };

  const supportTicket: SupportTicket = {
    id: 't10',
    accessKey: '01012345678',
    umUsername: 'ahmed_5678',
    customerName: 'أحمد محمود',
    phone: '01012345678',
    category: 'slow_speed',
    description: 'السرعة بطيئة',
    status: 'resolved',
    adminReply: 'تم ضبط إشارة الطبق والسرعة عادت طبيعية',
    createdAt: NOW_ISO,
    updatedAt: NOW_ISO,
  };

  const controlOrder: CustomerControlOrderSnapshot = {
    action: 'pause',
    status: 'done',
    requestedAt: NOW_ISO,
    completedAt: NOW_ISO,
  };

  // 96% consumed quota
  const profile = makeProfile({
    downloadUsed: 90 * 1024 ** 3,
    uploadUsed: 6 * 1024 ** 3,
    transferLimit: 100 * 1024 ** 3,
  });

  const items = buildCustomerSnapshotNotifications({
    profile,
    announcements,
    renewalRequest,
    supportTicket,
    controlOrder,
    nowMs: NOW_MS,
  });

  assert.equal(items.length, 5);
  assert.ok(items.some((i) => i.category === 'announcement' && i.severity === 'critical'));
  assert.ok(items.some((i) => i.category === 'renewal' && i.severity === 'success' && i.targetTab === 'packages'));
  assert.ok(items.some((i) => i.category === 'ticket' && i.severity === 'success' && i.targetTab === 'account'));
  assert.ok(items.some((i) => i.category === 'control' && i.severity === 'success' && i.targetTab === 'control'));
  assert.ok(items.some((i) => i.category === 'quota' && i.severity === 'critical' && i.dedupKey.includes(':95:')));
});

test('mergeIncomingNotifications suppresses toast/OS spam on initial hydration but fires on live arrivals', () => {
  const incoming1 = buildAdminSnapshotNotifications({
    alerts: [
      {
        id: 'a1',
        deviceId: 'd1',
        deviceName: 'برج 1',
        level: 'critical',
        kind: 'device_down',
        message: 'توقف البرج',
        ts: NOW_ISO,
      },
    ],
    renewalRequests: [],
    supportTickets: [],
    invoices: [],
    agentHeartbeat: null,
    mode: 'demo',
    nowMs: NOW_MS,
  });

  const r1 = mergeIncomingNotifications({
    existing: [],
    incoming: incoming1,
    seenKeys: [],
    isInitialHydration: true,
    prefs: DEFAULT_NOTIFICATION_PREFS,
  });

  assert.equal(r1.nextItems.length, 1);
  assert.equal(r1.newlyTriggered.length, 0);
  assert.equal(countUnreadNotifications(r1.nextItems), 1);

  const incoming2 = buildAdminSnapshotNotifications({
    alerts: [
      {
        id: 'a1',
        deviceId: 'd1',
        deviceName: 'برج 1',
        level: 'critical',
        kind: 'device_down',
        message: 'توقف البرج',
        ts: NOW_ISO,
      },
      {
        id: 'a2',
        deviceId: 'd2',
        deviceName: 'برج 2',
        level: 'warning',
        kind: 'high_latency',
        message: 'بنج مرتفع 180ms',
        ts: '2026-05-10T12:05:00.000Z',
      },
    ],
    renewalRequests: [],
    supportTickets: [],
    invoices: [],
    agentHeartbeat: null,
    mode: 'demo',
    nowMs: NOW_MS,
  });

  const r2 = mergeIncomingNotifications({
    existing: r1.nextItems,
    incoming: incoming2,
    seenKeys: r1.nextSeenKeys,
    isInitialHydration: false,
    prefs: DEFAULT_NOTIFICATION_PREFS,
  });

  assert.equal(r2.nextItems.length, 2);
  assert.equal(r2.newlyTriggered.length, 1);
  assert.equal(r2.newlyTriggered[0].dedupKey, 'alert:a2');

  const r3 = mergeIncomingNotifications({
    existing: r2.nextItems,
    incoming: incoming2,
    seenKeys: r2.nextSeenKeys,
    isInitialHydration: false,
    prefs: DEFAULT_NOTIFICATION_PREFS,
  });
  assert.equal(r3.newlyTriggered.length, 0);

  const mutedPrefs = normalizeNotificationPrefs({
    ...DEFAULT_NOTIFICATION_PREFS,
    categories: { ...DEFAULT_NOTIFICATION_PREFS.categories, ticket: false },
  });
  const incomingTicket = buildAdminSnapshotNotifications({
    alerts: [],
    renewalRequests: [],
    supportTickets: [
      {
        id: 't99',
        accessKey: '010',
        umUsername: 'test_u',
        customerName: 'تجربة',
        phone: '010',
        category: 'other',
        description: 'مشكلة',
        status: 'open',
        createdAt: NOW_ISO,
        updatedAt: NOW_ISO,
      },
    ],
    invoices: [],
    agentHeartbeat: null,
    mode: 'demo',
    nowMs: NOW_MS,
  });
  const rMuted = mergeIncomingNotifications({
    existing: r3.nextItems,
    incoming: incomingTicket,
    seenKeys: r3.nextSeenKeys,
    isInitialHydration: false,
    prefs: mutedPrefs,
  });
  assert.equal(rMuted.newlyTriggered.length, 0);
});

test('mark read, mark all read, and clear read helpers update inbox cleanly', () => {
  const items = buildAdminSnapshotNotifications({
    alerts: [
      {
        id: 'a1',
        deviceId: 'd1',
        deviceName: 'برج 1',
        level: 'critical',
        kind: 'device_down',
        message: 'عطل 1',
        ts: NOW_ISO,
      },
      {
        id: 'a2',
        deviceId: 'd2',
        deviceName: 'برج 2',
        level: 'warning',
        kind: 'high_cpu',
        message: 'عطل 2',
        ts: NOW_ISO,
      },
    ],
    renewalRequests: [],
    supportTickets: [],
    invoices: [],
    agentHeartbeat: null,
    mode: 'demo',
    nowMs: NOW_MS,
  });

  assert.equal(countUnreadNotifications(items), 2);
  const oneRead = markNotificationRead(items, items[0].id);
  assert.equal(countUnreadNotifications(oneRead), 1);

  const clearedOne = clearReadNotifications(oneRead);
  assert.equal(clearedOne.length, 1);
  assert.equal(clearedOne[0].id, items[1].id);

  const allRead = markAllNotificationsRead(items);
  assert.equal(countUnreadNotifications(allRead), 0);
  assert.equal(clearReadNotifications(allRead).length, 0);
});
