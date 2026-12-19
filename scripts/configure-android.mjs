import fs from 'node:fs';
import path from 'node:path';
import { patchAndroidBuildGradle } from './androidSigning.mjs';

const rootDir = process.cwd();
const androidDir = path.join(rootDir, 'android');
const manifestPath = path.join(androidDir, 'app', 'src', 'main', 'AndroidManifest.xml');
const stringsPath = path.join(androidDir, 'app', 'src', 'main', 'res', 'values', 'strings.xml');
const resDir = path.join(androidDir, 'app', 'src', 'main', 'res');
const gradlePath = path.join(androidDir, 'app', 'build.gradle');

if (!fs.existsSync(androidDir)) {
  console.error('Android project folder not found. Run "npx cap add android" first.');
  process.exit(1);
}

// 1. Patch AndroidManifest.xml with network + in-app APK install permissions and cleartext LAN support
if (fs.existsSync(manifestPath)) {
  let manifest = fs.readFileSync(manifestPath, 'utf8');
  const requiredPerms = [
    'android.permission.INTERNET',
    'android.permission.ACCESS_NETWORK_STATE',
    'android.permission.ACCESS_WIFI_STATE',
    'android.permission.REQUEST_INSTALL_PACKAGES',
    'android.permission.FOREGROUND_SERVICE',
    'android.permission.FOREGROUND_SERVICE_DATA_SYNC',
    'android.permission.WAKE_LOCK',
    'android.permission.POST_NOTIFICATIONS',
    'android.permission.RECEIVE_BOOT_COMPLETED',
    'android.permission.REQUEST_IGNORE_BATTERY_OPTIMIZATIONS',
  ];
  for (const perm of requiredPerms) {
    if (!manifest.includes(perm)) {
      manifest = manifest.replace(
        '</manifest>',
        `    <uses-permission android:name="${perm}" />\n</manifest>`
      );
    }
  }
  if (!manifest.includes('android:networkSecurityConfig')) {
    manifest = manifest.replace(
      '<application',
      '<application\n        android:networkSecurityConfig="@xml/network_security_config"'
    );
  }
  if (manifest.includes('android:allowBackup="true"')) {
    manifest = manifest.replace('android:allowBackup="true"', 'android:allowBackup="false"');
  } else if (!manifest.includes('android:allowBackup=')) {
    manifest = manifest.replace(
      '<application',
      '<application\n        android:allowBackup="false"'
    );
  }
  if (!manifest.includes('MossadBackgroundService')) {
    const bgComponents = `
        <service
            android:name=".MossadBackgroundService"
            android:enabled="true"
            android:exported="false"
            android:foregroundServiceType="dataSync" />
        <receiver
            android:name=".MossadBootReceiver"
            android:enabled="true"
            android:exported="true">
            <intent-filter>
                <action android:name="android.intent.action.BOOT_COMPLETED" />
                <action android:name="android.intent.action.MY_PACKAGE_REPLACED" />
            </intent-filter>
        </receiver>
    </application>`;
    manifest = manifest.replace('</application>', bgComponents);
  }
  fs.writeFileSync(manifestPath, manifest, 'utf8');
  console.log('Patched AndroidManifest.xml (network security, background service, boot receiver, REQUEST_INSTALL_PACKAGES)');
}

// 1b. Write res/xml/network_security_config.xml (strict HTTPS for cloud/GitHub, LAN HTTP permitted for local routers)
const xmlDir = path.join(resDir, 'xml');
fs.mkdirSync(xmlDir, { recursive: true });
const networkSecurityXml = path.join(xmlDir, 'network_security_config.xml');
const networkSecurityContent = `<?xml version="1.0" encoding="utf-8"?>
<network-security-config>
    <base-config cleartextTrafficPermitted="true">
        <trust-anchors>
            <certificates src="system" />
        </trust-anchors>
    </base-config>
    <domain-config cleartextTrafficPermitted="false">
        <domain includeSubdomains="true">github.com</domain>
        <domain includeSubdomains="true">githubusercontent.com</domain>
        <domain includeSubdomains="true">googleapis.com</domain>
        <domain includeSubdomains="true">firebaseio.com</domain>
        <domain includeSubdomains="true">firebaseapp.com</domain>
        <domain includeSubdomains="true">google.com</domain>
        <trust-anchors>
            <certificates src="system" />
        </trust-anchors>
    </domain-config>
</network-security-config>
`;
fs.writeFileSync(networkSecurityXml, networkSecurityContent, 'utf8');
console.log('Configured res/xml/network_security_config.xml');

// 1c. Ensure FileProvider file_paths.xml exposes cache/updates/ for in-app APK self-update
const filePathsXml = path.join(xmlDir, 'file_paths.xml');
if (fs.existsSync(filePathsXml)) {
  let xml = fs.readFileSync(filePathsXml, 'utf8');
  if (!xml.includes('name="updates"')) {
    xml = xml.replace(
      '</paths>',
      '    <cache-path name="updates" path="updates/" />\n</paths>'
    );
    fs.writeFileSync(filePathsXml, xml, 'utf8');
    console.log('Added updates cache-path to res/xml/file_paths.xml');
  }
} else {
  const defaultXml = `<?xml version="1.0" encoding="utf-8"?>
<paths xmlns:android="http://schemas.android.com/apk/res/android">
    <external-path name="my_images" path="." />
    <cache-path name="updates" path="updates/" />
</paths>
`;
  fs.writeFileSync(filePathsXml, defaultXml, 'utf8');
  console.log('Created res/xml/file_paths.xml with updates cache-path');
}

// 2. Ensure Android app display name is Mossad Net
if (fs.existsSync(stringsPath)) {
  let stringsXml = fs.readFileSync(stringsPath, 'utf8');
  stringsXml = stringsXml
    .replace(/<string name="app_name">[^<]*<\/string>/, '<string name="app_name">Mossad Net</string>')
    .replace(/<string name="title_activity_main">[^<]*<\/string>/, '<string name="title_activity_main">Mossad Net</string>');
  fs.writeFileSync(stringsPath, stringsXml, 'utf8');
  console.log('Updated strings.xml app name to Mossad Net');
}

// 3. Copy generated app PNG icon into Android launcher mipmap directories
const icon512 = path.join(rootDir, 'public', 'pwa-512x512.png');
const icon192 = path.join(rootDir, 'public', 'pwa-192x192.png');
const mipmapTargets = [
  { dir: 'mipmap-mdpi', src: icon192 },
  { dir: 'mipmap-hdpi', src: icon192 },
  { dir: 'mipmap-xhdpi', src: icon192 },
  { dir: 'mipmap-xxhdpi', src: icon512 },
  { dir: 'mipmap-xxxhdpi', src: icon512 },
];
for (const t of mipmapTargets) {
  const targetDir = path.join(resDir, t.dir);
  if (fs.existsSync(targetDir) && fs.existsSync(t.src)) {
    fs.copyFileSync(t.src, path.join(targetDir, 'ic_launcher.png'));
    fs.copyFileSync(t.src, path.join(targetDir, 'ic_launcher_round.png'));
    fs.copyFileSync(t.src, path.join(targetDir, 'ic_launcher_foreground.png'));
  }
}
console.log('Applied Mossad Net launcher icons');

// 4. Configure persistent signing (v1/v2/v3) & monotonic versionCode / versionName
if (fs.existsSync(gradlePath)) {
  const gradleRaw = fs.readFileSync(gradlePath, 'utf8');
  const patched = patchAndroidBuildGradle(gradleRaw, {
    runNumber: process.env.GITHUB_RUN_NUMBER,
    versionCode: process.env.ANDROID_VERSION_CODE,
    appVersion: process.env.APP_VERSION,
  });
  fs.writeFileSync(gradlePath, patched.gradleContent, 'utf8');
  console.log(
    `Configured Mossad Net Android signing & versionName=${patched.versionName}, versionCode=${patched.versionCode}`
  );
}

// 5. Install native Android networking plugin & background sync service
const nativeSrcDir = path.join(rootDir, 'scripts', 'android-native');
const javaPkgDir = path.join(androidDir, 'app', 'src', 'main', 'java', 'com', 'mousaad', 'networkapp');
if (fs.existsSync(nativeSrcDir)) {
  fs.mkdirSync(javaPkgDir, { recursive: true });
  for (const fileName of [
    'MousaadNetworkPlugin.java',
    'MainActivity.java',
    'MossadBackgroundService.java',
    'MossadBootReceiver.java',
  ]) {
    const src = path.join(nativeSrcDir, fileName);
    if (fs.existsSync(src)) {
      fs.copyFileSync(src, path.join(javaPkgDir, fileName));
    }
  }
  console.log('Installed native Android networking, background service, and boot receiver Java classes');
}

