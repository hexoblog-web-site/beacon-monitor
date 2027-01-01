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
const { certTopology } = require('../server/certwatch');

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
  assert.deepEqual(certTopology(null), { shared: [], separate: [] });
  assert.deepEqual(certTopology([]), { shared: [], separate: [] });
});
