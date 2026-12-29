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
  deleteField,
  doc,
  getDoc,
  getDocFromServer,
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
  DEFAULT_DEMO_PACKAGES,
  buildAdminPasswordResetProfile,
  buildCustomerPasswordMigratedProfile,
  buildPublicPortalCatalogPayload,
  mergeMikrotikProfilesIntoCatalog,
  sanitizePortalPackages,
  shouldPublishCatalogAfterMerge,
  validateCustomerPasswordChange,
} from '../lib/portalCatalogAndPassword';
import {
  clearLocalAdminVault,
  isAdminVaultConfigured,
  loadLocalAdminVault,
  saveLocalAdminVault,
  type LocalAdminVault,
} from '../lib/adminVault';
import { shouldThrottleRefreshOrder } from '../lib/customerSync';
import { preservePortalMetadataOnPull } from '../lib/usermanMeta';
import { createDemoUserManSnapshot, type UserManProfile } from '../data/mikrotikDemo';
import {
  isNativeAndroidNetworkAvailable,
  nativeFetchCustomerPortalUsage,
  nativeStartBackgroundService,
  nativeStopBackgroundService,
} from '../lib/nativeBridge';
import {
  applyExplicitLogoutToSavedAuth,
  loadSavedAuth,
  loadSavedAuthSync,
  persistSavedAuth,
} from '../lib/authPersistence';
import { pullUserManagerSnapshot, pushSubscribersToMikrotikUserManager } from '../lib/usermanSync';
import {
  INITIAL_AUTO_SYNC_STATUS,
  canDeviceAutoSyncMikrotik,
  classifyAutoSyncError,
  computeNextAutoSyncDelayMs,
  computePortalProfileDelta,
  computeUnreachableBackoffMs,
  isWithinUnreachableBackoff,
  loadAutoSyncPreferences,
  saveAutoSyncPreferences,
  shouldClaimRefreshRequest,
  type AutoSyncPreferences,
  type AutoSyncRuntimeStatus,
} from '../lib/autoSyncEngine';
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
import {
  formatCloudSyncError,
  hydrateAdminVaultFromCloud,
  isValidCloudAccessKey,
  sanitizeAdminVaultForCloud,
  sanitizePortalProfileForCloud,
  shouldAutoSeedEmptyCloud,
} from '../lib/cloudSync';
import {
  ROLE_LABELS,
  normalizeStaffAccessUpdate,
  normalizeUserRole,
  resolveUserAllowedTabs,
  resolveUserPermissions,
  sanitizeAllowedTabs,
  sanitizeStaffPermissions,
  type StaffAccessUpdateInput,
} from '../lib/rbacPermissions';
import type {
  ActiveTab,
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
  PortalControlAction,
  PortalPackageOption,
  PortalProfile,
  PublicPortalCatalog,
  StaffPermissions,
  TopologyLayout,
  UserProfile,
  UserRole,
} from '../types/netwatch';
import { validateDeviceInput, type DeviceFormInput } from '../utils/metrics';

const LOCAL_DEVICES_KEY = 'mousaad_local_devices_v1';
const LOCAL_PORTAL_CONFIG_KEY = 'mousaad_portal_config_v1';
const LOCAL_PORTAL_CATALOG_KEY = 'mousaad_portal_catalog_v1';
const LOCAL_PORTAL_PROFILES_KEY = 'mousaad_portal_profiles_v1';
const LOCAL_APP_UPDATE_POLICY_KEY = 'mousaad_app_update_policy_v1';
const LOCAL_ANDROID_BG_ENABLED_KEY = 'mossad_android_bg_enabled_v1';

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
    portalPassword: data.portalPassword ? String(data.portalPassword) : undefined,
    portalPasswordHint: data.portalPasswordHint ? String(data.portalPasswordHint) : undefined,
    previousAccessKey: data.previousAccessKey ? String(data.previousAccessKey) : undefined,
    migratedToKey: data.migratedToKey ? String(data.migratedToKey) : undefined,
    enabled: data.enabled !== false,
    customerPaused: status === 'disabled' ? Boolean(data.customerPaused) : false,
    lat: typeof data.lat === 'number' ? data.lat : undefined,
    lng: typeof data.lng === 'number' ? data.lng : undefined,
    lastSyncedAt: typeof data.lastSyncedAt === 'string' ? data.lastSyncedAt : toIso(data.lastSyncedAt),
    updatedAt: data.updatedAt ? toIso(data.updatedAt) : undefined,
  };
}

function serializePortalProfileForFirestore(
  p: PortalProfile,
  config: PortalConfig = DEFAULT_PORTAL_CONFIG
): Record<string, unknown> {
  const sanitized = sanitizePortalProfileForCloud(p, config, serverTimestamp());
  if (sanitized) return sanitized.firestoreData;
  const fallbackKey = computePortalAccessKey(
    normalizePortalIdentifier(p.phone || p.umUsername || 'user'),
    config.defaultFixedPassword || '0000'
  );
  return {
    accessKey: isValidCloudAccessKey(p.accessKey) ? p.accessKey : fallbackKey,
    customerId: safeCustomerId(p.customerId || p.umUsername || 'user'),
    phone: (p.phone || '').trim().slice(0, 32),
    fullName: (p.fullName || p.umUsername || 'مشترك').trim().slice(0, 120) || 'مشترك',
    umUsername: (p.umUsername || 'user').trim().slice(0, 80) || 'user',
    portalUrl: sanitizePortalUrl(p.portalUrl || config.customerPortalUrl).slice(0, 200),
    profile: (p.profile || '').trim().slice(0, 80),
    rateLimit: (p.rateLimit || '').trim().slice(0, 64),
    downloadUsed: Math.max(0, Math.round(Number(p.downloadUsed) || 0)),
    uploadUsed: Math.max(0, Math.round(Number(p.uploadUsed) || 0)),
    transferLimit: Math.max(0, Math.round(Number(p.transferLimit) || 0)),
    uptimeUsed: (p.uptimeUsed || '00:00:00').trim().slice(0, 64) || '00:00:00',
    status: p.status === 'expired' || p.status === 'disabled' ? p.status : 'active',
    online: Boolean(p.online),
    enabled: p.enabled !== false,
    customerPaused: p.status === 'disabled' ? Boolean(p.customerPaused) : false,
    lastSyncedAt: (p.lastSyncedAt || new Date().toISOString()).slice(0, 64),
    updatedAt: serverTimestamp(),
  };
}

export interface NetWatchContextValue {
  mode: 'unauthenticated' | 'demo' | 'firebase' | 'customer';
  authReady: boolean;
  user: UserProfile | null;
  isAdmin: boolean;
  userPermissions: StaffPermissions;
  allowedTabs: ActiveTab[];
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
  isDemoCustomer: boolean;
  customerRefreshOrder: {
    status: 'idle' | 'pending' | 'processing' | 'done' | 'failed';
    requestedAt?: string;
    completedAt?: string;
    note?: string;
  };
  customerControlOrder: {
    status: 'idle' | 'pending' | 'processing' | 'done' | 'failed';
    action?: PortalControlAction;
    requestedAt?: string;
    completedAt?: string;
    note?: string;
  };
  portalConfig: PortalConfig;
  portalPackages: PortalPackageOption[];
  publicPortalCatalog: PublicPortalCatalog;
  portalCatalogCloudSynced: boolean;
  portalCatalogLoading: boolean;
  portalCatalogError: string | null;
  portalProfiles: PortalProfile[];
  cloudPortalSyncedCount: number;
  lastCloudSyncError: string | null;

  // Cloud-synced Admin Vault (MikroTik & User Manager saved credentials, admin-only)
  adminVault: LocalAdminVault;
  adminVaultCloudLoaded: boolean;
  saveAdminVault: (
    next: LocalAdminVault
  ) => Promise<LocalAdminVault & { cloudSynced?: boolean; cloudError?: string }>;
  resetAdminVault: (clearCloud?: boolean) => Promise<void>;
  pushAllLocalToFirebase: () => Promise<{
    profilesSynced: number;
    vaultSynced: boolean;
    configSynced: boolean;
    cloudSynced: boolean;
    cloudError?: string;
  }>;

  loginWithEmail: (email: string, password: string, remember?: boolean) => Promise<void>;
  loginWithGoogle: () => Promise<void>;
  sendVerificationEmail: () => Promise<void>;
  loginAsCustomer: (
    identifier: string,
    password: string,
    remember?: boolean
  ) => Promise<PortalProfile>;
  updateCustomerLiveProfile: (patch: Partial<PortalProfile>) => void;
  requestCustomerRefresh: (opts?: { silent?: boolean }) => Promise<{
    source: 'mikrotik_lan' | 'firebase_order' | 'firebase_cache' | 'demo';
    message: string;
    updatedAt: string;
  }>;
  refreshPublicPortalCatalog: () => Promise<{
    ok: boolean;
    count: number;
    error?: string;
  }>;
  requestCustomerPackageToggle: (action: PortalControlAction) => Promise<{
    ok: boolean;
    source: 'firebase_order' | 'demo' | 'blocked' | 'error';
    message: string;
  }>;
  changeCustomerPortalPassword: (
    oldPassword: string,
    newPassword: string,
    confirmPassword: string
  ) => Promise<{
    ok: boolean;
    cloudSynced?: boolean;
    message: string;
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

  // Shared Admin Team & RBAC management
  inviteAdminEmail: (
    email: string,
    note?: string,
    options?: {
      role?: UserRole;
      collectorZone?: string;
      allowedTabs?: ActiveTab[];
      permissions?: Partial<StaffPermissions>;
    }
  ) => Promise<void>;
  revokeAdminInvite: (email: string) => Promise<void>;
  setTeamUserRole: (uid: string, role: UserRole, collectorZone?: string) => Promise<void>;
  updateTeamUserPermissions: (uid: string, input: StaffAccessUpdateInput) => Promise<void>;

  // Customer Portal admin operations
  savePortalConfig: (next: PortalConfig) => Promise<{ cloudSynced: boolean; cloudError?: string }>;
  savePortalPackages: (
    packages: PortalPackageOption[]
  ) => Promise<{ cloudSynced: boolean; cloudError?: string }>;
  syncCatalogFromMikrotikProfiles: (
    umProfiles: UserManProfile[]
  ) => Promise<{
    added: number;
    updated: number;
    total: number;
    cloudSynced: boolean;
    cloudError?: string;
  }>;
  savePortalProfile: (
    profile: PortalProfile,
    previousAccessKey?: string
  ) => Promise<{ cloudSynced: boolean; cloudError?: string }>;
  resetCustomerPortalPassword: (profile: PortalProfile) => Promise<{
    ok: boolean;
    resetPassword: string;
    cloudSynced: boolean;
    message: string;
    cloudError?: string;
  }>;
  syncPortalProfilesBatch: (
    profiles: PortalProfile[],
    options?: { deltaOnly?: boolean; silentAudit?: boolean }
  ) => Promise<{
    synced: number;
    added: number;
    updated: number;
    unchanged?: number;
    cleanedDuplicates: number;
    cloudSynced: boolean;
    cloudError?: string;
  }>;
  cleanupDuplicatePortalProfiles: () => Promise<{
    removed: number;
    cloudSynced: boolean;
    cloudError?: string;
  }>;
  deletePortalProfile: (accessKey: string) => Promise<void>;

  // Automatic Periodic Firebase Sync & Instant Customer Refresh Engine
  autoSyncPrefs: AutoSyncPreferences;
  autoSyncStatus: AutoSyncRuntimeStatus;
  autoSyncSupported: boolean;
  androidBackgroundEnabled: boolean;
  setAndroidBackgroundEnabled: (enabled: boolean) => void;
  updateAutoSyncPrefs: (patch: Partial<AutoSyncPreferences>) => AutoSyncPreferences;
  runAutoSyncNow: (opts?: { silent?: boolean }) => Promise<{
    ok: boolean;
    changed: number;
    total: number;
    unchanged: number;
    message: string;
  }>;

  // App Auto-Update & Version Gate Policy
  appUpdatePolicy: AppUpdatePolicy;
  saveAppUpdatePolicy: (
    next: AppUpdatePolicy
  ) => Promise<{ cloudSynced: boolean; cloudError?: string }>;
}

const NetWatchContext = createContext<NetWatchContextValue | null>(null);

const BOOTSTRAPPED_ADMIN_EMAIL = 'mohs76766@gmail.com';

export const NetWatchProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [mode, setMode] = useState<'unauthenticated' | 'demo' | 'firebase' | 'customer'>(
    'unauthenticated'
  );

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

  const [portalPackages, setPortalPackages] = useState<PortalPackageOption[]>(() => {
    if (mode === 'demo' || mode === 'customer') return DEFAULT_DEMO_PACKAGES;
    const saved = sanitizePortalPackages(readLocalJson<unknown>(LOCAL_PORTAL_CATALOG_KEY, []));
    return saved;
  });

  const [publicPortalCatalog, setPublicPortalCatalog] = useState<PublicPortalCatalog>(() => ({
    wispName: portalConfig.wispName,
    supportPhone: portalConfig.supportPhone || undefined,
    whatsappSupportPhone: portalConfig.whatsappSupportPhone || undefined,
    vodafoneCashNumber: portalConfig.vodafoneCashNumber || undefined,
    instapayHandle: portalConfig.instapayHandle || undefined,
    fawryCode: portalConfig.fawryCode || undefined,
    packages: portalPackages,
  }));
  const [portalCatalogCloudSynced, setPortalCatalogCloudSynced] = useState<boolean>(false);
  const [portalCatalogLoading, setPortalCatalogLoading] = useState<boolean>(false);
  const [portalCatalogError, setPortalCatalogError] = useState<string | null>(null);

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
  const [customerControlOrder, setCustomerControlOrder] = useState<{
    status: 'idle' | 'pending' | 'processing' | 'done' | 'failed';
    action?: PortalControlAction;
    requestedAt?: string;
    completedAt?: string;
    note?: string;
  }>({ status: 'idle' });
  const lastRefreshOrderMsRef = useRef<number>(0);
  const fulfillingOrdersRef = useRef<Set<string>>(new Set());
  const fulfillingControlsRef = useRef<Set<string>>(new Set());
  const refreshFailCountRef = useRef<number>(0);
  const refreshCooldownUntilRef = useRef<number>(0);
  const controlFailCountRef = useRef<number>(0);
  const controlCooldownUntilRef = useRef<number>(0);
  const agentHeartbeatRef = useRef<AgentHeartbeat | null>(agentHeartbeat);

  const [adminVault, setAdminVault] = useState<LocalAdminVault>(() => loadLocalAdminVault());
  const [adminVaultCloudLoaded, setAdminVaultCloudLoaded] = useState<boolean>(mode === 'demo');
  const [cloudPortalSyncedCount, setCloudPortalSyncedCount] = useState<number>(0);
  const [lastCloudSyncError, setLastCloudSyncError] = useState<string | null>(null);
  const autoSeededVaultRef = useRef(false);
  const autoSeededConfigRef = useRef(false);
  const autoSeededProfilesRef = useRef(false);

  // Automatic periodic MikroTik -> Firebase delta sync & instant customer refresh state
  const [autoSyncPrefs, setAutoSyncPrefs] = useState<AutoSyncPreferences>(() =>
    loadAutoSyncPreferences()
  );
  const [autoSyncStatus, setAutoSyncStatus] = useState<AutoSyncRuntimeStatus>(
    INITIAL_AUTO_SYNC_STATUS
  );
  const autoSyncSupported = useMemo(() => {
    const isDesktop = typeof window !== 'undefined' && Boolean(window.mossadDesktop?.isDesktop);
    const hostname = typeof window !== 'undefined' ? window.location.hostname : '';
    return canDeviceAutoSyncMikrotik({
      isNativeAndroid: isNativeAndroidNetworkAvailable(),
      isWindowsDesktop: isDesktop,
      hostname,
    });
  }, []);
  const adminVaultRef = useRef<LocalAdminVault>(adminVault);
  const portalConfigRef = useRef<PortalConfig>(portalConfig);
  const portalPackagesRef = useRef<PortalPackageOption[]>(portalPackages);
  const portalCatalogCloudSyncedRef = useRef<boolean>(portalCatalogCloudSynced);
  const portalProfilesRef = useRef<PortalProfile[]>(portalProfiles);
  const autoSeededCatalogRef = useRef<boolean>(false);
  const autoSyncPrefsRef = useRef<AutoSyncPreferences>(autoSyncPrefs);
  const autoSyncInFlightRef = useRef<boolean>(false);
  const autoSyncFailuresRef = useRef<number>(0);
  const initialAutoSyncRanRef = useRef<boolean>(false);
  const lastAutoSyncAtRef = useRef<string | null>(null);
  const explicitLogoutRef = useRef<boolean>(false);
  const autoReloginAttemptedRef = useRef<boolean>(false);
  const loginAsCustomerRef = useRef<
    ((identifier: string, password: string, remember?: boolean) => Promise<PortalProfile>) | null
  >(null);

  const [androidBackgroundEnabled, setAndroidBackgroundEnabledState] = useState<boolean>(() => {
    const saved = readLocalJson<boolean | null>(LOCAL_ANDROID_BG_ENABLED_KEY, null);
    return typeof saved === 'boolean' ? saved : true;
  });
  const setAndroidBackgroundEnabled = useCallback((enabled: boolean) => {
    setAndroidBackgroundEnabledState(enabled);
    writeLocalJson(LOCAL_ANDROID_BG_ENABLED_KEY, enabled);
    if (!enabled) {
      void nativeStopBackgroundService();
    }
  }, []);

  useEffect(() => {
    adminVaultRef.current = adminVault;
  }, [adminVault]);
  useEffect(() => {
    portalConfigRef.current = portalConfig;
  }, [portalConfig]);
  useEffect(() => {
    portalPackagesRef.current = portalPackages;
  }, [portalPackages]);
  useEffect(() => {
    portalCatalogCloudSyncedRef.current = portalCatalogCloudSynced;
  }, [portalCatalogCloudSynced]);
  useEffect(() => {
    portalProfilesRef.current = portalProfiles;
  }, [portalProfiles]);
  useEffect(() => {
    autoSyncPrefsRef.current = autoSyncPrefs;
  }, [autoSyncPrefs]);
  useEffect(() => {
    agentHeartbeatRef.current = agentHeartbeat;
  }, [agentHeartbeat]);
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

  const resolveAuthenticatedUser = useCallback(async (nextUser: FirebaseUser) => {
    setFbUser(nextUser);
    const lowerEmail = (nextUser.email || '').trim().toLowerCase();
    const isEmailVerified = Boolean(nextUser.emailVerified);
    const isBootEmail = lowerEmail === BOOTSTRAPPED_ADMIN_EMAIL;

    // Primary owner account opens immediately without blocking on Firestore getDoc
    if (isBootEmail) {
      setAuthError(null);
      setUserProfile((prev) => ({
        uid: nextUser.uid,
        email: nextUser.email || BOOTSTRAPPED_ADMIN_EMAIL,
        displayName:
          prev?.uid === nextUser.uid && prev.displayName
            ? prev.displayName
            : nextUser.displayName || 'مدير الشبكة',
        role: 'admin',
      }));
      setMode('firebase');
      // Sync/promote users/{uid} in background (non-blocking)
      void (async () => {
        try {
          const userRef = doc(db, 'users', nextUser.uid);
          const snap = await getDoc(userRef);
          if (snap.exists()) {
            const data = snap.data();
            if (data.displayName) {
              setUserProfile((prev) =>
                prev && prev.uid === nextUser.uid
                  ? { ...prev, displayName: String(data.displayName) }
                  : prev
              );
            }
            if (data.role !== 'admin') {
              await updateDoc(userRef, { role: 'admin' }).catch(() => undefined);
            }
          } else {
            await setDoc(userRef, {
              uid: nextUser.uid,
              email: nextUser.email || BOOTSTRAPPED_ADMIN_EMAIL,
              displayName: nextUser.displayName || 'مدير الشبكة',
              role: 'admin',
              createdAt: serverTimestamp(),
            }).catch(() => undefined);
          }
        } catch {
          // Non-fatal background sync
        }
      })();
      return;
    }

    let inviteData: Record<string, unknown> | null = null;
    if (isEmailVerified && lowerEmail) {
      try {
        const invSnap = await getDoc(doc(db, 'adminInvites', lowerEmail));
        if (invSnap.exists()) {
          inviteData = invSnap.data() as Record<string, unknown>;
        }
      } catch {
        inviteData = null;
      }
    }
    const invitedRole: UserRole | null = inviteData
      ? normalizeUserRole(inviteData.role ?? 'admin')
      : null;
    const invitedZone =
      inviteData && typeof inviteData.collectorZone === 'string' && inviteData.collectorZone.trim()
        ? inviteData.collectorZone.trim().slice(0, 80)
        : undefined;
    const invitedTabs = inviteData ? sanitizeAllowedTabs(inviteData.allowedTabs) : undefined;
    const invitedPerms =
      inviteData && invitedRole && inviteData.permissions
        ? sanitizeStaffPermissions(inviteData.permissions, invitedRole)
        : undefined;

    try {
      const userRef = doc(db, 'users', nextUser.uid);
      const snap = await getDoc(userRef);
      if (snap.exists()) {
        const data = snap.data();
        const storedRole = normalizeUserRole(data.role);
        const isDisabled = data.disabled === true;
        const resolvedRole: UserRole =
          storedRole === 'pending' && invitedRole && invitedRole !== 'pending'
            ? invitedRole
            : (storedRole === 'admin' || storedRole === 'technician' || storedRole === 'collector') &&
                !isEmailVerified
              ? 'pending'
              : storedRole;
        const resolvedZone = data.collectorZone
          ? String(data.collectorZone)
          : invitedZone;
        const resolvedTabs =
          sanitizeAllowedTabs(data.allowedTabs) ?? invitedTabs;
        const resolvedPerms = data.permissions
          ? sanitizeStaffPermissions(data.permissions, resolvedRole)
          : invitedPerms;

        if (storedRole === 'pending' && invitedRole && invitedRole !== 'pending') {
          try {
            const upgradePatch: Record<string, unknown> = { role: invitedRole };
            if (invitedZone) upgradePatch.collectorZone = invitedZone;
            if (invitedTabs) upgradePatch.allowedTabs = invitedTabs;
            if (invitedPerms) upgradePatch.permissions = invitedPerms;
            await updateDoc(userRef, upgradePatch);
          } catch {
            // Non-fatal
          }
        }

        const hydratedProfile: UserProfile = {
          uid: nextUser.uid,
          email: data.email || nextUser.email || '',
          displayName: data.displayName || nextUser.displayName || '',
          role: resolvedRole,
          disabled: isDisabled,
          ...(resolvedZone ? { collectorZone: resolvedZone } : {}),
          ...(resolvedTabs ? { allowedTabs: resolvedTabs } : {}),
          ...(resolvedPerms ? { permissions: resolvedPerms } : {}),
        };

        if (isDisabled) {
          setUserProfile(hydratedProfile);
          setAuthError('تم إيقاف حسابك مؤقتاً من قِبل مدير الشبكة. تواصل مع الإدارة لإعادة التفعيل.');
          setMode('unauthenticated');
        } else if (resolvedRole === 'pending') {
          setUserProfile(hydratedProfile);
          setAuthError(
            !isEmailVerified &&
              (data.role === 'admin' || data.role === 'technician' || data.role === 'collector')
              ? 'يرجى تفعيل بريدك الإلكتروني أولاً لتفعيل صلاحيات الحساب.'
              : 'حسابك بانتظار موافقة مدير الشبكة وتحديد صلاحياتك. تواصل مع الإدارة لتفعيل الحساب.'
          );
          setMode('unauthenticated');
        } else {
          setAuthError(null);
          setUserProfile(hydratedProfile);
          setMode('firebase');
        }
      } else {
        const resolvedRole: UserRole =
          invitedRole && invitedRole !== 'pending' ? invitedRole : 'pending';
        const profilePayload: Record<string, unknown> = {
          uid: nextUser.uid,
          email: nextUser.email || 'user@netwatch.local',
          displayName: nextUser.displayName || (nextUser.email?.split('@')[0] ?? 'مستخدم'),
          role: resolvedRole,
          disabled: false,
          createdAt: serverTimestamp(),
        };
        if (invitedZone) profilePayload.collectorZone = invitedZone;
        if (invitedTabs) profilePayload.allowedTabs = invitedTabs;
        if (invitedPerms) profilePayload.permissions = invitedPerms;
        try {
          await setDoc(userRef, profilePayload);
        } catch (writeErr) {
          console.warn('Could not initialize user doc:', writeErr);
        }
        setUserProfile({
          uid: nextUser.uid,
          email: String(profilePayload.email),
          displayName: String(profilePayload.displayName),
          role: resolvedRole,
          disabled: false,
          ...(invitedZone ? { collectorZone: invitedZone } : {}),
          ...(invitedTabs ? { allowedTabs: invitedTabs } : {}),
          ...(invitedPerms ? { permissions: invitedPerms } : {}),
        });
        if (resolvedRole === 'pending') {
          setAuthError('تم تسجيل حسابك بنجاح وهو بانتظار موافقة مدير الشبكة لتفعيل الصلاحيات.');
          setMode('unauthenticated');
        } else {
          setAuthError(null);
          setMode('firebase');
        }
      }
    } catch (err) {
      console.error('Failed loading user profile:', err);
      if (invitedRole && invitedRole !== 'pending') {
        setUserProfile({
          uid: nextUser.uid,
          email: nextUser.email || '',
          displayName: nextUser.displayName || 'عضو الإدارة',
          role: invitedRole,
          ...(invitedZone ? { collectorZone: invitedZone } : {}),
          ...(invitedTabs ? { allowedTabs: invitedTabs } : {}),
          ...(invitedPerms ? { permissions: invitedPerms } : {}),
        });
        setMode('firebase');
      } else {
        setAuthError('تعذر قراءة صلاحيات الحساب من Firestore. تأكد من تفعيل البريد وموافقة الإدارة.');
      }
    }
  }, []);

  // Firebase Auth listener
  useEffect(() => {
    const unsub = onAuthStateChanged(auth, async (nextUser) => {
      if (nextUser) {
        await resolveAuthenticatedUser(nextUser);
      } else {
        setFbUser(null);
        setAdminVaultCloudLoaded(false);
        autoSeededVaultRef.current = false;
        autoSeededConfigRef.current = false;
        autoSeededProfilesRef.current = false;

        // Attempt silent automatic re-login ONCE on startup using saved device credentials
        // (survives PC reboots via Windows DPAPI and phone restarts via Android SharedPreferences)
        if (!explicitLogoutRef.current && !autoReloginAttemptedRef.current) {
          autoReloginAttemptedRef.current = true;
          try {
            const saved = await loadSavedAuth();
            const preferAdmin =
              saved.admin.autoLogin &&
              saved.admin.email &&
              saved.admin.password &&
              (saved.lastTab === 'admin' || !saved.customer.autoLogin);

            if (preferAdmin) {
              try {
                await signInWithEmailAndPassword(auth, saved.admin.email, saved.admin.password);
                // onAuthStateChanged will immediately fire again with the signed-in user
                return;
              } catch {
                // Silent fallback to login screen if credentials changed or network offline
              }
            } else if (
              saved.customer.autoLogin &&
              saved.customer.identifier &&
              saved.customer.password &&
              loginAsCustomerRef.current
            ) {
              try {
                await loginAsCustomerRef.current(
                  saved.customer.identifier,
                  saved.customer.password,
                  true
                );
                setAuthReady(true);
                return;
              } catch {
                // Silent fallback to login screen
              }
            }
          } catch {
            // Ignore saved-auth load errors
          }
        }

        setMode((prev) => (prev === 'demo' || prev === 'customer' ? prev : 'unauthenticated'));
      }
      setAuthReady(true);
    });
    return unsub;
  }, [resolveAuthenticatedUser]);

  const isAdmin = userProfile?.role === 'admin';
  const emailVerified =
    mode === 'demo'
      ? true
      : Boolean(fbUser?.emailVerified) ||
        (fbUser?.email || '').trim().toLowerCase() === BOOTSTRAPPED_ADMIN_EMAIL;

  // Real-time user role & admin invite listener so promoting an account unlocks Admin pages immediately
  useEffect(() => {
    if (mode !== 'firebase' || !authReady || !fbUser) return;
    const unsubs: Array<() => void> = [];
    const lowerEmail = (fbUser.email || '').trim().toLowerCase();
    const isBootEmail = lowerEmail === BOOTSTRAPPED_ADMIN_EMAIL;

    unsubs.push(
      onSnapshot(
        doc(db, 'users', fbUser.uid),
        (snap) => {
          if (!snap.exists()) return;
          const d = snap.data();
          const nextRole: UserRole = isBootEmail ? 'admin' : normalizeUserRole(d.role);
          const nextZone = d.collectorZone ? String(d.collectorZone) : undefined;
          const nextTabs = sanitizeAllowedTabs(d.allowedTabs);
          const nextPerms = d.permissions
            ? sanitizeStaffPermissions(d.permissions, nextRole)
            : undefined;
          const nextDisabled = isBootEmail ? false : d.disabled === true;
          if (nextDisabled) {
            setAuthError('تم إيقاف حسابك مؤقتاً من قِبل مدير الشبكة. تواصل مع الإدارة لإعادة التفعيل.');
          }
          setUserProfile({
            uid: fbUser.uid,
            email: String(d.email || fbUser.email || ''),
            displayName: String(d.displayName || fbUser.displayName || ''),
            role: nextRole,
            disabled: nextDisabled,
            ...(nextZone ? { collectorZone: nextZone } : {}),
            ...(nextTabs ? { allowedTabs: nextTabs } : {}),
            ...(nextPerms ? { permissions: nextPerms } : {}),
          });
        },
        () => {
          // Ignore transient offline listener warnings
        }
      )
    );

    if (!isBootEmail && lowerEmail) {
      unsubs.push(
        onSnapshot(
          doc(db, 'adminInvites', lowerEmail),
          (snap) => {
            if (!snap.exists()) return;
            const inv = snap.data() as Record<string, unknown>;
            const invRole = normalizeUserRole(inv.role ?? 'admin');
            const invZone =
              typeof inv.collectorZone === 'string' && inv.collectorZone.trim()
                ? inv.collectorZone.trim().slice(0, 80)
                : undefined;
            const invTabs = sanitizeAllowedTabs(inv.allowedTabs);
            const invPerms = inv.permissions
              ? sanitizeStaffPermissions(inv.permissions, invRole)
              : undefined;
            if (invRole === 'admin') {
              setUserProfile((prev) =>
                prev && prev.role === 'pending'
                  ? {
                      ...prev,
                      role: invRole,
                      ...(invZone ? { collectorZone: invZone } : {}),
                      ...(invTabs ? { allowedTabs: invTabs } : {}),
                      ...(invPerms ? { permissions: invPerms } : {}),
                    }
                  : prev
              );
            }
          },
          () => {
            // Ignore when invite doc does not exist
          }
        )
      );
    }

    return () => {
      unsubs.forEach((u) => u());
    };
  }, [mode, authReady, fbUser]);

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
              ...(typeof data.lat === 'number' && Number.isFinite(data.lat) ? { lat: data.lat } : {}),
              ...(typeof data.lng === 'number' && Number.isFinite(data.lng) ? { lng: data.lng } : {}),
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

    // 11. Admin Cloud Vault, Portal Config & Customer Portal Profiles (Admin only)
    if (isAdmin) {
      // 11a. Strictly Admin-Only Cloud Vault (/adminVault/main) — syncs MikroTik & User Manager settings across reinstalls & phones
      unsubs.push(
        onSnapshot(
          doc(db, 'adminVault', 'main'),
          (snap) => {
            if (snap.exists()) {
              const d = snap.data() as Record<string, unknown>;
              const hydrated = hydrateAdminVaultFromCloud(
                d,
                d.updatedAt ? toIso(d.updatedAt) : undefined
              );
              const cached = saveLocalAdminVault(hydrated);
              setAdminVault(cached);
              setLastCloudSyncError(null);
            } else {
              // If cloud vault doesn't exist yet but this phone has saved local credentials, upload them automatically!
              const localVault = loadLocalAdminVault();
              if (isAdminVaultConfigured(localVault) && !autoSeededVaultRef.current) {
                autoSeededVaultRef.current = true;
                const actor = fbUser.email || userProfile?.email || 'admin';
                void setDoc(
                  doc(db, 'adminVault', 'main'),
                  sanitizeAdminVaultForCloud(localVault, actor, serverTimestamp())
                ).catch((err) => {
                  console.warn('Auto-seed adminVault/main warning:', err);
                });
              }
            }
            setAdminVaultCloudLoaded(true);
          },
          (error) => {
            console.warn('adminVault/main subscription warning:', error);
            setAdminVaultCloudLoaded(true);
          }
        )
      );

      // 11b. Portal Config (/portalConfig/main)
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
                ...(d.vodafoneCashNumber ? { vodafoneCashNumber: String(d.vodafoneCashNumber) } : {}),
                ...(d.instapayHandle ? { instapayHandle: String(d.instapayHandle) } : {}),
                ...(d.fawryCode ? { fawryCode: String(d.fawryCode) } : {}),
                ...(d.whatsappSupportPhone ? { whatsappSupportPhone: String(d.whatsappSupportPhone) } : {}),
                updatedAt: d.updatedAt ? toIso(d.updatedAt) : undefined,
              };
              setPortalConfig(merged);
              writeLocalJson(LOCAL_PORTAL_CONFIG_KEY, merged);

              // Auto-prefill network addresses if vault isn't configured yet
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
            } else if (!autoSeededConfigRef.current) {
              const localCfg = readLocalJson<Partial<PortalConfig> | null>(LOCAL_PORTAL_CONFIG_KEY, null);
              if (localCfg && (localCfg.routerHost || localCfg.customerPortalUrl || localCfg.wispName)) {
                autoSeededConfigRef.current = true;
                const cleanCfg: PortalConfig = { ...DEFAULT_PORTAL_CONFIG, ...localCfg };
                void setDoc(doc(db, 'portalConfig', 'main'), {
                  wispName: cleanCfg.wispName.trim().slice(0, 80) || DEFAULT_PORTAL_CONFIG.wispName,
                  supportPhone: (cleanCfg.supportPhone || '').trim().slice(0, 32),
                  customerPortalUrl: sanitizePortalUrl(cleanCfg.customerPortalUrl),
                  routerHost: (cleanCfg.routerHost || '').trim().slice(0, 120) || DEFAULT_PORTAL_CONFIG.routerHost,
                  routerApiPort: Math.min(65535, Math.max(1, Number(cleanCfg.routerApiPort) || 8728)),
                  usermanUrl: sanitizePortalUrl(cleanCfg.usermanUrl),
                  defaultPasswordMode: cleanCfg.defaultPasswordMode || 'fixed',
                  defaultFixedPassword:
                    (cleanCfg.defaultFixedPassword || '0000').trim().slice(0, 32) || '0000',
                  ...(cleanCfg.vodafoneCashNumber ? { vodafoneCashNumber: cleanCfg.vodafoneCashNumber.trim().slice(0, 32) } : {}),
                  ...(cleanCfg.instapayHandle ? { instapayHandle: cleanCfg.instapayHandle.trim().slice(0, 80) } : {}),
                  ...(cleanCfg.fawryCode ? { fawryCode: cleanCfg.fawryCode.trim().slice(0, 40) } : {}),
                  ...(cleanCfg.whatsappSupportPhone ? { whatsappSupportPhone: cleanCfg.whatsappSupportPhone.trim().slice(0, 32) } : {}),
                  updatedAt: serverTimestamp(),
                }).catch((err) => {
                  console.warn('Auto-seed portalConfig/main warning:', err);
                });
              }
            }
          },
          (error) => console.warn('portalConfig/main warning (using local config):', error)
        )
      );

      // 11b-2. Public Portal Package Catalog (/portalCatalog/main)
      unsubs.push(
        onSnapshot(
          doc(db, 'portalCatalog', 'main'),
          (snap) => {
            if (snap.exists()) {
              const d = snap.data() as Record<string, unknown>;
              const pkgs = sanitizePortalPackages(d.packages);
              setPortalPackages(pkgs);
              setPortalCatalogCloudSynced(true);
              portalCatalogCloudSyncedRef.current = true;
              writeLocalJson(LOCAL_PORTAL_CATALOG_KEY, pkgs);
              setPublicPortalCatalog({
                wispName: String(d.wispName ?? portalConfigRef.current.wispName),
                supportPhone: d.supportPhone ? String(d.supportPhone) : undefined,
                whatsappSupportPhone: d.whatsappSupportPhone
                  ? String(d.whatsappSupportPhone)
                  : undefined,
                vodafoneCashNumber: d.vodafoneCashNumber
                  ? String(d.vodafoneCashNumber)
                  : undefined,
                instapayHandle: d.instapayHandle ? String(d.instapayHandle) : undefined,
                fawryCode: d.fawryCode ? String(d.fawryCode) : undefined,
                packages: pkgs,
                updatedAt: d.updatedAt ? toIso(d.updatedAt) : undefined,
              });
            } else {
              setPortalCatalogCloudSynced(false);
              portalCatalogCloudSyncedRef.current = false;
              if (!autoSeededCatalogRef.current) {
                autoSeededCatalogRef.current = true;
                const localPkgs = sanitizePortalPackages(
                  readLocalJson<unknown>(LOCAL_PORTAL_CATALOG_KEY, [])
                );
                const { firestoreData } = buildPublicPortalCatalogPayload(
                  portalConfigRef.current,
                  localPkgs,
                  serverTimestamp()
                );
                void setDoc(doc(db, 'portalCatalog', 'main'), firestoreData)
                  .then(() => {
                    setPortalCatalogCloudSynced(true);
                    portalCatalogCloudSyncedRef.current = true;
                  })
                  .catch((seedErr) => console.warn('portalCatalog/main auto-seed warning:', seedErr));
              }
            }
          },
          (error) => {
            setPortalCatalogCloudSynced(false);
            portalCatalogCloudSyncedRef.current = false;
            console.warn('portalCatalog/main warning:', error);
          }
        )
      );

      // 11c. Customer Portal Profiles (/portalProfiles)
      unsubs.push(
        onSnapshot(
          query(collection(db, 'portalProfiles'), limit(1500)),
          (snap) => {
            const allCloudProfiles = snap.docs.map((d) =>
              mapPortalProfileDoc(d.id, d.data() as Record<string, unknown>)
            );
            // Hide superseded password-migration tombstones from the admin list
            const cloudProfiles = allCloudProfiles.filter((p) => !p.migratedToKey);
            setCloudPortalSyncedCount(cloudProfiles.length);

            // If cloud is initially empty (e.g. upgrading from old local-only build) and this phone
            // has real local subscribers, migrate them automatically to Firebase instead of wiping them!
            const localCached = readLocalJson<PortalProfile[]>(LOCAL_PORTAL_PROFILES_KEY, []);
            if (
              shouldAutoSeedEmptyCloud(
                cloudProfiles.length,
                localCached.length,
                autoSeededProfilesRef.current
              )
            ) {
              autoSeededProfilesRef.current = true;
              const deduped = findDuplicatePortalProfiles(localCached).unique;
              const validPayloads = deduped
                .map((p) => sanitizePortalProfileForCloud(p, portalConfig, serverTimestamp()))
                .filter((x): x is NonNullable<typeof x> => x !== null);
              if (validPayloads.length > 0) {
                setPortalProfiles(validPayloads.map((v) => v.profile));
                void (async () => {
                  try {
                    for (let i = 0; i < validPayloads.length; i += 350) {
                      const chunk = validPayloads.slice(i, i + 350);
                      const batch = writeBatch(db);
                      for (const item of chunk) {
                        batch.set(
                          doc(db, 'portalProfiles', item.profile.accessKey),
                          item.firestoreData
                        );
                      }
                      await batch.commit();
                    }
                    setLastCloudSyncError(null);
                  } catch (err) {
                    console.error('Auto-seed portalProfiles failed:', err);
                    setLastCloudSyncError(formatCloudSyncError(err));
                  }
                })();
                return;
              }
            }

            // Firestore is the single authoritative source of truth across all admin devices & accounts
            setPortalProfiles(cloudProfiles);
            writeLocalJson(LOCAL_PORTAL_PROFILES_KEY, cloudProfiles);
            setLastCloudSyncError(null);
          },
          (error) => {
            console.warn('portalProfiles warning (using local profiles):', error);
            setLastCloudSyncError(formatCloudSyncError(error));
          }
        )
      );

      // 12. Shared Admin Team roster & invites
      unsubs.push(
        onSnapshot(
          query(collection(db, 'users'), limit(100)),
          (snap) => {
            const list: UserProfile[] = snap.docs.map((d) => {
              const data = d.data();
              const role = normalizeUserRole(data.role);
              const allowedTabs = sanitizeAllowedTabs(data.allowedTabs);
              const permissions = data.permissions
                ? sanitizeStaffPermissions(data.permissions, role)
                : undefined;
              return {
                uid: d.id,
                email: String(data.email ?? ''),
                displayName: data.displayName ? String(data.displayName) : undefined,
                role,
                disabled: data.disabled === true,
                ...(data.collectorZone ? { collectorZone: String(data.collectorZone) } : {}),
                ...(allowedTabs ? { allowedTabs } : {}),
                ...(permissions ? { permissions } : {}),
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
              const role = data.role ? normalizeUserRole(data.role) : 'admin';
              const allowedTabs = sanitizeAllowedTabs(data.allowedTabs);
              const permissions = data.permissions
                ? sanitizeStaffPermissions(data.permissions, role)
                : undefined;
              return {
                email: String(data.email ?? d.id),
                invitedBy: String(data.invitedBy ?? ''),
                role,
                ...(data.collectorZone ? { collectorZone: String(data.collectorZone) } : {}),
                ...(allowedTabs ? { allowedTabs } : {}),
                ...(permissions ? { permissions } : {}),
                note: data.note ? String(data.note) : undefined,
                createdAt: data.createdAt ? toIso(data.createdAt) : undefined,
              };
            });
            setAdminInvites(list);
          },
          (error) => console.warn('adminInvites subscription warning:', error)
        )
      );
      // Auto-fulfill pending customer refresh orders from BOTH Windows PC EXE AND Admin Android Phone
      unsubs.push(
        onSnapshot(
          query(
            collection(db, 'portalRefreshRequests'),
            where('status', 'in', ['pending', 'processing']),
            limit(20)
          ),
          (snap) => {
            if (snap.empty) return;
            if (!autoSyncPrefsRef.current.instantRefreshEnabled) return;
            if (!autoSyncSupported) return;
            const currentVault = isAdminVaultConfigured(adminVaultRef.current)
              ? adminVaultRef.current
              : loadLocalAdminVault();
            if (!isAdminVaultConfigured(currentVault)) return;

            const nowMs = Date.now();
            if (isWithinUnreachableBackoff(refreshCooldownUntilRef.current, nowMs)) return;

            const claimableDocs = snap.docs.filter((d) => {
              if (fulfillingOrdersRef.current.has(d.id)) return false;
              const data = d.data();
              const status = String(data.status || '');
              const reqTs = data.requestedAt;
              let reqMs: number | null = null;
              if (reqTs instanceof Timestamp) reqMs = reqTs.toMillis();
              else if (typeof reqTs === 'string') {
                const parsed = Date.parse(reqTs);
                if (Number.isFinite(parsed)) reqMs = parsed;
              }
              return shouldClaimRefreshRequest(status, reqMs, nowMs);
            });
            if (claimableDocs.length === 0) return;

            for (const d of claimableDocs) fulfillingOrdersRef.current.add(d.id);

            void (async () => {
              const claimedIds: string[] = [];
              try {
                // Claim orders immediately as 'processing' to prevent duplicate MikroTik pulls across PC + Phone
                for (const reqDoc of claimableDocs) {
                  try {
                    await updateDoc(doc(db, 'portalRefreshRequests', reqDoc.id), {
                      status: 'processing',
                      completedAt: deleteField(),
                      note: 'جاري سحب القراءة الحية من الميكروتيك...',
                    });
                    claimedIds.push(reqDoc.id);
                  } catch (claimErr) {
                    console.warn('portalRefreshRequests claim failed:', reqDoc.id, claimErr);
                  }
                }
                if (claimedIds.length === 0) return;

                const pullRes = await pullUserManagerSnapshot(
                  currentVault,
                  portalConfigRef.current,
                  { timeoutMs: 12_000 }
                );
                if (!pullRes.ok || !pullRes.snapshot) {
                  // Router temporarily unreachable from this device (e.g., admin phone left office Wi-Fi):
                  // back off exponentially BEFORE releasing back to 'pending' so onSnapshot does not loop writes.
                  refreshFailCountRef.current += 1;
                  refreshCooldownUntilRef.current =
                    Date.now() + computeUnreachableBackoffMs(refreshFailCountRef.current);
                  for (const id of claimedIds) {
                    await updateDoc(doc(db, 'portalRefreshRequests', id), {
                      status: 'pending',
                      completedAt: deleteField(),
                      note: 'بانتظار جهاز إدارة متصل بشبكة الميكروتيك...',
                    }).catch(() => undefined);
                  }
                  return;
                }

                refreshFailCountRef.current = 0;
                refreshCooldownUntilRef.current = 0;

                const nowIso = new Date().toISOString();
                let fulfilledCount = 0;

                for (const reqDoc of claimableDocs) {
                  if (!claimedIds.includes(reqDoc.id)) continue;
                  const reqData = reqDoc.data();
                  const targetKey = reqDoc.id;
                  const targetUmUser = String(reqData.umUsername || '');
                  const matchedUser = pullRes.snapshot.users.find(
                    (u) => u.name.toLowerCase() === targetUmUser.toLowerCase()
                  );
                  if (matchedUser) {
                    const existingSnap = await getDoc(doc(db, 'portalProfiles', targetKey));
                    const existingProfile = existingSnap.exists()
                      ? mapPortalProfileDoc(existingSnap.id, existingSnap.data() as Record<string, unknown>)
                      : null;
                    const rebuilt = buildPortalProfileFromUserMan(
                      matchedUser,
                      pullRes.snapshot,
                      portalConfigRef.current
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
                      customerPaused:
                        rebuilt.status === 'disabled' && Boolean(existingProfile?.customerPaused),
                      endTime:
                        rebuilt.endTime ||
                        (existingProfile &&
                        (!rebuilt.profile ||
                          !existingProfile.profile ||
                          rebuilt.profile.trim().toLowerCase() ===
                            existingProfile.profile.trim().toLowerCase())
                          ? existingProfile.endTime
                          : ''),
                      lastSyncedAt: nowIso,
                    };
                    const cleanPayload = sanitizePortalProfileForCloud(
                      mergedProfile,
                      portalConfigRef.current,
                      serverTimestamp()
                    );
                    if (cleanPayload) {
                      await setDoc(doc(db, 'portalProfiles', targetKey), cleanPayload.firestoreData);
                    }
                    await updateDoc(doc(db, 'portalRefreshRequests', targetKey), {
                      status: 'done',
                      completedAt: serverTimestamp(),
                      note: 'تم التحديث اللحظي مباشرة من الميكروتيك',
                    });
                    fulfilledCount += 1;
                  } else {
                    await updateDoc(doc(db, 'portalRefreshRequests', targetKey), {
                      status: 'failed',
                      completedAt: serverTimestamp(),
                      note: 'لم يُعثر على حساب المشترك داخل اليوزر مانجر',
                    });
                  }
                }

                if (fulfilledCount > 0) {
                  setAutoSyncStatus((prev) => ({
                    ...prev,
                    instantRepliesCount: prev.instantRepliesCount + fulfilledCount,
                  }));
                }
              } catch (fulfillErr) {
                console.warn('portalRefreshRequests fulfill error:', fulfillErr);
                refreshFailCountRef.current += 1;
                refreshCooldownUntilRef.current =
                  Date.now() + computeUnreachableBackoffMs(refreshFailCountRef.current);
                // Non-fatal: release claims quietly so another device can pick them up
                for (const id of claimedIds) {
                  await updateDoc(doc(db, 'portalRefreshRequests', id), {
                    status: 'pending',
                    completedAt: deleteField(),
                  }).catch(() => undefined);
                }
              } finally {
                for (const d of claimableDocs) fulfillingOrdersRef.current.delete(d.id);
              }
            })();
          },
          (error) => console.warn('portalRefreshRequests listener warning:', error)
        )
      );

      // 11e. Customer Self-Service Package Pause / Resume Orders (/portalControlRequests)
      unsubs.push(
        onSnapshot(
          query(
            collection(db, 'portalControlRequests'),
            where('status', 'in', ['pending', 'processing']),
            limit(20)
          ),
          (snap) => {
            if (snap.empty) return;
            if (!autoSyncSupported) return;
            const currentVault = isAdminVaultConfigured(adminVaultRef.current)
              ? adminVaultRef.current
              : loadLocalAdminVault();
            if (!isAdminVaultConfigured(currentVault)) return;

            const nowMs = Date.now();
            if (isWithinUnreachableBackoff(controlCooldownUntilRef.current, nowMs)) return;

            const hb = agentHeartbeatRef.current;
            const hasLiveOpenWrtServer =
              Boolean(hb?.lastHeartbeat) && nowMs - Date.parse(hb!.lastHeartbeat) < 90_000;

            const claimableDocs = snap.docs.filter((d) => {
              if (fulfillingControlsRef.current.has(d.id)) return false;
              const data = d.data();
              const status = String(data.status || '');
              const reqTs = data.requestedAt;
              let reqMs: number | null = null;
              if (reqTs instanceof Timestamp) reqMs = reqTs.toMillis();
              else if (typeof reqTs === 'string') {
                const parsed = Date.parse(reqTs);
                if (Number.isFinite(parsed)) reqMs = parsed;
              }
              // Give the 24/7 OpenWrt LAN agent 10s priority so an admin phone on 4G doesn't contend with it
              if (hasLiveOpenWrtServer && status === 'pending' && reqMs !== null && nowMs - reqMs < 10_000) {
                return false;
              }
              return shouldClaimRefreshRequest(status, reqMs, nowMs);
            });
            if (claimableDocs.length === 0) return;

            for (const d of claimableDocs) fulfillingControlsRef.current.add(d.id);

            void (async () => {
              const claimedIds: string[] = [];
              try {
                for (const reqDoc of claimableDocs) {
                  try {
                    await updateDoc(doc(db, 'portalControlRequests', reqDoc.id), {
                      status: 'processing',
                      completedAt: deleteField(),
                      note: 'جاري تنفيذ طلبك مباشرة على الميكروتيك...',
                    });
                    claimedIds.push(reqDoc.id);
                  } catch {
                    // Already claimed by OpenWrt 24/7 server or another admin device
                  }
                }
                if (claimedIds.length === 0) return;

                const nowIso = new Date().toISOString();
                for (const reqDoc of claimableDocs) {
                  if (!claimedIds.includes(reqDoc.id)) continue;
                  const targetKey = reqDoc.id;
                  const reqData = reqDoc.data();
                  const actionRaw = String(reqData.action || '');
                  const action: PortalControlAction | null =
                    actionRaw === 'pause' || actionRaw === 'resume' ? actionRaw : null;
                  if (!action) {
                    await updateDoc(doc(db, 'portalControlRequests', targetKey), {
                      status: 'failed',
                      completedAt: serverTimestamp(),
                      note: 'طلب تحكم غير صالح.',
                    }).catch(() => undefined);
                    continue;
                  }

                  const existingSnap = await getDoc(doc(db, 'portalProfiles', targetKey));
                  if (!existingSnap.exists()) {
                    await updateDoc(doc(db, 'portalControlRequests', targetKey), {
                      status: 'failed',
                      completedAt: serverTimestamp(),
                      note: 'لم يُعثر على ملف المشترك.',
                    });
                    continue;
                  }
                  const existingProfile = mapPortalProfileDoc(
                    existingSnap.id,
                    existingSnap.data() as Record<string, unknown>
                  );
                  if (action === 'resume' && !existingProfile.customerPaused) {
                    await updateDoc(doc(db, 'portalControlRequests', targetKey), {
                      status: 'failed',
                      completedAt: serverTimestamp(),
                      note: 'هذا الحساب موقوف من قِبل إدارة الشبكة ولا يمكن تشغيله ذاتياً — يرجى التواصل مع الإدارة.',
                    });
                    continue;
                  }

                  const pauseBool = action === 'pause';
                  const candidateProfile: PortalProfile = {
                    ...existingProfile,
                    enabled: true,
                    status: pauseBool ? 'disabled' : 'active',
                    online: pauseBool ? false : existingProfile.online,
                    framedIp: pauseBool ? undefined : existingProfile.framedIp,
                    customerPaused: pauseBool,
                    lastSyncedAt: nowIso,
                  };

                  const mkRes = await pushSubscribersToMikrotikUserManager(
                    currentVault,
                    portalConfigRef.current,
                    [{ profile: candidateProfile }]
                  );

                  if (!mkRes.syncedToMikrotik) {
                    // Back off exponentially BEFORE releasing back to 'pending' to prevent infinite write loops on 4G
                    controlFailCountRef.current += 1;
                    controlCooldownUntilRef.current =
                      Date.now() + computeUnreachableBackoffMs(controlFailCountRef.current);
                    await updateDoc(doc(db, 'portalControlRequests', targetKey), {
                      status: 'pending',
                      completedAt: deleteField(),
                      note: 'بانتظار سيرفر الشبكة لتنفيذ الأمر على الميكروتيك...',
                    }).catch(() => undefined);
                    continue;
                  }

                  controlFailCountRef.current = 0;
                  controlCooldownUntilRef.current = 0;

                  const cleanPayload = sanitizePortalProfileForCloud(
                    candidateProfile,
                    portalConfigRef.current,
                    serverTimestamp()
                  );
                  if (cleanPayload) {
                    await setDoc(doc(db, 'portalProfiles', targetKey), cleanPayload.firestoreData);
                  }
                  await updateDoc(doc(db, 'portalControlRequests', targetKey), {
                    status: 'done',
                    completedAt: serverTimestamp(),
                    note: pauseBool
                      ? 'تم إيقاف الباقة مؤقتاً وفصل الجلسة النشطة فوراً — يمكنك تشغيلها في أي وقت.'
                      : 'تم تشغيل الباقة بنجاح — الإنترنت مفعّل وجاهز للاتصال الآن.',
                  });
                }
              } catch (ctrlErr) {
                console.warn('portalControlRequests fulfill error:', ctrlErr);
                controlFailCountRef.current += 1;
                controlCooldownUntilRef.current =
                  Date.now() + computeUnreachableBackoffMs(controlFailCountRef.current);
                for (const id of claimedIds) {
                  await updateDoc(doc(db, 'portalControlRequests', id), {
                    status: 'pending',
                    completedAt: deleteField(),
                  }).catch(() => undefined);
                }
              } finally {
                for (const d of claimableDocs) fulfillingControlsRef.current.delete(d.id);
              }
            })();
          },
          (error) => console.warn('portalControlRequests listener warning:', error)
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

    const unsubCtrl = onSnapshot(
      doc(db, 'portalControlRequests', customerAccessKey),
      (snap) => {
        if (!snap.exists()) return;
        const d = snap.data();
        const st = String(d.status || 'idle');
        const status: 'idle' | 'pending' | 'processing' | 'done' | 'failed' =
          st === 'pending' || st === 'processing' || st === 'done' || st === 'failed' ? st : 'idle';
        const actRaw = String(d.action || '');
        const action: PortalControlAction | undefined =
          actRaw === 'pause' || actRaw === 'resume' ? actRaw : undefined;
        setCustomerControlOrder({
          status,
          action,
          requestedAt: d.requestedAt ? toIso(d.requestedAt) : undefined,
          completedAt: d.completedAt ? toIso(d.completedAt) : undefined,
          note: d.note ? String(d.note) : undefined,
        });
      },
      () => {
        // Ignore if no control order doc exists yet
      }
    );

    return () => {
      unsubProfile();
      unsubReq();
      unsubCtrl();
    };
  }, [mode, customerAccessKey]);

  // Fetch public /portalCatalog/main on customer session open or explicit refresh button click (1 read)
  const refreshPublicPortalCatalog = useCallback(async (): Promise<{
    ok: boolean;
    count: number;
    error?: string;
  }> => {
    setPortalCatalogLoading(true);
    setPortalCatalogError(null);
    try {
      const ref = doc(db, 'portalCatalog', 'main');
      let snap;
      try {
        snap = await getDocFromServer(ref);
      } catch {
        snap = await getDoc(ref);
      }

      if (!snap.exists()) {
        setPortalCatalogCloudSynced(false);
        portalCatalogCloudSyncedRef.current = false;
        setPublicPortalCatalog((prev) => ({
          ...prev,
          packages: [],
        }));
        return { ok: true, count: 0 };
      }

      const d = snap.data() as Record<string, unknown>;
      const pkgs = sanitizePortalPackages(d.packages);
      setPortalCatalogCloudSynced(true);
      portalCatalogCloudSyncedRef.current = true;
      setPublicPortalCatalog({
        wispName: String(d.wispName ?? portalConfigRef.current.wispName),
        supportPhone: d.supportPhone ? String(d.supportPhone) : undefined,
        whatsappSupportPhone: d.whatsappSupportPhone
          ? String(d.whatsappSupportPhone)
          : undefined,
        vodafoneCashNumber: d.vodafoneCashNumber ? String(d.vodafoneCashNumber) : undefined,
        instapayHandle: d.instapayHandle ? String(d.instapayHandle) : undefined,
        fawryCode: d.fawryCode ? String(d.fawryCode) : undefined,
        packages: pkgs,
        updatedAt: d.updatedAt ? toIso(d.updatedAt) : undefined,
      });
      return { ok: true, count: pkgs.filter((p) => p.enabled).length };
    } catch (err) {
      console.warn('refreshPublicPortalCatalog failed:', err);
      const errorMsg = 'تعذر تحميل الباقات المتاحة حالياً — تحقق من اتصالك بالإنترنت ثم أعد المحاولة.';
      setPortalCatalogError(errorMsg);
      return { ok: false, count: 0, error: errorMsg };
    } finally {
      setPortalCatalogLoading(false);
    }
  }, []);

  useEffect(() => {
    if (mode !== 'customer') return;
    void refreshPublicPortalCatalog();
  }, [mode, customerProfile?.accessKey, refreshPublicPortalCatalog]);

  const loginAsCustomer = useCallback(
    async (
      identifier: string,
      password: string,
      remember = true
    ): Promise<PortalProfile> => {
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

      const saveCustomerAuth = () => {
        explicitLogoutRef.current = false;
        const prev = loadSavedAuthSync();
        void persistSavedAuth({
          ...prev,
          lastTab: 'customer',
          customer: {
            identifier: identifier.trim(),
            password: remember ? cleanPass : '',
            remember,
            autoLogin: remember,
          },
        });
      };

      const accessKey = computePortalAccessKey(cleanId, cleanPass);

      // 1. Try Firestore direct lookup by 48-char SHA-256 accessKey (no listing allowed)
      try {
        const snap = await getDoc(doc(db, 'portalProfiles', accessKey));
        if (snap.exists()) {
          const profile = mapPortalProfileDoc(snap.id, snap.data() as Record<string, unknown>);
          if (profile.enabled) {
            setCustomerProfile(profile);
            setMode('customer');
            saveCustomerAuth();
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
        saveCustomerAuth();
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
            saveCustomerAuth();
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
        saveCustomerAuth();
        return demoMatch;
      }

      const msg =
        'رقم الهاتف أو كلمة المرور غير صحيحة، أو لم تتم مزامنة حسابك بعد من الإدارة. تأكد من البيانات أو تواصل مع مسؤول الشبكة.';
      setAuthError(msg);
      throw new Error(msg);
    },
    [portalProfiles, portalConfig, demoPortalSeed]
  );

  useEffect(() => {
    loginAsCustomerRef.current = loginAsCustomer;
  }, [loginAsCustomer]);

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
              try {
                await updateDoc(reqRef, {
                  status: 'pending',
                  requestedAt: serverTimestamp(),
                  completedAt: deleteField(),
                  note: deleteField(),
                });
              } catch {
                await updateDoc(reqRef, {
                  status: 'pending',
                  requestedAt: serverTimestamp(),
                });
              }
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

  const requestCustomerPackageToggle = useCallback(
    async (
      action: PortalControlAction
    ): Promise<{
      ok: boolean;
      source: 'firebase_order' | 'demo' | 'blocked' | 'error';
      message: string;
    }> => {
      const current = customerProfile;
      const nowIso = new Date().toISOString();
      if (!current) {
        return {
          ok: false,
          source: 'error',
          message: 'لا توجد بيانات مشترك حالية.',
        };
      }

      if (action === 'resume' && current.status === 'disabled' && !current.customerPaused) {
        return {
          ok: false,
          source: 'blocked',
          message: 'هذا الحساب موقوف من قِبل إدارة الشبكة ولا يمكن تشغيله ذاتياً — يرجى التواصل مع الإدارة.',
        };
      }

      if (action === 'pause' && current.status === 'expired') {
        return {
          ok: false,
          source: 'blocked',
          message: 'باقتك الحالية منتهية الصلاحية بالفعل — يمكنك إرسال طلب تجديد لتفعيلها.',
        };
      }

      const isDemoProfile = demoPortalSeed.some((p) => p.accessKey === current.accessKey);
      let cloudProfileExists = false;

      if (/^[a-f0-9]{48}$/.test(current.accessKey)) {
        try {
          const snap = await getDoc(doc(db, 'portalProfiles', current.accessKey));
          if (snap.exists()) {
            cloudProfileExists = true;
            const fresh = mapPortalProfileDoc(snap.id, snap.data() as Record<string, unknown>);
            if (action === 'resume' && fresh.status === 'disabled' && !fresh.customerPaused) {
              setCustomerProfile((prev) => ({ ...(prev || fresh), ...fresh }));
              return {
                ok: false,
                source: 'blocked',
                message:
                  'هذا الحساب موقوف من قِبل إدارة الشبكة ولا يمكن تشغيله ذاتياً — يرجى التواصل مع الإدارة.',
              };
            }
          }
        } catch {
          // Non-fatal
        }
      }

      if (cloudProfileExists && current.umUsername) {
        try {
          const ctrlRef = doc(db, 'portalControlRequests', current.accessKey);
          const existingReq = await getDoc(ctrlRef);
          if (existingReq.exists()) {
            await updateDoc(ctrlRef, {
              umUsername: current.umUsername.slice(0, 80),
              action,
              status: 'pending',
              requestedAt: serverTimestamp(),
              completedAt: deleteField(),
              note: deleteField(),
            });
          } else {
            await setDoc(ctrlRef, {
              accessKey: current.accessKey,
              umUsername: current.umUsername.slice(0, 80),
              action,
              status: 'pending',
              requestedAt: serverTimestamp(),
            });
          }

          const pendingMsg =
            action === 'pause'
              ? 'تم إرسال أمر إيقاف الباقة وفصل الجلسة النشطة إلى سيرفر الشبكة...'
              : 'تم إرسال أمر تشغيل الباقة إلى سيرفر الشبكة...';
          setCustomerControlOrder({
            status: 'pending',
            action,
            requestedAt: nowIso,
            note: pendingMsg,
          });
          return {
            ok: true,
            source: 'firebase_order',
            message: pendingMsg,
          };
        } catch (err) {
          console.warn('requestCustomerPackageToggle error:', err);
          return {
            ok: false,
            source: 'error',
            message:
              'تعذر إرسال الأمر للسحابة الآن — تأكد من اتصالك بالإنترنت ونشر أحدث قواعد الحماية في Firebase.',
          };
        }
      }

      if (isDemoProfile) {
        setCustomerControlOrder({
          status: 'pending',
          action,
          requestedAt: nowIso,
          note:
            action === 'pause'
              ? 'جاري إيقاف الباقة وفصل الجلسة النشطة...'
              : 'جاري إعادة تشغيل الباقة...',
        });
        await new Promise((resolve) => window.setTimeout(resolve, 400));
        const stampedAt = new Date().toISOString();
        const pauseBool = action === 'pause';
        setCustomerProfile((prev) =>
          prev
            ? {
                ...prev,
                status: pauseBool ? 'disabled' : 'active',
                online: !pauseBool,
                customerPaused: pauseBool,
                lastSyncedAt: stampedAt,
              }
            : prev
        );
        const doneMsg = pauseBool
          ? 'تم إيقاف الباقة مؤقتاً وفصل الجلسة النشطة فوراً (وضع تجريبي).'
          : 'تم تشغيل الباقة بنجاح والإنترنت جاهز للعمل (وضع تجريبي).';
        setCustomerControlOrder({
          status: 'done',
          action,
          requestedAt: nowIso,
          completedAt: stampedAt,
          note: doneMsg,
        });
        return {
          ok: true,
          source: 'demo',
          message: doneMsg,
        };
      }

      return {
        ok: false,
        source: 'error',
        message: 'تعذر الوصول لسيرفر الشبكة حالياً — تأكد من مزامنة حسابك عبر الإدارة.',
      };
    },
    [customerProfile, demoPortalSeed]
  );

  const loginWithEmail = useCallback(
    async (email: string, password: string, remember = true) => {
      setAuthError(null);
      const cleanEmail = email.trim();
      try {
        const cred = await signInWithEmailAndPassword(auth, cleanEmail, password);
        explicitLogoutRef.current = false;
        try {
          const prev = await loadSavedAuth().catch(() => loadSavedAuthSync());
          await persistSavedAuth({
            ...prev,
            lastTab: 'admin',
            admin: {
              email: cleanEmail,
              password: remember ? password : '',
              remember,
              autoLogin: remember,
            },
          });
        } catch {
          // Non-fatal local persistence error
        }
        await resolveAuthenticatedUser(cred.user);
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
          setAuthError(`تعذر تسجيل الدخول: ${msg}`);
        }
        throw err;
      }
    },
    [resolveAuthenticatedUser]
  );

  const loginWithGoogle = useCallback(async () => {
    setAuthError(null);
    try {
      const cred = await signInWithPopup(auth, googleProvider);
      explicitLogoutRef.current = false;
      await resolveAuthenticatedUser(cred.user);
    } catch (err) {
      setAuthError('تعذر إتمام تسجيل الدخول عبر Google (في تطبيق الأندرويد استخدم البريد الإلكتروني وكلمة المرور).');
      throw err;
    }
  }, [resolveAuthenticatedUser]);

  const sendVerificationEmail = useCallback(async () => {
    if (!auth.currentUser) throw new Error('لا يوجد مستخدم مسجّل دخول.');
    await sendEmailVerification(auth.currentUser);
  }, []);

  const logout = useCallback(async () => {
    explicitLogoutRef.current = true;
    try {
      const currentSaved = await loadSavedAuth().catch(() => loadSavedAuthSync());
      await persistSavedAuth(applyExplicitLogoutToSavedAuth(currentSaved));
    } catch {
      // Non-fatal
    }
    void nativeStopBackgroundService();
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
        ...(typeof input.lat === 'number' && Number.isFinite(input.lat) ? { lat: input.lat } : {}),
        ...(typeof input.lng === 'number' && Number.isFinite(input.lng) ? { lng: input.lng } : {}),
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

  // ===== Customer Self-Service App Login Password Change (Requires Old Password) =====
  const changeCustomerPortalPassword = useCallback(
    async (
      oldPassword: string,
      newPassword: string,
      confirmPassword: string
    ): Promise<{ ok: boolean; cloudSynced?: boolean; message: string }> => {
      const current = customerProfile;
      if (!current) {
        return { ok: false, message: 'لا يوجد حساب عميل مسجّل دخول حالياً.' };
      }

      const validation = validateCustomerPasswordChange(
        current,
        oldPassword,
        newPassword,
        confirmPassword
      );
      if (!validation.ok || !validation.newAccessKey || !validation.normalizedNewPassword) {
        return {
          ok: false,
          message: validation.error || 'تعذر التحقق من كلمة المرور الجديدة.',
        };
      }
      const nextAccessKey = validation.newAccessKey;
      const nextPassword = validation.normalizedNewPassword;

      const migrated = buildCustomerPasswordMigratedProfile(
        current,
        nextAccessKey,
        nextPassword
      );

      const updateSavedPassword = () => {
        try {
          const prevSaved = loadSavedAuthSync();
          if (prevSaved.customer.identifier) {
            void persistSavedAuth({
              ...prevSaved,
              customer: {
                ...prevSaved.customer,
                password: prevSaved.customer.remember ? nextPassword : '',
              },
            });
          }
        } catch {
          // Non-fatal
        }
      };

      const isDemoCust = demoPortalSeed.some(
        (p) =>
          p.accessKey === current.accessKey ||
          (p.umUsername &&
            current.umUsername &&
            p.umUsername.toLowerCase() === current.umUsername.toLowerCase() &&
            mode === 'customer' &&
            !portalProfilesRef.current.some((x) => x.accessKey === current.accessKey))
      );

      let cloudSynced = false;
      if (!isDemoCust && mode === 'customer' && /^[a-f0-9]{48}$/.test(current.accessKey)) {
        try {
          const oldRef = doc(db, 'portalProfiles', current.accessKey);
          const oldSnap = await getDoc(oldRef);
          if (oldSnap.exists()) {
            const rawPrev = { ...(oldSnap.data() as Record<string, unknown>) };
            if (rawPrev.enabled === false || rawPrev.migratedToKey) {
              return {
                ok: false,
                message: 'تم تحديث كلمة المرور بالفعل من جلسة أخرى — يرجى تسجيل الدخول بكلمة المرور الجديدة.',
              };
            }
            const newRef = doc(db, 'portalProfiles', nextAccessKey);
            const existingTarget = await getDoc(newRef).catch(() => null);
            if (existingTarget && existingTarget.exists()) {
              return {
                ok: false,
                message: 'يرجى اختيار كلمة مرور مختلفة لم تُستخدم مؤخراً.',
              };
            }

            delete rawPrev.migratedToKey;
            const newDocData: Record<string, unknown> = {
              ...rawPrev,
              accessKey: nextAccessKey,
              previousAccessKey: current.accessKey,
              portalPassword: nextPassword,
              portalPasswordHint: 'مخصص',
              updatedAt: serverTimestamp(),
            };

            const batch = writeBatch(db);
            batch.set(newRef, newDocData);
            batch.update(oldRef, {
              enabled: false,
              migratedToKey: nextAccessKey,
              updatedAt: serverTimestamp(),
            });
            await batch.commit();
            cloudSynced = true;
          }
        } catch (err) {
          console.error('changeCustomerPortalPassword Firestore migration failed:', err);
          if (!isDemoCust) {
            return {
              ok: false,
              message:
                'تعذر حفظ كلمة المرور الجديدة في السحابة حالياً — تأكد من اتصالك بالإنترنت أو تواصل مع مدير الشبكة.',
            };
          }
        }
      }

      setCustomerProfile(migrated);
      setPortalProfiles((prev) => {
        if (!prev.some((p) => p.accessKey === current.accessKey)) return prev;
        const next = [migrated, ...prev.filter((p) => p.accessKey !== current.accessKey)];
        writeLocalJson(LOCAL_PORTAL_PROFILES_KEY, next);
        return next;
      });
      updateSavedPassword();

      return {
        ok: true,
        cloudSynced,
        message: 'تم تغيير كلمة مرور الدخول للتطبيق بنجاح! استخدم كلمة المرور الجديدة في المرات القادمة.',
      };
    },
    [customerProfile, demoPortalSeed, mode]
  );

  // ===== Customer Portal Admin Operations =====
  const savePortalConfig = useCallback(
    async (next: PortalConfig): Promise<{ cloudSynced: boolean; cloudError?: string }> => {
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
        ...(next.vodafoneCashNumber?.trim()
          ? { vodafoneCashNumber: next.vodafoneCashNumber.trim().slice(0, 32) }
          : {}),
        ...(next.instapayHandle?.trim()
          ? { instapayHandle: next.instapayHandle.trim().slice(0, 80) }
          : {}),
        ...(next.fawryCode?.trim() ? { fawryCode: next.fawryCode.trim().slice(0, 40) } : {}),
        ...(next.whatsappSupportPhone?.trim()
          ? { whatsappSupportPhone: next.whatsappSupportPhone.trim().slice(0, 32) }
          : {}),
        updatedAt: new Date().toISOString(),
      };

      setPortalConfig(clean);
      writeLocalJson(LOCAL_PORTAL_CONFIG_KEY, clean);
      setPublicPortalCatalog({
        wispName: clean.wispName,
        supportPhone: clean.supportPhone || undefined,
        whatsappSupportPhone: clean.whatsappSupportPhone || undefined,
        vodafoneCashNumber: clean.vodafoneCashNumber || undefined,
        instapayHandle: clean.instapayHandle || undefined,
        fawryCode: clean.fawryCode || undefined,
        packages: portalPackagesRef.current,
        updatedAt: clean.updatedAt,
      });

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
          ...(clean.vodafoneCashNumber ? { vodafoneCashNumber: clean.vodafoneCashNumber } : {}),
          ...(clean.instapayHandle ? { instapayHandle: clean.instapayHandle } : {}),
          ...(clean.fawryCode ? { fawryCode: clean.fawryCode } : {}),
          ...(clean.whatsappSupportPhone ? { whatsappSupportPhone: clean.whatsappSupportPhone } : {}),
          updatedAt: serverTimestamp(),
        });
        // Mirror non-secret public fields & package catalog to /portalCatalog/main for customer portal reads
        const { firestoreData: catalogFirestoreData } = buildPublicPortalCatalogPayload(
          clean,
          portalPackagesRef.current,
          serverTimestamp()
        );
        await setDoc(doc(db, 'portalCatalog', 'main'), catalogFirestoreData)
          .then(() => {
            setPortalCatalogCloudSynced(true);
            portalCatalogCloudSyncedRef.current = true;
          })
          .catch((catErr) => console.warn('portalCatalog/main mirror warning:', catErr));
        setLastCloudSyncError(null);
        await appendAudit('update_portal_config', `حفظ إعدادات بوابة العملاء (${clean.customerPortalUrl})`);
        return { cloudSynced: true };
      } catch (err) {
        console.error('savePortalConfig Firestore write failed:', err);
        const cloudError = formatCloudSyncError(err);
        setLastCloudSyncError(cloudError);
        return { cloudSynced: false, cloudError };
      }
    },
    [mode, appendAudit]
  );

  const savePortalPackages = useCallback(
    async (
      packages: PortalPackageOption[]
    ): Promise<{ cloudSynced: boolean; cloudError?: string }> => {
      const cleanPkgs = sanitizePortalPackages(packages);
      const nowIso = new Date().toISOString();
      setPortalPackages(cleanPkgs);
      portalPackagesRef.current = cleanPkgs;
      writeLocalJson(LOCAL_PORTAL_CATALOG_KEY, cleanPkgs);
      setPublicPortalCatalog({
        wispName: portalConfigRef.current.wispName,
        supportPhone: portalConfigRef.current.supportPhone || undefined,
        whatsappSupportPhone: portalConfigRef.current.whatsappSupportPhone || undefined,
        vodafoneCashNumber: portalConfigRef.current.vodafoneCashNumber || undefined,
        instapayHandle: portalConfigRef.current.instapayHandle || undefined,
        fawryCode: portalConfigRef.current.fawryCode || undefined,
        packages: cleanPkgs,
        updatedAt: nowIso,
      });

      if (mode === 'demo') {
        await appendAudit('update_portal_catalog', `تحديث كتالوج الباقات (${cleanPkgs.length} باقة)`);
        return { cloudSynced: false };
      }

      try {
        const { firestoreData } = buildPublicPortalCatalogPayload(
          portalConfigRef.current,
          cleanPkgs,
          serverTimestamp()
        );
        await setDoc(doc(db, 'portalCatalog', 'main'), firestoreData);
        setPortalCatalogCloudSynced(true);
        portalCatalogCloudSyncedRef.current = true;
        setLastCloudSyncError(null);
        await appendAudit(
          'update_portal_catalog',
          `نشر كتالوج الباقات على بوابة العملاء (${cleanPkgs.length} باقة)`
        );
        return { cloudSynced: true };
      } catch (err) {
        console.error('savePortalPackages Firestore write failed:', err);
        setPortalCatalogCloudSynced(false);
        portalCatalogCloudSyncedRef.current = false;
        const cloudError = formatCloudSyncError(err);
        setLastCloudSyncError(cloudError);
        return { cloudSynced: false, cloudError };
      }
    },
    [mode, appendAudit]
  );

  const syncCatalogFromMikrotikProfiles = useCallback(
    async (
      umProfiles: UserManProfile[]
    ): Promise<{
      added: number;
      updated: number;
      total: number;
      cloudSynced: boolean;
      cloudError?: string;
    }> => {
      if (!Array.isArray(umProfiles) || umProfiles.length === 0) {
        return {
          added: 0,
          updated: 0,
          total: portalPackagesRef.current.length,
          cloudSynced: portalCatalogCloudSyncedRef.current,
        };
      }
      const merged = mergeMikrotikProfilesIntoCatalog(umProfiles, portalPackagesRef.current);
      if (!shouldPublishCatalogAfterMerge(merged, portalCatalogCloudSyncedRef.current)) {
        return {
          added: 0,
          updated: 0,
          total: merged.packages.length,
          cloudSynced: true,
        };
      }
      const saveRes = await savePortalPackages(merged.packages);
      return {
        added: merged.added,
        updated: merged.updated,
        total: merged.packages.length,
        cloudSynced: saveRes.cloudSynced,
        cloudError: saveRes.cloudError,
      };
    },
    [savePortalPackages]
  );

  const savePortalProfile = useCallback(
    async (
      profile: PortalProfile,
      previousAccessKey?: string
    ): Promise<{ cloudSynced: boolean; cloudError?: string }> => {
      const sanitized = sanitizePortalProfileForCloud(
        {
          ...profile,
          portalUrl: sanitizePortalUrl(profile.portalUrl || portalConfig.customerPortalUrl),
          lastSyncedAt: new Date().toISOString(),
        },
        portalConfig,
        serverTimestamp()
      );
      const updatedProfile: PortalProfile = sanitized
        ? sanitized.profile
        : {
            ...profile,
            portalUrl: sanitizePortalUrl(profile.portalUrl || portalConfig.customerPortalUrl),
            lastSyncedAt: new Date().toISOString(),
          };

      const targetCanonical = canonicalSubscriberKey(updatedProfile);
      const staleKeys = new Set<string>();
      if (
        previousAccessKey &&
        previousAccessKey !== updatedProfile.accessKey &&
        isValidCloudAccessKey(previousAccessKey)
      ) {
        staleKeys.add(previousAccessKey);
      }
      if (
        profile.previousAccessKey &&
        profile.previousAccessKey !== updatedProfile.accessKey &&
        isValidCloudAccessKey(profile.previousAccessKey)
      ) {
        staleKeys.add(profile.previousAccessKey);
      }
      for (const existingItem of portalProfiles) {
        if (
          existingItem.accessKey !== updatedProfile.accessKey &&
          canonicalSubscriberKey(existingItem) === targetCanonical &&
          isValidCloudAccessKey(existingItem.accessKey)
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

      if (!sanitized) {
        const cloudError = 'بيانات العميل غير مكتملة (تأكد من وجود رقم هاتف أو اسم مستخدم).';
        setLastCloudSyncError(cloudError);
        return { cloudSynced: false, cloudError };
      }

      try {
        const batch = writeBatch(db);
        for (const oldKey of staleKeys) {
          batch.delete(doc(db, 'portalProfiles', oldKey));
        }
        batch.set(doc(db, 'portalProfiles', updatedProfile.accessKey), sanitized.firestoreData);
        await batch.commit();
        setLastCloudSyncError(null);
        await appendAudit('save_portal_profile', `حفظ بوابة العميل ${updatedProfile.fullName}`);
        return { cloudSynced: true };
      } catch (err) {
        console.error('savePortalProfile Firestore write failed:', err);
        const cloudError = formatCloudSyncError(err);
        setLastCloudSyncError(cloudError);
        return { cloudSynced: false, cloudError };
      }
    },
    [mode, portalProfiles, portalConfig, appendAudit]
  );

  const resetCustomerPortalPassword = useCallback(
    async (
      profile: PortalProfile
    ): Promise<{
      ok: boolean;
      resetPassword: string;
      cloudSynced: boolean;
      message: string;
      cloudError?: string;
    }> => {
      const { profile: resetProf, resetPassword } = buildAdminPasswordResetProfile(
        profile,
        portalConfigRef.current
      );
      const res = await savePortalProfile(
        { ...resetProf, previousAccessKey: profile.previousAccessKey },
        profile.accessKey
      );
      if (mode !== 'demo' && !res.cloudSynced && res.cloudError) {
        return {
          ok: false,
          resetPassword,
          cloudSynced: false,
          cloudError: res.cloudError,
          message: `تم التحديث محلياً لكن تعذر الرفع للسحابة: ${res.cloudError}`,
        };
      }
      await appendAudit(
        'reset_portal_password',
        `إعادة تعيين كلمة مرور التطبيق للمشترك ${profile.fullName} إلى الافتراضي (${resetPassword})`
      );
      return {
        ok: true,
        resetPassword,
        cloudSynced: res.cloudSynced,
        message: `تم إعادة تعيين كلمة مرور دخول ${profile.fullName} إلى (${resetPassword}) بنجاح.`,
      };
    },
    [mode, savePortalProfile, appendAudit]
  );

  const syncPortalProfilesBatch = useCallback(
    async (
      profiles: PortalProfile[],
      options?: { deltaOnly?: boolean; silentAudit?: boolean }
    ): Promise<{
      synced: number;
      added: number;
      updated: number;
      unchanged?: number;
      cleanedDuplicates: number;
      cloudSynced: boolean;
      cloudError?: string;
    }> => {
      if (profiles.length === 0) {
        return {
          synced: 0,
          added: 0,
          updated: 0,
          unchanged: 0,
          cleanedDuplicates: 0,
          cloudSynced: false,
        };
      }

      const currentProfiles = portalProfilesRef.current;
      const currentConfig = portalConfigRef.current;
      const nowIso = new Date().toISOString();
      const existingByUsername = new Map<string, PortalProfile>();
      for (const ex of currentProfiles) {
        const key = ex.umUsername.trim().toLowerCase();
        if (key) existingByUsername.set(key, ex);
      }
      const stamped = profiles
        .map((p) => {
          const mergedMeta = preservePortalMetadataOnPull(p, existingByUsername);
          const existingMatch = existingByUsername.get(p.umUsername.trim().toLowerCase());
          // If MikroTik returned empty phone and we preserved existing phone, keep the existing phone-derived accessKey
          const restoredPhone =
            !p.phone.trim() && Boolean(mergedMeta.phone.trim()) && Boolean(existingMatch?.accessKey);
          const candidate: PortalProfile = {
            ...mergedMeta,
            accessKey: restoredPhone && existingMatch ? existingMatch.accessKey : mergedMeta.accessKey,
            portalUrl: sanitizePortalUrl(mergedMeta.portalUrl || currentConfig.customerPortalUrl),
            lastSyncedAt: nowIso,
          };
          const clean = sanitizePortalProfileForCloud(candidate, currentConfig);
          return clean ? clean.profile : null;
        })
        .filter((x): x is PortalProfile => x !== null);

      if (stamped.length === 0) {
        return {
          synced: 0,
          added: 0,
          updated: 0,
          unchanged: 0,
          cleanedDuplicates: 0,
          cloudSynced: false,
          cloudError: 'لم يتم العثور على صفوف عملاء صالحة للمزامنة.',
        };
      }

      const deltaOnly = Boolean(options?.deltaOnly);
      const deltaPlan = deltaOnly ? computePortalProfileDelta(currentProfiles, stamped) : null;
      const fullPlan = deltaOnly ? null : planPortalBatchSync(currentProfiles, stamped);

      const merged = deltaPlan ? deltaPlan.merged : fullPlan!.merged;
      const toUpsert = deltaPlan ? deltaPlan.deltaUpsert : fullPlan!.toUpsert;
      const toDeleteAccessKeys = deltaPlan
        ? deltaPlan.toDeleteAccessKeys
        : fullPlan!.toDeleteAccessKeys;
      const addedCount = deltaPlan ? deltaPlan.addedCount : fullPlan!.addedCount;
      const updatedCount = deltaPlan ? deltaPlan.changedCount : fullPlan!.updatedCount;
      const unchangedCount = deltaPlan ? deltaPlan.unchangedCount : 0;

      // In delta-only mode, if literally nothing changed, perform ZERO Firestore writes!
      if (deltaOnly && toUpsert.length === 0 && toDeleteAccessKeys.length === 0) {
        return {
          synced: 0,
          added: 0,
          updated: 0,
          unchanged: unchangedCount,
          cleanedDuplicates: 0,
          cloudSynced: mode === 'firebase',
        };
      }

      setPortalProfiles(merged);
      writeLocalJson(LOCAL_PORTAL_PROFILES_KEY, merged);

      if (mode === 'demo') {
        if (!options?.silentAudit) {
          await appendAudit('sync_portal_profiles', `مزامنة ${toUpsert.length} عميل إلى بوابة العملاء`);
        }
        return {
          synced: toUpsert.length,
          added: addedCount,
          updated: updatedCount,
          unchanged: unchangedCount,
          cleanedDuplicates: toDeleteAccessKeys.length,
          cloudSynced: false,
        };
      }

      try {
        // Build combined delete + set operations, chunked safely below Firestore's 500-op batch limit
        type Op =
          | { kind: 'delete'; key: string }
          | { kind: 'set'; key: string; data: Record<string, unknown> };
        const ops: Op[] = [];
        for (const key of toDeleteAccessKeys) {
          if (isValidCloudAccessKey(key)) {
            ops.push({ kind: 'delete', key });
          }
        }
        for (const profile of toUpsert) {
          const clean = sanitizePortalProfileForCloud(profile, currentConfig, serverTimestamp());
          if (clean) {
            ops.push({ kind: 'set', key: clean.profile.accessKey, data: clean.firestoreData });
          }
        }

        for (let i = 0; i < ops.length; i += 350) {
          const chunk = ops.slice(i, i + 350);
          const batch = writeBatch(db);
          for (const op of chunk) {
            if (op.kind === 'delete') {
              batch.delete(doc(db, 'portalProfiles', op.key));
            } else {
              batch.set(doc(db, 'portalProfiles', op.key), op.data);
            }
          }
          await batch.commit();
        }
        setLastCloudSyncError(null);
        if (!options?.silentAudit) {
          await appendAudit(
            'sync_portal_profiles',
            `مزامنة سحابية لعدد ${toUpsert.length} مشترك (تنظيف ${toDeleteAccessKeys.length} مكرر)`
          );
        }
        return {
          synced: toUpsert.length,
          added: addedCount,
          updated: updatedCount,
          unchanged: unchangedCount,
          cleanedDuplicates: toDeleteAccessKeys.length,
          cloudSynced: true,
        };
      } catch (err) {
        console.error('syncPortalProfilesBatch Firestore write failed:', err);
        const cloudError = formatCloudSyncError(err);
        setLastCloudSyncError(cloudError);
        return {
          synced: toUpsert.length,
          added: addedCount,
          updated: updatedCount,
          unchanged: unchangedCount,
          cleanedDuplicates: toDeleteAccessKeys.length,
          cloudSynced: false,
          cloudError,
        };
      }
    },
    [mode, appendAudit]
  );

  const updateAutoSyncPrefs = useCallback((patch: Partial<AutoSyncPreferences>) => {
    const next = saveAutoSyncPreferences({
      ...autoSyncPrefsRef.current,
      ...patch,
    });
    autoSyncPrefsRef.current = next;
    setAutoSyncPrefs(next);
    if (!next.enabled) {
      setAutoSyncStatus((prev) => ({
        ...prev,
        nextSyncAt: null,
        status: prev.status === 'syncing' ? 'syncing' : 'idle',
      }));
    }
    return next;
  }, []);

  const runAutoSyncNow = useCallback(
    async (opts?: { silent?: boolean }) => {
      if (autoSyncInFlightRef.current) {
        return {
          ok: false,
          changed: 0,
          total: portalProfilesRef.current.length,
          unchanged: portalProfilesRef.current.length,
          message: 'المزامنة جارية بالفعل...',
        };
      }

      const prefs = autoSyncPrefsRef.current;
      const nowIso = new Date().toISOString();

      // Demo mode: run real delta-diff pass against the deterministic demo snapshot
      if (mode === 'demo') {
        autoSyncInFlightRef.current = true;
        setAutoSyncStatus((prev) => ({ ...prev, status: 'syncing', message: 'جاري فحص التغييرات...' }));
        try {
          const demoSnap = createDemoUserManSnapshot();
          const mapped = demoSnap.users.map((u) =>
            buildPortalProfileFromUserMan(u, demoSnap, portalConfigRef.current)
          );
          const res = await syncPortalProfilesBatch(mapped, {
            deltaOnly: true,
            silentAudit: true,
          });
          const changed = res.added + res.updated;
          const unchanged = res.unchanged ?? Math.max(0, mapped.length - changed);
          const nextIso = prefs.enabled
            ? new Date(Date.now() + computeNextAutoSyncDelayMs(prefs.intervalMinutes, 0)).toISOString()
            : null;
          const msg =
            changed > 0
              ? `تمت مزامنة ${changed} تغيير فقط من أصل ${mapped.length} مشترك (وضع تجريبي).`
              : `كل البيانات محدّثة (${mapped.length} مشترك) — لا توجد تغييرات جديدة للرفع.`;
          setAutoSyncStatus((prev) => ({
            ...prev,
            status: 'idle',
            lastSyncAt: nowIso,
            lastChangedCount: changed,
            lastTotalCount: mapped.length,
            lastUnchangedCount: unchanged,
            nextSyncAt: nextIso,
            consecutiveFailures: 0,
            message: msg,
          }));
          return { ok: true, changed, total: mapped.length, unchanged, message: msg };
        } finally {
          autoSyncInFlightRef.current = false;
        }
      }

      const currentVault = isAdminVaultConfigured(adminVaultRef.current)
        ? adminVaultRef.current
        : loadLocalAdminVault();

      if (!isAdminVaultConfigured(currentVault)) {
        const msg = 'أكمل وحفظ بيانات الميكروتيك واليوزر مانجر أولاً لتفعيل المزامنة التلقائية.';
        setAutoSyncStatus((prev) => ({
          ...prev,
          status: 'unconfigured',
          nextSyncAt: null,
          message: msg,
        }));
        return { ok: false, changed: 0, total: 0, unchanged: 0, message: msg };
      }

      if (!autoSyncSupported && opts?.silent) {
        return {
          ok: false,
          changed: 0,
          total: portalProfilesRef.current.length,
          unchanged: portalProfilesRef.current.length,
          message: 'المزامنة التلقائية تعمل من نسخة الكمبيوتر EXE أو موبايل الإدارة المتصل بشبكة الميكروتيك.',
        };
      }

      autoSyncInFlightRef.current = true;
      setAutoSyncStatus((prev) => ({
        ...prev,
        status: 'syncing',
        message: 'جاري سحب التحديثات من اليوزر مانجر ومقارنة الفروقات...',
      }));

      try {
        const pullRes = await pullUserManagerSnapshot(currentVault, portalConfigRef.current, {
          timeoutMs: 15_000,
        });

        if (!pullRes.ok || !pullRes.snapshot) {
          const errKind = classifyAutoSyncError(pullRes.error || '');
          const failures = autoSyncFailuresRef.current + 1;
          autoSyncFailuresRef.current = failures;
          const nextIso = prefs.enabled
            ? new Date(
                Date.now() + computeNextAutoSyncDelayMs(prefs.intervalMinutes, failures)
              ).toISOString()
            : null;
          const msg =
            errKind === 'error'
              ? pullRes.error || 'تحقق من اسم المستخدم وكلمة مرور الميكروتيك في الإعدادات.'
              : 'الراوتر غير متاح على الشبكة المحلية حالياً — ستُستأنف المزامنة تلقائياً عند العودة للواي فاي.';
          setAutoSyncStatus((prev) => ({
            ...prev,
            status: errKind,
            nextSyncAt: nextIso,
            consecutiveFailures: failures,
            message: msg,
          }));
          void window.mossadDesktop?.setSyncStatus?.({
            active: prefs.enabled,
            label: errKind === 'error' ? 'خطأ في بيانات الراوتر' : 'بانتظار شبكة الميكروتيك المحلية',
            lastSyncAt: lastAutoSyncAtRef.current,
          });
          return {
            ok: false,
            changed: 0,
            total: portalProfilesRef.current.length,
            unchanged: portalProfilesRef.current.length,
            message: msg,
          };
        }

        const mapped = pullRes.snapshot.users.map((u) =>
          buildPortalProfileFromUserMan(u, pullRes.snapshot!, portalConfigRef.current)
        );
        const batchRes = await syncPortalProfilesBatch(mapped, {
          deltaOnly: true,
          silentAudit: true,
        });

        // Automatically merge newly discovered User Manager profiles into public package catalog
        // while preserving all manual admin pricing, display names, and visibility flags.
        if (pullRes.snapshot.profiles.length > 0) {
          await syncCatalogFromMikrotikProfiles(pullRes.snapshot.profiles).catch(() => undefined);
        }

        const changed = batchRes.added + batchRes.updated;
        const unchanged = batchRes.unchanged ?? Math.max(0, mapped.length - changed);

        if (!batchRes.cloudSynced && batchRes.cloudError) {
          const failures = autoSyncFailuresRef.current + 1;
          autoSyncFailuresRef.current = failures;
          const nextIso = prefs.enabled
            ? new Date(
                Date.now() + computeNextAutoSyncDelayMs(prefs.intervalMinutes, failures)
              ).toISOString()
            : null;
          setAutoSyncStatus((prev) => ({
            ...prev,
            status: 'error',
            nextSyncAt: nextIso,
            consecutiveFailures: failures,
            message: batchRes.cloudError || 'تعذر رفع التحديثات إلى Firebase حالياً.',
          }));
          return {
            ok: false,
            changed: 0,
            total: mapped.length,
            unchanged,
            message: batchRes.cloudError || 'تعذر رفع التحديثات إلى Firebase حالياً.',
          };
        }

        autoSyncFailuresRef.current = 0;
        const syncedAtIso = new Date().toISOString();
        lastAutoSyncAtRef.current = syncedAtIso;
        const nextIso = prefs.enabled
          ? new Date(Date.now() + computeNextAutoSyncDelayMs(prefs.intervalMinutes, 0)).toISOString()
          : null;
        const msg =
          changed > 0
            ? `تم رفع ${changed} مشترك متغيّر فقط إلى Firebase (من أصل ${mapped.length} مشترك).`
            : `كل البيانات محدّثة بالفعل (${mapped.length} مشترك) — 0 كتابة إضافية على Firebase.`;

        setAutoSyncStatus((prev) => ({
          ...prev,
          status: 'idle',
          lastSyncAt: syncedAtIso,
          lastChangedCount: changed,
          lastTotalCount: mapped.length,
          lastUnchangedCount: unchanged,
          nextSyncAt: nextIso,
          consecutiveFailures: 0,
          message: msg,
        }));
        void window.mossadDesktop?.setSyncStatus?.({
          active: prefs.enabled,
          label: `مفعّلة كل ${prefs.intervalMinutes} دقيقة — آخر تحديث: ${changed} متغيّر`,
          lastSyncAt: syncedAtIso,
        });
        if (isNativeAndroidNetworkAvailable() && androidBackgroundEnabled) {
          void nativeStartBackgroundService(
            'Mossad Net — المزامنة التلقائية نشطة',
            `آخر مزامنة ناجحة (${changed} متغيّر) · رد فوري على العملاء مفعّل`
          );
        }
        return { ok: true, changed, total: mapped.length, unchanged, message: msg };
      } finally {
        autoSyncInFlightRef.current = false;
      }
    },
    [
      mode,
      autoSyncSupported,
      syncPortalProfilesBatch,
      syncCatalogFromMikrotikProfiles,
      androidBackgroundEnabled,
    ]
  );

  // Periodic background Auto-Sync scheduler (every 15m or 30m, quota-safe delta-only)
  useEffect(() => {
    const canSchedule =
      autoSyncPrefs.enabled &&
      ((mode === 'firebase' && isAdmin && isAdminVaultConfigured(adminVault) && autoSyncSupported) ||
        mode === 'demo');

    if (!canSchedule) {
      setAutoSyncStatus((prev) => ({
        ...prev,
        nextSyncAt: null,
        status:
          mode === 'firebase' && isAdmin && !isAdminVaultConfigured(adminVault)
            ? 'unconfigured'
            : prev.status === 'syncing'
              ? 'syncing'
              : 'idle',
      }));
      void window.mossadDesktop?.setSyncStatus?.({
        active: false,
        label: 'المزامنة التلقائية متوقفة مؤقتاً',
        lastSyncAt: null,
      });
      return;
    }

    let cancelled = false;
    let timerId: number | null = null;

    const scheduleNext = (delayMs: number) => {
      if (cancelled) return;
      const nextIso = new Date(Date.now() + delayMs).toISOString();
      setAutoSyncStatus((prev) => ({ ...prev, nextSyncAt: nextIso }));
      timerId = window.setTimeout(async () => {
        if (cancelled) return;
        await runAutoSyncNow({ silent: true });
        if (!cancelled) {
          const nextDelay = computeNextAutoSyncDelayMs(
            autoSyncPrefsRef.current.intervalMinutes,
            autoSyncFailuresRef.current
          );
          scheduleNext(nextDelay);
        }
      }, delayMs);
    };

    // On real Firebase admin startup, do a quiet warm-up sync after 6s so Firebase is immediately fresh
    if (mode === 'firebase' && !initialAutoSyncRanRef.current) {
      initialAutoSyncRanRef.current = true;
      scheduleNext(6_000);
    } else {
      scheduleNext(computeNextAutoSyncDelayMs(autoSyncPrefs.intervalMinutes, autoSyncFailuresRef.current));
    }

    const handleOnline = () => {
      if (cancelled || autoSyncFailuresRef.current === 0) return;
      autoSyncFailuresRef.current = 0;
      void runAutoSyncNow({ silent: true });
    };
    window.addEventListener('online', handleOnline);

    return () => {
      cancelled = true;
      if (timerId !== null) window.clearTimeout(timerId);
      window.removeEventListener('online', handleOnline);
    };
  }, [
    mode,
    isAdmin,
    autoSyncPrefs.enabled,
    autoSyncPrefs.intervalMinutes,
    adminVault.setupCompleted,
    adminVault.mikrotikHost,
    adminVault.mikrotikUsername,
    autoSyncSupported,
    runAutoSyncNow,
  ]);

  // Android true Foreground Service lifecycle: keep syncing & replying in background even when app is closed
  useEffect(() => {
    if (!isNativeAndroidNetworkAvailable()) return;
    const shouldRunBg =
      mode === 'firebase' &&
      isAdmin &&
      androidBackgroundEnabled &&
      (autoSyncPrefs.enabled || autoSyncPrefs.instantRefreshEnabled);

    if (shouldRunBg) {
      const intervalLabel = autoSyncPrefs.enabled
        ? `مزامنة كل ${autoSyncPrefs.intervalMinutes} دقيقة`
        : 'مراقبة الطلبات';
      const instantLabel = autoSyncPrefs.instantRefreshEnabled ? ' + رد فوري للعملاء' : '';
      void nativeStartBackgroundService(
        'Mossad Net — يعمل في الخلفية',
        `${intervalLabel}${instantLabel}`
      );
    } else if (authReady && (!androidBackgroundEnabled || mode === 'unauthenticated')) {
      void nativeStopBackgroundService();
    }
  }, [
    mode,
    isAdmin,
    authReady,
    androidBackgroundEnabled,
    autoSyncPrefs.enabled,
    autoSyncPrefs.intervalMinutes,
    autoSyncPrefs.instantRefreshEnabled,
  ]);

  const cleanupDuplicatePortalProfiles = useCallback(async (): Promise<{
    removed: number;
    cloudSynced: boolean;
    cloudError?: string;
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
      const validKeys = staleAccessKeys.filter(isValidCloudAccessKey);
      for (let i = 0; i < validKeys.length; i += 350) {
        const chunk = validKeys.slice(i, i + 350);
        const batch = writeBatch(db);
        for (const key of chunk) {
          batch.delete(doc(db, 'portalProfiles', key));
        }
        await batch.commit();
      }
      setLastCloudSyncError(null);
      await appendAudit('cleanup_portal_duplicates', `تنظيف سحابي لعدد ${staleAccessKeys.length} سجل مكرر`);
      return { removed: staleAccessKeys.length, cloudSynced: true };
    } catch (err) {
      console.error('cleanupDuplicatePortalProfiles failed:', err);
      const cloudError = formatCloudSyncError(err);
      setLastCloudSyncError(cloudError);
      return { removed: staleAccessKeys.length, cloudSynced: false, cloudError };
    }
  }, [mode, portalProfiles, appendAudit]);

  const inviteAdminEmail = useCallback(
    async (
      rawEmail: string,
      note?: string,
      options?: {
        role?: UserRole;
        collectorZone?: string;
        allowedTabs?: ActiveTab[];
        permissions?: Partial<StaffPermissions>;
      }
    ) => {
      const email = normalizeAdminInviteEmail(rawEmail);
      if (!email) {
        throw new Error('يرجى إدخال بريد إلكتروني صحيح.');
      }
      const cleanNote = (note || '').trim().slice(0, 120);
      const normalized = normalizeStaffAccessUpdate({
        role: options?.role ?? 'admin',
        collectorZone: options?.collectorZone,
        allowedTabs: options?.allowedTabs,
        permissions: options?.permissions,
        disabled: false,
      });

      const actorUid = fbUser?.uid || userProfile?.uid;
      if (!actorUid) throw new Error('يجب تسجيل الدخول كمدير أولاً.');
      const payload: Record<string, unknown> = {
        email,
        invitedBy: actorUid,
        role: normalized.role,
        allowedTabs: normalized.allowedTabs,
        permissions: normalized.permissions,
        createdAt: serverTimestamp(),
      };
      if (cleanNote) payload.note = cleanNote;
      if (normalized.collectorZone) payload.collectorZone = normalized.collectorZone;
      await setDoc(doc(db, 'adminInvites', email), payload);

      // If this email already registered in users/{uid}, apply the assigned role & permissions immediately
      const existingMember = teamUsers.find((u) => u.email.trim().toLowerCase() === email);
      if (existingMember) {
        const userPatch: Record<string, unknown> = {
          role: normalized.role,
          allowedTabs: normalized.allowedTabs,
          permissions: normalized.permissions,
          disabled: false,
        };
        if (normalized.collectorZone) {
          userPatch.collectorZone = normalized.collectorZone;
        }
        await updateDoc(doc(db, 'users', existingMember.uid), userPatch).catch(() => undefined);
      }
      await appendAudit(
        'invite_staff',
        `دعوة واعتماد حساب ${email} بصلاحية ${ROLE_LABELS[normalized.role]} (${normalized.allowedTabs.length} أقسام)`
      );
    },
    [fbUser, userProfile, teamUsers, appendAudit]
  );

  const revokeAdminInvite = useCallback(
    async (rawEmail: string) => {
      const email = normalizeAdminInviteEmail(rawEmail);
      if (!email) return;
      await deleteDoc(doc(db, 'adminInvites', email));
      await appendAudit('revoke_admin_invite', `إلغاء دعوة الحساب: ${email}`);
    },
    [appendAudit]
  );

  const updateTeamUserPermissions = useCallback(
    async (uid: string, input: StaffAccessUpdateInput) => {
      if (!uid) return;
      const normalized = normalizeStaffAccessUpdate(input);
      const patch: Record<string, unknown> = {
        role: normalized.role,
        allowedTabs: normalized.allowedTabs,
        permissions: normalized.permissions,
        disabled: normalized.disabled,
        collectorZone: normalized.collectorZone,
      };
      await updateDoc(doc(db, 'users', uid), patch);
      await appendAudit(
        'update_user_permissions',
        `تحديث صلاحيات المستخدم ${uid} إلى ${ROLE_LABELS[normalized.role]} (${normalized.allowedTabs.length} أقسام${normalized.disabled ? ' - موقوف' : ''})`
      );
    },
    [appendAudit]
  );

  const setTeamUserRole = useCallback(
    async (uid: string, role: UserRole, collectorZone?: string) => {
      await updateTeamUserPermissions(uid, {
        role,
        collectorZone,
      });
    },
    [updateTeamUserPermissions]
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
    async (
      next: LocalAdminVault
    ): Promise<LocalAdminVault & { cloudSynced?: boolean; cloudError?: string }> => {
      const saved = saveLocalAdminVault(next);
      setAdminVault(saved);

      let vaultSynced = false;
      let cloudError: string | undefined;

      if (mode === 'firebase' && isAdmin) {
        try {
          const actor = fbUser?.email || userProfile?.email || 'admin';
          await setDoc(
            doc(db, 'adminVault', 'main'),
            sanitizeAdminVaultForCloud(saved, actor, serverTimestamp())
          );
          vaultSynced = true;
          setLastCloudSyncError(null);
        } catch (err) {
          console.error('saveAdminVault Firestore write failed:', err);
          cloudError = formatCloudSyncError(err);
          setLastCloudSyncError(cloudError);
        }
      }

      // Also mirror router host/port/URL into portalConfig/main
      const cfgRes = await savePortalConfig({
        ...portalConfig,
        routerHost: saved.mikrotikHost,
        routerApiPort: saved.mikrotikPort,
        usermanUrl: saved.usermanUrl,
      });

      return {
        ...saved,
        cloudSynced: vaultSynced && cfgRes.cloudSynced,
        cloudError: cloudError || cfgRes.cloudError,
      };
    },
    [mode, isAdmin, fbUser, userProfile, portalConfig, savePortalConfig]
  );

  const resetAdminVault = useCallback(
    async (clearCloud = false) => {
      const fresh = clearLocalAdminVault();
      setAdminVault(fresh);
      if (clearCloud && mode === 'firebase' && isAdmin) {
        try {
          await deleteDoc(doc(db, 'adminVault', 'main'));
        } catch (err) {
          console.warn('Could not delete cloud adminVault/main:', err);
        }
      }
    },
    [mode, isAdmin]
  );

  const pushAllLocalToFirebase = useCallback(async () => {
    if (mode === 'demo') {
      return {
        profilesSynced: portalProfiles.length,
        vaultSynced: false,
        configSynced: false,
        cloudSynced: false,
        cloudError: 'أنت في الوضع التجريبي — سجّل الدخول بحساب الإدارة لرفع البيانات إلى Firebase.',
      };
    }

    let vaultSynced = false;
    let configSynced = false;
    let profilesSynced = 0;
    const errors: string[] = [];

    // 1. Push Admin Vault (MikroTik & User Manager credentials)
    if (isAdminVaultConfigured(adminVault)) {
      try {
        const actor = fbUser?.email || userProfile?.email || 'admin';
        await setDoc(
          doc(db, 'adminVault', 'main'),
          sanitizeAdminVaultForCloud(adminVault, actor, serverTimestamp())
        );
        vaultSynced = true;
      } catch (err) {
        console.error('pushAllLocalToFirebase vault failed:', err);
        errors.push(formatCloudSyncError(err));
      }
    }

    // 2. Push Portal Config & Public Package Catalog
    const cfgRes = await savePortalConfig(portalConfig);
    configSynced = cfgRes.cloudSynced;
    if (cfgRes.cloudError) errors.push(cfgRes.cloudError);
    if (portalPackagesRef.current.length > 0) {
      const catRes = await savePortalPackages(portalPackagesRef.current);
      if (catRes.cloudError) errors.push(catRes.cloudError);
    }

    // 3. Push ALL local Portal Profiles (deduplicated & sanitized)
    const uniqueProfiles = findDuplicatePortalProfiles(portalProfiles).unique;
    if (uniqueProfiles.length > 0) {
      try {
        const validPayloads = uniqueProfiles
          .map((p) => sanitizePortalProfileForCloud(p, portalConfig, serverTimestamp()))
          .filter((x): x is NonNullable<typeof x> => x !== null);

        for (let i = 0; i < validPayloads.length; i += 350) {
          const chunk = validPayloads.slice(i, i + 350);
          const batch = writeBatch(db);
          for (const item of chunk) {
            batch.set(doc(db, 'portalProfiles', item.profile.accessKey), item.firestoreData);
          }
          await batch.commit();
          profilesSynced += chunk.length;
        }
        setCloudPortalSyncedCount(profilesSynced);
      } catch (err) {
        console.error('pushAllLocalToFirebase profiles failed:', err);
        errors.push(formatCloudSyncError(err));
      }
    }

    const cloudSynced = errors.length === 0 && (configSynced || vaultSynced || profilesSynced > 0);
    const cloudError = errors.length > 0 ? errors[0] : undefined;
    setLastCloudSyncError(cloudError || null);

    if (cloudSynced) {
      await appendAudit(
        'push_all_to_firebase',
        `رفع كامل إلى Firebase: ${profilesSynced} عميل${vaultSynced ? ' + بيانات الميكروتيك' : ''}`
      );
    }

    return {
      profilesSynced,
      vaultSynced,
      configSynced,
      cloudSynced,
      cloudError,
    };
  }, [mode, adminVault, portalConfig, portalProfiles, fbUser, userProfile, savePortalConfig, savePortalPackages, appendAudit]);

  const saveAppUpdatePolicy = useCallback(
    async (
      next: AppUpdatePolicy
    ): Promise<{ cloudSynced: boolean; cloudError?: string }> => {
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
        setLastCloudSyncError(null);
        await appendAudit(
          'update_app_policy',
          `تحديث سياسة الإصدارات: آخر نسخة v${sanitized.latestVersion}، أقل نسخة مسموحة v${sanitized.minSupportedVersion}`
        );
        return { cloudSynced: true };
      } catch (err) {
        console.error('saveAppUpdatePolicy Firestore write failed:', err);
        const cloudError = formatCloudSyncError(err);
        setLastCloudSyncError(cloudError);
        return { cloudSynced: false, cloudError };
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

  const isDemoCustomer = useMemo(
    () =>
      mode === 'customer' &&
      Boolean(customerProfile) &&
      demoPortalSeed.some(
        (p) =>
          p.accessKey === customerProfile?.accessKey ||
          (p.customerId === customerProfile?.customerId &&
            p.umUsername === customerProfile?.umUsername)
      ),
    [mode, customerProfile, demoPortalSeed]
  );

  const userPermissions = useMemo(() => resolveUserPermissions(userProfile), [userProfile]);
  const allowedTabs = useMemo(() => resolveUserAllowedTabs(userProfile), [userProfile]);

  const value = useMemo<NetWatchContextValue>(
    () => ({
      mode,
      authReady,
      user: userProfile,
      isAdmin,
      userPermissions,
      allowedTabs,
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
      isDemoCustomer,
      customerRefreshOrder,
      customerControlOrder,
      portalConfig,
      portalPackages,
      publicPortalCatalog,
      portalCatalogCloudSynced,
      portalCatalogLoading,
      portalCatalogError,
      portalProfiles,
      cloudPortalSyncedCount,
      lastCloudSyncError,
      adminVault,
      adminVaultCloudLoaded,
      saveAdminVault,
      resetAdminVault,
      pushAllLocalToFirebase,
      teamUsers,
      adminInvites,
      duplicatePortalCount,
      duplicateDeviceCount,
      loginWithEmail,
      loginWithGoogle,
      sendVerificationEmail,
      loginAsCustomer,
      updateCustomerLiveProfile,
      requestCustomerRefresh,
      refreshPublicPortalCatalog,
      requestCustomerPackageToggle,
      changeCustomerPortalPassword,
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
      updateTeamUserPermissions,
      savePortalConfig,
      savePortalPackages,
      syncCatalogFromMikrotikProfiles,
      savePortalProfile,
      resetCustomerPortalPassword,
      syncPortalProfilesBatch,
      cleanupDuplicatePortalProfiles,
      deletePortalProfile,
      autoSyncPrefs,
      autoSyncStatus,
      autoSyncSupported,
      androidBackgroundEnabled,
      setAndroidBackgroundEnabled,
      updateAutoSyncPrefs,
      runAutoSyncNow,
      appUpdatePolicy,
      saveAppUpdatePolicy,
    }),
    [
      mode,
      authReady,
      userProfile,
      isAdmin,
      userPermissions,
      allowedTabs,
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
      isDemoCustomer,
      customerRefreshOrder,
      customerControlOrder,
      portalConfig,
      portalPackages,
      publicPortalCatalog,
      portalCatalogCloudSynced,
      portalCatalogLoading,
      portalCatalogError,
      portalProfiles,
      cloudPortalSyncedCount,
      lastCloudSyncError,
      adminVault,
      adminVaultCloudLoaded,
      saveAdminVault,
      resetAdminVault,
      pushAllLocalToFirebase,
      teamUsers,
      adminInvites,
      duplicatePortalCount,
      duplicateDeviceCount,
      loginWithEmail,
      loginWithGoogle,
      sendVerificationEmail,
      loginAsCustomer,
      updateCustomerLiveProfile,
      requestCustomerRefresh,
      refreshPublicPortalCatalog,
      requestCustomerPackageToggle,
      changeCustomerPortalPassword,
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
      updateTeamUserPermissions,
      savePortalConfig,
      savePortalPackages,
      syncCatalogFromMikrotikProfiles,
      savePortalProfile,
      resetCustomerPortalPassword,
      syncPortalProfilesBatch,
      cleanupDuplicatePortalProfiles,
      deletePortalProfile,
      autoSyncPrefs,
      autoSyncStatus,
      autoSyncSupported,
      androidBackgroundEnabled,
      setAndroidBackgroundEnabled,
      updateAutoSyncPrefs,
      runAutoSyncNow,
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
