import React, { useEffect, useState } from 'react';
import { Check, Loader2, Package, Plus, Save, Trash2 } from 'lucide-react';
import { useNetWatch } from '../context/NetWatchContext';
import { sanitizePortalUrl } from '../lib/customerPortal';
import type { PortalConfig, PortalPackageOption } from '../types/netwatch';

export const PortalSettingsSection: React.FC = () => {
  const {
    mode,
    isAdmin,
    userPermissions,
    portalConfig,
    portalPackages,
    savePortalConfig,
    savePortalPackages,
  } = useNetWatch();

  const canEdit = isAdmin && userPermissions.canEditSettings;

  const [cfg, setCfg] = useState<PortalConfig>(portalConfig);
  const [savingCfg, setSavingCfg] = useState(false);

  const [pkgList, setPkgList] = useState<PortalPackageOption[]>(portalPackages);
  const [savingPkgs, setSavingPkgs] = useState(false);
  const [newPkgName, setNewPkgName] = useState('');
  const [newPkgDisplay, setNewPkgDisplay] = useState('');
  const [newPkgPrice, setNewPkgPrice] = useState('');
  const [newPkgSpeed, setNewPkgSpeed] = useState('');
  const [newPkgQuota, setNewPkgQuota] = useState('');
  const [newPkgValidity, setNewPkgValidity] = useState('30 يوم');

  const [toast, setToast] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  useEffect(() => {
    setCfg(portalConfig);
  }, [portalConfig]);

  useEffect(() => {
    setPkgList(portalPackages);
  }, [portalPackages]);

  const showToast = (kind: 'ok' | 'err', text: string) => {
    setToast({ kind, text });
    window.setTimeout(() => setToast(null), 5000);
  };

  const handleSaveConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canEdit) return;
    setSavingCfg(true);
    try {
      const res = await savePortalConfig({
        ...cfg,
        customerPortalUrl: sanitizePortalUrl(cfg.customerPortalUrl),
        usermanUrl: sanitizePortalUrl(cfg.usermanUrl),
      });
      if (mode !== 'demo' && !res.cloudSynced && res.cloudError) {
        showToast('err', `تم الحفظ محلياً لكن تعذر الرفع إلى Firebase: ${res.cloudError}`);
      } else {
        showToast('ok', 'تم حفظ إعدادات بوابة العملاء والدفع بنجاح.');
      }
    } finally {
      setSavingCfg(false);
    }
  };

  const handleAddPackage = () => {
    const profileName = newPkgName.trim();
    if (!profileName) {
      showToast('err', 'أدخل اسم البروفايل كما هو في اليوزر مانجر (مثال: 20M-200GB).');
      return;
    }
    const nextPkg: PortalPackageOption = {
      id: `pkg_${Date.now().toString(36)}`,
      profileName,
      displayName: newPkgDisplay.trim() || profileName,
      priceEgp: Math.max(0, Number(newPkgPrice) || 0),
      speedLabel: newPkgSpeed.trim() || 'غير محدد',
      quotaLabel: newPkgQuota.trim() || 'مفتوح',
      validityLabel: newPkgValidity.trim() || '30 يوم',
      enabled: true,
      sortOrder: pkgList.length + 1,
    };
    setPkgList((prev) => [...prev, nextPkg]);
    setNewPkgName('');
    setNewPkgDisplay('');
    setNewPkgPrice('');
    setNewPkgSpeed('');
    setNewPkgQuota('');
    setNewPkgValidity('30 يوم');
  };

  const handleSavePackages = async () => {
    if (!canEdit) return;
    setSavingPkgs(true);
    try {
      const res = await savePortalPackages(pkgList);
      if (mode !== 'demo' && !res.cloudSynced && res.cloudError) {
        showToast('err', `تعذر رفع كتالوج الباقات: ${res.cloudError}`);
      } else {
        showToast('ok', `تم حفظ ونشر ${pkgList.length} باقة في بوابة العملاء بنجاح.`);
      }
    } finally {
      setSavingPkgs(false);
    }
  };

  return (
    <div className="space-y-6">
      {toast && (
        <div
          role="status"
          className={`rounded-xl border px-4 py-3 text-xs sm:text-sm flex items-center gap-2 ${
            toast.kind === 'ok'
              ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-800 dark:text-emerald-200'
              : 'border-rose-500/30 bg-rose-500/10 text-rose-800 dark:text-rose-200'
          }`}
        >
          <Check className="w-4 h-4 shrink-0" />
          <span>{toast.text}</span>
        </div>
      )}

      {/* Portal Identity, Payment & Default Password Settings */}
      <form
        onSubmit={handleSaveConfig}
        className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 sm:p-6 space-y-5"
      >
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 dark:border-slate-800 pb-4">
          <div>
            <h3 className="text-base font-bold text-slate-900 dark:text-white">
              إعدادات بوابة العملاء وطرق الدفع
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              تظهر بيانات الشبكة وأرقام الدفع هذه مباشرة في داشبورد المشترك عند طلب تجديد الباقة.
            </p>
          </div>
          <button
            type="submit"
            disabled={!canEdit || savingCfg}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-sky-600 hover:bg-sky-700 disabled:opacity-60 text-white text-xs font-semibold cursor-pointer"
          >
            {savingCfg ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
            حفظ إعدادات البوابة
          </button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          <div className="space-y-1">
            <label htmlFor="pset-wisp" className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
              اسم الشبكة
            </label>
            <input
              id="pset-wisp"
              type="text"
              disabled={!canEdit}
              value={cfg.wispName}
              onChange={(e) => setCfg({ ...cfg, wispName: e.target.value })}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
            />
          </div>

          <div className="space-y-1">
            <label htmlFor="pset-phone" className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
              رقم الدعم الفني / واتساب
            </label>
            <input
              id="pset-phone"
              type="text"
              dir="ltr"
              disabled={!canEdit}
              value={cfg.supportPhone}
              onChange={(e) => setCfg({ ...cfg, supportPhone: e.target.value })}
              placeholder="01000000000"
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono-num text-left"
            />
          </div>

          <div className="space-y-1">
            <label htmlFor="pset-vfcash" className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
              رقم فودافون كاش
            </label>
            <input
              id="pset-vfcash"
              type="text"
              dir="ltr"
              disabled={!canEdit}
              value={cfg.vodafoneCashNumber || ''}
              onChange={(e) => setCfg({ ...cfg, vodafoneCashNumber: e.target.value })}
              placeholder="010XXXXXXXX"
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono-num text-left"
            />
          </div>

          <div className="space-y-1">
            <label htmlFor="pset-instapay" className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
              حساب إنستاباي (InstaPay)
            </label>
            <input
              id="pset-instapay"
              type="text"
              dir="ltr"
              disabled={!canEdit}
              value={cfg.instapayHandle || ''}
              onChange={(e) => setCfg({ ...cfg, instapayHandle: e.target.value })}
              placeholder="name@instapay"
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono-num text-left"
            />
          </div>

          <div className="space-y-1">
            <label htmlFor="pset-portal-url" className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
              رابط صفحة الاستهلاك (/user)
            </label>
            <input
              id="pset-portal-url"
              type="url"
              dir="ltr"
              disabled={!canEdit}
              value={cfg.customerPortalUrl}
              onChange={(e) => setCfg({ ...cfg, customerPortalUrl: e.target.value })}
              placeholder="http://10.10.10.1/user"
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono-num text-left"
            />
          </div>

          <div className="grid grid-cols-2 gap-2.5">
            <div className="space-y-1">
              <label htmlFor="pset-pass-mode" className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                كلمة المرور الافتراضية
              </label>
              <select
                id="pset-pass-mode"
                disabled={!canEdit}
                value={cfg.defaultPasswordMode}
                onChange={(e) =>
                  setCfg({
                    ...cfg,
                    defaultPasswordMode: e.target.value as PortalConfig['defaultPasswordMode'],
                  })
                }
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-2 text-xs"
              >
                <option value="fixed">رمز موحّد</option>
                <option value="username">نفس اليوزر</option>
                <option value="custom">مخصّص لكل عميل</option>
              </select>
            </div>
            <div className="space-y-1">
              <label htmlFor="pset-fixed-pass" className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                الرمز الموحّد
              </label>
              <input
                id="pset-fixed-pass"
                type="text"
                dir="ltr"
                disabled={!canEdit}
                value={cfg.defaultFixedPassword}
                onChange={(e) => setCfg({ ...cfg, defaultFixedPassword: e.target.value })}
                placeholder="0000"
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono-num text-center"
              />
            </div>
          </div>
        </div>
      </form>

      {/* Package Catalog Manager */}
      <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 sm:p-6 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 dark:border-slate-800 pb-4">
          <div>
            <h3 className="text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
              <Package className="w-4 h-4 text-sky-600 dark:text-sky-400" />
              كتالوج الباقات المتاحة ({pkgList.length})
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              تُستخدم هذه الباقات في بوابة المشترك وعند تنفيذ تجديد أو تغيير الباقة من صفحة بوابة العملاء.
            </p>
          </div>
          <button
            type="button"
            disabled={!canEdit || savingPkgs}
            onClick={handleSavePackages}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white text-xs font-semibold cursor-pointer"
          >
            {savingPkgs ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
            حفظ ونشر الباقات
          </button>
        </div>

        {/* Add package row */}
        {canEdit && (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-7 gap-2.5 items-end">
            <div>
              <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-400 mb-1">
                اسم البروفايل (UserMan)
              </label>
              <input
                type="text"
                dir="ltr"
                value={newPkgName}
                onChange={(e) => setNewPkgName(e.target.value)}
                placeholder="20M-200GB"
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-2 text-xs font-mono-num text-left"
              />
            </div>
            <div>
              <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-400 mb-1">
                الاسم للعميل
              </label>
              <input
                type="text"
                value={newPkgDisplay}
                onChange={(e) => setNewPkgDisplay(e.target.value)}
                placeholder="باقة 20 ميجا"
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-2 text-xs"
              />
            </div>
            <div>
              <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-400 mb-1">
                السعر (ج.م)
              </label>
              <input
                type="number"
                dir="ltr"
                value={newPkgPrice}
                onChange={(e) => setNewPkgPrice(e.target.value)}
                placeholder="220"
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-2 text-xs font-mono-num text-left"
              />
            </div>
            <div>
              <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-400 mb-1">
                السرعة
              </label>
              <input
                type="text"
                value={newPkgSpeed}
                onChange={(e) => setNewPkgSpeed(e.target.value)}
                placeholder="20 Mbps"
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-2 text-xs"
              />
            </div>
            <div>
              <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-400 mb-1">
                السعة
              </label>
              <input
                type="text"
                value={newPkgQuota}
                onChange={(e) => setNewPkgQuota(e.target.value)}
                placeholder="200 GB"
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-2 text-xs"
              />
            </div>
            <div>
              <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-400 mb-1">
                المدة
              </label>
              <input
                type="text"
                value={newPkgValidity}
                onChange={(e) => setNewPkgValidity(e.target.value)}
                placeholder="30 يوم"
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-2 text-xs"
              />
            </div>
            <button
              type="button"
              onClick={handleAddPackage}
              className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-slate-900 dark:bg-sky-600 hover:bg-slate-800 dark:hover:bg-sky-700 text-white text-xs font-semibold cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              إضافة باقة
            </button>
          </div>
        )}

        {pkgList.length === 0 ? (
          <div className="rounded-lg border border-dashed border-slate-300 dark:border-slate-700 p-6 text-center text-xs text-slate-500 dark:text-slate-400">
            لا توجد باقات مضافة في الكتالوج بعد. أضف باقاتك هنا لتظهر للعملاء وللإدارة عند التجديد.
          </div>
        ) : (
          <div className="divide-y divide-slate-200 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
            {pkgList.map((pkg) => (
              <div
                key={pkg.id}
                className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-xs"
              >
                <div className="min-w-0 space-y-0.5">
                  <div className="font-bold text-slate-900 dark:text-white flex items-center gap-2">
                    <span>{pkg.displayName}</span>
                    <span className="text-slate-400" aria-hidden="true">·</span>
                    <span dir="ltr" className="font-mono-num text-sky-600 dark:text-sky-400">
                      {pkg.profileName}
                    </span>
                  </div>
                  <div className="text-slate-500 dark:text-slate-400 flex flex-wrap items-center gap-x-2">
                    <span className="font-mono-num font-semibold text-emerald-600 dark:text-emerald-400">
                      {pkg.priceEgp} ج.م
                    </span>
                    <span aria-hidden="true">·</span>
                    <span>{pkg.speedLabel}</span>
                    <span aria-hidden="true">·</span>
                    <span>{pkg.quotaLabel}</span>
                    <span aria-hidden="true">·</span>
                    <span>{pkg.validityLabel}</span>
                  </div>
                </div>
                {canEdit && (
                  <div className="flex items-center gap-2">
                    <label className="inline-flex items-center gap-1.5 text-slate-600 dark:text-slate-300 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={pkg.enabled}
                        onChange={(e) =>
                          setPkgList((prev) =>
                            prev.map((item) =>
                              item.id === pkg.id ? { ...item, enabled: e.target.checked } : item
                            )
                          )
                        }
                      />
                      ظاهرة للعميل
                    </label>
                    <button
                      type="button"
                      onClick={() => setPkgList((prev) => prev.filter((item) => item.id !== pkg.id))}
                      className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 dark:hover:text-rose-400 cursor-pointer"
                      aria-label={`حذف باقة ${pkg.displayName}`}
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
};
