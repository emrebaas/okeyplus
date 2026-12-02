const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

process.env.DB_PATH = path.join(__dirname, '..', 'data', 'test_okey101.db');
if (fs.existsSync(process.env.DB_PATH)) {
  fs.unlinkSync(process.env.DB_PATH);
}

const { createDeck, pickIndicatorAndOkey } = require('../src/okey101/tiles');
const {
  validateRun,
  validateSet,
  validatePair,
  validateOpenNormal,
  validateOpenDoubles,
  validateLayOff,
  calculateHandPenalty,
} = require('../src/okey101/rules');
const { Okey101Game } = require('../src/okey101/gameEngine');
const db = require('../src/db');

const tile = (color, number, id = `${color}_${number}_${Math.random()}`) => ({
  id,
  color,
  number,
  isFalseJoker: false,
});

const falseJoker = (id = `fj_${Math.random()}`) => ({
  id,
  color: 'joker',
  number: 0,
  isFalseJoker: true,
});

test('Deck has 106 tiles and indicator 13 makes 1 the Okey', () => {
  const deck = createDeck();
  assert.equal(deck.length, 106);
  const red13Idx = deck.findIndex((t) => t.color === 'red' && t.number === 13);
  // Move red 13 to index 0 so pickIndicatorAndOkey picks it
  const [red13] = deck.splice(red13Idx, 1);
  deck.unshift(red13);
  const { indicator, okeyDef, remainingDeck } = pickIndicatorAndOkey(deck);
  assert.equal(indicator.number, 13);
  assert.equal(okeyDef.color, 'red');
  assert.equal(okeyDef.number, 1);
  assert.equal(remainingDeck.length, 105);
});

test('Run validation handles standard, 12-13-1 wrap, Okey wilds, and false jokers', () => {
  const okeyDef = { color: 'red', number: 6 };

  // Standard 10-11-12-13 = 46 pts
  const r1 = validateRun(
    [tile('blue', 10), tile('blue', 11), tile('blue', 12), tile('blue', 13)],
    okeyDef
  );
  assert.equal(r1.valid, true);
  assert.equal(r1.points, 46);

  // Wrap 12-13-1 = 26 pts
  const r2 = validateRun([tile('black', 12), tile('black', 13), tile('black', 1)], okeyDef);
  assert.equal(r2.valid, true);
  assert.equal(r2.points, 26);

  // Wild Okey maximizes points: Blue 11, Blue 12 + Red 6 (Okey) -> 11-12-13 = 36 pts
  const r3 = validateRun([tile('blue', 11), tile('blue', 12), tile('red', 6)], okeyDef);
  assert.equal(r3.valid, true);
  assert.equal(r3.points, 36);

  // False joker acts strictly as Red 6 -> valid in Red 5, FalseJoker, Red 7
  const r4 = validateRun([tile('red', 5), falseJoker(), tile('red', 7)], okeyDef);
  assert.equal(r4.valid, true);
  assert.equal(r4.points, 18);

  // False joker cannot act as Blue 6
  const r5 = validateRun([tile('blue', 5), falseJoker(), tile('blue', 7)], okeyDef);
  assert.equal(r5.valid, false);
});

test('Set validation checks distinct colors and Okey substitution', () => {
  const okeyDef = { color: 'yellow', number: 2 };
  const s1 = validateSet([tile('red', 12), tile('blue', 12), tile('black', 12)], okeyDef);
  assert.equal(s1.valid, true);
  assert.equal(s1.points, 36);

  const sDup = validateSet([tile('red', 12), tile('red', 12), tile('black', 12)], okeyDef);
  assert.equal(sDup.valid, false);

  const sWild = validateSet(
    [tile('red', 13), tile('blue', 13), tile('black', 13), tile('yellow', 2)],
    okeyDef
  );
  assert.equal(sWild.valid, true);
  assert.equal(sWild.points, 52);
});

test('Normal opening requires >= 101 points and doubles opening requires >= 5 pairs', () => {
  const okeyDef = { color: 'red', number: 1 };

  const tooLow = validateOpenNormal(
    [
      [tile('blue', 10), tile('blue', 11), tile('blue', 12)], // 33
      [tile('black', 11), tile('black', 12), tile('black', 13)], // 36
    ],
    okeyDef
  );
  assert.equal(tooLow.valid, false);

  const enough = validateOpenNormal(
    [
      [tile('blue', 10), tile('blue', 11), tile('blue', 12), tile('blue', 13)], // 46
      [tile('black', 10), tile('black', 11), tile('black', 12)], // 33
      [tile('red', 8), tile('blue', 8), tile('yellow', 8)], // 24
    ],
    okeyDef
  );
  assert.equal(enough.valid, true);
  assert.equal(enough.totalPoints, 103);

  const fourPairs = validateOpenDoubles(
    [
      [tile('red', 2), tile('red', 2)],
      [tile('blue', 5), tile('blue', 5)],
      [tile('black', 9), tile('black', 9)],
      [tile('yellow', 11), tile('yellow', 11)],
    ],
    okeyDef
  );
  assert.equal(fourPairs.valid, false);

  const fivePairs = validateOpenDoubles(
    [
      [tile('red', 2), tile('red', 2)],
      [tile('blue', 5), tile('blue', 5)],
      [tile('black', 9), tile('black', 9)],
      [tile('yellow', 11), tile('yellow', 11)],
      [tile('black', 13), tile('red', 1)], // black 13 + Okey
    ],
    okeyDef
  );
  assert.equal(fivePairs.valid, true);
});

test('LayOff extends existing runs and sets on the table', () => {
  const okeyDef = { color: 'red', number: 1 };
  const tableMeld = {
    type: 'run',
    tiles: [tile('blue', 7), tile('blue', 8), tile('blue', 9)],
  };
  const ok = validateLayOff(tableMeld, [tile('blue', 10)], okeyDef);
  assert.equal(ok.valid, true);
  assert.equal(ok.points, 34);

  const bad = validateLayOff(tableMeld, [tile('red', 10)], okeyDef);
  assert.equal(bad.valid, false);
});

test('Hand penalty calculation penalizes unopened (202), Okey in hand (101), and doubles (2x)', () => {
  const okeyDef = { color: 'red', number: 5 };
  assert.equal(calculateHandPenalty([tile('blue', 4)], null, okeyDef, 0), 202);
  assert.equal(calculateHandPenalty([tile('blue', 4), tile('red', 5)], 'normal', okeyDef, 0), 105);
  assert.equal(calculateHandPenalty([tile('blue', 10), tile('black', 7)], 'doubles', okeyDef, 0), 34);
});

test('GameEngine deals 22 to starter, 21 to others, and enforces turn draw/discard & taking discard', () => {
  const players = [
    { userId: 'u1', username: 'Ali', isBot: false },
    { userId: 'u2', username: 'Veli', isBot: false },
    { userId: 'u3', username: 'Ayse', isBot: false },
    { userId: 'u4', username: 'Fatma', isBot: false },
  ];
  const game = new Okey101Game({
    roomId: 'test-room',
    players,
    roundsTotal: 1,
  });

  try {
    assert.equal(game.players[0].hand.length, 22);
    assert.equal(game.players[1].hand.length, 21);
    assert.equal(game.players[2].hand.length, 21);
    assert.equal(game.players[3].hand.length, 21);
    assert.equal(game.currentTurn, 0);
    assert.equal(game.turnPhase, 'play');

    // Starter discards 1 tile
    const discardRes = game.discardTile('u1', game.players[0].hand[0].id);
    assert.equal(discardRes.ok, true);
    assert.equal(game.currentTurn, 1);
    assert.equal(game.turnPhase, 'draw');

    // Player 2 cannot discard before drawing
    const earlyDiscard = game.discardTile('u2', game.players[1].hand[0].id);
    assert.equal(earlyDiscard.ok, false);

    // Player 2 takes discard from player 1, cannot discard without opening, can return it
    const takeRes = game.takeDiscard('u2');
    assert.equal(takeRes.ok, true);
    assert.equal(game.players[1].hand.length, 22);
    const blockedDiscard = game.discardTile('u2', game.players[1].hand[0].id);
    assert.equal(blockedDiscard.ok, false);

    const retRes = game.returnDiscard('u2');
    assert.equal(retRes.ok, true);
    assert.equal(game.turnPhase, 'draw');

    const drawRes = game.drawFromDeck('u2');
    assert.equal(drawRes.ok, true);
    assert.equal(game.players[1].hand.length, 22);
  } finally {
    game.destroy();
  }
});

test('SQLite economy gives 10,000 starting coins, handles entry/win, avatar, and coin transfer', () => {
  const user = db.createUser({
    email: 'test@example.com',
    username: 'TestOyuncu',
    passwordHash: 'hash123',
  });
  assert.equal(user.balance, 10000);
  assert.ok(user.avatar.startsWith('preset:'));

  const updatedAvatar = db.updateUserAvatar(user.id, 'preset:7');
  assert.equal(updatedAvatar.avatar, 'preset:7');

  const user2 = db.createUser({
    email: 'test2@example.com',
    username: 'AliciOyuncu',
    passwordHash: 'hash123',
  });

  const transfer = db.transferCoins(user.id, 'AliciOyuncu', 1500);
  assert.equal(transfer.sender.balance, 8500);
  assert.equal(transfer.recipient.balance, 11500);

  const afterEntry = db.deductBalance(user.id, 1000, 'room_entry', 'Test masa');
  assert.equal(afterEntry.balance, 7500);

  assert.throws(() => {
    db.deductBalance(user.id, 50000, 'room_entry', 'Too expensive');
  });

  const afterWin = db.creditBalance(user.id, 4000, 'room_win', 'Pot');
  assert.equal(afterWin.balance, 11500);
});

test('Katlamalı mode raises opening bar and hides opponent tile counts', () => {
  const players = [
    { userId: 'u1', username: 'A', isBot: false },
    { userId: 'u2', username: 'B', isBot: false },
    { userId: 'u3', username: 'C', isBot: false },
    { userId: 'u4', username: 'D', isBot: false },
  ];
  const game = new Okey101Game({
    roomId: 'katlama-test',
    players,
    roundsTotal: 1,
    katlamali: true,
  });

  try {
    game.okeyDef = { color: 'red', number: 1 };
    game.players[0].hand = [
      tile('blue', 10, 'b10'),
      tile('blue', 11, 'b11'),
      tile('blue', 12, 'b12'),
      tile('blue', 13, 'b13'), // 46
      tile('black', 10, 'k10'),
      tile('black', 11, 'k11'),
      tile('black', 12, 'k12'), // 33
      tile('red', 9, 'r9'),
      tile('blue', 9, 'b9'),
      tile('yellow', 9, 'y9'), // 27 -> total 106
      tile('yellow', 2, 'y2'), // extra to discard
    ];

    const openRes = game.openHand('u1', 'normal', [
      ['b10', 'b11', 'b12', 'b13'],
      ['k10', 'k11', 'k12'],
      ['r9', 'b9', 'y9'],
    ]);
    assert.equal(openRes.ok, true);
    assert.equal(game.minOpenPoints, 107);

    const stateForU2 = game.getStateForUser('u2');
    assert.equal(stateForU2.katlamali, true);
    assert.equal(stateForU2.minOpenPoints, 107);
    assert.equal(stateForU2.players[0].tileCount, null); // Opponent count hidden!
    assert.equal(stateForU2.players[1].tileCount, 21); // Own count visible
  } finally {
    game.destroy();
  }
});

test('Bot turn automatically draws, discards, and emits state change to human player', () => {
  let stateNotifications = 0;
  const players = [
    { userId: 'human1', username: 'Human', isBot: false },
    { userId: 'bot1', username: 'Bot1', isBot: true },
    { userId: 'bot2', username: 'Bot2', isBot: true },
    { userId: 'bot3', username: 'Bot3', isBot: true },
  ];
  const game = new Okey101Game({
    roomId: 'bot-notify-test',
    players,
    roundsTotal: 1,
    onStateChange: () => {
      stateNotifications += 1;
    },
  });

  try {
    stateNotifications = 0;
    // Human discards -> seat becomes 1 (Bot1)
    game.discardTile('human1', game.players[0].hand[0].id);
    assert.equal(game.currentTurn, 1);
    const beforeBotCount = stateNotifications;

    // Run Bot1 turn synchronously
    game._runBotTurn(1);
    assert.equal(game.currentTurn, 2);
    assert.equal(game.players[1].hand.length, 21);
    assert.ok(game.discards[1].length >= 1);
    assert.ok(stateNotifications > beforeBotCount);
  } finally {
    game.destroy();
  }
});

test('Level/XP progression and Leaderboard sorting work accurately', () => {
  const u = db.createUser({
    email: 'xpuser@example.com',
    username: 'XpOyuncu',
    passwordHash: 'hash123',
  });
  assert.equal(u.level, 1);
  assert.equal(u.xp, 0);

  const afterWin = db.recordMatchResult(u.id, true, 120);
  assert.equal(afterWin.xp, 120);
  assert.equal(afterWin.level, 2);
  assert.equal(afterWin.rankTitle, 'Kalfa');

  const afterMore = db.addXp(u.id, 400);
  assert.equal(afterMore.xp, 520);
  assert.equal(afterMore.level, 4);

  const board = db.getLeaderboard(10);
  assert.ok(board.length >= 1);
  assert.equal(board[0].id, u.id);
  assert.equal(board[0].rank, 1);
});
