'use strict';

/** 通知渠道管理路由 */

const express = require('express');
const db = require('../db');
const notify = require('../notify');
const { requireAdmin } = require('../auth');

const router = express.Router();

router.get('/api/admin/notify/channels', requireAdmin, (req, res) => {
  res.set('cache-control', 'no-store');
  res.json({
    channels: notify.listChannels(),
    types: notify.CHANNEL_TYPES,
    levels: notify.MIN_LEVELS,
    enabled: db.getSetting('notify_enabled') !== '0',
  });
});

router.post('/api/admin/notify/channels', requireAdmin, (req, res) => {
  try {
    const channel = notify.createChannel(req.body || {});
    res.json({ channel: notify.listChannels().find((c) => c.id === channel.id) });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.put('/api/admin/notify/channels/:id', requireAdmin, (req, res) => {
  try {
    const channel = notify.updateChannel(req.params.id, req.body || {});
    res.json({ channel: notify.listChannels().find((c) => c.id === channel.id) });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.delete('/api/admin/notify/channels/:id', requireAdmin, (req, res) => {
  res.json({ ok: notify.deleteChannel(req.params.id) });
});

router.post('/api/admin/notify/channels/:id/test', requireAdmin, async (req, res, next) => {
  try {
    res.json(await notify.testChannel(req.params.id));
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});

router.get('/api/admin/notify/logs', requireAdmin, (req, res) => {
  res.set('cache-control', 'no-store');
  res.json({
    logs: notify.listLogs({
      limit: Number(req.query.limit) || 50,
      monitorId: req.query.monitor_id ? Number(req.query.monitor_id) : null,
      kind: req.query.kind ? String(req.query.kind) : null,
    }),
  });
});

module.exports = router;
