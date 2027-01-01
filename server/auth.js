'use strict';

/**
 * 管理员认证与登录限流（cookie HMAC token + timingSafeEqual 校验）
 * 从 index.js 抽出，供各 routes/* 模块共享。
 *
 * 安全要点：
 *   - 未设置 ADMIN_PASSWORD 时不再回落到内置固定密码，而是生成随机密码并持久化到 DATA_DIR/admin-password.txt
 *   - 令牌带会话版本（settings.session_epoch 落库），退出登录后旧令牌立即失效，重启服务也不恢复
 *   - 登录限流落 SQLite（login_fail 表），重启进程不会清零
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const db = require('./db');
const { clientIp } = require('./ip-trust');

function resolvePassword() {
  const fromEnv = process.env.ADMIN_PASSWORD;
  if (fromEnv && String(fromEnv).trim()) {
    const pw = String(fromEnv);
    if (pw === 'admin123' || pw === 'change-this-password') {
      console.warn('[auth] ⚠️  ADMIN_PASSWORD 仍是已知弱密码，请修改 .env 后重启服务');
    }
    return pw;
  }
  const file = path.join(db.DATA_DIR, 'admin-password.txt');
  try {
    const saved = fs.readFileSync(file, 'utf8').trim();
    if (saved.length >= 8) return saved;
  } catch {
    /* 首次启动还没有密码文件 */
  }
  const generated = crypto.randomBytes(9).toString('base64url'); // 12 位
  try {
    fs.mkdirSync(db.DATA_DIR, { recursive: true });
    fs.writeFileSync(file, generated + '\n', { mode: 0o600 });
    fs.chmodSync(file, 0o600);
    console.warn(`[auth] 未设置 ADMIN_PASSWORD，已生成随机后台密码并保存到 ${file}`);
    console.warn(`[auth] 本次后台密码：${generated}（登录后可在 .env 中改为自己的密码）`);
  } catch (err) {
    console.warn('[auth] 未设置 ADMIN_PASSWORD 且无法写入密码文件，本次随机密码：', generated, err.message);
  }
  return generated;
}

const ADMIN_PASSWORD = resolvePassword();
const COOKIE_NAME = 'lh_token';
const TOKEN_TTL = 7 * 24 * 3600 * 1000;
const SECRET = crypto
  .createHash('sha256')
  .update('beacon-monitor::' + (process.env.ADMIN_SECRET || ADMIN_PASSWORD))
  .digest();

function currentEpoch() {
  try {
    return String(db.getSetting('session_epoch', '0') || '0');
  } catch {
    return '0';
  }
}

function bumpEpoch() {
  try {
    const next = String(Number(currentEpoch() || '0') + 1);
    db.setSetting('session_epoch', next);
    return next;
  } catch {
    return null;
  }
}

function sign(exp, epoch) {
  return crypto.createHmac('sha256', SECRET).update('admin|' + exp + '|' + epoch).digest('base64url');
}

function issueToken() {
  const exp = Date.now() + TOKEN_TTL;
  const epoch = currentEpoch();
  return `${exp}.${epoch}.${sign(exp, epoch)}`;
}

function verifyToken(token) {
  if (!token || typeof token !== 'string') return false;
  const parts = token.split('.');
  if (parts.length !== 3) return false;
  const [expRaw, epoch, sig] = parts;
  const exp = Number(expRaw);
  if (!Number.isFinite(exp) || exp < Date.now()) return false;
  if (epoch !== currentEpoch()) return false; // 已退出登录 / 会话版本已更新
  const expected = sign(expRaw, epoch);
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

// ---------- 登录限流（落库，重启不清零） ----------
const FAIL_WINDOW_MS = 10 * 60 * 1000;
const IP_LIMIT = 10;
const GLOBAL_LIMIT = 300;

let failStmts = null;
function stmts() {
  if (!failStmts) {
    failStmts = {
      get: db.db.prepare('SELECT first, count FROM login_fail WHERE k = ?'),
      put: db.db.prepare(
        'INSERT INTO login_fail (k, first, count) VALUES (?, ?, 1) ON CONFLICT(k) DO UPDATE SET first = excluded.first, count = 1'
      ),
      inc: db.db.prepare('UPDATE login_fail SET count = count + 1 WHERE k = ?'),
      del: db.db.prepare('DELETE FROM login_fail WHERE k = ?'),
      prune: db.db.prepare('DELETE FROM login_fail WHERE first < ?'),
    };
  }
  return failStmts;
}

function bumpFail(key, limit) {
  const now = Date.now();
  const s = stmts();
  const row = s.get.get(key);
  if (!row || now - row.first > FAIL_WINDOW_MS) {
    s.put.run(key, now);
    return false;
  }
  s.inc.run(key);
  return row.count + 1 > limit;
}

function clearFail(key) {
  try {
    stmts().del.run(key);
  } catch {
    /* 清理失败不影响登录 */
  }
}

const failCleanupTimer = setInterval(() => {
  try {
    stmts().prune.run(Date.now() - FAIL_WINDOW_MS);
  } catch {
    /* 忽略 */
  }
}, FAIL_WINDOW_MS);
failCleanupTimer.unref?.();

function login(req, res) {
  // 按真实访客 IP 限流：本机反代场景由 ip-trust 自动解析出真实来源，
  // 不再共用 TCP 层代理地址导致「一人输错、全站被锁」。
  const ip = clientIp(req) || 'unknown';
  if (bumpFail('ip:' + ip, IP_LIMIT)) {
    return res.status(429).json({ error: '尝试次数过多，请 10 分钟后再试' });
  }

  const password = String(req.body?.password || '');
  const a = Buffer.from(password);
  const b = Buffer.from(ADMIN_PASSWORD);
  const ok = a.length === b.length && crypto.timingSafeEqual(a, b);
  if (!ok) {
    if (bumpFail('global', GLOBAL_LIMIT)) {
      return res.status(429).json({ error: '登录失败次数过多，请稍后再试' });
    }
    return res.status(401).json({ error: '密码错误' });
  }

  clearFail('ip:' + ip);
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
  // 会话版本 +1：所有已签发令牌（含本机其它浏览器）立即失效
  bumpEpoch();
  res.clearCookie(COOKIE_NAME, { path: '/' });
  res.json({ ok: true });
}

function session(req, res) {
  res.json({ authed: isAuthed(req) });
}

module.exports = { requireAdmin, isAuthed, login, logout, session };
