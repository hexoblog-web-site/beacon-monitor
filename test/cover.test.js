'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const cover = require('../server/cover');
const net = require('../server/net');

test('cleanImageUrl：补全相对路径、协议与占位图过滤', () => {
  const base = 'https://blog.example.com/p/1';
  assert.equal(cover.cleanImageUrl('/img/a.jpg', base), 'https://blog.example.com/img/a.jpg');
  assert.equal(cover.cleanImageUrl('//cdn.example.com/a.webp', 'https://blog.example.com/'), 'https://cdn.example.com/a.webp');
  assert.equal(cover.cleanImageUrl('data:image/png;base64,abc', base), '');
  assert.equal(cover.cleanImageUrl('javascript:alert(1)', base), '');
  assert.equal(cover.cleanImageUrl('https://s.w.org/images/core/emoji/1.png', base), '');
  assert.equal(cover.cleanImageUrl('https://blog.example.com/img/pixel.gif', base), '');
  assert.equal(cover.cleanImageUrl('https://blog.example.com/img/loading.gif', base), '');
  assert.equal(cover.cleanImageUrl('/' + 'a'.repeat(700) + '.jpg', base), '');
  assert.equal(cover.cleanImageUrl('', base), '');
  assert.equal(cover.cleanImageUrl(null, base), '');
});

test('extractCoverFromHtml：meta 属性顺序无关，注释与脚本中的假图被忽略', () => {
  const html = `<html><head>
    <!-- <meta property="og:image" content="https://x.example.com/comment.jpg"> -->
    <script>var s = '<img src="https://x.example.com/script.jpg">';</script>
    <meta content="https://cdn.x.example.com/real.jpg" property="og:image">
  </head><body><img src="https://x.example.com/body.jpg"></body></html>`;
  assert.equal(cover.extractCoverFromHtml(html, 'https://x.example.com/post/1'), 'https://cdn.x.example.com/real.jpg');
});

test('extractCoverFromHtml：<base href> 与懒加载 data-src', () => {
  const html = `<html><head><base href="https://img.example.com/assets/"></head>
    <body><article><img src="data:image/gif;base64,R0lGOD" data-src="lazy/cover.webp" class="post-thumb"></article></body></html>`;
  assert.equal(
    cover.extractCoverFromHtml(html, 'https://blog.example.com/post/1'),
    'https://img.example.com/assets/lazy/cover.webp'
  );
});

test('extractCoverFromHtml：过滤头像、logo、统计像素，取正文第一张有效图', () => {
  const html = `<html><body>
    <header><img class="site-logo" src="https://x.example.com/logo.png"></header>
    <main>
      <img src="https://x.example.com/avatar.jpg">
      <img width="1" height="1" src="https://x.example.com/stat.gif">
      <img src="https://pic.x.example.com/real-cover.png" alt="cover">
    </main></body></html>`;
  assert.equal(cover.extractCoverFromHtml(html, 'https://x.example.com/p'), 'https://pic.x.example.com/real-cover.png');
});

test('extractCoverFromHtml：image_src 兜底与无图返回空', () => {
  const html = '<html><head><link rel="image_src" href="/og/card.jpg"></head><body></body></html>';
  assert.equal(cover.extractCoverFromHtml(html, 'https://x.example.com/a/b'), 'https://x.example.com/og/card.jpg');
  assert.equal(cover.extractCoverFromHtml('<html><body>no image</body></html>', 'https://x.example.com/a'), '');
  assert.equal(cover.extractCoverFromHtml('', 'https://x.example.com/a'), '');
});

test('fetchArticleCover：区分有图 / 确认无图 / 网络失败，非法地址不发起请求', async () => {
  let calls = 0;
  const okFetch = async () =>
    '<html><head><meta property="og:image" content="https://cdn.example.com/a.jpg"></head></html>';
  assert.equal(
    await cover.fetchArticleCover('https://blog.example.com/p/1', { fetchHtml: okFetch, timeoutMs: 1000 }),
    'https://cdn.example.com/a.jpg'
  );
  assert.equal(
    await cover.fetchArticleCover('https://blog.example.com/p/2', { fetchHtml: async () => '<html><body>empty</body></html>' }),
    ''
  );
  const notHtml = Object.assign(new Error('返回内容不是网页'), { code: 'NOT_HTML' });
  assert.equal(
    await cover.fetchArticleCover('https://blog.example.com/p/3', {
      fetchHtml: async () => {
        throw notHtml;
      },
    }),
    ''
  );
  assert.equal(
    await cover.fetchArticleCover('https://blog.example.com/p/4', {
      fetchHtml: async () => {
        throw new Error('请求超时（6 秒）');
      },
    }),
    null
  );
  assert.equal(
    await cover.fetchArticleCover('javascript:alert(1)', {
      fetchHtml: async () => {
        calls += 1;
        return '';
      },
    }),
    ''
  );
  assert.equal(calls, 0, '非法协议不应发起抓取');
});

test('coverQueue：并发上限、队列上限与排队超时', async () => {
  const q = cover.createCoverQueue({ concurrency: 2, maxQueue: 1, waitTimeoutMs: 60 });
  let active = 0;
  let peak = 0;
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const task = () => async () => {
    active += 1;
    peak = Math.max(peak, active);
    await sleep(80);
    active -= 1;
    return 'ok';
  };
  const p1 = q.run(task());
  const p2 = q.run(task());
  const p3 = q.run(task()); // 进入等待队列
  p3.catch(() => {}); // 先绑定拒绝处理，避免等待期间被判定为未处理拒绝
  await assert.rejects(q.run(task()), (err) => err.code === 'COVER_QUEUE_FULL');
  assert.deepEqual(await Promise.all([p1, p2]), ['ok', 'ok']);
  await assert.rejects(p3, (err) => err.code === 'COVER_QUEUE_TIMEOUT');
  assert.ok(peak <= 2, '并发不应超过上限');
  const snap = q.snapshot();
  assert.equal(snap.completed, 2);
  assert.equal(snap.rejected, 1);
  assert.equal(snap.timedOut, 1);
  assert.equal(snap.running, 0);
  assert.equal(snap.waiting, 0);
});

test('coverQueue：任务抛错后槽位正确释放，后续任务可继续执行', async () => {
  const q = cover.createCoverQueue({ concurrency: 1, maxQueue: 2, waitTimeoutMs: 500 });
  const bad = q.run(async () => {
    throw new Error('boom');
  });
  const good = q.run(async () => 'next');
  await assert.rejects(bad, /boom/);
  assert.equal(await good, 'next');
  const snap = q.snapshot();
  assert.equal(snap.failed, 1);
  assert.equal(snap.completed, 1);
  assert.equal(snap.running, 0);
});

test('net.detectCharset：从 content-type / meta / XML 声明识别编码', () => {
  assert.equal(net.detectCharset('text/html; charset=GBK', Buffer.from('<meta charset="utf-8">')), 'gbk');
  assert.equal(net.detectCharset('text/html', Buffer.from('<meta charset="gbk"><title>中文</title>')), 'gbk');
  assert.equal(net.detectCharset('application/xml', Buffer.from('<?xml version="1.0" encoding="GB2312"?>')), 'gb2312');
  assert.equal(net.detectCharset('', Buffer.from('plain utf8 text')), 'utf-8');
});
