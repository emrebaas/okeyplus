const { v4: uuidv4 } = require('uuid');

const COLORS = ['red', 'blue', 'black', 'yellow'];
const COLOR_LABELS_TR = {
  red: 'Kırmızı',
  blue: 'Mavi',
  black: 'Siyah',
  yellow: 'Sarı',
  joker: 'Sahte Okey',
};

function createDeck() {
  const deck = [];
  for (let copy = 0; copy < 2; copy++) {
    for (const color of COLORS) {
      for (let number = 1; number <= 13; number++) {
        deck.push({
          id: `${color}_${number}_${copy}_${uuidv4().slice(0, 6)}`,
          color,
          number,
          isFalseJoker: false,
        });
      }
    }
  }
  for (let copy = 0; copy < 2; copy++) {
    deck.push({
      id: `false_joker_${copy}_${uuidv4().slice(0, 6)}`,
      color: 'joker',
      number: 0,
      isFalseJoker: true,
    });
  }
  return deck;
}

function shuffle(arr) {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function pickIndicatorAndOkey(deck, isCikRound = false) {
  const idx = deck.findIndex((t) => !t.isFalseJoker);
  if (idx === -1) {
    throw new Error('Destede gösterge taşı bulunamadı.');
  }
  const [indicator] = deck.splice(idx, 1);

  if (isCikRound) {
    // Cik Eli: Gösterge kapalıdır, yalnızca Sahte Okeyler wild okey yerine geçer.
    return {
      indicator: null,
      hiddenIndicator: indicator,
      okeyDef: { color: 'joker', number: 0, isCikMode: true },
      remainingDeck: deck,
    };
  }

  const okeyNumber = indicator.number === 13 ? 1 : indicator.number + 1;
  const okeyDef = {
    color: indicator.color,
    number: okeyNumber,
    isCikMode: false,
  };
  return { indicator, hiddenIndicator: null, okeyDef, remainingDeck: deck };
}

function isRealOkey(tile, okeyDef) {
  if (!tile || !okeyDef) return false;
  if (okeyDef.isCikMode) {
    return Boolean(tile.isFalseJoker);
  }
  if (tile.isFalseJoker) return false;
  return tile.color === okeyDef.color && tile.number === okeyDef.number;
}

function getEffectiveTile(tile, okeyDef) {
  if (okeyDef && okeyDef.isCikMode) {
    if (tile.isFalseJoker) {
      return {
        color: 'joker',
        number: 0,
        isWild: true,
      };
    }
    return {
      color: tile.color,
      number: tile.number,
      isWild: false,
    };
  }

  if (tile.isFalseJoker) {
    return {
      color: okeyDef.color,
      number: okeyDef.number,
      isWild: false,
    };
  }
  if (isRealOkey(tile, okeyDef)) {
    return {
      color: tile.color,
      number: tile.number,
      isWild: true,
    };
  }
  return {
    color: tile.color,
    number: tile.number,
    isWild: false,
  };
}

module.exports = {
  COLORS,
  COLOR_LABELS_TR,
  createDeck,
  shuffle,
  pickIndicatorAndOkey,
  isRealOkey,
  getEffectiveTile,
};
