import React, { useEffect, useState } from 'react';
import { Save, ShieldCheck, Wrench } from 'lucide-react';
import { useNetWatch } from '../context/NetWatchContext';
import type { NetworkSettings } from '../types/netwatch';

export const SettingsPage: React.FC = () => {
  const {
    settings,
    devices,
    isAdmin,
    mode,
    saveSettings,
    toggleMaintenance,
    simulateAgentOfflineToggle,
  } = useNetWatch();

  const [form, setForm] = useState<NetworkSettings>(settings);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    setForm(settings);
  }, [settings]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setNotice(null);
    try {
      await saveSettings(form);
      setNotice('تم حفظ إعدادات التنبيهات وفترات الفحص بنجاح.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-lg font-bold text-slate-900 dark:text-white">
          إعدادات المراقبة والتنبيهات
        </h2>
        <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
          تُقرأ هذه الإعدادات تلقائياً من قِبل الوكيل المحلي. تبقى مفاتيح Telegram وكلمات مرور الأجهزة مشفرة محلياً فقط.
        </p>
      </div>

      {notice && (
        <div
          role="status"
          className="rounded-lg border border-emerald-200 dark:border-emerald-900 bg-emerald-50 dark:bg-emerald-950/40 px-4 py-2.5 text-xs font-medium text-emerald-800 dark:text-emerald-200"
        >
          {notice}
        </div>
      )}

      <form onSubmit={handleSubmit} className="space-y-6">
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          {/* Thresholds */}
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4">
            <h3 className="text-sm font-bold text-slate-900 dark:text-white border-b border-slate-100 dark:border-slate-800 pb-3">
              حدود التنبيهات (Thresholds)
            </h3>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-1">
                <label htmlFor="set-cpu" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  استهلاك المعالج CPU (%)
                </label>
                <input
                  id="set-cpu"
                  type="number"
                  min={10}
                  max={100}
                  disabled={!isAdmin}
                  value={form.cpuThresholdPct}
                  onChange={(e) => setForm({ ...form, cpuThresholdPct: Number(e.target.value) })}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono-num"
                />
              </div>

              <div className="space-y-1">
                <label htmlFor="set-sig" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  حد ضعف الإشارة (dBm)
                </label>
                <input
                  id="set-sig"
                  type="number"
                  min={-100}
                  max={-30}
                  disabled={!isAdmin}
                  value={form.signalThresholdDbm}
                  onChange={(e) => setForm({ ...form, signalThresholdDbm: Number(e.target.value) })}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono-num"
                />
              </div>

              <div className="space-y-1">
                <label htmlFor="set-lat" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  ارتفاع زمن الاستجابة (ms)
                </label>
                <input
                  id="set-lat"
                  type="number"
                  min={5}
                  max={5000}
                  disabled={!isAdmin}
                  value={form.latencyThresholdMs}
                  onChange={(e) => setForm({ ...form, latencyThresholdMs: Number(e.target.value) })}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono-num"
                />
              </div>

              <div className="space-y-1">
                <label htmlFor="set-loss" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  فقد الحزم Packet Loss (%)
                </label>
                <input
                  id="set-loss"
                  type="number"
                  min={1}
                  max={100}
                  disabled={!isAdmin}
                  value={form.packetLossThresholdPct}
                  onChange={(e) =>
                    setForm({ ...form, packetLossThresholdPct: Number(e.target.value) })
                  }
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono-num"
                />
              </div>

              <div className="space-y-1">
                <label htmlFor="set-sat" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  تشبّع المنفذ (%)
                </label>
                <input
                  id="set-sat"
                  type="number"
                  min={10}
                  max={100}
                  disabled={!isAdmin}
                  value={form.trafficSaturationPct}
                  onChange={(e) =>
                    setForm({ ...form, trafficSaturationPct: Number(e.target.value) })
                  }
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono-num"
                />
              </div>

              <div className="space-y-1">
                <label htmlFor="set-bulk" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  تنبيه الانقطاع الجماعي (عدد العملاء)
                </label>
                <input
                  id="set-bulk"
                  type="number"
                  min={2}
                  max={500}
                  disabled={!isAdmin}
                  value={form.bulkDropCount}
                  onChange={(e) => setForm({ ...form, bulkDropCount: Number(e.target.value) })}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono-num"
                />
              </div>
            </div>
          </div>

          {/* Polling & Notifications */}
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4">
            <h3 className="text-sm font-bold text-slate-900 dark:text-white border-b border-slate-100 dark:border-slate-800 pb-3">
              فترات الفحص والإشعارات
            </h3>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <div className="space-y-1">
                <label htmlFor="set-ping-int" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  فحص Ping (ثانية)
                </label>
                <input
                  id="set-ping-int"
                  type="number"
                  min={10}
                  max={300}
                  disabled={!isAdmin}
                  value={form.pingIntervalSec}
                  onChange={(e) => setForm({ ...form, pingIntervalSec: Number(e.target.value) })}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono-num"
                />
              </div>
              <div className="space-y-1">
                <label htmlFor="set-snmp-int" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  فحص SNMP (ثانية)
                </label>
                <input
                  id="set-snmp-int"
                  type="number"
                  min={15}
                  max={600}
                  disabled={!isAdmin}
                  value={form.snmpIntervalSec}
                  onChange={(e) => setForm({ ...form, snmpIntervalSec: Number(e.target.value) })}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono-num"
                />
              </div>
              <div className="space-y-1">
                <label htmlFor="set-api-int" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  فحص MikroTik API (ثانية)
                </label>
                <input
                  id="set-api-int"
                  type="number"
                  min={15}
                  max={600}
                  disabled={!isAdmin}
                  value={form.apiIntervalSec}
                  onChange={(e) => setForm({ ...form, apiIntervalSec: Number(e.target.value) })}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono-num"
                />
              </div>
            </div>

            <div className="space-y-3 pt-2">
              <label className="flex items-center justify-between gap-4 text-sm text-slate-700 dark:text-slate-200 cursor-pointer">
                <span>تفعيل تنبيهات Telegram الفورية والملخص اليومي</span>
                <input
                  type="checkbox"
                  disabled={!isAdmin}
                  checked={form.telegramEnabled}
                  onChange={(e) => setForm({ ...form, telegramEnabled: e.target.checked })}
                  className="rounded border-slate-300 text-sky-600 focus:ring-sky-500"
                />
              </label>

              <label className="flex items-center justify-between gap-4 text-sm text-slate-700 dark:text-slate-200 cursor-pointer">
                <span>تفعيل إشعارات الدفع (FCM) للتنبيهات الحرجة</span>
                <input
                  type="checkbox"
                  disabled={!isAdmin}
                  checked={form.fcmEnabled}
                  onChange={(e) => setForm({ ...form, fcmEnabled: e.target.checked })}
                  className="rounded border-slate-300 text-sky-600 focus:ring-sky-500"
                />
              </label>

              <div className="flex items-center justify-between gap-4">
                <label htmlFor="set-summary-hour" className="text-xs font-medium text-slate-700 dark:text-slate-300">
                  ساعة إرسال الملخص اليومي عبر Telegram (0-23)
                </label>
                <input
                  id="set-summary-hour"
                  type="number"
                  min={0}
                  max={23}
                  disabled={!isAdmin}
                  value={form.dailySummaryHour}
                  onChange={(e) => setForm({ ...form, dailySummaryHour: Number(e.target.value) })}
                  className="w-24 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-1.5 text-sm font-mono-num"
                />
              </div>
            </div>

            <div className="rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 p-3 flex items-start gap-2 text-xs text-slate-500 dark:text-slate-400">
              <ShieldCheck className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
              <span>
                رمز بوت Telegram (Bot Token) ومعرّف المحادثة يُخزنان محلياً داخل الملف المشفر للوكيل على نظام Windows فقط.
              </span>
            </div>
          </div>
        </div>

        {isAdmin && (
          <div className="flex flex-wrap items-center justify-between gap-3">
            {mode === 'demo' && (
              <button
                type="button"
                onClick={simulateAgentOfflineToggle}
                className="px-3.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              >
                اختبار تنبيه توقف الوكيل المحلي (أكثر من دقيقتين)
              </button>
            )}
            <button
              type="submit"
              disabled={saving}
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-sky-600 hover:bg-sky-700 disabled:opacity-60 text-white text-sm font-semibold cursor-pointer mr-auto"
            >
              <Save className="w-4 h-4" />
              {saving ? 'جاري الحفظ...' : 'حفظ الإعدادات'}
            </button>
          </div>
        )}
      </form>

      {/* Per-device Maintenance Mode */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-3">
        <div className="flex items-center gap-2 border-b border-slate-100 dark:border-slate-800 pb-3">
          <Wrench className="w-4 h-4 text-amber-500" />
          <h3 className="text-sm font-bold text-slate-900 dark:text-white">
            وضع الصيانة لكل جهاز (كتم التنبيهات مؤقتاً)
          </h3>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
          {devices.map((d) => (
            <div
              key={d.id}
              className="flex items-center justify-between gap-3 rounded-lg border border-slate-200 dark:border-slate-800 px-3.5 py-2.5"
            >
              <div className="min-w-0">
                <div className="text-xs font-semibold text-slate-900 dark:text-white truncate">
                  {d.name}
                </div>
                <div className="text-[11px] text-slate-500 truncate">
                  {d.site} · <span className="font-mono-num">{d.ip}</span>
                </div>
              </div>
              <button
                type="button"
                disabled={!isAdmin}
                onClick={() => toggleMaintenance(d.id, !d.maintenanceMode)}
                className={`px-2.5 py-1 rounded-md text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  d.maintenanceMode
                    ? 'bg-amber-100 dark:bg-amber-950 text-amber-800 dark:text-amber-300 border border-amber-300 dark:border-amber-800'
                    : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
                }`}
              >
                {d.maintenanceMode ? 'قيد الصيانة' : 'تشغيل عادي'}
              </button>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};
