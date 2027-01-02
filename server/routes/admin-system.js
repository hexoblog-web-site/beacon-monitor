'use strict';

/** 系统管理路由：登录/会话、站点设置、在线升级检测、一键数据库备份 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const express = require('express');
const db = require('../db');
const notify = require('../notify');
const updater = require('../updater');
const auth = require('../auth');
const { requireAdmin } = auth;
const { invalidateStatusCache } = require('../status-service');

const router = express.Router();

router.post('/api/admin/login', auth.login);
router.post('/api/admin/logout', auth.logout);
router.get('/api/admin/session', auth.session);

router.get('/api/admin/update', requireAdmin, async (req, res, next) => {
  try {
    const info = await updater.check({ force: req.query.force === '1' });
    res.set('cache-control', 'no-store');
    res.json({
      ...info,
      installDir: process.env.INSTALL_DIR || null,
    });
  } catch (err) {
    next(err);
  }
});

router.get('/api/admin/settings', requireAdmin, (req, res) => {
  res.json({ settings: db.getSettings() });
});

router.put('/api/admin/settings', requireAdmin, (req, res) => {
  const allowed = [
    'site_title',
    'site_description',
    'footer_text',
    'webhook_url',
    'retention_days',
    'stat_enabled',
    'stat_show_pv',
    'site_url',
    'owner_name',
    'owner_url',
    'owner_desc',
    'owner_avatar',
    'owner_rss',
    'owner_cover',
    'friend_apply_enabled',
    'friend_group_name',
    'friend_group_desc',
    'notify_enabled',
    'alert_repeat_min',
    'cert_alert_enabled',
    'cert_alert_days',
    'cert_check_hours',
    'maint_timezone',
    'widget_text_ok',
    'widget_text_slow',
    'widget_text_down',
    'widget_refresh_seconds',
  ];
  for (const key of allowed) {
    if (req.body && Object.prototype.hasOwnProperty.call(req.body, key)) {
      let value = req.body[key];
      if (key === 'widget_refresh_seconds') {
        value = Math.min(3600, Math.max(15, Math.round(Number(value)) || 60));
      } else if (['widget_text_ok', 'widget_text_slow', 'widget_text_down'].includes(key)) {
        value = String(value ?? '').trim().slice(0, 60);
      } else if (key === 'retention_days') {
        value = Math.min(3650, Math.max(7, Number(value) || 90));
      } else if (key === 'alert_repeat_min') {
        value = Math.min(1440, Math.max(0, Math.round(Number(value) || 0)));
      } else if (key === 'cert_check_hours') {
        value = Math.min(168, Math.max(1, Math.round(Number(value) || 6)));
      } else if (key === 'cert_alert_days') {
        const list = String(value || '')
          .split(',')
          .map((s) => Math.round(Number(String(s).trim())))
          .filter((n) => Number.isFinite(n) && n > 0 && n <= 3650);
        value = (list.length ? list : [30, 14, 7, 3, 1]).join(',');
      } else if (
        ['stat_enabled', 'stat_show_pv', 'friend_apply_enabled', 'notify_enabled', 'cert_alert_enabled'].includes(key)
      ) {
        value = value === 0 || value === '0' || value === false ? '0' : '1';
      } else if (key === 'maint_timezone') {
        const tz = String(value || '').trim().slice(0, 60);
        try {
          new Intl.DateTimeFormat('en-US', { timeZone: tz }).format(new Date());
          value = tz;
        } catch {
          value = 'Asia/Shanghai';
        }
      } else if (['owner_avatar', 'owner_rss', 'owner_cover'].includes(key)) {
        const v = String(value || '').trim().slice(0, 500);
        value = v && !/^https?:\/\//i.test(v) ? '' : v;
      }
      db.setSetting(key, String(value ?? '').slice(0, 1000));
    }
  }
  invalidateStatusCache();
  // 兼容旧配置：改 webhook_url 时同步到迁移出来的渠道
  try {
    notify.syncLegacyWebhook();
  } catch (err) {
    console.warn('[notify] 同步旧版 Webhook 失败:', err.message);
  }
  res.json({ settings: db.getSettings() });
});

/**
 * 一键数据库备份：用 SQLite 在线备份 API 生成一致性快照（不锁表、不影响正在写入的监控/流量数据），
 * 快照写成临时文件后流式下载，结束或客户端中断都会清理临时文件。
 */
router.get('/api/admin/backup', requireAdmin, async (req, res, next) => {
  const now = new Date();
  const localIso = new Date(now.getTime() - now.getTimezoneOffset() * 60000)
    .toISOString()
    .replace(/[-:]/g, '')
    .replace('T', '-')
    .slice(0, 15);
  const filename = `beacon-monitor-${localIso}.db`;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'beacon-backup-'));
  const tmpFile = path.join(tmpDir, filename);
  const cleanup = () => fs.rmSync(tmpDir, { recursive: true, force: true });

  try {
    await db.db.backup(tmpFile);
  } catch (err) {
    cleanup();
    return next(err);
  }

  res.set({
    'content-type': 'application/octet-stream',
    'content-disposition': `attachment; filename="${filename}"`,
    'cache-control': 'no-store',
  });
  res.on('close', cleanup);
  res.sendFile(tmpFile, (err) => {
    cleanup();
    if (err && !res.headersSent) next(err);
  });
});

module.exports = router;
