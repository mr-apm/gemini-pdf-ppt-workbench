(() => {
  'use strict';

  const statusEl = document.getElementById('bridge-status');
  const statsEl = document.getElementById('stats-summary');
  const chatCountEl = document.getElementById('chat-count');
  const chatListEl = document.getElementById('chat-list');
  const detailTitleEl = document.getElementById('detail-title');
  const detailMetaEl = document.getElementById('detail-meta');
  const detailBodyEl = document.getElementById('detail-body');
  const projectsEl = document.getElementById('preview-projects');
  const auditEl = document.getElementById('audit-list');
  const searchInput = document.getElementById('search-input');
  const toggleFolderBtn = document.getElementById('btn-toggle-folder-view');

  let currentChatId = '';
  let currentChatUrl = '';
  let currentMode = 'full';
  let currentText = '';
  let viewMode = 'list';
  let viewModeExplicit = false;
  let collapsedFolders = new Set();
  let vaultFolders = [];
  let lastSearchHasMore = false;
  let lastSearchTotal = 0;

  function sendCompanion(type, payload = {}) {
    return new Promise((resolve) => {
      chrome.runtime.sendMessage({ type, payload }, (resp) => {
        if (chrome.runtime.lastError) {
          return resolve({ ok: false, offline: true, error: chrome.runtime.lastError.message });
        }
        resolve(resp || { ok: false });
      });
    });
  }

  function escHtml(s) {
    return String(s || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  }

  function formatTime(ts) {
    if (!ts) return '';
    try {
      return new Date(ts).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false });
    } catch {
      return '';
    }
  }

  function formatBeijingDateTime(ts) {
    if (!ts) return '';
    try {
      const d = new Date(ts);
      if (Number.isNaN(d.getTime())) return String(ts).slice(0, 19);
      const parts = new Intl.DateTimeFormat('zh-CN', {
        timeZone: 'Asia/Shanghai',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: false
      }).formatToParts(d);
      const get = (t) => parts.find((p) => p.type === t)?.value || '00';
      return `${get('year')}-${get('month')}-${get('day')} ${get('hour')}:${get('minute')}:${get('second')}`;
    } catch {
      return String(ts).slice(0, 19);
    }
  }

  async function loadDashboard() {
    const h = await sendCompanion('GCA_COMPANION_HEALTH');
    if (h?.ok) {
      statusEl.textContent = `Bridge 在线 :${h.port}`;
      statusEl.classList.remove('offline');
    } else {
      statusEl.textContent = 'Bridge 离线 (:28797)';
      statusEl.classList.add('offline');
      statsEl.textContent = '请先启动 Gemini Hub 服务';
      return;
    }

    const [statsRes, projRes] = await Promise.all([
      sendCompanion('GCA_COMPANION_VAULT', { action: 'stats' }),
      sendCompanion('GCA_COMPANION_PREVIEW', { action: 'list' })
    ]);

    if (statsRes?.ok) {
      statsEl.textContent = `共 ${statsRes.totalChats} 个对话 · ${statsRes.totalTurns} 条消息`;
      const logs = statsRes.recentAudit || [];
      auditEl.innerHTML = logs.length
        ? logs
            .map(
              (a) => `
          <div class="audit-item">
            <div class="top"><span>${escHtml(a.tool)}</span><span>${escHtml(formatBeijingDateTime(a.ts))}</span></div>
            <div>${a.ok ? '✓' : '✕'} ${escHtml(a.summary || '')}</div>
          </div>`
            )
            .join('')
        : '<div class="muted">暂无审计日志</div>';
    }

    const projs = projRes?.projects || [];
    projectsEl.innerHTML = projs.length
      ? projs
          .map(
            (p) => `
        <div class="proj-item">
          <div style="font-weight:600;margin-bottom:3px;">${escHtml(p.sourceName || p.projectId)}</div>
          <div class="muted" style="margin-bottom:6px;">v${p.version || 0} · ${p.totalPages || 0} 页 · ${p.watching ? '🟢 监听中' : '⚪ 未监听'}</div>
          <button type="button" data-open-proj="${escHtml(p.projectId)}">在工作台打开</button>
        </div>`
          )
          .join('')
      : '<div class="muted">暂无绑定中的文档（可在批注工作台绑定本地 .pptx/.pdf）</div>';

    projectsEl.querySelectorAll('button[data-open-proj]').forEach((btn) => {
      btn.addEventListener('click', () => {
        sendCompanion('GCA_COMPANION_OPEN_PROJECT', { projectId: btn.getAttribute('data-open-proj') });
      });
    });

    await searchChats();
  }

  let loadedChats = [];

  function renderCardHtml(c, showFolderTag) {
    const folderLabel = c.folderPath || c.folderName || '';
    return `
      <div class="chat-card ${c.chatId === currentChatId ? 'active' : ''}" data-chat-id="${escHtml(c.chatId)}">
        <div class="chat-card-title">
          <span class="dot ${escHtml(c.healthLevel || 'green')}"></span>
          ${c.pinned ? '★ ' : ''}${escHtml(c.title || c.chatId)}
        </div>
        <div class="chat-card-meta">
          <span>${c.turnCount || 0} 条 · ${c.healthPct || 0}%/512K</span>
          <span>${escHtml(formatTime(c.updatedAt).slice(0, 16))}</span>
        </div>
        ${c.hasHandoff ? '<span style="display:inline-block;margin-top:4px;font-size:11px;color:#86efac;">★ 已生成 Handoff 简报</span>' : ''}
        ${c.archived ? '<span style="display:inline-block;margin-top:4px;margin-left:6px;font-size:11px;color:#94a3b8;">[已归档]</span>' : ''}
        ${showFolderTag && folderLabel ? `<span class="folder-pill">📁 ${escHtml(folderLabel)}</span>` : ''}
      </div>`;
  }

  function renderChatListUi() {
    if (toggleFolderBtn) {
      toggleFolderBtn.textContent = viewMode === 'folder' ? '📁 按文件夹' : '☰ 时间列表';
      toggleFolderBtn.classList.toggle('primary', viewMode === 'folder');
    }
    chatCountEl.textContent = `${loadedChats.length} / ${lastSearchTotal} 条`;

    if (!loadedChats.length) {
      chatListEl.innerHTML = '<div class="muted">暂无匹配对话。打开 gemini.google.com 对话后会自动增量归档。</div>';
      return;
    }

    if (viewMode === 'folder') {
      const folderCatalog = new Map((vaultFolders || []).map((f) => [f.folderId, f]));
      const groupsMap = new Map();
      for (const c of loadedChats) {
        const key = c.folderId ? String(c.folderId) : '__uncategorized__';
        const isUncat = key === '__uncategorized__';
        if (!groupsMap.has(key)) {
          const cat = isUncat ? null : folderCatalog.get(key);
          const label = isUncat ? '未归类对话' : (c.folderPath || c.folderName || cat?.path || cat?.name || '未命名文件夹');
          groupsMap.set(key, { key, isUncat, label, chats: [], latestUpdatedAt: 0 });
        }
        const g = groupsMap.get(key);
        g.chats.push(c);
        const ts = Number(c.updatedAt || 0);
        if (ts > g.latestUpdatedAt) g.latestUpdatedAt = ts;
      }
      const groups = Array.from(groupsMap.values());
      for (const g of groups) {
        g.chats.sort((a, b) => Number(b.updatedAt || 0) - Number(a.updatedAt || 0));
      }
      groups.sort((a, b) => {
        if (a.isUncat !== b.isUncat) return a.isUncat ? 1 : -1;
        return (b.latestUpdatedAt - a.latestUpdatedAt) || String(a.label).localeCompare(String(b.label));
      });

      const searching = Boolean(searchInput.value.trim());
      chatListEl.innerHTML =
        groups
          .map((g) => {
            const collapsed = !searching && collapsedFolders.has(g.key);
            const cards = collapsed ? '' : g.chats.map((c) => renderCardHtml(c, false)).join('');
            return `
              <div class="vault-folder-group">
                <button type="button" class="vault-folder-head" data-folder-toggle="${escHtml(g.key)}">
                  <span class="vault-folder-left">
                    <span>${collapsed ? '▸' : '▾'}</span>
                    <span>${g.isUncat ? '💬' : '📁'}</span>
                    <span class="vault-folder-name">${escHtml(g.label)}</span>
                    <span class="muted">(${g.chats.length})</span>
                  </span>
                  <span class="muted" style="font-size:11px;">${escHtml(formatTime(g.latestUpdatedAt).slice(0, 16))}</span>
                </button>
                ${collapsed ? '' : `<div class="vault-folder-body">${cards}</div>`}
              </div>`;
          })
          .join('') +
        (lastSearchHasMore ? `<button type="button" id="btn-vault-more" style="width:100%;margin-top:4px;">加载更多 (${loadedChats.length}/${lastSearchTotal})</button>` : '');

      chatListEl.querySelectorAll('button[data-folder-toggle]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const key = btn.getAttribute('data-folder-toggle');
          if (!key) return;
          if (collapsedFolders.has(key)) collapsedFolders.delete(key);
          else collapsedFolders.add(key);
          renderChatListUi();
        });
      });
    } else {
      chatListEl.innerHTML =
        loadedChats.map((c) => renderCardHtml(c, true)).join('') +
        (lastSearchHasMore ? `<button type="button" id="btn-vault-more" style="width:100%;margin-top:4px;">加载更多 (${loadedChats.length}/${lastSearchTotal})</button>` : '');
    }

    const moreBtn = document.getElementById('btn-vault-more');
    if (moreBtn) {
      moreBtn.addEventListener('click', () => searchChats(true));
    }

    chatListEl.querySelectorAll('.chat-card[data-chat-id]').forEach((card) => {
      card.addEventListener('click', () => {
        loadChatDetail(card.getAttribute('data-chat-id'), 'full');
      });
    });
  }

  async function searchChats(append = false) {
    const isAppend = append === true;
    const query = searchInput.value.trim();
    const offset = isAppend ? loadedChats.length : 0;
    const limit = viewMode === 'folder' ? 200 : 30;
    let res = await sendCompanion('GCA_COMPANION_VAULT', {
      action: 'search',
      query,
      limit,
      offset,
      scope: 'all'
    });
    let incoming = res?.chats || [];
    vaultFolders = Array.isArray(res?.folders) ? res.folders : [];
    if (
      !isAppend &&
      !viewModeExplicit &&
      viewMode !== 'folder' &&
      (vaultFolders.length > 0 || incoming.some((c) => c.folderId))
    ) {
      viewMode = 'folder';
      if (res?.hasMore) {
        const fullRes = await sendCompanion('GCA_COMPANION_VAULT', {
          action: 'search',
          query,
          limit: 200,
          offset: 0,
          scope: 'all'
        });
        if (fullRes?.ok) {
          res = fullRes;
          incoming = res.chats || [];
          vaultFolders = Array.isArray(res.folders) ? res.folders : vaultFolders;
        }
      }
    }
    loadedChats = isAppend ? [...loadedChats, ...incoming] : incoming;
    lastSearchTotal = Number(res?.total || loadedChats.length);
    lastSearchHasMore = Boolean(res?.hasMore);
    renderChatListUi();
  }

  async function loadChatDetail(chatId, mode = 'full') {
    if (!chatId) return;
    currentChatId = chatId;
    currentMode = mode;
    chatListEl.querySelectorAll('.chat-card').forEach((el) => {
      el.classList.toggle('active', el.getAttribute('data-chat-id') === chatId);
    });

    const res = await sendCompanion('GCA_COMPANION_VAULT', {
      action: 'get',
      chatId,
      mode
    });
    if (!res?.ok) {
      detailBodyEl.textContent = `加载失败: ${res?.error || '未知错误'}`;
      return;
    }
    const title = res.title || res.chat?.title || chatId;
    currentChatUrl = res.chat?.url || '';
    detailTitleEl.textContent = title;
    detailMetaEl.textContent = `档案路径: ${res.filePath || ''}`;
    currentText = mode === 'handoff' ? (res.handoffMarkdown || '') : (res.markdown || '');
    detailBodyEl.textContent = currentText || '（暂无内容）';
  }

  document.getElementById('btn-search').addEventListener('click', searchChats);
  document.getElementById('btn-refresh').addEventListener('click', loadDashboard);
  searchInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') searchChats();
  });

  document.getElementById('btn-view-turns').addEventListener('click', () => loadChatDetail(currentChatId, 'full'));
  document.getElementById('btn-view-handoff').addEventListener('click', () => loadChatDetail(currentChatId, 'handoff'));

  document.getElementById('btn-gen-handoff').addEventListener('click', async () => {
    if (!currentChatId) return;
    const res = await sendCompanion('GCA_COMPANION_VAULT', { action: 'save_handoff', chatId: currentChatId });
    if (res?.ok) {
      currentText = res.handoffMarkdown;
      detailBodyEl.textContent = currentText;
      searchChats();
    }
  });

  document.getElementById('btn-copy-md').addEventListener('click', async () => {
    if (!currentText) return;
    await navigator.clipboard.writeText(currentText);
    detailMetaEl.textContent = '✓ 已复制到剪贴板';
  });

  document.getElementById('btn-open-url').addEventListener('click', () => {
    if (currentChatUrl && currentChatUrl.startsWith('https://gemini.google.com/')) {
      chrome.tabs.create({ url: currentChatUrl });
    }
  });

  document.getElementById('btn-del-chat').addEventListener('click', async () => {
    if (!currentChatId) return;
    await sendCompanion('GCA_COMPANION_VAULT', { action: 'delete', chatId: currentChatId });
    currentChatId = '';
    currentText = '';
    detailTitleEl.textContent = '已删除';
    detailBodyEl.textContent = '';
    loadDashboard();
  });

  const btnReconcile = document.getElementById('btn-reconcile-vault');
  if (btnReconcile) {
    btnReconcile.addEventListener('click', async () => {
      const stored = await chrome.storage.local.get('gca_gemini_sidebar_ids');
      const snap = stored?.gca_gemini_sidebar_ids;
      if (!snap || !Array.isArray(snap.ids) || snap.ids.length < 1) {
        alert('尚未获取到 Gemini 网页端左侧对话列表快照，请先打开或刷新 Gemini 网页（展开左侧边栏）后再试。');
        return;
      }
      const preview = await sendCompanion('GCA_COMPANION_VAULT', {
        action: 'reconcile_sidebar',
        visibleIds: snap.ids,
        apply: false
      });
      const missing = preview?.missingChats || [];
      if (!missing.length) {
        statsEl.textContent = '✓ 与 Gemini 网页端一致，无需清理';
        return;
      }
      const sample = missing.slice(0, 5).map((c) => `• ${c.title || c.chatId}`).join('\n');
      if (!confirm(`检测到 ${missing.length} 条对话未出现在最近捕获的 Gemini 左侧栏（请确保已展开左侧栏及折叠文件夹）：\n${sample}\n\n确认移入回收站（保留30天可恢复）？`)) {
        return;
      }
      const res = await sendCompanion('GCA_COMPANION_VAULT', {
        action: 'delete_batch',
        chatIds: missing.map((c) => c.chatId),
        reason: 'vault_page_reconcile'
      });
      if (res?.ok) {
        currentChatId = '';
        loadDashboard();
      }
    });
  }

  if (toggleFolderBtn) {
    toggleFolderBtn.addEventListener('click', async () => {
      viewMode = viewMode === 'folder' ? 'list' : 'folder';
      viewModeExplicit = true;
      try { chrome.storage.local.set({ gcaVaultViewMode: viewMode }); } catch {}
      await searchChats(false);
    });
  }

  try {
    chrome.storage.local.get({ gcaVaultViewMode: '' }, (res) => {
      if (!chrome.runtime.lastError && (res?.gcaVaultViewMode === 'folder' || res?.gcaVaultViewMode === 'list')) {
        viewMode = res.gcaVaultViewMode;
        viewModeExplicit = true;
      }
      loadDashboard();
    });
  } catch {
    loadDashboard();
  }
})();
