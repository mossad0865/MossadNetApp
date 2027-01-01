import React, { useMemo, useState } from 'react';
import {
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  Loader2,
  RefreshCw,
  Server,
  WifiOff,
} from 'lucide-react';
import { useNetWatch } from '../context/NetWatchContext';

interface Props {
  variant?: 'full' | 'compact';
  sectionPrefix?: string;
}

const OPENWRT_ONE_LINE_CMD =
  'wget -qO- https://raw.githubusercontent.com/mohs76766-oss/Mousaad-Net/main/openwrt-agent/install.sh | sh';

export const AutoSyncControlCard: React.FC<Props> = ({ variant = 'full', sectionPrefix = '' }) => {
  const { mode, agentHeartbeat, autoSyncStatus, runAutoSyncNow } = useNetWatch();

  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [showInstallGuide, setShowInstallGuide] = useState(false);
  const [copiedCmd, setCopiedCmd] = useState(false);

  const openWrtOnline = useMemo(() => {
    if (!agentHeartbeat?.lastHeartbeat) return false;
    const ms = Date.parse(agentHeartbeat.lastHeartbeat);
    return Number.isFinite(ms) && Date.now() - ms < 120_000;
  }, [agentHeartbeat]);

  const lastHeartbeatLabel = useMemo(() => {
    if (!agentHeartbeat?.lastHeartbeat) return 'لم يتصل بعد';
    try {
      return new Date(agentHeartbeat.lastHeartbeat).toLocaleTimeString('ar-EG', {
        hour: '2-digit',
        minute: '2-digit',
      });
    } catch {
      return '—';
    }
  }, [agentHeartbeat]);

  const lastSyncLabel = useMemo(() => {
    if (!autoSyncStatus.lastSyncAt) return 'تلقائي عبر OpenWrt';
    try {
      return new Date(autoSyncStatus.lastSyncAt).toLocaleTimeString('ar-EG', {
        hour: '2-digit',
        minute: '2-digit',
      });
    } catch {
      return '—';
    }
  }, [autoSyncStatus.lastSyncAt]);

  const handleSyncNow = async () => {
    setBusy(true);
    setFeedback(null);
    try {
      const res = await runAutoSyncNow({ silent: false });
      setFeedback({
        kind: res.ok ? 'ok' : 'err',
        text: res.message,
      });
    } finally {
      setBusy(false);
    }
  };

  const handleCopyInstallCmd = async () => {
    try {
      await navigator.clipboard.writeText(OPENWRT_ONE_LINE_CMD);
      setCopiedCmd(true);
      window.setTimeout(() => setCopiedCmd(false), 2000);
    } catch {
      // ignore clipboard errors
    }
  };

  const isSyncing = busy || autoSyncStatus.status === 'syncing';

  if (variant === 'compact') {
    return (
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-4 py-3 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <div
            className={`w-9 h-9 rounded-lg flex items-center justify-center shrink-0 ${
              openWrtOnline || mode === 'demo'
                ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
                : 'bg-amber-500/10 text-amber-600 dark:text-amber-400'
            }`}
          >
            {openWrtOnline || mode === 'demo' ? (
              <Server className="w-4 h-4" />
            ) : (
              <WifiOff className="w-4 h-4" />
            )}
          </div>
          <div className="min-w-0">
            <div className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2 flex-wrap">
              <span>سيرفر OpenWrt 24/7</span>
              <span className="text-xs font-normal text-slate-400" aria-hidden="true">
                ·
              </span>
              <span
                className={`text-xs font-semibold ${
                  openWrtOnline || mode === 'demo'
                    ? 'text-emerald-600 dark:text-emerald-400'
                    : 'text-amber-600 dark:text-amber-400'
                }`}
              >
                {mode === 'demo'
                  ? 'وضع المحاكاة'
                  : openWrtOnline
                    ? `متصل (${agentHeartbeat?.hostname || 'OpenWrt'})`
                    : 'غير متصل حالياً'}
              </span>
            </div>
            <div className="text-xs text-slate-500 dark:text-slate-400 truncate">
              {autoSyncStatus.message ||
                `المزامنة وتنفيذ أوامر العملاء تتم بالكامل عبر OpenWrt · آخر نبضة: ${lastHeartbeatLabel}`}
            </div>
          </div>
        </div>

        <button
          type="button"
          onClick={handleSyncNow}
          disabled={isSyncing}
          data-testid="openwrt-sync-now-btn"
          className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-sky-600 hover:bg-sky-700 disabled:opacity-60 text-white text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap"
        >
          {isSyncing ? (
            <Loader2 className="w-3.5 h-3.5 animate-spin" />
          ) : (
            <RefreshCw className="w-3.5 h-3.5" />
          )}
          {isSyncing ? 'جاري المزامنة عبر OpenWrt...' : 'مزامنة الآن عبر OpenWrt'}
        </button>
      </div>
    );
  }

  return (
    <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 sm:p-6 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 dark:border-slate-800 pb-4">
        <div className="space-y-1">
          <h3 className="text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
            <Server className="w-4 h-4 text-sky-600 dark:text-sky-400" />
            <span>
              {sectionPrefix ? `${sectionPrefix} ` : ''}سيرفر المزامنة والأوامر (OpenWrt 24/7)
            </span>
          </h3>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            تتم جميع عمليات قراءة الميكروتيك واليوزر مانجر، وتجديد الباقات، والرد على العملاء عبر جهاز OpenWrt فقط بدون استهلاك بطارية الهاتف أو ثقله.
          </p>
        </div>

        <button
          type="button"
          onClick={handleSyncNow}
          disabled={isSyncing}
          data-testid="openwrt-sync-now-btn"
          className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-sky-600 hover:bg-sky-700 disabled:opacity-60 text-white text-xs sm:text-sm font-semibold transition-colors cursor-pointer whitespace-nowrap"
        >
          {isSyncing ? (
            <Loader2 className="w-4 h-4 animate-spin" />
          ) : (
            <RefreshCw className="w-4 h-4" />
          )}
          {isSyncing ? 'جاري سحب البيانات عبر OpenWrt...' : 'طلب مزامنة فورية عبر OpenWrt'}
        </button>
      </div>

      {/* Compact single-row status summary */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 text-xs">
        <div className="space-y-0.5">
          <div className="text-slate-500 dark:text-slate-400">حالة جهاز OpenWrt</div>
          <div
            className={`text-sm font-bold flex items-center gap-1.5 ${
              openWrtOnline || mode === 'demo'
                ? 'text-emerald-600 dark:text-emerald-400'
                : 'text-amber-600 dark:text-amber-400'
            }`}
          >
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>
              {mode === 'demo'
                ? 'جاهز (وضع تجريبي)'
                : openWrtOnline
                  ? `متصل (${agentHeartbeat?.hostname || 'OpenWrt'})`
                  : 'بانتظار اتصال OpenWrt'}
            </span>
          </div>
        </div>

        <div className="space-y-0.5">
          <div className="text-slate-500 dark:text-slate-400">آخر نبضة / إصدار المساعد</div>
          <div className="text-sm font-bold text-slate-900 dark:text-white font-mono-num">
            {lastHeartbeatLabel}
            {agentHeartbeat?.version ? ` · v${agentHeartbeat.version}` : ''}
          </div>
        </div>

        <div className="space-y-0.5">
          <div className="text-slate-500 dark:text-slate-400">آخر مزامنة فورية</div>
          <div className="text-sm font-bold text-slate-900 dark:text-white font-mono-num">
            {lastSyncLabel}
          </div>
        </div>
      </div>

      {(feedback || autoSyncStatus.message) && (
        <div
          role="status"
          className={`rounded-lg border px-3.5 py-2.5 text-xs ${
            feedback?.kind === 'err' || autoSyncStatus.status === 'error'
              ? 'border-rose-500/30 bg-rose-500/10 text-rose-700 dark:text-rose-300'
              : feedback?.kind === 'ok'
                ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                : 'border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 text-slate-600 dark:text-slate-300'
          }`}
        >
          {feedback?.text || autoSyncStatus.message}
        </div>
      )}

      {/* Collapsible SSH one-liner for installing/updating OpenWrt agent */}
      <div className="border-t border-slate-100 dark:border-slate-800 pt-3">
        <button
          type="button"
          onClick={() => setShowInstallGuide((v) => !v)}
          className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-600 dark:text-slate-300 hover:text-sky-600 dark:hover:text-sky-400 cursor-pointer"
        >
          {showInstallGuide ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
          أمر تثبيت أو تحديث مساعد OpenWrt عبر SSH
        </button>

        {showInstallGuide && (
          <div className="mt-3 space-y-2">
            <p className="text-xs text-slate-500 dark:text-slate-400">
              شغّل هذا الأمر داخل جهاز OpenWrt لتثبيت أو تحديث المساعد (يسحب بيانات الميكروتيك تلقائياً من حسابك السحابي):
            </p>
            <div className="flex items-center gap-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-950 text-slate-100 px-3 py-2.5">
              <code dir="ltr" className="text-[11px] font-mono-num flex-1 overflow-x-auto whitespace-nowrap">
                {OPENWRT_ONE_LINE_CMD}
              </code>
              <button
                type="button"
                onClick={handleCopyInstallCmd}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md bg-slate-800 hover:bg-slate-700 text-xs text-white shrink-0 cursor-pointer"
              >
                <Copy className="w-3.5 h-3.5" />
                {copiedCmd ? 'تم النسخ' : 'نسخ'}
              </button>
            </div>
          </div>
        )}
      </div>
    </section>
  );
};
