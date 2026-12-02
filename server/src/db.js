const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { v4: uuidv4 } = require('uuid');

const STARTING_BALANCE = 10000;
const AVATAR_PRESET_COUNT = 12;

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
    balance INTEGER NOT NULL DEFAULT ${STARTING_BALANCE},
    xp INTEGER NOT NULL DEFAULT 0,
    level INTEGER NOT NULL DEFAULT 1,
    games_played INTEGER NOT NULL DEFAULT 0,
    games_won INTEGER NOT NULL DEFAULT 0,
    last_daily_bonus INTEGER NOT NULL DEFAULT 0,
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
`);

// Safe migrations if database already existed
for (const sql of [
  `ALTER TABLE users ADD COLUMN avatar TEXT NOT NULL DEFAULT 'preset:0';`,
  `ALTER TABLE users ADD COLUMN xp INTEGER NOT NULL DEFAULT 0;`,
  `ALTER TABLE users ADD COLUMN level INTEGER NOT NULL DEFAULT 1;`,
]) {
  try {
    db.exec(sql);
  } catch (_) {}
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

  const titles = ['Çırak', 'Kalfa', 'Usta', 'Kıdemli Usta', 'Kahve Ağası', '101 Efsanesi'];
  const rankTitle = titles[Math.min(level - 1, titles.length - 1)];

  return { level, xp, currentFloor, nextThreshold, rankTitle };
}

function randomPresetAvatar() {
  const idx = Math.floor(Math.random() * AVATAR_PRESET_COUNT);
  return `preset:${idx}`;
}

function sanitizeUser(row) {
  if (!row) return null;
  const lvl = computeLevelInfo(row.xp || 0);
  return {
    id: row.id,
    email: row.email,
    username: row.username,
    avatar: row.avatar || 'preset:0',
    balance: row.balance,
    xp: lvl.xp,
    level: lvl.level,
    rankTitle: lvl.rankTitle,
    nextLevelXp: lvl.nextThreshold,
    currentLevelXp: lvl.currentFloor,
    gamesPlayed: row.games_played,
    gamesWon: row.games_won,
    createdAt: row.created_at,
  };
}

function createUser({ email, username, passwordHash, avatar = null }) {
  const id = uuidv4();
  const now = Date.now();
  const normalizedEmail = email.trim().toLowerCase();
  const cleanUsername = username.trim();
  const chosenAvatar = avatar || randomPresetAvatar();

  db.exec('BEGIN');
  try {
    db.prepare(`
      INSERT INTO users (id, email, username, password_hash, avatar, balance, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(id, normalizedEmail, cleanUsername, passwordHash, chosenAvatar, STARTING_BALANCE, now);

    db.prepare(`
      INSERT INTO transactions (id, user_id, amount, type, description, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(uuidv4(), id, STARTING_BALANCE, 'signup_bonus', 'Hoş geldin başlangıç bakiyesi', now);

    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  return findUserById(id);
}

function findUserByEmail(email) {
  const row = db.prepare('SELECT * FROM users WHERE email = ?').get(email.trim().toLowerCase());
  return row || null;
}

function findUserByEmailOrUsername(identifier) {
  const clean = String(identifier || '').trim();
  if (!clean) return null;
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
      throw new Error(`Yetersiz bakiye. Gereken: ${amount}, Mevcut: ${user.balance}`);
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
    throw new Error('En az 50 jeton gönderebilirsiniz.');
  }
  const recipientRow = findUserByEmailOrUsername(toIdentifier);
  if (!recipientRow) {
    throw new Error('Alıcı oyuncu bulunamadı (e-posta veya oyuncu adını kontrol edin).');
  }
  if (recipientRow.id === fromUserId) {
    throw new Error('Kendinize jeton gönderemezsiniz.');
  }

  const now = Date.now();
  db.exec('BEGIN');
  try {
    const senderRow = db.prepare('SELECT id, username, balance FROM users WHERE id = ?').get(fromUserId);
    if (!senderRow) throw new Error('Gönderen hesap bulunamadı.');
    if (senderRow.balance < numAmount) {
      throw new Error(`Yetersiz jeton. Mevcut bakiyeniz: ${senderRow.balance}`);
    }

    db.prepare('UPDATE users SET balance = balance - ? WHERE id = ?').run(numAmount, fromUserId);
    db.prepare('UPDATE users SET balance = balance + ? WHERE id = ?').run(numAmount, recipientRow.id);

    db.prepare(`
      INSERT INTO transactions (id, user_id, amount, type, description, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(uuidv4(), fromUserId, -numAmount, 'transfer_sent', `${recipientRow.username} oyuncusuna jeton gönderildi`, now);

    db.prepare(`
      INSERT INTO transactions (id, user_id, amount, type, description, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(uuidv4(), recipientRow.id, numAmount, 'transfer_received', `${senderRow.username} oyuncusundan jeton geldi`, now);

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

function recordMatchResult(userId, won, xpEarned = 30) {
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
  const bonusAmount = 2500;

  db.exec('BEGIN');
  try {
    const user = db.prepare('SELECT balance, last_daily_bonus FROM users WHERE id = ?').get(userId);
    if (!user) throw new Error('Kullanıcı bulunamadı.');
    if (now - user.last_daily_bonus < oneDayMs) {
      const hoursLeft = Math.ceil((oneDayMs - (now - user.last_daily_bonus)) / (60 * 60 * 1000));
      throw new Error(`Günlük bonus zaten alındı. ${hoursLeft} saat sonra tekrar deneyin.`);
    }
    db.prepare('UPDATE users SET balance = balance + ?, last_daily_bonus = ? WHERE id = ?')
      .run(bonusAmount, now, userId);
    db.prepare(`
      INSERT INTO transactions (id, user_id, amount, type, description, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(uuidv4(), userId, bonusAmount, 'daily_bonus', 'Günlük destek bonusu', now);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  return { user: findUserById(userId), bonusAmount };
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
  computeLevelInfo,
  createUser,
  findUserByEmail,
  findUserByEmailOrUsername,
  findUserById,
  updateUserAvatar,
  deductBalance,
  creditBalance,
  transferCoins,
  recordMatchResult,
  addXp,
  getLeaderboard,
  claimDailyBonus,
  getTransactions,
};
