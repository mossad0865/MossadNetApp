import React, { useEffect, useState } from 'react';
import { Bell, MailPlus, Save, ShieldCheck, Trash2, UserCheck, Users, Wrench } from 'lucide-react';
import { useNetWatch } from '../context/NetWatchContext';
import {
  loadSavedFcmToken,
  loadSavedVapidKey,
  registerAdminFcmPush,
  saveVapidKey,
  showLocalTestNotification,
} from '../lib/fcmPush';
import type { NetworkSettings } from '../types/netwatch';

export const SettingsPage: React.FC = () => {
  const {
    user,
    settings,
    devices,
    isAdmin,
    teamUsers,
    adminInvites,
    saveSettings,
    toggleMaintenance,
    inviteAdminEmail,
    revokeAdminInvite,
    setTeamUserRole,
  } = useNetWatch();

  const [form, setForm] = useState<NetworkSettings>(settings);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteNote, setInviteNote] = useState('');
  const [inviting, setInviting] = useState(false);
  const [teamErr, setTeamErr] = useState<string | null>(null);
  const [zoneDrafts, setZoneDrafts] = useState<Record<string, string>>({});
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
          إعدادات حدود التنبيهات وفترات الفحص للشبكة. تبقى بيانات الدخول وكلمات مرور الأجهزة محفوظة محلياً بأمان.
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
                بيانات الاتصال ومفاتيح التنبيهات تبقى محفوظة بأمان على جهازك فقط ولا تُشارك مع أي طرف خارجي.
              </span>
            </div>
          </div>
        </div>

        {isAdmin && (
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

      {/* Shared Admin Team Management (Multi-Account Shared Network) */}
      {isAdmin && (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 dark:border-slate-800 pb-3">
            <div className="flex items-center gap-2">
              <Users className="w-4 h-4 text-sky-500" />
              <div>
                <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                  حسابات الإدارة المشتركة (نفس الشبكة بدون تكرار)
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  أضف بريد أي حساب Firebase آخر ليشاركك إدارة نفس الأجهزة وبوابة العملاء والإعدادات تلقائياً.
                </p>
              </div>
            </div>
          </div>

          {teamErr && (
            <div
              role="alert"
              className="rounded-lg border border-rose-200 dark:border-rose-900 bg-rose-50 dark:bg-rose-950/40 px-3 py-2 text-xs text-rose-700 dark:text-rose-300"
            >
              {teamErr}
            </div>
          )}

          <form
            onSubmit={async (e) => {
              e.preventDefault();
              setTeamErr(null);
              if (!inviteEmail.trim()) return;
              setInviting(true);
              try {
                await inviteAdminEmail(inviteEmail, inviteNote);
                setInviteEmail('');
                setInviteNote('');
                setNotice('تم اعتماد حساب الإدارة المشترك بنجاح. سيحصل على صلاحية الإدارة الكاملة فور تسجيل الدخول وتأكيد بريده.');
              } catch (err) {
                setTeamErr(err instanceof Error ? err.message : 'تعذر إضافة البريد.');
              } finally {
                setInviting(false);
              }
            }}
            className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end"
          >
            <div className="md:col-span-5 space-y-1">
              <label htmlFor="admin-invite-email" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                البريد الإلكتروني لحساب Firebase الثاني
              </label>
              <input
                id="admin-invite-email"
                type="email"
                dir="ltr"
                required
                value={inviteEmail}
                onChange={(e) => setInviteEmail(e.target.value)}
                placeholder="partner@gmail.com"
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono-num text-left"
              />
            </div>
            <div className="md:col-span-4 space-y-1">
              <label htmlFor="admin-invite-note" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                ملاحظة (اختياري)
              </label>
              <input
                id="admin-invite-note"
                type="text"
                value={inviteNote}
                onChange={(e) => setInviteNote(e.target.value)}
                placeholder="مثال: أدمن الفترة المسائية"
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
              />
            </div>
            <div className="md:col-span-3">
              <button
                type="submit"
                disabled={inviting}
                className="w-full inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white text-xs font-semibold cursor-pointer"
              >
                <MailPlus className="w-4 h-4" />
                {inviting ? 'جاري الاعتماد...' : 'اعتماد كمدير شبكة'}
              </button>
            </div>
          </form>

          {/* Approved Admin Email Allowlist */}
          {adminInvites.length > 0 && (
            <div className="space-y-2">
              <div className="text-xs font-semibold text-slate-600 dark:text-slate-300">
                البريد المعتمد للإدارة المشتركة ({adminInvites.length})
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {adminInvites.map((inv) => (
                  <div
                    key={inv.email}
                    className="flex items-center justify-between gap-2 rounded-lg border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50/50 dark:bg-emerald-950/20 px-3 py-2 text-xs"
                  >
                    <div className="min-w-0">
                      <div className="font-mono-num font-bold text-slate-900 dark:text-white truncate" dir="ltr">
                        {inv.email}
                      </div>
                      {inv.note && (
                        <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                          {inv.note}
                        </div>
                      )}
                    </div>
                    <button
                      type="button"
                      aria-label={`إزالة ${inv.email}`}
                      onClick={() => revokeAdminInvite(inv.email)}
                      className="p-1.5 rounded text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40 cursor-pointer shrink-0"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Registered Dashboard Accounts */}
          {teamUsers.length > 0 && (
            <div className="space-y-2">
              <div className="text-xs font-semibold text-slate-600 dark:text-slate-300">
                الحسابات المسجّلة في النظام ({teamUsers.length})
              </div>
              <div className="divide-y divide-slate-100 dark:divide-slate-800 rounded-lg border border-slate-200 dark:border-slate-800 overflow-hidden">
                {teamUsers.map((member) => {
                  const isSelf = member.uid === user?.uid;
                  return (
                    <div
                      key={member.uid}
                      className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 text-xs bg-white dark:bg-slate-900"
                    >
                      <div className="min-w-0">
                        <div className="font-semibold text-slate-900 dark:text-white flex items-center gap-2">
                          <span>{member.displayName || member.email}</span>
                          <span
                            className={`px-2 py-0.5 rounded text-[10px] font-bold ${
                              member.role === 'admin'
                                ? 'bg-emerald-100 dark:bg-emerald-950 text-emerald-700 dark:text-emerald-300'
                                : member.role === 'collector'
                                  ? 'bg-cyan-100 dark:bg-cyan-950 text-cyan-700 dark:text-cyan-300'
                                  : member.role === 'pending'
                                    ? 'bg-amber-100 dark:bg-amber-950 text-amber-700 dark:text-amber-300'
                                    : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                            }`}
                          >
                            {member.role === 'admin'
                              ? 'مدير (Admin)'
                              : member.role === 'collector'
                                ? `محصّل (Collector)${member.collectorZone ? ` · ${member.collectorZone}` : ''}`
                                : member.role === 'pending'
                                  ? 'بانتظار الموافقة (Pending)'
                                  : 'مشاهد (Viewer)'}
                          </span>
                        </div>
                        <div className="text-[11px] font-mono-num text-slate-500" dir="ltr">
                          {member.email}
                        </div>
                      </div>
                      {!isSelf && (
                        <div className="flex flex-wrap items-center gap-1.5">
                          <input
                            type="text"
                            placeholder="منطقة المحصّل (مثال: برج 1)"
                            value={zoneDrafts[member.uid] ?? member.collectorZone ?? ''}
                            onChange={(e) =>
                              setZoneDrafts((prev) => ({ ...prev, [member.uid]: e.target.value }))
                            }
                            className="w-36 rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2 py-1 text-[11px]"
                          />
                          <button
                            type="button"
                            onClick={async () => {
                              const zone = (zoneDrafts[member.uid] ?? member.collectorZone ?? '').trim();
                              await setTeamUserRole(member.uid, 'collector', zone || undefined);
                              setNotice(
                                `تم تعيين ${member.email} بصلاحية محصّل (Collector)${zone ? ` لمنطقة: ${zone}` : ''}.`
                              );
                            }}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md border border-cyan-300 dark:border-cyan-700 text-cyan-700 dark:text-cyan-300 hover:bg-cyan-50 dark:hover:bg-cyan-950 font-semibold cursor-pointer"
                          >
                            محصّل
                          </button>
                          {member.role === 'pending' && (
                            <button
                              type="button"
                              onClick={async () => {
                                await setTeamUserRole(member.uid, 'viewer');
                                setNotice(`تمت الموافقة على ${member.email} بصلاحية مشاهد (Viewer).`);
                              }}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md border border-emerald-300 dark:border-emerald-700 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-50 dark:hover:bg-emerald-950 font-semibold cursor-pointer"
                            >
                              <UserCheck className="w-3.5 h-3.5" />
                              مشاهد
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={async () => {
                              const nextRole = member.role === 'admin' ? 'viewer' : 'admin';
                              await setTeamUserRole(member.uid, nextRole);
                              setNotice(
                                nextRole === 'admin'
                                  ? `تمت ترقية ${member.email} إلى مدير شبكة مشترك.`
                                  : `تم تحويل ${member.email} إلى صلاحية مشاهد فقط.`
                              );
                            }}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 font-semibold cursor-pointer"
                          >
                            <UserCheck className="w-3.5 h-3.5 text-sky-500" />
                            {member.role === 'admin' ? 'تحويل لمشاهد' : 'ترقية لمدير'}
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Real FCM Push Notifications Registration Card */}
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Bell className="w-4 h-4 text-sky-500" />
                <div>
                  <h4 className="text-xs font-bold text-slate-900 dark:text-white">
                    إشعارات الطوارئ الفورية (Firebase Cloud Messaging / Push)
                  </h4>
                  <p className="text-[11px] text-slate-500">
                    تصلك إشعارات انقطاع الأبراج وطلبات التجديد حتى لو التطبيق مغلق في الخلفية.
                  </p>
                </div>
              </div>
              {fcmToken && (
                <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100 dark:bg-emerald-500/20 text-emerald-700 dark:text-emerald-300">
                  مفعّل ✓
                </span>
              )}
            </div>
            <div className="flex flex-col sm:flex-row gap-2">
              <input
                type="text"
                dir="ltr"
                placeholder="Firebase Web Push VAPID Key (من Project Settings -> Cloud Messaging)"
                value={vapidKey}
                onChange={(e) => {
                  setVapidKey(e.target.value);
                  saveVapidKey(e.target.value);
                }}
                className="flex-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs font-mono-num"
              />
              <button
                type="button"
                disabled={fcmBusy}
                onClick={async () => {
                  if (!user?.uid) return;
                  setFcmBusy(true);
                  setFcmStatus(null);
                  try {
                    const res = await registerAdminFcmPush({
                      uid: user.uid,
                      vapidKey,
                      platform: 'web',
                    });
                    if (res.ok && res.token) {
                      setFcmToken(res.token);
                      setFcmStatus(res.message || 'تم تسجيل هذا الجهاز بنجاح لاستقبال إشعارات Push الفورية.');
                    } else {
                      setFcmStatus(res.message || 'تعذر تفعيل إشعارات Push.');
                    }
                  } finally {
                    setFcmBusy(false);
                  }
                }}
                className="px-3.5 py-2 rounded-lg bg-sky-600 hover:bg-sky-500 text-white text-xs font-semibold cursor-pointer shrink-0"
              >
                {fcmBusy ? 'جاري التفعيل...' : 'تفعيل إشعارات Push'}
              </button>
              <button
                type="button"
                onClick={() => {
                  const ok = showLocalTestNotification(
                    'اختبار تنبيهات Mossad Net',
                    'إشعارات الطوارئ وطلبات التجديد تعمل بنجاح على هذا الجهاز!'
                  );
                  setFcmStatus(
                    ok
                      ? 'تم إرسال إشعار تجريبي للمتصفح بنجاح.'
                      : 'يرجى منح إذن الإشعارات للمتصفح أولاً.'
                  );
                }}
                className="px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer shrink-0"
              >
                اختبار إشعار
              </button>
            </div>
            {fcmStatus && (
              <div className="text-[11px] text-sky-700 dark:text-sky-300">{fcmStatus}</div>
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
