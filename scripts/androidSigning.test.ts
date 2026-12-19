import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ANDROID_APP_ID,
  BASE_VERSION_CODE,
  computeAndroidVersionCode,
  computeAndroidVersionName,
  patchAndroidBuildGradle,
} from './androidSigning.mjs';

const CAPACITOR_TEMPLATE_GRADLE = `apply plugin: 'com.android.application'

android {
    namespace = "com.mousaad.networkapp"
    compileSdk = rootProject.ext.compileSdkVersion
    defaultConfig {
        applicationId "com.mousaad.networkapp"
        minSdkVersion rootProject.ext.minSdkVersion
        targetSdkVersion rootProject.ext.targetSdkVersion
        versionCode 1
        versionName "1.0"
        testInstrumentationRunner "androidx.test.runner.AndroidJUnitRunner"
    }
    buildTypes {
        release {
            minifyEnabled false
            proguardFiles getDefaultProguardFile('proguard-android.txt'), 'proguard-rules.pro'
        }
    }
}
`;

test('computeAndroidVersionCode monotonically increases above BASE_VERSION_CODE', () => {
  const v1 = computeAndroidVersionCode(1);
  const v2 = computeAndroidVersionCode(2);
  const v45 = computeAndroidVersionCode('45');
  assert.equal(v1, BASE_VERSION_CODE + 1);
  assert.equal(v2, BASE_VERSION_CODE + 2);
  assert.ok(v45 > v2 && v2 > v1);
  assert.equal(computeAndroidVersionCode(undefined), BASE_VERSION_CODE + 1);
  assert.equal(computeAndroidVersionCode(5, '2500'), 2500);
});

test('computeAndroidVersionName strips leading v and falls back safely', () => {
  assert.equal(computeAndroidVersionName('v1.2.8', 8), '1.2.8');
  assert.equal(computeAndroidVersionName('2.0.0', 9), '2.0.0');
  assert.equal(computeAndroidVersionName('', 14), '1.0.14');
  assert.equal(computeAndroidVersionName(undefined, undefined), '1.0.1');
});

test('patchAndroidBuildGradle injects persistent v1/v2/v3 signing config cleanly and is idempotent', () => {
  const first = patchAndroidBuildGradle(CAPACITOR_TEMPLATE_GRADLE, {
    runNumber: 12,
    appVersion: 'v1.0.12',
  });

  assert.equal(first.versionCode, 1012);
  assert.equal(first.versionName, '1.0.12');
  assert.match(first.gradleContent, new RegExp(`applicationId "${ANDROID_APP_ID}"`));
  assert.match(first.gradleContent, /versionCode 1012/);
  assert.match(first.gradleContent, /versionName "1\.0\.12"/);
  assert.match(first.gradleContent, /signingConfigs\s*\{[\s\S]*mossadNet\s*\{/);
  assert.match(first.gradleContent, /System\.getenv\("ANDROID_KEYSTORE_FILE"\)/);
  assert.match(first.gradleContent, /enableV1Signing true/);
  assert.match(first.gradleContent, /enableV2Signing true/);
  assert.match(first.gradleContent, /enableV3Signing true/);
  assert.match(first.gradleContent, /debug\s*\{[\s\S]*signingConfig signingConfigs\.mossadNet/);
  assert.match(first.gradleContent, /release\s*\{[\s\S]*signingConfig signingConfigs\.mossadNet[\s\S]*minifyEnabled false/);

  // Re-running must be idempotent without duplicating signingConfigs
  const second = patchAndroidBuildGradle(first.gradleContent, {
    runNumber: 13,
    appVersion: 'v1.0.13',
  });
  assert.equal(second.versionCode, 1013);
  assert.equal(second.versionName, '1.0.13');
  const signingMatches = second.gradleContent.match(/signingConfigs\s*\{/g) || [];
  assert.equal(signingMatches.length, 1);
});

test('Android native plugin and workflow satisfy Play Protect security hygiene checks', async () => {
  const fs = await import('node:fs');
  const path = await import('node:path');
  const root = process.cwd();

  const pluginJava = fs.readFileSync(
    path.join(root, 'scripts', 'android-native', 'MousaadNetworkPlugin.java'),
    'utf8'
  );
  // Must NOT spawn external shell binaries like /system/bin/ping
  assert.doesNotMatch(pluginJava, /ProcessBuilder/);
  assert.doesNotMatch(pluginJava, /\/system\/bin\/ping/);
  // Must delegate to Android system X509TrustManager and default HostnameVerifier for non-LAN hosts
  assert.match(pluginJava, /TrustManagerFactory\.getDefaultAlgorithm\(\)/);
  assert.match(pluginJava, /systemTm\.checkServerTrusted\(chain,\s*authType\)/);
  assert.match(pluginJava, /HttpsURLConnection\.getDefaultHostnameVerifier\(\)\.verify\(hostname,\s*session\)/);
  assert.match(pluginJava, /isPrivateLanIp/);

  const workflowYml = fs.readFileSync(
    path.join(root, '.github', 'workflows', 'build-android-apk.yml'),
    'utf8'
  );
  // Must NOT sign release APK with androiddebugkey alias
  assert.doesNotMatch(workflowYml, /ANDROID_KEY_ALIAS=androiddebugkey/);
  assert.match(workflowYml, /ANDROID_KEY_ALIAS=mossadnet/);
});

test('Android native background service, boot receiver, and WebView keepalive are properly configured', async () => {
  const fs = await import('node:fs');
  const path = await import('node:path');
  const root = process.cwd();

  const bgService = fs.readFileSync(
    path.join(root, 'scripts', 'android-native', 'MossadBackgroundService.java'),
    'utf8'
  );
  assert.match(bgService, /extends Service/);
  assert.match(bgService, /FOREGROUND_SERVICE_TYPE_DATA_SYNC/);
  assert.match(bgService, /PARTIAL_WAKE_LOCK/);
  assert.match(bgService, /return START_STICKY/);

  const bootReceiver = fs.readFileSync(
    path.join(root, 'scripts', 'android-native', 'MossadBootReceiver.java'),
    'utf8'
  );
  assert.match(bootReceiver, /ACTION_BOOT_COMPLETED/);
  assert.match(bootReceiver, /MossadBackgroundService\.isEnabledInPrefs/);

  const mainActivity = fs.readFileSync(
    path.join(root, 'scripts', 'android-native', 'MainActivity.java'),
    'utf8'
  );
  assert.match(mainActivity, /getWebView\(\)\.resumeTimers\(\)/);
  assert.match(mainActivity, /MossadBackgroundService\.isRunning\(\)/);

  const configureScript = fs.readFileSync(
    path.join(root, 'scripts', 'configure-android.mjs'),
    'utf8'
  );
  assert.match(configureScript, /FOREGROUND_SERVICE_DATA_SYNC/);
  assert.match(configureScript, /RECEIVE_BOOT_COMPLETED/);
  assert.match(configureScript, /MossadBackgroundService/);
  assert.match(configureScript, /MossadBootReceiver/);
});


