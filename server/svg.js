'use strict';

/** SVG 徽章 / 圆点生成与配色工具（纯函数，无状态） */

const { statusOf } = require('./checker');
const maintenance = require('./maintenance');

const BADGE_COLORS = {
  ok: '#17a34a',
  slow: '#d97706',
  down: '#dc2626',
  maintenance: '#2563eb',
  idle: '#8b949e',
};

function xmlEscape(str) {
  return String(str).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;',
  }[c]));
}

// 颜色只放行 #RGB / #RRGGBB / #RRGGBBAA 十六进制格式：
// color 会直接拼进 SVG 的 fill 属性，不校验会被注入标签导致 XSS
function sanitizeColor(raw, fallback) {
  const value = String(raw == null ? '' : raw).trim();
  return /^#[0-9a-fA-F]{3,8}$/.test(value) ? value : fallback;
}

function badgeTextWidth(text) {
  let width = 0;
  for (const ch of String(text)) {
    width += /[\u2e80-\u9fff\uff00-\uffef]/.test(ch) ? 11.6 : 6.7;
  }
  return width;
}

function badgeSvg(label, value, color) {
  const pad = 8;
  const labelW = Math.round(badgeTextWidth(label) + pad * 2);
  const valueW = Math.round(badgeTextWidth(value) + pad * 2);
  const total = labelW + valueW;
  const h = 20;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${total}" height="${h}" role="img" aria-label="${xmlEscape(label)}: ${xmlEscape(value)}">
  <title>${xmlEscape(label)}: ${xmlEscape(value)}</title>
  <clipPath id="r"><rect width="${total}" height="${h}" rx="3"/></clipPath>
  <g clip-path="url(#r)">
    <rect width="${labelW}" height="${h}" fill="#555"/>
    <rect x="${labelW}" width="${valueW}" height="${h}" fill="${color}"/>
    <rect width="${total}" height="${h}" fill="url(#g)"/>
  </g>
  <defs><linearGradient id="g" x2="0" y2="100%"><stop offset="0" stop-color="#fff" stop-opacity=".18"/><stop offset="1" stop-opacity=".18"/></linearGradient></defs>
  <g fill="#fff" text-anchor="middle" font-family="Verdana,'DejaVu Sans','PingFang SC','Microsoft YaHei',sans-serif" font-size="11">
    <text x="${labelW / 2}" y="14">${xmlEscape(label)}</text>
    <text x="${labelW + valueW / 2}" y="14">${xmlEscape(value)}</text>
  </g>
</svg>`;
}

function dotTextWidth(text, fontSize) {
  let width = 0;
  for (const ch of String(text)) {
    width += /[\u2e80-\u9fff\uff00-\uffef]/.test(ch) ? fontSize * 1.02 : fontSize * 0.58;
  }
  return width;
}

function dotSvg(text, dotColor, textColor) {
  const fontSize = 12;
  const dotR = 3.5;
  const gap = 6;
  const padR = 2;
  const textW = Math.round(dotTextWidth(text, fontSize));
  const width = Math.round(dotR * 2 + gap + textW + padR);
  const height = 20;
  const cy = height / 2;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="${xmlEscape(text)}">
  <title>${xmlEscape(text)}</title>
  <circle cx="${dotR}" cy="${cy}" r="${dotR}" fill="${dotColor}"/>
  <text x="${dotR * 2 + gap}" y="${cy}" dominant-baseline="central" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="${fontSize}" fill="${xmlEscape(
    textColor
  )}">${xmlEscape(text)}</text>
</svg>`;
}

// 语义等级（展示契约）：程序只给语义，颜色 / 样式由客户端按自己的主题映射
const LEVEL_BY_STATE = { ok: 'ok', slow: 'warn', down: 'danger', maintenance: 'maintenance', unknown: 'unknown' };

function summarize(monitors, onlyId) {
  if (!monitors.length) {
    return { state: 'unknown', level: 'unknown', text: onlyId ? '监控不存在' : '暂无监控项', total: 0, up: 0, down: 0, slow: 0, maintenance: 0 };
  }

  const maintMap = maintenance.activeWindowsFor(monitors);
  // 维护窗口不覆盖真实状态，只额外统计处于窗口内的数量
  const statuses = monitors.map((m) => statusOf(m));
  const down = statuses.filter((s) => s === 'down').length;
  const slow = statuses.filter((s) => s === 'slow').length;
  const pending = statuses.filter((s) => s === 'pending').length;
  const maint = monitors.filter((m) => maintMap.has(m.id)).length;
  const up = statuses.filter((s) => s === 'up' || s === 'slow').length;
  const base = { total: monitors.length, up, down, slow, maintenance: maint };

  if (down > 0) {
    return { ...base, state: 'down', level: 'danger', text: onlyId ? '访问异常' : `${down} 项服务异常` };
  }
  if (pending === monitors.length) {
    return { ...base, state: 'unknown', level: 'unknown', text: '正在检测' };
  }
  if (slow > 0) {
    return { ...base, state: 'slow', level: 'warn', text: onlyId ? '响应较慢' : '部分服务较慢' };
  }
  return { ...base, state: 'ok', level: 'ok', text: onlyId ? '运行正常' : '所有业务正常' };
}

module.exports = { BADGE_COLORS, xmlEscape, sanitizeColor, badgeSvg, dotSvg, summarize, LEVEL_BY_STATE };
