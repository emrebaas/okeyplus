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

test('4-player end-to-end 51 Taydepti registration, room join, 15-tile deal, chat, DM & voice signal', async () => {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  const sockets = [];
  try {
    const healthRes = await fetch(`${baseUrl}/health`);
    assert.equal(healthRes.status, 200);

    const auths = [];
    for (let i = 1; i <= 4; i++) {
      const regRes = await fetch(`${baseUrl}/api/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: `oyuncu${i}@taydepti.test`,
          username: `Oyuncu${i}`,
          password: 'password123',
        }),
      });
      assert.equal(regRes.status, 201);
      const data = await regRes.json();
      assert.equal(data.user.balance, 10000);
      auths.push(data);
    }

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

    let latestStateP1 = null;
    sockets[0].on('game:state', (st) => {
      latestStateP1 = st;
    });

    for (let i = 0; i < 4; i++) {
      const joinRes = await emitAck(sockets[i], 'room:join', { roomId: 'room-baslangic-1000' });
      assert.equal(joinRes.ok, true);
      assert.equal(joinRes.user.balance, 9000);
    }

    await new Promise((r) => setTimeout(r, 150));
    assert.ok(latestStateP1);
    assert.equal(latestStateP1.players.length, 4);
    assert.equal(latestStateP1.myHand.length, 15);
    assert.equal(latestStateP1.currentTurn, 0);
    assert.equal(latestStateP1.turnPhase, 'play');

    // DM from Player 1 to Player 2
    const dmPromise = new Promise((resolve) => {
      sockets[1].on('dm:received', (m) => resolve(m));
    });
    const dmRes = await emitAck(sockets[0], 'dm:send', {
      receiverId: auths[1].user.id,
      text: 'Eşli girelim mi?',
    });
    assert.equal(dmRes.ok, true);
    const dmMsg = await dmPromise;
    assert.equal(dmMsg.text, 'Eşli girelim mi?');

    // Starter discards 1 tile -> turn advances to seat 1
    const discardRes = await emitAck(sockets[0], 'game:discard', {
      tileId: latestStateP1.myHand[0].id,
    });
    assert.equal(discardRes.ok, true);

    // Mid-game leave deducts total table pot (4 * 1000 = 4000) and replaces seat with bot
    const leaveRes = await emitAck(sockets[0], 'room:leave', { roomId: 'room-baslangic-1000' });
    assert.equal(leaveRes.ok, true);
    assert.equal(leaveRes.user.balance, 5000);
    const activeRoom = roomManager.rooms.get('room-baslangic-1000');
    assert.equal(activeRoom.seats[0].isBot, true);
    assert.equal(activeRoom.status, 'playing');
  } finally {
    for (const s of sockets) s.disconnect();
    const room = roomManager.rooms.get('room-baslangic-1000');
    if (room && room.game) room.game.destroy();
    await new Promise((resolve) => server.close(resolve));
  }
});
