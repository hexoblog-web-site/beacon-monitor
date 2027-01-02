'use strict';

/**
 * 友链域名准入与真实性校验
 *
 * 供两个公开入口共用同一套规则：
 *   - GET  /api/e/site-info     填域名自动检索站点信息
 *   - POST /api/e/friend-apply  填完信息点击提交申请
 *
 * 校验分三层：
 *   1. 静态格式：必须 http(s)、完整主机名；生产环境拒绝 IP 字面量
 *   2. 免费域名：拒绝免费二级域名（github.io / vercel.app …）与免费顶级域（.tk / .ml …）
 *   3. 真实可达：域名能解析到公网地址，且首页能拿到 HTTP 响应（复用 link-probe）
 *
 * 自托管内网场景可设 ALLOW_PRIVATE_FETCH=1 放开内网与 IP（与 feed.js 规则一致）。
 */

const net = require('node:net');
const feed = require('./feed');
const linkProbe = require('./link-probe');

/** 免费二级域名 / 免费托管 / 免费动态域名 / 免费隧道 / 通配解析域名 */
const FREE_HOST_SUFFIXES = Object.freeze([
  // 免费静态托管与建站平台子域
  'github.io',
  'gitee.io',
  'gitlab.io',
  'bitbucket.io',
  'codeberg.page',
  'vercel.app',
  'now.sh',
  'netlify.app',
  'pages.dev',
  'workers.dev',
  'web.app',
  'firebaseapp.com',
  'herokuapp.com',
  'onrender.com',
  'fly.dev',
  'glitch.me',
  'replit.app',
  'repl.co',
  'surge.sh',
  'neocities.org',
  'webflow.io',
  'gitbook.io',
  'readthedocs.io',
  'readthedocs.org',
  'notion.site',
  'hashnode.dev',
  'substack.com',
  'blogspot.com',
  'blogger.com',
  'wordpress.com',
  'tumblr.com',
  'wixsite.com',
  'weebly.com',
  'jimdofree.com',
  'hatenablog.com',
  'ameblo.jp',
  // 免费动态域名 / 免费二级域名
  'duckdns.org',
  'no-ip.org',
  'no-ip.com',
  'no-ip.biz',
  'ddns.net',
  'dynv6.net',
  'hopto.org',
  'zapto.org',
  'sytes.net',
  'servebeer.com',
  'servehttp.com',
  'myftp.org',
  'myvnc.com',
  'bounceme.net',
  'ignorelist.com',
  '3utilities.com',
  'ddnss.de',
  'dyndns.org',
  'freeddns.org',
  'freemyip.com',
  'mooo.com',
  'chickenkiller.com',
  'crabdance.com',
  'afraid.org',
  'eu.org',
  'us.kg',
  'pp.ua',
  'is-a.dev',
  'js.org',
  // 免费内网穿透 / 临时隧道
  'ngrok.io',
  'ngrok-free.app',
  'ngrok.app',
  'trycloudflare.com',
  'loca.lt',
  'serveo.net',
  'localhost.run',
  'cpolar.top',
  'natapp.cc',
  'natapp.cn',
  // 通配解析 / 本地测试域名
  'nip.io',
  'sslip.io',
  'xip.io',
  'localtest.me',
  'lvh.me',
]);

/** 免费注册的顶级域名 */
const FREE_TLDS = Object.freeze(['tk', 'ml', 'ga', 'cf', 'gq']);

function policyError(message, code, field) {
  const err = new Error(message);
  err.code = code;
  if (field) err.field = field;
  return err;
}

function normHost(raw) {
  return String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/\.+$/, '');
}

/** 命中免费域名规则时返回命中的后缀（顶级域带前导点），否则返回空串 */
function freeDomainMatch(host) {
  const h = normHost(host);
  if (!h) return '';
  const tld = h.split('.').pop();
  if (FREE_TLDS.includes(tld)) return `.${tld}`;
  for (const suffix of FREE_HOST_SUFFIXES) {
    if (h === suffix || h.endsWith(`.${suffix}`)) return suffix;
  }
  return '';
}

function isFreeDomain(host) {
  return Boolean(freeDomainMatch(host));
}

function validHostname(host) {
  if (!host || host.length > 253) return false;
  const labels = host.split('.');
  if (labels.length < 2) return false;
  return labels.every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label));
}

/**
 * 静态准入校验（不发网络请求）。
 * 通过返回 { url, origin, host }；url 去掉末尾斜杠，与旧 normalizeInput 行为一致。
 */
function assertAllowedDomain(rawUrl) {
  const raw = String(rawUrl == null ? '' : rawUrl).trim();
  if (!raw) throw policyError('请填写站点网址', 'DOMAIN_INVALID', 'url');
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    throw policyError('站点地址格式不正确', 'DOMAIN_INVALID', 'url');
  }
  if (!/^https?:$/.test(parsed.protocol)) {
    throw policyError('只支持 http / https 地址', 'DOMAIN_INVALID', 'url');
  }
  const host = normHost(parsed.hostname);
  if (!host) throw policyError('请填写完整的域名', 'DOMAIN_INVALID', 'url');

  const bareHost = host.replace(/^\[|\]$/g, '');
  const ipLike = net.isIP(bareHost) !== 0;
  if (ipLike && !feed.allowPrivateFetch()) {
    throw policyError('请填写域名而不是 IP 地址', 'DOMAIN_INVALID', 'url');
  }
  if (!ipLike && !validHostname(host)) {
    throw policyError('请填写完整的域名，例如 example.com', 'DOMAIN_INVALID', 'url');
  }

  const free = freeDomainMatch(host);
  if (free) {
    const kind = free.startsWith('.') ? '免费顶级域' : '免费二级域名';
    throw policyError(
      `不接受免费域名：${host}（${kind} ${free.replace(/^\./, '')}），请使用自己的独立域名`,
      'FREE_DOMAIN',
      'url'
    );
  }

  const path = parsed.pathname.replace(/\/+$/, '');
  return { url: parsed.origin + path, origin: parsed.origin, host };
}

/**
 * 完整校验：静态规则 + 真实可达（DNS 解析到公网 + 首页返回 HTTP 响应）。
 * 拒绝免费域名时不发任何网络请求。
 */
async function verifyLiveDomain(rawUrl, { timeoutMs = 6000 } = {}) {
  const info = assertAllowedDomain(rawUrl);
  const home = await linkProbe.probeHome(info.origin, { timeoutMs, retries: 0 });
  if (!home.ok) {
    if (/域名解析失败/.test(home.error)) {
      throw policyError('域名无法解析，请确认域名真实存在且已生效', 'DOMAIN_UNRESOLVED', 'url');
    }
    if (/内网或保留地址/.test(home.error)) {
      throw policyError('该域名指向内网或保留地址，已被拒绝', 'DOMAIN_BLOCKED', 'url');
    }
    throw policyError(`站点无法访问（${home.error}），请确认域名真实可用`, 'DOMAIN_UNREACHABLE', 'url');
  }
  return { ...info, status: home.status, finalUrl: home.url };
}

module.exports = {
  assertAllowedDomain,
  verifyLiveDomain,
  freeDomainMatch,
  isFreeDomain,
  validHostname,
  FREE_HOST_SUFFIXES,
  FREE_TLDS,
};
