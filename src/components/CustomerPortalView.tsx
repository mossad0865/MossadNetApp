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
  Globe,
  Headphones,
  KeyRound,
  Layers,
  Loader2,
  Lock,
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
  User,
  Wifi,
} from 'lucide-react';
import { useNetWatch } from '../context/NetWatchContext';
import { useNotifications } from '../context/NotificationContext';
import { useWispOps } from '../context/WispOpsContext';
import {
  LiveNotificationToastStack,
  NotificationBellButton,
} from './NotificationCenter';
import type { NotificationTargetTab } from '../lib/notificationEngine';
import {
  CUSTOMER_REFRESH_INTERVAL_OPTIONS,
  formatCountdownArabic,
  loadCustomerAutoRefreshPref,
  saveCustomerAutoRefreshPref,
  type CustomerAutoRefreshPref,
  type CustomerRefreshIntervalSec,
} from '../lib/customerSync';
import { evaluatePackageExpiry, formatMikrotikValidityArabic } from '../lib/packageExpiry';
import { parsePriceEgp } from '../lib/wispBilling';
import {
  PAYMENT_METHOD_LABELS,
  TICKET_CATEGORY_LABELS,
  TICKET_STATUS_LABELS,
  type PaymentMethod,
  type PortalPackageOption,
  type TicketCategory,
} from '../types/netwatch';
import { formatBytes, formatRelativeArabic } from '../utils/metrics';

type CustomerPortalTab = 'usage' | 'control' | 'packages' | 'account';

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
    publicPortalCatalog,
    portalCatalogLoading,
    portalCatalogError,
    requestCustomerRefresh,
    refreshPublicPortalCatalog,
    requestCustomerPackageToggle,
    changeCustomerPortalPassword,
    logout,
  } = useNetWatch();

  const {
    announcements,
    customerRenewalRequest,
    customerSupportTicket,
    submitCustomerRenewal,
    submitCustomerTicket,
  } = useWispOps();

  const {
    notify,
    prefs: notifPrefs,
    osPermission,
    updatePrefs: updateNotifPrefs,
    enableOsNotifications,
  } = useNotifications();

  const [activeTab, setActiveTab] = useState<CustomerPortalTab>('usage');

  const handleCustomerNotificationNavigate = useCallback((tab: NotificationTargetTab) => {
    if (tab === 'usage' || tab === 'control' || tab === 'packages' || tab === 'account') {
      setActiveTab(tab);
    }
  }, []);

  // Live refresh & remote power control state
  const [liveLoading, setLiveLoading] = useState(false);
  const [liveStatus, setLiveStatus] = useState<'idle' | 'live' | 'pending' | 'fallback'>('idle');
  const [liveNote, setLiveNote] = useState<string | null>(null);
  const [showCreds, setShowCreds] = useState(false);
  const [copiedField, setCopiedField] = useState<string | null>(null);
  const [toggleBusy, setToggleBusy] = useState(false);
  const [toggleTone, setToggleTone] = useState<'idle' | 'pending' | 'ok' | 'err'>('idle');
  const [toggleNote, setToggleNote] = useState<string | null>(null);

  // Renewal catalog & form state
  const renewalFormRef = useRef<HTMLFormElement | null>(null);
  const [selectedPkgId, setSelectedPkgId] = useState<string | null>(null);
  const [renewProfile, setRenewProfile] = useState('');
  const [renewAmount, setRenewAmount] = useState('');
  const [renewMethod, setRenewMethod] = useState<PaymentMethod>('vodafone_cash');
  const [renewRef, setRenewRef] = useState('');
  const [renewNote, setRenewNote] = useState('');
  const [renewBusy, setRenewBusy] = useState(false);
  const [renewFeedback, setRenewFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const [catalogStatusNote, setCatalogStatusNote] = useState<string | null>(null);

  // Support ticket state
  const [ticketOpen, setTicketOpen] = useState(false);
  const [ticketCategory, setTicketCategory] = useState<TicketCategory>('slow_speed');
  const [ticketDesc, setTicketDesc] = useState('');
  const [ticketBusy, setTicketBusy] = useState(false);
  const [ticketFeedback, setTicketFeedback] = useState<string | null>(null);

  // App login password change state (requires old password; no self-reset)
  const [oldPass, setOldPass] = useState('');
  const [newPass, setNewPass] = useState('');
  const [confirmPass, setConfirmPass] = useState('');
  const [showPassFields, setShowPassFields] = useState(false);
  const [passBusy, setPassBusy] = useState(false);
  const [passFeedback, setPassFeedback] = useState<{ ok: boolean; text: string } | null>(null);

  const activeAnnouncements = useMemo(
    () => announcements.filter((a) => a.active),
    [announcements]
  );

  const enabledPackages = useMemo(
    () =>
      (publicPortalCatalog.packages || [])
        .filter((p) => p.enabled)
        .slice()
        .sort((a, b) => (a.sortOrder ?? 999) - (b.sortOrder ?? 999)),
    [publicPortalCatalog.packages]
  );

  // Effective public payment details (prefers public /portalCatalog/main so 4G customers see them)
  const vodafoneCashNumber =
    publicPortalCatalog.vodafoneCashNumber || portalConfig.vodafoneCashNumber || '';
  const instapayHandle = publicPortalCatalog.instapayHandle || portalConfig.instapayHandle || '';
  const fawryCode = publicPortalCatalog.fawryCode || portalConfig.fawryCode || '';

  // Live clock tick (60s + focus/visibility) so remaining days updates automatically across midnight
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  useEffect(() => {
    const syncClock = () => setNowMs(Date.now());
    const id = window.setInterval(syncClock, 60_000);
    const onVisibility = () => {
      if (document.visibilityState === 'visible') syncClock();
    };
    window.addEventListener('focus', syncClock);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.clearInterval(id);
      window.removeEventListener('focus', syncClock);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, []);

  const currentCatalogPkg = useMemo(() => {
    const profLower = (customerProfile?.profile || '').trim().toLowerCase();
    if (!profLower) return undefined;
    return enabledPackages.find((p) => p.profileName.trim().toLowerCase() === profLower);
  }, [enabledPackages, customerProfile?.profile]);

  const effectiveCurrentValidity =
    customerProfile?.validity ||
    currentCatalogPkg?.validityLabel ||
    customerProfile?.uptimeLimit ||
    '';

  const expiryInfo = useMemo(
    () =>
      evaluatePackageExpiry({
        endTime: customerProfile?.endTime,
        validity: effectiveCurrentValidity || undefined,
        renewedAt:
          customerRenewalRequest?.status === 'approved'
            ? customerRenewalRequest.reviewedAt || customerRenewalRequest.createdAt
            : undefined,
        nowMs,
      }),
    [
      customerProfile?.endTime,
      effectiveCurrentValidity,
      customerRenewalRequest?.status,
      customerRenewalRequest?.reviewedAt,
      customerRenewalRequest?.createdAt,
      nowMs,
    ]
  );

  const expiryToneText =
    expiryInfo.tone === 'emerald'
      ? 'text-emerald-700 dark:text-emerald-400'
      : expiryInfo.tone === 'amber'
        ? 'text-amber-700 dark:text-amber-400'
        : expiryInfo.tone === 'rose'
          ? 'text-rose-700 dark:text-rose-400'
          : expiryInfo.tone === 'sky'
            ? 'text-sky-700 dark:text-sky-400'
            : 'text-slate-600 dark:text-slate-400';

  const expiryCardClasses =
    expiryInfo.status === 'expired'
      ? 'border-rose-300/80 dark:border-rose-500/40 bg-rose-50/40 dark:bg-rose-950/15'
      : expiryInfo.status === 'expiring_soon' || expiryInfo.status === 'expires_today'
        ? 'border-amber-300/80 dark:border-amber-500/40 bg-amber-50/40 dark:bg-amber-950/15'
        : 'border-slate-200 dark:border-slate-800';

  useEffect(() => {
    if (!customerProfile) return;
    setRenewProfile((prev) => prev || customerProfile.profile || 'الباقة الشهرية');
    const parsed = parsePriceEgp(customerProfile.price);
    setRenewAmount((prev) => prev || (parsed > 0 ? String(parsed) : '200'));
  }, [customerProfile]);

  const handleSelectPackage = (pkg: PortalPackageOption) => {
    setSelectedPkgId(pkg.id);
    setRenewProfile(pkg.profileName);
    setRenewAmount(String(pkg.priceEgp));
    setRenewFeedback(null);
    setCatalogStatusNote(
      `تم اختيار «${pkg.displayName}» (${pkg.priceEgp} ج.م) — يمكنك تعديل البيانات أو تأكيد الطلب بالأسفل.`
    );
    window.setTimeout(() => {
      renewalFormRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }, 60);
  };

  const handleManualProfileChange = (nextValue: string) => {
    setRenewProfile(nextValue);
    const trimmed = nextValue.trim().toLowerCase();
    const matched = enabledPackages.find(
      (p) => p.profileName.trim().toLowerCase() === trimmed
    );
    setSelectedPkgId(matched ? matched.id : null);
  };

  const handleRefreshPackagesCatalog = async () => {
    setCatalogStatusNote(null);
    const res = await refreshPublicPortalCatalog();
    if (res.ok) {
      setCatalogStatusNote(
        res.count > 0
          ? `تم تحديث القائمة (${res.count} باقة متاحة الآن).`
          : 'تم التحقق من السيرفر — لا توجد باقات منشورة حالياً.'
      );
    }
  };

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
      setRenewFeedback({
        ok: true,
        text: 'تم إرسال طلب التجديد للإدارة بنجاح — سيتم تفعيل باقتك وتصفير الاستهلاك تلقائياً فور الموافقة.',
      });
      notify({
        title: 'تم إرسال طلب التجديد للإدارة',
        body: `طلب باقة ${renewProfile || customerProfile?.profile || 'الباقة الشهرية'} قيد المراجعة وسيتم التفعيل تلقائياً فور الموافقة.`,
        severity: 'success',
        category: 'renewal',
        targetTab: 'packages',
        persistInInbox: true,
      });
      setRenewRef('');
      setRenewNote('');
    } catch {
      setRenewFeedback({
        ok: false,
        text: 'تعذر إرسال الطلب حالياً. تأكد من اتصالك بالإنترنت أو تواصل مع الإدارة عبر واتساب.',
      });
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
      notify({
        title: 'تم إرسال بلاغ الدعم الفني',
        body: 'سيصلك إشعار فوري هنا فور رد فريق الدعم الفني على بلاغك.',
        severity: 'info',
        category: 'ticket',
        targetTab: 'account',
        persistInInbox: true,
      });
      setTicketDesc('');
      setTicketOpen(false);
    } catch {
      setTicketFeedback('تعذر إرسال البلاغ حالياً. يرجى المحاولة مرة أخرى.');
    } finally {
      setTicketBusy(false);
    }
  };

  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setPassBusy(true);
    setPassFeedback(null);
    try {
      const res = await changeCustomerPortalPassword(oldPass, newPass, confirmPass);
      setPassFeedback({ ok: res.ok, text: res.message });
      if (res.ok) {
        notify({
          title: 'تم تحديث كلمة مرور التطبيق',
          body: 'يمكنك الآن تسجيل الدخول ببوابة المشترك بكلمة المرور الجديدة.',
          severity: 'success',
          category: 'system',
          targetTab: 'account',
        });
        setOldPass('');
        setNewPass('');
        setConfirmPass('');
      }
    } finally {
      setPassBusy(false);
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
        if (!silent) {
          void refreshPublicPortalCatalog();
        }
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
    [customerProfile, requestCustomerRefresh, refreshPublicPortalCatalog, autoRefresh.intervalSec]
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

  useEffect(() => {
    if (customerControlOrder.status === 'done' || customerControlOrder.status === 'failed') {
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

  useEffect(() => {
    if (!autoRefresh.enabled || !customerProfile) return;
    setSecondsLeft(autoRefresh.intervalSec);

    const timerId = window.setInterval(() => {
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
      ? publicPortalCatalog.wispName || 'Mossad Net'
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

  const supportPhone =
    publicPortalCatalog.supportPhone ||
    customerProfile.supportPhone ||
    portalConfig.supportPhone ||
    '';
  const whatsappPhone =
    publicPortalCatalog.whatsappSupportPhone || supportPhone;
  const cleanSupportDigits = supportPhone.replace(/[^\d]/g, '');
  const cleanWaDigits = whatsappPhone.replace(/[^\d]/g, '');
  const whatsappUrl = cleanWaDigits
    ? `https://wa.me/${cleanWaDigits.startsWith('0') ? `2${cleanWaDigits}` : cleanWaDigits}`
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
        notify({
          title: 'تعذر تنفيذ التحكم في الباقة',
          body: res.message,
          severity: 'critical',
          category: 'control',
          targetTab: 'control',
        });
      } else if (res.source === 'demo') {
        setToggleBusy(false);
        setToggleTone('ok');
        setToggleNote(res.message);
        notify({
          title: nextAction === 'pause' ? 'تم إيقاف الباقة مؤقتاً' : 'تم تشغيل الباقة بنجاح',
          body: res.message,
          severity: 'success',
          category: 'control',
          targetTab: 'control',
        });
      } else {
        setToggleNote(res.message);
      }
    } catch {
      setToggleBusy(false);
      setToggleTone('err');
      setToggleNote('تعذر الاتصال بالسحابة حالياً — حاول مرة أخرى.');
    }
  };

  const tabs: Array<{
    id: CustomerPortalTab;
    mobileLabel: string;
    desktopLabel: string;
    icon: React.FC<{ className?: string }>;
  }> = [
    { id: 'usage', mobileLabel: 'الاستهلاك', desktopLabel: 'الاستهلاك والباقة', icon: Activity },
    { id: 'control', mobileLabel: 'التحكم', desktopLabel: 'التحكم في الباقة', icon: Power },
    { id: 'packages', mobileLabel: 'الباقات', desktopLabel: 'الباقات والتجديد', icon: Layers },
    { id: 'account', mobileLabel: 'حسابي', desktopLabel: 'حسابي والدعم', icon: User },
  ];

  const statusLabel = isCustomerPaused
    ? 'متوقف مؤقتاً بواسطتك'
    : isDisabled
      ? 'موقوف من الإدارة'
      : isExpired
        ? 'الاشتراك منتهي'
        : customerProfile.online
          ? 'متصل الآن'
          : 'اشتراك فعّال';

  const statusClasses = isCustomerPaused
    ? 'bg-amber-100 dark:bg-amber-950 text-amber-700 dark:text-amber-300'
    : isDisabled
      ? 'bg-rose-100 dark:bg-rose-950 text-rose-700 dark:text-rose-300'
      : isExpired
        ? 'bg-amber-100 dark:bg-amber-950 text-amber-700 dark:text-amber-300'
        : customerProfile.online
          ? 'bg-emerald-100 dark:bg-emerald-950 text-emerald-700 dark:text-emerald-300'
          : 'bg-sky-100 dark:bg-sky-950 text-sky-700 dark:text-sky-300';

  return (
    <div
      className="min-h-screen bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 pb-20 md:pb-10"
      dir="rtl"
    >
      {/* Compact Sticky Top Header (h-14 mobile / h-16 desktop — combined sticky height <= 15% of mobile viewport) */}
      <header className="sticky top-0 z-30 h-14 md:h-16 px-4 sm:px-6 border-b border-slate-200 dark:border-slate-800 bg-white/95 dark:bg-slate-900/95 backdrop-blur-xs">
        <div className="max-w-5xl mx-auto h-full flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 md:w-9 md:h-9 rounded-xl bg-sky-600 text-white flex items-center justify-center shrink-0">
              <Radio className="w-4 h-4 md:w-5 md:h-5" />
            </div>
            <div className="min-w-0">
              <div className="text-sm font-bold text-slate-900 dark:text-white truncate">
                {brandName}
              </div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                {customerProfile.fullName}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
            <span
              className={`hidden sm:inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-bold ${statusClasses}`}
            >
              <Wifi className="w-3 h-3" />
              {statusLabel}
            </span>
            <NotificationBellButton
              testId="customer-notif-bell"
              onNavigate={handleCustomerNotificationNavigate}
            />
            <button
              type="button"
              onClick={onToggleDarkMode}
              aria-label={darkMode ? 'التبديل إلى الوضع الفاتح' : 'التبديل إلى الوضع الداكن'}
              className="min-w-[40px] min-h-[40px] inline-flex items-center justify-center rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
            >
              {darkMode ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </button>
            <button
              type="button"
              onClick={logout}
              className="min-h-[40px] inline-flex items-center gap-1.5 px-2.5 sm:px-3 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span>خروج</span>
            </button>
          </div>
        </div>
      </header>

      <main className="max-w-5xl mx-auto px-4 sm:px-6 pt-4 md:pt-6 space-y-5">
        {/* Desktop Segmented Horizontal Tab Bar */}
        <nav
          aria-label="أقسام بوابة المشترك"
          data-testid="customer-desktop-tabs"
          className="hidden md:grid grid-cols-4 gap-1.5 p-1.5 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-xs"
        >
          {tabs.map((tab) => {
            const Icon = tab.icon;
            const isActive = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                data-testid={`customer-tab-desktop-${tab.id}`}
                aria-current={isActive ? 'page' : undefined}
                onClick={() => setActiveTab(tab.id)}
                className={`min-h-[44px] flex items-center justify-center gap-2 rounded-xl px-3 py-2 text-sm font-bold transition-colors cursor-pointer ${
                  isActive
                    ? 'bg-sky-600 text-white shadow-xs'
                    : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                }`}
              >
                <Icon className="w-4 h-4 shrink-0" />
                <span className="truncate">{tab.desktopLabel}</span>
              </button>
            );
          })}
        </nav>

        {/* ==================== TAB 1: USAGE & OVERVIEW ==================== */}
        {activeTab === 'usage' && (
          <div data-testid="customer-panel-usage" className="space-y-4">
            {/* Active Announcements */}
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

            {/* Greeting & Live Sync Card */}
            <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-5 space-y-4 shadow-xs">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="space-y-1.5 min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <h1 className="text-lg sm:text-xl font-bold text-slate-900 dark:text-white">
                      أهلاً، {customerProfile.fullName}
                    </h1>
                    <span
                      className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-md text-xs font-bold ${statusClasses}`}
                    >
                      <Wifi className="w-3 h-3" />
                      {statusLabel}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-500 dark:text-slate-400">
                    <span className="inline-flex items-center gap-1" data-testid="customer-last-synced">
                      <Clock className="w-3.5 h-3.5 text-slate-400" />
                      آخر تحديث: {formatRelativeArabic(customerProfile.lastSyncedAt)}
                    </span>
                    {expiryInfo.status !== 'unknown' && (
                      <span
                        data-testid="customer-header-expiry"
                        className={`inline-flex items-center gap-1.5 font-semibold ${expiryToneText}`}
                      >
                        <Calendar className="w-3.5 h-3.5 shrink-0" />
                        <span>{expiryInfo.headline}</span>
                        {expiryInfo.status !== 'unlimited' && (
                          <>
                            <span className="text-slate-400 dark:text-slate-500 font-normal">·</span>
                            <strong className="font-mono-num" dir="ltr">
                              {expiryInfo.formattedDate}
                            </strong>
                          </>
                        )}
                      </span>
                    )}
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
                  {liveLoading ? 'جاري التحديث...' : 'تحديث الاستهلاك الآن'}
                </button>
              </div>

              {/* Compact Auto-Refresh Controls */}
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 p-3 flex flex-wrap items-center justify-between gap-2.5">
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    data-testid="customer-autorefresh-toggle"
                    aria-pressed={autoRefresh.enabled}
                    onClick={handleToggleAutoRefresh}
                    className={`min-h-[40px] inline-flex items-center gap-2 px-3 py-1.5 rounded-lg border text-xs font-bold transition-colors cursor-pointer ${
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
                    <span>{autoRefresh.enabled ? 'تحديث تلقائي: مفعّل' : 'تحديث تلقائي: متوقف'}</span>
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
                      className="min-h-[40px] rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs font-semibold text-slate-800 dark:text-slate-100 cursor-pointer"
                    >
                      {CUSTOMER_REFRESH_INTERVAL_OPTIONS.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <div className="text-xs text-slate-500 dark:text-slate-400">
                  {autoRefresh.enabled ? (
                    <span data-testid="customer-countdown">
                      التحديث القادم خلال{' '}
                      <strong className="font-mono-num text-sky-600 dark:text-sky-400">
                        {formatCountdownArabic(secondsLeft)}
                      </strong>
                    </span>
                  ) : (
                    <span>التحديث اليدوي مفعّل</span>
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

            {/* Quota Progress + 4 Tabular Metrics */}
            <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-6 space-y-5 shadow-xs">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
                  <Activity className="w-5 h-5 text-sky-500" />
                  استهلاك الباقة الحالية
                </h2>
                {hasLimit && (
                  <span className="text-sm font-bold font-mono-num text-slate-800 dark:text-slate-100">
                    {usagePct}% مستهلك
                  </span>
                )}
              </div>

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
                      <strong className="font-mono-num text-slate-900 dark:text-white" dir="ltr">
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

              <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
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

            {/* Current Subscription Summary Strip */}
            <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-5 space-y-3 shadow-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
                  <Gauge className="w-4 h-4 text-emerald-500" />
                  تفاصيل باقتك الحالية
                </h2>
                <button
                  type="button"
                  onClick={() => setActiveTab('packages')}
                  className="text-xs font-bold text-emerald-600 dark:text-emerald-400 hover:underline cursor-pointer"
                >
                  تجديد أو تغيير الباقة ←
                </button>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs">
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-3">
                  <div className="text-slate-500 dark:text-slate-400">الباقة</div>
                  <div className="text-sm font-bold text-slate-900 dark:text-white mt-0.5 truncate">
                    {currentCatalogPkg?.displayName || customerProfile.profile || 'الباقة الأساسية'}
                  </div>
                </div>
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-3">
                  <div className="text-slate-500 dark:text-slate-400">السرعة</div>
                  <div className="text-sm font-bold font-mono-num text-sky-600 dark:text-sky-400 mt-0.5" dir="ltr">
                    {customerProfile.rateLimit || currentCatalogPkg?.speedLabel || 'حسب الباقة'}
                  </div>
                </div>
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-3">
                  <div className="text-slate-500 dark:text-slate-400">السعر / المدة</div>
                  <div className="text-sm font-bold text-slate-900 dark:text-white mt-0.5">
                    {(() => {
                      const parsedPrice = parsePriceEgp(customerProfile.price);
                      const priceLabel =
                        parsedPrice > 0
                          ? `${parsedPrice} ج.م`
                          : currentCatalogPkg && currentCatalogPkg.priceEgp > 0
                            ? `${currentCatalogPkg.priceEgp} ج.م`
                            : '—';
                      const validityAr = formatMikrotikValidityArabic(effectiveCurrentValidity);
                      return `${priceLabel}${validityAr ? ` · ${validityAr}` : ''}`;
                    })()}
                  </div>
                </div>
                <div className={`rounded-xl border p-3 ${expiryCardClasses}`}>
                  <div className="text-slate-500 dark:text-slate-400 flex items-center gap-1">
                    <Calendar className={`w-3.5 h-3.5 shrink-0 ${expiryToneText}`} />
                    <span>انتهاء الباقة</span>
                  </div>
                  <div
                    data-testid="customer-expiry-remaining"
                    className={`text-sm font-bold mt-0.5 ${expiryToneText}`}
                  >
                    {expiryInfo.headline}
                  </div>
                  {expiryInfo.status !== 'unknown' && expiryInfo.status !== 'unlimited' && (
                    <div
                      data-testid="customer-expiry-date"
                      className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 flex flex-wrap items-center gap-1"
                    >
                      <span className="font-mono-num" dir="ltr">
                        {expiryInfo.formattedDate}
                      </span>
                      {expiryInfo.isEstimated && (
                        <span className="text-[10px] text-slate-400 dark:text-slate-500">
                          · محسوب من التجديد
                        </span>
                      )}
                    </div>
                  )}
                </div>
              </div>
            </section>
          </div>
        )}

        {/* ==================== TAB 2: REMOTE PACKAGE CONTROL ==================== */}
        {activeTab === 'control' && (
          <div data-testid="customer-panel-control" className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {/* Remote Power Toggle Card */}
            <section
              className={`rounded-2xl border p-5 sm:p-6 space-y-5 shadow-xs ${
                isCustomerPaused
                  ? 'border-amber-500/40 bg-amber-50/50 dark:bg-amber-950/20'
                  : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900'
              }`}
            >
              <div className="flex items-center gap-3">
                <div
                  className={`w-12 h-12 rounded-2xl flex items-center justify-center shrink-0 ${
                    isCustomerPaused
                      ? 'bg-amber-500/15 text-amber-600 dark:text-amber-400'
                      : isDisabled
                        ? 'bg-rose-500/15 text-rose-600 dark:text-rose-400'
                        : 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
                  }`}
                >
                  <Power className="w-6 h-6" />
                </div>
                <div>
                  <h2 className="text-base font-bold text-slate-900 dark:text-white">
                    تشغيل وإيقاف الباقة عن بُعد
                  </h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    الحالة الحالية: <strong className="text-slate-800 dark:text-slate-200">{statusLabel}</strong>
                  </p>
                </div>
              </div>

              <p className="text-xs sm:text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
                {isCustomerPaused
                  ? 'الباقة متوقفة حالياً بطلبك وتم فصل الجلسة النشطة في المنزل — اضغط «تشغيل الباقة الآن» لإعادة الإنترنت فوراً.'
                  : isAdminDisabled
                    ? 'الحساب موقوف حالياً من قِبل إدارة الشبكة — لإعادة التفعيل يرجى إرسال طلب تجديد أو التواصل مع الإدارة.'
                    : isExpired
                      ? 'صلاحية الباقة الحالية منتهية — افتح تبويب «الباقات والتجديد» لإرسال طلب تجديد.'
                      : 'يمكنك إيقاف الإنترنت مؤقتاً وفصل الجلسة المفتوحة وأنت بالخارج للحفاظ على جيجات باقتك، ثم إعادة تشغيلها بضغطة زر وقت عودتك.'}
              </p>

              {isCustomerPaused ? (
                <button
                  type="button"
                  data-testid="customer-resume-package-btn"
                  disabled={isControlInFlight}
                  onClick={() => void handleTogglePackage('resume')}
                  className="w-full min-h-[48px] inline-flex items-center justify-center gap-2 px-5 py-3 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-60 text-white text-sm font-bold cursor-pointer shadow-xs transition-colors"
                >
                  {isControlInFlight ? (
                    <Loader2 className="w-5 h-5 animate-spin" />
                  ) : (
                    <PlayCircle className="w-5 h-5" />
                  )}
                  <span>{isControlInFlight ? 'جاري تشغيل الباقة...' : 'تشغيل الباقة الآن'}</span>
                </button>
              ) : (
                <button
                  type="button"
                  data-testid="customer-pause-package-btn"
                  disabled={isControlInFlight || isAdminDisabled || isExpired}
                  onClick={() => void handleTogglePackage('pause')}
                  className="w-full min-h-[48px] inline-flex items-center justify-center gap-2 px-5 py-3 rounded-xl bg-rose-600 hover:bg-rose-500 disabled:opacity-50 disabled:cursor-not-allowed text-white text-sm font-bold cursor-pointer shadow-xs transition-colors"
                >
                  {isControlInFlight ? (
                    <Loader2 className="w-5 h-5 animate-spin" />
                  ) : (
                    <PauseCircle className="w-5 h-5" />
                  )}
                  <span>{isControlInFlight ? 'جاري إيقاف الباقة...' : 'إيقاف الباقة مؤقتاً'}</span>
                </button>
              )}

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
            </section>

            {/* Live Connection Status Card */}
            <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 sm:p-6 space-y-4 shadow-xs">
              <h2 className="text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
                <Wifi className="w-5 h-5 text-sky-500" />
                حالة الاتصال المباشر
              </h2>

              <div className="space-y-2.5 text-xs">
                <div className="flex items-center justify-between rounded-xl bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800 px-3.5 py-3">
                  <span className="text-slate-500 dark:text-slate-400">حالة الجلسة</span>
                  <span className={`px-2.5 py-0.5 rounded-md font-bold ${statusClasses}`}>
                    {statusLabel}
                  </span>
                </div>

                <div className="flex items-center justify-between rounded-xl bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800 px-3.5 py-3">
                  <span className="text-slate-500 dark:text-slate-400">عنوان IP الحالي</span>
                  <span className="font-mono-num font-bold text-slate-900 dark:text-white" dir="ltr">
                    {customerProfile.framedIp || (customerProfile.online ? 'متصل' : 'غير متصل')}
                  </span>
                </div>

                <div className="flex items-center justify-between rounded-xl bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800 px-3.5 py-3">
                  <span className="text-slate-500 dark:text-slate-400">السرعة المخصصة</span>
                  <span className="font-mono-num font-bold text-sky-600 dark:text-sky-400" dir="ltr">
                    {customerProfile.rateLimit || 'حسب الباقة'}
                  </span>
                </div>

                <div className="flex items-center justify-between rounded-xl bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800 px-3.5 py-3">
                  <span className="text-slate-500 dark:text-slate-400">مدة الاستخدام</span>
                  <span className="font-mono-num font-bold text-slate-900 dark:text-white" dir="ltr">
                    {customerProfile.uptimeUsed || '00:00:00'}
                  </span>
                </div>

                <div className="flex items-center justify-between rounded-xl bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800 px-3.5 py-3">
                  <span className="text-slate-500 dark:text-slate-400 flex items-center gap-1">
                    <Globe className="w-3.5 h-3.5" />
                    بوابة الراوتر
                  </span>
                  <span className="font-mono-num font-semibold text-slate-700 dark:text-slate-300" dir="ltr">
                    {customerProfile.portalUrl.replace(/^https?:\/\//, '')}
                  </span>
                </div>
              </div>
            </section>
          </div>
        )}

        {/* ==================== TAB 3: PACKAGES CATALOG & RENEWAL ==================== */}
        {activeTab === 'packages' && (
          <div data-testid="customer-panel-packages" className="space-y-5">
            {/* Live Current Package & Expiry Strip */}
            <section
              data-testid="customer-packages-expiry-banner"
              className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-4 py-3.5 flex flex-wrap items-center justify-between gap-3 shadow-xs"
            >
              <div className="flex items-center gap-2.5 min-w-0">
                <div className="w-9 h-9 rounded-xl bg-slate-100 dark:bg-slate-800 flex items-center justify-center shrink-0">
                  <Calendar className={`w-4 h-4 ${expiryToneText}`} />
                </div>
                <div className="min-w-0">
                  <div className="text-xs text-slate-500 dark:text-slate-400">
                    باقتك الحالية:{' '}
                    <strong className="text-slate-800 dark:text-slate-200">
                      {customerProfile.profile || 'الباقة الأساسية'}
                    </strong>
                  </div>
                  <div
                    className={`text-sm font-bold mt-0.5 flex flex-wrap items-center gap-1.5 ${expiryToneText}`}
                  >
                    <span>{expiryInfo.headline}</span>
                    {expiryInfo.status !== 'unknown' && expiryInfo.status !== 'unlimited' && (
                      <>
                        <span className="text-slate-400 dark:text-slate-500 font-normal">·</span>
                        <span
                          className="font-mono-num text-xs text-slate-600 dark:text-slate-300"
                          dir="ltr"
                        >
                          {expiryInfo.formattedDate}
                        </span>
                      </>
                    )}
                    {expiryInfo.isEstimated && (
                      <span className="text-[11px] font-normal text-slate-500 dark:text-slate-400">
                        (محسوب من التجديد)
                      </span>
                    )}
                  </div>
                </div>
              </div>
              {customerProfile.validity && (
                <div className="text-xs text-slate-500 dark:text-slate-400 font-mono-num" dir="ltr">
                  {customerProfile.validity}
                </div>
              )}
            </section>

            {/* Live Status of Latest Renewal Request */}
            {customerRenewalRequest && (
              <section
                data-testid="customer-renewal-status-card"
                className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-5 space-y-2.5 shadow-xs"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="text-sm font-bold text-slate-900 dark:text-white">
                    آخر طلب تجديد: {customerRenewalRequest.requestedProfile} ({customerRenewalRequest.amountEgp} ج.م)
                  </div>
                  <span
                    className={`px-2.5 py-1 rounded-md text-xs font-bold ${
                      customerRenewalRequest.status === 'approved'
                        ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300'
                        : customerRenewalRequest.status === 'rejected'
                          ? 'bg-rose-100 text-rose-700 dark:bg-rose-500/20 dark:text-rose-300'
                          : 'bg-amber-100 text-amber-700 dark:bg-amber-500/20 dark:text-amber-300'
                    }`}
                  >
                    {customerRenewalRequest.status === 'approved'
                      ? 'تمت الموافقة ✓'
                      : customerRenewalRequest.status === 'rejected'
                        ? 'مرفوض'
                        : 'بانتظار مراجعة الإدارة'}
                  </span>
                </div>

                {customerRenewalRequest.status === 'approved' &&
                  customerRenewalRequest.executionStatus &&
                  customerRenewalRequest.executionStatus !== 'idle' && (
                    <div
                      className={`rounded-xl border px-3.5 py-2.5 text-xs flex items-start gap-2 ${
                        customerRenewalRequest.executionStatus === 'completed'
                          ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                          : customerRenewalRequest.executionStatus === 'failed'
                            ? 'border-rose-500/30 bg-rose-500/10 text-rose-700 dark:text-rose-300'
                            : 'border-sky-500/30 bg-sky-500/10 text-sky-700 dark:text-sky-300'
                      }`}
                    >
                      {customerRenewalRequest.executionStatus === 'completed' ? (
                        <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
                      ) : customerRenewalRequest.executionStatus === 'failed' ? (
                        <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                      ) : (
                        <Loader2 className="w-4 h-4 shrink-0 mt-0.5 animate-spin" />
                      )}
                      <div>
                        <div className="font-bold">
                          {customerRenewalRequest.executionStatus === 'completed'
                            ? 'تم تفعيل باقتك الجديدة وتصفير العدادات تلقائياً!'
                            : customerRenewalRequest.executionStatus === 'failed'
                              ? 'تعذر التفعيل التلقائي — تواصل مع الإدارة'
                              : 'جاري تفعيل الباقة تلقائياً على الراوتر...'}
                        </div>
                        {customerRenewalRequest.executionNote && (
                          <div className="opacity-90 mt-0.5">{customerRenewalRequest.executionNote}</div>
                        )}
                      </div>
                    </div>
                  )}

                {customerRenewalRequest.adminNote && (
                  <p className="text-xs text-slate-600 dark:text-slate-300">
                    ملاحظة الإدارة: {customerRenewalRequest.adminNote}
                  </p>
                )}
              </section>
            )}

            {/* Available Packages Catalog */}
            <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-5 space-y-4 shadow-xs">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h2 className="text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
                    <Layers className="w-5 h-5 text-emerald-500" />
                    الباقات المتاحة في الشبكة
                  </h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    اضغط على أي باقة لتعبئة نموذج التجديد باسمها وسعرها تلقائياً مع إمكانية التعديل اليدوي
                  </p>
                </div>
                <button
                  type="button"
                  data-testid="customer-refresh-packages-btn"
                  disabled={portalCatalogLoading}
                  onClick={handleRefreshPackagesCatalog}
                  className="min-h-[44px] inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-semibold text-slate-700 dark:text-slate-200 disabled:opacity-60 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${portalCatalogLoading ? 'animate-spin' : ''}`} />
                  {portalCatalogLoading ? 'جاري التحديث...' : 'تحديث الباقات'}
                </button>
              </div>

              {portalCatalogError && (
                <div
                  role="alert"
                  className="rounded-xl border border-rose-200 dark:border-rose-900/60 bg-rose-50 dark:bg-rose-950/30 px-3.5 py-2.5 text-xs text-rose-700 dark:text-rose-300 flex flex-wrap items-center justify-between gap-2"
                >
                  <span>{portalCatalogError}</span>
                  <button
                    type="button"
                    onClick={handleRefreshPackagesCatalog}
                    className="min-h-[36px] px-3 py-1 rounded-lg bg-rose-600 hover:bg-rose-700 text-white font-semibold cursor-pointer"
                  >
                    إعادة المحاولة
                  </button>
                </div>
              )}

              {catalogStatusNote && !portalCatalogError && (
                <div
                  role="status"
                  className="rounded-xl border border-emerald-200/80 dark:border-emerald-900/60 bg-emerald-50/70 dark:bg-emerald-950/25 px-3.5 py-2 text-xs text-emerald-800 dark:text-emerald-300"
                >
                  {catalogStatusNote}
                </div>
              )}

              {portalCatalogLoading && enabledPackages.length === 0 ? (
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                  {[0, 1, 2].map((idx) => (
                    <div
                      key={idx}
                      className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/50 p-4 space-y-3 animate-pulse"
                    >
                      <div className="h-4 w-2/3 rounded bg-slate-200 dark:bg-slate-800" />
                      <div className="h-3 w-1/2 rounded bg-slate-200 dark:bg-slate-800" />
                      <div className="h-9 w-full rounded-lg bg-slate-200 dark:bg-slate-800" />
                    </div>
                  ))}
                </div>
              ) : enabledPackages.length === 0 ? (
                <div className="rounded-xl border border-dashed border-slate-300 dark:border-slate-700 p-5 text-center space-y-2.5 text-xs text-slate-500 dark:text-slate-400">
                  <p>
                    لا توجد باقات منشورة في الكتالوج حالياً — يمكنك الضغط على «تحديث الباقات» أو كتابة اسم الباقة المطلوبة مباشرة في نموذج التجديد بالأسفل (باقتك الحالية:{' '}
                    <strong className="text-slate-700 dark:text-slate-200">
                      {customerProfile.profile || 'الباقة الشهرية'}
                    </strong>
                    ).
                  </p>
                </div>
              ) : (
                <div
                  data-testid="customer-packages-catalog"
                  className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3"
                >
                  {enabledPackages.map((pkg) => {
                    const isCurrent =
                      customerProfile.profile.trim().toLowerCase() ===
                      pkg.profileName.trim().toLowerCase();
                    const isSelected =
                      selectedPkgId !== null
                        ? selectedPkgId === pkg.id
                        : renewProfile.trim().toLowerCase() === pkg.profileName.trim().toLowerCase();
                    const metaParts = [pkg.speedLabel, pkg.quotaLabel, pkg.validityLabel].filter(Boolean);

                    return (
                      <button
                        key={pkg.id}
                        type="button"
                        aria-pressed={isSelected}
                        data-testid={`customer-pkg-card-${pkg.id}`}
                        onClick={() => handleSelectPackage(pkg)}
                        className={`text-right rounded-2xl border-2 p-4 flex flex-col justify-between gap-3 transition-colors cursor-pointer ${
                          isSelected
                            ? 'border-emerald-500 bg-emerald-50/60 dark:bg-emerald-950/25 shadow-xs'
                            : 'border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 hover:border-sky-400 dark:hover:border-sky-600'
                        }`}
                      >
                        <div className="space-y-2 w-full">
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <div className="font-bold text-sm text-slate-900 dark:text-white">
                                {pkg.displayName}
                              </div>
                              {isCurrent && (
                                <div className="mt-0.5 text-[11px] font-semibold text-sky-600 dark:text-sky-400">
                                  باقتك الحالية
                                </div>
                              )}
                            </div>
                            <div className="text-left shrink-0">
                              <span className="text-lg font-extrabold font-mono-num tabular-nums text-emerald-600 dark:text-emerald-400">
                                {pkg.priceEgp}
                              </span>
                              <span className="text-[11px] text-slate-500 mr-0.5">ج.م</span>
                            </div>
                          </div>

                          {metaParts.length > 0 && (
                            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-600 dark:text-slate-300">
                              {metaParts.map((part, idx) => (
                                <React.Fragment key={`${pkg.id}_m_${idx}`}>
                                  {idx > 0 && <span aria-hidden="true" className="text-slate-400">·</span>}
                                  <span className="font-mono-num tabular-nums">{part}</span>
                                </React.Fragment>
                              ))}
                            </div>
                          )}

                          {pkg.description && (
                            <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
                              {pkg.description}
                            </p>
                          )}
                        </div>

                        <div
                          className={`w-full min-h-[40px] flex items-center justify-center rounded-xl text-center text-xs font-bold ${
                            isSelected
                              ? 'bg-emerald-600 text-white'
                              : 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200'
                          }`}
                        >
                          {isSelected ? '✓ مختارة للتجديد' : 'اختيار هذه الباقة'}
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
            </section>

            {/* Payment Numbers + Renewal Submission Form (2 columns on desktop) */}
            <div className="grid grid-cols-1 md:grid-cols-5 gap-4">
              {/* Payment Numbers */}
              <section className="md:col-span-2 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-5 space-y-3 shadow-xs h-fit">
                <h3 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
                  <CreditCard className="w-4 h-4 text-emerald-500" />
                  حسابات التحويل والدفع
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  حوّل قيمة الباقة ثم أرسل رقم العملية هنا للتفعيل التلقائي فور المراجعة
                </p>

                {vodafoneCashNumber || instapayHandle || fawryCode ? (
                  <div className="space-y-2.5 text-xs">
                    {vodafoneCashNumber && (
                      <div className="flex items-center justify-between gap-2 rounded-xl bg-slate-50 dark:bg-slate-950/70 border border-slate-200 dark:border-slate-800 p-3">
                        <div>
                          <div className="text-[11px] text-slate-500">فودافون كاش</div>
                          <div className="font-mono-num font-bold text-sm text-rose-600 dark:text-rose-400 mt-0.5" dir="ltr">
                            {vodafoneCashNumber}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => handleCopy('vfc', vodafoneCashNumber)}
                          className="min-w-[40px] min-h-[40px] inline-flex items-center justify-center rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                          aria-label="نسخ رقم فودافون كاش"
                        >
                          {copiedField === 'vfc' ? (
                            <Check className="w-4 h-4 text-emerald-500" />
                          ) : (
                            <Copy className="w-4 h-4 text-slate-500" />
                          )}
                        </button>
                      </div>
                    )}

                    {instapayHandle && (
                      <div className="flex items-center justify-between gap-2 rounded-xl bg-slate-50 dark:bg-slate-950/70 border border-slate-200 dark:border-slate-800 p-3">
                        <div className="min-w-0">
                          <div className="text-[11px] text-slate-500">إنستاباي (InstaPay)</div>
                          <div className="font-mono-num font-bold text-sm text-violet-600 dark:text-violet-400 mt-0.5 truncate" dir="ltr">
                            {instapayHandle}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => handleCopy('instapay', instapayHandle)}
                          className="min-w-[40px] min-h-[40px] inline-flex items-center justify-center rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 shrink-0 cursor-pointer"
                          aria-label="نسخ حساب إنستاباي"
                        >
                          {copiedField === 'instapay' ? (
                            <Check className="w-4 h-4 text-emerald-500" />
                          ) : (
                            <Copy className="w-4 h-4 text-slate-500" />
                          )}
                        </button>
                      </div>
                    )}

                    {fawryCode && (
                      <div className="flex items-center justify-between gap-2 rounded-xl bg-slate-50 dark:bg-slate-950/70 border border-slate-200 dark:border-slate-800 p-3">
                        <div>
                          <div className="text-[11px] text-slate-500">كود خدمة فوري</div>
                          <div className="font-mono-num font-bold text-sm text-amber-600 dark:text-amber-400 mt-0.5" dir="ltr">
                            {fawryCode}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => handleCopy('fawry', fawryCode)}
                          className="min-w-[40px] min-h-[40px] inline-flex items-center justify-center rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                          aria-label="نسخ كود فوري"
                        >
                          {copiedField === 'fawry' ? (
                            <Check className="w-4 h-4 text-emerald-500" />
                          ) : (
                            <Copy className="w-4 h-4 text-slate-500" />
                          )}
                        </button>
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="rounded-xl bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800 p-3 text-xs text-slate-500">
                    يمكنك الدفع نقداً للمحصّل أو التواصل مع الإدارة للحصول على رقم التحويل.
                  </div>
                )}
              </section>

              {/* Renewal Form */}
              <form
                ref={renewalFormRef}
                onSubmit={handleSubmitRenewal}
                data-testid="customer-renewal-form"
                className="md:col-span-3 rounded-2xl border border-emerald-200/80 dark:border-emerald-900/60 bg-white dark:bg-slate-900 p-4 sm:p-5 space-y-3.5 shadow-xs"
              >
                <h3 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
                  <Send className="w-4 h-4 text-emerald-500" />
                  تأكيد وإرسال طلب التجديد
                </h3>

                {renewFeedback && (
                  <div
                    role="status"
                    data-testid="customer-renewal-feedback"
                    className={`rounded-xl border px-3.5 py-2.5 text-xs flex items-center gap-2 ${
                      renewFeedback.ok
                        ? 'bg-emerald-50 dark:bg-emerald-950/30 border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300'
                        : 'bg-rose-50 dark:bg-rose-950/30 border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300'
                    }`}
                  >
                    <CheckCircle2 className="w-4 h-4 shrink-0" />
                    <span>{renewFeedback.text}</span>
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="cr-profile" className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">
                      الباقة المطلوبة
                    </label>
                    {enabledPackages.length > 0 ? (
                      <select
                        id="cr-profile"
                        required
                        value={renewProfile}
                        onChange={(e) => {
                          const val = e.target.value;
                          const matched = enabledPackages.find(
                            (p) => p.profileName.trim().toLowerCase() === val.trim().toLowerCase()
                          );
                          if (matched) {
                            handleSelectPackage(matched);
                          } else {
                            handleManualProfileChange(val);
                          }
                        }}
                        className="w-full min-h-[44px] rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs sm:text-sm"
                      >
                        {!enabledPackages.some(
                          (p) =>
                            p.profileName.trim().toLowerCase() === renewProfile.trim().toLowerCase()
                        ) &&
                          renewProfile.trim() && (
                            <option value={renewProfile}>{renewProfile} (باقتك الحالية)</option>
                          )}
                        {enabledPackages.map((pkg) => (
                          <option key={pkg.id} value={pkg.profileName}>
                            {pkg.displayName}
                            {pkg.priceEgp > 0 ? ` — ${pkg.priceEgp} ج.م` : ''}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <input
                        id="cr-profile"
                        required
                        value={renewProfile}
                        onChange={(e) => handleManualProfileChange(e.target.value)}
                        placeholder="اختر من الباقات بالأعلى أو اكتب اسم الباقة"
                        className="w-full min-h-[44px] rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs sm:text-sm"
                      />
                    )}
                  </div>
                  <div>
                    <label htmlFor="cr-amount" className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">
                      المبلغ (ج.م)
                    </label>
                    <input
                      id="cr-amount"
                      required
                      type="number"
                      min={0}
                      dir="ltr"
                      readOnly={
                        enabledPackages.length > 0 &&
                        enabledPackages.some(
                          (p) =>
                            p.profileName.trim().toLowerCase() ===
                              renewProfile.trim().toLowerCase() && p.priceEgp > 0
                        )
                      }
                      value={renewAmount}
                      onChange={(e) => setRenewAmount(e.target.value)}
                      placeholder="200"
                      className="w-full min-h-[44px] rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs sm:text-sm font-mono-num text-left read-only:opacity-80"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="cr-method" className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">
                      طريقة الدفع
                    </label>
                    <select
                      id="cr-method"
                      value={renewMethod}
                      onChange={(e) => setRenewMethod(e.target.value as PaymentMethod)}
                      className="w-full min-h-[44px] rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs sm:text-sm"
                    >
                      {(['vodafone_cash', 'instapay', 'fawry', 'cash', 'bank'] as PaymentMethod[]).map((m) => (
                        <option key={m} value={m}>
                          {PAYMENT_METHOD_LABELS[m]}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label htmlFor="cr-ref" className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">
                      رقم التحويل / الرقم المحوّل منه
                    </label>
                    <input
                      id="cr-ref"
                      value={renewRef}
                      onChange={(e) => setRenewRef(e.target.value)}
                      placeholder="مثال: 010xxxxxxxx أو رقم العملية"
                      className="w-full min-h-[44px] rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs sm:text-sm"
                    />
                  </div>
                </div>

                <div>
                  <label htmlFor="cr-note" className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">
                    ملاحظة إضافية (اختياري)
                  </label>
                  <input
                    id="cr-note"
                    value={renewNote}
                    onChange={(e) => setRenewNote(e.target.value)}
                    placeholder="مثال: تم التحويل الساعة 5 مساءً"
                    className="w-full min-h-[44px] rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs sm:text-sm"
                  />
                </div>

                <button
                  type="submit"
                  data-testid="customer-renewal-submit-btn"
                  disabled={renewBusy}
                  className="w-full min-h-[48px] inline-flex items-center justify-center gap-2 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-60 text-white text-sm font-bold cursor-pointer transition-colors"
                >
                  {renewBusy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
                  {renewBusy ? 'جاري إرسال الطلب...' : 'إرسال طلب التجديد للإدارة'}
                </button>
              </form>
            </div>
          </div>
        )}

        {/* ==================== TAB 4: ACCOUNT, PASSWORD & SUPPORT ==================== */}
        {activeTab === 'account' && (
          <div data-testid="customer-panel-account" className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {/* Personal Info + Router Credentials */}
            <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-5 space-y-4 shadow-xs">
              <h2 className="text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
                <User className="w-5 h-5 text-sky-500" />
                المعلومات الشخصية والراوتر
              </h2>

              <div className="space-y-2 text-xs">
                <div className="flex items-center justify-between rounded-xl bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800 px-3.5 py-2.5">
                  <span className="text-slate-500 dark:text-slate-400">الاسم</span>
                  <span className="font-bold text-slate-900 dark:text-white">{customerProfile.fullName}</span>
                </div>
                {customerProfile.phone && (
                  <div className="flex items-center justify-between rounded-xl bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800 px-3.5 py-2.5">
                    <span className="text-slate-500 dark:text-slate-400 flex items-center gap-1">
                      <Phone className="w-3.5 h-3.5 text-sky-500" />
                      رقم الهاتف
                    </span>
                    <span className="font-mono-num font-bold text-slate-900 dark:text-white" dir="ltr">
                      {customerProfile.phone}
                    </span>
                  </div>
                )}
                {customerProfile.location && (
                  <div className="flex items-center justify-between rounded-xl bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800 px-3.5 py-2.5">
                    <span className="text-slate-500 dark:text-slate-400 flex items-center gap-1">
                      <MapPin className="w-3.5 h-3.5 text-slate-400" />
                      العنوان / البرج
                    </span>
                    <span className="font-semibold text-slate-800 dark:text-slate-200">{customerProfile.location}</span>
                  </div>
                )}
                <div className="flex items-center justify-between rounded-xl bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800 px-3.5 py-2.5">
                  <span className="text-slate-500 dark:text-slate-400">الباقة الحالية</span>
                  <span className="font-bold text-emerald-600 dark:text-emerald-400">
                    {customerProfile.profile || 'الباقة الأساسية'}
                  </span>
                </div>
              </div>

              {/* Router Account Credentials (Show/Hide & Copy) */}
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 p-3.5 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-bold text-slate-700 dark:text-slate-200">
                    بيانات حسابك على الراوتر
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
                  <div className="space-y-2 pt-1 text-xs">
                    <div className="flex items-center justify-between rounded-lg bg-white dark:bg-slate-900 px-3 py-2 border border-slate-200 dark:border-slate-800">
                      <div>
                        <div className="text-[11px] text-slate-500">اسم المستخدم</div>
                        <div className="font-mono-num font-bold text-slate-900 dark:text-white" dir="ltr">
                          {customerProfile.umUsername}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleCopy('user', customerProfile.umUsername)}
                        className="p-1.5 rounded hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                        aria-label="نسخ اسم المستخدم"
                      >
                        {copiedField === 'user' ? (
                          <Check className="w-3.5 h-3.5 text-emerald-500" />
                        ) : (
                          <Copy className="w-3.5 h-3.5 text-slate-500" />
                        )}
                      </button>
                    </div>
                    <div className="flex items-center justify-between rounded-lg bg-white dark:bg-slate-900 px-3 py-2 border border-slate-200 dark:border-slate-800">
                      <div>
                        <div className="text-[11px] text-slate-500">كلمة مرور الراوتر</div>
                        <div
                          className="font-mono-num font-bold text-slate-900 dark:text-white"
                          dir={customerProfile.umPassword ? 'ltr' : 'rtl'}
                        >
                          {customerProfile.umPassword || 'محمية — تواصل مع الإدارة عند الحاجة'}
                        </div>
                      </div>
                      {customerProfile.umPassword && (
                        <button
                          type="button"
                          onClick={() => handleCopy('pass', customerProfile.umPassword)}
                          className="p-1.5 rounded hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                          aria-label="نسخ كلمة مرور الراوتر"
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

            {/* Change App Login Password Form (Requires Old Password — NO Self-Reset) */}
            <form
              onSubmit={handleChangePassword}
              data-testid="customer-change-password-form"
              className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-5 space-y-3.5 shadow-xs"
            >
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
                  <KeyRound className="w-5 h-5 text-violet-500" />
                  تغيير كلمة مرور الدخول للتطبيق
                </h2>
                <button
                  type="button"
                  onClick={() => setShowPassFields((v) => !v)}
                  className="inline-flex items-center gap-1 text-xs font-semibold text-slate-500 hover:text-sky-600 dark:hover:text-sky-400 cursor-pointer"
                >
                  {showPassFields ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                  {showPassFields ? 'إخفاء' : 'إظهار'}
                </button>
              </div>

              <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                غيّر كلمة المرور التي تدخل بها على البرنامج لحماية حسابك. يلزم إدخال كلمة المرور الحالية أولاً للتأكيد.
              </p>

              {passFeedback && (
                <div
                  role="status"
                  data-testid="customer-password-feedback"
                  className={`rounded-xl border px-3.5 py-2.5 text-xs flex items-start gap-2 ${
                    passFeedback.ok
                      ? 'bg-emerald-50 dark:bg-emerald-950/30 border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300'
                      : 'bg-rose-50 dark:bg-rose-950/30 border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300'
                  }`}
                >
                  {passFeedback.ok ? (
                    <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
                  ) : (
                    <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                  )}
                  <span>{passFeedback.text}</span>
                </div>
              )}

              <div>
                <label htmlFor="cp-old-pass" className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  كلمة المرور الحالية *
                </label>
                <input
                  id="cp-old-pass"
                  data-testid="customer-old-password"
                  type={showPassFields ? 'text' : 'password'}
                  required
                  value={oldPass}
                  onChange={(e) => setOldPass(e.target.value)}
                  placeholder="أدخل كلمة المرور الحالية"
                  className="w-full min-h-[44px] rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-sm"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label htmlFor="cp-new-pass" className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    كلمة المرور الجديدة *
                  </label>
                  <input
                    id="cp-new-pass"
                    data-testid="customer-new-password"
                    type={showPassFields ? 'text' : 'password'}
                    required
                    minLength={4}
                    maxLength={32}
                    value={newPass}
                    onChange={(e) => setNewPass(e.target.value)}
                    placeholder="4 أحرف أو أرقام فأكثر"
                    className="w-full min-h-[44px] rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label htmlFor="cp-confirm-pass" className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    تأكيد كلمة المرور الجديدة *
                  </label>
                  <input
                    id="cp-confirm-pass"
                    data-testid="customer-confirm-password"
                    type={showPassFields ? 'text' : 'password'}
                    required
                    minLength={4}
                    maxLength={32}
                    value={confirmPass}
                    onChange={(e) => setConfirmPass(e.target.value)}
                    placeholder="أعد كتابة كلمة المرور"
                    className="w-full min-h-[44px] rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-sm"
                  />
                </div>
              </div>

              <button
                type="submit"
                data-testid="customer-save-password-btn"
                disabled={passBusy}
                className="w-full min-h-[46px] inline-flex items-center justify-center gap-2 rounded-xl bg-violet-600 hover:bg-violet-500 disabled:opacity-60 text-white text-sm font-bold cursor-pointer transition-colors"
              >
                {passBusy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Lock className="w-4 h-4" />}
                {passBusy ? 'جاري حفظ كلمة المرور...' : 'حفظ كلمة المرور الجديدة'}
              </button>

              <div className="rounded-xl border border-amber-500/25 bg-amber-500/5 px-3 py-2.5 text-[11px] text-amber-800 dark:text-amber-200 leading-relaxed">
                <strong>نسيت كلمة المرور الحالية؟</strong> لا يمكن إعادة تعيين كلمة المرور ذاتياً حفاظاً على أمان حسابك — يرجى التواصل مع مدير الشبكة لإعادة تعيينها لك فوراً.
              </div>
            </form>

            {/* Support Ticket Card */}
            <section className="rounded-2xl border border-sky-200/80 dark:border-sky-900/60 bg-white dark:bg-slate-900 p-4 sm:p-5 space-y-3 shadow-xs">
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
                  className="min-h-[40px] px-3.5 rounded-xl bg-sky-600 hover:bg-sky-500 text-white text-xs font-bold cursor-pointer shrink-0"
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
                    className="w-full min-h-[42px] rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs"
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
                    placeholder="اشرح المشكلة بإيجاز..."
                    value={ticketDesc}
                    onChange={(e) => setTicketDesc(e.target.value)}
                    className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs"
                  />
                  <button
                    type="submit"
                    disabled={ticketBusy}
                    className="w-full min-h-[44px] inline-flex items-center justify-center gap-1.5 py-2 rounded-xl bg-sky-600 hover:bg-sky-500 text-white text-xs font-bold cursor-pointer"
                  >
                    <Send className="w-3.5 h-3.5" />
                    إرسال البلاغ للدعم الفني
                  </button>
                </form>
              )}
            </section>

            {/* Customer Notification Preferences Card */}
            <section
              data-testid="customer-notif-prefs-card"
              className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-5 space-y-3 shadow-xs"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2.5">
                  <div className="w-9 h-9 rounded-xl bg-amber-500/15 text-amber-600 dark:text-amber-400 flex items-center justify-center shrink-0">
                    <Bell className="w-4 h-4" />
                  </div>
                  <div>
                    <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                      إشعارات الباقة والردود والأعطال
                    </h3>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">
                      تنبيهات فورية عند الموافقة على التجديد أو اقتراب انتهاء الجيجابايت أو وجود صيانة.
                    </p>
                  </div>
                </div>
                <span
                  className={`px-2.5 py-1 rounded-md text-[11px] font-bold ${
                    osPermission === 'granted'
                      ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300'
                      : 'bg-amber-100 text-amber-700 dark:bg-amber-500/20 dark:text-amber-300'
                  }`}
                >
                  {osPermission === 'granted' ? 'إشعارات الجهاز مفعّلة ✓' : 'داخل التطبيق مفعّلة'}
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {osPermission !== 'granted' && osPermission !== 'unsupported' && (
                  <button
                    type="button"
                    data-testid="customer-enable-os-notif-btn"
                    onClick={() => void enableOsNotifications()}
                    className="min-h-[40px] px-3.5 py-2 rounded-xl bg-sky-600 hover:bg-sky-500 text-white text-xs font-bold cursor-pointer"
                  >
                    تفعيل إشعارات الجهاز
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => updateNotifPrefs({ soundEnabled: !notifPrefs.soundEnabled })}
                  className={`min-h-[40px] px-3.5 py-2 rounded-xl border text-xs font-bold cursor-pointer transition-colors ${
                    notifPrefs.soundEnabled
                      ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                      : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                  }`}
                >
                  صوت التنبيه: {notifPrefs.soundEnabled ? 'مفعّل' : 'مكتوم'}
                </button>
              </div>
            </section>

            {/* Direct Contact / WhatsApp Card */}
            <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-5 flex flex-col justify-between gap-4 shadow-xs">
              <div>
                <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                  تواصل مباشر مع إدارة {brandName}
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 leading-relaxed">
                  للاستفسار عن الباقات، طلب دعم فني سريع، أو إعادة تعيين كلمة المرور عند نسيانها.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {cleanSupportDigits && (
                  <a
                    href={`tel:${cleanSupportDigits}`}
                    className="flex-1 min-h-[44px] inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-bold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
                  >
                    <Phone className="w-4 h-4 text-sky-500" />
                    <span dir="ltr" className="font-mono-num">{supportPhone}</span>
                  </a>
                )}
                {whatsappUrl && (
                  <a
                    href={whatsappUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="flex-1 min-h-[44px] inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold"
                  >
                    تواصل واتساب
                  </a>
                )}
                {!cleanSupportDigits && !whatsappUrl && (
                  <p className="text-xs text-slate-400">
                    لم يتم تسجيل رقم دعم فني بعد في إعدادات الشبكة.
                  </p>
                )}
              </div>
            </section>
          </div>
        )}
      </main>

      <LiveNotificationToastStack onNavigate={handleCustomerNotificationNavigate} />

      {/* Mobile Fixed Bottom Tab Bar (md:hidden) — 4 crisp touch targets >= 44px */}
      <nav
        aria-label="التنقل السفلي لبوابة المشترك"
        data-testid="customer-mobile-tabs"
        className="md:hidden fixed bottom-0 inset-x-0 z-30 h-16 border-t border-slate-200 dark:border-slate-800 bg-white/95 dark:bg-slate-900/95 backdrop-blur-xs pb-[env(safe-area-inset-bottom)]"
      >
        <div className="grid grid-cols-4 h-full max-w-lg mx-auto">
          {tabs.map((tab) => {
            const Icon = tab.icon;
            const isActive = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                data-testid={`customer-tab-mobile-${tab.id}`}
                aria-current={isActive ? 'page' : undefined}
                onClick={() => setActiveTab(tab.id)}
                className={`min-h-[44px] flex flex-col items-center justify-center gap-1 text-[11px] font-bold transition-colors cursor-pointer ${
                  isActive
                    ? 'text-sky-600 dark:text-sky-400'
                    : 'text-slate-500 dark:text-slate-400'
                }`}
              >
                <Icon className={`w-5 h-5 ${isActive ? 'scale-105' : ''}`} />
                <span className="leading-none truncate max-w-full px-1">{tab.mobileLabel}</span>
              </button>
            );
          })}
        </div>
      </nav>
    </div>
  );
};
