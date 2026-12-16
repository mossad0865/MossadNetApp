import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertOctagon,
  Bell,
  CreditCard,
  HardDrive,
  LayoutDashboard,
  LogOut,
  Menu,
  Moon,
  Network,
  Radio,
  Router,
  Settings,
  Sun,
  Users,
  X,
} from 'lucide-react';
import { AlertsPage } from './components/AlertsPage';
import { BackupsPage } from './components/BackupsPage';
import { ClientsPage } from './components/ClientsPage';
import { DeviceDetailView } from './components/DeviceDetailView';
import { ErrorBoundary } from './components/ErrorBoundary';
import { LoginScreen } from './components/LoginScreen';
import { MikrotikExplorerPage } from './components/MikrotikExplorerPage';
import { OverviewPage } from './components/OverviewPage';
import { OfflineIndicator, PWAInstallButton } from './components/PWAInstallButton';
import { SettingsPage } from './components/SettingsPage';
import { TopologyPage } from './components/TopologyPage';
import { UserManagerPage } from './components/UserManagerPage';
import { NetWatchProvider, useNetWatch } from './context/NetWatchContext';
import type { ActiveTab } from './types/netwatch';
import { formatRelativeArabic, isAgentHeartbeatStale } from './utils/metrics';

const NAV_ITEMS: Array<{ id: ActiveTab; label: string; icon: React.ComponentType<{ className?: string }> }> = [
  { id: 'overview', label: 'نظرة عامة', icon: LayoutDashboard },
  { id: 'mikrotik', label: 'اتصال الميكروتيك', icon: Router },
  { id: 'userman', label: 'اليوزر مانجر', icon: CreditCard },
  { id: 'alerts', label: 'التنبيهات', icon: Bell },
  { id: 'clients', label: 'العملاء', icon: Users },
  { id: 'topology', label: 'خريطة الشبكة', icon: Network },
  { id: 'backups', label: 'النسخ الاحتياطي', icon: HardDrive },
  { id: 'settings', label: 'الإعدادات', icon: Settings },
];

const DashboardShell: React.FC = () => {
  const { mode, authReady, user, alerts, agentHeartbeat, logout } = useNetWatch();
  const [activeTab, setActiveTab] = useState<ActiveTab>('overview');
  const [selectedDeviceId, setSelectedDeviceId] = useState<string | null>(null);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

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

  const activeAlertsCount = useMemo(
    () => alerts.filter((a) => !a.resolvedAt).length,
    [alerts]
  );

  const agentStale = useMemo(
    () => isAgentHeartbeatStale(agentHeartbeat?.lastHeartbeat),
    [agentHeartbeat]
  );

  if (!authReady && mode === 'unauthenticated') {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 dark:bg-slate-950 text-sm text-slate-500">
        جاري التحقق من الجلسة...
      </div>
    );
  }

  if (mode === 'unauthenticated') {
    return <LoginScreen />;
  }

  const handleNavClick = (tab: ActiveTab) => {
    setActiveTab(tab);
    setSelectedDeviceId(null);
    setMobileMenuOpen(false);
  };

  const handleOpenDevice = (deviceId: string) => {
    setSelectedDeviceId(deviceId);
  };

  const currentTitle = selectedDeviceId
    ? 'تفاصيل الجهاز'
    : NAV_ITEMS.find((i) => i.id === activeTab)?.label ?? 'نظرة عامة';

  return (
    <div className="min-h-screen flex bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100" dir="rtl">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:flex lg:flex-col lg:w-64 border-l border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shrink-0">
        <div className="h-16 px-5 flex items-center gap-3 border-b border-slate-200 dark:border-slate-800">
          <div className="w-8 h-8 rounded-lg bg-slate-900 dark:bg-sky-600 text-white flex items-center justify-center shrink-0">
            <Radio className="w-4 h-4" />
          </div>
          <span className="text-base font-bold tracking-tight text-slate-900 dark:text-white truncate">
            Mousaad Network App
          </span>
        </div>

        <nav className="flex-1 p-3 space-y-1" aria-label="التنقل الرئيسي">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id && !selectedDeviceId;
            return (
              <button
                key={item.id}
                type="button"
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
                {item.id === 'alerts' && activeAlertsCount > 0 && (
                  <span className="font-mono-num text-xs font-bold text-rose-600 dark:text-rose-400">
                    {activeAlertsCount}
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
              {user?.role === 'admin' ? 'صلاحية: مدير (Admin)' : 'صلاحية: مشاهد (Viewer)'}
              {mode === 'demo' ? ' · وضع تجريبي' : ''}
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
              <span className="text-base font-bold text-slate-900 dark:text-white">Mousaad Network App</span>
              <button
                type="button"
                aria-label="إغلاق القائمة"
                onClick={() => setMobileMenuOpen(false)}
                className="p-1.5 text-slate-500 hover:text-slate-900 dark:hover:text-white"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <nav className="flex-1 p-3 space-y-1">
              {NAV_ITEMS.map((item) => {
                const Icon = item.icon;
                const active = activeTab === item.id && !selectedDeviceId;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => handleNavClick(item.id)}
                    className={`w-full flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-lg text-sm font-medium ${
                      active
                        ? 'bg-sky-50 dark:bg-sky-950/60 text-sky-700 dark:text-sky-300 font-semibold'
                        : 'text-slate-600 dark:text-slate-300'
                    }`}
                  >
                    <span className="flex items-center gap-3">
                      <Icon className="w-4 h-4" />
                      {item.label}
                    </span>
                    {item.id === 'alerts' && activeAlertsCount > 0 && (
                      <span className="font-mono-num text-xs font-bold text-rose-600 dark:text-rose-400">
                        {activeAlertsCount}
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
                className="w-full inline-flex items-center justify-center gap-2 px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium"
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

          <div className="flex items-center gap-2.5 shrink-0">
            <PWAInstallButton />
            <button
              type="button"
              onClick={() => setDarkMode((d) => !d)}
              aria-label={darkMode ? 'التبديل إلى الوضع الفاتح' : 'التبديل إلى الوضع الداكن'}
              className="p-2 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
            >
              {darkMode ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </button>
          </div>
        </header>

        {/* Red Agent Heartbeat Warning Banner (> 2 minutes stale) */}
        {agentStale && (
          <div
            role="alert"
            data-testid="agent-offline-banner"
            className="bg-rose-600 text-white px-4 lg:px-6 py-2.5 text-xs sm:text-sm font-semibold flex flex-wrap items-center justify-between gap-2"
          >
            <div className="flex items-center gap-2">
              <AlertOctagon className="w-4 h-4 shrink-0" />
              <span>
                تنبيه حرج: الوكيل المحلي (Local Agent) متوقف أو لم يُرسل نبضة حياة منذ أكثر من دقيقتين — المراقبة الفعلية متوقفة حالياً!
              </span>
            </div>
            {agentHeartbeat?.lastHeartbeat && (
              <span className="tabular-nums text-xs opacity-90">
                آخر اتصال: {formatRelativeArabic(agentHeartbeat.lastHeartbeat)}
              </span>
            )}
          </div>
        )}

        {/* Viewport Content */}
        <main className="flex-1 p-4 lg:p-6 max-w-[1440px] w-full mx-auto">
          {selectedDeviceId ? (
            <DeviceDetailView
              deviceId={selectedDeviceId}
              onBack={() => setSelectedDeviceId(null)}
            />
          ) : activeTab === 'overview' ? (
            <OverviewPage onSelectDevice={handleOpenDevice} />
          ) : activeTab === 'mikrotik' ? (
            <MikrotikExplorerPage />
          ) : activeTab === 'userman' ? (
            <UserManagerPage />
          ) : activeTab === 'alerts' ? (
            <AlertsPage onSelectDevice={handleOpenDevice} />
          ) : activeTab === 'clients' ? (
            <ClientsPage />
          ) : activeTab === 'topology' ? (
            <TopologyPage onSelectDevice={handleOpenDevice} />
          ) : activeTab === 'backups' ? (
            <BackupsPage />
          ) : (
            <SettingsPage />
          )}
        </main>
      </div>

      <OfflineIndicator />
    </div>
  );
};

export default function App() {
  return (
    <ErrorBoundary>
      <NetWatchProvider>
        <DashboardShell />
      </NetWatchProvider>
    </ErrorBoundary>
  );
}
