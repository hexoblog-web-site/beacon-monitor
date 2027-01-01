'use strict';

/**
 * 友链申请与友圈聚合（规划中 1.1.0）
 *
 * 一条链：提交申请 → 站长审核 → 进友链库 → 自动发现 RSS → 定时抓文章 → 前台渲染。
 * 数据仍然只存在这台机器上，不对外共享。
 */

const crypto = require('crypto');
const { db, getSetting } = require('./db');
const feed = require('./feed');
const { getCertInfo } = require('./checker');
const { parseLinkYml } = require('./link-yml');

const POST_PER_FRIEND = 20;
const POST_TOTAL = 500;
const FETCH_CONCURRENCY = 3;

function migrateSchema() {
db.exec(`
CREATE TABLE IF NOT EXISTS friend_link (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  name            TEXT    NOT NULL,
  url             TEXT    NOT NULL UNIQUE,
  avatar          TEXT,
  desc            TEXT,
  email           TEXT,
  rss             TEXT,
  status          TEXT    NOT NULL DEFAULT 'pending',
  mutual          INTEGER,
  note            TEXT,
  ip_hash         TEXT,
  created_at      INTEGER NOT NULL,
  reviewed_at     INTEGER,
  checked_at      INTEGER,
  feed_state      TEXT,
  feed_error      TEXT,
  feed_fetched_at INTEGER
);

CREATE TABLE IF NOT EXISTS friend_post (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  link_id      INTEGER NOT NULL REFERENCES friend_link(id) ON DELETE CASCADE,
  title        TEXT,
  url          TEXT    NOT NULL UNIQUE,
  summary      TEXT,
  published_at INTEGER,
  fetched_at   INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_friend_post_time ON friend_post (published_at DESC);
CREATE INDEX IF NOT EXISTS idx_friend_post_link ON friend_post (link_id);
  `);

// ---------- 轻量迁移：friend_link 增加 group_name 分组列 ----------
// 轻量迁移：friend_link 增加分组等列（仅执行一次，幂等）
  const cols = db.prepare('PRAGMA table_info(friend_link)').all().map((c) => c.name);
  if (!cols.includes('group_name')) {
    db.exec("ALTER TABLE friend_link ADD COLUMN group_name TEXT NOT NULL DEFAULT '未分组'");
  }
  if (!cols.includes('site_state')) {
    db.exec('ALTER TABLE friend_link ADD COLUMN site_state TEXT');
  }
  if (!cols.includes('site_error')) {
    db.exec('ALTER TABLE friend_link ADD COLUMN site_error TEXT');
  }
  // 友链站点证书：巡检时顺带读一次 TLS 证书，临近过期算异常
  if (!cols.includes('cert_days')) {
    db.exec('ALTER TABLE friend_link ADD COLUMN cert_days INTEGER');
  }
  if (!cols.includes('cert_expires_at')) {
    db.exec('ALTER TABLE friend_link ADD COLUMN cert_expires_at INTEGER');
  }
  // 对齐主流 Hexo 友链主题的扩展字段（Butterfly flexcard / Solitude 等），以及持续失联起始时间
  if (!cols.includes('siteshot')) {
    db.exec('ALTER TABLE friend_link ADD COLUMN siteshot TEXT');
  }
  if (!cols.includes('tag')) {
    db.exec('ALTER TABLE friend_link ADD COLUMN tag TEXT');
  }
  if (!cols.includes('color')) {
    db.exec('ALTER TABLE friend_link ADD COLUMN color TEXT');
  }
  if (!cols.includes('down_since')) {
    db.exec('ALTER TABLE friend_link ADD COLUMN down_since INTEGER');
  }
  // 历史数据：从 note 里的「分组:X」回填（仅处理仍是默认分组的行，幂等可重复执行）
  const rows = db
    .prepare(
      "SELECT id, note FROM friend_link WHERE (group_name IS NULL OR group_name = '未分组') AND note LIKE '%分组:%'"
    )
    .all();
  if (rows.length) {
    const upd = db.prepare('UPDATE friend_link SET group_name = ? WHERE id = ?');
    const tx = db.transaction(() => {
      for (const r of rows) {
        const i = r.note.indexOf('分组:');
        if (i < 0) continue;
        let g = r.note.slice(i + 3);
        const bar = g.indexOf(' | ');
        if (bar >= 0) g = g.slice(0, bar);
        g = g.trim();
        if (g) upd.run(g, r.id);
      }
    });
    tx();
  }

// ---------- 待确认更新队列 ----------
// 同一个 URL 只想改个别字段（头像/简介等）时，不直接覆盖原记录，
// 而是把「新值」放进这里排队；原友链保持在线，等站长在后台点「覆盖」才真正生效。
db.exec(`
CREATE TABLE IF NOT EXISTS friend_link_update (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  link_id    INTEGER NOT NULL,
  name       TEXT,
  url        TEXT    NOT NULL,
  avatar     TEXT,
  desc       TEXT,
  email      TEXT,
  rss        TEXT,
  note       TEXT,
  ip_hash    TEXT,
  status     TEXT    NOT NULL DEFAULT 'pending',
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_friend_link_update_link ON friend_link_update (link_id);
`);

}

const STATUSES = ['pending', 'approved', 'rejected'];

// ---------- 通用 ----------

function cleanStr(raw, max) {
  return String(raw == null ? '' : raw)
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}

function normalizeSiteUrl(raw) {
  let parsed;
  try {
    parsed = new URL(String(raw || '').trim());
  } catch {
    throw new Error('地址格式不正确，需要以 http:// 或 https:// 开头');
  }
  if (!/^https?:$/.test(parsed.protocol)) throw new Error('只支持 http / https 地址');
  const path = parsed.pathname.replace(/\/+$/, '');
  return parsed.origin + path;
}

function myHost() {
  const raw = String(getSetting('site_url') || process.env.SITE_URL || '').trim();
  if (!raw) return '';
  try {
    return new URL(raw).hostname;
  } catch {
    return '';
  }
}

// ---------- 友链 CRUD ----------

let listAllStmt, listByStatus, getStmt, getByUrlStmt;
function prepareFriendStmts() {
listAllStmt = db.prepare(
  'SELECT * FROM friend_link WHERE status = ? ORDER BY created_at DESC'
);
listByStatus = db.prepare('SELECT * FROM friend_link ORDER BY created_at DESC');
getStmt = db.prepare('SELECT * FROM friend_link WHERE id = ?');
getByUrlStmt = db.prepare('SELECT * FROM friend_link WHERE url = ?');
}

function listLinks(status) {
  if (status && STATUSES.includes(status)) return listAllStmt.all(status);
  return listByStatus.all();
}

function getLink(id) {
  return getStmt.get(Number(id)) || null;
}

function duplicateError(link) {
  const err = new Error('这个站点已经在列表里了');
  err.code = 'DUPLICATE';
  err.existing = { id: link.id, name: link.name, url: link.url, status: link.status };
  return err;
}

function normalizeColor(raw) {
  const v = cleanStr(raw, 16);
  return /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.test(v) ? v : '';
}

function normalizeProvided(input) {
  return {
    name: cleanStr(input.name, 40),
    avatar: cleanStr(input.avatar, 300),
    desc: cleanStr(input.desc, 120),
    email: cleanStr(input.email, 120),
    rss: cleanStr(input.rss, 300),
    group_name: cleanStr(input.group_name, 40),
    siteshot: cleanStr(input.siteshot, 300),
    tag: cleanStr(input.tag, 30),
    color: normalizeColor(input.color),
    note: cleanStr(input.note, 200),
  };
}

/** 用输入里的非空字段覆盖已存在友链；空字段保留原值（支持「只改头像」这类局部修改） */
function mergeIntoLink(id, input) {
  const cur = getLink(id);
  if (!cur) throw new Error('友链不存在');
  const v = normalizeProvided(input);
  const merged = {
    id,
    name: v.name || cur.name,
    avatar: v.avatar || cur.avatar || null,
    desc: v.desc || cur.desc || null,
    email: v.email || cur.email || null,
    rss: v.rss || cur.rss || null,
    group_name: v.group_name || cur.group_name || '未分组',
    siteshot: v.siteshot || cur.siteshot || null,
    tag: v.tag || cur.tag || null,
    color: v.color || cur.color || null,
    note: v.note || cur.note || null,
  };
  db.prepare(
    `UPDATE friend_link
        SET name = @name, avatar = @avatar, desc = @desc,
            email = @email, rss = @rss, group_name = @group_name,
            siteshot = @siteshot, tag = @tag, color = @color, note = @note
      WHERE id = @id`
  ).run(merged);
  return getLink(id);
}

function createLink(input, { overwrite = false } = {}) {
  const url = normalizeSiteUrl(input.url);
  const existing = getByUrlStmt.get(url);
  if (existing) {
    if (!overwrite) throw duplicateError(existing);
    return mergeIntoLink(existing.id, input);
  }

  const row = {
    name: cleanStr(input.name, 40) || new URL(url).host,
    url,
    avatar: cleanStr(input.avatar, 300) || null,
    desc: cleanStr(input.desc, 120) || null,
    email: cleanStr(input.email, 120) || null,
    rss: cleanStr(input.rss, 300) || null,
    group_name: cleanStr(input.group_name, 40) || '未分组',
    siteshot: cleanStr(input.siteshot, 300) || null,
    tag: cleanStr(input.tag, 30) || null,
    color: normalizeColor(input.color) || null,
    status: STATUSES.includes(input.status) ? input.status : 'pending',
    note: cleanStr(input.note, 200) || null,
    created_at: Date.now(),
    reviewed_at: input.status === 'approved' ? Date.now() : null,
  };

  const info = db
    .prepare(
      `INSERT INTO friend_link
         (name, url, avatar, desc, email, rss, group_name, siteshot, tag, color, status, note, created_at, reviewed_at)
       VALUES
         (@name, @url, @avatar, @desc, @email, @rss, @group_name, @siteshot, @tag, @color, @status, @note, @created_at, @reviewed_at)`
    )
    .run(row);

  return getLink(info.lastInsertRowid);
}

/**
 * 批量导入 link.yml：解析文本 → 校验 URL → 自动去重（已存在或文件内重复的跳过）→ 写入。
 * approve=true 直接通过审核，否则进入待审核队列。返回导入统计与失败明细。
 */
function importLinks(text, { approve = false } = {}) {
  const items = parseLinkYml(text);
  if (items.length > 2000) throw new Error('一次最多导入 2000 条友链，请拆分文件后重试');

  const result = { total: items.length, imported: 0, skipped: 0, failed: 0, errors: [] };
  const seen = new Set();
  const status = approve ? 'approved' : 'pending';

  for (const item of items) {
    if (seen.has(item.url)) {
      result.skipped += 1;
      continue;
    }
    seen.add(item.url);
    try {
      createLink(
        {
          name: item.name,
          url: item.url,
          avatar: item.avatar,
          desc: item.desc,
          group_name: item.group,
          siteshot: item.siteshot,
          tag: item.tag,
          color: item.color,
          status,
        },
        { overwrite: false }
      );
      result.imported += 1;
    } catch (err) {
      if (err.code === 'DUPLICATE') {
        result.skipped += 1;
      } else {
        result.failed += 1;
        if (result.errors.length < 20) {
          result.errors.push({ name: item.name || '', url: item.url || '', error: err.message });
        }
      }
    }
  }
  return result;
}

function updateLink(id, input) {
  const current = getLink(id);
  if (!current) throw new Error('友链不存在');

  const merged = {
    id,
    name: cleanStr(input.name ?? current.name, 40) || current.name,
    url: input.url ? normalizeSiteUrl(input.url) : current.url,
    avatar: cleanStr(input.avatar ?? current.avatar, 300) || null,
    desc: cleanStr(input.desc ?? current.desc, 120) || null,
    email: cleanStr(input.email ?? current.email, 120) || null,
    rss: cleanStr(input.rss ?? current.rss, 300) || null,
    group_name: cleanStr(input.group_name ?? current.group_name, 40) || '未分组',
    siteshot: cleanStr(input.siteshot ?? current.siteshot, 300) || null,
    tag: cleanStr(input.tag ?? current.tag, 30) || null,
    color: normalizeColor(input.color ?? current.color) || null,
    note: cleanStr(input.note ?? current.note, 200) || null,
  };

  db.prepare(
    `UPDATE friend_link
        SET name = @name, url = @url, avatar = @avatar, desc = @desc,
            email = @email, rss = @rss, group_name = @group_name,
            siteshot = @siteshot, tag = @tag, color = @color, note = @note
      WHERE id = @id`
  ).run(merged);

  return getLink(id);
}

function deleteLink(id) {
  return db.prepare('DELETE FROM friend_link WHERE id = ?').run(Number(id)).changes > 0;
}

/**
 * 公开申请：
 *  - URL 不存在 → 落一个 pending 新单子；
 *  - URL 已存在但未确认覆盖 → 抛 DUPLICATE（前端弹「是否申请更新」）；
 *  - URL 已存在且确认覆盖 → 写入待确认更新队列，原友链保持在线，等站长确认。
 */
function apply(input, { ipHash, overwrite = false } = {}) {
  const name = cleanStr(input.name, 40);
  if (name.length < 2) throw new Error('站点名称太短');
  const url = normalizeSiteUrl(input.url);

  const email = cleanStr(input.email, 120);
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('邮箱格式不正确');

  const existing = getByUrlStmt.get(url);
  if (existing) {
    if (!overwrite) throw duplicateError(existing);
    const info = db
      .prepare(
        `INSERT INTO friend_link_update (link_id, name, url, avatar, desc, email, rss, note, ip_hash, status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)`
      )
      .run(
        existing.id,
        name,
        url,
        cleanStr(input.avatar, 300) || null,
        cleanStr(input.desc, 120) || null,
        email || null,
        cleanStr(input.rss, 300) || null,
        cleanStr(input.note, 200) || null,
        ipHash || null,
        Date.now()
      );
    return { kind: 'update', id: info.lastInsertRowid, target: existing };
  }

  const recent = ipHash
    ? db
        .prepare(
          "SELECT COUNT(*) AS n FROM friend_link WHERE ip_hash = ? AND created_at > ? "
        )
        .get(ipHash, Date.now() - 3600000).n
    : 0;
  if (recent >= 3) throw new Error('提交太频繁，请一小时后再试');

  const info = db
    .prepare(
      `INSERT INTO friend_link (name, url, avatar, desc, email, rss, ip_hash, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?)`
    )
    .run(
      name,
      url,
      cleanStr(input.avatar, 300) || null,
      cleanStr(input.desc, 120) || null,
      email || null,
      cleanStr(input.rss, 300) || null,
      ipHash || null,
      Date.now()
    );

  return { kind: 'new', link: getLink(info.lastInsertRowid) };
}

// ---------- 待确认更新：查 / 列 / 覆盖 / 拒绝 ----------

/** 公开查重：只回是否已存在 + 站点名，不泄露邮箱等隐私 */
function publicCheck(rawUrl) {
  let url;
  try {
    url = normalizeSiteUrl(rawUrl);
  } catch {
    return { exists: false };
  }
  const link = getByUrlStmt.get(url);
  if (!link) return { exists: false };
  return { exists: true, name: link.name, status: link.status };
}

/** 后台列表用：带出原友链的旧值，方便对比 */
function listUpdates(status = 'pending') {
  return db
    .prepare(
      `SELECT u.*,
              l.name   AS target_name,
              l.url    AS target_url,
              l.avatar AS target_avatar,
              l.desc   AS target_desc,
              l.rss    AS target_rss,
              l.status AS target_status
         FROM friend_link_update u
         LEFT JOIN friend_link l ON l.id = u.link_id
        WHERE u.status = ?
        ORDER BY u.created_at DESC`
    )
    .all(status);
}

/** 后台「覆盖」：把更新申请里的非空字段写回原友链，然后删掉申请 */
function applyUpdate(id) {
  const u = db.prepare('SELECT * FROM friend_link_update WHERE id = ?').get(Number(id));
  if (!u) throw new Error('更新申请不存在');
  const target = getLink(u.link_id);
  if (!target) throw new Error('原友链已被删除');

  const keep = (v, fallback) => (v != null && String(v).trim() !== '' ? v : fallback);
  const merged = {
    id: target.id,
    name: keep(u.name, target.name),
    avatar: keep(u.avatar, target.avatar) || null,
    desc: keep(u.desc, target.desc) || null,
    email: keep(u.email, target.email) || null,
    rss: keep(u.rss, target.rss) || null,
    group_name: target.group_name || '未分组',
    note: target.note || null,
  };

  db.transaction(() => {
    db.prepare(
      `UPDATE friend_link
          SET name = @name, avatar = @avatar, desc = @desc,
              email = @email, rss = @rss, group_name = @group_name, note = @note
        WHERE id = @id`
    ).run(merged);
    db.prepare('DELETE FROM friend_link_update WHERE id = ?').run(Number(id));
  })();

  return getLink(target.id);
}

/** 后台「拒绝」：直接删掉这条更新申请，原友链不受影响 */
function rejectUpdate(id) {
  return (
    db
      .prepare("DELETE FROM friend_link_update WHERE id = ? AND status = 'pending'")
      .run(Number(id)).changes > 0
  );
}

function review(id, status, note) {
  if (!['approved', 'rejected', 'pending'].includes(status)) throw new Error('状态不合法');
  const link = getLink(id);
  if (!link) throw new Error('友链不存在');

  db.prepare(
    'UPDATE friend_link SET status = ?, note = ?, reviewed_at = ? WHERE id = ?'
  ).run(status, cleanStr(note, 200) || null, Date.now(), Number(id));

  return getLink(id);
}

// ---------- 检测与抓取 ----------

function stripHost(raw) {
  return String(raw || '')
    .replace(/^https?:\/\//i, '')
    .replace(/^www\./i, '')
    .replace(/\/.*$/, '')
    .toLowerCase();
}

/** 常见主题的友链页路径（按常见程度排序） */
const FRIEND_PAGE_PATHS = ['/links/', '/friends/', '/link/', '/friend/', '/links.html', '/friends.html'];

/** 持续失联天数：当天算 1 天，向上取整（与 Friend-Circle-Lite 一致） */
function downDays(downSince, now = Date.now()) {
  const since = Number(downSince);
  if (!since) return 0;
  return Math.max(1, Math.ceil((now - since) / 86400000));
}

/** 站点是否存在（首页可访问）+ 首页 / 友链页是否带本站链接 + HTTPS 证书剩余天数；不抓 RSS */
async function checkSiteAndBackLink(siteUrl, myHost) {
  let origin;
  try {
    origin = new URL(siteUrl).origin;
  } catch {
    return { site: 'down', siteError: '地址不合法', mutual: null, certDays: null, certExpiresAt: null };
  }
  // 证书检测与页面抓取并行，HTTPS 才有结果；失败不影响站点可达性判断
  const certPromise = getCertInfo(origin + '/').catch(() => null);
  const bare = stripHost(myHost);
  let out;
  try {
    const home = await feed.fetchText(origin + '/', 8000);
    if (!bare) out = { site: 'ok', siteError: null, mutual: null };
    else if (home.toLowerCase().includes(bare)) out = { site: 'ok', siteError: null, mutual: true };
    else {
      out = { site: 'ok', siteError: null, mutual: false };
      for (const page of FRIEND_PAGE_PATHS) {
        try {
          const html = await feed.fetchText(origin + page, 7000);
          if (html.toLowerCase().includes(bare)) {
            out.mutual = true;
            break;
          }
        } catch {
          /* 换下一个 */
        }
      }
    }
  } catch (err) {
    out = { site: 'down', siteError: cleanStr(err.message || '无法访问', 200), mutual: null };
  }
  const cert = await certPromise;
  return {
    ...out,
    certDays: cert && Number.isFinite(Number(cert.days)) ? Number(cert.days) : null,
    certExpiresAt: cert && cert.expiresAt ? cert.expiresAt : null,
  };
}

/** 单条检测：站点可访问性 + 互链 + 发现 feed，一次搞定，结果落库 */
async function check(id) {
  const link = getLink(id);
  if (!link) throw new Error('友链不存在');

  const host = myHost();
  const [site, found] = await Promise.all([
    checkSiteAndBackLink(link.url, host),
    feed.discoverFeed(link.url).catch((err) => ({ error: err.message, code: err.code })),
  ]);

  const noFeed = found.error && found.code === 'NO_FEED';
  const now = Date.now();
  const downSince = site.site === 'ok' ? null : link.down_since || now;
  const patch = {
    id: Number(id),
    mutual: site.mutual === null ? null : site.mutual ? 1 : 0,
    checked_at: now,
    site_state: site.site,
    site_error: site.siteError,
    down_since: downSince,
    cert_days: site.certDays ?? null,
    cert_expires_at: site.certExpiresAt ?? null,
    rss: found.feedUrl || link.rss || null,
    feed_state: found.error ? (noFeed ? 'none' : 'error') : 'ok',
    feed_error: found.error ? cleanStr(found.error, 200) : null,
  };

  db.prepare(
    `UPDATE friend_link
        SET mutual = @mutual, checked_at = @checked_at,
            site_state = @site_state, site_error = @site_error, down_since = @down_since,
            cert_days = @cert_days, cert_expires_at = @cert_expires_at,
            rss = @rss, feed_state = @feed_state, feed_error = @feed_error
      WHERE id = @id`
  ).run(patch);

  if (!found.error && Array.isArray(found.posts)) {
    savePosts(Number(id), found.posts);
    db.prepare('UPDATE friend_link SET feed_fetched_at = ? WHERE id = ?').run(Date.now(), Number(id));
  }

  return {
    mutual: site.mutual,
    site: site.site,
    siteError: site.siteError,
    certDays: site.certDays,
    certExpiresAt: site.certExpiresAt,
    hostMissing: !host,
    feedUrl: found.feedUrl || null,
    posts: found.posts?.length || 0,
    error: found.error || null,
  };
}

let checkingAll = false;

/** 一键检测：检查所有友链站点能否访问 + 是否含本站链接（不抓 RSS） */
async function checkAll() {
  if (checkingAll) return { busy: true };
  checkingAll = true;
  try {
    const links = db.prepare('SELECT id, name, url, down_since FROM friend_link ORDER BY id ASC').all();
    const host = myHost();
    const results = await feed.mapLimit(links, 3, async (link) => {
      const res = await checkSiteAndBackLink(link.url, host);
      const now = Date.now();
      const downSince = res.site === 'ok' ? null : link.down_since || now;
      db.prepare(
        `UPDATE friend_link
            SET mutual = ?, checked_at = ?, site_state = ?, site_error = ?, down_since = ?,
                cert_days = ?, cert_expires_at = ?
          WHERE id = ?`
      ).run(
        res.mutual === null ? null : res.mutual ? 1 : 0,
        now,
        res.site,
        res.siteError,
        downSince,
        res.certDays ?? null,
        res.certExpiresAt ?? null,
        link.id
      );
      return { id: link.id, name: link.name, url: link.url, ...res, downSince };
    });
    return {
      total: results.length,
      alive: results.filter((r) => r.site === 'ok').length,
      down: results.filter((r) => r.site !== 'ok').length,
      mutual: results.filter((r) => r.mutual === true).length,
      hostMissing: !host,
      results,
    };
  } finally {
    checkingAll = false;
  }
}

function savePosts(linkId, posts) {
  const insert = db.prepare(
    `INSERT OR IGNORE INTO friend_post (link_id, title, url, summary, published_at, fetched_at)
     VALUES (?, ?, ?, ?, ?, ?)`
  );
  const now = Date.now();
  const tx = db.transaction(() => {
    for (const post of posts) {
      insert.run(
        linkId,
        cleanStr(post.title, 200) || '(无标题)',
        post.url,
        cleanStr(post.summary, 240) || null,
        post.publishedAt || null,
        now
      );
    }
  });
  tx();
}

/** 抓一条友链的 RSS */
async function fetchOne(link) {
  try {
    let posts;
    let feedUrl = link.rss;

    if (feedUrl) {
      const xml = await feed.fetchText(feedUrl, 15000);
      posts = feed.parseFeed(xml, feedUrl);
      if (!posts.length) throw new Error('feed 里没有文章');
    } else {
      const found = await feed.discoverFeed(link.url);
      feedUrl = found.feedUrl;
      posts = found.posts;
    }

    savePosts(link.id, posts);
    db.prepare(
      `UPDATE friend_link
          SET rss = ?, feed_state = 'ok', feed_error = NULL, feed_fetched_at = ?
        WHERE id = ?`
    ).run(feedUrl, Date.now(), link.id);

    return { id: link.id, name: link.name, ok: true, count: posts.length };
  } catch (err) {
    // NO_FEED = 站点能打开但确实没提供 feed，标灰；网络类问题标红，下次还会再试
    const state = err.code === 'NO_FEED' ? 'none' : 'error';
    const detail = err.detail ? `${err.message}（${err.detail}）` : err.message;
    db.prepare('UPDATE friend_link SET feed_state = ?, feed_error = ? WHERE id = ?').run(
      state,
      cleanStr(detail, 200),
      link.id
    );
    return { id: link.id, name: link.name, ok: false, error: detail };
  }
}

let fetching = false;

/** 抓所有已通过的友链；可通过 onStart / onBegin / onResult 回调解出即时进度（供流式接口用） */
async function fetchAll({ forceDiscover = false, onStart = null, onBegin = null, onResult = null } = {}) {
  if (fetching) return { busy: true };
  fetching = true;
  const safeCall = (fn, ...args) => {
    if (typeof fn !== 'function') return;
    try {
      fn(...args);
    } catch {
      /* 回调异常不影响抓取本身 */
    }
  };

  try {
    const links = db
      .prepare("SELECT * FROM friend_link WHERE status = 'approved' ORDER BY id ASC")
      .all()
      .map((link) => (forceDiscover ? { ...link, rss: null } : link));

    safeCall(onStart, links.map((l) => ({ id: l.id, name: l.name, url: l.url })));

    let finished = 0;
    const results = await feed.mapLimit(links, FETCH_CONCURRENCY, async (link) => {
      safeCall(onBegin, { id: link.id, name: link.name, url: link.url });
      const r = await fetchOne(link);
      finished += 1;
      safeCall(onResult, r, { done: finished, total: links.length });
      return r;
    });
    trimPosts();

    return {
      total: links.length,
      ok: results.filter((r) => r.ok).length,
      failed: results.filter((r) => !r.ok).length,
      results,
    };
  } finally {
    fetching = false;
  }
}

/** 每站留最新 20 条，全局留 500 条，避免无限增长 */
function trimPosts() {
  db.exec(`
    DELETE FROM friend_post WHERE id IN (
      SELECT id FROM (
        SELECT id, ROW_NUMBER() OVER (
          PARTITION BY link_id ORDER BY COALESCE(published_at, fetched_at) DESC
        ) AS rn
        FROM friend_post
      ) WHERE rn > ${POST_PER_FRIEND}
    );
  `);
  db.exec(`
    DELETE FROM friend_post WHERE id NOT IN (
      SELECT id FROM friend_post
      ORDER BY COALESCE(published_at, fetched_at) DESC
      LIMIT ${POST_TOTAL}
    );
  `);
}

// ---------- 对外读 ----------

function publicLinks() {
  return db
    .prepare(
      `SELECT name, url, avatar, desc, group_name, siteshot, tag, color FROM friend_link
        WHERE status = 'approved' ORDER BY created_at ASC`
    )
    .all();
}

/** 分组标题 / 描述：未分组（或留空）时用站点设置里的默认分组标题与描述 */
function groupMeta(group) {
  const customName = String(getSetting('friend_group_name') || '').trim();
  const customDesc = String(getSetting('friend_group_desc') || '').trim();
  const isDefault = !group || group === '未分组';
  return {
    name: isDefault && customName ? customName : group || '未分组',
    desc: isDefault ? customDesc : '',
  };
}

/**
 * 输出 Butterfly link.yml 同构的分组数据（/api/e/link.json 与导出共用）。
 * 扩展字段 siteshot / type / tag / color 仅在填写时输出，老主题会直接忽略未知字段。
 */
function linkGroups({ random = false } = {}) {
  let links = publicLinks();
  if (random) {
    links = links.slice();
    for (let i = links.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [links[i], links[j]] = [links[j], links[i]];
    }
  }
  const order = [];
  const map = new Map();
  for (const l of links) {
    const g = (l.group_name && l.group_name.trim()) || '未分组';
    if (!map.has(g)) {
      map.set(g, []);
      order.push(g);
    }
    const item = { link: l.url, name: l.name, avatar: l.avatar || '', descr: l.desc || '' };
    if (l.siteshot) item.siteshot = l.siteshot;
    if (l.tag) {
      item.type = l.tag;
      item.tag = l.tag;
    }
    if (l.color) item.color = l.color;
    map.get(g).push(item);
  }
  return order.map((g) => {
    const meta = groupMeta(g);
    return { class_name: meta.name, class_desc: meta.desc, link_list: map.get(g) };
  });
}

/** YAML 单引号字符串转义（不引入第三方依赖） */
function yamlQuote(raw) {
  const s = String(raw == null ? '' : raw).replace(/\r?\n/g, ' ').replace(/'/g, "''");
  return `'${s}'`;
}

/** 导出已通过友链：format = 'yml'（Butterfly link.yml）或 'json' */
function exportLinks(format = 'yml') {
  const groups = linkGroups();
  if (format === 'json') return JSON.stringify(groups, null, 2);

  const lines = [];
  for (const g of groups) {
    lines.push(`- class_name: ${yamlQuote(g.class_name)}`);
    lines.push(`  class_desc: ${yamlQuote(g.class_desc)}`);
    lines.push('  link_list:');
    for (const l of g.link_list) {
      lines.push(`    - name: ${yamlQuote(l.name)}`);
      lines.push(`      link: ${yamlQuote(l.link)}`);
      lines.push(`      avatar: ${yamlQuote(l.avatar)}`);
      lines.push(`      descr: ${yamlQuote(l.descr)}`);
      if (l.siteshot) lines.push(`      siteshot: ${yamlQuote(l.siteshot)}`);
      if (l.type) lines.push(`      type: ${yamlQuote(l.type)}`);
      if (l.color) lines.push(`      color: ${yamlQuote(l.color)}`);
    }
  }
  return lines.length ? lines.join('\n') + '\n' : '';
}

function latestPosts(limit = 40, linkId = null) {
  const rows = linkId
    ? db
        .prepare(
          `SELECT p.*, l.name AS friend_name, l.url AS friend_url, l.avatar AS friend_avatar
             FROM friend_post p JOIN friend_link l ON l.id = p.link_id
            WHERE p.link_id = ? AND l.status = 'approved'
              AND COALESCE(l.site_state, '') != 'down'
              AND COALESCE(l.feed_state, '') != 'error'
            ORDER BY COALESCE(p.published_at, p.fetched_at) DESC LIMIT ?`
        )
        .all(Number(linkId), limit)
    : db
        .prepare(
          `SELECT p.*, l.name AS friend_name, l.url AS friend_url, l.avatar AS friend_avatar
             FROM friend_post p JOIN friend_link l ON l.id = p.link_id
            WHERE l.status = 'approved'
              AND COALESCE(l.site_state, '') != 'down'
              AND COALESCE(l.feed_state, '') != 'error'
            ORDER BY COALESCE(p.published_at, p.fetched_at) DESC LIMIT ?`
        )
        .all(limit);

  return rows.map((r) => ({
    id: r.id,
    title: r.title,
    url: r.url,
    summary: r.summary,
    publishedAt: r.published_at || r.fetched_at,
    friend: { name: r.friend_name, url: r.friend_url, avatar: r.friend_avatar },
  }));
}

/** 后台友圈文章分页（按时间倒序，稳定排序带 id 兜底） */
function postsPage(page = 1, pageSize = 10) {
  const size = Math.min(50, Math.max(1, Number(pageSize) || 10));
  const total = db
    .prepare(
      `SELECT COUNT(*) AS n FROM friend_post p JOIN friend_link l ON l.id = p.link_id
        WHERE l.status = 'approved'`
    )
    .get().n;
  const totalPages = Math.max(1, Math.ceil(total / size));
  const cur = Math.min(totalPages, Math.max(1, Number(page) || 1));
  const rows = db
    .prepare(
      `SELECT p.*, l.name AS friend_name, l.url AS friend_url, l.avatar AS friend_avatar
         FROM friend_post p JOIN friend_link l ON l.id = p.link_id
        WHERE l.status = 'approved'
        ORDER BY COALESCE(p.published_at, p.fetched_at) DESC, p.id DESC
        LIMIT ? OFFSET ?`
    )
    .all(size, (cur - 1) * size);
  return {
    posts: rows.map((r) => ({
      id: r.id,
      title: r.title,
      url: r.url,
      summary: r.summary,
      publishedAt: r.published_at || r.fetched_at,
      friend: { name: r.friend_name, url: r.friend_url, avatar: r.friend_avatar },
    })),
    total,
    page: cur,
    pageSize: size,
    totalPages,
  };
}

/**
 * 后台预览：每个已通过友链只取最新一篇文章；没抓到内容的站点也一并返回，
 * 便于确认哪些站点的 RSS 有问题（按「无文章在前、其余按文章时间倒序」排列）。
 */
/**
 * 正常站点（未标为不可访问、RSS 未抓取失败）但没有文章时的原因
 * 站点可达但没 RSS 不算异常，仍然展示，只是标注原因。
 */
function emptyReason(r) {
  if (r.feed_state === 'none') return '未发现 RSS';
  if (r.feed_state === 'ok') return 'RSS 里没有文章';
  if (!r.feed_fetched_at && !r.feed_state) return '尚未抓取';
  return '';
}

/**
 * 后台朋友动态预览：每个已通过友链一条，取最新一篇文章并给出站点状态。
 * state: ok=正常有内容 / empty=正常但暂无内容 / error=异常（站点无法访问或 RSS 抓取失败）
 * 异常站点不返回 post（旧文章也不当作有效内容），由后台归入「异常分类」处理。
 */
function latestBySite() {
  const rows = db
    .prepare(
      `SELECT l.id AS link_id, l.name, l.url AS site_url,
              l.site_state, l.site_error, l.down_since,
              l.feed_state, l.feed_error, l.feed_fetched_at, l.rss,
              p.id AS post_id, p.title AS post_title, p.url AS post_url,
              COALESCE(p.published_at, p.fetched_at) AS post_ts
         FROM friend_link l
         LEFT JOIN friend_post p ON p.id = (
           SELECT id FROM friend_post
            WHERE link_id = l.id
            ORDER BY COALESCE(published_at, fetched_at) DESC, id DESC
            LIMIT 1
         )
        WHERE l.status = 'approved'`
    )
    .all();

  const sites = rows.map((r) => {
    const down = r.site_state === 'down';
    const feedError = (r.feed_state || '') === 'error';
    const siteError = down ? cleanStr(r.site_error || '无法访问', 200) : '';
    const feedErr = feedError ? cleanStr(r.feed_error || '抓取失败', 200) : '';
    const post = r.post_id
      ? { id: r.post_id, title: r.post_title, url: r.post_url, publishedAt: r.post_ts || null }
      : null;
    const base = {
      id: r.link_id,
      name: r.name,
      url: r.site_url,
      site_state: r.site_state || '',
      site_error: siteError,
      feed_state: r.feed_state || '',
      feed_error: feedErr,
      fetched_at: r.feed_fetched_at || null,
    };

    if (down || feedError) {
      const error = down
        ? feedError
          ? `站点无法访问：${siteError}；RSS 抓取失败：${feedErr}`
          : `站点无法访问：${siteError}`
        : `RSS 抓取失败：${feedErr}`;
      return {
        ...base,
        state: 'error',
        error_kind: down ? 'site' : 'feed',
        error,
        down_days: down && r.down_since ? downDays(r.down_since) : 0,
        miss_reason: '',
        post: null,
      };
    }

    return {
      ...base,
      state: post ? 'ok' : 'empty',
      error_kind: null,
      error: '',
      down_days: 0,
      miss_reason: post ? '' : emptyReason(r),
      post,
    };
  });

  const weight = { ok: 0, empty: 1, error: 2 };
  const byName = (a, b) => String(a.name || '').localeCompare(String(b.name || ''), 'zh-Hans-CN');
  sites.sort((a, b) => {
    if (a.state !== b.state) return weight[a.state] - weight[b.state];
    if (a.state === 'ok') {
      return (b.post.publishedAt || 0) - (a.post.publishedAt || 0) || byName(a, b);
    }
    return byName(a, b);
  });
  return sites;
}

/** 朋友圈页面用：每个朋友一张卡，卡里放他那几条最新文章 */
function momentCards({ perFriend = 3, limit = 30 } = {}) {
  const friends = db
    .prepare(
      `SELECT id, name, url, avatar, desc, feed_state, feed_error
         FROM friend_link
        WHERE status = 'approved'
          AND COALESCE(site_state, '') != 'down'
          AND COALESCE(feed_state, '') != 'error'
        ORDER BY name ASC`
    )
    .all();

  const postsOf = db.prepare(
    `SELECT id, title, url, summary, COALESCE(published_at, fetched_at) AS ts
       FROM friend_post WHERE link_id = ?
       ORDER BY ts DESC LIMIT ?`
  );

  const cards = friends
    .map((f) => {
      const posts = postsOf.all(f.id, perFriend);
      return {
        id: f.id,
        name: f.name,
        url: f.url,
        avatar: f.avatar,
        desc: f.desc,
        state: f.feed_state,
        error: f.feed_error,
        posts,
        latestAt: posts.length ? posts[0].ts : 0,
      };
    })
    .filter((card) => card.posts.length)
    .sort((a, b) => b.latestAt - a.latestAt)
    .slice(0, clampLimit(limit));

  return cards;
}

function clampLimit(value, fallback = 30, max = 60) {
  return Math.min(max, Math.max(1, Number(value) || fallback));
}

/** 钓鱼：随机捞一篇友链文章 */
function randomPost() {
  const row = db
    .prepare(
      `SELECT p.id, p.title, p.url, p.summary, COALESCE(p.published_at, p.fetched_at) AS ts,
              l.name AS friend_name, l.url AS friend_url, l.avatar AS friend_avatar
         FROM friend_post p JOIN friend_link l ON l.id = p.link_id
        WHERE l.status = 'approved'
        ORDER BY RANDOM() LIMIT 1`
    )
    .get();

  if (!row) return null;
  return {
    id: row.id,
    title: row.title,
    url: row.url,
    summary: row.summary,
    publishedAt: row.ts,
    friend: { name: row.friend_name, url: row.friend_url, avatar: row.friend_avatar },
  };
}

/** 后台删除单条友圈文章 */
function deletePost(id) {
  return db.prepare('DELETE FROM friend_post WHERE id = ?').run(Number(id)).changes > 0;
}

function stats() {
  const pending = db
    .prepare("SELECT COUNT(*) AS n FROM friend_link WHERE status = 'pending'")
    .get().n;
  const approved = db
    .prepare("SELECT COUNT(*) AS n FROM friend_link WHERE status = 'approved'")
    .get().n;
  const posts = db.prepare('SELECT COUNT(*) AS n FROM friend_post').get().n;
  const broken = db
    .prepare("SELECT COUNT(*) AS n FROM friend_link WHERE status = 'approved' AND feed_state = 'error'")
    .get().n;
  const updates = db
    .prepare("SELECT COUNT(*) AS n FROM friend_link_update WHERE status = 'pending'")
    .get().n;
  return { pending, approved, posts, broken, updates };
}

function migrate() {
  migrateSchema();
  prepareFriendStmts();
}

module.exports = {
  migrate,
  listLinks,
  getLink,
  createLink,
  importLinks,
  updateLink,
  deleteLink,
  apply,
  publicCheck,
  listUpdates,
  applyUpdate,
  rejectUpdate,
  review,
  check,
  checkAll,
  fetchAll,
  publicLinks,
  linkGroups,
  exportLinks,
  downDays,
  latestPosts,
  postsPage,
  latestBySite,
  deletePost,
  momentCards,
  randomPost,
  stats,
};
