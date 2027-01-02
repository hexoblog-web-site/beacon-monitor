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
  const TOAST_ICON = {
    ok: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg>',
    error:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 7.6v5.2"/><circle cx="12" cy="16.3" r="1.05" fill="currentColor" stroke="none"/></svg>',
  };
  function toast(message, isError = false) {
    const el = $('#toast');
    if (!el) return;
    const text = String(message == null ? '' : message);
    const tone = isError ? 'error' : 'ok';
    el.dataset.tone = tone;
    el.classList.toggle('is-error', isError);
    const msg = el.querySelector('.toast-msg');
    if (msg) msg.textContent = text;
    else el.textContent = text;
    const ico = el.querySelector('.toast-ico');
    if (ico) ico.innerHTML = TOAST_ICON[tone];
    el.hidden = false;
    // 重放入场动画（连续弹提示时也能看到动画与进度条重新开始）
    el.classList.remove('is-in');
    void el.offsetWidth;
    el.classList.add('is-in');
    const dur = text.length > 36 ? 5200 : 2600;
    const bar = el.querySelector('.toast-bar');
    if (bar) {
      bar.style.animation = 'none';
      void bar.offsetWidth;
      bar.style.animation = `toastBar ${dur}ms linear forwards`;
    }
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      el.classList.remove('is-in');
      el.hidden = true;
    }, dur);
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
    const isBlob = typeof Blob !== 'undefined' && options.body instanceof Blob;
    const res = await fetch(path, {
      method: options.method || 'GET',
      headers: isBlob
        ? { 'content-type': options.body.type || 'application/octet-stream' }
        : options.body
          ? { 'content-type': 'application/json' }
          : undefined,
      body: isBlob ? options.body : options.body ? JSON.stringify(options.body) : undefined,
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

  // ---------- 页面内确认 / 输入弹窗（替代浏览器原生 confirm / prompt，居中显示） ----------

  let dialogEl = null;
  let dialogResolver = null;
  let dialogMode = 'confirm';
  let dialogReturnFocus = null;

  function ensureDialog() {
    if (dialogEl) return dialogEl;
    const el = document.createElement('div');
    el.className = 'modal ui-dialog';
    el.hidden = true;
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-modal', 'true');
    el.setAttribute('aria-labelledby', 'uiDialogTitle');
    el.innerHTML = `
      <div class="modal-mask" data-ud="cancel"></div>
      <div class="ui-dialog-panel" role="document">
        <div class="ui-dialog-head">
          <span class="ui-dialog-ico" aria-hidden="true">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 9v4"/><path d="M12 17h.01"/><path d="M10.3 3.9 2.6 17.2A2 2 0 0 0 4.3 20h15.4a2 2 0 0 0 1.7-2.8L13.7 3.9a2 2 0 0 0-3.4 0Z"/></svg>
          </span>
          <div class="ui-dialog-copy">
            <h3 id="uiDialogTitle"></h3>
            <div class="ui-dialog-msg" id="uiDialogMsg"></div>
          </div>
        </div>
        <div class="ui-dialog-input" id="uiDialogInputWrap" hidden>
          <input type="text" id="uiDialogInput" autocomplete="off" />
        </div>
        <div class="ui-dialog-actions">
          <button class="btn" type="button" data-ud="cancel">取消</button>
          <button class="btn btn-primary" type="button" data-ud="ok">确定</button>
        </div>
      </div>`;
    document.body.appendChild(el);
    el.addEventListener('click', (e) => {
      const act = e.target.closest('[data-ud]');
      if (!act) return;
      finishDialog(act.dataset.ud === 'ok');
    });
    dialogEl = el;
    return el;
  }

  function onDialogKey(e) {
    if (!dialogEl || dialogEl.hidden) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      finishDialog(false);
      return;
    }
    if (e.key !== 'Enter') return;
    const okBtn = dialogEl.querySelector('[data-ud="ok"]');
    if (!okBtn || okBtn.disabled) return;
    e.preventDefault();
    e.stopPropagation();
    finishDialog(true);
  }

  function finishDialog(ok) {
    if (!dialogEl || dialogEl.hidden) return;
    dialogEl.hidden = true;
    document.removeEventListener('keydown', onDialogKey, true);
    const input = dialogEl.querySelector('#uiDialogInput');
    const value = dialogMode === 'prompt' ? input.value : null;
    const resolver = dialogResolver;
    dialogResolver = null;
    if (dialogReturnFocus && typeof dialogReturnFocus.focus === 'function') {
      try {
        dialogReturnFocus.focus();
      } catch {
        /* ignore */
      }
    }
    dialogReturnFocus = null;
    if (resolver) resolver(ok ? (dialogMode === 'prompt' ? value : true) : dialogMode === 'prompt' ? null : false);
  }

  function openDialog(mode, message, options) {
    const opts = options || {};
    const el = ensureDialog();
    if (dialogResolver) finishDialog(false);
    dialogMode = mode;
    el.dataset.tone = opts.tone || 'danger';
    el.dataset.mode = mode;
    el.querySelector('#uiDialogTitle').textContent = opts.title || (mode === 'prompt' ? '请输入' : '请确认');
    const msg = el.querySelector('#uiDialogMsg');
    msg.innerHTML = '';
    for (const line of String(message == null ? '' : message).split('\n')) {
      const p = document.createElement('p');
      p.textContent = line;
      msg.appendChild(p);
    }
    const okBtn = el.querySelector('[data-ud="ok"]');
    okBtn.textContent = opts.okText || '确定';
    okBtn.classList.toggle('is-danger', el.dataset.tone === 'danger');
    el.querySelector('[data-ud="cancel"]').textContent = opts.cancelText || '取消';
    const wrap = el.querySelector('#uiDialogInputWrap');
    const input = el.querySelector('#uiDialogInput');
    wrap.hidden = mode !== 'prompt';
    okBtn.disabled = false;
    if (mode === 'prompt') {
      const expect = opts.expect ? String(opts.expect) : '';
      input.value = opts.value || '';
      input.placeholder = opts.placeholder || '';
      const sync = () => {
        okBtn.disabled = Boolean(expect) && input.value.trim() !== expect;
      };
      sync();
      input.oninput = sync;
    }
    el.hidden = false;
    dialogReturnFocus = document.activeElement;
    document.addEventListener('keydown', onDialogKey, true);
    requestAnimationFrame(() => {
      if (mode === 'prompt') {
        input.focus();
        input.select();
      } else {
        okBtn.focus();
      }
    });
    return new Promise((resolve) => {
      dialogResolver = resolve;
    });
  }

  /** 页面内确认框：返回 Promise<boolean> */
  function uiConfirm(message, options) {
    return openDialog('confirm', message, options);
  }

  /** 页面内输入框：返回 Promise<string|null>，取消返回 null */
  function uiPrompt(message, options) {
    return openDialog('prompt', message, options);
  }

  window.BmAdminShared = { $, esc, num, pad2, fmtNum, fmtTime, fmtDur, toast, showLogin, api, uiConfirm, uiPrompt };
})();
