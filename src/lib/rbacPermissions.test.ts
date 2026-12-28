import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ALL_ADMIN_TABS,
  PRIMARY_ADMIN_EMAIL,
  canModifyTargetUser,
  canUserPerform,
  canUserViewTab,
  getDefaultPermissionsForRole,
  getDefaultTabsForRole,
  getFirstAllowedTab,
  isPrimaryAdminEmail,
  isUserAccountActive,
  normalizeStaffAccessUpdate,
  resolveUserAllowedTabs,
  resolveUserPermissions,
  sanitizeAllowedTabs,
} from './rbacPermissions';
import type { UserProfile } from '../types/netwatch';

test('primary admin email always has full tabs and full permissions even if disabled flag set', () => {
  const owner: UserProfile = {
    uid: 'owner-1',
    email: PRIMARY_ADMIN_EMAIL.toUpperCase(),
    role: 'viewer',
    disabled: true,
    allowedTabs: [],
  };
  assert.equal(isPrimaryAdminEmail(owner.email), true);
  assert.equal(isUserAccountActive(owner), true);
  assert.equal(resolveUserAllowedTabs(owner).length, ALL_ADMIN_TABS.length);
  assert.equal(canUserViewTab(owner, 'users'), true);
  assert.equal(canUserPerform(owner, 'canManageUsers'), true);
  assert.equal(canUserPerform(owner, 'canSettleCustody'), true);
});

test('role default presets separate admin, technician, collector, viewer, and pending cleanly', () => {
  const adminTabs = getDefaultTabsForRole('admin');
  const techTabs = getDefaultTabsForRole('technician');
  const collectorTabs = getDefaultTabsForRole('collector');
  const viewerTabs = getDefaultTabsForRole('viewer');
  const pendingTabs = getDefaultTabsForRole('pending');

  assert.ok(adminTabs.includes('users'));
  assert.ok(adminTabs.includes('settings'));

  assert.ok(techTabs.includes('mikrotik'));
  assert.ok(techTabs.includes('userman'));
  assert.ok(techTabs.includes('alerts'));
  assert.ok(!techTabs.includes('billing'));
  assert.ok(!techTabs.includes('users'));
  assert.ok(!techTabs.includes('settings'));

  assert.deepEqual(collectorTabs, ['billing', 'tickets', 'portal']);
  assert.deepEqual(viewerTabs, ['overview', 'alerts', 'reports']);
  assert.deepEqual(pendingTabs, []);

  assert.equal(getDefaultPermissionsForRole('technician').canControlMikrotik, true);
  assert.equal(getDefaultPermissionsForRole('technician').canManageBilling, false);
  assert.equal(getDefaultPermissionsForRole('collector').canManageBilling, true);
  assert.equal(getDefaultPermissionsForRole('collector').canApproveRenewals, false);
  assert.equal(getDefaultPermissionsForRole('collector').canSettleCustody, false);
  assert.equal(getDefaultPermissionsForRole('viewer').canEditDevices, false);
});

test('custom allowedTabs and custom permissions work per user while blocking non-admin privilege escalation', () => {
  const customCollector: UserProfile = {
    uid: 'col-1',
    email: 'collector@mossad.net',
    role: 'collector',
    allowedTabs: ['billing', 'reports', 'users'], // 'users' must be stripped for non-admin
    permissions: {
      canManageBilling: true,
      canApproveRenewals: true, // must be forced false for non-admin
      canManageUsers: true, // must be forced false for non-admin
      canSettleCustody: true, // must be forced false for non-admin
    },
  };

  assert.deepEqual(resolveUserAllowedTabs(customCollector), ['billing', 'reports']);
  assert.equal(canUserViewTab(customCollector, 'billing'), true);
  assert.equal(canUserViewTab(customCollector, 'reports'), true);
  assert.equal(canUserViewTab(customCollector, 'users'), false);
  assert.equal(canUserViewTab(customCollector, 'mikrotik'), false);

  const perms = resolveUserPermissions(customCollector);
  assert.equal(perms.canManageBilling, true);
  assert.equal(perms.canApproveRenewals, false);
  assert.equal(perms.canManageUsers, false);
  assert.equal(perms.canSettleCustody, false);
  assert.equal(getFirstAllowedTab(customCollector), 'billing');
});

test('disabled and pending users have zero tabs and zero permissions', () => {
  const disabledAdmin: UserProfile = {
    uid: 'adm-2',
    email: 'partner@mossad.net',
    role: 'admin',
    disabled: true,
    allowedTabs: ['overview', 'users'],
  };
  const pendingUser: UserProfile = {
    uid: 'pend-1',
    email: 'newbie@mossad.net',
    role: 'pending',
  };

  assert.equal(isUserAccountActive(disabledAdmin), false);
  assert.deepEqual(resolveUserAllowedTabs(disabledAdmin), []);
  assert.equal(canUserPerform(disabledAdmin, 'canManageUsers'), false);

  assert.equal(isUserAccountActive(pendingUser), false);
  assert.deepEqual(resolveUserAllowedTabs(pendingUser), []);
  assert.equal(canUserViewTab(pendingUser, 'overview'), false);
});

test('canModifyTargetUser protects primary admin and prevents self-lockout', () => {
  const owner: UserProfile = { uid: 'owner', email: PRIMARY_ADMIN_EMAIL, role: 'admin' };
  const partner: UserProfile = { uid: 'partner', email: 'partner@mossad.net', role: 'admin' };
  const tech: UserProfile = { uid: 'tech', email: 'tech@mossad.net', role: 'technician' };

  assert.equal(canModifyTargetUser(owner, owner).allowed, false);
  assert.equal(canModifyTargetUser(partner, owner).allowed, false);
  assert.equal(canModifyTargetUser(owner, partner).allowed, true);
  assert.equal(canModifyTargetUser(partner, tech).allowed, true);
  assert.equal(canModifyTargetUser(tech, partner).allowed, false);
});

test('sanitizeAllowedTabs removes unknown/duplicate entries and normalizeStaffAccessUpdate cleans payload', () => {
  assert.deepEqual(
    sanitizeAllowedTabs(['overview', 'invalid_tab', 'overview', 'billing', 123]),
    ['overview', 'billing']
  );

  const normalized = normalizeStaffAccessUpdate({
    role: 'technician',
    collectorZone: '  برج الشمال  ',
    allowedTabs: ['overview', 'mikrotik', 'users'],
    permissions: {
      canControlMikrotik: true,
      canApproveRenewals: true,
      canManageUsers: true,
      canSettleCustody: true,
    },
    disabled: false,
  });

  assert.equal(normalized.role, 'technician');
  assert.equal(normalized.collectorZone, 'برج الشمال');
  assert.deepEqual(normalized.allowedTabs, ['overview', 'mikrotik']);
  assert.equal(normalized.permissions.canControlMikrotik, true);
  assert.equal(normalized.permissions.canApproveRenewals, false);
  assert.equal(normalized.permissions.canManageUsers, false);
  assert.equal(normalized.permissions.canSettleCustody, false);
});
