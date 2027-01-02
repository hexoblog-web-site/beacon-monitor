'use strict';

/**
 * nginx 站点识别（裸机版）
 *
 * 读取本机 nginx 配置目录（宝塔 / 1Panel / 系统 nginx 自动探测，也可用 NGINX_HOST_DIR 指定），解析：
 *  - 反代站：有 server_name 且 proxy_pass 到 127.0.0.1 / localhost / [::1] :端口 的 server 块；
 *  - 静态站：有 server_name 且有 root / alias 的 server 块（纯 301 跳转块不收录）。
 *
 * 配置目录不存在时返回空数组，不影响其他探测方式。
 */

const fs = require('fs');
const path = require('path');

const DEFAULT_DIRS = [
  '/www/server/panel/vhost/nginx', // 宝塔
  '/www/server/nginx/conf/vhost', // 宝塔旧版布局
  '/www/nginx/conf/vhost',
  '/etc/nginx/sites-enabled', // Debian / Ubuntu
  '/etc/nginx/conf.d', // CentOS / Ubuntu / 通用
  '/usr/local/nginx/conf/vhost',
  '/opt/1panel/apps/openresty/openresty/conf/conf.d', // 1Panel OpenResty
  '/usr/local/openresty/nginx/conf/conf.d',
];

const MAX_FILES = 400;
const MAX_FILE_SIZE = 512 * 1024;
const MAX_DEPTH = 3;
const SKIP_DIRS = /^(ssl|cert|certs|keys?|acme|\.)/i;
const SKIP_FILE = /\.(bak|old|orig|swp|tmp)(\.|$)|\.(pem|crt|key|log|tar|gz|zip)$/i;

function envRoot() {
  return String(process.env.NGINX_HOST_DIR || '').trim();
}

function isDir(p) {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

/** 本次扫描要读取的 nginx 配置目录：NGINX_HOST_DIR 显式指定优先，否则自动探测本机存在的目录 */
function roots() {
  const configured = envRoot();
  if (configured) return [configured];
  return DEFAULT_DIRS.filter(isDir);
}

const ROOT = envRoot() || DEFAULT_DIRS[0];

function stripComments(text) {
  return text.replace(/#[^\n]*/g, '');
}

/** server 块里所有 server_name（小写） */
function serverNames(block) {
  const m = block.match(/\bserver_name\s+([^;]+);/);
  if (!m) return [];
  return m[1]
    .trim()
    .split(/\s+/)
    .map((s) => s.replace(/^["']|["']$/g, '').toLowerCase())
    .filter(Boolean);
}

/** server 块直属的 root / alias（忽略 location / if 等子块里的） */
function serverLevelRoot(block) {
  let depth = 0;
  let flat = '';
  for (let i = 0; i < block.length; i++) {
    const ch = block[i];
    if (ch === '{') depth += 1;
    else if (ch === '}') depth = Math.max(0, depth - 1);
    else if (depth === 0) flat += ch;
  }
  const m = flat.match(/\b(?:root|alias)\s+([^;]+);/);
  return m ? m[1].trim() : null;
}

function normalizeRootDir(raw) {
  let s = String(raw || '')
    .trim()
    .replace(/^["']|["']$/g, '');
  if (!s || /[$*]/.test(s) || !/^(\/|[A-Za-z]:[\\/])/.test(s)) return null;
  s = s.replace(/\/+$/, '') || '/';
  try {
    return fs.statSync(s).isDirectory() ? s : null;
  } catch {
    return null;
  }
}

function hostVariants(host) {
  const h = String(host || '')
    .trim()
    .toLowerCase()
    .replace(/\.$/, '');
  if (!h) return [];
  const set = new Set([h]);
  if (h.startsWith('www.')) set.add(h.slice(4));
  else set.add(`www.${h}`);
  return [...set];
}

/**
 * 从本机 nginx 静态站配置里找出某域名对应的 root 目录（已存在才返回）。
 * 用于同机部署时自动写入站点根目录文件（如 IndexNow 校验文件）；反代站不参与。
 */
function siteRoot(host) {
  const wanted = new Set(hostVariants(host));
  if (!wanted.size) return null;
  const files = [];
  for (const root of roots()) collectFiles(root, 0, files);
  for (const f of files) {
    const clean = stripComments(f.text);
    if (!/\b(?:root|alias)\s+/.test(clean) || !/server_name\s+/.test(clean)) continue;
    for (const block of serverBlocks(clean)) {
      if (!/\b(?:root|alias)\s+/.test(block) || /\bproxy_pass\b/.test(block)) continue;
      const names = serverNames(block).map((n) => n.replace(/^\*\./, ''));
      if (!names.some((n) => wanted.has(n))) continue;
      const dir = normalizeRootDir(serverLevelRoot(block) || '');
      if (dir) return dir;
    }
  }
  return null;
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

/** 80 → 443 之类的纯跳转块：不当作站点候选 */
function isRedirectBlock(block) {
  if (/\bproxy_pass\b/.test(block)) return false;
  if (/\btry_files\b/.test(block) || /\bindex\s+[^;]+;/.test(block)) return false;
  return /\breturn\s+30[128]\b/.test(block) || /\brewrite\s+[^;]*\b(permanent|redirect)\b/.test(block);
}

function hasStaticContent(block) {
  if (/\bproxy_pass\b/.test(block)) return false;
  if (isRedirectBlock(block)) return false;
  return /\b(?:root|alias)\s+[^;]+;/.test(block);
}

/** 解析一份配置文本，返回 [{ url, host, port, file, static }] */
function parse(text, file = '') {
  const clean = stripComments(String(text || ''));
  const out = [];
  for (const block of serverBlocks(clean)) {
    const host = firstServerName(block);
    if (!host) continue;
    const { scheme, port: listenPort } = listenInfo(block);
    const suffix = listenPort && listenPort !== 80 && listenPort !== 443 ? `:${listenPort}` : '';
    const url = `${scheme}://${host}${suffix}/`;
    if (/\bproxy_pass\b/.test(block)) {
      const port = loopbackUpstreamPort(block);
      if (!port) continue; // 反代到非本机上游的站点不做候选
      out.push({ url, host, port, file, static: false });
      continue;
    }
    if (!hasStaticContent(block)) continue;
    out.push({ url, host, port: null, file, static: true });
  }
  return out;
}

/** 扫描本机 nginx 配置目录，返回去重后的站点候选 */
function scan() {
  const files = [];
  for (const root of roots()) collectFiles(root, 0, files);
  if (!files.length) return [];

  const raw = [];
  const seenUrl = new Set();
  for (const f of files) {
    for (const item of parse(f.text, f.file)) {
      if (seenUrl.has(item.url)) continue;
      seenUrl.add(item.url);
      raw.push(item);
    }
  }

  // 同域名同时有 http / https 时只留 https；同域名只保留一个候选（先出现的优先）
  const httpsHosts = new Set(raw.filter((e) => e.url.startsWith('https://')).map((e) => e.host));
  const takenHost = new Set();
  const out = [];
  for (const e of raw) {
    if (e.url.startsWith('http://') && httpsHosts.has(e.host)) continue;
    if (takenHost.has(e.host)) continue;
    takenHost.add(e.host);
    out.push(e);
  }
  return out;
}

module.exports = { scan, parse, roots, ROOT, siteRoot };
