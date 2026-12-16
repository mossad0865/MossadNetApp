export type CustomerRefreshIntervalSec = 30 | 60 | 300 | 1800;

export interface CustomerAutoRefreshPref {
  enabled: boolean;
  intervalSec: CustomerRefreshIntervalSec;
}

export interface RefreshIntervalOption {
  value: CustomerRefreshIntervalSec;
  label: string;
  shortLabel: string;
}

export const CUSTOMER_REFRESH_INTERVAL_OPTIONS: RefreshIntervalOption[] = [
  { value: 30, label: 'كل 30 ثانية', shortLabel: '30 ث' },
  { value: 60, label: 'كل دقيقة', shortLabel: '1 د' },
  { value: 300, label: 'كل 5 دقائق', shortLabel: '5 د' },
  { value: 1800, label: 'كل 30 دقيقة', shortLabel: '30 د' },
];

export const DEFAULT_CUSTOMER_AUTO_REFRESH: CustomerAutoRefreshPref = {
  enabled: true,
  intervalSec: 60,
};

const STORAGE_KEY = 'mossad_customer_autorefresh_v1';
const VALID_INTERVALS = new Set<number>([30, 60, 300, 1800]);

export function sanitizeAutoRefreshPref(
  raw: Partial<CustomerAutoRefreshPref> | null | undefined
): CustomerAutoRefreshPref {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_CUSTOMER_AUTO_REFRESH };
  }
  const enabled = typeof raw.enabled === 'boolean' ? raw.enabled : DEFAULT_CUSTOMER_AUTO_REFRESH.enabled;
  const candidate = Number(raw.intervalSec);
  const intervalSec: CustomerRefreshIntervalSec = VALID_INTERVALS.has(candidate)
    ? (candidate as CustomerRefreshIntervalSec)
    : DEFAULT_CUSTOMER_AUTO_REFRESH.intervalSec;
  return { enabled, intervalSec };
}

export function loadCustomerAutoRefreshPref(): CustomerAutoRefreshPref {
  try {
    if (typeof window === 'undefined') return { ...DEFAULT_CUSTOMER_AUTO_REFRESH };
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_CUSTOMER_AUTO_REFRESH };
    return sanitizeAutoRefreshPref(JSON.parse(raw) as Partial<CustomerAutoRefreshPref>);
  } catch {
    return { ...DEFAULT_CUSTOMER_AUTO_REFRESH };
  }
}

export function saveCustomerAutoRefreshPref(pref: CustomerAutoRefreshPref): CustomerAutoRefreshPref {
  const clean = sanitizeAutoRefreshPref(pref);
  try {
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(clean));
    }
  } catch {
    // Ignore storage quota errors
  }
  return clean;
}

export function formatCountdownArabic(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  if (safe < 60) return `${safe} ث`;
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  if (secs === 0) return `${mins} د`;
  return `${mins} د ${String(secs).padStart(2, '0')} ث`;
}

export const MIN_REFRESH_ORDER_GAP_MS = 10_000;

export function shouldThrottleRefreshOrder(
  lastOrderSentAtMs: number,
  nowMs: number,
  minGapMs: number = MIN_REFRESH_ORDER_GAP_MS
): boolean {
  if (!lastOrderSentAtMs || lastOrderSentAtMs <= 0) return false;
  return nowMs - lastOrderSentAtMs < minGapMs;
}
