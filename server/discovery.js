'use strict';

/**
 * 自动发现：零配置收录服务器上已经在跑的服务
 *
 * 三条探测路径（互为补充）：
 *  1) 反代域名：读宿主机 nginx 配置里「公网域名 → 127.0.0.1:端口」的映射
 *     （只绑 127.0.0.1 的服务如 twikoo，容器里访问不到宿主 loopback，只能走公网域名）
 *  2) Docker socket（只读）→ 读取运行中的容器及其映射到宿主机的端口；
 *     容器 label 可覆盖：beacon.name / beacon.group / beacon.url / beacon.ignore
 *  3) 宿主网关常见 Web 端口 TCP 探测 → 覆盖非 Docker 安装的服务（Nginx、Hexo、Node 等）
 *
 * 探测到能正常返回 HTML/JSON 的地址后自动建监控项，分组为「自动发现」；
 * 用户手动删除的地址会进入忽略名单，不会被反复收录。
 *
 * 除了定时扫描，还订阅 Docker /events：容器一启动就触发一次扫描（带延迟重试），
 * 列表在 discoveryPlan / buildCandidates 纯函数里，方便单测。
 */

const http = require('http');
const https = require('https');
const net = require('net');

const db = require('./db');
const reverseProxy = require('./reverse-proxy');
const { dockerPlan, buildCandidates, normalizeUrl } = require('./discovery-plan');

const SOCK = process.env.DOCKER_SOCK || '/var/run/docker.sock';
const GATEWAY = process.env.HOST_GATEWAY || 'host.docker.internal';
const GROUP = process.env.DISCOVER_GROUP || '自动发现';
// HOST_PORT 是映射到宿主机的端口（跳过自己的反代/端口时用）
const HOST_PORT = Number(process.env.HOST_PORT) || 0;
const MAX_PER_RUN = Number(process.env.DISCOVER_MAX) || 50;

const DEFAULT_PORTS = [
  80, 443, 3000, 4000, 4321, 5000, 5173, 7860, 8000, 8008, 8080, 8081, 8088, 8090, 8443, 8888, 9000, 9090,
  2368, 5001, 8501, 10086,
];

const PORTS = (process.env.DISCOVER_PORTS || '')
  .split(',')
  .map((p) => Number(p.trim()))
  .filter((p) => Number.isInteger(p) && p > 0 && p < 65536);
const PROBE_PORTS = PORTS.length ? PORTS : DEFAULT_PORTS;

const UA = 'Mozilla/5.0 (compatible; BeaconMonitor/1.0; AutoDiscovery)';

let lastRun = null;
let running = false;

function dockerGet(pathname, timeout = 4000) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { socketPath: SOCK, path: pathname, method: 'GET', timeout, headers: { Host: 'docker', Accept: 'application/json' } },
      (res) => {
        if (res.statusCode !== 200) {
          res.resume();
          return reject(new Error(`Docker API ${res.statusCode}`));
        }
        let data = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          data += chunk;
          if (data.length > 4 * 1024 * 1024) req.destroy(new Error('Docker API 响应过大'));
        });
        res.on('end', () => {
          try {
            resolve(JSON.parse(data));
          } catch (err) {
            reject(err);
          }
        });
      }
    );
    req.on('timeout', () => req.destroy(new Error('Docker API 超时')));
    req.on('error', reject);
    req.end();
  });
}

async function fromDocker() {
  let containers;
  try {
    containers = await dockerGet('/containers/json');
  } catch (err) {
    const reason = err.message || String(err);
    if (/EACCES/.test(reason)) {
      console.warn('[discover] 无法访问 Docker socket（权限不足）：请确认容器以 root 运行或用户有 docker.sock 读权限');
    } else if (!/ENOENT|ECONNREFUSED/.test(reason)) {
      console.warn('[discover] 读取 Docker 信息失败:', reason);
    }
    return { candidates: [], infoByPort: new Map(), ignoredPorts: new Set(), overridePorts: new Set(), labeled: 0, ok: false, reason };
  }
  if (!Array.isArray(containers)) {
    return {
      candidates: [],
      infoByPort: new Map(),
      ignoredPorts: new Set(),
      overridePorts: new Set(),
      labeled: 0,
      ok: false,
      reason: 'Docker 返回格式异常',
    };
  }
  return { ...dockerPlan(containers, { hostPort: HOST_PORT }), ok: true, total: containers.length };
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

async function fromPorts() {
  // 只跳过自己发布到宿主机的端口；容器内端口和宿主端口可能相同，不能混用
  const ports = PROBE_PORTS.filter((p) => p !== HOST_PORT);
  const candidates = [];
  const batch = 8;
  for (let i = 0; i < ports.length; i += batch) {
    const slice = ports.slice(i, i + batch);
    const results = await Promise.all(slice.map((p) => tcpOpen(GATEWAY, p)));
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
 * 原生模块探测（不用 fetch）：https 端口上的证书 CN 不可能是 host.docker.internal，
 * fetch 会校验证书导致 443/8443 的握手必然失败、端口永远发现不了，这里放行证书不匹配。
 * 跟随最多 3 次重定向，响应体只取前 30KB 用于提取标题。
 */
/**
 * 是否允许忽略证书校验的目标：仅限本机/内网地址（host.docker.internal、IP、localhost 等）。
 * 公网域名仍严格校验证书——否则坏证书站点会被收录成监控项，随后在常规探测里持续报 DOWN 误告警。
 */
function isLocalishHost(u) {
  const h = String(u.hostname || '').replace(/^\[|\]$/g, '');
  return h === GATEWAY || h === 'localhost' || h.endsWith('.local') || h.endsWith('.internal') || net.isIP(h) !== 0;
}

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

    const docker = await fromDocker();
    const portCandidates = await fromPorts();
    const proxies = reverseProxy.scan();

    const all = buildCandidates({ docker, proxies, portCandidates, hostPort: HOST_PORT });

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

      // 显式 label 名称优先级最高，其次页面标题，其次容器名/域名
      const name = (item.labelName || probe.title || item.name || url).slice(0, 60);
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
        console.log(`[discover] 新增监控 ${name} → ${url}（${item.origin}${item.group ? '，分组 ' + item.group : ''}）`);
      }
    }

    lastRun = {
      at: Date.now(),
      trigger: triggerKind,
      docker: docker.ok,
      dockerReason: docker.ok ? '' : docker.reason || '',
      labeled: docker.labeled || 0,
      nginx: all.filter((c) => c.origin === 'nginx').length,
      found: all.length,
      probed,
      created: created.length,
    };
    if (created.length) {
      console.log(`[discover] 本轮新增 ${created.length} 个项目（候选 ${all.length}，反代域名 ${lastRun.nginx}）`);
    }
    return { ...lastRun, created };
  } catch (err) {
    console.warn('[discover] 扫描失败:', err.message);
    return { error: err.message, created: [] };
  } finally {
    running = false;
  }
}

// ---------- Docker /events 监听：容器启动即时触发扫描 ----------

const EVENT_SCAN_DELAYS = [4000, 24000]; // 启动后先等 4s 去抖，再补一次 24s 捕捉慢启动服务
let timer = null;
let eventsActive = false;
let eventsConnected = false;
let eventsWarned = false;
let eventBackoff = 5000;
let eventReconnectTimer = null;
let eventDebounceTimer = null;
const eventScanTimers = new Set();

function scheduleEventScan(delay) {
  const t = setTimeout(() => {
    eventScanTimers.delete(t);
    if (!eventsActive) return;
    run({ trigger: 'docker-event' })
      .then((res) => {
        if (res && res.busy) scheduleEventScan(8000); // 上一轮还没扫完，稍后补扫
      })
      .catch(() => {});
  }, delay);
  t.unref?.();
  eventScanTimers.add(t);
}

function onContainerStart(name) {
  if (!eventsActive) return;
  // 多个容器同时启动时合并成一次扫描
  if (eventDebounceTimer) clearTimeout(eventDebounceTimer);
  eventDebounceTimer = setTimeout(() => {
    eventDebounceTimer = null;
    console.log(`[discover] 检测到容器启动${name ? `（${name}）` : ''}，稍后自动扫描`);
    scheduleEventScan(0);
    scheduleEventScan(EVENT_SCAN_DELAYS[1]);
  }, EVENT_SCAN_DELAYS[0]);
  eventDebounceTimer.unref?.();
}

function scheduleEventReconnect(reason) {
  if (!eventsActive || eventReconnectTimer) return;
  const wait = eventBackoff;
  eventBackoff = Math.min(60000, eventBackoff * 2);
  if (!eventsWarned) {
    eventsWarned = true;
    console.warn(`[discover] Docker 事件流不可用（${reason}），${Math.round(wait / 1000)}s 后重试（仍会定时扫描）`);
  }
  eventReconnectTimer = setTimeout(() => {
    eventReconnectTimer = null;
    connectEvents();
  }, wait);
  eventReconnectTimer.unref?.();
}

function connectEvents() {
  if (!eventsActive) return;
  const filters = encodeURIComponent(JSON.stringify({ type: ['container'], event: ['start', 'restart', 'unpause'] }));
  let settled = false;
  const done = (reason) => {
    if (settled) return;
    settled = true;
    eventsConnected = false;
    if (eventsActive) scheduleEventReconnect(reason || '连接关闭');
  };

  let req;
  try {
    req = http.request(
      { socketPath: SOCK, path: `/events?filters=${filters}`, method: 'GET', headers: { Host: 'docker', Accept: 'application/json' } },
      (res) => {
        if (res.statusCode !== 200) {
          res.resume();
          return done(`Docker API ${res.statusCode}`);
        }
        eventsConnected = true;
        eventBackoff = 5000;
        eventsWarned = false;
        console.log('[discover] 已连接 Docker 事件流，容器启动时自动触发扫描');
        res.setEncoding('utf8');
        let buf = '';
        res.on('data', (chunk) => {
          buf += chunk;
          if (buf.length > 1024 * 1024) buf = buf.slice(-65536);
          let idx;
          while ((idx = buf.indexOf('\n')) >= 0) {
            const line = buf.slice(0, idx).trim();
            buf = buf.slice(idx + 1);
            if (!line) continue;
            try {
              const evt = JSON.parse(line);
              if (evt.Type !== 'container') continue;
              const action = String(evt.Action || '');
              if (action === 'start' || action === 'restart' || action === 'unpause') {
                const name = evt.Actor?.Attributes?.name || '';
                onContainerStart(name);
              }
            } catch {
              /* 忽略解析不了的事件行 */
            }
          }
        });
        res.on('end', () => done('事件流结束'));
        res.on('close', () => done('事件流关闭'));
        res.on('error', (err) => done(err.message));
      }
    );
  } catch (err) {
    return done(err.message);
  }
  req.on('error', (err) => done(err.message));
  req.end();
}

function startEvents() {
  if (eventsActive) return;
  if (process.env.DISCOVER_EVENTS === '0') {
    console.log('[discover] Docker 事件触发已关闭（DISCOVER_EVENTS=0），仅定时扫描');
    return;
  }
  eventsActive = true;
  eventBackoff = 5000;
  eventsWarned = false;
  connectEvents();
}

function start() {
  if (process.env.AUTO_DISCOVER === '0') {
    console.log('[discover] 自动发现已关闭（AUTO_DISCOVER=0）');
    return;
  }
  const intervalMin = Math.max(1, Number(process.env.DISCOVER_INTERVAL_MIN) || 10);
  setTimeout(() => run(), 6000).unref?.();
  timer = setInterval(() => run(), intervalMin * 60 * 1000);
  timer.unref?.();
  startEvents();
  console.log(`[discover] 已启动，每 ${intervalMin} 分钟扫描一次（网关 ${GATEWAY}）`);
}

function status() {
  return {
    enabled: process.env.AUTO_DISCOVER !== '0',
    gateway: GATEWAY,
    group: GROUP,
    intervalMin: Math.max(1, Number(process.env.DISCOVER_INTERVAL_MIN) || 10),
    dockerSocket: SOCK,
    eventsEnabled: process.env.DISCOVER_EVENTS !== '0',
    eventsConnected,
    lastRun,
  };
}

module.exports = { start, run, status };
