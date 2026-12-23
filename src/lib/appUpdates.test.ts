import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildGithubLatestDownloadUrls,
  compareSemver,
  DEFAULT_APP_UPDATE_POLICY,
  evaluateUpdateDecision,
  normalizeGithubRepo,
  normalizeSemver,
  parseGithubReleasePayload,
  sanitizeReleaseUrl,
} from './appUpdates';

test('normalizeSemver and compareSemver handle v-prefix, Arabic digits, and multi-digit patches accurately', () => {
  assert.equal(normalizeSemver('v1.0.12'), '1.0.12');
  assert.equal(normalizeSemver('2.3'), '2.3.0');
  assert.equal(normalizeSemver('١.٠.٢٥'), '1.0.25');
  assert.equal(normalizeSemver('١،٢٫٣'), '1.2.3');
  assert.equal(normalizeSemver('invalid'), '');
  assert.equal(compareSemver('1.0.2', '1.0.10'), -1);
  assert.equal(compareSemver('v1.0.10', '1.0.10'), 0);
  assert.equal(compareSemver('2.0.0', '1.9.99'), 1);
});

test('normalizeGithubRepo extracts owner/repo cleanly and rejects invalid inputs', () => {
  assert.equal(normalizeGithubRepo('mossad/mossad-net'), 'mossad/mossad-net');
  assert.equal(normalizeGithubRepo('https://github.com/mossad/mossad-net.git'), 'mossad/mossad-net');
  assert.equal(normalizeGithubRepo('https://github.com/mossad/mossad-net/releases'), 'mossad/mossad-net');
  assert.equal(normalizeGithubRepo('javascript:alert(1)'), '');
  assert.equal(normalizeGithubRepo('singleword'), '');
});

test('sanitizeReleaseUrl enforces https-only trusted GitHub URLs', () => {
  assert.equal(
    sanitizeReleaseUrl('https://github.com/mossad/mossad-net/releases/download/v1.2.0/Mossad-Net.apk'),
    'https://github.com/mossad/mossad-net/releases/download/v1.2.0/Mossad-Net.apk'
  );
  assert.equal(
    sanitizeReleaseUrl('https://objects.githubusercontent.com/github-production-release-asset/app.apk'),
    'https://objects.githubusercontent.com/github-production-release-asset/app.apk'
  );
  assert.equal(sanitizeReleaseUrl('https://evil.example.com/Mossad-Net.apk'), '');
  assert.equal(sanitizeReleaseUrl('http://insecure.example.com/app.apk'), '');
  assert.equal(sanitizeReleaseUrl('javascript:alert(1)'), '');
});

test('parseGithubReleasePayload extracts APK, Setup EXE, Portable EXE, and manifest URLs', () => {
  const parsed = parseGithubReleasePayload({
    tag_name: 'v1.0.25',
    published_at: '2026-12-16T10:00:00Z',
    body: 'تحديث تلقائي ومزامنة اليوزر مانجر',
    html_url: 'https://github.com/mossad/mossad-net/releases/tag/v1.0.25',
    assets: [
      {
        name: 'Mossad-Net.apk',
        browser_download_url: 'https://github.com/mossad/mossad-net/releases/download/v1.0.25/Mossad-Net.apk',
        size: 8500000,
      },
      {
        name: 'Mossad-Net-Win7-32bit-Setup.exe',
        browser_download_url:
          'https://github.com/mossad/mossad-net/releases/download/v1.0.25/Mossad-Net-Win7-32bit-Setup.exe',
        size: 64000000,
      },
      {
        name: 'Mossad-Net-Win7-32bit-Portable.exe',
        browser_download_url:
          'https://github.com/mossad/mossad-net/releases/download/v1.0.25/Mossad-Net-Win7-32bit-Portable.exe',
        size: 62000000,
      },
      {
        name: 'latest-update.json',
        browser_download_url:
          'https://github.com/mossad/mossad-net/releases/download/v1.0.25/latest-update.json',
      },
    ],
  });

  assert.ok(parsed);
  assert.equal(parsed.version, '1.0.25');
  assert.equal(parsed.apkUrl.endsWith('Mossad-Net.apk'), true);
  assert.equal(parsed.exeUrl.endsWith('Mossad-Net-Win7-32bit-Setup.exe'), true);
  assert.equal(parsed.portableExeUrl.endsWith('Mossad-Net-Win7-32bit-Portable.exe'), true);
  assert.equal(parsed.manifestUrl?.endsWith('latest-update.json'), true);
});

test('evaluateUpdateDecision blocks app when currentVersion < minSupportedVersion', () => {
  const decision = evaluateUpdateDecision({
    currentVersion: '1.0.4',
    platform: 'android',
    policy: {
      ...DEFAULT_APP_UPDATE_POLICY,
      githubRepo: 'mossad/mossad-net',
      latestVersion: '1.0.10',
      minSupportedVersion: '1.0.8',
      forceUpdate: false,
      autoDownload: true,
    },
  });

  assert.equal(decision.status, 'blocked');
  assert.equal(decision.canDismiss, false);
  assert.equal(decision.reason, 'min_version_block');
  assert.equal(decision.shouldAutoDownload, true);
  assert.equal(
    decision.downloadUrl,
    buildGithubLatestDownloadUrls('mossad/mossad-net').apkUrl
  );
});

test('evaluateUpdateDecision blocks app when forceUpdate or enforceGithubLatest is enabled and GitHub has newer release', () => {
  const ghRelease = parseGithubReleasePayload({
    tag_name: 'v1.0.30',
    html_url: 'https://github.com/mossad/mossad-net/releases/tag/v1.0.30',
    assets: [
      {
        name: 'Mossad-Net-Win7-32bit-Setup.exe',
        browser_download_url:
          'https://github.com/mossad/mossad-net/releases/download/v1.0.30/Mossad-Net-Win7-32bit-Setup.exe',
      },
    ],
  });

  const decision = evaluateUpdateDecision({
    currentVersion: '1.0.20',
    platform: 'windows-setup',
    policy: {
      ...DEFAULT_APP_UPDATE_POLICY,
      githubRepo: 'mossad/mossad-net',
      latestVersion: '1.0.20',
      minSupportedVersion: '1.0.0',
      forceUpdate: false,
      enforceGithubLatest: true,
      autoDownload: true,
    },
    githubRelease: ghRelease,
  });

  assert.equal(decision.status, 'blocked');
  assert.equal(decision.effectiveLatestVersion, '1.0.30');
  assert.equal(decision.source, 'github');
  assert.equal(decision.canDismiss, false);
  assert.equal(decision.downloadUrl.endsWith('Mossad-Net-Win7-32bit-Setup.exe'), true);
});

test('evaluateUpdateDecision returns update_available with autoDownload when newer optional release exists', () => {
  const decision = evaluateUpdateDecision({
    currentVersion: '1.0.10',
    platform: 'windows-portable',
    policy: {
      ...DEFAULT_APP_UPDATE_POLICY,
      githubRepo: 'mossad/mossad-net',
      latestVersion: '1.0.15',
      minSupportedVersion: '1.0.5',
      forceUpdate: false,
      autoDownload: true,
    },
  });

  assert.equal(decision.status, 'update_available');
  assert.equal(decision.canDismiss, true);
  assert.equal(decision.shouldAutoDownload, true);
  assert.equal(decision.downloadUrl.endsWith('Mossad-Net-Win7-32bit-Portable.exe'), true);
});

test('evaluateUpdateDecision returns up_to_date when current version matches or exceeds latest', () => {
  const decision = evaluateUpdateDecision({
    currentVersion: '1.0.20',
    platform: 'android',
    policy: {
      ...DEFAULT_APP_UPDATE_POLICY,
      githubRepo: 'mossad/mossad-net',
      latestVersion: '1.0.20',
      minSupportedVersion: '1.0.10',
      forceUpdate: true,
    },
  });

  assert.equal(decision.status, 'up_to_date');
  assert.equal(decision.canDismiss, true);
  assert.equal(decision.shouldAutoDownload, false);
});
