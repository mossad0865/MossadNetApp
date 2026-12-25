import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CloudUpload,
  Copy,
  Edit3,
  ExternalLink,
  Globe,
  KeyRound,
  MessageCircle,
  Phone,
  Plus,
  Power,
  RefreshCw,
  Router,
  Save,
  Search,
  ShieldCheck,
  Sparkles,
  Trash2,
  Upload,
  UserCheck,
  Users,
  X,
} from 'lucide-react';
import { useNetWatch } from '../context/NetWatchContext';
import {
  computePortalAccessKey,
  normalizePortalIdentifier,
  resolveCustomerPortalPassword,
  sanitizePortalUrl,
} from '../lib/customerPortal';
import { pushSubscribersToMikrotikUserManager } from '../lib/usermanSync';
import { buildExpiryReminderMessage, buildWhatsAppUrl } from '../lib/whatsappTemplates';
import { parsePriceEgp } from '../lib/wispBilling';
import type { PortalConfig, PortalPasswordMode, PortalProfile } from '../types/netwatch';
import { formatBytes } from '../utils/metrics';
import { AutoSyncControlCard } from './AutoSyncControlCard';

function safeCustomerId(seed: string): string {
  const clean = seed.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 48);
  return clean || `cust_${Date.now().toString(36)}`;
}

export const CustomerPortalAdminPage: React.FC = () => {
  const {
    mode,
    adminVault,
    portalConfig,
    portalProfiles,
    cloudPortalSyncedCount,
    lastCloudSyncError,
    duplicatePortalCount,
    savePortalConfig,
    savePortalProfile,
    cleanupDuplicatePortalProfiles,
    deletePortalProfile,
    pushAllLocalToFirebase,
  } = useNetWatch();

  // Config form state
  const [cfg, setCfg] = useState<PortalConfig>(portalConfig);
  const [savingCfg, setSavingCfg] = useState(false);
  const [cleaningDups, setCleaningDups] = useState(false);
  const [pushingAll, setPushingAll] = useState(false);
  const [pushingCloud, setPushingCloud] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // Profiles search & modal
  const [search, setSearch] = useState('');
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<PortalProfile | null>(null);
  const [savingProfile, setSavingProfile] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  // Modal fields
  const [fFullName, setFFullName] = useState('');
  const [fPhone, setFPhone] = useState('');
  const [fLocation, setFLocation] = useState('');
  const [fComment, setFComment] = useState('');
  const [fPortalPassword, setFPortalPassword] = useState('');
  const [fUmUsername, setFUmUsername] = useState('');
  const [fUmPassword, setFUmPassword] = useState('');
  const [fProfileName, setFProfileName] = useState('');
  const [fRateLimit, setFRateLimit] = useState('');
  const [fEndTime, setFEndTime] = useState('');
  const [fEnabled, setFEnabled] = useState(true);
  const [fWriteBackToMikrotik, setFWriteBackToMikrotik] = useState(true);

  useEffect(() => {
    setCfg(portalConfig);
  }, [portalConfig]);

  const showToast = (msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast(null), 4500);
  };

  const handleSaveConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingCfg(true);
    try {
      const res = await savePortalConfig(cfg);
      showToast(
        res.cloudSynced
          ? 'تم حفظ إعدادات بوابة العملاء ورابط الميكروتيك في Firebase سحابياً بنجاح.'
          : res.cloudError || 'تم حفظ إعدادات بوابة العملاء بنجاح.'
      );
    } finally {
      setSavingCfg(false);
    }
  };

  const handlePushAllToFirebase = async () => {
    setPushingCloud(true);
    try {
      const res = await pushAllLocalToFirebase();
      if (res.cloudSynced) {
        showToast(
          `تم رفع ${res.profilesSynced} عميل وإعدادات الشبكة إلى Firebase بنجاح! يمكن للعملاء الدخول الآن من أي موبايل.`
        );
      } else {
        showToast(res.cloudError || 'تعذر الرفع إلى Firebase — تأكد من الاتصال بالإنترنت.');
      }
    } finally {
      setPushingCloud(false);
    }
  };

  const openAddModal = () => {
    setEditing(null);
    setFormError(null);
    setFFullName('');
    setFPhone('');
    setFLocation('');
    setFComment('');
    setFPortalPassword(
      cfg.defaultPasswordMode === 'fixed' ? cfg.defaultFixedPassword || '0000' : ''
    );
    setFUmUsername('');
    setFUmPassword('');
    setFProfileName('');
    setFRateLimit('');
    setFEndTime('');
    setFEnabled(true);
    setFWriteBackToMikrotik(true);
    setModalOpen(true);
  };

  const openEditModal = (p: PortalProfile) => {
    setEditing(p);
    setFormError(null);
    setFFullName(p.fullName);
    setFPhone(p.phone || p.umUsername);
    setFLocation(p.location || '');
    setFComment(p.comment || '');
    setFPortalPassword(
      cfg.defaultPasswordMode === 'fixed'
        ? cfg.defaultFixedPassword || '0000'
        : cfg.defaultPasswordMode === 'username'
          ? p.umUsername
          : ''
    );
    setFUmUsername(p.umUsername);
    setFUmPassword(p.umPassword);
    setFProfileName(p.profile);
    setFRateLimit(p.rateLimit);
    setFEndTime(p.endTime || '');
    setFEnabled(p.enabled);
    setFWriteBackToMikrotik(true);
    setModalOpen(true);
  };

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);

    const rawId = fPhone.trim() || fUmUsername.trim();
    const cleanId = normalizePortalIdentifier(rawId);
    if (!cleanId) {
      setFormError('يرجى إدخال رقم هاتف العميل أو اسم المستخدم.');
      return;
    }

    const umUser = fUmUsername.trim() || cleanId;
    const resolvedPass = fPortalPassword.trim()
      ? fPortalPassword.trim()
      : resolveCustomerPortalPassword(umUser, cfg).password;

    if (!resolvedPass) {
      setFormError('يرجى تحديد كلمة مرور دخول العميل (مثال: 0000).');
      return;
    }

    const nextKey = computePortalAccessKey(cleanId, resolvedPass);
    const hint =
      cfg.defaultPasswordMode === 'fixed' && resolvedPass === cfg.defaultFixedPassword
        ? `موحّدة (${resolvedPass})`
        : resolvedPass === umUser
          ? 'نفس اسم المستخدم'
          : 'كلمة مرور مخصّصة';

    const profile: PortalProfile = {
      accessKey: nextKey,
      customerId: editing?.customerId || safeCustomerId(umUser),
      phone: fPhone.trim(),
      fullName: fFullName.trim() || umUser,
      location: fLocation.trim() || undefined,
      comment: fComment.trim() || undefined,
      umUsername: umUser,
      umPassword: fUmPassword.trim() || umUser,
      portalUrl: sanitizePortalUrl(cfg.customerPortalUrl),
      wispName: cfg.wispName,
      supportPhone: cfg.supportPhone || undefined,
      profile: fProfileName.trim() || editing?.profile || 'باقة نشطة',
      rateLimit: fRateLimit.trim() || editing?.rateLimit || '',
      price: editing?.price,
      validity: editing?.validity,
      endTime: fEndTime.trim() || undefined,
      downloadUsed: editing?.downloadUsed ?? 0,
      uploadUsed: editing?.uploadUsed ?? 0,
      transferLimit: editing?.transferLimit ?? 0,
      uptimeUsed: editing?.uptimeUsed ?? '00:00:00',
      uptimeLimit: editing?.uptimeLimit,
      status: fEnabled ? (editing?.status === 'expired' ? 'expired' : 'active') : 'disabled',
      online: editing?.online ?? false,
      framedIp: editing?.framedIp,
      portalPasswordHint: hint,
      enabled: fEnabled,
      customerPaused: false,
      lastSyncedAt: new Date().toISOString(),
    };

    setSavingProfile(true);
    try {
      const res = await savePortalProfile(profile, editing?.accessKey);
      let mkStatusNote = '';
      if (fWriteBackToMikrotik) {
        const mkRes = await pushSubscribersToMikrotikUserManager(
          adminVault,
          cfg,
          [{ profile, previousUsername: editing?.umUsername }],
          { isDemo: mode === 'demo' }
        );
        if (mkRes.syncedToMikrotik) {
          mkStatusNote = ' وتم تثبيت الهاتف والاسم والملاحظة مباشرة في اليوزر مانجر بالميكروتيك!';
        } else if (mkRes.skippedReason === 'vault_unconfigured') {
          mkStatusNote = ' (أكمل بيانات الميكروتيك في «الإعداد والربط» لتفعيل الكتابة التلقائية في اليوزر مانجر).';
        } else if (mkRes.skippedReason === 'unreachable') {
          mkStatusNote = ` (تعذر الوصول للميكروتيك الآن — اضغط «رفع لليوزر مانجر» عند الاتصال بالشبكة).`;
        }
      }
      setModalOpen(false);
      showToast(
        (res.cloudSynced
          ? `تم حفظ بيانات "${profile.fullName}" ورفعها إلى Firebase سحابياً بنجاح.`
          : res.cloudError
            ? `تم حفظ "${profile.fullName}" محلياً فقط: ${res.cloudError}`
            : `تم حفظ بيانات "${profile.fullName}" بنجاح.`) + mkStatusNote
      );
    } finally {
      setSavingProfile(false);
    }
  };

  const handlePushAllToUserManager = async () => {
    if (portalProfiles.length === 0) {
      showToast('لا يوجد عملاء محفوظون لرفعهم إلى اليوزر مانجر.');
      return;
    }
    setPushingAll(true);
    try {
      const mkRes = await pushSubscribersToMikrotikUserManager(
        adminVault,
        cfg,
        portalProfiles.map((profile) => ({ profile })),
        { isDemo: mode === 'demo' }
      );
      showToast(mkRes.message);
    } finally {
      setPushingAll(false);
    }
  };

  const handleToggleEnabled = async (p: PortalProfile) => {
    const nextEnabled = !p.enabled;
    const next: PortalProfile = {
      ...p,
      enabled: nextEnabled,
      customerPaused: false,
      status: nextEnabled ? 'active' : 'disabled',
    };
    await savePortalProfile(next, p.accessKey);
    const mkRes = await pushSubscribersToMikrotikUserManager(
      adminVault,
      cfg,
      [{ profile: next }],
      { isDemo: mode === 'demo' }
    );
    showToast(
      (nextEnabled ? `تم تفعيل حساب ${p.fullName}.` : `تم إيقاف دخول ${p.fullName} مؤقتاً.`) +
        (mkRes.syncedToMikrotik ? ' (تم التحديث في اليوزر مانجر بالميكروتيك).' : '')
    );
  };

  const handleCopyInvite = async (p: PortalProfile) => {
    const passText =
      cfg.defaultPasswordMode === 'fixed'
        ? cfg.defaultFixedPassword
        : cfg.defaultPasswordMode === 'username'
          ? p.umUsername
          : 'كلمة المرور المخصّصة لديك';
    const message = [
      `مرحباً ${p.fullName} — ${cfg.wispName}`,
      `لمتابعة استهلاكك وباقتك من التطبيق:`,
      `رقم الهاتف / الدخول: ${p.phone || p.umUsername}`,
      `كلمة مرور التطبيق: ${passText}`,
      `صفحة الاستهلاك المباشرة: ${cfg.customerPortalUrl}`,
    ].join('\n');
    try {
      await navigator.clipboard.writeText(message);
      setCopiedKey(p.accessKey);
      showToast(`تم نسخ بيانات دخول العميل "${p.fullName}" لإرسالها عبر واتساب.`);
      window.setTimeout(() => setCopiedKey(null), 2500);
    } catch {
      showToast('تعذر النسخ التلقائي — يمكنك نسخ رقم الهاتف يدوياً.');
    }
  };

  const filtered = useMemo(() => {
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

  const stats = useMemo(() => {
    const total = portalProfiles.length;
    const enabled = portalProfiles.filter((p) => p.enabled).length;
    const online = portalProfiles.filter((p) => p.online).length;
    const withPhone = portalProfiles.filter((p) => p.phone.trim().length > 0).length;
    return { total, enabled, online, withPhone };
  }, [portalProfiles]);

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-slate-900 dark:text-white flex items-center gap-2">
            <UserCheck className="w-6 h-6 text-sky-500" />
            إدارة بوابة العملاء (تسجيل دخول المشتركين)
          </h1>
          <p className="text-sm text-slate-500 dark:text-slate-400 mt-0.5">
            ضبط رابط الميكروتيك الثابت (<span dir="ltr" className="font-mono-num">10.10.10.1/user</span>) ومزامنة أرقام المشتركين للدخول المباشر لصفحة الاستهلاك
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            data-testid="portal-push-firebase-btn"
            disabled={pushingCloud}
            onClick={handlePushAllToFirebase}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-violet-600 hover:bg-violet-700 disabled:opacity-50 text-white text-sm font-semibold cursor-pointer"
          >
            <CloudUpload className={`w-4 h-4 ${pushingCloud ? 'animate-pulse' : ''}`} />
            {pushingCloud
              ? 'جاري الرفع إلى Firebase...'
              : mode === 'firebase'
                ? `رفع الكل لـ Firebase (${cloudPortalSyncedCount})`
                : 'رفع الكل إلى Firebase'}
          </button>
          <button
            type="button"
            disabled={pushingAll || portalProfiles.length === 0}
            onClick={handlePushAllToUserManager}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-sm font-semibold cursor-pointer"
          >
            <Upload className={`w-4 h-4 ${pushingAll ? 'animate-pulse' : ''}`} />
            {pushingAll ? 'جاري الرفع للميكروتيك...' : 'رفع كل البيانات لليوزر مانجر'}
          </button>
          <button
            type="button"
            onClick={openAddModal}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-sky-600 hover:bg-sky-700 text-white text-sm font-semibold cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            إضافة عميل لبوابة المشتركين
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
            disabled={pushingCloud}
            className="px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-xs font-semibold cursor-pointer"
          >
            إعادة الرفع إلى Firebase
          </button>
        </div>
      )}

      {toast && (
        <div
          role="status"
          className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-3 text-sm text-emerald-800 dark:text-emerald-200 flex items-center gap-2"
        >
          <Check className="w-4 h-4 shrink-0" />
          <span>{toast}</span>
        </div>
      )}

      {/* Compact Automatic Firebase Sync & Instant Refresh Controls */}
      <AutoSyncControlCard variant="compact" />

      {/* Smart Duplicate Cleanup Banner */}
      {duplicatePortalCount > 0 && (
        <div className="rounded-xl border border-amber-400/50 bg-amber-50 dark:bg-amber-950/30 px-4 py-3.5 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-start gap-2.5 text-xs text-amber-900 dark:text-amber-200">
            <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
            <div>
              <div className="font-bold">
                تم اكتشاف{' '}
                <span className="font-mono-num">{duplicatePortalCount}</span>{' '}
                سجل مكرر لنفس المشتركين في قاعدة البيانات
              </div>
              <p className="text-[11px] text-amber-800/90 dark:text-amber-300/90 mt-0.5">
                حدث التكرار سابقاً عند إعادة المزامنة أو تغيير كلمة مرور البوابة. اضغط للتنظيف الفوري مع الإبقاء على أحدث نسخة لكل مشترك فقط.
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={cleaningDups}
            onClick={async () => {
              setCleaningDups(true);
              try {
                const res = await cleanupDuplicatePortalProfiles();
                showToast(
                  res.removed > 0
                    ? `تم تنظيف وحذف ${res.removed} سجل مكرر بنجاح${res.cloudSynced ? ' من السحابة' : ''}.`
                    : 'لا توجد سجلات مكررة حالياً.'
                );
              } finally {
                setCleaningDups(false);
              }
            }}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-amber-600 hover:bg-amber-700 disabled:opacity-60 text-white text-xs font-semibold whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Sparkles className="w-3.5 h-3.5" />
            {cleaningDups ? 'جاري التنظيف...' : `تنظيف المكرر الآن (${duplicatePortalCount})`}
          </button>
        </div>
      )}

      {/* Summary KPIs */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
          <div className="text-xs text-slate-500 dark:text-slate-400">إجمالي حسابات البوابة</div>
          <div className="text-2xl font-bold font-mono-num text-slate-900 dark:text-white mt-1">
            {stats.total}
          </div>
        </div>
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
          <div className="text-xs text-slate-500 dark:text-slate-400">حسابات مفعّلة للدخول</div>
          <div className="text-2xl font-bold font-mono-num text-emerald-600 dark:text-emerald-400 mt-1">
            {stats.enabled}
          </div>
        </div>
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
          <div className="text-xs text-slate-500 dark:text-slate-400">مربوط برقم هاتف</div>
          <div className="text-2xl font-bold font-mono-num text-sky-600 dark:text-sky-400 mt-1">
            {stats.withPhone}
          </div>
        </div>
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
          <div className="text-xs text-slate-500 dark:text-slate-400">متصل الآن (آخر مزامنة)</div>
          <div className="text-2xl font-bold font-mono-num text-violet-600 dark:text-violet-400 mt-1">
            {stats.online}
          </div>
        </div>
      </div>

      {/* Portal & MikroTik Settings Card */}
      <form
        onSubmit={handleSaveConfig}
        className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-5"
      >
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 dark:border-slate-800 pb-3">
          <div>
            <h2 className="text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
              <Router className="w-4 h-4 text-sky-500" />
              إعدادات الشبكة والراوتر وكلمة مرور دخول العملاء
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              تُحفظ الإعدادات الأساسية هنا مرة واحدة وتُستخدم تلقائياً عند مزامنة المشتركين من اليوزر مانجر
            </p>
          </div>
          <button
            type="submit"
            disabled={savingCfg}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white text-xs font-semibold cursor-pointer"
          >
            <Save className="w-4 h-4" />
            {savingCfg ? 'جاري الحفظ...' : 'حفظ الإعدادات'}
          </button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          <div>
            <label htmlFor="pc-wisp" className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
              اسم الشبكة (يظهر للعملاء)
            </label>
            <input
              id="pc-wisp"
              type="text"
              value={cfg.wispName}
              onChange={(e) => setCfg((c) => ({ ...c, wispName: e.target.value }))}
              placeholder="شبكة مساعد نت"
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
            />
          </div>

          <div>
            <label htmlFor="pc-support" className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
              رقم الدعم الفني / واتساب
            </label>
            <input
              id="pc-support"
              type="text"
              dir="ltr"
              value={cfg.supportPhone}
              onChange={(e) => setCfg((c) => ({ ...c, supportPhone: e.target.value }))}
              placeholder="010xxxxxxxx"
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono-num text-left"
            />
          </div>

          <div>
            <label htmlFor="pc-portal-url" className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
              رابط صفحة استهلاك المشترك (/user)
            </label>
            <input
              id="pc-portal-url"
              type="url"
              dir="ltr"
              value={cfg.customerPortalUrl}
              onChange={(e) => setCfg((c) => ({ ...c, customerPortalUrl: e.target.value }))}
              placeholder="http://10.10.10.1/user"
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono-num text-left"
            />
          </div>

          <div>
            <label htmlFor="pc-router-host" className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
              عنوان راوتر الميكروتيك (IP)
            </label>
            <input
              id="pc-router-host"
              type="text"
              dir="ltr"
              value={cfg.routerHost}
              onChange={(e) => setCfg((c) => ({ ...c, routerHost: e.target.value }))}
              placeholder="10.10.10.1"
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono-num text-left"
            />
          </div>

          <div>
            <label htmlFor="pc-userman-url" className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
              رابط اليوزر مانجر الافتراضي (/userman)
            </label>
            <input
              id="pc-userman-url"
              type="url"
              dir="ltr"
              value={cfg.usermanUrl}
              onChange={(e) => setCfg((c) => ({ ...c, usermanUrl: e.target.value }))}
              placeholder="http://10.10.10.1/userman"
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono-num text-left"
            />
          </div>

          <div>
            <label htmlFor="pc-api-port" className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
              منفذ RouterOS API
            </label>
            <input
              id="pc-api-port"
              type="number"
              dir="ltr"
              value={cfg.routerApiPort}
              onChange={(e) => setCfg((c) => ({ ...c, routerApiPort: Number(e.target.value) || 8728 }))}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono-num text-left"
            />
          </div>

          <div>
            <label htmlFor="pc-vfc" className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
              رقم فودافون كاش للتحويلات
            </label>
            <input
              id="pc-vfc"
              type="text"
              dir="ltr"
              value={cfg.vodafoneCashNumber || ''}
              onChange={(e) => setCfg((c) => ({ ...c, vodafoneCashNumber: e.target.value }))}
              placeholder="010xxxxxxxx"
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono-num text-left"
            />
          </div>

          <div>
            <label htmlFor="pc-instapay" className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
              حساب إنستاباي (InstaPay)
            </label>
            <input
              id="pc-instapay"
              type="text"
              dir="ltr"
              value={cfg.instapayHandle || ''}
              onChange={(e) => setCfg((c) => ({ ...c, instapayHandle: e.target.value }))}
              placeholder="username@instapay"
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono-num text-left"
            />
          </div>

          <div>
            <label htmlFor="pc-fawry" className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
              كود خدمة فوري (اختياري)
            </label>
            <input
              id="pc-fawry"
              type="text"
              dir="ltr"
              value={cfg.fawryCode || ''}
              onChange={(e) => setCfg((c) => ({ ...c, fawryCode: e.target.value }))}
              placeholder="788"
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono-num text-left"
            />
          </div>

          <div>
            <label htmlFor="pc-wa-support" className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
              رقم واتساب الدعم والتحصيل
            </label>
            <input
              id="pc-wa-support"
              type="text"
              dir="ltr"
              value={cfg.whatsappSupportPhone || ''}
              onChange={(e) => setCfg((c) => ({ ...c, whatsappSupportPhone: e.target.value }))}
              placeholder="2010xxxxxxxx"
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono-num text-left"
            />
          </div>
        </div>

        {/* Password mode */}
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 p-4 space-y-3">
          <div className="flex items-center gap-2 text-xs font-bold text-slate-800 dark:text-slate-200">
            <KeyRound className="w-4 h-4 text-sky-500" />
            طريقة كلمة مرور دخول العملاء في التطبيق:
          </div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
            {(
              [
                {
                  id: 'fixed' as PortalPasswordMode,
                  title: 'كلمة مرور ثابتة موحّدة (الأسهل)',
                  desc: 'يدخل العميل برقم تليفونه + كود موحّد مثل 0000',
                },
                {
                  id: 'username' as PortalPasswordMode,
                  title: 'نفس اسم المستخدم بالميكروتيك',
                  desc: 'يدخل العميل برقم تليفونه + اسم المستخدم الخاص به',
                },
                {
                  id: 'custom' as PortalPasswordMode,
                  title: 'كلمة مرور مخصّصة لكل عميل',
                  desc: 'تحددها لكل مشترك يدوياً من زر التعديل',
                },
              ]
            ).map((opt) => {
              const active = cfg.defaultPasswordMode === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setCfg((c) => ({ ...c, defaultPasswordMode: opt.id }))}
                  className={`text-right rounded-lg border p-3 transition-colors cursor-pointer ${
                    active
                      ? 'border-sky-500 bg-sky-500/10 text-slate-900 dark:text-white'
                      : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                  }`}
                >
                  <div className="text-xs font-bold">{opt.title}</div>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">{opt.desc}</div>
                </button>
              );
            })}
          </div>

          {cfg.defaultPasswordMode === 'fixed' && (
            <div className="flex flex-wrap items-center gap-3 pt-1">
              <label htmlFor="pc-fixed-pass" className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                كلمة المرور الموحّدة لجميع العملاء:
              </label>
              <input
                id="pc-fixed-pass"
                type="text"
                dir="ltr"
                value={cfg.defaultFixedPassword}
                onChange={(e) => setCfg((c) => ({ ...c, defaultFixedPassword: e.target.value }))}
                placeholder="0000"
                className="w-36 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-sm font-mono-num font-bold text-center"
              />
            </div>
          )}
        </div>

        <div className="flex items-start gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-2.5 text-xs text-emerald-800 dark:text-emerald-200">
          <ShieldCheck className="w-4 h-4 shrink-0 mt-0.5" />
          <span>
            <strong>المزامنة السحابية والأمان:</strong> كل عميل تسحبه أو تعدّله يُرفع تلقائياً إلى Firebase بمفتاح مشفّر (SHA-256) ليتمكن العميل من تسجيل الدخول فوراً من أي هاتف، ولا يرى أي عميل إلا حسابه فقط.
          </span>
        </div>
      </form>

      {/* Customer Portal Directory */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
        <div className="p-4 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Users className="w-4 h-4 text-sky-500" />
            <h2 className="text-sm font-bold text-slate-900 dark:text-white">
              العملاء المسجلون في البوابة ({filtered.length})
            </h2>
          </div>
          <div className="relative w-full sm:w-72">
            <Search className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="بحث بالاسم أو رقم الهاتف أو اليوزر..."
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 pr-9 pl-3 py-1.5 text-xs"
            />
          </div>
        </div>

        {filtered.length === 0 ? (
          <div className="p-10 text-center space-y-2">
            <div className="w-12 h-12 rounded-2xl bg-sky-500/10 text-sky-500 flex items-center justify-center mx-auto">
              <RefreshCw className="w-6 h-6" />
            </div>
            <h3 className="text-sm font-bold text-slate-900 dark:text-white">
              لا يوجد عملاء متزامنون في بوابة المشتركين بعد
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400 max-w-md mx-auto">
              اتصل باليوزر مانجر من تبويب <strong>اليوزر مانجر</strong> ثم اضغط زر <strong>"مزامنة لبوابة العملاء"</strong> لسحب جميع أرقام التليفونات والباقات تلقائياً، أو أضف عميلاً يدوياً من الزر بالأعلى.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-right text-xs">
              <thead className="bg-slate-50 dark:bg-slate-950/60 text-slate-500 dark:text-slate-400 border-b border-slate-200 dark:border-slate-800">
                <tr>
                  <th className="py-3 px-4 font-semibold">اسم العميل</th>
                  <th className="py-3 px-4 font-semibold">رقم الدخول (الهاتف)</th>
                  <th className="py-3 px-4 font-semibold">حساب الميكروتيك (/user)</th>
                  <th className="py-3 px-4 font-semibold">الباقة والسرعة</th>
                  <th className="py-3 px-4 font-semibold">الاستهلاك</th>
                  <th className="py-3 px-4 font-semibold">الحالة</th>
                  <th className="py-3 px-4 font-semibold text-left">إجراءات</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                {filtered.map((p) => {
                  const totalUsed = p.downloadUsed + p.uploadUsed;
                  return (
                    <tr key={p.accessKey} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                      <td className="py-3 px-4">
                        <div className="font-bold text-slate-900 dark:text-white">{p.fullName}</div>
                        {p.location && (
                          <div className="text-[11px] text-slate-500 dark:text-slate-400">{p.location}</div>
                        )}
                        {p.comment && (
                          <div className="text-[11px] text-amber-700 dark:text-amber-300 mt-0.5 truncate max-w-[230px]" title={p.comment}>
                            ملاحظة: {p.comment}
                          </div>
                        )}
                      </td>
                      <td className="py-3 px-4">
                        <div className="font-mono-num font-bold text-sky-600 dark:text-sky-400 flex items-center gap-1" dir="ltr">
                          <Phone className="w-3 h-3 shrink-0" />
                          {p.phone || p.umUsername}
                        </div>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400">
                          كلمة الدخول: {p.portalPasswordHint || '0000'}
                        </div>
                      </td>
                      <td className="py-3 px-4 font-mono-num" dir="ltr">
                        <div className="font-semibold text-slate-800 dark:text-slate-200">{p.umUsername}</div>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400 flex items-center gap-1">
                          <Globe className="w-3 h-3" />
                          {p.portalUrl.replace(/^https?:\/\//, '')}
                        </div>
                      </td>
                      <td className="py-3 px-4">
                        <div className="font-semibold text-slate-800 dark:text-slate-200">{p.profile || '—'}</div>
                        {p.rateLimit && (
                          <div className="text-[11px] font-mono-num text-slate-500" dir="ltr">
                            {p.rateLimit}
                          </div>
                        )}
                      </td>
                      <td className="py-3 px-4 font-mono-num" dir="ltr">
                        <div className="font-semibold text-slate-800 dark:text-slate-200">
                          {formatBytes(totalUsed)}
                        </div>
                        {p.transferLimit > 0 && (
                          <div className="text-[11px] text-slate-500">
                            من {formatBytes(p.transferLimit)}
                          </div>
                        )}
                      </td>
                      <td className="py-3 px-4">
                        <span
                          className={`inline-flex items-center px-2 py-0.5 rounded font-semibold text-[11px] ${
                            p.enabled
                              ? 'bg-emerald-100 dark:bg-emerald-950 text-emerald-700 dark:text-emerald-300'
                              : 'bg-rose-100 dark:bg-rose-950 text-rose-700 dark:text-rose-300'
                          }`}
                        >
                          {p.enabled ? 'مفعّل' : 'موقوف'}
                        </span>
                      </td>
                      <td className="py-3 px-4">
                        <div className="flex items-center justify-end gap-1.5">
                          <button
                            type="button"
                            onClick={() => handleCopyInvite(p)}
                            title="نسخ بيانات الدخول للعميل"
                            className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                          >
                            {copiedKey === p.accessKey ? (
                              <Check className="w-3.5 h-3.5 text-emerald-500" />
                            ) : (
                              <Copy className="w-3.5 h-3.5" />
                            )}
                          </button>
                          <a
                            href={buildWhatsAppUrl(
                              p.phone || '',
                              buildExpiryReminderMessage({
                                wispName: cfg.wispName,
                                customerName: p.fullName,
                                packageName: p.profile,
                                endTime: p.endTime,
                                amountEgp: parsePriceEgp(p.price),
                                vodafoneCash: cfg.vodafoneCashNumber,
                                instapay: cfg.instapayHandle,
                              })
                            )}
                            target="_blank"
                            rel="noopener noreferrer"
                            title="إرسال تذكير واتساب بالتجديد"
                            className="p-1.5 rounded-lg border border-emerald-200 dark:border-emerald-800 text-emerald-600 dark:text-emerald-400 hover:bg-emerald-50 dark:hover:bg-emerald-950/40 cursor-pointer"
                          >
                            <MessageCircle className="w-3.5 h-3.5" />
                          </a>
                          <button
                            type="button"
                            onClick={() => handleToggleEnabled(p)}
                            title={p.enabled ? 'إيقاف الدخول' : 'تفعيل الدخول'}
                            className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                          >
                            <Power className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => openEditModal(p)}
                            aria-label={`تعديل ${p.fullName}`}
                            title="تعديل"
                            className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-sky-600 dark:text-sky-400 hover:bg-sky-50 dark:hover:bg-sky-950/40 cursor-pointer"
                          >
                            <Edit3 className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => deletePortalProfile(p.accessKey)}
                            title="حذف"
                            className="p-1.5 rounded-lg border border-rose-200 dark:border-rose-800 text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Add / Edit Customer Portal Modal */}
      {modalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" dir="rtl">
          <div className="w-full max-w-lg max-h-[90vh] flex flex-col rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xl overflow-hidden">
            <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200 dark:border-slate-800">
              <h3 className="text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
                <UserCheck className="w-5 h-5 text-sky-500" />
                {editing ? `تعديل بوابة العميل: ${editing.fullName}` : 'إضافة عميل جديد لبوابة المشتركين'}
              </h3>
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                className="p-1.5 rounded-lg text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSaveProfile} className="p-5 space-y-4 overflow-y-auto">
              {formError && (
                <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-700 dark:text-rose-300">
                  {formError}
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div>
                  <label htmlFor="cp-fullname" className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    اسم العميل بالكامل
                  </label>
                  <input
                    id="cp-fullname"
                    type="text"
                    required
                    value={fFullName}
                    onChange={(e) => setFFullName(e.target.value)}
                    placeholder="مثال: أحمد ناصر محمود"
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label htmlFor="cp-phone" className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    رقم التليفون (للدخول ويُحفظ في اليوزر مانجر)
                  </label>
                  <input
                    id="cp-phone"
                    type="text"
                    dir="ltr"
                    required
                    value={fPhone}
                    onChange={(e) => setFPhone(e.target.value)}
                    placeholder="01012345678"
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono-num text-left"
                  />
                </div>
                <div>
                  <label htmlFor="cp-portal-pass" className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    كلمة مرور دخول التطبيق
                  </label>
                  <input
                    id="cp-portal-pass"
                    type="text"
                    dir="ltr"
                    value={fPortalPassword}
                    onChange={(e) => setFPortalPassword(e.target.value)}
                    placeholder={cfg.defaultFixedPassword || '0000'}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono-num text-left"
                  />
                </div>
                <div>
                  <label htmlFor="cp-location" className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    العنوان / البرج
                  </label>
                  <input
                    id="cp-location"
                    type="text"
                    value={fLocation}
                    onChange={(e) => setFLocation(e.target.value)}
                    placeholder="شارع المحطة - عمارة 5"
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
                  />
                </div>
                <div className="sm:col-span-2">
                  <label htmlFor="cp-comment" className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    ملاحظات العميل (تُكتب مباشرة في اليوزر مانجر بالميكروتيك)
                  </label>
                  <input
                    id="cp-comment"
                    type="text"
                    value={fComment}
                    onChange={(e) => setFComment(e.target.value)}
                    placeholder="مثال: ميعاد الدفع يوم 5 · خط مميز"
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
                  />
                </div>
              </div>

              <div className="rounded-xl border border-sky-500/30 bg-sky-500/5 p-3.5 space-y-3">
                <div className="text-xs font-bold text-sky-700 dark:text-sky-300 flex items-center gap-1.5">
                  <ExternalLink className="w-3.5 h-3.5" />
                  بيانات حساب الميكروتيك (تُدخل تلقائياً في {cfg.customerPortalUrl})
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                      اسم المستخدم باليوزر مانجر
                    </label>
                    <input
                      type="text"
                      dir="ltr"
                      required
                      value={fUmUsername}
                      onChange={(e) => setFUmUsername(e.target.value)}
                      placeholder="ahmed_nasser"
                      className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono-num text-left"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                      باسورد الميكروتيك للمشترك
                    </label>
                    <input
                      type="text"
                      dir="ltr"
                      required
                      value={fUmPassword}
                      onChange={(e) => setFUmPassword(e.target.value)}
                      placeholder="كلمة مرور المشترك في /user"
                      className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono-num text-left"
                    />
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    الباقة
                  </label>
                  <input
                    type="text"
                    value={fProfileName}
                    onChange={(e) => setFProfileName(e.target.value)}
                    placeholder="باقة 20 ميجا"
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    السرعة
                  </label>
                  <input
                    type="text"
                    dir="ltr"
                    value={fRateLimit}
                    onChange={(e) => setFRateLimit(e.target.value)}
                    placeholder="5M/20M"
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs font-mono-num text-left"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    تاريخ الانتهاء
                  </label>
                  <input
                    type="text"
                    dir="ltr"
                    value={fEndTime}
                    onChange={(e) => setFEndTime(e.target.value)}
                    placeholder="2026-12-31"
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs font-mono-num text-left"
                  />
                </div>
              </div>

              <div className="space-y-2">
                <label className="flex items-center gap-2 text-xs font-semibold text-slate-700 dark:text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={fEnabled}
                    onChange={(e) => setFEnabled(e.target.checked)}
                  />
                  السماح لهذا العميل بالدخول إلى بوابة المشتركين
                </label>
                <label className="flex items-center gap-2 text-xs font-semibold text-emerald-700 dark:text-emerald-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={fWriteBackToMikrotik}
                    onChange={(e) => setFWriteBackToMikrotik(e.target.checked)}
                  />
                  حفظ وتثبيت الاسم والهاتف والعنوان والملاحظة مباشرة في اليوزر مانجر بالميكروتيك
                </label>
              </div>

              <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-200 dark:border-slate-800">
                <button
                  type="button"
                  onClick={() => setModalOpen(false)}
                  className="px-4 py-2 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-semibold cursor-pointer"
                >
                  إلغاء
                </button>
                <button
                  type="submit"
                  disabled={savingProfile}
                  className="px-5 py-2 rounded-lg bg-sky-600 hover:bg-sky-700 disabled:opacity-60 text-white text-xs font-semibold cursor-pointer"
                >
                  {savingProfile ? 'جاري الحفظ...' : editing ? 'حفظ التعديلات' : 'إضافة العميل'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
