'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { isPrivateIp, assertPublicHost } = require('../server/feed');

test('SSRF 防护：内网 / 回环 / 保留地址判定', () => {
  for (const ip of [
    '127.0.0.1',
    '10.0.0.1',
    '172.16.0.1',
    '192.168.1.1',
    '169.254.169.254',
    '100.64.0.1',
    '192.0.0.1',
    '198.18.0.1',
    '224.0.0.1',
    '255.255.255.255',
    '::1',
    '::',
    'fc00::1',
    'fd12:3456::1',
    'fe80::1',
    'febf::1',
    '::ffff:127.0.0.1',
    '::ffff:7f00:1',
  ]) {
    assert.strictEqual(isPrivateIp(ip), true, `${ip} 应判定为内网/保留地址`);
  }
});

test('SSRF 防护：公网地址不误判', () => {
  for (const ip of ['8.8.8.8', '1.1.1.1', '93.184.216.34', '2606:4700:4700::1111']) {
    assert.strictEqual(isPrivateIp(ip), false, `${ip} 不应被判定为内网地址`);
  }
});

test('SSRF 防护：assertPublicHost 拒绝内网字面地址与非 http 协议', async () => {
  await assert.rejects(() => assertPublicHost('http://127.0.0.1:8080/'), /内网或保留地址/);
  await assert.rejects(() => assertPublicHost('http://[fe80::1]/'), /内网或保留地址/);
  await assert.rejects(() => assertPublicHost('file:///etc/passwd'), /地址不合法/);
  await assert.rejects(() => assertPublicHost('gopher://127.0.0.1/'), /地址不合法/);
});
