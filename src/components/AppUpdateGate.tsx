import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  ExternalLink,
  Loader2,
  RefreshCw,
  ShieldAlert,
  Sliders,
  X,
} from 'lucide-react';
import { useNetWatch } from '../context/NetWatchContext';
import {
  BUILD_APP_VERSION,
  BUILD_APP_VERSION_CODE,
  BUILD_GITHUB_REPO,
  evaluateUpdateDecision,
  fetchLatestGithubRelease,
  type GithubReleaseInfo,
} from '../lib/appUpdates';
import {
  downloadAndInstallAppUpdate,
  getRuntimeAppInfo,
  type NativeAppRuntimeInfo,
  type UpdateDownloadProgress,
} from '../lib/updateInstaller';

interface AppUpdateGateProps {
  previewBlocked?: boolean;
  onClosePreview?: () => void;
  onOpenAdminUpdates?: () => void;
}

function formatMb(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 MB';
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export const AppUpdateGate: React.FC<AppUpdateGateProps> = ({
  previewBlocked = false,
  onClosePreview,
  onOpenAdminUpdates,
}) => {
  const { appUpdatePolicy, isAdmin, mode } = useNetWatch();

  const [runtimeInfo, setRuntimeInfo] = useState<NativeAppRuntimeInfo>({
    platform: 'web',
    version: BUILD_APP_VERSION,
    versionCode: BUILD_APP_VERSION_CODE,
    isNativeAndroid: false,
    isWindowsDesktop: false,
    isPortableWindows: false,
  });
  const [githubRelease, setGithubRelease] = useState<GithubReleaseInfo | null>(null);
  const [dismissedVersion, setDismissedVersion] = useState<string | null>(null);
  const [adminWebBypassed, setAdminWebBypassed] = useState(false);

  const [downloading, setDownloading] = useState(false);
  const [progress, setProgress] = useState<UpdateDownloadProgress | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const autoDownloadedVersionRef = useRef<string | null>(null);

  useEffect(() => {
    let active = true;
    getRuntimeAppInfo().then((info) => {
      if (active) setRuntimeInfo(info);
    });
    return () => {
      active = false;
    };
  }, []);

  // Automatically check GitHub Releases on launch and every 15 minutes
  useEffect(() => {
    const repo = (appUpdatePolicy.githubRepo || BUILD_GITHUB_REPO || '').trim();
    if (!appUpdatePolicy.autoCheckGithub || !repo) return;
    // Avoid unsolicited network calls during offline demo unless user explicitly configured a repo
    if (mode === 'demo' && !appUpdatePolicy.githubRepo) return;

    let cancelled = false;
    const runCheck = async () => {
      try {
        const rel = await fetchLatestGithubRelease(repo);
        if (!cancelled && rel) {
          setGithubRelease(rel);
        }
      } catch {
        // Silent background check; manual check in dashboard surfaces detailed errors
      }
    };

    void runCheck();
    const intervalId = window.setInterval(runCheck, 15 * 60 * 1000);
    return () => {
      cancelled = true;
      window.clearInterval(intervalId);
    };
  }, [appUpdatePolicy.autoCheckGithub, appUpdatePolicy.githubRepo, mode]);

  const decision = useMemo(
    () =>
      evaluateUpdateDecision({
        currentVersion: runtimeInfo.version,
        platform: runtimeInfo.platform,
        policy: appUpdatePolicy,
        githubRelease,
      }),
    [runtimeInfo.version, runtimeInfo.platform, appUpdatePolicy, githubRelease]
  );

  const handleInstallNow = useCallback(async () => {
    const url = decision.downloadUrl || decision.fallbackPageUrl;
    if (!url) {
      setErrorMsg('لم يتم ضبط مستودع GitHub أو رابط تحميل الإصدار بعد.');
      return;
    }
    setDownloading(true);
    setErrorMsg(null);
    setStatusMessage(null);
    setProgress({ percent: 0, downloadedBytes: 0, totalBytes: 0 });
    try {
      const res = await downloadAndInstallAppUpdate({
        url,
        version: decision.effectiveLatestVersion,
        onProgress: (p) => setProgress(p),
      });
      setStatusMessage(res.message);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'تعذر تنزيل وتثبيت التحديث.');
    } finally {
      setDownloading(false);
    }
  }, [decision.downloadUrl, decision.fallbackPageUrl, decision.effectiveLatestVersion]);

  // Automatic hands-free download on installed Android APK and Windows EXE when autoDownload is enabled
  useEffect(() => {
    if (previewBlocked) return;
    if (!runtimeInfo.isNativeAndroid && !runtimeInfo.isWindowsDesktop) return;
    if (!decision.shouldAutoDownload || !decision.downloadUrl) return;
    if (decision.status === 'up_to_date') return;
    if (autoDownloadedVersionRef.current === decision.effectiveLatestVersion) return;

    autoDownloadedVersionRef.current = decision.effectiveLatestVersion;
    void handleInstallNow();
  }, [
    previewBlocked,
    runtimeInfo.isNativeAndroid,
    runtimeInfo.isWindowsDesktop,
    decision.shouldAutoDownload,
    decision.downloadUrl,
    decision.status,
    decision.effectiveLatestVersion,
    handleInstallNow,
  ]);

  const isHardBlocked =
    previewBlocked || (decision.status === 'blocked' && !(adminWebBypassed && isAdmin && runtimeInfo.platform === 'web'));

  if (isHardBlocked) {
    const targetVer =
      decision.status === 'blocked'
        ? decision.effectiveLatestVersion
        : appUpdatePolicy.latestVersion || decision.effectiveLatestVersion;
    const minVer = appUpdatePolicy.minSupportedVersion || decision.minSupportedVersion;
    const notes = decision.releaseNotes || appUpdatePolicy.releaseNotes || '';

    return (
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="force-update-title"
        data-testid="force-update-gate"
        dir="rtl"
        className="fixed inset-0 z-[100] bg-slate-950/90 backdrop-blur-md flex items-center justify-center p-4"
      >
        <div className="w-full max-w-md rounded-2xl border border-rose-500/40 bg-white dark:bg-slate-900 shadow-2xl overflow-hidden">
          <div className="bg-rose-600 px-5 py-4 text-white flex items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl bg-white/15 flex items-center justify-center shrink-0">
                <ShieldAlert className="w-5 h-5" />
              </div>
              <div>
                <h2 id="force-update-title" className="text-base font-bold leading-snug">
                  تحديث إجباري مطلوب
                </h2>
                <p className="text-xs text-rose-100 mt-0.5">
                  تم إيقاف هذه النسخة القديمة لحماية الشبكة وضمان عمل المزايا الجديدة
                </p>
              </div>
            </div>
            {previewBlocked && onClosePreview && (
              <button
                type="button"
                onClick={onClosePreview}
                aria-label="إغلاق المعاينة"
                className="p-1.5 rounded-lg bg-white/15 hover:bg-white/25 text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>

          <div className="p-5 space-y-4">
            {previewBlocked && (
              <div className="rounded-lg border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40 px-3 py-2 text-xs text-amber-800 dark:text-amber-200 font-medium">
                وضع المعاينة للمدير — هكذا ستتوقف أي نسخة أقدم من{' '}
                <span className="font-mono-num font-bold">v{minVer}</span> تلقائياً عند فتحها.
              </div>
            )}

            <div className="grid grid-cols-2 gap-3 text-center">
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 p-3">
                <div className="text-[11px] text-slate-500 dark:text-slate-400">النسخة الحالية</div>
                <div className="text-base font-bold font-mono-num text-rose-600 dark:text-rose-400 mt-0.5" dir="ltr">
                  v{runtimeInfo.version}
                </div>
              </div>
              <div className="rounded-xl border border-emerald-200 dark:border-emerald-900 bg-emerald-50/70 dark:bg-emerald-950/30 p-3">
                <div className="text-[11px] text-slate-500 dark:text-slate-400">الإصدار الجديد</div>
                <div className="text-base font-bold font-mono-num text-emerald-700 dark:text-emerald-400 mt-0.5" dir="ltr">
                  v{targetVer}
                </div>
              </div>
            </div>

            {notes && (
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 p-3 space-y-1">
                <div className="text-xs font-bold text-slate-700 dark:text-slate-200">
                  ما الجديد في هذا الإصدار:
                </div>
                <p className="text-xs text-slate-600 dark:text-slate-400 whitespace-pre-line leading-relaxed max-h-28 overflow-y-auto">
                  {notes}
                </p>
              </div>
            )}

            {downloading && (
              <div className="space-y-1.5 rounded-xl border border-sky-200 dark:border-sky-900 bg-sky-50/60 dark:bg-sky-950/30 p-3">
                <div className="flex items-center justify-between text-xs font-semibold text-sky-800 dark:text-sky-200">
                  <span className="inline-flex items-center gap-1.5">
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    جاري سحب التحديث من GitHub...
                  </span>
                  <span className="font-mono-num">
                    {progress && progress.percent >= 0 ? `${progress.percent}%` : '...'}
                  </span>
                </div>
                <div className="h-2 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
                  <div
                    className="h-full bg-sky-600 transition-all duration-200"
                    style={{ width: `${Math.max(8, progress?.percent ?? 15)}%` }}
                  />
                </div>
                {progress && progress.totalBytes > 0 && (
                  <div className="text-[11px] font-mono-num text-slate-500 text-left" dir="ltr">
                    {formatMb(progress.downloadedBytes)} / {formatMb(progress.totalBytes)}
                  </div>
                )}
              </div>
            )}

            {statusMessage && (
              <div
                role="status"
                className="rounded-lg border border-emerald-200 dark:border-emerald-900 bg-emerald-50 dark:bg-emerald-950/40 px-3 py-2 text-xs text-emerald-800 dark:text-emerald-200 flex items-start gap-2"
              >
                <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{statusMessage}</span>
              </div>
            )}

            {errorMsg && (
              <div
                role="alert"
                className="rounded-lg border border-rose-200 dark:border-rose-900 bg-rose-50 dark:bg-rose-950/40 px-3 py-2 text-xs text-rose-700 dark:text-rose-300 flex items-start gap-2"
              >
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{errorMsg}</span>
              </div>
            )}

            <div className="space-y-2.5 pt-1">
              <button
                type="button"
                disabled={downloading}
                onClick={() => void handleInstallNow()}
                className="w-full inline-flex items-center justify-center gap-2 px-4 py-3 rounded-xl bg-sky-600 hover:bg-sky-700 disabled:opacity-60 text-white text-sm font-bold shadow-sm cursor-pointer"
              >
                {downloading ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <Download className="w-4 h-4" />
                )}
                {downloading ? 'جاري التنزيل والتثبيت...' : 'تحديث وتثبيت النسخة الجديدة الآن'}
              </button>

              {decision.fallbackPageUrl && (
                <a
                  href={decision.fallbackPageUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="w-full inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-semibold"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                  فتح صفحة الإصدار على GitHub
                </a>
              )}

              {previewBlocked && onClosePreview && (
                <button
                  type="button"
                  onClick={onClosePreview}
                  className="w-full inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-200 dark:hover:bg-slate-700 text-xs font-semibold cursor-pointer"
                >
                  إغلاق المعاينة والعودة للوحة المدير
                </button>
              )}

              {!previewBlocked && isAdmin && runtimeInfo.platform === 'web' && (
                <button
                  type="button"
                  onClick={() => {
                    setAdminWebBypassed(true);
                    onOpenAdminUpdates?.();
                  }}
                  className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg text-[11px] font-medium text-slate-500 hover:text-slate-700 dark:hover:text-slate-300 cursor-pointer"
                >
                  <Sliders className="w-3.5 h-3.5" />
                  دخول المدير لتعديل سياسة التحديث (الويب فقط)
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    );
  }

  // Non-blocking optional / auto-download update banner
  if (
    decision.status === 'update_available' &&
    dismissedVersion !== decision.effectiveLatestVersion
  ) {
    return (
      <div
        role="status"
        data-testid="optional-update-banner"
        dir="rtl"
        className="fixed bottom-20 inset-x-4 lg:bottom-auto lg:top-20 lg:left-6 lg:right-auto lg:w-[400px] z-40 rounded-xl border border-sky-300 dark:border-sky-800 bg-white/95 dark:bg-slate-900/95 shadow-2xl backdrop-blur-md p-4 space-y-3"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-start gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-lg bg-sky-100 dark:bg-sky-950 text-sky-600 dark:text-sky-400 flex items-center justify-center shrink-0">
              <RefreshCw className={`w-4 h-4 ${downloading ? 'animate-spin' : ''}`} />
            </div>
            <div className="min-w-0">
              <div className="text-xs font-bold text-slate-900 dark:text-white">
                يتوفر تحديث جديد لـ Mossad Net{' '}
                <span className="font-mono-num text-sky-600 dark:text-sky-400" dir="ltr">
                  v{decision.effectiveLatestVersion}
                </span>
              </div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                {downloading
                  ? `جاري السحب التلقائي من GitHub (${progress && progress.percent >= 0 ? `${progress.percent}%` : '...'})`
                  : statusMessage || 'اضغط تحديث لتثبيت النسخة الجديدة مباشرة فوق الحالية بدون فقدان البيانات.'}
              </div>
            </div>
          </div>
          <button
            type="button"
            aria-label="إغلاق إشعار التحديث"
            onClick={() => setDismissedVersion(decision.effectiveLatestVersion)}
            className="p-1 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-white cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {downloading && (
          <div className="h-1.5 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
            <div
              className="h-full bg-sky-600 transition-all duration-200"
              style={{ width: `${Math.max(10, progress?.percent ?? 15)}%` }}
            />
          </div>
        )}

        {errorMsg && (
          <div className="text-[11px] text-rose-600 dark:text-rose-400">{errorMsg}</div>
        )}

        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={downloading}
            onClick={() => void handleInstallNow()}
            className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-sky-600 hover:bg-sky-700 disabled:opacity-60 text-white text-xs font-bold cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            {downloading ? 'جاري التنزيل...' : 'تحديث وتثبيت الآن'}
          </button>
          <button
            type="button"
            onClick={() => setDismissedVersion(decision.effectiveLatestVersion)}
            className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-semibold cursor-pointer"
          >
            لاحقاً
          </button>
        </div>
      </div>
    );
  }

  return null;
};
