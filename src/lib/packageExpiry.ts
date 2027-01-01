/**
 * Pure MikroTik User Manager (v6 & v7) package expiry date parser, duration converter,
 * and live remaining-days calculator for Customer & Admin dashboards.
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

const MS_PER_MINUTE = 60 * 1000;
const MS_PER_HOUR = 60 * MS_PER_MINUTE;
const MS_PER_DAY = 24 * MS_PER_HOUR;

function pad2(n: number): string {
  return String(Math.max(0, Math.floor(n))).padStart(2, '0');
}

function normalizeDigits(raw: string): string {
  return raw
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0));
}

export function isUnlimitedExpiryLiteral(raw: string | undefined | null): boolean {
  const clean = String(raw ?? '').trim().toLowerCase();
  return (
    clean === 'unlimited' ||
    clean === 'never' ||
    clean === 'infinity' ||
    clean === 'مفتوحة' ||
    clean === 'غير محدودة'
  );
}

/**
 * Parses MikroTik duration strings (e.g. "30d", "4w2d", "1w3d12:00:00", "18d12h30m",
 * "720h", "30 يوم", "أسبوع", "شهر") into milliseconds.
 * Returns null if unlimited, zero, or unparseable.
 */
export function parseMikrotikDurationMs(raw: string | undefined | null): number | null {
  const original = normalizeDigits(String(raw ?? '')).trim();
  if (!original) return null;
  const lower = original.toLowerCase();
  if (
    isUnlimitedExpiryLiteral(lower) ||
    lower === 'none' ||
    lower === '0' ||
    lower === '0s' ||
    lower === '00:00:00' ||
    lower === 'غير محدد'
  ) {
    return null;
  }

  // Arabic natural durations: "30 يوم", "7 أيام", "أسبوع", "أسبوعين", "شهر", "شهرين", "3 شهور"
  if (/^شهرين|شهران$/.test(lower)) return 60 * MS_PER_DAY;
  if (/^شهر(?:\s+واحد)?$/.test(lower)) return 30 * MS_PER_DAY;
  if (/^أسبوعين|اسبوعين|أسبوعان|اسبوعان$/.test(lower)) return 14 * MS_PER_DAY;
  if (/^أسبوع|اسبوع$/.test(lower)) return 7 * MS_PER_DAY;
  if (/^يومين|يومان$/.test(lower)) return 2 * MS_PER_DAY;
  if (/^يوم(?:\s+واحد)?$/.test(lower)) return MS_PER_DAY;
  if (/^ساعتين|ساعتان$/.test(lower)) return 2 * MS_PER_HOUR;
  if (/^ساعة(?:\s+واحدة)?|ساعه(?:\s+واحده)?$/.test(lower)) return MS_PER_HOUR;

  const arDays = lower.match(/^(\d+)\s*(?:يوم|أيام|ايام|يوماً|يوما)$/);
  if (arDays) {
    const n = Number.parseInt(arDays[1], 10);
    return n > 0 ? n * MS_PER_DAY : null;
  }
  const arWeeks = lower.match(/^(\d+)\s*(?:أسبوع|اسبوع|أسابيع|اسابيع)$/);
  if (arWeeks) {
    const n = Number.parseInt(arWeeks[1], 10);
    return n > 0 ? n * 7 * MS_PER_DAY : null;
  }
  const arMonths = lower.match(/^(\d+)\s*(?:شهر|شهور|أشهر|اشهر)$/);
  if (arMonths) {
    const n = Number.parseInt(arMonths[1], 10);
    return n > 0 ? n * 30 * MS_PER_DAY : null;
  }
  const arHours = lower.match(/^(\d+)\s*(?:ساعة|ساعه|ساعات)$/);
  if (arHours) {
    const n = Number.parseInt(arHours[1], 10);
    return n > 0 ? n * MS_PER_HOUR : null;
  }

  let totalMs = 0;
  let matchedAny = false;

  // Extract w/d/h/m/s units (e.g., "4w2d", "18d12h30m15s", "30d", "1w 2d 03:04:05")
  const unitRegex =
    /(\d+)\s*(weeks?|w|days?|d|hours?|h|minutes?|mins?|m|seconds?|secs?|s)(?![a-z])/gi;
  let rest = lower;
  let m: RegExpExecArray | null;
  while ((m = unitRegex.exec(lower)) !== null) {
    const val = Number.parseInt(m[1], 10);
    const unit = m[2].toLowerCase();
    if (!Number.isFinite(val)) continue;
    matchedAny = true;
    if (unit.startsWith('w')) totalMs += val * 7 * MS_PER_DAY;
    else if (unit.startsWith('d')) totalMs += val * MS_PER_DAY;
    else if (unit.startsWith('h')) totalMs += val * MS_PER_HOUR;
    else if (unit.startsWith('m')) totalMs += val * MS_PER_MINUTE;
    else if (unit.startsWith('s')) totalMs += val * 1000;
  }
  rest = rest.replace(unitRegex, ' ').trim();

  // Optional trailing HH:MM:SS clock component (MikroTik often formats "4w2d 00:00:00" or "18d05:30:00")
  const clockMatch = rest.match(/(\d{1,3}):(\d{2})(?::(\d{2}))?/);
  if (clockMatch) {
    const hh = Number.parseInt(clockMatch[1], 10);
    const mm = Number.parseInt(clockMatch[2], 10);
    const ss = Number.parseInt(clockMatch[3] || '0', 10);
    if (Number.isFinite(hh) && Number.isFinite(mm) && Number.isFinite(ss)) {
      totalMs += hh * MS_PER_HOUR + mm * MS_PER_MINUTE + ss * 1000;
      matchedAny = true;
    }
  }

  if (matchedAny && totalMs > 0) {
    return totalMs;
  }

  // Pure integer fallback (e.g., "30" -> 30 days)
  if (/^\d{1,4}$/.test(lower)) {
    const days = Number.parseInt(lower, 10);
    if (days > 0 && days <= 3650) return days * MS_PER_DAY;
  }

  return null;
}

/**
 * Parses MikroTik RouterOS v6/v7 & standard date strings into a valid local Date.
 * Supports:
 * - "dec/31/2026 23:59:00" or "dec/31/2026" (RouterOS v6/v7 classic format)
 * - "2026-12-31 23:59:00" or "2026-12-31" (RouterOS v7 ISO-like format)
 * - "2026-12-31T23:59:00Z" (ISO 8601)
 * - "2026/12/31" or "31/12/2026"
 */
export function parseMikrotikDate(raw: string | undefined | null): Date | null {
  const clean = normalizeDigits(String(raw ?? '')).trim();
  if (!clean) return null;
  const lower = clean.toLowerCase();
  if (
    isUnlimitedExpiryLiteral(lower) ||
    lower === 'none' ||
    lower === 'null' ||
    lower === 'undefined' ||
    lower === '0' ||
    lower === 'not known' ||
    lower === 'unknown' ||
    lower === 'not set' ||
    lower === 'n/a' ||
    lower === 'غير محدد' ||
    lower === '—' ||
    lower === '-'
  ) {
    return null;
  }

  // 1. MikroTik classic: "mmm/dd/yyyy" with optional "HH:MM(:SS)"
  const rosClassic = clean.match(
    /^([a-zA-Z]{3})\/(\d{1,2})\/(\d{4})(?:[\sT]+(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/
  );
  if (rosClassic) {
    const month = MONTH_MAP[rosClassic[1].toLowerCase()];
    const day = Number.parseInt(rosClassic[2], 10);
    const year = Number.parseInt(rosClassic[3], 10);
    const hh = rosClassic[4] ? Number.parseInt(rosClassic[4], 10) : 23;
    const mm = rosClassic[5] ? Number.parseInt(rosClassic[5], 10) : 59;
    const ss = rosClassic[6] ? Number.parseInt(rosClassic[6], 10) : 59;
    if (month !== undefined && day >= 1 && day <= 31 && year >= 2000 && year <= 2100) {
      const d = new Date(year, month, day, hh, mm, ss);
      if (!Number.isNaN(d.getTime())) return d;
    }
  }

  // 1b. Month-name with spaces: "mmm dd yyyy HH:MM(:SS)" or "dd mmm yyyy HH:MM(:SS)"
  const monthSpaceA = clean.match(
    /^([a-zA-Z]{3})[\s-]+(\d{1,2}),?[\s-]+(\d{4})(?:[\sT]+(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/
  );
  if (monthSpaceA) {
    const month = MONTH_MAP[monthSpaceA[1].toLowerCase()];
    const day = Number.parseInt(monthSpaceA[2], 10);
    const year = Number.parseInt(monthSpaceA[3], 10);
    const hh = monthSpaceA[4] ? Number.parseInt(monthSpaceA[4], 10) : 23;
    const mm = monthSpaceA[5] ? Number.parseInt(monthSpaceA[5], 10) : 59;
    const ss = monthSpaceA[6] ? Number.parseInt(monthSpaceA[6], 10) : 59;
    if (month !== undefined && day >= 1 && day <= 31 && year >= 2000 && year <= 2100) {
      const d = new Date(year, month, day, hh, mm, ss);
      if (!Number.isNaN(d.getTime())) return d;
    }
  }
  const monthSpaceB = clean.match(
    /^(\d{1,2})[\s-]+([a-zA-Z]{3})[\s-]+(\d{4})(?:[\sT]+(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/
  );
  if (monthSpaceB) {
    const day = Number.parseInt(monthSpaceB[1], 10);
    const month = MONTH_MAP[monthSpaceB[2].toLowerCase()];
    const year = Number.parseInt(monthSpaceB[3], 10);
    const hh = monthSpaceB[4] ? Number.parseInt(monthSpaceB[4], 10) : 23;
    const mm = monthSpaceB[5] ? Number.parseInt(monthSpaceB[5], 10) : 59;
    const ss = monthSpaceB[6] ? Number.parseInt(monthSpaceB[6], 10) : 59;
    if (month !== undefined && day >= 1 && day <= 31 && year >= 2000 && year <= 2100) {
      const d = new Date(year, month, day, hh, mm, ss);
      if (!Number.isNaN(d.getTime())) return d;
    }
  }

  // 2. YYYY-MM-DD, YYYY/MM/DD, or YYYY.MM.DD with optional HH:MM(:SS)
  const ymd = clean.match(
    /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[\sT]+(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/
  );
  if (ymd) {
    const year = Number.parseInt(ymd[1], 10);
    const month = Number.parseInt(ymd[2], 10) - 1;
    const day = Number.parseInt(ymd[3], 10);
    const hh = ymd[4] ? Number.parseInt(ymd[4], 10) : 23;
    const mm = ymd[5] ? Number.parseInt(ymd[5], 10) : 59;
    const ss = ymd[6] ? Number.parseInt(ymd[6], 10) : 59;
    if (month >= 0 && month <= 11 && day >= 1 && day <= 31 && year >= 2000 && year <= 2100) {
      const d = new Date(year, month, day, hh, mm, ss);
      if (!Number.isNaN(d.getTime())) return d;
    }
  }

  // 3. DD/MM/YYYY, DD-MM-YYYY, or DD.MM.YYYY with optional HH:MM(:SS)
  const dmy = clean.match(
    /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})(?:[\sT]+(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/
  );
  if (dmy) {
    const day = Number.parseInt(dmy[1], 10);
    const month = Number.parseInt(dmy[2], 10) - 1;
    const year = Number.parseInt(dmy[3], 10);
    const hh = dmy[4] ? Number.parseInt(dmy[4], 10) : 23;
    const mm = dmy[5] ? Number.parseInt(dmy[5], 10) : 59;
    const ss = dmy[6] ? Number.parseInt(dmy[6], 10) : 59;
    if (month >= 0 && month <= 11 && day >= 1 && day <= 31 && year >= 2000 && year <= 2100) {
      const d = new Date(year, month, day, hh, mm, ss);
      if (!Number.isNaN(d.getTime())) return d;
    }
  }

  // 4. Full ISO-8601 (with timezone offset or Z)
  if (/^\d{4}-\d{2}-\d{2}T/.test(clean)) {
    const parsed = new Date(clean);
    if (!Number.isNaN(parsed.getTime()) && parsed.getFullYear() >= 2000) {
      return parsed;
    }
  }

  return null;
}

/**
 * Canonical sortable timestamp stored in Firestore `portalProfiles.endTime`: "YYYY-MM-DD HH:mm:ss"
 */
export function formatExpiryTimestamp(date: Date): string {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(
    date.getHours()
  )}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`;
}

/**
 * Clean human-friendly expiry date string for Arabic/RTL cards: "YYYY/MM/DD"
 */
export function formatExpiryDateDisplay(date: Date): string {
  return `${date.getFullYear()}/${pad2(date.getMonth() + 1)}/${pad2(date.getDate())}`;
}

/**
 * Computes a canonical expiry timestamp string from a MikroTik/Arabic duration and base timestamp.
 */
export function computeEndTimeFromDuration(
  durationRaw: string | undefined | null,
  fromMs: number = Date.now()
): string | null {
  const durMs = parseMikrotikDurationMs(durationRaw);
  if (!durMs || durMs <= 0) return null;
  const target = new Date(fromMs + durMs);
  if (Number.isNaN(target.getTime())) return null;
  return formatExpiryTimestamp(target);
}

/**
 * Selects the best RouterOS v7 `/user-manager/user-profile` assignment per username
 * (case-insensitive) for active profile metadata AND computes the furthest combined
 * expiry (`endTime` / Till time) across all stacked active/running/waiting packages.
 *
 * - If a subscriber has 2–3 stacked packages in User Manager, the returned entry keeps
 *   the currently active profile name/state while setting `endTime` to the furthest
 *   expiry across all non-used/non-expired packages (including queued `waiting` packages
 *   whose profile validity extends an active end-time when `profileValidityByName` is supplied).
 * - If all rows for a user are `used`/`expired`, keeps the latest historical `endTime`.
 */
export function selectBestV7UserProfiles<
  T extends { user: string; profile: string; state?: string; endTime?: string }
>(
  rows: T[],
  profileValidityByName?: ReadonlyMap<string, string>
): Map<string, T> {
  const isFinishedState = (st: string): boolean =>
    st.includes('used') || st.includes('expired');

  const scoreRow = (row: T): number => {
    const st = String(row.state || '').trim().toLowerCase();
    const hasDate = Boolean(parseMikrotikDate(row.endTime));
    const isUnlimited = isUnlimitedExpiryLiteral(row.endTime);

    let score = 0;
    if (st === 'running-active') score += 100;
    else if (st === 'running' || st === 'active') score += 80;
    else if (st === 'waiting') score += 50;
    else if (isFinishedState(st)) score += 10;
    else score += 30;

    if (hasDate) score += 20;
    else if (isUnlimited) score += 5;
    return score;
  };

  const rowsByUser = new Map<string, T[]>();
  for (const row of rows) {
    const key = String(row.user || '').trim().toLowerCase();
    if (!key || !String(row.profile || '').trim()) continue;
    const list = rowsByUser.get(key);
    if (list) list.push(row);
    else rowsByUser.set(key, [row]);
  }

  const map = new Map<string, T>();
  for (const [key, userRows] of rowsByUser.entries()) {
    let best = userRows[0];
    let bestScore = scoreRow(best);
    for (let i = 1; i < userRows.length; i++) {
      const row = userRows[i];
      const nextScore = scoreRow(row);
      if (nextScore > bestScore) {
        best = row;
        bestScore = nextScore;
      } else if (nextScore === bestScore) {
        const prevDate = parseMikrotikDate(best.endTime);
        const nextDate = parseMikrotikDate(row.endTime);
        if (nextDate && (!prevDate || nextDate.getTime() >= prevDate.getTime())) {
          best = row;
        }
      }
    }

    // Compute furthest Till time across all active/running/waiting stacked packages
    const liveRows = userRows.filter(
      (r) => !isFinishedState(String(r.state || '').trim().toLowerCase())
    );
    const pool = liveRows.length > 0 ? liveRows : userRows;

    let maxDate: Date | null = null;
    let sawUnlimited = false;
    let queuedWaitingExtraMs = 0;

    for (const r of pool) {
      const rawEnd = String(r.endTime || '').trim();
      const st = String(r.state || '').trim().toLowerCase();
      if (isUnlimitedExpiryLiteral(rawEnd)) {
        sawUnlimited = true;
        continue;
      }
      const parsed = parseMikrotikDate(rawEnd);
      if (parsed) {
        if (!maxDate || parsed.getTime() > maxDate.getTime()) {
          maxDate = parsed;
        }
      } else if (st === 'waiting' && profileValidityByName) {
        const profKey = String(r.profile || '').trim().toLowerCase();
        const valStr = profileValidityByName.get(profKey);
        if (isUnlimitedExpiryLiteral(valStr)) {
          sawUnlimited = true;
        } else {
          const ms = parseMikrotikDurationMs(valStr);
          if (ms && ms > 0) queuedWaitingExtraMs += ms;
        }
      }
    }

    let combinedEndTime = best.endTime;
    if (sawUnlimited && !maxDate) {
      combinedEndTime = 'unlimited';
    } else if (sawUnlimited && liveRows.length > 0) {
      combinedEndTime = 'unlimited';
    } else if (maxDate) {
      const finalDate =
        queuedWaitingExtraMs > 0
          ? new Date(maxDate.getTime() + queuedWaitingExtraMs)
          : maxDate;
      combinedEndTime = formatExpiryTimestamp(finalDate);
    }

    map.set(key, { ...best, endTime: combinedEndTime });
  }
  return map;
}

/**
 * Picks the first concrete validity string from ordered candidates (skipping empty,
 * "none", "غير محدد", "0s", and "unlimited" when a real duration fallback exists).
 * Falls back to an "unlimited" literal only if no candidate specifies a concrete duration.
 */
export function pickEffectiveValidity(
  ...candidates: Array<string | null | undefined>
): string {
  let unlimitedFallback = '';
  for (const raw of candidates) {
    const clean = String(raw ?? '').trim();
    if (!clean) continue;
    const lower = clean.toLowerCase();
    if (lower === 'none' || clean === 'غير محدد' || lower === '0s' || lower === '0' || lower === '00:00:00') {
      continue;
    }
    if (isUnlimitedExpiryLiteral(clean)) {
      if (!unlimitedFallback) unlimitedFallback = clean;
      continue;
    }
    return clean;
  }
  return unlimitedFallback;
}

/**
 * Extracts the latest payment timestamp per username (lowercased) from RouterOS v6
 * `/tool/user-manager/payment/print` rows (retained for reporting utilities only;
 * no longer used to estimate package expiry).
 */
export function extractLatestV6PaymentByUser(
  paymentRows: Array<Record<string, unknown>>
): Map<string, Date> {
  const map = new Map<string, Date>();
  for (const pr of paymentRows || []) {
    const uKey = String(pr.user ?? pr.username ?? '').trim().toLowerCase();
    if (!uKey) continue;
    const rawTs = String(pr['trans-end'] ?? pr['trans-start'] ?? pr.time ?? '').trim();
    if (!rawTs) continue;
    const parsed = parseMikrotikDate(rawTs);
    if (!parsed) continue;
    const prev = map.get(uKey);
    if (!prev || parsed.getTime() > prev.getTime()) {
      map.set(uKey, parsed);
    }
  }
  return map;
}

/**
 * Extracts a normalized expiry timestamp from MikroTik User Manager data.
 * Priority:
 *  1. Direct MikroTik User Manager date fields (`till-time`, `credit-till-time`,
 *     RouterOS v7 `user-profile.endTime`, `actual-profile-end-time`, `end-time`, etc.).
 *  2. RouterOS v6 fallback: when direct `till-time` is omitted by v6 Binary API,
 *     if an approved `/tool/user-manager/payment` timestamp + finite profile `validity`
 *     exist and the user currently holds an active profile, compute `payment + validity`.
 */
export function resolveMikrotikUserEndTime(input: {
  userRow: Record<string, unknown>;
  v7UserProfile?: { endTime?: string; startTime?: string; state?: string } | null;
  profileValidity?: string;
  latestV6Payment?: Date | null;
  nowMs?: number;
}): string {
  const u = input.userRow || {};
  const str = (key: string): string => String(u[key] ?? '').trim();

  // 1. Direct MikroTik User Manager expiry fields — Till time / v7 end-time have top priority
  const directCandidates = [
    str('till-time'),
    str('credit-till-time'),
    String(input.v7UserProfile?.endTime ?? '').trim(),
    str('actual-profile-end-time'),
    str('active-profile-end-time'),
    str('profile-end-time'),
    str('end-time'),
    str('valid-until'),
    str('valid-till'),
    str('expire-time'),
    str('expires-at'),
  ].filter(Boolean);

  let sawUnlimited = false;
  for (const cand of directCandidates) {
    if (isUnlimitedExpiryLiteral(cand)) {
      sawUnlimited = true;
      continue;
    }
    const parsed = parseMikrotikDate(cand);
    if (parsed) {
      return formatExpiryTimestamp(parsed);
    }
  }

  if (sawUnlimited) return 'unlimited';

  // 2. RouterOS v6 Binary API fallback: latest payment timestamp + finite profile validity
  if (input.latestV6Payment && !input.v7UserProfile) {
    const actualProf = str('actual-profile') || str('profile');
    const validity = String(input.profileValidity ?? '').trim();
    if (actualProf && validity && !isUnlimitedExpiryLiteral(validity)) {
      const computed = computeEndTimeFromDuration(validity, input.latestV6Payment.getTime());
      if (computed) return computed;
    }
  }

  return '';
}

export type PackageExpiryStatus =
  | 'active'
  | 'expiring_soon'
  | 'expires_today'
  | 'expired'
  | 'unlimited'
  | 'unknown';

export interface PackageExpiryInfo {
  status: PackageExpiryStatus;
  date: Date | null;
  formattedDate: string;
  daysRemaining: number | null;
  headline: string;
  isEstimated: boolean;
  source: 'mikrotik' | 'renewal' | 'unlimited' | 'none';
  tone: 'emerald' | 'amber' | 'rose' | 'sky' | 'slate';
}

export function formatArabicRemainingDays(days: number): string {
  if (days <= 0) return 'تنتهي اليوم';
  if (days === 1) return 'باقي يوم واحد';
  if (days === 2) return 'باقي يومان';
  if (days >= 3 && days <= 10) return `باقي ${days} أيام`;
  return `باقي ${days} يوم`;
}

export function formatArabicExpiredDays(daysAgo: number): string {
  if (daysAgo <= 0) return 'منتهية اليوم';
  if (daysAgo === 1) return 'منتهية منذ يوم';
  if (daysAgo === 2) return 'منتهية منذ يومين';
  if (daysAgo >= 3 && daysAgo <= 10) return `منتهية منذ ${daysAgo} أيام`;
  return `منتهية منذ ${daysAgo} يوم`;
}

/**
 * Evaluates live remaining days & formatted expiry date for display in Customer & Admin UI.
 * Priority:
 *  1. Direct `endTime` (`Till time` / `end-time`) synced from MikroTik or recorded at renewal.
 *  2. Fallback when `endTime` is absent (common on RouterOS v6): compute from `renewedAt` + `validity`.
 */
export function evaluatePackageExpiry(input: {
  endTime?: string | null;
  validity?: string | null;
  renewedAt?: string | null;
  nowMs?: number;
}): PackageExpiryInfo {
  const nowMs = input.nowMs ?? Date.now();
  const rawEnd = String(input.endTime ?? '').trim();

  if (isUnlimitedExpiryLiteral(rawEnd)) {
    return {
      status: 'unlimited',
      date: null,
      formattedDate: 'غير محددة المدة',
      daysRemaining: null,
      headline: 'باقة مفتوحة المدة',
      isEstimated: false,
      source: 'unlimited',
      tone: 'sky',
    };
  }

  let resolvedDate = parseMikrotikDate(rawEnd);
  let isEstimated = false;
  let source: PackageExpiryInfo['source'] = resolvedDate ? 'mikrotik' : 'none';

  // Fallback for RouterOS v6 when MikroTik did not expose Till time: derive from approved renewal + validity
  if (!resolvedDate && input.renewedAt) {
    const rawValidity = String(input.validity ?? '').trim();
    if (!isUnlimitedExpiryLiteral(rawValidity)) {
      const renewedDate = parseMikrotikDate(input.renewedAt);
      const durMs = parseMikrotikDurationMs(rawValidity || '30d');
      if (renewedDate && durMs && durMs > 0) {
        resolvedDate = new Date(renewedDate.getTime() + durMs);
        isEstimated = true;
        source = 'renewal';
      }
    }
  }

  if (!resolvedDate) {
    if (isUnlimitedExpiryLiteral(input.validity)) {
      return {
        status: 'unlimited',
        date: null,
        formattedDate: 'غير محددة المدة',
        daysRemaining: null,
        headline: 'باقة مفتوحة المدة',
        isEstimated: false,
        source: 'unlimited',
        tone: 'sky',
      };
    }
    return {
      status: 'unknown',
      date: null,
      formattedDate: 'غير محدد',
      daysRemaining: null,
      headline: 'غير محدد',
      isEstimated: false,
      source: 'none',
      tone: 'slate',
    };
  }

  const diffMs = resolvedDate.getTime() - nowMs;
  const formattedDate = formatExpiryDateDisplay(resolvedDate);

  // Compare local calendar dates consistently for both expired and active packages
  const nowDate = new Date(nowMs);
  const startOfToday = new Date(
    nowDate.getFullYear(),
    nowDate.getMonth(),
    nowDate.getDate()
  ).getTime();
  const startOfExpiryDay = new Date(
    resolvedDate.getFullYear(),
    resolvedDate.getMonth(),
    resolvedDate.getDate()
  ).getTime();
  const calendarDaysDiff = Math.round((startOfExpiryDay - startOfToday) / MS_PER_DAY);

  if (diffMs < 0) {
    const daysAgo = Math.max(0, -calendarDaysDiff);
    return {
      status: 'expired',
      date: resolvedDate,
      formattedDate,
      daysRemaining: daysAgo > 0 ? -daysAgo : 0,
      headline: formatArabicExpiredDays(daysAgo),
      isEstimated,
      source,
      tone: 'rose',
    };
  }

  if (calendarDaysDiff <= 0) {
    return {
      status: 'expires_today',
      date: resolvedDate,
      formattedDate,
      daysRemaining: 0,
      headline: 'تنتهي اليوم',
      isEstimated,
      source,
      tone: 'amber',
    };
  }

  const isSoon = calendarDaysDiff <= 5;
  return {
    status: isSoon ? 'expiring_soon' : 'active',
    date: resolvedDate,
    formattedDate,
    daysRemaining: calendarDaysDiff,
    headline: formatArabicRemainingDays(calendarDaysDiff),
    isEstimated,
    source,
    tone: isSoon ? 'amber' : 'emerald',
  };
}

/**
 * Formats MikroTik validity strings (e.g., "4w2d", "30d", "1w", "24h", "unlimited")
 * into clean Arabic labels for Customer & Admin UI cards.
 */
export function formatMikrotikValidityArabic(raw: string | undefined | null): string {
  const clean = String(raw ?? '').trim();
  if (!clean) return '';
  if (isUnlimitedExpiryLiteral(clean)) return 'مفتوحة';
  if (clean.toLowerCase() === 'none' || clean === 'غير محدد' || clean === '0s' || clean === '0') {
    return '';
  }
  const ms = parseMikrotikDurationMs(clean);
  if (!ms || ms <= 0) return clean;
  const totalHours = Math.round(ms / MS_PER_HOUR);
  if (totalHours < 24) {
    if (totalHours <= 1) return 'ساعة واحدة';
    if (totalHours === 2) return 'ساعتان';
    if (totalHours <= 10) return `${totalHours} ساعات`;
    return `${totalHours} ساعة`;
  }
  const days = Math.round(ms / MS_PER_DAY);
  if (days === 1) return 'يوم واحد';
  if (days === 2) return 'يومان';
  if (days <= 10) return `${days} أيام`;
  return `${days} يوم`;
}
