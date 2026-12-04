const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const db = require('./db');

const JWT_SECRET = process.env.JWT_SECRET || 'okey101-super-secret-dev-key-change-in-prod';
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function signToken(user) {
  return jwt.sign({ userId: user.id, email: user.email }, JWT_SECRET, { expiresIn: '30d' });
}

function verifyTokenString(token) {
  return jwt.verify(token, JWT_SECRET);
}

function authMiddleware(req, res, next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  if (!token) {
    return res.status(401).json({ error: 'Oturum açmanız gerekiyor.' });
  }
  try {
    const payload = verifyTokenString(token);
    const user = db.findUserById(payload.userId);
    if (!user) {
      return res.status(401).json({ error: 'Kullanıcı bulunamadı.' });
    }
    req.user = user;
    next();
  } catch (err) {
    return res.status(401).json({ error: 'Geçersiz veya süresi dolmuş oturum.' });
  }
}

const router = express.Router();

router.post('/register', async (req, res) => {
  try {
    const { email, username, password, avatar } = req.body || {};
    if (!email || !EMAIL_REGEX.test(String(email).trim())) {
      return res.status(400).json({ error: 'Geçerli bir e-posta adresi girin.' });
    }
    if (!username || String(username).trim().length < 2 || String(username).trim().length > 20) {
      return res.status(400).json({ error: 'Kullanıcı adı 2 ile 20 karakter arasında olmalıdır.' });
    }
    if (!password || String(password).length < 6) {
      return res.status(400).json({ error: 'Şifre en az 6 karakter olmalıdır.' });
    }

    const existing = db.findUserByEmail(email);
    if (existing) {
      return res.status(409).json({ error: 'Bu e-posta adresi ile zaten kayıtlı bir hesap var.' });
    }

    const passwordHash = await bcrypt.hash(String(password), 10);
    const user = db.createUser({ email, username, passwordHash, avatar });
    const token = signToken(user);

    return res.status(201).json({
      token,
      user,
      message: `Kayıt başarılı! Başlangıç hediyesi ${db.STARTING_BALANCE} Jeton hesabınıza tanımlandı.`,
    });
  } catch (err) {
    console.error('Register error:', err);
    return res.status(500).json({ error: 'Kayıt sırasında sunucu hatası oluştu.' });
  }
});

router.post('/login', async (req, res) => {
  try {
    const { email, password } = req.body || {};
    if (!email || !password) {
      return res.status(400).json({ error: 'E-posta ve şifre gereklidir.' });
    }

    const row = db.findUserByEmail(email);
    if (!row) {
      return res.status(401).json({ error: 'E-posta veya şifre hatalı.' });
    }

    const ok = await bcrypt.compare(String(password), row.password_hash);
    if (!ok) {
      return res.status(401).json({ error: 'E-posta veya şifre hatalı.' });
    }

    const user = db.findUserById(row.id);
    const token = signToken(user);
    return res.json({ token, user });
  } catch (err) {
    console.error('Login error:', err);
    return res.status(500).json({ error: 'Giriş sırasında sunucu hatası oluştu.' });
  }
});

router.get('/me', authMiddleware, (req, res) => {
  const transactions = db.getTransactions(req.user.id, 15);
  res.json({ user: req.user, transactions });
});

router.post('/daily-bonus', authMiddleware, (req, res) => {
  try {
    const result = db.claimDailyBonus(req.user.id);
    res.json({
      user: result.user,
      bonusAmount: result.bonusAmount,
      day: result.day,
      message: `${result.day}. Gün ödülü: +${result.bonusAmount} Çip hesabınıza eklendi!`,
    });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.post('/level-reward', authMiddleware, (req, res) => {
  try {
    const { level } = req.body || {};
    const result = db.claimLevelReward(req.user.id, level);
    res.json({
      user: result.user,
      rewardAmount: result.rewardAmount,
      message: `Seviye ${level} ödülü: +${result.rewardAmount} Çip alındı!`,
    });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.get('/shop', authMiddleware, (_req, res) => {
  res.json({ items: db.SHOP_ITEMS });
});

router.post('/shop/buy', authMiddleware, (req, res) => {
  try {
    const { itemId } = req.body || {};
    const user = db.buyShopItem(req.user.id, itemId);
    res.json({ user, message: 'Ürün satın alındı ve kuşanıldı!' });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.post('/shop/equip', authMiddleware, (req, res) => {
  try {
    const { itemId } = req.body || {};
    const user = db.equipShopItem(req.user.id, itemId);
    res.json({ user, message: 'Görünüm güncellendi!' });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.post('/avatar', authMiddleware, (req, res) => {
  try {
    const { avatar } = req.body || {};
    const user = db.updateUserAvatar(req.user.id, avatar);
    res.json({ user, message: 'Profil resmi güncellendi.' });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

module.exports = {
  router,
  authMiddleware,
  verifyTokenString,
};
