/**
 * Utilities for parsing, computing, and formatting MikroTik User Manager v6/v7
 * package validity durations and expiry timestamps (`endTime`) in clear Arabic.
 */

const MONTH_MAP: Record<string, number> = {
  jan: 0,
  feb: 1,
  mar: 2,
  apr: 3,
  may: 4,
  jun: 5,
  jul: 6,
  aug: 7,
  sep: 8,
  oct: 9,
  nov: 10,
  dec: 11,
};

/**
 * Parses MikroTik duration strings (`4w2d`, `30d`, `1w`, `24h`, `30d 00:00:00`)
 * as well as Arabic/English labels (`30 يوم`, `7 أيام`, `1 شهر`, `1 month`) into total seconds.
 * Returns 0 if unlimited, zero, or unrecognized.
 */
export function parseMikrotikValidityToSeconds(raw: string | undefined | null): number {
  const s = String(raw || '').trim().toLowerCase();
  if (!s || s === 'unlimited' || s === '0s' || s === '0' || s === 'none' || s === 'غير محدود') {
    return 0;
  }

  let totalSec = 0;

  // 1. Standard MikroTik duration tokens: e.g. 4w2d3h15m10s or 30d
  const rosRe = /(\d+)\s*(w|d|h|m|s)(?![a-z])/gi;
  let match: RegExpExecArray | null;
  let foundRos = false;
  while ((match = rosRe.exec(s)) !== null) {
    foundRos = true;
    const val = Number(match[1]);
    const unit = match[2].toLowerCase();
    if (!Number.isFinite(val) || val <= 0) continue;
    if (unit === 'w') totalSec += val * 7 * 86400;
    else if (unit === 'd') totalSec += val * 86400;
    else if (unit === 'h') totalSec += val * 3600;
    else if (unit === 'm') totalSec += val * 60;
    else if (unit === 's') totalSec += val;
  }

  // Optional HH:MM:SS suffix (e.g. "30d 12:00:00" or "00:30:00")
  const hmsMatch = s.match(/(\d{1,2}):(\d{2}):(\d{2})/);
  if (hmsMatch) {
    foundRos = true;
    totalSec +=
      Number(hmsMatch[1]) * 3600 + Number(hmsMatch[2]) * 60 + Number(hmsMatch[3]);
  }
  if (foundRos && totalSec > 0) return totalSec;

  // 2. Arabic / English human labels ("30 يوم", "أسبوع", "شهر", "30 days", "1 month")
  const arabicOrEnglishNum = s.match(/(\d+)/);
  const qty = arabicOrEnglishNum ? Number(arabicOrEnglishNum[1]) : 1;
  if (s.includes('شهر') || s.includes('month')) {
    return Math.max(1, qty) * 30 * 86400;
  }
  if (s.includes('اسبوع') || s.includes('أسبوع') || s.includes('week')) {
    return Math.max(1, qty) * 7 * 86400;
  }
  if (s.includes('يوم') || s.includes('أيام') || s.includes('ايام') || s.includes('day')) {
    return Math.max(1, qty) * 86400;
  }
  if (s.includes('ساع') || s.includes('hour')) {
    return Math.max(1, qty) * 3600;
  }

  return 0;
}

/**
 * Formats a MikroTik validity string (`4w2d`, `30d`, `1w`, `unlimited`) into clean Arabic.
 */
export function formatPackageValidityArabic(raw: string | undefined | null): string {
  const s = String(raw || '').trim();
  if (!s) return '';
  const lower = s.toLowerCase();
  if (lower === 'unlimited' || lower === 'none' || lower === '0s' || lower === 'غير محدد') {
    return 'غير محدود';
  }
  const sec = parseMikrotikValidityToSeconds(s);
  if (sec <= 0) return s;

  const days = Math.floor(sec / 86400);
  const remHours = Math.floor((sec % 86400) / 3600);
  if (days >= 1 && remHours === 0) {
    if (days === 1) return 'يوم واحد';
    if (days === 2) return 'يومان';
    if (days <= 10) return `${days} أيام`;
    return `${days} يوم`;
  }
  if (days >= 1) {
    return `${days} يوم و ${remHours} ساعة`;
  }
  const hours = Math.floor(sec / 3600);
  if (hours >= 1) {
    if (hours === 1) return 'ساعة واحدة';
    if (hours === 2) return 'ساعتان';
    if (hours <= 10) return `${hours} ساعات`;
    return `${hours} ساعة`;
  }
  const mins = Math.max(1, Math.round(sec / 60));
  return `${mins} دقيقة`;
}

/**
 * Parses RouterOS v6/v7 and ISO date strings into a JS `Date` (local time).
 * Supports:
 * - `2026-12-28 14:30:00` or `2026-12-28 14:30`
 * - `dec/28/2026 14:30:00` or `Dec/28/2026`
 * - `2026-12-28T14:30:00.000Z` / ISO 8601
 * - `28/12/2026`
 */
export function parseRouterOsDate(raw: string | undefined | null): Date | null {
  const s = String(raw || '').trim();
  if (!s) return null;
  const lower = s.toLowerCase();
  if (
    lower === 'unlimited' ||
    lower === 'not-yet-running' ||
    lower === 'never' ||
    lower === 'none' ||
    lower === 'غير محدد'
  ) {
    return null;
  }

  // RouterOS v6 format: "dec/28/2026 14:30:00" or "dec/28/2026"
  const rosV6 = s.match(
    /^([a-z]{3})\/(\d{1,2})\/(\d{4})(?:[\sT]+(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/i
  );
  if (rosV6) {
    const m = MONTH_MAP[rosV6[1].toLowerCase()];
    if (m !== undefined) {
      const d = new Date(
        Number(rosV6[3]),
        m,
        Number(rosV6[2]),
        Number(rosV6[4] || 0),
        Number(rosV6[5] || 0),
        Number(rosV6[6] || 0)
      );
      if (!Number.isNaN(d.getTime())) return d;
    }
  }

  // RouterOS v7 format: "2026-12-28 14:30:00" or "2026-12-28 14:30" or "2026-12-28"
  const rosV7 = s.match(
    /^(\d{4})-(\d{2})-(\d{2})(?:[\sT]+(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/
  );
  if (rosV7) {
    const d = new Date(
      Number(rosV7[1]),
      Number(rosV7[2]) - 1,
      Number(rosV7[3]),
      Number(rosV7[4] || 23),
      Number(rosV7[5] || 59),
      Number(rosV7[6] || 0)
    );
    if (!Number.isNaN(d.getTime())) return d;
  }

  // DD/MM/YYYY
  const dmy = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (dmy) {
    const d = new Date(Number(dmy[3]), Number(dmy[2]) - 1, Number(dmy[1]), 23, 59, 0);
    if (!Number.isNaN(d.getTime())) return d;
  }

  // ISO / standard Date.parse fallback
  const ms = Date.parse(s);
  if (Number.isFinite(ms)) {
    return new Date(ms);
  }
  return null;
}

/**
 * Formats a `Date` as `YYYY-MM-DD HH:MM` in local time for consistent storage & display.
 */
export function formatDateTimeYmdHm(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(
    date.getHours()
  )}:${pad(date.getMinutes())}`;
}

/**
 * Computes the expected package expiry timestamp string (`YYYY-MM-DD HH:MM`) from `startDate`
 * plus the package validity duration (falls back to `fallbackDays` if validity is empty/unparsed).
 */
export function computeEndTimeFromValidity(
  validity: string | undefined | null,
  startDate: Date = new Date(),
  fallbackDays = 30
): string {
  const sec = parseMikrotikValidityToSeconds(validity);
  const lower = String(validity || '').trim().toLowerCase();
  if (sec <= 0 && (lower === 'unlimited' || lower === 'غير محدود')) {
    return '';
  }
  const effectiveSec = sec > 0 ? sec : fallbackDays > 0 ? fallbackDays * 86400 : 0;
  if (effectiveSec <= 0) return '';
  return formatDateTimeYmdHm(new Date(startDate.getTime() + effectiveSec * 1000));
}

export interface FormattedPackageExpiry {
  hasDate: boolean;
  dateLabel: string;
  remainingLabel: string;
  tone: 'ok' | 'warning' | 'expired' | 'neutral';
}

/**
 * Produces a user-friendly Arabic expiry summary + remaining countdown for the Customer Portal.
 */
export function formatPackageExpiryArabic(
  endTime: string | undefined | null,
  validity?: string | null,
  now: Date = new Date()
): FormattedPackageExpiry {
  const raw = String(endTime || '').trim();
  const lower = raw.toLowerCase();

  if (lower === 'not-yet-running') {
    const valAr = formatPackageValidityArabic(validity);
    return {
      hasDate: false,
      dateLabel: 'يبدأ عند أول اتصال',
      remainingLabel: valAr ? `المدة: ${valAr}` : 'بانتظار أول دخول',
      tone: 'neutral',
    };
  }
  if (lower === 'unlimited') {
    return {
      hasDate: false,
      dateLabel: 'مفتوحة (بدون تاريخ انتهاء)',
      remainingLabel: '',
      tone: 'ok',
    };
  }

  const parsed = parseRouterOsDate(raw);
  if (parsed) {
    const dateLabel = formatDateTimeYmdHm(parsed);
    const diffMs = parsed.getTime() - now.getTime();
    if (diffMs <= 0) {
      const agoDays = Math.floor(Math.abs(diffMs) / 86400_000);
      return {
        hasDate: true,
        dateLabel,
        remainingLabel:
          agoDays === 0
            ? 'انتهت اليوم'
            : agoDays === 1
              ? 'منتهية منذ يوم'
              : `منتهية منذ ${agoDays} يوم`,
        tone: 'expired',
      };
    }

    const totalHours = Math.ceil(diffMs / 3600_000);
    const daysLeft = Math.floor(diffMs / 86400_000);
    const hoursLeft = Math.floor((diffMs % 86400_000) / 3600_000);

    let remainingLabel: string;
    if (daysLeft >= 1) {
      if (daysLeft === 1) remainingLabel = hoursLeft > 0 ? `متبقي يوم و ${hoursLeft} س` : 'متبقي يوم واحد';
      else if (daysLeft === 2) remainingLabel = 'متبقي يومان';
      else if (daysLeft <= 10) remainingLabel = `متبقي ${daysLeft} أيام`;
      else remainingLabel = `متبقي ${daysLeft} يوم`;
    } else {
      remainingLabel = totalHours <= 1 ? 'متبقي أقل من ساعة' : `متبقي ${totalHours} ساعة`;
    }

    const tone: FormattedPackageExpiry['tone'] = daysLeft <= 3 ? 'warning' : 'ok';
    return {
      hasDate: true,
      dateLabel,
      remainingLabel,
      tone,
    };
  }

  // Raw non-empty non-date string (e.g. custom admin text)
  if (raw && raw !== 'غير محدد') {
    return {
      hasDate: true,
      dateLabel: raw,
      remainingLabel: '',
      tone: 'neutral',
    };
  }

  // No exact endTime -> fall back gracefully to package validity duration
  const valAr = formatPackageValidityArabic(validity);
  if (valAr && valAr !== 'غير محدود') {
    return {
      hasDate: false,
      dateLabel: `مدة الباقة: ${valAr}`,
      remainingLabel: 'يتحدث التاريخ تلقائياً عند التجديد',
      tone: 'neutral',
    };
  }
  return {
    hasDate: false,
    dateLabel: 'غير محدد',
    remainingLabel: '',
    tone: 'neutral',
  };
}
