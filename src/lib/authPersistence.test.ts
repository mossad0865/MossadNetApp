import test from 'node:test';
import assert from 'node:assert/strict';
import {
  EMPTY_SAVED_AUTH_STATE,
  applyExplicitLogoutToSavedAuth,
  sanitizeSavedAuthState,
  stripPasswordsForLocalStorage,
} from './authPersistence';

test('sanitizeSavedAuthState defaults remember=true and autoLogin=false on empty input', () => {
  const clean = sanitizeSavedAuthState(null);
  assert.deepEqual(clean, EMPTY_SAVED_AUTH_STATE);
  assert.equal(clean.admin.remember, true);
  assert.equal(clean.customer.remember, true);
  assert.equal(clean.admin.autoLogin, false);
  assert.equal(clean.customer.autoLogin, false);
});

test('sanitizeSavedAuthState keeps credentials and autoLogin when remember=true', () => {
  const clean = sanitizeSavedAuthState({
    lastTab: 'admin',
    admin: {
      email: '  admin@mossad.net  ',
      password: 'secret-password',
      remember: true,
      autoLogin: true,
    },
    customer: {
      identifier: ' 01012345678 ',
      password: '0000',
      remember: true,
      autoLogin: true,
    },
  });

  assert.equal(clean.lastTab, 'admin');
  assert.equal(clean.admin.email, 'admin@mossad.net');
  assert.equal(clean.admin.password, 'secret-password');
  assert.equal(clean.admin.autoLogin, true);
  assert.equal(clean.customer.identifier, '01012345678');
  assert.equal(clean.customer.password, '0000');
  assert.equal(clean.customer.autoLogin, true);
});

test('sanitizeSavedAuthState strips password and disables autoLogin when remember=false', () => {
  const clean = sanitizeSavedAuthState({
    lastTab: 'admin',
    admin: {
      email: 'admin@mossad.net',
      password: 'should-be-cleared',
      remember: false,
      autoLogin: true,
    },
    customer: {
      identifier: '01099998888',
      password: '0000',
      remember: false,
      autoLogin: true,
    },
  });

  assert.equal(clean.admin.email, 'admin@mossad.net');
  assert.equal(clean.admin.password, '');
  assert.equal(clean.admin.autoLogin, false);
  assert.equal(clean.customer.identifier, '01099998888');
  assert.equal(clean.customer.password, '');
  assert.equal(clean.customer.autoLogin, false);
});

test('applyExplicitLogoutToSavedAuth disables autoLogin and clears passwords while keeping email/phone hints', () => {
  const signedIn = sanitizeSavedAuthState({
    lastTab: 'admin',
    admin: {
      email: 'mohs76766@gmail.com',
      password: 'my-secret-password',
      remember: true,
      autoLogin: true,
    },
    customer: {
      identifier: '01012345678',
      password: '0000',
      remember: true,
      autoLogin: true,
    },
  });

  const afterLogout = applyExplicitLogoutToSavedAuth(signedIn);
  assert.equal(afterLogout.lastTab, 'admin');
  assert.equal(afterLogout.admin.email, 'mohs76766@gmail.com');
  assert.equal(afterLogout.admin.password, '');
  assert.equal(afterLogout.admin.autoLogin, false);
  assert.equal(afterLogout.admin.remember, true);
  assert.equal(afterLogout.customer.identifier, '01012345678');
  assert.equal(afterLogout.customer.password, '');
  assert.equal(afterLogout.customer.autoLogin, false);
});

test('stripPasswordsForLocalStorage removes all plaintext passwords and disables autoLogin while keeping login hints', () => {
  const full = sanitizeSavedAuthState({
    lastTab: 'admin',
    admin: {
      email: 'mohs76766@gmail.com',
      password: 'top-secret-password',
      remember: true,
      autoLogin: true,
    },
    customer: {
      identifier: '01012345678',
      password: '9999',
      remember: true,
      autoLogin: true,
    },
  });

  const stripped = stripPasswordsForLocalStorage(full);
  assert.equal(stripped.admin.email, 'mohs76766@gmail.com');
  assert.equal(stripped.admin.password, '');
  assert.equal(stripped.admin.autoLogin, false);
  assert.equal(stripped.customer.identifier, '01012345678');
  assert.equal(stripped.customer.password, '');
  assert.equal(stripped.customer.autoLogin, false);
});
