import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Bell,
  BellOff,
  BellRing,
  CheckCheck,
  CheckCircle2,
  Info,
  Trash2,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { useNotifications } from '../context/NotificationContext';
import {
  NOTIFICATION_CATEGORY_LABELS,
  type AppNotificationItem,
  type NotificationSeverity,
  type NotificationTargetTab,
} from '../lib/notificationEngine';
import { formatRelativeArabic } from '../utils/metrics';

function severityIcon(severity: NotificationSeverity) {
  switch (severity) {
    case 'critical':
      return <AlertTriangle className="w-4 h-4 text-rose-500 shrink-0" />;
    case 'warning':
      return <BellRing className="w-4 h-4 text-amber-500 shrink-0" />;
    case 'success':
      return <CheckCircle2 className="w-4 h-4 text-emerald-500 shrink-0" />;
    default:
      return <Info className="w-4 h-4 text-sky-500 shrink-0" />;
  }
}

function severityToastClasses(severity: NotificationSeverity): string {
  switch (severity) {
    case 'critical':
      return 'border-rose-300 dark:border-rose-700/80 bg-white dark:bg-slate-900 shadow-lg shadow-rose-950/15';
    case 'warning':
      return 'border-amber-300 dark:border-amber-700/80 bg-white dark:bg-slate-900 shadow-lg shadow-amber-950/15';
    case 'success':
      return 'border-emerald-300 dark:border-emerald-700/80 bg-white dark:bg-slate-900 shadow-lg shadow-emerald-950/15';
    default:
      return 'border-sky-300 dark:border-sky-700/80 bg-white dark:bg-slate-900 shadow-lg shadow-sky-950/15';
  }
}

function severityStripClass(severity: NotificationSeverity): string {
  switch (severity) {
    case 'critical':
      return 'bg-rose-500';
    case 'warning':
      return 'bg-amber-500';
    case 'success':
      return 'bg-emerald-500';
    default:
      return 'bg-sky-500';
  }
}

interface NotificationBellButtonProps {
  testId?: string;
  onNavigate?: (tab: NotificationTargetTab, targetId?: string) => void;
}

export const NotificationBellButton: React.FC<NotificationBellButtonProps> = ({
  testId = 'notif-bell-btn',
  onNavigate,
}) => {
  const {
    items,
    unreadCount,
    prefs,
    osPermission,
    markRead,
    markAllRead,
    clearRead,
    updatePrefs,
    enableOsNotifications,
  } = useNotifications();

  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState<'all' | 'unread'>('all');
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [busyOs, setBusyOs] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onOutsideClick = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onOutsideClick);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onOutsideClick);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const visibleItems = useMemo(() => {
    if (filter === 'unread') return items.filter((i) => !i.read);
    return items;
  }, [items, filter]);

  const hasReadItems = useMemo(() => items.some((i) => i.read), [items]);

  const handleItemClick = (item: AppNotificationItem) => {
    if (!item.read) markRead(item.id);
    if (item.targetTab && onNavigate) {
      onNavigate(item.targetTab, item.targetId);
      setOpen(false);
    }
  };

  const handleEnableOs = async () => {
    setBusyOs(true);
    setStatusMsg(null);
    try {
      const perm = await enableOsNotifications();
      if (perm === 'granted') {
        setStatusMsg('تم تفعيل إشعارات الجهاز بنجاح.');
      } else if (perm === 'denied') {
        setStatusMsg('إذن الإشعارات مرفوض من المتصفح أو الهاتف — فعّله من إعدادات الموقع/التطبيق.');
      } else {
        setStatusMsg('لم يتم منح الإذن بعد — يمكنك المحاولة مرة أخرى.');
      }
    } finally {
      setBusyOs(false);
    }
  };

  return (
    <div ref={wrapRef} className="relative">
      <button
        type="button"
        data-testid={testId}
        aria-label={
          unreadCount > 0 ? `مركز الإشعارات (${unreadCount} غير مقروء)` : 'مركز الإشعارات'
        }
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => {
          setOpen((v) => !v);
          setStatusMsg(null);
        }}
        className={`relative min-w-[40px] min-h-[40px] inline-flex items-center justify-center rounded-lg border transition-colors cursor-pointer ${
          open
            ? 'border-sky-500 bg-sky-50 dark:bg-sky-950/50 text-sky-600 dark:text-sky-300'
            : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
        }`}
      >
        {unreadCount > 0 ? (
          <BellRing className="w-4 h-4 text-sky-600 dark:text-sky-400" />
        ) : (
          <Bell className="w-4 h-4" />
        )}
        {unreadCount > 0 && (
          <span
            data-testid={`${testId}-badge`}
            className="absolute -top-1.5 -right-1.5 min-w-[18px] h-[18px] px-1 rounded-full bg-rose-600 text-white text-[10px] font-bold font-mono-num flex items-center justify-center shadow-xs ring-2 ring-white dark:ring-slate-900"
          >
            {unreadCount > 99 ? '99+' : unreadCount}
          </span>
        )}
      </button>

      {open && (
        <div
          role="dialog"
          aria-label="مركز الإشعارات"
          data-testid="notif-center-drawer"
          dir="rtl"
          className="fixed inset-x-3 top-16 sm:absolute sm:inset-x-auto sm:left-0 sm:top-full sm:mt-2 sm:w-[400px] max-h-[78vh] flex flex-col rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xl shadow-slate-950/20 z-50 overflow-hidden"
        >
          {/* Header */}
          <div className="px-4 py-3 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between gap-2 bg-slate-50/70 dark:bg-slate-950/60">
            <div className="flex items-center gap-2 min-w-0">
              <BellRing className="w-4 h-4 text-sky-600 dark:text-sky-400 shrink-0" />
              <h3 className="text-sm font-bold text-slate-900 dark:text-white truncate">
                مركز الإشعارات
              </h3>
              {unreadCount > 0 && (
                <span className="px-2 py-0.5 rounded-md bg-rose-100 dark:bg-rose-500/20 text-rose-700 dark:text-rose-300 text-[11px] font-bold font-mono-num">
                  {unreadCount} جديد
                </span>
              )}
            </div>

            <div className="flex items-center gap-1 shrink-0">
              <button
                type="button"
                aria-label={prefs.soundEnabled ? 'كتم صوت الإشعارات' : 'تشغيل صوت الإشعارات'}
                title={prefs.soundEnabled ? 'الصوت مفعّل' : 'الصوت مكتوم'}
                onClick={() => updatePrefs({ soundEnabled: !prefs.soundEnabled })}
                className="w-8 h-8 rounded-lg flex items-center justify-center text-slate-500 hover:bg-slate-200/70 dark:hover:bg-slate-800 cursor-pointer"
              >
                {prefs.soundEnabled ? (
                  <Volume2 className="w-4 h-4 text-sky-600 dark:text-sky-400" />
                ) : (
                  <VolumeX className="w-4 h-4 text-slate-400" />
                )}
              </button>
              <button
                type="button"
                aria-label="إغلاق مركز الإشعارات"
                onClick={() => setOpen(false)}
                className="w-8 h-8 rounded-lg flex items-center justify-center text-slate-500 hover:bg-slate-200/70 dark:hover:bg-slate-800 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          {/* OS Permission Prompt Strip (when not yet granted) */}
          {osPermission !== 'granted' && osPermission !== 'unsupported' && (
            <div className="px-4 py-2.5 bg-sky-50/90 dark:bg-sky-950/40 border-b border-sky-200/70 dark:border-sky-900/60 flex items-center justify-between gap-2">
              <div className="text-[11px] text-sky-900 dark:text-sky-200 leading-snug">
                {osPermission === 'denied'
                  ? 'إشعارات الجهاز محظورة من المتصفح — فعّلها لتصلك التنبيهات خارج التطبيق.'
                  : 'فعّل إشعارات الجهاز لتصلك التنبيهات الفورية حتى أثناء عملك في تطبيق آخر.'}
              </div>
              <button
                type="button"
                data-testid="notif-enable-os-btn"
                disabled={busyOs}
                onClick={() => void handleEnableOs()}
                className="px-2.5 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-500 text-white text-[11px] font-bold shrink-0 cursor-pointer disabled:opacity-60"
              >
                {busyOs ? 'جاري...' : 'تفعيل الآن'}
              </button>
            </div>
          )}

          {/* Filter & Actions Toolbar */}
          <div className="px-4 py-2 border-b border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1 bg-slate-100 dark:bg-slate-800 p-0.5 rounded-lg">
              <button
                type="button"
                onClick={() => setFilter('all')}
                className={`px-2.5 py-1 rounded-md text-[11px] font-bold cursor-pointer transition-colors ${
                  filter === 'all'
                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                الكل ({items.length})
              </button>
              <button
                type="button"
                onClick={() => setFilter('unread')}
                className={`px-2.5 py-1 rounded-md text-[11px] font-bold cursor-pointer transition-colors ${
                  filter === 'unread'
                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                غير مقروء ({unreadCount})
              </button>
            </div>

            <div className="flex items-center gap-1.5">
              {unreadCount > 0 && (
                <button
                  type="button"
                  data-testid="notif-mark-all-read"
                  onClick={markAllRead}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-semibold text-sky-700 dark:text-sky-300 hover:bg-sky-50 dark:hover:bg-sky-950/40 cursor-pointer"
                >
                  <CheckCheck className="w-3.5 h-3.5" />
                  قراءة الكل
                </button>
              )}
              {hasReadItems && (
                <button
                  type="button"
                  data-testid="notif-clear-read"
                  onClick={clearRead}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-semibold text-slate-500 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  مسح المقروء
                </button>
              )}
            </div>
          </div>

          {statusMsg && (
            <div
              role="status"
              className="px-4 py-2 bg-emerald-50 dark:bg-emerald-950/35 border-b border-emerald-200 dark:border-emerald-900 text-[11px] text-emerald-800 dark:text-emerald-200"
            >
              {statusMsg}
            </div>
          )}

          {/* Notification List */}
          <div className="flex-1 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800/80">
            {visibleItems.length === 0 ? (
              <div className="py-10 px-6 text-center space-y-2">
                <BellOff className="w-8 h-8 mx-auto text-slate-300 dark:text-slate-600" />
                <p className="text-xs font-bold text-slate-700 dark:text-slate-200">
                  {filter === 'unread' ? 'لا توجد إشعارات غير مقروءة' : 'لا توجد إشعارات حالياً'}
                </p>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  ستظهر هنا جميع التنبيهات والطلبات والردود الفورية تلقائياً.
                </p>
              </div>
            ) : (
              visibleItems.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => handleItemClick(item)}
                  className={`w-full text-right px-4 py-3 flex items-start gap-3 transition-colors cursor-pointer ${
                    item.read
                      ? 'bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800/60'
                      : 'bg-sky-50/55 dark:bg-sky-950/20 hover:bg-sky-50 dark:hover:bg-sky-950/35'
                  }`}
                >
                  <div className="mt-0.5">{severityIcon(item.severity)}</div>
                  <div className="flex-1 min-w-0 space-y-1">
                    <div className="flex items-start justify-between gap-2">
                      <span className="text-xs font-bold text-slate-900 dark:text-white leading-snug">
                        {item.title}
                      </span>
                      {!item.read && (
                        <span
                          aria-label="غير مقروء"
                          className="w-2 h-2 rounded-full bg-sky-500 shrink-0 mt-1"
                        />
                      )}
                    </div>
                    <p className="text-[11px] text-slate-600 dark:text-slate-300 leading-relaxed line-clamp-2">
                      {item.body}
                    </p>
                    <div className="flex items-center justify-between gap-2 text-[10px] text-slate-400">
                      <span>{NOTIFICATION_CATEGORY_LABELS[item.category]}</span>
                      <span className="tabular-nums">{formatRelativeArabic(item.createdAt)}</span>
                    </div>
                  </div>
                </button>
              ))
            )}
          </div>

          {/* Footer */}
          <div className="px-4 py-2.5 border-t border-slate-100 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 flex items-center justify-between gap-2">
            <span className="text-[11px] text-slate-500 dark:text-slate-400">
              {osPermission === 'granted'
                ? 'إشعارات الجهاز: مفعّلة ✓'
                : 'إشعارات داخل التطبيق: مفعّلة ✓'}
            </span>
            <span className="text-[10px] text-slate-400">
              تحديث لحظي تلقائي
            </span>
          </div>
        </div>
      )}
    </div>
  );
};

interface LiveNotificationToastStackProps {
  onNavigate?: (tab: NotificationTargetTab, targetId?: string) => void;
}

export const LiveNotificationToastStack: React.FC<LiveNotificationToastStackProps> = ({
  onNavigate,
}) => {
  const { toasts, dismissToast } = useNotifications();

  if (toasts.length === 0) return null;

  return (
    <div
      data-testid="live-notif-toasts"
      aria-live="polite"
      dir="rtl"
      className="fixed bottom-20 sm:bottom-5 inset-x-3 sm:inset-x-auto sm:left-5 sm:w-[370px] z-[60] pointer-events-none space-y-2.5"
    >
      {toasts.map((toast) => (
        <div
          key={toast.id}
          role="status"
          className={`pointer-events-auto relative overflow-hidden rounded-xl border ${severityToastClasses(toast.severity)} flex items-start gap-2.5 p-3.5 pr-4`}
        >
          <span
            aria-hidden="true"
            className={`absolute inset-y-0 right-0 w-1 ${severityStripClass(toast.severity)}`}
          />
          <div className="mt-0.5">{severityIcon(toast.severity)}</div>
          <button
            type="button"
            onClick={() => {
              if (toast.targetTab && onNavigate) {
                onNavigate(toast.targetTab, toast.targetId);
              }
              dismissToast(toast.id);
            }}
            className="flex-1 min-w-0 text-right space-y-0.5 cursor-pointer"
          >
            <div className="text-xs font-bold text-slate-900 dark:text-white leading-snug">
              {toast.title}
            </div>
            <p className="text-[11px] text-slate-600 dark:text-slate-300 leading-relaxed line-clamp-2">
              {toast.body}
            </p>
          </button>
          <button
            type="button"
            aria-label="إغلاق الإشعار"
            onClick={() => dismissToast(toast.id)}
            className="w-6 h-6 rounded-md flex items-center justify-center text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 shrink-0 cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      ))}
    </div>
  );
};
