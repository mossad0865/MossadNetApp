import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import {
  onAuthStateChanged,
  sendEmailVerification,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut,
  type User as FirebaseUser,
} from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import {
  auth,
  db,
  googleProvider,
  handleFirestoreError,
  OperationType,
  testFirestoreConnection,
} from '../lib/firebase';
import {
  DEFAULT_SETTINGS,
  DEFAULT_TOPOLOGY_LAYOUT,
  DEMO_AGENT_HEARTBEAT,
  DEMO_ALERTS,
  DEMO_AUDIT,
  DEMO_BACKUPS,
  DEMO_CLIENTS,
  DEMO_COMMANDS,
  DEMO_DEVICE_STATES,
  DEMO_DEVICES,
  generateDemoMetrics,
} from '../data/demoSeed';
import {
  DEFAULT_PORTAL_CONFIG,
  buildDemoPortalProfiles,
  buildPortalProfileFromUserMan,
  computePortalAccessKey,
  normalizePortalIdentifier,
  sanitizePortalUrl,
} from '../lib/customerPortal';
import {
  clearLocalAdminVault,
  isAdminVaultConfigured,
  loadLocalAdminVault,
  saveLocalAdminVault,
  type LocalAdminVault,
} from '../lib/adminVault';
import { shouldThrottleRefreshOrder } from '../lib/customerSync';
import { preservePortalMetadataOnPull } from '../lib/usermanMeta';
import { createDemoUserManSnapshot } from '../data/mikrotikDemo';
import {
  isNativeAndroidNetworkAvailable,
  nativeConnectUserManager,
  nativeFetchCustomerPortalUsage,
  parseUserManUrlClient,
  type NativeUserManConfig,
} from '../lib/nativeBridge';
import {
  canonicalSubscriberKey,
  deduplicateDevicesByIp,
  findDuplicatePortalProfiles,
  findExistingDeviceByIp,
  normalizeAdminInviteEmail,
  planPortalBatchSync,
} from '../lib/dedup';
import {
  BUILD_APP_VERSION,
  BUILD_GITHUB_REPO,
  DEFAULT_APP_UPDATE_POLICY,
  normalizeGithubRepo,
  normalizeSemver,
  sanitizeReleaseUrl,
} from '../lib/appUpdates';
import type {
  AdminInvite,
  AgentCommand,
  AgentHeartbeat,
  AppUpdatePolicy,
  AuditEntry,
  BackupRecord,
  CommandType,
  Device,
  DeviceState,
  MetricPoint,
  MetricRange,
  NetworkAlert,
  NetworkClient,
  NetworkSettings,
  PortalConfig,
  PortalProfile,
  TopologyLayout,
  UserProfile,
} from '../types/netwatch';
import { validateDeviceInput, type DeviceFormInput } from '../utils/metrics';

const LOCAL_DEVICES_KEY = 'mousaad_local_devices_v1';
const LOCAL_PORTAL_CONFIG_KEY = 'mousaad_portal_config_v1';
const LOCAL_PORTAL_PROFILES_KEY = 'mousaad_portal_profiles_v1';
const LOCAL_APP_UPDATE_POLICY_KEY = 'mousaad_app_update_policy_v1';

function readLocalJson<T>(key: string, fallback: T): T {
  try {
    if (typeof window === 'undefined') return fallback;
    const raw = window.localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function writeLocalJson<T>(key: string, val: T): void {
  try {
    if (typeof window === 'undefined') return;
    window.localStorage.setItem(key, JSON.stringify(val));
  } catch {
    // Ignore quota errors
  }
}

function toIso(val: unknown): string {
  if (!val) return new Date().toISOString();
  if (typeof val === 'string') return val;
  if (val instanceof Timestamp) return val.toDate().toISOString();
  if (
    typeof val === 'object' &&
    val !== null &&
    'toDate' in val &&
    typeof (val as { toDate: () => Date }).toDate === 'function'
  ) {
    return (val as { toDate: () => Date }).toDate().toISOString();
  }
  return new Date().toISOString();
}

function slugId(prefix: string): string {
  const rand = Math.random().toString(36).slice(2, 8);
  return `${prefix}-${Date.now().toString(36)}-${rand}`;
}

function safeCustomerId(seed: string): string {
  const clean = seed.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 48);
  return clean || `cust_${Date.now().toString(36)}`;
}

function mapPortalProfileDoc(id: string, data: Record<string, unknown>): PortalProfile {
  const rawStatus = String(data.status ?? 'active');
  const status: 'active' | 'expired' | 'disabled' =
    rawStatus === 'expired' || rawStatus === 'disabled' ? rawStatus : 'active';
  return {
    accessKey: id,
    customerId: String(data.customerId ?? safeCustomerId(String(data.umUsername ?? id))),
    phone: String(data.phone ?? ''),
    fullName: String(data.fullName ?? data.umUsername ?? 'مشترك'),
    location: data.location ? String(data.location) : undefined,
    comment: data.comment ? String(data.comment) : undefined,
    umUsername: String(data.umUsername ?? ''),
    umPassword: String(data.umPassword ?? ''),
    portalUrl: sanitizePortalUrl(String(data.portalUrl ?? DEFAULT_PORTAL_CONFIG.customerPortalUrl)),
    wispName: data.wispName ? String(data.wispName) : DEFAULT_PORTAL_CONFIG.wispName,
    supportPhone: data.supportPhone ? String(data.supportPhone) : undefined,
    profile: String(data.profile ?? ''),
    rateLimit: String(data.rateLimit ?? ''),
    price: data.price ? String(data.price) : undefined,
    validity: data.validity ? String(data.validity) : undefined,
    endTime: data.endTime ? String(data.endTime) : undefined,
    downloadUsed: Number(data.downloadUsed ?? 0),
    uploadUsed: Number(data.uploadUsed ?? 0),
    transferLimit: Number(data.transferLimit ?? 0),
    uptimeUsed: String(data.uptimeUsed ?? '00:00:00'),
    uptimeLimit: data.uptimeLimit ? String(data.uptimeLimit) : undefined,
    status,
    online: Boolean(data.online),
    framedIp: data.framedIp ? String(data.framedIp) : undefined,
    portalPasswordHint: data.portalPasswordHint ? String(data.portalPasswordHint) : undefined,
    enabled: data.enabled !== false,
    lastSyncedAt: typeof data.lastSyncedAt === 'string' ? data.lastSyncedAt : toIso(data.lastSyncedAt),
    updatedAt: data.updatedAt ? toIso(data.updatedAt) : undefined,
  };
}

function serializePortalProfileForFirestore(p: PortalProfile): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    accessKey: p.accessKey,
    customerId: safeCustomerId(p.customerId || p.umUsername),
    phone: (p.phone || '').slice(0, 32),
    fullName: (p.fullName || p.umUsername || 'مشترك').slice(0, 120),
    umUsername: (p.umUsername || 'user').slice(0, 80),
    umPassword: (p.umPassword || '').slice(0, 80),
    portalUrl: sanitizePortalUrl(p.portalUrl).slice(0, 200),
    profile: (p.profile || '').slice(0, 80),
    rateLimit: (p.rateLimit || '').slice(0, 64),
    downloadUsed: Math.max(0, Math.round(Number(p.downloadUsed) || 0)),
    uploadUsed: Math.max(0, Math.round(Number(p.uploadUsed) || 0)),
    transferLimit: Math.max(0, Math.round(Number(p.transferLimit) || 0)),
    uptimeUsed: (p.uptimeUsed || '00:00:00').slice(0, 64),
    status: p.status === 'expired' || p.status === 'disabled' ? p.status : 'active',
    online: Boolean(p.online),
    enabled: Boolean(p.enabled),
    lastSyncedAt: (p.lastSyncedAt || new Date().toISOString()).slice(0, 64),
    updatedAt: serverTimestamp(),
  };
  if (p.location) payload.location = p.location.slice(0, 160);
  if (p.comment) payload.comment = p.comment.slice(0, 200);
  if (p.wispName) payload.wispName = p.wispName.slice(0, 80);
  if (p.supportPhone) payload.supportPhone = p.supportPhone.slice(0, 32);
  if (p.price) payload.price = p.price.slice(0, 32);
  if (p.validity) payload.validity = p.validity.slice(0, 48);
  if (p.endTime) payload.endTime = p.endTime.slice(0, 64);
  if (p.uptimeLimit) payload.uptimeLimit = p.uptimeLimit.slice(0, 64);
  if (p.framedIp) payload.framedIp = p.framedIp.slice(0, 45);
  if (p.portalPasswordHint) payload.portalPasswordHint = p.portalPasswordHint.slice(0, 32);
  return payload;
}

export interface NetWatchContextValue {
  mode: 'unauthenticated' | 'demo' | 'firebase' | 'customer';
  authReady: boolean;
  user: UserProfile | null;
  isAdmin: boolean;
  emailVerified: boolean;
  authError: string | null;
  loadingData: boolean;
  firebaseReachable: boolean;

  devices: Device[];
  deviceStates: Record<string, DeviceState>;
  clients: NetworkClient[];
  alerts: NetworkAlert[];
  commands: AgentCommand[];
  backups: BackupRecord[];
  auditLogs: AuditEntry[];
  settings: NetworkSettings;
  topology: TopologyLayout;
  agentHeartbeat: AgentHeartbeat | null;

  // Customer Portal state
  customerProfile: PortalProfile | null;
  customerRefreshOrder: {
    status: 'idle' | 'pending' | 'processing' | 'done' | 'failed';
    requestedAt?: string;
    completedAt?: string;
    note?: string;
  };
  portalConfig: PortalConfig;
  portalProfiles: PortalProfile[];

  // Local device-only Admin Vault (MikroTik & User Manager saved credentials)
  adminVault: LocalAdminVault;
  saveAdminVault: (next: LocalAdminVault) => Promise<LocalAdminVault>;
  resetAdminVault: () => void;

  loginWithEmail: (email: string, password: string) => Promise<void>;
  loginWithGoogle: () => Promise<void>;
  sendVerificationEmail: () => Promise<void>;
  enterDemoMode: () => void;
  loginAsCustomer: (identifier: string, password: string) => Promise<PortalProfile>;
  enterDemoCustomerMode: () => void;
  updateCustomerLiveProfile: (patch: Partial<PortalProfile>) => void;
  requestCustomerRefresh: (opts?: { silent?: boolean }) => Promise<{
    source: 'mikrotik_lan' | 'firebase_order' | 'firebase_cache' | 'demo';
    message: string;
    updatedAt: string;
  }>;
  logout: () => Promise<void>;

  // Shared Admin Team & Deduplication state
  teamUsers: UserProfile[];
  adminInvites: AdminInvite[];
  duplicatePortalCount: number;
  duplicateDeviceCount: number;

  saveDevice: (input: DeviceFormInput, existingId?: string) => Promise<string>;
  deleteDevice: (deviceId: string) => Promise<void>;
  deleteDevicesBulk: (deviceIds: string[]) => Promise<{ removed: number }>;
  cleanupDuplicateDevices: () => Promise<{ removed: number }>;
  toggleMaintenance: (deviceId: string, enabled: boolean) => Promise<void>;
  dispatchCommand: (
    deviceId: string,
    type: CommandType,
    params: Record<string, string | number | boolean>,
    auditDetail: string
  ) => Promise<void>;
  saveSettings: (next: NetworkSettings) => Promise<void>;
  saveTopologyPositions: (positions: Record<string, { x: number; y: number }>) => Promise<void>;
  loadDeviceMetrics: (deviceId: string, range: MetricRange) => Promise<MetricPoint[]>;
  applyLiveDeviceStates: (updates: Record<string, DeviceState>) => void;
  simulateAgentOfflineToggle: () => void;

  // Shared Admin Team management
  inviteAdminEmail: (email: string, note?: string) => Promise<void>;
  revokeAdminInvite: (email: string) => Promise<void>;
  setTeamUserRole: (uid: string, role: 'admin' | 'viewer') => Promise<void>;

  // Customer Portal admin operations
  savePortalConfig: (next: PortalConfig) => Promise<{ cloudSynced: boolean }>;
  savePortalProfile: (
    profile: PortalProfile,
    previousAccessKey?: string
  ) => Promise<{ cloudSynced: boolean }>;
  syncPortalProfilesBatch: (
    profiles: PortalProfile[]
  ) => Promise<{ synced: number; added: number; updated: number; cleanedDuplicates: number; cloudSynced: boolean }>;
  cleanupDuplicatePortalProfiles: () => Promise<{ removed: number; cloudSynced: boolean }>;
  deletePortalProfile: (accessKey: string) => Promise<void>;

  // App Auto-Update & Version Gate Policy
  appUpdatePolicy: AppUpdatePolicy;
  saveAppUpdatePolicy: (next: AppUpdatePolicy) => Promise<{ cloudSynced: boolean }>;
}

const NetWatchContext = createContext<NetWatchContextValue | null>(null);

const BOOTSTRAPPED_ADMIN_EMAIL = 'mohs76766@gmail.com';

export const NetWatchProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [mode, setMode] = useState<'unauthenticated' | 'demo' | 'firebase' | 'customer'>(() => {
    if (typeof window !== 'undefined') {
      const params = new URLSearchParams(window.location.search);
      if (params.get('autostart') === '1' || params.get('demo') === '1') {
        return 'demo';
      }
      if (params.get('customer') === '1') {
        return 'customer';
      }
    }
    return 'unauthenticated';
  });

  const [authReady, setAuthReady] = useState(false);
  const [fbUser, setFbUser] = useState<FirebaseUser | null>(null);
  const [userProfile, setUserProfile] = useState<UserProfile | null>(() =>
    mode === 'demo'
      ? {
          uid: 'demo-admin',
          email: 'admin@netwatch.local',
          displayName: 'مدير الشبكة (تجريبي)',
          role: 'admin',
        }
      : null
  );
  const [authError, setAuthError] = useState<string | null>(null);
  const [loadingData, setLoadingData] = useState(false);
  const [firebaseReachable, setFirebaseReachable] = useState(true);

  const [devices, setDevices] = useState<Device[]>(() =>
    mode === 'demo' ? DEMO_DEVICES : readLocalJson<Device[]>(LOCAL_DEVICES_KEY, [])
  );
  const [deviceStates, setDeviceStates] = useState<Record<string, DeviceState>>(() =>
    mode === 'demo' ? DEMO_DEVICE_STATES : {}
  );
  const [clients, setClients] = useState<NetworkClient[]>(() => (mode === 'demo' ? DEMO_CLIENTS : []));
  const [alerts, setAlerts] = useState<NetworkAlert[]>(() => (mode === 'demo' ? DEMO_ALERTS : []));
  const [commands, setCommands] = useState<AgentCommand[]>(() => (mode === 'demo' ? DEMO_COMMANDS : []));
  const [backups, setBackups] = useState<BackupRecord[]>(() => (mode === 'demo' ? DEMO_BACKUPS : []));
  const [auditLogs, setAuditLogs] = useState<AuditEntry[]>(() => (mode === 'demo' ? DEMO_AUDIT : []));
  const [settings, setSettings] = useState<NetworkSettings>(DEFAULT_SETTINGS);
  const [topology, setTopology] = useState<TopologyLayout>(DEFAULT_TOPOLOGY_LAYOUT);
  const [agentHeartbeat, setAgentHeartbeat] = useState<AgentHeartbeat | null>(() =>
    mode === 'demo' ? DEMO_AGENT_HEARTBEAT : null
  );

  const [portalConfig, setPortalConfig] = useState<PortalConfig>(() => ({
    ...DEFAULT_PORTAL_CONFIG,
    ...readLocalJson<Partial<PortalConfig>>(LOCAL_PORTAL_CONFIG_KEY, {}),
  }));

  const demoPortalSeed = useMemo(
    () => buildDemoPortalProfiles(createDemoUserManSnapshot(), DEFAULT_PORTAL_CONFIG),
    []
  );

  const [portalProfiles, setPortalProfiles] = useState<PortalProfile[]>(() =>
    mode === 'demo'
      ? demoPortalSeed
      : readLocalJson<PortalProfile[]>(LOCAL_PORTAL_PROFILES_KEY, [])
  );

  const [customerProfile, setCustomerProfile] = useState<PortalProfile | null>(() =>
    mode === 'customer' ? demoPortalSeed[0] ?? null : null
  );
  const [customerRefreshOrder, setCustomerRefreshOrder] = useState<{
    status: 'idle' | 'pending' | 'processing' | 'done' | 'failed';
    requestedAt?: string;
    completedAt?: string;
    note?: string;
  }>({ status: 'idle' });
  const lastRefreshOrderMsRef = useRef<number>(0);
  const fulfillingOrdersRef = useRef<Set<string>>(new Set());

  const [adminVault, setAdminVault] = useState<LocalAdminVault>(() => loadLocalAdminVault());
  const [teamUsers, setTeamUsers] = useState<UserProfile[]>(() =>
    mode === 'demo'
      ? [
          {
            uid: 'demo-admin',
            email: 'admin@netwatch.local',
            displayName: 'مدير الشبكة (تجريبي)',
            role: 'admin',
          },
        ]
      : []
  );
  const [adminInvites, setAdminInvites] = useState<AdminInvite[]>([]);
  const [appUpdatePolicy, setAppUpdatePolicy] = useState<AppUpdatePolicy>(() => {
    const cached = readLocalJson<Partial<AppUpdatePolicy>>(LOCAL_APP_UPDATE_POLICY_KEY, {});
    return {
      ...DEFAULT_APP_UPDATE_POLICY,
      ...cached,
      githubRepo: (cached.githubRepo || BUILD_GITHUB_REPO || '').trim(),
      latestVersion: normalizeSemver(cached.latestVersion) || BUILD_APP_VERSION,
      minSupportedVersion: normalizeSemver(cached.minSupportedVersion) || '1.0.0',
    };
  });

  // Startup Firestore reachability check
  useEffect(() => {
    let active = true;
    testFirestoreConnection().then((ok) => {
      if (active) setFirebaseReachable(ok);
    });
    return () => {
      active = false;
    };
  }, []);

  // Subscribe to public /appConfig/updates policy even before login so old app versions are gated immediately
  useEffect(() => {
    if (mode === 'demo') return;
    const ref = doc(db, 'appConfig', 'updates');
    const unsub = onSnapshot(
      ref,
      (snap) => {
        if (!snap.exists()) return;
        const d = snap.data() as Record<string, unknown>;
        const next: AppUpdatePolicy = {
          githubRepo: normalizeGithubRepo(d.githubRepo) || BUILD_GITHUB_REPO,
          latestVersion: normalizeSemver(d.latestVersion) || BUILD_APP_VERSION,
          minSupportedVersion: normalizeSemver(d.minSupportedVersion) || '1.0.0',
          forceUpdate: Boolean(d.forceUpdate),
          autoCheckGithub: d.autoCheckGithub !== false,
          autoDownload: d.autoDownload !== false,
          enforceGithubLatest: Boolean(d.enforceGithubLatest),
          releaseNotes: d.releaseNotes ? String(d.releaseNotes).slice(0, 1500) : '',
          apkUrl: sanitizeReleaseUrl(d.apkUrl),
          exeUrl: sanitizeReleaseUrl(d.exeUrl),
          portableExeUrl: sanitizeReleaseUrl(d.portableExeUrl),
          updatedBy: d.updatedBy ? String(d.updatedBy) : undefined,
          updatedAt: d.updatedAt ? toIso(d.updatedAt) : undefined,
        };
        setAppUpdatePolicy(next);
        writeLocalJson(LOCAL_APP_UPDATE_POLICY_KEY, next);
      },
      () => {
        // Ignore offline/network errors; cached policy or GitHub check continues gracefully
      }
    );
    return () => unsub();
  }, [mode]);

  // Keep demo heartbeat fresh unless manually simulated offline
  useEffect(() => {
    if (mode !== 'demo') return;
    const id = window.setInterval(() => {
      setAgentHeartbeat((prev) => {
        if (!prev) return prev;
        const ageMs = Date.now() - Date.parse(prev.lastHeartbeat);
        if (ageMs > 150_000) return prev;
        return { ...prev, lastHeartbeat: new Date().toISOString() };
      });
    }, 30_000);
    return () => window.clearInterval(id);
  }, [mode]);

  // Firebase Auth listener
  useEffect(() => {
    const unsub = onAuthStateChanged(auth, async (nextUser) => {
      setFbUser(nextUser);
      if (nextUser) {
        const lowerEmail = (nextUser.email || '').trim().toLowerCase();
        const isBootEmail = lowerEmail === BOOTSTRAPPED_ADMIN_EMAIL;
        let isInvited = false;
        if (!isBootEmail && nextUser.emailVerified && lowerEmail) {
          try {
            const invSnap = await getDoc(doc(db, 'adminInvites', lowerEmail));
            isInvited = invSnap.exists();
          } catch {
            isInvited = false;
          }
        }
        const shouldBeAdmin = isBootEmail || isInvited;
        try {
          const userRef = doc(db, 'users', nextUser.uid);
          const snap = await getDoc(userRef);
          if (snap.exists()) {
            const data = snap.data();
            const resolvedRole: 'admin' | 'viewer' =
              data.role === 'admin' || shouldBeAdmin ? 'admin' : 'viewer';
            // If bootstrapped or invited admin verified email later, upgrade Firestore user doc too
            if (shouldBeAdmin && nextUser.emailVerified && data.role !== 'admin') {
              try {
                await updateDoc(userRef, { role: 'admin' });
              } catch {
                // Non-fatal
              }
            }
            setUserProfile({
              uid: nextUser.uid,
              email: data.email || nextUser.email || '',
              displayName: data.displayName || nextUser.displayName || '',
              role: resolvedRole,
            });
          } else {
            const firestoreRole = shouldBeAdmin && nextUser.emailVerified ? 'admin' : 'viewer';
            const uiRole: 'admin' | 'viewer' = shouldBeAdmin ? 'admin' : 'viewer';
            const profilePayload = {
              uid: nextUser.uid,
              email: nextUser.email || 'user@netwatch.local',
              displayName: nextUser.displayName || (nextUser.email?.split('@')[0] ?? 'مستخدم'),
              role: firestoreRole,
              createdAt: serverTimestamp(),
            };
            try {
              await setDoc(userRef, profilePayload);
            } catch {
              // Fall back gracefully if write denied before email verification
            }
            setUserProfile({
              uid: nextUser.uid,
              email: profilePayload.email,
              displayName: profilePayload.displayName,
              role: uiRole,
            });
          }
          setMode('firebase');
        } catch (err) {
          console.error('Failed loading user profile:', err);
          if (shouldBeAdmin) {
            setUserProfile({
              uid: nextUser.uid,
              email: nextUser.email || BOOTSTRAPPED_ADMIN_EMAIL,
              displayName: nextUser.displayName || 'مدير الشبكة',
              role: 'admin',
            });
            setMode('firebase');
          } else {
            setAuthError('تعذر قراءة صلاحيات الحساب من Firestore. تأكد من وجود وثيقة المستخدم.');
          }
        }
      } else {
        setMode((prev) => (prev === 'demo' || prev === 'customer' ? prev : 'unauthenticated'));
      }
      setAuthReady(true);
    });
    return unsub;
  }, []);

  const isAdmin = userProfile?.role === 'admin';
  const emailVerified = mode === 'demo' ? true : Boolean(fbUser?.emailVerified);

  // Real-time Firestore subscriptions (only when mode === 'firebase' && authReady && fbUser)
  useEffect(() => {
    if (mode !== 'firebase' || !authReady || !fbUser) return;
    setLoadingData(true);

    const unsubs: Array<() => void> = [];

    // 1. Devices
    unsubs.push(
      onSnapshot(
        query(collection(db, 'devices'), limit(350)),
        (snap) => {
          const cloudList: Device[] = snap.docs.map((d) => {
            const data = d.data();
            return {
              id: d.id,
              name: String(data.name ?? ''),
              ip: String(data.ip ?? ''),
              type: data.type ?? 'other',
              role: data.role ?? 'other',
              site: String(data.site ?? ''),
              parentId: data.parentId ?? null,
              pollMode: data.pollMode ?? 'ping',
              enabled: Boolean(data.enabled ?? true),
              maintenanceMode: Boolean(data.maintenanceMode ?? false),
              notes: data.notes ? String(data.notes) : undefined,
              updatedAt: data.updatedAt ? toIso(data.updatedAt) : undefined,
            };
          });
          // Firestore is the authoritative shared source of truth across all admin accounts;
          // do NOT concatenate stale localStorage caches from other sessions or demo mode.
          setDevices(cloudList);
          writeLocalJson(LOCAL_DEVICES_KEY, cloudList);
          setLoadingData(false);
        },
        (error) => {
          setLoadingData(false);
          console.warn('Devices subscription warning:', error);
        }
      )
    );

    // 2. DeviceState
    unsubs.push(
      onSnapshot(
        query(collection(db, 'deviceState'), limit(350)),
        (snap) => {
          const map: Record<string, DeviceState> = {};
          for (const d of snap.docs) {
            const data = d.data();
            map[d.id] = {
              deviceId: d.id,
              status: data.status ?? 'unknown',
              latencyMs: Number(data.latencyMs ?? 0),
              packetLoss: Number(data.packetLoss ?? 0),
              cpu: data.cpu != null ? Number(data.cpu) : null,
              memPct: data.memPct != null ? Number(data.memPct) : null,
              temp: data.temp != null ? Number(data.temp) : null,
              uptimeSec: data.uptimeSec != null ? Number(data.uptimeSec) : null,
              rxBps: Number(data.rxBps ?? 0),
              txBps: Number(data.txBps ?? 0),
              signalDbm: data.signalDbm != null ? Number(data.signalDbm) : null,
              noiseDbm: data.noiseDbm != null ? Number(data.noiseDbm) : null,
              ccq: data.ccq != null ? Number(data.ccq) : null,
              clientsOnline: Number(data.clientsOnline ?? 0),
              lastSeen: toIso(data.lastSeen),
              since: toIso(data.since ?? data.lastSeen),
            };
          }
          setDeviceStates((prev) => ({ ...prev, ...map }));
        },
        (error) => console.warn('deviceState subscription warning:', error)
      )
    );

    // 3. Alerts (latest 100)
    unsubs.push(
      onSnapshot(
        query(collection(db, 'alerts'), orderBy('ts', 'desc'), limit(100)),
        (snap) => {
          setAlerts(
            snap.docs.map((d) => {
              const data = d.data();
              return {
                id: d.id,
                ts: toIso(data.ts),
                deviceId: String(data.deviceId ?? ''),
                deviceName: data.deviceName ? String(data.deviceName) : undefined,
                site: data.site ? String(data.site) : undefined,
                level: data.level ?? 'info',
                kind: String(data.kind ?? 'info'),
                message: String(data.message ?? ''),
                resolvedAt: data.resolvedAt ? toIso(data.resolvedAt) : null,
              };
            })
          );
        },
        (error) => console.warn('alerts subscription warning:', error)
      )
    );

    // 4. Clients (capped at 250)
    unsubs.push(
      onSnapshot(
        query(collection(db, 'clients'), limit(250)),
        (snap) => {
          setClients(
            snap.docs.map((d) => {
              const data = d.data();
              return {
                id: d.id,
                deviceId: String(data.deviceId ?? ''),
                name: String(data.name ?? ''),
                kind: data.kind ?? 'pppoe',
                ip: String(data.ip ?? ''),
                mac: String(data.mac ?? ''),
                profile: String(data.profile ?? ''),
                uptime: String(data.uptime ?? '00:00:00'),
                signalDbm: data.signalDbm != null ? Number(data.signalDbm) : null,
                ccq: data.ccq != null ? Number(data.ccq) : null,
                online: Boolean(data.online),
                disabled: Boolean(data.disabled),
                rxBytes: Number(data.rxBytes ?? 0),
                txBytes: Number(data.txBytes ?? 0),
                updatedAt: toIso(data.updatedAt),
              };
            })
          );
        },
        (error) => console.warn('clients subscription warning:', error)
      )
    );

    // 5. Commands (latest 50)
    unsubs.push(
      onSnapshot(
        query(collection(db, 'commands'), orderBy('createdAt', 'desc'), limit(50)),
        (snap) => {
          setCommands(
            snap.docs.map((d) => {
              const data = d.data();
              return {
                id: d.id,
                type: data.type,
                deviceId: String(data.deviceId ?? ''),
                params: (data.params as Record<string, string | number | boolean>) ?? {},
                status: data.status ?? 'pending',
                result: data.result ? String(data.result) : undefined,
                requestedBy: String(data.requestedBy ?? ''),
                createdAt: toIso(data.createdAt),
              };
            })
          );
        },
        (error) => console.warn('commands subscription warning:', error)
      )
    );

    // 6. Backups (latest 100)
    unsubs.push(
      onSnapshot(
        query(collection(db, 'backups'), orderBy('ts', 'desc'), limit(100)),
        (snap) => {
          setBackups(
            snap.docs.map((d) => {
              const data = d.data();
              return {
                id: d.id,
                deviceId: String(data.deviceId ?? ''),
                deviceName: data.deviceName ? String(data.deviceName) : undefined,
                ts: toIso(data.ts),
                filename: String(data.filename ?? ''),
                kind: data.kind === 'binary' ? 'binary' : 'export',
                sizeBytes: Number(data.sizeBytes ?? 0),
              };
            })
          );
        },
        (error) => console.warn('backups subscription warning:', error)
      )
    );

    // 7. Audit logs (latest 50)
    unsubs.push(
      onSnapshot(
        query(collection(db, 'audit'), orderBy('ts', 'desc'), limit(50)),
        (snap) => {
          setAuditLogs(
            snap.docs.map((d) => {
              const data = d.data();
              return {
                id: d.id,
                ts: toIso(data.ts),
                user: String(data.user ?? ''),
                userId: String(data.userId ?? ''),
                action: String(data.action ?? ''),
                detail: String(data.detail ?? ''),
              };
            })
          );
        },
        (error) => console.warn('audit subscription warning:', error)
      )
    );

    // 8. Settings/main
    unsubs.push(
      onSnapshot(
        doc(db, 'settings', 'main'),
        (snap) => {
          if (snap.exists()) {
            const d = snap.data();
            setSettings({
              ...DEFAULT_SETTINGS,
              ...d,
              updatedAt: d.updatedAt ? toIso(d.updatedAt) : undefined,
            });
          }
        },
        (error) => console.warn('settings/main subscription warning:', error)
      )
    );

    // 9. Topology/main
    unsubs.push(
      onSnapshot(
        doc(db, 'topology', 'main'),
        (snap) => {
          if (snap.exists()) {
            const d = snap.data();
            setTopology({
              positions: (d.positions as Record<string, { x: number; y: number }>) ?? {},
              updatedBy: d.updatedBy,
              updatedAt: d.updatedAt ? toIso(d.updatedAt) : undefined,
            });
          }
        },
        (error) => console.warn('topology/main subscription warning:', error)
      )
    );

    // 10. Agent Heartbeat
    unsubs.push(
      onSnapshot(
        query(collection(db, 'agentStatus'), limit(5)),
        (snap) => {
          if (snap.empty) {
            setAgentHeartbeat(null);
            return;
          }
          const latest = snap.docs[0].data();
          setAgentHeartbeat({
            agentId: snap.docs[0].id,
            hostname: String(latest.hostname ?? 'Local Agent'),
            version: String(latest.version ?? '1.0.0'),
            mode: latest.mode === 'demo' ? 'demo' : 'live',
            paused: Boolean(latest.paused),
            devicesMonitored: Number(latest.devicesMonitored ?? 0),
            lastHeartbeat: toIso(latest.lastHeartbeat),
          });
        },
        (error) => console.warn('agentStatus subscription warning:', error)
      )
    );

    // 11. Portal Config & Customer Portal Profiles (Admin only)
    if (isAdmin) {
      unsubs.push(
        onSnapshot(
          doc(db, 'portalConfig', 'main'),
          (snap) => {
            if (snap.exists()) {
              const d = snap.data();
              const merged: PortalConfig = {
                wispName: String(d.wispName ?? DEFAULT_PORTAL_CONFIG.wispName),
                supportPhone: String(d.supportPhone ?? ''),
                customerPortalUrl: sanitizePortalUrl(
                  String(d.customerPortalUrl ?? DEFAULT_PORTAL_CONFIG.customerPortalUrl)
                ),
                routerHost: String(d.routerHost ?? DEFAULT_PORTAL_CONFIG.routerHost),
                routerApiPort: Number(d.routerApiPort ?? DEFAULT_PORTAL_CONFIG.routerApiPort),
                usermanUrl: sanitizePortalUrl(
                  String(d.usermanUrl ?? DEFAULT_PORTAL_CONFIG.usermanUrl)
                ),
                defaultPasswordMode:
                  d.defaultPasswordMode === 'username' || d.defaultPasswordMode === 'custom'
                    ? d.defaultPasswordMode
                    : 'fixed',
                defaultFixedPassword: String(
                  d.defaultFixedPassword ?? DEFAULT_PORTAL_CONFIG.defaultFixedPassword
                ),
                updatedAt: d.updatedAt ? toIso(d.updatedAt) : undefined,
              };
              setPortalConfig(merged);
              writeLocalJson(LOCAL_PORTAL_CONFIG_KEY, merged);

              // Auto-prefill non-secret network addresses (host/port/usermanUrl) on fresh devices
              // so secondary admin accounts don't have to re-type them manually.
              setAdminVault((prevVault) => {
                if (isAdminVaultConfigured(prevVault)) return prevVault;
                if (
                  prevVault.mikrotikHost === merged.routerHost &&
                  prevVault.mikrotikPort === merged.routerApiPort &&
                  prevVault.usermanUrl === merged.usermanUrl
                ) {
                  return prevVault;
                }
                return {
                  ...prevVault,
                  mikrotikHost: merged.routerHost || prevVault.mikrotikHost,
                  mikrotikPort: merged.routerApiPort || prevVault.mikrotikPort,
                  usermanUrl: merged.usermanUrl || prevVault.usermanUrl,
                };
              });
            }
          },
          (error) => console.warn('portalConfig/main warning (using local config):', error)
        )
      );

      unsubs.push(
        onSnapshot(
          query(collection(db, 'portalProfiles'), limit(500)),
          (snap) => {
            const cloudProfiles = snap.docs.map((d) =>
              mapPortalProfileDoc(d.id, d.data() as Record<string, unknown>)
            );
            // Firestore is the single authoritative source of truth across all admin accounts;
            // never concatenate stale localCached entries that could double the subscriber count.
            setPortalProfiles(cloudProfiles);
            writeLocalJson(LOCAL_PORTAL_PROFILES_KEY, cloudProfiles);
          },
          (error) => console.warn('portalProfiles warning (using local profiles):', error)
        )
      );

      // 12. Shared Admin Team roster & invites
      unsubs.push(
        onSnapshot(
          query(collection(db, 'users'), limit(100)),
          (snap) => {
            const list: UserProfile[] = snap.docs.map((d) => {
              const data = d.data();
              return {
                uid: d.id,
                email: String(data.email ?? ''),
                displayName: data.displayName ? String(data.displayName) : undefined,
                role: data.role === 'admin' ? 'admin' : 'viewer',
                createdAt: data.createdAt ? toIso(data.createdAt) : undefined,
              };
            });
            setTeamUsers(list);
          },
          (error) => console.warn('users subscription warning:', error)
        )
      );

      unsubs.push(
        onSnapshot(
          query(collection(db, 'adminInvites'), limit(50)),
          (snap) => {
            const list: AdminInvite[] = snap.docs.map((d) => {
              const data = d.data();
              return {
                email: String(data.email ?? d.id),
                invitedBy: String(data.invitedBy ?? ''),
                note: data.note ? String(data.note) : undefined,
                createdAt: data.createdAt ? toIso(data.createdAt) : undefined,
              };
            });
            setAdminInvites(list);
          },
          (error) => console.warn('adminInvites subscription warning:', error)
        )
      );
      // Auto-fulfill pending customer refresh orders when Admin is online on LAN with saved MikroTik vault
      unsubs.push(
        onSnapshot(
          query(
            collection(db, 'portalRefreshRequests'),
            where('status', '==', 'pending'),
            limit(20)
          ),
          (snap) => {
            if (snap.empty) return;
            if (!isNativeAndroidNetworkAvailable()) return;
            const currentVault = loadLocalAdminVault();
            if (!isAdminVaultConfigured(currentVault)) return;

            const pendingDocs = snap.docs.filter((d) => !fulfillingOrdersRef.current.has(d.id));
            if (pendingDocs.length === 0) return;

            for (const d of pendingDocs) fulfillingOrdersRef.current.add(d.id);

            void (async () => {
              try {
                const parsed = parseUserManUrlClient(currentVault.usermanUrl);
                const cfg: NativeUserManConfig = {
                  url: parsed.normalizedUrl,
                  host: parsed.host,
                  webPort: parsed.webPort,
                  apiPort: currentVault.mikrotikPort || 8728,
                  basePath: parsed.basePath,
                  useHttps: parsed.useHttps,
                  useApiTls: false,
                  username: currentVault.usermanUseSameCreds
                    ? currentVault.mikrotikUsername
                    : currentVault.usermanUsername,
                  password: currentVault.usermanUseSameCreds
                    ? currentVault.mikrotikPassword
                    : currentVault.usermanPassword,
                  preferredVersion: currentVault.usermanVersion || 'auto',
                  transport: 'api',
                };
                const res = await nativeConnectUserManager(cfg);
                const nowIso = new Date().toISOString();

                for (const reqDoc of pendingDocs) {
                  const reqData = reqDoc.data();
                  const targetKey = reqDoc.id;
                  const targetUmUser = String(reqData.umUsername || '');
                  const matchedUser = res.snapshot.users.find(
                    (u) => u.name.toLowerCase() === targetUmUser.toLowerCase()
                  );
                  if (matchedUser) {
                    const existingSnap = await getDoc(doc(db, 'portalProfiles', targetKey));
                    const existingProfile = existingSnap.exists()
                      ? mapPortalProfileDoc(existingSnap.id, existingSnap.data() as Record<string, unknown>)
                      : null;
                    const rebuilt = buildPortalProfileFromUserMan(
                      matchedUser,
                      res.snapshot,
                      portalConfig
                    );
                    const mergedProfile: PortalProfile = {
                      ...(existingProfile || rebuilt),
                      accessKey: targetKey,
                      profile: rebuilt.profile || existingProfile?.profile || '',
                      rateLimit: rebuilt.rateLimit || existingProfile?.rateLimit || '',
                      downloadUsed: rebuilt.downloadUsed,
                      uploadUsed: rebuilt.uploadUsed,
                      transferLimit: rebuilt.transferLimit,
                      uptimeUsed: rebuilt.uptimeUsed,
                      status: rebuilt.status,
                      online: rebuilt.online,
                      endTime: rebuilt.endTime || existingProfile?.endTime,
                      lastSyncedAt: nowIso,
                    };
                    await setDoc(
                      doc(db, 'portalProfiles', targetKey),
                      serializePortalProfileForFirestore(mergedProfile)
                    );
                    await updateDoc(doc(db, 'portalRefreshRequests', targetKey), {
                      status: 'done',
                      completedAt: serverTimestamp(),
                      note: 'تم التحديث مباشرة من الميكروتيك',
                    });
                  } else {
                    await updateDoc(doc(db, 'portalRefreshRequests', targetKey), {
                      status: 'failed',
                      completedAt: serverTimestamp(),
                      note: 'لم يُعثر على حساب المشترك داخل اليوزر مانجر',
                    });
                  }
                }
              } catch {
                // Non-fatal: router may be temporarily unreachable from this device
              } finally {
                for (const d of pendingDocs) fulfillingOrdersRef.current.delete(d.id);
              }
            })();
          },
          (error) => console.warn('portalRefreshRequests listener warning:', error)
        )
      );
    }

    return () => {
      unsubs.forEach((u) => u());
    };
  }, [mode, authReady, fbUser, isAdmin]);

  // Real-time Firestore listener for logged-in Customer (instant live updates when Firebase or MikroTik updates!)
  const customerAccessKey = mode === 'customer' ? customerProfile?.accessKey ?? null : null;
  useEffect(() => {
    if (mode !== 'customer' || !customerAccessKey) return;
    if (!/^[a-f0-9]{48}$/.test(customerAccessKey)) return;

    const unsubProfile = onSnapshot(
      doc(db, 'portalProfiles', customerAccessKey),
      (snap) => {
        if (snap.exists()) {
          const fresh = mapPortalProfileDoc(snap.id, snap.data() as Record<string, unknown>);
          if (fresh.enabled) {
            setCustomerProfile((prev) => ({
              ...(prev || fresh),
              ...fresh,
            }));
          }
        }
      },
      () => {
        // Ignore permission/offline errors on demo-only profiles
      }
    );

    const unsubReq = onSnapshot(
      doc(db, 'portalRefreshRequests', customerAccessKey),
      (snap) => {
        if (!snap.exists()) return;
        const d = snap.data();
        const st = String(d.status || 'idle');
        const status: 'idle' | 'pending' | 'processing' | 'done' | 'failed' =
          st === 'pending' || st === 'processing' || st === 'done' || st === 'failed' ? st : 'idle';
        setCustomerRefreshOrder({
          status,
          requestedAt: d.requestedAt ? toIso(d.requestedAt) : undefined,
          completedAt: d.completedAt ? toIso(d.completedAt) : undefined,
          note: d.note ? String(d.note) : undefined,
        });
      },
      () => {
        // Ignore if no refresh order doc exists yet
      }
    );

    return () => {
      unsubProfile();
      unsubReq();
    };
  }, [mode, customerAccessKey]);

  const enterDemoMode = useCallback(() => {
    setAuthError(null);
    setCustomerProfile(null);
    setUserProfile({
      uid: 'demo-admin',
      email: 'admin@netwatch.local',
      displayName: 'مدير الشبكة (تجريبي)',
      role: 'admin',
    });
    setDevices(DEMO_DEVICES);
    setDeviceStates(DEMO_DEVICE_STATES);
    setClients(DEMO_CLIENTS);
    setAlerts(DEMO_ALERTS);
    setCommands(DEMO_COMMANDS);
    setBackups(DEMO_BACKUPS);
    setAuditLogs(DEMO_AUDIT);
    setSettings(DEFAULT_SETTINGS);
    setTopology(DEFAULT_TOPOLOGY_LAYOUT);
    setAgentHeartbeat({ ...DEMO_AGENT_HEARTBEAT, lastHeartbeat: new Date().toISOString() });
    setPortalConfig(DEFAULT_PORTAL_CONFIG);
    setPortalProfiles(demoPortalSeed);
    setMode('demo');
  }, [demoPortalSeed]);

  const enterDemoCustomerMode = useCallback(() => {
    setAuthError(null);
    setUserProfile(null);
    setCustomerProfile(demoPortalSeed[0] ?? null);
    setMode('customer');
  }, [demoPortalSeed]);

  const loginAsCustomer = useCallback(
    async (identifier: string, password: string): Promise<PortalProfile> => {
      setAuthError(null);
      const cleanId = normalizePortalIdentifier(identifier);
      const cleanPass = password.trim();
      if (!cleanId) {
        const msg = 'يرجى إدخال رقم الهاتف أو اسم المستخدم.';
        setAuthError(msg);
        throw new Error(msg);
      }
      if (!cleanPass) {
        const msg = 'يرجى إدخال كلمة مرور الدخول (مثلاً 0000 أو كلمة المرور المحددة من الشبكة).';
        setAuthError(msg);
        throw new Error(msg);
      }

      const accessKey = computePortalAccessKey(cleanId, cleanPass);

      // 1. Try Firestore direct lookup by 48-char SHA-256 accessKey (no listing allowed)
      try {
        const snap = await getDoc(doc(db, 'portalProfiles', accessKey));
        if (snap.exists()) {
          const profile = mapPortalProfileDoc(snap.id, snap.data() as Record<string, unknown>);
          if (profile.enabled) {
            setCustomerProfile(profile);
            setMode('customer');
            return profile;
          }
        }
      } catch (err) {
        console.warn('Firestore customer portal lookup note:', err);
      }

      // 2. Check locally cached portal profiles (e.g. synced on same device or offline)
      const localList = readLocalJson<PortalProfile[]>(LOCAL_PORTAL_PROFILES_KEY, []);
      const localMatch = [...portalProfiles, ...localList].find(
        (p) => p.accessKey === accessKey && p.enabled !== false
      );
      if (localMatch) {
        setCustomerProfile(localMatch);
        setMode('customer');
        return localMatch;
      }

      // 3. On Android LAN, allow direct live login against http://10.10.10.1/user
      if (isNativeAndroidNetworkAvailable()) {
        try {
          const live = await nativeFetchCustomerPortalUsage(
            portalConfig.customerPortalUrl,
            identifier.trim(),
            cleanPass
          );
          if (live.authenticated) {
            const u = live.usage;
            const liveProfile: PortalProfile = {
              accessKey,
              customerId: safeCustomerId(cleanId),
              phone: /^\d{7,}$/.test(cleanId) ? cleanId : '',
              fullName: identifier.trim(),
              umUsername: identifier.trim(),
              umPassword: cleanPass,
              portalUrl: sanitizePortalUrl(portalConfig.customerPortalUrl),
              wispName: portalConfig.wispName,
              supportPhone: portalConfig.supportPhone || undefined,
              profile: u.profile || 'باقة نشطة',
              rateLimit: '',
              endTime: u.endTime,
              downloadUsed: u.downloadUsed ?? 0,
              uploadUsed: u.uploadUsed ?? 0,
              transferLimit: u.transferLimit ?? 0,
              uptimeUsed: u.uptimeUsed || '00:00:00',
              status: 'active',
              online: u.online ?? true,
              portalPasswordHint: 'دخول مباشر من الراوتر',
              enabled: true,
              lastSyncedAt: new Date().toISOString(),
            };
            setCustomerProfile(liveProfile);
            setMode('customer');
            return liveProfile;
          }
        } catch {
          // Ignore direct LAN login miss and continue
        }
      }

      // 4. Match built-in demo subscriber (01012345678 / 0000) for easy testing
      const demoMatch = demoPortalSeed.find((p) => p.accessKey === accessKey);
      if (demoMatch) {
        setCustomerProfile(demoMatch);
        setMode('customer');
        return demoMatch;
      }

      const msg =
        'رقم الهاتف أو كلمة المرور غير صحيحة، أو لم تتم مزامنة حسابك بعد من الإدارة. تأكد من البيانات أو تواصل مع مسؤول الشبكة.';
      setAuthError(msg);
      throw new Error(msg);
    },
    [portalProfiles, portalConfig, demoPortalSeed]
  );

  const updateCustomerLiveProfile = useCallback((patch: Partial<PortalProfile>) => {
    setCustomerProfile((prev) => (prev ? { ...prev, ...patch } : prev));
  }, []);

  const requestCustomerRefresh = useCallback(
    async (opts?: { silent?: boolean }) => {
      const current = customerProfile;
      const nowIso = new Date().toISOString();
      if (!current) {
        return {
          source: 'firebase_cache' as const,
          message: 'لا توجد بيانات مشترك حالية.',
          updatedAt: nowIso,
        };
      }

      // 1. On Android LAN, try pulling directly from MikroTik User Portal (10.10.10.1/user)
      if (isNativeAndroidNetworkAvailable() && current.umUsername) {
        try {
          const live = await nativeFetchCustomerPortalUsage(
            current.portalUrl,
            current.umUsername,
            current.umPassword
          );
          if (live.authenticated) {
            const u = live.usage;
            const stampedAt = new Date().toISOString();
            setCustomerProfile((prev) =>
              prev
                ? {
                    ...prev,
                    ...(u.profile ? { profile: u.profile } : {}),
                    ...(u.uptimeUsed ? { uptimeUsed: u.uptimeUsed } : {}),
                    ...(u.endTime ? { endTime: u.endTime } : {}),
                    ...(typeof u.downloadUsed === 'number' && u.downloadUsed > 0
                      ? { downloadUsed: u.downloadUsed }
                      : {}),
                    ...(typeof u.uploadUsed === 'number' && u.uploadUsed > 0
                      ? { uploadUsed: u.uploadUsed }
                      : {}),
                    ...(typeof u.transferLimit === 'number' && u.transferLimit > 0
                      ? { transferLimit: u.transferLimit }
                      : {}),
                    online: u.online ?? true,
                    lastSyncedAt: stampedAt,
                  }
                : prev
            );
            setCustomerRefreshOrder({
              status: 'done',
              completedAt: stampedAt,
              note: `تم السحب المباشر من ${current.portalUrl}`,
            });
            return {
              source: 'mikrotik_lan' as const,
              message: `تم تحديث استهلاكك مباشرة من الراوتر (${current.portalUrl})`,
              updatedAt: stampedAt,
            };
          }
        } catch {
          // Fall through to Firebase live read + refresh order
        }
      }

      const isDemoProfile = demoPortalSeed.some((p) => p.accessKey === current.accessKey);
      let cloudProfileExists = false;

      // 2. Fetch latest snapshot directly from Firebase Firestore
      if (/^[a-f0-9]{48}$/.test(current.accessKey)) {
        try {
          const snap = await getDoc(doc(db, 'portalProfiles', current.accessKey));
          if (snap.exists()) {
            cloudProfileExists = true;
            const fresh = mapPortalProfileDoc(snap.id, snap.data() as Record<string, unknown>);
            if (fresh.enabled) {
              setCustomerProfile((prev) => ({ ...(prev || fresh), ...fresh }));
            }
          }
        } catch {
          // Non-fatal; fallback below
        }
      }

      // 3. Dispatch a real Refresh Order to Firebase (/portalRefreshRequests/{accessKey})
      if (cloudProfileExists && current.umUsername) {
        const nowMs = Date.now();
        const throttled = Boolean(opts?.silent) && shouldThrottleRefreshOrder(lastRefreshOrderMsRef.current, nowMs);
        if (!throttled) {
          try {
            const reqRef = doc(db, 'portalRefreshRequests', current.accessKey);
            const existingReq = await getDoc(reqRef);
            if (existingReq.exists()) {
              await updateDoc(reqRef, {
                status: 'pending',
                requestedAt: serverTimestamp(),
              });
            } else {
              await setDoc(reqRef, {
                accessKey: current.accessKey,
                umUsername: current.umUsername.slice(0, 80),
                status: 'pending',
                requestedAt: serverTimestamp(),
              });
            }
            lastRefreshOrderMsRef.current = nowMs;
            setCustomerRefreshOrder({
              status: 'pending',
              requestedAt: nowIso,
              note: 'تم إرسال أمر التحديث إلى Firebase بانتظار رد الميكروتيك...',
            });
            return {
              source: 'firebase_order' as const,
              message: 'تم إرسال أمر التحديث إلى Firebase — ستظهر أحدث قراءة من الميكروتيك فور وصولها.',
              updatedAt: nowIso,
            };
          } catch {
            // Fall back to latest Firebase cached snapshot
          }
        }
        return {
          source: 'firebase_cache' as const,
          message: 'تم جلب أحدث بيانات محفوظة من Firebase.',
          updatedAt: nowIso,
        };
      }

      // 4. Demo customer simulation: show end-to-end live refresh order & usage counter tick
      if (isDemoProfile) {
        setCustomerRefreshOrder({
          status: 'pending',
          requestedAt: nowIso,
          note: 'جاري إرسال أمر التحديث وقراءة أحدث استهلاك...',
        });
        await new Promise((resolve) => window.setTimeout(resolve, 350));
        const stampedAt = new Date().toISOString();
        const dlDelta = Math.round((12 + Math.random() * 28) * 1024 * 1024); // +12..40 MB
        const ulDelta = Math.round((2 + Math.random() * 6) * 1024 * 1024); // +2..8 MB
        setCustomerProfile((prev) =>
          prev
            ? {
                ...prev,
                downloadUsed: prev.downloadUsed + dlDelta,
                uploadUsed: prev.uploadUsed + ulDelta,
                online: true,
                lastSyncedAt: stampedAt,
              }
            : prev
        );
        setCustomerRefreshOrder({
          status: 'done',
          requestedAt: nowIso,
          completedAt: stampedAt,
          note: 'تم تنفيذ أمر التحديث واستلام أحدث قراءة بنجاح (وضع تجريبي).',
        });
        return {
          source: 'demo' as const,
          message: 'تم إرسال أمر التحديث وتحديث استهلاكك بنجاح.',
          updatedAt: stampedAt,
        };
      }

      return {
        source: 'firebase_cache' as const,
        message: 'تم التحقق من آخر بيانات متاحة — تأكد من مزامنة حسابك عبر الإدارة أو اتصل بشبكة الواي فاي.',
        updatedAt: nowIso,
      };
    },
    [customerProfile, demoPortalSeed]
  );

  const loginWithEmail = useCallback(async (email: string, password: string) => {
    setAuthError(null);
    try {
      await signInWithEmailAndPassword(auth, email.trim(), password);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'فشل تسجيل الدخول.';
      if (msg.includes('operation-not-allowed')) {
        setAuthError(
          'تسجيل الدخول بالبريد وكلمة المرور غير مفعّل بعد في Firebase Console. فعّله من Authentication -> Sign-in method أو استخدم تسجيل الدخول بحساب Google.'
        );
      } else if (
        msg.includes('invalid-credential') ||
        msg.includes('wrong-password') ||
        msg.includes('user-not-found')
      ) {
        setAuthError('البريد الإلكتروني أو كلمة المرور غير صحيحة.');
      } else {
        setAuthError('تعذر تسجيل الدخول. يرجى التحقق من البيانات والمحاولة مرة أخرى.');
      }
      throw err;
    }
  }, []);

  const loginWithGoogle = useCallback(async () => {
    setAuthError(null);
    try {
      await signInWithPopup(auth, googleProvider);
    } catch (err) {
      setAuthError('تعذر إتمام تسجيل الدخول عبر Google.');
      throw err;
    }
  }, []);

  const sendVerificationEmail = useCallback(async () => {
    if (!auth.currentUser) throw new Error('لا يوجد مستخدم مسجّل دخول.');
    await sendEmailVerification(auth.currentUser);
  }, []);

  const logout = useCallback(async () => {
    if (mode === 'firebase') {
      await signOut(auth);
    }
    setUserProfile(null);
    setCustomerProfile(null);
    // Clear transient session state so demo or previous account data never leaks across sign-ins
    setDevices([]);
    setDeviceStates({});
    setClients([]);
    setAlerts([]);
    setCommands([]);
    setBackups([]);
    setAuditLogs([]);
    setPortalProfiles([]);
    setTeamUsers([]);
    setAdminInvites([]);
    setMode('unauthenticated');
  }, [mode]);

  const appendAudit = useCallback(
    async (action: string, detail: string) => {
      const actorEmail = userProfile?.email ?? 'admin@netwatch.local';
      const actorUid = userProfile?.uid ?? 'demo-admin';
      if (mode === 'demo') {
        const entry: AuditEntry = {
          id: slugId('aud'),
          ts: new Date().toISOString(),
          user: actorEmail,
          userId: actorUid,
          action,
          detail,
        };
        setAuditLogs((prev) => [entry, ...prev].slice(0, 100));
        return;
      }
      const auditId = slugId('aud');
      try {
        await setDoc(doc(db, 'audit', auditId), {
          ts: serverTimestamp(),
          user: actorEmail.slice(0, 160),
          userId: actorUid,
          action: action.slice(0, 80),
          detail: detail.slice(0, 400),
        });
      } catch {
        // Non-fatal if email verification still pending
      }
    },
    [mode, userProfile]
  );

  const saveDevice = useCallback(
    async (input: DeviceFormInput, existingId?: string): Promise<string> => {
      const err = validateDeviceInput(input);
      if (err) throw new Error(err);

      const cleanPayload = {
        name: input.name.trim().slice(0, 100),
        ip: input.ip.trim().slice(0, 45),
        type: input.type,
        role: input.role,
        site: input.site.trim().slice(0, 80),
        parentId: input.parentId || null,
        pollMode: input.pollMode,
        enabled: Boolean(input.enabled),
        maintenanceMode: Boolean(input.maintenanceMode ?? false),
        ...(input.notes?.trim() ? { notes: input.notes.trim().slice(0, 300) } : {}),
      };

      // Prevent duplicate devices for the exact same IP address: update existing record instead
      const matchedByIp = !existingId ? findExistingDeviceByIp(devices, cleanPayload.ip) : undefined;
      const targetId = existingId || matchedByIp?.id;
      const id = targetId || slugId('dev');
      const nowIso = new Date().toISOString();
      const savedLocal: Device = { id, ...cleanPayload, updatedAt: nowIso };

      if (mode === 'demo') {
        setDevices((prev) =>
          targetId ? prev.map((d) => (d.id === targetId ? savedLocal : d)) : [savedLocal, ...prev]
        );
        if (!targetId) {
          setDeviceStates((prev) => ({
            ...prev,
            [id]: {
              deviceId: id,
              status: 'up',
              latencyMs: 8.5,
              packetLoss: 0,
              cpu: 24,
              memPct: 38,
              temp: 42,
              uptimeSec: 3600,
              rxBps: 45_000_000,
              txBps: 12_000_000,
              clientsOnline: 0,
              lastSeen: nowIso,
              since: nowIso,
            },
          }));
        }
        await appendAudit(
          existingId ? 'edit_device' : 'add_device',
          `${existingId ? 'تعديل' : 'إضافة'} الجهاز ${cleanPayload.name} (${cleanPayload.ip}) في ${cleanPayload.site}`
        );
        return id;
      }

      try {
        if (targetId) {
          await updateDoc(doc(db, 'devices', id), {
            ...cleanPayload,
            updatedAt: serverTimestamp(),
          });
        } else {
          await setDoc(doc(db, 'devices', id), {
            ...cleanPayload,
            updatedAt: serverTimestamp(),
          });
        }
        await appendAudit(
          targetId ? 'edit_device' : 'add_device',
          `${targetId ? 'تعديل' : 'إضافة'} الجهاز ${cleanPayload.name} (${cleanPayload.ip})`
        );
        return id;
      } catch {
        // Fallback: save locally so admin never loses discovered devices even if email verification is pending
        setDevices((prev) => {
          const next = targetId
            ? prev.map((d) => (d.id === targetId ? savedLocal : d))
            : [savedLocal, ...prev];
          writeLocalJson(LOCAL_DEVICES_KEY, next);
          return next;
        });
        return id;
      }
    },
    [mode, devices, appendAudit]
  );

  const deleteDevicesBulk = useCallback(
    async (deviceIds: string[]): Promise<{ removed: number }> => {
      const uniqueIds = Array.from(new Set(deviceIds.filter(Boolean)));
      if (uniqueIds.length === 0) return { removed: 0 };

      if (mode !== 'demo') {
        for (let i = 0; i < uniqueIds.length; i += 350) {
          const chunk = uniqueIds.slice(i, i + 350);
          const batch = writeBatch(db);
          for (const id of chunk) {
            batch.delete(doc(db, 'devices', id));
          }
          await batch.commit().catch(() => undefined);
        }
      }

      const idSet = new Set(uniqueIds);
      setDevices((prev) => {
        const next = prev.filter((d) => !idSet.has(d.id));
        if (mode !== 'demo') writeLocalJson(LOCAL_DEVICES_KEY, next);
        return next;
      });
      await appendAudit('delete_devices_bulk', `حذف ${uniqueIds.length} جهاز من القائمة`);
      return { removed: uniqueIds.length };
    },
    [mode, appendAudit]
  );

  const cleanupDuplicateDevices = useCallback(async (): Promise<{ removed: number }> => {
    const { duplicateIds } = deduplicateDevicesByIp(devices);
    if (duplicateIds.length === 0) return { removed: 0 };
    return deleteDevicesBulk(duplicateIds);
  }, [devices, deleteDevicesBulk]);

  const deleteDevice = useCallback(
    async (deviceId: string) => {
      const target = devices.find((d) => d.id === deviceId);
      if (mode === 'demo') {
        setDevices((prev) => prev.filter((d) => d.id !== deviceId));
        await appendAudit('delete_device', `حذف الجهاز ${target?.name ?? deviceId}`);
        return;
      }
      try {
        await deleteDoc(doc(db, 'devices', deviceId));
        await appendAudit('delete_device', `حذف الجهاز ${target?.name ?? deviceId}`);
      } catch {
        // Fall back to local removal
      }
      setDevices((prev) => {
        const next = prev.filter((d) => d.id !== deviceId);
        writeLocalJson(LOCAL_DEVICES_KEY, next);
        return next;
      });
    },
    [mode, devices, appendAudit]
  );

  const toggleMaintenance = useCallback(
    async (deviceId: string, enabled: boolean) => {
      const target = devices.find((d) => d.id === deviceId);
      if (mode === 'demo') {
        setDevices((prev) =>
          prev.map((d) => (d.id === deviceId ? { ...d, maintenanceMode: enabled } : d))
        );
        await appendAudit(
          'maintenance_toggle',
          `${enabled ? 'تفعيل' : 'إيقاف'} وضع الصيانة للجهاز ${target?.name ?? deviceId}`
        );
        return;
      }
      try {
        await updateDoc(doc(db, 'devices', deviceId), {
          maintenanceMode: enabled,
          updatedAt: serverTimestamp(),
        });
        await appendAudit(
          'maintenance_toggle',
          `${enabled ? 'تفعيل' : 'إيقاف'} وضع الصيانة للجهاز ${target?.name ?? deviceId}`
        );
      } catch (error) {
        handleFirestoreError(error, OperationType.UPDATE, `devices/${deviceId}`);
      }
    },
    [mode, devices, appendAudit]
  );

  const dispatchCommand = useCallback(
    async (
      deviceId: string,
      type: CommandType,
      params: Record<string, string | number | boolean>,
      auditDetail: string
    ) => {
      const cmdId = slugId('cmd');
      if (mode === 'demo') {
        const nowIso = new Date().toISOString();
        const newCmd: AgentCommand = {
          id: cmdId,
          type,
          deviceId,
          params,
          status: 'pending',
          requestedBy: userProfile?.uid ?? 'demo-admin',
          createdAt: nowIso,
        };
        setCommands((prev) => [newCmd, ...prev]);
        await appendAudit(type, auditDetail);

        window.setTimeout(() => {
          setCommands((prev) =>
            prev.map((c) =>
              c.id === cmdId
                ? { ...c, status: 'done', result: 'تم تنفيذ الأمر بنجاح (وضع المحاكاة).' }
                : c
            )
          );
          if (type === 'disconnect_client' && params.clientId) {
            setClients((prev) =>
              prev.map((cl) =>
                cl.id === String(params.clientId) ? { ...cl, online: false, uptime: '00:00:00' } : cl
              )
            );
          } else if (type === 'disable_client' && params.clientId) {
            setClients((prev) =>
              prev.map((cl) =>
                cl.id === String(params.clientId) ? { ...cl, disabled: true, online: false } : cl
              )
            );
          } else if (type === 'enable_client' && params.clientId) {
            setClients((prev) =>
              prev.map((cl) =>
                cl.id === String(params.clientId) ? { ...cl, disabled: false } : cl
              )
            );
          } else if (type === 'change_profile' && params.clientId && params.profile) {
            setClients((prev) =>
              prev.map((cl) =>
                cl.id === String(params.clientId) ? { ...cl, profile: String(params.profile) } : cl
              )
            );
          } else if (type === 'backup_now') {
            const dev = devices.find((d) => d.id === deviceId);
            const dateTag = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
            setBackups((prev) => [
              {
                id: slugId('bkp'),
                deviceId,
                deviceName: dev?.name ?? deviceId,
                ts: new Date().toISOString(),
                filename: `${dev?.name ?? deviceId}_${dateTag}.rsc`,
                kind: 'export',
                sizeBytes: 94_200,
              },
              ...prev,
            ]);
          }
        }, 700);
        return;
      }

      try {
        await setDoc(doc(db, 'commands', cmdId), {
          type,
          deviceId,
          params,
          status: 'pending',
          requestedBy: userProfile?.uid ?? auth.currentUser?.uid ?? '',
          createdAt: serverTimestamp(),
        });
        await appendAudit(type, auditDetail);
      } catch (error) {
        handleFirestoreError(error, OperationType.CREATE, `commands/${cmdId}`);
      }
    },
    [mode, userProfile, devices, appendAudit]
  );

  const saveSettings = useCallback(
    async (next: NetworkSettings) => {
      if (mode === 'demo') {
        setSettings({ ...next, updatedAt: new Date().toISOString() });
        await appendAudit('update_settings', 'تحديث حدود التنبيهات وفترات الفحص وإعدادات الإشعارات');
        return;
      }
      try {
        await setDoc(
          doc(db, 'settings', 'main'),
          {
            cpuThresholdPct: next.cpuThresholdPct,
            signalThresholdDbm: next.signalThresholdDbm,
            latencyThresholdMs: next.latencyThresholdMs,
            packetLossThresholdPct: next.packetLossThresholdPct,
            trafficSaturationPct: next.trafficSaturationPct,
            bulkDropCount: next.bulkDropCount,
            pingIntervalSec: next.pingIntervalSec,
            snmpIntervalSec: next.snmpIntervalSec,
            apiIntervalSec: next.apiIntervalSec,
            telegramEnabled: next.telegramEnabled,
            dailySummaryHour: next.dailySummaryHour,
            fcmEnabled: next.fcmEnabled,
            updatedAt: serverTimestamp(),
          },
          { merge: true }
        );
        await appendAudit('update_settings', 'تحديث إعدادات النظام وحدود التنبيهات');
      } catch (error) {
        handleFirestoreError(error, OperationType.UPDATE, 'settings/main');
      }
    },
    [mode, appendAudit]
  );

  const saveTopologyPositions = useCallback(
    async (positions: Record<string, { x: number; y: number }>) => {
      if (mode === 'demo') {
        setTopology({
          positions,
          updatedBy: userProfile?.uid ?? 'demo-admin',
          updatedAt: new Date().toISOString(),
        });
        await appendAudit('save_topology', 'حفظ تخطيط خريطة الشبكة');
        return;
      }
      try {
        await setDoc(doc(db, 'topology', 'main'), {
          positions,
          updatedBy: userProfile?.uid ?? auth.currentUser?.uid ?? '',
          updatedAt: serverTimestamp(),
        });
        await appendAudit('save_topology', 'حفظ تخطيط خريطة الشبكة في Firestore');
      } catch (error) {
        handleFirestoreError(error, OperationType.WRITE, 'topology/main');
      }
    },
    [mode, userProfile, appendAudit]
  );

  const loadDeviceMetrics = useCallback(
    async (deviceId: string, range: MetricRange): Promise<MetricPoint[]> => {
      if (mode === 'demo') {
        return generateDemoMetrics(deviceId, range);
      }
      const path = `metrics/${deviceId}/points`;
      try {
        const maxPoints = range === '1h' ? 60 : range === '24h' ? 120 : 168;
        const q = query(collection(db, path), orderBy('ts', 'desc'), limit(maxPoints));
        const snap = await getDocs(q);
        const pts: MetricPoint[] = snap.docs
          .map((d) => {
            const data = d.data();
            return {
              ts: Number(data.ts ?? 0),
              latencyMs: Number(data.latencyMs ?? 0),
              packetLoss: Number(data.packetLoss ?? 0),
              cpu: data.cpu != null ? Number(data.cpu) : undefined,
              memPct: data.memPct != null ? Number(data.memPct) : undefined,
              rxBps: Number(data.rxBps ?? 0),
              txBps: Number(data.txBps ?? 0),
              downsampled: Boolean(data.downsampled),
            };
          })
          .reverse();
        return pts;
      } catch (error) {
        handleFirestoreError(error, OperationType.LIST, path);
      }
    },
    [mode]
  );

  const applyLiveDeviceStates = useCallback((updates: Record<string, DeviceState>) => {
    setDeviceStates((prev) => ({ ...prev, ...updates }));
  }, []);

  const simulateAgentOfflineToggle = useCallback(() => {
    if (mode !== 'demo') return;
    setAgentHeartbeat((prev) => {
      if (!prev) return { ...DEMO_AGENT_HEARTBEAT, lastHeartbeat: new Date().toISOString() };
      const isCurrentlyStale = Date.now() - Date.parse(prev.lastHeartbeat) > 120_000;
      return {
        ...prev,
        lastHeartbeat: isCurrentlyStale
          ? new Date().toISOString()
          : new Date(Date.now() - 4 * 60_000).toISOString(),
      };
    });
  }, [mode]);

  // ===== Customer Portal Admin Operations =====
  const savePortalConfig = useCallback(
    async (next: PortalConfig): Promise<{ cloudSynced: boolean }> => {
      const clean: PortalConfig = {
        wispName: next.wispName.trim().slice(0, 80) || DEFAULT_PORTAL_CONFIG.wispName,
        supportPhone: next.supportPhone.trim().slice(0, 32),
        customerPortalUrl: sanitizePortalUrl(next.customerPortalUrl),
        routerHost: next.routerHost.trim().slice(0, 120) || DEFAULT_PORTAL_CONFIG.routerHost,
        routerApiPort: Math.min(65535, Math.max(1, Number(next.routerApiPort) || 8728)),
        usermanUrl: sanitizePortalUrl(next.usermanUrl),
        defaultPasswordMode: next.defaultPasswordMode,
        defaultFixedPassword:
          next.defaultFixedPassword.trim().slice(0, 32) || DEFAULT_PORTAL_CONFIG.defaultFixedPassword,
        updatedAt: new Date().toISOString(),
      };

      setPortalConfig(clean);
      writeLocalJson(LOCAL_PORTAL_CONFIG_KEY, clean);

      if (mode === 'demo') {
        await appendAudit('update_portal_config', `تحديث إعدادات بوابة العملاء (${clean.customerPortalUrl})`);
        return { cloudSynced: false };
      }

      try {
        await setDoc(doc(db, 'portalConfig', 'main'), {
          wispName: clean.wispName,
          supportPhone: clean.supportPhone,
          customerPortalUrl: clean.customerPortalUrl,
          routerHost: clean.routerHost,
          routerApiPort: clean.routerApiPort,
          usermanUrl: clean.usermanUrl,
          defaultPasswordMode: clean.defaultPasswordMode,
          defaultFixedPassword: clean.defaultFixedPassword,
          updatedAt: serverTimestamp(),
        });
        await appendAudit('update_portal_config', `حفظ إعدادات بوابة العملاء (${clean.customerPortalUrl})`);
        return { cloudSynced: true };
      } catch {
        return { cloudSynced: false };
      }
    },
    [mode, appendAudit]
  );

  const savePortalProfile = useCallback(
    async (
      profile: PortalProfile,
      previousAccessKey?: string
    ): Promise<{ cloudSynced: boolean }> => {
      const updatedProfile: PortalProfile = {
        ...profile,
        portalUrl: sanitizePortalUrl(profile.portalUrl),
        lastSyncedAt: new Date().toISOString(),
      };

      const targetCanonical = canonicalSubscriberKey(updatedProfile);
      const staleKeys = new Set<string>();
      if (previousAccessKey && previousAccessKey !== updatedProfile.accessKey) {
        staleKeys.add(previousAccessKey);
      }
      for (const existingItem of portalProfiles) {
        if (
          existingItem.accessKey !== updatedProfile.accessKey &&
          canonicalSubscriberKey(existingItem) === targetCanonical
        ) {
          staleKeys.add(existingItem.accessKey);
        }
      }

      setPortalProfiles((prev) => {
        const filtered = prev.filter(
          (p) =>
            p.accessKey !== updatedProfile.accessKey &&
            !staleKeys.has(p.accessKey) &&
            canonicalSubscriberKey(p) !== targetCanonical
        );
        const next = [updatedProfile, ...filtered];
        writeLocalJson(LOCAL_PORTAL_PROFILES_KEY, next);
        return next;
      });

      if (mode === 'demo') {
        await appendAudit('save_portal_profile', `تحديث ملف بوابة العميل ${updatedProfile.fullName}`);
        return { cloudSynced: false };
      }

      try {
        const batch = writeBatch(db);
        for (const oldKey of staleKeys) {
          batch.delete(doc(db, 'portalProfiles', oldKey));
        }
        batch.set(
          doc(db, 'portalProfiles', updatedProfile.accessKey),
          serializePortalProfileForFirestore(updatedProfile)
        );
        await batch.commit();
        await appendAudit('save_portal_profile', `حفظ بوابة العميل ${updatedProfile.fullName}`);
        return { cloudSynced: true };
      } catch {
        return { cloudSynced: false };
      }
    },
    [mode, portalProfiles, appendAudit]
  );

  const syncPortalProfilesBatch = useCallback(
    async (
      profiles: PortalProfile[]
    ): Promise<{
      synced: number;
      added: number;
      updated: number;
      cleanedDuplicates: number;
      cloudSynced: boolean;
    }> => {
      if (profiles.length === 0) {
        return { synced: 0, added: 0, updated: 0, cleanedDuplicates: 0, cloudSynced: false };
      }

      const nowIso = new Date().toISOString();
      const existingByUsername = new Map<string, PortalProfile>();
      for (const ex of portalProfiles) {
        const key = ex.umUsername.trim().toLowerCase();
        if (key) existingByUsername.set(key, ex);
      }
      const stamped = profiles.map((p) => {
        const mergedMeta = preservePortalMetadataOnPull(p, existingByUsername);
        const existingMatch = existingByUsername.get(p.umUsername.trim().toLowerCase());
        // If MikroTik returned empty phone and we preserved existing phone, keep the existing phone-derived accessKey
        const restoredPhone = !p.phone.trim() && Boolean(mergedMeta.phone.trim()) && Boolean(existingMatch?.accessKey);
        return {
          ...mergedMeta,
          accessKey: restoredPhone && existingMatch ? existingMatch.accessKey : mergedMeta.accessKey,
          portalUrl: sanitizePortalUrl(mergedMeta.portalUrl),
          lastSyncedAt: nowIso,
        };
      });

      // Canonical deduplication: match by umUsername/phone and schedule superseded accessKeys for atomic deletion
      const plan = planPortalBatchSync(portalProfiles, stamped);

      setPortalProfiles(plan.merged);
      writeLocalJson(LOCAL_PORTAL_PROFILES_KEY, plan.merged);

      if (mode === 'demo') {
        await appendAudit('sync_portal_profiles', `مزامنة ${plan.toUpsert.length} عميل إلى بوابة العملاء`);
        return {
          synced: plan.toUpsert.length,
          added: plan.addedCount,
          updated: plan.updatedCount,
          cleanedDuplicates: plan.toDeleteAccessKeys.length,
          cloudSynced: false,
        };
      }

      try {
        // Build combined delete + set operations, chunked safely below Firestore's 500-op batch limit
        type Op = { kind: 'delete'; key: string } | { kind: 'set'; profile: PortalProfile };
        const ops: Op[] = [
          ...plan.toDeleteAccessKeys.map((key) => ({ kind: 'delete' as const, key })),
          ...plan.toUpsert.map((profile) => ({ kind: 'set' as const, profile })),
        ];

        for (let i = 0; i < ops.length; i += 380) {
          const chunk = ops.slice(i, i + 380);
          const batch = writeBatch(db);
          for (const op of chunk) {
            if (op.kind === 'delete') {
              batch.delete(doc(db, 'portalProfiles', op.key));
            } else {
              batch.set(
                doc(db, 'portalProfiles', op.profile.accessKey),
                serializePortalProfileForFirestore(op.profile)
              );
            }
          }
          await batch.commit();
        }
        await appendAudit(
          'sync_portal_profiles',
          `مزامنة سحابية لعدد ${plan.toUpsert.length} مشترك (تنظيف ${plan.toDeleteAccessKeys.length} مكرر)`
        );
        return {
          synced: plan.toUpsert.length,
          added: plan.addedCount,
          updated: plan.updatedCount,
          cleanedDuplicates: plan.toDeleteAccessKeys.length,
          cloudSynced: true,
        };
      } catch {
        return {
          synced: plan.toUpsert.length,
          added: plan.addedCount,
          updated: plan.updatedCount,
          cleanedDuplicates: plan.toDeleteAccessKeys.length,
          cloudSynced: false,
        };
      }
    },
    [mode, portalProfiles, appendAudit]
  );

  const cleanupDuplicatePortalProfiles = useCallback(async (): Promise<{
    removed: number;
    cloudSynced: boolean;
  }> => {
    const { unique, staleAccessKeys } = findDuplicatePortalProfiles(portalProfiles);
    if (staleAccessKeys.length === 0) return { removed: 0, cloudSynced: true };

    setPortalProfiles(unique);
    writeLocalJson(LOCAL_PORTAL_PROFILES_KEY, unique);

    if (mode === 'demo') {
      await appendAudit('cleanup_portal_duplicates', `تنظيف ${staleAccessKeys.length} سجل مكرر في بوابة العملاء`);
      return { removed: staleAccessKeys.length, cloudSynced: false };
    }

    try {
      for (let i = 0; i < staleAccessKeys.length; i += 380) {
        const chunk = staleAccessKeys.slice(i, i + 380);
        const batch = writeBatch(db);
        for (const key of chunk) {
          batch.delete(doc(db, 'portalProfiles', key));
        }
        await batch.commit();
      }
      await appendAudit('cleanup_portal_duplicates', `تنظيف سحابي لعدد ${staleAccessKeys.length} سجل مكرر`);
      return { removed: staleAccessKeys.length, cloudSynced: true };
    } catch {
      return { removed: staleAccessKeys.length, cloudSynced: false };
    }
  }, [mode, portalProfiles, appendAudit]);

  const inviteAdminEmail = useCallback(
    async (rawEmail: string, note?: string) => {
      const email = normalizeAdminInviteEmail(rawEmail);
      if (!email) {
        throw new Error('يرجى إدخال بريد إلكتروني صحيح.');
      }
      const cleanNote = (note || '').trim().slice(0, 120);
      if (mode === 'demo') {
        setAdminInvites((prev) => [
          {
            email,
            invitedBy: userProfile?.uid || 'demo-admin',
            note: cleanNote || undefined,
            createdAt: new Date().toISOString(),
          },
          ...prev.filter((i) => i.email !== email),
        ]);
        await appendAudit('invite_admin', `اعتماد حساب إدارة مشترك: ${email}`);
        return;
      }

      const actorUid = fbUser?.uid || userProfile?.uid;
      if (!actorUid) throw new Error('يجب تسجيل الدخول كمدير أولاً.');
      const payload: Record<string, unknown> = {
        email,
        invitedBy: actorUid,
        createdAt: serverTimestamp(),
      };
      if (cleanNote) payload.note = cleanNote;
      await setDoc(doc(db, 'adminInvites', email), payload);

      // If this email already registered in users/{uid}, promote them right away
      const existingMember = teamUsers.find((u) => u.email.trim().toLowerCase() === email);
      if (existingMember && existingMember.role !== 'admin') {
        await updateDoc(doc(db, 'users', existingMember.uid), { role: 'admin' }).catch(() => undefined);
      }
      await appendAudit('invite_admin', `اعتماد حساب إدارة مشترك: ${email}`);
    },
    [mode, fbUser, userProfile, teamUsers, appendAudit]
  );

  const revokeAdminInvite = useCallback(
    async (rawEmail: string) => {
      const email = normalizeAdminInviteEmail(rawEmail);
      if (!email) return;
      if (mode === 'demo') {
        setAdminInvites((prev) => prev.filter((i) => i.email !== email));
        return;
      }
      await deleteDoc(doc(db, 'adminInvites', email));
      await appendAudit('revoke_admin_invite', `إزالة بريد من قائمة المدراء: ${email}`);
    },
    [mode, appendAudit]
  );

  const setTeamUserRole = useCallback(
    async (uid: string, role: 'admin' | 'viewer') => {
      if (!uid) return;
      if (mode === 'demo') {
        setTeamUsers((prev) => prev.map((u) => (u.uid === uid ? { ...u, role } : u)));
        return;
      }
      await updateDoc(doc(db, 'users', uid), { role });
      await appendAudit('update_user_role', `تغيير صلاحية المستخدم ${uid} إلى ${role}`);
    },
    [mode, appendAudit]
  );

  const deletePortalProfile = useCallback(
    async (accessKey: string) => {
      setPortalProfiles((prev) => {
        const next = prev.filter((p) => p.accessKey !== accessKey);
        writeLocalJson(LOCAL_PORTAL_PROFILES_KEY, next);
        return next;
      });
      if (mode === 'demo') {
        await appendAudit('delete_portal_profile', 'حذف حساب عميل من بوابة المشتركين');
        return;
      }
      try {
        await deleteDoc(doc(db, 'portalProfiles', accessKey));
        await appendAudit('delete_portal_profile', 'حذف حساب عميل من بوابة المشتركين');
      } catch {
        // Already removed locally
      }
    },
    [mode, appendAudit]
  );

  const saveAdminVault = useCallback(
    async (next: LocalAdminVault): Promise<LocalAdminVault> => {
      const saved = saveLocalAdminVault(next);
      setAdminVault(saved);
      // Also mirror ONLY non-secret router host/port/URL into portalConfig
      await savePortalConfig({
        ...portalConfig,
        routerHost: saved.mikrotikHost,
        routerApiPort: saved.mikrotikPort,
        usermanUrl: saved.usermanUrl,
      });
      return saved;
    },
    [portalConfig, savePortalConfig]
  );

  const resetAdminVault = useCallback(() => {
    const fresh = clearLocalAdminVault();
    setAdminVault(fresh);
  }, []);

  const saveAppUpdatePolicy = useCallback(
    async (next: AppUpdatePolicy): Promise<{ cloudSynced: boolean }> => {
      const cleanLatest = normalizeSemver(next.latestVersion) || BUILD_APP_VERSION;
      const cleanMin = normalizeSemver(next.minSupportedVersion) || '1.0.0';
      const cleanRepo = normalizeGithubRepo(next.githubRepo);
      const cleanApk = sanitizeReleaseUrl(next.apkUrl);
      const cleanExe = sanitizeReleaseUrl(next.exeUrl);
      const cleanPortable = sanitizeReleaseUrl(next.portableExeUrl);
      const cleanNotes = String(next.releaseNotes || '').trim().slice(0, 1500);
      const updatedBy = String(userProfile?.email || userProfile?.displayName || 'admin').slice(0, 160);

      const sanitized: AppUpdatePolicy = {
        githubRepo: cleanRepo,
        latestVersion: cleanLatest,
        minSupportedVersion: cleanMin,
        forceUpdate: Boolean(next.forceUpdate),
        autoCheckGithub: Boolean(next.autoCheckGithub),
        autoDownload: Boolean(next.autoDownload),
        enforceGithubLatest: Boolean(next.enforceGithubLatest),
        releaseNotes: cleanNotes,
        apkUrl: cleanApk,
        exeUrl: cleanExe,
        portableExeUrl: cleanPortable,
        updatedBy,
        updatedAt: new Date().toISOString(),
      };

      setAppUpdatePolicy(sanitized);
      writeLocalJson(LOCAL_APP_UPDATE_POLICY_KEY, sanitized);

      if (mode === 'demo') {
        return { cloudSynced: false };
      }

      try {
        await setDoc(doc(db, 'appConfig', 'updates'), {
          githubRepo: sanitized.githubRepo,
          latestVersion: sanitized.latestVersion,
          minSupportedVersion: sanitized.minSupportedVersion,
          forceUpdate: sanitized.forceUpdate,
          autoCheckGithub: sanitized.autoCheckGithub,
          autoDownload: sanitized.autoDownload,
          enforceGithubLatest: sanitized.enforceGithubLatest,
          releaseNotes: sanitized.releaseNotes || '',
          apkUrl: sanitized.apkUrl || '',
          exeUrl: sanitized.exeUrl || '',
          portableExeUrl: sanitized.portableExeUrl || '',
          updatedBy,
          updatedAt: serverTimestamp(),
        });
        await appendAudit(
          'update_app_policy',
          `تحديث سياسة الإصدارات: آخر نسخة v${sanitized.latestVersion}، أقل نسخة مسموحة v${sanitized.minSupportedVersion}`
        );
        return { cloudSynced: true };
      } catch (err) {
        handleFirestoreError(err, OperationType.WRITE, 'appConfig/updates');
        return { cloudSynced: false };
      }
    },
    [mode, userProfile, appendAudit]
  );

  const duplicatePortalCount = useMemo(
    () => findDuplicatePortalProfiles(portalProfiles).staleAccessKeys.length,
    [portalProfiles]
  );

  const duplicateDeviceCount = useMemo(
    () => deduplicateDevicesByIp(devices).duplicateIds.length,
    [devices]
  );

  const value = useMemo<NetWatchContextValue>(
    () => ({
      mode,
      authReady,
      user: userProfile,
      isAdmin,
      emailVerified,
      authError,
      loadingData,
      firebaseReachable,
      devices,
      deviceStates,
      clients,
      alerts,
      commands,
      backups,
      auditLogs,
      settings,
      topology,
      agentHeartbeat,
      customerProfile,
      customerRefreshOrder,
      portalConfig,
      portalProfiles,
      adminVault,
      saveAdminVault,
      resetAdminVault,
      teamUsers,
      adminInvites,
      duplicatePortalCount,
      duplicateDeviceCount,
      loginWithEmail,
      loginWithGoogle,
      sendVerificationEmail,
      enterDemoMode,
      loginAsCustomer,
      enterDemoCustomerMode,
      updateCustomerLiveProfile,
      requestCustomerRefresh,
      logout,
      saveDevice,
      deleteDevice,
      deleteDevicesBulk,
      cleanupDuplicateDevices,
      toggleMaintenance,
      dispatchCommand,
      saveSettings,
      saveTopologyPositions,
      loadDeviceMetrics,
      applyLiveDeviceStates,
      simulateAgentOfflineToggle,
      inviteAdminEmail,
      revokeAdminInvite,
      setTeamUserRole,
      savePortalConfig,
      savePortalProfile,
      syncPortalProfilesBatch,
      cleanupDuplicatePortalProfiles,
      deletePortalProfile,
      appUpdatePolicy,
      saveAppUpdatePolicy,
    }),
    [
      mode,
      authReady,
      userProfile,
      isAdmin,
      emailVerified,
      authError,
      loadingData,
      firebaseReachable,
      devices,
      deviceStates,
      clients,
      alerts,
      commands,
      backups,
      auditLogs,
      settings,
      topology,
      agentHeartbeat,
      customerProfile,
      customerRefreshOrder,
      portalConfig,
      portalProfiles,
      adminVault,
      saveAdminVault,
      resetAdminVault,
      teamUsers,
      adminInvites,
      duplicatePortalCount,
      duplicateDeviceCount,
      loginWithEmail,
      loginWithGoogle,
      sendVerificationEmail,
      enterDemoMode,
      loginAsCustomer,
      enterDemoCustomerMode,
      updateCustomerLiveProfile,
      requestCustomerRefresh,
      logout,
      saveDevice,
      deleteDevice,
      deleteDevicesBulk,
      cleanupDuplicateDevices,
      toggleMaintenance,
      dispatchCommand,
      saveSettings,
      saveTopologyPositions,
      loadDeviceMetrics,
      applyLiveDeviceStates,
      simulateAgentOfflineToggle,
      inviteAdminEmail,
      revokeAdminInvite,
      setTeamUserRole,
      savePortalConfig,
      savePortalProfile,
      syncPortalProfilesBatch,
      cleanupDuplicatePortalProfiles,
      deletePortalProfile,
      appUpdatePolicy,
      saveAppUpdatePolicy,
    ]
  );

  return <NetWatchContext.Provider value={value}>{children}</NetWatchContext.Provider>;
};

export function useNetWatch(): NetWatchContextValue {
  const ctx = useContext(NetWatchContext);
  if (!ctx) throw new Error('useNetWatch must be used inside NetWatchProvider');
  return ctx;
}
