const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { io: Client } = require('socket.io-client');

process.env.DB_PATH = path.join(__dirname, '..', 'data', 'test_integration.db');
if (fs.existsSync(process.env.DB_PATH)) {
  fs.unlinkSync(process.env.DB_PATH);
}

const { server, roomManager } = require('../src/index');

function emitAck(socket, event, data = {}) {
  return new Promise((resolve) => {
    socket.emit(event, data, (res) => resolve(res));
  });
}

test('4-player end-to-end online registration, room entry fee, game start, chat & voice signal', async () => {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  const sockets = [];
  try {
    // Health check
    const healthRes = await fetch(`${baseUrl}/health`);
    assert.equal(healthRes.status, 200);
    const health = await healthRes.json();
    assert.equal(health.ok, true);

    // 4 players register with email
    const auths = [];
    for (let i = 1; i <= 4; i++) {
      const regRes = await fetch(`${baseUrl}/api/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: `oyuncu${i}@okey101.test`,
          username: `Oyuncu${i}`,
          password: 'password123',
        }),
      });
      assert.equal(regRes.status, 201);
      const data = await regRes.json();
      assert.equal(data.user.balance, 10000);
      auths.push(data);
    }

    // Connect all 4 over Socket.IO
    for (const a of auths) {
      const sock = Client(baseUrl, {
        transports: ['websocket'],
        auth: { token: a.token },
      });
      await new Promise((resolve, reject) => {
        sock.on('connect', resolve);
        sock.on('connect_error', reject);
      });
      sockets.push(sock);
    }

    // All 4 join room-kahve-500 (entryFee: 500)
    let latestStateP1 = null;
    sockets[0].on('game:state', (st) => {
      latestStateP1 = st;
    });

    for (let i = 0; i < 4; i++) {
      const joinRes = await emitAck(sockets[i], 'room:join', { roomId: 'room-kahve-500' });
      assert.equal(joinRes.ok, true);
      assert.equal(joinRes.user.balance, 9500);
    }

    // Wait briefly for game:state broadcast
    await new Promise((r) => setTimeout(r, 150));
    assert.ok(latestStateP1);
    assert.equal(latestStateP1.players.length, 4);
    assert.equal(latestStateP1.myHand.length, 22);
    assert.equal(latestStateP1.currentTurn, 0);
    assert.equal(latestStateP1.turnPhase, 'play');

    // Player 1 sends text chat and Player 2 receives it
    const chatReceived = new Promise((resolve) => {
      sockets[1].on('chat:message', (msg) => {
        if (msg.type === 'user') resolve(msg);
      });
    });
    const chatAck = await emitAck(sockets[0], 'chat:send', { text: 'Herkese iyi oyunlar!' });
    assert.equal(chatAck.ok, true);
    const msg = await chatReceived;
    assert.equal(msg.text, 'Herkese iyi oyunlar!');
    assert.equal(msg.username, 'Oyuncu1');

    // WebRTC voice offer relay from Player 1 -> Player 2
    const voiceOfferReceived = new Promise((resolve) => {
      sockets[1].on('voice:offer', (payload) => resolve(payload));
    });
    sockets[0].emit('voice:offer', {
      targetUserId: auths[1].user.id,
      sdp: { type: 'offer', sdp: 'v=0-dummy-sdp' },
    });
    const offerPayload = await voiceOfferReceived;
    assert.equal(offerPayload.fromUserId, auths[0].user.id);
    assert.equal(offerPayload.sdp.type, 'offer');

    // Starter (Player 1) discards 1 tile -> turn advances to seat 1
    const discardRes = await emitAck(sockets[0], 'game:discard', {
      tileId: latestStateP1.myHand[0].id,
    });
    assert.equal(discardRes.ok, true);
  } finally {
    for (const s of sockets) s.disconnect();
    const room = roomManager.rooms.get('room-kahve-500');
    if (room && room.game) room.game.destroy();
    await new Promise((resolve) => server.close(resolve));
  }
});
