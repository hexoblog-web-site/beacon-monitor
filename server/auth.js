'use strict';

/**
 * 管理员认证与登录限流（cookie HMAC token + timingSafeEqual 校验）
 * 从 index.js 抽出，供各 routes/* 模块共享。
 */

const crypto = require('crypto');

const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'admin123';
const COOKIE_NAME = 'lh_token';
const TOKEN_TTL = 7 * 24 * 3600 * 1000;
const SECRET = crypto
  .createHash('sha256')
  .update('beacon-monitor::' + (process.env.ADMIN_SECRET || ADMIN_PASSWORD))
  .digest();

function sign(exp) {
  return crypto.createHmac('sha256', SECRET).update('admin|' + exp).digest('base64url');
}

function issueToken() {
  const exp = Date.now() + TOKEN_TTL;
  return `${exp}.${sign(exp)}`;
}

function verifyToken(token) {
  if (!token || typeof token !== 'string') return false;
  const [expRaw, sig] = token.split('.');
  const exp = Number(expRaw);
  if (!Number.isFinite(exp) || exp < Date.now()) return false;
  const expected = sign(exp);
  const a = Buffer.from(String(sig || ''));
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function parseCookies(header) {
  const out = {};
  (header || '').split(';').forEach((pair) => {
    const idx = pair.indexOf('=');
    if (idx < 0) return;
    out[pair.slice(0, idx).trim()] = decodeURIComponent(pair.slice(idx + 1).trim());
  });
  return out;
}

function isAuthed(req) {
  return verifyToken(parseCookies(req.headers.cookie)[COOKIE_NAME]);
}

function requireAdmin(req, res, next) {
  if (isAuthed(req)) return next();
  res.status(401).json({ error: '未登录或登录已过期' });
}

const loginAttempts = new Map();
function rateLimited(ip) {
  const now = Date.now();
  const rec = loginAttempts.get(ip);
  if (!rec || now - rec.first > 10 * 60 * 1000) {
    loginAttempts.set(ip, { first: now, count: 1 });
    return false;
  }
  rec.count += 1;
  return rec.count > 10;
}

// 登录限流记录定期清理（窗口 10 分钟，过期即删），避免长期运行内存缓慢增长
const loginCleanupTimer = setInterval(() => {
  const now = Date.now();
  for (const [ip, rec] of loginAttempts) {
    if (now - rec.first > 10 * 60 * 1000) loginAttempts.delete(ip);
  }
}, 10 * 60 * 1000);
loginCleanupTimer.unref?.();

function login(req, res) {
  // 登录限流固定用 TCP 层来源地址，不受 trust proxy / XFF 伪造影响
  const ip = (req.socket && req.socket.remoteAddress) || req.ip || 'unknown';
  if (rateLimited(ip)) return res.status(429).json({ error: '尝试次数过多，请 10 分钟后再试' });

  const password = String(req.body?.password || '');
  const a = Buffer.from(password);
  const b = Buffer.from(ADMIN_PASSWORD);
  const ok = a.length === b.length && crypto.timingSafeEqual(a, b);
  if (!ok) return res.status(401).json({ error: '密码错误' });

  loginAttempts.delete(ip);
  res.cookie(COOKIE_NAME, issueToken(), {
    httpOnly: true,
    sameSite: 'lax',
    path: '/',
    maxAge: TOKEN_TTL,
    secure: req.secure,
  });
  res.json({ ok: true });
}

function logout(req, res) {
  res.clearCookie(COOKIE_NAME, { path: '/' });
  res.json({ ok: true });
}

function session(req, res) {
  res.json({ authed: isAuthed(req) });
}

module.exports = { requireAdmin, isAuthed, login, logout, session };
