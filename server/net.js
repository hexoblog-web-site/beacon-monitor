'use strict';

/**
 * 外部抓取网络层：SSRF 校验、逐跳重定向校验、总超时预算、响应体积上限、字符集解码。
 * feed 抓取、文章封面抓取、站点信息检测等所有主动请求外部 URL 的逻辑都统一走这里。
 */

const dns = require('node:dns').promises;
const net = require('node:net');

const UA =
  'Mozilla/5.0 (compatible; BeaconMonitor/1.0; +https://github.com/hexoblog-web-site/beacon-monitor)';

const DEFAULT_TIMEOUT_MS = 8000;
const DEFAULT_MAX_BYTES = 8 * 1024 * 1024;
const MAX_REDIRECTS = 4;
// 网页 / feed / JSON 等可解析为文本的内容类型；图片、PDF、音视频等二进制不走文本解析
const TEXT_CONTENT_RE =
  /^(?:text\/|application\/(?:xhtml\+xml|xml|rss\+xml|atom\+xml|json|ld\+json|javascript)\b)/i;

// ---------- SSRF 防护 ----------
// 友链申请者提交的 URL 会被服务端直接 fetch（站点检测 / feed 发现）,
// 必须拒绝指向内网 / 回环 / 链路本地等保留地址的请求，否则可用来探测内网拓扑。
// 自托管内网互检场景可设 ALLOW_PRIVATE_FETCH=1 放开。
// 用函数实时读取，便于测试与运行时开关。
function allowPrivateFetch() {
  return process.env.ALLOW_PRIVATE_FETCH === '1';
}

function privateFetchError(message) {
  const err = new Error(message);
  err.code = 'SSRF_BLOCKED';
  return err;
}

function isPrivateIpv4(ip) {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127) return true; // 未指定 / 内网 / 回环
  if (a === 169 && b === 254) return true; // 链路本地
  if (a === 172 && b >= 16 && b <= 31) return true; // 内网
  if (a === 192 && b === 168) return true; // 内网
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
  if (a === 192 && b === 0 && parts[2] === 0) return true; // 192.0.0.0/24 IETF 保留
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 基准测试
  if (a >= 224) return true; // 组播 / 保留 / 广播
  return false;
}

function isPrivateIp(ip) {
  if (net.isIPv4(ip)) return isPrivateIpv4(ip);
  const low = String(ip).toLowerCase().replace(/^\[|\]$/g, '');
  if (low === '::' || low === '::1') return true; // 未指定 / 回环
  if (/^f[cd]/.test(low)) return true; // fc00::/7 唯一本地
  if (/^fe[89ab]/.test(low)) return true; // fe80::/10 链路本地
  const mapped = low.match(/^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/); // IPv4 映射地址（点分）
  if (mapped) return isPrivateIpv4(mapped[1]);
  const hexMapped = low.match(/^(?:::ffff:|0:0:0:0:0:ffff:)([0-9a-f]{1,4}):([0-9a-f]{1,4})$/); // IPv4 映射地址（十六进制）
  if (hexMapped) {
    const hi = parseInt(hexMapped[1], 16);
    const lo = parseInt(hexMapped[2], 16);
    return isPrivateIpv4(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`);
  }
  return false;
}

/** 请求前校验目标主机：字面 IP 直接判，域名先解析再判所有地址 */
async function assertPublicHost(rawUrl) {
  let u;
  try {
    u = new URL(rawUrl);
  } catch {
    throw privateFetchError('地址不合法');
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') {
    throw privateFetchError('地址不合法');
  }
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(host)) {
    if (isPrivateIp(host)) throw privateFetchError('目标地址指向内网或保留地址，已被拒绝');
    return;
  }
  let addrs = null;
  let timer;
  try {
    addrs = await Promise.race([
      dns.lookup(host, { all: true }),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('DNS_TIMEOUT')), 4000);
        if (typeof timer.unref === 'function') timer.unref();
      }),
    ]);
  } catch {
    addrs = null;
  } finally {
    clearTimeout(timer);
  }
  if (!addrs || !addrs.length) throw privateFetchError('无法解析目标域名');
  if (addrs.some((a) => isPrivateIp(a.address))) {
    throw privateFetchError('目标地址指向内网或保留地址，已被拒绝');
  }
}

// ---------- 响应读取与解码 ----------

function detectCharset(contentType, buf) {
  const ct = String(contentType || '');
  const hit = /charset\s*=\s*["']?\s*([\w-]+)/i.exec(ct);
  if (hit) return hit[1].toLowerCase();
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) return 'utf-8';
  const head = buf.subarray(0, 4096).toString('latin1');
  // 部分 GBK 页面只在 HTML meta 或 XML 声明里写编码
  const meta = /<meta[^>]+charset\s*=\s*["']?\s*([\w-]+)/i.exec(head);
  if (meta) return meta[1].toLowerCase();
  const xml = /<\?xml[^>]+encoding\s*=\s*["']([\w-]+)["']/i.exec(head);
  if (xml) return xml[1].toLowerCase();
  return 'utf-8';
}

function decodeBody(buf, contentType) {
  const charset = detectCharset(contentType, buf);
  try {
    return new TextDecoder(charset, { fatal: false }).decode(buf);
  } catch {
    // 不认识的编码名：退回 UTF-8，避免整个抓取失败
    return new TextDecoder('utf-8', { fatal: false }).decode(buf);
  }
}

/** 流式读取响应体，超过 maxBytes 立即截断并取消，避免大文件耗尽内存 */
async function readBodyLimited(res, maxBytes) {
  if (!res.body) return Buffer.alloc(0);
  const chunks = [];
  let total = 0;
  const reader = res.body.getReader();
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || !value.byteLength) continue;
      const remain = maxBytes - total;
      if (remain <= 0) {
        try {
          await reader.cancel();
        } catch {}
        break;
      }
      if (value.byteLength > remain) {
        chunks.push(Buffer.from(value.subarray(0, remain)));
        total += remain;
        try {
          await reader.cancel();
        } catch {}
        break;
      }
      chunks.push(Buffer.from(value));
      total += value.byteLength;
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {}
  }
  return Buffer.concat(chunks, total);
}

/**
 * 抓取文本资源。
 * @param {string} url
 * @param {number} timeoutMs 整次抓取（含重定向）的总时限
 * @param {{ maxBytes?: number, requireText?: boolean, headers?: Record<string,string>, depth?: number, deadline?: number }} options
 */
async function fetchText(url, timeoutMs = DEFAULT_TIMEOUT_MS, options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const depth = Number(opts.depth) || 0;
  const budget = Number(timeoutMs) > 0 ? Number(timeoutMs) : DEFAULT_TIMEOUT_MS;
  const deadline = Number(opts.deadline) || Date.now() + budget;
  const maxBytes = Math.max(1024, Number(opts.maxBytes) || DEFAULT_MAX_BYTES);

  if (!allowPrivateFetch()) await assertPublicHost(url);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(1, deadline - Date.now()));
  try {
    const res = await fetch(url, {
      headers: {
        'user-agent': UA,
        accept:
          'text/html, application/xhtml+xml, application/xml, application/rss+xml, application/atom+xml, text/plain, */*',
        ...(opts.headers && typeof opts.headers === 'object' ? opts.headers : {}),
      },
      // 手动跟随 30x：每一跳重新过一遍内网地址检查，防止重定向到内网绕过校验
      redirect: 'manual',
      signal: controller.signal,
    });

    if ([301, 302, 303, 307, 308].includes(res.status) && res.headers.get('location')) {
      res.body?.cancel().catch(() => {});
      if (depth >= MAX_REDIRECTS) throw new Error('重定向次数过多');
      let next;
      try {
        next = new URL(res.headers.get('location'), url).toString();
      } catch {
        throw new Error('重定向地址不合法');
      }
      return await fetchText(next, timeoutMs, { ...opts, depth: depth + 1, deadline });
    }
    if (!res.ok) {
      res.body?.cancel().catch(() => {});
      throw new Error(`对方返回 HTTP ${res.status}`);
    }

    const contentType = res.headers.get('content-type') || '';
    if (opts.requireText && contentType && !TEXT_CONTENT_RE.test(contentType.trim())) {
      res.body?.cancel().catch(() => {});
      const err = new Error('返回内容不是网页');
      err.code = 'NOT_HTML';
      throw err;
    }

    const buf = await readBodyLimited(res, maxBytes);
    return decodeBody(buf, contentType);
  } catch (err) {
    if (err && (err.code === 'SSRF_BLOCKED' || err.code === 'NOT_HTML')) throw err;
    if (err && (err.name === 'AbortError' || err.code === 'ABORT_ERR')) {
      throw new Error(`请求超时（${Math.round(budget / 1000)} 秒）`);
    }
    if (err && /fetch failed|ENOTFOUND|ECONNREFUSED|CERT|socket|terminated|other side closed/i.test(err.message || '')) {
      throw new Error('无法连接到对方站点');
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

/** 并发上限控制 */
async function mapLimit(items, limit, worker) {
  const results = [];
  let cursor = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const index = cursor;
      cursor += 1;
      results[index] = await worker(items[index], index);
    }
  });
  await Promise.all(runners);
  return results;
}

module.exports = {
  UA,
  DEFAULT_MAX_BYTES,
  TEXT_CONTENT_RE,
  allowPrivateFetch,
  privateFetchError,
  isPrivateIp,
  assertPublicHost,
  detectCharset,
  decodeBody,
  fetchText,
  mapLimit,
};
