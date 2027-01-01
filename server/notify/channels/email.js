'use strict';

const nodemailer = require('nodemailer');
const { renderPlain, escHtml } = require('../format');

/**
 * 邮箱（SMTP）通知适配器
 * config: { host, port, secure, user, pass, from?, to }
 * - secure=true 走 SSL/TLS 直连（465），false 走 STARTTLS/自动升级（587）
 * - to 支持逗号/分号/换行分隔多个收件人；from 留空时取 user
 */

const transportCache = new Map();
const MAX_CACHE = 16;

function isTruthy(v) {
  return v === true || v === 1 || v === '1' || v === 'true' || v === 'on';
}

function splitList(v) {
  return String(v || '')
    .split(/[,;\n，；]/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function resolveSecure(cfg) {
  if (cfg.secure === undefined || cfg.secure === null || cfg.secure === '') {
    return Number(cfg.port) === 465;
  }
  return isTruthy(cfg.secure);
}

function getTransport(cfg) {
  const host = String(cfg.host || '').trim();
  const port = Number(cfg.port) || (resolveSecure(cfg) ? 465 : 587);
  const secure = resolveSecure(cfg);
  const user = String(cfg.user || '').trim();
  const pass = String(cfg.pass || '');
  const allowInsecure = isTruthy(cfg.allow_insecure);
  const key = JSON.stringify([host, port, secure, user, pass, allowInsecure]);

  let transport = transportCache.get(key);
  if (!transport) {
    transport = nodemailer.createTransport({
      host,
      port,
      secure,
      auth: user ? { user, pass } : undefined,
      tls: { rejectUnauthorized: !allowInsecure },
      connectionTimeout: 8000,
      greetingTimeout: 8000,
      socketTimeout: 15000,
    });
    if (transportCache.size >= MAX_CACHE) transportCache.clear();
    transportCache.set(key, transport);
  }
  return transport;
}

function levelColor(level) {
  if (level === 'down') return '#dc2626';
  if (level === 'warn') return '#d97706';
  return '#2563eb';
}

function renderEmail(event) {
  const title = String(event.title || 'Beacon Monitor 通知');
  const body = String(event.body || '');
  const subject = title.slice(0, 200);
  const text = `${title}\n\n${body}\n\n——\nBeacon Monitor 自动通知`;

  const lines = body
    .split('\n')
    .map((line) => escHtml(line))
    .join('<br>');
  const html = `<!doctype html><html><body style="margin:0;padding:24px;background:#f5f6f8;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI','PingFang SC','Microsoft YaHei',sans-serif;color:#1f2937;">
<div style="max-width:560px;margin:0 auto;background:#ffffff;border:1px solid #e5e7eb;border-radius:10px;overflow:hidden;">
<div style="height:4px;background:${levelColor(event.level)};"></div>
<div style="padding:20px 24px;">
<div style="font-size:16px;font-weight:600;line-height:1.5;margin-bottom:12px;">${escHtml(title)}</div>
<div style="font-size:14px;line-height:1.8;color:#374151;">${lines}</div>
</div>
<div style="padding:12px 24px;border-top:1px solid #f0f1f3;font-size:12px;color:#9ca3af;">Beacon Monitor 自动通知</div>
</div>
</body></html>`;

  return { subject, text, html };
}

function describeError(err) {
  const code = err && err.code ? String(err.code) : '';
  const response = err && err.response ? String(err.response).replace(/\s+/g, ' ').trim() : '';
  const base = err && err.message ? String(err.message) : '发送失败';
  let msg = base;
  let statusCode = 0;

  if (code === 'EAUTH') {
    msg = 'SMTP 认证失败，请检查邮箱账号与授权码';
    statusCode = 401;
  } else if (code === 'EENVELOPE') {
    msg = `收件人或发件人被拒绝：${base}`;
    statusCode = 400;
  } else if (code === 'ECONNECTION' || code === 'ESOCKET') {
    msg = `无法连接 SMTP 服务器：${base}`;
  } else if (['ETIMEDOUT', 'ECONNREFUSED', 'ENOTFOUND', 'EHOSTUNREACH', 'ECONNRESET'].includes(code)) {
    msg = `SMTP 连接失败：${base}`;
  }
  if (response && !msg.includes(response)) msg += `（${response}）`;
  return { error: msg.slice(0, 300), statusCode };
}

/** 通用发信入口：渠道适配器和后续的报告类邮件共用 */
async function sendMail(cfg, { to, subject, text, html, headers } = {}) {
  const host = String(cfg.host || '').trim();
  if (!host) return { ok: false, error: '未填写 SMTP 服务器' };

  const recipients = splitList(to !== undefined ? to : cfg.to);
  if (!recipients.length) return { ok: false, error: '未填写收件人邮箱' };

  const from = String(cfg.from || cfg.user || '').trim();
  if (!from) return { ok: false, error: '未填写发件人邮箱' };

  try {
    const info = await getTransport(cfg).sendMail({
      from,
      to: recipients.join(', '),
      subject: String(subject || 'Beacon Monitor 通知').slice(0, 200),
      text: String(text || ''),
      html: html || undefined,
      headers: headers && typeof headers === 'object' ? headers : undefined,
    });
    return { ok: true, messageId: info && info.messageId ? info.messageId : null };
  } catch (err) {
    const { error, statusCode } = describeError(err);
    return { ok: false, statusCode, error };
  }
}

async function send(channel, event) {
  const cfg = channel.config || {};
  const { subject, text, html } = renderEmail(event);
  return sendMail(cfg, {
    subject,
    text,
    html,
    headers: { 'X-Beacon-Event': String(event.kind || 'notify') },
  });
}

module.exports = { send, sendMail, renderEmail };
