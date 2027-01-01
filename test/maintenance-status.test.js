'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');

const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-maint-status-test-'));
process.env.DATA_DIR = TMP_DIR;

const db = require('../server/db');
require('../server/migrations').runMigrations();
const maintenance = require('../server/maintenance');
const { getStatus, invalidateStatusCache } = require('../server/status-service');
const { summarize } = require('../server/svg');

test.after(() => {
  try {
    fs.rmSync(TMP_DIR, { recursive: true, force: true });
  } catch (err) {
    /* Windows 下 SQLite 文件可能仍被占用，忽略 */
  }
});

test('维护窗口内：状态仍展示真实检测结果，维护只作叠加信息', async () => {
  const now = Date.now();
  const monitor = db.createMonitor({ name: '博客首页', url: 'http://127.0.0.1:9/', group_name: '站点' });
  db.saveCheck(monitor.id, { ts: now - 120000, ok: true, statusCode: 200, latency: 120 }, {});
  const win = maintenance.createWindow({
    title: '服务器迁移',
    scope: 'all',
    starts_at: now - 60000,
    ends_at: now + 3600000,
  });
  db.saveCheck(
    monitor.id,
    { ts: now - 30000, ok: true, statusCode: 200, latency: 150 },
    { inMaint: true }
  );

  invalidateStatusCache();
  const data = await getStatus();
  const item = data.groups.flatMap((g) => g.monitors).find((x) => x.id === monitor.id);

  assert.equal(item.status, 'up', '维护期内仍显示真实状态');
  assert.equal(item.rawStatus, 'up');
  assert.equal(item.maintenance.active, true);
  assert.equal(item.maintenance.title, '服务器迁移');
  assert.equal(item.maintenance.until, win.ends_at);
  assert.deepEqual(
    item.heartbeat.map((b) => b.maint),
    [false, true],
    '维护期心跳保留 maint 标记'
  );

  assert.equal(data.summary.up, 1);
  assert.equal(data.summary.down, 0);
  assert.equal(data.summary.unknown, 0);
  assert.equal(data.summary.maintenance, 1, 'maintenance 是叠加计数，不参与 up/down 划分');
  assert.equal(data.maintenanceWindows.length, 1);
  assert.equal(data.maintenanceWindows[0].title, '服务器迁移');
  assert.equal(data.maintenanceWindows[0].until, win.ends_at);
  assert.equal(data.maintenanceWindows[0].count, 1);
  assert.equal(data.groups[0].pending, 0);
  assert.equal(data.groups[0].maintenance, 1);

  // 徽章 / 摘要同样按真实状态输出
  const summary = summarize(db.listMonitors(true), null);
  assert.equal(summary.state, 'ok');
  assert.equal(summary.text, '所有业务正常');
  assert.equal(summary.maintenance, 1);

  // 单个监控的摘要也不再返回「计划维护」状态
  const single = summarize(db.listMonitors(true), monitor.id);
  assert.equal(single.state, 'ok');
  assert.equal(single.text, '运行正常');
});

test('维护期内站点真的异常：状态显示异常，而不是被维护覆盖', async () => {
  const now = Date.now();
  const monitor = db.listMonitors(true)[0];
  db.saveCheck(
    monitor.id,
    { ts: now - 10000, ok: false, statusCode: 503, latency: 80, error: 'HTTP 503' },
    { inMaint: true }
  );

  invalidateStatusCache();
  const data = await getStatus();
  const item = data.groups.flatMap((g) => g.monitors).find((x) => x.id === monitor.id);

  assert.equal(item.status, 'down');
  assert.equal(item.maintenance.active, true);
  assert.equal(data.summary.down, 1);
  assert.equal(data.summary.up, 0);
  assert.equal(data.summary.maintenance, 1);

  const summary = summarize(db.listMonitors(true), null);
  assert.equal(summary.state, 'down');
  assert.equal(summary.text, '1 项服务异常');
  assert.equal(summary.maintenance, 1);
});

test('维护窗口结束后：维护信息清空', async () => {
  const win = maintenance.listWindows()[0];
  maintenance.deleteWindow(win.id);

  invalidateStatusCache();
  const data = await getStatus();
  const item = data.groups.flatMap((g) => g.monitors)[0];

  assert.equal(item.maintenance, null);
  assert.equal(data.summary.maintenance, 0);
  assert.deepEqual(data.maintenanceWindows, []);
  assert.equal(item.status, 'down', '窗口结束后仍是真实状态');
});
