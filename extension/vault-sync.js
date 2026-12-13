/**
 * Gemini Chat Vault Incremental Sync & 512K Context Health Indicator
 * Zero MutationObserver on document.body: uses 1200ms idle polling + 1500ms post-stream debounce.
 * Renders an 8px health dot on #gca-orb-main without modifying Gemini composer DOM.
 */
(() => {
  'use strict';

  if (window.__GCA_VAULT_SYNC_INITIALIZED__) return;
  window.__GCA_VAULT_SYNC_INITIALIZED__ = true;

  const POLL_MS = 1200;
  const SYNC_DEBOUNCE_MS = 650;

  let lastSig = '';
  let lastChatId = '';
  let syncTimer = null;
  let lastSidebarTarget = null; // { chatId, ts }
  let lastSavedSidebarSig = '';
  let lastFolderSyncSig = '';
  let cachedChatFolderMap = {};
  let lastHealth = {
    online: false,
    healthPct: 0,
    healthLevel: 'offline',
    approxTokens: 0,
    turnCount: 0,
    title: '',
    chatId: ''
  };
  let popoverEl = null;

  const scheduleIdle = window.requestIdleCallback
    ? (fn) => window.requestIdleCallback(fn, { timeout: 1000 })
    : (fn) => window.setTimeout(fn, 60);

  function extractChatIdFromHref(href) {
    if (!href) return '';
    try {
      const u = new URL(href, location.origin);
      const m = u.pathname.match(/\/(?:app|gem\/[^/]+)\/([A-Za-z0-9_-]{6,})/);
      if (m) return `gem_${m[1]}`;
      const q = u.searchParams.get('id');
      if (q && q.length >= 6) return `gem_${q}`;
    } catch {}
    return '';
  }

  function normalizeConversationId(raw) {
    const s = String(raw || '').trim().replace(/^c_/, '');
    if (!s || s.length < 6) return '';
    return s.startsWith('gem_') ? s : `gem_${s}`;
  }

  function extractChatIdFromElement(el) {
    if (!el || el.nodeType !== 1) return '';
    const href = el.getAttribute('href') || el.querySelector?.('a[href*="/app/"], a[href*="/gem/"]')?.getAttribute('href') || '';
    const fromHref = extractChatIdFromHref(href);
    if (fromHref) return fromHref;

    const attrHost = el.hasAttribute('data-conversation-id') ? el : el.querySelector?.('[data-conversation-id]');
    if (attrHost) {
      const cid = normalizeConversationId(attrHost.getAttribute('data-conversation-id'));
      if (cid && cid !== 'gem_home_draft') return cid;
    }

    const jslogHost = el.hasAttribute('jslog') ? el : el.querySelector?.('[jslog]');
    if (jslogHost) {
      const jslog = jslogHost.getAttribute('jslog') || '';
      const jm = jslog.match(/[",\[]c_([A-Za-z0-9_-]{6,})[",\]]/);
      if (jm) return `gem_${jm[1]}`;
    }
    return '';
  }

  const SIDEBAR_ITEM_SELECTOR = [
    '[data-test-id="conversation"]',
    '[data-conversation-id]',
    'a[data-test-id="conversation"][href]',
    'nav a[href*="/app/"]',
    'nav a[href*="/gem/"]',
    'aside a[href*="/app/"]',
    'aside a[href*="/gem/"]',
    'bard-sidenav a[href*="/app/"]',
    'bard-sidenav a[href*="/gem/"]',
    '[role="navigation"] a[href*="/app/"]',
    '[role="navigation"] a[href*="/gem/"]',
    '[data-test-id="overflow-container"] a[href*="/app/"]',
    '[data-test-id="overflow-container"] a[href*="/gem/"]',
    'side-navigation-content a[href]',
    'mat-sidenav a[href*="/app/"]',
    'mat-sidenav a[href*="/gem/"]'
  ].join(', ');

  const VOYAGER_CONV_SELECTOR = [
    '.gv-floating-folder-panel__conv',
    '.gv-folder-conversation',
    '[data-folder-id][data-conversation-id]',
    'a.gv-floating-folder-panel__conv-title[href]',
    'a.gv-folder-conversation-link[href]'
  ].join(', ');

  function isMainChatContentNode(el) {
    return Boolean(
      el?.closest &&
      el.closest('#gca-sidebar-host, [data-chat-composer-dock], input-area-v2, conversation-container, model-response, user-query')
    );
  }

  function isRootBucketId(fid) {
    const s = String(fid || '').trim();
    return !s || /^__(?:uncategorized|root)__$/i.test(s);
  }

  function getVoyagerShadowRoots() {
    const roots = [];
    const seen = new Set();
    const collectFrom = (scope) => {
      if (!scope || !scope.querySelectorAll) return;
      const hosts = scope.querySelectorAll('.gv-folder-tree-host, .gv-folder-container, [data-gv-shadow-surface]');
      for (const host of hosts) {
        if (host.shadowRoot && !seen.has(host.shadowRoot)) {
          seen.add(host.shadowRoot);
          roots.push(host.shadowRoot);
          collectFrom(host.shadowRoot);
        }
      }
    };
    collectFrom(document);
    return roots;
  }

  function isSidebarDrawerOpen() {
    const els = document.querySelectorAll(SIDEBAR_ITEM_SELECTOR);
    for (const el of els) {
      if (isMainChatContentNode(el)) continue;
      const r = el.getBoundingClientRect();
      if (r.width > 16 && r.height > 10) return true;
    }
    const hostEls = document.querySelectorAll('.gv-folder-tree-host, .gv-folder-container');
    for (const host of hostEls) {
      if (isMainChatContentNode(host)) continue;
      const r = host.getBoundingClientRect();
      if (r.width > 16 && r.height > 10 && host.shadowRoot) {
        if (host.shadowRoot.querySelector('.gv-floating-folder-panel__folder-header, .gv-folder-header, .gv-floating-folder-panel__conv, .gv-folder-conversation')) {
          return true;
        }
      }
    }
    return false;
  }

  function getLoadedSidebarChatIds() {
    if (!isSidebarDrawerOpen()) return [];
    const seen = new Set();
    const ids = [];
    const addFrom = (nodes, checkMain) => {
      for (const el of nodes) {
        if (checkMain && isMainChatContentNode(el)) continue;
        const cid = extractChatIdFromElement(el);
        if (cid && cid !== 'gem_home_draft' && !seen.has(cid)) {
          seen.add(cid);
          ids.push(cid);
        }
      }
    };
    addFrom(document.querySelectorAll(SIDEBAR_ITEM_SELECTOR), true);
    for (const sr of getVoyagerShadowRoots()) {
      addFrom(sr.querySelectorAll(VOYAGER_CONV_SELECTOR), false);
    }
    return ids;
  }

  function extractTitleFromSidebarForId(chatId) {
    if (!chatId || chatId === 'gem_home_draft') return '';
    const titleSel = '.gv-floating-folder-panel__conv-title, .gv-conversation-title, .conversation-title, .title-text, .gds-label-l, [data-test-id="conversation-title"]';
    const scanNodes = (nodes, checkMain) => {
      for (const el of nodes) {
        if (checkMain && isMainChatContentNode(el)) continue;
        if (extractChatIdFromElement(el) === chatId) {
          const titleEl = el.querySelector?.(titleSel) || el;
          const t = (titleEl.getAttribute?.('title') || titleEl.textContent || '').replace(/\s+/g, ' ').trim();
          if (t && t.length >= 2 && !/^(?:Google Gemini|Gemini)$/i.test(t)) return t.slice(0, 120);
        }
      }
      return '';
    };
    const lightHit = scanNodes(document.querySelectorAll(SIDEBAR_ITEM_SELECTOR), true);
    if (lightHit) return lightHit;
    for (const sr of getVoyagerShadowRoots()) {
      const hit = scanNodes(sr.querySelectorAll(VOYAGER_CONV_SELECTOR), false);
      if (hit) return hit;
    }
    return '';
  }

  function extractVoyagerFolderMap() {
    const roots = [document, ...getVoyagerShadowRoots()];
    const folderMap = new Map();
    const chatToFolder = {};
    let orderCounter = 0;

    // Pass 1: collect Voyager folders in visual tree order
    for (const root of roots) {
      const checkMain = root === document;
      const depthStack = [];
      const headers = root.querySelectorAll(
        '.gv-floating-folder-panel__folder-header[data-folder-id], .gv-folder-header[data-folder-id]'
      );
      for (const hdr of headers) {
        if (checkMain && isMainChatContentNode(hdr)) continue;
        if (hdr.closest('.gv-floating-folder-panel__root-drop, .gv-floating-folder-panel__root-section, .gv-floating-folder-panel__root-section-title')) {
          continue;
        }
        const folderId = (hdr.getAttribute('data-folder-id') || '').trim();
        if (isRootBucketId(folderId) || folderMap.has(folderId)) continue;

        const nameEl = hdr.querySelector('.gv-floating-folder-panel__folder-name, .gv-folder-name');
        const name = (nameEl?.getAttribute('title') || nameEl?.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 120);
        if (!name) continue;

        const depthNode = hdr.closest('[data-depth]');
        const depth = Math.max(0, Math.min(10, parseInt(depthNode?.getAttribute('data-depth') || '0', 10) || 0));
        depthStack[depth] = { folderId, name };
        depthStack.length = depth + 1;

        const parentId = depth > 0 && depthStack[depth - 1] ? depthStack[depth - 1].folderId : '';
        const folderPath = depthStack
          .slice(0, depth + 1)
          .filter(Boolean)
          .map((x) => x.name)
          .join(' / ')
          .slice(0, 240);

        folderMap.set(folderId, {
          folderId,
          name,
          parentId,
          depth,
          path: folderPath || name,
          order: orderCounter++
        });
      }
    }

    // Pass 2: collect conversation -> folder assignments inside Voyager tree
    for (const root of roots) {
      const checkMain = root === document;
      const rows = root.querySelectorAll(
        '.gv-floating-folder-panel__conv[data-folder-id], .gv-folder-conversation[data-folder-id], [data-folder-id][data-conversation-id]'
      );
      for (const row of rows) {
        if (checkMain && isMainChatContentNode(row)) continue;
        const chatId = extractChatIdFromElement(row);
        if (!chatId || chatId === 'gem_home_draft') continue;
        const rawFid = (row.getAttribute('data-folder-id') || '').trim();
        if (isRootBucketId(rawFid)) {
          if (!chatToFolder[chatId]) {
            chatToFolder[chatId] = { folderId: '', folderName: '', folderPath: '' };
          }
        } else {
          const fMeta = folderMap.get(rawFid);
          chatToFolder[chatId] = {
            folderId: rawFid,
            folderName: fMeta?.name || '',
            folderPath: fMeta?.path || fMeta?.name || ''
          };
        }
      }
    }

    return {
      folders: Array.from(folderMap.values()),
      chatToFolder
    };
  }

  function persistSidebarSnapshot(ids) {
    if (!Array.isArray(ids) || ids.length < 2) return;
    const sig = ids.join(',');
    if (sig === lastSavedSidebarSig) return;
    lastSavedSidebarSig = sig;
    try {
      chrome.storage.local.set({
        gca_gemini_sidebar_ids: { ids, updatedAt: Date.now() }
      });
    } catch {}
  }

  function extractChatId() {
    const u = new URL(location.href);
    const m = u.pathname.match(/\/(?:app|gem\/[^/]+)\/([A-Za-z0-9_-]{6,})/);
    if (m) return `gem_${m[1]}`;
    const q = u.searchParams.get('id');
    if (q) return `gem_${q}`;
    return 'gem_home_draft';
  }

  function extractChatTitle() {
    const chatId = extractChatId();
    const candidates = [
      document.querySelector('[data-test-id="conversation-title"]')?.textContent,
      document.querySelector('conversation-header h1, .conversation-title')?.textContent,
      extractTitleFromSidebarForId(chatId),
      document.title
    ];
    for (const raw of candidates) {
      const cleaned = String(raw || '').replace(/\s*[-|·]\s*Google Gemini$/i, '').replace(/^(?:Google )?Gemini$/i, '').trim();
      if (cleaned && cleaned.length >= 2) return cleaned.slice(0, 120);
    }
    return 'Gemini 对话';
  }

  function extractModelLabel() {
    const btn = document.querySelector('[data-test-id*="bard-mode"], button[aria-label*="模型"], button[aria-label*="model" i]');
    return (btn?.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 48);
  }

  function cleanElementText(rootEl) {
    if (!rootEl) return '';
    const clone = rootEl.cloneNode(true);
    const removeSelectors = [
      'model-thoughts',
      '.thoughts-container',
      '[data-test-id*="thought"]',
      '[aria-label*="思考"]',
      '[aria-label*="Thought"]',
      'button',
      '[role="button"]',
      '.feedback-buttons',
      '.response-footer',
      '.code-block-decoration',
      'mat-icon'
    ];
    for (const sel of removeSelectors) {
      clone.querySelectorAll(sel).forEach((n) => n.remove());
    }
    return (clone.innerText || clone.textContent || '').replace(/\n{3,}/g, '\n\n').trim();
  }

  function extractTurnsFromDom() {
    const turns = [];
    // Gemini renders conversation-container blocks or user-query / model-response pairs
    const containers = document.querySelectorAll('conversation-container, [data-test-id="conversation-turn"], .conversation-container');
    if (containers.length > 0) {
      containers.forEach((box, idx) => {
        const uEl = box.querySelector('user-query, [data-test-id="user-query"], .user-query-container');
        if (uEl) {
          const txt = cleanElementText(uEl);
          if (txt) {
            turns.push({
              turnId: box.id ? `u_${box.id}` : `u_idx_${idx}`,
              role: 'user',
              text: txt
            });
          }
        }
        const mEl = box.querySelector('model-response, message-content, [data-test-id="model-response"], .model-response-text');
        if (mEl) {
          const txt = cleanElementText(mEl);
          if (txt) {
            turns.push({
              turnId: box.id ? `m_${box.id}` : `m_idx_${idx}`,
              role: 'model',
              text: txt
            });
          }
        }
      });
      if (turns.length > 0) return turns;
    }

    // Fallback: flat scan user-query & model-response in document order
    const nodes = document.querySelectorAll('user-query, model-response, [data-test-id="user-query"], [data-test-id="model-response"]');
    nodes.forEach((el, idx) => {
      const tag = el.tagName.toLowerCase();
      const role = tag.includes('user') || el.getAttribute('data-test-id') === 'user-query' ? 'user' : 'model';
      const txt = cleanElementText(el);
      if (txt) {
        turns.push({
          turnId: `${role[0]}_flat_${idx}`,
          role,
          text: txt
        });
      }
    });
    return turns;
  }

  function isGeminiStreaming() {
    return Boolean(
      document.querySelector('button[aria-label*="停止" i], button[aria-label*="Stop" i], [data-test-id="stop-button"], .streaming-indicator')
    );
  }

  function quickHash(str) {
    let h = 2166136261;
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return (h >>> 0).toString(16);
  }

  function ensureHealthDot() {
    const orb = document.getElementById('gca-orb-main');
    if (!orb) return null;
    let dot = orb.querySelector('#gca-vault-dot');
    if (!dot) {
      dot = document.createElement('span');
      dot.id = 'gca-vault-dot';
      dot.className = 'gca-vault-dot is-offline';
      dot.title = '对话记忆与 512K 上下文健康度（点击查看）';
      dot.addEventListener('click', (e) => {
        e.stopPropagation();
        e.preventDefault();
        if (window.__GCA_SIDEBAR__) {
          window.dispatchEvent(new CustomEvent('gca-toggle-sidebar', { detail: { tab: 'vault' } }));
        } else {
          toggleVaultPopover(orb);
        }
      });
      orb.appendChild(dot);
    }
    return dot;
  }

  function updateDotVisual() {
    const dot = ensureHealthDot();
    if (!dot) return;
    dot.classList.remove('is-green', 'is-amber', 'is-red', 'is-offline');
    if (!lastHealth.online) {
      dot.classList.add('is-offline');
      dot.title = '本地 Companion Bridge (:28797) 未连接，点击查看';
    } else {
      const lvl = lastHealth.healthLevel || 'green';
      dot.classList.add(`is-${lvl}`);
      dot.title = `上下文负载 ${lastHealth.healthPct}% (~${lastHealth.approxTokens} tokens / 512K)\n已同步 ${lastHealth.turnCount} 条消息 · 点击查看接力/记忆库`;
    }
    if (popoverEl && popoverEl.style.display !== 'none') {
      renderPopoverContent();
    }
  }

  function sendCompanion(type, payload = {}) {
    return new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage({ type, payload }, (resp) => {
          if (chrome.runtime.lastError) {
            return resolve({ ok: false, offline: true, error: chrome.runtime.lastError.message });
          }
          resolve(resp || { ok: false });
        });
      } catch (err) {
        resolve({ ok: false, offline: true, error: err?.message });
      }
    });
  }

  async function performSyncNow(force = false) {
    const chatId = extractChatId();
    if (chatId === 'gem_home_draft') {
      const h = await sendCompanion('GCA_COMPANION_HEALTH');
      lastHealth = { ...lastHealth, online: Boolean(h?.ok), chatId, title: '新对话（未开始）', turnCount: 0, approxTokens: 0, healthPct: 0, healthLevel: 'green' };
      updateDotVisual();
      return;
    }

    const turns = extractTurnsFromDom();
    const title = extractChatTitle();
    const sig = `${chatId}|${title}|${turns.length}|${quickHash(turns.map((t) => `${t.role}:${t.text}`).join('\n'))}`;
    if (!force && sig === lastSig && chatId === lastChatId) return;

    lastSig = sig;
    lastChatId = chatId;

    if (!turns.length) {
      const h = await sendCompanion('GCA_COMPANION_HEALTH');
      lastHealth = { ...lastHealth, online: Boolean(h?.ok), chatId, title };
      updateDotVisual();
      return;
    }

    const fInfo = cachedChatFolderMap[chatId] || extractVoyagerFolderMap().chatToFolder[chatId];
    const syncPayload = {
      action: 'sync',
      chatId,
      title,
      url: location.href,
      model: extractModelLabel(),
      turns
    };
    if (fInfo && fInfo.folderId) {
      syncPayload.folderId = fInfo.folderId;
      syncPayload.folderName = fInfo.folderName || '';
      syncPayload.folderPath = fInfo.folderPath || '';
    }

    const res = await sendCompanion('GCA_COMPANION_VAULT', syncPayload);

    if (res?.ok && res.chat) {
      lastHealth = {
        online: true,
        chatId: res.chat.chatId,
        title: res.chat.title,
        turnCount: res.chat.turnCount,
        approxTokens: res.chat.approxTokens,
        healthPct: res.chat.healthPct,
        healthLevel: res.chat.healthLevel
      };
      window.dispatchEvent(
        new CustomEvent('gca-vault-updated', {
          detail: { syncedChatId: res.chat.chatId, turnCount: res.chat.turnCount }
        })
      );
    } else {
      lastHealth = { ...lastHealth, online: !res?.offline };
    }
    updateDotVisual();
  }

  function scheduleSync(delayMs = SYNC_DEBOUNCE_MS) {
    if (syncTimer) clearTimeout(syncTimer);
    syncTimer = setTimeout(() => {
      scheduleIdle(() => {
        if (isGeminiStreaming()) {
          scheduleSync(1600);
          return;
        }
        performSyncNow(false);
      });
    }, delayMs);
  }

  function ensurePopover() {
    if (popoverEl) return popoverEl;
    popoverEl = document.createElement('div');
    popoverEl.id = 'gca-vault-popover';
    popoverEl.style.display = 'none';
    document.body.appendChild(popoverEl);

    document.addEventListener('click', (e) => {
      if (!popoverEl || popoverEl.style.display === 'none') return;
      if (popoverEl.contains(e.target) || e.target?.id === 'gca-vault-dot') return;
      popoverEl.style.display = 'none';
    });
    return popoverEl;
  }

  function renderPopoverContent() {
    if (!popoverEl) return;
    const lvl = !lastHealth.online ? 'offline' : (lastHealth.healthLevel || 'green');
    const badgeTxt = !lastHealth.online
      ? '离线 (:28797)'
      : lvl === 'red'
        ? `建议开新窗接力 (${lastHealth.healthPct}%)`
        : lvl === 'amber'
          ? `上下文偏长 (${lastHealth.healthPct}%)`
          : `健康 (${lastHealth.healthPct}%)`;

    popoverEl.innerHTML = `
      <div class="gca-vp-head">
        <span>本地记忆库 · 512K 体检</span>
        <span class="gca-vp-badge is-${lvl}">${badgeTxt}</span>
      </div>
      <div class="gca-vp-meta">
        <div>对话：<strong>${(lastHealth.title || 'Gemini 对话').replace(/</g, '&lt;')}</strong></div>
        <div>轮次：${lastHealth.turnCount || 0} 条 · 估算 ~${(lastHealth.approxTokens || 0).toLocaleString()} / 512,000 tokens</div>
        <div class="gca-vp-tip">提示：输入框输入 <code>@@</code> 可检索并引用历史对话或 Handoff 简报</div>
      </div>
      <div class="gca-vp-actions">
        <button type="button" data-act="handoff">生成/更新 Handoff</button>
        <button type="button" data-act="inject">复制接力简报</button>
        <button type="button" data-act="vault">打开记忆库</button>
      </div>
      <div class="gca-vp-status" id="gca-vp-status"></div>
    `;

    popoverEl.querySelectorAll('button[data-act]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const act = btn.getAttribute('data-act');
        const statusEl = popoverEl.querySelector('#gca-vp-status');
        if (act === 'vault') {
          await sendCompanion('GCA_COMPANION_OPEN_VAULT');
          popoverEl.style.display = 'none';
          return;
        }
        if (act === 'handoff') {
          if (statusEl) statusEl.textContent = '正在同步并生成接力简报...';
          await performSyncNow(true);
          const res = await sendCompanion('GCA_COMPANION_VAULT', {
            action: 'save_handoff',
            chatId: extractChatId()
          });
          if (res?.ok) {
            window.dispatchEvent(new CustomEvent('gca-vault-updated', { detail: { handoffChatId: extractChatId() } }));
          }
          if (statusEl) {
            statusEl.textContent = res?.ok ? '✓ 已生成 Handoff，可在新窗口输入 @@ 引用' : `失败: ${res?.error || '桥接离线'}`;
          }
          return;
        }
        if (act === 'inject') {
          const res = await sendCompanion('GCA_COMPANION_VAULT', {
            action: 'get',
            chatId: extractChatId(),
            mode: 'handoff'
          });
          if (res?.ok && res.handoffMarkdown) {
            await navigator.clipboard.writeText(res.handoffMarkdown).catch(() => {});
            if (statusEl) statusEl.textContent = '✓ 接力简报已复制到剪贴板（新窗口 Ctrl+V 或 @@ 均可导入）';
          } else {
            if (statusEl) statusEl.textContent = `未找到存档：请先点击“生成/更新 Handoff”`;
          }
        }
      });
    });
  }

  function toggleVaultPopover(anchorEl) {
    const pop = ensurePopover();
    if (pop.style.display !== 'none') {
      pop.style.display = 'none';
      return;
    }
    renderPopoverContent();
    pop.style.display = 'block';
    const r = anchorEl.getBoundingClientRect();
    const w = 300;
    const h = pop.offsetHeight || 190;
    const left = Math.max(12, Math.min(window.innerWidth - w - 12, r.left - w + 36));
    const top = r.top > h + 20 ? r.top - h - 10 : Math.min(window.innerHeight - h - 12, r.bottom + 10);
    pop.style.left = `${Math.round(left)}px`;
    pop.style.top = `${Math.round(top)}px`;
  }

  async function softDeleteVaultChat(chatId, reason = 'web_delete_confirmed') {
    if (!chatId || chatId === 'gem_home_draft') return false;
    const res = await sendCompanion('GCA_COMPANION_VAULT', { action: 'soft_delete', chatId, reason });
    if (res?.ok) {
      if (lastHealth.chatId === chatId) {
        lastHealth = { ...lastHealth, chatId: 'gem_home_draft', turnCount: 0, approxTokens: 0, healthPct: 0 };
        updateDotVisual();
      }
      window.dispatchEvent(new CustomEvent('gca-vault-updated', { detail: { deletedChatId: chatId } }));
      return true;
    }
    return false;
  }

  async function reconcileDeletedChats(apply = false) {
    const visibleIds = getLoadedSidebarChatIds();
    if (visibleIds.length < 1) {
      return { ok: false, error: '当前未检测到展开的 Gemini 左侧对话列表，请先展开左侧栏（含折叠文件夹）后再清理' };
    }
    return await sendCompanion('GCA_COMPANION_VAULT', {
      action: 'reconcile_sidebar',
      visibleIds,
      apply: Boolean(apply)
    });
  }

  // Real-time deletion confirmation interception (ONLY fires when explicit "Delete chat" modal confirms!)
  function captureSidebarTarget(target) {
    if (!target || !target.closest || isMainChatContentNode(target)) return;
    const row = target.closest(
      '[data-test-id="conversation"], [data-conversation-id], nav a[href*="/app/"], nav a[href*="/gem/"], bard-sidenav a[href*="/app/"], bard-sidenav a[href*="/gem/"], .conversation-items-container, mat-list-item, li'
    );
    if (!row) return;
    const cid = extractChatIdFromElement(row);
    if (cid && cid !== 'gem_home_draft') {
      lastSidebarTarget = { chatId: cid, ts: Date.now() };
    }
  }

  document.addEventListener('pointerdown', (e) => captureSidebarTarget(e.target), true);
  document.addEventListener(
    'click',
    (e) => {
      captureSidebarTarget(e.target);
      const btn = e.target && e.target.closest ? e.target.closest('button, [role="button"]') : null;
      if (!btn) return;
      const dialog = btn.closest('[role="dialog"], mat-dialog-container, [aria-modal="true"], .cdk-overlay-pane');
      if (!dialog) return;

      const btnTxt = ((btn.innerText || btn.textContent || '') + ' ' + (btn.getAttribute('aria-label') || '')).replace(/\s+/g, ' ').trim();
      if (!/^(?:删除|确认删除|永久删除|delete|confirm delete)(?:\s|$)/i.test(btnTxt)) return;

      // Guard: confirm dialog text must actually refer to deleting a chat/conversation (not attachment or prompt!)
      const dialogText = (dialog.innerText || dialog.textContent || '').replace(/\s+/g, ' ');
      const isChatDeleteDialog = /(?:删除.*(?:对话|聊天)|(?:对话|聊天).*删除|永久删除|delete.*(?:chat|conversation)|(?:chat|conversation).*delete)/i.test(dialogText);
      if (!isChatDeleteDialog) return;

      const targetId =
        lastSidebarTarget && Date.now() - lastSidebarTarget.ts < 20000
          ? lastSidebarTarget.chatId
          : extractChatId();
      if (!targetId || targetId === 'gem_home_draft') return;

      const beforeIds = getLoadedSidebarChatIds();
      const wasPresentBefore = beforeIds.includes(targetId);
      setTimeout(async () => {
        const afterIds = getLoadedSidebarChatIds();
        if (wasPresentBefore && afterIds.length >= 2 && !afterIds.includes(targetId) && extractChatId() !== targetId) {
          await softDeleteVaultChat(targetId, 'web_delete_confirmed');
        }
      }, 1200);
    },
    true
  );

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      performSyncNow(false);
    }
  });

  let folderSyncInFlight = false;
  async function syncVoyagerFoldersIfChanged() {
    if (folderSyncInFlight) return;
    const snap = extractVoyagerFolderMap();
    const assignEntries = Object.entries(snap.chatToFolder || {});
    if (!snap.folders.length && !assignEntries.length) return;

    for (const [cid, info] of assignEntries) {
      cachedChatFolderMap[cid] = info;
    }

    const sig = JSON.stringify({
      f: snap.folders.map((f) => [f.folderId, f.name, f.parentId, f.depth]),
      c: assignEntries.sort((a, b) => a[0].localeCompare(b[0])).map(([cid, v]) => [cid, v.folderId, v.folderName])
    });
    if (sig === lastFolderSyncSig) return;

    folderSyncInFlight = true;
    try {
      const res = await sendCompanion('GCA_COMPANION_VAULT', {
        action: 'sync_folders',
        folders: snap.folders,
        chatToFolder: snap.chatToFolder
      });
      if (res?.ok) {
        lastFolderSyncSig = sig;
        if (res.changed) {
          window.dispatchEvent(new CustomEvent('gca-vault-updated', { detail: { folderSync: true } }));
        }
      }
    } finally {
      folderSyncInFlight = false;
    }
  }

  // Expose lightweight snapshot API for @@ mention popup & sidebar
  window.__GCA_VAULT_SYNC__ = {
    syncNow: () => performSyncNow(true),
    getCurrentChatId: extractChatId,
    getHealth: () => ({ ...lastHealth }),
    getLoadedSidebarChatIds,
    getVoyagerFolders: extractVoyagerFolderMap,
    reconcileDeletedChats
  };

  let lastDomFingerprint = '';
  setInterval(() => {
    ensureHealthDot();
    if (document.hidden) return;
    const curId = extractChatId();

    const curSidebarIds = getLoadedSidebarChatIds();
    if (curSidebarIds.length >= 2) {
      persistSidebarSnapshot(curSidebarIds);
    }
    syncVoyagerFoldersIfChanged();

    const containerCount = document.querySelectorAll('user-query, model-response, [data-test-id="user-query"], [data-test-id="model-response"]').length;
    const tailEl = document.querySelector('model-response:last-of-type, user-query:last-of-type');
    const tailLen = tailEl ? (tailEl.textContent || '').length : 0;
    const fp = `${curId}|${extractChatTitle()}|${containerCount}|${tailLen}|${isGeminiStreaming() ? 'S' : 'I'}`;
    if (fp !== lastDomFingerprint) {
      lastDomFingerprint = fp;
      scheduleSync(isGeminiStreaming() ? 1600 : SYNC_DEBOUNCE_MS);
    }
  }, POLL_MS);

  // Initial sync pass after initial mount
  setTimeout(() => {
    ensureHealthDot();
    syncVoyagerFoldersIfChanged();
    performSyncNow(true);
  }, 1800);
})();
