'use strict';

(() => {
  const { $, esc, fmtNum, toast, showLogin, api, pad2 } = window.BmAdminShared;
  const STATUS_TEXT = { up: '正常', slow: '较慢', down: '异常', pending: '待检测', maintenance: '维护中' };
  let monitors = [];
  let discoveryInfo = null;

  // ---------- sidebar navigation ----------
  const PANELS = {
    monitors: { title: '项目监控', desc: '添加、分组并查看各项服务的实时可用性' },
    stats: { title: '点赞互动', desc: '只负责点赞互动统计：赞、收藏、有用、没用与文章互动明细' },
    traffic: { title: '流量概览', desc: '负责全站流量统计：站点浏览与访客、搜索词监控、关键词词库、会话与访问明细' },
    friends: { title: '友情链接', desc: '只负责添加和删减友情链接的博客，含申请审核与互链检测' },
    moments: { title: '朋友动态', desc: '只负责调用友情链接博客的网站内容，聚合成朋友动态' },
    maintenance: { title: '计划维护', desc: '维护期内照常检测，但不再告警，也不计入可用率' },
    notify: { title: '邮件通知', desc: '设置收件邮箱与 SMTP，站点异常、恢复、证书到期和每日流量日报都会发到这个邮箱' },
    cert: { title: '证书到期', desc: 'HTTPS 证书巡检与到期提醒；同一域名只查一次，跨过阈值提醒一次，续期后自动重置' },
    settings: { title: '站点设置', desc: '公开状态页信息、统计开关与告警策略' },
    embed: { title: '博客接入', desc: '复制粘贴到博客即可，无需改后端' },
  };

  const PANEL_ICONS = {
    monitors: '<path d="M3 12h4l3-8 4 16 3-8h4" />',
    stats: '<path d="M4 20V10M10 20V4M16 20v-7M22 20H2" />',
    traffic: '<path d="M3 17l5-6 4 3 5-7 4 4" /><path d="M3 21h18" />',
    friends:
      '<circle cx="9" cy="8" r="3.2" /><path d="M2.5 20a6.5 6.5 0 0 1 13 0" /><path d="M16 5.2a3.2 3.2 0 0 1 0 5.6M18 20a6.5 6.5 0 0 0-1.8-4.5" />',
    moments:
      '<path d="M4 11a9 9 0 0 1 9 9M4 4a16 16 0 0 1 16 16" /><circle cx="5" cy="19" r="1.6" fill="currentColor" stroke="none" />',
    maintenance: '<path d="M14.7 6.3a4 4 0 0 0-5.4 5.4L3 18l3 3 6.3-6.3a4 4 0 0 0 5.4-5.4L14 13l-3-3 3.7-3.7Z" />',
    notify: '<path d="M18 8a6 6 0 1 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9Z" /><path d="M10 21h4" />',
    cert: '<path d="M12 3 4 6v6c0 5 3.2 8 8 9 4.8-1 8-4 8-9V6l-8-3Z" /><path d="m9 12 2 2 4-4" />',
    settings:
      '<path d="M4 6h10M18 6h2M4 12h2M10 12h10M4 18h6M14 18h6" /><circle cx="16" cy="6" r="2" /><circle cx="8" cy="12" r="2" /><circle cx="12" cy="18" r="2" />',
    embed: '<path d="m8 9-4 3 4 3M16 9l4 3-4 3M13 5l-2 14" />',
  };
  const panelIconSvg = (key) =>
    `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${
      PANEL_ICONS[key] || PANEL_ICONS.monitors
    }</svg>`;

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
    const icon = $('#panelIcon');
    if (icon) icon.innerHTML = panelIconSvg(key);
    const title = $('#panelTitle');
    const desc = $('#panelDesc');
    if (title) title.textContent = meta.title;
    if (desc) desc.textContent = meta.desc;
    document.title = `${meta.title} · 管理后台 · 服务状态`;
    setSidebarOpen(false);
    // 流量概览面板由独立脚本承载（新增模块，不影响其它面板逻辑）
    if (key === 'traffic' && window.BmTrafficAdmin) window.BmTrafficAdmin.show();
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

  const fmtLatency = (ms) => (ms == null ? '—' : ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(2)} s`);
  const fmtPct = (p) => (p == null ? '—' : p >= 99.995 ? '100%' : `${p.toFixed(2)}%`);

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

      $('#updateHint').textContent =
        '在服务器上执行下面这一条即可，不用重新安装，数据与设置都会保留。';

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
        ? ` · 自动发现 ${autoCount} 个，每 ${discoveryInfo.intervalMin} 分钟扫描`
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
      else toast(`未发现新服务（候选 ${res.found || 0} 个）`);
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

  // ---------- 点赞互动（只负责互动计数；浏览量 / 访客 / 趋势已并入流量概览） ----------

  let statRange = '30d';
  let statStart = '';
  let statEnd = '';
  let statSort = 'like';
  let statPage = 1;
  let statTotalPages = 1;
  const STAT_PAGE_SIZE = 10;
  const STAT_RANGE_TEXT = {
    today: '今天',
    yesterday: '昨天',
    '7d': '近 7 天',
    '30d': '近 30 天',
    all: '全部',
    custom: '自定义',
  };

  async function loadStats() {
    try {
      const data = await api('/api/admin/engage/overview?days=14');
      renderStatCards(data.total || {});
      await loadStatPages();
    } catch (err) {
      toast(err.message, true);
    }
  }

  function renderStatCards(total) {
    const useful = Number(total.useful || 0);
    const useless = Number(total.useless || 0);
    const decided = useful + useless;
    $('#statTotalLike').textContent = fmtNum(total.like);
    $('#statTotalCollect').textContent = fmtNum(total.collect);
    $('#statTotalUseful').textContent = fmtNum(useful);
    $('#statTotalUseless').textContent = fmtNum(useless);
    $('#statUsefulRate').textContent = decided ? `${Math.round((useful / decided) * 1000) / 10}%` : '—';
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
    const q = new URLSearchParams({
      range: statRange,
      sort: statSort,
      page: String(target),
      pageSize: String(STAT_PAGE_SIZE),
    });
    if (statRange === 'custom') {
      q.set('start', statStart);
      q.set('end', statEnd);
    }
    const data = await api('/api/admin/engage/pages?' + q.toString());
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
            <div class="sgt-page-title">
              <b title="${esc(p.title)}">${esc(p.title)}</b>
              <code title="${esc(p.path)}">${esc(p.path)}</code>
            </div>
          </td>
          <td class="num">${fmtNum(p.like)}</td>
          <td class="num">${fmtNum(p.collect)}</td>
          <td class="num">${fmtNum(p.useful)}</td>
          <td class="num">${fmtNum(p.useless)}</td>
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
        const head = $('#statListHead');
        if (head) head.scrollIntoView({ behavior: 'smooth', block: 'start' });
      })
      .catch((err) => toast(err.message, true));
  }

  function syncStatRangeUi() {
    document.querySelectorAll('#statRangeSeg [data-stat-range]').forEach((b) => {
      b.classList.toggle('on', b.dataset.statRange === statRange);
    });
    const label = $('#statRangeLabel');
    if (label) {
      label.textContent =
        statRange === 'custom'
          ? `${statStart || ''} 至 ${statEnd || ''} · 自定义`
          : `${STAT_RANGE_TEXT[statRange] || ''} · 实时统计`;
    }
  }

  function setStatRange(range) {
    if (!['today', 'yesterday', '7d', '30d', 'all'].includes(range)) return;
    statRange = range;
    statPage = 1;
    syncStatRangeUi();
    loadStatPages(1).catch((err) => toast(err.message, true));
  }

  document.querySelectorAll('#statRangeSeg [data-stat-range]').forEach((btn) => {
    btn.addEventListener('click', () => setStatRange(btn.dataset.statRange));
  });

  document.querySelectorAll('#statSortTabs [data-stat-sort]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (btn.dataset.statSort === statSort) return;
      statSort = btn.dataset.statSort || 'like';
      document.querySelectorAll('#statSortTabs [data-stat-sort]').forEach((b) => {
        const on = b === btn;
        b.classList.toggle('on', on);
        b.classList.toggle('is-active', on);
        b.setAttribute('aria-selected', on ? 'true' : 'false');
      });
      statPage = 1;
      loadStatPages(1).catch((err) => toast(err.message, true));
    });
  });

  const statApplyCustom = $('#statApplyCustom');
  if (statApplyCustom) {
    statApplyCustom.addEventListener('click', () => {
      const s = ($('#statStart') || {}).value || '';
      const e = ($('#statEnd') || {}).value || '';
      if (!s || !e) {
        toast('请选择开始和结束日期', true);
        return;
      }
      if (s > e) {
        toast('开始日期不能晚于结束日期', true);
        return;
      }
      statRange = 'custom';
      statStart = s;
      statEnd = e;
      statPage = 1;
      syncStatRangeUi();
      loadStatPages(1).catch((err) => toast(err.message, true));
    });
  }

  (function initStatCustomDates() {
    const now = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    const iso = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
    const s = $('#statStart');
    const e = $('#statEnd');
    if (s && !s.value) s.value = iso;
    if (e && !e.value) e.value = iso;
  })();

  syncStatRangeUi();

  $('#statPrev').addEventListener('click', () => jumpStatPage(statPage - 1));
  $('#statNext').addEventListener('click', () => jumpStatPage(statPage + 1));

  $('#statResetBtn').addEventListener('click', async () => {
    if (!window.confirm('确认清空所有统计数据？赞、收藏、有用、没用与全站浏览、访客都会归零，且无法恢复。')) return;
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
  let friendSiteUrl = '';
  const FRIEND_PAGE_SIZE = 10;
  let friendPage = 1;

  const FRIEND_STATUS = {
    pending: { text: '待审核', bg: '#f59e0b' },
    approved: { text: '已通过', bg: '#16a34a' },
    rejected: { text: '已拒绝', bg: '#dc2626' },
  };

  const FEED_STATE = {
    ok: { text: '正常', bg: '#16a34a' },
    none: { text: '无 RSS', bg: '#94a3b8' },
    error: { text: '抓取失败', bg: '#dc2626' },
  };

  const FRIEND_FILTER_LABELS = {
    all: '全部',
    pending: '待审核',
    abnormal: '异常',
    approved: '已通过',
    rejected: '已拒绝',
  };
  const FRIEND_ABN_ORDER = ['无法访问', '未检测', '未互链', '互链未检测', 'RSS 失败'];
  let friendFilter = 'all';
  let friendListTotal = 0;

  /** 已通过友情链接的异常原因：无法访问 / 未检测 / 未互链 / 互链未检测 / RSS 抓取失败 */
  function friendAbnReasons(f) {
    const reasons = [];
    if (f.site_state === 'down') reasons.push('无法访问');
    else if (!f.site_state) reasons.push('未检测');
    else if (f.site_state === 'ok') {
      if (f.mutual === 0) reasons.push('未互链');
      else if (f.mutual == null) reasons.push('互链未检测');
    }
    if (f.feed_state === 'error') reasons.push('RSS 失败');
    return reasons;
  }

  const sgtTag = (text, bg, title) =>
    `<span class="sgt-tag"${title ? ` title="${esc(title)}"` : ''} style="background:${bg}">${esc(text)}</span>`;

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
      friendSiteUrl = String(data.siteUrl || '').trim();
      const siteHint = $('#friendSiteHint');
      if (siteHint) siteHint.hidden = !!friendSiteUrl;
      renderFriendStats(data.stats || {});
      renderFriends();
    } catch (err) {
      toast(err.message, true);
    }
  }

  function renderFriendStats(stats) {
    const cell = ([label, value]) =>
      `<div class="sgt-kpi"><div class="sgt-kpi-name">${label}</div><div class="sgt-kpi-val">${fmtNum(value)}</div></div>`;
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
        ['已通过友情链接', stats.approved || 0],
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
          <div class="sgt-kwcell"><b>${esc(u.name)}</b>${sgtTag('更新', '#f59e0b')}</div>
          <a class="sgt-url" href="${esc(u.url)}" target="_blank" rel="noopener">${esc(u.url)}</a>
          <div class="sgt-sub-cell" style="margin-top:3px">${esc(diffText(u))}</div>
        </td>
        <td>${sgtTag('待确认更新', '#f59e0b')}</td>
        <td>—</td>
        <td>—</td>
        <td>—</td>
        <td style="text-align:right"><div class="sgt-actions">
          <button class="sgt-mini-btn sgt-mini-on" data-fact="apply-upd">覆盖</button>
          <button class="sgt-mini-btn sgt-mini-danger" data-fact="reject-upd">拒绝</button>
        </div></td>
      </tr>`;
  }

  function renderFriendPager(total) {
    const pager = $('#friendPager');
    const totalPages = Math.max(1, Math.ceil(total / FRIEND_PAGE_SIZE));
    friendPage = Math.min(totalPages, Math.max(1, friendPage));
    if (!total) {
      pager.hidden = true;
      return;
    }
    $('#friendPagerInfo').textContent = `共 ${fmtNum(total)} 个友情链接 · 每页 ${FRIEND_PAGE_SIZE} 条`;
    $('#friendPageNum').textContent = `第 ${friendPage} / ${totalPages} 页`;
    $('#friendPrev').disabled = friendPage <= 1;
    $('#friendNext').disabled = friendPage >= totalPages;
    pager.hidden = false;
  }

  function jumpFriendPage(page) {
    const totalPages = Math.max(1, Math.ceil(friendListTotal / FRIEND_PAGE_SIZE));
    if (page < 1 || page > totalPages || page === friendPage) return;
    friendPage = page;
    renderFriends();
    const head = $('#friendListHead');
    if (head) head.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  $('#friendPrev').addEventListener('click', () => jumpFriendPage(friendPage - 1));
  $('#friendNext').addEventListener('click', () => jumpFriendPage(friendPage + 1));

  $('#friendFilterSeg').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-friend-filter]');
    if (!btn) return;
    const key = btn.dataset.friendFilter;
    if (!FRIEND_FILTER_LABELS[key] || key === friendFilter) return;
    friendFilter = key;
    friendPage = 1;
    renderFriends();
  });

  function renderFriends() {
    const tbody = $('#friendRows');
    const order = { pending: 0, approved: 1, rejected: 2 };
    const allList = [...friends].sort(
      (a, b) => (order[a.status] ?? 3) - (order[b.status] ?? 3) || b.created_at - a.created_at
    );

    // 统计各筛选数量 + 已通过友情链接的异常原因
    const counts = { all: allList.length, pending: 0, approved: 0, rejected: 0, abnormal: 0 };
    const reasonCounts = {};
    for (const r of FRIEND_ABN_ORDER) reasonCounts[r] = 0;
    const abnormalSet = new Set();
    for (const f of allList) {
      if (f.status === 'pending') counts.pending += 1;
      else if (f.status === 'approved') counts.approved += 1;
      else if (f.status === 'rejected') counts.rejected += 1;
      if (f.status !== 'approved') continue;
      const reasons = friendAbnReasons(f);
      if (reasons.length) {
        counts.abnormal += 1;
        abnormalSet.add(f);
        for (const r of reasons) reasonCounts[r] = (reasonCounts[r] || 0) + 1;
      }
    }

    document.querySelectorAll('#friendFilterSeg [data-friend-filter]').forEach((btn) => {
      const key = btn.dataset.friendFilter;
      const on = key === friendFilter;
      btn.classList.toggle('on', on);
      btn.setAttribute('aria-pressed', on ? 'true' : 'false');
      btn.innerHTML = `<span>${FRIEND_FILTER_LABELS[key] || key}</span><span class="sgt-seg-count">${fmtNum(
        counts[key] || 0
      )}</span>`;
    });
    const filterHint = $('#friendFilterHint');
    if (filterHint) {
      if (friendFilter === 'abnormal') {
        const parts = FRIEND_ABN_ORDER.filter((k) => reasonCounts[k] > 0).map((k) => `${k} ${reasonCounts[k]}`);
        filterHint.textContent = counts.abnormal
          ? `异常 ${counts.abnormal} 个：${parts.join(' · ')}`
          : '暂时没有异常的友情链接';
      } else {
        filterHint.textContent = '';
      }
    }

    const list = allList.filter((f) => {
      if (friendFilter === 'all') return true;
      if (friendFilter === 'abnormal') return abnormalSet.has(f);
      return f.status === friendFilter;
    });
    friendListTotal = list.length;
    renderFriendPager(friendListTotal);
    const pageList = list.slice((friendPage - 1) * FRIEND_PAGE_SIZE, friendPage * FRIEND_PAGE_SIZE);

    // 待确认更新只在「全部」第 1 页顶部展示，避免重复/干扰筛选结果
    const updHtml =
      friendFilter === 'all' && friendPage === 1 ? pendingUpdates.map(renderUpdateRow).join('') : '';

    if (!list.length && !updHtml) {
      tbody.innerHTML =
        friendFilter === 'all'
          ? '<tr><td colspan="6" class="table-empty">还没有友情链接，点右上角「添加友情链接」开始</td></tr>'
          : friendFilter === 'abnormal'
            ? '<tr><td colspan="6" class="table-empty">没有异常的友情链接，状态都正常</td></tr>'
            : '<tr><td colspan="6" class="table-empty">当前筛选下没有友情链接</td></tr>';
      return;
    }

    tbody.innerHTML =
      updHtml +
      pageList
        .map((f) => {
        const status = FRIEND_STATUS[f.status] || FRIEND_STATUS.pending;
        const feed = f.feed_state
          ? FEED_STATE[f.feed_state] || FEED_STATE.error
          : { text: '未抓取', bg: '#94a3b8' };

        const mutual =
          f.mutual === 1
            ? sgtTag('已互链', '#16a34a')
            : f.mutual === 0
              ? sgtTag('未互链', '#dc2626')
              : sgtTag('未检测', '#94a3b8');

        const site =
          f.site_state === 'ok'
            ? sgtTag('可访问', '#16a34a')
            : f.site_state === 'down'
              ? sgtTag('无法访问', '#dc2626', f.site_error || '')
              : sgtTag('未检测', '#94a3b8');

        const actions = [];
        if (f.status === 'pending') {
          actions.push('<button class="sgt-mini-btn sgt-mini-on" data-fact="approve">通过</button>');
          actions.push('<button class="sgt-mini-btn sgt-mini-danger" data-fact="reject">拒绝</button>');
        } else {
          if (f.status === 'rejected') {
            actions.push('<button class="sgt-mini-btn sgt-mini-on" data-fact="approve">通过</button>');
          } else {
            actions.push('<button class="sgt-mini-btn" data-fact="check">检测</button>');
          }
          actions.push('<button class="sgt-mini-btn" data-fact="edit">编辑</button>');
          actions.push('<button class="sgt-mini-btn sgt-mini-danger" data-fact="del">删除</button>');
        }

        return `
          <tr data-fid="${f.id}">
            <td>
              <div class="sgt-kwcell"><b>${esc(f.name)}</b></div>
              <a class="sgt-url" href="${esc(f.url)}" target="_blank" rel="noopener">${esc(f.url)}</a>
            </td>
            <td>${sgtTag(status.text, status.bg)}</td>
            <td>${site}</td>
            <td>${mutual}</td>
            <td>${sgtTag(feed.text, feed.bg, f.feed_error || '')}</td>
            <td style="text-align:right"><div class="sgt-actions">${actions.join('')}</div></td>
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

    // 待确认更新行：覆盖原友情链接 / 拒绝
    if (tr.dataset.upd) {
      const uid = Number(tr.dataset.upd);
      try {
        if (act === 'apply-upd') {
          if (!window.confirm('确认用这条申请覆盖原友情链接？申请里没填的字段会保留原值。')) return;
          await api(`/api/admin/friends/updates/${uid}/apply`, { method: 'POST' });
          toast('已覆盖原友情链接');
        } else if (act === 'reject-upd') {
          if (!window.confirm('确认拒绝这条更新申请？原友情链接不受影响。')) return;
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
        const siteMsg = result.site === 'ok' ? '站点可访问' : '站点无法访问';
        const mutualMsg = result.hostMissing
          ? '；未填写「站点网址」，互链未检测'
          : result.mutual === true
            ? '，已互链'
            : result.mutual === false
              ? '，未互链'
              : '';
        if (result.error) toast(`${siteMsg}${mutualMsg}；RSS：${result.error}`, true);
        else toast(`${siteMsg}${mutualMsg}，抓到 ${result.posts} 篇`);
        await Promise.all([loadFriends(), loadMoments()]);
      } catch (err) {
        toast(err.message, true);
        btn.disabled = false;
        btn.textContent = original;
      }
    }
  });

  $('#friendCheckAllBtn').addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    const original = btn.textContent;
    btn.disabled = true;
    btn.textContent = '检测中…';
    try {
      const result = await api('/api/admin/friends/check-all', { method: 'POST' });
      if (result.busy) {
        toast('已经在检测了，稍等一下');
      } else if (!result.total) {
        toast('列表里还没有友情链接可检测');
      } else {
        const summary = `检测完成：${result.total} 个站点，${result.alive} 个可访问，${result.down} 个无法访问，${result.mutual} 个已互链`;
        if (result.hostMissing) toast(`${summary}；未填写「站点网址」，互链未检测`, true);
        else toast(summary, result.down > 0);
      }
      await loadFriends();
    } catch (err) {
      toast(err.message, true);
    } finally {
      btn.disabled = false;
      btn.textContent = original;
    }
  });

  // 即时抓取：流式读取每个站点的抓取进度与结果
  const fetchLog = $('#fetchLog');
  const fetchLogGrid = $('#fetchLogGrid');
  const fetchLogSummary = $('#fetchLogSummary');
  let fetchLogItems = new Map();

  $('#fetchLogClose').addEventListener('click', () => {
    fetchLog.hidden = true;
  });

  function setFetchItemState(el, state, text, title) {
    if (!el) return;
    el.classList.remove('is-run', 'is-ok', 'is-fail');
    if (state) el.classList.add(state);
    const res = el.querySelector('.sgt-fl-res');
    if (res) {
      res.textContent = text;
      res.title = title || text;
    }
  }

  $('#friendFetchBtn').addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    if (btn.disabled) return;
    const original = btn.textContent;
    btn.disabled = true;
    btn.textContent = '抓取中…';

    const startedAt = Date.now();
    let total = 0;
    let okCount = 0;
    let failCount = 0;
    let finished = 0;
    fetchLogItems = new Map();
    fetchLog.hidden = false;
    fetchLogGrid.innerHTML = '';
    fetchLogSummary.textContent = '正在准备即时抓取…';

    const renderSummary = () => {
      fetchLogSummary.textContent = `即时抓取中 ${finished}/${total}（成功 ${okCount} · 失败 ${failCount}）`;
    };

    const handle = (evt) => {
      if (evt.type === 'start') {
        total = evt.total || 0;
        fetchLogGrid.innerHTML = (evt.links || [])
          .map(
            (l) =>
              `<div class="sgt-fl-item" data-fid="${l.id}"><i class="sgt-fl-dot"></i><span class="sgt-fl-name" title="${esc(
                l.url || ''
              )}">${esc(l.name)}</span><span class="sgt-fl-res">等待中</span></div>`
          )
          .join('');
        for (const el of fetchLogGrid.querySelectorAll('.sgt-fl-item')) {
          fetchLogItems.set(el.dataset.fid, el);
        }
        if (!total) fetchLogSummary.textContent = '还没有已通过的友情链接可抓取';
        else renderSummary();
      } else if (evt.type === 'begin') {
        setFetchItemState(fetchLogItems.get(String(evt.id)), 'is-run', '抓取中…');
      } else if (evt.type === 'item') {
        finished = evt.done || finished + 1;
        if (evt.ok) {
          okCount += 1;
          setFetchItemState(fetchLogItems.get(String(evt.id)), 'is-ok', `成功 · ${evt.count} 篇`);
        } else {
          failCount += 1;
          setFetchItemState(
            fetchLogItems.get(String(evt.id)),
            'is-fail',
            `失败：${evt.error || '未知错误'}`,
            evt.error || ''
          );
        }
        renderSummary();
      } else if (evt.type === 'busy') {
        fetchLog.hidden = true;
        toast('已经在抓了，稍等一下');
      } else if (evt.type === 'done') {
        total = evt.total || total;
        okCount = evt.ok || 0;
        failCount = evt.failed || 0;
        if (!total) {
          fetchLogSummary.textContent = '还没有已通过的友情链接可抓取';
          toast('还没有已通过的友情链接可抓取');
        } else {
          const secs = ((Date.now() - startedAt) / 1000).toFixed(1);
          fetchLogSummary.textContent = `即时抓取完成：成功 ${okCount} / ${total}，失败 ${failCount}，用时 ${secs} 秒`;
          toast(`即时抓取完成 ${okCount}/${total}` + (failCount ? `，失败 ${failCount} 个` : ''), failCount > 0);
        }
      } else if (evt.type === 'error') {
        fetchLogSummary.textContent = `抓取中断：${evt.message || '未知错误'}`;
        toast(evt.message || '抓取失败', true);
      }
    };

    try {
      const res = await fetch('/api/admin/friends/fetch-stream', { method: 'POST', cache: 'no-store' });
      if (res.status === 401) {
        showLogin();
        throw new Error('登录已过期');
      }
      const ctype = res.headers.get('content-type') || '';
      if (!res.ok && ctype.includes('application/json')) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || `请求失败（${res.status}）`);
      }
      if (!res.body) throw new Error(`请求失败（${res.status}）`);

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = '';
      let sawDone = false;
      const handleLine = (line) => {
        let evt;
        try {
          evt = JSON.parse(line);
        } catch {
          return;
        }
        if (evt.type === 'done') sawDone = true;
        handle(evt);
      };
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        let idx;
        while ((idx = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, idx).trim();
          buf = buf.slice(idx + 1);
          if (line) handleLine(line);
        }
      }
      if (buf.trim()) handleLine(buf.trim());
      if (!sawDone && fetchLogSummary.textContent.startsWith('即时抓取中')) {
        fetchLogSummary.textContent = '连接中断，抓取可能未完成';
        toast('连接中断，抓取可能未完成', true);
      }
      // 抓取后回到第 1 页，直接看到最新抓到的文章
      await Promise.all([loadFriends(), loadMoments(1)]);
    } catch (err) {
      toast(err.message || '抓取失败', true);
      if (!fetchLogGrid.children.length) fetchLog.hidden = true;
    } finally {
      btn.disabled = false;
      btn.textContent = original;
    }
  });

  // ---------- 友情链接编辑 ----------

  function openFriendEditor(link = null) {
    $('#friendEditorTitle').textContent = link ? '编辑友情链接' : '添加友情链接';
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
          friendFilter = 'all'; // 新加的排在第一页最前，切回全部筛选便于看到
          friendPage = 1;
          toast('已添加，正在抓取文章');
        } catch (err) {
          if (err.code !== 'DUPLICATE' || !err.existing) throw err;
          const ex = err.existing;
          const ok = window.confirm(
            `「${ex.name || ex.url}」已经在友情链接里了，是否用当前填写覆盖它的资料？`
          );
          if (!ok) throw err;
          await api(`/api/admin/friends/${ex.id}`, { method: 'PUT', body: payload });
          toast('已覆盖原有友情链接');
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

  // ---------- 从 link.yml 批量导入 ----------

  const friendImportModal = $('#friendImportModal');

  function openFriendImport() {
    if (!friendImportModal) return;
    friendImportModal.hidden = false;
    document.body.style.overflow = 'hidden';
    const result = $('#friendImportResult');
    if (result) result.hidden = true;
    setTimeout(() => {
      const text = $('#friendImportText');
      if (text) text.focus();
    }, 60);
  }

  function closeFriendImport() {
    if (!friendImportModal) return;
    friendImportModal.hidden = true;
    document.body.style.overflow = '';
  }

  if ($('#friendImportOpenBtn')) {
    $('#friendImportOpenBtn').addEventListener('click', openFriendImport);
  }
  if (friendImportModal) {
    friendImportModal.addEventListener('click', (e) => {
      if (e.target.closest('[data-ficlose]')) closeFriendImport();
    });
  }
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && friendImportModal && !friendImportModal.hidden) closeFriendImport();
  });

  const friendImportFile = $('#friendImportFile');
  const friendImportText = $('#friendImportText');
  const friendImportApprove = $('#friendImportApprove');
  const friendImportBtn = $('#friendImportBtn');
  const friendImportHint = $('#friendImportHint');
  const friendImportResult = $('#friendImportResult');

  function renderFriendImportResult(res) {
    if (!friendImportResult) return;
    const lines = [
      `共解析 ${res.total} 条：导入 ${res.imported} 条，跳过 ${res.skipped} 条（已存在或重复），失败 ${res.failed} 条。`,
    ];
    if (Array.isArray(res.errors) && res.errors.length) {
      lines.push('失败明细（最多显示 20 条）：');
      res.errors.forEach((e) => {
        lines.push(`· ${e.name || '(未命名)'} ${e.url || ''}：${e.error}`);
      });
    }
    friendImportResult.textContent = '';
    lines.forEach((line) => {
      const div = document.createElement('div');
      div.textContent = line;
      friendImportResult.appendChild(div);
    });
    friendImportResult.hidden = false;
  }

  if (friendImportFile) {
    friendImportFile.addEventListener('change', async () => {
      const file = friendImportFile.files && friendImportFile.files[0];
      if (!file) return;
      if (file.size > 512 * 1024) {
        toast('文件太大，最大支持 512 KB', true);
        friendImportFile.value = '';
        return;
      }
      try {
        friendImportText.value = await file.text();
        if (friendImportHint) friendImportHint.textContent = `已读取文件：${file.name}`;
        if (friendImportResult) friendImportResult.hidden = true;
      } catch {
        toast('读取文件失败，请重试或直接粘贴内容', true);
      }
      friendImportFile.value = '';
    });
  }

  if (friendImportBtn) {
    friendImportBtn.addEventListener('click', async () => {
      const content = friendImportText.value;
      if (!content.trim()) {
        toast('请先粘贴 link.yml 内容或选择文件', true);
        friendImportText.focus();
        return;
      }
      const approve = friendImportApprove ? friendImportApprove.checked : true;
      const ok = window.confirm(
        approve
          ? '确定导入吗？已存在的站点会自动跳过，新站点将直接通过审核。'
          : '确定导入吗？已存在的站点会自动跳过，新站点将进入待审核。'
      );
      if (!ok) return;
      friendImportBtn.disabled = true;
      const oldText = friendImportBtn.textContent;
      friendImportBtn.textContent = '导入中…';
      try {
        const res = await api('/api/admin/friends/import', {
          method: 'POST',
          body: { content, approve },
        });
        renderFriendImportResult(res);
        toast(`导入完成：新增 ${res.imported} 条`);
        if (res.imported > 0) {
          friendFilter = 'all';
          friendPage = 1;
          await Promise.all([loadFriends(), loadMoments()]);
          api('/api/admin/friends/fetch', { method: 'POST' }).catch(() => {});
        }
      } catch (err) {
        toast(err.message, true);
      } finally {
        friendImportBtn.disabled = false;
        friendImportBtn.textContent = oldText;
      }
    });
  }

  // ---------- 友圈文章 ----------

  const MOMENT_PAGE_SIZE = 10;
  let momentPage = 1;
  let momentTotalPages = 1;

  function renderMomentPager(data) {
    const pager = $('#momentPager');
    const total = Number(data.total) || 0;
    momentTotalPages = Math.max(1, Number(data.totalPages) || 1);
    momentPage = Math.max(1, Number(data.page) || 1);
    if (!total) {
      pager.hidden = true;
      return;
    }
    $('#momentPagerInfo').textContent = `共 ${fmtNum(total)} 篇 · 每页 ${data.pageSize || MOMENT_PAGE_SIZE} 条`;
    $('#momentPageNum').textContent = `第 ${momentPage} / ${momentTotalPages} 页`;
    $('#momentPrev').disabled = momentPage <= 1;
    $('#momentNext').disabled = momentPage >= momentTotalPages;
    pager.hidden = false;
  }

  async function loadMoments(page = momentPage) {
    try {
      const target = Math.max(1, Number(page) || 1);
      const data = await api(`/api/admin/moments?page=${target}&pageSize=${MOMENT_PAGE_SIZE}`);
      renderMoments(data.posts || []);
      renderMomentPager(data);
      $('#momentCount').textContent = `共 ${fmtNum(data.stats?.posts || 0)} 篇`;
    } catch (err) {
      toast(err.message, true);
    }
  }

  function jumpMomentPage(page) {
    if (page < 1 || page > momentTotalPages || page === momentPage) return;
    loadMoments(page).then(() => {
      // 翻页后回到标题，避免停在页面底部看不到新内容
      const head = $('#momentListHead');
      if (head) head.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  }

  $('#momentPrev').addEventListener('click', () => jumpMomentPage(momentPage - 1));
  $('#momentNext').addEventListener('click', () => jumpMomentPage(momentPage + 1));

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
          <td><a class="sgt-kw-link moment-title" href="${esc(p.url)}" target="_blank" rel="noopener" title="${esc(
            p.title
          )}">${esc(p.title)}</a></td>
          <td>${esc(p.friend?.name || '')}</td>
          <td class="sgt-nowrap">${fmtDate(p.publishedAt)}</td>
          <td style="text-align:right"><button class="sgt-mini-btn sgt-mini-danger" data-mact="del">删除</button></td>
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

  // ---------- 邮件通知设置 ----------

  let channels = [];
  let emailChannel = null;

  async function loadChannels() {
    const data = await api('/api/admin/notify/channels');
    channels = data.channels || [];
    fillEmailForm();
    renderChannels();
    await loadNotifyLogs().catch(() => {});
  }

  const TYPE_TEXT = {
    telegram: 'Telegram',
    email: '邮箱',
    webhook: 'Webhook',
    wecom: '企业微信',
    feishu: '飞书',
    dingtalk: '钉钉',
    bark: 'Bark',
  };

  function fillEmailForm() {
    emailChannel = channels.find((c) => c.type === 'email') || null;
    const cfg = (emailChannel && emailChannel.config) || {};
    const hasPort = cfg.port !== undefined && cfg.port !== null && cfg.port !== '';
    const secureOff =
      cfg.secure === false || cfg.secure === 0 || cfg.secure === '0' || cfg.secure === 'false';

    $('#chHost').value = cfg.host || '';
    $('#chPort').value = hasPort ? cfg.port : 465;
    $('#chSecure').value = cfg.secure === undefined || cfg.secure === null || cfg.secure === ''
      ? (hasPort && Number(cfg.port) === 587 ? '0' : '1')
      : secureOff ? '0' : '1';
    $('#chUser').value = cfg.user || '';
    $('#chFrom').value = cfg.from || '';
    $('#chTo').value = cfg.to || '';
    $('#chPass').value = '';
    $('#chPass').placeholder = emailChannel ? '已保存，留空则不修改' : 'QQ / 163 邮箱填授权码';
    $('#chLevel').value = emailChannel ? emailChannel.min_level || 'info' : 'info';
    $('#chCooldown').value = emailChannel ? emailChannel.cooldown_sec || 300 : 300;
    $('#chActive').checked = emailChannel ? !!emailChannel.active : true;
    $('#chAddBtn').textContent = emailChannel ? '保存修改' : '保存邮箱设置';
    $('#chTestBtn').hidden = !emailChannel;
  }

  function renderChannels() {
    const tbody = $('#chRows');
    if (!channels.length) {
      tbody.innerHTML =
        '<tr><td colspan="5" class="table-empty">还没有配置邮箱，填写上面的邮箱设置并保存即可收到通知</td></tr>';
      return;
    }
    tbody.innerHTML = channels
      .map((c) => {
        const scope =
          c.scope === 'all' ? '全站' : c.scope === 'group' ? `分组：${c.group_name || '—'}` : `监控 #${c.monitor_id}`;
        const health = c.last_error
          ? `<div class="cell-note is-error">${esc(c.last_error)}</div>`
          : c.last_ok_at
            ? `<div class="cell-note">最近成功 ${fmtDT(c.last_ok_at)}</div>`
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

  $('#chAddBtn').addEventListener('click', async () => {
    const btn = $('#chAddBtn');
    const config = {
      host: $('#chHost').value.trim(),
      port: Number($('#chPort').value) || 465,
      secure: $('#chSecure').value === '1',
      user: $('#chUser').value.trim(),
      from: $('#chFrom').value.trim(),
      to: $('#chTo').value.trim(),
    };
    if (!config.host) return toast('请填写 SMTP 服务器', true);
    if (!config.to) return toast('请填写收件人邮箱', true);
    const pass = $('#chPass').value;
    if (pass) config.pass = pass;
    if (!emailChannel && !pass && config.user) return toast('请填写授权码 / 密码', true);

    const payload = {
      type: 'email',
      config,
      min_level: $('#chLevel').value,
      cooldown_sec: Number($('#chCooldown').value) || 300,
      active: $('#chActive').checked,
    };
    if (!emailChannel) {
      payload.name = '我的邮箱';
      payload.scope = 'all';
    }

    btn.disabled = true;
    try {
      if (emailChannel) {
        await api(`/api/admin/notify/channels/${emailChannel.id}`, { method: 'PUT', body: payload });
        toast('邮箱设置已保存');
      } else {
        await api('/api/admin/notify/channels', { method: 'POST', body: payload });
        toast('邮箱设置已保存，点「发送测试邮件」确认能收到');
      }
      await loadChannels();
    } catch (err) {
      toast(err.message, true);
    } finally {
      btn.disabled = false;
    }
  });

  $('#chTestBtn').addEventListener('click', async () => {
    if (!emailChannel) return toast('请先保存邮箱设置', true);
    const btn = $('#chTestBtn');
    btn.disabled = true;
    try {
      const res = await api(`/api/admin/notify/channels/${emailChannel.id}/test`, { method: 'POST' });
      if (res.ok) toast(`测试邮件已发送（${res.latencyMs}ms），请查收`);
      else toast(`发送失败：${res.error}`, true);
      await loadNotifyLogs().catch(() => {});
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
        ? '<tr><td colspan="6" class="table-empty">还没有巡检结果，点「立即检查」</td></tr>'
        : '<tr><td colspan="6" class="table-empty">证书提醒已关闭，可在「站点设置」里开启</td></tr>';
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
        const renewBtn = it.renewable
          ? `<button class="btn btn-sm" type="button" data-cert-renew="${esc(it.host)}">一键续签</button>`
          : `<button class="btn btn-sm" type="button" disabled title="${esc(it.renew_reason || '当前环境不支持一键续签')}">一键续签</button>`;
        return `<tr>
          <td><div class="cell-name">${esc(it.host)}</div>${
            it.last_error ? `<div class="cell-note is-error">${esc(it.last_error)}</div>` : ''
          }</td>
          <td>${esc(it.monitor_name || '—')}</td>
          <td>${days}</td>
          <td class="cell-time">${it.expires_at ? fmtDT(it.expires_at) : '—'}</td>
          <td>${esc(it.issuer || '—')}</td>
          <td class="col-actions"><div class="row-actions">${renewBtn}</div></td>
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

  $('#certRows').addEventListener('click', async (e) => {
    const btn = e.target.closest('button[data-cert-renew]');
    if (!btn) return;
    const host = btn.dataset.certRenew;
    if (!window.confirm(`确认对「${host}」执行一键续签？\n将调用服务器上的 acme.sh 重新签发证书并重载 Web 服务，期间网站仍可访问。`)) return;
    btn.disabled = true;
    btn.textContent = '续签中…';
    try {
      const res = await api('/api/admin/cert/renew', { method: 'POST', body: { host } });
      const days = res.item && res.item.days != null ? `，剩余 ${res.item.days} 天` : '';
      if (res.changed === false) toast(`「${host}」续签命令已执行，但证书到期时间未变化，请检查服务器续签日志`, true);
      else toast(`「${host}」续签成功${days}`);
    } catch (err) {
      toast(err.message || '续签失败', true);
    } finally {
      await loadCert().catch(() => {
        btn.disabled = false;
        btn.textContent = '一键续签';
      });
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
    $('#siteAvatarInput').value = settings.site_avatar || '';
    $('#siteRssInput').value = settings.site_rss || '';
    $('#siteCoverInput').value = settings.site_cover || '';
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
          site_avatar: $('#siteAvatarInput').value.trim(),
          site_rss: $('#siteRssInput').value.trim(),
          site_cover: $('#siteCoverInput').value.trim(),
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
      loadFriends();
    } catch (err) {
      toast(err.message, true);
    } finally {
      btn.disabled = false;
      btn.textContent = '保存设置';
    }
  });

  // ---------- 博客接入代码 ----------

  // 轻量 HTML 代码高亮：标签 / 属性 / 字符串 / 标点分色，纯文本 URL 按字符串处理
  function highlightSnippet(src) {
    const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    if (src.indexOf('<') === -1) return '<span class="tk-str">' + esc(src) + '</span>';
    let out = esc(src);
    out = out.replace(/([a-zA-Z][\w-]*)(=)("[^"]*")/g,
      '<span class="tk-attr">$1</span><span class="tk-p">$2</span><span class="tk-str">$3</span>');
    out = out.replace(/(&lt;\/?)([a-zA-Z][\w-]*)/g,
      '<span class="tk-p">$1</span><span class="tk-tag">$2</span>');
    out = out.replace(/(\/)?&gt;/g, '<span class="tk-p">$1&gt;</span>');
    return out;
  }

  function renderSnippets() {
    const base = location.origin;
    const code = {
      snipDot: `<script src="${base}/status.js"></script>`,
      snipImg: `<a href="${base}/"><img src="${base}/dot.svg" alt="所有业务正常"></a>`,
      snipIframe: `<iframe src="${base}/?embed=1" loading="lazy"
  style="width:100%;height:460px;border:0;border-radius:12px"></iframe>`,
      snipEngage: `<script src="${base}/e.js" data-server="${base}" defer></script>`,
      tfSnippet: `<script src="${base}/t.js" data-server="${base}" data-results-selector=".search-result" defer><` + `/script>`,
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
  data-title="申请友情链接"
  data-note="先把我加上，再来提交，我看到会尽快回访"></div>`,
      snipApplyPage: `${base}/apply`,
      snipFriends: `${base}/api/e/friends.json`,
    };
    for (const [id, text] of Object.entries(code)) {
      const el = document.getElementById(id);
      if (el) el.innerHTML = highlightSnippet(text);
    }
  }

  document.addEventListener('click', async (e) => {
    const embedTab = e.target.closest('[data-embed-tab]');
    if (embedTab) {
      const key = embedTab.dataset.embedTab;
      document.querySelectorAll('[data-embed-tab]').forEach((btn) => {
        const on = btn === embedTab;
        btn.classList.toggle('on', on);
        btn.classList.toggle('is-active', on);
        btn.setAttribute('aria-selected', on ? 'true' : 'false');
      });
      document.querySelectorAll('[data-embed-pane]').forEach((pane) => {
        pane.hidden = pane.dataset.embedPane !== key;
      });
      return;
    }

    const btn = e.target.closest('[data-copy]');
    if (!btn) return;
    const codeEl = document.getElementById(btn.dataset.copy);
    if (!codeEl) return;
    const text = codeEl.textContent;
    const fallbackCopy = () => {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      return ok;
    };
    try {
      let ok = false;
      if (navigator.clipboard && window.isSecureContext) {
        try {
          await navigator.clipboard.writeText(text);
          ok = true;
        } catch {
          ok = fallbackCopy();
        }
      } else {
        ok = fallbackCopy();
      }
      toast(ok ? '已复制到剪贴板' : '复制失败，请手动选中复制', !ok);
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
