import type { MikrotikFullSnapshot } from '../data/mikrotikDemo';
import type { Device, DeviceState, NetworkClient } from '../types/netwatch';

export interface MacCloneAlert {
  id: string;
  kind: 'duplicate_mac_multi_user' | 'multi_mac_same_user';
  severity: 'critical' | 'warning';
  mac?: string;
  username?: string;
  involvedUsers: string[];
  involvedMacs: string[];
  involvedIps: string[];
  detail: string;
}

export interface TowerSignalWarning {
  deviceId: string;
  deviceName: string;
  site: string;
  signalDbm: number | null;
  ccq: number | null;
  status: 'critical' | 'warning' | 'healthy';
  detail: string;
}

function normalizeMac(raw: string | undefined): string {
  const clean = String(raw || '').trim().toUpperCase();
  return /^([0-9A-F]{2}:){5}[0-9A-F]{2}$/.test(clean) ? clean : '';
}

/**
 * Detects MAC cloning and unauthorized multi-device account sharing across active PPPoE,
 * Hotspot, Wireless, and Fleet clients.
 */
export function detectMacCloningAndSharing(input: {
  snapshot?: MikrotikFullSnapshot | null;
  fleetClients?: NetworkClient[];
}): MacCloneAlert[] {
  const entries: Array<{ user: string; mac: string; ip: string }> = [];

  if (input.snapshot) {
    for (const p of input.snapshot.pppActive || []) {
      const mac = normalizeMac(p.callerId);
      if (mac || p.name) {
        entries.push({ user: p.name.trim(), mac, ip: p.address || '' });
      }
    }
    for (const h of input.snapshot.hotspotActive || []) {
      const mac = normalizeMac(h.macAddress);
      if (mac || h.user) {
        entries.push({ user: h.user.trim(), mac, ip: h.address || '' });
      }
    }
  }

  for (const c of input.fleetClients || []) {
    const mac = normalizeMac(c.mac);
    if (mac || c.name) {
      entries.push({ user: c.name.trim(), mac, ip: c.ip || '' });
    }
  }

  const macToUsers = new Map<string, Set<string>>();
  const macToIps = new Map<string, Set<string>>();
  const userToMacs = new Map<string, Set<string>>();
  const userToIps = new Map<string, Set<string>>();

  for (const e of entries) {
    if (e.mac && e.user) {
      if (!macToUsers.has(e.mac)) macToUsers.set(e.mac, new Set());
      macToUsers.get(e.mac)!.add(e.user);
      if (!macToIps.has(e.mac)) macToIps.set(e.mac, new Set());
      if (e.ip) macToIps.get(e.mac)!.add(e.ip);

      const uKey = e.user.toLowerCase();
      if (!userToMacs.has(uKey)) userToMacs.set(uKey, new Set());
      userToMacs.get(uKey)!.add(e.mac);
      if (!userToIps.has(uKey)) userToIps.set(uKey, new Set());
      if (e.ip) userToIps.get(uKey)!.add(e.ip);
    }
  }

  const alerts: MacCloneAlert[] = [];

  for (const [mac, users] of macToUsers.entries()) {
    if (users.size > 1) {
      const list = Array.from(users);
      const ips = Array.from(macToIps.get(mac) || []);
      alerts.push({
        id: `dup_mac_${mac}`,
        kind: 'duplicate_mac_multi_user',
        severity: 'critical',
        mac,
        involvedUsers: list,
        involvedMacs: [mac],
        involvedIps: ips,
        detail: `نفس عنوان MAC (${mac}) متصل بأكثر من حساب في نفس الوقت: ${list.join('، ')}`,
      });
    }
  }

  for (const [userKey, macs] of userToMacs.entries()) {
    if (macs.size > 1) {
      const list = Array.from(macs);
      const ips = Array.from(userToIps.get(userKey) || []);
      alerts.push({
        id: `multi_mac_${userKey}`,
        kind: 'multi_mac_same_user',
        severity: 'warning',
        username: userKey,
        involvedUsers: [userKey],
        involvedMacs: list,
        involvedIps: ips,
        detail: `الحساب (${userKey}) مفتوح من ${list.length} أجهزة مختلفة (MACs: ${list.join('، ')}) — احتمال مشاركة الحساب.`,
      });
    }
  }

  return alerts;
}

/**
 * Evaluates wireless tower / AP signal dBm and CCQ quality across fleet devices & live wireless stations.
 */
export function evaluateTowerSignalHealth(
  devices: Device[],
  deviceStates: Record<string, DeviceState>,
  signalThresholdDbm = -75,
  ccqThresholdPct = 70
): TowerSignalWarning[] {
  const warnings: TowerSignalWarning[] = [];

  for (const dev of devices) {
    const st = deviceStates[dev.id];
    if (!st) continue;
    const sig = typeof st.signalDbm === 'number' ? st.signalDbm : null;
    if (sig === null) continue;

    if (sig <= signalThresholdDbm - 8) {
      warnings.push({
        deviceId: dev.id,
        deviceName: dev.name,
        site: dev.site,
        signalDbm: sig,
        ccq: null,
        status: 'critical',
        detail: `إشارة ضعيفة جداً (${sig} dBm) على ${dev.name} — يحتاج إعادة توجيه الطبق أو فحص التشويش.`,
      });
    } else if (sig <= signalThresholdDbm) {
      warnings.push({
        deviceId: dev.id,
        deviceName: dev.name,
        site: dev.site,
        signalDbm: sig,
        ccq: null,
        status: 'warning',
        detail: `انخفاض الإشارة (${sig} dBm) دون الحد (${signalThresholdDbm} dBm) على ${dev.name}.`,
      });
    }
  }

  // Sort worst signal first
  return warnings.sort((a, b) => (a.signalDbm ?? 0) - (b.signalDbm ?? 0));
}

export function evaluateLiveWirelessCcq(
  snapshot: MikrotikFullSnapshot | null | undefined,
  signalThresholdDbm = -75,
  ccqThresholdPct = 70
): Array<{ mac: string; iface: string; signalDbm: number | null; ccq: number | null; severity: 'critical' | 'warning'; reason: string }> {
  if (!snapshot?.wireless?.length) return [];
  const out: Array<{ mac: string; iface: string; signalDbm: number | null; ccq: number | null; severity: 'critical' | 'warning'; reason: string }> = [];

  for (const w of snapshot.wireless) {
    const badSig = typeof w.signalDbm === 'number' && w.signalDbm <= signalThresholdDbm;
    const badCcq = typeof w.ccq === 'number' && w.ccq > 0 && w.ccq < ccqThresholdPct;
    if (!badSig && !badCcq) continue;
    const critical =
      (typeof w.signalDbm === 'number' && w.signalDbm <= signalThresholdDbm - 7) ||
      (typeof w.ccq === 'number' && w.ccq > 0 && w.ccq < ccqThresholdPct - 20);
    const reasons: string[] = [];
    if (badSig) reasons.push(`إشارة ${w.signalDbm} dBm`);
    if (badCcq) reasons.push(`CCQ ${w.ccq}%`);
    out.push({
      mac: w.macAddress,
      iface: w.interfaceName,
      signalDbm: w.signalDbm,
      ccq: w.ccq,
      severity: critical ? 'critical' : 'warning',
      reason: reasons.join(' · '),
    });
  }
  return out;
}
