'use strict';

/**
 * 极简 RSS / Atom 读取器，不引第三方依赖。
 * 目标不是「完整实现规范」，而是把各类博客的 feed 尽量都读出来。
 */

const dns = require('node:dns').promises;
const net = require('node:net');

const UA =
  'Mozilla/5.0 (compatible; BeaconMonitor/1.0; +https://github.com/hexoblog-web-site/beacon-monitor)';

const CANDIDATES = ['/atom.xml', '/feed', '/rss.xml', '/index.xml', '/feed.xml', '/atom', '/rss'];

const ENTITY_MAP = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  hellip: '…',
  mdash: '—',
  ndash: '–',
  ldquo: '“',
  rdquo: '”',
  lsquo: '‘',
  rsquo: '’',
};

function decodeEntities(text) {
  return String(text).replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (all, code) => {
    if (code[0] === '#') {
      const isHex = code[1] === 'x' || code[1] === 'X';
      const num = parseInt(code.slice(isHex ? 2 : 1), isHex ? 16 : 10);
      if (Number.isFinite(num) && num > 0 && num < 0x110000) {
        try {
          return String.fromCodePoint(num);
        } catch {
          return all;
        }
      }
      return all;
    }
    return Object.prototype.hasOwnProperty.call(ENTITY_MAP, code.toLowerCase())
      ? ENTITY_MAP[code.toLowerCase()]
      : all;
  });
}

function stripCdata(text) {
  return String(text).replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1');
}

function stripTags(text) {
  return String(text)
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]*>/g, ' ');
}

function cleanText(raw) {
  // 顺序很重要：先剥标签，再解码实体；解码后可能又冒出 < 尖括号，所以再剥一遍
  const stripped = stripTags(stripCdata(raw));
  const decoded = decodeEntities(stripped);
  return decodeEntities(stripTags(decoded))
    .replace(/\s+/g, ' ')
    .trim();
}

function pickTag(block, names) {
  for (const name of names) {
    const re = new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${name}>`, 'i');
    const hit = block.match(re);
    if (hit && hit[1].trim()) return hit[1];
  }
  return '';
}

function absolutize(raw, baseUrl) {
  const value = decodeEntities(String(raw || '').trim());
  if (!value) return '';
  try {
    return new URL(value, baseUrl).toString();
  } catch {
    return '';
  }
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

// ---------- 文章封面图 ----------
// 不同博客的 feed 带图方式很杂：enclosure / media:content / media:thumbnail，
// 或者干脆把 <img> 写在 description / content:encoded 里。逐个兜底，取第一个像样的图。
const IMG_EXT_RE = /\.(?:jpe?g|png|webp|gif|avif|bmp)(?:[?#].*)?$/i;
const IMG_JUNK_RE = /feedburner|doubleclick|gravatar\.com\/avatar|stats\.wp\.com|\/pixel\.|spacer\.(?:gif|png)|s\.w\.org|emoji|friend_404|1x1\.(?:gif|png)/i;

/** 规整图片地址：解码实体、补全相对路径，只接受 http(s)，过滤统计像素与常见占位图 */
function cleanImageUrl(raw, baseUrl) {
  const value = decodeEntities(String(raw == null ? '' : raw).trim());
  if (!value || /^(?:data|javascript|blob):/i.test(value)) return '';
  const abs = absolutize(value.replace(/^\/\//, 'https://'), baseUrl);
  if (!abs || !/^https?:\/\//i.test(abs)) return '';
  if (abs.length > 600 || IMG_JUNK_RE.test(abs)) return '';
  return abs;
}

/** 从 feed 单条内容里挑封面图；找不到返回 '' */
function pickImage(block, baseUrl) {
  const candidates = [];

  for (const m of block.matchAll(/<(enclosure|media:content|media:thumbnail|itunes:image)\b[^>]*>/gi)) {
    const tag = m[0];
    const url = (tag.match(/\b(?:url|href)\s*=\s*["']([^"']+)["']/i) || [])[1];
    if (!url) continue;
    const type = (tag.match(/\btype\s*=\s*["']([^"']+)["']/i) || [])[1] || '';
    const medium = (tag.match(/\bmedium\s*=\s*["']([^"']+)["']/i) || [])[1] || '';
    if (type && !/^image\//i.test(type)) continue;
    if (medium && !/^image$/i.test(medium)) continue;
    // 没标类型的 enclosure 可能是播客音频，要求地址看起来像图片
    if (!type && !medium && m[1].toLowerCase() === 'enclosure' && !IMG_EXT_RE.test(decodeEntities(url))) continue;
    candidates.push(url);
  }

  let html = pickTag(block, ['content:encoded']) + ' ' + pickTag(block, ['description', 'summary', 'content']);
  // 有些 feed 把正文 HTML 实体转义了（&lt;img ...&gt;），没找到再解一次
  if (!/<img\b/i.test(html)) html = decodeEntities(html);
  for (const m of html.matchAll(/<img\b[^>]*?\s(?:data-original|data-src|data-lazy-src|src)\s*=\s*["']([^"']+)["']/gi)) {
    candidates.push(m[1]);
  }

  for (const raw of candidates) {
    const url = cleanImageUrl(raw, baseUrl);
    if (url) return url;
  }
  return '';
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
      image: pickImage(block, url || feedUrl),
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

// ---------- SSRF 防护 ----------
// 友链申请者提交的 URL 会被服务端直接 fetch（站点检测 / feed 发现），
// 必须拒绝指向内网 / 回环 / 链路本地等保留地址的请求，否则可用来探测内网拓扑。
// 自托管内网互检场景可设 ALLOW_PRIVATE_FETCH=1 放开。
// 用函数实时读取，便于测试与运行时开关。
function allowPrivateFetch() {
  return process.env.ALLOW_PRIVATE_FETCH === '1';
}

function privateFetchError(message) {
  const err = new Error(message);
  err.code = 'SSRF_BLOCKED';
  return err;
}

function isPrivateIpv4(ip) {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127) return true; // 未指定 / 内网 / 回环
  if (a === 169 && b === 254) return true; // 链路本地
  if (a === 172 && b >= 16 && b <= 31) return true; // 内网
  if (a === 192 && b === 168) return true; // 内网
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
  if (a === 192 && b === 0 && parts[2] === 0) return true; // 192.0.0.0/24 IETF 保留
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 基准测试
  if (a >= 224) return true; // 组播 / 保留 / 广播
  return false;
}

function isPrivateIp(ip) {
  if (net.isIPv4(ip)) return isPrivateIpv4(ip);
  const low = String(ip).toLowerCase().replace(/^\[|\]$/g, '');
  if (low === '::' || low === '::1') return true; // 未指定 / 回环
  if (/^f[cd]/.test(low)) return true; // fc00::/7 唯一本地
  if (/^fe[89ab]/.test(low)) return true; // fe80::/10 链路本地
  const mapped = low.match(/^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/); // IPv4 映射地址（点分）
  if (mapped) return isPrivateIpv4(mapped[1]);
  const hexMapped = low.match(/^(?:::ffff:|0:0:0:0:0:ffff:)([0-9a-f]{1,4}):([0-9a-f]{1,4})$/); // IPv4 映射地址（十六进制）
  if (hexMapped) {
    const hi = parseInt(hexMapped[1], 16);
    const lo = parseInt(hexMapped[2], 16);
    return isPrivateIpv4(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`);
  }
  return false;
}

/** 请求前校验目标主机：字面 IP 直接判，域名先解析再判所有地址 */
async function assertPublicHost(rawUrl) {
  let u;
  try {
    u = new URL(rawUrl);
  } catch {
    throw privateFetchError('地址不合法');
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') {
    throw privateFetchError('地址不合法');
  }
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(host)) {
    if (isPrivateIp(host)) throw privateFetchError('目标地址指向内网或保留地址，已被拒绝');
    return;
  }
  const addrs = await dns.lookup(host, { all: true }).catch(() => null);
  if (!addrs || !addrs.length) throw privateFetchError('无法解析目标域名');
  if (addrs.some((a) => isPrivateIp(a.address))) {
    throw privateFetchError('目标地址指向内网或保留地址，已被拒绝');
  }
}

async function fetchText(url, timeoutMs = 8000, depth = 0) {
  if (!allowPrivateFetch()) await assertPublicHost(url);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      headers: {
        'user-agent': UA,
        accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml, text/html, */*',
      },
      // 手动跟随 30x：每一跳重新过一遍内网地址检查，防止重定向到内网绕过校验
      redirect: 'manual',
      signal: controller.signal,
    });
    if ([301, 302, 303, 307, 308].includes(res.status) && res.headers.get('location')) {
      res.body?.cancel().catch(() => {});
      if (depth >= 4) throw new Error('重定向次数过多');
      const next = new URL(res.headers.get('location'), url).toString();
      return await fetchText(next, timeoutMs, depth + 1);
    }
    if (!res.ok) throw new Error(`对方返回 HTTP ${res.status}`);
    return await res.text();
  } catch (err) {
    if (err && (err.name === 'AbortError' || err.code === 'ABORT_ERR')) {
      throw new Error(`请求超时（${Math.round(timeoutMs / 1000)} 秒）`);
    }
    if (err && err.code === 'SSRF_BLOCKED') throw err;
    if (err && /fetch failed|ENOTFOUND|ECONNREFUSED|CERT/i.test(err.message || '')) {
      throw new Error('无法连接到对方站点');
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 找出站点真正的 feed 地址并顺便抓一次。
 *
 * 为什么是串行而不是并行：常见路径一次并发 7 个，很容易被对方的 CDN / WAF
 * 判定成扫描，直接 reset 或者 429，结果就是「明明有 RSS 却报没有」。
 * 改成按概率顺序串行试，第一个命中就停，多数站点第一个请求就结束，
 * 比并发更慢不了多少，但不会再被拦。
 */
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

/** 并发上限控制 */
async function mapLimit(items, limit, worker) {
  const results = [];
  let cursor = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const index = cursor;
      cursor += 1;
      results[index] = await worker(items[index], index);
    }
  });
  await Promise.all(runners);
  return results;
}

module.exports = {
  parseFeed,
  discoverFeed,
  fetchText,
  mapLimit,
  cleanText,
  decodeEntities,
  absolutize,
  pickImage,
  extractCover,
  fetchArticleCover,
  assertPublicHost,
  isPrivateIp,
  allowPrivateFetch,
  UA,
};
