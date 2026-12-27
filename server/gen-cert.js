import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getLocalLanIp } from './network.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
export const DEFAULT_CERTS_DIR = path.join(rootDir, 'certs');

const CUSTOM_CERT_PAIRS = [
  ['key.pem', 'cert.pem'],
  ['privkey.pem', 'fullchain.pem'],
  ['privkey.pem', 'cert.pem'],
  ['private.key', 'public.crt'],
  ['private.key', 'certificate.crt'],
  ['private.key', 'cert.pem'],
  ['server.key', 'server.crt'],
  ['server-key.pem', 'server-cert.pem'],
];

export function findCustomCertPair(certsDir = DEFAULT_CERTS_DIR) {
  const envKey = process.env.TLS_KEY_PATH;
  const envCert = process.env.TLS_CERT_PATH;
  if (envKey && envCert && fs.existsSync(envKey) && fs.existsSync(envCert)) {
    return { keyPath: envKey, certPath: envCert, source: 'env' };
  }

  for (const [keyName, certName] of CUSTOM_CERT_PAIRS) {
    const keyPath = path.join(certsDir, keyName);
    const certPath = path.join(certsDir, certName);
    if (fs.existsSync(keyPath) && fs.existsSync(certPath)) {
      return { keyPath, certPath, source: 'custom' };
    }
  }

  const manualKey = path.join(certsDir, 'lan-key.pem');
  const manualCert = path.join(certsDir, 'lan-cert.pem');
  const metaPath = path.join(certsDir, 'lan-meta.json');
  if (fs.existsSync(manualKey) && fs.existsSync(manualCert) && !fs.existsSync(metaPath)) {
    return { keyPath: manualKey, certPath: manualCert, source: 'custom' };
  }

  return null;
}

export function ensureLanCert(lanIp = getLocalLanIp(), options = {}) {
  const certsDir = options.certsDir || DEFAULT_CERTS_DIR;
  fs.mkdirSync(certsDir, { recursive: true });

  if (!options.forceRegenerate) {
    const custom = findCustomCertPair(certsDir);
    if (custom) {
      return { ...custom, lanIp, reused: true, certsDir };
    }
  }

  const keyPath = path.join(certsDir, 'lan-key.pem');
  const pubKeyPath = path.join(certsDir, 'lan-pub.pem');
  const certPath = path.join(certsDir, 'lan-cert.pem');
  const metaPath = path.join(certsDir, 'lan-meta.json');

  if (
    !options.forceRegenerate &&
    fs.existsSync(keyPath) &&
    fs.existsSync(certPath) &&
    fs.existsSync(metaPath)
  ) {
    try {
      const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
      if (meta.lanIp === lanIp) {
        return { keyPath, pubKeyPath, certPath, lanIp, reused: true, source: 'auto', certsDir };
      }
    } catch {
      // Regenerate below
    }
  }

  const sanConfigPath = path.join(certsDir, 'openssl-san.cnf');
  const sanConfig = `[req]
default_bits = 2048
prompt = no
default_md = sha256
distinguished_name = dn
x509_extensions = v3_req

[dn]
CN = AetherDustLAN

[v3_req]
subjectAltName = @alt_names

[alt_names]
DNS.1 = localhost
IP.1 = 127.0.0.1
IP.2 = ${lanIp}
`;

  fs.writeFileSync(sanConfigPath, sanConfig, 'utf8');

  execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-days',
      '365',
      '-keyout',
      keyPath,
      '-out',
      certPath,
      '-config',
      sanConfigPath,
    ],
    { stdio: 'pipe' },
  );

  try {
    execFileSync('openssl', ['pkey', '-in', keyPath, '-pubout', '-out', pubKeyPath], {
      stdio: 'pipe',
    });
  } catch {
    // Optional convenience output
  }

  fs.writeFileSync(
    metaPath,
    JSON.stringify({ lanIp, generatedAt: new Date().toISOString() }, null, 2),
  );
  return { keyPath, pubKeyPath, certPath, lanIp, reused: false, source: 'auto', certsDir };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const force = process.argv.includes('--force');
    const res = ensureLanCert(getLocalLanIp(), { forceRegenerate: force });
    console.log(`TLS certificate ready (${res.source}) for localhost and ${res.lanIp}:`);
    console.log(`  Private Key : ${res.keyPath}`);
    if (res.pubKeyPath && fs.existsSync(res.pubKeyPath)) {
      console.log(`  Public Key  : ${res.pubKeyPath}`);
    }
    console.log(`  Certificate : ${res.certPath}`);
  } catch (err) {
    console.error('Failed to generate self-signed certificate via openssl:', err.message);
    process.exit(1);
  }
}
