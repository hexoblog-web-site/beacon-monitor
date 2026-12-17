'use strict';

(() => {
  const $ = (sel) => document.querySelector(sel);
  const STATUS_TEXT = { up: '正常', slow: '较慢', down: '异常', pending: '待检测', maintenance: '维护中' };
  let monitors = [];
  let discoveryInfo = null;

  // ---------- sidebar navigation ----------
  const PANELS = {
    monitors: { title: '项目监控', desc: '添加、分组并查看各项服务的实时可用性' },
    stats: { title: '互动统计', desc: '浏览、访客、点赞与文章明细' },
    friends: { title: '友情链接', desc: '审核友链申请，管理友链墙与互链检测' },
    moments: { title: '好友动态', desc: '自动抓取友链 RSS，聚合成朋友圈' },
    maintenance: { title: '计划维护', desc: '维护窗口内照常检测，但不告警，也不计入可用率' },
    notify: { title: '通知渠道', desc: '异常、恢复、维护与证书告警的推送配置' },
    cert: { title: '证书到期', desc: 'HTTPS 证书巡检与到期提醒' },
    settings: { title: '站点设置', desc: '公开状态页信息、统计开关与告警策略' },
    embed: { title: '博客接入', desc: '复制粘贴到博客即可，无需改后端' },
  };

  const sidebarOverlay = $('#sidebarOverlay');
  const sidebarToggle = $('#sidebarToggle');

  function setSidebarOpen(open) {
    document.body.classList.toggle('sidebar-open', open);
    if (sidebarOverlay) sidebarOverlay.hidden = !open;
    if (sidebarToggle) sidebarToggle.setAttribute('aria-expanded', open ? 'true' : 'false');
  }

  function activatePanel(name, opts = {}) {
    const key = PANELS[name] ? name : 'monitors';
    document.querySelectorAll('[data-panel]').forEach((el) => {
      el.hidden = el.dataset.panel !== key;
    });
    document.querySelectorAll('[data-panel-btn]').forEach((btn) => {
      const on = btn.dataset.panelBtn === key;
      btn.classList.toggle('is-active', on);
      if (on) btn.setAttribute('aria-current', 'page');
      else btn.removeAttribute('aria-current');
    });
    const meta = PANELS[key];
    const title = $('#panelTitle');
    const desc = $('#panelDesc');
    if (title) title.textContent = meta.title;
    if (desc) desc.textContent = meta.desc;
    document.title = `${meta.title} · 管理后台 · 服务状态`;
    setSidebarOpen(false);
    if (opts.hash !== false && location.hash !== '#' + key) {
      history.replaceState(null, '', '#' + key);
    }
    if (opts.scroll) window.scrollTo({ top: 0, behavior: 'instant' });
  }

  document.querySelectorAll('[data-panel-btn]').forEach((btn) => {
    btn.addEventListener('click', () => activatePanel(btn.dataset.panelBtn, { scroll: true }));
  });
  if (sidebarToggle) {
    sidebarToggle.addEventListener('click', () => {
      setSidebarOpen(!document.body.classList.contains('sidebar-open'));
    });
  }
  if (sidebarOverlay) sidebarOverlay.addEventListener('click', () => setSidebarOpen(false));
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') setSidebarOpen(false);
  });
  window.addEventListener('hashchange', () => {
    const name = location.hash.replace(/^#/, '');
    if (PANELS[name]) activatePanel(name, { hash: false });
  });
  activatePanel(location.hash.replace(/^#/, ''), { hash: false });

  const esc = (v) =>
    String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[c]));

  const fmtLatency = (ms) => (ms == null ? '—' : ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(2)} s`);
  const fmtPct = (p) => (p == null ? '—' : p >= 99.995 ? '100%' : `${p.toFixed(2)}%`);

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
      throw new Error('登录已过期');
    }
    if (!res.ok) {
      const err = new Error(data.error || `请求失败（${res.status}）`);
      err.status = res.status;
      err.code = data.code;
      err.existing = data.existing;
      throw err;
    }
    return data;
  }

  let toastTimer = null;
  function toast(message, isError = false) {
    const el = $('#toast');
    el.textContent = message;
    el.classList.toggle('is-error', isError);
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (el.hidden = true), 2600);
  }

  function showLogin() {
    $('#adminView').hidden = true;
    $('#loginView').hidden = false;
    setTimeout(() => $('#password').focus(), 60);
  }

  async function showAdmin() {
    $('#loginView').hidden = true;
    $('#adminView').hidden = false;
    activatePanel(location.hash.replace(/^#/, ''), { hash: false });
    await Promise.all([
      loadMonitors(),
      loadSettings(),
      loadStats(),
      loadFriends(),
      loadMoments(),
      loadMaintenance(),
      loadChannels(),
      loadCert(),
    ]);
    await loadDiscovery().catch(() => {});
    loadUpdate().catch(() => {});
  }

  // ---------- 版本与更新 ----------

  let updateBusy = false;

  async function loadUpdate(force = false) {
    const pill = $('#versionBtn');
    if (updateBusy) return;
    updateBusy = true;
    pill.classList.add('is-busy');

    try {
      const info = await api('/api/admin/update' + (force ? '?force=1' : ''));
      $('#versionText').textContent = 'v' + info.current;

      if (info.error) {
        pill.dataset.state = 'error';
        pill.title = info.error;
        if (force) toast(info.error, true);
        return;
      }

      if (!info.hasUpdate) {
        pill.dataset.state = info.latest ? 'ok' : 'error';
        pill.title = info.latest
          ? info.latest === info.current
            ? `已是最新版本 v${info.latest}`
            : `当前 v${info.current}，仓库版本 v${info.latest}`
          : '暂无可比对的版本信息（仓库未发布 release）';
        if (force) toast(info.latest ? '已是最新版本' : '暂无可比对的版本信息');
        $('#updateBanner').hidden = true;
        return;
      }

      pill.dataset.state = 'update';
      pill.title = `新版本 v${info.latest} 可用`;
      $('#updateLatest').textContent = 'v' + info.latest;
      $('#updateCurrent').textContent = info.current;
      $('#updateBanner').hidden = false;

      if (info.autoUpdate) {
        $('#updateHint').textContent =
          '已开启自动更新：watchtower 会自己拉取新镜像并重启容器，最多 1 小时完成，数据与设置都保留。不想等就手动执行：';
      } else {
        $('#updateHint').textContent =
          '在服务器上执行下面这一条即可，不用重新安装，数据与设置都会保留。';
      }

      $('#updateCmd').textContent = info.installDir
        ? `cd ${info.installDir} && bash update.sh`
        : 'bash update.sh';

      const link = $('#updateLink');
      if (info.url) {
        link.href = info.url;
        link.hidden = false;
        link.textContent = info.notes ? '查看更新内容' : '打开仓库';
      } else {
        link.hidden = true;
      }
    } catch (err) {
      pill.dataset.state = 'error';
      if (force) toast(err.message, true);
    } finally {
      updateBusy = false;
      pill.classList.remove('is-busy');
    }
  }

  $('#versionBtn').addEventListener('click', () => loadUpdate(true));
  $('#updateRecheck').addEventListener('click', () => loadUpdate(true));


  async function loadDiscovery() {
    discoveryInfo = await api('/api/admin/discover');
    $('#scanBtn').hidden = !discoveryInfo.enabled;
    renderMonitors();
  }

  // ---------- auth ----------

  $('#loginForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = $('#loginBtn');
    const err = $('#loginError');
    err.textContent = '';
    btn.disabled = true;
    btn.textContent = '登录中…';
    try {
      await api('/api/admin/login', { method: 'POST', body: { password: $('#password').value } });
      $('#password').value = '';
      await showAdmin();
    } catch (ex) {
      err.textContent = ex.message;
    } finally {
      btn.disabled = false;
      btn.textContent = '登录';
    }
  });

  $('#logoutBtn').addEventListener('click', async () => {
    await api('/api/admin/logout', { method: 'POST' }).catch(() => {});
    showLogin();
  });

  // ---------- monitors ----------

  async function loadMonitors() {
    try {
      const data = await api('/api/admin/monitors');
      monitors = data.monitors || [];
      renderMonitors();
    } catch (err) {
      toast(err.message, true);
    }
  }

  function renderMonitors() {
    const tbody = $('#monitorRows');
    const activeCount = monitors.filter((m) => m.active).length;
    const down = monitors.filter((m) => m.status === 'down').length;
    const autoCount = monitors.filter((m) => m.source === 'auto').length;
    const scanInfo =
      discoveryInfo && discoveryInfo.enabled
        ? ` · 自动发现 ${autoCount} 个，每 ${discoveryInfo.intervalMin} 分钟扫描${
            discoveryInfo.eventsConnected ? '（容器启动即时触发）' : ''
          }`
        : ' · 自动发现已关闭';
    $('#monitorSummary').textContent = `共 ${monitors.length} 个项目 · ${activeCount} 个启用${
      down ? ` · ${down} 个异常` : ''
    }${scanInfo}`;

    $('#groupList').innerHTML = [...new Set(monitors.map((m) => m.group_name))]
      .map((g) => `<option value="${esc(g)}"></option>`)
      .join('');

    if (!monitors.length) {
      tbody.innerHTML = '<tr><td colspan="7" class="table-empty">还没有项目，点击右上角「新增监控」开始</td></tr>';
      return;
    }

    tbody.innerHTML = monitors
      .map((m) => `
        <tr data-id="${m.id}" class="${m.active ? '' : 'row-disabled'}">
          <td>
            <div class="cell-name">
              ${esc(m.name)}
              ${m.source === 'auto' ? '<span class="badge-auto">自动发现</span>' : ''}
              ${m.active ? '' : '<span class="badge-off">已停用</span>'}
            </div>
            <a class="cell-url" href="${esc(m.url)}" target="_blank" rel="noopener" title="${esc(m.url)}">${esc(m.url)}</a>
          </td>
          <td>${esc(m.group_name)}</td>
          <td>${m.interval_sec}s</td>
          <td><span class="pill pill-${m.status}">${STATUS_TEXT[m.status] || m.status}</span></td>
          <td>${fmtLatency(m.last_latency)}</td>
          <td>${fmtPct(m.uptime24h)}</td>
          <td class="col-actions">
            <div class="row-actions">
              <button class="btn btn-sm" data-act="check" type="button">立即检测</button>
              <button class="btn btn-sm" data-act="edit" type="button">编辑</button>
              <button class="btn btn-sm btn-danger" data-act="del" type="button">删除</button>
            </div>
          </td>
        </tr>
      `)
      .join('');
  }

  $('#monitorRows').addEventListener('click', async (e) => {
    const btn = e.target.closest('button[data-act]');
    if (!btn) return;
    const tr = btn.closest('tr');
    const id = Number(tr.dataset.id);
    const monitor = monitors.find((m) => m.id === id);
    if (!monitor) return;

    if (btn.dataset.act === 'edit') return openEditor(monitor);

    if (btn.dataset.act === 'del') {
      const message =
        monitor.source === 'auto'
          ? `确认删除「${monitor.name}」？删除后该地址会加入忽略名单，自动扫描不会再收录它。`
          : `确认删除监控「${monitor.name}」？历史记录也会一并删除。`;
      if (!window.confirm(message)) return;
      try {
        await api(`/api/admin/monitors/${id}`, { method: 'DELETE' });
        toast('已删除');
        await loadMonitors();
      } catch (err) {
        toast(err.message, true);
      }
      return;
    }

    if (btn.dataset.act === 'check') {
      const original = btn.textContent;
      btn.disabled = true;
      btn.textContent = '检测中…';
      try {
        const { result } = await api(`/api/admin/monitors/${id}/check`, { method: 'POST' });
        toast(result.ok ? `正常 · ${fmtLatency(result.latency)}` : `异常：${result.error || '未知错误'}`, !result.ok);
        await loadMonitors();
      } catch (err) {
        toast(err.message, true);
        btn.disabled = false;
        btn.textContent = original;
      }
    }
  });

  // ---------- editor ----------

  function openEditor(monitor = null) {
    $('#editorTitle').textContent = monitor ? '编辑监控' : '新增监控';
    $('#editId').value = monitor ? monitor.id : '';
    $('#fName').value = monitor ? monitor.name : '';
    $('#fGroup').value = monitor ? monitor.group_name : monitors[0]?.group_name || '站点';
    $('#fUrl').value = monitor ? monitor.url : 'https://';
    $('#fInterval').value = monitor ? monitor.interval_sec : 60;
    $('#fTimeout').value = monitor ? monitor.timeout_ms : 10000;
    $('#fStatus').value = monitor ? monitor.expected_status : '200-399';
    $('#fSlow').value = monitor ? monitor.slow_ms : 5000;
    $('#fKeyword').value = monitor ? monitor.keyword || '' : '';
    $('#fActive').checked = monitor ? Boolean(monitor.active) : true;
    $('#fSort').value = monitor ? monitor.sort : 0;
    $('#editor').hidden = false;
    document.body.style.overflow = 'hidden';
    setTimeout(() => $('#fName').focus(), 60);
  }

  function closeEditor() {
    $('#editor').hidden = true;
    document.body.style.overflow = '';
  }

  $('#editor').addEventListener('click', (e) => {
    if (e.target.closest('[data-close]')) closeEditor();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !$('#editor').hidden) closeEditor();
  });

  $('#addBtn').addEventListener('click', () => openEditor());

  $('#scanBtn').addEventListener('click', async () => {
    const btn = $('#scanBtn');
    const label = btn.querySelector('span');
    const original = label.textContent;
    btn.disabled = true;
    label.textContent = '扫描中…';
    try {
      const res = await api('/api/admin/discover', { method: 'POST' });
      if (res.busy) toast('已有扫描任务在跑，请稍后');
      else if (res.created && res.created.length) toast(`发现 ${res.created.length} 个新服务，已开始监控`);
      else toast(`未发现新服务（候选 ${res.found || 0} 个${res.docker === false ? '，Docker 信息不可用' : ''}）`);
      await Promise.all([loadMonitors(), loadDiscovery().catch(() => {})]);
    } catch (err) {
      toast(err.message, true);
    } finally {
      btn.disabled = false;
      label.textContent = original;
    }
  });

  $('#editorForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const id = $('#editId').value;
    const payload = {
      name: $('#fName').value.trim(),
      group_name: $('#fGroup').value.trim() || '默认分组',
      url: $('#fUrl').value.trim(),
      interval_sec: Number($('#fInterval').value) || 60,
      timeout_ms: Number($('#fTimeout').value) || 10000,
      expected_status: $('#fStatus').value.trim() || '200-399',
      slow_ms: Number($('#fSlow').value) || 5000,
      keyword: $('#fKeyword').value.trim(),
      active: $('#fActive').checked ? 1 : 0,
      sort: Number($('#fSort').value) || 0,
    };

    const btn = $('#editorSaveBtn');
    btn.disabled = true;
    btn.textContent = '保存中…';
    try {
      if (id) {
        await api(`/api/admin/monitors/${id}`, { method: 'PUT', body: payload });
        toast('已保存');
      } else {
        await api('/api/admin/monitors', { method: 'POST', body: payload });
        toast('已创建，稍后自动开始检测');
      }
      closeEditor();
      await loadMonitors();
    } catch (err) {
      toast(err.message, true);
    } finally {
      btn.disabled = false;
      btn.textContent = '保存';
    }
  });

  // ---------- 互动统计 ----------

  let statRange = '30d';
  let statSort = 'pv';
  let statPage = 1;
  let statTotalPages = 1;
  const STAT_PAGE_SIZE = 10;

  const fmtNum = (n) => Number(n || 0).toLocaleString('zh-CN');

  async function loadStats() {
    try {
      const data = await api('/api/admin/engage/overview?days=14');
      renderStatCards(data);
      renderStatBars(data.trend || []);
      await loadStatPages();
    } catch (err) {
      toast(err.message, true);
    }
  }

  function renderStatCards(data) {
    $('#statTodayPv').textContent = fmtNum(data.today?.pv);
    $('#statTodayUv').textContent = fmtNum(data.today?.uv);
    $('#statTotalPv').textContent = fmtNum(data.total?.pv);
    $('#statTotalUv').textContent = fmtNum(data.total?.uv);
    $('#statTotalLike').textContent = fmtNum(data.total?.like);
  }

  function renderStatBars(trend) {
    const box = $('#statBars');
    if (!trend.length) {
      box.innerHTML = '';
      return;
    }
    const peak = Math.max(1, ...trend.map((d) => d.pv));
    $('#statTrendPeak').textContent = peak > 1 ? `峰值 ${fmtNum(peak)} 次` : '';

    box.innerHTML = trend
      .map((d, i) => {
        const isToday = i === trend.length - 1;
        const ratio = d.pv ? Math.max(4, Math.round((d.pv / peak) * 100)) : 0;
        const label = isToday ? '今天' : d.day.slice(8);
        const tip = `${d.day} · ${d.pv} 次浏览 / ${d.uv} 位访客`;
        return `<div class="stat-bar${isToday ? ' is-today' : ''}${d.pv ? '' : ' is-zero'}" title="${tip}">
          <i style="height:${d.pv ? ratio + '%' : '2px'}"></i>
          <em>${label}</em>
        </div>`;
      })
      .join('');
  }

  function renderStatPager(data) {
    const pager = $('#statPager');
    const total = Number(data.total) || 0;
    statTotalPages = Math.max(1, Number(data.totalPages) || 1);
    statPage = Math.max(1, Number(data.page) || 1);
    if (!total) {
      pager.hidden = true;
      return;
    }
    $('#statPagerInfo').textContent = `共 ${fmtNum(total)} 篇 · 每页 ${STAT_PAGE_SIZE} 条`;
    $('#statPageNum').textContent = `第 ${statPage} / ${statTotalPages} 页`;
    $('#statPrev').disabled = statPage <= 1;
    $('#statNext').disabled = statPage >= statTotalPages;
    pager.hidden = false;
  }

  async function loadStatPages(page = statPage) {
    const tbody = $('#statRows');
    const target = Math.max(1, Number(page) || 1);
    tbody.innerHTML = '<tr><td colspan="6" class="table-empty">加载中…</td></tr>';
    const data = await api(
      `/api/admin/engage/pages?range=${statRange}&sort=${statSort}&page=${target}&pageSize=${STAT_PAGE_SIZE}`
    );
    const pages = data.pages || [];

    renderStatPager(data);

    if (!pages.length) {
      tbody.innerHTML =
        '<tr><td colspan="6" class="table-empty">还没有数据，接入脚本后会自动开始统计</td></tr>';
      return;
    }

    tbody.innerHTML = pages
      .map(
        (p) => `
        <tr>
          <td>
            <div class="stat-title">
              <b title="${esc(p.title)}">${esc(p.title)}</b>
              <code title="${esc(p.path)}">${esc(p.path)}</code>
            </div>
          </td>
          <td class="num">${fmtNum(p.pv)}</td>
          <td class="num">${fmtNum(p.uv)}</td>
          <td class="num">${fmtNum(p.like)}</td>
          <td class="num">${fmtNum(p.collect)}</td>
          <td class="num">${p.usefulRate == null ? '—' : p.usefulRate + '%'}</td>
        </tr>`
      )
      .join('');
  }

  $('#statRefresh').addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    btn.textContent = '刷新中…';
    await loadStats();
    btn.disabled = false;
    btn.textContent = '刷新数据';
  });

  function jumpStatPage(page) {
    if (page < 1 || page > statTotalPages || page === statPage) return;
    loadStatPages(page)
      .then(() => {
        // 翻页后回到文章明细表头，避免停在页面底部看不到新内容
        const head = $('#panel-stats .stat-list-head');
        if (head) head.scrollIntoView({ behavior: 'smooth', block: 'start' });
      })
      .catch((err) => toast(err.message, true));
  }

  $('#statRange').addEventListener('change', (e) => {
    statRange = e.target.value;
    statPage = 1;
    loadStatPages(1).catch((err) => toast(err.message, true));
  });

  $('#statSort').addEventListener('change', (e) => {
    statSort = e.target.value;
    statPage = 1;
    loadStatPages(1).catch((err) => toast(err.message, true));
  });

  $('#statPrev').addEventListener('click', () => jumpStatPage(statPage - 1));
  $('#statNext').addEventListener('click', () => jumpStatPage(statPage + 1));

  $('#statResetBtn').addEventListener('click', async () => {
    if (!window.confirm('确认清空所有统计数据？浏览量、点赞、收藏、有用率都会归零，且无法恢复。')) return;
    try {
      await api('/api/admin/engage/reset', { method: 'POST', body: { confirm: 'RESET' } });
      toast('统计数据已清空');
      await loadStats();
    } catch (err) {
      toast(err.message, true);
    }
  });

  // ---------- 友情链接 / 好友动态 ----------

  let friends = [];
  let pendingUpdates = [];

  const FRIEND_STATUS = {
    pending: { text: '待审核', cls: 'pill-pending' },
    approved: { text: '已通过', cls: 'pill-up' },
    rejected: { text: '已拒绝', cls: 'pill-down' },
  };

  const FEED_STATE = {
    ok: { text: '正常', cls: 'pill-up' },
    none: { text: '无 RSS', cls: 'pill-pending' },
    error: { text: '抓取失败', cls: 'pill-down' },
  };

  const fmtDate = (ts) => {
    if (!ts) return '—';
    const d = new Date(Number(ts));
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(
      d.getDate()
    ).padStart(2, '0')}`;
  };

  async function loadFriends() {
    try {
      const data = await api('/api/admin/friends');
      friends = data.links || [];
      pendingUpdates = data.updates || [];
      renderFriendStats(data.stats || {});
      renderFriends();
    } catch (err) {
      toast(err.message, true);
    }
  }

  function renderFriendStats(stats) {
    const cell = ([label, value]) =>
      `<div class="stat-cell"><span>${label}</span><strong>${fmtNum(value)}</strong></div>`;
    const linkStats = $('#friendStats');
    if (linkStats) {
      linkStats.innerHTML = [
        ['待审核', stats.pending || 0],
        ['待更新', stats.updates || 0],
        ['已通过', stats.approved || 0],
      ]
        .map(cell)
        .join('');
    }
    const momentStats = $('#momentStats');
    if (momentStats) {
      momentStats.innerHTML = [
        ['友圈文章', stats.posts || 0],
        ['抓取失败', stats.broken || 0],
        ['已通过友链', stats.approved || 0],
      ]
        .map(cell)
        .join('');
    }
  }

  function diffText(u) {
    const bits = [];
    const cmp = (label, oldV, newV) => {
      const a = String(oldV == null ? '' : oldV).trim();
      const b = String(newV == null ? '' : newV).trim();
      if (b && b !== a) bits.push(`${label}：${a || '—'} → ${b}`);
    };
    cmp('名称', u.target_name, u.name);
    cmp('头像', u.target_avatar, u.avatar);
    cmp('简介', u.target_desc, u.desc);
    cmp('RSS', u.target_rss, u.rss);
    return bits.length ? bits.join('　') : '提交了更新，但与原记录一致';
  }

  function renderUpdateRow(u) {
    return `
      <tr data-upd="${u.id}" class="row-upd">
        <td>
          <div class="cell-name">${esc(u.name)} <span class="pill pill-pending">更新</span></div>
          <a class="cell-url" href="${esc(u.url)}" target="_blank" rel="noopener">${esc(u.url)}</a>
          <div class="cell-note">${esc(diffText(u))}</div>
        </td>
        <td><span class="pill pill-pending">待确认更新</span></td>
        <td>—</td>
        <td>—</td>
        <td class="col-actions"><div class="row-actions">
          <button class="btn btn-sm btn-primary" data-fact="apply-upd">覆盖</button>
          <button class="btn btn-sm btn-danger" data-fact="reject-upd">拒绝</button>
        </div></td>
      </tr>`;
  }

  function renderFriends() {
    const tbody = $('#friendRows');
    const order = { pending: 0, approved: 1, rejected: 2 };
    const list = [...friends].sort(
      (a, b) => (order[a.status] ?? 3) - (order[b.status] ?? 3) || b.created_at - a.created_at
    );

    const updHtml = pendingUpdates.map(renderUpdateRow).join('');

    if (!list.length && !updHtml) {
      tbody.innerHTML =
        '<tr><td colspan="5" class="table-empty">还没有友链，点右上角「添加友链」开始</td></tr>';
      return;
    }

    tbody.innerHTML =
      updHtml +
      list
      .map((f) => {
        const status = FRIEND_STATUS[f.status] || FRIEND_STATUS.pending;
        const feed = f.feed_state
          ? FEED_STATE[f.feed_state] || FEED_STATE.error
          : { text: '未抓取', cls: 'pill-pending' };

        const mutual =
          f.mutual === 1
            ? '<span class="pill pill-up">已互链</span>'
            : f.mutual === 0
              ? '<span class="pill pill-down">未互链</span>'
              : '<span class="pill pill-pending">未检测</span>';

        const actions = [];
        if (f.status === 'pending') {
          actions.push('<button class="btn btn-sm btn-primary" data-fact="approve">通过</button>');
          actions.push('<button class="btn btn-sm btn-danger" data-fact="reject">拒绝</button>');
        } else {
          if (f.status === 'rejected') {
            actions.push('<button class="btn btn-sm btn-primary" data-fact="approve">通过</button>');
          } else {
            actions.push('<button class="btn btn-sm" data-fact="check">检测</button>');
          }
          actions.push('<button class="btn btn-sm" data-fact="edit">编辑</button>');
          actions.push('<button class="btn btn-sm btn-danger" data-fact="del">删除</button>');
        }

        return `
          <tr data-fid="${f.id}">
            <td>
              <div class="cell-name">${esc(f.name)}</div>
              <a class="cell-url" href="${esc(f.url)}" target="_blank" rel="noopener">${esc(f.url)}</a>
            </td>
            <td><span class="pill ${status.cls}">${status.text}</span></td>
            <td>${mutual}</td>
            <td><span class="pill ${feed.cls}" title="${esc(f.feed_error || '')}">${feed.text}</span></td>
            <td class="col-actions"><div class="row-actions">${actions.join('')}</div></td>
          </tr>`;
      })
      .join('');
  }

  async function reviewFriend(id, status, note) {
    try {
      await api(`/api/admin/friends/${id}/review`, { method: 'POST', body: { status, note } });
      toast(status === 'approved' ? '已通过，稍后自动抓取' : '已处理');
      await Promise.all([loadFriends(), loadMoments()]);
    } catch (err) {
      toast(err.message, true);
    }
  }

  $('#friendRows').addEventListener('click', async (e) => {
    const btn = e.target.closest('button[data-fact]');
    if (!btn) return;
    const tr = btn.closest('tr');
    const act = btn.dataset.fact;

    // 待确认更新行：覆盖原友链 / 拒绝
    if (tr.dataset.upd) {
      const uid = Number(tr.dataset.upd);
      try {
        if (act === 'apply-upd') {
          if (!window.confirm('确认用这条申请覆盖原友链？申请里没填的字段会保留原值。')) return;
          await api(`/api/admin/friends/updates/${uid}/apply`, { method: 'POST' });
          toast('已覆盖原友链');
        } else if (act === 'reject-upd') {
          if (!window.confirm('确认拒绝这条更新申请？原友链不受影响。')) return;
          await api(`/api/admin/friends/updates/${uid}/reject`, { method: 'POST' });
          toast('已拒绝');
        }
        await Promise.all([loadFriends(), loadMoments()]);
      } catch (err) {
        toast(err.message, true);
      }
      return;
    }

    const id = Number(tr.dataset.fid);
    const link = friends.find((f) => f.id === id);
    if (!link) return;

    if (act === 'approve') return reviewFriend(id, 'approved');

    if (act === 'reject') {
      const note = window.prompt(`拒绝「${link.name}」的申请，可以写一句理由（留空也行）`, '');
      if (note === null) return;
      return reviewFriend(id, 'rejected', note);
    }

    if (act === 'edit') return openFriendEditor(link);

    if (act === 'del') {
      if (!window.confirm(`确认删除「${link.name}」？他的友圈文章也会一起删掉。`)) return;
      try {
        await api(`/api/admin/friends/${id}`, { method: 'DELETE' });
        toast('已删除');
        await Promise.all([loadFriends(), loadMoments()]);
      } catch (err) {
        toast(err.message, true);
      }
      return;
    }

    if (act === 'check') {
      const original = btn.textContent;
      btn.disabled = true;
      btn.textContent = '检测中…';
      try {
        const result = await api(`/api/admin/friends/${id}/check`, { method: 'POST' });
        if (result.error) toast(`抓取失败：${result.error}`, true);
        else toast(`检测完成，抓到 ${result.posts} 篇`);
        await Promise.all([loadFriends(), loadMoments()]);
      } catch (err) {
        toast(err.message, true);
        btn.disabled = false;
        btn.textContent = original;
      }
    }
  });

  $('#friendFetchBtn').addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    btn.textContent = '抓取中…';
    try {
      const result = await api('/api/admin/friends/fetch', { method: 'POST' });
      if (result.busy) toast('已经在抓了，稍等一下');
      else
        toast(
          `抓取完成 ${result.ok}/${result.total}` + (result.failed ? `，失败 ${result.failed} 个` : ''),
          result.failed > 0
        );
      await Promise.all([loadFriends(), loadMoments()]);
    } catch (err) {
      toast(err.message, true);
    } finally {
      btn.disabled = false;
      btn.textContent = '抓取全部';
    }
  });

  // ---------- 友链编辑 ----------

  function openFriendEditor(link = null) {
    $('#friendEditorTitle').textContent = link ? '编辑友链' : '添加友链';
    $('#friendId').value = link ? link.id : '';
    $('#friendName').value = link ? link.name : '';
    $('#friendUrl').value = link ? link.url : 'https://';
    $('#friendDesc').value = link ? link.desc || '' : '';
    $('#friendAvatar').value = link ? link.avatar || '' : '';
    $('#friendRss').value = link ? link.rss || '' : '';
    $('#friendEditor').hidden = false;
    document.body.style.overflow = 'hidden';
    setTimeout(() => $('#friendName').focus(), 60);
  }

  function closeFriendEditor() {
    $('#friendEditor').hidden = true;
    document.body.style.overflow = '';
  }

  $('#addFriendBtn').addEventListener('click', () => openFriendEditor());

  $('#friendEditor').addEventListener('click', (e) => {
    if (e.target.closest('[data-fclose]')) closeFriendEditor();
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !$('#friendEditor').hidden) closeFriendEditor();
  });

  $('#friendForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const id = $('#friendId').value;
    const payload = {
      name: $('#friendName').value.trim(),
      url: $('#friendUrl').value.trim(),
      desc: $('#friendDesc').value.trim(),
      avatar: $('#friendAvatar').value.trim(),
      rss: $('#friendRss').value.trim(),
    };

    const btn = $('#friendSaveBtn');
    btn.disabled = true;
    btn.textContent = '保存中…';
    try {
      if (id) {
        await api(`/api/admin/friends/${id}`, { method: 'PUT', body: payload });
        toast('已保存');
      } else {
        try {
          await api('/api/admin/friends', {
            method: 'POST',
            body: { ...payload, status: 'approved' },
          });
          toast('已添加，正在抓取文章');
        } catch (err) {
          if (err.code !== 'DUPLICATE' || !err.existing) throw err;
          const ex = err.existing;
          const ok = window.confirm(
            `「${ex.name || ex.url}」已经在友链里了，是否用当前填写覆盖它的资料？`
          );
          if (!ok) throw err;
          await api(`/api/admin/friends/${ex.id}`, { method: 'PUT', body: payload });
          toast('已覆盖原有友链');
        }
      }
      closeFriendEditor();
      await Promise.all([loadFriends(), loadMoments()]);
      if (!id) api('/api/admin/friends/fetch', { method: 'POST' }).catch(() => {});
    } catch (err) {
      toast(err.message, true);
    } finally {
      btn.disabled = false;
      btn.textContent = '保存';
    }
  });

  // ---------- 友圈文章 ----------

  async function loadMoments() {
    try {
      const data = await api('/api/admin/moments?limit=40');
      renderMoments(data.posts || []);
      $('#momentCount').textContent = `共 ${fmtNum(data.stats?.posts || 0)} 篇`;
    } catch (err) {
      toast(err.message, true);
    }
  }

  function renderMoments(posts) {
    const tbody = $('#momentRows');
    if (!posts.length) {
      tbody.innerHTML = '<tr><td colspan="4" class="table-empty">还没有抓到文章</td></tr>';
      return;
    }

    tbody.innerHTML = posts
      .map(
        (p) => `
        <tr data-mid="${p.id}">
          <td><a class="moment-title" href="${esc(p.url)}" target="_blank" rel="noopener" title="${esc(
            p.title
          )}">${esc(p.title)}</a></td>
          <td>${esc(p.friend?.name || '')}</td>
          <td>${fmtDate(p.publishedAt)}</td>
          <td class="col-actions"><button class="btn btn-sm btn-danger" data-mact="del">删除</button></td>
        </tr>`
      )
      .join('');
  }

  $('#momentRows').addEventListener('click', async (e) => {
    const btn = e.target.closest('button[data-mact]');
    if (!btn) return;
    const tr = btn.closest('tr');
    const id = Number(tr.dataset.mid);
    if (!window.confirm('确认删除这条友圈文章？')) return;
    try {
      await api(`/api/admin/moments/${id}`, { method: 'DELETE' });
      toast('已删除');
      await loadMoments();
    } catch (err) {
      toast(err.message, true);
    }
  });

  // ---------- 计划维护 ----------

  let mwInfo = { windows: [], monitors: [] };

  const pad2 = (n) => String(n).padStart(2, '0');
  const toLocalInput = (ts) => {
    const d = new Date(ts);
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  };
  const fmtDT = (ts) => {
    if (!ts) return '—';
    return new Date(ts).toLocaleString('zh-CN', {
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
  };

  function rruleText(rrule) {
    const s = String(rrule || '');
    const freq = (s.match(/FREQ=(\w+)/) || [])[1];
    const day = (s.match(/BYDAY=(\w+)/) || [])[1];
    const hour = (s.match(/BYHOUR=(\d+)/) || [])[1] || '0';
    const minute = (s.match(/BYMINUTE=(\d+)/) || [])[1] || '0';
    const names = { SU: '日', MO: '一', TU: '二', WE: '三', TH: '四', FR: '五', SA: '六' };
    const time = `${pad2(hour)}:${pad2(minute)}`;
    if (freq === 'DAILY') return `每天 ${time}`;
    if (freq === 'WEEKLY') return `每周${names[day] || '日'} ${time}`;
    if (freq === 'MONTHLY') return `每月 ${time}`;
    return '周期';
  }

  function scopeText(w) {
    if (w.scope === 'all') return '全站';
    if (w.scope === 'group') return `分组：${w.group_name || '—'}`;
    return `监控 #${w.monitor_id}`;
  }

  async function loadMaintenance() {
    const data = await api('/api/admin/maintenance');
    mwInfo = data;

    const groups = [...new Set((data.monitors || []).map((m) => m.group).filter(Boolean))];
    $('#mwGroupList').innerHTML = groups.map((g) => `<option value="${esc(g)}"></option>`).join('');
    $('#mwMonitor').innerHTML =
      '<option value="">选择监控…</option>' +
      (data.monitors || []).map((m) => `<option value="${m.id}">${esc(m.name)}</option>`).join('');

    if (!$('#mwStart').value) {
      const start = new Date(Date.now() + 10 * 60000);
      start.setSeconds(0, 0);
      const end = new Date(start.getTime() + 60 * 60000);
      $('#mwStart').value = toLocalInput(start.getTime());
      $('#mwEnd').value = toLocalInput(end.getTime());
    }

    renderMaintenance(data.windows || []);
  }

  function renderMaintenance(list) {
    const tbody = $('#mwRows');
    if (!list.length) {
      tbody.innerHTML = '<tr><td colspan="5" class="table-empty">还没有维护窗口</td></tr>';
      return;
    }
    tbody.innerHTML = list
      .map((w) => {
        const state =
          w.state === 'active'
            ? '<span class="pill pill-maintenance">进行中</span>'
            : w.state === 'upcoming'
              ? '<span class="pill pill-pending">待开始</span>'
              : '<span class="pill pill-up">已结束</span>';
        const time = w.rrule
          ? `${fmtDT(w.starts_at)} 起 · ${rruleText(w.rrule)} · 每次 ${w.duration_min || 60} 分钟`
          : `${fmtDT(w.starts_at)} ~ ${fmtDT(w.ends_at)}`;
        return `<tr data-mwid="${w.id}" class="${w.active ? '' : 'row-disabled'}">
          <td>
            <div class="cell-name">${esc(w.title)}</div>
            ${w.note ? `<div class="cell-note">${esc(w.note)}</div>` : ''}
          </td>
          <td>${esc(scopeText(w))}</td>
          <td class="cell-time">${esc(time)}</td>
          <td>${state}</td>
          <td class="col-actions">
            <div class="row-actions">
              <button class="btn btn-sm" data-mwact="toggle">${w.active ? '停用' : '启用'}</button>
              <button class="btn btn-sm btn-danger" data-mwact="del">删除</button>
            </div>
          </td>
        </tr>`;
      })
      .join('');
  }

  $('#mwScope').addEventListener('change', () => {
    const scope = $('#mwScope').value;
    $('#mwGroupField').hidden = scope !== 'group';
    $('#mwMonitorField').hidden = scope !== 'monitor';
  });

  $('#mwRepeat').addEventListener('change', () => {
    const repeat = $('#mwRepeat').value !== 'none';
    $('#mwEndField').hidden = repeat;
    $('#mwDurationField').hidden = !repeat;
  });

  function mwPayload() {
    const scope = $('#mwScope').value;
    const repeat = $('#mwRepeat').value;
    const startRaw = $('#mwStart').value;
    if (!startRaw) throw new Error('请选择开始时间');

    const start = new Date(startRaw);
    if (Number.isNaN(start.getTime())) throw new Error('开始时间格式不正确');

    const payload = {
      title: $('#mwTitle').value.trim() || '计划维护',
      scope,
      group_name: scope === 'group' ? $('#mwGroup').value.trim() : null,
      monitor_id: scope === 'monitor' ? Number($('#mwMonitor').value) : null,
      starts_at: start.getTime(),
      notify: $('#mwNotify').checked,
      note: $('#mwNote').value.trim(),
    };

    if (repeat === 'none') {
      const endRaw = $('#mwEnd').value;
      if (!endRaw) throw new Error('请选择结束时间');
      payload.ends_at = new Date(endRaw).getTime();
    } else {
      const freq = { daily: 'DAILY', weekly: 'WEEKLY', monthly: 'MONTHLY' }[repeat];
      const names = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];
      let rrule = `FREQ=${freq}`;
      if (repeat === 'weekly') rrule += `;BYDAY=${names[start.getDay()]}`;
      if (repeat === 'monthly') rrule += `;BYMONTHDAY=${start.getDate()}`;
      rrule += `;BYHOUR=${start.getHours()};BYMINUTE=${start.getMinutes()}`;
      payload.rrule = rrule;
      payload.duration_min = Number($('#mwDuration').value) || 60;
    }
    return payload;
  }

  $('#mwAddBtn').addEventListener('click', async () => {
    const btn = $('#mwAddBtn');
    btn.disabled = true;
    try {
      await api('/api/admin/maintenance', { method: 'POST', body: mwPayload() });
      toast('维护窗口已添加');
      $('#mwTitle').value = '';
      $('#mwNote').value = '';
      await loadMaintenance();
    } catch (err) {
      toast(err.message, true);
    } finally {
      btn.disabled = false;
    }
  });

  $('#mwPreviewBtn').addEventListener('click', async () => {
    try {
      const payload = mwPayload();
      const qs = new URLSearchParams();
      for (const [k, v] of Object.entries(payload)) if (v != null) qs.set(k, String(v));
      const data = await api('/api/admin/maintenance/preview?' + qs.toString());
      const occ = data.occurrences || [];
      if (!occ.length) return toast('这个规则不会产生任何窗口', true);
      toast(`共 ${occ.length} 次：${fmtDT(occ[0].start)} ~ ${fmtDT(occ[0].end)}`);
    } catch (err) {
      toast(err.message, true);
    }
  });

  $('#mwRows').addEventListener('click', async (e) => {
    const btn = e.target.closest('button[data-mwact]');
    if (!btn) return;
    const tr = btn.closest('tr');
    const id = Number(tr.dataset.mwid);
    const win = (mwInfo.windows || []).find((w) => w.id === id);
    if (!win) return;

    try {
      if (btn.dataset.mwact === 'del') {
        if (!window.confirm(`删除维护窗口「${win.title}」？`)) return;
        await api(`/api/admin/maintenance/${id}`, { method: 'DELETE' });
        toast('已删除');
      } else {
        await api(`/api/admin/maintenance/${id}`, { method: 'PUT', body: { active: win.active ? 0 : 1 } });
        toast(win.active ? '已停用' : '已启用');
      }
      await loadMaintenance();
    } catch (err) {
      toast(err.message, true);
    }
  });

  // ---------- 通知渠道 ----------

  let channels = [];

  async function loadChannels() {
    const data = await api('/api/admin/notify/channels');
    channels = data.channels || [];
    renderChannels();
    await loadNotifyLogs().catch(() => {});
  }

  const TYPE_TEXT = {
    telegram: 'Telegram',
    webhook: 'Webhook',
    wecom: '企业微信',
    feishu: '飞书',
    dingtalk: '钉钉',
    bark: 'Bark',
  };

  function renderChannels() {
    const tbody = $('#chRows');
    if (!channels.length) {
      tbody.innerHTML =
        '<tr><td colspan="5" class="table-empty">还没有渠道，添加一个 Telegram 或 Webhook 就能收到告警</td></tr>';
      return;
    }
    tbody.innerHTML = channels
      .map((c) => {
        const scope =
          c.scope === 'all' ? '全站' : c.scope === 'group' ? `分组：${c.group_name || '—'}` : `监控 #${c.monitor_id}`;
        const health = c.last_error
          ? `<div class="cell-note is-error">${esc(c.last_error)}</div>`
          : c.last_ok_at
            ? `<div class="cell-note">${fmtDT(c.last_ok_at)}</div>`
            : '<div class="cell-note">还没发过</div>';
        return `<tr data-chid="${c.id}" class="${c.active ? '' : 'row-disabled'}">
          <td><div class="cell-name">${esc(c.name)}</div>${health}</td>
          <td>${esc(TYPE_TEXT[c.type] || c.type)}</td>
          <td>${esc(scope)}</td>
          <td>${esc(c.min_level === 'down' ? '仅故障' : c.min_level === 'warn' ? '警告+' : '全部')}</td>
          <td class="col-actions">
            <div class="row-actions">
              <button class="btn btn-sm" data-chact="test">测试</button>
              <button class="btn btn-sm" data-chact="toggle">${c.active ? '停用' : '启用'}</button>
              <button class="btn btn-sm btn-danger" data-chact="del">删除</button>
            </div>
          </td>
        </tr>`;
      })
      .join('');
  }

  async function loadNotifyLogs() {
    const { logs } = await api('/api/admin/notify/logs?limit=20');
    const tbody = $('#chLogRows');
    if (!logs || !logs.length) {
      tbody.innerHTML = '<tr><td colspan="4" class="table-empty">还没有通知记录</td></tr>';
      return;
    }
    tbody.innerHTML = logs
      .map((l) => {
        const result = l.ok
          ? '<span class="pill pill-up">成功</span>'
          : `<span class="pill pill-down">失败</span><div class="cell-note is-error">${esc(l.error || '')}</div>`;
        return `<tr>
          <td class="cell-time">${fmtDT(l.created_at)}</td>
          <td>${esc(l.title || l.kind)}<div class="cell-note">${esc(l.kind)}</div></td>
          <td>${esc(l.channel_name || '—')}</td>
          <td>${result}</td>
        </tr>`;
      })
      .join('');
  }

  $('#chType').addEventListener('change', () => {
    const isTg = $('#chType').value === 'telegram';
    document.querySelectorAll('.ch-telegram').forEach((el) => (el.hidden = !isTg));
    document.querySelectorAll('.ch-url').forEach((el) => (el.hidden = isTg));
  });
  $('#chType').dispatchEvent(new Event('change'));

  $('#chAddBtn').addEventListener('click', async () => {
    const btn = $('#chAddBtn');
    const type = $('#chType').value;
    const body = {
      name: $('#chName').value.trim(),
      type,
      config:
        type === 'telegram'
          ? { bot_token: $('#chToken').value.trim(), chat_id: $('#chChatId').value.trim() }
          : { url: $('#chUrl').value.trim() },
      min_level: $('#chLevel').value,
      cooldown_sec: Number($('#chCooldown').value) || 300,
      active: $('#chActive').checked,
    };
    btn.disabled = true;
    try {
      await api('/api/admin/notify/channels', { method: 'POST', body });
      toast('渠道已添加，点「测试」验证一下');
      $('#chName').value = '';
      $('#chToken').value = '';
      $('#chChatId').value = '';
      $('#chUrl').value = '';
      await loadChannels();
    } catch (err) {
      toast(err.message, true);
    } finally {
      btn.disabled = false;
    }
  });

  $('#chRows').addEventListener('click', async (e) => {
    const btn = e.target.closest('button[data-chact]');
    if (!btn) return;
    const tr = btn.closest('tr');
    const id = Number(tr.dataset.chid);
    const channel = channels.find((c) => c.id === id);
    if (!channel) return;

    const act = btn.dataset.chact;
    if (act === 'del' && !window.confirm(`删除渠道「${channel.name}」？`)) return;

    btn.disabled = true;
    try {
      if (act === 'test') {
        const res = await api(`/api/admin/notify/channels/${id}/test`, { method: 'POST' });
        if (res.ok) toast(`发送成功（${res.latencyMs}ms）`);
        else toast(`发送失败：${res.error}`, true);
      } else if (act === 'toggle') {
        await api(`/api/admin/notify/channels/${id}`, { method: 'PUT', body: { active: channel.active ? 0 : 1 } });
        toast(channel.active ? '已停用' : '已启用');
      } else {
        await api(`/api/admin/notify/channels/${id}`, { method: 'DELETE' });
        toast('已删除');
      }
      await loadChannels();
    } catch (err) {
      toast(err.message, true);
      btn.disabled = false;
    }
  });

  $('#notifyLogsRefresh').addEventListener('click', () => loadNotifyLogs().catch((e) => toast(e.message, true)));

  // ---------- 证书 ----------

  function renderCert(data) {
    const tbody = $('#certRows');
    const items = data.items || [];
    $('#certCard').dataset.enabled = data.enabled ? '1' : '0';
    if (!items.length) {
      tbody.innerHTML = data.enabled
        ? '<tr><td colspan="5" class="table-empty">还没有巡检结果，点「立即检查」</td></tr>'
        : '<tr><td colspan="5" class="table-empty">证书提醒已关闭，可在「站点设置」里开启</td></tr>';
      return;
    }
    tbody.innerHTML = items
      .map((it) => {
        const days =
          it.days == null
            ? '<span class="pill pill-pending">未知</span>'
            : it.level === 'expired'
              ? '<span class="pill pill-down">已过期</span>'
              : it.level === 'critical'
                ? `<span class="pill pill-down">${it.days} 天</span>`
                : it.level === 'warn'
                  ? `<span class="pill pill-slow">${it.days} 天</span>`
                  : `<span class="pill pill-up">${it.days} 天</span>`;
        return `<tr>
          <td><div class="cell-name">${esc(it.host)}</div>${
            it.last_error ? `<div class="cell-note is-error">${esc(it.last_error)}</div>` : ''
          }</td>
          <td>${esc(it.monitor_name || '—')}</td>
          <td>${days}</td>
          <td class="cell-time">${it.expires_at ? fmtDT(it.expires_at) : '—'}</td>
          <td>${esc(it.issuer || '—')}</td>
        </tr>`;
      })
      .join('');
  }

  async function loadCert() {
    const data = await api('/api/admin/cert');
    renderCert(data);
  }

  $('#certCheckBtn').addEventListener('click', async () => {
    const btn = $('#certCheckBtn');
    btn.disabled = true;
    btn.textContent = '检查中…';
    try {
      const res = await api('/api/admin/cert/check', { method: 'POST' });
      if (res.busy) toast('上一轮还在跑，稍等');
      else toast(`检查完成 ${res.scanned} 个域名${res.alerted ? `，告警 ${res.alerted} 条` : ''}`);
      await loadCert();
    } catch (err) {
      toast(err.message, true);
    } finally {
      btn.disabled = false;
      btn.textContent = '立即检查';
    }
  });

  // ---------- settings ----------

  async function loadSettings() {
    const { settings } = await api('/api/admin/settings');
    $('#siteTitleInput').value = settings.site_title || '';
    $('#siteDescInput').value = settings.site_description || '';
    $('#footerInput').value = settings.footer_text || '';
    $('#webhookInput').value = settings.webhook_url || '';
    $('#retentionInput').value = settings.retention_days || 90;
    $('#siteUrlInput').value = settings.site_url || '';
    $('#statEnabledInput').checked = settings.stat_enabled !== '0';
    $('#statShowPvInput').checked = settings.stat_show_pv !== '0';
    $('#friendApplyInput').checked = settings.friend_apply_enabled !== '0';
    $('#notifyEnabledInput').checked = settings.notify_enabled !== '0';
    $('#alertRepeatInput').value = settings.alert_repeat_min ?? 30;
    $('#certAlertInput').checked = settings.cert_alert_enabled !== '0';
    $('#certDaysInput').value = settings.cert_alert_days || '30,14,7,3,1';
    $('#certHoursInput').value = settings.cert_check_hours || 6;
  }

  $('#saveSettingsBtn').addEventListener('click', async () => {
    const btn = $('#saveSettingsBtn');
    btn.disabled = true;
    btn.textContent = '保存中…';
    try {
      await api('/api/admin/settings', {
        method: 'PUT',
        body: {
          site_title: $('#siteTitleInput').value.trim() || '服务状态',
          site_description: $('#siteDescInput').value.trim(),
          footer_text: $('#footerInput').value.trim(),
          webhook_url: $('#webhookInput').value.trim(),
          retention_days: Number($('#retentionInput').value) || 90,
          site_url: $('#siteUrlInput').value.trim(),
          stat_enabled: $('#statEnabledInput').checked ? '1' : '0',
          stat_show_pv: $('#statShowPvInput').checked ? '1' : '0',
          friend_apply_enabled: $('#friendApplyInput').checked ? '1' : '0',
          notify_enabled: $('#notifyEnabledInput').checked ? '1' : '0',
          alert_repeat_min: Number($('#alertRepeatInput').value) || 0,
          cert_alert_enabled: $('#certAlertInput').checked ? '1' : '0',
          cert_alert_days: $('#certDaysInput').value.trim() || '30,14,7,3,1',
          cert_check_hours: Number($('#certHoursInput').value) || 6,
        },
      });
      toast('设置已保存');
    } catch (err) {
      toast(err.message, true);
    } finally {
      btn.disabled = false;
      btn.textContent = '保存设置';
    }
  });

  // ---------- 博客接入代码 ----------

  function renderSnippets() {
    const base = location.origin;
    const code = {
      snipDot: `<script src="${base}/status.js"></script>`,
      snipImg: `<a href="${base}/"><img src="${base}/dot.svg" alt="所有业务正常"></a>`,
      snipIframe: `<iframe src="${base}/?embed=1" loading="lazy"
  style="width:100%;height:460px;border:0;border-radius:12px"></iframe>`,
      snipEngage: `<script src="${base}/e.js" data-server="${base}" defer></script>`,
      snipEngageBtn: `<div class="post-actions">
  <button data-engage="like"></button>
  <button data-engage="collect"></button>
  <button data-engage="useful">有用</button>
  <button data-engage="useless">没用</button>
</div>`,
      snipEngageCount: `<span data-engage-count="like">0</span>`,
      snipMoments: `<div data-moments></div>`,
      snipFriendsWall: `<div data-friends data-apply></div>`,
      snipApply: `<div data-friend-apply
  data-title="申请友链"
  data-note="先把我加上，再来提交，我看到会尽快回访"></div>`,
      snipApplyPage: `${base}/apply`,
      snipFriends: `${base}/api/e/friends.json`,
    };
    for (const [id, text] of Object.entries(code)) {
      const el = document.getElementById(id);
      if (el) el.textContent = text;
    }
  }

  document.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-copy]');
    if (!btn) return;
    const codeEl = document.getElementById(btn.dataset.copy);
    if (!codeEl) return;
    const text = codeEl.textContent;
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text);
      } else {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        ta.remove();
      }
      toast('已复制到剪贴板');
    } catch {
      toast('复制失败，请手动选中复制', true);
    }
  });

  renderSnippets();

  // ---------- boot ----------

  api('/api/admin/session')
    .then((s) => (s.authed ? showAdmin() : showLogin()))
    .catch(showLogin);
})();
