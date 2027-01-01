'use strict';

/**
 * 友链申请页「填域名自动填表」：读取站点首页的标题、简介、头像图标与 RSS 地址。
 * 网络请求统一走 feed.fetchText，复用其超时、重定向与内网地址防护。
 */

const feed = require('./feed');

const MAX_NAME = 40;
const MAX_DESC = 120;
const FEED_PATHS = ['/atom.xml', '/feed', '/rss.xml', '/index.xml', '/feed.xml', '/atom', '/rss'];
const FEED_PROBE_BUDGET = 5000;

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
  let parsed;
  try {
    parsed = new URL(String(rawUrl || '').trim());
  } catch {
    throw new Error('站点地址格式不正确');
  }
  if (!/^https?:$/.test(parsed.protocol)) throw new Error('只支持 http / https 地址');
  if (!parsed.hostname || !parsed.hostname.includes('.')) throw new Error('请填写完整的域名');
  const path = parsed.pathname.replace(/\/+$/, '');
  return { url: parsed.origin + path, origin: parsed.origin };
}

/**
 * 抓取站点基本信息。
 * 返回 { url, name, desc, avatar, rss }，读不到的字段为空字符串。
 */
async function fetchSiteInfo(rawUrl) {
  const { url, origin } = normalizeInput(rawUrl);
  const html = await feed.fetchText(url, 8000);
  const { metas, links, title } = extract(html);

  const name = pickName(metas, title);
  const desc = pickDesc(metas);
  let avatar = pickAvatar(links, url);
  let rss = pickRssHref(links, url);

  if (!rss) rss = await probeFeed(origin);
  if (!avatar) avatar = await probeFavicon(origin);

  return { url, name, desc, avatar, rss };
}

module.exports = { fetchSiteInfo, normalizeInput, extract };
