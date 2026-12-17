import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  CloudDownload,
  Download,
  Eye,
  GitBranch,
  Laptop,
  Loader2,
  Lock,
  RefreshCw,
  RotateCcw,
  Save,
  ShieldAlert,
  ShieldCheck,
  Smartphone,
} from 'lucide-react';
import { useNetWatch } from '../context/NetWatchContext';
import {
  BUILD_APP_VERSION,
  BUILD_APP_VERSION_CODE,
  BUILD_GITHUB_REPO,
  buildGithubLatestDownloadUrls,
  compareSemver,
  evaluateUpdateDecision,
  fetchLatestGithubRelease,
  normalizeGithubRepo,
  normalizeSemver,
  type GithubReleaseInfo,
} from '../lib/appUpdates';
import {
  downloadAndInstallAppUpdate,
  getRuntimeAppInfo,
  type NativeAppRuntimeInfo,
  type UpdateDownloadProgress,
} from '../lib/updateInstaller';
import type { AppUpdatePolicy } from '../types/netwatch';

interface AppUpdatesPageProps {
  onPreviewForceGate: () => void;
}

const PLATFORM_LABELS: Record<NativeAppRuntimeInfo['platform'], string> = {
  android: 'تطبيق الأندرويد (APK)',
  'windows-setup': 'كمبيوتر Windows (مثبّت)',
  'windows-portable': 'كمبيوتر Windows (نسخة محمولة)',
  web: 'متصفح الويب',
};

interface PolicyToggleRowProps {
  id: string;
  checked: boolean;
  disabled: boolean;
  title: string;
  description: string;
  tone?: 'neutral' | 'emerald' | 'rose';
  onToggle: () => void;
}

const PolicyToggleRow: React.FC<PolicyToggleRowProps> = ({
  id,
  checked,
  disabled,
  title,
  description,
  tone = 'neutral',
  onToggle,
}) => {
  const containerClass =
    tone === 'emerald'
      ? 'border-emerald-200 dark:border-emerald-900/60 bg-emerald-50/40 dark:bg-emerald-950/20'
      : tone === 'rose'
        ? 'border-rose-200 dark:border-rose-900/60 bg-rose-50/40 dark:bg-rose-950/20'
        : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/40';

  const titleClass =
    tone === 'emerald'
      ? 'text-emerald-900 dark:text-emerald-200'
      : tone === 'rose'
        ? 'text-rose-900 dark:text-rose-200'
        : 'text-slate-900 dark:text-white';

  const activeTrackClass =
    tone === 'emerald'
      ? 'bg-emerald-600'
      : tone === 'rose'
        ? 'bg-rose-600'
        : 'bg-sky-600';

  return (
    <button
      id={id}
      type="button"
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      onClick={onToggle}
      className={`w-full min-h-[56px] flex items-center justify-between gap-4 rounded-lg border p-3.5 text-right transition-colors ${containerClass} ${
        disabled
          ? 'opacity-60 cursor-not-allowed'
          : 'cursor-pointer hover:border-sky-300 dark:hover:border-sky-700 active:scale-[0.995]'
      }`}
    >
      <div className="min-w-0 flex-1">
        <div className={`text-xs font-bold leading-snug ${titleClass}`}>{title}</div>
        <div className="text-[11px] text-slate-600 dark:text-slate-400 mt-1 leading-relaxed">
          {description}
        </div>
      </div>
      <span
        dir="ltr"
        aria-hidden="true"
        className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors ${
          checked ? activeTrackClass : 'bg-slate-300 dark:bg-slate-700'
        }`}
      >
        <span
          className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform ${
            checked ? 'translate-x-6' : 'translate-x-1'
          }`}
        />
      </span>
    </button>
  );
};

export const AppUpdatesPage: React.FC<AppUpdatesPageProps> = ({ onPreviewForceGate }) => {
  const { appUpdatePolicy, saveAppUpdatePolicy, isAdmin, user, mode } = useNetWatch();

  const [runtimeInfo, setRuntimeInfo] = useState<NativeAppRuntimeInfo>({
    platform: 'web',
    version: BUILD_APP_VERSION,
    versionCode: BUILD_APP_VERSION_CODE,
    isNativeAndroid: false,
    isWindowsDesktop: false,
    isPortableWindows: false,
  });
  const [form, setForm] = useState<AppUpdatePolicy>(appUpdatePolicy);
  const [isDirty, setIsDirty] = useState(false);
  const isDirtyRef = useRef(false);

  const [githubRelease, setGithubRelease] = useState<GithubReleaseInfo | null>(null);
  const [checkingGithub, setCheckingGithub] = useState(false);
  const [saving, setSaving] = useState(false);
  const [installingNow, setInstallingNow] = useState(false);
  const [progress, setProgress] = useState<UpdateDownloadProgress | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Sync incoming cloud/local policy ONLY when user does not have unsaved edits in progress
  useEffect(() => {
    if (!isDirtyRef.current) {
      setForm(appUpdatePolicy);
    }
  }, [appUpdatePolicy]);

  useEffect(() => {
    let active = true;
    getRuntimeAppInfo().then((info) => {
      if (active) setRuntimeInfo(info);
    });
    return () => {
      active = false;
    };
  }, []);

  const updateForm = (patch: Partial<AppUpdatePolicy>) => {
    if (!isAdmin) return;
    isDirtyRef.current = true;
    setIsDirty(true);
    setErrorMsg(null);
    setNotice(null);
    setForm((prev) => ({ ...prev, ...patch }));
  };

  const handleDiscardChanges = () => {
    isDirtyRef.current = false;
    setIsDirty(false);
    setForm(appUpdatePolicy);
    setErrorMsg(null);
    setNotice(null);
  };

  const normalizedRepo = useMemo(
    () => normalizeGithubRepo(form.githubRepo || BUILD_GITHUB_REPO),
    [form.githubRepo]
  );

  const autoUrls = useMemo(
    () => buildGithubLatestDownloadUrls(normalizedRepo),
    [normalizedRepo]
  );

  const liveDecision = useMemo(
    () =>
      evaluateUpdateDecision({
        currentVersion: runtimeInfo.version,
        platform: runtimeInfo.platform,
        policy: form,
        githubRelease,
      }),
    [runtimeInfo.version, runtimeInfo.platform, form, githubRelease]
  );

  const handleFetchGithub = async (autoFillForm = true) => {
    setErrorMsg(null);
    setNotice(null);
    const repo = normalizeGithubRepo(form.githubRepo || BUILD_GITHUB_REPO);
    if (!repo) {
      setErrorMsg('أدخل اسم مستودع GitHub أولاً بصيغة username/repo (مثال: mossad/mossad-net).');
      return;
    }
    setCheckingGithub(true);
    try {
      const rel = await fetchLatestGithubRelease(repo);
      if (!rel) {
        setErrorMsg(`لم يتم العثور على رقم إصدار صالح في مستودع ${repo}.`);
        return;
      }
      setGithubRelease(rel);
      if (autoFillForm && isAdmin) {
        isDirtyRef.current = true;
        setIsDirty(true);
        setForm((prev) => ({
          ...prev,
          githubRepo: repo,
          latestVersion: rel.version,
          apkUrl: rel.apkUrl || prev.apkUrl,
          exeUrl: rel.exeUrl || prev.exeUrl,
          portableExeUrl: rel.portableExeUrl || prev.portableExeUrl,
          releaseNotes: prev.releaseNotes?.trim() ? prev.releaseNotes : rel.releaseNotes.slice(0, 600),
        }));
      }
      setNotice(
        isAdmin
          ? `تم سحب آخر إصدار من GitHub بنجاح: v${rel.version} — اضغط «حفظ وتعميم سياسة التحديث» لاعتماده على كل الأجهزة.`
          : `آخر إصدار متاح على GitHub هو: v${rel.version}.`
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'تعذر الاتصال بـ GitHub Releases.');
    } finally {
      setCheckingGithub(false);
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isAdmin) {
      setErrorMsg('حسابك الحالي بوضع المشاهدة فقط. أضف بريدك في حسابات الإدارة المشتركة من حساب المدير الرئيسي.');
      return;
    }
    setErrorMsg(null);
    setNotice(null);

    const latestClean = normalizeSemver(form.latestVersion);
    const minClean = normalizeSemver(form.minSupportedVersion);
    if (!latestClean || !minClean) {
      setErrorMsg('صيغة رقم الإصدار يجب أن تكون أرقاماً مثل 1.0.5 أو 1.2.0 (يمكن الكتابة بالأرقام العربية أو الإنجليزية).');
      return;
    }
    if (form.githubRepo.trim() && !normalizeGithubRepo(form.githubRepo)) {
      setErrorMsg('صيغة مستودع GitHub غير صحيحة. اكتبها مثل: username/mossad-net');
      return;
    }

    setSaving(true);
    try {
      const effectiveLatest =
        compareSemver(latestClean, minClean) < 0 ? minClean : latestClean;
      const cleanedRepo = normalizeGithubRepo(form.githubRepo);
      const nextPolicy: AppUpdatePolicy = {
        ...form,
        githubRepo: cleanedRepo,
        latestVersion: effectiveLatest,
        minSupportedVersion: minClean,
      };
      const res = await saveAppUpdatePolicy(nextPolicy);
      setForm(nextPolicy);
      isDirtyRef.current = false;
      setIsDirty(false);

      if (res.cloudSynced) {
        setNotice(
          `تم حفظ وتعميم سياسة التحديث على كل الأجهزة (آخر نسخة v${effectiveLatest}، أقل نسخة مسموحة v${minClean}).`
        );
      } else if (mode === 'firebase') {
        setErrorMsg(
          res.cloudError ||
            'تم الحفظ على هذا الجهاز فقط وتعذر التعميم على Firebase. تأكد من صلاحية المدير والاتصال بالإنترنت.'
        );
      } else {
        setNotice(
          `تم حفظ سياسة التحديث محلياً (آخر نسخة v${effectiveLatest}، أقل نسخة مسموحة v${minClean}).`
        );
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'تعذر حفظ سياسة التحديث.');
    } finally {
      setSaving(false);
    }
  };

  const handleTriggerUpdateNow = async () => {
    const url = liveDecision.downloadUrl || autoUrls.apkUrl || autoUrls.releasesPage;
    if (!url) {
      setErrorMsg('أدخل اسم مستودع GitHub أو رابط ملف التحديث أولاً.');
      return;
    }
    setInstallingNow(true);
    setErrorMsg(null);
    setNotice(null);
    setProgress({ percent: 0, downloadedBytes: 0, totalBytes: 0 });
    try {
      const res = await downloadAndInstallAppUpdate({
        url,
        version: liveDecision.effectiveLatestVersion,
        onProgress: (p) => setProgress(p),
      });
      setNotice(res.message);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'تعذر تنزيل التحديث.');
    } finally {
      setInstallingNow(false);
    }
  };

  const normalizedMinForCheck = normalizeSemver(form.minSupportedVersion) || '1.0.0';
  const normalizedLatestForCheck = normalizeSemver(form.latestVersion) || '1.0.0';

  const selfWillBeBlocked =
    compareSemver(runtimeInfo.version, normalizedMinForCheck) < 0 ||
    (form.forceUpdate && compareSemver(runtimeInfo.version, normalizedLatestForCheck) < 0);

  const inputBaseClass =
    'rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2.5 text-sm text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-sky-500/40 focus:border-sky-500 disabled:opacity-60 disabled:bg-slate-100 dark:disabled:bg-slate-900 disabled:cursor-not-allowed';

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold text-slate-900 dark:text-white">
            لوحة تحكم التحديث التلقائي وإيقاف النسخ القديمة
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            تحكم مركزي من داخل المدير لتحديد أقل نسخة مسموح بتشغيلها، وربط GitHub Releases لسحب وتثبيت التحديثات تلقائياً على الموبايل والكمبيوتر.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={onPreviewForceGate}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-rose-300 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 hover:bg-rose-100 dark:hover:bg-rose-950/70 text-xs font-semibold cursor-pointer"
          >
            <Eye className="w-3.5 h-3.5" />
            معاينة شاشة إيقاف النسخة القديمة
          </button>
          <button
            type="button"
            disabled={checkingGithub}
            onClick={() => void handleFetchGithub(true)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-slate-900 dark:bg-slate-800 hover:bg-slate-800 dark:hover:bg-slate-700 text-white text-xs font-semibold cursor-pointer disabled:opacity-60"
          >
            {checkingGithub ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <RefreshCw className="w-3.5 h-3.5" />
            )}
            فحص آخر إصدار من GitHub
          </button>
        </div>
      </div>

      {/* Explicit Read-Only Permission Banner for non-admin accounts */}
      {!isAdmin && (
        <div
          role="alert"
          className="rounded-xl border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40 p-4 flex items-start gap-3"
        >
          <Lock className="w-5 h-5 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
          <div className="space-y-1 text-xs leading-relaxed">
            <div className="font-bold text-amber-900 dark:text-amber-200">
              حسابك الحالي بوضع العرض فقط — التعديل مقفول على هذه الصفحة
            </div>
            <p className="text-amber-800 dark:text-amber-300">
              أنت مسجّل الدخول حالياً بالحساب{' '}
              <span className="font-mono-num font-bold" dir="ltr">
                {user?.email || 'Viewer'}
              </span>{' '}
              بصلاحية <span className="font-bold">مشاهد (Viewer)</span>، لذلك حقول أرقام النسخ ومفاتيح التفعيل لا تستجيب للكتابة أو الضغط.
            </p>
            <p className="text-amber-800 dark:text-amber-300">
              لفتح التعديل على هذا الموبايل: ادخل من حساب المدير الرئيسي (
              <span className="font-mono-num font-semibold" dir="ltr">
                mohs76766@gmail.com
              </span>
              ) وافتح <span className="font-bold">الإعدادات ← حسابات الإدارة المشتركة</span> ثم أضف بريدك هذا كمدير — ستفتح هذه الصفحة للتعديل فوراً بدون تسجيل خروج.
            </p>
          </div>
        </div>
      )}

      {/* KPI Status Summary */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-1">
          <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
            <span>النسخة المثبتة على هذا الجهاز</span>
            {runtimeInfo.isNativeAndroid ? (
              <Smartphone className="w-4 h-4 text-emerald-500" />
            ) : (
              <Laptop className="w-4 h-4 text-sky-500" />
            )}
          </div>
          <div className="text-xl font-bold font-mono-num text-slate-900 dark:text-white" dir="ltr">
            v{runtimeInfo.version}
          </div>
          <div className="text-[11px] text-slate-500 dark:text-slate-400">
            {PLATFORM_LABELS[runtimeInfo.platform]} · Build{' '}
            <span className="font-mono-num">{runtimeInfo.versionCode}</span>
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-1">
          <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
            <span>آخر إصدار معتمد (GitHub / السحابة)</span>
            <CloudDownload className="w-4 h-4 text-sky-500" />
          </div>
          <div className="text-xl font-bold font-mono-num text-sky-600 dark:text-sky-400" dir="ltr">
            v{liveDecision.effectiveLatestVersion}
          </div>
          <div className="text-[11px] text-slate-500 dark:text-slate-400">
            {githubRelease
              ? `مسحوب مباشرة من GitHub (${githubRelease.tagName})`
              : normalizedRepo
                ? `المستودع: ${normalizedRepo}`
                : 'اربط مستودع GitHub للسحب التلقائي'}
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-1">
          <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
            <span>سياسة إيقاف النسخ القديمة</span>
            {form.forceUpdate || form.enforceGithubLatest || compareSemver(normalizedMinForCheck, '1.0.0') > 0 ? (
              <ShieldAlert className="w-4 h-4 text-rose-500" />
            ) : (
              <ShieldCheck className="w-4 h-4 text-emerald-500" />
            )}
          </div>
          <div className="text-sm font-bold text-slate-900 dark:text-white pt-1">
            {form.enforceGithubLatest
              ? 'إيقاف تلقائي لأي نسخة أقدم من GitHub'
              : form.forceUpdate
                ? `إيقاف أي نسخة أقدم من v${normalizedLatestForCheck}`
                : `إيقاف أي نسخة أقدم من v${normalizedMinForCheck}`}
          </div>
          <div className="text-[11px] text-slate-500 dark:text-slate-400">
            {form.autoDownload
              ? 'السحب والتثبيت التلقائي مفعّل (APK + EXE)'
              : 'التحديث يتم عند ضغط المستخدم فقط'}
          </div>
        </div>
      </div>

      {notice && (
        <div
          role="status"
          className="rounded-xl border border-emerald-200 dark:border-emerald-900 bg-emerald-50 dark:bg-emerald-950/40 px-4 py-3 text-xs font-medium text-emerald-800 dark:text-emerald-200 flex items-center gap-2"
        >
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{notice}</span>
        </div>
      )}

      {errorMsg && (
        <div
          role="alert"
          className="rounded-xl border border-rose-200 dark:border-rose-900 bg-rose-50 dark:bg-rose-950/40 px-4 py-3 text-xs font-medium text-rose-700 dark:text-rose-300 flex items-center gap-2"
        >
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>{errorMsg}</span>
        </div>
      )}

      {/* Main Policy Form */}
      <form onSubmit={handleSave} className="space-y-6">
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          {/* GitHub & Version Control */}
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4">
            <div className="flex items-center gap-2 border-b border-slate-100 dark:border-slate-800 pb-3">
              <GitBranch className="w-4 h-4 text-sky-500" />
              <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                ربط GitHub Releases وتحديد النسخ المسموحة
              </h3>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="upd-github-repo" className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                مستودع GitHub للتحديث التلقائي (owner/repo أو الرابط كامل)
              </label>
              <div className="flex flex-col sm:flex-row gap-2">
                <input
                  id="upd-github-repo"
                  type="text"
                  dir="ltr"
                  autoComplete="off"
                  spellCheck={false}
                  disabled={!isAdmin}
                  value={form.githubRepo}
                  onChange={(e) => updateForm({ githubRepo: e.target.value })}
                  placeholder="username/mossad-net"
                  className={`flex-1 font-mono-num text-left ${inputBaseClass}`}
                />
                <button
                  type="button"
                  disabled={!isAdmin || checkingGithub}
                  onClick={() => void handleFetchGithub(true)}
                  className="px-3.5 py-2.5 rounded-lg border border-sky-300 dark:border-sky-800 bg-sky-50 dark:bg-sky-950/50 text-sky-700 dark:text-sky-300 text-xs font-semibold hover:bg-sky-100 dark:hover:bg-sky-950 cursor-pointer shrink-0 disabled:opacity-60 disabled:cursor-not-allowed"
                >
                  سحب آخر Release
                </button>
              </div>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                يُحقن اسم المستودع تلقائياً أثناء البناء داخل GitHub Actions — ولا تحتاج لتعديله لاحقاً.
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <label htmlFor="upd-latest-version" className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                  آخر نسخة متاحة (Latest Version)
                </label>
                <input
                  id="upd-latest-version"
                  type="text"
                  inputMode="decimal"
                  dir="ltr"
                  autoComplete="off"
                  spellCheck={false}
                  required
                  disabled={!isAdmin}
                  value={form.latestVersion}
                  onChange={(e) => updateForm({ latestVersion: e.target.value })}
                  placeholder="1.0.25"
                  className={`w-full font-mono-num text-left ${inputBaseClass}`}
                />
              </div>

              <div className="space-y-1.5">
                <label htmlFor="upd-min-version" className="block text-xs font-semibold text-rose-700 dark:text-rose-400">
                  أقل نسخة مسموح بتشغيلها (إيقاف الأقدم)
                </label>
                <input
                  id="upd-min-version"
                  type="text"
                  inputMode="decimal"
                  dir="ltr"
                  autoComplete="off"
                  spellCheck={false}
                  required
                  disabled={!isAdmin}
                  value={form.minSupportedVersion}
                  onChange={(e) => updateForm({ minSupportedVersion: e.target.value })}
                  placeholder="1.0.20"
                  className="w-full rounded-lg border border-rose-300 dark:border-rose-800 bg-white dark:bg-slate-950 px-3 py-2.5 text-sm font-mono-num text-left text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-rose-500/40 focus:border-rose-500 disabled:opacity-60 disabled:bg-slate-100 dark:disabled:bg-slate-900 disabled:cursor-not-allowed"
                />
              </div>
            </div>

            {selfWillBeBlocked && (
              <div className="rounded-lg border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/30 px-3 py-2 text-xs text-amber-800 dark:text-amber-200">
                تنبيه: الإعداد الحالي أعلى من النسخة المثبتة حالياً (<span className="font-mono-num">v{runtimeInfo.version}</span>)، لذا ستتوقف النسخ القديمة وتطلب التحديث فوراً بعد الحفظ.
              </div>
            )}

            <div className="space-y-1.5">
              <label htmlFor="upd-notes" className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                رسالة وملاحظات التحديث (تظهر للمستخدمين)
              </label>
              <textarea
                id="upd-notes"
                rows={3}
                disabled={!isAdmin}
                value={form.releaseNotes || ''}
                onChange={(e) => updateForm({ releaseNotes: e.target.value })}
                placeholder="مثال: تحسينات ربط الميكروتيك، مزامنة أرقام العملاء تلقائياً، وإصلاحات أمان مهمة..."
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs leading-relaxed text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-sky-500/40 focus:border-sky-500 disabled:opacity-60 disabled:bg-slate-100 dark:disabled:bg-slate-900 disabled:cursor-not-allowed"
              />
            </div>
          </div>

          {/* Automation Switches & Direct Links */}
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4">
            <h3 className="text-sm font-bold text-slate-900 dark:text-white border-b border-slate-100 dark:border-slate-800 pb-3">
              قواعد السحب والتحديث التلقائي
            </h3>

            <div className="space-y-3">
              <PolicyToggleRow
                id="upd-auto-check"
                checked={form.autoCheckGithub}
                disabled={!isAdmin}
                title="فحص وسحب الإصدارات تلقائياً من GitHub Releases"
                description="كل جهاز يفحص GitHub تلقائياً عند التشغيل وكل 15 دقيقة لاكتشاف أي Release جديد فوراً."
                onToggle={() => updateForm({ autoCheckGithub: !form.autoCheckGithub })}
              />

              <PolicyToggleRow
                id="upd-auto-download"
                checked={form.autoDownload}
                disabled={!isAdmin}
                tone="emerald"
                title="سحب وتثبيت النسخة الجديدة تلقائياً بدون تدخل"
                description="فور صدور إصدار جديد على GitHub، يبدأ تطبيق الموبايل (APK) وبرنامج الكمبيوتر (EXE) بتحميله وفتح التثبيت تلقائياً."
                onToggle={() => updateForm({ autoDownload: !form.autoDownload })}
              />

              <PolicyToggleRow
                id="upd-enforce-github"
                checked={form.enforceGithubLatest}
                disabled={!isAdmin}
                tone="rose"
                title="إيقاف أي نسخة أقدم من آخر Release على GitHub تلقائياً"
                description="بمجرد عمل Release جديد على GitHub تتوقف كل النسخ القديمة أوتوماتيكياً وتُجبر على التحديث دون الحاجة لتعديل رقم النسخة يدوياً."
                onToggle={() => updateForm({ enforceGithubLatest: !form.enforceGithubLatest })}
              />

              <PolicyToggleRow
                id="upd-force-update"
                checked={form.forceUpdate}
                disabled={!isAdmin}
                tone="rose"
                title="إجبار التحديث فوراً للنسخة المعتمدة أعلاه (Force Update)"
                description="يوقف التطبيق عن العمل لأي جهاز نسخته أقدم من «آخر نسخة متاحة»."
                onToggle={() => updateForm({ forceUpdate: !form.forceUpdate })}
              />
            </div>

            {/* Optional Direct Download Overrides */}
            <details className="rounded-lg border border-slate-200 dark:border-slate-800 p-3">
              <summary className="text-xs font-semibold text-slate-700 dark:text-slate-300 cursor-pointer">
                روابط التحميل المباشرة (تلقائية من GitHub — اختياري للتعديل اليدوي)
              </summary>
              <div className="space-y-2.5 pt-3">
                <div className="space-y-1">
                  <label htmlFor="upd-apk-url" className="block text-[11px] text-slate-500">
                    رابط ملف الأندرويد APK
                  </label>
                  <input
                    id="upd-apk-url"
                    type="url"
                    dir="ltr"
                    disabled={!isAdmin}
                    value={form.apkUrl || ''}
                    onChange={(e) => updateForm({ apkUrl: e.target.value })}
                    placeholder={autoUrls.apkUrl || 'https://github.com/user/repo/releases/latest/download/Mossad-Net.apk'}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-2 text-xs font-mono-num text-left disabled:opacity-60 disabled:bg-slate-100 dark:disabled:bg-slate-900 disabled:cursor-not-allowed"
                  />
                </div>
                <div className="space-y-1">
                  <label htmlFor="upd-exe-url" className="block text-[11px] text-slate-500">
                    رابط مثبّت الكمبيوتر Windows Setup EXE
                  </label>
                  <input
                    id="upd-exe-url"
                    type="url"
                    dir="ltr"
                    disabled={!isAdmin}
                    value={form.exeUrl || ''}
                    onChange={(e) => updateForm({ exeUrl: e.target.value })}
                    placeholder={autoUrls.exeUrl || 'https://github.com/user/repo/releases/latest/download/Mossad-Net-Win7-32bit-Setup.exe'}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-2 text-xs font-mono-num text-left disabled:opacity-60 disabled:bg-slate-100 dark:disabled:bg-slate-900 disabled:cursor-not-allowed"
                  />
                </div>
                <div className="space-y-1">
                  <label htmlFor="upd-portable-url" className="block text-[11px] text-slate-500">
                    رابط النسخة المحمولة Windows Portable EXE
                  </label>
                  <input
                    id="upd-portable-url"
                    type="url"
                    dir="ltr"
                    disabled={!isAdmin}
                    value={form.portableExeUrl || ''}
                    onChange={(e) => updateForm({ portableExeUrl: e.target.value })}
                    placeholder={autoUrls.portableExeUrl || 'https://github.com/user/repo/releases/latest/download/Mossad-Net-Win7-32bit-Portable.exe'}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-2 text-xs font-mono-num text-left disabled:opacity-60 disabled:bg-slate-100 dark:disabled:bg-slate-900 disabled:cursor-not-allowed"
                  />
                </div>
              </div>
            </details>
          </div>
        </div>

        {/* Save & Instant Install Footer */}
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={installingNow || (!liveDecision.downloadUrl && !autoUrls.releasesPage)}
              onClick={() => void handleTriggerUpdateNow()}
              className="w-full sm:w-auto min-h-[44px] inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg border border-sky-300 dark:border-sky-800 bg-sky-50 dark:bg-sky-950/40 text-sky-700 dark:text-sky-300 hover:bg-sky-100 dark:hover:bg-sky-950 text-xs font-bold cursor-pointer disabled:opacity-50"
            >
              {installingNow ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Download className="w-4 h-4" />
              )}
              {installingNow
                ? `جاري التنزيل (${progress && progress.percent >= 0 ? `${progress.percent}%` : '...'})`
                : 'تنزيل وتثبيت آخر إصدار الآن'}
            </button>
          </div>

          {isAdmin && (
            <div className="flex flex-col sm:flex-row sm:items-center gap-2">
              {isDirty && (
                <button
                  type="button"
                  onClick={handleDiscardChanges}
                  className="w-full sm:w-auto min-h-[44px] inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 text-xs font-semibold cursor-pointer"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  تراجع عن التعديل
                </button>
              )}
              <button
                type="submit"
                disabled={saving}
                className="w-full sm:w-auto min-h-[44px] inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-lg bg-sky-600 hover:bg-sky-700 disabled:opacity-60 text-white text-sm font-bold cursor-pointer"
              >
                {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
                {saving
                  ? 'جاري التعميم...'
                  : isDirty
                    ? 'حفظ وتعميم التعديلات الآن'
                    : 'حفظ وتعميم سياسة التحديث'}
              </button>
            </div>
          )}
        </div>
      </form>

      {/* Automated GitHub Flow Overview */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/60 p-4 grid grid-cols-1 md:grid-cols-3 gap-4 text-xs">
        <div className="space-y-1">
          <div className="font-bold text-slate-900 dark:text-white">
            1. بناء وإصدار تلقائي على GitHub
          </div>
          <p className="text-slate-600 dark:text-slate-400 leading-relaxed">
            عند رفع أي تعديل على GitHub يقوم Workflow ببناء <span className="font-mono-num">Mossad-Net.apk</span> وملفات Windows EXE مع ملف <span className="font-mono-num">latest-update.json</span> تلقائياً داخل GitHub Releases.
          </p>
        </div>
        <div className="space-y-1">
          <div className="font-bold text-slate-900 dark:text-white">
            2. تحديث فوري فوق النسخة القديمة
          </div>
          <p className="text-slate-600 dark:text-slate-400 leading-relaxed">
            بفضل بصمة التوقيع الثابتة للأندرويد والـ Self-Updater للويندوز، يسحب التطبيق النسخة الجديدة ويثبتها مباشرة فوق القديمة بدون مسح أي بيانات أو إعدادات.
          </p>
        </div>
        <div className="space-y-1">
          <div className="font-bold text-slate-900 dark:text-white">
            3. إيقاف فوري لأي نسخة قديمة
          </div>
          <p className="text-slate-600 dark:text-slate-400 leading-relaxed">
            تعميم رقم «أقل نسخة مسموحة» أو تفعيل «إيقاف أي نسخة أقدم من GitHub» يوقف النسخ القديمة لحظياً عبر Firebase ويُظهر شاشة التحديث الإجباري فوراً.
          </p>
        </div>
      </div>
    </div>
  );
};

