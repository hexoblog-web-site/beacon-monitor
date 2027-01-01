'use strict';

/**
 * 公开接口地址脱敏：自动发现会收录本机监听端口（http://127.0.0.1:xxxx/），
 * 这类地址对访客没有意义，也不应暴露服务器内网结构，公开状态页统一隐藏。
 */

const V4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

/** 是否为回环 / 内网 / 本机主机名 */
function isInternalHost(host) {
  const h = String(host || '').replace(/^\[|\]$/g, '').toLowerCase();
  if (!h) return true;
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal')) return true;
  if (h === '::1' || h === '::' || /^f[cd][0-9a-f]{2}:/.test(h) || /^fe80:/.test(h)) return true;
  const m = h.match(V4);
  if (m) {
    const a = Number(m[1]);
    const b = Number(m[2]);
    if ([a, b, Number(m[3]), Number(m[4])].some((n) => n > 255)) return false;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 169 && b === 254) return true;
    return false;
  }
  return false;
}

/** 公开接口使用的监控地址：内网 / 本机地址返回空串，其余原样返回 */
function publicUrl(raw) {
  try {
    const u = new URL(String(raw || ''));
    if (!/^https?:$/.test(u.protocol)) return '';
    if (isInternalHost(u.hostname)) return '';
    return u.toString();
  } catch {
    return '';
  }
}

module.exports = { publicUrl, isInternalHost };
