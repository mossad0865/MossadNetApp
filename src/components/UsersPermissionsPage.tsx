import React, { useMemo, useState } from 'react';
import {
  Ban,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Eye,
  KeyRound,
  Lock,
  MailPlus,
  Save,
  Search,
  Shield,
  ShieldCheck,
  Sliders,
  Trash2,
  UserCheck,
  UserCog,
  Users,
} from 'lucide-react';
import { useNetWatch } from '../context/NetWatchContext';
import { useNotifications } from '../context/NotificationContext';
import {
  ALL_ADMIN_TABS,
  ROLE_DESCRIPTIONS,
  ROLE_LABELS,
  STAFF_PERMISSION_META,
  canModifyTargetUser,
  getDefaultPermissionsForRole,
  getDefaultTabsForRole,
  isPrimaryAdminEmail,
  resolveUserAllowedTabs,
  resolveUserPermissions,
  type AdminTabMeta,
} from '../lib/rbacPermissions';
import type { ActiveTab, StaffPermissions, UserProfile, UserRole } from '../types/netwatch';

const ASSIGNABLE_ROLES: Array<Exclude<UserRole, 'pending'>> = [
  'admin',
  'technician',
  'collector',
  'viewer',
];

const TAB_GROUPS: Array<{ id: AdminTabMeta['group']; label: string }> = [
  { id: 'operations', label: 'المراقبة والعمليات' },
  { id: 'subscribers', label: 'المشتركين والتحصيل' },
  { id: 'network', label: 'الشبكة والراوترات' },
  { id: 'administration', label: 'الإدارة والنظام' },
];

function roleBadgeClass(role: UserRole): string {
  switch (role) {
    case 'admin':
      return 'bg-emerald-100 dark:bg-emerald-950/70 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800';
    case 'technician':
      return 'bg-sky-100 dark:bg-sky-950/70 text-sky-700 dark:text-sky-300 border-sky-200 dark:border-sky-800';
    case 'collector':
      return 'bg-cyan-100 dark:bg-cyan-950/70 text-cyan-700 dark:text-cyan-300 border-cyan-200 dark:border-cyan-800';
    case 'pending':
      return 'bg-amber-100 dark:bg-amber-950/70 text-amber-700 dark:text-amber-300 border-amber-200 dark:border-amber-800';
    default:
      return 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700';
  }
}

interface EditorDraft {
  role: UserRole;
  collectorZone: string;
  allowedTabs: ActiveTab[];
  permissions: StaffPermissions;
  disabled: boolean;
}

interface PermissionsMatrixProps {
  role: UserRole;
  allowedTabs: ActiveTab[];
  permissions: StaffPermissions;
  onChangeTabs: (tabs: ActiveTab[]) => void;
  onChangePermissions: (perms: StaffPermissions) => void;
}

const PermissionsMatrixEditor: React.FC<PermissionsMatrixProps> = ({
  role,
  allowedTabs,
  permissions,
  onChangeTabs,
  onChangePermissions,
}) => {
  const isRoleAdmin = role === 'admin';
  const tabSet = useMemo(() => new Set(allowedTabs), [allowedTabs]);

  const toggleTab = (tabId: ActiveTab) => {
    if (!isRoleAdmin && tabId === 'users') return;
    if (tabSet.has(tabId)) {
      onChangeTabs(allowedTabs.filter((t) => t !== tabId));
    } else {
      onChangeTabs([...allowedTabs, tabId]);
    }
  };

  const togglePerm = (key: keyof StaffPermissions) => {
    if (
      !isRoleAdmin &&
      (key === 'canManageUsers' || key === 'canSettleCustody' || key === 'canApproveRenewals')
    ) {
      return;
    }
    onChangePermissions({
      ...permissions,
      [key]: !permissions[key],
    });
  };

  const handleSelectAllTabs = () => {
    const all = ALL_ADMIN_TABS.map((t) => t.id);
    onChangeTabs(isRoleAdmin ? all : all.filter((t) => t !== 'users'));
  };

  const handleResetDefaults = () => {
    onChangeTabs(getDefaultTabsForRole(role));
    onChangePermissions(getDefaultPermissionsForRole(role));
  };

  return (
    <div className="space-y-5">
      {/* Visible Pages / Sections Matrix */}
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Eye className="w-4 h-4 text-sky-500" />
            <div>
              <h4 className="text-xs font-bold text-slate-900 dark:text-white">
                الأقسام والصفحات التي يقدر يشوفها ({allowedTabs.length} / {ALL_ADMIN_TABS.length})
              </h4>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                تختفي أي صفحة غير محددة تلقائياً من القائمة الجانبية والموبايل والإشعارات لهذا المستخدم.
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={handleResetDefaults}
              className="px-2.5 py-1 rounded-md border border-slate-200 dark:border-slate-700 text-[11px] font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
            >
              افتراضي الدور
            </button>
            <button
              type="button"
              onClick={handleSelectAllTabs}
              className="px-2.5 py-1 rounded-md border border-sky-200 dark:border-sky-800 text-[11px] font-semibold text-sky-700 dark:text-sky-300 hover:bg-sky-50 dark:hover:bg-sky-950/50 cursor-pointer"
            >
              تحديد الكل
            </button>
            <button
              type="button"
              onClick={() => onChangeTabs([])}
              className="px-2.5 py-1 rounded-md border border-slate-200 dark:border-slate-700 text-[11px] font-semibold text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
            >
              إلغاء الكل
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {TAB_GROUPS.map((group) => {
            const groupTabs = ALL_ADMIN_TABS.filter((t) => t.group === group.id);
            return (
              <div
                key={group.id}
                className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 p-3 space-y-2"
              >
                <div className="text-[11px] font-bold text-slate-500 dark:text-slate-400">
                  {group.label}
                </div>
                <div className="space-y-1.5">
                  {groupTabs.map((tab) => {
                    const checked = tabSet.has(tab.id);
                    const lockedForRole = !isRoleAdmin && tab.id === 'users';
                    return (
                      <label
                        key={tab.id}
                        className={`flex items-start gap-2.5 rounded-lg border px-2.5 py-2 text-xs transition-colors ${
                          lockedForRole
                            ? 'opacity-50 border-slate-200 dark:border-slate-800 bg-slate-100/70 dark:bg-slate-900 cursor-not-allowed'
                            : checked
                              ? 'border-sky-300 dark:border-sky-700 bg-white dark:bg-slate-900 cursor-pointer'
                              : 'border-slate-200 dark:border-slate-800 bg-white/70 dark:bg-slate-900/50 hover:border-slate-300 dark:hover:border-slate-700 cursor-pointer'
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          disabled={lockedForRole}
                          onChange={() => toggleTab(tab.id)}
                          className="mt-0.5 h-4 w-4 rounded border-slate-300 dark:border-slate-700 text-sky-600 focus:ring-sky-500 cursor-pointer disabled:cursor-not-allowed"
                        />
                        <div className="min-w-0 flex-1">
                          <div className="font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
                            <span>{tab.label}</span>
                            {lockedForRole && (
                              <span className="inline-flex items-center gap-0.5 text-[10px] text-slate-400 font-normal">
                                <Lock className="w-3 h-3" />
                                للمدير فقط
                              </span>
                            )}
                          </div>
                          <div className="text-[11px] text-slate-500 dark:text-slate-400 leading-snug">
                            {tab.description}
                          </div>
                        </div>
                      </label>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Granular Action Permissions Matrix */}
      <div className="space-y-3">
        <div className="flex items-center gap-2">
          <KeyRound className="w-4 h-4 text-emerald-500" />
          <div>
            <h4 className="text-xs font-bold text-slate-900 dark:text-white">
              الصلاحيات الفعلية والإجراءات المسموحة
            </h4>
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              تحكّم فيما يمكن للمستخدم تنفيذه داخل الصفحات المتاحة له (تعديل، اعتماد، تحصيل، أو عرض فقط).
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
          {STAFF_PERMISSION_META.map((perm) => {
            const enabled = permissions[perm.key] === true;
            const lockedForRole =
              !isRoleAdmin &&
              (perm.key === 'canManageUsers' ||
                perm.key === 'canSettleCustody' ||
                perm.key === 'canApproveRenewals');
            return (
              <label
                key={perm.key}
                className={`flex items-start gap-2.5 rounded-lg border px-3 py-2.5 text-xs transition-colors ${
                  lockedForRole
                    ? 'opacity-50 border-slate-200 dark:border-slate-800 bg-slate-100/70 dark:bg-slate-900 cursor-not-allowed'
                    : enabled
                      ? 'border-emerald-300 dark:border-emerald-800 bg-emerald-50/50 dark:bg-emerald-950/25 cursor-pointer'
                      : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 hover:border-slate-300 dark:hover:border-slate-700 cursor-pointer'
                }`}
              >
                <input
                  type="checkbox"
                  checked={enabled}
                  disabled={lockedForRole}
                  onChange={() => togglePerm(perm.key)}
                  className="mt-0.5 h-4 w-4 rounded border-slate-300 dark:border-slate-700 text-emerald-600 focus:ring-emerald-500 cursor-pointer disabled:cursor-not-allowed"
                />
                <div className="min-w-0 flex-1">
                  <div className="font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
                    <span>{perm.label}</span>
                    {lockedForRole && <Lock className="w-3 h-3 text-slate-400 shrink-0" />}
                  </div>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400 leading-snug mt-0.5">
                    {perm.description}
                  </div>
                </div>
              </label>
            );
          })}
        </div>
      </div>
    </div>
  );
};

export const UsersPermissionsPage: React.FC = () => {
  const {
    user,
    isAdmin,
    teamUsers,
    adminInvites,
    inviteAdminEmail,
    revokeAdminInvite,
    updateTeamUserPermissions,
  } = useNetWatch();
  const { notify } = useNotifications();

  // Invite form state
  const [inviteOpen, setInviteOpen] = useState(true);
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteNote, setInviteNote] = useState('');
  const [inviteRole, setInviteRole] = useState<Exclude<UserRole, 'pending'>>('technician');
  const [inviteZone, setInviteZone] = useState('');
  const [inviteTabs, setInviteTabs] = useState<ActiveTab[]>(() =>
    getDefaultTabsForRole('technician')
  );
  const [invitePerms, setInvitePerms] = useState<StaffPermissions>(() =>
    getDefaultPermissionsForRole('technician')
  );
  const [inviting, setInviting] = useState(false);

  // Roster filter & inline editor state
  const [searchTerm, setSearchTerm] = useState('');
  const [roleFilter, setRoleFilter] = useState<'all' | UserRole | 'disabled'>('all');
  const [expandedUid, setExpandedUid] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Record<string, EditorDraft>>({});
  const [savingUid, setSavingUid] = useState<string | null>(null);

  const [notice, setNotice] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const tabLabelMap = useMemo(
    () => new Map<ActiveTab, string>(ALL_ADMIN_TABS.map((t) => [t.id, t.label])),
    []
  );

  const stats = useMemo(() => {
    const admins = teamUsers.filter((u) => u.role === 'admin' && !u.disabled).length;
    const staff = teamUsers.filter(
      (u) => (u.role === 'technician' || u.role === 'collector') && !u.disabled
    ).length;
    const pendingOrDisabled = teamUsers.filter(
      (u) => u.role === 'pending' || u.disabled === true
    ).length;
    return {
      total: teamUsers.length,
      admins,
      staff,
      pendingOrDisabled,
      invites: adminInvites.length,
    };
  }, [teamUsers, adminInvites]);

  const filteredUsers = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return teamUsers
      .filter((u) => {
        if (roleFilter === 'disabled') {
          if (!u.disabled) return false;
        } else if (roleFilter !== 'all') {
          if (u.role !== roleFilter) return false;
        }
        if (!q) return true;
        return (
          u.email.toLowerCase().includes(q) ||
          (u.displayName || '').toLowerCase().includes(q) ||
          (u.collectorZone || '').toLowerCase().includes(q)
        );
      })
      .sort((a, b) => {
        // Primary owner first, then pending needing attention, then admins, then others
        if (isPrimaryAdminEmail(a.email)) return -1;
        if (isPrimaryAdminEmail(b.email)) return 1;
        if (a.role === 'pending' && b.role !== 'pending') return -1;
        if (b.role === 'pending' && a.role !== 'pending') return 1;
        return a.email.localeCompare(b.email);
      });
  }, [teamUsers, searchTerm, roleFilter]);

  const handleSelectInviteRole = (nextRole: Exclude<UserRole, 'pending'>) => {
    setInviteRole(nextRole);
    setInviteTabs(getDefaultTabsForRole(nextRole));
    setInvitePerms(getDefaultPermissionsForRole(nextRole));
  };

  const handleInviteSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setNotice(null);
    if (!inviteEmail.trim()) return;
    if (inviteTabs.length === 0) {
      setErrorMsg('يرجى تحديد قسم واحد على الأقل يمكن للمستخدم رؤيته.');
      return;
    }
    setInviting(true);
    try {
      await inviteAdminEmail(inviteEmail, inviteNote, {
        role: inviteRole,
        collectorZone: inviteZone,
        allowedTabs: inviteTabs,
        permissions: invitePerms,
      });
      const emailSaved = inviteEmail.trim().toLowerCase();
      setInviteEmail('');
      setInviteNote('');
      setInviteZone('');
      const msg = `تم اعتماد الدعوة لـ ${emailSaved} بصلاحية «${ROLE_LABELS[inviteRole]}» (${inviteTabs.length} أقسام مسموحة).`;
      setNotice(msg);
      notify({
        title: 'تمت إضافة مستخدم جديد للفريق',
        body: msg,
        severity: 'success',
        category: 'system',
      });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'تعذر حفظ الدعوة.');
    } finally {
      setInviting(false);
    }
  };

  const openEditorFor = (member: UserProfile) => {
    if (expandedUid === member.uid) {
      setExpandedUid(null);
      return;
    }
    const baseRole: UserRole = member.role === 'pending' ? 'viewer' : member.role;
    setDrafts((prev) => ({
      ...prev,
      [member.uid]: {
        role: baseRole,
        collectorZone: member.collectorZone || '',
        allowedTabs:
          member.role === 'pending'
            ? getDefaultTabsForRole('viewer')
            : resolveUserAllowedTabs(member),
        permissions:
          member.role === 'pending'
            ? getDefaultPermissionsForRole('viewer')
            : resolveUserPermissions(member),
        disabled: Boolean(member.disabled),
      },
    }));
    setExpandedUid(member.uid);
  };

  const updateMemberDraft = (uid: string, updater: (prev: EditorDraft) => EditorDraft) => {
    setDrafts((prev) => {
      const current = prev[uid];
      if (!current) return prev;
      return { ...prev, [uid]: updater(current) };
    });
  };

  const handleSaveMember = async (member: UserProfile) => {
    const draft = drafts[member.uid];
    if (!draft) return;
    setErrorMsg(null);
    setNotice(null);
    if (!draft.disabled && draft.role !== 'pending' && draft.allowedTabs.length === 0) {
      setErrorMsg('يرجى تحديد قسم واحد على الأقل للمستخدم أو إيقاف الحساب مؤقتاً.');
      return;
    }
    setSavingUid(member.uid);
    try {
      await updateTeamUserPermissions(member.uid, {
        role: draft.role,
        collectorZone: draft.collectorZone,
        allowedTabs: draft.allowedTabs,
        permissions: draft.permissions,
        disabled: draft.disabled,
      });
      const msg = `تم حفظ صلاحيات ${member.displayName || member.email} (${ROLE_LABELS[draft.role]} · ${draft.allowedTabs.length} أقسام${draft.disabled ? ' · موقوف مؤقتاً' : ''}).`;
      setNotice(msg);
      notify({
        title: 'تم تحديث صلاحيات المستخدم',
        body: msg,
        severity: 'success',
        category: 'system',
      });
      setExpandedUid(null);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'تعذر تحديث صلاحيات المستخدم.');
    } finally {
      setSavingUid(null);
    }
  };

  const handleQuickToggleDisabled = async (member: UserProfile) => {
    setErrorMsg(null);
    setNotice(null);
    setSavingUid(member.uid);
    try {
      const nextDisabled = !member.disabled;
      await updateTeamUserPermissions(member.uid, {
        role: member.role,
        collectorZone: member.collectorZone,
        allowedTabs: resolveUserAllowedTabs(member),
        permissions: resolveUserPermissions(member),
        disabled: nextDisabled,
      });
      const msg = nextDisabled
        ? `تم إيقاف حساب ${member.email} مؤقتاً.`
        : `تمت إعادة تفعيل حساب ${member.email} بنجاح.`;
      setNotice(msg);
      notify({
        title: nextDisabled ? 'تم إيقاف حساب مستخدم' : 'تم تفعيل حساب مستخدم',
        body: msg,
        severity: nextDisabled ? 'warning' : 'success',
        category: 'system',
      });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'تعذر تحديث حالة الحساب.');
    } finally {
      setSavingUid(null);
    }
  };

  if (!isAdmin) {
    return (
      <div className="rounded-xl border border-rose-200 dark:border-rose-900 bg-rose-50 dark:bg-rose-950/40 p-6 text-center space-y-2">
        <Lock className="w-8 h-8 text-rose-500 mx-auto" />
        <h2 className="text-base font-bold text-rose-800 dark:text-rose-200">
          صلاحية غير كافية
        </h2>
        <p className="text-xs text-rose-700 dark:text-rose-300">
          إدارة مستخدمي الإدارة والصلاحيات متاحة لحسابات المدير العام فقط.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-6" data-testid="users-permissions-page">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold text-slate-900 dark:text-white flex items-center gap-2">
            <ShieldCheck className="w-5 h-5 text-sky-600 dark:text-sky-400" />
            لوحة مستخدمي الإدارة والصلاحيات
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            أضف أعضاء فريق الإدارة (مدير، فني شبكة، محصّل، مشاهد) وحدّد بدقة نوع الصلاحيات والأقسام التي يقدر كل مستخدم يشوفها.
          </p>
        </div>
        <button
          type="button"
          onClick={() => setInviteOpen((v) => !v)}
          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-sky-600 hover:bg-sky-700 text-white text-xs font-bold transition-colors cursor-pointer shrink-0"
        >
          <MailPlus className="w-4 h-4" />
          {inviteOpen ? 'إخفاء نموذج إضافة مستخدم' : 'إضافة / دعوة مستخدم جديد'}
        </button>
      </div>

      {/* KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
          <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
            إجمالي الحسابات
          </div>
          <div className="mt-1 text-2xl font-bold font-mono-num text-slate-900 dark:text-white">
            {stats.total}
          </div>
        </div>
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
          <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
            المديرين النشطين
          </div>
          <div className="mt-1 text-2xl font-bold font-mono-num text-emerald-600 dark:text-emerald-400">
            {stats.admins}
          </div>
        </div>
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
          <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
            الفنيين والمحصّلين
          </div>
          <div className="mt-1 text-2xl font-bold font-mono-num text-sky-600 dark:text-sky-400">
            {stats.staff}
          </div>
        </div>
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
          <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
            بانتظار التفعيل / موقوف
          </div>
          <div className="mt-1 text-2xl font-bold font-mono-num text-amber-600 dark:text-amber-400">
            {stats.pendingOrDisabled}
          </div>
        </div>
        <div className="col-span-2 lg:col-span-1 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
          <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
            الدعوات المعلّقة
          </div>
          <div className="mt-1 text-2xl font-bold font-mono-num text-slate-700 dark:text-slate-200">
            {stats.invites}
          </div>
        </div>
      </div>

      {/* Feedback banners */}
      {notice && (
        <div
          role="status"
          className="rounded-lg border border-emerald-200 dark:border-emerald-900 bg-emerald-50 dark:bg-emerald-950/40 px-4 py-3 text-xs text-emerald-800 dark:text-emerald-200 flex items-center gap-2"
        >
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{notice}</span>
        </div>
      )}
      {errorMsg && (
        <div
          role="alert"
          className="rounded-lg border border-rose-200 dark:border-rose-900 bg-rose-50 dark:bg-rose-950/40 px-4 py-3 text-xs text-rose-700 dark:text-rose-200"
        >
          {errorMsg}
        </div>
      )}

      {/* Invite / Add New Staff Member Panel */}
      {inviteOpen && (
        <form
          onSubmit={handleInviteSubmit}
          data-testid="invite-staff-form"
          className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-5"
        >
          <div className="flex items-center gap-2 border-b border-slate-100 dark:border-slate-800 pb-3">
            <MailPlus className="w-4 h-4 text-sky-500" />
            <div>
              <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                إضافة / دعوة مستخدم جديد وتحديد صلاحياته
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                بمجرد تسجيل دخول المستخدم بهذا البريد (عبر Google أو البريد وكلمة المرور)، سيتفعّل حسابه فوراً بالدور والأقسام المحددة أدناه.
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-12 gap-3">
            <div className="md:col-span-5 space-y-1">
              <label
                htmlFor="staff-invite-email"
                className="block text-xs font-semibold text-slate-700 dark:text-slate-300"
              >
                البريد الإلكتروني للمستخدم
              </label>
              <input
                id="staff-invite-email"
                type="email"
                dir="ltr"
                required
                value={inviteEmail}
                onChange={(e) => setInviteEmail(e.target.value)}
                placeholder="staff@gmail.com"
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono-num text-left"
              />
            </div>
            <div className="md:col-span-4 space-y-1">
              <label
                htmlFor="staff-invite-note"
                className="block text-xs font-semibold text-slate-700 dark:text-slate-300"
              >
                الاسم أو الوصف (اختياري)
              </label>
              <input
                id="staff-invite-note"
                type="text"
                value={inviteNote}
                onChange={(e) => setInviteNote(e.target.value)}
                placeholder="مثال: أحمد — فني الصيانة المسائي"
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
              />
            </div>
            <div className="md:col-span-3 space-y-1">
              <label
                htmlFor="staff-invite-zone"
                className="block text-xs font-semibold text-slate-700 dark:text-slate-300"
              >
                المنطقة / البرج (للمحصّل أو الفني)
              </label>
              <input
                id="staff-invite-zone"
                type="text"
                value={inviteZone}
                onChange={(e) => setInviteZone(e.target.value)}
                placeholder="مثال: برج الشمال"
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
              />
            </div>
          </div>

          {/* Role Preset Cards */}
          <div className="space-y-2">
            <div className="text-xs font-bold text-slate-800 dark:text-slate-200 flex items-center gap-1.5">
              <Shield className="w-3.5 h-3.5 text-sky-500" />
              اختر نوع الصلاحية (القالب الأساسي — ويمكنك تخصيص الأقسام أسفله بحرية)
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
              {ASSIGNABLE_ROLES.map((r) => {
                const selected = inviteRole === r;
                return (
                  <button
                    key={r}
                    type="button"
                    onClick={() => handleSelectInviteRole(r)}
                    className={`text-right rounded-xl border p-3 transition-all cursor-pointer ${
                      selected
                        ? 'border-sky-500 bg-sky-50/70 dark:bg-sky-950/40 ring-1 ring-sky-500'
                        : 'border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-950/40 hover:border-slate-300 dark:hover:border-slate-700'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-bold text-slate-900 dark:text-white">
                        {ROLE_LABELS[r]}
                      </span>
                      {selected && <Check className="w-4 h-4 text-sky-600 dark:text-sky-400" />}
                    </div>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1 leading-relaxed">
                      {ROLE_DESCRIPTIONS[r]}
                    </p>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Visible Sections + Granular Permissions */}
          <PermissionsMatrixEditor
            role={inviteRole}
            allowedTabs={inviteTabs}
            permissions={invitePerms}
            onChangeTabs={setInviteTabs}
            onChangePermissions={setInvitePerms}
          />

          <div className="flex items-center justify-end gap-3 pt-2 border-t border-slate-100 dark:border-slate-800">
            <button
              type="submit"
              disabled={inviting}
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white text-xs font-bold transition-colors cursor-pointer"
            >
              <UserCheck className="w-4 h-4" />
              {inviting ? 'جاري حفظ الصلاحيات...' : 'حفظ الدعوة وتفعيل الصلاحيات'}
            </button>
          </div>
        </form>
      )}

      {/* Registered Team Accounts List */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 border-b border-slate-100 dark:border-slate-800 pb-4">
          <div className="flex items-center gap-2">
            <Users className="w-4 h-4 text-sky-500" />
            <div>
              <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                الحسابات المسجّلة في لوحة الإدارة ({filteredUsers.length})
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                اضغط على «تعديل الصلاحيات والأقسام» بجانب أي مستخدم لتحديد الصفحات المسموحة له أو تغيير دوره أو إيقافه مؤقتاً.
              </p>
            </div>
          </div>

          <div className="relative w-full md:w-64">
            <Search className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              placeholder="بحث بالاسم أو البريد أو المنطقة..."
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 pr-9 pl-3 py-2 text-xs"
            />
          </div>
        </div>

        {/* Role filter tabs */}
        <div className="flex flex-wrap items-center gap-1.5">
          {(
            [
              { id: 'all', label: 'الكل' },
              { id: 'admin', label: 'مدير عام' },
              { id: 'technician', label: 'فني شبكة' },
              { id: 'collector', label: 'محصّل' },
              { id: 'viewer', label: 'مشاهد' },
              { id: 'pending', label: 'بانتظار الموافقة' },
              { id: 'disabled', label: 'موقوف' },
            ] as const
          ).map((f) => (
            <button
              key={f.id}
              type="button"
              onClick={() => setRoleFilter(f.id)}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                roleFilter === f.id
                  ? 'bg-sky-600 text-white'
                  : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
              }`}
            >
              {f.label}
            </button>
          ))}
        </div>

        {/* Users List */}
        {filteredUsers.length === 0 ? (
          <div className="py-10 text-center text-xs text-slate-500 dark:text-slate-400">
            لا توجد حسابات مطابقة للتصفية الحالية.
          </div>
        ) : (
          <div className="space-y-3">
            {filteredUsers.map((member) => {
              const memberTabs = resolveUserAllowedTabs(member);
              const modifyCheck = canModifyTargetUser(user, member);
              const isOwner = isPrimaryAdminEmail(member.email);
              const isSelf = member.uid === user?.uid;
              const isExpanded = expandedUid === member.uid;
              const draft = drafts[member.uid];

              return (
                <div
                  key={member.uid}
                  className={`rounded-xl border transition-colors ${
                    member.disabled
                      ? 'border-rose-200 dark:border-rose-900/70 bg-rose-50/30 dark:bg-rose-950/15'
                      : member.role === 'pending'
                        ? 'border-amber-200 dark:border-amber-900/70 bg-amber-50/30 dark:bg-amber-950/15'
                        : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900'
                  }`}
                >
                  <div className="p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                    <div className="space-y-1.5 min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-bold text-slate-900 dark:text-white">
                          {member.displayName || member.email}
                        </span>
                        <span
                          className={`px-2 py-0.5 rounded-md border text-[11px] font-bold ${roleBadgeClass(
                            member.role
                          )}`}
                        >
                          {ROLE_LABELS[member.role]}
                        </span>
                        {isOwner && (
                          <span className="px-2 py-0.5 rounded-md bg-slate-900 dark:bg-sky-600 text-white text-[10px] font-bold">
                            المالك الرئيسي
                          </span>
                        )}
                        {isSelf && !isOwner && (
                          <span className="px-2 py-0.5 rounded-md bg-slate-200 dark:bg-slate-700 text-slate-700 dark:text-slate-200 text-[10px] font-bold">
                            حسابك الحالي
                          </span>
                        )}
                        {member.disabled && (
                          <span className="px-2 py-0.5 rounded-md bg-rose-100 dark:bg-rose-950 text-rose-700 dark:text-rose-300 text-[10px] font-bold">
                            موقوف مؤقتاً
                          </span>
                        )}
                        {member.collectorZone && (
                          <span className="px-2 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 text-[10px] font-semibold">
                            المنطقة: {member.collectorZone}
                          </span>
                        )}
                      </div>

                      <div className="text-xs font-mono-num text-slate-500 dark:text-slate-400" dir="ltr">
                        {member.email}
                      </div>

                      {/* Visible Tabs Preview Chips */}
                      <div className="flex flex-wrap items-center gap-1 pt-1">
                        <span className="text-[11px] text-slate-500 dark:text-slate-400 ml-1">
                          يشاهد ({memberTabs.length} أقسام):
                        </span>
                        {memberTabs.length === 0 ? (
                          <span className="text-[11px] text-amber-600 dark:text-amber-400 font-semibold">
                            لا توجد أقسام مفعّلة حالياً
                          </span>
                        ) : memberTabs.length === ALL_ADMIN_TABS.length ? (
                          <span className="px-2 py-0.5 rounded bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 text-[10px] font-semibold">
                            كل أقسام النظام ({ALL_ADMIN_TABS.length})
                          </span>
                        ) : (
                          <>
                            {memberTabs.slice(0, 6).map((t) => (
                              <span
                                key={t}
                                className="px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 text-[10px] font-medium"
                              >
                                {tabLabelMap.get(t) || t}
                              </span>
                            ))}
                            {memberTabs.length > 6 && (
                              <span className="px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-500 text-[10px] font-semibold">
                                +{memberTabs.length - 6} أخرى
                              </span>
                            )}
                          </>
                        )}
                      </div>
                    </div>

                    {/* Action Buttons */}
                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      {modifyCheck.allowed ? (
                        <>
                          <button
                            type="button"
                            onClick={() => openEditorFor(member)}
                            className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-bold transition-colors cursor-pointer ${
                              member.role === 'pending'
                                ? 'bg-emerald-600 hover:bg-emerald-700 text-white'
                                : isExpanded
                                  ? 'bg-sky-600 text-white'
                                  : 'border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-800 dark:text-slate-100'
                            }`}
                          >
                            <Sliders className="w-3.5 h-3.5" />
                            {member.role === 'pending'
                              ? 'تفعيل وتحديد الصلاحيات'
                              : 'تعديل الصلاحيات والأقسام'}
                            {isExpanded ? (
                              <ChevronUp className="w-3.5 h-3.5" />
                            ) : (
                              <ChevronDown className="w-3.5 h-3.5" />
                            )}
                          </button>

                          {member.role !== 'pending' && (
                            <button
                              type="button"
                              disabled={savingUid === member.uid}
                              onClick={() => void handleQuickToggleDisabled(member)}
                              className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border text-xs font-semibold transition-colors cursor-pointer disabled:opacity-60 ${
                                member.disabled
                                  ? 'border-emerald-300 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-50 dark:hover:bg-emerald-950/40'
                                  : 'border-rose-200 dark:border-rose-900 text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40'
                              }`}
                            >
                              <Ban className="w-3.5 h-3.5" />
                              {member.disabled ? 'إعادة تفعيل' : 'إيقاف مؤقت'}
                            </button>
                          )}
                        </>
                      ) : (
                        <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400 text-[11px] font-medium">
                          <Lock className="w-3.5 h-3.5" />
                          {isOwner ? 'حساب محمي' : 'حسابك الحالي'}
                        </span>
                      )}
                    </div>
                  </div>

                  {/* Expandable Inline Permissions & Tabs Editor */}
                  {isExpanded && draft && (
                    <div className="border-t border-slate-200 dark:border-slate-800 p-4 sm:p-5 bg-slate-50/60 dark:bg-slate-950/40 space-y-5">
                      <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
                        <div className="md:col-span-4 space-y-1">
                          <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                            نوع الصلاحية (الدور)
                          </label>
                          <select
                            value={draft.role}
                            onChange={(e) => {
                              const nextRole = e.target.value as UserRole;
                              updateMemberDraft(member.uid, (prev) => ({
                                ...prev,
                                role: nextRole,
                                allowedTabs: getDefaultTabsForRole(nextRole),
                                permissions: getDefaultPermissionsForRole(nextRole),
                              }));
                            }}
                            className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs font-semibold"
                          >
                            {ASSIGNABLE_ROLES.map((r) => (
                              <option key={r} value={r}>
                                {ROLE_LABELS[r]}
                              </option>
                            ))}
                          </select>
                        </div>

                        <div className="md:col-span-5 space-y-1">
                          <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                            المنطقة / البرج المخصص (اختياري)
                          </label>
                          <input
                            type="text"
                            value={draft.collectorZone}
                            onChange={(e) =>
                              updateMemberDraft(member.uid, (prev) => ({
                                ...prev,
                                collectorZone: e.target.value,
                              }))
                            }
                            placeholder="مثال: برج 1 / المنطقة الشرقية"
                            className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs"
                          />
                        </div>

                        <div className="md:col-span-3">
                          <label className="flex items-center gap-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs font-semibold cursor-pointer">
                            <input
                              type="checkbox"
                              checked={draft.disabled}
                              onChange={(e) =>
                                updateMemberDraft(member.uid, (prev) => ({
                                  ...prev,
                                  disabled: e.target.checked,
                                }))
                              }
                              className="h-4 w-4 rounded border-slate-300 text-rose-600 focus:ring-rose-500 cursor-pointer"
                            />
                            <span className="text-rose-600 dark:text-rose-400">
                              إيقاف الحساب مؤقتاً
                            </span>
                          </label>
                        </div>
                      </div>

                      <PermissionsMatrixEditor
                        role={draft.role}
                        allowedTabs={draft.allowedTabs}
                        permissions={draft.permissions}
                        onChangeTabs={(tabs) =>
                          updateMemberDraft(member.uid, (prev) => ({
                            ...prev,
                            allowedTabs: tabs,
                          }))
                        }
                        onChangePermissions={(perms) =>
                          updateMemberDraft(member.uid, (prev) => ({
                            ...prev,
                            permissions: perms,
                          }))
                        }
                      />

                      <div className="flex flex-wrap items-center justify-end gap-2 pt-3 border-t border-slate-200 dark:border-slate-800">
                        <button
                          type="button"
                          onClick={() => setExpandedUid(null)}
                          className="px-4 py-2 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                        >
                          إلغاء
                        </button>
                        <button
                          type="button"
                          disabled={savingUid === member.uid}
                          onClick={() => void handleSaveMember(member)}
                          className="inline-flex items-center gap-1.5 px-5 py-2 rounded-lg bg-sky-600 hover:bg-sky-700 disabled:opacity-60 text-white text-xs font-bold cursor-pointer"
                        >
                          <Save className="w-3.5 h-3.5" />
                          {savingUid === member.uid
                            ? 'جاري الحفظ...'
                            : 'حفظ الصلاحيات والأقسام'}
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Pending Invites List */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-3">
        <div className="flex items-center gap-2 border-b border-slate-100 dark:border-slate-800 pb-3">
          <Clock className="w-4 h-4 text-amber-500" />
          <div>
            <h3 className="text-sm font-bold text-slate-900 dark:text-white">
              الدعوات المعتمدة والمعلّقة ({adminInvites.length})
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              أي بريد هنا يحصل تلقائياً على دوره والأقسام المخصصة له فور تسجيل الدخول وتأكيد البريد الإلكتروني.
            </p>
          </div>
        </div>

        {adminInvites.length === 0 ? (
          <div className="py-6 text-center text-xs text-slate-500 dark:text-slate-400">
            لا توجد دعوات معلّقة حالياً.
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {adminInvites.map((inv) => {
              const role = inv.role || 'admin';
              const tabs = inv.allowedTabs || getDefaultTabsForRole(role);
              return (
                <div
                  key={inv.email}
                  className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/50 p-3.5 flex items-start justify-between gap-3"
                >
                  <div className="min-w-0 space-y-1.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className="font-mono-num text-xs font-bold text-slate-900 dark:text-white truncate"
                        dir="ltr"
                      >
                        {inv.email}
                      </span>
                      <span
                        className={`px-2 py-0.5 rounded-md border text-[10px] font-bold ${roleBadgeClass(
                          role
                        )}`}
                      >
                        {ROLE_LABELS[role]}
                      </span>
                    </div>
                    {(inv.note || inv.collectorZone) && (
                      <div className="text-[11px] text-slate-500 dark:text-slate-400 flex flex-wrap gap-2">
                        {inv.note && <span>{inv.note}</span>}
                        {inv.collectorZone && <span>· المنطقة: {inv.collectorZone}</span>}
                      </div>
                    )}
                    <div className="text-[11px] text-slate-500 dark:text-slate-400 flex items-center gap-1">
                      <UserCog className="w-3.5 h-3.5 text-sky-500 shrink-0" />
                      <span>الأقسام المسموحة: {tabs.length} قسم</span>
                    </div>
                  </div>
                  <button
                    type="button"
                    aria-label={`إلغاء دعوة ${inv.email}`}
                    onClick={async () => {
                      await revokeAdminInvite(inv.email);
                      setNotice(`تم إلغاء دعوة ${inv.email}.`);
                    }}
                    className="p-2 rounded-lg text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40 cursor-pointer shrink-0"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};
