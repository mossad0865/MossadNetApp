import type {
  BillingInvoice,
  ExpenseRecord,
  PortalProfile,
} from '../types/netwatch';
import { parsePriceEgp } from './wispBilling';

export interface TopConsumerRow {
  customerName: string;
  umUsername: string;
  profile: string;
  downloadBytes: number;
  uploadBytes: number;
  totalBytes: number;
  totalGb: number;
}

export interface PackageProfitRow {
  packageName: string;
  subscriberCount: number;
  estimatedMonthlyRevenueEgp: number;
  collectedRevenueEgp: number;
}

export interface MonthlyTrendPoint {
  month: string; // YYYY-MM
  label: string;
  revenueEgp: number;
  expensesEgp: number;
  netProfitEgp: number;
}

export interface PeakHourPoint {
  hour: string;
  label: string;
  activeEstimate: number;
  trafficMbps: number;
}

export interface ChurnMetrics {
  totalSubscribers: number;
  activeCount: number;
  expiredCount: number;
  disabledCount: number;
  onlineCount: number;
  churnRatePct: number;
  retentionRatePct: number;
}

export function computeTopConsumers(profiles: PortalProfile[], limitCount = 10): TopConsumerRow[] {
  return [...profiles]
    .map((p) => {
      const downloadBytes = Math.max(0, Number(p.downloadUsed) || 0);
      const uploadBytes = Math.max(0, Number(p.uploadUsed) || 0);
      const totalBytes = downloadBytes + uploadBytes;
      return {
        customerName: p.fullName || p.umUsername,
        umUsername: p.umUsername,
        profile: p.profile || 'غير محدد',
        downloadBytes,
        uploadBytes,
        totalBytes,
        totalGb: Math.round((totalBytes / 1024 ** 3) * 100) / 100,
      };
    })
    .sort((a, b) => b.totalBytes - a.totalBytes)
    .slice(0, limitCount);
}

export function computePackageProfitability(
  profiles: PortalProfile[],
  invoices: BillingInvoice[]
): PackageProfitRow[] {
  const map = new Map<string, PackageProfitRow>();

  for (const p of profiles) {
    const pkg = (p.profile || 'باقة افتراضية').trim();
    const existing = map.get(pkg) || {
      packageName: pkg,
      subscriberCount: 0,
      estimatedMonthlyRevenueEgp: 0,
      collectedRevenueEgp: 0,
    };
    existing.subscriberCount += 1;
    existing.estimatedMonthlyRevenueEgp += parsePriceEgp(p.price);
    map.set(pkg, existing);
  }

  for (const inv of invoices) {
    const pkg = (inv.packageName || 'باقة افتراضية').trim();
    const existing = map.get(pkg) || {
      packageName: pkg,
      subscriberCount: 0,
      estimatedMonthlyRevenueEgp: 0,
      collectedRevenueEgp: 0,
    };
    existing.collectedRevenueEgp += Math.max(0, Number(inv.paidAmountEgp) || 0);
    map.set(pkg, existing);
  }

  return Array.from(map.values()).sort(
    (a, b) =>
      b.collectedRevenueEgp + b.estimatedMonthlyRevenueEgp - (a.collectedRevenueEgp + a.estimatedMonthlyRevenueEgp)
  );
}

export function computeMonthlyFinancialTrend(
  invoices: BillingInvoice[],
  expenses: ExpenseRecord[],
  monthsCount = 6
): MonthlyTrendPoint[] {
  const now = new Date();
  const months: string[] = [];
  for (let i = monthsCount - 1; i >= 0; i--) {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1));
    const ym = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
    months.push(ym);
  }

  return months.map((month) => {
    const revenueEgp = invoices
      .filter((inv) => (inv.paidAt || inv.dueDate || inv.createdAt || '').startsWith(month))
      .reduce((s, inv) => s + Math.max(0, Number(inv.paidAmountEgp) || 0), 0);
    const expensesEgp = expenses
      .filter((e) => (e.date || e.createdAt || '').startsWith(month))
      .reduce((s, e) => s + Math.max(0, Number(e.amountEgp) || 0), 0);
    return {
      month,
      label: month.slice(5) + '/' + month.slice(2, 4),
      revenueEgp,
      expensesEgp,
      netProfitEgp: revenueEgp - expensesEgp,
    };
  });
}

export function computeChurnMetrics(profiles: PortalProfile[]): ChurnMetrics {
  const totalSubscribers = profiles.length;
  let activeCount = 0;
  let expiredCount = 0;
  let disabledCount = 0;
  let onlineCount = 0;

  for (const p of profiles) {
    if (p.online) onlineCount++;
    if (p.status === 'active' && p.enabled) activeCount++;
    else if (p.status === 'expired') expiredCount++;
    else disabledCount++;
  }

  const churned = expiredCount + disabledCount;
  const churnRatePct =
    totalSubscribers > 0 ? Math.round((churned / totalSubscribers) * 1000) / 10 : 0;
  const retentionRatePct =
    totalSubscribers > 0 ? Math.round((activeCount / totalSubscribers) * 1000) / 10 : 100;

  return {
    totalSubscribers,
    activeCount,
    expiredCount,
    disabledCount,
    onlineCount,
    churnRatePct,
    retentionRatePct,
  };
}

/**
 * Estimates 24-hour WISP traffic/session profile using current online users & total throughput.
 */
export function buildPeakHoursProfile(onlineCount: number, currentTrafficMbps: number): PeakHourPoint[] {
  // Typical Egyptian residential WISP hourly curve (low 4-8 AM, peak 8 PM - 1 AM)
  const curve = [
    0.82, 0.65, 0.45, 0.3, 0.22, 0.18,
    0.2, 0.28, 0.38, 0.48, 0.56, 0.62,
    0.68, 0.72, 0.76, 0.8, 0.85, 0.9,
    0.95, 1.0, 1.05, 1.08, 1.02, 0.92,
  ];
  const baseUsers = Math.max(onlineCount, 12);
  const baseMbps = Math.max(currentTrafficMbps, 40);

  return curve.map((factor, h) => ({
    hour: `${String(h).padStart(2, '0')}:00`,
    label: `${h}:00`,
    activeEstimate: Math.round(baseUsers * factor),
    trafficMbps: Math.round(baseMbps * factor * 10) / 10,
  }));
}
