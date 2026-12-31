'use strict';

/** 流量统计路由：公开埋点、搜索拦截、令牌开放接口与前端脚本，以及后台管理接口 */

const path = require('path');
const express = require('express');
const engage = require('../engage');
const traffic = require('../traffic');
const { requireAdmin } = require('../auth');

const router = express.Router();
const trafficTextBody = express.text({ type: 'text/plain', limit: '16kb' });
const PUBLIC_DIR = path.join(__dirname, '..', '..', 'public');

// 埋点脚本用 sendBeacon 时是 text/plain，fetch 兜底时是 application/json，两种都接
function trafficBody(req) {
  const b = req.body;
  if (b && typeof b === 'object' && !Buffer.isBuffer(b)) return b;
  if (typeof b === 'string' && b) {
    try {
      const v = JSON.parse(b);
      return v && typeof v === 'object' ? v : {};
    } catch (err) {
      return {};
    }
  }
  return {};
}

// 写入后异步补算日汇总 / 清理过期明细 / 推送日报（模块内部已做节流与防重入）
function scheduleTrafficMaint() {
  setImmediate(() => {
    traffic.maintenance().catch((err) => console.warn('[traffic] 维护任务失败:', err.message));
  });
}

// 公开埋点：只接收计数与搜索词，不返回明细。
router.post('/api/t/beacon', trafficTextBody, (req, res) => {
  res.set('cache-control', 'no-store');
  let out = { ok: false };
  try {
    if (!engage.hitLimit(`tb:${traffic.clientIp(req)}`, 900)) {
      out = traffic.beaconHandle(trafficBody(req), req) || { ok: false };
      if (out && out.ok) scheduleTrafficMaint();
    }
  } catch (err) {
    console.warn('[traffic] 埋点记录失败:', err.message);
  }
  if (res.writableEnded || res.headersSent) return;
  res.json(out);
});

// 站内搜索前拦截检查（主题可选择调用）：只返回是否应拦截，不落库
router.post('/api/t/search-check', trafficTextBody, (req, res) => {
  res.set('cache-control', 'no-store');
  try {
    if (engage.hitLimit(`ts:${traffic.clientIp(req)}`, 600)) return res.json({ blocked: false, reason: null, word: '' });
    res.json(traffic.searchCheck(trafficBody(req).q));
  } catch (err) {
    res.json({ blocked: false, reason: null, word: '' });
  }
});

// 令牌开放接口：/api/t/api?action=overview|daily|pages|sources|bots|search|keywords|sessions|ingest&token=xxx
function trafficApi(req, res) {
  res.set('cache-control', 'no-store');
  const body = trafficBody(req);
  const params = Object.assign({}, req.query || {}, body);
  const action = params.action;
  const token = params.token || req.headers['x-traffic-token'] || req.headers['x-sgt-token'] || req.headers['x-api-token'] || '';
  delete params.token;
  delete params.action;
  try {
    const out = traffic.publicApi(action, params, String(token || ''));
    if (String(action) === 'ingest') scheduleTrafficMaint();
    res.json(out);
  } catch (err) {
    res.status(Number(err.status) || 400).json({ error: err.message || '请求失败' });
  }
}
router.get('/api/t/api', trafficApi);
router.post('/api/t/api', trafficTextBody, trafficApi);

// 前端埋点脚本（给 Hexo 静态博客引用）
router.get(['/t.js', '/traffic.js'], (req, res) => {
  res.set('content-type', 'application/javascript; charset=utf-8');
  res.set('cache-control', 'public, max-age=600');
  res.sendFile(path.join(PUBLIC_DIR, 'assets', 'traffic.js'));
});

// 后台接口统一包装：no-store + 错误转 JSON + 无 ok 字段时补 ok（登录校验在路由上用 requireAdmin）
function trafficAdmin(handler) {
  return (req, res) => {
    res.set('cache-control', 'no-store');
    Promise.resolve()
      .then(() => handler(req, res))
      .then((out) => {
        if (res.headersSent || res.writableEnded) return;
        if (out && typeof out === 'object' && !Array.isArray(out) && out.ok === undefined) out = { ok: true, ...out };
        res.json(out == null ? { ok: true } : out);
      })
      .catch((err) => {
        if (res.headersSent) return;
        res.status(Number(err && err.status) || 400).json({ error: (err && err.message) || '操作失败' });
      });
  };
}

router.get('/api/admin/traffic/overview', requireAdmin, trafficAdmin((req) => traffic.overview(req.query)));
router.get('/api/admin/traffic/sessions', requireAdmin, trafficAdmin((req) => traffic.sessions(req.query)));
router.get('/api/admin/traffic/search', requireAdmin, trafficAdmin((req) => traffic.searchList(req.query)));
router.get('/api/admin/traffic/kwlib', requireAdmin, trafficAdmin((req) => traffic.kwlib(req.query)));
router.get('/api/admin/traffic/detail', requireAdmin, trafficAdmin((req) => traffic.detail(req.query)));
router.get('/api/admin/traffic/bots', requireAdmin, trafficAdmin((req) => traffic.bots(req.query)));
router.get('/api/admin/traffic/peers', requireAdmin, trafficAdmin((req) => traffic.peers(req.query)));
router.get('/api/admin/traffic/settings', requireAdmin, trafficAdmin(() => traffic.getSettings()));

router.get('/api/admin/traffic/detail.csv', requireAdmin, (req, res) => {
  try {
    const csv = traffic.detailCsv(req.query);
    res.set('content-type', 'text/csv; charset=utf-8');
    res.set('content-disposition', `attachment; filename="traffic-${traffic.dayKey()}.csv"`);
    res.set('cache-control', 'no-store');
    res.send(csv);
  } catch (err) {
    res.status(400).json({ error: err.message || '导出失败' });
  }
});

const saveTrafficSettings = trafficAdmin((req) => traffic.saveSettings(trafficBody(req)));
router.put('/api/admin/traffic/settings', requireAdmin, saveTrafficSettings);
router.post('/api/admin/traffic/settings', requireAdmin, saveTrafficSettings);

router.post('/api/admin/traffic/token/regen', requireAdmin, trafficAdmin(() => traffic.regenToken()));

router.post('/api/admin/traffic/clear', requireAdmin, trafficAdmin((req) => traffic.clearData(String(trafficBody(req).scope || ''))));

router.post(
  '/api/admin/traffic/reset',
  requireAdmin,
  trafficAdmin((req) => {
    if (trafficBody(req).confirm !== 'RESET') throw new Error('请输入 RESET 确认清空全部流量数据');
    return traffic.resetAll();
  })
);

function trafficReportDate(body) {
  const d = String((body && body.date) || '');
  return traffic.validDay(d) ? d : traffic.shiftDay(traffic.dayKey(), -1);
}

router.post(
  '/api/admin/traffic/webhook-test',
  requireAdmin,
  trafficAdmin(async (req) => {
    const date = trafficReportDate(trafficBody(req));
    const r = await traffic.webhookSend(date, true);
    if (!r || !r.ok) throw new Error((r && r.error) || '推送失败');
    return { message: `测试推送成功（${date} 日报）`, status: r.status || 0 };
  })
);

router.post(
  '/api/admin/traffic/hub-test',
  requireAdmin,
  trafficAdmin(async (req) => {
    const date = trafficReportDate(trafficBody(req));
    const r = await traffic.hubReport(date);
    if (!r || !r.ok) throw new Error((r && r.error) || '上报失败');
    return { message: `已向中心站上报（${date}）`, status: r.status || 0 };
  })
);

router.post('/api/admin/traffic/search/flag', requireAdmin, trafficAdmin((req) => {
  const b = trafficBody(req);
  return traffic.flagSearch(b.kw, String(b.flag || ''));
}));

router.post('/api/admin/traffic/search/clear-auto', requireAdmin, trafficAdmin(() => traffic.clearAutoBlocks()));

router.post('/api/admin/traffic/auto-sweep', requireAdmin, trafficAdmin(() => {
  const n = traffic.autoSweep();
  return { message: n > 0 ? `已从历史搜索记录自动识别并拦截 ${n} 个关键词` : '历史搜索记录中没有新的可拦截词', count: n };
}));

router.post('/api/admin/traffic/kwlib/flag', requireAdmin, trafficAdmin((req) => {
  const b = trafficBody(req);
  return traffic.flagKw(b.kw, String(b.flag || ''));
}));

router.post('/api/admin/traffic/kwlib/cat', requireAdmin, trafficAdmin((req) => {
  const b = trafficBody(req);
  return traffic.setKwCat(b.kw, b.cat);
}));

router.post('/api/admin/traffic/kwlib/del', requireAdmin, trafficAdmin((req) => {
  const b = trafficBody(req);
  return traffic.delKw(b.kw);
}));

router.post('/api/admin/traffic/kwlib/add', requireAdmin, trafficAdmin((req) => {
  const b = trafficBody(req);
  return traffic.addKwManual(b.kw, b.cat);
}));

module.exports = router;
