'use strict';

/**
 * 友链申请与友圈聚合（规划中 1.1.0）
 *
 * 一条链：提交申请 → 站长审核 → 进友链库 → 自动发现 RSS → 定时抓文章 → 前台渲染。
 * 数据仍然只存在这台机器上，不对外共享。
 *
 * 存储模型（SQLite）：
 *   - friend_link：所有友链（后台导入、公开申请、人工新增）的唯一持久化表，
 *     用 status（pending / approved / rejected）区分审核状态；导入的 link.yml 原文不落库，
 *     只保存拆分后的结构化条目，URL 唯一去重，重复导入自动跳过。
 *   - friend_post：审核通过友链的 RSS 文章，外键级联到 friend_link。
 *   - friend_link_update：已存在友链的资料更新申请，站长确认后才合并进 friend_link。
 */

const crypto = require('crypto');
const { db, getSetting, setSetting } = require('./db');
const feed = require('./feed');
const cover = require('./cover');
const probe = require('./link-probe');
const { parseLinkYml } = require('./link-yml');

const POST_PER_FRIEND = 20;
const POST_TOTAL = 500;
const FETCH_CONCURRENCY = 3;
/** 公开友链墙分档用的时间窗口：近 365 天发文数 */
const WALL_YEAR_MS = 365 * 24 * 60 * 60 * 1000;
/** RSS 数据超过 7 天没抓成功：不算活跃度，归「拿不到 RSS」组 */
const FEED_FRESH_MS = 7 * 24 * 60 * 60 * 1000;
const WALL_TIER_COUNT = 5;
/** 友链墙分档默认值（后台「友链巡检 → 友链墙分组标准」可改） */
const WALL_DEFAULT = Object.freeze({
  tiers: Object.freeze([
    Object.freeze({ min: 20, name: '生产队的驴', emoji: '🐴', desc: '劳模级更新，值得常来' }),
    Object.freeze({ min: 10, name: '稳定输出中', emoji: '⚙️', desc: '稳定产出，内容常新' }),
    Object.freeze({ min: 5, name: '间歇性发作', emoji: '⚡', desc: '灵感来了就更一篇' }),
    Object.freeze({ min: 1, name: '诈尸式更新', emoji: '🧟', desc: '常年潜水，偶尔冒泡' }),
    Object.freeze({ min: 0, name: '已金盆洗手', emoji: '🧼', desc: '已经封笔，江湖再见' }),
  ]),
  roam: '周游列国中',
  roam_emoji: '🌍',
  roam_desc: '暂时取不到 RSS，去向成谜',
  hole_emoji: '👻',
  hole_days: 7,
  hero_kicker: '友情链接',
  hero_title: '与数百名博主无限进步',
  hero_random_text: '随机访问',
  hero_apply_text: '申请友链',
  /** 申请友链按钮图标：'' 用内置纸飞机 SVG，其余最多 4 个字符（emoji / 文字） */
  hero_apply_icon: '',
  /** 申请友链按钮跳转地址：默认 #bf-apply 滚动到页内申请表单；显式留空跟随页面；其余为 http(s)、站内 / 路径或 # 锚点 */
  hero_apply_url: '#bf-apply',
  hero_avatars: true,
  /** 头图背景图：'' 用前端内置默认图，'none' 不用背景图，其余为 http(s) 链接或站内 / 路径 */
  hero_bg: '',
});
/** 「钓鱼」区块：一次下发多少篇友链文章供前端随机换（ORDER BY RANDOM() 小表够用） */
const FISHING_LIMIT = 40;
const WALL_DESC_MAX = 40;
const WALL_HERO_KICKER_MAX = 16;
const WALL_HERO_TITLE_MAX = 30;
const WALL_HERO_BG_MAX = 600;
const WALL_HERO_BTN_MAX = 10;
const WALL_HERO_URL_MAX = 300;
/** 巡检并发：站点探测会连带翻友链页，并发太高容易触发对方限流反被判不可达 */
const CHECK_CONCURRENCY = 2;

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
  // 巡检架构升级：首页响应耗时、测速时间、HTTP 状态码、跳转后的最终地址
  if (!cols.includes('speed_ms')) {
    db.exec('ALTER TABLE friend_link ADD COLUMN speed_ms INTEGER');
  }
  if (!cols.includes('speed_at')) {
    db.exec('ALTER TABLE friend_link ADD COLUMN speed_at INTEGER');
  }
  if (!cols.includes('http_status')) {
    db.exec('ALTER TABLE friend_link ADD COLUMN http_status INTEGER');
  }
  if (!cols.includes('final_url')) {
    db.exec('ALTER TABLE friend_link ADD COLUMN final_url TEXT');
  }
  // 行业标准 33 字段补齐：排序权重、来源标记、最后更新时间
  // 老数据回填：weight=0（不改变原有排序），source=manual（历史数据无法区分来源），
  // updated_at 取 reviewed_at，没有审核记录则取 created_at。
  if (!cols.includes('weight')) {
    db.exec('ALTER TABLE friend_link ADD COLUMN weight INTEGER NOT NULL DEFAULT 0');
  }
  if (!cols.includes('source')) {
    db.exec("ALTER TABLE friend_link ADD COLUMN source TEXT NOT NULL DEFAULT 'manual'");
  }
  if (!cols.includes('updated_at')) {
    db.exec('ALTER TABLE friend_link ADD COLUMN updated_at INTEGER');
  }
  // 无条件回填：即使上次迁移在 ADD COLUMN 后中断（列已存在但值为 NULL）也能自愈
  db.exec(
    'UPDATE friend_link SET updated_at = COALESCE(reviewed_at, created_at) WHERE updated_at IS NULL'
  );
  db.exec(
    'CREATE INDEX IF NOT EXISTS idx_friend_link_weight ON friend_link (weight DESC, created_at DESC)'
  );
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

// ---------- 文章封面图 ----------
// 抓 feed 时尽量带上封面（enclosure / 正文 <img>）；没带的等前台展示时按需抓文章页 og:image
const postCols = db.prepare('PRAGMA table_info(friend_post)').all().map((c) => c.name);
if (!postCols.includes('image')) {
  db.exec('ALTER TABLE friend_post ADD COLUMN image TEXT');
}
// 按需解析过的标记：有空值时记录「已确认没有封面」，避免每次刷新都去抓一遍对方文章页
if (!postCols.includes('cover_checked_at')) {
  db.exec('ALTER TABLE friend_post ADD COLUMN cover_checked_at INTEGER');
}

}

const STATUSES = ['pending', 'approved', 'rejected'];
/** 友链来源：后台手动新增 / 公开申请 / link.yml 批量导入 */
const LINK_SOURCES = ['manual', 'apply', 'import'];
const WEIGHT_LIMIT = 1000000;

function isBlankWeight(raw) {
  return raw === undefined || raw === null || (typeof raw === 'string' && raw.trim() === '');
}

function normalizeWeight(raw) {
  let n;
  if (typeof raw === 'number') n = raw;
  else if (typeof raw === 'string' && raw.trim() !== '') n = Number(raw.trim());
  else throw new Error('排序权重需为数字');
  if (!Number.isFinite(n)) throw new Error('排序权重需为数字');
  return Math.max(-WEIGHT_LIMIT, Math.min(WEIGHT_LIMIT, Math.round(n)));
}

function normalizeSource(raw, fallback = 'manual') {
  const v = String(raw == null ? '' : raw).trim().toLowerCase();
  return LINK_SOURCES.includes(v) ? v : LINK_SOURCES.includes(fallback) ? fallback : 'manual';
}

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
  // 互链检测里的「本站」= 「友链设置」里填写的博客主域名
  const raw = String(getSetting('owner_url') || process.env.SITE_URL || '').trim();
  if (!raw) return '';
  try {
    return new URL(raw).hostname;
  } catch {
    return '';
  }
}

// ---------- 友链 CRUD ----------

let listByStatusStmt, listAllStmt, getStmt, getByUrlStmt, insertLinkStmt;
function prepareFriendStmts() {
  listByStatusStmt = db.prepare(
    'SELECT * FROM friend_link WHERE status = ? ORDER BY weight DESC, created_at DESC, id DESC'
  );
  listAllStmt = db.prepare(
    'SELECT * FROM friend_link ORDER BY weight DESC, created_at DESC, id DESC'
  );
  getStmt = db.prepare('SELECT * FROM friend_link WHERE id = ?');
  getByUrlStmt = db.prepare('SELECT * FROM friend_link WHERE url = ?');
  insertLinkStmt = db.prepare(
    `INSERT INTO friend_link
       (name, url, avatar, desc, email, rss, group_name, siteshot, tag, color, status, note,
        weight, source, created_at, reviewed_at, updated_at)
     VALUES
       (@name, @url, @avatar, @desc, @email, @rss, @group_name, @siteshot, @tag, @color, @status, @note,
        @weight, @source, @created_at, @reviewed_at, @updated_at)`
  );
}

function listLinks(status) {
  if (status && STATUSES.includes(status)) return listByStatusStmt.all(status);
  return listAllStmt.all();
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
    weight: isBlankWeight(input.weight) ? null : normalizeWeight(input.weight),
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
    weight: v.weight == null ? cur.weight || 0 : v.weight,
    updated_at: Date.now(),
  };
  db.prepare(
    `UPDATE friend_link
        SET name = @name, avatar = @avatar, desc = @desc,
            email = @email, rss = @rss, group_name = @group_name,
            siteshot = @siteshot, tag = @tag, color = @color, note = @note,
            weight = @weight, updated_at = @updated_at
      WHERE id = @id`
  ).run(merged);
  return getLink(id);
}

function createLink(input, { overwrite = false, source = 'manual' } = {}) {
  const url = normalizeSiteUrl(input.url);
  const existing = getByUrlStmt.get(url);
  if (existing) {
    if (!overwrite) throw duplicateError(existing);
    return mergeIntoLink(existing.id, input);
  }

  const now = Date.now();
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
    weight: isBlankWeight(input.weight) ? 0 : normalizeWeight(input.weight),
    source: normalizeSource(source, input.source),
    created_at: now,
    reviewed_at: input.status === 'approved' ? now : null,
    updated_at: now,
  };

  const info = insertLinkStmt.run(row);

  return getLink(info.lastInsertRowid);
}

const IMPORT_MAX_TEXT = 512 * 1024;
const IMPORT_MAX_ITEMS = 2000;
const IMPORT_MAX_ERRORS = 20;

function isSqliteError(err) {
  return Boolean(err && typeof err.code === 'string' && err.code.startsWith('SQLITE'));
}

/**
 * 批量导入 link.yml：解析文本 → 校验 URL → 自动去重（已存在或文件内重复的跳过）→ 写入数据库。
 * approve=true 直接通过审核（status=approved），否则进入待审核队列（status=pending）。
 *
 * 整批导入在一个事务内完成：
 *   - 单条业务错误（地址不合法等）记入 failed 明细，不影响其它条目；
 *   - 数据库级异常（磁盘/约束/触发器）整批回滚并抛出，避免出现半截导入；
 *   - 已存在的 URL 由唯一索引 + 查重跳过，不会覆盖原友链数据。
 */
function importLinks(text, { approve = false } = {}) {
  if (typeof text !== 'string') throw new Error('内容为空，请粘贴 link.yml 内容或选择文件');
  if (text.length > IMPORT_MAX_TEXT) throw new Error('内容太大，最大支持 512 KB');
  const items = parseLinkYml(text);
  if (!items.length) throw new Error('没有解析到有效友链（每条至少需要 name 和 link）');
  if (items.length > IMPORT_MAX_ITEMS) {
    throw new Error(`一次最多导入 ${IMPORT_MAX_ITEMS} 条友链，请拆分文件后重试`);
  }

  const result = { total: items.length, imported: 0, skipped: 0, failed: 0, errors: [] };
  const seen = new Set();
  const status = approve ? 'approved' : 'pending';

  const runImport = db.transaction(() => {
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
        { overwrite: false, source: 'import' }
      );
        result.imported += 1;
      } catch (err) {
        if (err && err.code === 'DUPLICATE') {
          result.skipped += 1;
        } else if (isSqliteError(err)) {
          // 数据库异常不能当成普通条目失败吞掉：抛出后事务整体回滚
          throw err;
        } else {
          result.failed += 1;
          if (result.errors.length < IMPORT_MAX_ERRORS) {
            result.errors.push({
              name: item.name || '',
              url: item.url || '',
              error: (err && err.message) || '导入失败',
            });
          }
        }
      }
    }
  });
  runImport();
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
    // 0 是合法的「取消置顶权重」，只有未传 / 空串才沿用原值
    weight: isBlankWeight(input.weight) ? current.weight || 0 : normalizeWeight(input.weight),
    updated_at: Date.now(),
  };

  try {
    db.prepare(
      `UPDATE friend_link
          SET name = @name, url = @url, avatar = @avatar, desc = @desc,
              email = @email, rss = @rss, group_name = @group_name,
              siteshot = @siteshot, tag = @tag, color = @color, note = @note,
              weight = @weight, updated_at = @updated_at
        WHERE id = @id`
    ).run(merged);
  } catch (err) {
    // 改成别的友链已占用的地址：翻译成可读错误，不把 SQLite 原文抛给前端
    if (err && err.code === 'SQLITE_CONSTRAINT_UNIQUE') {
      const other = getByUrlStmt.get(merged.url);
      const dup = duplicateError(other || { id: null, name: '', url: merged.url, status: '' });
      dup.message = '这个站点地址已经被其他友链占用';
      throw dup;
    }
    throw err;
  }

  return getLink(id);
}

function deleteLink(id) {
  return db.prepare('DELETE FROM friend_link WHERE id = ?').run(Number(id)).changes > 0;
}

function invalidField(field, message) {
  const err = new Error(message);
  err.code = 'INVALID_FIELD';
  err.field = field;
  return err;
}

/** 选填的链接类字段：留空直接忽略（返回 null），填了就必须是 http(s) 地址 */
function optionalHttpUrl(raw, max, field, label) {
  const v = cleanStr(raw, max);
  if (!v) return null;
  if (!/^https?:\/\/[^\s]+$/i.test(v)) {
    throw invalidField(field, `${label}地址需以 http:// 或 https:// 开头，留空则不填`);
  }
  return v;
}

/**
 * 公开申请：
 *  - 字段规则：网址、名称、头像必填；RSS / 简介 / 邮箱选填，留空直接忽略；
 *  - URL 不存在 → 落一个 pending 新单子；
 *  - URL 已存在但未确认覆盖 → 抛 DUPLICATE（前端弹「是否申请更新」）；
 *  - URL 已存在且确认覆盖 → 写入待确认更新队列，原友链保持在线，等站长确认。
 */
function apply(input, { ipHash, overwrite = false } = {}) {
  let url;
  try {
    url = normalizeSiteUrl(input.url);
  } catch (err) {
    throw invalidField('url', err.message);
  }
  const name = cleanStr(input.name, 40);
  if (name.length < 2) throw invalidField('name', '站点名称至少 2 个字（必填）');

  const avatar = cleanStr(input.avatar, 300);
  if (!avatar) throw invalidField('avatar', '头像地址必填（填域名后自动检索会带出）');
  if (!/^https?:\/\/[^\s]+$/i.test(avatar)) {
    throw invalidField('avatar', '头像地址需以 http:// 或 https:// 开头');
  }
  const rss = optionalHttpUrl(input.rss, 300, 'rss', 'RSS');
  const desc = cleanStr(input.desc, 120) || null;
  const email = cleanStr(input.email, 120);
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw invalidField('email', '邮箱格式不正确');
  }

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
        avatar,
        desc,
        email || null,
        rss,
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
  if (recent >= 3) {
    const limited = new Error('提交太频繁，请一小时后再试');
    limited.code = 'RATE_LIMITED';
    throw limited;
  }

  const now = Date.now();
  const info = db
    .prepare(
      `INSERT INTO friend_link
         (name, url, avatar, desc, email, rss, ip_hash, status, weight, source, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', 0, 'apply', ?, ?)`
    )
    .run(
      name,
      url,
      avatar,
      desc,
      email || null,
      rss,
      ipHash || null,
      now,
      now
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
    updated_at: Date.now(),
  };

  db.transaction(() => {
    db.prepare(
      `UPDATE friend_link
          SET name = @name, avatar = @avatar, desc = @desc,
              email = @email, rss = @rss, group_name = @group_name, note = @note,
              updated_at = @updated_at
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

  // 不传 note（undefined / null）时保留原备注；传空字符串表示清空
  const nextNote = note == null ? link.note || null : cleanStr(note, 200) || null;
  const now = Date.now();
  db.prepare(
    'UPDATE friend_link SET status = ?, note = ?, reviewed_at = ?, updated_at = ? WHERE id = ?'
  ).run(status, nextNote, now, now, Number(id));

  return getLink(id);
}

// ---------- 检测与抓取 ----------

/** 持续失联天数：当天算 1 天，向上取整（与 Friend-Circle-Lite 一致） */
function downDays(downSince, now = Date.now()) {
  const since = Number(downSince);
  if (!since) return 0;
  return Math.max(1, Math.ceil((now - since) / 86400000));
}

/** 站点可达 + 互链 + 证书 + 首页响应耗时：统一走 link-probe，不抓 RSS */
async function checkSiteAndBackLink(siteUrl, myHost) {
  return probe.probeSite(siteUrl, { myHost });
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
    speed_ms: site.speedMs ?? null,
    speed_at: now,
    http_status: site.httpStatus ?? null,
    final_url: site.finalUrl || null,
    rss: found.feedUrl || link.rss || null,
    feed_state: found.error ? (noFeed ? 'none' : 'error') : 'ok',
    feed_error: found.error ? cleanStr(found.error, 200) : null,
  };

  db.prepare(
    `UPDATE friend_link
        SET mutual = @mutual, checked_at = @checked_at,
            site_state = @site_state, site_error = @site_error, down_since = @down_since,
            cert_days = @cert_days, cert_expires_at = @cert_expires_at,
            speed_ms = @speed_ms, speed_at = @speed_at, http_status = @http_status, final_url = @final_url,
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
    speedMs: site.speedMs ?? null,
    httpStatus: site.httpStatus ?? null,
    finalUrl: site.finalUrl || null,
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
    const results = await feed.mapLimit(links, CHECK_CONCURRENCY, async (link) => {
      const res = await checkSiteAndBackLink(link.url, host);
      const now = Date.now();
      const downSince = res.site === 'ok' ? null : link.down_since || now;
      db.prepare(
        `UPDATE friend_link
            SET mutual = ?, checked_at = ?, site_state = ?, site_error = ?, down_since = ?,
                cert_days = ?, cert_expires_at = ?,
                speed_ms = ?, speed_at = ?, http_status = ?, final_url = ?
          WHERE id = ?`
      ).run(
        res.mutual === null ? null : res.mutual ? 1 : 0,
        now,
        res.site,
        res.siteError,
        downSince,
        res.certDays ?? null,
        res.certExpiresAt ?? null,
        res.speedMs ?? null,
        now,
        res.httpStatus ?? null,
        res.finalUrl || null,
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

let speeding = false;

/**
 * 测速：只测首页响应耗时，不改可达 / 互链 / 证书状态
 * id 为空 → 测全部已通过友链；id 给数字 → 只测那一条
 */
async function speedTest(id = null) {
  if (speeding) return { busy: true };
  speeding = true;
  try {
    const rows =
      id == null
        ? db.prepare("SELECT id, name, url FROM friend_link WHERE status = 'approved' ORDER BY id ASC").all()
        : db.prepare('SELECT id, name, url FROM friend_link WHERE id = ?').all(Number(id));
    if (id != null && !rows.length) throw new Error('友链不存在');
    const results = await feed.mapLimit(rows, CHECK_CONCURRENCY, async (link) => {
      const r = await probe.probeSite(link.url, { speedOnly: true, retries: 1 });
      const ok = r.site === 'ok';
      const now = Date.now();
      db.prepare(
        `UPDATE friend_link
            SET speed_ms = ?, speed_at = ?, http_status = ?, final_url = COALESCE(?, final_url)
          WHERE id = ?`
      ).run(ok ? r.speedMs ?? null : null, now, r.httpStatus ?? null, r.finalUrl || null, link.id);
      return {
        id: link.id,
        name: link.name,
        url: link.url,
        ok,
        speedMs: ok ? r.speedMs ?? null : null,
        httpStatus: r.httpStatus ?? null,
        error: ok ? null : r.siteError || null,
      };
    });
    return {
      total: results.length,
      ok: results.filter((r) => r.ok).length,
      failed: results.filter((r) => !r.ok).length,
      results,
    };
  } finally {
    speeding = false;
  }
}

function savePosts(linkId, posts) {
  // 新文章写入封面；已存在的文章只在原来没有封面时补上，不覆盖已解析好的图
  const insert = db.prepare(
    `INSERT INTO friend_post (link_id, title, url, summary, image, published_at, fetched_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(url) DO UPDATE SET
       image = COALESCE(NULLIF(friend_post.image, ''), excluded.image)`
  );
  const now = Date.now();
  const tx = db.transaction(() => {
    for (const post of posts) {
      const image = cover.cleanImageUrl(post.image, post.url) || null;
      insert.run(
        linkId,
        cleanStr(post.title, 200) || '(无标题)',
        post.url,
        cleanStr(post.summary, 240) || null,
        image || null,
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
  // 全局上限跟随已通过友链数量放宽：每个站都留得下 POST_PER_FRIEND 篇，
  // 否则全局裁剪会把低频站的文章挤没，导致友链墙「近 365 天发文数」被低估、误分档
  const approved = db.prepare("SELECT COUNT(*) AS n FROM friend_link WHERE status = 'approved'").get().n;
  const totalCap = Math.max(POST_TOTAL, approved * POST_PER_FRIEND);
  db.exec(`
    DELETE FROM friend_post WHERE id NOT IN (
      SELECT id FROM friend_post
      ORDER BY COALESCE(published_at, fetched_at) DESC
      LIMIT ${totalCap}
    );
  `);
}

// ---------- 对外读 ----------

/**
 * 对外友链（申请页站点墙、博客友链墙用）。
 * 不暴露 site_error、互链、证书等站长运维信息；速度、连续失联天数、近一年发文数
 * 是友链墙分组/角标要用的公开可见信息，以派生字段形式给出（下划线原字段不外泄）。
 */
function publicLinks() {
  const now = Date.now();
  const since = now - WALL_YEAR_MS;
  const rows = db
    .prepare(
      `SELECT l.name, l.url, l.avatar, l.desc, l.group_name, l.siteshot, l.tag, l.color, l.weight,
              l.site_state, l.speed_ms, l.speed_at, l.down_since,
              l.feed_state, l.feed_fetched_at,
              COALESCE(p.n, 0) AS posts_365, p.last_post_at
         FROM friend_link l
         LEFT JOIN (
           SELECT link_id, COUNT(*) AS n, MAX(published_at) AS last_post_at
             FROM friend_post
            WHERE published_at IS NOT NULL AND published_at >= ?
            GROUP BY link_id
         ) p ON p.link_id = l.id
        WHERE l.status = 'approved'
        ORDER BY l.weight DESC, l.created_at ASC, l.id ASC`
    )
    .all(since);
  return rows.map((l) => {
    const down = l.site_state === 'down';
    const ok = l.site_state === 'ok';
    const fresh = Boolean(l.feed_fetched_at) && now - l.feed_fetched_at <= FEED_FRESH_MS;
    return {
      name: l.name,
      url: l.url,
      avatar: l.avatar,
      desc: l.desc,
      group_name: l.group_name,
      siteshot: l.siteshot,
      tag: l.tag,
      color: l.color,
      weight: Number(l.weight) || 0,
      site_state: down ? 'down' : ok ? 'ok' : '',
      speed_ms: ok && l.speed_at ? l.speed_ms ?? null : null,
      down_days: down ? downDays(l.down_since, now) : 0,
      posts_365: Number(l.posts_365) || 0,
      last_post_at: l.last_post_at || null,
      rss_ok: l.feed_state !== 'none' && fresh,
    };
  });
}

// ---------- 「钓鱼」区块：从友链文章里随机抽几篇，前端随机展示并换一篇 ----------

function fishingPosts(limit = FISHING_LIMIT) {
  const n = Math.max(1, Math.min(80, Number(limit) || FISHING_LIMIT));
  return db
    .prepare(
      `SELECT p.title, p.url, l.name, l.avatar
         FROM friend_post p
         JOIN friend_link l ON l.id = p.link_id
        WHERE l.status = 'approved'
          AND (l.site_state IS NULL OR l.site_state != 'down')
          AND p.url IS NOT NULL AND TRIM(p.title) != ''
        ORDER BY RANDOM() LIMIT ?`
    )
    .all(n)
    .map((r) => ({
      name: r.name || '',
      title: String(r.title || '').trim(),
      url: r.url || '',
      avatar: r.avatar || '',
    }));
}

// ---------- 友链墙分组标准（后台可改，博客友链墙按此分组） ----------

function defaultWallConfig() {
  return {
    tiers: WALL_DEFAULT.tiers.map((t) => ({ ...t })),
    roam: WALL_DEFAULT.roam,
    roam_emoji: WALL_DEFAULT.roam_emoji,
    roam_desc: WALL_DEFAULT.roam_desc,
    hole_emoji: WALL_DEFAULT.hole_emoji,
    hole_days: WALL_DEFAULT.hole_days,
    hero_kicker: WALL_DEFAULT.hero_kicker,
    hero_title: WALL_DEFAULT.hero_title,
    hero_random_text: WALL_DEFAULT.hero_random_text,
    hero_apply_text: WALL_DEFAULT.hero_apply_text,
    hero_apply_icon: WALL_DEFAULT.hero_apply_icon,
    hero_apply_url: WALL_DEFAULT.hero_apply_url,
    hero_avatars: WALL_DEFAULT.hero_avatars,
    hero_bg: WALL_DEFAULT.hero_bg,
  };
}

/** 组名前的 emoji 图标：留空就用该档的默认图标；最多 4 个字符（兼容带变体选择符 / ZWJ 的组合 emoji） */
function cleanEmoji(raw, fallback, label) {
  const emoji = String(raw == null ? '' : raw).trim() || fallback;
  if (Array.from(emoji).length > 4) throw new Error(`${label}的图标最多 4 个字符`);
  return emoji;
}

/** 组标题下面的一句副文案：旧配置没有这个字段时回退默认；显式留空表示不显示 */
function cleanWallDesc(raw, fallback, label) {
  if (raw == null) return fallback;
  const desc = String(raw).replace(/\s+/g, ' ').trim();
  if (desc.length > WALL_DESC_MAX) throw new Error(`${label}的副文案不能超过 ${WALL_DESC_MAX} 个字`);
  return desc;
}

function cleanWallConfig(input) {
  const src = input && typeof input === 'object' ? input : {};
  const tiersIn = Array.isArray(src.tiers) ? src.tiers : [];
  if (tiersIn.length !== WALL_TIER_COUNT) throw new Error(`分组标准需要正好 ${WALL_TIER_COUNT} 档`);
  const tiers = [];
  const names = new Set();
  for (let i = 0; i < WALL_TIER_COUNT; i += 1) {
    const t = tiersIn[i] && typeof tiersIn[i] === 'object' ? tiersIn[i] : {};
    const name = String(t.name == null ? '' : t.name).trim();
    if (!name) throw new Error(`第 ${i + 1} 档的组名不能为空`);
    if (name.length > 20) throw new Error(`第 ${i + 1} 档的组名不能超过 20 个字`);
    if (names.has(name)) throw new Error(`组名重复：${name}`);
    names.add(name);
    const min = Math.round(Number(t.min));
    if (!Number.isFinite(min) || min < 0 || min > 9999) throw new Error(`第 ${i + 1} 档的门槛需在 0–9999 之间`);
    if (i === WALL_TIER_COUNT - 1 && min !== 0) throw new Error('最后一档的门槛固定为 0 篇（兜底档）');
    const emoji = cleanEmoji(t.emoji, WALL_DEFAULT.tiers[i].emoji, `第 ${i + 1} 档`);
    const desc = cleanWallDesc(t.desc, WALL_DEFAULT.tiers[i].desc, `第 ${i + 1} 档`);
    tiers.push({ min, name, emoji, desc });
  }
  for (let i = 0; i < WALL_TIER_COUNT - 1; i += 1) {
    if (tiers[i].min <= tiers[i + 1].min) {
      throw new Error('门槛要从上到下依次变小（第 1 档 > 第 2 档 > … > 最后一档 = 0）');
    }
  }
  const roam = String(src.roam == null ? '' : src.roam).trim() || WALL_DEFAULT.roam;
  if (roam.length > 20) throw new Error('「拿不到 RSS」组名不能超过 20 个字');
  if (names.has(roam)) throw new Error('「拿不到 RSS」组名不能和前面的档位重名');
  const roamEmoji = cleanEmoji(src.roam_emoji, WALL_DEFAULT.roam_emoji, '「拿不到 RSS」组');
  const roamDesc = cleanWallDesc(src.roam_desc, WALL_DEFAULT.roam_desc, '「拿不到 RSS」组');
  const holeEmoji = cleanEmoji(src.hole_emoji, WALL_DEFAULT.hole_emoji, '小黑屋');
  const holeDays = Math.round(Number(src.hole_days));
  if (!Number.isFinite(holeDays) || holeDays < 1 || holeDays > 90) {
    throw new Error('小黑屋天数需在 1–90 之间');
  }
  // 头图文案：留空回退默认；头图头像走马灯开关（缺省开）
  const heroKicker = String(src.hero_kicker == null ? '' : src.hero_kicker).replace(/\s+/g, ' ').trim() || WALL_DEFAULT.hero_kicker;
  if (heroKicker.length > WALL_HERO_KICKER_MAX) throw new Error(`头图小字不能超过 ${WALL_HERO_KICKER_MAX} 个字`);
  const heroTitle = String(src.hero_title == null ? '' : src.hero_title).replace(/\s+/g, ' ').trim() || WALL_DEFAULT.hero_title;
  if (heroTitle.length > WALL_HERO_TITLE_MAX) throw new Error(`头图大标题不能超过 ${WALL_HERO_TITLE_MAX} 个字`);
  // 头图两个按钮的文字与「申请友链」跳转地址：文字留空回退默认；地址留空表示跟随页面默认行为
  const heroRandomText = String(src.hero_random_text == null ? '' : src.hero_random_text).replace(/\s+/g, ' ').trim() || WALL_DEFAULT.hero_random_text;
  if (heroRandomText.length > WALL_HERO_BTN_MAX) throw new Error(`「随机访问」按钮文字不能超过 ${WALL_HERO_BTN_MAX} 个字`);
  const heroApplyText = String(src.hero_apply_text == null ? '' : src.hero_apply_text).replace(/\s+/g, ' ').trim() || WALL_DEFAULT.hero_apply_text;
  if (heroApplyText.length > WALL_HERO_BTN_MAX) throw new Error(`「申请友链」按钮文字不能超过 ${WALL_HERO_BTN_MAX} 个字`);
  const heroApplyIcon = cleanEmoji(src.hero_apply_icon, '', '「申请友链」按钮');
  const heroApplyUrlRaw = src.hero_apply_url == null ? WALL_DEFAULT.hero_apply_url : String(src.hero_apply_url).trim();
  let heroApplyUrl = '';
  if (heroApplyUrlRaw) {
    if (heroApplyUrlRaw.length > WALL_HERO_URL_MAX) throw new Error(`申请友链链接不能超过 ${WALL_HERO_URL_MAX} 个字符`);
    if (/[\s"'<>\\]/.test(heroApplyUrlRaw) || !/^(https?:\/\/[^\s]+|\/[^\s]*|#[^\s]+)$/i.test(heroApplyUrlRaw)) {
      throw new Error('申请友链链接需为 http(s) 链接、站内 / 开头的路径，或 # 开头的锚点');
    }
    heroApplyUrl = heroApplyUrlRaw;
  }
  const heroAvatars = !(
    src.hero_avatars === false ||
    src.hero_avatars === 0 ||
    src.hero_avatars === '0' ||
    src.hero_avatars === 'false'
  );
  // 头图背景图：空串 = 用内置默认图；'none' = 不用背景图；其余需为 http(s) 链接或站内 / 路径
  const heroBgRaw = src.hero_bg == null ? '' : String(src.hero_bg).trim();
  let heroBg = '';
  if (heroBgRaw === 'none') {
    heroBg = 'none';
  } else if (heroBgRaw) {
    if (heroBgRaw.length > WALL_HERO_BG_MAX) throw new Error(`头图背景图地址不能超过 ${WALL_HERO_BG_MAX} 个字符`);
    if (/[\s"'<>\\]/.test(heroBgRaw) || !/^(https?:\/\/|\/)[^\s]+$/i.test(heroBgRaw)) {
      throw new Error('头图背景图需为 http(s) 图片链接，或站内 / 开头的路径');
    }
    heroBg = heroBgRaw;
  }
  return {
    tiers,
    roam,
    roam_emoji: roamEmoji,
    roam_desc: roamDesc,
    hole_emoji: holeEmoji,
    hole_days: holeDays,
    hero_kicker: heroKicker,
    hero_title: heroTitle,
    hero_random_text: heroRandomText,
    hero_apply_text: heroApplyText,
    hero_apply_icon: heroApplyIcon,
    hero_apply_url: heroApplyUrl,
    hero_avatars: heroAvatars,
    hero_bg: heroBg,
  };
}

function wallConfig() {
  const raw = getSetting('friend_wall_config');
  if (!raw) return defaultWallConfig();
  try {
    return cleanWallConfig(JSON.parse(raw));
  } catch {
    return defaultWallConfig();
  }
}

function saveWallConfig(input) {
  const cfg = cleanWallConfig(input);
  setSetting('friend_wall_config', JSON.stringify(cfg));
  return cfg;
}

// ---------- 朋友圈 Banner 设置（后台「朋友动态」页，在线朋友圈页面顶部头图） ----------
const MOMENTS_BANNER_DEFAULT = Object.freeze({
  kicker: '友链',
  title: '朋友圈',
  desc: '订阅友链最新文章',
  button_text: '友情链接',
  /** 按钮图标：'' 用内置箭头 SVG，其余最多 4 个字符（emoji / 文字） */
  button_icon: '',
  /** 按钮跳转地址：留空跟随默认 /apply（本站友链申请页）；其余为 http(s)、站内 / 路径或 # 锚点 */
  button_url: '/apply',
  /** 背景图：'' 用内置默认图，'none' 不用背景图，其余为 http(s) 链接或站内 / 路径 */
  bg: '',
  /** 钓鱼区标题（含 emoji）：留空回退默认 */
  fishing_title: '🎣 钓鱼',
  /** 钓鱼标题行右侧「全部友链」链接文字与地址 */
  fishing_more_text: '全部友链',
  fishing_more_url: '/apply',
  /** 鱼塘区标题（含 emoji）：留空回退默认 */
  pond_title: '🐟 鱼塘',
});
const MB_KICKER_MAX = 16;
const MB_TITLE_MAX = 30;
const MB_DESC_MAX = 60;
const MB_BTN_MAX = 10;
const MB_URL_MAX = 300;
const MB_BG_MAX = 600;
const MB_FISH_TITLE_MAX = 20;
const MB_FISH_MORE_MAX = 10;
const MB_POND_TITLE_MAX = 20;

function defaultMomentsBannerConfig() {
  return { ...MOMENTS_BANNER_DEFAULT };
}

function cleanMomentsBannerConfig(input) {
  const src = input && typeof input === 'object' ? input : {};
  const text = (raw, max, fallback, label) => {
    const val = String(raw == null ? '' : raw).replace(/\s+/g, ' ').trim() || fallback;
    if (val.length > max) throw new Error(`${label}不能超过 ${max} 个字`);
    return val;
  };
  const kicker = text(src.kicker, MB_KICKER_MAX, MOMENTS_BANNER_DEFAULT.kicker, 'Banner 小字');
  const title = text(src.title, MB_TITLE_MAX, MOMENTS_BANNER_DEFAULT.title, 'Banner 大标题');
  const descRaw = src.desc == null ? MOMENTS_BANNER_DEFAULT.desc : String(src.desc).replace(/\s+/g, ' ').trim();
  if (descRaw.length > MB_DESC_MAX) throw new Error(`Banner 副文案不能超过 ${MB_DESC_MAX} 个字`);
  const buttonText = text(src.button_text, MB_BTN_MAX, MOMENTS_BANNER_DEFAULT.button_text, 'Banner 按钮文字');
  const buttonIconRaw = src.button_icon == null ? '' : String(src.button_icon).trim();
  if (Array.from(buttonIconRaw).length > 4) throw new Error('Banner 按钮图标最多 4 个字符');
  const buttonUrlRaw = src.button_url == null ? MOMENTS_BANNER_DEFAULT.button_url : String(src.button_url).trim();
  let buttonUrl = MOMENTS_BANNER_DEFAULT.button_url;
  if (buttonUrlRaw) {
    if (buttonUrlRaw.length > MB_URL_MAX) throw new Error(`Banner 按钮链接不能超过 ${MB_URL_MAX} 个字符`);
    if (/[\s"'<>\\]/.test(buttonUrlRaw) || !/^(https?:\/\/[^\s]+|\/[^\s]*|#[^\s]+)$/i.test(buttonUrlRaw)) {
      throw new Error('Banner 按钮链接需为 http(s) 链接、站内 / 开头的路径，或 # 开头的锚点');
    }
    buttonUrl = buttonUrlRaw;
  }
  const bgRaw = src.bg == null ? '' : String(src.bg).trim();
  let bg = '';
  if (bgRaw === 'none') {
    bg = 'none';
  } else if (bgRaw) {
    if (bgRaw.length > MB_BG_MAX) throw new Error(`Banner 背景图地址不能超过 ${MB_BG_MAX} 个字符`);
    if (/[\s"'<>\\]/.test(bgRaw) || !/^(https?:\/\/|\/)[^\s]+$/i.test(bgRaw)) {
      throw new Error('Banner 背景图需为 http(s) 图片链接，或站内 / 开头的路径');
    }
    bg = bgRaw;
  }
  const linkUrl = (raw, fallback, label) => {
    const value = raw == null ? fallback : String(raw).trim();
    if (!value) return fallback;
    if (value.length > MB_URL_MAX) throw new Error(`${label}不能超过 ${MB_URL_MAX} 个字符`);
    if (/[\s"'<>\\]/.test(value) || !/^(https?:\/\/[^\s]+|\/[^\s]*|#[^\s]+)$/i.test(value)) {
      throw new Error(`${label}需为 http(s) 链接、站内 / 开头的路径，或 # 开头的锚点`);
    }
    return value;
  };
  const fishingTitle = text(src.fishing_title, MB_FISH_TITLE_MAX, MOMENTS_BANNER_DEFAULT.fishing_title, '钓鱼标题');
  const fishingMoreText = text(src.fishing_more_text, MB_FISH_MORE_MAX, MOMENTS_BANNER_DEFAULT.fishing_more_text, '「全部友链」按钮文字');
  const fishingMoreUrl = linkUrl(src.fishing_more_url, MOMENTS_BANNER_DEFAULT.fishing_more_url, '「全部友链」链接');
  const pondTitle = text(src.pond_title, MB_POND_TITLE_MAX, MOMENTS_BANNER_DEFAULT.pond_title, '鱼塘标题');
  return {
    kicker,
    title,
    desc: descRaw,
    button_text: buttonText,
    button_icon: buttonIconRaw,
    button_url: buttonUrl,
    bg,
    fishing_title: fishingTitle,
    fishing_more_text: fishingMoreText,
    fishing_more_url: fishingMoreUrl,
    pond_title: pondTitle,
  };
}

function momentsBannerConfig() {
  const raw = getSetting('friend_moments_banner');
  if (!raw) return defaultMomentsBannerConfig();
  try {
    return cleanMomentsBannerConfig(JSON.parse(raw));
  } catch {
    return defaultMomentsBannerConfig();
  }
}

function saveMomentsBannerConfig(input) {
  const cfg = cleanMomentsBannerConfig(input);
  setSetting('friend_moments_banner', JSON.stringify(cfg));
  return cfg;
}

// 在线朋友圈页面「鱼塘」列表样式：第一项为当前默认卡片样式，第二项为 thyuu 风格图文列表
const MOMENTS_LIST_STYLES = Object.freeze(['card', 'list']);
const MOMENTS_LIST_STYLE_DEFAULT = 'card';

function momentsListStyle() {
  const raw = String(getSetting('friend_moments_list_style') || '').trim();
  return MOMENTS_LIST_STYLES.includes(raw) ? raw : MOMENTS_LIST_STYLE_DEFAULT;
}

function saveMomentsListStyle(style) {
  const value = String(style == null ? '' : style).trim();
  if (!MOMENTS_LIST_STYLES.includes(value)) {
    throw new Error('列表样式只能为 ' + MOMENTS_LIST_STYLES.join(' / '));
  }
  setSetting('friend_moments_list_style', value);
  return value;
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
            ORDER BY COALESCE(p.published_at, p.fetched_at) DESC LIMIT ?`
        )
        .all(Number(linkId), limit)
    : db
        .prepare(
          `SELECT p.*, l.name AS friend_name, l.url AS friend_url, l.avatar AS friend_avatar
             FROM friend_post p JOIN friend_link l ON l.id = p.link_id
            WHERE l.status = 'approved'
            ORDER BY COALESCE(p.published_at, p.fetched_at) DESC LIMIT ?`
        )
        .all(limit);

  return rows.map((r) => ({
    id: r.id,
    title: r.title,
    url: r.url,
    summary: r.summary,
    image: rowImage(r),
    publishedAt: r.published_at || r.fetched_at,
    friend: { name: r.friend_name, url: r.friend_url, avatar: r.friend_avatar },
  }));
}

/** 在线朋友圈：公开的文章检索 + 分页拉取（支持关键字 / 按朋友名筛选，滚动加载用） */
function momentArticles({ offset = 0, limit = 12, q = '', friend = '' } = {}) {
  const size = Math.min(40, Math.max(1, Math.floor(Number(limit)) || 12));
  const start = Math.max(0, Math.floor(Number(offset)) || 0);
  const keyword = String(q || '').trim().toLowerCase().slice(0, 60);
  const author = String(friend || '').trim().slice(0, 80);

  const where = ["l.status = 'approved'"];
  const params = [];
  if (author) {
    where.push('l.name = ?');
    params.push(author);
  }
  if (keyword) {
    const like = '%' + keyword.replace(/[\\%_]/g, '\\$&') + '%';
    where.push("(lower(COALESCE(p.title, '')) LIKE ? ESCAPE '\\' OR lower(COALESCE(p.summary, '')) LIKE ? ESCAPE '\\')");
    params.push(like, like);
  }
  const whereSql = where.join(' AND ');

  const total = db
    .prepare(`SELECT COUNT(*) AS n FROM friend_post p JOIN friend_link l ON l.id = p.link_id WHERE ${whereSql}`)
    .get(...params).n;

  const rows =
    start >= total
      ? []
      : db
          .prepare(
            `SELECT p.*, l.name AS friend_name, l.url AS friend_url, l.avatar AS friend_avatar
               FROM friend_post p JOIN friend_link l ON l.id = p.link_id
              WHERE ${whereSql}
              ORDER BY COALESCE(p.published_at, p.fetched_at) DESC, p.id DESC
              LIMIT ? OFFSET ?`
          )
          .all(...params, size, start);

  const items = rows.map((r) => ({
    id: r.id,
    title: r.title,
    url: r.url,
    summary: r.summary,
    image: rowImage(r),
    publishedAt: r.published_at || r.fetched_at,
    friend: { name: r.friend_name, url: r.friend_url, avatar: r.friend_avatar },
  }));

  return {
    items,
    total,
    offset: start,
    limit: size,
    hasMore: start + items.length < total,
  };
}

// ---------- 文章封面：按需解析 + 缓存 ----------
// 只有前台/后台真的渲染到这篇文章的封面时才会来取，避免一次把上千篇文章页全抓一遍。
// 分层：cover.js 负责解析与抓取，这里只负责「什么时候抓 + 结果怎么缓存」。
//   - 已存封面（DB image）：直接返回，不走网络
//   - 确认无封面（DB cover_checked_at）：7 天内不再重复抓
//   - 网络失败 / 超时：内存短期退避 10 分钟，不写 DB，下次可重试
//   - 并发与排队由 coverQueue 控制：并发 4、队列上限 64、排队超时 8 秒
const COVER_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const COVER_FAIL_BACKOFF_MS = 10 * 60 * 1000;
const COVER_TIMEOUT_MS = 6000;
const COVER_FAIL_MAP_LIMIT = 5000;
const coverQueue = cover.createCoverQueue({ concurrency: 4, maxQueue: 64, waitTimeoutMs: 8000 });
const coverPending = new Map();
const coverFailUntil = new Map();
const coverCounters = {
  requests: 0,
  hitStored: 0,
  hitNegative: 0,
  hitBackoff: 0,
  fetched: 0,
  ok: 0,
  empty: 0,
  failed: 0,
  skipped: 0,
};

function markCoverFail(id, until) {
  if (coverFailUntil.size >= COVER_FAIL_MAP_LIMIT) {
    const now = Date.now();
    for (const [key, ts] of coverFailUntil) {
      if (ts <= now) coverFailUntil.delete(key);
    }
    // 退避只是优化项，不能无限占内存
    if (coverFailUntil.size >= COVER_FAIL_MAP_LIMIT) coverFailUntil.clear();
  }
  coverFailUntil.set(id, until);
}

/** 取文章封面：已存图直接返回；否则按需抓文章页 og:image / 首图并写回（永不抛错） */
async function momentCover(id) {
  const n = Math.floor(Number(id));
  if (!Number.isFinite(n) || n <= 0) return '';
  coverCounters.requests += 1;

  let row;
  try {
    row = db.prepare('SELECT id, url, image, cover_checked_at FROM friend_post WHERE id = ?').get(n);
  } catch {
    return '';
  }
  if (!row) return '';

  const stored = cover.cleanImageUrl(row.image, row.url);
  if (stored) {
    coverCounters.hitStored += 1;
    return stored;
  }

  const now = Date.now();
  if (row.cover_checked_at && now - row.cover_checked_at < COVER_TTL_MS) {
    coverCounters.hitNegative += 1;
    return '';
  }
  if ((coverFailUntil.get(n) || 0) > now) {
    coverCounters.hitBackoff += 1;
    return '';
  }
  if (!/^https?:\/\//i.test(String(row.url || '').trim())) {
    coverCounters.skipped += 1;
    return '';
  }
  if (coverPending.has(n)) return coverPending.get(n);

  const job = (async () => {
    coverCounters.fetched += 1;
    let result;
    try {
      result = await coverQueue.run(() => cover.fetchArticleCover(row.url, { timeoutMs: COVER_TIMEOUT_MS }));
    } catch {
      // 队列满 / 排队超时属于暂时忙，不记为该文章失败，也不写任何缓存
      coverCounters.skipped += 1;
      return '';
    }

    if (result) {
      const safe = cover.cleanImageUrl(result, row.url);
      if (safe) {
        try {
          db.prepare('UPDATE friend_post SET image = ?, cover_checked_at = ? WHERE id = ?').run(
            safe.slice(0, cover.MAX_URL_LENGTH),
            Date.now(),
            n
          );
        } catch {}
        coverCounters.ok += 1;
        return safe;
      }
    }

    if (result === '') {
      // 确认文章页没有可用封面：写 cover_checked_at 做 7 天负缓存
      try {
        db.prepare('UPDATE friend_post SET cover_checked_at = ? WHERE id = ?').run(Date.now(), n);
      } catch {}
      coverCounters.empty += 1;
      return '';
    }

    // 网络失败 / 超时：短期退避后再重试，不写 DB 负缓存
    markCoverFail(n, Date.now() + COVER_FAIL_BACKOFF_MS);
    coverCounters.failed += 1;
    return '';
  })().finally(() => {
    coverPending.delete(n);
  });

  coverPending.set(n, job);
  return job;
}

/** 封面解析运行状态（排查用，不对外暴露敏感信息） */
function coverStatus() {
  return { ...coverCounters, pending: coverPending.size, queue: coverQueue.snapshot() };
}

/** 统一清洗文章封面地址，避免脏数据进入接口 */
function rowImage(row) {
  return cover.cleanImageUrl(row && row.image, row && row.url) || '';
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
      image: rowImage(r),
      publishedAt: r.published_at || r.fetched_at,
      friend: { name: r.friend_name, url: r.friend_url, avatar: r.friend_avatar },
    })),
    total,
    page: cur,
    pageSize: size,
    totalPages,
  };
}

/** 朋友圈页面用：每个朋友一张卡，卡里放他那几条最新文章 */
function momentCards({ perFriend = 3, limit = 30 } = {}) {
  const friends = db
    .prepare(
      `SELECT id, name, url, avatar, desc, feed_state, feed_error
         FROM friend_link WHERE status = 'approved' ORDER BY name ASC`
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
  speedTest,
  fetchAll,
  publicLinks,
  fishingPosts,
  linkGroups,
  wallConfig,
  saveWallConfig,
  momentsBannerConfig,
  saveMomentsBannerConfig,
  momentsListStyle,
  saveMomentsListStyle,
  exportLinks,
  downDays,
  latestPosts,
  momentArticles,
  momentCover,
  coverStatus,
  postsPage,
  deletePost,
  momentCards,
  randomPost,
  stats,
};
