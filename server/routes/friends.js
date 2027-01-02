'use strict';

/** 友链申请与友圈聚合路由 */

const path = require('path');
const crypto = require('crypto');
const express = require('express');
const db = require('../db');
const engage = require('../engage');
const friends = require('../friends');
const siteInfo = require('../site-info');
const domainPolicy = require('../domain-policy');
const { requireAdmin } = require('../auth');

const PUBLIC_DIR = path.join(__dirname, '..', '..', 'public');
const router = express.Router();

function friendIpHash(req) {
  return crypto
    .createHash('sha256')
    .update(`friend|${engage.clientIp(req)}`)
    .digest('hex')
    .slice(0, 16);
}

router.post('/api/e/friend-apply', async (req, res) => {
  if (db.getSetting('friend_apply_enabled') === '0') {
    return res.status(403).json({ error: '暂未开放友链申请' });
  }
  if (engage.hitLimit(`f:${engage.clientIp(req)}`, 5, 10 * 60 * 1000)) {
    return res.status(429).json({ error: '提交太频繁，请十分钟后再试' });
  }
  const body = req.body || {};
  const overwrite = body.overwrite === true || body.overwrite === '1' || body.overwrite === 1;
  try {
    // 提交前先校验域名真实性：格式 → 非免费域名 → 可解析且首页可达
    await domainPolicy.verifyLiveDomain(String(body.url || ''));
    const result = friends.apply(body, { ipHash: friendIpHash(req), overwrite });
    // 只回执单号，不回传任何联系方式
    if (result.kind === 'update') {
      return res.json({
        ok: true,
        kind: 'update',
        id: result.id,
        message: '已提交更新申请，站长确认后生效',
      });
    }
    res.json({ ok: true, kind: 'new', id: result.link.id, message: '已收到，等站长审核' });
  } catch (err) {
    const code = err && err.code;
    if (code === 'DUPLICATE') {
      return res.status(409).json({
        code: 'DUPLICATE',
        error: '该站点已在友链中',
        existing: err.existing,
      });
    }
    // 并发提交同一地址时由唯一索引兜底，按“已存在”处理，不把 SQLite 原文抛给前端
    if (typeof code === 'string' && code.startsWith('SQLITE_CONSTRAINT')) {
      return res.status(409).json({ code: 'DUPLICATE', error: '该站点已在友链中' });
    }
    if (code === 'GATE_BUSY' || code === 'GATE_TIMEOUT') {
      return res.status(503).json({ code: 'BUSY', error: err.message || '当前请求过多，请稍后再试' });
    }
    if (code === 'RATE_LIMITED') {
      return res.status(429).json({ code: 'RATE_LIMITED', error: err.message || '提交太频繁，请稍后再试' });
    }
    const known = code === 'FREE_DOMAIN' || code === 'INVALID_FIELD' || (typeof code === 'string' && code.startsWith('DOMAIN_'));
    if (known) {
      const payload = { error: err.message };
      if (code) payload.code = code;
      if (err.field) payload.field = err.field;
      return res.status(400).json(payload);
    }
    // 未预期的异常：记日志 + 返回统一文案，避免内部细节外泄或请求悬挂
    console.error('[friends] 处理友链申请失败:', err);
    return res.status(500).json({ error: '提交失败，请稍后再试' });
  }
});

/** 公开查重：前端输入 URL 后可即时判断是否已存在，提示「是否申请更新」 */
router.get('/api/e/friend-check', (req, res) => {
  if (engage.hitLimit(`fc:${engage.clientIp(req)}`, 40, 60 * 1000)) {
    return res.status(429).json({ exists: false });
  }
  res.set('cache-control', 'no-store');
  res.json(friends.publicCheck(String(req.query.url || '')));
});

/** 申请页填域名自动填表：读取对方首页的标题 / 简介 / 图标 / RSS */
router.get('/api/e/site-info', async (req, res) => {
  res.set('cache-control', 'no-store');
  if (engage.hitLimit(`si:${engage.clientIp(req)}`, 20, 60 * 1000)) {
    return res.status(429).json({ ok: false, error: '识别太频繁，请稍后再试' });
  }
  try {
    const info = await siteInfo.fetchSiteInfo(String(req.query.url || ''));
    res.json({ ok: true, ...info });
  } catch (err) {
    const code = err && err.code;
    if (code === 'GATE_BUSY' || code === 'GATE_TIMEOUT') {
      return res.status(503).json({ ok: false, code: 'BUSY', error: err.message || '当前请求过多，请稍后再试' });
    }
    if (typeof code === 'string' && /^(?:DOMAIN_[A-Z_]+|FREE_DOMAIN|INVALID_FIELD|SSRF_BLOCKED|NOT_HTML)$/.test(code)) {
      const payload = { ok: false, error: err.message };
      payload.code = code;
      if (err.field) payload.field = err.field;
      return res.json(payload);
    }
    // fetchText 抛出的已知中文网络原因原样提示；未知异常不向前端透出内部细节
    const msg = (err && err.message) || '';
    if (/^(?:无法连接到对方站点|请求超时|对方返回 HTTP|重定向次数过多|重定向地址不合法|返回内容不是网页|域名)/.test(msg)) {
      return res.json({ ok: false, error: msg });
    }
    console.error('[friends] 识别站点信息失败:', err);
    return res.json({ ok: false, error: '未能识别该站点信息' });
  }
});

router.get('/api/e/friends.json', (req, res) => {
  // 申请页每次加载都要拿到后台最新设置，禁止浏览器与反代缓存
  res.set('cache-control', 'no-store');
  // site / name 是公开信息（博客首页本来就有），申请页用来展示站长信息与友链素材
  // 站长名片来自「友链设置」：主站域名、名称、头像、简介、RSS、封面（与程序自身站点设置分开）
  res.json({
    site: db.getSetting('owner_url') || '',
    name: db.getSetting('owner_name') || '',
    avatar: db.getSetting('owner_avatar') || '',
    desc: db.getSetting('owner_desc') || '',
    rss: db.getSetting('owner_rss') || '',
    cover: db.getSetting('owner_cover') || '',
    wall: friends.wallConfig(),
    fishing: friends.fishingPosts(40),
    links: friends.publicLinks(),
    updatedAt: Date.now(),
  });
});

// 友链墙分组标准：后台「友链巡检 → 友链墙分组标准」读写（与 /api/e/friends.json 的 wall 同构）
router.get('/api/admin/friends/wall', requireAdmin, (req, res) => {
  res.set('cache-control', 'no-store');
  res.json(friends.wallConfig());
});

router.put('/api/admin/friends/wall', requireAdmin, (req, res) => {
  try {
    res.set('cache-control', 'no-store');
    res.json(friends.saveWallConfig(req.body || {}));
  } catch (err) {
    res.status(400).json({ error: err.message || '保存失败' });
  }
});

// ---------- 背景图上传（友链墙头图 / 朋友圈 Banner 共用） ----------
// 格式识别、尺寸校验、哈希命名、原子落盘与滚动清理统一收口在 server/image.js
const image = require('../image');
const uploads = image.createStore({ dir: path.resolve(db.DATA_DIR, 'uploads'), prefix: 'hero', keep: 8 });

const rawImageBody = express.raw({
  type: ['image/jpeg', 'image/png', 'image/webp'],
  limit: image.MAX_UPLOAD_BYTES,
});

function uploadBgImage(req, res) {
  try {
    const meta = uploads.save(Buffer.isBuffer(req.body) ? req.body : null);
    res.set('cache-control', 'no-store');
    res.json({ ok: true, url: meta.url, bytes: meta.bytes, width: meta.width, height: meta.height });
  } catch (err) {
    const known = err instanceof image.ImageError;
    res
      .status(known ? err.status : 500)
      .json({ error: known ? err.message : '保存图片失败：' + ((err && err.message) || '未知错误') });
  }
}

const uploadHeroBg = [
  requireAdmin,
  (req, res, next) => {
    rawImageBody(req, res, (err) => {
      if (!err) return next();
      if (err.type === 'entity.too.large') {
        return res.status(413).json({ error: '图片不能超过 8MB，请压缩后再试' });
      }
      return res.status(400).json({ error: '图片上传失败，请重新选择 JPG / PNG / WebP 图片' });
    });
  },
  uploadBgImage,
];

router.post('/api/admin/friends/wall/hero-bg', ...uploadHeroBg);
router.post('/api/admin/moments/banner/bg', ...uploadHeroBg);

router.get('/uploads/:name', (req, res) => {
  const hit = uploads.locate(req.params.name);
  if (!hit) return res.status(404).end();
  res.set({
    'cache-control': 'public, max-age=31536000, immutable',
    'content-type': hit.mime,
    'x-content-type-options': 'nosniff',
  });
  res.sendFile(hit.file, (err) => {
    if (err && !res.headersSent) res.status(404).end();
  });
});

/**
 * Butterfly 主题的友链页可以直吃这个接口。
 * 字段名贴合主题的 link.yml 结构：link / name / avatar / descr，按 group_name 分组输出。
 */
router.get('/api/e/link.json', (req, res) => {
  // ?random=1 随机打乱（对应 Butterfly 友链页 front-matter 的 random: true）
  const random = req.query.random === '1' || req.query.random === 'true';
  res.set('cache-control', random ? 'no-store' : 'public, max-age=300');
  res.json(friends.linkGroups({ random }));
});

// 朋友圈 Banner：后台「朋友动态」页读写（在线朋友圈页面顶部头图）
router.get('/api/admin/moments/banner', requireAdmin, (req, res) => {
  res.set('cache-control', 'no-store');
  res.json(friends.momentsBannerConfig());
});

router.put('/api/admin/moments/banner', requireAdmin, (req, res) => {
  try {
    res.set('cache-control', 'no-store');
    res.json(friends.saveMomentsBannerConfig(req.body || {}));
  } catch (err) {
    res.status(400).json({ error: err.message || '保存失败' });
  }
});

router.get('/api/admin/moments/style', requireAdmin, (req, res) => {
  res.set('cache-control', 'no-store');
  res.json({ style: friends.momentsListStyle() });
});

router.put('/api/admin/moments/style', requireAdmin, (req, res) => {
  try {
    res.set('cache-control', 'no-store');
    res.json({ style: friends.saveMomentsListStyle((req.body || {}).style) });
  } catch (err) {
    res.status(400).json({ error: err.message || '保存失败' });
  }
});

router.get('/api/e/moments.json', (req, res) => {
  const perFriend = Math.min(10, Math.max(1, Number(req.query.per) || 3));
  const limit = Math.min(60, Math.max(1, Number(req.query.limit) || 30));
  res.set('cache-control', 'public, max-age=300');
  res.json({
    banner: friends.momentsBannerConfig(),
    listStyle: friends.momentsListStyle(),
    friends: friends.momentCards({ perFriend, limit }),
    posts: friends.latestPosts(Math.min(100, Math.max(1, Number(req.query.posts) || 40))),
    updatedAt: Date.now(),
  });
});

// 在线朋友圈文章流：自行分页检索，页面滚动到底部时按 offset 续拉
router.get('/api/e/moments/articles', (req, res) => {
  const offset = Math.max(0, Math.min(100000, Math.floor(Number(req.query.offset)) || 0));
  const limit = Math.min(40, Math.max(1, Math.floor(Number(req.query.limit)) || 12));
  const q = String(req.query.q || '').trim().slice(0, 60);
  const friend = String(req.query.friend || '').trim().slice(0, 80);
  res.set('cache-control', 'public, max-age=60');
  res.json(friends.momentArticles({ offset, limit, q, friend }));
});

// 文章封面：优先返回抓取时存下的图，没有就按需解析文章页 og:image 并缓存
router.get('/api/e/moments/cover', async (req, res) => {
  try {
    const id = Math.floor(Number(req.query.id));
    const url = Number.isFinite(id) && id > 0 ? await friends.momentCover(id) : '';
    if (url) {
      res.set('cache-control', 'public, max-age=86400');
      return res.redirect(302, url);
    }
    res.set('cache-control', 'public, max-age=300');
    return res.status(404).end();
  } catch (err) {
    return res.status(404).end();
  }
});

router.get('/e/moments.js', (req, res) => {
  res.set({
    'content-type': 'application/javascript; charset=utf-8',
    'cache-control': 'public, max-age=600',
  });
  res.sendFile(path.join(PUBLIC_DIR, 'assets', 'js', 'moments.js'));
});

router.get('/e/apply.js', (req, res) => {
  res.set({
    'content-type': 'application/javascript; charset=utf-8',
    'cache-control': 'public, max-age=600',
  });
  res.sendFile(path.join(PUBLIC_DIR, 'assets', 'js', 'apply.js'));
});

router.get('/e/friends.js', (req, res) => {
  res.set({
    'content-type': 'application/javascript; charset=utf-8',
    'cache-control': 'public, max-age=600',
  });
  res.sendFile(path.join(PUBLIC_DIR, 'assets', 'js', 'friends.js'));
});

router.get('/api/admin/friends', requireAdmin, (req, res) => {
  res.set('cache-control', 'no-store');
  res.json({
    links: friends.listLinks(String(req.query.status || '')),
    updates: friends.listUpdates('pending'),
    stats: friends.stats(),
    siteUrl: db.getSetting('owner_url') || '',
  });
});

router.post('/api/admin/friends', requireAdmin, (req, res) => {
  const body = req.body || {};
  try {
    res.json({ link: friends.createLink(body, { overwrite: body.overwrite === true }) });
  } catch (err) {
    if (err.code === 'DUPLICATE') {
      return res.status(409).json({ code: 'DUPLICATE', error: err.message, existing: err.existing });
    }
    res.status(400).json({ error: err.message });
  }
});

router.post('/api/admin/friends/import', requireAdmin, (req, res) => {
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const content = typeof body.content === 'string' ? body.content : '';
  if (!content.trim()) return res.status(400).json({ error: '请粘贴 link.yml 内容或选择文件' });
  if (content.length > 512 * 1024) return res.status(413).json({ error: '内容太大，最大支持 512 KB' });
  const approve = body.approve === true || body.approve === '1' || body.approve === 1;
  try {
    res.json(friends.importLinks(content, { approve }));
  } catch (err) {
    // 数据库级异常：整批事务已回滚，按服务端错误返回，不把底层错误细节暴露给前端
    if (err && typeof err.code === 'string' && err.code.startsWith('SQLITE')) {
      console.error('[friends] 批量导入写库失败，已整批回滚:', err);
      return res.status(500).json({ error: '导入失败：数据库写入异常，本次未导入任何数据' });
    }
    res.status(400).json({ error: (err && err.message) || '解析失败' });
  }
});

// 导出已通过友链：Butterfly link.yml 或同构 JSON（便于迁移/备份回主题）
router.get('/api/admin/friends/export', requireAdmin, (req, res) => {
  const format = String(req.query.format || 'yml').toLowerCase() === 'json' ? 'json' : 'yml';
  const body = friends.exportLinks(format);
  res.set({
    'content-type': format === 'json' ? 'application/json; charset=utf-8' : 'text/yaml; charset=utf-8',
    'content-disposition': `attachment; filename="friend-links.${format}"`,
    'cache-control': 'no-store',
  });
  res.send(body);
});

router.put('/api/admin/friends/:id', requireAdmin, (req, res) => {
  try {
    res.json({ link: friends.updateLink(req.params.id, req.body || {}) });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.delete('/api/admin/friends/:id', requireAdmin, (req, res) => {
  res.json({ ok: friends.deleteLink(req.params.id) });
});

router.post('/api/admin/friends/:id/review', requireAdmin, (req, res) => {
  try {
    const link = friends.review(req.params.id, String(req.body?.status || ''), req.body?.note);
    res.json({ link });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// 待确认更新：覆盖原友链 / 拒绝
router.post('/api/admin/friends/updates/:id/apply', requireAdmin, (req, res) => {
  try {
    res.json({ link: friends.applyUpdate(req.params.id) });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.post('/api/admin/friends/updates/:id/reject', requireAdmin, (req, res) => {
  res.json({ ok: friends.rejectUpdate(req.params.id) });
});

router.post('/api/admin/friends/check-all', requireAdmin, async (req, res, next) => {
  try {
    res.json(await friends.checkAll());
  } catch (err) {
    next(err);
  }
});

router.post('/api/admin/friends/:id/check', requireAdmin, async (req, res, next) => {
  try {
    res.json(await friends.check(req.params.id));
  } catch (err) {
    next(err);
  }
});

// 测速：只测首页响应耗时，不改可达 / 互链 / 证书状态
router.post('/api/admin/friends/speed', requireAdmin, async (req, res, next) => {
  try {
    res.json(await friends.speedTest(null));
  } catch (err) {
    next(err);
  }
});

router.post('/api/admin/friends/:id/speed', requireAdmin, async (req, res, next) => {
  try {
    res.json(await friends.speedTest(Number(req.params.id)));
  } catch (err) {
    if (err.message === '友链不存在') return res.status(404).json({ error: err.message });
    next(err);
  }
});

router.post('/api/admin/friends/fetch', requireAdmin, async (req, res, next) => {
  try {
    res.json(await friends.fetchAll({ forceDiscover: req.query.rediscover === '1' }));
  } catch (err) {
    next(err);
  }
});

// 即时抓取（流式）：每抓完一个站点就输出一行 NDJSON，前端据此逐站展示进度与结果
router.post('/api/admin/friends/fetch-stream', requireAdmin, async (req, res) => {
  res.set({
    'content-type': 'application/x-ndjson; charset=utf-8',
    'cache-control': 'no-store, no-cache, must-revalidate',
    'x-accel-buffering': 'no',
  });
  res.flushHeaders?.();

  const send = (obj) => {
    if (res.writableEnded || res.destroyed) return;
    try {
      res.write(JSON.stringify(obj) + '\n');
    } catch {
      /* 客户端断开时忽略 */
    }
  };

  let started = false;
  try {
    const result = await friends.fetchAll({
      forceDiscover: req.query.rediscover === '1',
      onStart: (links) => {
        started = true;
        send({ type: 'start', total: links.length, links });
      },
      onBegin: (link) => send({ type: 'begin', id: link.id }),
      onResult: (item, meta) =>
        send({ type: 'item', id: item.id, ok: item.ok, count: item.count || 0, error: item.error || null, done: meta.done, total: meta.total }),
    });
    if (result.busy) send({ type: 'busy' });
    else send({ type: 'done', ok: result.ok, failed: result.failed, total: result.total });
  } catch (err) {
    if (!started) {
      // 流还没开始就出错，退化成普通 JSON 错误，方便前端/调用方识别
      if (!res.headersSent) return res.status(500).json({ error: err.message || '抓取失败' });
    }
    send({ type: 'error', message: err.message || '抓取失败' });
  } finally {
    res.end();
  }
});

router.get('/api/admin/moments', requireAdmin, (req, res) => {
  res.set('cache-control', 'no-store');
  // 兼容旧参数 limit（不分页时一次取若干条）；新前端传 page/pageSize 走分页
  const legacyLimit = req.query.page == null && req.query.pageSize == null && req.query.limit != null;
  const result = legacyLimit
    ? (() => {
        const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 60));
        const posts = friends.latestPosts(limit);
        return { posts, total: posts.length, page: 1, pageSize: limit, totalPages: 1 };
      })()
    : friends.postsPage(Number(req.query.page) || 1, Number(req.query.pageSize) || 10);
  res.json({ ...result, stats: friends.stats(), cover: friends.coverStatus() });
});

router.delete('/api/admin/moments/:id', requireAdmin, (req, res) => {
  res.json({ ok: friends.deletePost(req.params.id) });
});

module.exports = router;
