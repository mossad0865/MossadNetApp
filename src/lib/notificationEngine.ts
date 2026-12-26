import type {
  AgentHeartbeat,
  BillingInvoice,
  NetworkAlert,
  NetworkAnnouncement,
  PortalControlAction,
  PortalProfile,
  RenewalRequest,
  SupportTicket,
} from '../types/netwatch';
import { TICKET_STATUS_LABELS } from '../types/netwatch';

export interface CustomerControlOrderSnapshot {
  status: 'idle' | 'pending' | 'processing' | 'done' | 'failed';
  action?: PortalControlAction;
  requestedAt?: string;
  completedAt?: string;
  note?: string;
}

export type NotificationSeverity = 'critical' | 'warning' | 'success' | 'info';

export type NotificationCategory =
  | 'network'
  | 'renewal'
  | 'ticket'
  | 'billing'
  | 'announcement'
  | 'quota'
  | 'control'
  | 'agent'
  | 'system';

export type NotificationAudience = 'admin' | 'customer';

export type AdminNotificationTab =
  | 'overview'
  | 'devices'
  | 'alerts'
  | 'tickets'
  | 'billing'
  | 'portal'
  | 'userman'
  | 'settings';

export type CustomerNotificationTab = 'usage' | 'control' | 'packages' | 'account';

export type NotificationTargetTab = AdminNotificationTab | CustomerNotificationTab;

export interface AppNotificationItem {
  id: string;
  dedupKey: string;
  audience: NotificationAudience;
  category: NotificationCategory;
  severity: NotificationSeverity;
  title: string;
  body: string;
  createdAt: string;
  read: boolean;
  targetTab?: NotificationTargetTab;
  targetId?: string;
}

export interface NotificationPrefs {
  osEnabled: boolean;
  soundEnabled: boolean;
  vibrateEnabled: boolean;
  toastEnabled: boolean;
  categories: Record<NotificationCategory, boolean>;
}

export const NOTIFICATION_CATEGORY_LABELS: Record<NotificationCategory, string> = {
  network: 'تنبيهات الشبكة والأبراج',
  renewal: 'طلبات التجديد والتفعيل',
  ticket: 'بلاغات الدعم الفني',
  billing: 'الفواتير والمتأخرات',
  announcement: 'إعلانات وتنبيهات الشبكة',
  quota: 'استهلاك الباقة والانتهاء',
  control: 'التحكم في تشغيل/إيقاف الباقة',
  agent: 'حالة سيرفر المراقبة (OpenWrt / Agent)',
  system: 'إشعارات النظام والتحديثات',
};

export const DEFAULT_NOTIFICATION_PREFS: NotificationPrefs = {
  osEnabled: true,
  soundEnabled: true,
  vibrateEnabled: true,
  toastEnabled: true,
  categories: {
    network: true,
    renewal: true,
    ticket: true,
    billing: true,
    announcement: true,
    quota: true,
    control: true,
    agent: true,
    system: true,
  },
};

const PREFS_STORAGE_KEY = 'mossad_notif_prefs_v1';
const INBOX_STORAGE_PREFIX = 'mossad_notif_inbox_v1_';
const SEEN_STORAGE_PREFIX = 'mossad_notif_seen_v1_';
const MAX_SEEN_KEYS = 400;
const MAX_INBOX_ITEMS = 60;

export function normalizeNotificationPrefs(raw: unknown): NotificationPrefs {
  if (!raw || typeof raw !== 'object') {
    return {
      ...DEFAULT_NOTIFICATION_PREFS,
      categories: { ...DEFAULT_NOTIFICATION_PREFS.categories },
    };
  }
  const obj = raw as Partial<NotificationPrefs>;
  const cats = (obj.categories && typeof obj.categories === 'object' ? obj.categories : {}) as Partial<
    Record<NotificationCategory, boolean>
  >;
  return {
    osEnabled: typeof obj.osEnabled === 'boolean' ? obj.osEnabled : true,
    soundEnabled: typeof obj.soundEnabled === 'boolean' ? obj.soundEnabled : true,
    vibrateEnabled: typeof obj.vibrateEnabled === 'boolean' ? obj.vibrateEnabled : true,
    toastEnabled: typeof obj.toastEnabled === 'boolean' ? obj.toastEnabled : true,
    categories: {
      network: typeof cats.network === 'boolean' ? cats.network : true,
      renewal: typeof cats.renewal === 'boolean' ? cats.renewal : true,
      ticket: typeof cats.ticket === 'boolean' ? cats.ticket : true,
      billing: typeof cats.billing === 'boolean' ? cats.billing : true,
      announcement: typeof cats.announcement === 'boolean' ? cats.announcement : true,
      quota: typeof cats.quota === 'boolean' ? cats.quota : true,
      control: typeof cats.control === 'boolean' ? cats.control : true,
      agent: typeof cats.agent === 'boolean' ? cats.agent : true,
      system: typeof cats.system === 'boolean' ? cats.system : true,
    },
  };
}

export function loadNotificationPrefs(): NotificationPrefs {
  if (typeof window === 'undefined') return normalizeNotificationPrefs(null);
  try {
    const raw = window.localStorage.getItem(PREFS_STORAGE_KEY);
    return normalizeNotificationPrefs(raw ? JSON.parse(raw) : null);
  } catch {
    return normalizeNotificationPrefs(null);
  }
}

export function saveNotificationPrefs(prefs: NotificationPrefs): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(PREFS_STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // ignore quota errors
  }
}

export function loadStoredInbox(scopeKey: string): AppNotificationItem[] {
  if (typeof window === 'undefined' || !scopeKey) return [];
  try {
    const raw = window.localStorage.getItem(`${INBOX_STORAGE_PREFIX}${scopeKey}`);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as AppNotificationItem[]).slice(0, MAX_INBOX_ITEMS) : [];
  } catch {
    return [];
  }
}

export function saveStoredInbox(scopeKey: string, items: AppNotificationItem[]): void {
  if (typeof window === 'undefined' || !scopeKey) return;
  try {
    window.localStorage.setItem(
      `${INBOX_STORAGE_PREFIX}${scopeKey}`,
      JSON.stringify(items.slice(0, MAX_INBOX_ITEMS))
    );
  } catch {
    // ignore quota errors
  }
}

export function loadSeenKeys(scopeKey: string): string[] {
  if (typeof window === 'undefined' || !scopeKey) return [];
  try {
    const raw = window.localStorage.getItem(`${SEEN_STORAGE_PREFIX}${scopeKey}`);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((v): v is string => typeof v === 'string').slice(-MAX_SEEN_KEYS)
      : [];
  } catch {
    return [];
  }
}

export function saveSeenKeys(scopeKey: string, keys: string[]): void {
  if (typeof window === 'undefined' || !scopeKey) return;
  try {
    window.localStorage.setItem(
      `${SEEN_STORAGE_PREFIX}${scopeKey}`,
      JSON.stringify(keys.slice(-MAX_SEEN_KEYS))
    );
  } catch {
    // ignore quota errors
  }
}

export function isCategoryEnabled(
  prefs: NotificationPrefs,
  category: NotificationCategory
): boolean {
  return prefs.categories[category] !== false;
}

export function countUnreadNotifications(items: AppNotificationItem[]): number {
  let count = 0;
  for (const item of items) {
    if (!item.read) count += 1;
  }
  return count;
}

export function markNotificationRead(
  items: AppNotificationItem[],
  id: string
): AppNotificationItem[] {
  return items.map((item) => (item.id === id ? { ...item, read: true } : item));
}

export function markAllNotificationsRead(items: AppNotificationItem[]): AppNotificationItem[] {
  return items.map((item) => (item.read ? item : { ...item, read: true }));
}

export function clearReadNotifications(items: AppNotificationItem[]): AppNotificationItem[] {
  return items.filter((item) => !item.read);
}

export interface AdminNotificationInput {
  alerts: NetworkAlert[];
  renewalRequests: RenewalRequest[];
  supportTickets: SupportTicket[];
  invoices: BillingInvoice[];
  agentHeartbeat: AgentHeartbeat | null;
  mode: 'firebase' | 'demo';
  nowMs?: number;
}

export function buildAdminSnapshotNotifications(
  input: AdminNotificationInput
): AppNotificationItem[] {
  const nowMs = input.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const todayIso = nowIso.slice(0, 10);
  const out: AppNotificationItem[] = [];

  // 1. Active unresolved network alerts
  for (const alert of input.alerts) {
    if (alert.resolvedAt) continue;
    const severity: NotificationSeverity =
      alert.level === 'critical' ? 'critical' : alert.level === 'warning' ? 'warning' : 'info';
    const deviceLabel = alert.deviceName || alert.deviceId;
    out.push({
      id: `notif_alert_${alert.id}`,
      dedupKey: `alert:${alert.id}`,
      audience: 'admin',
      category: 'network',
      severity,
      title:
        alert.level === 'critical'
          ? `تنبيه حرج: ${deviceLabel}`
          : alert.level === 'warning'
            ? `تحذير شبكة: ${deviceLabel}`
            : `إشعار شبكة: ${deviceLabel}`,
      body: alert.message,
      createdAt: alert.ts || nowIso,
      read: false,
      targetTab: 'alerts',
      targetId: alert.deviceId,
    });
  }

  // 2. Renewal requests (pending + auto-execution outcomes)
  for (const req of input.renewalRequests) {
    if (req.status === 'pending') {
      out.push({
        id: `notif_ren_pending_${req.id}`,
        dedupKey: `renewal:pending:${req.id}`,
        audience: 'admin',
        category: 'renewal',
        severity: 'warning',
        title: `طلب تجديد جديد من ${req.customerName}`,
        body: `الباقة: ${req.requestedProfile} (${req.amountEgp} ج.م) — بانتظار موافقتك للتفعيل التلقائي.`,
        createdAt: req.createdAt || nowIso,
        read: false,
        targetTab: 'tickets',
        targetId: req.id,
      });
    } else if (req.status === 'approved' && req.executionStatus === 'completed') {
      out.push({
        id: `notif_ren_done_${req.id}`,
        dedupKey: `renewal:exec:${req.id}:completed`,
        audience: 'admin',
        category: 'renewal',
        severity: 'success',
        title: `اكتمل التفعيل التلقائي لـ ${req.customerName}`,
        body:
          req.executionNote ||
          `تم تفعيل باقة ${req.requestedProfile} وتصفير الاستهلاك على الميكروتيك بنجاح.`,
        createdAt: req.reviewedAt || req.createdAt || nowIso,
        read: false,
        targetTab: 'tickets',
        targetId: req.id,
      });
    } else if (req.status === 'approved' && req.executionStatus === 'failed') {
      out.push({
        id: `notif_ren_fail_${req.id}`,
        dedupKey: `renewal:exec:${req.id}:failed`,
        audience: 'admin',
        category: 'renewal',
        severity: 'critical',
        title: `تعذر التفعيل التلقائي لـ ${req.customerName}`,
        body:
          req.executionNote ||
          `فشل تنفيذ تجديد باقة ${req.requestedProfile} على الميكروتيك — راجع الاتصال.`,
        createdAt: req.reviewedAt || req.createdAt || nowIso,
        read: false,
        targetTab: 'tickets',
        targetId: req.id,
      });
    }
  }

  // 3. Open support tickets
  for (const ticket of input.supportTickets) {
    if (ticket.status !== 'open') continue;
    out.push({
      id: `notif_ticket_${ticket.id}`,
      dedupKey: `ticket:open:${ticket.id}`,
      audience: 'admin',
      category: 'ticket',
      severity: ticket.category === 'no_internet' ? 'critical' : 'warning',
      title: `بلاغ دعم فني من ${ticket.customerName}`,
      body: ticket.description,
      createdAt: ticket.createdAt || nowIso,
      read: false,
      targetTab: 'tickets',
      targetId: ticket.id,
    });
  }

  // 4. Overdue invoices summary (1 grouped alert per day/count — never spams 50 rows)
  const overdueInvoices = input.invoices.filter((inv) => inv.status === 'overdue');
  if (overdueInvoices.length > 0) {
    const overdueSum = overdueInvoices.reduce(
      (sum, inv) => sum + Math.max(0, (inv.amountEgp || 0) - (inv.paidAmountEgp || 0)),
      0
    );
    out.push({
      id: `notif_overdue_${todayIso}_${overdueInvoices.length}`,
      dedupKey: `billing:overdue:${todayIso}:${overdueInvoices.length}`,
      audience: 'admin',
      category: 'billing',
      severity: 'warning',
      title: `يوجد ${overdueInvoices.length} فواتير متأخرة عن السداد`,
      body: `إجمالي المتأخرات المستحقة حالياً ${Math.round(overdueSum)} ج.م — يمكنك إرسال تذكيرات واتساب من صفحة الفواتير.`,
      createdAt: nowIso,
      read: false,
      targetTab: 'billing',
    });
  }

  // 5. Agent / OpenWrt heartbeat stale warning (firebase live mode only)
  if (input.mode === 'firebase' && input.agentHeartbeat?.lastHeartbeat) {
    const lastMs = Date.parse(input.agentHeartbeat.lastHeartbeat);
    if (Number.isFinite(lastMs) && nowMs - lastMs > 3 * 60 * 1000) {
      const staleMin = Math.max(3, Math.round((nowMs - lastMs) / 60000));
      const hourBucket = Math.floor(nowMs / (60 * 60 * 1000));
      out.push({
        id: `notif_agent_stale_${input.agentHeartbeat.agentId}_${hourBucket}`,
        dedupKey: `agent:stale:${input.agentHeartbeat.agentId}:${hourBucket}`,
        audience: 'admin',
        category: 'agent',
        severity: 'critical',
        title: `توقف نبضة سيرفر المراقبة (${input.agentHeartbeat.agentId})`,
        body: `لم تصل نبضة من وحدة المراقبة منذ ${staleMin} دقيقة — تحقق من اتصال OpenWrt أو البرنامج المحلي.`,
        createdAt: nowIso,
        read: false,
        targetTab: 'overview',
      });
    }
  }

  return out;
}

export interface CustomerNotificationInput {
  profile: PortalProfile | null;
  announcements: NetworkAnnouncement[];
  renewalRequest: RenewalRequest | null;
  supportTicket: SupportTicket | null;
  controlOrder: CustomerControlOrderSnapshot | null;
  nowMs?: number;
}

export function buildCustomerSnapshotNotifications(
  input: CustomerNotificationInput
): AppNotificationItem[] {
  const { profile } = input;
  if (!profile) return [];

  const nowMs = input.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const out: AppNotificationItem[] = [];

  // 1. Active network announcements / outage banners
  for (const ann of input.announcements) {
    if (!ann.active) continue;
    const severity: NotificationSeverity =
      ann.severity === 'outage' ? 'critical' : ann.severity === 'warning' ? 'warning' : 'info';
    out.push({
      id: `notif_ann_${ann.id}`,
      dedupKey: `cust:ann:${ann.id}:${ann.updatedAt || ann.createdAt}`,
      audience: 'customer',
      category: 'announcement',
      severity,
      title: ann.title,
      body: ann.message,
      createdAt: ann.updatedAt || ann.createdAt || nowIso,
      read: false,
      targetTab: 'usage',
      targetId: ann.id,
    });
  }

  // 2. Customer renewal request decisions & auto-activation progress
  const ren = input.renewalRequest;
  if (ren) {
    if (ren.status === 'approved' && ren.executionStatus === 'completed') {
      out.push({
        id: `notif_cust_ren_done_${ren.id}`,
        dedupKey: `cust:renewal:${ren.id}:approved:completed`,
        audience: 'customer',
        category: 'renewal',
        severity: 'success',
        title: 'تم تفعيل باقتك الجديدة بنجاح!',
        body:
          ren.executionNote ||
          `تمت الموافقة وتفعيل باقة ${ren.requestedProfile} وتصفير عدّاد الاستهلاك تلقائياً.`,
        createdAt: ren.reviewedAt || ren.createdAt || nowIso,
        read: false,
        targetTab: 'packages',
        targetId: ren.id,
      });
    } else if (ren.status === 'approved' && ren.executionStatus === 'failed') {
      out.push({
        id: `notif_cust_ren_fail_${ren.id}`,
        dedupKey: `cust:renewal:${ren.id}:approved:failed`,
        audience: 'customer',
        category: 'renewal',
        severity: 'warning',
        title: 'تمت الموافقة وجاري استكمال التفعيل',
        body:
          ren.executionNote ||
          'تمت الموافقة على طلبك، وحدث تأخير مؤقت في الاتصال بالراوتر — تواصل مع الإدارة إذا لم تتفعّل خلال دقائق.',
        createdAt: ren.reviewedAt || ren.createdAt || nowIso,
        read: false,
        targetTab: 'packages',
        targetId: ren.id,
      });
    } else if (ren.status === 'approved') {
      out.push({
        id: `notif_cust_ren_appr_${ren.id}`,
        dedupKey: `cust:renewal:${ren.id}:approved:${ren.executionStatus || 'queued'}`,
        audience: 'customer',
        category: 'renewal',
        severity: 'info',
        title: 'تمت الموافقة على طلب التجديد',
        body: `جاري تفعيل باقة ${ren.requestedProfile} وتصفير الاستهلاك تلقائياً خلال ثوانٍ.`,
        createdAt: ren.reviewedAt || ren.createdAt || nowIso,
        read: false,
        targetTab: 'packages',
        targetId: ren.id,
      });
    } else if (ren.status === 'rejected') {
      out.push({
        id: `notif_cust_ren_rej_${ren.id}`,
        dedupKey: `cust:renewal:${ren.id}:rejected`,
        audience: 'customer',
        category: 'renewal',
        severity: 'critical',
        title: 'تعذر قبول طلب التجديد',
        body:
          ren.adminNote ||
          `تم رفض طلب تجديد باقة ${ren.requestedProfile} — يرجى مراجعة بيانات التحويل أو التواصل مع الإدارة.`,
        createdAt: ren.reviewedAt || ren.createdAt || nowIso,
        read: false,
        targetTab: 'packages',
        targetId: ren.id,
      });
    }
  }

  // 3. Support ticket replies & status transitions
  const tkt = input.supportTicket;
  if (tkt && (tkt.adminReply || tkt.status === 'in_progress' || tkt.status === 'resolved')) {
    out.push({
      id: `notif_cust_tkt_${tkt.id}_${tkt.status}`,
      dedupKey: `cust:ticket:${tkt.id}:${tkt.status}:${tkt.adminReply || ''}`,
      audience: 'customer',
      category: 'ticket',
      severity: tkt.status === 'resolved' ? 'success' : 'info',
      title:
        tkt.status === 'resolved'
          ? 'تم حل بلاغ الدعم الفني'
          : `تحديث على بلاغك (${TICKET_STATUS_LABELS[tkt.status]})`,
      body: tkt.adminReply || `تم تحديث حالة البلاغ الخاص بك إلى: ${TICKET_STATUS_LABELS[tkt.status]}.`,
      createdAt: tkt.updatedAt || tkt.createdAt || nowIso,
      read: false,
      targetTab: 'account',
      targetId: tkt.id,
    });
  }

  // 4. Remote package pause/resume command outcome
  const ctrl = input.controlOrder;
  if (ctrl && (ctrl.status === 'done' || ctrl.status === 'failed')) {
    const isPause = ctrl.action === 'pause';
    const orderStamp = ctrl.completedAt || ctrl.requestedAt || nowIso;
    out.push({
      id: `notif_cust_ctrl_${orderStamp}_${ctrl.status}`,
      dedupKey: `cust:ctrl:${orderStamp}:${ctrl.action || 'toggle'}:${ctrl.status}`,
      audience: 'customer',
      category: 'control',
      severity: ctrl.status === 'done' ? 'success' : 'critical',
      title:
        ctrl.status === 'done'
          ? isPause
            ? 'تم إيقاف الباقة مؤقتاً بنجاح'
            : 'تم إعادة تشغيل الباقة بنجاح'
          : 'تعذر تنفيذ أمر التحكم في الباقة',
      body:
        ctrl.note ||
        (ctrl.status === 'done'
          ? isPause
            ? 'تم الحفاظ على رصيد جيجابايت باقتك وإيقاف الاتصال مؤقتاً.'
            : 'يمكنك الآن استخدام الإنترنت بشكل طبيعي.'
          : 'حاول مرة أخرى بعد قليل أو تواصل مع الإدارة.'),
      createdAt: orderStamp,
      read: false,
      targetTab: 'control',
    });
  }

  // 5. Quota threshold & expiry / admin-disabled alerts
  const totalUsed = Math.max(0, (profile.downloadUsed || 0) + (profile.uploadUsed || 0));
  const limitBytes = Math.max(0, profile.transferLimit || 0);
  const cycleTag = profile.endTime || 'cycle';

  if (limitBytes > 0) {
    const pct = Math.round((totalUsed / limitBytes) * 100);
    if (pct >= 100) {
      out.push({
        id: `notif_cust_quota_100_${profile.accessKey}`,
        dedupKey: `cust:quota:${profile.accessKey}:100:${cycleTag}`,
        audience: 'customer',
        category: 'quota',
        severity: 'critical',
        title: 'انتهت سعة الباقة (100%)',
        body: 'لقد استهلكت كامل جيجابايت الباقة الحالية — يمكنك طلب التجديد أو الترقية الآن من تبويب الباقات.',
        createdAt: profile.lastSyncedAt || nowIso,
        read: false,
        targetTab: 'packages',
      });
    } else if (pct >= 95) {
      out.push({
        id: `notif_cust_quota_95_${profile.accessKey}`,
        dedupKey: `cust:quota:${profile.accessKey}:95:${cycleTag}`,
        audience: 'customer',
        category: 'quota',
        severity: 'critical',
        title: `اقتربت باقتك من الانتهاء (${pct}%)`,
        body: 'تبقّى أقل من 5% من سعة الباقة — جدد مبكراً لتفادي انقطاع الإنترنت.',
        createdAt: profile.lastSyncedAt || nowIso,
        read: false,
        targetTab: 'packages',
      });
    } else if (pct >= 80) {
      out.push({
        id: `notif_cust_quota_80_${profile.accessKey}`,
        dedupKey: `cust:quota:${profile.accessKey}:80:${cycleTag}`,
        audience: 'customer',
        category: 'quota',
        severity: 'warning',
        title: `تم استهلاك ${pct}% من الباقة`,
        body: 'تنبيه ودي: استهلكت أكثر من 80% من سعة باقتك الحالية.',
        createdAt: profile.lastSyncedAt || nowIso,
        read: false,
        targetTab: 'usage',
      });
    }
  }

  if (profile.status === 'expired') {
    out.push({
      id: `notif_cust_expired_${profile.accessKey}`,
      dedupKey: `cust:expired:${profile.accessKey}:${cycleTag}`,
      audience: 'customer',
      category: 'quota',
      severity: 'critical',
      title: 'انتهت صلاحية الاشتراك',
      body: 'اشتراكك الحالي منتهي — اختر باقتك واضغط طلب التجديد لتفعيل الخدمة تلقائياً.',
      createdAt: profile.lastSyncedAt || nowIso,
      read: false,
      targetTab: 'packages',
    });
  } else if (!profile.enabled && !profile.customerPaused) {
    out.push({
      id: `notif_cust_disabled_${profile.accessKey}`,
      dedupKey: `cust:disabled:${profile.accessKey}:${cycleTag}`,
      audience: 'customer',
      category: 'control',
      severity: 'critical',
      title: 'الحساب موقوف من الإدارة',
      body: 'تم إيقاف الحساب مؤقتاً من قبل الإدارة — تواصل مع الدعم الفني أو راجع حالة الاشتراك.',
      createdAt: profile.lastSyncedAt || nowIso,
      read: false,
      targetTab: 'account',
    });
  }

  return out;
}

export interface MergeNotificationsResult {
  nextItems: AppNotificationItem[];
  newlyTriggered: AppNotificationItem[];
  nextSeenKeys: string[];
}

export function mergeIncomingNotifications(params: {
  existing: AppNotificationItem[];
  incoming: AppNotificationItem[];
  seenKeys: string[];
  isInitialHydration: boolean;
  prefs: NotificationPrefs;
  maxItems?: number;
}): MergeNotificationsResult {
  const maxItems = params.maxItems ?? MAX_INBOX_ITEMS;
  const seenSet = new Set(params.seenKeys);
  const byDedup = new Map<string, AppNotificationItem>();

  for (const item of params.existing) {
    byDedup.set(item.dedupKey, item);
  }

  const newlyTriggered: AppNotificationItem[] = [];

  for (const inc of params.incoming) {
    const alreadyExists = byDedup.has(inc.dedupKey);
    const alreadySeen = seenSet.has(inc.dedupKey);

    if (!alreadyExists) {
      byDedup.set(inc.dedupKey, {
        ...inc,
        // If this dedupKey was already seen in an earlier session and cleared, don't resurrect as unread
        read: alreadySeen ? true : inc.read,
      });
    }

    if (!alreadySeen) {
      seenSet.add(inc.dedupKey);
      if (!params.isInitialHydration && isCategoryEnabled(params.prefs, inc.category)) {
        newlyTriggered.push(inc);
      }
    }
  }

  const nextItems = Array.from(byDedup.values())
    .sort((a, b) => {
      const tb = Date.parse(b.createdAt) || 0;
      const ta = Date.parse(a.createdAt) || 0;
      return tb - ta;
    })
    .slice(0, maxItems);

  const nextSeenKeys = Array.from(seenSet).slice(-MAX_SEEN_KEYS);

  return {
    nextItems,
    newlyTriggered,
    nextSeenKeys,
  };
}
