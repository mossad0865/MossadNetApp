import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildMonthlyInvoicesFromProfiles,
  computeCollectorCustody,
  computeFinancialSummary,
  filterInvoicesForCollector,
  formatInvoicesCsv,
  parsePriceEgp,
  resolveInvoiceStatus,
} from './wispBilling';
import {
  buildExpiryReminderMessage,
  buildPaymentReceiptMessage,
  buildTicketUpdateMessage,
  buildVoucherDeliveryMessage,
  buildWhatsAppUrl,
  formatWhatsAppPhone,
} from './whatsappTemplates';
import { sanitizeRouterProfileForCloud } from './multiRouter';
import {
  detectMacCloningAndSharing,
  evaluateLiveWirelessCcq,
  evaluateTowerSignalHealth,
} from './mikrotikHealth';
import {
  buildPeakHoursProfile,
  computeChurnMetrics,
  computeMonthlyFinancialTrend,
  computePackageProfitability,
  computeTopConsumers,
} from './wispAnalytics';
import type {
  BillingInvoice,
  Device,
  DeviceState,
  ExpenseRecord,
  PortalProfile,
  RouterProfile,
} from '../types/netwatch';

test('wispBilling: price parsing, status resolution, P&L summary, custody, collector zone filter, CSV', () => {
  assert.equal(parsePriceEgp('250 ج.م'), 250);
  assert.equal(parsePriceEgp('٢٠٠'), 200);
  assert.equal(parsePriceEgp(180.4), 180);

  assert.equal(resolveInvoiceStatus(200, 200, '2026-12-05'), 'paid');
  assert.equal(resolveInvoiceStatus(200, 100, '2026-12-05'), 'partial');
  assert.equal(resolveInvoiceStatus(200, 0, '2020-01-01'), 'overdue');
  assert.equal(resolveInvoiceStatus(200, 0, '2099-01-01'), 'unpaid');

  const invoices: BillingInvoice[] = [
    {
      id: 'inv1',
      customerName: 'أحمد',
      umUsername: 'ahmed',
      packageName: '20M',
      amountEgp: 220,
      paidAmountEgp: 220,
      status: 'paid',
      paymentMethod: 'vodafone_cash',
      collectedByUid: 'col1',
      collectedByName: 'محمد',
      collectorZone: 'برج 1',
      settledToAdmin: false,
      dueDate: '2026-12-05',
      paidAt: '2026-12-04T10:00:00.000Z',
      createdAt: '2026-12-01T00:00:00.000Z',
    },
    {
      id: 'inv2',
      customerName: 'سارة',
      umUsername: 'sara',
      packageName: '10M',
      amountEgp: 150,
      paidAmountEgp: 50,
      status: 'partial',
      paymentMethod: 'instapay',
      collectedByUid: 'col1',
      collectedByName: 'محمد',
      collectorZone: 'برج 2',
      settledToAdmin: true,
      dueDate: '2026-12-05',
      paidAt: '2026-12-06T10:00:00.000Z',
      createdAt: '2026-12-01T00:00:00.000Z',
    },
  ];
  const expenses: ExpenseRecord[] = [
    {
      id: 'exp1',
      category: 'bandwidth',
      title: 'WE Line',
      amountEgp: 100,
      date: '2026-12-01',
      createdBy: 'admin',
      createdAt: '2026-12-01T00:00:00.000Z',
    },
  ];

  const summary = computeFinancialSummary(invoices, expenses, '2026-12');
  assert.equal(summary.totalBilledEgp, 370);
  assert.equal(summary.totalCollectedEgp, 270);
  assert.equal(summary.totalOutstandingEgp, 100);
  assert.equal(summary.totalExpensesEgp, 100);
  assert.equal(summary.netProfitEgp, 170);
  assert.equal(summary.byPaymentMethod.vodafone_cash, 220);
  assert.equal(summary.byPaymentMethod.instapay, 50);

  const custody = computeCollectorCustody(invoices);
  assert.equal(custody.length, 1);
  assert.equal(custody[0].unsettledAmountEgp, 220);
  assert.equal(custody[0].settledAmountEgp, 50);

  const zoneFiltered = filterInvoicesForCollector(invoices, 'other-col', 'برج 1');
  assert.equal(zoneFiltered.length, 1);
  assert.equal(zoneFiltered[0].id, 'inv1');

  const profiles: PortalProfile[] = [
    {
      accessKey: 'a'.repeat(48),
      customerId: '01012345678',
      phone: '01012345678',
      fullName: 'كريم',
      umUsername: 'kareem',
      umPassword: '',
      portalUrl: 'http://10.10.10.1/user',
      wispName: 'Mossad Net',
      profile: '20M',
      rateLimit: '20M/5M',
      price: '220',
      downloadUsed: 1024 ** 3,
      uploadUsed: 0,
      transferLimit: 0,
      uptimeUsed: '1h',
      status: 'active',
      online: true,
      enabled: true,
      lastSyncedAt: '2026-12-01T00:00:00.000Z',
    },
  ];
  const generated = buildMonthlyInvoicesFromProfiles(profiles, invoices, '2026-12', '2026-12-05');
  assert.equal(generated.length, 1);
  assert.equal(generated[0].amountEgp, 220);

  const csv = formatInvoicesCsv(invoices);
  assert.ok(csv.includes('vodafone_cash'));
  assert.ok(csv.includes('أحمد'));
});

test('whatsappTemplates: Egyptian phone normalization and Arabic templates', () => {
  assert.equal(formatWhatsAppPhone('01012345678'), '201012345678');
  assert.equal(formatWhatsAppPhone('٠١١٢٢٣٣٤٤٥٥'), '201122334455');
  assert.equal(formatWhatsAppPhone('+20 122-333-4444'), '201223334444');

  const reminder = buildExpiryReminderMessage({
    wispName: 'Mossad Net',
    customerName: 'أحمد',
    packageName: '20 ميجا',
    daysLeft: 2,
    amountEgp: 220,
    vodafoneCash: '01000000000',
  });
  assert.ok(reminder.includes('01000000000'));
  assert.ok(reminder.includes('220'));

  const receipt = buildPaymentReceiptMessage({
    wispName: 'Mossad Net',
    customerName: 'أحمد',
    amountEgp: 220,
    paidAmountEgp: 220,
    paymentMethod: 'instapay',
    referenceNumber: 'IP-999',
  });
  assert.ok(receipt.includes('IP-999'));
  assert.ok(receipt.includes('إنستاباي'));

  const voucher = buildVoucherDeliveryMessage({
    wispName: 'Mossad Net',
    username: 'v123',
    password: 'p456',
  });
  assert.ok(voucher.includes('v123'));

  const ticket = buildTicketUpdateMessage({
    wispName: 'Mossad Net',
    customerName: 'أحمد',
    statusLabel: 'تم الحل',
    reply: 'تم ضبط الإشارة',
  });
  assert.ok(ticket.includes('تم ضبط الإشارة'));

  const url = buildWhatsAppUrl('01012345678', reminder);
  assert.ok(url.startsWith('https://wa.me/201012345678?text='));
});

test('multiRouter: cloud sanitization never leaks password fields', () => {
  const router: RouterProfile = {
    id: 'r1',
    name: 'Core',
    host: '10.10.10.1',
    port: 8728,
    protocol: 'api',
    username: 'admin',
    usermanUrl: 'http://10.10.10.1/userman',
    usermanVersion: 'auto',
    isDefault: true,
    enabled: true,
  };
  const payload = sanitizeRouterProfileForCloud(router);
  assert.equal(payload.host, '10.10.10.1');
  assert.equal('password' in payload, false);
  assert.equal('mikrotikPassword' in payload, false);
  assert.equal('usermanPassword' in payload, false);
});

test('mikrotikHealth: detects MAC cloning, account sharing, and tower/wireless signal degradation', () => {
  const alerts = detectMacCloningAndSharing({
    fleetClients: [
      { id: 'c1', deviceId: 'd1', name: 'userA', mac: 'AA:BB:CC:DD:EE:01', ip: '10.0.0.1', kind: 'pppoe', profile: '20M', online: true, disabled: false, rxBytes: 0, txBytes: 0, uptime: '1m', updatedAt: '2026-12-23T00:00:00.000Z' },
      { id: 'c2', deviceId: 'd1', name: 'userB', mac: 'AA:BB:CC:DD:EE:01', ip: '10.0.0.2', kind: 'pppoe', profile: '20M', online: true, disabled: false, rxBytes: 0, txBytes: 0, uptime: '1m', updatedAt: '2026-12-23T00:00:00.000Z' },
      { id: 'c3', deviceId: 'd1', name: 'sharedUser', mac: '11:22:33:44:55:01', ip: '10.0.0.3', kind: 'hotspot', profile: '10M', online: true, disabled: false, rxBytes: 0, txBytes: 0, uptime: '1m', updatedAt: '2026-12-23T00:00:00.000Z' },
      { id: 'c4', deviceId: 'd1', name: 'sharedUser', mac: '11:22:33:44:55:02', ip: '10.0.0.4', kind: 'hotspot', profile: '10M', online: true, disabled: false, rxBytes: 0, txBytes: 0, uptime: '1m', updatedAt: '2026-12-23T00:00:00.000Z' },
    ],
  });
  assert.equal(alerts.some((a) => a.kind === 'duplicate_mac_multi_user'), true);
  assert.equal(alerts.some((a) => a.kind === 'multi_mac_same_user'), true);

  const devices: Device[] = [
    { id: 't1', name: 'Tower-North', ip: '10.10.1.2', type: 'ubnt', role: 'ap', site: 'North', parentId: null, pollMode: 'snmp', enabled: true, maintenanceMode: false },
  ];
  const states: Record<string, DeviceState> = {
    t1: {
      deviceId: 't1',
      status: 'up',
      latencyMs: 25,
      packetLoss: 1,
      cpu: 30,
      memPct: 40,
      temp: 45,
      uptimeSec: 1000,
      rxBps: 1000,
      txBps: 1000,
      signalDbm: -84,
      noiseDbm: -95,
      ccq: 58,
      clientsOnline: 10,
      lastSeen: '2026-12-23T00:00:00.000Z',
      since: '2026-12-23T00:00:00.000Z',
    },
  };
  const towerWarnings = evaluateTowerSignalHealth(devices, states);
  assert.equal(towerWarnings.length, 1);
  assert.equal(towerWarnings[0].status, 'critical');

  const ccqWarnings = evaluateLiveWirelessCcq(null);
  assert.deepEqual(ccqWarnings, []);
});

test('wispAnalytics: top consumers, package profitability, monthly P&L trend, churn, peak hours', () => {
  const profiles: PortalProfile[] = [
    {
      accessKey: 'a'.repeat(48),
      customerId: '1',
      phone: '0101',
      fullName: 'Heavy User',
      umUsername: 'heavy',
      umPassword: '',
      portalUrl: 'http://10.10.10.1/user',
      wispName: 'Mossad Net',
      profile: '30M',
      rateLimit: '30M/10M',
      price: '300',
      downloadUsed: 50 * 1024 ** 3,
      uploadUsed: 10 * 1024 ** 3,
      transferLimit: 0,
      uptimeUsed: '10h',
      status: 'active',
      online: true,
      enabled: true,
      lastSyncedAt: '2026-12-23T00:00:00.000Z',
    },
    {
      accessKey: 'b'.repeat(48),
      customerId: '2',
      phone: '0102',
      fullName: 'Expired User',
      umUsername: 'exp',
      umPassword: '',
      portalUrl: 'http://10.10.10.1/user',
      wispName: 'Mossad Net',
      profile: '10M',
      rateLimit: '10M/2M',
      price: '150',
      downloadUsed: 2 * 1024 ** 3,
      uploadUsed: 0,
      transferLimit: 0,
      uptimeUsed: '1h',
      status: 'expired',
      online: false,
      enabled: true,
      lastSyncedAt: '2026-12-23T00:00:00.000Z',
    },
  ];
  const top = computeTopConsumers(profiles, 5);
  assert.equal(top[0].umUsername, 'heavy');
  assert.equal(top[0].totalGb, 60);

  const profit = computePackageProfitability(profiles, []);
  assert.equal(profit[0].packageName, '30M');

  const churn = computeChurnMetrics(profiles);
  assert.equal(churn.totalSubscribers, 2);
  assert.equal(churn.activeCount, 1);
  assert.equal(churn.expiredCount, 1);
  assert.equal(churn.retentionRatePct, 50);

  const trend = computeMonthlyFinancialTrend([], [], 6);
  assert.equal(trend.length, 6);

  const peaks = buildPeakHoursProfile(40, 100);
  assert.equal(peaks.length, 24);
});
