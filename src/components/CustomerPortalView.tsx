import React, { useEffect, useRef, useState } from 'react';
import {
  Activity,
  Calendar,
  Check,
  Clock,
  Copy,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  Gauge,
  LogOut,
  MapPin,
  Moon,
  Package,
  Phone,
  Radio,
  RefreshCw,
  ShieldCheck,
  Sun,
  Upload,
  Wifi,
} from 'lucide-react';
import { useNetWatch } from '../context/NetWatchContext';
import { sanitizePortalUrl } from '../lib/customerPortal';
import {
  isNativeAndroidNetworkAvailable,
  nativeFetchCustomerPortalUsage,
} from '../lib/nativeBridge';
import { formatBytes, formatRelativeArabic } from '../utils/metrics';

interface Props {
  darkMode: boolean;
  onToggleDarkMode: () => void;
}

export const CustomerPortalView: React.FC<Props> = ({ darkMode, onToggleDarkMode }) => {
  const { customerProfile, updateCustomerLiveProfile, logout } = useNetWatch();
  const [liveLoading, setLiveLoading] = useState(false);
  const [liveStatus, setLiveStatus] = useState<'idle' | 'live' | 'fallback'>('idle');
  const [liveNote, setLiveNote] = useState<string | null>(null);
  const [showCreds, setShowCreds] = useState(false);
  const [copiedField, setCopiedField] = useState<string | null>(null);
  const autoLoginFormRef = useRef<HTMLFormElement | null>(null);

  const nativeReady = isNativeAndroidNetworkAvailable();

  const fetchLiveFromRouter = async (silent = false) => {
    if (!customerProfile || !customerProfile.umUsername) return;
    if (!nativeReady) {
      if (!silent) {
        setLiveStatus('fallback');
        setLiveNote(
          'للقراءة اللحظية المباشرة من 10.10.10.1/user، افتح التطبيق من هاتف الأندرويد المتصل بشبكة الواي فاي، أو اضغط "فتح صفحة الاستهلاك المباشرة" بالأسفل.'
        );
      }
      return;
    }

    setLiveLoading(true);
    setLiveNote(null);
    try {
      const res = await nativeFetchCustomerPortalUsage(
        customerProfile.portalUrl,
        customerProfile.umUsername,
        customerProfile.umPassword
      );
      if (res.authenticated) {
        const u = res.usage;
        updateCustomerLiveProfile({
          ...(u.profile ? { profile: u.profile } : {}),
          ...(u.uptimeUsed ? { uptimeUsed: u.uptimeUsed } : {}),
          ...(u.endTime ? { endTime: u.endTime } : {}),
          ...(typeof u.downloadUsed === 'number' && u.downloadUsed > 0
            ? { downloadUsed: u.downloadUsed }
            : {}),
          ...(typeof u.uploadUsed === 'number' && u.uploadUsed > 0
            ? { uploadUsed: u.uploadUsed }
            : {}),
          ...(typeof u.transferLimit === 'number' && u.transferLimit > 0
            ? { transferLimit: u.transferLimit }
            : {}),
          online: u.online ?? true,
          lastSyncedAt: new Date().toISOString(),
        });
        setLiveStatus('live');
        setLiveNote(`تم سحب استهلاكك اللحظي مباشرة من ${customerProfile.portalUrl}`);
      } else {
        setLiveStatus('fallback');
        if (!silent) {
          setLiveNote(res.error || 'يتم عرض آخر قراءة محفوظة من السحابة.');
        }
      }
    } catch {
      setLiveStatus('fallback');
      if (!silent) {
        setLiveNote('تأكد من اتصالك بواي فاي الشبكة للسحب اللحظي — يتم عرض آخر مزامنة محفوظة.');
      }
    } finally {
      setLiveLoading(false);
    }
  };

  // Automatically attempt live background login to http://10.10.10.1/user on Android LAN
  useEffect(() => {
    if (nativeReady && customerProfile?.umUsername) {
      void fetchLiveFromRouter(true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [customerProfile?.accessKey]);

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

  const safePortalUrl = sanitizePortalUrl(customerProfile.portalUrl);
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

  const handleAutoOpenPortal = () => {
    if (autoLoginFormRef.current) {
      autoLoginFormRef.current.submit();
    }
  };

  const supportPhone = customerProfile.supportPhone || '';
  const cleanSupportDigits = supportPhone.replace(/[^\d]/g, '');
  const whatsappUrl = cleanSupportDigits
    ? `https://wa.me/${cleanSupportDigits.startsWith('0') ? `2${cleanSupportDigits}` : cleanSupportDigits}`
    : null;

  const isDisabled = customerProfile.status === 'disabled' || !customerProfile.enabled;
  const isExpired = customerProfile.status === 'expired';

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
                {customerProfile.wispName || 'Mousaad Network'}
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
        {/* Welcome / Customer Identity Hero */}
        <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 sm:p-6 space-y-4 shadow-xs">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="text-xl sm:text-2xl font-bold text-slate-900 dark:text-white">
                  أهلاً، {customerProfile.fullName}
                </h1>
                <span
                  className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-md text-xs font-bold ${
                    isDisabled
                      ? 'bg-rose-100 dark:bg-rose-950 text-rose-700 dark:text-rose-300'
                      : isExpired
                        ? 'bg-amber-100 dark:bg-amber-950 text-amber-700 dark:text-amber-300'
                        : customerProfile.online
                          ? 'bg-emerald-100 dark:bg-emerald-950 text-emerald-700 dark:text-emerald-300'
                          : 'bg-sky-100 dark:bg-sky-950 text-sky-700 dark:text-sky-300'
                  }`}
                >
                  <Wifi className="w-3 h-3" />
                  {isDisabled
                    ? 'الحساب موقوف'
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
                <span className="inline-flex items-center gap-1">
                  <Clock className="w-3.5 h-3.5 text-slate-400" />
                  آخر تحديث: {formatRelativeArabic(customerProfile.lastSyncedAt)}
                </span>
              </div>
            </div>

            <button
              type="button"
              onClick={() => fetchLiveFromRouter(false)}
              disabled={liveLoading}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-sky-600 hover:bg-sky-700 disabled:opacity-60 text-white text-xs font-semibold cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${liveLoading ? 'animate-spin' : ''}`} />
              {liveLoading ? 'جاري التحديث من الراوتر...' : 'تحديث الاستهلاك الآن'}
            </button>
          </div>

          {liveNote && (
            <div
              className={`rounded-xl px-3.5 py-2.5 text-xs flex items-center gap-2 border ${
                liveStatus === 'live'
                  ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                  : 'border-sky-500/30 bg-sky-500/10 text-sky-800 dark:text-sky-200'
              }`}
            >
              <ShieldCheck className="w-4 h-4 shrink-0" />
              <span>{liveNote}</span>
            </div>
          )}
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
              <div className="text-base font-bold font-mono-num text-slate-900 dark:text-white mt-1" dir="ltr">
                {formatBytes(customerProfile.downloadUsed)}
              </div>
            </div>

            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 p-3.5">
              <div className="flex items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400">
                <Upload className="w-3.5 h-3.5 text-violet-500" />
                الرفع
              </div>
              <div className="text-base font-bold font-mono-num text-slate-900 dark:text-white mt-1" dir="ltr">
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

        {/* Direct Auto-Login to 10.10.10.1/user */}
        <section className="rounded-2xl border border-sky-500/30 bg-sky-500/5 dark:bg-sky-950/20 p-5 sm:p-6 space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="space-y-1">
              <h2 className="text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
                <ExternalLink className="w-5 h-5 text-sky-500" />
                صفحة المشترك المباشرة على الراوتر
              </h2>
              <p className="text-xs text-slate-600 dark:text-slate-300">
                افتح صفحة{' '}
                <span dir="ltr" className="font-mono-num font-bold text-sky-700 dark:text-sky-300">
                  {safePortalUrl}
                </span>{' '}
                مباشرة مع إدخال اسم المستخدم وكلمة المرور تلقائياً دون كتابة شيء.
              </p>
            </div>

            <button
              type="button"
              onClick={handleAutoOpenPortal}
              className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-sky-600 hover:bg-sky-700 text-white text-xs sm:text-sm font-bold cursor-pointer shadow-xs"
            >
              <ExternalLink className="w-4 h-4" />
              <span>فتح صفحة</span>
              <span dir="ltr" className="font-mono-num">
                {safePortalUrl.replace(/^https?:\/\//, '')}
              </span>
              <span>تلقائياً</span>
            </button>
          </div>

          {/* Hidden Auto-Login POST Form for MikroTik /user */}
          <form
            ref={autoLoginFormRef}
            method="POST"
            action={safePortalUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="hidden"
          >
            <input type="hidden" name="name" value={customerProfile.umUsername} />
            <input type="hidden" name="username" value={customerProfile.umUsername} />
            <input type="hidden" name="password" value={customerProfile.umPassword} />
          </form>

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
                    <div className="font-mono-num font-bold text-slate-900 dark:text-white" dir="ltr">
                      {customerProfile.umPassword}
                    </div>
                  </div>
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
                تواصل مباشرة مع إدارة {customerProfile.wispName || 'الشبكة'}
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
