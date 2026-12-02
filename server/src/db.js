const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { v4: uuidv4 } = require('uuid');

const STARTING_BALANCE = 10000;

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
    balance INTEGER NOT NULL DEFAULT ${STARTING_BALANCE},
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

function sanitizeUser(row) {
  if (!row) return null;
  return {
    id: row.id,
    email: row.email,
    username: row.username,
    balance: row.balance,
    gamesPlayed: row.games_played,
    gamesWon: row.games_won,
    createdAt: row.created_at,
  };
}

function createUser({ email, username, passwordHash }) {
  const id = uuidv4();
  const now = Date.now();
  const normalizedEmail = email.trim().toLowerCase();
  const cleanUsername = username.trim();

  db.exec('BEGIN');
  try {
    db.prepare(`
      INSERT INTO users (id, email, username, password_hash, balance, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(id, normalizedEmail, cleanUsername, passwordHash, STARTING_BALANCE, now);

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

function findUserById(id) {
  const row = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
  return sanitizeUser(row);
}

function deductBalance(userId, amount, type, description) {
  if (amount <= 0) return findUserById(userId);
  const now = Date.now();
  db.exec('BEGIN');
  try {
    const user = db.prepare('SELECT balance FROM users WHERE id = ?').get(userId);
    if (!user) {
      throw new Error('Kullanıcı bulunamadı.');
    }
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
    if (!user) {
      throw new Error('Kullanıcı bulunamadı.');
    }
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

function recordMatchResult(userId, won) {
  db.prepare(`
    UPDATE users
    SET games_played = games_played + 1,
        games_won = games_won + ?
    WHERE id = ?
  `).run(won ? 1 : 0, userId);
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
  createUser,
  findUserByEmail,
  findUserById,
  deductBalance,
  creditBalance,
  recordMatchResult,
  claimDailyBonus,
  getTransactions,
};
