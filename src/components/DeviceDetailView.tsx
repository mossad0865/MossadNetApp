import React, { useEffect, useState } from 'react';
import {
  ArrowRight,
  Cpu,
  HardDrive,
  Power,
  Radio,
  Thermometer,
  Wrench,
} from 'lucide-react';
import {
  Area,
  AreaChart,
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { useNetWatch } from '../context/NetWatchContext';
import {
  DEVICE_ROLE_LABELS,
  DEVICE_TYPE_LABELS,
  POLL_MODE_LABELS,
  STATUS_LABELS,
  type MetricPoint,
  type MetricRange,
} from '../types/netwatch';
import { formatBps, formatRelativeArabic, formatUptime } from '../utils/metrics';

interface Props {
  deviceId: string;
  onBack: () => void;
}

export const DeviceDetailView: React.FC<Props> = ({ deviceId, onBack }) => {
  const {
    devices,
    deviceStates,
    alerts,
    clients,
    isAdmin,
    userPermissions,
    loadDeviceMetrics,
    toggleMaintenance,
    dispatchCommand,
  } = useNetWatch();

  const device = devices.find((d) => d.id === deviceId);
  const state = deviceStates[deviceId];

  const [range, setRange] = useState<MetricRange>('24h');
  const [metrics, setMetrics] = useState<MetricPoint[]>([]);
  const [loading, setLoading] = useState(true);
  const [confirmAction, setConfirmAction] = useState<'backup_now' | 'reboot_device' | null>(null);
  const [actionNotice, setActionNotice] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setLoading(true);
    loadDeviceMetrics(deviceId, range)
      .then((pts) => {
        if (active) setMetrics(pts);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [deviceId, range, loadDeviceMetrics]);

  if (!device) {
    return (
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-8 text-center space-y-3">
        <p className="text-slate-600 dark:text-slate-300">الجهاز غير موجود.</p>
        <button
          type="button"
          onClick={onBack}
          className="px-4 py-2 rounded-lg bg-sky-600 text-white text-sm font-medium cursor-pointer"
        >
          العودة إلى القائمة
        </button>
      </div>
    );
  }

  const status = state?.status ?? 'unknown';
  const deviceAlerts = alerts.filter((a) => a.deviceId === device.id).slice(0, 5);
  const deviceClientsCount = clients.filter((c) => c.deviceId === device.id && c.online).length;

  const chartData = metrics.map((p) => {
    const dt = new Date(p.ts * 1000);
    const label =
      range === '7d'
        ? `${dt.getDate()}/${dt.getMonth() + 1}`
        : `${String(dt.getHours()).padStart(2, '0')}:${String(dt.getMinutes()).padStart(2, '0')}`;
    return {
      label,
      latencyMs: p.latencyMs,
      rxMbps: Math.round((p.rxBps / 1_000_000) * 10) / 10,
      txMbps: Math.round((p.txBps / 1_000_000) * 10) / 10,
      cpu: p.cpu ?? 0,
    };
  });

  const handleConfirmCommand = async () => {
    if (!confirmAction) return;
    if (confirmAction === 'backup_now') {
      await dispatchCommand(
        device.id,
        'backup_now',
        { binary: false },
        `نسخ احتياطي فوري لجهاز ${device.name}`
      );
      setActionNotice('تم تسجيل أمر النسخ الاحتياطي.');
    } else if (confirmAction === 'reboot_device') {
      await dispatchCommand(
        device.id,
        'reboot_device',
        {},
        `إعادة تشغيل الجهاز ${device.name} (${device.ip})`
      );
      setActionNotice('تم تسجيل أمر إعادة التشغيل.');
    }
    setConfirmAction(null);
  };

  return (
    <div className="space-y-6">
      {/* Header & Actions */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 border-b border-slate-200 dark:border-slate-800 pb-4">
        <div className="space-y-1">
          <button
            type="button"
            onClick={onBack}
            className="inline-flex items-center gap-1.5 text-xs font-medium text-sky-600 dark:text-sky-400 hover:underline cursor-pointer"
          >
            <ArrowRight className="w-3.5 h-3.5" />
            العودة إلى الأجهزة
          </button>
          <div className="flex flex-wrap items-center gap-3">
            <h2 className="text-xl font-bold text-slate-900 dark:text-white">{device.name}</h2>
            <span
              className={`text-xs font-bold ${
                status === 'up'
                  ? 'text-emerald-600 dark:text-emerald-400'
                  : status === 'down'
                    ? 'text-rose-600 dark:text-rose-400'
                    : 'text-slate-500'
              }`}
            >
              {STATUS_LABELS[status]}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
            <span className="font-mono-num" dir="ltr">
              {device.ip}
            </span>
            <span aria-hidden="true">·</span>
            <span>{device.site}</span>
            <span aria-hidden="true">·</span>
            <span>{DEVICE_TYPE_LABELS[device.type]}</span>
            <span aria-hidden="true">·</span>
            <span>{DEVICE_ROLE_LABELS[device.role]}</span>
            <span aria-hidden="true">·</span>
            <span>{POLL_MODE_LABELS[device.pollMode]}</span>
          </div>
        </div>

        {(userPermissions.canEditDevices ||
          (isAdmin && userPermissions.canExportBackups) ||
          userPermissions.canControlMikrotik) && (
          <div className="flex flex-wrap items-center gap-2">
            {userPermissions.canEditDevices && (
              <button
                type="button"
                onClick={() => toggleMaintenance(device.id, !device.maintenanceMode)}
                className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border text-xs font-semibold transition-colors cursor-pointer ${
                  device.maintenanceMode
                    ? 'border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/50 text-amber-800 dark:text-amber-200'
                    : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800'
                }`}
              >
                <Wrench className="w-3.5 h-3.5" />
                {device.maintenanceMode ? 'إنهاء وضع الصيانة' : 'تفعيل وضع الصيانة'}
              </button>
            )}

            {isAdmin && userPermissions.canExportBackups && device.type === 'mikrotik' && (
              <button
                type="button"
                onClick={() => setConfirmAction('backup_now')}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
              >
                <HardDrive className="w-3.5 h-3.5" />
                نسخ احتياطي الآن
              </button>
            )}

            {userPermissions.canControlMikrotik && (
              <button
                type="button"
                onClick={() => setConfirmAction('reboot_device')}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-rose-200 dark:border-rose-900 bg-rose-50 dark:bg-rose-950/40 text-xs font-semibold text-rose-700 dark:text-rose-300 hover:bg-rose-100 dark:hover:bg-rose-900/50 cursor-pointer"
              >
                <Power className="w-3.5 h-3.5" />
                إعادة تشغيل
              </button>
            )}
          </div>
        )}
      </div>

      {actionNotice && (
        <div
          role="status"
          className="rounded-lg border border-emerald-200 dark:border-emerald-900 bg-emerald-50 dark:bg-emerald-950/40 px-4 py-2.5 text-xs font-medium text-emerald-800 dark:text-emerald-200"
        >
          {actionNotice}
        </div>
      )}

      {/* Telemetry Summary Grid */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5">
          <div className="text-xs text-slate-500 dark:text-slate-400">زمن الاستجابة</div>
          <div className="text-lg font-bold font-mono-num text-slate-900 dark:text-white mt-1" dir="ltr">
            {status === 'up' ? `${state?.latencyMs ?? 0} ms` : '—'}
          </div>
          <div className="text-[11px] text-slate-500">
            فقد <span className="font-mono-num">{state?.packetLoss ?? 0}%</span>
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5">
          <div className="text-xs text-slate-500 dark:text-slate-400 flex items-center gap-1">
            <Cpu className="w-3.5 h-3.5" /> المعالج / الذاكرة
          </div>
          <div className="text-lg font-bold font-mono-num text-slate-900 dark:text-white mt-1">
            {state?.cpu != null ? `${state.cpu}%` : '—'}
          </div>
          <div className="text-[11px] font-mono-num text-slate-500">
            RAM {state?.memPct != null ? `${state.memPct}%` : '—'}
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5">
          <div className="text-xs text-slate-500 dark:text-slate-400 flex items-center gap-1">
            <Thermometer className="w-3.5 h-3.5" /> الحرارة
          </div>
          <div className="text-lg font-bold font-mono-num text-slate-900 dark:text-white mt-1">
            {state?.temp != null ? `${state.temp}°C` : '—'}
          </div>
          <div className="text-[11px] text-slate-500">وقت التشغيل {formatUptime(state?.uptimeSec)}</div>
        </div>

        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5">
          <div className="text-xs text-slate-500 dark:text-slate-400">حركة البيانات</div>
          <div className="text-sm font-bold font-mono-num text-sky-600 dark:text-sky-400 mt-1" dir="ltr">
            ↓ {formatBps(state?.rxBps)}
          </div>
          <div className="text-xs font-mono-num text-slate-500" dir="ltr">
            ↑ {formatBps(state?.txBps)}
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5">
          <div className="text-xs text-slate-500 dark:text-slate-400 flex items-center gap-1">
            <Radio className="w-3.5 h-3.5" /> الإشارة / CCQ
          </div>
          <div className="text-lg font-bold font-mono-num text-slate-900 dark:text-white mt-1" dir="ltr">
            {state?.signalDbm != null ? `${state.signalDbm} dBm` : '—'}
          </div>
          <div className="text-[11px] font-mono-num text-slate-500">
            {state?.ccq != null ? `CCQ ${state.ccq}%` : 'سلكي / غير متاح'}
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5">
          <div className="text-xs text-slate-500 dark:text-slate-400">المشتركون المتصلون</div>
          <div className="text-lg font-bold font-mono-num text-slate-900 dark:text-white mt-1">
            {state?.clientsOnline ?? deviceClientsCount}
          </div>
          <div className="text-[11px] text-slate-500">
            آخر فحص {formatRelativeArabic(state?.lastSeen)}
          </div>
        </div>
      </div>

      {/* Range Switcher */}
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-bold text-slate-900 dark:text-white">المخططات الزمنية للأداء</h3>
        <div className="flex items-center gap-1 p-1 bg-slate-100 dark:bg-slate-800 rounded-lg">
          {(
            [
              ['1h', '1 ساعة'],
              ['24h', '24 ساعة'],
              ['7d', '7 أيام'],
            ] as const
          ).map(([val, label]) => (
            <button
              key={val}
              type="button"
              onClick={() => setRange(val)}
              className={`px-3 py-1 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                range === val
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {/* Charts */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3">
          <div className="flex items-center justify-between">
            <h4 className="text-sm font-semibold text-slate-800 dark:text-slate-200">
              زمن الاستجابة (ms)
            </h4>
            <span className="text-xs text-slate-500">ICMP Latency</span>
          </div>
          <div className="h-64 w-full" dir="ltr">
            {loading ? (
              <div className="h-full flex items-center justify-center text-xs text-slate-400">
                جاري تحميل القياسات...
              </div>
            ) : (
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={chartData}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#334155" opacity={0.18} />
                  <XAxis dataKey="label" tick={{ fontSize: 11 }} stroke="#94a3b8" />
                  <YAxis tick={{ fontSize: 11 }} stroke="#94a3b8" unit="ms" />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: '#0f172a',
                      borderColor: '#1e293b',
                      color: '#f8fafc',
                      fontSize: '12px',
                      borderRadius: '8px',
                    }}
                  />
                  <Line
                    type="monotone"
                    dataKey="latencyMs"
                    name="الاستجابة (ms)"
                    stroke="#0284c7"
                    strokeWidth={2}
                    dot={false}
                    isAnimationActive={false}
                  />
                </LineChart>
              </ResponsiveContainer>
            )}
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3">
          <div className="flex items-center justify-between">
            <h4 className="text-sm font-semibold text-slate-800 dark:text-slate-200">
              معدل حركة البيانات (Mbps)
            </h4>
            <span className="text-xs text-slate-500">RX / TX Throughput</span>
          </div>
          <div className="h-64 w-full" dir="ltr">
            {loading ? (
              <div className="h-full flex items-center justify-center text-xs text-slate-400">
                جاري تحميل القياسات...
              </div>
            ) : (
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={chartData}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#334155" opacity={0.18} />
                  <XAxis dataKey="label" tick={{ fontSize: 11 }} stroke="#94a3b8" />
                  <YAxis tick={{ fontSize: 11 }} stroke="#94a3b8" unit="M" />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: '#0f172a',
                      borderColor: '#1e293b',
                      color: '#f8fafc',
                      fontSize: '12px',
                      borderRadius: '8px',
                    }}
                  />
                  <Area
                    type="monotone"
                    dataKey="rxMbps"
                    name="تحميل RX (Mbps)"
                    stroke="#0284c7"
                    fill="#0284c7"
                    fillOpacity={0.18}
                    strokeWidth={2}
                    isAnimationActive={false}
                  />
                  <Area
                    type="monotone"
                    dataKey="txMbps"
                    name="رفع TX (Mbps)"
                    stroke="#10b981"
                    fill="#10b981"
                    fillOpacity={0.14}
                    strokeWidth={2}
                    isAnimationActive={false}
                  />
                </AreaChart>
              </ResponsiveContainer>
            )}
          </div>
        </div>
      </div>

      {/* Recent Device Alerts */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3">
        <h4 className="text-sm font-bold text-slate-900 dark:text-white">أحدث التنبيهات لهذا الجهاز</h4>
        {deviceAlerts.length === 0 ? (
          <p className="text-xs text-slate-500 dark:text-slate-400 py-3">
            لا توجد تنبيهات مسجلة لهذا الجهاز حالياً.
          </p>
        ) : (
          <ul className="divide-y divide-slate-100 dark:divide-slate-800">
            {deviceAlerts.map((a) => (
              <li key={a.id} className="py-2.5 flex items-start justify-between gap-4 text-xs">
                <div className="space-y-0.5">
                  <span
                    className={`font-bold ${
                      a.level === 'critical'
                        ? 'text-rose-600 dark:text-rose-400'
                        : a.level === 'warning'
                          ? 'text-amber-600 dark:text-amber-400'
                          : 'text-sky-600 dark:text-sky-400'
                    }`}
                  >
                    {a.level === 'critical' ? 'حرج' : a.level === 'warning' ? 'تحذير' : 'معلومات'}
                  </span>
                  <p className="text-slate-700 dark:text-slate-200">{a.message}</p>
                </div>
                <span className="text-slate-400 whitespace-nowrap shrink-0">
                  {formatRelativeArabic(a.ts)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>

      {/* Confirmation Dialog */}
      {confirmAction && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4" role="dialog" aria-modal="true" dir="rtl">
          <div className="w-full max-w-sm rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4">
            <h3 className="text-base font-bold text-slate-900 dark:text-white">
              {confirmAction === 'backup_now' ? 'تأكيد النسخ الاحتياطي' : 'تأكيد إعادة تشغيل الجهاز'}
            </h3>
            <p className="text-sm text-slate-600 dark:text-slate-300">
              {confirmAction === 'backup_now'
                ? `سيتم جدولة نسخة احتياطية (/export) للجهاز ${device.name}.`
                : `سيؤدي إعادة تشغيل ${device.name} (${device.ip}) إلى قطع الاتصال مؤقتاً عن المشتركين المتصلين به.`}
            </p>
            <div className="flex justify-end gap-2.5 pt-2">
              <button
                type="button"
                onClick={() => setConfirmAction(null)}
                className="px-4 py-2 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 cursor-pointer"
              >
                إلغاء
              </button>
              <button
                type="button"
                onClick={handleConfirmCommand}
                className={`px-4 py-2 rounded-lg text-white text-xs font-semibold cursor-pointer ${
                  confirmAction === 'reboot_device'
                    ? 'bg-rose-600 hover:bg-rose-700'
                    : 'bg-sky-600 hover:bg-sky-700'
                }`}
              >
                تأكيد التنفيذ
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
