'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');

const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-moments-banner-test-'));
process.env.DATA_DIR = TMP_DIR;

const friends = require('../server/friends');
require('../server/migrations').runMigrations();

test.after(() => {
  try {
    fs.rmSync(TMP_DIR, { recursive: true, force: true });
  } catch {
    /* Windows 下 SQLite 文件可能仍被占用，忽略 */
  }
});

test('momentsBannerConfig: 默认值与参考图一致', () => {
  assert.deepEqual(friends.momentsBannerConfig(), {
    kicker: '友链',
    title: '朋友圈',
    desc: '订阅友链最新文章',
    button_text: '友情链接',
    button_icon: '',
    button_url: '/apply',
    bg: '',
    fishing_title: '🎣 钓鱼',
    fishing_more_text: '全部友链',
    fishing_more_url: '/apply',
    pond_title: '🐟 鱼塘',
  });
});

test('saveMomentsBannerConfig: 可自定义并持久化', () => {
  const saved = friends.saveMomentsBannerConfig({
    kicker: '友链',
    title: '我的朋友圈',
    desc: '一起看世界',
    button_text: '申请友链',
    button_icon: '✈',
    button_url: 'https://blog.example.com/friends',
    bg: '/uploads/hero-1234567890abcdef.jpg',
    fishing_title: '🎣 摸鱼',
    fishing_more_text: '所有朋友',
    fishing_more_url: 'https://blog.example.com/friends',
    pond_title: '🐟 鱼塘群',
  });
  assert.equal(saved.title, '我的朋友圈');
  assert.equal(saved.button_icon, '✈');
  assert.ok(!('avatars' in saved), '朋友圈 Banner 不再有头像走马灯设置');
  assert.equal(saved.fishing_title, '🎣 摸鱼');
  assert.equal(saved.fishing_more_text, '所有朋友');
  assert.equal(saved.fishing_more_url, 'https://blog.example.com/friends');
  assert.equal(saved.pond_title, '🐟 鱼塘群');
  assert.deepEqual(friends.momentsBannerConfig(), saved);
  assert.notDeepEqual(friends.momentsBannerConfig(), friends.wallConfig());
});

test('saveMomentsBannerConfig: 留空回退默认，背景支持 none 与地址校验', () => {
  const cfg = friends.saveMomentsBannerConfig({
    kicker: '',
    title: '   ',
    desc: '',
    button_text: '',
    button_icon: '',
    button_url: '',
    bg: 'none',
    fishing_title: '',
    fishing_more_text: '',
    fishing_more_url: '',
    pond_title: '',
  });
  assert.equal(cfg.kicker, '友链');
  assert.equal(cfg.title, '朋友圈');
  assert.equal(cfg.desc, '');
  assert.equal(cfg.button_text, '友情链接');
  assert.equal(cfg.button_url, '/apply');
  assert.equal(cfg.bg, 'none');
  assert.ok(!('avatars' in cfg), '旧数据的 avatars 字段应被忽略');
  assert.equal(cfg.fishing_title, '🎣 钓鱼');
  assert.equal(cfg.fishing_more_text, '全部友链');
  assert.equal(cfg.fishing_more_url, '/apply');
  assert.equal(cfg.pond_title, '🐟 鱼塘');
});

test('saveMomentsBannerConfig: 非法输入返回可读错误', () => {
  assert.throws(() => friends.saveMomentsBannerConfig({ title: 'x'.repeat(31) }), /大标题/);
  assert.throws(() => friends.saveMomentsBannerConfig({ button_url: 'javascript:alert(1)' }), /按钮链接/);
  assert.throws(() => friends.saveMomentsBannerConfig({ bg: 'javascript:alert(1)' }), /背景图/);
  assert.throws(() => friends.saveMomentsBannerConfig({ button_icon: '12345' }), /按钮图标/);
  assert.throws(() => friends.saveMomentsBannerConfig({ fishing_more_url: 'javascript:alert(1)' }), /全部友链/);
  assert.throws(() => friends.saveMomentsBannerConfig({ fishing_title: 'x'.repeat(21) }), /钓鱼标题/);
  assert.throws(() => friends.saveMomentsBannerConfig({ pond_title: 'x'.repeat(21) }), /鱼塘标题/);
  assert.throws(() => friends.saveMomentsBannerConfig({ fishing_more_text: 'x'.repeat(11) }), /全部友链/);
});

test('后台朋友动态页倒数第二行含 Banner 设置卡片，在线朋友圈页面已就位', () => {
  const admin = fs.readFileSync(path.join(__dirname, '..', 'public', 'admin.html'), 'utf8');
  const panel = admin.slice(admin.indexOf('id="panel-moments"'), admin.indexOf('id="panel-settings"'));
  const bannerPos = panel.indexOf('id="momentsBannerCard"');
  const descPos = panel.indexOf('>说明</div>');
  assert.ok(bannerPos > 0, '朋友动态面板缺少 Banner 设置卡片');
  assert.ok(descPos > bannerPos, 'Banner 设置卡片应位于说明卡片之前（倒数第二行）');
  ['mbBgThumb', 'mbBgEditBtn', 'mbKicker', 'mbTitle', 'mbDesc', 'mbBtnText', 'mbBtnIcon', 'mbBtnUrl', 'mbFishingTitle', 'mbPondTitle', 'mbFishingMoreText', 'mbFishingMoreUrl', 'mbSaveBtn', 'mbResetBtn'].forEach(
    (id) => assert.ok(panel.includes('id="' + id + '"'), '缺少控件 ' + id)
  );
  const bannerCard = panel.slice(panel.indexOf('id="momentsBannerCard"'), panel.indexOf('id="momentsBannerCard"') + 6000);
  assert.ok(!/mbAvatars|走马灯/.test(bannerCard), '朋友圈 Banner 不应再出现头像走马灯设置');
  assert.ok(/for="mbDesc">副文案（头图左下角文字）</.test(bannerCard), '副文案字段应标明对应头图左下角文字');
  assert.ok(bannerCard.includes('右下角按钮 · 文字'), '按钮文字字段应标明对应头图右下角按钮');
  assert.ok(bannerCard.includes('右下角按钮 · 图标'), '按钮图标字段应标明对应头图右下角按钮');
  assert.ok(bannerCard.includes('右下角按钮 · 链接'), '按钮链接字段应标明对应头图右下角按钮');
  const pubJs = fs.readFileSync(path.join(__dirname, '..', 'public', 'assets', 'js', 'moments-page.js'), 'utf8');
  assert.ok(!pubJs.includes('使用 友链朋友圈 订阅友链最新文章'), '预览演示文案应与默认配置一致，避免出现设置里找不到的文案');
  assert.ok(/desc: '订阅友链最新文章'/.test(pubJs), '演示 Banner 副文案应与后台默认值一致');
  assert.ok(!pubJs.includes('关于本人'), '演示按钮文案应与后台默认值一致');
  ['fishingTitle', 'fishingMore', 'pondTitle'].forEach((id) =>
    assert.ok(fs.readFileSync(path.join(__dirname, '..', 'public', 'moments.html'), 'utf8').includes('id="' + id + '"'), '页面缺少 ' + id)
  );
  ['fishing_title', 'fishing_more_text', 'fishing_more_url', 'pond_title'].forEach((k) => {
    assert.ok(pubJs.includes(k), '页面脚本缺少字段 ' + k);
  });

  const pub = path.join(__dirname, '..', 'public');
  assert.ok(fs.existsSync(path.join(pub, 'moments.html')));
  const adminJs = fs.readFileSync(path.join(pub, 'assets', 'js', 'admin.js'), 'utf8');
  assert.ok(/const MOMENT_PREVIEW_COUNT = 5;/.test(adminJs), '后台友圈文章列表只保留最新 5 条预览');
  ['<th style="width:52px">头像</th>', '<th>标题</th>', '<th>文章描述</th>', '<th>URL</th>', '<th>站长名称</th>', '<th>时间</th>'].forEach((th) =>
    assert.ok(panel.includes(th), '友圈文章表格缺少列 ' + th)
  );
  ['moment-ava-wrap', 'moment-ava', 'moment-ava-fallback', 'moment-url', 'moment-desc', 'briefDesc'].forEach((cls) => {
    assert.ok(adminJs.includes(cls), '友圈文章行渲染缺少 ' + cls);
  });
  assert.ok(/chars\.length > 12 \? chars\.slice\(0, 12\)\.join\(''\) \+ '…'/.test(adminJs), '文章描述应为 12 个字加省略号');
  assert.ok(fs.existsSync(path.join(pub, 'assets', 'js', 'moments-page.js')));
  assert.ok(fs.existsSync(path.join(pub, 'assets', 'style', 'moments-page.css')));
});

test('朋友圈在线页面按安知鱼 fcircle 结构复刻，默认壁纸为 moments-banner.jpg', () => {
  const pub = path.join(__dirname, '..', 'public');
  const html = fs.readFileSync(path.join(pub, 'moments.html'), 'utf8');
  const css = fs.readFileSync(path.join(pub, 'assets', 'style', 'moments-page.css'), 'utf8');
  const js = fs.readFileSync(path.join(pub, 'assets', 'js', 'moments-page.js'), 'utf8');
  [
    'class="author-content author-content-item fcirclePage single"',
    'class="banner-button"',
    'class="title-h2-a"',
    'id="random-post"',
    'id="hexo-circle-of-friends-root"',
    'class="fish-pond"',
    'id="cf-overlay"',
    'id="cf-overshow"',
    'assets/style/moments-page.css',
    'assets/js/moments-page.js',
  ].forEach((marker) => assert.ok(html.includes(marker), '朋友圈页面缺少结构 ' + marker));
  assert.ok(!/(href|src)="\/assets\//.test(html), '静态资源应使用相对路径，便于预览与 /moments 两处加载');
  assert.ok(!/mpHeroAvatars|mp-hero-avatars/.test(html + css + js), '朋友圈页面不应再有头像走马灯');
  assert.ok(fs.existsSync(path.join(pub, 'assets', 'images', 'moments-banner.jpg')), '缺少默认壁纸 moments-banner.jpg');
  assert.ok(/assets\/images\/moments-banner\.jpg/.test(js), '默认壁纸未设为页面 banner 背景');
  ['moments-grid', 'moment-card', 'moment-title', 'moment-summary', 'moment-bottom', 'moment-avatar', 'moment-author', 'moment-time', 'cf-loading', 'cf-sentinel', 'cf-overshow', 'author-content-item.fcirclePage'].forEach((cls) =>
    assert.ok(css.includes(cls), '缺少主题样式 ' + cls)
  );
});

test('朋友圈卡片对齐线上新版：标题 + 摘要 + 头像/作者/时间底栏，三列栅格', () => {
  const pub = path.join(__dirname, '..', 'public');
  const html = fs.readFileSync(path.join(pub, 'moments.html'), 'utf8');
  const css = fs.readFileSync(path.join(pub, 'assets', 'style', 'moments-page.css'), 'utf8');
  const js = fs.readFileSync(path.join(pub, 'assets', 'js', 'moments-page.js'), 'utf8');
  assert.ok(html.includes('class="moments-grid"'), '卡片容器应为 moments-grid');
  assert.ok(!/fish-pond-item|cf-article-bottom/.test(css + js), '旧卡片结构样式应移除');
  ['moment-item', 'moment-card', 'moment-title', 'moment-summary', 'moment-bottom', 'moment-avatar', 'moment-author', 'moment-time'].forEach((cls) =>
    assert.ok(js.includes(cls), '卡片模板缺少 ' + cls)
  );
  assert.ok(/moment-card .moment-title[^{]*\{[^}]*-webkit-line-clamp: 1/.test(css), '标题应单行截断');
  assert.ok(/moment-card .moment-summary[^{]*\{[^}]*-webkit-line-clamp: 2/.test(css), '摘要应两行截断');
  assert.ok(/\.moment-item\s*\{\s*width: 33\.3333%/.test(css), '卡片应为三列');
  assert.ok(js.includes('summary: String(p.summary'), '卡片数据应带摘要');
  assert.ok(!css.includes('width: 120px'), '不再使用 120px 头像水印');
});

test('朋友圈页面移除页脚设置区，改用自建分页检索 + 滚动加载', () => {
  const pub = path.join(__dirname, '..', 'public');
  const html = fs.readFileSync(path.join(pub, 'moments.html'), 'utf8');
  const css = fs.readFileSync(path.join(pub, 'assets', 'style', 'moments-page.css'), 'utf8');
  const js = fs.readFileSync(path.join(pub, 'assets', 'js', 'moments-page.js'), 'utf8');

  assert.ok(!/setting-info|cfLastUpdated|>设置</.test(html), '页脚不应再有设置区');
  assert.ok(!/fish-footer|cf-footer|cf-footer-info|cfFriendsNum|cfActiveNum|cfArticleNum|Powered by|FriendCircle|Design by|FrontEnd by/.test(html + css + js), '整块 FriendCircle 页脚（版权署名 + 统计）应移除');
  assert.ok(!/setting-info|cf-data-lastupdated/.test(css), '页脚设置区样式应移除');
  assert.ok(html.includes('id="cfSentinel"'), '缺少滚动加载哨兵');
  assert.ok(js.includes("'/api/e/moments/articles'"), '页面应调用自建文章分页接口');
  assert.ok(js.includes('IntersectionObserver'), '应使用滚动触底自动加载');
  assert.ok(!/id="cf-more"|cf-new-add/.test(html + js), '不应再出现"查看更多"按钮');
  assert.ok(!/cf-more-container #cf-more/.test(css), '查看更多按钮样式应移除');
});

test('momentArticles: 自建分页检索，分页不重不漏，支持关键字与按朋友筛选', () => {
  const { db } = require('../server/db');
  const now = Date.now();
  const insLink = db.prepare("INSERT INTO friend_link (name, url, status, created_at) VALUES (?, ?, 'approved', ?)");
  const jia = insLink.run('阿甲', 'https://jia.example.com', now).lastInsertRowid;
  const yi = insLink.run('阿乙', 'https://yi.example.com', now).lastInsertRowid;
  const insPost = db.prepare('INSERT INTO friend_post (link_id, title, url, summary, published_at, fetched_at) VALUES (?, ?, ?, ?, ?, ?)');
  for (let i = 0; i < 7; i += 1) insPost.run(jia, '甲的文章 ' + i, 'https://jia.example.com/p' + i, '摘要 ' + i, now - i * 1000, now);
  for (let i = 0; i < 3; i += 1) insPost.run(yi, '乙的笔记 ' + i, 'https://yi.example.com/p' + i, null, now - (i + 10) * 1000, now);

  const p1 = friends.momentArticles({ offset: 0, limit: 4 });
  const p2 = friends.momentArticles({ offset: 4, limit: 4 });
  const p3 = friends.momentArticles({ offset: 8, limit: 4 });
  assert.equal(p1.total, 10);
  assert.equal(p1.items.length, 4);
  assert.equal(p1.hasMore, true);
  assert.equal(p2.items.length, 4);
  assert.equal(p2.hasMore, true);
  assert.equal(p3.items.length, 2);
  assert.equal(p3.hasMore, false);
  const times = [...p1.items, ...p2.items, ...p3.items].map((it) => it.publishedAt);
  assert.equal(new Set(times).size, 10, '分页结果不应重复');
  for (let i = 1; i < times.length; i += 1) assert.ok(times[i - 1] >= times[i], '应按发布时间倒序');
  assert.ok(p1.items[0].friend && p1.items[0].friend.name, '应带朋友信息');

  const q = friends.momentArticles({ offset: 0, limit: 20, q: '笔记' });
  assert.equal(q.total, 3);
  assert.ok(q.items.every((it) => it.title.includes('笔记')));
  const byFriend = friends.momentArticles({ offset: 0, limit: 20, friend: '阿乙' });
  assert.equal(byFriend.total, 3);
  assert.equal(byFriend.items[0].friend.name, '阿乙');
  const out = friends.momentArticles({ offset: 999, limit: 5 });
  assert.equal(out.items.length, 0);
  assert.equal(out.hasMore, false);
});

test('滚动加载特效升级：骨架屏、错峰入场、空闲预取、进度条与回顶', () => {
  const pub = path.join(__dirname, '..', 'public');
  const html = fs.readFileSync(path.join(pub, 'moments.html'), 'utf8');
  const css = fs.readFileSync(path.join(pub, 'assets', 'style', 'moments-page.css'), 'utf8');
  const js = fs.readFileSync(path.join(pub, 'assets', 'js', 'moments-page.js'), 'utf8');

  ['id="mpProgress"', 'id="mpProgressBar"', 'id="cfSkeleton"', 'id="mpBackTop"', 'id="mpBackTopRing"'].forEach((m) =>
    assert.ok(html.includes(m), '页面缺少升级节点 ' + m)
  );
  ['showSkeletons', 'clearSkeletons', 'sk-title', 'sk-shimmer', '--enter-i', 'prefetchNext', 'requestIdleCallback',
    'SCROLL_AHEAD_FAST', 'IntersectionObserver', 'aria-busy', 'mpBackTopRing', 'cf-end-text', 'cf-status'].forEach((m) =>
    assert.ok((js + css).includes(m), '缺少升级实现 ' + m)
  );
  ['.mp-progress', '.mp-backtop', '.mp-ring-fg', '.mp-skeleton-grid', '.sk-title', '@keyframes sk-shimmer',
    '@keyframes moment-card-sheen', '.moment-item.is-new', '@keyframes cf-bounce', '.cf-end-line', '.cf-retry'].forEach((m) =>
    assert.ok(css.includes(m), '缺少升级样式 ' + m)
  );
  assert.ok(!/moment-item:nth-child/.test(css), '旧的整体错峰延迟应替换为按批次 --enter-i');
  assert.ok(prefersReducedMotion(css), '应声明减少动态效果时禁用新动效');
});

test('列表样式：默认卡片样式，可保存切换，非法值报错', () => {
  assert.equal(friends.momentsListStyle(), 'card');
  assert.equal(friends.saveMomentsListStyle('minimal'), 'minimal');
  assert.equal(friends.momentsListStyle(), 'minimal');
  assert.equal(friends.saveMomentsListStyle('card'), 'card');
  assert.equal(friends.momentsListStyle(), 'card');
  assert.throws(() => friends.saveMomentsListStyle('unknown'), /列表样式/);
  assert.throws(() => friends.saveMomentsListStyle(''), /列表样式/);
  assert.equal(friends.momentsListStyle(), 'card');
});

test('后台倒数第一行上方有列表样式选择框，当前样式排第一', () => {
  const admin = fs.readFileSync(path.join(__dirname, '..', 'public', 'admin.html'), 'utf8');
  const panel = admin.slice(admin.indexOf('id="panel-moments"'), admin.indexOf('id="panel-settings"'));
  const stylePos = panel.indexOf('id="momentsStyleCard"');
  const descPos = panel.indexOf('>说明</div>');
  const bannerPos = panel.indexOf('id="momentsBannerCard"');
  assert.ok(stylePos > bannerPos, '列表样式卡片应位于 Banner 卡片之后');
  assert.ok(descPos > stylePos, '列表样式卡片应位于说明卡片之前（倒数第一行上方）');
  assert.ok(panel.includes('id="msGrid"') && panel.includes('id="msSaveBtn"'), '缺少列表样式选择区或保存按钮');
  assert.ok(!panel.includes('<select id="msStyle"'), '列表样式应改为预览 + 单选按钮，不再使用下拉框');
  const radios = [...panel.matchAll(/<input type="radio" name="msStyle" value="([a-z]+)"( checked)?/g)];
  assert.deepEqual(radios.map((r) => r[1]), ['card', 'split', 'compact', 'minimal']);
  assert.ok(radios[0][2] === ' checked', '第一项（当前卡片样式）的单选按钮应默认选中');
  assert.ok(radios.slice(1).every((r) => !r[2]), '其余单选项默认不选中');
  ['ms-card-title', 'ms-card-summary', 'ms-card-bottom', 'ms-card-avatar', 'ms-card-author', 'ms-card-time'].forEach((cls) =>
    assert.ok(panel.includes(cls), '预览卡片缺少 ' + cls)
  );
  assert.ok(/<input type="radio" name="msStyle" value="card" checked \/>[\s\S]{0,80}卡片三列（当前样式）/.test(panel), '默认样式文字应排第一并在单选下方');
  const adminCss = fs.readFileSync(path.join(__dirname, '..', 'public', 'assets', 'style', 'admin.css'), 'utf8');
  ['.ms-grid', '.ms-opt', '.ms-stage', '.ms-pick', '.ms-opt[data-ms-style="split"]', '.ms-opt[data-ms-style="minimal"]'].forEach((sel) =>
    assert.ok(adminCss.includes(sel), '后台样式缺少 ' + sel)
  );
  const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'assets', 'style', 'moments-page.css'), 'utf8');
  ['body[data-mp-style="split"]', 'body[data-mp-style="compact"]', 'body[data-mp-style="minimal"]'].forEach((sel) =>
    assert.ok(css.includes(sel), '缺少样式变体 ' + sel)
  );
  const pageJs = fs.readFileSync(path.join(__dirname, '..', 'public', 'assets', 'js', 'moments-page.js'), 'utf8');
  assert.ok(pageJs.includes("setAttribute('data-mp-style'"), '页面应按接口 listStyle 切换样式');
  assert.ok(pageJs.includes("var LIST_STYLES = ['card', 'split', 'compact', 'minimal']"), '页面样式白名单应与后台一致');
});

function prefersReducedMotion(css) {
  const i = css.indexOf('@media (prefers-reduced-motion: reduce)');
  if (i < 0) return false;
  const block = css.slice(i, i + 900);
  return block.includes('.moment-item.is-new') && block.includes('.cf-dots i') && block.includes('.mp-backtop');
}
