import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildPortalProfileFromUserMan,
  computePortalAccessKey,
  DEFAULT_PORTAL_CONFIG,
  extractMikrotikLoginForm,
  normalizeArabicDigits,
  normalizePortalIdentifier,
  parseHumanBytes,
  parseMikrotikUserPortalResponse,
  sanitizePortalUrl,
  sha256Hex,
} from './customerPortal';
import { createDemoUserManSnapshot } from '../data/mikrotikDemo';

test('sha256Hex matches standard FIPS 180-4 test vectors', () => {
  assert.equal(
    sha256Hex(''),
    'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'
  );
  assert.equal(
    sha256Hex('abc'),
    'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'
  );
});

test('normalizeArabicDigits and normalizePortalIdentifier handle Arabic numerals, dashes, and +20 prefix', () => {
  assert.equal(normalizeArabicDigits('٠١٠١٢٣٤٥٦٧٨'), '01012345678');
  assert.equal(normalizePortalIdentifier('٠١٠-١٢٣٤ ٥٦٧٨'), '01012345678');
  assert.equal(normalizePortalIdentifier('+201012345678'), '01012345678');
  assert.equal(normalizePortalIdentifier('00201012345678'), '01012345678');
  assert.equal(normalizePortalIdentifier('  Ahmed.Nasser  '), 'ahmed.nasser');
});

test('computePortalAccessKey produces deterministic 48-char lowercase hex key and rejects empty inputs', () => {
  const k1 = computePortalAccessKey('01012345678', '0000');
  const k2 = computePortalAccessKey('٠١٠-١٢٣٤-٥٦٧٨', '٠٠٠٠');
  const k3 = computePortalAccessKey('01012345678', '9999');

  assert.equal(k1.length, 48);
  assert.match(k1, /^[a-f0-9]{48}$/);
  assert.equal(k1, k2);
  assert.notEqual(k1, k3);
  assert.equal(computePortalAccessKey('', '0000'), '');
  assert.equal(computePortalAccessKey('01012345678', ''), '');
});

test('sanitizePortalUrl blocks dangerous schemes and normalizes plain host/path', () => {
  assert.equal(sanitizePortalUrl('10.10.10.1/user'), 'http://10.10.10.1/user');
  assert.equal(sanitizePortalUrl('https://10.10.10.1/um/'), 'https://10.10.10.1/um');
  assert.equal(sanitizePortalUrl('javascript:alert(1)'), 'http://10.10.10.1/user');
  assert.equal(sanitizePortalUrl('data:text/html,hi'), 'http://10.10.10.1/user');
});

test('buildPortalProfileFromUserMan maps User Manager subscriber fields accurately for fixed and username password modes', () => {
  const demoSnap = createDemoUserManSnapshot();
  const user = demoSnap.users[0];
  const fixedProfile = buildPortalProfileFromUserMan(user, demoSnap, {
    ...DEFAULT_PORTAL_CONFIG,
    defaultPasswordMode: 'fixed',
    defaultFixedPassword: '0000',
  });

  assert.equal(fixedProfile.phone, '01012345678');
  assert.equal(fixedProfile.fullName, 'أحمد ناصر محمود');
  assert.equal(fixedProfile.umUsername, 'ahmed.nasser');
  assert.equal(fixedProfile.portalUrl, 'http://10.10.10.1/user');
  assert.equal(fixedProfile.accessKey, computePortalAccessKey('01012345678', '0000'));
  assert.equal(fixedProfile.online, true);
  assert.equal(fixedProfile.framedIp, '172.16.100.14');

  const userModeProfile = buildPortalProfileFromUserMan(user, demoSnap, {
    ...DEFAULT_PORTAL_CONFIG,
    defaultPasswordMode: 'username',
  });
  assert.equal(
    userModeProfile.accessKey,
    computePortalAccessKey('01012345678', 'ahmed.nasser')
  );
});

test('parseHumanBytes and parseMikrotikUserPortalResponse parse v6 HTML and v7 JSON status pages', () => {
  assert.equal(parseHumanBytes('2.5 GiB'), Math.round(2.5 * 1024 ** 3));
  assert.equal(parseHumanBytes('512 MB'), 512 * 1024 ** 2);

  const html = `
    <html><body>
      <a href="/user?logout=1">Logout</a>
      <table>
        <tr><td>Active profile</td><td>10M-Monthly</td></tr>
        <tr><td>Download used</td><td>120.5 GiB</td></tr>
        <tr><td>Upload used</td><td>15.25 GiB</td></tr>
        <tr><td>Transfer limit</td><td>250 GiB</td></tr>
        <tr><td>Uptime used</td><td>14d06h12m</td></tr>
        <tr><td>Valid till</td><td>2027-01-01 23:59:00</td></tr>
      </table>
    </body></html>
  `;
  const parsed = parseMikrotikUserPortalResponse(html);
  assert.equal(parsed.authenticated, true);
  assert.equal(parsed.usage.profile, '10M-Monthly');
  assert.equal(parsed.usage.downloadUsed, Math.round(120.5 * 1024 ** 3));
  assert.equal(parsed.usage.uploadUsed, Math.round(15.25 * 1024 ** 3));
  assert.equal(parsed.usage.transferLimit, Math.round(250 * 1024 ** 3));
  assert.equal(parsed.usage.uptimeUsed, '14d06h12m');
  assert.equal(parsed.usage.endTime, '2027-01-01 23:59:00');

  const loginHtml = `<html><body><form><input name="name"/><input type="password" name="password"/></form></body></html>`;
  const unauth = parseMikrotikUserPortalResponse(loginHtml);
  assert.equal(unauth.authenticated, false);
});

test('parseMikrotikUserPortalResponse prioritizes Till time, picks furthest stacked date, ignores Not known, and never estimates from Time left', () => {
  const stackedHtml = `
    <html><body>
      <a href="/user?logout=1">Logout</a>
      <table>
        <tr><th>Profile</th><td>Home-10M</td></tr>
        <tr><th>End time</th><td>jan/20/2027 10:00:00</td></tr>
        <tr><th>Till time</th><td>feb/19/2027 10:00:00</td></tr>
        <tr><th>Till time</th><td>mar/21/2027 10:00:00</td></tr>
      </table>
    </body></html>
  `;
  const stacked = parseMikrotikUserPortalResponse(stackedHtml);
  assert.equal(stacked.authenticated, true);
  assert.equal(stacked.usage.endTime, '2027-03-21 10:00:00');

  const notKnownHtml = `
    <html><body>
      <a href="/user?logout=1">Logout</a>
      <table>
        <tr><th>Till time</th><td>Not known</td></tr>
        <tr><th>Time left</th><td>30d</td></tr>
      </table>
    </body></html>
  `;
  const notKnown = parseMikrotikUserPortalResponse(notKnownHtml);
  assert.equal(notKnown.authenticated, true);
  assert.equal(notKnown.usage.endTime, undefined);

  const multiColTableHtml = `
    <html><body>
      <a href="/user?logout=1">Logout</a>
      <table>
        <thead><tr><th>Profile</th><th>State</th><th>Till time</th><th>Price</th></tr></thead>
        <tbody>
          <tr><td>10M-Month</td><td>Active</td><td>feb/19/2027 10:00:00</td><td>150</td></tr>
          <tr><td>10M-Month</td><td>Waiting</td><td>mar/21/2027 10:00:00</td><td>150</td></tr>
        </tbody>
      </table>
    </body></html>
  `;
  const multiCol = parseMikrotikUserPortalResponse(multiColTableHtml);
  assert.equal(multiCol.authenticated, true);
  assert.equal(multiCol.usage.endTime, '2027-03-21 10:00:00');
});

test('extractMikrotikLoginForm discovers action URL, field names, and hidden inputs', () => {
  const formHtml = `
    <html><body>
      <form method="post" action="/user/login">
        <input type="hidden" name="subs" value="public1" />
        <input type="text" name="login" />
        <input type="password" name="password" />
      </form>
    </body></html>
  `;
  const meta = extractMikrotikLoginForm(formHtml, 'http://7.7.7.7/user');
  assert.equal(meta.actionUrl, 'http://7.7.7.7/user/login');
  assert.equal(meta.userField, 'login');
  assert.equal(meta.passField, 'password');
  assert.deepEqual(meta.hiddenFields, { subs: 'public1' });
});
