'use strict';

/**
 * 统一业务日历时区（流量统计 / 互动统计 / 维护窗口共用 IANA 时区口径）
 *
 * 解析优先级：
 *   1. 模块显式指定的偏移环境变量（TRAFFIC_TZ_OFFSET_HOURS / STAT_TZ_OFFSET_HOURS）——兼容旧配置
 *   2. 显式时区环境变量 TRAFFIC_TZ（或 STAT_TZ）
 *   3. 容器/系统环境变量 TZ（compose 默认 Asia/Shanghai）
 *   4. 兜底 Asia/Shanghai
 *
 * 这样 docker-compose 里只设 TZ=Asia/Shanghai 或 TZ=Europe/Berlin，
 * 流量切天、互动切天、维护窗口判断都会落在同一个「当地的一天」上。
 */

const DEFAULT_TZ = 'Asia/Shanghai';

function validIanaTz(name) {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: name }).format(0);
    return name;
  } catch {
    return null;
  }
}

const tzFormatterCache = new Map();
function getFormatter(timeZone) {
  if (!tzFormatterCache.has(timeZone)) {
    // en-GB + hourCycle h23：午夜稳定输出 00（部分 ICU 的 en-US 会输出 24）
    tzFormatterCache.set(
      timeZone,
      new Intl.DateTimeFormat('en-GB', {
        timeZone,
        hourCycle: 'h23',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      })
    );
  }
  return tzFormatterCache.get(timeZone);
}

function wallParts(tsMs, timeZone) {
  const parts = getFormatter(timeZone).formatToParts(new Date(Number(tsMs))).reduce((acc, p) => {
    if (p.type !== 'literal') acc[p.type] = Number(p.value);
    return acc;
  }, {});
  if (parts.hour === 24) parts.hour = 0; // 防御极少数 ICU 的 24:xx 写法
  return parts;
}

/** 某时刻在 timeZone 的偏移量（毫秒） */
function offsetAtMs(tsMs, timeZone) {
  const p = wallParts(tsMs, timeZone);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return asUtc - Math.floor(Number(tsMs) / 1000) * 1000;
}

/** 把 timeZone 某一天（YYYY-MM-DD）的 00:00:00 换算成 epoch 毫秒（正确处理夏令时切换日） */
function zonedDayStartMs(dayStr, timeZone) {
  const utcMidnight = Date.parse(`${dayStr}T00:00:00Z`);
  if (!Number.isFinite(utcMidnight)) return 0;
  const first = utcMidnight - offsetAtMs(utcMidnight, timeZone);
  return utcMidnight - offsetAtMs(first, timeZone);
}

/**
 * 构造一套日历换算工具：
 * - offsetEnv 显式设置（合法数值）→ 走固定偏移，行为与旧版 100% 一致
 * - 否则按 IANA timeZone 计算
 */
function createCalendar({ offsetEnv, tzEnv, fallbackTz = DEFAULT_TZ } = {}) {
  const rawOffset = offsetEnv ? process.env[offsetEnv] : undefined;
  const fixedOffsetHours =
    rawOffset !== undefined && rawOffset !== '' && Number.isFinite(Number(rawOffset)) ? Number(rawOffset) : null;

  const rawTz = (tzEnv && process.env[tzEnv]) || process.env.TZ || fallbackTz;
  const timeZone = validIanaTz(String(rawTz || '')) || DEFAULT_TZ;

  function dayKeyMs(tsMs) {
    const ms = Number(tsMs);
    if (fixedOffsetHours !== null) {
      return new Date(ms + fixedOffsetHours * 3600000).toISOString().slice(0, 10);
    }
    const p = wallParts(ms, timeZone);
    return `${String(p.year).padStart(4, '0')}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
  }

  function hourOfMs(tsMs) {
    const ms = Number(tsMs);
    if (fixedOffsetHours !== null) return new Date(ms + fixedOffsetHours * 3600000).getUTCHours();
    return wallParts(ms, timeZone).hour;
  }

  function clockPartsMs(tsMs) {
    const ms = Number(tsMs);
    if (fixedOffsetHours !== null) {
      const iso = new Date(ms + fixedOffsetHours * 3600000).toISOString();
      return { day: iso.slice(0, 10), time: iso.slice(11, 19), md: iso.slice(5, 10), hm: iso.slice(11, 16) };
    }
    const p = wallParts(ms, timeZone);
    const day = `${String(p.year).padStart(4, '0')}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
    const time = `${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}:${String(p.second).padStart(2, '0')}`;
    return { day, time, md: day.slice(5), hm: time.slice(0, 5) };
  }

  function dayStartMs(dayStr) {
    if (fixedOffsetHours !== null) {
      return Date.parse(`${dayStr}T00:00:00Z`) - fixedOffsetHours * 3600000;
    }
    return zonedDayStartMs(dayStr, timeZone);
  }

  return { dayKeyMs, hourOfMs, clockPartsMs, dayStartMs, timeZone, fixedOffsetHours };
}

module.exports = { createCalendar, DEFAULT_TZ };
