import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Cpu,
  Download,
  Eye,
  EyeOff,
  Gauge,
  HardDrive,
  Lightbulb,
  Network,
  Pin,
  Plug,
  PlugZap,
  Plus,
  Power,
  RefreshCw,
  Router,
  ScrollText,
  Search,
  Server,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  Unplug,
  Upload,
  Users,
  Wifi,
  X,
} from 'lucide-react';
import {
  createDemoMikrotikSnapshot,
  type MikrotikFullSnapshot,
  type MikrotikProtocolMode,
} from '../data/mikrotikDemo';
import { useNetWatch } from '../context/NetWatchContext';
import { useWispOps } from '../context/WispOpsContext';
import {
  buildBackendApiHeaders,
  formatConnectionError,
  resolveApiBaseUrl,
  shouldUseDirectNativeNetwork,
} from '../lib/apiBase';
import {
  nativeExecuteMikrotikAction,
  nativeFetchMikrotikSnapshot,
  type NativeMikrotikConfig,
} from '../lib/nativeBridge';
import { isAdminVaultConfigured } from '../lib/adminVault';
import {
  detectMacCloningAndSharing,
  evaluateLiveWirelessCcq,
  evaluateTowerSignalHealth,
} from '../lib/mikrotikHealth';
import { loadLocalRouterSecretsMap } from '../lib/multiRouter';
import { formatBps, formatBytes } from '../utils/metrics';
import { CpeAccessModal } from './CpeAccessModal';

type SubTab =
  | 'system'
  | 'interfaces'
  | 'pppoe'
  | 'hotspot'
  | 'wireless'
  | 'leases'
  | 'queues_logs';

const PROTOCOL_DEFAULT_PORT: Record<MikrotikProtocolMode, number> = {
  api: 8728,
  'api-ssl': 8729,
  'rest-https': 443,
  'rest-http': 80,
};

export const MikrotikExplorerPage: React.FC = () => {
  const {
    devices,
    deviceStates,
    clients,
    saveDevice,
    isAdmin,
    portalConfig,
    adminVault,
    saveAdminVault,
  } = useNetWatch();
  const {
    routerProfiles,
    activeRouterId,
    saveRouterProfile,
    deleteRouterProfile,
    selectActiveRouter,
  } = useWispOps();

  // Multi-router manager inline form
  const [addRouterOpen, setAddRouterOpen] = useState(false);
  const [newRouterName, setNewRouterName] = useState('');
  const [newRouterSite, setNewRouterSite] = useState('');
  const [newRouterHost, setNewRouterHost] = useState('');
  const [newRouterPort, setNewRouterPort] = useState('8728');
  const [newRouterUser, setNewRouterUser] = useState('admin');
  const [newRouterPass, setNewRouterPass] = useState('');

  // Connection form state (pre-filled automatically from local encrypted device vault)
  const [host, setHost] = useState(
    () => adminVault.mikrotikHost || portalConfig.routerHost || '10.10.10.1'
  );
  const [protocol, setProtocol] = useState<MikrotikProtocolMode>(
    () => adminVault.mikrotikProtocol || 'api'
  );
  const [port, setPort] = useState(
    () => String(adminVault.mikrotikPort || portalConfig.routerApiPort || 8728)
  );
  const [username, setUsername] = useState(() => adminVault.mikrotikUsername || 'admin');
  const [password, setPassword] = useState(() => adminVault.mikrotikPassword || '');
  const [showPassword, setShowPassword] = useState(false);
  const [useLocalBridge, setUseLocalBridge] = useState(false);
  const [localBridgeUrl, setLocalBridgeUrl] = useState('http://127.0.0.1:8787');
  const autoConnectTriedRef = useRef(false);
  const vaultConfigured = isAdminVaultConfigured(adminVault);

  // Session & data state
  const [sessionToken, setSessionToken] = useState<string | null>(null);
  const [nativeConfig, setNativeConfig] = useState<NativeMikrotikConfig | null>(null);
  const [isDemoSession, setIsDemoSession] = useState(false);
  const [snapshot, setSnapshot] = useState<MikrotikFullSnapshot | null>(null);
  const [loading, setLoading] = useState(false);
  const [actionBusy, setActionBusy] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [isPrivateLanError, setIsPrivateLanError] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  // Explorer UI state
  const [subTab, setSubTab] = useState<SubTab>('system');
  const [search, setSearch] = useState('');
  const [leaseFilter, setLeaseFilter] = useState<'all' | 'dynamic' | 'static'>('all');
  const [autoRefresh, setAutoRefresh] = useState(false);

  // Add PPPoE Secret Modal
  const [addPppOpen, setAddPppOpen] = useState(false);
  const [newPppName, setNewPppName] = useState('');
  const [newPppPass, setNewPppPass] = useState('');
  const [newPppProfile, setNewPppProfile] = useState('default');
  const [newPppComment, setNewPppComment] = useState('');

  // Add Hotspot User Modal
  const [addHsOpen, setAddHsOpen] = useState(false);
  const [newHsName, setNewHsName] = useState('');
  const [newHsPass, setNewHsPass] = useState('');
  const [newHsProfile, setNewHsProfile] = useState('default');
  const [newHsComment, setNewHsComment] = useState('');

  // Client CPE Access Modal
  const [cpeTarget, setCpeTarget] = useState<{ ip: string; label: string } | null>(null);

  const apiBase = resolveApiBaseUrl(useLocalBridge, localBridgeUrl);
  const usingNativeDirect = shouldUseDirectNativeNetwork(useLocalBridge);

  const showToast = (msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast(null), 4000);
  };

  const handleProtocolChange = (next: MikrotikProtocolMode) => {
    setProtocol(next);
    setPort(String(PROTOCOL_DEFAULT_PORT[next]));
  };

  useEffect(() => {
    if (snapshot) return;
    if (adminVault.mikrotikHost) setHost(adminVault.mikrotikHost);
    if (adminVault.mikrotikProtocol) setProtocol(adminVault.mikrotikProtocol);
    if (adminVault.mikrotikPort) setPort(String(adminVault.mikrotikPort));
    if (adminVault.mikrotikUsername) setUsername(adminVault.mikrotikUsername);
    if (adminVault.mikrotikPassword) setPassword(adminVault.mikrotikPassword);
  }, [adminVault.savedAt]);

  const executeConnect = async () => {
    setErrorMsg(null);
    setIsPrivateLanError(false);

    if (!host.trim()) {
      setErrorMsg('يرجى إدخال عنوان IP أو MikroTik Cloud DDNS للراوتر.');
      return;
    }
    if (!username.trim()) {
      setErrorMsg('يرجى إدخال اسم مستخدم الميكروتيك.');
      return;
    }

    setLoading(true);
    try {
      const targetPort = Number(port) || PROTOCOL_DEFAULT_PORT[protocol];
      if (usingNativeDirect) {
        const cfg: NativeMikrotikConfig = {
          host: host.trim(),
          port: targetPort,
          username: username.trim(),
          password,
          protocol,
        };
        const snap = await nativeFetchMikrotikSnapshot(cfg);
        setNativeConfig(cfg);
        setSessionToken('native-direct');
        setIsDemoSession(false);
        setSnapshot(snap);
        if (snap.pppProfiles?.[0]) setNewPppProfile(snap.pppProfiles[0]);
        if (snap.hotspotProfiles?.[0]) setNewHsProfile(snap.hotspotProfiles[0]);
        void saveAdminVault({
          ...adminVault,
          mikrotikHost: host.trim(),
          mikrotikProtocol: protocol,
          mikrotikPort: targetPort,
          mikrotikUsername: username.trim(),
          mikrotikPassword: password,
          setupCompleted: true,
        });
        showToast(`تم الاتصال المباشر من الهاتف بجهاز ${snap.identity}`);
        return;
      }

      const res = await fetch(`${apiBase}/api/mikrotik/connect`, {
        method: 'POST',
        headers: await buildBackendApiHeaders(),
        body: JSON.stringify({
          host: host.trim(),
          port: targetPort,
          username: username.trim(),
          password,
          protocol,
          insecureTls: true,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setIsPrivateLanError(Boolean(data.isPrivateLan));
        throw new Error(data.error || 'تعذر الاتصال بجهاز الميكروتيك.');
      }
      setNativeConfig(null);
      setSessionToken(data.sessionToken);
      setIsDemoSession(false);
      setSnapshot(data.snapshot);
      if (data.snapshot?.pppProfiles?.[0]) setNewPppProfile(data.snapshot.pppProfiles[0]);
      if (data.snapshot?.hotspotProfiles?.[0]) setNewHsProfile(data.snapshot.hotspotProfiles[0]);
      void saveAdminVault({
        ...adminVault,
        mikrotikHost: host.trim(),
        mikrotikProtocol: protocol,
        mikrotikPort: targetPort,
        mikrotikUsername: username.trim(),
        mikrotikPassword: password,
        setupCompleted: true,
      });
      showToast(`تم الاتصال بنجاح بجهاز ${data.snapshot.identity}`);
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
    const demo = createDemoMikrotikSnapshot(host.trim() || 'core-main.sn.mynetname.net');
    setSnapshot(demo);
    setIsDemoSession(true);
    setSessionToken('demo-session');
    setNewPppProfile(demo.pppProfiles[0] ?? 'default');
    setNewHsProfile(demo.hotspotProfiles[0] ?? 'default');
    showToast('تم فتح محاكاة ميكروتيك حية بكامل البيانات (الواجهات، العملاء، الليزات، الليدات).');
  };

  const handleRefresh = async () => {
    if (!snapshot) return;
    if (isDemoSession) {
      setSnapshot((prev) =>
        prev
          ? {
              ...prev,
              fetchedAt: new Date().toISOString(),
              resource: {
                ...prev.resource,
                cpuLoad: Math.max(8, Math.min(85, prev.resource.cpuLoad + Math.round((Math.random() - 0.5) * 6))),
              },
            }
          : prev
      );
      showToast('تم تحديث قراءات الميكروتيك.');
      return;
    }
    if (!sessionToken) return;
    setLoading(true);
    setErrorMsg(null);
    try {
      if (nativeConfig) {
        const snap = await nativeFetchMikrotikSnapshot(nativeConfig);
        setSnapshot(snap);
        showToast('تم تحديث جميع البيانات من الميكروتيك.');
        return;
      }
      const res = await fetch(`${apiBase}/api/mikrotik/snapshot`, {
        method: 'POST',
        headers: await buildBackendApiHeaders({
          Authorization: `Bearer ${sessionToken}`,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'تعذر تحديث البيانات.');
      setSnapshot(data.snapshot);
      showToast('تم تحديث جميع البيانات من الميكروتيك.');
    } catch (err) {
      setErrorMsg(formatConnectionError(err, { useLocalBridge, localBridgeUrl }));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!autoRefresh || !snapshot) return;
    const id = window.setInterval(() => {
      void handleRefresh();
    }, 15_000);
    return () => window.clearInterval(id);
  }, [autoRefresh, snapshot, isDemoSession, sessionToken, nativeConfig]);

  const handleDisconnect = async () => {
    if (!isDemoSession && !nativeConfig && sessionToken) {
      void buildBackendApiHeaders({ Authorization: `Bearer ${sessionToken}` }).then((headers) =>
        fetch(`${apiBase}/api/mikrotik/disconnect`, {
          method: 'POST',
          headers,
        }).catch(() => undefined)
      );
    }
    setAutoRefresh(false);
    setNativeConfig(null);
    setSessionToken(null);
    setIsDemoSession(false);
    setSnapshot(null);
    setPassword(adminVault.mikrotikPassword || '');
    setErrorMsg(null);
  };

  const runAction = async (
    action: string,
    params: Record<string, unknown>,
    busyKey: string
  ) => {
    setActionBusy(busyKey);
    setErrorMsg(null);
    try {
      if (isDemoSession) {
        setSnapshot((prev) => {
          if (!prev) return prev;
          if (action === 'disconnect_ppp') {
            return { ...prev, pppActive: prev.pppActive.filter((p) => p.id !== params.id) };
          }
          if (action === 'toggle_ppp_secret') {
            return {
              ...prev,
              pppSecrets: prev.pppSecrets.map((s) =>
                s.id === params.id ? { ...s, disabled: Boolean(params.disabled) } : s
              ),
            };
          }
          if (action === 'add_ppp_secret') {
            const newId = `*S${Date.now().toString(36)}`;
            return {
              ...prev,
              pppSecrets: [
                {
                  id: newId,
                  name: String(params.name),
                  service: 'pppoe',
                  profile: String(params.profile || 'default'),
                  localAddress: '172.16.100.1',
                  remoteAddress: '',
                  disabled: false,
                  comment: String(params.comment || ''),
                  lastLoggedOut: '',
                },
                ...prev.pppSecrets,
              ],
            };
          }
          if (action === 'delete_ppp_secret') {
            return { ...prev, pppSecrets: prev.pppSecrets.filter((s) => s.id !== params.id) };
          }
          if (action === 'disconnect_hotspot') {
            return { ...prev, hotspotActive: prev.hotspotActive.filter((h) => h.id !== params.id) };
          }
          if (action === 'toggle_hotspot_user') {
            return {
              ...prev,
              hotspotUsers: prev.hotspotUsers.map((u) =>
                u.id === params.id ? { ...u, disabled: Boolean(params.disabled) } : u
              ),
            };
          }
          if (action === 'add_hotspot_user') {
            const newId = `*HU${Date.now().toString(36)}`;
            return {
              ...prev,
              hotspotUsers: [
                {
                  id: newId,
                  name: String(params.name),
                  profile: String(params.profile || 'default'),
                  server: 'hs-main',
                  uptime: '0s',
                  bytesIn: 0,
                  bytesOut: 0,
                  disabled: false,
                  comment: String(params.comment || ''),
                },
                ...prev.hotspotUsers,
              ],
            };
          }
          if (action === 'make_lease_static') {
            return {
              ...prev,
              dhcpLeases: prev.dhcpLeases.map((l) =>
                l.id === params.id ? { ...l, dynamic: false, expiresAfter: '' } : l
              ),
            };
          }
          if (action === 'delete_lease') {
            return {
              ...prev,
              dhcpLeases: prev.dhcpLeases.filter((l) => l.id !== params.id),
            };
          }
          return prev;
        });
        showToast('تم تنفيذ الإجراء وتحديث بيانات الميكروتيك بنجاح.');
        return;
      }

      if (nativeConfig) {
        const res = await nativeExecuteMikrotikAction(nativeConfig, action, params);
        setSnapshot(res.snapshot);
        showToast(res.message);
        return;
      }

      if (!sessionToken) return;
      const res = await fetch(`${apiBase}/api/mikrotik/action`, {
        method: 'POST',
        headers: await buildBackendApiHeaders({
          Authorization: `Bearer ${sessionToken}`,
        }),
        body: JSON.stringify({ action, params }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'فشل تنفيذ الإجراء.');
      setSnapshot(data.snapshot);
      showToast(data.message || 'تم تنفيذ الإجراء بنجاح.');
    } catch (err) {
      setErrorMsg(formatConnectionError(err, { useLocalBridge, localBridgeUrl }));
    } finally {
      setActionBusy(null);
    }
  };

  const handleExportJson = () => {
    if (!snapshot) return;
    const blob = new Blob([JSON.stringify(snapshot, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `mikrotik-${snapshot.identity.replace(/[^a-zA-Z0-9_-]/g, '_')}.json`;
    a.click();
    URL.revokeObjectURL(url);
    showToast('تم تصدير جميع بيانات الميكروتيك بصيغة JSON.');
  };

  const handleExportLeasesCsv = () => {
    if (!snapshot) return;
    const header = ['Address', 'MAC', 'HostName', 'Server', 'Status', 'Type', 'Expires', 'Comment'];
    const rows = snapshot.dhcpLeases.map((l) => [
      l.address,
      l.macAddress,
      l.hostName,
      l.server,
      l.status,
      l.dynamic ? 'Dynamic' : 'Static',
      l.expiresAfter,
      l.comment,
    ]);
    const csv = [header, ...rows]
      .map((r) => r.map((c) => `"${String(c ?? '').replace(/"/g, '""')}"`).join(','))
      .join('\n');
    const blob = new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `dhcp-leases-${snapshot.identity.replace(/[^a-zA-Z0-9_-]/g, '_')}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    showToast('تم تصدير سجلات DHCP Leases بصيغة CSV.');
  };

  const handleSyncToDashboard = async () => {
    if (!snapshot || !isAdmin) return;
    try {
      const ipMatch = snapshot.ipAddresses[0]?.address?.split('/')[0] || '10.10.0.1';
      await saveDevice({
        name: snapshot.identity,
        ip: /^\d{1,3}(\.\d{1,3}){3}$/.test(snapshot.host) ? snapshot.host : ipMatch,
        type: 'mikrotik',
        role: 'core',
        site: 'ميكروتيك متصل مباشرة',
        pollMode: 'api',
        enabled: true,
        notes: `${snapshot.resource.boardName} · RouterOS ${snapshot.resource.version}`,
      });
      showToast(`تمت إضافة/مزامنة الراوتر (${snapshot.identity}) في لوحة أجهزة Mossad Net.`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'تعذر مزامنة الجهاز في لوحة Mossad Net.');
    }
  };

  const q = search.trim().toLowerCase();

  const filteredInterfaces = useMemo(
    () =>
      (snapshot?.interfaces ?? []).filter(
        (i) =>
          !q ||
          i.name.toLowerCase().includes(q) ||
          i.type.toLowerCase().includes(q) ||
          i.comment.toLowerCase().includes(q) ||
          i.macAddress.toLowerCase().includes(q)
      ),
    [snapshot, q]
  );

  const filteredPppSecrets = useMemo(
    () =>
      (snapshot?.pppSecrets ?? []).filter(
        (s) =>
          !q ||
          s.name.toLowerCase().includes(q) ||
          s.profile.toLowerCase().includes(q) ||
          s.comment.toLowerCase().includes(q)
      ),
    [snapshot, q]
  );

  const filteredLeases = useMemo(
    () =>
      (snapshot?.dhcpLeases ?? []).filter((l) => {
        if (leaseFilter === 'dynamic' && !l.dynamic) return false;
        if (leaseFilter === 'static' && l.dynamic) return false;
        if (!q) return true;
        return (
          l.address.toLowerCase().includes(q) ||
          l.macAddress.toLowerCase().includes(q) ||
          l.hostName.toLowerCase().includes(q) ||
          l.comment.toLowerCase().includes(q) ||
          l.server.toLowerCase().includes(q)
        );
      }),
    [snapshot, leaseFilter, q]
  );

  const filteredLogs = useMemo(
    () =>
      (snapshot?.logs ?? []).filter(
        (lg) =>
          !q ||
          lg.message.toLowerCase().includes(q) ||
          lg.topics.toLowerCase().includes(q)
      ),
    [snapshot, q]
  );

  const subTabs: Array<{ id: SubTab; label: string; count?: number; icon: React.ComponentType<{ className?: string }> }> =
    snapshot
      ? [
          { id: 'system', label: 'النظام والـ LEDs', count: snapshot.leds.length, icon: Cpu },
          { id: 'interfaces', label: 'الواجهات', count: snapshot.interfaces.length, icon: Network },
          { id: 'pppoe', label: 'PPPoE', count: snapshot.pppActive.length, icon: Users },
          { id: 'hotspot', label: 'الهوتسبوت', count: snapshot.hotspotActive.length, icon: Wifi },
          { id: 'wireless', label: 'الوايرلس', count: snapshot.wireless.length, icon: Activity },
          { id: 'leases', label: 'DHCP الليزات', count: snapshot.dhcpLeases.length, icon: Server },
          { id: 'queues_logs', label: 'Queues والسجل', count: snapshot.queues.length, icon: ScrollText },
        ]
      : [];

  const macAlerts = useMemo(
    () => detectMacCloningAndSharing({ snapshot, fleetClients: clients }),
    [snapshot, clients]
  );

  const towerSignalWarnings = useMemo(
    () => evaluateTowerSignalHealth(devices, deviceStates),
    [devices, deviceStates]
  );

  const liveWirelessWarnings = useMemo(
    () => evaluateLiveWirelessCcq(snapshot),
    [snapshot]
  );

  const handleSwitchRouter = async (routerId: string) => {
    const target = routerProfiles.find((r) => r.id === routerId);
    if (!target) return;
    await selectActiveRouter(routerId);
    const localSecret = loadLocalRouterSecretsMap()[routerId];
    setHost(target.host);
    setPort(String(target.port));
    setProtocol(target.protocol);
    setUsername(target.username);
    if (localSecret?.mikrotikPassword) {
      setPassword(localSecret.mikrotikPassword);
    }
    setSnapshot(null);
    setToast(`تم التبديل إلى الراوتر: ${target.name} (${target.host}). اضغط "اتصال" لقراءة بياناته.`);
  };

  const handleAddRouter = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newRouterName.trim() || !newRouterHost.trim()) return;
    await saveRouterProfile(
      {
        name: newRouterName.trim(),
        site: newRouterSite.trim() || undefined,
        host: newRouterHost.trim(),
        port: Number(newRouterPort) || 8728,
        protocol: 'api',
        username: newRouterUser.trim() || 'admin',
        usermanUrl: `http://${newRouterHost.trim()}/userman`,
        usermanVersion: 'auto',
        isDefault: routerProfiles.length === 0,
        enabled: true,
      },
      newRouterPass ? { mikrotikPassword: newRouterPass } : undefined
    );
    setNewRouterName('');
    setNewRouterSite('');
    setNewRouterHost('');
    setNewRouterPass('');
    setAddRouterOpen(false);
    setToast('تمت إضافة الراوتر الجديد إلى قائمة أجهزة الميكروتيك (كلمة المرور محفوظة محلياً فقط).');
  };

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

      {/* Multi-Router Switcher & Inventory Bar */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-xs font-bold text-slate-900 dark:text-white">
            <Router className="w-4 h-4 text-sky-500" />
            <span>إدارة تعدد الروترات (Multi-Router — {routerProfiles.length})</span>
          </div>
          {isAdmin && (
            <button
              type="button"
              onClick={() => setAddRouterOpen((v) => !v)}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-sky-600 hover:bg-sky-500 text-white text-xs font-semibold cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              إضافة راوتر / فرع
            </button>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {routerProfiles.length === 0 ? (
            <span className="text-xs text-slate-400">
              يمكنك حفظ أكثر من راوتر ميكروتيك (فروع أو أبراج منفصلة) والتبديل بينها بضغطة واحدة.
            </span>
          ) : (
            routerProfiles.map((r) => {
              const isSelected = r.id === activeRouterId || r.host === host;
              return (
                <div
                  key={r.id}
                  className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs ${
                    isSelected
                      ? 'border-sky-500 bg-sky-50 dark:bg-sky-500/15 text-sky-700 dark:text-sky-300 font-bold'
                      : 'border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-700 dark:text-slate-300'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => handleSwitchRouter(r.id)}
                    className="flex items-center gap-1.5 cursor-pointer"
                  >
                    <span className={`w-2 h-2 rounded-full ${isSelected ? 'bg-emerald-500' : 'bg-slate-400'}`} />
                    <span>{r.name}</span>
                    <span className="text-[10px] font-mono-num opacity-75" dir="ltr">
                      ({r.host})
                    </span>
                  </button>
                  {isAdmin && routerProfiles.length > 1 && (
                    <button
                      type="button"
                      onClick={() => deleteRouterProfile(r.id)}
                      title="حذف الراوتر"
                      className="p-0.5 text-rose-500 hover:bg-rose-500/10 rounded cursor-pointer"
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  )}
                </div>
              );
            })
          )}
        </div>

        {addRouterOpen && isAdmin && (
          <form onSubmit={handleAddRouter} className="grid grid-cols-1 sm:grid-cols-3 lg:grid-cols-6 gap-2 pt-2 border-t border-slate-200 dark:border-slate-800">
            <input
              required
              placeholder="اسم الراوتر / الفرع *"
              value={newRouterName}
              onChange={(e) => setNewRouterName(e.target.value)}
              className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2.5 py-1.5 text-xs"
            />
            <input
              placeholder="الموقع / البرج"
              value={newRouterSite}
              onChange={(e) => setNewRouterSite(e.target.value)}
              className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2.5 py-1.5 text-xs"
            />
            <input
              required
              dir="ltr"
              placeholder="IP / Host *"
              value={newRouterHost}
              onChange={(e) => setNewRouterHost(e.target.value)}
              className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2.5 py-1.5 text-xs font-mono-num"
            />
            <input
              dir="ltr"
              placeholder="Port (8728)"
              value={newRouterPort}
              onChange={(e) => setNewRouterPort(e.target.value)}
              className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2.5 py-1.5 text-xs font-mono-num"
            />
            <input
              dir="ltr"
              placeholder="Username (admin)"
              value={newRouterUser}
              onChange={(e) => setNewRouterUser(e.target.value)}
              className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2.5 py-1.5 text-xs font-mono-num"
            />
            <div className="flex gap-1.5">
              <input
                type="password"
                dir="ltr"
                placeholder="Password (محلي)"
                value={newRouterPass}
                onChange={(e) => setNewRouterPass(e.target.value)}
                className="flex-1 min-w-0 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2.5 py-1.5 text-xs font-mono-num"
              />
              <button
                type="submit"
                className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold cursor-pointer shrink-0"
              >
                حفظ
              </button>
            </div>
          </form>
        )}
      </div>

      {/* Security & Wireless Signal Health Diagnostics Panel */}
      {(macAlerts.length > 0 || towerSignalWarnings.length > 0 || liveWirelessWarnings.length > 0) && (
        <div className="rounded-xl border border-amber-300 dark:border-amber-800/70 bg-amber-50/70 dark:bg-amber-950/25 p-4 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs font-bold text-amber-900 dark:text-amber-200">
              <ShieldAlert className="w-4 h-4 text-rose-500" />
              <span>
                فحص الأمان وجودة الإشارة ({macAlerts.length} تحذير MAC/مشاركة •{' '}
                {towerSignalWarnings.length + liveWirelessWarnings.length} تنبيه إشارة/CCQ)
              </span>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5 text-xs">
            {macAlerts.map((al) => (
              <div
                key={al.id}
                className="rounded-lg bg-white dark:bg-slate-900 border border-rose-200 dark:border-rose-800/60 p-3 flex items-start gap-2"
              >
                <AlertTriangle className="w-4 h-4 text-rose-500 shrink-0 mt-0.5" />
                <div className="space-y-0.5">
                  <div className="font-bold text-rose-700 dark:text-rose-300">
                    {al.kind === 'duplicate_mac_multi_user'
                      ? 'اشتباه استنساخ MAC (Duplicate MAC)'
                      : 'مشاركة حساب على أكثر من جهاز'}
                  </div>
                  <div className="text-slate-700 dark:text-slate-300">{al.detail}</div>
                </div>
              </div>
            ))}

            {towerSignalWarnings.map((tw) => (
              <div
                key={tw.deviceId}
                className="rounded-lg bg-white dark:bg-slate-900 border border-amber-200 dark:border-amber-800/60 p-3 flex items-start gap-2"
              >
                <Activity className="w-4 h-4 text-amber-500 shrink-0 mt-0.5" />
                <div className="space-y-0.5">
                  <div className="font-bold text-amber-700 dark:text-amber-300">
                    ضعف إشارة البرج: {tw.deviceName} ({tw.signalDbm} dBm)
                  </div>
                  <div className="text-slate-700 dark:text-slate-300">{tw.detail}</div>
                </div>
              </div>
            ))}

            {liveWirelessWarnings.map((lw) => (
              <div
                key={`${lw.iface}_${lw.mac}`}
                className="rounded-lg bg-white dark:bg-slate-900 border border-amber-200 dark:border-amber-800/60 p-3 flex items-start gap-2"
              >
                <Wifi className="w-4 h-4 text-amber-500 shrink-0 mt-0.5" />
                <div className="space-y-0.5">
                  <div className="font-bold text-amber-700 dark:text-amber-300 font-mono-num">
                    {lw.mac} ({lw.iface})
                  </div>
                  <div className="text-slate-700 dark:text-slate-300">{lw.reason}</div>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Connection Form (shown when disconnected) */}
      {!snapshot ? (
        <div className="grid grid-cols-1 xl:grid-cols-3 gap-5">
          <form
            onSubmit={handleConnect}
            className="xl:col-span-2 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 sm:p-6 space-y-5"
          >
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h2 className="text-lg font-bold text-slate-900 dark:text-white flex items-center gap-2">
                  <Router className="w-5 h-5 text-sky-600 dark:text-sky-400" />
                  الاتصال المباشر بجهاز الميكروتيك (MikroTik Live)
                </h2>
                <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">
                  أدخل بيانات الدخول لقراءة كل محتويات الراوتر مباشرة: الواجهات، عملاء PPPoE والهوتسبوت والوايرلس، سجلات DHCP Leases، الـ Queues، حساسات الحرارة والـ LEDs، والسجل الحي.
                </p>
              </div>
              <button
                type="button"
                onClick={handleStartDemo}
                className="inline-flex items-center gap-2 px-3.5 py-2 rounded-lg border border-sky-200 dark:border-sky-800 bg-sky-50 dark:bg-sky-950/50 text-sky-700 dark:text-sky-300 text-xs font-semibold hover:bg-sky-100 dark:hover:bg-sky-900/50 transition-colors cursor-pointer"
              >
                <PlugZap className="w-4 h-4" />
                تشغيل محاكاة ميكروتيك حية
              </button>
            </div>

            {errorMsg && (
              <div
                role="alert"
                className="rounded-lg border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 px-4 py-3 text-sm text-rose-700 dark:text-rose-300 space-y-2"
              >
                <p className="font-medium">{errorMsg}</p>
                {isPrivateLanError && (
                  <div className="text-xs bg-white/80 dark:bg-slate-900/80 rounded-md p-3 border border-rose-200/70 dark:border-rose-900 space-y-1 text-slate-700 dark:text-slate-300">
                    <div className="font-bold">للاتصال براوتر على شبكة داخلية (مثل 192.168.88.1):</div>
                    <div>
                      افتح تطبيق <strong>Mossad Net</strong> على هاتف الأندرويد المتصل بنفس شبكة الواي فاي للاتصال المباشر بالراوتر، أو فعّل MikroTik Cloud DDNS عبر{' '}
                      <code className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 font-mono-num text-[11px]" dir="ltr">
                        /ip cloud set ddns-enabled=yes
                      </code>
                    </div>
                  </div>
                )}
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="sm:col-span-2">
                <label htmlFor="mk-host" className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                  عنوان الراوتر (IP أو MikroTik Cloud DDNS)
                </label>
                <input
                  id="mk-host"
                  type="text"
                  dir="ltr"
                  value={host}
                  onChange={(e) => setHost(e.target.value)}
                  placeholder="مثال: 197.50.10.22 أو abc123.sn.mynetname.net"
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3.5 py-2.5 text-sm font-mono-num text-left focus:outline-none focus:ring-2 focus:ring-sky-500"
                />
              </div>

              <div>
                <label htmlFor="mk-protocol" className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                  بروتوكول الاتصال
                </label>
                <select
                  id="mk-protocol"
                  value={protocol}
                  onChange={(e) => handleProtocolChange(e.target.value as MikrotikProtocolMode)}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3.5 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-sky-500"
                >
                  <option value="api">RouterOS API (منفذ 8728 - v6 &amp; v7)</option>
                  <option value="api-ssl">RouterOS API SSL (منفذ 8729 - مشفر)</option>
                  <option value="rest-https">RouterOS v7 REST HTTPS (منفذ 443)</option>
                  <option value="rest-http">RouterOS v7 REST HTTP (منفذ 80)</option>
                </select>
              </div>

              <div>
                <label htmlFor="mk-port" className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                  رقم المنفذ (Port)
                </label>
                <input
                  id="mk-port"
                  type="number"
                  min={1}
                  max={65535}
                  dir="ltr"
                  value={port}
                  onChange={(e) => setPort(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3.5 py-2.5 text-sm font-mono-num text-left focus:outline-none focus:ring-2 focus:ring-sky-500"
                />
              </div>

              <div>
                <label htmlFor="mk-user" className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                  اسم المستخدم (Username)
                </label>
                <input
                  id="mk-user"
                  type="text"
                  dir="ltr"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  placeholder="admin"
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3.5 py-2.5 text-sm font-mono-num text-left focus:outline-none focus:ring-2 focus:ring-sky-500"
                />
              </div>

              <div>
                <label htmlFor="mk-pass" className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                  كلمة المرور (Password)
                </label>
                <div className="relative">
                  <input
                    id="mk-pass"
                    type={showPassword ? 'text' : 'password'}
                    dir="ltr"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="••••••••"
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3.5 py-2.5 pl-10 text-sm font-mono-num text-left focus:outline-none focus:ring-2 focus:ring-sky-500"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((s) => !s)}
                    aria-label={showPassword ? 'إخفاء كلمة المرور' : 'إظهار كلمة المرور'}
                    className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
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
                  <strong>الاتصال المباشر من الهاتف مفعّل:</strong> يمكنك إدخال عنوان الراوتر المحلي مباشرة (مثل <span dir="ltr" className="font-mono-num">192.168.88.1</span>) أو IP العام.
                </span>
              </div>
            )}

            {vaultConfigured && (
              <div className="rounded-lg border border-sky-200 dark:border-sky-800/70 bg-sky-50/70 dark:bg-sky-950/30 px-3.5 py-2 text-xs text-sky-800 dark:text-sky-200 flex items-center gap-2">
                <ShieldCheck className="w-4 h-4 text-sky-600 dark:text-sky-400 shrink-0" />
                <span>
                  تمت تعبئة بيانات الميكروتيك المحفوظة تلقائياً من تبويب <strong>«الإعداد والربط»</strong> — اضغط اتصال مباشرة.
                </span>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
              <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                <ShieldCheck className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                <span>بيانات الدخول محفوظة سحابياً في خزنة الإدارة المحمية (Admin-only) على Firebase فتظل جاهزة تلقائياً على كل أجهزتك.</span>
              </div>
              <button
                type="submit"
                disabled={loading}
                className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-sky-600 hover:bg-sky-700 disabled:opacity-60 text-white text-sm font-semibold transition-colors cursor-pointer"
              >
                <Plug className="w-4 h-4" />
                {loading ? 'جاري الاتصال وقراءة الراوتر...' : 'اتصال وقراءة كل البيانات'}
              </button>
            </div>
          </form>

          {/* Guide Sidebar */}
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4 text-sm">
            <h3 className="font-bold text-slate-900 dark:text-white">ماذا يقرأ Mossad Net من الميكروتيك؟</h3>
            <ul className="space-y-2 text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
              <li>• <strong>النظام والصحة والـ LEDs:</strong> المعالج، الرام، التخزين، الحرارة، الفولت، والمصابيح.</li>
              <li>• <strong>الواجهات والسرعات:</strong> كل منافذ Ethernet / SFP / VLAN / Bridge وسرعة الرفع والتحميل.</li>
              <li>• <strong>PPPoE &amp; Hotspot:</strong> الجلسات النشطة والحسابات المسجلة مع إمكانية الإضافة والتعطيل والقطع.</li>
              <li>• <strong>الوايرلس:</strong> جدول الاتصال (Registration Table) بقوة الإشارة dBm ونسبة CCQ.</li>
              <li>• <strong>سجلات DHCP (الليزات):</strong> كل الأجهزة المتصلة مع تثبيت الـ IP (Make Static) أو الحذف.</li>
              <li>• <strong>الـ Queues والسجل الحي:</strong> حدود السرعات وآخر 100 سطر من Log الراوتر.</li>
            </ul>
            <div className="pt-2 border-t border-slate-200 dark:border-slate-800 space-y-1.5">
              <div className="text-xs font-semibold text-slate-800 dark:text-slate-200">أوامر تفعيل API على الميكروتيك:</div>
              <pre
                dir="ltr"
                className="text-[11px] font-mono-num bg-slate-950 text-slate-200 rounded-lg p-3 overflow-x-auto leading-relaxed"
              >{`/ip service enable api
/ip service set api port=8728
/ip cloud set ddns-enabled=yes`}</pre>
            </div>
          </div>
        </div>
      ) : (
        /* Connected Explorer */
        <div className="space-y-4">
          {/* Connected Header Banner */}
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 flex flex-wrap items-center justify-between gap-4">
            <div className="flex items-center gap-3 min-w-0">
              <div className="w-10 h-10 rounded-lg bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 flex items-center justify-center shrink-0">
                <Router className="w-5 h-5" />
              </div>
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-base font-bold text-slate-900 dark:text-white truncate">
                    {snapshot.identity}
                  </h2>
                  <span className="text-xs font-semibold px-2 py-0.5 rounded bg-emerald-100 dark:bg-emerald-950 text-emerald-700 dark:text-emerald-300">
                    {isDemoSession ? 'محاكاة حية' : 'متصل مباشر'}
                  </span>
                </div>
                <div className="text-xs text-slate-500 dark:text-slate-400 flex flex-wrap items-center gap-2 mt-0.5">
                  <span className="font-mono-num" dir="ltr">{snapshot.host}</span>
                  <span>·</span>
                  <span className="font-mono-num" dir="ltr">{snapshot.resource.boardName}</span>
                  <span>·</span>
                  <span className="font-mono-num" dir="ltr">RouterOS {snapshot.resource.version}</span>
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <label className="inline-flex items-center gap-1.5 text-xs text-slate-600 dark:text-slate-300 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={autoRefresh}
                  onChange={(e) => setAutoRefresh(e.target.checked)}
                />
                تحديث تلقائي (15ث)
              </label>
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
                onClick={handleExportJson}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                تصدير JSON
              </button>
              {isAdmin && (
                <button
                  type="button"
                  onClick={handleSyncToDashboard}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-700 text-white text-xs font-semibold cursor-pointer"
                >
                  <Upload className="w-3.5 h-3.5" />
                  مزامنة مع اللوحة
                </button>
              )}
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

          {/* Quick KPI Strip */}
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5">
              <div className="text-xs text-slate-500 dark:text-slate-400">المعالج (CPU)</div>
              <div className="text-xl font-bold font-mono-num text-slate-900 dark:text-white mt-1">
                {snapshot.resource.cpuLoad}%
              </div>
              <div className="text-[11px] text-slate-400 mt-0.5">{snapshot.resource.cpuCount} نواة</div>
            </div>
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5">
              <div className="text-xs text-slate-500 dark:text-slate-400">الذاكرة (RAM)</div>
              <div className="text-xl font-bold font-mono-num text-slate-900 dark:text-white mt-1">
                {snapshot.resource.memPct}%
              </div>
              <div className="text-[11px] font-mono-num text-slate-400 mt-0.5">
                <span dir="ltr" className="inline-block">
                  {formatBytes(snapshot.resource.totalMemory - snapshot.resource.freeMemory)} / {formatBytes(snapshot.resource.totalMemory)}
                </span>
              </div>
            </div>
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5">
              <div className="text-xs text-slate-500 dark:text-slate-400">نشط PPPoE</div>
              <div className="text-xl font-bold font-mono-num text-sky-600 dark:text-sky-400 mt-1">
                {snapshot.pppActive.length}
              </div>
              <div className="text-[11px] text-slate-400 mt-0.5">من أصل {snapshot.pppSecrets.length} حساب</div>
            </div>
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5">
              <div className="text-xs text-slate-500 dark:text-slate-400">نشط هوتسبوت</div>
              <div className="text-xl font-bold font-mono-num text-emerald-600 dark:text-emerald-400 mt-1">
                {snapshot.hotspotActive.length}
              </div>
              <div className="text-[11px] text-slate-400 mt-0.5">من أصل {snapshot.hotspotUsers.length} كارت</div>
            </div>
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5">
              <div className="text-xs text-slate-500 dark:text-slate-400">سجلات DHCP</div>
              <div className="text-xl font-bold font-mono-num text-slate-900 dark:text-white mt-1">
                {snapshot.dhcpLeases.length}
              </div>
              <div className="text-[11px] text-slate-400 mt-0.5">
                {snapshot.dhcpLeases.filter((l) => !l.dynamic).length} ثابتة (Static)
              </div>
            </div>
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5">
              <div className="text-xs text-slate-500 dark:text-slate-400">مدة التشغيل</div>
              <div className="text-base font-bold font-mono-num text-slate-900 dark:text-white mt-1.5 truncate">
                <span dir="ltr" className="inline-block">{snapshot.resource.uptime}</span>
              </div>
              <div className="text-[11px] text-slate-400 mt-0.5">{snapshot.interfaces.filter((i) => i.running).length} واجهة نشطة</div>
            </div>
          </div>

          {errorMsg && (
            <div role="alert" className="rounded-lg border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 px-4 py-2.5 text-sm text-rose-700 dark:text-rose-300">
              {errorMsg}
            </div>
          )}

          {/* Sub-navigation Tabs + Search */}
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 dark:border-slate-800 pb-3">
            <div className="flex flex-wrap items-center gap-1.5" role="tablist" aria-label="أقسام بيانات الميكروتيك">
              {subTabs.map((t) => {
                const Icon = t.icon;
                const active = subTab === t.id;
                return (
                  <button
                    key={t.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => setSubTab(t.id)}
                    className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                      active
                        ? 'bg-sky-600 text-white'
                        : 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                    }`}
                  >
                    <Icon className="w-3.5 h-3.5" />
                    <span>{t.label}</span>
                    {t.count !== undefined && (
                      <span className={`font-mono-num text-[11px] px-1.5 py-0.2 rounded ${active ? 'bg-white/20 text-white' : 'bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400'}`}>
                        {t.count}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>

            {subTab !== 'system' && (
              <div className="relative w-full sm:w-64">
                <Search className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2" />
                <input
                  type="search"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="بحث بالاسم أو IP أو MAC..."
                  aria-label="بحث داخل بيانات الميكروتيك"
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 pr-9 pl-3 py-1.5 text-xs focus:outline-none focus:ring-2 focus:ring-sky-500"
                />
              </div>
            )}
          </div>

          {/* SUBTAB 1: SYSTEM + HEALTH + LEDs + IP ADDRESSES */}
          {subTab === 'system' && (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              {/* RouterBoard & Health */}
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-4">
                <h3 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
                  <Gauge className="w-4 h-4 text-sky-500" />
                  مواصفات العتاد وحساسات الصحة (System Health)
                </h3>
                <div className="grid grid-cols-2 gap-2.5 text-xs">
                  <div className="p-2.5 rounded-lg bg-slate-50 dark:bg-slate-950/60">
                    <div className="text-slate-500">الموديل</div>
                    <div className="font-mono-num font-semibold mt-0.5">
                      <span dir="ltr" className="inline-block">{snapshot.routerboard.model || snapshot.resource.boardName}</span>
                    </div>
                  </div>
                  <div className="p-2.5 rounded-lg bg-slate-50 dark:bg-slate-950/60">
                    <div className="text-slate-500">الرقم التسلسلي</div>
                    <div className="font-mono-num font-semibold mt-0.5">
                      <span dir="ltr" className="inline-block">{snapshot.routerboard.serialNumber || '—'}</span>
                    </div>
                  </div>
                  <div className="p-2.5 rounded-lg bg-slate-50 dark:bg-slate-950/60">
                    <div className="text-slate-500">المعالج والمعمارية</div>
                    <div className="font-mono-num font-semibold mt-0.5">
                      <span dir="ltr" className="inline-block">{snapshot.resource.cpu} ({snapshot.resource.architecture})</span>
                    </div>
                  </div>
                  <div className="p-2.5 rounded-lg bg-slate-50 dark:bg-slate-950/60">
                    <div className="text-slate-500">مساحة التخزين المتاحة</div>
                    <div className="font-mono-num font-semibold mt-0.5">
                      <span dir="ltr" className="inline-block">
                        {formatBytes(snapshot.resource.freeHddSpace)} / {formatBytes(snapshot.resource.totalHddSpace)}
                      </span>
                    </div>
                  </div>
                </div>
                {snapshot.health.length > 0 && (
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 pt-2 border-t border-slate-200 dark:border-slate-800">
                    {snapshot.health.map((h) => (
                      <div key={h.name} className="rounded-lg border border-slate-200 dark:border-slate-800 px-3 py-2 text-xs">
                        <div className="text-slate-500 truncate font-mono-num" dir="ltr">{h.name}</div>
                        <div className="font-mono-num font-bold text-slate-900 dark:text-white mt-0.5" dir="ltr">
                          {h.value} {h.type}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* LEDs (/system/leds) */}
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3">
                <h3 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
                  <Lightbulb className="w-4 h-4 text-amber-500" />
                  مؤشرات الليدات (/system/leds)
                </h3>
                {snapshot.leds.length === 0 ? (
                  <p className="text-xs text-slate-500">لا توجد إعدادات LEDs مخصصة على هذا الموديل.</p>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-xs text-right">
                      <thead className="text-slate-500 border-b border-slate-200 dark:border-slate-800">
                        <tr>
                          <th className="py-2 font-semibold">الـ LED</th>
                          <th className="py-2 font-semibold">النوع</th>
                          <th className="py-2 font-semibold">الواجهة</th>
                          <th className="py-2 font-semibold">الحالة</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                        {snapshot.leds.map((led) => (
                          <tr key={led.id}>
                            <td className="py-2 font-mono-num font-semibold" dir="ltr">{led.leds || '—'}</td>
                            <td className="py-2 font-mono-num text-slate-600 dark:text-slate-300" dir="ltr">{led.type || '—'}</td>
                            <td className="py-2 font-mono-num text-slate-600 dark:text-slate-300" dir="ltr">{led.interfaceName || '—'}</td>
                            <td className="py-2">
                              <span className={`font-semibold ${led.disabled ? 'text-slate-400' : 'text-emerald-600 dark:text-emerald-400'}`}>
                                {led.disabled ? 'معطّل' : 'فعّال'}
                              </span>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              {/* IP Addresses (/ip/address) */}
              <div className="lg:col-span-2 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3">
                <h3 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
                  <HardDrive className="w-4 h-4 text-sky-500" />
                  عناوين الشبكة (/ip/address)
                </h3>
                <div className="overflow-x-auto">
                  <table className="w-full text-xs text-right">
                    <thead className="text-slate-500 border-b border-slate-200 dark:border-slate-800">
                      <tr>
                        <th className="py-2 px-2">العنوان (CIDR)</th>
                        <th className="py-2 px-2">الشبكة</th>
                        <th className="py-2 px-2">الواجهة</th>
                        <th className="py-2 px-2">الملاحظة</th>
                        <th className="py-2 px-2">الحالة</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                      {snapshot.ipAddresses.map((ip) => (
                        <tr key={ip.id}>
                          <td className="py-2 px-2 font-mono-num font-semibold" dir="ltr">{ip.address}</td>
                          <td className="py-2 px-2 font-mono-num text-slate-500" dir="ltr">{ip.network}</td>
                          <td className="py-2 px-2 font-mono-num" dir="ltr">{ip.interfaceName}</td>
                          <td className="py-2 px-2 text-slate-600 dark:text-slate-300">{ip.comment || '—'}</td>
                          <td className="py-2 px-2">
                            <span className={ip.disabled ? 'text-rose-500 font-semibold' : 'text-emerald-600 dark:text-emerald-400 font-semibold'}>
                              {ip.disabled ? 'معطّل' : 'نشط'}
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}

          {/* SUBTAB 2: INTERFACES */}
          {subTab === 'interfaces' && (
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-xs text-right">
                  <thead className="bg-slate-50 dark:bg-slate-950/70 text-slate-500 border-b border-slate-200 dark:border-slate-800">
                    <tr>
                      <th className="py-2.5 px-3">الواجهة</th>
                      <th className="py-2.5 px-3">النوع</th>
                      <th className="py-2.5 px-3">الحالة</th>
                      <th className="py-2.5 px-3">MAC</th>
                      <th className="py-2.5 px-3">سرعة RX / TX</th>
                      <th className="py-2.5 px-3">إجمالي RX / TX</th>
                      <th className="py-2.5 px-3">ملاحظة</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {filteredInterfaces.map((iface) => (
                      <tr key={iface.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/30">
                        <td className="py-2.5 px-3 font-mono-num font-semibold" dir="ltr">{iface.name}</td>
                        <td className="py-2.5 px-3 font-mono-num text-slate-500">{iface.type}</td>
                        <td className="py-2.5 px-3">
                          <span className={`font-semibold ${iface.disabled ? 'text-slate-400' : iface.running ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-600 dark:text-amber-400'}`}>
                            {iface.disabled ? 'معطّلة' : iface.running ? 'متصلة (R)' : 'غير موصولة'}
                          </span>
                        </td>
                        <td className="py-2.5 px-3 font-mono-num text-slate-500" dir="ltr">{iface.macAddress || '—'}</td>
                        <td className="py-2.5 px-3 font-mono-num" dir="ltr">
                          <span className="text-sky-600 dark:text-sky-400">{formatBps(iface.rxBps)}</span>
                          {' / '}
                          <span className="text-emerald-600 dark:text-emerald-400">{formatBps(iface.txBps)}</span>
                        </td>
                        <td className="py-2.5 px-3 font-mono-num text-slate-600 dark:text-slate-300" dir="ltr">
                          {formatBytes(iface.rxBytes)} / {formatBytes(iface.txBytes)}
                        </td>
                        <td className="py-2.5 px-3 text-slate-500">{iface.comment || '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* SUBTAB 3: PPPOE ACTIVE & SECRETS */}
          {subTab === 'pppoe' && (
            <div className="space-y-4">
              {/* Active Sessions */}
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
                <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
                  <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                    جلسات PPPoE النشطة الآن ({snapshot.pppActive.length})
                  </h3>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-xs text-right">
                    <thead className="bg-slate-50 dark:bg-slate-950/70 text-slate-500 border-b border-slate-200 dark:border-slate-800">
                      <tr>
                        <th className="py-2.5 px-3">اسم العميل</th>
                        <th className="py-2.5 px-3">IP</th>
                        <th className="py-2.5 px-3">Caller ID (MAC)</th>
                        <th className="py-2.5 px-3">مدة الاتصال</th>
                        <th className="py-2.5 px-3">إجراء</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                      {snapshot.pppActive.length === 0 ? (
                        <tr>
                          <td colSpan={5} className="py-6 text-center text-slate-500">لا توجد جلسات PPPoE نشطة حالياً.</td>
                        </tr>
                      ) : (
                        snapshot.pppActive.map((p) => (
                          <tr key={p.id}>
                            <td className="py-2.5 px-3 font-mono-num font-semibold" dir="ltr">{p.name}</td>
                            <td className="py-2.5 px-3 font-mono-num" dir="ltr">{p.address}</td>
                            <td className="py-2.5 px-3 font-mono-num text-slate-500" dir="ltr">{p.callerId || '—'}</td>
                            <td className="py-2.5 px-3 font-mono-num" dir="ltr">{p.uptime}</td>
                            <td className="py-2.5 px-3">
                              <div className="flex items-center gap-1.5">
                                {p.address && (
                                  <button
                                    type="button"
                                    aria-label={`إدارة أكسيس ${p.name}`}
                                    onClick={() => setCpeTarget({ ip: p.address, label: `عميل PPPoE: ${p.name}` })}
                                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-sky-200 dark:border-sky-800 bg-sky-50/70 dark:bg-sky-950/40 text-sky-700 dark:text-sky-300 hover:bg-sky-100 dark:hover:bg-sky-900/50 font-semibold cursor-pointer"
                                  >
                                    <Wifi className="w-3 h-3" />
                                    إدارة الأكسيس
                                  </button>
                                )}
                                <button
                                  type="button"
                                  disabled={actionBusy === `disc-ppp-${p.id}`}
                                  onClick={() => runAction('disconnect_ppp', { id: p.id }, `disc-ppp-${p.id}`)}
                                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-rose-200 dark:border-rose-800 text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 font-semibold cursor-pointer"
                                >
                                  <Power className="w-3 h-3" />
                                  قطع اتصال
                                </button>
                              </div>
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Secrets */}
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
                <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                    حسابات PPPoE المسجلة (Secrets - {filteredPppSecrets.length})
                  </h3>
                  <button
                    type="button"
                    onClick={() => setAddPppOpen(true)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-700 text-white text-xs font-semibold cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    إضافة حساب PPPoE
                  </button>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-xs text-right">
                    <thead className="bg-slate-50 dark:bg-slate-950/70 text-slate-500 border-b border-slate-200 dark:border-slate-800">
                      <tr>
                        <th className="py-2.5 px-3">المستخدم</th>
                        <th className="py-2.5 px-3">الباقة (Profile)</th>
                        <th className="py-2.5 px-3">الحالة</th>
                        <th className="py-2.5 px-3">ملاحظة</th>
                        <th className="py-2.5 px-3">إجراءات</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                      {filteredPppSecrets.map((s) => (
                        <tr key={s.id}>
                          <td className="py-2.5 px-3 font-mono-num font-semibold" dir="ltr">{s.name}</td>
                          <td className="py-2.5 px-3 font-mono-num" dir="ltr">{s.profile}</td>
                          <td className="py-2.5 px-3">
                            <span className={s.disabled ? 'text-rose-600 dark:text-rose-400 font-semibold' : 'text-emerald-600 dark:text-emerald-400 font-semibold'}>
                              {s.disabled ? 'معطّل' : 'فعّال'}
                            </span>
                          </td>
                          <td className="py-2.5 px-3 text-slate-500">{s.comment || '—'}</td>
                          <td className="py-2.5 px-3 flex items-center gap-2">
                            <button
                              type="button"
                              disabled={actionBusy === `tog-ppp-${s.id}`}
                              onClick={() =>
                                runAction('toggle_ppp_secret', { id: s.id, disabled: !s.disabled }, `tog-ppp-${s.id}`)
                              }
                              className="px-2.5 py-1 rounded border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 font-semibold cursor-pointer"
                            >
                              {s.disabled ? 'تفعيل' : 'تعطيل'}
                            </button>
                            <button
                              type="button"
                              aria-label={`حذف حساب ${s.name}`}
                              disabled={actionBusy === `del-ppp-${s.id}`}
                              onClick={() => runAction('delete_ppp_secret', { id: s.id }, `del-ppp-${s.id}`)}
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
            </div>
          )}

          {/* SUBTAB 4: HOTSPOT */}
          {subTab === 'hotspot' && (
            <div className="space-y-4">
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
                <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800">
                  <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                    عملاء الهوتسبوت النشطون ({snapshot.hotspotActive.length})
                  </h3>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-xs text-right">
                    <thead className="bg-slate-50 dark:bg-slate-950/70 text-slate-500 border-b border-slate-200 dark:border-slate-800">
                      <tr>
                        <th className="py-2.5 px-3">الكارت / المستخدم</th>
                        <th className="py-2.5 px-3">IP</th>
                        <th className="py-2.5 px-3">MAC</th>
                        <th className="py-2.5 px-3">المدة</th>
                        <th className="py-2.5 px-3">الاستهلاك</th>
                        <th className="py-2.5 px-3">إجراء</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                      {snapshot.hotspotActive.map((h) => (
                        <tr key={h.id}>
                          <td className="py-2.5 px-3 font-mono-num font-semibold" dir="ltr">{h.user}</td>
                          <td className="py-2.5 px-3 font-mono-num" dir="ltr">{h.address}</td>
                          <td className="py-2.5 px-3 font-mono-num text-slate-500" dir="ltr">{h.macAddress}</td>
                          <td className="py-2.5 px-3 font-mono-num" dir="ltr">{h.uptime}</td>
                          <td className="py-2.5 px-3 font-mono-num" dir="ltr">
                            {formatBytes(h.bytesIn + h.bytesOut)}
                          </td>
                          <td className="py-2.5 px-3">
                            <button
                              type="button"
                              onClick={() => runAction('disconnect_hotspot', { id: h.id }, `disc-hs-${h.id}`)}
                              className="px-2.5 py-1 rounded border border-rose-200 dark:border-rose-800 text-rose-600 dark:text-rose-400 font-semibold cursor-pointer"
                            >
                              قطع اتصال
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
                <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
                  <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                    مستخدمو الهوتسبوت ({snapshot.hotspotUsers.length})
                  </h3>
                  <button
                    type="button"
                    onClick={() => setAddHsOpen(true)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-700 text-white text-xs font-semibold cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    إضافة مستخدم هوتسبوت
                  </button>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-xs text-right">
                    <thead className="bg-slate-50 dark:bg-slate-950/70 text-slate-500 border-b border-slate-200 dark:border-slate-800">
                      <tr>
                        <th className="py-2.5 px-3">المستخدم</th>
                        <th className="py-2.5 px-3">الباقة</th>
                        <th className="py-2.5 px-3">المدة المستهلكة</th>
                        <th className="py-2.5 px-3">البيانات</th>
                        <th className="py-2.5 px-3">الحالة</th>
                        <th className="py-2.5 px-3">إجراء</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                      {snapshot.hotspotUsers.map((u) => (
                        <tr key={u.id}>
                          <td className="py-2.5 px-3 font-mono-num font-semibold" dir="ltr">{u.name}</td>
                          <td className="py-2.5 px-3 font-mono-num" dir="ltr">{u.profile}</td>
                          <td className="py-2.5 px-3 font-mono-num" dir="ltr">{u.uptime}</td>
                          <td className="py-2.5 px-3 font-mono-num" dir="ltr">{formatBytes(u.bytesIn + u.bytesOut)}</td>
                          <td className="py-2.5 px-3">
                            <span className={u.disabled ? 'text-rose-600 font-semibold' : 'text-emerald-600 dark:text-emerald-400 font-semibold'}>
                              {u.disabled ? 'معطّل' : 'فعّال'}
                            </span>
                          </td>
                          <td className="py-2.5 px-3">
                            <button
                              type="button"
                              onClick={() => runAction('toggle_hotspot_user', { id: u.id, disabled: !u.disabled }, `tog-hs-${u.id}`)}
                              className="px-2.5 py-1 rounded border border-slate-200 dark:border-slate-700 font-semibold cursor-pointer"
                            >
                              {u.disabled ? 'تفعيل' : 'تعطيل'}
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}

          {/* SUBTAB 5: WIRELESS */}
          {subTab === 'wireless' && (
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-xs text-right">
                  <thead className="bg-slate-50 dark:bg-slate-950/70 text-slate-500 border-b border-slate-200 dark:border-slate-800">
                    <tr>
                      <th className="py-2.5 px-3">الواجهة</th>
                      <th className="py-2.5 px-3">MAC</th>
                      <th className="py-2.5 px-3">الإشارة (dBm)</th>
                      <th className="py-2.5 px-3">CCQ</th>
                      <th className="py-2.5 px-3">سرعة TX / RX</th>
                      <th className="py-2.5 px-3">المدة</th>
                      <th className="py-2.5 px-3">ملاحظة</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {snapshot.wireless.length === 0 ? (
                      <tr>
                        <td colSpan={7} className="py-6 text-center text-slate-500">لا توجد محطات وايرلس متصلة على هذا الراوتر.</td>
                      </tr>
                    ) : (
                      snapshot.wireless.map((w) => (
                        <tr key={w.id}>
                          <td className="py-2.5 px-3 font-mono-num font-semibold" dir="ltr">{w.interfaceName}</td>
                          <td className="py-2.5 px-3 font-mono-num" dir="ltr">{w.macAddress}</td>
                          <td className="py-2.5 px-3 font-mono-num font-bold" dir="ltr">
                            <span className={w.signalDbm != null && w.signalDbm < -75 ? 'text-rose-600 dark:text-rose-400' : 'text-emerald-600 dark:text-emerald-400'}>
                              {w.signalDbm != null ? `${w.signalDbm} dBm` : '—'}
                            </span>
                          </td>
                          <td className="py-2.5 px-3 font-mono-num">{w.ccq != null ? `${w.ccq}%` : '—'}</td>
                          <td className="py-2.5 px-3 font-mono-num text-slate-500" dir="ltr">{w.txRate} / {w.rxRate}</td>
                          <td className="py-2.5 px-3 font-mono-num" dir="ltr">{w.uptime}</td>
                          <td className="py-2.5 px-3 text-slate-500">{w.comment || '—'}</td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* SUBTAB 6: DHCP LEASES */}
          {subTab === 'leases' && (
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
              <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                    سجلات <bdi>DHCP Leases</bdi> ({filteredLeases.length})
                  </h3>
                  <div className="flex items-center gap-1 mr-2">
                    {(['all', 'dynamic', 'static'] as const).map((f) => (
                      <button
                        key={f}
                        type="button"
                        onClick={() => setLeaseFilter(f)}
                        className={`px-2.5 py-1 rounded text-xs font-semibold cursor-pointer ${
                          leaseFilter === f
                            ? 'bg-sky-100 dark:bg-sky-950 text-sky-700 dark:text-sky-300'
                            : 'text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800'
                        }`}
                      >
                        {f === 'all' ? 'الكل' : f === 'dynamic' ? 'ديناميكي' : 'ثابت (Static)'}
                      </button>
                    ))}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={handleExportLeasesCsv}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  تصدير CSV
                </button>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-xs text-right">
                  <thead className="bg-slate-50 dark:bg-slate-950/70 text-slate-500 border-b border-slate-200 dark:border-slate-800">
                    <tr>
                      <th className="py-2.5 px-3">عنوان IP</th>
                      <th className="py-2.5 px-3">MAC</th>
                      <th className="py-2.5 px-3">اسم الجهاز</th>
                      <th className="py-2.5 px-3">السيرفر</th>
                      <th className="py-2.5 px-3">النوع</th>
                      <th className="py-2.5 px-3">الحالة</th>
                      <th className="py-2.5 px-3">إجراءات</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {filteredLeases.map((l) => (
                      <tr key={l.id}>
                        <td className="py-2.5 px-3 font-mono-num font-semibold" dir="ltr">{l.address}</td>
                        <td className="py-2.5 px-3 font-mono-num text-slate-500" dir="ltr">{l.macAddress}</td>
                        <td className="py-2.5 px-3 font-medium">{l.hostName || '—'}</td>
                        <td className="py-2.5 px-3 font-mono-num text-slate-500" dir="ltr">{l.server}</td>
                        <td className="py-2.5 px-3">
                          <span className={l.dynamic ? 'text-amber-600 dark:text-amber-400 font-semibold' : 'text-sky-600 dark:text-sky-400 font-semibold'}>
                            {l.dynamic ? 'ديناميكي' : 'ثابت'}
                          </span>
                        </td>
                        <td className="py-2.5 px-3 font-mono-num">{l.status || 'bound'}</td>
                        <td className="py-2.5 px-3 flex items-center gap-1.5">
                          {l.address && (
                            <button
                              type="button"
                              aria-label={`إدارة أكسيس ${l.address}`}
                              onClick={() =>
                                setCpeTarget({
                                  ip: l.address,
                                  label: l.hostName ? `DHCP: ${l.hostName}` : `DHCP: ${l.address}`,
                                })
                              }
                              className="inline-flex items-center gap-1 px-2 py-1 rounded border border-emerald-200 dark:border-emerald-800 bg-emerald-50/70 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 font-semibold hover:bg-emerald-100 dark:hover:bg-emerald-900/50 cursor-pointer"
                            >
                              <Wifi className="w-3 h-3" />
                              الأكسيس
                            </button>
                          )}
                          {l.dynamic && (
                            <button
                              type="button"
                              onClick={() => runAction('make_lease_static', { id: l.id }, `static-${l.id}`)}
                              className="inline-flex items-center gap-1 px-2 py-1 rounded border border-sky-200 dark:border-sky-800 text-sky-700 dark:text-sky-300 font-semibold hover:bg-sky-50 dark:hover:bg-sky-950/40 cursor-pointer"
                            >
                              <Pin className="w-3 h-3" />
                              تثبيت IP
                            </button>
                          )}
                          <button
                            type="button"
                            aria-label={`حذف سجل ${l.address}`}
                            onClick={() => runAction('delete_lease', { id: l.id }, `del-lease-${l.id}`)}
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

          {/* SUBTAB 7: QUEUES & LOGS */}
          {subTab === 'queues_logs' && (
            <div className="space-y-4">
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
                <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800">
                  <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                    تحديد السرعات (Simple Queues - {snapshot.queues.length})
                  </h3>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-xs text-right">
                    <thead className="bg-slate-50 dark:bg-slate-950/70 text-slate-500 border-b border-slate-200 dark:border-slate-800">
                      <tr>
                        <th className="py-2.5 px-3">الاسم</th>
                        <th className="py-2.5 px-3">الهدف (Target)</th>
                        <th className="py-2.5 px-3">الحد الأقصى</th>
                        <th className="py-2.5 px-3">السرعة الحالية</th>
                        <th className="py-2.5 px-3">الاستهلاك</th>
                        <th className="py-2.5 px-3">ملاحظة</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                      {snapshot.queues.map((qu) => (
                        <tr key={qu.id}>
                          <td className="py-2.5 px-3 font-semibold">{qu.name}</td>
                          <td className="py-2.5 px-3 font-mono-num" dir="ltr">{qu.target}</td>
                          <td className="py-2.5 px-3 font-mono-num text-sky-600 dark:text-sky-400" dir="ltr">{qu.maxLimit}</td>
                          <td className="py-2.5 px-3 font-mono-num" dir="ltr">{qu.rate || '—'}</td>
                          <td className="py-2.5 px-3 font-mono-num text-slate-500" dir="ltr">{qu.bytes || '—'}</td>
                          <td className="py-2.5 px-3 text-slate-500">{qu.comment || '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
                <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800">
                  <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                    السجل الحي للراوتر (RouterOS Logs - آخر {filteredLogs.length} حدث)
                  </h3>
                </div>
                <div className="divide-y divide-slate-100 dark:divide-slate-800 max-h-96 overflow-y-auto">
                  {filteredLogs.map((lg) => (
                    <div key={lg.id} className="px-4 py-2 text-xs flex flex-wrap items-baseline gap-3">
                      <span className="font-mono-num text-slate-400 shrink-0" dir="ltr">{lg.time}</span>
                      <span className="font-mono-num text-sky-600 dark:text-sky-400 shrink-0" dir="ltr">{lg.topics}</span>
                      <span className="font-mono-num text-slate-800 dark:text-slate-200 break-all" dir="ltr">{lg.message}</span>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Add PPPoE Secret Modal */}
      {addPppOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/60" role="dialog" aria-modal="true" aria-label="إضافة حساب PPPoE جديد">
          <div className="w-full max-w-md rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-slate-900 dark:text-white">إضافة حساب PPPoE جديد</h3>
              <button type="button" onClick={() => setAddPppOpen(false)} aria-label="إغلاق">
                <X className="w-5 h-5 text-slate-500" />
              </button>
            </div>
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                if (!newPppName.trim() || !newPppPass.trim()) return;
                await runAction(
                  'add_ppp_secret',
                  { name: newPppName.trim(), password: newPppPass.trim(), profile: newPppProfile, comment: newPppComment.trim() },
                  'add-ppp'
                );
                setNewPppName('');
                setNewPppPass('');
                setNewPppComment('');
                setAddPppOpen(false);
              }}
              className="space-y-3"
            >
              <div>
                <label htmlFor="new-ppp-name" className="block text-xs font-semibold mb-1">اسم المستخدم</label>
                <input
                  id="new-ppp-name"
                  required
                  dir="ltr"
                  value={newPppName}
                  onChange={(e) => setNewPppName(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono-num text-left"
                />
              </div>
              <div>
                <label htmlFor="new-ppp-pass" className="block text-xs font-semibold mb-1">كلمة المرور</label>
                <input
                  id="new-ppp-pass"
                  required
                  dir="ltr"
                  value={newPppPass}
                  onChange={(e) => setNewPppPass(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono-num text-left"
                />
              </div>
              <div>
                <label htmlFor="new-ppp-profile" className="block text-xs font-semibold mb-1">الباقة (Profile)</label>
                <select
                  id="new-ppp-profile"
                  value={newPppProfile}
                  onChange={(e) => setNewPppProfile(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
                >
                  {(snapshot?.pppProfiles.length ? snapshot.pppProfiles : ['default']).map((pr) => (
                    <option key={pr} value={pr}>{pr}</option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor="new-ppp-comment" className="block text-xs font-semibold mb-1">ملاحظة</label>
                <input
                  id="new-ppp-comment"
                  value={newPppComment}
                  onChange={(e) => setNewPppComment(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setAddPppOpen(false)} className="px-4 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold">
                  إلغاء
                </button>
                <button type="submit" className="px-4 py-2 rounded-lg bg-sky-600 hover:bg-sky-700 text-white text-xs font-semibold cursor-pointer">
                  حفظ في الميكروتيك
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Add Hotspot User Modal */}
      {addHsOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/60" role="dialog" aria-modal="true" aria-label="إضافة مستخدم هوتسبوت">
          <div className="w-full max-w-md rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-slate-900 dark:text-white">إضافة مستخدم هوتسبوت</h3>
              <button type="button" onClick={() => setAddHsOpen(false)} aria-label="إغلاق">
                <X className="w-5 h-5 text-slate-500" />
              </button>
            </div>
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                if (!newHsName.trim()) return;
                await runAction(
                  'add_hotspot_user',
                  { name: newHsName.trim(), password: newHsPass.trim(), profile: newHsProfile, comment: newHsComment.trim() },
                  'add-hs'
                );
                setNewHsName('');
                setNewHsPass('');
                setNewHsComment('');
                setAddHsOpen(false);
              }}
              className="space-y-3"
            >
              <div>
                <label htmlFor="new-hs-name" className="block text-xs font-semibold mb-1">اسم الكارت / المستخدم</label>
                <input
                  id="new-hs-name"
                  required
                  dir="ltr"
                  value={newHsName}
                  onChange={(e) => setNewHsName(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono-num text-left"
                />
              </div>
              <div>
                <label htmlFor="new-hs-pass" className="block text-xs font-semibold mb-1">كلمة المرور (اختياري)</label>
                <input
                  id="new-hs-pass"
                  dir="ltr"
                  value={newHsPass}
                  onChange={(e) => setNewHsPass(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono-num text-left"
                />
              </div>
              <div>
                <label htmlFor="new-hs-profile" className="block text-xs font-semibold mb-1">الباقة</label>
                <select
                  id="new-hs-profile"
                  value={newHsProfile}
                  onChange={(e) => setNewHsProfile(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
                >
                  {(snapshot?.hotspotProfiles.length ? snapshot.hotspotProfiles : ['default']).map((pr) => (
                    <option key={pr} value={pr}>{pr}</option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor="new-hs-comment" className="block text-xs font-semibold mb-1">ملاحظة</label>
                <input
                  id="new-hs-comment"
                  value={newHsComment}
                  onChange={(e) => setNewHsComment(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setAddHsOpen(false)} className="px-4 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold">
                  إلغاء
                </button>
                <button type="submit" className="px-4 py-2 rounded-lg bg-sky-600 hover:bg-sky-700 text-white text-xs font-semibold cursor-pointer">
                  إضافة
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
      {/* Client CPE Access Point Manager */}
      <CpeAccessModal
        open={Boolean(cpeTarget)}
        ip={cpeTarget?.ip || ''}
        label={cpeTarget?.label}
        onClose={() => setCpeTarget(null)}
      />
    </div>
  );
};
