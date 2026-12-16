import React, { useEffect, useState } from 'react';
import { Check, Loader2, Plus, Radar, RefreshCw, Router, ShieldCheck, Wifi, X } from 'lucide-react';
import {
  isNativeAndroidNetworkAvailable,
  nativeGetLocalSubnet,
  nativeScanSubnet,
  type NativeDeviceProbe,
} from '../lib/nativeBridge';
import { formatConnectionError, resolveApiBaseUrl } from '../lib/apiBase';
import { DEVICE_TYPE_LABELS, type Device, type DeviceState, type DeviceType } from '../types/netwatch';

interface Props {
  open: boolean;
  autoStart?: boolean;
  onClose: () => void;
  existingDevices: Device[];
  onImportDevices: (
    items: Array<{
      ip: string;
      name: string;
      type: DeviceType;
      latencyMs: number;
      openPorts: number[];
      title: string;
    }>
  ) => Promise<void>;
  onUpdateStates?: (states: Record<string, DeviceState>) => void;
}

export const NetworkScannerModal: React.FC<Props> = ({
  open,
  autoStart = false,
  onClose,
  existingDevices,
  onImportDevices,
}) => {
  const nativeReady = isNativeAndroidNetworkAvailable();
  const [subnetPrefix, setSubnetPrefix] = useState('192.168.88');
  const [detectedPhoneIp, setDetectedPhoneIp] = useState('');
  const [useLocalBridge, setUseLocalBridge] = useState(false);
  const [localBridgeUrl, setLocalBridgeUrl] = useState('http://127.0.0.1:8787');

  const [scanning, setScanning] = useState(false);
  const [importing, setImporting] = useState(false);
  const [results, setResults] = useState<NativeDeviceProbe[]>([]);
  const [selectedIps, setSelectedIps] = useState<Record<string, boolean>>({});
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [doneMsg, setDoneMsg] = useState<string | null>(null);

  const existingIpSet = new Set(existingDevices.map((d) => d.ip.trim()));

  const runScan = async (targetPrefix: string) => {
    const clean = targetPrefix.trim().replace(/\.$/, '');
    if (!/^\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(clean)) {
      setErrorMsg('أدخل أول 3 أجزاء من الشبكة فقط، مثال: 192.168.88 أو 192.168.1 أو 10.10.0');
      return;
    }

    setScanning(true);
    setErrorMsg(null);
    setDoneMsg(null);
    setResults([]);
    try {
      let found: NativeDeviceProbe[] = [];
      if (nativeReady && !useLocalBridge) {
        const res = await nativeScanSubnet(clean, 1, 254);
        found = res.devices;
      } else {
        const apiBase = resolveApiBaseUrl(useLocalBridge, localBridgeUrl);
        const res = await fetch(`${apiBase}/api/network/scan`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Requested-With': 'NetWatch',
          },
          body: JSON.stringify({ subnetPrefix: clean }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'تعذر مسح الشبكة.');
        found = data.devices || [];
      }

      setResults(found);
      const nextSelected: Record<string, boolean> = {};
      for (const item of found) {
        if (!existingIpSet.has(item.ip)) {
          nextSelected[item.ip] = true;
        }
      }
      setSelectedIps(nextSelected);
      if (found.length === 0) {
        setDoneMsg(`لم يتم العثور على أجهزة تستجيب في النطاق ${clean}.1–254.`);
      } else {
        setDoneMsg(`تم اكتشاف ${found.length} جهاز نشط في النطاق ${clean}.0/24.`);
      }
    } catch (err) {
      setErrorMsg(formatConnectionError(err, { useLocalBridge, localBridgeUrl }));
    } finally {
      setScanning(false);
    }
  };

  useEffect(() => {
    if (!open) return;
    setErrorMsg(null);
    setDoneMsg(null);
    if (nativeReady) {
      nativeGetLocalSubnet()
        .then((info) => {
          if (info.ip) setDetectedPhoneIp(info.ip);
          const detectedPrefix = info.subnetPrefix || subnetPrefix;
          if (info.subnetPrefix) setSubnetPrefix(info.subnetPrefix);
          if (autoStart && detectedPrefix) {
            void runScan(detectedPrefix);
          }
        })
        .catch(() => {
          if (autoStart) void runScan(subnetPrefix);
        });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, nativeReady, autoStart]);

  if (!open) return null;

  const handleScan = async (e: React.FormEvent) => {
    e.preventDefault();
    await runScan(subnetPrefix);
  };

  const toggleSelect = (ip: string) => {
    setSelectedIps((prev) => ({ ...prev, [ip]: !prev[ip] }));
  };

  const selectedList = results.filter((r) => selectedIps[r.ip] && !existingIpSet.has(r.ip));

  const handleImport = async () => {
    if (selectedList.length === 0) return;
    setImporting(true);
    setErrorMsg(null);
    try {
      await onImportDevices(
        selectedList.map((r) => {
          const vendorLabel = DEVICE_TYPE_LABELS[r.vendor] || 'Device';
          const cleanTitle = r.title ? r.title.replace(/\s+/g, ' ').trim().slice(0, 40) : '';
          const lastOctet = r.ip.split('.').pop() || '1';
          return {
            ip: r.ip,
            name: cleanTitle || `${vendorLabel}-${lastOctet}`,
            type: r.vendor,
            latencyMs: r.latencyMs,
            openPorts: r.openPorts,
            title: r.title,
          };
        })
      );
      setDoneMsg(`تمت إضافة ${selectedList.length} جهاز بنجاح إلى لوحة الأجهزة!`);
      setSelectedIps({});
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'تعذر حفظ الأجهزة المكتشفة.');
    } finally {
      setImporting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" dir="rtl">
      <div className="w-full max-w-2xl max-h-[90vh] flex flex-col rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200 dark:border-slate-800">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-sky-500/15 text-sky-600 dark:text-sky-400 flex items-center justify-center">
              <Radar className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-base font-bold text-slate-900 dark:text-white">
                اكتشاف أجهزة الشبكة تلقائياً (LAN Scanner)
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                يكتشف MikroTik و Ubiquiti و DD-WRT و OpenWrt و TP-Link و Cambium و Netis
              </p>
            </div>
          </div>
          <button
            type="button"
            aria-label="إغلاق نافذة المسح"
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="p-5 space-y-4 overflow-y-auto">
          {nativeReady ? (
            <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-2.5 text-xs text-emerald-700 dark:text-emerald-300 flex items-center gap-2">
              <ShieldCheck className="w-4 h-4 shrink-0" />
              <span>
                <strong>المسح المباشر من هاتف الأندرويد مفعّل</strong>
                {detectedPhoneIp ? (
                  <>
                    {' '}— عنوان هاتفك الحالي: <span dir="ltr" className="font-mono-num font-bold">{detectedPhoneIp}</span>
                  </>
                ) : null}
              </span>
            </div>
          ) : (
            <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-800 dark:text-amber-200 space-y-2">
              <div className="flex items-center gap-2">
                <Wifi className="w-4 h-4 shrink-0" />
                <span>
                  المتصفح السحابي لا يرى شبكتك الداخلية مباشرة؛ افتح تطبيق الأندرويد APK على نفس الواي فاي أو فعّل الجسر المحلي على الكمبيوتر.
                </span>
              </div>
              <label className="flex items-center gap-2 cursor-pointer font-semibold">
                <input
                  type="checkbox"
                  checked={useLocalBridge}
                  onChange={(e) => setUseLocalBridge(e.target.checked)}
                />
                استخدام الجسر المحلي (Local Bridge)
              </label>
              {useLocalBridge && (
                <input
                  type="url"
                  dir="ltr"
                  value={localBridgeUrl}
                  onChange={(e) => setLocalBridgeUrl(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-1.5 text-xs font-mono-num text-left"
                />
              )}
            </div>
          )}

          {/* Quick Subnet Presets */}
          <div className="space-y-1.5">
            <div className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
              نطاقات شائعة (اضغط للاختيار السريع):
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {Array.from(
                new Set([
                  ...(detectedPhoneIp ? [detectedPhoneIp.split('.').slice(0, 3).join('.')] : []),
                  '192.168.1',
                  '192.168.0',
                  '192.168.88',
                  '10.0.0',
                  '172.16.100',
                ])
              ).map((preset) => {
                const active = subnetPrefix.trim() === preset;
                return (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => setSubnetPrefix(preset)}
                    className={`px-2.5 py-1 rounded-lg text-xs font-mono-num font-semibold border transition-colors cursor-pointer ${
                      active
                        ? 'bg-sky-600 border-sky-600 text-white'
                        : 'bg-slate-50 dark:bg-slate-950 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                    }`}
                    dir="ltr"
                  >
                    {preset}.0/24
                  </button>
                );
              })}
            </div>
          </div>

          <form onSubmit={handleScan} className="flex flex-col sm:flex-row gap-2.5">
            <div className="flex-1">
              <label htmlFor="scan-subnet" className="sr-only">
                نطاق الشبكة (مثال 192.168.88)
              </label>
              <input
                id="scan-subnet"
                type="text"
                dir="ltr"
                value={subnetPrefix}
                onChange={(e) => setSubnetPrefix(e.target.value)}
                placeholder="192.168.88 أو 192.168.1"
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3.5 py-2.5 text-sm font-mono-num text-left focus:outline-none focus:ring-2 focus:ring-sky-500"
              />
            </div>
            <button
              type="submit"
              disabled={scanning}
              className="inline-flex items-center justify-center gap-2 rounded-lg bg-sky-600 hover:bg-sky-700 disabled:opacity-60 px-5 py-2.5 text-sm font-semibold text-white cursor-pointer whitespace-nowrap"
            >
              {scanning ? <Loader2 className="w-4 h-4 animate-spin" /> : <RefreshCw className="w-4 h-4" />}
              {scanning ? 'جاري مسح 254 عنوان...' : 'بدء المسح الآن'}
            </button>
          </form>

          {errorMsg && (
            <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-700 dark:text-rose-300">
              {errorMsg}
            </div>
          )}

          {doneMsg && (
            <div className="rounded-lg border border-sky-500/30 bg-sky-500/10 px-3.5 py-2.5 text-xs text-sky-800 dark:text-sky-200">
              {doneMsg}
            </div>
          )}

          {results.length > 0 && (
            <div className="border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
              <div className="divide-y divide-slate-200 dark:divide-slate-800 max-h-72 overflow-y-auto">
                {results.map((item) => {
                  const alreadyExists = existingIpSet.has(item.ip);
                  const checked = Boolean(selectedIps[item.ip]);
                  return (
                    <label
                      key={item.ip}
                      className="flex items-center justify-between gap-3 px-4 py-3 hover:bg-slate-50 dark:hover:bg-slate-800/40 cursor-pointer"
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <input
                          type="checkbox"
                          disabled={alreadyExists}
                          checked={alreadyExists ? false : checked}
                          onChange={() => toggleSelect(item.ip)}
                          className="rounded border-slate-300"
                        />
                        <Router className="w-4 h-4 text-sky-500 shrink-0" />
                        <div className="min-w-0">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="font-mono-num font-bold text-sm text-slate-900 dark:text-white" dir="ltr">
                              {item.ip}
                            </span>
                            <span className="text-[11px] font-semibold px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200">
                              {DEVICE_TYPE_LABELS[item.vendor]}
                            </span>
                            {alreadyExists && (
                              <span className="text-[11px] font-semibold text-emerald-600 dark:text-emerald-400 inline-flex items-center gap-1">
                                <Check className="w-3 h-3" /> مضاف مسبقاً
                              </span>
                            )}
                          </div>
                          <div className="text-xs text-slate-500 dark:text-slate-400 truncate">
                            {item.title || item.serverHeader || 'جهاز شبكة نشط'}
                            {item.openPorts.length > 0 && (
                              <span className="mr-2 font-mono-num" dir="ltr">
                                [Ports: {item.openPorts.join(', ')}]
                              </span>
                            )}
                          </div>
                        </div>
                      </div>
                      <span className="text-xs font-mono-num text-emerald-600 dark:text-emerald-400 shrink-0" dir="ltr">
                        {item.latencyMs} ms
                      </span>
                    </label>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between gap-3 px-5 py-3.5 border-t border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-slate-300 dark:border-slate-700 px-4 py-2 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
          >
            إغلاق
          </button>
          {selectedList.length > 0 && (
            <button
              type="button"
              disabled={importing}
              onClick={handleImport}
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 px-4 py-2 text-xs font-semibold text-white cursor-pointer"
            >
              {importing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Plus className="w-3.5 h-3.5" />}
              إضافة {selectedList.length} جهاز إلى اللوحة
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
