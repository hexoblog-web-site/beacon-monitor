'use strict';

/** 公开路由：状态页数据、徽章/圆点 SVG、可嵌入脚本、历史曲线、版本、公开维护窗口 */

const path = require('path');
const express = require('express');
const db = require('../db');
const maintenance = require('../maintenance');
const { statusOf } = require('../checker');
const { VERSION } = require('../version');
const { getStatus, RANGES } = require('../status-service');
const { publicUrl } = require('../public-url');
const { BADGE_COLORS, badgeSvg, dotSvg, summarize, sanitizeColor } = require('../svg');

const PUBLIC_DIR = path.join(__dirname, '..', '..', 'public');
const router = express.Router();

router.get('/api/status', async (req, res, next) => {
  try {
    res.set('cache-control', 'no-store');
    res.json(await getStatus());
  } catch (err) {
    next(err);
  }
});

router.get('/api/badge.svg', (req, res) => {
  const label = String(req.query.label || '服务状态').slice(0, 20);
  const onlyId = req.query.monitor ? Number(req.query.monitor) : null;
  let monitors = db.listMonitors(true);
  if (onlyId) monitors = monitors.filter((m) => m.id === onlyId);

  let value;
  let color;
  if (!monitors.length) {
    value = '未配置';
    color = BADGE_COLORS.idle;
  } else {
    const maintMap = maintenance.activeWindowsFor(monitors);
    const statuses = monitors.map((m) => (maintMap.has(m.id) ? 'maintenance' : statusOf(m)));
    const down = statuses.filter((s) => s === 'down').length;
    const slow = statuses.filter((s) => s === 'slow').length;
    const pending = statuses.filter((s) => s === 'pending').length;
    const maint = statuses.filter((s) => s === 'maintenance').length;
    if (down > 0) {
      value = onlyId ? '异常' : `${down} 项异常`;
      color = BADGE_COLORS.down;
    } else if (pending === monitors.length) {
      value = '检测中';
      color = BADGE_COLORS.idle;
    } else if (maint === monitors.length && maint > 0) {
      value = onlyId ? '维护中' : '计划维护中';
      color = BADGE_COLORS.maintenance;
    } else if (slow > 0) {
      value = onlyId ? '较慢' : '响应较慢';
      color = BADGE_COLORS.slow;
    } else {
      value = onlyId ? '正常' : '全部正常';
      color = BADGE_COLORS.ok;
    }
  }

  res.set({
    'content-type': 'image/svg+xml; charset=utf-8',
    'cache-control': 'public, max-age=60',
  });
  res.send(badgeSvg(label, value, color));
});

router.get('/api/summary.json', (req, res) => {
  const onlyId = req.query.monitor ? Number(req.query.monitor) : null;
  let monitors = db.listMonitors(true);
  let item = null;
  if (onlyId) {
    item = monitors.find((m) => m.id === onlyId);
    monitors = item ? [item] : [];
  }

  const result = summarize(monitors, onlyId);
  res.set({
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'public, max-age=30',
  });
  res.json({
    ...result,
    title: item ? item.name : db.getSettings().site_title,
    updatedAt: Date.now(),
  });
});

router.get(['/api/dot.svg', '/dot.svg'], (req, res) => {
  const onlyId = req.query.monitor ? Number(req.query.monitor) : null;
  let monitors = db.listMonitors(true);
  if (onlyId) monitors = monitors.filter((m) => m.id === onlyId);

  const summary = summarize(monitors, onlyId);
  const dotColor = {
    ok: BADGE_COLORS.ok,
    slow: BADGE_COLORS.slow,
    down: BADGE_COLORS.down,
    maintenance: BADGE_COLORS.maintenance,
  }[summary.state] || BADGE_COLORS.idle;

  const text = String(req.query.text || summary.text).slice(0, 24);
  const textColor = sanitizeColor(req.query.color, '#8b949e');

  res.set({
    'content-type': 'image/svg+xml; charset=utf-8',
    'cache-control': 'public, max-age=30',
  });
  res.send(dotSvg(text, dotColor, textColor));
});

// ---------- 可嵌入脚本：博客底部「● 所有业务正常」 ----------
router.get(['/api/status.js', '/s.js', '/status.js'], (req, res) => {
  res.set({
    'content-type': 'application/javascript; charset=utf-8',
    'cache-control': 'public, max-age=600',
  });
  res.sendFile(path.join(PUBLIC_DIR, 'assets', 'status-widget.js'));
});

router.get('/api/version', (req, res) => {
  res.set('cache-control', 'public, max-age=300');
  res.json({ name: 'Beacon Monitor', version: VERSION });
});

router.get('/api/monitors/:id/history', (req, res) => {
  const id = Number(req.params.id);
  if (!db.getMonitor(id)) return res.status(404).json({ error: '监控不存在' });

  const rangeKey = String(req.query.range || '24h');
  const cfg = RANGES[rangeKey] || RANGES['24h'];
  const since = Date.now() - cfg.hours * 3600 * 1000;
  const points = db.history(id, since, cfg.bucket).filter((p) => p.latency != null);

  const latencies = points.map((p) => p.latency).sort((a, b) => a - b);
  const avg = latencies.length
    ? Math.round(latencies.reduce((s, v) => s + v, 0) / latencies.length)
    : null;
  const p95 = latencies.length
    ? latencies[Math.min(latencies.length - 1, Math.floor(latencies.length * 0.95))]
    : null;

  const monitor = db.getMonitor(id);
  res.set('cache-control', 'no-store');
  res.json({
    monitor: { id: monitor.id, name: monitor.name, url: publicUrl(monitor.url) },
    range: rangeKey,
    bucketMs: cfg.bucket,
    points,
    summary: {
      avg,
      min: latencies.length ? latencies[0] : null,
      max: latencies.length ? latencies[latencies.length - 1] : null,
      p95,
    },
  });
});

// ---------- 公开：维护窗口（博客可挂横幅） ----------
router.get('/api/e/maintenance.json', (req, res) => {
  const hours = Math.min(168, Math.max(1, Number(req.query.hours) || 24));
  res.set('cache-control', 'public, max-age=60');
  res.json(maintenance.publicWindows(hours));
});

module.exports = router;
