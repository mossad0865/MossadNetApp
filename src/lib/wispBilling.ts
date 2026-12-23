import type {
  BillingInvoice,
  BillingStatus,
  ExpenseRecord,
  PaymentMethod,
  PortalProfile,
} from '../types/netwatch';

export interface MonthlyFinancialSummary {
  totalBilledEgp: number;
  totalCollectedEgp: number;
  totalOutstandingEgp: number;
  totalExpensesEgp: number;
  netProfitEgp: number;
  paidCount: number;
  partialCount: number;
  unpaidCount: number;
  overdueCount: number;
  byPaymentMethod: Record<PaymentMethod, number>;
}

export interface CollectorCustodySummary {
  collectorUid: string;
  collectorName: string;
  collectorZone: string;
  unsettledAmountEgp: number;
  settledAmountEgp: number;
  unsettledInvoicesCount: number;
  totalInvoicesCount: number;
}

export function parsePriceEgp(raw: string | number | undefined): number {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw >= 0) return Math.round(raw);
  const str = String(raw ?? '')
    .replace(/[\u0660-\u0669]/g, (c) => String(c.charCodeAt(0) - 0x0660))
    .replace(/[\u06F0-\u06F9]/g, (c) => String(c.charCodeAt(0) - 0x06f0))
    .replace(/[^0-9.]/g, '');
  const n = Number.parseFloat(str);
  return Number.isFinite(n) && n >= 0 ? Math.round(n) : 0;
}

export function resolveInvoiceStatus(
  amountEgp: number,
  paidAmountEgp: number,
  dueDateIso: string,
  nowMs = Date.now()
): BillingStatus {
  const amt = Math.max(0, amountEgp);
  const paid = Math.max(0, paidAmountEgp);
  if (amt === 0 || paid >= amt) return 'paid';
  if (paid > 0 && paid < amt) return 'partial';
  const dueMs = Date.parse(dueDateIso);
  if (Number.isFinite(dueMs) && dueMs < nowMs) return 'overdue';
  return 'unpaid';
}

export function computeFinancialSummary(
  invoices: BillingInvoice[],
  expenses: ExpenseRecord[],
  monthPrefix?: string // e.g. "2026-12"
): MonthlyFinancialSummary {
  const invFiltered = monthPrefix
    ? invoices.filter((i) => (i.paidAt || i.dueDate || i.createdAt || '').startsWith(monthPrefix))
    : invoices;
  const expFiltered = monthPrefix
    ? expenses.filter((e) => (e.date || e.createdAt || '').startsWith(monthPrefix))
    : expenses;

  const byPaymentMethod: Record<PaymentMethod, number> = {
    cash: 0,
    vodafone_cash: 0,
    instapay: 0,
    fawry: 0,
    bank: 0,
  };

  let totalBilledEgp = 0;
  let totalCollectedEgp = 0;
  let paidCount = 0;
  let partialCount = 0;
  let unpaidCount = 0;
  let overdueCount = 0;

  for (const inv of invFiltered) {
    const amt = Math.max(0, Number(inv.amountEgp) || 0);
    const paid = Math.max(0, Math.min(amt, Number(inv.paidAmountEgp) || 0));
    totalBilledEgp += amt;
    totalCollectedEgp += paid;
    if (paid > 0 && inv.paymentMethod in byPaymentMethod) {
      byPaymentMethod[inv.paymentMethod] += paid;
    }
    if (inv.status === 'paid') paidCount++;
    else if (inv.status === 'partial') partialCount++;
    else if (inv.status === 'overdue') overdueCount++;
    else unpaidCount++;
  }

  const totalExpensesEgp = expFiltered.reduce((sum, e) => sum + Math.max(0, Number(e.amountEgp) || 0), 0);
  const totalOutstandingEgp = Math.max(0, totalBilledEgp - totalCollectedEgp);

  return {
    totalBilledEgp,
    totalCollectedEgp,
    totalOutstandingEgp,
    totalExpensesEgp,
    netProfitEgp: totalCollectedEgp - totalExpensesEgp,
    paidCount,
    partialCount,
    unpaidCount,
    overdueCount,
    byPaymentMethod,
  };
}

export function computeCollectorCustody(invoices: BillingInvoice[]): CollectorCustodySummary[] {
  const map = new Map<string, CollectorCustodySummary>();
  for (const inv of invoices) {
    const uid = inv.collectedByUid?.trim();
    const paid = Math.max(0, Number(inv.paidAmountEgp) || 0);
    if (!uid || paid <= 0) continue;
    let entry = map.get(uid);
    if (!entry) {
      entry = {
        collectorUid: uid,
        collectorName: inv.collectedByName || uid,
        collectorZone: inv.collectorZone || 'الكل',
        unsettledAmountEgp: 0,
        settledAmountEgp: 0,
        unsettledInvoicesCount: 0,
        totalInvoicesCount: 0,
      };
      map.set(uid, entry);
    }
    entry.totalInvoicesCount++;
    if (inv.settledToAdmin) {
      entry.settledAmountEgp += paid;
    } else {
      entry.unsettledAmountEgp += paid;
      entry.unsettledInvoicesCount++;
    }
  }
  return Array.from(map.values()).sort((a, b) => b.unsettledAmountEgp - a.unsettledAmountEgp);
}

export function filterInvoicesForCollector(
  invoices: BillingInvoice[],
  collectorUid: string,
  collectorZone?: string
): BillingInvoice[] {
  const normZone = (collectorZone || '').trim().toLowerCase();
  return invoices.filter((inv) => {
    if (inv.collectedByUid === collectorUid) return true;
    if (!normZone || normZone === 'الكل' || normZone === 'all') return true;
    return (inv.collectorZone || '').toLowerCase().includes(normZone);
  });
}

export function buildMonthlyInvoicesFromProfiles(
  profiles: PortalProfile[],
  existingInvoices: BillingInvoice[],
  monthPrefix: string,
  dueDateIso: string
): BillingInvoice[] {
  const existingKeys = new Set(
    existingInvoices
      .filter((i) => (i.dueDate || i.createdAt || '').startsWith(monthPrefix))
      .map((i) => i.umUsername.toLowerCase())
  );
  const nowIso = new Date().toISOString();
  const created: BillingInvoice[] = [];

  for (const p of profiles) {
    if (!p.enabled) continue;
    if (existingKeys.has(p.umUsername.toLowerCase())) continue;
    const amountEgp = parsePriceEgp(p.price) || 150;
    created.push({
      id: `inv_${monthPrefix.replace(/[^0-9]/g, '')}_${p.customerId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 40)}`,
      accessKey: p.accessKey,
      customerName: p.fullName,
      phone: p.phone,
      umUsername: p.umUsername,
      packageName: p.profile || 'باقة شهرية',
      amountEgp,
      paidAmountEgp: 0,
      status: resolveInvoiceStatus(amountEgp, 0, dueDateIso),
      paymentMethod: 'cash',
      collectorZone: p.location || '',
      settledToAdmin: false,
      dueDate: dueDateIso,
      createdAt: nowIso,
    });
  }
  return created;
}

export function formatInvoicesCsv(invoices: BillingInvoice[]): string {
  const esc = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const header = [
    'العميل',
    'الهاتف',
    'اليوزر',
    'الباقة',
    'المبلغ (ج.م)',
    'المدفوع (ج.م)',
    'المتبقي (ج.م)',
    'الحالة',
    'طريقة الدفع',
    'رقم المرجع',
    'المحصّل',
    'تم التوريد',
    'تاريخ الاستحقاق',
    'تاريخ الدفع',
  ].join(',');
  const rows = invoices.map((i) =>
    [
      i.customerName,
      i.phone || '',
      i.umUsername,
      i.packageName || '',
      i.amountEgp,
      i.paidAmountEgp,
      Math.max(0, i.amountEgp - i.paidAmountEgp),
      i.status,
      i.paymentMethod,
      i.referenceNumber || '',
      i.collectedByName || '',
      i.settledToAdmin ? 'نعم' : 'لا',
      i.dueDate,
      i.paidAt || '',
    ]
      .map(esc)
      .join(',')
  );
  return '\uFEFF' + [header, ...rows].join('\n');
}
