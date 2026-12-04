const { v4: uuidv4 } = require('uuid');
const db = require('./db');
const { Okey101Game } = require('./okey101/gameEngine');

const KIRAATHANE_TREATS = [
  { id: 'tea', name: 'Tavşan Kanı Çay', emoji: '☕', price: 25, category: 'İçecekler' },
  { id: 'oralet', name: 'Oralet', emoji: '🧃', price: 40, category: 'İçecekler' },
  { id: 'coffee', name: 'Türk Kahvesi', emoji: '🫖', price: 50, category: 'İçecekler' },
  { id: 'toast', name: 'Kaşarlı Tost', emoji: '🥪', price: 100, category: 'İçecekler' },
  { id: 'kunefe', name: 'Sıcak Künefe', emoji: '🍮', price: 250, category: 'İçecekler' },
  { id: 'rose', name: 'Gül', emoji: '🌹', price: 150, category: 'Hediyeler' },
  { id: 'heart', name: 'Kalp', emoji: '❤️', price: 200, category: 'Hediyeler' },
  { id: 'chocolate', name: 'Çikolata', emoji: '🍫', price: 300, category: 'Hediyeler' },
  { id: 'bear', name: 'Pelüş Ayı', emoji: '🧸', price: 500, category: 'Hediyeler' },
];

const EXPRESSIONS = ['😂', '🤣', '👏', '🔥', '😎', '❤️', '😭', '🤔', '👑', '🥊', '🥁', '🎺', '☕', '🎉'];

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
      { id: 'room-baslangic-1000', name: 'Başlangıç Masası', entryFee: 1000, roundsTotal: 1, gameType: 'tek', yardimli: true, katlamali: false, permanent: true },
      { id: 'room-usak-esli-1500', name: 'Uşak Eşli (Cik)', entryFee: 1500, roundsTotal: 5, gameType: 'esli', yardimli: true, katlamali: false, permanent: true },
      { id: 'room-usta-tek-2500', name: 'Taydepti Rekabet', entryFee: 2500, roundsTotal: 3, gameType: 'tek', yardimli: false, katlamali: true, permanent: true },
      { id: 'room-efsaneler-5000', name: 'Efsaneler Eşli', entryFee: 5000, roundsTotal: 5, gameType: 'esli', yardimli: true, katlamali: true, permanent: true },
    ];
    for (const p of presets) {
      this.rooms.set(p.id, this._createRoomObject(p));
    }
  }

  _createRoomObject({
    id,
    name,
    entryFee,
    roundsTotal = 1,
    gameType = 'tek',
    yardimli = true,
    katlamali = false,
    password = null,
    hostUserId = null,
    permanent = false,
  }) {
    return {
      id: id || `room-${uuidv4().slice(0, 8)}`,
      name,
      entryFee: Number(entryFee),
      roundsTotal: Number(roundsTotal),
      gameType: gameType === 'esli' ? 'esli' : 'tek',
      yardimli: Boolean(yardimli),
      katlamali: Boolean(katlamali),
      password: password || null,
      hostUserId,
      permanent,
      status: 'waiting', // 'waiting' | 'playing' | 'finished'
      pot: 0,
      seats: [null, null, null, null],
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

  isUserOnline(userId) {
    return this.userSockets.has(userId) && this.userSockets.get(userId).size > 0;
  }

  listRooms() {
    return Array.from(this.rooms.values()).map((r) => ({
      id: r.id,
      name: r.name,
      entryFee: r.entryFee,
      roundsTotal: r.roundsTotal,
      gameType: r.gameType,
      yardimli: r.yardimli,
      katlamali: r.katlamali,
      hasPassword: Boolean(r.password),
      status: r.status,
      pot: r.pot,
      playerCount: r.seats.filter(Boolean).length,
      maxPlayers: 4,
      players: r.seats.map((s, idx) =>
        s
          ? {
              seat: idx,
              userId: s.userId,
              username: s.username,
              avatar: s.avatar,
              frame: s.frame || 'classic',
              level: s.level || 1,
              isBot: s.isBot,
            }
          : null
      ),
    }));
  }

  createRoom(user, { name, entryFee, roundsTotal = 1, gameType = 'tek', yardimli = true, katlamali = false, password = null }) {
    if (!name || String(name).trim().length < 2) {
      throw new Error('Oda adı en az 2 karakter olmalıdır.');
    }
    const fee = Number(entryFee);
    if (!Number.isFinite(fee) || fee < 100 || fee > 100000) {
      throw new Error('Giriş ücreti 100 ile 100.000 çip arasında olmalıdır.');
    }
    const rounds = [1, 2, 3, 5, 9].includes(Number(roundsTotal)) ? Number(roundsTotal) : 1;

    const room = this._createRoomObject({
      name: String(name).trim().slice(0, 32),
      entryFee: Math.floor(fee),
      roundsTotal: rounds,
      gameType: gameType === 'esli' ? 'esli' : 'tek',
      yardimli: yardimli !== false,
      katlamali: Boolean(katlamali),
      password: password ? String(password).trim() : null,
      hostUserId: user.id,
      permanent: false,
    });

    this.rooms.set(room.id, room);
    this.broadcastRoomList();
    return room;
  }

  quickJoin(userId, prefs = {}) {
    const user = db.findUserById(userId);
    if (!user) throw new Error('Kullanıcı bulunamadı.');

    const candidates = Array.from(this.rooms.values()).filter((r) => {
      if (r.status !== 'waiting' || r.hasPassword) return false;
      if (r.seats.filter(Boolean).length >= 4) return false;
      if (user.balance < r.entryFee) return false;
      if (prefs.gameType && prefs.gameType !== 'any' && r.gameType !== prefs.gameType) return false;
      if (prefs.roundsTotal && prefs.roundsTotal !== 'any' && r.roundsTotal !== Number(prefs.roundsTotal)) return false;
      if (typeof prefs.yardimli === 'boolean' && r.yardimli !== prefs.yardimli) return false;
      if (typeof prefs.katlamali === 'boolean' && r.katlamali !== prefs.katlamali) return false;
      return true;
    });

    // Prefer rooms with the most players already waiting
    candidates.sort((a, b) => b.seats.filter(Boolean).length - a.seats.filter(Boolean).length);
    if (candidates.length > 0) {
      return this.joinRoom(userId, candidates[0].id);
    }

    const rounds = prefs.roundsTotal && prefs.roundsTotal !== 'any' ? Number(prefs.roundsTotal) : 1;
    const fee = Math.min(1000, user.balance);
    if (fee < 100) {
      throw new Error('Hızlı maç için en az 100 çip gerekiyor. Günlük ödülü toplayın!');
    }
    const created = this.createRoom(user, {
      name: `${user.username} Masası`,
      entryFee: fee >= 500 ? 500 : 100,
      roundsTotal: rounds,
      gameType: prefs.gameType && prefs.gameType !== 'any' ? prefs.gameType : 'tek',
      yardimli: typeof prefs.yardimli === 'boolean' ? prefs.yardimli : true,
      katlamali: typeof prefs.katlamali === 'boolean' ? prefs.katlamali : false,
    });
    return this.joinRoom(userId, created.id);
  }

  joinRoom(userId, roomId, password = null, preferredSeat = null) {
    const room = this.rooms.get(roomId);
    if (!room) throw new Error('Oda bulunamadı.');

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

    let targetIdx = -1;
    if (preferredSeat !== null && preferredSeat !== undefined) {
      const pSeat = Number(preferredSeat);
      if (Number.isInteger(pSeat) && pSeat >= 0 && pSeat < 4 && room.seats[pSeat] === null) {
        targetIdx = pSeat;
      }
    }
    if (targetIdx === -1) {
      targetIdx = room.seats.findIndex((s) => s === null);
    }
    if (targetIdx === -1) {
      throw new Error('Masa dolu (4/4 oyuncu).');
    }

    const updatedUser = db.deductBalance(
      userId,
      room.entryFee,
      'room_entry',
      `${room.name} masa giriş ücreti`
    );

    room.seats[targetIdx] = {
      seat: targetIdx,
      userId: updatedUser.id,
      username: updatedUser.username,
      avatar: updatedUser.avatar || `preset:${targetIdx}`,
      frame: updatedUser.equippedFrame || 'classic',
      level: updatedUser.level || 1,
      balance: updatedUser.balance,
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
    this._pushSystemChat(room, `${updatedUser.username} masaya oturdu (${room.entryFee} Çip).`);
    this.emitRoomSnapshot(room);
    this.broadcastRoomList();

    if (room.seats.every(Boolean)) {
      this._startGame(room);
    }

    return { room, user: updatedUser };
  }

  switchSeat(userId, roomId, targetSeat) {
    const room = this.rooms.get(roomId);
    if (!room) throw new Error('Oda bulunamadı.');
    if (room.status !== 'waiting') throw new Error('Oyun başladıktan sonra koltuk değiştirilemez.');

    const tSeat = Number(targetSeat);
    if (!Number.isInteger(tSeat) || tSeat < 0 || tSeat > 3) {
      throw new Error('Geçersiz koltuk seçimi.');
    }
    if (room.seats[tSeat] !== null) {
      throw new Error('Bu koltuk zaten dolu.');
    }

    const currentIdx = room.seats.findIndex((s) => s && s.userId === userId);
    if (currentIdx === -1) throw new Error('Bu masada oturmuyorsunuz.');

    const seatObj = room.seats[currentIdx];
    room.seats[currentIdx] = null;
    seatObj.seat = tSeat;
    room.seats[tSeat] = seatObj;

    this._pushSystemChat(room, `${seatObj.username} ${tSeat + 1}. koltuğa geçti.`);
    this.emitRoomSnapshot(room);
    this.broadcastRoomList();
    return room;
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
          frame: 'classic',
          level: 1 + (i % 3),
          balance: 15000 + i * 5000,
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

    if (room.status === 'finished') {
      room.seats[seatIdx] = null;
      this.userRoomMap.delete(userId);
      this._leaveUserSocketsFromRoom(userId, room.id);
      this.emitRoomSnapshot(room);
      this.broadcastRoomList();
      return updatedUser;
    }

    // Oyun devam ederken ayrılma: masadaki toplam havuz (pot) kadar ceza kesilir
    const penaltyTarget = Math.max(0, room.pot || 0);
    let deducted = 0;
    if (!seatObj.isBot) {
      const res = db.deductBalanceUpTo(
        userId,
        penaltyTarget,
        'leave_penalty',
        `${room.name} oyun içi ayrılma cezası`
      );
      updatedUser = res.user;
      deducted = res.deducted;
    }

    this.userRoomMap.delete(userId);
    this._leaveUserSocketsFromRoom(userId, room.id);

    const remainingHumans = room.seats.filter((s, idx) => idx !== seatIdx && s && !s.isBot);
    if (remainingHumans.length === 0) {
      if (room.game) {
        room.game.destroy();
        room.game = null;
      }
      if (room.permanent) {
        room.status = 'waiting';
        room.pot = 0;
        room.seats = [null, null, null, null];
        room.hostUserId = null;
        room.chatHistory = [];
        this.emitRoomSnapshot(room);
      } else {
        this.rooms.delete(room.id);
      }
      this.broadcastRoomList();
      return updatedUser;
    }

    room.seats[seatIdx] = {
      ...seatObj,
      userId: `bot-${room.id}-${seatIdx}`,
      username: seatObj.username.includes('(Bot)') ? seatObj.username : `${seatObj.username} (Bot)`,
      isBot: true,
      connected: true,
      micEnabled: false,
      speaking: false,
    };
    if (room.hostUserId === userId) {
      room.hostUserId = remainingHumans[0].userId;
    }
    if (room.game) {
      room.game.replacePlayerWithBot(userId);
    }
    this._pushSystemChat(
      room,
      `${seatObj.username} oyundan ayrıldı (-${deducted} Çip ceza). Yerine bot devam ediyor.`
    );
    this.emitRoomSnapshot(room);
    if (room.game) {
      this.emitGameStateToRoom(room);
    }
    this.broadcastRoomList();
    return updatedUser;
  }

  _startGame(room) {
    room.status = 'playing';
    room.game = new Okey101Game({
      roomId: room.id,
      players: room.seats,
      roundsTotal: room.roundsTotal,
      katlamali: room.katlamali,
      yardimli: room.yardimli,
      gameType: room.gameType,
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
    const winningSeats = summary.matchWinner?.winningSeats || [summary.matchWinner?.seat];
    const pot = room.pot;
    const isOkeyFinish = summary.finishReason === 'okey_finish';
    const perWinnerShare = winningSeats.length > 0 ? Math.floor(pot / winningSeats.length) : pot;

    const updatedBalances = {};
    const updatedUsers = {};
    for (const s of room.seats) {
      if (!s || s.isBot) continue;
      const isWinner = winningSeats.includes(s.seat);
      const xpEarned = isWinner ? (isOkeyFinish ? 160 : 120) : 35;
      let latestUser = db.recordMatchResult(s.userId, isWinner, xpEarned);
      if (isWinner && perWinnerShare > 0) {
        latestUser = db.creditBalance(s.userId, perWinnerShare, 'room_win', `${room.name} masa kazancı`);
      }
      updatedBalances[s.userId] = latestUser.balance;
      updatedUsers[s.userId] = latestUser;
      this.userRoomMap.delete(s.userId);
    }

    this.io.to(room.id).emit('match:ended', {
      roomId: room.id,
      pot,
      summary,
      updatedBalances,
      updatedUsers,
    });

    this.emitRoomSnapshot(room);
    this.broadcastRoomList();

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

  sendExpression(userId, emoji, soundKey = null, label = null) {
    const room = this.getRoomForUser(userId);
    if (!room) throw new Error('Bir masada değilsiniz.');
    const seat = room.seats.find((s) => s && s.userId === userId);
    if (!seat) throw new Error('Bu masada oturmuyorsunuz.');
    const clean = EXPRESSIONS.includes(emoji) ? emoji : EXPRESSIONS[0];
    this.io.to(room.id).emit('room:expression', {
      id: uuidv4(),
      senderId: userId,
      username: seat.username,
      seat: seat.seat,
      emoji: clean,
      soundKey: soundKey ? String(soundKey).slice(0, 40) : null,
      label: label ? String(label).slice(0, 60) : null,
      timestamp: Date.now(),
    });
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

  sendTreat(fromUserId, targetUserId, treatId) {
    const room = this.getRoomForUser(fromUserId);
    if (!room) throw new Error('İkram göndermek için bir masada olmalısınız.');

    const senderSeat = room.seats.find((s) => s && s.userId === fromUserId);
    const targetSeat = room.seats.find((s) => s && s.userId === targetUserId);
    if (!senderSeat || !targetSeat) {
      throw new Error('Alıcı oyuncu bu masada bulunamadı.');
    }

    const treat = KIRAATHANE_TREATS.find((t) => t.id === treatId);
    if (!treat) throw new Error('Geçersiz hediye/ikram seçimi.');

    let updatedSender = db.deductBalance(
      fromUserId,
      treat.price,
      'treat_sent',
      `${targetSeat.username} oyuncusuna ${treat.name} hediyesi`
    );
    updatedSender = db.addXp(fromUserId, 5) || updatedSender;

    const eventPayload = {
      id: uuidv4(),
      senderId: fromUserId,
      senderName: senderSeat.username,
      senderSeat: senderSeat.seat,
      targetUserId,
      targetName: targetSeat.username,
      targetSeat: targetSeat.seat,
      treat,
      timestamp: Date.now(),
    };

    this.io.to(room.id).emit('room:treat', eventPayload);
    this._pushSystemChat(
      room,
      `${senderSeat.username}, ${targetSeat.username} oyuncusuna ${treat.emoji} ${treat.name} gönderdi!`
    );
    return { sender: updatedSender, treatEvent: eventPayload };
  }

  serializeRoom(room) {
    return {
      id: room.id,
      name: room.name,
      entryFee: room.entryFee,
      roundsTotal: room.roundsTotal,
      gameType: room.gameType,
      yardimli: room.yardimli,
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
              frame: s.frame || 'classic',
              level: s.level || 1,
              balance: s.balance ?? 10000,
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

  notifyUserEvent(userId, eventName, payload) {
    const sockets = this.userSockets.get(userId);
    if (!sockets) return;
    for (const sid of sockets) {
      this.io.to(sid).emit(eventName, payload);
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

module.exports = { RoomManager, KIRAATHANE_TREATS, EXPRESSIONS };
