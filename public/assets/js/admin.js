'use strict';

(() => {
  const { $, esc, fmtNum, toast, showLogin, api, pad2, uiConfirm, uiPrompt } = window.BmAdminShared;
  const STATUS_TEXT = { up: '正常', slow: '较慢', down: '异常', pending: '待检测', maintenance: '维护中' };
  let monitors = [];
  let discoveryInfo = null;

  // ---------- sidebar navigation ----------
  const PANELS = {
    monitors: { title: '项目监控', desc: '添加、分组并查看各项服务的实时可用性' },
    stats: { title: '点赞互动', desc: '只负责点赞互动统计：赞、收藏、有用、没用与文章互动明细' },
    traffic: { title: '流量概览', desc: '负责全站流量统计：站点浏览与访客、搜索词监控、关键词词库、会话与访问明细' },
    friends: { title: '友链巡检', desc: '添加、检测友情链接，并对外输出友链数据' },
    moments: { title: '朋友动态', desc: '只负责调用友情链接博客的网站内容，聚合成朋友动态' },
    maintenance: { title: '计划维护', desc: '维护期内照常检测，但不再告警，也不计入可用率' },
    notify: { title: '邮件通知', desc: '设置收件邮箱与 SMTP，站点异常、恢复、证书到期和每日流量日报都会发到这个邮箱' },
    cert: { title: '证书到期', desc: 'HTTPS 证书巡检、到期提醒与一键续签；同一域名只查一次，续期后自动重置' },
    indexpush: { title: '收录提交', desc: '新文章自动提交搜索引擎收录：定时读 sitemap，发现新文章推送百度与 IndexNow' },
    report: { title: '运营周报', desc: '每周汇总流量、热门文章、互动与异常，发到已配置的通知渠道' },
    settings: { title: '站点设置', desc: '程序站点信息、友链名片、统计开关与告警策略' },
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
    indexpush: '<path d="M21 3 10.5 13.5" /><path d="M21 3l-6.5 18-4-8.5L2 8.5 21 3Z" />',
    report: '<rect x="3.5" y="4" width="17" height="16" rx="2.5" /><path d="M8 16v-4M12 16V8M16 16v-6" />',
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

  const CONTENT_PANELS = ['indexpush', 'report'];

  function activatePanel(name, opts = {}) {
    // 兼容旧书签 #content：内容自动化拆分后落到「收录提交」
    if (name === 'content') {
      name = 'indexpush';
      if (location.hash === '#content') history.replaceState(null, '', '#indexpush');
    }
    // 兼容旧书签 #friendinspect：统一落到「友链巡检」（friends）面板
    if (name === 'friendinspect') {
      name = 'friends';
      if (location.hash === '#friendinspect') history.replaceState(null, '', '#friends');
    }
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
    // 收录提交 / 友链巡检 / 运营周报：独立面板，仍由独立脚本承载
    if (CONTENT_PANELS.includes(key) && window.BmContentAdmin) window.BmContentAdmin.show(key);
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
    let name = location.hash.replace(/^#/, '');
    if (name === 'content') {
      name = 'indexpush';
      history.replaceState(null, '', '#indexpush');
    }
    if (name === 'friendinspect') {
      name = 'friends';
      history.replaceState(null, '', '#friends');
    }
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
      loadMomentsBanner(),
      loadMomentsStyle(),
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
      if (!await uiConfirm(message)) return;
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
    if (!await uiConfirm('确认清空所有统计数据？赞、收藏、有用、没用与全站浏览、访客都会归零，且无法恢复。')) return;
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
  const FRIEND_ABN_ORDER = ['无法访问', '未互链', '证书临期', 'RSS 抓取失败'];
  let friendFilter = 'all';
  let friendListTotal = 0;
  let friendInspect = null;
  let inspectThreshold = 14;

  /** 已通过友情链接的异常项：无法访问 / 未互链 / 证书临期 / RSS 抓取失败（与巡检口径一致，未检测不算异常） */
  function friendIssues(f) {
    if (f.status !== 'approved') return [];
    const items = [];
    if (f.site_state === 'down') {
      items.push({ key: 'down', label: '无法访问', text: `无法访问${f.site_error ? '：' + f.site_error : ''}` });
    }
    if (f.site_state === 'ok' && f.mutual === 0) {
      items.push({ key: 'unlinked', label: '未互链', text: '首页和友链页没有找到本站链接' });
    }
    const days = f.cert_days;
    if (days != null && Number.isFinite(Number(days)) && Number(days) <= inspectThreshold) {
      items.push({
        key: 'cert',
        label: '证书临期',
        text: Number(days) < 0 ? `HTTPS 证书已过期 ${Math.abs(Number(days))} 天` : `HTTPS 证书仅剩 ${Number(days)} 天`,
      });
    }
    if (f.feed_state === 'error') {
      items.push({ key: 'feed', label: 'RSS 抓取失败', text: 'RSS 抓取失败' });
    }
    return items;
  }

  function certTag(f) {
    if (f.cert_days == null) return '<span class="sgt-fhint" title="非 HTTPS 或未读到证书">—</span>';
    const days = Number(f.cert_days);
    const title = f.cert_expires_at ? `到期：${fmtDate(f.cert_expires_at)}` : '';
    if (days < 0) return sgtTag(`已过期 ${Math.abs(days)} 天`, '#dc2626', title);
    if (days <= inspectThreshold) return sgtTag(`剩余 ${days} 天`, '#d97706', title);
    return sgtTag(`剩余 ${days} 天`, '#16a34a', title);
  }

  /** 首页响应耗时：<500ms 快（绿）、<1500ms 一般（橙）、更慢（红） */
  function speedTag(f) {
    const raw = f.speed_ms;
    if (raw == null || !Number.isFinite(Number(raw))) {
      return '<span class="sgt-fhint" title="还没测过速，点行内「测速」或工具条「全部测速」">—</span>';
    }
    const ms = Math.max(0, Math.round(Number(raw)));
    const color = ms < 500 ? '#16a34a' : ms < 1500 ? '#d97706' : '#dc2626';
    const level = ms < 500 ? '快' : ms < 1500 ? '一般' : '慢';
    const when = f.speed_at ? ` · ${fmtTime(f.speed_at)} 测速` : '';
    return sgtTag(`${ms} ms`, color, `首页响应 ${ms} ms（${level}）${when}`);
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
      const [data, ins, wall] = await Promise.all([
        api('/api/admin/friends'),
        api('/api/admin/friend-inspect').catch(() => null),
        api('/api/admin/friends/wall').catch(() => null),
      ]);
      friends = data.links || [];
      pendingUpdates = data.updates || [];
      friendSiteUrl = String(data.siteUrl || '').trim();
      friendInspect = ins || null;
      const cfg = (ins && ins.config) || {};
      inspectThreshold = Number(cfg.cert_alert_days) > 0 ? Number(cfg.cert_alert_days) : 14;
      const siteHint = $('#friendSiteHint');
      if (siteHint) siteHint.hidden = !!friendSiteUrl;
      renderFriendStats(data.stats || {});
      renderInspectCard(ins);
      renderWallCard(wall);
      renderFriends();
    } catch (err) {
      toast(err.message, true);
    }
  }

  // 友链墙分组标准（后台可改，默认阶梯与 server/friends.js 的 WALL_DEFAULT 保持一致）
  const FRIEND_WALL_DEFAULT = {
    tiers: [
      { min: 20, name: '生产队的驴', emoji: '🐴', desc: '劳模级更新，值得常来' },
      { min: 10, name: '稳定输出中', emoji: '⚙️', desc: '稳定产出，内容常新' },
      { min: 5, name: '间歇性发作', emoji: '⚡', desc: '灵感来了就更一篇' },
      { min: 1, name: '诈尸式更新', emoji: '🧟', desc: '常年潜水，偶尔冒泡' },
      { min: 0, name: '已金盆洗手', emoji: '🧼', desc: '已经封笔，江湖再见' },
    ],
    roam: '周游列国中',
    roam_emoji: '🌍',
    roam_desc: '暂时取不到 RSS，去向成谜',
    hole_emoji: '👻',
    hole_days: 7,
    hero_kicker: '友情链接',
    hero_title: '与数百名博主无限进步',
    hero_random_text: '随机访问',
    hero_apply_text: '申请友链',
    hero_apply_icon: '',
    hero_apply_url: '#bf-apply',
    hero_avatars: true,
    hero_bg: '',
  };

  // 头图背景图：'' = 内置默认图，'none' = 不用背景图，其余为图片链接或站内路径
  const WALL_BG_DEFAULT_SRC = '/assets/images/friends-hero.jpg';
  let wallHeroBgDraft = '';

  function wallBgPreviewSrc(value) {
    const v = String(value == null ? '' : value).trim();
    if (!v || v === 'none') return '';
    if (/^https?:\/\//i.test(v)) return v;
    return v.charAt(0) === '/' ? v : `/${v}`;
  }

  function setWallBgThumb(el, src) {
    if (!el) return;
    if (src) {
      el.style.backgroundImage = `url("${String(src).replace(/["\\]/g, '\\$&')}")`;
      el.classList.remove('is-none');
    } else {
      el.style.backgroundImage = '';
      el.classList.add('is-none');
    }
  }

  function updateWallBgRow() {
    const thumb = $('#wallBgThumb');
    const now = $('#wallBgNow');
    const v = wallHeroBgDraft;
    if (v === 'none') {
      setWallBgThumb(thumb, '');
      if (now) {
        now.textContent = '不使用背景图';
        now.title = '';
      }
    } else if (!v) {
      setWallBgThumb(thumb, WALL_BG_DEFAULT_SRC);
      if (now) {
        now.textContent = '内置默认背景（风景插画）';
        now.title = '';
      }
    } else {
      setWallBgThumb(thumb, wallBgPreviewSrc(v));
      if (now) {
        now.textContent = v;
        now.title = v;
      }
    }
  }

  function renderWallCard(cfg) {
    const box = $('#wallTiers');
    if (!box) return;
    const src =
      cfg && Array.isArray(cfg.tiers) && cfg.tiers.length === FRIEND_WALL_DEFAULT.tiers.length
        ? cfg
        : FRIEND_WALL_DEFAULT;
    box.innerHTML = src.tiers
      .map((t, i) => {
        const last = i === src.tiers.length - 1;
        const emoji = String(t.emoji == null ? '' : t.emoji).trim() || FRIEND_WALL_DEFAULT.tiers[i].emoji;
        const desc = String(t.desc == null ? FRIEND_WALL_DEFAULT.tiers[i].desc : t.desc);
        return (
          `<div class="wall-row wall-tier">` +
          `<span class="wall-c-tier">第 ${i + 1} 档</span>` +
          `<span class="wall-c-min"><input type="number" id="wallMin${i}" min="0" max="9999" step="1" value="${Math.max(0, Math.round(Number(t.min) || 0))}"${last ? ' readonly title="第 5 档是兜底，固定 0 篇"' : ''}><em>篇</em></span>` +
          `<input type="text" id="wallEmoji${i}" class="wall-emoji" maxlength="16" value="${esc(emoji)}" placeholder="图标" aria-label="第 ${i + 1} 档图标">` +
          `<input type="text" id="wallName${i}" maxlength="20" value="${esc(String(t.name || ''))}" placeholder="组名" aria-label="第 ${i + 1} 档组名">` +
          `<input type="text" id="wallDesc${i}" class="wall-desc" maxlength="40" value="${esc(desc)}" placeholder="留空不显示" aria-label="第 ${i + 1} 档副文案">` +
          `</div>`
        );
      })
      .join('');
    const roamEmoji = String(src.roam_emoji == null ? '' : src.roam_emoji).trim() || FRIEND_WALL_DEFAULT.roam_emoji;
    const roamDesc = String(src.roam_desc == null ? FRIEND_WALL_DEFAULT.roam_desc : src.roam_desc);
    if ($('#wallRoam')) $('#wallRoam').value = src.roam || FRIEND_WALL_DEFAULT.roam;
    if ($('#wallRoamEmoji')) $('#wallRoamEmoji').value = roamEmoji;
    if ($('#wallRoamDesc')) $('#wallRoamDesc').value = roamDesc;
    if ($('#wallHoleEmoji')) $('#wallHoleEmoji').value = String(src.hole_emoji == null ? '' : src.hole_emoji).trim() || FRIEND_WALL_DEFAULT.hole_emoji;
    if ($('#wallHoleDays')) $('#wallHoleDays').value = Number(src.hole_days) || FRIEND_WALL_DEFAULT.hole_days;
    if ($('#wallHeroKicker')) $('#wallHeroKicker').value = src.hero_kicker == null ? FRIEND_WALL_DEFAULT.hero_kicker : src.hero_kicker;
    if ($('#wallHeroTitle')) $('#wallHeroTitle').value = src.hero_title == null ? FRIEND_WALL_DEFAULT.hero_title : src.hero_title;
    if ($('#wallHeroRandomText')) $('#wallHeroRandomText').value = src.hero_random_text == null ? FRIEND_WALL_DEFAULT.hero_random_text : src.hero_random_text;
    if ($('#wallHeroApplyText')) $('#wallHeroApplyText').value = src.hero_apply_text == null ? FRIEND_WALL_DEFAULT.hero_apply_text : src.hero_apply_text;
    if ($('#wallHeroApplyIcon')) $('#wallHeroApplyIcon').value = src.hero_apply_icon == null ? '' : src.hero_apply_icon;
    if ($('#wallHeroApplyUrl')) $('#wallHeroApplyUrl').value = src.hero_apply_url == null ? FRIEND_WALL_DEFAULT.hero_apply_url : src.hero_apply_url;
    if ($('#wallHeroAvatars')) $('#wallHeroAvatars').checked = src.hero_avatars !== false;
    wallHeroBgDraft = src.hero_bg == null ? '' : String(src.hero_bg).trim();
    updateWallBgRow();
  }

  function collectWallForm() {
    const tiers = [];
    for (let i = 0; i < FRIEND_WALL_DEFAULT.tiers.length; i += 1) {
      tiers.push({
        min: Number($(`#wallMin${i}`) ? $(`#wallMin${i}`).value : 0),
        name: String($(`#wallName${i}`) ? $(`#wallName${i}`).value : '').trim(),
        emoji: String($(`#wallEmoji${i}`) ? $(`#wallEmoji${i}`).value : '').trim(),
        desc: String($(`#wallDesc${i}`) ? $(`#wallDesc${i}`).value : '').trim(),
      });
    }
    return {
      tiers,
      roam: String($('#wallRoam') ? $('#wallRoam').value : '').trim(),
      roam_emoji: String($('#wallRoamEmoji') ? $('#wallRoamEmoji').value : '').trim(),
      roam_desc: String($('#wallRoamDesc') ? $('#wallRoamDesc').value : '').trim(),
      hole_emoji: String($('#wallHoleEmoji') ? $('#wallHoleEmoji').value : '').trim(),
      hole_days: Number($('#wallHoleDays') ? $('#wallHoleDays').value : 7) || 7,
      hero_kicker: String($('#wallHeroKicker') ? $('#wallHeroKicker').value : '').trim(),
      hero_title: String($('#wallHeroTitle') ? $('#wallHeroTitle').value : '').trim(),
      hero_random_text: String($('#wallHeroRandomText') ? $('#wallHeroRandomText').value : '').trim(),
      hero_apply_text: String($('#wallHeroApplyText') ? $('#wallHeroApplyText').value : '').trim(),
      hero_apply_icon: String($('#wallHeroApplyIcon') ? $('#wallHeroApplyIcon').value : '').trim(),
      hero_apply_url: String($('#wallHeroApplyUrl') ? $('#wallHeroApplyUrl').value : '').trim(),
      hero_avatars: !!($('#wallHeroAvatars') && $('#wallHeroAvatars').checked),
      hero_bg: wallHeroBgDraft,
    };
  }

  async function saveWallConfig(cfg, okMsg) {
    const saved = await api('/api/admin/friends/wall', { method: 'PUT', body: cfg });
    renderWallCard(saved);
    toast(okMsg);
  }

  // 朋友圈 Banner（后台「朋友动态」页，在线 /moments 页面顶部头图）
  const MOMENTS_BANNER_DEFAULT = {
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
  };
  let mbBgDraft = '';
  const MOMENTS_BG_DEFAULT_SRC = '/assets/images/moments-banner.jpg';

  function updateMbBgRow() {
    const thumb = $('#mbBgThumb');
    const now = $('#mbBgNow');
    const v = mbBgDraft;
    if (v === 'none') {
      setWallBgThumb(thumb, '');
      if (now) {
        now.textContent = '不使用背景图';
        now.title = '';
      }
    } else if (!v) {
      setWallBgThumb(thumb, MOMENTS_BG_DEFAULT_SRC);
      if (now) {
        now.textContent = '内置默认壁纸（云海与飞龙）';
        now.title = '';
      }
    } else {
      setWallBgThumb(thumb, wallBgPreviewSrc(v));
      if (now) {
        now.textContent = v;
        now.title = v;
      }
    }
  }

  function renderMomentsBanner(cfg) {
    const src = cfg && typeof cfg === 'object' ? cfg : MOMENTS_BANNER_DEFAULT;
    if ($('#mbKicker')) $('#mbKicker').value = src.kicker == null ? MOMENTS_BANNER_DEFAULT.kicker : src.kicker;
    if ($('#mbTitle')) $('#mbTitle').value = src.title == null ? MOMENTS_BANNER_DEFAULT.title : src.title;
    if ($('#mbDesc')) $('#mbDesc').value = src.desc == null ? MOMENTS_BANNER_DEFAULT.desc : src.desc;
    if ($('#mbBtnText')) $('#mbBtnText').value = src.button_text == null ? MOMENTS_BANNER_DEFAULT.button_text : src.button_text;
    if ($('#mbBtnIcon')) $('#mbBtnIcon').value = src.button_icon == null ? '' : src.button_icon;
    if ($('#mbBtnUrl')) $('#mbBtnUrl').value = src.button_url == null ? MOMENTS_BANNER_DEFAULT.button_url : src.button_url;
    if ($('#mbFishingTitle')) $('#mbFishingTitle').value = src.fishing_title == null ? MOMENTS_BANNER_DEFAULT.fishing_title : src.fishing_title;
    if ($('#mbFishingMoreText')) $('#mbFishingMoreText').value = src.fishing_more_text == null ? MOMENTS_BANNER_DEFAULT.fishing_more_text : src.fishing_more_text;
    if ($('#mbFishingMoreUrl')) $('#mbFishingMoreUrl').value = src.fishing_more_url == null ? MOMENTS_BANNER_DEFAULT.fishing_more_url : src.fishing_more_url;
    if ($('#mbPondTitle')) $('#mbPondTitle').value = src.pond_title == null ? MOMENTS_BANNER_DEFAULT.pond_title : src.pond_title;
    mbBgDraft = src.bg == null ? '' : String(src.bg).trim();
    updateMbBgRow();
  }

  function collectMomentsBanner() {
    return {
      kicker: String($('#mbKicker') ? $('#mbKicker').value : '').trim(),
      title: String($('#mbTitle') ? $('#mbTitle').value : '').trim(),
      desc: String($('#mbDesc') ? $('#mbDesc').value : '').trim(),
      button_text: String($('#mbBtnText') ? $('#mbBtnText').value : '').trim(),
      button_icon: String($('#mbBtnIcon') ? $('#mbBtnIcon').value : '').trim(),
      button_url: String($('#mbBtnUrl') ? $('#mbBtnUrl').value : '').trim(),
      fishing_title: String($('#mbFishingTitle') ? $('#mbFishingTitle').value : '').trim(),
      fishing_more_text: String($('#mbFishingMoreText') ? $('#mbFishingMoreText').value : '').trim(),
      fishing_more_url: String($('#mbFishingMoreUrl') ? $('#mbFishingMoreUrl').value : '').trim(),
      pond_title: String($('#mbPondTitle') ? $('#mbPondTitle').value : '').trim(),
      bg: mbBgDraft,
    };
  }

  async function saveMomentsBanner(cfg, okMsg) {
    const saved = await api('/api/admin/moments/banner', { method: 'PUT', body: cfg });
    renderMomentsBanner(saved);
    toast(okMsg);
  }

  // ---------- 头图背景图修改弹窗（友链墙头图 / 朋友圈 Banner 共用） ----------
  let bgModalMode = 'wall';
  let wallBgPreviewSeq = 0;
  const WALL_BG_EMPTY_TEXT = '不使用背景图，头图显示为白底渐变卡片';

  function wallBgError(msg) {
    const box = $('#wallBgError');
    if (!box) return;
    box.hidden = !msg;
    box.textContent = msg || '';
  }

  function syncWallBgPreview() {
    const none = !!($('#wallBgNone') && $('#wallBgNone').checked);
    const url = String($('#wallBgUrl') ? $('#wallBgUrl').value : '').trim();
    const img = $('#wallBgPreviewImg');
    const empty = $('#wallBgPreviewEmpty');
    const loading = $('#wallBgPreviewLoading');
    const src = none ? '' : wallBgPreviewSrc(url) || (bgModalMode === 'moments' ? MOMENTS_BG_DEFAULT_SRC : WALL_BG_DEFAULT_SRC);
    const seq = (wallBgPreviewSeq += 1);
    if (loading) loading.hidden = true;
    if (!src) {
      if (img) {
        img.hidden = true;
        img.removeAttribute('src');
      }
      if (empty) {
        empty.textContent = WALL_BG_EMPTY_TEXT;
        empty.hidden = false;
      }
      return;
    }
    if (empty) empty.hidden = true;
    if (!img) return;
    if (loading) loading.hidden = false;
    img.hidden = true;
    img.onload = () => {
      if (seq !== wallBgPreviewSeq) return;
      if (loading) loading.hidden = true;
      img.hidden = false;
    };
    img.onerror = () => {
      if (seq !== wallBgPreviewSeq) return;
      if (loading) loading.hidden = true;
      img.hidden = true;
      if (empty) {
        empty.textContent = '图片加载失败，请检查地址是否可以公开访问';
        empty.hidden = false;
      }
    };
    img.src = src;
  }

  function openWallBgModal(mode) {
    const modal = $('#wallBgModal');
    if (!modal) return;
    bgModalMode = mode === 'moments' ? 'moments' : 'wall';
    const isMoments = bgModalMode === 'moments';
    const current = isMoments ? mbBgDraft : wallHeroBgDraft;
    if ($('#wallBgTitle')) $('#wallBgTitle').textContent = isMoments ? '修改朋友圈 Banner 背景图' : '修改头图背景图';
    if ($('#wallBgSub')) {
      $('#wallBgSub').textContent = isMoments
        ? '朋友圈 Banner 整块（小字 + 大标题 + 副文案 + 按钮）铺这张图，宽幅横图效果最好；确定后记得点卡片右上角「保存设置」'
        : '头图整块（标题 + 按钮 + 头像走马灯）铺这张图，宽幅横图效果最好；确定后记得点卡片右上角「保存设置」';
    }
    if ($('#wallBgUrl')) $('#wallBgUrl').value = current && current !== 'none' ? current : '';
    if ($('#wallBgNone')) $('#wallBgNone').checked = current === 'none';
    if ($('#wallBgFile')) $('#wallBgFile').value = '';
    if ($('#wallBgUploadHint')) $('#wallBgUploadHint').textContent = '支持 JPG / PNG / WebP，自动压缩到 1920px 宽以内';
    wallBgError('');
    modal.hidden = false;
    syncWallBgPreview();
  }

  function closeWallBgModal() {
    const modal = $('#wallBgModal');
    if (modal) modal.hidden = true;
  }

  function compressWallBg(file) {
    return new Promise((resolve, reject) => {
      if (!/^image\/(jpeg|png|webp)$/i.test(file.type)) return reject(new Error('只支持 JPG / PNG / WebP 图片'));
      if (file.size > 20 * 1024 * 1024) return reject(new Error('图片太大（超过 20MB），请先压缩后再上传'));
      const objectUrl = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        try {
          const scale = img.naturalWidth > 1920 ? 1920 / img.naturalWidth : 1;
          const w = Math.max(1, Math.round(img.naturalWidth * scale));
          const h = Math.max(1, Math.round(img.naturalHeight * scale));
          const canvas = document.createElement('canvas');
          canvas.width = w;
          canvas.height = h;
          const ctx = canvas.getContext('2d');
          ctx.fillStyle = '#fff';
          ctx.fillRect(0, 0, w, h);
          ctx.drawImage(img, 0, 0, w, h);
          canvas.toBlob(
            (blob) => {
              URL.revokeObjectURL(objectUrl);
              if (blob) resolve(blob);
              else reject(new Error('图片处理失败，请换一张试试'));
            },
            'image/jpeg',
            0.86
          );
        } catch (err) {
          URL.revokeObjectURL(objectUrl);
          reject(err);
        }
      };
      img.onerror = () => {
        URL.revokeObjectURL(objectUrl);
        reject(new Error('无法读取这张图片，请换一张试试'));
      };
      img.src = objectUrl;
    });
  }

  async function uploadWallBgFile(file) {
    const hint = $('#wallBgUploadHint');
    const pick = $('#wallBgPickBtn');
    const oldHint = hint ? hint.textContent : '';
    if (pick) pick.disabled = true;
    if (hint) hint.textContent = '正在压缩并上传…';
    wallBgError('');
    try {
      const blob = await compressWallBg(file);
      const uploadUrl = bgModalMode === 'moments' ? '/api/admin/moments/banner/bg' : '/api/admin/friends/wall/hero-bg';
      const data = await api(uploadUrl, { method: 'POST', body: blob });
      if ($('#wallBgUrl')) $('#wallBgUrl').value = data.url || '';
      if ($('#wallBgNone')) $('#wallBgNone').checked = false;
      if (hint) {
        hint.textContent = `已上传（${Math.max(1, Math.round((data.bytes || blob.size) / 1024))} KB），点「确定」后再点右上角「保存设置」生效`;
      }
      syncWallBgPreview();
    } catch (err) {
      if (hint) hint.textContent = oldHint;
      wallBgError(err.message || '上传失败');
    } finally {
      if (pick) pick.disabled = false;
    }
  }

  function applyWallBgModal() {
    const none = !!($('#wallBgNone') && $('#wallBgNone').checked);
    const url = String($('#wallBgUrl') ? $('#wallBgUrl').value : '').trim();
    if (!none && url) {
      if (/\s/.test(url) || !/^(https?:\/\/|\/)[^\s]+$/i.test(url)) {
        wallBgError('图片地址需以 http(s):// 或 / 开头，且不能包含空格');
        return;
      }
      if (url.length > 600) {
        wallBgError('图片地址不能超过 600 个字符');
        return;
      }
    }
    const value = none ? 'none' : url;
    if (bgModalMode === 'moments') {
      mbBgDraft = value;
      updateMbBgRow();
    } else {
      wallHeroBgDraft = value;
      updateWallBgRow();
    }
    closeWallBgModal();
    toast(value === 'none' ? '已设为不使用背景图，记得点「保存设置」' : '背景图已更新，记得点「保存设置」生效');
  }

  function fmtTime(ts) {
    if (!ts) return '—';
    const d = new Date(Number(ts));
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(
      d.getHours()
    ).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  }

  function renderInspectCard(ins) {
    const cfg = (ins && ins.config) || {};
    const last = ins && ins.last;
    if ($('#insEnabled')) $('#insEnabled').checked = cfg.enabled !== false;
    const hoursSel = $('#insHours');
    if (hoursSel) hoursSel.value = String([6, 12, 24, 72, 168].includes(Number(cfg.hours)) ? Number(cfg.hours) : 24);
    if ($('#insCertDays')) $('#insCertDays').value = cfg.cert_alert_days || 14;
    const hint = $('#insLastHint');
    if (!hint) return;
    const parts = [];
    if (last) {
      if (last.ok) {
        parts.push(
          `${fmtTime(last.at)} 巡检 ${last.checked || 0} 个：无法访问 ${last.down || 0} 个，新异常 ${last.new_issues || 0} 个` +
            (last.recovered ? `，恢复 ${last.recovered} 项` : '')
        );
        if (last.new_issues) {
          parts.push(
            last.notify_error
              ? `通知失败：${last.notify_error}`
              : last.notified
                ? `已通知 ${last.notified} 个渠道`
                : '未配置通知渠道'
          );
        }
      } else {
        parts.push(`上次巡检失败：${last.error || '未知错误'}`);
      }
    } else {
      parts.push(cfg.enabled !== false ? `开启后每 ${cfg.hours || 24} 小时自动巡检一次` : '自动巡检已关闭，可手动点「立即巡检」');
    }
    if (!friends.some((f) => f.status === 'approved')) parts.push('还没有已通过的友链');
    hint.textContent = parts.join(' · ');
  }

  function renderFriendStats(stats) {
    const approved = friends.filter((f) => f.status === 'approved');
    const down = approved.filter((f) => f.site_state === 'down').length;
    const unlinked = approved.filter((f) => f.site_state === 'ok' && f.mutual === 0).length;
    const certExpiring = approved.filter(
      (f) => f.cert_days != null && Number.isFinite(Number(f.cert_days)) && Number(f.cert_days) <= inspectThreshold
    ).length;
    const cell = ([label, value, tone]) =>
      `<div class="sgt-kpi"><div class="sgt-kpi-name">${label}</div><div class="sgt-kpi-val${
        tone ? ' is-' + tone : ''
      }">${fmtNum(value)}</div></div>`;
    const linkStats = $('#friendStats');
    if (linkStats) {
      linkStats.innerHTML = [
        ['待审核', stats.pending || 0],
        ['待更新', stats.updates || 0],
        ['已通过', stats.approved || 0],
        ['无法访问', down, down ? 'down' : ''],
        ['未互链', unlinked, unlinked ? 'warn' : ''],
        ['证书临期', certExpiring, certExpiring ? 'warn' : ''],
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
      const issues = friendIssues(f);
      if (issues.length) {
        counts.abnormal += 1;
        abnormalSet.add(f);
        for (const it of issues) reasonCounts[it.label] = (reasonCounts[it.label] || 0) + 1;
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
          ? '<tr><td colspan="9" class="table-empty">还没有友情链接，点右上角「添加友情链接」开始</td></tr>'
          : friendFilter === 'abnormal'
            ? '<tr><td colspan="9" class="table-empty">没有异常的友情链接，状态都正常</td></tr>'
            : '<tr><td colspan="9" class="table-empty">当前筛选下没有友情链接</td></tr>';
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

        const siteNote =
          f.site_state === 'ok' && f.site_error
            ? `<div class="friend-site-note" title="${esc(f.site_error)}">${esc(f.site_error)}</div>`
            : '';
        const site =
          f.site_state === 'ok'
            ? sgtTag('可访问', '#16a34a', f.site_error || '') + siteNote
            : f.site_state === 'down'
              ? sgtTag('无法访问', '#dc2626', f.site_error || '')
              : sgtTag('未检测', '#94a3b8');
        const downNote =
          f.status === 'approved' && f.site_state === 'down' && f.down_since
            ? `<div style="font-size:11.5px;color:#dc2626;margin-top:3px">已失联 ${Math.max(
                1,
                Math.ceil((Date.now() - Number(f.down_since)) / 86400000)
              )} 天</div>`
            : '';
        const metaLine = [f.group_name && f.group_name !== '未分组' ? f.group_name : '', f.tag || '']
          .filter(Boolean)
          .join(' · ');
        const issues = friendIssues(f);
        const issueText = issues.map((i) => i.text).join('；');
        const issuesHtml = issues.length
          ? `<span class="content-issue" title="${esc(issueText)}">${esc(issueText)}</span>`
          : f.status === 'approved' && f.site_state
            ? '<span class="content-ok-text">正常</span>'
            : '<span class="content-ok-text">—</span>';

        const actions = [];
        if (f.status === 'pending') {
          actions.push('<button class="sgt-mini-btn sgt-mini-on" data-fact="approve">通过</button>');
          actions.push('<button class="sgt-mini-btn sgt-mini-danger" data-fact="reject">拒绝</button>');
        } else {
          if (f.status === 'rejected') {
            actions.push('<button class="sgt-mini-btn sgt-mini-on" data-fact="approve">通过</button>');
          } else {
            actions.push('<button class="sgt-mini-btn" data-fact="check">检测</button>');
            actions.push('<button class="sgt-mini-btn" data-fact="speed">测速</button>');
          }
          actions.push('<button class="sgt-mini-btn" data-fact="edit">编辑</button>');
          actions.push('<button class="sgt-mini-btn sgt-mini-danger" data-fact="del">删除</button>');
        }

        return `
          <tr data-fid="${f.id}">
            <td>
              <div class="sgt-kwcell"><b>${esc(f.name)}</b></div>
              <a class="sgt-url" href="${esc(f.url)}" target="_blank" rel="noopener">${esc(f.url)}</a>
              ${metaLine ? `<div class="sgt-fhint" style="margin:3px 0 0">${esc(metaLine)}</div>` : ''}
              ${downNote}
            </td>
            <td>${sgtTag(status.text, status.bg)}</td>
            <td>${site}</td>
            <td>${speedTag(f)}</td>
            <td>${mutual}</td>
            <td>${sgtTag(feed.text, feed.bg, f.feed_error || '')}</td>
            <td>${certTag(f)}</td>
            <td>${issuesHtml}</td>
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
          if (!await uiConfirm('确认用这条申请覆盖原友情链接？申请里没填的字段会保留原值。')) return;
          await api(`/api/admin/friends/updates/${uid}/apply`, { method: 'POST' });
          toast('已覆盖原友情链接');
        } else if (act === 'reject-upd') {
          if (!await uiConfirm('确认拒绝这条更新申请？原友情链接不受影响。')) return;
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
      const note = await uiPrompt(`拒绝「${link.name}」的申请，可以写一句理由（留空也行）`, {
        title: '拒绝友链申请',
        okText: '拒绝申请',
      });
      if (note === null) return;
      return reviewFriend(id, 'rejected', note.trim());
    }

    if (act === 'edit') return openFriendEditor(link);

    if (act === 'del') {
      if (!await uiConfirm(`确认删除「${link.name}」？他的友圈文章也会一起删掉。`)) return;
      try {
        await api(`/api/admin/friends/${id}`, { method: 'DELETE' });
        toast('已删除');
        await Promise.all([loadFriends(), loadMoments()]);
      } catch (err) {
        toast(err.message, true);
      }
      return;
    }

    if (act === 'speed') {
      const original = btn.textContent;
      btn.disabled = true;
      btn.textContent = '测速中…';
      try {
        const result = await api(`/api/admin/friends/${id}/speed`, { method: 'POST' });
        const item = result && Array.isArray(result.results) ? result.results[0] : null;
        if (result.busy) toast('已有测速正在进行，请稍候', true);
        else if (item && item.ok && item.speedMs != null) toast(`「${link.name}」首页响应 ${item.speedMs} ms`);
        else toast(`「${link.name}」测速失败：${(item && item.error) || '无法访问'}`, true);
        await loadFriends();
      } catch (err) {
        toast(err.message, true);
        btn.disabled = false;
        btn.textContent = original;
      }
      return;
    }

    if (act === 'check') {
      const original = btn.textContent;
      btn.disabled = true;
      btn.textContent = '检测中…';
      try {
        const result = await api(`/api/admin/friends/${id}/check`, { method: 'POST' });
        const siteMsg =
          result.site === 'ok'
            ? result.siteError
              ? `站点可访问（${result.siteError}）`
              : '站点可访问'
            : '站点无法访问';
        const mutualMsg = result.hostMissing
          ? '；未填写「站点网址」，互链未检测'
          : result.mutual === true
            ? '，已互链'
            : result.mutual === false
              ? '，未互链'
              : '';
        const speedMsg = result.speedMs != null ? `，响应 ${result.speedMs} ms` : '';
        if (result.error) toast(`${siteMsg}${mutualMsg}${speedMsg}；RSS：${result.error}`, true);
        else toast(`${siteMsg}${mutualMsg}${speedMsg}，抓到 ${result.posts} 篇`);
        await Promise.all([loadFriends(), loadMoments()]);
      } catch (err) {
        toast(err.message, true);
        btn.disabled = false;
        btn.textContent = original;
      }
    }
  });

  let inspectBusy = false;

  async function runInspect(btn) {
    if (inspectBusy) return;
    inspectBusy = true;
    const original = btn.textContent;
    btn.disabled = true;
    btn.textContent = '巡检中…';
    try {
      const res = await api('/api/admin/friend-inspect/run', { method: 'POST' });
      const r = res.result || {};
      if (r.busy) {
        toast('已有巡检正在进行，请稍候', true);
      } else if (!r.ok) {
        toast(r.error || '巡检失败', true);
      } else {
        const bits = [`检查 ${r.checked || 0} 个友链`];
        if (r.new_issues) {
          bits.push(`发现 ${r.new_issues} 个新异常`);
          bits.push(
            r.notify_error
              ? `通知失败：${r.notify_error}`
              : r.notified
                ? `已通知 ${r.notified} 个渠道`
                : '未配置通知渠道'
          );
        } else {
          bits.push('没有新异常');
        }
        if (r.recovered) bits.push(`恢复 ${r.recovered} 项`);
        toast(bits.join('，'));
      }
      await loadFriends();
    } catch (err) {
      toast(err.message, true);
    } finally {
      inspectBusy = false;
      btn.disabled = false;
      btn.textContent = original;
    }
  }

  $('#friendCheckAllBtn').addEventListener('click', (e) => runInspect(e.currentTarget));
  $('#insRunBtn').addEventListener('click', (e) => runInspect(e.currentTarget));

  let speedBusy = false;

  async function runSpeedAll(btn) {
    if (speedBusy) return;
    speedBusy = true;
    const original = btn.textContent;
    btn.disabled = true;
    btn.textContent = '测速中…';
    try {
      const res = await api('/api/admin/friends/speed', { method: 'POST' });
      if (res.busy) {
        toast('已有测速正在进行，请稍候', true);
      } else {
        const bits = [`已测速 ${res.total || 0} 个`];
        if (res.failed) bits.push(`失败 ${res.failed} 个`);
        const okList = (res.results || []).filter((r) => r.ok && r.speedMs != null);
        if (okList.length) {
          const fast = okList.filter((r) => r.speedMs < 500).length;
          const slow = okList.filter((r) => r.speedMs >= 1500).length;
          bits.push(`快 ${fast} 个`);
          if (slow) bits.push(`偏慢 ${slow} 个`);
        }
        toast(bits.join('，'));
      }
      await loadFriends();
    } catch (err) {
      toast(err.message, true);
    } finally {
      speedBusy = false;
      btn.disabled = false;
      btn.textContent = original;
    }
  }

  $('#friendSpeedAllBtn').addEventListener('click', (e) => runSpeedAll(e.currentTarget));

  $('#insSaveBtn').addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    try {
      await api('/api/admin/friend-inspect/config', {
        method: 'PUT',
        body: {
          enabled: $('#insEnabled').checked,
          hours: Number($('#insHours').value) || 24,
          cert_alert_days: Number($('#insCertDays').value) || 14,
        },
      });
      toast('巡检设置已保存');
      await loadFriends();
    } catch (err) {
      toast(err.message, true);
    } finally {
      btn.disabled = false;
    }
  });

  if ($('#wallSaveBtn')) {
    $('#wallSaveBtn').addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      btn.disabled = true;
      try {
        await saveWallConfig(collectWallForm(), '友链墙分组标准已保存');
      } catch (err) {
        toast(err.message, true);
      } finally {
        btn.disabled = false;
      }
    });
  }

  if ($('#wallResetBtn')) {
    $('#wallResetBtn').addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      btn.disabled = true;
      try {
        await saveWallConfig(FRIEND_WALL_DEFAULT, '已恢复默认分组标准');
      } catch (err) {
        toast(err.message, true);
      } finally {
        btn.disabled = false;
      }
    });
  }

  // 朋友圈 Banner 设置：保存 / 恢复默认 / 修改背景图
  if ($('#mbSaveBtn')) {
    $('#mbSaveBtn').addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      btn.disabled = true;
      try {
        await saveMomentsBanner(collectMomentsBanner(), '朋友圈 Banner 已保存');
      } catch (err) {
        toast(err.message, true);
      } finally {
        btn.disabled = false;
      }
    });
  }
  if ($('#mbResetBtn')) {
    $('#mbResetBtn').addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      btn.disabled = true;
      try {
        await saveMomentsBanner(MOMENTS_BANNER_DEFAULT, '已恢复默认朋友圈 Banner');
      } catch (err) {
        toast(err.message, true);
      } finally {
        btn.disabled = false;
      }
    });
  }
  if ($('#mbBgEditBtn')) $('#mbBgEditBtn').addEventListener('click', () => openWallBgModal('moments'));

  // 头图背景图修改弹窗：打开 / 预览 / 上传 / 恢复默认 / 确定
  if ($('#wallBgEditBtn')) $('#wallBgEditBtn').addEventListener('click', () => openWallBgModal('wall'));
  if ($('#wallBgModal')) {
    $('#wallBgModal').addEventListener('click', (e) => {
      if (e.target.closest('[data-wbclose]')) closeWallBgModal();
    });
  }
  document.addEventListener('keydown', (e) => {
    const modal = $('#wallBgModal');
    if (e.key === 'Escape' && modal && !modal.hidden) closeWallBgModal();
  });
  if ($('#wallBgUrl')) {
    $('#wallBgUrl').addEventListener('input', () => {
      wallBgError('');
      syncWallBgPreview();
    });
  }
  if ($('#wallBgNone')) {
    $('#wallBgNone').addEventListener('change', () => {
      wallBgError('');
      syncWallBgPreview();
    });
  }
  if ($('#wallBgPickBtn') && $('#wallBgFile')) {
    $('#wallBgPickBtn').addEventListener('click', () => $('#wallBgFile').click());
    $('#wallBgFile').addEventListener('change', (e) => {
      const file = e.target.files && e.target.files[0];
      e.target.value = '';
      if (file) uploadWallBgFile(file);
    });
  }
  if ($('#wallBgRestoreBtn')) {
    $('#wallBgRestoreBtn').addEventListener('click', () => {
      if ($('#wallBgUrl')) $('#wallBgUrl').value = '';
      if ($('#wallBgNone')) $('#wallBgNone').checked = false;
      wallBgError('');
      syncWallBgPreview();
      if ($('#wallBgUploadHint')) $('#wallBgUploadHint').textContent = '已选回内置默认背景，点「确定」后再点「保存设置」生效';
    });
  }
  if ($('#wallBgApplyBtn')) $('#wallBgApplyBtn').addEventListener('click', applyWallBgModal);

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
    $('#friendGroup').value = link ? link.group_name || '' : '';
    $('#friendTag').value = link ? link.tag || '' : '';
    $('#friendShot').value = link ? link.siteshot || '' : '';
    $('#friendColor').value = link ? link.color || '' : '';
    const groupList = $('#friendGroupList');
    if (groupList) {
      const groups = [...new Set(friends.map((f) => f.group_name).filter((g) => g && g !== '未分组'))];
      groupList.innerHTML = groups.map((g) => `<option value="${esc(g)}"></option>`).join('');
    }
    $('#friendEditor').hidden = false;
    document.body.style.overflow = 'hidden';
    setTimeout(() => $('#friendName').focus(), 60);
  }

  function closeFriendEditor() {
    $('#friendEditor').hidden = true;
    document.body.style.overflow = '';
  }

  $('#addFriendBtn').addEventListener('click', () => openFriendEditor());

  const friendExportBtn = $('#friendExportBtn');
  if (friendExportBtn) {
    friendExportBtn.addEventListener('click', () => {
      window.location.href = '/api/admin/friends/export?format=yml';
    });
  }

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
      group_name: $('#friendGroup').value.trim(),
      tag: $('#friendTag').value.trim(),
      siteshot: $('#friendShot').value.trim(),
      color: $('#friendColor').value.trim(),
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
          const ok = await uiConfirm(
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
      const ok = await uiConfirm(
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

  // 后台只做抓取结果预览：展示最新 5 篇（仅用于确认显示正常），完整时间线由博客前台的朋友动态组件渲染
  const MOMENT_PREVIEW_COUNT = 5;

  async function loadMomentsBanner() {
    try {
      renderMomentsBanner(await api('/api/admin/moments/banner'));
    } catch (err) {
      toast(err.message, true);
    }
  }

  // 列表样式（在线朋友圈页面「鱼塘」卡片流样式；第一项 card 为当前默认样式，第二项 list 为 thyuu 风格图文列表）
  const MOMENTS_LIST_STYLES = ['card', 'list'];

  function currentMomentsStyle() {
    const picked = document.querySelector('input[name="msStyle"]:checked');
    return picked && MOMENTS_LIST_STYLES.includes(picked.value) ? picked.value : 'card';
  }

  function applyMomentsStyle(style) {
    const val = MOMENTS_LIST_STYLES.includes(style) ? style : 'card';
    document.querySelectorAll('input[name="msStyle"]').forEach((el) => {
      el.checked = el.value === val;
    });
    return val;
  }

  async function loadMomentsStyle() {
    try {
      const data = await api('/api/admin/moments/style');
      applyMomentsStyle(data && data.style);
    } catch (err) {
      toast(err.message, true);
    }
  }

  if ($('#msSaveBtn')) {
    $('#msSaveBtn').addEventListener('click', async () => {
      try {
        const saved = await api('/api/admin/moments/style', { method: 'PUT', body: { style: currentMomentsStyle() } });
        applyMomentsStyle(saved && saved.style);
        toast('列表样式已保存');
      } catch (err) {
        toast(err.message, true);
      }
    });
  }

  async function loadMoments() {
    try {
      const data = await api(`/api/admin/moments?page=1&pageSize=${MOMENT_PREVIEW_COUNT}`);
      const posts = data.posts || [];
      renderMoments(posts);
      const total = Number(data.stats?.posts) || 0;
      const shown = Math.min(posts.length, MOMENT_PREVIEW_COUNT);
      $('#momentCount').textContent = total > shown ? `最新 ${fmtNum(shown)} 篇 · 共 ${fmtNum(total)} 篇` : `共 ${fmtNum(total)} 篇`;
    } catch (err) {
      toast(err.message, true);
    }
  }

  function renderMoments(posts) {
    const tbody = $('#momentRows');
    if (!posts.length) {
      tbody.innerHTML = '<tr><td colspan="8" class="table-empty">还没有抓到文章</td></tr>';
      return;
    }

    const safeHttp = (raw) => (/^https?:\/\//i.test(String(raw || '').trim()) ? String(raw).trim() : '');
    const briefDesc = (raw) => {
      const text = String(raw == null ? '' : raw).replace(/\s+/g, ' ').trim();
      if (!text) return '';
      const chars = Array.from(text);
      return chars.length > 12 ? chars.slice(0, 12).join('') + '…' : text;
    };
    tbody.innerHTML = posts
      .map((p) => {
        const name = (p.friend && p.friend.name) || '';
        const avatar = safeHttp(p.friend && p.friend.avatar);
        const url = safeHttp(p.url);
        const descFull = String(p.summary == null ? '' : p.summary).replace(/\s+/g, ' ').trim();
        const desc = briefDesc(p.summary);
        const initial = esc(name ? Array.from(name)[0] : '?');
        return `
        <tr data-mid="${p.id}">
          <td><span class="moment-ava-wrap" title="${esc(name)}"><b class="moment-ava-fallback">${initial}</b>${
            avatar ? `<img class="moment-ava" src="${esc(avatar)}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.remove()">` : ''
          }</span></td>
          <td><span class="moment-cover-wrap" title="文章图片"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="3"/><circle cx="9" cy="10" r="1.6"/><path d="M21 16l-5-5-8 8"/></svg><img class="moment-cover" src="/api/e/moments/cover?id=${encodeURIComponent(p.id)}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.remove()"></span></td>
          <td><a class="sgt-kw-link moment-title" href="${esc(url || '#')}" target="_blank" rel="noopener nofollow" title="${esc(p.title)}">${esc(p.title)}</a></td>
          <td class="moment-desc">${desc ? `<span title="${esc(descFull)}">${esc(desc)}</span>` : '<span class="moment-url-empty">—</span>'}</td>
          <td class="moment-url">${
            url ? `<a href="${esc(url)}" target="_blank" rel="noopener nofollow" title="${esc(url)}">${esc(url)}</a>` : '<span class="moment-url-empty">—</span>'
          }</td>
          <td>${esc(name)}</td>
          <td class="sgt-nowrap">${fmtDate(p.publishedAt)}</td>
          <td style="text-align:right"><button class="sgt-mini-btn sgt-mini-danger" data-mact="del">删除</button></td>
        </tr>`;
      })
      .join('');
  }

  $('#momentRows').addEventListener('click', async (e) => {
    const btn = e.target.closest('button[data-mact]');
    if (!btn) return;
    const tr = btn.closest('tr');
    const id = Number(tr.dataset.mid);
    if (!await uiConfirm('确认删除这条友圈文章？')) return;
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
        if (!await uiConfirm(`删除维护窗口「${win.title}」？`)) return;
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
    if (act === 'del' && !await uiConfirm(`删除渠道「${channel.name}」？`)) return;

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

  const CERT_WINDOW_DAYS = 90;
  const CERT_SVG = {
    lock: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5" y="10" width="14" height="10" rx="2.5"/><path d="M8 10V7.5a4 4 0 0 1 8 0V10"/></svg>',
    renew:
      '<svg class="i" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 11a8 8 0 1 0-2.3 6.3"/><path d="M20 4v7h-7"/></svg>',
    spin: '<svg class="i cert-spin" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M12 3a9 9 0 1 0 9 9" /></svg>',
  };

  let certData = null;
  let certBusyHost = '';
  let certRecheckHost = '';
  let certRenewHost = '';
  let certRenewReturnFocus = null;
  let certModalState = 'confirm';

  const certFmtDate = (ts) => {
    if (!ts) return '—';
    const d = new Date(ts);
    if (Number.isNaN(d.getTime())) return '—';
    return d.toLocaleDateString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit' });
  };
  const certFmtClock = (ts) => {
    if (!ts) return '';
    const d = new Date(ts);
    if (Number.isNaN(d.getTime())) return '';
    return d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
  };
  const certToneOf = (it) => {
    if (!it || it.days == null) return 'neutral';
    if (it.days < 0 || it.level === 'expired' || it.level === 'critical') return 'danger';
    if (it.level === 'warn') return 'warn';
    return 'ok';
  };
  const certLevelText = (it) => {
    if (!it || it.days == null) return '待确认';
    if (it.days < 0) return `超期 ${Math.abs(it.days)} 天`;
    if (it.level === 'critical') return '紧急';
    if (it.level === 'warn') return '临期';
    return '安全';
  };

  const CERT_TOPO_SVG = {
    shared:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="7" cy="7" r="3.2"/><circle cx="17" cy="7" r="3.2"/><circle cx="12" cy="17" r="3.2"/><path d="M9.2 8.6 10.8 14M14.8 8.6 13.2 14M10.2 7h3.6"/></svg>',
    separate:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3.5" y="4" width="7" height="7" rx="2"/><rect x="13.5" y="4" width="7" height="7" rx="2"/><rect x="3.5" y="13" width="7" height="7" rx="2"/><rect x="13.5" y="13" width="7" height="7" rx="2"/></svg>',
    unify:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h7M4 12h7M4 17h7"/><path d="M13 12h7M17 8.5 20.5 12 17 15.5"/></svg>',
    multi:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="8.5"/><path d="M3.5 12h17M12 3.5c2.4 2.4 3.6 5.3 3.6 8.5s-1.2 6.1-3.6 8.5c-2.4-2.4-3.6-5.3-3.6-8.5S9.6 5.9 12 3.5Z"/></svg>',
  };

  /** 顶部卡片：证书概览、主域名状态、统一续签入口与巡检指标合并展示 */
  function renderCertPrimary(topo, items, ctx = {}) {
    const box = $('#certPrimary');
    if (!box) return;
    const primaryHost = topo && topo.primary ? String(topo.primary) : '';
    const mode = topo && topo.mode === 'multi' ? 'multi' : 'single';
    const bands = Array.isArray(ctx.bands) ? ctx.bands : [];
    const c = 2 * Math.PI * 50;

    const runtimeChips = [];
    if (ctx.lastCheck) runtimeChips.push(`<span class="cert-chip">上次巡检 <b>${esc(fmtDT(ctx.lastCheck))}</b></span>`);
    runtimeChips.push(
      ctx.enabled
        ? `<span class="cert-chip">自动巡检 <b>每 ${esc(ctx.hours || 6)} 小时</b></span>`
        : '<span class="cert-chip is-off">自动巡检已关闭</span>'
    );
    if (bands.length) runtimeChips.push(`<span class="cert-chip">提醒阈值 <b>${esc(bands.join(' / '))} 天</b></span>`);
    runtimeChips.push(
      ctx.tool
        ? `<span class="cert-chip">续签工具 <b>${esc(ctx.tool)}</b></span>`
        : '<span class="cert-chip is-off">未检测到续签工具</span>'
    );

    const metricsHtml = (m) => {
      const rows = [
        { tone: 'brand', label: '证书总数', value: m.total, sub: 'HTTPS 域名' },
        { tone: 'ok', label: '正常', value: m.ok, sub: '余量充足' },
        { tone: 'warn', label: '临期', value: m.soon, sub: bands.length ? `≤ ${bands[0]} 天` : '需留意续期' },
        { tone: 'danger', label: '需处理', value: m.bad, sub: '过期或查询失败' },
      ];
      return `<div class="cert-metrics">${rows
        .map(
          (r) =>
            `<div class="cert-metric" data-tone="${r.tone}"><span>${r.label}</span><b>${fmtNum(r.value || 0)}</b><small>${esc(r.sub)}</small></div>`
        )
        .join('')}</div>`;
    };
    const metrics = ctx.metrics || {
      total: (items || []).length,
      ok: 0,
      soon: 0,
      bad: 0,
    };

    if (!primaryHost) {
      const note = ctx.enabled
        ? (items || []).length
          ? '证书巡检暂未返回有效期，可点「立即检查」重试'
          : '点下方「立即检查」获取证书状态'
        : '可在「站点设置」里开启证书到期提醒';
      box.innerHTML = `<article class="cert-hero cert-hero-merged" data-tone="unknown" data-mode="${mode}" data-host="">
        <div class="cert-hero-top">
          <div class="cert-hero-main">
            <div class="cert-hero-ring" aria-hidden="true">
              <svg viewBox="0 0 120 120">
                <circle class="cert-node-track" cx="60" cy="60" r="50" />
                <circle class="cert-node-value" cx="60" cy="60" r="50" stroke-dasharray="${c.toFixed(2)}" stroke-dashoffset="${c.toFixed(2)}" />
              </svg>
              <div class="cert-hero-ring-center"><b>—</b><small>待巡检</small></div>
            </div>
            <div class="cert-hero-copy">
              <div class="cert-hero-tags">
                <span class="cert-eyebrow"><i class="cert-eyebrow-dot" aria-hidden="true"></i>TLS 证书监测</span>
              </div>
              <h3 class="cert-hero-host">${ctx.enabled ? '等待首轮巡检' : '证书提醒已关闭'}</h3>
              <p class="cert-hero-note">${esc(note)}</p>
              <div class="cert-hero-chips">${runtimeChips.join('')}</div>
            </div>
          </div>
        </div>
        <div class="cert-hero-foot">${metricsHtml(metrics)}</div>
      </article>`;
      box.hidden = false;
      return;
    }

    const item = (items || []).find((it) => it.host === primaryHost) || null;
    const tone = certToneOf(item);
    const knownDays = item && item.days != null;
    const absDays = knownDays ? Math.abs(Number(item.days)) : 0;
    const ratio = knownDays ? Math.max(0, Math.min(1, item.days / CERT_WINDOW_DAYS)) : 0;
    const offset = (c * (1 - ratio)).toFixed(2);
    const daysText = knownDays ? (absDays > 999 ? '999+' : String(absDays)) : '—';
    const ringLabel = !knownDays ? '待确认' : item.days < 0 ? '天前过期' : '天后到期';
    const expireDate = item ? certFmtDate(item.expires_at) : '—';
    const expireClock = item ? certFmtClock(item.expires_at) : '';

    const sourceLabel = topo.primary_source === 'stats' ? '统计程序绑定域名' : '站点主域';
    const sourceText = topo.unified ? `${sourceLabel} · 统一证书` : `${sourceLabel} · 主域名续签`;
    const note = knownDays
      ? `${item.days < 0 ? '已于' : '将于'} ${expireDate}${expireClock ? ` ${expireClock}` : ''} 到期${
          item.issuer ? ` · 签发 ${item.issuer}` : ''
        }`
      : (item && item.last_error) || '尚未读取到该域名的证书，点「立即检查」重试';

    const chips = [];
    chips.push(`<span class="cert-chip is-tone">${esc(certLevelText(item))}</span>`);
    const coveredCount = Array.isArray(topo.covered) ? topo.covered.length : 0;
    if (topo.unified) {
      const n = coveredCount || Number(topo.project_count) || 0;
      chips.push(`<span class="cert-chip">统一证书 <b>覆盖 ${n} 个域名</b></span>`);
    } else if (Number(topo.cert_count) > 1) {
      chips.push(`<span class="cert-chip">主域下 <b>${Number(topo.cert_count) || 0} 张证书</b></span>`);
    }
    if (Number(topo.other_count) > 0) {
      chips.push(`<span class="cert-chip">其他站点 <b>${Number(topo.other_count)} 个</b></span>`);
    }
    if (item && item.subject && item.subject !== primaryHost) {
      chips.push(`<span class="cert-chip">证书主体 <b>${esc(item.subject)}</b></span>`);
    }
    if (knownDays && item && item.last_error) {
      chips.push(`<span class="cert-chip is-error">${esc(item.last_error)}</span>`);
    }
    const allChips = chips.concat(runtimeChips);

    const busyAny = Boolean(certBusyHost);
    const renewing = certBusyHost === primaryHost;
    const canRenew = Boolean(item && item.renewable);
    const renewBtn = canRenew
      ? `<button class="btn btn-primary cert-hero-renew${renewing ? ' is-busy' : ''}" type="button" data-cert-renew="${esc(
          primaryHost
        )}" ${busyAny ? 'disabled' : ''}>${
          renewing ? `${CERT_SVG.spin}<span>续签中…</span>` : `${CERT_SVG.renew}<span>一键续签</span>`
        }</button>`
      : `<button class="btn btn-primary cert-hero-renew is-off" type="button" data-cert-off="${esc(
          (item && item.renew_reason) || '当前环境不支持一键续签'
        )}">${CERT_SVG.renew}<span>一键续签</span></button>`;
    const coveredOthers = Array.isArray(topo.covered)
      ? topo.covered.filter((h) => h && h !== primaryHost)
      : [];
    const scope = topo.unified && coveredOthers.length
      ? `<div class="cert-hero-scope"><span>证书覆盖</span>${coveredOthers
          .map((h) => `<code>${esc(h)}</code>`)
          .join('')}</div>`
      : '';
    const syncN = Math.max(0, (coveredCount || Number(topo.project_count) || 0) - 1);
    const hint = topo.unified
      ? `续签一次，主域名与 ${syncN} 个同域项目同步生效`
      : Number(topo.cert_count) > 1
        ? '建议把主域项目统一成一张证书，之后在这里一键续签即可覆盖全部项目'
        : canRenew
          ? '续签一次，主域名证书立即更新'
          : (item && item.renew_reason) || '当前环境不支持一键续签';

    box.innerHTML = `<article class="cert-hero cert-hero-merged" data-tone="${tone}" data-mode="${mode}" data-host="${esc(
      primaryHost
    )}">
      <div class="cert-hero-top">
        <div class="cert-hero-main">
          <div class="cert-hero-ring" aria-hidden="true">
            <svg viewBox="0 0 120 120">
              <circle class="cert-node-track" cx="60" cy="60" r="50" />
              <circle class="cert-node-value" cx="60" cy="60" r="50" stroke-dasharray="${c.toFixed(2)}" stroke-dashoffset="${offset}" />
            </svg>
            <div class="cert-hero-ring-center">
              <b>${esc(daysText)}</b>
              <small>${esc(ringLabel)}</small>
            </div>
          </div>
          <div class="cert-hero-copy">
            <div class="cert-hero-tags">
              <span class="cert-eyebrow"><i class="cert-eyebrow-dot" aria-hidden="true"></i>TLS 证书监测</span>
              <span class="cert-hero-badge">主域名</span>
              <span class="cert-hero-source">${esc(sourceText)}</span>
            </div>
            <h3 class="cert-hero-host">${esc(primaryHost)}</h3>
            <p class="cert-hero-note">${esc(note)}</p>
            <div class="cert-hero-chips">${allChips.join('')}</div>
            ${scope}
          </div>
        </div>
        <div class="cert-hero-action">
          ${renewBtn}
          <small>${esc(hint)}</small>
        </div>
      </div>
      <div class="cert-hero-foot">${metricsHtml(metrics)}</div>
    </article>`;
    box.hidden = false;
  }

  // 证书结构专业提示：同主域统一证书建议 / 多域名站点说明 / 待确认提示
  function renderCertTopology(topo, items) {
    const box = $('#certTopology');
    if (!box) return;
    const primary = topo && topo.primary ? String(topo.primary) : '';
    if (!primary) {
      box.hidden = true;
      box.innerHTML = '';
      return;
    }
    const blocks = [];
    const others = Array.isArray(topo.others) ? topo.others : [];
    const covered = Array.isArray(topo.covered) ? topo.covered : [];
    const projectN = Number(topo.project_count) || covered.length;

    if (topo.unified) {
      blocks.push(`<div class="cert-advice" data-kind="shared">
        <span class="cert-advice-ico">${CERT_TOPO_SVG.shared}</span>
        <div class="cert-advice-body">
          <div class="cert-advice-head">
            <b>证书已统一 · 主域名续签即全部生效</b>
            <span class="cert-chip is-tone">1 张证书覆盖 ${projectN} 个域名</span>
          </div>
          <p>主域名 <code>${esc(primary)}</code>${
            covered.length > 1
              ? ` 与 <code>${covered.filter((h) => h !== primary).map((h) => esc(h)).join('</code>、<code>')}</code>`
              : ''
          } 共用同一张证书（指纹一致）：只需在顶部主域名处一键续签一次，全部项目同步更新，不需要逐个项目维护；下方项目卡片只做统计展示。${
            others.length ? `其他站点（<code>${others.map((h) => esc(h)).join('</code>、<code>')}</code>）证书各自独立，可在各自卡片查看状态、单独续签或忽略。` : ''
          }注意证书里的每个域名都必须能正常解析到本机并完成验证，不再使用的域名请及时移除，否则整张证书会续签失败。</p>
        </div>
      </div>`);
    } else if (Number(topo.cert_count) > 1 || (Array.isArray(topo.missing) && topo.missing.some((h) => h !== primary))) {
      const missing = (Array.isArray(topo.missing) ? topo.missing : []).filter((h) => h !== primary);
      const suggest = (topo.suggest || []).filter(Boolean);
      const cmd = `acme.sh --issue --ecc ${suggest.map((h) => `-d ${h}`).join(' ')}`;
      blocks.push(`<div class="cert-advice" data-kind="unify">
        <span class="cert-advice-ico">${CERT_TOPO_SVG.unify}</span>
        <div class="cert-advice-body">
          <div class="cert-advice-head">
            <b>建议统一成一张证书</b>
            <span class="cert-chip is-tone">${Number(topo.cert_count) || 0} 张证书 · ${projectN} 个项目</span>
          </div>
          <p>主域名 <code>${esc(primary)}</code> 下的项目目前并非同一张证书${
            missing.length ? `（<code>${missing.map((h) => esc(h)).join('</code>、<code>')}</code> 未纳入主域名证书）` : ''
          }。建议把它们合并为一张多域名证书（SAN）：之后只需要在顶部主域名处一键续签一次，全部项目同步生效，不用逐个域名续签、也不会因为漏续某个项目导致证书过期。合并示例（按实际验证方式补充 <code>--webroot</code> / <code>--dns</code> 参数）：</p>
            <code class="cert-cmd">${esc(cmd)}</code>
          </div>
        </div>
      </div>`);
    }

    if (others.length) {
      blocks.push(`<div class="cert-advice" data-kind="multi">
        <span class="cert-advice-ico">${CERT_TOPO_SVG.multi}</span>
        <div class="cert-advice-body">
          <div class="cert-advice-head">
            <b>检测到服务器上的其他网站 / 项目</b>
            <span class="cert-chip is-tone">${Number(topo.other_count) || others.length} 个其他站点</span>
          </div>
          <p>${
            topo.root
              ? `除 <code>${esc(topo.root)}</code> 外，服务器上还检测到其他根域的站点：`
              : '服务器上检测到其他根域的站点：'
          }<code>${others.map((h) => esc(h)).join('</code>、<code>')}</code>。主域名 <code>${esc(
            primary
          )}</code> 显示在顶部；这些站点属于其他网站/项目，各自维护证书，可点击对应卡片上的「一键续签」单独续签，互不影响。</p>
        </div>
      </div>`);
    }

    const pending = Number(topo.pending) || 0;
    if (pending > 0) {
      blocks.push(`<div class="cert-advice" data-kind="note">
        <span class="cert-advice-ico">${CERT_TOPO_SVG.separate}</span>
        <div class="cert-advice-body">
          <div class="cert-advice-head"><b>有待确认的域名</b></div>
          <p>还有 ${pending} 个域名暂未读到证书有效期，暂不参与证书结构判断；可点「立即检查」重试。</p>
        </div>
      </div>`);
    }

    if (!blocks.length) {
      box.hidden = true;
      box.innerHTML = '';
      return;
    }
    box.innerHTML = blocks.join('');
    box.hidden = false;
  }

  // 已忽略的站点：不再参与巡检/证书结构判断，可在此恢复
  function renderCertIgnored(ignored) {
    const box = $('#certIgnored');
    if (!box) return;
    const list = Array.isArray(ignored) ? ignored.filter((it) => it && it.host) : [];
    if (!list.length) {
      box.hidden = true;
      box.innerHTML = '';
      return;
    }
    box.innerHTML = `<div class="cert-ignored-head">
        <b>已忽略的站点</b>
        <span>共 ${list.length} 个 · 不再巡检、不参与证书结构判断与到期提醒</span>
      </div>
      <div class="cert-ignored-list">${list
        .map(
          (it) => `<div class="cert-ignored-row">
            <div class="cert-ignored-copy">
              <code>${esc(it.host)}</code>
              <small>${esc(
                it.site_file
                  ? `来源 nginx 站点 · ${it.site_file}`
                  : it.source === 'monitor'
                    ? '来源项目监控'
                    : '手动忽略'
              )}</small>
            </div>
            <button class="btn btn-sm cert-mini-btn" type="button" data-cert-unignore="${esc(it.host)}">恢复检测</button>
          </div>`
        )
        .join('')}</div>`;
    box.hidden = false;
  }

  function renderCert(data) {
    certData = data;
    const items = data.items || [];
    const ignored = Array.isArray(data.ignored) ? data.ignored : [];
    const bands = Array.isArray(data.thresholds) ? data.thresholds : [];
    const hours = Number(data.hours) || 6;
    const enabled = Boolean(data.enabled);
    const tool = (data.renew && data.renew.tool) || '';

    $('#certCard').dataset.enabled = enabled ? '1' : '0';
    const topo = data.topology || {};
    const primaryHost = topo.primary || '';

    const okCount = items.filter((it) => it.level === 'ok').length;
    const soonCount = items.filter((it) => it.level === 'warn' || it.level === 'critical').length;
    const badCount = items.filter((it) => it.level === 'expired' || it.level === 'unknown').length;
    const lastCheck = items.reduce((m, it) => Math.max(m, Number(it.last_check) || 0), 0);
    const circumference = 2 * Math.PI * 50;

    renderCertPrimary(topo, items, {
      enabled,
      hours,
      bands,
      tool,
      lastCheck,
      metrics: { total: items.length, ok: okCount, soon: soonCount, bad: badCount },
    });
    renderCertTopology(topo, items);
    renderCertIgnored(ignored);

    const listed = items.filter((it) => it.host !== primaryHost);
    const list = $('#certRows');
    const listTitle = $('#certListTitle');
    const projByHost = new Map();
    for (const p of topo.projects || []) projByHost.set(p.host, p);
    const isSameRootItem = (it) => {
      const p = projByHost.get(it.host);
      return !p || p.same_root !== false;
    };
    const sameRootListed = listed.filter(isSameRootItem).length;
    const otherListed = listed.length - sameRootListed;
    if (listTitle) listTitle.textContent = otherListed ? '项目与站点证书' : '项目证书';
    const countBits = [];
    if (sameRootListed) countBits.push(`同主域 ${sameRootListed} 个项目仅统计展示`);
    if (otherListed) countBits.push(`其他站点 ${otherListed} 个各自管理`);
    $('#certCount').textContent = listed.length
      ? `共 ${listed.length} 个项目 · ${countBits.join(' · ')} · 按剩余天数升序`
      : '';
    if (!listed.length) {
      list.innerHTML = `<div class="cert-empty">${
        !items.length
          ? enabled
            ? '还没有巡检结果，点右上角「立即检查」'
            : '证书提醒已关闭，可在「站点设置」里开启'
          : '主域名之外暂无其他项目'
      }</div>`;
      return;
    }

    const sharedMap = new Map();
    for (const g of (data.topology && data.topology.shared) || []) {
      for (const h of g.hosts || []) sharedMap.set(h, g);
    }

    list.innerHTML = listed
      .map((it) => {
        const tone = certToneOf(it);
        const proj = projByHost.get(it.host) || null;
        const isOtherSite = Boolean(proj && proj.same_root === false);
        const sharedGroup = sharedMap.get(it.host) || null;
        const knownDays = it.days != null;
        const absDays = knownDays ? Math.abs(Number(it.days)) : 0;
        const ratio = knownDays ? Math.max(0, Math.min(1, it.days / CERT_WINDOW_DAYS)) : 0;
        const offset = (circumference * (1 - ratio)).toFixed(2);
        const daysText = knownDays ? (absDays > 999 ? '999+' : String(absDays)) : '—';
        const ringLabel = !knownDays ? '待确认' : it.days < 0 ? '天前过期' : '天后到期';
        const busyAny = Boolean(certBusyHost || certRecheckHost);
        const renewing = certBusyHost === it.host;
        const rechecking = certRecheckHost === it.host;
        const expireDate = certFmtDate(it.expires_at);
        const expireClock = certFmtClock(it.expires_at);
        const note = knownDays
          ? `${it.days < 0 ? '已于' : '将于'} ${expireDate}${expireClock ? ` ${expireClock}` : ''} 到期${
              it.issuer ? ` · 签发 ${it.issuer}` : ''
            }`
          : it.last_error || '暂未读取到证书有效期，可点「立即检查」重试';
        const chips = [];
        chips.push(`<span class="cert-chip is-tone">${esc(certLevelText(it))}</span>`);
        if (sharedGroup) {
          const peers = sharedGroup.hosts.filter((h) => h !== it.host);
          chips.push(
            `<span class="cert-chip" title="与 ${esc(peers.join('、'))} 共用同一张证书">共享证书 <b>${sharedGroup.hosts.length} 个域名</b></span>`
          );
        } else if (knownDays && it.fingerprint) {
          chips.push('<span class="cert-chip">独立证书 <b>仅此域名</b></span>');
        }
        if (it.subject && it.subject !== it.host) {
          chips.push(`<span class="cert-chip">证书主体 <b>${esc(it.subject)}</b></span>`);
        }
        if (it.last_check) chips.push(`<span class="cert-chip">上次巡检 <b>${esc(fmtDT(it.last_check))}</b></span>`);
        if (knownDays && it.last_error) chips.push(`<span class="cert-chip is-error">${esc(it.last_error)}</span>`);
        // 来源：告诉站长这个站点是在哪里被检测到的（监控 / 本机 nginx 站点配置）
        const originText =
          it.source === 'both'
            ? `监控「${it.monitor_name || it.host}」 + 本机 nginx 站点`
            : it.source === 'site'
              ? '本机 nginx 站点'
              : it.source === 'monitor'
                ? it.monitor_name
                  ? `监控「${it.monitor_name}」`
                  : '项目监控'
                : '';
        const originHtml =
          isOtherSite || (!it.monitor_name && it.site_file)
            ? `<div class="cert-node-origin"><span>来源</span>${
                originText ? `<b>${esc(originText)}</b>` : ''
              }${it.site_file ? `<code title="${esc(it.site_file)}">${esc(it.site_file)}</code>` : ''}</div>`
            : '';
        // 其他站点：给出可执行的「怎么处理」说明，而不是只留一个不能点的按钮
        const guide = isOtherSite
          ? !knownDays
            ? `<div class="cert-node-guide"><b>怎么处理</b><span>先检查该域名 DNS 是否指向本机、是否经过 CDN，以及 nginx 站点是否启用了 443 证书；修好后点「重新检测」。若这个站点不需要巡检，或已经迁走，点「忽略」即可从列表移除。</span></div>`
            : !it.renewable
              ? `<div class="cert-node-guide"><b>怎么处理</b><span>${esc(
                  it.renew_reason || '当前环境不支持一键续签'
                )}。可在服务器上用对应工具续签；不想巡检该站点可点「忽略」。</span></div>`
              : ''
          : '';
        const recheckBtn = `<button class="btn btn-sm cert-mini-btn${rechecking ? ' is-busy' : ''}" type="button" data-cert-recheck="${esc(
          it.host
        )}" ${busyAny || rechecking ? 'disabled' : ''}>${rechecking ? '检测中…' : '重新检测'}</button>`;
        const side = isOtherSite
          ? `<div class="cert-node-actions">${
              it.renewable
                ? `<button class="btn btn-sm cert-renew-btn${renewing ? ' is-busy' : ''}" type="button" data-cert-renew="${esc(
                    it.host
                  )}" ${busyAny ? 'disabled' : ''}>${
                    renewing ? `${CERT_SVG.spin}<span>续签中…</span>` : `${CERT_SVG.renew}<span>一键续签</span>`
                  }</button>`
                : ''
            }<div class="cert-node-btns">${recheckBtn}<button class="btn btn-sm cert-mini-btn is-quiet" type="button" data-cert-ignore="${esc(
              it.host
            )}" ${rechecking ? 'disabled' : ''}>忽略</button></div></div>`
          : `${
              !knownDays ? `<div class="cert-node-btns">${recheckBtn}</div>` : ''
            }<small class="cert-follow">${topo.unified ? '跟随主域名统一续签' : '仅统计展示 · 在顶部主域名续签'}</small>`;
        return `<article class="cert-node${(renewing && isOtherSite) || rechecking ? ' is-renewing' : ''}" data-tone="${tone}" data-host="${esc(it.host)}" role="listitem">
          <div class="cert-node-main">
            <div class="cert-node-ring" aria-hidden="true">
              <svg viewBox="0 0 120 120">
                <circle class="cert-node-track" cx="60" cy="60" r="50" />
                <circle class="cert-node-value" cx="60" cy="60" r="50" stroke-dasharray="${circumference.toFixed(2)}" stroke-dashoffset="${offset}" />
              </svg>
              <div class="cert-node-ring-center">
                <b>${esc(daysText)}</b>
                <small>${esc(ringLabel)}</small>
              </div>
            </div>
            <div class="cert-node-copy">
              <span class="cert-node-eyebrow"><i aria-hidden="true"></i>${esc(
                it.monitor_name
                  ? `关联监控 · ${it.monitor_name}`
                  : isOtherSite
                    ? '其他站点 · 独立证书'
                    : '站点证书'
              )}</span>
              <h4 class="cert-node-host">${esc(it.host)}</h4>
              <p class="cert-node-note">${esc(note)}</p>
              <div class="cert-node-chips">${chips.join('')}</div>
              ${originHtml}
              ${guide}
            </div>
          </div>
          <div class="cert-node-side">
            ${side}
          </div>
        </article>`;
      })
      .join('');
  }

  async function loadCert() {
    const data = await api('/api/admin/cert');
    renderCert(data);
  }

  // ---------- 一键续签弹窗 ----------

  const certModal = $('#certRenewModal');

  function certModalPhase(state) {
    certModalState = state;
    const panel = certModal.querySelector('.cert-confirm');
    panel.dataset.state = state;
    panel.setAttribute('aria-busy', state === 'running' ? 'true' : 'false');
    $('#certRenewSteps').hidden = state !== 'confirm';
    $('#certRenewRunning').hidden = state !== 'running';
    const finished = state === 'success' || state === 'failed';
    $('#certRenewResult').hidden = !finished;
    if (finished) $('#certRenewResult').dataset.state = state;
    $('#certRenewCancel').hidden = state !== 'confirm';
    const confirmBtn = $('#certRenewConfirm');
    confirmBtn.hidden = finished;
    confirmBtn.disabled = state === 'running';
    const confirmLabel = confirmBtn.querySelector('span');
    if (confirmLabel) confirmLabel.textContent = state === 'running' ? '续签中…' : '确认续签';
    const doneBtn = $('#certRenewDone');
    doneBtn.hidden = !finished;
    doneBtn.textContent = state === 'success' ? '完成' : '关闭';
    $('#certRenewClose').hidden = state === 'running';
  }

  function fillCertDetail(lines) {
    const list = Array.isArray(lines) ? lines.filter(Boolean) : [];
    const box = $('#certRenewDetail');
    if (!list.length) {
      box.hidden = true;
      box.open = false;
      $('#certRenewDetailPre').textContent = '';
      return;
    }
    $('#certRenewDetailPre').textContent = list.join('\n');
    box.hidden = false;
    box.open = certModalState !== 'success';
  }

  function openCertRenew(host) {
    if (!host) return;
    const item = certData && certData.items ? certData.items.find((it) => it.host === host) : null;
    const provider = (item && item.renew_provider) || (certData && certData.renew && certData.renew.tool) || 'acme.sh';
    certRenewHost = host;
    $('#certRenewHost').textContent = host;
    $('#certRenewTitle').textContent = '一键续签';
    const sharedPrimary = (item && item.renew_primary) || '';
    $('#certRenewDesc').textContent = sharedPrimary
      ? `该域名与 ${sharedPrimary} 共用一张证书，将调用服务器上的 ${provider} 续签主域名证书，并自动重载 Web 服务。`
      : `将调用服务器上的 ${provider} 重新签发证书，并自动重载 Web 服务。`;
    $('#certRenewStep1').textContent = provider.includes('宝塔')
      ? '调用宝塔面板 ACME 重新签发证书，校验证书有效期'
      : '调用 acme.sh 强制续签，校验证书有效期';
    $('#certRenewResultText').textContent = '';
    fillCertDetail([]);
    certModalPhase('confirm');
    certRenewReturnFocus = document.activeElement;
    certModal.hidden = false;
    requestAnimationFrame(() => {
      const target = $('#certRenewConfirm');
      if (target && !target.hidden) target.focus();
    });
  }

  function closeCertRenew(restoreFocus = true) {
    if (certModal.hidden || certModalState === 'running') return;
    certModal.hidden = true;
    certRenewHost = '';
    if (restoreFocus && certRenewReturnFocus && typeof certRenewReturnFocus.focus === 'function') {
      try {
        certRenewReturnFocus.focus();
      } catch {
        /* ignore */
      }
    }
    certRenewReturnFocus = null;
  }

  async function runCertRenew(host) {
    if (!host) return;
    const item = certData && certData.items ? certData.items.find((it) => it.host === host) : null;
    const provider = (item && item.renew_provider) || (certData && certData.renew && certData.renew.tool) || 'acme.sh';
    $('#certRenewTitle').textContent = '正在续签证书';
    const shared = (item && item.renew_primary) || '';
    $('#certRenewDesc').textContent = shared
      ? `正在通过 ${provider} 续签主域名 ${shared} 的共享证书，期间网站仍可访问。`
      : `正在通过 ${provider} 重新签发并安装证书，期间网站仍可访问。`;
    $('#certRenewRunningText').textContent = `正在通过 ${provider} 重新签发并安装证书…`;
    certModalPhase('running');

    certBusyHost = host;
    if (certData) renderCert(certData);

    let result = null;
    let failure = null;
    try {
      result = await api('/api/admin/cert/renew', { method: 'POST', body: { host } });
      const days = result && result.item && result.item.days != null ? result.item.days : null;
      toast(`「${host}」续签成功${days != null ? `，剩余 ${days} 天` : ''}`);
    } catch (err) {
      failure = err;
      toast(`「${host}」续签失败`, true);
    }
    certBusyHost = '';

    // 无论成功失败都刷新证书状态，确保面板上的到期时间与剩余天数是最新的
    try {
      await loadCert();
    } catch {
      if (certData) renderCert(certData);
    }

    if (failure) {
      $('#certRenewTitle').textContent = '续签失败';
      $('#certRenewDesc').textContent = '证书没有更新，下面是本次续签失败的原因。';
      $('#certRenewResultText').textContent = failure.message || '续签失败';
      certModalPhase('failed');
      fillCertDetail(failure.detail);
      return;
    }

    const renewed = result && result.item ? result.item : null;
    const days = renewed && renewed.days != null ? renewed.days : null;
    const expireAt = renewed && renewed.expires_at ? certFmtDate(renewed.expires_at) : '';

    if (result && result.changed === false) {
      $('#certRenewTitle').textContent = '证书未更新';
      $('#certRenewDesc').textContent = '续签程序已执行完成，但证书到期时间没有变化。';
      $('#certRenewResultText').textContent = `「${host}」的证书有效期仍是 ${expireAt || '原到期时间'}${
        days != null ? `（剩余 ${days} 天）` : ''
      }，可展开下方输出检查续签程序日志。`;
      certModalPhase('failed');
      fillCertDetail(result.detail);
      return;
    }

    $('#certRenewTitle').textContent = '续签成功';
    $('#certRenewDesc').textContent = '新证书已签发并安装到 Web 服务。';
    $('#certRenewResultText').textContent =
      days != null
        ? `「${host}」已完成续签${expireAt ? `，新证书有效期至 ${expireAt}` : ''}，剩余 ${days} 天。`
        : `「${host}」已完成续签，证书到期时间已更新。`;
    certModalPhase('success');
    fillCertDetail(result && result.detail);
  }

  certModal.addEventListener('click', (e) => {
    if (e.target.closest('[data-crclose]')) closeCertRenew();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !certModal.hidden) closeCertRenew();
  });

  $('#certRenewConfirm').addEventListener('click', () => {
    if (certModalState !== 'confirm' || !certRenewHost) return;
    runCertRenew(certRenewHost);
  });
  $('#certRenewDone').addEventListener('click', () => closeCertRenew());

  async function recheckCertHost(host) {
    if (!host || certBusyHost || certRecheckHost) return;
    certRecheckHost = host;
    if (certData) renderCert(certData);
    let ok = false;
    let message = '';
    try {
      await api('/api/admin/cert/check', { method: 'POST', body: { host } });
      const data = await api('/api/admin/cert');
      certRecheckHost = '';
      renderCert(data);
      const item = (data.items || []).find((it) => it.host === host);
      if (item && item.days != null) {
        ok = true;
        message = `「${host}」证书可正常读取，剩余 ${item.days} 天`;
      } else {
        message = `「${host}」仍无法读取证书，请看卡片上的原因与处理建议`;
      }
    } catch (err) {
      certRecheckHost = '';
      message = (err && err.message) || '重新检测失败';
      if (certData) renderCert(certData);
    }
    toast(message, !ok);
  }

  async function ignoreCertHost(host) {
    if (!host) return;
    const ok = await uiConfirm(
      `忽略后巡检会跳过「${host}」，并从证书列表中移除，不再提醒到期；服务器上的站点本身不受影响。之后可在页面底部「已忽略的站点」里恢复检测。`,
      { title: '忽略该站点', okText: '忽略', cancelText: '取消' }
    );
    if (!ok) return;
    try {
      await api('/api/admin/cert/ignore', { method: 'POST', body: { host } });
      toast(`已忽略「${host}」，之后巡检会跳过该站点`);
      await loadCert();
    } catch (err) {
      toast((err && err.message) || '忽略失败', true);
    }
  }

  async function unignoreCertHost(host) {
    if (!host) return;
    try {
      await api('/api/admin/cert/unignore', { method: 'POST', body: { host } });
      await loadCert();
      const item = certData && (certData.items || []).find((it) => it.host === host);
      toast(
        item
          ? `已恢复检测「${host}」，可点卡片上的「重新检测」立即刷新`
          : `已恢复检测「${host}」，点右上角「立即检查」后会出现`
      );
    } catch (err) {
      toast((err && err.message) || '恢复失败', true);
    }
  }

  const certRenewClick = async (e) => {
    const recheck = e.target.closest('button[data-cert-recheck]');
    if (recheck) {
      if (!recheck.disabled) await recheckCertHost(recheck.dataset.certRecheck);
      return;
    }
    const ignore = e.target.closest('button[data-cert-ignore]');
    if (ignore) {
      if (!ignore.disabled) await ignoreCertHost(ignore.dataset.certIgnore);
      return;
    }
    const off = e.target.closest('button[data-cert-off]');
    if (off) {
      toast(off.dataset.certOff || '当前环境不支持一键续签', true);
      return;
    }
    const btn = e.target.closest('button[data-cert-renew]');
    if (!btn || btn.disabled) return;
    openCertRenew(btn.dataset.certRenew);
  };
  $('#certRows').addEventListener('click', certRenewClick);
  const certPrimaryBox = $('#certPrimary');
  if (certPrimaryBox) certPrimaryBox.addEventListener('click', certRenewClick);
  const certIgnoredBox = $('#certIgnored');
  if (certIgnoredBox) {
    certIgnoredBox.addEventListener('click', async (e) => {
      const btn = e.target.closest('button[data-cert-unignore]');
      if (!btn || btn.disabled) return;
      btn.disabled = true;
      await unignoreCertHost(btn.dataset.certUnignore);
    });
  }

  $('#certCheckBtn').addEventListener('click', async () => {
    const btn = $('#certCheckBtn');
    if (btn.disabled) return;
    const label = btn.querySelector('span');
    btn.disabled = true;
    btn.classList.add('is-busy');
    if (label) label.textContent = '检查中…';
    try {
      const res = await api('/api/admin/cert/check', { method: 'POST' });
      if (res.busy) toast('上一轮还在跑，稍等');
      else toast(`检查完成 ${res.scanned} 个域名${res.alerted ? `，告警 ${res.alerted} 条` : ''}`);
      await loadCert();
    } catch (err) {
      toast(err.message, true);
    } finally {
      btn.disabled = false;
      btn.classList.remove('is-busy');
      if (label) label.textContent = '立即检查';
    }
  });

  // ---------- settings ----------

  async function loadSettings() {
    const { settings } = await api('/api/admin/settings');
    $('#programUrlInput').value = settings.site_url || '';
    $('#programTitleInput').value = settings.site_title || '';
    $('#widgetTextOkInput').value = settings.widget_text_ok || '';
    $('#widgetTextSlowInput').value = settings.widget_text_slow || '';
    $('#widgetTextDownInput').value = settings.widget_text_down || '';
    $('#widgetRefreshInput').value = settings.widget_refresh_seconds || 60;
    $('#ownerNameInput').value = settings.owner_name || '';
    $('#ownerDescInput').value = settings.owner_desc || '';
    $('#ownerUrlInput').value = settings.owner_url || '';
    $('#ownerAvatarInput').value = settings.owner_avatar || '';
    $('#ownerRssInput').value = settings.owner_rss || '';
    $('#ownerCoverInput').value = settings.owner_cover || '';
    $('#footerInput').value = settings.footer_text || '';
    $('#retentionInput').value = settings.retention_days || 90;
    $('#friendGroupNameInput').value = settings.friend_group_name || '';
    $('#friendGroupDescInput').value = settings.friend_group_desc || '';
    $('#statEnabledInput').checked = settings.stat_enabled !== '0';
    $('#statShowPvInput').checked = settings.stat_show_pv !== '0';
    $('#friendApplyInput').checked = settings.friend_apply_enabled !== '0';
    $('#notifyEnabledInput').checked = settings.notify_enabled !== '0';
    $('#alertRepeatInput').value = settings.alert_repeat_min ?? 30;
    $('#certAlertInput').checked = settings.cert_alert_enabled !== '0';
    $('#certDaysInput').value = settings.cert_alert_days || '30,14,7,3,1';
    $('#certHoursInput').value = settings.cert_check_hours || 6;
  }

  async function saveSettings(btn) {
    if (btn.disabled) return;
    const label = btn.textContent;
    btn.disabled = true;
    btn.textContent = '保存中…';
    try {
      await api('/api/admin/settings', {
        method: 'PUT',
        body: {
          // 程序自身站点设置
          site_title: $('#programTitleInput').value.trim() || '站点服务状态',
          site_url: $('#programUrlInput').value.trim(),
          // 状态灯展示：文案与刷新频率（程序下发，主题不用改）
          widget_text_ok: $('#widgetTextOkInput').value.trim(),
          widget_text_slow: $('#widgetTextSlowInput').value.trim(),
          widget_text_down: $('#widgetTextDownInput').value.trim(),
          widget_refresh_seconds: Number($('#widgetRefreshInput').value) || 60,
          // 友链设置（我的博客名片）
          owner_name: $('#ownerNameInput').value.trim(),
          owner_desc: $('#ownerDescInput').value.trim(),
          owner_url: $('#ownerUrlInput').value.trim(),
          owner_avatar: $('#ownerAvatarInput').value.trim(),
          owner_rss: $('#ownerRssInput').value.trim(),
          owner_cover: $('#ownerCoverInput').value.trim(),
          footer_text: $('#footerInput').value.trim(),
          retention_days: Number($('#retentionInput').value) || 90,
          friend_group_name: $('#friendGroupNameInput').value.trim(),
          friend_group_desc: $('#friendGroupDescInput').value.trim(),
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
      btn.textContent = label;
    }
  }

  $('#saveSettingsBtn').addEventListener('click', (e) => saveSettings(e.currentTarget));
  $('#saveProgramBtn').addEventListener('click', (e) => saveSettings(e.currentTarget));
  $('#saveWidgetBtn').addEventListener('click', (e) => saveSettings(e.currentTarget));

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
      // 统一出口：一个 beacon.js 调度 状态灯 / 点赞 / 流量 / 友链 / 朋友圈 各模块
      snipDot: `<script src="${base}/beacon.js" defer></script>`,
      snipImg: `<a href="${base}/"><img src="${base}/dot.svg" alt="所有业务正常"></a>`,
      snipIframe: `<iframe src="${base}/?embed=1" loading="lazy"
  style="width:100%;height:460px;border:0;border-radius:12px"></iframe>`,
      snipEngage: `<script src="${base}/beacon.js" defer></script>`,
      tfSnippet: `<script src="${base}/beacon.js" data-traffic-results=".search-result" defer><` + `/script>`,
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
