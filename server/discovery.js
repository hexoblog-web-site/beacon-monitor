'use strict';

/**
 * 自动发现（裸机版，不依赖 Docker）
 *
 * 两条探测路径，互为补充：
 *  1) nginx 站点：读取本机 nginx 配置（宝塔 / 1Panel / 系统目录自动探测）
 *     - 反代站：公网域名 → 127.0.0.1:端口 的上游
 *     - 静态站：带 root/alias 的 server_name 域名（纯 301 跳转块不收录）
 *  2) 本机监听端口：ss -ltn 列出所有监听端口，HTTP 探测确认（返回 2xx/3xx 才收录）
 *
 * 探测到能正常返回 HTML/JSON 的地址后自动建监控项，分组为「自动发现」；
 * 用户手动删除的地址会进入忽略名单，不会被反复收录。
 */

const http = require('http');
const https = require('https');
const net = require('net');
const { execFileSync } = require('child_process');

const db = require('./db');
const reverseProxy = require('./reverse-proxy');
const { parseSsPorts, buildCandidates, normalizeUrl, NON_HTTP_PORTS } = require('./discovery-plan');

const GATEWAY = process.env.HOST_GATEWAY || '127.0.0.1';
const GROUP = process.env.DISCOVER_GROUP || '自动发现';
const MAX_PER_RUN = Number(process.env.DISCOVER_MAX) || 50;

// 自己的监听端口：PORT 是裸机端口，HOST_PORT 兼容容器时代的映射端口写法
function selfPorts() {
  const out = new Set();
  for (const v of [process.env.PORT, process.env.HOST_PORT]) {
    const n = Number(v);
    if (Number.isInteger(n) && n > 0) out.add(n);
  }
  return out;
}
const SELF_PORTS = selfPorts();

// ss 不可用时的兜底常见 Web 端口
const DEFAULT_PORTS = [
  80, 443, 3000, 4000, 4321, 5000, 5173, 7860, 8000, 8008, 8080, 8081, 8088, 8090, 8443, 8888, 9000, 9090,
  2368, 5001, 8501, 10086,
];

// 显式指定后只探这些端口
const PORTS = (process.env.DISCOVER_PORTS || '')
  .split(',')
  .map((p) => Number(p.trim()))
  .filter((p) => Number.isInteger(p) && p > 0 && p < 65536);

const UA = 'Mozilla/5.0 (compatible; BeaconMonitor/1.0; AutoDiscovery)';

let lastRun = null;
let running = false;

// ---------- 本机监听端口 ----------

function ssPorts() {
  try {
    const out = execFileSync('ss', ['-ltnp'], {
      timeout: 4000,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      windowsHide: true,
    });
    return parseSsPorts(out);
  } catch {
    return null;
  }
}

// ---------- 端口探测 ----------

function tcpOpen(host, port, timeout = 800) {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port, timeout });
    let done = false;
    const finish = (value) => {
      if (done) return;
      done = true;
      socket.destroy();
      resolve(value);
    };
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false));
    socket.once('error', () => finish(false));
  });
}

async function tcpAny(port) {
  if (await tcpOpen(GATEWAY, port)) return true;
  if (GATEWAY === '127.0.0.1') return tcpOpen('::1', port);
  return false;
}

async function fromPorts({ skipWeb = false } = {}) {
  let ports;
  if (PORTS.length) {
    ports = PORTS;
  } else {
    const ss = ssPorts();
    ports = ss && ss.length ? ss : DEFAULT_PORTS;
  }
  const list = ports.filter(
    (p) => !SELF_PORTS.has(p) && !NON_HTTP_PORTS.has(p) && !(skipWeb && (p === 80 || p === 443))
  );
  const candidates = [];
  const batch = 8;
  for (let i = 0; i < list.length; i += batch) {
    const slice = list.slice(i, i + batch);
    const results = await Promise.all(slice.map((p) => tcpAny(p)));
    results.forEach((open, idx) => {
      if (!open) return;
      const port = slice[idx];
      const scheme = port === 443 || port === 8443 ? 'https' : 'http';
      candidates.push({ url: `${scheme}://${GATEWAY}:${port}/`, port, name: `端口 ${port}`, origin: 'port', detail: '' });
    });
  }
  return candidates;
}

// ---------- HTTP 探测 ----------

function decodeEntities(str) {
  return String(str)
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * 是否允许忽略证书校验的目标：仅限本机/内网地址（127.0.0.1、IP、localhost 等）。
 * 公网域名仍严格校验证书——否则坏证书站点会被收录成监控项，随后在常规探测里持续报 DOWN 误告警。
 */
function isLocalishHost(u) {
  const h = String(u.hostname || '').replace(/^\[|\]$/g, '');
  return h === GATEWAY || h === 'localhost' || h.endsWith('.local') || h.endsWith('.internal') || net.isIP(h) !== 0;
}

/**
 * 原生模块探测（不用 fetch）：本机端口上的 https 证书 CN 不等于 IP/localhost，
 * fetch 会校验证书导致 https 端口握手失败，这里对本机/内网地址放行。
 * 跟随最多 3 次重定向，响应体只取前 30KB 用于提取标题。
 */
function rawProbe(targetUrl, timeout, depth = 0) {
  return new Promise((resolve) => {
    let u;
    try {
      u = new URL(targetUrl);
    } catch {
      return resolve(null);
    }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return resolve(null);
    const mod = u.protocol === 'https:' ? https : http;
    const req = mod.request(
      {
        hostname: u.hostname,
        port: u.port || (u.protocol === 'https:' ? 443 : 80),
        path: (u.pathname || '/') + (u.search || ''),
        method: 'GET',
        timeout,
        rejectUnauthorized: !isLocalishHost(u), // 本机/内网地址放行自签，公网域名仍严格校验
        headers: { 'user-agent': UA, accept: 'text/html,application/json;q=0.9,*/*;q=0.8' },
      },
      (res) => {
        if (
          res.statusCode >= 300 &&
          res.statusCode < 400 &&
          res.headers.location &&
          depth < 3
        ) {
          res.resume();
          let next;
          try {
            next = new URL(res.headers.location, u).toString();
          } catch {
            return resolve(null);
          }
          return resolve(rawProbe(next, timeout, depth + 1));
        }
        const contentType = res.headers['content-type'] || '';
        if (!/text\/html|text\/plain|application\/xhtml/i.test(contentType)) {
          res.resume();
          return resolve({ status: res.statusCode, title: '', contentType });
        }
        let data = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          data += chunk;
          if (data.length > 30000) req.destroy();
        });
        res.on('end', () => {
          const match = data.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
          resolve({
            status: res.statusCode,
            title: match ? decodeEntities(match[1]).slice(0, 40) : '',
            contentType,
          });
        });
        res.on('error', () => resolve(null));
      }
    );
    req.on('timeout', () => {
      req.destroy();
      resolve(null);
    });
    req.on('error', () => resolve(null));
    req.end();
  });
}

async function probeHttp(url, timeout = 4500) {
  try {
    const out = await rawProbe(url, timeout);
    if (!out || out.status >= 400) return null;
    return out;
  } catch {
    return null;
  }
}

// ---------- 主流程 ----------

async function run({ manual = false, trigger = '' } = {}) {
  const disabled = process.env.AUTO_DISCOVER === '0';
  if (disabled && !manual) return { disabled: true, created: [] };
  if (running) return { busy: true, created: [] };
  running = true;
  const triggerKind = trigger || (manual ? 'manual' : 'timer');

  try {
    const existing = new Set(db.listMonitors(false).map((m) => normalizeUrl(m.url)).filter(Boolean));
    const ignored = db.ignoredUrls();

    const proxies = reverseProxy.scan();
    const portCandidates = await fromPorts({ skipWeb: proxies.length > 0 });
    const all = buildCandidates({ proxies, portCandidates, selfPorts: SELF_PORTS });

    const seen = new Set();
    const created = [];
    let probed = 0;

    for (const item of all) {
      if (created.length >= MAX_PER_RUN) break;
      const url = normalizeUrl(item.url);
      if (!url || seen.has(url) || existing.has(url) || ignored.has(url)) continue;
      seen.add(url);

      // 带端口的地址只保留一个根路径探测，避免同服务多路径
      probed += 1;
      const probe = await probeHttp(url);
      if (!probe) continue;

      // 页面标题优先，其次域名 / 端口名
      const name = (probe.title || item.name || url).slice(0, 60);
      const monitor = db.createAutoMonitor({
        name,
        url,
        group_name: item.group || GROUP,
        interval_sec: 120,
        timeout_ms: 10000,
        slow_ms: 5000,
        expected_status: '200-399',
        sort: 900,
        source: 'auto',
        auto_key: url,
      });
      if (monitor) {
        created.push(monitor);
        console.log(`[discover] 新增监控 ${name} → ${url}（${item.origin}）`);
      }
    }

    lastRun = {
      at: Date.now(),
      trigger: triggerKind,
      nginx: proxies.length,
      ports: portCandidates.length,
      found: all.length,
      probed,
      created: created.length,
    };
    if (created.length) {
      console.log(`[discover] 本轮新增 ${created.length} 个项目（候选 ${all.length}，站点 ${proxies.length}，端口 ${portCandidates.length}）`);
    }
    return { ...lastRun, created };
  } catch (err) {
    console.warn('[discover] 扫描失败:', err.message);
    return { error: err.message, created: [] };
  } finally {
    running = false;
  }
}

// ---------- 定时扫描 ----------

let timer = null;

function start() {
  if (process.env.AUTO_DISCOVER === '0') {
    console.log('[discover] 自动发现已关闭（AUTO_DISCOVER=0）');
    return;
  }
  const intervalMin = Math.max(1, Number(process.env.DISCOVER_INTERVAL_MIN) || 10);
  setTimeout(() => run(), 6000).unref?.();
  timer = setInterval(() => run(), intervalMin * 60 * 1000);
  timer.unref?.();
  const dirs = reverseProxy.roots();
  console.log(
    `[discover] 已启动，每 ${intervalMin} 分钟扫描一次（网关 ${GATEWAY}，nginx 目录 ${
      dirs.length ? dirs.join(' , ') : '未找到'
    }）`
  );
}

function status() {
  return {
    enabled: process.env.AUTO_DISCOVER !== '0',
    gateway: GATEWAY,
    group: GROUP,
    intervalMin: Math.max(1, Number(process.env.DISCOVER_INTERVAL_MIN) || 10),
    nginxDirs: reverseProxy.roots(),
    selfPorts: [...SELF_PORTS],
    lastRun,
  };
}

module.exports = { start, run, status };
