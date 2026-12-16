import React, { useMemo, useState } from 'react';
import {
  CreditCard,
  Download,
  Edit3,
  Eye,
  EyeOff,
  Globe,
  Layers,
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
  Users,
  X,
} from 'lucide-react';
import {
  createDemoUserManSnapshot,
  type UserManSnapshot,
  type UserManUser,
} from '../data/mikrotikDemo';
import {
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

type UmTab = 'users' | 'profiles' | 'sessions' | 'routers';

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
  // Connection form state (in-memory only)
  const [url, setUrl] = useState('');
  const [version, setVersion] = useState<'auto' | 'v7' | 'v6'>('auto');
  const [transport, setTransport] = useState<'api' | 'rest'>('api');
  const [apiPort, setApiPort] = useState('8728');
  const [username, setUsername] = useState('admin');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [useLocalBridge, setUseLocalBridge] = useState(false);
  const [localBridgeUrl, setLocalBridgeUrl] = useState('http://127.0.0.1:8787');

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

  // Add / Edit User Modal
  const [userModalOpen, setUserModalOpen] = useState(false);
  const [editingUser, setEditingUser] = useState<UserManUser | null>(null);
  const [uName, setUName] = useState('');
  const [uPass, setUPass] = useState('');
  const [uGroup, setUGroup] = useState('default');
  const [uProfile, setUProfile] = useState('');
  const [uShared, setUShared] = useState('1');
  const [uComment, setUComment] = useState('');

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

  const handleConnect = async (e: React.FormEvent) => {
    e.preventDefault();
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
      if (usingNativeDirect) {
        const parsed = parseUserManUrlClient(url.trim());
        const cfg: NativeUserManConfig = {
          url: parsed.normalizedUrl,
          host: parsed.host,
          webPort: parsed.webPort,
          apiPort: Number(apiPort) || 8728,
          basePath: parsed.basePath,
          useHttps: parsed.useHttps,
          useApiTls: false,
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
        showToast(`تم الاتصال المباشر من الهاتف باليوزر مانجر (RouterOS ${res.version}) بنجاح.`);
        return;
      }

      const res = await fetch(`${apiBase}/api/userman/connect`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'NetWatch',
        },
        body: JSON.stringify({
          url: url.trim(),
          version,
          transport,
          apiPort: Number(apiPort) || 8728,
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
      showToast(`تم الاتصال باليوزر مانجر (RouterOS ${data.version}) بنجاح.`);
    } catch (err) {
      setErrorMsg(formatConnectionError(err, { useLocalBridge, localBridgeUrl }));
    } finally {
      setLoading(false);
    }
  };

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
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'NetWatch',
          Authorization: `Bearer ${sessionToken}`,
        },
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
      fetch(`${apiBase}/api/userman/disconnect`, {
        method: 'POST',
        headers: {
          'X-Requested-With': 'NetWatch',
          Authorization: `Bearer ${sessionToken}`,
        },
      }).catch(() => undefined);
    }
    setNativeSession(null);
    setSessionToken(null);
    setIsDemoSession(false);
    setSnapshot(null);
    setPassword('');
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
            const nextUser: UserManUser = {
              id: `*UM${Date.now().toString(36)}`,
              name: String(params.name),
              password: '••••••',
              group: String(params.group || 'default'),
              profile: String(params.profile || 'default'),
              sharedUsers: Number(params.sharedUsers || 1),
              disabled: false,
              uptimeUsed: '0s',
              downloadUsed: 0,
              uploadUsed: 0,
              comment: String(params.comment || ''),
              state: 'active',
            };
            return { ...prev, users: [nextUser, ...prev.users] };
          }
          if (action === 'update_user') {
            return {
              ...prev,
              users: prev.users.map((u) =>
                u.id === params.id
                  ? {
                      ...u,
                      group: params.group ? String(params.group) : u.group,
                      profile: params.profile ? String(params.profile) : u.profile,
                      sharedUsers: params.sharedUsers !== undefined ? Number(params.sharedUsers) : u.sharedUsers,
                      comment: params.comment !== undefined ? String(params.comment) : u.comment,
                    }
                  : u
              ),
            };
          }
          if (action === 'toggle_user') {
            const disabled = Boolean(params.disabled);
            return {
              ...prev,
              users: prev.users.map((u) =>
                u.id === params.id ? { ...u, disabled, state: disabled ? 'disabled' : 'active' } : u
              ),
            };
          }
          if (action === 'reset_counters') {
            return {
              ...prev,
              users: prev.users.map((u) =>
                u.id === params.id ? { ...u, uptimeUsed: '0s', downloadUsed: 0, uploadUsed: 0 } : u
              ),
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
        showToast('تم تنفيذ التعديل في اليوزر مانجر بنجاح.');
        return { generated };
      }

      if (nativeSession) {
        const res = await nativeExecuteUserManagerAction(
          nativeSession.config,
          nativeSession.version,
          action,
          params
        );
        setSnapshot(res.snapshot);
        showToast(res.message);
        return { generated: res.generated };
      }

      if (!sessionToken) return {};
      const res = await fetch(`${apiBase}/api/userman/action`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'NetWatch',
          Authorization: `Bearer ${sessionToken}`,
        },
        body: JSON.stringify({ action, params }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'تعذر تنفيذ الإجراء في اليوزر مانجر.');
      setSnapshot(data.snapshot);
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
    setUGroup(user.group);
    setUProfile(user.profile);
    setUShared(String(user.sharedUsers));
    setUComment(user.comment);
    setUserModalOpen(true);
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
        ['Username', 'Group', 'Profile', 'SharedUsers', 'State', 'UptimeUsed', 'DownloadBytes', 'UploadBytes', 'Comment'],
        ...snapshot.users.map((u) => [
          u.name,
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
          u.group.toLowerCase().includes(q) ||
          u.profile.toLowerCase().includes(q) ||
          u.comment.toLowerCase().includes(q)
        );
      }),
    [snapshot, statusFilter, profileFilter, q]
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
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h2 className="text-lg font-bold text-slate-900 dark:text-white flex items-center gap-2">
                  <CreditCard className="w-5 h-5 text-sky-600 dark:text-sky-400" />
                  إدارة اليوزر مانجر (MikroTik User Manager)
                </h2>
                <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">
                  أدخل رابط اليوزر مانجر الخاص بالميكروتيك وبيانات الدخول لقراءة المشتركين والكروت والباقات والجلسات والتعديل عليها بالكامل (إضافة، تعديل، تفعيل/تعطيل، تصفير، توليد كروت).
                </p>
              </div>
              <button
                type="button"
                onClick={handleStartDemo}
                className="inline-flex items-center gap-2 px-3.5 py-2 rounded-lg border border-sky-200 dark:border-sky-800 bg-sky-50 dark:bg-sky-950/50 text-sky-700 dark:text-sky-300 text-xs font-semibold hover:bg-sky-100 dark:hover:bg-sky-900/50 transition-colors cursor-pointer"
              >
                <PlugZap className="w-4 h-4" />
                فتح محاكاة اليوزر مانجر
              </button>
            </div>

            {errorMsg && (
              <div
                role="alert"
                className="rounded-lg border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 px-4 py-3 text-sm text-rose-700 dark:text-rose-300 space-y-2"
              >
                <p className="font-medium">{errorMsg}</p>
                {isPrivateLanError && (
                  <p className="text-xs text-slate-700 dark:text-slate-300">
                    للوصول لرابط يوزر مانجر على شبكة محلية، شغّل الجسر المحلي{' '}
                    <code className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 font-mono-num" dir="ltr">
                      python -m netwatch_agent.main --bridge
                    </code>{' '}
                    وفعّل خيار الجسر المحلي بالأسفل.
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

            <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 p-3.5 space-y-2">
              <label className="flex items-center gap-2.5 text-xs font-semibold text-slate-700 dark:text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={useLocalBridge}
                  onChange={(e) => setUseLocalBridge(e.target.checked)}
                />
                استخدام الجسر المحلي (Local Agent Bridge) للوصول ليوزر مانجر داخل الشبكة المحلية
              </label>
              {useLocalBridge && (
                <input
                  type="url"
                  dir="ltr"
                  aria-label="رابط الجسر المحلي لليوزر مانجر"
                  value={localBridgeUrl}
                  onChange={(e) => setLocalBridgeUrl(e.target.value)}
                  className="w-full rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs font-mono-num text-left"
                />
              )}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
              <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                <ShieldCheck className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                <span>اتصال مشفّر عبر جلسة مؤقتة بالذاكرة فقط — لا تُخزّن كلمة المرور في قاعدة البيانات.</span>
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
                <div className="relative w-52">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="search"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="بحث عن مشترك أو كارت..."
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
                      <th className="py-2.5 px-3">اسم المستخدم / الكارت</th>
                      <th className="py-2.5 px-3">المجموعة</th>
                      <th className="py-2.5 px-3">الباقة</th>
                      <th className="py-2.5 px-3">الأجهزة</th>
                      <th className="py-2.5 px-3">المدة</th>
                      <th className="py-2.5 px-3">الاستهلاك (DL / UL)</th>
                      <th className="py-2.5 px-3">الحالة</th>
                      <th className="py-2.5 px-3">ملاحظة</th>
                      <th className="py-2.5 px-3">إدارة وتعديل</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {filteredUsers.map((u) => (
                      <tr key={u.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/30">
                        <td className="py-2.5 px-3 font-mono-num font-bold text-slate-900 dark:text-white" dir="ltr">
                          {u.name}
                        </td>
                        <td className="py-2.5 px-3 font-mono-num text-slate-500" dir="ltr">{u.group}</td>
                        <td className="py-2.5 px-3 font-mono-num font-semibold text-sky-600 dark:text-sky-400" dir="ltr">
                          {u.profile}
                        </td>
                        <td className="py-2.5 px-3 font-mono-num">{u.sharedUsers}</td>
                        <td className="py-2.5 px-3 font-mono-num" dir="ltr">{u.uptimeUsed}</td>
                        <td className="py-2.5 px-3 font-mono-num text-slate-600 dark:text-slate-300" dir="ltr">
                          {formatBytes(u.downloadUsed)} / {formatBytes(u.uploadUsed)}
                        </td>
                        <td className="py-2.5 px-3">
                          <span className={u.disabled ? 'text-rose-600 dark:text-rose-400 font-semibold' : 'text-emerald-600 dark:text-emerald-400 font-semibold'}>
                            {u.disabled ? 'معطّل' : 'فعّال'}
                          </span>
                        </td>
                        <td className="py-2.5 px-3 text-slate-500 max-w-[160px] truncate">{u.comment || '—'}</td>
                        <td className="py-2.5 px-3">
                          <div className="flex items-center gap-1.5">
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
                              onClick={() => runAction('toggle_user', { id: u.id, disabled: !u.disabled }, `tog-${u.id}`)}
                              className="px-2 py-1 rounded border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 font-semibold cursor-pointer"
                            >
                              {u.disabled ? 'تفعيل' : 'تعطيل'}
                            </button>
                            <button
                              type="button"
                              aria-label={`تصفير استهلاك ${u.name}`}
                              title="تصفير العداد"
                              disabled={busyKey === `rst-${u.id}`}
                              onClick={() => runAction('reset_counters', { id: u.id }, `rst-${u.id}`)}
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
                    ))}
                  </tbody>
                </table>
              </div>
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
                      <th className="py-2.5 px-3">السعر</th>
                      <th className="py-2.5 px-3">بداية الحساب</th>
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
                        <td className="py-2.5 px-3 font-mono-num font-semibold">{p.price}</td>
                        <td className="py-2.5 px-3 font-mono-num text-slate-500" dir="ltr">{p.startsWhen}</td>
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

          {/* TAB 3: SESSIONS */}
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
                    {snapshot.sessions.map((s) => (
                      <tr key={s.id}>
                        <td className="py-2.5 px-3 font-mono-num font-semibold" dir="ltr">{s.user}</td>
                        <td className="py-2.5 px-3 font-mono-num" dir="ltr">{s.framedIp}</td>
                        <td className="py-2.5 px-3 font-mono-num text-slate-500" dir="ltr">{s.callingStationId || '—'}</td>
                        <td className="py-2.5 px-3 font-mono-num text-slate-500" dir="ltr">{s.nasIp}</td>
                        <td className="py-2.5 px-3 font-mono-num" dir="ltr">{s.uptime}</td>
                        <td className="py-2.5 px-3 font-mono-num" dir="ltr">
                          {formatBytes(s.download)} / {formatBytes(s.upload)}
                        </td>
                        <td className="py-2.5 px-3">
                          <button
                            type="button"
                            onClick={() => runAction('close_session', { id: s.id }, `cls-${s.id}`)}
                            className="px-2.5 py-1 rounded border border-rose-200 dark:border-rose-800 text-rose-600 dark:text-rose-400 font-semibold cursor-pointer"
                          >
                            إنهاء الجلسة
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* TAB 4: ROUTERS */}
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
          <div className="w-full max-w-md rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4">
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
                      group: uGroup.trim(),
                      profile: uProfile,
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
                  {generatedBatch.map((c) => (
                    <div key={c.username} className="rounded-lg border border-dashed border-slate-300 dark:border-slate-700 p-2 text-xs font-mono-num" dir="ltr">
                      <div className="font-bold text-slate-900 dark:text-white">{c.username}</div>
                      <div className="text-slate-500">Pass: {c.password}</div>
                    </div>
                  ))}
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
