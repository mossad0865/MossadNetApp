import type { LocalAdminVault } from './adminVault';
import { isAdminVaultConfigured } from './adminVault';
import { resolveApiBaseUrl, shouldUseDirectNativeNetwork } from './apiBase';
import {
  nativeSyncSubscribersToUserManager,
  parseUserManUrlClient,
  type NativeUserManConfig,
} from './nativeBridge';
import { portalProfileToUserManInput, type UserManUpsertSubscriberInput } from './usermanMeta';
import type { PortalConfig, PortalProfile } from '../types/netwatch';

export interface MikroTikWriteBackResult {
  syncedToMikrotik: boolean;
  updated: number;
  created: number;
  failed: number;
  version?: 'v6' | 'v7';
  skippedReason?: 'demo' | 'vault_unconfigured' | 'unreachable';
  message: string;
  error?: string;
}

/**
 * Resolves the active MikroTik User Manager connection settings from the local Admin Vault
 * (falling back to non-secret host/URL in portalConfig). Never stores or sends credentials to Firestore.
 */
export function resolveUserManSyncConfig(
  adminVault: LocalAdminVault,
  portalConfig: PortalConfig
): { ok: true; url: string; apiPort: number; useApiTls: boolean; username: string; password: string; version: 'auto' | 'v6' | 'v7' } | { ok: false; reason: 'vault_unconfigured' } {
  const host = (adminVault.mikrotikHost || portalConfig.routerHost || '').trim();
  const rawUrl = (adminVault.usermanUrl || portalConfig.usermanUrl || (host ? `http://${host}/userman` : '')).trim();
  const username = (
    adminVault.usermanUseSameCreds
      ? adminVault.mikrotikUsername
      : adminVault.usermanUsername || adminVault.mikrotikUsername
  ).trim();
  const password = adminVault.usermanUseSameCreds
    ? adminVault.mikrotikPassword
    : adminVault.usermanPassword || adminVault.mikrotikPassword;

  if (!rawUrl || !username || !isAdminVaultConfigured(adminVault)) {
    return { ok: false, reason: 'vault_unconfigured' };
  }

  return {
    ok: true,
    url: rawUrl,
    apiPort: Number(adminVault.mikrotikPort || portalConfig.routerApiPort || 8728) || 8728,
    useApiTls: adminVault.mikrotikProtocol === 'api-ssl',
    username,
    password,
    version: adminVault.usermanVersion || 'auto',
  };
}

/**
 * Writes one or more subscriber profiles (phone, fullName, location, comment, password, enabled)
 * directly back into MikroTik User Manager (v6/v7) via Android Native TCP or Desktop/Web backend.
 */
export async function pushSubscribersToMikrotikUserManager(
  adminVault: LocalAdminVault,
  portalConfig: PortalConfig,
  profiles: Array<{ profile: PortalProfile; previousUsername?: string }>,
  options?: { isDemo?: boolean }
): Promise<MikroTikWriteBackResult> {
  if (profiles.length === 0) {
    return {
      syncedToMikrotik: false,
      updated: 0,
      created: 0,
      failed: 0,
      message: 'لا توجد بيانات عملاء لرفعها للميكروتيك.',
    };
  }

  const inputs: UserManUpsertSubscriberInput[] = profiles.map(({ profile, previousUsername }) =>
    portalProfileToUserManInput(profile, previousUsername)
  );

  const usingNative = shouldUseDirectNativeNetwork(false);
  if (options?.isDemo && !usingNative) {
    return {
      syncedToMikrotik: false,
      updated: 0,
      created: 0,
      failed: 0,
      skippedReason: 'demo',
      message: 'الوضع التجريبي مفعّل — اربط راوتر الميكروتيك الحقيقي لحفظ التعديلات في اليوزر مانجر مباشرة.',
    };
  }

  const cfgRes = resolveUserManSyncConfig(adminVault, portalConfig);
  if (!cfgRes.ok) {
    return {
      syncedToMikrotik: false,
      updated: 0,
      created: 0,
      failed: 0,
      skippedReason: 'vault_unconfigured',
      message: 'أكمل بيانات دخول الميكروتيك في تبويب «الإعداد والربط» لتفعيل الحفظ التلقائي داخل اليوزر مانجر.',
    };
  }

  try {
    if (usingNative) {
      const parsed = parseUserManUrlClient(cfgRes.url);
      const nativeCfg: NativeUserManConfig = {
        url: parsed.normalizedUrl,
        host: parsed.host,
        webPort: parsed.webPort,
        apiPort: cfgRes.apiPort,
        basePath: parsed.basePath,
        useHttps: parsed.useHttps,
        useApiTls: cfgRes.useApiTls,
        username: cfgRes.username,
        password: cfgRes.password,
        preferredVersion: cfgRes.version,
        transport: 'api',
      };
      const res = await nativeSyncSubscribersToUserManager(nativeCfg, inputs);
      return {
        syncedToMikrotik: res.updated + res.created > 0 && res.failed < inputs.length,
        updated: res.updated,
        created: res.created,
        failed: res.failed,
        version: res.version,
        message: res.message,
        error: res.errors[0],
      };
    }

    const apiBase = resolveApiBaseUrl(false, '');
    const res = await fetch(`${apiBase}/api/userman/sync-subscribers`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'NetWatch',
      },
      body: JSON.stringify({
        url: cfgRes.url,
        version: cfgRes.version,
        transport: 'api',
        apiPort: cfgRes.apiPort,
        useApiTls: cfgRes.useApiTls,
        username: cfgRes.username,
        password: cfgRes.password,
        subscribers: inputs,
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      return {
        syncedToMikrotik: false,
        updated: 0,
        created: 0,
        failed: inputs.length,
        skippedReason: 'unreachable',
        message: data.error || 'تعذر الوصول لراوتر الميكروتيك حالياً.',
        error: data.error || 'تعذر الوصول لراوتر الميكروتيك حالياً.',
      };
    }

    return {
      syncedToMikrotik: Boolean(data.ok),
      updated: Number(data.updated || 0),
      created: Number(data.created || 0),
      failed: Number(data.failed || 0),
      version: data.version === 'v6' || data.version === 'v7' ? data.version : undefined,
      message: String(data.message || 'تم حفظ التعديلات في اليوزر مانجر بالميكروتيك بنجاح.'),
      error: Array.isArray(data.errors) && data.errors.length > 0 ? String(data.errors[0]) : undefined,
    };
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : 'تعذر الاتصال باليوزر مانجر بالميكروتيك.';
    return {
      syncedToMikrotik: false,
      updated: 0,
      created: 0,
      failed: inputs.length,
      skippedReason: 'unreachable',
      message: errMsg,
      error: errMsg,
    };
  }
}
