import fs from 'node:fs';
import path from 'node:path';
import { build as esbuild } from 'esbuild';
import { transpileCssForChromium108 } from './win7CssCompat.mjs';

const rootDir = process.cwd();
const distDir = path.join(rootDir, 'dist');
const desktopDir = path.join(rootDir, 'desktop');
const desktopBuildDir = path.join(desktopDir, 'build');
const desktopWwwDir = path.join(desktopBuildDir, 'www');
const desktopBackendOut = path.join(desktopBuildDir, 'backend.cjs');
const desktopPkgPath = path.join(desktopDir, 'package.json');

if (!fs.existsSync(distDir)) {
  console.error('dist/ folder not found. Run "npm run build" before preparing desktop build.');
  process.exit(1);
}

// 1. Clean & copy Vite web build into desktop/build/www
fs.rmSync(desktopBuildDir, { recursive: true, force: true });
fs.mkdirSync(desktopWwwDir, { recursive: true });
fs.cpSync(distDir, desktopWwwDir, { recursive: true, force: true });

// 2. Transpile Tailwind v4 oklch() colors in CSS for Chromium 108 (Electron 22 on Windows 7)
const assetsDir = path.join(desktopWwwDir, 'assets');
let totalOklchConverted = 0;
if (fs.existsSync(assetsDir)) {
  for (const fileName of fs.readdirSync(assetsDir)) {
    if (!fileName.endsWith('.css')) continue;
    const cssPath = path.join(assetsDir, fileName);
    const rawCss = fs.readFileSync(cssPath, 'utf8');
    const result = transpileCssForChromium108(rawCss);
    fs.writeFileSync(cssPath, result.css, 'utf8');
    totalOklchConverted += result.replacedOklch;
    if (result.css.includes('oklch(')) {
      console.error(`ERROR: Unconverted oklch() token remains in ${fileName}`);
      process.exit(1);
    }
  }
}
console.log(`Transpiled ${totalOklchConverted} oklch() CSS tokens for Windows 7 Chromium 108 compatibility.`);

// 3. Bundle Express + MikroTik/UserManager/Scanner backend to Node 16 CommonJS
await esbuild({
  entryPoints: [path.join(desktopDir, 'backend-entry.ts')],
  outfile: desktopBackendOut,
  bundle: true,
  platform: 'node',
  target: 'node16',
  format: 'cjs',
  external: ['vite'],
  define: {
    'process.env.MOSSAD_DESKTOP_EMBED': '"1"',
    'process.env.NODE_ENV': '"production"',
  },
  logLevel: 'info',
});
console.log('Bundled desktop backend:', desktopBackendOut);

// 4. Sync Windows package version from APP_VERSION (must be valid X.Y.Z semver for NSIS)
const rawVer = (process.env.APP_VERSION || '').trim().replace(/^v/i, '');
if (/^\d+\.\d+\.\d+$/.test(rawVer) && fs.existsSync(desktopPkgPath)) {
  const pkg = JSON.parse(fs.readFileSync(desktopPkgPath, 'utf8'));
  pkg.version = rawVer;
  fs.writeFileSync(desktopPkgPath, `${JSON.stringify(pkg, null, 2)}\n`, 'utf8');
  console.log(`Synced desktop/package.json version to ${rawVer}`);
}
