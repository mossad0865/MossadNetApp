import type {
  Device,
  DeviceRole,
  DeviceState,
  DeviceStatus,
  DeviceType,
  NetworkClient,
  PollMode,
} from '../types/netwatch';

export function formatBps(bps: number | null | undefined): string {
  if (bps == null || !Number.isFinite(bps) || bps < 0) return '0 bps';
  if (bps >= 1_000_000_000) return `${(bps / 1_000_000_000).toFixed(2)} Gbps`;
  if (bps >= 1_000_000) return `${(bps / 1_000_000).toFixed(1)} Mbps`;
  if (bps >= 1_000) return `${(bps / 1_000).toFixed(0)} Kbps`;
  return `${Math.round(bps)} bps`;
}

export function formatBytes(bytes: number | null | undefined): string {
  if (bytes == null || !Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes >= 1_099_511_627_776) return `${(bytes / 1_099_511_627_776).toFixed(2)} TB`;
  if (bytes >= 1_073_741_824) return `${(bytes / 1_073_741_824).toFixed(2)} GB`;
  if (bytes >= 1_048_576) return `${(bytes / 1_048_576).toFixed(1)} MB`;
  if (bytes >= 1_024) return `${(bytes / 1_024).toFixed(0)} KB`;
  return `${Math.round(bytes)} B`;
}

export function formatUptime(seconds: number | null | undefined): string {
  if (seconds == null || !Number.isFinite(seconds) || seconds <= 0) return '—';
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const mins = Math.floor((seconds % 3600) / 60);
  if (days > 0) return `${days}ي ${hours}س`;
  if (hours > 0) return `${hours}س ${mins}د`;
  return `${mins}د`;
}

export function formatRelativeArabic(isoString: string | null | undefined, nowMs: number = Date.now()): string {
  if (!isoString) return '—';
  const ts = Date.parse(isoString);
  if (Number.isNaN(ts)) return '—';
  const diffSec = Math.max(0, Math.floor((nowMs - ts) / 1000));
  if (diffSec < 60) return `منذ ${diffSec} ث`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `منذ ${diffMin} د`;
  const diffHours = Math.floor(diffMin / 60);
  if (diffHours < 24) return `منذ ${diffHours} س`;
  const diffDays = Math.floor(diffHours / 24);
  return `منذ ${diffDays} يوم`;
}

export interface DebounceState {
  status: DeviceStatus;
  consecutiveFailures: number;
}

/**
 * Marks a device DOWN only after 3 consecutive failures, and UP after 1 success.
 */
export function evaluateDeviceDebounce(
  prev: DebounceState,
  pingSucceeded: boolean,
  failureThreshold: number = 3
): { next: DebounceState; changed: boolean } {
  if (pingSucceeded) {
    const changed = prev.status !== 'up';
    return {
      next: { status: 'up', consecutiveFailures: 0 },
      changed,
    };
  }
  const failures = prev.consecutiveFailures + 1;
  if (failures >= failureThreshold) {
    const changed = prev.status !== 'down';
    return {
      next: { status: 'down', consecutiveFailures: failures },
      changed,
    };
  }
  return {
    next: { status: prev.status, consecutiveFailures: failures },
    changed: false,
  };
}

/**
 * Computes interface bandwidth in bits/sec from SNMP octet counters,
 * handling 32-bit (2^32) and 64-bit (2^64) counter wrap-around.
 */
export function computeSnmpRateBps(
  prevOctets: number,
  currOctets: number,
  deltaSec: number,
  counterBits: 32 | 64 = 32
): number {
  if (deltaSec <= 0 || !Number.isFinite(prevOctets) || !Number.isFinite(currOctets)) {
    return 0;
  }
  let delta = currOctets - prevOctets;
  if (delta < 0) {
    const wrap = counterBits === 64 ? 2 ** 64 : 2 ** 32;
    delta += wrap;
  }
  return Math.max(0, Math.round((delta * 8) / deltaSec));
}

/**
 * Detects when a bulk number of clients on the same tower/AP drop offline together.
 */
export function detectBulkClientDrop(
  previousClients: NetworkClient[],
  currentClients: NetworkClient[],
  minDropCount: number = 5
): Array<{ deviceId: string; droppedCount: number }> {
  const prevOnlineByDevice = new Map<string, Set<string>>();
  for (const c of previousClients) {
    if (c.online) {
      if (!prevOnlineByDevice.has(c.deviceId)) prevOnlineByDevice.set(c.deviceId, new Set());
      prevOnlineByDevice.get(c.deviceId)!.add(c.id);
    }
  }

  const currOnlineByDevice = new Map<string, Set<string>>();
  for (const c of currentClients) {
    if (c.online) {
      if (!currOnlineByDevice.has(c.deviceId)) currOnlineByDevice.set(c.deviceId, new Set());
      currOnlineByDevice.get(c.deviceId)!.add(c.id);
    }
  }

  const drops: Array<{ deviceId: string; droppedCount: number }> = [];
  for (const [deviceId, prevSet] of prevOnlineByDevice.entries()) {
    const currSet = currOnlineByDevice.get(deviceId) ?? new Set<string>();
    let droppedCount = 0;
    for (const id of prevSet) {
      if (!currSet.has(id)) droppedCount += 1;
    }
    if (droppedCount >= minDropCount) {
      drops.push({ deviceId, droppedCount });
    }
  }
  return drops;
}

/**
 * Returns true if the local agent has not reported a heartbeat for > 120 seconds.
 */
export function isAgentHeartbeatStale(
  lastHeartbeatIso: string | null | undefined,
  nowMs: number = Date.now(),
  thresholdMs: number = 120_000
): boolean {
  if (!lastHeartbeatIso) return true;
  const ts = Date.parse(lastHeartbeatIso);
  if (Number.isNaN(ts)) return true;
  return nowMs - ts > thresholdMs;
}

const IPV4_REGEX =
  /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;
const IPV6_REGEX = /^[0-9a-fA-F:]{3,45}$/;

export interface DeviceFormInput {
  name: string;
  ip: string;
  type: DeviceType;
  role: DeviceRole;
  site: string;
  parentId?: string | null;
  pollMode: PollMode;
  enabled: boolean;
  maintenanceMode?: boolean;
  notes?: string;
  lat?: number;
  lng?: number;
}

export function validateDeviceInput(input: DeviceFormInput): string | null {
  const name = input.name.trim();
  const ip = input.ip.trim();
  const site = input.site.trim();

  if (!name || name.length > 100) {
    return 'اسم الجهاز مطلوب ويجب ألا يتجاوز 100 حرف.';
  }
  if (!ip || (!IPV4_REGEX.test(ip) && !(ip.includes(':') && IPV6_REGEX.test(ip)))) {
    return 'يرجى إدخال عنوان IP صحيح (مثل 10.10.1.1).';
  }
  if (!site || site.length > 80) {
    return 'اسم الموقع / البرج مطلوب ويجب ألا يتجاوز 80 حرفاً.';
  }
  if (input.notes && input.notes.length > 300) {
    return 'الملاحظات يجب ألا تتجاوز 300 حرف.';
  }
  return null;
}

export function filterDevices(
  devices: Device[],
  states: Record<string, DeviceState>,
  filters: {
    search: string;
    site: string;
    role: string;
    type: string;
    status: string;
  }
): Device[] {
  const q = filters.search.trim().toLowerCase();
  return devices.filter((d) => {
    if (filters.site !== 'all' && d.site !== filters.site) return false;
    if (filters.role !== 'all' && d.role !== filters.role) return false;
    if (filters.type !== 'all' && d.type !== filters.type) return false;
    if (filters.status !== 'all') {
      const st = states[d.id]?.status ?? 'unknown';
      if (st !== filters.status) return false;
    }
    if (q) {
      const hay = `${d.name} ${d.ip} ${d.site} ${d.type} ${d.role}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

export function filterClients(
  clients: NetworkClient[],
  filters: {
    search: string;
    kind: string;
    status: 'all' | 'online' | 'offline';
    weakSignalOnly: boolean;
    signalThresholdDbm: number;
  }
): NetworkClient[] {
  const q = filters.search.trim().toLowerCase();
  return clients.filter((c) => {
    if (filters.kind !== 'all' && c.kind !== filters.kind) return false;
    if (filters.status === 'online' && !c.online) return false;
    if (filters.status === 'offline' && c.online) return false;
    if (filters.weakSignalOnly) {
      if (c.signalDbm == null || c.signalDbm > filters.signalThresholdDbm) return false;
    }
    if (q) {
      const hay = `${c.name} ${c.ip} ${c.mac} ${c.profile}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

export function computeOverviewStats(
  devices: Device[],
  states: Record<string, DeviceState>
): {
  total: number;
  up: number;
  down: number;
  unknown: number;
  totalClients: number;
  totalRxBps: number;
  totalTxBps: number;
  avgLatencyMs: number;
} {
  let up = 0;
  let down = 0;
  let unknown = 0;
  let totalClients = 0;
  let totalRxBps = 0;
  let totalTxBps = 0;
  let latencySum = 0;
  let latencyCount = 0;

  const hasCore = devices.some((d) => d.role === 'core');

  for (const d of devices) {
    const st = states[d.id];
    const status = st?.status ?? 'unknown';
    if (status === 'up') up += 1;
    else if (status === 'down') down += 1;
    else unknown += 1;

    if (st) {
      if (!hasCore || d.role === 'core') {
        totalClients += st.clientsOnline || 0;
      }
      if (d.role === 'core') {
        totalRxBps += st.rxBps || 0;
        totalTxBps += st.txBps || 0;
      }
      if (status === 'up' && st.latencyMs > 0) {
        latencySum += st.latencyMs;
        latencyCount += 1;
      }
    }
  }

  return {
    total: devices.length,
    up,
    down,
    unknown,
    totalClients,
    totalRxBps,
    totalTxBps,
    avgLatencyMs: latencyCount > 0 ? Math.round((latencySum / latencyCount) * 10) / 10 : 0,
  };
}
