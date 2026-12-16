export const ANDROID_APP_ID = 'com.mousaad.networkapp';
export const BASE_VERSION_CODE = 1000;
export const MAX_ANDROID_VERSION_CODE = 2100000000;

/**
 * Computes a strictly increasing Android versionCode so every GitHub Actions
 * build upgrades cleanly over all previous installations without downgrade errors.
 */
export function computeAndroidVersionCode(runNumberInput, explicitOverrideInput) {
  if (explicitOverrideInput !== undefined && explicitOverrideInput !== null && String(explicitOverrideInput).trim() !== '') {
    const parsedOverride = Math.floor(Number(explicitOverrideInput));
    if (Number.isFinite(parsedOverride) && parsedOverride >= 1) {
      return Math.min(parsedOverride, MAX_ANDROID_VERSION_CODE);
    }
  }
  const parsedRun = Math.floor(Number(runNumberInput));
  const safeRun = Number.isFinite(parsedRun) && parsedRun >= 1 ? parsedRun : 1;
  return Math.min(BASE_VERSION_CODE + safeRun, MAX_ANDROID_VERSION_CODE);
}

/**
 * Normalizes a release tag or version string into a clean Android versionName.
 */
export function computeAndroidVersionName(appVersionInput, runNumberInput) {
  const raw = typeof appVersionInput === 'string' ? appVersionInput.trim() : '';
  const cleaned = raw.replace(/^v/i, '').replace(/["\\\r\n]/g, '').trim();
  if (cleaned) {
    return cleaned;
  }
  const parsedRun = Math.floor(Number(runNumberInput));
  const safeRun = Number.isFinite(parsedRun) && parsedRun >= 1 ? parsedRun : 1;
  return `1.0.${safeRun}`;
}

const SIGNING_BLOCK_MARKER = '/* MOSSAD_NET_PERSISTENT_SIGNING */';

const SIGNING_AND_BUILD_TYPES_BLOCK = `    ${SIGNING_BLOCK_MARKER}
    signingConfigs {
        mossadNet {
            def ksPath = System.getenv("ANDROID_KEYSTORE_FILE")
            if (ksPath != null && !ksPath.isEmpty() && file(ksPath).exists()) {
                storeFile file(ksPath)
                storePassword System.getenv("ANDROID_KEYSTORE_PASSWORD")
                keyAlias System.getenv("ANDROID_KEY_ALIAS")
                keyPassword System.getenv("ANDROID_KEY_PASSWORD")
                enableV1Signing true
                enableV2Signing true
                enableV3Signing true
            }
        }
    }
    buildTypes {
        debug {
            if (signingConfigs.mossadNet.storeFile != null) {
                signingConfig signingConfigs.mossadNet
            }
        }
        release {
            if (signingConfigs.mossadNet.storeFile != null) {
                signingConfig signingConfigs.mossadNet
            }
            minifyEnabled false
            proguardFiles getDefaultProguardFile('proguard-android.txt'), 'proguard-rules.pro'
        }
    }`;

/**
 * Patches Capacitor's generated android/app/build.gradle so that:
 * 1. applicationId stays locked to com.mousaad.networkapp
 * 2. versionCode monotonically increases (>= 1001) and versionName matches the release
 * 3. Both release and debug APKs use the persistent signing certificate from env vars
 *    with APK Signature Schemes v1 + v2 + v3 enabled (Android 7 through Android 16).
 */
export function patchAndroidBuildGradle(gradleContent, options = {}) {
  const versionCode = computeAndroidVersionCode(options.runNumber, options.versionCode);
  const versionName = computeAndroidVersionName(options.appVersion, options.runNumber);

  let updated = gradleContent
    .replace(/applicationId\s+"[^"]+"/, `applicationId "${ANDROID_APP_ID}"`)
    .replace(/versionCode\s+\d+/, `versionCode ${versionCode}`)
    .replace(/versionName\s+"[^"]+"/, `versionName "${versionName}"`);

  if (!updated.includes(SIGNING_BLOCK_MARKER)) {
    const buildTypesPattern = /[ \t]*buildTypes\s*\{[\s\S]*?release\s*\{[\s\S]*?\}[\s\S]*?\}/;
    if (!buildTypesPattern.test(updated)) {
      throw new Error('Could not locate buildTypes { release { ... } } block in android/app/build.gradle');
    }
    updated = updated.replace(buildTypesPattern, SIGNING_AND_BUILD_TYPES_BLOCK);
  }

  return {
    gradleContent: updated,
    versionCode,
    versionName,
  };
}
