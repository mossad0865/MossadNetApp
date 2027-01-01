import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import {
  executeMikrotikAction,
  fetchFullMikrotikSnapshot,
  testMikrotikConnection,
  type MikrotikConnectionConfig,
} from './mikrotikClient.ts';
import {
  computeLegacyMd5Response,
  encodeSentence,
  SentenceStreamParser,
} from './mikrotikProtocol.ts';
import {
  detectAndTestUserManager,
  executeUserManagerAction,
  fetchUserManagerSnapshot,
  syncSubscribersToUserManager,
  type UserManConnectionConfig,
} from './usermanClient.ts';

interface MockRouterOptions {
  legacyMd5?: boolean;
  legacyTrapOnInlineLogin?: boolean;
  trapLegacyWireless?: boolean;
  usermanVersion?: 'v7' | 'v6';
  v6ProfileOwner?: string;
  v6StrictCustomer?: string;
  v6SilentNoOpOnWrongCustomer?: boolean;
  v6RejectNumericUsernameNumbers?: boolean;
  v6Customers?: Array<Record<string, string>>;
  v6Payments?: Array<Record<string, string>>;
  extraUsers?: Array<Record<string, string>>;
}

/**
 * Starts a real TCP mock RouterOS Binary API server speaking the official MikroTik
 * word-length framing protocol to verify full end-to-end MikroTik & User Manager flows.
 */
async function startMockRouterOSServer(opts: MockRouterOptions = {}) {
  const challenge = 'aabbccddeeff00112233445566778899';
  const expectedPass = 'routerpass123';
  const commandLog: string[] = [];
  const pppActive: Array<Record<string, string>> = [
    { '.id': '*A1', name: 'ali.fiber', service: 'pppoe', 'caller-id': 'AA:11:22:33:44:55', address: '172.16.10.5', uptime: '2h15m' },
  ];
  const pppSecrets: Array<Record<string, string>> = [
    { '.id': '*S1', name: 'ali.fiber', service: 'pppoe', profile: '10M', disabled: 'false', comment: 'عميل 1' },
  ];
  const leases: Array<Record<string, string>> = [
    { '.id': '*L1', address: '192.168.88.50', 'mac-address': 'AA:BB:CC:DD:EE:01', 'host-name': 'Phone-1', server: 'dhcp1', status: 'bound', dynamic: 'true', disabled: 'false' },
  ];
  const umUsers: Array<Record<string, string>> = [
    {
      '.id': '*U1',
      name: 'card101',
      username: 'card101',
      password: 'pw1',
      'first-name': 'أحمد',
      'last-name': 'سعد',
      phone: '01012345678',
      location: 'برج النيل',
      group: 'default',
      customer: 'admin',
      'actual-profile': '10M-Month',
      'shared-users': '1',
      disabled: 'false',
      'uptime-used': '1h20m',
      'download-used': '500000',
      'upload-used': '100000',
    },
    ...(opts.extraUsers || []),
  ];
  const umProfiles: Array<Record<string, string>> = [
    {
      '.id': '*P1',
      name: '10M-Month',
      'name-for-users': '10 ميجا',
      validity: '30d',
      price: '150',
      'starts-when': 'assigned',
      owner: opts.v6ProfileOwner || 'admin',
    },
  ];
  const umCustomers: Array<Record<string, string>> = opts.v6Customers || [
    { '.id': '*C1', login: opts.v6StrictCustomer || opts.v6ProfileOwner || 'admin', permissions: 'owner' },
  ];
  const umPayments: Array<Record<string, string>> = opts.v6Payments || [];

  const writeRows = (sock: net.Socket, rows: Array<Record<string, string>>) => {
    for (const r of rows) {
      const words = ['!re', ...Object.entries(r).map(([k, v]) => `=${k}=${v}`)];
      sock.write(encodeSentence(words));
    }
    sock.write(encodeSentence(['!done']));
  };

  const server = net.createServer((sock) => {
    const parser = new SentenceStreamParser();
    sock.on('data', (chunk) => {
      const sentences = parser.push(chunk);
      for (const s of sentences) {
        const cmd = s.type;
        if (cmd === '/login') {
          if (opts.legacyTrapOnInlineLogin && s.attrs.name && s.attrs.password) {
            sock.write(encodeSentence(['!trap', '=message=cannot log in']));
            sock.write(encodeSentence(['!done']));
            continue;
          }
          if ((opts.legacyMd5 || opts.legacyTrapOnInlineLogin) && !s.attrs.response) {
            sock.write(encodeSentence(['!done', `=ret=${challenge}`]));
            continue;
          }
          if ((opts.legacyMd5 || opts.legacyTrapOnInlineLogin) && s.attrs.response) {
            const expected = computeLegacyMd5Response(expectedPass, challenge);
            if (s.attrs.name === 'admin' && s.attrs.response === expected) {
              sock.write(encodeSentence(['!done']));
            } else {
              sock.write(encodeSentence(['!trap', '=message=invalid user name or password']));
              sock.write(encodeSentence(['!done']));
            }
            continue;
          }
          if (s.attrs.name === 'admin' && s.attrs.password === expectedPass) {
            sock.write(encodeSentence(['!done']));
          } else {
            sock.write(encodeSentence(['!trap', '=message=invalid user name or password']));
            sock.write(encodeSentence(['!done']));
          }
          continue;
        }

        if (cmd === '/system/identity/print') {
          writeRows(sock, [{ name: 'Mousaad-CCR-Core' }]);
        } else if (cmd === '/system/resource/print') {
          writeRows(sock, [{ version: '7.15.3', 'board-name': 'CCR2004-16G-2S+', 'architecture-name': 'arm64', cpu: 'AL32400', 'cpu-count': '4', 'cpu-load': '22', 'free-memory': '3000000000', 'total-memory': '4000000000', 'free-hdd-space': '80000000', 'total-hdd-space': '128000000', uptime: '5d10h' }]);
        } else if (cmd === '/system/health/print') {
          writeRows(sock, [{ name: 'cpu-temperature', value: '45', type: 'C' }]);
        } else if (cmd === '/system/routerboard/print') {
          writeRows(sock, [{ model: 'CCR2004-16G-2S+', 'serial-number': 'SN-12345' }]);
        } else if (cmd === '/system/leds/print') {
          writeRows(sock, [{ '.id': '*LED1', leds: 'user-led', type: 'interface-activity', interface: 'ether1', disabled: 'false' }]);
        } else if (cmd === '/interface/print') {
          writeRows(sock, [{ '.id': '*I1', name: 'ether1-WAN', type: 'ether', 'mac-address': '48:A9:8A:00:00:01', running: 'true', disabled: 'false', 'rx-byte': '999000', 'tx-byte': '444000' }]);
        } else if (cmd === '/interface/monitor-traffic') {
          writeRows(sock, [{ name: 'ether1-WAN', 'rx-bits-per-second': '125000000', 'tx-bits-per-second': '32000000' }]);
        } else if (cmd === '/ip/address/print') {
          writeRows(sock, [{ '.id': '*IP1', address: '197.50.10.22/30', network: '197.50.10.20', interface: 'ether1-WAN', disabled: 'false' }]);
        } else if (cmd === '/ppp/active/print') {
          writeRows(sock, pppActive);
        } else if (cmd === '/ppp/active/remove') {
          const idx = pppActive.findIndex((p) => p['.id'] === s.attrs['.id']);
          if (idx >= 0) pppActive.splice(idx, 1);
          commandLog.push(`${cmd}:${s.attrs['.id']}`);
          sock.write(encodeSentence(['!done']));
        } else if (cmd === '/ppp/secret/print') {
          writeRows(sock, pppSecrets);
        } else if (cmd === '/ppp/secret/add') {
          pppSecrets.push({ '.id': `*S${pppSecrets.length + 1}`, name: s.attrs.name, service: s.attrs.service || 'pppoe', profile: s.attrs.profile || 'default', disabled: 'false', comment: s.attrs.comment || '' });
          sock.write(encodeSentence(['!done']));
        } else if (cmd === '/ppp/profile/print') {
          writeRows(sock, [{ name: '10M' }, { name: '25M' }]);
        } else if (cmd === '/ip/dhcp-server/lease/print') {
          writeRows(sock, leases);
        } else if (cmd === '/ip/dhcp-server/lease/make-static') {
          for (const l of leases) {
            if (l['.id'] === s.attrs['.id']) l.dynamic = 'false';
          }
          sock.write(encodeSentence(['!done']));
        } else if (cmd === '/interface/wireless/registration-table/print') {
          if (opts.trapLegacyWireless) {
            sock.write(encodeSentence(['!trap', '=message=no such command prefix']));
            sock.write(encodeSentence(['!done']));
          } else {
            writeRows(sock, []);
          }
        } else if (cmd === '/interface/wifi/registration-table/print') {
          if (opts.trapLegacyWireless) {
            writeRows(sock, [
              {
                '.id': '*W1',
                interface: 'wifi1',
                'mac-address': 'CC:DD:EE:11:22:33',
                'signal-strength': '-58',
                uptime: '1h10m',
              },
            ]);
          } else {
            writeRows(sock, []);
          }
        } else if (cmd === '/user-manager/user/print') {
          if (opts.usermanVersion === 'v6') {
            sock.write(encodeSentence(['!trap', '=message=no such command prefix']));
            sock.write(encodeSentence(['!done']));
          } else {
            writeRows(sock, umUsers);
          }
        } else if (cmd === '/user-manager/profile/print' || cmd === '/tool/user-manager/profile/print') {
          writeRows(sock, umProfiles);
        } else if (cmd === '/user-manager/limitation/print' || cmd === '/tool/user-manager/profile/limitation/print') {
          writeRows(sock, [
            {
              '.id': '*LIM1',
              name: '10M-Month',
              'rate-limit-rx': '4M',
              'rate-limit-tx': '10M',
              'transfer-limit': '107374182400',
              'uptime-limit': '30d',
            },
          ]);
        } else if (cmd === '/user-manager/profile-limitation/print' || cmd === '/tool/user-manager/profile/profile-limitation/print') {
          writeRows(sock, [{ profile: '10M-Month', limitation: '10M-Month' }]);
        } else if (cmd === '/user-manager/user/add' || cmd === '/tool/user-manager/user/add') {
          const uname = s.attrs.name || s.attrs.username;
          umUsers.push({
            '.id': `*U${umUsers.length + 1}`,
            name: uname,
            username: uname,
            password: s.attrs.password || '',
            'first-name': s.attrs['first-name'] || '',
            'last-name': s.attrs['last-name'] || '',
            phone: s.attrs.phone || '',
            location: s.attrs.location || '',
            group: s.attrs.group || s.attrs.customer || 'admin',
            'shared-users': s.attrs['shared-users'] || '1',
            disabled: 'false',
            'uptime-used': '0s',
            'download-used': '0',
            'upload-used': '0',
            comment: s.attrs.comment || '',
          });
          sock.write(encodeSentence(['!done']));
        } else if (cmd === '/tool/user-manager/user/clear-profiles') {
          commandLog.push(`${cmd}:${s.attrs.numbers}`);
          const target = umUsers.find((u) => u['.id'] === s.attrs.numbers || u.username === s.attrs.numbers);
          if (target) target['actual-profile'] = '';
          sock.write(encodeSentence(['!done']));
        } else if (cmd === '/tool/user-manager/user/reset-counters') {
          commandLog.push(`${cmd}:${s.attrs.numbers}`);
          const target = umUsers.find((u) => u['.id'] === s.attrs.numbers || u.username === s.attrs.numbers);
          if (target) {
            target['download-used'] = '0';
            target['upload-used'] = '0';
            target['uptime-used'] = '0s';
          }
          sock.write(encodeSentence(['!done']));
        } else if (cmd === '/tool/user-manager/user/set') {
          if (s.attrs.customer !== undefined) {
            sock.write(encodeSentence(['!trap', '=message=input does not match any value of customer']));
            sock.write(encodeSentence(['!done']));
            return;
          }
          const refKey = s.attrs['.id'] || s.attrs.numbers;
          commandLog.push(`${cmd}:${refKey}`);
          const target = umUsers.find((u) => u['.id'] === refKey || u.username === refKey);
          if (target) {
            if (s.attrs.disabled !== undefined) {
              target.disabled = s.attrs.disabled === 'yes' ? 'true' : 'false';
            }
            if (s.attrs['first-name'] !== undefined) target['first-name'] = s.attrs['first-name'];
            if (s.attrs['last-name'] !== undefined) target['last-name'] = s.attrs['last-name'];
            if (s.attrs.phone !== undefined) target.phone = s.attrs.phone;
            if (s.attrs.location !== undefined) target.location = s.attrs.location;
            if (s.attrs.comment !== undefined) target.comment = s.attrs.comment;
            if (s.attrs.password !== undefined) target.password = s.attrs.password;
            if (s.attrs.username !== undefined) {
              target.username = s.attrs.username;
              target.name = s.attrs.username;
            }
          }
          sock.write(encodeSentence(['!done']));
        } else if (cmd === '/user-manager/user-profile/add' || cmd === '/tool/user-manager/user/create-and-activate-profile') {
          commandLog.push(`${cmd}:${s.attrs.numbers || s.attrs.user}:${s.attrs.profile}${s.attrs.customer ? `:${s.attrs.customer}` : ''}`);
          if (cmd === '/tool/user-manager/user/create-and-activate-profile') {
            if (opts.v6RejectNumericUsernameNumbers && /^\d+$/.test(s.attrs.numbers || '')) {
              sock.write(encodeSentence(['!trap', '=message=no such item']));
              sock.write(encodeSentence(['!done']));
              return;
            }
            if (opts.v6StrictCustomer && s.attrs.customer !== opts.v6StrictCustomer) {
              if (opts.v6SilentNoOpOnWrongCustomer) {
                // Real RouterOS v6 quirk: returns !done without !trap while leaving actual-profile empty!
                sock.write(encodeSentence(['!done']));
                return;
              }
              sock.write(encodeSentence(['!trap', '=message=input does not match any value of customer']));
              sock.write(encodeSentence(['!done']));
              return;
            }
          }
          const target = umUsers.find(
            (u) => u.username === s.attrs.numbers || u['.id'] === s.attrs.numbers || u.name === s.attrs.user
          );
          if (target && s.attrs.profile) {
            target['actual-profile'] = s.attrs.profile;
          }
          sock.write(encodeSentence(['!done']));
        } else if (cmd === '/tool/user-manager/user/print') {
          writeRows(sock, umUsers);
        } else if (cmd === '/tool/user-manager/customer/print') {
          writeRows(sock, umCustomers);
        } else if (cmd === '/tool/user-manager/payment/print') {
          writeRows(sock, umPayments);
        } else {
          writeRows(sock, []);
        }
      }
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address() as net.AddressInfo;
  return { server, port: addr.port, commandLog, pppActive };
}

test('End-to-end TCP RouterOS v7 Binary API reads full snapshot (including live rates, LEDs, leases) and executes actions', async () => {
  const { server, port } = await startMockRouterOSServer({ usermanVersion: 'v7' });
  try {
    const cfg: MikrotikConnectionConfig = {
      host: '127.0.0.1',
      resolvedIp: '127.0.0.1',
      port,
      username: 'admin',
      password: 'routerpass123',
      protocol: 'api',
    };

    const info = await testMikrotikConnection(cfg);
    assert.equal(info.identity, 'Mousaad-CCR-Core');

    const snap = await fetchFullMikrotikSnapshot(cfg);
    assert.equal(snap.identity, 'Mousaad-CCR-Core');
    assert.equal(snap.resource.cpuLoad, 22);
    assert.equal(snap.leds.length, 1);
    assert.equal(snap.interfaces[0].rxBps, 125_000_000);
    assert.equal(snap.interfaces[0].txBps, 32_000_000);
    assert.equal(snap.pppActive.length, 1);
    assert.equal(snap.pppSecrets.length, 1);
    assert.equal(snap.dhcpLeases[0].dynamic, true);

    await executeMikrotikAction(cfg, 'add_ppp_secret', {
      name: 'hassan.net',
      password: 'pw',
      profile: '25M',
      comment: 'مشترك جديد',
    });
    await executeMikrotikAction(cfg, 'make_lease_static', { id: '*L1' });

    const snapAfter = await fetchFullMikrotikSnapshot(cfg);
    assert.equal(snapAfter.pppSecrets.length, 2);
    assert.equal(snapAfter.dhcpLeases[0].dynamic, false);
  } finally {
    server.close();
  }
});

test('End-to-end TCP RouterOS legacy pre-6.43 MD5 login & v6 User Manager auto-detection and CRUD', async () => {
  const { server, port } = await startMockRouterOSServer({ legacyMd5: true, usermanVersion: 'v6' });
  try {
    const umCfg: UserManConnectionConfig = {
      url: `http://127.0.0.1:${port}/userman`,
      host: '127.0.0.1',
      resolvedIp: '127.0.0.1',
      webPort: port,
      apiPort: port,
      basePath: '/userman',
      useHttps: false,
      useApiTls: false,
      username: 'admin',
      password: 'routerpass123',
      preferredVersion: 'auto',
      transport: 'api',
    };

    const detected = await detectAndTestUserManager(umCfg);
    assert.equal(detected.version, 'v6');

    const before = await fetchUserManagerSnapshot(umCfg, 'v6');
    assert.equal(before.users.length, 1);
    assert.equal(before.users[0].fullName, 'أحمد سعد');
    assert.equal(before.users[0].phone, '01012345678');
    assert.equal(before.users[0].location, 'برج النيل');
    assert.equal(before.users[0].transferLimit, 107374182400);
    assert.equal(before.profiles[0].rateLimit, '4M/10M');
    assert.equal(before.limitations?.length, 1);
    assert.equal(before.limitations?.[0].transferLimit, 107374182400);

    await executeUserManagerAction(umCfg, 'v6', 'add_user', {
      name: 'user202',
      password: 'secret',
      firstName: 'كريم',
      lastName: 'منصور',
      phone: '01155554444',
      location: 'حي الشروق',
      profile: '10M-Month',
    });

    const res = await executeUserManagerAction(umCfg, 'v6', 'generate_vouchers', {
      count: 3,
      prefix: 'M-',
      length: 5,
      profile: '10M-Month',
    });
    assert.equal(res.generated?.length, 3);

    const after = await fetchUserManagerSnapshot(umCfg, 'v6');
    assert.equal(after.users.length, 5);
    assert.equal(after.users[1].fullName, 'كريم منصور');
    assert.equal(after.users[1].phone, '01155554444');
  } finally {
    server.close();
  }
});

test('RouterOS v6 User Manager renew_package clears old profiles, resets real counters, activates package, and disconnects active PPPoE session', async () => {
  const { server, port, commandLog, pppActive } = await startMockRouterOSServer({
    legacyMd5: true,
    usermanVersion: 'v6',
  });
  try {
    const umCfg: UserManConnectionConfig = {
      url: `http://127.0.0.1:${port}/userman`,
      host: '127.0.0.1',
      resolvedIp: '127.0.0.1',
      webPort: port,
      apiPort: port,
      basePath: '/userman',
      useHttps: false,
      useApiTls: false,
      username: 'admin',
      password: 'routerpass123',
      preferredVersion: 'v6',
      transport: 'api',
    };

    // Simulate active PPPoE session for card101
    pppActive.push({
      '.id': '*A_U101',
      name: 'card101',
      service: 'pppoe',
      'caller-id': 'BB:22:33:44:55:66',
      address: '172.16.10.101',
      uptime: '5h',
    });

    const before = await fetchUserManagerSnapshot(umCfg, 'v6');
    assert.equal(before.users[0].name, 'card101');
    assert.ok(before.users[0].downloadUsed > 0);
    assert.ok(before.users[0].uploadUsed > 0);

    const renewRes = await executeUserManagerAction(umCfg, 'v6', 'renew_package', {
      id: before.users[0].id,
      name: 'card101',
      profile: '10M-Month',
      group: 'admin',
      disconnectSession: true,
    });
    assert.match(renewRes.message, /تجديد الباقة/);
    assert.match(renewRes.message, /فصل الجلسة/);

    // Verify exact v6 command order: clear-profiles -> reset-counters -> set enabled -> create-and-activate-profile -> ppp/active/remove
    assert.deepEqual(commandLog, [
      '/tool/user-manager/user/clear-profiles:*U1',
      '/tool/user-manager/user/reset-counters:*U1',
      '/tool/user-manager/user/set:*U1',
      '/tool/user-manager/user/create-and-activate-profile:card101:10M-Month:admin',
      '/ppp/active/remove:*A_U101',
    ]);

    const after = await fetchUserManagerSnapshot(umCfg, 'v6');
    assert.equal(after.users[0].downloadUsed, 0);
    assert.equal(after.users[0].uploadUsed, 0);
    assert.equal(after.users[0].uptimeUsed, '0s');
    assert.equal(after.users[0].profile, '10M-Month');
    assert.equal(pppActive.some((s) => s.name === 'card101'), false);
  } finally {
    server.close();
  }
});

test('RouterOS v6 syncSubscribersToUserManager persists phone, owner name, location, and comment on existing and new users', async () => {
  const { server, port } = await startMockRouterOSServer({
    legacyMd5: true,
    usermanVersion: 'v6',
  });
  try {
    const umCfg: UserManConnectionConfig = {
      url: `http://127.0.0.1:${port}/userman`,
      host: '127.0.0.1',
      resolvedIp: '127.0.0.1',
      webPort: port,
      apiPort: port,
      basePath: '/userman',
      useHttps: false,
      useApiTls: false,
      username: 'admin',
      password: 'routerpass123',
      preferredVersion: 'v6',
      transport: 'api',
    };

    const syncRes = await syncSubscribersToUserManager(umCfg, 'v6', [
      {
        umUsername: 'card101',
        fullName: 'أحمد سعد محمد',
        phone: '01099887766',
        location: 'برج النيل — الدور 5',
        comment: 'دفع يوم 10 — عميل ملتزم',
        enabled: true,
      },
      {
        umUsername: 'omar.new',
        umPassword: 'pass2026',
        fullName: 'عمر حسن علي',
        phone: '01233445566',
        location: 'شارع النصر',
        comment: 'اشتراك جديد',
        profile: '10M-Month',
        enabled: true,
      },
    ]);

    assert.equal(syncRes.updated, 1);
    assert.equal(syncRes.created, 1);
    assert.equal(syncRes.failed, 0);

    // Simulate a fresh app install reading back from MikroTik User Manager
    const freshRead = await fetchUserManagerSnapshot(umCfg, 'v6');
    const updatedExisting = freshRead.users.find((u) => u.name === 'card101');
    const createdNew = freshRead.users.find((u) => u.name === 'omar.new');

    assert.ok(updatedExisting);
    assert.equal(updatedExisting.fullName, 'أحمد سعد محمد');
    assert.equal(updatedExisting.phone, '01099887766');
    assert.equal(updatedExisting.location, 'برج النيل — الدور 5');
    assert.equal(updatedExisting.comment, 'دفع يوم 10 — عميل ملتزم');

    assert.ok(createdNew);
    assert.equal(createdNew.fullName, 'عمر حسن علي');
    assert.equal(createdNew.phone, '01233445566');
    assert.equal(createdNew.location, 'شارع النصر');
    assert.equal(createdNew.comment, 'اشتراك جديد');
    assert.equal(createdNew.profile, '10M-Month');
  } finally {
    server.close();
  }
});

test('BinaryApiSession stays synchronized after RouterOS !trap + !done and supports pre-6.43 inline-login trap fallback', async () => {
  const { server, port } = await startMockRouterOSServer({
    legacyTrapOnInlineLogin: true,
    trapLegacyWireless: true,
    usermanVersion: 'v6',
  });
  try {
    const cfg: MikrotikConnectionConfig = {
      host: '127.0.0.1',
      resolvedIp: '127.0.0.1',
      port,
      username: 'admin',
      password: 'routerpass123',
      protocol: 'api',
    };

    const snap = await fetchFullMikrotikSnapshot(cfg);
    assert.equal(snap.identity, 'Mousaad-CCR-Core');
    // /interface/wireless trapped with !trap + !done, so /interface/wifi + dhcpLeases + monitor-traffic must stay aligned
    assert.equal(snap.wireless.length, 1);
    assert.equal(snap.wireless[0].macAddress, 'CC:DD:EE:11:22:33');
    assert.equal(snap.dhcpLeases.length, 1);
    assert.equal(snap.dhcpLeases[0].address, '192.168.88.50');
    assert.equal(snap.interfaces[0].rxBps, 125_000_000);
  } finally {
    server.close();
  }
});

test('RouterOS v6 renew_package never passes "default" customer, prefers .id for phone usernames, and retries on silent no-op via customer/print', async () => {
  const { server, port, commandLog } = await startMockRouterOSServer({
    legacyMd5: true,
    usermanVersion: 'v6',
    v6ProfileOwner: 'wisp_owner',
    v6StrictCustomer: 'real_boss',
    v6SilentNoOpOnWrongCustomer: true,
    v6RejectNumericUsernameNumbers: true,
    v6Customers: [
      { '.id': '*C1', login: 'real_boss', permissions: 'owner' },
    ],
    extraUsers: [
      {
        '.id': '*U2',
        name: '01099112233',
        username: '01099112233',
        password: 'pw2',
        'first-name': 'محمود',
        'last-name': 'سيد',
        phone: '01099112233',
        customer: 'admin',
        'actual-profile': '10M-Month',
        disabled: 'false',
        'uptime-used': '10h',
        'download-used': '900000',
        'upload-used': '200000',
      },
    ],
  });
  try {
    const umCfg: UserManConnectionConfig = {
      url: `http://127.0.0.1:${port}/userman`,
      host: '127.0.0.1',
      resolvedIp: '127.0.0.1',
      webPort: port,
      apiPort: port,
      basePath: '/userman',
      useHttps: false,
      useApiTls: false,
      username: 'admin',
      password: 'routerpass123',
      preferredVersion: 'v6',
      transport: 'api',
    };

    const renewRes = await executeUserManagerAction(umCfg, 'v6', 'renew_package', {
      name: '01099112233',
      profile: '10M-Month',
      // Frontend often passes 'default' placeholder group — must NEVER be sent as =customer=default!
      group: 'default',
      disconnectSession: false,
    });
    assert.match(renewRes.message, /تجديد الباقة/);

    // Ensure 'default' was never passed as customer, and numeric username targeted '*U2' first
    assert.equal(
      commandLog.some((c) => c.endsWith(':default')),
      false,
      `Expected no command with customer=default, got: ${commandLog.join(', ')}`
    );
    assert.ok(
      commandLog.includes('/tool/user-manager/user/create-and-activate-profile:*U2:10M-Month:real_boss'),
      `Expected lazy customer/print discovery to activate *U2 with real_boss, got: ${commandLog.join(', ')}`
    );

    const after = await fetchUserManagerSnapshot(umCfg, 'v6');
    const renewedUser = after.users.find((u) => u.name === '01099112233');
    assert.ok(renewedUser);
    assert.equal(renewedUser.profile, '10M-Month');
    assert.equal(renewedUser.downloadUsed, 0);
  } finally {
    server.close();
  }
});

test('RouterOS v6 fetchUserManagerSnapshot derives endTime from payment/print + profile validity when direct till-time is absent on Port 8728', async () => {
  const { server, port } = await startMockRouterOSServer({
    legacyMd5: true,
    usermanVersion: 'v6',
    v6Payments: [
      { user: 'card101', 'trans-end': 'dec/20/2026 14:30:00', method: 'cash' },
    ],
  });
  try {
    const umCfg: UserManConnectionConfig = {
      url: `http://127.0.0.1:${port}/userman`,
      host: '127.0.0.1',
      resolvedIp: '127.0.0.1',
      webPort: port,
      apiPort: port,
      basePath: '/userman',
      useHttps: false,
      useApiTls: false,
      username: 'admin',
      password: 'routerpass123',
      preferredVersion: 'v6',
      transport: 'api',
    };

    const snap = await fetchUserManagerSnapshot(umCfg, 'v6');
    assert.equal(snap.users[0].name, 'card101');
    assert.equal(snap.users[0].endTime, '2027-01-19 14:30:00');
  } finally {
    server.close();
  }
});



