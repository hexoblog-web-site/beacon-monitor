'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { publicUrl, isInternalHost } = require('../server/public-url');

test('publicUrl: 公网 HTTPS/HTTP 地址原样保留', () => {
  assert.equal(publicUrl('https://www.example.com/'), 'https://www.example.com/');
  assert.equal(publicUrl('https://twikoo.example.com/comment?x=1'), 'https://twikoo.example.com/comment?x=1');
  assert.equal(publicUrl('http://blog.example.org/'), 'http://blog.example.org/');
});

test('publicUrl: 本机 / 回环地址一律隐藏（自动发现的本机端口服务）', () => {
  assert.equal(publicUrl('http://127.0.0.1:18666/'), '');
  assert.equal(publicUrl('http://127.0.0.1/'), '');
  assert.equal(publicUrl('http://localhost:8080/'), '');
  assert.equal(publicUrl('http://[::1]:3000/'), '');
  assert.equal(publicUrl('http://0.0.0.0:9000/'), '');
  assert.equal(publicUrl('http://foo.localhost/'), '');
});

test('publicUrl: 内网网段同样隐藏，避免暴露服务器内网结构', () => {
  assert.equal(publicUrl('http://10.0.0.5:8080/'), '');
  assert.equal(publicUrl('http://172.16.0.9/'), '');
  assert.equal(publicUrl('http://172.31.255.1/'), '');
  assert.equal(publicUrl('http://192.168.1.10:5000/'), '');
  assert.equal(publicUrl('http://169.254.1.2/'), '');
  assert.equal(publicUrl('http://[fd00::1]:8080/'), '');
  assert.equal(publicUrl('http://router.local/'), '');
});

test('publicUrl: 非法地址与非 HTTP 协议返回空串', () => {
  assert.equal(publicUrl(''), '');
  assert.equal(publicUrl(null), '');
  assert.equal(publicUrl('not a url'), '');
  assert.equal(publicUrl('ftp://files.example.com/'), '');
  assert.equal(publicUrl('javascript:alert(1)'), '');
});

test('isInternalHost: 边界值判断', () => {
  assert.equal(isInternalHost('single-node'), false);
  assert.equal(isInternalHost('myhost.cn'), false);
  assert.equal(isInternalHost('localhost'), true);
  assert.equal(isInternalHost('LOCALHOST'), true);
  assert.equal(isInternalHost('app.internal'), true);
  assert.equal(isInternalHost('172.15.0.1'), false);
  assert.equal(isInternalHost('172.32.0.1'), false);
  assert.equal(isInternalHost('192.169.0.1'), false);
  assert.equal(isInternalHost('999.1.1.1'), false);
});
