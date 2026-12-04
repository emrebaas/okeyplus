const { v4: uuidv4 } = require('uuid');
const { createDeck, shuffle, pickIndicatorAndOkey, isRealOkey, getEffectiveTile } = require('./tiles');
const {
  validateOpenNormal,
  validateOpenDoubles,
  validateMeld,
  validateLayOff,
  calculateHandPenalty,
} = require('./rules');

class Okey101Game {
  constructor({
    roomId,
    players,
    roundsTotal = 1,
    katlamali = false,
    yardimli = true,
    gameType = 'tek',
    onStateChange,
    onMatchEnd,
    onSystemChat,
  }) {
    this.roomId = roomId;
    this.roundsTotal = Number(roundsTotal) || 1;
    this.katlamali = Boolean(katlamali);
    this.yardimli = Boolean(yardimli);
    this.gameType = gameType === 'esli' ? 'esli' : 'tek';
    this.currentRound = 0;
    this.onStateChange = onStateChange;
    this.onMatchEnd = onMatchEnd;
    this.onSystemChat = onSystemChat;

    // 4 seats (0..3) — in 'esli' mode, Team A = seats 0 & 2, Team B = seats 1 & 3
    this.players = players.map((p, idx) => ({
      seat: idx,
      userId: p.userId,
      username: p.username,
      avatar: p.avatar || `preset:${idx}`,
      frame: p.frame || 'classic',
      level: p.level || 1,
      balance: p.balance ?? 10000,
      isBot: Boolean(p.isBot),
      totalScore: 0,
      hand: [],
      openedMode: null, // null | 'normal' | 'doubles'
      openedThisTurn: false,
      layOffPenalties: 0,
      extraPenalties: 0,
      hasTakenDiscardThisTurn: false,
      takenDiscardTile: null,
      takenFromSeat: null,
      turnAddedMeldIds: [],
    }));

    this.deck = [];
    this.indicator = null;
    this.okeyDef = null;
    this.isCikRound = false;
    this.minOpenPoints = 51;
    this.minOpenPairs = 4;
    this.discards = [[], [], [], []];
    this.tableMelds = [];
    this.currentTurn = 0;
    this.turnPhase = 'play';
    this.starterSeat = 0;
    this.lastRoundSummary = null;
    this.lastPenaltyEvent = null;
    this.turnDeadline = null;
    this.turnTimer = null;
    this.botTimer = null;
    this.destroyed = false;

    this.startNewRound();
  }

  destroy() {
    this.destroyed = true;
    if (this.turnTimer) clearTimeout(this.turnTimer);
    if (this.botTimer) clearTimeout(this.botTimer);
  }

  replacePlayerWithBot(userId) {
    const player = this.players.find((p) => p.userId === userId);
    if (!player) return null;
    player.isBot = true;
    player.userId = `bot-${this.roomId}-${player.seat}`;
    if (!player.username.includes('(Bot)')) {
      player.username = `${player.username} (Bot)`;
    }
    if (!this.destroyed && this.currentTurn === player.seat && this.turnPhase !== 'round_over' && this.turnPhase !== 'match_over') {
      if (this.botTimer) clearTimeout(this.botTimer);
      const activeSeat = player.seat;
      this.botTimer = setTimeout(() => {
        if (this.destroyed || this.currentTurn !== activeSeat) return;
        this._runBotTurn(activeSeat);
      }, 950);
    }
    if (this.onStateChange) this.onStateChange();
    return player;
  }

  _isSelfOrPartner(seatA, seatB) {
    if (seatA === seatB) return true;
    if (this.gameType === 'esli') {
      return (seatA + 2) % 4 === seatB;
    }
    return false;
  }

  _recordExtraPenalty(player, amount, reason) {
    player.extraPenalties += amount;
    player.totalScore += amount;
    this.lastPenaltyEvent = {
      id: uuidv4(),
      targetSeat: player.seat,
      targetName: player.username,
      byName: 'Sistem',
      points: amount,
      reason,
      timestamp: Date.now(),
    };
    this._emitSystemChat(`CEZA! ${player.username}: ${reason} (+${amount} ceza).`);
  }

  _isTileLayableAnywhere(tile) {
    if (!this.tableMelds || this.tableMelds.length === 0) return false;
    return this.tableMelds.some((meld) => validateLayOff(meld, [tile], this.okeyDef).valid);
  }

  startNewRound() {
    if (this.destroyed) return;
    this.currentRound += 1;
    this.starterSeat = (this.currentRound - 1) % 4;
    // 5 ve daha uzun elli masalarda 1, 5, 9, 13... eller Cik Elidir!
    this.isCikRound = this.roundsTotal >= 5 && (this.currentRound - 1) % 4 === 0;

    const rawDeck = shuffle(createDeck());
    const { indicator, okeyDef, remainingDeck } = pickIndicatorAndOkey(rawDeck, this.isCikRound);
    this.indicator = indicator;
    this.okeyDef = okeyDef;
    this.deck = remainingDeck;
    this.discards = [[], [], [], []];
    this.tableMelds = [];
    this.lastRoundSummary = null;
    this.lastPenaltyEvent = null;
    this.minOpenPoints = 51;
    this.minOpenPairs = 4;

    for (let i = 0; i < 4; i++) {
      const p = this.players[i];
      // 51 Taydepti: Elde 14 taş, başlatan 15 taş ile başlar!
      const count = i === this.starterSeat ? 15 : 14;
      p.hand = this.deck.splice(0, count);
      p.openedMode = null;
      p.openedThisTurn = false;
      p.layOffPenalties = 0;
      p.extraPenalties = 0;
      p.hasTakenDiscardThisTurn = false;
      p.takenDiscardTile = null;
      p.takenFromSeat = null;
      p.turnAddedMeldIds = [];
    }

    this.currentTurn = this.starterSeat;
    this.turnPhase = 'play';
    this._scheduleTurn();

    const cikText = this.isCikRound
      ? '🔥 BONUS EL: CİK ELİ (×2)! Gösterge kapalı, Sahte Okeyler okeydir!'
      : `Gösterge: ${this._tileLabel(this.indicator)}, Okey: ${this._tileLabel(this.okeyDef)}`;
    this._emitSystemChat(
      `El ${this.currentRound}/${this.roundsTotal} başladı! ${cikText}. İlk sıra ${this.players[this.currentTurn].username}.`
    );
    this._notifyState();
  }

  _tileLabel(tile) {
    if (!tile) return 'Kapalı';
    const names = { red: 'Kırmızı', blue: 'Mavi', black: 'Siyah', yellow: 'Sarı', joker: 'Sahte Okey' };
    if (tile.isFalseJoker) return 'Sahte Okey';
    return `${names[tile.color] || tile.color} ${tile.number}`;
  }

  _emitSystemChat(text) {
    if (this.onSystemChat) this.onSystemChat(text);
  }

  _notifyState() {
    if (this.destroyed) return;
    if (this.onStateChange) this.onStateChange();
  }

  _scheduleTurn() {
    if (this.turnTimer) clearTimeout(this.turnTimer);
    if (this.botTimer) clearTimeout(this.botTimer);
    if (this.turnPhase === 'round_over' || this.turnPhase === 'match_over' || this.destroyed) {
      this.turnDeadline = null;
      return;
    }

    const TURN_MS = 30000;
    this.turnDeadline = Date.now() + TURN_MS;
    const activeSeat = this.currentTurn;

    this.turnTimer = setTimeout(() => {
      if (this.destroyed || this.currentTurn !== activeSeat) return;
      this._handleTimeoutForSeat(activeSeat);
    }, TURN_MS);

    if (this.players[activeSeat].isBot) {
      this.botTimer = setTimeout(() => {
        if (this.destroyed || this.currentTurn !== activeSeat) return;
        this._runBotTurn(activeSeat);
      }, 950);
    }
  }

  _handleTimeoutForSeat(seat) {
    const player = this.players[seat];
    if (!player) return;

    if (this.turnPhase === 'draw') {
      const drawRes = this.drawFromDeck(player.userId, true);
      if (!drawRes.ok) return;
    }

    if (player.hasTakenDiscardThisTurn && player.takenDiscardTile) {
      this.undoTurnActions(player.userId, true);
      if (this.turnPhase === 'draw') {
        const drawRes = this.drawFromDeck(player.userId, true);
        if (!drawRes.ok) return;
      }
    }

    if (this.turnPhase === 'play' && player.hand.length > 0) {
      const nonOkey = player.hand.find((t) => !isRealOkey(t, this.okeyDef)) || player.hand[player.hand.length - 1];
      this.discardTile(player.userId, nonOkey.id);
    } else {
      this._notifyState();
    }
  }

  _runBotTurn(seat) {
    const player = this.players[seat];
    if (!player || !player.isBot) return;

    try {
      if (this.turnPhase === 'draw') {
        const res = this.drawFromDeck(player.userId, true);
        if (!res.ok) {
          this._notifyState();
          return;
        }
      }

      if (!player.openedMode) {
        const candidateMelds = this._findGreedyMelds(player.hand);
        const totalPts = candidateMelds.reduce((s, m) => s + m.points, 0);
        if (
          totalPts >= this.minOpenPoints &&
          player.hand.length - candidateMelds.reduce((s, m) => s + m.tileIds.length, 0) >= 1
        ) {
          this.openHand(
            player.userId,
            'normal',
            candidateMelds.map((m) => m.tileIds)
          );
        }
      } else if (player.openedMode === 'normal') {
        this.autoLayOffAll(player.userId, true);
      }

      if (this.turnPhase === 'play' && this.currentTurn === seat && player.hand.length > 0) {
        const sorted = [...player.hand].sort((a, b) => {
          const aOkey = isRealOkey(a, this.okeyDef) ? 1 : 0;
          const bOkey = isRealOkey(b, this.okeyDef) ? 1 : 0;
          if (aOkey !== bOkey) return aOkey - bOkey;
          const aLayable = this._isTileLayableAnywhere(a) ? 1 : 0;
          const bLayable = this._isTileLayableAnywhere(b) ? 1 : 0;
          if (aLayable !== bLayable) return aLayable - bLayable;
          return b.number - a.number;
        });
        this.discardTile(player.userId, sorted[0].id);
      }
    } catch (err) {
      console.error('Bot turn error:', err);
      this._handleTimeoutForSeat(seat);
    }
  }

  _findGreedyMelds(hand) {
    const usedIds = new Set();
    const found = [];

    for (const color of ['red', 'blue', 'black', 'yellow']) {
      const ofColor = hand
        .filter((t) => !usedIds.has(t.id) && !t.isFalseJoker && !isRealOkey(t, this.okeyDef) && t.color === color)
        .sort((a, b) => a.number - b.number);

      const byNum = new Map();
      for (const t of ofColor) {
        if (!byNum.has(t.number)) byNum.set(t.number, t);
      }

      let seq = [];
      for (let n = 1; n <= 13; n++) {
        if (byNum.has(n)) {
          seq.push(byNum.get(n));
        } else {
          if (seq.length >= 3) {
            const pts = seq.reduce((s, t) => s + t.number, 0);
            seq.forEach((t) => usedIds.add(t.id));
            found.push({ tileIds: seq.map((t) => t.id), points: pts });
          }
          seq = [];
        }
      }
      if (seq.length >= 3) {
        const pts = seq.reduce((s, t) => s + t.number, 0);
        seq.forEach((t) => usedIds.add(t.id));
        found.push({ tileIds: seq.map((t) => t.id), points: pts });
      }
    }

    for (let n = 13; n >= 1; n--) {
      const candidates = [];
      for (const color of ['red', 'blue', 'black', 'yellow']) {
        const match = hand.find(
          (t) => !usedIds.has(t.id) && !t.isFalseJoker && !isRealOkey(t, this.okeyDef) && t.color === color && t.number === n
        );
        if (match) candidates.push(match);
      }
      if (candidates.length >= 3) {
        candidates.forEach((t) => usedIds.add(t.id));
        found.push({ tileIds: candidates.map((t) => t.id), points: n * candidates.length });
      }
    }

    return found;
  }

  _getLeftSeat(seat) {
    return (seat + 3) % 4;
  }

  _requireTurn(userId, expectedPhase) {
    const player = this.players.find((p) => p.userId === userId);
    if (!player) return { error: 'Bu masada değilsiniz.' };
    if (this.players[this.currentTurn].userId !== userId) {
      return { error: 'Sıra sizde değil.' };
    }
    if (expectedPhase && this.turnPhase !== expectedPhase) {
      return { error: expectedPhase === 'draw' ? 'Önce desteden veya soldan taş çekmelisiniz.' : 'Şu an taş atma/oynama aşamasındasınız.' };
    }
    return { player };
  }

  drawFromDeck(userId, silent = false) {
    const check = this._requireTurn(userId, 'draw');
    if (check.error) return { ok: false, error: check.error };
    const { player } = check;

    if (this.deck.length === 0) {
      this._finishRoundByDeckEmpty();
      return { ok: true, deckEmpty: true };
    }

    const tile = this.deck.shift();
    player.hand.push(tile);
    player.hasTakenDiscardThisTurn = false;
    player.takenDiscardTile = null;
    player.takenFromSeat = null;
    player.openedThisTurn = false;
    player.turnAddedMeldIds = [];
    this.turnPhase = 'play';

    if (!silent) this._notifyState();
    return { ok: true, tile };
  }

  takeDiscard(userId) {
    const check = this._requireTurn(userId, 'draw');
    if (check.error) return { ok: false, error: check.error };
    const { player } = check;

    const leftSeat = this._getLeftSeat(player.seat);
    const pile = this.discards[leftSeat];
    if (!pile || pile.length === 0) {
      return { ok: false, error: 'Solunuzdaki oyuncunun attığı taş yok.' };
    }

    const tile = pile.pop();
    player.hand.push(tile);
    player.hasTakenDiscardThisTurn = true;
    player.takenDiscardTile = tile;
    player.takenFromSeat = leftSeat;
    player.openedThisTurn = false;
    player.turnAddedMeldIds = [];
    this.turnPhase = 'play';

    this._emitSystemChat(`${player.username} yandan ${this._tileLabel(tile)} taşını aldı.`);
    this._notifyState();
    return { ok: true, tile };
  }

  returnDiscard(userId, silent = false) {
    return this.undoTurnActions(userId, silent);
  }

  undoTurnActions(userId, silent = false) {
    const check = this._requireTurn(userId, 'play');
    if (check.error) return { ok: false, error: check.error };
    const { player } = check;

    let changed = false;

    // Pull back any melds opened/added during THIS turn
    if (player.turnAddedMeldIds && player.turnAddedMeldIds.length > 0) {
      const idSet = new Set(player.turnAddedMeldIds);
      const remainingMelds = [];
      for (const m of this.tableMelds) {
        if (idSet.has(m.id)) {
          for (const t of m.tiles) {
            player.hand.push({
              id: t.id,
              color: t.color,
              number: t.number,
              isFalseJoker: t.isFalseJoker,
            });
          }
          changed = true;
        } else {
          remainingMelds.push(m);
        }
      }
      this.tableMelds = remainingMelds;
      player.turnAddedMeldIds = [];
      if (player.openedThisTurn) {
        player.openedMode = null;
        player.openedThisTurn = false;
      }
    }

    // Return taken discard back to left player's pile so player can draw from deck
    if (player.hasTakenDiscardThisTurn && player.takenDiscardTile) {
      const idx = player.hand.findIndex((t) => t.id === player.takenDiscardTile.id);
      if (idx !== -1) {
        const [tile] = player.hand.splice(idx, 1);
        this.discards[player.takenFromSeat].push(tile);
        player.hasTakenDiscardThisTurn = false;
        player.takenDiscardTile = null;
        player.takenFromSeat = null;
        this.turnPhase = 'draw';
        changed = true;
        // Yandan taş alıp açamayan oyuncuya +101 ceza puanı yazılır
        this._recordExtraPenalty(player, 101, 'yandan taş alıp el açamadı');
      }
    }

    if (!changed) {
      return { ok: false, error: 'Bu turda geri alınacak açılış veya yan taş yok.' };
    }

    if (!silent) this._notifyState();
    return { ok: true };
  }

  openHand(userId, mode, meldIdGroups) {
    const check = this._requireTurn(userId, 'play');
    if (check.error) return { ok: false, error: check.error };
    const { player } = check;

    if (player.openedMode) {
      return { ok: false, error: 'Elinizi zaten açtınız. Yeni per eklemek için "Seri/Per Ekle" kullanın.' };
    }

    if (!Array.isArray(meldIdGroups) || meldIdGroups.length === 0) {
      return { ok: false, error: 'Açmak için per seçmelisiniz.' };
    }

    const handById = new Map(player.hand.map((t) => [t.id, t]));
    const seenIds = new Set();
    const tileGroups = [];

    for (const groupIds of meldIdGroups) {
      if (!Array.isArray(groupIds)) return { ok: false, error: 'Geçersiz per verisi.' };
      const group = [];
      for (const id of groupIds) {
        if (seenIds.has(id)) return { ok: false, error: 'Aynı taş birden fazla perde kullanılamaz.' };
        const tile = handById.get(id);
        if (!tile) return { ok: false, error: 'Seçilen taşlardan biri elinizde bulunamadı.' };
        seenIds.add(id);
        group.push(tile);
      }
      tileGroups.push(group);
    }

    if (player.hasTakenDiscardThisTurn && player.takenDiscardTile) {
      if (!seenIds.has(player.takenDiscardTile.id)) {
        this._recordExtraPenalty(player, 101, 'yandan aldığı taşı açılışta kullanmadı (hatalı açma girişimi)');
        this._notifyState();
        return {
          ok: false,
          error: `Yandan aldığınız (${this._tileLabel(player.takenDiscardTile)}) taşını açtığınız perlerde kullanmalısınız. (+101 ceza puanı, taşlar elinize döndü.)`,
          penaltyAdded: 101,
        };
      }
    }

    const validation =
      mode === 'doubles'
        ? validateOpenDoubles(tileGroups, this.okeyDef, this.minOpenPairs)
        : validateOpenNormal(tileGroups, this.okeyDef, this.minOpenPoints);

    if (!validation.valid) {
      this._recordExtraPenalty(player, 101, 'hatalı/baraj altı açma girişimi');
      this._notifyState();
      return {
        ok: false,
        error: `${validation.reason} (+101 ceza puanı, taşlar elinize döndü.)`,
        penaltyAdded: 101,
      };
    }

    player.hand = player.hand.filter((t) => !seenIds.has(t.id));
    player.openedMode = validation.mode;
    player.openedThisTurn = true;
    player.hasTakenDiscardThisTurn = false;
    player.takenDiscardTile = null;
    player.takenFromSeat = null;

    if (this.katlamali) {
      if (validation.mode === 'doubles') {
        this.minOpenPairs = validation.melds.length + 1;
      } else {
        this.minOpenPoints = validation.totalPoints + 1;
      }
    }

    for (const m of validation.melds) {
      const meldId = uuidv4();
      player.turnAddedMeldIds.push(meldId);
      this.tableMelds.push({
        id: meldId,
        ownerSeat: player.seat,
        ownerName: player.username,
        type: m.type,
        points: m.points,
        tiles: m.resolvedTiles,
      });
    }

    const openDesc =
      validation.mode === 'doubles'
        ? `${validation.melds.length} çift ile ÇİFT açtı!`
        : `${validation.totalPoints} puan ile elini açtı!`;
    this._emitSystemChat(`${player.username} ${openDesc}`);

    if (player.hand.length === 0) {
      this._finishRoundByWin(player.seat, false);
      return { ok: true, wonRound: true };
    }

    this._notifyState();
    return { ok: true, totalPoints: validation.totalPoints };
  }

  addMelds(userId, meldIdGroups) {
    const check = this._requireTurn(userId, 'play');
    if (check.error) return { ok: false, error: check.error };
    const { player } = check;

    if (!player.openedMode) {
      return { ok: false, error: 'Önce elinizi en az 51 puan veya 4 çift ile açmalısınız.' };
    }

    const handById = new Map(player.hand.map((t) => [t.id, t]));
    const seenIds = new Set();
    const validated = [];

    for (const groupIds of meldIdGroups || []) {
      const group = [];
      for (const id of groupIds) {
        if (seenIds.has(id)) return { ok: false, error: 'Aynı taş birden fazla kullanılamaz.' };
        const t = handById.get(id);
        if (!t) return { ok: false, error: 'Seçilen taş elinizde değil.' };
        seenIds.add(id);
        group.push(t);
      }
      const res = validateMeld(group, this.okeyDef, player.openedMode === 'doubles');
      if (!res.valid) return { ok: false, error: res.reason };
      validated.push(res);
    }

    if (validated.length === 0) return { ok: false, error: 'Per seçilmedi.' };

    player.hand = player.hand.filter((t) => !seenIds.has(t.id));
    if (player.hasTakenDiscardThisTurn && player.takenDiscardTile && seenIds.has(player.takenDiscardTile.id)) {
      player.hasTakenDiscardThisTurn = false;
      player.takenDiscardTile = null;
      player.takenFromSeat = null;
    }

    for (const m of validated) {
      const meldId = uuidv4();
      player.turnAddedMeldIds.push(meldId);
      this.tableMelds.push({
        id: meldId,
        ownerSeat: player.seat,
        ownerName: player.username,
        type: m.type,
        points: m.points,
        tiles: m.resolvedTiles,
      });
    }

    if (player.hand.length === 0) {
      this._finishRoundByWin(player.seat, false);
      return { ok: true, wonRound: true };
    }

    this._notifyState();
    return { ok: true };
  }

  layOffTiles(userId, meldId, tileIds, silent = false) {
    const check = this._requireTurn(userId, 'play');
    if (check.error) return { ok: false, error: check.error };
    const { player } = check;

    if (!player.openedMode) {
      return { ok: false, error: 'Masaya taş işlemek için önce kendi elinizi açmalısınız.' };
    }

    const meld = this.tableMelds.find((m) => m.id === meldId);
    if (!meld) return { ok: false, error: 'Hedef per masada bulunamadı.' };

    const tilesToAdd = [];
    for (const id of tileIds || []) {
      const t = player.hand.find((h) => h.id === id);
      if (!t) return { ok: false, error: 'Seçilen taş elinizde bulunamadı.' };
      tilesToAdd.push(t);
    }

    const res = validateLayOff(meld, tilesToAdd, this.okeyDef);
    if (!res.valid) return { ok: false, error: res.reason };

    const idSet = new Set(tileIds);
    player.hand = player.hand.filter((t) => !idSet.has(t.id));
    meld.tiles = res.resolvedTiles;
    meld.points = res.points;

    if (player.hasTakenDiscardThisTurn && player.takenDiscardTile && idSet.has(player.takenDiscardTile.id)) {
      player.hasTakenDiscardThisTurn = false;
      player.takenDiscardTile = null;
      player.takenFromSeat = null;
    }

    // 51 Taydepti kuralı: Rakibin eline işlenen her taş × 10 rakibe ceza yazılır (Cik elinde bile 1x!).
    // Kendi eline veya eşli oyunda eşinin eline işlersen ceza yok!
    let penaltyAdded = 0;
    if (!this._isSelfOrPartner(player.seat, meld.ownerSeat)) {
      penaltyAdded = res.addedPoints * 10;
      const targetOwner = this.players[meld.ownerSeat];
      if (targetOwner && penaltyAdded > 0) {
        targetOwner.layOffPenalties += penaltyAdded;
        targetOwner.totalScore += penaltyAdded;
        this.lastPenaltyEvent = {
          id: uuidv4(),
          targetSeat: targetOwner.seat,
          targetName: targetOwner.username,
          byName: player.username,
          points: penaltyAdded,
          timestamp: Date.now(),
        };
        this._emitSystemChat(
          `${player.username}, ${targetOwner.username} eline taş işledi (+${penaltyAdded} ceza)!`
        );
      }
    } else {
      this._emitSystemChat(`${player.username} perine taş işledi.`);
    }

    if (player.hand.length === 0) {
      this._finishRoundByWin(player.seat, false);
      return { ok: true, wonRound: true, penaltyAdded };
    }

    if (!silent) this._notifyState();
    return { ok: true, penaltyAdded };
  }

  autoLayOffAll(userId, silent = false) {
    const check = this._requireTurn(userId, 'play');
    if (check.error) return { ok: false, error: check.error };
    const { player } = check;

    if (!player.openedMode) {
      return { ok: false, error: 'Otomatik işleme için önce elinizi açmalısınız.' };
    }

    let laidOffCount = 0;
    let totalPenaltyInflicted = 0;
    let progress = true;

    while (progress && player.hand.length > 1) {
      progress = false;
      // Sort table melds: opponents first if we want, or own/partner first?
      // Prefer laying off onto opponent melds to inflict penalty, or any valid meld!
      const orderedMelds = [...this.tableMelds].sort((a, b) => {
        const aOpp = this._isSelfOrPartner(player.seat, a.ownerSeat) ? 1 : 0;
        const bOpp = this._isSelfOrPartner(player.seat, b.ownerSeat) ? 1 : 0;
        return aOpp - bOpp;
      });

      for (const tile of [...player.hand]) {
        if (player.hand.length <= 1) break;
        if (isRealOkey(tile, this.okeyDef)) continue;
        for (const meld of orderedMelds) {
          if (meld.type === 'pair') continue;
          const res = this.layOffTiles(player.userId, meld.id, [tile.id], true);
          if (res.ok) {
            laidOffCount++;
            totalPenaltyInflicted += res.penaltyAdded || 0;
            progress = true;
            break;
          }
        }
        if (progress) break;
      }
    }

    if (laidOffCount === 0) {
      return { ok: false, error: 'Masaya otomatik işlenecek uygun taş bulunamadı.' };
    }

    if (!silent) this._notifyState();
    return { ok: true, laidOffCount, totalPenaltyInflicted };
  }

  swapOkeyFromMeld(userId, meldId, tileId) {
    const check = this._requireTurn(userId, 'play');
    if (check.error) return { ok: false, error: check.error };
    const { player } = check;

    if (!player.openedMode) {
      return { ok: false, error: 'Masadan okey almak için önce elinizi açmalısınız.' };
    }

    const meld = this.tableMelds.find((m) => m.id === meldId);
    if (!meld) return { ok: false, error: 'Per bulunamadı.' };

    const handIdx = player.hand.findIndex((t) => t.id === tileId);
    if (handIdx === -1) return { ok: false, error: 'Taş elinizde bulunamadı.' };
    const handTile = player.hand[handIdx];
    if (isRealOkey(handTile, this.okeyDef)) {
      return { ok: false, error: 'Okey yerine başka bir okey koyamazsınız.' };
    }

    const eff = getEffectiveTile(handTile, this.okeyDef);
    const okeySlotIdx = meld.tiles.findIndex(
      (t) => isRealOkey(t, this.okeyDef) && t.assignedColor === eff.color && t.assignedNumber === eff.number
    );
    if (okeySlotIdx === -1) {
      return { ok: false, error: 'Bu perde elinizdeki taşla eşleşen bir Okey bulunamadı.' };
    }

    const okeyTile = meld.tiles[okeySlotIdx];
    meld.tiles[okeySlotIdx] = {
      ...handTile,
      assignedColor: eff.color,
      assignedNumber: eff.number,
    };
    player.hand.splice(handIdx, 1, {
      id: okeyTile.id,
      color: okeyTile.color,
      number: okeyTile.number,
      isFalseJoker: okeyTile.isFalseJoker,
    });

    this._emitSystemChat(`${player.username} masadan Okey taşını aldı!`);
    this._notifyState();
    return { ok: true };
  }

  discardTile(userId, tileId) {
    const check = this._requireTurn(userId, 'play');
    if (check.error) return { ok: false, error: check.error };
    const { player } = check;

    if (player.hasTakenDiscardThisTurn && player.takenDiscardTile) {
      return {
        ok: false,
        error: 'Yandan aldığınız taşı kullanmadan taş atamazsınız. Elinizi açın veya Geri Bırak deyin.',
      };
    }

    const idx = player.hand.findIndex((t) => t.id === tileId);
    if (idx === -1) return { ok: false, error: 'Atılacak taş elinizde bulunamadı.' };

    const [tile] = player.hand.splice(idx, 1);
    this.discards[player.seat].push(tile);

    const finishedWithOkey = player.hand.length === 0 && isRealOkey(tile, this.okeyDef);

    if (player.hand.length > 0) {
      if (isRealOkey(tile, this.okeyDef)) {
        this._recordExtraPenalty(player, 101, 'Okey taşını yere attı');
      } else if (this._isTileLayableAnywhere(tile)) {
        this._recordExtraPenalty(player, 101, `işlek taş (${this._tileLabel(tile)}) attı`);
      }
    }

    if (player.hand.length === 0) {
      this._finishRoundByWin(player.seat, finishedWithOkey);
      return { ok: true, wonRound: true };
    }

    // Clear turn undo state & advance turn
    player.openedThisTurn = false;
    player.turnAddedMeldIds = [];
    this.currentTurn = (this.currentTurn + 1) % 4;
    this.turnPhase = 'draw';
    this._scheduleTurn();
    this._notifyState();
    return { ok: true };
  }

  _finishRoundByWin(winnerSeat, finishedWithOkey) {
    if (this.turnTimer) clearTimeout(this.turnTimer);
    if (this.botTimer) clearTimeout(this.botTimer);

    const mult = this.isCikRound ? 2 : 1;
    const winner = this.players[winnerSeat];
    const partnerSeat = this.gameType === 'esli' ? (winnerSeat + 2) % 4 : -1;

    // Kafa atma: masada başka kimse el açmadan, bitiren kişi aynı turda tüm taşlarını tek seferde açıp bitirirse
    const anyOtherOpened = this.players.some((p) => p.seat !== winnerSeat && p.openedMode !== null);
    const isKafaAtma = !anyOtherOpened && winner.openedThisTurn === true;
    const kafaUnopenedMult = isKafaAtma ? (this.isCikRound ? 4 : 2) : mult;

    if (isKafaAtma) {
      this._emitSystemChat(
        `⚡ KAFA ATTI! ${winner.username} masada kimse açmadan bitirdi — açamayanlara ${this.isCikRound ? '4× (2000)' : '2× (1000)'} ceza!`
      );
    }

    const roundScores = this.players.map((p) => {
      let handScore = 0;
      if (p.seat === winnerSeat) {
        handScore = -500 * mult;
      } else if (p.seat === partnerSeat) {
        // Eşli oyunda bitenin eşine ceza yazılmaz
        handScore = 0;
      } else if (!p.openedMode) {
        handScore = calculateHandPenalty(p.hand, p.openedMode, this.okeyDef) * kafaUnopenedMult;
      } else {
        handScore = calculateHandPenalty(p.hand, p.openedMode, this.okeyDef) * mult;
      }

      p.totalScore += handScore;
      const totalRoundDelta = handScore + p.layOffPenalties + p.extraPenalties;

      return {
        seat: p.seat,
        userId: p.userId,
        username: p.username,
        avatar: p.avatar,
        isPartnerOfWinner: p.seat === partnerSeat,
        layOffPenalty: p.layOffPenalties,
        extraPenalty: p.extraPenalties,
        handScore,
        roundPenalty: totalRoundDelta,
        totalScore: p.totalScore,
        openedMode: p.openedMode,
        remainingCount: p.hand.length,
      };
    });

    this._finalizeRound(winner, roundScores, finishedWithOkey ? 'okey_finish' : 'normal_finish', isKafaAtma);
  }

  _finishRoundByDeckEmpty() {
    if (this.turnTimer) clearTimeout(this.turnTimer);
    if (this.botTimer) clearTimeout(this.botTimer);

    const mult = this.isCikRound ? 2 : 1;
    const roundScores = this.players.map((p) => {
      const handScore = calculateHandPenalty(p.hand, p.openedMode, this.okeyDef) * mult;
      p.totalScore += handScore;
      return {
        seat: p.seat,
        userId: p.userId,
        username: p.username,
        avatar: p.avatar,
        isPartnerOfWinner: false,
        layOffPenalty: p.layOffPenalties,
        extraPenalty: p.extraPenalties,
        handScore,
        roundPenalty: handScore + p.layOffPenalties + p.extraPenalties,
        totalScore: p.totalScore,
        openedMode: p.openedMode,
        remainingCount: p.hand.length,
      };
    });

    const lowest = [...roundScores].sort((a, b) => a.roundPenalty - b.roundPenalty)[0];
    const winner = this.players[lowest.seat];
    this._finalizeRound(winner, roundScores, 'deck_empty', false);
  }

  _finalizeRound(roundWinner, roundScores, finishReason, isKafaAtma = false) {
    const isMatchOver = this.currentRound >= this.roundsTotal;
    this.turnPhase = isMatchOver ? 'match_over' : 'round_over';
    this.turnDeadline = null;

    let matchWinner = null;
    let winningSeats = [];
    let teamScores = null;

    if (this.gameType === 'esli') {
      const teamA = this.players[0].totalScore + this.players[2].totalScore;
      const teamB = this.players[1].totalScore + this.players[3].totalScore;
      teamScores = { teamA, teamB };
      if (isMatchOver) {
        winningSeats = teamA <= teamB ? [0, 2] : [1, 3];
        const primary = this.players[winningSeats[0]];
        matchWinner = {
          seat: primary.seat,
          userId: primary.userId,
          username: `${this.players[winningSeats[0]].username} & ${this.players[winningSeats[1]].username}`,
          totalScore: Math.min(teamA, teamB),
          winningSeats,
        };
      }
    } else if (isMatchOver) {
      const sortedByTotal = [...this.players].sort((a, b) => a.totalScore - b.totalScore);
      winningSeats = [sortedByTotal[0].seat];
      matchWinner = {
        seat: sortedByTotal[0].seat,
        userId: sortedByTotal[0].userId,
        username: sortedByTotal[0].username,
        totalScore: sortedByTotal[0].totalScore,
        winningSeats,
      };
    }

    this.lastRoundSummary = {
      round: this.currentRound,
      roundsTotal: this.roundsTotal,
      isCikRound: this.isCikRound,
      isKafaAtma,
      gameType: this.gameType,
      finishReason,
      roundWinner: {
        seat: roundWinner.seat,
        userId: roundWinner.userId,
        username: roundWinner.username,
      },
      teamScores,
      matchWinner,
      scores: roundScores,
    };

    this._emitSystemChat(
      isMatchOver
        ? `Oyun Bitti! Kazanan: ${matchWinner.username} (${matchWinner.totalScore} puan)!`
        : `${this.currentRound}. El bitti! El birincisi: ${roundWinner.username}.`
    );

    this._notifyState();

    if (isMatchOver && this.onMatchEnd) {
      this.onMatchEnd(this.lastRoundSummary);
    } else if (!isMatchOver) {
      setTimeout(() => {
        if (!this.destroyed && this.turnPhase === 'round_over') {
          this.startNewRound();
        }
      }, 6500);
    }
  }

  getStateForUser(userId) {
    const viewer = this.players.find((p) => p.userId === userId);
    const viewerSeat = viewer ? viewer.seat : 0;

    return {
      roomId: this.roomId,
      currentRound: this.currentRound,
      roundsTotal: this.roundsTotal,
      isCikRound: this.isCikRound,
      gameType: this.gameType,
      yardimli: this.yardimli,
      katlamali: this.katlamali,
      minOpenPoints: this.minOpenPoints,
      minOpenPairs: this.minOpenPairs,
      indicator: this.indicator,
      okeyDef: this.okeyDef,
      deckCount: this.deck.length,
      currentTurn: this.currentTurn,
      turnPhase: this.turnPhase,
      turnDeadline: this.turnDeadline,
      viewerSeat,
      myHand: viewer ? viewer.hand : [],
      myHasTakenDiscard: viewer ? viewer.hasTakenDiscardThisTurn : false,
      myTakenDiscardTileId: viewer && viewer.takenDiscardTile ? viewer.takenDiscardTile.id : null,
      myCanUndoTurn: viewer
        ? Boolean(viewer.hasTakenDiscardThisTurn || (viewer.turnAddedMeldIds && viewer.turnAddedMeldIds.length > 0))
        : false,
      lastPenaltyEvent: this.lastPenaltyEvent,
      players: this.players.map((p) => ({
        seat: p.seat,
        userId: p.userId,
        username: p.username,
        avatar: p.avatar,
        frame: p.frame,
        level: p.level || 1,
        balance: p.balance ?? 10000,
        isBot: p.isBot,
        tileCount: p.userId === userId ? p.hand.length : null,
        openedMode: p.openedMode,
        penalties: p.layOffPenalties + p.extraPenalties,
        totalScore: p.totalScore,
        lastDiscard: this.discards[p.seat].length > 0 ? this.discards[p.seat][this.discards[p.seat].length - 1] : null,
        discardCount: this.discards[p.seat].length,
      })),
      tableMelds: this.tableMelds,
      lastRoundSummary: this.lastRoundSummary,
    };
  }
}

module.exports = { Okey101Game };
