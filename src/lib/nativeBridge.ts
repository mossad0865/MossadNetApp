import { Capacitor, registerPlugin } from '@capacitor/core';
import type {
  MikrotikFullSnapshot,
  MikrotikProtocolMode,
  UserManProfile,
  UserManRouter,
  UserManSession,
  UserManSnapshot,
  UserManUser,
} from '../data/mikrotikDemo';
import type { DeviceType } from '../types/netwatch';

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
  }): Promise<{ status: number; body: string; serverHeader: string }>;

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
}

const MousaadNetwork = registerPlugin<MousaadNetworkPluginInterface>('MousaadNetwork');

export function isNativeAndroidNetworkAvailable(): boolean {
  try {
    return Capacitor.isNativePlatform() && Capacitor.isPluginAvailable('MousaadNetwork');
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
  commands: NativeCommandSpec[]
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
    timeoutMs: 10000,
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
    { path: '/ip/dhcp-server/lease/print' },
    { path: '/queue/simple/print' },
    { path: '/log/print' },
  ];

  const results = await runNativeBatch(cfg, cmds);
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
  const wirelessRows = rowsAt(13);
  const dhcpRows = rowsAt(14);
  const queueRows = rowsAt(15);
  const logRows = rowsAt(16);

  // Live traffic rates on up to 12 running interfaces over a quick second batch (API only)
  const liveRates = new Map<string, { rxBps: number; txBps: number }>();
  if (cfg.protocol === 'api' || cfg.protocol === 'api-ssl') {
    const runningNames = ifaceRows
      .filter((r) => parseBool(r.running) && !parseBool(r.disabled) && r.name)
      .slice(0, 12)
      .map((r) => r.name);
    if (runningNames.length > 0) {
      try {
        const rateResults = await runNativeBatch(
          cfg,
          runningNames.map((name) => ({
            path: '/interface/monitor-traffic',
            args: [`=interface=${name}`, '=once='],
          }))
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
  const webReachable = await nativeProbeUrlReachable(cfg.url);
  let detectedVersion: 'v7' | 'v6' = 'v7';

  if (cfg.preferredVersion === 'v7' || cfg.preferredVersion === 'auto') {
    const v7Cfg = toUserManMkConfig(cfg, 'v7');
    const r7 = await runNativeBatch(v7Cfg, [{ path: '/user-manager/user/print' }]);
    if (r7[0]?.ok) {
      detectedVersion = 'v7';
    } else if (cfg.preferredVersion === 'v7') {
      throw new Error(r7[0]?.error || 'تعذر قراءة اليوزر مانجر v7.');
    } else {
      const v6Cfg = toUserManMkConfig(cfg, 'v6');
      const r6 = await runNativeBatch(v6Cfg, [{ path: '/tool/user-manager/user/print' }]);
      if (!r6[0]?.ok) {
        throw new Error(r6[0]?.error || r7[0]?.error || 'تعذر الاتصال باليوزر مانجر (v6 أو v7). تأكد من تفعيل حزمة User Manager ومنفذ API 8728.');
      }
      detectedVersion = 'v6';
    }
  } else {
    const v6Cfg = toUserManMkConfig(cfg, 'v6');
    const r6 = await runNativeBatch(v6Cfg, [{ path: '/tool/user-manager/user/print' }]);
    if (!r6[0]?.ok) {
      throw new Error(r6[0]?.error || 'تعذر قراءة اليوزر مانجر v6.');
    }
    detectedVersion = 'v6';
  }

  const snapshot = await nativeFetchUserManagerSnapshot(cfg, detectedVersion, webReachable);
  return { version: detectedVersion, webReachable, snapshot };
}

export async function nativeFetchUserManagerSnapshot(
  cfg: NativeUserManConfig,
  version: 'v7' | 'v6',
  knownWebReachable?: boolean
): Promise<UserManSnapshot> {
  const mkCfg = toUserManMkConfig(cfg, version);
  const webReachable = knownWebReachable ?? (await nativeProbeUrlReachable(cfg.url));
  const cmds: NativeCommandSpec[] =
    version === 'v7'
      ? [
          { path: '/user-manager/user/print' },
          { path: '/user-manager/profile/print' },
          { path: '/user-manager/user-profile/print' },
          { path: '/user-manager/session/print' },
          { path: '/user-manager/router/print' },
          { path: '/user-manager/limitation/print' },
        ]
      : [
          { path: '/tool/user-manager/user/print' },
          { path: '/tool/user-manager/profile/print' },
          { path: '/tool/user-manager/user/print' },
          { path: '/tool/user-manager/session/print' },
          { path: '/tool/user-manager/router/print' },
          { path: '/tool/user-manager/profile/limitation/print' },
        ];

  const results = await runNativeBatch(mkCfg, cmds);
  const rowsAt = (idx: number): Array<Record<string, string>> =>
    results[idx]?.ok && Array.isArray(results[idx].rows) ? results[idx].rows! : [];

  const userRows = rowsAt(0);
  const profileRows = rowsAt(1);
  const userProfileRows = rowsAt(2);
  const sessionRows = rowsAt(3);
  const routerRows = rowsAt(4);
  const limitRows = rowsAt(5);

  const userProfileMap = new Map<string, { profile: string; state: string }>();
  if (version === 'v7') {
    for (const up of userProfileRows) {
      if (up.user) {
        userProfileMap.set(up.user, { profile: up.profile || '', state: up.state || '' });
      }
    }
  }

  const limitRateMap = new Map<string, string>();
  for (const lim of limitRows) {
    const name = lim.name || '';
    const rx = lim['rate-limit-rx'] || lim['rate-limit'] || '';
    const tx = lim['rate-limit-tx'] || '';
    const combined = rx && tx ? `${rx}/${tx}` : rx || tx;
    if (name && combined) limitRateMap.set(name, combined);
  }

  const users: UserManUser[] = userRows.map((u, idx) => {
    const name = u.name || u.username || '';
    const disabled = parseBool(u.disabled);
    const up = userProfileMap.get(name);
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
      group: u.group || u.customer || 'default',
      profile: up?.profile || u['actual-profile'] || u.profile || '',
      sharedUsers: parseNum(u['shared-users'], 1),
      disabled,
      uptimeUsed: u['uptime-used'] || u.uptime || '0s',
      downloadUsed: parseNum(u['download-used'], 0),
      uploadUsed: parseNum(u['upload-used'], 0),
      comment: u.comment || '',
      state,
    };
  });

  const profiles: UserManProfile[] = profileRows.map((p, idx) => {
    const name = p.name || '';
    return {
      id: p['.id'] || String(idx),
      name,
      nameForUsers: p['name-for-users'] || name,
      validity: p.validity || p['validity-time'] || 'غير محدد',
      price: parseNum(p.price, 0),
      startsWhen: p['starts-when'] || p['starts-at'] || 'assigned',
      rateLimit: p['rate-limit'] || limitRateMap.get(name) || '',
      overrideSharedUsers: p['override-shared-users'] || '',
    };
  });

  const sessions: UserManSession[] = sessionRows.slice(-200).reverse().map((s, idx) => ({
    id: s['.id'] || String(idx),
    user: s.user || '',
    nasIp: s['nas-ip-address'] || s['nas-port-id'] || '',
    callingStationId: s['calling-station-id'] || '',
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
  let message = 'تم تنفيذ التعديل في اليوزر مانجر.';
  let generated: Array<{ username: string; password: string }> | undefined;

  if (action === 'add_user') {
    const name = sanitizeParam(params.name, 64);
    const password = sanitizeParam(params.password, 64);
    const profile = sanitizeParam(params.profile, 64);
    const group = sanitizeParam(params.group || (version === 'v6' ? cfg.username : 'default'), 64);
    const shared = String(Math.max(1, Math.min(50, Number(params.sharedUsers || 1))));
    const comment = sanitizeParam(params.comment, 128);
    if (version === 'v7') {
      cmds.push({
        path: '/user-manager/user/add',
        args: [
          `=name=${name}`,
          `=password=${password}`,
          `=group=${group}`,
          `=shared-users=${shared}`,
          ...(comment ? [`=comment=${comment}`] : []),
        ],
      });
      if (profile) {
        cmds.push({ path: '/user-manager/user-profile/add', args: [`=user=${name}`, `=profile=${profile}`] });
      }
    } else {
      cmds.push({
        path: '/tool/user-manager/user/add',
        args: [
          `=username=${name}`,
          `=password=${password}`,
          `=customer=${group || cfg.username}`,
          `=shared-users=${shared}`,
          ...(comment ? [`=comment=${comment}`] : []),
        ],
      });
      if (profile) {
        cmds.push({
          path: '/tool/user-manager/user/create-and-activate-profile',
          args: [`=numbers=${name}`, `=customer=${group || cfg.username}`, `=profile=${profile}`],
        });
      }
    }
    message = `تمت إضافة المشترك ${name}.`;
  } else if (action === 'edit_user' || action === 'update_user') {
    const name = sanitizeParam(params.name, 64);
    const password = sanitizeParam(params.password, 64);
    const profile = sanitizeParam(params.profile, 64);
    const group = sanitizeParam(params.group, 64);
    const comment = sanitizeParam(params.comment, 128);
    const setArgs: string[] = [`=.id=${id}`];
    if (password) setArgs.push(`=password=${password}`);
    if (comment) setArgs.push(`=comment=${comment}`);
    if (params.sharedUsers) setArgs.push(`=shared-users=${Number(params.sharedUsers)}`);
    if (version === 'v7' && group) setArgs.push(`=group=${group}`);

    cmds.push({
      path: version === 'v7' ? '/user-manager/user/set' : '/tool/user-manager/user/set',
      args: setArgs,
    });
    if (profile && name) {
      if (version === 'v7') {
        cmds.push({ path: '/user-manager/user-profile/add', args: [`=user=${name}`, `=profile=${profile}`] });
      } else {
        cmds.push({
          path: '/tool/user-manager/user/create-and-activate-profile',
          args: [`=numbers=${name}`, `=customer=${group || cfg.username}`, `=profile=${profile}`],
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
    message = disabled ? 'تم تعطيل الحساب.' : 'تم تفعيل الحساب.';
  } else if (action === 'delete_user') {
    cmds.push({
      path: version === 'v7' ? '/user-manager/user/remove' : '/tool/user-manager/user/remove',
      args: [`=.id=${id}`],
    });
    message = 'تم حذف الحساب نهائياً.';
  } else if (action === 'reset_counters') {
    cmds.push({
      path: version === 'v7' ? '/user-manager/user/reset-counters' : '/tool/user-manager/user/clear-profiles',
      args: [`=.id=${id}`],
    });
    message = 'تم تصفير عدادات المشترك.';
  } else if (action === 'generate_vouchers') {
    const count = Math.max(1, Math.min(50, Number(params.count || 5)));
    const prefix = sanitizeParam(params.prefix || 'MNA-', 12);
    const length = Math.max(4, Math.min(12, Number(params.length || 6)));
    const profile = sanitizeParam(params.profile, 64);
    const group = sanitizeParam(params.group || (version === 'v6' ? cfg.username : 'default'), 64);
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
            `=customer=${group || cfg.username}`,
            `=comment=${comment}`,
          ],
        });
        if (profile) {
          cmds.push({
            path: '/tool/user-manager/user/create-and-activate-profile',
            args: [`=numbers=${v.username}`, `=customer=${group || cfg.username}`, `=profile=${profile}`],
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

  const results = await runNativeBatch(mkCfg, cmds);
  if (!results[0]?.ok) {
    throw new Error(results[0]?.error || 'رفض اليوزر مانجر تنفيذ التعديل.');
  }
  const snapshot = await nativeFetchUserManagerSnapshot(cfg, version);
  return { message, generated, snapshot };
}

// =========================================================================
// Native Network Probing & Subnet Scanning (MikroTik, Ubiquiti, DD-WRT, OpenWrt, etc.)
// =========================================================================

export async function nativeProbeDevice(host: string, timeoutMs = 900): Promise<NativeDeviceProbe> {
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
  const res = await MousaadNetwork.scanSubnet({ subnetPrefix, startHost, endHost, timeoutMs: 380 });
  return { subnetPrefix: res.subnetPrefix || subnetPrefix, devices: res.devices || [] };
}
