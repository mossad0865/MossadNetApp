import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeLegacyMd5Response,
  decodeWordLength,
  encodeSentence,
  encodeWordLength,
  SentenceStreamParser,
} from './mikrotikProtocol.ts';
import {
  classifyIpAddress,
  EphemeralSessionStore,
  generateVoucherCodes,
  parseUserManagerUrl,
  validateTargetHost,
} from './security.ts';

test('RouterOS API word length encode/decode round-trip across 1, 2, 3, and 4-byte lengths', () => {
  const samples = [0, 1, 127, 128, 16383, 16384, 2097151, 2097152, 268435455];
  for (const len of samples) {
    const encoded = encodeWordLength(len);
    const decoded = decodeWordLength(encoded, 0);
    assert.ok(decoded, `Failed decoding length ${len}`);
    assert.equal(decoded.length, len);
    assert.equal(decoded.bytesRead, encoded.length);
  }
});

test('RouterOS SentenceStreamParser handles fragmented chunks cleanly', () => {
  const s1 = encodeSentence(['!re', '=name=ether1', '=running=true', '=rx-byte=123456']);
  const s2 = encodeSentence(['!done']);
  const combined = Buffer.concat([s1, s2]);

  const parser = new SentenceStreamParser();
  const parsed = [];
  // Feed 3 bytes at a time to simulate arbitrary TCP fragmentation
  for (let i = 0; i < combined.length; i += 3) {
    parsed.push(...parser.push(combined.subarray(i, i + 3)));
  }

  assert.equal(parsed.length, 2);
  assert.equal(parsed[0].type, '!re');
  assert.equal(parsed[0].attrs.name, 'ether1');
  assert.equal(parsed[0].attrs.running, 'true');
  assert.equal(parsed[0].attrs['rx-byte'], '123456');
  assert.equal(parsed[1].type, '!done');
});

test('Legacy pre-6.43 MD5 challenge response has expected prefix and 34-char length', () => {
  const resp = computeLegacyMd5Response('secret123', '0123456789abcdef0123456789abcdef');
  assert.ok(resp.startsWith('00'));
  assert.equal(resp.length, 34);
});

test('SSRF validator blocks loopback, metadata, and private LAN by default while allowing public targets', () => {
  assert.equal(classifyIpAddress('127.0.0.1'), 'loopback');
  assert.equal(classifyIpAddress('169.254.169.254'), 'metadata');
  assert.equal(classifyIpAddress('192.168.88.1'), 'private');
  assert.equal(classifyIpAddress('10.10.0.1'), 'private');
  assert.equal(classifyIpAddress('197.50.10.22'), 'public');

  assert.equal(validateTargetHost('127.0.0.1', false).ok, false);
  assert.equal(validateTargetHost('localhost', false).ok, false);
  assert.equal(validateTargetHost('169.254.169.254', true).ok, false);
  assert.equal(validateTargetHost('metadata.google.internal', true).ok, false);

  // Private LAN blocked in cloud mode, permitted only when explicit self-hosted flag is true
  const cloudPrivate = validateTargetHost('192.168.88.1', false);
  assert.equal(cloudPrivate.ok, false);
  assert.equal(cloudPrivate.isPrivateLan, true);
  assert.equal(validateTargetHost('192.168.88.1', true).ok, true);

  // Public IP & MikroTik Cloud DDNS allowed
  assert.equal(validateTargetHost('197.50.10.22', false).ok, true);
  assert.equal(validateTargetHost('abc123456789.sn.mynetname.net', false).ok, true);
});

test('User Manager URL parser validates schemes and extracts host, port, and path', () => {
  const ok1 = parseUserManagerUrl('https://mywisp.sn.mynetname.net:8443/userman');
  assert.equal(ok1.ok, true);
  assert.equal(ok1.protocol, 'https:');
  assert.equal(ok1.host, 'mywisp.sn.mynetname.net');
  assert.equal(ok1.port, 8443);
  assert.equal(ok1.basePath, '/userman');

  const ok2 = parseUserManagerUrl('197.50.10.22/um');
  assert.equal(ok2.ok, true);
  assert.equal(ok2.protocol, 'http:');
  assert.equal(ok2.port, 80);
  assert.equal(ok2.basePath, '/um');

  assert.equal(parseUserManagerUrl('file:///etc/passwd').ok, false);
  assert.equal(parseUserManagerUrl('javascript:alert(1)').ok, false);
  assert.equal(parseUserManagerUrl('http://user:pass@197.50.10.22/userman').ok, false);
});

test('EphemeralSessionStore creates opaque tokens and expires cleanly', () => {
  const store = new EphemeralSessionStore<{ host: string }>(60_000, 10);
  const token = store.create({ host: '197.50.10.22' });
  assert.equal(token.length, 64);
  assert.deepEqual(store.get(token), { host: '197.50.10.22' });
  store.delete(token);
  assert.equal(store.get(token), null);
});

test('Voucher generator produces unique prefixed codes', () => {
  const cards = generateVoucherCodes(10, 'WISP-', 6);
  assert.equal(cards.length, 10);
  const usernames = new Set(cards.map((c) => c.username));
  assert.equal(usernames.size, 10);
  for (const c of cards) {
    assert.ok(c.username.startsWith('WISP-'));
    assert.equal(c.username.length, 11);
    assert.ok(c.password.length >= 4);
  }
});
