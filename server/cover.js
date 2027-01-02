'use strict';

/**
 * 文章封面解析（分层设计，互不耦合）：
 *   1. 纯解析层：cleanImageUrl / extractFeedCover / extractCoverFromHtml —— 无 IO，便于单测
 *   2. 抓取层：fetchArticleCover —— 只负责「抓一页 HTML 并提取封面」，不碰数据库
 *   3. 调度层：createCoverQueue —— 并发上限 + 队列上限 + 排队超时，防止慢站点拖垮进程
 * 缓存与落库（负缓存、失败退避）在 server/friends.js 的 momentCover 中完成。
 */

const net = require('./net');
const { decodeEntities, absolutize } = require('./html');

const MAX_URL_LENGTH = 600;
const DEFAULT_COVER_TIMEOUT_MS = 6000;
const DEFAULT_COVER_MAX_BYTES = 512 * 1024;

const IMG_EXT_RE = /\.(?:jpe?g|png|webp|gif|avif|bmp)(?:[?#].*)?$/i;
// 统计像素、头像、emoji、懒加载占位图等明显不是文章封面的地址
const IMG_JUNK_RE =
  /feedburner|doubleclick|gravatar\.com\/avatar|stats\.wp\.com|\/pixel\.|spacer\.(?:gif|png)|s\.w\.org|emoji|friend_404|1x1\.(?:gif|png)|\/(?:loading|blank|transparent)\.(?:gif|png|svg)(?:[?#]|$)|placeholder\.(?:gif|png|jpe?g|webp|svg)/i;

/** 规整图片地址：解码实体、补全相对路径，只接受 http(s)，过滤统计像素与常见占位图 */
function cleanImageUrl(raw, baseUrl) {
  const value = decodeEntities(String(raw == null ? '' : raw).trim());
  if (!value) return '';
  if (/^(?:data|javascript|blob|mailto|tel):/i.test(value)) return '';
  const abs = absolutize(value.replace(/^\/\//, 'https://'), baseUrl || undefined);
  if (!abs || !/^https?:\/\//i.test(abs)) return '';
  if (abs.length > MAX_URL_LENGTH) return '';
  if (IMG_JUNK_RE.test(abs)) return '';
  return abs;
}

// ---------- feed 内的封面（enclosure / media / 正文 img） ----------

/** 从 feed 单条内容里挑封面图；找不到返回 '' */
function extractFeedCover(block, baseUrl) {
  const content = String(block || '');
  const candidates = [];

  for (const m of content.matchAll(/<(enclosure|media:content|media:thumbnail|itunes:image)\b[^>]*>/gi)) {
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

  let html = pickTag(content, ['content:encoded']) + ' ' + pickTag(content, ['description', 'summary', 'content']);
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

function pickTag(block, names) {
  for (const name of names) {
    const re = new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${name}>`, 'i');
    const hit = block.match(re);
    if (hit && hit[1].trim()) return hit[1];
  }
  return '';
}

// ---------- 文章页 HTML 内的封面 ----------

/** 解析标签上的属性（大小写无关，单双引号 / 无引号都支持） */
function parseAttrs(tag) {
  const attrs = Object.create(null);
  const re = /([^\s=<>/]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s">]+))/g;
  let m;
  while ((m = re.exec(tag))) {
    const key = m[1].toLowerCase();
    if (key in attrs) continue;
    const raw = m[2] != null ? m[2] : m[3] != null ? m[3] : m[4] || '';
    attrs[key] = decodeEntities(raw);
  }
  return attrs;
}

function resolveBase(html, fallback) {
  const m = /<base\b[^>]*>/i.exec(html);
  if (m) {
    const href = parseAttrs(m[0]).href;
    if (href) {
      const abs = absolutize(href, fallback);
      if (abs && /^https?:\/\//i.test(abs)) return abs;
    }
  }
  return fallback;
}

/** 去掉注释 / 脚本 / 样式，避免里面的字符串被当成标签；noscript 里的图保留 */
function stripPageNoise(html) {
  return html
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<script\b[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[\s\S]*?<\/style>/gi, ' ')
    .replace(/<\/?noscript\b[^>]*>/gi, ' ');
}

const COVER_META_KEYS = ['og:image:secure_url', 'og:image:url', 'og:image', 'twitter:image:src', 'twitter:image'];
const IMG_META_JUNK_RE = /\b(?:avatar|emoji|logo|icon|sprite|favicon)\b/i;
const IMG_SRC_JUNK_RE = /avatar|emoji|logo|icon|favicon/i;

/** 从文章页 HTML 里找封面图：og:image → twitter:image → image_src → 正文首图；找不到返回 '' */
function extractCoverFromHtml(html, baseUrl) {
  const page = String(html || '');
  if (!page) return '';
  const base = resolveBase(page, baseUrl);
  const clean = stripPageNoise(page);

  // 1) <meta> 里的 Open Graph / Twitter Card
  const headEnd = clean.search(/<\/head>/i);
  const head = headEnd > 0 ? clean.slice(0, headEnd + 7) : clean.slice(0, 160000);
  const metas = [];
  for (const m of head.matchAll(/<meta\b[^>]*>/gi)) {
    const a = parseAttrs(m[0]);
    const key = String(a.property || a.name || a.itemprop || '').toLowerCase().trim();
    if (key && a.content) metas.push({ key, content: a.content });
  }
  for (const key of COVER_META_KEYS) {
    for (const item of metas) {
      if (item.key !== key) continue;
      const url = cleanImageUrl(item.content, base);
      if (url) return url;
    }
  }

  // 2) <link rel="image_src">
  for (const m of head.matchAll(/<link\b[^>]*>/gi)) {
    const a = parseAttrs(m[0]);
    const rels = String(a.rel || '').toLowerCase().split(/\s+/);
    if (!rels.includes('image_src')) continue;
    const url = cleanImageUrl(a.href, base);
    if (url) return url;
  }

  // 3) 正文容器首图优先，其次退到整页第一张图
  const scopes = [];
  for (const re of [/<article\b[\s\S]*?<\/article>/i, /<main\b[\s\S]*?<\/main>/i]) {
    const hit = clean.match(re);
    if (hit) scopes.push(hit[0]);
  }
  scopes.push(clean);

  for (const scope of scopes) {
    for (const m of scope.matchAll(/<img\b[^>]*>/gi)) {
      const tag = m[0];
      const a = parseAttrs(tag);
      const metaText = [a.class, a.id, a.alt, a.itemprop].join(' ');
      if (IMG_META_JUNK_RE.test(metaText)) continue;
      if ((a.width && Number.parseInt(a.width, 10) <= 1) || (a.height && Number.parseInt(a.height, 10) <= 1)) continue;

      const raws = [a['data-original'], a['data-src'], a['data-lazy-src'], a.src];
      const srcset = a.srcset || a['data-srcset'];
      if (srcset) raws.push(String(srcset).split(',')[0].trim().split(/\s+/)[0]);
      for (const raw of raws) {
        if (!raw) continue;
        if (IMG_SRC_JUNK_RE.test(raw)) continue;
        const url = cleanImageUrl(raw, base);
        if (url) return url;
      }
    }
  }
  return '';
}

// ---------- 抓取 ----------

/**
 * 抓文章页并解析封面。
 * 返回值：封面绝对地址 / ''（确认没有可用封面）/ null（网络失败、超时等，可重试）
 */
async function fetchArticleCover(articleUrl, options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const url = String(articleUrl || '').trim();
  if (!/^https?:\/\//i.test(url)) return '';
  const timeoutMs = Number(opts.timeoutMs) > 0 ? Number(opts.timeoutMs) : DEFAULT_COVER_TIMEOUT_MS;
  const maxBytes = Number(opts.maxBytes) > 0 ? Number(opts.maxBytes) : DEFAULT_COVER_MAX_BYTES;
  const fetchImpl = typeof opts.fetchHtml === 'function' ? opts.fetchHtml : net.fetchText;

  let html;
  try {
    html = await fetchImpl(url, timeoutMs, { maxBytes, requireText: true });
  } catch (err) {
    // 文章地址指向 PDF / 图片等非网页资源：按「确认没有封面」处理，避免反复重试
    if (err && err.code === 'NOT_HTML') return '';
    return null;
  }
  if (typeof html !== 'string' || !html) return '';
  try {
    return extractCoverFromHtml(html, url);
  } catch {
    return '';
  }
}

// ---------- 并发队列 ----------

/**
 * 固定并发 + 有界队列 + 排队超时。任务出错不会影响后续调度。
 * 返回 { run(task), snapshot() }；run 在队列满 / 排队超时时以 err.code 拒绝。
 */
function createCoverQueue(options = {}) {
  const concurrency = Math.max(1, Math.floor(Number(options.concurrency) || 4));
  const maxQueue = Math.max(0, Math.floor(Number(options.maxQueue) || 0));
  const waitTimeoutMs = Math.max(50, Math.floor(Number(options.waitTimeoutMs) || 8000));
  const counters = { completed: 0, failed: 0, rejected: 0, timedOut: 0 };
  const waiting = [];
  let running = 0;

  function queueError(code, message) {
    const err = new Error(message);
    err.code = code;
    return err;
  }

  function release() {
    running -= 1;
    pump();
  }

  function pump() {
    while (running < concurrency && waiting.length) {
      const entry = waiting.shift();
      if (entry.timer) clearTimeout(entry.timer);
      running += 1;
      Promise.resolve()
        .then(() => entry.task())
        .then(
          (value) => {
            counters.completed += 1;
            // 先释放槽位并推进队列，再把结果交还调用方：调用方拿到结果时快照状态已一致
            release();
            entry.resolve(value);
          },
          (err) => {
            counters.failed += 1;
            release();
            entry.reject(err);
          }
        );
    }
  }

  function run(task) {
    return new Promise((resolve, reject) => {
      if (running >= concurrency && waiting.length >= maxQueue) {
        counters.rejected += 1;
        reject(queueError('COVER_QUEUE_FULL', '封面解析队列已满，请稍后再试'));
        return;
      }
      const entry = { task, resolve, reject, timer: null };
      if (running >= concurrency) {
        entry.timer = setTimeout(() => {
          const i = waiting.indexOf(entry);
          if (i < 0) return;
          waiting.splice(i, 1);
          counters.timedOut += 1;
          reject(queueError('COVER_QUEUE_TIMEOUT', '封面解析排队超时'));
        }, waitTimeoutMs);
        if (typeof entry.timer.unref === 'function') entry.timer.unref();
      }
      waiting.push(entry);
      pump();
    });
  }

  function snapshot() {
    return {
      concurrency,
      maxQueue,
      waitTimeoutMs,
      running,
      waiting: waiting.length,
      ...counters,
    };
  }

  return { run, snapshot };
}

module.exports = {
  MAX_URL_LENGTH,
  IMG_JUNK_RE,
  cleanImageUrl,
  extractFeedCover,
  extractCoverFromHtml,
  fetchArticleCover,
  createCoverQueue,
};
