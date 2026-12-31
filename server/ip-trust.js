'use strict';

/**
 * 访客来源 IP 自动识别（零配置）
 *
 * 规则：
 *  - 默认（TRUST_PROXY 未设置或 = auto）：当 TCP 连接来自本机回环地址
 *    （127.0.0.1 / ::1）或内网私有地址（10/8、172.16/12、192.168/16、fc00::/7）时
 *    采信 X-Forwarded-For。宿主机 nginx 反代到 Docker 发布端口时，容器内看到的
 *    来源是网桥网关（如 172.20.0.1），同样属于本机可信链路；公网客户端无法伪装
 *    私有源地址，天然防伪造。
 *  - TRUST_PROXY=1：始终信任（显式声明部署在完全可信的代理后）。
 *  - TRUST_PROXY=0：永不信任。
 *
 * 即：nginx 反代 / Docker 反代 → 自动记录真实访客 IP；公网直连 → 自动防 XFF 伪造，
 * 两种场景都不需要改任何配置。
 *
 * 关于 XFF 取值：nginx 的 `proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for`
 * 会把客户端自带的 XFF 追加在真实来源**前面**（形如「攻击者伪造, 真实IP」）。
 * 因此只能取最右侧由最近一层可信代理追加的那一段（或 nginx 强制覆盖的 X-Real-IP），
 * 取第一段等于直接采信攻击者伪造值，可绕过所有按 IP 限流。
 */

const net = require('node:net');

const LOOPBACK_SET = new Set(['127.0.0.1', '::1', '0:0:0:0:0:0:0:1']);

function stripV4Mapped(ip) {
  return String(ip || '').replace(/^::ffff:/i, '');
}

function isIp(s) {
  return net.isIP(String(s || '')) !== 0;
}

function isLoopback(ip) {
  return LOOPBACK_SET.has(stripV4Mapped(ip));
}

function isTrustedLocalProxy(ip) {
  const v = stripV4Mapped(ip).toLowerCase();
  if (LOOPBACK_SET.has(v)) return true;
  if (/^10\./.test(v) || /^192\.168\./.test(v)) return true;
  const m = /^172\.(\d{1,3})\./.exec(v);
  if (m && Number(m[1]) >= 16 && Number(m[1]) <= 31) return true;
  if (v.startsWith('fc') || v.startsWith('fd')) return true;
  return false;
}

/** 供 express app.set('trust proxy', fn) 使用 */
function trustProxy(socketIp) {
  const mode = String(process.env.TRUST_PROXY || 'auto').toLowerCase();
  if (mode === '1' || mode === 'true') return true;
  if (mode === '0' || mode === 'false') return false;
  return isTrustedLocalProxy(socketIp);
}

/** 统一的访客来源 IP：可信链路只取最近一层代理追加的最右侧地址，防客户端伪造 XFF */
function clientIp(req) {
  const socketIp = stripV4Mapped((req && req.socket && req.socket.remoteAddress) || '');
  if (trustProxy(socketIp)) {
    const headers = (req && req.headers) || {};
    // 1) XFF 最后一段：由最近一层可信代理（nginx $proxy_add_x_forwarded_for）追加，
    //    客户端自带的伪造值只会在更左侧，不会被采信。
    const parts = String(headers['x-forwarded-for'] || '')
      .split(',')
      .map((s) => stripV4Mapped(s.trim()))
      .filter(Boolean);
    const last = parts[parts.length - 1];
    if (last && isIp(last)) return last;
    // 2) 没有 XFF 时回退到 X-Real-IP（nginx 用 $remote_addr 强制覆盖，同样不可伪造）
    const realIp = stripV4Mapped(String(headers['x-real-ip'] || '').trim());
    if (realIp && isIp(realIp)) return realIp;
  }
  return socketIp || stripV4Mapped(String((req && req.ip) || ''));
}

module.exports = { isLoopback, trustProxy, clientIp, stripV4Mapped };
