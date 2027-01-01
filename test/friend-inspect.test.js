'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');

const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-friend-inspect-'));
process.env.DATA_DIR = TMP_DIR;

require('../server/migrations').runMigrations();
const friendInspect = require('../server/friend-inspect');
const notify = require('../server/notify');

test.after(() => {
  /* 临时目录留给系统清理：SQLite 连接仍打开时 Windows 无法删除文件 */
});

test('issuesOf：无法访问 / 未互链 / 证书临期', () => {
  assert.deepEqual(
    friendInspect.issuesOf({ site_state: 'ok', mutual: 1, cert_days: 90 }, 14),
    []
  );
  const down = friendInspect.issuesOf({ site_state: 'down', site_error: 'HTTP 502', mutual: null, cert_days: null }, 14);
  assert.equal(down.length, 1);
  assert.equal(down[0].key, 'down');
  assert.match(down[0].text, /无法访问：HTTP 502/);

  const unlinked = friendInspect.issuesOf({ site_state: 'ok', mutual: 0, cert_days: 60 }, 14);
  assert.deepEqual(unlinked.map((i) => i.key), ['unlinked']);

  const cert = friendInspect.issuesOf({ site_state: 'ok', mutual: 1, cert_days: -2 }, 14);
  assert.equal(cert.length, 1);
  assert.equal(cert[0].key, 'cert');
  assert.match(cert[0].text, /已过期 2 天/);
  assert.match(friendInspect.issuesOf({ site_state: 'ok', mutual: 1, cert_days: 5 }, 14)[0].text, /仅剩 5 天/);
  // 未到阈值不算异常
  assert.deepEqual(friendInspect.issuesOf({ site_state: 'ok', mutual: 1, cert_days: 30 }, 14), []);
});

test('isNewIssue：只通知新出现的回归', () => {
  const nowCert = friendInspect.issuesOf({ site_state: 'ok', mutual: 1, cert_days: 10 }, 14)[0];
  assert.equal(friendInspect.isNewIssue({ site_state: 'ok', mutual: 1, cert_days: 20 }, null, nowCert, 14), true);
  assert.equal(friendInspect.isNewIssue({ site_state: 'ok', mutual: 1, cert_days: 10 }, null, nowCert, 14), false);
  // 上次没有证书数据（旧版本或首次扫描）→ 首次进入阈值内会提醒一次
  assert.equal(friendInspect.isNewIssue({ site_state: 'ok', mutual: 1, cert_days: null }, null, nowCert, 14), true);

  const down = friendInspect.issuesOf({ site_state: 'down', mutual: null }, 14)[0];
  assert.equal(friendInspect.isNewIssue({ site_state: 'ok', mutual: 1 }, null, down, 14), true);
  assert.equal(friendInspect.isNewIssue({ site_state: 'down', mutual: null }, null, down, 14), false);

  const unlinked = friendInspect.issuesOf({ site_state: 'ok', mutual: 0 }, 14)[0];
  assert.equal(friendInspect.isNewIssue({ site_state: 'ok', mutual: 1 }, null, unlinked, 14), true);
  // 原本就没互链的不反复提醒
  assert.equal(friendInspect.isNewIssue({ site_state: 'ok', mutual: 0 }, null, unlinked, 14), false);
  assert.equal(friendInspect.isNewIssue(null, null, unlinked, 14), false);
});

test('friend.alert 通知事件文案包含站点与原因', () => {
  const event = notify.buildEvent('friend.alert', {
    items: [
      { name: '张三的博客', url: 'https://zhangsan.example', text: '无法访问：请求超时' },
      { name: '李四小站', url: 'https://lisi.example', text: 'HTTPS 证书仅剩 5 天到期' },
    ],
    recovered: 1,
  });
  assert.equal(event.level, 'warn');
  assert.match(event.title, /发现 2 个异常/);
  assert.match(event.body, /张三的博客（https:\/\/zhangsan\.example）：无法访问：请求超时/);
  assert.match(event.body, /李四小站/);
  assert.match(event.body, /同期恢复：1 项/);
});

test('巡检配置读写与范围限制', () => {
  const cfg = friendInspect.saveConfig({ enabled: 0, hours: 9999, cert_alert_days: 0 });
  assert.equal(cfg.enabled, false);
  assert.equal(cfg.hours, 720);
  assert.equal(cfg.cert_alert_days, 1);
  const back = friendInspect.saveConfig({ enabled: 1, hours: 12, cert_alert_days: 21 });
  assert.equal(back.enabled, true);
  assert.equal(back.hours, 12);
  assert.equal(back.cert_alert_days, 21);
  const ov = friendInspect.overview();
  assert.equal(ov.stats.total, 0);
  assert.equal(ov.config.cert_alert_days, 21);
});
