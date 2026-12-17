'use strict';

/**
 * 自动发现的纯逻辑：容器 label 覆盖、Docker 候选、候选优先级/去重。
 * 不依赖数据库与网络，方便 node:test 直接单测；discovery.js 负责 IO 与轮询/事件。
 */

// ---------- 容器 label 覆盖 ----------

function truthy(value) {
  return /^(1|true|yes|on|y)$/i.test(String(value == null ? '' : value).trim());
}

/**
 * 解析容器 label：beacon.name / beacon.group / beacon.url / beacon.ignore
 * 键名不区分大小写；建议只写在需要覆盖的容器上，其余走自动识别。
 */
function parseOverride(labels) {
  const out = { ignore: false, name: '', group: '', url: '' };
  if (!labels || typeof labels !== 'object') return out;
  const map = {};
  for (const [k, v] of Object.entries(labels)) map[String(k).toLowerCase()] = v;

  out.ignore = truthy(map['beacon.ignore']);
  out.name = String(map['beacon.name'] || '').trim().slice(0, 60);
  out.group = String(map['beacon.group'] || '').trim().slice(0, 40);

  const rawUrl = String(map['beacon.url'] || '').trim().slice(0, 500);
  if (rawUrl) {
    try {
      const u = new URL(rawUrl);
      if (/^https?:$/.test(u.protocol)) {
        u.hash = '';
        out.url = u.toString();
      }
    } catch {
      /* 非法 beacon.url 忽略，按自动地址处理 */
    }
  }
  return out;
}

function cleanName(raw) {
  const name = String(raw || '').replace(/^\//, '').trim();
  // 去掉 compose 生成的无意义后缀，例如 blog-web-1
  return name.replace(/[-_](web|app|server)[-_]?\d+$/i, '').replace(/[-_]\d+$/, '') || name;
}

/** 运行中容器 → 候选清单（纯函数，方便单测） */
function dockerPlan(containers, { hostPort = 0, gateway = 'host.docker.internal' } = {}) {
  const candidates = [];
  const infoByPort = new Map();
  const ignoredPorts = new Set();
  const overridePorts = new Set();
  let labeled = 0;

  for (const c of Array.isArray(containers) ? containers : []) {
    const names = Array.isArray(c.Names) ? c.Names : [];
    const isSelf = names.some((n) => /beacon[-_]monitor|lighthouse/i.test(String(n || '')));
    if (isSelf) continue;

    const baseName = cleanName(names[0]);
    const ov = parseOverride(c.Labels);
    if (ov.name || ov.group || ov.url || ov.ignore) labeled += 1;

    // 该容器发布的宿主机端口（去重、只留 tcp）
    const ports = [];
    const seenPort = new Set();
    for (const p of c.Ports || []) {
      if (p.Type !== 'tcp' || !p.PublicPort || seenPort.has(p.PublicPort)) continue;
      seenPort.add(p.PublicPort);
      ports.push(p.PublicPort);
    }

    if (ov.ignore) {
      for (const port of ports) ignoredPorts.add(port);
      continue;
    }

    // 只按宿主机端口判断自己（容器内端口固定 8080，别的容器也可能发布在 8080）
    const usablePorts = ports.filter((port) => !(hostPort && port === hostPort));
    for (const port of usablePorts) {
      const info = { name: ov.name || baseName, labelName: ov.name || '', group: ov.group || '' };
      if (!infoByPort.has(port)) infoByPort.set(port, info);
    }

    // 显式 beacon.url：只收录这个地址，且该容器端口不再自动生成反代/Docker 候选
    if (ov.url) {
      for (const port of ports) overridePorts.add(port);
      candidates.push({
        url: ov.url,
        port: usablePorts[0] || null,
        name: ov.name || baseName,
        labelName: ov.name || '',
        group: ov.group || '',
        origin: 'label',
        detail: c.Image || '',
      });
      continue;
    }

    for (const port of usablePorts) {
      const scheme = port === 443 || port === 8443 ? 'https' : 'http';
      candidates.push({
        url: `${scheme}://${gateway}:${port}/`,
        port,
        ip: (c.Ports || []).find((p) => p.PublicPort === port)?.IP || '',
        name: ov.name || baseName,
        labelName: ov.name || '',
        group: ov.group || '',
        origin: 'docker',
        detail: c.Image || '',
      });
    }
  }

  return { candidates, infoByPort, ignoredPorts, overridePorts, labeled };
}

// ---------- 候选合并（纯函数） ----------

/**
 * 优先级：反代域名 > Docker 映射/显式 beacon.url > 端口探测。
 * - 同端口只保留一条候选，反代域名覆盖 Docker 映射；
 * - 容器 beacon.ignore 的端口连反代候选一起跳过；
 * - 容器 beacon.url 的端口不再自动生成反代候选；
 * - HOST_PORT（后台自己）永远跳过。
 */
function buildCandidates({ docker, proxies = [], portCandidates = [], hostPort = 0 }) {
  const infoByPort = (docker && docker.infoByPort) || new Map();
  const ignoredPorts = (docker && docker.ignoredPorts) || new Set();
  const overridePorts = (docker && docker.overridePorts) || new Set();

  const proxyCandidates = [];
  const proxyPorts = new Set();
  for (const p of proxies) {
    if (hostPort && p.port === hostPort) continue;
    if (ignoredPorts.has(p.port) || overridePorts.has(p.port)) continue;
    proxyPorts.add(p.port);
    const info = infoByPort.get(p.port) || {};
    proxyCandidates.push({
      url: p.url,
      port: p.port,
      name: info.name || p.host,
      labelName: info.labelName || '',
      group: info.group || '',
      origin: 'nginx',
      detail: p.file,
    });
  }

  // Docker 候选：端口已被反代域名覆盖的去掉（只绑 127.0.0.1 的本来就访问不到）；显式 beacon.url 保留
  const dockerCandidates = ((docker && docker.candidates) || []).filter(
    (c) => c.origin === 'label' || !proxyPorts.has(c.port)
  );

  // 端口探测：跳过前两步已覆盖的端口，以及 label 明确忽略/指定了地址的端口
  const coveredPorts = new Set([...proxyPorts, ...ignoredPorts, ...overridePorts]);
  for (const c of dockerCandidates) if (c.port) coveredPorts.add(c.port);
  const portOnlyCandidates = (portCandidates || []).filter((c) => !coveredPorts.has(c.port));

  return [...proxyCandidates, ...dockerCandidates, ...portOnlyCandidates];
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

module.exports = { parseOverride, dockerPlan, buildCandidates, normalizeUrl, cleanName, truthy };
