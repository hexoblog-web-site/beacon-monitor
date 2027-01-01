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
    assert.ok(info.tools.includes('acme.sh'));

    const ecc = certRenew.checkHost('zan.liublog.cn');
    assert.equal(ecc.renewable, true);
    assert.equal(ecc.ecc, true);

    const plain = certRenew.checkHost('plain.example.com');
    assert.equal(plain.renewable, true);
    assert.equal(plain.ecc, false);

    const other = certRenew.checkHost('not-managed.example.com');
    assert.equal(other.renewable, false);
    assert.match(other.reason, /不是本机/);
  } finally {
    if (old === undefined) delete process.env.ACME_HOME;
    else process.env.ACME_HOME = old;
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('共享证书的备用域名（Le_Alt）也可续签，实际续签主域名', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-acme-alt-'));
  const old = process.env.ACME_HOME;
  process.env.ACME_HOME = home;
  try {
    fs.writeFileSync(path.join(home, 'acme.sh'), '#!/bin/sh\nexit 0\n');
    fs.mkdirSync(path.join(home, 'www.example.com_ecc'));
    fs.writeFileSync(
      path.join(home, 'www.example.com_ecc', 'www.example.com.conf'),
      "Le_Domain='www.example.com'\nLe_Alt='blog.example.com,img.example.com'\n"
    );
    const alt = certRenew.checkHost('blog.example.com');
    assert.equal(alt.renewable, true);
    assert.equal(alt.provider, 'acme.sh');
    assert.equal(alt.ecc, true);
    assert.equal(alt.primary, 'www.example.com');
    assert.equal(certRenew.checkHost('img.example.com').primary, 'www.example.com');

    const main = certRenew.checkHost('www.example.com');
    assert.equal(main.renewable, true);
    assert.equal(main.primary, undefined);
  } finally {
    certRenew._resetForTest();
    if (old === undefined) delete process.env.ACME_HOME;
    else process.env.ACME_HOME = old;
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('certbot 管理的证书不能一键续签，但会明确告知证书由 certbot 管理', () => {
  const home = makeHome();
  const live = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-certbot-live-'));
  fs.mkdirSync(path.join(live, 'www.hexoblog.cn'));
  const oldHome = process.env.ACME_HOME;
  const oldLive = process.env.CERTBOT_LIVE_DIR;
  process.env.ACME_HOME = home;
  process.env.CERTBOT_LIVE_DIR = live;
  try {
    const check = certRenew.checkHost('www.hexoblog.cn');
    assert.equal(check.renewable, false);
    assert.equal(check.manager, 'certbot');
    assert.match(check.reason, /certbot/);
    assert.match(check.reason, /\/etc\/letsencrypt|\.\.|certbot renew/);
    // 未被任何工具管理的域名仍走通用原因
    const generic = certRenew.checkHost('not-managed.example.com');
    assert.equal(generic.manager, undefined);
    assert.match(generic.reason, /不是本机/);
  } finally {
    certRenew._resetForTest();
    if (oldHome === undefined) delete process.env.ACME_HOME;
    else process.env.ACME_HOME = oldHome;
    if (oldLive === undefined) delete process.env.CERTBOT_LIVE_DIR;
    else process.env.CERTBOT_LIVE_DIR = oldLive;
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(live, { recursive: true, force: true });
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
    assert.match(check.reason, /未检测到/);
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
    await assert.rejects(certRenew.renew('other.example.com'), /不是本机/);
    await assert.rejects(certRenew.renew('bad;host'), /域名格式不正确/);
  } finally {
    certRenew._resetForTest();
    if (old === undefined) delete process.env.ACME_HOME;
    else process.env.ACME_HOME = old;
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('续签失败信息：未解析的备用域名给出明确提示', () => {
  const lines = [
    '[2027年 01月 01日 星期五 09:10:11 CST] Verifying: friends.example.com',
    '[2027年 01月 01日 星期五 09:10:14 CST] friends.example.com: Invalid status. Verification error details: no valid A records found for friends.example.com; no valid AAAA records found for friends.example.com',
    "[2027年 01月 01日 星期五 09:10:14 CST] Please add '--debug' or '--log' to see more information.",
  ];
  const msg = certRenew._summarizeFailure(lines);
  assert.match(msg, /未解析的域名：friends\.example\.com/);
  assert.match(msg, /A 记录/);

  const multi = certRenew._summarizeFailure([
    'a.example.com: no valid A records found for a.example.com',
    'b.example.com: no valid A records found for b.example.com',
    'a.example.com: no valid A records found for a.example.com',
  ]);
  assert.match(multi, /a\.example\.com、b\.example\.com/);
});

test('续签失败信息：频率限制给出稍后再试提示', () => {
  const msg = certRenew._summarizeFailure([
    'Error creating new order :: too many certificates (5) already issued for this exact set of domains',
  ]);
  assert.match(msg, /频率限制/);
  assert.match(msg, /稍后再试/);
});

test('续签失败信息：未命中特征时保留原始错误行', () => {
  const msg = certRenew._summarizeFailure(['some unexpected line', 'permission denied while writing']);
  assert.match(msg, /permission denied/);
});
