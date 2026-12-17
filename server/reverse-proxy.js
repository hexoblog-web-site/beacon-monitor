'use strict';

/**
 * 反代域名识别
 *
 * 只发布在宿主机 127.0.0.1 上的服务（宝塔/1Panel 默认、twikoo 等），
 * 容器里通过 host.docker.internal 访问不到（loopback 不对容器开放），
 * 但这类服务通常在宿主机 nginx 配了「公网域名 → 127.0.0.1:端口」的反代。
 * 扫描这份配置，就能拿到真正可访问、也更值得监控的公网地址。
 *
 * 配置目录由 compose 只读挂载到容器内（NGINX_HOST_DIR，默认 /host/nginx），
 * 目录不存在时直接返回空数组，不影响其他探测方式。
 */

const fs = require('fs');
const path = require('path');

const ROOT = process.env.NGINX_HOST_DIR || '/host/nginx';
const MAX_FILES = 400;
const MAX_FILE_SIZE = 512 * 1024;
const MAX_DEPTH = 3;
const SKIP_DIRS = /^(ssl|cert|certs|keys?|acme|\.)/i;
const SKIP_FILE = /\.(bak|old|orig|swp|tmp)(\.|$)|\.(pem|crt|key|log|tar|gz|zip)$/i;

function stripComments(text) {
  return text.replace(/#[^\n]*/g, '');
}

function collectFiles(dir, depth, out) {
  if (depth > MAX_DEPTH || out.length >= MAX_FILES) return;
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const ent of entries) {
    if (out.length >= MAX_FILES) return;
    const full = path.join(dir, ent.name);
    let st;
    try {
      st = fs.statSync(full); // 跟随 sites-enabled 之类的软链
    } catch {
      continue;
    }
    if (st.isDirectory()) {
      if (!SKIP_DIRS.test(ent.name)) collectFiles(full, depth + 1, out);
      continue;
    }
    if (!st.isFile() || st.size === 0 || st.size > MAX_FILE_SIZE) continue;
    if (SKIP_FILE.test(ent.name)) continue;
    try {
      out.push({ file: full, text: fs.readFileSync(full, 'utf8') });
    } catch {
      /* 忽略读不了的文件 */
    }
  }
}

/** 取出配置文本里所有 server { ... } 块（大括号配对，避免被 location 干扰） */
function serverBlocks(text) {
  const blocks = [];
  const re = /(^|[^A-Za-z0-9_])server\s*\{/g;
  let m;
  while ((m = re.exec(text))) {
    const open = text.indexOf('{', m.index);
    if (open < 0) break;
    let depth = 0;
    let end = -1;
    for (let i = open; i < text.length; i++) {
      if (text[i] === '{') depth += 1;
      else if (text[i] === '}') {
        depth -= 1;
        if (depth === 0) {
          end = i;
          break;
        }
      }
    }
    if (end < 0) break;
    blocks.push(text.slice(open + 1, end));
    re.lastIndex = end + 1;
  }
  return blocks;
}

function firstServerName(block) {
  const m = block.match(/\bserver_name\s+([^;]+);/);
  if (!m) return null;
  for (const raw of m[1].trim().split(/\s+/)) {
    const name = raw.replace(/^["']|["']$/g, '').toLowerCase();
    if (!name || name === '_' || name.startsWith('~') || name.includes('*') || name.includes('$')) continue;
    if (!/^[a-z0-9.-]+$/.test(name) || !name.includes('.')) continue; // 只认带点的域名
    return name;
  }
  return null;
}

function listenInfo(block) {
  const listens = [...block.matchAll(/\blisten\s+([^;]+);/g)].map((m) => m[1].trim());
  let https = /\bssl_certificate\b/.test(block);
  let port = 0;
  for (const l of listens) {
    if (/\bssl\b/.test(l)) https = true;
    const pm = l.match(/(?:^|:)(\d+)(?:\s|$)/);
    if (!pm) continue;
    const p = Number(pm[1]);
    if (p === 443) https = true;
    else if (p !== 80 && !port) port = p;
  }
  return { scheme: https ? 'https' : 'http', port };
}

function loopbackUpstreamPort(block) {
  const re = /\bproxy_pass\s+([^;]+);/g;
  let m;
  while ((m = re.exec(block))) {
    const val = m[1].trim();
    const u = val.match(/^https?:\/\/(127\.0\.0\.1|localhost|\[::1\]|0\.0\.0\.0):(\d+)(?:[/?]|$)/i);
    if (!u) continue;
    const port = Number(u[2]);
    if (port > 0 && port !== 80 && port !== 443) return port;
  }
  return null;
}

/** 解析一份配置文本，返回 [{ url, host, port, file }] */
function parse(text, file = '') {
  const clean = stripComments(String(text || ''));
  if (!/proxy_pass/.test(clean)) return [];
  const out = [];
  for (const block of serverBlocks(clean)) {
    const host = firstServerName(block);
    if (!host) continue;
    const port = loopbackUpstreamPort(block);
    if (!port) continue;
    const { scheme, port: listenPort } = listenInfo(block);
    const suffix = listenPort && listenPort !== 80 && listenPort !== 443 ? `:${listenPort}` : '';
    out.push({ url: `${scheme}://${host}${suffix}/`, host, port, file });
  }
  return out;
}

/** 扫描挂载进来的 nginx 配置目录，返回去重后的反代映射 */
function scan() {
  try {
    if (!fs.statSync(ROOT).isDirectory()) return [];
  } catch {
    return [];
  }
  const files = [];
  collectFiles(ROOT, 0, files);

  const raw = [];
  const seen = new Set();
  for (const f of files) {
    for (const item of parse(f.text, f.file)) {
      if (seen.has(item.url)) continue;
      seen.add(item.url);
      raw.push(item);
    }
  }
  // 同一域名同时有 http / https 时只留 https
  return raw.filter(
    (e) => e.url.startsWith('https://') || !raw.some((x) => x.host === e.host && x.url.startsWith('https://'))
  );
}

module.exports = { scan, parse, ROOT };
