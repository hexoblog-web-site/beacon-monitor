'use strict';

/** 互动统计路由（点赞/收藏/PV/UV）：公开只吐数字，明细只走后台 */

const path = require('path');
const express = require('express');
const db = require('../db');
const engage = require('../engage');
const { requireAdmin } = require('../auth');
const { badgeSvg, sanitizeColor } = require('../svg');

const PUBLIC_DIR = path.join(__dirname, '..', '..', 'public');
const router = express.Router();

const ACTION_LABELS = { like: '赞', collect: '收藏', useful: '有用', useless: '没用' };

function statEnabled() {
  return db.getSetting('stat_enabled') !== '0';
}

function statShowPv() {
  return db.getSetting('stat_show_pv') !== '0';
}

// 记录一次浏览。写失败绝不打扰访客，一律静默。
router.post('/api/e/collect', (req, res) => {
  res.status(204).end();
  if (!statEnabled()) return;
  try {
    if (engage.hitLimit(`c:${engage.clientIp(req)}`, 120)) return;
    engage.collect({
      path: req.body?.p,
      title: req.body?.t,
      vid: req.body?.vid,
      req,
    });
  } catch (err) {
    console.warn('[stat] 记录浏览失败:', err.message);
  }
});

// 点赞 / 收藏 / 有用 / 没用。同一访客再点即撤销，有用与没用互斥。
router.post('/api/e/act', (req, res) => {
  if (!statEnabled()) return res.status(403).json({ error: '互动统计已关闭' });
  if (engage.hitLimit(`a:${engage.clientIp(req)}`, 45)) {
    return res.status(429).json({ error: '操作太频繁，请稍后再试' });
  }
  try {
    const result = engage.act({
      path: req.body?.p,
      action: String(req.body?.a || ''),
      vid: req.body?.vid,
      req,
    });
    res.set('cache-control', 'no-store');
    res.json({ ok: true, ...result });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// 批量读数字：列表页一次拿完所有卡片的赞数
router.get('/api/e/counts', (req, res) => {
  const vid = String(req.query.vid || '').slice(0, 64);
  let keys = req.query.keys ?? req.query.k ?? req.query.p ?? [];
  if (!Array.isArray(keys)) keys = [keys];

  const data = engage.countsBatch(keys.map(String), vid || null);
  if (!statShowPv()) {
    for (const item of Object.values(data)) delete item.pv;
  }

  res.set('cache-control', vid ? 'no-store' : 'public, max-age=20');
  res.json({ data, updatedAt: Date.now() });
});

// 零 JS 兜底：一张图就是一个数字
router.get('/api/e/count.svg', (req, res) => {
  const action = engage.ACTIONS.includes(String(req.query.a)) ? String(req.query.a) : 'like';
  const normalized = engage.normalizePath(String(req.query.p || '/')) || '/';
  const counts = engage.countsOf(normalized);
  const value = Number(counts[action] || 0);
  const label = String(req.query.label || ACTION_LABELS[action]).slice(0, 12);
  const color = sanitizeColor(req.query.color, '#6b7280');

  res.set({
    'content-type': 'image/svg+xml; charset=utf-8',
    'cache-control': 'public, max-age=60',
  });
  res.send(badgeSvg(label, String(value), color));
});

// 博客侧一行接入脚本
router.get(['/e.js', '/engage.js'], (req, res) => {
  res.set({
    'content-type': 'application/javascript; charset=utf-8',
    'cache-control': 'public, max-age=600',
  });
  res.sendFile(path.join(PUBLIC_DIR, 'assets', 'js', 'engage.js'));
});

// ---------- 互动统计：后台明细 ----------

router.get('/api/admin/engage/overview', requireAdmin, (req, res) => {
  const days = Math.min(90, Math.max(3, Number(req.query.days) || 14));
  res.set('cache-control', 'no-store');
  res.json({
    ...engage.overview({ days }),
    settings: { enabled: statEnabled(), showPv: statShowPv() },
  });
});

router.get('/api/admin/engage/pages', requireAdmin, (req, res) => {
  const range = ['today', 'yesterday', '7d', '30d', '90d', 'all', 'custom'].includes(
    String(req.query.range)
  )
    ? String(req.query.range)
    : '30d';
  const sort = ['pv', 'uv', 'like', 'useful'].includes(String(req.query.sort))
    ? String(req.query.sort)
    : 'pv';
  const page = Math.max(1, Math.floor(Number(req.query.page)) || 1);
  const pageSize = Math.min(
    100,
    Math.max(1, Math.floor(Number(req.query.pageSize)) || Number(req.query.limit) || 10)
  );

  res.set('cache-control', 'no-store');
  res.json({
    range,
    sort,
    ...engage.pageList({
      range,
      start: req.query.start,
      end: req.query.end,
      sort,
      page,
      pageSize,
    }),
  });
});

router.get('/api/admin/engage/page', requireAdmin, (req, res) => {
  const detail = engage.pageDetail(String(req.query.p || ''), {
    days: Math.min(90, Math.max(3, Number(req.query.days) || 30)),
  });
  if (!detail) return res.status(404).json({ error: '路径不合法' });
  res.set('cache-control', 'no-store');
  res.json({ page: detail });
});

router.post('/api/admin/engage/reset', requireAdmin, (req, res) => {
  if (req.body?.confirm !== 'RESET') {
    return res.status(400).json({ error: '请确认清空操作' });
  }
  engage.reset();
  res.json({ ok: true });
});

module.exports = router;
