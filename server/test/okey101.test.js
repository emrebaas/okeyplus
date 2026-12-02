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

test('SQLite economy gives 10,000 starting coins and atomically handles room entry & win payout', () => {
  const user = db.createUser({
    email: 'test@example.com',
    username: 'TestOyuncu',
    passwordHash: 'hash123',
  });
  assert.equal(user.balance, 10000);

  const afterEntry = db.deductBalance(user.id, 1000, 'room_entry', 'Test masa');
  assert.equal(afterEntry.balance, 9000);

  assert.throws(() => {
    db.deductBalance(user.id, 50000, 'room_entry', 'Too expensive');
  });

  const afterWin = db.creditBalance(user.id, 4000, 'room_win', 'Pot');
  assert.equal(afterWin.balance, 13000);
});
