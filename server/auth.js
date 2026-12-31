'use strict';

/**
 * 管理员认证与登录限流（cookie HMAC token + timingSafeEqual 校验）
 * 从 index.js 抽出，供各 routes/* 模块共享。
 */

const crypto = require('crypto');
const { clientIp } = require('./ip-trust');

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
    const raw = pair.slice(idx + 1).trim();
    let val = raw;
    try {
      val = decodeURIComponent(raw);
    } catch {
      /* 畸形百分号编码保持原样，避免 500 */
    }
    out[pair.slice(0, idx).trim()] = val;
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

// 全站失败上限：防分布式爆破（正常管理员不会触发；成功后不计入失败）
let globalFail = { first: 0, count: 0 };
function globalFailExceeded() {
  const now = Date.now();
  if (!globalFail.first || now - globalFail.first > 10 * 60 * 1000) {
    globalFail = { first: now, count: 0 };
  }
  globalFail.count += 1;
  return globalFail.count > 300;
}

function login(req, res) {
  // 按真实访客 IP 限流：反代 / Docker 场景由 ip-trust 自动解析出真实来源，
  // 不再共用 TCP 层代理地址导致「一人输错、全站被锁」。
  const ip = clientIp(req) || 'unknown';
  if (rateLimited(ip)) return res.status(429).json({ error: '尝试次数过多，请 10 分钟后再试' });

  const password = String(req.body?.password || '');
  const a = Buffer.from(password);
  const b = Buffer.from(ADMIN_PASSWORD);
  const ok = a.length === b.length && crypto.timingSafeEqual(a, b);
  if (!ok) {
    if (globalFailExceeded()) {
      return res.status(429).json({ error: '登录失败次数过多，请稍后再试' });
    }
    return res.status(401).json({ error: '密码错误' });
  }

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
