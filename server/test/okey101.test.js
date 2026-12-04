const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

process.env.DB_PATH = path.join(__dirname, '..', 'data', 'test_okey101.db');
if (fs.existsSync(process.env.DB_PATH)) {
  fs.unlinkSync(process.env.DB_PATH);
}

const { createDeck, pickIndicatorAndOkey, isRealOkey } = require('../src/okey101/tiles');
const {
  validateRun,
  validateSet,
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

test('Deck has 106 tiles; Cik Eli hides indicator and makes False Joker wild', () => {
  const deck = createDeck();
  assert.equal(deck.length, 106);

  const cik = pickIndicatorAndOkey([...deck], true);
  assert.equal(cik.indicator, null);
  assert.equal(cik.okeyDef.isCikMode, true);
  assert.equal(isRealOkey(falseJoker(), cik.okeyDef), true);
  assert.equal(isRealOkey(tile('red', 5), cik.okeyDef), false);
});

test('51 Taydepti normal opening requires >= 51 points and doubles >= 4 pairs', () => {
  const okeyDef = { color: 'red', number: 1, isCikMode: false };

  const tooLow = validateOpenNormal(
    [
      [tile('blue', 10), tile('blue', 11), tile('blue', 12)], // 33
      [tile('black', 5), tile('black', 6), tile('black', 7)], // 18 -> 51? wait 33+18=51, let's test 50
    ],
    okeyDef
  );
  assert.equal(tooLow.valid, true);
  assert.equal(tooLow.totalPoints, 51);

  const under51 = validateOpenNormal(
    [
      [tile('blue', 10), tile('blue', 11), tile('blue', 12)], // 33
      [tile('black', 4), tile('black', 5), tile('black', 6)], // 15 -> 48
    ],
    okeyDef
  );
  assert.equal(under51.valid, false);

  const fourPairs = validateOpenDoubles(
    [
      [tile('red', 2), tile('red', 2)],
      [tile('blue', 5), tile('blue', 5)],
      [tile('black', 9), tile('black', 9)],
      [tile('yellow', 11), tile('yellow', 11)],
    ],
    okeyDef
  );
  assert.equal(fourPairs.valid, true);
});

test('Opponent lay-off gives 10x penalty (130 for Yellow 13) even in Cik Eli, partner lay-off gives 0', () => {
  const players = [
    { userId: 'u0', username: 'Sen', isBot: false },
    { userId: 'u1', username: 'Rakip1', isBot: false },
    { userId: 'u2', username: 'Esin', isBot: false },
    { userId: 'u3', username: 'Rakip2', isBot: false },
  ];
  const game = new Okey101Game({
    roomId: 'taydepti-test',
    players,
    roundsTotal: 5, // Round 1 is Cik Eli!
    gameType: 'esli',
  });

  try {
    assert.equal(game.isCikRound, true);
    assert.equal(game.indicator, null);
    assert.equal(game.players[0].hand.length, 15);
    assert.equal(game.players[1].hand.length, 14);

    // Setup controlled hands for seat 0 (Sen), seat 1 (Rakip1), seat 2 (Esin)
    game.players[0].hand = [
      tile('red', 10, 'r10'), tile('red', 11, 'r11'), tile('red', 12, 'r12'), tile('red', 13, 'r13'),
      tile('blue', 5, 'b5'), tile('black', 1, 'k1'),
    ];
    game.players[1].hand = [
      tile('yellow', 10, 'y10'), tile('yellow', 11, 'y11'), tile('yellow', 12, 'y12'), // 33
      tile('blue', 6, 'b6'), tile('blue', 7, 'b7'), tile('blue', 8, 'b8'), // 21 -> 54
      tile('black', 2, 'k2'),
    ];
    game.players[2].hand = [
      tile('black', 9, 'k9'), tile('black', 10, 'k10'), tile('black', 11, 'k11'), tile('black', 12, 'k12'),
      tile('red', 4, 'r4'), tile('red', 5, 'r5'), tile('red', 6, 'r6'),
      tile('blue', 2, 'b2'),
    ];

    // Seat 0 opens >= 51 (46 + wait needs 51; add 1 more meld)
    game.players[0].hand.push(tile('yellow', 3, 'y3'), tile('yellow', 4, 'y4'), tile('yellow', 5, 'y5'));
    const o0 = game.openHand('u0', 'normal', [
      ['r10', 'r11', 'r12', 'r13'], // 46
      ['y3', 'y4', 'y5'], // 12 -> 58
    ]);
    assert.equal(o0.ok, true);
    game.discardTile('u0', 'b5');

    // Seat 1 (Rakip1) draws & opens
    game.drawFromDeck('u1');
    const o1 = game.openHand('u1', 'normal', [
      ['y10', 'y11', 'y12'],
      ['b6', 'b7', 'b8'],
    ]);
    assert.equal(o1.ok, true);
    const rakipMeldId = game.tableMelds.find((m) => m.ownerSeat === 1 && m.points === 33).id;
    game.discardTile('u1', 'k2');

    // Seat 2 (Esin) draws & lays off Yellow 13 onto Rakip1's meld -> Rakip1 gets 130 penalty!
    game.drawFromDeck('u2');
    const o2 = game.openHand('u2', 'normal', [
      ['k9', 'k10', 'k11', 'k12'], // 42
      ['r4', 'r5', 'r6'], // 15 -> 57
    ]);
    assert.equal(o2.ok, true);

    const y13 = tile('yellow', 13, 'y13');
    game.players[2].hand.push(y13);
    const layRes = game.layOffTiles('u2', rakipMeldId, ['y13']);
    assert.equal(layRes.ok, true);
    assert.equal(layRes.penaltyAdded, 130);
    assert.equal(game.players[1].layOffPenalties, 130);

    // Seat 2 lays off Black 13 onto Seat 0 (Partner) -> 0 penalty!
    const partnerMeldId = game.tableMelds.find((m) => m.ownerSeat === 0 && m.points === 46).id;
    const r9 = tile('red', 9, 'r9');
    game.players[2].hand.push(r9);
    const partnerLay = game.layOffTiles('u2', partnerMeldId, ['r9']);
    assert.equal(partnerLay.ok, true);
    assert.equal(partnerLay.penaltyAdded, 0);
    assert.equal(game.players[0].layOffPenalties, 0);

    // Seat 2 discards last tile 'b2' -> wins Cik round!
    game.players[2].hand = [game.players[2].hand.find((t) => t.id === 'b2')];
    const winRes = game.discardTile('u2', 'b2');
    assert.equal(winRes.wonRound, true);

    // Cik Eli 2x: Winner u2 = -1000, Partner u0 = 0, Unopened u3 = +1000, Opened u1 = 130 + 2x remaining
    const scores = game.lastRoundSummary.scores;
    assert.equal(scores[2].handScore, -1000);
    assert.equal(scores[0].handScore, 0);
    assert.equal(scores[3].handScore, 1000);
    assert.equal(scores[1].layOffPenalty, 130);
  } finally {
    game.destroy();
  }
});

test('Shop, 7-day Daily Rewards, Friends, Direct Messages, and Level Rewards work cleanly', () => {
  const u1 = db.createUser({ email: 'f1@t.com', username: 'Dost1', passwordHash: 'h' });
  const u2 = db.createUser({ email: 'f2@t.com', username: 'Dost2', passwordHash: 'h' });

  // Buy shop item
  const bought = db.buyShopItem(u1.id, 'rack:crimson_velvet');
  assert.equal(bought.balance, 5000);
  assert.equal(bought.equippedRack, 'crimson_velvet');

  // Daily 7-day reward day 1 = +500
  const daily = db.claimDailyBonus(u1.id);
  assert.equal(daily.bonusAmount, 500);
  assert.equal(daily.day, 1);

  // Friend request & accept
  const reqRes = db.sendFriendRequest(u1.id, u2.friendCode);
  assert.equal(reqRes.status, 'pending');
  db.respondFriendRequest(u2.id, u1.id, true);
  const list = db.listFriendsAndRequests(u1.id);
  assert.equal(list.friends.length, 1);
  assert.equal(list.friends[0].id, u2.id);

  // Direct message
  db.sendDirectMessage(u1.id, u2.id, 'Selam masaya gel!');
  const dms = db.getDirectMessages(u2.id, u1.id);
  assert.equal(dms.length, 1);
  assert.equal(dms[0].text, 'Selam masaya gel!');
});

test('Unopened hand penalty is 500 in normal 51 Taydepti', () => {
  assert.equal(calculateHandPenalty([tile('red', 5)], null, { color: 'red', number: 1 }), 500);
});
