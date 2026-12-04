const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { v4: uuidv4 } = require('uuid');

const STARTING_BALANCE = 10000;
const ADMIN_EMAIL = 'emrebas64@gmail.com';
const ADMIN_STARTING_BALANCE = 1000000;
const AVATAR_PRESET_COUNT = 12;
const DAILY_REWARD_SCHEDULE = [500, 1000, 2000, 4000, 8000, 16000, 32000];

const SHOP_ITEMS = [
  // Istaka Skins
  { id: 'rack:classic', category: 'rack', key: 'classic', name: 'Klasik Isteka', price: 0 },
  { id: 'rack:night_sapphire', category: 'rack', key: 'night_sapphire', name: 'Gece Safiri', price: 3000 },
  { id: 'rack:crimson_velvet', category: 'rack', key: 'crimson_velvet', name: 'Kızıl Kadife', price: 5000 },
  { id: 'rack:emerald_pearl', category: 'rack', key: 'emerald_pearl', name: 'Zümrüt Sedef', price: 6500 },
  { id: 'rack:gold_leaf', category: 'rack', key: 'gold_leaf', name: 'Altın Varak', price: 12000 },
  { id: 'rack:galaxy', category: 'rack', key: 'galaxy', name: 'Galaksi', price: 15000 },
  // Animasyon Işık Efektli Istakalar
  { id: 'rack:cyber_shimmer', category: 'rack', key: 'cyber_shimmer', name: 'Siber Işık (Animasyonlu)', price: 25000 },
  { id: 'rack:solar_flare', category: 'rack', key: 'solar_flare', name: 'Altın Alev (Animasyonlu)', price: 35000 },
  { id: 'rack:emerald_aurora', category: 'rack', key: 'emerald_aurora', name: 'Zümrüt Aurora (Animasyonlu)', price: 45000 },
  { id: 'rack:diamond_spark', category: 'rack', key: 'diamond_spark', name: 'Elmas Kristal (Animasyonlu)', price: 60000 },
  // Avatar Frames
  { id: 'frame:classic', category: 'frame', key: 'classic', name: 'Klasik Çerçeve', price: 0 },
  { id: 'frame:sea_breeze', category: 'frame', key: 'sea_breeze', name: 'Deniz Esintisi', price: 2500 },
  { id: 'frame:spring_flowers', category: 'frame', key: 'spring_flowers', name: 'Çiçekli Bahar', price: 3500 },
  { id: 'frame:sapphire', category: 'frame', key: 'sapphire', name: 'Safir Taşlı', price: 6000 },
  { id: 'frame:gold_crown', category: 'frame', key: 'gold_crown', name: 'Altın Hükümdar', price: 10000 },
];

const dataDir = path.join(__dirname, '..', 'data');
if (!fs.existsSync(dataDir)) {
  fs.mkdirSync(dataDir, { recursive: true });
}

const dbPath = process.env.DB_PATH || path.join(dataDir, 'okey101.db');
const db = new DatabaseSync(dbPath);

db.exec(`
  PRAGMA journal_mode = WAL;
  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    email TEXT UNIQUE NOT NULL,
    username TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    avatar TEXT NOT NULL DEFAULT 'preset:0',
    friend_code TEXT UNIQUE,
    equipped_frame TEXT NOT NULL DEFAULT 'classic',
    equipped_rack TEXT NOT NULL DEFAULT 'classic',
    owned_items TEXT NOT NULL DEFAULT '["frame:classic","rack:classic"]',
    balance INTEGER NOT NULL DEFAULT ${STARTING_BALANCE},
    xp INTEGER NOT NULL DEFAULT 0,
    level INTEGER NOT NULL DEFAULT 1,
    games_played INTEGER NOT NULL DEFAULT 0,
    games_won INTEGER NOT NULL DEFAULT 0,
    last_daily_bonus INTEGER NOT NULL DEFAULT 0,
    daily_streak INTEGER NOT NULL DEFAULT 0,
    claimed_level_rewards TEXT NOT NULL DEFAULT '[]',
    created_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS transactions (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    amount INTEGER NOT NULL,
    type TEXT NOT NULL,
    description TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id)
  );

  CREATE TABLE IF NOT EXISTS friends (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    friend_id TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    created_at INTEGER NOT NULL,
    UNIQUE(user_id, friend_id)
  );

  CREATE TABLE IF NOT EXISTS direct_messages (
    id TEXT PRIMARY KEY,
    sender_id TEXT NOT NULL,
    receiver_id TEXT NOT NULL,
    text TEXT NOT NULL,
    type TEXT NOT NULL DEFAULT 'dm',
    room_id TEXT,
    created_at INTEGER NOT NULL
  );
`);

// Safe migrations for existing databases
for (const sql of [
  `ALTER TABLE users ADD COLUMN avatar TEXT NOT NULL DEFAULT 'preset:0';`,
  `ALTER TABLE users ADD COLUMN friend_code TEXT;`,
  `ALTER TABLE users ADD COLUMN equipped_frame TEXT NOT NULL DEFAULT 'classic';`,
  `ALTER TABLE users ADD COLUMN equipped_rack TEXT NOT NULL DEFAULT 'classic';`,
  `ALTER TABLE users ADD COLUMN owned_items TEXT NOT NULL DEFAULT '["frame:classic","rack:classic"]';`,
  `ALTER TABLE users ADD COLUMN xp INTEGER NOT NULL DEFAULT 0;`,
  `ALTER TABLE users ADD COLUMN level INTEGER NOT NULL DEFAULT 1;`,
  `ALTER TABLE users ADD COLUMN daily_streak INTEGER NOT NULL DEFAULT 0;`,
  `ALTER TABLE users ADD COLUMN claimed_level_rewards TEXT NOT NULL DEFAULT '[]';`,
]) {
  try {
    db.exec(sql);
  } catch (_) {}
}

function generateFriendCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '51';
  for (let i = 0; i < 4; i++) {
    code += chars[Math.floor(Math.random() * chars.length)];
  }
  return code;
}

function computeLevelInfo(xpValue) {
  const xp = Math.max(0, Number(xpValue) || 0);
  const thresholds = [0, 100, 250, 500, 900, 1500];
  let level = 1;
  let currentFloor = 0;
  let nextThreshold = 100;

  if (xp >= 1500) {
    const extra = Math.floor((xp - 1500) / 600);
    level = 6 + extra;
    currentFloor = 1500 + extra * 600;
    nextThreshold = currentFloor + 600;
  } else {
    for (let i = thresholds.length - 1; i >= 0; i--) {
      if (xp >= thresholds[i]) {
        level = i + 1;
        currentFloor = thresholds[i];
        nextThreshold = thresholds[i + 1] || 1500;
        break;
      }
    }
  }

  const titles = ['Çırak', 'Kalfa', 'Usta', 'Kıdemli Usta', 'Taydepti Ustası', '51 Efsanesi'];
  const rankTitle = titles[Math.min(level - 1, titles.length - 1)];

  return { level, xp, currentFloor, nextThreshold, rankTitle };
}

function randomPresetAvatar() {
  const idx = Math.floor(Math.random() * AVATAR_PRESET_COUNT);
  return `preset:${idx}`;
}

function parseJsonArray(raw, fallback = []) {
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : fallback;
  } catch (_) {
    return fallback;
  }
}

function ensureFriendCode(row) {
  if (row && !row.friend_code) {
    const code = generateFriendCode();
    try {
      db.prepare('UPDATE users SET friend_code = ? WHERE id = ?').run(code, row.id);
      row.friend_code = code;
    } catch (_) {}
  }
  return row;
}

function sanitizeUser(row) {
  if (!row) return null;
  ensureFriendCode(row);
  const lvl = computeLevelInfo(row.xp || 0);
  return {
    id: row.id,
    email: row.email,
    username: row.username,
    avatar: row.avatar || 'preset:0',
    friendCode: row.friend_code || '51TAY1',
    equippedFrame: row.equipped_frame || 'classic',
    equippedRack: row.equipped_rack || 'classic',
    ownedItems: parseJsonArray(row.owned_items, ['frame:classic', 'rack:classic']),
    balance: row.balance,
    xp: lvl.xp,
    level: lvl.level,
    rankTitle: lvl.rankTitle,
    nextLevelXp: lvl.nextThreshold,
    currentLevelXp: lvl.currentFloor,
    gamesPlayed: row.games_played,
    gamesWon: row.games_won,
    dailyStreak: row.daily_streak || 0,
    lastDailyBonus: row.last_daily_bonus || 0,
    claimedLevelRewards: parseJsonArray(row.claimed_level_rewards, []),
    createdAt: row.created_at,
  };
}

function ensureAdminBalanceIfNeeded() {
  const row = db.prepare('SELECT id, balance FROM users WHERE LOWER(email) = ?').get(ADMIN_EMAIL);
  if (!row) return;
  const alreadySeeded = db.prepare("SELECT 1 FROM transactions WHERE user_id = ? AND type = 'admin_bonus'").get(row.id);
  if (alreadySeeded) return;
  if (row.balance < ADMIN_STARTING_BALANCE) {
    const diff = ADMIN_STARTING_BALANCE - row.balance;
    const now = Date.now();
    db.exec('BEGIN');
    try {
      db.prepare('UPDATE users SET balance = ? WHERE id = ?').run(ADMIN_STARTING_BALANCE, row.id);
      db.prepare(`
        INSERT INTO transactions (id, user_id, amount, type, description, created_at)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(uuidv4(), row.id, diff, 'admin_bonus', 'Admin başlangıç bakiyesi (1.000.000 Çip)', now);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }
}

ensureAdminBalanceIfNeeded();

function createUser({ email, username, passwordHash, avatar = null }) {
  const id = uuidv4();
  const now = Date.now();
  const normalizedEmail = email.trim().toLowerCase();
  const cleanUsername = username.trim();
  const chosenAvatar = avatar || randomPresetAvatar();
  const friendCode = generateFriendCode();
  const startBalance = normalizedEmail === ADMIN_EMAIL ? ADMIN_STARTING_BALANCE : STARTING_BALANCE;

  db.exec('BEGIN');
  try {
    db.prepare(`
      INSERT INTO users (id, email, username, password_hash, avatar, friend_code, balance, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(id, normalizedEmail, cleanUsername, passwordHash, chosenAvatar, friendCode, startBalance, now);

    db.prepare(`
      INSERT INTO transactions (id, user_id, amount, type, description, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(
      uuidv4(),
      id,
      startBalance,
      normalizedEmail === ADMIN_EMAIL ? 'admin_bonus' : 'signup_bonus',
      normalizedEmail === ADMIN_EMAIL ? 'Admin başlangıç bakiyesi (1.000.000 Çip)' : 'Hoş geldin başlangıç bakiyesi',
      now
    );

    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  return findUserById(id);
}

function findUserByEmail(email) {
  ensureAdminBalanceIfNeeded();
  const row = db.prepare('SELECT * FROM users WHERE email = ?').get(email.trim().toLowerCase());
  return row || null;
}

function findUserByEmailOrUsername(identifier) {
  ensureAdminBalanceIfNeeded();
  const clean = String(identifier || '').trim();
  if (!clean) return null;
  const byCode = db.prepare('SELECT * FROM users WHERE UPPER(friend_code) = UPPER(?)').get(clean);
  if (byCode) return byCode;
  const byEmail = db.prepare('SELECT * FROM users WHERE LOWER(email) = LOWER(?)').get(clean);
  if (byEmail) return byEmail;
  return db.prepare('SELECT * FROM users WHERE LOWER(username) = LOWER(?)').get(clean) || null;
}

function findUserById(id) {
  const row = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
  return sanitizeUser(row);
}

function updateUserAvatar(userId, avatar) {
  const clean = String(avatar || '').trim();
  if (!clean || clean.length > 350000) {
    throw new Error('Geçersiz veya çok büyük profil resmi.');
  }
  db.prepare('UPDATE users SET avatar = ? WHERE id = ?').run(clean, userId);
  return findUserById(userId);
}

function deductBalance(userId, amount, type, description) {
  if (amount <= 0) return findUserById(userId);
  const now = Date.now();
  db.exec('BEGIN');
  try {
    const user = db.prepare('SELECT balance FROM users WHERE id = ?').get(userId);
    if (!user) throw new Error('Kullanıcı bulunamadı.');
    if (user.balance < amount) {
      throw new Error(`Yetersiz çip. Gereken: ${amount}, Mevcut: ${user.balance}`);
    }
    db.prepare('UPDATE users SET balance = balance - ? WHERE id = ?').run(amount, userId);
    db.prepare(`
      INSERT INTO transactions (id, user_id, amount, type, description, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(uuidv4(), userId, -amount, type, description, now);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  return findUserById(userId);
}

function deductBalanceUpTo(userId, maxAmount, type, description) {
  const target = Math.max(0, Math.floor(Number(maxAmount) || 0));
  if (target <= 0) return { user: findUserById(userId), deducted: 0 };
  const now = Date.now();
  let actual = 0;
  db.exec('BEGIN');
  try {
    const user = db.prepare('SELECT balance FROM users WHERE id = ?').get(userId);
    if (!user) throw new Error('Kullanıcı bulunamadı.');
    actual = Math.min(user.balance, target);
    if (actual > 0) {
      db.prepare('UPDATE users SET balance = balance - ? WHERE id = ?').run(actual, userId);
      db.prepare(`
        INSERT INTO transactions (id, user_id, amount, type, description, created_at)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(uuidv4(), userId, -actual, type, description, now);
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  return { user: findUserById(userId), deducted: actual };
}

function creditBalance(userId, amount, type, description) {
  if (amount <= 0) return findUserById(userId);
  const now = Date.now();
  db.exec('BEGIN');
  try {
    const user = db.prepare('SELECT id FROM users WHERE id = ?').get(userId);
    if (!user) throw new Error('Kullanıcı bulunamadı.');
    db.prepare('UPDATE users SET balance = balance + ? WHERE id = ?').run(amount, userId);
    db.prepare(`
      INSERT INTO transactions (id, user_id, amount, type, description, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(uuidv4(), userId, amount, type, description, now);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  return findUserById(userId);
}

function transferCoins(fromUserId, toIdentifier, amount) {
  const numAmount = Math.floor(Number(amount));
  if (!Number.isFinite(numAmount) || numAmount < 50) {
    throw new Error('En az 50 çip gönderebilirsiniz.');
  }
  const recipientRow = findUserByEmailOrUsername(toIdentifier);
  if (!recipientRow) {
    throw new Error('Alıcı oyuncu bulunamadı (arkadaş kodu, e-posta veya isim kontrol edin).');
  }
  if (recipientRow.id === fromUserId) {
    throw new Error('Kendinize çip gönderemezsiniz.');
  }

  const now = Date.now();
  db.exec('BEGIN');
  try {
    const senderRow = db.prepare('SELECT id, username, balance FROM users WHERE id = ?').get(fromUserId);
    if (!senderRow) throw new Error('Gönderen hesap bulunamadı.');
    if (senderRow.balance < numAmount) {
      throw new Error(`Yetersiz çip. Mevcut bakiyeniz: ${senderRow.balance}`);
    }

    db.prepare('UPDATE users SET balance = balance - ? WHERE id = ?').run(numAmount, fromUserId);
    db.prepare('UPDATE users SET balance = balance + ? WHERE id = ?').run(numAmount, recipientRow.id);

    db.prepare(`
      INSERT INTO transactions (id, user_id, amount, type, description, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(uuidv4(), fromUserId, -numAmount, 'transfer_sent', `${recipientRow.username} oyuncusuna çip gönderildi`, now);

    db.prepare(`
      INSERT INTO transactions (id, user_id, amount, type, description, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(uuidv4(), recipientRow.id, numAmount, 'transfer_received', `${senderRow.username} oyuncusundan çip geldi`, now);

    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  return {
    sender: findUserById(fromUserId),
    recipient: findUserById(recipientRow.id),
    amount: numAmount,
  };
}

function recordMatchResult(userId, won, xpEarned = 35) {
  const row = db.prepare('SELECT xp FROM users WHERE id = ?').get(userId);
  const newXp = (row ? row.xp : 0) + Math.max(0, xpEarned);
  const lvl = computeLevelInfo(newXp);
  db.prepare(`
    UPDATE users
    SET games_played = games_played + 1,
        games_won = games_won + ?,
        xp = ?,
        level = ?
    WHERE id = ?
  `).run(won ? 1 : 0, newXp, lvl.level, userId);
  return findUserById(userId);
}

function addXp(userId, xpAmount) {
  const row = db.prepare('SELECT xp FROM users WHERE id = ?').get(userId);
  if (!row) return null;
  const newXp = (row.xp || 0) + Math.max(0, xpAmount);
  const lvl = computeLevelInfo(newXp);
  db.prepare('UPDATE users SET xp = ?, level = ? WHERE id = ?').run(newXp, lvl.level, userId);
  return findUserById(userId);
}

function getLeaderboard(limit = 50) {
  const rows = db.prepare(`
    SELECT * FROM users
    ORDER BY xp DESC, games_won DESC, balance DESC
    LIMIT ?
  `).all(limit);
  return rows.map((r, idx) => ({
    rank: idx + 1,
    ...sanitizeUser(r),
  }));
}

function claimDailyBonus(userId) {
  const now = Date.now();
  const oneDayMs = 24 * 60 * 60 * 1000;

  db.exec('BEGIN');
  try {
    const user = db.prepare('SELECT balance, last_daily_bonus, daily_streak FROM users WHERE id = ?').get(userId);
    if (!user) throw new Error('Kullanıcı bulunamadı.');
    if (now - user.last_daily_bonus < oneDayMs) {
      const hoursLeft = Math.ceil((oneDayMs - (now - user.last_daily_bonus)) / (60 * 60 * 1000));
      throw new Error(`Günlük ödül zaten alındı. ${hoursLeft} saat sonra tekrar deneyin.`);
    }
    // Reset streak if missed > 48h, otherwise advance 0..6
    const withinTwoDays = user.last_daily_bonus > 0 && (now - user.last_daily_bonus) < oneDayMs * 2;
    const nextStreak = withinTwoDays ? ((user.daily_streak || 0) % 7) + 1 : 1;
    const bonusAmount = DAILY_REWARD_SCHEDULE[nextStreak - 1];

    db.prepare('UPDATE users SET balance = balance + ?, last_daily_bonus = ?, daily_streak = ? WHERE id = ?')
      .run(bonusAmount, now, nextStreak, userId);
    db.prepare(`
      INSERT INTO transactions (id, user_id, amount, type, description, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(uuidv4(), userId, bonusAmount, 'daily_bonus', `Gün ${nextStreak} günlük ödülü`, now);
    db.exec('COMMIT');
    return { user: findUserById(userId), bonusAmount, day: nextStreak };
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

function buyShopItem(userId, itemId) {
  const item = SHOP_ITEMS.find((i) => i.id === itemId);
  if (!item) throw new Error('Ürün bulunamadı.');

  const now = Date.now();
  db.exec('BEGIN');
  try {
    const row = db.prepare('SELECT balance, owned_items FROM users WHERE id = ?').get(userId);
    if (!row) throw new Error('Kullanıcı bulunamadı.');
    const owned = parseJsonArray(row.owned_items, ['frame:classic', 'rack:classic']);
    if (owned.includes(itemId)) {
      throw new Error('Bu ürüne zaten sahipsiniz.');
    }
    if (row.balance < item.price) {
      throw new Error(`Yetersiz çip. Gereken: ${item.price}`);
    }
    owned.push(itemId);
    const col = item.category === 'rack' ? 'equipped_rack' : 'equipped_frame';
    db.prepare(`UPDATE users SET balance = balance - ?, owned_items = ?, ${col} = ? WHERE id = ?`)
      .run(item.price, JSON.stringify(owned), item.key, userId);

    db.prepare(`
      INSERT INTO transactions (id, user_id, amount, type, description, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(uuidv4(), userId, -item.price, 'shop_buy', `${item.name} satın alındı`, now);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  return findUserById(userId);
}

function equipShopItem(userId, itemId) {
  const item = SHOP_ITEMS.find((i) => i.id === itemId);
  if (!item) throw new Error('Ürün bulunamadı.');
  const row = db.prepare('SELECT owned_items FROM users WHERE id = ?').get(userId);
  if (!row) throw new Error('Kullanıcı bulunamadı.');
  const owned = parseJsonArray(row.owned_items, ['frame:classic', 'rack:classic']);
  if (!owned.includes(itemId)) {
    throw new Error('Önce bu ürünü mağazadan satın almalısınız.');
  }
  const col = item.category === 'rack' ? 'equipped_rack' : 'equipped_frame';
  db.prepare(`UPDATE users SET ${col} = ? WHERE id = ?`).run(item.key, userId);
  return findUserById(userId);
}

function claimLevelReward(userId, targetLevel) {
  const lvlNum = Number(targetLevel);
  if (!Number.isInteger(lvlNum) || lvlNum < 2 || lvlNum > 20) {
    throw new Error('Geçersiz seviye ödülü.');
  }
  const row = db.prepare('SELECT level, claimed_level_rewards FROM users WHERE id = ?').get(userId);
  if (!row) throw new Error('Kullanıcı bulunamadı.');
  if ((row.level || 1) < lvlNum) {
    throw new Error(`Bu ödül için Seviye ${lvlNum} olmalısınız.`);
  }
  const claimed = parseJsonArray(row.claimed_level_rewards, []);
  if (claimed.includes(lvlNum)) {
    throw new Error('Bu seviye ödülü zaten alındı.');
  }
  const rewardAmount = lvlNum * 1000;
  claimed.push(lvlNum);
  const now = Date.now();
  db.exec('BEGIN');
  try {
    db.prepare('UPDATE users SET balance = balance + ?, claimed_level_rewards = ? WHERE id = ?')
      .run(rewardAmount, JSON.stringify(claimed), userId);
    db.prepare(`
      INSERT INTO transactions (id, user_id, amount, type, description, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(uuidv4(), userId, rewardAmount, 'level_reward', `Seviye ${lvlNum} ödülü`, now);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  return { user: findUserById(userId), rewardAmount };
}

// --- Friends & Direct Messages ---
function sendFriendRequest(fromUserId, identifier) {
  const target = findUserByEmailOrUsername(identifier);
  if (!target) throw new Error('Oyuncu bulunamadı (arkadaş kodu veya kullanıcı adını kontrol edin).');
  if (target.id === fromUserId) throw new Error('Kendinizi arkadaş olarak ekleyemezsiniz.');

  const existing = db.prepare(`
    SELECT * FROM friends
    WHERE (user_id = ? AND friend_id = ?) OR (user_id = ? AND friend_id = ?)
  `).get(fromUserId, target.id, target.id, fromUserId);

  if (existing) {
    if (existing.status === 'accepted') throw new Error('Zaten arkadaşsınız.');
    if (existing.user_id === target.id) {
      // Mutual request -> auto accept!
      db.prepare(`UPDATE friends SET status = 'accepted' WHERE id = ?`).run(existing.id);
      return { status: 'accepted', target: sanitizeUser(target) };
    }
    throw new Error('Zaten arkadaşlık isteği gönderildi.');
  }

  db.prepare(`
    INSERT INTO friends (id, user_id, friend_id, status, created_at)
    VALUES (?, ?, ?, 'pending', ?)
  `).run(uuidv4(), fromUserId, target.id, Date.now());

  return { status: 'pending', target: sanitizeUser(target) };
}

function respondFriendRequest(userId, requesterId, accept) {
  const reqRow = db.prepare(`
    SELECT * FROM friends WHERE user_id = ? AND friend_id = ? AND status = 'pending'
  `).get(requesterId, userId);
  if (!reqRow) throw new Error('Arkadaşlık isteği bulunamadı.');

  if (accept) {
    db.prepare(`UPDATE friends SET status = 'accepted' WHERE id = ?`).run(reqRow.id);
  } else {
    db.prepare(`DELETE FROM friends WHERE id = ?`).run(reqRow.id);
  }
  return { accepted: Boolean(accept) };
}

function listFriendsAndRequests(userId) {
  const acceptedRows = db.prepare(`
    SELECT f.created_at, u.*
    FROM friends f
    JOIN users u ON u.id = CASE WHEN f.user_id = ? THEN f.friend_id ELSE f.user_id END
    WHERE (f.user_id = ? OR f.friend_id = ?) AND f.status = 'accepted'
  `).all(userId, userId, userId);

  const incomingRows = db.prepare(`
    SELECT f.id as requestId, f.created_at, u.*
    FROM friends f
    JOIN users u ON u.id = f.user_id
    WHERE f.friend_id = ? AND f.status = 'pending'
  `).all(userId);

  return {
    friends: acceptedRows.map(sanitizeUser),
    incomingRequests: incomingRows.map(sanitizeUser),
  };
}

function sendDirectMessage(senderId, receiverId, text, type = 'dm', roomId = null) {
  const clean = String(text || '').trim().slice(0, 300);
  if (!clean) throw new Error('Mesaj boş olamaz.');
  const receiver = db.prepare('SELECT id FROM users WHERE id = ?').get(receiverId);
  if (!receiver) throw new Error('Alıcı kullanıcı bulunamadı.');

  const msg = {
    id: uuidv4(),
    senderId,
    receiverId,
    text: clean,
    type,
    roomId: roomId || null,
    createdAt: Date.now(),
  };
  db.prepare(`
    INSERT INTO direct_messages (id, sender_id, receiver_id, text, type, room_id, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(msg.id, msg.senderId, msg.receiverId, msg.text, msg.type, msg.roomId, msg.createdAt);

  return msg;
}

function getDirectMessages(userId, peerId, limit = 50) {
  const rows = db.prepare(`
    SELECT id, sender_id as senderId, receiver_id as receiverId, text, type, room_id as roomId, created_at as createdAt
    FROM direct_messages
    WHERE (sender_id = ? AND receiver_id = ?) OR (sender_id = ? AND receiver_id = ?)
    ORDER BY created_at DESC
    LIMIT ?
  `).all(userId, peerId, peerId, userId, limit);
  return rows.reverse();
}

function getInboxSummary(userId) {
  const rows = db.prepare(`
    SELECT dm.id, dm.sender_id as senderId, dm.receiver_id as receiverId, dm.text, dm.type, dm.room_id as roomId, dm.created_at as createdAt,
           u.username as peerUsername, u.avatar as peerAvatar, u.equipped_frame as peerFrame, u.level as peerLevel,
           CASE WHEN dm.sender_id = ? THEN dm.receiver_id ELSE dm.sender_id END as peerId
    FROM direct_messages dm
    JOIN users u ON u.id = CASE WHEN dm.sender_id = ? THEN dm.receiver_id ELSE dm.sender_id END
    WHERE dm.sender_id = ? OR dm.receiver_id = ?
    ORDER BY dm.created_at DESC
    LIMIT 60
  `).all(userId, userId, userId, userId);

  const byPeer = new Map();
  for (const r of rows) {
    if (!byPeer.has(r.peerId)) byPeer.set(r.peerId, r);
  }
  return Array.from(byPeer.values());
}

function getTransactions(userId, limit = 20) {
  return db.prepare(`
    SELECT id, amount, type, description, created_at as createdAt
    FROM transactions
    WHERE user_id = ?
    ORDER BY created_at DESC
    LIMIT ?
  `).all(userId, limit);
}

module.exports = {
  STARTING_BALANCE,
  DAILY_REWARD_SCHEDULE,
  SHOP_ITEMS,
  computeLevelInfo,
  createUser,
  findUserByEmail,
  findUserByEmailOrUsername,
  findUserById,
  updateUserAvatar,
  deductBalance,
  deductBalanceUpTo,
  creditBalance,
  transferCoins,
  recordMatchResult,
  addXp,
  getLeaderboard,
  claimDailyBonus,
  buyShopItem,
  equipShopItem,
  claimLevelReward,
  sendFriendRequest,
  respondFriendRequest,
  listFriendsAndRequests,
  sendDirectMessage,
  getDirectMessages,
  getInboxSummary,
  getTransactions,
};
