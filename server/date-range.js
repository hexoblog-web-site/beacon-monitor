'use strict';

/**
 * 日期区间解析与日历计算（流量统计 / 互动统计共用）
 * 只处理 YYYY-MM-DD 日历日期，不依赖容器时区；调用方传入自己按业务时区算好的 today。
 */

/** 严格校验 YYYY-MM-DD（排除 2026-02-31 这类会被 Date.parse 自动进位的日期） */
function validDay(s) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(s || ''))) return false;
  const t = Date.parse(`${s}T00:00:00Z`);
  return !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === s;
}

/** 'YYYY-MM-DD' 加减天数 */
function shiftDay(day, delta) {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + delta);
  return d.toISOString().slice(0, 10);
}

/** b - a 的天数差 */
function diffDays(a, b) {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000);
}

/**
 * 把 range / start / end 解析成闭区间日期（YYYY-MM-DD）。
 *
 * @param {{range?:string,start?:string,end?:string}} q 原始查询参数
 * @param {object} opts
 * @param {string} opts.today 今天的日期（调用方按业务时区计算）
 * @param {string[]} opts.allowed 允许的 range 取值
 * @param {string} [opts.fallback='today'] 未知 range 的回退值
 * @param {Record<string, number>} [opts.rangeDays] 按天数回推的区间，如 { '7d': 7 }
 * @param {string} [opts.allStart] range=all 时的起始日
 * @param {string} [opts.allEnd] range=all 时的结束日（默认 today）
 * @returns {{range:string,start:string,end:string}}
 */
function resolveRange(q, opts) {
  const o = opts || {};
  const today = o.today;
  const allowed = o.allowed || [];
  const fallback = o.fallback || 'today';
  let range = String((q && q.range) || fallback);
  if (!allowed.includes(range)) range = fallback;

  let start = today;
  let end = today;
  if (range === 'yesterday') {
    start = shiftDay(today, -1);
    end = start;
  } else if (range === 'all') {
    start = o.allStart || today;
    end = o.allEnd || today;
  } else if (range === 'custom') {
    let s = String((q && q.start) || '').replace(/[^0-9-]/g, '');
    let e = String((q && q.end) || '').replace(/[^0-9-]/g, '');
    if (!validDay(s)) s = today;
    if (!validDay(e)) e = today;
    if (s > e) [s, e] = [e, s];
    start = s;
    end = e;
  } else if (range !== 'today') {
    const days = (o.rangeDays || {})[range];
    if (days) start = shiftDay(today, -(days - 1));
  }
  return { range, start, end };
}

module.exports = { validDay, shiftDay, diffDays, resolveRange };
