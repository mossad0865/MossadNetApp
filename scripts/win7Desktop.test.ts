import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createRequire } from 'node:module';
import { oklchToRgb, transpileCssForChromium108 } from './win7CssCompat.mjs';

const require = createRequire(import.meta.url);
const { node16Fetch } = require('../desktop/fetchPolyfill.cjs');

test('oklchToRgb converts black, white, and Tailwind sky-500 accurately', () => {
  assert.deepEqual(oklchToRgb(0, 0, 0), [0, 0, 0]);
  assert.deepEqual(oklchToRgb(1, 0, 0), [255, 255, 255]);
  // Tailwind v4 sky-500: oklch(68.5% 0.169 237.323) ~= #00a6f4 (0, 166, 244)
  const [r, g, b] = oklchToRgb(0.685, 0.169, 237.323);
  assert.ok(r <= 3, `expected r~0, got ${r}`);
  assert.ok(Math.abs(g - 166) <= 3, `expected g~166, got ${g}`);
  assert.ok(Math.abs(b - 244) <= 3, `expected b~244, got ${b}`);
});

test('transpileCssForChromium108 removes all oklch() tokens including alpha values', () => {
  const sample = `
    :root {
      --color-sky-500: oklch(68.5% .169 237.323);
      --color-slate-950: oklch(12.9% .042 264.695);
      --overlay: oklch(0% 0 0 / 50%);
      --custom: oklch(0.627 0.194 149.214 / 0.25);
    }
  `;
  const res = transpileCssForChromium108(sample);
  assert.equal(res.replacedOklch, 4);
  assert.equal(res.css.includes('oklch('), false);
  assert.match(res.css, /--color-sky-500:\s*rgb\(\d+,\s*\d+,\s*\d+\)/);
  assert.match(res.css, /--overlay:\s*rgba\(0,\s*0,\s*0,\s*0\.5\)/);
  assert.match(res.css, /--custom:\s*rgba\(\d+,\s*\d+,\s*\d+,\s*0\.25\)/);
});

test('node16Fetch supports GET/POST JSON, custom headers, and manual redirects', async () => {
  const server = http.createServer((req, res) => {
    if (req.url === '/redirect') {
      res.writeHead(302, { Location: '/json' });
      res.end();
      return;
    }
    if (req.url === '/echo' && req.method === 'POST') {
      const chunks: Buffer[] = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            header: req.headers['x-test'] || null,
            body: Buffer.concat(chunks).toString('utf8'),
          })
        );
      });
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true }));
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  const base = `http://127.0.0.1:${addr.port}`;

  try {
    const manual = await node16Fetch(`${base}/redirect`, { redirect: 'manual' });
    assert.equal(manual.status, 302);
    assert.equal(manual.headers.get('location'), '/json');

    const followed = await node16Fetch(`${base}/redirect`, { redirect: 'follow' });
    assert.equal(followed.ok, true);
    assert.deepEqual(await followed.json(), { ok: true });

    const posted = await node16Fetch(`${base}/echo`, {
      method: 'POST',
      headers: { 'X-Test': 'mossad-net', 'Content-Type': 'text/plain' },
      body: 'hello-win7',
    });
    assert.equal(posted.ok, true);
    assert.deepEqual(await posted.json(), { header: 'mossad-net', body: 'hello-win7' });
  } finally {
    server.close();
  }
});

test('Windows startupHelper resolves Portable EXE path and writes/removes MossadNet-AutoStart.vbs cleanly', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const {
    DESKTOP_PORT_CANDIDATES,
    resolveStartupExecutablePath,
    getWindowsStartupScriptPath,
    buildWindowsStartupVbs,
    syncWindowsStartupScript,
  } = require('../desktop/startupHelper.cjs');

  assert.equal(DESKTOP_PORT_CANDIDATES[0], 17845);

  // Portable EXE must prefer PORTABLE_EXECUTABLE_FILE over temp process.execPath
  assert.equal(
    resolveStartupExecutablePath(
      { PORTABLE_EXECUTABLE_FILE: 'D:\\Tools\\Mossad-Net-Portable.exe' },
      'C:\\Users\\Admin\\AppData\\Local\\Temp\\nsx123\\Mossad Net.exe'
    ),
    'D:\\Tools\\Mossad-Net-Portable.exe'
  );
  // Installed Setup EXE falls back to process.execPath
  assert.equal(
    resolveStartupExecutablePath({}, 'C:\\Program Files\\Mossad Net\\Mossad Net.exe'),
    'C:\\Program Files\\Mossad Net\\Mossad Net.exe'
  );

  const vbs = buildWindowsStartupVbs('C:\\Program Files\\Mossad Net\\Mossad Net.exe');
  assert.match(vbs, /CreateObject\("WScript\.Shell"\)/);
  assert.match(vbs, /Mossad Net\.exe"" --background", 0, False/);

  const tmpAppData = fs.mkdtempSync(path.join(os.tmpdir(), 'mossad-startup-'));
  try {
    const expectedPath = getWindowsStartupScriptPath(tmpAppData);
    assert.ok(expectedPath.endsWith(path.join('Startup', 'MossadNet-AutoStart.vbs')));

    const created = syncWindowsStartupScript({
      enabled: true,
      appDataDir: tmpAppData,
      exePath: 'C:\\Program Files\\Mossad Net\\Mossad Net.exe',
    });
    assert.equal(created.ok, true);
    assert.equal(fs.existsSync(expectedPath), true);
    assert.match(fs.readFileSync(expectedPath, 'utf8'), /--background/);

    const removed = syncWindowsStartupScript({
      enabled: false,
      appDataDir: tmpAppData,
      exePath: 'C:\\Program Files\\Mossad Net\\Mossad Net.exe',
    });
    assert.equal(removed.ok, true);
    assert.equal(fs.existsSync(expectedPath), false);
  } finally {
    fs.rmSync(tmpAppData, { recursive: true, force: true });
  }
});

