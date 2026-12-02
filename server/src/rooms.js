const { v4: uuidv4 } = require('uuid');
const db = require('./db');
const { Okey101Game } = require('./okey101/gameEngine');

class RoomManager {
  constructor(io) {
    this.io = io;
    this.rooms = new Map();
    this.userRoomMap = new Map(); // userId -> roomId
    this.userSockets = new Map(); // userId -> Set<socketId>
    this._seedDefaultRooms();
  }

  _seedDefaultRooms() {
    const presets = [
      { id: 'room-kahve-500', name: 'Acemi Kahvehane', entryFee: 500, roundsTotal: 1, katlamali: false, permanent: true },
      { id: 'room-usta-1000', name: 'Usta Salonu', entryFee: 1000, roundsTotal: 1, katlamali: true, permanent: true },
      { id: 'room-vip-2500', name: 'VIP Kulüp', entryFee: 2500, roundsTotal: 3, katlamali: true, permanent: true },
      { id: 'room-kral-5000', name: 'Kral Masası', entryFee: 5000, roundsTotal: 3, katlamali: true, permanent: true },
    ];
    for (const p of presets) {
      this.rooms.set(p.id, this._createRoomObject(p));
    }
  }

  _createRoomObject({ id, name, entryFee, roundsTotal = 1, katlamali = false, password = null, hostUserId = null, permanent = false }) {
    return {
      id: id || `room-${uuidv4().slice(0, 8)}`,
      name,
      entryFee: Number(entryFee),
      roundsTotal: Number(roundsTotal),
      katlamali: Boolean(katlamali),
      password: password || null,
      hostUserId,
      permanent,
      status: 'waiting', // 'waiting' | 'playing' | 'finished'
      pot: 0,
      seats: [null, null, null, null], // { userId, username, avatar, isBot, paidFee, connected, micEnabled, speaking }
      chatHistory: [],
      game: null,
      createdAt: Date.now(),
    };
  }

  registerSocket(userId, socketId) {
    if (!this.userSockets.has(userId)) {
      this.userSockets.set(userId, new Set());
    }
    this.userSockets.get(userId).add(socketId);
    this.broadcastOnlineCount();

    const roomId = this.userRoomMap.get(userId);
    if (roomId && this.rooms.has(roomId)) {
      const room = this.rooms.get(roomId);
      const seat = room.seats.find((s) => s && s.userId === userId);
      if (seat) {
        seat.connected = true;
        const sock = this.io.sockets.sockets.get(socketId);
        if (sock) sock.join(room.id);
        this.emitRoomSnapshot(room);
        if (room.game) {
          this.emitGameStateToUser(room, userId);
        }
      }
    }
  }

  unregisterSocket(userId, socketId) {
    const set = this.userSockets.get(userId);
    if (set) {
      set.delete(socketId);
      if (set.size === 0) {
        this.userSockets.delete(userId);
        this.broadcastOnlineCount();
        const roomId = this.userRoomMap.get(userId);
        if (roomId && this.rooms.has(roomId)) {
          const room = this.rooms.get(roomId);
          const seat = room.seats.find((s) => s && s.userId === userId);
          if (seat) {
            seat.connected = false;
            seat.speaking = false;
            this.emitRoomSnapshot(room);
          }
        }
      }
    }
  }

  listRooms() {
    return Array.from(this.rooms.values()).map((r) => ({
      id: r.id,
      name: r.name,
      entryFee: r.entryFee,
      roundsTotal: r.roundsTotal,
      katlamali: r.katlamali,
      hasPassword: Boolean(r.password),
      status: r.status,
      pot: r.pot,
      playerCount: r.seats.filter(Boolean).length,
      maxPlayers: 4,
      players: r.seats.map((s, idx) =>
        s ? { seat: idx, userId: s.userId, username: s.username, avatar: s.avatar, isBot: s.isBot } : null
      ),
    }));
  }

  createRoom(user, { name, entryFee, roundsTotal = 1, katlamali = false, password = null }) {
    if (!name || String(name).trim().length < 2) {
      throw new Error('Oda adı en az 2 karakter olmalıdır.');
    }
    const fee = Number(entryFee);
    if (!Number.isFinite(fee) || fee < 100 || fee > 100000) {
      throw new Error('Giriş ücreti 100 ile 100.000 Jeton arasında olmalıdır.');
    }
    const rounds = Number(roundsTotal) === 3 ? 3 : 1;

    const room = this._createRoomObject({
      name: String(name).trim().slice(0, 32),
      entryFee: Math.floor(fee),
      roundsTotal: rounds,
      katlamali: Boolean(katlamali),
      password: password ? String(password).trim() : null,
      hostUserId: user.id,
      permanent: false,
    });

    this.rooms.set(room.id, room);
    this.broadcastRoomList();
    return room;
  }

  joinRoom(userId, roomId, password = null) {
    const room = this.rooms.get(roomId);
    if (!room) throw new Error('Oda bulunamadı.');

    // If already in this room, just reconnect
    const existingSeat = room.seats.find((s) => s && s.userId === userId);
    if (existingSeat) {
      existingSeat.connected = true;
      this._joinUserSocketsToRoom(userId, room.id);
      this.emitRoomSnapshot(room);
      if (room.game) this.emitGameStateToUser(room, userId);
      return { room, user: db.findUserById(userId) };
    }

    const otherRoomId = this.userRoomMap.get(userId);
    if (otherRoomId && otherRoomId !== roomId) {
      const other = this.rooms.get(otherRoomId);
      if (other && other.status === 'playing') {
        throw new Error('Devam eden başka bir oyununuz var. Önce o masaya dönün veya oyunu bitirin.');
      }
      if (other) {
        this.leaveRoom(userId, otherRoomId);
      }
    }

    if (room.status !== 'waiting') {
      throw new Error('Bu masada oyun zaten başlamış.');
    }

    if (room.password && room.password !== password) {
      throw new Error('Oda şifresi hatalı.');
    }

    const emptyIdx = room.seats.findIndex((s) => s === null);
    if (emptyIdx === -1) {
      throw new Error('Masa dolu (4/4 oyuncu).');
    }

    const updatedUser = db.deductBalance(
      userId,
      room.entryFee,
      'room_entry',
      `${room.name} masa giriş ücreti`
    );

    room.seats[emptyIdx] = {
      seat: emptyIdx,
      userId: updatedUser.id,
      username: updatedUser.username,
      avatar: updatedUser.avatar || `preset:${emptyIdx}`,
      isBot: false,
      paidFee: room.entryFee,
      connected: true,
      micEnabled: false,
      speaking: false,
    };
    if (!room.hostUserId) {
      room.hostUserId = updatedUser.id;
    }
    room.pot += room.entryFee;
    this.userRoomMap.set(userId, room.id);

    this._joinUserSocketsToRoom(userId, room.id);
    this._pushSystemChat(room, `${updatedUser.username} masaya oturdu (${room.entryFee} Altın ödendi).`);
    this.emitRoomSnapshot(room);
    this.broadcastRoomList();

    // Auto-start when 4 real players are seated!
    if (room.seats.every(Boolean)) {
      this._startGame(room);
    }

    return { room, user: updatedUser };
  }

  fillWithBotsAndStart(userId, roomId) {
    const room = this.rooms.get(roomId);
    if (!room) throw new Error('Oda bulunamadı.');
    if (room.status !== 'waiting') throw new Error('Oyun zaten başlamış.');
    const seated = room.seats.find((s) => s && s.userId === userId);
    if (!seated) throw new Error('Bu masada oturmuyorsunuz.');

    const botNames = ['Ahmet Usta (Bot)', 'Zeynep (Bot)', 'Mehmet (Bot)', 'Elif (Bot)'];
    let botIdx = 0;
    for (let i = 0; i < 4; i++) {
      if (!room.seats[i]) {
        room.seats[i] = {
          seat: i,
          userId: `bot-${room.id}-${i}`,
          username: botNames[botIdx++ % botNames.length],
          avatar: `preset:${(i + 4) % 12}`,
          isBot: true,
          paidFee: room.entryFee,
          connected: true,
          micEnabled: false,
          speaking: false,
        };
        room.pot += room.entryFee;
      }
    }

    this._pushSystemChat(room, 'Boş koltuklar bot oyuncularla dolduruldu. Oyun başlıyor!');
    this._startGame(room);
  }

  leaveRoom(userId, roomId) {
    const room = this.rooms.get(roomId);
    if (!room) return null;

    const seatIdx = room.seats.findIndex((s) => s && s.userId === userId);
    if (seatIdx === -1) return null;

    const seatObj = room.seats[seatIdx];
    let updatedUser = db.findUserById(userId);

    if (room.status === 'waiting') {
      // Refund entry fee if game has not started yet
      if (seatObj.paidFee > 0 && !seatObj.isBot) {
        updatedUser = db.creditBalance(
          userId,
          seatObj.paidFee,
          'room_refund',
          `${room.name} masa iadesi`
        );
        room.pot = Math.max(0, room.pot - seatObj.paidFee);
      }
      room.seats[seatIdx] = null;
      this.userRoomMap.delete(userId);
      this._leaveUserSocketsFromRoom(userId, room.id);

      if (room.hostUserId === userId) {
        const nextHuman = room.seats.find((s) => s && !s.isBot);
        room.hostUserId = nextHuman ? nextHuman.userId : null;
      }

      this._pushSystemChat(room, `${seatObj.username} masadan ayrıldı (giriş ücreti iade edildi).`);

      if (!room.permanent && room.seats.every((s) => !s || s.isBot)) {
        this.rooms.delete(room.id);
      } else {
        this.emitRoomSnapshot(room);
      }
      this.broadcastRoomList();
      return updatedUser;
    }

    // If game is finished or playing, remove user map only if finished
    if (room.status === 'finished') {
      room.seats[seatIdx] = null;
      this.userRoomMap.delete(userId);
      this._leaveUserSocketsFromRoom(userId, room.id);
      this.emitRoomSnapshot(room);
      this.broadcastRoomList();
      return updatedUser;
    }

    throw new Error('Oyun devam ederken masadan çıkamazsınız.');
  }

  _startGame(room) {
    room.status = 'playing';
    room.game = new Okey101Game({
      roomId: room.id,
      players: room.seats,
      roundsTotal: room.roundsTotal,
      katlamali: room.katlamali,
      onStateChange: () => {
        this.emitGameStateToRoom(room);
      },
      onSystemChat: (text) => {
        this._pushSystemChat(room, text);
      },
      onMatchEnd: (summary) => {
        this._handleMatchEnd(room, summary);
      },
    });
    this.emitRoomSnapshot(room);
    this.emitGameStateToRoom(room);
    this.broadcastRoomList();
  }

  _handleMatchEnd(room, summary) {
    room.status = 'finished';
    const winnerId = summary.matchWinner.userId;
    const pot = room.pot;

    const updatedBalances = {};
    for (const s of room.seats) {
      if (!s || s.isBot) continue;
      const isWinner = s.userId === winnerId;
      db.recordMatchResult(s.userId, isWinner);
      if (isWinner && pot > 0) {
        const updated = db.creditBalance(s.userId, pot, 'room_win', `${room.name} masa kazancı`);
        updatedBalances[s.userId] = updated.balance;
      } else {
        updatedBalances[s.userId] = db.findUserById(s.userId).balance;
      }
      this.userRoomMap.delete(s.userId);
    }

    this.io.to(room.id).emit('match:ended', {
      roomId: room.id,
      pot,
      summary,
      updatedBalances,
    });

    this.emitRoomSnapshot(room);
    this.broadcastRoomList();

    // Reset room after 10 seconds so permanent lobbies become available again
    setTimeout(() => {
      if (!this.rooms.has(room.id)) return;
      if (room.game) {
        room.game.destroy();
        room.game = null;
      }
      if (room.permanent) {
        room.status = 'waiting';
        room.pot = 0;
        room.seats = [null, null, null, null];
        room.chatHistory = [];
        this.emitRoomSnapshot(room);
        this.broadcastRoomList();
      } else {
        this.rooms.delete(room.id);
        this.broadcastRoomList();
      }
    }, 10000);
  }

  getRoomForUser(userId) {
    const roomId = this.userRoomMap.get(userId);
    if (!roomId) return null;
    return this.rooms.get(roomId) || null;
  }

  sendChat(userId, text, quick = false) {
    const room = this.getRoomForUser(userId);
    if (!room) throw new Error('Bir masada değilsiniz.');
    const seat = room.seats.find((s) => s && s.userId === userId);
    if (!seat) throw new Error('Bu masada oturmuyorsunuz.');

    const clean = String(text || '').trim().slice(0, 240);
    if (!clean) return;

    const msg = {
      id: uuidv4(),
      type: quick ? 'quick' : 'user',
      senderId: userId,
      username: seat.username,
      seat: seat.seat,
      text: clean,
      timestamp: Date.now(),
    };
    room.chatHistory.push(msg);
    if (room.chatHistory.length > 60) room.chatHistory.shift();
    this.io.to(room.id).emit('chat:message', msg);
  }

  updateVoiceState(userId, { micEnabled, speaking }) {
    const room = this.getRoomForUser(userId);
    if (!room) return;
    const seat = room.seats.find((s) => s && s.userId === userId);
    if (!seat) return;

    if (typeof micEnabled === 'boolean') seat.micEnabled = micEnabled;
    if (typeof speaking === 'boolean') seat.speaking = speaking;
    this.io.to(room.id).emit('voice:state', {
      userId,
      seat: seat.seat,
      micEnabled: seat.micEnabled,
      speaking: seat.speaking,
    });
  }

  relayVoiceSignal(fromUserId, targetUserId, eventName, payload) {
    const room = this.getRoomForUser(fromUserId);
    if (!room) return;
    const targetInRoom = room.seats.some((s) => s && s.userId === targetUserId && !s.isBot);
    if (!targetInRoom) return;

    const targetSockets = this.userSockets.get(targetUserId);
    if (!targetSockets) return;

    for (const sockId of targetSockets) {
      this.io.to(sockId).emit(eventName, {
        fromUserId,
        ...payload,
      });
    }
  }

  _pushSystemChat(room, text) {
    const msg = {
      id: uuidv4(),
      type: 'system',
      senderId: 'system',
      username: 'Masa',
      seat: -1,
      text,
      timestamp: Date.now(),
    };
    room.chatHistory.push(msg);
    if (room.chatHistory.length > 60) room.chatHistory.shift();
    this.io.to(room.id).emit('chat:message', msg);
  }

  _joinUserSocketsToRoom(userId, roomId) {
    const sockets = this.userSockets.get(userId);
    if (!sockets) return;
    for (const sid of sockets) {
      const sock = this.io.sockets.sockets.get(sid);
      if (sock) sock.join(roomId);
    }
  }

  _leaveUserSocketsFromRoom(userId, roomId) {
    const sockets = this.userSockets.get(userId);
    if (!sockets) return;
    for (const sid of sockets) {
      const sock = this.io.sockets.sockets.get(sid);
      if (sock) sock.leave(roomId);
    }
  }

  emitRoomSnapshot(room) {
    this.io.to(room.id).emit('room:snapshot', this.serializeRoom(room));
  }

  serializeRoom(room) {
    return {
      id: room.id,
      name: room.name,
      entryFee: room.entryFee,
      roundsTotal: room.roundsTotal,
      katlamali: room.katlamali,
      status: room.status,
      pot: room.pot,
      hostUserId: room.hostUserId,
      seats: room.seats.map((s, idx) =>
        s
          ? {
              seat: idx,
              userId: s.userId,
              username: s.username,
              avatar: s.avatar || `preset:${idx}`,
              isBot: s.isBot,
              connected: s.connected,
              micEnabled: s.micEnabled,
              speaking: s.speaking,
            }
          : null
      ),
      chatHistory: room.chatHistory,
    };
  }

  notifyUserBalance(userId, balance, message = null) {
    const sockets = this.userSockets.get(userId);
    if (!sockets) return;
    for (const sid of sockets) {
      this.io.to(sid).emit('user:balance_updated', { balance, message });
    }
  }

  updateSeatAvatar(userId, avatar) {
    const room = this.getRoomForUser(userId);
    if (!room) return;
    const seat = room.seats.find((s) => s && s.userId === userId);
    if (seat) seat.avatar = avatar;
    if (room.game) {
      const gp = room.game.players.find((p) => p.userId === userId);
      if (gp) gp.avatar = avatar;
      this.emitGameStateToRoom(room);
    }
    this.emitRoomSnapshot(room);
  }

  emitGameStateToRoom(room) {
    if (!room.game) return;
    for (const seat of room.seats) {
      if (!seat || seat.isBot) continue;
      this.emitGameStateToUser(room, seat.userId);
    }
  }

  emitGameStateToUser(room, userId) {
    if (!room.game) return;
    const sockets = this.userSockets.get(userId);
    if (!sockets) return;
    const state = room.game.getStateForUser(userId);
    for (const sid of sockets) {
      this.io.to(sid).emit('game:state', state);
    }
  }

  getOnlineCount() {
    return this.userSockets.size;
  }

  broadcastOnlineCount() {
    this.io.emit('online:count', { onlineCount: this.getOnlineCount() });
  }

  broadcastRoomList() {
    this.io.emit('rooms:updated', this.listRooms());
  }
}

module.exports = { RoomManager };
