import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import tls from 'node:tls';
import {
  computeLegacyMd5Response,
  encodeSentence,
  parseRosBool,
  parseRosNumber,
  SentenceStreamParser,
  type RouterOSSentence,
} from './mikrotikProtocol.ts';
import { sanitizeText } from './security.ts';

export type MikrotikProtocolMode = 'api' | 'api-ssl' | 'rest-http' | 'rest-https';

export interface MikrotikConnectionConfig {
  host: string;
  resolvedIp?: string;
  port: number;
  username: string;
  password: string;
  protocol: MikrotikProtocolMode;
  insecureTls?: boolean;
}

export interface MikrotikFullSnapshot {
  fetchedAt: string;
  protocol: MikrotikProtocolMode;
  host: string;
  identity: string;
  resource: {
    version: string;
    boardName: string;
    architecture: string;
    cpu: string;
    cpuCount: number;
    cpuLoad: number;
    freeMemory: number;
    totalMemory: number;
    memPct: number;
    freeHddSpace: number;
    totalHddSpace: number;
    uptime: string;
  };
  routerboard: {
    model: string;
    serialNumber: string;
    firmwareType: string;
    currentFirmware: string;
  };
  health: Array<{ name: string; value: string; type: string }>;
  leds: Array<{ id: string; leds: string; type: string; interfaceName: string; disabled: boolean }>;
  interfaces: Array<{
    id: string;
    name: string;
    type: string;
    macAddress: string;
    running: boolean;
    disabled: boolean;
    rxBytes: number;
    txBytes: number;
    rxBps: number;
    txBps: number;
    linkDowns: number;
    comment: string;
  }>;
  ipAddresses: Array<{
    id: string;
    address: string;
    network: string;
    interfaceName: string;
    disabled: boolean;
    comment: string;
  }>;
  pppActive: Array<{
    id: string;
    name: string;
    service: string;
    callerId: string;
    address: string;
    uptime: string;
    encoding: string;
  }>;
  pppSecrets: Array<{
    id: string;
    name: string;
    service: string;
    profile: string;
    localAddress: string;
    remoteAddress: string;
    disabled: boolean;
    comment: string;
    lastLoggedOut: string;
  }>;
  pppProfiles: string[];
  hotspotActive: Array<{
    id: string;
    user: string;
    address: string;
    macAddress: string;
    server: string;
    uptime: string;
    bytesIn: number;
    bytesOut: number;
  }>;
  hotspotUsers: Array<{
    id: string;
    name: string;
    profile: string;
    server: string;
    uptime: string;
    bytesIn: number;
    bytesOut: number;
    disabled: boolean;
    comment: string;
  }>;
  hotspotProfiles: string[];
  wireless: Array<{
    id: string;
    interfaceName: string;
    macAddress: string;
    signalDbm: number | null;
    txRate: string;
    rxRate: string;
    ccq: number | null;
    uptime: string;
    comment: string;
  }>;
  dhcpLeases: Array<{
    id: string;
    address: string;
    macAddress: string;
    hostName: string;
    server: string;
    status: string;
    dynamic: boolean;
    disabled: boolean;
    expiresAfter: string;
    comment: string;
  }>;
  queues: Array<{
    id: string;
    name: string;
    target: string;
    maxLimit: string;
    bytes: string;
    rate: string;
    disabled: boolean;
    comment: string;
  }>;
  logs: Array<{
    id: string;
    time: string;
    topics: string;
    message: string;
  }>;
}

export class BinaryApiSession {
  private socket: net.Socket | tls.TLSSocket | null = null;
  private parser = new SentenceStreamParser();
  private queue: RouterOSSentence[] = [];
  private waiters: Array<{
    resolve: (rows: Record<string, string>[]) => void;
    reject: (err: Error) => void;
    collected: Record<string, string>[];
    trapError?: Error;
    timer: ReturnType<typeof setTimeout>;
  }> = [];

  async connect(config: MikrotikConnectionConfig, timeoutMs = 8000): Promise<void> {
    const targetHost = config.resolvedIp || config.host;
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        sock.destroy();
        reject(new Error(`انتهت مهلة الاتصال بالراوتر (${config.host}:${config.port}). تأكد من فتح منفذ API.`));
      }, timeoutMs);

      const onConnected = () => {
        clearTimeout(timer);
        resolve();
      };

      const sock =
        config.protocol === 'api-ssl'
          ? tls.connect(
              {
                host: targetHost,
                port: config.port,
                servername: net.isIP(config.host) ? undefined : config.host,
                rejectUnauthorized: !config.insecureTls,
              },
              onConnected
            )
          : net.connect({ host: targetHost, port: config.port }, onConnected);

      this.socket = sock;

      sock.on('error', (err) => {
        clearTimeout(timer);
        this.failAllWaiters(err);
        reject(new Error(`فشل الاتصال بالراوتر: ${err.message}`));
      });

      sock.on('close', () => {
        this.failAllWaiters(new Error('انقطع الاتصال مع راوتر الميكروتيك.'));
      });

      sock.on('data', (chunk: Buffer) => {
        try {
          const sentences = this.parser.push(chunk);
          for (const s of sentences) {
            this.handleSentence(s);
          }
        } catch (err) {
          this.failAllWaiters(err instanceof Error ? err : new Error(String(err)));
        }
      });
    });

    // Attempt RouterOS 6.43+ login first
    const loginWords = ['/login', `=name=${config.username}`, `=password=${config.password}`];
    let loginReply = await this.commandRaw(loginWords, timeoutMs);
    let doneSentence = loginReply.find((s) => s.type === '!done');
    let trapSentence = loginReply.find((s) => s.type === '!trap' || s.type === '!fatal');

    // Legacy pre-6.43 RouterOS may reject inline =name/=password with !trap instead of returning =ret=.
    // In that case, retry with an empty /login request to obtain the MD5 challenge.
    if (trapSentence && !doneSentence?.attrs.ret) {
      const challengeReply = await this.commandRaw(['/login'], timeoutMs);
      const challengeDone = challengeReply.find((s) => s.type === '!done');
      if (challengeDone?.attrs.ret) {
        loginReply = challengeReply;
        doneSentence = challengeDone;
        trapSentence = undefined;
      }
    }

    if (trapSentence) {
      throw new Error(trapSentence.attrs.message || 'فشل تسجيل الدخول: اسم المستخدم أو كلمة المرور غير صحيحة.');
    }

    // Legacy pre-6.43 RouterOS returns `ret` challenge hex
    if (doneSentence?.attrs.ret) {
      const response = computeLegacyMd5Response(config.password, doneSentence.attrs.ret);
      const legacyReply = await this.commandRaw(
        ['/login', `=name=${config.username}`, `=response=${response}`],
        timeoutMs
      );
      const legacyTrap = legacyReply.find((s) => s.type === '!trap' || s.type === '!fatal');
      if (legacyTrap) {
        throw new Error(legacyTrap.attrs.message || 'فشل تسجيل الدخول (بروتوكول RouterOS القديم).');
      }
    }
  }

  private handleSentence(sentence: RouterOSSentence): void {
    const waiter = this.waiters[0];
    if (!waiter) {
      this.queue.push(sentence);
      return;
    }

    if (sentence.type === '!re') {
      waiter.collected.push(sentence.attrs);
    } else if (sentence.type === '!trap') {
      // RouterOS Binary API ALWAYS emits a trailing !done after !trap.
      // Record the trap error and keep the waiter active until !done arrives so the
      // trailing !done is consumed by THIS command instead of desynchronizing the next command.
      waiter.trapError = new Error(sentence.attrs.message || 'رفض راوتر الميكروتيك تنفيذ الأمر.');
    } else if (sentence.type === '!done') {
      this.waiters.shift();
      clearTimeout(waiter.timer);
      if (waiter.trapError) {
        waiter.reject(waiter.trapError);
        return;
      }
      if (Object.keys(sentence.attrs).length > 0 && waiter.collected.length === 0) {
        waiter.collected.push({ __done: '1', ...sentence.attrs });
      }
      waiter.resolve(waiter.collected);
    } else if (sentence.type === '!fatal') {
      this.waiters.shift();
      clearTimeout(waiter.timer);
      waiter.reject(new Error(sentence.attrs.message || 'أنهى راوتر الميكروتيك الاتصال بشكل غير متوقع.'));
    }
  }

  private failAllWaiters(err: Error): void {
    while (this.waiters.length > 0) {
      const w = this.waiters.shift();
      if (w) {
        clearTimeout(w.timer);
        w.reject(err);
      }
    }
  }

  private drainQueuedSentences(): void {
    while (this.queue.length > 0 && this.waiters.length > 0) {
      const next = this.queue.shift();
      if (next) this.handleSentence(next);
    }
  }

  private commandRaw(words: string[], timeoutMs = 8000): Promise<RouterOSSentence[]> {
    return new Promise((resolve, reject) => {
      if (!this.socket || this.socket.destroyed) {
        reject(new Error('الاتصال بالراوتر مغلق.'));
        return;
      }
      const sentences: RouterOSSentence[] = [];
      const timer = setTimeout(() => {
        const idx = this.waiters.findIndex((w) => w.timer === timer);
        if (idx >= 0) this.waiters.splice(idx, 1);
        reject(new Error('انتهت مهلة استجابة الراوتر للأمر.'));
      }, timeoutMs);

      this.waiters.push({
        collected: [],
        timer,
        resolve: (rows) => {
          for (const r of rows) {
            if (r.__done === '1') {
              const copy = { ...r };
              delete copy.__done;
              sentences.push({ type: '!done', attrs: copy });
            } else {
              sentences.push({ type: '!re', attrs: r });
            }
          }
          if (!sentences.some((s) => s.type === '!done')) {
            sentences.push({ type: '!done', attrs: {} });
          }
          resolve(sentences);
        },
        reject: (err) => {
          sentences.push({ type: '!trap', attrs: { message: err.message } });
          resolve(sentences);
        },
      });

      this.socket.write(encodeSentence(words));
      this.drainQueuedSentences();
    });
  }

  async command(words: string[], timeoutMs = 8000): Promise<Record<string, string>[]> {
    if (!this.socket || this.socket.destroyed) {
      throw new Error('الاتصال بالراوتر مغلق.');
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const idx = this.waiters.findIndex((w) => w.timer === timer);
        if (idx >= 0) this.waiters.splice(idx, 1);
        reject(new Error(`انتهت مهلة قراءة ${words[0]}`));
      }, timeoutMs);

      this.waiters.push({
        collected: [],
        timer,
        resolve,
        reject,
      });

      this.socket!.write(encodeSentence(words));
      this.drainQueuedSentences();
    });
  }

  close(): void {
    if (this.socket && !this.socket.destroyed) {
      this.socket.end();
      this.socket.destroy();
    }
    this.socket = null;
  }
}

function sendRouterOsRestRequest(
  config: MikrotikConnectionConfig,
  cleanPath: string,
  method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
  bodyStr: string | undefined,
  timeoutMs: number
): Promise<{ status: number; statusText: string; text: string }> {
  return new Promise((resolve, reject) => {
    const isHttps = config.protocol === 'rest-https';
    const targetHost = config.resolvedIp || config.host;
    const basic = Buffer.from(`${config.username}:${config.password}`, 'utf8').toString('base64');
    const headers: Record<string, string | number> = {
      Host: config.host,
      Authorization: `Basic ${basic}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    };
    if (bodyStr !== undefined) {
      headers['Content-Length'] = Buffer.byteLength(bodyStr, 'utf8');
    }

    const reqOpts: https.RequestOptions = {
      host: targetHost,
      port: config.port,
      path: `/rest${cleanPath}`,
      method,
      headers,
      timeout: timeoutMs,
      ...(isHttps
        ? {
            servername: net.isIP(config.host) ? undefined : config.host,
            rejectUnauthorized: !config.insecureTls,
          }
        : {}),
    };

    const req = (isHttps ? https : http).request(reqOpts, (res) => {
      const chunks: Buffer[] = [];
      let totalLen = 0;
      const MAX_BYTES = 10 * 1024 * 1024;
      res.on('data', (chunk: Buffer) => {
        totalLen += chunk.length;
        if (totalLen > MAX_BYTES) {
          req.destroy(new Error('تجاوزت استجابة RouterOS REST الحد الأقصى للحجم.'));
          return;
        }
        chunks.push(chunk);
      });
      res.on('end', () => {
        resolve({
          status: res.statusCode || 0,
          statusText: res.statusMessage || '',
          text: Buffer.concat(chunks).toString('utf8'),
        });
      });
      res.on('error', reject);
    });

    req.on('timeout', () => {
      req.destroy(new Error(`انتهت مهلة الاتصال بـ REST API على ${config.host}:${config.port}`));
    });
    req.on('error', reject);

    if (bodyStr !== undefined) {
      req.write(bodyStr, 'utf8');
    }
    req.end();
  });
}

export async function runMikrotikCommand(
  config: MikrotikConnectionConfig,
  path: string,
  params?: Record<string, string>,
  method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE' = 'GET',
  timeoutMs = 8000
): Promise<Record<string, unknown>[]> {
  if (config.protocol === 'rest-http' || config.protocol === 'rest-https') {
    const cleanPath = path.startsWith('/') ? path : `/${path}`;
    const bodyStr =
      method !== 'GET' && method !== 'DELETE' && params ? JSON.stringify(params) : undefined;
    const res = await sendRouterOsRestRequest(config, cleanPath, method, bodyStr, timeoutMs);
    if (res.status === 401) {
      throw new Error('فشل المصادقة (401): اسم المستخدم أو كلمة المرور غير صحيحة.');
    }
    if (res.status < 200 || res.status >= 300) {
      const errText = res.text.slice(0, 200);
      throw new Error(`خطأ من RouterOS REST (${res.status}): ${errText || res.statusText}`);
    }
    if (!res.text.trim()) return [];
    const parsed = JSON.parse(res.text);
    return Array.isArray(parsed) ? parsed : [parsed];
  }

  // Binary RouterOS API (8728 / 8729)
  const session = new BinaryApiSession();
  try {
    await session.connect(config, timeoutMs);
    const words = [path];
    if (params) {
      for (const [k, v] of Object.entries(params)) {
        words.push(`=${k}=${v}`);
      }
    }
    return await session.command(words, timeoutMs);
  } finally {
    session.close();
  }
}

/**
 * Opens a single reusable RouterOS Binary API session so callers like User Manager
 * can execute multiple commands sequentially without opening a storm of TCP logins.
 */
export async function withMikrotikBinarySession<T>(
  config: MikrotikConnectionConfig,
  fn: (session: BinaryApiSession) => Promise<T>,
  timeoutMs = 12000
): Promise<T> {
  const session = new BinaryApiSession();
  try {
    await session.connect(config, timeoutMs);
    return await fn(session);
  } finally {
    session.close();
  }
}

export async function testMikrotikConnection(
  config: MikrotikConnectionConfig
): Promise<{ identity: string; version: string; boardName: string }> {
  if (config.protocol === 'rest-http' || config.protocol === 'rest-https') {
    const [idRows, resRows] = await Promise.all([
      runMikrotikCommand(config, '/system/identity'),
      runMikrotikCommand(config, '/system/resource'),
    ]);
    const id = (idRows[0] ?? {}) as Record<string, unknown>;
    const res = (resRows[0] ?? {}) as Record<string, unknown>;
    return {
      identity: String(id.name ?? config.host),
      version: String(res.version ?? 'RouterOS 7'),
      boardName: String(res['board-name'] ?? 'MikroTik'),
    };
  }

  const session = new BinaryApiSession();
  try {
    await session.connect(config, 8000);
    const idRows = await session.command(['/system/identity/print']);
    const resRows = await session.command(['/system/resource/print']);
    return {
      identity: String(idRows[0]?.name ?? config.host),
      version: String(resRows[0]?.version ?? 'RouterOS'),
      boardName: String(resRows[0]?.['board-name'] ?? 'MikroTik'),
    };
  } finally {
    session.close();
  }
}

export async function fetchFullMikrotikSnapshot(
  config: MikrotikConnectionConfig
): Promise<MikrotikFullSnapshot> {
  const isRest = config.protocol === 'rest-http' || config.protocol === 'rest-https';

  const safeFetch = async (
    apiCmd: string,
    restPath: string,
    session?: BinaryApiSession
  ): Promise<Record<string, unknown>[]> => {
    try {
      if (isRest) {
        return await runMikrotikCommand(config, restPath, undefined, 'GET', 7000);
      }
      if (!session) return [];
      return await session.command([apiCmd], 7000);
    } catch {
      return [];
    }
  };

  let session: BinaryApiSession | undefined;
  if (!isRest) {
    session = new BinaryApiSession();
    await session.connect(config, 9000);
  }

  try {
    const identityRows = await safeFetch('/system/identity/print', '/system/identity', session);
    const resourceRows = await safeFetch('/system/resource/print', '/system/resource', session);
    const healthRows = await safeFetch('/system/health/print', '/system/health', session);
    const rbRows = await safeFetch('/system/routerboard/print', '/system/routerboard', session);
    const ledsRows = await safeFetch('/system/leds/print', '/system/leds', session);
    const ifaceRows = await safeFetch('/interface/print', '/interface', session);
    const ipRows = await safeFetch('/ip/address/print', '/ip/address', session);
    const pppActiveRows = await safeFetch('/ppp/active/print', '/ppp/active', session);
    const pppSecretRows = await safeFetch('/ppp/secret/print', '/ppp/secret', session);
    const pppProfileRows = await safeFetch('/ppp/profile/print', '/ppp/profile', session);
    const hsActiveRows = await safeFetch('/ip/hotspot/active/print', '/ip/hotspot/active', session);
    const hsUserRows = await safeFetch('/ip/hotspot/user/print', '/ip/hotspot/user', session);
    const hsProfileRows = await safeFetch('/ip/hotspot/user/profile/print', '/ip/hotspot/user/profile', session);

    let wlRows = await safeFetch(
      '/interface/wireless/registration-table/print',
      '/interface/wireless/registration-table',
      session
    );
    if (wlRows.length === 0) {
      wlRows = await safeFetch(
        '/interface/wifi/registration-table/print',
        '/interface/wifi/registration-table',
        session
      );
    }

    const leaseRows = await safeFetch('/ip/dhcp-server/lease/print', '/ip/dhcp-server/lease', session);
    const queueRows = await safeFetch('/queue/simple/print', '/queue/simple', session);
    const logRows = await safeFetch('/log/print', '/log', session);

    // Fetch live RX/TX bits-per-second via /interface/monitor-traffic (up to 8 running interfaces)
    const liveRates = new Map<string, { rxBps: number; txBps: number }>();
    const runningNames = ifaceRows
      .filter((i) => parseRosBool(i.running) && !parseRosBool(i.disabled) && i.name)
      .slice(0, 8)
      .map((i) => String(i.name));

    if (runningNames.length > 0) {
      try {
        const monRows = isRest
          ? await runMikrotikCommand(
              config,
              '/interface/monitor-traffic',
              { interface: runningNames.join(','), once: '' },
              'POST',
              5000
            )
          : session
            ? await session.command(
                ['/interface/monitor-traffic', `=interface=${runningNames.join(',')}`, '=once='],
                5000
              )
            : [];
        for (const m of monRows) {
          const n = String(m.name ?? '');
          if (n) {
            liveRates.set(n, {
              rxBps: parseRosNumber(m['rx-bits-per-second'], 0),
              txBps: parseRosNumber(m['tx-bits-per-second'], 0),
            });
          }
        }
      } catch {
        // Batch comma-separated monitor-traffic can fail on some RouterOS versions; fall through to per-interface fallback
      }

      // Per-interface fallback (up to 6 interfaces) when batch monitor-traffic returned nothing
      if (liveRates.size === 0 && !isRest && session) {
        for (const name of runningNames.slice(0, 6)) {
          try {
            const rows = await session.command(
              ['/interface/monitor-traffic', `=interface=${name}`, '=once='],
              2200
            );
            const row = rows[0];
            if (row) {
              liveRates.set(name, {
                rxBps: parseRosNumber(row['rx-bits-per-second'], 0),
                txBps: parseRosNumber(row['tx-bits-per-second'], 0),
              });
            }
          } catch {
            // Skip unsupported virtual interface
          }
        }
      }
    }

    const res0 = resourceRows[0] ?? {};
    const totalMem = parseRosNumber(res0['total-memory'], 0);
    const freeMem = parseRosNumber(res0['free-memory'], 0);
    const memPct = totalMem > 0 ? Math.round(((totalMem - freeMem) / totalMem) * 1000) / 10 : 0;
    const rb0 = rbRows[0] ?? {};

    // Health in RouterOS v6 is 1 flat object; in v7 is list of {name, value, type}
    const health: Array<{ name: string; value: string; type: string }> = [];
    for (const h of healthRows) {
      if (h.name !== undefined && h.value !== undefined) {
        health.push({
          name: String(h.name),
          value: String(h.value),
          type: String(h.type ?? ''),
        });
      } else {
        for (const [k, v] of Object.entries(h)) {
          if (k === '.id') continue;
          health.push({ name: k, value: String(v), type: '' });
        }
      }
    }

    return {
      fetchedAt: new Date().toISOString(),
      protocol: config.protocol,
      host: config.host,
      identity: String(identityRows[0]?.name ?? config.host),
      resource: {
        version: String(res0.version ?? 'غير معروف'),
        boardName: String(res0['board-name'] ?? 'MikroTik'),
        architecture: String(res0['architecture-name'] ?? ''),
        cpu: String(res0.cpu ?? ''),
        cpuCount: parseRosNumber(res0['cpu-count'], 1),
        cpuLoad: parseRosNumber(res0['cpu-load'], 0),
        freeMemory: freeMem,
        totalMemory: totalMem,
        memPct,
        freeHddSpace: parseRosNumber(res0['free-hdd-space'], 0),
        totalHddSpace: parseRosNumber(res0['total-hdd-space'], 0),
        uptime: String(res0.uptime ?? '0s'),
      },
      routerboard: {
        model: String(rb0.model ?? res0['board-name'] ?? ''),
        serialNumber: String(rb0['serial-number'] ?? ''),
        firmwareType: String(rb0['firmware-type'] ?? ''),
        currentFirmware: String(rb0['current-firmware'] ?? ''),
      },
      health,
      leds: ledsRows.map((l, idx) => ({
        id: String(l['.id'] ?? `led-${idx}`),
        leds: String(l.leds ?? ''),
        type: String(l.type ?? ''),
        interfaceName: String(l.interface ?? ''),
        disabled: parseRosBool(l.disabled),
      })),
      interfaces: ifaceRows.map((i, idx) => {
        const name = String(i.name ?? '');
        const rate = liveRates.get(name);
        return {
          id: String(i['.id'] ?? `if-${idx}`),
          name,
          type: String(i.type ?? ''),
          macAddress: String(i['mac-address'] ?? '').toUpperCase(),
          running: parseRosBool(i.running),
          disabled: parseRosBool(i.disabled),
          rxBytes: parseRosNumber(i['rx-byte'], 0),
          txBytes: parseRosNumber(i['tx-byte'], 0),
          rxBps: rate ? rate.rxBps : parseRosNumber(i['rx-bits-per-second'], 0),
          txBps: rate ? rate.txBps : parseRosNumber(i['tx-bits-per-second'], 0),
          linkDowns: parseRosNumber(i['link-downs'], 0),
          comment: String(i.comment ?? ''),
        };
      }),
      ipAddresses: ipRows.map((a, idx) => ({
        id: String(a['.id'] ?? `ip-${idx}`),
        address: String(a.address ?? ''),
        network: String(a.network ?? ''),
        interfaceName: String(a.interface ?? ''),
        disabled: parseRosBool(a.disabled),
        comment: String(a.comment ?? ''),
      })),
      pppActive: pppActiveRows.map((p, idx) => ({
        id: String(p['.id'] ?? `pppa-${idx}`),
        name: String(p.name ?? ''),
        service: String(p.service ?? 'pppoe'),
        callerId: String(p['caller-id'] ?? '').toUpperCase(),
        address: String(p.address ?? ''),
        uptime: String(p.uptime ?? '0s'),
        encoding: String(p.encoding ?? ''),
      })),
      pppSecrets: pppSecretRows.map((s, idx) => ({
        id: String(s['.id'] ?? `ppps-${idx}`),
        name: String(s.name ?? ''),
        service: String(s.service ?? 'any'),
        profile: String(s.profile ?? 'default'),
        localAddress: String(s['local-address'] ?? ''),
        remoteAddress: String(s['remote-address'] ?? ''),
        disabled: parseRosBool(s.disabled),
        comment: String(s.comment ?? ''),
        lastLoggedOut: String(s['last-logged-out'] ?? ''),
      })),
      pppProfiles: pppProfileRows
        .map((p) => String(p.name ?? ''))
        .filter((n) => n.length > 0),
      hotspotActive: hsActiveRows.map((h, idx) => ({
        id: String(h['.id'] ?? `hsa-${idx}`),
        user: String(h.user ?? ''),
        address: String(h.address ?? ''),
        macAddress: String(h['mac-address'] ?? '').toUpperCase(),
        server: String(h.server ?? ''),
        uptime: String(h.uptime ?? '0s'),
        bytesIn: parseRosNumber(h['bytes-in'], 0),
        bytesOut: parseRosNumber(h['bytes-out'], 0),
      })),
      hotspotUsers: hsUserRows.map((u, idx) => ({
        id: String(u['.id'] ?? `hsu-${idx}`),
        name: String(u.name ?? ''),
        profile: String(u.profile ?? 'default'),
        server: String(u.server ?? 'all'),
        uptime: String(u.uptime ?? '0s'),
        bytesIn: parseRosNumber(u['bytes-in'], 0),
        bytesOut: parseRosNumber(u['bytes-out'], 0),
        disabled: parseRosBool(u.disabled),
        comment: String(u.comment ?? ''),
      })),
      hotspotProfiles: hsProfileRows
        .map((p) => String(p.name ?? ''))
        .filter((n) => n.length > 0),
      wireless: wlRows.map((w, idx) => {
        const sigRaw = w['signal-strength'] ?? w.signal;
        const ccqRaw = w['tx-ccq'] ?? w.ccq;
        return {
          id: String(w['.id'] ?? `wl-${idx}`),
          interfaceName: String(w.interface ?? ''),
          macAddress: String(w['mac-address'] ?? '').toUpperCase(),
          signalDbm: sigRaw !== undefined ? parseRosNumber(sigRaw, -70) : null,
          txRate: String(w['tx-rate'] ?? ''),
          rxRate: String(w['rx-rate'] ?? ''),
          ccq: ccqRaw !== undefined ? parseRosNumber(ccqRaw, 0) : null,
          uptime: String(w.uptime ?? '0s'),
          comment: String(w.comment ?? ''),
        };
      }),
      dhcpLeases: leaseRows.map((l, idx) => ({
        id: String(l['.id'] ?? `lease-${idx}`),
        address: String(l.address ?? ''),
        macAddress: String(l['mac-address'] ?? '').toUpperCase(),
        hostName: String(l['host-name'] ?? ''),
        server: String(l.server ?? ''),
        status: String(l.status ?? ''),
        dynamic: parseRosBool(l.dynamic),
        disabled: parseRosBool(l.disabled),
        expiresAfter: String(l['expires-after'] ?? ''),
        comment: String(l.comment ?? ''),
      })),
      queues: queueRows.map((q, idx) => ({
        id: String(q['.id'] ?? `q-${idx}`),
        name: String(q.name ?? ''),
        target: String(q.target ?? ''),
        maxLimit: String(q['max-limit'] ?? ''),
        bytes: String(q.bytes ?? ''),
        rate: String(q.rate ?? ''),
        disabled: parseRosBool(q.disabled),
        comment: String(q.comment ?? ''),
      })),
      logs: logRows
        .slice(-100)
        .reverse()
        .map((lg, idx) => ({
          id: String(lg['.id'] ?? `log-${idx}`),
          time: String(lg.time ?? ''),
          topics: String(lg.topics ?? ''),
          message: String(lg.message ?? ''),
        })),
    };
  } finally {
    session?.close();
  }
}

export async function executeMikrotikAction(
  config: MikrotikConnectionConfig,
  action: string,
  params: Record<string, unknown>
): Promise<{ message: string }> {
  const isRest = config.protocol === 'rest-http' || config.protocol === 'rest-https';
  const id = sanitizeText(params.id, 64);

  switch (action) {
    case 'disconnect_ppp': {
      if (!id) throw new Error('معرّف الجلسة مطلوب.');
      if (isRest) {
        await runMikrotikCommand(config, `/ppp/active/${encodeURIComponent(id)}`, undefined, 'DELETE');
      } else {
        await runMikrotikCommand(config, '/ppp/active/remove', { '.id': id });
      }
      return { message: 'تم قطع جلسة PPPoE بنجاح.' };
    }
    case 'toggle_ppp_secret': {
      if (!id) throw new Error('معرّف الحساب مطلوب.');
      const disabled = Boolean(params.disabled);
      if (isRest) {
        await runMikrotikCommand(
          config,
          `/ppp/secret/${encodeURIComponent(id)}`,
          { disabled: disabled ? 'true' : 'false' },
          'PATCH'
        );
      } else {
        await runMikrotikCommand(config, '/ppp/secret/set', {
          '.id': id,
          disabled: disabled ? 'yes' : 'no',
        });
      }
      return { message: disabled ? 'تم تعطيل حساب PPPoE.' : 'تم تفعيل حساب PPPoE.' };
    }
    case 'add_ppp_secret': {
      const name = sanitizeText(params.name, 64);
      const password = sanitizeText(params.password, 64);
      const profile = sanitizeText(params.profile || 'default', 64);
      const service = sanitizeText(params.service || 'pppoe', 32);
      const comment = sanitizeText(params.comment || '', 120);
      if (!name || !password) throw new Error('اسم المستخدم وكلمة المرور مطلوبان.');
      const payload: Record<string, string> = { name, password, profile, service };
      if (comment) payload.comment = comment;
      if (isRest) {
        await runMikrotikCommand(config, '/ppp/secret', payload, 'PUT');
      } else {
        await runMikrotikCommand(config, '/ppp/secret/add', payload);
      }
      return { message: `تم إنشاء حساب PPPoE (${name}) بنجاح.` };
    }
    case 'update_ppp_secret': {
      if (!id) throw new Error('معرّف الحساب مطلوب.');
      const payload: Record<string, string> = {};
      if (params.profile) payload.profile = sanitizeText(params.profile, 64);
      if (params.password) payload.password = sanitizeText(params.password, 64);
      if (params.comment !== undefined) payload.comment = sanitizeText(params.comment, 120);
      if (isRest) {
        await runMikrotikCommand(config, `/ppp/secret/${encodeURIComponent(id)}`, payload, 'PATCH');
      } else {
        await runMikrotikCommand(config, '/ppp/secret/set', { '.id': id, ...payload });
      }
      return { message: 'تم تحديث حساب PPPoE بنجاح.' };
    }
    case 'delete_ppp_secret': {
      if (!id) throw new Error('معرّف الحساب مطلوب.');
      if (isRest) {
        await runMikrotikCommand(config, `/ppp/secret/${encodeURIComponent(id)}`, undefined, 'DELETE');
      } else {
        await runMikrotikCommand(config, '/ppp/secret/remove', { '.id': id });
      }
      return { message: 'تم حذف حساب PPPoE.' };
    }
    case 'disconnect_hotspot': {
      if (!id) throw new Error('معرّف الجلسة مطلوب.');
      if (isRest) {
        await runMikrotikCommand(config, `/ip/hotspot/active/${encodeURIComponent(id)}`, undefined, 'DELETE');
      } else {
        await runMikrotikCommand(config, '/ip/hotspot/active/remove', { '.id': id });
      }
      return { message: 'تم قطع جلسة الهوتسبوت بنجاح.' };
    }
    case 'add_hotspot_user': {
      const name = sanitizeText(params.name, 64);
      const password = sanitizeText(params.password, 64);
      const profile = sanitizeText(params.profile || 'default', 64);
      const comment = sanitizeText(params.comment || '', 120);
      if (!name) throw new Error('اسم مستخدم الهوتسبوت مطلوب.');
      const payload: Record<string, string> = { name, profile };
      if (password) payload.password = password;
      if (comment) payload.comment = comment;
      if (isRest) {
        await runMikrotikCommand(config, '/ip/hotspot/user', payload, 'PUT');
      } else {
        await runMikrotikCommand(config, '/ip/hotspot/user/add', payload);
      }
      return { message: `تم إضافة مستخدم الهوتسبوت (${name}).` };
    }
    case 'toggle_hotspot_user': {
      if (!id) throw new Error('معرّف المستخدم مطلوب.');
      const disabled = Boolean(params.disabled);
      if (isRest) {
        await runMikrotikCommand(
          config,
          `/ip/hotspot/user/${encodeURIComponent(id)}`,
          { disabled: disabled ? 'true' : 'false' },
          'PATCH'
        );
      } else {
        await runMikrotikCommand(config, '/ip/hotspot/user/set', {
          '.id': id,
          disabled: disabled ? 'yes' : 'no',
        });
      }
      return { message: disabled ? 'تم تعطيل مستخدم الهوتسبوت.' : 'تم تفعيل مستخدم الهوتسبوت.' };
    }
    case 'make_lease_static': {
      if (!id) throw new Error('معرّف DHCP Lease مطلوب.');
      if (isRest) {
        await runMikrotikCommand(config, '/ip/dhcp-server/lease/make-static', { '.id': id }, 'POST');
      } else {
        await runMikrotikCommand(config, '/ip/dhcp-server/lease/make-static', { '.id': id });
      }
      return { message: 'تم تثبيت عنوان IP (Static Lease) بنجاح.' };
    }
    case 'delete_lease': {
      if (!id) throw new Error('معرّف DHCP Lease مطلوب.');
      if (isRest) {
        await runMikrotikCommand(config, `/ip/dhcp-server/lease/${encodeURIComponent(id)}`, undefined, 'DELETE');
      } else {
        await runMikrotikCommand(config, '/ip/dhcp-server/lease/remove', { '.id': id });
      }
      return { message: 'تم حذف سجل DHCP Lease.' };
    }
    default:
      throw new Error(`إجراء غير مدعوم: ${action}`);
  }
}
