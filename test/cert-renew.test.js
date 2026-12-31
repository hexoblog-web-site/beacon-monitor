'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');

const certRenew = require('../server/cert-renew');

function makeHome() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-acme-home-'));
  fs.writeFileSync(path.join(dir, 'acme.sh'), '#!/bin/sh\nexit 0\n');
  fs.mkdirSync(path.join(dir, 'zan.liublog.cn_ecc'));
  fs.writeFileSync(path.join(dir, 'zan.liublog.cn_ecc', 'zan.liublog.cn.conf'), "Le_Webroot='/www/wwwroot/zan'\n");
  fs.mkdirSync(path.join(dir, 'plain.example.com'));
  fs.writeFileSync(path.join(dir, 'plain.example.com', 'plain.example.com.conf'), '');
  return dir;
}

test('normalizeHost 只接受合法域名，拒绝命令注入字符', () => {
  assert.equal(certRenew.normalizeHost('ZAN.liublog.cn'), 'zan.liublog.cn');
  assert.equal(certRenew.normalizeHost('a.b.com'), 'a.b.com');
  assert.equal(certRenew.normalizeHost('zan.liublog.cn; rm -rf /'), null);
  assert.equal(certRenew.normalizeHost('$(whoami).example.com'), null);
  assert.equal(certRenew.normalizeHost('localhost'), null);
  assert.equal(certRenew.normalizeHost(''), null);
});

test('检测 ACME_HOME 下 acme.sh 管理的证书（ECC 与普通目录）', () => {
  const home = makeHome();
  const old = process.env.ACME_HOME;
  process.env.ACME_HOME = home;
  try {
    const info = certRenew.info();
    assert.equal(info.available, true);
    assert.equal(info.tool, 'acme.sh');

    const ecc = certRenew.checkHost('zan.liublog.cn');
    assert.equal(ecc.renewable, true);
    assert.equal(ecc.ecc, true);

    const plain = certRenew.checkHost('plain.example.com');
    assert.equal(plain.renewable, true);
    assert.equal(plain.ecc, false);

    const other = certRenew.checkHost('not-managed.example.com');
    assert.equal(other.renewable, false);
    assert.match(other.reason, /不是本机 acme\.sh 管理/);
  } finally {
    if (old === undefined) delete process.env.ACME_HOME;
    else process.env.ACME_HOME = old;
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('未检测到 acme.sh 时不可续签', () => {
  const old = process.env.ACME_HOME;
  process.env.ACME_HOME = path.join(os.tmpdir(), 'bm-no-such-acme-home');
  try {
    const info = certRenew.info();
    assert.equal(info.available, false);
    const check = certRenew.checkHost('zan.liublog.cn');
    assert.equal(check.renewable, false);
    assert.match(check.reason, /未检测到 acme\.sh/);
  } finally {
    if (old === undefined) delete process.env.ACME_HOME;
    else process.env.ACME_HOME = old;
  }
});

test('renew 拒绝非本机管理的域名与非法域名', async () => {
  const home = makeHome();
  const old = process.env.ACME_HOME;
  process.env.ACME_HOME = home;
  try {
    await assert.rejects(certRenew.renew('other.example.com'), /不是本机 acme\.sh 管理/);
    await assert.rejects(certRenew.renew('bad;host'), /域名格式不正确/);
  } finally {
    certRenew._resetForTest();
    if (old === undefined) delete process.env.ACME_HOME;
    else process.env.ACME_HOME = old;
    fs.rmSync(home, { recursive: true, force: true });
  }
});
