'use strict';

/**
 * Beacon Monitor 入口（只做装配，不含业务路由实现）
 *
 * 启动顺序：
 *   1. 连接核心数据库并显式执行统一迁移（业务模块 require 时不再隐式建表）
 *   2. 加载 express / 全局中间件 / 跨域规则
 *   3. 按领域挂载 routes/* 路由模块
 *   4. 静态资源、404 与错误处理
 *   5. 启动调度器与周期维护任务、监听端口
 */

const path = require('path');
const express = require('express');

// 必须在加载其它业务模块（内部有顶层预编译语句）之前完成迁移
const db = require('./db');
require('./migrations').runMigrations();

const { trustProxy } = require('./ip-trust');
const scheduler = require('./scheduler');
const certwatch = require('./certwatch');
const discovery = require('./discovery');
const traffic = require('./traffic');
const friends = require('./friends');
const engage = require('./engage');
const indexPush = require('./index-push');
const friendInspect = require('./friend-inspect');
const weeklyReport = require('./weekly-report');

const PORT = Number(process.env.PORT) || 8080;
// 监听地址：install.sh 绑定域名后写 HOST=127.0.0.1（只让本机 nginx 反代访问）；
// 留空表示监听所有网卡（IP:端口 直接访问的场景）
const HOST = String(process.env.HOST || '').trim();
const PUBLIC_DIR = path.join(__dirname, '..', 'public');

const app = express();
app.disable('x-powered-by');
// 基础安全响应头：防 MIME 嗅探、点击劫持与 Referer 泄露
app.use((req, res, next) => {
  res.set('x-content-type-options', 'nosniff');
  res.set('x-frame-options', 'SAMEORIGIN');
  res.set('content-security-policy', "frame-ancestors 'self'");
  res.set('referrer-policy', 'strict-origin-when-cross-origin');
  res.set('permissions-policy', 'geolocation=(), microphone=(), camera=()');
  next();
});
// 访客 IP 自动识别：请求来自本机回环（nginx 等本机反代）才信任它传来的 XFF，
// 公网直连不信任，防伪造。两种部署形态零配置，详见 server/ip-trust.js
app.set('trust proxy', trustProxy);
app.use(express.json({ limit: '1mb' }));

// ---------- 跨域规则 ----------
// 公开只读接口允许外部页面（博客、README 徽章）跨域调用
const PUBLIC_API = [
  '/api/status',
  '/api/summary.json',
  '/api/badge.svg',
  '/api/dot.svg',
  '/api/status.js',
  '/api/e/counts',
  '/api/e/count.svg',
  '/api/e/friends.json',
  '/api/e/link.json',
  '/api/e/site-info',
  '/api/e/moments.json',
  '/api/e/maintenance.json',
  '/e.js',
  '/e/moments.js',
  '/e/apply.js',
  '/e/friends.js',
  '/dot.svg',
  '/s.js',
  '/status.js',
  '/status-widget.js',
  '/beacon.js',
  '/b.js',
  '/api/beacon.js',
];

// 公开写接口：只接收计数，不返回明细
const PUBLIC_WRITE = ['/api/e/collect', '/api/e/act', '/api/e/friend-apply'];
const TRAFFIC_PUBLIC = ['/api/t/beacon', '/api/t/search-check', '/api/t/api', '/t.js', '/traffic.js'];

function applyCors(res, allowPost) {
  res.set('access-control-allow-origin', '*');
  res.set('access-control-allow-methods', allowPost ? 'GET,POST,OPTIONS' : 'GET,HEAD,OPTIONS');
  res.set('access-control-allow-headers', 'content-type');
  res.set('access-control-max-age', '86400');
}

app.use(PUBLIC_API, (req, res, next) => {
  applyCors(res, false);
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});

app.use(PUBLIC_WRITE, (req, res, next) => {
  applyCors(res, true);
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});

app.use(TRAFFIC_PUBLIC, (req, res, next) => {
  applyCors(res, true);
  // 令牌接口除 query token 外也支持自定义请求头，预检需放行
  res.set('access-control-allow-headers', 'content-type, x-traffic-token, x-sgt-token, x-api-token');
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});

// ---------- 后台接口跨站写操作防护 ----------
// Cookie 为 SameSite=Lax，跨站请求本就不会带 Cookie；但同站点子域（如同一主域下的其它站点）
// 发起的请求仍会带 Cookie。写操作再校验 Origin，与当前 Host 不一致直接拒绝。
app.use('/api/admin', (req, res, next) => {
  if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return next();
  const origin = req.headers.origin;
  if (origin) {
    let originHost = '';
    try {
      originHost = new URL(origin).host;
    } catch {
      originHost = '';
    }
    if (originHost && originHost !== req.headers.host) {
      return res.status(403).json({ error: '跨站请求被拒绝' });
    }
  }
  next();
});

// ---------- 领域路由 ----------
app.use(require('./routes/public'));
app.use(require('./routes/admin-system'));
app.use(require('./routes/admin-monitors'));
app.use(require('./routes/maintenance'));
app.use(require('./routes/notify'));
app.use(require('./routes/engage'));
app.use(require('./routes/friends'));
app.use(require('./routes/traffic'));
app.use(require('./routes/content'));

// ---------- static ----------
app.use(
  express.static(PUBLIC_DIR, {
    extensions: ['html'],
    maxAge: '5m',
    // 后台页面是带登录态的入口，禁止共享缓存（CDN / 代理）缓存页面本身；
    // 友链预览页 / 朋友圈页是实时读取后台设置的壳页面（extensions:['html'] 会先命中静态中间件），
    // 同样不走 5 分钟静态缓存，保证改完设置刷新即可看到最新内容
    setHeaders(res, filePath) {
      const base = path.basename(filePath);
      if (base === 'admin.html') res.setHeader('Cache-Control', 'no-store');
      else if (base === 'friends.html' || base === 'moments.html') res.setHeader('Cache-Control', 'no-cache');
    },
  })
);
app.get('/admin', (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.sendFile(path.join(PUBLIC_DIR, 'admin.html'));
});
app.get('/moments', (req, res) => {
  res.set('Cache-Control', 'no-cache');
  res.sendFile(path.join(PUBLIC_DIR, 'moments.html'));
});
// 友链墙预览页：与博客里 <div data-friends data-apply> 同一份渲染脚本（/e/friends.js），
// 读取后台当前设置与已通过友链，改完头图 / 分组标准后直接打开本页看效果
app.get('/friends', (req, res) => {
  res.set('Cache-Control', 'no-cache');
  res.sendFile(path.join(PUBLIC_DIR, 'friends.html'));
});
app.get('/healthz', (req, res) => res.json({ ok: true, uptime: process.uptime() }));

app.use((req, res) => {
  if (req.path.startsWith('/api/')) return res.status(404).json({ error: '接口不存在' });
  res.status(404).sendFile(path.join(PUBLIC_DIR, '404.html'));
});

app.use((err, req, res, next) => {
  if (err && err.type === 'entity.too.large') return res.status(413).json({ error: '内容过大，图片请控制在 8MB 以内' });
  console.error('[error]', err);
  if (res.headersSent) return next(err);
  res.status(500).json({ error: '服务器内部错误' });
});

// ---------- 启动调度与周期维护任务 ----------
scheduler.start();
certwatch.start();
discovery.start();
// 内容自动化：新文章收录提交 / 友链自动巡检 / 运营周报
indexPush.start();
friendInspect.start();
weeklyReport.start();

// 每 12 小时清一次过期的历史数据：心跳 checks / 通知日志（db.cleanup）+ 访客明细（engage.cleanup）
function runDataRetentionCleanup() {
  const days = Number(db.getSetting('retention_days')) || 90;
  try {
    const removed = db.cleanup(days);
    if (removed) console.log(`[cleanup] 已清理过期心跳记录 ${removed} 条`);
  } catch (err) {
    console.warn('[cleanup] 心跳/通知日志清理失败:', err.message);
  }
  try {
    engage.cleanup(days);
  } catch (err) {
    console.warn('[stat] 清理失败:', err.message);
  }
  try {
    db.db.pragma('optimize'); // 大批删除后刷新 SQLite 查询统计信息（开销极低）
  } catch {
    /* ignore */
  }
}
// 启动 2 分钟后先清一次（升级后旧库心跳堆积可立即回收），之后每 12 小时一轮
setTimeout(runDataRetentionCleanup, 2 * 60 * 1000).unref?.();
const statCleanupTimer = setInterval(runDataRetentionCleanup, 12 * 3600 * 1000);
statCleanupTimer.unref?.();

// 流量统计：每 5 分钟补算一次日汇总、清理过期明细并推送日报
const trafficMaintTimer = setInterval(() => {
  traffic.maintenance().catch((err) => console.warn('[traffic] 定时维护失败:', err.message));
}, 5 * 60 * 1000);
trafficMaintTimer.unref?.();

// 友链 RSS：启动 1 分钟后先抓一轮，之后每 3 小时一次
const runFriendFetch = () => {
  friends
    .fetchAll()
    .then((result) => {
      if (result.busy) return;
      console.log(
        `[friend] 友圈抓取完成 ${result.ok}/${result.total}` +
          (result.failed ? `，失败 ${result.failed} 个` : '')
      );
    })
    .catch((err) => console.warn('[friend] 抓取失败:', err.message));
};
setTimeout(runFriendFetch, 60 * 1000).unref?.();
const friendTimer = setInterval(runFriendFetch, 3 * 3600 * 1000);
friendTimer.unref?.();

const server = HOST ? app.listen(PORT, HOST, onListening) : app.listen(PORT, onListening);

function onListening() {
  console.log(`\n🧭 Beacon Monitor 已启动: http://localhost:${PORT}`);
  console.log(`   管理后台: http://localhost:${PORT}/admin`);
  // 弱密码提示：未设置 ADMIN_PASSWORD 时 auth 模块已生成随机密码并写到数据目录
  const password = process.env.ADMIN_PASSWORD || '';
  if (!password) {
    console.warn('   ⚠️  未设置 ADMIN_PASSWORD，已使用随机密码（见上方 [auth] 输出或 data/admin-password.txt）');
  } else if (password === 'change-this-password' || password === 'admin123') {
    console.warn('   ⚠️  ADMIN_PASSWORD 还是默认弱密码，任何人都可能登录后台！');
    console.warn('   ⚠️  请编辑 .env 修改 ADMIN_PASSWORD 后执行 systemctl restart beacon-monitor 生效。');
  }
  console.log('');
}

function shutdown(signal) {
  console.log(`\n[${signal}] 正在优雅退出...`);
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 5000).unref();
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

module.exports = app;
