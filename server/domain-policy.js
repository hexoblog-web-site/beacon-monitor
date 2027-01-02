'use strict';

/**
 * 友链域名准入与真实性校验
 *
 * 供两个公开入口共用同一套规则：
 *   - GET  /api/e/site-info     填域名自动检索站点信息
 *   - POST /api/e/friend-apply  填完信息点击提交申请
 *
 * 校验分三层：
 *   1. 静态格式：必须 http(s)、完整主机名；生产环境拒绝 IP 字面量
 *   2. 免费域名：拒绝免费二级域名（github.io / vercel.app …）与免费顶级域（.tk / .ml …）
 *   3. 真实可达：域名能解析到公网地址，且首页能拿到 HTTP 响应（复用 link-probe）
 *
 * 自托管内网场景可设 ALLOW_PRIVATE_FETCH=1 放开内网与 IP（与 feed.js 规则一致）。
 */

const net = require('node:net');
const feed = require('./feed');
const linkProbe = require('./link-probe');
const { createGate } = require('./gate');

// ---------- 对外探测的稳定性边界 ----------
// 域名校验与站点信息识别都由公开流量触发，必须限制同时打出去的网络请求总量，
// 否则并发提交会耗尽连接 / 内存，甚至把对方站点打挂。
const LIVE_CONCURRENCY = 4;
const LIVE_MAX_QUEUE = 32;
const LIVE_WAIT_TIMEOUT_MS = 8000;
const VERIFY_CACHE_TTL_MS = 5 * 60 * 1000;
const VERIFY_CACHE_MAX = 200;
const liveGate = createGate({
  concurrency: LIVE_CONCURRENCY,
  maxQueue: LIVE_MAX_QUEUE,
  waitTimeoutMs: LIVE_WAIT_TIMEOUT_MS,
});
/** 成功校验结果短时缓存：key 为归一化后的站点 URL，值是完整校验结果 */
const verifyCache = new Map();

function cacheGet(key) {
  const hit = verifyCache.get(key);
  if (!hit) return null;
  if (hit.expires <= Date.now()) {
    verifyCache.delete(key);
    return null;
  }
  // 命中后移到队尾（LRU），保证热点站点不会先被淘汰
  verifyCache.delete(key);
  verifyCache.set(key, hit);
  return { ...hit.value };
}

function cacheSet(key, value) {
  if (verifyCache.size >= VERIFY_CACHE_MAX) {
    const oldest = verifyCache.keys().next().value;
    if (oldest !== undefined) verifyCache.delete(oldest);
  }
  verifyCache.set(key, { value: { ...value }, expires: Date.now() + VERIFY_CACHE_TTL_MS });
}

function clearDomainCache() {
  verifyCache.clear();
}

/** 免费二级域名 / 免费托管 / 免费动态域名 / 免费隧道 / 通配解析域名 */
const FREE_HOST_SUFFIXES = Object.freeze([
  // 免费静态托管与建站平台子域
  'github.io',
  'gitee.io',
  'gitlab.io',
  'bitbucket.io',
  'codeberg.page',
  'vercel.app',
  'now.sh',
  'netlify.app',
  'pages.dev',
  'workers.dev',
  'web.app',
  'firebaseapp.com',
  'herokuapp.com',
  'onrender.com',
  'fly.dev',
  'glitch.me',
  'replit.app',
  'repl.co',
  'surge.sh',
  'neocities.org',
  'webflow.io',
  'gitbook.io',
  'readthedocs.io',
  'readthedocs.org',
  'notion.site',
  'hashnode.dev',
  'substack.com',
  'blogspot.com',
  'blogger.com',
  'wordpress.com',
  'tumblr.com',
  'wixsite.com',
  'weebly.com',
  'jimdofree.com',
  'hatenablog.com',
  'ameblo.jp',
  '000webhostapp.com',
  'infinityfreeapp.com',
  'epizy.com',
  'byethost.com',
  'altervista.org',
  'mystrikingly.com',
  'fandom.com',
  // 免费动态域名 / 免费二级域名
  'duckdns.org',
  'no-ip.org',
  'no-ip.com',
  'no-ip.biz',
  'ddns.net',
  'dynv6.net',
  'hopto.org',
  'zapto.org',
  'sytes.net',
  'servebeer.com',
  'servehttp.com',
  'myftp.org',
  'myvnc.com',
  'bounceme.net',
  'ignorelist.com',
  '3utilities.com',
  'ddnss.de',
  'dyndns.org',
  'freeddns.org',
  'freemyip.com',
  'mooo.com',
  'chickenkiller.com',
  'crabdance.com',
  'afraid.org',
  'eu.org',
  'us.kg',
  'pp.ua',
  'is-a.dev',
  'js.org',
  // 免费内网穿透 / 临时隧道
  'ngrok.io',
  'ngrok-free.app',
  'ngrok.app',
  'trycloudflare.com',
  'loca.lt',
  'serveo.net',
  'localhost.run',
  'cpolar.top',
  'natapp.cc',
  'natapp.cn',
  // 通配解析 / 本地测试域名
  'nip.io',
  'sslip.io',
  'xip.io',
  'localtest.me',
  'lvh.me',
]);

/** 免费注册的顶级域名 */
const FREE_TLDS = Object.freeze(['tk', 'ml', 'ga', 'cf', 'gq']);

function policyError(message, code, field) {
  const err = new Error(message);
  err.code = code;
  if (field) err.field = field;
  return err;
}

function normHost(raw) {
  return String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/\.+$/, '');
}

/** 命中免费域名规则时返回命中的后缀（顶级域带前导点），否则返回空串 */
function freeDomainMatch(host) {
  const h = normHost(host);
  if (!h) return '';
  const tld = h.split('.').pop();
  if (FREE_TLDS.includes(tld)) return `.${tld}`;
  for (const suffix of FREE_HOST_SUFFIXES) {
    if (h === suffix || h.endsWith(`.${suffix}`)) return suffix;
  }
  return '';
}

function isFreeDomain(host) {
  return Boolean(freeDomainMatch(host));
}

function validHostname(host) {
  if (!host || host.length > 253) return false;
  const labels = host.split('.');
  if (labels.length < 2) return false;
  return labels.every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label));
}

/**
 * 跳转后的域名是否仍属于同一站点：
 *   - 完全相等，或一方是另一方的子域（example.com ↔ www.example.com）→ 允许
 *   - 兄弟子域 / 其他域名 / IP 之间 → 拒绝（IP 只允许完全相同）
 * 不依赖朴素「取最后两段」判断，foo.co.uk 与 bar.co.uk 不会被误判为同站。
 */
function isSameSiteHost(a, b) {
  const x = normHost(a);
  const y = normHost(b);
  if (!x || !y) return false;
  if (x === y) return true;
  const xBare = x.replace(/^\[|\]$/g, '');
  const yBare = y.replace(/^\[|\]$/g, '');
  if (net.isIP(xBare) || net.isIP(yBare)) return false;
  return x.endsWith(`.${y}`) || y.endsWith(`.${x}`);
}

/** 准入可接受的 HTTP 状态：正常页面，或对方反爬 / 限流（站点真实存在，只是拦了机器人） */
function isAdmittedStatus(status) {
  const s = Number(status) || 0;
  return (s >= 200 && s < 300) || s === 403 || s === 429;
}

/** 首页内容是否像一页真实网页（防空响应、纯 JSON / 纯文本占位） */
function looksLikeHtml(body) {
  const sample = String(body || '').slice(0, 16384);
  return /<(?:!doctype\s+html|html|head|body|title)\b/i.test(sample);
}

/**
 * 静态准入校验（不发网络请求）。
 * 通过返回 { url, origin, host }；url 去掉末尾斜杠，与旧 normalizeInput 行为一致。
 */
function assertAllowedDomain(rawUrl) {
  const raw = String(rawUrl == null ? '' : rawUrl).trim();
  if (!raw) throw policyError('请填写站点网址', 'DOMAIN_INVALID', 'url');
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    throw policyError('站点地址格式不正确', 'DOMAIN_INVALID', 'url');
  }
  if (!/^https?:$/.test(parsed.protocol)) {
    throw policyError('只支持 http / https 地址', 'DOMAIN_INVALID', 'url');
  }
  if (parsed.username || parsed.password) {
    throw policyError('站点地址不能包含用户名或密码', 'DOMAIN_INVALID', 'url');
  }
  const host = normHost(parsed.hostname);
  if (!host) throw policyError('请填写完整的域名', 'DOMAIN_INVALID', 'url');

  const bareHost = host.replace(/^\[|\]$/g, '');
  const ipLike = net.isIP(bareHost) !== 0;
  if (ipLike && !feed.allowPrivateFetch()) {
    throw policyError('请填写域名而不是 IP 地址', 'DOMAIN_INVALID', 'url');
  }
  if (!ipLike && !validHostname(host)) {
    throw policyError('请填写完整的域名，例如 example.com', 'DOMAIN_INVALID', 'url');
  }

  const free = freeDomainMatch(host);
  if (free) {
    const kind = free.startsWith('.') ? '免费顶级域' : '免费二级域名';
    throw policyError(
      `不接受免费域名：${host}（${kind} ${free.replace(/^\./, '')}），请使用自己的独立域名`,
      'FREE_DOMAIN',
      'url'
    );
  }

  const path = parsed.pathname.replace(/\/+$/, '');
  // 用归一化后的 host 重建 origin：去掉域名末尾的点，避免 URL 与校验用的 host 不一致
  const origin = `${parsed.protocol}//${host}${parsed.port ? `:${parsed.port}` : ''}`;
  return { url: origin + path, origin, host };
}

/**
 * 完整校验：静态规则 + 真实可达 + 跳转终点仍在同一站点 + 首页确实返回可用网页。
 *
 * 顺序：
 *   1. assertAllowedDomain：格式 / 凭据 / IP / 免费域名，纯静态不发请求
 *   2. 命中成功缓存直接返回（5 分钟，最多 200 条）
 *   3. 通过有界并发闸门调用探测，避免公开流量把资源打满
 *   4. 校验失败按结构化 errorCode 归类；成功则继续校验跳转终点域名、HTTP 状态与页面内容
 *
 * 可注入 opts.probe（默认 linkProbe.probeHome）、opts.noCache 供测试使用。
 */
async function verifyLiveDomain(rawUrl, opts = {}) {
  const timeoutMs = Number(opts.timeoutMs) > 0 ? Number(opts.timeoutMs) : 6000;
  const info = assertAllowedDomain(rawUrl);
  if (!opts.noCache) {
    const cached = cacheGet(info.url);
    if (cached) return cached;
  }

  const probe = typeof opts.probe === 'function' ? opts.probe : linkProbe.probeHome;
  let home;
  try {
    home = await liveGate.run(() => probe(info.origin, { timeoutMs, retries: 0 }));
  } catch (err) {
    if (err && (err.code === 'GATE_BUSY' || err.code === 'GATE_TIMEOUT')) {
      throw policyError(err.message || '当前请求过多，请稍后再试', err.code, 'url');
    }
    throw err;
  }

  if (!home || !home.ok) {
    const reason = (home && home.error) || '无法连接到对方站点';
    const reasonCode = home && home.errorCode;
    const dnsFailed = reasonCode ? reasonCode === 'DNS_FAILED' : /域名解析失败/.test(reason);
    const privateBlocked = reasonCode ? reasonCode === 'PRIVATE_ADDRESS' : /内网或保留地址/.test(reason);
    if (dnsFailed) {
      throw policyError('域名无法解析，请确认域名真实存在且已生效', 'DOMAIN_UNRESOLVED', 'url');
    }
    if (privateBlocked) {
      throw policyError('该域名指向内网或保留地址，已被拒绝', 'DOMAIN_BLOCKED', 'url');
    }
    throw policyError(`站点无法访问（${reason}），请确认域名真实可用`, 'DOMAIN_UNREACHABLE', 'url');
  }

  // 跳转终点复验：自定义域名 301 到免费二级域名 / 别的站点，都不能算通过准入
  const finalRaw = home.url || `${info.origin}/`;
  let finalParsed;
  try {
    finalParsed = new URL(finalRaw);
  } catch {
    throw policyError('站点跳转地址不合法', 'DOMAIN_UNREACHABLE', 'url');
  }
  if (finalParsed.protocol !== 'http:' && finalParsed.protocol !== 'https:') {
    throw policyError('站点跳转地址不合法', 'DOMAIN_UNREACHABLE', 'url');
  }
  const finalHost = normHost(finalParsed.hostname);
  if (freeDomainMatch(finalHost)) {
    throw policyError(`站点会跳转到免费域名（${finalHost}），不接受免费域名`, 'FREE_DOMAIN', 'url');
  }
  if (!isSameSiteHost(info.host, finalHost)) {
    throw policyError(
      `站点会跳转到其他域名（${finalHost}），请直接填写跳转后的地址`,
      'DOMAIN_REDIRECT',
      'url'
    );
  }

  const status = Number(home.status) || 0;
  if (!isAdmittedStatus(status)) {
    throw policyError(`站点返回 HTTP ${status || '异常'}，无法确认是有效站点`, 'DOMAIN_HTTP_ERROR', 'url');
  }
  if (status >= 200 && status < 300 && !looksLikeHtml(home.body)) {
    throw policyError('站点首页没有返回可识别的网页内容', 'DOMAIN_NOT_HTML', 'url');
  }

  const result = { ...info, status, finalUrl: finalRaw };
  if (!opts.noCache) cacheSet(info.url, result);
  return result;
}

module.exports = {
  assertAllowedDomain,
  verifyLiveDomain,
  freeDomainMatch,
  isFreeDomain,
  validHostname,
  isSameSiteHost,
  isAdmittedStatus,
  looksLikeHtml,
  clearDomainCache,
  FREE_HOST_SUFFIXES,
  FREE_TLDS,
};
