import React, { useState } from 'react';
import { ShieldAlert, X } from 'lucide-react';
import {
  DEVICE_ROLE_LABELS,
  DEVICE_TYPE_LABELS,
  POLL_MODE_LABELS,
  type Device,
  type DeviceRole,
  type DeviceType,
  type PollMode,
} from '../types/netwatch';
import { validateDeviceInput, type DeviceFormInput } from '../utils/metrics';

interface Props {
  initial?: Device | null;
  devices: Device[];
  sites: string[];
  onClose: () => void;
  onSave: (input: DeviceFormInput, existingId?: string) => Promise<void | string>;
}

export const DeviceFormModal: React.FC<Props> = ({
  initial,
  devices,
  sites,
  onClose,
  onSave,
}) => {
  const [name, setName] = useState(initial?.name ?? '');
  const [ip, setIp] = useState(initial?.ip ?? '');
  const [type, setType] = useState<DeviceType>(initial?.type ?? 'mikrotik');
  const [role, setRole] = useState<DeviceRole>(initial?.role ?? 'ap');
  const [site, setSite] = useState(initial?.site ?? (sites[0] ?? 'المركز الرئيسي'));
  const [parentId, setParentId] = useState(initial?.parentId ?? '');
  const [pollMode, setPollMode] = useState<PollMode>(initial?.pollMode ?? 'api');
  const [enabled, setEnabled] = useState(initial?.enabled ?? true);
  const [maintenanceMode, setMaintenanceMode] = useState(initial?.maintenanceMode ?? false);
  const [notes, setNotes] = useState(initial?.notes ?? '');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const payload: DeviceFormInput = {
      name,
      ip,
      type,
      role,
      site,
      parentId: parentId || null,
      pollMode,
      enabled,
      maintenanceMode,
      notes,
    };
    const validationError = validateDeviceInput(payload);
    if (validationError) {
      setError(validationError);
      return;
    }
    setError(null);
    setSaving(true);
    try {
      await onSave(payload, initial?.id);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'فشل حفظ بيانات الجهاز.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 overflow-y-auto"
      role="dialog"
      aria-modal="true"
      aria-labelledby="device-modal-title"
      dir="rtl"
    >
      <div className="w-full max-w-xl rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-5 my-8">
        <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-4">
          <h2 id="device-modal-title" className="text-lg font-bold text-slate-900 dark:text-white">
            {initial ? 'تعديل بيانات الجهاز' : 'إضافة جهاز جديد'}
          </h2>
          <button
            type="button"
            aria-label="إغلاق النموذج"
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="rounded-lg border border-sky-200 dark:border-sky-900/70 bg-sky-50 dark:bg-sky-950/40 px-4 py-3 flex items-start gap-2.5 text-xs text-sky-900 dark:text-sky-200">
          <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5 text-sky-600 dark:text-sky-400" />
          <span>
            هذا النموذج يحفظ البيانات التعريفية فقط في Firestore. يتم إدخال كلمات مرور MikroTik ومفاتيح SNMP حصرياً في واجهة الوكيل المحلي المشفرة على جهاز الحاسوب.
          </span>
        </div>

        {error && (
          <div role="alert" className="rounded-lg border border-rose-200 dark:border-rose-900 bg-rose-50 dark:bg-rose-950/50 px-3.5 py-2.5 text-xs text-rose-700 dark:text-rose-200">
            {error}
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <label htmlFor="dev-name" className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                اسم الجهاز
              </label>
              <input
                id="dev-name"
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="RB4011-Tower-West"
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-sky-500"
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="dev-ip" className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                عنوان IP
              </label>
              <input
                id="dev-ip"
                type="text"
                dir="ltr"
                value={ip}
                onChange={(e) => setIp(e.target.value)}
                placeholder="10.10.40.1"
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono-num text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-sky-500"
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="dev-type" className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                نوع الجهاز / الشركة
              </label>
              <select
                id="dev-type"
                value={type}
                onChange={(e) => setType(e.target.value as DeviceType)}
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-sky-500"
              >
                {(Object.keys(DEVICE_TYPE_LABELS) as DeviceType[]).map((k) => (
                  <option key={k} value={k}>
                    {DEVICE_TYPE_LABELS[k]}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="dev-role" className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                الدور في الشبكة
              </label>
              <select
                id="dev-role"
                value={role}
                onChange={(e) => setRole(e.target.value as DeviceRole)}
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-sky-500"
              >
                {(Object.keys(DEVICE_ROLE_LABELS) as DeviceRole[]).map((k) => (
                  <option key={k} value={k}>
                    {DEVICE_ROLE_LABELS[k]}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="dev-site" className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                الموقع / البرج
              </label>
              <input
                id="dev-site"
                type="text"
                list="netwatch-sites"
                value={site}
                onChange={(e) => setSite(e.target.value)}
                placeholder="برج الشمال"
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-sky-500"
              />
              <datalist id="netwatch-sites">
                {sites.map((s) => (
                  <option key={s} value={s} />
                ))}
              </datalist>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="dev-poll" className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                بروتوكول الفحص
              </label>
              <select
                id="dev-poll"
                value={pollMode}
                onChange={(e) => setPollMode(e.target.value as PollMode)}
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-sky-500"
              >
                {(Object.keys(POLL_MODE_LABELS) as PollMode[]).map((k) => (
                  <option key={k} value={k}>
                    {POLL_MODE_LABELS[k]}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="space-y-1.5">
            <label htmlFor="dev-parent" className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
              الجهاز الأب في خريطة الشبكة (اختياري)
            </label>
            <select
              id="dev-parent"
              value={parentId}
              onChange={(e) => setParentId(e.target.value)}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-sky-500"
            >
              <option value="">بدون (جهاز جذري)</option>
              {devices
                .filter((d) => d.id !== initial?.id)
                .map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name} — {d.site} ({d.ip})
                  </option>
                ))}
            </select>
          </div>

          <div className="space-y-1.5">
            <label htmlFor="dev-notes" className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
              ملاحظات تشغيلية (اختياري)
            </label>
            <textarea
              id="dev-notes"
              rows={2}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="مثال: قطاع موجه نحو الحي الشرقي — تردد 5500MHz"
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-sky-500"
            />
          </div>

          <div className="flex flex-wrap items-center gap-6 pt-1">
            <label className="inline-flex items-center gap-2 text-sm text-slate-700 dark:text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={enabled}
                onChange={(e) => setEnabled(e.target.checked)}
                className="rounded border-slate-300 text-sky-600 focus:ring-sky-500"
              />
              تفعيل المراقبة
            </label>
            <label className="inline-flex items-center gap-2 text-sm text-slate-700 dark:text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={maintenanceMode}
                onChange={(e) => setMaintenanceMode(e.target.checked)}
                className="rounded border-slate-300 text-amber-600 focus:ring-amber-500"
              />
              وضع الصيانة (كتم التنبيهات)
            </label>
          </div>

          <div className="flex items-center justify-end gap-3 pt-4 border-t border-slate-100 dark:border-slate-800">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-lg border border-slate-300 dark:border-slate-700 text-sm font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
            >
              إلغاء
            </button>
            <button
              type="submit"
              disabled={saving}
              className="px-5 py-2 rounded-lg bg-sky-600 hover:bg-sky-700 disabled:opacity-60 text-white text-sm font-semibold transition-colors cursor-pointer"
            >
              {saving ? 'جاري الحفظ...' : initial ? 'حفظ التعديلات' : 'إضافة الجهاز'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
