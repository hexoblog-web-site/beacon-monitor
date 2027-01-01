'use strict';

/**
 * 证书巡检：按 host 去重，跨过阈值才提醒，续期后自动重置标记
 */

const dns = require('dns');
const { db, getSetting, setSetting } = require('./db');
const { getCertInfo } = require('./checker');
const notify = require('./notify');
const reverseProxy = require('./reverse-proxy');

const HOUR = 3600 * 1000;
const IGNORED_KEY = 'cert_ignored_hosts';

// 常见的二级后缀：用来正确切出「根域」（manimblog.cn / example.com.cn）
const MULTI_SUFFIX = new Set([
  'com.cn', 'net.cn', 'org.cn', 'gov.cn', 'edu.cn', 'ac.cn', 'com.hk', 'com.tw', 'com.mo',
  'co.uk', 'org.uk', 'co.jp', 'ne.jp', 'com.au', 'net.au', 'com.sg', 'com.br', 'com.my',
  'co.kr', 'com.tr', 'com.vn', 'co.in', 'co.nz', 'com.mx', 'com.ar', 'com.ru', 'co.id',
  'com.ph', 'com.ua', 'com.pk', 'com.eg', 'com.sa', 'co.za', 'com.co', 'com.pe', 'com.ng',
  'com.bd', 'co.il', 'com.pl', 'com.es', 'com.pt', 'co.th', 'com.gr', 'com.de',
]);

/** 域名 → 根域（eTLD+1）；IP、localhost 等非域名返回空串 */
function baseDomain(host) {
  const h = String(host || '').trim().toLowerCase().replace(/\.$/, '');
  if (!/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9-]{2,24}$/.test(h)) return '';
  const parts = h.split('.');
  if (parts.length <= 2) return h;
  const last2 = parts.slice(-2).join('.');
  return MULTI_SUFFIX.has(last2) ? parts.slice(-3).join('.') : last2;
}

function thresholds() {
  return String(getSetting('cert_alert_days') || '')
    .split(',')
    .map((s) => Number(String(s).trim()))
    .filter((n) => Number.isFinite(n) && n > 0 && n <= 3650)
    .sort((a, b) => b - a);
}

// ---------- 已忽略的站点（仅针对 nginx 自动发现、无监控的站点） ----------

/** 被站长忽略、不再巡检的站点域名集合 */
function ignoredHosts() {
  try {
    const raw = JSON.parse(getSetting(IGNORED_KEY) || '[]');
    const set = new Set();
    if (Array.isArray(raw)) {
      for (const h of raw) {
        const host = String(h || '').trim().toLowerCase();
        if (baseDomain(host)) set.add(host);
      }
    }
    return set;
  } catch {
    return new Set();
  }
}

function saveIgnoredHosts(set) {
  setSetting(IGNORED_KEY, JSON.stringify([...set].sort()));
}

function ignoreHost(rawHost) {
  const host = String(rawHost || '').trim().toLowerCase();
  if (!baseDomain(host)) return false;
  const set = ignoredHosts();
  if (!set.has(host)) {
    set.add(host);
    saveIgnoredHosts(set);
  }
  return true;
}

function unignoreHost(rawHost) {
  const host = String(rawHost || '').trim().toLowerCase();
  const set = ignoredHosts();
  if (!set.delete(host)) return false;
  saveIgnoredHosts(set);
  return true;
}

/** 服务器上 nginx 站点里启用了 HTTPS 的域名（用于发现未加入监控的站点，如统计程序自身） */
function siteTargets() {
  const out = [];
  try {
    for (const site of reverseProxy.scan()) {
      if (!site || !String(site.url || '').startsWith('https://')) continue;
      const host = String(site.host || '').toLowerCase();
      if (!baseDomain(host)) continue;
      out.push({ host, url: site.url, file: site.file || '' });
    }
  } catch {
    // 读取 nginx 配置失败时忽略，仅巡检监控域名
  }
  return out;
}

/** 活跃监控里的 https 目标 + 服务器 nginx 的 HTTPS 站点，按 host 去重（同一域名只查一次） */
function targets(opts = {}) {
  const includeIgnored = Boolean(opts && opts.includeIgnored);
  const ignored = includeIgnored ? new Set() : ignoredHosts();
  const rows = db
    .prepare(
      `SELECT id, name, group_name, url FROM monitors
        WHERE active = 1 AND url LIKE 'https://%' ORDER BY id ASC`
    )
    .all();
  const map = new Map();
  for (const m of rows) {
    let host;
    try {
      host = new URL(m.url).hostname;
    } catch {
      continue;
    }
    if (!map.has(host)) {
      map.set(host, {
        host,
        url: m.url,
        monitor: m,
        site: false,
        file: '',
        count: 1,
      });
    } else {
      map.get(host).count += 1;
    }
  }
  for (const s of siteTargets()) {
    if (ignored.has(s.host)) continue;
    if (map.has(s.host)) {
      map.get(s.host).site = true;
      map.get(s.host).file = s.file || map.get(s.host).file || '';
      continue;
    }
    map.set(s.host, { host: s.host, url: s.url, monitor: null, site: true, file: s.file || '', count: 1 });
  }
  return [...map.values()];
}

// ---------- 状态读写 ----------

function getState(host) {
  return db.prepare('SELECT * FROM cert_state WHERE host = ?').get(host) || null;
}

function marksOf(host) {
  const row = getState(host);
  if (!row || !row.notified_marks) return [];
  return String(row.notified_marks)
    .split(',')
    .map((s) => Number(s))
    .filter((n) => Number.isFinite(n));
}

function saveMarks(host, marks) {
  const unique = [...new Set(marks)].sort((a, b) => b - a);
  db.prepare('UPDATE cert_state SET notified_marks = ? WHERE host = ?').run(unique.join(','), host);
}

function addMarks(host, days) {
  saveMarks(host, [...marksOf(host), ...days]);
}

function clearMarks(host) {
  db.prepare('UPDATE cert_state SET notified_marks = ? WHERE host = ?').run('', host);
}

function upsertSuccess(t, info) {
  db.prepare(
    `INSERT INTO cert_state
       (host, monitor_id, subject, issuer, expires_at, days, last_check, fail_count, last_error, fingerprint)
     VALUES (?, ?, ?, ?, ?, ?, ?, 0, NULL, ?)
     ON CONFLICT(host) DO UPDATE SET
       monitor_id  = excluded.monitor_id,
       subject     = excluded.subject,
       issuer      = excluded.issuer,
       expires_at  = excluded.expires_at,
       days        = excluded.days,
       last_check  = excluded.last_check,
       fail_count  = 0,
       last_error  = NULL,
       fingerprint = excluded.fingerprint`
  ).run(
    t.host,
    t.monitor ? t.monitor.id : null,
    info.subject || null,
    info.issuer || null,
    info.expiresAt,
    info.days,
    Date.now(),
    info.fingerprint || null
  );
}

function upsertFailure(t, message) {
  db.prepare(
    `INSERT INTO cert_state
       (host, monitor_id, last_check, fail_count, last_error)
     VALUES (?, ?, ?, 1, ?)
     ON CONFLICT(host) DO UPDATE SET
       last_check = excluded.last_check,
       fail_count = cert_state.fail_count + 1,
       last_error = excluded.last_error`
  ).run(t.host, t.monitor ? t.monitor.id : null, Date.now(), String(message || 'TLS 握手失败').slice(0, 200));
}

function certLevel(days) {
  if (days == null) return 'unknown';
  if (days < 0) return 'expired';
  if (days <= 3) return 'critical';
  if (days <= 14) return 'warn';
  return 'ok';
}

/** 后台列表：按剩余天数升序 */
function listCertState() {
  const rows = db
    .prepare(
      `SELECT c.*, m.name AS monitor_name, m.url AS monitor_url
         FROM cert_state c
         LEFT JOIN monitors m ON m.id = c.monitor_id
        ORDER BY (c.days IS NULL) ASC, c.days ASC, c.host ASC`
    )
    .all();
  return rows.map((r) => ({ ...r, level: certLevel(r.days) }));
}

/**
 * 证书结构：按证书指纹归并 + 按根域划分「主域名 / 项目 / 其他站点」
 *
 * 规则：
 *  - 主根域优先取统计程序绑定域名（statsHost）的根域（manimblog.cn）
 *  - 主域名优先取 www.<root>（如 www.manimblog.cn），其次根域本身、统计程序绑定域名
 *  - 主根域下的域名（项目）默认统一到主域名的同一张证书：以主域名证书指纹为准计算
 *    covered / missing，全部覆盖时 unified=true；同根域项目只统计展示、不单独提供一键续签，
 *    未统一时给出合并成一张多域名证书的建议（只在顶部主域名续签）
 *  - 检测到其他根域的站点（服务器上的其他网站/项目）→ 这些站点各自独立维护证书，
 *    项目卡片后保留单独的一键续签按钮
 *
 * @param {Array} items listCertState() 的结果
 * @param {{ statsHost?: string }} [opts] statsHost：统计程序当前绑定的访问域名
 */
function certTopology(items, opts = {}) {
  const list = (items || []).filter((it) => it && it.host);

  // 1) 共享 / 独立证书分组（按证书指纹）
  const byFp = new Map();
  for (const it of list) {
    if (!it.fingerprint || it.days == null) continue;
    if (!byFp.has(it.fingerprint)) byFp.set(it.fingerprint, []);
    byFp.get(it.fingerprint).push(it);
  }
  const shared = [];
  const separate = [];
  const groupOf = new Map(); // host -> { fingerprint, hosts, size }
  for (const group of byFp.values()) {
    if (group.length > 1) {
      const first = group.slice().sort((a, b) => (a.days ?? 0) - (b.days ?? 0))[0];
      const hosts = group.map((it) => String(it.host).toLowerCase()).sort();
      shared.push({
        fingerprint: first.fingerprint,
        hosts,
        days: first.days,
        expires_at: first.expires_at,
        issuer: first.issuer || '',
      });
      for (const h of hosts) groupOf.set(h, { fingerprint: first.fingerprint, hosts, size: hosts.length });
    } else {
      const h = String(group[0].host).toLowerCase();
      separate.push(h);
      groupOf.set(h, { fingerprint: group[0].fingerprint, hosts: [h], size: 1 });
    }
  }
  shared.sort((a, b) => String(a.hosts[0]).localeCompare(String(b.hosts[0])));
  separate.sort();

  const hosts = [];
  const seen = new Set();
  for (const it of list) {
    const h = String(it.host).toLowerCase();
    if (seen.has(h)) continue;
    seen.add(h);
    hosts.push(h);
  }

  // 2) 根域归类
  const roots = new Map();
  for (const h of hosts) {
    const r = baseDomain(h);
    if (!r) continue;
    if (!roots.has(r)) roots.set(r, []);
    roots.get(r).push(h);
  }
  const rawStats = String(opts.statsHost || '').trim().toLowerCase();
  const statsHost = baseDomain(rawStats) ? rawStats : '';
  const statsRoot = statsHost ? baseDomain(statsHost) : '';

  let root = '';
  if (statsRoot) {
    root = statsRoot;
  } else if (roots.size) {
    // 没拿到统计程序访问域名时：取域名最多的根域，其次优先带 www 的根域
    root = [...roots.entries()]
      .sort((a, b) => {
        if (b[1].length !== a[1].length) return b[1].length - a[1].length;
        const aw = a[1].includes(`www.${a[0]}`) ? 0 : 1;
        const bw = b[1].includes(`www.${b[0]}`) ? 0 : 1;
        if (aw !== bw) return aw - bw;
        return a[0].localeCompare(b[0]);
      })[0][0];
  }

  const sameRoot = hosts.filter((h) => baseDomain(h) === root);
  const others = hosts.filter((h) => {
    const r = baseDomain(h);
    return r && r !== root;
  });
  const mode = others.length ? 'multi' : 'single';

  // 3) 主域名：始终以站点主域 www.<root>（或根域）为准，统计程序绑定域名仅作兜底
  const sitePrimary = () => {
    if (root) {
      if (sameRoot.includes(`www.${root}`)) return { host: `www.${root}`, source: 'www' };
      if (sameRoot.includes(root)) return { host: root, source: 'root' };
    }
    if (statsHost && sameRoot.includes(statsHost)) return { host: statsHost, source: 'stats' };
    if (sameRoot.length) return { host: sameRoot.slice().sort()[0], source: 'first' };
    if (statsHost) return { host: statsHost, source: 'stats' };
    return { host: '', source: 'none' };
  };
  const primaryInfo = sitePrimary();
  const primary = primaryInfo.host;

  // 4) 主根域下证书是否已统一为一张：以主域名证书的指纹为准，覆盖主根域下全部 HTTPS 域名
  const primaryFp = primary && groupOf.has(primary) ? groupOf.get(primary).fingerprint : null;
  const covered = primaryFp
    ? sameRoot.filter((h) => (groupOf.get(h) || {}).fingerprint === primaryFp)
    : [];
  const coveredSet = new Set(covered);
  const missing = sameRoot.filter((h) => !coveredSet.has(h));
  const unified = Boolean(primaryFp) && sameRoot.length > 0 && missing.length === 0;
  const pending = hosts.filter((h) => !groupOf.has(h)).length;

  // 5) 项目列表（主域名之外的所有域名，同根域在前）
  // 同根域项目跟随主域名统一证书，只统计展示、不单独续签；其他根域站点各自独立续签
  const ordered = hosts
    .filter((h) => h !== primary)
    .sort((a, b) => {
      const ar = baseDomain(a) === root ? 0 : 1;
      const br = baseDomain(b) === root ? 0 : 1;
      if (ar !== br) return ar - br;
      return a.localeCompare(b);
    });
  const projects = ordered.map((h) => {
    const g = groupOf.get(h) || null;
    const sameRootHost = baseDomain(h) === root;
    return {
      host: h,
      same_root: sameRootHost,
      root: baseDomain(h) || '',
      group: g ? (g.size > 1 ? 'shared' : 'independent') : 'unknown',
      group_size: g ? g.size : 0,
      shared_with: g && g.size > 1 ? g.hosts.filter((x) => x !== h) : [],
      renew: !sameRootHost,
    };
  });

  // 统一证书时建议包含的域名（主域名在前）
  const suggest = [];
  if (primary && sameRoot.includes(primary)) suggest.push(primary);
  for (const h of sameRoot.slice().sort()) if (h !== primary) suggest.push(h);

  const fps = new Set([...groupOf.values()].map((g) => g.fingerprint));
  return {
    mode,
    root,
    primary,
    primary_source: primaryInfo.source,
    stats_host: statsHost,
    unified,
    cert_count: fps.size,
    project_count: sameRoot.length,
    other_count: others.length,
    pending,
    covered,
    missing,
    shared,
    separate,
    projects,
    others,
    suggest,
  };
}

// ---------- 巡检 ----------

/** 解析域名（带超时），用于证书读不到时给出更具体的原因 */
function lookupHost(host, timeoutMs = 3000) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    };
    const timer = setTimeout(() => finish(null), timeoutMs);
    timer.unref?.();
    try {
      dns.lookup(host, { all: true, family: 0 }, (err, addrs) => {
        if (err) return finish({ error: err.code || 'ERR' });
        finish({ addrs: (addrs || []).map((a) => a.address).filter(Boolean) });
      });
    } catch {
      finish({ error: 'ERR' });
    }
  });
}

/** 读不到证书时给一句可执行的诊断：DNS 未解析 / 解析到的 IP / 握手失败 */
async function describeCertFailure(host) {
  const res = await lookupHost(host);
  if (res && Array.isArray(res.addrs)) {
    const ips = [...new Set(res.addrs)];
    if (!ips.length) return '无法读取证书：域名没有解析记录（请检查 DNS 的 A 记录）';
    return `无法读取证书：域名解析到 ${ips.slice(0, 3).join(' / ')}，但本机 TLS 握手失败或超时（可能未指向本机、走了 CDN，或站点未启用 HTTPS）`;
  }
  if (res && (res.error === 'ENOTFOUND' || res.error === 'ENODATA')) {
    return '无法读取证书：域名没有解析记录（请检查 DNS 的 A 记录）';
  }
  return '无法读取证书（握手失败或非 HTTPS）';
}

let scanning = false;

async function scanCertificates({ force = false, hosts = null } = {}) {
  if (scanning) return { busy: true, scanned: 0, alerted: 0, items: [] };
  scanning = true;
  const started = Date.now();
  const result = { scanned: 0, alerted: 0, failed: 0, items: [] };
  const targeted = Array.isArray(hosts) && hosts.length > 0;

  try {
    const alertsEnabled = getSetting('cert_alert_enabled') !== '0';
    // 整轮巡检关闭时直接跳过；续签后的单域名刷新仍需更新 cert_state
    if (!alertsEnabled && !targeted) return result;

    const limits = thresholds();
    const maxLimit = limits.length ? limits[0] : 30;
    let list = targets();
    if (targeted) {
      const wanted = new Set(hosts.map((h) => String(h).toLowerCase()));
      list = list.filter((t) => wanted.has(t.host.toLowerCase()));
    }

    for (const t of list) {
      let info = null;
      try {
        info = await getCertInfo(t.url, { force });
      } catch {
        info = null;
      }

      if (!info) {
        result.failed += 1;
        upsertFailure(t, await describeCertFailure(t.host));
        continue;
      }

      const prev = getState(t.host);
      upsertSuccess(t, info);
      result.scanned += 1;

      // 续期：到期时间变晚 → 清空已提醒标记
      if (prev && prev.expires_at && info.expiresAt > prev.expires_at) {
        clearMarks(t.host);
      }
      // 离到期还很远：确保标记为空，避免误报
      if (info.days > maxLimit) {
        clearMarks(t.host);
        result.items.push({ host: t.host, days: info.days, level: certLevel(info.days), alerted: false });
        continue;
      }

      if (!alertsEnabled) {
        result.items.push({ host: t.host, days: info.days, level: certLevel(info.days), alerted: false });
        continue;
      }

      const marks = marksOf(t.host);
      const crossed = limits.filter((d) => info.days <= d && !marks.includes(d));
      if (!crossed.length) {
        result.items.push({ host: t.host, days: info.days, level: certLevel(info.days), alerted: false });
        continue;
      }

      const event = notify.buildEvent('cert.expiring', {
        cert: {
          host: t.host,
          days: info.days,
          expiresAt: info.expiresAt,
          issuer: info.issuer,
          subject: info.subject,
        },
        monitor: t.monitor || null,
        level: info.days <= 3 ? 'down' : 'warn',
        refKey: `c:${t.host}`,
      });

      const results = await notify.dispatch(event, { monitorId: t.monitor ? t.monitor.id : undefined });
      const delivered = results.some((r) => r.ok);
      if (delivered) {
        addMarks(t.host, crossed);
        result.alerted += 1;
      }
      result.items.push({
        host: t.host,
        days: info.days,
        level: certLevel(info.days),
        alerted: delivered,
        thresholds: crossed,
      });
    }

    // 全量巡检后清理不再属于巡检范围的旧记录（已删除的监控、已移除的站点、已忽略的站点）
    if (!targeted) {
      try {
        const keep = new Set(targets().map((t) => t.host.toLowerCase()));
        const stale = db
          .prepare('SELECT host FROM cert_state')
          .all()
          .filter((row) => !keep.has(String(row.host).toLowerCase()));
        const del = db.prepare('DELETE FROM cert_state WHERE host = ?');
        for (const row of stale) del.run(row.host);
      } catch {
        // 清理旧记录失败不影响巡检结果
      }
    }

    console.log(
      `[cert] 巡检完成 ${result.scanned}/${list.length}，告警 ${result.alerted}，` +
        `失败 ${result.failed}，耗时 ${Date.now() - started}ms`
    );
    return result;
  } finally {
    scanning = false;
  }
}

let timer = null;

function start() {
  if (timer) return;
  const hours = Math.min(168, Math.max(1, Number(getSetting('cert_check_hours')) || 6));
  // 启动 90 秒后首跑，避开首轮检测高峰
  setTimeout(() => {
    scanCertificates({ force: true }).catch((err) => console.warn('[cert] 首轮巡检失败:', err.message));
  }, 90 * 1000).unref?.();

  timer = setInterval(() => {
    scanCertificates().catch((err) => console.warn('[cert] 巡检失败:', err.message));
  }, hours * HOUR);
  timer.unref?.();
  console.log(`[cert] 证书巡检已启动，每 ${hours} 小时一次`);
}

module.exports = {
  scanCertificates,
  listCertState,
  thresholds,
  certLevel,
  certTopology,
  baseDomain,
  ignoredHosts,
  ignoreHost,
  unignoreHost,
  start,
  targets,
};
