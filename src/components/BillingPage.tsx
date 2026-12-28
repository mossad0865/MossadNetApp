import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  Banknote,
  CheckCircle2,
  Download,
  FileSpreadsheet,
  MessageCircle,
  Plus,
  Receipt,
  RefreshCw,
  Search,
  ShieldCheck,
  Trash2,
  TrendingDown,
  TrendingUp,
  UserCheck,
  Wallet,
} from 'lucide-react';
import { useNetWatch } from '../context/NetWatchContext';
import { useNotifications } from '../context/NotificationContext';
import { useWispOps } from '../context/WispOpsContext';
import {
  BILLING_STATUS_LABELS,
  EXPENSE_CATEGORY_LABELS,
  PAYMENT_METHOD_LABELS,
  type BillingInvoice,
  type BillingStatus,
  type ExpenseCategory,
  type PaymentMethod,
} from '../types/netwatch';
import {
  computeCollectorCustody,
  computeFinancialSummary,
  filterInvoicesForCollector,
  formatInvoicesCsv,
} from '../lib/wispBilling';
import {
  buildExpiryReminderMessage,
  buildPaymentReceiptMessage,
  buildWhatsAppUrl,
} from '../lib/whatsappTemplates';

const PAYMENT_METHODS: PaymentMethod[] = [
  'cash',
  'vodafone_cash',
  'instapay',
  'fawry',
  'bank',
];

const EXPENSE_CATEGORIES: ExpenseCategory[] = [
  'bandwidth',
  'electricity',
  'tower_rent',
  'maintenance',
  'salaries',
  'other',
];

function statusBadgeClass(status: BillingStatus): string {
  switch (status) {
    case 'paid':
      return 'bg-emerald-100 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300 border-emerald-200 dark:border-emerald-500/30';
    case 'partial':
      return 'bg-amber-100 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300 border-amber-200 dark:border-amber-500/30';
    case 'overdue':
      return 'bg-rose-100 text-rose-700 dark:bg-rose-500/15 dark:text-rose-300 border-rose-200 dark:border-rose-500/30';
    default:
      return 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300 border-slate-200 dark:border-slate-700';
  }
}

export const BillingPage: React.FC = () => {
  const { user, isAdmin, userPermissions, portalConfig, portalProfiles } = useNetWatch();
  const canManageBilling = userPermissions.canManageBilling;
  const canSettleCustody = isAdmin && userPermissions.canSettleCustody;
  const {
    invoices,
    expenses,
    isCollector,
    saveInvoice,
    recordInvoicePayment,
    settleCollectorCustody,
    deleteInvoice,
    generateCurrentMonthInvoices,
    saveExpense,
    deleteExpense,
  } = useWispOps();
  const { notify } = useNotifications();

  const [subTab, setSubTab] = useState<'invoices' | 'custody' | 'expenses'>('invoices');
  const [monthFilter, setMonthFilter] = useState<string>('');
  const [statusFilter, setStatusFilter] = useState<'all' | BillingStatus>('all');
  const [methodFilter, setMethodFilter] = useState<'all' | PaymentMethod>('all');
  const [queryText, setQueryText] = useState('');
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Payment modal state
  const [payTarget, setPayTarget] = useState<BillingInvoice | null>(null);
  const [payAmount, setPayAmount] = useState('');
  const [payMethod, setPayMethod] = useState<PaymentMethod>('cash');
  const [payRef, setPayRef] = useState('');
  const [payNotes, setPayNotes] = useState('');

  // New Invoice modal state
  const [showNewInvoice, setShowNewInvoice] = useState(false);
  const [newInvName, setNewInvName] = useState('');
  const [newInvPhone, setNewInvPhone] = useState('');
  const [newInvUser, setNewInvUser] = useState('');
  const [newInvPkg, setNewInvPkg] = useState('باقة 20 ميجا');
  const [newInvZone, setNewInvZone] = useState('');
  const [newInvAmount, setNewInvAmount] = useState('220');
  const [newInvPaid, setNewInvPaid] = useState('0');
  const [newInvMethod, setNewInvMethod] = useState<PaymentMethod>('cash');
  const [newInvDue, setNewInvDue] = useState(() => new Date().toISOString().slice(0, 10));
  const [newInvRef, setNewInvRef] = useState('');

  // New Expense form state
  const [expCategory, setExpCategory] = useState<ExpenseCategory>('bandwidth');
  const [expTitle, setExpTitle] = useState('');
  const [expAmount, setExpAmount] = useState('');
  const [expDate, setExpDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [expNotes, setExpNotes] = useState('');

  const scopedInvoices = useMemo(() => {
    if (isCollector && user?.uid && !isAdmin) {
      return filterInvoicesForCollector(invoices, user.uid, user.collectorZone);
    }
    return invoices;
  }, [invoices, isCollector, isAdmin, user?.uid, user?.collectorZone]);

  const summary = useMemo(
    () => computeFinancialSummary(scopedInvoices, expenses, monthFilter || undefined),
    [scopedInvoices, expenses, monthFilter]
  );

  const custodyList = useMemo(() => computeCollectorCustody(invoices), [invoices]);

  const filteredInvoices = useMemo(() => {
    const q = queryText.trim().toLowerCase();
    return scopedInvoices.filter((inv) => {
      if (monthFilter && !(inv.paidAt || inv.dueDate || inv.createdAt).startsWith(monthFilter)) {
        return false;
      }
      if (statusFilter !== 'all' && inv.status !== statusFilter) return false;
      if (methodFilter !== 'all' && inv.paymentMethod !== methodFilter) return false;
      if (!q) return true;
      return (
        inv.customerName.toLowerCase().includes(q) ||
        inv.umUsername.toLowerCase().includes(q) ||
        (inv.phone || '').toLowerCase().includes(q) ||
        (inv.collectorZone || '').toLowerCase().includes(q) ||
        (inv.referenceNumber || '').toLowerCase().includes(q)
      );
    });
  }, [scopedInvoices, monthFilter, statusFilter, methodFilter, queryText]);

  const filteredExpenses = useMemo(() => {
    if (!monthFilter) return expenses;
    return expenses.filter((e) => (e.date || e.createdAt).startsWith(monthFilter));
  }, [expenses, monthFilter]);

  const handleGenerateMonthly = async () => {
    setBusy(true);
    try {
      const count = await generateCurrentMonthInvoices();
      setNotice(
        count > 0
          ? `تم توليد ${count} فاتورة شهرية جديدة من قائمة المشتركين.`
          : 'كل المشتركين لديهم فواتير مُولّدة لهذا الشهر بالفعل (أو لا يوجد مشتركين مسجلين).'
      );
    } finally {
      setBusy(false);
    }
  };

  const handleExportCsv = () => {
    const csv = formatInvoicesCsv(filteredInvoices);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `mossadnet-billing-${monthFilter || 'all'}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const openPayModal = (inv: BillingInvoice) => {
    setPayTarget(inv);
    setPayAmount(String(inv.amountEgp));
    setPayMethod(inv.paymentMethod || 'cash');
    setPayRef(inv.referenceNumber || '');
    setPayNotes(inv.notes || '');
  };

  const handleConfirmPayment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!payTarget) return;
    setBusy(true);
    try {
      await recordInvoicePayment(
        payTarget.id,
        Number(payAmount) || 0,
        payMethod,
        payRef,
        payNotes
      );
      const msg = `تم تسجيل السداد للمشترك ${payTarget.customerName} (${payAmount} ج.م).`;
      setNotice(msg);
      notify({
        title: 'تم تسجيل سداد الفاتورة',
        body: msg,
        severity: 'success',
        category: 'billing',
        targetTab: 'billing',
      });
      setPayTarget(null);
    } finally {
      setBusy(false);
    }
  };

  const handleCreateInvoice = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newInvName.trim() || !newInvUser.trim()) return;
    setBusy(true);
    try {
      const amt = Math.max(0, Number(newInvAmount) || 0);
      const paid = Math.max(0, Math.min(amt, Number(newInvPaid) || 0));
      await saveInvoice({
        customerName: newInvName.trim(),
        phone: newInvPhone.trim() || undefined,
        umUsername: newInvUser.trim(),
        packageName: newInvPkg.trim() || undefined,
        collectorZone: newInvZone.trim() || user?.collectorZone || undefined,
        amountEgp: amt,
        paidAmountEgp: paid,
        status: paid >= amt && amt > 0 ? 'paid' : paid > 0 ? 'partial' : 'unpaid',
        paymentMethod: newInvMethod,
        referenceNumber: newInvRef.trim() || undefined,
        settledToAdmin: isAdmin,
        dueDate: newInvDue,
      });
      const msg = `تمت إضافة الفاتورة بنجاح للمشترك ${newInvName.trim()}.`;
      setNotice(msg);
      notify({
        title: 'تم إصدار فاتورة جديدة',
        body: msg,
        severity: 'success',
        category: 'billing',
        targetTab: 'billing',
      });
      setShowNewInvoice(false);
      setNewInvName('');
      setNewInvPhone('');
      setNewInvUser('');
      setNewInvRef('');
    } finally {
      setBusy(false);
    }
  };

  const handleCreateExpense = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!expTitle.trim() || !(Number(expAmount) > 0)) return;
    setBusy(true);
    try {
      const title = expTitle.trim();
      const amountNum = Number(expAmount);
      await saveExpense({
        category: expCategory,
        title,
        amountEgp: amountNum,
        date: expDate,
        notes: expNotes.trim() || undefined,
        createdBy: user?.uid || 'admin',
      });
      setExpTitle('');
      setExpAmount('');
      setExpNotes('');
      setNotice('تم تسجيل المصروف وتحديث صافي الربح.');
      notify({
        title: 'تم تسجيل المصروف',
        body: `${title} — ${amountNum} ج.م`,
        severity: 'info',
        category: 'billing',
        targetTab: 'billing',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleSettleCollector = async (collectorUid: string, collectorName: string) => {
    setBusy(true);
    try {
      const settled = await settleCollectorCustody(collectorUid);
      setNotice(`تم توريد عهدة المحصّل (${collectorName}) بإجمالي ${settled.toLocaleString('ar-EG')} ج.م بنجاح.`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <h2 className="text-lg font-bold text-slate-900 dark:text-white flex items-center gap-2">
            <Wallet className="w-5 h-5 text-emerald-500" />
            الفواتير والتحصيل المالي (دفتر الحسابات)
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            متابعة تحصيل الاشتراكات (فودافون كاش / إنستاباي / فوري / كاش)، عهدة المحصّلين، المصروفات، وصافي الربح الشهري.
            {isCollector && !isAdmin && user?.collectorZone && (
              <span className="mr-2 inline-flex items-center px-2 py-0.5 rounded bg-cyan-500/15 text-cyan-700 dark:text-cyan-300 font-semibold">
                منطقتك: {user.collectorZone}
              </span>
            )}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <input
            type="month"
            aria-label="تصفية بالشهر"
            value={monthFilter}
            onChange={(e) => setMonthFilter(e.target.value)}
            className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs text-slate-700 dark:text-slate-200"
          />
          {monthFilter && (
            <button
              onClick={() => setMonthFilter('')}
              className="px-2.5 py-1.5 rounded-lg text-xs border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
            >
              كل الشهور
            </button>
          )}
          {canManageBilling && (
            <button
              onClick={() => setShowNewInvoice((v) => !v)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold transition-colors cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              فاتورة جديدة
            </button>
          )}
          {isAdmin && canManageBilling && (
            <button
              onClick={handleGenerateMonthly}
              disabled={busy || portalProfiles.length === 0}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-cyan-600 hover:bg-cyan-500 disabled:opacity-50 text-white text-xs font-semibold transition-colors cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${busy ? 'animate-spin' : ''}`} />
              توليد فواتير الشهر ({portalProfiles.length})
            </button>
          )}
          <button
            onClick={handleExportCsv}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 text-xs font-medium"
          >
            <Download className="w-3.5 h-3.5" />
            تصدير CSV
          </button>
        </div>
      </div>

      {notice && (
        <div className="rounded-xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800/60 px-4 py-2.5 text-xs text-emerald-700 dark:text-emerald-300 flex items-center justify-between gap-2">
          <span>{notice}</span>
          <button onClick={() => setNotice(null)} className="font-bold hover:underline">
            إغلاق
          </button>
        </div>
      )}

      {/* KPI Summary Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
        <div className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-4">
          <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
            <span>إجمالي المستحق</span>
            <Receipt className="w-4 h-4 text-slate-400" />
          </div>
          <div className="text-xl font-bold font-mono-num text-slate-900 dark:text-white mt-1.5">
            {summary.totalBilledEgp.toLocaleString('ar-EG')} <span className="text-xs font-normal">ج.م</span>
          </div>
          <div className="text-[11px] text-slate-500 mt-1">
            {scopedInvoices.length} فاتورة مسجلة
          </div>
        </div>

        <div className="rounded-xl bg-white dark:bg-slate-900 border border-emerald-200 dark:border-emerald-800/50 p-4">
          <div className="flex items-center justify-between text-xs text-emerald-600 dark:text-emerald-400">
            <span>إجمالي المُحصّل</span>
            <TrendingUp className="w-4 h-4" />
          </div>
          <div className="text-xl font-bold font-mono-num text-emerald-600 dark:text-emerald-400 mt-1.5">
            {summary.totalCollectedEgp.toLocaleString('ar-EG')} <span className="text-xs font-normal">ج.م</span>
          </div>
          <div className="text-[11px] text-slate-500 mt-1">
            مسدد: {summary.paidCount} | جزئي: {summary.partialCount}
          </div>
        </div>

        <div className="rounded-xl bg-white dark:bg-slate-900 border border-rose-200 dark:border-rose-800/50 p-4">
          <div className="flex items-center justify-between text-xs text-rose-600 dark:text-rose-400">
            <span>المتأخرات والمديونية</span>
            <AlertTriangle className="w-4 h-4" />
          </div>
          <div className="text-xl font-bold font-mono-num text-rose-600 dark:text-rose-400 mt-1.5">
            {summary.totalOutstandingEgp.toLocaleString('ar-EG')} <span className="text-xs font-normal">ج.م</span>
          </div>
          <div className="text-[11px] text-slate-500 mt-1">
            متأخر: {summary.overdueCount} | لم يدفع: {summary.unpaidCount}
          </div>
        </div>

        {isAdmin && (
          <>
            <div className="rounded-xl bg-white dark:bg-slate-900 border border-amber-200 dark:border-amber-800/50 p-4">
              <div className="flex items-center justify-between text-xs text-amber-600 dark:text-amber-400">
                <span>المصروفات</span>
                <TrendingDown className="w-4 h-4" />
              </div>
              <div className="text-xl font-bold font-mono-num text-amber-600 dark:text-amber-400 mt-1.5">
                {summary.totalExpensesEgp.toLocaleString('ar-EG')} <span className="text-xs font-normal">ج.م</span>
              </div>
              <div className="text-[11px] text-slate-500 mt-1">
                {filteredExpenses.length} بند مصروف
              </div>
            </div>

            <div className="rounded-xl bg-white dark:bg-slate-900 border border-cyan-200 dark:border-cyan-800/50 p-4">
              <div className="flex items-center justify-between text-xs text-cyan-600 dark:text-cyan-400">
                <span>صافي الربح</span>
                <Banknote className="w-4 h-4" />
              </div>
              <div
                className={`text-xl font-bold font-mono-num mt-1.5 ${
                  summary.netProfitEgp >= 0
                    ? 'text-cyan-600 dark:text-cyan-400'
                    : 'text-rose-600 dark:text-rose-400'
                }`}
              >
                {summary.netProfitEgp.toLocaleString('ar-EG')} <span className="text-xs font-normal">ج.م</span>
              </div>
              <div className="text-[11px] text-slate-500 mt-1">التحصيل − المصروفات</div>
            </div>
          </>
        )}
      </div>

      {/* Payment Method Breakdown Strip */}
      <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
        {PAYMENT_METHODS.map((pm) => (
          <button
            key={pm}
            onClick={() => setMethodFilter((cur) => (cur === pm ? 'all' : pm))}
            className={`rounded-lg border px-3 py-2 text-right transition-colors ${
              methodFilter === pm
                ? 'border-cyan-500 bg-cyan-50 dark:bg-cyan-500/15'
                : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 hover:border-slate-300 dark:hover:border-slate-700'
            }`}
          >
            <div className="text-[11px] text-slate-500 dark:text-slate-400">
              {PAYMENT_METHOD_LABELS[pm]}
            </div>
            <div className="text-sm font-bold font-mono-num text-slate-900 dark:text-white mt-0.5">
              {(summary.byPaymentMethod[pm] || 0).toLocaleString('ar-EG')} ج.م
            </div>
          </button>
        ))}
      </div>

      {/* New Invoice Collapsible Form */}
      {showNewInvoice && (
        <form
          onSubmit={handleCreateInvoice}
          className="rounded-xl bg-white dark:bg-slate-900 border border-emerald-200 dark:border-emerald-800/60 p-4 space-y-3"
        >
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-bold text-slate-900 dark:text-white">
              إضافة فاتورة / تحصيل جديد
            </h3>
            <button
              type="button"
              onClick={() => setShowNewInvoice(false)}
              className="text-xs text-slate-500 hover:text-slate-700"
            >
              إلغاء
            </button>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <input
              required
              placeholder="اسم المشترك *"
              value={newInvName}
              onChange={(e) => setNewInvName(e.target.value)}
              className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-white"
            />
            <input
              required
              placeholder="اسم المستخدم (UserMan/PPPoE) *"
              value={newInvUser}
              onChange={(e) => setNewInvUser(e.target.value)}
              className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-white"
            />
            <input
              placeholder="رقم الهاتف (لواتساب)"
              value={newInvPhone}
              onChange={(e) => setNewInvPhone(e.target.value)}
              className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-white"
            />
            <input
              placeholder="الباقة"
              value={newInvPkg}
              onChange={(e) => setNewInvPkg(e.target.value)}
              className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-white"
            />
            <input
              placeholder="المنطقة / البرج"
              value={newInvZone}
              onChange={(e) => setNewInvZone(e.target.value)}
              className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-white"
            />
            <input
              type="number"
              min={0}
              required
              placeholder="قيمة الفاتورة (ج.م)"
              value={newInvAmount}
              onChange={(e) => setNewInvAmount(e.target.value)}
              className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-white"
            />
            <input
              type="number"
              min={0}
              placeholder="المدفوع الآن (ج.م)"
              value={newInvPaid}
              onChange={(e) => setNewInvPaid(e.target.value)}
              className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-white"
            />
            <select
              value={newInvMethod}
              onChange={(e) => setNewInvMethod(e.target.value as PaymentMethod)}
              className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-white"
            >
              {PAYMENT_METHODS.map((pm) => (
                <option key={pm} value={pm}>
                  {PAYMENT_METHOD_LABELS[pm]}
                </option>
              ))}
            </select>
            <input
              type="date"
              value={newInvDue}
              onChange={(e) => setNewInvDue(e.target.value)}
              className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-white"
            />
            <input
              placeholder="رقم مرجع التحويل (اختياري)"
              value={newInvRef}
              onChange={(e) => setNewInvRef(e.target.value)}
              className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-white"
            />
          </div>
          <div className="flex justify-end">
            <button
              type="submit"
              disabled={busy}
              className="px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold"
            >
              حفظ الفاتورة
            </button>
          </div>
        </form>
      )}

      {/* Sub-navigation tabs */}
      <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 dark:border-slate-800 pb-2">
        <button
          onClick={() => setSubTab('invoices')}
          className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
            subTab === 'invoices'
              ? 'bg-cyan-500/15 text-cyan-600 dark:text-cyan-400 border border-cyan-500/30'
              : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800'
          }`}
        >
          <FileSpreadsheet className="w-3.5 h-3.5" />
          الفواتير والتحصيل ({filteredInvoices.length})
        </button>
        <button
          onClick={() => setSubTab('custody')}
          className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
            subTab === 'custody'
              ? 'bg-cyan-500/15 text-cyan-600 dark:text-cyan-400 border border-cyan-500/30'
              : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800'
          }`}
        >
          <UserCheck className="w-3.5 h-3.5" />
          عهدة المحصّلين ({custodyList.length})
        </button>
        {canSettleCustody && (
          <button
            onClick={() => setSubTab('expenses')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
              subTab === 'expenses'
                ? 'bg-cyan-500/15 text-cyan-600 dark:text-cyan-400 border border-cyan-500/30'
                : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800'
            }`}
          >
            <TrendingDown className="w-3.5 h-3.5" />
            المصروفات ({filteredExpenses.length})
          </button>
        )}
      </div>

      {/* TAB 1: INVOICES */}
      {subTab === 'invoices' && (
        <div className="space-y-3">
          <div className="flex flex-col sm:flex-row gap-2">
            <div className="relative flex-1">
              <Search className="w-4 h-4 text-slate-400 absolute right-3 top-2.5" />
              <input
                placeholder="بحث بالاسم، اليوزر، رقم الهاتف، المنطقة أو رقم المرجع..."
                value={queryText}
                onChange={(e) => setQueryText(e.target.value)}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 pr-9 pl-3 py-2 text-xs text-slate-900 dark:text-white"
              />
            </div>
            <select
              aria-label="تصفية بحالة السداد"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as 'all' | BillingStatus)}
              className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs text-slate-700 dark:text-slate-200"
            >
              <option value="all">كل الحالات</option>
              <option value="paid">تم السداد</option>
              <option value="partial">سداد جزئي</option>
              <option value="unpaid">لم يسدد</option>
              <option value="overdue">متأخر</option>
            </select>
          </div>

          <div className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-x-auto">
            <table className="w-full text-right text-xs">
              <thead className="bg-slate-50 dark:bg-slate-950/60 text-slate-500 dark:text-slate-400 border-b border-slate-200 dark:border-slate-800">
                <tr>
                  <th className="py-2.5 px-3 font-semibold">المشترك</th>
                  <th className="py-2.5 px-3 font-semibold">الباقة / المنطقة</th>
                  <th className="py-2.5 px-3 font-semibold">المستحق / المدفوع</th>
                  <th className="py-2.5 px-3 font-semibold">طريقة الدفع</th>
                  <th className="py-2.5 px-3 font-semibold">الحالة</th>
                  <th className="py-2.5 px-3 font-semibold">المحصّل</th>
                  <th className="py-2.5 px-3 font-semibold">إجراءات</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                {filteredInvoices.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="py-8 text-center text-slate-400">
                      لا توجد فواتير مطابقة لخيارات البحث الحالية.
                    </td>
                  </tr>
                ) : (
                  filteredInvoices.map((inv) => {
                    const remaining = Math.max(0, inv.amountEgp - inv.paidAmountEgp);
                    const receiptUrl = buildWhatsAppUrl(
                      inv.phone || '',
                      buildPaymentReceiptMessage({
                        wispName: portalConfig.wispName,
                        customerName: inv.customerName,
                        packageName: inv.packageName,
                        amountEgp: inv.amountEgp,
                        paidAmountEgp: inv.paidAmountEgp,
                        paymentMethod: inv.paymentMethod,
                        referenceNumber: inv.referenceNumber,
                        dateIso: inv.paidAt || inv.dueDate,
                      })
                    );
                    const reminderUrl = buildWhatsAppUrl(
                      inv.phone || '',
                      buildExpiryReminderMessage({
                        wispName: portalConfig.wispName,
                        customerName: inv.customerName,
                        packageName: inv.packageName,
                        daysLeft: inv.status === 'overdue' ? 0 : 2,
                        endTime: inv.dueDate,
                        amountEgp: remaining || inv.amountEgp,
                        vodafoneCash: portalConfig.vodafoneCashNumber,
                        instapay: portalConfig.instapayHandle,
                      })
                    );

                    return (
                      <tr
                        key={inv.id}
                        className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40 transition-colors"
                      >
                        <td className="py-2.5 px-3">
                          <div className="font-semibold text-slate-900 dark:text-white">
                            {inv.customerName}
                          </div>
                          <div className="text-[11px] text-slate-500 font-mono-num">
                            {inv.umUsername} {inv.phone ? `• ${inv.phone}` : ''}
                          </div>
                        </td>
                        <td className="py-2.5 px-3">
                          <div className="text-slate-700 dark:text-slate-200">
                            {inv.packageName || '—'}
                          </div>
                          <div className="text-[11px] text-slate-500">
                            {inv.collectorZone || 'عام'} • استحقاق {inv.dueDate}
                          </div>
                        </td>
                        <td className="py-2.5 px-3 font-mono-num">
                          <div className="font-bold text-slate-900 dark:text-white">
                            {inv.paidAmountEgp} / {inv.amountEgp} ج.م
                          </div>
                          {remaining > 0 && (
                            <div className="text-[11px] text-rose-500">متبقي: {remaining} ج.م</div>
                          )}
                        </td>
                        <td className="py-2.5 px-3">
                          <div className="text-slate-700 dark:text-slate-200">
                            {PAYMENT_METHOD_LABELS[inv.paymentMethod]}
                          </div>
                          {inv.referenceNumber && (
                            <div className="text-[10px] font-mono-num text-cyan-600 dark:text-cyan-400">
                              مرجع: {inv.referenceNumber}
                            </div>
                          )}
                        </td>
                        <td className="py-2.5 px-3">
                          <span
                            className={`inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-semibold border ${statusBadgeClass(
                              inv.status
                            )}`}
                          >
                            {BILLING_STATUS_LABELS[inv.status]}
                          </span>
                        </td>
                        <td className="py-2.5 px-3">
                          <div className="text-slate-700 dark:text-slate-300">
                            {inv.collectedByName || '—'}
                          </div>
                          {inv.paidAmountEgp > 0 && (
                            <span
                              className={`text-[10px] ${
                                inv.settledToAdmin
                                  ? 'text-emerald-600 dark:text-emerald-400'
                                  : 'text-amber-600 dark:text-amber-400'
                              }`}
                            >
                              {inv.settledToAdmin ? 'تم التوريد للإدارة' : 'في عهدة المحصّل'}
                            </span>
                          )}
                        </td>
                        <td className="py-2.5 px-3">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            {canManageBilling && (
                              <button
                                onClick={() => openPayModal(inv)}
                                className="px-2 py-1 rounded bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-semibold cursor-pointer"
                              >
                                {inv.status === 'paid' ? 'تعديل' : 'تحصيل'}
                              </button>
                            )}
                            <a
                              href={inv.paidAmountEgp > 0 ? receiptUrl : reminderUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              title={
                                inv.paidAmountEgp > 0
                                  ? 'إرسال إيصال سداد عبر واتساب'
                                  : 'إرسال تذكير سداد عبر واتساب'
                              }
                              className="inline-flex items-center gap-1 px-2 py-1 rounded bg-green-600/15 hover:bg-green-600/25 text-green-700 dark:text-green-400 text-[11px] font-semibold"
                            >
                              <MessageCircle className="w-3 h-3" />
                              {inv.paidAmountEgp > 0 ? 'إيصال' : 'تذكير'}
                            </a>
                            {isAdmin && canManageBilling && (
                              <button
                                onClick={() => deleteInvoice(inv.id)}
                                title="حذف الفاتورة"
                                className="p-1 rounded text-rose-500 hover:bg-rose-500/10 cursor-pointer"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 2: COLLECTOR CUSTODY */}
      {subTab === 'custody' && (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {custodyList.length === 0 ? (
            <div className="col-span-full rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-8 text-center text-xs text-slate-400">
              لا توجد تحصيلات مسجلة بعهدة محصّلين حتى الآن.
            </div>
          ) : (
            custodyList.map((c) => (
              <div
                key={c.collectorUid}
                className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-4 space-y-3"
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="font-bold text-sm text-slate-900 dark:text-white">
                      {c.collectorName}
                    </div>
                    <div className="text-[11px] text-slate-500">
                      المنطقة: {c.collectorZone} • إجمالي فواتيره: {c.totalInvoicesCount}
                    </div>
                  </div>
                  <ShieldCheck className="w-5 h-5 text-cyan-500 shrink-0" />
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <div className="rounded-lg bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800/50 p-2.5">
                    <div className="text-[11px] text-amber-700 dark:text-amber-300">
                      في العهدة (غير مورّد)
                    </div>
                    <div className="text-base font-bold font-mono-num text-amber-700 dark:text-amber-300 mt-0.5">
                      {c.unsettledAmountEgp.toLocaleString('ar-EG')} ج.م
                    </div>
                    <div className="text-[10px] text-amber-600/80">
                      {c.unsettledInvoicesCount} فاتورة
                    </div>
                  </div>
                  <div className="rounded-lg bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800/50 p-2.5">
                    <div className="text-[11px] text-emerald-700 dark:text-emerald-300">
                      تم توريده للإدارة
                    </div>
                    <div className="text-base font-bold font-mono-num text-emerald-700 dark:text-emerald-300 mt-0.5">
                      {c.settledAmountEgp.toLocaleString('ar-EG')} ج.م
                    </div>
                  </div>
                </div>

                {canSettleCustody && c.unsettledAmountEgp > 0 && (
                  <button
                    disabled={busy}
                    onClick={() => handleSettleCollector(c.collectorUid, c.collectorName)}
                    className="w-full inline-flex items-center justify-center gap-1.5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold transition-colors"
                  >
                    <CheckCircle2 className="w-4 h-4" />
                    تأكيد توريد العهدة ({c.unsettledAmountEgp.toLocaleString('ar-EG')} ج.م)
                  </button>
                )}
              </div>
            ))
          )}
        </div>
      )}

      {/* TAB 3: EXPENSES (ADMIN ONLY) */}
      {subTab === 'expenses' && canSettleCustody && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
          <form
            onSubmit={handleCreateExpense}
            className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-4 space-y-3 h-fit"
          >
            <h3 className="text-sm font-bold text-slate-900 dark:text-white">تسجيل مصروف جديد</h3>
            <div>
              <label className="block text-[11px] text-slate-500 mb-1">بند المصروف</label>
              <select
                value={expCategory}
                onChange={(e) => setExpCategory(e.target.value as ExpenseCategory)}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-white"
              >
                {EXPENSE_CATEGORIES.map((cat) => (
                  <option key={cat} value={cat}>
                    {EXPENSE_CATEGORY_LABELS[cat]}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-[11px] text-slate-500 mb-1">الوصف *</label>
              <input
                required
                placeholder="مثال: فاتورة خط WE الرئيسي أو بطاريات برج 2"
                value={expTitle}
                onChange={(e) => setExpTitle(e.target.value)}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-white"
              />
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="block text-[11px] text-slate-500 mb-1">المبلغ (ج.م) *</label>
                <input
                  type="number"
                  min={1}
                  required
                  value={expAmount}
                  onChange={(e) => setExpAmount(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-white"
                />
              </div>
              <div>
                <label className="block text-[11px] text-slate-500 mb-1">التاريخ</label>
                <input
                  type="date"
                  value={expDate}
                  onChange={(e) => setExpDate(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-white"
                />
              </div>
            </div>
            <textarea
              rows={2}
              placeholder="ملاحظات إضافية (اختياري)"
              value={expNotes}
              onChange={(e) => setExpNotes(e.target.value)}
              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-white"
            />
            <button
              type="submit"
              disabled={busy}
              className="w-full py-2 rounded-lg bg-amber-600 hover:bg-amber-500 text-white text-xs font-semibold"
            >
              إضافة المصروف
            </button>
          </form>

          <div className="lg:col-span-2 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-x-auto">
            <table className="w-full text-right text-xs">
              <thead className="bg-slate-50 dark:bg-slate-950/60 text-slate-500 border-b border-slate-200 dark:border-slate-800">
                <tr>
                  <th className="py-2.5 px-3">التاريخ</th>
                  <th className="py-2.5 px-3">البند</th>
                  <th className="py-2.5 px-3">الوصف</th>
                  <th className="py-2.5 px-3">المبلغ</th>
                  <th className="py-2.5 px-3">حذف</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {filteredExpenses.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="py-8 text-center text-slate-400">
                      لا توجد مصروفات مسجلة في هذه الفترة.
                    </td>
                  </tr>
                ) : (
                  filteredExpenses.map((exp) => (
                    <tr key={exp.id}>
                      <td className="py-2.5 px-3 font-mono-num text-slate-500">{exp.date}</td>
                      <td className="py-2.5 px-3">
                        <span className="px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 text-[11px]">
                          {EXPENSE_CATEGORY_LABELS[exp.category]}
                        </span>
                      </td>
                      <td className="py-2.5 px-3">
                        <div className="font-semibold text-slate-900 dark:text-white">
                          {exp.title}
                        </div>
                        {exp.notes && <div className="text-[11px] text-slate-500">{exp.notes}</div>}
                      </td>
                      <td className="py-2.5 px-3 font-bold font-mono-num text-amber-600 dark:text-amber-400">
                        {exp.amountEgp.toLocaleString('ar-EG')} ج.م
                      </td>
                      <td className="py-2.5 px-3">
                        <button
                          onClick={() => deleteExpense(exp.id)}
                          className="p-1 text-rose-500 hover:bg-rose-500/10 rounded"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Payment Modal */}
      {payTarget && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-sm flex items-center justify-center p-4">
          <form
            onSubmit={handleConfirmPayment}
            className="w-full max-w-md rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 p-5 space-y-4 shadow-2xl"
          >
            <div>
              <h3 className="text-base font-bold text-slate-900 dark:text-white">
                تسجيل تحصيل — {payTarget.customerName}
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                إجمالي الفاتورة: {payTarget.amountEgp} ج.م • الباقة: {payTarget.packageName || '—'}
              </p>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-[11px] text-slate-500 mb-1">المبلغ المدفوع (ج.م)</label>
                <input
                  type="number"
                  min={0}
                  max={payTarget.amountEgp}
                  required
                  value={payAmount}
                  onChange={(e) => setPayAmount(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-white font-mono-num"
                />
              </div>
              <div>
                <label className="block text-[11px] text-slate-500 mb-1">طريقة الدفع</label>
                <select
                  value={payMethod}
                  onChange={(e) => setPayMethod(e.target.value as PaymentMethod)}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-white"
                >
                  {PAYMENT_METHODS.map((pm) => (
                    <option key={pm} value={pm}>
                      {PAYMENT_METHOD_LABELS[pm]}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div>
              <label className="block text-[11px] text-slate-500 mb-1">
                رقم مرجع التحويل (فودافون كاش / إنستاباي / فوري)
              </label>
              <input
                placeholder="مثال: VFC-123456 أو آخر 4 أرقام للتحويل"
                value={payRef}
                onChange={(e) => setPayRef(e.target.value)}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-white"
              />
            </div>

            <div>
              <label className="block text-[11px] text-slate-500 mb-1">ملاحظات</label>
              <input
                placeholder="مثال: متبقي 50 ج.م أو سداد كامل"
                value={payNotes}
                onChange={(e) => setPayNotes(e.target.value)}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-white"
              />
            </div>

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setPayTarget(null)}
                className="px-3.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs text-slate-600 dark:text-slate-300"
              >
                إلغاء
              </button>
              <button
                type="submit"
                disabled={busy}
                className="px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold"
              >
                تأكيد السداد
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
