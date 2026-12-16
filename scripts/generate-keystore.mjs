import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * Generates a private RSA-4096 PKCS12 release keystore locally (never committed to git)
 * and prints the 4 GitHub Repository Secrets needed for private CI signing.
 */
const outPath = path.join(process.cwd(), 'mossad-net-private-release.p12');
const alias = 'mossadnet';
const password = crypto.randomBytes(18).toString('base64url');
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mossad-ks-'));

try {
  const keyPem = path.join(tmpDir, 'key.pem');
  const certPem = path.join(tmpDir, 'cert.pem');

  execFileSync('openssl', [
    'req', '-x509', '-newkey', 'rsa:4096', '-sha256', '-days', '9125', '-nodes',
    '-keyout', keyPem,
    '-out', certPem,
    '-subj', '/CN=Mossad Net/OU=WISP Mobile/O=Mossad Net/L=Cairo/C=EG',
  ], { stdio: 'inherit' });

  execFileSync('openssl', [
    'pkcs12', '-export',
    '-in', certPem,
    '-inkey', keyPem,
    '-name', alias,
    '-certpbe', 'AES-256-CBC',
    '-keypbe', 'AES-256-CBC',
    '-macalg', 'sha256',
    '-out', outPath,
    '-passout', `pass:${password}`,
  ], { stdio: 'inherit' });

  const sha256 = execFileSync('openssl', [
    'x509', '-in', certPem, '-noout', '-fingerprint', '-sha256',
  ], { encoding: 'utf8' }).trim();

  const base64 = fs.readFileSync(outPath).toString('base64');

  console.log('\n==============================================================');
  console.log('Generated private release keystore:', outPath);
  console.log(sha256);
  console.log('==============================================================');
  console.log('Add these 4 secrets in GitHub -> Settings -> Secrets -> Actions:');
  console.log(`ANDROID_KEY_ALIAS=${alias}`);
  console.log(`ANDROID_KEYSTORE_PASSWORD=${password}`);
  console.log(`ANDROID_KEY_PASSWORD=${password}`);
  console.log(`ANDROID_KEYSTORE_BASE64=${base64}`);
  console.log('==============================================================\n');
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
