import React, { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BarChart3,
  Bell,
  CornerUpLeft,
  CreditCard,
  HardDrive,
  Headphones,
  LayoutDashboard,
  LogOut,
  MapPin,
  Menu,
  Moon,
  Network,
  Radio,
  RefreshCw,
  Router,
  Settings,
  ShieldAlert,
  ShieldCheck,
  Sliders,
  Sun,
  UserCheck,
  Users,
  Wallet,
  X,
} from 'lucide-react';
import { AppUpdateGate } from './components/AppUpdateGate';
import { ErrorBoundary } from './components/ErrorBoundary';
import { LoginScreen } from './components/LoginScreen';
import {
  LiveNotificationToastStack,
  NotificationBellButton,
} from './components/NotificationCenter';
import { PWAInstallButton } from './components/PWAInstallButton';
import { NetWatchProvider, useNetWatch } from './context/NetWatchContext';
import { NotificationProvider } from './context/NotificationContext';
import { WispOpsProvider, useWispOps } from './context/WispOpsContext';
import {
  EXIT_CONFIRM_WINDOW_MS,
  isAdminVaultConfigured,
  reduceBackNavigation,
} from './lib/adminVault';
import { nativeExitApp } from './lib/nativeBridge';
import type { NotificationTargetTab } from './lib/notificationEngine';
import {
  ROLE_LABELS,
  canUserViewTab,
  getFirstAllowedTab,
  isUserAccountActive,
} from './lib/rbacPermissions';
import type { ActiveTab } from './types/netwatch';

const AdminSetupHubPage = lazy(() =>
  import('./components/AdminSetupHubPage').then((m) => ({ default: m.AdminSetupHubPage }))
);
const AlertsPage = lazy(() =>
  import('./components/AlertsPage').then((m) => ({ default: m.AlertsPage }))
);
const AppUpdatesPage = lazy(() =>
  import('./components/AppUpdatesPage').then((m) => ({ default: m.AppUpdatesPage }))
);
const BackupsPage = lazy(() =>
  import('./components/BackupsPage').then((m) => ({ default: m.BackupsPage }))
);
const BillingPage = lazy(() =>
  import('./components/BillingPage').then((m) => ({ default: m.BillingPage }))
);
const ClientsPage = lazy(() =>
  import('./components/ClientsPage').then((m) => ({ default: m.ClientsPage }))
);
const CustomerPortalAdminPage = lazy(() =>
  import('./components/CustomerPortalAdminPage').then((m) => ({ default: m.CustomerPortalAdminPage }))
);
const CustomerPortalView = lazy(() =>
  import('./components/CustomerPortalView').then((m) => ({ default: m.CustomerPortalView }))
);
const DeviceDetailView = lazy(() =>
  import('./components/DeviceDetailView').then((m) => ({ default: m.DeviceDetailView }))
);
const GeoMapPage = lazy(() =>
  import('./components/GeoMapPage').then((m) => ({ default: m.GeoMapPage }))
);
const MikrotikExplorerPage = lazy(() =>
  import('./components/MikrotikExplorerPage').then((m) => ({ default: m.MikrotikExplorerPage }))
);
const OverviewPage = lazy(() =>
  import('./components/OverviewPage').then((m) => ({ default: m.OverviewPage }))
);
const ReportsPage = lazy(() =>
  import('./components/ReportsPage').then((m) => ({ default: m.ReportsPage }))
);
const SettingsPage = lazy(() =>
  import('./components/SettingsPage').then((m) => ({ default: m.SettingsPage }))
);
const TicketsRenewalsPage = lazy(() =>
  import('./components/TicketsRenewalsPage').then((m) => ({ default: m.TicketsRenewalsPage }))
);
const TopologyPage = lazy(() =>
  import('./components/TopologyPage').then((m) => ({ default: m.TopologyPage }))
);
const UserManagerPage = lazy(() =>
  import('./components/UserManagerPage').then((m) => ({ default: m.UserManagerPage }))
);
const UsersPermissionsPage = lazy(() =>
  import('./components/UsersPermissionsPage').then((m) => ({ default: m.UsersPermissionsPage }))
);

const PageLoadingFallback: React.FC = () => (
  <div className="min-h-[240px] flex items-center justify-center text-sm text-slate-500 dark:text-slate-400">
    جاري تحميل الصفحة...
  </div>
);

const NAV_ITEMS: Array<{
  id: ActiveTab;
  label: string;
  shortLabel?: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { id: 'setup', label: 'الإعداد والربط', shortLabel: 'الإعداد', icon: Sliders },
  { id: 'overview', label: 'نظرة عامة', shortLabel: 'الأجهزة', icon: LayoutDashboard },
  { id: 'billing', label: 'الفواتير والتحصيل', shortLabel: 'التحصيل', icon: Wallet },
  { id: 'tickets', label: 'الطلبات والدعم', shortLabel: 'الطلبات', icon: Headphones },
  { id: 'mikrotik', label: 'اتصال الميكروتيك', shortLabel: 'الميكروتيك', icon: Router },
  { id: 'userman', label: 'اليوزر مانجر', shortLabel: 'اليوزر مانجر', icon: CreditCard },
  { id: 'portal', label: 'بوابة العملاء', shortLabel: 'البوابة', icon: UserCheck },
  { id: 'reports', label: 'التقارير الذكية', shortLabel: 'التقارير', icon: BarChart3 },
  { id: 'geomap', label: 'الخريطة الجغرافية', shortLabel: 'GPS', icon: MapPin },
  { id: 'alerts', label: 'التنبيهات', icon: Bell },
  { id: 'clients', label: 'العملاء', icon: Users },
  { id: 'topology', label: 'خريطة الشبكة', icon: Network },
  { id: 'backups', label: 'النسخ الاحتياطي', icon: HardDrive },
  { id: 'updates', label: 'تحديث التطبيق', shortLabel: 'التحديثات', icon: RefreshCw },
  { id: 'users', label: 'المستخدمين والصلاحيات', shortLabel: 'المستخدمين', icon: ShieldCheck },
  { id: 'settings', label: 'الإعدادات', icon: Settings },
];

const MOBILE_BOTTOM_TABS: ActiveTab[] = ['overview', 'billing', 'tickets', 'portal'];

interface ExitGuardToastProps {
  visible: boolean;
  toastKey: number;
  onDismiss: () => void;
}

const ExitGuardToast: React.FC<ExitGuardToastProps> = ({ visible, toastKey, onDismiss }) => {
  const [shrinking, setShrinking] = useState(false);

  useEffect(() => {
    if (!visible) {
      setShrinking(false);
      return;
    }
    setShrinking(false);
    const raf = window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => setShrinking(true));
    });
    return () => window.cancelAnimationFrame(raf);
  }, [visible, toastKey]);

  if (!visible) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="exit-guard-toast"
      dir="rtl"
      className="fixed bottom-20 lg:bottom-6 left-1/2 -translate-x-1/2 z-50 w-[min(92vw,360px)] rounded-xl border border-slate-700/90 bg-slate-900/95 text-white shadow-2xl backdrop-blur-md overflow-hidden"
    >
      <div className="px-4 py-3 flex items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-9 h-9 rounded-lg bg-sky-500/20 border border-sky-400/30 text-sky-300 flex items-center justify-center shrink-0">
            <CornerUpLeft className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <div className="text-xs font-bold text-white leading-snug">
              اسحب أو اضغط رجوع مرة أخرى للخروج
            </div>
            <div className="text-[11px] text-slate-300 mt-0.5 flex items-center gap-1.5">
              <span className="font-mono-num text-sky-300 font-semibold">1 / 2</span>
              <span>حماية ضد الخروج غير المقصود</span>
            </div>
          </div>
        </div>
        <button
          type="button"
          onClick={onDismiss}
          aria-label="إلغاء تنبيه الخروج"
          className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition-colors cursor-pointer shrink-0"
        >
          <X className="w-4 h-4" />
        </button>
      </div>
      <div className="h-1 w-full bg-slate-800">
        <div
          key={toastKey}
          className={`h-full bg-sky-400 transition-[width] duration-[2500ms] ease-linear ${
            shrinking ? 'w-0' : 'w-full'
          }`}
        />
      </div>
    </div>
  );
};

const DashboardShell: React.FC = () => {
  const {
    mode,
    authReady,
    user,
    alerts,
    adminVault,
    adminVaultCloudLoaded,
    logout,
  } = useNetWatch();
  const { renewalRequests, supportTickets } = useWispOps();

  const pendingTicketsBadge = useMemo(
    () =>
      renewalRequests.filter((r) => r.status === 'pending').length +
      supportTickets.filter((t) => t.status !== 'resolved').length,
    [renewalRequests, supportTickets]
  );

  const visibleNavItems = useMemo(
    () => NAV_ITEMS.filter((item) => canUserViewTab(user, item.id)),
    [user]
  );

  const visibleMobileBottomTabs = useMemo(() => {
    const preferred = MOBILE_BOTTOM_TABS.filter((tabId) => canUserViewTab(user, tabId));
    if (preferred.length >= 4) return preferred.slice(0, 4);
    const seen = new Set<ActiveTab>(preferred);
    const extras = visibleNavItems
      .map((item) => item.id)
      .filter((id) => !seen.has(id))
      .slice(0, 4 - preferred.length);
    return [...preferred, ...extras];
  }, [user, visibleNavItems]);

  const [activeTab, setActiveTab] = useState<ActiveTab>('overview');
  const [tabHistory, setTabHistory] = useState<ActiveTab[]>([]);
  const [selectedDeviceId, setSelectedDeviceId] = useState<string | null>(null);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  // Double-swipe / double-back exit guard state
  const [exitToastVisible, setExitToastVisible] = useState(false);
  const [exitToastKey, setExitToastKey] = useState(0);
  const lastExitPromptAtRef = useRef<number>(0);
  const exitTimerRef = useRef<number | null>(null);
  const firstRunRedirectedRef = useRef(false);

  const [darkMode, setDarkMode] = useState<boolean>(() => {
    if (typeof window === 'undefined') return true;
    const saved = window.localStorage.getItem('netwatch-theme');
    if (saved === 'light') return false;
    if (saved === 'dark') return true;
    return true;
  });

  useEffect(() => {
    document.documentElement.classList.toggle('dark', darkMode);
    window.localStorage.setItem('netwatch-theme', darkMode ? 'dark' : 'light');
  }, [darkMode]);

  // Enforce RBAC tab access immediately if user role/allowedTabs changes
  useEffect(() => {
    if (mode !== 'firebase' || !user) return;
    if (!canUserViewTab(user, activeTab)) {
      setActiveTab(getFirstAllowedTab(user));
      setSelectedDeviceId(null);
    }
  }, [mode, user, activeTab]);

  // Wait for Firestore cloud vault to finish hydrating before deciding whether first-run setup is needed,
  // so fresh installs / second admin phones automatically receive saved router settings without flashing setup.
  useEffect(() => {
    if (mode !== 'firebase') {
      firstRunRedirectedRef.current = false;
      return;
    }
    if (!adminVaultCloudLoaded) return;
    if (!firstRunRedirectedRef.current) {
      firstRunRedirectedRef.current = true;
      if (!isAdminVaultConfigured(adminVault) && canUserViewTab(user, 'setup')) {
        setActiveTab('setup');
      }
    }
  }, [mode, user, adminVault, adminVaultCloudLoaded]);

  const dismissExitToast = useCallback(() => {
    if (exitTimerRef.current !== null) {
      window.clearTimeout(exitTimerRef.current);
      exitTimerRef.current = null;
    }
    lastExitPromptAtRef.current = 0;
    setExitToastVisible(false);
  }, []);

  const navSnapshotRef = useRef({
    mode,
    mobileMenuOpen,
    selectedDeviceId,
    activeTab,
    tabHistory,
  });

  useEffect(() => {
    navSnapshotRef.current = {
      mode,
      mobileMenuOpen,
      selectedDeviceId,
      activeTab,
      tabHistory,
    };
  }, [mode, mobileMenuOpen, selectedDeviceId, activeTab, tabHistory]);

  const handleAndroidBack = useCallback(() => {
    const snap = navSnapshotRef.current;
    const now = Date.now();
    const isAdminDashboard = snap.mode === 'firebase';
    const rootTab = getFirstAllowedTab(user);

    const decision = reduceBackNavigation(
      isAdminDashboard
        ? {
            mobileMenuOpen: snap.mobileMenuOpen,
            selectedDeviceId: snap.selectedDeviceId,
            activeTab: snap.activeTab,
            tabHistory: snap.tabHistory,
            rootTab,
            lastExitPromptAt: lastExitPromptAtRef.current,
          }
        : {
            mobileMenuOpen: false,
            selectedDeviceId: null,
            activeTab: 'overview',
            tabHistory: [],
            rootTab: 'overview',
            lastExitPromptAt: lastExitPromptAtRef.current,
          },
      now,
      EXIT_CONFIRM_WINDOW_MS
    );

    if (decision.action === 'close_menu') {
      setMobileMenuOpen(false);
      dismissExitToast();
      return;
    }
    if (decision.action === 'close_device_detail') {
      setSelectedDeviceId(null);
      dismissExitToast();
      return;
    }
    if (decision.action === 'pop_tab') {
      setTabHistory(decision.remainingHistory);
      setActiveTab(decision.nextTab);
      dismissExitToast();
      return;
    }
    if (decision.action === 'go_root') {
      setTabHistory([]);
      setActiveTab(decision.nextTab);
      dismissExitToast();
      return;
    }
    if (decision.action === 'arm_exit') {
      lastExitPromptAtRef.current = decision.promptAt;
      setExitToastVisible(true);
      setExitToastKey((k) => k + 1);
      if (exitTimerRef.current !== null) {
        window.clearTimeout(exitTimerRef.current);
      }
      exitTimerRef.current = window.setTimeout(() => {
        lastExitPromptAtRef.current = 0;
        setExitToastVisible(false);
        exitTimerRef.current = null;
      }, EXIT_CONFIRM_WINDOW_MS);
      return;
    }
    if (decision.action === 'exit_app') {
      dismissExitToast();
      void nativeExitApp();
    }
  }, [dismissExitToast, user]);

  // Listen to native Android back button / edge swipe-back event from MainActivity.java
  useEffect(() => {
    const onNativeBack = () => {
      handleAndroidBack();
    };
    window.addEventListener('mousaad:android-back', onNativeBack);
    return () => {
      window.removeEventListener('mousaad:android-back', onNativeBack);
      if (exitTimerRef.current !== null) {
        window.clearTimeout(exitTimerRef.current);
      }
    };
  }, [handleAndroidBack]);

  const activeAlertsCount = useMemo(
    () => alerts.filter((a) => !a.resolvedAt).length,
    [alerts]
  );

  const vaultReady = useMemo(() => isAdminVaultConfigured(adminVault), [adminVault]);

  if (!authReady && mode === 'unauthenticated') {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 dark:bg-slate-950 text-sm text-slate-500">
        جاري التحقق من الجلسة...
      </div>
    );
  }

  if (mode === 'unauthenticated') {
    return (
      <>
        <LoginScreen />
        <AppUpdateGate />
        <ExitGuardToast
          visible={exitToastVisible}
          toastKey={exitToastKey}
          onDismiss={dismissExitToast}
        />
      </>
    );
  }

  // Dedicated, isolated Customer Self-Service Dashboard
  if (mode === 'customer') {
    return (
      <>
        <Suspense fallback={<PageLoadingFallback />}>
          <CustomerPortalView
            darkMode={darkMode}
            onToggleDarkMode={() => setDarkMode((d) => !d)}
          />
        </Suspense>
        <AppUpdateGate />
        <ExitGuardToast
          visible={exitToastVisible}
          toastKey={exitToastKey}
          onDismiss={dismissExitToast}
        />
      </>
    );
  }

  // Guard: suspended, pending, or zero-section accounts cannot view admin screens
  if (!isUserAccountActive(user) || visibleNavItems.length === 0) {
    return (
      <div
        className="min-h-screen bg-slate-50 dark:bg-slate-950 flex items-center justify-center p-4"
        dir="rtl"
      >
        <div className="w-full max-w-md rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 sm:p-8 text-center space-y-4 shadow-sm">
          <div className="mx-auto w-12 h-12 rounded-xl bg-amber-100 dark:bg-amber-950/70 text-amber-600 dark:text-amber-400 flex items-center justify-center">
            <ShieldAlert className="w-6 h-6" />
          </div>
          <h1 className="text-lg font-bold text-slate-900 dark:text-white">
            {user?.disabled
              ? 'الحساب موقوف مؤقتاً'
              : user?.role === 'pending'
                ? 'حسابك بانتظار موافقة الإدارة'
                : 'لا توجد أقسام مفعّلة لحسابك'}
          </h1>
          <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
            {user?.disabled
              ? 'تم إيقاف حسابك مؤقتاً من قِبل مدير الشبكة. تواصل مع الإدارة لإعادة تفعيل الصلاحيات.'
              : user?.role === 'pending'
                ? 'تم تسجيل حسابك بنجاح، يرجى التواصل مع مدير الشبكة لتحديد دورك والأقسام المسموح لك برؤيتها.'
                : 'لم يتم تحديد أي أقسام مرئية لهذا الحساب بعد. تواصل مع مدير الشبكة لتفعيل الأقسام المطلوبة.'}
          </p>
          <div className="text-xs font-mono-num text-slate-400" dir="ltr">
            {user?.email}
          </div>
          <button
            type="button"
            onClick={logout}
            className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-slate-900 dark:bg-slate-800 hover:bg-slate-800 dark:hover:bg-slate-700 text-white text-xs font-bold transition-colors cursor-pointer"
          >
            <LogOut className="w-4 h-4" />
            تسجيل الخروج
          </button>
        </div>
      </div>
    );
  }

  const handleNavClick = (tab: ActiveTab) => {
    if (!canUserViewTab(user, tab)) return;
    if (tab !== activeTab) {
      setTabHistory((prev) => {
        const next = [...prev.filter((t) => t !== tab), activeTab];
        return next.slice(-15);
      });
    }
    setActiveTab(tab);
    setSelectedDeviceId(null);
    setMobileMenuOpen(false);
    dismissExitToast();
  };

  const handleOpenDevice = (deviceId: string) => {
    setSelectedDeviceId(deviceId);
    dismissExitToast();
  };

  const handleNotificationNavigate = (tab: NotificationTargetTab, targetId?: string) => {
    if (tab === 'alerts' && targetId) {
      if (canUserViewTab(user, 'alerts')) handleNavClick('alerts');
      return;
    }
    const adminTabs: ActiveTab[] = [
      'overview',
      'alerts',
      'tickets',
      'billing',
      'portal',
      'userman',
      'users',
      'settings',
    ];
    if (adminTabs.includes(tab as ActiveTab) && canUserViewTab(user, tab as ActiveTab)) {
      handleNavClick(tab as ActiveTab);
    } else if (tab === 'devices' && canUserViewTab(user, 'overview')) {
      handleNavClick('overview');
    }
  };

  const currentTitle = selectedDeviceId
    ? 'تفاصيل الجهاز'
    : NAV_ITEMS.find((i) => i.id === activeTab)?.label ?? 'نظرة عامة';

  return (
    <div
      className="min-h-screen flex bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
      dir="rtl"
    >
      {/* Desktop Sidebar */}
      <aside className="hidden lg:flex lg:flex-col lg:w-64 border-l border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shrink-0">
        <div className="h-16 px-5 flex items-center gap-3 border-b border-slate-200 dark:border-slate-800">
          <div className="w-8 h-8 rounded-lg bg-slate-900 dark:bg-sky-600 text-white flex items-center justify-center shrink-0">
            <Radio className="w-4 h-4" />
          </div>
          <span className="text-base font-bold tracking-tight text-slate-900 dark:text-white truncate">
            Mossad Net
          </span>
        </div>

        <nav className="flex-1 p-3 space-y-1 overflow-y-auto" aria-label="التنقل الرئيسي">
          {visibleNavItems.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id && !selectedDeviceId;
            return (
              <button
                key={item.id}
                type="button"
                data-testid={`nav-${item.id}`}
                onClick={() => handleNavClick(item.id)}
                className={`w-full flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-lg text-sm font-medium transition-colors cursor-pointer ${
                  active
                    ? 'bg-sky-50 dark:bg-sky-950/60 text-sky-700 dark:text-sky-300 font-semibold'
                    : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800/70'
                }`}
              >
                <span className="flex items-center gap-3 whitespace-nowrap">
                  <Icon className="w-4 h-4 shrink-0" />
                  {item.label}
                </span>
                {item.id === 'setup' && (
                  <span
                    className={`w-2 h-2 rounded-full shrink-0 ${
                      vaultReady ? 'bg-emerald-500' : 'bg-amber-500'
                    }`}
                    title={vaultReady ? 'بيانات الربط محفوظة' : 'بانتظار الإعداد'}
                  />
                )}
                {item.id === 'alerts' && activeAlertsCount > 0 && (
                  <span className="font-mono-num text-xs font-bold text-rose-600 dark:text-rose-400">
                    {activeAlertsCount}
                  </span>
                )}
                {item.id === 'tickets' && pendingTicketsBadge > 0 && (
                  <span className="font-mono-num text-xs font-bold text-emerald-600 dark:text-emerald-400">
                    {pendingTicketsBadge}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        <div className="p-4 border-t border-slate-200 dark:border-slate-800 space-y-3 text-xs">
          <div className="space-y-0.5">
            <div className="font-semibold text-slate-800 dark:text-slate-200 truncate">
              {user?.displayName || user?.email}
            </div>
            <div className="text-slate-500 dark:text-slate-400">
              صلاحية: {user ? ROLE_LABELS[user.role] : 'مشاهد'}
              {user?.collectorZone ? ` · ${user.collectorZone}` : ''}
            </div>
          </div>
          <button
            type="button"
            onClick={logout}
            className="w-full inline-flex items-center justify-center gap-2 px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
          >
            <LogOut className="w-3.5 h-3.5" />
            تسجيل الخروج
          </button>
        </div>
      </aside>

      {/* Mobile Drawer */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex" dir="rtl">
          <div
            className="fixed inset-0 bg-slate-950/60"
            onClick={() => setMobileMenuOpen(false)}
          />
          <aside className="relative w-72 max-w-[82vw] bg-white dark:bg-slate-900 border-l border-slate-200 dark:border-slate-800 flex flex-col z-10">
            <div className="h-14 px-4 flex items-center justify-between border-b border-slate-200 dark:border-slate-800">
              <span className="text-base font-bold text-slate-900 dark:text-white">
                Mossad Net
              </span>
              <button
                type="button"
                aria-label="إغلاق القائمة"
                onClick={() => setMobileMenuOpen(false)}
                className="p-2 text-slate-500 hover:text-slate-900 dark:hover:text-white"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <nav className="flex-1 p-3 space-y-1 overflow-y-auto">
              {visibleNavItems.map((item) => {
                const Icon = item.icon;
                const active = activeTab === item.id && !selectedDeviceId;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => handleNavClick(item.id)}
                    className={`w-full min-h-[44px] flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-lg text-sm font-medium ${
                      active
                        ? 'bg-sky-50 dark:bg-sky-950/60 text-sky-700 dark:text-sky-300 font-semibold'
                        : 'text-slate-600 dark:text-slate-300'
                    }`}
                  >
                    <span className="flex items-center gap-3">
                      <Icon className="w-4 h-4" />
                      {item.label}
                    </span>
                    {item.id === 'setup' && (
                      <span
                        className={`w-2 h-2 rounded-full shrink-0 ${
                          vaultReady ? 'bg-emerald-500' : 'bg-amber-500'
                        }`}
                      />
                    )}
                    {item.id === 'alerts' && activeAlertsCount > 0 && (
                      <span className="font-mono-num text-xs font-bold text-rose-600 dark:text-rose-400">
                        {activeAlertsCount}
                      </span>
                    )}
                    {item.id === 'tickets' && pendingTicketsBadge > 0 && (
                      <span className="font-mono-num text-xs font-bold text-emerald-600 dark:text-emerald-400">
                        {pendingTicketsBadge}
                      </span>
                    )}
                  </button>
                );
              })}
            </nav>
            <div className="p-4 border-t border-slate-200 dark:border-slate-800">
              <button
                type="button"
                onClick={logout}
                className="w-full min-h-[44px] inline-flex items-center justify-center gap-2 px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium"
              >
                <LogOut className="w-3.5 h-3.5" />
                تسجيل الخروج
              </button>
            </div>
          </aside>
        </div>
      )}

      {/* Main Column */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* Top Bar */}
        <header className="sticky top-0 z-30 h-14 lg:h-16 px-4 lg:px-6 border-b border-slate-200 dark:border-slate-800 bg-white/95 dark:bg-slate-900/95 backdrop-blur-xs flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              aria-label="فتح قائمة التنقل"
              onClick={() => setMobileMenuOpen(true)}
              className="lg:hidden p-2 -mr-2 rounded-lg text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
            >
              <Menu className="w-5 h-5" />
            </button>
            <h1 className="text-base lg:text-lg font-bold text-slate-900 dark:text-white truncate">
              {currentTitle}
            </h1>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <PWAInstallButton />
            <NotificationBellButton
              testId="admin-notif-bell"
              onNavigate={handleNotificationNavigate}
            />
            <button
              type="button"
              onClick={() => setDarkMode((d) => !d)}
              aria-label={darkMode ? 'التبديل إلى الوضع الفاتح' : 'التبديل إلى الوضع الداكن'}
              className="min-w-[40px] min-h-[40px] inline-flex items-center justify-center rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
            >
              {darkMode ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </button>
          </div>
        </header>

        {/* Viewport Content */}
        <main className="flex-1 p-4 pb-20 lg:p-6 max-w-[1440px] w-full mx-auto">
          <Suspense fallback={<PageLoadingFallback />}>
            {selectedDeviceId ? (
              <DeviceDetailView
                deviceId={selectedDeviceId}
                onBack={() => setSelectedDeviceId(null)}
              />
            ) : activeTab === 'setup' ? (
              <AdminSetupHubPage onNavigateTab={handleNavClick} />
            ) : activeTab === 'overview' ? (
              <OverviewPage onSelectDevice={handleOpenDevice} />
            ) : activeTab === 'billing' ? (
              <BillingPage />
            ) : activeTab === 'tickets' ? (
              <TicketsRenewalsPage />
            ) : activeTab === 'mikrotik' ? (
              <MikrotikExplorerPage />
            ) : activeTab === 'userman' ? (
              <UserManagerPage />
            ) : activeTab === 'portal' ? (
              <CustomerPortalAdminPage />
            ) : activeTab === 'reports' ? (
              <ReportsPage />
            ) : activeTab === 'geomap' ? (
              <GeoMapPage />
            ) : activeTab === 'alerts' ? (
              <AlertsPage onSelectDevice={handleOpenDevice} />
            ) : activeTab === 'clients' ? (
              <ClientsPage />
            ) : activeTab === 'topology' ? (
              <TopologyPage onSelectDevice={handleOpenDevice} />
            ) : activeTab === 'backups' ? (
              <BackupsPage />
            ) : activeTab === 'updates' && canUserViewTab(user, 'updates') ? (
              <AppUpdatesPage />
            ) : activeTab === 'users' && canUserViewTab(user, 'users') ? (
              <UsersPermissionsPage />
            ) : canUserViewTab(user, 'settings') ? (
              <SettingsPage onNavigateTab={handleNavClick} />
            ) : (
              <OverviewPage onSelectDevice={handleOpenDevice} />
            )}
          </Suspense>
        </main>
      </div>

      {/* Compact Mobile Thumb-Zone Bottom Navigation Bar (keeps top + bottom <= 15% height) */}
      <nav
        aria-label="التنقل السريع للموبايل"
        data-testid="mobile-bottom-nav"
        className={`lg:hidden fixed bottom-0 inset-x-0 z-30 h-16 border-t border-slate-200 dark:border-slate-800 bg-white/95 dark:bg-slate-900/95 backdrop-blur-md grid ${
          visibleMobileBottomTabs.length <= 1
            ? 'grid-cols-2'
            : visibleMobileBottomTabs.length === 2
              ? 'grid-cols-3'
              : visibleMobileBottomTabs.length === 3
                ? 'grid-cols-4'
                : 'grid-cols-5'
        }`}
      >
        {visibleMobileBottomTabs.map((tabId) => {
          const item = NAV_ITEMS.find((n) => n.id === tabId)!;
          const Icon = item.icon;
          const active = activeTab === tabId && !selectedDeviceId;
          return (
            <button
              key={tabId}
              type="button"
              data-testid={`mobile-nav-${tabId}`}
              onClick={() => handleNavClick(tabId)}
              className={`relative min-h-[44px] flex flex-col items-center justify-center gap-1 text-[11px] font-medium transition-colors cursor-pointer ${
                active
                  ? 'text-sky-600 dark:text-sky-400 font-bold'
                  : 'text-slate-500 dark:text-slate-400'
              }`}
            >
              {active && (
                <span className="absolute top-0 inset-x-3 h-0.5 rounded-b bg-sky-600 dark:bg-sky-400" />
              )}
              <Icon className="w-4 h-4 shrink-0" />
              <span className="truncate max-w-[68px]">{item.shortLabel || item.label}</span>
            </button>
          );
        })}
        <button
          type="button"
          data-testid="mobile-nav-more"
          onClick={() => setMobileMenuOpen(true)}
          className="relative min-h-[44px] flex flex-col items-center justify-center gap-1 text-[11px] font-medium text-slate-500 dark:text-slate-400 cursor-pointer"
        >
          <div className="relative">
            <Menu className="w-4 h-4 shrink-0" />
            {(activeAlertsCount > 0 || pendingTicketsBadge > 0) && (
              <span className="absolute -top-1 -left-1.5 w-2 h-2 rounded-full bg-rose-500" />
            )}
          </div>
          <span>المزيد</span>
        </button>
      </nav>

      <AppUpdateGate onOpenAdminUpdates={() => handleNavClick('updates')} />

      <LiveNotificationToastStack onNavigate={handleNotificationNavigate} />

      <ExitGuardToast
        visible={exitToastVisible}
        toastKey={exitToastKey}
        onDismiss={dismissExitToast}
      />
    </div>
  );
};

export default function App() {
  return (
    <ErrorBoundary>
      <NetWatchProvider>
        <WispOpsProvider>
          <NotificationProvider>
            <DashboardShell />
          </NotificationProvider>
        </WispOpsProvider>
      </NetWatchProvider>
    </ErrorBoundary>
  );
}
