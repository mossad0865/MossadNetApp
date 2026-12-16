import {
  computePortalAccessKey,
  DEFAULT_PORTAL_CONFIG,
  normalizeArabicDigits,
  normalizePortalIdentifier,
  resolveCustomerPortalPassword,
  sanitizePortalUrl,
} from './customerPortal';
import type { ActiveTab, PortalConfig, PortalProfile } from '../types/netwatch';

export interface LocalAdminVault {
  setupCompleted: boolean;
  mikrotikHost: string;
  mikrotikPort: number;
  mikrotikProtocol: 'api' | 'api-ssl' | 'rest-https' | 'rest-http';
  mikrotikUsername: string;
  mikrotikPassword: string;
  usermanUrl: string;
  usermanUseSameCreds: boolean;
  usermanUsername: string;
  usermanPassword: string;
  usermanVersion: 'auto' | 'v7' | 'v6';
  autoConnectOnOpen: boolean;
  savedAt?: string;
}

export const DEFAULT_LOCAL_ADMIN_VAULT: LocalAdminVault = {
  setupCompleted: false,
  mikrotikHost: '10.10.10.1',
  mikrotikPort: 8728,
  mikrotikProtocol: 'api',
  mikrotikUsername: 'admin',
  mikrotikPassword: '',
  usermanUrl: 'http://10.10.10.1/userman',
  usermanUseSameCreds: true,
  usermanUsername: 'admin',
  usermanPassword: '',
  usermanVersion: 'auto',
  autoConnectOnOpen: true,
};

const VAULT_STORAGE_KEY = 'mousaad_admin_device_vault_v1';
const VAULT_PREFIX = 'mnv1:';

// Light local obfuscation (UTF-8 safe Base64 XOR) so credentials aren't stored as plain visible JSON strings.
// Strictly stays on the admin's local device and is NEVER transmitted to Firestore.
function xorBytes(bytes: Uint8Array, salt: string): Uint8Array {
  const out = new Uint8Array(bytes.length);
  for (let i = 0; i < bytes.length; i++) {
    out[i] = bytes[i] ^ salt.charCodeAt(i % salt.length);
  }
  return out;
}

function bytesToBase64(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  if (typeof btoa === 'function') return btoa(bin);
  return Buffer.from(bytes).toString('base64');
}

function base64ToBytes(b64: string): Uint8Array {
  if (typeof atob === 'function') {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  return new Uint8Array(Buffer.from(b64, 'base64'));
}

const LOCAL_SALT = 'MousaadNetDeviceVault#2026';

export function encodeLocalVault(vault: LocalAdminVault): string {
  const json = JSON.stringify(vault);
  const encoded = new TextEncoder().encode(json);
  return VAULT_PREFIX + bytesToBase64(xorBytes(encoded, LOCAL_SALT));
}

export function decodeLocalVault(raw: string | null | undefined): LocalAdminVault {
  if (!raw || typeof raw !== 'string') return { ...DEFAULT_LOCAL_ADMIN_VAULT };
  try {
    let jsonStr = raw;
    if (raw.startsWith(VAULT_PREFIX)) {
      const payload = raw.slice(VAULT_PREFIX.length);
      const bytes = xorBytes(base64ToBytes(payload), LOCAL_SALT);
      jsonStr = new TextDecoder().decode(bytes);
    }
    const parsed = JSON.parse(jsonStr) as Partial<LocalAdminVault>;
    return {
      ...DEFAULT_LOCAL_ADMIN_VAULT,
      ...parsed,
      mikrotikPort: Math.min(65535, Math.max(1, Number(parsed.mikrotikPort) || 8728)),
    };
  } catch {
    return { ...DEFAULT_LOCAL_ADMIN_VAULT };
  }
}

export function loadLocalAdminVault(): LocalAdminVault {
  try {
    if (typeof window === 'undefined') return { ...DEFAULT_LOCAL_ADMIN_VAULT };
    return decodeLocalVault(window.localStorage.getItem(VAULT_STORAGE_KEY));
  } catch {
    return { ...DEFAULT_LOCAL_ADMIN_VAULT };
  }
}

export function saveLocalAdminVault(vault: LocalAdminVault): LocalAdminVault {
  const clean: LocalAdminVault = {
    ...DEFAULT_LOCAL_ADMIN_VAULT,
    ...vault,
    mikrotikHost: vault.mikrotikHost.trim() || '10.10.10.1',
    mikrotikPort: Math.min(65535, Math.max(1, Number(vault.mikrotikPort) || 8728)),
    mikrotikUsername: vault.mikrotikUsername.trim() || 'admin',
    usermanUrl: sanitizePortalUrl(vault.usermanUrl || `http://${vault.mikrotikHost.trim() || '10.10.10.1'}/userman`),
    usermanUsername: vault.usermanUseSameCreds
      ? vault.mikrotikUsername.trim() || 'admin'
      : vault.usermanUsername.trim() || 'admin',
    usermanPassword: vault.usermanUseSameCreds ? vault.mikrotikPassword : vault.usermanPassword,
    savedAt: new Date().toISOString(),
  };
  try {
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(VAULT_STORAGE_KEY, encodeLocalVault(clean));
    }
  } catch {
    // Ignore storage quota errors
  }
  return clean;
}

export function clearLocalAdminVault(): LocalAdminVault {
  try {
    if (typeof window !== 'undefined') {
      window.localStorage.removeItem(VAULT_STORAGE_KEY);
    }
  } catch {
    // Ignore
  }
  return { ...DEFAULT_LOCAL_ADMIN_VAULT };
}

export function isAdminVaultConfigured(vault: LocalAdminVault): boolean {
  return Boolean(vault.setupCompleted && vault.mikrotikHost.trim() && vault.mikrotikUsername.trim());
}

// =========================================================================
// Automatic Username & Password Generator for Subscribers
// =========================================================================

const ARABIC_TRANSLIT: Record<string, string> = {
  أ: 'a', إ: 'a', آ: 'a', ا: 'a', ب: 'b', ت: 't', ث: 'th', ج: 'g', ح: 'h', خ: 'kh',
  د: 'd', ذ: 'z', ر: 'r', ز: 'z', س: 's', ش: 'sh', ص: 's', ض: 'd', ط: 't', ظ: 'z',
  ع: 'a', غ: 'gh', ف: 'f', ق: 'q', ك: 'k', ل: 'l', م: 'm', ن: 'n', ه: 'h', و: 'w',
  ي: 'y', ى: 'a', ة: 'a', ؤ: 'o', ئ: 'e',
};

function slugLatinName(name: string): string {
  const lower = normalizeArabicDigits(name).trim().toLowerCase();
  let out = '';
  for (const ch of lower) {
    if (/[a-z0-9]/.test(ch)) {
      out += ch;
    } else if (ARABIC_TRANSLIT[ch]) {
      out += ARABIC_TRANSLIT[ch];
    } else if (ch === ' ' || ch === '_' || ch === '-') {
      if (out.length > 0 && !out.endsWith('_')) out += '_';
    }
  }
  return out.replace(/^_+|_+$/g, '').slice(0, 14);
}

export function generateSubscriberCredentials(
  fullName: string,
  phone: string,
  seedOffset = 0
): { umUsername: string; umPassword: string } {
  const digits = normalizeArabicDigits(phone).replace(/\D/g, '');
  const tail4 = digits.length >= 4 ? digits.slice(-4) : String(1000 + ((Date.now() + seedOffset * 97) % 8999));
  const latinPrefix = slugLatinName(fullName.split(/\s+/)[0] || '');
  const umUsername = latinPrefix
    ? `${latinPrefix}_${tail4}`
    : digits.length >= 7
      ? `u${digits.slice(-8)}`
      : `net_${tail4}`;

  // Clean 6-char alphanumeric password easy to read/type on routers
  const alphabet = '23456789abcdefghjkmnpqrstuvwxyz';
  let pass = '';
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const buf = new Uint8Array(6);
    crypto.getRandomValues(buf);
    for (let i = 0; i < 6; i++) pass += alphabet[buf[i] % alphabet.length];
  } else {
    let seed = (Date.now() + seedOffset * 7919) >>> 0;
    for (let i = 0; i < 6; i++) {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      pass += alphabet[seed % alphabet.length];
    }
  }
  return { umUsername, umPassword: pass };
}

// =========================================================================
// Subscribers CSV / JSON File Parser -> PortalProfile[] for Firebase
// =========================================================================

function splitCsvLine(line: string, delimiter: string): string[] {
  const cells: string[] = [];
  let current = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === delimiter && !inQuotes) {
      cells.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  cells.push(current.trim());
  return cells;
}

function normalizeHeader(h: string): string {
  return h
    .replace(/^\uFEFF/, '')
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, '');
}

const FIELD_ALIASES: Record<string, string[]> = {
  fullName: ['fullname', 'name', 'customer', 'client', 'الاسم', 'اسمالعميل', 'اسمالمشترك', 'العميل'],
  phone: ['phone', 'mobile', 'tel', 'telephone', 'الهاتف', 'رقمالهاف', 'رقمالهاتف', 'التليفون', 'رقمتليفون', 'الموبايل'],
  umUsername: ['username', 'umusername', 'user', 'login', 'اسمالمستخدم', 'اليوزر', 'اليوزرنيم', 'الحساب'],
  umPassword: ['password', 'umpassword', 'pass', 'كلمةالمرور', 'الباسورد', 'الرقم السري', 'الرقمالسري'],
  profile: ['profile', 'package', 'plan', 'الباقة', 'الاشتراك', 'البروفايل'],
  rateLimit: ['ratelimit', 'speed', 'bandwidth', 'السرعة'],
  location: ['location', 'address', 'tower', 'site', 'العنوان', 'الموقع', 'البرج'],
  price: ['price', 'cost', 'السعر'],
  endTime: ['endtime', 'expires', 'expiry', 'تاريخالانتهاء', 'الانتهاء'],
};

function matchFieldKey(header: string): string | null {
  const norm = normalizeHeader(header);
  for (const [key, aliases] of Object.entries(FIELD_ALIASES)) {
    if (aliases.some((a) => normalizeHeader(a) === norm)) {
      return key;
    }
  }
  return null;
}

function safeId(seed: string, fallbackIndex: number): string {
  const clean = seed.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 48);
  return clean || `sub_${fallbackIndex + 1}`;
}

export interface ParsedSubscribersResult {
  profiles: PortalProfile[];
  skipped: number;
  autoGeneratedCredsCount: number;
}

export function parseSubscribersFile(
  rawText: string,
  fileName: string,
  portalConfig: PortalConfig = DEFAULT_PORTAL_CONFIG
): ParsedSubscribersResult {
  const text = rawText.replace(/^\uFEFF/, '').trim();
  if (!text) return { profiles: [], skipped: 0, autoGeneratedCredsCount: 0 };

  const records: Array<Record<string, string>> = [];

  if (fileName.toLowerCase().endsWith('.json') || text.startsWith('[') || text.startsWith('{')) {
    const parsed = JSON.parse(text);
    const arr = Array.isArray(parsed)
      ? parsed
      : Array.isArray(parsed.users)
        ? parsed.users
        : Array.isArray(parsed.customers)
          ? parsed.customers
          : [];
    for (const item of arr) {
      if (!item || typeof item !== 'object') continue;
      const mapped: Record<string, string> = {};
      for (const [k, v] of Object.entries(item as Record<string, unknown>)) {
        const key = matchFieldKey(k);
        if (key && v !== undefined && v !== null) mapped[key] = String(v).trim();
      }
      records.push(mapped);
    }
  } else {
    const lines = text.split(/\r?\n/).filter((l) => l.trim().length > 0);
    if (lines.length === 0) return { profiles: [], skipped: 0, autoGeneratedCredsCount: 0 };

    const firstLine = lines[0];
    const delimiter =
      (firstLine.match(/;/g)?.length ?? 0) > (firstLine.match(/,/g)?.length ?? 0) ? ';' : ',';
    const headerCells = splitCsvLine(firstLine, delimiter);
    const mappedHeaders = headerCells.map(matchFieldKey);
    const hasRecognizedHeader = mappedHeaders.some(Boolean);

    const startIdx = hasRecognizedHeader ? 1 : 0;
    for (let i = startIdx; i < lines.length; i++) {
      const cells = splitCsvLine(lines[i], delimiter);
      const rec: Record<string, string> = {};
      if (hasRecognizedHeader) {
        for (let c = 0; c < mappedHeaders.length; c++) {
          const field = mappedHeaders[c];
          if (field && cells[c] !== undefined) rec[field] = cells[c].trim();
        }
      } else {
        // Positional fallback: fullName, phone, umUsername, umPassword, profile, rateLimit, location
        if (cells[0]) rec.fullName = cells[0];
        if (cells[1]) rec.phone = cells[1];
        if (cells[2]) rec.umUsername = cells[2];
        if (cells[3]) rec.umPassword = cells[3];
        if (cells[4]) rec.profile = cells[4];
        if (cells[5]) rec.rateLimit = cells[5];
        if (cells[6]) rec.location = cells[6];
      }
      records.push(rec);
    }
  }

  const profiles: PortalProfile[] = [];
  let skipped = 0;
  let autoGeneratedCredsCount = 0;
  const nowIso = new Date().toISOString();

  for (let i = 0; i < records.length; i++) {
    const r = records[i];
    const rawPhone = normalizeArabicDigits(r.phone || '').trim();
    const rawName = (r.fullName || '').trim();
    let umUsername = (r.umUsername || '').trim();
    let umPassword = (r.umPassword || '').trim();

    if (!rawPhone && !umUsername && !rawName) {
      skipped++;
      continue;
    }

    if (!umUsername || !umPassword) {
      const gen = generateSubscriberCredentials(rawName || umUsername || 'client', rawPhone, i + 1);
      if (!umUsername) umUsername = gen.umUsername;
      if (!umPassword) umPassword = gen.umPassword;
      autoGeneratedCredsCount++;
    }

    const loginId = normalizePortalIdentifier(rawPhone || umUsername);
    if (!loginId) {
      skipped++;
      continue;
    }

    const { password: portalPass, hint } = resolveCustomerPortalPassword(umUsername, portalConfig);
    const accessKey = computePortalAccessKey(loginId, portalPass);

    profiles.push({
      accessKey,
      customerId: safeId(umUsername, i),
      phone: rawPhone,
      fullName: rawName || umUsername,
      location: r.location || undefined,
      umUsername,
      umPassword,
      portalUrl: sanitizePortalUrl(portalConfig.customerPortalUrl),
      wispName: portalConfig.wispName,
      supportPhone: portalConfig.supportPhone || undefined,
      profile: r.profile || 'باقة شهرية',
      rateLimit: r.rateLimit || '',
      price: r.price || undefined,
      endTime: r.endTime || undefined,
      downloadUsed: 0,
      uploadUsed: 0,
      transferLimit: 0,
      uptimeUsed: '00:00:00',
      status: 'active',
      online: false,
      portalPasswordHint: hint,
      enabled: true,
      lastSyncedAt: nowIso,
    });
  }

  return { profiles, skipped, autoGeneratedCredsCount };
}

export function buildSampleSubscribersCsv(): string {
  return [
    'الاسم,رقم الهاتف,اسم المستخدم,كلمة المرور,الباقة,السرعة,العنوان',
    'أحمد محمود حسن,01012345678,ahmed_5678,pass4521,باقة 20 ميجا,5M/20M,شارع الجمهورية - برج 1',
    'سارة علي محمد,01122334455,,,باقة 10 ميجا,4M/10M,شارع المحطة',
    'كريم طارق إبراهيم,01233445566,kareem_net,kr9821,باقة 30 ميجا,8M/30M,الميدان الغربي',
  ].join('\n');
}

// =========================================================================
// Smart Android Back-Button & Double-Swipe-to-Exit State Machine
// =========================================================================

export interface BackNavState {
  mobileMenuOpen: boolean;
  selectedDeviceId: string | null;
  activeTab: ActiveTab;
  rootTab: ActiveTab;
  tabHistory: ActiveTab[];
  lastExitPromptAt: number;
}

export type BackNavOutcome =
  | { action: 'close_menu' }
  | { action: 'close_device_detail' }
  | { action: 'pop_tab'; nextTab: ActiveTab; remainingHistory: ActiveTab[] }
  | { action: 'go_root'; nextTab: ActiveTab }
  | { action: 'arm_exit'; promptAt: number }
  | { action: 'exit_app' };

export const EXIT_CONFIRM_WINDOW_MS = 2500;

export function reduceBackNavigation(
  state: BackNavState,
  nowMs: number,
  exitWindowMs: number = EXIT_CONFIRM_WINDOW_MS
): BackNavOutcome {
  if (state.mobileMenuOpen) {
    return { action: 'close_menu' };
  }
  if (state.selectedDeviceId) {
    return { action: 'close_device_detail' };
  }
  if (state.tabHistory.length > 0) {
    const nextHistory = state.tabHistory.slice(0, -1);
    const prevTab = state.tabHistory[state.tabHistory.length - 1];
    return { action: 'pop_tab', nextTab: prevTab, remainingHistory: nextHistory };
  }
  if (state.activeTab !== state.rootTab) {
    return { action: 'go_root', nextTab: state.rootTab };
  }
  if (state.lastExitPromptAt > 0 && nowMs - state.lastExitPromptAt <= exitWindowMs) {
    return { action: 'exit_app' };
  }
  return { action: 'arm_exit', promptAt: nowMs };
}
