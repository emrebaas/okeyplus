const http = require('node:http');
const express = require('express');
const cors = require('cors');
const { Server } = require('socket.io');

const db = require('./db');
const { router: authRouter, authMiddleware, verifyTokenString } = require('./auth');
const { RoomManager, KIRAATHANE_TREATS } = require('./rooms');

const PORT = Number(process.env.PORT || 3001);

const app = express();
app.use(cors());
app.use(express.json());

app.get('/health', (_req, res) => {
  res.json({ ok: true, service: 'okey101-server', timestamp: Date.now() });
});

app.use('/api/auth', authRouter);

const server = http.createServer(app);
const io = new Server(server, {
  cors: {
    origin: '*',
    methods: ['GET', 'POST'],
  },
});

const roomManager = new RoomManager(io);

app.get('/api/stats', (_req, res) => {
  res.json({
    onlineCount: roomManager.getOnlineCount(),
    roomsCount: roomManager.rooms.size,
  });
});

app.get('/api/leaderboard', authMiddleware, (_req, res) => {
  res.json({ leaderboard: db.getLeaderboard(50) });
});

app.get('/api/treats', (_req, res) => {
  res.json({ treats: KIRAATHANE_TREATS });
});

app.get('/api/rooms', authMiddleware, (_req, res) => {
  res.json({ rooms: roomManager.listRooms() });
});

app.post('/api/rooms', authMiddleware, (req, res) => {
  try {
    const room = roomManager.createRoom(req.user, req.body || {});
    res.status(201).json({ room: roomManager.serializeRoom(room) });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/auth/transfer', authMiddleware, (req, res) => {
  try {
    const { recipient, amount } = req.body || {};
    const result = db.transferCoins(req.user.id, recipient, amount);
    roomManager.notifyUserBalance(
      result.recipient.id,
      result.recipient.balance,
      `${result.sender.username} size ${result.amount} Jeton gönderdi!`
    );
    res.json({
      user: result.sender,
      message: `${result.recipient.username} oyuncusuna ${result.amount} Jeton gönderildi.`,
    });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// Socket.IO JWT Auth Middleware
io.use((socket, next) => {
  try {
    const token =
      socket.handshake.auth?.token ||
      socket.handshake.headers?.authorization?.replace(/^Bearer\s+/i, '');
    if (!token) {
      return next(new Error('Oturum belirteci eksik.'));
    }
    const payload = verifyTokenString(token);
    const user = db.findUserById(payload.userId);
    if (!user) {
      return next(new Error('Kullanıcı bulunamadı.'));
    }
    socket.user = user;
    next();
  } catch (err) {
    next(new Error('Geçersiz oturum belirteci.'));
  }
});

io.on('connection', (socket) => {
  const userId = socket.user.id;
  roomManager.registerSocket(userId, socket.id);

  socket.emit('rooms:updated', roomManager.listRooms());
  socket.emit('online:count', { onlineCount: roomManager.getOnlineCount() });

  // Re-sync if user is already in an active room
  const activeRoom = roomManager.getRoomForUser(userId);
  if (activeRoom) {
    socket.emit('room:snapshot', roomManager.serializeRoom(activeRoom));
    if (activeRoom.game) {
      socket.emit('game:state', activeRoom.game.getStateForUser(userId));
    }
  }

  socket.on('rooms:list', (ack) => {
    const rooms = roomManager.listRooms();
    if (typeof ack === 'function') ack({ ok: true, rooms });
  });

  socket.on('room:create', (data, ack) => {
    try {
      const freshUser = db.findUserById(userId);
      const room = roomManager.createRoom(freshUser, data || {});
      const joined = roomManager.joinRoom(userId, room.id, data?.password || null, data?.seat ?? null);
      if (typeof ack === 'function') {
        ack({ ok: true, room: roomManager.serializeRoom(joined.room), user: joined.user });
      }
    } catch (err) {
      if (typeof ack === 'function') ack({ ok: false, error: err.message });
    }
  });

  socket.on('room:join', ({ roomId, password, seat } = {}, ack) => {
    try {
      const { room, user } = roomManager.joinRoom(userId, roomId, password, seat);
      if (typeof ack === 'function') {
        ack({
          ok: true,
          room: roomManager.serializeRoom(room),
          user,
          gameState: room.game ? room.game.getStateForUser(userId) : null,
        });
      }
    } catch (err) {
      if (typeof ack === 'function') ack({ ok: false, error: err.message });
    }
  });

  socket.on('room:switch_seat', ({ roomId, seat } = {}, ack) => {
    try {
      const targetRoomId = roomId || roomManager.getRoomForUser(userId)?.id;
      const room = roomManager.switchSeat(userId, targetRoomId, seat);
      if (typeof ack === 'function') ack({ ok: true, room: roomManager.serializeRoom(room) });
    } catch (err) {
      if (typeof ack === 'function') ack({ ok: false, error: err.message });
    }
  });

  socket.on('room:send_treat', ({ targetUserId, treatId } = {}, ack) => {
    try {
      const result = roomManager.sendTreat(userId, targetUserId, treatId);
      if (typeof ack === 'function') ack({ ok: true, user: result.sender, treatEvent: result.treatEvent });
    } catch (err) {
      if (typeof ack === 'function') ack({ ok: false, error: err.message });
    }
  });

  socket.on('room:fill_bots', ({ roomId } = {}, ack) => {
    try {
      roomManager.fillWithBotsAndStart(userId, roomId);
      if (typeof ack === 'function') ack({ ok: true });
    } catch (err) {
      if (typeof ack === 'function') ack({ ok: false, error: err.message });
    }
  });

  socket.on('room:leave', ({ roomId } = {}, ack) => {
    try {
      const targetId = roomId || roomManager.getRoomForUser(userId)?.id;
      const updatedUser = targetId ? roomManager.leaveRoom(userId, targetId) : db.findUserById(userId);
      if (typeof ack === 'function') ack({ ok: true, user: updatedUser });
    } catch (err) {
      if (typeof ack === 'function') ack({ ok: false, error: err.message });
    }
  });

  // --- Okey 101 Game Actions ---
  const withGame = (ack, handler) => {
    const room = roomManager.getRoomForUser(userId);
    if (!room || !room.game) {
      if (typeof ack === 'function') ack({ ok: false, error: 'Aktif bir oyun bulunamadı.' });
      return;
    }
    try {
      const res = handler(room.game);
      if (typeof ack === 'function') ack(res);
    } catch (err) {
      if (typeof ack === 'function') ack({ ok: false, error: err.message });
    }
  };

  socket.on('game:draw_deck', (_data, ack) => {
    withGame(ack, (game) => game.drawFromDeck(userId));
  });

  socket.on('game:take_discard', (_data, ack) => {
    withGame(ack, (game) => game.takeDiscard(userId));
  });

  socket.on('game:return_discard', (_data, ack) => {
    withGame(ack, (game) => game.returnDiscard(userId));
  });

  socket.on('game:open_hand', ({ mode, melds } = {}, ack) => {
    withGame(ack, (game) => game.openHand(userId, mode, melds));
  });

  socket.on('game:add_melds', ({ melds } = {}, ack) => {
    withGame(ack, (game) => game.addMelds(userId, melds));
  });

  socket.on('game:lay_off', ({ meldId, tileIds } = {}, ack) => {
    withGame(ack, (game) => game.layOffTiles(userId, meldId, tileIds));
  });

  socket.on('game:swap_okey', ({ meldId, tileId } = {}, ack) => {
    withGame(ack, (game) => game.swapOkeyFromMeld(userId, meldId, tileId));
  });

  socket.on('game:discard', ({ tileId } = {}, ack) => {
    withGame(ack, (game) => game.discardTile(userId, tileId));
  });

  // --- Text Chat ---
  socket.on('chat:send', ({ text, quick } = {}, ack) => {
    try {
      roomManager.sendChat(userId, text, Boolean(quick));
      if (typeof ack === 'function') ack({ ok: true });
    } catch (err) {
      if (typeof ack === 'function') ack({ ok: false, error: err.message });
    }
  });

  // --- WebRTC Voice Chat Signaling ---
  socket.on('voice:state', (state = {}) => {
    roomManager.updateVoiceState(userId, state);
  });

  socket.on('voice:offer', ({ targetUserId, sdp } = {}) => {
    roomManager.relayVoiceSignal(userId, targetUserId, 'voice:offer', { sdp });
  });

  socket.on('voice:answer', ({ targetUserId, sdp } = {}) => {
    roomManager.relayVoiceSignal(userId, targetUserId, 'voice:answer', { sdp });
  });

  socket.on('voice:ice', ({ targetUserId, candidate } = {}) => {
    roomManager.relayVoiceSignal(userId, targetUserId, 'voice:ice', { candidate });
  });

  socket.on('user:update_avatar', ({ avatar } = {}, ack) => {
    try {
      const updated = db.updateUserAvatar(userId, avatar);
      roomManager.updateSeatAvatar(userId, updated.avatar);
      if (typeof ack === 'function') ack({ ok: true, user: updated });
    } catch (err) {
      if (typeof ack === 'function') ack({ ok: false, error: err.message });
    }
  });

  socket.on('user:transfer', ({ recipient, amount } = {}, ack) => {
    try {
      const result = db.transferCoins(userId, recipient, amount);
      roomManager.notifyUserBalance(
        result.recipient.id,
        result.recipient.balance,
        `${result.sender.username} size ${result.amount} Jeton gönderdi!`
      );
      if (typeof ack === 'function') {
        ack({
          ok: true,
          user: result.sender,
          message: `${result.recipient.username} oyuncusuna ${result.amount} Jeton gönderildi.`,
        });
      }
    } catch (err) {
      if (typeof ack === 'function') ack({ ok: false, error: err.message });
    }
  });

  socket.on('disconnect', () => {
    roomManager.unregisterSocket(userId, socket.id);
  });
});

if (require.main === module) {
  server.listen(PORT, '0.0.0.0', () => {
    console.log(`Okey 101 Sunucusu http://0.0.0.0:${PORT} adresinde çalışıyor.`);
  });
}

module.exports = { app, server, io, roomManager };
