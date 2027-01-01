import React, { useEffect, useState } from 'react';
import { Bell, Save, ShieldCheck, Users, Wrench } from 'lucide-react';
import { useNetWatch } from '../context/NetWatchContext';
import { useNotifications } from '../context/NotificationContext';
import {
  detectNotificationPlatform,
  loadSavedFcmToken,
  loadSavedVapidKey,
  registerAdminFcmPush,
  saveVapidKey,
} from '../lib/fcmPush';
import {
  NOTIFICATION_CATEGORY_LABELS,
  type NotificationCategory,
} from '../lib/notificationEngine';
import type { ActiveTab, NetworkSettings } from '../types/netwatch';
import { PortalSettingsSection } from './PortalSettingsSection';

const ADMIN_NOTIF_CATEGORIES: NotificationCategory[] = [
  'network',
  'renewal',
  'ticket',
  'billing',
  'agent',
  'system',
];

interface SettingsPageProps {
  onNavigateTab?: (tab: ActiveTab) => void;
}

export const SettingsPage: React.FC<SettingsPageProps> = ({ onNavigateTab }) => {
  const {
    user,
    settings,
    devices,
    isAdmin,
    userPermissions,
    teamUsers,
    adminInvites,
    saveSettings,
    toggleMaintenance,
  } = useNetWatch();
  const canEditSettings = isAdmin && userPermissions.canEditSettings;
  const canToggleMaintenance = isAdmin && userPermissions.canEditDevices;

  const {
    prefs: notifPrefs,
    osPermission,
    updatePrefs: updateNotifPrefs,
    toggleCategory: toggleNotifCategory,
    notify,
  } = useNotifications();

  const [activeSection, setActiveSection] = useState<'portal' | 'alerts'>('portal');
  const [form, setForm] = useState<NetworkSettings>(settings);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [vapidKey, setVapidKey] = useState<string>(() => loadSavedVapidKey());
  const [fcmToken, setFcmToken] = useState<string>(() => loadSavedFcmToken());
  const [fcmBusy, setFcmBusy] = useState(false);
  const [fcmStatus, setFcmStatus] = useState<string | null>(null);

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
      notify({
        title: 'تم حفظ إعدادات التنبيهات',
        body: 'تم تحديث حدود التنبيه وفترات الفحص ورابط تليجرام بنجاح.',
        severity: 'success',
        category: 'system',
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h2 className="text-lg font-bold text-slate-900 dark:text-white">
            الإعدادات
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            إعدادات بوابة العملاء وكتالوج الباقات، وحدود التنبيهات والإشعارات.
          </p>
        </div>

        <div
          role="tablist"
          aria-label="أقسام الإعدادات"
          className="inline-flex rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-1"
        >
          <button
            type="button"
            role="tab"
            data-testid="settings-tab-portal"
            aria-selected={activeSection === 'portal'}
            onClick={() => setActiveSection('portal')}
            className={`px-3.5 py-1.5 rounded-md text-xs font-semibold transition-colors cursor-pointer ${
              activeSection === 'portal'
                ? 'bg-sky-600 text-white'
                : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
            }`}
          >
            بوابة العملاء والباقات
          </button>
          <button
            type="button"
            role="tab"
            data-testid="settings-tab-alerts"
            aria-selected={activeSection === 'alerts'}
            onClick={() => setActiveSection('alerts')}
            className={`px-3.5 py-1.5 rounded-md text-xs font-semibold transition-colors cursor-pointer ${
              activeSection === 'alerts'
                ? 'bg-sky-600 text-white'
                : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
            }`}
          >
            التنبيهات والإشعارات
          </button>
        </div>
      </div>

      {activeSection === 'portal' ? (
        <PortalSettingsSection />
      ) : (
        <>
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
                  disabled={!canEditSettings}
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
                  disabled={!canEditSettings}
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
                  disabled={!canEditSettings}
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
                  disabled={!canEditSettings}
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
                  disabled={!canEditSettings}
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
                  disabled={!canEditSettings}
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
                  disabled={!canEditSettings}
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
                  disabled={!canEditSettings}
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
                  disabled={!canEditSettings}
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
                  disabled={!canEditSettings}
                  checked={form.telegramEnabled}
                  onChange={(e) => setForm({ ...form, telegramEnabled: e.target.checked })}
                  className="rounded border-slate-300 text-sky-600 focus:ring-sky-500"
                />
              </label>

              <label className="flex items-center justify-between gap-4 text-sm text-slate-700 dark:text-slate-200 cursor-pointer">
                <span>تفعيل إشعارات الدفع (FCM) للتنبيهات الحرجة</span>
                <input
                  type="checkbox"
                  disabled={!canEditSettings}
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
                  disabled={!canEditSettings}
                  value={form.dailySummaryHour}
                  onChange={(e) => setForm({ ...form, dailySummaryHour: Number(e.target.value) })}
                  className="w-24 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-1.5 text-sm font-mono-num"
                />
              </div>
            </div>

            <div className="rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 p-3 flex items-start gap-2 text-xs text-slate-500 dark:text-slate-400">
              <ShieldCheck className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
              <span>
                بيانات الاتصال ومفاتيح التنبيهات تبقى محفوظة بأمان على جهازك فقط ولا تُشارك مع أي طرف خارجي.
              </span>
            </div>
          </div>
        </div>

        {canEditSettings && (
          <div className="flex flex-wrap items-center justify-end gap-3">
            <button
              type="submit"
              disabled={saving}
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-sky-600 hover:bg-sky-700 disabled:opacity-60 text-white text-sm font-semibold cursor-pointer"
            >
              <Save className="w-4 h-4" />
              {saving ? 'جاري الحفظ...' : 'حفظ الإعدادات'}
            </button>
          </div>
        )}
      </form>

      {/* Link to Dedicated Admin Users & Permissions Dashboard */}
      {isAdmin && (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 dark:border-slate-800 pb-3">
            <div className="flex items-center gap-2.5">
              <div className="w-9 h-9 rounded-lg bg-sky-50 dark:bg-sky-950/60 border border-sky-200 dark:border-sky-800 text-sky-600 dark:text-sky-400 flex items-center justify-center shrink-0">
                <Users className="w-4 h-4" />
              </div>
              <div>
                <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                  فريق الإدارة والصلاحيات
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  لديك حالياً {teamUsers.length} حساب مسجّل و {adminInvites.length} دعوة نشطة — تحكّم في نوع الصلاحية والأقسام التي يقدر كل مستخدم يشوفها من لوحة «المستخدمين والصلاحيات».
                </p>
              </div>
            </div>
            {onNavigateTab && (
              <button
                type="button"
                onClick={() => onNavigateTab('users')}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-sky-600 hover:bg-sky-700 text-white text-xs font-bold transition-colors cursor-pointer shrink-0"
              >
                <ShieldCheck className="w-4 h-4" />
                فتح لوحة المستخدمين والصلاحيات
              </button>
            )}
          </div>

          {/* Real Push & Real-Time Notification Control Center */}
          <div
            data-testid="settings-notif-panel"
            className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 p-4 space-y-4"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Bell className="w-4 h-4 text-sky-500 shrink-0" />
                <div>
                  <h4 className="text-xs font-bold text-slate-900 dark:text-white">
                    إشعارات الطوارئ والطلبات الفورية (الجهاز + الصوت + FCM Push)
                  </h4>
                  <p className="text-[11px] text-slate-500">
                    تصلك إشعارات انقطاع الأبراج وطلبات التجديد وبلاغات الدعم والمتأخرات لحظياً على كل المنصات (أندرويد / ويندوز / الويب).
                  </p>
                </div>
              </div>
              <span
                className={`px-2.5 py-0.5 rounded-full text-[10px] font-bold ${
                  osPermission === 'granted' || fcmToken
                    ? 'bg-emerald-100 dark:bg-emerald-500/20 text-emerald-700 dark:text-emerald-300'
                    : 'bg-amber-100 dark:bg-amber-500/20 text-amber-700 dark:text-amber-300'
                }`}
              >
                {osPermission === 'granted' || fcmToken ? 'مفعّل ✓' : 'بانتظار تفعيل إذن الجهاز'}
              </span>
            </div>

            {/* Channel quick switches */}
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                data-testid="settings-notif-toast-toggle"
                onClick={() => updateNotifPrefs({ toastEnabled: !notifPrefs.toastEnabled })}
                className={`px-3 py-1.5 rounded-lg border text-[11px] font-bold cursor-pointer transition-colors ${
                  notifPrefs.toastEnabled
                    ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                    : 'border-slate-300 dark:border-slate-700 text-slate-500'
                }`}
              >
                بانر الإشعارات الفوري: {notifPrefs.toastEnabled ? 'مفعّل' : 'متوقف'}
              </button>
              <button
                type="button"
                data-testid="settings-notif-sound-toggle"
                onClick={() => updateNotifPrefs({ soundEnabled: !notifPrefs.soundEnabled })}
                className={`px-3 py-1.5 rounded-lg border text-[11px] font-bold cursor-pointer transition-colors ${
                  notifPrefs.soundEnabled
                    ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                    : 'border-slate-300 dark:border-slate-700 text-slate-500'
                }`}
              >
                نغمة التنبيه الصوتية: {notifPrefs.soundEnabled ? 'مفعّلة' : 'مكتومة'}
              </button>
              <button
                type="button"
                onClick={() => updateNotifPrefs({ vibrateEnabled: !notifPrefs.vibrateEnabled })}
                className={`px-3 py-1.5 rounded-lg border text-[11px] font-bold cursor-pointer transition-colors ${
                  notifPrefs.vibrateEnabled
                    ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                    : 'border-slate-300 dark:border-slate-700 text-slate-500'
                }`}
              >
                الاهتزاز على الهاتف: {notifPrefs.vibrateEnabled ? 'مفعّل' : 'متوقف'}
              </button>
              <button
                type="button"
                onClick={() => updateNotifPrefs({ osEnabled: !notifPrefs.osEnabled })}
                className={`px-3 py-1.5 rounded-lg border text-[11px] font-bold cursor-pointer transition-colors ${
                  notifPrefs.osEnabled
                    ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                    : 'border-slate-300 dark:border-slate-700 text-slate-500'
                }`}
              >
                إشعارات نظام الجهاز: {notifPrefs.osEnabled ? 'مفعّلة' : 'متوقفة'}
              </button>
            </div>

            {/* Per-category notification toggles */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
              {ADMIN_NOTIF_CATEGORIES.map((cat) => {
                const enabled = notifPrefs.categories[cat] !== false;
                return (
                  <label
                    key={cat}
                    className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-3 py-2 text-xs cursor-pointer"
                  >
                    <span className="font-medium text-slate-700 dark:text-slate-200 truncate">
                      {NOTIFICATION_CATEGORY_LABELS[cat]}
                    </span>
                    <input
                      type="checkbox"
                      checked={enabled}
                      onChange={() => toggleNotifCategory(cat)}
                      className="rounded border-slate-300 text-sky-600 focus:ring-sky-500 cursor-pointer"
                    />
                  </label>
                );
              })}
            </div>

            <div className="flex flex-col sm:flex-row gap-2">
              <input
                type="text"
                dir="ltr"
                placeholder="Firebase Web Push VAPID Key (اختياري لإشعارات المتصفح في الخلفية)"
                value={vapidKey}
                onChange={(e) => {
                  setVapidKey(e.target.value);
                  saveVapidKey(e.target.value);
                }}
                className="flex-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs font-mono-num"
              />
              <button
                type="button"
                data-testid="settings-enable-push-btn"
                disabled={fcmBusy}
                onClick={async () => {
                  if (!user?.uid) return;
                  setFcmBusy(true);
                  setFcmStatus(null);
                  try {
                    const res = await registerAdminFcmPush({
                      uid: user.uid,
                      vapidKey,
                      platform: detectNotificationPlatform(),
                    });
                    if (res.ok && res.token) {
                      setFcmToken(res.token);
                    }
                    setFcmStatus(res.message || 'تم تحديث حالة الإشعارات.');
                    if (res.ok) {
                      notify({
                        title: 'تم تفعيل إشعارات Push بنجاح',
                        body: res.message,
                        severity: 'success',
                        category: 'system',
                      });
                    }
                  } finally {
                    setFcmBusy(false);
                  }
                }}
                className="px-3.5 py-2 rounded-lg bg-sky-600 hover:bg-sky-500 text-white text-xs font-semibold cursor-pointer shrink-0"
              >
                {fcmBusy ? 'جاري التفعيل...' : 'تفعيل إشعارات Push'}
              </button>
            </div>
            {fcmStatus && (
              <div
                role="status"
                className="text-[11px] text-sky-700 dark:text-sky-300"
              >
                {fcmStatus}
              </div>
            )}
          </div>

          <div className="rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 p-3 flex items-start gap-2 text-xs text-slate-500 dark:text-slate-400">
            <ShieldCheck className="w-4 h-4 text-sky-500 shrink-0 mt-0.5" />
            <span>
              عند دخول أي حساب إدارة جديد، تُسحب عناوين الميكروتيك واليوزر مانجر وقاعدة الأجهزة والمشتركين تلقائياً من السحابة بدون أي تكرار، بينما تبقى كلمة مرور الراوتر محلية على كل جهاز فقط للأمان.
            </span>
          </div>
        </div>
      )}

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
                disabled={!canToggleMaintenance}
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
        </>
      )}
    </div>
  );
};
