'use strict';

/** 监控项 / 自动发现 / 证书 管理路由 */

const express = require('express');
const db = require('../db');
const { statusOf } = require('../checker');
const scheduler = require('../scheduler');
const discovery = require('../discovery');
const certwatch = require('../certwatch');
const certRenew = require('../cert-renew');
const { requireAdmin } = require('../auth');
const { invalidateStatusCache } = require('../status-service');

const router = express.Router();

function assertUrl(raw) {
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new Error('URL 格式不正确');
  }
  if (!/^https?:$/.test(url.protocol)) throw new Error('只支持 http / https 地址');
  return url.toString();
}

router.get('/api/admin/monitors', requireAdmin, (req, res) => {
  const rows = db.listMonitors(false).map((m) => ({
    ...m,
    status: statusOf(m),
    uptime24h: (() => {
      const s = db.uptimeSince(m.id, Date.now() - 86400000);
      return s.pct == null ? null : Math.round(s.pct * 100) / 100;
    })(),
  }));
  res.json({ monitors: rows });
});

router.post('/api/admin/monitors', requireAdmin, (req, res) => {
  let url;
  try {
    url = assertUrl(String(req.body?.url || ''));
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }
  const monitor = db.createMonitor({ ...req.body, url });
  invalidateStatusCache();
  res.json({ monitor });
});

router.put('/api/admin/monitors/:id', requireAdmin, (req, res) => {
  const id = Number(req.params.id);
  if (!db.getMonitor(id)) return res.status(404).json({ error: '监控不存在' });

  let url;
  try {
    url = assertUrl(String(req.body?.url || ''));
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }
  const monitor = db.updateMonitor(id, { ...req.body, url });
  invalidateStatusCache();
  res.json({ monitor });
});

router.delete('/api/admin/monitors/:id', requireAdmin, (req, res) => {
  const monitor = db.getMonitor(Number(req.params.id));
  if (!monitor) return res.status(404).json({ error: '监控不存在' });
  // 自动发现的地址被手动删除后加入忽略名单，避免下次扫描又冒出来
  if (monitor.source === 'auto') db.ignoreDiscoveryUrl(monitor.url);
  db.deleteMonitor(monitor.id);
  invalidateStatusCache();
  res.json({ ok: true });
});

router.get('/api/admin/discover', requireAdmin, (req, res) => {
  const rows = db.listMonitors(false).filter((m) => m.source === 'auto');
  res.json({ ...discovery.status(), autoMonitors: rows.length });
});

router.post('/api/admin/discover', requireAdmin, async (req, res, next) => {
  try {
    const result = await discovery.run({ manual: true });
    res.json(result);
  } catch (err) {
    next(err);
  }
});

router.post('/api/admin/monitors/:id/check', requireAdmin, async (req, res, next) => {
  try {
    const result = await scheduler.runNow(Number(req.params.id));
    if (!result) return res.status(400).json({ error: '检测未执行（监控不存在或正在检测中）' });
    invalidateStatusCache(); // 手动立即检测后，公开状态页下次请求立即反映最新结果
    res.json({ result });
  } catch (err) {
    next(err);
  }
});

router.get('/api/admin/cert', requireAdmin, (req, res) => {
  res.set('cache-control', 'no-store');
  const tool = certRenew.info();
  const allTargets = certwatch.targets({ includeIgnored: true });
  const targetByHost = new Map(allTargets.map((t) => [t.host.toLowerCase(), t]));
  const activeHosts = new Set(certwatch.targets().map((t) => t.host.toLowerCase()));
  const ignoredSet = certwatch.ignoredHosts();
  const allStates = certwatch.listCertState();
  const stateByHost = new Map(allStates.map((it) => [String(it.host).toLowerCase(), it]));

  const items = allStates
    .filter((it) => !ignoredSet.has(String(it.host).toLowerCase()))
    .map((it) => {
      const host = String(it.host).toLowerCase();
      const check = certRenew.checkHost(it.host);
      const monitored = activeHosts.has(host);
      const target = targetByHost.get(host) || null;
      const source = target
        ? target.monitor && target.site
          ? 'both'
          : target.monitor
            ? 'monitor'
            : 'site'
        : it.monitor_id
          ? 'monitor'
          : 'unknown';
      return {
        ...it,
        source,
        site_file: (target && target.file) || '',
        cert_manager: check.manager || '',
        renewable: check.renewable && monitored,
        renew_provider: check.renewable ? check.provider || '' : '',
        renew_primary: check.renewable ? check.primary || '' : '',
        renew_reason: check.renewable
          ? monitored
            ? ''
            : '对应监控未启用或不是 HTTPS 地址'
          : check.reason,
      };
    });

  const ignored = [...ignoredSet].sort().map((host) => {
    const st = stateByHost.get(host) || null;
    const target = targetByHost.get(host) || null;
    return {
      host,
      days: st && st.days != null ? st.days : null,
      last_check: st ? st.last_check : null,
      last_error: st ? st.last_error : null,
      site_file: (target && target.file) || '',
      source: target ? (target.monitor ? 'monitor' : 'site') : st && st.monitor_id ? 'monitor' : 'unknown',
    };
  });

  // 统计程序当前绑定的访问域名（后台是通过哪个域名打开的）
  const pickHost = (raw) => {
    const h = String(raw || '').trim().toLowerCase().replace(/\.$/, '');
    return certwatch.baseDomain(h) ? h : '';
  };
  const statsHost = pickHost(req.hostname) || pickHost(process.env.PUBLIC_HOST);
  const topology = certwatch.certTopology(items, { statsHost });
  // 主域名尚未读取到证书（例如统计程序域名还没纳入巡检）时补一条占位，保证顶部主域卡片有数据可渲染
  if (topology.primary && !items.some((it) => it.host === topology.primary)) {
    items.push({
      host: topology.primary,
      monitor_id: null,
      monitor_name: null,
      monitor_url: null,
      subject: null,
      issuer: null,
      expires_at: null,
      days: null,
      last_check: null,
      notified_marks: '',
      fail_count: 0,
      last_error: null,
      fingerprint: null,
      level: 'unknown',
      renewable: false,
      renew_provider: '',
      renew_primary: '',
      renew_reason: '尚未读取到该域名的证书，点「立即检查」重试',
    });
  }

  res.json({
    enabled: db.getSetting('cert_alert_enabled') !== '0',
    hours: Math.min(168, Math.max(1, Number(db.getSetting('cert_check_hours')) || 6)),
    thresholds: certwatch.thresholds(),
    renew: tool,
    topology,
    items,
    ignored,
  });
});

router.post('/api/admin/cert/check', requireAdmin, async (req, res, next) => {
  try {
    const host = String((req.body && req.body.host) || '').trim().toLowerCase();
    if (host) {
      if (!certwatch.baseDomain(host)) return res.status(400).json({ error: '域名格式不正确' });
      if (certwatch.ignoredHosts().has(host)) {
        return res.status(400).json({ error: '该站点已忽略，请先点「恢复检测」' });
      }
      const target = certwatch.targets().find((t) => t.host.toLowerCase() === host);
      if (!target) {
        return res.status(404).json({ error: '该域名已不在巡检范围（监控已停用或 nginx 站点已移除）' });
      }
      return res.json(await certwatch.scanCertificates({ force: true, hosts: [host] }));
    }
    res.json(await certwatch.scanCertificates({ force: true }));
  } catch (err) {
    next(err);
  }
});

router.post('/api/admin/cert/ignore', requireAdmin, (req, res) => {
  const host = String((req.body && req.body.host) || '').trim().toLowerCase();
  if (!certwatch.baseDomain(host)) return res.status(400).json({ error: '域名格式不正确' });
  const target = certwatch.targets({ includeIgnored: true }).find((t) => t.host.toLowerCase() === host);
  const state = certwatch.listCertState().find((it) => String(it.host).toLowerCase() === host);
  if (!target && !state) return res.status(404).json({ error: '未找到该域名' });
  if (target && target.monitor) {
    return res.status(400).json({
      error: '该域名属于启用中的监控项，请到「项目监控」里停用或删除对应监控',
    });
  }
  certwatch.ignoreHost(host);
  res.json({ ok: true, ignored: [...certwatch.ignoredHosts()].sort() });
});

router.post('/api/admin/cert/unignore', requireAdmin, (req, res) => {
  const host = String((req.body && req.body.host) || '').trim().toLowerCase();
  if (!certwatch.baseDomain(host)) return res.status(400).json({ error: '域名格式不正确' });
  certwatch.unignoreHost(host);
  res.json({ ok: true, ignored: [...certwatch.ignoredHosts()].sort() });
});

router.post('/api/admin/cert/renew', requireAdmin, async (req, res, next) => {
  try {
    const host = String((req.body && req.body.host) || '').trim().toLowerCase();
    // 只允许续签当前启用中的 HTTPS 监控域名，避免把任意字符串交给外部程序
    const target = certwatch.targets().find((t) => t.host.toLowerCase() === host);
    if (!target) return res.status(400).json({ error: '只有启用中的 HTTPS 监控域名可以续签' });

    const before = certwatch.listCertState().find((it) => it.host === host);
    const renew = await certRenew.renew(host);
    const scan = await certwatch.scanCertificates({ force: true, hosts: [host] });
    invalidateStatusCache();
    const scanItem = (scan.items && scan.items[0]) || null;
    // 巡检结果只带 days/level，补上 expires_at / issuer 供前端展示新有效期
    const stateRow = certwatch.listCertState().find((it) => it.host === host) || null;
    const item = scanItem && stateRow ? { ...stateRow, ...scanItem } : scanItem;
    const hasNewCert = Boolean(item && item.days != null);
    const expiryChanged = hasNewCert && before && before.expires_at != null
      ? item.expires_at !== before.expires_at
      : hasNewCert;
    res.json({
      ...renew,
      item,
      changed: scan.busy ? null : expiryChanged,
    });
  } catch (err) {
    if (err && err.status) {
      return res.status(err.status).json({
        error: err.message,
        detail: Array.isArray(err.detail) ? err.detail : undefined,
      });
    }
    next(err);
  }
});

module.exports = router;
