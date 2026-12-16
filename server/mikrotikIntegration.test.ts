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
  type UserManConnectionConfig,
} from './usermanClient.ts';

interface MockRouterOptions {
  legacyMd5?: boolean;
  usermanVersion?: 'v7' | 'v6';
}

/**
 * Starts a real TCP mock RouterOS Binary API server speaking the official MikroTik
 * word-length framing protocol to verify full end-to-end MikroTik & User Manager flows.
 */
async function startMockRouterOSServer(opts: MockRouterOptions = {}) {
  const challenge = 'aabbccddeeff00112233445566778899';
  const expectedPass = 'routerpass123';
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
  ];
  const umProfiles: Array<Record<string, string>> = [
    { '.id': '*P1', name: '10M-Month', 'name-for-users': '10 ميجا', validity: '30d', price: '150', 'starts-when': 'assigned' },
  ];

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
          if (opts.legacyMd5 && !s.attrs.response) {
            sock.write(encodeSentence(['!done', `=ret=${challenge}`]));
            continue;
          }
          if (opts.legacyMd5 && s.attrs.response) {
            const expected = computeLegacyMd5Response(expectedPass, challenge);
            if (s.attrs.name === 'admin' && s.attrs.response === expected) {
              sock.write(encodeSentence(['!done']));
            } else {
              sock.write(encodeSentence(['!trap', '=message=invalid user name or password']));
            }
            continue;
          }
          if (s.attrs.name === 'admin' && s.attrs.password === expectedPass) {
            sock.write(encodeSentence(['!done']));
          } else {
            sock.write(encodeSentence(['!trap', '=message=invalid user name or password']));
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
          writeRows(sock, [{ '.id': '*A1', name: 'ali.fiber', service: 'pppoe', 'caller-id': 'AA:11:22:33:44:55', address: '172.16.10.5', uptime: '2h15m' }]);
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
        } else if (cmd === '/user-manager/user/print') {
          if (opts.usermanVersion === 'v6') {
            sock.write(encodeSentence(['!trap', '=message=no such command prefix']));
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
        } else if (cmd === '/user-manager/user-profile/add' || cmd === '/tool/user-manager/user/create-and-activate-profile') {
          sock.write(encodeSentence(['!done']));
        } else if (cmd === '/tool/user-manager/user/print') {
          writeRows(sock, umUsers);
        } else {
          writeRows(sock, []);
        }
      }
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address() as net.AddressInfo;
  return { server, port: addr.port };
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
