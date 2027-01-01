'use strict';

/** 内容自动化路由：收录提交 / 友链巡检 / 运营周报 */

const express = require('express');
const indexPush = require('../index-push');
const friendInspect = require('../friend-inspect');
const weeklyReport = require('../weekly-report');
const { requireAdmin } = require('../auth');

const router = express.Router();

// ---------- 收录提交 ----------

router.get('/api/admin/index', requireAdmin, (req, res) => {
  res.set('cache-control', 'no-store');
  res.json(indexPush.overview());
});

router.put('/api/admin/index/config', requireAdmin, (req, res) => {
  try {
    indexPush.saveConfig(req.body || {});
    res.json(indexPush.overview());
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.post('/api/admin/index/scan', requireAdmin, async (req, res, next) => {
  try {
    res.json(await indexPush.scan({ manual: true }));
  } catch (err) {
    next(err);
  }
});

router.post('/api/admin/index/submit', requireAdmin, async (req, res, next) => {
  try {
    res.json(await indexPush.submitPending());
  } catch (err) {
    next(err);
  }
});

// ---------- 友链巡检 ----------

router.get('/api/admin/friend-inspect', requireAdmin, (req, res) => {
  res.set('cache-control', 'no-store');
  res.json(friendInspect.overview());
});

router.put('/api/admin/friend-inspect/config', requireAdmin, (req, res) => {
  try {
    friendInspect.saveConfig(req.body || {});
    res.json(friendInspect.overview());
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.post('/api/admin/friend-inspect/run', requireAdmin, async (req, res, next) => {
  try {
    const result = await friendInspect.run({ manual: true });
    res.json({ result, overview: friendInspect.overview() });
  } catch (err) {
    next(err);
  }
});

// ---------- 运营周报 ----------

router.get('/api/admin/report', requireAdmin, (req, res) => {
  res.set('cache-control', 'no-store');
  res.json(weeklyReport.overview());
});

router.put('/api/admin/report/config', requireAdmin, (req, res) => {
  try {
    weeklyReport.saveConfig(req.body || {});
    res.json(weeklyReport.overview());
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.post('/api/admin/report/send', requireAdmin, async (req, res, next) => {
  try {
    const result = await weeklyReport.send({ manual: true });
    res.json({ result, overview: weeklyReport.overview() });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
