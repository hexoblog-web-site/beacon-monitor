'use strict';

// 独立数据目录：必须在 require 服务端模块之前设置（db.js 加载时就会打开数据库）
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');

const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-cert-topo-'));
process.env.DATA_DIR = TMP_DIR;

require('../server/migrations').runMigrations();
const { certTopology, baseDomain, targets } = require('../server/certwatch');

test('证书结构：同指纹归为共享证书，其余为独立证书', () => {
  const topo = certTopology([
    { host: 'www.example.com', fingerprint: 'FP1', days: 89, expires_at: 1000, issuer: "Let's Encrypt" },
    { host: 'twikoo.example.com', fingerprint: 'FP1', days: 89, expires_at: 1000, issuer: "Let's Encrypt" },
    { host: 'api.example.com', fingerprint: 'FP2', days: 30, expires_at: 2000, issuer: 'ZeroSSL' },
    { host: 'broken.example.com', fingerprint: null, days: null, expires_at: null, issuer: null },
  ]);
  assert.equal(topo.shared.length, 1);
  assert.deepEqual(topo.shared[0].hosts, ['twikoo.example.com', 'www.example.com']);
  assert.equal(topo.shared[0].days, 89);
  assert.equal(topo.shared[0].issuer, "Let's Encrypt");
  assert.deepEqual(topo.separate, ['api.example.com']);
});

test('证书结构：各自独立时没有共享组，无指纹/无有效期不参与判断', () => {
  const topo = certTopology([
    { host: 'a.example.com', fingerprint: 'A', days: 10 },
    { host: 'b.example.com', fingerprint: 'B', days: 20 },
    { host: 'c.example.com', fingerprint: '', days: 30 },
    { host: 'd.example.com', fingerprint: 'A', days: null },
  ]);
  assert.equal(topo.shared.length, 0);
  assert.deepEqual(topo.separate, ['a.example.com', 'b.example.com']);
});

test('证书结构：空输入安全返回', () => {
  const topo = certTopology(null);
  assert.deepEqual(topo.shared, []);
  assert.deepEqual(topo.separate, []);
  assert.equal(topo.mode, 'single');
  assert.equal(topo.primary, '');
  assert.equal(topo.primary_source, 'none');
  assert.deepEqual(topo.projects, []);
  assert.deepEqual(topo.suggest, []);
});

test('主域名识别：同根域下优先 www，其余作为项目只统计不单独续签', () => {
  const topo = certTopology(
    [
      { host: 'www.manimblog.cn', fingerprint: 'FP1', days: 89 },
      { host: 'twikoo.manimblog.cn', fingerprint: 'FP1', days: 89 },
      { host: 'beacon.manimblog.cn', fingerprint: 'FP2', days: 60 },
    ],
    { statsHost: 'beacon.manimblog.cn' }
  );
  assert.equal(topo.mode, 'single');
  assert.equal(topo.root, 'manimblog.cn');
  assert.equal(topo.primary, 'www.manimblog.cn');
  assert.equal(topo.primary_source, 'www');
  assert.equal(topo.unified, false);
  assert.equal(topo.cert_count, 2);
  assert.equal(topo.project_count, 3);
  assert.deepEqual(topo.suggest, ['www.manimblog.cn', 'beacon.manimblog.cn', 'twikoo.manimblog.cn']);
  assert.deepEqual(
    topo.projects.map((p) => p.host),
    ['beacon.manimblog.cn', 'twikoo.manimblog.cn']
  );
  assert.ok(topo.projects.every((p) => p.same_root === true && p.renew === false));
  const twikoo = topo.projects.find((p) => p.host === 'twikoo.manimblog.cn');
  assert.equal(twikoo.group, 'shared');
  assert.deepEqual(twikoo.shared_with, ['www.manimblog.cn']);
});

test('证书统一：主根域下只有一张证书时 unified=true，covered 列出被主证书覆盖的域名', () => {
  const topo = certTopology([
    { host: 'www.example.com', fingerprint: 'FP1', days: 80 },
    { host: 'twikoo.example.com', fingerprint: 'FP1', days: 80 },
    { host: 'beacon.example.com', fingerprint: 'FP1', days: 80 },
  ]);
  assert.equal(topo.mode, 'single');
  assert.equal(topo.primary, 'www.example.com');
  assert.equal(topo.unified, true);
  assert.equal(topo.cert_count, 1);
  assert.deepEqual(topo.covered, ['www.example.com', 'twikoo.example.com', 'beacon.example.com']);
  assert.deepEqual(topo.missing, []);
});

test('多域名：同根域项目未统一时只统计不单独续签，其他根域站点单独续签', () => {
  const topo = certTopology(
    [
      { host: 'www.manimblog.cn', fingerprint: 'FP1', days: 89 },
      { host: 'twikoo.manimblog.cn', fingerprint: 'FP1', days: 89 },
      { host: 'beacon.manimblog.cn', fingerprint: 'FP2', days: 60 },
      { host: 'www.hexoblog.cn', fingerprint: 'FP3', days: 20 },
    ],
    { statsHost: 'beacon.manimblog.cn' }
  );
  assert.equal(topo.mode, 'multi');
  assert.equal(topo.root, 'manimblog.cn');
  assert.equal(topo.primary, 'www.manimblog.cn');
  assert.equal(topo.primary_source, 'www');
  assert.equal(topo.stats_host, 'beacon.manimblog.cn');
  assert.equal(topo.unified, false);
  assert.deepEqual(topo.missing, ['beacon.manimblog.cn']);
  assert.deepEqual(topo.others, ['www.hexoblog.cn']);
  assert.equal(topo.other_count, 1);
  assert.deepEqual(
    topo.projects.map((p) => p.host),
    ['beacon.manimblog.cn', 'twikoo.manimblog.cn', 'www.hexoblog.cn']
  );
  const beacon = topo.projects.find((p) => p.host === 'beacon.manimblog.cn');
  const twikoo = topo.projects.find((p) => p.host === 'twikoo.manimblog.cn');
  const other = topo.projects.find((p) => p.host === 'www.hexoblog.cn');
  assert.equal(beacon.renew, false);
  assert.equal(twikoo.renew, false);
  assert.equal(other.renew, true);
  assert.equal(other.same_root, false);
  assert.equal(other.root, 'hexoblog.cn');
});

test('多域名 + 已统一：同根域项目跟随主域名统一证书，其他站点仍可单独续签', () => {
  const topo = certTopology(
    [
      { host: 'www.manimblog.cn', fingerprint: 'FP1', days: 89 },
      { host: 'twikoo.manimblog.cn', fingerprint: 'FP1', days: 89 },
      { host: 'beacon.manimblog.cn', fingerprint: 'FP1', days: 89 },
      { host: 'www.hexoblog.cn', fingerprint: 'FP3', days: 20 },
    ],
    { statsHost: 'beacon.manimblog.cn' }
  );
  assert.equal(topo.mode, 'multi');
  assert.equal(topo.primary, 'www.manimblog.cn');
  assert.equal(topo.unified, true);
  assert.equal(topo.cert_count, 2);
  assert.deepEqual(topo.covered, ['www.manimblog.cn', 'twikoo.manimblog.cn', 'beacon.manimblog.cn']);
  assert.deepEqual(topo.missing, []);
  assert.deepEqual(topo.others, ['www.hexoblog.cn']);
  assert.deepEqual(
    topo.projects.map((p) => `${p.host}:${p.renew}`),
    ['beacon.manimblog.cn:false', 'twikoo.manimblog.cn:false', 'www.hexoblog.cn:true']
  );
});

test('主域名回退：没有 www 时取根域，根域也没有时取统计程序绑定域名', () => {
  const rootOnly = certTopology(
    [
      { host: 'example.com', fingerprint: 'A', days: 50 },
      { host: 'api.example.com', fingerprint: 'B', days: 40 },
    ],
    { statsHost: 'beacon.example.com' }
  );
  assert.equal(rootOnly.primary, 'example.com');
  assert.equal(rootOnly.primary_source, 'root');

  const apiOnly = certTopology(
    [
      { host: 'api.example.com', fingerprint: 'A', days: 50 },
      { host: 'beacon.example.com', fingerprint: 'B', days: 40 },
    ],
    { statsHost: 'beacon.example.com' }
  );
  assert.equal(apiOnly.primary, 'beacon.example.com');
  assert.equal(apiOnly.primary_source, 'stats');
});

test('根域切分：常见二级后缀与 IP / localhost 处理', () => {
  assert.equal(baseDomain('www.manimblog.cn'), 'manimblog.cn');
  assert.equal(baseDomain('a.b.example.com.cn'), 'example.com.cn');
  assert.equal(baseDomain('beacon.example.com'), 'example.com');
  assert.equal(baseDomain('127.0.0.1'), '');
  assert.equal(baseDomain('localhost'), '');
  assert.equal(baseDomain(''), '');
});

test('巡检目标：包含 nginx 站点里的 HTTPS 域名（统计程序自身与其他站点）', () => {
  const nginxDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-cert-nginx-'));
  fs.writeFileSync(
    path.join(nginxDir, 'sites.conf'),
    `
server {
  listen 443 ssl;
  server_name beacon.example.com;
  ssl_certificate /tmp/a.pem;
  location / { proxy_pass http://127.0.0.1:8090; }
}
server {
  listen 443 ssl;
  server_name www.other.org;
  ssl_certificate /tmp/b.pem;
  root /www/wwwroot/other;
}
server {
  listen 80;
  server_name plain.example.net;
  root /www/wwwroot/plain;
}
`
  );
  const prev = process.env.NGINX_HOST_DIR;
  process.env.NGINX_HOST_DIR = nginxDir;
  try {
    const all = targets();
    const sites = all.filter((t) => t.site).map((t) => t.host).sort();
    assert.deepEqual(sites, ['beacon.example.com', 'www.other.org']);
    const beacon = all.find((t) => t.host === 'beacon.example.com');
    assert.equal(beacon.monitor, null);
    assert.equal(beacon.site, true);
    assert.equal(beacon.url, 'https://beacon.example.com/');
    assert.ok(!all.some((t) => t.host === 'plain.example.net'), 'HTTP 站点不参与证书巡检');
  } finally {
    if (prev === undefined) delete process.env.NGINX_HOST_DIR;
    else process.env.NGINX_HOST_DIR = prev;
  }
});
