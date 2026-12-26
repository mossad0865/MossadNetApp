import React, { useMemo, useState } from 'react';
import { Bell, BellRing, CheckCircle2, ExternalLink } from 'lucide-react';
import { useNetWatch } from '../context/NetWatchContext';
import { useNotifications } from '../context/NotificationContext';
import { ALERT_LEVEL_LABELS, type AlertLevel } from '../types/netwatch';
import { formatRelativeArabic } from '../utils/metrics';

interface Props {
  onSelectDevice: (deviceId: string) => void;
}

export const AlertsPage: React.FC<Props> = ({ onSelectDevice }) => {
  const { alerts, devices } = useNetWatch();
  const { osPermission, enableOsNotifications } = useNotifications();
  const [view, setView] = useState<'active' | 'history'>('active');
  const [levelFilter, setLevelFilter] = useState<'all' | AlertLevel>('all');
  const [pushStatus, setPushStatus] = useState<string | null>(null);

  const deviceMap = useMemo(() => new Map(devices.map((d) => [d.id, d])), [devices]);

  const activeCount = useMemo(() => alerts.filter((a) => !a.resolvedAt).length, [alerts]);
  const historyCount = useMemo(() => alerts.filter((a) => Boolean(a.resolvedAt)).length, [alerts]);

  const filtered = useMemo(() => {
    return alerts.filter((a) => {
      const isResolved = Boolean(a.resolvedAt);
      if (view === 'active' && isResolved) return false;
      if (view === 'history' && !isResolved) return false;
      if (levelFilter !== 'all' && a.level !== levelFilter) return false;
      return true;
    });
  }, [alerts, view, levelFilter]);

  const handleEnablePush = async () => {
    const perm = await enableOsNotifications();
    if (perm === 'granted') {
      setPushStatus('تم تفعيل إشعارات الجهاز للتنبيهات الحرجة بنجاح.');
    } else if (perm === 'unsupported') {
      setPushStatus('إشعارات التطبيق الداخلية مفعّلة (الجهاز لا يدعم إشعارات النظام).');
    } else {
      setPushStatus('تم رفض إذن الإشعارات — يمكنك تفعيلها من إعدادات المتصفح أو الهاتف.');
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold text-slate-900 dark:text-white">التنبيهات وسجل الأعطال</h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            تُعرض هنا تنبيهات انقطاع الأجهزة وتجاوز الحدود والانقطاع الجماعي للمشتركين.
          </p>
        </div>

        {osPermission === 'granted' ? (
          <div className="inline-flex items-center gap-2 px-3.5 py-2 rounded-lg border border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/40 text-xs font-semibold text-emerald-700 dark:text-emerald-300 whitespace-nowrap shrink-0">
            <BellRing className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
            إشعارات الجهاز الحرجة مفعّلة ✓
          </div>
        ) : (
          <button
            type="button"
            onClick={() => void handleEnablePush()}
            className="inline-flex items-center gap-2 px-3.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 text-xs font-semibold text-slate-700 dark:text-slate-200 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <BellRing className="w-4 h-4 text-sky-600 dark:text-sky-400" />
            تفعيل إشعارات الجهاز الحرجة
          </button>
        )}
      </div>

      {pushStatus && (
        <div
          role="status"
          className="rounded-lg border border-sky-200 dark:border-sky-900 bg-sky-50 dark:bg-sky-950/40 px-4 py-2.5 text-xs text-sky-900 dark:text-sky-200"
        >
          {pushStatus}
        </div>
      )}

      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 dark:border-slate-800 pb-3">
          <div className="flex items-center gap-1 p-1 bg-slate-100 dark:bg-slate-800 rounded-lg">
            <button
              type="button"
              onClick={() => setView('active')}
              className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-colors cursor-pointer ${
                view === 'active'
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              التنبيهات النشطة ({activeCount})
            </button>
            <button
              type="button"
              onClick={() => setView('history')}
              className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-colors cursor-pointer ${
                view === 'history'
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              سجل التنبيهات المحلولة ({historyCount})
            </button>
          </div>

          <div className="flex items-center gap-1 p-1 bg-slate-100 dark:bg-slate-800 rounded-lg">
            {(['all', 'critical', 'warning', 'info'] as const).map((lvl) => (
              <button
                key={lvl}
                type="button"
                onClick={() => setLevelFilter(lvl)}
                className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                  levelFilter === lvl
                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                {lvl === 'all' ? 'الكل' : ALERT_LEVEL_LABELS[lvl]}
              </button>
            ))}
          </div>
        </div>

        {filtered.length === 0 ? (
          <div className="py-12 text-center space-y-2">
            <CheckCircle2 className="w-8 h-8 mx-auto text-emerald-500" />
            <p className="text-sm font-semibold text-slate-700 dark:text-slate-200">
              {view === 'active' ? 'لا توجد تنبيهات نشطة حالياً' : 'لا توجد سجلات مطابقة'}
            </p>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              جميع الأجهزة تعمل ضمن الحدود الطبيعية حالياً.
            </p>
          </div>
        ) : (
          <ul className="divide-y divide-slate-100 dark:divide-slate-800">
            {filtered.map((alert) => {
              const dev = deviceMap.get(alert.deviceId);
              const deviceLabel = alert.deviceName || dev?.name || alert.deviceId;
              const siteLabel = alert.site || dev?.site || 'غير محدد';
              return (
                <li
                  key={alert.id}
                  className="py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                >
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <span
                        className={`font-bold ${
                          alert.level === 'critical'
                            ? 'text-rose-600 dark:text-rose-400'
                            : alert.level === 'warning'
                              ? 'text-amber-600 dark:text-amber-400'
                              : 'text-sky-600 dark:text-sky-400'
                        }`}
                      >
                        {ALERT_LEVEL_LABELS[alert.level]}
                      </span>
                      <span aria-hidden="true" className="text-slate-300 dark:text-slate-700">·</span>
                      <span className="font-semibold text-slate-900 dark:text-white">{deviceLabel}</span>
                      <span aria-hidden="true" className="text-slate-300 dark:text-slate-700">·</span>
                      <span className="text-slate-500 dark:text-slate-400">{siteLabel}</span>
                      <span aria-hidden="true" className="text-slate-300 dark:text-slate-700">·</span>
                      <span className="text-slate-400 tabular-nums">{formatRelativeArabic(alert.ts)}</span>
                    </div>
                    <p className="text-sm text-slate-700 dark:text-slate-200 leading-relaxed">
                      {alert.message}
                    </p>
                    {alert.resolvedAt && (
                      <div className="text-xs text-emerald-600 dark:text-emerald-400 flex items-center gap-1">
                        <Bell className="w-3.5 h-3.5" />
                        تم الحل {formatRelativeArabic(alert.resolvedAt)}
                      </div>
                    )}
                  </div>

                  {dev && (
                    <button
                      type="button"
                      onClick={() => onSelectDevice(dev.id)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap shrink-0 self-start sm:self-center cursor-pointer"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                      فتح الجهاز
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
};
