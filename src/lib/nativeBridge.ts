import { Capacitor, registerPlugin } from '@capacitor/core';
import type {
  MikrotikFullSnapshot,
  MikrotikProtocolMode,
  UserManLimitation,
  UserManProfile,
  UserManRouter,
  UserManSession,
  UserManSnapshot,
  UserManUser,
  UserManUserProfile,
} from '../data/mikrotikDemo';
import type { DeviceType } from '../types/netwatch';
import {
  formatV7UserComment,
  parseV7UserComment,
  splitFullNameForUserMan,
  type UserManUpsertSubscriberInput,
} from './usermanMeta';
import {
  extractMikrotikLoginForm,
  parseMikrotikUserPortalResponse,
  sanitizePortalUrl,
} from './customerPortal';
import {
  extractLatestV6PaymentByUser,
  pickEffectiveValidity,
  resolveMikrotikUserEndTime,
  selectBestV7UserProfiles,
} from './packageExpiry';

export interface NativeCommandSpec {
  path: string;
  args?: string[];
}

export interface NativeBatchItem {
  ok: boolean;
  rows?: Array<Record<string, string>>;
  error?: string;
}

export interface NativeDeviceProbe {
  ip: string;
  reachable: boolean;
  latencyMs: number;
  openPorts: number[];
  vendor: DeviceType;
  title: string;
  serverHeader: string;
  wwwAuth?: string;
  location?: string;
  webPort?: number;
  webHttps?: boolean;
}

interface MousaadNetworkPluginInterface {
  mikrotikBatch(options: {
    host: string;
    port: number;
    username: string;
    password: string;
    useTls: boolean;
    timeoutMs?: number;
    commands: NativeCommandSpec[];
  }): Promise<{ ok: boolean; results: NativeBatchItem[] }>;

  httpRequest(options: {
    url: string;
    method?: string;
    headers?: Record<string, string>;
    body?: string;
    timeoutMs?: number;
    followRedirects?: boolean;
  }): Promise<{
    status: number;
    body: string;
    serverHeader: string;
    wwwAuth?: string;
    location?: string;
    cookies?: string | string[];
  }>;

  probeDevice(options: {
    host: string;
    timeoutMs?: number;
    fetchBanner?: boolean;
  }): Promise<NativeDeviceProbe>;

  getLocalSubnet(): Promise<{ ip: string; subnetPrefix: string }>;

  scanSubnet(options: {
    subnetPrefix: string;
    startHost?: number;
    endHost?: number;
    timeoutMs?: number;
  }): Promise<{ ok: boolean; subnetPrefix: string; devices: NativeDeviceProbe[] }>;

  getAppInfo(): Promise<{ packageName: string; versionName: string; versionCode: number }>;

  downloadAndInstallApk(options: {
    url: string;
  }): Promise<{ ok: boolean; status: 'installer_opened' | 'needs_permission'; message: string }>;

  addListener(
    eventName: 'updateDownloadProgress',
    listenerFunc: (data: { percent: number; downloadedBytes: number; totalBytes: number }) => void
  ): Promise<{ remove: () => Promise<void> }>;

  setAuthStorage(options: { key: string; value: string }): Promise<{ ok: boolean }>;
  getAuthStorage(options: { key: string }): Promise<{ value: string }>;
  removeAuthStorage(options: { key: string }): Promise<{ ok: boolean }>;

  startBackgroundService(options?: {
    title?: string;
    body?: string;
  }): Promise<{ ok: boolean; running: boolean; enabled: boolean; batteryOptimizationIgnored: boolean }>;

  stopBackgroundService(): Promise<{
    ok: boolean;
    running: boolean;
    enabled: boolean;
    batteryOptimizationIgnored: boolean;
  }>;

  getBackgroundServiceStatus(): Promise<{
    running: boolean;
    enabled: boolean;
    batteryOptimizationIgnored: boolean;
    sdkInt: number;
  }>;

  requestBatteryOptimizationExemption(): Promise<{
    ok: boolean;
    batteryOptimizationIgnored: boolean;
  }>;

  showLocalNotification(options: {
    title: string;
    body: string;
    tag?: string;
    severity?: string;
  }): Promise<{ ok: boolean; notificationId?: number }>;

  getNotificationPermission(): Promise<{
    granted: boolean;
    denied: boolean;
    sdkInt: number;
  }>;

  requestNotificationPermission(): Promise<{
    granted: boolean;
    requested: boolean;
    sdkInt: number;
  }>;

  exitApp(): Promise<void>;
}

export const MousaadNetwork = registerPlugin<MousaadNetworkPluginInterface>('MousaadNetwork');

export function isNativeAndroidNetworkAvailable(): boolean {
  try {
    return Capacitor.isNativePlatform() && Capacitor.isPluginAvailable('MousaadNetwork');
  } catch {
    return false;
  }
}

export async function nativeExitApp(): Promise<void> {
  if (!isNativeAndroidNetworkAvailable()) return;
  try {
    await MousaadNetwork.exitApp();
  } catch {
    // Ignore on web
  }
}

export interface AndroidBackgroundStatus {
  running: boolean;
  enabled: boolean;
  batteryOptimizationIgnored: boolean;
  sdkInt: number;
}

export async function nativeStartBackgroundService(
  title?: string,
  body?: string
): Promise<AndroidBackgroundStatus | null> {
  if (!isNativeAndroidNetworkAvailable()) return null;
  try {
    const res = await MousaadNetwork.startBackgroundService({ title, body });
    return {
      running: Boolean(res.running),
      enabled: Boolean(res.enabled),
      batteryOptimizationIgnored: Boolean(res.batteryOptimizationIgnored),
      sdkInt: 0,
    };
  } catch {
    return null;
  }
}

export async function nativeStopBackgroundService(): Promise<void> {
  if (!isNativeAndroidNetworkAvailable()) return;
  try {
    await MousaadNetwork.stopBackgroundService();
  } catch {
    // Ignore on web
  }
}

export async function nativeGetBackgroundServiceStatus(): Promise<AndroidBackgroundStatus | null> {
  if (!isNativeAndroidNetworkAvailable()) return null;
  try {
    return await MousaadNetwork.getBackgroundServiceStatus();
  } catch {
    return null;
  }
}

export async function nativeRequestBatteryOptimizationExemption(): Promise<boolean> {
  if (!isNativeAndroidNetworkAvailable()) return false;
  try {
    const res = await MousaadNetwork.requestBatteryOptimizationExemption();
    return Boolean(res.batteryOptimizationIgnored);
  } catch {
    return false;
  }
}

export interface NativeMikrotikConfig {
  host: string;
  port: number;
  username: string;
  password: string;
  protocol: MikrotikProtocolMode;
}

export interface NativeUserManConfig {
  url: string;
  host: string;
  webPort: number;
  apiPort: number;
  basePath: string;
  useHttps: boolean;
  useApiTls: boolean;
  username: string;
  password: string;
  preferredVersion: 'auto' | 'v7' | 'v6';
  transport: 'api' | 'rest';
}

function parseBool(v: unknown): boolean {
  const s = String(v ?? '').trim().toLowerCase();
  return s === 'true' || s === 'yes' || s === '1';
}

function parseNum(v: unknown, fallback = 0): number {
  const raw = String(v ?? '').trim();
  if (!raw) return fallback;
  const cleaned = raw.replace(/[^0-9.\-]/g, '');
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : fallback;
}

function parseSignal(v: unknown): number | null {
  const s = String(v ?? '').trim();
  if (!s) return null;
  const m = /-?\d+/.exec(s);
  return m ? Number(m[0]) : null;
}

function makeBasicAuthHeader(username: string, password: string): string {
  const raw = `${username}:${password}`;
  try {
    const bytes = new TextEncoder().encode(raw);
    let bin = '';
    for (let i = 0; i < bytes.length; i++) {
      bin += String.fromCharCode(bytes[i]);
    }
    return `Basic ${btoa(bin)}`;
  } catch {
    return `Basic ${btoa(raw)}`;
  }
}

function sanitizeParam(v: unknown, maxLen = 128): string {
  return String(v ?? '').replace(/[\r\n\0]/g, ' ').trim().slice(0, maxLen);
}

async function runNativeRest(
  cfg: NativeMikrotikConfig,
  restPath: string,
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' = 'GET',
  bodyObj?: Record<string, unknown>
): Promise<Array<Record<string, string>>> {
  const scheme = cfg.protocol === 'rest-https' ? 'https' : 'http';
  const cleanPath = restPath.startsWith('/') ? restPath : `/${restPath}`;
  const url = `${scheme}://${cfg.host}:${cfg.port}/rest${cleanPath}`;
  const headers: Record<string, string> = {
    Authorization: makeBasicAuthHeader(cfg.username, cfg.password),
    Accept: 'application/json',
  };
  let body: string | undefined;
  if (bodyObj) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(bodyObj);
  }
  const res = await MousaadNetwork.httpRequest({ url, method, headers, body, timeoutMs: 9000 });
  if (res.status === 401 || res.status === 403) {
    throw new Error('اسم المستخدم أو كلمة المرور غير صحيحة في الميكروتيك (REST API).');
  }
  if (res.status < 200 || res.status >= 300) {
    throw new Error(`رفض الميكروتيك الطلب عبر REST (HTTP ${res.status}).`);
  }
  if (!res.body.trim()) return [];
  const parsed = JSON.parse(res.body);
  const arr = Array.isArray(parsed) ? parsed : [parsed];
  return arr.map((item) => {
    const rec: Record<string, string> = {};
    if (item && typeof item === 'object') {
      for (const [k, v] of Object.entries(item as Record<string, unknown>)) {
        rec[k] = v === null || v === undefined ? '' : String(v);
      }
    }
    return rec;
  });
}

async function runNativeBatch(
  cfg: NativeMikrotikConfig,
  commands: NativeCommandSpec[],
  timeoutMs = 12000
): Promise<NativeBatchItem[]> {
  if (cfg.protocol === 'rest-http' || cfg.protocol === 'rest-https') {
    const out: NativeBatchItem[] = [];
    for (const cmd of commands) {
      const restPath = cmd.path.replace(/\/print$/, '');
      try {
        const rows = await runNativeRest(cfg, restPath, 'GET');
        out.push({ ok: true, rows });
      } catch (err) {
        out.push({ ok: false, error: err instanceof Error ? err.message : 'REST error' });
      }
    }
    return out;
  }

  const resp = await MousaadNetwork.mikrotikBatch({
    host: cfg.host,
    port: cfg.port,
    username: cfg.username,
    password: cfg.password,
    useTls: cfg.protocol === 'api-ssl',
    timeoutMs,
    commands,
  });
  return resp.results ?? [];
}

export async function nativeFetchMikrotikSnapshot(
  cfg: NativeMikrotikConfig
): Promise<MikrotikFullSnapshot> {
  const cmds: NativeCommandSpec[] = [
    { path: '/system/identity/print' },
    { path: '/system/resource/print' },
    { path: '/system/routerboard/print' },
    { path: '/system/health/print' },
    { path: '/system/leds/print' },
    { path: '/interface/print' },
    { path: '/ip/address/print' },
    { path: '/ppp/active/print' },
    { path: '/ppp/secret/print' },
    { path: '/ppp/profile/print' },
    { path: '/ip/hotspot/active/print' },
    { path: '/ip/hotspot/user/print' },
    { path: '/ip/hotspot/user/profile/print' },
    { path: '/interface/wireless/registration-table/print' },
    { path: '/interface/wifi/registration-table/print' },
    { path: '/ip/dhcp-server/lease/print' },
    { path: '/queue/simple/print' },
    { path: '/log/print' },
  ];

  const results = await runNativeBatch(cfg, cmds, 15000);
  const rowsAt = (idx: number): Array<Record<string, string>> =>
    results[idx]?.ok && Array.isArray(results[idx].rows) ? results[idx].rows! : [];

  // Verify at least identity or resource succeeded
  if (!results[0]?.ok && !results[1]?.ok) {
    throw new Error(results[1]?.error || results[0]?.error || 'تعذر قراءة بيانات النظام من الميكروتيك.');
  }

  const idRows = rowsAt(0);
  const resRows = rowsAt(1);
  const rbRows = rowsAt(2);
  const healthRows = rowsAt(3);
  const ledRows = rowsAt(4);
  const ifaceRows = rowsAt(5);
  const ipRows = rowsAt(6);
  const pppActiveRows = rowsAt(7);
  const pppSecretRows = rowsAt(8);
  const pppProfileRows = rowsAt(9);
  const hsActiveRows = rowsAt(10);
  const hsUserRows = rowsAt(11);
  const hsProfileRows = rowsAt(12);
  const legacyWirelessRows = rowsAt(13);
  const wifiV7Rows = rowsAt(14);
  const wirelessRows = legacyWirelessRows.length > 0 ? legacyWirelessRows : wifiV7Rows;
  const dhcpRows = rowsAt(15);
  const queueRows = rowsAt(16);
  const logRows = rowsAt(17);

  // Live traffic rates on up to 6 running interfaces (keeps Android snapshot fast)
  const liveRates = new Map<string, { rxBps: number; txBps: number }>();
  if (cfg.protocol === 'api' || cfg.protocol === 'api-ssl') {
    const runningNames = ifaceRows
      .filter((r) => parseBool(r.running) && !parseBool(r.disabled) && r.name)
      .slice(0, 6)
      .map((r) => r.name);
    if (runningNames.length > 0) {
      try {
        const rateResults = await runNativeBatch(
          cfg,
          runningNames.map((name) => ({
            path: '/interface/monitor-traffic',
            args: [`=interface=${name}`, '=once='],
          })),
          10000
        );
        runningNames.forEach((name, i) => {
          const row = rateResults[i]?.rows?.[0];
          if (row) {
            liveRates.set(name, {
              rxBps: parseNum(row['rx-bits-per-second'], 0),
              txBps: parseNum(row['tx-bits-per-second'], 0),
            });
          }
        });
      } catch {
        // fallback gracefully to 0 bps
      }
    }
  }

  const r = resRows[0] ?? {};
  const totalMem = parseNum(r['total-memory'], 0);
  const freeMem = parseNum(r['free-memory'], 0);
  const memPct = totalMem > 0 ? Math.round(((totalMem - freeMem) / totalMem) * 1000) / 10 : 0;

  const rb = rbRows[0] ?? {};

  // Health supports both v6 single-row attributes and v7 name/value rows
  const health: Array<{ name: string; value: string; type: string }> = [];
  for (const h of healthRows) {
    if (h.name && h.value !== undefined) {
      health.push({ name: h.name, value: h.value, type: h.type || '' });
    } else {
      for (const [k, v] of Object.entries(h)) {
        if (k.startsWith('.') || !v) continue;
        health.push({ name: k, value: v, type: k.includes('temp') ? 'C' : k.includes('volt') ? 'V' : '' });
      }
    }
  }

  return {
    fetchedAt: new Date().toISOString(),
    protocol: cfg.protocol,
    host: cfg.host,
    identity: idRows[0]?.name || cfg.host,
    resource: {
      version: r.version || 'Unknown',
      boardName: r['board-name'] || 'MikroTik',
      architecture: r['architecture-name'] || '',
      cpu: r.cpu || '',
      cpuCount: parseNum(r['cpu-count'], 1),
      cpuLoad: parseNum(r['cpu-load'], 0),
      freeMemory: freeMem,
      totalMemory: totalMem,
      memPct,
      freeHddSpace: parseNum(r['free-hdd-space'], 0),
      totalHddSpace: parseNum(r['total-hdd-space'], 0),
      uptime: r.uptime || '0s',
    },
    routerboard: {
      model: rb.model || r['board-name'] || 'MikroTik',
      serialNumber: rb['serial-number'] || '',
      firmwareType: rb['firmware-type'] || '',
      currentFirmware: rb['current-firmware'] || '',
    },
    health,
    leds: ledRows.map((l, idx) => ({
      id: l['.id'] || String(idx),
      leds: l.leds || l.name || `led-${idx + 1}`,
      type: l.type || '',
      interfaceName: l.interface || '',
      disabled: parseBool(l.disabled),
    })),
    interfaces: ifaceRows.map((i, idx) => {
      const rates = liveRates.get(i.name || '');
      return {
        id: i['.id'] || String(idx),
        name: i.name || `if-${idx}`,
        type: i.type || 'ether',
        macAddress: i['mac-address'] || '',
        running: parseBool(i.running),
        disabled: parseBool(i.disabled),
        rxBytes: parseNum(i['rx-byte'], 0),
        txBytes: parseNum(i['tx-byte'], 0),
        rxBps: rates?.rxBps ?? 0,
        txBps: rates?.txBps ?? 0,
        linkDowns: parseNum(i['link-downs'], 0),
        comment: i.comment || '',
      };
    }),
    ipAddresses: ipRows.map((a, idx) => ({
      id: a['.id'] || String(idx),
      address: a.address || '',
      network: a.network || '',
      interfaceName: a.interface || '',
      disabled: parseBool(a.disabled),
      comment: a.comment || '',
    })),
    pppActive: pppActiveRows.map((p, idx) => ({
      id: p['.id'] || String(idx),
      name: p.name || '',
      service: p.service || 'pppoe',
      callerId: p['caller-id'] || '',
      address: p.address || '',
      uptime: p.uptime || '',
      encoding: p.encoding || '',
    })),
    pppSecrets: pppSecretRows.map((s, idx) => ({
      id: s['.id'] || String(idx),
      name: s.name || '',
      service: s.service || 'any',
      profile: s.profile || 'default',
      localAddress: s['local-address'] || '',
      remoteAddress: s['remote-address'] || '',
      disabled: parseBool(s.disabled),
      comment: s.comment || '',
      lastLoggedOut: s['last-logged-out'] || '',
    })),
    pppProfiles: pppProfileRows.map((p) => p.name).filter(Boolean),
    hotspotActive: hsActiveRows.map((h, idx) => ({
      id: h['.id'] || String(idx),
      user: h.user || '',
      address: h.address || '',
      macAddress: h['mac-address'] || '',
      server: h.server || '',
      uptime: h.uptime || '',
      bytesIn: parseNum(h['bytes-in'], 0),
      bytesOut: parseNum(h['bytes-out'], 0),
    })),
    hotspotUsers: hsUserRows.map((u, idx) => ({
      id: u['.id'] || String(idx),
      name: u.name || '',
      profile: u.profile || 'default',
      server: u.server || 'all',
      uptime: u.uptime || '',
      bytesIn: parseNum(u['bytes-in'], 0),
      bytesOut: parseNum(u['bytes-out'], 0),
      disabled: parseBool(u.disabled),
      comment: u.comment || '',
    })),
    hotspotProfiles: hsProfileRows.map((p) => p.name).filter(Boolean),
    wireless: wirelessRows.map((w, idx) => ({
      id: w['.id'] || String(idx),
      interfaceName: w.interface || '',
      macAddress: w['mac-address'] || '',
      signalDbm: parseSignal(w['signal-strength']),
      txRate: w['tx-rate'] || '',
      rxRate: w['rx-rate'] || '',
      ccq: w['tx-ccq'] ? parseNum(w['tx-ccq'], 0) : null,
      uptime: w.uptime || '',
      comment: w.comment || '',
    })),
    dhcpLeases: dhcpRows.map((d, idx) => ({
      id: d['.id'] || String(idx),
      address: d.address || '',
      macAddress: d['mac-address'] || '',
      hostName: d['host-name'] || '',
      server: d.server || '',
      status: d.status || '',
      dynamic: parseBool(d.dynamic),
      disabled: parseBool(d.disabled),
      expiresAfter: d['expires-after'] || '',
      comment: d.comment || '',
    })),
    queues: queueRows.map((q, idx) => ({
      id: q['.id'] || String(idx),
      name: q.name || '',
      target: q.target || '',
      maxLimit: q['max-limit'] || '',
      bytes: q.bytes || '',
      rate: q.rate || '',
      disabled: parseBool(q.disabled),
      comment: q.comment || '',
    })),
    logs: logRows.slice(-100).reverse().map((l, idx) => ({
      id: l['.id'] || String(idx),
      time: l.time || '',
      topics: l.topics || '',
      message: l.message || '',
    })),
  };
}

export async function nativeExecuteMikrotikAction(
  cfg: NativeMikrotikConfig,
  action: string,
  params: Record<string, unknown>
): Promise<{ message: string; snapshot: MikrotikFullSnapshot }> {
  const id = sanitizeParam(params.id, 64);
  let cmd: NativeCommandSpec;
  let message = 'تم تنفيذ الإجراء بنجاح.';

  switch (action) {
    case 'disconnect_ppp':
      cmd = { path: '/ppp/active/remove', args: [`=.id=${id}`] };
      message = 'تم قطع جلسة PPPoE بنجاح.';
      break;
    case 'toggle_ppp_secret': {
      const disable = Boolean(params.disabled);
      cmd = { path: '/ppp/secret/set', args: [`=.id=${id}`, `=disabled=${disable ? 'yes' : 'no'}`] };
      message = disable ? 'تم تعطيل حساب PPPoE.' : 'تم تفعيل حساب PPPoE.';
      break;
    }
    case 'add_ppp_secret':
      cmd = {
        path: '/ppp/secret/add',
        args: [
          `=name=${sanitizeParam(params.name, 64)}`,
          `=password=${sanitizeParam(params.password, 64)}`,
          `=profile=${sanitizeParam(params.profile || 'default', 64)}`,
          `=service=${sanitizeParam(params.service || 'pppoe', 32)}`,
          ...(params.comment ? [`=comment=${sanitizeParam(params.comment, 128)}`] : []),
        ],
      };
      message = 'تمت إضافة حساب PPPoE الجديد.';
      break;
    case 'delete_ppp_secret':
    case 'remove_ppp_secret':
      cmd = { path: '/ppp/secret/remove', args: [`=.id=${id}`] };
      message = 'تم حذف حساب PPPoE.';
      break;
    case 'disconnect_hotspot':
      cmd = { path: '/ip/hotspot/active/remove', args: [`=.id=${id}`] };
      message = 'تم قطع جلسة الهوتسبوت.';
      break;
    case 'toggle_hotspot_user': {
      const disable = Boolean(params.disabled);
      cmd = { path: '/ip/hotspot/user/set', args: [`=.id=${id}`, `=disabled=${disable ? 'yes' : 'no'}`] };
      message = disable ? 'تم تعطيل مستخدم الهوتسبوت.' : 'تم تفعيل مستخدم الهوتسبوت.';
      break;
    }
    case 'add_hotspot_user':
      cmd = {
        path: '/ip/hotspot/user/add',
        args: [
          `=name=${sanitizeParam(params.name, 64)}`,
          `=password=${sanitizeParam(params.password, 64)}`,
          `=profile=${sanitizeParam(params.profile || 'default', 64)}`,
          ...(params.comment ? [`=comment=${sanitizeParam(params.comment, 128)}`] : []),
        ],
      };
      message = 'تمت إضافة مستخدم هوتسبوت جديد.';
      break;
    case 'delete_hotspot_user':
    case 'remove_hotspot_user':
      cmd = { path: '/ip/hotspot/user/remove', args: [`=.id=${id}`] };
      message = 'تم حذف مستخدم الهوتسبوت.';
      break;
    case 'toggle_interface': {
      const disable = Boolean(params.disabled);
      cmd = { path: '/interface/set', args: [`=.id=${id}`, `=disabled=${disable ? 'yes' : 'no'}`] };
      message = disable ? 'تم تعطيل المنفذ.' : 'تم تفعيل المنفذ.';
      break;
    }
    case 'make_lease_static':
      cmd = { path: '/ip/dhcp-server/lease/make-static', args: [`=.id=${id}`] };
      message = 'تم تثبيت عنوان IP (Static Lease).';
      break;
    case 'delete_lease':
    case 'remove_lease':
      cmd = { path: '/ip/dhcp-server/lease/remove', args: [`=.id=${id}`] };
      message = 'تم حذف سجل DHCP Lease.';
      break;
    default:
      throw new Error('إجراء غير مدعوم.');
  }

  if (cfg.protocol === 'rest-http' || cfg.protocol === 'rest-https') {
    throw new Error('التعديلات المباشرة عبر الموبايل تعمل بأفضل شكل على بروتوكول RouterOS API (8728).');
  }

  const res = await runNativeBatch(cfg, [cmd]);
  if (!res[0]?.ok) {
    throw new Error(res[0]?.error || 'رفض الميكروتيك تنفيذ الإجراء.');
  }
  const snapshot = await nativeFetchMikrotikSnapshot(cfg);
  return { message, snapshot };
}

// =========================================================================
// Native User Manager (RouterOS v7 & v6 Auto-Detect + Full CRUD + Vouchers)
// =========================================================================

export function parseUserManUrlClient(rawUrl: string): {
  host: string;
  webPort: number;
  basePath: string;
  useHttps: boolean;
  normalizedUrl: string;
} {
  const trimmed = rawUrl.trim();
  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`;
  let parsed: URL;
  try {
    parsed = new URL(withScheme);
  } catch {
    throw new Error('صيغة رابط اليوزر مانجر غير صحيحة. مثال: http://192.168.88.1/userman');
  }
  const useHttps = parsed.protocol === 'https:';
  const webPort = parsed.port ? Number(parsed.port) : useHttps ? 443 : 80;
  const basePath = parsed.pathname && parsed.pathname !== '/' ? parsed.pathname.replace(/\/+$/, '') : '/userman';
  return {
    host: parsed.hostname,
    webPort,
    basePath,
    useHttps,
    normalizedUrl: `${parsed.protocol}//${parsed.hostname}${parsed.port ? `:${parsed.port}` : ''}${basePath}`,
  };
}

async function nativeProbeUrlReachable(url: string): Promise<boolean> {
  try {
    const res = await MousaadNetwork.httpRequest({ url, method: 'GET', timeoutMs: 3500 });
    return res.status >= 200 && res.status < 500;
  } catch {
    return false;
  }
}

function toUserManMkConfig(cfg: NativeUserManConfig, version?: 'v7' | 'v6'): NativeMikrotikConfig {
  const useRest = cfg.transport === 'rest' && version !== 'v6';
  return {
    host: cfg.host,
    port: useRest ? cfg.webPort : cfg.apiPort,
    username: cfg.username,
    password: cfg.password,
    protocol: useRest
      ? cfg.useHttps
        ? 'rest-https'
        : 'rest-http'
      : cfg.useApiTls
        ? 'api-ssl'
        : 'api',
  };
}

export async function nativeConnectUserManager(
  cfg: NativeUserManConfig
): Promise<{ version: 'v7' | 'v6'; webReachable: boolean; snapshot: UserManSnapshot }> {
  const webProbePromise = nativeProbeUrlReachable(cfg.url);
  let detectedVersion: 'v7' | 'v6' = 'v7';

  if (cfg.preferredVersion === 'v7' || cfg.preferredVersion === 'auto') {
    const v7Cfg = toUserManMkConfig(cfg, 'v7');
    const r7 = await runNativeBatch(v7Cfg, [{ path: '/user-manager/user/print', args: ['=count-only='] }], 10000);
    if (r7[0]?.ok) {
      detectedVersion = 'v7';
    } else if (cfg.preferredVersion === 'v7') {
      throw new Error(r7[0]?.error || 'تعذر قراءة اليوزر مانجر v7.');
    } else {
      const v6Cfg = toUserManMkConfig(cfg, 'v6');
      const r6 = await runNativeBatch(v6Cfg, [{ path: '/tool/user-manager/user/print', args: ['=count-only='] }], 10000);
      if (!r6[0]?.ok) {
        throw new Error(r6[0]?.error || r7[0]?.error || 'تعذر الاتصال باليوزر مانجر (v6 أو v7). تأكد من تفعيل حزمة User Manager ومنفذ API 8728.');
      }
      detectedVersion = 'v6';
    }
  } else {
    const v6Cfg = toUserManMkConfig(cfg, 'v6');
    const r6 = await runNativeBatch(v6Cfg, [{ path: '/tool/user-manager/user/print', args: ['=count-only='] }], 10000);
    if (!r6[0]?.ok) {
      throw new Error(r6[0]?.error || 'تعذر قراءة اليوزر مانجر v6.');
    }
    detectedVersion = 'v6';
  }

  const webReachable = await webProbePromise;
  const snapshot = await nativeFetchUserManagerSnapshot(cfg, detectedVersion, webReachable);
  return { version: detectedVersion, webReachable, snapshot };
}

export async function nativeFetchUserManagerSnapshot(
  cfg: NativeUserManConfig,
  version: 'v7' | 'v6',
  knownWebReachable?: boolean
): Promise<UserManSnapshot> {
  const mkCfg = toUserManMkConfig(cfg, version);
  const webProbePromise =
    knownWebReachable !== undefined ? Promise.resolve(knownWebReachable) : nativeProbeUrlReachable(cfg.url);
  const cmds: NativeCommandSpec[] =
    version === 'v7'
      ? [
          { path: '/user-manager/user/print' },
          { path: '/user-manager/profile/print' },
          { path: '/user-manager/user-profile/print' },
          { path: '/user-manager/session/print', args: ['?active=true'] },
          { path: '/user-manager/router/print' },
          { path: '/user-manager/limitation/print' },
          { path: '/user-manager/profile-limitation/print' },
        ]
      : [
          { path: '/tool/user-manager/user/print' },
          { path: '/tool/user-manager/profile/print' },
          { path: '/tool/user-manager/session/print', args: ['?active=true'] },
          { path: '/tool/user-manager/router/print' },
          { path: '/tool/user-manager/profile/limitation/print' },
          { path: '/tool/user-manager/profile/profile-limitation/print' },
          { path: '/tool/user-manager/payment/print' },
        ];

  const results = await runNativeBatch(mkCfg, cmds, 18000);
  const webReachable = await webProbePromise;
  const rowsAt = (idx: number): Array<Record<string, string>> =>
    results[idx]?.ok && Array.isArray(results[idx].rows) ? results[idx].rows! : [];

  const userRows = rowsAt(0);
  const profileRows = rowsAt(1);
  const userProfileRows = version === 'v7' ? rowsAt(2) : [];
  let sessionRows = version === 'v7' ? rowsAt(3) : rowsAt(2);
  if (version === 'v6' && sessionRows.length === 0) {
    // Some RouterOS v6 builds expect ?active=yes instead of ?active=true
    const yesFallback = await runNativeBatch(
      mkCfg,
      [{ path: '/tool/user-manager/session/print', args: ['?active=yes'] }],
      6000
    ).catch(() => []);
    if (yesFallback[0]?.ok && Array.isArray(yesFallback[0].rows)) {
      sessionRows = yesFallback[0].rows;
    }
  }
  const routerRows = version === 'v7' ? rowsAt(4) : rowsAt(3);
  const limitRows = version === 'v7' ? rowsAt(5) : rowsAt(4);
  const profLimRows = version === 'v7' ? rowsAt(6) : rowsAt(5);
  const paymentRows = version === 'v6' ? rowsAt(6) : [];

  const limitations: UserManLimitation[] = limitRows.map((lim, idx) => ({
    id: lim['.id'] || `uml-${idx}`,
    name: lim.name || '',
    owner: lim.owner || '',
    downloadLimit: parseNum(lim['download-limit'], 0),
    uploadLimit: parseNum(lim['upload-limit'], 0),
    transferLimit: parseNum(lim['transfer-limit'], 0),
    uptimeLimit: lim['uptime-limit'] || '',
    rateLimitRx: lim['rate-limit-rx'] || lim['rate-limit'] || '',
    rateLimitTx: lim['rate-limit-tx'] || '',
    groupName: lim['group-name'] || '',
    resetCountersInterval: lim['reset-counters-interval'] || '',
  }));

  const limByName = new Map<string, UserManLimitation>();
  for (const l of limitations) {
    if (l.name) limByName.set(l.name, l);
  }

  const limNameByProfile = new Map<string, string>();
  for (const pl of profLimRows) {
    const prof = pl.profile || '';
    const lim = pl.limitation || '';
    if (prof && lim) limNameByProfile.set(prof, lim);
  }

  const profiles: UserManProfile[] = profileRows.map((p, idx) => {
    const name = p.name || '';
    const linkedLimName = limNameByProfile.get(name) || p.limitation || name;
    const limObj = limByName.get(linkedLimName);
    const limRate =
      limObj && (limObj.rateLimitRx || limObj.rateLimitTx)
        ? `${limObj.rateLimitRx || '0'}/${limObj.rateLimitTx || '0'}`
        : '';
    return {
      id: p['.id'] || String(idx),
      name,
      nameForUsers: p['name-for-users'] || name,
      validity: p.validity || p['validity-time'] || 'غير محدد',
      price: parseNum(p.price, 0),
      startsWhen: p['starts-when'] || p['starts-at'] || 'assigned',
      rateLimit: p['rate-limit'] || limRate,
      overrideSharedUsers: p['override-shared-users'] || '',
      limitationName: limObj?.name || '',
      downloadLimit: limObj?.downloadLimit ?? 0,
      uploadLimit: limObj?.uploadLimit ?? 0,
      transferLimit: limObj?.transferLimit ?? 0,
      uptimeLimit: limObj?.uptimeLimit ?? '',
    };
  });

  const profileByName = new Map<string, UserManProfile>();
  const profileByNameLower = new Map<string, UserManProfile>();
  const profileValidityByName = new Map<string, string>();
  for (const p of profiles) {
    if (p.name) {
      const lower = p.name.trim().toLowerCase();
      profileByName.set(p.name, p);
      profileByNameLower.set(lower, p);
      const effVal = pickEffectiveValidity(p.validity, p.uptimeLimit);
      if (effVal) profileValidityByName.set(lower, effVal);
    }
  }

  const userProfiles: Array<UserManUserProfile & { startTime?: string }> = userProfileRows.map(
    (up, idx) => ({
      id: up['.id'] || `umup-${idx}`,
      user: up.user || '',
      profile: up.profile || '',
      state: up.state || '',
      endTime: up['end-time'] || up['till-time'] || '',
      startTime: up['start-time'] || '',
    })
  );

  const userProfileMap = selectBestV7UserProfiles(userProfiles, profileValidityByName);
  const latestV6PaymentByUser =
    version === 'v6' ? extractLatestV6PaymentByUser(paymentRows) : new Map<string, Date>();

  const users: UserManUser[] = userRows.map((u, idx) => {
    const name = u.name || u.username || '';
    const disabled = parseBool(u.disabled);
    const lowerName = name.trim().toLowerCase();
    const up = userProfileMap.get(lowerName);
    const assignedProfile = up?.profile || u['actual-profile'] || u.profile || '';
    const profObj =
      profileByName.get(assignedProfile) ||
      profileByNameLower.get(assignedProfile.trim().toLowerCase());
    const firstName = (u['first-name'] || '').trim();
    const lastName = (u['last-name'] || '').trim();
    const rawComment = (u.comment || '').trim();
    const parsedMeta = parseV7UserComment(rawComment);
    const nativePhone = (u.phone || '').trim();
    const nativeLocation = (u.location || '').trim();
    const fullName =
      [firstName, lastName].filter(Boolean).join(' ').trim() ||
      (u['full-name'] || '').trim() ||
      parsedMeta.fullName ||
      rawComment ||
      '';
    const phone = nativePhone || parsedMeta.phone;
    const location = nativeLocation || parsedMeta.location;
    const comment =
      rawComment.includes('TEL:') || rawComment.includes('LOC:') || rawComment.includes('NOTE:')
        ? parsedMeta.comment
        : rawComment;
    const endTime = resolveMikrotikUserEndTime({
      userRow: u,
      v7UserProfile: up,
      profileValidity: profObj?.validity || profObj?.uptimeLimit,
      latestV6Payment: latestV6PaymentByUser.get(lowerName) || null,
    });
    const stateRaw = (up?.state || '').toLowerCase();
    const state: 'active' | 'disabled' | 'expired' = disabled
      ? 'disabled'
      : stateRaw.includes('used') || stateRaw.includes('expired')
        ? 'expired'
        : 'active';

    return {
      id: u['.id'] || String(idx),
      name,
      password: u.password || '',
      firstName,
      lastName,
      fullName,
      phone,
      email: (u.email || '').trim(),
      location,
      group: u.group || u.customer || 'default',
      profile: assignedProfile,
      sharedUsers: parseNum(u['shared-users'], 1),
      disabled,
      uptimeUsed: u['uptime-used'] || u.uptime || '0s',
      downloadUsed: parseNum(u['download-used'], 0),
      uploadUsed: parseNum(u['upload-used'], 0),
      downloadLimit: profObj?.downloadLimit ?? 0,
      uploadLimit: profObj?.uploadLimit ?? 0,
      transferLimit: profObj?.transferLimit ?? 0,
      uptimeLimit: profObj?.uptimeLimit || profObj?.validity || '',
      rateLimit: profObj?.rateLimit || '',
      endTime,
      comment,
      state,
    };
  });

  // RouterOS v6 Binary API omits `till-time` from `/tool/user-manager/user/print`.
  // Probe candidate `/user` URLs directly (independent of `/userman` webReachable) and read `Till time`.
  if (version === 'v6') {
    const missingEnd = users.filter((u) => !u.endTime && u.name.trim() !== '');
    if (missingEnd.length > 0) {
      const candidateUrls: string[] = [];
      const addCand = (raw: string) => {
        const clean = raw.trim().replace(/\/+$/, '');
        if (clean && !candidateUrls.includes(clean)) candidateUrls.push(clean);
      };
      try {
        const parsedUrl = new URL(sanitizePortalUrl(cfg.url));
        const pathNoSlash = parsedUrl.pathname.replace(/\/+$/, '');
        if (/\/userman$/i.test(pathNoSlash)) {
          addCand(`${parsedUrl.origin}${pathNoSlash.replace(/\/userman$/i, '/user')}`);
        }
        addCand(`${parsedUrl.origin}/user`);
      } catch {
        // ignore URL parse error and fall back to host below
      }
      const cleanHost = String(cfg.host || '').trim();
      if (cleanHost) {
        const proto = cfg.useHttps ? 'https' : 'http';
        const defaultPort = cfg.useHttps ? 443 : 80;
        if (cfg.webPort && cfg.webPort !== defaultPort) {
          addCand(`${proto}://${cleanHost}:${cfg.webPort}/user`);
        }
        addCand(`http://${cleanHost}/user`);
      }

      let portalBase = '';
      for (const cand of candidateUrls) {
        const probe = await MousaadNetwork.httpRequest({
          url: cand,
          method: 'GET',
          followRedirects: true,
          timeoutMs: 2000,
        }).catch(() => null);
        if (probe && probe.status >= 200 && probe.status < 400) {
          portalBase = cand;
          break;
        }
      }

      if (portalBase) {
        const deadline = Date.now() + 8000;
        let nextIdx = 0;
        let aborted = false;
        const worker = async () => {
          while (!aborted && Date.now() < deadline) {
            const idx = nextIdx++;
            if (idx >= missingEnd.length) return;
            const u = missingEnd[idx];
            const res = await nativeFetchCustomerPortalUsage(portalBase, u.name, u.password || '');
            if (!res.reachable) {
              aborted = true;
              return;
            }
            if (res.authenticated && res.usage.endTime) {
              u.endTime = res.usage.endTime;
            }
          }
        };
        await Promise.all(Array.from({ length: Math.min(3, missingEnd.length) }, () => worker()));
      }
    }
  }

  const sessions: UserManSession[] = sessionRows.slice(-250).reverse().map((s, idx) => ({
    id: s['.id'] || String(idx),
    user: s.user || '',
    nasIp: s['nas-ip-address'] || s['nas-port-id'] || '',
    callingStationId: (s['calling-station-id'] || '').toUpperCase(),
    framedIp: s['user-ip'] || s['framed-ip-address'] || '',
    uptime: s.uptime || '',
    download: parseNum(s.download, 0),
    upload: parseNum(s.upload, 0),
    started: s.started || s['from-time'] || '',
    ended: s.ended || s['till-time'] || '',
    active: parseBool(s.active) || !s.ended,
  }));

  const routers: UserManRouter[] = routerRows.map((r, idx) => ({
    id: r['.id'] || String(idx),
    name: r.name || '',
    address: r.address || r['ip-address'] || '',
    coaPort: parseNum(r['coa-port'], 3799),
    disabled: parseBool(r.disabled),
  }));

  return {
    fetchedAt: new Date().toISOString(),
    url: cfg.url,
    version,
    webReachable,
    users,
    profiles,
    limitations,
    userProfiles,
    sessions,
    routers,
  };
}

function generateClientVouchers(count: number, prefix: string, len: number): Array<{ username: string; password: string }> {
  const safeCount = Math.max(1, Math.min(100, Math.floor(count)));
  const safeLen = Math.max(4, Math.min(16, Math.floor(len)));
  const cleanPrefix = prefix.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 12);
  const chars = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
  const randStr = (n: number) => {
    const arr = new Uint8Array(n);
    crypto.getRandomValues(arr);
    let out = '';
    for (let i = 0; i < n; i++) out += chars[arr[i] % chars.length];
    return out;
  };
  const used = new Set<string>();
  const out: Array<{ username: string; password: string }> = [];
  while (out.length < safeCount) {
    const username = `${cleanPrefix}${randStr(safeLen)}`;
    if (used.has(username)) continue;
    used.add(username);
    out.push({ username, password: randStr(Math.max(4, Math.min(8, safeLen))) });
  }
  return out;
}

export async function nativeExecuteUserManagerAction(
  cfg: NativeUserManConfig,
  version: 'v7' | 'v6',
  action: string,
  params: Record<string, unknown>
): Promise<{ message: string; generated?: Array<{ username: string; password: string }>; snapshot: UserManSnapshot }> {
  const mkCfg = toUserManMkConfig(cfg, version);
  const id = sanitizeParam(params.id, 64);
  const cmds: NativeCommandSpec[] = [];
  const v7OldProfileRemoveCmds: NativeCommandSpec[] = [];
  let message = 'تم تنفيذ التعديل في اليوزر مانجر.';
  let generated: Array<{ username: string; password: string }> | undefined;

  if (action === 'add_user') {
    const name = sanitizeParam(params.name, 64);
    const password = sanitizeParam(params.password, 64);
    const firstName = sanitizeParam(params.firstName, 64);
    const lastName = sanitizeParam(params.lastName, 64);
    const phone = sanitizeParam(params.phone, 40);
    const location = sanitizeParam(params.location, 80);
    const profile = sanitizeParam(params.profile, 64);
    const group = sanitizeParam(params.group || (version === 'v6' ? cfg.username : 'default'), 64);
    const shared = String(Math.max(1, Math.min(50, Number(params.sharedUsers || 1))));
    const rawComment = sanitizeParam(params.comment, 180);
    const ownerCombined = [firstName, lastName].filter(Boolean).join(' ').trim();
    const v7Comment = formatV7UserComment({
      fullName: ownerCombined,
      phone,
      location,
      comment: rawComment,
    });
    if (version === 'v7') {
      cmds.push({
        path: '/user-manager/user/add',
        args: [
          `=name=${name}`,
          `=password=${password}`,
          `=group=${group}`,
          `=shared-users=${shared}`,
          ...(v7Comment ? [`=comment=${v7Comment}`] : []),
        ],
      });
      if (profile) {
        cmds.push({ path: '/user-manager/user-profile/add', args: [`=user=${name}`, `=profile=${profile}`] });
      }
    } else {
      const effectiveV6Cust =
        !group || group.toLowerCase() === 'default' ? cfg.username || 'admin' : group;
      cmds.push({
        path: '/tool/user-manager/user/add',
        args: [
          `=username=${name}`,
          `=password=${password}`,
          `=customer=${effectiveV6Cust}`,
          `=shared-users=${shared}`,
          ...(firstName ? [`=first-name=${firstName}`] : []),
          ...(lastName ? [`=last-name=${lastName}`] : []),
          ...(phone ? [`=phone=${phone}`] : []),
          ...(location ? [`=location=${location}`] : []),
          ...(rawComment ? [`=comment=${rawComment}`] : []),
        ],
      });
      if (profile) {
        cmds.push({
          path: '/tool/user-manager/user/create-and-activate-profile',
          args: [`=numbers=${name}`, `=customer=${effectiveV6Cust}`, `=profile=${profile}`],
        });
      }
    }
    message = `تمت إضافة المشترك ${name}.`;
  } else if (action === 'edit_user' || action === 'update_user') {
    const name = sanitizeParam(params.name, 64);
    const password = sanitizeParam(params.password, 64);
    const firstName = params.firstName !== undefined ? sanitizeParam(params.firstName, 64) : undefined;
    const lastName = params.lastName !== undefined ? sanitizeParam(params.lastName, 64) : undefined;
    const phone = params.phone !== undefined ? sanitizeParam(params.phone, 40) : undefined;
    const location = params.location !== undefined ? sanitizeParam(params.location, 80) : undefined;
    const profile = sanitizeParam(params.profile, 64);
    const group = sanitizeParam(params.group, 64);
    const rawComment = params.comment !== undefined ? sanitizeParam(params.comment, 180) : undefined;
    const setArgs: string[] = [`=.id=${id}`];
    if (password) setArgs.push(`=password=${password}`);
    if (params.sharedUsers) setArgs.push(`=shared-users=${Number(params.sharedUsers)}`);
    if (version === 'v7') {
      if (group) setArgs.push(`=group=${group}`);
      const ownerCombined = [firstName, lastName].filter(Boolean).join(' ').trim();
      const v7Comment = formatV7UserComment({
        fullName: ownerCombined,
        phone,
        location,
        comment: rawComment,
      });
      if (v7Comment || rawComment !== undefined) setArgs.push(`=comment=${v7Comment}`);
    } else {
      if (firstName !== undefined) setArgs.push(`=first-name=${firstName}`);
      if (lastName !== undefined) setArgs.push(`=last-name=${lastName}`);
      if (phone !== undefined) setArgs.push(`=phone=${phone}`);
      if (location !== undefined) setArgs.push(`=location=${location}`);
      if (rawComment !== undefined) setArgs.push(`=comment=${rawComment}`);
    }

    cmds.push({
      path: version === 'v7' ? '/user-manager/user/set' : '/tool/user-manager/user/set',
      args: setArgs,
    });
    if (profile && name) {
      if (version === 'v7') {
        if (params.renewOnProfileChange && id) {
          cmds.push({ path: '/user-manager/user/reset-counters', args: [`=.id=${id}`] });
        }
        cmds.push({ path: '/user-manager/user-profile/add', args: [`=user=${name}`, `=profile=${profile}`] });
      } else {
        if (params.renewOnProfileChange) {
          cmds.push({
            path: '/tool/user-manager/user/clear-profiles',
            args: [`=numbers=${id || name}`],
          });
          cmds.push({
            path: '/tool/user-manager/user/reset-counters',
            args: [`=numbers=${id || name}`],
          });
        }
        const effectiveV6Cust =
          !group || group.toLowerCase() === 'default' ? cfg.username || 'admin' : group;
        const v6TargetNum = /^\d+$/.test(name) && id ? id : name;
        cmds.push({
          path: '/tool/user-manager/user/create-and-activate-profile',
          args: [`=numbers=${v6TargetNum}`, `=customer=${effectiveV6Cust}`, `=profile=${profile}`],
        });
      }
    }
    message = 'تم تحديث بيانات المشترك بنجاح.';
  } else if (action === 'toggle_user') {
    const disabled = Boolean(params.disabled);
    cmds.push({
      path: version === 'v7' ? '/user-manager/user/set' : '/tool/user-manager/user/set',
      args: [`=.id=${id}`, `=disabled=${disabled ? 'yes' : 'no'}`],
    });
    message = disabled ? 'تم تعطيل الحساب وفصل الجلسة النشطة.' : 'تم تفعيل الحساب.';
  } else if (action === 'delete_user') {
    cmds.push({
      path: version === 'v7' ? '/user-manager/user/remove' : '/tool/user-manager/user/remove',
      args: [`=.id=${id}`],
    });
    message = 'تم حذف الحساب نهائياً.';
  } else if (action === 'reset_counters') {
    const username = sanitizeParam(params.name || params.username, 64);
    const targetRef = id || username;
    if (version === 'v7') {
      cmds.push({
        path: '/user-manager/user/reset-counters',
        args: [`=.id=${id}`],
      });
    } else {
      cmds.push({
        path: '/tool/user-manager/user/reset-counters',
        args: [`=numbers=${targetRef}`],
      });
    }
    message = 'تم تصفير عدادات التحميل والرفع والوقت بنجاح.';
  } else if (action === 'renew_package') {
    const requestedUsername = sanitizeParam(params.name || params.username, 64);
    const requestedProfile = sanitizeParam(params.profile, 64);
    const rawGroup = sanitizeParam(params.group || '', 64);
    if (!id && !requestedUsername) throw new Error('معرّف أو اسم المشترك مطلوب للتجديد.');
    if (!requestedProfile) throw new Error('يرجى اختيار الباقة المطلوب تفعيلها.');

    // Pre-flight: verify the target profile exists in User Manager BEFORE touching subscriber profiles or counters
    let profRes: NativeBatchItem[];
    try {
      profRes = await runNativeBatch(mkCfg, [
        { path: version === 'v7' ? '/user-manager/profile/print' : '/tool/user-manager/profile/print' },
      ]);
    } catch {
      throw new Error(
        'تعذر قراءة قائمة الباقات من الميكروتيك للتحقق قبل التجديد — تم إيقاف العملية للحفاظ على باقة المشترك الحالية.'
      );
    }
    if (!profRes[0]?.ok) {
      throw new Error(
        profRes[0]?.error ||
          'تعذر قراءة قائمة الباقات من الميكروتيك للتحقق قبل التجديد — تم إيقاف العملية للحفاظ على باقة المشترك الحالية.'
      );
    }
    const profRows = profRes[0].rows ?? [];
    if (profRows.length === 0) {
      throw new Error(
        `لا توجد باقات معرّفة في اليوزر مانجر بالميكروتيك (تعذر التحقق من «${requestedProfile}») — تم إيقاف التجديد للحفاظ على باقة المشترك.`
      );
    }
    const wantedLower = requestedProfile.toLowerCase();
    const matchedProf =
      profRows.find((r) => String(r.name || '').trim().toLowerCase() === wantedLower) ||
      profRows.find((r) => String(r['name-for-users'] || '').trim().toLowerCase() === wantedLower);
    if (!matchedProf) {
      throw new Error(
        `الباقة «${requestedProfile}» غير موجودة في اليوزر مانجر بالميكروتيك — تم إيقاف التجديد للحفاظ على باقة المشترك الحالية.`
      );
    }
    const profile = String(matchedProf.name || requestedProfile).trim() || requestedProfile;
    const profileOwner = sanitizeParam(matchedProf.owner || '', 64);

    // Always inspect the user row on v6 (or when id is missing) so we know the exact .id,
    // exact username, and exact v6 customer owner before mutating anything.
    let effectiveId = id;
    let username = requestedUsername;
    let userCustomer = '';
    if (version === 'v6' || (!effectiveId && username)) {
      const uRes = await runNativeBatch(mkCfg, [
        { path: version === 'v7' ? '/user-manager/user/print' : '/tool/user-manager/user/print' },
      ]).catch(() => []);
      const foundU = (uRes[0]?.rows ?? []).find((u) => {
        const uId = String(u['.id'] || '').trim();
        const uName = String(u.username || u.name || '').trim();
        return (
          (effectiveId && uId === effectiveId) ||
          (username && uName.toLowerCase() === username.toLowerCase())
        );
      });
      if (foundU) {
        if (foundU['.id']) effectiveId = foundU['.id'];
        const exactName = String(foundU.username || foundU.name || '').trim();
        if (exactName) username = exactName;
        userCustomer = sanitizeParam(foundU.customer || '', 64);
      }
    }

    if (version === 'v7') {
      if (!effectiveId) {
        throw new Error(`لم يُعثر على المشترك (${username}) في User Manager v7.`);
      }
      // Capture old user-profile IDs first; add new profile BEFORE removing old ones
      // (cleanup runs below only after add succeeds) so a connection drop never strands the user.
      if (username) {
        const upRes = await runNativeBatch(mkCfg, [{ path: '/user-manager/user-profile/print' }]).catch(() => []);
        const upRows = upRes[0]?.rows ?? [];
        for (const row of upRows) {
          const upId = row['.id'];
          if (upId && String(row.user || '').toLowerCase() === username.toLowerCase()) {
            v7OldProfileRemoveCmds.push({ path: '/user-manager/user-profile/remove', args: [`=.id=${upId}`] });
          }
        }
      }
      cmds.push({ path: '/user-manager/user/reset-counters', args: [`=.id=${effectiveId}`] });
      cmds.push({ path: '/user-manager/user/set', args: [`=.id=${effectiveId}`, '=disabled=no'] });
      cmds.push({
        path: '/user-manager/user-profile/add',
        args: [`=user=${username || effectiveId}`, `=profile=${profile}`],
      });
    } else {
      // RouterOS v6 User Manager renewal:
      // 1. Clear old/expired profiles, reset counters, and ensure account is enabled
      const prepCmds: NativeCommandSpec[] = [
        {
          path: '/tool/user-manager/user/clear-profiles',
          args: [`=numbers=${effectiveId || username}`],
        },
        {
          path: '/tool/user-manager/user/reset-counters',
          args: [`=numbers=${effectiveId || username}`],
        },
      ];
      if (effectiveId) {
        prepCmds.push({
          path: '/tool/user-manager/user/set',
          args: [`=.id=${effectiveId}`, '=disabled=no'],
        });
      }
      await runNativeBatch(mkCfg, prepCmds).catch(() => undefined);

      // 2. Activate new profile with real customer owner + numbers fallback + actual-profile verification
      const customerCandidates: string[] = [];
      const addCust = (val: string) => {
        const clean = sanitizeParam(val, 64);
        if (!clean || clean.toLowerCase() === 'default') return;
        if (!customerCandidates.some((c) => c.toLowerCase() === clean.toLowerCase())) {
          customerCandidates.push(clean);
        }
      };
      addCust(userCustomer);
      addCust(profileOwner);
      addCust(rawGroup);
      addCust(cfg.username);
      addCust('admin');

      const isNumericUser = /^\d+$/.test(username);
      const numbersTargets: string[] = [];
      const addNum = (val: string) => {
        if (val && !numbersTargets.includes(val)) numbersTargets.push(val);
      };
      if (isNumericUser) {
        addNum(effectiveId);
        addNum(username);
      } else {
        addNum(username);
        addNum(effectiveId);
      }

      const verifyV6Active = async (): Promise<'verified' | 'empty' | 'unknown'> => {
        const checkRes = await runNativeBatch(mkCfg, [{ path: '/tool/user-manager/user/print' }]).catch(() => []);
        if (!checkRes[0]?.ok) return 'unknown';
        const row = (checkRes[0].rows ?? []).find((u) => {
          const uId = String(u['.id'] || '').trim();
          const uName = String(u.username || u.name || '').trim();
          return (
            (effectiveId && uId === effectiveId) ||
            (username && uName.toLowerCase() === username.toLowerCase())
          );
        });
        if (!row) return 'unknown';
        return String(row['actual-profile'] || row.profile || '').trim() ? 'verified' : 'empty';
      };

      const tried = new Set<string>();
      let activated = false;
      let lastActErr = '';
      const attemptActivate = async (numTarget: string, cust: string): Promise<boolean> => {
        const key = `${numTarget}::${cust.toLowerCase()}`;
        if (tried.has(key)) return false;
        tried.add(key);
        const res = await runNativeBatch(mkCfg, [
          {
            path: '/tool/user-manager/user/create-and-activate-profile',
            args: [`=customer=${cust}`, `=numbers=${numTarget}`, `=profile=${profile}`],
          },
        ]).catch((e) => [{ ok: false, error: e instanceof Error ? e.message : String(e) }]);
        if (!res[0]?.ok) {
          lastActErr = res[0]?.error || 'رفض الميكروتيك تفعيل الباقة.';
          return false;
        }
        const check = await verifyV6Active();
        if (check === 'verified' || check === 'unknown') {
          return true;
        }
        lastActErr = `لم يتم ربط الباقة (${profile}) بحساب المشترك على الميكروتيك.`;
        return false;
      };

      if (await attemptActivate(numbersTargets[0], customerCandidates[0])) {
        activated = true;
      } else {
        // Lazily read real customer logins from MikroTik v6 and retry alternate (numbers, customer) pairs
        const custRes = await runNativeBatch(mkCfg, [{ path: '/tool/user-manager/customer/print' }]).catch(() => []);
        for (const r of custRes[0]?.rows ?? []) {
          addCust(r.login || r.name || '');
        }
        for (const cust of customerCandidates) {
          if (activated) break;
          for (const numTarget of numbersTargets) {
            if (await attemptActivate(numTarget, cust)) {
              activated = true;
              break;
            }
          }
        }
      }

      if (!activated) {
        throw new Error(
          `فشل تفعيل الباقة الجديدة (${profile}) على الميكروتيك بعد تصفير العدادات: ${lastActErr || 'تحقق من مالك الباقة (customer)'}`
        );
      }
    }
    message = `تم تجديد الباقة (${profile}) وتصفير العدادات وتفعيلها بنجاح.`;
  } else if (action === 'generate_vouchers') {
    const count = Math.max(1, Math.min(50, Number(params.count || 5)));
    const prefix = sanitizeParam(params.prefix || 'MNA-', 12);
    const length = Math.max(4, Math.min(12, Number(params.length || 6)));
    const profile = sanitizeParam(params.profile, 64);
    const rawGroup = sanitizeParam(params.group || '', 64);
    const group =
      version === 'v6'
        ? !rawGroup || rawGroup.toLowerCase() === 'default'
          ? cfg.username || 'admin'
          : rawGroup
        : rawGroup || 'default';
    const comment = sanitizeParam(params.comment || 'Batch Vouchers', 100);
    generated = generateClientVouchers(count, prefix, length);
    for (const v of generated) {
      if (version === 'v7') {
        cmds.push({
          path: '/user-manager/user/add',
          args: [`=name=${v.username}`, `=password=${v.password}`, `=group=${group}`, `=comment=${comment}`],
        });
        if (profile) {
          cmds.push({ path: '/user-manager/user-profile/add', args: [`=user=${v.username}`, `=profile=${profile}`] });
        }
      } else {
        cmds.push({
          path: '/tool/user-manager/user/add',
          args: [
            `=username=${v.username}`,
            `=password=${v.password}`,
            `=customer=${group}`,
            `=comment=${comment}`,
          ],
        });
        if (profile) {
          cmds.push({
            path: '/tool/user-manager/user/create-and-activate-profile',
            args: [`=numbers=${v.username}`, `=customer=${group}`, `=profile=${profile}`],
          });
        }
      }
    }
    message = `تم إنشاء ${generated.length} كرت بنجاح.`;
  } else if (action === 'add_profile') {
    const name = sanitizeParam(params.name, 64);
    const display = sanitizeParam(params.nameForUsers || name, 64);
    const validity = sanitizeParam(params.validity || '30d', 32);
    const price = String(Math.max(0, Number(params.price || 0)));
    if (version === 'v7') {
      cmds.push({
        path: '/user-manager/profile/add',
        args: [`=name=${name}`, `=name-for-users=${display}`, `=validity=${validity}`, `=price=${price}`],
      });
    } else {
      cmds.push({
        path: '/tool/user-manager/profile/add',
        args: [`=name=${name}`, `=name-for-users=${display}`, `=validity=${validity}`, `=price=${price}`, `=owner=${cfg.username}`],
      });
    }
    message = `تمت إضافة الباقة ${name}.`;
  } else if (action === 'delete_profile') {
    cmds.push({
      path: version === 'v7' ? '/user-manager/profile/remove' : '/tool/user-manager/profile/remove',
      args: [`=.id=${id}`],
    });
    message = 'تم حذف الباقة.';
  } else if (action === 'kill_session' || action === 'close_session') {
    cmds.push({
      path: version === 'v7' ? '/user-manager/session/close-session' : '/tool/user-manager/session/close-session',
      args: [`=.id=${id}`],
    });
    message = 'تم إغلاق الجلسة النشطة.';
  } else {
    throw new Error('إجراء غير مدعوم في اليوزر مانجر.');
  }

  if (cmds.length > 0) {
    const results = await runNativeBatch(mkCfg, cmds);
    const criticalResult =
      action === 'renew_package' ? results[results.length - 1] : results[0];
    if (!criticalResult?.ok) {
      // Fallback for v6 reset_counters using username if .id was rejected
      const fallbackUser = sanitizeParam(params.name || params.username, 64);
      if (version === 'v6' && action === 'reset_counters' && fallbackUser && fallbackUser !== id) {
        const retry = await runNativeBatch(mkCfg, [
          { path: '/tool/user-manager/user/reset-counters', args: [`=numbers=${fallbackUser}`] },
        ]);
        if (!retry[0]?.ok) {
          throw new Error(retry[0]?.error || criticalResult?.error || 'رفض اليوزر مانجر تصفير العدادات.');
        }
      } else {
        throw new Error(criticalResult?.error || 'رفض اليوزر مانجر تنفيذ التعديل.');
      }
    }
  }

  // Clean up previous v7 user-profile assignments only AFTER the new profile was added successfully
  if (v7OldProfileRemoveCmds.length > 0) {
    await runNativeBatch(mkCfg, v7OldProfileRemoveCmds).catch(() => undefined);
  }

  // Mirror disabled state to matching local PPPoE secret & Hotspot user (best-effort, non-fatal)
  const targetUsername = sanitizeParam(params.name || params.username, 64);
  const shouldSyncLocalDisabled =
    Boolean(targetUsername) &&
    (action === 'toggle_user' ||
      action === 'renew_package' ||
      ((action === 'edit_user' || action === 'update_user') && params.disabled !== undefined));
  if (shouldSyncLocalDisabled) {
    try {
      const disabledVal = action === 'renew_package' ? 'no' : Boolean(params.disabled) ? 'yes' : 'no';
      const lowerUser = targetUsername.toLowerCase();
      const localScan = await runNativeBatch(mkCfg, [
        { path: '/ppp/secret/print' },
        { path: '/ip/hotspot/user/print' },
      ]);
      const localCmds: NativeCommandSpec[] = [];
      for (const row of localScan[0]?.rows ?? []) {
        if (row['.id'] && String(row.name || '').trim().toLowerCase() === lowerUser) {
          localCmds.push({ path: '/ppp/secret/set', args: [`=.id=${row['.id']}`, `=disabled=${disabledVal}`] });
        }
      }
      for (const row of localScan[1]?.rows ?? []) {
        const hsName = String(row.name || '').trim();
        if (
          row['.id'] &&
          hsName.toLowerCase() === lowerUser &&
          hsName.toLowerCase() !== 'default-trial'
        ) {
          localCmds.push({ path: '/ip/hotspot/user/set', args: [`=.id=${row['.id']}`, `=disabled=${disabledVal}`] });
        }
      }
      if (localCmds.length > 0) {
        await runNativeBatch(mkCfg, localCmds).catch(() => undefined);
      }
    } catch {
      // Non-fatal: router may use RADIUS/UserMan only without local PPP/Hotspot entries
    }
  }

  // Disconnect active PPPoE / Hotspot / UM sessions on disable, renew, reset_counters, or profile renewal
  const shouldKick =
    Boolean(targetUsername) &&
    ((action === 'toggle_user' && Boolean(params.disabled)) ||
      (action === 'renew_package' && params.disconnectSession !== false) ||
      (action === 'reset_counters' && params.disconnectSession !== false) ||
      ((action === 'edit_user' || action === 'update_user') && Boolean(params.renewOnProfileChange)));

  if (shouldKick) {
    try {
      const sessionScan = await runNativeBatch(mkCfg, [
        { path: '/ppp/active/print' },
        { path: '/ip/hotspot/active/print' },
        { path: version === 'v7' ? '/user-manager/session/print' : '/tool/user-manager/session/print' },
      ]);
      const lowerUser = targetUsername.toLowerCase();
      const kickCmds: NativeCommandSpec[] = [];
      let kickedCount = 0;

      for (const row of sessionScan[0]?.rows ?? []) {
        const sid = row['.id'];
        if (sid && String(row.name || '').trim().toLowerCase() === lowerUser) {
          kickCmds.push({ path: '/ppp/active/remove', args: [`=.id=${sid}`] });
          kickedCount += 1;
        }
      }
      for (const row of sessionScan[1]?.rows ?? []) {
        const sid = row['.id'];
        if (sid && String(row.user || '').trim().toLowerCase() === lowerUser) {
          kickCmds.push({ path: '/ip/hotspot/active/remove', args: [`=.id=${sid}`] });
          kickedCount += 1;
        }
      }
      for (const row of sessionScan[2]?.rows ?? []) {
        const sid = row['.id'];
        const isActive = parseBool(row.active) || !row.ended;
        if (sid && isActive && String(row.user || '').trim().toLowerCase() === lowerUser) {
          kickCmds.push({
            path: version === 'v7' ? '/user-manager/session/close-session' : '/tool/user-manager/session/close-session',
            args: [`=.id=${sid}`],
          });
        }
      }

      if (kickCmds.length > 0) {
        await runNativeBatch(mkCfg, kickCmds).catch(() => undefined);
      }
      if (kickedCount > 0 && action === 'renew_package') {
        const profName = sanitizeParam(params.profile, 64);
        message = `تم تجديد الباقة (${profName}) وتصفير العدادات وفصل ${kickedCount} جلسة نشطة ليبدأ العد فوراً.`;
      } else if (kickedCount > 0 && action === 'reset_counters') {
        message = `تم تصفير العدادات وفصل ${kickedCount} جلسة نشطة ليبدأ العد من الصفر.`;
      }
    } catch {
      // Non-fatal: user may not have an active session right now
    }
  }

  const snapshot = await nativeFetchUserManagerSnapshot(cfg, version);
  return { message, generated, snapshot };
}

/**
 * Persists one or more subscribers (phone, owner name, location, comment, password, enabled)
 * directly to MikroTik User Manager (v6 or v7) over native Android TCP sockets.
 */
export async function nativeSyncSubscribersToUserManager(
  cfg: NativeUserManConfig,
  subscribers: UserManUpsertSubscriberInput[]
): Promise<{
  version: 'v6' | 'v7';
  updated: number;
  created: number;
  failed: number;
  errors: string[];
  message: string;
}> {
  let version: 'v6' | 'v7' = cfg.preferredVersion === 'v7' ? 'v7' : 'v6';
  let mkCfg = toUserManMkConfig(cfg, version);

  if (cfg.preferredVersion === 'auto') {
    const probe = await runNativeBatch(toUserManMkConfig(cfg, 'v7'), [
      { path: '/user-manager/user/print' },
      { path: '/tool/user-manager/user/print' },
    ]);
    if (probe[0]?.ok) {
      version = 'v7';
    } else if (probe[1]?.ok) {
      version = 'v6';
    } else {
      throw new Error(probe[1]?.error || probe[0]?.error || 'تعذر الاتصال باليوزر مانجر على الميكروتيك.');
    }
    mkCfg = toUserManMkConfig(cfg, version);
  }

  const readBatch = await runNativeBatch(mkCfg, [
    { path: version === 'v7' ? '/user-manager/user/print' : '/tool/user-manager/user/print' },
    { path: version === 'v7' ? '/user-manager/profile/print' : '/tool/user-manager/profile/print' },
  ]);

  if (!readBatch[0]?.ok) {
    throw new Error(readBatch[0]?.error || 'تعذر قراءة قائمة المشتركين من اليوزر مانجر.');
  }

  const existingRows = readBatch[0].rows ?? [];
  const profileRows = readBatch[1]?.rows ?? [];

  const byUsername = new Map<string, Record<string, string>>();
  let detectedCustomer = cfg.username || 'admin';
  for (const row of existingRows) {
    const uname = String(row.username || row.name || '').trim();
    if (uname) byUsername.set(uname.toLowerCase(), row);
    if (version === 'v6' && row.customer && String(row.customer).trim()) {
      detectedCustomer = String(row.customer).trim();
    }
  }

  const validProfiles = new Set(
    profileRows.map((p) => String(p.name || '').trim()).filter(Boolean)
  );

  let updated = 0;
  let created = 0;
  let failed = 0;
  const errors: string[] = [];

  for (const sub of subscribers) {
    const targetName = sanitizeParam(sub.umUsername, 64);
    if (!targetName) continue;

    const prevName = sanitizeParam(sub.previousUsername, 64);
    const existing =
      byUsername.get(targetName.toLowerCase()) ||
      (prevName ? byUsername.get(prevName.toLowerCase()) : undefined);

    const split =
      sub.firstName !== undefined || sub.lastName !== undefined
        ? {
            firstName: sanitizeParam(sub.firstName, 64),
            lastName: sanitizeParam(sub.lastName, 64),
          }
        : splitFullNameForUserMan(sub.fullName);
    const phone = sanitizeParam(sub.phone, 40);
    const location = sanitizeParam(sub.location, 80);
    const comment = sanitizeParam(sub.comment, 180);
    const password = sanitizeParam(sub.umPassword, 64);
    const profileName = sanitizeParam(sub.profile, 64);
    const hasValidProfile = Boolean(profileName && validProfiles.has(profileName));

    try {
      if (existing) {
        const foundId = String(existing['.id'] || '');
        const existingUsername = String(existing.username || existing.name || targetName);
        if (version === 'v6') {
          const baseArgs = [
            `=first-name=${split.firstName}`,
            `=last-name=${split.lastName}`,
            `=phone=${phone}`,
            `=location=${location}`,
            `=comment=${comment}`,
          ];
          if (password && password !== String(existing.password || '')) {
            baseArgs.push(`=password=${password}`);
          }
          if (sub.enabled !== undefined) {
            baseArgs.push(`=disabled=${sub.enabled ? 'no' : 'yes'}`);
          }
          if (existingUsername.toLowerCase() !== targetName.toLowerCase()) {
            baseArgs.push(`=username=${targetName}`);
          }
          const primaryRef = foundId ? `=.id=${foundId}` : `=numbers=${existingUsername}`;
          const res = await runNativeBatch(mkCfg, [
            { path: '/tool/user-manager/user/set', args: [primaryRef, ...baseArgs] },
          ]);
          if (!res[0]?.ok) {
            const retry = await runNativeBatch(mkCfg, [
              { path: '/tool/user-manager/user/set', args: [`=numbers=${existingUsername}`, ...baseArgs] },
            ]);
            if (!retry[0]?.ok) {
              throw new Error(retry[0]?.error || res[0]?.error || 'تعذر تحديث المشترك.');
            }
          }
        } else {
          const v7Comment = formatV7UserComment({
            fullName: sub.fullName || [split.firstName, split.lastName].filter(Boolean).join(' '),
            phone,
            location,
            comment,
          });
          const args = [`=.id=${foundId}`, `=comment=${v7Comment}`];
          if (password && password !== String(existing.password || '')) {
            args.push(`=password=${password}`);
          }
          if (sub.enabled !== undefined) {
            args.push(`=disabled=${sub.enabled ? 'no' : 'yes'}`);
          }
          if (existingUsername.toLowerCase() !== targetName.toLowerCase()) {
            args.push(`=name=${targetName}`);
          }
          const res = await runNativeBatch(mkCfg, [{ path: '/user-manager/user/set', args }]);
          if (!res[0]?.ok) {
            throw new Error(res[0]?.error || 'تعذر تحديث المشترك.');
          }
        }
        if (sub.enabled !== undefined) {
          try {
            const disabledVal = sub.enabled ? 'no' : 'yes';
            const lowerTarget = targetName.toLowerCase();
            const localScan = await runNativeBatch(mkCfg, [
              { path: '/ppp/secret/print' },
              { path: '/ip/hotspot/user/print' },
            ]);
            const localCmds: NativeCommandSpec[] = [];
            for (const row of localScan[0]?.rows ?? []) {
              if (row['.id'] && String(row.name || '').trim().toLowerCase() === lowerTarget) {
                localCmds.push({
                  path: '/ppp/secret/set',
                  args: [`=.id=${row['.id']}`, `=disabled=${disabledVal}`],
                });
              }
            }
            for (const row of localScan[1]?.rows ?? []) {
              const hsName = String(row.name || '').trim();
              if (
                row['.id'] &&
                hsName.toLowerCase() === lowerTarget &&
                hsName.toLowerCase() !== 'default-trial'
              ) {
                localCmds.push({
                  path: '/ip/hotspot/user/set',
                  args: [`=.id=${row['.id']}`, `=disabled=${disabledVal}`],
                });
              }
            }
            if (localCmds.length > 0) {
              await runNativeBatch(mkCfg, localCmds).catch(() => undefined);
            }
          } catch {
            // Non-fatal
          }
        }
        if (sub.enabled === false) {
          try {
            const scan = await runNativeBatch(mkCfg, [
              { path: '/ppp/active/print' },
              { path: '/ip/hotspot/active/print' },
              { path: '/ip/hotspot/cookie/print' },
              { path: version === 'v7' ? '/user-manager/session/print' : '/tool/user-manager/session/print', args: ['?active=true'] },
            ]);
            const lowerTarget = targetName.toLowerCase();
            const kickCmds: NativeCommandSpec[] = [];
            for (const row of scan[0]?.rows ?? []) {
              if (row['.id'] && String(row.name || '').trim().toLowerCase() === lowerTarget) {
                kickCmds.push({ path: '/ppp/active/remove', args: [`=.id=${row['.id']}`] });
              }
            }
            for (const row of scan[1]?.rows ?? []) {
              if (row['.id'] && String(row.user || '').trim().toLowerCase() === lowerTarget) {
                kickCmds.push({ path: '/ip/hotspot/active/remove', args: [`=.id=${row['.id']}`] });
              }
            }
            for (const row of scan[2]?.rows ?? []) {
              if (row['.id'] && String(row.user || '').trim().toLowerCase() === lowerTarget) {
                kickCmds.push({ path: '/ip/hotspot/cookie/remove', args: [`=.id=${row['.id']}`] });
              }
            }
            for (const row of scan[3]?.rows ?? []) {
              const sid = row['.id'];
              const isAct = parseBool(row.active) || !row.ended;
              if (sid && isAct && String(row.user || '').trim().toLowerCase() === lowerTarget) {
                kickCmds.push({
                  path: version === 'v7' ? '/user-manager/session/close-session' : '/tool/user-manager/session/close-session',
                  args: [version === 'v6' ? `=numbers=${sid}` : `=.id=${sid}`],
                });
              }
            }
            if (kickCmds.length > 0) {
              await runNativeBatch(mkCfg, kickCmds).catch(() => undefined);
            }
          } catch {
            // Non-fatal
          }
        }
        updated += 1;
      } else {
        const finalPass = password || targetName;
        if (version === 'v6') {
          const addArgs = [
            `=customer=${detectedCustomer}`,
            `=username=${targetName}`,
            `=password=${finalPass}`,
            `=shared-users=${Math.max(1, Math.min(50, Number(sub.sharedUsers || 1)))}`,
            ...(split.firstName ? [`=first-name=${split.firstName}`] : []),
            ...(split.lastName ? [`=last-name=${split.lastName}`] : []),
            ...(phone ? [`=phone=${phone}`] : []),
            ...(location ? [`=location=${location}`] : []),
            ...(comment ? [`=comment=${comment}`] : []),
            ...(sub.enabled === false ? ['=disabled=yes'] : []),
          ];
          const addCmds: NativeCommandSpec[] = [
            { path: '/tool/user-manager/user/add', args: addArgs },
          ];
          if (hasValidProfile) {
            addCmds.push({
              path: '/tool/user-manager/user/create-and-activate-profile',
              args: [
                `=customer=${detectedCustomer}`,
                `=numbers=${targetName}`,
                `=profile=${profileName}`,
              ],
            });
          }
          const res = await runNativeBatch(mkCfg, addCmds);
          if (!res[0]?.ok) {
            throw new Error(res[0]?.error || 'تعذر إضافة المشترك.');
          }
        } else {
          const v7Comment = formatV7UserComment({
            fullName: sub.fullName || [split.firstName, split.lastName].filter(Boolean).join(' '),
            phone,
            location,
            comment,
          });
          const addArgs = [
            `=name=${targetName}`,
            `=password=${finalPass}`,
            '=group=default',
            `=shared-users=${Math.max(1, Math.min(50, Number(sub.sharedUsers || 1)))}`,
            ...(v7Comment ? [`=comment=${v7Comment}`] : []),
            ...(sub.enabled === false ? ['=disabled=yes'] : []),
          ];
          const addCmds: NativeCommandSpec[] = [
            { path: '/user-manager/user/add', args: addArgs },
          ];
          if (hasValidProfile) {
            addCmds.push({
              path: '/user-manager/user-profile/add',
              args: [`=user=${targetName}`, `=profile=${profileName}`],
            });
          }
          const res = await runNativeBatch(mkCfg, addCmds);
          if (!res[0]?.ok) {
            throw new Error(res[0]?.error || 'تعذر إضافة المشترك.');
          }
        }
        created += 1;
      }
    } catch (err) {
      failed += 1;
      errors.push(`${targetName}: ${err instanceof Error ? err.message : 'خطأ غير معروف'}`);
    }
  }

  const parts: string[] = [];
  if (updated > 0) parts.push(`تحديث ${updated}`);
  if (created > 0) parts.push(`إضافة ${created}`);
  if (failed > 0) parts.push(`فشل ${failed}`);
  const message =
    parts.length > 0
      ? `تم حفظ البيانات مباشرة في اليوزر مانجر بالميكروتيك (${parts.join(' · ')}).`
      : 'لا توجد تعديلات لحفظها في اليوزر مانجر.';

  return { version, updated, created, failed, errors, message };
}

// =========================================================================
// Native Network Probing & Subnet Scanning (MikroTik, Ubiquiti, DD-WRT, OpenWrt, etc.)
// =========================================================================

export async function nativeProbeDevice(host: string, timeoutMs = 1100): Promise<NativeDeviceProbe> {
  return MousaadNetwork.probeDevice({ host, timeoutMs, fetchBanner: true });
}

export async function nativeGetLocalSubnet(): Promise<{ ip: string; subnetPrefix: string }> {
  return MousaadNetwork.getLocalSubnet();
}

export async function nativeScanSubnet(
  subnetPrefix: string,
  startHost = 1,
  endHost = 254
): Promise<{ subnetPrefix: string; devices: NativeDeviceProbe[] }> {
  const res = await MousaadNetwork.scanSubnet({ subnetPrefix, startHost, endHost, timeoutMs: 420 });
  return { subnetPrefix: res.subnetPrefix || subnetPrefix, devices: res.devices || [] };
}

// =========================================================================
// Native CPE / Access Point Wi-Fi Inspector & Editor
// Supports MikroTik API, DD-WRT CGI, OpenWrt LuCI, Ubiquiti airOS, Classic TP-Link/Netis
// =========================================================================

export interface CpeWifiInfo {
  vendor: DeviceType;
  deviceName: string;
  model: string;
  ssid: string;
  wifiPassword: string;
  channel?: string;
  signalDbm?: string;
  canEditWifi: boolean;
  note?: string;
  internalMeta?: {
    mkWifiId?: string;
    mkSecProfileId?: string;
    openwrtToken?: string;
    openwrtSection?: string;
    ddwrtIface?: string;
  };
}

function buildWebBase(ip: string, port?: number, https?: boolean): string {
  const scheme = https ? 'https' : 'http';
  const p = port && port !== (https ? 443 : 80) ? `:${port}` : '';
  return `${scheme}://${ip}${p}`;
}

export async function nativeInspectCpeWifi(params: {
  ip: string;
  vendor: DeviceType;
  username: string;
  password: string;
  webPort?: number;
  webHttps?: boolean;
  apiPort?: number;
}): Promise<CpeWifiInfo> {
  const { ip, vendor, username, password, webPort, webHttps, apiPort } = params;
  const base = buildWebBase(ip, webPort || (webHttps ? 443 : 80), webHttps);
  const authHeader = makeBasicAuthHeader(username, password);

  // 1. MikroTik CPE via RouterOS API (8728)
  if (vendor === 'mikrotik' || apiPort === 8728) {
    try {
      const resp = await MousaadNetwork.mikrotikBatch({
        host: ip,
        port: apiPort || 8728,
        username,
        password,
        useTls: false,
        timeoutMs: 6000,
        commands: [
          { path: '/system/identity/print' },
          { path: '/system/resource/print' },
          { path: '/interface/wireless/print' },
          { path: '/interface/wireless/security-profiles/print' },
          { path: '/interface/wifi/print' },
        ],
      });
      const idRow = resp.results?.[0]?.rows?.[0] || {};
      const resRow = resp.results?.[1]?.rows?.[0] || {};
      const wlRow = resp.results?.[2]?.rows?.[0];
      const secRows = resp.results?.[3]?.rows || [];
      const wifi7Row = resp.results?.[4]?.rows?.[0];

      if (wlRow || wifi7Row || idRow.name) {
        const secName = wlRow?.['security-profile'] || 'default';
        const secObj = secRows.find((s) => s.name === secName) || secRows[0];
        return {
          vendor: 'mikrotik',
          deviceName: idRow.name || ip,
          model: resRow['board-name'] || 'MikroTik CPE',
          ssid: wlRow?.ssid || wifi7Row?.['configuration.ssid'] || '—',
          wifiPassword: secObj?.['wpa2-pre-shared-key'] || secObj?.['wpa-pre-shared-key'] || wifi7Row?.['security.passphrase'] || '',
          channel: wlRow?.frequency || '',
          canEditWifi: Boolean(wlRow?.['.id']),
          internalMeta: {
            mkWifiId: wlRow?.['.id'],
            mkSecProfileId: secObj?.['.id'],
          },
          note: wlRow ? 'متصل عبر RouterOS API — يمكنك قراءة وتعديل اسم الشبكة وكلمة السر مباشرة.' : 'تمت القراءة من الميكروتيك.',
        };
      }
    } catch (e) {
      if (vendor === 'mikrotik') {
        throw new Error(e instanceof Error ? e.message : 'تعذر الدخول على أكسيس الميكروتيك عبر API.');
      }
    }
  }

  // 2. DD-WRT via Basic Auth HTTP pages
  if (vendor === 'ddwrt') {
    const basicRes = await MousaadNetwork.httpRequest({
      url: `${base}/Wireless_Basic.asp`,
      method: 'GET',
      headers: { Authorization: authHeader },
      timeoutMs: 5000,
    });
    if (basicRes.status === 401 || basicRes.status === 403) {
      throw new Error('بيانات الدخول غير صحيحة لجهاز DD-WRT.');
    }
    const secRes = await MousaadNetwork.httpRequest({
      url: `${base}/WL_WPATable.asp`,
      method: 'GET',
      headers: { Authorization: authHeader },
      timeoutMs: 5000,
    }).catch(() => ({ status: 0, body: '', serverHeader: '' }));

    const ssidMatch =
      /name=["']wl0_ssid["'][^>]*value=["']([^"']*)["']/i.exec(basicRes.body) ||
      /value=["']([^"']*)["'][^>]*name=["']wl0_ssid["']/i.exec(basicRes.body) ||
      /wl0_ssid\s*=\s*['"]([^'"]+)['"]/i.exec(basicRes.body);
    const pskMatch =
      /name=["']wl0_wpa_psk["'][^>]*value=["']([^"']*)["']/i.exec(secRes.body) ||
      /value=["']([^"']*)["'][^>]*name=["']wl0_wpa_psk["']/i.exec(secRes.body);
    const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(basicRes.body);

    return {
      vendor: 'ddwrt',
      deviceName: titleMatch ? titleMatch[1].trim() : `DD-WRT (${ip})`,
      model: 'DD-WRT Access Point',
      ssid: ssidMatch ? ssidMatch[1] : 'غير مقروء',
      wifiPassword: pskMatch ? pskMatch[1] : '',
      canEditWifi: true,
      internalMeta: { ddwrtIface: 'wl0' },
      note: 'تمت القراءة من واجهة DD-WRT — يمكنك تعديل الـ SSID وكلمة مرور الواي فاي مباشرة.',
    };
  }

  // 3. OpenWrt via LuCI JSON-RPC
  if (vendor === 'openwrt') {
    const loginRes = await MousaadNetwork.httpRequest({
      url: `${base}/cgi-bin/luci/rpc/auth`,
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 1, method: 'login', params: [username, password] }),
      timeoutMs: 5000,
    });
    if (loginRes.status === 200 && loginRes.body.includes('result')) {
      const parsed = JSON.parse(loginRes.body);
      const token = parsed.result;
      if (!token) throw new Error('بيانات الدخول غير صحيحة لجهاز OpenWrt (LuCI).');
      const uciRes = await MousaadNetwork.httpRequest({
        url: `${base}/cgi-bin/luci/rpc/uci?auth=${encodeURIComponent(token)}`,
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: 2, method: 'get_all', params: ['wireless'] }),
        timeoutMs: 5000,
      });
      const uciData = JSON.parse(uciRes.body)?.result || {};
      let foundSection = '';
      let ssid = '';
      let wifiPassword = '';
      for (const [secKey, secVal] of Object.entries(uciData as Record<string, Record<string, string>>)) {
        if (secVal && secVal['.type'] === 'wifi-iface') {
          foundSection = secKey;
          ssid = secVal.ssid || '';
          wifiPassword = secVal.key || '';
          break;
        }
      }
      return {
        vendor: 'openwrt',
        deviceName: `OpenWrt (${ip})`,
        model: 'OpenWrt / LuCI',
        ssid: ssid || 'غير محدد',
        wifiPassword,
        canEditWifi: Boolean(foundSection),
        internalMeta: { openwrtToken: token, openwrtSection: foundSection },
        note: 'متصل عبر OpenWrt LuCI RPC — يمكنك قراءة وتعديل بيانات الواي فاي مباشرة.',
      };
    }
    throw new Error('لم يرد OpenWrt على واجهة LuCI RPC — تأكد من تثبيت luci-mod-rpc أو افتح صفحة الراوتر مباشرة.');
  }

  // 4. Ubiquiti airOS (/login.cgi + /status.cgi)
  if (vendor === 'ubnt') {
    const formBody = `username=${encodeURIComponent(username)}&password=${encodeURIComponent(password)}&uri=/status.cgi`;
    const loginRes = await MousaadNetwork.httpRequest({
      url: `${base}/login.cgi`,
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: formBody,
      followRedirects: false,
      timeoutMs: 5500,
    });
    const cookieHeader = Array.isArray(loginRes.cookies)
      ? loginRes.cookies.map((c) => c.split(';')[0]).join('; ')
      : String(loginRes.cookies || '').trim();
    const stRes = await MousaadNetwork.httpRequest({
      url: `${base}/status.cgi`,
      method: 'GET',
      headers: cookieHeader ? { Cookie: cookieHeader } : undefined,
      timeoutMs: 5500,
    });
    if (stRes.status === 200 && stRes.body.trim().startsWith('{')) {
      const st = JSON.parse(stRes.body);
      return {
        vendor: 'ubnt',
        deviceName: st?.host?.hostname || `Ubiquiti (${ip})`,
        model: st?.host?.devmodel || 'Ubiquiti airOS',
        ssid: st?.wireless?.essid || '—',
        wifiPassword: '',
        channel: st?.wireless?.frequency ? `${st.wireless.frequency} MHz` : '',
        signalDbm: st?.wireless?.signal !== undefined ? `${st.wireless.signal} dBm` : '',
        canEditWifi: false,
        note: 'تمت قراءة حالة Ubiquiti airOS (اسم الشبكة والإشارة). لتعديل كلمة المرور افتح واجهة airOS المباشرة.',
      };
    }
    throw new Error('تعذر تسجيل الدخول إلى Ubiquiti airOS — تحقق من اسم المستخدم وكلمة المرور أو استخدم الفتح المباشر.');
  }

  // 5. Classic TP-Link / Netis HTTP Basic Auth CGI
  const classicPaths =
    vendor === 'netis'
      ? ['/netcore_get.cgi', '/']
      : ['/userRpm/WlanNetworkRpm.htm', '/userRpm/WlanSecurityRpm.htm', '/'];
  const r1 = await MousaadNetwork.httpRequest({
    url: `${base}${classicPaths[0]}`,
    method: 'GET',
    headers: { Authorization: authHeader, Referer: `${base}/` },
    timeoutMs: 5000,
  });
  if (r1.status === 401 || r1.status === 403) {
    throw new Error('اسم المستخدم أو كلمة المرور غير صحيحة للأكسيس.');
  }
  let ssid = '';
  let wifiPassword = '';
  if (vendor === 'netis') {
    try {
      const parsed = JSON.parse(r1.body);
      ssid = parsed.wl_ssid || parsed.ssid || '';
      wifiPassword = parsed.wl_key || parsed.wl_wpa_psk || '';
    } catch {
      const m = /"wl_ssid"\s*:\s*"([^"]+)"/i.exec(r1.body);
      if (m) ssid = m[1];
      const p = /"wl_wpa_psk"\s*:\s*"([^"]*)"/i.exec(r1.body);
      if (p) wifiPassword = p[1];
    }
  } else {
    const arrMatch = /wlanPara\s*=\s*new\s+Array\(([\s\S]*?)\);/i.exec(r1.body);
    if (arrMatch) {
      const strings = Array.from(arrMatch[1].matchAll(/"([^"]*)"/g)).map((m) => m[1]);
      if (strings[0]) ssid = strings[0];
    }
    const r2 = await MousaadNetwork.httpRequest({
      url: `${base}/userRpm/WlanSecurityRpm.htm`,
      method: 'GET',
      headers: { Authorization: authHeader, Referer: `${base}/` },
      timeoutMs: 4500,
    }).catch(() => ({ status: 0, body: '', serverHeader: '' }));
    const secMatch = /wlanPara\s*=\s*new\s+Array\(([\s\S]*?)\);/i.exec(r2.body);
    if (secMatch) {
      const strings = Array.from(secMatch[1].matchAll(/"([^"]*)"/g)).map((m) => m[1]);
      const candidate = strings.find((s) => s.length >= 8 && !s.includes('http'));
      if (candidate) wifiPassword = candidate;
    }
  }

  return {
    vendor,
    deviceName: `${vendor.toUpperCase()} (${ip})`,
    model: vendor === 'tplink' ? 'TP-Link Router/AP' : vendor === 'netis' ? 'Netis Router/AP' : 'Network Access Point',
    ssid: ssid || 'يتطلب فتح واجهة المتصفح',
    wifiPassword,
    canEditWifi: false,
    note: ssid
      ? 'تمت قراءة بيانات الأكسيس. لتعديل كلمة المرور وحفظها بأمان على هذا الموديل، اضغط زر "فتح صفحة الراوتر المباشرة".'
      : 'هذا الموديل يستخدم تسجيل دخول مشفّر عبر المتصفح — اضغط زر "فتح صفحة الراوتر المباشرة" للدخول والتعديل فوراً.',
  };
}

export async function nativeUpdateCpeWifi(params: {
  ip: string;
  vendor: DeviceType;
  username: string;
  password: string;
  newSsid: string;
  newWifiPassword: string;
  webPort?: number;
  webHttps?: boolean;
  apiPort?: number;
  internalMeta?: CpeWifiInfo['internalMeta'];
}): Promise<string> {
  const { ip, vendor, username, password, newSsid, newWifiPassword, webPort, webHttps, apiPort, internalMeta } = params;
  const cleanSsid = sanitizeParam(newSsid, 32);
  const cleanPass = sanitizeParam(newWifiPassword, 63);
  if (!cleanSsid) throw new Error('اسم شبكة الواي فاي (SSID) مطلوب.');
  if (cleanPass && cleanPass.length < 8) throw new Error('كلمة سر الواي فاي يجب ألا تقل عن 8 أحرف.');

  // 1. MikroTik CPE update
  if (vendor === 'mikrotik' && internalMeta?.mkWifiId) {
    const cmds: NativeCommandSpec[] = [
      { path: '/interface/wireless/set', args: [`=.id=${internalMeta.mkWifiId}`, `=ssid=${cleanSsid}`] },
    ];
    if (cleanPass && internalMeta.mkSecProfileId) {
      cmds.push({
        path: '/interface/wireless/security-profiles/set',
        args: [
          `=.id=${internalMeta.mkSecProfileId}`,
          `=wpa2-pre-shared-key=${cleanPass}`,
          `=wpa-pre-shared-key=${cleanPass}`,
        ],
      });
    }
    const resp = await MousaadNetwork.mikrotikBatch({
      host: ip,
      port: apiPort || 8728,
      username,
      password,
      useTls: false,
      timeoutMs: 6000,
      commands: cmds,
    });
    if (!resp.results?.[0]?.ok) {
      throw new Error(resp.results?.[0]?.error || 'تعذر حفظ إعدادات الواي فاي على الميكروتيك.');
    }
    return 'تم تحديث اسم شبكة الواي فاي وكلمة السر على جهاز الميكروتيك بنجاح.';
  }

  // 2. DD-WRT CGI apply
  if (vendor === 'ddwrt') {
    const base = buildWebBase(ip, webPort || (webHttps ? 443 : 80), webHttps);
    const authHeader = makeBasicAuthHeader(username, password);
    const body = `submit_button=Wireless_Basic&action=ApplyTake&change_action=&wl0_ssid=${encodeURIComponent(cleanSsid)}${
      cleanPass ? `&wl0_wpa_psk=${encodeURIComponent(cleanPass)}` : ''
    }`;
    const res = await MousaadNetwork.httpRequest({
      url: `${base}/apply.cgi`,
      method: 'POST',
      headers: {
        Authorization: authHeader,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body,
      timeoutMs: 6000,
    });
    if (res.status < 200 || res.status >= 400) {
      throw new Error(`رفض جهاز DD-WRT التعديل (HTTP ${res.status}).`);
    }
    return 'تم إرسال تحديث الواي فاي إلى جهاز DD-WRT بنجاح.';
  }

  // 3. OpenWrt LuCI RPC commit
  if (vendor === 'openwrt' && internalMeta?.openwrtToken && internalMeta?.openwrtSection) {
    const base = buildWebBase(ip, webPort || (webHttps ? 443 : 80), webHttps);
    const tok = encodeURIComponent(internalMeta.openwrtToken);
    await MousaadNetwork.httpRequest({
      url: `${base}/cgi-bin/luci/rpc/uci?auth=${tok}`,
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: 10,
        method: 'set',
        params: ['wireless', internalMeta.openwrtSection, 'ssid', cleanSsid],
      }),
      timeoutMs: 5000,
    });
    if (cleanPass) {
      await MousaadNetwork.httpRequest({
        url: `${base}/cgi-bin/luci/rpc/uci?auth=${tok}`,
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: 11,
          method: 'set',
          params: ['wireless', internalMeta.openwrtSection, 'key', cleanPass],
        }),
        timeoutMs: 5000,
      });
    }
    await MousaadNetwork.httpRequest({
      url: `${base}/cgi-bin/luci/rpc/uci?auth=${tok}`,
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 12, method: 'commit', params: ['wireless'] }),
      timeoutMs: 5000,
    });
    return 'تم حفظ اسم الواي فاي وكلمة السر في OpenWrt بنجاح.';
  }

  throw new Error('هذا الموديل لا يدعم التعديل البرمجي المباشر؛ افتح صفحة الراوتر المباشرة لتعديل الواي فاي.');
}

// =========================================================================
// Native Customer Self-Service Auto-Login to MikroTik User Manager /user
// =========================================================================

export interface NativeCustomerLiveResult {
  reachable: boolean;
  authenticated: boolean;
  usage: {
    profile?: string;
    downloadUsed?: number;
    uploadUsed?: number;
    totalUsed?: number;
    transferLimit?: number;
    uptimeUsed?: string;
    uptimeLeft?: string;
    endTime?: string;
    online?: boolean;
  };
  error?: string;
}

export async function nativeFetchCustomerPortalUsage(
  portalUrl: string,
  umUsername: string,
  umPassword: string
): Promise<NativeCustomerLiveResult> {
  const baseUrl = sanitizePortalUrl(portalUrl);

  try {
    const mergeCookies = (existing: string, incoming: string[] | string | undefined): string => {
      const map = new Map<string, string>();
      for (const pair of existing.split(';')) {
        const eq = pair.indexOf('=');
        if (eq > 0) map.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim());
      }
      const list = Array.isArray(incoming) ? incoming : incoming ? [String(incoming)] : [];
      for (const c of list) {
        const first = c.split(';')[0] || '';
        const eq = first.indexOf('=');
        if (eq > 0) map.set(first.slice(0, eq).trim(), first.slice(eq + 1).trim());
      }
      return Array.from(map.entries())
        .map(([k, v]) => `${k}=${v}`)
        .join('; ');
    };

    // 1. GET the login page first to extract exact action URL, field names, hidden inputs (e.g. subs / public-id), and cookies
    let cookieHeader = '';
    const initRes = await MousaadNetwork.httpRequest({
      url: baseUrl,
      method: 'GET',
      followRedirects: true,
      timeoutMs: 5000,
    }).catch(() => null);

    if (initRes && initRes.status === 0) {
      return {
        reachable: false,
        authenticated: false,
        usage: {},
        error: 'تعذر الوصول إلى صفحة الراوتر المحلية — تأكد من اتصالك بشبكة الواي فاي.',
      };
    }

    if (initRes?.cookies) {
      cookieHeader = mergeCookies(cookieHeader, initRes.cookies);
    }

    const form = extractMikrotikLoginForm(initRes?.body || '', baseUrl);
    const params = new URLSearchParams();
    for (const [k, v] of Object.entries(form.hiddenFields)) {
      params.set(k, v);
    }
    params.set(form.userField, umUsername);
    params.set(form.passField, umPassword);
    if (form.userField !== 'login' && !params.has('login')) {
      params.set('login', umUsername);
    }

    // 2. Auto-submit login form to MikroTik User Manager /user (v6) or /um (v7)
    const loginHeaders: Record<string, string> = {
      'Content-Type': 'application/x-www-form-urlencoded',
      Referer: baseUrl,
    };
    if (cookieHeader) loginHeaders.Cookie = cookieHeader;

    const loginRes = await MousaadNetwork.httpRequest({
      url: form.actionUrl || baseUrl,
      method: 'POST',
      headers: loginHeaders,
      body: params.toString(),
      followRedirects: true,
      timeoutMs: 6000,
    });

    if (!loginRes || loginRes.status === 0) {
      return {
        reachable: false,
        authenticated: false,
        usage: {},
        error: 'تعذر الوصول إلى صفحة الراوتر المحلية — تأكد من اتصالك بشبكة الواي فاي.',
      };
    }

    cookieHeader = mergeCookies(cookieHeader, loginRes.cookies);
    let parsed = parseMikrotikUserPortalResponse(loginRes.body || '');
    const loginBodyLower = (loginRes.body || '').toLowerCase();
    const explicitlyNotKnown =
      parsed.authenticated && loginBodyLower.includes('till time') && loginBodyLower.includes('not known');

    // 3. If redirected or requires follow-up GET with session cookie, fetch status page (needed for v6 Till time)
    if (
      !explicitlyNotKnown &&
      (!parsed.authenticated || !parsed.usage.endTime || (!parsed.usage.downloadUsed && !parsed.usage.profile)) &&
      cookieHeader
    ) {
      const followUps = [baseUrl, `${baseUrl}?page=status`, `${baseUrl}/status`];
      for (const nextUrl of followUps) {
        const statusRes = await MousaadNetwork.httpRequest({
          url: nextUrl,
          method: 'GET',
          headers: { Cookie: cookieHeader, Referer: baseUrl },
          followRedirects: true,
          timeoutMs: 5000,
        }).catch(() => null);
        if (statusRes?.body) {
          cookieHeader = mergeCookies(cookieHeader, statusRes.cookies);
          const nextParsed = parseMikrotikUserPortalResponse(statusRes.body);
          if (nextParsed.authenticated) {
            parsed = {
              authenticated: true,
              usage: { ...parsed.usage, ...nextParsed.usage },
            };
            if (parsed.usage.endTime && (parsed.usage.downloadUsed !== undefined || parsed.usage.profile)) {
              break;
            }
          }
        }
      }
    }

    // 3. Fallback for RouterOS v7 JSON login (/um/api/login) if HTML form didn't match
    if (!parsed.authenticated) {
      const origin = new URL(baseUrl).origin;
      const v7Res = await MousaadNetwork.httpRequest({
        url: `${origin}/um/api/login`,
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: umUsername, password: umPassword }),
        timeoutMs: 5000,
      }).catch(() => null);
      if (v7Res && v7Res.status >= 200 && v7Res.status < 300) {
        const v7Cookie = Array.isArray(v7Res.cookies)
          ? v7Res.cookies.map((c) => c.split(';')[0]).join('; ')
          : String(v7Res.cookies || '').trim();
        const meRes = await MousaadNetwork.httpRequest({
          url: `${origin}/um/api/user`,
          method: 'GET',
          headers: v7Cookie ? { Cookie: v7Cookie } : undefined,
          timeoutMs: 5000,
        }).catch(() => null);
        if (meRes?.body) {
          const v7Parsed = parseMikrotikUserPortalResponse(meRes.body);
          if (v7Parsed.authenticated) {
            parsed = v7Parsed;
          }
        }
      }
    }

    return {
      reachable: true,
      authenticated: parsed.authenticated,
      usage: parsed.usage,
      error: parsed.authenticated
        ? undefined
        : 'تم الوصول لصفحة الميكروتيك لكن بيانات اليوزر مانجر لم تُقبل تلقائياً.',
    };
  } catch (err) {
    return {
      reachable: false,
      authenticated: false,
      usage: {},
      error: err instanceof Error ? err.message : 'تعذر الاتصال المباشر بصفحة الميكروتيك.',
    };
  }
}

// =========================================================================
// Native Android High-Priority Local Notifications
// =========================================================================

export async function nativeGetNotificationPermission(): Promise<{
  granted: boolean;
  denied: boolean;
  sdkInt: number;
} | null> {
  if (!isNativeAndroidNetworkAvailable()) return null;
  try {
    return await MousaadNetwork.getNotificationPermission();
  } catch {
    return null;
  }
}

export async function nativeRequestNotificationPermission(): Promise<{
  granted: boolean;
  requested: boolean;
  sdkInt: number;
} | null> {
  if (!isNativeAndroidNetworkAvailable()) return null;
  try {
    return await MousaadNetwork.requestNotificationPermission();
  } catch {
    return null;
  }
}

export async function nativeShowLocalNotification(opts: {
  title: string;
  body: string;
  tag?: string;
  severity?: string;
}): Promise<boolean> {
  if (!isNativeAndroidNetworkAvailable()) return false;
  try {
    const res = await MousaadNetwork.showLocalNotification({
      title: opts.title,
      body: opts.body,
      tag: opts.tag || '',
      severity: opts.severity || 'info',
    });
    return Boolean(res?.ok);
  } catch {
    return false;
  }
}


