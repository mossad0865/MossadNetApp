import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  CreditCard,
  Download,
  Edit3,
  Eye,
  EyeOff,
  Gauge,
  Globe,
  Layers,
  MessageCircle,
  Plug,
  PlugZap,
  Plus,
  Power,
  RefreshCw,
  RotateCcw,
  Router,
  Search,
  ShieldCheck,
  Ticket,
  Trash2,
  Unplug,
  User,
  UserCheck,
  Users,
  Wifi,
  X,
} from 'lucide-react';
import { buildVoucherDeliveryMessage, buildWhatsAppUrl } from '../lib/whatsappTemplates';
import {
  createDemoUserManSnapshot,
  type UserManSnapshot,
  type UserManUser,
} from '../data/mikrotikDemo';
import {
  buildBackendApiHeaders,
  formatConnectionError,
  resolveApiBaseUrl,
  shouldUseDirectNativeNetwork,
} from '../lib/apiBase';
import {
  nativeConnectUserManager,
  nativeExecuteUserManagerAction,
  nativeFetchUserManagerSnapshot,
  parseUserManUrlClient,
  type NativeUserManConfig,
} from '../lib/nativeBridge';
import { formatBytes } from '../utils/metrics';
import { useNetWatch } from '../context/NetWatchContext';
import { isAdminVaultConfigured } from '../lib/adminVault';
import { buildPortalProfileFromUserMan } from '../lib/customerPortal';
import {
  computeEndTimeFromDuration,
  isUnlimitedExpiryLiteral,
  pickEffectiveValidity,
} from '../lib/packageExpiry';
import { UserManSubscriberModal } from './UserManSubscriberModal';
import { CpeAccessModal } from './CpeAccessModal';

type UmTab = 'users' | 'profiles' | 'limitations' | 'sessions' | 'routers';

function generateLocalDemoVouchers(
  count: number,
  prefix: string,
  length: number
): Array<{ username: string; password: string }> {
  const alphabet = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
  const out: Array<{ username: string; password: string }> = [];
  const used = new Set<string>();
  const rnd = (n: number) => {
    let s = '';
    for (let i = 0; i < n; i++) s += alphabet[Math.floor(Math.random() * alphabet.length)];
    return s;
  };
  const safeCount = Math.max(1, Math.min(50, count));
  const safeLen = Math.max(4, Math.min(12, length));
  while (out.length < safeCount) {
    const u = `${prefix}${rnd(safeLen)}`;
    if (used.has(u)) continue;
    used.add(u);
    out.push({ username: u, password: rnd(6) });
  }
  return out;
}

export const UserManagerPage: React.FC = () => {
  const {
    portalConfig,
    portalProfiles,
    syncPortalProfilesBatch,
    syncCatalogFromMikrotikProfiles,
    savePortalProfile,
    adminVault,
    saveAdminVault,
  } = useNetWatch();

  // Connection form state (pre-filled automatically from local device vault)
  const [url, setUrl] = useState(
    () => adminVault.usermanUrl || portalConfig.usermanUrl || 'http://10.10.10.1/userman'
  );
  const [version, setVersion] = useState<'auto' | 'v7' | 'v6'>(
    () => adminVault.usermanVersion || 'auto'
  );
  const [transport, setTransport] = useState<'api' | 'rest'>('api');
  const [apiPort, setApiPort] = useState(
    () => String(adminVault.mikrotikPort || portalConfig.routerApiPort || 8728)
  );
  const [username, setUsername] = useState(
    () =>
      (adminVault.usermanUseSameCreds
        ? adminVault.mikrotikUsername
        : adminVault.usermanUsername) || 'admin'
  );
  const [password, setPassword] = useState(
    () =>
      (adminVault.usermanUseSameCreds
        ? adminVault.mikrotikPassword
        : adminVault.usermanPassword) || ''
  );
  const [showPassword, setShowPassword] = useState(false);
  const [useLocalBridge, setUseLocalBridge] = useState(false);
  const [localBridgeUrl, setLocalBridgeUrl] = useState('http://127.0.0.1:8787');
  const [syncingPortal, setSyncingPortal] = useState(false);
  const autoConnectTriedRef = useRef(false);
  const vaultConfigured = isAdminVaultConfigured(adminVault);

  // Session state
  const [sessionToken, setSessionToken] = useState<string | null>(null);
  const [nativeSession, setNativeSession] = useState<{ config: NativeUserManConfig; version: 'v7' | 'v6' } | null>(null);
  const [isDemoSession, setIsDemoSession] = useState(false);
  const [snapshot, setSnapshot] = useState<UserManSnapshot | null>(null);
  const [loading, setLoading] = useState(false);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [isPrivateLanError, setIsPrivateLanError] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  // Sub-tabs & Filters
  const [tab, setTab] = useState<UmTab>('users');
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'disabled'>('all');
  const [profileFilter, setProfileFilter] = useState<string>('all');
  const [usersPage, setUsersPage] = useState(1);
  const USERS_PAGE_SIZE = 50;

  // Add / Edit User Modal
  const [userModalOpen, setUserModalOpen] = useState(false);
  const [editingUser, setEditingUser] = useState<UserManUser | null>(null);
  const [selectedUserId, setSelectedUserId] = useState<string | null>(null);
  const [cpeTarget, setCpeTarget] = useState<{ ip: string; label: string } | null>(null);
  const [uName, setUName] = useState('');
  const [uPass, setUPass] = useState('');
  const [uFirstName, setUFirstName] = useState('');
  const [uLastName, setULastName] = useState('');
  const [uPhone, setUPhone] = useState('');
  const [uLocation, setULocation] = useState('');
  const [uGroup, setUGroup] = useState('default');
  const [uProfile, setUProfile] = useState('');
  const [uShared, setUShared] = useState('1');
  const [uComment, setUComment] = useState('');
  const [uRenewOnProfileChange, setURenewOnProfileChange] = useState(true);

  // Quick Renew Package Modal
  const [renewTarget, setRenewTarget] = useState<UserManUser | null>(null);
  const [renewProfile, setRenewProfile] = useState('');
  const [renewDisconnect, setRenewDisconnect] = useState(true);

  // Batch Voucher Modal
  const [voucherModalOpen, setVoucherModalOpen] = useState(false);
  const [vCount, setVCount] = useState('5');
  const [vPrefix, setVPrefix] = useState('NW-');
  const [vLen, setVLen] = useState('6');
  const [vProfile, setVProfile] = useState('');
  const [vGroup, setVGroup] = useState('Vouchers');
  const [vComment, setVComment] = useState('دفعة كروت جديدة');
  const [generatedBatch, setGeneratedBatch] = useState<Array<{ username: string; password: string }>>([]);

  // Add Profile Modal
  const [profileModalOpen, setProfileModalOpen] = useState(false);
  const [pName, setPName] = useState('');
  const [pDisplay, setPDisplay] = useState('');
  const [pValidity, setPValidity] = useState('30d');
  const [pPrice, setPPrice] = useState('100');
  const [pRateLimit, setPRateLimit] = useState('4M/10M');

  const apiBase = resolveApiBaseUrl(useLocalBridge, localBridgeUrl);
  const usingNativeDirect = shouldUseDirectNativeNetwork(useLocalBridge);

  const showToast = (msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast(null), 4500);
  };

  const handleSyncToCustomerPortal = async () => {
    if (!snapshot || snapshot.users.length === 0) return;
    setSyncingPortal(true);
    try {
      const profiles = snapshot.users.map((u) =>
        buildPortalProfileFromUserMan(u, snapshot, portalConfig)
      );
      const res = await syncPortalProfilesBatch(profiles);
      const catRes =
        snapshot.profiles.length > 0
          ? await syncCatalogFromMikrotikProfiles(snapshot.profiles)
          : null;
      const modeDesc =
        portalConfig.defaultPasswordMode === 'fixed'
          ? `بكلمة المرور الموحّدة (${portalConfig.defaultFixedPassword})`
          : 'بنفس اسم المستخدم';
      const catalogNote =
        catRes && catRes.total > 0
          ? catRes.added > 0
            ? ` وتحديث كتالوج الباقات (+${catRes.added} باقة جديدة)`
            : ' ومزامنة كتالوج الباقات'
          : '';
      if (res.cloudSynced) {
        showToast(
          `تمت مزامنة ورفع ${res.synced} مشترك${catalogNote} إلى Firebase وبوابة العملاء ${modeDesc}!`
        );
      } else if (res.cloudError) {
        setErrorMsg(`تم الحفظ محلياً فقط (${res.synced} مشترك) — تعذر الرفع إلى Firebase: ${res.cloudError}`);
      } else {
        showToast(`تمت مزامنة ${res.synced} مشترك${catalogNote} إلى بوابة العملاء ${modeDesc}.`);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'تعذر مزامنة المشتركين لبوابة العملاء.');
    } finally {
      setSyncingPortal(false);
    }
  };

  useEffect(() => {
    if (snapshot) return;
    if (adminVault.usermanUrl) setUrl(adminVault.usermanUrl);
    if (adminVault.usermanVersion) setVersion(adminVault.usermanVersion);
    if (adminVault.mikrotikPort) setApiPort(String(adminVault.mikrotikPort));
    const savedUser = adminVault.usermanUseSameCreds
      ? adminVault.mikrotikUsername
      : adminVault.usermanUsername;
    const savedPass = adminVault.usermanUseSameCreds
      ? adminVault.mikrotikPassword
      : adminVault.usermanPassword;
    if (savedUser) setUsername(savedUser);
    if (savedPass) setPassword(savedPass);
  }, [adminVault.savedAt]);

  const executeConnect = async () => {
    setErrorMsg(null);
    setIsPrivateLanError(false);

    if (!url.trim()) {
      setErrorMsg('يرجى إدخال رابط اليوزر مانجر (مثال: http://197.x.x.x/userman).');
      return;
    }
    if (!username.trim()) {
      setErrorMsg('يرجى إدخال اسم المستخدم.');
      return;
    }

    setLoading(true);
    try {
      const parsedPort = Number(apiPort) || 8728;
      const useApiTls = adminVault.mikrotikProtocol === 'api-ssl' || parsedPort === 8729;
      if (usingNativeDirect) {
        const parsed = parseUserManUrlClient(url.trim());
        const cfg: NativeUserManConfig = {
          url: parsed.normalizedUrl,
          host: parsed.host,
          webPort: parsed.webPort,
          apiPort: parsedPort,
          basePath: parsed.basePath,
          useHttps: parsed.useHttps,
          useApiTls,
          username: username.trim(),
          password,
          preferredVersion: version,
          transport,
        };
        const res = await nativeConnectUserManager(cfg);
        setNativeSession({ config: cfg, version: res.version });
        setSessionToken('native-um-direct');
        setIsDemoSession(false);
        setSnapshot(res.snapshot);
        const firstProfile = res.snapshot.profiles?.[0]?.name ?? '';
        setUProfile(firstProfile);
        setVProfile(firstProfile);
        void saveAdminVault({
          ...adminVault,
          usermanUrl: url.trim(),
          usermanVersion: version,
          mikrotikPort: parsedPort,
          ...(adminVault.usermanUseSameCreds
            ? { mikrotikUsername: username.trim(), mikrotikPassword: password }
            : { usermanUsername: username.trim(), usermanPassword: password }),
          setupCompleted: true,
        });
        showToast(`تم الاتصال المباشر من الهاتف باليوزر مانجر (RouterOS ${res.version}) بنجاح.`);
        return;
      }

      const res = await fetch(`${apiBase}/api/userman/connect`, {
        method: 'POST',
        headers: await buildBackendApiHeaders(),
        body: JSON.stringify({
          url: url.trim(),
          version,
          transport,
          apiPort: parsedPort,
          useApiTls,
          username: username.trim(),
          password,
          insecureTls: true,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setIsPrivateLanError(Boolean(data.isPrivateLan));
        throw new Error(data.error || 'تعذر الاتصال باليوزر مانجر.');
      }
      setNativeSession(null);
      setSessionToken(data.sessionToken);
      setIsDemoSession(false);
      setSnapshot(data.snapshot);
      const firstProfile = data.snapshot?.profiles?.[0]?.name ?? '';
      setUProfile(firstProfile);
      setVProfile(firstProfile);
      void saveAdminVault({
        ...adminVault,
        usermanUrl: url.trim(),
        usermanVersion: version,
        mikrotikPort: parsedPort,
        ...(adminVault.usermanUseSameCreds
          ? { mikrotikUsername: username.trim(), mikrotikPassword: password }
          : { usermanUsername: username.trim(), usermanPassword: password }),
        setupCompleted: true,
      });
      showToast(`تم الاتصال باليوزر مانجر (RouterOS ${data.version}) بنجاح.`);
    } catch (err) {
      setErrorMsg(formatConnectionError(err, { useLocalBridge, localBridgeUrl }));
    } finally {
      setLoading(false);
    }
  };

  const handleConnect = async (e: React.FormEvent) => {
    e.preventDefault();
    await executeConnect();
  };

  useEffect(() => {
    if (
      autoConnectTriedRef.current ||
      !adminVault.autoConnectOnOpen ||
      !vaultConfigured ||
      !usingNativeDirect ||
      snapshot ||
      loading
    ) {
      return;
    }
    autoConnectTriedRef.current = true;
    void executeConnect();
  }, [adminVault.autoConnectOnOpen, vaultConfigured, usingNativeDirect]);

  const handleStartDemo = () => {
    setErrorMsg(null);
    setIsPrivateLanError(false);
    const demo = createDemoUserManSnapshot(url.trim() || 'https://core-main.sn.mynetname.net/userman');
    setSnapshot(demo);
    setIsDemoSession(true);
    setSessionToken('demo-um-session');
    setUProfile(demo.profiles[0]?.name ?? '');
    setVProfile(demo.profiles[3]?.name ?? demo.profiles[0]?.name ?? '');
    showToast('تم فتح محاكاة اليوزر مانجر بكامل صلاحيات القراءة والتعديل وتوليد الكروت.');
  };

  const handleRefresh = async () => {
    if (!snapshot) return;
    if (isDemoSession) {
      setSnapshot((prev) => (prev ? { ...prev, fetchedAt: new Date().toISOString() } : prev));
      showToast('تم تحديث بيانات اليوزر مانجر.');
      return;
    }
    if (!sessionToken) return;
    setLoading(true);
    setErrorMsg(null);
    try {
      if (nativeSession) {
        const snap = await nativeFetchUserManagerSnapshot(nativeSession.config, nativeSession.version);
        setSnapshot(snap);
        showToast('تم تحديث قائمة المشتركين والباقات والجلسات.');
        return;
      }
      const res = await fetch(`${apiBase}/api/userman/data`, {
        method: 'POST',
        headers: await buildBackendApiHeaders({
          Authorization: `Bearer ${sessionToken}`,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'تعذر تحديث بيانات اليوزر مانجر.');
      setSnapshot(data.snapshot);
      showToast('تم تحديث قائمة المشتركين والباقات والجلسات.');
    } catch (err) {
      setErrorMsg(formatConnectionError(err, { useLocalBridge, localBridgeUrl }));
    } finally {
      setLoading(false);
    }
  };

  const handleDisconnect = () => {
    if (!isDemoSession && !nativeSession && sessionToken) {
      void buildBackendApiHeaders({ Authorization: `Bearer ${sessionToken}` }).then((headers) =>
        fetch(`${apiBase}/api/userman/disconnect`, {
          method: 'POST',
          headers,
        }).catch(() => undefined)
      );
    }
    setNativeSession(null);
    setSessionToken(null);
    setIsDemoSession(false);
    setSnapshot(null);
    setPassword(
      (adminVault.usermanUseSameCreds
        ? adminVault.mikrotikPassword
        : adminVault.usermanPassword) || ''
    );
    setGeneratedBatch([]);
  };

  const runAction = async (
    action: string,
    params: Record<string, unknown>,
    key: string
  ): Promise<{ generated?: Array<{ username: string; password: string }> }> => {
    setBusyKey(key);
    setErrorMsg(null);
    try {
      if (isDemoSession) {
        const generated =
          action === 'generate_vouchers'
            ? generateLocalDemoVouchers(
                Number(params.count || 5),
                String(params.prefix || 'NW-'),
                Number(params.length || 6)
              )
            : undefined;
        setSnapshot((prev) => {
          if (!prev) return prev;
          if (action === 'add_user') {
            const fn = String(params.firstName || '').trim();
            const ln = String(params.lastName || '').trim();
            const full = [fn, ln].filter(Boolean).join(' ').trim() || String(params.comment || '').trim();
            const profObj = prev.profiles.find((p) => p.name === String(params.profile || 'default'));
            const nextUser: UserManUser = {
              id: `*UM${Date.now().toString(36)}`,
              name: String(params.name),
              password: String(params.password || '••••••'),
              firstName: fn,
              lastName: ln,
              fullName: full,
              phone: String(params.phone || ''),
              location: String(params.location || ''),
              group: String(params.group || 'default'),
              profile: String(params.profile || 'default'),
              sharedUsers: Number(params.sharedUsers || 1),
              disabled: false,
              uptimeUsed: '0s',
              downloadUsed: 0,
              uploadUsed: 0,
              downloadLimit: profObj?.downloadLimit ?? 0,
              uploadLimit: profObj?.uploadLimit ?? 0,
              transferLimit: profObj?.transferLimit ?? 0,
              uptimeLimit: profObj?.uptimeLimit || profObj?.validity || '',
              rateLimit: profObj?.rateLimit || '',
              comment: String(params.comment || ''),
              state: 'active',
            };
            return { ...prev, users: [nextUser, ...prev.users] };
          }
          if (action === 'update_user') {
            let targetUsername = String(params.name || '').trim();
            let shouldDisconnect = false;
            const nextUsers = prev.users.map((u) => {
              if (u.id !== params.id) return u;
              targetUsername = u.name;
              const fn = params.firstName !== undefined ? String(params.firstName).trim() : u.firstName || '';
              const ln = params.lastName !== undefined ? String(params.lastName).trim() : u.lastName || '';
              const cm = params.comment !== undefined ? String(params.comment).trim() : u.comment;
              const full = [fn, ln].filter(Boolean).join(' ').trim() || cm || u.fullName || '';
              const nextProfile = params.profile ? String(params.profile) : u.profile;
              const profObj = prev.profiles.find((p) => p.name === nextProfile);
              const didRenew = Boolean(params.renewOnProfileChange && nextProfile && nextProfile !== u.profile);
              if (didRenew) shouldDisconnect = true;
              return {
                ...u,
                password: params.password ? String(params.password) : u.password,
                firstName: fn,
                lastName: ln,
                fullName: full,
                phone: params.phone !== undefined ? String(params.phone) : u.phone,
                location: params.location !== undefined ? String(params.location) : u.location,
                group: params.group ? String(params.group) : u.group,
                profile: nextProfile,
                sharedUsers: params.sharedUsers !== undefined ? Number(params.sharedUsers) : u.sharedUsers,
                comment: cm,
                disabled: didRenew ? false : u.disabled,
                state: didRenew ? 'active' : u.state,
                uptimeUsed: didRenew ? '0s' : u.uptimeUsed,
                downloadUsed: didRenew ? 0 : u.downloadUsed,
                uploadUsed: didRenew ? 0 : u.uploadUsed,
                rateLimit: profObj?.rateLimit || u.rateLimit,
                transferLimit: profObj?.transferLimit ?? u.transferLimit,
                downloadLimit: profObj?.downloadLimit ?? u.downloadLimit,
                uploadLimit: profObj?.uploadLimit ?? u.uploadLimit,
                uptimeLimit: profObj?.uptimeLimit || profObj?.validity || u.uptimeLimit,
              };
            });
            return {
              ...prev,
              users: nextUsers,
              sessions: shouldDisconnect && targetUsername
                ? prev.sessions.filter((s) => s.user.toLowerCase() !== targetUsername.toLowerCase())
                : prev.sessions,
            };
          }
          if (action === 'toggle_user') {
            const disabled = Boolean(params.disabled);
            const targetUser = prev.users.find(
              (u) => u.id === params.id || (params.name && u.name.toLowerCase() === String(params.name).toLowerCase())
            );
            const targetName = String(params.name || targetUser?.name || '').toLowerCase();
            return {
              ...prev,
              users: prev.users.map((u) =>
                u.id === params.id ? { ...u, disabled, state: disabled ? 'disabled' : 'active' } : u
              ),
              sessions:
                disabled && targetName
                  ? prev.sessions.filter((s) => s.user.toLowerCase() !== targetName)
                  : prev.sessions,
            };
          }
          if (action === 'reset_counters') {
            const targetUser = prev.users.find((u) => u.id === params.id || (params.name && u.name === params.name));
            const disconnect = params.disconnectSession !== false;
            return {
              ...prev,
              users: prev.users.map((u) =>
                u.id === params.id || (params.name && u.name === params.name)
                  ? { ...u, uptimeUsed: '0s', downloadUsed: 0, uploadUsed: 0 }
                  : u
              ),
              sessions:
                disconnect && targetUser
                  ? prev.sessions.filter((s) => s.user.toLowerCase() !== targetUser.name.toLowerCase())
                  : prev.sessions,
            };
          }
          if (action === 'renew_package') {
            const targetUser = prev.users.find((u) => u.id === params.id || (params.name && u.name === params.name));
            const nextProfile = String(params.profile || targetUser?.profile || '').trim();
            const profObj = prev.profiles.find((p) => p.name === nextProfile);
            const disconnect = params.disconnectSession !== false;
            return {
              ...prev,
              users: prev.users.map((u) => {
                if (u.id !== params.id && !(params.name && u.name === params.name)) return u;
                return {
                  ...u,
                  profile: nextProfile || u.profile,
                  disabled: false,
                  state: 'active',
                  uptimeUsed: '0s',
                  downloadUsed: 0,
                  uploadUsed: 0,
                  rateLimit: profObj?.rateLimit || u.rateLimit,
                  transferLimit: profObj?.transferLimit ?? u.transferLimit,
                  downloadLimit: profObj?.downloadLimit ?? u.downloadLimit,
                  uploadLimit: profObj?.uploadLimit ?? u.uploadLimit,
                  uptimeLimit: profObj?.uptimeLimit || profObj?.validity || u.uptimeLimit,
                };
              }),
              sessions:
                disconnect && targetUser
                  ? prev.sessions.filter((s) => s.user.toLowerCase() !== targetUser.name.toLowerCase())
                  : prev.sessions,
            };
          }
          if (action === 'delete_user') {
            return { ...prev, users: prev.users.filter((u) => u.id !== params.id) };
          }
          if (action === 'generate_vouchers' && generated) {
            const newRows: UserManUser[] = generated.map((g, i) => ({
              id: `*UMV${Date.now().toString(36)}_${i}`,
              name: g.username,
              password: g.password,
              group: String(params.group || 'Vouchers'),
              profile: String(params.profile || 'default'),
              sharedUsers: 1,
              disabled: false,
              uptimeUsed: '0s',
              downloadUsed: 0,
              uploadUsed: 0,
              comment: String(params.comment || 'دفعة كروت'),
              state: 'active',
            }));
            return { ...prev, users: [...newRows, ...prev.users] };
          }
          if (action === 'add_profile') {
            return {
              ...prev,
              profiles: [
                {
                  id: `*P${Date.now().toString(36)}`,
                  name: String(params.name),
                  nameForUsers: String(params.nameForUsers || params.name),
                  validity: String(params.validity || '30d'),
                  price: Number(params.price || 0),
                  startsWhen: 'assigned',
                  rateLimit: String(params.rateLimit || ''),
                  overrideSharedUsers: '1',
                },
                ...prev.profiles,
              ],
            };
          }
          if (action === 'delete_profile') {
            return { ...prev, profiles: prev.profiles.filter((p) => p.id !== params.id) };
          }
          if (action === 'close_session') {
            return { ...prev, sessions: prev.sessions.filter((s) => s.id !== params.id) };
          }
          return prev;
        });
        if (action === 'renew_package') {
          showToast('تم تجديد الباقة وتصفير عدادات التحميل والرفع وفصل الجلسة بنجاح.');
        } else if (action === 'reset_counters') {
          showToast('تم تصفير عدادات التحميل والرفع وفصل الجلسة النشطة.');
        } else {
          showToast('تم تنفيذ التعديل في اليوزر مانجر بنجاح.');
        }
        return { generated };
      }

      const syncAffectedSubscriberToPortal = (nextSnap: UserManSnapshot | undefined) => {
        if (!nextSnap) return;
        if (
          action !== 'renew_package' &&
          action !== 'reset_counters' &&
          action !== 'update_user' &&
          action !== 'add_user' &&
          action !== 'toggle_user'
        )
          return;
        const targetId = String(params.id || '').trim();
        const targetName = String(params.name || '').trim().toLowerCase();
        const freshUser = nextSnap.users.find(
          (u) => (targetId && u.id === targetId) || (targetName && u.name.toLowerCase() === targetName)
        );
        if (freshUser) {
          const rebuilt = buildPortalProfileFromUserMan(freshUser, nextSnap, portalConfig);
          const existing = portalProfiles.find(
            (p) => p.umUsername.toLowerCase() === freshUser.name.toLowerCase()
          );
          const adminChangedState =
            action === 'toggle_user' ||
            (action === 'update_user' && params.disabled !== undefined) ||
            action === 'renew_package';
          const effectiveValidity =
            pickEffectiveValidity(rebuilt.validity, existing?.validity, '30d') || '30d';
          const sameProfile =
            !rebuilt.profile ||
            !existing?.profile ||
            rebuilt.profile.trim().toLowerCase() === existing.profile.trim().toLowerCase();
          let resolvedEndTime =
            rebuilt.endTime && rebuilt.endTime !== 'غير محدد' ? rebuilt.endTime : '';
          if (!resolvedEndTime && action === 'renew_package') {
            resolvedEndTime = isUnlimitedExpiryLiteral(effectiveValidity)
              ? 'unlimited'
              : computeEndTimeFromDuration(effectiveValidity, Date.now()) ||
                computeEndTimeFromDuration('30d', Date.now()) ||
                '';
          } else if (!resolvedEndTime && sameProfile && existing?.endTime) {
            resolvedEndTime = existing.endTime;
          }
          const merged = {
            ...(existing || rebuilt),
            ...rebuilt,
            validity: effectiveValidity,
            endTime: resolvedEndTime,
            accessKey: existing?.accessKey || rebuilt.accessKey,
            phone: rebuilt.phone || existing?.phone || '',
            location: rebuilt.location || existing?.location || '',
            comment: rebuilt.comment || existing?.comment || '',
            lat: existing?.lat,
            lng: existing?.lng,
            enabled: existing ? existing.enabled : rebuilt.enabled,
            customerPaused: adminChangedState
              ? false
              : rebuilt.status === 'disabled' && Boolean(existing?.customerPaused),
          };
          void savePortalProfile(merged);
        }
      };

      if (nativeSession) {
        const res = await nativeExecuteUserManagerAction(
          nativeSession.config,
          nativeSession.version,
          action,
          params
        );
        setSnapshot(res.snapshot);
        syncAffectedSubscriberToPortal(res.snapshot);
        showToast(res.message);
        return { generated: res.generated };
      }

      if (!sessionToken) return {};
      const res = await fetch(`${apiBase}/api/userman/action`, {
        method: 'POST',
        headers: await buildBackendApiHeaders({
          Authorization: `Bearer ${sessionToken}`,
        }),
        body: JSON.stringify({ action, params }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'تعذر تنفيذ الإجراء في اليوزر مانجر.');
      setSnapshot(data.snapshot);
      syncAffectedSubscriberToPortal(data.snapshot);
      showToast(data.message || 'تم تنفيذ التعديل بنجاح.');
      return { generated: data.generated };
    } catch (err) {
      setErrorMsg(formatConnectionError(err, { useLocalBridge, localBridgeUrl }));
      return {};
    } finally {
      setBusyKey(null);
    }
  };

  const openAddUserModal = () => {
    setEditingUser(null);
    setUName('');
    setUPass('');
    setUFirstName('');
    setULastName('');
    setUPhone('');
    setULocation('');
    setUGroup('default');
    setUProfile(snapshot?.profiles[0]?.name ?? 'default');
    setUShared('1');
    setUComment('');
    setUserModalOpen(true);
  };

  const openEditUserModal = (user: UserManUser) => {
    setEditingUser(user);
    setUName(user.name);
    setUPass('');
    setUFirstName(user.firstName || (user.fullName && !user.lastName ? user.fullName : ''));
    setULastName(user.lastName || '');
    setUPhone(user.phone || '');
    setULocation(user.location || '');
    setUGroup(user.group);
    setUProfile(user.profile);
    setUShared(String(user.sharedUsers));
    setUComment(user.comment);
    setURenewOnProfileChange(true);
    setUserModalOpen(true);
  };

  const openRenewModal = (user: UserManUser) => {
    setRenewTarget(user);
    setRenewProfile(user.profile || snapshot?.profiles[0]?.name || '');
    setRenewDisconnect(true);
  };

  const exportCsv = (rows: Array<Array<string | number>>, filename: string) => {
    const csv = rows
      .map((r) => r.map((c) => `"${String(c ?? '').replace(/"/g, '""')}"`).join(','))
      .join('\n');
    const blob = new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8' });
    const dlUrl = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = dlUrl;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(dlUrl);
  };

  const handleExportUsersCsv = () => {
    if (!snapshot) return;
    exportCsv(
      [
        ['OwnerName', 'Username', 'Password', 'Phone', 'Location', 'Group', 'Profile', 'SharedUsers', 'State', 'UptimeUsed', 'DownloadBytes', 'UploadBytes', 'Comment'],
        ...snapshot.users.map((u) => [
          u.fullName || [u.firstName, u.lastName].filter(Boolean).join(' '),
          u.name,
          u.password,
          u.phone || '',
          u.location || '',
          u.group,
          u.profile,
          u.sharedUsers,
          u.state,
          u.uptimeUsed,
          u.downloadUsed,
          u.uploadUsed,
          u.comment,
        ]),
      ],
      'userman-users.csv'
    );
    showToast('تم تصدير قائمة المشتركين بصيغة CSV.');
  };

  const q = search.trim().toLowerCase();
  const filteredUsers = useMemo(
    () =>
      (snapshot?.users ?? []).filter((u) => {
        if (statusFilter === 'active' && u.disabled) return false;
        if (statusFilter === 'disabled' && !u.disabled) return false;
        if (profileFilter !== 'all' && u.profile !== profileFilter) return false;
        if (!q) return true;
        return (
          u.name.toLowerCase().includes(q) ||
          (u.fullName || '').toLowerCase().includes(q) ||
          (u.firstName || '').toLowerCase().includes(q) ||
          (u.lastName || '').toLowerCase().includes(q) ||
          (u.phone || '').toLowerCase().includes(q) ||
          (u.location || '').toLowerCase().includes(q) ||
          u.group.toLowerCase().includes(q) ||
          u.profile.toLowerCase().includes(q) ||
          u.comment.toLowerCase().includes(q)
        );
      }),
    [snapshot, statusFilter, profileFilter, q]
  );

  const activeSessionCountByUser = useMemo(() => {
    const counts = new Map<string, number>();
    for (const s of snapshot?.sessions ?? []) {
      if (s.active && s.user) {
        counts.set(s.user, (counts.get(s.user) ?? 0) + 1);
      }
    }
    return counts;
  }, [snapshot?.sessions]);

  const totalUserPages = Math.max(1, Math.ceil(filteredUsers.length / USERS_PAGE_SIZE));
  const safeUsersPage = Math.min(usersPage, totalUserPages);
  const pagedUsers = useMemo(
    () => filteredUsers.slice((safeUsersPage - 1) * USERS_PAGE_SIZE, safeUsersPage * USERS_PAGE_SIZE),
    [filteredUsers, safeUsersPage]
  );

  useEffect(() => {
    setUsersPage(1);
  }, [search, statusFilter, profileFilter]);

  const selectedUser = useMemo(
    () => (selectedUserId && snapshot ? snapshot.users.find((u) => u.id === selectedUserId) ?? null : null),
    [selectedUserId, snapshot]
  );

  return (
    <div className="space-y-5">
      {toast && (
        <div
          role="status"
          className="rounded-lg border border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/50 px-4 py-2.5 text-sm font-medium text-emerald-800 dark:text-emerald-200 flex items-center justify-between gap-2"
        >
          <span>{toast}</span>
          <button type="button" onClick={() => setToast(null)} aria-label="إغلاق الإشعار">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {!snapshot ? (
        <div className="grid grid-cols-1 xl:grid-cols-3 gap-5">
          <form
            onSubmit={handleConnect}
            className="xl:col-span-2 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 sm:p-6 space-y-5"
          >
            <div>
              <h2 className="text-lg font-bold text-slate-900 dark:text-white flex items-center gap-2">
                <CreditCard className="w-5 h-5 text-sky-600 dark:text-sky-400" />
                إدارة اليوزر مانجر (MikroTik User Manager)
              </h2>
              <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">
                أدخل رابط اليوزر مانجر الخاص بالميكروتيك وبيانات الدخول لقراءة المشتركين والكروت والباقات والجلسات والتعديل عليها بالكامل (إضافة، تعديل، تفعيل/تعطيل، تصفير، توليد كروت).
              </p>
            </div>

            {errorMsg && (
              <div
                role="alert"
                className="rounded-lg border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 px-4 py-3 text-sm text-rose-700 dark:text-rose-300 space-y-2"
              >
                <p className="font-medium">{errorMsg}</p>
                {isPrivateLanError && (
                  <p className="text-xs text-slate-700 dark:text-slate-300">
                    للوصول لرابط يوزر مانجر على شبكة محلية، افتح تطبيق <strong>Mossad Net</strong> على هاتف الأندرويد المتصل بنفس شبكة الواي فاي للاتصال المباشر.
                  </p>
                )}
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="sm:col-span-2">
                <label htmlFor="um-url" className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                  رابط اليوزر مانجر (User Manager URL)
                </label>
                <div className="relative">
                  <Globe className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    id="um-url"
                    type="text"
                    dir="ltr"
                    value={url}
                    onChange={(e) => setUrl(e.target.value)}
                    placeholder="https://myrouter.sn.mynetname.net/userman أو http://197.x.x.x:8080/um"
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3.5 py-2.5 pl-10 text-sm font-mono-num text-left focus:outline-none focus:ring-2 focus:ring-sky-500"
                  />
                </div>
              </div>

              <div>
                <label htmlFor="um-version" className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                  إصدار اليوزر مانجر
                </label>
                <select
                  id="um-version"
                  value={version}
                  onChange={(e) => setVersion(e.target.value as 'auto' | 'v7' | 'v6')}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3.5 py-2.5 text-sm"
                >
                  <option value="auto">كشف تلقائي (RouterOS v7 / v6)</option>
                  <option value="v7">RouterOS v7 (/user-manager)</option>
                  <option value="v6">RouterOS v6 (/tool/user-manager)</option>
                </select>
              </div>

              <div>
                <label htmlFor="um-transport" className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                  بروتوكول الإدارة
                </label>
                <select
                  id="um-transport"
                  value={transport}
                  onChange={(e) => setTransport(e.target.value as 'api' | 'rest')}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3.5 py-2.5 text-sm"
                >
                  <option value="api">RouterOS API (يدعم v6 و v7)</option>
                  <option value="rest">RouterOS v7 REST API (عبر نفس منفذ الرابط)</option>
                </select>
              </div>

              {transport === 'api' && (
                <div>
                  <label htmlFor="um-api-port" className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                    منفذ RouterOS API
                  </label>
                  <input
                    id="um-api-port"
                    type="number"
                    min={1}
                    max={65535}
                    dir="ltr"
                    value={apiPort}
                    onChange={(e) => setApiPort(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3.5 py-2.5 text-sm font-mono-num text-left"
                  />
                </div>
              )}

              <div>
                <label htmlFor="um-user" className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                  اسم المستخدم (Username)
                </label>
                <input
                  id="um-user"
                  type="text"
                  dir="ltr"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3.5 py-2.5 text-sm font-mono-num text-left"
                />
              </div>

              <div className={transport === 'rest' ? '' : 'sm:col-span-2'}>
                <label htmlFor="um-pass" className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                  كلمة المرور (Password)
                </label>
                <div className="relative">
                  <input
                    id="um-pass"
                    type={showPassword ? 'text' : 'password'}
                    dir="ltr"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="••••••••"
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3.5 py-2.5 pl-10 text-sm font-mono-num text-left"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((s) => !s)}
                    aria-label={showPassword ? 'إخفاء كلمة المرور' : 'إظهار كلمة المرور'}
                    className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
                  >
                    {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>
            </div>

            {usingNativeDirect && (
              <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-2.5 text-xs text-emerald-700 dark:text-emerald-300 flex items-center gap-2">
                <ShieldCheck className="w-4 h-4 shrink-0" />
                <span>
                  <strong>الاتصال المباشر من الهاتف مفعّل:</strong> أدخل رابط اليوزر مانجر المحلي مباشرة (مثل <span dir="ltr" className="font-mono-num">http://192.168.88.1/userman</span>) وسيتصل التطبيق مباشرة من هاتفك.
                </span>
              </div>
            )}

            {vaultConfigured && (
              <div className="rounded-lg border border-sky-200 dark:border-sky-800/70 bg-sky-50/70 dark:bg-sky-950/30 px-3.5 py-2 text-xs text-sky-800 dark:text-sky-200 flex items-center gap-2">
                <ShieldCheck className="w-4 h-4 text-sky-600 dark:text-sky-400 shrink-0" />
                <span>
                  تمت تعبئة رابط وبيانات اليوزر مانجر تلقائياً من تبويب <strong>«الإعداد والربط»</strong> — اضغط اتصال مباشرة.
                </span>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
              <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                <ShieldCheck className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                <span>بيانات الاتصال محفوظة سحابياً في خزنة الإدارة المحمية (Admin-only) على Firebase فتظل جاهزة تلقائياً على كل أجهزتك.</span>
              </div>
              <button
                type="submit"
                disabled={loading}
                className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-sky-600 hover:bg-sky-700 disabled:opacity-60 text-white text-sm font-semibold cursor-pointer"
              >
                <Plug className="w-4 h-4" />
                {loading ? 'جاري الاتصال باليوزر مانجر...' : 'اتصال باليوزر مانجر'}
              </button>
            </div>
          </form>

          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-3 text-xs text-slate-600 dark:text-slate-300">
            <h3 className="text-sm font-bold text-slate-900 dark:text-white">صلاحيات الإدارة المتاحة</h3>
            <ul className="space-y-2 leading-relaxed">
              <li>• <strong>قراءة وتعديل المشتركين:</strong> استعراض كل حسابات اليوزر مانجر مع الاستهلاك والباقة وتغيير كلمة المرور أو الباقة أو الملاحظة.</li>
              <li>• <strong>توليد كروت جماعي:</strong> إنشاء دفعات كروت عشوائية (حتى 50 كارت في المرة) مع تصديرها CSV للطباعة فوراً.</li>
              <li>• <strong>تصفير وتعطيل:</strong> تصفير عدادات الاستهلاك أو إيقاف/تشغيل أي مشترك بضغطة واحدة.</li>
              <li>• <strong>إدارة الباقات والجلسات:</strong> إنشاء وحذف الباقات ومراقبة الجلسات النشطة وإنهائها.</li>
            </ul>
          </div>
        </div>
      ) : (
        /* Connected User Manager Console */
        <div className="space-y-4">
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 flex flex-wrap items-center justify-between gap-4">
            <div className="flex items-center gap-3 min-w-0">
              <div className="w-10 h-10 rounded-lg bg-sky-500/15 text-sky-600 dark:text-sky-400 flex items-center justify-center shrink-0">
                <CreditCard className="w-5 h-5" />
              </div>
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-base font-bold text-slate-900 dark:text-white">
                    اليوزر مانجر ({snapshot.version === 'v7' ? 'RouterOS v7' : 'RouterOS v6'})
                  </h2>
                  <span className="text-xs font-semibold px-2 py-0.5 rounded bg-emerald-100 dark:bg-emerald-950 text-emerald-700 dark:text-emerald-300">
                    {isDemoSession ? 'محاكاة تفاعلية' : 'متصل مباشر'}
                  </span>
                </div>
                <div className="text-xs text-slate-500 dark:text-slate-400 font-mono-num truncate mt-0.5" dir="ltr">
                  {snapshot.url}
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={handleSyncToCustomerPortal}
                disabled={syncingPortal || snapshot.users.length === 0}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-violet-600 hover:bg-violet-700 disabled:opacity-60 text-white text-xs font-semibold cursor-pointer"
              >
                <UserCheck className="w-3.5 h-3.5" />
                {syncingPortal ? 'جاري المزامنة...' : 'مزامنة لبوابة العملاء'}
              </button>
              <button
                type="button"
                onClick={openAddUserModal}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-700 text-white text-xs font-semibold cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                إضافة مشترك
              </button>
              <button
                type="button"
                onClick={() => {
                  setGeneratedBatch([]);
                  setVoucherModalOpen(true);
                }}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold cursor-pointer"
              >
                <Ticket className="w-3.5 h-3.5" />
                توليد كروت جماعي
              </button>
              <button
                type="button"
                onClick={handleExportUsersCsv}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                تصدير CSV
              </button>
              <button
                type="button"
                onClick={handleRefresh}
                disabled={loading}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
                تحديث
              </button>
              <button
                type="button"
                onClick={handleDisconnect}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-rose-200 dark:border-rose-800 text-rose-600 dark:text-rose-400 text-xs font-semibold hover:bg-rose-50 dark:hover:bg-rose-950/40 cursor-pointer"
              >
                <Unplug className="w-3.5 h-3.5" />
                قطع الاتصال
              </button>
            </div>
          </div>

          {/* Summary KPIs */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
              <div className="text-xs text-slate-500">إجمالي المشتركين والكروت</div>
              <div className="text-2xl font-bold font-mono-num text-slate-900 dark:text-white mt-1" data-testid="um-total-users">
                {snapshot.users.length}
              </div>
            </div>
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
              <div className="text-xs text-slate-500">الحسابات الفعّالة</div>
              <div className="text-2xl font-bold font-mono-num text-emerald-600 dark:text-emerald-400 mt-1">
                {snapshot.users.filter((u) => !u.disabled).length}
              </div>
            </div>
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
              <div className="text-xs text-slate-500">الباقات المعرّفة</div>
              <div className="text-2xl font-bold font-mono-num text-sky-600 dark:text-sky-400 mt-1">
                {snapshot.profiles.length}
              </div>
            </div>
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
              <div className="text-xs text-slate-500">الجلسات النشطة</div>
              <div className="text-2xl font-bold font-mono-num text-amber-600 dark:text-amber-400 mt-1">
                {snapshot.sessions.filter((s) => s.active).length}
              </div>
            </div>
          </div>

          {errorMsg && (
            <div role="alert" className="rounded-lg border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 px-4 py-2.5 text-sm text-rose-700 dark:text-rose-300">
              {errorMsg}
            </div>
          )}

          {/* Tabs */}
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 dark:border-slate-800 pb-3">
            <div className="flex flex-wrap items-center gap-1.5" role="tablist" aria-label="أقسام اليوزر مانجر">
              {(
                [
                  { id: 'users', label: 'المشتركون والكروت', count: snapshot.users.length, icon: Users },
                  { id: 'profiles', label: 'الباقات والأسعار', count: snapshot.profiles.length, icon: Layers },
                  { id: 'limitations', label: 'الليمتس (Limitations)', count: snapshot.limitations?.length ?? 0, icon: Gauge },
                  { id: 'sessions', label: 'الجلسات', count: snapshot.sessions.length, icon: Power },
                  { id: 'routers', label: 'الراوترات (NAS)', count: snapshot.routers.length, icon: Router },
                ] as const
              ).map((item) => {
                const Icon = item.icon;
                const active = tab === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => setTab(item.id)}
                    className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold cursor-pointer ${
                      active
                        ? 'bg-sky-600 text-white'
                        : 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                    }`}
                  >
                    <Icon className="w-3.5 h-3.5" />
                    <span>{item.label}</span>
                    <span className={`font-mono-num text-[11px] px-1.5 rounded ${active ? 'bg-white/20 text-white' : 'bg-slate-100 dark:bg-slate-800 text-slate-500'}`}>
                      {item.count}
                    </span>
                  </button>
                );
              })}
            </div>

            {tab === 'users' && (
              <div className="flex flex-wrap items-center gap-2">
                <select
                  aria-label="تصفية حسب الحالة"
                  value={statusFilter}
                  onChange={(e) => setStatusFilter(e.target.value as 'all' | 'active' | 'disabled')}
                  className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs"
                >
                  <option value="all">كل الحالات</option>
                  <option value="active">فعّال</option>
                  <option value="disabled">معطّل</option>
                </select>
                <select
                  aria-label="تصفية حسب الباقة"
                  value={profileFilter}
                  onChange={(e) => setProfileFilter(e.target.value)}
                  className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs"
                >
                  <option value="all">كل الباقات</option>
                  {snapshot.profiles.map((p) => (
                    <option key={p.id} value={p.name}>{p.name}</option>
                  ))}
                </select>
                <div className="relative w-56">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="search"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="بحث باسم العميل أو اليوزر أو الهاتف..."
                    aria-label="بحث في مشتركي اليوزر مانجر"
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 pr-8 pl-3 py-1.5 text-xs"
                  />
                </div>
              </div>
            )}
          </div>

          {/* TAB 1: USERS */}
          {tab === 'users' && (
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-xs text-right">
                  <thead className="bg-slate-50 dark:bg-slate-950/70 text-slate-500 border-b border-slate-200 dark:border-slate-800">
                    <tr>
                      <th className="py-2.5 px-3">صاحب الحساب</th>
                      <th className="py-2.5 px-3">اسم المستخدم / الكارت</th>
                      <th className="py-2.5 px-3">كلمة المرور</th>
                      <th className="py-2.5 px-3">الباقة</th>
                      <th className="py-2.5 px-3">المدة</th>
                      <th className="py-2.5 px-3">الاستهلاك (DL / UL)</th>
                      <th className="py-2.5 px-3">الحالة</th>
                      <th className="py-2.5 px-3">إدارة وتعديل</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {pagedUsers.map((u) => {
                      const ownerLabel =
                        u.fullName ||
                        [u.firstName, u.lastName].filter(Boolean).join(' ') ||
                        u.comment ||
                        '—';
                      const userSessionCount = activeSessionCountByUser.get(u.name) ?? 0;
                      return (
                        <tr key={u.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/30">
                          <td className="py-2.5 px-3">
                            <button
                              type="button"
                              onClick={() => setSelectedUserId(u.id)}
                              className="text-right group cursor-pointer"
                            >
                              <div className="font-bold text-slate-900 dark:text-white group-hover:text-sky-600 dark:group-hover:text-sky-400 flex items-center gap-1.5">
                                <span>{ownerLabel}</span>
                                {userSessionCount > 0 && (
                                  <span className="w-2 h-2 rounded-full bg-emerald-500 shrink-0" title="متصل الآن" />
                                )}
                              </div>
                              {(u.phone || u.location) && (
                                <div className="text-[11px] text-slate-500 flex items-center gap-2 mt-0.5">
                                  {u.phone && <span className="font-mono-num" dir="ltr">{u.phone}</span>}
                                  {u.location && <span>{u.location}</span>}
                                </div>
                              )}
                            </button>
                          </td>
                          <td className="py-2.5 px-3">
                            <button
                              type="button"
                              onClick={() => setSelectedUserId(u.id)}
                              className="font-mono-num font-bold text-sky-700 dark:text-sky-300 hover:underline cursor-pointer"
                              dir="ltr"
                            >
                              {u.name}
                            </button>
                          </td>
                          <td className="py-2.5 px-3 font-mono-num text-slate-600 dark:text-slate-300" dir="ltr">
                            {u.password || '—'}
                          </td>
                          <td className="py-2.5 px-3">
                            <div className="font-mono-num font-semibold text-sky-600 dark:text-sky-400" dir="ltr">
                              {u.profile || '—'}
                            </div>
                            {u.rateLimit && (
                              <div className="text-[10px] font-mono-num text-slate-400" dir="ltr">
                                {u.rateLimit}
                              </div>
                            )}
                          </td>
                          <td className="py-2.5 px-3 font-mono-num" dir="ltr">{u.uptimeUsed}</td>
                          <td className="py-2.5 px-3 font-mono-num text-slate-600 dark:text-slate-300" dir="ltr">
                            {formatBytes(u.downloadUsed)} / {formatBytes(u.uploadUsed)}
                          </td>
                          <td className="py-2.5 px-3">
                            <span className={u.disabled ? 'text-rose-600 dark:text-rose-400 font-semibold' : 'text-emerald-600 dark:text-emerald-400 font-semibold'}>
                              {u.disabled ? 'معطّل' : 'فعّال'}
                            </span>
                          </td>
                          <td className="py-2.5 px-3">
                            <div className="flex items-center gap-1.5">
                              <button
                                type="button"
                                aria-label={`تجديد باقة ${u.name}`}
                                disabled={busyKey === `ren-${u.id}`}
                                onClick={() => openRenewModal(u)}
                                className="inline-flex items-center gap-1 px-2 py-1 rounded border border-emerald-300 dark:border-emerald-800 bg-emerald-50/80 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-100 dark:hover:bg-emerald-900/50 font-semibold cursor-pointer"
                              >
                                <RefreshCw className="w-3 h-3" />
                                تجديد الباقة
                              </button>
                              <button
                                type="button"
                                aria-label={`تفاصيل ${u.name}`}
                                onClick={() => setSelectedUserId(u.id)}
                                className="inline-flex items-center gap-1 px-2 py-1 rounded border border-sky-200 dark:border-sky-800 bg-sky-50/70 dark:bg-sky-950/40 text-sky-700 dark:text-sky-300 hover:bg-sky-100 dark:hover:bg-sky-900/50 font-semibold cursor-pointer"
                              >
                                <User className="w-3 h-3" />
                                التفاصيل
                              </button>
                              <button
                                type="button"
                                aria-label={`تعديل ${u.name}`}
                                onClick={() => openEditUserModal(u)}
                                className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 font-semibold cursor-pointer"
                              >
                                <Edit3 className="w-3 h-3" />
                                تعديل
                              </button>
                              <button
                                type="button"
                                disabled={busyKey === `tog-${u.id}`}
                                onClick={() => runAction('toggle_user', { id: u.id, name: u.name, disabled: !u.disabled }, `tog-${u.id}`)}
                                className="px-2 py-1 rounded border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 font-semibold cursor-pointer"
                              >
                                {u.disabled ? 'تفعيل' : 'تعطيل'}
                              </button>
                              <button
                                type="button"
                                aria-label={`تصفير استهلاك ${u.name}`}
                                title="تصفير العداد"
                                disabled={busyKey === `rst-${u.id}`}
                                onClick={() =>
                                  runAction(
                                    'reset_counters',
                                    { id: u.id, name: u.name, disconnectSession: true },
                                    `rst-${u.id}`
                                  )
                                }
                                className="p-1.5 rounded border border-slate-200 dark:border-slate-700 text-amber-600 hover:bg-amber-50 dark:hover:bg-amber-950/40 cursor-pointer"
                              >
                                <RotateCcw className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                aria-label={`حذف ${u.name}`}
                                title="حذف"
                                disabled={busyKey === `del-${u.id}`}
                                onClick={() => runAction('delete_user', { id: u.id }, `del-${u.id}`)}
                                className="p-1.5 rounded text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40 cursor-pointer"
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
              {filteredUsers.length > USERS_PAGE_SIZE && (
                <div className="px-4 py-2.5 border-t border-slate-200 dark:border-slate-800 flex items-center justify-between text-xs text-slate-600 dark:text-slate-300">
                  <span>
                    عرض {(safeUsersPage - 1) * USERS_PAGE_SIZE + 1}–{Math.min(safeUsersPage * USERS_PAGE_SIZE, filteredUsers.length)} من أصل {filteredUsers.length} مشترك
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={safeUsersPage <= 1}
                      onClick={() => setUsersPage((p) => Math.max(1, p - 1))}
                      className="px-2.5 py-1 rounded-md border border-slate-300 dark:border-slate-700 disabled:opacity-40 cursor-pointer"
                    >
                      السابق
                    </button>
                    <span className="font-mono-num">
                      {safeUsersPage} / {totalUserPages}
                    </span>
                    <button
                      type="button"
                      disabled={safeUsersPage >= totalUserPages}
                      onClick={() => setUsersPage((p) => Math.min(totalUserPages, p + 1))}
                      className="px-2.5 py-1 rounded-md border border-slate-300 dark:border-slate-700 disabled:opacity-40 cursor-pointer"
                    >
                      التالي
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* TAB 2: PROFILES */}
          {tab === 'profiles' && (
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
              <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
                <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                  الباقات والأسعار ({snapshot.profiles.length})
                </h3>
                <button
                  type="button"
                  onClick={() => setProfileModalOpen(true)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-700 text-white text-xs font-semibold cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  إضافة باقة
                </button>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-xs text-right">
                  <thead className="bg-slate-50 dark:bg-slate-950/70 text-slate-500 border-b border-slate-200 dark:border-slate-800">
                    <tr>
                      <th className="py-2.5 px-3">اسم الباقة</th>
                      <th className="py-2.5 px-3">الاسم الظاهر</th>
                      <th className="py-2.5 px-3">الصلاحية</th>
                      <th className="py-2.5 px-3">السرعة</th>
                      <th className="py-2.5 px-3">الليمت المربوط</th>
                      <th className="py-2.5 px-3">السعر</th>
                      <th className="py-2.5 px-3">إجراء</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {snapshot.profiles.map((p) => (
                      <tr key={p.id}>
                        <td className="py-2.5 px-3 font-mono-num font-bold" dir="ltr">{p.name}</td>
                        <td className="py-2.5 px-3">{p.nameForUsers}</td>
                        <td className="py-2.5 px-3 font-mono-num" dir="ltr">{p.validity}</td>
                        <td className="py-2.5 px-3 font-mono-num text-sky-600 dark:text-sky-400" dir="ltr">{p.rateLimit || '—'}</td>
                        <td className="py-2.5 px-3 font-mono-num text-amber-600 dark:text-amber-400" dir="ltr">
                          {p.limitationName || (p.transferLimit ? formatBytes(p.transferLimit) : '—')}
                        </td>
                        <td className="py-2.5 px-3 font-mono-num font-semibold">{p.price}</td>
                        <td className="py-2.5 px-3">
                          <button
                            type="button"
                            aria-label={`حذف باقة ${p.name}`}
                            onClick={() => runAction('delete_profile', { id: p.id }, `del-p-${p.id}`)}
                            className="p-1.5 rounded text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40 cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* TAB 3: LIMITATIONS */}
          {tab === 'limitations' && (
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
              <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
                <h3 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
                  <Gauge className="w-4 h-4 text-sky-500" />
                  حدود السرعة والاستهلاك — الليمتس ({snapshot.limitations?.length ?? 0})
                </h3>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-xs text-right">
                  <thead className="bg-slate-50 dark:bg-slate-950/70 text-slate-500 border-b border-slate-200 dark:border-slate-800">
                    <tr>
                      <th className="py-2.5 px-3">اسم الليمت (Limitation)</th>
                      <th className="py-2.5 px-3">سرعة التحميل / الرفع</th>
                      <th className="py-2.5 px-3">حد التحميل (DL)</th>
                      <th className="py-2.5 px-3">حد الرفع (UL)</th>
                      <th className="py-2.5 px-3">إجمالي الكوتة (Transfer)</th>
                      <th className="py-2.5 px-3">حد المدة (Uptime)</th>
                      <th className="py-2.5 px-3">المجموعة / المالك</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {(snapshot.limitations ?? []).length === 0 ? (
                      <tr>
                        <td colSpan={7} className="py-8 text-center text-slate-500">
                          لا توجد قيود (Limitations) معرّفة في اليوزر مانجر.
                        </td>
                      </tr>
                    ) : (
                      (snapshot.limitations ?? []).map((lim) => (
                        <tr key={lim.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/30">
                          <td className="py-2.5 px-3 font-mono-num font-bold text-slate-900 dark:text-white" dir="ltr">
                            {lim.name}
                          </td>
                          <td className="py-2.5 px-3 font-mono-num font-semibold text-sky-600 dark:text-sky-400" dir="ltr">
                            {lim.rateLimitRx || lim.rateLimitTx
                              ? `${lim.rateLimitRx || '0'} / ${lim.rateLimitTx || '0'}`
                              : 'مفتوح'}
                          </td>
                          <td className="py-2.5 px-3 font-mono-num" dir="ltr">
                            {lim.downloadLimit > 0 ? formatBytes(lim.downloadLimit) : 'غير محدود'}
                          </td>
                          <td className="py-2.5 px-3 font-mono-num" dir="ltr">
                            {lim.uploadLimit > 0 ? formatBytes(lim.uploadLimit) : 'غير محدود'}
                          </td>
                          <td className="py-2.5 px-3 font-mono-num font-semibold text-amber-600 dark:text-amber-400" dir="ltr">
                            {lim.transferLimit > 0 ? formatBytes(lim.transferLimit) : 'غير محدود'}
                          </td>
                          <td className="py-2.5 px-3 font-mono-num" dir="ltr">
                            {lim.uptimeLimit || 'غير محدود'}
                          </td>
                          <td className="py-2.5 px-3 font-mono-num text-slate-500" dir="ltr">
                            {lim.groupName || lim.owner || '—'}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* TAB 4: SESSIONS */}
          {tab === 'sessions' && (
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-xs text-right">
                  <thead className="bg-slate-50 dark:bg-slate-950/70 text-slate-500 border-b border-slate-200 dark:border-slate-800">
                    <tr>
                      <th className="py-2.5 px-3">المشترك</th>
                      <th className="py-2.5 px-3">IP العميل</th>
                      <th className="py-2.5 px-3">MAC</th>
                      <th className="py-2.5 px-3">NAS IP</th>
                      <th className="py-2.5 px-3">المدة</th>
                      <th className="py-2.5 px-3">التحميل / الرفع</th>
                      <th className="py-2.5 px-3">إجراء</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {snapshot.sessions.map((s) => {
                      const matchedUser = snapshot.users.find((u) => u.name === s.user);
                      return (
                        <tr key={s.id}>
                          <td className="py-2.5 px-3">
                            {matchedUser ? (
                              <button
                                type="button"
                                onClick={() => setSelectedUserId(matchedUser.id)}
                                className="text-right hover:text-sky-600 dark:hover:text-sky-400 cursor-pointer"
                              >
                                <div className="font-bold text-slate-900 dark:text-white">
                                  {matchedUser.fullName || matchedUser.name}
                                </div>
                                <div className="font-mono-num text-[11px] text-slate-500" dir="ltr">
                                  {s.user}
                                </div>
                              </button>
                            ) : (
                              <span className="font-mono-num font-semibold" dir="ltr">{s.user}</span>
                            )}
                          </td>
                          <td className="py-2.5 px-3 font-mono-num" dir="ltr">{s.framedIp}</td>
                          <td className="py-2.5 px-3 font-mono-num text-slate-500" dir="ltr">{s.callingStationId || '—'}</td>
                          <td className="py-2.5 px-3 font-mono-num text-slate-500" dir="ltr">{s.nasIp}</td>
                          <td className="py-2.5 px-3 font-mono-num" dir="ltr">{s.uptime}</td>
                          <td className="py-2.5 px-3 font-mono-num" dir="ltr">
                            {formatBytes(s.download)} / {formatBytes(s.upload)}
                          </td>
                          <td className="py-2.5 px-3">
                            <div className="flex items-center gap-1.5">
                              {s.framedIp && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setCpeTarget({
                                      ip: s.framedIp,
                                      label: matchedUser?.fullName || s.user,
                                    })
                                  }
                                  className="inline-flex items-center gap-1 px-2 py-1 rounded border border-sky-200 dark:border-sky-800 text-sky-600 dark:text-sky-400 hover:bg-sky-50 dark:hover:bg-sky-950/40 font-semibold cursor-pointer"
                                >
                                  <Wifi className="w-3 h-3" />
                                  الأكسيس
                                </button>
                              )}
                              {s.active && (
                                <button
                                  type="button"
                                  onClick={() => runAction('close_session', { id: s.id }, `cls-${s.id}`)}
                                  className="px-2.5 py-1 rounded border border-rose-200 dark:border-rose-800 text-rose-600 dark:text-rose-400 font-semibold cursor-pointer"
                                >
                                  إنهاء الجلسة
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* TAB 5: ROUTERS */}
          {tab === 'routers' && (
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-xs text-right">
                  <thead className="bg-slate-50 dark:bg-slate-950/70 text-slate-500 border-b border-slate-200 dark:border-slate-800">
                    <tr>
                      <th className="py-2.5 px-3">اسم الراوتر</th>
                      <th className="py-2.5 px-3">عنوان IP</th>
                      <th className="py-2.5 px-3">منفذ CoA</th>
                      <th className="py-2.5 px-3">الحالة</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {snapshot.routers.map((r) => (
                      <tr key={r.id}>
                        <td className="py-2.5 px-3 font-semibold">{r.name}</td>
                        <td className="py-2.5 px-3 font-mono-num" dir="ltr">{r.address}</td>
                        <td className="py-2.5 px-3 font-mono-num">{r.coaPort}</td>
                        <td className="py-2.5 px-3">
                          <span className={r.disabled ? 'text-rose-600 font-semibold' : 'text-emerald-600 dark:text-emerald-400 font-semibold'}>
                            {r.disabled ? 'معطّل' : 'فعّال'}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Add / Edit User Modal */}
      {userModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/60"
          role="dialog"
          aria-modal="true"
          aria-label={editingUser ? 'تعديل مشترك اليوزر مانجر' : 'إضافة مشترك جديد في اليوزر مانجر'}
        >
          <div className="w-full max-w-md max-h-[90vh] overflow-y-auto rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-slate-900 dark:text-white">
                {editingUser ? `تعديل المشترك: ${editingUser.name}` : 'إضافة مشترك جديد'}
              </h3>
              <button type="button" onClick={() => setUserModalOpen(false)} aria-label="إغلاق">
                <X className="w-5 h-5 text-slate-500" />
              </button>
            </div>
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                if (editingUser) {
                  await runAction(
                    'update_user',
                    {
                      id: editingUser.id,
                      name: editingUser.name,
                      password: uPass.trim() || undefined,
                      firstName: uFirstName.trim(),
                      lastName: uLastName.trim(),
                      phone: uPhone.trim(),
                      location: uLocation.trim(),
                      group: uGroup.trim(),
                      profile: uProfile,
                      renewOnProfileChange: Boolean(uProfile && uProfile !== editingUser.profile && uRenewOnProfileChange),
                      sharedUsers: Number(uShared) || 1,
                      comment: uComment.trim(),
                    },
                    'edit-um-user'
                  );
                } else {
                  if (!uName.trim() || !uPass.trim()) return;
                  await runAction(
                    'add_user',
                    {
                      name: uName.trim(),
                      password: uPass.trim(),
                      firstName: uFirstName.trim(),
                      lastName: uLastName.trim(),
                      phone: uPhone.trim(),
                      location: uLocation.trim(),
                      group: uGroup.trim(),
                      profile: uProfile,
                      sharedUsers: Number(uShared) || 1,
                      comment: uComment.trim(),
                    },
                    'add-um-user'
                  );
                }
                setUserModalOpen(false);
              }}
              className="space-y-3"
            >
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="um-m-fname" className="block text-xs font-semibold mb-1">اسم صاحب الحساب (الأول)</label>
                  <input
                    id="um-m-fname"
                    value={uFirstName}
                    onChange={(e) => setUFirstName(e.target.value)}
                    placeholder="مثال: أحمد"
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label htmlFor="um-m-lname" className="block text-xs font-semibold mb-1">الاسم الأخير</label>
                  <input
                    id="um-m-lname"
                    value={uLastName}
                    onChange={(e) => setULastName(e.target.value)}
                    placeholder="مثال: حسن"
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
                  />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="um-m-phone" className="block text-xs font-semibold mb-1">رقم الهاتف</label>
                  <input
                    id="um-m-phone"
                    dir="ltr"
                    value={uPhone}
                    onChange={(e) => setUPhone(e.target.value)}
                    placeholder="010xxxxxxxx"
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono-num text-left"
                  />
                </div>
                <div>
                  <label htmlFor="um-m-loc" className="block text-xs font-semibold mb-1">العنوان / البرج</label>
                  <input
                    id="um-m-loc"
                    value={uLocation}
                    onChange={(e) => setULocation(e.target.value)}
                    placeholder="شارع التحرير"
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
                  />
                </div>
              </div>
              <div>
                <label htmlFor="um-m-name" className="block text-xs font-semibold mb-1">اسم المستخدم / الكارت</label>
                <input
                  id="um-m-name"
                  required
                  disabled={Boolean(editingUser)}
                  dir="ltr"
                  value={uName}
                  onChange={(e) => setUName(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono-num text-left disabled:opacity-60"
                />
              </div>
              <div>
                <label htmlFor="um-m-pass" className="block text-xs font-semibold mb-1">
                  {editingUser ? 'كلمة المرور الجديدة (اتركها فارغة للإبقاء عليها)' : 'كلمة المرور'}
                </label>
                <input
                  id="um-m-pass"
                  required={!editingUser}
                  dir="ltr"
                  value={uPass}
                  onChange={(e) => setUPass(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono-num text-left"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="um-m-profile" className="block text-xs font-semibold mb-1">الباقة (Profile)</label>
                  <select
                    id="um-m-profile"
                    value={uProfile}
                    onChange={(e) => setUProfile(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
                  >
                    {(snapshot?.profiles ?? []).map((p) => (
                      <option key={p.id} value={p.name}>{p.name}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label htmlFor="um-m-shared" className="block text-xs font-semibold mb-1">عدد الأجهزة</label>
                  <input
                    id="um-m-shared"
                    type="number"
                    min={1}
                    max={50}
                    dir="ltr"
                    value={uShared}
                    onChange={(e) => setUShared(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono-num text-left"
                  />
                </div>
              </div>
              <div>
                <label htmlFor="um-m-group" className="block text-xs font-semibold mb-1">المجموعة / الموزّع</label>
                <input
                  id="um-m-group"
                  dir="ltr"
                  value={uGroup}
                  onChange={(e) => setUGroup(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono-num text-left"
                />
              </div>
              <div>
                <label htmlFor="um-m-comment" className="block text-xs font-semibold mb-1">ملاحظة</label>
                <input
                  id="um-m-comment"
                  value={uComment}
                  onChange={(e) => setUComment(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
                />
              </div>
              {editingUser && uProfile && uProfile !== editingUser.profile && (
                <label className="flex items-start gap-2 rounded-lg border border-emerald-200 dark:border-emerald-900 bg-emerald-50/60 dark:bg-emerald-950/30 p-2.5 text-xs text-emerald-900 dark:text-emerald-200 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={uRenewOnProfileChange}
                    onChange={(e) => setURenewOnProfileChange(e.target.checked)}
                    className="mt-0.5 rounded border-emerald-400 text-emerald-600"
                  />
                  <span>
                    تصفير الاستهلاك ومسح الباقة القديمة وفصل الجلسة لتفعيل الباقة الجديدة (<strong dir="ltr">{uProfile}</strong>) فوراً
                  </span>
                </label>
              )}
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setUserModalOpen(false)} className="px-4 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold">
                  إلغاء
                </button>
                <button type="submit" className="px-4 py-2 rounded-lg bg-sky-600 hover:bg-sky-700 text-white text-xs font-semibold cursor-pointer">
                  {editingUser ? 'حفظ التعديلات' : 'إضافة المشترك'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Quick Renew Package Modal (MikroTik v6 & v7 Atomic Renewal) */}
      {renewTarget && snapshot && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/65"
          role="dialog"
          aria-modal="true"
          aria-label="تجديد باقة المشترك"
          dir="rtl"
        >
          <div className="w-full max-w-md rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4">
            <div className="flex items-center justify-between gap-2 border-b border-slate-100 dark:border-slate-800 pb-3">
              <h3 className="text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
                <RefreshCw className="w-4 h-4 text-emerald-500" />
                تجديد الباقة وتصفير العدادات
              </h3>
              <button
                type="button"
                onClick={() => setRenewTarget(null)}
                aria-label="إغلاق نافذة التجديد"
                className="p-1 rounded text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Subscriber Current Snapshot */}
            <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 p-3.5 space-y-2 text-xs">
              <div className="flex items-center justify-between gap-2">
                <span className="text-slate-500">المشترك:</span>
                <span className="font-bold text-slate-900 dark:text-white">
                  {renewTarget.fullName || renewTarget.name}
                  <span className="font-mono-num text-slate-400 mr-1.5" dir="ltr">
                    @{renewTarget.name}
                  </span>
                </span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-slate-500">الاستهلاك الحالي:</span>
                <span className="font-mono-num font-bold text-amber-600 dark:text-amber-400" dir="ltr">
                  ↓ {formatBytes(renewTarget.downloadUsed)} / ↑ {formatBytes(renewTarget.uploadUsed)} · {renewTarget.uptimeUsed || '0s'}
                </span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-slate-500">الباقة الحالية:</span>
                <span className="font-mono-num font-semibold text-sky-600 dark:text-sky-400" dir="ltr">
                  {renewTarget.profile || 'غير معينة'}
                </span>
              </div>
            </div>

            <form
              onSubmit={async (e) => {
                e.preventDefault();
                if (!renewProfile) return;
                const target = renewTarget;
                await runAction(
                  'renew_package',
                  {
                    id: target.id,
                    name: target.name,
                    profile: renewProfile,
                    group: target.group,
                    disconnectSession: renewDisconnect,
                  },
                  `ren-${target.id}`
                );
                setRenewTarget(null);
              }}
              className="space-y-4"
            >
              <div>
                <label htmlFor="um-renew-profile" className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                  اختر الباقة المراد تجديدها / تفعيلها
                </label>
                <select
                  id="um-renew-profile"
                  required
                  value={renewProfile}
                  onChange={(e) => setRenewProfile(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
                >
                  {snapshot.profiles.map((p) => (
                    <option key={p.id} value={p.name}>
                      {p.name}
                      {p.rateLimit ? ` (${p.rateLimit})` : ''}
                      {p.validity ? ` · ${p.validity}` : ''}
                    </option>
                  ))}
                </select>
              </div>

              <label className="flex items-start gap-2.5 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={renewDisconnect}
                  onChange={(e) => setRenewDisconnect(e.target.checked)}
                  className="mt-0.5 rounded border-slate-300 text-emerald-600"
                />
                <span>
                  فصل الجلسة النشطة (PPPoE / Hotspot) فوراً ليُعيد الجهاز الاتصال ويبدأ العداد من الصفر مباشرة
                </span>
              </label>

              <div className="rounded-lg border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50/50 dark:bg-emerald-950/25 p-3 text-[11px] text-emerald-900 dark:text-emerald-200 space-y-1">
                <div className="font-bold">سيتم تنفيذ الخطوات التالية على الميكروتيك:</div>
                <div>1. مسح الباقة القديمة/المنتهية وتصفير عدادات التحميل والرفع والوقت إلى 0.</div>
                <div>2. إنشاء وتفعيل الباقة المختارة وتنشيط الحساب تلقائياً.</div>
                <div>3. فصل الجلسة النشطة وتحديث صفحة استهلاك العميل في بوابة المشتركين.</div>
              </div>

              <div className="flex justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setRenewTarget(null)}
                  className="px-4 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold cursor-pointer"
                >
                  إلغاء
                </button>
                <button
                  type="submit"
                  disabled={!renewProfile || busyKey === `ren-${renewTarget.id}`}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white text-xs font-semibold cursor-pointer"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  {busyKey === `ren-${renewTarget.id}` ? 'جاري التجديد...' : 'تأكيد التجديد الآن'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Subscriber Full Detail Modal */}
      {selectedUser && snapshot && (
        <UserManSubscriberModal
          user={selectedUser}
          profile={snapshot.profiles.find((p) => p.name === selectedUser.profile)}
          userProfiles={(snapshot.userProfiles ?? []).filter((up) => up.user === selectedUser.name)}
          sessions={snapshot.sessions.filter((s) => s.user === selectedUser.name)}
          busyKey={busyKey}
          onClose={() => setSelectedUserId(null)}
          onEdit={(u) => openEditUserModal(u)}
          onRenewPackage={(u) => openRenewModal(u)}
          onToggle={(u) => runAction('toggle_user', { id: u.id, name: u.name, disabled: !u.disabled }, `tog-${u.id}`)}
          onResetCounters={(u) =>
            runAction('reset_counters', { id: u.id, name: u.name, disconnectSession: true }, `rst-${u.id}`)
          }
          onCloseSession={(sid) => runAction('close_session', { id: sid }, `cls-${sid}`)}
          onOpenCpe={(ip, label) => setCpeTarget({ ip, label })}
        />
      )}

      {/* CPE Access Modal from User Manager Session */}
      <CpeAccessModal
        open={Boolean(cpeTarget)}
        ip={cpeTarget?.ip || ''}
        label={cpeTarget?.label}
        onClose={() => setCpeTarget(null)}
      />

      {/* Batch Voucher Generator Modal */}
      {voucherModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/60"
          role="dialog"
          aria-modal="true"
          aria-label="توليد كروت جماعي"
        >
          <div className="w-full max-w-lg rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
                <Ticket className="w-4 h-4 text-emerald-500" />
                توليد كروت جماعي (Batch Vouchers)
              </h3>
              <button type="button" onClick={() => setVoucherModalOpen(false)} aria-label="إغلاق">
                <X className="w-5 h-5 text-slate-500" />
              </button>
            </div>
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                const res = await runAction(
                  'generate_vouchers',
                  {
                    count: Number(vCount) || 5,
                    prefix: vPrefix.trim(),
                    length: Number(vLen) || 6,
                    profile: vProfile,
                    group: vGroup.trim() || 'Vouchers',
                    comment: vComment.trim(),
                  },
                  'gen-vouchers'
                );
                if (res.generated) setGeneratedBatch(res.generated);
              }}
              className="space-y-3"
            >
              <div className="grid grid-cols-3 gap-3">
                <div>
                  <label htmlFor="v-count" className="block text-xs font-semibold mb-1">عدد الكروت</label>
                  <input
                    id="v-count"
                    type="number"
                    min={1}
                    max={50}
                    dir="ltr"
                    value={vCount}
                    onChange={(e) => setVCount(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono-num text-left"
                  />
                </div>
                <div>
                  <label htmlFor="v-prefix" className="block text-xs font-semibold mb-1">البادئة (Prefix)</label>
                  <input
                    id="v-prefix"
                    dir="ltr"
                    value={vPrefix}
                    onChange={(e) => setVPrefix(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono-num text-left"
                  />
                </div>
                <div>
                  <label htmlFor="v-len" className="block text-xs font-semibold mb-1">طول الكود</label>
                  <input
                    id="v-len"
                    type="number"
                    min={4}
                    max={12}
                    dir="ltr"
                    value={vLen}
                    onChange={(e) => setVLen(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono-num text-left"
                  />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="v-profile" className="block text-xs font-semibold mb-1">الباقة</label>
                  <select
                    id="v-profile"
                    value={vProfile}
                    onChange={(e) => setVProfile(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
                  >
                    {(snapshot?.profiles ?? []).map((p) => (
                      <option key={p.id} value={p.name}>{p.name}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label htmlFor="v-group" className="block text-xs font-semibold mb-1">المجموعة</label>
                  <input
                    id="v-group"
                    dir="ltr"
                    value={vGroup}
                    onChange={(e) => setVGroup(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono-num text-left"
                  />
                </div>
              </div>
              <div>
                <label htmlFor="v-comment" className="block text-xs font-semibold mb-1">ملاحظة الدفعة</label>
                <input
                  id="v-comment"
                  value={vComment}
                  onChange={(e) => setVComment(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
                />
              </div>
              <div className="flex justify-end gap-2">
                <button type="submit" disabled={busyKey === 'gen-vouchers'} className="px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold cursor-pointer">
                  توليد الكروت الآن
                </button>
              </div>
            </form>

            {generatedBatch.length > 0 && (
              <div className="border-t border-slate-200 dark:border-slate-800 pt-3 space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-emerald-600 dark:text-emerald-400">
                    تم توليد {generatedBatch.length} كارت بنجاح:
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      exportCsv(
                        [['Username', 'Password', 'Profile'], ...generatedBatch.map((g) => [g.username, g.password, vProfile])],
                        `vouchers-${Date.now()}.csv`
                      )
                    }
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-slate-200 dark:border-slate-700 text-xs font-semibold cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" />
                    تحميل الكروت CSV
                  </button>
                </div>
                <div className="grid grid-cols-2 gap-2 max-h-48 overflow-y-auto">
                  {generatedBatch.map((c) => {
                    const voucherWa = buildWhatsAppUrl(
                      '',
                      buildVoucherDeliveryMessage({
                        wispName: portalConfig.wispName,
                        username: c.username,
                        password: c.password,
                        profile: vProfile,
                      })
                    );
                    return (
                      <div key={c.username} className="rounded-lg border border-dashed border-slate-300 dark:border-slate-700 p-2 text-xs font-mono-num flex items-center justify-between gap-2" dir="ltr">
                        <div>
                          <div className="font-bold text-slate-900 dark:text-white">{c.username}</div>
                          <div className="text-slate-500">Pass: {c.password}</div>
                        </div>
                        <a
                          href={voucherWa}
                          target="_blank"
                          rel="noopener noreferrer"
                          title="إرسال الكارت عبر واتساب"
                          className="p-1.5 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-600 dark:text-emerald-400 shrink-0"
                        >
                          <MessageCircle className="w-3.5 h-3.5" />
                        </a>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Add Profile Modal */}
      {profileModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/60"
          role="dialog"
          aria-modal="true"
          aria-label="إضافة باقة جديدة"
        >
          <div className="w-full max-w-md rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-slate-900 dark:text-white">إضافة باقة جديدة</h3>
              <button type="button" onClick={() => setProfileModalOpen(false)} aria-label="إغلاق">
                <X className="w-5 h-5 text-slate-500" />
              </button>
            </div>
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                if (!pName.trim()) return;
                await runAction(
                  'add_profile',
                  {
                    name: pName.trim(),
                    nameForUsers: pDisplay.trim() || pName.trim(),
                    validity: pValidity.trim() || '30d',
                    price: Number(pPrice) || 0,
                    rateLimit: pRateLimit.trim(),
                  },
                  'add-prof'
                );
                setPName('');
                setPDisplay('');
                setProfileModalOpen(false);
              }}
              className="space-y-3"
            >
              <div>
                <label htmlFor="p-name" className="block text-xs font-semibold mb-1">الاسم البرمجي للباقة</label>
                <input
                  id="p-name"
                  required
                  dir="ltr"
                  value={pName}
                  onChange={(e) => setPName(e.target.value)}
                  placeholder="20M-Monthly"
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono-num text-left"
                />
              </div>
              <div>
                <label htmlFor="p-display" className="block text-xs font-semibold mb-1">الاسم الظاهر للمشترك</label>
                <input
                  id="p-display"
                  value={pDisplay}
                  onChange={(e) => setPDisplay(e.target.value)}
                  placeholder="باقة 20 ميجا شهري"
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
                />
              </div>
              <div className="grid grid-cols-3 gap-2.5">
                <div>
                  <label htmlFor="p-val" className="block text-xs font-semibold mb-1">الصلاحية</label>
                  <input
                    id="p-val"
                    dir="ltr"
                    value={pValidity}
                    onChange={(e) => setPValidity(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono-num text-left"
                  />
                </div>
                <div>
                  <label htmlFor="p-price" className="block text-xs font-semibold mb-1">السعر</label>
                  <input
                    id="p-price"
                    type="number"
                    min={0}
                    dir="ltr"
                    value={pPrice}
                    onChange={(e) => setPPrice(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono-num text-left"
                  />
                </div>
                <div>
                  <label htmlFor="p-rate" className="block text-xs font-semibold mb-1">السرعة</label>
                  <input
                    id="p-rate"
                    dir="ltr"
                    value={pRateLimit}
                    onChange={(e) => setPRateLimit(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono-num text-left"
                  />
                </div>
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setProfileModalOpen(false)} className="px-4 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold">
                  إلغاء
                </button>
                <button type="submit" className="px-4 py-2 rounded-lg bg-sky-600 hover:bg-sky-700 text-white text-xs font-semibold cursor-pointer">
                  حفظ الباقة
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
