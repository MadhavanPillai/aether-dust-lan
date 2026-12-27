import assert from 'node:assert/strict';
import test from 'node:test';
import WebSocket from 'ws';
import { DEFAULT_ROOM, createAppServer } from '../server/index.js';

function waitForMessage(ws) {
  return new Promise((resolve, reject) => {
    const onMsg = (raw) => {
      ws.off('error', onErr);
      resolve(JSON.parse(raw.toString()));
    };
    const onErr = (err) => {
      ws.off('message', onMsg);
      reject(err);
    };
    ws.once('message', onMsg);
    ws.once('error', onErr);
  });
}

test('Default server fixes room to ZTDR, serves TV on HTTP & Phone on HTTPS, and bridges both', async () => {
  const app = createAppServer({ port: 0, httpsPort: 0, lanIp: '127.0.0.1' });
  assert.equal(DEFAULT_ROOM, 'ZTDR');
  assert.equal(app.defaultRoom, 'ZTDR');
  assert.equal(app.mode, 'dual');

  await Promise.all([
    new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve)),
    new Promise((resolve) => app.httpsServer.listen(0, '127.0.0.1', resolve)),
  ]);

  const httpPort = app.server.address().port;
  const httpsPort = app.httpsServer.address().port;

  try {
    const urls = app.buildUrls();
    assert.ok(urls.tv.startsWith('http://') && urls.tv.endsWith('/tv'), 'TV URL uses HTTP without required room param');
    assert.ok(urls.phone.startsWith('https://') && urls.phone.endsWith('/phone'), 'Phone URL uses HTTPS without required room param');

    const tvRes = await fetch(`http://127.0.0.1:${httpPort}/tv`);
    assert.equal(tvRes.status, 200);

    const phoneRedirectRes = await fetch(`http://127.0.0.1:${httpPort}/phone`, {
      redirect: 'manual',
    });
    assert.equal(phoneRedirectRes.status, 302);
    assert.ok(phoneRedirectRes.headers.get('location')?.startsWith('https://'));

    const tvWs = new WebSocket(`ws://127.0.0.1:${httpPort}/ws`);
    await new Promise((resolve) => tvWs.once('open', resolve));
    const tvWelcomeP = waitForMessage(tvWs);
    tvWs.send(JSON.stringify({ type: 'join', room: 'ZTDR', role: 'tv' }));
    const tvWelcome = await tvWelcomeP;
    assert.equal(tvWelcome.room, 'ZTDR');

    const phoneWs = new WebSocket(`wss://127.0.0.1:${httpsPort}/ws`, {
      rejectUnauthorized: false,
    });
    await new Promise((resolve) => phoneWs.once('open', resolve));
    const tvPeerJoinedP = waitForMessage(tvWs);
    const phoneWelcomeP = waitForMessage(phoneWs);
    phoneWs.send(JSON.stringify({ type: 'join', room: 'ZTDR', role: 'phone' }));

    const [phoneWelcome, tvPeerJoined] = await Promise.all([phoneWelcomeP, tvPeerJoinedP]);
    assert.equal(phoneWelcome.peers.length, 1);
    assert.equal(tvPeerJoined.peer.role, 'phone');

    const signalReceivedP = waitForMessage(tvWs);
    phoneWs.send(
      JSON.stringify({
        type: 'signal',
        to: tvWelcome.peerId,
        data: { kind: 'sdp', description: { type: 'offer', sdp: 'v=0' } },
      }),
    );
    const relayed = await signalReceivedP;
    assert.equal(relayed.type, 'signal');
    assert.equal(relayed.from, phoneWelcome.peerId);

    tvWs.close();
    phoneWs.close();
  } finally {
    await new Promise((resolve) => app.wss.close(resolve));
    await new Promise((resolve) => app.wssHttps.close(resolve));
    await new Promise((resolve) => app.server.close(resolve));
    await new Promise((resolve) => app.httpsServer.close(resolve));
  }
});

test('HTTP API and QR endpoint report fixed default room ZTDR', async () => {
  const app = createAppServer({ port: 0, https: false, lanIp: '127.0.0.1' });

  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const { port } = app.server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const infoRes = await fetch(`${baseUrl}/api/info`);
    assert.equal(infoRes.status, 200);
    const info = await infoRes.json();
    assert.equal(info.defaultRoom, 'ZTDR');

    const qrRes = await fetch(`${baseUrl}/api/qr?text=${encodeURIComponent(info.urls.phone)}`);
    assert.equal(qrRes.status, 200);
    const svg = await qrRes.text();
    assert.ok(svg.includes('<svg'));
  } finally {
    await new Promise((resolve) => app.wss.close(resolve));
    await new Promise((resolve) => app.server.close(resolve));
  }
});
