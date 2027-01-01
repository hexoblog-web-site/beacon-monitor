'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const test = require('node:test');
const assert = require('node:assert/strict');

// 独立数据目录：必须在 require('../server/notify') 之前设置（db.js 加载时就会打开数据库）
const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-email-test-'));
process.env.DATA_DIR = TMP_DIR;

const email = require('../server/notify/channels/email');
const { buildEvent } = require('../server/notify/format');
require('../server/migrations').runMigrations();
const notify = require('../server/notify');

/** 本地假 SMTP 服务：只实现测试需要的最小子集 */
function startSmtp({ rejectAuth = false } = {}) {
  const messages = [];
  const seen = { auth: null };
  const server = net.createServer((socket) => {
    socket.setEncoding('utf8');
    socket.write('220 test.local ESMTP\r\n');
    let buf = '';
    let dataMode = false;
    let step = null; // 'plain' | 'user' | 'pass'
    let loginUser = '';
    const answerAuth = (user, pass) => {
      seen.auth = { user, pass };
      socket.write(
        rejectAuth ? '535 5.7.8 Authentication failed\r\n' : '235 2.7.0 Authentication successful\r\n'
      );
    };
    socket.on('data', (chunk) => {
      buf += chunk;
      if (dataMode) {
        const end = buf.indexOf('\r\n.\r\n');
        if (end < 0) return;
        messages.push(buf.slice(0, end).replace(/\r\n\.\./g, '\r\n.'));
        buf = buf.slice(end + 5);
        dataMode = false;
        socket.write('250 2.0.0 Queued\r\n');
        return;
      }
      let idx;
      while ((idx = buf.indexOf('\r\n')) >= 0) {
        const line = buf.slice(0, idx);
        buf = buf.slice(idx + 2);
        if (step) {
          const value = Buffer.from(line, 'base64').toString('utf8');
          if (step === 'plain') {
            const parts = value.split('\0');
            step = null;
            answerAuth(parts[1], parts[2]);
          } else if (step === 'user') {
            loginUser = value;
            step = 'pass';
            socket.write('334 UGFzc3dvcmQ6\r\n');
          } else if (step === 'pass') {
            step = null;
            answerAuth(loginUser, value);
          }
          continue;
        }
        const upper = line.toUpperCase();
        if (upper.startsWith('EHLO') || upper.startsWith('HELO')) {
          socket.write('250-test.local\r\n250-AUTH PLAIN LOGIN\r\n250 SIZE 10485760\r\n');
        } else if (upper.startsWith('AUTH PLAIN')) {
          const rest = line.slice('AUTH PLAIN'.length).trim();
          if (rest) {
            const parts = Buffer.from(rest, 'base64').toString('utf8').split('\0');
            answerAuth(parts[1], parts[2]);
          } else {
            step = 'plain';
            socket.write('334 \r\n');
          }
        } else if (upper.startsWith('AUTH LOGIN')) {
          step = 'user';
          socket.write('334 VXNlcm5hbWU6\r\n');
        } else if (upper.startsWith('MAIL FROM') || upper.startsWith('RCPT TO')) {
          socket.write('250 2.1.0 OK\r\n');
        } else if (upper === 'DATA') {
          dataMode = true;
          socket.write('354 End data with <CR><LF>.<CR><LF>\r\n');
        } else if (upper === 'QUIT') {
          socket.write('221 2.0.0 Bye\r\n');
          socket.end();
        } else {
          socket.write('250 OK\r\n');
        }
      }
    });
    socket.on('error', () => {});
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({
        server,
        port: server.address().port,
        messages,
        seen,
        close: () => new Promise((r) => server.close(r)),
      });
    });
  });
}

const DOWN_EVENT = buildEvent('monitor.down', {
  monitor: { id: 1, name: '博客首页', url: 'https://example.com', group_name: '站点' },
  result: { statusCode: 502, error: '状态码 502 不符合预期' },
  ts: Date.now(),
});

test('邮箱渲染：正文转义 HTML 且保留纯文本', () => {
  const ev = buildEvent('test', { ts: Date.now(), title: '标题 <b>x</b>' });
  const { subject, text, html } = email.renderEmail(ev);
  assert.equal(subject, '标题 <b>x</b>');
  assert.match(text, /这是一条测试通知/);
  assert.match(html, /标题 &lt;b&gt;x&lt;\/b&gt;/);
  assert.doesNotMatch(html, /<b>x<\/b>/);
});

test('邮箱渠道：通过 SMTP 登录并发出通知', async () => {
  const smtp = await startSmtp();
  try {
    const res = await email.send(
      {
        config: {
          host: '127.0.0.1',
          port: smtp.port,
          secure: false,
          user: 'bot@example.com',
          pass: 'app-pass',
          from: 'bot@example.com',
          to: 'me@example.com',
        },
      },
      DOWN_EVENT
    );
    assert.equal(res.ok, true, res.error);
    assert.equal(smtp.messages.length, 1);
    assert.deepEqual(smtp.seen.auth, { user: 'bot@example.com', pass: 'app-pass' });
    const raw = smtp.messages[0];
    assert.match(raw, /To: me@example\.com/);
    assert.match(raw, /From: bot@example\.com/);
    assert.match(raw, /X-Beacon-Event: monitor\.down/);
  } finally {
    await smtp.close();
  }
});

test('邮箱渠道：多个收件人逗号分隔，无认证的服务器可跳过登录', async () => {
  const smtp = await startSmtp();
  try {
    const res = await email.send(
      {
        config: {
          host: '127.0.0.1',
          port: smtp.port,
          secure: false,
          from: 'bot@example.com',
          to: 'a@example.com, b@example.com',
        },
      },
      DOWN_EVENT
    );
    assert.equal(res.ok, true, res.error);
    assert.equal(smtp.seen.auth, null);
    const raw = smtp.messages[0];
    assert.match(raw, /a@example\.com/);
    assert.match(raw, /b@example\.com/);
  } finally {
    await smtp.close();
  }
});

test('邮箱渠道：SMTP 认证失败返回明确错误且不再重试', async () => {
  const smtp = await startSmtp({ rejectAuth: true });
  try {
    const res = await email.send(
      {
        config: {
          host: '127.0.0.1',
          port: smtp.port,
          secure: false,
          user: 'bot@example.com',
          pass: 'wrong-pass',
          to: 'me@example.com',
        },
      },
      DOWN_EVENT
    );
    assert.equal(res.ok, false);
    assert.equal(res.statusCode, 401);
    assert.match(res.error, /认证失败/);
  } finally {
    await smtp.close();
  }
});

test('邮箱渠道：服务器连不上时返回失败而不是抛异常', async () => {
  const smtp = await startSmtp();
  const port = smtp.port;
  await smtp.close();
  const res = await email.send(
    {
      config: { host: '127.0.0.1', port, secure: false, user: 'u@example.com', pass: 'p', to: 'me@example.com' },
    },
    DOWN_EVENT
  );
  assert.equal(res.ok, false);
  assert.match(res.error, /SMTP|ECONNREFUSED|连接/i);
});

test('通知渠道校验：邮箱配置缺项与格式错误被拒绝', () => {
  assert.throws(() => notify.createChannel({ type: 'email', config: { to: 'me@example.com' } }), /SMTP 服务器/);
  assert.throws(
    () => notify.createChannel({ type: 'email', config: { host: 'smtp.qq.com', to: '' } }),
    /收件人邮箱/
  );
  assert.throws(
    () => notify.createChannel({ type: 'email', config: { host: 'smtp.qq.com', to: 'not-an-email' } }),
    /收件人邮箱格式/
  );
  assert.throws(
    () =>
      notify.createChannel({
        type: 'email',
        config: { host: 'smtp.qq.com', to: 'me@example.com', user: 'me@qq.com', pass: '' },
      }),
    /授权码/
  );
  assert.throws(
    () => notify.createChannel({ type: 'email', config: { host: 'smtp.qq.com', port: 70000, to: 'me@example.com' } }),
    /端口/
  );
});

test('通知渠道：邮箱授权码脱敏展示，回传脱敏值时保留原值', () => {
  const channel = notify.createChannel({
    name: '我的邮箱',
    type: 'email',
    config: { host: 'smtp.qq.com', port: 465, secure: true, user: 'me@qq.com', pass: 'secret-auth-code', to: 'me@qq.com' },
    min_level: 'warn',
    cooldown_sec: 300,
  });
  const listed = notify.listChannels().find((c) => c.id === channel.id);
  assert.equal(listed.config.pass, '****');
  assert.equal(listed.config.host, 'smtp.qq.com');

  notify.updateChannel(channel.id, { cooldown_sec: 600, config: { pass: '****' } });
  const stored = notify.getChannel(channel.id);
  assert.equal(JSON.parse(stored.config).pass, 'secret-auth-code');
  assert.equal(stored.cooldown_sec, 600);
});

test('通知渠道：sendMail 通过已启用的邮箱渠道发信（日报等非告警通知复用）', async () => {
  for (const c of notify.listChannels()) notify.deleteChannel(c.id);
  const none = await notify.sendMail({ subject: 'x', text: 'y' });
  assert.equal(none.ok, false);
  assert.match(none.error, /未配置启用的邮箱渠道/);

  const smtp = await startSmtp();
  try {
    notify.createChannel({
      name: '日报邮箱',
      type: 'email',
      config: {
        host: '127.0.0.1',
        port: smtp.port,
        secure: false,
        from: 'bot@example.com',
        to: 'me@example.com',
      },
      active: 1,
    });
    // 停用的邮箱渠道不应收到日报
    notify.createChannel({
      name: '停用邮箱',
      type: 'email',
      config: { host: '127.0.0.1', port: 1, secure: false, to: 'off@example.com' },
      active: 0,
    });

    const res = await notify.sendMail({
      subject: '【博客】流量日报 2027-01-01',
      text: '浏览量(PV)：100',
      headers: { 'X-Beacon-Event': 'traffic.daily' },
    });
    assert.equal(res.ok, true, res.error);
    assert.equal(res.sent, 1);
    assert.equal(smtp.messages.length, 1);
    assert.match(smtp.messages[0], /X-Beacon-Event: traffic\.daily/);
    assert.match(smtp.messages[0], /To: me@example\.com/);
  } finally {
    await smtp.close();
  }
});
