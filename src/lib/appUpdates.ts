import type { AppUpdatePolicy } from '../types/netwatch';

export type AppRuntimePlatform = 'android' | 'windows-setup' | 'windows-portable' | 'web';

export interface GithubReleaseAsset {
  name: string;
  browser_download_url: string;
  size?: number;
}

export interface GithubReleaseInfo {
  version: string;
  tagName: string;
  publishedAt: string;
  releaseNotes: string;
  htmlUrl: string;
  apkUrl: string;
  exeUrl: string;
  portableExeUrl: string;
  apkSizeBytes?: number;
  exeSizeBytes?: number;
  manifestUrl?: string;
}

export interface UpdateEvaluation {
  status: 'up_to_date' | 'update_available' | 'blocked';
  currentVersion: string;
  effectiveLatestVersion: string;
  minSupportedVersion: string;
  canDismiss: boolean;
  shouldAutoDownload: boolean;
  downloadUrl: string;
  fallbackPageUrl: string;
  releaseNotes: string;
  source: 'github' | 'policy' | 'none';
  reason: 'min_version_block' | 'force_update_block' | 'newer_available' | 'current';
}

declare const __APP_VERSION__: string | undefined;
declare const __APP_VERSION_CODE__: number | undefined;
declare const __APP_GITHUB_REPO__: string | undefined;

export const BUILD_APP_VERSION: string =
  typeof __APP_VERSION__ === 'string' && __APP_VERSION__.trim()
    ? __APP_VERSION__.trim().replace(/^v/i, '')
    : '1.0.0';

export const BUILD_APP_VERSION_CODE: number =
  typeof __APP_VERSION_CODE__ === 'number' && Number.isFinite(__APP_VERSION_CODE__)
    ? __APP_VERSION_CODE__
    : 1000;

export const BUILD_GITHUB_REPO: string =
  typeof __APP_GITHUB_REPO__ === 'string' ? __APP_GITHUB_REPO__.trim() : '';

export const DEFAULT_APP_UPDATE_POLICY: AppUpdatePolicy = {
  githubRepo: BUILD_GITHUB_REPO,
  latestVersion: BUILD_APP_VERSION,
  minSupportedVersion: '1.0.0',
  forceUpdate: false,
  autoCheckGithub: true,
  autoDownload: true,
  enforceGithubLatest: false,
  releaseNotes: '',
  apkUrl: '',
  exeUrl: '',
  portableExeUrl: '',
};

/**
 * Strips leading "v", converts Arabic-Indic digits (٠-٩ / ۰-۹) and Arabic decimal separators,
 * and returns a clean numeric semver string like "1.2.3", or empty string if invalid.
 */
export function normalizeSemver(raw: unknown): string {
  const normalizedDigits = String(raw ?? '')
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/[٫،,]/g, '.');
  const str = normalizedDigits.trim().replace(/^v/i, '');
  const match = str.match(/^(\d+)(?:\.(\d+))?(?:\.(\d+))?/);
  if (!match) return '';
  const major = Number.parseInt(match[1], 10);
  const minor = Number.parseInt(match[2] ?? '0', 10);
  const patch = Number.parseInt(match[3] ?? '0', 10);
  if (!Number.isFinite(major) || !Number.isFinite(minor) || !Number.isFinite(patch)) {
    return '';
  }
  return `${major}.${minor}.${patch}`;
}

/**
 * Compares two semver strings: returns -1 if a < b, 0 if equal, 1 if a > b.
 */
export function compareSemver(aRaw: string, bRaw: string): -1 | 0 | 1 {
  const aNorm = normalizeSemver(aRaw);
  const bNorm = normalizeSemver(bRaw);
  if (!aNorm && !bNorm) return 0;
  if (!aNorm) return -1;
  if (!bNorm) return 1;

  const aParts = aNorm.split('.').map((n) => Number.parseInt(n, 10));
  const bParts = bNorm.split('.').map((n) => Number.parseInt(n, 10));
  for (let i = 0; i < 3; i += 1) {
    const av = aParts[i] ?? 0;
    const bv = bParts[i] ?? 0;
    if (av < bv) return -1;
    if (av > bv) return 1;
  }
  return 0;
}

/**
 * Accepts "owner/repo", "https://github.com/owner/repo", or "https://github.com/owner/repo.git"
 * and returns strict "owner/repo", or "" if invalid.
 */
export function normalizeGithubRepo(raw: unknown): string {
  const trimmed = String(raw ?? '').trim();
  if (!trimmed) return '';
  let candidate = trimmed
    .replace(/^https?:\/\/(?:www\.)?github\.com\//i, '')
    .replace(/\.git$/i, '')
    .replace(/^\/+|\/+$/g, '');
  const parts = candidate.split('/').filter(Boolean);
  if (parts.length < 2) return '';
  candidate = `${parts[0]}/${parts[1]}`;
  if (!/^[a-zA-Z0-9._-]+\/[a-zA-Z0-9._-]+$/.test(candidate)) {
    return '';
  }
  return candidate;
}

const TRUSTED_RELEASE_HOSTS: ReadonlySet<string> = new Set([
  'github.com',
  'www.github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
  'github-releases.githubusercontent.com',
  'codeload.github.com',
]);

/**
 * Strictly validates release download URLs: only allows HTTPS URLs on trusted GitHub hosts
 * (blocks javascript:, file:, http:, and untrusted third-party domains).
 */
export function sanitizeReleaseUrl(raw: unknown): string {
  const trimmed = String(raw ?? '').trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:') return '';
    if (!TRUSTED_RELEASE_HOSTS.has(parsed.hostname.toLowerCase())) return '';
    return parsed.toString();
  } catch {
    return '';
  }
}

/**
 * Builds canonical GitHub Release direct-download fallback URLs for a repo.
 */
export function buildGithubLatestDownloadUrls(repoRaw: string): {
  releasesPage: string;
  apkUrl: string;
  exeUrl: string;
  portableExeUrl: string;
  manifestUrl: string;
} {
  const repo = normalizeGithubRepo(repoRaw);
  if (!repo) {
    return {
      releasesPage: '',
      apkUrl: '',
      exeUrl: '',
      portableExeUrl: '',
      manifestUrl: '',
    };
  }
  const base = `https://github.com/${repo}/releases/latest`;
  return {
    releasesPage: base,
    apkUrl: `${base}/download/Mossad-Net.apk`,
    exeUrl: `${base}/download/Mossad-Net-Win7-32bit-Setup.exe`,
    portableExeUrl: `${base}/download/Mossad-Net-Win7-32bit-Portable.exe`,
    manifestUrl: `${base}/download/latest-update.json`,
  };
}

/**
 * Parses a GitHub Releases API JSON response (`/repos/{owner}/{repo}/releases/latest`).
 */
export function parseGithubReleasePayload(payload: unknown): GithubReleaseInfo | null {
  if (!payload || typeof payload !== 'object') return null;
  const obj = payload as Record<string, unknown>;
  const tagName = String(obj.tag_name ?? obj.name ?? '').trim();
  const version = normalizeSemver(tagName);
  if (!version) return null;

  const assets = Array.isArray(obj.assets) ? (obj.assets as GithubReleaseAsset[]) : [];
  let apkUrl = '';
  let exeUrl = '';
  let portableExeUrl = '';
  let manifestUrl = '';
  let apkSizeBytes: number | undefined;
  let exeSizeBytes: number | undefined;

  for (const asset of assets) {
    if (!asset || typeof asset.name !== 'string') continue;
    const nameLower = asset.name.toLowerCase();
    const url = sanitizeReleaseUrl(asset.browser_download_url);
    if (!url) continue;

    if (nameLower.endsWith('.apk') && !apkUrl) {
      apkUrl = url;
      if (typeof asset.size === 'number') apkSizeBytes = asset.size;
    } else if (nameLower.endsWith('.exe')) {
      if (nameLower.includes('portable')) {
        portableExeUrl = url;
      } else if (!exeUrl) {
        exeUrl = url;
        if (typeof asset.size === 'number') exeSizeBytes = asset.size;
      }
    } else if (nameLower === 'latest-update.json') {
      manifestUrl = url;
    }
  }

  return {
    version,
    tagName,
    publishedAt: String(obj.published_at ?? obj.created_at ?? ''),
    releaseNotes: String(obj.body ?? '').trim().slice(0, 1500),
    htmlUrl: sanitizeReleaseUrl(obj.html_url),
    apkUrl,
    exeUrl,
    portableExeUrl,
    apkSizeBytes,
    exeSizeBytes,
    manifestUrl: manifestUrl || undefined,
  };
}

/**
 * Evaluates whether the running app is up-to-date, has an optional/auto update,
 * or MUST be blocked because its version is older than the allowed minimum or forced release.
 */
export function evaluateUpdateDecision(input: {
  currentVersion: string;
  platform: AppRuntimePlatform;
  policy: AppUpdatePolicy;
  githubRelease?: GithubReleaseInfo | null;
}): UpdateEvaluation {
  const currentVersion = normalizeSemver(input.currentVersion) || '1.0.0';
  const policyLatest = normalizeSemver(input.policy.latestVersion) || currentVersion;
  const minSupportedVersion = normalizeSemver(input.policy.minSupportedVersion) || '1.0.0';
  const ghVersion = input.githubRelease ? normalizeSemver(input.githubRelease.version) : '';

  let effectiveLatestVersion = policyLatest;
  let source: 'github' | 'policy' | 'none' = 'policy';
  if (ghVersion && compareSemver(ghVersion, effectiveLatestVersion) >= 0) {
    effectiveLatestVersion = ghVersion;
    source = 'github';
  }

  const repoFallback = buildGithubLatestDownloadUrls(input.policy.githubRepo || BUILD_GITHUB_REPO);

  const pickPlatformUrl = (): string => {
    if (input.platform === 'android') {
      return (
        sanitizeReleaseUrl(input.githubRelease?.apkUrl) ||
        sanitizeReleaseUrl(input.policy.apkUrl) ||
        repoFallback.apkUrl
      );
    }
    if (input.platform === 'windows-portable') {
      return (
        sanitizeReleaseUrl(input.githubRelease?.portableExeUrl) ||
        sanitizeReleaseUrl(input.policy.portableExeUrl) ||
        sanitizeReleaseUrl(input.githubRelease?.exeUrl) ||
        sanitizeReleaseUrl(input.policy.exeUrl) ||
        repoFallback.portableExeUrl
      );
    }
    if (input.platform === 'windows-setup') {
      return (
        sanitizeReleaseUrl(input.githubRelease?.exeUrl) ||
        sanitizeReleaseUrl(input.policy.exeUrl) ||
        repoFallback.exeUrl
      );
    }
    // Web browser: offer APK or EXE release page
    return (
      sanitizeReleaseUrl(input.githubRelease?.htmlUrl) ||
      repoFallback.releasesPage ||
      sanitizeReleaseUrl(input.policy.apkUrl) ||
      sanitizeReleaseUrl(input.policy.exeUrl)
    );
  };

  const downloadUrl = pickPlatformUrl();
  const fallbackPageUrl =
    sanitizeReleaseUrl(input.githubRelease?.htmlUrl) || repoFallback.releasesPage || downloadUrl;

  const releaseNotes =
    (input.policy.releaseNotes || '').trim() ||
    (input.githubRelease?.releaseNotes || '').trim();

  const belowMin = compareSemver(currentVersion, minSupportedVersion) < 0;
  const hasNewer = compareSemver(currentVersion, effectiveLatestVersion) < 0;

  if (belowMin) {
    return {
      status: 'blocked',
      currentVersion,
      effectiveLatestVersion:
        compareSemver(effectiveLatestVersion, minSupportedVersion) < 0
          ? minSupportedVersion
          : effectiveLatestVersion,
      minSupportedVersion,
      canDismiss: false,
      shouldAutoDownload: Boolean(input.policy.autoDownload && downloadUrl),
      downloadUrl,
      fallbackPageUrl,
      releaseNotes,
      source,
      reason: 'min_version_block',
    };
  }

  if (hasNewer && (input.policy.forceUpdate || (input.policy.enforceGithubLatest && source === 'github'))) {
    return {
      status: 'blocked',
      currentVersion,
      effectiveLatestVersion,
      minSupportedVersion,
      canDismiss: false,
      shouldAutoDownload: Boolean(input.policy.autoDownload && downloadUrl),
      downloadUrl,
      fallbackPageUrl,
      releaseNotes,
      source,
      reason: 'force_update_block',
    };
  }

  if (hasNewer) {
    return {
      status: 'update_available',
      currentVersion,
      effectiveLatestVersion,
      minSupportedVersion,
      canDismiss: true,
      shouldAutoDownload: Boolean(input.policy.autoDownload && downloadUrl),
      downloadUrl,
      fallbackPageUrl,
      releaseNotes,
      source,
      reason: 'newer_available',
    };
  }

  return {
    status: 'up_to_date',
    currentVersion,
    effectiveLatestVersion,
    minSupportedVersion,
    canDismiss: true,
    shouldAutoDownload: false,
    downloadUrl,
    fallbackPageUrl,
    releaseNotes,
    source: 'none',
    reason: 'current',
  };
}

/**
 * Fetches the latest published release from a public GitHub repository.
 */
export async function fetchLatestGithubRelease(
  repoRaw: string,
  fetchImpl: typeof fetch = fetch
): Promise<GithubReleaseInfo | null> {
  const repo = normalizeGithubRepo(repoRaw);
  if (!repo) return null;

  const apiUrl = `https://api.github.com/repos/${repo}/releases/latest`;
  const res = await fetchImpl(apiUrl, {
    headers: {
      Accept: 'application/vnd.github+json',
    },
    cache: 'no-store',
  });
  if (!res.ok) {
    throw new Error(
      res.status === 404
        ? `لا يوجد أي إصدار (Release) منشور بعد في المستودع ${repo}.`
        : `تعذر جلب آخر إصدار من GitHub (HTTP ${res.status}).`
    );
  }
  const data = await res.json();
  return parseGithubReleasePayload(data);
}
