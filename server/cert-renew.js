'use strict';

/**
 * 证书续签：只调用服务器上已有程序，不自己实现 ACME 协议
 * 支持：acme.sh（~/.acme.sh）与宝塔面板（/www/server/panel/class/acme_v2.py）
 * 仅对「本机工具实际管理」且「当前启用中的 HTTPS 监控域名」开放
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile, execFileSync } = require('child_process');

const HOST_RE =
  /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const TIMEOUT_MS = 120 * 1000;
const BT_TIMEOUT_MS = 180 * 1000;
const COOLDOWN_MS = 60 * 1000;
const MAX_OUTPUT = 4 * 1024 * 1024;
const BT_CACHE_MS = 60 * 1000;

let runningHost = null;
const lastAttempt = new Map();

function normalizeHost(raw) {
  const host = String(raw || '').trim().toLowerCase();
  if (!HOST_RE.test(host)) return null;
  return host;
}

// ---------- acme.sh ----------

/** 找 acme.sh 安装目录：显式配置 ACME_HOME 时只认它，否则尝试 ~/.acme.sh、/root/.acme.sh */
function acmeHome() {
  const configured = process.env.ACME_HOME;
  if (configured) {
    try {
      return fs.existsSync(path.join(configured, 'acme.sh')) ? configured : null;
    } catch {
      return null;
    }
  }
  const candidates = [path.join(os.homedir(), '.acme.sh'), '/root/.acme.sh'];
  for (const dir of candidates) {
    try {
      if (fs.existsSync(path.join(dir, 'acme.sh'))) return dir;
    } catch {
      // 无权限时继续尝试下一个候选路径
    }
  }
  return null;
}

/** 扫描 acme.sh 目录下已签发的证书：host -> { ecc } */
function listManaged(home) {
  const map = new Map();
  if (!home) return map;
  let entries = [];
  try {
    entries = fs.readdirSync(home, { withFileTypes: true });
  } catch {
    return map;
  }
  for (const ent of entries) {
    if (!ent.isDirectory()) continue;
    const name = ent.name;
    const ecc = name.endsWith('_ecc');
    const host = (ecc ? name.slice(0, -4) : name).toLowerCase();
    if (!HOST_RE.test(host)) continue;
    try {
      if (!fs.existsSync(path.join(home, name, `${host}.conf`))) continue;
    } catch {
      continue;
    }
    const prev = map.get(host);
    map.set(host, { ecc: ecc || (prev ? prev.ecc : false) });
  }
  return map;
}

// ---------- 宝塔面板 ----------

const BT_LIST_SCRIPT = [
  'import sys, json, hashlib, os',
  'sys.path.insert(0, "/www/server/panel/class")',
  'sys.path.insert(0, "/www/server/panel")',
  'out = {"ok": False, "hosts": {}}',
  'try:',
  '    import public',
  '    rows = public.M("ssl_info").field("hash,info").select()',
  '    by_hash = {r.get("hash"): r for r in rows if r.get("hash")}',
  '    base = "/www/server/panel/vhost/cert"',
  '    for site in os.listdir(base):',
  '        fp = os.path.join(base, site, "fullchain.pem")',
  '        if not os.path.isfile(fp):',
  '            continue',
  '        try:',
  '            md5 = hashlib.md5(open(fp, "rb").read()).hexdigest()',
  '        except Exception:',
  '            continue',
  '        row = by_hash.get(md5)',
  '        if not row:',
  '            continue',
  '        try:',
  '            info = json.loads(row.get("info") or "{}")',
  '        except Exception:',
  '            continue',
  '        for d in info.get("dns") or []:',
  '            d = str(d).strip().lower()',
  '            if d:',
  '                out["hosts"][d] = {"hash": md5, "site": site}',
  '    out["ok"] = True',
  'except Exception as e:',
  '    out["error"] = str(e)',
  'print(json.dumps(out))',
].join('\n');

function btPaths() {
  const dir = process.env.BT_PANEL_DIR || '/www/server/panel';
  return {
    dir,
    python: path.join(dir, 'pyenv', 'bin', 'python'),
    acme: path.join(dir, 'class', 'acme_v2.py'),
    certBase: path.join(dir, 'vhost', 'cert'),
  };
}

function btAvailable() {
  if (process.platform === 'win32') return false;
  const p = btPaths();
  return [p.python, p.acme, p.certBase].every((f) => {
    try {
      return fs.existsSync(f);
    } catch {
      return false;
    }
  });
}

let btCache = { at: 0, key: '', hosts: new Map() };

/** 读取宝塔面板当前部署在各站点上的证书（host -> ssl_info hash），结果缓存 60 秒 */
function listBtCerts(force = false) {
  if (!btAvailable()) return new Map();
  const p = btPaths();
  if (!force && btCache.key === p.dir && Date.now() - btCache.at < BT_CACHE_MS) return btCache.hosts;
  const hosts = new Map();
  try {
    const stdout = execFileSync(p.python, ['-c', BT_LIST_SCRIPT], {
      cwd: p.dir,
      env: process.env,
      timeout: 10000,
      maxBuffer: MAX_OUTPUT,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
    }).toString();
    const line = stdout
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean)
      .pop();
    const data = JSON.parse(line || '{}');
    if (data && data.ok && data.hosts) {
      for (const [host, value] of Object.entries(data.hosts)) {
        const normalized = normalizeHost(host);
        if (normalized && value && value.hash) {
          hosts.set(normalized, { hash: String(value.hash), site: String(value.site || '') });
        }
      }
    }
  } catch {
    // 面板不可用或读取失败时按「不支持」处理
  }
  btCache = { at: Date.now(), key: p.dir, hosts };
  return hosts;
}

// ---------- 对外状态 ----------

function info() {
  const tools = [];
  if (acmeHome()) tools.push('acme.sh');
  if (btAvailable()) tools.push('宝塔面板');
  return {
    available: tools.length > 0,
    tool: tools.length ? tools.join(' + ') : null,
    tools,
  };
}

function resolveProvider(rawHost) {
  const host = normalizeHost(rawHost);
  if (!host) return { error: '域名格式不正确' };

  const home = acmeHome();
  if (home) {
    const entry = listManaged(home).get(host);
    if (entry) return { host, provider: 'acme.sh', home, ecc: entry.ecc };
  }

  const bt = listBtCerts().get(host);
  if (bt) return { host, provider: '宝塔面板', hash: bt.hash };

  if (!home && !btAvailable()) {
    return { host, error: '服务器未检测到 acme.sh 或宝塔面板，无法一键续签' };
  }
  return { host, error: '该域名不是本机 acme.sh / 宝塔面板管理的证书' };
}

/** 某个域名是否支持一键续签 */
function checkHost(rawHost) {
  const resolved = resolveProvider(rawHost);
  if (resolved.error) return { renewable: false, reason: resolved.error };
  const out = { renewable: true, reason: '', provider: resolved.provider };
  if (resolved.provider === 'acme.sh') out.ecc = Boolean(resolved.ecc);
  return out;
}

// ---------- 执行续签 ----------

function cleanLines(raw) {
  return String(raw || '')
    .replace(/\x1b\[[0-9;]*[a-zA-Z]/g, '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !/DeprecationWarning|UserWarning|warnings\.warn/i.test(line));
}

function summarizeFailure(lines) {
  const joined = lines.join('\n');
  // 证书里的备用域名没有 DNS 解析记录：给出可执行的提示，而不是把整段 acme 输出抛给用户
  const missing = [
    ...new Set(
      [...joined.matchAll(/no valid [Aa]+ records? found for ([a-z0-9.-]+)/gi)].map((m) => m[1].toLowerCase().replace(/\.$/, ''))
    ),
  ];
  if (missing.length) {
    return `证书包含未解析的域名：${missing.join('、')}。Let's Encrypt 无法完成验证，请先添加 A 记录或从证书中移除这些域名后再试`;
  }
  if (/rate.?limit|too many certificates|too many requests/i.test(joined)) {
    return "触发了 Let's Encrypt 的频率限制（同一域名每周签发次数有限），请稍后再试";
  }
  const picked = lines.filter((line) =>
    /error|fail|invalid|timeout|denied|unauthorized|rate.?limit|challenge|dns|not found|no such|失败|错误|无法|超时|跳过/i.test(
      line
    )
  );
  const tail = (picked.length ? picked : lines).slice(-6);
  const text = tail.join('；').replace(/\s+/g, ' ');
  return text ? text.slice(0, 500) : '续签失败（续签程序未返回具体原因）';
}

function fail(message, status = 400) {
  const err = new Error(message);
  err.status = status;
  return err;
}

function runProgram(command, args, options) {
  return new Promise((resolve, reject) => {
    execFile(
      command,
      args,
      {
        cwd: options.cwd,
        env: process.env,
        timeout: options.timeout,
        maxBuffer: MAX_OUTPUT,
        windowsHide: true,
      },
      (error, stdout, stderr) => {
        const lines = cleanLines(`${stdout || ''}\n${stderr || ''}`);
        if (error) {
          const message = error.killed
            ? '续签超时，请检查服务器到 ACME 的网络与 Web 服务状态'
            : summarizeFailure(lines);
          const err = fail(message, 502);
          err.detail = lines.slice(-12);
          reject(err);
          return;
        }
        resolve(lines);
      }
    );
  });
}

/**
 * 调用服务器已有程序续签：
 * - acme.sh：`acme.sh --home <home> --renew -d <host> --force [--ecc]`
 * - 宝塔面板：`python -u class/acme_v2.py --renew_v2=1 --index=<hash> --cycle=3650`
 * 证书安装与 Web 服务 reload 均由这些程序自身完成
 */
function renew(rawHost) {
  const resolved = resolveProvider(rawHost);
  if (resolved.error) return Promise.reject(fail(resolved.error));
  const { host, provider } = resolved;

  if (runningHost) return Promise.reject(fail(`正在续签 ${runningHost}，请稍候再试`, 409));

  const now = Date.now();
  const last = lastAttempt.get(host) || 0;
  if (now - last < COOLDOWN_MS) return Promise.reject(fail('刚刚已执行过续签，请 1 分钟后再试', 429));

  runningHost = host;
  lastAttempt.set(host, now);

  const finish = (promise) =>
    promise.finally(() => {
      runningHost = null;
    });

  if (provider === 'acme.sh') {
    const script = path.join(resolved.home, 'acme.sh');
    const args = ['--home', resolved.home, '--renew', '-d', host, '--force'];
    if (resolved.ecc) args.push('--ecc');
    const shell = process.platform === 'win32' ? 'sh' : '/bin/sh';
    return finish(
      runProgram(shell, [script, ...args], { cwd: resolved.home, timeout: TIMEOUT_MS }).then((lines) => ({
        ok: true,
        host,
        tool: 'acme.sh',
        message: 'acme.sh 已执行续签',
        detail: lines.slice(-4),
      }))
    );
  }

  const p = btPaths();
  return finish(
    runProgram(
      p.python,
      ['-u', p.acme, '--renew_v2=1', '--index', resolved.hash, '--cycle', '3650'],
      { cwd: p.dir, timeout: BT_TIMEOUT_MS }
    ).then((lines) => {
      btCache.at = 0; // 续签后证书哈希会变化，下次重新读取
      const successLine = lines.find((line) => /续签成功/.test(line));
      return {
        ok: true,
        host,
        tool: '宝塔面板',
        message: successLine || '宝塔面板已执行续签',
        detail: lines.slice(-4),
      };
    })
  );
}

function _resetForTest() {
  runningHost = null;
  lastAttempt.clear();
  btCache = { at: 0, key: '', hosts: new Map() };
}

module.exports = {
  normalizeHost,
  acmeHome,
  listManaged,
  btPaths,
  listBtCerts,
  info,
  checkHost,
  renew,
  _resetForTest,
  _summarizeFailure: summarizeFailure,
};
