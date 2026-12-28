import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Calendar,
  Check,
  CloudUpload,
  Copy,
  Download,
  Edit3,
  Eye,
  EyeOff,
  ExternalLink,
  Globe,
  KeyRound,
  Layers,
  MessageCircle,
  Phone,
  Plus,
  Power,
  RefreshCw,
  RotateCcw,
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
import { useWispOps } from '../context/WispOpsContext';
import {
  computePortalAccessKey,
  normalizePortalIdentifier,
  resolveCustomerPortalPassword,
  sanitizePortalUrl,
} from '../lib/customerPortal';
import {
  extractPackagesFromPortalProfiles,
  mergeMikrotikProfilesIntoCatalog,
  resolveVisiblePortalPassword,
} from '../lib/portalCatalogAndPassword';
import { createDemoUserManSnapshot } from '../data/mikrotikDemo';
import {
  pullUserManagerSnapshot,
  pushSubscribersToMikrotikUserManager,
} from '../lib/usermanSync';
import {
  evaluatePackageExpiry,
  formatMikrotikValidityArabic,
  pickEffectiveValidity,
} from '../lib/packageExpiry';
import { buildExpiryReminderMessage, buildWhatsAppUrl } from '../lib/whatsappTemplates';
import { parsePriceEgp } from '../lib/wispBilling';
import type {
  PortalConfig,
  PortalPackageOption,
  PortalPasswordMode,
  PortalProfile,
} from '../types/netwatch';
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
    portalPackages,
    portalCatalogCloudSynced,
    portalProfiles,
    cloudPortalSyncedCount,
    lastCloudSyncError,
    duplicatePortalCount,
    savePortalConfig,
    savePortalPackages,
    savePortalProfile,
    resetCustomerPortalPassword,
    cleanupDuplicatePortalProfiles,
    deletePortalProfile,
    pushAllLocalToFirebase,
  } = useNetWatch();
  const { renewalRequests } = useWispOps();

  const latestApprovedRenewalByKey = useMemo(() => {
    const map = new Map<string, string>();
    for (const r of renewalRequests) {
      if (r.status !== 'approved') continue;
      const ts = r.reviewedAt || r.createdAt;
      if (!ts) continue;
      const keys = [r.accessKey, (r.umUsername || '').trim().toLowerCase()].filter(Boolean);
      for (const k of keys) {
        const prev = map.get(k);
        if (!prev || ts > prev) {
          map.set(k, ts);
        }
      }
    }
    return map;
  }, [renewalRequests]);

  // Config form state
  const [cfg, setCfg] = useState<PortalConfig>(portalConfig);
  const [savingCfg, setSavingCfg] = useState(false);
  const [cleaningDups, setCleaningDups] = useState(false);
  const [pushingAll, setPushingAll] = useState(false);
  const [pushingCloud, setPushingCloud] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [revealedPassKeys, setRevealedPassKeys] = useState<Record<string, boolean>>({});
  const [resettingKey, setResettingKey] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  useEffect(() => {
    const syncClock = () => setNowMs(Date.now());
    const id = window.setInterval(syncClock, 60_000);
    window.addEventListener('focus', syncClock);
    return () => {
      window.clearInterval(id);
      window.removeEventListener('focus', syncClock);
    };
  }, []);

  // Package Catalog state
  const [catalogDraft, setCatalogDraft] = useState<PortalPackageOption[]>(portalPackages);
  const [savingCatalog, setSavingCatalog] = useState(false);
  const [importingCatalog, setImportingCatalog] = useState(false);
  const [pkgModalOpen, setPkgModalOpen] = useState(false);
  const [editingPkgId, setEditingPkgId] = useState<string | null>(null);
  const [pkgDisplayName, setPkgDisplayName] = useState('');
  const [pkgProfileName, setPkgProfileName] = useState('');
  const [pkgPriceEgp, setPkgPriceEgp] = useState('200');
  const [pkgSpeedLabel, setPkgSpeedLabel] = useState('');
  const [pkgQuotaLabel, setPkgQuotaLabel] = useState('');
  const [pkgValidityLabel, setPkgValidityLabel] = useState('30 يوم');
  const [pkgDescription, setPkgDescription] = useState('');
  const [pkgEnabled, setPkgEnabled] = useState(true);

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

  useEffect(() => {
    setCatalogDraft(portalPackages);
  }, [portalPackages]);

  const showToast = (msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast(null), 5000);
  };

  const openAddPkgModal = () => {
    setEditingPkgId(null);
    setPkgDisplayName('');
    setPkgProfileName('');
    setPkgPriceEgp('200');
    setPkgSpeedLabel('');
    setPkgQuotaLabel('');
    setPkgValidityLabel('30 يوم');
    setPkgDescription('');
    setPkgEnabled(true);
    setPkgModalOpen(true);
  };

  const openEditPkgModal = (pkg: PortalPackageOption) => {
    setEditingPkgId(pkg.id);
    setPkgDisplayName(pkg.displayName);
    setPkgProfileName(pkg.profileName);
    setPkgPriceEgp(String(pkg.priceEgp));
    setPkgSpeedLabel(pkg.speedLabel || '');
    setPkgQuotaLabel(pkg.quotaLabel || '');
    setPkgValidityLabel(pkg.validityLabel || '');
    setPkgDescription(pkg.description || '');
    setPkgEnabled(pkg.enabled);
    setPkgModalOpen(true);
  };

  const handleSavePkgModal = async (e: React.FormEvent) => {
    e.preventDefault();
    const profName = pkgProfileName.trim() || pkgDisplayName.trim();
    const dispName = pkgDisplayName.trim() || profName;
    if (!profName) return;

    const newItem: PortalPackageOption = {
      id: editingPkgId || `pkg_${Date.now().toString(36)}`,
      profileName: profName,
      displayName: dispName,
      priceEgp: Math.max(0, Math.round(Number(pkgPriceEgp) || 0)),
      speedLabel: pkgSpeedLabel.trim(),
      quotaLabel: pkgQuotaLabel.trim(),
      validityLabel: pkgValidityLabel.trim(),
      description: pkgDescription.trim() || undefined,
      enabled: pkgEnabled,
      sortOrder: editingPkgId
        ? catalogDraft.find((x) => x.id === editingPkgId)?.sortOrder ?? catalogDraft.length
        : catalogDraft.length,
    };

    const nextList = editingPkgId
      ? catalogDraft.map((item) => (item.id === editingPkgId ? newItem : item))
      : [...catalogDraft, newItem];

    setCatalogDraft(nextList);
    setPkgModalOpen(false);
    setSavingCatalog(true);
    try {
      const res = await savePortalPackages(nextList);
      showToast(
        res.cloudSynced
          ? `تم حفظ ونشر باقة «${dispName}» في كتالوج بوابة العملاء بنجاح.`
          : res.cloudError || `تم حفظ باقة «${dispName}» محلياً بنجاح.`
      );
    } finally {
      setSavingCatalog(false);
    }
  };

  const handleTogglePkgEnabled = async (pkgId: string) => {
    const nextList = catalogDraft.map((item) =>
      item.id === pkgId ? { ...item, enabled: !item.enabled } : item
    );
    setCatalogDraft(nextList);
    const res = await savePortalPackages(nextList);
    showToast(
      res.cloudSynced
        ? 'تم تحديث ظهور الباقة في بوابة العملاء سحابياً.'
        : res.cloudError
          ? `تم التحديث محلياً فقط — تعذر النشر في Firebase: ${res.cloudError}`
          : 'تم تحديث ظهور الباقة محلياً.'
    );
  };

  const handleDeletePkg = async (pkgId: string) => {
    const nextList = catalogDraft.filter((item) => item.id !== pkgId);
    setCatalogDraft(nextList);
    const res = await savePortalPackages(nextList);
    showToast(
      res.cloudSynced
        ? 'تم حذف الباقة وتحديث بوابة العملاء سحابياً.'
        : res.cloudError
          ? `تم الحذف محلياً فقط — تعذر التحديث في Firebase: ${res.cloudError}`
          : 'تم حذف الباقة من الكتالوج.'
    );
  };

  const handlePublishCatalogNow = async () => {
    setSavingCatalog(true);
    try {
      const res = await savePortalPackages(catalogDraft);
      showToast(
        res.cloudSynced
          ? `تم نشر كتالوج الباقات (${catalogDraft.length} باقة) في Firebase بنجاح — يظهر الآن للعملاء.`
          : res.cloudError || 'تعذر نشر الباقات في Firebase — تأكد من الاتصال بالإنترنت.'
      );
    } finally {
      setSavingCatalog(false);
    }
  };

  const handleExtractPackagesFromProfiles = async () => {
    const { packages: extracted, added } = extractPackagesFromPortalProfiles(
      portalProfiles,
      catalogDraft
    );
    if (added === 0 && extracted.length === 0) {
      showToast('لم يتم العثور على أسماء باقات في ملفات المشتركين الحالية.');
      return;
    }
    setCatalogDraft(extracted);
    setSavingCatalog(true);
    try {
      const res = await savePortalPackages(extracted);
      showToast(
        res.cloudSynced
          ? `تم استخراج ${added} باقة من المشتركين ونشر الكتالوج (${extracted.length} باقة) في Firebase — يمكنك الآن تعديل أسعارها.`
          : res.cloudError
            ? `تم استخراج ${added} باقة محلياً لكن تعذر النشر في Firebase: ${res.cloudError}`
            : `تم استخراج ${added} باقة محلياً بنجاح.`
      );
    } finally {
      setSavingCatalog(false);
    }
  };

  const handleImportPackagesFromUserMan = async () => {
    setImportingCatalog(true);
    try {
      let umProfiles = mode === 'demo' ? createDemoUserManSnapshot().profiles : [];
      if (mode !== 'demo') {
        const pull = await pullUserManagerSnapshot(adminVault, cfg, { timeoutMs: 14_000 });
        if (!pull.ok || !pull.snapshot) {
          showToast(pull.error || 'تعذر الاتصال باليوزر مانجر لسحب الباقات — يمكنك استخراجها من المشتركين أو إضافتها يدوياً.');
          return;
        }
        umProfiles = pull.snapshot.profiles;
      }
      if (umProfiles.length === 0) {
        showToast('لم يتم العثور على باقات داخل اليوزر مانجر.');
        return;
      }
      const { packages: merged, added } = mergeMikrotikProfilesIntoCatalog(umProfiles, catalogDraft);
      setCatalogDraft(merged);
      const res = await savePortalPackages(merged);
      showToast(
        res.cloudSynced
          ? `تم استيراد ومزامنة ${merged.length} باقة (${added} جديدة) من اليوزر مانجر ونشرها للعملاء في Firebase.`
          : res.cloudError
            ? `تم استيراد ${merged.length} باقة محلياً فقط — تعذر النشر في Firebase: ${res.cloudError}`
            : `تم استيراد ${merged.length} باقة (${added} جديدة) من اليوزر مانجر.`
      );
    } finally {
      setImportingCatalog(false);
    }
  };

  const handleResetCustomerPassword = async (p: PortalProfile) => {
    setResettingKey(p.accessKey);
    try {
      const res = await resetCustomerPortalPassword(p);
      showToast(res.message);
    } finally {
      setResettingKey(null);
    }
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
    setFPortalPassword(resolveVisiblePortalPassword(p, cfg).password);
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
      status: fEnabled
        ? editing?.status === 'expired'
          ? 'expired'
          : editing?.status === 'disabled' && editing?.customerPaused
            ? 'disabled'
            : 'active'
        : 'disabled',
      online: editing?.online ?? false,
      framedIp: editing?.framedIp,
      lat: editing?.lat,
      lng: editing?.lng,
      portalPassword: resolvedPass,
      portalPasswordHint: hint,
      enabled: fEnabled,
      customerPaused: Boolean(editing?.customerPaused && (fEnabled ? editing?.status === 'disabled' : true)),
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
    const passText = resolveVisiblePortalPassword(p, cfg).password;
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

      {/* Package Catalog Manager (Visible in Customer Portal Renewal Tab) */}
      <div
        data-testid="admin-package-catalog"
        className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 dark:border-slate-800 pb-3">
          <div>
            <h2 className="text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
              <Layers className="w-4 h-4 text-emerald-500" />
              كتالوج الباقات المتاحة للعملاء ({catalogDraft.length})
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              تُستورد الباقات تلقائياً عند مزامنة اليوزر مانجر مع الحفاظ على أسعارك وتعديلاتك اليدوية، وتظهر فوراً في تبويب «الباقات والتجديد» للعميل.
            </p>
            <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[11px]">
              {portalCatalogCloudSynced ? (
                <span className="text-emerald-600 dark:text-emerald-400 font-semibold">
                  ✓ منشور سحابياً في Firebase · يظهر الآن على هواتف العملاء
                </span>
              ) : (
                <span className="text-amber-600 dark:text-amber-400 font-semibold">
                  ! لم يُنشر في Firebase بعد — اضغط «نشر في Firebase» لإظهار الباقات للعملاء
                </span>
              )}
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {!portalCatalogCloudSynced && catalogDraft.length > 0 && (
              <button
                type="button"
                data-testid="publish-catalog-cloud-btn"
                disabled={savingCatalog || importingCatalog}
                onClick={handlePublishCatalogNow}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 hover:bg-amber-100 dark:hover:bg-amber-900/50 disabled:opacity-50 text-xs font-semibold cursor-pointer"
              >
                <CloudUpload className="w-3.5 h-3.5" />
                {savingCatalog ? 'جاري النشر...' : 'نشر في Firebase'}
              </button>
            )}
            <button
              type="button"
              data-testid="import-userman-packages-btn"
              disabled={importingCatalog || savingCatalog}
              onClick={handleImportPackagesFromUserMan}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-sky-300 dark:border-sky-700 bg-sky-50 dark:bg-sky-950/40 text-sky-700 dark:text-sky-300 hover:bg-sky-100 dark:hover:bg-sky-900/50 disabled:opacity-50 text-xs font-semibold cursor-pointer"
            >
              <Download className={`w-3.5 h-3.5 ${importingCatalog ? 'animate-bounce' : ''}`} />
              {importingCatalog ? 'جاري الاستيراد...' : 'استيراد الباقات من اليوزر مانجر'}
            </button>
            <button
              type="button"
              data-testid="add-catalog-package-btn"
              onClick={openAddPkgModal}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              إضافة باقة
            </button>
          </div>
        </div>

        {catalogDraft.length === 0 ? (
          <div className="rounded-xl border border-dashed border-slate-300 dark:border-slate-700 p-6 text-center space-y-3">
            <div className="space-y-1">
              <p className="text-xs font-semibold text-slate-700 dark:text-slate-200">
                لم تتم إضافة باقات في كتالوج العملاء بعد
              </p>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                اضغط «استيراد الباقات من اليوزر مانجر» لسحب باقاتك تلقائياً ثم اضبط أسعارها، أو أضف باقة يدوياً.
              </p>
            </div>
            {portalProfiles.length > 0 && (
              <button
                type="button"
                data-testid="extract-packages-from-profiles-btn"
                disabled={savingCatalog}
                onClick={handleExtractPackagesFromProfiles}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-emerald-300 dark:border-emerald-700 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-100 dark:hover:bg-emerald-900/50 disabled:opacity-50 text-xs font-semibold cursor-pointer"
              >
                <Layers className="w-3.5 h-3.5" />
                استخراج الباقات تلقائياً من المشتركين الحاليين ({portalProfiles.length})
              </button>
            )}
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
            {catalogDraft.map((pkg) => (
              <div
                key={pkg.id}
                className={`rounded-xl border p-3.5 flex flex-col justify-between gap-3 transition-colors ${
                  pkg.enabled
                    ? 'border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60'
                    : 'border-slate-200/70 dark:border-slate-800/70 bg-slate-100/50 dark:bg-slate-950/30 opacity-70'
                }`}
              >
                <div className="space-y-1.5">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="font-bold text-sm text-slate-900 dark:text-white truncate">
                        {pkg.displayName}
                      </div>
                      <div className="text-[11px] font-mono-num text-slate-500 dark:text-slate-400 truncate" dir="ltr">
                        Profile: {pkg.profileName}
                      </div>
                    </div>
                    <div className="text-left shrink-0">
                      <span className="text-base font-bold font-mono-num text-emerald-600 dark:text-emerald-400">
                        {pkg.priceEgp}
                      </span>
                      <span className="text-[11px] text-slate-500 mr-0.5">ج.م</span>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-600 dark:text-slate-300">
                    {pkg.speedLabel && <span className="font-mono-num" dir="ltr">⚡ {pkg.speedLabel}</span>}
                    {pkg.quotaLabel && <span>📦 {pkg.quotaLabel}</span>}
                    {pkg.validityLabel && <span>⏱ {pkg.validityLabel}</span>}
                  </div>
                  {pkg.description && (
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 line-clamp-2">
                      {pkg.description}
                    </p>
                  )}
                </div>

                <div className="flex items-center justify-between pt-2 border-t border-slate-200 dark:border-slate-800">
                  <button
                    type="button"
                    onClick={() => handleTogglePkgEnabled(pkg.id)}
                    className={`px-2.5 py-1 rounded text-[11px] font-semibold cursor-pointer ${
                      pkg.enabled
                        ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                        : 'bg-slate-200 dark:bg-slate-800 text-slate-600 dark:text-slate-400'
                    }`}
                  >
                    {pkg.enabled ? 'ظاهرة للعملاء' : 'مخفية'}
                  </button>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => openEditPkgModal(pkg)}
                      title="تعديل الباقة"
                      className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-sky-600 dark:text-sky-400 hover:bg-sky-50 dark:hover:bg-sky-950/40 cursor-pointer"
                    >
                      <Edit3 className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDeletePkg(pkg.id)}
                      title="حذف الباقة"
                      className="p-1.5 rounded-lg border border-rose-200 dark:border-rose-800 text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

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
                  const visiblePass = resolveVisiblePortalPassword(p, cfg);
                  const isPassShown = Boolean(revealedPassKeys[p.accessKey]);
                  const catalogPkg = portalPackages.find(
                    (pkg) =>
                      pkg.profileName.trim().toLowerCase() ===
                      (p.profile || '').trim().toLowerCase()
                  );
                  const effectiveValidity = pickEffectiveValidity(
                    p.validity,
                    catalogPkg?.validityLabel,
                    p.uptimeLimit
                  );
                  const validityArabic = formatMikrotikValidityArabic(effectiveValidity);
                  const latestRenewedAt =
                    latestApprovedRenewalByKey.get(p.accessKey) ||
                    latestApprovedRenewalByKey.get((p.umUsername || '').trim().toLowerCase());
                  const exp = evaluatePackageExpiry({
                    endTime: p.endTime,
                    validity: effectiveValidity,
                    renewedAt: latestRenewedAt,
                    nowMs,
                  });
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
                        <div className="mt-1 flex items-center gap-1.5 text-[11px] text-slate-600 dark:text-slate-300">
                          <span className="text-slate-500 dark:text-slate-400">كلمة المرور:</span>
                          <span
                            dir="ltr"
                            className="font-mono-num font-bold px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-800 dark:text-slate-100"
                          >
                            {isPassShown ? visiblePass.password : '••••••'}
                          </span>
                          <button
                            type="button"
                            onClick={() =>
                              setRevealedPassKeys((prev) => ({
                                ...prev,
                                [p.accessKey]: !prev[p.accessKey],
                              }))
                            }
                            title={isPassShown ? 'إخفاء كلمة المرور' : 'إظهار كلمة المرور'}
                            className="p-0.5 text-slate-400 hover:text-sky-600 dark:hover:text-sky-400 cursor-pointer"
                          >
                            {isPassShown ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                          </button>
                          {visiblePass.isCustom && (
                            <span className="text-[10px] font-semibold text-violet-600 dark:text-violet-400">
                              (مخصصة)
                            </span>
                          )}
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
                        {exp.status !== 'unknown' ? (
                          <div
                            className={`mt-1 inline-flex flex-wrap items-center gap-1 text-[11px] font-semibold ${
                              exp.tone === 'emerald'
                                ? 'text-emerald-700 dark:text-emerald-400'
                                : exp.tone === 'amber'
                                  ? 'text-amber-700 dark:text-amber-400'
                                  : exp.tone === 'rose'
                                    ? 'text-rose-700 dark:text-rose-400'
                                    : 'text-sky-700 dark:text-sky-400'
                            }`}
                          >
                            <Calendar className="w-3 h-3 shrink-0" />
                            <span>{exp.headline}</span>
                            {exp.status !== 'unlimited' && (
                              <>
                                <span className="text-slate-400 font-normal">·</span>
                                <span className="font-mono-num" dir="ltr">
                                  {exp.formattedDate}
                                </span>
                              </>
                            )}
                          </div>
                        ) : validityArabic ? (
                          <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                            مدة الباقة: {validityArabic}
                          </div>
                        ) : null}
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
                          <button
                            type="button"
                            disabled={resettingKey === p.accessKey}
                            onClick={() => handleResetCustomerPassword(p)}
                            data-testid={`reset-pass-${p.umUsername}`}
                            title="إعادة تعيين كلمة مرور التطبيق للافتراضي"
                            className="p-1.5 rounded-lg border border-amber-200 dark:border-amber-800 text-amber-600 dark:text-amber-400 hover:bg-amber-50 dark:hover:bg-amber-950/40 disabled:opacity-50 cursor-pointer"
                          >
                            <RotateCcw
                              className={`w-3.5 h-3.5 ${resettingKey === p.accessKey ? 'animate-spin' : ''}`}
                            />
                          </button>
                          {p.phone && p.phone.trim() ? (
                            <a
                              href={buildWhatsAppUrl(
                                p.phone.trim(),
                                buildExpiryReminderMessage({
                                  wispName: cfg.wispName,
                                  customerName: p.fullName,
                                  packageName: catalogPkg?.displayName || p.profile,
                                  endTime:
                                    exp.status !== 'unknown' && exp.status !== 'unlimited'
                                      ? exp.formattedDate
                                      : p.endTime,
                                  amountEgp: parsePriceEgp(p.price) || catalogPkg?.priceEgp || 0,
                                  vodafoneCash: cfg.vodafoneCashNumber,
                                  instapay: cfg.instapayHandle,
                                })
                              )}
                              target="_blank"
                              rel="noopener noreferrer"
                              title="إرسال تذكير واتساب بالتجديد"
                              aria-label={`إرسال تذكير واتساب لـ ${p.fullName}`}
                              className="p-1.5 rounded-lg border border-emerald-200 dark:border-emerald-800 text-emerald-600 dark:text-emerald-400 hover:bg-emerald-50 dark:hover:bg-emerald-950/40 cursor-pointer"
                            >
                              <MessageCircle className="w-3.5 h-3.5" />
                            </a>
                          ) : (
                            <button
                              type="button"
                              disabled
                              title="لا يوجد رقم هاتف مسجل للعميل"
                              aria-label="لا يوجد رقم هاتف مسجل للعميل"
                              className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-800 text-slate-400 dark:text-slate-600 opacity-50 cursor-not-allowed"
                            >
                              <MessageCircle className="w-3.5 h-3.5" />
                            </button>
                          )}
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

      {/* Add / Edit Catalog Package Modal */}
      {pkgModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" dir="rtl">
          <div className="w-full max-w-md max-h-[90vh] flex flex-col rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xl overflow-hidden">
            <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200 dark:border-slate-800">
              <h3 className="text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
                <Layers className="w-5 h-5 text-emerald-500" />
                {editingPkgId ? 'تعديل باقة في الكتالوج' : 'إضافة باقة جديدة للعملاء'}
              </h3>
              <button
                type="button"
                onClick={() => setPkgModalOpen(false)}
                className="p-1.5 rounded-lg text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleSavePkgModal} className="p-5 space-y-3.5 overflow-y-auto">
              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  الاسم المعروض للعميل *
                </label>
                <input
                  required
                  value={pkgDisplayName}
                  onChange={(e) => setPkgDisplayName(e.target.value)}
                  placeholder="مثال: باقة البيت 20 ميجا"
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
                />
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    اسم الباقة باليوزر مانجر *
                  </label>
                  <input
                    required
                    dir="ltr"
                    value={pkgProfileName}
                    onChange={(e) => setPkgProfileName(e.target.value)}
                    placeholder="20M-Monthly"
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono-num text-left"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    السعر (ج.م) *
                  </label>
                  <input
                    required
                    type="number"
                    min="0"
                    dir="ltr"
                    value={pkgPriceEgp}
                    onChange={(e) => setPkgPriceEgp(e.target.value)}
                    placeholder="220"
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono-num text-left"
                  />
                </div>
              </div>
              <div className="grid grid-cols-3 gap-2.5">
                <div>
                  <label className="block text-[11px] font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    السرعة
                  </label>
                  <input
                    dir="ltr"
                    value={pkgSpeedLabel}
                    onChange={(e) => setPkgSpeedLabel(e.target.value)}
                    placeholder="20M / 5M"
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-2 text-xs font-mono-num text-left"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    الحصة (جيجا)
                  </label>
                  <input
                    value={pkgQuotaLabel}
                    onChange={(e) => setPkgQuotaLabel(e.target.value)}
                    placeholder="150 جيجا"
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-2 text-xs"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    المدة
                  </label>
                  <input
                    value={pkgValidityLabel}
                    onChange={(e) => setPkgValidityLabel(e.target.value)}
                    placeholder="30 يوم"
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-2 text-xs"
                  />
                </div>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  وصف مختصر (اختياري)
                </label>
                <input
                  value={pkgDescription}
                  onChange={(e) => setPkgDescription(e.target.value)}
                  placeholder="مناسبة للعائلات والبث عالي الدقة"
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs"
                />
              </div>
              <label className="flex items-center gap-2 text-xs font-semibold text-slate-700 dark:text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={pkgEnabled}
                  onChange={(e) => setPkgEnabled(e.target.checked)}
                />
                إظهار هذه الباقة للعملاء في صفحة التجديد
              </label>
              <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-200 dark:border-slate-800">
                <button
                  type="button"
                  onClick={() => setPkgModalOpen(false)}
                  className="px-4 py-2 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-semibold cursor-pointer"
                >
                  إلغاء
                </button>
                <button
                  type="submit"
                  className="px-5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold cursor-pointer"
                >
                  حفظ ونشر الباقة
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
