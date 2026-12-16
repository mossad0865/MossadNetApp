import React, { useState } from 'react';
import {
  Activity,
  Check,
  Copy,
  Edit3,
  Eye,
  EyeOff,
  Gauge,
  Layers,
  MapPin,
  Phone,
  Power,
  RefreshCw,
  RotateCcw,
  User,
  Wifi,
  X,
} from 'lucide-react';
import type {
  UserManProfile,
  UserManSession,
  UserManUser,
  UserManUserProfile,
} from '../data/mikrotikDemo';
import { formatBytes } from '../utils/metrics';

interface Props {
  user: UserManUser;
  profile?: UserManProfile;
  userProfiles: UserManUserProfile[];
  sessions: UserManSession[];
  busyKey: string | null;
  onClose: () => void;
  onEdit: (user: UserManUser) => void;
  onRenewPackage?: (user: UserManUser) => void;
  onToggle: (user: UserManUser) => void;
  onResetCounters: (user: UserManUser) => void;
  onCloseSession: (sessionId: string) => void;
  onOpenCpe?: (ip: string, label: string) => void;
}

export const UserManSubscriberModal: React.FC<Props> = ({
  user,
  profile,
  userProfiles,
  sessions,
  busyKey,
  onClose,
  onEdit,
  onRenewPackage,
  onToggle,
  onResetCounters,
  onCloseSession,
  onOpenCpe,
}) => {
  const [showPass, setShowPass] = useState(true);
  const [copiedField, setCopiedField] = useState<string | null>(null);

  const totalUsed = (user.downloadUsed || 0) + (user.uploadUsed || 0);
  const effectiveQuota =
    user.transferLimit && user.transferLimit > 0
      ? user.transferLimit
      : user.downloadLimit && user.downloadLimit > 0
        ? user.downloadLimit
        : profile?.transferLimit && profile.transferLimit > 0
          ? profile.transferLimit
          : profile?.downloadLimit && profile.downloadLimit > 0
            ? profile.downloadLimit
            : 0;

  const usedAgainstQuota =
    (user.transferLimit || profile?.transferLimit || 0) > 0 ? totalUsed : user.downloadUsed || 0;
  const remainingBytes = effectiveQuota > 0 ? Math.max(0, effectiveQuota - usedAgainstQuota) : null;
  const quotaPct =
    effectiveQuota > 0 ? Math.min(100, Math.round((usedAgainstQuota / effectiveQuota) * 100)) : null;

  const activeSessions = sessions.filter((s) => s.active);

  const copyText = (val: string, key: string) => {
    if (!val) return;
    navigator.clipboard?.writeText(val).catch(() => undefined);
    setCopiedField(key);
    window.setTimeout(() => setCopiedField(null), 1800);
  };

  const ownerDisplay = user.fullName || [user.firstName, user.lastName].filter(Boolean).join(' ') || user.comment || 'غير مسجل';

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-slate-950/65"
      role="dialog"
      aria-modal="true"
      aria-label={`ملف المشترك ${user.name}`}
      dir="rtl"
    >
      <div className="w-full max-w-4xl max-h-[92vh] flex flex-col rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="flex items-start justify-between gap-3 px-5 py-4 border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-11 h-11 rounded-xl bg-sky-500/15 text-sky-600 dark:text-sky-400 flex items-center justify-center shrink-0">
              <User className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-base font-bold text-slate-900 dark:text-white truncate">
                  {ownerDisplay}
                </h3>
                <span
                  className={`text-[11px] font-semibold px-2 py-0.5 rounded ${
                    user.disabled
                      ? 'bg-rose-100 dark:bg-rose-950 text-rose-700 dark:text-rose-300'
                      : user.state === 'expired'
                        ? 'bg-amber-100 dark:bg-amber-950 text-amber-700 dark:text-amber-300'
                        : 'bg-emerald-100 dark:bg-emerald-950 text-emerald-700 dark:text-emerald-300'
                  }`}
                >
                  {user.disabled ? 'معطّل' : user.state === 'expired' ? 'منتهي الصلاحية' : 'فعّال'}
                </span>
                {activeSessions.length > 0 && (
                  <span className="text-[11px] font-semibold px-2 py-0.5 rounded bg-sky-100 dark:bg-sky-950 text-sky-700 dark:text-sky-300">
                    متصل الآن ({activeSessions.length})
                  </span>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-3 text-xs text-slate-500 dark:text-slate-400 mt-1">
                <span className="font-mono-num" dir="ltr">@{user.name}</span>
                {user.phone && (
                  <span className="inline-flex items-center gap-1 font-mono-num" dir="ltr">
                    <Phone className="w-3 h-3" />
                    {user.phone}
                  </span>
                )}
                {user.location && (
                  <span className="inline-flex items-center gap-1">
                    <MapPin className="w-3 h-3" />
                    {user.location}
                  </span>
                )}
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="إغلاق تفاصيل المشترك"
            className="p-1.5 rounded-lg text-slate-400 hover:bg-slate-200/70 dark:hover:bg-slate-800 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Scrollable Content */}
        <div className="p-5 space-y-5 overflow-y-auto">
          {/* Credentials & Active Profile Grid */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {/* Account Credentials Card */}
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/50 p-4 space-y-3">
              <div className="text-xs font-bold text-slate-700 dark:text-slate-200">
                بيانات الدخول وصاحب الحساب
              </div>
              <div className="space-y-2 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-slate-500">صاحب الحساب:</span>
                  <span className="font-bold text-slate-900 dark:text-white">{ownerDisplay}</span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-slate-500">اسم المستخدم:</span>
                  <div className="flex items-center gap-1.5">
                    <span className="font-mono-num font-bold text-slate-900 dark:text-white" dir="ltr">
                      {user.name}
                    </span>
                    <button
                      type="button"
                      onClick={() => copyText(user.name, 'user')}
                      aria-label="نسخ اسم المستخدم"
                      className="p-1 rounded hover:bg-slate-200 dark:hover:bg-slate-800 text-slate-500 cursor-pointer"
                    >
                      {copiedField === 'user' ? <Check className="w-3.5 h-3.5 text-emerald-500" /> : <Copy className="w-3.5 h-3.5" />}
                    </button>
                  </div>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-slate-500">كلمة المرور:</span>
                  <div className="flex items-center gap-1.5">
                    <span className="font-mono-num font-semibold text-slate-900 dark:text-white" dir="ltr">
                      {showPass ? user.password || '—' : '••••••••'}
                    </span>
                    <button
                      type="button"
                      onClick={() => setShowPass((v) => !v)}
                      aria-label={showPass ? 'إخفاء كلمة المرور' : 'إظهار كلمة المرور'}
                      className="p-1 rounded hover:bg-slate-200 dark:hover:bg-slate-800 text-slate-500 cursor-pointer"
                    >
                      {showPass ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                    </button>
                    {user.password && (
                      <button
                        type="button"
                        onClick={() => copyText(user.password, 'pass')}
                        aria-label="نسخ كلمة المرور"
                        className="p-1 rounded hover:bg-slate-200 dark:hover:bg-slate-800 text-slate-500 cursor-pointer"
                      >
                        {copiedField === 'pass' ? <Check className="w-3.5 h-3.5 text-emerald-500" /> : <Copy className="w-3.5 h-3.5" />}
                      </button>
                    )}
                  </div>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-slate-500">المجموعة / الموزّع:</span>
                  <span className="font-mono-num text-slate-700 dark:text-slate-300" dir="ltr">
                    {user.group} ({user.sharedUsers} جهاز)
                  </span>
                </div>
                {user.comment && user.comment !== ownerDisplay && (
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-slate-500">ملاحظة:</span>
                    <span className="text-slate-700 dark:text-slate-300">{user.comment}</span>
                  </div>
                )}
              </div>
            </div>

            {/* Active Profile & Speed Card */}
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/50 p-4 space-y-3">
              <div className="text-xs font-bold text-slate-700 dark:text-slate-200 flex items-center gap-1.5">
                <Layers className="w-3.5 h-3.5 text-sky-500" />
                الباقة والليمتس المربوطة
              </div>
              <div className="space-y-2 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-slate-500">الباقة الحالية:</span>
                  <span className="font-mono-num font-bold text-sky-600 dark:text-sky-400" dir="ltr">
                    {user.profile || 'غير معينة'}
                  </span>
                </div>
                {profile?.nameForUsers && profile.nameForUsers !== user.profile && (
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-slate-500">اسم الباقة الظاهر:</span>
                    <span className="font-semibold text-slate-800 dark:text-slate-200">{profile.nameForUsers}</span>
                  </div>
                )}
                <div className="flex items-center justify-between gap-2">
                  <span className="text-slate-500">السرعة (Rate Limit):</span>
                  <span className="font-mono-num font-semibold text-slate-900 dark:text-white" dir="ltr">
                    {user.rateLimit || profile?.rateLimit || 'غير مقيد'}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-slate-500">الصلاحية / السعر:</span>
                  <span className="font-mono-num text-slate-700 dark:text-slate-300" dir="ltr">
                    {profile?.validity || user.uptimeLimit || '—'} {profile ? `· ${profile.price}` : ''}
                  </span>
                </div>
                {profile?.limitationName && (
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-slate-500">الليمت (Limitation):</span>
                    <span className="font-mono-num text-amber-600 dark:text-amber-400 font-semibold" dir="ltr">
                      {profile.limitationName}
                    </span>
                  </div>
                )}
                {user.endTime && (
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-slate-500">تاريخ الانتهاء:</span>
                    <span className="font-mono-num text-slate-700 dark:text-slate-300" dir="ltr">
                      {user.endTime}
                    </span>
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Usage & Remaining Quota Section */}
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-xs font-bold text-slate-800 dark:text-slate-100 flex items-center gap-1.5">
                <Gauge className="w-4 h-4 text-sky-500" />
                الاستهلاك والمتبقي من الباقة
              </div>
              <span className="text-xs font-mono-num text-slate-500" dir="ltr">
                Uptime: {user.uptimeUsed || '0s'}
                {user.uptimeLimit ? ` / ${user.uptimeLimit}` : ''}
              </span>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs">
              <div className="rounded-lg bg-slate-50 dark:bg-slate-950/60 p-3">
                <div className="text-slate-500">التحميل (Download)</div>
                <div className="font-mono-num font-bold text-sky-600 dark:text-sky-400 text-sm mt-0.5" dir="ltr">
                  {formatBytes(user.downloadUsed)}
                </div>
              </div>
              <div className="rounded-lg bg-slate-50 dark:bg-slate-950/60 p-3">
                <div className="text-slate-500">الرفع (Upload)</div>
                <div className="font-mono-num font-bold text-emerald-600 dark:text-emerald-400 text-sm mt-0.5" dir="ltr">
                  {formatBytes(user.uploadUsed)}
                </div>
              </div>
              <div className="rounded-lg bg-slate-50 dark:bg-slate-950/60 p-3">
                <div className="text-slate-500">إجمالي الاستهلاك</div>
                <div className="font-mono-num font-bold text-slate-900 dark:text-white text-sm mt-0.5" dir="ltr">
                  {formatBytes(totalUsed)}
                </div>
              </div>
              <div className="rounded-lg bg-slate-50 dark:bg-slate-950/60 p-3">
                <div className="text-slate-500">المتبقي من الكوتة</div>
                <div
                  className={`font-mono-num font-bold text-sm mt-0.5 ${
                    remainingBytes === null
                      ? 'text-emerald-600 dark:text-emerald-400'
                      : remainingBytes === 0
                        ? 'text-rose-600 dark:text-rose-400'
                        : 'text-amber-600 dark:text-amber-400'
                  }`}
                  dir="ltr"
                >
                  {remainingBytes === null ? 'غير محدود' : formatBytes(remainingBytes)}
                </div>
              </div>
            </div>

            {effectiveQuota > 0 && quotaPct !== null && (
              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-[11px] text-slate-500">
                  <span>نسبة استهلاك الكوتة ({quotaPct}%)</span>
                  <span className="font-mono-num" dir="ltr">
                    {formatBytes(usedAgainstQuota)} / {formatBytes(effectiveQuota)}
                  </span>
                </div>
                <div className="h-2.5 w-full rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
                  <div
                    className={`h-full rounded-full transition-all ${
                      quotaPct >= 90
                        ? 'bg-rose-500'
                        : quotaPct >= 70
                          ? 'bg-amber-500'
                          : 'bg-sky-500'
                    }`}
                    style={{ width: `${quotaPct}%` }}
                  />
                </div>
              </div>
            )}
          </div>

          {/* Assigned Profiles History (if available) */}
          {userProfiles.length > 0 && (
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-2.5">
              <div className="text-xs font-bold text-slate-800 dark:text-slate-100">
                الباقات المسندة للمشترك ({userProfiles.length})
              </div>
              <div className="flex flex-wrap gap-2">
                {userProfiles.map((up) => (
                  <div
                    key={up.id}
                    className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950/60 px-3 py-1.5 text-xs flex items-center gap-2"
                  >
                    <span className="font-mono-num font-bold text-sky-600 dark:text-sky-400" dir="ltr">
                      {up.profile}
                    </span>
                    <span className="text-[11px] text-slate-500 font-mono-num" dir="ltr">
                      {up.state || 'assigned'}
                    </span>
                    {up.endTime && (
                      <span className="text-[11px] text-slate-400 font-mono-num" dir="ltr">
                        · {up.endTime}
                      </span>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Subscriber's Own Sessions */}
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 flex items-center justify-between">
              <h4 className="text-xs font-bold text-slate-900 dark:text-white flex items-center gap-1.5">
                <Activity className="w-4 h-4 text-emerald-500" />
                جلسات هذا المشترك ({sessions.length})
              </h4>
              <span className="text-[11px] text-slate-500">
                نشطة الآن: <strong className="font-mono-num text-emerald-600 dark:text-emerald-400">{activeSessions.length}</strong>
              </span>
            </div>
            {sessions.length === 0 ? (
              <div className="p-6 text-center text-xs text-slate-500">
                لا توجد جلسات مسجلة لهذا المشترك في السجل الحالي.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs text-right">
                  <thead className="bg-slate-50 dark:bg-slate-950/70 text-slate-500 border-b border-slate-200 dark:border-slate-800">
                    <tr className="whitespace-nowrap">
                      <th className="py-2 px-2.5">الحالة</th>
                      <th className="py-2 px-2.5">IP العميل</th>
                      <th className="py-2 px-2.5">MAC</th>
                      <th className="py-2 px-2.5">المدة</th>
                      <th className="py-2 px-2.5">التحميل / الرفع</th>
                      <th className="py-2 px-2.5">البداية</th>
                      <th className="py-2 px-2.5">إجراء</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {sessions.map((s) => (
                      <tr key={s.id} className="whitespace-nowrap">
                        <td className="py-2 px-2.5">
                          <span
                            className={`font-semibold ${
                              s.active
                                ? 'text-emerald-600 dark:text-emerald-400'
                                : 'text-slate-400'
                            }`}
                          >
                            {s.active ? 'نشطة' : 'منتهية'}
                          </span>
                        </td>
                        <td className="py-2 px-2.5 font-mono-num font-semibold" dir="ltr">
                          {s.framedIp || '—'}
                        </td>
                        <td className="py-2 px-2.5 font-mono-num text-slate-500" dir="ltr">
                          {s.callingStationId || '—'}
                        </td>
                        <td className="py-2 px-2.5 font-mono-num" dir="ltr">{s.uptime}</td>
                        <td className="py-2 px-2.5 font-mono-num" dir="ltr">
                          {formatBytes(s.download)} / {formatBytes(s.upload)}
                        </td>
                        <td className="py-2 px-2.5 font-mono-num text-slate-500" dir="ltr">
                          {s.started || '—'}
                        </td>
                        <td className="py-2 px-2.5">
                          <div className="flex items-center gap-1.5">
                            {s.framedIp && onOpenCpe && (
                              <button
                                type="button"
                                onClick={() => onOpenCpe(s.framedIp, `${ownerDisplay} (${user.name})`)}
                                className="inline-flex items-center gap-1 px-2 py-1 rounded border border-sky-200 dark:border-sky-800 text-sky-600 dark:text-sky-400 hover:bg-sky-50 dark:hover:bg-sky-950/40 font-semibold cursor-pointer"
                              >
                                <Wifi className="w-3 h-3" />
                                الأكسيس
                              </button>
                            )}
                            {s.active && (
                              <button
                                type="button"
                                disabled={busyKey === `cls-${s.id}`}
                                onClick={() => onCloseSession(s.id)}
                                className="inline-flex items-center gap-1 px-2 py-1 rounded border border-rose-200 dark:border-rose-800 text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 font-semibold cursor-pointer"
                              >
                                <Power className="w-3 h-3" />
                                إنهاء
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>

        {/* Footer Quick Actions */}
        <div className="flex flex-wrap items-center justify-between gap-2 px-5 py-3.5 border-t border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60">
          <div className="flex flex-wrap items-center gap-2">
            {onRenewPackage && (
              <button
                type="button"
                disabled={busyKey === `ren-${user.id}`}
                onClick={() => {
                  onClose();
                  onRenewPackage(user);
                }}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold cursor-pointer"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                تجديد الباقة
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                onClose();
                onEdit(user);
              }}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-700 text-white text-xs font-semibold cursor-pointer"
            >
              <Edit3 className="w-3.5 h-3.5" />
              تعديل بيانات المشترك
            </button>
            <button
              type="button"
              disabled={busyKey === `tog-${user.id}`}
              onClick={() => onToggle(user)}
              className="px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-semibold hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
            >
              {user.disabled ? 'تفعيل الحساب' : 'تعطيل الحساب'}
            </button>
            <button
              type="button"
              disabled={busyKey === `rst-${user.id}`}
              onClick={() => onResetCounters(user)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-amber-300 dark:border-amber-800 text-amber-700 dark:text-amber-300 text-xs font-semibold hover:bg-amber-50 dark:hover:bg-amber-950/40 cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              تصفير الاستهلاك
            </button>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
          >
            إغلاق
          </button>
        </div>
      </div>
    </div>
  );
};
