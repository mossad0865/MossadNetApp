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

/**
 * Validates a /24 IPv4 subnet prefix (e.g. "192.168.88") and guarantees every octet
 * is 0..255 and the subnet falls strictly within private RFC1918 / CGNAT ranges
 * (blocking loopback 127.x, cloud metadata 169.254.x, and public internet ranges).
 */
export function validatePrivateSubnetPrefix(
  rawPrefix: unknown
): { ok: true; prefix: string } | { ok: false; error: string } {
  const prefix = String(rawPrefix ?? '').trim().replace(/\.$/, '');
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(prefix);
  if (!m) {
    return { ok: false, error: 'صيغة نطاق الشبكة غير صحيحة. مثال: 192.168.88' };
  }
  const octets = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return { ok: false, error: 'أرقام نطاق الشبكة يجب أن تكون بين 0 و 255.' };
  }
  const normalized = `${octets[0]}.${octets[1]}.${octets[2]}`;
  const kind = classifyIpAddress(`${normalized}.1`);
  if (kind !== 'private') {
    return {
      ok: false,
      error: 'يُسمح بمسح الشبكات الخاصة فقط (192.168.x أو 10.x أو 172.16-31.x أو 100.64-127.x).',
    };
  }
  return { ok: true, prefix: normalized };
}

/**
 * Lightweight bounded in-memory fixed-window rate limiter per client key (IP + route bucket).
 */
export class FixedWindowRateLimiter {
  private readonly hits = new Map<string, { count: number; resetAt: number }>();
  private readonly windowMs: number;
  private readonly maxHits: number;
  private readonly maxKeys: number;

  constructor(windowMs = 60_000, maxHits = 30, maxKeys = 2000) {
    this.windowMs = windowMs;
    this.maxHits = maxHits;
    this.maxKeys = maxKeys;
  }

  allow(key: string, now = Date.now()): { allowed: boolean; retryAfterSec: number } {
    if (this.hits.size >= this.maxKeys) {
      for (const [k, v] of this.hits.entries()) {
        if (now >= v.resetAt) this.hits.delete(k);
      }
      if (this.hits.size >= this.maxKeys) {
        const oldest = this.hits.keys().next().value;
        if (oldest) this.hits.delete(oldest);
      }
    }
    const existing = this.hits.get(key);
    if (!existing || now >= existing.resetAt) {
      this.hits.set(key, { count: 1, resetAt: now + this.windowMs });
      return { allowed: true, retryAfterSec: 0 };
    }
    if (existing.count >= this.maxHits) {
      return {
        allowed: false,
        retryAfterSec: Math.max(1, Math.ceil((existing.resetAt - now) / 1000)),
      };
    }
    existing.count += 1;
    return { allowed: true, retryAfterSec: 0 };
  }
}

const FIREBASE_CERTS_URL =
  'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com';

let cachedCerts: { certs: Record<string, string>; expiresAt: number } | null = null;

async function fetchGoogleFirebaseCerts(): Promise<Record<string, string>> {
  const now = Date.now();
  if (cachedCerts && now < cachedCerts.expiresAt) {
    return cachedCerts.certs;
  }
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 5000);
  try {
    const res = await fetch(FIREBASE_CERTS_URL, { signal: ctrl.signal });
    if (!res.ok) {
      throw new Error(`Failed loading Firebase certs (${res.status})`);
    }
    const certs = (await res.json()) as Record<string, string>;
    const cc = res.headers.get('cache-control') || '';
    const maxAgeMatch = /max-age=(\d+)/i.exec(cc);
    const maxAgeSec = maxAgeMatch ? Math.max(60, Math.min(86400, Number(maxAgeMatch[1]))) : 3600;
    cachedCerts = { certs, expiresAt: now + maxAgeSec * 1000 };
    return certs;
  } finally {
    clearTimeout(timer);
  }
}

function decodeBase64UrlJson(segment: string): Record<string, unknown> | null {
  try {
    const padLen = (4 - (segment.length % 4)) % 4;
    const base64 = segment.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat(padLen);
    const parsed = JSON.parse(Buffer.from(base64, 'base64').toString('utf8'));
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export interface VerifiedFirebaseToken {
  uid: string;
  email: string;
  emailVerified: boolean;
}

/**
 * Cryptographically verifies a Firebase Auth ID Token (RS256) against Google's
 * public X.509 certificates without requiring firebase-admin.
 */
export async function verifyFirebaseIdToken(
  idToken: string,
  expectedProjectId: string
): Promise<VerifiedFirebaseToken | null> {
  if (!idToken || typeof idToken !== 'string' || !expectedProjectId) return null;
  const parts = idToken.trim().split('.');
  if (parts.length !== 3) return null;

  const [headerB64, payloadB64, sigB64] = parts;
  const header = decodeBase64UrlJson(headerB64);
  const payload = decodeBase64UrlJson(payloadB64);
  if (!header || !payload) return null;
  if (header.alg !== 'RS256' || typeof header.kid !== 'string' || !header.kid) return null;

  const nowSec = Math.floor(Date.now() / 1000);
  const exp = Number(payload.exp);
  const iat = Number(payload.iat);
  const iss = String(payload.iss ?? '');
  const aud = String(payload.aud ?? '');
  const sub = String(payload.sub ?? '');

  if (!Number.isFinite(exp) || exp <= nowSec) return null;
  if (!Number.isFinite(iat) || iat > nowSec + 300) return null;
  if (aud !== expectedProjectId) return null;
  if (iss !== `https://securetoken.google.com/${expectedProjectId}`) return null;
  if (!sub || sub.length > 128) return null;

  try {
    const certs = await fetchGoogleFirebaseCerts();
    const pem = certs[header.kid];
    if (!pem) return null;

    const padLen = (4 - (sigB64.length % 4)) % 4;
    const sigBuf = Buffer.from(
      sigB64.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat(padLen),
      'base64'
    );
    const verified = crypto.verify(
      'RSA-SHA256',
      Buffer.from(`${headerB64}.${payloadB64}`, 'utf8'),
      pem,
      sigBuf
    );
    if (!verified) return null;

    return {
      uid: sub,
      email: typeof payload.email === 'string' ? payload.email.toLowerCase() : '',
      emailVerified: payload.email_verified === true,
    };
  } catch {
    return null;
  }
}

