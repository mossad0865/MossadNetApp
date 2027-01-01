import type { UserManProfile } from '../data/mikrotikDemo';
import type {
  PortalConfig,
  PortalPackageOption,
  PortalProfile,
  PublicPortalCatalog,
} from '../types/netwatch';
import {
  computePortalAccessKey,
  normalizeArabicDigits,
  normalizePortalIdentifier,
  resolveCustomerPortalPassword,
} from './customerPortal';
import { formatMikrotikValidityArabic, pickEffectiveValidity } from './packageExpiry';

export const DEFAULT_DEMO_PACKAGES: PortalPackageOption[] = [
  {
    id: 'pkg_home_10m',
    profileName: 'Home-10M-150GB',
    displayName: 'باقة المنزل 10 ميجا (150 جيجا)',
    priceEgp: 200,
    speedLabel: '10 Mbps',
    quotaLabel: '150 GB',
    validityLabel: '30 يوم',
    description: 'مناسبة للاستخدام المنزلي والتصفح ومشاهدة الفيديو بجودة عالية',
    enabled: true,
    sortOrder: 1,
  },
  {
    id: 'pkg_home_20m',
    profileName: 'Home-20M-250GB',
    displayName: 'باقة العائلة 20 ميجا (250 جيجا)',
    priceEgp: 300,
    speedLabel: '20 Mbps',
    quotaLabel: '250 GB',
    validityLabel: '30 يوم',
    description: 'سرعة مضاعفة وسعة أكبر للأسر ومتابعة البث المباشر',
    enabled: true,
    sortOrder: 2,
  },
  {
    id: 'pkg_pro_30m',
    profileName: 'Pro-30M-400GB',
    displayName: 'باقة بلس 30 ميجا (400 جيجا)',
    priceEgp: 450,
    speedLabel: '30 Mbps',
    quotaLabel: '400 GB',
    validityLabel: '30 يوم',
    description: 'أعلى ثبات للعمل عن بُعد والألعاب الأونلاين والتحميل الثقيل',
    enabled: true,
    sortOrder: 3,
  },
];

function formatQuotaLabel(bytes: number | undefined): string {
  const n = Number(bytes || 0);
  if (!Number.isFinite(n) || n <= 0) return 'غير محدود';
  const gb = n / 1024 ** 3;
  if (gb >= 1) {
    return `${gb % 1 === 0 ? gb.toFixed(0) : gb.toFixed(1)} GB`;
  }
  const mb = n / 1024 ** 2;
  return `${Math.round(mb)} MB`;
}

function makePkgId(profileName: string, idx: number): string {
  const slug = profileName
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 48);
  return slug ? `pkg_${slug}` : `pkg_${idx + 1}`;
}

/**
 * Sanitizes and clamps a package catalog array so it strictly conforms to Firestore rules.
 */
export function sanitizePortalPackages(
  raw: unknown,
  maxItems = 40
): PortalPackageOption[] {
  if (!Array.isArray(raw)) return [];
  const seenIds = new Set<string>();
  const result: PortalPackageOption[] = [];

  for (let i = 0; i < raw.length && result.length < maxItems; i++) {
    const item = raw[i];
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const profileName = String(rec.profileName ?? '').trim().slice(0, 80);
    if (!profileName) continue;
    const displayName = String(rec.displayName ?? profileName).trim().slice(0, 100) || profileName;
    const rawId = String(rec.id ?? '').trim().replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64);
    let id = rawId || makePkgId(profileName, i);
    while (seenIds.has(id)) {
      id = `${id.slice(0, 58)}_${result.length + 1}`;
    }
    seenIds.add(id);

    const priceNum = Number(rec.priceEgp ?? 0);
    const priceEgp = Number.isFinite(priceNum)
      ? Math.max(0, Math.min(1_000_000, Math.round(priceNum)))
      : 0;

    const speedLabel = String(rec.speedLabel ?? '').trim().slice(0, 48);
    const quotaLabel = String(rec.quotaLabel ?? '').trim().slice(0, 48);
    const validityLabel = String(rec.validityLabel ?? '').trim().slice(0, 48);
    const description = String(rec.description ?? '').trim().slice(0, 200);
    const sortNum = Number(rec.sortOrder ?? result.length + 1);
    const sortOrder = Number.isFinite(sortNum) ? Math.max(0, Math.min(1000, Math.round(sortNum))) : result.length + 1;

    result.push({
      id,
      profileName,
      displayName,
      priceEgp,
      speedLabel,
      quotaLabel,
      validityLabel,
      ...(description ? { description } : {}),
      enabled: rec.enabled !== false,
      sortOrder,
    });
  }

  return result.sort((a, b) => (a.sortOrder ?? 999) - (b.sortOrder ?? 999));
}

/**
 * Merges freshly pulled MikroTik User Manager profiles into the admin's package catalog:
 * - Preserves custom admin pricing, display names, descriptions, and enabled flags for existing profiles.
 * - Appends any newly discovered User Manager profiles with sensible defaults.
 */
export function mergeMikrotikProfilesIntoCatalog(
  umProfiles: UserManProfile[],
  existingPackages: PortalPackageOption[]
): { packages: PortalPackageOption[]; added: number; updated: number } {
  const cleanExisting = sanitizePortalPackages(existingPackages);
  const byProfileLower = new Map<string, PortalPackageOption>();
  for (const pkg of cleanExisting) {
    byProfileLower.set(pkg.profileName.trim().toLowerCase(), { ...pkg });
  }

  let added = 0;
  let updated = 0;
  let nextSort = cleanExisting.length + 1;

  for (const um of umProfiles) {
    const pName = String(um.name || '').trim().slice(0, 80);
    if (!pName) continue;
    const key = pName.toLowerCase();
    const existing = byProfileLower.get(key);

    const parsedPrice = Number(um.price ?? 0);
    const umPrice = Number.isFinite(parsedPrice) && parsedPrice > 0 ? Math.round(parsedPrice) : 0;
    const umSpeed = String(um.rateLimit || '').trim().slice(0, 48);
    const umQuota = formatQuotaLabel(um.transferLimit);
    const rawValidity = pickEffectiveValidity(um.validity, um.uptimeLimit);
    const umValidity = (formatMikrotikValidityArabic(rawValidity) || rawValidity || '30 يوم').trim().slice(0, 48);

    if (existing) {
      let changed = false;
      if (!existing.speedLabel && umSpeed) {
        existing.speedLabel = umSpeed;
        changed = true;
      }
      if ((!existing.quotaLabel || existing.quotaLabel === 'غير محدود') && um.transferLimit && um.transferLimit > 0) {
        existing.quotaLabel = umQuota;
        changed = true;
      }
      if (!existing.validityLabel && umValidity) {
        existing.validityLabel = umValidity;
        changed = true;
      }
      if (existing.priceEgp === 0 && umPrice > 0) {
        existing.priceEgp = umPrice;
        changed = true;
      }
      if (changed) updated += 1;
      byProfileLower.set(key, existing);
    } else {
      byProfileLower.set(key, {
        id: makePkgId(pName, nextSort),
        profileName: pName,
        displayName: pName,
        priceEgp: umPrice,
        speedLabel: umSpeed || 'حسب الباقة',
        quotaLabel: umQuota,
        validityLabel: umValidity,
        enabled: true,
        sortOrder: nextSort++,
      });
      added += 1;
    }
  }

  return {
    packages: sanitizePortalPackages(Array.from(byProfileLower.values())),
    added,
    updated,
  };
}

/**
 * Extracts unique packages from existing synced customer PortalProfiles and merges them
 * into the admin's package catalog without overwriting existing manual pricing or settings.
 * Useful when the router is currently unreachable on LAN but subscribers are already synced.
 */
export function extractPackagesFromPortalProfiles(
  profiles: PortalProfile[],
  existingPackages: PortalPackageOption[]
): { packages: PortalPackageOption[]; added: number } {
  const cleanExisting = sanitizePortalPackages(existingPackages);
  const byProfileLower = new Map<string, PortalPackageOption>();
  for (const pkg of cleanExisting) {
    byProfileLower.set(pkg.profileName.trim().toLowerCase(), { ...pkg });
  }

  let added = 0;
  let nextSort = cleanExisting.length + 1;

  for (const prof of profiles) {
    const pName = String(prof.profile || '').trim().slice(0, 80);
    if (!pName) continue;
    const key = pName.toLowerCase();
    if (byProfileLower.has(key)) continue;

    const rawPriceText = normalizeArabicDigits(String(prof.price ?? '')).replace(/[^\d.]/g, '');
    const parsedPrice = Number.parseFloat(rawPriceText);
    const priceEgp =
      Number.isFinite(parsedPrice) && parsedPrice > 0
        ? Math.min(1_000_000, Math.round(parsedPrice))
        : 0;

    const speedLabel = String(prof.rateLimit || '').trim().slice(0, 48) || 'حسب الباقة';
    const quotaLabel = formatQuotaLabel(prof.transferLimit);
    const rawValidity = pickEffectiveValidity(prof.validity, prof.uptimeLimit);
    const validityLabel = (formatMikrotikValidityArabic(rawValidity) || rawValidity || '30 يوم').trim().slice(0, 48);

    byProfileLower.set(key, {
      id: makePkgId(pName, nextSort),
      profileName: pName,
      displayName: pName,
      priceEgp,
      speedLabel,
      quotaLabel,
      validityLabel,
      enabled: true,
      sortOrder: nextSort++,
    });
    added += 1;
  }

  return {
    packages: sanitizePortalPackages(Array.from(byProfileLower.values())),
    added,
  };
}

/**
 * Determines whether an automatic User Manager catalog merge needs a Firestore write.
 * Avoids redundant writes when nothing changed and the catalog is already synced to cloud.
 */
export function shouldPublishCatalogAfterMerge(
  mergeResult: { packages: PortalPackageOption[]; added: number; updated: number },
  hasCloudCatalog: boolean
): boolean {
  if (mergeResult.added > 0 || mergeResult.updated > 0) return true;
  if (!hasCloudCatalog && mergeResult.packages.length > 0) return true;
  return false;
}

/**
 * Builds the safe public-read `/portalCatalog/main` Firestore payload from PortalConfig + packages.
 * Explicitly excludes sensitive admin fields (`defaultFixedPassword`, `routerHost`, `usermanUrl`).
 */
export function buildPublicPortalCatalogPayload(
  config: PortalConfig,
  packages: PortalPackageOption[],
  updatedAtSentinel?: unknown
): { catalog: PublicPortalCatalog; firestoreData: Record<string, unknown> } {
  const cleanPackages = sanitizePortalPackages(packages);
  const catalog: PublicPortalCatalog = {
    wispName: (config.wispName || 'Mossad Net').trim().slice(0, 80) || 'Mossad Net',
    ...(config.supportPhone?.trim() ? { supportPhone: config.supportPhone.trim().slice(0, 32) } : {}),
    ...(config.whatsappSupportPhone?.trim()
      ? { whatsappSupportPhone: config.whatsappSupportPhone.trim().slice(0, 32) }
      : {}),
    ...(config.vodafoneCashNumber?.trim()
      ? { vodafoneCashNumber: config.vodafoneCashNumber.trim().slice(0, 32) }
      : {}),
    ...(config.instapayHandle?.trim()
      ? { instapayHandle: config.instapayHandle.trim().slice(0, 80) }
      : {}),
    ...(config.fawryCode?.trim() ? { fawryCode: config.fawryCode.trim().slice(0, 40) } : {}),
    packages: cleanPackages,
    updatedAt: new Date().toISOString(),
  };

  const firestoreData: Record<string, unknown> = {
    wispName: catalog.wispName,
    packages: cleanPackages.map((p) => {
      const obj: Record<string, unknown> = {
        id: p.id,
        profileName: p.profileName,
        displayName: p.displayName,
        priceEgp: p.priceEgp,
        speedLabel: p.speedLabel,
        quotaLabel: p.quotaLabel,
        validityLabel: p.validityLabel,
        enabled: p.enabled,
        sortOrder: p.sortOrder ?? 1,
      };
      if (p.description) obj.description = p.description;
      return obj;
    }),
  };
  if (catalog.supportPhone) firestoreData.supportPhone = catalog.supportPhone;
  if (catalog.whatsappSupportPhone) firestoreData.whatsappSupportPhone = catalog.whatsappSupportPhone;
  if (catalog.vodafoneCashNumber) firestoreData.vodafoneCashNumber = catalog.vodafoneCashNumber;
  if (catalog.instapayHandle) firestoreData.instapayHandle = catalog.instapayHandle;
  if (catalog.fawryCode) firestoreData.fawryCode = catalog.fawryCode;
  if (updatedAtSentinel !== undefined) firestoreData.updatedAt = updatedAtSentinel;

  return { catalog, firestoreData };
}

/**
 * Determines which login identifier (normalized phone vs normalized umUsername) produced
 * the customer's current 48-char `accessKey` with `candidatePassword`.
 */
export function resolveMatchedLoginIdentifier(
  profile: Pick<PortalProfile, 'accessKey' | 'phone' | 'umUsername'>,
  candidatePassword: string
): string | null {
  const cleanPass = normalizeArabicDigits(candidatePassword).trim();
  if (!cleanPass || !profile.accessKey) return null;

  const phoneId = normalizePortalIdentifier(profile.phone || '');
  if (phoneId && computePortalAccessKey(phoneId, cleanPass) === profile.accessKey) {
    return phoneId;
  }

  const userId = normalizePortalIdentifier(profile.umUsername || '');
  if (userId && computePortalAccessKey(userId, cleanPass) === profile.accessKey) {
    return userId;
  }

  return null;
}

export interface PasswordChangeValidationResult {
  ok: boolean;
  error?: string;
  matchedLoginId?: string;
  normalizedNewPassword?: string;
  newAccessKey?: string;
}

/**
 * Strictly validates a customer self-service app password change:
 * - Customer MUST prove knowledge of the current (old) password matching `profile.accessKey`.
 * - New password must be 4..32 characters, match confirmation, and differ from old password.
 */
export function validateCustomerPasswordChange(
  profile: Pick<PortalProfile, 'accessKey' | 'phone' | 'umUsername'>,
  oldPassword: string,
  newPassword: string,
  confirmPassword: string
): PasswordChangeValidationResult {
  const cleanOld = normalizeArabicDigits(oldPassword).trim();
  const cleanNew = normalizeArabicDigits(newPassword).trim();
  const cleanConfirm = normalizeArabicDigits(confirmPassword).trim();

  if (!cleanOld) {
    return { ok: false, error: 'يرجى إدخال كلمة المرور الحالية أولاً.' };
  }

  const matchedLoginId = resolveMatchedLoginIdentifier(profile, cleanOld);
  if (!matchedLoginId) {
    return {
      ok: false,
      error: 'كلمة المرور الحالية غير صحيحة. في حال نسيانها تواصل مع مسؤول الشبكة لإعادة تعيينها.',
    };
  }

  if (cleanNew.length < 4 || cleanNew.length > 32) {
    return { ok: false, error: 'كلمة المرور الجديدة يجب أن تكون بين 4 و 32 حرفاً أو رقماً.' };
  }

  if (cleanNew !== cleanConfirm) {
    return { ok: false, error: 'كلمة المرور الجديدة وتأكيدها غير متطابقين.' };
  }

  if (cleanNew === cleanOld) {
    return { ok: false, error: 'كلمة المرور الجديدة مطابقة للحالية — اختر كلمة مرور مختلفة.' };
  }

  const newAccessKey = computePortalAccessKey(matchedLoginId, cleanNew);
  if (!newAccessKey || newAccessKey === profile.accessKey) {
    return { ok: false, error: 'تعذر توليد مفتاح الدخول الجديد — جرّب كلمة مرور أخرى.' };
  }

  return {
    ok: true,
    matchedLoginId,
    normalizedNewPassword: cleanNew,
    newAccessKey,
  };
}

/**
 * Builds the new active PortalProfile for a customer password change, preserving EVERY
 * subscriber attribute verbatim so Firestore tamper-proof migration rules accept it cleanly.
 */
export function buildCustomerPasswordMigratedProfile(
  existingProfile: PortalProfile,
  newAccessKey: string,
  newPassword: string
): PortalProfile {
  return {
    ...existingProfile,
    accessKey: newAccessKey,
    previousAccessKey: existingProfile.accessKey,
    migratedToKey: undefined,
    portalPassword: newPassword.slice(0, 32),
    portalPasswordHint: 'مخصص',
  };
}

const FIRESTORE_MIGRATION_PRESERVED_KEYS = [
  'customerId',
  'phone',
  'fullName',
  'location',
  'comment',
  'umUsername',
  'portalUrl',
  'wispName',
  'supportPhone',
  'profile',
  'rateLimit',
  'price',
  'validity',
  'endTime',
  'downloadUsed',
  'uploadUsed',
  'transferLimit',
  'uptimeUsed',
  'uptimeLimit',
  'status',
  'online',
  'framedIp',
  'customerPaused',
  'lat',
  'lng',
  'lastSyncedAt',
] as const;

/**
 * Builds the exact Firestore document payload for a customer self-service password migration,
 * copying ONLY the schema-allowlisted subscriber fields verbatim from `rawPrev` (stripping
 * legacy/forbidden fields such as `umPassword` or `migratedToKey`) so Firestore rules accept it.
 */
export function buildFirestorePasswordMigrationPayload(
  rawPrev: Record<string, unknown>,
  oldAccessKey: string,
  nextAccessKey: string,
  nextPassword: string,
  updatedAtValue: unknown
): Record<string, unknown> {
  const payload: Record<string, unknown> = {};
  for (const key of FIRESTORE_MIGRATION_PRESERVED_KEYS) {
    if (Object.prototype.hasOwnProperty.call(rawPrev, key) && rawPrev[key] !== undefined) {
      payload[key] = rawPrev[key];
    }
  }
  payload.accessKey = nextAccessKey;
  payload.previousAccessKey = oldAccessKey;
  payload.portalPassword = nextPassword.slice(0, 32);
  payload.portalPasswordHint = 'مخصص';
  payload.enabled = true;
  payload.updatedAt = updatedAtValue;
  return payload;
}

/**
 * Resolves the customer's visible app login password for the Admin UI.
 */
export function resolveVisiblePortalPassword(
  profile: Pick<PortalProfile, 'umUsername' | 'portalPassword' | 'portalPasswordHint'>,
  config: PortalConfig
): { password: string; isCustom: boolean } {
  const defaultResolved = resolveCustomerPortalPassword(profile.umUsername, config);
  const stored = (profile.portalPassword || '').trim();
  if (stored) {
    const isCustom =
      profile.portalPasswordHint === 'مخصص' ||
      profile.portalPasswordHint === 'كلمة مرور مخصّصة' ||
      stored !== defaultResolved.password;
    return { password: stored, isCustom };
  }
  const isCustomHint =
    profile.portalPasswordHint === 'مخصص' ||
    profile.portalPasswordHint === 'كلمة مرور مخصّصة';
  if (isCustomHint) {
    return { password: 'مخصّصة (اضغط إعادة تعيين لضبطها للافتراضي)', isCustom: true };
  }
  return { password: defaultResolved.password, isCustom: false };
}

/**
 * Builds an Admin-reset PortalProfile reverting the customer's app password back to the
 * network's default password (`defaultFixedPassword` or `umUsername` based on `portalConfig`).
 */
export function buildAdminPasswordResetProfile(
  existingProfile: PortalProfile,
  config: PortalConfig,
  nowIso: string = new Date().toISOString()
): { profile: PortalProfile; resetPassword: string } {
  const loginId = normalizePortalIdentifier(existingProfile.phone || existingProfile.umUsername);
  const { password: resetPassword, hint } = resolveCustomerPortalPassword(
    existingProfile.umUsername,
    config
  );
  const nextKey = computePortalAccessKey(loginId || existingProfile.umUsername, resetPassword);

  return {
    resetPassword,
    profile: {
      ...existingProfile,
      accessKey: nextKey,
      portalPassword: resetPassword,
      portalPasswordHint: hint,
      previousAccessKey: undefined,
      migratedToKey: undefined,
      enabled: true,
      lastSyncedAt: nowIso,
    },
  };
}
