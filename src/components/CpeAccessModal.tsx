import React, { useEffect, useState } from 'react';
import {
  CheckCircle2,
  ExternalLink,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  RefreshCw,
  Router,
  Save,
  ShieldCheck,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import {
  isNativeAndroidNetworkAvailable,
  nativeInspectCpeWifi,
  nativeProbeDevice,
  nativeUpdateCpeWifi,
  type CpeWifiInfo,
  type NativeDeviceProbe,
} from '../lib/nativeBridge';
import { formatConnectionError } from '../lib/apiBase';
import { DEVICE_TYPE_LABELS, type DeviceType } from '../types/netwatch';

interface Props {
  open: boolean;
  ip: string;
  label?: string;
  hintVendor?: DeviceType;
  onClose: () => void;
}

export const CpeAccessModal: React.FC<Props> = ({
  open,
  ip,
  label,
  hintVendor,
  onClose,
}) => {
  const nativeReady = isNativeAndroidNetworkAvailable();

  const [probing, setProbing] = useState(false);
  const [probe, setProbe] = useState<NativeDeviceProbe | null>(null);
  const [probeError, setProbeError] = useState<string | null>(null);

  // Credentials (strictly in-memory only — never saved to Firestore)
  const [vendorOverride, setVendorOverride] = useState<DeviceType>(hintVendor || 'other');
  const [username, setUsername] = useState('admin');
  const [password, setPassword] = useState('admin');
  const [showPass, setShowPass] = useState(false);
  const [customPort, setCustomPort] = useState('');

  // Wi-Fi Read / Edit State
  const [inspecting, setInspecting] = useState(false);
  const [wifiInfo, setWifiInfo] = useState<CpeWifiInfo | null>(null);
  const [wifiError, setWifiError] = useState<string | null>(null);

  const [editSsid, setEditSsid] = useState('');
  const [editWifiPass, setEditWifiPass] = useState('');
  const [showWifiPass, setShowWifiPass] = useState(true);
  const [savingWifi, setSavingWifi] = useState(false);
  const [saveSuccess, setSaveSuccess] = useState<string | null>(null);

  const runProbe = async (targetIp: string) => {
    setProbing(true);
    setProbeError(null);
    setWifiInfo(null);
    setWifiError(null);
    setSaveSuccess(null);
    try {
      if (nativeReady) {
        const res = await nativeProbeDevice(targetIp, 1200);
        setProbe(res);
        if (res.vendor && res.vendor !== 'other') {
          setVendorOverride(res.vendor);
        } else if (hintVendor) {
          setVendorOverride(hintVendor);
        }
        if (res.webPort) setCustomPort(String(res.webPort));
      } else {
        const resp = await fetch('/api/network/probe', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Requested-With': 'NetWatch',
          },
          body: JSON.stringify({ host: targetIp }),
        });
        const data = await resp.json();
        if (!resp.ok) {
          throw new Error(data.error || 'تعذر فحص الأكسيس من المتصفح السحابي.');
        }
        const p = data.probe as NativeDeviceProbe;
        setProbe(p);
        if (p?.vendor && p.vendor !== 'other') {
          setVendorOverride(p.vendor);
        } else if (hintVendor) {
          setVendorOverride(hintVendor);
        }
        if (p?.webPort) setCustomPort(String(p.webPort));
      }
    } catch (err) {
      setProbe(null);
      setProbeError(formatConnectionError(err));
    } finally {
      setProbing(false);
    }
  };

  useEffect(() => {
    if (!open || !ip) return;
    setVendorOverride(hintVendor || 'other');
    setCustomPort('');
    setWifiInfo(null);
    setWifiError(null);
    setSaveSuccess(null);
    runProbe(ip);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, ip]);

  if (!open) return null;

  const detectedWebPort = Number(customPort) || probe?.webPort || (probe?.openPorts?.includes(8080) ? 8080 : probe?.openPorts?.includes(8081) ? 8081 : probe?.openPorts?.includes(443) && !probe?.openPorts?.includes(80) ? 443 : 80);
  const detectedHttps = probe?.webHttps ?? (detectedWebPort === 443 || detectedWebPort === 8443);
  const portalUrl = `${detectedHttps ? 'https' : 'http'}://${ip}${detectedWebPort !== (detectedHttps ? 443 : 80) ? `:${detectedWebPort}` : ''}/`;

  const handleInspectWifi = async (e: React.FormEvent) => {
    e.preventDefault();
    setInspecting(true);
    setWifiError(null);
    setSaveSuccess(null);
    try {
      if (!nativeReady) {
        throw new Error(
          'قراءة وتعديل اسم الواي فاي وكلمة السر مباشرة للأكسيسات الداخلية (192.168.x.x / 10.x.x.x) تعمل مباشرة من تطبيق الأندرويد APK على هاتفك.'
        );
      }
      const info = await nativeInspectCpeWifi({
        ip,
        vendor: vendorOverride,
        username: username.trim(),
        password,
        webPort: detectedWebPort,
        webHttps: detectedHttps,
        apiPort: probe?.openPorts?.includes(8728) ? 8728 : undefined,
      });
      setWifiInfo(info);
      setEditSsid(info.ssid !== 'يتطلب فتح واجهة المتصفح' && info.ssid !== '—' ? info.ssid : '');
      setEditWifiPass(info.wifiPassword || '');
    } catch (err) {
      setWifiError(err instanceof Error ? err.message : 'تعذر قراءة بيانات الواي فاي من الأكسيس.');
    } finally {
      setInspecting(false);
    }
  };

  const handleSaveWifi = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!wifiInfo) return;
    setSavingWifi(true);
    setWifiError(null);
    setSaveSuccess(null);
    try {
      const msg = await nativeUpdateCpeWifi({
        ip,
        vendor: wifiInfo.vendor,
        username: username.trim(),
        password,
        newSsid: editSsid.trim(),
        newWifiPassword: editWifiPass.trim(),
        webPort: detectedWebPort,
        webHttps: detectedHttps,
        apiPort: probe?.openPorts?.includes(8728) ? 8728 : undefined,
        internalMeta: wifiInfo.internalMeta,
      });
      setSaveSuccess(msg);
      setWifiInfo((prev) =>
        prev ? { ...prev, ssid: editSsid.trim(), wifiPassword: editWifiPass.trim() || prev.wifiPassword } : prev
      );
    } catch (err) {
      setWifiError(err instanceof Error ? err.message : 'تعذر حفظ إعدادات الواي فاي.');
    } finally {
      setSavingWifi(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-slate-950/65"
      role="dialog"
      aria-modal="true"
      aria-label={`إدارة الأكسيس ${ip}`}
      dir="rtl"
    >
      <div className="w-full max-w-xl max-h-[92vh] flex flex-col rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="flex items-start justify-between gap-3 px-5 py-4 border-b border-slate-200 dark:border-slate-800">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-xl bg-sky-500/15 text-sky-600 dark:text-sky-400 flex items-center justify-center shrink-0">
              <Router className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h3 className="text-base font-bold text-slate-900 dark:text-white truncate">
                إدارة الأكسيس (CPE Access)
              </h3>
              <div className="text-xs text-slate-500 dark:text-slate-400 flex flex-wrap items-center gap-2 mt-0.5">
                {label && <span className="font-semibold text-slate-700 dark:text-slate-200">{label}</span>}
                <span className="font-mono-num" dir="ltr">{ip}</span>
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="إغلاق نافذة الأكسيس"
            className="p-1.5 rounded-lg text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="p-5 space-y-4 overflow-y-auto">
          {/* Live Status Card */}
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                {probing ? (
                  <Loader2 className="w-4 h-4 text-sky-500 animate-spin" />
                ) : probe?.reachable ? (
                  <Wifi className="w-4 h-4 text-emerald-500" />
                ) : (
                  <WifiOff className="w-4 h-4 text-rose-500" />
                )}
                <span className="text-sm font-bold text-slate-900 dark:text-white">
                  {probing
                    ? 'جاري فحص حالة الأكسيس والمنافذ...'
                    : probe?.reachable
                      ? 'الأكسيس شغّال ومتصل الآن'
                      : 'تعذر الوصول المباشر للأكسيس'}
                </span>
              </div>
              <button
                type="button"
                disabled={probing}
                onClick={() => runProbe(ip)}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${probing ? 'animate-spin' : ''}`} />
                إعادة فحص
              </button>
            </div>

            {probe && (
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-xs">
                <div className="rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-2.5">
                  <div className="text-slate-500">نوع الجهاز</div>
                  <div className="font-bold text-slate-900 dark:text-white mt-0.5">
                    {DEVICE_TYPE_LABELS[probe.vendor] || 'جهاز شبكة'}
                  </div>
                </div>
                <div className="rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-2.5">
                  <div className="text-slate-500">زمن الاستجابة</div>
                  <div className="font-mono-num font-bold text-emerald-600 dark:text-emerald-400 mt-0.5" dir="ltr">
                    {probe.reachable ? `${probe.latencyMs} ms` : '—'}
                  </div>
                </div>
                <div className="col-span-2 sm:col-span-1 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-2.5">
                  <div className="text-slate-500">المنافذ المفتوحة</div>
                  <div className="font-mono-num text-slate-700 dark:text-slate-300 mt-0.5 truncate" dir="ltr">
                    {probe.openPorts.length > 0 ? probe.openPorts.join(', ') : 'Ping فقط'}
                  </div>
                </div>
              </div>
            )}

            {probe?.title && (
              <div className="text-xs text-slate-600 dark:text-slate-300">
                اسم صفحة الأكسيس: <strong className="font-mono-num" dir="ltr">{probe.title}</strong>
              </div>
            )}

            {probeError && (
              <div className="text-xs text-amber-700 dark:text-amber-300 bg-amber-500/10 border border-amber-500/30 rounded-lg px-3 py-2">
                {probeError}
              </div>
            )}

            {/* Direct 1-tap Portal Button */}
            <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-slate-200 dark:border-slate-800">
              <span className="text-xs text-slate-500 font-mono-num truncate" dir="ltr">
                {portalUrl}
              </span>
              <a
                href={portalUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-700 text-white text-xs font-semibold"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                فتح صفحة الراوتر المباشرة
              </a>
            </div>
          </div>

          {/* Direct Wi-Fi Credentials Reader / Editor */}
          <form onSubmit={handleInspectWifi} className="rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="text-xs font-bold text-slate-900 dark:text-white flex items-center gap-1.5">
                <KeyRound className="w-4 h-4 text-sky-500" />
                الدخول للأكسيس لقراءة وتعديل اسم وباسورد الواي فاي
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label htmlFor="cpe-vendor" className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">
                  نوع نظام الأكسيس
                </label>
                <select
                  id="cpe-vendor"
                  value={vendorOverride}
                  onChange={(e) => setVendorOverride(e.target.value as DeviceType)}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs"
                >
                  {(Object.keys(DEVICE_TYPE_LABELS) as DeviceType[]).map((t) => (
                    <option key={t} value={t}>
                      {DEVICE_TYPE_LABELS[t]}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor="cpe-port" className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">
                  منفذ الإدارة (Port)
                </label>
                <input
                  id="cpe-port"
                  type="number"
                  dir="ltr"
                  value={customPort}
                  onChange={(e) => setCustomPort(e.target.value)}
                  placeholder={String(detectedWebPort)}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs font-mono-num text-left"
                />
              </div>
              <div>
                <label htmlFor="cpe-user" className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">
                  اسم مستخدم الأكسيس
                </label>
                <input
                  id="cpe-user"
                  dir="ltr"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs font-mono-num text-left"
                />
              </div>
              <div>
                <label htmlFor="cpe-pass" className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">
                  كلمة مرور الأكسيس
                </label>
                <div className="relative">
                  <input
                    id="cpe-pass"
                    type={showPass ? 'text' : 'password'}
                    dir="ltr"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 pl-9 text-xs font-mono-num text-left"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPass((v) => !v)}
                    aria-label={showPass ? 'إخفاء كلمة المرور' : 'إظهار كلمة المرور'}
                    className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400 cursor-pointer"
                  >
                    {showPass ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                  </button>
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              <span className="text-[11px] text-slate-500 flex items-center gap-1">
                <ShieldCheck className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
                بيانات الأكسيس مؤقتة بالذاكرة فقط ولا تُحفظ بالسحابة.
              </span>
              <button
                type="submit"
                disabled={inspecting}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white text-xs font-semibold cursor-pointer"
              >
                {inspecting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Wifi className="w-3.5 h-3.5" />}
                {inspecting ? 'جاري قراءة الأكسيس...' : 'قراءة اسم وباسورد الواي فاي'}
              </button>
            </div>
          </form>

          {wifiError && (
            <div role="alert" className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-700 dark:text-rose-300">
              {wifiError}
            </div>
          )}

          {saveSuccess && (
            <div role="status" className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-2.5 text-xs text-emerald-700 dark:text-emerald-300 flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              <span>{saveSuccess}</span>
            </div>
          )}

          {/* Read / Edit Wi-Fi Result */}
          {wifiInfo && (
            <form
              onSubmit={handleSaveWifi}
              className="rounded-xl border border-sky-500/30 bg-sky-500/5 p-4 space-y-3"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="text-xs font-bold text-slate-900 dark:text-white">
                    {wifiInfo.deviceName} · {wifiInfo.model}
                  </div>
                  {wifiInfo.note && (
                    <p className="text-[11px] text-slate-600 dark:text-slate-300 mt-0.5">{wifiInfo.note}</p>
                  )}
                </div>
                {wifiInfo.signalDbm && (
                  <span className="font-mono-num text-xs font-bold text-emerald-600 dark:text-emerald-400" dir="ltr">
                    {wifiInfo.signalDbm}
                  </span>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label htmlFor="cpe-ssid" className="block text-xs font-semibold mb-1">
                    اسم شبكة الواي فاي (SSID)
                  </label>
                  <input
                    id="cpe-ssid"
                    dir="ltr"
                    disabled={!wifiInfo.canEditWifi}
                    value={wifiInfo.canEditWifi ? editSsid : wifiInfo.ssid}
                    onChange={(e) => setEditSsid(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs font-mono-num text-left disabled:opacity-75"
                  />
                </div>
                <div>
                  <label htmlFor="cpe-wpass" className="block text-xs font-semibold mb-1">
                    كلمة سر الواي فاي (Wi-Fi Password)
                  </label>
                  <div className="relative">
                    <input
                      id="cpe-wpass"
                      type={showWifiPass ? 'text' : 'password'}
                      dir="ltr"
                      disabled={!wifiInfo.canEditWifi}
                      value={wifiInfo.canEditWifi ? editWifiPass : wifiInfo.wifiPassword || '—'}
                      onChange={(e) => setEditWifiPass(e.target.value)}
                      className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 pl-9 text-xs font-mono-num text-left disabled:opacity-75"
                    />
                    <button
                      type="button"
                      onClick={() => setShowWifiPass((v) => !v)}
                      aria-label="تبديل إظهار كلمة سر الواي فاي"
                      className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400 cursor-pointer"
                    >
                      {showWifiPass ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                    </button>
                  </div>
                </div>
              </div>

              {wifiInfo.canEditWifi && (
                <div className="flex justify-end">
                  <button
                    type="submit"
                    disabled={savingWifi}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-sky-600 hover:bg-sky-700 disabled:opacity-60 text-white text-xs font-semibold cursor-pointer"
                  >
                    {savingWifi ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
                    {savingWifi ? 'جاري الحفظ...' : 'حفظ تعديلات الواي فاي'}
                  </button>
                </div>
              )}
            </form>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-end px-5 py-3 border-t border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60">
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
