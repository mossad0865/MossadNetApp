export type DeviceType = 'mikrotik' | 'ubnt' | 'cambium' | 'tplink' | 'openwrt' | 'ddwrt' | 'netis' | 'other';
export type DeviceRole = 'core' | 'tower' | 'ap' | 'cpe' | 'switch' | 'other';
export type PollMode = 'api' | 'snmp' | 'ping';
export type DeviceStatus = 'up' | 'down' | 'unknown';
export type ClientKind = 'pppoe' | 'hotspot' | 'wireless';
export type AlertLevel = 'info' | 'warning' | 'critical';
export type CommandType =
  | 'disconnect_client'
  | 'disable_client'
  | 'enable_client'
  | 'change_profile'
  | 'backup_now'
  | 'reboot_device';
export type CommandStatus = 'pending' | 'running' | 'done' | 'failed';
export type UserRole = 'admin' | 'viewer' | 'pending';
export type MetricRange = '1h' | '24h' | '7d';

export interface UserProfile {
  uid: string;
  email: string;
  displayName?: string;
  role: UserRole;
  createdAt?: string;
}

export interface AdminInvite {
  email: string;
  invitedBy: string;
  note?: string;
  createdAt?: string;
}

export interface Device {
  id: string;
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
  updatedAt?: string;
}

export interface DeviceState {
  deviceId: string;
  status: DeviceStatus;
  latencyMs: number;
  packetLoss: number;
  cpu?: number | null;
  memPct?: number | null;
  temp?: number | null;
  uptimeSec?: number | null;
  rxBps: number;
  txBps: number;
  signalDbm?: number | null;
  noiseDbm?: number | null;
  ccq?: number | null;
  clientsOnline: number;
  lastSeen: string;
  since: string;
}

export interface MetricPoint {
  ts: number; // unix seconds
  latencyMs: number;
  packetLoss?: number;
  cpu?: number;
  memPct?: number;
  rxBps: number;
  txBps: number;
  downsampled?: boolean;
}

export interface NetworkClient {
  id: string;
  deviceId: string;
  name: string;
  kind: ClientKind;
  ip: string;
  mac: string;
  profile: string;
  uptime: string;
  signalDbm?: number | null;
  ccq?: number | null;
  online: boolean;
  disabled: boolean;
  rxBytes: number;
  txBytes: number;
  updatedAt: string;
}

export interface NetworkAlert {
  id: string;
  ts: string;
  deviceId: string;
  deviceName?: string;
  site?: string;
  level: AlertLevel;
  kind: string;
  message: string;
  resolvedAt?: string | null;
}

export interface AgentCommand {
  id: string;
  type: CommandType;
  deviceId: string;
  params: Record<string, string | number | boolean>;
  status: CommandStatus;
  result?: string;
  requestedBy: string;
  createdAt: string;
}

export interface BackupRecord {
  id: string;
  deviceId: string;
  deviceName?: string;
  ts: string;
  filename: string;
  kind: 'export' | 'binary';
  sizeBytes: number;
}

export interface NetworkSettings {
  cpuThresholdPct: number;
  signalThresholdDbm: number;
  latencyThresholdMs: number;
  packetLossThresholdPct: number;
  trafficSaturationPct: number;
  bulkDropCount: number;
  pingIntervalSec: number;
  snmpIntervalSec: number;
  apiIntervalSec: number;
  telegramEnabled: boolean;
  dailySummaryHour: number;
  fcmEnabled: boolean;
  updatedAt?: string;
}

export interface AuditEntry {
  id: string;
  ts: string;
  user: string;
  userId: string;
  action: string;
  detail: string;
}

export interface AgentHeartbeat {
  agentId: string;
  hostname: string;
  version: string;
  mode: 'live' | 'demo';
  paused: boolean;
  devicesMonitored: number;
  lastHeartbeat: string;
}

export interface TopologyLayout {
  positions: Record<string, { x: number; y: number }>;
  updatedBy?: string;
  updatedAt?: string;
}

export type PortalPasswordMode = 'fixed' | 'username' | 'custom';

export interface PortalConfig {
  wispName: string;
  supportPhone: string;
  routerHost: string;
  routerApiPort: number;
  usermanUrl: string;
  customerPortalUrl: string;
  defaultPasswordMode: PortalPasswordMode;
  defaultFixedPassword: string;
  updatedAt?: string;
}

export interface PortalProfile {
  accessKey: string;
  customerId: string;
  phone: string;
  fullName: string;
  location?: string;
  comment?: string;
  umUsername: string;
  umPassword: string;
  portalUrl: string;
  wispName?: string;
  supportPhone?: string;
  profile: string;
  rateLimit: string;
  price?: string;
  validity?: string;
  endTime?: string;
  downloadUsed: number;
  uploadUsed: number;
  transferLimit: number;
  uptimeUsed: string;
  uptimeLimit?: string;
  status: 'active' | 'expired' | 'disabled';
  online: boolean;
  framedIp?: string;
  portalPasswordHint?: string;
  enabled: boolean;
  lastSyncedAt: string;
  updatedAt?: string;
}

export interface AppUpdatePolicy {
  githubRepo: string;
  latestVersion: string;
  minSupportedVersion: string;
  forceUpdate: boolean;
  autoCheckGithub: boolean;
  autoDownload: boolean;
  enforceGithubLatest: boolean;
  releaseNotes?: string;
  apkUrl?: string;
  exeUrl?: string;
  portableExeUrl?: string;
  updatedBy?: string;
  updatedAt?: string;
}

export type ActiveTab =
  | 'setup'
  | 'overview'
  | 'mikrotik'
  | 'userman'
  | 'portal'
  | 'alerts'
  | 'clients'
  | 'topology'
  | 'backups'
  | 'updates'
  | 'settings';

export const DEVICE_TYPE_LABELS: Record<DeviceType, string> = {
  mikrotik: 'MikroTik',
  ubnt: 'Ubiquiti',
  cambium: 'Cambium',
  tplink: 'TP-Link',
  openwrt: 'OpenWrt',
  ddwrt: 'DD-WRT',
  netis: 'Netis',
  other: 'أخرى',
};

export const DEVICE_ROLE_LABELS: Record<DeviceRole, string> = {
  core: 'موجه رئيسي (Core)',
  tower: 'برج (Tower)',
  ap: 'نقطة بث (AP)',
  cpe: 'مستقبل (CPE)',
  switch: 'مبدّل (Switch)',
  other: 'أخرى',
};

export const POLL_MODE_LABELS: Record<PollMode, string> = {
  api: 'RouterOS API',
  snmp: 'SNMP v2c',
  ping: 'ICMP Ping',
};

export const STATUS_LABELS: Record<DeviceStatus, string> = {
  up: 'متصل',
  down: 'منقطع',
  unknown: 'غير معروف',
};

export const ALERT_LEVEL_LABELS: Record<AlertLevel, string> = {
  critical: 'حرج',
  warning: 'تحذير',
  info: 'معلومات',
};

export const CLIENT_KIND_LABELS: Record<ClientKind, string> = {
  pppoe: 'PPPoE',
  hotspot: 'Hotspot',
  wireless: 'لاسلكي',
};

export const COMMAND_TYPE_LABELS: Record<CommandType, string> = {
  disconnect_client: 'قطع اتصال عميل',
  disable_client: 'تعطيل حساب PPPoE',
  enable_client: 'تفعيل حساب PPPoE',
  change_profile: 'تغيير باقة السرعة',
  backup_now: 'نسخ احتياطي فوري',
  reboot_device: 'إعادة تشغيل الجهاز',
};
