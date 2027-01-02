'use strict';

const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');

function loadParser() {
  const code = fs.readFileSync(path.join(__dirname, '..', 'public', 'assets', 'js', 'apply.js'), 'utf8');
  const ctx = { setTimeout, clearTimeout, URL, console };
  ctx.window = ctx;
  ctx.location = { origin: 'https://example.com' };
  ctx.document = {
    currentScript: null,
    getElementsByTagName: () => [],
    readyState: 'complete',
    querySelectorAll: () => [],
    getElementById: () => null,
    addEventListener: () => {},
    head: { appendChild() {} },
  };
  vm.runInNewContext(code, ctx);
  // vm 内创建的对象与宿主原型不同，转成普通对象再比较
  return (raw) => JSON.parse(JSON.stringify(ctx.BeaconApply.parsePaste(raw)));
}

test('parsePaste: 中文键值格式', () => {
  const parse = loadParser();
  const out = parse(
    '名称：张三的小站\n网址：https://zhangsan.example.com\n头像：https://zhangsan.example.com/a.png\nRSS：https://zhangsan.example.com/rss.xml\n简介：写代码的，也写诗\n邮箱：a@b.com'
  );
  assert.deepEqual(out, {
    name: '张三的小站',
    url: 'https://zhangsan.example.com',
    avatar: 'https://zhangsan.example.com/a.png',
    rss: 'https://zhangsan.example.com/rss.xml',
    desc: '写代码的，也写诗',
    email: 'a@b.com',
  });
});

test('parsePaste: yaml / markdown / JSON 格式', () => {
  const parse = loadParser();
  const yml = parse('- name: 李四\n  link: https://lisi.example.com/\n  avatar: https://lisi.example.com/a.png\n  descr: 折腾各种东西');
  assert.equal(yml.name, '李四');
  assert.equal(yml.url, 'https://lisi.example.com/');
  assert.equal(yml.desc, '折腾各种东西');

  const md = parse('- [赵六](https://zhaoliu.example.com)');
  assert.deepEqual(md, { name: '赵六', url: 'https://zhaoliu.example.com' });

  const json = parse(JSON.stringify({ name: 'JSON站', url: 'https://j.example.com', desc: 'json desc' }));
  assert.equal(json.name, 'JSON站');
  assert.equal(json.url, 'https://j.example.com');
  assert.equal(json.desc, 'json desc');

  assert.deepEqual(parse('随便一段没有字段的话'), {});
});

test('domainLookupUrl: 域名自动检索的输入规整（补全协议、过滤不完整输入）', () => {
  const code = fs.readFileSync(path.join(__dirname, '..', 'public', 'assets', 'js', 'apply.js'), 'utf8');
  const ctx = { setTimeout, clearTimeout, URL, console };
  ctx.window = ctx;
  ctx.location = { origin: 'https://example.com' };
  ctx.document = {
    currentScript: null,
    getElementsByTagName: () => [],
    readyState: 'complete',
    querySelectorAll: () => [],
    getElementById: () => null,
    addEventListener: () => {},
    head: { appendChild() {} },
  };
  vm.runInNewContext(code, ctx);
  const f = ctx.BeaconApply.domainLookupUrl;
  assert.equal(f('example.com'), 'https://example.com');
  assert.equal(f('  www.manimblog.cn/  '), 'https://www.manimblog.cn/');
  assert.equal(f('https://blog.example.com/posts/1'), 'https://blog.example.com/posts/1');
  assert.equal(f('http://1.2.3.4:8080'), 'http://1.2.3.4:8080');
  // 不完整、没有域名、或者危险协议：不触发检索
  assert.equal(f(''), '');
  assert.equal(f('example'), '');
  assert.equal(f('example.c'), '');
  assert.equal(f('javascript:alert(1)'), '');
  assert.equal(f('http://'), '');
  assert.equal(f('张三'), '');
  assert.equal(ctx.BeaconApply.version, '0.6.0');
});
