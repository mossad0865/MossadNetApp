import React, { useEffect, useState } from 'react';
import {
  BatteryCharging,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  Loader2,
  Monitor,
  RefreshCw,
  Router,
  Smartphone,
  WifiOff,
  AlertCircle,
  Zap,
} from 'lucide-react';
import { useNetWatch } from '../context/NetWatchContext';
import {
  formatNextSyncCountdownArabic,
  type AutoSyncIntervalMinutes,
} from '../lib/autoSyncEngine';
import type { DesktopBackgroundPrefs } from '../lib/updateInstaller';
import { isAdminVaultConfigured } from '../lib/adminVault';
import { formatRelativeArabic } from '../utils/metrics';
import {
  isNativeAndroidNetworkAvailable,
  nativeGetBackgroundServiceStatus,
  nativeRequestBatteryOptimizationExemption,
  type AndroidBackgroundStatus,
} from '../lib/nativeBridge';

interface Props {
  variant?: 'full' | 'compact';
  sectionPrefix?: string;
}

const OPENWRT_INSTALL_CMD =
  'U="https://github.com/mossad0865/MossadNetApp/releases/latest/download/install-openwrt.sh"; (wget -qT15 -O /tmp/i.sh "$U" || wget -qT20 -O /tmp/i.sh "https://gh-proxy.com/$U" || uclient-fetch -q -T 20 -O /tmp/i.sh "https://gh-proxy.com/$U") && sh /tmp/i.sh';

const INTERVAL_OPTIONS: Array<{ value: AutoSyncIntervalMinutes; label: string }> = [
  { value: 15, label: 'كل 15 دقيقة' },
  { value: 30, label: 'كل 30 دقيقة' },
];

export const AutoSyncControlCard: React.FC<Props> = ({
  variant = 'full',
  sectionPrefix,
}) => {
  const {
    mode,
    adminVault,
    agentHeartbeat,
    autoSyncPrefs,
    autoSyncStatus,
    autoSyncSupported,
    androidBackgroundEnabled,
    setAndroidBackgroundEnabled,
    updateAutoSyncPrefs,
    runAutoSyncNow,
  } = useNetWatch();

  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [manualFeedback, setManualFeedback] = useState<string | null>(null);
  const [showOpenWrtGuide, setShowOpenWrtGuide] = useState(false);
  const [copiedOpenWrt, setCopiedOpenWrt] = useState(false);
  const isDesktop = typeof window !== 'undefined' && Boolean(window.mossadDesktop?.isDesktop);
  const isAndroidNative = isNativeAndroidNetworkAvailable();
  const [desktopPrefs, setDesktopPrefs] = useState<DesktopBackgroundPrefs>({
    minimizeToTray: true,
    autoStartWithWindows: true,
  });
  const [androidBgStatus, setAndroidBgStatus] = useState<AndroidBackgroundStatus | null>(null);
  const [requestingBattery, setRequestingBattery] = useState(false);

  // Load Windows Desktop Tray / Auto-Start preferences when running inside Windows EXE
  useEffect(() => {
    if (!isDesktop || !window.mossadDesktop?.getDesktopPrefs) return;
    let active = true;
    void window.mossadDesktop
      .getDesktopPrefs()
      .then((prefs) => {
        if (active && prefs) setDesktopPrefs(prefs);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [isDesktop]);

  // Load Android native background service & battery optimization status when running inside APK
  useEffect(() => {
    if (!isAndroidNative) return;
    let active = true;
    const refreshStatus = () => {
      void nativeGetBackgroundServiceStatus()
        .then((status) => {
          if (active && status) setAndroidBgStatus(status);
        })
        .catch(() => undefined);
    };
    refreshStatus();
    const onVisibility = () => {
      if (document.visibilityState === 'visible') refreshStatus();
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      active = false;
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [isAndroidNative, androidBackgroundEnabled]);

  // Tick every second only when an active countdown is visible
  useEffect(() => {
    if (!autoSyncPrefs.enabled || !autoSyncStatus.nextSyncAt) return;
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [autoSyncPrefs.enabled, autoSyncStatus.nextSyncAt]);

  const configured = mode === 'demo' || isAdminVaultConfigured(adminVault);
  const isSyncing = autoSyncStatus.status === 'syncing';

  const handleManualSync = async () => {
    setManualFeedback(null);
    const res = await runAutoSyncNow({ silent: false });
    setManualFeedback(res.message);
  };

  const handleToggleDesktopPref = async (key: keyof DesktopBackgroundPrefs) => {
    const nextPatch: Partial<DesktopBackgroundPrefs> = {
      [key]: !desktopPrefs[key],
    };
    setDesktopPrefs((prev) => ({ ...prev, ...nextPatch }));
    if (window.mossadDesktop?.setDesktopPrefs) {
      try {
        const saved = await window.mossadDesktop.setDesktopPrefs(nextPatch);
        if (saved) setDesktopPrefs(saved);
      } catch {
        // Ignore IPC error
      }
    }
  };

  const handleRequestBatteryExemption = async () => {
    setRequestingBattery(true);
    try {
      const ignored = await nativeRequestBatteryOptimizationExemption();
      setAndroidBgStatus((prev) =>
        prev
          ? { ...prev, batteryOptimizationIgnored: ignored }
          : {
              running: androidBackgroundEnabled,
              enabled: androidBackgroundEnabled,
              batteryOptimizationIgnored: ignored,
              sdkInt: 0,
            }
      );
    } finally {
      setRequestingBattery(false);
    }
  };

  const statusMeta = (() => {
    if (isSyncing) {
      return {
        label: 'جاري المزامنة الآن...',
        tone: 'text-sky-600 dark:text-sky-400',
        Icon: Loader2,
        spin: true,
      };
    }
    if (!configured) {
      return {
        label: 'بانتظار حفظ بيانات الميكروتيك',
        tone: 'text-amber-600 dark:text-amber-400',
        Icon: AlertCircle,
        spin: false,
      };
    }
    if (!autoSyncPrefs.enabled) {
      return {
        label: 'المزامنة الدورية متوقفة مؤقتاً',
        tone: 'text-slate-500 dark:text-slate-400',
        Icon: Clock,
        spin: false,
      };
    }
    if (autoSyncStatus.status === 'lan_unreachable') {
      return {
        label: 'بانتظار الاتصال بشبكة الميكروتيك المحلية',
        tone: 'text-amber-600 dark:text-amber-400',
        Icon: WifiOff,
        spin: false,
      };
    }
    if (autoSyncStatus.status === 'error') {
      return {
        label: 'تعذر التحديث — راجع بيانات الراوتر أو Firebase',
        tone: 'text-rose-600 dark:text-rose-400',
        Icon: AlertCircle,
        spin: false,
      };
    }
    return {
      label: `نشطة تلقائياً (${autoSyncPrefs.intervalMinutes === 30 ? 'كل 30 دقيقة' : 'كل 15 دقيقة'})`,
      tone: 'text-emerald-600 dark:text-emerald-400',
      Icon: CheckCircle2,
      spin: false,
    };
  })();

  const StatusIcon = statusMeta.Icon;

  if (variant === 'compact') {
    return (
      <section
        data-testid="auto-sync-compact-bar"
        className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-4 py-3.5 flex flex-wrap items-center justify-between gap-3"
      >
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs">
          <span className={`inline-flex items-center gap-1.5 font-semibold ${statusMeta.tone}`}>
            <StatusIcon className={`w-4 h-4 shrink-0 ${statusMeta.spin ? 'animate-spin' : ''}`} />
            {statusMeta.label}
          </span>
          <span className="text-slate-400" aria-hidden="true">·</span>
          <span className="text-slate-600 dark:text-slate-300">
            الرد الفوري للعملاء:{' '}
            <strong className={autoSyncPrefs.instantRefreshEnabled ? 'text-emerald-600 dark:text-emerald-400' : 'text-slate-400'}>
              {autoSyncPrefs.instantRefreshEnabled ? 'مفعّل' : 'متوقف'}
            </strong>
          </span>
          {autoSyncStatus.lastSyncAt && (
            <>
              <span className="hidden sm:inline text-slate-400" aria-hidden="true">·</span>
              <span className="text-slate-500 dark:text-slate-400">
                آخر مزامنة:{' '}
                <span className="tabular-nums font-medium text-slate-700 dark:text-slate-200">
                  {formatRelativeArabic(autoSyncStatus.lastSyncAt)}
                </span>
              </span>
            </>
          )}
          {autoSyncPrefs.enabled && autoSyncStatus.nextSyncAt && (
            <>
              <span className="hidden sm:inline text-slate-400" aria-hidden="true">·</span>
              <span className="text-slate-500 dark:text-slate-400">
                القادمة:{' '}
                <span className="font-mono-num text-slate-700 dark:text-slate-200" dir="ltr">
                  {formatNextSyncCountdownArabic(autoSyncStatus.nextSyncAt, nowMs)}
                </span>
              </span>
            </>
          )}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <div className="inline-flex rounded-lg border border-slate-200 dark:border-slate-700 p-0.5 bg-slate-50 dark:bg-slate-950">
            {INTERVAL_OPTIONS.map((opt) => (
              <button
                key={opt.value}
                type="button"
                aria-pressed={autoSyncPrefs.intervalMinutes === opt.value}
                onClick={() => updateAutoSyncPrefs({ intervalMinutes: opt.value, enabled: true })}
                className={`px-2.5 py-1 rounded-md text-[11px] font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                  autoSyncPrefs.enabled && autoSyncPrefs.intervalMinutes === opt.value
                    ? 'bg-sky-600 text-white'
                    : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
          <button
            type="button"
            data-testid="compact-auto-sync-now-btn"
            disabled={isSyncing || !configured}
            onClick={() => void handleManualSync()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50 text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer whitespace-nowrap"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isSyncing ? 'animate-spin' : ''}`} />
            مزامنة الآن
          </button>
        </div>
      </section>
    );
  }

  return (
    <section
      data-testid="auto-sync-control-card"
      className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 sm:p-6 space-y-5"
    >
      {/* Header Row */}
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-200 dark:border-slate-800 pb-4">
        <div className="space-y-1">
          <h3 className="text-base font-bold text-slate-900 dark:text-white">
            {sectionPrefix ? `${sectionPrefix} ` : ''}المزامنة التلقائية مع Firebase والرد الفوري
          </h3>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            يرفع البرنامج تلقائياً المشتركين الذين تغيّر استهلاكهم فقط لحماية حصة Firebase، ويردّ فورياً عند ضغط العميل «تحديث الآن» من الواي فاي أو باقة الموبايل.
          </p>
        </div>

        <button
          type="button"
          data-testid="auto-sync-now-btn"
          disabled={isSyncing || !configured}
          onClick={() => void handleManualSync()}
          className="w-full sm:w-auto inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-lg bg-sky-600 hover:bg-sky-700 disabled:opacity-50 text-white text-xs sm:text-sm font-semibold transition-colors cursor-pointer whitespace-nowrap shrink-0"
        >
          <RefreshCw className={`w-4 h-4 ${isSyncing ? 'animate-spin' : ''}`} />
          {isSyncing ? 'جاري المزامنة...' : 'مزامنة الآن'}
        </button>
      </div>

      {/* Primary Controls Grid (Single-Elevation — no nested cards) */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-5 items-start">
        {/* Toggle 1: Periodic Delta Auto-Sync */}
        <div className="flex items-start justify-between gap-3">
          <div className="space-y-0.5">
            <label
              htmlFor="auto-sync-enabled-switch"
              className="block text-sm font-semibold text-slate-900 dark:text-white cursor-pointer"
            >
              تفعيل المزامنة الدورية التلقائية
            </label>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              رفع التغييرات فقط (Delta Sync) بدون إهدار حصة Firebase.
            </p>
          </div>
          <button
            id="auto-sync-enabled-switch"
            data-testid="auto-sync-enabled-switch"
            type="button"
            role="switch"
            aria-checked={autoSyncPrefs.enabled}
            aria-label="تفعيل المزامنة الدورية التلقائية"
            onClick={() => updateAutoSyncPrefs({ enabled: !autoSyncPrefs.enabled })}
            className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors cursor-pointer ${
              autoSyncPrefs.enabled ? 'bg-emerald-600' : 'bg-slate-300 dark:bg-slate-700'
            }`}
          >
            <span
              className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${
                autoSyncPrefs.enabled ? '-translate-x-6' : '-translate-x-1'
              }`}
            />
          </button>
        </div>

        {/* Interval Segmented Picker */}
        <div className="space-y-1.5">
          <div className="text-sm font-semibold text-slate-900 dark:text-white">
            معدل التحديث التلقائي
          </div>
          <div
            role="group"
            aria-label="معدل التحديث التلقائي"
            className="inline-flex w-full sm:w-auto rounded-lg border border-slate-200 dark:border-slate-700 p-1 bg-slate-50 dark:bg-slate-950"
          >
            {INTERVAL_OPTIONS.map((opt) => {
              const selected = autoSyncPrefs.intervalMinutes === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  data-testid={`auto-sync-interval-${opt.value}`}
                  aria-pressed={selected}
                  onClick={() => updateAutoSyncPrefs({ intervalMinutes: opt.value, enabled: true })}
                  className={`flex-1 sm:flex-none px-3.5 py-1.5 rounded-md text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                    selected
                      ? 'bg-sky-600 text-white'
                      : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
        </div>

        {/* Toggle 2: Instant Customer Refresh Fulfillment */}
        <div className="flex items-start justify-between gap-3">
          <div className="space-y-0.5">
            <label
              htmlFor="instant-refresh-switch"
              className="flex items-center gap-1.5 text-sm font-semibold text-slate-900 dark:text-white cursor-pointer"
            >
              <Zap className="w-3.5 h-3.5 text-amber-500 shrink-0" />
              الرد الفوري على طلبات العملاء
            </label>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              يعمل من كمبيوتر الإدارة (EXE) وموبايل الإدارة فور ضغط العميل «تحديث الآن».
            </p>
          </div>
          <button
            id="instant-refresh-switch"
            data-testid="instant-refresh-switch"
            type="button"
            role="switch"
            aria-checked={autoSyncPrefs.instantRefreshEnabled}
            aria-label="الرد الفوري على طلبات العملاء"
            onClick={() =>
              updateAutoSyncPrefs({
                instantRefreshEnabled: !autoSyncPrefs.instantRefreshEnabled,
              })
            }
            className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors cursor-pointer ${
              autoSyncPrefs.instantRefreshEnabled
                ? 'bg-emerald-600'
                : 'bg-slate-300 dark:bg-slate-700'
            }`}
          >
            <span
              className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${
                autoSyncPrefs.instantRefreshEnabled ? '-translate-x-6' : '-translate-x-1'
              }`}
            />
          </button>
        </div>
      </div>

      {/* Windows Desktop EXE Background & Tray Controls (visible ONLY inside Windows EXE) */}
      {isDesktop && (
        <div className="border-t border-slate-200 dark:border-slate-800 pt-4 space-y-3">
          <div className="flex items-center gap-1.5 text-xs font-bold text-slate-700 dark:text-slate-300">
            <Monitor className="w-4 h-4 text-sky-500" />
            خيارات العمل في خلفية ويندوز (نسخة الكمبيوتر EXE)
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="flex items-center justify-between gap-3">
              <div className="space-y-0.5">
                <label
                  htmlFor="desktop-tray-switch"
                  className="block text-xs sm:text-sm font-medium text-slate-800 dark:text-slate-200 cursor-pointer"
                >
                  الاستمرار في الخلفية بشريط المهام (Tray) عند الإغلاق
                </label>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  عند إغلاق النافذة يظل البرنامج يعمل بصمت 24 ساعة لرفع البيانات والرد على العملاء.
                </p>
              </div>
              <button
                id="desktop-tray-switch"
                type="button"
                role="switch"
                aria-checked={desktopPrefs.minimizeToTray}
                aria-label="الاستمرار في الخلفية بشريط المهام عند الإغلاق"
                onClick={() => void handleToggleDesktopPref('minimizeToTray')}
                className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors cursor-pointer ${
                  desktopPrefs.minimizeToTray
                    ? 'bg-emerald-600'
                    : 'bg-slate-300 dark:bg-slate-700'
                }`}
              >
                <span
                  className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${
                    desktopPrefs.minimizeToTray ? '-translate-x-6' : '-translate-x-1'
                  }`}
                />
              </button>
            </div>

            <div className="flex items-center justify-between gap-3">
              <div className="space-y-0.5">
                <label
                  htmlFor="desktop-autostart-switch"
                  className="block text-xs sm:text-sm font-medium text-slate-800 dark:text-slate-200 cursor-pointer"
                >
                  تشغيل تلقائي مع بدء ويندوز
                </label>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  يُثبّت تلقائياً سكريبت تشغيل يومي مع بدء ويندوز (MossadNet-AutoStart) ليفتح في شريط المهام ويبدأ المزامنة بدون أي تدخل.
                </p>
              </div>
              <button
                id="desktop-autostart-switch"
                type="button"
                role="switch"
                aria-checked={desktopPrefs.autoStartWithWindows}
                aria-label="تشغيل تلقائي مع بدء ويندوز"
                onClick={() => void handleToggleDesktopPref('autoStartWithWindows')}
                className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors cursor-pointer ${
                  desktopPrefs.autoStartWithWindows
                    ? 'bg-emerald-600'
                    : 'bg-slate-300 dark:bg-slate-700'
                }`}
              >
                <span
                  className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${
                    desktopPrefs.autoStartWithWindows ? '-translate-x-6' : '-translate-x-1'
                  }`}
                />
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Android Native APK Background Service & Battery Exemption Controls */}
      {isAndroidNative && (
        <div className="border-t border-slate-200 dark:border-slate-800 pt-4 space-y-3">
          <div className="flex items-center gap-1.5 text-xs font-bold text-slate-700 dark:text-slate-300">
            <Smartphone className="w-4 h-4 text-sky-500" />
            خيارات العمل في خلفية الأندرويد (نسخة الموبايل)
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-center">
            <div className="flex items-center justify-between gap-3">
              <div className="space-y-0.5">
                <label
                  htmlFor="android-bg-service-switch"
                  className="block text-xs sm:text-sm font-medium text-slate-800 dark:text-slate-200 cursor-pointer"
                >
                  استمرار العمل والمزامنة في الخلفية بعد إغلاق التطبيق
                </label>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  يُبقي الخدمة نشطة في الخلفية حتى عند الخروج من التطبيق للرد الفوري على العملاء ورفع التحديثات تلقائياً.
                </p>
              </div>
              <button
                id="android-bg-service-switch"
                type="button"
                role="switch"
                aria-checked={androidBackgroundEnabled}
                aria-label="استمرار العمل والمزامنة في الخلفية بعد إغلاق التطبيق"
                onClick={() => setAndroidBackgroundEnabled(!androidBackgroundEnabled)}
                className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors cursor-pointer ${
                  androidBackgroundEnabled
                    ? 'bg-emerald-600'
                    : 'bg-slate-300 dark:bg-slate-700'
                }`}
              >
                <span
                  className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${
                    androidBackgroundEnabled ? '-translate-x-6' : '-translate-x-1'
                  }`}
                />
              </button>
            </div>

            <div className="flex items-center justify-between gap-3">
              <div className="space-y-0.5">
                <div className="text-xs sm:text-sm font-medium text-slate-800 dark:text-slate-200">
                  استثناء التطبيق من توفير البطارية
                </div>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  {androidBgStatus?.batteryOptimizationIgnored
                    ? 'مُستثنى بالفعل — لن يوقف النظام التطبيق أثناء إغلاق الشاشة.'
                    : 'يمنع هواتف شاومي وسامسونج وأوبو من إيقاف الخدمة في الخلفية.'}
                </p>
              </div>
              {androidBgStatus?.batteryOptimizationIgnored ? (
                <span className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-600 dark:text-emerald-400 whitespace-nowrap shrink-0">
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                  مفعّل
                </span>
              ) : (
                <button
                  type="button"
                  disabled={requestingBattery}
                  onClick={() => void handleRequestBatteryExemption()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-sky-200 dark:border-sky-800 bg-sky-50 dark:bg-sky-950/40 hover:bg-sky-100 dark:hover:bg-sky-900/40 text-sky-700 dark:text-sky-300 text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap shrink-0"
                >
                  <BatteryCharging className="w-3.5 h-3.5 shrink-0" />
                  {requestingBattery ? 'جاري الفتح...' : 'تفعيل الاستثناء'}
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {variant === 'full' && (
        <div className="border-t border-slate-200 dark:border-slate-800 pt-3.5 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs sm:text-sm font-semibold text-slate-800 dark:text-slate-100">
              <Router className="w-4 h-4 text-sky-600 dark:text-sky-400 shrink-0" />
              <span>سيرفر OpenWrt التلقائي (24/7 بدون كمبيوتر — متوافق مع Tailscale)</span>
              {agentHeartbeat &&
                Date.now() - Date.parse(agentHeartbeat.lastHeartbeat) < 180_000 && (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold bg-emerald-100 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300">
                    متصل الآن ({agentHeartbeat.hostname})
                  </span>
                )}
            </div>
            <button
              type="button"
              onClick={() => setShowOpenWrtGuide((v) => !v)}
              className="text-xs font-semibold text-sky-600 dark:text-sky-400 hover:underline cursor-pointer"
            >
              {showOpenWrtGuide ? 'إخفاء طريقة التثبيت' : 'عرض أمر التثبيت على الأكسس'}
            </button>
          </div>

          {showOpenWrtGuide && (
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 p-3 space-y-2.5 text-xs">
              <p className="text-slate-600 dark:text-slate-300 leading-relaxed">
                حوّل أي أكسس <b>OpenWrt</b> على نفس شبكة الميكروتيك إلى سيرفر مزامنة ومراقبة دائم 24 ساعة. انسخ الأمر التالي والصقه مرة واحدة في <b>SSH</b> الأكسس:
              </p>
              <div className="flex items-center gap-2">
                <code
                  dir="ltr"
                  className="flex-1 overflow-x-auto whitespace-nowrap rounded-lg bg-slate-900 text-emerald-300 px-3 py-2 font-mono text-[11px]"
                >
                  {OPENWRT_INSTALL_CMD}
                </code>
                <button
                  type="button"
                  onClick={() => {
                    void navigator.clipboard?.writeText(OPENWRT_INSTALL_CMD);
                    setCopiedOpenWrt(true);
                    window.setTimeout(() => setCopiedOpenWrt(false), 3000);
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-semibold text-xs shrink-0 cursor-pointer"
                >
                  {copiedOpenWrt ? (
                    <>
                      <Check className="w-3.5 h-3.5" />
                      تم النسخ
                    </>
                  ) : (
                    <>
                      <Copy className="w-3.5 h-3.5" />
                      نسخ الأمر
                    </>
                  )}
                </button>
              </div>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                بعد انتهاء الأمر في ثوانٍ، افتح من متصفح موبايلك{' '}
                <code dir="ltr" className="font-mono text-sky-600 dark:text-sky-400">
                  http://IP-الأكسس:8099
                </code>{' '}
                (أو IP الـ Tailscale للأكسس) واضغط <b>سحب بيانات الميكروتيك تلقائياً من حسابي</b> ثم حفظ.
              </p>
            </div>
          )}
        </div>
      )}

      {/* Quiet Tabular Status & Telemetry Line */}
      <div className="border-t border-slate-200 dark:border-slate-800 pt-3.5 flex flex-wrap items-center justify-between gap-3 text-xs">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
          <span
            data-testid="auto-sync-status-label"
            className={`inline-flex items-center gap-1.5 font-semibold ${statusMeta.tone}`}
          >
            <StatusIcon className={`w-4 h-4 shrink-0 ${statusMeta.spin ? 'animate-spin' : ''}`} />
            {statusMeta.label}
          </span>
          <span className="hidden sm:inline text-slate-400" aria-hidden="true">·</span>
          <span className="text-slate-600 dark:text-slate-300">
            آخر مزامنة:{' '}
            <span className="tabular-nums font-medium text-slate-800 dark:text-slate-100">
              {autoSyncStatus.lastSyncAt ? formatRelativeArabic(autoSyncStatus.lastSyncAt) : 'لم تتم بعد'}
            </span>
          </span>
          {autoSyncStatus.lastSyncAt && (
            <>
              <span className="hidden sm:inline text-slate-400" aria-hidden="true">·</span>
              <span
                data-testid="auto-sync-delta-summary"
                className="text-slate-600 dark:text-slate-300"
              >
                <span className="font-mono-num font-semibold text-slate-900 dark:text-white">
                  {autoSyncStatus.lastChangedCount}
                </span>{' '}
                متغيّر من{' '}
                <span className="font-mono-num font-semibold text-slate-900 dark:text-white">
                  {autoSyncStatus.lastTotalCount}
                </span>{' '}
                مشترك
              </span>
            </>
          )}
          {autoSyncStatus.instantRepliesCount > 0 && (
            <>
              <span className="hidden sm:inline text-slate-400" aria-hidden="true">·</span>
              <span className="text-emerald-600 dark:text-emerald-400">
                ردود فورية للعملاء:{' '}
                <span className="font-mono-num font-semibold">{autoSyncStatus.instantRepliesCount}</span>
              </span>
            </>
          )}
        </div>

        {autoSyncPrefs.enabled && autoSyncStatus.nextSyncAt && (
          <span
            data-testid="auto-sync-countdown"
            className="inline-flex items-center gap-1.5 text-slate-500 dark:text-slate-400"
          >
            <Clock className="w-3.5 h-3.5 shrink-0" />
            <span>الدورة القادمة خلال:</span>
            <span className="font-mono-num font-semibold text-slate-700 dark:text-slate-200">
              {formatNextSyncCountdownArabic(autoSyncStatus.nextSyncAt, nowMs)}
            </span>
          </span>
        )}
      </div>

      {(manualFeedback || autoSyncStatus.message || (!autoSyncSupported && mode === 'firebase')) && (
        <div
          data-testid="auto-sync-feedback"
          className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed"
        >
          {manualFeedback ||
            autoSyncStatus.message ||
            'المزامنة التلقائية تعمل تلقائياً من نسخة الكمبيوتر (EXE) أو تطبيق موبايل الإدارة عند الاتصال بشبكة الميكروتيك المحلية.'}
        </div>
      )}
    </section>
  );
};
