const http = require('node:http');
const express = require('express');
const cors = require('cors');
const { Server } = require('socket.io');

const db = require('./db');
const { router: authRouter, authMiddleware, verifyTokenString } = require('./auth');
const { RoomManager, KIRAATHANE_TREATS, EXPRESSIONS } = require('./rooms');

const PORT = Number(process.env.PORT || 3001);

const app = express();
app.use(cors());
app.use(express.json());

app.get('/health', (_req, res) => {
  res.json({ ok: true, service: 'taydepti51-server', timestamp: Date.now() });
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
  res.json({ treats: KIRAATHANE_TREATS, expressions: EXPRESSIONS });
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
      `${result.sender.username} size ${result.amount} Çip gönderdi!`
    );
    res.json({
      user: result.sender,
      message: `${result.recipient.username} oyuncusuna ${result.amount} Çip gönderildi.`,
    });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// --- Friends & Private Messages ---
app.get('/api/friends', authMiddleware, (req, res) => {
  const data = db.listFriendsAndRequests(req.user.id);
  const enrichedFriends = data.friends.map((f) => {
    const activeRoom = roomManager.getRoomForUser(f.id);
    return {
      ...f,
      online: roomManager.isUserOnline(f.id),
      roomId: activeRoom && activeRoom.status === 'waiting' ? activeRoom.id : null,
      roomStatus: activeRoom ? activeRoom.status : null,
    };
  });
  res.json({
    friends: enrichedFriends,
    incomingRequests: data.incomingRequests,
  });
});

app.post('/api/friends/request', authMiddleware, (req, res) => {
  try {
    const { identifier } = req.body || {};
    const result = db.sendFriendRequest(req.user.id, identifier);
    roomManager.notifyUserEvent(result.target.id, 'friend:request', {
      from: req.user,
      status: result.status,
    });
    res.json({
      status: result.status,
      message:
        result.status === 'accepted'
          ? `${result.target.username} ile arkadaş oldunuz!`
          : `${result.target.username} oyuncusuna arkadaşlık isteği gönderildi.`,
    });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/friends/respond', authMiddleware, (req, res) => {
  try {
    const { requesterId, accept } = req.body || {};
    const result = db.respondFriendRequest(req.user.id, requesterId, accept);
    res.json({
      ...result,
      message: result.accepted ? 'Arkadaşlık isteği kabul edildi.' : 'İstek reddedildi.',
    });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.get('/api/messages', authMiddleware, (req, res) => {
  res.json({ conversations: db.getInboxSummary(req.user.id) });
});

app.get('/api/messages/:peerId', authMiddleware, (req, res) => {
  res.json({ messages: db.getDirectMessages(req.user.id, req.params.peerId) });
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

  socket.on('room:quick_match', (prefs, ack) => {
    try {
      const { room, user } = roomManager.quickJoin(userId, prefs || {});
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

  socket.on('room:expression', ({ emoji, soundKey, label } = {}, ack) => {
    try {
      roomManager.sendExpression(userId, emoji, soundKey, label);
      if (typeof ack === 'function') ack({ ok: true });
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

  // --- 51 Taydepti Game Actions ---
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

  socket.on('game:draw_deck', (_data, ack) => withGame(ack, (g) => g.drawFromDeck(userId)));
  socket.on('game:take_discard', (_data, ack) => withGame(ack, (g) => g.takeDiscard(userId)));
  socket.on('game:return_discard', (_data, ack) => withGame(ack, (g) => g.undoTurnActions(userId)));
  socket.on('game:undo_turn', (_data, ack) => withGame(ack, (g) => g.undoTurnActions(userId)));
  socket.on('game:open_hand', ({ mode, melds } = {}, ack) => withGame(ack, (g) => g.openHand(userId, mode, melds)));
  socket.on('game:add_melds', ({ melds } = {}, ack) => withGame(ack, (g) => g.addMelds(userId, melds)));
  socket.on('game:lay_off', ({ meldId, tileIds } = {}, ack) => withGame(ack, (g) => g.layOffTiles(userId, meldId, tileIds)));
  socket.on('game:auto_lay_off', (_data, ack) => withGame(ack, (g) => g.autoLayOffAll(userId)));
  socket.on('game:swap_okey', ({ meldId, tileId } = {}, ack) => withGame(ack, (g) => g.swapOkeyFromMeld(userId, meldId, tileId)));
  socket.on('game:discard', ({ tileId } = {}, ack) => withGame(ack, (g) => g.discardTile(userId, tileId)));

  // --- Text Chat ---
  socket.on('chat:send', ({ text, quick } = {}, ack) => {
    try {
      roomManager.sendChat(userId, text, Boolean(quick));
      if (typeof ack === 'function') ack({ ok: true });
    } catch (err) {
      if (typeof ack === 'function') ack({ ok: false, error: err.message });
    }
  });

  // --- Direct Messages & Invites ---
  socket.on('dm:send', ({ receiverId, text } = {}, ack) => {
    try {
      const msg = db.sendDirectMessage(userId, receiverId, text, 'dm', null);
      const sender = db.findUserById(userId);
      const payload = { ...msg, senderUsername: sender.username, senderAvatar: sender.avatar };
      roomManager.notifyUserEvent(receiverId, 'dm:received', payload);
      if (typeof ack === 'function') ack({ ok: true, message: payload });
    } catch (err) {
      if (typeof ack === 'function') ack({ ok: false, error: err.message });
    }
  });

  socket.on('dm:invite', ({ receiverId, roomId } = {}, ack) => {
    try {
      const targetRoomId = roomId || roomManager.getRoomForUser(userId)?.id;
      const room = roomManager.rooms.get(targetRoomId);
      if (!room) throw new Error('Davet edilecek aktif bir masa bulunamadı.');
      const sender = db.findUserById(userId);
      const msg = db.sendDirectMessage(
        userId,
        receiverId,
        `${sender.username} seni "${room.name}" masasına davet etti!`,
        'invite',
        room.id
      );
      const payload = { ...msg, senderUsername: sender.username, senderAvatar: sender.avatar, roomName: room.name };
      roomManager.notifyUserEvent(receiverId, 'dm:received', payload);
      if (typeof ack === 'function') ack({ ok: true, message: payload });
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
        `${result.sender.username} size ${result.amount} Çip gönderdi!`
      );
      if (typeof ack === 'function') {
        ack({
          ok: true,
          user: result.sender,
          message: `${result.recipient.username} oyuncusuna ${result.amount} Çip gönderildi.`,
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
    console.log(`51 Taydepti Okey Sunucusu http://0.0.0.0:${PORT} adresinde çalışıyor.`);
  });
}

module.exports = { app, server, io, roomManager };
