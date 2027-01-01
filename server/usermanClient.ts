import {
  runMikrotikCommand,
  withMikrotikBinarySession,
  type BinaryApiSession,
  type MikrotikConnectionConfig,
  type MikrotikProtocolMode,
} from './mikrotikClient.ts';
import { parseRosBool, parseRosNumber } from './mikrotikProtocol.ts';
import { generateVoucherCodes, sanitizeText } from './security.ts';
import {
  formatV7UserComment,
  parseV7UserComment,
  splitFullNameForUserMan,
  type UserManUpsertSubscriberInput,
} from '../src/lib/usermanMeta.ts';
import {
  extractMikrotikLoginForm,
  parseMikrotikUserPortalResponse,
} from '../src/lib/customerPortal.ts';
import {
  extractLatestV6PaymentByUser,
  pickEffectiveValidity,
  resolveMikrotikUserEndTime,
  selectBestV7UserProfiles,
} from '../src/lib/packageExpiry.ts';

export type UserManVersion = 'auto' | 'v7' | 'v6';

export interface UserManConnectionConfig {
  url: string;
  host: string;
  resolvedIp?: string;
  webPort: number;
  apiPort: number;
  basePath: string;
  useHttps: boolean;
  useApiTls: boolean;
  username: string;
  password: string;
  preferredVersion: UserManVersion;
  transport: 'rest' | 'api';
  insecureTls?: boolean;
}

export interface UserManUser {
  id: string;
  name: string;
  password: string;
  firstName?: string;
  lastName?: string;
  fullName?: string;
  phone?: string;
  email?: string;
  location?: string;
  group: string;
  profile: string;
  sharedUsers: number;
  disabled: boolean;
  uptimeUsed: string;
  downloadUsed: number;
  uploadUsed: number;
  downloadLimit?: number;
  uploadLimit?: number;
  transferLimit?: number;
  uptimeLimit?: string;
  rateLimit?: string;
  endTime?: string;
  comment: string;
  state: 'active' | 'disabled' | 'expired';
}

export interface UserManProfile {
  id: string;
  name: string;
  nameForUsers: string;
  validity: string;
  price: number;
  startsWhen: string;
  rateLimit: string;
  overrideSharedUsers: string;
  limitationName?: string;
  downloadLimit?: number;
  uploadLimit?: number;
  transferLimit?: number;
  uptimeLimit?: string;
}

export interface UserManLimitation {
  id: string;
  name: string;
  owner?: string;
  downloadLimit: number;
  uploadLimit: number;
  transferLimit: number;
  uptimeLimit: string;
  rateLimitRx: string;
  rateLimitTx: string;
  groupName?: string;
  resetCountersInterval?: string;
}

export interface UserManUserProfile {
  id: string;
  user: string;
  profile: string;
  state: string;
  endTime: string;
}

export interface UserManSession {
  id: string;
  user: string;
  nasIp: string;
  callingStationId: string;
  framedIp: string;
  uptime: string;
  download: number;
  upload: number;
  started: string;
  ended: string;
  active: boolean;
}

export interface UserManRouter {
  id: string;
  name: string;
  address: string;
  coaPort: number;
  disabled: boolean;
}

export interface UserManSnapshot {
  fetchedAt: string;
  url: string;
  version: 'v7' | 'v6';
  webReachable: boolean;
  users: UserManUser[];
  profiles: UserManProfile[];
  limitations?: UserManLimitation[];
  userProfiles?: UserManUserProfile[];
  sessions: UserManSession[];
  routers: UserManRouter[];
}

function toMikrotikConfig(cfg: UserManConnectionConfig): MikrotikConnectionConfig {
  let protocol: MikrotikProtocolMode;
  let port: number;
  if (cfg.transport === 'rest') {
    protocol = cfg.useHttps ? 'rest-https' : 'rest-http';
    port = cfg.webPort;
  } else {
    protocol = cfg.useApiTls ? 'api-ssl' : 'api';
    port = cfg.apiPort;
  }
  return {
    host: cfg.host,
    resolvedIp: cfg.resolvedIp,
    port,
    username: cfg.username,
    password: cfg.password,
    protocol,
    insecureTls: cfg.insecureTls,
  };
}

async function probeWebUrl(cfg: UserManConnectionConfig, timeoutMs = 1800): Promise<boolean> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(cfg.url, {
      method: 'GET',
      redirect: 'manual',
      signal: controller.signal,
    });
    return res.status >= 200 && res.status < 500;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

export async function detectAndTestUserManager(
  cfg: UserManConnectionConfig
): Promise<{ version: 'v7' | 'v6'; webReachable: boolean }> {
  const mkCfg = toMikrotikConfig(cfg);
  const webProbePromise = probeWebUrl(cfg, 1800);

  if (cfg.transport === 'rest') {
    if (cfg.preferredVersion === 'v7' || cfg.preferredVersion === 'auto') {
      try {
        await runMikrotikCommand(mkCfg, '/user-manager/user', undefined, 'GET', 10000);
        return { version: 'v7', webReachable: await webProbePromise };
      } catch (err) {
        if (cfg.preferredVersion === 'v7') throw err;
      }
    }
    const v6Cfg: MikrotikConnectionConfig = {
      ...mkCfg,
      protocol: cfg.useApiTls ? 'api-ssl' : 'api',
      port: cfg.apiPort,
    };
    await withMikrotikBinarySession(
      v6Cfg,
      async (session) => {
        await session.command(['/tool/user-manager/user/print', '=count-only='], 10000);
      },
      10000
    );
    return { version: 'v6', webReachable: await webProbePromise };
  }

  // Binary API: detect v7 vs v6 over ONE single TCP session using lightweight =count-only=
  const apiCfg: MikrotikConnectionConfig = {
    ...mkCfg,
    protocol: cfg.useApiTls ? 'api-ssl' : 'api',
    port: cfg.apiPort,
  };
  const version = await withMikrotikBinarySession<'v7' | 'v6'>(
    apiCfg,
    async (session) => {
      if (cfg.preferredVersion === 'v7' || cfg.preferredVersion === 'auto') {
        try {
          await session.command(['/user-manager/user/print', '=count-only='], 10000);
          return 'v7';
        } catch (err) {
          if (cfg.preferredVersion === 'v7') throw err;
        }
      }
      await session.command(['/tool/user-manager/user/print', '=count-only='], 10000);
      return 'v6';
    },
    10000
  );

  return { version, webReachable: await webProbePromise };
}

function buildCandidateV6PortalUrls(cfg: UserManConnectionConfig): string[] {
  const candidates: string[] = [];
  const push = (raw: string) => {
    const clean = raw.trim().replace(/\/+$/, '');
    if (clean && !candidates.includes(clean)) candidates.push(clean);
  };

  if (cfg.url) {
    try {
      const parsed = new URL(cfg.url);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        const pathNoSlash = parsed.pathname.replace(/\/+$/, '');
        if (/\/userman$/i.test(pathNoSlash)) {
          push(`${parsed.origin}${pathNoSlash.replace(/\/userman$/i, '/user')}`);
        } else if (/\/user$/i.test(pathNoSlash)) {
          push(`${parsed.origin}${pathNoSlash}`);
        }
        push(`${parsed.origin}/user`);
      }
    } catch {
      // ignore invalid cfg.url
    }
  }

  const host = (cfg.resolvedIp || cfg.host || '').trim();
  if (host) {
    const proto = cfg.useHttps ? 'https' : 'http';
    const portSuffix =
      cfg.webPort &&
      ((proto === 'http' && cfg.webPort !== 80) || (proto === 'https' && cfg.webPort !== 443))
        ? `:${cfg.webPort}`
        : '';
    push(`${proto}://${host}${portSuffix}/user`);
    if (proto === 'https') {
      push(`http://${host}/user`);
    }
  }

  return candidates;
}

async function fetchWithCookies(
  url: string,
  init: RequestInit,
  cookieJar: Map<string, string>,
  timeoutMs: number
): Promise<{ ok: boolean; status: number; body: string; finalUrl: string }> {
  let currentUrl = url;
  let currentInit: RequestInit = init;

  for (let hop = 0; hop < 4; hop += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const headers = new Headers(currentInit.headers || {});
      if (cookieJar.size > 0) {
        const cookieStr = Array.from(cookieJar.entries())
          .map(([k, v]) => `${k}=${v}`)
          .join('; ');
        headers.set('Cookie', cookieStr);
      }

      const res = await fetch(currentUrl, {
        ...currentInit,
        headers,
        redirect: 'manual',
        signal: controller.signal,
      });

      const setCookies =
        typeof res.headers.getSetCookie === 'function'
          ? res.headers.getSetCookie()
          : res.headers.get('set-cookie')
            ? [res.headers.get('set-cookie')!]
            : [];
      for (const sc of setCookies) {
        const firstPart = sc.split(';')[0] || '';
        const eq = firstPart.indexOf('=');
        if (eq > 0) {
          cookieJar.set(firstPart.slice(0, eq).trim(), firstPart.slice(eq + 1).trim());
        }
      }

      const location = res.headers.get('location');
      if (res.status >= 300 && res.status < 400 && location) {
        currentUrl = new URL(location, currentUrl).toString();
        currentInit = { method: 'GET', headers: { Referer: url } };
        continue;
      }

      const body = await res.text();
      return { ok: true, status: res.status, body, finalUrl: currentUrl };
    } catch {
      return { ok: false, status: 0, body: '', finalUrl: currentUrl };
    } finally {
      clearTimeout(timer);
    }
  }

  return { ok: false, status: 0, body: '', finalUrl: currentUrl };
}

async function fetchV6UserPortalTillTime(
  baseUrl: string,
  username: string,
  password: string,
  timeoutMs = 3000
): Promise<{ endTime?: string; reachable: boolean }> {
  const cookieJar = new Map<string, string>();
  const getRes = await fetchWithCookies(baseUrl, { method: 'GET' }, cookieJar, timeoutMs);
  if (!getRes.ok || getRes.status === 0) {
    return { reachable: false };
  }

  const form = extractMikrotikLoginForm(getRes.body, getRes.finalUrl || baseUrl);
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(form.hiddenFields)) {
    params.set(k, v);
  }
  params.set(form.userField, username);
  params.set(form.passField, password);
  if (form.userField !== 'login' && !params.has('login')) {
    params.set('login', username);
  }

  const postRes = await fetchWithCookies(
    form.actionUrl,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Referer: baseUrl,
      },
      body: params.toString(),
    },
    cookieJar,
    timeoutMs
  );
  if (!postRes.ok || postRes.status === 0) {
    return { reachable: false };
  }

  const parsed = parseMikrotikUserPortalResponse(postRes.body);
  if (parsed.authenticated && parsed.usage.endTime) {
    return { endTime: parsed.usage.endTime, reachable: true };
  }
  const postLower = postRes.body.toLowerCase();
  if (parsed.authenticated && postLower.includes('till time') && postLower.includes('not known')) {
    return { reachable: true };
  }

  if (cookieJar.size > 0) {
    for (const nextUrl of [`${baseUrl}?page=status`, `${baseUrl}/status`]) {
      const statusRes = await fetchWithCookies(
        nextUrl,
        { method: 'GET', headers: { Referer: baseUrl } },
        cookieJar,
        timeoutMs
      );
      if (statusRes.ok && statusRes.body) {
        const nextParsed = parseMikrotikUserPortalResponse(statusRes.body);
        if (nextParsed.authenticated && nextParsed.usage.endTime) {
          return { endTime: nextParsed.usage.endTime, reachable: true };
        }
      }
    }
  }

  return { reachable: true };
}

async function enrichV6UsersWithPortalTillTime(
  cfg: UserManConnectionConfig,
  users: UserManUser[]
): Promise<void> {
  const targets = users.filter((u) => !u.endTime && u.name.trim() !== '');
  if (targets.length === 0) return;

  const candidates = buildCandidateV6PortalUrls(cfg);
  if (candidates.length === 0) return;

  let activeBaseUrl = '';
  for (const cand of candidates) {
    const probeJar = new Map<string, string>();
    const probe = await fetchWithCookies(cand, { method: 'GET' }, probeJar, 2000);
    if (probe.ok && probe.status >= 200 && probe.status < 400) {
      activeBaseUrl = cand;
      break;
    }
  }
  if (!activeBaseUrl) return;

  const deadline = Date.now() + 8000;
  let nextIdx = 0;
  let aborted = false;

  const worker = async () => {
    while (!aborted && Date.now() < deadline) {
      const idx = nextIdx++;
      if (idx >= targets.length) return;
      const u = targets[idx];
      const res = await fetchV6UserPortalTillTime(activeBaseUrl, u.name, u.password || '', 2500);
      if (!res.reachable) {
        aborted = true;
        return;
      }
      if (res.endTime) {
        u.endTime = res.endTime;
      }
    }
  };

  const workers = Array.from({ length: Math.min(4, targets.length) }, () => worker());
  await Promise.all(workers);
}

export async function fetchUserManagerSnapshot(
  cfg: UserManConnectionConfig,
  detectedVersion: 'v7' | 'v6'
): Promise<UserManSnapshot> {
  const mkCfg =
    detectedVersion === 'v6'
      ? {
          ...toMikrotikConfig(cfg),
          protocol: (cfg.useApiTls ? 'api-ssl' : 'api') as MikrotikProtocolMode,
          port: cfg.apiPort,
        }
      : toMikrotikConfig(cfg);
  const isRest = mkCfg.protocol === 'rest-http' || mkCfg.protocol === 'rest-https';

  const webProbePromise = probeWebUrl(cfg, 1500);

  let userRows: Record<string, unknown>[] = [];
  let profileRows: Record<string, unknown>[] = [];
  let userProfileRows: Record<string, unknown>[] = [];
  let sessionRows: Record<string, unknown>[] = [];
  let routerRows: Record<string, unknown>[] = [];
  let limitRows: Record<string, unknown>[] = [];
  let profLimRows: Record<string, unknown>[] = [];
  let paymentRows: Record<string, unknown>[] = [];

  if (isRest) {
    const safeRest = async (restPath: string, timeoutMs = 12000) => {
      try {
        return await runMikrotikCommand(mkCfg, restPath, undefined, 'GET', timeoutMs);
      } catch {
        return [];
      }
    };
    [userRows, profileRows, userProfileRows, sessionRows, routerRows, limitRows, profLimRows] =
      await Promise.all([
        safeRest('/user-manager/user', 15000),
        safeRest('/user-manager/profile'),
        safeRest('/user-manager/user-profile', 15000),
        safeRest('/user-manager/session?active=true', 8000),
        safeRest('/user-manager/router'),
        safeRest('/user-manager/limitation'),
        safeRest('/user-manager/profile-limitation'),
      ]);
  } else {
    // Reuse a SINGLE TCP Binary API session (prevents concurrent login storms & firewall drops)
    await withMikrotikBinarySession(
      mkCfg,
      async (session: BinaryApiSession) => {
        const safeCmd = async (words: string[], timeoutMs = 15000): Promise<Record<string, unknown>[]> => {
          try {
            return await session.command(words, timeoutMs);
          } catch {
            return [];
          }
        };

        if (detectedVersion === 'v7') {
          userRows = await safeCmd(['/user-manager/user/print'], 18000);
          profileRows = await safeCmd(['/user-manager/profile/print'], 12000);
          userProfileRows = await safeCmd(['/user-manager/user-profile/print'], 15000);
          // Fetch active sessions only so huge historical session logs never time out the connection
          sessionRows = await safeCmd(['/user-manager/session/print', '?active=true'], 8000);
          routerRows = await safeCmd(['/user-manager/router/print'], 10000);
          limitRows = await safeCmd(['/user-manager/limitation/print'], 10000);
          profLimRows = await safeCmd(['/user-manager/profile-limitation/print'], 10000);
        } else {
          userRows = await safeCmd(['/tool/user-manager/user/print'], 18000);
          profileRows = await safeCmd(['/tool/user-manager/profile/print'], 12000);
          // On RouterOS v6, filter active sessions first (?active=true / ?active=yes) to avoid pulling 100k+ historical rows
          sessionRows = await safeCmd(['/tool/user-manager/session/print', '?active=true'], 6000);
          if (sessionRows.length === 0) {
            sessionRows = await safeCmd(['/tool/user-manager/session/print', '?active=yes'], 5000);
          }
          routerRows = await safeCmd(['/tool/user-manager/router/print'], 10000);
          limitRows = await safeCmd(['/tool/user-manager/profile/limitation/print'], 10000);
          profLimRows = await safeCmd(['/tool/user-manager/profile/profile-limitation/print'], 10000);
          paymentRows = await safeCmd(['/tool/user-manager/payment/print'], 5000);
        }
      },
      18000
    );
  }

  const webReachable = await webProbePromise;

  const limitations: UserManLimitation[] = limitRows.map((l, idx) => ({
    id: String(l['.id'] ?? `uml-${idx}`),
    name: String(l.name ?? ''),
    owner: String(l.owner ?? ''),
    downloadLimit: parseRosNumber(l['download-limit'], 0),
    uploadLimit: parseRosNumber(l['upload-limit'], 0),
    transferLimit: parseRosNumber(l['transfer-limit'], 0),
    uptimeLimit: String(l['uptime-limit'] ?? ''),
    rateLimitRx: String(l['rate-limit-rx'] ?? l['rate-limit'] ?? ''),
    rateLimitTx: String(l['rate-limit-tx'] ?? ''),
    groupName: String(l['group-name'] ?? ''),
    resetCountersInterval: String(l['reset-counters-interval'] ?? ''),
  }));

  const limByName = new Map<string, UserManLimitation>();
  for (const l of limitations) {
    if (l.name) limByName.set(l.name, l);
  }

  const limNameByProfile = new Map<string, string>();
  for (const pl of profLimRows) {
    const prof = String(pl.profile ?? '');
    const lim = String(pl.limitation ?? '');
    if (prof && lim) limNameByProfile.set(prof, lim);
  }

  const profiles: UserManProfile[] = profileRows.map((p, idx) => {
    const pname = String(p.name ?? '');
    const linkedLimName = limNameByProfile.get(pname) || String(p.limitation ?? '') || pname;
    const limObj = limByName.get(linkedLimName);
    const limRate =
      limObj && (limObj.rateLimitRx || limObj.rateLimitTx)
        ? `${limObj.rateLimitRx || '0'}/${limObj.rateLimitTx || '0'}`
        : '';
    return {
      id: String(p['.id'] ?? `ump-${idx}`),
      name: pname,
      nameForUsers: String(p['name-for-users'] ?? pname),
      validity: String(p.validity ?? p['validity-time'] ?? 'unlimited'),
      price: parseRosNumber(p.price, 0),
      startsWhen: String(p['starts-when'] ?? 'assigned'),
      rateLimit: String(p['rate-limit'] ?? '') || limRate,
      overrideSharedUsers: String(p['override-shared-users'] ?? 'off'),
      limitationName: limObj?.name || '',
      downloadLimit: limObj?.downloadLimit ?? 0,
      uploadLimit: limObj?.uploadLimit ?? 0,
      transferLimit: limObj?.transferLimit ?? 0,
      uptimeLimit: limObj?.uptimeLimit ?? '',
    };
  });

  const profileByName = new Map<string, UserManProfile>();
  const profileByNameLower = new Map<string, UserManProfile>();
  const profileValidityByName = new Map<string, string>();
  for (const p of profiles) {
    if (p.name) {
      const lower = p.name.trim().toLowerCase();
      profileByName.set(p.name, p);
      profileByNameLower.set(lower, p);
      const effVal = pickEffectiveValidity(p.validity, p.uptimeLimit);
      if (effVal) profileValidityByName.set(lower, effVal);
    }
  }

  const userProfiles: Array<UserManUserProfile & { startTime?: string }> = userProfileRows.map(
    (up, idx) => ({
      id: String(up['.id'] ?? `umup-${idx}`),
      user: String(up.user ?? ''),
      profile: String(up.profile ?? ''),
      state: String(up.state ?? ''),
      endTime: String(up['end-time'] ?? up['till-time'] ?? ''),
      startTime: String(up['start-time'] ?? ''),
    })
  );

  const v7ProfileByUser = selectBestV7UserProfiles(userProfiles, profileValidityByName);
  const latestV6PaymentByUser =
    detectedVersion === 'v6' ? extractLatestV6PaymentByUser(paymentRows) : new Map<string, Date>();

  const users: UserManUser[] = userRows.map((u, idx) => {
    const name = String(u.name ?? u.username ?? '');
    const disabled = parseRosBool(u.disabled);
    const lowerName = name.trim().toLowerCase();
    const v7Up = v7ProfileByUser.get(lowerName);
    const assignedProfile =
      v7Up?.profile ||
      String(u['actual-profile'] ?? u.profile ?? u.group ?? 'default');
    const profObj =
      profileByName.get(assignedProfile) ||
      profileByNameLower.get(assignedProfile.trim().toLowerCase());
    const firstName = String(u['first-name'] ?? '').trim();
    const lastName = String(u['last-name'] ?? '').trim();
    const rawComment = String(u.comment ?? '').trim();
    const parsedMeta = parseV7UserComment(rawComment);
    const nativePhone = String(u.phone ?? '').trim();
    const nativeLocation = String(u.location ?? '').trim();
    const fullName =
      [firstName, lastName].filter(Boolean).join(' ').trim() ||
      String(u['full-name'] ?? '').trim() ||
      parsedMeta.fullName ||
      rawComment ||
      '';
    const phone = nativePhone || parsedMeta.phone;
    const location = nativeLocation || parsedMeta.location;
    const comment =
      rawComment.includes('TEL:') || rawComment.includes('LOC:') || rawComment.includes('NOTE:')
        ? parsedMeta.comment
        : rawComment;
    const endTime = resolveMikrotikUserEndTime({
      userRow: u,
      v7UserProfile: v7Up,
      profileValidity: profObj?.validity || profObj?.uptimeLimit,
      latestV6Payment: latestV6PaymentByUser.get(lowerName) || null,
    });
    const stateRaw = (v7Up?.state || '').toLowerCase();
    const state: 'active' | 'disabled' | 'expired' = disabled
      ? 'disabled'
      : stateRaw.includes('used') || stateRaw.includes('expired')
        ? 'expired'
        : 'active';

    return {
      id: String(u['.id'] ?? `umu-${idx}`),
      name,
      password: String(u.password ?? ''),
      firstName,
      lastName,
      fullName,
      phone,
      email: String(u.email ?? '').trim(),
      location,
      group: String(u.group ?? u.customer ?? 'default'),
      profile: assignedProfile,
      sharedUsers: parseRosNumber(u['shared-users'], 1),
      disabled,
      uptimeUsed: String(u['uptime-used'] ?? '0s'),
      downloadUsed: parseRosNumber(u['download-used'], 0),
      uploadUsed: parseRosNumber(u['upload-used'], 0),
      downloadLimit: profObj?.downloadLimit ?? 0,
      uploadLimit: profObj?.uploadLimit ?? 0,
      transferLimit: profObj?.transferLimit ?? 0,
      uptimeLimit: profObj?.uptimeLimit || profObj?.validity || '',
      rateLimit: profObj?.rateLimit || '',
      endTime,
      comment,
      state,
    };
  });

  // RouterOS v6 Binary API omits `till-time` from `/tool/user-manager/user/print`.
  // Read `Till time` directly from User Manager's `/user` web status page when reachable.
  if (detectedVersion === 'v6') {
    await enrichV6UsersWithPortalTillTime(cfg, users);
  }

  const sessions: UserManSession[] = sessionRows.slice(-250).reverse().map((s, idx) => ({
    id: String(s['.id'] ?? `ums-${idx}`),
    user: String(s.user ?? ''),
    nasIp: String(s['nas-ip-address'] ?? s['nas-port-id'] ?? ''),
    callingStationId: String(s['calling-station-id'] ?? '').toUpperCase(),
    framedIp: String(s['user-ip'] ?? s['framed-ip-address'] ?? ''),
    uptime: String(s.uptime ?? '0s'),
    download: parseRosNumber(s.download, 0),
    upload: parseRosNumber(s.upload, 0),
    started: String(s.started ?? s['from-time'] ?? ''),
    ended: String(s.ended ?? s['till-time'] ?? ''),
    active: parseRosBool(s.active) || !s.ended,
  }));

  const routers: UserManRouter[] = routerRows.map((r, idx) => ({
    id: String(r['.id'] ?? `umr-${idx}`),
    name: String(r.name ?? ''),
    address: String(r.address ?? r['ip-address'] ?? ''),
    coaPort: parseRosNumber(r['coa-port'], 3799),
    disabled: parseRosBool(r.disabled),
  }));

  return {
    fetchedAt: new Date().toISOString(),
    url: cfg.url,
    version: detectedVersion,
    webReachable,
    users,
    profiles,
    limitations,
    userProfiles,
    sessions,
    routers,
  };
}

/**
 * Executes a RouterOS v6 User Manager command that accepts `=numbers=<id|username>`.
 * Tries `.id` first (if present), and falls back to `username` if RouterOS rejects `.id`.
 */
async function runV6UserNumbersCommand(
  mkCfg: MikrotikConnectionConfig,
  path: string,
  id: string,
  username: string
): Promise<void> {
  const primary = id || username;
  if (!primary) throw new Error('معرّف أو اسم المشترك مطلوب.');
  try {
    await runMikrotikCommand(mkCfg, path, { numbers: primary });
  } catch (err) {
    if (username && primary !== username) {
      await runMikrotikCommand(mkCfg, path, { numbers: username });
    } else {
      throw err;
    }
  }
}

/**
 * Builds an ordered, deduplicated list of real RouterOS v6 User Manager customer/owner names,
 * filtering out synthetic `'default'` placeholders that RouterOS v6 rejects on activation.
 */
function buildV6CustomerCandidates(rawCandidates: Array<string | undefined>): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of rawCandidates) {
    const clean = sanitizeText(raw || '', 64);
    if (!clean) continue;
    const lower = clean.toLowerCase();
    if (lower === 'default') continue;
    if (!seen.has(lower)) {
      seen.add(lower);
      out.push(clean);
    }
  }
  if (out.length === 0) out.push('admin');
  return out;
}

/**
 * Activates a RouterOS v6 User Manager profile reliably:
 *  - Targets `.id` first for all-digit usernames (e.g. phone numbers like `01012345678`) so
 *    RouterOS v6 never misinterprets numeric `=numbers=` as a CLI row index.
 *  - Verifies `actual-profile` after activation so silent v6 `!done` no-ops are caught immediately.
 *  - Automatically discovers real `/tool/user-manager/customer/print` logins and retries alternate
 *    `(numbers, customer)` pairs if the initial attempt fails or leaves `actual-profile` blank.
 */
async function activateV6ProfileWithVerification(
  mkCfg: MikrotikConnectionConfig,
  opts: {
    effectiveId: string;
    username: string;
    profile: string;
    customerCandidates: string[];
  }
): Promise<void> {
  const cleanId = sanitizeText(opts.effectiveId || '', 64);
  const cleanUser = sanitizeText(opts.username || '', 64);
  const cleanProfile = sanitizeText(opts.profile || '', 64);
  if (!cleanId && !cleanUser) throw new Error('معرّف أو اسم المشترك مطلوب لتفعيل الباقة.');
  if (!cleanProfile) throw new Error('اسم الباقة مطلوب لتفعيلها.');

  const isNumericUser = /^\d+$/.test(cleanUser);
  const numbersTargets: string[] = [];
  const addNum = (val: string) => {
    if (val && !numbersTargets.includes(val)) numbersTargets.push(val);
  };
  if (isNumericUser) {
    addNum(cleanId);
    addNum(cleanUser);
  } else {
    addNum(cleanUser);
    addNum(cleanId);
  }

  const verifyActiveProfile = async (): Promise<'verified' | 'empty' | 'unknown'> => {
    try {
      const uRows = await runMikrotikCommand(mkCfg, '/tool/user-manager/user/print');
      const found = uRows.find((u) => {
        const uId = String(u['.id'] ?? '').trim();
        const uName = String(u.username ?? u.name ?? '').trim();
        return (
          (cleanId && uId === cleanId) ||
          (cleanUser && uName.toLowerCase() === cleanUser.toLowerCase())
        );
      });
      if (!found) return 'unknown';
      const activeProf = String(found['actual-profile'] ?? found.profile ?? '').trim();
      if (activeProf) return 'verified';
      return 'empty';
    } catch {
      return 'unknown';
    }
  };

  const customers = [...opts.customerCandidates];
  let fetchedCustomers = false;
  const expandCustomersFromRouter = async () => {
    if (fetchedCustomers) return;
    fetchedCustomers = true;
    const custRows = await runMikrotikCommand(mkCfg, '/tool/user-manager/customer/print').catch(() => []);
    for (const r of custRows) {
      const login = sanitizeText(r.login || r.name || '', 64);
      if (login && !customers.some((c) => c.toLowerCase() === login.toLowerCase())) {
        customers.push(login);
      }
    }
  };

  const tried = new Set<string>();
  let lastError: unknown = null;

  const tryPair = async (numTarget: string, cust: string): Promise<boolean> => {
    const key = `${numTarget}::${cust.toLowerCase()}`;
    if (tried.has(key)) return false;
    tried.add(key);
    try {
      await runMikrotikCommand(mkCfg, '/tool/user-manager/user/create-and-activate-profile', {
        customer: cust,
        numbers: numTarget,
        profile: cleanProfile,
      });
      const check = await verifyActiveProfile();
      if (check === 'verified' || check === 'unknown') {
        return true;
      }
      lastError = new Error(
        `لم يتم ربط الباقة (${cleanProfile}) بحساب المشترك على الميكروتيك (actual-profile فارغ).`
      );
      return false;
    } catch (err) {
      lastError = err;
      return false;
    }
  };

  // Primary attempt (fast path: 1 command + 1 verification check)
  if (await tryPair(numbersTargets[0], customers[0])) {
    return;
  }

  // Fallback: expand real customer logins from router and try all remaining (numbers, customer) pairs
  await expandCustomersFromRouter();
  for (const cust of customers) {
    for (const numTarget of numbersTargets) {
      if (await tryPair(numTarget, cust)) {
        return;
      }
    }
  }

  if (lastError instanceof Error) {
    throw new Error(
      `فشل تفعيل الباقة الجديدة (${cleanProfile}) على الميكروتيك بعد تصفير العدادات: ${lastError.message}`
    );
  }
  throw new Error(
    `فشل تفعيل الباقة الجديدة (${cleanProfile}) على الميكروتيك — تحقق من مالك الباقة (customer/owner) في اليوزر مانجر.`
  );
}

/**
 * Best-effort disconnect of active PPPoE, Hotspot, and User Manager sessions for a subscriber
 * so MikroTik immediately starts metering the fresh/renewed package from 0 bytes.
 */
async function disconnectActiveSubscriberSessions(
  mkCfg: MikrotikConnectionConfig,
  version: 'v7' | 'v6',
  username: string
): Promise<{ pppDisconnected: number; hotspotDisconnected: number; umClosed: number }> {
  const cleanUser = sanitizeText(username, 64).toLowerCase();
  if (!cleanUser) return { pppDisconnected: 0, hotspotDisconnected: 0, umClosed: 0 };

  const isRest = mkCfg.protocol === 'rest-http' || mkCfg.protocol === 'rest-https';
  let pppDisconnected = 0;
  let hotspotDisconnected = 0;
  let umClosed = 0;

  // 1. Disconnect PPPoE active sessions
  try {
    const pppRows = isRest
      ? await runMikrotikCommand(mkCfg, '/ppp/active', undefined, 'GET')
      : await runMikrotikCommand(mkCfg, '/ppp/active/print');
    for (const row of pppRows) {
      const sid = String(row['.id'] ?? '');
      if (sid && String(row.name ?? '').trim().toLowerCase() === cleanUser) {
        if (isRest) {
          await runMikrotikCommand(mkCfg, `/ppp/active/${encodeURIComponent(sid)}`, undefined, 'DELETE').catch(() => undefined);
        } else {
          await runMikrotikCommand(mkCfg, '/ppp/active/remove', { '.id': sid }).catch(() => undefined);
        }
        pppDisconnected += 1;
      }
    }
  } catch {
    // Non-fatal: router may not run PPPoE or user may be offline
  }

  // 2. Disconnect Hotspot active sessions
  try {
    const hsRows = isRest
      ? await runMikrotikCommand(mkCfg, '/ip/hotspot/active', undefined, 'GET')
      : await runMikrotikCommand(mkCfg, '/ip/hotspot/active/print');
    for (const row of hsRows) {
      const sid = String(row['.id'] ?? '');
      if (sid && String(row.user ?? '').trim().toLowerCase() === cleanUser) {
        if (isRest) {
          await runMikrotikCommand(mkCfg, `/ip/hotspot/active/${encodeURIComponent(sid)}`, undefined, 'DELETE').catch(() => undefined);
        } else {
          await runMikrotikCommand(mkCfg, '/ip/hotspot/active/remove', { '.id': sid }).catch(() => undefined);
        }
        hotspotDisconnected += 1;
      }
    }
  } catch {
    // Non-fatal: router may not run Hotspot or user may be offline
  }

  // 2b. Remove Hotspot cookies so paused home devices do not auto-relogin
  try {
    const cookieRows = isRest
      ? await runMikrotikCommand(mkCfg, '/ip/hotspot/cookie', undefined, 'GET')
      : await runMikrotikCommand(mkCfg, '/ip/hotspot/cookie/print');
    for (const row of cookieRows) {
      const cid = String(row['.id'] ?? '');
      if (cid && String(row.user ?? '').trim().toLowerCase() === cleanUser) {
        if (isRest) {
          await runMikrotikCommand(mkCfg, `/ip/hotspot/cookie/${encodeURIComponent(cid)}`, undefined, 'DELETE').catch(() => undefined);
        } else {
          await runMikrotikCommand(mkCfg, '/ip/hotspot/cookie/remove', { '.id': cid }).catch(() => undefined);
        }
      }
    }
  } catch {
    // Non-fatal
  }

  // 3. Close any open User Manager session rows
  try {
    const sessPath = version === 'v7' ? '/user-manager/session/print' : '/tool/user-manager/session/print';
    const closePath = version === 'v7' ? '/user-manager/session/close-session' : '/tool/user-manager/session/close-session';
    const umRows = isRest && version === 'v7'
      ? await runMikrotikCommand(mkCfg, '/user-manager/session', undefined, 'GET')
      : await runMikrotikCommand(mkCfg, sessPath);
    for (const row of umRows) {
      const sid = String(row['.id'] ?? '');
      const isActive = parseRosBool(row.active) || !row.ended;
      if (sid && isActive && String(row.user ?? '').trim().toLowerCase() === cleanUser) {
        if (isRest && version === 'v7') {
          await runMikrotikCommand(mkCfg, closePath, { '.id': sid }, 'POST').catch(() => undefined);
        } else {
          await runMikrotikCommand(
            mkCfg,
            closePath,
            version === 'v6' ? { numbers: sid } : { '.id': sid }
          ).catch(() =>
            runMikrotikCommand(mkCfg, closePath, { '.id': sid }).catch(() => undefined)
          );
        }
        umClosed += 1;
      }
    }
  } catch {
    // Non-fatal
  }

  return { pppDisconnected, hotspotDisconnected, umClosed };
}

/**
 * Mirrors disabled/enabled state to matching local /ppp/secret and /ip/hotspot/user entries
 * (best-effort, non-fatal) so routers using local secrets alongside User Manager behave identically
 * across Windows/Web, Android, and OpenWrt 24/7 servers.
 */
async function syncLocalPppAndHotspotDisabled(
  mkCfg: MikrotikConnectionConfig,
  username: string,
  disabled: boolean
): Promise<void> {
  const cleanUser = sanitizeText(username, 64).toLowerCase();
  if (!cleanUser) return;
  const isRest = mkCfg.protocol === 'rest-http' || mkCfg.protocol === 'rest-https';
  const disabledVal = isRest ? (disabled ? 'true' : 'false') : disabled ? 'yes' : 'no';

  try {
    const pppSecrets = isRest
      ? await runMikrotikCommand(mkCfg, '/ppp/secret', undefined, 'GET')
      : await runMikrotikCommand(mkCfg, '/ppp/secret/print');
    for (const row of pppSecrets) {
      const sid = String(row['.id'] ?? '');
      if (sid && String(row.name ?? '').trim().toLowerCase() === cleanUser) {
        if (isRest) {
          await runMikrotikCommand(
            mkCfg,
            `/ppp/secret/${encodeURIComponent(sid)}`,
            { disabled: disabledVal },
            'PATCH'
          ).catch(() => undefined);
        } else {
          await runMikrotikCommand(mkCfg, '/ppp/secret/set', {
            '.id': sid,
            disabled: disabledVal,
          }).catch(() => undefined);
        }
      }
    }
  } catch {
    // Non-fatal: router may not have local PPPoE secrets
  }

  try {
    const hsUsers = isRest
      ? await runMikrotikCommand(mkCfg, '/ip/hotspot/user', undefined, 'GET')
      : await runMikrotikCommand(mkCfg, '/ip/hotspot/user/print');
    for (const row of hsUsers) {
      const sid = String(row['.id'] ?? '');
      const hsName = String(row.name ?? '').trim();
      if (
        sid &&
        hsName.toLowerCase() === cleanUser &&
        hsName.toLowerCase() !== 'default-trial'
      ) {
        if (isRest) {
          await runMikrotikCommand(
            mkCfg,
            `/ip/hotspot/user/${encodeURIComponent(sid)}`,
            { disabled: disabledVal },
            'PATCH'
          ).catch(() => undefined);
        } else {
          await runMikrotikCommand(mkCfg, '/ip/hotspot/user/set', {
            '.id': sid,
            disabled: disabledVal,
          }).catch(() => undefined);
        }
      }
    }
  } catch {
    // Non-fatal: router may not have local Hotspot users
  }
}

export async function executeUserManagerAction(
  cfg: UserManConnectionConfig,
  version: 'v7' | 'v6',
  action: string,
  params: Record<string, unknown>
): Promise<{ message: string; generated?: Array<{ username: string; password: string }> }> {
  const mkCfg =
    version === 'v6'
      ? {
          ...toMikrotikConfig(cfg),
          protocol: (cfg.useApiTls ? 'api-ssl' : 'api') as MikrotikProtocolMode,
          port: cfg.apiPort,
        }
      : toMikrotikConfig(cfg);
  const isRest = mkCfg.protocol === 'rest-http' || mkCfg.protocol === 'rest-https';
  const id = sanitizeText(params.id, 64);

  switch (action) {
    case 'add_user': {
      const name = sanitizeText(params.name, 64);
      const password = sanitizeText(params.password, 64);
      const firstName = sanitizeText(params.firstName || '', 64);
      const lastName = sanitizeText(params.lastName || '', 64);
      const phone = sanitizeText(params.phone || '', 40);
      const location = sanitizeText(params.location || '', 80);
      const group = sanitizeText(params.group || 'default', 64);
      const profile = sanitizeText(params.profile || '', 64);
      const sharedUsers = String(Math.max(1, Math.min(50, Number(params.sharedUsers || 1))));
      const ownerCombined = [firstName, lastName].filter(Boolean).join(' ').trim();
      const rawComment = sanitizeText(params.comment || '', 180);
      const v7Comment = formatV7UserComment({
        fullName: ownerCombined,
        phone,
        location,
        comment: rawComment,
      });
      if (!name || !password) throw new Error('اسم المشترك وكلمة المرور مطلوبان.');

      if (version === 'v7') {
        const payload: Record<string, string> = {
          name,
          password,
          group,
          'shared-users': sharedUsers,
        };
        if (v7Comment) payload.comment = v7Comment;
        if (isRest) {
          await runMikrotikCommand(mkCfg, '/user-manager/user', payload, 'PUT');
          if (profile) {
            await runMikrotikCommand(mkCfg, '/user-manager/user-profile', { user: name, profile }, 'PUT');
          }
        } else {
          await runMikrotikCommand(mkCfg, '/user-manager/user/add', payload);
          if (profile) {
            await runMikrotikCommand(mkCfg, '/user-manager/user-profile/add', { user: name, profile });
          }
        }
      } else {
        const customer = !group || group === 'default' ? cfg.username || 'admin' : group;
        const payload: Record<string, string> = {
          customer,
          username: name,
          password,
          'shared-users': sharedUsers,
        };
        if (firstName) payload['first-name'] = firstName;
        if (lastName) payload['last-name'] = lastName;
        if (phone) payload.phone = phone;
        if (location) payload.location = location;
        if (rawComment) payload.comment = rawComment;
        await runMikrotikCommand(mkCfg, '/tool/user-manager/user/add', payload);
        if (profile) {
          await runMikrotikCommand(mkCfg, '/tool/user-manager/user/create-and-activate-profile', {
            customer,
            numbers: name,
            profile,
          });
        }
      }
      return { message: `تم إضافة المشترك (${name}) في اليوزر مانجر بنجاح.` };
    }

    case 'update_user': {
      if (!id) throw new Error('معرّف المشترك مطلوب.');
      const payload: Record<string, string> = {};
      if (params.password) payload.password = sanitizeText(params.password, 64);
      if (params.group && version === 'v7') {
        payload.group = sanitizeText(params.group, 64);
      }
      if (params.sharedUsers !== undefined) {
        payload['shared-users'] = String(Math.max(1, Math.min(50, Number(params.sharedUsers))));
      }
      const firstName = params.firstName !== undefined ? sanitizeText(params.firstName, 64) : undefined;
      const lastName = params.lastName !== undefined ? sanitizeText(params.lastName, 64) : undefined;
      const phone = params.phone !== undefined ? sanitizeText(params.phone, 40) : undefined;
      const location = params.location !== undefined ? sanitizeText(params.location, 80) : undefined;
      if (version === 'v6') {
        if (firstName !== undefined) payload['first-name'] = firstName;
        if (lastName !== undefined) payload['last-name'] = lastName;
        if (phone !== undefined) payload.phone = phone;
        if (location !== undefined) payload.location = location;
        if (params.comment !== undefined) payload.comment = sanitizeText(params.comment, 180);
      } else {
        const ownerCombined = [firstName, lastName].filter(Boolean).join(' ').trim();
        const rawComment = params.comment !== undefined ? sanitizeText(params.comment, 180) : undefined;
        if (
          ownerCombined ||
          phone !== undefined ||
          location !== undefined ||
          rawComment !== undefined
        ) {
          payload.comment = formatV7UserComment({
            fullName: ownerCombined,
            phone,
            location,
            comment: rawComment,
          });
        }
      }
      if (params.disabled !== undefined) {
        payload.disabled = isRest
          ? Boolean(params.disabled)
            ? 'true'
            : 'false'
          : Boolean(params.disabled)
            ? 'yes'
            : 'no';
      }

      if (version === 'v7') {
        if (isRest) {
          await runMikrotikCommand(mkCfg, `/user-manager/user/${encodeURIComponent(id)}`, payload, 'PATCH');
          if (params.profile && params.name) {
            const targetUser = sanitizeText(params.name, 64);
            const targetProfile = sanitizeText(params.profile, 64);
            if (params.renewOnProfileChange) {
              const existingUps = await runMikrotikCommand(mkCfg, '/user-manager/user-profile', undefined, 'GET').catch(() => []);
              for (const up of existingUps) {
                const upId = String(up['.id'] ?? '');
                if (upId && String(up.user ?? '').toLowerCase() === targetUser.toLowerCase()) {
                  await runMikrotikCommand(mkCfg, `/user-manager/user-profile/${encodeURIComponent(upId)}`, undefined, 'DELETE').catch(() => undefined);
                }
              }
              await runMikrotikCommand(mkCfg, '/user-manager/user/reset-counters', { '.id': id }, 'POST').catch(() => undefined);
            }
            await runMikrotikCommand(
              mkCfg,
              '/user-manager/user-profile',
              { user: targetUser, profile: targetProfile },
              'PUT'
            );
            if (params.renewOnProfileChange) {
              await disconnectActiveSubscriberSessions(mkCfg, 'v7', targetUser);
            }
          }
        } else {
          await runMikrotikCommand(mkCfg, '/user-manager/user/set', { '.id': id, ...payload });
          if (params.profile && params.name) {
            const targetUser = sanitizeText(params.name, 64);
            const targetProfile = sanitizeText(params.profile, 64);
            if (params.renewOnProfileChange) {
              const existingUps = await runMikrotikCommand(mkCfg, '/user-manager/user-profile/print').catch(() => []);
              for (const up of existingUps) {
                const upId = String(up['.id'] ?? '');
                if (upId && String(up.user ?? '').toLowerCase() === targetUser.toLowerCase()) {
                  await runMikrotikCommand(mkCfg, '/user-manager/user-profile/remove', { '.id': upId }).catch(() => undefined);
                }
              }
              await runMikrotikCommand(mkCfg, '/user-manager/user/reset-counters', { '.id': id }).catch(() => undefined);
            }
            await runMikrotikCommand(mkCfg, '/user-manager/user-profile/add', {
              user: targetUser,
              profile: targetProfile,
            });
            if (params.renewOnProfileChange) {
              await disconnectActiveSubscriberSessions(mkCfg, 'v7', targetUser);
            }
          }
        }
      } else {
        const targetUserForFallback = sanitizeText(params.name || '', 64);
        try {
          await runMikrotikCommand(mkCfg, '/tool/user-manager/user/set', { '.id': id, ...payload });
        } catch (err) {
          if (targetUserForFallback) {
            await runMikrotikCommand(mkCfg, '/tool/user-manager/user/set', {
              numbers: targetUserForFallback,
              ...payload,
            });
          } else {
            throw err;
          }
        }
        if (params.profile && params.name) {
          const rawGroup = sanitizeText(params.group || '', 64);
          const customerCandidates = buildV6CustomerCandidates([
            rawGroup,
            cfg.username,
            'admin',
          ]);
          const targetUser = sanitizeText(params.name, 64);
          const targetProfile = sanitizeText(params.profile, 64);
          if (params.renewOnProfileChange) {
            await runV6UserNumbersCommand(mkCfg, '/tool/user-manager/user/clear-profiles', id, targetUser).catch(() => undefined);
            await runV6UserNumbersCommand(mkCfg, '/tool/user-manager/user/reset-counters', id, targetUser).catch(() => undefined);
          }
          await activateV6ProfileWithVerification(mkCfg, {
            effectiveId: id,
            username: targetUser,
            profile: targetProfile,
            customerCandidates,
          });
          if (params.renewOnProfileChange) {
            await disconnectActiveSubscriberSessions(mkCfg, 'v6', targetUser);
          }
        }
      }
      return { message: 'تم تعديل بيانات المشترك بنجاح.' };
    }

    case 'toggle_user': {
      if (!id) throw new Error('معرّف المشترك مطلوب.');
      const disabled = Boolean(params.disabled);
      const username = sanitizeText(params.name || params.username || '', 64);
      if (version === 'v7') {
        if (isRest) {
          await runMikrotikCommand(
            mkCfg,
            `/user-manager/user/${encodeURIComponent(id)}`,
            { disabled: disabled ? 'true' : 'false' },
            'PATCH'
          );
        } else {
          await runMikrotikCommand(mkCfg, '/user-manager/user/set', {
            '.id': id,
            disabled: disabled ? 'yes' : 'no',
          });
        }
      } else {
        await runMikrotikCommand(mkCfg, '/tool/user-manager/user/set', {
          '.id': id,
          disabled: disabled ? 'yes' : 'no',
        });
      }
      if (username) {
        await syncLocalPppAndHotspotDisabled(mkCfg, username, disabled).catch(() => undefined);
      }
      if (disabled && username) {
        await disconnectActiveSubscriberSessions(mkCfg, version, username).catch(() => undefined);
      }
      return { message: disabled ? 'تم تعطيل المشترك وفصل الجلسة النشطة.' : 'تم تفعيل المشترك.' };
    }

    case 'reset_counters': {
      const username = sanitizeText(params.name || params.username || '', 64);
      if (!id && !username) throw new Error('معرّف المشترك مطلوب.');
      if (version === 'v7') {
        if (isRest) {
          await runMikrotikCommand(mkCfg, '/user-manager/user/reset-counters', { '.id': id }, 'POST');
        } else {
          await runMikrotikCommand(mkCfg, '/user-manager/user/reset-counters', { '.id': id });
        }
      } else {
        // RouterOS v6 User Manager: real counter reset command is /tool/user-manager/user/reset-counters (=numbers=...)
        await runV6UserNumbersCommand(mkCfg, '/tool/user-manager/user/reset-counters', id, username);
      }

      let kicked = 0;
      if (username && params.disconnectSession !== false) {
        const res = await disconnectActiveSubscriberSessions(mkCfg, version, username);
        kicked = res.pppDisconnected + res.hotspotDisconnected;
      }
      return {
        message:
          kicked > 0
            ? `تم تصفير استهلاك المشترك بنجاح وفصل ${kicked} جلسة نشطة ليبدأ العد من الصفر.`
            : 'تم تصفير عدادات التحميل والرفع والوقت بنجاح.',
      };
    }

    case 'renew_package': {
      const requestedUsername = sanitizeText(params.name || params.username || '', 64);
      const requestedProfile = sanitizeText(params.profile || '', 64);
      const rawGroup = sanitizeText(params.group || '', 64);
      const shouldDisconnect = params.disconnectSession !== false;
      if (!id && !requestedUsername) throw new Error('معرّف أو اسم المشترك مطلوب للتجديد.');
      if (!requestedProfile) throw new Error('يرجى اختيار الباقة المطلوب تفعيلها.');

      // 0. Pre-flight: verify target profile exists BEFORE touching subscriber profiles or counters
      const profPath =
        version === 'v7'
          ? isRest
            ? '/user-manager/profile'
            : '/user-manager/profile/print'
          : '/tool/user-manager/profile/print';
      let profRows: Record<string, unknown>[];
      try {
        profRows = await runMikrotikCommand(
          mkCfg,
          profPath,
          undefined,
          version === 'v7' && isRest ? 'GET' : 'POST'
        );
      } catch {
        throw new Error(
          'تعذر قراءة قائمة الباقات من الميكروتيك للتحقق قبل التجديد — تم إيقاف العملية للحفاظ على باقة المشترك الحالية.'
        );
      }
      if (!Array.isArray(profRows) || profRows.length === 0) {
        throw new Error(
          `لا توجد باقات معرّفة في اليوزر مانجر بالميكروتيك (تعذر التحقق من «${requestedProfile}») — تم إيقاف التجديد للحفاظ على باقة المشترك.`
        );
      }
      const wantedLower = requestedProfile.toLowerCase();
      const matchedProf =
        profRows.find((r) => String(r.name ?? '').trim().toLowerCase() === wantedLower) ||
        profRows.find(
          (r) => String(r['name-for-users'] ?? '').trim().toLowerCase() === wantedLower
        );
      if (!matchedProf) {
        throw new Error(
          `الباقة «${requestedProfile}» غير موجودة في اليوزر مانجر بالميكروتيك — تم إيقاف التجديد للحفاظ على باقة المشترك الحالية.`
        );
      }
      const profile = String(matchedProf.name ?? requestedProfile).trim() || requestedProfile;
      const profileOwner = sanitizeText(matchedProf.owner || '', 64);

      // Always inspect the target user row on v6 (or when id is missing) so we know the exact
      // .id, exact username, and exact v6 User Manager customer owner before mutating anything.
      let effectiveId = id;
      let username = requestedUsername;
      let userCustomer = '';
      if (version === 'v6' || (!effectiveId && username)) {
        const userPath =
          version === 'v7'
            ? isRest
              ? '/user-manager/user'
              : '/user-manager/user/print'
            : '/tool/user-manager/user/print';
        const uRows = await runMikrotikCommand(
          mkCfg,
          userPath,
          undefined,
          version === 'v7' && isRest ? 'GET' : 'POST'
        ).catch(() => []);
        const foundU = uRows.find((u) => {
          const uId = String(u['.id'] ?? '').trim();
          const uName = String(u.username ?? u.name ?? '').trim();
          return (
            (effectiveId && uId === effectiveId) ||
            (username && uName.toLowerCase() === username.toLowerCase())
          );
        });
        if (foundU) {
          if (foundU['.id']) effectiveId = String(foundU['.id']);
          const exactName = String(foundU.username ?? foundU.name ?? '').trim();
          if (exactName) username = exactName;
          userCustomer = sanitizeText(foundU.customer || '', 64);
        }
      }

      if (version === 'v7') {
        if (!effectiveId) {
          throw new Error(`لم يُعثر على المشترك (${username}) في User Manager v7.`);
        }
        if (isRest) {
          // Capture old user-profile IDs first, add the new profile BEFORE removing old ones
          // so a mid-flight disconnect never leaves the subscriber without any profile.
          const oldUpIds: string[] = [];
          if (username) {
            const existingUps = await runMikrotikCommand(mkCfg, '/user-manager/user-profile', undefined, 'GET').catch(() => []);
            for (const up of existingUps) {
              const upId = String(up['.id'] ?? '');
              if (upId && String(up.user ?? '').toLowerCase() === username.toLowerCase()) {
                oldUpIds.push(upId);
              }
            }
          }
          await runMikrotikCommand(mkCfg, '/user-manager/user/reset-counters', { '.id': effectiveId }, 'POST');
          await runMikrotikCommand(mkCfg, `/user-manager/user/${encodeURIComponent(effectiveId)}`, { disabled: 'false' }, 'PATCH').catch(() => undefined);
          await runMikrotikCommand(
            mkCfg,
            '/user-manager/user-profile',
            { user: username || effectiveId, profile },
            'PUT'
          );
          for (const upId of oldUpIds) {
            await runMikrotikCommand(mkCfg, `/user-manager/user-profile/${encodeURIComponent(upId)}`, undefined, 'DELETE').catch(() => undefined);
          }
        } else {
          const oldUpIds: string[] = [];
          if (username) {
            const existingUps = await runMikrotikCommand(mkCfg, '/user-manager/user-profile/print').catch(() => []);
            for (const up of existingUps) {
              const upId = String(up['.id'] ?? '');
              if (upId && String(up.user ?? '').toLowerCase() === username.toLowerCase()) {
                oldUpIds.push(upId);
              }
            }
          }
          await runMikrotikCommand(mkCfg, '/user-manager/user/reset-counters', { '.id': effectiveId });
          await runMikrotikCommand(mkCfg, '/user-manager/user/set', { '.id': effectiveId, disabled: 'no' }).catch(() => undefined);
          await runMikrotikCommand(mkCfg, '/user-manager/user-profile/add', {
            user: username || effectiveId,
            profile,
          });
          for (const upId of oldUpIds) {
            await runMikrotikCommand(mkCfg, '/user-manager/user-profile/remove', { '.id': upId }).catch(() => undefined);
          }
        }
      } else {
        // RouterOS v6 User Manager atomic renewal:
        // 1. Clear old/expired profiles so they don't block activation
        await runV6UserNumbersCommand(mkCfg, '/tool/user-manager/user/clear-profiles', effectiveId, username).catch(() => undefined);
        // 2. Reset real consumption counters (download-used, upload-used, uptime-used -> 0)
        await runV6UserNumbersCommand(mkCfg, '/tool/user-manager/user/reset-counters', effectiveId, username);
        // 3. Ensure user account is enabled
        if (effectiveId) {
          await runMikrotikCommand(mkCfg, '/tool/user-manager/user/set', {
            '.id': effectiveId,
            disabled: 'no',
          }).catch(() => undefined);
        }
        // 4. Create & activate the selected package with real customer owner + numbers fallback + actual-profile verification
        const customerCandidates = buildV6CustomerCandidates([
          userCustomer,
          profileOwner,
          rawGroup,
          cfg.username,
          'admin',
        ]);
        await activateV6ProfileWithVerification(mkCfg, {
          effectiveId,
          username,
          profile,
          customerCandidates,
        });
      }

      // 5. Also ensure any local PPPoE secret or Hotspot user is enabled
      if (username) {
        await syncLocalPppAndHotspotDisabled(mkCfg, username, false).catch(() => undefined);
      }

      // 6. Disconnect active PPPoE / Hotspot / UM sessions so metering starts at 0 right away
      let kicked = 0;
      if (shouldDisconnect && username) {
        const res = await disconnectActiveSubscriberSessions(mkCfg, version, username);
        kicked = res.pppDisconnected + res.hotspotDisconnected;
      }

      return {
        message:
          kicked > 0
            ? `تم تجديد الباقة (${profile}) وتصفير العدادات وفصل الجلسة النشطة ليبدأ العد فوراً.`
            : `تم تجديد الباقة (${profile}) وتصفير العدادات وتفعيلها بنجاح.`,
      };
    }

    case 'delete_user': {
      if (!id) throw new Error('معرّف المشترك مطلوب.');
      if (version === 'v7') {
        if (isRest) {
          await runMikrotikCommand(mkCfg, `/user-manager/user/${encodeURIComponent(id)}`, undefined, 'DELETE');
        } else {
          await runMikrotikCommand(mkCfg, '/user-manager/user/remove', { '.id': id });
        }
      } else {
        await runMikrotikCommand(mkCfg, '/tool/user-manager/user/remove', { '.id': id });
      }
      return { message: 'تم حذف المشترك من اليوزر مانجر.' };
    }

    case 'generate_vouchers': {
      const count = Math.max(1, Math.min(50, Number(params.count || 5)));
      const prefix = sanitizeText(params.prefix || 'NW-', 12);
      const length = Math.max(4, Math.min(12, Number(params.length || 6)));
      const profile = sanitizeText(params.profile || '', 64);
      const group = sanitizeText(params.group || 'default', 64);
      const comment = sanitizeText(params.comment || 'دفعة كروت NetWatch', 100);
      const generated = generateVoucherCodes(count, prefix, length);

      for (const card of generated) {
        await executeUserManagerAction(cfg, version, 'add_user', {
          name: card.username,
          password: card.password,
          group,
          profile,
          sharedUsers: 1,
          comment,
        });
      }
      return {
        message: `تم توليد ${generated.length} كارت جديد بنجاح.`,
        generated,
      };
    }

    case 'add_profile': {
      const name = sanitizeText(params.name, 64);
      const nameForUsers = sanitizeText(params.nameForUsers || name, 64);
      const validity = sanitizeText(params.validity || '30d', 32);
      const price = String(Math.max(0, Number(params.price || 0)));
      if (!name) throw new Error('اسم الباقة مطلوب.');
      if (version === 'v7') {
        const payload = { name, 'name-for-users': nameForUsers, validity, price };
        if (isRest) {
          await runMikrotikCommand(mkCfg, '/user-manager/profile', payload, 'PUT');
        } else {
          await runMikrotikCommand(mkCfg, '/user-manager/profile/add', payload);
        }
      } else {
        await runMikrotikCommand(mkCfg, '/tool/user-manager/profile/add', {
          name,
          'name-for-users': nameForUsers,
          validity,
          price,
          owner: 'admin',
        });
      }
      return { message: `تم إنشاء الباقة (${name}) بنجاح.` };
    }

    case 'delete_profile': {
      if (!id) throw new Error('معرّف الباقة مطلوب.');
      if (version === 'v7') {
        if (isRest) {
          await runMikrotikCommand(mkCfg, `/user-manager/profile/${encodeURIComponent(id)}`, undefined, 'DELETE');
        } else {
          await runMikrotikCommand(mkCfg, '/user-manager/profile/remove', { '.id': id });
        }
      } else {
        await runMikrotikCommand(mkCfg, '/tool/user-manager/profile/remove', { '.id': id });
      }
      return { message: 'تم حذف الباقة.' };
    }

    case 'close_session': {
      if (!id) throw new Error('معرّف الجلسة مطلوب.');
      if (version === 'v7') {
        if (isRest) {
          await runMikrotikCommand(mkCfg, `/user-manager/session/${encodeURIComponent(id)}`, undefined, 'DELETE');
        } else {
          await runMikrotikCommand(mkCfg, '/user-manager/session/remove', { '.id': id });
        }
      } else {
        await runMikrotikCommand(mkCfg, '/tool/user-manager/session/close-session', { numbers: id });
      }
      return { message: 'تم إنهاء الجلسة بنجاح.' };
    }

    default:
      throw new Error(`إجراء غير مدعوم في اليوزر مانجر: ${action}`);
  }
}

export interface SyncSubscribersToUserManResult {
  updated: number;
  created: number;
  failed: number;
  errors: string[];
  message: string;
}

/**
 * Persists subscriber metadata (phone, fullName/first-name/last-name, location, comment/note,
 * password, enabled state, and optional profile) directly into MikroTik User Manager (v6 or v7)
 * so edits survive app reinstalls and remain authoritative on the router itself.
 */
export async function syncSubscribersToUserManager(
  cfg: UserManConnectionConfig,
  version: 'v7' | 'v6',
  subscribers: UserManUpsertSubscriberInput[]
): Promise<SyncSubscribersToUserManResult> {
  const mkCfg =
    version === 'v6'
      ? {
          ...toMikrotikConfig(cfg),
          protocol: (cfg.useApiTls ? 'api-ssl' : 'api') as MikrotikProtocolMode,
          port: cfg.apiPort,
        }
      : toMikrotikConfig(cfg);
  const isRest = mkCfg.protocol === 'rest-http' || mkCfg.protocol === 'rest-https';

  const [existingRows, profileRows] = await Promise.all([
    version === 'v7'
      ? runMikrotikCommand(mkCfg, isRest ? '/user-manager/user' : '/user-manager/user/print').catch(() => [])
      : runMikrotikCommand(mkCfg, '/tool/user-manager/user/print').catch(() => []),
    version === 'v7'
      ? runMikrotikCommand(mkCfg, isRest ? '/user-manager/profile' : '/user-manager/profile/print').catch(() => [])
      : runMikrotikCommand(mkCfg, '/tool/user-manager/profile/print').catch(() => []),
  ]);

  const byUsername = new Map<string, Record<string, unknown>>();
  let detectedCustomer = cfg.username || 'admin';
  for (const row of existingRows) {
    const uname = String(row.username ?? row.name ?? '').trim();
    if (uname) byUsername.set(uname.toLowerCase(), row);
    if (version === 'v6' && row.customer && String(row.customer).trim()) {
      detectedCustomer = String(row.customer).trim();
    }
  }

  const validProfiles = new Set(
    profileRows.map((p) => String(p.name ?? '').trim()).filter(Boolean)
  );

  let updated = 0;
  let created = 0;
  let failed = 0;
  const errors: string[] = [];

  for (const sub of subscribers) {
    const targetName = sanitizeText(sub.umUsername, 64);
    if (!targetName) continue;

    const prevName = sanitizeText(sub.previousUsername || '', 64);
    const existing =
      byUsername.get(targetName.toLowerCase()) ||
      (prevName ? byUsername.get(prevName.toLowerCase()) : undefined);

    const split =
      sub.firstName !== undefined || sub.lastName !== undefined
        ? {
            firstName: sanitizeText(sub.firstName || '', 64),
            lastName: sanitizeText(sub.lastName || '', 64),
          }
        : splitFullNameForUserMan(sub.fullName);
    const phone = sanitizeText(sub.phone || '', 40);
    const location = sanitizeText(sub.location || '', 80);
    const comment = sanitizeText(sub.comment || '', 180);
    const password = sanitizeText(sub.umPassword || '', 64);
    const profileName = sanitizeText(sub.profile || '', 64);
    const hasValidProfile = Boolean(profileName && validProfiles.has(profileName));

    try {
      if (existing) {
        const foundId = String(existing['.id'] ?? '');
        const existingUsername = String(existing.username ?? existing.name ?? targetName);
        if (version === 'v6') {
          const payload: Record<string, string> = {
            'first-name': split.firstName,
            'last-name': split.lastName,
            phone,
            location,
            comment,
          };
          if (password && password !== String(existing.password ?? '')) {
            payload.password = password;
          }
          if (sub.enabled !== undefined) {
            payload.disabled = sub.enabled ? 'no' : 'yes';
          }
          if (existingUsername.toLowerCase() !== targetName.toLowerCase()) {
            payload.username = targetName;
          }
          try {
            await runMikrotikCommand(
              mkCfg,
              '/tool/user-manager/user/set',
              foundId ? { '.id': foundId, ...payload } : { numbers: existingUsername, ...payload }
            );
          } catch {
            await runMikrotikCommand(mkCfg, '/tool/user-manager/user/set', {
              numbers: existingUsername,
              ...payload,
            });
          }
        } else {
          const v7Comment = formatV7UserComment({
            fullName: sub.fullName || [split.firstName, split.lastName].filter(Boolean).join(' '),
            phone,
            location,
            comment,
          });
          const payload: Record<string, string> = { comment: v7Comment };
          if (password && password !== String(existing.password ?? '')) {
            payload.password = password;
          }
          if (sub.enabled !== undefined) {
            payload.disabled = isRest
              ? sub.enabled
                ? 'false'
                : 'true'
              : sub.enabled
                ? 'no'
                : 'yes';
          }
          if (existingUsername.toLowerCase() !== targetName.toLowerCase()) {
            payload.name = targetName;
          }
          if (isRest) {
            await runMikrotikCommand(
              mkCfg,
              `/user-manager/user/${encodeURIComponent(foundId)}`,
              payload,
              'PATCH'
            );
          } else {
            await runMikrotikCommand(mkCfg, '/user-manager/user/set', {
              '.id': foundId,
              ...payload,
            });
          }
        }
        if (sub.enabled !== undefined) {
          await syncLocalPppAndHotspotDisabled(mkCfg, targetName, !sub.enabled).catch(() => undefined);
        }
        if (sub.enabled === false) {
          await disconnectActiveSubscriberSessions(mkCfg, version, targetName).catch(() => undefined);
        }
        updated += 1;
      } else {
        const finalPass = password || targetName;
        if (version === 'v6') {
          const payload: Record<string, string> = {
            customer: detectedCustomer,
            username: targetName,
            password: finalPass,
            'shared-users': String(Math.max(1, Math.min(50, Number(sub.sharedUsers || 1)))),
          };
          if (split.firstName) payload['first-name'] = split.firstName;
          if (split.lastName) payload['last-name'] = split.lastName;
          if (phone) payload.phone = phone;
          if (location) payload.location = location;
          if (comment) payload.comment = comment;
          if (sub.enabled === false) payload.disabled = 'yes';
          await runMikrotikCommand(mkCfg, '/tool/user-manager/user/add', payload);
          if (hasValidProfile) {
            await runMikrotikCommand(mkCfg, '/tool/user-manager/user/create-and-activate-profile', {
              customer: detectedCustomer,
              numbers: targetName,
              profile: profileName,
            }).catch(() => undefined);
          }
        } else {
          const v7Comment = formatV7UserComment({
            fullName: sub.fullName || [split.firstName, split.lastName].filter(Boolean).join(' '),
            phone,
            location,
            comment,
          });
          const payload: Record<string, string> = {
            name: targetName,
            password: finalPass,
            group: 'default',
            'shared-users': String(Math.max(1, Math.min(50, Number(sub.sharedUsers || 1)))),
          };
          if (v7Comment) payload.comment = v7Comment;
          if (sub.enabled === false) payload.disabled = isRest ? 'true' : 'yes';
          if (isRest) {
            await runMikrotikCommand(mkCfg, '/user-manager/user', payload, 'PUT');
            if (hasValidProfile) {
              await runMikrotikCommand(
                mkCfg,
                '/user-manager/user-profile',
                { user: targetName, profile: profileName },
                'PUT'
              ).catch(() => undefined);
            }
          } else {
            await runMikrotikCommand(mkCfg, '/user-manager/user/add', payload);
            if (hasValidProfile) {
              await runMikrotikCommand(mkCfg, '/user-manager/user-profile/add', {
                user: targetName,
                profile: profileName,
              }).catch(() => undefined);
            }
          }
        }
        created += 1;
      }
    } catch (err) {
      failed += 1;
      errors.push(`${targetName}: ${err instanceof Error ? err.message : 'خطأ غير معروف'}`);
    }
  }

  const parts: string[] = [];
  if (updated > 0) parts.push(`تحديث ${updated}`);
  if (created > 0) parts.push(`إضافة ${created}`);
  if (failed > 0) parts.push(`فشل ${failed}`);
  const message =
    parts.length > 0
      ? `تم حفظ البيانات في اليوزر مانجر بالميكروتيك (${parts.join(' · ')}).`
      : 'لا توجد تعديلات لحفظها في اليوزر مانجر.';

  return { updated, created, failed, errors, message };
}

