import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import {
  onAuthStateChanged,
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
import type {
  AgentCommand,
  AgentHeartbeat,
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
  TopologyLayout,
  UserProfile,
} from '../types/netwatch';
import { validateDeviceInput, type DeviceFormInput } from '../utils/metrics';

function toIso(val: unknown): string {
  if (!val) return new Date().toISOString();
  if (typeof val === 'string') return val;
  if (val instanceof Timestamp) return val.toDate().toISOString();
  if (typeof val === 'object' && val !== null && 'toDate' in val && typeof (val as { toDate: () => Date }).toDate === 'function') {
    return (val as { toDate: () => Date }).toDate().toISOString();
  }
  return new Date().toISOString();
}

function slugId(prefix: string): string {
  const rand = Math.random().toString(36).slice(2, 8);
  return `${prefix}-${Date.now().toString(36)}-${rand}`;
}

export interface NetWatchContextValue {
  mode: 'unauthenticated' | 'demo' | 'firebase';
  authReady: boolean;
  user: UserProfile | null;
  isAdmin: boolean;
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

  loginWithEmail: (email: string, password: string) => Promise<void>;
  loginWithGoogle: () => Promise<void>;
  enterDemoMode: () => void;
  logout: () => Promise<void>;

  saveDevice: (input: DeviceFormInput, existingId?: string) => Promise<void>;
  deleteDevice: (deviceId: string) => Promise<void>;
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
}

const NetWatchContext = createContext<NetWatchContextValue | null>(null);

const BOOTSTRAPPED_ADMIN_EMAIL = 'mohs76766@gmail.com';

export const NetWatchProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [mode, setMode] = useState<'unauthenticated' | 'demo' | 'firebase'>(() => {
    if (typeof window !== 'undefined') {
      const params = new URLSearchParams(window.location.search);
      if (params.get('autostart') === '1' || params.get('demo') === '1') {
        return 'demo';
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

  const [devices, setDevices] = useState<Device[]>(() => (mode === 'demo' ? DEMO_DEVICES : []));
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

  // Keep demo heartbeat fresh unless manually simulated offline
  useEffect(() => {
    if (mode !== 'demo') return;
    const id = window.setInterval(() => {
      setAgentHeartbeat((prev) => {
        if (!prev) return prev;
        // If user explicitly simulated offline (timestamp > 3 min old), keep it stale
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
        try {
          const userRef = doc(db, 'users', nextUser.uid);
          const snap = await getDoc(userRef);
          if (snap.exists()) {
            const data = snap.data();
            setUserProfile({
              uid: nextUser.uid,
              email: data.email || nextUser.email || '',
              displayName: data.displayName || nextUser.displayName || '',
              role: data.role === 'admin' ? 'admin' : 'viewer',
            });
          } else {
            const isBootAdmin =
              nextUser.emailVerified && nextUser.email === BOOTSTRAPPED_ADMIN_EMAIL;
            const role = isBootAdmin ? 'admin' : 'viewer';
            const profilePayload = {
              uid: nextUser.uid,
              email: nextUser.email || 'user@netwatch.local',
              displayName: nextUser.displayName || (nextUser.email?.split('@')[0] ?? 'مستخدم'),
              role,
              createdAt: serverTimestamp(),
            };
            try {
              await setDoc(userRef, profilePayload);
            } catch {
              // If user lacks write permission or email not verified, fall back gracefully
            }
            setUserProfile({
              uid: nextUser.uid,
              email: profilePayload.email,
              displayName: profilePayload.displayName,
              role,
            });
          }
          setMode('firebase');
        } catch (err) {
          console.error('Failed loading user profile:', err);
          setAuthError('تعذر قراءة صلاحيات الحساب من Firestore. تأكد من وجود وثيقة المستخدم.');
        }
      } else {
        setMode((prev) => (prev === 'demo' ? 'demo' : 'unauthenticated'));
      }
      setAuthReady(true);
    });
    return unsub;
  }, []);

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
          const list: Device[] = snap.docs.map((d) => {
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
          setDevices(list);
          setLoadingData(false);
        },
        (error) => handleFirestoreError(error, OperationType.LIST, 'devices')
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
          setDeviceStates(map);
        },
        (error) => handleFirestoreError(error, OperationType.LIST, 'deviceState')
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
        (error) => handleFirestoreError(error, OperationType.LIST, 'alerts')
      )
    );

    // 4. Clients (capped at 250 for quota efficiency)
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
        (error) => handleFirestoreError(error, OperationType.LIST, 'clients')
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
        (error) => handleFirestoreError(error, OperationType.LIST, 'commands')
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
        (error) => handleFirestoreError(error, OperationType.LIST, 'backups')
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
        (error) => handleFirestoreError(error, OperationType.LIST, 'audit')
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
        (error) => handleFirestoreError(error, OperationType.GET, 'settings/main')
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
        (error) => handleFirestoreError(error, OperationType.GET, 'topology/main')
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
        (error) => handleFirestoreError(error, OperationType.LIST, 'agentStatus')
      )
    );

    return () => {
      unsubs.forEach((u) => u());
    };
  }, [mode, authReady, fbUser]);

  const enterDemoMode = useCallback(() => {
    setAuthError(null);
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
    setMode('demo');
  }, []);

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
      } else if (msg.includes('invalid-credential') || msg.includes('wrong-password') || msg.includes('user-not-found')) {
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

  const logout = useCallback(async () => {
    if (mode === 'firebase') {
      await signOut(auth);
    }
    setUserProfile(null);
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
      } catch (error) {
        handleFirestoreError(error, OperationType.CREATE, `audit/${auditId}`);
      }
    },
    [mode, userProfile]
  );

  const saveDevice = useCallback(
    async (input: DeviceFormInput, existingId?: string) => {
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

      if (mode === 'demo') {
        const id = existingId || slugId('dev');
        const nowIso = new Date().toISOString();
        const saved: Device = { id, ...cleanPayload, updatedAt: nowIso };
        setDevices((prev) =>
          existingId ? prev.map((d) => (d.id === existingId ? saved : d)) : [saved, ...prev]
        );
        if (!existingId) {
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
        return;
      }

      const id = existingId || slugId('dev');
      const path = `devices/${id}`;
      try {
        if (existingId) {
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
          existingId ? 'edit_device' : 'add_device',
          `${existingId ? 'تعديل' : 'إضافة'} الجهاز ${cleanPayload.name} (${cleanPayload.ip})`
        );
      } catch (error) {
        handleFirestoreError(error, existingId ? OperationType.UPDATE : OperationType.CREATE, path);
      }
    },
    [mode, appendAudit]
  );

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
      } catch (error) {
        handleFirestoreError(error, OperationType.DELETE, `devices/${deviceId}`);
      }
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

        // Simulate Local Agent executing command within 700ms
        window.setTimeout(() => {
          setCommands((prev) =>
            prev.map((c) =>
              c.id === cmdId
                ? { ...c, status: 'done', result: 'تم تنفيذ الأمر بنجاح عبر الوكيل المحلي (وضع المحاكاة).' }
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

  const isAdmin = userProfile?.role === 'admin';

  const value = useMemo<NetWatchContextValue>(
    () => ({
      mode,
      authReady,
      user: userProfile,
      isAdmin,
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
      loginWithEmail,
      loginWithGoogle,
      enterDemoMode,
      logout,
      saveDevice,
      deleteDevice,
      toggleMaintenance,
      dispatchCommand,
      saveSettings,
      saveTopologyPositions,
      loadDeviceMetrics,
      applyLiveDeviceStates,
      simulateAgentOfflineToggle,
    }),
    [
      mode,
      authReady,
      userProfile,
      isAdmin,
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
      loginWithEmail,
      loginWithGoogle,
      enterDemoMode,
      logout,
      saveDevice,
      deleteDevice,
      toggleMaintenance,
      dispatchCommand,
      saveSettings,
      saveTopologyPositions,
      loadDeviceMetrics,
      applyLiveDeviceStates,
      simulateAgentOfflineToggle,
    ]
  );

  return <NetWatchContext.Provider value={value}>{children}</NetWatchContext.Provider>;
};

export function useNetWatch(): NetWatchContextValue {
  const ctx = useContext(NetWatchContext);
  if (!ctx) throw new Error('useNetWatch must be used inside NetWatchProvider');
  return ctx;
}
