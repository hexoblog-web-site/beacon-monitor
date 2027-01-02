'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const PUB = path.join(ROOT, 'public');
const html = fs.readFileSync(path.join(PUB, 'friends.html'), 'utf8');
const css = fs.readFileSync(path.join(PUB, 'assets', 'style', 'friends-page.css'), 'utf8');
const admin = fs.readFileSync(path.join(PUB, 'admin.html'), 'utf8');
const indexSrc = fs.readFileSync(path.join(ROOT, 'server', 'index.js'), 'utf8');

test('友链预览页：复用博客同一份友链墙渲染脚本与容器，不写死任何覆盖开关', () => {
  assert.match(html, /<div data-friends data-apply><\/div>/, '预览页应内嵌与博客一致的友链墙容器');
  assert.match(html, /<script src="\/e\/friends\.js" defer><\/script>/, '应加载 /e/friends.js 渲染脚本');
  assert.match(html, /href="\/assets\/style\/friends-page\.css\?v=[0-9a-z]+"/, '应引用带版本号的外壳样式');
  assert.match(html, /<meta name="robots" content="noindex"/, '预览页不应被搜索引擎收录');
  assert.match(html, /<noscript>/, '应有无脚本提示');
  assert.match(html, /href="\/admin#friends"/, '应能回到后台友链面板');
  assert.match(html, /href="\/apply"/, '应能打开申请页');
  assert.match(html, /href="\/moments"/, '应能打开朋友圈页');
  assert.match(html, /<meta name="color-scheme" content="light dark"/, '应声明明暗双色');
  // 预览必须与博客渲染结果一致：容器上不写死版式 / 区块开关，全部跟随后台设置
  [
    'data-no-hero',
    'data-no-fishing',
    'data-no-avatars',
    'data-layout',
    'data-limit',
    'data-title',
    'data-kicker',
    'data-palette',
    'data-theme-css',
    'data-apply-link',
  ].forEach((attr) => {
    assert.ok(!html.includes(attr), '预览页容器不应写死 ' + attr);
  });
});

test('友链预览页：外壳补齐友链墙脚本读取的主题变量、暗色适配与响应式断点', () => {
  [
    '--bg-card',
    '--bg-subtle',
    '--line',
    '--c-border-strong',
    '--text-heading',
    '--text-body',
    '--text-muted',
    '--text-faint',
    '--brand',
    '--brand-tint',
    '--radius-card',
  ].forEach((v) => assert.ok(css.includes(v + ':'), '缺少友链墙脚本读取的变量 ' + v));
  // 脚本注入样式里用到的 var(--x) 必须都能在外壳里找到定义（变量名取自 /e/friends.js 与 /e/apply.js）
  // --gen-a / --gen-b 是脚本按卡片内联写在 style 属性里的，不属于页面级变量
  const INLINE_VARS = new Set(['--gen-a', '--gen-b']);
  for (const file of ['friends.js', 'apply.js']) {
    const script = fs.readFileSync(path.join(PUB, 'assets', 'js', file), 'utf8');
    const used = new Set([...script.matchAll(/var\((--[a-z0-9-]+)\s*,/g)].map((m) => m[1]));
    used.forEach((name) => {
      if (INLINE_VARS.has(name)) return;
      assert.ok(css.includes(name + ':'), `外壳缺少 ${file} 使用的变量 ${name}`);
    });
  }
  assert.match(css, /@media \(prefers-color-scheme: dark\)/, '应适配暗色模式');
  assert.match(css, /\[data-friends\]\s*\{[^}]*display:\s*block/, '容器需要占位块级布局');
  assert.match(css, /\.fp-bar\s*\{[^}]*position:\s*sticky/, '顶部预览条吸顶');
  assert.match(css, /@media \(max-width: 720px\)/, '应有移动端断点');
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)/, '应尊重减弱动效偏好');
  // 外壳不覆盖脚本注入的组件样式，保证预览与博客嵌入一致
  const bare = css.replace(/\/\*[\s\S]*?\*\//g, '');
  assert.ok(!/\.(?:flink|bf-|bma-)[a-z0-9-]*/.test(bare), '外壳样式不应改写 .flink-* / .bf-* / .bma-* 组件规则');
});

test('友链预览页：路由 /friends 返回页面且不被长效缓存，/friends/ 也能命中', () => {
  assert.match(
    indexSrc,
    /app\.get\('\/friends',\s*\(req, res\) => \{\s*res\.set\('Cache-Control', 'no-cache'\);\s*res\.sendFile\(path\.join\(PUBLIC_DIR, 'friends\.html'\)\);\s*\}\);/,
    '缺少 /friends 路由或缓存策略'
  );
  // 页面在 public 根目录，静态中间件 extensions:['html'] 也能兜底 /friends/
  assert.ok(fs.existsSync(path.join(PUB, 'friends.html')));
});

test('后台友链面板接入预览入口（按钮 + 两处提示文案）', () => {
  assert.match(admin, /id="friendPreviewLink" href="\/friends" target="_blank" rel="noopener">预览友链墙<\/a>/, '缺少「预览友链墙」按钮');
  const links = admin.match(/href="\/friends" target="_blank" rel="noopener"/g) || [];
  assert.ok(links.length >= 3, '按钮与两处提示都应链接到 /friends，实际 ' + links.length);
  assert.ok(admin.includes('友链墙预览页'), '后台应提示友链墙预览页入口');
});

test('友链预览页：静态中间件也带 no-cache，避免被 5 分钟静态缓存命中', () => {
  // extensions:['html'] 会让 /friends 先命中 express.static，缓存头必须在 setHeaders 里统一设置
  assert.match(indexSrc, /base === 'friends\.html' \|\| base === 'moments\.html'\)\s*res\.setHeader\('Cache-Control', 'no-cache'\)/);
});
