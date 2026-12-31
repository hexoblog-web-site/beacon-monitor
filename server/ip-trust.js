'use strict';

/**
 * 访客来源 IP 自动识别（零配置）
 *
 * 规则：
 *  - 默认（TRUST_PROXY 未设置或 = auto）：仅当 TCP 连接来自本机回环地址
 *    （127.0.0.1 / ::1）时才采信 X-Forwarded-For。能从回环连进来的只可能是
 *    本机管理员自己装的反代（nginx 等），它传来的才是真实访客 IP；
 *    公网直连的客户端无法伪装成回环来源，天然防伪造。
 *  - TRUST_PROXY=1：始终信任（显式声明部署在完全可信的代理后）。
 *  - TRUST_PROXY=0：永不信任。
 *
 * 即：nginx 反代部署 → 自动记录真实访客 IP；端口直连部署 → 自动防 XFF 伪造，
 * 两种场景都不需要改任何配置。
 */

const LOOPBACK_SET = new Set(['127.0.0.1', '::1', '0:0:0:0:0:0:0:1']);

function stripV4Mapped(ip) {
  return String(ip || '').replace(/^::ffff:/, '');
}

function isLoopback(ip) {
  return LOOPBACK_SET.has(stripV4Mapped(ip));
}

/** 供 express app.set('trust proxy', fn) 使用 */
function trustProxy(socketIp) {
  const mode = String(process.env.TRUST_PROXY || 'auto').toLowerCase();
  if (mode === '1' || mode === 'true') return true;
  if (mode === '0' || mode === 'false') return false;
  return isLoopback(socketIp);
}

/** 统一的访客来源 IP：优先取可信链路上反代传来的 XFF 第一段，否则用 TCP 层地址 */
function clientIp(req) {
  const socketIp = stripV4Mapped((req && req.socket && req.socket.remoteAddress) || '');
  if (trustProxy(socketIp)) {
    const xff = String((req && req.headers && req.headers['x-forwarded-for']) || '')
      .split(',')[0]
      .trim();
    if (xff) return stripV4Mapped(xff);
  }
  return socketIp || String((req && req.ip) || '');
}

module.exports = { isLoopback, trustProxy, clientIp, stripV4Mapped };
