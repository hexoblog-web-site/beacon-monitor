'use strict';

/**
 * 流量统计引擎（从 sgtraffic 2.0 迁移到 Beacon Monitor）
 *
 * 定位：单站长私有部署的流量统计，与 uptime 监控、互动统计共用同一个 SQLite 库。
 * 能力：
 *   - 采集：前端埋点 /t.js 上报 arrive / engage / event / search（同源或跨域 beacon）
 *   - 识别：爬虫 / AI 爬虫 / 脚本扫描、浏览器 / 系统 / 设备、来源分类、外站搜索词、离线地域
 *   - 模型：访客(vid)、30 分钟会话、停留时长、滚动深度、外链点击与文件下载事件
 *   - 搜索词监控：真人第一页搜索词、无结果标记、有价值标记、屏蔽词自动识别（敏感词 / 广告引流 / 垃圾词）、可选兜底屏蔽
 *   - 关键词词库：正常搜索词自动入库、题材自动归类、状态流转（待写/已写/忽略/重点选题）、发文方向推荐
 *   - 日汇总：daily + uvday，区间 KPI/趋势读汇总表；过期明细分批清理，日汇总长期保留
 *   - 开放接口（令牌）、日报推送（email/json/wecom/dingtalk/feishu/serverchan）、多站汇总上报
 *
 * 所有表都以 traffic_ 开头，与 Beacon Monitor 原有表互不影响。
 */

const crypto = require('crypto');
const { db, getSetting, setSetting } = require('./db');
const geo = require('./geo');
const feed = require('./feed');
const { validDay, shiftDay, diffDays, resolveRange: resolveDayRange } = require('./date-range');
const { escHtml } = require('./notify/format');

/** 缓存 prepared statement：traffic.js 的所有 SQL 都是固定/有限变体，避免每次调用重复编译 */
const stmtCache = new Map();
function stmt(sql) {
  let s = stmtCache.get(sql);
  if (!s) {
    s = db.prepare(sql);
    stmtCache.set(sql, s);
  }
  return s;
}

const VERSION = '1.0.0';
// 切天时区：默认跟随 TZ 环境变量（IANA 时区，与维护窗口同口径）；
// 显式设置 TRAFFIC_TZ_OFFSET_HOURS 时按固定偏移（兼容旧配置）
const { createCalendar } = require('./timezone');
const CALENDAR = createCalendar({ offsetEnv: 'TRAFFIC_TZ_OFFSET_HOURS', tzEnv: 'TRAFFIC_TZ' });

/* ================================================================
 * 数据表
 * ================================================================ */

function migrateSchema() {
db.exec(`
CREATE TABLE IF NOT EXISTS traffic_log (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  ts          INTEGER NOT NULL,
  day         TEXT    NOT NULL,
  hour        INTEGER NOT NULL,
  ip          TEXT    NOT NULL DEFAULT '',
  uvid        TEXT    NOT NULL,
  url         TEXT    NOT NULL,
  title       TEXT    NOT NULL DEFAULT '',
  ua          TEXT    NOT NULL DEFAULT '',
  ua_type     TEXT    NOT NULL DEFAULT 'human',
  bot_name    TEXT    NOT NULL DEFAULT '',
  browser     TEXT    NOT NULL DEFAULT '',
  os          TEXT    NOT NULL DEFAULT '',
  device      TEXT    NOT NULL DEFAULT '',
  source_type TEXT    NOT NULL DEFAULT 'direct',
  source_name TEXT    NOT NULL DEFAULT '',
  referer     TEXT    NOT NULL DEFAULT '',
  region      TEXT    NOT NULL DEFAULT '',
  session     TEXT    NOT NULL DEFAULT '',
  seq         INTEGER NOT NULL DEFAULT 0,
  dwell       INTEGER NOT NULL DEFAULT 0,
  scroll      INTEGER NOT NULL DEFAULT 0,
  js          INTEGER NOT NULL DEFAULT 0,
  key         TEXT    NOT NULL DEFAULT '',
  ref_kw      TEXT    NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_tlog_day      ON traffic_log (day, hour);
CREATE INDEX IF NOT EXISTS idx_tlog_day_type ON traffic_log (day, ua_type);
CREATE INDEX IF NOT EXISTS idx_tlog_uvid     ON traffic_log (uvid, id);
CREATE INDEX IF NOT EXISTS idx_tlog_key      ON traffic_log (key);
CREATE INDEX IF NOT EXISTS idx_tlog_session  ON traffic_log (session, seq);
CREATE INDEX IF NOT EXISTS idx_tlog_url_day  ON traffic_log (day, url);

CREATE TABLE IF NOT EXISTS traffic_search (
  id       INTEGER PRIMARY KEY AUTOINCREMENT,
  keyword  TEXT    NOT NULL,
  kw_lower TEXT    NOT NULL,
  ts       INTEGER NOT NULL,
  day      TEXT    NOT NULL,
  hour     INTEGER NOT NULL,
  ip       TEXT    NOT NULL DEFAULT '',
  uvid     TEXT    NOT NULL,
  ua_type  TEXT    NOT NULL DEFAULT 'human',
  page     INTEGER NOT NULL DEFAULT 1,
  results  INTEGER NOT NULL DEFAULT -1,
  blocked  INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_tsearch_kw ON traffic_search (kw_lower, ts);
CREATE INDEX IF NOT EXISTS idx_tsearch_day ON traffic_search (day, ts);
CREATE INDEX IF NOT EXISTS idx_tsearch_uvid ON traffic_search (uvid, kw_lower, ts);

CREATE TABLE IF NOT EXISTS traffic_kw (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  keyword    TEXT    NOT NULL,
  norm       TEXT    NOT NULL UNIQUE,
  category   TEXT    NOT NULL DEFAULT '未分类',
  source     TEXT    NOT NULL DEFAULT 'auto',
  star       INTEGER NOT NULL DEFAULT 0,
  status     INTEGER NOT NULL DEFAULT 0,
  hits       INTEGER NOT NULL DEFAULT 0,
  zero       INTEGER NOT NULL DEFAULT 0,
  first_time INTEGER NOT NULL,
  last_time  INTEGER NOT NULL,
  note       TEXT    NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_tkw_rank ON traffic_kw (status, star, last_time);

CREATE TABLE IF NOT EXISTS traffic_daily (
  date     TEXT PRIMARY KEY,
  pv       INTEGER NOT NULL DEFAULT 0,
  uv       INTEGER NOT NULL DEFAULT 0,
  humans   INTEGER NOT NULL DEFAULT 0,
  spider   INTEGER NOT NULL DEFAULT 0,
  ai       INTEGER NOT NULL DEFAULT 0,
  scanner  INTEGER NOT NULL DEFAULT 0,
  sessions INTEGER NOT NULL DEFAULT 0,
  bounces  INTEGER NOT NULL DEFAULT 0,
  dwell    INTEGER NOT NULL DEFAULT 0,
  ips      INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS traffic_uvday (
  date TEXT    NOT NULL,
  uvid TEXT    NOT NULL,
  ip   TEXT    NOT NULL DEFAULT '',
  pv   INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (date, uvid)
);

CREATE TABLE IF NOT EXISTS traffic_event (
  id      INTEGER PRIMARY KEY AUTOINCREMENT,
  ts      INTEGER NOT NULL,
  day     TEXT    NOT NULL,
  type    TEXT    NOT NULL,
  uvid    TEXT    NOT NULL,
  session TEXT    NOT NULL DEFAULT '',
  page    TEXT    NOT NULL DEFAULT '',
  target  TEXT    NOT NULL,
  ip      TEXT    NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_tev_day ON traffic_event (day, type);
CREATE INDEX IF NOT EXISTS idx_tev_uvid ON traffic_event (uvid, ts);

CREATE TABLE IF NOT EXISTS traffic_peer (
  site     TEXT    NOT NULL,
  date     TEXT    NOT NULL,
  label    TEXT    NOT NULL DEFAULT '',
  pv       INTEGER NOT NULL DEFAULT 0,
  uv       INTEGER NOT NULL DEFAULT 0,
  humans   INTEGER NOT NULL DEFAULT 0,
  spider   INTEGER NOT NULL DEFAULT 0,
  ai       INTEGER NOT NULL DEFAULT 0,
  scanner  INTEGER NOT NULL DEFAULT 0,
  sessions INTEGER NOT NULL DEFAULT 0,
  bounces  INTEGER NOT NULL DEFAULT 0,
  dwell    INTEGER NOT NULL DEFAULT 0,
  updated  INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (site, date)
);
`);
}


/* ================================================================
 * 配置（存于 settings 表，键前缀 traffic_）
 * ================================================================ */

const CFG = {
  enabled: ['traffic_enabled', '1'],
  dedupe: ['traffic_dedupe', '1'],
  dedupe_secs: ['traffic_dedupe_secs', '60'],
  track_bot: ['traffic_track_bot', '1'],
  retain_days: ['traffic_retain_days', '90'],
  ip_mode: ['traffic_ip_mode', 'mask'],
  geo_enabled: ['traffic_geo_enabled', '1'],
  auto_block: ['traffic_auto_block', '1'],
  search_url: ['traffic_search_url', ''],
  site_label: ['traffic_site_label', ''],
  api_token: ['traffic_api_token', ''],
  ip_salt: ['traffic_ip_salt', ''],
  webhook_enabled: ['traffic_webhook_enabled', '0'],
  webhook_url: ['traffic_webhook_url', ''],
  webhook_type: ['traffic_webhook_type', 'json'],
  hub_url: ['traffic_hub_url', ''],
  hub_token: ['traffic_hub_token', ''],
  last_clean: ['traffic_last_clean', ''],
  last_webhook: ['traffic_last_webhook', ''],
  last_webhook_try: ['traffic_last_webhook_try', '0'],
  last_hub: ['traffic_last_hub', ''],
  last_hub_try: ['traffic_last_hub_try', '0'],
  search_block: ['traffic_search_block', '[]'],
  search_block_auto: ['traffic_search_block_auto', '{}'],
  auto_rules_ver: ['traffic_auto_rules_ver', ''],
  search_star: ['traffic_search_star', '[]'],
};

function cfg(key) {
  const def = CFG[key];
  if (!def) return null;
  const v = getSetting(def[0], def[1]);
  return v == null ? def[1] : v;
}

function setCfg(key, value) {
  const def = CFG[key];
  if (!def) return;
  setSetting(def[0], value == null ? '' : String(value));
}

function cfgBool(key) {
  return String(cfg(key)) === '1';
}

function cfgInt(key, fallback) {
  const n = Number(cfg(key));
  return Number.isFinite(n) ? Math.trunc(n) : fallback;
}

function randToken(bytes = 16) {
  return crypto.randomBytes(bytes).toString('hex');
}

function ensureSecrets() {
  let changed = false;
  if (!cfg('ip_salt')) {
    setCfg('ip_salt', randToken(16));
    changed = true;
  }
  if (!cfg('api_token')) {
    setCfg('api_token', randToken(16));
    changed = true;
  }
  return changed;
}


function trafficEnabled() {
  return cfgBool('enabled');
}

function autoBlockEnabled() {
  return cfgBool('auto_block');
}

function geoEnabled() {
  return cfgBool('geo_enabled');
}

/* ================================================================
 * 时间与文本工具
 * ================================================================ */

function nowSec() {
  return Math.floor(Date.now() / 1000);
}

function dayKey(tsSec = nowSec()) {
  return CALENDAR.dayKeyMs(Number(tsSec) * 1000);
}

function hourOf(tsSec = nowSec()) {
  return CALENDAR.hourOfMs(Number(tsSec) * 1000);
}

/** 按字符（code point）截断，不会切碎 emoji / 多字节字符 */
function cut(s, len) {
  const str = String(s == null ? '' : s);
  const max = Math.trunc(Number(len));
  if (!Number.isFinite(max) || max <= 0) return '';
  if (str.length <= max) return str;
  const arr = Array.from(str);
  return arr.length <= max ? str : arr.slice(0, max).join('');
}

function cleanControls(s) {
  return String(s == null ? '' : s).replace(/[\r\n\t\0]/g, ' ');
}

function fmtDuration(sec) {
  const total = Math.max(0, Math.floor(Number(sec) || 0));
  if (total < 60) return `${total}秒`;
  const m = Math.floor(total / 60);
  const s = total % 60;
  if (m < 60) return s > 0 ? `${m}分${s}秒` : `${m}分钟`;
  const h = Math.floor(m / 60);
  const mm = m % 60;
  return mm > 0 ? `${h}小时${mm}分` : `${h}小时`;
}

function fmtTime(ts, pattern = 'full') {
  if (!ts) return '—';
  const p = CALENDAR.clockPartsMs(Number(ts) * 1000);
  if (pattern === 'full') return `${p.day} ${p.time}`;
  if (pattern === 'mdhm') return `${p.md} ${p.hm}`;
  return p.day;
}

/* ================================================================
 * UA 识别：爬虫 / AI / 扫描 + 浏览器 / 系统 / 设备
 * ================================================================ */

// 顺序敏感：具体项必须排在宽泛项之前；以 re: 开头表示正则匹配
const BOT_PATTERNS = [
  // AI 搜索引用 / 训练爬虫
  ['Applebot-Extended', 'applebot-extended'],
  ['Google-Extended', 'google-extended'],
  ['OAI-SearchBot', 'oai-searchbot'],
  ['ChatGPT-User', 'chatgpt-user'],
  ['Claude-SearchBot', 'claude-searchbot'],
  ['Claude-User', 'claude-user'],
  ['ClaudeBot', 'claudebot'],
  ['Claude-Web', 'claude-web'],
  ['PerplexityBot', 'perplexitybot'],
  ['Perplexity-User', 'perplexity-user'],
  ['GPTBot', 'gptbot'],
  ['DeepSeekBot', 'deepseekbot'],
  ['CCBot', 'ccbot'],
  ['Bytespider', 'bytespider'],
  ['Amazonbot', 'amazonbot'],
  ['Meta-ExternalAgent', 'meta-externalagent'],
  ['cohere-ai', 'cohere-ai'],
  ['YouBot', 'youbot'],
  ['MistralAI', 'mistralai'],
  ['AI2Bot', 'ai2bot'],
  ['Timpibot', 'timpibot'],
  ['Webzio', 'webzio-extended'],
  // 传统搜索引擎蜘蛛
  ['Baiduspider-Image', 'baiduspider-image'],
  ['Baiduspider', 'baiduspider'],
  ['Googlebot', 'googlebot'],
  ['Bingbot', 'bingbot'],
  ['BingPreview', 'bingpreview'],
  ['Sogou', 're:/sogou\\s*(web|news|pic)?\\s*spider/'],
  ['360Spider', '360spider'],
  ['YisouSpider', 'yisouspider'],
  ['YandexBot', 'yandexbot'],
  ['DuckDuckBot', 'duckduckbot'],
  ['Applebot', 'applebot'],
  ['SemrushBot', 'semrushbot'],
  ['AhrefsBot', 'ahrefsbot'],
  ['MJ12bot', 'mj12bot'],
  ['PetalBot', 'petalbot'],
  ['ToutiaoSpider', 'toutiaospider'],
  // Meta 链接预览 / 索引抓取，会伪装成桌面 Chrome，只靠末尾的 meta-webindexer 识别
  ['Meta-WebIndexer', 'meta-webindexer'],
  // 脚本 / 扫描器 / 无头浏览器
  ['Python', 'python-requests'],
  ['Python-urllib', 'python-urllib'],
  ['curl', 'curl/'],
  ['Wget', 'wget/'],
  ['Go-http-client', 'go-http-client'],
  ['Scrapy', 'scrapy'],
  ['libwww-perl', 'libwww-perl'],
  ['Java', 'java/'],
  ['sqlmap', 'sqlmap'],
  ['Nikto', 'nikto'],
  ['Nuclei', 'nuclei'],
  ['Nmap', 'nmap'],
  ['HeadlessChrome', 'headlesschrome'],
  ['PhantomJS', 'phantomjs'],
  ['Playwright', 'playwright'],
  ['Puppeteer', 'puppeteer'],
];

const AI_BOTS = new Set([
  'DeepSeekBot', 'OAI-SearchBot', 'ChatGPT-User', 'GPTBot', 'PerplexityBot', 'Perplexity-User',
  'ClaudeBot', 'Claude-Web', 'Claude-SearchBot', 'Claude-User', 'Applebot-Extended', 'Google-Extended',
  'CCBot', 'Bytespider', 'Amazonbot', 'Meta-ExternalAgent', 'cohere-ai', 'YouBot', 'MistralAI',
  'AI2Bot', 'Timpibot', 'Webzio',
]);

const SCANNERS = new Set([
  'sqlmap', 'Nikto', 'Nuclei', 'Nmap', 'Python', 'Python-urllib', 'curl', 'Wget',
  'Go-http-client', 'Scrapy', 'libwww-perl', 'Java', 'HeadlessChrome', 'PhantomJS',
  'Playwright', 'Puppeteer',
]);

const COMPILED_BOTS = BOT_PATTERNS.map(([name, kw]) => {
  if (kw.slice(0, 3) === 're:') return { name, re: new RegExp(kw.slice(3)) };
  return { name, kw };
});

/** @returns {{botName:string, uaType:'human'|'spider'|'ai'|'scanner'}} */
function parseUa(rawUa) {
  const ua = String(rawUa == null ? '' : rawUa).trim();
  if (ua === '') return { botName: '', uaType: 'scanner' };
  const u = ua.toLowerCase();
  for (const p of COMPILED_BOTS) {
    const hit = p.re ? p.re.test(u) : u.includes(p.kw);
    if (!hit) continue;
    if (AI_BOTS.has(p.name)) return { botName: p.name, uaType: 'ai' };
    if (SCANNERS.has(p.name)) return { botName: p.name, uaType: 'scanner' };
    return { botName: p.name, uaType: 'spider' };
  }
  return { botName: '', uaType: 'human' };
}

const BROWSERS = [
  ['Edge', /edg\/|edge\//],
  ['Opera', /opr\/|opera/],
  ['Quark', /quark/],
  ['UC浏览器', /ucbrowser|uc browser/],
  ['QQ浏览器', /qqbrowser/],
  ['360浏览器', /qihu 360se|360se/],
  ['搜狗浏览器', /metasr|sogoumobilebrowser/],
  ['微信', /micromessenger/],
  ['抖音', /aweme/],
  ['支付宝', /alipayclient/],
  ['微博', /weibo/],
  ['Firefox', /firefox\//],
  ['Chrome', /chrome\/|crios\//],
  ['Safari', /safari\//],
  ['IE', /msie |trident\//],
];

function parseBrowser(ua) {
  const u = String(ua || '').toLowerCase();
  for (const [name, re] of BROWSERS) if (re.test(u)) return name;
  return '其他';
}

const SYSTEMS = [
  ['Android', /android/],
  ['iOS', /iphone|ipad|ipod/],
  ['Windows', /windows nt|windows/],
  ['macOS', /mac os x|macintosh/],
  ['Linux', /linux/],
  ['HarmonyOS', /harmonyos/],
];

function parseOs(ua) {
  const u = String(ua || '').toLowerCase();
  for (const [name, re] of SYSTEMS) if (re.test(u)) return name;
  return '其他';
}

function parseDevice(ua) {
  const u = String(ua || '').toLowerCase();
  if (/iphone|ipad|ipod|android|mobile|windows phone|harmonyos/.test(u)) return '移动';
  if (/windows|mac os x|macintosh|linux/.test(u)) return '桌面';
  return '其他';
}

/* ================================================================
 * 来源分类 / 外站搜索词
 * ================================================================ */

/** host 等于 domain 或以 .domain 结尾才算，避免 qq.com 命中 notqq.com */
function hostMatch(host, domain) {
  const h = String(host || '').toLowerCase();
  const d = String(domain || '').toLowerCase();
  if (!h || !d) return false;
  return h === d || (h.length > d.length && h.slice(-(d.length + 1)) === `.${d}`);
}

function hostMatchRe(host, re) {
  return re.test(String(host || '').toLowerCase());
}

const SOURCE_RULES = [
  ['social', '百度贴吧', 'tieba.baidu.com'],
  // AI 搜索平台
  ['ai_search', 'Perplexity', 'perplexity.ai'],
  ['ai_search', 'ChatGPT', 'chatgpt.com'],
  ['ai_search', 'OpenAI', 'openai.com'],
  ['ai_search', 'Copilot', 'copilot.microsoft.com'],
  ['ai_search', 'Gemini', 'gemini.google.com'],
  ['ai_search', 'DeepSeek', 'deepseek.com'],
  ['ai_search', 'Kimi', 'kimi.com'],
  ['ai_search', 'Kimi', 'moonshot.cn'],
  ['ai_search', '秘塔AI', 'metaso.cn'],
  ['ai_search', '豆包', 'doubao.com'],
  ['ai_search', '腾讯元宝', 'yuanbao.tencent.com'],
  // 传统搜索引擎
  ['search', '百度', 'baidu.com'],
  ['search', 'Google', /(^|\.)google\.[a-z]{2,3}(\.[a-z]{2})?$/],
  ['search', '必应', 'bing.com'],
  ['search', '搜狗', 'sogou.com'],
  ['search', '360搜索', 'so.com'],
  ['search', '夸克搜索', 'quark.sm.cn'],
  ['search', '神马搜索', 'sm.cn'],
  ['search', 'Yandex', /(^|\.)yandex\.[a-z]{2,3}$/],
  ['search', 'DuckDuckGo', 'duckduckgo.com'],
  ['search', '头条搜索', 'toutiao.com'],
  // 社交平台
  ['social', '微信', 'weixin.qq.com'],
  ['social', '微信', 'weixin.com'],
  ['social', '微博', 'weibo.com'],
  ['social', '微博', 'weibo.cn'],
  ['social', 'QQ', 'qq.com'],
  ['social', '抖音', 'douyin.com'],
  ['social', '小红书', 'xiaohongshu.com'],
  ['social', '知乎', 'zhihu.com'],
  ['social', 'B站', 'bilibili.com'],
];

function hostOfUrl(raw) {
  try {
    return new URL(String(raw)).hostname.toLowerCase();
  } catch {
    return '';
  }
}

function isSelfHost(host, selfHost) {
  if (!host || !selfHost) return false;
  if (hostMatch(host, selfHost)) return true;
  if (selfHost.startsWith('www.') && hostMatch(host, selfHost.slice(4))) return true;
  return false;
}

function parseSource(referer, host) {
  const ref = String(referer || '').trim();
  if (ref === '') return { type: 'direct', name: '直接访问' };
  const refHost = hostOfUrl(ref);
  const selfHost = normalizeHost(host);
  if (refHost && selfHost && isSelfHost(refHost, selfHost)) return { type: 'internal', name: '站内跳转' };
  if (!refHost) return { type: 'external', name: '站外' };
  for (const [type, name, rule] of SOURCE_RULES) {
    const hit = rule instanceof RegExp ? hostMatchRe(refHost, rule) : hostMatch(refHost, rule);
    if (hit) return { type, name };
  }
  return { type: 'external', name: refHost };
}

/** 外站搜索词：从搜索引擎 Referer 的查询参数解析 */
function refKeyword(referer) {
  const ref = String(referer || '').trim();
  if (!ref) return '';
  let url;
  try {
    url = new URL(ref);
  } catch {
    return '';
  }
  const host = url.hostname.toLowerCase();
  let params = null;
  if (hostMatch(host, 'baidu.com')) params = ['wd', 'word'];
  else if (/(^|\.)google\.[a-z.]+$/.test(host)) params = ['q'];
  else if (hostMatch(host, 'bing.com')) params = ['q'];
  else if (hostMatch(host, 'sogou.com')) params = ['query', 'keyword'];
  else if (hostMatch(host, 'so.com')) params = ['q'];
  else if (hostMatch(host, 'sm.cn') || hostMatch(host, 'quark.sm.cn')) params = ['q'];
  else if (/(^|\.)yandex\.[a-z.]+$/.test(host)) params = ['text'];
  else if (hostMatch(host, 'duckduckgo.com')) params = ['q'];
  else if (hostMatch(host, 'toutiao.com')) params = ['keyword', 'q'];
  if (!params) return '';
  for (const key of params) {
    const value = url.searchParams.get(key);
    if (!value) continue;
    const kw = normalizeKeyword(value);
    if (kw !== '') return cut(kw, 48);
  }
  return '';
}

/* ================================================================
 * 关键词归一 / 敏感词库
 * ================================================================ */

function normalizeKeyword(q) {
  let s = String(q == null ? '' : q);
  s = s.replace(/[\r\n\t\0]/g, ' ').replace(/\u3000/g, ' ');
  s = s.replace(/ {2,}/g, ' ').trim();
  if (s === '') return '';
  return cut(s, 80);
}

function kwLower(s) {
  const n = normalizeKeyword(s);
  return n === '' ? '' : n.toLowerCase();
}

function kwContains(hay, needle) {
  if (!hay || !needle) return false;
  return String(hay).includes(String(needle));
}

const SENSITIVE_WORDS = {
  赌博: [
    '赌博', '网赌', '赌场', '赌球', '赌马', '赌钱', '赌资', '赌局', '赌徒', '押注', '下注',
    '博彩', '私彩', '地下彩', '六合彩', '时时彩', '分分彩', '北京赛车', '百家乐', '炸金花',
    '老虎机', '赌厅', '赌大小', '网上赌', '彩票投注', '威尼斯人赌场', '洗码', '返水',
    'casino', 'gambling', 'betting', 'sportsbet',
  ],
  成人: [
    '色情', '黄色网站', '黄片', '毛片', 'a片', '成人视频', '成人网站', '成人片', '成人电影',
    '成人小说', '成人漫画', '成人游戏', '成人内容', '成人av', 'av女优', '日本av', '女优',
    '偷拍', '裸聊', '裸照', '裸体', '约炮', '援交', '嫖娼', '卖淫', '招嫖', '楼凤', '一夜情',
    '性服务', '情色', '三级片', '无码', '乱伦', '迷药', '催情', '春药', '做爱', '性爱',
    'sm调教', '换妻', '淫秽', '淫乱', '淫荡', 'porn', 'porno', 'xvideos', 'xvideo', 'nude',
    'escort', 'bokep', 'hentai',
  ],
  违法: [
    '办证', '假证', '假文凭', '假毕业证', '刻章', '代考', '替考', '代写论文', '论文代写',
    '四六级答案', '考研答案', '考试答案', '卖答案', '代写作业', '替写作业', '找枪手',
    '代开发票', '发票代开', '买发票', '卖发票', '枪支', '买枪', '卖枪', '弹药', '气枪',
    '仿真枪', '毒品', '冰毒', '海洛因', '摇头丸', 'k粉', '麻古', '吸毒', '贩毒', '买毒',
    '窃听器', '针孔摄像头', '偷拍设备', '木马程序', '木马病毒', '盗号', '黑客接单', '刷单',
    '刷钻', '刷信誉', '兼职刷单', '代刷', '人肉搜索', '私家侦探', '开房记录', '查开房',
    '查户籍', '查身份证', '银行卡出售', '收银行卡', '卖银行卡', '跑分平台', '洗钱',
    '接码平台', '电话轰炸', '呼死你', '短信轰炸', '诈骗', '迷情药', '蒙汗药', '赌博机',
  ],
};

const SENSITIVE_INDEX = [];
for (const [cat, words] of Object.entries(SENSITIVE_WORDS)) {
  for (const w of words) SENSITIVE_INDEX.push({ cat, word: w.toLowerCase(), len: Array.from(w).length });
}

/* 匹配用的文本归一：全角转半角、小写、常见繁体字转简体，
   另提供去掉空白与分隔符的紧凑形式，防止「赌 场」「加·微·信」这类拆字绕过。 */
const MATCH_SEP_RE = /[\s,，。、|\\'"“”‘’!！?？;；()（）\[\]【】{}<>《》~*·•_]+/g;
const TRAD_TO_SIMP = {
  賭: '赌', 場: '场', 網: '网', 錢: '钱', 馬: '马', 機: '机', 樂: '乐', 發: '发',
  賣: '卖', 買: '买', 證: '证', 槍: '枪', 藥: '药', 黃: '黄', 錄: '录', 視: '视',
  頻: '频', 電: '电', 話: '话', 國: '国', 際: '际', 會: '会', 員: '员', 註: '注',
  冊: '册', 碼: '码', 號: '号', 雙: '双', 贏: '赢', 贈: '赠', 廳: '厅', 賽: '赛',
  車: '车', 時: '时', 無: '无', 亂: '乱', 穢: '秽', 蕩: '荡', 優: '优', 約: '约',
  辦: '办', 憑: '凭', 論: '论', 寫: '写', 竊: '窃', 聽: '听', 針: '针', 攝: '摄',
  頭: '头', 盜: '盗', 單: '单', 職: '职', 務: '务', 偵: '侦', 開: '开', 戶: '户',
  銀: '银', 詐: '诈', 騙: '骗', 遊: '游', 戲: '戏', 動: '动', 畫: '画', 書: '书',
  臺: '台', 灣: '湾', 黨: '党', 費: '费', 購: '购', 貨: '货', 賺: '赚',
};

function matchFold(s) {
  return String(s == null ? '' : s)
    .replace(/[\uFF01-\uFF5E]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    .replace(/\u3000/g, ' ')
    .toLowerCase()
    .replace(/[^\x00-\x7F]/g, (ch) => TRAD_TO_SIMP[ch] || ch);
}

/** 命中敏感词库：包含即命中（含拆字归并），取最长命中词。@returns {{cat:string, word:string}|null} */
function sensitiveMatch(kw) {
  const plain = matchFold(kw);
  if (plain === '') return null;
  const compact = plain.replace(MATCH_SEP_RE, '');
  let best = null;
  let bestLen = 0;
  for (const item of SENSITIVE_INDEX) {
    if (item.len <= bestLen) continue;
    if (!plain.includes(item.word) && !compact.includes(item.word)) continue;
    bestLen = item.len;
    best = { cat: item.cat, word: item.word };
  }
  return best;
}

/* 自动识别（二）：广告引流词与无意义垃圾词，命中即拦截，无需手动维护词表 */
const AUTO_RULES_VERSION = '2';

const SPAM_WORDS = [
  // 联系方式 / 加好友
  '加微信', '加vx', '加wx', '加qq', '加扣扣', '薇信', 'v信', '扣扣', 'qq群', '微信群',
  'telegram', '电报群', '飞机群', '私聊', '联系方式',
  // 营销推广
  '优惠券', '内部券', '领券', '返利', '返佣', '回扣', '招代理', '代理加盟', '招商加盟',
  '微商', '代购', '低价出售', '高价回收', '网赚', '日赚', '兼职日结', '躺赚',
  '引流推广', '涨粉', '刷粉', '买粉', '代刷', '代下载', '破解版', '注册机', '外挂', '私服',
  '免费领取', '内部渠道', '一手货源', '厂家直销', '一件代发',
];

const AUTO_PATTERN_RULES = [
  // 「加我微信」「加个V」「联系QQ」等联系方式写法
  {
    cat: '广告引流',
    word: '联系方式',
    kind: 'spam',
    re: /(?:加|添加|联系|私聊|找|要|提供).{0,4}(?:微信|威信|薇信|v信|vx|wx|qq|扣扣|telegram|电报|飞机群|v(?![a-z]))/i,
  },
  // 推广链接 / 常见垃圾后缀域名
  { cat: '广告引流', word: '网址', kind: 'spam', re: /(?:https?:\/\/|www\.)\S+/i },
  {
    cat: '广告引流',
    word: '推广域名',
    kind: 'spam',
    re: /(?:[a-z0-9-]+\.)+(?:top|xyz|vip|cc|icu|buzz|club|shop|site|info|work|ltd|online|wang|tk|ml|ga|cf|gq)(?![a-z0-9])/i,
  },
  // 手机号
  { cat: '广告引流', word: '手机号', kind: 'spam', re: /(?:^|\D)1[3-9]\d{9}(?:\D|$)/ },
  // 垃圾词：超长数字（QQ 号 / 手机号 / 订单号）、同字符反复、纯符号
  { cat: '垃圾词', word: '长数字', kind: 'noise', re: /(?:^|\D)\d{7,}(?:\D|$)/ },
  { cat: '垃圾词', word: '重复字符', kind: 'noise', re: /(.)\1{4,}/ },
  { cat: '垃圾词', word: '纯符号', kind: 'noise', re: /^[\p{P}\p{S}\s]+$/u },
];

/** 广告引流 / 垃圾词匹配。@returns {{cat:string, word:string, kind:string}|null} */
function spamMatch(kw) {
  const plain = matchFold(kw);
  if (!plain) return null;
  const compact = plain.replace(MATCH_SEP_RE, '');
  for (const w of SPAM_WORDS) {
    if (plain.includes(w) || compact.includes(w)) return { cat: '广告引流', word: w, kind: 'spam' };
  }
  for (const r of AUTO_PATTERN_RULES) {
    if (r.re.test(plain) || r.re.test(compact)) return { cat: r.cat, word: r.word, kind: r.kind };
  }
  return null;
}

/* ================================================================
 * IP / 隐私 / 访客标识 / URL 归一
 * ================================================================ */

function isIpv4(ip) {
  return /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.test(ip) && ip.split('.').every((p) => Number(p) <= 255 && (p === '0' || !p.startsWith('0')));
}

function isIpv6(ip) {
  return /^[0-9a-fA-F:]+$/.test(ip) && ip.includes(':') && ip.length <= 45;
}

function isIp(ip) {
  return isIpv4(ip) || isIpv6(ip);
}

// 访客来源 IP：统一走 ip-trust 自动识别（本机反代才信任 XFF，公网直连防伪造）
const { clientIp } = require('./ip-trust');

function expandIpv6(ip) {
  const [head, tail] = ip.includes('::') ? ip.split('::') : [ip, null];
  const h = head ? head.split(':') : [];
  const t = tail !== null && tail !== undefined && tail !== '' ? tail.split(':') : [];
  const fill = 8 - h.length - t.length;
  if (fill < 0) return null;
  const parts = [...h, ...Array(fill).fill('0'), ...t];
  if (parts.length !== 8) return null;
  const bytes = Buffer.alloc(16);
  for (let i = 0; i < 8; i += 1) {
    const v = parseInt(parts[i] || '0', 16);
    if (!Number.isFinite(v) || v < 0 || v > 0xffff) return null;
    bytes.writeUInt16BE(v, i * 2);
  }
  return bytes;
}

function formatIpv6(bytes) {
  const groups = [];
  for (let i = 0; i < 8; i += 1) groups.push(bytes.readUInt16BE(i * 2).toString(16));
  // 找最长连续 0 段压缩
  let bestStart = -1;
  let bestLen = 0;
  for (let i = 0; i < 8; i += 1) {
    if (groups[i] !== '0') continue;
    let j = i;
    while (j < 8 && groups[j] === '0') j += 1;
    if (j - i > bestLen) {
      bestLen = j - i;
      bestStart = i;
    }
    i = j - 1;
  }
  if (bestLen < 2) return groups.join(':');
  const left = groups.slice(0, bestStart).join(':');
  const right = groups.slice(bestStart + bestLen).join(':');
  return `${left}::${right}`;
}

/** 入库前按 IP 隐私模式处理：mask（默认）/ hash / none / full */
function privacyIp(ip, mode = cfg('ip_mode'), salt = cfg('ip_salt')) {
  const raw = String(ip || '').trim().replace(/^::ffff:/, '');
  if (!raw || !isIp(raw)) return '';
  const m = ['mask', 'hash', 'none', 'full'].includes(String(mode)) ? String(mode) : 'mask';
  if (m === 'none') return '';
  if (m === 'full') return raw;
  if (m === 'hash') {
    const s = salt || 'beacon-traffic';
    return 'h:' + crypto.createHmac('sha256', String(s)).update(raw).digest('hex').slice(0, 20);
  }
  if (isIpv4(raw)) {
    const p = raw.split('.');
    return `${p[0]}.${p[1]}.${p[2]}.0`;
  }
  const bytes = expandIpv6(raw);
  if (!bytes) return raw;
  bytes.fill(0, 6); // 只保留前 48 位
  return formatIpv6(bytes);
}

function sanitizeVid(vid) {
  const s = String(vid == null ? '' : vid).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64);
  return s.length >= 6 ? s : '';
}

function fallbackUvid(ip, ua) {
  return crypto
    .createHash('sha256')
    .update(`${cfg('ip_salt')}|h|${ip}|${ua}`)
    .digest('hex')
    .slice(0, 16);
}

function visitorId(vid, req, ip, ua) {
  return sanitizeVid(vid) || fallbackUvid(ip != null ? ip : clientIp(req), ua != null ? ua : String((req && req.headers && req.headers['user-agent']) || ''));
}

function normalizeHost(raw) {
  let s = String(raw == null ? '' : raw).trim().toLowerCase();
  if (!s) return '';
  if (s.includes('://')) s = hostOfUrl(s);
  s = s.replace(/\/.*$/, '').replace(/:\d+$/, '');
  s = s.replace(/[^a-z0-9.\-_]/g, '');
  return s.slice(0, 120);
}

function newKey(len = 16) {
  return randToken(8).slice(0, Math.max(8, Number(len) || 16));
}

/** 站内 URL 归一：只接受站内路径或本站绝对地址，返回 path+query */
function normUrl(u, host) {
  const raw = String(u == null ? '' : u).replace(/[\r\n\t\0]/g, '').trim();
  if (!raw) return '';
  if (raw[0] === '/') return cut(raw, 250);
  if (/^https?:\/\//i.test(raw)) {
    let url;
    try {
      url = new URL(raw);
    } catch {
      return '';
    }
    const self = normalizeHost(host);
    if (!self || !isSelfHost(url.hostname.toLowerCase(), self)) return '';
    return cut(url.pathname + url.search, 250);
  }
  return '';
}

/** Referer 清理：站内引用记为路径，站外保留完整地址 */
function refClean(ref, host) {
  const raw = String(ref == null ? '' : ref).replace(/[\r\n\0]/g, '').trim();
  if (!raw) return '';
  if (/^https?:\/\//i.test(raw)) {
    let url;
    try {
      url = new URL(raw);
    } catch {
      return '';
    }
    const self = normalizeHost(host);
    if (self && isSelfHost(url.hostname.toLowerCase(), self)) return cut(url.pathname + url.search, 250);
    return cut(raw, 250);
  }
  return '';
}

/* ================================================================
 * 屏蔽词 / 敏感词自动拦截
 * ================================================================ */

function parseJsonSetting(key, fallback) {
  try {
    const v = JSON.parse(cfg(key));
    return v == null ? fallback : v;
  } catch {
    return fallback;
  }
}

function normalizeWordList(arr) {
  const out = [];
  const seen = new Set();
  if (Array.isArray(arr)) {
    for (const w of arr) {
      const lw = kwLower(w);
      if (lw && !seen.has(lw)) {
        seen.add(lw);
        out.push(lw);
      }
    }
  }
  return out;
}

function manualBlocks() {
  return normalizeWordList(parseJsonSetting('search_block', []));
}

function autoBlocks() {
  const raw = parseJsonSetting('search_block_auto', {});
  const out = {};
  if (Array.isArray(raw)) {
    for (const v of raw) {
      const w = kwLower(v);
      if (w) out[w] = '敏感词';
    }
  } else if (raw && typeof raw === 'object') {
    for (const [k, v] of Object.entries(raw)) {
      const w = kwLower(k);
      if (w) out[w] = normalizeKeyword(v) || '敏感词';
    }
  }
  return out;
}

function starList() {
  return normalizeWordList(parseJsonSetting('search_star', []));
}

/**
 * 自动识别屏蔽词：敏感词库（赌博 / 成人 / 违法）始终生效；
 * 广告引流 / 垃圾词受「屏蔽词自动识别」开关（auto_block）控制。
 * @returns {{cat:string, word:string, kind:string}|null}
 */
function autoDetect(kw) {
  const sens = sensitiveMatch(kw);
  if (sens) return { cat: sens.cat, word: sens.word, kind: 'sensitive' };
  if (!autoBlockEnabled()) return null;
  return spamMatch(kw);
}

function saveBlocks(manual, auto) {
  setCfg('search_block', JSON.stringify(normalizeWordList(manual)));
  setCfg('search_block_auto', JSON.stringify(auto || {}));
}

function saveStars(stars) {
  setCfg('search_star', JSON.stringify(normalizeWordList(stars)));
}

/** 展示用：兜底屏蔽词 + 已命中的自动识别记录（实际拦截由 autoDetect 实时规则判定） */
function blocklist() {
  const out = manualBlocks();
  const seen = new Set(out);
  for (const w of Object.keys(autoBlocks())) {
    if (!seen.has(w)) {
      seen.add(w);
      out.push(w);
    }
  }
  return out;
}

function blockDetail() {
  const manual = manualBlocks();
  const manualSet = new Set(manual);
  const auto = {};
  for (const [w, cat] of Object.entries(autoBlocks())) {
    if (!manualSet.has(w)) auto[w] = cat;
  }
  return { manual, auto };
}

function findBlockMatch(q, list) {
  const lower = kwLower(q);
  if (lower === '') return '';
  for (const w of list) {
    if (w === lower || lower.includes(w)) return w;
  }
  return '';
}

/** 是否命中屏蔽：自动识别（敏感词 / 广告引流 / 垃圾词）或兜底屏蔽词 */
function isBlocked(q, manualList) {
  if (autoDetect(q)) return true;
  return !!findBlockMatch(q, manualList || manualBlocks());
}

/** 把某个关键词的历史搜索记录全部标记为已屏蔽 */
function markSearchRowsBlocked(kwl) {
  const w = kwLower(kwl);
  if (!w) return 0;
  return stmt('UPDATE traffic_search SET blocked = 1 WHERE kw_lower = ? AND blocked <> 1').run(w).changes;
}

/** 按「包含即命中」同步历史搜索记录的隐藏状态 */
function resyncRows(word, blocked) {
  const w = kwLower(word);
  if (!w) return 0;
  if (blocked) {
    return stmt("UPDATE traffic_search SET blocked = 1 WHERE instr(kw_lower, ?) > 0 AND blocked <> 1")
      .run(w).changes;
  }
  const list = manualBlocks();
  const rows = stmt('SELECT DISTINCT kw_lower AS k FROM traffic_search WHERE blocked = 1 AND instr(kw_lower, ?) > 0')
    .all(w);
  let n = 0;
  const upd = stmt('UPDATE traffic_search SET blocked = 0 WHERE kw_lower = ? AND blocked <> 0');
  for (const row of rows) {
    if (!row.k || isBlocked(row.k, list)) continue;
    n += upd.run(row.k).changes;
  }
  return n;
}

function kwSetStar(norm, val) {
  stmt('UPDATE traffic_kw SET star = ? WHERE norm = ?').run(val ? 1 : 0, norm);
}

/** 自动拦截一个敏感词：加入自动拦截词库、移出选题池与词库重点标记、隐藏历史记录 */
function autoBlock(word, cat = '敏感词') {
  if (!autoBlockEnabled()) return false;
  const w = kwLower(word);
  if (!w) return false;
  const auto = autoBlocks();
  const category = normalizeKeyword(cat) || '敏感词';
  const isNew = !Object.prototype.hasOwnProperty.call(auto, w);
  if (isNew) auto[w] = category;

  // 敏感词不应留在「有价值」选题池
  const stars = starList();
  const keptStars = stars.filter((s) => !(s.includes(w) || w.includes(s)));
  const starChanged = keptStars.length !== stars.length;

  if (isNew || starChanged) {
    setCfg('search_block_auto', JSON.stringify(auto));
    if (starChanged) {
      saveStars(keptStars);
      stmt("UPDATE traffic_kw SET star = 0 WHERE star <> 0 AND instr(norm, ?) > 0").run(w);
    }
  }
  // 只在首次识别时回同步历史记录；重复命中同一规则不再反复扫表
  if (isNew) resyncRows(w, true);
  return isNew;
}

/** 扫描现有未屏蔽搜索记录，按内置规则自动识别并拦截（含升级后的规则补扫） */
function autoSweep() {
  if (!autoBlockEnabled()) return 0;
  const rows = stmt('SELECT DISTINCT kw_lower AS k FROM traffic_search WHERE blocked = 0').all();
  let n = 0;
  for (const row of rows) {
    if (!row.k) continue;
    const hit = autoDetect(row.k);
    if (!hit) continue;
    autoBlock(hit.word, hit.cat);
    markSearchRowsBlocked(row.k);
    n += 1;
  }
  return n;
}

/** 搜索词「有价值 / 屏蔽 / 取消屏蔽」操作 */
function flagSearch(kwRaw, flag) {
  const kw = normalizeKeyword(kwRaw);
  const kwl = kwLower(kw);
  if (!kwl) throw new Error('关键词为空');
  const stars = starList();
  let blocks = manualBlocks();
  const auto = autoBlocks();

  if (flag === 'star') {
    const hit = autoDetect(kw);
    if (hit) throw new Error(`「${kw}」命中敏感词或自动识别规则（${hit.cat}），不能标记为有价值`);
    if (!stars.includes(kwl)) stars.push(kwl);
    let needUnblock = false;
    if (blocks.includes(kwl)) {
      blocks = blocks.filter((w) => w !== kwl);
      needUnblock = true;
    }
    if (Object.prototype.hasOwnProperty.call(auto, kwl)) {
      delete auto[kwl];
      setCfg('search_block_auto', JSON.stringify(auto));
      needUnblock = true;
    }
    saveBlocks(blocks, auto);
    saveStars(stars);
    kwlibEnsure(kw, kwl, 'manual');
    stmt('UPDATE traffic_kw SET star = 1, status = 0 WHERE norm = ?').run(kwl);
    if (needUnblock) resyncRows(kwl, false);
    return { message: `已把「${kw}」标记为有价值，可优先据此写文章` };
  }
  if (flag === 'unstar') {
    saveStars(stars.filter((w) => w !== kwl));
    kwSetStar(kwl, 0);
    return { message: `已取消「${kw}」的有价值标记` };
  }
  if (flag === 'block') {
    if (!blocks.includes(kwl)) blocks.push(kwl);
    saveBlocks(blocks, auto);
    saveStars(stars.filter((w) => w !== kwl));
    resyncRows(kwl, true);
    kwSetStar(kwl, 0);
    return { message: `已屏蔽「${kw}」（自定义兜底）：不再记录该词，搜索结果拦截接口也会返回屏蔽` };
  }
  if (flag === 'unblock') {
    blocks = blocks.filter((w) => w !== kwl);
    const wasAuto = Object.prototype.hasOwnProperty.call(auto, kwl);
    if (wasAuto) {
      delete auto[kwl];
      setCfg('search_block_auto', JSON.stringify(auto));
    }
    saveBlocks(blocks, auto);
    saveStars(stars);
    resyncRows(kwl, false);
    return {
      message: wasAuto
        ? `已移除自动识别记录「${kw}」（自动识别规则仍然生效，同类搜索会继续被拦截）`
        : `已移除兜底屏蔽词「${kw}」，相关历史搜索记录已恢复显示`,
    };
  }
  throw new Error('未知操作');
}

/** 清空自动识别记录，并恢复仅由自动识别隐藏的历史搜索记录（规则本身继续生效） */
function clearAutoBlocks() {
  const had = Object.keys(autoBlocks()).length;
  setCfg('search_block_auto', '{}');
  const manual = manualBlocks();
  const rows = stmt('SELECT DISTINCT kw_lower AS k FROM traffic_search WHERE blocked = 1').all();
  let restored = 0;
  const upd = stmt('UPDATE traffic_search SET blocked = 0 WHERE kw_lower = ? AND blocked <> 0');
  for (const row of rows) {
    if (!row.k || findBlockMatch(row.k, manual)) continue;
    restored += upd.run(row.k).changes;
  }
  return {
    had,
    restored,
    message: `已清空自动识别记录（${had} 个）并恢复被隐藏的历史搜索 ${restored} 条；自动识别规则仍然生效，新搜索会继续自动拦截`,
  };
}

/* ================================================================
 * 关键词词库
 * ================================================================ */

const KW_CATEGORIES = ['民间故事', '志怪灵异', '爱情情感', '历史人物', '童话儿童', '幽默搞笑', '职场社会', '文化知识', '未分类'];

// 顺序敏感：志怪灵异优先于民间故事，避免「鬼故事」被归到民间故事
const CATEGORY_RULES = [
  ['志怪灵异', ['聊斋', '志怪', '鬼', '灵异', '恐怖', '惊悚', '悬疑', '凶宅', '僵尸', '妖怪', '阴间', '阎王', '诡异', '怪谈', '午夜', '诡事']],
  ['民间故事', ['民间故事', '民间传说', '传说', '神话', '民俗', '乡土', '老故事', '村里', '老人讲', '故事会', '民间', '故事大全']],
  ['爱情情感', ['爱情', '情感', '恋爱', '婚姻', '婆媳', '夫妻', '离婚', '相亲', '暗恋', '前任', '家庭', '亲情', '母亲', '父亲', '闺蜜', '彩礼', '再婚', '女人', '男人']],
  ['历史人物', ['历史', '皇帝', '三国', '唐朝', '明朝', '清朝', '古代', '将军', '名人', '野史', '战争', '王朝', '皇宫', '宰相', '水浒', '西游记', '红楼梦', '封神']],
  ['童话儿童', ['童话', '儿童', '睡前', '宝宝', '小朋友', '幼儿园', '寓言', '绘本', '儿歌', '亲子', '小学生']],
  ['幽默搞笑', ['搞笑', '笑话', '幽默', '段子', '沙雕', '爆笑', '趣事', '囧事']],
  ['职场社会', ['职场', '上班', '打工', '创业', '老板', '同事', '社会', '人情', '邻里', '农村', '城市', '人情世故']],
  ['文化知识', ['成语', '典故', '诗词', '名著', '文化', '传统', '节日', '习俗', '生肖', '风水', '国学', '对联', '谜语', '歇后语']],
];

function categorize(kw) {
  const lower = kwLower(kw);
  if (!lower) return '未分类';
  for (const [cat, words] of CATEGORY_RULES) {
    for (const w of words) {
      if (lower.includes(w.toLowerCase())) return cat;
    }
  }
  return '未分类';
}

function titleIdeas(kw, cat, zero = 0) {
  const k = String(kw || '');
  let out;
  switch (cat) {
    case '志怪灵异': out = [`民间灵异故事：${k}`, `关于${k}的诡异传说`]; break;
    case '民间故事': out = [`${k}的民间传说`, `${k}故事全集`]; break;
    case '爱情情感': out = [`${k}的情感故事`, `一个关于${k}的真实故事`]; break;
    case '历史人物': out = [`${k}的历史故事`, `野史里的${k}`]; break;
    case '童话儿童': out = [`${k}的睡前故事`, `${k}童话故事`]; break;
    case '幽默搞笑': out = [`${k}的搞笑故事`, `关于${k}的笑话段子`]; break;
    case '职场社会': out = [`${k}的职场故事`, `身边人的${k}故事`]; break;
    case '文化知识': out = [`${k}背后的故事与典故`, `关于${k}的民间说法`]; break;
    default: out = [`${k}的故事`, `关于${k}的民间故事`]; break;
  }
  if (Number(zero) > 0) out.push('站内暂无相关内容，建议优先创作');
  return out;
}

/** 词库自动入库上限：防止公开搜索接口被灌入海量垃圾词导致后台卡顿/膨胀 */
function kwlibAutoMax() {
  const n = Number(process.env.TRAFFIC_KWLIB_MAX);
  return Number.isFinite(n) && n > 0 ? Math.trunc(n) : 5000;
}

/** 词库写入：存在则累计次数，不存在则自动分类后新增 */
function kwlibUpsert(kwRaw, kwlRaw, zero = false, source = 'auto', now = nowSec()) {
  const kwl = kwLower(kwlRaw || kwRaw);
  if (!kwl) return false;
  const kw = normalizeKeyword(kwRaw);
  const z = zero ? 1 : 0;
  const existing = stmt('SELECT id FROM traffic_kw WHERE norm = ?').get(kwl);
  if (existing) {
    stmt('UPDATE traffic_kw SET hits = hits + 1, zero = zero + ?, last_time = ?, keyword = ? WHERE norm = ?').run(z, now, kw, kwl);
    return true;
  }
  if (source !== 'manual') {
    const total = Number(stmt('SELECT COUNT(*) AS c FROM traffic_kw').get().c) || 0;
    if (total >= kwlibAutoMax()) return false;
  }
  stmt(
    `INSERT INTO traffic_kw (keyword, norm, category, source, star, status, hits, zero, first_time, last_time, note)
     VALUES (?, ?, ?, ?, 0, 0, 1, ?, ?, ?, '')`
  ).run(kw, kwl, categorize(kw), source === 'manual' ? 'manual' : 'auto', z, now, now);
  return true;
}

/** 确保词库中存在该关键词（手工添加 / 标记重点时用）；已存在返回 false */
function kwlibEnsure(kwRaw, kwlRaw, source = 'manual', now = nowSec()) {
  const kw = normalizeKeyword(kwRaw);
  const kwl = kwLower(kwlRaw || kwRaw);
  if (!kwl) return false;
  const existing = stmt('SELECT id FROM traffic_kw WHERE norm = ?').get(kwl);
  if (existing) return false;
  stmt(
    `INSERT INTO traffic_kw (keyword, norm, category, source, star, status, hits, zero, first_time, last_time, note)
     VALUES (?, ?, ?, ?, 0, 0, 0, 0, ?, ?, '')`
  ).run(kw, kwl, categorize(kw), source === 'auto' ? 'auto' : 'manual', now, now);
  return true;
}

/** 从搜索记录回填词库（首次启用 / 升级时执行一次）：保留已有人工分类与状态，只校正累计次数 */
function kwlibRebuild() {
  const rows = stmt(
      `SELECT kw_lower AS kwl, MAX(keyword) AS kw, COUNT(*) AS hits,
              SUM(CASE WHEN results = 0 THEN 1 ELSE 0 END) AS zero,
              MIN(ts) AS ft, MAX(ts) AS lt
         FROM traffic_search WHERE blocked = 0 GROUP BY kw_lower`
    )
    .all();
  const stars = new Set(starList());
  const existsStmt = stmt('SELECT id FROM traffic_kw WHERE norm = ?');
  const updStmt = stmt('UPDATE traffic_kw SET hits = ?, zero = ?, first_time = ?, last_time = ?, star = ? WHERE norm = ?');
  const insStmt = stmt(
    `INSERT INTO traffic_kw (keyword, norm, category, source, star, status, hits, zero, first_time, last_time, note)
     VALUES (?, ?, ?, 'auto', ?, 0, ?, ?, ?, ?, '')`
  );
  let n = 0;
  const tx = db.transaction(() => {
    for (const r of rows) {
      if (!r.kwl) continue;
      const kw = r.kw || r.kwl;
      const star = stars.has(r.kwl) ? 1 : 0;
      const hits = Number(r.hits) || 0;
      const zero = Number(r.zero) || 0;
      if (existsStmt.get(r.kwl)) {
        updStmt.run(hits, zero, Number(r.ft) || 0, Number(r.lt) || 0, star, r.kwl);
      } else {
        insStmt.run(kw, r.kwl, categorize(kw), star, hits, zero, Number(r.ft) || 0, Number(r.lt) || 0);
      }
      n += 1;
    }
    for (const s of stars) {
      stmt('UPDATE traffic_kw SET star = 1 WHERE norm = ? AND star <> 1').run(s);
    }
  });
  tx();
  return n;
}

function addKwManual(kwRaw, catRaw) {
  const kw = normalizeKeyword(kwRaw);
  const kwl = kwLower(kw);
  if (!kwl) throw new Error('关键词为空');
  let cat = String(catRaw || '').trim();
  if (cat && !KW_CATEGORIES.includes(cat)) cat = '';
  const hit = autoDetect(kw);
  if (hit) {
    throw new Error(
      hit.kind === 'sensitive'
        ? '该词命中敏感词库（违法 / 成人 / 赌博等），不能加入词库'
        : `该词命中${hit.cat}自动识别规则，不能加入词库`
    );
  }
  if (findBlockMatch(kw, manualBlocks())) throw new Error('该词在兜底屏蔽词中，请先移除屏蔽再加入词库');
  const exists = stmt('SELECT id FROM traffic_kw WHERE norm = ?').get(kwl);
  kwlibEnsure(kw, kwl, 'manual');
  if (cat) stmt('UPDATE traffic_kw SET category = ? WHERE norm = ?').run(cat, kwl);
  if (exists) {
    return { message: `词库中已有「${kw}」${cat ? `，已把分类改为「${cat}」` : ''}`, existing: true };
  }
  const finalCat = cat || categorize(kw);
  return { message: `已加入词库：${kw}（分类：${finalCat}）`, existing: false, category: finalCat };
}

function setKwCat(kwRaw, catRaw) {
  const kwl = kwLower(kwRaw);
  if (!kwl) throw new Error('关键词为空');
  const cat = String(catRaw || '');
  if (!KW_CATEGORIES.includes(cat)) throw new Error('分类无效');
  const info = stmt('UPDATE traffic_kw SET category = ? WHERE norm = ?').run(cat, kwl);
  if (!info.changes) throw new Error('词库中不存在该关键词');
  return { message: `已把「${normalizeKeyword(kwRaw)}」的分类改为「${cat}」` };
}

function delKw(kwRaw) {
  const kwl = kwLower(kwRaw);
  if (!kwl) throw new Error('关键词为空');
  stmt('DELETE FROM traffic_kw WHERE norm = ?').run(kwl);
  return { message: `已从词库删除「${normalizeKeyword(kwRaw)}」（之后若再被搜索会重新入库）` };
}

function flagKw(kwRaw, flag) {
  const kw = normalizeKeyword(kwRaw);
  const kwl = kwLower(kw);
  if (!kwl) throw new Error('关键词为空');
  if (flag !== 'star' && !stmt('SELECT id FROM traffic_kw WHERE norm = ?').get(kwl)) {
    throw new Error('词库中不存在该关键词');
  }
  const stars = starList();
  if (flag === 'star' || flag === 'unstar') {
    if (flag === 'star') {
      const hit = autoDetect(kw);
      if (hit) {
        throw new Error(
          `「${kw}」${hit.kind === 'sensitive' ? '命中敏感词库（违法 / 成人 / 赌博等）' : `命中${hit.cat}自动识别规则`}，不能设为重点选题`
        );
      }
      if (findBlockMatch(kw, manualBlocks())) throw new Error(`「${kw}」在兜底屏蔽词中，请先移除屏蔽再设为重点选题`);
      if (!stars.includes(kwl)) stars.push(kwl);
      saveStars(stars);
      kwlibEnsure(kw, kwl, 'manual');
      stmt('UPDATE traffic_kw SET star = 1, status = 0 WHERE norm = ?').run(kwl);
      return { message: `已把「${kw}」设为重点选题` };
    }
    saveStars(stars.filter((s) => s !== kwl));
    stmt('UPDATE traffic_kw SET star = 0 WHERE norm = ?').run(kwl);
    return { message: `已取消「${kw}」的重点选题标记` };
  }
  const map = {
    write: [1, '已标记为已写，已移出待写选题'],
    unwrite: [0, '已恢复为待写'],
    ignore: [2, '已忽略，不再出现在发文方向'],
    unignore: [0, '已恢复为待写'],
  };
  if (!map[flag]) throw new Error('未知操作');
  const [status, text] = map[flag];
  if (flag === 'ignore') {
    stmt('UPDATE traffic_kw SET status = 2, star = 0 WHERE norm = ?').run(kwl);
    saveStars(stars.filter((s) => s !== kwl));
  } else {
    stmt('UPDATE traffic_kw SET status = ? WHERE norm = ?').run(status, kwl);
  }
  return { message: `${text}：${kw}` };
}

/* ================================================================
 * 访问写入：去重 / 会话归属 / 停留补齐 / 地域 / 隐私
 * ================================================================ */

let stmtKeyRow, stmtLastRow, stmtInsertLog, stmtEventInsert;
function prepareTrafficStmts() {
  stmtKeyRow = stmt('SELECT id, uvid, ts, url, js, key, session, seq FROM traffic_log WHERE key = ? ORDER BY id DESC LIMIT 1');
  stmtLastRow = stmt('SELECT id, ts, url, session, seq, uvid, js, key FROM traffic_log WHERE uvid = ? ORDER BY id DESC LIMIT 1');
  stmtInsertLog = stmt(
    `INSERT INTO traffic_log
      (ts, day, hour, ip, uvid, url, title, ua, ua_type, bot_name, browser, os, device,
       source_type, source_name, referer, region, session, seq, dwell, scroll, js, key, ref_kw)
     VALUES
      (@ts, @day, @hour, @ip, @uvid, @url, @title, @ua, @ua_type, @bot_name, @browser, @os, @device,
       @source_type, @source_name, @referer, @region, @session, @seq, 0, 0, @js, @key, @ref_kw)`
  );
  stmtEventInsert = stmt(
    'INSERT INTO traffic_event (ts, day, type, uvid, session, page, target, ip) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
  );
}

/**
 * 写入一次访问。ctx:
 *   time(秒), ua, uat, bot, ip, uvid, url, title, referer, srctype, srcname, refkw, key, js(0|1)
 * @returns {{id:number, key:string, session:string, seq:number}|null}
 */
function writeVisit(ctx) {
  if (!ctx || typeof ctx !== 'object') return null;
  const now = Number(ctx.time) || nowSec();
  const uvid = String(ctx.uvid || '');
  if (!uvid) return null;
  const url = cut(ctx.url || '', 250);
  let key = String(ctx.key || '').replace(/[^a-zA-Z0-9]/g, '').slice(0, 16);
  if (!key) key = newKey(16);
  const isJs = ctx.js ? 1 : 0;
  const uat = String(ctx.uat || 'human');
  const isHuman = uat === 'human';

  // 1) 同 key 采纳：同一访客 5 分钟内持同一 key 再来（JS arrive 认领 / 重复上报）
  const byKey = stmtKeyRow.get(key);
  if (byKey && byKey.uvid === uvid && now - byKey.ts <= 300) {
    if (isJs && Number(byKey.js) !== 1) stmt('UPDATE traffic_log SET js = 1 WHERE id = ?').run(byKey.id);
    return { id: byKey.id, key: byKey.key || key, session: '', seq: 0 };
  }

  // 2) 该访客最近一条记录：同 URL 去重 / JS 采纳刚刚写入的行
  const last = stmtLastRow.get(uvid);
  const dedupe = cfgBool('dedupe');
  const dedupeSecs = Math.max(1, cfgInt('dedupe_secs', 60));
  if (last) {
    const delta = now - last.ts;
    const sameUrl = last.url === url;
    let adopt = false;
    if (delta >= -5 && sameUrl) {
      if (dedupe && delta <= dedupeSecs) adopt = true;
      else if (isJs && Number(last.js) !== 1 && delta <= 120) adopt = true;
    }
    if (adopt) {
      const nextJs = isJs ? 1 : Number(last.js);
      stmt('UPDATE traffic_log SET js = ?, key = ? WHERE id = ?').run(nextJs, isJs ? key : last.key, last.id);
      return { id: last.id, key: isJs ? key : last.key, session: last.session || '', seq: Number(last.seq) || 0 };
    }
  }

  // 3) 会话归属（仅真人）：同一访客 30 分钟内连续浏览属于同一会话
  let session = '';
  let seq = 0;
  let prevId = 0;
  let prevDelta = 0;
  if (isHuman) {
    const gap = 1800;
    if (last && last.session && last.ts <= now && now - last.ts <= gap) {
      session = last.session;
      seq = (Number(last.seq) || 0) + 1;
      prevId = last.id;
      prevDelta = Math.max(0, now - last.ts);
    } else {
      session = crypto.createHash('md5').update(newKey(16) + uvid + now).digest('hex');
      seq = 1;
    }
  }

  // 4) 地域（真实 IP 解析，先于隐私处理）与入库 IP
  if (isJs) key = newKey(16);
  const rawIp = String(ctx.ip || '');
  let region = '';
  try {
    region = geoEnabled() ? geo.lookup(rawIp) : '';
  } catch {
    region = '';
  }
  const storedIp = privacyIp(rawIp);
  const ua = String(ctx.ua || '');

  const row = {
    ts: now,
    day: dayKey(now),
    hour: hourOf(now),
    ip: storedIp,
    uvid,
    url,
    title: cut(ctx.title || '', 250),
    ua: cut(ua, 250),
    ua_type: uat,
    bot_name: cut(ctx.bot || '', 48),
    browser: isHuman ? cut(parseBrowser(ua), 48) : '-',
    os: isHuman ? cut(parseOs(ua), 48) : '-',
    device: isHuman ? cut(parseDevice(ua), 16) : '-',
    source_type: String(ctx.srctype || 'direct'),
    source_name: cut(ctx.srcname || '', 48),
    referer: cut(ctx.referer || '', 250),
    region,
    session,
    seq,
    js: isJs,
    key,
    ref_kw: cut(ctx.refkw || '', 60),
  };
  let newId = 0;
  const tx = db.transaction(() => {
    const info = stmtInsertLog.run(row);
    if (prevId > 0 && prevDelta > 0) {
      stmt('UPDATE traffic_log SET dwell = ? WHERE id = ? AND dwell = 0').run(Math.min(1800, prevDelta), prevId);
    }
    return Number(info.lastInsertRowid) || 0;
  });
  try {
    newId = tx();
  } catch (err) {
    newId = 0;
  }
  if (!newId) {
    const chk = stmt('SELECT id FROM traffic_log WHERE key = ? AND uvid = ? ORDER BY id DESC LIMIT 1').get(key, uvid);
    if (!chk) return null;
    newId = chk.id;
  }
  markTodayRollupDirty();
  return { id: newId, key, session, seq };
}

/* ================================================================
 * 搜索记录
 * ================================================================ */

/**
 * 记录一条真人搜索。
 * @param {{kw:string, results?:number|null, page?:number, vid?:string, ua?:string, uaType?:string, ip?:string, time?:number}} p
 * @returns {{ok:boolean, keyword?:string, skipped?:string, blocked?:boolean, autoBlocked?:boolean, word?:string, category?:string}}
 */
function recordSearch(p) {
  const kw = normalizeKeyword(p && p.kw);
  const kwl = kwLower(kw);
  if (!kwl) return { ok: false, skipped: 'empty' };
  const page = Math.max(1, Math.trunc(Number(p.page) || 1));
  if (page > 1) return { ok: false, skipped: 'page' };

  const ua = String(p.ua == null ? '' : p.ua);
  const parsed = p.uaType ? { uaType: String(p.uaType) } : parseUa(ua);
  if (parsed.uaType !== 'human') return { ok: false, skipped: 'bot' };
  if (findBlockMatch(kw, manualBlocks())) return { ok: false, skipped: 'blocked', blocked: true };

  const hit = autoDetect(kw);
  if (hit) {
    const autoBlocked = autoBlock(hit.word, hit.cat);
    markSearchRowsBlocked(kwl);
    return {
      ok: false,
      skipped: hit.kind === 'sensitive' ? 'sensitive' : 'blocked',
      blocked: true,
      autoBlocked,
      word: hit.word,
      category: hit.cat,
    };
  }

  const time = Number(p.time) || nowSec();
  const ip = String(p.ip || '');
  const uvid = sanitizeVid(p.vid) || fallbackUvid(ip, ua);
  const dup = stmt('SELECT 1 AS x FROM traffic_search WHERE uvid = ? AND kw_lower = ? AND ts > ? LIMIT 1').get(uvid, kwl, time - 60);
  if (dup) return { ok: false, skipped: 'dup' };

  let results = -1;
  if (p.results !== null && p.results !== undefined && p.results !== '' && Number.isFinite(Number(p.results))) {
    results = Math.max(0, Math.trunc(Number(p.results)));
  }
  stmt(
    `INSERT INTO traffic_search (keyword, kw_lower, ts, day, hour, ip, uvid, ua_type, page, results, blocked)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'human', ?, ?, 0)`
  ).run(kw, kwl, time, dayKey(time), hourOf(time), privacyIp(ip), uvid, page, results);
  try {
    kwlibUpsert(kw, kwl, results === 0, 'auto', time);
  } catch (err) {
    console.warn('[traffic] 词库写入失败:', err.message);
  }
  return { ok: true, keyword: kw, results };
}

/**
 * 供站点 / 主题在搜索前调用：返回该词是否应被拦截（命中自动识别规则或兜底屏蔽词）。
 * 命中时会顺便记录识别结果并隐藏对应历史记录。
 * 公开接口只返回是否拦截与粗粒度原因，不回传命中的具体规则词 / 分类，避免暴露屏蔽词库。
 */
function searchCheck(q) {
  const kw = normalizeKeyword(q);
  if (!kw) return { blocked: false, reason: null };
  const manualHit = findBlockMatch(kw, manualBlocks());
  if (manualHit) return { blocked: true, reason: 'block' };
  const hit = autoDetect(kw);
  if (hit) {
    autoBlock(hit.word, hit.cat);
    markSearchRowsBlocked(kwLower(kw));
    return {
      blocked: true,
      reason: hit.kind === 'sensitive' ? 'sensitive' : 'auto',
    };
  }
  return { blocked: false, reason: null };
}

/* ================================================================
 * 埋点入口（beacon）
 * ================================================================ */

function resolveHost(input, req) {
  let h = normalizeHost(input && input.h);
  if (!h) {
    // 流量默认站点 = 「友链设置」里的博客主域名
    const siteUrl = getSetting('owner_url', '');
    h = normalizeHost(siteUrl || '');
  }
  if (!h) {
    const origin = (req && req.headers && req.headers.origin) || '';
    if (origin) h = normalizeHost(origin);
  }
  if (!h) h = normalizeHost((req && req.headers && req.headers.host) || '');
  return h;
}

function beaconCtx(input, req) {
  const ua = String((req && req.headers && req.headers['user-agent']) || '');
  const { botName, uaType } = parseUa(ua);
  const ip = clientIp(req);
  const host = resolveHost(input, req);
  const url = normUrl(input && input.u, host) || '/';
  const title = cut(input && input.t, 250);
  const referer = refClean(input && input.r, host);
  const { type, name } = parseSource(referer, host);
  return {
    time: nowSec(),
    ua,
    uat: uaType,
    bot: botName,
    ip,
    uvid: visitorId(input && input.vid, req, ip, ua),
    url,
    title,
    referer,
    srctype: type,
    srcname: name,
    refkw: refKeyword(referer),
    key: String((input && input.k) || '').replace(/[^a-zA-Z0-9]/g, '').slice(0, 16),
    js: 1,
  };
}

/** 处理埋点请求体：{ a: 'arrive' | 'engage' | 'event' | 'search', ... } */
function beaconHandle(input, req) {
  const data = input && typeof input === 'object' ? input : {};
  const action = String(data.a || '');
  const enabled = trafficEnabled();
  // 关闭统计后所有埋点动作（浏览 / 停留 / 事件 / 搜索）一律不再写入
  if (!enabled && (action === 'arrive' || action === 'engage' || action === 'event' || action === 'search')) {
    return { ok: false, e: 'off' };
  }

  if (action === 'arrive') {
    const ctx = beaconCtx(data, req);
    if (ctx.uat !== 'human' && !cfgBool('track_bot')) return { ok: false, e: 'bot' };
    const res = writeVisit(ctx);
    if (!res) return { ok: false };
    return { ok: true, k: res.key, id: res.id, s: res.session, q: res.seq };
  }

  if (action === 'engage') {
    const key = String(data.k || '').replace(/[^a-zA-Z0-9]/g, '').slice(0, 16);
    if (!key) return { ok: false, e: 'key' };
    const ua = String((req && req.headers && req.headers['user-agent']) || '');
    const ip = clientIp(req);
    const uvid = visitorId(data.vid, req, ip, ua);
    const row = stmtKeyRow.get(key);
    if (!row || row.uvid !== uvid) return { ok: false, e: 'nf' };
    const rawDwell = Number(data.d);
    const dwell = Number.isFinite(rawDwell) ? Math.max(0, Math.min(1800, Math.round(rawDwell / 1000))) : 0;
    const rawScroll = Number(data.s);
    const scroll = Number.isFinite(rawScroll) ? Math.max(0, Math.min(100, Math.round(rawScroll))) : 0;
    stmt('UPDATE traffic_log SET dwell = MAX(dwell, ?), scroll = MAX(scroll, ?), js = 1 WHERE id = ?').run(dwell, scroll, row.id);
    markTodayRollupDirty();
    return { ok: true };
  }

  if (action === 'event') {
    const type = String(data.e || '');
    if (type !== 'out' && type !== 'dl') return { ok: false, e: 'type' };
    const ua = String((req && req.headers && req.headers['user-agent']) || '');
    const ip = clientIp(req);
    const uvid = visitorId(data.vid, req, ip, ua);
    const host = resolveHost(data, req);
    const page = normUrl(data.u, host) || '/';
    const target = cut(cleanControls(data.t).trim(), 250);
    if (!target || !/^(https?:\/\/|\/)/i.test(target)) return { ok: false, e: 'target' };
    const last = stmtLastRow.get(uvid);
    const ts = nowSec();
    // 同一访客 30 秒内重复上报同一事件（外链/下载）直接去重，避免刷量灌表
    const dup = stmt(
      'SELECT 1 AS x FROM traffic_event WHERE uvid = ? AND type = ? AND page = ? AND target = ? AND ts > ? LIMIT 1'
    ).get(uvid, type, page, target, ts - 30);
    if (dup) return { ok: true, dedup: 1 };
    stmtEventInsert.run(ts, dayKey(ts), type, uvid, (last && last.session) || '', page, target, privacyIp(ip));
    return { ok: true };
  }

  if (action === 'search') {
    const ua = String((req && req.headers && req.headers['user-agent']) || '');
    const ip = clientIp(req);
    const res = recordSearch({
      kw: data.q,
      results: data.n,
      page: data.p,
      vid: data.vid,
      ua,
      ip,
      time: nowSec(),
    });
    return res;
  }

  return { ok: false, e: 'unknown' };
}

/* ================================================================
 * 日汇总 / 清理
 * ================================================================ */

// 今天的日汇总缓存：有新的访问明细 / 停留更新时置脏；脏了也最多每 TTL 重算一次，
// 避免访问量大时后台频繁切页反复全表扫描当天明细。
// 显式调用 rollupDay(今天)（维护任务 / 测试 / 推送）时会同步刷新缓存。
const ROLLUP_TODAY_TTL_MS = (() => {
  const raw = process.env.TRAFFIC_ROLLUP_TTL_MS;
  const v = raw === undefined || raw === '' ? 15000 : Number(raw);
  return Number.isFinite(v) && v >= 0 ? Math.trunc(v) : 15000;
})();
const todayRollup = { day: '', at: 0, dirty: true };

function markTodayRollupDirty() {
  todayRollup.dirty = true;
}

/** 数据被删除 / 清空后立即失效，下一次查询马上重算 */
function invalidateTodayRollup() {
  todayRollup.dirty = true;
  todayRollup.at = 0;
}

/** 保证今天的日汇总是最新的（脏标记 + 短 TTL 缓存）；返回是否真正执行了重算 */
function ensureTodayRollup() {
  const day = dayKey();
  const now = Date.now();
  if (todayRollup.day !== day) {
    todayRollup.day = day;
    todayRollup.at = 0;
    todayRollup.dirty = true;
  }
  if (!todayRollup.dirty) return false;
  if (todayRollup.at > 0 && now - todayRollup.at < ROLLUP_TODAY_TTL_MS) return false;
  rollupDay(day);
  return true;
}

function rollupDay(date) {
  const d = String(date || '');
  if (!validDay(d)) return null;
  const agg = stmt(
      `SELECT COUNT(*) AS pv,
              COALESCE(SUM(CASE WHEN ua_type = 'human' THEN 1 ELSE 0 END), 0) AS humans,
              COALESCE(SUM(CASE WHEN ua_type = 'spider' THEN 1 ELSE 0 END), 0) AS spider,
              COALESCE(SUM(CASE WHEN ua_type = 'ai' THEN 1 ELSE 0 END), 0) AS ai,
              COALESCE(SUM(CASE WHEN ua_type = 'scanner' THEN 1 ELSE 0 END), 0) AS scanner,
              COUNT(DISTINCT CASE WHEN session <> '' THEN session END) AS sessions,
              COALESCE(SUM(CASE WHEN session <> '' THEN dwell ELSE 0 END), 0) AS dwell
         FROM traffic_log WHERE day = ?`
    )
    .get(d);
  const pv = Number(agg.pv) || 0;
  const humans = Number(agg.humans) || 0;
  const spider = Number(agg.spider) || 0;
  const ai = Number(agg.ai) || 0;
  const scanner = Number(agg.scanner) || 0;
  const sessions = Number(agg.sessions) || 0;
  const dwell = Number(agg.dwell) || 0;

  const bounceRow = stmt(
      `SELECT COUNT(*) AS c FROM (
         SELECT session FROM traffic_log WHERE day = ? AND session <> '' GROUP BY session HAVING COUNT(*) = 1
       )`
    )
    .get(d);
  const bounces = Number(bounceRow.c) || 0;

  // UV / IP 只统计真人访客：蜘蛛与扫描器有独立计数，避免把爬虫算成访客
  const uvRow = stmt(
      `SELECT COUNT(DISTINCT uvid) AS uv,
              COUNT(DISTINCT CASE WHEN ip <> '' THEN ip END) AS ips
         FROM traffic_log WHERE day = ? AND ua_type = 'human'`
    )
    .get(d);
  const uv = Number(uvRow.uv) || 0;
  const ips = Number(uvRow.ips) || 0;

  const tx = db.transaction(() => {
    stmt('DELETE FROM traffic_uvday WHERE date = ?').run(d);
    if (pv > 0) {
      stmt(
        "INSERT INTO traffic_uvday (date, uvid, ip, pv) SELECT ?, uvid, MAX(ip), COUNT(*) FROM traffic_log WHERE day = ? AND ua_type = 'human' AND uvid <> '' GROUP BY uvid"
      ).run(d, d);
    }
    stmt('DELETE FROM traffic_daily WHERE date = ?').run(d);
    stmt(
      `INSERT INTO traffic_daily (date, pv, uv, humans, spider, ai, scanner, sessions, bounces, dwell, ips)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(d, pv, uv, humans, spider, ai, scanner, sessions, bounces, dwell, ips);
  });
  tx();

  if (d === dayKey()) {
    todayRollup.day = d;
    todayRollup.at = Date.now();
    todayRollup.dirty = false;
  }
  return { date: d, pv, uv, humans, spider, ai, scanner, sessions, bounces, dwell, ips };
}

/** 补算缺失的历史日汇总，最多补 maxDays 天 */
function rollupCatchup(maxDays = 3) {
  const limit = Math.max(1, Math.trunc(Number(maxDays) || 3));
  const minRow = stmt('SELECT MIN(day) AS d FROM traffic_log').get();
  const minD = (minRow && minRow.d) || '';
  if (!minD) return 0;
  const today = dayKey();
  const yest = shiftDay(today, -1);
  const maxRow = stmt('SELECT MAX(date) AS d FROM traffic_daily').get();
  const last = (maxRow && maxRow.d) || '';
  if (last && last >= yest) return 0;
  let start = last && last >= minD ? shiftDay(last, 1) : minD;
  if (start > yest) return 0;
  let n = 0;
  while (start <= yest && n < limit) {
    rollupDay(start);
    n += 1;
    start = shiftDay(start, 1);
  }
  return n;
}

function dailyRow(date) {
  return stmt('SELECT * FROM traffic_daily WHERE date = ?').get(String(date || '')) || null;
}

/** 区间汇总：只读日汇总表 + uvday，不扫原始明细 */
function overviewRange(start, end) {
  const row = stmt(
      `SELECT COALESCE(SUM(pv), 0) AS pv, COALESCE(SUM(humans), 0) AS human,
              COALESCE(SUM(spider), 0) AS spider, COALESCE(SUM(ai), 0) AS ai,
              COALESCE(SUM(scanner), 0) AS scanner, COALESCE(SUM(sessions), 0) AS sessions,
              COALESCE(SUM(bounces), 0) AS bounces, COALESCE(SUM(dwell), 0) AS dwell
         FROM traffic_daily WHERE date BETWEEN ? AND ?`
    )
    .get(start, end);
  const uvRow = stmt(
      `SELECT COUNT(DISTINCT uvid) AS uv,
              COUNT(DISTINCT CASE WHEN ip <> '' THEN ip END) AS ip
         FROM traffic_uvday WHERE date BETWEEN ? AND ?`
    )
    .get(start, end);
  return {
    pv: Number(row.pv) || 0,
    uv: Number(uvRow.uv) || 0,
    ip: Number(uvRow.ip) || 0,
    human: Number(row.human) || 0,
    spider: Number(row.spider) || 0,
    ai: Number(row.ai) || 0,
    scanner: Number(row.scanner) || 0,
    sessions: Number(row.sessions) || 0,
    bounces: Number(row.bounces) || 0,
    dwell: Number(row.dwell) || 0,
  };
}

/** 每天一次：清理超过保留期的原始明细（分批删除；日汇总永久保留） */
/** 分批删除 cutDay 之前的明细（日志 / 事件 / 搜索记录），返回三张表各自删除条数 */
function purgeDetailsBefore(cutDay) {
  const purge = (sql, maxBatches) => {
    let removed = 0;
    const del = stmt(sql);
    for (let i = 0; i < maxBatches; i += 1) {
      const n = del.run(cutDay).changes;
      removed += n;
      if (n < 5000) break;
    }
    return removed;
  };
  return {
    logs: purge('DELETE FROM traffic_log WHERE id IN (SELECT id FROM traffic_log WHERE day < ? LIMIT 5000)', 40),
    events: purge('DELETE FROM traffic_event WHERE id IN (SELECT id FROM traffic_event WHERE day < ? LIMIT 5000)', 20),
    searches: purge('DELETE FROM traffic_search WHERE id IN (SELECT id FROM traffic_search WHERE day < ? LIMIT 5000)', 20),
  };
}

function autoClean() {
  const days = cfgInt('retain_days', 90);
  if (days <= 0) return { skipped: true, removed: 0 };
  const today = dayKey();
  if (cfg('last_clean') === today) return { skipped: true, removed: 0 };
  const cutDay = shiftDay(today, -days);
  const out = purgeDetailsBefore(cutDay);
  setCfg('last_clean', today); // 清理成功后再记日期，失败下次维护会重试
  return { skipped: false, cutDay, removed: out.logs, events: out.events, searches: out.searches };
}

let maintenanceBusy = false;
let lastMaintenanceAt = 0;

/** 维护任务：补算日汇总 + 汇总今天 + 过期清理 + 日报推送/多站上报 */
async function maintenance(opts = {}) {
  if (maintenanceBusy) return { busy: true };
  const now = nowSec();
  if (!opts.force && now - lastMaintenanceAt < 60) return { skipped: true };
  maintenanceBusy = true;
  lastMaintenanceAt = now;
  const out = { ok: true };
  try {
    const total = stmt('SELECT COUNT(*) AS c FROM traffic_log').get().c;
    if (Number(total) > 0) {
      out.catchup = rollupCatchup(3);
      rollupDay(dayKey(now));
      out.clean = autoClean();
      await afterRollupPush();
    }
  } catch (err) {
    console.warn('[traffic] 维护任务失败:', err.message);
    out.error = err.message;
  } finally {
    maintenanceBusy = false;
  }
  return out;
}

/* ================================================================
 * 后台查询
 * ================================================================ */

function resolveRange(q = {}) {
  const today = dayKey();
  const { range, start, end } = resolveDayRange(q, {
    today,
    allowed: ['today', 'yesterday', '7d', '30d', 'all', 'custom'],
    fallback: 'today',
    rangeDays: { '7d': 7, '30d': 30 },
    allStart: '1970-01-01',
    allEnd: today,
  });
  let label;
  if (range === 'today') label = `今天 ${today}`;
  else if (range === 'yesterday') label = `昨天 ${start}`;
  else if (range === '7d') label = '近 7 天';
  else if (range === '30d') label = '近 30 天';
  else if (range === 'all') label = '全部';
  else label = `${start} ~ ${end}`;
  return { range, start, end, label };
}

function kpiDerived(kpi) {
  const sessions = kpi.sessions;
  return {
    ...kpi,
    bounceRate: sessions > 0 ? Math.round((kpi.bounces / sessions) * 1000) / 10 : null,
    avgDwell: sessions > 0 ? Math.round(kpi.dwell / sessions) : null,
    avgPages: sessions > 0 ? Math.round((kpi.human / sessions) * 100) / 100 : null,
    avgDwellText: sessions > 0 ? fmtDuration(Math.round(kpi.dwell / sessions)) : '—',
  };
}

function overview(q = {}) {
  const { range, start, end, label } = resolveRange(q);
  // 汇总前确保日汇总覆盖到昨天；今天的汇总按脏标记 + 短缓存按需重算
  rollupCatchup(400);
  ensureTodayRollup();
  const kpi = kpiDerived(overviewRange(start, end));

  const prev = { pv: 0, uv: 0 };
  if (start !== '1970-01-01') {
    const span = diffDays(start, end) + 1;
    if (span >= 1 && span <= 3660) {
      const p = overviewRange(shiftDay(start, -span), shiftDay(start, -1));
      prev.pv = p.pv;
      prev.uv = p.uv;
    }
  }

  // 24 小时分布
  const hours = new Array(24).fill(0);
  const hourRows = stmt('SELECT hour AS h, COUNT(*) AS pv, COUNT(DISTINCT uvid) AS uv, COUNT(DISTINCT CASE WHEN ip <> \'\' THEN ip END) AS ip FROM traffic_log WHERE day BETWEEN ? AND ? GROUP BY hour')
    .all(start, end);
  const hourMap = new Map();
  for (const r of hourRows) {
    const h = Number(r.h);
    if (h >= 0 && h < 24) {
      hourMap.set(h, r);
      hours[h] = Number(r.pv) || 0;
    }
  }

  // 趋势：单日按小时，多日按天（日汇总补齐缺失日期为 0）
  const trend = [];
  let trendMode = 'day';
  if (start === end) {
    trendMode = 'hour';
    const today = dayKey();
    const endHour = end === today ? hourOf() : 23;
    let hasData = false;
    for (let h = 0; h <= endHour; h += 1) {
      const r = hourMap.get(h) || null;
      const pv = r ? Number(r.pv) || 0 : 0;
      if (pv > 0) hasData = true;
      trend.push({
        d: String(h).padStart(2, '0'),
        label: `${h}时`,
        pv,
        uv: r ? Number(r.uv) || 0 : 0,
        ip: r ? Number(r.ip) || 0 : 0,
      });
    }
    if (!hasData) trend.length = 0;
  } else {
    const dayRows = stmt('SELECT date AS d, pv, uv, ips AS ip FROM traffic_daily WHERE date BETWEEN ? AND ? ORDER BY date ASC')
      .all(start, end);
    const span = diffDays(start, end);
    if (span >= 0 && span <= 120) {
      const map = new Map(dayRows.map((r) => [r.d, r]));
      for (let i = 0; i <= span; i += 1) {
        const d = shiftDay(start, i);
        const r = map.get(d);
        trend.push({
          d,
          label: d.slice(5),
          pv: r ? Number(r.pv) || 0 : 0,
          uv: r ? Number(r.uv) || 0 : 0,
          ip: r ? Number(r.ip) || 0 : 0,
        });
      }
    } else {
      for (const r of dayRows) {
        trend.push({ d: r.d, label: String(r.d).slice(5), pv: Number(r.pv) || 0, uv: Number(r.uv) || 0, ip: Number(r.ip) || 0 });
      }
    }
  }

  const sources = stmt(
      `SELECT source_type AS t, source_name AS n, COUNT(*) AS c FROM traffic_log
        WHERE day BETWEEN ? AND ? GROUP BY source_type, source_name ORDER BY c DESC`
    )
    .all(start, end);

  const tops = stmt(
      `SELECT url AS u, title AS t, COUNT(*) AS c FROM traffic_log
        WHERE day BETWEEN ? AND ? AND ua_type = 'human' GROUP BY url, title ORDER BY c DESC LIMIT 10`
    )
    .all(start, end);

  const bots = stmt(
      `SELECT bot_name AS n, ua_type AS t, COUNT(*) AS c FROM traffic_log
        WHERE day BETWEEN ? AND ? AND ua_type IN ('spider', 'ai', 'scanner')
        GROUP BY bot_name, ua_type ORDER BY c DESC LIMIT 15`
    )
    .all(start, end);

  return {
    range,
    start,
    end,
    label,
    kpi,
    prev,
    trend,
    trendMode,
    hours,
    sources,
    tops,
    bots,
    generatedAt: Date.now(),
  };
}

function sessions(q = {}) {
  const { range, start, end, label } = resolveRange(q);
  rollupCatchup(400);
  ensureTodayRollup();
  const kpi = kpiDerived(overviewRange(start, end));

  const entryPages = stmt(
      `SELECT url AS u, MAX(title) AS t, COUNT(*) AS c FROM traffic_log
        WHERE day BETWEEN ? AND ? AND ua_type = 'human' AND seq = 1
        GROUP BY url ORDER BY c DESC LIMIT 10`
    )
    .all(start, end);
  const exitPages = stmt(
      `SELECT l.url AS u, MAX(l.title) AS t, COUNT(*) AS c
         FROM traffic_log l
         INNER JOIN (
           SELECT session AS s, MAX(seq) AS m FROM traffic_log
            WHERE day BETWEEN ? AND ? AND session <> '' GROUP BY session
         ) x ON l.session = x.s AND l.seq = x.m
        GROUP BY l.url ORDER BY c DESC LIMIT 10`
    )
    .all(start, end);
  const dwellPages = stmt(
      `SELECT url AS u, MAX(title) AS t, COUNT(*) AS pv, ROUND(AVG(dwell)) AS avg_d, MAX(dwell) AS max_d
         FROM traffic_log WHERE day BETWEEN ? AND ? AND ua_type = 'human' AND dwell > 0
        GROUP BY url ORDER BY avg_d DESC, pv DESC LIMIT 10`
    )
    .all(start, end);
  const events = stmt(
      `SELECT type AS ty, target, COUNT(*) AS c, COUNT(DISTINCT uvid) AS uv FROM traffic_event
        WHERE day BETWEEN ? AND ? GROUP BY type, target ORDER BY c DESC LIMIT 15`
    )
    .all(start, end);
  const regions = stmt(
      `SELECT region AS r, COUNT(*) AS pv, COUNT(DISTINCT uvid) AS uv FROM traffic_log
        WHERE day BETWEEN ? AND ? AND ua_type = 'human' AND region <> ''
        GROUP BY region ORDER BY pv DESC LIMIT 12`
    )
    .all(start, end);

  return { range, start, end, label, kpi, entryPages, exitPages, dwellPages, events, regions };
}

function searchList(q = {}) {
  const { range, start, end, label } = resolveRange(q);
  let sf = String(q.sf || 'all');
  if (!['all', 'zero', 'star'].includes(sf)) sf = 'all';

  const agg = stmt(
    `SELECT COUNT(*) AS total, COUNT(DISTINCT kw_lower) AS kw,
            COALESCE(SUM(CASE WHEN results = 0 THEN 1 ELSE 0 END), 0) AS zero
       FROM traffic_search WHERE day BETWEEN ? AND ? AND blocked = 0`
  ).get(start, end);
  const stars = starList();
  const starSet = new Set(stars);
  const blocks = blocklist();
  const detail = blockDetail();

  // 筛选在 SQL 里做，避免先 LIMIT 300 再过滤导致筛选项缺行
  const baseSql = `SELECT MAX(keyword) AS kw, kw_lower AS kwl, COUNT(*) AS c, MAX(ts) AS last,
            COALESCE(SUM(CASE WHEN results = 0 THEN 1 ELSE 0 END), 0) AS zero
       FROM traffic_search WHERE day BETWEEN ? AND ? AND blocked = 0`;
  let rawRows = [];
  if (sf === 'star') {
    if (stars.length) {
      const marks = stars.map(() => '?').join(',');
      rawRows = stmt(
        `${baseSql} AND kw_lower IN (${marks}) GROUP BY kw_lower ORDER BY c DESC, last DESC LIMIT 200`
      ).all(start, end, ...stars);
    }
  } else if (sf === 'zero') {
    rawRows = stmt(
      `${baseSql} GROUP BY kw_lower
       HAVING COALESCE(SUM(CASE WHEN results = 0 THEN 1 ELSE 0 END), 0) > 0
       ORDER BY c DESC, last DESC LIMIT 200`
    ).all(start, end);
  } else {
    rawRows = stmt(`${baseSql} GROUP BY kw_lower ORDER BY c DESC, last DESC LIMIT 200`).all(start, end);
  }
  const rows = rawRows.map((r) => ({
    kw: r.kw,
    kwl: r.kwl,
    c: Number(r.c) || 0,
    last: Number(r.last) || 0,
    zero: Number(r.zero) || 0,
    star: starSet.has(r.kwl),
  }));

  const refKw = stmt(
      `SELECT ref_kw AS kw, COUNT(*) AS c FROM traffic_log
        WHERE day BETWEEN ? AND ? AND ref_kw <> '' GROUP BY ref_kw ORDER BY c DESC LIMIT 20`
    )
    .all(start, end);

  return {
    range,
    start,
    end,
    label,
    filter: sf,
    kpi: {
      total: Number(agg.total) || 0,
      kw: Number(agg.kw) || 0,
      zero: Number(agg.zero) || 0,
      star: stars.length,
    },
    rows,
    refKw,
    blockDetail: detail,
    blockTotal: blocks.length,
    autoBlockOn: autoBlockEnabled(),
  };
}

function kwlib(q = {}) {
  let ks = String(q.ks || 'all');
  if (!['all', 'todo', 'star', 'done', 'ignore'].includes(ks)) ks = 'all';
  let kc = String(q.kc || '');
  if (kc && !KW_CATEGORIES.includes(kc)) kc = '';

  // 屏蔽词（自动识别 + 兜底屏蔽）只做展示隐藏、不删库：
  // 解除屏蔽后词条连同历史次数自动回来，统计口径与发文方向也不会再推荐被屏蔽的词。
  const visible = [];
  let blocked = 0;
  for (const r of stmt('SELECT * FROM traffic_kw').all()) {
    if (isBlocked(r.norm || r.keyword)) blocked += 1;
    else visible.push(r);
  }

  const kpi = { total: visible.length, todo: 0, star: 0, done: 0, ignore: 0, zero: 0 };
  const catCounts = {};
  for (const r of visible) {
    const status = Number(r.status) || 0;
    if (status === 0) {
      kpi.todo += 1;
      if ((Number(r.zero) || 0) > 0) kpi.zero += 1;
    } else if (status === 1) {
      kpi.done += 1;
    } else if (status === 2) {
      kpi.ignore += 1;
    }
    if (r.star) kpi.star += 1;
    const cat = r.category || '';
    catCounts[cat] = (catCounts[cat] || 0) + 1;
  }

  // 与 SQL 排序等价：(star = 1) DESC, (zero * 5 + hits) DESC, last_time DESC
  const weight = (r) => (Number(r.zero) || 0) * 5 + (Number(r.hits) || 0);
  visible.sort(
    (a, b) =>
      (b.star ? 1 : 0) - (a.star ? 1 : 0) ||
      weight(b) - weight(a) ||
      (Number(b.last_time) || 0) - (Number(a.last_time) || 0)
  );

  const rows = visible
    .filter((r) => {
      const status = Number(r.status) || 0;
      if (ks === 'todo' && status !== 0) return false;
      if (ks === 'star' && !r.star) return false;
      if (ks === 'done' && status !== 1) return false;
      if (ks === 'ignore' && status !== 2) return false;
      if (kc && r.category !== kc) return false;
      return true;
    })
    .slice(0, 200);
  const top = visible
    .filter((r) => (Number(r.status) || 0) === 0)
    .slice(0, 10)
    .map((r) => ({
      ...r,
      ideas: titleIdeas(r.keyword, r.category, r.zero),
    }));

  return {
    kpi,
    rows,
    top,
    catCounts,
    categories: KW_CATEGORIES,
    filter: { ks, kc },
    blocked,
  };
}

function detail(q = {}) {
  const { range, start, end, label } = resolveRange(q);
  const pageSize = 30;
  const total = Number(stmt('SELECT COUNT(*) AS c FROM traffic_log WHERE day BETWEEN ? AND ?').get(start, end).c) || 0;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  let page = Math.max(1, Math.trunc(Number(q.page) || 1));
  if (page > totalPages) page = totalPages;
  const rows = stmt('SELECT * FROM traffic_log WHERE day BETWEEN ? AND ? ORDER BY ts DESC, id DESC LIMIT ? OFFSET ?')
    .all(start, end, pageSize, (page - 1) * pageSize);
  return { range, start, end, label, total, page, pageSize, totalPages, rows };
}

function csvCell(v) {
  let s = String(v == null ? '' : v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`; // 公式注入防护
  if (/[",\r\n]/.test(s)) s = `"${s.replace(/"/g, '""')}"`;
  return s;
}

/** 访问明细导出 CSV（分批按主键游标读取） */
function detailCsv(q = {}) {
  const { start, end } = resolveRange(q);
  const head = ['时间', '日期', '小时', 'IP', '访客标识', 'URL', '标题', 'UA类型', '机器人', '浏览器', '系统', '设备', '来源类型', '来源名称', 'Referer', '外站搜索词', '地区', '停留秒', '滚动%', 'JS'];
  const lines = [head.map(csvCell).join(',')];
  const batch = 3000;
  let cursor = null;
  for (let guard = 0; guard < 200; guard += 1) {
    let rows;
    if (cursor === null) {
      rows = stmt('SELECT * FROM traffic_log WHERE day BETWEEN ? AND ? ORDER BY id DESC LIMIT ?')
        .all(start, end, batch);
    } else {
      rows = stmt('SELECT * FROM traffic_log WHERE day BETWEEN ? AND ? AND id < ? ORDER BY id DESC LIMIT ?')
        .all(start, end, cursor, batch);
    }
    if (!rows.length) break;
    for (const r of rows) {
      lines.push(
        [
          fmtTime(r.ts), r.day, r.hour, r.ip, r.uvid, r.url, r.title, r.ua_type, r.bot_name,
          r.browser, r.os, r.device, r.source_type, r.source_name, r.referer, r.ref_kw,
          r.region, r.dwell, r.scroll, r.js,
        ]
          .map(csvCell)
          .join(',')
      );
      cursor = r.id;
    }
    if (rows.length < batch) break;
  }
  return '\uFEFF' + lines.join('\r\n') + '\r\n';
}

function bots(q = {}) {
  const { range, start, end, label } = resolveRange(q);
  const rows = stmt(
      `SELECT bot_name AS n, ua_type AS t, COUNT(*) AS c FROM traffic_log
        WHERE day BETWEEN ? AND ? AND ua_type IN ('spider', 'ai', 'scanner')
        GROUP BY bot_name, ua_type ORDER BY c DESC LIMIT 100`
    )
    .all(start, end);
  const totals = { pv: 0, human: 0, spider: 0, ai: 0, scanner: 0 };
  for (const r of stmt('SELECT ua_type AS t, COUNT(*) AS c FROM traffic_log WHERE day BETWEEN ? AND ? GROUP BY ua_type')
    .all(start, end)) {
    totals.pv += Number(r.c) || 0;
    if (Object.prototype.hasOwnProperty.call(totals, r.t)) totals[r.t] = Number(r.c) || 0;
  }
  return { range, start, end, label, rows, totals };
}

function peers(q = {}) {
  const query = { ...q };
  if (query.range === undefined || query.range === '') query.range = '7d';
  const { range, start, end, label } = resolveRange(query);
  const rows = stmt(
      `SELECT site, MAX(label) AS label, COUNT(*) AS days, MAX(date) AS last_date,
              SUM(pv) AS pv, SUM(uv) AS uv, SUM(humans) AS humans, SUM(sessions) AS sessions,
              SUM(bounces) AS bounces, SUM(dwell) AS dwell, SUM(spider) AS spider,
              SUM(ai) AS ai, SUM(scanner) AS scanner
         FROM traffic_peer WHERE date BETWEEN ? AND ? GROUP BY site ORDER BY pv DESC`
    )
    .all(start, end);
  const last = stmt('SELECT MAX(updated) AS u FROM traffic_peer').get();
  return { range, start, end, label, rows, updatedAt: last && last.u ? Number(last.u) : 0 };
}

function peerIngest(inp) {
  const data = inp && typeof inp === 'object' ? inp : {};
  const site = String(data.site || '').trim().toLowerCase().replace(/[^a-z0-9.\-_]/g, '').slice(0, 64);
  const date = String(data.date || '').trim();
  if (!site || !validDay(date)) throw new Error('site / date 无效');
  const label = cut(String(data.label || '').trim() || site, 100);
  const n = (k) => Math.max(0, Math.trunc(Number(data[k]) || 0));
  stmt(
    `INSERT INTO traffic_peer (site, date, label, pv, uv, humans, spider, ai, scanner, sessions, bounces, dwell, updated)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(site, date) DO UPDATE SET
       label = excluded.label, pv = excluded.pv, uv = excluded.uv, humans = excluded.humans,
       spider = excluded.spider, ai = excluded.ai, scanner = excluded.scanner,
       sessions = excluded.sessions, bounces = excluded.bounces, dwell = excluded.dwell, updated = excluded.updated`
  ).run(site, date, label, n('pv'), n('uv'), n('humans'), n('spider'), n('ai'), n('scanner'), n('sessions'), n('bounces'), n('dwell'), nowSec());
  return { ok: true, site, date };
}

/* ================================================================
 * 设置读写
 * ================================================================ */

function getSettings() {
  return {
    enabled: cfgBool('enabled'),
    dedupe: cfgBool('dedupe'),
    dedupe_secs: cfgInt('dedupe_secs', 60),
    track_bot: cfgBool('track_bot'),
    retain_days: cfgInt('retain_days', 90),
    ip_mode: ['mask', 'hash', 'none', 'full'].includes(cfg('ip_mode')) ? cfg('ip_mode') : 'mask',
    geo_enabled: cfgBool('geo_enabled'),
    auto_block: cfgBool('auto_block'),
    search_url: cfg('search_url'),
    site_label: cfg('site_label'),
    api_token: cfg('api_token'),
    webhook_enabled: cfgBool('webhook_enabled'),
    webhook_url: cfg('webhook_url'),
    webhook_type: cfg('webhook_type'),
    hub_url: cfg('hub_url'),
    hub_token: cfg('hub_token'),
    geo: geo.status(),
    version: VERSION,
  };
}

function toBool(v) {
  return v === true || v === 1 || v === '1' || v === 'true' || v === 'on';
}

function saveSettings(body = {}) {
  const has = (k) => Object.prototype.hasOwnProperty.call(body, k);
  for (const k of ['enabled', 'dedupe', 'track_bot', 'geo_enabled', 'auto_block', 'webhook_enabled']) {
    if (has(k)) setCfg(k, toBool(body[k]) ? '1' : '0');
  }
  if (has('dedupe_secs')) setCfg('dedupe_secs', String(Math.min(3600, Math.max(1, Math.trunc(Number(body.dedupe_secs)) || 60))));
  if (has('retain_days')) setCfg('retain_days', String(Math.min(3650, Math.max(0, Math.trunc(Number(body.retain_days)) || 0))));
  if (has('ip_mode')) setCfg('ip_mode', ['mask', 'hash', 'none', 'full'].includes(String(body.ip_mode)) ? String(body.ip_mode) : 'mask');
  if (has('search_url')) {
    const v = String(body.search_url || '').trim().slice(0, 250);
    setCfg('search_url', /^https?:\/\//i.test(v) || v.startsWith('/') ? v : '');
  }
  if (has('site_label')) setCfg('site_label', cut(normalizeKeyword(body.site_label), 60));
  if (has('webhook_type')) {
    const v = String(body.webhook_type || 'json');
    setCfg('webhook_type', ['json', 'wecom', 'dingtalk', 'feishu', 'serverchan', 'email'].includes(v) ? v : 'json');
  }
  for (const k of ['webhook_url', 'hub_url']) {
    if (!has(k)) continue;
    const v = String(body[k] || '').trim().slice(0, 250);
    setCfg(k, /^https?:\/\//i.test(v) ? v : '');
  }
  if (has('hub_token')) setCfg('hub_token', String(body.hub_token || '').trim().slice(0, 80));
  return getSettings();
}

function regenToken() {
  const token = randToken(16);
  setCfg('api_token', token);
  return { token, settings: getSettings() };
}

function clearData(scope) {
  if (scope === 'bot') {
    const removed = db.transaction(() => {
      const n = stmt("DELETE FROM traffic_log WHERE ua_type <> 'human'").run().changes;
      // 非真人日志已删除：日汇总的 pv 同步改为真人浏览数，避免历史 PV 仍包含已清掉的爬虫
      stmt('UPDATE traffic_daily SET pv = humans, spider = 0, ai = 0, scanner = 0').run();
      return n;
    })();
    invalidateTodayRollup();
    return { ok: true, removed, message: '已清空蜘蛛/爬虫记录（日汇总里的爬虫计数同步归零）' };
  }
  if (scope === 'old') {
    const days = cfgInt('retain_days', 90);
    if (days <= 0) return { ok: false, message: '自动清理天数设为 0，未执行' };
    const cutDay = shiftDay(dayKey(), -days);
    const out = purgeDetailsBefore(cutDay);
    return {
      ok: true,
      removed: out.logs,
      events: out.events,
      searches: out.searches,
      message: `已清理 ${cutDay} 之前的原始明细（日汇总趋势与历史 KPI 保留）`,
    };
  }
  if (scope === 'all') {
    db.transaction(() => {
      db.exec('DELETE FROM traffic_log; DELETE FROM traffic_daily; DELETE FROM traffic_uvday; DELETE FROM traffic_event;');
    })();
    invalidateTodayRollup();
    return { ok: true, message: '已清空全部访问明细、日汇总与互动事件（搜索词与关键词词库不受影响）' };
  }
  return { ok: false, message: '未知清理范围' };
}

/** 彻底清空流量数据（含搜索词、词库、多站），保留屏蔽词与设置 */
function resetAll() {
  db.transaction(() => {
    db.exec(`
      DELETE FROM traffic_log;
      DELETE FROM traffic_search;
      DELETE FROM traffic_kw;
      DELETE FROM traffic_daily;
      DELETE FROM traffic_uvday;
      DELETE FROM traffic_event;
      DELETE FROM traffic_peer;
    `);
    setCfg('search_star', '[]');
    setCfg('last_clean', '');
    setCfg('last_webhook', '');
    setCfg('last_webhook_try', '0');
    setCfg('last_hub', '');
    setCfg('last_hub_try', '0');
  })();
  invalidateTodayRollup();
  return { ok: true, message: '流量统计数据已全部清空' };
}

/* ================================================================
 * 日报推送 / 多站上报
 * ================================================================ */

function siteLabel() {
  const l = cfg('site_label');
  if (l) return l;
  return getSetting('owner_name', '') || normalizeHost(getSetting('owner_url', '')) || '站点';
}

function siteKey() {
  const fromLabel = hostOfUrl(cfg('site_label'));
  const h = fromLabel || normalizeHost(getSetting('owner_url', '')) || 'site';
  return h.replace(/[^a-z0-9.\-_]/g, '').slice(0, 64) || 'site';
}

async function httpPost(url, body, contentType = 'application/json', timeoutMs = 6000, extraHeaders = {}, depth = 0) {
  const target = String(url || '').trim();
  if (!/^https?:\/\//i.test(target)) return { ok: false, error: '推送地址无效（需 http/https）' };
  // 防 SSRF：Webhook / 中心站地址可配置，必须拒绝内网、回环与云元数据等保留地址；
  // 内网互推场景可设 ALLOW_PRIVATE_FETCH=1 放开。
  if (!feed.allowPrivateFetch()) {
    try {
      await feed.assertPublicHost(target);
    } catch (err) {
      return { ok: false, error: (err && err.message) || '推送地址被拒绝' };
    }
  }
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(target, {
      method: 'POST',
      headers: { 'content-type': contentType, 'user-agent': `beacon-monitor-traffic/${VERSION}`, ...extraHeaders },
      body,
      // 手动跟随重定向：每一跳都重新校验目标地址，防止 302 跳转到内网绕过检查
      redirect: 'manual',
      signal: ctrl.signal,
    });
    if ([301, 302, 303, 307, 308].includes(res.status)) {
      res.body?.cancel?.().catch(() => {});
      const loc = res.headers.get('location');
      if (!loc) return { ok: false, status: res.status, error: `HTTP ${res.status}` };
      if (depth >= 3) return { ok: false, error: '重定向次数过多' };
      let next;
      try {
        next = new URL(loc, target).toString();
      } catch {
        return { ok: false, error: '重定向地址不合法' };
      }
      return httpPost(next, body, contentType, timeoutMs, extraHeaders, depth + 1);
    }
    const text = await res.text().catch(() => '');
    if (res.status < 200 || res.status >= 300) {
      return { ok: false, status: res.status, error: `HTTP ${res.status}：${cut(text, 120)}` };
    }
    return { ok: true, status: res.status, text: cut(text, 500) };
  } catch (err) {
    const msg = err && err.name === 'AbortError' ? '请求超时' : `请求失败：${err.message}`;
    return { ok: false, error: msg };
  } finally {
    clearTimeout(timer);
  }
}

function reportText(date) {
  const row = dailyRow(date);
  if (!row) return '';
  const pv = Number(row.pv) || 0;
  const uv = Number(row.uv) || 0;
  const hum = Number(row.humans) || 0;
  const ses = Number(row.sessions) || 0;
  const bou = Number(row.bounces) || 0;
  const dw = Number(row.dwell) || 0;
  const br = ses > 0 ? Math.round((bou / ses) * 1000) / 10 : 0;
  const avg = ses > 0 ? Math.round(dw / ses) : 0;
  const lines = [];
  lines.push(`【${siteLabel()}】流量日报 ${date}`);
  lines.push(`浏览量(PV)：${pv}　独立访客(UV)：${uv}　真人浏览：${hum}`);
  lines.push(`会话：${ses}　跳出率：${br}%　平均停留：${fmtDuration(avg)}`);
  lines.push(`蜘蛛：${Number(row.spider) || 0}　AI爬虫：${Number(row.ai) || 0}　脚本扫描：${Number(row.scanner) || 0}`);
  const pages = stmt(
      `SELECT url AS u, MAX(title) AS t, COUNT(*) AS c FROM traffic_log
        WHERE day = ? AND ua_type = 'human' GROUP BY url ORDER BY c DESC LIMIT 3`
    )
    .all(date);
  if (pages.length) {
    lines.push('热门页面：' + pages.map((x) => `${x.t || x.u}（${Number(x.c) || 0}）`).join('、'));
  }
  const src = stmt(
      `SELECT source_name AS n, COUNT(*) AS c FROM traffic_log
        WHERE day = ? GROUP BY source_name ORDER BY c DESC LIMIT 3`
    )
    .all(date)
    .filter((x) => x.n);
  if (src.length) lines.push('主要来源：' + src.map((x) => `${x.n}（${Number(x.c) || 0}）`).join('、'));
  const kw = stmt(
      `SELECT MAX(keyword) AS k, COUNT(*) AS c FROM traffic_search
        WHERE day = ? AND blocked = 0 GROUP BY kw_lower ORDER BY c DESC LIMIT 3`
    )
    .all(date);
  if (kw.length) lines.push('站内热搜词：' + kw.map((x) => x.k).join('、'));
  return lines.join('\n');
}

async function webhookSend(date, force = false) {
  if (!force && !cfgBool('webhook_enabled')) return { ok: false, error: '未开启每日推送' };
  const type = ['json', 'wecom', 'dingtalk', 'feishu', 'serverchan', 'email'].includes(cfg('webhook_type'))
    ? cfg('webhook_type')
    : 'json';
  const url = cfg('webhook_url');
  if (type !== 'email' && !url) return { ok: false, error: '未填写推送地址' };
  if (!dailyRow(date)) {
    try {
      rollupDay(date);
    } catch {
      /* ignore */
    }
  }
  const row = dailyRow(date);
  const text = reportText(date);
  if (!row || !text || Number(row.pv) <= 0) return { ok: false, error: '没有可推送的汇总数据' };
  const site = siteLabel();
  if (type === 'email') {
    const subject = `【${site}】流量日报 ${date}`;
    const bodyLines = text.split('\n').slice(1).filter(Boolean);
    const html = `<div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI','PingFang SC','Microsoft YaHei',sans-serif;color:#1f2937;line-height:1.8;">
<div style="font-size:16px;font-weight:600;margin-bottom:10px;">${escHtml(subject)}</div>
<div style="font-size:14px;color:#374151;">${bodyLines.map(escHtml).join('<br>')}</div>
</div>`;
    const r = await require('./notify').sendMail({
      subject,
      text,
      html,
      headers: { 'X-Beacon-Event': 'traffic.daily' },
    });
    return r.ok ? { ok: true } : { ok: false, error: r.error || '邮件发送失败' };
  }
  if (type === 'wecom') {
    return httpPost(url, JSON.stringify({ msgtype: 'markdown', markdown: { content: text } }), 'application/json');
  }
  if (type === 'dingtalk') {
    return httpPost(url, JSON.stringify({ msgtype: 'markdown', markdown: { title: `${site}流量日报 ${date}`, text } }), 'application/json');
  }
  if (type === 'feishu') {
    return httpPost(url, JSON.stringify({ msg_type: 'text', content: { text } }), 'application/json');
  }
  if (type === 'serverchan') {
    const form = new URLSearchParams({ title: `${site}流量日报 ${date}`, desp: text }).toString();
    return httpPost(url, form, 'application/x-www-form-urlencoded');
  }
  const payload = {
    site: siteKey(),
    label: site,
    date,
    text,
    pv: Number(row.pv) || 0,
    uv: Number(row.uv) || 0,
    humans: Number(row.humans) || 0,
    sessions: Number(row.sessions) || 0,
    bounces: Number(row.bounces) || 0,
    dwell: Number(row.dwell) || 0,
    spider: Number(row.spider) || 0,
    ai: Number(row.ai) || 0,
    scanner: Number(row.scanner) || 0,
  };
  return httpPost(url, JSON.stringify(payload), 'application/json');
}

async function hubReport(date) {
  const url = cfg('hub_url');
  const token = cfg('hub_token');
  if (!url || !token) return { ok: false, error: '未配置中心站地址或令牌' };
  if (!dailyRow(date)) {
    try {
      rollupDay(date);
    } catch {
      /* ignore */
    }
  }
  const row = dailyRow(date);
  if (!row || Number(row.pv) <= 0) return { ok: false, error: '无汇总数据' };
  const payload = {
    site: siteKey(),
    label: siteLabel(),
    date,
    pv: Number(row.pv) || 0,
    uv: Number(row.uv) || 0,
    humans: Number(row.humans) || 0,
    spider: Number(row.spider) || 0,
    ai: Number(row.ai) || 0,
    scanner: Number(row.scanner) || 0,
    sessions: Number(row.sessions) || 0,
    bounces: Number(row.bounces) || 0,
    dwell: Number(row.dwell) || 0,
  };
  let target = url;
  if (!/action=/.test(target)) target += `${target.includes('?') ? '&' : '?'}action=ingest`;
  return httpPost(target, JSON.stringify(payload), 'application/json', 6000, { 'X-Traffic-Token': token });
}

/** 汇总出昨天的数据之后：按配置推送日报 / 上报中心站（失败每小时重试一次） */
async function afterRollupPush() {
  const y = shiftDay(dayKey(), -1);
  if (!dailyRow(y)) return { pushed: false };
  const now = nowSec();
  const out = { pushed: false };
  try {
    if (
      cfgBool('webhook_enabled') &&
      (cfg('webhook_url') || cfg('webhook_type') === 'email') &&
      cfg('last_webhook') !== y
    ) {
      if (now - (cfgInt('last_webhook_try', 0) || 0) >= 3600) {
        setCfg('last_webhook_try', now);
        const res = await webhookSend(y);
        if (res.ok) {
          setCfg('last_webhook', y);
          out.webhook = true;
          out.pushed = true;
        }
      }
    }
    if (cfg('hub_url') && cfg('hub_token') && cfg('last_hub') !== y) {
      if (now - (cfgInt('last_hub_try', 0) || 0) >= 3600) {
        setCfg('last_hub_try', now);
        const res = await hubReport(y);
        if (res.ok) {
          setCfg('last_hub', y);
          out.hub = true;
          out.pushed = true;
        }
      }
    }
  } catch (err) {
    out.error = err.message;
  }
  return out;
}

/* ================================================================
 * 开放接口（令牌校验）
 * ================================================================ */

function sha256(s) {
  return crypto.createHash('sha256').update(String(s)).digest();
}

function tokenOk(token) {
  const configured = String(cfg('api_token') || '');
  const given = String(token || '');
  if (!configured || !given) return false;
  return crypto.timingSafeEqual(sha256(given), sha256(configured));
}

function publicApi(action, params = {}, token = '') {
  if (!tokenOk(token)) {
    const err = new Error('令牌无效');
    err.status = 401;
    throw err;
  }
  const q = params || {};
  const act = String(action || '');
  if (act === 'ping') {
    return { ok: true, version: VERSION, site: siteLabel(), time: nowSec() };
  }
  if (act === 'overview') {
    const o = overview({ range: q.range, start: q.start, end: q.end });
    return { ok: true, ...o };
  }
  if (act === 'daily') {
    const { range, start, end, label } = resolveRange({ range: q.range || '30d', start: q.start, end: q.end });
    rollupCatchup(400);
    const rows = stmt('SELECT date, pv, uv, humans, spider, ai, scanner, sessions, bounces, dwell, ips FROM traffic_daily WHERE date BETWEEN ? AND ? ORDER BY date ASC')
      .all(start, end);
    return { ok: true, range, start, end, label, rows };
  }
  if (act === 'pages') {
    const { range, start, end, label } = resolveRange({ range: q.range || '30d', start: q.start, end: q.end });
    const limit = Math.min(100, Math.max(1, Math.trunc(Number(q.limit) || 20)));
    const rows = stmt(
        `SELECT url AS u, MAX(title) AS t, COUNT(*) AS pv, COUNT(DISTINCT uvid) AS uv
           FROM traffic_log WHERE day BETWEEN ? AND ? AND ua_type = 'human'
          GROUP BY url ORDER BY pv DESC LIMIT ?`
      )
      .all(start, end, limit);
    return { ok: true, range, start, end, label, rows };
  }
  if (act === 'sources') {
    const { range, start, end, label } = resolveRange({ range: q.range || '30d', start: q.start, end: q.end });
    const rows = stmt('SELECT source_type AS t, source_name AS n, COUNT(*) AS c FROM traffic_log WHERE day BETWEEN ? AND ? GROUP BY source_type, source_name ORDER BY c DESC')
      .all(start, end);
    return { ok: true, range, start, end, label, rows };
  }
  if (act === 'bots') return { ok: true, ...bots(q) };
  if (act === 'search') {
    const r = searchList({ range: q.range, start: q.start, end: q.end, sf: q.sf });
    return { ok: true, range: r.range, start: r.start, end: r.end, label: r.label, kpi: r.kpi, rows: r.rows, refKw: r.refKw };
  }
  if (act === 'keywords') {
    const r = kwlib({ ks: q.ks, kc: q.kc });
    return { ok: true, kpi: r.kpi, rows: r.rows, top: r.top, filter: r.filter, blocked: r.blocked };
  }
  if (act === 'sessions') return { ok: true, ...sessions(q) };
  if (act === 'ingest') {
    return { ok: true, ...peerIngest(q) };
  }
  const err = new Error('未知 action');
  err.status = 400;
  throw err;
}

/* ================================================================
 * 初始化：自动识别历史搜索 / 首次启用时回填词库
 * ================================================================ */

// 规则升级后启动时自动扫描一次历史搜索记录，无需手动点「扫描」
function migrate() {
  migrateSchema();
  ensureSecrets();
  prepareTrafficStmts();
  // 规则升级后自动扫描历史搜索 / 首次启用时回填词库（幂等，由统一迁移入口调用）
try {
  if (autoBlockEnabled() && cfg('auto_rules_ver') !== AUTO_RULES_VERSION) {
    const swept = autoSweep();
    setCfg('auto_rules_ver', AUTO_RULES_VERSION);
    if (swept > 0) console.log(`[traffic] 自动识别已扫描历史搜索记录，拦截 ${swept} 个关键词`);
  }
} catch (err) {
  console.warn('[traffic] 自动识别历史扫描跳过:', err.message);
}

try {
  const hasKw = stmt('SELECT COUNT(*) AS c FROM traffic_search').get().c > 0;
  const kwCount = stmt('SELECT COUNT(*) AS c FROM traffic_kw').get().c;
  if (hasKw && kwCount === 0) {
    const n = kwlibRebuild();
    if (n > 0) console.log(`[traffic] 已从历史搜索记录回填词库 ${n} 个词`);
  }
} catch (err) {
  console.warn('[traffic] 词库回填跳过:', err.message);
}

}

module.exports = {
  migrate,
  VERSION,
  TZ_OFFSET_HOURS: CALENDAR.fixedOffsetHours !== null ? CALENDAR.fixedOffsetHours : 8,
  TIME_ZONE: CALENDAR.timeZone,
  // 识别与工具
  parseUa,
  parseBrowser,
  parseOs,
  parseDevice,
  parseSource,
  refKeyword,
  hostMatch,
  normalizeKeyword,
  kwLower,
  sensitiveMatch,
  sensitiveWords: SENSITIVE_WORDS,
  spamMatch,
  autoDetect,
  categories: KW_CATEGORIES,
  categorize,
  titleIdeas,
  privacyIp,
  clientIp,
  visitorId,
  sanitizeVid,
  normalizeHost,
  normUrl,
  refClean,
  cut,
  fmtDuration,
  dayKey,
  hourOf,
  shiftDay,
  validDay,
  // 配置
  ensureSecrets,
  getSettings,
  saveSettings,
  regenToken,
  // 采集
  writeVisit,
  beaconHandle,
  recordSearch,
  searchCheck,
  // 屏蔽词 / 词库
  blocklist,
  manualBlocks,
  autoBlocks,
  blockDetail,
  isBlocked,
  autoBlock,
  autoSweep,
  resyncRows,
  flagSearch,
  clearAutoBlocks,
  kwlibUpsert,
  kwlibEnsure,
  kwlibRebuild,
  addKwManual,
  setKwCat,
  delKw,
  flagKw,
  // 汇总与查询
  rollupDay,
  rollupCatchup,
  dailyRow,
  overviewRange,
  autoClean,
  maintenance,
  resolveRange,
  overview,
  sessions,
  searchList,
  kwlib,
  detail,
  detailCsv,
  bots,
  peers,
  peerIngest,
  // 推送与开放接口
  reportText,
  webhookSend,
  hubReport,
  afterRollupPush,
  tokenOk,
  publicApi,
  // 清理
  clearData,
  resetAll,
};
