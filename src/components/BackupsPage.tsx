import React, { useMemo, useState } from 'react';
import { CloudUpload, Download, HardDrive, History, Lock, Play, Terminal } from 'lucide-react';
import { useNetWatch } from '../context/NetWatchContext';
import { COMMAND_TYPE_LABELS } from '../types/netwatch';
import { formatBytes, formatRelativeArabic } from '../utils/metrics';

const LS_CLOUD_BACKUP_CFG = 'mossad_cloud_backup_cfg_v1';

interface CloudBackupUiConfig {
  telegramEnabled: boolean;
  driveWebhookUrl: string;
  intervalDays: number;
  encryptArchive: boolean;
}

function loadCloudBackupUiConfig(): CloudBackupUiConfig {
  try {
    const raw = window.localStorage.getItem(LS_CLOUD_BACKUP_CFG);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<CloudBackupUiConfig>;
      return {
        telegramEnabled: parsed.telegramEnabled !== false,
        driveWebhookUrl: String(parsed.driveWebhookUrl ?? ''),
        intervalDays: Math.max(1, Math.min(30, Number(parsed.intervalDays) || 7)),
        encryptArchive: parsed.encryptArchive !== false,
      };
    }
  } catch {
    // ignore
  }
  return { telegramEnabled: true, driveWebhookUrl: '', intervalDays: 7, encryptArchive: true };
}

export const BackupsPage: React.FC = () => {
  const { devices, backups, commands, auditLogs, isAdmin, userPermissions, dispatchCommand } = useNetWatch();
  const canExportBackups = isAdmin && userPermissions.canExportBackups;
  const [selectedRouterId, setSelectedRouterId] = useState<string>('');
  const [includeBinary, setIncludeBinary] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [subTab, setSubTab] = useState<'backups' | 'commands' | 'audit'>('backups');
  const [cloudCfg, setCloudCfg] = useState<CloudBackupUiConfig>(() => loadCloudBackupUiConfig());

  const mikrotikDevices = useMemo(
    () => devices.filter((d) => d.type === 'mikrotik'),
    [devices]
  );

  const activeRouterId = selectedRouterId || mikrotikDevices[0]?.id || '';

  const handleSaveCloudCfg = () => {
    try {
      window.localStorage.setItem(LS_CLOUD_BACKUP_CFG, JSON.stringify(cloudCfg));
      setNotice('تم حفظ تفضيلات النسخ الاحتياطي السحابي المشفّر (Telegram / Google Drive).');
    } catch {
      setNotice('تعذر حفظ الإعدادات محلياً.');
    }
  };

  const handleDownloadEncryptedManifest = async () => {
    const payload = JSON.stringify(
      {
        exportedAt: new Date().toISOString(),
        cloudBackupConfig: cloudCfg,
        routers: mikrotikDevices.map((d) => ({ id: d.id, name: d.name, ip: d.ip, site: d.site })),
        recentBackups: backups.slice(0, 20),
      },
      null,
      2
    );
    const bytes = new TextEncoder().encode(payload);
    let outBlob: Blob;
    let ext = 'json';
    if (cloudCfg.encryptArchive && typeof crypto !== 'undefined' && crypto.subtle) {
      const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt']);
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const cipher = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, bytes);
      const rawKey = new Uint8Array(await crypto.subtle.exportKey('raw', key));
      const envelope = JSON.stringify({
        alg: 'AES-256-GCM',
        ivB64: btoa(String.fromCharCode(...iv)),
        cipherB64: btoa(String.fromCharCode(...new Uint8Array(cipher))),
        keyHint: `SHA-key-len-${rawKey.length}`,
      });
      outBlob = new Blob([envelope], { type: 'application/octet-stream' });
      ext = 'rsc.enc';
    } else {
      outBlob = new Blob([payload], { type: 'application/json' });
    }
    const url = URL.createObjectURL(outBlob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `mossadnet-backup-${new Date().toISOString().slice(0, 10)}.${ext}`;
    a.click();
    URL.revokeObjectURL(url);
    setNotice(`تم تحميل ملف النسخة الاحتياطية (${ext === 'rsc.enc' ? 'مشفّر AES-256-GCM' : 'JSON'}).`);
  };

  const handleTriggerBackup = async () => {
    if (!activeRouterId) return;
    const router = mikrotikDevices.find((d) => d.id === activeRouterId);
    await dispatchCommand(
      activeRouterId,
      'backup_now',
      {
        binary: includeBinary,
        uploadTelegram: cloudCfg.telegramEnabled,
        encrypt: cloudCfg.encryptArchive,
      },
      `نسخ احتياطي يدوي (${includeBinary ? 'export + binary' : 'export'}${cloudCfg.telegramEnabled ? ' + Telegram' : ''}) لجهاز ${router?.name ?? activeRouterId}`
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
            سجل النسخ الاحتياطي (<code className="font-mono-num">.rsc / .backup / .enc</code>) والرفع السحابي المشفّر إلى تيليجرام و Google Drive وسجل الأوامر والتدقيق.
          </p>
        </div>

        {canExportBackups && mikrotikDevices.length > 0 && (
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

      {/* Automated Encrypted Cloud Backup Card */}
      {canExportBackups && (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <CloudUpload className="w-4 h-4 text-cyan-500" />
              <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                النسخ الاحتياطي السحابي المشفّر (Telegram Bot &amp; Google Drive)
              </h3>
            </div>
            <button
              type="button"
              onClick={handleDownloadEncryptedManifest}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5 text-emerald-500" />
              تصدير نسخة مشفّرة (.rsc.enc)
            </button>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-4 gap-3 text-xs">
            <label className="flex items-center gap-2 rounded-lg border border-slate-200 dark:border-slate-800 px-3 py-2 cursor-pointer">
              <input
                type="checkbox"
                checked={cloudCfg.telegramEnabled}
                onChange={(e) => setCloudCfg((c) => ({ ...c, telegramEnabled: e.target.checked }))}
              />
              <span>إرسال تلقائي لـ Telegram Bot</span>
            </label>
            <label className="flex items-center gap-2 rounded-lg border border-slate-200 dark:border-slate-800 px-3 py-2 cursor-pointer">
              <input
                type="checkbox"
                checked={cloudCfg.encryptArchive}
                onChange={(e) => setCloudCfg((c) => ({ ...c, encryptArchive: e.target.checked }))}
              />
              <Lock className="w-3.5 h-3.5 text-emerald-500" />
              <span>تشفير الملف قبل الرفع (Fernet/AES)</span>
            </label>
            <input
              type="url"
              dir="ltr"
              placeholder="Google Drive / Webhook URL (اختياري)"
              value={cloudCfg.driveWebhookUrl}
              onChange={(e) => setCloudCfg((c) => ({ ...c, driveWebhookUrl: e.target.value }))}
              className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs font-mono-num"
            />
            <div className="flex items-center gap-2">
              <input
                type="number"
                min={1}
                max={30}
                value={cloudCfg.intervalDays}
                onChange={(e) => setCloudCfg((c) => ({ ...c, intervalDays: Number(e.target.value) || 7 }))}
                className="w-20 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2.5 py-2 text-xs font-mono-num"
              />
              <span className="text-slate-500 shrink-0">أيام</span>
              <button
                type="button"
                onClick={handleSaveCloudCfg}
                className="flex-1 px-3 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-semibold cursor-pointer"
              >
                حفظ
              </button>
            </div>
          </div>
          <p className="text-[11px] text-slate-500 dark:text-slate-400">
            يقوم الوكيل (Python Agent) تلقائياً بتشفير ملفات <code className="font-mono-num">.rsc</code> بمفتاح Fernet وإرسالها كمستند مشفّر إلى بوت تيليجرام الخاص بك أو Google Drive webhook حسب الجدول.
          </p>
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
                              : 'قيد الانتظار'}
                      </span>
                    </td>
                    <td className="py-3 px-3 text-slate-600 dark:text-slate-300">
                      {c.result || 'بانتظار التنفيذ...'}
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
