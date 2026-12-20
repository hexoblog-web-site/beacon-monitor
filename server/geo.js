'use strict';

/**
 * 离线地域解析：ip2region v4 xdb（Apache-2.0，见 LICENSE-ip2region.md）
 *
 * 只查公网 IPv4，不发起任何外部请求；xdb 约 11MB，首次使用时整体读入内存，
 * 之后每次查询只是几次 Buffer 比较，单次微秒级。
 * 文件缺失时全部返回空字符串，不影响流量统计其他功能。
 * 路径可用环境变量 TRAFFIC_GEO_XDB 覆盖。
 */

const fs = require('fs');
const path = require('path');

const XDB_FILE = process.env.TRAFFIC_GEO_XDB || path.join(__dirname, 'geo', 'ip2region_v4.xdb');
const HEADER_LEN = 256;
const VECTOR_ROWS = 256;
const VECTOR_COLS = 256;
const VECTOR_SIZE = 8;
const SEGMENT_SIZE = 14; // 4 起始 IP + 4 结束 IP + 2 数据长度 + 4 数据指针
const RETRY_MS = 60 * 1000;

let loaded = null; // { buf }
let lastFailAt = 0;

function load() {
  if (loaded) return loaded;
  const now = Date.now();
  if (lastFailAt && now - lastFailAt < RETRY_MS) return null;
  try {
    const stat = fs.statSync(XDB_FILE);
    if (!stat.isFile() || stat.size < 100000) {
      lastFailAt = now;
      return null;
    }
    const buf = fs.readFileSync(XDB_FILE);
    // 结构 3.x + IPv4
    const version = buf.readUInt16LE(0);
    const ipVersion = buf.readUInt16LE(16);
    if ((version !== 2 && version !== 3) || (version === 3 && ipVersion !== 4)) {
      lastFailAt = now;
      return null;
    }
    loaded = { buf };
    return loaded;
  } catch {
    lastFailAt = now;
    return null;
  }
}

function parseIpv4(ip) {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(String(ip || '').trim());
  if (!m) return null;
  const out = new Uint8Array(4);
  for (let i = 0; i < 4; i += 1) {
    const n = Number(m[i + 1]);
    if (!Number.isInteger(n) || n < 0 || n > 255 || (m[i + 1].length > 1 && m[i + 1][0] === '0')) return null;
    out[i] = n;
  }
  return out;
}

/** 非公网 IPv4（内网 / 回环 / 保留 / 组播）不查库 */
function isPublicIpv4(octets) {
  const [a, b, c] = octets;
  if (a === 0 || a === 10 || a === 127) return false;
  if (a === 100 && b >= 64 && b <= 127) return false; // CGNAT
  if (a === 169 && b === 254) return false;
  if (a === 172 && b >= 16 && b <= 31) return false;
  if (a === 192 && b === 168) return false;
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return false;
  if (a === 192 && b === 88 && c === 99) return false; // 6to4 中继任播
  if (a === 198 && (b === 18 || b === 19)) return false;
  if (a === 198 && b === 51 && c === 100) return false;
  if (a === 203 && b === 0 && c === 113) return false;
  if (a >= 224) return false;
  return true;
}

/** 比较 ip 与 seg 中存储的 IP（段索引内 IP 为小端序存储） */
function compareIp(octets, buf, offset) {
  for (let i = 0; i < 4; i += 1) {
    const a = octets[i];
    const b = buf[offset + 3 - i];
    if (a > b) return 1;
    if (a < b) return -1;
  }
  return 0;
}

/** 原始查询：返回 xdb 的 region 字符串（国家|省份|城市|ISP|iso）或 '' */
function search(ip) {
  const octets = parseIpv4(ip);
  if (!octets) return '';
  const data = load();
  if (!data) return '';
  const buf = data.buf;

  const idx = (octets[0] * VECTOR_COLS + octets[1]) * VECTOR_SIZE;
  const vec = HEADER_LEN + idx;
  if (vec + 8 > buf.length) return '';
  const sPtr = buf.readUInt32LE(vec);
  const ePtr = buf.readUInt32LE(vec + 4);
  if (!sPtr || !ePtr || sPtr >= buf.length || ePtr > buf.length) return '';

  let lo = 0;
  let hi = Math.floor((ePtr - sPtr) / SEGMENT_SIZE);
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const p = sPtr + mid * SEGMENT_SIZE;
    if (p + SEGMENT_SIZE > buf.length) break;
    if (compareIp(octets, buf, p) < 0) hi = mid - 1;
    else if (compareIp(octets, buf, p + 4) > 0) lo = mid + 1;
    else {
      const len = buf.readUInt16LE(p + 8);
      const ptr = buf.readUInt32LE(p + 10);
      if (!len || ptr + len > buf.length) return '';
      return buf.toString('utf8', ptr, ptr + len);
    }
  }
  return '';
}

const REGION_SUFFIXES = ['维吾尔自治区', '壮族自治区', '回族自治区', '特别行政区', '自治区', '省', '市'];

function stripSuffix(s) {
  let out = String(s || '').trim();
  for (const suf of REGION_SUFFIXES) {
    if (out.length > suf.length && out.endsWith(suf)) {
      out = out.slice(0, -suf.length);
      break;
    }
  }
  return out;
}

/**
 * 把 xdb 的「国家|省份|城市|ISP|iso」格式化成展示用的地域：
 *   中国 → 省·市（去掉「省 / 市」后缀，直辖市不重复）
 *   外国 → 国家名·城市
 */
function formatRegion(region) {
  const p = String(region || '').split('|');
  const country = (p[0] || '').trim();
  const prov = (p[1] || '').trim();
  const city = (p[2] || '').trim();
  if (country === '' || country === '0') return '';
  let out;
  if (country === '中国') {
    const pv = stripSuffix(prov);
    const ct = stripSuffix(city);
    if (pv === '' || pv === '0') out = '中国';
    else if (ct === '' || ct === '0' || ct === pv || ct === '市辖区' || ct === '省直辖县') out = pv;
    else out = `${pv}·${ct}`;
  } else {
    out = country;
    const ct = stripSuffix(city);
    if (ct !== '' && ct !== '0') out += `·${ct}`;
  }
  return Array.from(out).slice(0, 60).join('');
}

/** 对公网 IP 做地域解析；私网 / 非法 / 库缺失返回 '' */
function lookup(ip) {
  const octets = parseIpv4(ip);
  if (!octets || !isPublicIpv4(octets)) return '';
  const raw = search(ip);
  return raw ? formatRegion(raw) : '';
}

function status() {
  try {
    const st = fs.statSync(XDB_FILE);
    return { available: !!load(), file: XDB_FILE, size: st.size, loaded: !!loaded };
  } catch {
    return { available: false, file: XDB_FILE, size: 0, loaded: !!loaded };
  }
}

/** 仅供测试：清空缓存后重新加载 */
function _resetForTest() {
  loaded = null;
  lastFailAt = 0;
}

module.exports = {
  search,
  lookup,
  formatRegion,
  parseIpv4,
  isPublicIpv4,
  status,
  _resetForTest,
  XDB_FILE,
};
