import type { UserManSnapshot, UserManUser } from '../data/mikrotikDemo';
import type { PortalConfig, PortalProfile } from '../types/netwatch';
import {
  formatExpiryTimestamp,
  isUnlimitedExpiryLiteral,
  parseMikrotikDate,
} from './packageExpiry';

const PORTAL_KEY_PEPPER = 'mousaad-network-portal-v1';

export const DEFAULT_PORTAL_CONFIG: PortalConfig = {
  wispName: 'Mossad Net',
  supportPhone: '',
  routerHost: '10.10.10.1',
  routerApiPort: 8728,
  usermanUrl: 'http://10.10.10.1/userman',
  customerPortalUrl: 'http://10.10.10.1/user',
  defaultPasswordMode: 'fixed',
  defaultFixedPassword: '0000',
};

/**
 * Converts Arabic-Indic (٠-٩) and Extended Arabic-Indic (۰-۹) numerals to ASCII 0-9.
 */
export function normalizeArabicDigits(input: string): string {
  return String(input || '')
    .replace(/[\u0660-\u0669]/g, (c) => String(c.charCodeAt(0) - 0x0660))
    .replace(/[\u06F0-\u06F9]/g, (c) => String(c.charCodeAt(0) - 0x06f0));
}

/**
 * Normalizes a phone number or username identifier for consistent customer login lookup.
 * - Converts Arabic numerals to ASCII.
 * - If the value looks like a phone number (mostly digits/+/-), strips spaces, dashes, parens, and leading +2 / 002 Egyptian country prefix to local 01... format when applicable.
 * - Otherwise trims and lowercases as a username.
 */
export function normalizePortalIdentifier(raw: string): string {
  const ascii = normalizeArabicDigits(raw).trim();
  if (!ascii) return '';
  const strippedPhone = ascii.replace(/[\s\-().]+/g, '');
  if (/^\+?\d{6,16}$/.test(strippedPhone)) {
    let digits = strippedPhone.replace(/^\+/, '');
    if (digits.startsWith('0020') && digits.length >= 13) {
      digits = '0' + digits.slice(4);
    } else if (digits.startsWith('20') && digits.length === 12 && digits.startsWith('201')) {
      digits = '0' + digits.slice(2);
    }
    return digits;
  }
  return ascii.toLowerCase();
}

/**
 * Pure TypeScript FIPS 180-4 SHA-256 implementation returning 64-char lowercase hex.
 * Works identically across HTTPS browsers, HTTP LAN WebViews (where crypto.subtle may be absent),
 * Capacitor Android, and Node.js tests.
 */
export function sha256Hex(message: string): string {
  const utf8 = new TextEncoder().encode(message);
  const bitLen = utf8.length * 8;
  const paddedLen = Math.ceil((utf8.length + 9) / 64) * 64;
  const bytes = new Uint8Array(paddedLen);
  bytes.set(utf8);
  bytes[utf8.length] = 0x80;

  const view = new DataView(bytes.buffer);
  const highBits = Math.floor(bitLen / 0x100000000);
  const lowBits = bitLen >>> 0;
  view.setUint32(paddedLen - 8, highBits, false);
  view.setUint32(paddedLen - 4, lowBits, false);

  const K = new Uint32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
  ]);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const w = new Uint32Array(64);
  const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n));

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + K[i] + w[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((v) => v.toString(16).padStart(8, '0'))
    .join('');
}

/**
 * Derives a deterministic 48-character lowercase hex Firestore document key
 * from the normalized phone/username + portal login password.
 */
export function computePortalAccessKey(identifier: string, password: string): string {
  const normId = normalizePortalIdentifier(identifier);
  const normPass = normalizeArabicDigits(password).trim();
  if (!normId || !normPass) return '';
  return sha256Hex(`${PORTAL_KEY_PEPPER}:${normId}:${normPass}`).slice(0, 48);
}

/**
 * Validates and normalizes a MikroTik customer portal URL (strictly http:// or https://).
 * Blocks javascript:, data:, or malformed schemes.
 */
export function sanitizePortalUrl(rawUrl: string | undefined, fallback = 'http://10.10.10.1/user'): string {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) return fallback;
  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`;
  try {
    const parsed = new URL(withScheme);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return fallback;
    }
    return parsed.toString().replace(/\/$/, '');
  } catch {
    return fallback;
  }
}

/**
 * Computes the customer's portal login password based on admin config.
 */
export function resolveCustomerPortalPassword(
  umUsername: string,
  config: PortalConfig,
  customPassword?: string
): { password: string; hint: string } {
  if (customPassword && customPassword.trim()) {
    return { password: normalizeArabicDigits(customPassword).trim(), hint: 'مخصص' };
  }
  if (config.defaultPasswordMode === 'username') {
    return { password: umUsername.trim(), hint: 'اسم المستخدم' };
  }
  const fixed = normalizeArabicDigits(config.defaultFixedPassword || '0000').trim() || '0000';
  return { password: fixed, hint: `موحد (${fixed})` };
}

/**
 * Converts a MikroTik User Manager subscriber + snapshot into a Firestore-ready PortalProfile.
 */
export function buildPortalProfileFromUserMan(
  user: UserManUser,
  snapshot: UserManSnapshot,
  config: PortalConfig,
  overridePhone?: string,
  overridePortalPassword?: string
): PortalProfile {
  const rawPhone = overridePhone !== undefined ? overridePhone : user.phone || '';
  const phone = normalizePortalIdentifier(rawPhone);
  const loginIdentifier = phone || normalizePortalIdentifier(user.name);
  const { password: portalPass, hint } = resolveCustomerPortalPassword(
    user.name,
    config,
    overridePortalPassword
  );
  const accessKey = computePortalAccessKey(loginIdentifier, portalPass);

  const prof = snapshot.profiles.find((p) => p.name === user.profile);
  const activeSession = snapshot.sessions.find((s) => s.user === user.name && s.active);
  const fullName =
    user.fullName?.trim() ||
    [user.firstName, user.lastName].filter(Boolean).join(' ').trim() ||
    user.name;

  const status: PortalProfile['status'] = user.disabled
    ? 'disabled'
    : user.state === 'expired'
      ? 'expired'
      : 'active';

  const safeCustomerId = `cust_${user.name.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64) || 'user'}`;

  return {
    accessKey,
    customerId: safeCustomerId,
    phone: phone.slice(0, 32),
    fullName: fullName.slice(0, 120),
    location: (user.location || '').slice(0, 160),
    comment: (user.comment || '').slice(0, 200),
    umUsername: user.name.slice(0, 80),
    umPassword: (user.password || '').slice(0, 80),
    portalUrl: sanitizePortalUrl(config.customerPortalUrl),
    wispName: (config.wispName || 'Mossad Net').slice(0, 80),
    supportPhone: (config.supportPhone || '').slice(0, 32),
    profile: String(user.profile || prof?.name || '').slice(0, 80),
    rateLimit: String(user.rateLimit || prof?.rateLimit || '').slice(0, 64),
    price: prof?.price != null ? String(prof.price).slice(0, 32) : '',
    validity: String(prof?.validity || user.uptimeLimit || '').slice(0, 48),
    endTime: String(user.endTime || '').slice(0, 64),
    downloadUsed: Math.max(0, Number(user.downloadUsed) || 0),
    uploadUsed: Math.max(0, Number(user.uploadUsed) || 0),
    transferLimit: Math.max(0, Number(user.transferLimit || prof?.transferLimit || 0) || 0),
    uptimeUsed: String(user.uptimeUsed || '0s').slice(0, 64),
    uptimeLimit: String(user.uptimeLimit || prof?.uptimeLimit || '').slice(0, 64),
    status,
    online: Boolean(activeSession),
    framedIp: (activeSession?.framedIp || '').slice(0, 45),
    portalPassword: portalPass.slice(0, 32),
    portalPasswordHint: hint.slice(0, 32),
    enabled: true,
    lastSyncedAt: new Date().toISOString(),
  };
}

export interface LivePortalUsage {
  profile?: string;
  downloadUsed?: number;
  uploadUsed?: number;
  totalUsed?: number;
  transferLimit?: number;
  uptimeUsed?: string;
  uptimeLeft?: string;
  endTime?: string;
  online?: boolean;
}

/**
 * Parses human-readable byte sizes from MikroTik /user HTML (e.g. "12.5 GiB", "450.2 MB", "1024 KiB", "500 B").
 */
export function parseHumanBytes(raw: string): number | undefined {
  const m = String(raw || '')
    .trim()
    .match(/([\d.,]+)\s*(TiB|TB|GiB|GB|MiB|MB|KiB|KB|B)\b/i);
  if (!m) return undefined;
  const value = parseFloat(m[1].replace(/,/g, ''));
  if (!Number.isFinite(value) || value < 0) return undefined;
  const unit = m[2].toLowerCase();
  if (unit === 'tib' || unit === 'tb') return Math.round(value * 1024 ** 4);
  if (unit === 'gib' || unit === 'gb') return Math.round(value * 1024 ** 3);
  if (unit === 'mib' || unit === 'mb') return Math.round(value * 1024 ** 2);
  if (unit === 'kib' || unit === 'kb') return Math.round(value * 1024);
  return Math.round(value);
}

/**
 * Inspects a MikroTik User Manager `/user` HTML login page to discover the form action URL,
 * username/password input names, and any hidden inputs (e.g. `subs` / `public-id`).
 */
export function extractMikrotikLoginForm(
  html: string,
  baseUrl: string
): {
  actionUrl: string;
  userField: string;
  passField: string;
  hiddenFields: Record<string, string>;
} {
  const result = {
    actionUrl: baseUrl,
    userField: 'login',
    passField: 'password',
    hiddenFields: {} as Record<string, string>,
  };
  const text = String(html || '');
  if (!text) return result;

  const formMatch = text.match(/<form\b[^>]*>([\s\S]*?)<\/form>/i);
  const formTagMatch = text.match(/<form\b([^>]*)>/i);
  const formBody = formMatch ? formMatch[1] : text;

  if (formTagMatch) {
    const actionMatch = formTagMatch[1].match(/\baction\s*=\s*["']([^"']+)["']/i);
    if (actionMatch && actionMatch[1].trim()) {
      try {
        result.actionUrl = new URL(actionMatch[1].trim(), baseUrl).toString();
      } catch {
        result.actionUrl = baseUrl;
      }
    }
  }

  let foundUserField = false;
  let foundPassField = false;
  const inputRegex = /<input\b([^>]*)>/gi;
  let m: RegExpExecArray | null;
  while ((m = inputRegex.exec(formBody)) !== null) {
    const attrs = m[1];
    const typeM = attrs.match(/\btype\s*=\s*["']?([^"'\s>]+)["']?/i);
    const nameM = attrs.match(/\bname\s*=\s*["']([^"']+)["']/i);
    const valM = attrs.match(/\bvalue\s*=\s*["']([^"']*)["']/i);
    if (!nameM) continue;
    const type = (typeM?.[1] || 'text').toLowerCase();
    const name = nameM[1].trim();
    const value = valM?.[1] ?? '';

    if (type === 'hidden') {
      result.hiddenFields[name] = value;
    } else if (type === 'password' && !foundPassField) {
      result.passField = name;
      foundPassField = true;
    } else if ((type === 'text' || type === 'email' || type === '') && !foundUserField) {
      result.userField = name;
      foundUserField = true;
    }
  }

  return result;
}

/**
 * Extracts live subscriber usage metrics & authoritative Till time from MikroTik User Manager
 * v6 `/user` HTML or v7 `/um` JSON response. Never estimates expiry from remaining duration.
 */
export function parseMikrotikUserPortalResponse(body: string): {
  authenticated: boolean;
  usage: LivePortalUsage;
} {
  const text = String(body || '');
  if (!text.trim()) {
    return { authenticated: false, usage: {} };
  }

  // Try JSON first (RouterOS v7 /um API)
  if (text.trim().startsWith('{') || text.trim().startsWith('[')) {
    try {
      const json = JSON.parse(text);
      const list = Array.isArray(json) ? json : [json];
      const obj = list[0];
      if (obj && typeof obj === 'object') {
        const usage: LivePortalUsage = {};
        if (obj.profile || obj['actual-profile']) usage.profile = String(obj.profile || obj['actual-profile']);
        if (obj['download-used'] != null) usage.downloadUsed = Number(obj['download-used']) || 0;
        if (obj['upload-used'] != null) usage.uploadUsed = Number(obj['upload-used']) || 0;
        if (obj['uptime-used']) usage.uptimeUsed = String(obj['uptime-used']);

        // Direct User Manager date fields — Till time first, picking furthest valid date across array items
        let maxDate: Date | null = null;
        let sawUnlimited = false;
        for (const item of list) {
          if (!item || typeof item !== 'object') continue;
          const candidates = [
            item['till-time'],
            item['credit-till-time'],
            item['end-time'],
            item['actual-profile-end-time'],
            item['valid-until'],
            item['valid-till'],
          ];
          for (const rawEnd of candidates) {
            if (rawEnd == null) continue;
            const s = String(rawEnd).trim();
            if (!s) continue;
            if (isUnlimitedExpiryLiteral(s)) {
              sawUnlimited = true;
              continue;
            }
            const parsedEnd = parseMikrotikDate(s);
            if (parsedEnd && (!maxDate || parsedEnd.getTime() > maxDate.getTime())) {
              maxDate = parsedEnd;
              break;
            }
          }
        }
        if (maxDate) {
          usage.endTime = formatExpiryTimestamp(maxDate);
        } else if (sawUnlimited) {
          usage.endTime = 'unlimited';
        }

        if (obj['transfer-limit'] != null) usage.transferLimit = Number(obj['transfer-limit']) || 0;
        if (
          usage.downloadUsed != null ||
          usage.uploadUsed != null ||
          usage.profile ||
          usage.endTime
        ) {
          return { authenticated: true, usage };
        }
      }
    } catch {
      // fall through to HTML parser
    }
  }

  // Detect unauthenticated MikroTik /user login screen
  const lower = text.toLowerCase();
  const looksLikeLoginForm =
    (lower.includes('name="password"') || lower.includes("name='password'") || lower.includes('type="password"')) &&
    !lower.includes('logout') &&
    !lower.includes('sign out') &&
    !lower.includes('till time') &&
    !lower.includes('download used') &&
    !lower.includes('uptime used');

  if (looksLikeLoginForm) {
    return { authenticated: false, usage: {} };
  }

  const usage: LivePortalUsage = {};
  let bestTillDate: Date | null = null;
  let bestFallbackEndDate: Date | null = null;
  let sawTillUnlimited = false;
  let sawFallbackUnlimited = false;

  const considerExpiryValue = (val: string, isTillTime: boolean) => {
    const clean = val.replace(/\s+/g, ' ').trim();
    if (!clean) return;
    if (isUnlimitedExpiryLiteral(clean)) {
      if (isTillTime) sawTillUnlimited = true;
      else sawFallbackUnlimited = true;
      return;
    }
    const parsed = parseMikrotikDate(clean);
    if (!parsed) return;
    if (isTillTime) {
      if (!bestTillDate || parsed.getTime() > bestTillDate.getTime()) {
        bestTillDate = parsed;
      }
    } else if (!bestFallbackEndDate || parsed.getTime() > bestFallbackEndDate.getTime()) {
      bestFallbackEndDate = parsed;
    }
  };

  // Parse <tr><td>/<th> pairs AND <dt>/<dd> pairs
  const pairRegex =
    /<(?:t[hd]|dt)[^>]*>([\s\S]{1,120}?)<\/(?:t[hd]|dt)>\s*<(?:t[hd]|dd)[^>]*>([\s\S]{1,220}?)<\/(?:t[hd]|dd)>/gi;
  let match: RegExpExecArray | null;
  while ((match = pairRegex.exec(text)) !== null) {
    const label = match[1].replace(/<[^>]+>/g, ' ').replace(/[:\s]+/g, ' ').trim().toLowerCase();
    const val = match[2].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    if (!label || !val) continue;

    if ((label.includes('download') && !label.includes('limit')) || label.includes('التحميل')) {
      const b = parseHumanBytes(val);
      if (b !== undefined) usage.downloadUsed = b;
    } else if ((label.includes('upload') && !label.includes('limit')) || label.includes('الرفع')) {
      const b = parseHumanBytes(val);
      if (b !== undefined) usage.uploadUsed = b;
    } else if (label.includes('total') && (label.includes('used') || label.includes('transfer'))) {
      const b = parseHumanBytes(val);
      if (b !== undefined) usage.totalUsed = b;
    } else if (label.includes('limit') && (label.includes('transfer') || label.includes('download') || label.includes('quota'))) {
      const b = parseHumanBytes(val);
      if (b !== undefined) usage.transferLimit = b;
    } else if (label.includes('uptime') && label.includes('left')) {
      usage.uptimeLeft = val;
    } else if (label.includes('uptime')) {
      usage.uptimeUsed = val;
    } else if (
      ((label.includes('actual') || label.includes('active')) && label.includes('profile')) ||
      label === 'profile' ||
      label.includes('الباقة')
    ) {
      if (!usage.profile) usage.profile = val;
    } else if (
      label.includes('till time') ||
      label.includes('till-time') ||
      label.includes('valid till') ||
      label.includes('valid until')
    ) {
      considerExpiryValue(val, true);
    } else if (
      label.includes('end time') ||
      label.includes('end-time') ||
      label.includes('expir') ||
      label.includes('الانتهاء')
    ) {
      considerExpiryValue(val, false);
    }
  }

  // Parse horizontal multi-column HTML tables (e.g. RouterOS v6 /user Profiles tab:
  // <tr><th>Profile</th><th>State</th><th>Start time</th><th>Till time</th></tr>
  // <tr><td>10M</td><td>Active</td><td>...</td><td>feb/01/2027 12:00:00</td></tr>)
  const tableRegex = /<table\b[^>]*>([\s\S]*?)<\/table>/gi;
  let tableMatch: RegExpExecArray | null;
  while ((tableMatch = tableRegex.exec(text)) !== null) {
    const tableHtml = tableMatch[1];
    const rowMatches = Array.from(tableHtml.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi));
    if (rowMatches.length < 2) continue;
    const headerCells = Array.from(rowMatches[0][1].matchAll(/<t[hd]\b[^>]*>([\s\S]*?)<\/t[hd]>/gi)).map((c) =>
      c[1].replace(/<[^>]+>/g, ' ').replace(/[:\s]+/g, ' ').trim().toLowerCase()
    );
    if (headerCells.length < 2) continue;
    const tillCols: number[] = [];
    const endCols: number[] = [];
    headerCells.forEach((hdr, idx) => {
      if (
        hdr.includes('till time') ||
        hdr.includes('till-time') ||
        hdr.includes('valid till') ||
        hdr.includes('valid until')
      ) {
        tillCols.push(idx);
      } else if (
        hdr.includes('end time') ||
        hdr.includes('end-time') ||
        hdr.includes('expir') ||
        hdr.includes('الانتهاء')
      ) {
        endCols.push(idx);
      }
    });
    if (tillCols.length === 0 && endCols.length === 0) continue;
    for (let rIdx = 1; rIdx < rowMatches.length; rIdx++) {
      const cells = Array.from(rowMatches[rIdx][1].matchAll(/<t[hd]\b[^>]*>([\s\S]*?)<\/t[hd]>/gi)).map((c) =>
        c[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()
      );
      for (const col of tillCols) {
        if (cells[col]) considerExpiryValue(cells[col], true);
      }
      for (const col of endCols) {
        if (cells[col]) considerExpiryValue(cells[col], false);
      }
    }
  }

  // Also scan plain/stripped text for inline "Till time: <date>" or "End time: <date>"
  const plainText = text
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, '\n');

  const inlineTillRe =
    /(?:till[\s-]*time|valid[\s-]*(?:till|until))\s*[:=]?\s*([a-zA-Z]{3}\/\d{1,2}\/\d{4}(?:\s+\d{1,2}:\d{2}(?::\d{2})?)?|\d{4}[-/.]\d{1,2}[-/.]\d{1,2}(?:\s+\d{1,2}:\d{2}(?::\d{2})?)?|\d{1,2}[-/.]\d{1,2}[-/.]\d{4}(?:\s+\d{1,2}:\d{2}(?::\d{2})?)?|unlimited)/gi;
  while ((match = inlineTillRe.exec(plainText)) !== null) {
    considerExpiryValue(match[1], true);
  }

  const inlineEndRe =
    /(?:end[\s-]*time)\s*[:=]?\s*([a-zA-Z]{3}\/\d{1,2}\/\d{4}(?:\s+\d{1,2}:\d{2}(?::\d{2})?)?|\d{4}[-/.]\d{1,2}[-/.]\d{1,2}(?:\s+\d{1,2}:\d{2}(?::\d{2})?)?|\d{1,2}[-/.]\d{1,2}[-/.]\d{4}(?:\s+\d{1,2}:\d{2}(?::\d{2})?)?|unlimited)/gi;
  while ((match = inlineEndRe.exec(plainText)) !== null) {
    considerExpiryValue(match[1], false);
  }

  if (bestTillDate) {
    usage.endTime = formatExpiryTimestamp(bestTillDate);
  } else if (sawTillUnlimited) {
    usage.endTime = 'unlimited';
  } else if (bestFallbackEndDate) {
    usage.endTime = formatExpiryTimestamp(bestFallbackEndDate);
  } else if (sawFallbackUnlimited) {
    usage.endTime = 'unlimited';
  }

  const hasData =
    usage.downloadUsed !== undefined ||
    usage.uploadUsed !== undefined ||
    usage.uptimeUsed !== undefined ||
    usage.profile !== undefined ||
    usage.endTime !== undefined ||
    lower.includes('till time') ||
    lower.includes('actual profile') ||
    lower.includes('logout') ||
    lower.includes('sessions');

  return { authenticated: hasData, usage };
}

/**
 * Demo portal profiles generated from DEMO_USERMAN_SNAPSHOT so admin & customer preview work out of the box.
 */
export function buildDemoPortalProfiles(snapshot: UserManSnapshot, config: PortalConfig = DEFAULT_PORTAL_CONFIG): PortalProfile[] {
  return snapshot.users.map((u) => buildPortalProfileFromUserMan(u, snapshot, config));
}
