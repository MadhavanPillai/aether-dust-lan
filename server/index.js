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

/**
 * Creates the Aether Dust LAN server.
 *
 * Modes:
 * - `dual` (DEFAULT): Runs BOTH an HTTP server (default port 3000) for Smart TV browsers
 *   (zero self-signed certificate errors!) AND an HTTPS server (default port 3443) for
 *   Phone cameras (required by iOS Safari & Android Chrome for getUserMedia).
 *   Both servers share the exact same SignalingHub so HTTP TV and HTTPS Phone connect
 *   directly over LAN WebRTC UDP DataChannels.
 * - `http` (`--http`): Plain HTTP server only.
 * - `https` (`--https-only`): HTTPS server only.
 */
export function createAppServer(options = {}) {
  const port = Number(options.port ?? process.env.PORT ?? 3000);
  const httpsPort = Number(options.httpsPort ?? process.env.HTTPS_PORT ?? 3443);

  let mode = options.mode;
  if (!mode) {
    if (options.https === false) mode = 'http';
    else if (options.https === true && options.dual === false) mode = 'https';
    else mode = 'dual';
  }

  const lanIp = options.lanIp || getLocalLanIp();
  const defaultRoom = normalizeRoomCode(options.room) || generateRoomCode(4);
  const protocol = mode === 'https' ? 'https' : 'http';
  const signaling = new SignalingHub();

  const buildUrls = () => {
    const tvOrigin =
      mode === 'https' ? `https://${lanIp}:${port}` : `http://${lanIp}:${port}`;
    const phoneOrigin =
      mode === 'dual'
        ? `https://${lanIp}:${httpsPort}`
        : mode === 'https'
          ? `https://${lanIp}:${port}`
          : `http://${lanIp}:${port}`;
    const localOrigin =
      mode === 'https' ? `https://localhost:${port}` : `http://localhost:${port}`;

    return {
      launcher: `${tvOrigin}/?room=${defaultRoom}`,
      laptop: `${localOrigin}/laptop?room=${defaultRoom}`,
      laptopLan: `${tvOrigin}/laptop?room=${defaultRoom}`,
      tv: `${tvOrigin}/tv?room=${defaultRoom}`,
      phone: `${phoneOrigin}/phone?room=${defaultRoom}`,
      phoneHttp: `http://${lanIp}:${port}/phone?room=${defaultRoom}`,
    };
  };

  const requestHandler = async (req, res) => {
    const reqProto = req.socket?.encrypted ? 'https' : 'http';
    const hostHeader = req.headers.host || `${lanIp}:${port}`;
    let parsedUrl;
    try {
      parsedUrl = new URL(req.url || '/', `${reqProto}://${hostHeader}`);
    } catch {
      res.writeHead(400);
      res.end('Bad Request');
      return;
    }

    const pathname = decodeURIComponent(parsedUrl.pathname);

    // In dual mode, enforce HTTPS for /phone (camera requires secure context)
    // and HTTP for /tv (avoids Smart TV self-signed certificate errors).
    if (mode === 'dual') {
      const hostNameOnly = (parsedUrl.hostname || lanIp).replace(/^\[|\]$/g, '');
      const search = parsedUrl.search || '';
      if (reqProto === 'http' && /^\/phone\/?$/.test(pathname)) {
        res.writeHead(302, {
          Location: `https://${hostNameOnly}:${httpsPort}/phone${search}`,
        });
        res.end();
        return;
      }
      if (reqProto === 'https' && /^\/tv\/?$/.test(pathname)) {
        res.writeHead(302, {
          Location: `http://${hostNameOnly}:${port}/tv${search}`,
        });
        res.end();
        return;
      }
    }

    if (pathname === '/api/info') {
      const body = JSON.stringify({
        mode,
        lanIp,
        port,
        httpsPort: mode === 'dual' ? httpsPort : mode === 'https' ? port : null,
        protocol,
        defaultRoom,
        urls: buildUrls(),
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
      const urls = buildUrls();
      const targetText = parsedUrl.searchParams.get('text') || urls.phone;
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

  let server = null;
  let httpsServer = null;
  let wss = null;
  let wssHttps = null;
  let certInfo = null;

  if (mode === 'dual') {
    server = http.createServer(requestHandler);
    wss = new WebSocketServer({ server, path: '/ws' });
    signaling.attach(wss);

    certInfo = ensureLanCert(lanIp, { certsDir: options.certsDir });
    httpsServer = https.createServer(
      {
        key: fs.readFileSync(certInfo.keyPath),
        cert: fs.readFileSync(certInfo.certPath),
      },
      requestHandler,
    );
    wssHttps = new WebSocketServer({ server: httpsServer, path: '/ws' });
    signaling.attach(wssHttps);
  } else if (mode === 'https') {
    certInfo = ensureLanCert(lanIp, { certsDir: options.certsDir });
    server = https.createServer(
      {
        key: fs.readFileSync(certInfo.keyPath),
        cert: fs.readFileSync(certInfo.certPath),
      },
      requestHandler,
    );
    wss = new WebSocketServer({ server, path: '/ws' });
    signaling.attach(wss);
  } else {
    server = http.createServer(requestHandler);
    wss = new WebSocketServer({ server, path: '/ws' });
    signaling.attach(wss);
  }

  return {
    mode,
    server,
    httpsServer,
    wss,
    wssHttps,
    signaling,
    port,
    httpsPort: mode === 'dual' ? httpsPort : null,
    lanIp,
    defaultRoom,
    protocol,
    certInfo,
    buildUrls,
  };
}

function parseCliArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--https-only') {
      opts.mode = 'https';
    } else if (arg === '--https' || arg === '--dual') {
      opts.mode = 'dual';
    } else if (arg === '--http' || arg === '--no-https') {
      opts.mode = 'http';
    } else if (arg === '--port' && argv[i + 1]) {
      opts.port = Number(argv[++i]);
    } else if (arg === '--https-port' && argv[i + 1]) {
      opts.httpsPort = Number(argv[++i]);
    } else if (arg === '--room' && argv[i + 1]) {
      opts.room = argv[++i];
    }
  }
  return opts;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const cli = parseCliArgs(process.argv.slice(2));
  const app = createAppServer(cli);

  const onAllListening = async () => {
    const urls = app.buildUrls();

    console.log('\n╔════════════════════════════════════════════════════════════╗');
    console.log('║               ✨ AETHER DUST LAN SERVER ✨                 ║');
    console.log('╚════════════════════════════════════════════════════════════╝');
    if (app.mode === 'dual') {
      console.log(`  Mode      : DUAL (HTTP :${app.port} for TV + HTTPS :${app.httpsPort} for Phone)`);
    } else {
      console.log(`  Mode      : ${app.mode.toUpperCase()} (:${app.port})`);
    }
    console.log(`  LAN IP    : ${app.lanIp}`);
    console.log(`  Room Code : ${app.defaultRoom}`);
    console.log(`  TV Screen : ${urls.tv}   <-- No certificate error!`);
    console.log(`  Phone Cam : ${urls.phone}`);
    console.log(`  Laptop    : ${urls.laptop}\n`);

    try {
      const qrAscii = await QRCode.toString(urls.phone, { type: 'terminal', small: true });
      console.log('  Scan with your Phone to launch the Hand Controller:\n');
      console.log(qrAscii);
    } catch {
      // Ignore terminal QR failure
    }
  };

  if (app.mode === 'dual' && app.httpsServer) {
    Promise.all([
      new Promise((resolve) => app.server.listen(app.port, '0.0.0.0', resolve)),
      new Promise((resolve) => app.httpsServer.listen(app.httpsPort, '0.0.0.0', resolve)),
    ]).then(onAllListening);
  } else {
    app.server.listen(app.port, '0.0.0.0', onAllListening);
  }
}
