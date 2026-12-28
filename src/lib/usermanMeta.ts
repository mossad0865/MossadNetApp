import type { PortalProfile } from '../types/netwatch';

export interface UserManUpsertSubscriberInput {
  umUsername: string;
  previousUsername?: string;
  umPassword?: string;
  fullName?: string;
  firstName?: string;
  lastName?: string;
  phone?: string;
  location?: string;
  comment?: string;
  profile?: string;
  enabled?: boolean;
  sharedUsers?: number;
}

/**
 * Splits a full display name (Arabic or Latin) cleanly into MikroTik v6
 * `first-name` and `last-name` fields so reading them back reconstructs the exact full name.
 */
export function splitFullNameForUserMan(fullName: string | undefined): {
  firstName: string;
  lastName: string;
} {
  const clean = String(fullName || '').replace(/\s+/g, ' ').trim();
  if (!clean) return { firstName: '', lastName: '' };
  const parts = clean.split(' ');
  if (parts.length === 1) {
    return { firstName: parts[0].slice(0, 64), lastName: '' };
  }
  return {
    firstName: parts[0].slice(0, 64),
    lastName: parts.slice(1).join(' ').slice(0, 64),
  };
}

/**
 * Encodes owner name, phone, location, and note into a readable single-line comment
 * for RouterOS v7 User Manager (which removed dedicated phone/first-name/location fields).
 */
export function formatV7UserComment(input: {
  fullName?: string;
  phone?: string;
  location?: string;
  comment?: string;
}): string {
  const name = String(input.fullName || '').replace(/\|/g, ' ').trim();
  const phone = String(input.phone || '').replace(/\|/g, ' ').trim();
  const location = String(input.location || '').replace(/\|/g, ' ').trim();
  const note = String(input.comment || '').replace(/\|/g, ' ').trim();

  const parts: string[] = [];
  if (name) parts.push(name);
  if (phone) parts.push(`TEL:${phone}`);
  if (location) parts.push(`LOC:${location}`);
  if (note) parts.push(`NOTE:${note}`);
  return parts.join(' | ').slice(0, 200);
}

/**
 * Parses structured RouterOS v7 comment strings back into individual fields.
 * Plain unstructured comments are returned cleanly as `comment` (and fallback `fullName`).
 */
export function parseV7UserComment(rawComment: string | undefined): {
  fullName: string;
  phone: string;
  location: string;
  comment: string;
} {
  const raw = String(rawComment || '').trim();
  if (!raw) return { fullName: '', phone: '', location: '', comment: '' };

  if (!raw.includes('TEL:') && !raw.includes('LOC:') && !raw.includes('NOTE:')) {
    // Try extracting a standalone phone-like token if present (e.g. "أحمد ناصر - 01012345678")
    const phoneMatch = raw.match(/(?:\+?\d[\d\s-]{8,15}\d)/);
    const phone = phoneMatch ? phoneMatch[0].replace(/[\s-]+/g, '') : '';
    const cleanedName = phoneMatch ? raw.replace(phoneMatch[0], '').replace(/[-–|]+/g, ' ').trim() : raw;
    return { fullName: cleanedName, phone, location: '', comment: raw };
  }

  let fullName = '';
  let phone = '';
  let location = '';
  let comment = '';

  const segments = raw.split('|').map((s) => s.trim()).filter(Boolean);
  for (const seg of segments) {
    if (seg.startsWith('TEL:')) {
      phone = seg.slice(4).trim();
    } else if (seg.startsWith('LOC:')) {
      location = seg.slice(4).trim();
    } else if (seg.startsWith('NOTE:')) {
      comment = seg.slice(5).trim();
    } else if (!fullName) {
      fullName = seg;
    } else {
      comment = comment ? `${comment} - ${seg}` : seg;
    }
  }

  return { fullName, phone, location, comment };
}

/**
 * Converts a PortalProfile into a clean upsert payload for MikroTik User Manager (v6/v7).
 */
export function portalProfileToUserManInput(
  profile: PortalProfile,
  previousUsername?: string
): UserManUpsertSubscriberInput {
  const { firstName, lastName } = splitFullNameForUserMan(profile.fullName);
  return {
    umUsername: profile.umUsername.trim(),
    previousUsername: previousUsername?.trim() || undefined,
    umPassword: profile.umPassword?.trim() || undefined,
    fullName: profile.fullName.trim(),
    firstName,
    lastName,
    phone: (profile.phone || '').trim(),
    location: (profile.location || '').trim(),
    comment: (profile.comment || '').trim(),
    profile: (profile.profile || '').trim(),
    enabled: profile.enabled && profile.status !== 'disabled',
  };
}

/**
 * When pulling fresh records from MikroTik User Manager into Firebase, preserves
 * locally-entered phone/location/comment if MikroTik's field is currently blank,
 * while always preferring fresh non-empty values directly from MikroTik.
 * Also preserves `customerPaused` while the subscriber remains disabled in MikroTik.
 */
export function preservePortalMetadataOnPull(
  incoming: PortalProfile,
  existingByUsername: ReadonlyMap<string, PortalProfile>
): PortalProfile {
  const key = incoming.umUsername.trim().toLowerCase();
  const prev = key ? existingByUsername.get(key) : undefined;
  if (!prev) return incoming;
  const hasCustomPassword =
    prev.portalPasswordHint === 'مخصص' ||
    prev.portalPasswordHint === 'كلمة مرور مخصّصة' ||
    (Boolean(prev.portalPassword) && prev.portalPassword !== incoming.portalPassword);
  const sameProfile =
    !incoming.profile.trim() ||
    !prev.profile.trim() ||
    incoming.profile.trim().toLowerCase() === prev.profile.trim().toLowerCase();
  const incomingValidityClean = (incoming.validity || '').trim();
  const incomingValidityMeaningful =
    Boolean(incomingValidityClean) &&
    incomingValidityClean.toLowerCase() !== 'unlimited' &&
    incomingValidityClean !== 'غير محدد';

  return {
    ...incoming,
    accessKey: hasCustomPassword && prev.accessKey ? prev.accessKey : incoming.accessKey,
    phone: incoming.phone.trim() || prev.phone.trim(),
    location: (incoming.location || '').trim() || (prev.location || '').trim() || undefined,
    comment: (incoming.comment || '').trim() || (prev.comment || '').trim() || undefined,
    rateLimit: (incoming.rateLimit || '').trim() || (sameProfile ? (prev.rateLimit || '').trim() : ''),
    price: (incoming.price || '').trim() || (sameProfile ? (prev.price || '').trim() : '') || undefined,
    validity: incomingValidityMeaningful
      ? incomingValidityClean
      : (sameProfile ? (prev.validity || '').trim() : '') || incomingValidityClean || undefined,
    endTime:
      (incoming.endTime || '').trim() ||
      (sameProfile ? (prev.endTime || '').trim() : '') ||
      undefined,
    lat: typeof incoming.lat === 'number' ? incoming.lat : prev.lat,
    lng: typeof incoming.lng === 'number' ? incoming.lng : prev.lng,
    portalPassword: hasCustomPassword
      ? prev.portalPassword || incoming.portalPassword
      : incoming.portalPassword || prev.portalPassword,
    portalPasswordHint: hasCustomPassword
      ? prev.portalPasswordHint || 'مخصص'
      : incoming.portalPasswordHint || prev.portalPasswordHint,
    enabled: prev.enabled,
    customerPaused: incoming.status === 'disabled' && Boolean(prev.customerPaused),
  };
}
