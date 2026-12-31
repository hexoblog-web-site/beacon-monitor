'use strict';

/** 维护窗口管理路由 */

const express = require('express');
const db = require('../db');
const maintenance = require('../maintenance');
const { requireAdmin } = require('../auth');

const router = express.Router();

router.get('/api/admin/maintenance', requireAdmin, (req, res) => {
  res.set('cache-control', 'no-store');
  res.json({
    windows: maintenance.listWindows(),
    timezone: db.getSetting('maint_timezone') || process.env.TZ || 'Asia/Shanghai',
    monitors: db.listMonitors(false).map((m) => ({ id: m.id, name: m.name, group: m.group_name })),
  });
});

router.post('/api/admin/maintenance', requireAdmin, (req, res) => {
  try {
    res.json({ window: maintenance.createWindow(req.body || {}) });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.get('/api/admin/maintenance/preview', requireAdmin, (req, res) => {
  try {
    res.json(
      maintenance.preview({
        title: req.query.title,
        scope: req.query.scope,
        group_name: req.query.group_name,
        monitor_id: req.query.monitor_id,
        starts_at: req.query.starts_at,
        ends_at: req.query.ends_at,
        duration_min: req.query.duration_min,
        rrule: req.query.rrule,
      })
    );
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.put('/api/admin/maintenance/:id', requireAdmin, (req, res) => {
  try {
    res.json({ window: maintenance.updateWindow(req.params.id, req.body || {}) });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.delete('/api/admin/maintenance/:id', requireAdmin, (req, res) => {
  res.json({ ok: maintenance.deleteWindow(req.params.id) });
});

module.exports = router;
