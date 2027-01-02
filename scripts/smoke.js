'use strict';

/**
 * HTTP 冒烟测试：起一个隔离实例（临时 DATA_DIR + 空闲端口），验证核心页面、接口与鉴权链路。
 * 用法：npm run smoke
 */

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const PASSWORD = 'Smoke-Passw0rd';
const results = [];

function record(name, ok, detail = '') {
  results.push({ name, ok, detail });
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ' — ' + detail : ''}`);
}

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

async function waitHealth(base, timeoutMs = 15000) {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    try {
      const res = await fetch(`${base}/healthz`);
      if (res.ok) return true;
    } catch {
      /* 还没启动 */
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  return false;
}

async function main() {
  const port = await freePort();
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'beacon-smoke-'));
  const base = `http://127.0.0.1:${port}`;
  const env = {
    ...process.env,
    PORT: String(port),
    HOST: '127.0.0.1',
    DATA_DIR: dataDir,
    ADMIN_PASSWORD: PASSWORD,
    AUTO_DISCOVER: '0',
    DISCOVER_INTERVAL_MIN: '600',
    NODE_ENV: 'test',
  };
  const child = spawn(process.execPath, ['server/index.js'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let logs = '';
  child.stdout.on('data', (d) => (logs += d));
  child.stderr.on('data', (d) => (logs += d));

  let cookie = '';
  const req = async (method, url, { body, auth = false, headers = {} } = {}) => {
    const h = { 'user-agent': 'Mozilla/5.0 (BeaconSmoke) AppleWebKit/537.36 Chrome/131.0', ...headers };
    if (auth && cookie) h.cookie = cookie;
    let payload;
    if (body !== undefined) {
      h['content-type'] = h['content-type'] || 'application/json';
      payload = typeof body === 'string' ? body : JSON.stringify(body);
    }
    const res = await fetch(`${base}${url}`, { method, headers: h, body: payload, redirect: 'manual' });
    const setCookie = res.headers.get('set-cookie');
    if (setCookie) cookie = setCookie.split(';')[0];
    return res;
  };

  try {
    if (!(await waitHealth(base))) {
      record('服务启动 /healthz', false, '超时未就绪');
      console.error(logs);
      process.exitCode = 1;
      return;
    }
    record('服务启动 /healthz', true);

    // ---------- 公开页面与静态资源 ----------
    for (const [name, url, type] of [
      ['状态页 /', '/', 'text/html'],
      ['管理后台 /admin', '/admin', 'text/html'],
      ['友链墙预览页 /friends', '/friends', 'text/html'],
      ['在线朋友圈 /moments', '/moments', 'text/html'],
      ['统一接入脚本 /beacon.js', '/beacon.js', 'javascript'],
      ['旧入口兼容 /status.js', '/status.js', 'javascript'],
      ['状态灯渲染器 /status-widget.js', '/status-widget.js', 'javascript'],
      ['博客脚本 /e.js', '/e.js', 'javascript'],
      ['流量埋点 /t.js', '/t.js', 'javascript'],
    ]) {
      const res = await req('GET', url);
      const ct = res.headers.get('content-type') || '';
      record(`GET ${url}`, res.status === 200 && ct.includes(type), `${res.status} ${ct}`);
    }

    const beaconBody = await (await req('GET', '/beacon.js')).text();
    const aliasStatus = await (await req('GET', '/status.js')).text();
    const widgetBody = await (await req('GET', '/status-widget.js')).text();
    record(
      '旧入口 /status.js 与 /beacon.js 返回同一脚本',
      beaconBody === aliasStatus && beaconBody.includes('__beaconUnified'),
      `bytes=${beaconBody.length}`
    );
    record(
      '/status-widget.js 是独立状态灯脚本，由 /beacon.js 按需装配',
      widgetBody !== beaconBody &&
        widgetBody.includes('__bmStatusWidget') &&
        widgetBody.includes('/api/summary.json') &&
        beaconBody.includes("'/status-widget.js'"),
      `widget=${widgetBody.length}B beacon=${beaconBody.length}B`
    );

    const sec = await req('GET', '/');
    const secHeaders = ['x-content-type-options', 'x-frame-options', 'content-security-policy', 'referrer-policy'];
    record('安全响应头齐全', secHeaders.every((k) => sec.headers.get(k)), secHeaders.map((k) => sec.headers.get(k)).join(' | '));

    // 友链预览页：外壳内嵌与博客一致的友链墙容器与渲染脚本，样式表可访问
    const friendsPageRes = await req('GET', '/friends');
    const friendsPageHtml = await friendsPageRes.text();
    record(
      '友链墙预览页 /friends 内嵌友链墙容器与渲染脚本',
      friendsPageRes.status === 200 &&
        friendsPageHtml.includes('data-friends data-apply') &&
        friendsPageHtml.includes('src="/e/friends.js"') &&
        /assets\/style\/friends-page\.css\?v=/.test(friendsPageHtml),
      `${friendsPageRes.status} bytes=${friendsPageHtml.length}`
    );
    const fpCssRes = await req('GET', '/assets/style/friends-page.css');
    record(
      '友链预览页外壳样式可访问',
      fpCssRes.status === 200 && (fpCssRes.headers.get('content-type') || '').includes('text/css'),
      `${fpCssRes.status} ${fpCssRes.headers.get('content-type') || ''}`
    );
    const wpFriendsRes = await req('GET', '/e/friends.js');
    const wpFriendsBody = await wpFriendsRes.text();
    record(
      '友链墙渲染脚本 /e/friends.js 可访问',
      wpFriendsRes.status === 200 &&
        (wpFriendsRes.headers.get('content-type') || '').includes('javascript') &&
        wpFriendsBody.includes('window.BeaconFriends'),
      `${wpFriendsRes.status} bytes=${wpFriendsBody.length}`
    );

    const ver = await (await req('GET', '/api/version')).json();
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
    record('GET /api/version 与 package.json 一致', ver.version === pkg.version, `v${ver.version}`);

    const statusRes = await req('GET', '/api/status');
    const statusJson = await statusRes.json();
    record('GET /api/status', statusRes.status === 200 && Array.isArray(statusJson.groups), `groups=${statusJson.groups?.length}`);

    const sumRes = await req('GET', '/api/summary.json');
    const sum = await sumRes.json();
    record(
      'GET /api/summary.json 展示契约',
      sumRes.status === 200 &&
        sum.apiVersion === 1 &&
        ['ok', 'warn', 'danger', 'maintenance', 'unknown'].includes(sum.level) &&
        typeof sum.text === 'string' &&
        typeof sum.tooltip === 'string' &&
        typeof sum.href === 'string' &&
        Number(sum.refreshInterval) >= 15,
      `level=${sum.level} text=${sum.text} interval=${sum.refreshInterval}`
    );

    const traverse = await req('GET', '/assets/js/../server/index.js');
    record('静态目录路径穿越被拒', traverse.status === 404, `HTTP ${traverse.status}`);

    const noApi = await req('GET', '/api/not-exist');
    record('未知接口返回 JSON 404', noApi.status === 404 && (await noApi.json()).error, `HTTP ${noApi.status}`);

    // ---------- 公开写接口 ----------
    const collect = await req('POST', '/api/e/collect', { body: { p: '/smoke-post', t: '冒烟文章', vid: 'v-smoke-1' } });
    record('POST /api/e/collect', collect.status === 204 || collect.status === 200, `HTTP ${collect.status}`);

    const act = await req('POST', '/api/e/act', { body: { p: '/smoke-post', a: 'like', vid: 'v-smoke-1' } });
    record('POST /api/e/act 点赞', act.status === 200, `HTTP ${act.status}`);

    const counts = await (await req('GET', '/api/e/counts?keys=/smoke-post&vid=v-smoke-1')).json();
    const likeCount = counts?.data?.['/smoke-post']?.like;
    record('GET /api/e/counts 读到点赞数', likeCount === 1, JSON.stringify(counts?.data?.['/smoke-post']).slice(0, 100));

    const beacon = await req('POST', '/api/t/beacon', {
      body: JSON.stringify({ type: 'arrive', path: '/smoke-post', sid: 's-smoke-1' }),
      headers: { 'user-agent': 'Mozilla/5.0 SmokeTest', 'content-type': 'text/plain' },
    });
    record('POST /api/t/beacon 流量埋点', beacon.status === 204 || beacon.status === 200, `HTTP ${beacon.status}`);

    const apiNoTok = await req('GET', '/api/t/api?action=overview');
    record('开放接口无令牌被拒', apiNoTok.status === 401 || apiNoTok.status === 403, `HTTP ${apiNoTok.status}`);

    for (const url of [
      '/api/e/friends.json',
      '/api/e/link.json',
      '/api/e/link.json?random=1',
      '/api/e/moments.json',
      '/api/e/moments/articles',
      '/api/e/site-info',
      '/api/e/maintenance.json',
    ]) {
      const res = await req('GET', url);
      record(`GET ${url}`, res.status === 200, `HTTP ${res.status}`);
    }

    // ---------- 未登录访问后台接口 ----------
    const guardCases = [
      ['GET', '/api/admin/monitors'],
      ['POST', '/api/admin/monitors'],
      ['GET', '/api/admin/settings'],
      ['PUT', '/api/admin/settings'],
      ['GET', '/api/admin/backup'],
      ['POST', '/api/admin/discover'],
      ['POST', '/api/admin/cert/renew'],
      ['GET', '/api/admin/notify/channels'],
      ['GET', '/api/admin/maintenance'],
      ['GET', '/api/admin/friends'],
      ['GET', '/api/admin/friends/export'],
      ['POST', '/api/admin/friends/speed'],
      ['POST', '/api/admin/friends/1/speed'],
      ['GET', '/api/admin/traffic/overview'],
      ['PUT', '/api/admin/traffic/settings'],
      ['GET', '/api/admin/index'],
      ['POST', '/api/admin/index/scan'],
      ['GET', '/api/admin/friend-inspect'],
      ['POST', '/api/admin/friend-inspect/run'],
      ['GET', '/api/admin/report'],
      ['POST', '/api/admin/report/send'],
    ];
    let guardOk = true;
    for (const [m, u] of guardCases) {
      const res = await req(m, u, { body: m === 'GET' ? undefined : {} });
      if (res.status !== 401) {
        guardOk = false;
        record(`未登录 ${m} ${u} 应为 401`, false, `HTTP ${res.status}`);
      }
    }
    record('未登录访问后台接口全部 401', guardOk, `${guardCases.length} 个接口`);

    const forged = await req('GET', '/api/admin/monitors', { headers: { cookie: 'lh_token=9999999999999.forged' } });
    record('伪造 Cookie 被拒', forged.status === 401, `HTTP ${forged.status}`);

    // ---------- 登录 ----------
    const badLogin = await req('POST', '/api/admin/login', { body: { password: 'wrong-password' } });
    record('错误密码登录 401', badLogin.status === 401, `HTTP ${badLogin.status}`);

    const login = await req('POST', '/api/admin/login', { body: { password: PASSWORD } });
    record('正确密码登录', login.status === 200 && cookie.startsWith('lh_token='), `HTTP ${login.status}`);

    const csrf = await req('PUT', '/api/admin/settings', {
      auth: true,
      body: { site_title: '被跨站改掉' },
      headers: { origin: 'https://evil.example' },
    });
    const csrfVerify = await (await req('GET', '/api/status')).json();
    record(
      '跨站 Origin 写后台被拒（403 且未生效）',
      csrf.status === 403 && csrfVerify.site?.title !== '被跨站改掉',
      `HTTP ${csrf.status}`
    );
    const sameOrigin = await req('PUT', '/api/admin/settings', {
      auth: true,
      body: { site_title: '本站修改' },
      headers: { origin: base },
    });
    record('同源 Origin 写后台正常', sameOrigin.status === 200, `HTTP ${sameOrigin.status}`);

    const session = await (await req('GET', '/api/admin/session', { auth: true })).json();
    record('GET /api/admin/session', session.authed === true, JSON.stringify(session));

    const list = await (await req('GET', '/api/admin/monitors', { auth: true })).json();
    record('GET /api/admin/monitors', Array.isArray(list) || Array.isArray(list.monitors), `count=${(list.monitors || list).length}`);

    // ---------- 监控项 CRUD + 检测 ----------
    const created = await req('POST', '/api/admin/monitors', {
      auth: true,
      body: { name: '冒烟测试项', url: `${base}/healthz`, group_name: '冒烟', interval_sec: 60, expected_status: '200' },
    });
    const createdJson = await created.json();
    const id = createdJson.id || createdJson.monitor?.id;
    record('新增监控项', created.status === 200 && id, `id=${id}`);

    const check = await req('POST', `/api/admin/monitors/${id}/check`, { auth: true });
    const checkJson = await check.json();
    record('立即检测本机 /healthz 成功', check.status === 200 && checkJson.ok !== false, JSON.stringify(checkJson).slice(0, 120));

    const statusAfter = await (await req('GET', '/api/status')).json();
    const found = statusAfter.groups.some((g) => g.monitors.some((m) => m.name === '冒烟测试项'));
    record('公开状态页出现新监控项', found);

    const updated = await req('PUT', `/api/admin/monitors/${id}`, {
      auth: true,
      body: { name: '冒烟测试项-改', url: `${base}/healthz`, group_name: '冒烟', interval_sec: 60, expected_status: '200' },
    });
    const updatedJson = await updated.json();
    record('修改监控项', updated.status === 200 && updatedJson.monitor?.name === '冒烟测试项-改', `HTTP ${updated.status}`);

    // ---------- 设置 / 备份 / 流量 / 通知 / 维护 ----------
    const settings = await req('PUT', '/api/admin/settings', { auth: true, body: { site_title: '冒烟站点' } });
    const settingsJson = await settings.json();
    record('修改站点设置', settings.status === 200 && settingsJson.settings?.site_title === '冒烟站点');
    const statusTitle = await (await req('GET', '/api/status')).json();
    record('状态页标题同步', statusTitle.site?.title === '冒烟站点', statusTitle.site?.title);

    const backup = await req('GET', '/api/admin/backup', { auth: true });
    const buf = Buffer.from(await backup.arrayBuffer());
    record('在线备份下载', backup.status === 200 && buf.subarray(0, 15).toString() === 'SQLite format 3', `${buf.length} bytes`);

    const badEmail = await req('POST', '/api/admin/notify/channels', {
      auth: true,
      body: { name: '坏邮箱', type: 'email', config: { host: 'smtp.qq.com', to: 'not-an-email' } },
    });
    record('邮箱渠道配置校验', badEmail.status === 400, `HTTP ${badEmail.status}`);
    const emailCh = await req('POST', '/api/admin/notify/channels', {
      auth: true,
      body: {
        name: '冒烟邮箱',
        type: 'email',
        config: {
          host: '127.0.0.1',
          port: 1,
          secure: false,
          user: 'bot@example.com',
          pass: 'smoke-pass',
          to: 'me@example.com',
        },
        active: 0,
        cooldown_sec: 30,
      },
    });
    const emailChJson = await emailCh.json();
    record(
      '创建邮箱渠道并脱敏',
      emailCh.status === 200 && emailChJson.channel?.config?.pass === '****',
      `HTTP ${emailCh.status}`
    );

    for (const [name, url] of [
      ['通知渠道', '/api/admin/notify/channels'],
      ['通知记录', '/api/admin/notify/logs'],
      ['维护窗口', '/api/admin/maintenance'],
      ['友链列表', '/api/admin/friends'],
      ['流量概览', '/api/admin/traffic/overview'],
      ['流量设置', '/api/admin/traffic/settings'],
      ['发现状态', '/api/admin/discover'],
      ['证书状态', '/api/admin/cert'],
      ['收录提交', '/api/admin/index'],
      ['友链巡检', '/api/admin/friend-inspect'],
      ['运营周报', '/api/admin/report'],
    ]) {
      const res = await req('GET', url, { auth: true });
      record(`GET ${url}（${name}）`, res.status === 200, `HTTP ${res.status}`);
    }

    const expRes = await req('GET', '/api/admin/friends/export?format=yml', { auth: true });
    const expType = expRes.headers.get('content-type') || '';
    const expDisp = expRes.headers.get('content-disposition') || '';
    record(
      '导出友链 link.yml',
      expRes.status === 200 && /yaml/.test(expType) && /attachment/.test(expDisp),
      `HTTP ${expRes.status} ${expType}`
    );

    // 内容自动化：配置校验、周报预览与发送（无渠道时返回可读错误）
    const badIdx = await req('PUT', '/api/admin/index/config', { auth: true, body: { bing_key: 'short' } });
    record('收录提交 IndexNow Key 校验', badIdx.status === 400, `HTTP ${badIdx.status}`);
    const savedIdx = await req('PUT', '/api/admin/index/config', {
      auth: true,
      body: { baidu_token: 'smoke-token', bing_key: 'smoke-key-1234', interval_hours: 6, auto: true },
    });
    const savedIdxJson = await savedIdx.json();
    record(
      '收录提交配置保存',
      savedIdx.status === 200 && savedIdxJson.config?.baidu_token === 'smoke-token' && savedIdxJson.counts?.total === 0,
      `HTTP ${savedIdx.status}`
    );
    const idxScan = await req('POST', '/api/admin/index/scan', { auth: true });
    const idxScanJson = await idxScan.json();
    record('收录提交扫描（无站点地址时给出可读提示）', idxScan.status === 200 && idxScanJson.ok === false && idxScanJson.error, JSON.stringify(idxScanJson).slice(0, 80));

    const insCfg = await req('PUT', '/api/admin/friend-inspect/config', { auth: true, body: { hours: 12, cert_alert_days: 14 } });
    const insCfgJson = await insCfg.json();
    record('友链巡检配置保存', insCfg.status === 200 && insCfgJson.config?.hours === 12, `HTTP ${insCfg.status}`);

    const wallGet = await req('GET', '/api/admin/friends/wall', { auth: true });
    const wallGetJson = await wallGet.json();
    record(
      '友链墙分组标准默认阶梯',
      wallGet.status === 200 &&
        wallGetJson.tiers?.length === 5 &&
        wallGetJson.tiers[0]?.name === '生产队的驴' &&
        wallGetJson.tiers[0]?.emoji === '🐴' &&
        wallGetJson.tiers[4]?.min === 0 &&
        wallGetJson.roam_emoji === '🌍' &&
        wallGetJson.roam === '周游列国中' &&
        wallGetJson.hole_emoji === '👻' &&
        wallGetJson.hole_days === 7 &&
        wallGetJson.hero_apply_icon === '' &&
        wallGetJson.hero_apply_url === '#bf-apply',
      `HTTP ${wallGet.status}`
    );
    const wallBad = await req('PUT', '/api/admin/friends/wall', {
      auth: true,
      body: { tiers: [{ min: 1, name: 'x' }], roam: 'y', hole_days: 7 },
    });
    record('友链墙分组标准校验（档位不足返回 400）', wallBad.status === 400, `HTTP ${wallBad.status}`);
    const wallPut = await req('PUT', '/api/admin/friends/wall', {
      auth: true,
      body: {
        tiers: [
          { min: 30, name: '甲' },
          { min: 12, name: '乙' },
          { min: 6, name: '丙' },
          { min: 1, name: '丁' },
          { min: 0, name: '戊' },
        ],
        roam: '己',
        hole_days: 10,
      },
    });
    const wallPutJson = await wallPut.json();
    record(
      '友链墙分组标准保存并下发到公开接口',
      wallPut.status === 200 && wallPutJson.hole_days === 10,
      `HTTP ${wallPut.status}`
    );
    const pubFriends = await (await req('GET', '/api/e/friends.json')).json();
    record(
      '公开友链接口带分组标准',
      pubFriends.wall?.tiers?.[0]?.name === '甲' &&
        pubFriends.wall?.roam === '己' &&
        typeof pubFriends.wall?.tiers?.[0]?.desc === 'string' &&
        typeof pubFriends.wall?.roam_desc === 'string' &&
        typeof pubFriends.wall?.hole_emoji === 'string' &&
        typeof pubFriends.wall?.hero_apply_icon === 'string' &&
        typeof pubFriends.wall?.hero_bg === 'string' &&
        Array.isArray(pubFriends.fishing) &&
        Array.isArray(pubFriends.links),
      `HTTP 200`
    );

    // 头图背景图：上传（raw image body）→ 存 DATA_DIR/uploads → 公开可访问 → hero_bg 保存并下发
    const png1x1 = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
      'base64'
    );
    const upAnon = await fetch(`${base}/api/admin/friends/wall/hero-bg`, {
      method: 'POST',
      headers: { 'content-type': 'image/png' },
      body: png1x1,
    });
    record('头图背景图上传未登录被拒', upAnon.status === 401, `HTTP ${upAnon.status}`);
    const upBad = await fetch(`${base}/api/admin/friends/wall/hero-bg`, {
      method: 'POST',
      headers: { cookie, 'content-type': 'image/png' },
      body: Buffer.from('not an image at all'),
    });
    record('头图背景图上传拒绝非图片内容', upBad.status === 400, `HTTP ${upBad.status}`);
    const upRes = await fetch(`${base}/api/admin/friends/wall/hero-bg`, {
      method: 'POST',
      headers: { cookie, 'content-type': 'image/png' },
      body: png1x1,
    });
    const upJson = await upRes.json().catch(() => ({}));
    const upFile = upJson.url ? await fetch(`${base}${upJson.url}`) : null;
    const upFileBuf = upFile ? Buffer.from(await upFile.arrayBuffer()) : Buffer.alloc(0);
    record(
      '头图背景图上传并可通过 /uploads 访问',
      upRes.status === 200 &&
        /^\/uploads\/hero-[0-9a-f]+\.png$/.test(upJson.url || '') &&
        upFile?.status === 200 &&
        upFileBuf.equals(png1x1),
      `HTTP ${upRes.status} ${upJson.url || ''}`
    );
    const wallBgPut = await req('PUT', '/api/admin/friends/wall', { auth: true, body: { ...wallPutJson, hero_bg: upJson.url } });
    const wallBgJson = await wallBgPut.json();
    const pubAfterBg = await (await req('GET', '/api/e/friends.json')).json();
    record(
      '头图背景图保存并下发到公开接口',
      wallBgPut.status === 200 && wallBgJson.hero_bg === upJson.url && pubAfterBg.wall?.hero_bg === upJson.url,
      `HTTP ${wallBgPut.status} hero_bg=${pubAfterBg.wall?.hero_bg || ''}`
    );

    const speedAll = await req('POST', '/api/admin/friends/speed', { auth: true });
    const speedAllJson = await speedAll.json();
    record(
      '全部测速（空列表返回结构）',
      speedAll.status === 200 && speedAllJson.total === 0 && Array.isArray(speedAllJson.results),
      `HTTP ${speedAll.status} ${JSON.stringify(speedAllJson).slice(0, 60)}`
    );
    const speedOne = await req('POST', '/api/admin/friends/999999/speed', { auth: true });
    record('单条测速（不存在的友链返回 404）', speedOne.status === 404, `HTTP ${speedOne.status}`);

    const report = await (await req('GET', '/api/admin/report', { auth: true })).json();
    record(
      '运营周报预览结构完整',
      Boolean(report.preview && report.preview.title && report.preview.text && report.preview.data),
      report.preview?.title || ''
    );
    const repSend = await req('POST', '/api/admin/report/send', { auth: true });
    const repSendJson = await repSend.json();
    record(
      '未配置通知渠道时手动发周报返回可读错误',
      repSend.status === 200 && repSendJson.result?.ok === false && /渠道/.test(repSendJson.result?.error || ''),
      repSendJson.result?.error || ''
    );

    const del = await req('DELETE', `/api/admin/monitors/${id}`, { auth: true });
    record('删除监控项', del.status === 200, `HTTP ${del.status}`);

    const logout = await req('POST', '/api/admin/logout', { auth: true });
    record('退出登录', logout.status === 200, `HTTP ${logout.status}`);
    const afterLogout = await req('GET', '/api/admin/monitors', { headers: { cookie: cookie } });
    record('退出后旧会话令牌立即失效', afterLogout.status === 401, `HTTP ${afterLogout.status}`);
  } finally {
    child.kill();
    await new Promise((r) => setTimeout(r, 300));
    fs.rmSync(dataDir, { recursive: true, force: true });
  }

  const failed = results.filter((r) => !r.ok);
  console.log(`\n冒烟结果：${results.length - failed.length}/${results.length} 通过`);
  if (failed.length) process.exitCode = 1;
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
