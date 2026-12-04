const { COLORS, getEffectiveTile, isRealOkey } = require('./tiles');

function validatePair(tiles, okeyDef) {
  if (!Array.isArray(tiles) || tiles.length !== 2) {
    return { valid: false, reason: 'Çift tam olarak 2 taştan oluşmalıdır.' };
  }
  const eff0 = getEffectiveTile(tiles[0], okeyDef);
  const eff1 = getEffectiveTile(tiles[1], okeyDef);

  if (eff0.isWild && eff1.isWild) {
    const pts = okeyDef && okeyDef.isCikMode ? 26 : (okeyDef?.number || 10) * 2;
    return {
      valid: true,
      type: 'pair',
      points: pts,
      resolvedTiles: tiles.map((t) => ({
        ...t,
        assignedColor: okeyDef?.isCikMode ? 'red' : okeyDef.color,
        assignedNumber: okeyDef?.isCikMode ? 13 : okeyDef.number,
      })),
    };
  }

  if (eff0.isWild || eff1.isWild) {
    const fixed = eff0.isWild ? eff1 : eff0;
    return {
      valid: true,
      type: 'pair',
      points: fixed.number * 2,
      resolvedTiles: tiles.map((t) => ({
        ...t,
        assignedColor: fixed.color,
        assignedNumber: fixed.number,
      })),
    };
  }

  if (eff0.color === eff1.color && eff0.number === eff1.number) {
    return {
      valid: true,
      type: 'pair',
      points: eff0.number * 2,
      resolvedTiles: tiles.map((t) => ({
        ...t,
        assignedColor: eff0.color,
        assignedNumber: eff0.number,
      })),
    };
  }

  return { valid: false, reason: 'Çift için aynı renk ve aynı sayıda iki taş gerekir.' };
}

function validateSet(tiles, okeyDef) {
  if (!Array.isArray(tiles) || tiles.length < 3 || tiles.length > 4) {
    return { valid: false, reason: 'Aynı sayı grubu 3 veya 4 taştan oluşmalıdır.' };
  }

  const mapped = tiles.map((tile) => ({
    tile,
    eff: getEffectiveTile(tile, okeyDef),
  }));

  const nonWilds = mapped.filter((m) => !m.eff.isWild);
  const wilds = mapped.filter((m) => m.eff.isWild);

  let targetNumber = okeyDef && !okeyDef.isCikMode ? okeyDef.number : 13;
  if (nonWilds.length > 0) {
    targetNumber = nonWilds[0].eff.number;
    for (const item of nonWilds) {
      if (item.eff.number !== targetNumber) {
        return { valid: false, reason: 'Gruptaki tüm taşlar aynı sayıda olmalıdır.' };
      }
    }
  }

  const usedColors = new Set();
  for (const item of nonWilds) {
    if (usedColors.has(item.eff.color)) {
      return { valid: false, reason: 'Aynı sayı grubunda aynı renkten iki taş olamaz.' };
    }
    usedColors.add(item.eff.color);
  }

  const missingColors = COLORS.filter((c) => !usedColors.has(c));
  if (wilds.length > missingColors.length) {
    return { valid: false, reason: 'Grupta renk sayısı 4’ü aşamaz.' };
  }

  let wildIdx = 0;
  const resolvedTiles = mapped.map((m) => {
    if (!m.eff.isWild) {
      return {
        ...m.tile,
        assignedColor: m.eff.color,
        assignedNumber: m.eff.number,
      };
    }
    const assignedColor = missingColors[wildIdx++];
    return {
      ...m.tile,
      assignedColor,
      assignedNumber: targetNumber,
    };
  });

  // Sort consistently by COLORS order for display
  resolvedTiles.sort((a, b) => COLORS.indexOf(a.assignedColor) - COLORS.indexOf(b.assignedColor));

  return {
    valid: true,
    type: 'set',
    points: targetNumber * tiles.length,
    resolvedTiles,
  };
}

function buildSequenceSlots(start, length) {
  // Valid sequences: consecutive numbers in 1..13, optionally wrapping 13 -> 1 at the very end (e.g. 12-13-1)
  if (start < 1 || start > 13 || length < 3 || length > 13) return null;
  const end = start + length - 1;
  if (end <= 13) {
    return Array.from({ length }, (_, i) => start + i);
  }
  if (end === 14 && start <= 12) {
    // Ends with 12, 13, 1
    return Array.from({ length }, (_, i) => {
      const val = start + i;
      return val === 14 ? 1 : val;
    });
  }
  return null;
}

function validateRun(tiles, okeyDef) {
  if (!Array.isArray(tiles) || tiles.length < 3 || tiles.length > 13) {
    return { valid: false, reason: 'Seri en az 3, en fazla 13 taştan oluşmalıdır.' };
  }

  const mapped = tiles.map((tile) => ({
    tile,
    eff: getEffectiveTile(tile, okeyDef),
  }));

  const nonWilds = mapped.filter((m) => !m.eff.isWild);
  const wilds = mapped.filter((m) => m.eff.isWild);

  let targetColor = okeyDef && !okeyDef.isCikMode ? okeyDef.color : 'red';
  if (nonWilds.length > 0) {
    targetColor = nonWilds[0].eff.color;
    for (const item of nonWilds) {
      if (item.eff.color !== targetColor) {
        return { valid: false, reason: 'Serideki tüm taşlar aynı renkte olmalıdır.' };
      }
    }
  }

  const nonWildByNumber = new Map();
  for (const item of nonWilds) {
    if (nonWildByNumber.has(item.eff.number)) {
      return { valid: false, reason: 'Bir seride aynı sayıdan iki adet bulunamaz.' };
    }
    nonWildByNumber.set(item.eff.number, item.tile);
  }

  let bestSolution = null;

  for (let start = 1; start <= 13; start++) {
    const slots = buildSequenceSlots(start, tiles.length);
    if (!slots) continue;

    const slotSet = new Set(slots);
    let allNonWildsFit = true;
    for (const num of nonWildByNumber.keys()) {
      if (!slotSet.has(num)) {
        allNonWildsFit = false;
        break;
      }
    }
    if (!allNonWildsFit) continue;

    const missingSlots = slots.filter((n) => !nonWildByNumber.has(n));
    if (missingSlots.length !== wilds.length) continue;

    const points = slots.reduce((sum, n) => sum + n, 0);
    if (!bestSolution || points > bestSolution.points) {
      let wildIdx = 0;
      const resolvedTiles = slots.map((num) => {
        if (nonWildByNumber.has(num)) {
          const tile = nonWildByNumber.get(num);
          return {
            ...tile,
            assignedColor: targetColor,
            assignedNumber: num,
          };
        }
        const wildTile = wilds[wildIdx++].tile;
        return {
          ...wildTile,
          assignedColor: targetColor,
          assignedNumber: num,
        };
      });

      bestSolution = {
        valid: true,
        type: 'run',
        points,
        resolvedTiles,
      };
    }
  }

  if (!bestSolution) {
    return { valid: false, reason: 'Taşlar ardışık bir seri oluşturmuyor.' };
  }

  return bestSolution;
}

function validateMeld(tiles, okeyDef, preferPair = false) {
  if (!Array.isArray(tiles) || tiles.length < 2) {
    return { valid: false, reason: 'Geçersiz per.' };
  }
  if (tiles.length === 2) {
    return validatePair(tiles, okeyDef);
  }
  if (preferPair) {
    return { valid: false, reason: 'Çift perleri 2 taştan oluşmalıdır.' };
  }
  const runRes = validateRun(tiles, okeyDef);
  if (runRes.valid) return runRes;
  const setRes = validateSet(tiles, okeyDef);
  if (setRes.valid) return setRes;

  return {
    valid: false,
    reason: 'Taşlar geçerli bir seri (aynı renk ardışık) veya grup (farklı renk aynı sayı) oluşturmuyor.',
  };
}

function validateOpenNormal(meldTileLists, okeyDef, minPoints = 51) {
  if (!Array.isArray(meldTileLists) || meldTileLists.length === 0) {
    return { valid: false, reason: 'Açmak için en az bir per göndermelisiniz.' };
  }

  const validatedMelds = [];
  let totalPoints = 0;

  for (let i = 0; i < meldTileLists.length; i++) {
    const tiles = meldTileLists[i];
    if (!Array.isArray(tiles) || tiles.length < 3) {
      return {
        valid: false,
        reason: `${i + 1}. per en az 3 taştan oluşmalıdır (Normal açılışta çift açılamaz).`,
      };
    }
    const res = validateMeld(tiles, okeyDef, false);
    if (!res.valid || (res.type !== 'run' && res.type !== 'set')) {
      return { valid: false, reason: `${i + 1}. per geçersiz: ${res.reason}` };
    }
    validatedMelds.push(res);
    totalPoints += res.points;
  }

  if (totalPoints < minPoints) {
    return {
      valid: false,
      totalPoints,
      reason: `Toplam puan ${totalPoints}. El açmak için en az ${minPoints} puan gerekir.`,
    };
  }

  return { valid: true, mode: 'normal', totalPoints, melds: validatedMelds };
}

function validateOpenDoubles(pairLists, okeyDef, minPairs = 4) {
  if (!Array.isArray(pairLists) || pairLists.length < minPairs) {
    return {
      valid: false,
      reason: `Çift açmak için en az ${minPairs} adet çift gerekir.`,
    };
  }

  const validatedMelds = [];
  let totalPoints = 0;

  for (let i = 0; i < pairLists.length; i++) {
    const res = validatePair(pairLists[i], okeyDef);
    if (!res.valid) {
      return { valid: false, reason: `${i + 1}. çift geçersiz: ${res.reason}` };
    }
    validatedMelds.push(res);
    totalPoints += res.points;
  }

  return { valid: true, mode: 'doubles', totalPoints, melds: validatedMelds };
}

function validateLayOff(tableMeld, addedTiles, okeyDef) {
  if (!tableMeld || !Array.isArray(addedTiles) || addedTiles.length === 0) {
    return { valid: false, reason: 'İşlenecek taş seçilmedi.' };
  }
  if (tableMeld.type === 'pair') {
    return { valid: false, reason: 'Açılmış çifte tek taş işlenemez.' };
  }

  const prevPoints =
    typeof tableMeld.points === 'number'
      ? tableMeld.points
      : (tableMeld.tiles || []).reduce((s, t) => s + (t.assignedNumber || t.number || 0), 0);

  const combined = [...tableMeld.tiles, ...addedTiles];
  const res = tableMeld.type === 'run'
    ? validateRun(combined, okeyDef)
    : validateSet(combined, okeyDef);

  if (!res.valid) {
    return { valid: false, reason: `Bu taş(lar) bu pere işlenemez: ${res.reason}` };
  }

  return {
    ...res,
    addedPoints: Math.max(0, res.points - prevPoints),
  };
}

function canTileLayOffToAnyMeld(tile, tableMelds, okeyDef) {
  if (isRealOkey(tile, okeyDef)) return false;
  for (const meld of tableMelds) {
    if (meld.type === 'pair') continue;
    const check = validateLayOff(meld, [tile], okeyDef);
    if (check.valid) {
      return true;
    }
  }
  return false;
}

function calculateHandPenalty(handTiles, openedMode, okeyDef) {
  if (!openedMode) {
    // 51 Taydepti: El açamayan rakip direkt 500 puan ceza yer
    return 500;
  }
  if (!handTiles || handTiles.length === 0) return 0;

  let sum = 0;
  for (const tile of handTiles) {
    if (isRealOkey(tile, okeyDef)) {
      sum += 100;
    } else if (tile.isFalseJoker) {
      sum += okeyDef && !okeyDef.isCikMode ? okeyDef.number : 100;
    } else {
      sum += tile.number;
    }
  }

  if (openedMode === 'doubles') {
    return sum * 2;
  }

  return sum;
}

module.exports = {
  validatePair,
  validateSet,
  validateRun,
  validateMeld,
  validateOpenNormal,
  validateOpenDoubles,
  validateLayOff,
  canTileLayOffToAnyMeld,
  calculateHandPenalty,
};
