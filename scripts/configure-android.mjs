import fs from 'node:fs';
import path from 'node:path';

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

// 1. Patch AndroidManifest.xml with network permissions and cleartext LAN support
if (fs.existsSync(manifestPath)) {
  let manifest = fs.readFileSync(manifestPath, 'utf8');
  const requiredPerms = [
    'android.permission.INTERNET',
    'android.permission.ACCESS_NETWORK_STATE',
    'android.permission.ACCESS_WIFI_STATE',
  ];
  for (const perm of requiredPerms) {
    if (!manifest.includes(perm)) {
      manifest = manifest.replace(
        '</manifest>',
        `    <uses-permission android:name="${perm}" />\n</manifest>`
      );
    }
  }
  if (!manifest.includes('android:usesCleartextTraffic')) {
    manifest = manifest.replace(
      '<application',
      '<application\n        android:usesCleartextTraffic="true"'
    );
  }
  fs.writeFileSync(manifestPath, manifest, 'utf8');
  console.log('Patched AndroidManifest.xml');
}

// 2. Ensure Android app display name is Mousaad Network App
if (fs.existsSync(stringsPath)) {
  let stringsXml = fs.readFileSync(stringsPath, 'utf8');
  stringsXml = stringsXml
    .replace(/<string name="app_name">[^<]*<\/string>/, '<string name="app_name">Mousaad Network App</string>')
    .replace(/<string name="title_activity_main">[^<]*<\/string>/, '<string name="title_activity_main">Mousaad Network App</string>');
  fs.writeFileSync(stringsPath, stringsXml, 'utf8');
  console.log('Updated strings.xml app name');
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
console.log('Applied Mousaad Network App launcher icons');

// 4. Optional release version bump from GITHUB_RUN_NUMBER / APP_VERSION
if (fs.existsSync(gradlePath)) {
  const runNum = Number(process.env.GITHUB_RUN_NUMBER || '1');
  const appVer = process.env.APP_VERSION || `1.0.${Number.isFinite(runNum) ? runNum : 1}`;
  let gradle = fs.readFileSync(gradlePath, 'utf8');
  gradle = gradle
    .replace(/versionCode\s+\d+/, `versionCode ${Number.isFinite(runNum) ? runNum : 1}`)
    .replace(/versionName\s+"[^"]+"/, `versionName "${appVer}"`);
  fs.writeFileSync(gradlePath, gradle, 'utf8');
  console.log(`Set Android versionName=${appVer}, versionCode=${runNum}`);
}

// 5. Install native Android networking plugin (direct MikroTik TCP API, HTTP, LAN scanner)
const nativeSrcDir = path.join(rootDir, 'scripts', 'android-native');
const javaPkgDir = path.join(androidDir, 'app', 'src', 'main', 'java', 'com', 'mousaad', 'networkapp');
if (fs.existsSync(nativeSrcDir)) {
  fs.mkdirSync(javaPkgDir, { recursive: true });
  for (const fileName of ['MousaadNetworkPlugin.java', 'MainActivity.java']) {
    const src = path.join(nativeSrcDir, fileName);
    if (fs.existsSync(src)) {
      fs.copyFileSync(src, path.join(javaPkgDir, fileName));
    }
  }
  console.log('Installed native MousaadNetworkPlugin.java and MainActivity.java');
}

