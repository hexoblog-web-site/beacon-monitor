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
    // 徽章按真实检测状态输出，维护窗口不改变显示的状态
    const statuses = monitors.map((m) => statusOf(m));
    const down = statuses.filter((s) => s === 'down').length;
    const slow = statuses.filter((s) => s === 'slow').length;
    const pending = statuses.filter((s) => s === 'pending').length;
    if (down > 0) {
      value = onlyId ? '异常' : `${down} 项异常`;
      color = BADGE_COLORS.down;
    } else if (pending === monitors.length) {
      value = '检测中';
      color = BADGE_COLORS.idle;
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

/** 状态灯展示契约：程序给出 level / text / tooltip / href / refreshInterval，客户端只照着画 */
function formatClock(ts, tz) {
  try {
    return new Intl.DateTimeFormat('zh-CN', {
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
      timeZone: tz || 'Asia/Shanghai',
    }).format(new Date(ts));
  } catch {
    return '';
  }
}

function displayPayload(req, settings, result, onlyId, updatedAt) {
  const siteUrl = String(settings.site_url || '').trim().replace(/\/+$/, '');
  const origin = siteUrl || `${req.protocol}://${req.get('host') || ''}`.replace(/\/+$/, '');
  const href = origin ? origin + '/' : '/';

  // 汇总结论文案可在后台改（程序负责文案）；单监控项保持 summarize 自带文案
  let text = result.text;
  if (!onlyId) {
    const tpl = { ok: settings.widget_text_ok, slow: settings.widget_text_slow, down: settings.widget_text_down }[result.state];
    if (tpl && String(tpl).trim()) text = String(tpl).trim().replace(/\{n\}/g, String(result.down || 0));
  }

  const refreshInterval = Math.min(3600, Math.max(15, Math.round(Number(settings.widget_refresh_seconds)) || 60));
  const clock = formatClock(updatedAt, settings.maint_timezone);
  return {
    level: result.level || 'unknown',
    text,
    tooltip: clock ? `${text} · 更新于 ${clock}` : text,
    href,
    refreshInterval,
  };
}

router.get('/api/summary.json', (req, res) => {
  const onlyId = req.query.monitor ? Number(req.query.monitor) : null;
  const settings = db.getSettings();
  let monitors = db.listMonitors(true);
  let item = null;
  if (onlyId) {
    item = monitors.find((m) => m.id === onlyId);
    monitors = item ? [item] : [];
  }

  const result = summarize(monitors, onlyId);
  const updatedAt = Date.now();
  const display = displayPayload(req, settings, result, onlyId, updatedAt);
  res.set({
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'public, max-age=30',
  });
  res.json({
    apiVersion: 1,
    ...result,
    ...display,
    title: item ? item.name : settings.site_title,
    updatedAt,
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

// ---------- 状态灯渲染器：独立脚本 /status-widget.js（默认由 /beacon.js 按需装配，也可单独引入） ----------
router.get(['/status-widget.js'], (req, res) => {
  res.set({
    'content-type': 'application/javascript; charset=utf-8',
    'cache-control': 'public, max-age=600',
  });
  res.sendFile(path.join(PUBLIC_DIR, 'assets', 'js', 'status-widget.js'));
});

// ---------- 统一入口（唯一推荐）：/beacon.js 只做调度，装配状态灯 / 点赞 / 流量 / 友链 / 朋友圈 ----------
// 旧名 /status.js、/s.js、/api/status.js、/b.js、/api/beacon.js 指向同一脚本
router.get(
  ['/beacon.js', '/status.js', '/s.js', '/api/status.js', '/b.js', '/api/beacon.js'],
  (req, res) => {
    res.set({
      'content-type': 'application/javascript; charset=utf-8',
      'cache-control': 'public, max-age=600',
    });
    res.sendFile(path.join(PUBLIC_DIR, 'assets', 'js', 'beacon.js'));
  }
);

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
