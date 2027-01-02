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
  ['<th style="width:52px">头像</th>', '<th style="width:86px">文章图片</th>', '<th>标题</th>', '<th>文章描述</th>', '<th>URL</th>', '<th>站长名称</th>', '<th>时间</th>'].forEach((th) =>
    assert.ok(panel.includes(th), '友圈文章表格缺少列 ' + th)
  );
  const tableSeg = panel.slice(panel.indexOf('moment-table'), panel.indexOf('id="momentRows"'));
  const thOrder = [...tableSeg.matchAll(/<th[^>]*>([^<]+)<\/th>/g)].map((m) => m[1]);
  assert.deepEqual(thOrder, ['文章图片', '标题', '文章描述', 'URL', '头像', '站长名称', '时间', '操作'], '友圈文章表格列顺序应为 文章图片/标题/文章描述/URL/头像/站长名称/时间/操作');
  ['moment-ava-wrap', 'moment-ava', 'moment-ava-fallback', 'moment-url', 'moment-desc', 'briefDesc'].forEach((cls) => {
    assert.ok(adminJs.includes(cls), '友圈文章行渲染缺少 ' + cls);
  });
  ['moment-cover-wrap', 'moment-cover', '/api/e/moments/cover?id=', 'colspan="8"'].forEach((m) => {
    assert.ok(adminJs.includes(m), '友圈文章图片列渲染缺少 ' + m);
  });
  const adminCssTxt = fs.readFileSync(path.join(pub, 'assets', 'style', 'admin.css'), 'utf8');
  ['.moment-cover-wrap', '.moment-cover'].forEach((cls) => {
    assert.ok(adminCssTxt.includes(cls), '缺少文章图片列样式 ' + cls);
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
  assert.equal(friends.saveMomentsListStyle('list'), 'list');
  assert.equal(friends.momentsListStyle(), 'list');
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
  assert.deepEqual(radios.map((r) => r[1]), ['card', 'list']);
  assert.ok(radios[0][2] === ' checked', '第一项（当前卡片样式）的单选按钮应默认选中');
  assert.ok(radios.slice(1).every((r) => !r[2]), '其余单选项默认不选中');
  ['ms-card-title', 'ms-card-summary', 'ms-card-bottom', 'ms-card-avatar', 'ms-card-author', 'ms-card-time'].forEach((cls) =>
    assert.ok(panel.includes(cls), '预览卡片缺少 ' + cls)
  );
  assert.ok(/<input type="radio" name="msStyle" value="card" checked \/>[\s\S]{0,80}卡片三列（当前样式）/.test(panel), '默认样式文字应排第一并在单选下方');
  const adminCss = fs.readFileSync(path.join(__dirname, '..', 'public', 'assets', 'style', 'admin.css'), 'utf8');
  ['.ms-grid', '.ms-opt', '.ms-stage', '.ms-pick'].forEach((sel) =>
    assert.ok(adminCss.includes(sel), '后台样式缺少 ' + sel)
  );
  ['split', 'compact', 'minimal'].forEach((old) => {
    assert.ok(!panel.includes('data-ms-style="' + old + '"'), '后台应删除旧样式选项 ' + old);
    assert.ok(!adminCss.includes('data-ms-style="' + old + '"'), '后台应删除旧样式预览 CSS ' + old);
  });
  const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'assets', 'style', 'moments-page.css'), 'utf8');
  ['split', 'compact', 'minimal'].forEach((old) => {
    assert.ok(!css.includes('body[data-mp-style="' + old + '"]'), '页面应删除旧样式 CSS ' + old);
  });
  const pageJs = fs.readFileSync(path.join(__dirname, '..', 'public', 'assets', 'js', 'moments-page.js'), 'utf8');
  assert.ok(pageJs.includes("setAttribute('data-mp-style'"), '页面应按接口 listStyle 切换样式');
  assert.ok(pageJs.includes("var LIST_STYLES = ['card', 'list']"), '页面样式白名单应与后台一致');
});

test('feed 封面解析：enclosure / media:content / 正文 img 都能取出封面图', () => {
  const feed = require('../server/feed');
  const xml = `<?xml version="1.0"?><rss><channel>
    <item><title>带 enclosure</title><link>https://a.example.com/p1</link>
      <enclosure url="https://cdn.a.example.com/cover.jpg" type="image/jpeg" length="1234"/></item>
    <item><title>播客音频不算</title><link>https://a.example.com/p2</link>
      <enclosure url="https://cdn.a.example.com/ep.mp3" type="audio/mpeg"/></item>
    <item><title>media content</title><link>https://a.example.com/p3</link>
      <media:content url="https://cdn.a.example.com/m.webp" medium="image"/></item>
    <item><title>正文第一张图</title><link>https://a.example.com/p4</link>
      <description><![CDATA[<p>你好</p><img src="/img/inside.png" alt=""></description></item>
    <item><title>转义正文</title><link>https://a.example.com/p5</link>
      <content:encoded>&lt;p&gt;&lt;img src="https://cdn.a.example.com/esc.png"&gt;&lt;/p&gt;</content:encoded></item>
    <item><title>没图</title><link>https://a.example.com/p6</link></item>
  </channel></rss>`;
  const posts = feed.parseFeed(xml, 'https://a.example.com/atom.xml');
  const byTitle = Object.fromEntries(posts.map((p) => [p.title, p]));
  assert.equal(byTitle['带 enclosure'].image, 'https://cdn.a.example.com/cover.jpg');
  assert.equal(byTitle['播客音频不算'].image, '');
  assert.equal(byTitle['media content'].image, 'https://cdn.a.example.com/m.webp');
  assert.equal(byTitle['正文第一张图'].image, 'https://a.example.com/img/inside.png');
  assert.equal(byTitle['转义正文'].image, 'https://cdn.a.example.com/esc.png');
  assert.equal(byTitle['没图'].image, '');
});

test('文章页封面解析：og:image > twitter:image > 正文首图，过滤占位图', () => {
  const feed = require('../server/feed');
  const og =
    '<html><head><meta content="https://cdn.x.example.com/og.webp" property="og:image"></head><body><img src="/a.png"></body></html>';
  assert.equal(feed.extractCover(og, 'https://x.example.com/post/1'), 'https://cdn.x.example.com/og.webp');
  const tw = '<html><head><meta name="twitter:image" content="/tw.jpg"></head></html>';
  assert.equal(feed.extractCover(tw, 'https://x.example.com/post/1'), 'https://x.example.com/tw.jpg');
  const body =
    '<html><body><div class="logo"><img src="/logo.png"></div><article><p>x</p><img src="https://pic.x.example.com/real.png"></article></body></html>';
  assert.equal(feed.extractCover(body, 'https://x.example.com/post/1'), 'https://pic.x.example.com/real.png');
  const none = '<html><head></head><body><img src="/img/friend_404.gif"><img src="data:image/png;base64,xx"></body></html>';
  assert.equal(feed.extractCover(none, 'https://x.example.com/post/1'), '');
});

test('momentCover: 已存封面直接返回，确认无封面走缓存，非法 id 返回空', async () => {
  const { db } = require('../server/db');
  const now = Date.now();
  const linkId = db
    .prepare("INSERT INTO friend_link (name, url, status, created_at) VALUES (?, ?, 'approved', ?)")
    .run('封面测试站', 'https://cover.example.com', now).lastInsertRowid;
  const insPost = db.prepare(
    'INSERT INTO friend_post (link_id, title, url, summary, image, cover_checked_at, published_at, fetched_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
  );
  const withImg = insPost.run(
    linkId, '有封面的文章', 'https://cover.example.com/a', '', 'https://cdn.cover.example.com/a.jpg', now, now, now
  ).lastInsertRowid;
  const checked = insPost.run(linkId, '确认无封面', 'https://cover.example.com/b', '', null, now, now, now).lastInsertRowid;
  assert.equal(await friends.momentCover(withImg), 'https://cdn.cover.example.com/a.jpg');
  assert.equal(await friends.momentCover(checked), '');
  assert.equal(await friends.momentCover(0), '');
  assert.equal(await friends.momentCover('abc'), '');
  const dirty = insPost.run(linkId, '脏封面', 'https://cover.example.com/c', '', 'javascript:alert(1)', now, now, now).lastInsertRowid;
  assert.equal(await friends.momentCover(dirty), '', '数据库里的非法封面地址不应直接返回');
  assert.equal(friends.coverStatus().requests > 0, true, '应提供封面解析运行状态');
  const listed = friends.momentArticles({ offset: 0, limit: 40 });
  assert.ok(listed.items.some((it) => it.image === 'https://cdn.cover.example.com/a.jpg'), '文章接口应下发 image 字段');
});

test('列表样式第二项：thyuu 风格图文列表（后台预览、页面模板、按需封面接口）', () => {
  const pub = path.join(__dirname, '..', 'public');
  const admin = fs.readFileSync(path.join(pub, 'admin.html'), 'utf8');
  const adminCss = fs.readFileSync(path.join(pub, 'assets', 'style', 'admin.css'), 'utf8');
  const adminJs = fs.readFileSync(path.join(pub, 'assets', 'js', 'admin.js'), 'utf8');
  const css = fs.readFileSync(path.join(pub, 'assets', 'style', 'moments-page.css'), 'utf8');
  const js = fs.readFileSync(path.join(pub, 'assets', 'js', 'moments-page.js'), 'utf8');

  // 后台：图文列表排在第二项，带对应预览卡片
  const radios = [...admin.matchAll(/<input type="radio" name="msStyle" value="([a-z]+)"( checked)?/g)];
  assert.deepEqual(radios.map((r) => r[1]), ['card', 'list']);
  assert.ok(radios[1][2] !== ' checked', '第二项默认不选中');
  assert.ok(admin.includes('data-ms-style="list"'), '后台缺少图文列表预览卡片');
  ['class="ms-ty"', 'ms-ty-head', 'ms-ty-title', 'ms-ty-desc', 'ms-ty-thumb', 'ms-ty-go', '图文列表（thyuu 风格）'].forEach((cls) =>
    assert.ok(admin.includes(cls), '后台图文列表预览缺少 ' + cls)
  );
  assert.ok(adminJs.includes("MOMENTS_LIST_STYLES = ['card', 'list']"), '后台样式白名单应按顺序包含 list');
  assert.ok(adminCss.includes('.ms-opt[data-ms-style="list"] .ms-ty'), '缺少图文列表预览样式');

  // 服务端白名单
  assert.equal(friends.saveMomentsListStyle('list'), 'list');
  assert.equal(friends.momentsListStyle(), 'list');
  assert.equal(friends.saveMomentsListStyle('card'), 'card');

  // 页面脚本模板与样式
  assert.ok(js.includes("var LIST_STYLES = ['card', 'list']"), '页面样式白名单应与后台一致');
  ['ml-head', 'ml-author', 'ml-date', 'ml-go', 'moment-main', 'ml-thumb', 'ml-thumb-ph', 'is-empty', 'API_COVER', '/api/e/moments/cover', 'sk-thumb'].forEach((m) =>
    assert.ok(js.includes(m), '列表卡片脚本缺少 ' + m)
  );
  ['body[data-mp-style="list"]', '.ml-head', '.ml-author', '.ml-date', '.ml-go', '.ml-thumb', '.ml-thumb-ph', '.sk.sk-thumb', 'grid-template-columns: minmax(0, 1fr) 100px', '@keyframes ml-thumb-in'].forEach((sel) =>
    assert.ok(css.includes(sel), '缺少列表样式 ' + sel)
  );
  assert.ok(/moments-cover-/.test(js), '预览演示应带本地封面图');
  [1, 2, 3, 4].forEach((n) =>
    assert.ok(fs.existsSync(path.join(pub, 'assets', 'images', 'moments-cover-' + n + '.svg')), '缺少演示封面图 ' + n)
  );
  const route = fs.readFileSync(path.join(__dirname, '..', 'server', 'routes', 'friends.js'), 'utf8');
  assert.ok(route.includes("router.get('/api/e/moments/cover'"), '缺少封面接口路由');
  assert.ok(route.includes('friends.momentCover'), '封面接口应调用 momentCover');

  // 布局规范：list 样式一行两列（≥961px）与单列通栏（≤960px），左右边界与 card 三列样式一致，不再收窄居中
  assert.ok(
    css.includes('body[data-mp-style="list"] .moment-item { width: 50%; display: flex; }'),
    'list 样式桌面端应为一行两列（每列 50%）且等高拉伸'
  );
  assert.ok(
    !/data-mp-style="list"[^{}]*\{[^}]*max-width:\s*860px/.test(css),
    'list 样式不应再把网格 / 标题行收窄成 860px 居中'
  );
  const listNarrow = css.slice(css.indexOf('@media (max-width: 960px)'));
  assert.ok(
    /body\[data-mp-style="list"\] \.moment-item \{ width: 100%; \}/.test(listNarrow.slice(0, 120)),
    '≤960px 时 list 样式应切为单列通栏'
  );
  assert.ok(
    !/@media \(max-width: 1024px\) \{\s*body\[data-mp-style="list"\]/.test(css),
    '旧的 1024px 单列断点应已移除'
  );
  assert.ok(
    /body\[data-mp-style="list"\] \.moment-item \.moment-card \{\r?\n  flex: 1 1 auto;/.test(css),
    'list 卡片应在同行内等高拉伸'
  );
  const page = fs.readFileSync(path.join(pub, 'moments.html'), 'utf8');
  assert.ok(page.includes('moments-page.css?v=20270102e'), '页面应引用新版样式（防缓存）');
});

function prefersReducedMotion(css) {
  const i = css.indexOf('@media (prefers-reduced-motion: reduce)');
  if (i < 0) return false;
  const block = css.slice(i, i + 900);
  return block.includes('.moment-item.is-new') && block.includes('.cf-dots i') && block.includes('.mp-backtop');
}
