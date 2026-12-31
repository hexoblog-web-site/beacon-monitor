'use strict';

/**
 * 证书续签：只调用服务器上已有的 acme.sh，不自己实现 ACME 协议
 * 仅对「本机 acme.sh 实际管理」且「当前启用中的 HTTPS 监控域名」开放
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');

const HOST_RE =
  /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const TIMEOUT_MS = 120 * 1000;
const COOLDOWN_MS = 60 * 1000;
const MAX_OUTPUT = 4 * 1024 * 1024;

let runningHost = null;
const lastAttempt = new Map();

function normalizeHost(raw) {
  const host = String(raw || '').trim().toLowerCase();
  if (!HOST_RE.test(host)) return null;
  return host;
}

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

function info() {
  const home = acmeHome();
  return {
    available: Boolean(home),
    tool: home ? 'acme.sh' : null,
  };
}

/** 某个域名是否支持一键续签 */
function checkHost(rawHost) {
  const host = normalizeHost(rawHost);
  if (!host) return { renewable: false, reason: '域名格式不正确' };
  const home = acmeHome();
  if (!home) return { renewable: false, reason: '服务器未检测到 acme.sh，无法一键续签' };
  const entry = listManaged(home).get(host);
  if (!entry) return { renewable: false, reason: '该域名不是本机 acme.sh 管理的证书' };
  return { renewable: true, reason: '', ecc: entry.ecc };
}

function cleanLines(raw) {
  return String(raw || '')
    .replace(/\x1b\[[0-9;]*[a-zA-Z]/g, '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

function summarizeFailure(lines) {
  const picked = lines.filter((line) =>
    /error|fail|invalid|timeout|denied|unauthorized|rate.?limit|challenge|dns|not found|no such/i.test(line)
  );
  const tail = (picked.length ? picked : lines).slice(-6);
  const text = tail.join('；').replace(/\s+/g, ' ');
  return text ? text.slice(0, 500) : '续签失败（acme.sh 未返回具体原因）';
}

function fail(message, status = 400) {
  const err = new Error(message);
  err.status = status;
  return err;
}

/**
 * 调用 `acme.sh --renew -d <host> --force [--ecc]`
 * acme.sh 自己会处理 HTTP 验证、证书安装与已配置的 nginx reload
 */
function renew(rawHost) {
  const host = normalizeHost(rawHost);
  if (!host) return Promise.reject(fail('域名格式不正确'));

  const home = acmeHome();
  if (!home) return Promise.reject(fail('服务器未检测到 acme.sh，无法一键续签'));

  const entry = listManaged(home).get(host);
  if (!entry) return Promise.reject(fail('该域名不是本机 acme.sh 管理的证书，无法一键续签'));

  if (runningHost) return Promise.reject(fail(`正在续签 ${runningHost}，请稍候再试`, 409));

  const now = Date.now();
  const last = lastAttempt.get(host) || 0;
  if (now - last < COOLDOWN_MS) return Promise.reject(fail('刚刚已执行过续签，请 1 分钟后再试', 429));

  runningHost = host;
  lastAttempt.set(host, now);

  const script = path.join(home, 'acme.sh');
  const args = ['--home', home, '--renew', '-d', host, '--force'];
  if (entry.ecc) args.push('--ecc');
  const shell = process.platform === 'win32' ? 'sh' : '/bin/sh';

  return new Promise((resolve, reject) => {
    execFile(
      shell,
      [script, ...args],
      {
        cwd: home,
        env: process.env,
        timeout: TIMEOUT_MS,
        maxBuffer: MAX_OUTPUT,
        windowsHide: true,
      },
      (error, stdout, stderr) => {
        runningHost = null;
        const lines = cleanLines(`${stdout || ''}\n${stderr || ''}`);
        if (error) {
          const message = error.killed
            ? '续签超时（超过 120 秒），请检查服务器到 ACME 的网络与 nginx 状态'
            : summarizeFailure(lines);
          const err = fail(message, 502);
          err.detail = lines.slice(-12);
          reject(err);
          return;
        }
        resolve({
          ok: true,
          host,
          tool: 'acme.sh',
          message: 'acme.sh 已执行续签',
          detail: lines.slice(-4),
        });
      }
    );
  });
}

function _resetForTest() {
  runningHost = null;
  lastAttempt.clear();
}

module.exports = { normalizeHost, acmeHome, listManaged, info, checkHost, renew, _resetForTest };
