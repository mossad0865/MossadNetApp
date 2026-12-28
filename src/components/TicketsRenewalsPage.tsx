import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  Bell,
  CheckCircle2,
  Clock,
  CreditCard,
  Headphones,
  Loader2,
  Megaphone,
  MessageCircle,
  Plus,
  RefreshCw,
  Send,
  Trash2,
  XCircle,
  Zap,
} from 'lucide-react';
import { useNetWatch } from '../context/NetWatchContext';
import { useNotifications } from '../context/NotificationContext';
import { useWispOps } from '../context/WispOpsContext';
import {
  PAYMENT_METHOD_LABELS,
  TICKET_CATEGORY_LABELS,
  TICKET_STATUS_LABELS,
  type NetworkAnnouncement,
  type TicketStatus,
} from '../types/netwatch';
import {
  buildPaymentReceiptMessage,
  buildTicketUpdateMessage,
  buildWhatsAppUrl,
} from '../lib/whatsappTemplates';

export const TicketsRenewalsPage: React.FC = () => {
  const { isAdmin, userPermissions, portalConfig, portalPackages } = useNetWatch();
  const {
    renewalRequests,
    supportTickets,
    announcements,
    reviewRenewalRequest,
    retryRenewalExecution,
    updateSupportTicket,
    saveAnnouncement,
    deleteAnnouncement,
  } = useWispOps();
  const { notify } = useNotifications();

  const canApproveRenewals = isAdmin && userPermissions.canApproveRenewals;
  const canReplyTickets = userPermissions.canReplyTickets;

  const [subTab, setSubTab] = useState<'renewals' | 'tickets' | 'announcements'>('renewals');
  const [ticketFilter, setTicketFilter] = useState<'all' | TicketStatus>('all');
  const [replyDrafts, setReplyDrafts] = useState<Record<string, string>>({});
  const [adminNotes, setAdminNotes] = useState<Record<string, string>>({});
  const [profileOverrides, setProfileOverrides] = useState<Record<string, string>>({});
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Announcement form state
  const [annTitle, setAnnTitle] = useState('');
  const [annMessage, setAnnMessage] = useState('');
  const [annSeverity, setAnnSeverity] = useState<NetworkAnnouncement['severity']>('info');
  const [annSite, setAnnSite] = useState('الكل');

  const pendingRenewalsCount = useMemo(
    () => renewalRequests.filter((r) => r.status === 'pending').length,
    [renewalRequests]
  );

  const openTicketsCount = useMemo(
    () => supportTickets.filter((t) => t.status !== 'resolved').length,
    [supportTickets]
  );

  const filteredTickets = useMemo(() => {
    if (ticketFilter === 'all') return supportTickets;
    return supportTickets.filter((t) => t.status === ticketFilter);
  }, [supportTickets, ticketFilter]);

  const handleReviewRenewal = async (requestId: string, decision: 'approved' | 'rejected') => {
    if (!canApproveRenewals) return;
    setBusy(true);
    try {
      const overrideProf = profileOverrides[requestId]?.trim() || undefined;
      const res = await reviewRenewalRequest(
        requestId,
        decision,
        adminNotes[requestId] || undefined,
        overrideProf
      );
      const msg =
        res?.message ||
        (decision === 'approved'
          ? 'تمت الموافقة على طلب التجديد وتفعيل الباقة تلقائياً وتسجيل الفاتورة.'
          : 'تم رفض طلب التجديد وإبلاغ المشترك في بوابته.');
      setNotice(msg);
      notify({
        title:
          decision === 'approved'
            ? res?.executionStatus === 'failed'
              ? 'تعذر تنفيذ التجديد التلقائي'
              : 'تمت الموافقة على طلب التجديد'
            : 'تم رفض طلب التجديد',
        body: msg,
        severity:
          res?.executionStatus === 'failed'
            ? 'critical'
            : decision === 'approved'
              ? 'success'
              : 'warning',
        category: 'renewal',
        targetTab: 'tickets',
        persistInInbox: true,
      });
    } finally {
      setBusy(false);
    }
  };

  const handleRetryRenewal = async (requestId: string) => {
    if (!canApproveRenewals) return;
    setBusy(true);
    try {
      const overrideProf = profileOverrides[requestId]?.trim() || undefined;
      const res = await retryRenewalExecution(requestId, overrideProf);
      setNotice(res.message);
      notify({
        title:
          res.executionStatus === 'failed'
            ? 'تعذر إعادة تنفيذ التجديد'
            : 'تم إرسال إعادة التفعيل على الميكروتيك',
        body: res.message,
        severity: res.executionStatus === 'failed' ? 'critical' : 'success',
        category: 'renewal',
        targetTab: 'tickets',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleUpdateTicket = async (ticketId: string, status: TicketStatus) => {
    setBusy(true);
    try {
      await updateSupportTicket(ticketId, {
        status,
        adminReply: replyDrafts[ticketId],
      });
      const msg = `تم تحديث حالة البلاغ إلى (${TICKET_STATUS_LABELS[status]}).`;
      setNotice(msg);
      notify({
        title: 'تم إرسال الرد وتحديث البلاغ',
        body: msg,
        severity: status === 'resolved' ? 'success' : 'info',
        category: 'ticket',
        targetTab: 'tickets',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleCreateAnnouncement = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!annTitle.trim() || !annMessage.trim()) return;
    setBusy(true);
    try {
      const title = annTitle.trim();
      await saveAnnouncement({
        title,
        message: annMessage.trim(),
        severity: annSeverity,
        affectedSite: annSite.trim() || 'الكل',
        active: true,
      });
      setAnnTitle('');
      setAnnMessage('');
      const msg = 'تم نشر الإعلان — يظهر الآن مباشرة أعلى بوابة كل المشتركين مع إشعار فوري.';
      setNotice(msg);
      notify({
        title: `تم نشر إعلان: ${title}`,
        body: msg,
        severity: annSeverity === 'outage' ? 'warning' : 'success',
        category: 'announcement',
        targetTab: 'tickets',
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold text-slate-900 dark:text-white flex items-center gap-2">
            <Headphones className="w-5 h-5 text-cyan-500" />
            مركز طلبات التجديد والدعم الفني والإعلانات
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            مراجعة طلبات التجديد الواردة من بوابة المشتركين (فودافون كاش / إنستاباي / فوري)، الرد على البلاغات، ونشر تنبيهات الأعطال والصيانة.
          </p>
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

      {/* Sub-tabs */}
      <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 dark:border-slate-800 pb-2">
        <button
          onClick={() => setSubTab('renewals')}
          className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold ${
            subTab === 'renewals'
              ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border border-emerald-500/30'
              : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800'
          }`}
        >
          <CreditCard className="w-3.5 h-3.5" />
          طلبات التجديد
          {pendingRenewalsCount > 0 && (
            <span className="px-1.5 py-0.5 rounded-full text-[10px] bg-emerald-500 text-white font-mono-num">
              {pendingRenewalsCount}
            </span>
          )}
        </button>

        <button
          onClick={() => setSubTab('tickets')}
          className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold ${
            subTab === 'tickets'
              ? 'bg-cyan-500/15 text-cyan-600 dark:text-cyan-400 border border-cyan-500/30'
              : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800'
          }`}
        >
          <Headphones className="w-3.5 h-3.5" />
          شكاوى وبلاغات الدعم
          {openTicketsCount > 0 && (
            <span className="px-1.5 py-0.5 rounded-full text-[10px] bg-rose-500 text-white font-mono-num">
              {openTicketsCount}
            </span>
          )}
        </button>

        <button
          onClick={() => setSubTab('announcements')}
          className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold ${
            subTab === 'announcements'
              ? 'bg-amber-500/15 text-amber-600 dark:text-amber-400 border border-amber-500/30'
              : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800'
          }`}
        >
          <Megaphone className="w-3.5 h-3.5" />
          إعلانات الشبكة والأعطال ({announcements.filter((a) => a.active).length})
        </button>
      </div>

      {/* TAB 1: RENEWAL REQUESTS */}
      {subTab === 'renewals' && (
        <div className="space-y-3">
          {renewalRequests.length === 0 ? (
            <div className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-8 text-center text-xs text-slate-400">
              لا توجد طلبات تجديد من بوابة المشتركين حالياً. عند إرسال أي مشترك طلب تجديد برقم تحويل فودافون كاش أو إنستاباي سيظهر هنا فوراً.
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {renewalRequests.map((req) => {
                const receiptUrl = buildWhatsAppUrl(
                  req.phone || '',
                  buildPaymentReceiptMessage({
                    wispName: portalConfig.wispName,
                    customerName: req.customerName,
                    packageName: req.requestedProfile,
                    amountEgp: req.amountEgp,
                    paidAmountEgp: req.amountEgp,
                    paymentMethod: req.paymentMethod,
                    referenceNumber: req.paymentReference,
                  })
                );

                return (
                  <div
                    key={req.id}
                    className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-4 space-y-3"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="font-bold text-sm text-slate-900 dark:text-white">
                          {req.customerName}
                        </div>
                        <div className="text-[11px] text-slate-500 font-mono-num">
                          {req.umUsername} {req.phone ? `• ${req.phone}` : ''}
                        </div>
                      </div>
                      <span
                        className={`px-2.5 py-0.5 rounded-full text-[11px] font-semibold ${
                          req.status === 'approved'
                            ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300'
                            : req.status === 'rejected'
                              ? 'bg-rose-100 text-rose-700 dark:bg-rose-500/15 dark:text-rose-300'
                              : 'bg-amber-100 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300'
                        }`}
                      >
                        {req.status === 'approved'
                          ? 'تمت الموافقة'
                          : req.status === 'rejected'
                            ? 'مرفوض'
                            : 'قيد المراجعة'}
                      </span>
                    </div>

                    <div className="grid grid-cols-2 gap-2 text-xs bg-slate-50 dark:bg-slate-950/60 rounded-lg p-3">
                      <div>
                        <span className="text-slate-500 block text-[11px]">الباقة المطلوبة</span>
                        <span className="font-semibold text-slate-900 dark:text-white">
                          {req.requestedProfile}
                        </span>
                      </div>
                      <div>
                        <span className="text-slate-500 block text-[11px]">المبلغ</span>
                        <span className="font-bold font-mono-num text-emerald-600 dark:text-emerald-400">
                          {req.amountEgp} ج.م
                        </span>
                      </div>
                      <div>
                        <span className="text-slate-500 block text-[11px]">طريقة الدفع</span>
                        <span className="font-medium text-slate-800 dark:text-slate-200">
                          {PAYMENT_METHOD_LABELS[req.paymentMethod]}
                        </span>
                      </div>
                      <div>
                        <span className="text-slate-500 block text-[11px]">رقم المرجع / التحويل</span>
                        <span className="font-mono-num font-semibold text-cyan-600 dark:text-cyan-400">
                          {req.paymentReference || '—'}
                        </span>
                      </div>
                    </div>

                    {req.receiptNote && (
                      <div className="text-xs text-slate-600 dark:text-slate-300 bg-slate-50 dark:bg-slate-950/40 rounded-lg px-3 py-2">
                        ملاحظة المشترك: {req.receiptNote}
                      </div>
                    )}

                    {req.status === 'pending' ? (
                      canApproveRenewals ? (
                        <div className="space-y-2 pt-1">
                          <div>
                            <label className="block text-[10px] text-slate-500 mb-1">
                              بروفايل الميكروتيك الفعلي للتفعيل التلقائي:
                            </label>
                            <input
                              list={`um-profiles-${req.id}`}
                              value={profileOverrides[req.id] ?? req.requestedProfile}
                              onChange={(e) =>
                                setProfileOverrides((prev) => ({
                                  ...prev,
                                  [req.id]: e.target.value,
                                }))
                              }
                              placeholder="اسم البروفايل في User Manager"
                              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-1.5 text-xs font-mono-num text-slate-900 dark:text-white"
                            />
                            {portalPackages.length > 0 && (
                              <datalist id={`um-profiles-${req.id}`}>
                                {portalPackages.map((pkg) => (
                                  <option key={pkg.id} value={pkg.profileName}>
                                    {pkg.displayName} ({pkg.priceEgp} ج.م)
                                  </option>
                                ))}
                              </datalist>
                            )}
                          </div>
                          <input
                            placeholder="ملاحظة الإدارة للمشترك (اختياري)..."
                            value={adminNotes[req.id] || ''}
                            onChange={(e) =>
                              setAdminNotes((prev) => ({ ...prev, [req.id]: e.target.value }))
                            }
                            className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-1.5 text-xs text-slate-900 dark:text-white"
                          />
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              data-testid={`approve-renew-${req.id}`}
                              disabled={busy}
                              onClick={() => handleReviewRenewal(req.id, 'approved')}
                              className="flex-1 inline-flex items-center justify-center gap-1.5 py-2.5 px-3 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white text-xs font-bold cursor-pointer"
                            >
                              <Zap className="w-3.5 h-3.5" />
                              موافقة وتجديد تلقائي
                            </button>
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => handleReviewRenewal(req.id, 'rejected')}
                              className="inline-flex items-center justify-center gap-1 px-3 py-2.5 rounded-lg bg-rose-600/15 hover:bg-rose-600/25 disabled:opacity-50 text-rose-600 dark:text-rose-400 text-xs font-semibold cursor-pointer"
                            >
                              <XCircle className="w-3.5 h-3.5" />
                              رفض
                            </button>
                          </div>
                        </div>
                      ) : (
                        <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 px-3 py-2 text-[11px] text-slate-500">
                          بانتظار مراجعة واعتماد المدير العام لتنفيذ التجديد التلقائي.
                        </div>
                      )
                    ) : (
                      <div className="space-y-2 pt-1">
                        {req.status === 'approved' && req.executionStatus && req.executionStatus !== 'idle' && (
                          <div
                            className={`rounded-lg border px-3 py-2 text-[11px] flex items-start gap-2 ${
                              req.executionStatus === 'completed'
                                ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                                : req.executionStatus === 'failed'
                                  ? 'border-rose-500/30 bg-rose-500/10 text-rose-700 dark:text-rose-300'
                                  : req.executionStatus === 'executing'
                                    ? 'border-sky-500/30 bg-sky-500/10 text-sky-700 dark:text-sky-300'
                                    : 'border-indigo-500/30 bg-indigo-500/10 text-indigo-700 dark:text-indigo-300'
                            }`}
                          >
                            {req.executionStatus === 'completed' ? (
                              <CheckCircle2 className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                            ) : req.executionStatus === 'executing' ? (
                              <Loader2 className="w-3.5 h-3.5 shrink-0 mt-0.5 animate-spin" />
                            ) : req.executionStatus === 'failed' ? (
                              <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                            ) : (
                              <Clock className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                            )}
                            <div className="flex-1 min-w-0">
                              <div className="font-bold">
                                {req.executionStatus === 'completed'
                                  ? 'تم تفعيل الباقة وتصفير العدادات على الميكروتيك'
                                  : req.executionStatus === 'executing'
                                    ? 'جاري التنفيذ التلقائي على الميكروتيك...'
                                    : req.executionStatus === 'failed'
                                      ? 'تعذر التفعيل التلقائي'
                                      : 'مجدول لدى سيرفر OpenWrt للتنفيذ التلقائي'}
                              </div>
                              {req.executionNote && (
                                <div className="opacity-90 mt-0.5">{req.executionNote}</div>
                              )}
                            </div>
                          </div>
                        )}
                        {canApproveRenewals &&
                          req.status === 'approved' &&
                          (req.executionStatus === 'failed' || req.executionStatus === 'queued') && (
                            <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 pt-0.5">
                              <input
                                list={`um-retry-profiles-${req.id}`}
                                value={profileOverrides[req.id] ?? req.requestedProfile}
                                onChange={(e) =>
                                  setProfileOverrides((prev) => ({
                                    ...prev,
                                    [req.id]: e.target.value,
                                  }))
                                }
                                placeholder="اسم البروفايل في User Manager"
                                className="flex-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2.5 py-1.5 text-[11px] font-mono-num text-slate-900 dark:text-white"
                              />
                              {portalPackages.length > 0 && (
                                <datalist id={`um-retry-profiles-${req.id}`}>
                                  {portalPackages.map((pkg) => (
                                    <option key={pkg.id} value={pkg.profileName}>
                                      {pkg.displayName}
                                    </option>
                                  ))}
                                </datalist>
                              )}
                              <button
                                type="button"
                                data-testid={`retry-renew-${req.id}`}
                                disabled={busy}
                                onClick={() => handleRetryRenewal(req.id)}
                                className="inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-500 disabled:opacity-50 text-white text-[11px] font-bold cursor-pointer shrink-0"
                              >
                                <RefreshCw className="w-3.5 h-3.5" />
                                إعادة محاولة التفعيل (بدون فاتورة جديدة)
                              </button>
                            </div>
                          )}
                        <div className="flex items-center justify-between text-[11px] text-slate-500">
                          <span>
                            بواسطة: {req.reviewedBy || 'الإدارة'}
                            {req.adminNote ? ` — ${req.adminNote}` : ''}
                          </span>
                          {req.status === 'approved' && (
                            <a
                              href={receiptUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-green-600/15 text-green-700 dark:text-green-400 font-semibold"
                            >
                              <MessageCircle className="w-3 h-3" />
                              إرسال إيصال واتساب
                            </a>
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* TAB 2: SUPPORT TICKETS */}
      {subTab === 'tickets' && (
        <div className="space-y-3">
          <div className="flex items-center gap-2">
            {(['all', 'open', 'in_progress', 'resolved'] as const).map((st) => (
              <button
                key={st}
                onClick={() => setTicketFilter(st)}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold border ${
                  ticketFilter === st
                    ? 'bg-cyan-500/15 text-cyan-600 dark:text-cyan-400 border-cyan-500/30'
                    : 'border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-400 bg-white dark:bg-slate-900'
                }`}
              >
                {st === 'all' ? 'الكل' : TICKET_STATUS_LABELS[st]}
              </button>
            ))}
          </div>

          {filteredTickets.length === 0 ? (
            <div className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-8 text-center text-xs text-slate-400">
              لا توجد بلاغات دعم فني في هذا التصنيف.
            </div>
          ) : (
            <div className="space-y-3">
              {filteredTickets.map((t) => {
                const draft = replyDrafts[t.id] ?? t.adminReply ?? '';
                const waUrl = buildWhatsAppUrl(
                  t.phone || '',
                  buildTicketUpdateMessage({
                    wispName: portalConfig.wispName,
                    customerName: t.customerName,
                    statusLabel: TICKET_STATUS_LABELS[t.status],
                    reply: draft,
                  })
                );

                return (
                  <div
                    key={t.id}
                    className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-4 space-y-3"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div>
                        <div className="flex items-center gap-2">
                          <span className="font-bold text-sm text-slate-900 dark:text-white">
                            {t.customerName}
                          </span>
                          <span className="px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-[11px] font-medium text-slate-700 dark:text-slate-300">
                            {TICKET_CATEGORY_LABELS[t.category]}
                          </span>
                        </div>
                        <div className="text-[11px] text-slate-500 font-mono-num mt-0.5">
                          {t.umUsername} {t.phone ? `• ${t.phone}` : ''} • {t.createdAt.slice(0, 16).replace('T', ' ')}
                        </div>
                      </div>
                      <span
                        className={`px-2.5 py-0.5 rounded-full text-[11px] font-semibold ${
                          t.status === 'resolved'
                            ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300'
                            : t.status === 'in_progress'
                              ? 'bg-amber-100 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300'
                              : 'bg-rose-100 text-rose-700 dark:bg-rose-500/15 dark:text-rose-300'
                        }`}
                      >
                        {TICKET_STATUS_LABELS[t.status]}
                      </span>
                    </div>

                    <p className="text-xs text-slate-700 dark:text-slate-200 bg-slate-50 dark:bg-slate-950/60 rounded-lg p-3 leading-relaxed">
                      {t.description}
                    </p>

                    {canReplyTickets && (
                      <div className="flex flex-col sm:flex-row gap-2">
                        <input
                          placeholder="اكتب الرد الفني للمشترك..."
                          value={draft}
                          onChange={(e) =>
                            setReplyDrafts((prev) => ({ ...prev, [t.id]: e.target.value }))
                          }
                          className="flex-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-white"
                        />
                        <div className="flex items-center gap-1.5">
                          <button
                            disabled={busy}
                            onClick={() => handleUpdateTicket(t.id, 'in_progress')}
                            className="px-3 py-2 rounded-lg bg-amber-600 hover:bg-amber-500 text-white text-xs font-semibold cursor-pointer"
                          >
                            جاري الفحص
                          </button>
                          <button
                            disabled={busy}
                            onClick={() => handleUpdateTicket(t.id, 'resolved')}
                            className="inline-flex items-center gap-1 px-3 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold cursor-pointer"
                          >
                            <Send className="w-3.5 h-3.5" />
                            تم الحل
                          </button>
                          <a
                            href={waUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 px-2.5 py-2 rounded-lg bg-green-600/15 text-green-700 dark:text-green-400 text-xs font-semibold"
                          >
                            <MessageCircle className="w-3.5 h-3.5" />
                            واتساب
                          </a>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* TAB 3: NETWORK OUTAGE & MAINTENANCE ANNOUNCEMENTS */}
      {subTab === 'announcements' && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
          {isAdmin && (
            <form
              onSubmit={handleCreateAnnouncement}
              className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-4 space-y-3 h-fit"
            >
              <h3 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-1.5">
                <Plus className="w-4 h-4 text-amber-500" />
                نشر تنبيه في بوابة العملاء
              </h3>
              <div>
                <label className="block text-[11px] text-slate-500 mb-1">العنوان *</label>
                <input
                  required
                  placeholder="مثال: صيانة مجدولة لبرج النيل الساعة 2 صباحاً"
                  value={annTitle}
                  onChange={(e) => setAnnTitle(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-white"
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-[11px] text-slate-500 mb-1">النوع</label>
                  <select
                    value={annSeverity}
                    onChange={(e) => setAnnSeverity(e.target.value as NetworkAnnouncement['severity'])}
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-white"
                  >
                    <option value="info">إعلان / تحديث</option>
                    <option value="warning">صيانة مجدولة</option>
                    <option value="outage">عطل طارئ بالشبكة</option>
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] text-slate-500 mb-1">المنطقة المتأثرة</label>
                  <input
                    value={annSite}
                    onChange={(e) => setAnnSite(e.target.value)}
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-white"
                  />
                </div>
              </div>
              <div>
                <label className="block text-[11px] text-slate-500 mb-1">نص الرسالة *</label>
                <textarea
                  required
                  rows={3}
                  placeholder="تفاصيل العطل أو موعد انتهاء الصيانة..."
                  value={annMessage}
                  onChange={(e) => setAnnMessage(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-white"
                />
              </div>
              <button
                type="submit"
                disabled={busy}
                className="w-full py-2 rounded-lg bg-amber-600 hover:bg-amber-500 text-white text-xs font-semibold"
              >
                نشر التنبيه الآن
              </button>
            </form>
          )}

          <div className={`${isAdmin ? 'lg:col-span-2' : 'lg:col-span-3'} space-y-3`}>
            {announcements.length === 0 ? (
              <div className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-8 text-center text-xs text-slate-400">
                لا توجد إعلانات حالياً.
              </div>
            ) : (
              announcements.map((ann) => (
                <div
                  key={ann.id}
                  className={`rounded-xl border p-4 space-y-2 ${
                    ann.severity === 'outage'
                      ? 'bg-rose-50/70 dark:bg-rose-950/25 border-rose-200 dark:border-rose-800/60'
                      : ann.severity === 'warning'
                        ? 'bg-amber-50/70 dark:bg-amber-950/25 border-amber-200 dark:border-amber-800/60'
                        : 'bg-cyan-50/60 dark:bg-cyan-950/20 border-cyan-200 dark:border-cyan-800/60'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-2">
                      {ann.severity === 'outage' ? (
                        <AlertTriangle className="w-4 h-4 text-rose-500 shrink-0" />
                      ) : (
                        <Bell className="w-4 h-4 text-amber-500 shrink-0" />
                      )}
                      <h4 className="font-bold text-sm text-slate-900 dark:text-white">
                        {ann.title}
                      </h4>
                      {ann.affectedSite && (
                        <span className="px-2 py-0.5 rounded bg-white/70 dark:bg-slate-900/70 text-[10px] font-medium text-slate-600 dark:text-slate-300">
                          {ann.affectedSite}
                        </span>
                      )}
                    </div>
                    {isAdmin && (
                      <div className="flex items-center gap-1.5">
                        <button
                          onClick={() =>
                            saveAnnouncement({
                              id: ann.id,
                              title: ann.title,
                              message: ann.message,
                              severity: ann.severity,
                              affectedSite: ann.affectedSite,
                              active: !ann.active,
                              expiresAt: ann.expiresAt,
                            })
                          }
                          className={`px-2 py-1 rounded text-[11px] font-semibold ${
                            ann.active
                              ? 'bg-emerald-600 text-white'
                              : 'bg-slate-200 dark:bg-slate-700 text-slate-700 dark:text-slate-200'
                          }`}
                        >
                          {ann.active ? 'مفعّل' : 'مخفي'}
                        </button>
                        <button
                          onClick={() => deleteAnnouncement(ann.id)}
                          className="p-1 text-rose-500 hover:bg-rose-500/10 rounded"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    )}
                  </div>
                  <p className="text-xs text-slate-700 dark:text-slate-200 leading-relaxed">
                    {ann.message}
                  </p>
                </div>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
};
