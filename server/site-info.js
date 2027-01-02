'use strict';

/**
 * 友链申请页「填域名自动填表」：读取站点首页的标题、简介、头像图标与 RSS 地址。
 * 网络请求统一走 feed.fetchText，复用其超时、重定向与内网地址防护。
 */

const feed = require('./feed');
const domainPolicy = require('./domain-policy');
const { createGate } = require('./gate');

const MAX_NAME = 40;
const MAX_DESC = 120;
const FEED_PATHS = ['/atom.xml', '/feed', '/rss.xml', '/index.xml', '/feed.xml', '/atom', '/rss'];
const FEED_PROBE_BUDGET = 5000;
// 站点识别是公开无鉴权入口，每次会连续抓首页 + 多个 feed 候选 + favicon：
// 用有界并发闸门限制总出口压力，并用短时缓存避免同一站点被反复识别。
const INFO_CONCURRENCY = 4;
const INFO_MAX_QUEUE = 24;
const INFO_WAIT_TIMEOUT_MS = 6000;
const INFO_CACHE_TTL_MS = 10 * 60 * 1000;
const INFO_CACHE_MAX = 120;
const infoGate = createGate({
  concurrency: INFO_CONCURRENCY,
  maxQueue: INFO_MAX_QUEUE,
  waitTimeoutMs: INFO_WAIT_TIMEOUT_MS,
});
const infoCache = new Map();

function cacheGet(key) {
  const hit = infoCache.get(key);
  if (!hit) return null;
  if (hit.expires <= Date.now()) {
    infoCache.delete(key);
    return null;
  }
  infoCache.delete(key);
  infoCache.set(key, hit);
  return { ...hit.value };
}

function cacheSet(key, value) {
  if (infoCache.size >= INFO_CACHE_MAX) {
    const oldest = infoCache.keys().next().value;
    if (oldest !== undefined) infoCache.delete(oldest);
  }
  infoCache.set(key, { value: { ...value }, expires: Date.now() + INFO_CACHE_TTL_MS });
}

function clearSiteInfoCache() {
  infoCache.clear();
}

function clean(raw) {
  return feed.decodeEntities(String(raw == null ? '' : raw)).replace(/\s+/g, ' ').trim();
}

function clip(text, max) {
  const chars = Array.from(String(text || ''));
  return chars.length > max ? chars.slice(0, max).join('').trim() : String(text || '').trim();
}

/** 解析标签属性，兼容单双引号与无引号写法，属性顺序不限 */
function parseAttrs(tag) {
  const attrs = {};
  const re = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g;
  let m;
  while ((m = re.exec(tag))) {
    attrs[m[1].toLowerCase()] = m[2] != null ? m[2] : m[3] != null ? m[3] : m[4];
  }
  return attrs;
}

function extract(html) {
  const metas = {};
  const links = [];
  let title = '';

  let m;
  const metaRe = /<meta\b[^>]*>/gi;
  while ((m = metaRe.exec(html))) {
    const a = parseAttrs(m[0]);
    const key = (a.property || a.name || a.itemprop || '').toLowerCase();
    if (!key || a.content == null || Object.prototype.hasOwnProperty.call(metas, key)) continue;
    metas[key] = clean(a.content);
  }
  const linkRe = /<link\b[^>]*>/gi;
  while ((m = linkRe.exec(html))) {
    const a = parseAttrs(m[0]);
    if (a.href) links.push(a);
  }
  const tm = html.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i);
  if (tm) title = clean(tm[1]);

  return { metas, links, title };
}

function pickName(metas, title) {
  const raw = metas['og:site_name'] || title || metas['og:title'] || metas['twitter:title'] || '';
  return clip(raw, MAX_NAME);
}

function pickDesc(metas) {
  const raw =
    metas.description || metas['og:description'] || metas['twitter:description'] || metas['og:summary'] || '';
  return clip(raw, MAX_DESC);
}

function pickAvatar(links, baseUrl) {
  const tokens = (rel) =>
    String(rel || '')
      .toLowerCase()
      .split(/\s+/)
      .filter(Boolean);
  const find = (test) => {
    for (const l of links) {
      if (!test(tokens(l.rel))) continue;
      const href = String(l.href || '').trim();
      if (!href || /^(data|javascript):/i.test(href)) continue;
      return feed.absolutize(href, baseUrl);
    }
    return '';
  };
  return (
    find((t) => t.includes('apple-touch-icon') || t.includes('apple-touch-icon-precomposed')) ||
    find((t) => t.includes('icon') && !t.includes('mask-icon'))
  );
}

function pickRssHref(links, baseUrl) {
  for (const l of links) {
    const rel = String(l.rel || '')
      .toLowerCase()
      .split(/\s+/);
    const type = String(l.type || '').toLowerCase();
    if (rel.includes('alternate') && /^application\/(?:rss|atom)\+xml/.test(type)) {
      const href = String(l.href || '').trim();
      if (href) return feed.absolutize(href, baseUrl);
    }
  }
  return '';
}

function looksLikeFeed(text) {
  return /<(?:rss|feed|channel)[\s>]/i.test(String(text || '').slice(0, 600));
}

async function probeFeed(origin) {
  const deadline = Date.now() + FEED_PROBE_BUDGET;
  for (const pathname of FEED_PATHS) {
    const left = deadline - Date.now();
    if (left < 700) break;
    try {
      const xml = await feed.fetchText(origin + pathname, Math.min(3000, left));
      if (looksLikeFeed(xml)) return origin + pathname;
    } catch {
      /* 试下一个常见路径 */
    }
  }
  return '';
}

async function probeFavicon(origin) {
  try {
    const body = await feed.fetchText(`${origin}/favicon.ico`, 2500);
    // 部分站点对任意路径都返回首页 HTML，误当成图标地址会得到一张裂图
    if (/<html[\s>]/i.test(body.slice(0, 400))) return '';
    return `${origin}/favicon.ico`;
  } catch {
    return '';
  }
}

function normalizeInput(rawUrl) {
  // 域名准入（格式 / 非免费域名）统一由 domain-policy 负责
  const { url, origin } = domainPolicy.assertAllowedDomain(rawUrl);
  return { url, origin };
}

/**
 * 抓取站点基本信息。
 * 返回 { url, name, desc, avatar, rss }，读不到的字段为空字符串。
 */
async function loadSiteInfo(url, origin) {
  let html;
  try {
    html = await feed.fetchText(url, 8000);
  } catch (err) {
    if (err && err.code === 'SSRF_BLOCKED') {
      if (/无法解析/.test(err.message || '')) {
        const e = new Error('域名无法解析，请确认域名真实存在且已生效');
        e.code = 'DOMAIN_UNRESOLVED';
        throw e;
      }
      const e = new Error('该域名指向内网或保留地址，已被拒绝');
      e.code = 'DOMAIN_BLOCKED';
      throw e;
    }
    throw err;
  }
  const { metas, links, title } = extract(html);

  const name = pickName(metas, title);
  const desc = pickDesc(metas);
  let avatar = pickAvatar(links, url);
  let rss = pickRssHref(links, url);

  if (!rss) rss = await probeFeed(origin);
  if (!avatar) avatar = await probeFavicon(origin);

  return { url, name, desc, avatar, rss };
}

/**
 * 抓取站点基本信息。
 * 返回 { url, name, desc, avatar, rss }，读不到的字段为空字符串。
 * 成功结果缓存 10 分钟；重任务统一走有界并发闸门（GATE_BUSY / GATE_TIMEOUT 会抛出）。
 */
async function fetchSiteInfo(rawUrl) {
  const { url, origin } = normalizeInput(rawUrl);
  const cached = cacheGet(url);
  if (cached) return cached;
  const result = await infoGate.run(() => loadSiteInfo(url, origin));
  cacheSet(url, result);
  return { ...result };
}

module.exports = { fetchSiteInfo, normalizeInput, extract, clearSiteInfoCache };
