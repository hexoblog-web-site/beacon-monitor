'use strict';

/**
 * 自动发现的纯逻辑：ss 监听端口解析、候选合并（nginx 站点优先，同端口去重）。
 * 不依赖数据库与网络，方便 node:test 直接单测；discovery.js 负责 IO 与定时扫描。
 */

// 常见非 HTTP 服务端口：本机监听端口扫描时直接跳过
const NON_HTTP_PORTS = new Set([
  22, 25, 53, 110, 143, 465, 587, 993, 995, 2181, 3306, 5432, 6379, 9092, 11211, 27017,
]);

// ss -p 输出里明显不是网站的进程（面板入口、数据库、系统服务），有进程信息时直接跳过
const NON_HTTP_PROCS =
  /"(BT-Panel|mysqld|mariadbd|redis-server|postgres|mongod|sshd|containerd|sendmail-mta|mta-sts-daemon)"/i;

/**
 * 解析 `ss -ltnp` 输出，返回本机监听端口（升序去重）
 * 示例行：LISTEN 0 511 0.0.0.0:80 0.0.0.0:* users:(("nginx",pid=1,fd=6))
 */
function parseSsPorts(text) {
  const ports = new Set();
  for (const line of String(text || '').split(/\r?\n/)) {
    const t = line.trim();
    if (!/^LISTEN\b/.test(t)) continue;
    if (NON_HTTP_PROCS.test(t)) continue;
    const cols = t.split(/\s+/);
    const local = cols[3] || '';
    const idx = local.lastIndexOf(':');
    if (idx < 0) continue;
    const port = Number(local.slice(idx + 1));
    if (!Number.isInteger(port) || port < 1 || port > 65535) continue;
    if (NON_HTTP_PORTS.has(port)) continue;
    ports.add(port);
  }
  return [...ports].sort((a, b) => a - b);
}

/**
 * 候选合并（纯函数）
 * - nginx 反代域名 / 静态站优先；
 * - 反代指向的 loopback 上游端口，不再重复生成端口探测候选；
 * - 反代指向自己（后台端口）的跳过；
 * - 端口探测结果只保留未被反代覆盖的端口。
 */
function buildCandidates({ proxies = [], portCandidates = [], selfPorts = null, hostPort = 0 } = {}) {
  const skip = new Set();
  if (selfPorts && typeof selfPorts.has === 'function') {
    for (const p of selfPorts) skip.add(p);
  } else if (Array.isArray(selfPorts)) {
    for (const p of selfPorts) skip.add(p);
  }
  if (hostPort) skip.add(hostPort);

  const proxyCandidates = [];
  const coveredPorts = new Set();
  for (const p of proxies) {
    if (!p || !p.url) continue;
    if (p.port && skip.has(p.port)) continue; // 反代指向后台自己，不收录
    if (p.port) coveredPorts.add(p.port);
    proxyCandidates.push({
      url: p.url,
      port: p.port || null,
      name: p.name || p.host || '',
      origin: p.static ? 'nginx-static' : 'nginx',
      detail: p.file || '',
    });
  }

  const portOnlyCandidates = (portCandidates || []).filter((c) => !coveredPorts.has(c.port));
  return [...proxyCandidates, ...portOnlyCandidates];
}

function normalizeUrl(raw) {
  try {
    const u = new URL(raw);
    u.hash = '';
    return u.toString();
  } catch {
    return null;
  }
}

module.exports = { parseSsPorts, buildCandidates, normalizeUrl, NON_HTTP_PORTS };
