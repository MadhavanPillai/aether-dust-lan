import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import QRCode from 'qrcode';
import { WebSocketServer } from 'ws';
import { ensureLanCert } from './gen-cert.js';
import { generateRoomCode, getLocalLanIp, normalizeRoomCode } from './network.js';
import { SignalingHub } from './signaling.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const publicDir = path.join(rootDir, 'public');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
};

export function createAppServer(options = {}) {
  const port = Number(options.port ?? process.env.PORT ?? 3000);
  const cliNoHttps = process.argv.includes('--http') || process.argv.includes('--no-https');
  const useHttps = Boolean(options.https ?? !cliNoHttps);
  const lanIp = options.lanIp || getLocalLanIp();
  const defaultRoom = normalizeRoomCode(options.room) || generateRoomCode(4);
  const protocol = useHttps ? 'https' : 'http';
  const signaling = new SignalingHub();

  const requestHandler = async (req, res) => {
    const hostHeader = req.headers.host || `${lanIp}:${port}`;
    let parsedUrl;
    try {
      parsedUrl = new URL(req.url || '/', `${protocol}://${hostHeader}`);
    } catch {
      res.writeHead(400);
      res.end('Bad Request');
      return;
    }

    const pathname = decodeURIComponent(parsedUrl.pathname);

    if (pathname === '/api/info') {
      const origin = `${protocol}://${lanIp}:${port}`;
      const localOrigin = `${protocol}://localhost:${port}`;
      const body = JSON.stringify({
        lanIp,
        port,
        protocol,
        defaultRoom,
        urls: {
          launcher: `${origin}/?room=${defaultRoom}`,
          laptop: `${localOrigin}/laptop?room=${defaultRoom}`,
          laptopLan: `${origin}/laptop?room=${defaultRoom}`,
          tv: `${origin}/tv?room=${defaultRoom}`,
          phone: `${origin}/phone?room=${defaultRoom}`,
        },
        rooms: signaling.getRoomSummary(),
      });
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      res.end(body);
      return;
    }

    if (pathname === '/api/qr') {
      const targetText =
        parsedUrl.searchParams.get('text') ||
        `${protocol}://${lanIp}:${port}/phone?room=${defaultRoom}`;
      try {
        const svg = await QRCode.toString(targetText, {
          type: 'svg',
          margin: 1,
          width: 220,
          color: { dark: '#0b1020', light: '#ffffff' },
        });
        res.writeHead(200, {
          'Content-Type': 'image/svg+xml; charset=utf-8',
          'Cache-Control': 'no-store',
        });
        res.end(svg);
      } catch (err) {
        res.writeHead(500);
        res.end(`QR error: ${err.message}`);
      }
      return;
    }

    if (pathname === '/favicon.ico') {
      res.writeHead(200, {
        'Content-Type': 'image/svg+xml; charset=utf-8',
        'Cache-Control': 'public, max-age=86400',
      });
      res.end(
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="8" fill="#0b1024"/><path d="M16 4l2.8 9.2L28 16l-9.2 2.8L16 28l-2.8-9.2L4 16l9.2-2.8z" fill="#f8d07a"/></svg>',
      );
      return;
    }

    // Clean route aliases for /tv, /phone, /laptop
    let relPath = pathname;
    if (relPath === '/' || relPath === '') {
      relPath = '/index.html';
    } else if (/^\/(tv|phone|laptop)\/?$/.test(relPath)) {
      relPath = `${relPath.replace(/\/$/, '')}/index.html`;
    }

    const resolvedPath = path.resolve(publicDir, `.${relPath}`);
    if (!resolvedPath.startsWith(publicDir)) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Forbidden');
      return;
    }

    fs.stat(resolvedPath, (err, stat) => {
      if (err || !stat.isFile()) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Not Found');
        return;
      }

      const ext = path.extname(resolvedPath).toLowerCase();
      const contentType = MIME_TYPES[ext] || 'application/octet-stream';
      res.writeHead(200, {
        'Content-Type': contentType,
        'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=60',
      });
      fs.createReadStream(resolvedPath).pipe(res);
    });
  };

  let server;
  let certInfo = null;
  if (useHttps) {
    certInfo = ensureLanCert(lanIp, { certsDir: options.certsDir });
    server = https.createServer(
      {
        key: fs.readFileSync(certInfo.keyPath),
        cert: fs.readFileSync(certInfo.certPath),
      },
      requestHandler,
    );
  } else {
    server = http.createServer(requestHandler);
  }

  const wss = new WebSocketServer({ server, path: '/ws' });
  signaling.attach(wss);

  return { server, wss, signaling, port, lanIp, defaultRoom, protocol, certInfo };
}

function parseCliArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--https') opts.https = true;
    else if (arg === '--http' || arg === '--no-https') opts.https = false;
    else if (arg === '--port' && argv[i + 1]) {
      opts.port = Number(argv[++i]);
    } else if (arg === '--room' && argv[i + 1]) {
      opts.room = argv[++i];
    }
  }
  return opts;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const cli = parseCliArgs(process.argv.slice(2));
  const app = createAppServer(cli);

  app.server.listen(app.port, '0.0.0.0', async () => {
    const origin = `${app.protocol}://${app.lanIp}:${app.port}`;
    const tvUrl = `${origin}/tv?room=${app.defaultRoom}`;
    const phoneUrl = `${origin}/phone?room=${app.defaultRoom}`;
    const laptopUrl = `${app.protocol}://localhost:${app.port}/laptop?room=${app.defaultRoom}`;

    console.log('\n╔════════════════════════════════════════════════════════════╗');
    console.log('║               ✨ AETHER DUST LAN SERVER ✨                 ║');
    console.log('╚════════════════════════════════════════════════════════════╝');
    console.log(`  Mode      : ${app.protocol.toUpperCase()} (${app.certInfo ? app.certInfo.source + ' cert' : 'plain HTTP'})`);
    console.log(`  LAN IP    : ${app.lanIp}`);
    console.log(`  Room Code : ${app.defaultRoom}`);
    console.log(`  TV Screen : ${tvUrl}`);
    console.log(`  Phone Cam : ${phoneUrl}`);
    console.log(`  Laptop    : ${laptopUrl}\n`);

    try {
      const qrAscii = await QRCode.toString(phoneUrl, { type: 'terminal', small: true });
      console.log('  Scan with your Phone to launch the Hand Controller:\n');
      console.log(qrAscii);
    } catch {
      // Ignore terminal QR failure
    }
  });
}
