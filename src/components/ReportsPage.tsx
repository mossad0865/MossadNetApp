import React, { useMemo } from 'react';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  Activity,
  BarChart3,
  Clock,
  Flame,
  Package,
  Printer,
  TrendingUp,
  UserCheck,
  UserMinus,
} from 'lucide-react';
import { useNetWatch } from '../context/NetWatchContext';
import { useWispOps } from '../context/WispOpsContext';
import {
  buildPeakHoursProfile,
  computeChurnMetrics,
  computeMonthlyFinancialTrend,
  computePackageProfitability,
  computeTopConsumers,
} from '../lib/wispAnalytics';
import { formatBytes } from '../utils/metrics';

export const ReportsPage: React.FC = () => {
  const { portalProfiles, deviceStates } = useNetWatch();
  const { invoices, expenses } = useWispOps();

  const topConsumers = useMemo(
    () => computeTopConsumers(portalProfiles, 10),
    [portalProfiles]
  );

  const packageProfit = useMemo(
    () => computePackageProfitability(portalProfiles, invoices),
    [portalProfiles, invoices]
  );

  const monthlyTrend = useMemo(
    () => computeMonthlyFinancialTrend(invoices, expenses, 6),
    [invoices, expenses]
  );

  const churn = useMemo(
    () => computeChurnMetrics(portalProfiles),
    [portalProfiles]
  );

  const currentTrafficMbps = useMemo(() => {
    const totalBps = Object.values(deviceStates).reduce(
      (sum, s) => sum + (Number(s.rxBps) || 0) + (Number(s.txBps) || 0),
      0
    );
    return Math.max(10, Math.round(totalBps / 1_000_000));
  }, [deviceStates]);

  const peakHours = useMemo(
    () => buildPeakHoursProfile(Math.max(churn.onlineCount, 12), currentTrafficMbps),
    [churn.onlineCount, currentTrafficMbps]
  );

  return (
    <div className="space-y-5">
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold text-slate-900 dark:text-white flex items-center gap-2">
            <BarChart3 className="w-5 h-5 text-violet-500" />
            التقارير الذكية وتحليلات الأداء والربحية
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            تحليل صافي الأرباح الشهرية، أكثر المشتركين استهلاكاً للباقة، الباقات الأكثر ربحية، ساعات الذروة، ومعدل الاحتفاظ بالمشتركين.
          </p>
        </div>
        <button
          onClick={() => window.print()}
          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 text-xs font-semibold text-slate-700 dark:text-slate-200 print:hidden"
        >
          <Printer className="w-4 h-4" />
          طباعة / حفظ PDF
        </button>
      </div>

      {/* Retention & Churn KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-4">
          <div className="flex items-center justify-between text-xs text-slate-500">
            <span>معدل الاحتفاظ بالمشتركين</span>
            <UserCheck className="w-4 h-4 text-emerald-500" />
          </div>
          <div className="text-2xl font-bold font-mono-num text-emerald-600 dark:text-emerald-400 mt-1">
            {churn.retentionRatePct}%
          </div>
          <div className="text-[11px] text-slate-500 mt-1">
            نشط: {churn.activeCount} من أصل {churn.totalSubscribers}
          </div>
        </div>

        <div className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-4">
          <div className="flex items-center justify-between text-xs text-slate-500">
            <span>معدل عدم التجديد (Churn)</span>
            <UserMinus className="w-4 h-4 text-rose-500" />
          </div>
          <div className="text-2xl font-bold font-mono-num text-rose-600 dark:text-rose-400 mt-1">
            {churn.churnRatePct}%
          </div>
          <div className="text-[11px] text-slate-500 mt-1">
            منتهي: {churn.expiredCount} | معطّل: {churn.disabledCount}
          </div>
        </div>

        <div className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-4">
          <div className="flex items-center justify-between text-xs text-slate-500">
            <span>متصل الآن</span>
            <Activity className="w-4 h-4 text-cyan-500" />
          </div>
          <div className="text-2xl font-bold font-mono-num text-cyan-600 dark:text-cyan-400 mt-1">
            {churn.onlineCount}
          </div>
          <div className="text-[11px] text-slate-500 mt-1">
            حمل الشبكة الحالي ~ {currentTrafficMbps} Mbps
          </div>
        </div>

        <div className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-4">
          <div className="flex items-center justify-between text-xs text-slate-500">
            <span>أكثر باقة ربحية</span>
            <Package className="w-4 h-4 text-violet-500" />
          </div>
          <div className="text-sm font-bold text-slate-900 dark:text-white mt-2 truncate">
            {packageProfit[0]?.packageName || '—'}
          </div>
          <div className="text-[11px] text-slate-500 mt-1 font-mono-num">
            {packageProfit[0]
              ? `${packageProfit[0].subscriberCount} مشترك • ${packageProfit[0].collectedRevenueEgp.toLocaleString('ar-EG')} ج.م`
              : 'لا توجد بيانات بعد'}
          </div>
        </div>
      </div>

      {/* Charts Row 1: Monthly Financial Trend + Peak Hours */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-4">
          <h3 className="text-sm font-bold text-slate-900 dark:text-white mb-3 flex items-center gap-2">
            <TrendingUp className="w-4 h-4 text-emerald-500" />
            الإيرادات والمصروفات وصافي الربح (آخر 6 شهور)
          </h3>
          <div className="h-64 w-full" dir="ltr">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={monthlyTrend}>
                <CartesianGrid strokeDasharray="3 3" stroke="#334155" opacity={0.25} />
                <XAxis dataKey="label" tick={{ fontSize: 11 }} />
                <YAxis tick={{ fontSize: 11 }} />
                <Tooltip />
                <Legend />
                <Bar dataKey="revenueEgp" name="الإيرادات (ج.م)" fill="#10b981" radius={[4, 4, 0, 0]} />
                <Bar dataKey="expensesEgp" name="المصروفات (ج.م)" fill="#f59e0b" radius={[4, 4, 0, 0]} />
                <Bar dataKey="netProfitEgp" name="صافي الربح (ج.م)" fill="#06b6d4" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-4">
          <h3 className="text-sm font-bold text-slate-900 dark:text-white mb-3 flex items-center gap-2">
            <Clock className="w-4 h-4 text-cyan-500" />
            توزيع ساعات الذروة (24 ساعة)
          </h3>
          <div className="h-64 w-full" dir="ltr">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={peakHours}>
                <CartesianGrid strokeDasharray="3 3" stroke="#334155" opacity={0.25} />
                <XAxis dataKey="label" tick={{ fontSize: 10 }} interval={2} />
                <YAxis tick={{ fontSize: 11 }} />
                <Tooltip />
                <Legend />
                <Area
                  type="monotone"
                  dataKey="trafficMbps"
                  name="الاستهلاك التقديري (Mbps)"
                  stroke="#06b6d4"
                  fill="#06b6d4"
                  fillOpacity={0.22}
                />
                <Area
                  type="monotone"
                  dataKey="activeEstimate"
                  name="المشتركين المتصلين"
                  stroke="#8b5cf6"
                  fill="#8b5cf6"
                  fillOpacity={0.18}
                />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </div>
      </div>

      {/* Row 2: Top Consumers + Package Profitability */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-4 space-y-3">
          <h3 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
            <Flame className="w-4 h-4 text-rose-500" />
            أعلى 10 مشتركين استهلاكاً للبيانات
          </h3>
          <div className="overflow-x-auto">
            <table className="w-full text-right text-xs">
              <thead className="text-slate-500 border-b border-slate-200 dark:border-slate-800">
                <tr>
                  <th className="py-2 px-2">#</th>
                  <th className="py-2 px-2">المشترك</th>
                  <th className="py-2 px-2">الباقة</th>
                  <th className="py-2 px-2">التحميل</th>
                  <th className="py-2 px-2">الإجمالي</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {topConsumers.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="py-6 text-center text-slate-400">
                      لا توجد بيانات استهلاك بعد.
                    </td>
                  </tr>
                ) : (
                  topConsumers.map((row, idx) => (
                    <tr key={row.umUsername}>
                      <td className="py-2 px-2 font-mono-num text-slate-400">{idx + 1}</td>
                      <td className="py-2 px-2">
                        <div className="font-semibold text-slate-900 dark:text-white">
                          {row.customerName}
                        </div>
                        <div className="text-[10px] font-mono-num text-slate-500">
                          {row.umUsername}
                        </div>
                      </td>
                      <td className="py-2 px-2 text-slate-600 dark:text-slate-300">{row.profile}</td>
                      <td className="py-2 px-2 font-mono-num text-cyan-600 dark:text-cyan-400">
                        {formatBytes(row.downloadBytes)}
                      </td>
                      <td className="py-2 px-2 font-bold font-mono-num text-slate-900 dark:text-white">
                        {row.totalGb} GB
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>

        <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-4 space-y-3">
          <h3 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
            <Package className="w-4 h-4 text-violet-500" />
            ربحية الباقات وتوزيع المشتركين
          </h3>
          <div className="overflow-x-auto">
            <table className="w-full text-right text-xs">
              <thead className="text-slate-500 border-b border-slate-200 dark:border-slate-800">
                <tr>
                  <th className="py-2 px-2">الباقة</th>
                  <th className="py-2 px-2">المشتركين</th>
                  <th className="py-2 px-2">المتوقع شهرياً</th>
                  <th className="py-2 px-2">المُحصّل فعلياً</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {packageProfit.length === 0 ? (
                  <tr>
                    <td colSpan={4} className="py-6 text-center text-slate-400">
                      لا توجد باقات مسجلة بعد.
                    </td>
                  </tr>
                ) : (
                  packageProfit.map((pkg) => (
                    <tr key={pkg.packageName}>
                      <td className="py-2 px-2 font-semibold text-slate-900 dark:text-white">
                        {pkg.packageName}
                      </td>
                      <td className="py-2 px-2 font-mono-num">{pkg.subscriberCount}</td>
                      <td className="py-2 px-2 font-mono-num text-slate-600 dark:text-slate-300">
                        {pkg.estimatedMonthlyRevenueEgp.toLocaleString('ar-EG')} ج.م
                      </td>
                      <td className="py-2 px-2 font-bold font-mono-num text-emerald-600 dark:text-emerald-400">
                        {pkg.collectedRevenueEgp.toLocaleString('ar-EG')} ج.م
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  );
};
