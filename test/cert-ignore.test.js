'use strict';

// 独立数据目录：必须在 require 服务端模块之前设置（db.js 加载时就会打开数据库）
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');

const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-cert-ignore-'));
const NGINX_DIR = path.join(TMP_DIR, 'nginx');
fs.mkdirSync(NGINX_DIR);
fs.writeFileSync(
  path.join(NGINX_DIR, 'other.example.com.conf'),
  `server {
    listen 443 ssl;
    server_name www.other.example.com;
    root /var/www/other;
    ssl_certificate /tmp/other.pem;
  }\n`
);
fs.writeFileSync(
  path.join(NGINX_DIR, 'main.example.com.conf'),
  `server {
    listen 443 ssl;
    server_name www.main.example.com;
    root /var/www/main;
    ssl_certificate /tmp/main.pem;
  }\n`
);
process.env.DATA_DIR = TMP_DIR;
process.env.NGINX_HOST_DIR = NGINX_DIR;

require('../server/migrations').runMigrations();
const { db } = require('../server/db');
const certwatch = require('../server/certwatch');

test('忽略站点后不再巡检该站点，恢复后重新纳入，且能拿到站点配置来源', () => {
  const before = certwatch.targets();
  const other = before.find((t) => t.host === 'www.other.example.com');
  assert.ok(other, 'nginx 扫描到的 HTTPS 站点应进入巡检目标');
  assert.equal(other.monitor, null);
  assert.equal(other.site, true);
  assert.match(other.file, /other\.example\.com\.conf$/);

  assert.equal(certwatch.ignoreHost('bad host'), false);
  assert.equal(certwatch.ignoreHost('www.other.example.com'), true);
  assert.ok(certwatch.ignoredHosts().has('www.other.example.com'));

  const after = certwatch.targets().map((t) => t.host);
  assert.ok(!after.includes('www.other.example.com'));
  assert.ok(after.includes('www.main.example.com'));

  // includeIgnored 仍能看到站点来源（用于「已忽略的站点」列表展示）
  const all = certwatch.targets({ includeIgnored: true });
  assert.ok(all.some((t) => t.host === 'www.other.example.com'));

  assert.equal(certwatch.unignoreHost('www.other.example.com'), true);
  assert.equal(certwatch.unignoreHost('www.other.example.com'), false);
  assert.ok(certwatch.targets().map((t) => t.host).includes('www.other.example.com'));
});

test('监控中的域名即使被写入忽略名单也仍保留在巡检目标里', () => {
  db.prepare('INSERT INTO monitors (name, url, created_at) VALUES (?, ?, ?)').run(
    '站点监控',
    'https://mon.example.com/',
    Date.now()
  );
  certwatch.ignoreHost('mon.example.com');
  try {
    const target = certwatch.targets().find((t) => t.host === 'mon.example.com');
    assert.ok(target, '启用中的监控域名不应因忽略名单被跳过');
    assert.ok(target.monitor);
  } finally {
    certwatch.unignoreHost('mon.example.com');
  }
});

test('忽略名单只持久化合法域名，损坏的配置安全降级', () => {
  const { setSetting } = require('../server/db');
  setSetting('cert_ignored_hosts', '{bad json');
  assert.deepEqual([...certwatch.ignoredHosts()], []);
  assert.equal(certwatch.ignoreHost('www.other.example.com'), true);
  assert.deepEqual([...certwatch.ignoredHosts()], ['www.other.example.com']);
  certwatch.unignoreHost('www.other.example.com');
});
