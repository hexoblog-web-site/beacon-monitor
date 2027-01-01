'use strict';

/**
 * 公开状态数据聚合与缓存
 * /api/status 全量计算较重（每个监控项多次聚合 + 证书查询），
 * 加 15 秒内存缓存并做单飞：命中直接返回，过期时只允许一个请求重建，其余请求共享结果。
 */

const db = require('./db');
const { getCertInfo, statusOf } = require('./checker');
const maintenance = require('./maintenance');
const { publicUrl } = require('./public-url');

const RANGES = {
  '24h': { hours: 24, bucket: 5 * 60 * 1000 },
  '7d': { hours: 24 * 7, bucket: 60 * 60 * 1000 },
  '30d': { hours: 24 * 30, bucket: 6 * 60 * 60 * 1000 },
};

async function buildPublicMonitor(m, now, withCert = true) {
  const hb = db.heartbeat(m.id, 60);
  const u24 = db.uptimeSince(m.id, now - 86400000);
  const u7 = db.uptimeSince(m.id, now - 7 * 86400000);
  const u30 = db.uptimeSince(m.id, now - 30 * 86400000);
  const cert = withCert ? await getCertInfo(m.url) : null;
  const mw = maintenance.activeWindowFor(m, now);
  const rawStatus = statusOf(m);

  const url = publicUrl(m.url);
  return {
    id: m.id,
    name: m.name,
    url,
    internal: url === '',
    group: m.group_name,
    // 维护窗口只作叠加标记：状态始终是真实检测结果，不被维护窗口覆盖
    status: rawStatus,
    rawStatus,
    maintenance: mw
      ? { active: true, title: mw.title, startsAt: mw.occStart, until: mw.occEnd, note: mw.note || null }
      : null,
    latency: m.last_latency,
    statusCode: m.last_code,
    error: m.last_error,
    lastCheck: m.last_ts,
    interval: m.interval_sec,
    slowMs: m.slow_ms,
    uptime24h: u24.pct == null ? null : Math.round(u24.pct * 100) / 100,
    uptime7d: u7.pct == null ? null : Math.round(u7.pct * 100) / 100,
    uptime30d: u30.pct == null ? null : Math.round(u30.pct * 100) / 100,
    avgLatency24h: u24.avgLatency,
    certDays: cert ? cert.days : null,
    certExpiresAt: cert ? cert.expiresAt : null,
    heartbeat: hb.map((c) => ({
      ts: c.ts,
      ok: c.ok === 1,
      code: c.code,
      latency: c.latency,
      maint: c.in_maint === 1,
    })),
  };
}

async function buildStatus() {
  const now = Date.now();
  const settings = db.getSettings();
  const monitors = db.listMonitors(true);

  const items = await Promise.all(monitors.map((m) => buildPublicMonitor(m, now)));

  const groups = [];
  const index = new Map();
  for (const item of items) {
    if (!index.has(item.group)) {
      const group = { name: item.group, monitors: [] };
      index.set(item.group, group);
      groups.push(group);
    }
    index.get(item.group).monitors.push(item);
  }

  const up = items.filter((m) => m.status === 'up' || m.status === 'slow').length;
  const down = items.filter((m) => m.status === 'down').length;
  // maintenance 是叠加计数（有多少项处于维护窗口内），不参与 up/down/unknown 的划分
  const maintained = items.filter((m) => m.maintenance && m.maintenance.active);

  // 活跃维护窗口按（标题 + 起止）去重，供状态页顶部横幅展示
  const windows = new Map();
  for (const m of maintained) {
    const w = m.maintenance;
    const key = `${w.title}|${w.startsAt}|${w.until}`;
    if (!windows.has(key)) {
      windows.set(key, { title: w.title, startsAt: w.startsAt, until: w.until, note: w.note || null, count: 0 });
    }
    windows.get(key).count += 1;
  }

  return {
    site: {
      title: settings.site_title,
      description: settings.site_description,
      footer: settings.footer_text,
    },
    summary: {
      total: items.length,
      up,
      down,
      maintenance: maintained.length,
      unknown: items.length - up - down,
    },
    maintenanceWindows: [...windows.values()],
    groups: groups.map((g) => ({
      ...g,
      up: g.monitors.filter((m) => m.status === 'up' || m.status === 'slow').length,
      pending: g.monitors.filter((m) => m.status === 'pending').length,
      total: g.monitors.length,
      maintenance: g.monitors.filter((m) => m.maintenance && m.maintenance.active).length,
    })),
    updatedAt: now,
  };
}

const STATUS_TTL = 15 * 1000;
let statusCache = { at: 0, data: null };
let statusBuilding = null;

function invalidateStatusCache() {
  statusCache.at = 0;
}

function getStatus() {
  if (statusCache.data && Date.now() - statusCache.at < STATUS_TTL) {
    return Promise.resolve(statusCache.data);
  }
  if (!statusBuilding) {
    statusBuilding = buildStatus()
      .then((data) => {
        statusCache = { at: Date.now(), data };
        return data;
      })
      .finally(() => {
        statusBuilding = null;
      });
  }
  return statusBuilding;
}

module.exports = { getStatus, invalidateStatusCache, RANGES };
