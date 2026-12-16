import React, { useMemo, useState } from 'react';
import { HardDrive, History, Play, Terminal } from 'lucide-react';
import { useNetWatch } from '../context/NetWatchContext';
import { COMMAND_TYPE_LABELS } from '../types/netwatch';
import { formatBytes, formatRelativeArabic } from '../utils/metrics';

export const BackupsPage: React.FC = () => {
  const { devices, backups, commands, auditLogs, isAdmin, dispatchCommand } = useNetWatch();
  const [selectedRouterId, setSelectedRouterId] = useState<string>('');
  const [includeBinary, setIncludeBinary] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [subTab, setSubTab] = useState<'backups' | 'commands' | 'audit'>('backups');

  const mikrotikDevices = useMemo(
    () => devices.filter((d) => d.type === 'mikrotik'),
    [devices]
  );

  const activeRouterId = selectedRouterId || mikrotikDevices[0]?.id || '';

  const handleTriggerBackup = async () => {
    if (!activeRouterId) return;
    const router = mikrotikDevices.find((d) => d.id === activeRouterId);
    await dispatchCommand(
      activeRouterId,
      'backup_now',
      { binary: includeBinary },
      `نسخ احتياطي يدوي (${includeBinary ? 'export + binary' : 'export'}) لجهاز ${router?.name ?? activeRouterId}`
    );
    setNotice(`تمت جدولة النسخ الاحتياطي الفوري للجهاز ${router?.name ?? activeRouterId}.`);
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <h2 className="text-lg font-bold text-slate-900 dark:text-white">
            النسخ الاحتياطي وسجل العمليات
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            تبقى ملفات النسخ الاحتياطي (<code className="font-mono-num">.rsc / .backup</code>) محفوظة محلياً على جهاز الوكيل فقط (آخر 30 نسخة لكل جهاز)، وتُعرض بياناتها الوصفية هنا.
          </p>
        </div>

        {isAdmin && mikrotikDevices.length > 0 && (
          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="اختر موجه MikroTik للنسخ الاحتياطي"
              value={activeRouterId}
              onChange={(e) => setSelectedRouterId(e.target.value)}
              className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs font-medium text-slate-700 dark:text-slate-200"
            >
              {mikrotikDevices.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name} ({d.ip})
                </option>
              ))}
            </select>
            <label className="inline-flex items-center gap-1.5 text-xs text-slate-600 dark:text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={includeBinary}
                onChange={(e) => setIncludeBinary(e.target.checked)}
                className="rounded border-slate-300 text-sky-600"
              />
              مع ملف binary
            </label>
            <button
              type="button"
              onClick={handleTriggerBackup}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-sky-600 hover:bg-sky-700 text-white text-xs font-semibold whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Play className="w-3.5 h-3.5" />
              نسخ احتياطي الآن
            </button>
          </div>
        )}
      </div>

      {notice && (
        <div
          role="status"
          className="rounded-lg border border-emerald-200 dark:border-emerald-900 bg-emerald-50 dark:bg-emerald-950/40 px-4 py-2.5 text-xs font-medium text-emerald-800 dark:text-emerald-200"
        >
          {notice}
        </div>
      )}

      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-4">
        <div className="flex items-center gap-1 p-1 bg-slate-100 dark:bg-slate-800 rounded-lg self-start w-fit">
          <button
            type="button"
            onClick={() => setSubTab('backups')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-md cursor-pointer ${
              subTab === 'backups'
                ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
                : 'text-slate-600 dark:text-slate-400'
            }`}
          >
            <HardDrive className="w-3.5 h-3.5" />
            النسخ الاحتياطية ({backups.length})
          </button>
          <button
            type="button"
            onClick={() => setSubTab('commands')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-md cursor-pointer ${
              subTab === 'commands'
                ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
                : 'text-slate-600 dark:text-slate-400'
            }`}
          >
            <Terminal className="w-3.5 h-3.5" />
            طابور الأوامر ({commands.length})
          </button>
          <button
            type="button"
            onClick={() => setSubTab('audit')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-md cursor-pointer ${
              subTab === 'audit'
                ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
                : 'text-slate-600 dark:text-slate-400'
            }`}
          >
            <History className="w-3.5 h-3.5" />
            سجل التدقيق ({auditLogs.length})
          </button>
        </div>

        {subTab === 'backups' && (
          <div className="overflow-x-auto -mx-4 px-4">
            <table className="w-full text-right border-collapse min-w-[640px]">
              <thead>
                <tr className="border-y border-slate-200 dark:border-slate-800 text-xs font-semibold text-slate-500 dark:text-slate-400">
                  <th className="py-2.5 px-3">الجهاز</th>
                  <th className="py-2.5 px-3">اسم الملف المحلي</th>
                  <th className="py-2.5 px-3">النوع</th>
                  <th className="py-2.5 px-3">الحجم</th>
                  <th className="py-2.5 px-3">التاريخ</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80 text-xs">
                {backups.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="py-8 text-center text-slate-500">
                      لا توجد نسخ احتياطية مسجلة بعد.
                    </td>
                  </tr>
                ) : (
                  backups.map((b) => (
                    <tr key={b.id}>
                      <td className="py-3 px-3 font-semibold text-slate-900 dark:text-white">
                        {b.deviceName ?? b.deviceId}
                      </td>
                      <td className="py-3 px-3 font-mono-num text-slate-700 dark:text-slate-300" dir="ltr">
                        {b.filename}
                      </td>
                      <td className="py-3 px-3 text-slate-600 dark:text-slate-400">
                        {b.kind === 'binary' ? 'نسخة ثنائية (.backup)' : 'تصدير نصي (/export)'}
                      </td>
                      <td className="py-3 px-3 font-mono-num text-slate-700 dark:text-slate-300">
                        {formatBytes(b.sizeBytes)}
                      </td>
                      <td className="py-3 px-3 text-slate-500 tabular-nums">
                        {formatRelativeArabic(b.ts)}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        )}

        {subTab === 'commands' && (
          <div className="overflow-x-auto -mx-4 px-4">
            <table className="w-full text-right border-collapse min-w-[640px]">
              <thead>
                <tr className="border-y border-slate-200 dark:border-slate-800 text-xs font-semibold text-slate-500 dark:text-slate-400">
                  <th className="py-2.5 px-3">الأمر</th>
                  <th className="py-2.5 px-3">الحالة</th>
                  <th className="py-2.5 px-3">النتيجة</th>
                  <th className="py-2.5 px-3">التوقيت</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80 text-xs">
                {commands.map((c) => (
                  <tr key={c.id}>
                    <td className="py-3 px-3 font-semibold text-slate-900 dark:text-white">
                      {COMMAND_TYPE_LABELS[c.type] ?? c.type}
                    </td>
                    <td className="py-3 px-3 font-semibold">
                      <span
                        className={
                          c.status === 'done'
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : c.status === 'failed'
                              ? 'text-rose-600 dark:text-rose-400'
                              : 'text-amber-600 dark:text-amber-400'
                        }
                      >
                        {c.status === 'done'
                          ? 'مكتمل'
                          : c.status === 'running'
                            ? 'قيد التنفيذ'
                            : c.status === 'failed'
                              ? 'فشل'
                              : 'بانتظار الوكيل'}
                      </span>
                    </td>
                    <td className="py-3 px-3 text-slate-600 dark:text-slate-300">
                      {c.result || 'في انتظار استلام الوكيل المحلي...'}
                    </td>
                    <td className="py-3 px-3 text-slate-500 font-mono-num">
                      {formatRelativeArabic(c.createdAt)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {subTab === 'audit' && (
          <div className="overflow-x-auto -mx-4 px-4">
            <table className="w-full text-right border-collapse min-w-[640px]">
              <thead>
                <tr className="border-y border-slate-200 dark:border-slate-800 text-xs font-semibold text-slate-500 dark:text-slate-400">
                  <th className="py-2.5 px-3">المستخدم</th>
                  <th className="py-2.5 px-3">العملية</th>
                  <th className="py-2.5 px-3">التفاصيل</th>
                  <th className="py-2.5 px-3">التوقيت</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80 text-xs">
                {auditLogs.map((a) => (
                  <tr key={a.id}>
                    <td className="py-3 px-3 font-mono-num text-slate-700 dark:text-slate-300">
                      {a.user}
                    </td>
                    <td className="py-3 px-3 font-mono-num text-sky-700 dark:text-sky-400">
                      {a.action}
                    </td>
                    <td className="py-3 px-3 text-slate-700 dark:text-slate-200">{a.detail}</td>
                    <td className="py-3 px-3 text-slate-500 font-mono-num">
                      {formatRelativeArabic(a.ts)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};
