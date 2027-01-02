'use strict';

/**
 * 友链站点统一探测（巡检 / 单条检测 / 测速共用）
 *
 * 返回：
 *   site             'ok' | 'down'
 *   siteError        down：失败原因；ok：HTTP 非 2xx 的提示（如反爬 403），正常为 null
 *   httpStatus       最终响应状态码
 *   finalUrl         跟随跳转后的地址
 *   speedMs          首页响应耗时（毫秒）
 *   mutual           是否互链（true / false / null=未填本站域名）
 *   certDays / certExpiresAt
 *
 * 判定原则：
 *   - 只要拿到 HTTP 响应（含 401/402/403/429/503）就算可达，原因如实写进 siteError，不判无法访问
 *   - 网络失败 / 超时重试（默认 2 次，退避 0.5s / 1.5s）后仍失败才判 down，避免慢站偶发抖动被误报
 *   - 证书与互链都按跟随跳转后的最终地址检查
 *   - 互链页：先看首页，再从首页找友链入口，最后按常见路径兜底
 */

const feed = require('./feed');
const { getCertInfo } = require('./checker');

const UA =
  'Mozilla/5.0 (compatible; BeaconMonitor/1.0; +https://github.com/hexoblog-web-site/beacon-monitor)';

const DEFAULT_TIMEOUT_MS = 12000;
const DEFAULT_RETRIES = 2;
const DEFAULT_RETRY_DELAYS = [500, 1500];
const MAX_REDIRECTS = 4;
const FRIEND_TIMEOUT_MS = 7000;
const MAX_BODY_BYTES = 512 * 1024;

/** 常见主题的友链页路径（从首页找不到入口时兜底） */
const FRIEND_PAGE_PATHS = [
  '/links/',
  '/friends/',
  '/link/',
  '/friend/',
  '/links.html',
  '/friends.html',
  '/link/index.html',
  '/links/index.html',
  '/friendlinks/',
  '/blogroll/',
];
const FRIEND_PAGE_MAX = 4;
const REDIRECT_STATUS = new Set([301, 302, 303, 307, 308]);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function stripHost(raw) {
  return String(raw || '')
    .replace(/^https?:\/\//i, '')
    .replace(/^www\./i, '')
    .replace(/\/.*$/, '')
    .toLowerCase();
}

function allowPrivateFetch() {
  return process.env.ALLOW_PRIVATE_FETCH === '1';
}

/** 读取响应体（最多 512 KB，够覆盖首页 / 友链页的 <a> 与文本） */
async function readLimited(res, maxBytes = MAX_BODY_BYTES) {
  if (!res.body) return '';
  const reader = res.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value && value.length) {
        if (total < maxBytes) {
          const slice = value.length > maxBytes - total ? value.subarray(0, maxBytes - total) : value;
          chunks.push(Buffer.from(slice));
          total += slice.length;
        }
        if (total >= maxBytes) {
          try {
            await reader.cancel();
          } catch {
            /* 已取消 */
          }
          break;
        }
      }
    }
  } catch {
    /* 读 body 中途断开：保留已读部分 */
  }
  return Buffer.concat(chunks).toString('utf8');
}

/**
 * 请求一次（手动跟随 3xx，每一跳重新过 SSRF 校验）
 * 返回 { status, url, body, elapsedMs }
 */
async function requestOnce(url, { timeoutMs = DEFAULT_TIMEOUT_MS, redirects = MAX_REDIRECTS } = {}) {
  let current = url;
  const started = Date.now();
  for (let depth = 0; depth <= redirects; depth += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      if (!allowPrivateFetch()) await feed.assertPublicHost(current);
      const res = await fetch(current, {
        redirect: 'manual',
        signal: controller.signal,
        headers: {
          'user-agent': UA,
          accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        },
      });
      if (REDIRECT_STATUS.has(res.status) && res.headers.get('location')) {
        res.body?.cancel().catch(() => {});
        let next;
        try {
          next = new URL(res.headers.get('location'), current);
        } catch {
          const err = new Error('重定向地址不合法');
          err.code = 'UNSAFE_REDIRECT';
          throw err;
        }
        if (next.protocol !== 'http:' && next.protocol !== 'https:') {
          const err = new Error('重定向地址不合法');
          err.code = 'UNSAFE_REDIRECT';
          throw err;
        }
        current = next.toString();
        continue;
      }
      const body = await readLimited(res);
      return { status: res.status, url: current, body, elapsedMs: Date.now() - started };
    } finally {
      clearTimeout(timer);
    }
  }
  const err = new Error('重定向次数过多');
  err.code = 'TOO_MANY_REDIRECTS';
  throw err;
}

/** 把网络 / TLS / DNS 错误归类成稳定的错误码 + 用户看得懂的短原因（不再依赖调用方匹配中文文案） */
function classifyError(err, timeoutMs) {
  const cause = err && err.cause;
  const code = String((cause && cause.code) || (err && err.code) || '');
  const msg = String((cause && cause.message) || (err && err.message) || '');
  const all = `${code} ${msg}`;
  if (
    (err && (err.name === 'AbortError' || err.name === 'TimeoutError')) ||
    /ABORT_ERR|UND_ERR_ABORTED|aborted/i.test(all)
  ) {
    const secs = timeoutMs >= 1000 ? `${Math.round(timeoutMs / 1000)} 秒` : `${timeoutMs} 毫秒`;
    return { code: 'TIMEOUT', message: `请求超时（${secs}）` };
  }
  if (err && err.code === 'SSRF_BLOCKED') {
    if (/无法解析目标域名/.test(msg)) return { code: 'DNS_FAILED', message: '域名解析失败' };
    return { code: 'PRIVATE_ADDRESS', message: '地址指向内网或保留地址' };
  }
  if (/ENOTFOUND|EAI_AGAIN/i.test(all)) return { code: 'DNS_FAILED', message: '域名解析失败' };
  if (/ECONNREFUSED/i.test(all)) return { code: 'REFUSED', message: '连接被拒绝' };
  if (/CERT_HAS_EXPIRED|certificate has expired/i.test(all)) {
    return { code: 'TLS_EXPIRED', message: 'HTTPS 证书已过期' };
  }
  if (/CERT|SELF_SIGNED|UNABLE_TO_VERIFY|ERR_TLS|altnames/i.test(all)) {
    return { code: 'TLS_INVALID', message: 'HTTPS 证书不受信任' };
  }
  if (/ECONNRESET|EPIPE|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|UND_ERR_SOCKET|other side closed|closed/i.test(all)) {
    return { code: 'RESET', message: '连接被重置' };
  }
  if (err && err.code === 'TOO_MANY_REDIRECTS') {
    return { code: 'TOO_MANY_REDIRECTS', message: '重定向次数过多' };
  }
  if (err && err.code === 'UNSAFE_REDIRECT') {
    return { code: 'UNSAFE_REDIRECT', message: '重定向地址不合法' };
  }
  return { code: 'UNKNOWN', message: '无法连接到对方站点' };
}

function describeError(err, timeoutMs) {
  return classifyError(err, timeoutMs).message;
}

/** HTTP 非 2xx 提示（可达但状态不寻常，不算异常，只如实写原因） */
function httpHint(status) {
  if (status >= 200 && status < 400) return '';
  if (status === 401) return 'HTTP 401（需要登录访问）';
  if (status === 402) return 'HTTP 402（对方站点已停用或需付费）';
  if (status === 403) return 'HTTP 403（疑似反爬拦截）';
  if (status === 429) return 'HTTP 429（请求过于频繁，疑似限流）';
  if (status === 503) return 'HTTP 503（对方服务暂时不可用）';
  if (status >= 500) return `HTTP ${status}（对方服务异常）`;
  return `HTTP ${status}`;
}

/** 首页探测：失败重试（网络错误 / 超时），拿到任何 HTTP 响应即算成功 */
async function probeHome(origin, opts = {}) {
  const timeoutMs = Number(opts.timeoutMs) > 0 ? Number(opts.timeoutMs) : DEFAULT_TIMEOUT_MS;
  const retries = Number.isInteger(opts.retries) && opts.retries >= 0 ? opts.retries : DEFAULT_RETRIES;
  const delays = Array.isArray(opts.retryDelays) ? opts.retryDelays : DEFAULT_RETRY_DELAYS;
  let lastErr = null;
  let attempts = 0;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    attempts += 1;
    const started = Date.now();
    try {
      const r = await requestOnce(origin + '/', { timeoutMs });
      return {
        ok: true,
        status: r.status,
        url: r.url,
        body: r.body,
        speedMs: Date.now() - started,
        attempts,
      };
    } catch (err) {
      lastErr = err;
      if (err && err.code === 'SSRF_BLOCKED') break;
      if (attempt < retries) await sleep(Number(delays[Math.min(attempt, delays.length - 1)]) || 0);
    }
  }
  const reason = classifyError(lastErr, timeoutMs);
  return { ok: false, error: reason.message, errorCode: reason.code, attempts };
}

/** 证书：只读 TLS 有效期，失败返回 null 不影响可达性 */
async function certFor(origin) {
  try {
    const cert = await getCertInfo(origin + '/');
    if (cert && Number.isFinite(Number(cert.days))) {
      return { days: Number(cert.days), expiresAt: cert.expiresAt || null };
    }
  } catch {
    /* 证书查询失败不影响站点可达性 */
  }
  return { days: null, expiresAt: null };
}

/** 从首页 HTML 找友链入口链接，返回同站候选页 URL 列表 */
function discoverFriendPages(homeHtml, origin) {
  const out = [];
  const seen = new Set();
  const add = (href) => {
    if (/\.(?:css|js|mjs|png|jpe?g|gif|svg|webp|ico|woff2?|ttf|map|json)(?:\?|$)/i.test(href)) return;
    let u;
    try {
      u = new URL(href, origin + '/');
    } catch {
      return;
    }
    if (!/^https?:$/.test(u.protocol)) return;
    if (u.origin !== origin) return;
    if (seen.has(u.href)) return;
    seen.add(u.href);
    out.push(u.href);
  };
  const html = String(homeHtml || '');
  const re = /<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  let m;
  let found = 0;
  while ((m = re.exec(html)) && found < FRIEND_PAGE_MAX) {
    const href = m[1];
    const text = String(m[2] || '').replace(/<[^>]+>/g, ' ').trim();
    if (!/(friend|links?|blogroll|友链|友情链接|伙伴)/i.test(`${href} ${text}`)) continue;
    let u;
    try {
      u = new URL(href, origin + '/');
    } catch {
      continue;
    }
    if (!/^https?:$/.test(u.protocol) || u.origin !== origin) continue;
    if (u.pathname === '/' || u.pathname === '/index.html') continue;
    add(href);
    found += 1;
  }
  for (const p of FRIEND_PAGE_PATHS) add(p);
  return out;
}

/** 互链检测：首页 → 首页发现的友链入口 → 常见友链路径 */
async function detectMutual(origin, homeHtml, myHost, timeoutMs = FRIEND_TIMEOUT_MS) {
  const bare = stripHost(myHost);
  if (!bare) return null;
  if (String(homeHtml || '').toLowerCase().includes(bare)) return true;
  const candidates = discoverFriendPages(homeHtml, origin);
  for (const page of candidates) {
    try {
      const r = await requestOnce(page, { timeoutMs, redirects: 2 });
      if (String(r.body || '').toLowerCase().includes(bare)) return true;
    } catch {
      /* 换下一个候选页 */
    }
  }
  return false;
}

/**
 * 探测一个友链站点
 * @param {string} siteUrl
 * @param {object} opts { myHost, speedOnly, timeoutMs, retries, retryDelays }
 */
async function probeSite(siteUrl, opts = {}) {
  const myHost = opts.myHost || '';
  const speedOnly = Boolean(opts.speedOnly);
  let origin;
  try {
    origin = new URL(siteUrl).origin;
  } catch {
    return {
      site: 'down',
      siteError: '地址不合法',
      httpStatus: null,
      finalUrl: null,
      speedMs: null,
      mutual: null,
      certDays: null,
      certExpiresAt: null,
      attempts: 0,
    };
  }

  const home = await probeHome(origin, opts);
  if (!home.ok) {
    const cert = speedOnly ? { days: null, expiresAt: null } : await certFor(origin);
    return {
      site: 'down',
      siteError: home.error,
      httpStatus: null,
      finalUrl: null,
      speedMs: null,
      mutual: null,
      certDays: cert.days,
      certExpiresAt: cert.expiresAt,
      attempts: home.attempts,
    };
  }

  const hint = httpHint(home.status);
  if (speedOnly) {
    return {
      site: 'ok',
      siteError: hint || null,
      httpStatus: home.status,
      finalUrl: home.url,
      speedMs: home.speedMs,
      mutual: null,
      certDays: null,
      certExpiresAt: null,
      attempts: home.attempts,
    };
  }

  let finalOrigin = origin;
  try {
    finalOrigin = new URL(home.url).origin;
  } catch {
    /* 保持原 origin */
  }
  const timeoutMs = Number(opts.timeoutMs) > 0 ? Number(opts.timeoutMs) : DEFAULT_TIMEOUT_MS;
  const [cert, mutual] = await Promise.all([
    certFor(finalOrigin),
    detectMutual(finalOrigin, home.body, myHost, Math.min(FRIEND_TIMEOUT_MS, timeoutMs)).catch(() => null),
  ]);

  return {
    site: 'ok',
    siteError: hint || null,
    httpStatus: home.status,
    finalUrl: home.url,
    speedMs: home.speedMs,
    mutual,
    certDays: cert.days,
    certExpiresAt: cert.expiresAt,
    attempts: home.attempts,
  };
}

module.exports = {
  probeSite,
  probeHome,
  detectMutual,
  discoverFriendPages,
  describeError,
  classifyError,
  httpHint,
  stripHost,
  FRIEND_PAGE_PATHS,
  DEFAULT_TIMEOUT_MS,
  DEFAULT_RETRIES,
};
