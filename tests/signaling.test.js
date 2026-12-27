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

test('HTTPS server serves both TV and Phone over HTTPS and relays WebSocket signaling', async () => {
  const app = createAppServer({ port: 0, https: true, room: 'DUST', lanIp: '127.0.0.1' });

  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const { port } = app.server.address();

  try {
    const urls = app.buildUrls();
    assert.ok(urls.tv.startsWith('https://'), 'TV URL must use HTTPS');
    assert.ok(urls.phone.startsWith('https://'), 'Phone URL must use HTTPS');

    const tvWs = new WebSocket(`wss://127.0.0.1:${port}/ws`, { rejectUnauthorized: false });
    await new Promise((resolve) => tvWs.once('open', resolve));
    const tvWelcomeP = waitForMessage(tvWs);
    tvWs.send(JSON.stringify({ type: 'join', room: 'DUST', role: 'tv' }));
    const tvWelcome = await tvWelcomeP;
    assert.equal(tvWelcome.type, 'welcome');
    assert.equal(tvWelcome.role, 'tv');

    const phoneWs = new WebSocket(`wss://127.0.0.1:${port}/ws`, { rejectUnauthorized: false });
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

test('HTTP fallback API and QR endpoint work cleanly', async () => {
  const app = createAppServer({ port: 0, https: false, room: 'TEST', lanIp: '127.0.0.1' });

  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const { port } = app.server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const infoRes = await fetch(`${baseUrl}/api/info`);
    assert.equal(infoRes.status, 200);
    const info = await infoRes.json();
    assert.equal(info.defaultRoom, 'TEST');

    const qrRes = await fetch(`${baseUrl}/api/qr?text=${encodeURIComponent(info.urls.phone)}`);
    assert.equal(qrRes.status, 200);
    const svg = await qrRes.text();
    assert.ok(svg.includes('<svg'));
  } finally {
    await new Promise((resolve) => app.wss.close(resolve));
    await new Promise((resolve) => app.server.close(resolve));
  }
});
