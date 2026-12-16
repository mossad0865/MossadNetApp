import React, { useMemo, useState } from 'react';
import {
  Ban,
  CheckCircle,
  Search,
  SignalLow,
  SlidersHorizontal,
  TrendingUp,
  Unplug,
} from 'lucide-react';
import { useNetWatch } from '../context/NetWatchContext';
import { CLIENT_KIND_LABELS, type CommandType, type NetworkClient } from '../types/netwatch';
import { filterClients, formatBytes } from '../utils/metrics';

const PROFILES = ['Home-10M', 'Home-20M', 'Home-35M', 'Fiber-50M', 'Business-100M', 'Hotspot-10M'];

type ClientSubView = 'all' | 'top' | 'weak';

export const ClientsPage: React.FC = () => {
  const { clients, devices, settings, isAdmin, dispatchCommand } = useNetWatch();

  const [subView, setSubView] = useState<ClientSubView>('all');
  const [search, setSearch] = useState('');
  const [kindFilter, setKindFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState<'all' | 'online' | 'offline'>('all');

  const [pendingAction, setPendingAction] = useState<{
    client: NetworkClient;
    type: CommandType;
    newProfile?: string;
  } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const deviceMap = useMemo(() => new Map(devices.map((d) => [d.id, d])), [devices]);

  const onlineCount = useMemo(() => clients.filter((c) => c.online).length, [clients]);
  const weakSignalCount = useMemo(
    () =>
      clients.filter((c) => c.signalDbm != null && c.signalDbm <= settings.signalThresholdDbm).length,
    [clients, settings.signalThresholdDbm]
  );

  const displayedClients = useMemo(() => {
    const base = filterClients(clients, {
      search,
      kind: kindFilter,
      status: statusFilter,
      weakSignalOnly: subView === 'weak',
      signalThresholdDbm: settings.signalThresholdDbm,
    });
    if (subView === 'top') {
      return [...base].sort((a, b) => b.rxBytes + b.txBytes - (a.rxBytes + a.txBytes)).slice(0, 10);
    }
    if (subView === 'weak') {
      return [...base].sort((a, b) => (a.signalDbm ?? 0) - (b.signalDbm ?? 0));
    }
    return base;
  }, [clients, search, kindFilter, statusFilter, subView, settings.signalThresholdDbm]);

  const executeAction = async () => {
    if (!pendingAction) return;
    const { client, type, newProfile } = pendingAction;
    const dev = deviceMap.get(client.deviceId);
    const params: Record<string, string | number | boolean> = {
      clientId: client.id,
      clientName: client.name,
      kind: client.kind,
    };
    let detail = '';

    if (type === 'disconnect_client') {
      detail = `قطع اتصال العميل ${client.name} على ${dev?.name ?? client.deviceId}`;
    } else if (type === 'disable_client') {
      detail = `تعطيل حساب PPPoE للعميل ${client.name} على ${dev?.name ?? client.deviceId}`;
    } else if (type === 'enable_client') {
      detail = `تفعيل حساب PPPoE للعميل ${client.name} على ${dev?.name ?? client.deviceId}`;
    } else if (type === 'change_profile') {
      params.profile = newProfile || PROFILES[0];
      detail = `تغيير باقة العميل ${client.name} إلى ${params.profile}`;
    }

    await dispatchCommand(client.deviceId, type, params, detail);
    setNotice(`تم إرسال الأمر (${detail}) إلى الوكيل المحلي وتسجيله في سجل التدقيق.`);
    setPendingAction(null);
  };

  return (
    <div className="space-y-5">
      {/* Summary Row */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
          <div className="text-xs text-slate-500 dark:text-slate-400">إجمالي المشتركين المسجلين</div>
          <div className="text-2xl font-bold font-mono-num text-slate-900 dark:text-white mt-1">
            {clients.length}
          </div>
        </div>
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
          <div className="text-xs text-slate-500 dark:text-slate-400">متصلون الآن</div>
          <div className="text-2xl font-bold font-mono-num text-emerald-600 dark:text-emerald-400 mt-1">
            {onlineCount}
          </div>
        </div>
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
          <div className="text-xs text-slate-500 dark:text-slate-400">غير متصلين</div>
          <div className="text-2xl font-bold font-mono-num text-slate-700 dark:text-slate-300 mt-1">
            {clients.length - onlineCount}
          </div>
        </div>
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
          <div className="text-xs text-slate-500 dark:text-slate-400">
            إشارة ضعيفة (≤ {settings.signalThresholdDbm} dBm)
          </div>
          <div className="text-2xl font-bold font-mono-num text-amber-600 dark:text-amber-400 mt-1">
            {weakSignalCount}
          </div>
        </div>
      </div>

      {notice && (
        <div
          role="status"
          className="rounded-lg border border-emerald-200 dark:border-emerald-900 bg-emerald-50 dark:bg-emerald-950/40 px-4 py-2.5 text-xs font-medium text-emerald-800 dark:text-emerald-200"
        >
          {notice}
        </div>
      )}

      {/* Main Clients Panel */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="flex items-center gap-1 p-1 bg-slate-100 dark:bg-slate-800 rounded-lg self-start">
            <button
              type="button"
              onClick={() => setSubView('all')}
              className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-colors cursor-pointer ${
                subView === 'all'
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              جميع العملاء
            </button>
            <button
              type="button"
              onClick={() => setSubView('top')}
              className={`inline-flex items-center gap-1 px-3 py-1.5 text-xs font-semibold rounded-md transition-colors cursor-pointer ${
                subView === 'top'
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              <TrendingUp className="w-3.5 h-3.5" />
              الأكثر استهلاكاً
            </button>
            <button
              type="button"
              onClick={() => setSubView('weak')}
              className={`inline-flex items-center gap-1 px-3 py-1.5 text-xs font-semibold rounded-md transition-colors cursor-pointer ${
                subView === 'weak'
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              <SignalLow className="w-3.5 h-3.5" />
              إشارة ضعيفة ({weakSignalCount})
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative flex-1 min-w-[210px]">
              <Search className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="search"
                aria-label="بحث عن عميل بالاسم أو IP أو MAC"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="بحث بالاسم أو IP أو MAC..."
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 pr-9 pl-3 py-2 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-sky-500"
              />
            </div>

            <select
              aria-label="نوع الاتصال"
              value={kindFilter}
              onChange={(e) => setKindFilter(e.target.value)}
              className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs font-medium text-slate-700 dark:text-slate-200"
            >
              <option value="all">كل الأنواع</option>
              <option value="pppoe">PPPoE</option>
              <option value="hotspot">Hotspot</option>
              <option value="wireless">لاسلكي</option>
            </select>

            <select
              aria-label="حالة الاتصال"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as 'all' | 'online' | 'offline')}
              className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs font-medium text-slate-700 dark:text-slate-200"
            >
              <option value="all">متصل وغير متصل</option>
              <option value="online">متصل فقط</option>
              <option value="offline">غير متصل فقط</option>
            </select>
          </div>
        </div>

        <div className="overflow-x-auto -mx-4 px-4">
          <table className="w-full text-right border-collapse min-w-[900px]">
            <thead>
              <tr className="border-y border-slate-200 dark:border-slate-800 text-xs font-semibold text-slate-500 dark:text-slate-400">
                <th className="py-2.5 px-3">المشترك / الجهاز</th>
                <th className="py-2.5 px-3">النوع والباقة</th>
                <th className="py-2.5 px-3">IP / MAC</th>
                <th className="py-2.5 px-3">الحالة</th>
                <th className="py-2.5 px-3">الإشارة / CCQ</th>
                <th className="py-2.5 px-3">الاستهلاك (تحميل / رفع)</th>
                <th className="py-2.5 px-3 text-left">تحكم إداري</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80 text-sm">
              {displayedClients.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-10 text-center text-slate-500 dark:text-slate-400">
                    لا توجد بيانات عملاء مطابقة للبحث.
                  </td>
                </tr>
              ) : (
                displayedClients.map((client) => {
                  const dev = deviceMap.get(client.deviceId);
                  const isWeak =
                    client.signalDbm != null && client.signalDbm <= settings.signalThresholdDbm;
                  return (
                    <tr
                      key={client.id}
                      className="hover:bg-slate-50 dark:hover:bg-slate-800/40 transition-colors"
                    >
                      <td className="py-3 px-3">
                        <div className="font-semibold text-slate-900 dark:text-white font-mono-num text-xs">
                          {client.name}
                        </div>
                        <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                          {dev?.name ?? client.deviceId} · {dev?.site ?? '—'}
                        </div>
                      </td>

                      <td className="py-3 px-3 text-xs">
                        <div className="font-medium text-slate-800 dark:text-slate-200">
                          {client.profile || '—'}
                        </div>
                        <div className="text-slate-500 dark:text-slate-400">
                          {CLIENT_KIND_LABELS[client.kind]} · {client.uptime}
                        </div>
                      </td>

                      <td className="py-3 px-3 font-mono-num text-xs text-slate-700 dark:text-slate-300" dir="ltr">
                        <div className="text-left">{client.ip || '—'}</div>
                        <div className="text-left text-[11px] text-slate-400">{client.mac}</div>
                      </td>

                      <td className="py-3 px-3 text-xs font-semibold">
                        {client.disabled ? (
                          <span className="text-rose-600 dark:text-rose-400">معطّل</span>
                        ) : client.online ? (
                          <span className="text-emerald-600 dark:text-emerald-400">متصل</span>
                        ) : (
                          <span className="text-slate-500 dark:text-slate-400">غير متصل</span>
                        )}
                      </td>

                      <td className="py-3 px-3 font-mono-num text-xs" dir="ltr">
                        {client.signalDbm != null ? (
                          <div className="text-left">
                            <span
                              className={
                                isWeak
                                  ? 'text-amber-600 dark:text-amber-400 font-semibold'
                                  : 'text-slate-700 dark:text-slate-200'
                              }
                            >
                              {client.signalDbm} dBm
                            </span>
                            {client.ccq != null && (
                              <span className="text-slate-400 ml-1.5">CCQ {client.ccq}%</span>
                            )}
                          </div>
                        ) : (
                          <span className="text-slate-400">—</span>
                        )}
                      </td>

                      <td className="py-3 px-3 font-mono-num text-xs" dir="ltr">
                        <div className="text-left text-slate-800 dark:text-slate-200">
                          ↓ {formatBytes(client.rxBytes)}
                        </div>
                        <div className="text-left text-[11px] text-slate-400">
                          ↑ {formatBytes(client.txBytes)}
                        </div>
                      </td>

                      <td className="py-3 px-3">
                        {isAdmin ? (
                          <div className="flex items-center justify-end gap-1.5">
                            {client.online && (
                              <button
                                type="button"
                                onClick={() =>
                                  setPendingAction({ client, type: 'disconnect_client' })
                                }
                                title="قطع الاتصال"
                                aria-label={`قطع اتصال ${client.name}`}
                                className="p-1.5 rounded-md border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:text-amber-600 hover:border-amber-300 dark:hover:text-amber-400 cursor-pointer"
                              >
                                <Unplug className="w-3.5 h-3.5" />
                              </button>
                            )}
                            {client.kind === 'pppoe' && (
                              <>
                                <button
                                  type="button"
                                  onClick={() =>
                                    setPendingAction({
                                      client,
                                      type: client.disabled ? 'enable_client' : 'disable_client',
                                    })
                                  }
                                  title={client.disabled ? 'تفعيل الحساب' : 'تعطيل الحساب'}
                                  aria-label={`${client.disabled ? 'تفعيل' : 'تعطيل'} حساب ${client.name}`}
                                  className="p-1.5 rounded-md border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:text-rose-600 hover:border-rose-300 dark:hover:text-rose-400 cursor-pointer"
                                >
                                  {client.disabled ? (
                                    <CheckCircle className="w-3.5 h-3.5 text-emerald-600" />
                                  ) : (
                                    <Ban className="w-3.5 h-3.5" />
                                  )}
                                </button>
                                <button
                                  type="button"
                                  onClick={() =>
                                    setPendingAction({
                                      client,
                                      type: 'change_profile',
                                      newProfile: client.profile || PROFILES[0],
                                    })
                                  }
                                  title="تغيير الباقة"
                                  aria-label={`تغيير باقة ${client.name}`}
                                  className="p-1.5 rounded-md border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:text-sky-600 hover:border-sky-300 dark:hover:text-sky-400 cursor-pointer"
                                >
                                  <SlidersHorizontal className="w-3.5 h-3.5" />
                                </button>
                              </>
                            )}
                          </div>
                        ) : (
                          <span className="text-xs text-slate-400">للقراءة فقط</span>
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Admin Action Confirmation Modal */}
      {pendingAction && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4" role="dialog" aria-modal="true" dir="rtl">
          <div className="w-full max-w-md rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4">
            <h3 className="text-base font-bold text-slate-900 dark:text-white">
              تأكيد تنفيذ أمر إداري
            </h3>
            <p className="text-sm text-slate-600 dark:text-slate-300">
              {pendingAction.type === 'disconnect_client' &&
                `هل تريد قطع جلسة الاتصال الحالية للعميل ${pendingAction.client.name}؟`}
              {pendingAction.type === 'disable_client' &&
                `هل تريد تعطيل حساب PPPoE للعميل ${pendingAction.client.name} وقطع اتصاله؟`}
              {pendingAction.type === 'enable_client' &&
                `هل تريد إعادة تفعيل حساب PPPoE للعميل ${pendingAction.client.name}؟`}
              {pendingAction.type === 'change_profile' &&
                `اختر الباقة الجديدة للعميل ${pendingAction.client.name}:`}
            </p>

            {pendingAction.type === 'change_profile' && (
              <div className="space-y-1.5">
                <label htmlFor="new-profile-select" className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                  الباقة الجديدة
                </label>
                <select
                  id="new-profile-select"
                  value={pendingAction.newProfile}
                  onChange={(e) =>
                    setPendingAction((prev) =>
                      prev ? { ...prev, newProfile: e.target.value } : null
                    )
                  }
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-slate-100"
                >
                  {PROFILES.map((p) => (
                    <option key={p} value={p}>
                      {p}
                    </option>
                  ))}
                </select>
              </div>
            )}

            <div className="text-xs text-slate-500 dark:text-slate-400">
              سيُرسل الأمر إلى مجموعة <code className="font-mono-num">commands</code> لينفذه الوكيل المحلي ويُسجل تلقائياً في سجل التدقيق.
            </div>

            <div className="flex justify-end gap-2.5 pt-2">
              <button
                type="button"
                onClick={() => setPendingAction(null)}
                className="px-4 py-2 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 cursor-pointer"
              >
                إلغاء
              </button>
              <button
                type="button"
                onClick={executeAction}
                className="px-4 py-2 rounded-lg bg-sky-600 hover:bg-sky-700 text-white text-xs font-semibold cursor-pointer"
              >
                تأكيد وإرسال الأمر
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
