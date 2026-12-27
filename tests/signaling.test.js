import assert from 'node:assert/strict';
import test from 'node:test';
import WebSocket from 'ws';
import { createAppServer } from '../server/index.js';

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

test('HTTP API, QR endpoint, and WebSocket room signaling relay work end-to-end', async () => {
  const app = createAppServer({ port: 0, https: false, room: 'DUST', lanIp: '127.0.0.1' });

  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const { port } = app.server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const infoRes = await fetch(`${baseUrl}/api/info`);
    assert.equal(infoRes.status, 200);
    const info = await infoRes.json();
    assert.equal(info.defaultRoom, 'DUST');
    assert.ok(info.urls.tv.includes('/tv?room=DUST'));
    assert.ok(info.urls.phone.includes('/phone?room=DUST'));

    const qrRes = await fetch(`${baseUrl}/api/qr?text=${encodeURIComponent(info.urls.phone)}`);
    assert.equal(qrRes.status, 200);
    const svg = await qrRes.text();
    assert.ok(svg.includes('<svg'));

    const tvWs = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    await new Promise((resolve) => tvWs.once('open', resolve));
    const tvWelcomeP = waitForMessage(tvWs);
    tvWs.send(JSON.stringify({ type: 'join', room: 'DUST', role: 'tv' }));
    const tvWelcome = await tvWelcomeP;
    assert.equal(tvWelcome.type, 'welcome');
    assert.equal(tvWelcome.role, 'tv');

    const phoneWs = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    await new Promise((resolve) => phoneWs.once('open', resolve));
    const tvPeerJoinedP = waitForMessage(tvWs);
    const phoneWelcomeP = waitForMessage(phoneWs);
    phoneWs.send(JSON.stringify({ type: 'join', room: 'DUST', role: 'phone' }));

    const [phoneWelcome, tvPeerJoined] = await Promise.all([phoneWelcomeP, tvPeerJoinedP]);
    assert.equal(phoneWelcome.peers.length, 1);
    assert.equal(tvPeerJoined.type, 'peer-joined');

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
    await new Promise((resolve) => app.server.close(resolve));
  }
});

test('Dual HTTP+HTTPS mode bridges HTTP TV and HTTPS Phone in the same room', async () => {
  const app = createAppServer({
    mode: 'dual',
    port: 0,
    httpsPort: 0,
    room: 'DUAL',
    lanIp: '127.0.0.1',
  });

  await Promise.all([
    new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve)),
    new Promise((resolve) => app.httpsServer.listen(0, '127.0.0.1', resolve)),
  ]);

  const httpPort = app.server.address().port;
  const httpsPort = app.httpsServer.address().port;

  try {
    // /phone on HTTP should auto-redirect to HTTPS; /tv on HTTP serves 200 directly
    const phoneHttpRes = await fetch(`http://127.0.0.1:${httpPort}/phone?room=DUAL`, {
      redirect: 'manual',
    });
    assert.equal(phoneHttpRes.status, 302);
    assert.ok(phoneHttpRes.headers.get('location')?.startsWith('https://'));

    const tvHttpRes = await fetch(`http://127.0.0.1:${httpPort}/tv?room=DUAL`, {
      redirect: 'manual',
    });
    assert.equal(tvHttpRes.status, 200);

    const tvWs = new WebSocket(`ws://127.0.0.1:${httpPort}/ws`);
    await new Promise((resolve) => tvWs.once('open', resolve));
    const tvWelcomeP = waitForMessage(tvWs);
    tvWs.send(JSON.stringify({ type: 'join', room: 'DUAL', role: 'tv' }));
    const tvWelcome = await tvWelcomeP;

    const phoneWs = new WebSocket(`wss://127.0.0.1:${httpsPort}/ws`, {
      rejectUnauthorized: false,
    });
    await new Promise((resolve) => phoneWs.once('open', resolve));
    const tvPeerJoinedP = waitForMessage(tvWs);
    const phoneWelcomeP = waitForMessage(phoneWs);
    phoneWs.send(JSON.stringify({ type: 'join', room: 'DUAL', role: 'phone' }));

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
