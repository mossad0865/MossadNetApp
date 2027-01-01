import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  Copy,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  MessageCircle,
  Package,
  PauseCircle,
  PlayCircle,
  Plus,
  PowerOff,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  Server,
  Trash2,
  UserPlus,
  Wifi,
  WifiOff,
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
import { evaluatePackageExpiry } from '../lib/packageExpiry';
import { PAYMENT_METHOD_LABELS, type PaymentMethod, type PortalProfile } from '../types/netwatch';
import { formatBytes } from '../utils/metrics';

type CustomerFilter = 'all' | 'online' | 'expiring' | 'expired' | 'disabled';
type ModalTab = 'details' | 'actions';

function formatWhatsAppPhone(phone?: string): string | null {
  const digits = (phone || '').replace(/[^0-9]/g, '');
  if (!digits) return null;
  if (digits.startsWith('20') && digits.length >= 12) return digits;
  if (digits.startsWith('0') && digits.length === 11) return `2${digits}`;
  if (digits.length >= 10) return digits;
  return null;
}

export const CustomerPortalAdminPage: React.FC = () => {
  const {
    mode,
    isAdmin,
    userPermissions,
    portalConfig,
    portalPackages,
    portalProfiles,
    agentHeartbeat,
    autoSyncStatus,
    runAutoSyncNow,
    savePortalProfile,
    deletePortalProfile,
    resetCustomerPortalPassword,
    requestSubscriberRefresh,
    dispatchCommand,
  } = useNetWatch();

  const { renewalRequests, executeAdminCustomerPackageOrder } = useWispOps();

  const canControl = isAdmin || userPermissions.canControlMikrotik;
  const canRenew = isAdmin && userPermissions.canApproveRenewals;

  // Directory filters & search
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<CustomerFilter>('all');
  const [syncingOpenWrt, setSyncingOpenWrt] = useState(false);
  const [toast, setToast] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  // Selected customer modal state (tracked by accessKey so live Firestore updates reflect instantly)
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [modalTab, setModalTab] = useState<ModalTab>('details');

  // Tab 1: Edit basic info state
  const [editName, setEditName] = useState('');
  const [editPhone, setEditPhone] = useState('');
  const [editUmUser, setEditUmUser] = useState('');
  const [editLocation, setEditLocation] = useState('');
  const [editComment, setEditComment] = useState('');
  const [savingInfo, setSavingInfo] = useState(false);
  const [refreshingOne, setRefreshingOne] = useState(false);
  const [copiedLogin, setCopiedLogin] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  // Tab 2: Package Order (Renew / Upgrade / Change) state
  const [targetPackage, setTargetPackage] = useState('');
  const [customPackageName, setCustomPackageName] = useState('');
  const [orderAmount, setOrderAmount] = useState('');
  const [orderPaymentMethod, setOrderPaymentMethod] = useState<PaymentMethod>('cash');
  const [orderNote, setOrderNote] = useState('');
  const [recordInvoice, setRecordInvoice] = useState(true);
  const [executingOrder, setExecutingOrder] = useState(false);
  const [activeOrderId, setActiveOrderId] = useState<string | null>(null);
  const [orderFeedback, setOrderFeedback] = useState<{ kind: 'ok' | 'err' | 'info'; text: string } | null>(
    null
  );

  // Tab 2: Password reset & account control state
  const [showPortalPass, setShowPortalPass] = useState(false);
  const [customPassword, setCustomPassword] = useState('');
  const [resettingPass, setResettingPass] = useState(false);
  const [controllingAccount, setControllingAccount] = useState(false);

  // Add Subscriber Modal state
  const [addOpen, setAddOpen] = useState(false);
  const [addName, setAddName] = useState('');
  const [addPhone, setAddPhone] = useState('');
  const [addUmUser, setAddUmUser] = useState('');
  const [addUmPass, setAddUmPass] = useState('');
  const [addProfile, setAddProfile] = useState('');
  const [addLocation, setAddLocation] = useState('');
  const [addPortalPass, setAddPortalPass] = useState('');
  const [addingCustomer, setAddingCustomer] = useState(false);

  const showToast = (kind: 'ok' | 'err', text: string) => {
    setToast({ kind, text });
    window.setTimeout(() => setToast(null), 5000);
  };

  const openWrtOnline = useMemo(() => {
    if (mode === 'demo') return true;
    if (!agentHeartbeat?.lastHeartbeat) return false;
    const ms = Date.parse(agentHeartbeat.lastHeartbeat);
    return Number.isFinite(ms) && Date.now() - ms < 120_000;
  }, [mode, agentHeartbeat]);

  // All selectable packages (catalog + any unique profile names already assigned to subscribers)
  const selectablePackages = useMemo(() => {
    const map = new Map<
      string,
      { profileName: string; displayName: string; priceEgp: number; speedLabel: string; validityLabel: string }
    >();
    for (const pkg of portalPackages) {
      const key = pkg.profileName.trim().toLowerCase();
      if (!key) continue;
      map.set(key, {
        profileName: pkg.profileName.trim(),
        displayName: pkg.displayName.trim() || pkg.profileName.trim(),
        priceEgp: pkg.priceEgp,
        speedLabel: pkg.speedLabel,
        validityLabel: pkg.validityLabel,
      });
    }
    for (const p of portalProfiles) {
      const prof = (p.profile || '').trim();
      const key = prof.toLowerCase();
      if (!key || map.has(key)) continue;
      const numericPrice = Number(String(p.price || '').replace(/[^0-9.]/g, '')) || 0;
      map.set(key, {
        profileName: prof,
        displayName: prof,
        priceEgp: numericPrice,
        speedLabel: p.rateLimit || '',
        validityLabel: p.validity || '30 يوم',
      });
    }
    return Array.from(map.values());
  }, [portalPackages, portalProfiles]);

  // Enrich each subscriber once with evaluated expiry info
  const enrichedProfiles = useMemo(() => {
    const nowMs = Date.now();
    return portalProfiles.map((p) => {
      const expiry = evaluatePackageExpiry({
        endTime: p.endTime,
        validity: p.validity,
        nowMs,
      });
      const totalUsed = (p.downloadUsed || 0) + (p.uploadUsed || 0);
      const usagePct =
        p.transferLimit > 0 ? Math.min(100, Math.round((totalUsed / p.transferLimit) * 100)) : 0;
      const isDisabled = !p.enabled || p.status === 'disabled';
      const isExpired = !isDisabled && (p.status === 'expired' || expiry.status === 'expired');
      const isExpiringSoon =
        !isDisabled &&
        !isExpired &&
        (expiry.status === 'expiring_soon' || expiry.status === 'expires_today');
      return {
        profile: p,
        expiry,
        totalUsed,
        usagePct,
        isDisabled,
        isExpired,
        isExpiringSoon,
      };
    });
  }, [portalProfiles]);

  // Compact summary metrics
  const stats = useMemo(() => {
    let online = 0;
    let expiring = 0;
    let expired = 0;
    let disabled = 0;
    for (const item of enrichedProfiles) {
      if (item.profile.online && !item.isDisabled) online++;
      if (item.isDisabled) disabled++;
      else if (item.isExpired) expired++;
      else if (item.isExpiringSoon) expiring++;
    }
    return {
      total: enrichedProfiles.length,
      online,
      expiring,
      expired,
      disabled,
    };
  }, [enrichedProfiles]);

  const filteredList = useMemo(() => {
    const q = search.trim().toLowerCase();
    return enrichedProfiles.filter((item) => {
      if (filter === 'online' && (!item.profile.online || item.isDisabled)) return false;
      if (filter === 'expiring' && !item.isExpiringSoon) return false;
      if (filter === 'expired' && !item.isExpired) return false;
      if (filter === 'disabled' && !item.isDisabled) return false;
      if (!q) return true;
      const p = item.profile;
      return (
        p.fullName.toLowerCase().includes(q) ||
        p.phone.toLowerCase().includes(q) ||
        p.umUsername.toLowerCase().includes(q) ||
        (p.profile || '').toLowerCase().includes(q) ||
        (p.location || '').toLowerCase().includes(q)
      );
    });
  }, [enrichedProfiles, search, filter]);

  const selectedItem = useMemo(
    () => (selectedKey ? enrichedProfiles.find((x) => x.profile.accessKey === selectedKey) || null : null),
    [enrichedProfiles, selectedKey]
  );

  // Track live renewal order status for the open customer
  const liveCustomerOrder = useMemo(() => {
    if (!selectedItem) return null;
    if (activeOrderId) {
      const byId = renewalRequests.find((r) => r.id === activeOrderId);
      if (byId) return byId;
    }
    return (
      renewalRequests.find(
        (r) =>
          r.accessKey === selectedItem.profile.accessKey ||
          (r.umUsername &&
            r.umUsername.toLowerCase() === selectedItem.profile.umUsername.toLowerCase())
      ) || null
    );
  }, [selectedItem, activeOrderId, renewalRequests]);

  // Populate modal inputs whenever opening a different customer
  const openCustomerModal = (profile: PortalProfile, initialTab: ModalTab = 'details') => {
    setSelectedKey(profile.accessKey);
    setModalTab(initialTab);
    setEditName(profile.fullName);
    setEditPhone(profile.phone || '');
    setEditUmUser(profile.umUsername || '');
    setEditLocation(profile.location || '');
    setEditComment(profile.comment || '');
    setConfirmDelete(false);
    setShowPortalPass(false);
    setCustomPassword('');
    setOrderFeedback(null);
    setActiveOrderId(null);
    setOrderNote('');
    setRecordInvoice(true);
    setOrderPaymentMethod('cash');

    const currentProf = (profile.profile || '').trim();
    const matchedPkg = selectablePackages.find(
      (pkg) => pkg.profileName.toLowerCase() === currentProf.toLowerCase()
    );
    if (matchedPkg) {
      setTargetPackage(matchedPkg.profileName);
      setCustomPackageName('');
      setOrderAmount(matchedPkg.priceEgp > 0 ? String(matchedPkg.priceEgp) : '');
    } else if (currentProf) {
      setTargetPackage(currentProf);
      setCustomPackageName('');
      const numericPrice = Number(String(profile.price || '').replace(/[^0-9.]/g, '')) || 0;
      setOrderAmount(numericPrice > 0 ? String(numericPrice) : '');
    } else if (selectablePackages.length > 0) {
      setTargetPackage(selectablePackages[0].profileName);
      setCustomPackageName('');
      setOrderAmount(
        selectablePackages[0].priceEgp > 0 ? String(selectablePackages[0].priceEgp) : ''
      );
    } else {
      setTargetPackage('__custom__');
      setCustomPackageName('');
      setOrderAmount('');
    }
  };

  // Close modal with Escape key
  useEffect(() => {
    if (!selectedKey && !addOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setSelectedKey(null);
        setAddOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [selectedKey, addOpen]);

  const handleSyncViaOpenWrt = async () => {
    setSyncingOpenWrt(true);
    try {
      const res = await runAutoSyncNow({ silent: false });
      showToast(res.ok ? 'ok' : 'err', res.message);
    } finally {
      setSyncingOpenWrt(false);
    }
  };

  const handleSaveBasicInfo = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedItem) return;
    const p = selectedItem.profile;
    const cleanName = editName.trim() || p.umUsername;
    const cleanPhone = editPhone.trim();
    const cleanUser = editUmUser.trim() || p.umUsername;
    const loginId = normalizePortalIdentifier(cleanPhone || cleanUser);
    if (!loginId) {
      showToast('err', 'يرجى إدخال رقم هاتف أو اسم مستخدم صالح.');
      return;
    }

    // Keep customer's existing portal password when updating basic info
    const currentPass =
      p.portalPassword || resolveCustomerPortalPassword(cleanUser, portalConfig).password;
    const nextKey = computePortalAccessKey(loginId, currentPass);

    setSavingInfo(true);
    try {
      const updated: PortalProfile = {
        ...p,
        accessKey: nextKey,
        fullName: cleanName,
        phone: cleanPhone,
        umUsername: cleanUser,
        location: editLocation.trim() || undefined,
        comment: editComment.trim() || undefined,
        lastSyncedAt: new Date().toISOString(),
      };
      const res = await savePortalProfile(updated, p.accessKey);
      setSelectedKey(nextKey);
      if (mode !== 'demo' && !res.cloudSynced && res.cloudError) {
        showToast('err', `تم الحفظ محلياً لكن تعذر الرفع السحابي: ${res.cloudError}`);
      } else {
        showToast('ok', `تم تحديث بيانات العميل "${cleanName}" بنجاح.`);
      }
    } finally {
      setSavingInfo(false);
    }
  };

  const handleRefreshSingleCustomer = async () => {
    if (!selectedItem) return;
    setRefreshingOne(true);
    try {
      const res = await requestSubscriberRefresh(selectedItem.profile);
      showToast(res.ok ? 'ok' : 'err', res.message);
    } finally {
      setRefreshingOne(false);
    }
  };

  const handleCopyLogin = async (profile: PortalProfile) => {
    const pass =
      profile.portalPassword ||
      resolveCustomerPortalPassword(profile.umUsername, portalConfig).password;
    const msg = [
      `بيانات الدخول — ${portalConfig.wispName}`,
      `الاسم: ${profile.fullName}`,
      `رقم الهاتف / الدخول: ${profile.phone || profile.umUsername}`,
      `كلمة المرور: ${pass}`,
      `الباقة: ${profile.profile || '—'}`,
    ].join('\n');
    try {
      await navigator.clipboard.writeText(msg);
      setCopiedLogin(true);
      window.setTimeout(() => setCopiedLogin(false), 2000);
    } catch {
      // ignore clipboard error
    }
  };

  const handleExecutePackageOrder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedItem) return;
    const resolvedName =
      targetPackage === '__custom__' ? customPackageName.trim() : targetPackage.trim();
    if (!resolvedName) {
      setOrderFeedback({ kind: 'err', text: 'يرجى اختيار الباقة أو كتابة اسمها كما في اليوزر مانجر.' });
      return;
    }

    setExecutingOrder(true);
    setOrderFeedback({
      kind: 'info',
      text: `جاري إرسال أوردر تفعيل (${resolvedName}) إلى سيرفر OpenWrt...`,
    });
    try {
      const res = await executeAdminCustomerPackageOrder({
        profile: selectedItem.profile,
        targetProfileName: resolvedName,
        amountEgp: Number(orderAmount) || 0,
        paymentMethod: orderPaymentMethod,
        note: orderNote.trim() || undefined,
        recordInvoice,
      });
      if (res.requestId) setActiveOrderId(res.requestId);
      setOrderFeedback({
        kind: res.executionStatus === 'failed' ? 'err' : 'ok',
        text: res.message,
      });
      showToast(res.executionStatus === 'failed' ? 'err' : 'ok', res.message);
    } finally {
      setExecutingOrder(false);
    }
  };

  const handleResetPassword = async (useCustom: boolean) => {
    if (!selectedItem) return;
    if (useCustom && customPassword.trim().length < 3) {
      showToast('err', 'كلمة المرور الجديدة يجب أن تكون 3 أحرف أو أرقام على الأقل.');
      return;
    }
    setResettingPass(true);
    try {
      const res = await resetCustomerPortalPassword(
        selectedItem.profile,
        useCustom ? customPassword.trim() : undefined
      );
      if (res.ok) {
        const loginId = normalizePortalIdentifier(
          selectedItem.profile.phone || selectedItem.profile.umUsername
        );
        if (loginId) {
          setSelectedKey(computePortalAccessKey(loginId, res.resetPassword));
        }
        setCustomPassword('');
        showToast('ok', res.message);
      } else {
        showToast('err', res.message);
      }
    } finally {
      setResettingPass(false);
    }
  };

  const handleToggleAccount = async (disable: boolean) => {
    if (!selectedItem) return;
    const p = selectedItem.profile;
    setControllingAccount(true);
    try {
      await dispatchCommand(
        'primary-mikrotik',
        disable ? 'disable_client' : 'enable_client',
        { clientName: p.umUsername },
        `${disable ? 'إيقاف' : 'تشغيل'} حساب المشترك ${p.fullName} (${p.umUsername}) عبر OpenWrt`
      );
      await savePortalProfile({
        ...p,
        enabled: !disable,
        status: disable ? 'disabled' : 'active',
        online: disable ? false : p.online,
        customerPaused: false,
        lastSyncedAt: new Date().toISOString(),
      });
      showToast(
        'ok',
        disable
          ? `تم إرسال أمر إيقاف حساب "${p.fullName}" وفصل الجلسة إلى OpenWrt.`
          : `تم إرسال أمر تفعيل حساب "${p.fullName}" إلى OpenWrt.`
      );
    } finally {
      setControllingAccount(false);
    }
  };

  const handleDisconnectSession = async () => {
    if (!selectedItem) return;
    const p = selectedItem.profile;
    setControllingAccount(true);
    try {
      await dispatchCommand(
        'primary-mikrotik',
        'disconnect_client',
        { clientName: p.umUsername },
        `قطع الجلسة النشطة للمشترك ${p.fullName} (${p.umUsername}) عبر OpenWrt`
      );
      showToast('ok', `تم إرسال أمر قطع الجلسة النشطة للعميل "${p.fullName}" عبر OpenWrt.`);
    } finally {
      setControllingAccount(false);
    }
  };

  const handleDeleteCustomer = async () => {
    if (!selectedItem) return;
    const name = selectedItem.profile.fullName;
    const key = selectedItem.profile.accessKey;
    await deletePortalProfile(key);
    setSelectedKey(null);
    setConfirmDelete(false);
    showToast('ok', `تم حذف العميل "${name}" من بوابة العملاء.`);
  };

  const handleAddCustomer = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = addName.trim();
    const cleanPhone = addPhone.trim();
    const cleanUser = addUmUser.trim() || cleanPhone;
    const loginId = normalizePortalIdentifier(cleanPhone || cleanUser);
    if (!cleanName || !loginId) {
      showToast('err', 'يرجى إدخال اسم العميل ورقم الهاتف أو اسم المستخدم.');
      return;
    }

    const portalPass =
      addPortalPass.trim() || resolveCustomerPortalPassword(cleanUser, portalConfig).password;
    const accessKey = computePortalAccessKey(loginId, portalPass);
    const chosenProfile = addProfile.trim() || selectablePackages[0]?.profileName || '';
    const pkgMeta = selectablePackages.find(
      (x) => x.profileName.toLowerCase() === chosenProfile.toLowerCase()
    );

    const newProfile: PortalProfile = {
      accessKey,
      customerId: `cust_${Date.now().toString(36)}`,
      fullName: cleanName,
      phone: cleanPhone,
      location: addLocation.trim() || undefined,
      umUsername: cleanUser,
      umPassword: addUmPass.trim() || cleanUser,
      portalUrl: sanitizePortalUrl(portalConfig.customerPortalUrl),
      wispName: portalConfig.wispName,
      supportPhone: portalConfig.supportPhone,
      profile: chosenProfile,
      rateLimit: pkgMeta?.speedLabel || '',
      price: pkgMeta?.priceEgp ? String(pkgMeta.priceEgp) : undefined,
      validity: pkgMeta?.validityLabel || '30 يوم',
      downloadUsed: 0,
      uploadUsed: 0,
      transferLimit: 0,
      uptimeUsed: '00:00:00',
      status: 'active',
      online: false,
      portalPassword: portalPass,
      portalPasswordHint:
        portalPass === portalConfig.defaultFixedPassword
          ? `موحّدة (${portalPass})`
          : portalPass === cleanUser
            ? 'نفس اسم المستخدم'
            : 'مخصّصة',
      enabled: true,
      lastSyncedAt: new Date().toISOString(),
    };

    setAddingCustomer(true);
    try {
      const res = await savePortalProfile(newProfile);
      setAddOpen(false);
      setAddName('');
      setAddPhone('');
      setAddUmUser('');
      setAddUmPass('');
      setAddProfile('');
      setAddLocation('');
      setAddPortalPass('');
      showToast(
        mode === 'demo' || res.cloudSynced ? 'ok' : 'err',
        mode === 'demo' || res.cloudSynced
          ? `تم إضافة العميل "${cleanName}" بنجاح (كلمة الدخول: ${portalPass}).`
          : `تم الحفظ محلياً لكن تعذر الرفع: ${res.cloudError || ''}`
      );
    } finally {
      setAddingCustomer(false);
    }
  };

  const isSyncBusy = syncingOpenWrt || autoSyncStatus.status === 'syncing';
  const currentSelectedPkgName =
    targetPackage === '__custom__' ? customPackageName.trim() : targetPackage.trim();
  const isPackageChange =
    Boolean(selectedItem?.profile.profile) &&
    Boolean(currentSelectedPkgName) &&
    selectedItem!.profile.profile.trim().toLowerCase() !== currentSelectedPkgName.toLowerCase();

  return (
    <div className="space-y-5 pb-8" data-testid="customer-portal-admin-page">
      {/* Header: Title + OpenWrt Sync + Add Customer */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
            <span className="inline-flex items-center gap-1.5">
              <Server
                className={`w-3.5 h-3.5 ${
                  openWrtOnline ? 'text-emerald-500' : 'text-amber-500'
                }`}
              />
              {mode === 'demo'
                ? 'وضع المحاكاة'
                : openWrtOnline
                  ? `متصل بسيرفر OpenWrt (${agentHeartbeat?.hostname || '24/7'})`
                  : 'بانتظار اتصال سيرفر OpenWrt'}
            </span>
            <span aria-hidden="true">·</span>
            <span className="font-mono-num">{stats.total} عميل</span>
          </div>
          <h2 className="text-xl sm:text-2xl font-bold text-slate-900 dark:text-white tracking-tight">
            العملاء والمشتركين
          </h2>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            data-testid="portal-sync-openwrt-btn"
            onClick={handleSyncViaOpenWrt}
            disabled={isSyncBusy}
            className="inline-flex items-center gap-2 px-3.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-60 text-xs font-semibold text-slate-700 dark:text-slate-200 transition-colors cursor-pointer"
          >
            {isSyncBusy ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin text-sky-600" />
            ) : (
              <RefreshCw className="w-3.5 h-3.5 text-sky-600 dark:text-sky-400" />
            )}
            {isSyncBusy ? 'جاري المزامنة عبر OpenWrt...' : 'مزامنة من OpenWrt'}
          </button>

          {canControl && (
            <button
              type="button"
              data-testid="portal-add-customer-btn"
              onClick={() => setAddOpen(true)}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-sky-600 hover:bg-sky-700 text-white text-xs font-semibold transition-colors cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              إضافة عميل
            </button>
          )}
        </div>
      </div>

      {/* Toast Feedback */}
      {toast && (
        <div
          role="status"
          data-testid="portal-admin-toast"
          className={`rounded-xl border px-4 py-3 text-xs sm:text-sm flex items-center gap-2.5 ${
            toast.kind === 'ok'
              ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-800 dark:text-emerald-200'
              : 'border-rose-500/30 bg-rose-500/10 text-rose-800 dark:text-rose-200'
          }`}
        >
          {toast.kind === 'ok' ? (
            <CheckCircle2 className="w-4 h-4 shrink-0" />
          ) : (
            <AlertCircle className="w-4 h-4 shrink-0" />
          )}
          <span>{toast.text}</span>
        </div>
      )}

      {/* Unboxed Clean KPI Strip */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
        <div className="space-y-0.5">
          <div className="text-xs text-slate-500 dark:text-slate-400">إجمالي العملاء</div>
          <div className="text-2xl font-bold font-mono-num text-slate-900 dark:text-white">
            {stats.total}
          </div>
        </div>
        <div className="space-y-0.5">
          <div className="text-xs text-slate-500 dark:text-slate-400">متصل الآن</div>
          <div className="text-2xl font-bold font-mono-num text-emerald-600 dark:text-emerald-400">
            {stats.online}
          </div>
        </div>
        <div className="space-y-0.5">
          <div className="text-xs text-slate-500 dark:text-slate-400">قارب الانتهاء / منتهي</div>
          <div className="text-2xl font-bold font-mono-num text-amber-600 dark:text-amber-400">
            {stats.expiring + stats.expired}
          </div>
        </div>
        <div className="space-y-0.5">
          <div className="text-xs text-slate-500 dark:text-slate-400">حساب موقوف</div>
          <div className="text-2xl font-bold font-mono-num text-rose-600 dark:text-rose-400">
            {stats.disabled}
          </div>
        </div>
      </div>

      {/* Search & Interactive Filter Tabs */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div className="relative flex-1 max-w-md">
          <Search className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="search"
            data-testid="portal-customer-search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="ابحث باسم العميل، رقم الهاتف، اليوزر، أو الباقة..."
            className="w-full rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 pr-9 pl-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-sky-500"
          />
        </div>

        <div
          role="tablist"
          aria-label="تصفية العملاء"
          className="inline-flex flex-wrap items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-1"
        >
          {(
            [
              { id: 'all', label: `الكل (${stats.total})` },
              { id: 'online', label: `متصل (${stats.online})` },
              { id: 'expiring', label: `قارب الانتهاء (${stats.expiring})` },
              { id: 'expired', label: `منتهي (${stats.expired})` },
              { id: 'disabled', label: `موقوف (${stats.disabled})` },
            ] as Array<{ id: CustomerFilter; label: string }>
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={filter === tab.id}
              onClick={() => setFilter(tab.id)}
              className={`px-3 py-1.5 rounded-md text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                filter === tab.id
                  ? 'bg-sky-600 text-white'
                  : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      {/* Customers Directory (Single-Elevation Table on Desktop, Clean Tap Rows on Mobile) */}
      {filteredList.length === 0 ? (
        <div className="rounded-xl border border-dashed border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 p-10 text-center space-y-3">
          <p className="text-sm font-bold text-slate-900 dark:text-white">
            {portalProfiles.length === 0
              ? 'لا يوجد عملاء بعد في بوابة العملاء'
              : 'لا توجد نتائج مطابقة للبحث أو الفلتر المحدد'}
          </p>
          <p className="text-xs text-slate-500 dark:text-slate-400 max-w-md mx-auto">
            {portalProfiles.length === 0
              ? 'اضغط «مزامنة من OpenWrt» لسحب كل المشتركين من الميكروتيك واليوزر مانجر تلقائياً.'
              : 'جرّب مسح نص البحث أو اختيار تبويب «الكل».'}
          </p>
          {portalProfiles.length === 0 && (
            <button
              type="button"
              onClick={handleSyncViaOpenWrt}
              disabled={isSyncBusy}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-sky-600 hover:bg-sky-700 text-white text-xs font-semibold cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              مزامنة العملاء الآن عبر OpenWrt
            </button>
          )}
        </div>
      ) : (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
          {/* Desktop Table */}
          <div className="hidden md:block overflow-x-auto">
            <table className="w-full text-right text-sm">
              <thead className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 text-xs text-slate-500 dark:text-slate-400">
                <tr>
                  <th className="py-3 px-4 font-semibold">العميل</th>
                  <th className="py-3 px-4 font-semibold">الباقة</th>
                  <th className="py-3 px-4 font-semibold">الاستهلاك</th>
                  <th className="py-3 px-4 font-semibold">تاريخ الانتهاء</th>
                  <th className="py-3 px-4 font-semibold">الحالة</th>
                  <th className="py-3 px-4 font-semibold text-left">إدارة</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                {filteredList.map(({ profile: p, expiry, totalUsed, usagePct, isDisabled, isExpired, isExpiringSoon }) => (
                  <tr
                    key={p.accessKey}
                    data-testid={`customer-row-${p.umUsername}`}
                    onClick={() => openCustomerModal(p, 'details')}
                    className="hover:bg-slate-50 dark:hover:bg-slate-800/50 transition-colors cursor-pointer"
                  >
                    <td className="py-3.5 px-4">
                      <div className="font-bold text-slate-900 dark:text-white">{p.fullName}</div>
                      <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 flex items-center gap-1.5">
                        <span dir="ltr" className="font-mono-num">
                          {p.phone || 'بدون هاتف'}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span dir="ltr" className="font-mono-num text-sky-600 dark:text-sky-400">
                          {p.umUsername}
                        </span>
                      </div>
                    </td>

                    <td className="py-3.5 px-4">
                      <div className="font-semibold text-slate-800 dark:text-slate-200">
                        {p.profile || 'غير محددة'}
                      </div>
                      {(p.rateLimit || p.price) && (
                        <div className="text-xs text-slate-500 dark:text-slate-400 font-mono-num mt-0.5">
                          {[p.rateLimit, p.price ? `${p.price} ج.م` : ''].filter(Boolean).join(' · ')}
                        </div>
                      )}
                    </td>

                    <td className="py-3.5 px-4 min-w-[160px]">
                      <div className="flex items-center justify-between text-xs font-mono-num mb-1">
                        <span className="font-semibold text-slate-800 dark:text-slate-200" dir="ltr">
                          {formatBytes(totalUsed)}
                        </span>
                        <span className="text-slate-500 dark:text-slate-400" dir="ltr">
                          {p.transferLimit > 0 ? formatBytes(p.transferLimit) : 'مفتوح'}
                        </span>
                      </div>
                      <div className="h-1.5 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                        <div
                          className={`h-full rounded-full ${
                            usagePct >= 90
                              ? 'bg-rose-500'
                              : usagePct >= 75
                                ? 'bg-amber-500'
                                : 'bg-sky-500'
                          }`}
                          style={{ width: `${p.transferLimit > 0 ? usagePct : Math.min(100, totalUsed > 0 ? 18 : 0)}%` }}
                        />
                      </div>
                    </td>

                    <td className="py-3.5 px-4">
                      <div
                        className={`text-xs font-semibold ${
                          isExpired
                            ? 'text-rose-600 dark:text-rose-400'
                            : isExpiringSoon
                              ? 'text-amber-600 dark:text-amber-400'
                              : 'text-slate-800 dark:text-slate-200'
                        }`}
                      >
                        {expiry.headline}
                      </div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400 font-mono-num mt-0.5">
                        {expiry.formattedDate || '—'}
                      </div>
                    </td>

                    <td className="py-3.5 px-4">
                      <div className="flex items-center gap-1.5 text-xs font-semibold">
                        <span
                          className={`w-2 h-2 rounded-full shrink-0 ${
                            isDisabled
                              ? 'bg-rose-500'
                              : p.online
                                ? 'bg-emerald-500'
                                : 'bg-slate-400'
                          }`}
                        />
                        <span
                          className={
                            isDisabled
                              ? 'text-rose-600 dark:text-rose-400'
                              : p.online
                                ? 'text-emerald-600 dark:text-emerald-400'
                                : 'text-slate-500 dark:text-slate-400'
                          }
                        >
                          {isDisabled
                            ? p.customerPaused
                              ? 'موقوف (من العميل)'
                              : 'موقوف'
                            : p.online
                              ? 'متصل الآن'
                              : 'غير متصل'}
                        </span>
                      </div>
                    </td>

                    <td className="py-3.5 px-4 text-left">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          openCustomerModal(p, 'actions');
                        }}
                        className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-sky-50 dark:hover:bg-sky-950/50 hover:text-sky-700 dark:hover:text-sky-300 text-xs font-semibold text-slate-700 dark:text-slate-200 transition-colors cursor-pointer"
                      >
                        تجديد / إدارة
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* Mobile Responsive List */}
          <div className="md:hidden divide-y divide-slate-200 dark:divide-slate-800">
            {filteredList.map(({ profile: p, expiry, totalUsed, usagePct, isDisabled, isExpired, isExpiringSoon }) => (
              <button
                key={p.accessKey}
                type="button"
                onClick={() => openCustomerModal(p, 'details')}
                className="w-full text-right p-4 hover:bg-slate-50 dark:hover:bg-slate-800/50 transition-colors space-y-2.5 cursor-pointer"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-sm font-bold text-slate-900 dark:text-white truncate">
                      {p.fullName}
                    </div>
                    <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 flex items-center gap-1.5 flex-wrap">
                      <span dir="ltr" className="font-mono-num">
                        {p.phone || p.umUsername}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span className="font-semibold text-slate-700 dark:text-slate-300">
                        {p.profile || 'بدون باقة'}
                      </span>
                    </div>
                  </div>
                  <span
                    className={`text-xs font-semibold shrink-0 ${
                      isDisabled
                        ? 'text-rose-600 dark:text-rose-400'
                        : p.online
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : 'text-slate-500 dark:text-slate-400'
                    }`}
                  >
                    {isDisabled ? 'موقوف' : p.online ? 'متصل' : 'أوفلاين'}
                  </span>
                </div>

                <div className="space-y-1">
                  <div className="flex items-center justify-between text-xs">
                    <span dir="ltr" className="font-mono-num text-slate-700 dark:text-slate-300">
                      {formatBytes(totalUsed)}
                      {p.transferLimit > 0 ? ` / ${formatBytes(p.transferLimit)}` : ''}
                    </span>
                    <span
                      className={`font-semibold ${
                        isExpired
                          ? 'text-rose-600 dark:text-rose-400'
                          : isExpiringSoon
                            ? 'text-amber-600 dark:text-amber-400'
                            : 'text-slate-500 dark:text-slate-400'
                      }`}
                    >
                      {expiry.headline}
                    </span>
                  </div>
                  {p.transferLimit > 0 && (
                    <div className="h-1.5 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                      <div
                        className={`h-full rounded-full ${
                          usagePct >= 90
                            ? 'bg-rose-500'
                            : usagePct >= 75
                              ? 'bg-amber-500'
                              : 'bg-sky-500'
                        }`}
                        style={{ width: `${usagePct}%` }}
                      />
                    </div>
                  )}
                </div>
              </button>
            ))}
          </div>
        </div>
      )}

      {/* 2-TAB SUBSCRIBER DETAIL & ORDER EXECUTION MODAL */}
      {selectedItem && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-slate-950/70 backdrop-blur-xs"
          onClick={() => setSelectedKey(null)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label={`ملف العميل ${selectedItem.profile.fullName}`}
            data-testid="customer-detail-modal"
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-2xl max-h-[90vh] flex flex-col rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xl overflow-hidden"
          >
            {/* Modal Header */}
            <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-start justify-between gap-3">
              <div className="min-w-0 space-y-1">
                <div className="flex items-center gap-2 flex-wrap">
                  <h3 className="text-base sm:text-lg font-bold text-slate-900 dark:text-white truncate">
                    {selectedItem.profile.fullName}
                  </h3>
                  <span
                    className={`inline-flex items-center gap-1 text-xs font-semibold ${
                      selectedItem.isDisabled
                        ? 'text-rose-600 dark:text-rose-400'
                        : selectedItem.profile.online
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : 'text-slate-500 dark:text-slate-400'
                    }`}
                  >
                    {selectedItem.profile.online && !selectedItem.isDisabled ? (
                      <Wifi className="w-3.5 h-3.5" />
                    ) : (
                      <WifiOff className="w-3.5 h-3.5" />
                    )}
                    {selectedItem.isDisabled
                      ? 'حساب موقوف'
                      : selectedItem.profile.online
                        ? 'متصل الآن'
                        : 'غير متصل'}
                  </span>
                </div>
                <div className="text-xs text-slate-500 dark:text-slate-400 flex flex-wrap items-center gap-x-2">
                  <span dir="ltr" className="font-mono-num">
                    {selectedItem.profile.phone || 'بدون هاتف'}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span dir="ltr" className="font-mono-num text-sky-600 dark:text-sky-400">
                    {selectedItem.profile.umUsername}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span className="font-semibold text-slate-700 dark:text-slate-200">
                    {selectedItem.profile.profile || 'بدون باقة'}
                  </span>
                </div>
              </div>
              <button
                type="button"
                aria-label="إغلاق النافذة"
                onClick={() => setSelectedKey(null)}
                className="p-2 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* 2 Clean Tabs */}
            <div
              role="tablist"
              aria-label="تبويبات ملف العميل"
              className="grid grid-cols-2 border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50"
            >
              <button
                type="button"
                role="tab"
                data-testid="modal-tab-details"
                aria-selected={modalTab === 'details'}
                onClick={() => setModalTab('details')}
                className={`py-3 text-xs sm:text-sm font-bold border-b-2 transition-colors cursor-pointer ${
                  modalTab === 'details'
                    ? 'border-sky-600 text-sky-700 dark:text-sky-400 bg-white dark:bg-slate-900'
                    : 'border-transparent text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'
                }`}
              >
                1. بيانات العميل والاستهلاك
              </button>
              <button
                type="button"
                role="tab"
                data-testid="modal-tab-actions"
                aria-selected={modalTab === 'actions'}
                onClick={() => setModalTab('actions')}
                className={`py-3 text-xs sm:text-sm font-bold border-b-2 transition-colors cursor-pointer ${
                  modalTab === 'actions'
                    ? 'border-sky-600 text-sky-700 dark:text-sky-400 bg-white dark:bg-slate-900'
                    : 'border-transparent text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'
                }`}
              >
                2. الباقة والأوامر والباسورد
              </button>
            </div>

            {/* Modal Scrollable Body */}
            <div className="flex-1 overflow-y-auto p-5 space-y-5">
              {modalTab === 'details' ? (
                <>
                  {/* Usage & Expiry Live Summary */}
                  <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <div className="text-xs text-slate-500 dark:text-slate-400">
                          الباقة الحالية
                        </div>
                        <div className="text-base font-bold text-slate-900 dark:text-white">
                          {selectedItem.profile.profile || 'غير محددة'}
                          {selectedItem.profile.rateLimit ? ` · ${selectedItem.profile.rateLimit}` : ''}
                        </div>
                      </div>
                      <div className="text-left">
                        <div className="text-xs text-slate-500 dark:text-slate-400">
                          حالة الانتهاء
                        </div>
                        <div
                          className={`text-sm font-bold ${
                            selectedItem.isExpired
                              ? 'text-rose-600 dark:text-rose-400'
                              : selectedItem.isExpiringSoon
                                ? 'text-amber-600 dark:text-amber-400'
                                : 'text-emerald-600 dark:text-emerald-400'
                          }`}
                        >
                          {selectedItem.expiry.headline}
                        </div>
                        {selectedItem.expiry.formattedDate && (
                          <div className="text-[11px] font-mono-num text-slate-500 dark:text-slate-400">
                            {selectedItem.expiry.formattedDate}
                          </div>
                        )}
                      </div>
                    </div>

                    {/* Progress bar */}
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between text-xs font-mono-num">
                        <span className="font-bold text-slate-800 dark:text-slate-200" dir="ltr">
                          المستهلك: {formatBytes(selectedItem.totalUsed)}
                        </span>
                        <span className="text-slate-500 dark:text-slate-400" dir="ltr">
                          {selectedItem.profile.transferLimit > 0
                            ? `الحد: ${formatBytes(selectedItem.profile.transferLimit)} (${selectedItem.usagePct}%)`
                            : 'استهلاك مفتوح'}
                        </span>
                      </div>
                      <div className="h-2 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                        <div
                          className={`h-full rounded-full ${
                            selectedItem.usagePct >= 90
                              ? 'bg-rose-500'
                              : selectedItem.usagePct >= 75
                                ? 'bg-amber-500'
                                : 'bg-sky-600'
                          }`}
                          style={{
                            width: `${
                              selectedItem.profile.transferLimit > 0
                                ? selectedItem.usagePct
                                : selectedItem.totalUsed > 0
                                  ? 20
                                  : 0
                            }%`,
                          }}
                        />
                      </div>
                    </div>

                    {/* Unboxed Metrics Row */}
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-2 border-t border-slate-100 dark:border-slate-800 text-xs">
                      <div>
                        <div className="text-slate-500 dark:text-slate-400">تحميل</div>
                        <div dir="ltr" className="font-mono-num font-bold text-slate-900 dark:text-white mt-0.5 text-right">
                          {formatBytes(selectedItem.profile.downloadUsed)}
                        </div>
                      </div>
                      <div>
                        <div className="text-slate-500 dark:text-slate-400">رفع</div>
                        <div dir="ltr" className="font-mono-num font-bold text-slate-900 dark:text-white mt-0.5 text-right">
                          {formatBytes(selectedItem.profile.uploadUsed)}
                        </div>
                      </div>
                      <div>
                        <div className="text-slate-500 dark:text-slate-400">مدة الاتصال</div>
                        <div dir="ltr" className="font-mono-num font-bold text-slate-900 dark:text-white mt-0.5 text-right">
                          {selectedItem.profile.uptimeUsed || '0s'}
                        </div>
                      </div>
                      <div>
                        <div className="text-slate-500 dark:text-slate-400">عنوان IP</div>
                        <div dir="ltr" className="font-mono-num font-bold text-slate-900 dark:text-white mt-0.5 text-right">
                          {selectedItem.profile.framedIp || '—'}
                        </div>
                      </div>
                    </div>

                    {/* Quick Actions Bar */}
                    <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
                      <button
                        type="button"
                        onClick={handleRefreshSingleCustomer}
                        disabled={refreshingOne}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer"
                      >
                        {refreshingOne ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <RefreshCw className="w-3.5 h-3.5 text-sky-600" />
                        )}
                        تحديث لحظي من OpenWrt
                      </button>

                      <button
                        type="button"
                        onClick={() => handleCopyLogin(selectedItem.profile)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer"
                      >
                        {copiedLogin ? (
                          <Check className="w-3.5 h-3.5 text-emerald-600" />
                        ) : (
                          <Copy className="w-3.5 h-3.5" />
                        )}
                        {copiedLogin ? 'تم نسخ بيانات الدخول' : 'نسخ بيانات الدخول'}
                      </button>

                      {formatWhatsAppPhone(selectedItem.profile.phone) && (
                        <a
                          href={`https://wa.me/${formatWhatsAppPhone(selectedItem.profile.phone)}?text=${encodeURIComponent(
                            `مرحباً ${selectedItem.profile.fullName}، اشتراكك في ${portalConfig.wispName} (${selectedItem.profile.profile || 'الباقة'}) — ${selectedItem.expiry.headline}${selectedItem.expiry.formattedDate ? ` (${selectedItem.expiry.formattedDate})` : ''}.`
                          )}`}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-emerald-200 dark:border-emerald-900 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 text-xs font-semibold"
                        >
                          <MessageCircle className="w-3.5 h-3.5" />
                          تذكير واتساب
                        </a>
                      )}
                    </div>
                  </div>

                  {/* Edit Basic Info Form */}
                  <form onSubmit={handleSaveBasicInfo} className="space-y-4">
                    <div className="text-xs font-bold text-slate-700 dark:text-slate-300">
                      تعديل بيانات العميل الأساسية
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div className="space-y-1">
                        <label htmlFor="ed-name" className="block text-xs font-medium text-slate-600 dark:text-slate-400">
                          الاسم الكامل
                        </label>
                        <input
                          id="ed-name"
                          type="text"
                          required
                          disabled={!canControl}
                          value={editName}
                          onChange={(e) => setEditName(e.target.value)}
                          className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
                        />
                      </div>
                      <div className="space-y-1">
                        <label htmlFor="ed-phone" className="block text-xs font-medium text-slate-600 dark:text-slate-400">
                          رقم الهاتف (رقم الدخول)
                        </label>
                        <input
                          id="ed-phone"
                          type="text"
                          dir="ltr"
                          disabled={!canControl}
                          value={editPhone}
                          onChange={(e) => setEditPhone(e.target.value)}
                          className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono-num text-left"
                        />
                      </div>
                      <div className="space-y-1">
                        <label htmlFor="ed-user" className="block text-xs font-medium text-slate-600 dark:text-slate-400">
                          اسم المستخدم في الميكروتيك (UserMan)
                        </label>
                        <input
                          id="ed-user"
                          type="text"
                          dir="ltr"
                          required
                          disabled={!canControl}
                          value={editUmUser}
                          onChange={(e) => setEditUmUser(e.target.value)}
                          className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono-num text-left"
                        />
                      </div>
                      <div className="space-y-1">
                        <label htmlFor="ed-loc" className="block text-xs font-medium text-slate-600 dark:text-slate-400">
                          المنطقة / العنوان
                        </label>
                        <input
                          id="ed-loc"
                          type="text"
                          disabled={!canControl}
                          value={editLocation}
                          onChange={(e) => setEditLocation(e.target.value)}
                          className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
                        />
                      </div>
                    </div>

                    <div className="space-y-1">
                      <label htmlFor="ed-comment" className="block text-xs font-medium text-slate-600 dark:text-slate-400">
                        ملاحظات
                      </label>
                      <input
                        id="ed-comment"
                        type="text"
                        disabled={!canControl}
                        value={editComment}
                        onChange={(e) => setEditComment(e.target.value)}
                        className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
                      />
                    </div>

                    {canControl && (
                      <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-100 dark:border-slate-800">
                        {!confirmDelete ? (
                          <button
                            type="button"
                            onClick={() => setConfirmDelete(true)}
                            className="inline-flex items-center gap-1.5 text-xs font-semibold text-rose-600 dark:text-rose-400 hover:underline cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                            حذف العميل
                          </button>
                        ) : (
                          <div className="flex items-center gap-2">
                            <span className="text-xs font-semibold text-rose-600">تأكيد الحذف؟</span>
                            <button
                              type="button"
                              onClick={handleDeleteCustomer}
                              className="px-2.5 py-1 rounded-md bg-rose-600 text-white text-xs font-semibold cursor-pointer"
                            >
                              نعم، احذف
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDelete(false)}
                              className="px-2.5 py-1 rounded-md border border-slate-200 dark:border-slate-700 text-xs cursor-pointer"
                            >
                              إلغاء
                            </button>
                          </div>
                        )}

                        <button
                          type="submit"
                          disabled={savingInfo}
                          className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-sky-600 hover:bg-sky-700 disabled:opacity-60 text-white text-xs font-semibold cursor-pointer"
                        >
                          {savingInfo ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <Save className="w-3.5 h-3.5" />
                          )}
                          حفظ التعديلات
                        </button>
                      </div>
                    )}
                  </form>
                </>
              ) : (
                /* TAB 2: PACKAGE RENEW / UPGRADE / CHANGE ORDER + PASSWORD RESET + ACCOUNT CONTROL */
                <div className="space-y-5">
                  {/* 1. Full Package Renewal / Upgrade / Change Order via OpenWrt */}
                  <form
                    onSubmit={handleExecutePackageOrder}
                    className="rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-4"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div>
                        <h4 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
                          <Package className="w-4 h-4 text-sky-600 dark:text-sky-400" />
                          تجديد أو تغيير / ترقية الباقة (أوردر فوري عبر OpenWrt)
                        </h4>
                        <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                          يحذف الباقات القديمة، يصفّر عدادات الاستهلاك، يفعّل الباقة الجديدة على الميكروتيك، ويفصل الجلسة الحالية لتطبيق السرعة فوراً.
                        </p>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div className="space-y-1">
                        <label htmlFor="ord-pkg" className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                          الباقة المطلوبة
                        </label>
                        <select
                          id="ord-pkg"
                          data-testid="order-package-select"
                          disabled={!canRenew || executingOrder}
                          value={targetPackage}
                          onChange={(e) => {
                            const val = e.target.value;
                            setTargetPackage(val);
                            const found = selectablePackages.find((pkg) => pkg.profileName === val);
                            if (found && found.priceEgp > 0) {
                              setOrderAmount(String(found.priceEgp));
                            }
                          }}
                          className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs sm:text-sm"
                        >
                          {selectablePackages.map((pkg) => {
                            const isCurrent =
                              selectedItem.profile.profile?.trim().toLowerCase() ===
                              pkg.profileName.toLowerCase();
                            return (
                              <option key={pkg.profileName} value={pkg.profileName}>
                                {pkg.displayName}
                                {pkg.priceEgp > 0 ? ` — ${pkg.priceEgp} ج.م` : ''}
                                {isCurrent ? ' (الباقة الحالية)' : ''}
                              </option>
                            );
                          })}
                          <option value="__custom__">كتابة اسم باقة مخصص من اليوزر مانجر...</option>
                        </select>
                      </div>

                      <div className="space-y-1">
                        <label htmlFor="ord-amount" className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                          المبلغ (ج.م)
                        </label>
                        <input
                          id="ord-amount"
                          type="number"
                          min={0}
                          dir="ltr"
                          disabled={!canRenew || executingOrder}
                          value={orderAmount}
                          onChange={(e) => setOrderAmount(e.target.value)}
                          placeholder="0"
                          className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono-num text-left"
                        />
                      </div>
                    </div>

                    {targetPackage === '__custom__' && (
                      <div className="space-y-1">
                        <label htmlFor="ord-custom-pkg" className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                          اسم البروفايل بالضبط في User Manager
                        </label>
                        <input
                          id="ord-custom-pkg"
                          type="text"
                          dir="ltr"
                          required
                          disabled={!canRenew || executingOrder}
                          value={customPackageName}
                          onChange={(e) => setCustomPackageName(e.target.value)}
                          placeholder="مثال: 30M-300GB"
                          className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono-num text-left"
                        />
                      </div>
                    )}

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div className="space-y-1">
                        <label htmlFor="ord-method" className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                          طريقة الدفع
                        </label>
                        <select
                          id="ord-method"
                          disabled={!canRenew || executingOrder}
                          value={orderPaymentMethod}
                          onChange={(e) => setOrderPaymentMethod(e.target.value as PaymentMethod)}
                          className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs sm:text-sm"
                        >
                          {(Object.keys(PAYMENT_METHOD_LABELS) as PaymentMethod[]).map((m) => (
                            <option key={m} value={m}>
                              {PAYMENT_METHOD_LABELS[m]}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div className="space-y-1">
                        <label htmlFor="ord-note" className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                          ملاحظة (اختياري)
                        </label>
                        <input
                          id="ord-note"
                          type="text"
                          disabled={!canRenew || executingOrder}
                          value={orderNote}
                          onChange={(e) => setOrderNote(e.target.value)}
                          placeholder="مثال: ترقية باقة — دفع كاش"
                          className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs sm:text-sm"
                        />
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                      <label className="inline-flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={recordInvoice}
                          onChange={(e) => setRecordInvoice(e.target.checked)}
                          disabled={!canRenew || executingOrder}
                        />
                        تسجيل فاتورة مدفوعة في التحصيل
                      </label>

                      <button
                        type="submit"
                        data-testid="execute-package-order-btn"
                        disabled={!canRenew || executingOrder}
                        className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white text-xs sm:text-sm font-bold transition-colors cursor-pointer"
                      >
                        {executingOrder ? (
                          <Loader2 className="w-4 h-4 animate-spin" />
                        ) : (
                          <CheckCircle2 className="w-4 h-4" />
                        )}
                        {executingOrder
                          ? 'جاري التنفيذ عبر OpenWrt...'
                          : isPackageChange
                            ? `تغيير / ترقية إلى (${currentSelectedPkgName}) وتفعيلها`
                            : `تجديد الباقة (${currentSelectedPkgName || 'الحالية'}) وتفعيلها`}
                      </button>
                    </div>

                    {/* Live Order Status */}
                    {(orderFeedback || (activeOrderId && liveCustomerOrder)) && (
                      <div
                        role="status"
                        data-testid="package-order-status"
                        className={`rounded-lg border px-3.5 py-2.5 text-xs ${
                          (activeOrderId && liveCustomerOrder?.executionStatus === 'failed') ||
                          orderFeedback?.kind === 'err'
                            ? 'border-rose-500/30 bg-rose-500/10 text-rose-700 dark:text-rose-300'
                            : activeOrderId && liveCustomerOrder?.executionStatus === 'completed'
                              ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                              : 'border-sky-500/30 bg-sky-500/10 text-sky-800 dark:text-sky-200'
                        }`}
                      >
                        {activeOrderId && liveCustomerOrder?.executionNote
                          ? liveCustomerOrder.executionNote
                          : orderFeedback?.text}
                      </div>
                    )}
                  </form>

                  {/* 2. Portal Password Reset / Custom Set */}
                  <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <h4 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
                          <KeyRound className="w-4 h-4 text-amber-500" />
                          كلمة مرور دخول العميل للتطبيق (ريسيت الباسورد)
                        </h4>
                        <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 flex items-center gap-2 flex-wrap">
                          <span>
                            الدخول بـ:{' '}
                            <strong dir="ltr" className="font-mono-num text-slate-800 dark:text-slate-200">
                              {selectedItem.profile.phone || selectedItem.profile.umUsername}
                            </strong>
                          </span>
                          <span aria-hidden="true">·</span>
                          <span className="inline-flex items-center gap-1">
                            الحالية:{' '}
                            <strong dir="ltr" className="font-mono-num text-slate-800 dark:text-slate-200">
                              {showPortalPass
                                ? selectedItem.profile.portalPassword ||
                                  resolveCustomerPortalPassword(
                                    selectedItem.profile.umUsername,
                                    portalConfig
                                  ).password
                                : '••••••'}
                            </strong>
                            <button
                              type="button"
                              onClick={() => setShowPortalPass((v) => !v)}
                              aria-label={showPortalPass ? 'إخفاء كلمة المرور' : 'إظهار كلمة المرور'}
                              className="p-0.5 text-slate-400 hover:text-slate-700 dark:hover:text-white cursor-pointer"
                            >
                              {showPortalPass ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                            </button>
                          </span>
                        </div>
                      </div>

                      <button
                        type="button"
                        data-testid="reset-default-password-btn"
                        disabled={!canControl || resettingPass}
                        onClick={() => handleResetPassword(false)}
                        className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40 hover:bg-amber-100 dark:hover:bg-amber-900/50 text-amber-800 dark:text-amber-300 text-xs font-semibold cursor-pointer"
                      >
                        {resettingPass ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <RotateCcw className="w-3.5 h-3.5" />
                        )}
                        إعادة تعيين للافتراضي ({portalConfig.defaultFixedPassword || '0000'})
                      </button>
                    </div>

                    <div className="flex items-center gap-2">
                      <input
                        type="text"
                        dir="ltr"
                        disabled={!canControl || resettingPass}
                        value={customPassword}
                        onChange={(e) => setCustomPassword(e.target.value)}
                        placeholder="أو اكتب كلمة مرور جديدة مخصصة..."
                        className="flex-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs sm:text-sm font-mono-num text-left"
                      />
                      <button
                        type="button"
                        disabled={!canControl || resettingPass || customPassword.trim().length < 3}
                        onClick={() => handleResetPassword(true)}
                        className="px-3.5 py-2 rounded-lg bg-slate-900 dark:bg-slate-700 hover:bg-slate-800 dark:hover:bg-slate-600 disabled:opacity-50 text-white text-xs font-semibold cursor-pointer whitespace-nowrap"
                      >
                        تعيين كلمة المرور
                      </button>
                    </div>
                  </div>

                  {/* 3. Account Power & Session Control via OpenWrt */}
                  <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-3">
                    <div className="text-sm font-bold text-slate-900 dark:text-white">
                      التحكم المباشر في الخط (عبر OpenWrt)
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      {selectedItem.isDisabled ? (
                        <button
                          type="button"
                          disabled={!canControl || controllingAccount}
                          onClick={() => handleToggleAccount(false)}
                          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white text-xs font-semibold cursor-pointer"
                        >
                          <PlayCircle className="w-4 h-4" />
                          تشغيل وتفعيل الحساب
                        </button>
                      ) : (
                        <button
                          type="button"
                          disabled={!canControl || controllingAccount}
                          onClick={() => handleToggleAccount(true)}
                          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-rose-300 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 hover:bg-rose-100 dark:hover:bg-rose-900/50 text-rose-700 dark:text-rose-300 text-xs font-semibold cursor-pointer"
                        >
                          <PauseCircle className="w-4 h-4" />
                          إيقاف الحساب وفصل النت
                        </button>
                      )}

                      <button
                        type="button"
                        disabled={!canControl || controllingAccount}
                        onClick={handleDisconnectSession}
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 text-xs font-semibold cursor-pointer"
                      >
                        <PowerOff className="w-4 h-4 text-amber-500" />
                        قطع الجلسة الحالية (Kick)
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ADD NEW SUBSCRIBER MODAL */}
      {addOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-slate-950/70 backdrop-blur-xs"
          onClick={() => setAddOpen(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="إضافة عميل جديد"
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-lg rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xl overflow-hidden"
          >
            <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <h3 className="text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
                <UserPlus className="w-4 h-4 text-sky-600" />
                إضافة عميل جديد لبوابة العملاء
              </h3>
              <button
                type="button"
                aria-label="إغلاق"
                onClick={() => setAddOpen(false)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-white cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleAddCustomer} className="p-5 space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label htmlFor="add-name" className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                    اسم العميل
                  </label>
                  <input
                    id="add-name"
                    type="text"
                    required
                    value={addName}
                    onChange={(e) => setAddName(e.target.value)}
                    placeholder="أحمد محمد"
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
                  />
                </div>
                <div className="space-y-1">
                  <label htmlFor="add-phone" className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                    رقم الهاتف (للدخول للتطبيق)
                  </label>
                  <input
                    id="add-phone"
                    type="text"
                    dir="ltr"
                    value={addPhone}
                    onChange={(e) => setAddPhone(e.target.value)}
                    placeholder="010XXXXXXXX"
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono-num text-left"
                  />
                </div>
                <div className="space-y-1">
                  <label htmlFor="add-um-user" className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                    اسم المستخدم (UserMan)
                  </label>
                  <input
                    id="add-um-user"
                    type="text"
                    dir="ltr"
                    value={addUmUser}
                    onChange={(e) => setAddUmUser(e.target.value)}
                    placeholder="ahmed_01"
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono-num text-left"
                  />
                </div>
                <div className="space-y-1">
                  <label htmlFor="add-um-pass" className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                    باسورد الميكروتيك
                  </label>
                  <input
                    id="add-um-pass"
                    type="text"
                    dir="ltr"
                    value={addUmPass}
                    onChange={(e) => setAddUmPass(e.target.value)}
                    placeholder="اختياري"
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono-num text-left"
                  />
                </div>
                <div className="space-y-1">
                  <label htmlFor="add-prof" className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                    الباقة
                  </label>
                  <input
                    id="add-prof"
                    type="text"
                    list="portal-pkg-suggestions"
                    value={addProfile}
                    onChange={(e) => setAddProfile(e.target.value)}
                    placeholder="20M-200GB"
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
                  />
                  <datalist id="portal-pkg-suggestions">
                    {selectablePackages.map((pkg) => (
                      <option key={pkg.profileName} value={pkg.profileName} />
                    ))}
                  </datalist>
                </div>
                <div className="space-y-1">
                  <label htmlFor="add-ppass" className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                    باسورد التطبيق (اختياري)
                  </label>
                  <input
                    id="add-ppass"
                    type="text"
                    dir="ltr"
                    value={addPortalPass}
                    onChange={(e) => setAddPortalPass(e.target.value)}
                    placeholder={portalConfig.defaultFixedPassword || '0000'}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono-num text-left"
                  />
                </div>
              </div>

              <div className="space-y-1">
                <label htmlFor="add-loc" className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                  المنطقة / العنوان (اختياري)
                </label>
                <input
                  id="add-loc"
                  type="text"
                  value={addLocation}
                  onChange={(e) => setAddLocation(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
                />
              </div>

              <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
                <button
                  type="button"
                  onClick={() => setAddOpen(false)}
                  className="px-4 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-600 dark:text-slate-300 cursor-pointer"
                >
                  إلغاء
                </button>
                <button
                  type="submit"
                  disabled={addingCustomer}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-sky-600 hover:bg-sky-700 disabled:opacity-60 text-white text-xs font-semibold cursor-pointer"
                >
                  {addingCustomer ? <Loader2 className="w-4 h-4 animate-spin" /> : <Plus className="w-4 h-4" />}
                  حفظ العميل
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
