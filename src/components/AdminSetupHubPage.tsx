import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  ChevronLeft,
  CloudDownload,
  CloudUpload,
  Copy,
  CreditCard,
  Download,
  Eye,
  EyeOff,
  FileSpreadsheet,
  KeyRound,
  Loader2,
  Phone,
  Router,
  Save,
  Search,
  ShieldCheck,
  Trash2,
  Upload,
  UserCheck,
  Wand2,
  X,
} from 'lucide-react';
import { useNetWatch } from '../context/NetWatchContext';
import {
  buildSampleSubscribersCsv,
  generateSubscriberCredentials,
  isAdminVaultConfigured,
  parseSubscribersFile,
  type LocalAdminVault,
} from '../lib/adminVault';
import {
  buildPortalProfileFromUserMan,
  computePortalAccessKey,
  normalizePortalIdentifier,
  resolveCustomerPortalPassword,
  sanitizePortalUrl,
} from '../lib/customerPortal';
import { createDemoUserManSnapshot } from '../data/mikrotikDemo';
import {
  isNativeAndroidNetworkAvailable,
  nativeConnectUserManager,
  parseUserManUrlClient,
  type NativeUserManConfig,
} from '../lib/nativeBridge';
import { pushSubscribersToMikrotikUserManager } from '../lib/usermanSync';
import type { ActiveTab, PortalProfile } from '../types/netwatch';
import { formatBytes } from '../utils/metrics';
import { AutoSyncControlCard } from './AutoSyncControlCard';

interface Props {
  onNavigateTab: (tab: ActiveTab) => void;
}

export const AdminSetupHubPage: React.FC<Props> = ({ onNavigateTab }) => {
  const {
    mode,
    adminVault,
    saveAdminVault,
    resetAdminVault,
    portalConfig,
    savePortalConfig,
    portalProfiles,
    cloudPortalSyncedCount,
    lastCloudSyncError,
    savePortalProfile,
    syncPortalProfilesBatch,
    syncCatalogFromMikrotikProfiles,
    pushAllLocalToFirebase,
  } = useNetWatch();

  // Setup form state (initialized from saved vault)
  const [vaultForm, setVaultForm] = useState<LocalAdminVault>(adminVault);
  const [customerPortalUrl, setCustomerPortalUrl] = useState(portalConfig.customerPortalUrl);
  const [fixedPass, setFixedPass] = useState(portalConfig.defaultFixedPassword || '0000');
  const [wispName, setWispName] = useState(portalConfig.wispName);
  const [showMkPass, setShowMkPass] = useState(false);
  const [showUmPass, setShowUmPass] = useState(false);
  const [savingSetup, setSavingSetup] = useState(false);

  // Pull / Push / Import state
  const [pulling, setPulling] = useState(false);
  const [pushingToMk, setPushingToMk] = useState(false);
  const [pushingFirebase, setPushingFirebase] = useState(false);
  const [importingFile, setImportingFile] = useState(false);
  const [toast, setToast] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Subscribers list + Quick-Edit Sheet state
  const [search, setSearch] = useState('');
  const [editing, setEditing] = useState<PortalProfile | null>(null);
  const [editName, setEditName] = useState('');
  const [editPhone, setEditPhone] = useState('');
  const [editLocation, setEditLocation] = useState('');
  const [editComment, setEditComment] = useState('');
  const [editProfile, setEditProfile] = useState('');
  const [editRateLimit, setEditRateLimit] = useState('');
  const [editUmUser, setEditUmUser] = useState('');
  const [editUmPass, setEditUmPass] = useState('');
  const [editPortalPass, setEditPortalPass] = useState('');
  const [editEnabled, setEditEnabled] = useState(true);
  const [editWriteBackToMikrotik, setEditWriteBackToMikrotik] = useState(true);
  const [savingEdit, setSavingEdit] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  useEffect(() => {
    setVaultForm(adminVault);
  }, [adminVault]);

  useEffect(() => {
    setCustomerPortalUrl(portalConfig.customerPortalUrl);
    setFixedPass(portalConfig.defaultFixedPassword || '0000');
    setWispName(portalConfig.wispName);
  }, [portalConfig]);

  const showToast = (kind: 'ok' | 'err', text: string) => {
    setToast({ kind, text });
    window.setTimeout(() => setToast(null), 5000);
  };

  const configured = isAdminVaultConfigured(adminVault);
  const nativeReady = isNativeAndroidNetworkAvailable();

  const handleSaveSetup = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!vaultForm.mikrotikHost.trim() || !vaultForm.mikrotikUsername.trim()) {
      showToast('err', 'يرجى إدخال عنوان الميكروتيك واسم المستخدم أولاً.');
      return;
    }

    setSavingSetup(true);
    try {
      const nextVault: LocalAdminVault = {
        ...vaultForm,
        setupCompleted: true,
        mikrotikHost: vaultForm.mikrotikHost.trim(),
        mikrotikUsername: vaultForm.mikrotikUsername.trim(),
        usermanUrl:
          vaultForm.usermanUrl.trim() || `http://${vaultForm.mikrotikHost.trim()}/userman`,
      };
      const vaultRes = await saveAdminVault(nextVault);
      const cfgRes = await savePortalConfig({
        ...portalConfig,
        wispName: wispName.trim() || portalConfig.wispName,
        routerHost: nextVault.mikrotikHost,
        routerApiPort: nextVault.mikrotikPort,
        usermanUrl: sanitizePortalUrl(nextVault.usermanUrl),
        customerPortalUrl: sanitizePortalUrl(
          customerPortalUrl.trim() || `http://${nextVault.mikrotikHost}/user`
        ),
        defaultFixedPassword: fixedPass.trim() || '0000',
      });
      if (mode === 'demo') {
        showToast('ok', 'تم حفظ بيانات الميكروتيك واليوزر مانجر في الوضع التجريبي بنجاح.');
      } else if (vaultRes.cloudSynced && cfgRes.cloudSynced) {
        showToast(
          'ok',
          'تم حفظ بيانات الميكروتيك واليوزر مانجر في Firebase سحابياً! ستُحفظ تلقائياً على كل أجهزتك وحتى بعد إعادة تثبيت التطبيق.'
        );
      } else {
        showToast(
          'err',
          vaultRes.cloudError ||
            cfgRes.cloudError ||
            'تم الحفظ محلياً لكن تعذر الرفع إلى Firebase حالياً — جرّب زر «رفع الكل إلى Firebase».'
        );
      }
    } catch (err) {
      showToast('err', err instanceof Error ? err.message : 'تعذر حفظ الإعدادات.');
    } finally {
      setSavingSetup(false);
    }
  };

  const handlePushAllToFirebase = async () => {
    setPushingFirebase(true);
    try {
      const res = await pushAllLocalToFirebase();
      if (res.cloudSynced) {
        showToast(
          'ok',
          `تم رفع كل البيانات إلى Firebase بنجاح (${res.profilesSynced} عميل${res.vaultSynced ? ' + بيانات الميكروتيك واليوزر مانجر' : ''})! يمكن الآن الدخول من أي موبايل مباشرة.`
        );
      } else {
        showToast(
          'err',
          res.cloudError || 'تعذر الرفع إلى Firebase — تأكد من الاتصال بالإنترنت وصلاحية حساب الإدارة.'
        );
      }
    } finally {
      setPushingFirebase(false);
    }
  };

  const handlePullSubscribers = async () => {
    setPulling(true);
    try {
      const effectiveUrl =
        vaultForm.usermanUrl.trim() || `http://${vaultForm.mikrotikHost.trim() || '10.10.10.1'}/userman`;
      const effectiveUser = vaultForm.usermanUseSameCreds
        ? vaultForm.mikrotikUsername.trim()
        : vaultForm.usermanUsername.trim();
      const effectivePass = vaultForm.usermanUseSameCreds
        ? vaultForm.mikrotikPassword
        : vaultForm.usermanPassword;

      if (mode === 'demo' && !nativeReady) {
        const snap = createDemoUserManSnapshot(effectiveUrl);
        const mapped = snap.users.map((u) => buildPortalProfileFromUserMan(u, snap, portalConfig));
        const res = await syncPortalProfilesBatch(mapped);
        showToast(
          'ok',
          `تم سحب ${res.synced} عميل بنجاح إلى قاعدة البيانات! اضغط على أي عميل بالأسفل لتعديل البروفايل أو توليد بياناته.`
        );
        return;
      }

      if (nativeReady) {
        const parsed = parseUserManUrlClient(effectiveUrl);
        const cfg: NativeUserManConfig = {
          url: parsed.normalizedUrl,
          host: parsed.host,
          webPort: parsed.webPort,
          apiPort: Number(vaultForm.mikrotikPort) || 8728,
          basePath: parsed.basePath,
          useHttps: parsed.useHttps,
          useApiTls: vaultForm.mikrotikProtocol === 'api-ssl',
          username: effectiveUser || 'admin',
          password: effectivePass,
          preferredVersion: vaultForm.usermanVersion,
          transport: 'api',
        };
        const conn = await nativeConnectUserManager(cfg);
        const mapped = conn.snapshot.users.map((u) =>
          buildPortalProfileFromUserMan(u, conn.snapshot, portalConfig)
        );
        const res = await syncPortalProfilesBatch(mapped);
        if (conn.snapshot.profiles.length > 0) {
          await syncCatalogFromMikrotikProfiles(conn.snapshot.profiles).catch(() => undefined);
        }
        if (res.cloudSynced) {
          showToast(
            'ok',
            `تم سحب ${res.synced} عميل ومزامنة الباقات مباشرة من الميكروتيك ورفعهم إلى Firebase سحابياً! يمكن للعملاء الدخول الآن من أي هاتف.`
          );
        } else {
          showToast(
            'err',
            `تم سحب ${res.synced} عميل محلياً لكن تعذر الرفع إلى Firebase: ${res.cloudError || 'تحقق من الإنترنت'}`
          );
        }
        return;
      }

      // Web backend attempt
      const resHttp = await fetch('/api/userman/connect', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'NetWatch',
        },
        body: JSON.stringify({
          url: effectiveUrl,
          version: vaultForm.usermanVersion,
          transport: 'api',
          apiPort: Number(vaultForm.mikrotikPort) || 8728,
          username: effectiveUser || 'admin',
          password: effectivePass,
          insecureTls: true,
        }),
      });
      const data = await resHttp.json();
      if (!resHttp.ok) {
        throw new Error(
          data.error ||
            'تعذر الوصول المباشر للراوتر من المتصفح السحابي. افتح التطبيق من الأندرويد APK أو استورد قائمة العملاء من ملف CSV/JSON.'
        );
      }
      const mapped = (data.snapshot?.users || []).map((u: Parameters<typeof buildPortalProfileFromUserMan>[0]) =>
        buildPortalProfileFromUserMan(u, data.snapshot, portalConfig)
      );
      const synced = await syncPortalProfilesBatch(mapped);
      if (Array.isArray(data.snapshot?.profiles) && data.snapshot.profiles.length > 0) {
        await syncCatalogFromMikrotikProfiles(data.snapshot.profiles).catch(() => undefined);
      }
      if (synced.cloudSynced) {
        showToast(
          'ok',
          `تم سحب ${synced.synced} عميل ومزامنة الباقات من الميكروتيك ورفعهم إلى Firebase بنجاح! جاهزون للدخول من أي موبايل.`
        );
      } else {
        showToast(
          'err',
          `تم سحب ${synced.synced} عميل محلياً لكن تعذر الرفع إلى Firebase: ${synced.cloudError || 'تحقق من الاتصال'}`
        );
      }
    } catch (err) {
      showToast(
        'err',
        err instanceof Error
          ? err.message
          : 'تعذر سحب العملاء — تأكد من اتصالك بالشبكة أو استخدم استيراد ملف CSV/JSON.'
      );
    } finally {
      setPulling(false);
    }
  };

  const handleFileImport = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setImportingFile(true);
    try {
      const text = await file.text();
      const parsed = parseSubscribersFile(text, file.name, portalConfig);
      if (parsed.profiles.length === 0) {
        showToast('err', 'الملف لا يحتوي على صفوف عملاء صالحة. حمّل نموذج CSV لمعرفة التنسيق الصحيح.');
        return;
      }
      const res = await syncPortalProfilesBatch(parsed.profiles);
      const mkRes = await pushSubscribersToMikrotikUserManager(
        vaultForm,
        portalConfig,
        parsed.profiles.map((profile) => ({ profile })),
        { isDemo: mode === 'demo' }
      );
      const genNote =
        parsed.autoGeneratedCredsCount > 0
          ? ` (مع توليد اسم مستخدم وكلمة مرور تلقائياً لـ ${parsed.autoGeneratedCredsCount} عميل)`
          : '';
      const mkNote = mkRes.syncedToMikrotik
        ? ' وتم تثبيتهم مباشرة في اليوزر مانجر بالميكروتيك!'
        : '';
      showToast(
        'ok',
        `تم استيراد ${res.synced} عميل من "${file.name}" وحفظهم في Firebase${genNote}${mkNote}`
      );
    } catch (err) {
      showToast(
        'err',
        err instanceof Error ? err.message : 'تعذر قراءة الملف — تأكد أنه بصيغة CSV أو JSON سليمة.'
      );
    } finally {
      setImportingFile(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handlePushSubscribersToMikrotik = async () => {
    if (portalProfiles.length === 0) {
      showToast('err', 'لا يوجد عملاء محفوظون لرفعهم إلى اليوزر مانجر.');
      return;
    }
    setPushingToMk(true);
    try {
      const mkRes = await pushSubscribersToMikrotikUserManager(
        vaultForm,
        portalConfig,
        portalProfiles.map((profile) => ({ profile })),
        { isDemo: mode === 'demo' }
      );
      showToast(mkRes.syncedToMikrotik ? 'ok' : 'err', mkRes.message);
    } finally {
      setPushingToMk(false);
    }
  };

  const handleDownloadSampleCsv = () => {
    const csv = '\uFEFF' + buildSampleSubscribersCsv();
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'mousaad-subscribers-template.csv';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const openQuickEdit = (p: PortalProfile) => {
    setEditing(p);
    setEditName(p.fullName);
    setEditPhone(p.phone || '');
    setEditLocation(p.location || '');
    setEditComment(p.comment || '');
    setEditProfile(p.profile || '');
    setEditRateLimit(p.rateLimit || '');
    setEditUmUser(p.umUsername || '');
    setEditUmPass(p.umPassword || '');
    setEditPortalPass(
      portalConfig.defaultPasswordMode === 'fixed'
        ? portalConfig.defaultFixedPassword || '0000'
        : p.umUsername
    );
    setEditEnabled(p.enabled);
    setEditWriteBackToMikrotik(true);
  };

  const handleAutoGenerateCreds = () => {
    const gen = generateSubscriberCredentials(editName || 'client', editPhone || '');
    setEditUmUser(gen.umUsername);
    setEditUmPass(gen.umPassword);
    if (portalConfig.defaultPasswordMode === 'username') {
      setEditPortalPass(gen.umUsername);
    }
  };

  const handleSaveQuickEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editing) return;
    const cleanPhone = editPhone.trim();
    const cleanUser = editUmUser.trim() || generateSubscriberCredentials(editName, cleanPhone).umUsername;
    const cleanPass = editUmPass.trim() || generateSubscriberCredentials(editName, cleanPhone).umPassword;
    const loginId = normalizePortalIdentifier(cleanPhone || cleanUser);
    if (!loginId) {
      showToast('err', 'يرجى إدخال رقم هاتف أو اسم مستخدم للعميل.');
      return;
    }

    const portalPass = editPortalPass.trim()
      ? editPortalPass.trim()
      : resolveCustomerPortalPassword(cleanUser, portalConfig).password;
    const nextKey = computePortalAccessKey(loginId, portalPass);
    const hint =
      portalPass === portalConfig.defaultFixedPassword
        ? `موحّدة (${portalPass})`
        : portalPass === cleanUser
          ? 'نفس اسم المستخدم'
          : 'مخصّصة';

    const updated: PortalProfile = {
      ...editing,
      accessKey: nextKey,
      fullName: editName.trim() || cleanUser,
      phone: cleanPhone,
      location: editLocation.trim() || undefined,
      comment: editComment.trim() || undefined,
      profile: editProfile.trim() || editing.profile,
      rateLimit: editRateLimit.trim(),
      umUsername: cleanUser,
      umPassword: cleanPass,
      portalPasswordHint: hint,
      enabled: editEnabled,
      customerPaused: false,
      status: editEnabled ? (editing.status === 'expired' ? 'expired' : 'active') : 'disabled',
      portalUrl: sanitizePortalUrl(portalConfig.customerPortalUrl),
      wispName: portalConfig.wispName,
      lastSyncedAt: new Date().toISOString(),
    };

    setSavingEdit(true);
    try {
      const res = await savePortalProfile(updated, editing.accessKey);
      let mkNote = '';
      if (editWriteBackToMikrotik) {
        const mkRes = await pushSubscribersToMikrotikUserManager(
          vaultForm,
          portalConfig,
          [{ profile: updated, previousUsername: editing.umUsername }],
          { isDemo: mode === 'demo' }
        );
        if (mkRes.syncedToMikrotik) {
          mkNote = ' وتم تثبيت الهاتف والاسم والملاحظة مباشرة في اليوزر مانجر بالميكروتيك!';
        } else if (mkRes.skippedReason === 'vault_unconfigured') {
          mkNote = ' (احفظ بيانات الميكروتيك بالأعلى لكتابة التعديل تلقائياً في اليوزر مانجر).';
        } else if (mkRes.skippedReason === 'unreachable') {
          mkNote = ' (تعذر الوصول للميكروتيك حالياً — استخدم زر «حفظ كل العملاء في اليوزر مانجر» عند الاتصال بالشبكة).';
        }
      }
      setEditing(null);
      if (mode !== 'demo' && !res.cloudSynced && res.cloudError) {
        showToast('err', `تم الحفظ محلياً لكن تعذر الرفع إلى Firebase: ${res.cloudError}`);
      } else {
        showToast(
          'ok',
          `تم تحديث بروفايل "${updated.fullName}" (اليوزر: ${updated.umUsername}) ${res.cloudSynced ? 'في Firebase سحابياً' : 'محلياً'} بنجاح.${mkNote}`
        );
      }
    } finally {
      setSavingEdit(false);
    }
  };

  const handleCopyCustomerCreds = async (p: PortalProfile) => {
    const text = [
      `بيانات اشتراكك — ${portalConfig.wispName}`,
      `الاسم: ${p.fullName}`,
      `رقم الدخول للتطبيق: ${p.phone || p.umUsername}`,
      `كلمة مرور التطبيق: ${portalConfig.defaultPasswordMode === 'fixed' ? portalConfig.defaultFixedPassword : p.umUsername}`,
      `اسم مستخدم الراوتر: ${p.umUsername}`,
      `باسورد الراوتر: ${p.umPassword}`,
      `صفحة الاستهلاك: ${portalConfig.customerPortalUrl}`,
    ].join('\n');
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(p.accessKey);
      window.setTimeout(() => setCopiedId(null), 2000);
    } catch {
      // Ignore
    }
  };

  const filteredSubscribers = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return portalProfiles;
    return portalProfiles.filter(
      (p) =>
        p.fullName.toLowerCase().includes(q) ||
        p.phone.toLowerCase().includes(q) ||
        p.umUsername.toLowerCase().includes(q) ||
        p.profile.toLowerCase().includes(q)
    );
  }, [portalProfiles, search]);

  return (
    <div className="space-y-6 pb-8">
      {/* Page Intro + Quick Jump Actions */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400 flex-wrap">
            <span>
              {configured
                ? 'بيانات الراوتر محفوظة ومتزامنة عبر Firebase'
                : 'الخطوة الأولى — الإعداد لمرة واحدة (تُحفظ في Firebase)'}
            </span>
            <span aria-hidden="true">·</span>
            <span className="font-mono-num">
              {mode === 'firebase'
                ? `${cloudPortalSyncedCount} مشترك مرفوع على Firebase`
                : `${portalProfiles.length} مشترك محفوظ`}
            </span>
          </div>
          <h2 className="text-xl sm:text-2xl font-bold text-slate-900 dark:text-white tracking-tight">
            الإعداد السريع وربط الميكروتيك والعملاء
          </h2>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            data-testid="push-all-firebase-btn"
            onClick={handlePushAllToFirebase}
            disabled={pushingFirebase}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap"
          >
            {pushingFirebase ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <CloudUpload className="w-3.5 h-3.5" />
            )}
            {pushingFirebase ? 'جاري الرفع إلى Firebase...' : 'رفع كل البيانات إلى Firebase'}
          </button>
          <button
            type="button"
            onClick={() => onNavigateTab('mikrotik')}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors cursor-pointer whitespace-nowrap"
          >
            <Router className="w-3.5 h-3.5 text-sky-500" />
            فتح الميكروتيك
          </button>
          <button
            type="button"
            onClick={() => onNavigateTab('userman')}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors cursor-pointer whitespace-nowrap"
          >
            <CreditCard className="w-3.5 h-3.5 text-emerald-500" />
            فتح اليوزر مانجر
          </button>
        </div>
      </div>

      {lastCloudSyncError && mode === 'firebase' && (
        <div
          role="alert"
          className="rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-xs sm:text-sm text-amber-900 dark:text-amber-200 flex flex-wrap items-center justify-between gap-3"
        >
          <span>{lastCloudSyncError}</span>
          <button
            type="button"
            onClick={handlePushAllToFirebase}
            disabled={pushingFirebase}
            className="px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-xs font-semibold cursor-pointer"
          >
            إعادة الرفع إلى Firebase
          </button>
        </div>
      )}

      {toast && (
        <div
          role="status"
          className={`rounded-xl border px-4 py-3 text-sm flex items-center gap-2.5 ${
            toast.kind === 'ok'
              ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-800 dark:text-emerald-200'
              : 'border-rose-500/30 bg-rose-500/10 text-rose-800 dark:text-rose-200'
          }`}
        >
          <Check className="w-4 h-4 shrink-0" />
          <span>{toast.text}</span>
        </div>
      )}

      {/* Step 1: Persistent MikroTik & User Manager Cloud Admin Vault */}
      <form
        onSubmit={handleSaveSetup}
        className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 sm:p-6 space-y-5"
      >
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 dark:border-slate-800 pb-4">
          <div>
            <h3 className="text-base font-bold text-slate-900 dark:text-white">
              01. بيانات الميكروتيك واليوزر مانجر المحفوظة في Firebase
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              أدخل بيانات الراوتر مرة واحدة فقط؛ تُحفظ سحابياً لحسابات الإدارة وتظهر تلقائياً على أي جهاز أو بعد إعادة تثبيت البرنامج.
            </p>
          </div>
          <div className="flex items-center gap-2">
            {configured && (
              <button
                type="button"
                onClick={async () => {
                  await resetAdminVault(true);
                  showToast('ok', 'تم مسح بيانات الراوتر المحفوظة محلياً ومن Firebase.');
                }}
                className="inline-flex items-center gap-1 px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-500 hover:text-rose-600 dark:hover:text-rose-400 cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
                مسح المحفوظ
              </button>
            )}
            <button
              type="submit"
              disabled={savingSetup}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-sky-600 hover:bg-sky-700 disabled:opacity-60 text-white text-xs sm:text-sm font-semibold transition-colors cursor-pointer whitespace-nowrap"
            >
              {savingSetup ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
              {configured ? 'تحديث البيانات في Firebase' : 'حفظ البيانات ورفعها لـ Firebase'}
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          <div>
            <label htmlFor="vault-mk-host" className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
              عنوان الميكروتيك (IP / Host)
            </label>
            <input
              id="vault-mk-host"
              type="text"
              dir="ltr"
              required
              value={vaultForm.mikrotikHost}
              onChange={(e) => {
                const nextHost = e.target.value;
                setVaultForm((v) => ({
                  ...v,
                  mikrotikHost: nextHost,
                  usermanUrl:
                    !v.usermanUrl || v.usermanUrl.includes(v.mikrotikHost)
                      ? `http://${nextHost.trim() || '10.10.10.1'}/userman`
                      : v.usermanUrl,
                }));
              }}
              placeholder="10.10.10.1"
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2.5 text-sm font-mono-num text-left focus:outline-none focus:ring-2 focus:ring-sky-500"
            />
          </div>

          <div>
            <label htmlFor="vault-mk-user" className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
              اسم مستخدم الميكروتيك (Username)
            </label>
            <input
              id="vault-mk-user"
              type="text"
              dir="ltr"
              required
              value={vaultForm.mikrotikUsername}
              onChange={(e) => setVaultForm((v) => ({ ...v, mikrotikUsername: e.target.value }))}
              placeholder="admin"
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2.5 text-sm font-mono-num text-left focus:outline-none focus:ring-2 focus:ring-sky-500"
            />
          </div>

          <div>
            <label htmlFor="vault-mk-pass" className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
              كلمة مرور الميكروتيك (Password)
            </label>
            <div className="relative">
              <input
                id="vault-mk-pass"
                type={showMkPass ? 'text' : 'password'}
                dir="ltr"
                value={vaultForm.mikrotikPassword}
                onChange={(e) => setVaultForm((v) => ({ ...v, mikrotikPassword: e.target.value }))}
                placeholder="••••••••"
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2.5 pl-10 text-sm font-mono-num text-left focus:outline-none focus:ring-2 focus:ring-sky-500"
              />
              <button
                type="button"
                aria-label={showMkPass ? 'إخفاء كلمة المرور' : 'إظهار كلمة المرور'}
                onClick={() => setShowMkPass((s) => !s)}
                className="absolute left-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-600 cursor-pointer"
              >
                {showMkPass ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
          </div>

          <div>
            <label htmlFor="vault-um-url" className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
              عنوان اليوزر مانجر (User Manager URL)
            </label>
            <input
              id="vault-um-url"
              type="url"
              dir="ltr"
              value={vaultForm.usermanUrl}
              onChange={(e) => setVaultForm((v) => ({ ...v, usermanUrl: e.target.value }))}
              placeholder="http://10.10.10.1/userman"
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2.5 text-sm font-mono-num text-left focus:outline-none focus:ring-2 focus:ring-sky-500"
            />
          </div>

          <div>
            <label htmlFor="vault-portal-url" className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
              رابط صفحة استهلاك المشترك (/user)
            </label>
            <input
              id="vault-portal-url"
              type="url"
              dir="ltr"
              value={customerPortalUrl}
              onChange={(e) => setCustomerPortalUrl(e.target.value)}
              placeholder="http://10.10.10.1/user"
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2.5 text-sm font-mono-num text-left focus:outline-none focus:ring-2 focus:ring-sky-500"
            />
          </div>

          <div className="grid grid-cols-2 gap-2.5">
            <div>
              <label htmlFor="vault-mk-port" className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                منفذ API
              </label>
              <input
                id="vault-mk-port"
                type="number"
                dir="ltr"
                value={vaultForm.mikrotikPort}
                onChange={(e) =>
                  setVaultForm((v) => ({ ...v, mikrotikPort: Number(e.target.value) || 8728 }))
                }
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2.5 text-sm font-mono-num text-left"
              />
            </div>
            <div>
              <label htmlFor="vault-fixed-pass" className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                باسورد العملاء
              </label>
              <input
                id="vault-fixed-pass"
                type="text"
                dir="ltr"
                value={fixedPass}
                onChange={(e) => setFixedPass(e.target.value)}
                placeholder="0000"
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2.5 text-sm font-mono-num text-center font-bold"
              />
            </div>
          </div>
        </div>

        {/* Optional Separate User Manager Credentials & Auto-Connect */}
        <div className="pt-2 border-t border-slate-100 dark:border-slate-800 space-y-3">
          <div className="flex flex-wrap items-center gap-x-6 gap-y-2 text-xs font-medium text-slate-700 dark:text-slate-300">
            <label className="inline-flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={vaultForm.usermanUseSameCreds}
                onChange={(e) =>
                  setVaultForm((v) => ({ ...v, usermanUseSameCreds: e.target.checked }))
                }
              />
              استخدام نفس اسم المستخدم وكلمة المرور لليوزر مانجر
            </label>
            <label className="inline-flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={vaultForm.autoConnectOnOpen}
                onChange={(e) =>
                  setVaultForm((v) => ({ ...v, autoConnectOnOpen: e.target.checked }))
                }
              />
              تعبئة واتصال سريع تلقائي عند فتح الميكروتيك أو اليوزر مانجر
            </label>
          </div>

          {!vaultForm.usermanUseSameCreds && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
              <div>
                <label htmlFor="vault-um-user" className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  اسم مستخدم اليوزر مانجر
                </label>
                <input
                  id="vault-um-user"
                  type="text"
                  dir="ltr"
                  value={vaultForm.usermanUsername}
                  onChange={(e) => setVaultForm((v) => ({ ...v, usermanUsername: e.target.value }))}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono-num text-left"
                />
              </div>
              <div>
                <label htmlFor="vault-um-pass" className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  كلمة مرور اليوزر مانجر
                </label>
                <div className="relative">
                  <input
                    id="vault-um-pass"
                    type={showUmPass ? 'text' : 'password'}
                    dir="ltr"
                    value={vaultForm.usermanPassword}
                    onChange={(e) =>
                      setVaultForm((v) => ({ ...v, usermanPassword: e.target.value }))
                    }
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 pl-10 text-sm font-mono-num text-left"
                  />
                  <button
                    type="button"
                    aria-label={showUmPass ? 'إخفاء كلمة المرور' : 'إظهار كلمة المرور'}
                    onClick={() => setShowUmPass((s) => !s)}
                    className="absolute left-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-600 cursor-pointer"
                  >
                    {showUmPass ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>
            </div>
          )}

          <div className="flex items-start gap-2 text-xs text-slate-500 dark:text-slate-400 pt-1">
            <ShieldCheck className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
            <span>
              تُحفظ بيانات الميكروتيك واليوزر مانجر في خزنة الإدارة المحمية داخل Firebase (مقصورة على حسابات الإدارة فقط وممنوعة تماماً عن العملاء)، فتظل جاهزة تلقائياً عند فتح البرنامج من أي هاتف أو بعد إعادة التثبيت.
            </span>
          </div>
        </div>
      </form>

      {/* Step 2: Quiet Automatic Periodic Firebase Delta Sync & Instant Customer Refresh */}
      <AutoSyncControlCard variant="full" sectionPrefix="02." />

      {/* Step 3: Pull from MikroTik OR Import CSV/JSON File -> Firebase */}
      <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 sm:p-6 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 dark:border-slate-800 pb-4">
          <div>
            <h3 className="text-base font-bold text-slate-900 dark:text-white">
              03. سحب واستيراد قائمة العملاء إلى Firebase
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              اسحب المشتركين مباشرة من اليوزر مانجر أو ارفع ملف عملاء (CSV / JSON) — واضغط على أي عميل بالأسفل لتعديل البروفايل وتوليد اليوزر والباسورد تلقائياً.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handlePullSubscribers}
              disabled={pulling}
              className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap"
            >
              {pulling ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <CloudDownload className="w-4 h-4" />
              )}
              {pulling ? 'جاري السحب...' : 'سحب العملاء من الميكروتيك إلى Firebase'}
            </button>

            <button
              type="button"
              onClick={handlePushSubscribersToMikrotik}
              disabled={pushingToMk || portalProfiles.length === 0}
              className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-lg bg-sky-600 hover:bg-sky-700 disabled:opacity-60 text-white text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap"
            >
              {pushingToMk ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Upload className="w-4 h-4" />
              )}
              {pushingToMk ? 'جاري الكتابة في اليوزر مانجر...' : 'حفظ كل العملاء في اليوزر مانجر'}
            </button>

            <input
              ref={fileInputRef}
              type="file"
              accept=".csv,.json,.txt"
              onChange={handleFileImport}
              className="hidden"
              aria-label="استيراد ملف العملاء CSV أو JSON"
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              disabled={importingFile}
              className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-lg border border-sky-300 dark:border-sky-800 bg-sky-50 dark:bg-sky-950/40 text-sky-700 dark:text-sky-300 hover:bg-sky-100 dark:hover:bg-sky-900/50 text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap"
            >
              {importingFile ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Upload className="w-4 h-4" />
              )}
              استيراد من ملف (CSV / JSON)
            </button>

            <button
              type="button"
              onClick={handleDownloadSampleCsv}
              className="inline-flex items-center gap-1.5 px-3 py-2.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors cursor-pointer whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5" />
              نموذج CSV
            </button>
          </div>
        </div>

        {/* Search + Tap-to-Edit Subscribers Directory */}
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="text-xs font-semibold text-slate-600 dark:text-slate-300 flex items-center gap-2">
              <FileSpreadsheet className="w-4 h-4 text-sky-500" />
              <span>قائمة العملاء في قاعدة البيانات ({filteredSubscribers.length}) — اضغط على أي عميل للتعديل الفوري</span>
            </div>
            <div className="relative w-full sm:w-72">
              <Search className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="بحث بالاسم أو الهاتف أو اليوزر..."
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 pr-9 pl-3 py-2 text-xs"
              />
            </div>
          </div>

          {filteredSubscribers.length === 0 ? (
            <div className="rounded-xl border border-dashed border-slate-300 dark:border-slate-700 p-8 text-center space-y-2">
              <p className="text-sm font-semibold text-slate-800 dark:text-slate-200">
                لا يوجد عملاء مسحوبون بعد
              </p>
              <p className="text-xs text-slate-500 dark:text-slate-400 max-w-md mx-auto">
                اضغط <strong>"سحب العملاء من الميكروتيك إلى Firebase"</strong> أو ارفع ملف CSV/JSON وسيظهر جميع عملائك هنا فوراً لتعديل البروفايل واليوزر والباسورد بضغطة واحدة.
              </p>
            </div>
          ) : (
            <div className="divide-y divide-slate-200 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
              {filteredSubscribers.map((p) => (
                <div
                  key={p.accessKey}
                  className="flex items-center justify-between gap-3 px-4 py-3.5 hover:bg-slate-50 dark:hover:bg-slate-800/50 transition-colors"
                >
                  <button
                    type="button"
                    onClick={() => openQuickEdit(p)}
                    className="flex-1 min-w-0 text-right flex items-center gap-3 cursor-pointer"
                  >
                    <div className="w-10 h-10 rounded-xl bg-sky-500/10 text-sky-600 dark:text-sky-400 font-bold text-sm flex items-center justify-center shrink-0">
                      {p.fullName.trim().slice(0, 1) || 'ع'}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-sm font-bold text-slate-900 dark:text-white truncate">
                          {p.fullName}
                        </span>
                        <span className="text-xs text-slate-400" aria-hidden="true">·</span>
                        <span
                          className={`text-xs font-semibold ${
                            p.enabled
                              ? 'text-emerald-600 dark:text-emerald-400'
                              : 'text-rose-600 dark:text-rose-400'
                          }`}
                        >
                          {p.enabled ? 'مفعّل' : 'موقوف'}
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                        <span dir="ltr" className="font-mono-num text-sky-600 dark:text-sky-400 font-semibold">
                          {p.phone || 'بدون هاتف'}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span dir="ltr" className="font-mono-num">
                          {p.umUsername} / {p.umPassword ? '••••' : '—'}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span>{p.profile || 'بدون باقة'}</span>
                        {p.downloadUsed + p.uploadUsed > 0 && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span dir="ltr" className="font-mono-num">
                              {formatBytes(p.downloadUsed + p.uploadUsed)}
                            </span>
                          </>
                        )}
                      </div>
                      {p.comment && (
                        <div className="text-[11px] text-amber-700 dark:text-amber-300 mt-0.5 truncate">
                          ملاحظة: {p.comment}
                        </div>
                      )}
                    </div>
                  </button>

                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => handleCopyCustomerCreds(p)}
                      aria-label={`نسخ بيانات ${p.fullName}`}
                      title="نسخ بيانات العميل"
                      className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg border border-slate-200 dark:border-slate-700 text-slate-500 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                    >
                      {copiedId === p.accessKey ? (
                        <Check className="w-4 h-4 text-emerald-500" />
                      ) : (
                        <Copy className="w-4 h-4" />
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={() => openQuickEdit(p)}
                      aria-label={`تعديل بروفايل ${p.fullName}`}
                      className="min-h-[40px] px-3 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-sky-600 hover:text-white text-xs font-semibold text-slate-700 dark:text-slate-200 inline-flex items-center gap-1 transition-colors cursor-pointer"
                    >
                      تعديل
                      <ChevronLeft className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </section>

      {/* Quick Subscriber Profile & Auto-Credentials Bottom Sheet / Modal */}
      {editing && (
        <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/60 sm:p-4" dir="rtl">
          <div className="w-full sm:max-w-lg max-h-[92vh] flex flex-col rounded-t-3xl sm:rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xl overflow-hidden">
            {/* Drag Handle on Mobile */}
            <div className="sm:hidden flex justify-center pt-2.5 pb-1">
              <div className="w-10 h-1.5 rounded-full bg-slate-300 dark:bg-slate-700" />
            </div>

            <div className="flex items-center justify-between px-5 py-3.5 border-b border-slate-200 dark:border-slate-800">
              <div className="min-w-0">
                <h3 className="text-base font-bold text-slate-900 dark:text-white truncate flex items-center gap-2">
                  <UserCheck className="w-4 h-4 text-sky-500 shrink-0" />
                  تعديل بروفايل العميل
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 truncate mt-0.5">
                  {editing.fullName}
                </p>
              </div>
              <button
                type="button"
                aria-label="إغلاق نافذة التعديل"
                onClick={() => setEditing(null)}
                className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSaveQuickEdit} className="p-5 space-y-4 overflow-y-auto">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div>
                  <label htmlFor="qe-name" className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    الاسم بالكامل
                  </label>
                  <input
                    id="qe-name"
                    type="text"
                    required
                    value={editName}
                    onChange={(e) => setEditName(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2.5 text-sm"
                  />
                </div>
                <div>
                  <label htmlFor="qe-phone" className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    رقم الهاتف (الدخول للتطبيق)
                  </label>
                  <div className="relative">
                    <Phone className="w-3.5 h-3.5 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      id="qe-phone"
                      type="text"
                      dir="ltr"
                      value={editPhone}
                      onChange={(e) => setEditPhone(e.target.value)}
                      className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 pr-9 pl-3 py-2.5 text-sm font-mono-num text-left"
                    />
                  </div>
                </div>
              </div>

              {/* Automatic Username & Password Generator Section */}
              <div className="rounded-xl border border-sky-500/30 bg-sky-500/5 p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="text-xs font-bold text-slate-900 dark:text-white flex items-center gap-1.5">
                    <KeyRound className="w-4 h-4 text-sky-500" />
                    اسم المستخدم والباسورد للعميل
                  </div>
                  <button
                    type="button"
                    onClick={handleAutoGenerateCreds}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-700 text-white text-xs font-semibold transition-colors cursor-pointer"
                  >
                    <Wand2 className="w-3.5 h-3.5" />
                    توليد يوزر وباسورد تلقائياً
                  </button>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="qe-um-user" className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                      اسم المستخدم (Username)
                    </label>
                    <input
                      id="qe-um-user"
                      type="text"
                      dir="ltr"
                      required
                      value={editUmUser}
                      onChange={(e) => setEditUmUser(e.target.value)}
                      className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono-num text-left font-bold"
                    />
                  </div>
                  <div>
                    <label htmlFor="qe-um-pass" className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                      الباسورد (Password)
                    </label>
                    <input
                      id="qe-um-pass"
                      type="text"
                      dir="ltr"
                      required
                      value={editUmPass}
                      onChange={(e) => setEditUmPass(e.target.value)}
                      className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono-num text-left font-bold"
                    />
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label htmlFor="qe-profile" className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    الباقة (Profile)
                  </label>
                  <input
                    id="qe-profile"
                    type="text"
                    value={editProfile}
                    onChange={(e) => setEditProfile(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs"
                  />
                </div>
                <div>
                  <label htmlFor="qe-speed" className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    السرعة
                  </label>
                  <input
                    id="qe-speed"
                    type="text"
                    dir="ltr"
                    value={editRateLimit}
                    onChange={(e) => setEditRateLimit(e.target.value)}
                    placeholder="5M/20M"
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs font-mono-num text-left"
                  />
                </div>
                <div>
                  <label htmlFor="qe-portal-pass" className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    كود دخول التطبيق
                  </label>
                  <input
                    id="qe-portal-pass"
                    type="text"
                    dir="ltr"
                    value={editPortalPass}
                    onChange={(e) => setEditPortalPass(e.target.value)}
                    placeholder="0000"
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs font-mono-num text-center font-bold"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label htmlFor="qe-loc" className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    العنوان / البرج
                  </label>
                  <input
                    id="qe-loc"
                    type="text"
                    value={editLocation}
                    onChange={(e) => setEditLocation(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs"
                  />
                </div>
                <div>
                  <label htmlFor="qe-comment" className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    ملاحظة العميل (تُحفظ في اليوزر مانجر)
                  </label>
                  <input
                    id="qe-comment"
                    type="text"
                    value={editComment}
                    onChange={(e) => setEditComment(e.target.value)}
                    placeholder="مثال: ميعاد السداد · تفاصيل التوصيل"
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs"
                  />
                </div>
              </div>

              <div className="space-y-2">
                <label className="flex items-center gap-2 text-xs font-semibold text-slate-700 dark:text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={editEnabled}
                    onChange={(e) => setEditEnabled(e.target.checked)}
                  />
                  حساب العميل مفعّل للدخول من التطبيق
                </label>
                <label className="flex items-center gap-2 text-xs font-semibold text-emerald-700 dark:text-emerald-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={editWriteBackToMikrotik}
                    onChange={(e) => setEditWriteBackToMikrotik(e.target.checked)}
                  />
                  كتابة التعديل (الهاتف والاسم والعنوان والملاحظة) مباشرة في اليوزر مانجر بالميكروتيك
                </label>
              </div>

              <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-200 dark:border-slate-800">
                <button
                  type="button"
                  onClick={() => setEditing(null)}
                  className="min-h-[44px] px-4 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-semibold cursor-pointer"
                >
                  إلغاء
                </button>
                <button
                  type="submit"
                  disabled={savingEdit}
                  className="min-h-[44px] px-5 rounded-lg bg-sky-600 hover:bg-sky-700 disabled:opacity-60 text-white text-xs sm:text-sm font-semibold cursor-pointer"
                >
                  {savingEdit ? 'جاري الحفظ...' : 'حفظ في اليوزر مانجر وFirebase'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
