import React, { useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ChevronLeft,
  ChevronRight,
  Edit3,
  Loader2,
  Plus,
  Radar,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
  Wifi,
  Wrench,
} from 'lucide-react';
import { useNetWatch } from '../context/NetWatchContext';
import {
  DEVICE_ROLE_LABELS,
  DEVICE_TYPE_LABELS,
  POLL_MODE_LABELS,
  STATUS_LABELS,
  type Device,
  type DeviceRole,
  type DeviceState,
  type DeviceType,
} from '../types/netwatch';
import {
  computeOverviewStats,
  filterDevices,
  formatBps,
  formatUptime,
} from '../utils/metrics';
import { isNativeAndroidNetworkAvailable, nativeProbeDevice } from '../lib/nativeBridge';
import { buildBackendApiHeaders, formatConnectionError } from '../lib/apiBase';
import { DeviceFormModal } from './DeviceFormModal';
import { NetworkScannerModal } from './NetworkScannerModal';
import { CpeAccessModal } from './CpeAccessModal';

interface Props {
  onSelectDevice: (deviceId: string) => void;
}

const PAGE_SIZE = 12;

export const OverviewPage: React.FC<Props> = ({ onSelectDevice }) => {
  const {
    devices,
    deviceStates,
    isAdmin,
    userPermissions,
    duplicateDeviceCount,
    saveDevice,
    deleteDevice,
    cleanupDuplicateDevices,
    applyLiveDeviceStates,
  } = useNetWatch();
  const canEditDevices = isAdmin && userPermissions.canEditDevices;

  const [search, setSearch] = useState('');
  const [siteFilter, setSiteFilter] = useState('all');
  const [roleFilter, setRoleFilter] = useState('all');
  const [typeFilter, setTypeFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState('all');
  const [page, setPage] = useState(1);

  const [modalOpen, setModalOpen] = useState(false);
  const [scannerOpen, setScannerOpen] = useState(false);
  const [scannerAutoStart, setScannerAutoStart] = useState(false);
  const [cpeDevice, setCpeDevice] = useState<Device | null>(null);
  const [editingDevice, setEditingDevice] = useState<Device | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<Device | null>(null);
  const [pollingAll, setPollingAll] = useState(false);
  const [cleaningDups, setCleaningDups] = useState(false);
  const [pollStatusMsg, setPollStatusMsg] = useState<string | null>(null);

  const stats = useMemo(() => computeOverviewStats(devices, deviceStates), [devices, deviceStates]);

  const sites = useMemo(
    () => Array.from(new Set(devices.map((d) => d.site))).sort((a, b) => a.localeCompare(b, 'ar')),
    [devices]
  );

  const filtered = useMemo(
    () =>
      filterDevices(devices, deviceStates, {
        search,
        site: siteFilter,
        role: roleFilter,
        type: typeFilter,
        status: statusFilter,
      }),
    [devices, deviceStates, search, siteFilter, roleFilter, typeFilter, statusFilter]
  );

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const pageItems = filtered.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE);

  const handleOpenAdd = () => {
    setEditingDevice(null);
    setModalOpen(true);
  };

  const handleOpenEdit = (dev: Device) => {
    setEditingDevice(dev);
    setModalOpen(true);
  };

  const handleOpenScanner = (autoStart = false) => {
    setScannerAutoStart(autoStart);
    setScannerOpen(true);
  };

  const handlePollAllDevices = async () => {
    const enabledDevices = devices.filter((d) => d.enabled);
    if (enabledDevices.length === 0) {
      setPollStatusMsg('لا توجد أجهزة مضافة للفحص. اضغط على "اكتشاف الشبكة" أو "إضافة جهاز".');
      return;
    }
    setPollingAll(true);
    setPollStatusMsg(null);
    const nativeReady = isNativeAndroidNetworkAvailable();
    const updates: Record<string, DeviceState> = {};
    let upCount = 0;
    let downCount = 0;
    let firstErr: string | null = null;

    try {
      const BATCH = 10;
      for (let i = 0; i < enabledDevices.length; i += BATCH) {
        const chunk = enabledDevices.slice(i, i + BATCH);
        await Promise.all(
          chunk.map(async (dev) => {
            const now = new Date().toISOString();
            const existing = deviceStates[dev.id];
            try {
              let reachable = false;
              let latencyMs = 0;
              if (nativeReady) {
                const probe = await nativeProbeDevice(dev.ip, 1000);
                reachable = probe.reachable;
                latencyMs = probe.latencyMs;
              } else {
                const res = await fetch('/api/network/probe', {
                  method: 'POST',
                  headers: await buildBackendApiHeaders(),
                  body: JSON.stringify({ host: dev.ip }),
                });
                const data = await res.json();
                if (!res.ok) {
                  if (!firstErr) firstErr = data.error || null;
                  return;
                }
                reachable = Boolean(data.probe?.reachable);
                latencyMs = Number(data.probe?.latencyMs || 0);
              }

              if (reachable) upCount += 1;
              else downCount += 1;

              updates[dev.id] = {
                deviceId: dev.id,
                status: reachable ? 'up' : 'down',
                latencyMs: reachable ? latencyMs : 0,
                packetLoss: reachable ? 0 : 100,
                cpu: existing?.cpu ?? null,
                memPct: existing?.memPct ?? null,
                temp: existing?.temp ?? null,
                uptimeSec: existing?.uptimeSec ?? null,
                rxBps: existing?.rxBps ?? 0,
                txBps: existing?.txBps ?? 0,
                clientsOnline: existing?.clientsOnline ?? 0,
                lastSeen: reachable ? now : existing?.lastSeen || now,
                since: existing?.status === (reachable ? 'up' : 'down') ? existing.since : now,
              };
            } catch (err) {
              if (!firstErr) firstErr = formatConnectionError(err);
            }
          })
        );
      }

      if (Object.keys(updates).length > 0) {
        applyLiveDeviceStates(updates);
        setPollStatusMsg(`تم فحص ${upCount + downCount} جهاز: ${upCount} متصل · ${downCount} منقطع.`);
      } else if (firstErr) {
        setPollStatusMsg(firstErr);
      }
    } finally {
      setPollingAll(false);
    }
  };

  const handleImportScannedDevices = async (
    items: Array<{
      ip: string;
      name: string;
      type: DeviceType;
      latencyMs: number;
      openPorts: number[];
      title: string;
    }>
  ) => {
    const now = new Date().toISOString();
    const liveUpdates: Record<string, DeviceState> = {};
    for (const item of items) {
      const savedId = await saveDevice({
        name: item.name,
        ip: item.ip,
        type: item.type,
        role: item.type === 'mikrotik' ? 'core' : item.type === 'ubnt' ? 'ap' : 'other',
        site: 'الشبكة المحلية',
        parentId: null,
        pollMode: item.type === 'mikrotik' ? 'api' : 'ping',
        enabled: true,
        notes: item.title ? `${item.title} · Ports: ${item.openPorts.join(', ')}` : `Ports: ${item.openPorts.join(', ')}`,
      });
      if (savedId) {
        liveUpdates[savedId] = {
          deviceId: savedId,
          status: 'up',
          latencyMs: Math.max(1, Number(item.latencyMs) || 1),
          packetLoss: 0,
          cpu: null,
          memPct: null,
          temp: null,
          uptimeSec: null,
          rxBps: 0,
          txBps: 0,
          clientsOnline: 0,
          lastSeen: now,
          since: now,
        };
      }
    }
    if (Object.keys(liveUpdates).length > 0) {
      applyLiveDeviceStates(liveUpdates);
    }
  };

  return (
    <div className="space-y-6">
      {/* KPI Summary Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-4">
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-1">
          <div className="text-xs font-medium text-slate-500 dark:text-slate-400">إجمالي الأجهزة</div>
          <div className="text-2xl font-bold font-mono-num text-slate-900 dark:text-white" data-testid="kpi-total">
            {stats.total}
          </div>
          <div className="text-xs text-slate-500 dark:text-slate-400">
            عبر {sites.length} مواقع
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-1">
          <div className="text-xs font-medium text-slate-500 dark:text-slate-400">أجهزة متصلة</div>
          <div className="text-2xl font-bold font-mono-num text-emerald-600 dark:text-emerald-400" data-testid="kpi-up">
            {stats.up}
          </div>
          <div className="text-xs text-slate-500 dark:text-slate-400">
            {stats.total > 0 ? (
              <>
                <span className="font-mono-num">{Math.round((stats.up / stats.total) * 100)}%</span> جاهزية
              </>
            ) : (
              '—'
            )}
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-1">
          <div className="text-xs font-medium text-slate-500 dark:text-slate-400">أجهزة منقطعة</div>
          <div className="text-2xl font-bold font-mono-num text-rose-600 dark:text-rose-400" data-testid="kpi-down">
            {stats.down}
          </div>
          <div className="text-xs text-slate-500 dark:text-slate-400">
            تأكيد بعد 3 إخفاقات
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-1">
          <div className="text-xs font-medium text-slate-500 dark:text-slate-400">العملاء المتصلون</div>
          <div className="text-2xl font-bold font-mono-num text-slate-900 dark:text-white">
            {stats.totalClients}
          </div>
          <div className="text-xs text-slate-500 dark:text-slate-400">
            متوسط الاستجابة <span className="font-mono-num" dir="ltr">{stats.avgLatencyMs} ms</span>
          </div>
        </div>

        <div className="col-span-2 lg:col-span-1 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-1">
          <div className="text-xs font-medium text-slate-500 dark:text-slate-400">حركة الموجه الرئيسي</div>
          <div className="text-lg font-bold font-mono-num text-sky-600 dark:text-sky-400" dir="ltr">
            ↓ {formatBps(stats.totalRxBps)}
          </div>
          <div className="text-xs font-mono-num text-slate-500 dark:text-slate-400" dir="ltr">
            ↑ {formatBps(stats.totalTxBps)}
          </div>
        </div>
      </div>

      {/* Duplicate Devices Cleanup Banner */}
      {canEditDevices && duplicateDeviceCount > 0 && (
        <div className="rounded-xl border border-amber-400/50 bg-amber-50 dark:bg-amber-950/30 px-4 py-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2 text-xs text-amber-900 dark:text-amber-200">
            <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
            <span>
              تم اكتشاف <strong className="font-mono-num">{duplicateDeviceCount}</strong> جهاز مكرر بنفس عنوان IP. يمكنك تنظيف القائمة بضغطة واحدة.
            </span>
          </div>
          <button
            type="button"
            disabled={cleaningDups}
            onClick={async () => {
              setCleaningDups(true);
              try {
                const res = await cleanupDuplicateDevices();
                setPollStatusMsg(`تم تنظيف وحذف ${res.removed} جهاز مكرر بنجاح.`);
              } finally {
                setCleaningDups(false);
              }
            }}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-700 disabled:opacity-60 text-white text-xs font-semibold whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Sparkles className="w-3.5 h-3.5" />
            {cleaningDups ? 'جاري التنظيف...' : `تنظيف المكرر (${duplicateDeviceCount})`}
          </button>
        </div>
      )}

      {/* Filters & Action Toolbar */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-4">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div className="relative flex-1 max-w-md">
            <Search className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="search"
              aria-label="بحث عن جهاز بالاسم أو عنوان IP أو الموقع"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(1);
              }}
              placeholder="بحث بالاسم أو IP أو الموقع..."
              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 pr-9 pl-3 py-2 text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-sky-500"
            />
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="تصفية حسب الموقع"
              value={siteFilter}
              onChange={(e) => {
                setSiteFilter(e.target.value);
                setPage(1);
              }}
              className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs font-medium text-slate-700 dark:text-slate-200"
            >
              <option value="all">كل المواقع</option>
              {sites.map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>

            <select
              aria-label="تصفية حسب الدور"
              value={roleFilter}
              onChange={(e) => {
                setRoleFilter(e.target.value);
                setPage(1);
              }}
              className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs font-medium text-slate-700 dark:text-slate-200"
            >
              <option value="all">كل الأدوار</option>
              {(Object.keys(DEVICE_ROLE_LABELS) as DeviceRole[]).map((r) => (
                <option key={r} value={r}>
                  {DEVICE_ROLE_LABELS[r]}
                </option>
              ))}
            </select>

            <select
              aria-label="تصفية حسب النوع"
              value={typeFilter}
              onChange={(e) => {
                setTypeFilter(e.target.value);
                setPage(1);
              }}
              className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs font-medium text-slate-700 dark:text-slate-200"
            >
              <option value="all">كل الأنواع</option>
              {(Object.keys(DEVICE_TYPE_LABELS) as DeviceType[]).map((t) => (
                <option key={t} value={t}>
                  {DEVICE_TYPE_LABELS[t]}
                </option>
              ))}
            </select>

            <div className="flex items-center p-1 bg-slate-100 dark:bg-slate-800 rounded-lg">
              {(['all', 'up', 'down'] as const).map((st) => (
                <button
                  key={st}
                  type="button"
                  onClick={() => {
                    setStatusFilter(st);
                    setPage(1);
                  }}
                  className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    statusFilter === st
                      ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  {st === 'all' ? 'الكل' : STATUS_LABELS[st]}
                </button>
              ))}
            </div>

            <button
              type="button"
              disabled={pollingAll}
              onClick={handlePollAllDevices}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-emerald-500/40 bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-700 dark:text-emerald-300 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60"
            >
              {pollingAll ? <Loader2 className="w-4 h-4 animate-spin" /> : <RefreshCw className="w-4 h-4" />}
              {pollingAll ? 'جاري الفحص...' : 'فحص الأجهزة الآن'}
            </button>

            {canEditDevices && (
              <>
                <button
                  type="button"
                  onClick={() => handleOpenScanner(true)}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-sky-500/40 bg-sky-500/10 hover:bg-sky-500/20 text-sky-700 dark:text-sky-300 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Radar className="w-4 h-4" />
                  اكتشاف الشبكة
                </button>
                <button
                  type="button"
                  onClick={handleOpenAdd}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-sky-600 hover:bg-sky-700 text-white text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Plus className="w-4 h-4" />
                  إضافة جهاز
                </button>
              </>
            )}
          </div>
        </div>

        {pollStatusMsg && (
          <div className="rounded-lg border border-sky-500/30 bg-sky-500/10 px-3.5 py-2 text-xs text-sky-800 dark:text-sky-200">
            {pollStatusMsg}
          </div>
        )}

        {/* High-Density WISP Device Table */}
        <div className="overflow-x-auto -mx-4 px-4">
          <table className="w-full text-right border-collapse min-w-[820px]">
            <thead>
              <tr className="border-y border-slate-200 dark:border-slate-800 text-xs font-semibold text-slate-500 dark:text-slate-400">
                <th className="py-2.5 px-3">الجهاز والموقع</th>
                <th className="py-2.5 px-3">عنوان IP</th>
                <th className="py-2.5 px-3">الحالة</th>
                <th className="py-2.5 px-3">الاستجابة</th>
                <th className="py-2.5 px-3">المعالج / الحرارة</th>
                <th className="py-2.5 px-3">التحميل / الرفع</th>
                <th className="py-2.5 px-3">وقت التشغيل</th>
                <th className="py-2.5 px-3 text-left">إجراءات</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80 text-sm">
              {pageItems.length === 0 ? (
                <tr>
                  <td colSpan={8} className="py-10 text-center">
                    <div className="max-w-md mx-auto space-y-3">
                      <p className="text-sm font-medium text-slate-600 dark:text-slate-300">
                        {devices.length === 0
                          ? 'لم تُضف أي أجهزة للشبكة بعد. اضغط على الاكتشاف التلقائي لمسح شبكتك فوراً.'
                          : 'لا توجد أجهزة مطابقة لمعايير البحث الحالية.'}
                      </p>
                      {devices.length === 0 && (
                        <div className="flex flex-wrap items-center justify-center gap-2.5 pt-1">
                          <button
                            type="button"
                            onClick={() => handleOpenScanner(true)}
                            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-sky-600 hover:bg-sky-700 text-white text-xs font-semibold cursor-pointer"
                          >
                            <Radar className="w-4 h-4" />
                            اكتشاف أجهزة الشبكة تلقائياً
                          </button>
                          <button
                            type="button"
                            onClick={handleOpenAdd}
                            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-semibold cursor-pointer"
                          >
                            <Plus className="w-4 h-4" />
                            إضافة جهاز يدوياً
                          </button>
                        </div>
                      )}
                    </div>
                  </td>
                </tr>
              ) : (
                pageItems.map((dev) => {
                  const st = deviceStates[dev.id];
                  const status = st?.status ?? 'unknown';
                  return (
                    <tr
                      key={dev.id}
                      className="hover:bg-slate-50 dark:hover:bg-slate-800/40 transition-colors"
                    >
                      <td className="py-3 px-3">
                        <button
                          type="button"
                          onClick={() => onSelectDevice(dev.id)}
                          className="text-right group cursor-pointer"
                        >
                          <div className="font-semibold text-slate-900 dark:text-slate-100 group-hover:text-sky-600 dark:group-hover:text-sky-400 transition-colors flex items-center gap-1.5">
                            <span>{dev.name}</span>
                            {dev.maintenanceMode && (
                              <Wrench
                                className="w-3.5 h-3.5 text-amber-500 shrink-0"
                                aria-label="وضع الصيانة مفعل"
                              />
                            )}
                          </div>
                          <div className="text-xs text-slate-500 dark:text-slate-400 flex items-center gap-1.5 mt-0.5">
                            <span>{dev.site}</span>
                            <span aria-hidden="true">·</span>
                            <span>{DEVICE_TYPE_LABELS[dev.type]}</span>
                            <span aria-hidden="true">·</span>
                            <span>{POLL_MODE_LABELS[dev.pollMode]}</span>
                          </div>
                        </button>
                      </td>

                      <td className="py-3 px-3 font-mono-num text-xs text-slate-700 dark:text-slate-300" dir="ltr">
                        {dev.ip}
                      </td>

                      <td className="py-3 px-3">
                        <span
                          className={`text-xs font-semibold ${
                            status === 'up'
                              ? 'text-emerald-600 dark:text-emerald-400'
                              : status === 'down'
                                ? 'text-rose-600 dark:text-rose-400'
                                : 'text-slate-500 dark:text-slate-400'
                          }`}
                        >
                          {STATUS_LABELS[status]}
                        </span>
                        {dev.maintenanceMode && (
                          <div className="text-[11px] text-amber-600 dark:text-amber-400">صيانة</div>
                        )}
                      </td>

                      <td className="py-3 px-3 text-xs">
                        {status === 'up' ? (
                          <span
                            dir="ltr"
                            className={`font-mono-num inline-block ${
                              st.latencyMs > 80
                                ? 'text-amber-600 dark:text-amber-400 font-semibold'
                                : 'text-slate-700 dark:text-slate-200'
                            }`}
                          >
                            {st.latencyMs} ms
                            {st.packetLoss > 0 ? ` (${st.packetLoss}%)` : ''}
                          </span>
                        ) : (
                          <span className="text-rose-600 dark:text-rose-400">
                            <span className="font-mono-num">100%</span> فقد
                          </span>
                        )}
                      </td>

                      <td className="py-3 px-3 font-mono-num text-xs text-slate-700 dark:text-slate-300">
                        {st?.cpu != null ? (
                          <span className={st.cpu >= 85 ? 'text-amber-600 dark:text-amber-400 font-semibold' : ''}>
                            {st.cpu}%{st.temp != null ? ` · ${st.temp}°C` : ''}
                          </span>
                        ) : (
                          '—'
                        )}
                      </td>

                      <td className="py-3 px-3 font-mono-num text-xs text-slate-700 dark:text-slate-300" dir="ltr">
                        {st && status === 'up' ? (
                          <div className="text-left">
                            <span className="text-sky-600 dark:text-sky-400">↓ {formatBps(st.rxBps)}</span>
                            <span className="text-slate-400 mx-1">/</span>
                            <span>↑ {formatBps(st.txBps)}</span>
                          </div>
                        ) : (
                          '—'
                        )}
                      </td>

                      <td className="py-3 px-3 text-xs text-slate-600 dark:text-slate-400 tabular-nums">
                        {status === 'up' ? formatUptime(st?.uptimeSec) : '—'}
                      </td>

                      <td className="py-3 px-3">
                        <div className="flex items-center justify-end gap-1">
                          <button
                            type="button"
                            onClick={() => setCpeDevice(dev)}
                            aria-label={`إدارة الأكسيس ${dev.name}`}
                            title="إدارة الأكسيس والواي فاي"
                            className="p-1.5 rounded-md text-slate-500 hover:text-emerald-600 dark:hover:text-emerald-400 hover:bg-emerald-50 dark:hover:bg-emerald-950/40 cursor-pointer"
                          >
                            <Wifi className="w-4 h-4" />
                          </button>
                          <button
                            type="button"
                            onClick={() => onSelectDevice(dev.id)}
                            aria-label={`عرض تفاصيل ${dev.name}`}
                            className="p-1.5 rounded-md text-slate-500 hover:text-sky-600 dark:hover:text-sky-400 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                          >
                            <Activity className="w-4 h-4" />
                          </button>
                          {canEditDevices && (
                            <>
                              <button
                                type="button"
                                onClick={() => handleOpenEdit(dev)}
                                aria-label={`تعديل ${dev.name}`}
                                className="p-1.5 rounded-md text-slate-500 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                              >
                                <Edit3 className="w-4 h-4" />
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmDelete(dev)}
                                aria-label={`حذف ${dev.name}`}
                                className="p-1.5 rounded-md text-slate-500 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 cursor-pointer"
                              >
                                <Trash2 className="w-4 h-4" />
                              </button>
                            </>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {/* Pagination Footer */}
        <div className="flex items-center justify-between pt-2 text-xs text-slate-500 dark:text-slate-400">
          <span>
            عرض <strong className="font-mono-num text-slate-700 dark:text-slate-200">{pageItems.length}</strong> من أصل{' '}
            <strong className="font-mono-num text-slate-700 dark:text-slate-200">{filtered.length}</strong> جهاز
          </span>
          {totalPages > 1 && (
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={safePage <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                aria-label="الصفحة السابقة"
                className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 disabled:opacity-40 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              >
                <ChevronRight className="w-4 h-4" />
              </button>
              <span className="font-mono-num">
                {safePage} / {totalPages}
              </span>
              <button
                type="button"
                disabled={safePage >= totalPages}
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                aria-label="الصفحة التالية"
                className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 disabled:opacity-40 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>
            </div>
          )}
        </div>
      </div>

      {modalOpen && (
        <DeviceFormModal
          initial={editingDevice}
          devices={devices}
          sites={sites}
          onClose={() => setModalOpen(false)}
          onSave={saveDevice}
        />
      )}

      <NetworkScannerModal
        open={scannerOpen}
        autoStart={scannerAutoStart}
        onClose={() => {
          setScannerOpen(false);
          setScannerAutoStart(false);
        }}
        existingDevices={devices}
        onImportDevices={handleImportScannedDevices}
      />

      <CpeAccessModal
        open={Boolean(cpeDevice)}
        ip={cpeDevice?.ip || ''}
        label={cpeDevice?.name}
        hintVendor={cpeDevice?.type}
        onClose={() => setCpeDevice(null)}
      />

      {confirmDelete && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4" role="dialog" aria-modal="true" dir="rtl">
          <div className="w-full max-w-sm rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4">
            <h3 className="text-base font-bold text-slate-900 dark:text-white">تأكيد حذف الجهاز</h3>
            <p className="text-sm text-slate-600 dark:text-slate-300">
              هل أنت متأكد من حذف الجهاز <strong>{confirmDelete.name}</strong> ({confirmDelete.ip}) من قائمة المراقبة؟
            </p>
            <div className="flex justify-end gap-2.5 pt-2">
              <button
                type="button"
                onClick={() => setConfirmDelete(null)}
                className="px-4 py-2 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 cursor-pointer"
              >
                إلغاء
              </button>
              <button
                type="button"
                onClick={async () => {
                  await deleteDevice(confirmDelete.id);
                  setConfirmDelete(null);
                }}
                className="px-4 py-2 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold cursor-pointer"
              >
                حذف الجهاز
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
