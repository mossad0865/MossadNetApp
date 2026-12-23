import 'dotenv/config';
import express, { type NextFunction, type Request, type Response } from 'express';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  executeMikrotikAction,
  fetchFullMikrotikSnapshot,
  testMikrotikConnection,
  type MikrotikConnectionConfig,
  type MikrotikProtocolMode,
} from './server/mikrotikClient.ts';
import {
  allowPrivateLanFromEnv,
  EphemeralSessionStore,
  extractBearerToken,
  FixedWindowRateLimiter,
  parseUserManagerUrl,
  sanitizeText,
  validateAndResolveHost,
  validatePort,
  validatePrivateSubnetPrefix,
  verifyFirebaseIdToken,
} from './server/security.ts';
import {
  detectAndTestUserManager,
  executeUserManagerAction,
  fetchUserManagerSnapshot,
  syncSubscribersToUserManager,
  type UserManConnectionConfig,
  type UserManVersion,
} from './server/usermanClient.ts';
import type { UserManUpsertSubscriberInput } from './src/lib/usermanMeta.ts';

const resolvedDirname =
  typeof __dirname !== 'undefined' ? __dirname : path.dirname(fileURLToPath(import.meta.url));

function resolveFirebaseProjectId(): string {
  if (process.env.FIREBASE_PROJECT_ID) return process.env.FIREBASE_PROJECT_ID.trim();
  try {
    const cfgPath = path.resolve(resolvedDirname, 'firebase-applet-config.json');
    if (fs.existsSync(cfgPath)) {
      const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf8')) as { projectId?: string };
      if (parsed.projectId) return String(parsed.projectId).trim();
    }
  } catch {
    // fallback below
  }
  return 'nth-tranquility-8c43l';
}

const FIREBASE_PROJECT_ID = resolveFirebaseProjectId();

const ALLOWED_MK_PROTOCOLS: ReadonlySet<string> = new Set([
  'api',
  'api-ssl',
  'rest-http',
  'rest-https',
]);

interface StoredUserManSession {
  config: UserManConnectionConfig;
  version: 'v7' | 'v6';
}

const mkSessions = new EphemeralSessionStore<MikrotikConnectionConfig>(30 * 60_000, 100);
const umSessions = new EphemeralSessionStore<StoredUserManSession>(30 * 60_000, 100);
const connectRateLimiter = new FixedWindowRateLimiter(60_000, 30, 2000);
const scanRateLimiter = new FixedWindowRateLimiter(60_000, 10, 1000);

const CAPACITOR_ORIGINS: ReadonlySet<string> = new Set([
  'https://localhost',
  'http://localhost',
  'capacitor://localhost',
]);

function applyScopedCors(req: Request, res: Response): boolean {
  const origin = req.headers.origin;
  if (!origin) return true;
  const hostHeader = String(req.headers.host || '').split(',')[0].trim();
  const forwardedHost = String(req.headers['x-forwarded-host'] || '').split(',')[0].trim();

  let sameHost = false;
  try {
    const originHost = new URL(origin).host;
    sameHost = Boolean(
      (hostHeader && originHost === hostHeader) ||
      (forwardedHost && originHost === forwardedHost)
    );
  } catch {
    return false;
  }

  if (sameHost || CAPACITOR_ORIGINS.has(origin)) {
    if (CAPACITOR_ORIGINS.has(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      res.setHeader(
        'Access-Control-Allow-Headers',
        'Content-Type, Authorization, X-Requested-With, X-Firebase-Token'
      );
    }
    return true;
  }
  return false;
}

function shouldEnforceCloudAuth(): boolean {
  if (process.env.NETWATCH_REQUIRE_AUTH === 'false') return false;
  if (process.env.NETWATCH_REQUIRE_AUTH === 'true') return true;
  // Embedded desktop server binds 127.0.0.1 only; private LAN mode runs locally on the operator's PC
  if (process.env.MOSSAD_DESKTOP_EMBED === '1') return false;
  if (allowPrivateLanFromEnv()) return false;
  // Hosted cloud / production servers MUST require a verified Firebase ID token
  return Boolean(process.env.K_SERVICE || process.env.NODE_ENV === 'production');
}

function createRateLimitMiddleware(limiter: FixedWindowRateLimiter, bucket: string) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const ip = req.ip || req.socket.remoteAddress || 'unknown';
    const check = limiter.allow(`${bucket}:${ip}`);
    if (!check.allowed) {
      res.setHeader('Retry-After', String(check.retryAfterSec));
      res.status(429).json({
        error: `تم تجاوز الحد المسموح من الطلبات. حاول مرة أخرى بعد ${check.retryAfterSec} ثانية.`,
      });
      return;
    }
    next();
  };
}

const rateLimitConnect = createRateLimitMiddleware(connectRateLimiter, 'connect');
const rateLimitScan = createRateLimitMiddleware(scanRateLimiter, 'scan');

async function requireApiHeader(req: Request, res: Response, next: NextFunction): Promise<void> {
  if (!applyScopedCors(req, res)) {
    res.status(403).json({ error: 'طلب غير مصرح به من مصدر خارجي.' });
    return;
  }
  if (req.method === 'OPTIONS') {
    res.status(204).end();
    return;
  }
  if (req.method !== 'GET' && req.headers['x-requested-with'] !== 'NetWatch') {
    res.status(403).json({ error: 'رأس الأمان X-Requested-With مطلوب.' });
    return;
  }
  if (shouldEnforceCloudAuth()) {
    const fbHeader = req.headers['x-firebase-token'];
    const fbToken = typeof fbHeader === 'string' ? fbHeader.trim() : '';
    if (!fbToken) {
      res.status(401).json({ error: 'يجب تسجيل الدخول بحساب مصادق عليه للوصول إلى الخادم السحابي.' });
      return;
    }
    const verified = await verifyFirebaseIdToken(fbToken, FIREBASE_PROJECT_ID);
    const isPrimaryOwner = (verified?.email || '').trim().toLowerCase() === 'mohs76766@gmail.com';
    if (!verified || (!verified.emailVerified && !isPrimaryOwner)) {
      res.status(401).json({ error: 'رمز المصادقة غير صالح أو منتهي الصلاحية أو البريد غير مفعّل.' });
      return;
    }
  }
  next();
}

export interface CreateAppOptions {
  distDir?: string;
  staticOnly?: boolean;
}

export async function createApp(options: CreateAppOptions = {}) {
  const app = express();
  app.set('trust proxy', 1);
  app.disable('x-powered-by');
  app.use(express.json({ limit: '512kb' }));

  app.options('/api/*', requireApiHeader);

  app.get('/api/health', (req: Request, res: Response) => {
    applyScopedCors(req, res);
    res.json({
      ok: true,
      allowPrivateLan: allowPrivateLanFromEnv(),
      ts: new Date().toISOString(),
    });
  });

  // --- MikroTik Direct Connection API ---
  app.post('/api/mikrotik/connect', requireApiHeader, rateLimitConnect, async (req: Request, res: Response) => {
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const protocolRaw = String(body.protocol ?? 'api');
      if (!ALLOWED_MK_PROTOCOLS.has(protocolRaw)) {
        res.status(400).json({ error: 'بروتوكول الاتصال غير صالح.' });
        return;
      }
      const protocol = protocolRaw as MikrotikProtocolMode;
      const defaultPort =
        protocol === 'api'
          ? 8728
          : protocol === 'api-ssl'
            ? 8729
            : protocol === 'rest-https'
              ? 443
              : 80;
      const port = validatePort(body.port, defaultPort);
      if (!port) {
        res.status(400).json({ error: 'رقم المنفذ (Port) يجب أن يكون بين 1 و 65535.' });
        return;
      }

      const username = sanitizeText(body.username, 80);
      const password = String(body.password ?? '').slice(0, 128);
      if (!username) {
        res.status(400).json({ error: 'اسم مستخدم الميكروتيك مطلوب.' });
        return;
      }

      const hostCheck = await validateAndResolveHost(
        String(body.host ?? ''),
        allowPrivateLanFromEnv()
      );
      if (!hostCheck.ok || !hostCheck.host) {
        res.status(400).json({
          error: hostCheck.error || 'عنوان جهاز الميكروتيك غير صالح.',
          isPrivateLan: Boolean(hostCheck.isPrivateLan),
        });
        return;
      }

      const config: MikrotikConnectionConfig = {
        host: hostCheck.host,
        resolvedIp: hostCheck.resolvedIp,
        port,
        username,
        password,
        protocol,
        insecureTls: Boolean(body.insecureTls ?? true),
      };

      const info = await testMikrotikConnection(config);
      const sessionToken = mkSessions.create(config);
      const snapshot = await fetchFullMikrotikSnapshot(config);

      res.json({
        ok: true,
        sessionToken,
        info,
        snapshot,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'تعذر الاتصال بجهاز الميكروتيك.';
      res.status(502).json({ error: message });
    }
  });

  app.post('/api/mikrotik/snapshot', requireApiHeader, async (req: Request, res: Response) => {
    try {
      const token = extractBearerToken(req.headers.authorization);
      const config = mkSessions.get(token);
      if (!config) {
        res.status(401).json({ error: 'انتهت جلسة الميكروتيك. يرجى إعادة الاتصال.' });
        return;
      }
      const snapshot = await fetchFullMikrotikSnapshot(config);
      res.json({ ok: true, snapshot });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'فشل قراءة البيانات من الميكروتيك.';
      res.status(502).json({ error: message });
    }
  });

  app.post('/api/mikrotik/action', requireApiHeader, async (req: Request, res: Response) => {
    try {
      const token = extractBearerToken(req.headers.authorization);
      const config = mkSessions.get(token);
      if (!config) {
        res.status(401).json({ error: 'انتهت جلسة الميكروتيك. يرجى إعادة الاتصال.' });
        return;
      }
      const body = (req.body ?? {}) as Record<string, unknown>;
      const action = sanitizeText(body.action, 48);
      const params =
        body.params && typeof body.params === 'object' && !Array.isArray(body.params)
          ? (body.params as Record<string, unknown>)
          : {};
      const result = await executeMikrotikAction(config, action, params);
      const snapshot = await fetchFullMikrotikSnapshot(config);
      res.json({ ok: true, message: result.message, snapshot });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'تعذر تنفيذ الإجراء على الميكروتيك.';
      res.status(400).json({ error: message });
    }
  });

  app.post('/api/mikrotik/disconnect', requireApiHeader, (req: Request, res: Response) => {
    const token = extractBearerToken(req.headers.authorization);
    mkSessions.delete(token);
    res.json({ ok: true });
  });

  // --- MikroTik User Manager Direct API ---
  app.post('/api/userman/connect', requireApiHeader, rateLimitConnect, async (req: Request, res: Response) => {
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const parsed = parseUserManagerUrl(String(body.url ?? ''));
      if (!parsed.ok || !parsed.host || !parsed.port || !parsed.normalizedUrl) {
        res.status(400).json({ error: parsed.error || 'رابط اليوزر مانجر غير صالح.' });
        return;
      }

      const hostCheck = await validateAndResolveHost(parsed.host, allowPrivateLanFromEnv());
      if (!hostCheck.ok || !hostCheck.host) {
        res.status(400).json({
          error: hostCheck.error || 'عنوان اليوزر مانجر غير مسموح به.',
          isPrivateLan: Boolean(hostCheck.isPrivateLan),
        });
        return;
      }

      const username = sanitizeText(body.username, 80);
      const password = String(body.password ?? '').slice(0, 128);
      if (!username) {
        res.status(400).json({ error: 'اسم مستخدم اليوزر مانجر مطلوب.' });
        return;
      }

      const apiPort = validatePort(body.apiPort, body.useApiTls ? 8729 : 8728);
      if (!apiPort) {
        res.status(400).json({ error: 'رقم منفذ API غير صالح.' });
        return;
      }

      const preferredVersionRaw = String(body.version ?? 'auto');
      const preferredVersion: UserManVersion =
        preferredVersionRaw === 'v7' || preferredVersionRaw === 'v6' ? preferredVersionRaw : 'auto';
      const transport = body.transport === 'rest' ? 'rest' : 'api';

      const config: UserManConnectionConfig = {
        url: parsed.normalizedUrl,
        host: hostCheck.host,
        resolvedIp: hostCheck.resolvedIp,
        webPort: parsed.port,
        apiPort,
        basePath: parsed.basePath || '/userman',
        useHttps: parsed.protocol === 'https:',
        useApiTls: Boolean(body.useApiTls),
        username,
        password,
        preferredVersion,
        transport,
        insecureTls: Boolean(body.insecureTls ?? true),
      };

      const detected = await detectAndTestUserManager(config);
      const sessionToken = umSessions.create({ config, version: detected.version });
      const snapshot = await fetchUserManagerSnapshot(config, detected.version);

      res.json({
        ok: true,
        sessionToken,
        version: detected.version,
        webReachable: detected.webReachable,
        snapshot,
      });
    } catch (err) {
      const message =
        err instanceof Error
          ? err.message
          : 'تعذر الاتصال باليوزر مانجر. تحقق من الرابط والمنفذ وبيانات الدخول.';
      res.status(502).json({ error: message });
    }
  });

  app.post('/api/userman/data', requireApiHeader, async (req: Request, res: Response) => {
    try {
      const token = extractBearerToken(req.headers.authorization);
      const session = umSessions.get(token);
      if (!session) {
        res.status(401).json({ error: 'انتهت جلسة اليوزر مانجر. يرجى إعادة الاتصال.' });
        return;
      }
      const snapshot = await fetchUserManagerSnapshot(session.config, session.version);
      res.json({ ok: true, snapshot });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'فشل قراءة بيانات اليوزر مانجر.';
      res.status(502).json({ error: message });
    }
  });

  app.post('/api/userman/action', requireApiHeader, async (req: Request, res: Response) => {
    try {
      const token = extractBearerToken(req.headers.authorization);
      const session = umSessions.get(token);
      if (!session) {
        res.status(401).json({ error: 'انتهت جلسة اليوزر مانجر. يرجى إعادة الاتصال.' });
        return;
      }
      const body = (req.body ?? {}) as Record<string, unknown>;
      const action = sanitizeText(body.action, 48);
      const params =
        body.params && typeof body.params === 'object' && !Array.isArray(body.params)
          ? (body.params as Record<string, unknown>)
          : {};
      const result = await executeUserManagerAction(session.config, session.version, action, params);
      const snapshot = await fetchUserManagerSnapshot(session.config, session.version);
      res.json({
        ok: true,
        message: result.message,
        generated: result.generated,
        snapshot,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'تعذر تنفيذ التعديل في اليوزر مانجر.';
      res.status(400).json({ error: message });
    }
  });

  app.post('/api/userman/disconnect', requireApiHeader, (req: Request, res: Response) => {
    const token = extractBearerToken(req.headers.authorization);
    umSessions.delete(token);
    res.json({ ok: true });
  });

  app.post('/api/userman/sync-subscribers', requireApiHeader, rateLimitConnect, async (req: Request, res: Response) => {
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const parsed = parseUserManagerUrl(String(body.url ?? ''));
      if (!parsed.ok || !parsed.host || !parsed.port || !parsed.normalizedUrl) {
        res.status(400).json({ error: parsed.error || 'رابط اليوزر مانجر غير صالح.' });
        return;
      }

      const hostCheck = await validateAndResolveHost(parsed.host, allowPrivateLanFromEnv());
      if (!hostCheck.ok || !hostCheck.host) {
        res.status(400).json({
          error: hostCheck.error || 'عنوان اليوزر مانجر غير مسموح به.',
          isPrivateLan: Boolean(hostCheck.isPrivateLan),
        });
        return;
      }

      const username = sanitizeText(body.username, 80);
      const password = String(body.password ?? '').slice(0, 128);
      if (!username) {
        res.status(400).json({ error: 'اسم مستخدم اليوزر مانجر مطلوب.' });
        return;
      }

      const apiPort = validatePort(body.apiPort, body.useApiTls ? 8729 : 8728);
      if (!apiPort) {
        res.status(400).json({ error: 'رقم منفذ API غير صالح.' });
        return;
      }

      const subscribersRaw = Array.isArray(body.subscribers) ? body.subscribers : [];
      if (subscribersRaw.length === 0 || subscribersRaw.length > 500) {
        res.status(400).json({ error: 'قائمة المشتركين المطلوب حفظها غير صالحة.' });
        return;
      }

      const preferredVersionRaw = String(body.version ?? 'auto');
      const preferredVersion: UserManVersion =
        preferredVersionRaw === 'v7' || preferredVersionRaw === 'v6' ? preferredVersionRaw : 'auto';
      const transport = body.transport === 'rest' ? 'rest' : 'api';

      const config: UserManConnectionConfig = {
        url: parsed.normalizedUrl,
        host: hostCheck.host,
        resolvedIp: hostCheck.resolvedIp,
        webPort: parsed.port,
        apiPort,
        basePath: parsed.basePath || '/userman',
        useHttps: parsed.protocol === 'https:',
        useApiTls: Boolean(body.useApiTls),
        username,
        password,
        preferredVersion,
        transport,
        insecureTls: Boolean(body.insecureTls ?? true),
      };

      const detected = await detectAndTestUserManager(config);
      const result = await syncSubscribersToUserManager(
        config,
        detected.version,
        subscribersRaw as UserManUpsertSubscriberInput[]
      );

      res.json({
        ok: result.failed < subscribersRaw.length,
        version: detected.version,
        ...result,
      });
    } catch (err) {
      const message =
        err instanceof Error
          ? err.message
          : 'تعذر كتابة بيانات المشتركين في اليوزر مانجر بالميكروتيك.';
      res.status(502).json({ error: message });
    }
  });

  // --- Direct Device Probe & LAN Subnet Scanner (for Local / Self-Hosted Server) ---
  const tcpProbePort = (host: string, port: number, timeoutMs: number): Promise<number | null> =>
    new Promise((resolve) => {
      const sock = new net.Socket();
      const start = Date.now();
      let settled = false;
      const finish = (val: number | null) => {
        if (settled) return;
        settled = true;
        sock.destroy();
        resolve(val);
      };
      sock.setTimeout(timeoutMs);
      sock.once('connect', () => finish(Math.max(0.5, Date.now() - start)));
      sock.once('timeout', () => finish(null));
      sock.once('error', () => finish(null));
      sock.connect(port, host);
    });

  const probeHostServer = async (ip: string, timeoutMs = 800) => {
    const ports = [80, 8080, 443, 8728, 8291, 8081, 8443, 81, 22, 23];
    const results = await Promise.all(ports.map(async (p) => ({ p, ms: await tcpProbePort(ip, p, timeoutMs) })));
    const open = results.filter((r) => r.ms !== null);
    const openPorts = open.map((r) => r.p);
    const latencyMs = open.length ? Math.min(...open.map((r) => r.ms as number)) : 0;
    let title = '';
    let serverHeader = '';
    let wwwAuth = '';
    let location = '';
    let bodySnippet = '';
    let webPort = 0;
    let webHttps = false;

    const webCandidates: Array<{ port: number; https: boolean }> = [
      { port: 80, https: false },
      { port: 8080, https: false },
      { port: 8081, https: false },
      { port: 81, https: false },
      { port: 443, https: true },
      { port: 8443, https: true },
    ];
    for (const c of webCandidates) {
      if (openPorts.includes(c.port)) {
        webPort = c.port;
        webHttps = c.https;
        break;
      }
    }

    if (webPort > 0 && !webHttps) {
      try {
        const ctrl = new AbortController();
        const t = setTimeout(() => ctrl.abort(), 1100);
        const resp = await fetch(`http://${ip}:${webPort}/`, { redirect: 'manual', signal: ctrl.signal });
        clearTimeout(t);
        serverHeader = resp.headers.get('server') || '';
        wwwAuth = resp.headers.get('www-authenticate') || '';
        location = resp.headers.get('location') || '';
        const text = (await resp.text()).slice(0, 6144);
        bodySnippet = text.slice(0, 3072);
        const m = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(text);
        if (m) title = m[1].replace(/\s+/g, ' ').trim().slice(0, 80);
      } catch {
        // ignore banner timeout
      }
    }

    const combined = `${title} ${serverHeader} ${wwwAuth} ${location} ${bodySnippet}`.toLowerCase();
    let vendor = 'other';
    if (openPorts.includes(8728) || openPorts.includes(8291) || combined.includes('mikrotik') || combined.includes('routeros') || combined.includes('webfig')) {
      vendor = 'mikrotik';
    } else if (combined.includes('dd-wrt') || combined.includes('ddwrt')) {
      vendor = 'ddwrt';
    } else if (combined.includes('openwrt') || combined.includes('luci')) {
      vendor = 'openwrt';
    } else if (
      combined.includes('ubiquiti') ||
      combined.includes('airos') ||
      combined.includes('ubnt') ||
      combined.includes('unifi') ||
      combined.includes('edgeos') ||
      combined.includes('login.cgi') ||
      combined.includes('nanostation') ||
      combined.includes('litebeam') ||
      combined.includes('powerbeam')
    ) {
      vendor = 'ubnt';
    } else if (combined.includes('cambium') || combined.includes('epmp') || combined.includes('cnmaestro')) {
      vendor = 'cambium';
    } else if (
      combined.includes('tp-link') ||
      combined.includes('tplink') ||
      combined.includes('pharos') ||
      combined.includes('tl-wr') ||
      combined.includes('tl-wa') ||
      combined.includes('archer') ||
      combined.includes('router webserver') ||
      combined.includes('cpe210') ||
      combined.includes('cpe510')
    ) {
      vendor = 'tplink';
    } else if (combined.includes('netis') || combined.includes('wf24') || combined.includes('netcore')) {
      vendor = 'netis';
    }

    return {
      ip,
      reachable: openPorts.length > 0,
      latencyMs: Math.round(latencyMs * 10) / 10,
      openPorts,
      vendor,
      title,
      serverHeader,
      wwwAuth,
      location,
      webPort,
      webHttps,
    };
  };

  app.post('/api/network/probe', requireApiHeader, rateLimitConnect, async (req: Request, res: Response) => {
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const hostCheck = await validateAndResolveHost(String(body.host ?? ''), allowPrivateLanFromEnv());
      if (!hostCheck.ok || !hostCheck.resolvedIp) {
        res.status(400).json({ error: hostCheck.error || 'عنوان الجهاز غير صالح.', isPrivateLan: Boolean(hostCheck.isPrivateLan) });
        return;
      }
      const probe = await probeHostServer(hostCheck.resolvedIp, 900);
      res.json({ ok: true, probe });
    } catch (err) {
      res.status(502).json({ error: err instanceof Error ? err.message : 'فشل فحص الجهاز.' });
    }
  });

  app.post('/api/network/scan', requireApiHeader, rateLimitScan, async (req: Request, res: Response) => {
    try {
      if (!allowPrivateLanFromEnv()) {
        res.status(400).json({
          isPrivateLan: true,
          error:
            'مسح الشبكة الداخلية (192.168.x.x) يعمل مباشرة من تطبيق الأندرويد APK على هاتفك أو عبر تشغيل الخادم المحلي بـ NETWATCH_ALLOW_PRIVATE_LAN=true.',
        });
        return;
      }
      const body = (req.body ?? {}) as Record<string, unknown>;
      const prefixCheck = validatePrivateSubnetPrefix(body.subnetPrefix);
      if (!prefixCheck.ok) {
        res.status(400).json({ error: prefixCheck.error });
        return;
      }
      const prefix = prefixCheck.prefix;
      const ips = Array.from({ length: 254 }, (_, i) => `${prefix}.${i + 1}`);
      const found: Array<Awaited<ReturnType<typeof probeHostServer>>> = [];
      const BATCH = 32;
      for (let i = 0; i < ips.length; i += BATCH) {
        const chunk = await Promise.all(ips.slice(i, i + BATCH).map((ip) => probeHostServer(ip, 380)));
        for (const item of chunk) {
          if (item.reachable) found.push(item);
        }
      }
      res.json({ ok: true, subnetPrefix: prefix, devices: found });
    } catch (err) {
      res.status(502).json({ error: err instanceof Error ? err.message : 'تعذر مسح الشبكة.' });
    }
  });

  // --- Frontend Serving (Vite middleware in dev, dist/ in production/desktop) ---
  const isProd = options.staticOnly || process.env.NODE_ENV === 'production';
  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false, ws: false },
      appType: 'spa',
    });
    // HMR is disabled in middlewareMode; serve a lightweight /@vite/client stub
    // that preserves dev CSS injection without opening a failing WebSocket.
    app.get('/@vite/client', (_req: Request, res: Response) => {
      res.type('application/javascript').send(`
const sheetsMap = new Map();
export function updateStyle(id, content) {
  let style = sheetsMap.get(id);
  if (!style) {
    style = document.createElement('style');
    style.setAttribute('type', 'text/css');
    style.setAttribute('data-vite-dev-id', id);
    style.textContent = content;
    document.head.appendChild(style);
    sheetsMap.set(id, style);
  } else {
    style.textContent = content;
  }
}
export function removeStyle(id) {
  const style = sheetsMap.get(id);
  if (style) {
    document.head.removeChild(style);
    sheetsMap.delete(id);
  }
}
export function createHotContext() {
  return {
    data: {},
    accept() {},
    acceptExports() {},
    dispose() {},
    prune() {},
    decline() {},
    invalidate() {},
    on() {},
    off() {},
    send() {},
  };
}
export function injectQuery(url) { return url; }
export class ErrorOverlay {}
`);
    });
    app.use(vite.middlewares);
  } else {
    const distDir = options.distDir ? path.resolve(options.distDir) : path.resolve(resolvedDirname, 'dist');
    if (fs.existsSync(distDir)) {
      app.use(express.static(distDir));
      app.get('*', (_req: Request, res: Response) => {
        res.sendFile(path.join(distDir, 'index.html'));
      });
    }
  }

  return app;
}

if (process.env.MOSSAD_DESKTOP_EMBED !== '1') {
  const PORT = Number(process.env.PORT || 3000);
  createApp()
    .then((app) => {
      app.listen(PORT, '0.0.0.0', () => {
        console.log(`NetWatch server listening on http://0.0.0.0:${PORT}`);
      });
    })
    .catch((err) => {
      console.error('Failed starting NetWatch server:', err);
      process.exit(1);
    });
}
