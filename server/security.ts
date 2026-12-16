import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import net from 'node:net';

export interface HostValidationResult {
  ok: boolean;
  host?: string;
  error?: string;
  isPrivateLan?: boolean;
}

export interface ParsedUserManUrl {
  ok: boolean;
  error?: string;
  protocol?: 'http:' | 'https:';
  host?: string;
  port?: number;
  basePath?: string;
  origin?: string;
  normalizedUrl?: string;
}

const HOSTNAME_RE = /^[a-zA-Z0-9.-]{1,253}$/;
const IPV4_RE = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

function parseIpv4(ip: string): number[] | null {
  const m = IPV4_RE.exec(ip);
  if (!m) return null;
  const parts = [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])];
  if (parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) return null;
  return parts;
}

export function classifyIpAddress(ip: string): 'loopback' | 'metadata' | 'private' | 'reserved' | 'public' {
  const clean = ip.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (clean === '::1' || clean === '::' || clean.startsWith('::ffff:127.')) return 'loopback';

  const v4Mapped = clean.startsWith('::ffff:') ? clean.slice(7) : clean;
  const v4 = parseIpv4(v4Mapped);
  if (v4) {
    const [a, b] = v4;
    if (a === 127) return 'loopback';
    if (a === 0) return 'reserved';
    if (a === 169 && b === 254) return 'metadata';
    if (a === 10) return 'private';
    if (a === 172 && b >= 16 && b <= 31) return 'private';
    if (a === 192 && b === 168) return 'private';
    if (a === 100 && b >= 64 && b <= 127) return 'private'; // CGNAT
    if (a >= 224) return 'reserved';
    return 'public';
  }

  if (net.isIPv6(clean)) {
    if (clean.startsWith('fe80:') || clean.startsWith('fe9') || clean.startsWith('fea') || clean.startsWith('feb')) {
      return 'metadata';
    }
    if (clean.startsWith('fc') || clean.startsWith('fd')) {
      return 'private';
    }
    if (clean.startsWith('ff')) {
      return 'reserved';
    }
    return 'public';
  }

  return 'reserved';
}

export function validateTargetHost(rawHost: string, allowPrivateLan = false): HostValidationResult {
  const host = String(rawHost ?? '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!host || host.length > 253) {
    return { ok: false, error: 'يرجى إدخال عنوان IP أو نطاق صحيح لجهاز الميكروتيك.' };
  }
  if (/[\s/@:?#\\]/.test(host)) {
    return { ok: false, error: 'عنوان الجهاز يحتوي على رموز غير مسموح بها. أدخل IP أو اسم النطاق فقط.' };
  }

  // Always block loopback and cloud metadata hostnames
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host === 'metadata.google.internal' ||
    host === 'metadata' ||
    host.endsWith('.internal')
  ) {
    return { ok: false, error: 'غير مسموح بالاتصال بعناوين داخلية للخادم أو عناوين metadata.' };
  }

  if (net.isIP(host)) {
    const kind = classifyIpAddress(host);
    if (kind === 'loopback' || kind === 'metadata' || kind === 'reserved') {
      return { ok: false, error: 'عنوان IP محظور لأسباب أمنية (Loopback أو Metadata).' };
    }
    if (kind === 'private' && !allowPrivateLan) {
      return {
        ok: false,
        isPrivateLan: true,
        error:
          'العنوان ' +
          host +
          ' هو عنوان شبكة داخلية (LAN) لا يمكن للسيرفر السحابي الوصول إليه مباشرة. استخدم عنوان IP العام أو MikroTik Cloud DDNS (*.sn.mynetname.net)، أو شغّل الجسر المحلي (Local Agent Bridge) على جهازك داخل الشبكة.',
      };
    }
    return { ok: true, host };
  }

  if (!HOSTNAME_RE.test(host) || !host.includes('.') || host.startsWith('.') || host.endsWith('.')) {
    return { ok: false, error: 'صيغة اسم النطاق أو عنوان IP غير صحيحة.' };
  }

  return { ok: true, host };
}

export async function validateAndResolveHost(
  rawHost: string,
  allowPrivateLan = false
): Promise<HostValidationResult & { resolvedIp?: string }> {
  const basic = validateTargetHost(rawHost, allowPrivateLan);
  if (!basic.ok || !basic.host) return basic;

  if (net.isIP(basic.host)) {
    return { ok: true, host: basic.host, resolvedIp: basic.host };
  }

  try {
    const records = await dns.lookup(basic.host, { all: true });
    if (!records.length) {
      return { ok: false, error: 'تعذر حل اسم النطاق (DNS) للجهاز المحدد.' };
    }
    for (const rec of records) {
      const kind = classifyIpAddress(rec.address);
      if (kind === 'loopback' || kind === 'metadata' || kind === 'reserved') {
        return { ok: false, error: 'النطاق يشير إلى عنوان محظور لأسباب أمنية.' };
      }
      if (kind === 'private' && !allowPrivateLan) {
        return {
          ok: false,
          isPrivateLan: true,
          error:
            'النطاق يشير إلى عنوان شبكة محلية (' +
            rec.address +
            '). شغّل الجسر المحلي (Local Agent Bridge) على حاسوبك المتصل بنفس شبكة الميكروتيك أو استخدم عنوان IP عام.',
        };
      }
    }
    return { ok: true, host: basic.host, resolvedIp: records[0].address };
  } catch {
    return { ok: false, error: 'تعذر الوصول إلى النطاق عبر DNS. تحقق من صحة العنوان.' };
  }
}

export function parseUserManagerUrl(rawUrl: string): ParsedUserManUrl {
  const trimmed = String(rawUrl ?? '').trim();
  if (!trimmed || trimmed.length > 512) {
    return { ok: false, error: 'يرجى إدخال رابط اليوزر مانجر أو عنوان الراوتر.' };
  }

  const withScheme = /^https?:\/\//i.test(trimmed)
    ? trimmed
    : trimmed.includes('://')
      ? trimmed
      : `http://${trimmed}`;

  let parsed: URL;
  try {
    parsed = new URL(withScheme);
  } catch {
    return { ok: false, error: 'صيغة رابط اليوزر مانجر غير صحيحة. مثال: http://197.x.x.x:8080/userman' };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, error: 'يُسمح فقط ببروتوكول http أو https لرابط اليوزر مانجر.' };
  }

  if (parsed.username || parsed.password) {
    return { ok: false, error: 'لا تضع اسم المستخدم أو كلمة المرور داخل الرابط؛ أدخلهما في الحقول المخصصة.' };
  }

  const port = parsed.port ? Number(parsed.port) : parsed.protocol === 'https:' ? 443 : 80;
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return { ok: false, error: 'رقم المنفذ (Port) في الرابط غير صالح.' };
  }

  const basePath = parsed.pathname && parsed.pathname !== '/' ? parsed.pathname.replace(/\/+$/, '') : '/userman';

  return {
    ok: true,
    protocol: parsed.protocol,
    host: parsed.hostname.toLowerCase(),
    port,
    basePath,
    origin: `${parsed.protocol}//${parsed.hostname}${parsed.port ? `:${parsed.port}` : ''}`,
    normalizedUrl: `${parsed.protocol}//${parsed.hostname}${parsed.port ? `:${parsed.port}` : ''}${basePath}`,
  };
}

export function validatePort(rawPort: unknown, fallback: number): number | null {
  if (rawPort === undefined || rawPort === null || rawPort === '') return fallback;
  const num = Number(rawPort);
  if (!Number.isInteger(num) || num < 1 || num > 65535) return null;
  return num;
}

export function sanitizeText(value: unknown, maxLen = 128): string {
  return String(value ?? '')
    .replace(/[\r\n\0]/g, ' ')
    .trim()
    .slice(0, maxLen);
}

export function allowPrivateLanFromEnv(): boolean {
  return process.env.NETWATCH_ALLOW_PRIVATE_LAN === 'true';
}

interface StoredSession<T> {
  data: T;
  expiresAt: number;
}

export class EphemeralSessionStore<T> {
  private readonly store = new Map<string, StoredSession<T>>();
  private readonly ttlMs: number;
  private readonly maxSessions: number;

  constructor(ttlMs = 30 * 60_000, maxSessions = 200) {
    this.ttlMs = ttlMs;
    this.maxSessions = maxSessions;
  }

  create(data: T): string {
    this.prune();
    if (this.store.size >= this.maxSessions) {
      const oldestKey = this.store.keys().next().value;
      if (oldestKey) this.store.delete(oldestKey);
    }
    const token = crypto.randomBytes(32).toString('hex');
    this.store.set(token, { data, expiresAt: Date.now() + this.ttlMs });
    return token;
  }

  get(token: string | null | undefined): T | null {
    if (!token || typeof token !== 'string' || token.length < 32) return null;
    const entry = this.store.get(token);
    if (!entry) return null;
    if (Date.now() > entry.expiresAt) {
      this.store.delete(token);
      return null;
    }
    entry.expiresAt = Date.now() + this.ttlMs;
    return entry.data;
  }

  delete(token: string | null | undefined): void {
    if (token) this.store.delete(token);
  }

  prune(): void {
    const now = Date.now();
    for (const [k, v] of this.store.entries()) {
      if (now > v.expiresAt) this.store.delete(k);
    }
  }
}

export function extractBearerToken(authHeader: string | undefined): string | null {
  if (!authHeader || !authHeader.startsWith('Bearer ')) return null;
  const token = authHeader.slice(7).trim();
  return token.length >= 32 ? token : null;
}

export function generateVoucherCodes(
  count: number,
  prefix: string,
  length: number
): Array<{ username: string; password: string }> {
  const safeCount = Math.max(1, Math.min(100, Math.floor(count)));
  const safeLen = Math.max(4, Math.min(16, Math.floor(length)));
  const cleanPrefix = prefix.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 12);
  const alphabet = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
  const result: Array<{ username: string; password: string }> = [];
  const used = new Set<string>();

  const randomStr = (len: number): string => {
    const bytes = crypto.randomBytes(len);
    let out = '';
    for (let i = 0; i < len; i++) {
      out += alphabet[bytes[i] % alphabet.length];
    }
    return out;
  };

  while (result.length < safeCount) {
    const user = `${cleanPrefix}${randomStr(safeLen)}`;
    if (used.has(user)) continue;
    used.add(user);
    const pass = randomStr(Math.max(4, Math.min(8, safeLen)));
    result.push({ username: user, password: pass });
  }
  return result;
}
