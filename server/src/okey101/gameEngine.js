const { v4: uuidv4 } = require('uuid');
const { createDeck, shuffle, pickIndicatorAndOkey, isRealOkey, getEffectiveTile } = require('./tiles');
const {
  validateOpenNormal,
  validateOpenDoubles,
  validateMeld,
  validateLayOff,
  canTileLayOffToAnyMeld,
  calculateHandPenalty,
} = require('./rules');

class Okey101Game {
  constructor({ roomId, players, roundsTotal = 1, katlamali = false, onStateChange, onMatchEnd, onSystemChat }) {
    this.roomId = roomId;
    this.roundsTotal = roundsTotal;
    this.katlamali = Boolean(katlamali);
    this.currentRound = 0;
    this.onStateChange = onStateChange;
    this.onMatchEnd = onMatchEnd;
    this.onSystemChat = onSystemChat;

    // 4 seats (0..3)
    this.players = players.map((p, idx) => ({
      seat: idx,
      userId: p.userId,
      username: p.username,
      avatar: p.avatar || `preset:${idx}`,
      level: p.level || 1,
      isBot: Boolean(p.isBot),
      totalScore: 0,
      hand: [],
      openedMode: null, // null | 'normal' | 'doubles'
      penalties: 0,
      hasTakenDiscardThisTurn: false,
      takenDiscardTile: null,
      takenFromSeat: null,
    }));

    this.deck = [];
    this.indicator = null;
    this.okeyDef = null;
    this.minOpenPoints = 101;
    this.minOpenPairs = 5;
    this.discards = [[], [], [], []]; // discard pile per seat
    this.tableMelds = []; // { id, ownerSeat, ownerName, type: 'run'|'set'|'pair', tiles: [...] }
    this.currentTurn = 0;
    this.turnPhase = 'play'; // 'draw' | 'play' | 'round_over' | 'match_over'
    this.starterSeat = 0;
    this.lastRoundSummary = null;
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

  startNewRound() {
    if (this.destroyed) return;
    this.currentRound += 1;
    this.starterSeat = (this.currentRound - 1) % 4;

    const rawDeck = shuffle(createDeck());
    const { indicator, okeyDef, remainingDeck } = pickIndicatorAndOkey(rawDeck);
    this.indicator = indicator;
    this.okeyDef = okeyDef;
    this.deck = remainingDeck;
    this.discards = [[], [], [], []];
    this.tableMelds = [];
    this.lastRoundSummary = null;
    this.minOpenPoints = 101;
    this.minOpenPairs = 5;

    for (let i = 0; i < 4; i++) {
      const p = this.players[i];
      const count = i === this.starterSeat ? 22 : 21;
      p.hand = this.deck.splice(0, count);
      p.openedMode = null;
      p.penalties = 0;
      p.hasTakenDiscardThisTurn = false;
      p.takenDiscardTile = null;
      p.takenFromSeat = null;
    }

    this.currentTurn = this.starterSeat;
    this.turnPhase = 'play';
    this._scheduleTurn();
    this._emitSystemChat(
      `El ${this.currentRound}/${this.roundsTotal} başladı! Gösterge: ${this._tileLabel(this.indicator)}, Okey: ${this._tileLabel(this.okeyDef)}. İlk sıra ${this.players[this.currentTurn].username}.`
    );
    this._notifyState();
  }

  _tileLabel(tile) {
    const names = { red: 'Kırmızı', blue: 'Mavi', black: 'Siyah', yellow: 'Sarı', joker: 'Sahte Okey' };
    if (tile.isFalseJoker) return 'Sahte Okey';
    return `${names[tile.color] || tile.color} ${tile.number}`;
  }

  _emitSystemChat(text) {
    if (this.onSystemChat) {
      this.onSystemChat(text);
    }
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

    // If player took discard without opening, return it first
    if (player.hasTakenDiscardThisTurn && player.takenDiscardTile) {
      this.returnDiscard(player.userId, true);
      if (this.turnPhase === 'draw') {
        const drawRes = this.drawFromDeck(player.userId, true);
        if (!drawRes.ok) return;
      }
    }

    if (this.turnPhase === 'play' && player.hand.length > 0) {
      // Avoid discarding real Okey if possible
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

      // Simple bot: try to find valid sets/runs to open if >= minOpenPoints, or lay off if already opened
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
        for (const tile of [...player.hand]) {
          if (player.hand.length <= 1) break;
          if (isRealOkey(tile, this.okeyDef)) continue;
          for (const meld of this.tableMelds) {
            if (meld.type === 'pair') continue;
            const check = validateLayOff(meld, [tile], this.okeyDef);
            if (check.valid) {
              this.layOffTiles(player.userId, meld.id, [tile.id]);
              break;
            }
          }
        }
      }

      if (this.turnPhase === 'play' && this.currentTurn === seat && player.hand.length > 0) {
        const sorted = [...player.hand].sort((a, b) => {
          const aOkey = isRealOkey(a, this.okeyDef) ? 1 : 0;
          const bOkey = isRealOkey(b, this.okeyDef) ? 1 : 0;
          if (aOkey !== bOkey) return aOkey - bOkey;
          const aPlay = canTileLayOffToAnyMeld(a, this.tableMelds, this.okeyDef) ? 1 : 0;
          const bPlay = canTileLayOffToAnyMeld(b, this.tableMelds, this.okeyDef) ? 1 : 0;
          if (aPlay !== bPlay) return aPlay - bPlay;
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

    // Find runs per color
    for (const color of ['red', 'blue', 'black', 'yellow']) {
      const ofColor = hand
        .filter((t) => !usedIds.has(t.id) && !t.isFalseJoker && !isRealOkey(t, this.okeyDef) && t.color === color)
        .sort((a, b) => a.number - b.number);

      // Deduplicate by number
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

    // Find sets per number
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
      return { error: expectedPhase === 'draw' ? 'Önce yerden veya soldan taş çekmelisiniz.' : 'Şu an taş atma/oynama aşamasındasınız.' };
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
    this.turnPhase = 'play';

    this._emitSystemChat(`${player.username} yandan ${this._tileLabel(tile)} taşını aldı (El açması gerekir).`);
    this._notifyState();
    return { ok: true, tile };
  }

  returnDiscard(userId, silent = false) {
    const check = this._requireTurn(userId, 'play');
    if (check.error) return { ok: false, error: check.error };
    const { player } = check;

    if (!player.hasTakenDiscardThisTurn || !player.takenDiscardTile) {
      return { ok: false, error: 'Geri bırakılacak yan taş yok.' };
    }

    const idx = player.hand.findIndex((t) => t.id === player.takenDiscardTile.id);
    if (idx === -1) {
      return { ok: false, error: 'Aldığınız taşı zaten masaya açtınız, geri bırakamazsınız.' };
    }

    const [tile] = player.hand.splice(idx, 1);
    this.discards[player.takenFromSeat].push(tile);
    player.hasTakenDiscardThisTurn = false;
    player.takenDiscardTile = null;
    player.takenFromSeat = null;
    this.turnPhase = 'draw';

    if (!silent) this._notifyState();
    return { ok: true };
  }

  openHand(userId, mode, meldIdGroups) {
    const check = this._requireTurn(userId, 'play');
    if (check.error) return { ok: false, error: check.error };
    const { player } = check;

    if (player.openedMode) {
      return { ok: false, error: 'Elinizi zaten açtınız. Yeni per eklemek için "Per Ekle" kullanın.' };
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
        return {
          ok: false,
          error: `Yandan aldığınız (${this._tileLabel(player.takenDiscardTile)}) taşını açtığınız perlerde kullanmalısınız.`,
        };
      }
    }

    const remainingCount = player.hand.length - seenIds.size;
    if (remainingCount < 0) {
      return { ok: false, error: 'Geçersiz taş sayısı.' };
    }

    const validation =
      mode === 'doubles'
        ? validateOpenDoubles(tileGroups, this.okeyDef, this.minOpenPairs)
        : validateOpenNormal(tileGroups, this.okeyDef, this.minOpenPoints);

    if (!validation.valid) {
      return { ok: false, error: validation.reason };
    }

    // Remove tiles from hand & push melds to table
    player.hand = player.hand.filter((t) => !seenIds.has(t.id));
    player.openedMode = validation.mode;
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
      this.tableMelds.push({
        id: uuidv4(),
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
    const katlamaInfo = this.katlamali
      ? validation.mode === 'doubles'
        ? ` (Yeni çift barajı: ${this.minOpenPairs})`
        : ` (Yeni açma barajı: ${this.minOpenPoints})`
      : '';
    this._emitSystemChat(`${player.username} ${openDesc}${katlamaInfo}`);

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
      return { ok: false, error: 'Önce elinizi 101 puan veya 5 çift ile açmalısınız.' };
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
      this.tableMelds.push({
        id: uuidv4(),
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

  layOffTiles(userId, meldId, tileIds) {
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

    this._emitSystemChat(`${player.username} masadaki pere taş işledi.`);

    if (player.hand.length === 0) {
      this._finishRoundByWin(player.seat, false);
      return { ok: true, wonRound: true };
    }

    this._notifyState();
    return { ok: true };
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
        error: 'Yandan aldığınız taşı kullanmadan taş atamazsınız. Elinizi açın veya taşı geri bırakın.',
      };
    }

    const idx = player.hand.findIndex((t) => t.id === tileId);
    if (idx === -1) return { ok: false, error: 'Atılacak taş elinizde bulunamadı.' };

    const [tile] = player.hand.splice(idx, 1);
    this.discards[player.seat].push(tile);

    const finishedWithOkey = player.hand.length === 0 && isRealOkey(tile, this.okeyDef);

    // Check penalties if NOT finishing the round
    if (player.hand.length > 0) {
      if (isRealOkey(tile, this.okeyDef)) {
        player.penalties += 101;
        this._emitSystemChat(`CEZA! ${player.username} Okey taşını attı (+101 ceza).`);
      } else if (canTileLayOffToAnyMeld(tile, this.tableMelds, this.okeyDef)) {
        player.penalties += 101;
        this._emitSystemChat(`CEZA! ${player.username} işlek taş (${this._tileLabel(tile)}) attı (+101 ceza).`);
      }
    }

    if (player.hand.length === 0) {
      this._finishRoundByWin(player.seat, finishedWithOkey);
      return { ok: true, wonRound: true };
    }

    // Advance turn
    this.currentTurn = (this.currentTurn + 1) % 4;
    this.turnPhase = 'draw';
    this._scheduleTurn();
    this._notifyState();
    return { ok: true };
  }

  _finishRoundByWin(winnerSeat, finishedWithOkey) {
    if (this.turnTimer) clearTimeout(this.turnTimer);
    if (this.botTimer) clearTimeout(this.botTimer);

    const winner = this.players[winnerSeat];
    const roundScores = this.players.map((p) => {
      if (p.seat === winnerSeat) {
        const bonus = finishedWithOkey ? -101 : 0;
        p.totalScore += bonus;
        return {
          seat: p.seat,
          userId: p.userId,
          username: p.username,
          roundPenalty: bonus,
          totalScore: p.totalScore,
          openedMode: p.openedMode,
          remainingCount: 0,
        };
      }
      const penalty = calculateHandPenalty(p.hand, p.openedMode, this.okeyDef, p.penalties);
      const finalPenalty = finishedWithOkey ? penalty * 2 : penalty;
      p.totalScore += finalPenalty;
      return {
        seat: p.seat,
        userId: p.userId,
        username: p.username,
        roundPenalty: finalPenalty,
        totalScore: p.totalScore,
        openedMode: p.openedMode,
        remainingCount: p.hand.length,
      };
    });

    this._finalizeRound(winner, roundScores, finishedWithOkey ? 'okey_finish' : 'normal_finish');
  }

  _finishRoundByDeckEmpty() {
    if (this.turnTimer) clearTimeout(this.turnTimer);
    if (this.botTimer) clearTimeout(this.botTimer);

    const roundScores = this.players.map((p) => {
      const penalty = calculateHandPenalty(p.hand, p.openedMode, this.okeyDef, p.penalties);
      p.totalScore += penalty;
      return {
        seat: p.seat,
        userId: p.userId,
        username: p.username,
        roundPenalty: penalty,
        totalScore: p.totalScore,
        openedMode: p.openedMode,
        remainingCount: p.hand.length,
      };
    });

    const lowest = [...roundScores].sort((a, b) => a.roundPenalty - b.roundPenalty)[0];
    const winner = this.players[lowest.seat];
    this._finalizeRound(winner, roundScores, 'deck_empty');
  }

  _finalizeRound(roundWinner, roundScores, finishReason) {
    const isMatchOver = this.currentRound >= this.roundsTotal;
    this.turnPhase = isMatchOver ? 'match_over' : 'round_over';
    this.turnDeadline = null;

    let matchWinner = null;
    if (isMatchOver) {
      const sortedByTotal = [...this.players].sort((a, b) => a.totalScore - b.totalScore);
      matchWinner = {
        seat: sortedByTotal[0].seat,
        userId: sortedByTotal[0].userId,
        username: sortedByTotal[0].username,
        totalScore: sortedByTotal[0].totalScore,
      };
    }

    this.lastRoundSummary = {
      round: this.currentRound,
      roundsTotal: this.roundsTotal,
      finishReason,
      roundWinner: {
        seat: roundWinner.seat,
        userId: roundWinner.userId,
        username: roundWinner.username,
      },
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
      }, 6000);
    }
  }

  getStateForUser(userId) {
    const viewer = this.players.find((p) => p.userId === userId);
    const viewerSeat = viewer ? viewer.seat : 0;

    return {
      roomId: this.roomId,
      currentRound: this.currentRound,
      roundsTotal: this.roundsTotal,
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
      players: this.players.map((p) => ({
        seat: p.seat,
        userId: p.userId,
        username: p.username,
        avatar: p.avatar,
        level: p.level || 1,
        isBot: p.isBot,
        tileCount: p.userId === userId ? p.hand.length : null,
        openedMode: p.openedMode,
        penalties: p.penalties,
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
