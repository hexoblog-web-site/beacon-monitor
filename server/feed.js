'use strict';

/**
 * 极简 RSS / Atom 读取器，不引第三方依赖。
 * 目标不是「完整实现规范」，而是把各类博客的 feed 尽量都读出来。
 */

const cover = require('./cover');
const net = require('./net');
const { decodeEntities, stripCdata, cleanText, absolutize } = require('./html');

const { fetchText, mapLimit } = net;

const CANDIDATES = ['/atom.xml', '/feed', '/rss.xml', '/index.xml', '/feed.xml', '/atom', '/rss'];

function pickTag(block, names) {
  for (const name of names) {
    const re = new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${name}>`, 'i');
    const hit = block.match(re);
    if (hit && hit[1].trim()) return hit[1];
  }
  return '';
}

function pickLink(block, feedUrl) {
  const plain = stripCdata(pickTag(block, ['link'])).trim();
  if (/^https?:\/\//i.test(plain)) return absolutize(plain, feedUrl);

  const hrefMatch =
    block.match(/<link[^>]*rel=["']alternate["'][^>]*href=["']([^"']+)["']/i) ||
    block.match(/<link[^>]*href=["']([^"']+)["'][^>]*\/?>/i);
  if (hrefMatch) return absolutize(hrefMatch[1], feedUrl);

  const guid = stripCdata(pickTag(block, ['guid', 'id'])).trim();
  if (/^https?:\/\//i.test(guid)) return absolutize(guid, feedUrl);

  return '';
}

function parseDate(raw) {
  const value = cleanText(raw);
  if (!value) return null;
  const ts = Date.parse(value);
  return Number.isFinite(ts) ? ts : null;
}

/** 解析 feed 内容，返回文章数组；解析不出条目时返回空数组 */
function parseFeed(xml, feedUrl) {
  const text = String(xml || '');
  const blocks = [];

  for (const m of text.matchAll(/<item(?:\s[^>]*)?>([\s\S]*?)<\/item>/gi)) blocks.push(m[1]);
  if (!blocks.length) {
    for (const m of text.matchAll(/<entry(?:\s[^>]*)?>([\s\S]*?)<\/entry>/gi)) blocks.push(m[1]);
  }

  const posts = [];
  const seen = new Set();

  for (const block of blocks) {
    const url = pickLink(block, feedUrl);
    if (!url || seen.has(url)) continue;
    seen.add(url);

    const title = cleanText(pickTag(block, ['title'])).slice(0, 200);
    // 有的 feed 把 HTML 硬截断，会留下没闭合的 <a href="...，截断后再清一次
    const desc = cleanText(
      pickTag(block, ['description', 'summary', 'content:encoded', 'content'])
    )
      .slice(0, 180)
      .replace(/<[^>]*$/, '')
      .trim();
    const publishedAt = parseDate(
      pickTag(block, ['pubDate', 'published', 'updated', 'dc:date', 'date'])
    );

    posts.push({
      title: title || '(无标题)',
      url,
      summary: desc,
      image: cover.extractFeedCover(block, url || feedUrl),
      publishedAt: publishedAt || null,
    });
  }

  return posts;
}

function looksLikeFeed(text) {
  return /<(rss|feed|channel)[\s>]/i.test(text);
}

/** 从文章页 HTML 里找封面图：og:image → twitter:image → 正文首图；找不到返回 '' */
function extractCover(html, baseUrl) {
  const page = String(html || '');
  const head = page.slice(0, 80000);
  const attr = (tag, name) => {
    const m = tag.match(new RegExp('\\b' + name + '\\s*=\\s*(?:"([^"]*)"|\'([^\']*)\'|([^\\s">]+))', 'i'));
    if (!m) return '';
    return m[1] != null ? m[1] : m[2] != null ? m[2] : m[3] || '';
  };

  const metas = [];
  for (const m of head.matchAll(/<meta\b[^>]*>/gi)) {
    const key = (attr(m[0], 'property') || attr(m[0], 'name') || attr(m[0], 'itemprop') || '').toLowerCase().trim();
    const content = attr(m[0], 'content');
    if (key && content) metas.push({ key, content });
  }
  const pickMeta = (keys) => {
    for (const key of keys) {
      const hit = metas.find((m) => m.key === key);
      if (!hit) continue;
      const url = cleanImageUrl(hit.content, baseUrl);
      if (url) return url;
    }
    return '';
  };
  const og = pickMeta(['og:image:secure_url', 'og:image:url', 'og:image', 'twitter:image:src', 'twitter:image']);
  if (og) return og;

  for (const m of head.matchAll(/<link\b[^>]*>/gi)) {
    if (!/\brel\s*=\s*["']image_src["']/i.test(m[0])) continue;
    const url = cleanImageUrl(attr(m[0], 'href'), baseUrl);
    if (url) return url;
  }

  // 正文容器里的第一张图优先，其次退到整页第一张非图标图
  const scopes = [];
  const article = page.match(/<article\b[\s\S]*?<\/article>/i);
  const main = page.match(/<main\b[\s\S]*?<\/main>/i);
  if (article) scopes.push(article[0]);
  if (main) scopes.push(main[0]);
  scopes.push(page);
  for (const scope of scopes) {
    for (const m of scope.matchAll(/<img\b[^>]*>/gi)) {
      const tag = m[0];
      if (/\b(?:avatar|emoji|logo|icon)\b/i.test(tag)) continue;
      const src = attr(tag, 'data-original') || attr(tag, 'data-src') || attr(tag, 'src');
      if (!src || /avatar|emoji|logo|icon|favicon/i.test(src)) continue;
      const url = cleanImageUrl(src, baseUrl);
      if (url) return url;
    }
  }
  return '';
}

/** 抓文章页并解析封面图：无图返回 ''，抓取失败返回 null（便于区分「确实没图」与「网络失败」） */
async function fetchArticleCover(articleUrl, timeoutMs = 6000) {
  let html;
  try {
    html = await fetchText(articleUrl, timeoutMs);
  } catch {
    return null;
  }
  try {
    return extractCover(html, articleUrl);
  } catch {
    return '';
  }
}

async function discoverFeed(siteUrl) {
  let origin;
  try {
    origin = new URL(siteUrl).origin;
  } catch {
    throw new Error('地址不合法');
  }

  const errors = [];
  let netFails = 0;

  async function probe(url, timeout) {
    try {
      const xml = await fetchText(url, timeout);
      if (!looksLikeFeed(xml)) throw new Error('返回的不是 feed');
      const posts = parseFeed(xml, url);
      if (!posts.length) throw new Error('feed 里没有条目');
      netFails = 0;
      return { feedUrl: url, posts };
    } catch (err) {
      errors.push(err);
      // HTTP 错误说明站点是活的；连续两次连接层失败就别再一个个试了
      if (/HTTP \d/.test(err.message || '')) netFails = 0;
      else netFails += 1;
      return null;
    }
  }

  // 第一轮：按命中概率从高到低，串行，谁先成功算谁。
  // 给整轮一个总预算，避免某个卡死的站点把 7 个路径各等 8 秒。
  const deadline = Date.now() + 25000;
  for (const pathname of CANDIDATES) {
    if (netFails >= 2) break;
    const left = deadline - Date.now();
    if (left < 1200) break;
    const hit = await probe(new URL(pathname, origin).toString(), Math.min(8000, left));
    if (hit) return hit;
  }

  // 第二轮：首页里找 <link rel="alternate" type="application/rss+xml">
  if (netFails < 2) {
    try {
      const html = await fetchText(`${origin}/`, 8000);
      const linkTag = html.match(
        /<link[^>]+type=["']application\/(?:rss|atom)\+xml["'][^>]*>/i
      );
      const href = linkTag && linkTag[0].match(/href=["']([^"']+)["']/i);
      if (href) {
        const hit = await probe(absolutize(href[1], origin), 10000);
        if (hit) return hit;
      }
    } catch (err) {
      errors.push(err);
    }
  }

  // 区分「站点能连上但确实没有 feed」和「压根连不上」，后者要报错让人去查网络
  const reachable = errors.some((e) => /HTTP \d/.test(e.message || ''));
  const err = new Error(
    reachable ? '对方站点没有提供 RSS / Atom' : '抓取失败：连不上对方站点或请求被拦截'
  );
  err.code = reachable ? 'NO_FEED' : 'NETWORK';
  err.detail = errors.slice(0, 3).map((e) => e.message).join('；');
  throw err;
}

module.exports = {
  parseFeed,
  discoverFeed,
  fetchText,
  mapLimit,
  cleanText,
  decodeEntities,
  absolutize,
  pickImage: cover.extractFeedCover,
  extractCover: cover.extractCoverFromHtml,
  fetchArticleCover: cover.fetchArticleCover,
  assertPublicHost: net.assertPublicHost,
  isPrivateIp: net.isPrivateIp,
  allowPrivateFetch: net.allowPrivateFetch,
  UA: net.UA,
};
