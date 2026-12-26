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
  | 'renew_package'
  | 'backup_now'
  | 'reboot_device';
export type CommandStatus = 'pending' | 'running' | 'done' | 'failed';
export type UserRole = 'admin' | 'technician' | 'collector' | 'viewer' | 'pending';
export type MetricRange = '1h' | '24h' | '7d';

export interface StaffPermissions {
  canManageUsers: boolean;
  canEditDevices: boolean;
  canControlMikrotik: boolean;
  canApproveRenewals: boolean;
  canManageBilling: boolean;
  canSettleCustody: boolean;
  canReplyTickets: boolean;
  canEditSettings: boolean;
  canExportBackups: boolean;
}

export interface UserProfile {
  uid: string;
  email: string;
  displayName?: string;
  role: UserRole;
  collectorZone?: string;
  allowedTabs?: ActiveTab[];
  permissions?: Partial<StaffPermissions>;
  disabled?: boolean;
  createdAt?: string;
}

export interface AdminInvite {
  email: string;
  invitedBy: string;
  role?: UserRole;
  collectorZone?: string;
  allowedTabs?: ActiveTab[];
  permissions?: Partial<StaffPermissions>;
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
  lat?: number;
  lng?: number;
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

export interface PortalPackageOption {
  id: string;
  profileName: string;
  displayName: string;
  priceEgp: number;
  speedLabel: string;
  quotaLabel: string;
  validityLabel: string;
  description?: string;
  enabled: boolean;
  sortOrder?: number;
}

export interface PublicPortalCatalog {
  wispName: string;
  supportPhone?: string;
  whatsappSupportPhone?: string;
  vodafoneCashNumber?: string;
  instapayHandle?: string;
  fawryCode?: string;
  packages: PortalPackageOption[];
  updatedAt?: string;
}

export interface PortalConfig {
  wispName: string;
  supportPhone: string;
  routerHost: string;
  routerApiPort: number;
  usermanUrl: string;
  customerPortalUrl: string;
  defaultPasswordMode: PortalPasswordMode;
  defaultFixedPassword: string;
  vodafoneCashNumber?: string;
  instapayHandle?: string;
  fawryCode?: string;
  whatsappSupportPhone?: string;
  availablePackages?: PortalPackageOption[];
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
  portalPassword?: string;
  portalPasswordHint?: string;
  previousAccessKey?: string;
  migratedToKey?: string;
  enabled: boolean;
  customerPaused?: boolean;
  lat?: number;
  lng?: number;
  lastSyncedAt: string;
  updatedAt?: string;
}

export type PortalControlAction = 'pause' | 'resume';

export type PaymentMethod = 'cash' | 'vodafone_cash' | 'instapay' | 'fawry' | 'bank';
export type BillingStatus = 'paid' | 'partial' | 'unpaid' | 'overdue';
export type ExpenseCategory = 'bandwidth' | 'electricity' | 'tower_rent' | 'maintenance' | 'salaries' | 'other';
export type TicketCategory = 'no_internet' | 'slow_speed' | 'wifi_change' | 'billing' | 'other';
export type TicketStatus = 'open' | 'in_progress' | 'resolved';

export interface BillingInvoice {
  id: string;
  accessKey?: string;
  customerName: string;
  phone?: string;
  umUsername: string;
  packageName?: string;
  amountEgp: number;
  paidAmountEgp: number;
  status: BillingStatus;
  paymentMethod: PaymentMethod;
  referenceNumber?: string;
  collectedByUid?: string;
  collectedByName?: string;
  collectorZone?: string;
  settledToAdmin: boolean;
  settledAt?: string;
  dueDate: string;
  paidAt?: string;
  notes?: string;
  createdAt: string;
  updatedAt?: string;
}

export interface ExpenseRecord {
  id: string;
  category: ExpenseCategory;
  title: string;
  amountEgp: number;
  date: string;
  notes?: string;
  createdBy?: string;
  createdAt: string;
  updatedAt?: string;
}

export type RenewalExecutionStatus = 'idle' | 'queued' | 'executing' | 'completed' | 'failed';

export interface RenewalRequest {
  id: string;
  accessKey: string;
  customerName: string;
  phone?: string;
  umUsername: string;
  requestedProfile: string;
  amountEgp: number;
  paymentMethod: PaymentMethod;
  paymentReference?: string;
  receiptNote?: string;
  status: 'pending' | 'approved' | 'rejected';
  reviewedBy?: string;
  adminNote?: string;
  executionStatus?: RenewalExecutionStatus;
  executionNote?: string;
  createdAt: string;
  reviewedAt?: string;
}

export interface SupportTicket {
  id: string;
  accessKey: string;
  customerName: string;
  phone?: string;
  umUsername: string;
  category: TicketCategory;
  description: string;
  status: TicketStatus;
  adminReply?: string;
  assignedTo?: string;
  createdAt: string;
  updatedAt?: string;
}

export interface NetworkAnnouncement {
  id: string;
  title: string;
  message: string;
  severity: 'info' | 'warning' | 'outage';
  affectedSite?: string;
  active: boolean;
  createdAt: string;
  expiresAt?: string;
  updatedAt?: string;
}

export interface RouterProfile {
  id: string;
  name: string;
  site?: string;
  host: string;
  port: number;
  protocol: 'api' | 'api-ssl' | 'rest-https' | 'rest-http';
  username: string;
  usermanUrl: string;
  usermanVersion: 'auto' | 'v7' | 'v6';
  isDefault: boolean;
  enabled: boolean;
  notes?: string;
  updatedAt?: string;
}

export interface FcmTokenRecord {
  id: string;
  uid: string;
  token: string;
  platform: 'web' | 'android' | 'desktop';
  updatedAt: string;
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
  | 'billing'
  | 'tickets'
  | 'geomap'
  | 'reports'
  | 'alerts'
  | 'clients'
  | 'topology'
  | 'backups'
  | 'updates'
  | 'users'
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
  renew_package: 'تجديد باقة وتصفير العدادات',
  backup_now: 'نسخ احتياطي فوري',
  reboot_device: 'إعادة تشغيل الجهاز',
};

export const PAYMENT_METHOD_LABELS: Record<PaymentMethod, string> = {
  cash: 'نقدي (كاش)',
  vodafone_cash: 'فودافون كاش',
  instapay: 'إنستاباي (InstaPay)',
  fawry: 'فوري (Fawry)',
  bank: 'تحويل بنكي',
};

export const BILLING_STATUS_LABELS: Record<BillingStatus, string> = {
  paid: 'مدفوع',
  partial: 'دفع جزئي',
  unpaid: 'غير مدفوع',
  overdue: 'متأخر',
};

export const EXPENSE_CATEGORY_LABELS: Record<ExpenseCategory, string> = {
  bandwidth: 'اشتراك خط الإنترنت الرئيسي',
  electricity: 'كهرباء ومولدات',
  tower_rent: 'إيجار أبراج ومواقع',
  maintenance: 'صيانة وقطع غيار',
  salaries: 'رواتب وعمولات',
  other: 'مصروفات أخرى',
};

export const TICKET_CATEGORY_LABELS: Record<TicketCategory, string> = {
  no_internet: 'الإنترنت فاصل',
  slow_speed: 'السرعة بطيئة / تقطيع',
  wifi_change: 'تغيير اسم/كلمة مرور الواي فاي',
  billing: 'استفسار عن الفاتورة أو الباقة',
  other: 'مشكلة أخرى',
};

export const TICKET_STATUS_LABELS: Record<TicketStatus, string> = {
  open: 'جديد',
  in_progress: 'جاري المتابعة',
  resolved: 'تم الحل',
};
