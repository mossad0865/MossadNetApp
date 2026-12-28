import type { ActiveTab, StaffPermissions, UserProfile, UserRole } from '../types/netwatch';

export const PRIMARY_ADMIN_EMAIL = 'mohs76766@gmail.com';

export interface AdminTabMeta {
  id: ActiveTab;
  label: string;
  group: 'operations' | 'subscribers' | 'network' | 'administration';
  groupLabel: string;
  description: string;
}

export const ALL_ADMIN_TABS: AdminTabMeta[] = [
  {
    id: 'overview',
    label: 'نظرة عامة',
    group: 'operations',
    groupLabel: 'المراقبة والعمليات',
    description: 'حالة الأبراج والأجهزة والاتصال المباشر والملخص اليومي',
  },
  {
    id: 'alerts',
    label: 'التنبيهات',
    group: 'operations',
    groupLabel: 'المراقبة والعمليات',
    description: 'تنبيهات انقطاع الأجهزة وتجاوز الحدود وسجل الأعطال',
  },
  {
    id: 'reports',
    label: 'التقارير الذكية',
    group: 'operations',
    groupLabel: 'المراقبة والعمليات',
    description: 'تحليلات الإيرادات والأداء والمؤشرات التشغيلية',
  },
  {
    id: 'billing',
    label: 'الفواتير والتحصيل',
    group: 'subscribers',
    groupLabel: 'المشتركين والتحصيل',
    description: 'إصدار الفواتير وتحصيل الاشتراكات وعهد المحصّلين',
  },
  {
    id: 'tickets',
    label: 'الطلبات والدعم',
    group: 'subscribers',
    groupLabel: 'المشتركين والتحصيل',
    description: 'طلبات تجديد الباقات وبلاغات الدعم الفني والإعلانات',
  },
  {
    id: 'portal',
    label: 'بوابة العملاء',
    group: 'subscribers',
    groupLabel: 'المشتركين والتحصيل',
    description: 'إدارة حسابات بوابة المشتركين والباقات المتاحة للتجديد',
  },
  {
    id: 'clients',
    label: 'العملاء',
    group: 'subscribers',
    groupLabel: 'المشتركين والتحصيل',
    description: 'قائمة العملاء المتصلين وجلسات PPPoE و Hotspot',
  },
  {
    id: 'mikrotik',
    label: 'اتصال الميكروتيك',
    group: 'network',
    groupLabel: 'الشبكة والراوترات',
    description: 'فحص الراوتر والواجهات والليزات والأوامر المباشرة',
  },
  {
    id: 'userman',
    label: 'اليوزر مانجر',
    group: 'network',
    groupLabel: 'الشبكة والراوترات',
    description: 'إدارة حسابات وباقات وكروت MikroTik User Manager',
  },
  {
    id: 'topology',
    label: 'خريطة الشبكة',
    group: 'network',
    groupLabel: 'الشبكة والراوترات',
    description: 'المخطط التفاعلي لتوصيلات الأبراج ونقاط البث',
  },
  {
    id: 'geomap',
    label: 'الخريطة الجغرافية',
    group: 'network',
    groupLabel: 'الشبكة والراوترات',
    description: 'مواقع الأبراج والمشتركين عبر GPS',
  },
  {
    id: 'setup',
    label: 'الإعداد والربط',
    group: 'administration',
    groupLabel: 'الإدارة والنظام',
    description: 'إعداد اتصال الميكروتيك وربط السحابة ووكيل OpenWrt',
  },
  {
    id: 'backups',
    label: 'النسخ الاحتياطي',
    group: 'administration',
    groupLabel: 'الإدارة والنظام',
    description: 'سجل النسخ الاحتياطية لراوترات MikroTik وأمر النسخ الفوري',
  },
  {
    id: 'updates',
    label: 'تحديث التطبيق',
    group: 'administration',
    groupLabel: 'الإدارة والنظام',
    description: 'إدارة إصدارات التطبيق وسياسة التحديث الإجباري',
  },
  {
    id: 'users',
    label: 'المستخدمين والصلاحيات',
    group: 'administration',
    groupLabel: 'الإدارة والنظام',
    description: 'إضافة فريق الإدارة وتحديد الصلاحيات والأقسام المسموح برؤيتها',
  },
  {
    id: 'settings',
    label: 'الإعدادات',
    group: 'administration',
    groupLabel: 'الإدارة والنظام',
    description: 'حدود التنبيهات والإشعارات ووضع الصيانة للأجهزة',
  },
];

export const VALID_ADMIN_TAB_IDS: ActiveTab[] = ALL_ADMIN_TABS.map((t) => t.id);

export const STAFF_PERMISSION_KEYS: Array<keyof StaffPermissions> = [
  'canManageUsers',
  'canEditDevices',
  'canControlMikrotik',
  'canApproveRenewals',
  'canManageBilling',
  'canSettleCustody',
  'canReplyTickets',
  'canEditSettings',
  'canExportBackups',
];

export interface PermissionMeta {
  key: keyof StaffPermissions;
  label: string;
  description: string;
}

export const STAFF_PERMISSION_META: PermissionMeta[] = [
  {
    key: 'canManageUsers',
    label: 'إدارة المستخدمين والصلاحيات',
    description: 'دعوة حسابات جديدة وتعديل الأدوار والأقسام المسموحة وإيقاف الحسابات',
  },
  {
    key: 'canEditDevices',
    label: 'إدارة الأجهزة والأبراج',
    description: 'إضافة وتعديل وحذف الأجهزة وتفعيل وضع الصيانة وتحديث GPS',
  },
  {
    key: 'canControlMikrotik',
    label: 'التحكم في الميكروتيك واليوزر مانجر',
    description: 'فصل أو تفعيل المشتركين وتغيير الباقات وتنفيذ أوامر الراوتر',
  },
  {
    key: 'canApproveRenewals',
    label: 'الموافقة على طلبات التجديد',
    description: 'قبول أو رفض طلبات تجديد الباقات وتنفيذها تلقائياً على الراوتر',
  },
  {
    key: 'canManageBilling',
    label: 'إدارة الفواتير والتحصيل',
    description: 'إنشاء الفواتير وتسجيل الدفعات وتحصيل الاشتراكات',
  },
  {
    key: 'canSettleCustody',
    label: 'تصفية العهد والمصاريف',
    description: 'اعتماد تصفية عهد المحصّلين وإدارة سجل المصروفات الشهرية',
  },
  {
    key: 'canReplyTickets',
    label: 'الدعم الفني والإعلانات',
    description: 'الرد على بلاغات المشتركين وتحديث حالتها ونشر التنبيهات',
  },
  {
    key: 'canEditSettings',
    label: 'إعدادات الشبكة والتحديثات',
    description: 'تعديل حدود التنبيهات وبيانات الربط وإعدادات بوابة العملاء',
  },
  {
    key: 'canExportBackups',
    label: 'النسخ الاحتياطي والتقارير',
    description: 'تنفيذ النسخ الاحتياطي للراوتر وتصدير التقارير والبيانات',
  },
];

export const ROLE_LABELS: Record<UserRole, string> = {
  admin: 'مدير عام',
  technician: 'فني شبكة ودعم',
  collector: 'محصّل فواتير',
  viewer: 'مشاهد فقط',
  pending: 'بانتظار الموافقة',
};

export const ROLE_DESCRIPTIONS: Record<UserRole, string> = {
  admin: 'صلاحيات كاملة لإدارة الشبكة والمالية والفريق والإعدادات.',
  technician: 'متابعة الأعطال والميكروتيك واليوزر مانجر وبلاغات الدعم بدون الوصول للمالية وإدارة المستخدمين.',
  collector: 'تحصيل الفواتير ومتابعة طلبات التجديد وبوابة العملاء ضمن منطقته بدون إعدادات الراوتر والمصاريف.',
  viewer: 'قراءة ومتابعة النظرة العامة والتنبيهات والتقارير بدون صلاحية تعديل.',
  pending: 'حساب جديد بانتظار موافقة الإدارة وتحديد صلاحياته.',
};

export const ROLE_DEFAULT_TABS: Record<UserRole, ActiveTab[]> = {
  admin: [...VALID_ADMIN_TAB_IDS],
  technician: ['overview', 'alerts', 'tickets', 'mikrotik', 'userman', 'clients', 'topology', 'geomap'],
  collector: ['billing', 'tickets', 'portal'],
  viewer: ['overview', 'alerts', 'reports'],
  pending: [],
};

export const ROLE_DEFAULT_PERMISSIONS: Record<UserRole, StaffPermissions> = {
  admin: {
    canManageUsers: true,
    canEditDevices: true,
    canControlMikrotik: true,
    canApproveRenewals: true,
    canManageBilling: true,
    canSettleCustody: true,
    canReplyTickets: true,
    canEditSettings: true,
    canExportBackups: true,
  },
  technician: {
    canManageUsers: false,
    canEditDevices: true,
    canControlMikrotik: true,
    canApproveRenewals: false,
    canManageBilling: false,
    canSettleCustody: false,
    canReplyTickets: true,
    canEditSettings: false,
    canExportBackups: false,
  },
  collector: {
    canManageUsers: false,
    canEditDevices: false,
    canControlMikrotik: false,
    canApproveRenewals: false,
    canManageBilling: true,
    canSettleCustody: false,
    canReplyTickets: true,
    canEditSettings: false,
    canExportBackups: false,
  },
  viewer: {
    canManageUsers: false,
    canEditDevices: false,
    canControlMikrotik: false,
    canApproveRenewals: false,
    canManageBilling: false,
    canSettleCustody: false,
    canReplyTickets: false,
    canEditSettings: false,
    canExportBackups: false,
  },
  pending: {
    canManageUsers: false,
    canEditDevices: false,
    canControlMikrotik: false,
    canApproveRenewals: false,
    canManageBilling: false,
    canSettleCustody: false,
    canReplyTickets: false,
    canEditSettings: false,
    canExportBackups: false,
  },
};

export function isPrimaryAdminEmail(email?: string | null): boolean {
  return (email || '').trim().toLowerCase() === PRIMARY_ADMIN_EMAIL;
}

export function normalizeUserRole(raw: unknown): UserRole {
  if (
    raw === 'admin' ||
    raw === 'technician' ||
    raw === 'collector' ||
    raw === 'viewer' ||
    raw === 'pending'
  ) {
    return raw;
  }
  return 'pending';
}

export function isUserAccountActive(user?: UserProfile | null): boolean {
  if (!user) return false;
  if (isPrimaryAdminEmail(user.email)) return true;
  if (user.disabled === true) return false;
  return user.role !== 'pending';
}

export function sanitizeAllowedTabs(raw: unknown): ActiveTab[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const validSet = new Set<string>(VALID_ADMIN_TAB_IDS);
  const seen = new Set<ActiveTab>();
  const out: ActiveTab[] = [];
  for (const item of raw) {
    if (typeof item === 'string' && validSet.has(item)) {
      const tab = item as ActiveTab;
      if (!seen.has(tab)) {
        seen.add(tab);
        out.push(tab);
      }
    }
  }
  return out;
}

export function sanitizeStaffPermissions(
  raw: unknown,
  fallbackRole: UserRole = 'viewer'
): StaffPermissions {
  const base = { ...ROLE_DEFAULT_PERMISSIONS[fallbackRole] };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return base;
  }
  const obj = raw as Record<string, unknown>;
  for (const key of STAFF_PERMISSION_KEYS) {
    if (typeof obj[key] === 'boolean') {
      base[key] = obj[key] as boolean;
    }
  }
  return base;
}

export function getDefaultTabsForRole(role: UserRole): ActiveTab[] {
  return [...ROLE_DEFAULT_TABS[role]];
}

export function getDefaultPermissionsForRole(role: UserRole): StaffPermissions {
  return { ...ROLE_DEFAULT_PERMISSIONS[role] };
}

export function resolveUserAllowedTabs(user?: UserProfile | null): ActiveTab[] {
  if (!user) return [];
  if (isPrimaryAdminEmail(user.email)) {
    return [...VALID_ADMIN_TAB_IDS];
  }
  if (user.disabled === true || user.role === 'pending') {
    return [];
  }
  const custom = sanitizeAllowedTabs(user.allowedTabs);
  if (custom !== undefined) {
    // Non-admin users can never see the Users & Permissions management page
    return user.role === 'admin' ? custom : custom.filter((t) => t !== 'users');
  }
  return [...ROLE_DEFAULT_TABS[user.role]];
}

export function resolveUserPermissions(user?: UserProfile | null): StaffPermissions {
  if (!user) return { ...ROLE_DEFAULT_PERMISSIONS.pending };
  if (isPrimaryAdminEmail(user.email)) {
    return { ...ROLE_DEFAULT_PERMISSIONS.admin };
  }
  if (user.disabled === true || user.role === 'pending') {
    return { ...ROLE_DEFAULT_PERMISSIONS.pending };
  }
  const resolved = sanitizeStaffPermissions(user.permissions, user.role);
  if (user.role !== 'admin') {
    // Security invariant: only full admin accounts can manage staff users, settle custody, or approve auto-renewals
    resolved.canManageUsers = false;
    resolved.canSettleCustody = false;
    resolved.canApproveRenewals = false;
  }
  return resolved;
}

export function canUserViewTab(user: UserProfile | null | undefined, tab: ActiveTab): boolean {
  if (!user) return false;
  const allowed = resolveUserAllowedTabs(user);
  return allowed.includes(tab);
}

export function canUserPerform(
  user: UserProfile | null | undefined,
  permission: keyof StaffPermissions
): boolean {
  if (!user) return false;
  return resolveUserPermissions(user)[permission] === true;
}

export function getFirstAllowedTab(user?: UserProfile | null): ActiveTab {
  const allowed = resolveUserAllowedTabs(user);
  if (allowed.includes('overview')) return 'overview';
  return allowed[0] || 'overview';
}

export function canModifyTargetUser(
  actor: UserProfile | null | undefined,
  target: UserProfile
): { allowed: boolean; reason?: string } {
  if (!actor || !isUserAccountActive(actor) || !canUserPerform(actor, 'canManageUsers')) {
    return { allowed: false, reason: 'لا تملك صلاحية إدارة المستخدمين.' };
  }
  if (actor.uid === target.uid) {
    return { allowed: false, reason: 'لا يمكنك تعديل صلاحيات أو إيقاف حسابك الشخصي من هنا.' };
  }
  if (isPrimaryAdminEmail(target.email)) {
    return { allowed: false, reason: 'لا يمكن تعديل أو إيقاف حساب المالك الرئيسي للشبكة.' };
  }
  return { allowed: true };
}

export interface StaffAccessUpdateInput {
  role: UserRole;
  collectorZone?: string;
  allowedTabs?: ActiveTab[];
  permissions?: Partial<StaffPermissions>;
  disabled?: boolean;
}

export function normalizeStaffAccessUpdate(input: StaffAccessUpdateInput): {
  role: UserRole;
  collectorZone: string;
  allowedTabs: ActiveTab[];
  permissions: StaffPermissions;
  disabled: boolean;
} {
  const role = normalizeUserRole(input.role);
  const disabled = Boolean(input.disabled);
  const collectorZone = (input.collectorZone || '').trim().slice(0, 80);

  if (role === 'pending') {
    return {
      role: 'pending',
      collectorZone,
      allowedTabs: [],
      permissions: getDefaultPermissionsForRole('pending'),
      disabled,
    };
  }

  const sanitizedTabs = sanitizeAllowedTabs(input.allowedTabs);
  const rawTabs = sanitizedTabs !== undefined ? sanitizedTabs : getDefaultTabsForRole(role);
  const allowedTabs = role === 'admin' ? rawTabs : rawTabs.filter((t) => t !== 'users');

  const permissions = sanitizeStaffPermissions(input.permissions, role);
  if (role !== 'admin') {
    permissions.canManageUsers = false;
    permissions.canSettleCustody = false;
    permissions.canApproveRenewals = false;
  }

  return {
    role,
    collectorZone,
    allowedTabs,
    permissions,
    disabled,
  };
}
