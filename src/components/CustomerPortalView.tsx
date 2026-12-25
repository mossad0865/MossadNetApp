import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Bell,
  Calendar,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  CreditCard,
  Download,
  Eye,
  EyeOff,
  Gauge,
  Headphones,
  Loader2,
  LogOut,
  MapPin,
  Moon,
  Package,
  PauseCircle,
  Phone,
  PlayCircle,
  Power,
  Radio,
  RefreshCw,
  Send,
  ShieldCheck,
  Sun,
  Timer,
  Upload,
  Wifi,
} from 'lucide-react';
import { useNetWatch } from '../context/NetWatchContext';
import { useWispOps } from '../context/WispOpsContext';
import {
  CUSTOMER_REFRESH_INTERVAL_OPTIONS,
  formatCountdownArabic,
  loadCustomerAutoRefreshPref,
  saveCustomerAutoRefreshPref,
  type CustomerAutoRefreshPref,
  type CustomerRefreshIntervalSec,
} from '../lib/customerSync';
import { parsePriceEgp } from '../lib/wispBilling';
import {
  PAYMENT_METHOD_LABELS,
  TICKET_CATEGORY_LABELS,
  TICKET_STATUS_LABELS,
  type PaymentMethod,
  type TicketCategory,
} from '../types/netwatch';
import { formatBytes, formatRelativeArabic } from '../utils/metrics';

interface Props {
  darkMode: boolean;
  onToggleDarkMode: () => void;
}

export const CustomerPortalView: React.FC<Props> = ({ darkMode, onToggleDarkMode }) => {
  const {
    customerProfile,
    customerRefreshOrder,
    customerControlOrder,
    portalConfig,
    requestCustomerRefresh,
    requestCustomerPackageToggle,
    logout,
  } = useNetWatch();

  const {
    announcements,
    customerRenewalRequest,
    customerSupportTicket,
    submitCustomerRenewal,
    submitCustomerTicket,
  } = useWispOps();

  const [liveLoading, setLiveLoading] = useState(false);
  const [liveStatus, setLiveStatus] = useState<'idle' | 'live' | 'pending' | 'fallback'>('idle');
  const [liveNote, setLiveNote] = useState<string | null>(null);
  const [showCreds, setShowCreds] = useState(false);
  const [copiedField, setCopiedField] = useState<string | null>(null);
  const [toggleBusy, setToggleBusy] = useState(false);
  const [toggleTone, setToggleTone] = useState<'idle' | 'pending' | 'ok' | 'err'>('idle');
  const [toggleNote, setToggleNote] = useState<string | null>(null);

  // Customer Renewal & Support Ticket forms
  const [renewOpen, setRenewOpen] = useState(false);
  const [renewProfile, setRenewProfile] = useState('');
  const [renewAmount, setRenewAmount] = useState('');
  const [renewMethod, setRenewMethod] = useState<PaymentMethod>('vodafone_cash');
  const [renewRef, setRenewRef] = useState('');
  const [renewNote, setRenewNote] = useState('');
  const [renewBusy, setRenewBusy] = useState(false);
  const [renewFeedback, setRenewFeedback] = useState<string | null>(null);

  const [ticketOpen, setTicketOpen] = useState(false);
  const [ticketCategory, setTicketCategory] = useState<TicketCategory>('slow_speed');
  const [ticketDesc, setTicketDesc] = useState('');
  const [ticketBusy, setTicketBusy] = useState(false);
  const [ticketFeedback, setTicketFeedback] = useState<string | null>(null);

  const activeAnnouncements = useMemo(
    () => announcements.filter((a) => a.active),
    [announcements]
  );

  useEffect(() => {
    if (customerProfile) {
      setRenewProfile((prev) => prev || customerProfile.profile || 'الباقة الشهرية');
      const parsed = parsePriceEgp(customerProfile.price);
      setRenewAmount((prev) => prev || (parsed > 0 ? String(parsed) : '200'));
    }
  }, [customerProfile]);

  const handleSubmitRenewal = async (e: React.FormEvent) => {
    e.preventDefault();
    setRenewBusy(true);
    setRenewFeedback(null);
    try {
      await submitCustomerRenewal({
        requestedProfile: renewProfile || customerProfile?.profile || 'الباقة الشهرية',
        amountEgp: Number(renewAmount) || 0,
        paymentMethod: renewMethod,
        paymentReference: renewRef,
        receiptNote: renewNote,
      });
      setRenewFeedback('تم إرسال طلب التجديد للإدارة بنجاح — سيتم تفعيل باقتك فور مراجعة التحويل.');
      setRenewRef('');
      setRenewNote('');
      setRenewOpen(false);
    } catch {
      setRenewFeedback('تعذر إرسال الطلب حالياً. تأكد من اتصالك بالإنترنت أو تواصل مع الإدارة عبر واتساب.');
    } finally {
      setRenewBusy(false);
    }
  };

  const handleSubmitTicket = async (e: React.FormEvent) => {
    e.preventDefault();
    if (ticketDesc.trim().length < 2) return;
    setTicketBusy(true);
    setTicketFeedback(null);
    try {
      await submitCustomerTicket({
        category: ticketCategory,
        description: ticketDesc.trim(),
      });
      setTicketFeedback('تم تسجيل بلاغ الدعم الفني وإرساله للفريق المختص.');
      setTicketDesc('');
      setTicketOpen(false);
    } catch {
      setTicketFeedback('تعذر إرسال البلاغ حالياً. يرجى المحاولة مرة أخرى.');
    } finally {
      setTicketBusy(false);
    }
  };

  // Auto-refresh preference (persisted per device: 30s / 1m / 5m / 30m)
  const [autoRefresh, setAutoRefresh] = useState<CustomerAutoRefreshPref>(() =>
    loadCustomerAutoRefreshPref()
  );
  const [secondsLeft, setSecondsLeft] = useState<number>(() => autoRefresh.intervalSec);
  const loadingRef = useRef(false);

  const runLiveRefresh = useCallback(
    async (silent = false) => {
      if (!customerProfile || loadingRef.current) return;
      loadingRef.current = true;
      setLiveLoading(true);
      if (!silent) {
        setLiveStatus('pending');
        setLiveNote('جاري إرسال أمر التحديث إلى Firebase والميكروتيك...');
      }
      try {
        const res = await requestCustomerRefresh({ silent });
        if (res.source === 'mikrotik_lan' || res.source === 'demo') {
          setLiveStatus('live');
        } else if (res.source === 'firebase_order') {
          setLiveStatus('pending');
        } else {
          setLiveStatus('fallback');
        }
        setLiveNote(res.message);
      } catch {
        setLiveStatus('fallback');
        if (!silent) {
          setLiveNote('تعذر الاتصال الآن — يتم عرض آخر قراءة محفوظة.');
        }
      } finally {
        loadingRef.current = false;
        setLiveLoading(false);
        setSecondsLeft(autoRefresh.intervalSec);
      }
    },
    [customerProfile, requestCustomerRefresh, autoRefresh.intervalSec]
  );

  // Reflect real-time refresh order completion pushed from Firebase
  useEffect(() => {
    if (customerRefreshOrder.status === 'done') {
      setLiveStatus('live');
      setLiveNote(customerRefreshOrder.note || 'تم استلام أحدث قراءة من الميكروتيك بنجاح.');
    } else if (customerRefreshOrder.status === 'processing') {
      setLiveStatus('pending');
      setLiveNote('جاري سحب القراءة الحية من الميكروتيك الآن...');
    } else if (customerRefreshOrder.status === 'pending') {
      setLiveStatus('pending');
      const note = customerRefreshOrder.note || '';
      const isPendingMessage = note.includes('بانتظار') || note.includes('جاري');
      setLiveNote(
        isPendingMessage
          ? note
          : 'تم إرسال أمر التحديث إلى Firebase — بانتظار رد جهاز الإدارة من الميكروتيك...'
      );
    } else if (customerRefreshOrder.status === 'failed' && customerRefreshOrder.note) {
      setLiveStatus('fallback');
      setLiveNote(customerRefreshOrder.note);
    }
  }, [customerRefreshOrder]);

  // If a remote 4G refresh order stays pending > 22s (no admin PC/phone on LAN right now), show polite fallback
  useEffect(() => {
    if (liveStatus !== 'pending') return;
    const timeoutId = window.setTimeout(() => {
      setLiveStatus('fallback');
      setLiveNote(
        'البيانات الظاهرة هي آخر تحديث محفوظ على Firebase — سيصلك التحديث اللحظي فور اتصال جهاز الإدارة بشبكة الميكروتيك.'
      );
    }, 22_000);
    return () => window.clearTimeout(timeoutId);
  }, [liveStatus]);

  const mountedAtMsRef = useRef<number>(Date.now());
  const userTriggeredToggleRef = useRef<boolean>(false);

  // Reflect real-time package pause/resume order completion pushed from Firebase / OpenWrt 24/7 server
  useEffect(() => {
    if (customerControlOrder.status === 'done' || customerControlOrder.status === 'failed') {
      // Skip stale completed orders from previous sessions on initial mount
      if (!userTriggeredToggleRef.current) {
        const completedMs = customerControlOrder.completedAt
          ? Date.parse(customerControlOrder.completedAt)
          : NaN;
        if (!Number.isFinite(completedMs) || completedMs < mountedAtMsRef.current - 30_000) {
          return;
        }
      }
    }

    if (customerControlOrder.status === 'done') {
      setToggleBusy(false);
      setToggleTone('ok');
      setToggleNote(
        customerControlOrder.note ||
          (customerControlOrder.action === 'pause'
            ? 'تم إيقاف الباقة مؤقتاً وفصل الجلسة النشطة فوراً.'
            : 'تم تشغيل الباقة بنجاح والإنترنت جاهز للعمل الآن.')
      );
    } else if (customerControlOrder.status === 'processing') {
      setToggleTone('pending');
      setToggleNote(customerControlOrder.note || 'جاري تنفيذ الأمر مباشرة على الميكروتيك الآن...');
    } else if (customerControlOrder.status === 'pending') {
      setToggleTone('pending');
      setToggleNote((prev) => prev || 'تم إرسال الأمر للسيرفر — جاري التنفيذ على الميكروتيك...');
    } else if (customerControlOrder.status === 'failed') {
      setToggleBusy(false);
      setToggleTone('err');
      setToggleNote(customerControlOrder.note || 'تعذر تنفيذ الأمر على الميكروتيك حالياً.');
    }
  }, [customerControlOrder]);

  useEffect(() => {
    if (toggleTone !== 'pending') return;
    const id = window.setTimeout(() => {
      setToggleBusy(false);
      setToggleTone('err');
      setToggleNote(
        'الأمر مسجل في السحابة بانتظار رد سيرفر OpenWrt أو جهاز الإدارة على الشبكة (تأكد من تحديث إضافة الأكسس).'
      );
    }, 22_000);
    return () => window.clearTimeout(id);
  }, [toggleTone]);

  // Initial background sync once customer logs in
  const initialSyncedKeyRef = useRef<string | null>(null);
  useEffect(() => {
    if (!customerProfile?.accessKey) return;
    if (initialSyncedKeyRef.current === customerProfile.accessKey) return;
    initialSyncedKeyRef.current = customerProfile.accessKey;
    void runLiveRefresh(true);
  }, [customerProfile?.accessKey, runLiveRefresh]);

  // Auto-refresh countdown timer (ticks every 1s when enabled, fires live refresh on 0)
  useEffect(() => {
    if (!autoRefresh.enabled || !customerProfile) return;
    setSecondsLeft(autoRefresh.intervalSec);

    const timerId = window.setInterval(() => {
      // Pause countdown and live refresh while the tab/app is hidden in the background to conserve Firestore quota
      if (typeof document !== 'undefined' && document.hidden) return;
      setSecondsLeft((prev) => {
        if (prev <= 1) {
          void runLiveRefresh(true);
          return autoRefresh.intervalSec;
        }
        return prev - 1;
      });
    }, 1000);

    return () => window.clearInterval(timerId);
  }, [autoRefresh.enabled, autoRefresh.intervalSec, customerProfile?.accessKey, runLiveRefresh]);

  const handleToggleAutoRefresh = () => {
    const next = saveCustomerAutoRefreshPref({
      ...autoRefresh,
      enabled: !autoRefresh.enabled,
    });
    setAutoRefresh(next);
    setSecondsLeft(next.intervalSec);
  };

  const handleChangeInterval = (nextInterval: CustomerRefreshIntervalSec) => {
    const next = saveCustomerAutoRefreshPref({
      enabled: true,
      intervalSec: nextInterval,
    });
    setAutoRefresh(next);
    setSecondsLeft(next.intervalSec);
  };

  if (!customerProfile) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 dark:bg-slate-950 p-6" dir="rtl">
        <div className="text-center space-y-3">
          <p className="text-sm text-slate-600 dark:text-slate-300">لا توجد بيانات حساب حالية.</p>
          <button
            type="button"
            onClick={logout}
            className="px-4 py-2 rounded-lg bg-sky-600 text-white text-sm font-semibold cursor-pointer"
          >
            العودة لتسجيل الدخول
          </button>
        </div>
      </div>
    );
  }

  const brandName =
    !customerProfile.wispName || customerProfile.wispName === 'Mousaad Network'
      ? 'Mossad Net'
      : customerProfile.wispName;

  const totalUsed = customerProfile.downloadUsed + customerProfile.uploadUsed;
  const hasLimit = customerProfile.transferLimit > 0;
  const remainingBytes = hasLimit
    ? Math.max(0, customerProfile.transferLimit - totalUsed)
    : 0;
  const usagePct = hasLimit
    ? Math.min(100, Math.round((totalUsed / customerProfile.transferLimit) * 100))
    : 0;

  const progressBarColor =
    usagePct >= 90 ? 'bg-rose-500' : usagePct >= 75 ? 'bg-amber-500' : 'bg-emerald-500';

  const handleCopy = async (key: string, val: string) => {
    try {
      await navigator.clipboard.writeText(val);
      setCopiedField(key);
      window.setTimeout(() => setCopiedField(null), 2000);
    } catch {
      // Ignore
    }
  };

  const supportPhone = customerProfile.supportPhone || '';
  const cleanSupportDigits = supportPhone.replace(/[^\d]/g, '');
  const whatsappUrl = cleanSupportDigits
    ? `https://wa.me/${cleanSupportDigits.startsWith('0') ? `2${cleanSupportDigits}` : cleanSupportDigits}`
    : null;

  const isCustomerPaused =
    customerProfile.status === 'disabled' && Boolean(customerProfile.customerPaused);
  const isAdminDisabled =
    (customerProfile.status === 'disabled' && !customerProfile.customerPaused) ||
    !customerProfile.enabled;
  const isDisabled = isCustomerPaused || isAdminDisabled;
  const isExpired = customerProfile.status === 'expired';
  const isControlInFlight =
    toggleBusy ||
    customerControlOrder.status === 'pending' ||
    customerControlOrder.status === 'processing';

  const handleTogglePackage = async (nextAction: 'pause' | 'resume') => {
    if (isControlInFlight) return;
    userTriggeredToggleRef.current = true;
    setToggleBusy(true);
    setToggleTone('pending');
    setToggleNote(
      nextAction === 'pause'
        ? 'جاري إرسال أمر إيقاف الباقة وفصل الجلسة المفتوحة إلى السيرفر...'
        : 'جاري إرسال أمر تشغيل الباقة إلى السيرفر...'
    );
    try {
      const res = await requestCustomerPackageToggle(nextAction);
      if (!res.ok) {
        setToggleBusy(false);
        setToggleTone('err');
        setToggleNote(res.message);
      } else if (res.source === 'demo') {
        setToggleBusy(false);
        setToggleTone('ok');
        setToggleNote(res.message);
      } else {
        setToggleNote(res.message);
      }
    } catch {
      setToggleBusy(false);
      setToggleTone('err');
      setToggleNote('تعذر الاتصال بالسحابة حالياً — حاول مرة أخرى.');
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100" dir="rtl">
      {/* Top Bar */}
      <header className="sticky top-0 z-30 h-16 px-4 sm:px-6 border-b border-slate-200 dark:border-slate-800 bg-white/95 dark:bg-slate-900/95 backdrop-blur-xs">
        <div className="max-w-3xl mx-auto h-full flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-sky-600 text-white flex items-center justify-center shrink-0">
              <Radio className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <div className="text-sm font-bold text-slate-900 dark:text-white truncate">
                {brandName}
              </div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400">
                بوابة المشترك ومتابعة الاستهلاك
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onToggleDarkMode}
              aria-label={darkMode ? 'التبديل إلى الوضع الفاتح' : 'التبديل إلى الوضع الداكن'}
              className="p-2 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
            >
              {darkMode ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </button>
            <button
              type="button"
              onClick={logout}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
            >
              <LogOut className="w-3.5 h-3.5" />
              خروج
            </button>
          </div>
        </div>
      </header>

      <main className="max-w-3xl mx-auto p-4 sm:p-6 space-y-5">
        {/* Outage & Maintenance Announcements Banner */}
        {activeAnnouncements.length > 0 && (
          <section className="space-y-2.5">
            {activeAnnouncements.map((ann) => (
              <div
                key={ann.id}
                className={`rounded-2xl border p-4 flex items-start gap-3 ${
                  ann.severity === 'outage'
                    ? 'bg-rose-50 dark:bg-rose-950/35 border-rose-300 dark:border-rose-800 text-rose-900 dark:text-rose-100'
                    : ann.severity === 'warning'
                      ? 'bg-amber-50 dark:bg-amber-950/35 border-amber-300 dark:border-amber-800 text-amber-900 dark:text-amber-100'
                      : 'bg-sky-50 dark:bg-sky-950/35 border-sky-200 dark:border-sky-800 text-sky-900 dark:text-sky-100'
                }`}
              >
                {ann.severity === 'outage' ? (
                  <AlertTriangle className="w-5 h-5 text-rose-500 shrink-0 mt-0.5" />
                ) : (
                  <Bell className="w-5 h-5 text-amber-500 shrink-0 mt-0.5" />
                )}
                <div className="space-y-0.5 min-w-0">
                  <div className="font-bold text-sm flex flex-wrap items-center gap-2">
                    <span>{ann.title}</span>
                    {ann.affectedSite && ann.affectedSite !== 'الكل' && (
                      <span className="px-2 py-0.5 rounded bg-white/70 dark:bg-slate-900/60 text-[10px] font-semibold">
                        {ann.affectedSite}
                      </span>
                    )}
                  </div>
                  <p className="text-xs opacity-90 leading-relaxed">{ann.message}</p>
                </div>
              </div>
            ))}
          </section>
        )}

        {/* Welcome / Customer Identity + Live Sync & Auto-Refresh Controls */}
        <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 sm:p-6 space-y-4 shadow-xs">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="text-xl sm:text-2xl font-bold text-slate-900 dark:text-white">
                  أهلاً، {customerProfile.fullName}
                </h1>
                <span
                  className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-md text-xs font-bold ${
                    isCustomerPaused
                      ? 'bg-amber-100 dark:bg-amber-950 text-amber-700 dark:text-amber-300'
                      : isDisabled
                        ? 'bg-rose-100 dark:bg-rose-950 text-rose-700 dark:text-rose-300'
                        : isExpired
                          ? 'bg-amber-100 dark:bg-amber-950 text-amber-700 dark:text-amber-300'
                          : customerProfile.online
                            ? 'bg-emerald-100 dark:bg-emerald-950 text-emerald-700 dark:text-emerald-300'
                            : 'bg-sky-100 dark:bg-sky-950 text-sky-700 dark:text-sky-300'
                  }`}
                >
                  <Wifi className="w-3 h-3" />
                  {isCustomerPaused
                    ? 'متوقف مؤقتاً بواسطتك'
                    : isDisabled
                      ? 'الحساب موقوف من الإدارة'
                      : isExpired
                        ? 'الاشتراك منتهي'
                        : customerProfile.online
                          ? 'متصل الآن'
                          : 'اشتراك فعّال'}
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-500 dark:text-slate-400">
                {customerProfile.phone && (
                  <span className="inline-flex items-center gap-1 font-mono-num" dir="ltr">
                    <Phone className="w-3.5 h-3.5 text-sky-500" />
                    {customerProfile.phone}
                  </span>
                )}
                {customerProfile.location && (
                  <span className="inline-flex items-center gap-1">
                    <MapPin className="w-3.5 h-3.5 text-slate-400" />
                    {customerProfile.location}
                  </span>
                )}
                <span className="inline-flex items-center gap-1" data-testid="customer-last-synced">
                  <Clock className="w-3.5 h-3.5 text-slate-400" />
                  آخر تحديث: {formatRelativeArabic(customerProfile.lastSyncedAt)}
                </span>
              </div>
            </div>

            <button
              type="button"
              data-testid="customer-refresh-now-btn"
              onClick={() => void runLiveRefresh(false)}
              disabled={liveLoading}
              className="w-full sm:w-auto min-h-[44px] inline-flex items-center justify-center gap-2 px-4 py-2 rounded-xl bg-sky-600 hover:bg-sky-700 disabled:opacity-60 text-white text-xs sm:text-sm font-bold cursor-pointer transition-colors"
            >
              <RefreshCw className={`w-4 h-4 ${liveLoading ? 'animate-spin' : ''}`} />
              {liveLoading ? 'جاري إرسال أمر التحديث...' : 'تحديث الآن'}
            </button>
          </div>

          {/* Auto-Refresh Controls Bar */}
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 p-3 flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2.5 w-full sm:w-auto">
              <button
                type="button"
                data-testid="customer-autorefresh-toggle"
                aria-pressed={autoRefresh.enabled}
                onClick={handleToggleAutoRefresh}
                className={`min-h-[44px] inline-flex items-center gap-2 px-3 py-2 rounded-lg border text-xs font-bold transition-colors cursor-pointer ${
                  autoRefresh.enabled
                    ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                    : 'border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300'
                }`}
              >
                <span
                  className={`w-2 h-2 rounded-full ${
                    autoRefresh.enabled ? 'bg-emerald-500 animate-pulse' : 'bg-slate-400'
                  }`}
                />
                <span>{autoRefresh.enabled ? 'التحديث التلقائي: مفعّل' : 'التحديث التلقائي: متوقف'}</span>
              </button>

              <div className="flex items-center gap-1.5">
                <label
                  htmlFor="customer-refresh-interval"
                  className="text-xs text-slate-500 dark:text-slate-400 flex items-center gap-1"
                >
                  <Timer className="w-3.5 h-3.5" />
                  <span>كل:</span>
                </label>
                <select
                  id="customer-refresh-interval"
                  data-testid="customer-refresh-interval"
                  value={autoRefresh.intervalSec}
                  onChange={(e) =>
                    handleChangeInterval(Number(e.target.value) as CustomerRefreshIntervalSec)
                  }
                  className="min-h-[44px] rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-2 text-xs font-semibold text-slate-800 dark:text-slate-100 cursor-pointer focus:outline-none focus:ring-2 focus:ring-sky-500"
                >
                  {CUSTOMER_REFRESH_INTERVAL_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="text-xs text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
              {autoRefresh.enabled ? (
                <span data-testid="customer-countdown">
                  التحديث القادم خلال{' '}
                  <strong className="font-mono-num text-sky-600 dark:text-sky-400">
                    {formatCountdownArabic(secondsLeft)}
                  </strong>
                </span>
              ) : (
                <span>اضغط «تحديث الآن» لإرسال أمر تحديث فوري</span>
              )}
            </div>
          </div>

          {liveNote && (
            <div
              role="status"
              data-testid="customer-refresh-status"
              className={`rounded-xl px-3.5 py-2.5 text-xs flex items-center gap-2 border ${
                liveStatus === 'live'
                  ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                  : liveStatus === 'pending'
                    ? 'border-amber-500/30 bg-amber-500/10 text-amber-800 dark:text-amber-200'
                    : 'border-sky-500/30 bg-sky-500/10 text-sky-800 dark:text-sky-200'
              }`}
            >
              <ShieldCheck className="w-4 h-4 shrink-0" />
              <span>{liveNote}</span>
            </div>
          )}
        </section>

        {/* Self-Service Package Renewal & Support Ticket Cards (prominent on first screen) */}
        <section className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {/* Package Renewal Request */}
          <div className="rounded-2xl border border-emerald-200/80 dark:border-emerald-900/60 bg-white dark:bg-slate-900 p-4 space-y-3 shadow-xs">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <div className="w-9 h-9 rounded-xl bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 flex items-center justify-center shrink-0">
                  <CreditCard className="w-4 h-4" />
                </div>
                <div>
                  <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                    طلب تجديد الباقة
                  </h3>
                  <p className="text-[11px] text-slate-500">فودافون كاش / إنستاباي / فوري</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setRenewOpen((v) => !v)}
                className="px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold cursor-pointer shrink-0"
              >
                {renewOpen ? 'إغلاق' : 'تجديد الآن'}
              </button>
            </div>

            {(portalConfig.vodafoneCashNumber || portalConfig.instapayHandle || portalConfig.fawryCode) && (
              <div className="rounded-xl bg-slate-50 dark:bg-slate-950/70 border border-slate-200 dark:border-slate-800 p-3 text-xs space-y-1">
                <div className="text-[11px] font-semibold text-slate-500">بيانات الدفع الإلكتروني:</div>
                {portalConfig.vodafoneCashNumber && (
                  <div className="flex items-center justify-between">
                    <span className="text-slate-600 dark:text-slate-300">فودافون كاش:</span>
                    <span className="font-mono-num font-bold text-rose-600 dark:text-rose-400" dir="ltr">
                      {portalConfig.vodafoneCashNumber}
                    </span>
                  </div>
                )}
                {portalConfig.instapayHandle && (
                  <div className="flex items-center justify-between">
                    <span className="text-slate-600 dark:text-slate-300">إنستاباي (InstaPay):</span>
                    <span className="font-mono-num font-bold text-violet-600 dark:text-violet-400" dir="ltr">
                      {portalConfig.instapayHandle}
                    </span>
                  </div>
                )}
                {portalConfig.fawryCode && (
                  <div className="flex items-center justify-between">
                    <span className="text-slate-600 dark:text-slate-300">كود فوري:</span>
                    <span className="font-mono-num font-bold text-amber-600 dark:text-amber-400" dir="ltr">
                      {portalConfig.fawryCode}
                    </span>
                  </div>
                )}
              </div>
            )}

            {customerRenewalRequest && (
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-950/60 p-3 text-xs space-y-1">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-slate-700 dark:text-slate-200">
                    آخر طلب: {customerRenewalRequest.requestedProfile} ({customerRenewalRequest.amountEgp} ج.م)
                  </span>
                  <span
                    className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                      customerRenewalRequest.status === 'approved'
                        ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300'
                        : customerRenewalRequest.status === 'rejected'
                          ? 'bg-rose-100 text-rose-700 dark:bg-rose-500/20 dark:text-rose-300'
                          : 'bg-amber-100 text-amber-700 dark:bg-amber-500/20 dark:text-amber-300'
                    }`}
                  >
                    {customerRenewalRequest.status === 'approved'
                      ? 'تم الاعتماد ✓'
                      : customerRenewalRequest.status === 'rejected'
                        ? 'مرفوض'
                        : 'قيد المراجعة'}
                  </span>
                </div>
                {customerRenewalRequest.adminNote && (
                  <div className="text-[11px] text-slate-500">
                    رد الإدارة: {customerRenewalRequest.adminNote}
                  </div>
                )}
              </div>
            )}

            {renewFeedback && (
              <div className="rounded-lg bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800 px-3 py-2 text-xs text-emerald-700 dark:text-emerald-300 flex items-center gap-1.5">
                <CheckCircle2 className="w-4 h-4 shrink-0" />
                <span>{renewFeedback}</span>
              </div>
            )}

            {renewOpen && (
              <form onSubmit={handleSubmitRenewal} className="space-y-2.5 pt-1">
                <div className="grid grid-cols-2 gap-2">
                  <input
                    required
                    placeholder="اسم الباقة"
                    value={renewProfile}
                    onChange={(e) => setRenewProfile(e.target.value)}
                    className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs"
                  />
                  <input
                    required
                    type="number"
                    min={0}
                    placeholder="المبلغ (ج.م)"
                    value={renewAmount}
                    onChange={(e) => setRenewAmount(e.target.value)}
                    className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs font-mono-num"
                  />
                </div>
                <select
                  value={renewMethod}
                  onChange={(e) => setRenewMethod(e.target.value as PaymentMethod)}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs"
                >
                  {(['vodafone_cash', 'instapay', 'fawry', 'cash', 'bank'] as PaymentMethod[]).map((m) => (
                    <option key={m} value={m}>
                      {PAYMENT_METHOD_LABELS[m]}
                    </option>
                  ))}
                </select>
                <input
                  placeholder="رقم التحويل / المرجع أو الرقم المُحوّل منه"
                  value={renewRef}
                  onChange={(e) => setRenewRef(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs"
                />
                <input
                  placeholder="ملاحظة إضافية (اختياري)"
                  value={renewNote}
                  onChange={(e) => setRenewNote(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs"
                />
                <button
                  type="submit"
                  disabled={renewBusy}
                  className="w-full inline-flex items-center justify-center gap-1.5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold cursor-pointer"
                >
                  <Send className="w-3.5 h-3.5" />
                  إرسال طلب التجديد للإدارة
                </button>
              </form>
            )}
          </div>

          {/* Support Ticket Card */}
          <div className="rounded-2xl border border-sky-200/80 dark:border-sky-900/60 bg-white dark:bg-slate-900 p-4 space-y-3 shadow-xs">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <div className="w-9 h-9 rounded-xl bg-sky-500/15 text-sky-600 dark:text-sky-400 flex items-center justify-center shrink-0">
                  <Headphones className="w-4 h-4" />
                </div>
                <div>
                  <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                    بلاغ دعم فني / شكوى
                  </h3>
                  <p className="text-[11px] text-slate-500">انقطاع، بطء، تغيير واي فاي</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setTicketOpen((v) => !v)}
                className="px-3.5 py-2 rounded-xl bg-sky-600 hover:bg-sky-500 text-white text-xs font-bold cursor-pointer shrink-0"
              >
                {ticketOpen ? 'إغلاق' : 'إرسال بلاغ'}
              </button>
            </div>

            {customerSupportTicket && (
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-950/60 p-3 text-xs space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-slate-700 dark:text-slate-200">
                    {TICKET_CATEGORY_LABELS[customerSupportTicket.category]}
                  </span>
                  <span
                    className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                      customerSupportTicket.status === 'resolved'
                        ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300'
                        : customerSupportTicket.status === 'in_progress'
                          ? 'bg-amber-100 text-amber-700 dark:bg-amber-500/20 dark:text-amber-300'
                          : 'bg-rose-100 text-rose-700 dark:bg-rose-500/20 dark:text-rose-300'
                    }`}
                  >
                    {TICKET_STATUS_LABELS[customerSupportTicket.status]}
                  </span>
                </div>
                <p className="text-[11px] text-slate-600 dark:text-slate-300">
                  {customerSupportTicket.description}
                </p>
                {customerSupportTicket.adminReply && (
                  <div className="mt-1 rounded-lg bg-sky-50 dark:bg-sky-950/40 border border-sky-200 dark:border-sky-800 px-2.5 py-1.5 text-[11px] text-sky-800 dark:text-sky-200">
                    <strong>رد الدعم الفني:</strong> {customerSupportTicket.adminReply}
                  </div>
                )}
              </div>
            )}

            {ticketFeedback && (
              <div className="rounded-lg bg-sky-50 dark:bg-sky-950/30 border border-sky-200 dark:border-sky-800 px-3 py-2 text-xs text-sky-700 dark:text-sky-300">
                {ticketFeedback}
              </div>
            )}

            {ticketOpen && (
              <form onSubmit={handleSubmitTicket} className="space-y-2.5 pt-1">
                <select
                  value={ticketCategory}
                  onChange={(e) => setTicketCategory(e.target.value as TicketCategory)}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs"
                >
                  {(['no_internet', 'slow_speed', 'wifi_change', 'billing', 'other'] as TicketCategory[]).map(
                    (cat) => (
                      <option key={cat} value={cat}>
                        {TICKET_CATEGORY_LABELS[cat]}
                      </option>
                    )
                  )}
                </select>
                <textarea
                  required
                  rows={3}
                  placeholder="اشرح المشكلة بإيجاز (مثال: اللمبة الحمراء منورة في الراوتر أو السرعة بطيئة)..."
                  value={ticketDesc}
                  onChange={(e) => setTicketDesc(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs"
                />
                <button
                  type="submit"
                  disabled={ticketBusy}
                  className="w-full inline-flex items-center justify-center gap-1.5 py-2 rounded-lg bg-sky-600 hover:bg-sky-500 text-white text-xs font-semibold cursor-pointer"
                >
                  <Send className="w-3.5 h-3.5" />
                  إرسال البلاغ للدعم الفني
                </button>
              </form>
            )}
          </div>
        </section>

        {/* Quota & Usage Progress Card */}
        <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 sm:p-6 space-y-5 shadow-xs">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
              <Activity className="w-5 h-5 text-sky-500" />
              ملخص استهلاك الإنترنت
            </h2>
            {hasLimit && (
              <span className="text-sm font-bold font-mono-num text-slate-700 dark:text-slate-200">
                {usagePct}% مستهلك
              </span>
            )}
          </div>

          {/* Progress Bar */}
          {hasLimit ? (
            <div className="space-y-2">
              <div className="h-3.5 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                <div
                  className={`h-full rounded-full transition-all duration-500 ${progressBarColor}`}
                  style={{ width: `${Math.max(4, usagePct)}%` }}
                />
              </div>
              <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
                <span>
                  المستهلك:{' '}
                  <strong className="font-mono-num text-slate-800 dark:text-slate-200" dir="ltr">
                    {formatBytes(totalUsed)}
                  </strong>
                </span>
                <span>
                  المتبقي:{' '}
                  <strong className="font-mono-num text-emerald-600 dark:text-emerald-400" dir="ltr">
                    {formatBytes(remainingBytes)}
                  </strong>
                </span>
              </div>
            </div>
          ) : (
            <div className="rounded-xl border border-emerald-500/20 bg-emerald-500/5 px-4 py-3 text-xs text-emerald-700 dark:text-emerald-300">
              باقتك الحالية غير محدودة بسعة تحميل ثابتة — إجمالي استهلاكك حتى الآن:{' '}
              <strong className="font-mono-num" dir="ltr">{formatBytes(totalUsed)}</strong>
            </div>
          )}

          {/* 4 Metric Tiles */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 p-3.5">
              <div className="flex items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400">
                <Download className="w-3.5 h-3.5 text-sky-500" />
                التحميل
              </div>
              <div
                data-testid="customer-download-used"
                className="text-base font-bold font-mono-num text-slate-900 dark:text-white mt-1"
                dir="ltr"
              >
                {formatBytes(customerProfile.downloadUsed)}
              </div>
            </div>

            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 p-3.5">
              <div className="flex items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400">
                <Upload className="w-3.5 h-3.5 text-violet-500" />
                الرفع
              </div>
              <div
                data-testid="customer-upload-used"
                className="text-base font-bold font-mono-num text-slate-900 dark:text-white mt-1"
                dir="ltr"
              >
                {formatBytes(customerProfile.uploadUsed)}
              </div>
            </div>

            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 p-3.5">
              <div className="flex items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400">
                <Package className="w-3.5 h-3.5 text-emerald-500" />
                سعة الباقة
              </div>
              <div className="text-base font-bold font-mono-num text-slate-900 dark:text-white mt-1" dir="ltr">
                {hasLimit ? formatBytes(customerProfile.transferLimit) : 'غير محدود'}
              </div>
            </div>

            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 p-3.5">
              <div className="flex items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400">
                <Clock className="w-3.5 h-3.5 text-amber-500" />
                مدة الاستخدام
              </div>
              <div className="text-base font-bold font-mono-num text-slate-900 dark:text-white mt-1" dir="ltr">
                {customerProfile.uptimeUsed || '00:00:00'}
              </div>
            </div>
          </div>
        </section>

        {/* Package & Speed Info */}
        <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 sm:p-6 space-y-4 shadow-xs">
          <h2 className="text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
            <Gauge className="w-5 h-5 text-emerald-500" />
            تفاصيل الباقة والاشتراك
          </h2>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-3.5">
              <div className="text-slate-500 dark:text-slate-400">اسم الباقة</div>
              <div className="text-sm font-bold text-slate-900 dark:text-white mt-1">
                {customerProfile.profile || 'الباقة الأساسية'}
              </div>
            </div>
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-3.5">
              <div className="text-slate-500 dark:text-slate-400">السرعة</div>
              <div className="text-sm font-bold font-mono-num text-sky-600 dark:text-sky-400 mt-1" dir="ltr">
                {customerProfile.rateLimit || 'حسب الباقة'}
              </div>
            </div>
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-3.5">
              <div className="text-slate-500 dark:text-slate-400">السعر / الصلاحية</div>
              <div className="text-sm font-bold text-slate-900 dark:text-white mt-1">
                {customerProfile.price ? `${customerProfile.price} ج.م` : '—'}
                {customerProfile.validity ? ` · ${customerProfile.validity}` : ''}
              </div>
            </div>
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-3.5">
              <div className="text-slate-500 dark:text-slate-400 flex items-center gap-1">
                <Calendar className="w-3.5 h-3.5" />
                تاريخ الانتهاء
              </div>
              <div className="text-sm font-bold font-mono-num text-slate-900 dark:text-white mt-1" dir="ltr">
                {customerProfile.endTime || 'غير محدد'}
              </div>
            </div>
          </div>
        </section>

        {/* Remote Package Pause / Resume Controls + Router Account Credentials */}
        <section
          className={`rounded-2xl border p-5 sm:p-6 space-y-4 ${
            isCustomerPaused
              ? 'border-amber-500/40 bg-amber-500/5 dark:bg-amber-950/20'
              : 'border-sky-500/30 bg-sky-500/5 dark:bg-sky-950/20'
          }`}
        >
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="space-y-1 max-w-lg">
              <h2 className="text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
                <Power
                  className={`w-5 h-5 ${
                    isCustomerPaused ? 'text-amber-500' : 'text-emerald-500'
                  }`}
                />
                التحكم في الباقة عن بُعد (تشغيل / إيقاف الإنترنت)
              </h2>
              <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                {isCustomerPaused
                  ? 'الباقة متوقفة حالياً بطلبك وتم فصل الجلسة المفتوحة في المنزل — اضغط «تشغيل الباقة» في أي وقت لإعادة تفعيل الإنترنت واستكمال باقتك بشكل طبيعي.'
                  : isAdminDisabled
                    ? 'الحساب موقوف حالياً من قِبل إدارة الشبكة — لإعادة التفعيل يرجى إرسال طلب تجديد أو التواصل مع الإدارة.'
                    : isExpired
                      ? 'صلاحية الباقة الحالية منتهية — أرسل طلب تجديد من الأعلى لتفعيل الباقة من جديد.'
                      : 'يمكنك إيقاف الإنترنت في المنزل مؤقتاً وفصل الجلسة المفتوحة وأنت بالخارج للحفاظ على باقتك، ثم إعادة تشغيلها فوراً وقت رجوعك.'}
              </p>
            </div>

            {isCustomerPaused ? (
              <button
                type="button"
                data-testid="customer-resume-package-btn"
                disabled={isControlInFlight}
                onClick={() => void handleTogglePackage('resume')}
                className="w-full sm:w-auto min-h-[44px] inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-60 text-white text-xs sm:text-sm font-bold cursor-pointer shadow-xs transition-colors"
              >
                {isControlInFlight ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <PlayCircle className="w-4 h-4" />
                )}
                <span>{isControlInFlight ? 'جاري تشغيل الباقة...' : 'تشغيل الباقة الآن'}</span>
              </button>
            ) : (
              <button
                type="button"
                data-testid="customer-pause-package-btn"
                disabled={isControlInFlight || isAdminDisabled || isExpired}
                onClick={() => void handleTogglePackage('pause')}
                className="w-full sm:w-auto min-h-[44px] inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-xl bg-rose-600 hover:bg-rose-500 disabled:opacity-50 disabled:cursor-not-allowed text-white text-xs sm:text-sm font-bold cursor-pointer shadow-xs transition-colors"
              >
                {isControlInFlight ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <PauseCircle className="w-4 h-4" />
                )}
                <span>{isControlInFlight ? 'جاري إيقاف الباقة...' : 'إيقاف الباقة مؤقتاً'}</span>
              </button>
            )}
          </div>

          {toggleNote && (
            <div
              role="status"
              data-testid="customer-package-toggle-status"
              className={`rounded-xl px-3.5 py-2.5 text-xs flex items-center gap-2 border ${
                toggleTone === 'ok'
                  ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                  : toggleTone === 'pending'
                    ? 'border-amber-500/35 bg-amber-500/10 text-amber-800 dark:text-amber-200'
                    : 'border-rose-500/35 bg-rose-500/10 text-rose-700 dark:text-rose-300'
              }`}
            >
              {toggleTone === 'pending' ? (
                <Loader2 className="w-4 h-4 shrink-0 animate-spin" />
              ) : (
                <ShieldCheck className="w-4 h-4 shrink-0" />
              )}
              <span>{toggleNote}</span>
            </div>
          )}

          {/* Optional show/copy credentials */}
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-slate-600 dark:text-slate-300">
                بيانات حسابك على الراوتر (للاطلاع أو النسخ السريع)
              </span>
              <button
                type="button"
                onClick={() => setShowCreds((s) => !s)}
                className="inline-flex items-center gap-1 text-xs font-semibold text-sky-600 dark:text-sky-400 cursor-pointer"
              >
                {showCreds ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                {showCreds ? 'إخفاء' : 'إظهار البيانات'}
              </button>
            </div>
            {showCreds && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-1 text-xs">
                <div className="flex items-center justify-between rounded-lg bg-slate-50 dark:bg-slate-950 px-3 py-2 border border-slate-200 dark:border-slate-800">
                  <div>
                    <div className="text-[11px] text-slate-500">اسم المستخدم</div>
                    <div className="font-mono-num font-bold text-slate-900 dark:text-white" dir="ltr">
                      {customerProfile.umUsername}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleCopy('user', customerProfile.umUsername)}
                    className="p-1.5 rounded hover:bg-slate-200 dark:hover:bg-slate-800 cursor-pointer"
                    aria-label="نسخ اسم المستخدم"
                  >
                    {copiedField === 'user' ? (
                      <Check className="w-3.5 h-3.5 text-emerald-500" />
                    ) : (
                      <Copy className="w-3.5 h-3.5 text-slate-500" />
                    )}
                  </button>
                </div>

                <div className="flex items-center justify-between rounded-lg bg-slate-50 dark:bg-slate-950 px-3 py-2 border border-slate-200 dark:border-slate-800">
                  <div>
                    <div className="text-[11px] text-slate-500">كلمة المرور</div>
                    <div className="font-mono-num font-bold text-slate-900 dark:text-white" dir={customerProfile.umPassword ? 'ltr' : 'rtl'}>
                      {customerProfile.umPassword || 'محمية — تواصل مع إدارة الشبكة عند الحاجة'}
                    </div>
                  </div>
                  {customerProfile.umPassword && (
                    <button
                      type="button"
                      onClick={() => handleCopy('pass', customerProfile.umPassword)}
                      className="p-1.5 rounded hover:bg-slate-200 dark:hover:bg-slate-800 cursor-pointer"
                      aria-label="نسخ كلمة المرور"
                    >
                      {copiedField === 'pass' ? (
                        <Check className="w-3.5 h-3.5 text-emerald-500" />
                      ) : (
                        <Copy className="w-3.5 h-3.5 text-slate-500" />
                      )}
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>
        </section>

        {/* Support / Renewal Card */}
        {supportPhone && (
          <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                هل تحتاج لتجديد الباقة أو مساعدة فنية؟
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                تواصل مباشرة مع إدارة {brandName}
              </p>
            </div>
            <div className="flex items-center gap-2">
              <a
                href={`tel:${cleanSupportDigits}`}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <Phone className="w-3.5 h-3.5 text-sky-500" />
                <span dir="ltr" className="font-mono-num">{supportPhone}</span>
              </a>
              {whatsappUrl && (
                <a
                  href={whatsappUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold"
                >
                  تواصل واتساب
                </a>
              )}
            </div>
          </section>
        )}
      </main>
    </div>
  );
};
