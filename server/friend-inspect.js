'use strict';

/**
 * 友链自动巡检
 *
 * 在 friends.checkAll 的基础上做三件事：
 *   1. 定时（默认 24 小时）自动检测所有已通过友链：站点能否访问、是否互链、HTTPS 证书剩余天数
 *   2. 与上一次结果比对，只把「新出现」的异常汇总成一条通知（无法访问 / 互链丢失 / 证书临期）
 *   3. 后台展示最近一次巡检结果与当前异常列表，支持立即巡检
 */

const { db, getSetting, setSetting } = require('./db');
const friends = require('./friends');
const notify = require('./notify');

const HOUR = 3600 * 1000;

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

function config() {
  return {
    enabled: getSetting('friend_inspect_enabled', '1') !== '0',
    hours: clampInt(getSetting('friend_inspect_hours', '24'), 1, 720, 24),
    cert_alert_days: clampInt(getSetting('friend_cert_alert_days', '14'), 1, 60, 14),
    last: Number(getSetting('friend_inspect_last')) || 0,
    last_result: parseJson(getSetting('friend_inspect_result')),
  };
}

function saveConfig(input = {}) {
  if (input.enabled !== undefined) {
    setSetting('friend_inspect_enabled', input.enabled === 0 || input.enabled === '0' || input.enabled === false ? '0' : '1');
  }
  if (input.hours !== undefined) setSetting('friend_inspect_hours', String(clampInt(input.hours, 1, 720, 24)));
  if (input.cert_alert_days !== undefined) {
    setSetting('friend_cert_alert_days', String(clampInt(input.cert_alert_days, 1, 60, 14)));
  }
  return config();
}

/** 单条友链当前的异常项（纯函数，方便单测） */
function issuesOf(link, certAlertDays = 14) {
  const out = [];
  if (!link) return out;
  if (link.site_state === 'down') {
    out.push({ key: 'down', text: `无法访问${link.site_error ? '：' + link.site_error : ''}` });
  }
  if (link.site_state === 'ok' && link.mutual === 0) {
    out.push({ key: 'unlinked', text: '首页和友链页没有找到本站链接' });
  }
  const days = link.cert_days;
  if (days != null && Number.isFinite(Number(days)) && Number(days) <= certAlertDays) {
    out.push({
      key: 'cert',
      text: Number(days) < 0 ? `HTTPS 证书已过期 ${Math.abs(Number(days))} 天` : `HTTPS 证书仅剩 ${Number(days)} 天到期`,
    });
  }
  return out;
}

/**
 * 哪些异常算「新出现」需要通知：
 *   - 无法访问：上次不是 down（含从未检测过）→ 现在 down
 *   - 未互链：上次明确互链（mutual=1）→ 现在 0（互相添加后单方面删掉）
 *   - 证书临期：上次没有证书数据或上次剩余天数还高于阈值 → 现在进入阈值以内
 */
function isNewIssue(prev, now, item, certAlertDays = 14) {
  if (!prev) return item.key === 'down';
  if (item.key === 'down') return prev.site_state !== 'down';
  if (item.key === 'unlinked') return prev.mutual === 1;
  if (item.key === 'cert') {
    return prev.cert_days == null || Number(prev.cert_days) > certAlertDays;
  }
  return false;
}

let inspecting = false;

async function run({ manual = false } = {}) {
  if (inspecting) return { busy: true };
  inspecting = true;
  const startedAt = Date.now();
  try {
    const cfg = config();
    const before = new Map(friends.listLinks('approved').map((l) => [l.id, l]));
    const checked = await friends.checkAll();
    if (checked.busy) return { busy: true };

    const after = friends.listLinks('approved');
    const items = [];
    let recovered = 0;
    for (const link of after) {
      const prev = before.get(link.id) || null;
      const nowIssues = issuesOf(link, cfg.cert_alert_days);
      const prevIssues = prev ? issuesOf(prev, cfg.cert_alert_days) : [];
      const prevKeys = new Set(prevIssues.map((i) => i.key));
      const nowKeys = new Set(nowIssues.map((i) => i.key));
      for (const it of nowIssues) {
        if (isNewIssue(prev, link, it, cfg.cert_alert_days)) {
          items.push({ id: link.id, name: link.name, url: link.url, type: it.key, text: it.text });
        }
      }
      for (const key of prevKeys) if (!nowKeys.has(key)) recovered += 1;
    }

    let notified = 0;
    let notifyError = null;
    if (items.length) {
      try {
        const event = notify.buildEvent('friend.alert', { items, recovered, ts: Date.now() });
        const results = await notify.dispatch(event);
        notified = results.filter((r) => r.ok).length;
      } catch (err) {
        notifyError = err.message || '通知发送失败';
        console.warn('[friend-inspect] 异常通知发送失败:', notifyError);
      }
    }

    const result = {
      ok: true,
      at: startedAt,
      manual,
      checked: after.length,
      alive: checked.alive,
      down: checked.down,
      new_issues: items.length,
      recovered,
      notified,
      notify_error: notifyError,
      items: items.slice(0, 30),
    };
    setSetting('friend_inspect_last', String(startedAt));
    setSetting('friend_inspect_result', JSON.stringify(result).slice(0, 4000));
    return result;
  } catch (err) {
    const result = { ok: false, at: startedAt, manual, error: (err && err.message) || '巡检失败' };
    setSetting('friend_inspect_last', String(startedAt));
    setSetting('friend_inspect_result', JSON.stringify(result).slice(0, 4000));
    return result;
  } finally {
    inspecting = false;
  }
}

function overview() {
  const cfg = config();
  const approved = db
    .prepare("SELECT id, name, url, site_state, site_error, mutual, cert_days, cert_expires_at, checked_at FROM friend_link WHERE status = 'approved' ORDER BY checked_at IS NULL, checked_at ASC, id ASC")
    .all();
  const links = approved.map((l) => {
    const issues = issuesOf(l, cfg.cert_alert_days);
    return { ...l, issues };
  });
  const stats = {
    total: links.length,
    alive: links.filter((l) => l.site_state === 'ok').length,
    down: links.filter((l) => l.site_state === 'down').length,
    unlinked: links.filter((l) => l.site_state === 'ok' && l.mutual === 0).length,
    cert_expiring: links.filter((l) => l.cert_days != null && Number(l.cert_days) <= cfg.cert_alert_days).length,
    abnormal: links.filter((l) => l.issues.length > 0).length,
    unchecked: links.filter((l) => !l.site_state).length,
  };
  return { config: cfg, stats, links, last: cfg.last_result };
}

// ---------- 定时 ----------

let timer = null;

async function autoTick() {
  const cfg = config();
  if (!cfg.enabled) return { skipped: true };
  if (cfg.last && Date.now() - cfg.last < cfg.hours * HOUR) return { skipped: true };
  const total = db.prepare("SELECT COUNT(*) AS c FROM friend_link WHERE status = 'approved'").get().c;
  if (!Number(total)) return { skipped: true };
  return run({ manual: false });
}

function start() {
  if (timer) return;
  const tick = () => {
    autoTick()
      .then((r) => {
        if (r && r.ok && r.new_issues) {
          console.log(`[friend-inspect] 友链巡检发现 ${r.new_issues} 个新异常（已通知 ${r.notified} 个渠道）`);
        }
      })
      .catch((err) => console.warn('[friend-inspect] 自动巡检失败:', err.message));
  };
  setTimeout(tick, 5 * 60 * 1000).unref?.();
  timer = setInterval(tick, 10 * 60 * 1000);
  timer.unref?.();
}

module.exports = { config, saveConfig, issuesOf, isNewIssue, run, overview, autoTick, start };
