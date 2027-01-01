'use strict';

/**
 * 内容运营周报
 *
 * 每周聚合一次站点运营数据并发到已配置的通知渠道（邮箱 / Webhook 等，scope=all 的渠道）：
 *   - 流量：本周 7 天 PV / UV / 真人浏览 / 会话 / 平均停留 / 跳出率，与上周对比
 *   - 热门文章 Top 5
 *   - 点赞互动：点赞、收藏、有用、没用
 *   - sitemap 里本周零访问的页面（若已开启收录提交/扫描过 sitemap）
 *   - 收录提交情况：本周新提交、待提交、失败
 *   - 友链与证书：友链异常数、证书临期数
 *
 * 默认每周一 09:00（maint_timezone 时区）自动发送，可在后台立即发送或关闭。
 */

const { db, getSetting, setSetting } = require('./db');
const traffic = require('./traffic');
const friends = require('./friends');
const notify = require('./notify');
const indexPush = require('./index-push');

function clampInt(value, min, max, fallback) {
  const n = Math.round(Number(value));
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function parseJson(raw) {
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function tzName() {
  const tz = String(getSetting('maint_timezone') || '').trim();
  if (!tz) return 'Asia/Shanghai';
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz }).format(new Date());
    return tz;
  } catch {
    return 'Asia/Shanghai';
  }
}

function partsInTz(ts, tz) {
  const fmt = new Intl.DateTimeFormat('en-GB', {
    timeZone: tz,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
  const map = {};
  for (const p of fmt.formatToParts(new Date(ts))) map[p.type] = p.value;
  return {
    year: Number(map.year),
    month: Number(map.month),
    day: Number(map.day),
    hour: Number(map.hour) % 24,
    minute: Number(map.minute),
    second: Number(map.second),
  };
}

function dayKeyTz(ts, tz) {
  const p = partsInTz(ts, tz);
  return `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
}

function shiftDay(date, delta) {
  const t = Date.parse(`${date}T00:00:00Z`) + delta * 86400000;
  return new Date(t).toISOString().slice(0, 10);
}

/** 某天在指定时区的 00:00 对应的毫秒时间戳 */
function dayStartMs(date, tz) {
  const guess = Date.parse(`${date}T00:00:00Z`);
  const p = partsInTz(guess, tz);
  const local = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return guess - (local - guess);
}

/** 星期：1=周一 … 7=周日 */
function weekdayOf(date) {
  const d = new Date(`${date}T00:00:00Z`).getUTCDay();
  return d === 0 ? 7 : d;
}

/** 所在周的周一（周 key） */
function weekKey(date) {
  return shiftDay(date, -(weekdayOf(date) - 1));
}

function pctDelta(now, prev) {
  const a = Number(now) || 0;
  const b = Number(prev) || 0;
  if (!b) return a > 0 ? 100 : 0;
  return Math.round(((a - b) / b) * 1000) / 10;
}

function signedPct(v) {
  if (!v) return '持平';
  return `${v > 0 ? '+' : ''}${v}%`;
}

function siteName() {
  return String(getSetting('site_title') || '').trim() || '站点';
}

function pathVariants(rawUrl) {
  try {
    const u = new URL(rawUrl);
    const path = u.pathname || '/';
    const bare = path.replace(/\/+$/, '') || '/';
    const out = new Set([path, bare, `${bare}/`]);
    try {
      out.add(decodeURIComponent(path));
      out.add(decodeURIComponent(bare));
    } catch {
      /* ignore */
    }
    return [...out];
  } catch {
    return [];
  }
}

function config() {
  return {
    auto: getSetting('report_auto', '1') !== '0',
    weekday: clampInt(getSetting('report_weekday', '1'), 1, 7, 1),
    hour: clampInt(getSetting('report_hour', '9'), 0, 23, 9),
    last_sent: getSetting('report_last_sent') || '',
    last_try: getSetting('report_last_try') || '',
    last_result: parseJson(getSetting('report_last_result')),
  };
}

function saveConfig(input = {}) {
  if (input.auto !== undefined) {
    setSetting('report_auto', input.auto === 0 || input.auto === '0' || input.auto === false ? '0' : '1');
  }
  if (input.weekday !== undefined) setSetting('report_weekday', String(clampInt(input.weekday, 1, 7, 1)));
  if (input.hour !== undefined) setSetting('report_hour', String(clampInt(input.hour, 0, 23, 9)));
  return config();
}

// ---------- 数据聚合 ----------

function buildReport({ now = Date.now() } = {}) {
  const tz = tzName();
  const today = dayKeyTz(now, tz);
  const end = shiftDay(today, -1);
  const start = shiftDay(end, -6);
  const prevEnd = shiftDay(start, -1);
  const prevStart = shiftDay(prevEnd, -6);
  const fromTs = dayStartMs(start, tz);
  const toTs = dayStartMs(shiftDay(end, 1), tz);

  const cur = traffic.overviewRange(start, end);
  const prev = traffic.overviewRange(prevStart, prevEnd);
  const trafficData = {
    pv: cur.pv,
    uv: cur.uv,
    human: cur.human,
    sessions: cur.sessions,
    bounces: cur.bounces,
    dwell: cur.dwell,
    avgDwell: cur.sessions > 0 ? Math.round(cur.dwell / cur.sessions) : 0,
    bounceRate: cur.sessions > 0 ? Math.round((cur.bounces / cur.sessions) * 1000) / 10 : 0,
    spider: cur.spider,
    ai: cur.ai,
    delta: {
      pv: pctDelta(cur.pv, prev.pv),
      uv: pctDelta(cur.uv, prev.uv),
      human: pctDelta(cur.human, prev.human),
    },
  };

  const topPages = db
    .prepare(
      `SELECT url, MAX(title) AS title, COUNT(*) AS pv FROM traffic_log
        WHERE day BETWEEN ? AND ? AND ua_type = 'human'
        GROUP BY url ORDER BY pv DESC LIMIT 5`
    )
    .all(start, end)
    .map((r) => ({ url: r.url, title: r.title || r.url, pv: Number(r.pv) || 0 }));

  const eng =
    db
      .prepare(
        `SELECT COALESCE(SUM(CASE WHEN action = 'like' THEN 1 ELSE 0 END), 0) AS likes,
                COALESCE(SUM(CASE WHEN action = 'collect' THEN 1 ELSE 0 END), 0) AS collects,
                COALESCE(SUM(CASE WHEN action = 'useful' THEN 1 ELSE 0 END), 0) AS useful,
                COALESCE(SUM(CASE WHEN action = 'useless' THEN 1 ELSE 0 END), 0) AS useless
           FROM engage_action WHERE ts >= ? AND ts < ?`
      )
      .get(fromTs, toTs) || {};
  const engage = {
    like: Number(eng.likes) || 0,
    collect: Number(eng.collects) || 0,
    useful: Number(eng.useful) || 0,
    useless: Number(eng.useless) || 0,
  };

  // 零访问页面：sitemap（index_url）里本周没有真人访问记录的页面（只统计当前站点）
  const indexSite = indexPush.resolveSite();
  const indexOrigin = indexSite ? indexSite.origin : '';
  const siteUrls = db
    .prepare('SELECT url FROM index_url WHERE site = ? ORDER BY first_seen ASC, id ASC')
    .all(indexOrigin)
    .map((r) => r.url);
  const visitedRows = db
    .prepare("SELECT DISTINCT url FROM traffic_log WHERE day BETWEEN ? AND ? AND ua_type = 'human'")
    .all(start, end)
    .map((r) => r.url);
  const visited = new Set();
  for (const v of visitedRows) {
    visited.add(v);
    const bare = String(v).replace(/\/+$/, '') || '/';
    visited.add(bare);
    visited.add(`${bare}/`);
  }
  const zeroUrls = [];
  for (const u of siteUrls) {
    const variants = pathVariants(u);
    if (!variants.length) continue;
    if (!variants.some((p) => visited.has(p))) zeroUrls.push(u);
  }
  const lowVisit = {
    available: siteUrls.length > 0,
    total: siteUrls.length,
    count: zeroUrls.length,
    sample: zeroUrls.slice(0, 5),
  };

  // 收录提交（ms 时间戳；只统计当前站点）
  const indexRow =
    db
      .prepare(
        `SELECT
           (SELECT COUNT(*) FROM index_url WHERE site = @site) AS total,
           (SELECT COUNT(*) FROM index_url WHERE site = @site AND first_seen >= @from AND first_seen < @to) AS new_urls,
           (SELECT COUNT(*) FROM index_url WHERE site = @site AND baidu_state = 'ok' AND baidu_at >= @from AND baidu_at < @to) AS baidu_ok,
           (SELECT COUNT(*) FROM index_url WHERE site = @site AND bing_state = 'ok' AND bing_at >= @from AND bing_at < @to) AS bing_ok,
           (SELECT COUNT(*) FROM index_url WHERE site = @site AND baseline = 0 AND COALESCE(baidu_state, '') <> 'ok' AND COALESCE(bing_state, '') <> 'ok') AS pending,
           (SELECT COUNT(*) FROM index_url WHERE site = @site AND (baidu_state = 'fail' OR bing_state = 'fail')) AS failed`
      )
      .get({ site: indexOrigin, from: fromTs, to: toTs }) || {};
  const index = {
    total: Number(indexRow.total) || 0,
    new_urls: Number(indexRow.new_urls) || 0,
    baidu_ok: Number(indexRow.baidu_ok) || 0,
    bing_ok: Number(indexRow.bing_ok) || 0,
    pending: Number(indexRow.pending) || 0,
    failed: Number(indexRow.failed) || 0,
  };

  // 友链与证书
  const certAlertDays = clampInt(getSetting('friend_cert_alert_days', '14'), 1, 60, 14);
  const links = friends.listLinks('approved');
  const friendStats = {
    total: links.length,
    down: links.filter((l) => l.site_state === 'down').length,
    unlinked: links.filter((l) => l.site_state === 'ok' && l.mutual === 0).length,
    cert_expiring: links.filter(
      (l) => l.cert_days != null && Number.isFinite(Number(l.cert_days)) && Number(l.cert_days) <= certAlertDays
    ).length,
  };
  friendStats.abnormal = links.filter(
    (l) =>
      l.site_state === 'down' ||
      (l.site_state === 'ok' && l.mutual === 0) ||
      (l.cert_days != null && Number.isFinite(Number(l.cert_days)) && Number(l.cert_days) <= certAlertDays)
  ).length;

  const certRows = db
    .prepare('SELECT host, days FROM cert_state WHERE days IS NOT NULL AND days <= 14 ORDER BY days ASC LIMIT 5')
    .all();
  const certs = { count: certRows.length, hosts: certRows.map((r) => ({ host: r.host, days: Number(r.days) || 0 })) };

  // ---------- 文本 ----------
  const site = siteName();
  const title = `【${site}】内容运营周报 ${start} ~ ${end}`;
  const lines = [];
  lines.push(`■ 流量`);
  lines.push(
    `PV：${trafficData.pv}（较上周 ${signedPct(trafficData.delta.pv)}）　UV：${trafficData.uv}（${signedPct(
      trafficData.delta.uv
    )}）　真人浏览：${trafficData.human}（${signedPct(trafficData.delta.human)}）`
  );
  lines.push(
    `会话：${trafficData.sessions}　平均停留：${formatDuration(trafficData.avgDwell)}　跳出率：${
      trafficData.bounceRate
    }%　爬虫：蜘蛛 ${trafficData.spider} / AI ${trafficData.ai}`
  );
  lines.push('');
  lines.push(`■ 热门文章`);
  if (topPages.length) {
    topPages.forEach((p, i) => lines.push(`${i + 1}. ${p.title}（${p.pv} 次浏览）`));
  } else {
    lines.push('本周没有真人浏览记录');
  }
  lines.push('');
  lines.push(`■ 点赞互动`);
  lines.push(
    `点赞 ${engage.like}　收藏 ${engage.collect}　有用 ${engage.useful}　没用 ${engage.useless}`
  );
  lines.push('');
  lines.push(`■ 零访问页面`);
  if (!lowVisit.available) {
    lines.push('尚未扫描 sitemap（开启「收录提交」后会自动统计）');
  } else if (!lowVisit.count) {
    lines.push(`sitemap 内 ${lowVisit.total} 个页面本周都有真人访问`);
  } else {
    lines.push(`sitemap 内 ${lowVisit.total} 个页面中，有 ${lowVisit.count} 个本周没有真人访问：`);
    lines.push(lowVisit.sample.map((u) => u.replace(/^https?:\/\/[^/]+/i, '')).join('、'));
    if (lowVisit.count > lowVisit.sample.length) lines.push(`……等共 ${lowVisit.count} 个`);
  }
  lines.push('');
  lines.push(`■ 收录提交`);
  if (!index.total) {
    lines.push('尚未扫描 sitemap（开启「收录提交」后自动统计）');
  } else {
    lines.push(
      `本周新发现 ${index.new_urls} 个 URL，提交成功：百度 ${index.baidu_ok} / IndexNow ${index.bing_ok}，待提交 ${index.pending}，失败 ${index.failed}`
    );
  }
  lines.push('');
  lines.push(`■ 友链与证书`);
  lines.push(
    `友链：已通过 ${friendStats.total} 个，异常 ${friendStats.abnormal} 个（无法访问 ${friendStats.down}、未互链 ${friendStats.unlinked}、证书临期 ${friendStats.cert_expiring}）`
  );
  const certText = certs.count
    ? `证书：${certs.count} 个域名 14 天内到期（${certs.hosts.map((c) => `${c.host} ${c.days} 天`).join('、')}）`
    : '证书：没有 14 天内到期的域名';
  lines.push(certText);

  const body = lines.join('\n');
  const text = `${title}\n\n${body}`;
  return {
    title,
    body,
    text,
    range: { start, end, prevStart, prevEnd, today },
    generatedAt: Date.now(),
    data: { traffic: trafficData, topPages, engage, lowVisit, index, friends: friendStats, certs },
  };
}

function formatDuration(sec) {
  const total = Math.max(0, Math.floor(Number(sec) || 0));
  if (!total) return '0秒';
  if (total < 60) return `${total}秒`;
  const m = Math.floor(total / 60);
  const s = total % 60;
  if (m < 60) return s > 0 ? `${m}分${s}秒` : `${m}分钟`;
  const h = Math.floor(m / 60);
  const mm = m % 60;
  return mm > 0 ? `${h}小时${mm}分` : `${h}小时`;
}

// ---------- 发送 ----------

let sending = false;

async function send({ manual = false, now = Date.now() } = {}) {
  if (sending) return { ok: false, busy: true, error: '正在发送中，请稍候' };
  sending = true;
  try {
    const report = buildReport({ now });
    if (getSetting('notify_enabled', '1') === '0') {
      const result = {
        ok: false,
        at: Date.now(),
        manual,
        range: report.range,
        error: '通知总开关已关闭：请先到「邮件通知」打开通知并配置渠道',
      };
      setSetting('report_last_result', JSON.stringify(result));
      return { ...result, title: report.title };
    }
    const event = notify.buildEvent('report.weekly', {
      title: report.title,
      body: report.body,
      level: 'info',
      ts: Date.now(),
      // 自动发送同一个周期用固定 refKey 防重复；手动发送允许连续重发
      refKey: manual ? `report:${report.range.end}:manual:${Date.now()}` : `report:${report.range.end}`,
    });
    let results = [];
    let dispatchError = null;
    try {
      results = await notify.dispatch(event);
    } catch (err) {
      dispatchError = (err && err.message) || '发送失败';
    }
    const okCount = results.filter((r) => r.ok).length;
    const firstErr = results.find((r) => !r.ok);
    const error = okCount
      ? null
      : dispatchError ||
        (results.length
          ? (firstErr && firstErr.error) || '发送失败'
          : '没有可用的通知渠道：请先到「邮件通知」配置邮箱或 Webhook（范围选「全部」）');
    const result = {
      ok: okCount > 0,
      at: Date.now(),
      manual,
      range: report.range,
      channels: results.length,
      sent: okCount,
      error,
    };
    setSetting('report_last_result', JSON.stringify(result));
    if (okCount) setSetting('report_last_sent', report.range.end);
    return { ...result, title: report.title };
  } finally {
    sending = false;
  }
}

// ---------- 定时 ----------

let timer = null;

async function autoTick(now = Date.now()) {
  const cfg = config();
  if (!cfg.auto) return { skipped: true };
  const tz = tzName();
  const today = dayKeyTz(now, tz);
  const weekday = weekdayOf(today);
  const hour = partsInTz(now, tz).hour;
  if (weekday !== cfg.weekday || hour < cfg.hour) return { skipped: true };
  const wk = weekKey(today);
  if (cfg.last_try === wk) return { skipped: true };
  const res = await send({ manual: false, now });
  if (res && res.ok) setSetting('report_last_try', wk);
  return res;
}

function start() {
  if (timer) return;
  const tick = () => {
    autoTick()
      .then((r) => {
        if (r && r.ok) console.log(`[report] 周报已发送（${r.sent} 个渠道）`);
      })
      .catch((err) => console.warn('[report] 自动发送周报失败:', err.message));
  };
  setTimeout(tick, 2 * 60 * 1000).unref?.();
  timer = setInterval(tick, 30 * 60 * 1000);
  timer.unref?.();
}

function overview() {
  const cfg = config();
  const preview = buildReport();
  return { config: cfg, preview, tz: tzName() };
}

module.exports = {
  buildReport,
  send,
  autoTick,
  overview,
  config,
  saveConfig,
  start,
  // 纯函数导出便于单测
  dayKeyTz,
  shiftDay,
  dayStartMs,
  weekdayOf,
  weekKey,
  pctDelta,
};
