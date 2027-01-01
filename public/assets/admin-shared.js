'use strict';

/**
 * 管理后台公共工具（admin.js 与 traffic-admin.js 共用）
 * 必须在两个后台脚本之前加载，挂到 window.BmAdminShared。
 */
(() => {
  const $ = (sel, root) => (root || document).querySelector(sel);

  const esc = (v) =>
    String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[c]));

  const num = (v) => Number(v) || 0;
  const pad2 = (x) => String(x).padStart(2, '0');
  const fmtNum = (v) => num(v).toLocaleString('zh-CN');

  /** 秒级时间戳 → 本地时间：今年的省略年份（MM-DD HH:mm） */
  function fmtTime(sec) {
    const s = num(sec);
    if (!s) return '—';
    const d = new Date(s * 1000);
    if (Number.isNaN(d.getTime())) return '—';
    const now = new Date();
    const y = d.getFullYear() === now.getFullYear() ? '' : `${d.getFullYear()}-`;
    return `${y}${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  }

  /** 秒数 → 中文时长：45 秒 / 3 分 20 秒 / 1 小时 5 分 */
  function fmtDur(sec) {
    const s = num(sec);
    if (s <= 0) return '—';
    if (s < 60) return `${s} 秒`;
    if (s < 3600) {
      const m = Math.floor(s / 60);
      const r = s % 60;
      return r ? `${m} 分 ${r} 秒` : `${m} 分`;
    }
    const h = Math.floor(s / 3600);
    const m = Math.round((s % 3600) / 60);
    return m ? `${h} 小时 ${m} 分` : `${h} 小时`;
  }

  let toastTimer = null;
  function toast(message, isError = false) {
    const el = $('#toast');
    if (!el) return;
    el.textContent = message;
    el.classList.toggle('is-error', isError);
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (el.hidden = true), String(message || '').length > 36 ? 5200 : 2600);
  }

  function showLogin() {
    const av = $('#adminView');
    const lv = $('#loginView');
    if (av) av.hidden = true;
    if (lv) lv.hidden = false;
    const input = $('#password');
    if (input) setTimeout(() => input.focus(), 60);
  }

  /** 后台接口请求：统一 JSON 序列化、缓存禁用、401 跳回登录页与错误对象字段 */
  async function api(path, options = {}) {
    const res = await fetch(path, {
      method: options.method || 'GET',
      headers: options.body ? { 'content-type': 'application/json' } : undefined,
      body: options.body ? JSON.stringify(options.body) : undefined,
      cache: 'no-store',
    });
    const data = await res.json().catch(() => ({}));
    if (res.status === 401 && !path.includes('/login')) {
      showLogin();
      throw new Error('登录已过期，请重新登录');
    }
    if (!res.ok) {
      const err = new Error(data.error || `请求失败（${res.status}）`);
      err.status = res.status;
      err.code = data.code;
      err.existing = data.existing;
      err.detail = data.detail;
      throw err;
    }
    return data;
  }

  window.BmAdminShared = { $, esc, num, pad2, fmtNum, fmtTime, fmtDur, toast, showLogin, api };
})();
