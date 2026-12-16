import {
  runMikrotikCommand,
  type MikrotikConnectionConfig,
  type MikrotikProtocolMode,
} from './mikrotikClient.ts';
import { parseRosBool, parseRosNumber } from './mikrotikProtocol.ts';
import { generateVoucherCodes, sanitizeText } from './security.ts';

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

async function probeWebUrl(cfg: UserManConnectionConfig): Promise<boolean> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 4500);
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
  const webReachable = await probeWebUrl(cfg);

  if (cfg.preferredVersion === 'v7' || cfg.preferredVersion === 'auto') {
    try {
      await runMikrotikCommand(
        mkCfg,
        cfg.transport === 'rest' ? '/user-manager/user' : '/user-manager/user/print'
      );
      return { version: 'v7', webReachable };
    } catch (err) {
      if (cfg.preferredVersion === 'v7') throw err;
    }
  }

  // Try RouterOS v6 User Manager via API
  const v6Cfg: MikrotikConnectionConfig = {
    ...mkCfg,
    protocol: cfg.useApiTls ? 'api-ssl' : 'api',
    port: cfg.apiPort,
  };
  await runMikrotikCommand(v6Cfg, '/tool/user-manager/user/print');
  return { version: 'v6', webReachable };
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

  const safeList = async (v7Api: string, v7Rest: string, v6Api: string) => {
    try {
      if (detectedVersion === 'v7') {
        return await runMikrotikCommand(mkCfg, isRest ? v7Rest : v7Api);
      }
      return await runMikrotikCommand(mkCfg, v6Api);
    } catch {
      return [];
    }
  };

  const [webReachable, userRows, profileRows, userProfileRows, sessionRows, routerRows, limitRows, profLimRows] =
    await Promise.all([
      probeWebUrl(cfg),
      safeList('/user-manager/user/print', '/user-manager/user', '/tool/user-manager/user/print'),
      safeList(
        '/user-manager/profile/print',
        '/user-manager/profile',
        '/tool/user-manager/profile/print'
      ),
      detectedVersion === 'v7'
        ? safeList('/user-manager/user-profile/print', '/user-manager/user-profile', '')
        : Promise.resolve([]),
      safeList(
        '/user-manager/session/print',
        '/user-manager/session',
        '/tool/user-manager/session/print'
      ),
      safeList(
        '/user-manager/router/print',
        '/user-manager/router',
        '/tool/user-manager/router/print'
      ),
      safeList(
        '/user-manager/limitation/print',
        '/user-manager/limitation',
        '/tool/user-manager/profile/limitation/print'
      ),
      safeList(
        '/user-manager/profile-limitation/print',
        '/user-manager/profile-limitation',
        '/tool/user-manager/profile/profile-limitation/print'
      ),
    ]);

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
      validity: String(p.validity ?? 'unlimited'),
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
  for (const p of profiles) {
    if (p.name) profileByName.set(p.name, p);
  }

  const userProfiles: UserManUserProfile[] = userProfileRows.map((up, idx) => ({
    id: String(up['.id'] ?? `umup-${idx}`),
    user: String(up.user ?? ''),
    profile: String(up.profile ?? ''),
    state: String(up.state ?? ''),
    endTime: String(up['end-time'] ?? ''),
  }));

  const v7ProfileByUser = new Map<string, UserManUserProfile>();
  for (const up of userProfiles) {
    if (up.user && up.profile) {
      const prev = v7ProfileByUser.get(up.user);
      if (!prev || up.state === 'running-active') {
        v7ProfileByUser.set(up.user, up);
      }
    }
  }

  const users: UserManUser[] = userRows.map((u, idx) => {
    const name = String(u.name ?? u.username ?? '');
    const disabled = parseRosBool(u.disabled);
    const v7Up = v7ProfileByUser.get(name);
    const assignedProfile =
      v7Up?.profile ||
      String(u['actual-profile'] ?? u.profile ?? u.group ?? 'default');
    const profObj = profileByName.get(assignedProfile);
    const firstName = String(u['first-name'] ?? '').trim();
    const lastName = String(u['last-name'] ?? '').trim();
    const comment = String(u.comment ?? '').trim();
    const fullName =
      [firstName, lastName].filter(Boolean).join(' ').trim() ||
      String(u['full-name'] ?? '').trim() ||
      comment ||
      '';
    const endTime = v7Up?.endTime || String(u['till-time'] ?? u['end-time'] ?? u['valid-until'] ?? '');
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
      phone: String(u.phone ?? '').trim(),
      email: String(u.email ?? '').trim(),
      location: String(u.location ?? '').trim(),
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
      const rawComment = sanitizeText(params.comment || '', 120);
      const v7Comment = rawComment || [ownerCombined, phone].filter(Boolean).join(' - ').slice(0, 120);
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
      if (params.group) {
        if (version === 'v7') payload.group = sanitizeText(params.group, 64);
        else payload.customer = sanitizeText(params.group, 64);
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
        if (params.comment !== undefined) payload.comment = sanitizeText(params.comment, 120);
      } else {
        const ownerCombined = [firstName, lastName].filter(Boolean).join(' ').trim();
        const rawComment = params.comment !== undefined ? sanitizeText(params.comment, 120) : undefined;
        if (rawComment) payload.comment = rawComment;
        else if (ownerCombined) payload.comment = [ownerCombined, phone].filter(Boolean).join(' - ').slice(0, 120);
        else if (rawComment !== undefined) payload.comment = rawComment;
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
            await runMikrotikCommand(
              mkCfg,
              '/user-manager/user-profile',
              { user: sanitizeText(params.name, 64), profile: sanitizeText(params.profile, 64) },
              'PUT'
            );
          }
        } else {
          await runMikrotikCommand(mkCfg, '/user-manager/user/set', { '.id': id, ...payload });
          if (params.profile && params.name) {
            await runMikrotikCommand(mkCfg, '/user-manager/user-profile/add', {
              user: sanitizeText(params.name, 64),
              profile: sanitizeText(params.profile, 64),
            });
          }
        }
      } else {
        await runMikrotikCommand(mkCfg, '/tool/user-manager/user/set', { '.id': id, ...payload });
        if (params.profile && params.name) {
          const customer = sanitizeText(params.group || cfg.username || 'admin', 64);
          await runMikrotikCommand(mkCfg, '/tool/user-manager/user/create-and-activate-profile', {
            customer,
            numbers: sanitizeText(params.name, 64),
            profile: sanitizeText(params.profile, 64),
          });
        }
      }
      return { message: 'تم تعديل بيانات المشترك بنجاح.' };
    }

    case 'toggle_user': {
      if (!id) throw new Error('معرّف المشترك مطلوب.');
      const disabled = Boolean(params.disabled);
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
      return { message: disabled ? 'تم تعطيل المشترك.' : 'تم تفعيل المشترك.' };
    }

    case 'reset_counters': {
      if (!id) throw new Error('معرّف المشترك مطلوب.');
      if (version === 'v7') {
        if (isRest) {
          await runMikrotikCommand(mkCfg, '/user-manager/user/reset-counters', { '.id': id }, 'POST');
        } else {
          await runMikrotikCommand(mkCfg, '/user-manager/user/reset-counters', { '.id': id });
        }
      } else {
        await runMikrotikCommand(mkCfg, '/tool/user-manager/user/clear-profiles', { numbers: id });
      }
      return { message: 'تم تصفير استهلاك المشترك بنجاح.' };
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
