'use strict';

/**
 * 新文章自动提交收录（零侵入）
 *
 * 定时（默认 6 小时）抓取站点 sitemap.xml，与本地记录比对：
 *   - 第一次扫描到的存量 URL 记为 baseline，不提交，避免开通当天把历史文章全部推一遍
 *   - 之后新出现的 URL 记为待提交，推送给已配置的搜索引擎：
 *       · 百度普通收录 API（需要站点属性里拿到 token）
 *       · IndexNow（Bing / Yandex / Seznam / Naver 等，需要站点根目录放 <key>.txt）
 * 所有状态落库 index_url，后台可以看每条 URL 的提交结果并手动重试。
 */

const fs = require('fs');
const path = require('path');
const { db, getSetting, setSetting } = require('./db');
const feed = require('./feed');
const reverseProxy = require('./reverse-proxy');
const { VERSION } = require('./version');

const HOUR = 3600 * 1000;
const MAX_URLS = 5000;
const MAX_SITEMAPS = 20;
const BAIDU_BATCH = 50;
const BING_BATCH = 500;

const BAIDU_ENDPOINT = () => process.env.BAIDU_SUBMIT_ENDPOINT || 'http://data.zz.baidu.com/urls';
const INDEXNOW_ENDPOINT = () => process.env.INDEXNOW_ENDPOINT || 'https://api.indexnow.org/indexnow';

function migrateSchema() {
  db.exec(`
CREATE TABLE IF NOT EXISTS index_url (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  url         TEXT    NOT NULL UNIQUE,
  site        TEXT    NOT NULL DEFAULT '',
  first_seen  INTEGER NOT NULL,
  last_seen   INTEGER NOT NULL,
  baseline    INTEGER NOT NULL DEFAULT 0,
  baidu_state TEXT,
  baidu_at    INTEGER,
  baidu_error TEXT,
  bing_state  TEXT,
  bing_at     INTEGER,
  bing_error  TEXT
);
CREATE INDEX IF NOT EXISTS idx_index_url_first ON index_url (first_seen);
CREATE INDEX IF NOT EXISTS idx_index_url_base  ON index_url (baseline);
`);
}

function migrate() {
  migrateSchema();
  // 记录归属到站点（origin），不同站点的收录记录互不展示、互不提交
  const cols = db.prepare('PRAGMA table_info(index_url)').all().map((c) => c.name);
  if (!cols.includes('site')) {
    db.exec("ALTER TABLE index_url ADD COLUMN site TEXT NOT NULL DEFAULT ''");
    const rows = db.prepare('SELECT id, url FROM index_url').all();
    const upd = db.prepare('UPDATE index_url SET site = ? WHERE id = ?');
    const tx = db.transaction(() => {
      for (const r of rows) {
        let origin = '';
        try {
          origin = new URL(r.url).origin;
        } catch {
          /* 非法 URL 留空，不参与任何站点 */
        }
        if (origin) upd.run(origin, r.id);
      }
    });
    tx();
  }
  db.exec('CREATE INDEX IF NOT EXISTS idx_index_url_site ON index_url (site, first_seen)');
}

// ---------- 配置 ----------

function clampInt(value, min, max, fallback) {
  const n = Math.round(Number(value));
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function config() {
  return {
    sitemap: String(getSetting('index_sitemap') || '').trim(),
    baidu_token: String(getSetting('index_baidu_token') || '').trim(),
    bing_key: String(getSetting('index_bing_key') || '').trim(),
    auto: getSetting('index_auto', '1') !== '0',
    interval_hours: clampInt(getSetting('index_interval_hours', '6'), 1, 168, 6),
    last_scan: Number(getSetting('index_last_scan')) || 0,
    last_result: parseJson(getSetting('index_last_result')),
  };
}

function parseJson(raw) {
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function saveConfig(input = {}) {
  const prevKey = config().bing_key;
  if (input.sitemap !== undefined) {
    const raw = String(input.sitemap || '').trim().slice(0, 500);
    if (raw) {
      try {
        const u = new URL(raw);
        if (!/^https?:$/.test(u.protocol)) throw new Error();
      } catch {
        throw new Error('sitemap 地址格式不正确，需要 http/https 链接');
      }
    }
    setSetting('index_sitemap', raw);
  }
  if (input.baidu_token !== undefined) {
    setSetting('index_baidu_token', String(input.baidu_token || '').trim().slice(0, 200));
  }
  if (input.bing_key !== undefined) {
    const key = String(input.bing_key || '').trim();
    if (key && !/^[A-Za-z0-9-]{8,128}$/.test(key)) {
      throw new Error('IndexNow Key 需为 8-128 位字母、数字或连字符');
    }
    setSetting('index_bing_key', key);
  }
  if (input.auto !== undefined) {
    setSetting('index_auto', input.auto === 0 || input.auto === '0' || input.auto === false ? '0' : '1');
  }
  if (input.interval_hours !== undefined) {
    setSetting('index_interval_hours', String(clampInt(input.interval_hours, 1, 168, 6)));
  }
  const out = config();
  // 保存了 IndexNow Key（或同一次保存里带着 Key）时，自动同步站点根目录的 <Key>.txt
  if (input.bing_key !== undefined) {
    const site = resolveSite();
    if (out.bing_key) out.key_file = ensureKeyFile(out.bing_key, prevKey, site);
    else {
      removeKeyFile(prevKey, site);
      out.key_file = null;
    }
  }
  return out;
}

// ---------- IndexNow 校验文件（<Key>.txt 自动写入站点根目录） ----------

const KEY_RE = /^[A-Za-z0-9-]{8,128}$/;

/** 站点根目录：优先 .env 的 BLOG_ROOT，否则按站点域名从本机 nginx 静态站配置识别 */
function keyFileDir(site) {
  const envDir = String(process.env.BLOG_ROOT || '').trim();
  if (envDir) return envDir.replace(/\/+$/, '') || '/';
  if (!site || !site.host) return '';
  try {
    return reverseProxy.siteRoot(site.host) || '';
  } catch {
    return '';
  }
}

function keyFileError(err) {
  const code = err && err.code ? `${err.code}` : '';
  return `${code || (err && err.message) || '写入失败'}`;
}

/** 写入（或纠正）<Key>.txt；换 Key 时清理内容仍是旧 Key 的旧文件 */
function ensureKeyFile(key, prevKey, site) {
  if (!KEY_RE.test(String(key || ''))) return null;
  const dir = keyFileDir(site);
  if (!dir) {
    return { ok: false, dir: '', file: '', exists: false, error: '未找到站点根目录（可在 .env 设置 BLOG_ROOT 指定）' };
  }
  const file = path.join(dir, `${key}.txt`);
  try {
    let current = null;
    try {
      current = fs.readFileSync(file, 'utf8');
    } catch {
      /* 文件还不存在 */
    }
    if (current !== key) {
      fs.writeFileSync(file, key, { mode: 0o644 });
      try {
        // 与站点首页保持同一属主，方便 nginx 读取
        const st = fs.statSync(path.join(dir, 'index.html'));
        fs.chownSync(file, st.uid, st.gid);
      } catch {
        /* 非 root 或没有 index.html 时忽略 */
      }
    }
    if (prevKey && prevKey !== key && KEY_RE.test(prevKey)) {
      const old = path.join(dir, `${prevKey}.txt`);
      try {
        if (fs.readFileSync(old, 'utf8') === prevKey) fs.unlinkSync(old);
      } catch {
        /* 旧文件不存在则忽略 */
      }
    }
    return { ok: true, dir, file, exists: true, error: null };
  } catch (err) {
    return { ok: false, dir, file, exists: false, error: keyFileError(err) };
  }
}

function removeKeyFile(prevKey, site) {
  if (!prevKey || !KEY_RE.test(prevKey)) return;
  const dir = keyFileDir(site);
  if (!dir) return;
  const file = path.join(dir, `${prevKey}.txt`);
  try {
    if (fs.readFileSync(file, 'utf8') === prevKey) fs.unlinkSync(file);
  } catch {
    /* 忽略 */
  }
}

/** 当前 Key 的校验文件状态（供后台展示） */
function keyFileStatus(site) {
  const cfg = config();
  if (!cfg.bing_key) return null;
  const dir = keyFileDir(site);
  if (!dir) return { ok: false, dir: '', file: '', exists: false, error: '未找到站点根目录（可在 .env 设置 BLOG_ROOT 指定）' };
  const file = path.join(dir, `${cfg.bing_key}.txt`);
  let exists = false;
  try {
    exists = fs.readFileSync(file, 'utf8') === cfg.bing_key;
  } catch {
    /* 未写入 */
  }
  return { ok: exists, dir, file, exists, error: exists ? null : '校验文件尚未写入站点根目录' };
}

/** 站点地址解析顺序：友链设置里的博客主域名（owner_url）→ 第一个启用中的 HTTPS 监控 */
function resolveSite() {
  const candidates = [getSetting('owner_url')];
  for (const raw of candidates) {
    try {
      const u = new URL(String(raw || '').trim());
      if (/^https?:$/.test(u.protocol) && u.hostname) return { origin: u.origin, host: u.hostname.toLowerCase() };
    } catch {
      /* 继续下一个 */
    }
  }
  const row = db
    .prepare("SELECT url FROM monitors WHERE active = 1 AND url LIKE 'https://%' ORDER BY sort ASC, id ASC LIMIT 1")
    .get();
  if (row) {
    try {
      const u = new URL(row.url);
      if (u.hostname) return { origin: u.origin, host: u.hostname.toLowerCase() };
    } catch {
      /* ignore */
    }
  }
  return null;
}

function sitemapUrl(site) {
  const custom = String(getSetting('index_sitemap') || '').trim();
  return custom || `${site.origin}/sitemap.xml`;
}

// ---------- sitemap 解析 ----------

function decodeXml(s) {
  return String(s || '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')
    .trim();
}

/** 解析 sitemap XML（urlset 或 sitemapindex），返回 { isIndex, locs } */
function parseSitemap(xml) {
  const text = String(xml || '');
  const locs = [...text.matchAll(/<loc>\s*([\s\S]*?)\s*<\/loc>/gi)]
    .map((m) => decodeXml(m[1]))
    .filter(Boolean);
  const isIndex = /<sitemapindex[\s>]/i.test(text) && !/<urlset[\s>]/i.test(text);
  return { isIndex, locs };
}

function normalizeUrl(raw) {
  try {
    const u = new URL(String(raw || '').trim());
    if (!/^https?:$/.test(u.protocol)) return '';
    u.hash = '';
    return u.toString();
  } catch {
    return '';
  }
}

/**
 * 读取 sitemap 并收集属于本站的页面 URL。
 * sitemapindex 会展开子 sitemap（最多两层、20 个文件、5000 条 URL）。
 */
async function collectSitemapUrls(entryUrl, siteHost, opts = {}) {
  const maxUrls = opts.maxUrls || MAX_URLS;
  const maxSitemaps = opts.maxSitemaps || MAX_SITEMAPS;
  const seenMaps = new Set();
  const urls = new Set();
  const errors = [];
  const queue = [{ url: entryUrl, depth: 0 }];
  let truncated = false;

  while (queue.length && seenMaps.size < maxSitemaps) {
    const { url, depth } = queue.shift();
    if (seenMaps.has(url)) continue;
    seenMaps.add(url);
    let xml;
    try {
      xml = await feed.fetchText(url, 12000);
    } catch (err) {
      errors.push({ url, error: (err && err.message) || '读取失败' });
      continue;
    }
    const { isIndex, locs } = parseSitemap(xml);
    if (isIndex) {
      if (depth >= 2) continue;
      for (const loc of locs) {
        if (seenMaps.size + queue.length >= maxSitemaps) {
          truncated = true;
          break;
        }
        if (/^https?:\/\//i.test(loc)) queue.push({ url: loc, depth: depth + 1 });
      }
      continue;
    }
    for (const loc of locs) {
      const normalized = normalizeUrl(loc);
      if (!normalized) continue;
      const host = new URL(normalized).hostname.toLowerCase();
      if (siteHost && host !== siteHost) continue;
      urls.add(normalized);
      if (urls.size >= maxUrls) {
        truncated = true;
        break;
      }
    }
  }
  return { urls: [...urls], errors, truncated, sitemaps: seenMaps.size };
}

// ---------- HTTP 提交 ----------

async function postJson(url, body, contentType, timeoutMs = 10000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': contentType, 'user-agent': `beacon-monitor/${VERSION}` },
      body,
      redirect: 'manual',
      signal: ctrl.signal,
    });
    const text = await res.text().catch(() => '');
    return { status: res.status, ok: res.status >= 200 && res.status < 300, text };
  } catch (err) {
    return {
      status: 0,
      ok: false,
      text: '',
      error: err && err.name === 'AbortError' ? '请求超时' : (err && err.message) || '请求失败',
    };
  } finally {
    clearTimeout(timer);
  }
}

function parseBaiduResponse(res, count) {
  if (!res.status) return { ok: false, error: res.error || '请求失败' };
  let data = null;
  try {
    data = JSON.parse(res.text);
  } catch {
    data = null;
  }
  if (!res.ok) {
    const detail = data && (data.message || data.error) ? `：${data.message || data.error}` : '';
    return { ok: false, error: `百度返回 HTTP ${res.status}${detail}` };
  }
  if (!data) return { ok: false, error: '百度返回内容无法解析' };
  if (data.error) {
    return { ok: false, error: `${data.error}${data.message ? '：' + data.message : ''}`.slice(0, 200) };
  }
  const success = Number(data.success) || 0;
  const rejected = [...(data.not_same_site || []), ...(data.not_valid || [])];
  if (success <= 0) {
    return {
      ok: false,
      error: rejected.length ? `${rejected.length} 条 URL 未被接收（站点不匹配或格式不合法）` : '百度未接收任何 URL',
    };
  }
  return { ok: true, accepted: success, rejected: rejected.length, remain: data.remain };
}

function parseIndexNowResponse(res) {
  if (!res.status) return { ok: false, error: res.error || '请求失败' };
  if (res.ok) return { ok: true };
  const text = String(res.text || '').trim().slice(0, 160);
  const hint =
    res.status === 403
      ? 'Key 校验失败，确认站点根目录能访问 <key>.txt 且内容与 Key 一致'
      : res.status === 422
        ? 'URL 不属于该站点或 Key 不匹配'
        : res.status === 429
          ? '请求过于频繁，稍后再试'
          : '';
  return {
    ok: false,
    error: `IndexNow 返回 HTTP ${res.status}${hint ? '：' + hint : text ? '：' + text : ''}`.slice(0, 240),
  };
}

async function submitBaidu(urls, site, token) {
  // 百度要求 site 原样传站点地址，做 URL 编码会返回 400 site init fail
  const endpoint = `${BAIDU_ENDPOINT()}?site=${site.origin}&token=${encodeURIComponent(token)}`;
  const markOk = db.prepare("UPDATE index_url SET baidu_state = 'ok', baidu_at = ?, baidu_error = ? WHERE url = ?");
  const markFail = db.prepare("UPDATE index_url SET baidu_state = 'fail', baidu_at = ?, baidu_error = ? WHERE url = ?");
  const now = Date.now();
  let accepted = 0;
  let failed = 0;
  let lastError = '';
  for (let i = 0; i < urls.length; i += BAIDU_BATCH) {
    const batch = urls.slice(i, i + BAIDU_BATCH);
    const res = await postJson(endpoint, batch.join('\n'), 'text/plain', 10000);
    const out = parseBaiduResponse(res, batch.length);
    if (out.ok) {
      accepted += batch.length;
      const remain = out.remain != null ? `今日剩余额度 ${out.remain}` : null;
      for (const u of batch) markOk.run(now, remain, u);
    } else {
      failed += batch.length;
      lastError = out.error || '提交失败';
      for (const u of batch) markFail.run(now, lastError, u);
    }
  }
  return { engine: 'baidu', submitted: accepted, failed, error: failed ? lastError : null };
}

async function submitIndexNow(urls, site, key) {
  const keyLocation = `${site.origin}/${encodeURIComponent(key)}.txt`;
  const markOk = db.prepare("UPDATE index_url SET bing_state = 'ok', bing_at = ?, bing_error = NULL WHERE url = ?");
  const markFail = db.prepare("UPDATE index_url SET bing_state = 'fail', bing_at = ?, bing_error = ? WHERE url = ?");
  const now = Date.now();
  let accepted = 0;
  let failed = 0;
  let lastError = '';
  for (let i = 0; i < urls.length; i += BING_BATCH) {
    const batch = urls.slice(i, i + BING_BATCH);
    const payload = JSON.stringify({ host: site.host, key, keyLocation, urlList: batch });
    const res = await postJson(INDEXNOW_ENDPOINT(), payload, 'application/json; charset=utf-8', 12000);
    const out = parseIndexNowResponse(res);
    if (out.ok) {
      accepted += batch.length;
      for (const u of batch) markOk.run(now, u);
    } else {
      failed += batch.length;
      lastError = out.error || '提交失败';
      for (const u of batch) markFail.run(now, lastError, u);
    }
  }
  return { engine: 'indexnow', submitted: accepted, failed, error: failed ? lastError : null };
}

let submitting = false;

/**
 * 提交所有还没成功的新 URL（baseline 不提交）。
 * 每个引擎每轮最多 100 条，失败的下次扫描会重试。
 */
async function submitPending() {
  if (submitting) return { busy: true };
  submitting = true;
  try {
    const site = resolveSite();
    if (!site) return { skipped: true, reason: '未配置站点地址' };
    const cfg = config();
    const out = { baidu: null, bing: null, skipped: false };
    if (!cfg.baidu_token && !cfg.bing_key) {
      return { skipped: true, reason: '未配置百度 Token 或 IndexNow Key，已发现的新 URL 会先记为待提交' };
    }
    const siteKey = site.origin;
    if (cfg.baidu_token) {
      const rows = db
        .prepare(
          `SELECT url FROM index_url
            WHERE site = ? AND baseline = 0 AND (baidu_state IS NULL OR baidu_state = 'fail')
            ORDER BY first_seen ASC, id ASC LIMIT 100`
        )
        .all(siteKey);
      out.baidu = rows.length
        ? await submitBaidu(rows.map((r) => r.url), site, cfg.baidu_token)
        : { engine: 'baidu', submitted: 0, failed: 0, error: null, note: '没有待提交的 URL' };
    }
    if (cfg.bing_key) {
      const rows = db
        .prepare(
          `SELECT url FROM index_url
            WHERE site = ? AND baseline = 0 AND (bing_state IS NULL OR bing_state = 'fail')
            ORDER BY first_seen ASC, id ASC LIMIT 100`
        )
        .all(siteKey);
      out.bing = rows.length
        ? await submitIndexNow(rows.map((r) => r.url), site, cfg.bing_key)
        : { engine: 'indexnow', submitted: 0, failed: 0, error: null, note: '没有待提交的 URL' };
    }
    return out;
  } finally {
    submitting = false;
  }
}

// ---------- 扫描 ----------

let scanning = false;

function recordResult(result) {
  setSetting('index_last_result', JSON.stringify(result).slice(0, 4000));
}

async function scan({ manual = true } = {}) {
  if (scanning) return { ok: false, busy: true, error: '正在扫描中，请稍候' };
  scanning = true;
  const startedAt = Date.now();
  setSetting('index_last_scan', String(startedAt));
  try {
    const site = resolveSite();
    if (!site) {
      const error = '请先配置站点地址：可在本页「站点地址」填写，或到「站点设置」填写站点网址';
      recordResult({ ok: false, at: startedAt, error });
      return { ok: false, error };
    }
    const mapUrl = sitemapUrl(site);
    let collected;
    try {
      collected = await collectSitemapUrls(mapUrl, site.host);
    } catch (err) {
      const error = `读取 sitemap 失败：${(err && err.message) || '未知错误'}`;
      recordResult({ ok: false, at: startedAt, sitemap: mapUrl, error });
      return { ok: false, error, sitemap: mapUrl };
    }
    const { urls, errors, truncated, sitemaps } = collected;
    if (!urls.length) {
      const firstError = errors.length ? errors[0].error : '';
      const error = firstError
        ? `读取 sitemap 失败：${firstError}（${errors[0].url}）`
        : `sitemap 里没有找到属于 ${site.host} 的页面地址`;
      recordResult({ ok: false, at: startedAt, sitemap: mapUrl, error, errors: errors.slice(0, 3) });
      return { ok: false, error, sitemap: mapUrl, errors: errors.slice(0, 3) };
    }

    const now = Date.now();
    const siteKey = site.origin;
    const existing = new Set(db.prepare('SELECT url FROM index_url WHERE site = ?').all(siteKey).map((r) => r.url));
    const hadAny = existing.size > 0;
    const insert = db.prepare(
      'INSERT OR IGNORE INTO index_url (url, site, first_seen, last_seen, baseline) VALUES (?, ?, ?, ?, ?)'
    );
    const touch = db.prepare('UPDATE index_url SET last_seen = ? WHERE url = ?');
    let added = 0;
    let baselineAdded = 0;
    const tx = db.transaction(() => {
      for (const u of urls) {
        if (existing.has(u)) {
          touch.run(now, u);
          continue;
        }
        // 该站点第一次扫描时把存量文章都记为 baseline，不推送
        const baseline = hadAny ? 0 : 1;
        const info = insert.run(u, siteKey, now, now, baseline);
        if (info.changes) {
          added += 1;
          if (baseline) baselineAdded += 1;
          existing.add(u);
        }
      }
    });
    tx();

    const submit = await submitPending();
    const result = {
      ok: true,
      at: now,
      sitemap: mapUrl,
      found: urls.length,
      sitemaps,
      added,
      baseline_added: baselineAdded,
      truncated: Boolean(truncated),
      submitted: submit && !submit.skipped ? { baidu: submit.baidu, bing: submit.bing } : null,
      submit_skipped: submit && submit.skipped ? submit.reason : null,
      errors: errors.slice(0, 3),
    };
    recordResult(result);
    return result;
  } catch (err) {
    const error = (err && err.message) || '扫描失败';
    recordResult({ ok: false, at: startedAt, error });
    return { ok: false, error };
  } finally {
    scanning = false;
  }
}

// ---------- 后台总览 ----------

function overview() {
  const site = resolveSite();
  const cfg = config();
  const siteKey = site ? site.origin : '';
  const agg =
    db
      .prepare(
        `SELECT COUNT(*) AS total,
                COALESCE(SUM(baseline = 1), 0) AS baseline,
                COALESCE(SUM(baseline = 0 AND COALESCE(baidu_state, '') <> 'ok' AND COALESCE(bing_state, '') <> 'ok'), 0) AS pending,
                COALESCE(SUM(baidu_state = 'ok'), 0) AS baidu_ok,
                COALESCE(SUM(baidu_state = 'fail'), 0) AS baidu_fail,
                COALESCE(SUM(bing_state = 'ok'), 0) AS bing_ok,
                COALESCE(SUM(bing_state = 'fail'), 0) AS bing_fail
           FROM index_url WHERE site = ?`
      )
      .get(siteKey) || {};
  const rows = db
    .prepare(
      `SELECT url, first_seen, last_seen, baseline, baidu_state, baidu_at, baidu_error, bing_state, bing_at, bing_error
         FROM index_url WHERE site = ? ORDER BY first_seen DESC, id DESC LIMIT 200`
    )
    .all(siteKey);
  return {
    site: site ? site.origin : '',
    sitemap: site ? sitemapUrl(site) : '',
    config: {
      sitemap: cfg.sitemap,
      baidu_token: cfg.baidu_token,
      bing_key: cfg.bing_key,
      auto: cfg.auto,
      interval_hours: cfg.interval_hours,
      last_scan: cfg.last_scan,
    },
    counts: {
      total: Number(agg.total) || 0,
      baseline: Number(agg.baseline) || 0,
      pending: Number(agg.pending) || 0,
      baidu_ok: Number(agg.baidu_ok) || 0,
      baidu_fail: Number(agg.baidu_fail) || 0,
      bing_ok: Number(agg.bing_ok) || 0,
      bing_fail: Number(agg.bing_fail) || 0,
    },
    last: cfg.last_result,
    key_file: keyFileStatus(site),
    rows,
  };
}

// ---------- 定时 ----------

let timer = null;

async function autoTick() {
  if (getSetting('index_auto', '1') !== '1') return { skipped: true };
  const last = Number(getSetting('index_last_scan')) || 0;
  const hours = clampInt(getSetting('index_interval_hours', '6'), 1, 168, 6);
  if (Date.now() - last < hours * HOUR) return { skipped: true };
  if (!resolveSite()) return { skipped: true };
  return scan({ manual: false });
}

function start() {
  if (timer) return;
  const tick = () => {
    autoTick()
      .then((r) => {
        if (!r || !r.ok) return;
        const fresh = Math.max(0, (r.added || 0) - (r.baseline_added || 0));
        const sub =
          (r.submitted && r.submitted.baidu ? r.submitted.baidu.submitted || 0 : 0) +
          (r.submitted && r.submitted.bing ? r.submitted.bing.submitted || 0 : 0);
        if (fresh || sub) {
          console.log(`[index] sitemap 扫描完成：发现 ${r.found} 条，新增 ${fresh} 条，推送成功 ${sub} 次`);
        } else if (r.baseline_added) {
          console.log(`[index] 首次扫描完成：发现 ${r.found} 条，已记为基线（不提交）`);
        }
      })
      .catch((err) => console.warn('[index] 自动扫描失败:', err.message));
  };
  setTimeout(tick, 90 * 1000).unref?.();
  timer = setInterval(tick, 10 * 60 * 1000);
  timer.unref?.();
}

module.exports = {
  migrate,
  parseSitemap,
  collectSitemapUrls,
  resolveSite,
  config,
  saveConfig,
  scan,
  submitPending,
  overview,
  start,
  autoTick,
};
