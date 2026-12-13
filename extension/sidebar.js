/**
 * Right-Side Collapsible Push Dual-Tab Sidebar (Tab 1: Chat Vault Drill-Down, Tab 2: Hub Control)
 * Isolated inside Shadow DOM on documentElement; zero MutationObserver on document.body;
 * never modifies [data-chat-composer-dock] form width (keeps Voyager slider intact).
 */
(() => {
  'use strict';

  if (window.__GCA_SIDEBAR_INITIALIZED__) return;
  window.__GCA_SIDEBAR_INITIALIZED__ = true;

  const SIDEBAR_W = 390;

  let isOpen = false;
  let activeTab = 'vault'; // 'vault' | 'hub'
  let layoutMode = 'push'; // 'push' | 'overlay'
  let manualModeLock = false;
  let themeMode = 'auto'; // 'auto' | 'light' | 'dark'
  let vaultView = 'list'; // 'list' | 'detail'
  let vaultDetailMode = 'full'; // 'full' | 'handoff'
  let selectedChatId = '';
  let selectedDetail = null;
  let vaultChats = [];
  let vaultFolders = [];
  let vaultViewMode = 'list'; // 'folder' | 'list'
  let vaultViewModeExplicit = false;
  let collapsedFolderIds = new Set();
  let searchQuery = '';
  let searchDebounceTimer = null;
  let vaultScope = 'active'; // 'active' | 'archived' | 'all' | 'trash'
  const vaultLimit = 25;
  let vaultTotal = 0;
  let vaultHasMore = false;
  let vaultActiveCount = 0;
  let vaultArchivedCount = 0;
  let vaultTrashCount = 0;
  let vaultTrashItems = [];
  let confirmPurgeTrashId = '';
  let confirmEmptyTrash = false;
  let archiveSettings = { autoArchiveEnabled: false, inactiveDays: 60, maxActiveChats: 200 };
  let showArchivePanel = false;
  let cardConfirmDeleteId = '';
  let reconcilePending = null; // null | { missingChats: [...] }
  let confirmDeleteDetail = false;
  let confirmRestoreId = '';
  let hubCtrlState = null;
  let adminState = null;
  let checkpoints = [];
  let auditEntries = [];
  let auditOnlyErrors = false;
  let statusBannerText = '';

  const hostEl = document.createElement('div');
  hostEl.id = 'gca-sidebar-host';
  hostEl.style.cssText = 'position:fixed;top:0;right:0;z-index:2147483645;pointer-events:none;';
  const shadow = hostEl.attachShadow({ mode: 'open' });

  shadow.innerHTML = `
    <style>
      :host { all: initial; }
      *, *::before, *::after { box-sizing: border-box; }
      .sb-root {
        --sb-bg: #f8fafc;
        --sb-panel: #ffffff;
        --sb-panel-2: #f1f5f9;
        --sb-border: #e2e8f0;
        --sb-text: #0f172a;
        --sb-muted: #64748b;
        --sb-accent: #2563eb;
        --sb-green: #16a34a;
        --sb-amber: #d97706;
        --sb-red: #dc2626;
        --sb-handoff-bg: #e6f4ea;
        --sb-handoff-fg: #137333;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
        color: var(--sb-text);
        font-size: 13px;
        line-height: 1.45;
      }
      .sb-root.is-dark {
        --sb-bg: #0f141e;
        --sb-panel: #171e2b;
        --sb-panel-2: #1e2737;
        --sb-border: #2a3548;
        --sb-text: #e6edf7;
        --sb-muted: #94a3b8;
        --sb-accent: #4c8dff;
        --sb-handoff-bg: rgba(34, 197, 94, 0.16);
        --sb-handoff-fg: #86efac;
      }

      /* Edge Docked Trigger Pill */
      .edge-trigger {
        position: fixed;
        right: 0;
        top: 42%;
        transform: translateY(-50%);
        pointer-events: auto;
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 6px;
        padding: 10px 6px;
        border-radius: 10px 0 0 10px;
        border: 1px solid var(--sb-border);
        border-right: none;
        background: var(--sb-panel);
        color: var(--sb-text);
        box-shadow: -3px 4px 14px rgba(15, 23, 42, 0.12);
        cursor: pointer;
        user-select: none;
        transition: padding-right 0.15s ease, background 0.15s ease;
      }
      .edge-trigger:hover { padding-right: 10px; background: var(--sb-panel-2); }
      .edge-trigger.hidden { display: none; }
      .edge-trigger-dot {
        width: 8px;
        height: 8px;
        border-radius: 50%;
        background: #94a3b8;
      }
      .edge-trigger-dot.green { background: var(--sb-green); }
      .edge-trigger-dot.amber { background: var(--sb-amber); }
      .edge-trigger-dot.red { background: var(--sb-red); }
      .edge-trigger-txt {
        writing-mode: vertical-rl;
        font-size: 11.5px;
        font-weight: 600;
        letter-spacing: 1px;
      }

      /* Main Sidebar Drawer */
      .drawer {
        position: fixed;
        top: 0;
        right: 0;
        width: 390px;
        max-width: 96vw;
        height: 100vh;
        pointer-events: auto;
        background: var(--sb-bg);
        border-left: 1px solid var(--sb-border);
        box-shadow: -6px 0 28px rgba(15, 23, 42, 0.16);
        display: flex;
        flex-direction: column;
        transform: translateX(100%);
        transition: transform 0.2s ease;
      }
      .drawer.open { transform: translateX(0); }

      /* Header */
      .sb-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        padding: 10px 12px;
        background: var(--sb-panel);
        border-bottom: 1px solid var(--sb-border);
      }
      .sb-tabs {
        display: flex;
        background: var(--sb-panel-2);
        padding: 3px;
        border-radius: 8px;
        gap: 3px;
      }
      .sb-tab {
        border: none;
        background: transparent;
        color: var(--sb-muted);
        font-size: 12.5px;
        font-weight: 600;
        padding: 5px 11px;
        border-radius: 6px;
        cursor: pointer;
      }
      .sb-tab.active {
        background: var(--sb-panel);
        color: var(--sb-text);
        box-shadow: 0 1px 3px rgba(0, 0, 0, 0.08);
      }
      .sb-head-btns { display: flex; align-items: center; gap: 4px; }
      .icon-btn {
        border: 1px solid var(--sb-border);
        background: var(--sb-panel);
        color: var(--sb-text);
        border-radius: 7px;
        padding: 4px 8px;
        font-size: 11.5px;
        cursor: pointer;
      }
      .icon-btn:hover { background: var(--sb-panel-2); }

      .banner {
        padding: 6px 12px;
        background: rgba(217, 119, 6, 0.12);
        color: var(--sb-amber);
        font-size: 11.5px;
        border-bottom: 1px solid var(--sb-border);
        display: flex;
        justify-content: space-between;
        align-items: center;
        gap: 8px;
      }
      .banner.hidden { display: none; }

      .sb-body {
        flex: 1;
        overflow-y: auto;
        padding: 10px 12px 16px;
      }

      /* Buttons & Inputs */
      .btn {
        border: 1px solid var(--sb-border);
        background: var(--sb-panel);
        color: var(--sb-text);
        border-radius: 7px;
        padding: 5px 10px;
        font-size: 12px;
        font-weight: 600;
        cursor: pointer;
        white-space: nowrap;
      }
      .btn:hover { border-color: var(--sb-accent); }
      .btn.primary { background: var(--sb-accent); border-color: var(--sb-accent); color: #fff; }
      .btn.danger { color: var(--sb-red); border-color: rgba(220, 38, 38, 0.35); }
      .btn.sm { padding: 4px 8px; font-size: 11.5px; }
      .btn:disabled { opacity: 0.5; cursor: not-allowed; }
      input[type="text"], input[type="search"] {
        width: 100%;
        padding: 6px 10px;
        border-radius: 7px;
        border: 1px solid var(--sb-border);
        background: var(--sb-panel);
        color: var(--sb-text);
        font-size: 12.5px;
        outline: none;
      }
      input[type="text"]:focus, input[type="search"]:focus { border-color: var(--sb-accent); }

      /* Tab 1: Vault Compact Cards (matches user screenshot strictly) */
      .vault-toolbar {
        display: flex;
        gap: 6px;
        margin-bottom: 8px;
      }
      .health-bar {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        padding: 7px 10px;
        border-radius: 8px;
        border: 1px solid var(--sb-border);
        background: var(--sb-panel);
        margin-bottom: 10px;
        font-size: 12px;
      }
      .dot {
        display: inline-block;
        width: 8px;
        height: 8px;
        border-radius: 50%;
        flex-shrink: 0;
        background: #94a3b8;
      }
      .dot.green { background: var(--sb-green); }
      .dot.amber { background: var(--sb-amber); }
      .dot.red { background: var(--sb-red); }

      .confirm-box {
        padding: 8px 10px;
        border-radius: 8px;
        border: 1px solid rgba(217, 119, 6, 0.45);
        background: rgba(217, 119, 6, 0.08);
        margin-bottom: 10px;
        font-size: 12px;
      }
      .confirm-box-btns { display: flex; gap: 6px; margin-top: 6px; justify-content: flex-end; }

      .chat-list { display: flex; flex-direction: column; gap: 8px; }
      .chat-card {
        padding: 10px 12px;
        border-radius: 10px;
        border: 1px solid var(--sb-border);
        background: var(--sb-panel);
        cursor: pointer;
        transition: border-color 0.14s ease, box-shadow 0.14s ease;
      }
      .chat-card:hover {
        border-color: #93c5fd;
        box-shadow: 0 2px 8px rgba(37, 99, 235, 0.08);
      }
      .chat-card-row1 {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 6px;
        font-weight: 600;
        font-size: 13.5px;
        color: var(--sb-text);
      }
      .chat-card-main {
        display: flex;
        align-items: center;
        gap: 7px;
        min-width: 0;
        flex: 1;
      }
      .chat-card-title {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .card-hover-acts {
        display: flex;
        align-items: center;
        gap: 3px;
        opacity: 0;
        transition: opacity 0.12s ease;
        flex-shrink: 0;
      }
      .chat-card:hover .card-hover-acts,
      .card-hover-acts.always-show { opacity: 1; }
      .mini-act-btn {
        border: 1px solid var(--sb-border);
        background: var(--sb-panel-2);
        color: var(--sb-muted);
        border-radius: 5px;
        padding: 1px 6px;
        font-size: 11px;
        cursor: pointer;
        line-height: 1.4;
      }
      .mini-act-btn:hover { color: var(--sb-text); border-color: var(--sb-accent); }
      .mini-act-btn.is-pinned { color: var(--sb-amber); border-color: rgba(217, 119, 6, 0.45); opacity: 1; }
      .mini-act-btn.danger { color: var(--sb-red); border-color: rgba(220, 38, 38, 0.45); }
      .scope-bar {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 4px;
        margin-bottom: 8px;
      }
      .scope-pills { display: flex; gap: 4px; flex-wrap: wrap; }
      .arch-pill {
        display: inline-block;
        margin-top: 6px;
        margin-left: 5px;
        padding: 2px 7px;
        border-radius: 6px;
        font-size: 11px;
        font-weight: 600;
        background: var(--sb-panel-2);
        color: var(--sb-muted);
      }
      .folder-pill {
        display: inline-block;
        margin-top: 6px;
        margin-left: 5px;
        padding: 2px 7px;
        border-radius: 6px;
        font-size: 11px;
        font-weight: 600;
        background: rgba(37, 99, 235, 0.1);
        color: var(--sb-accent);
      }
      .view-bar {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 6px;
        margin-bottom: 8px;
      }
      .view-pills { display: flex; gap: 4px; }
      .link-btn {
        border: none;
        background: transparent;
        color: var(--sb-muted);
        font-size: 11.5px;
        cursor: pointer;
        padding: 2px 4px;
      }
      .link-btn:hover { color: var(--sb-accent); }
      .vault-folder-group { margin-bottom: 9px; }
      .vault-folder-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 6px;
        width: 100%;
        padding: 6px 9px;
        border-radius: 8px;
        border: 1px solid var(--sb-border);
        background: var(--sb-panel-2);
        color: var(--sb-text);
        font-size: 12px;
        font-weight: 600;
        cursor: pointer;
        text-align: left;
      }
      .vault-folder-head:hover { border-color: var(--sb-accent); }
      .vault-folder-left {
        display: flex;
        align-items: center;
        gap: 5px;
        min-width: 0;
        flex: 1;
      }
      .vault-folder-caret { font-size: 11px; color: var(--sb-muted); width: 12px; flex-shrink: 0; }
      .vault-folder-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .vault-folder-count { color: var(--sb-muted); font-size: 11px; font-weight: 500; flex-shrink: 0; }
      .vault-folder-time { color: var(--sb-muted); font-size: 11px; font-weight: 400; flex-shrink: 0; }
      .vault-folder-body {
        display: flex;
        flex-direction: column;
        gap: 7px;
        padding: 7px 0 2px 10px;
        border-left: 2px solid var(--sb-border);
        margin-left: 9px;
        margin-top: 5px;
      }
      .archive-box {
        padding: 9px 10px;
        border-radius: 8px;
        border: 1px solid var(--sb-border);
        background: var(--sb-panel);
        margin-bottom: 9px;
        font-size: 12px;
      }
      .archive-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        margin-top: 6px;
      }
      .archive-box select {
        padding: 3px 6px;
        border-radius: 6px;
        border: 1px solid var(--sb-border);
        background: var(--sb-panel-2);
        color: var(--sb-text);
        font-size: 12px;
      }
      .load-more-btn {
        width: 100%;
        margin-top: 9px;
        padding: 7px 10px;
      }
      .chat-card-row2 {
        display: flex;
        justify-content: space-between;
        align-items: center;
        gap: 8px;
        margin-top: 5px;
        font-size: 12px;
        color: var(--sb-muted);
      }
      .handoff-pill {
        display: inline-block;
        margin-top: 6px;
        padding: 2px 8px;
        border-radius: 6px;
        font-size: 11.5px;
        font-weight: 600;
        background: var(--sb-handoff-bg);
        color: var(--sb-handoff-fg);
      }

      /* Drill-down Detail */
      .detail-head {
        display: flex;
        align-items: center;
        gap: 8px;
        margin-bottom: 8px;
      }
      .detail-title {
        font-weight: 700;
        font-size: 13.5px;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        flex: 1;
      }
      .seg-row {
        display: flex;
        gap: 6px;
        margin-bottom: 8px;
      }
      .detail-actions {
        display: flex;
        flex-wrap: wrap;
        gap: 6px;
        margin-bottom: 8px;
      }
      .detail-content {
        background: var(--sb-panel);
        border: 1px solid var(--sb-border);
        border-radius: 9px;
        padding: 10px 12px;
        font-size: 12.5px;
        line-height: 1.6;
        white-space: pre-wrap;
        word-break: break-word;
        max-height: calc(100vh - 235px);
        overflow-y: auto;
      }

      /* Tab 2: Hub Control */
      .section-card {
        background: var(--sb-panel);
        border: 1px solid var(--sb-border);
        border-radius: 10px;
        padding: 10px 12px;
        margin-bottom: 10px;
      }
      .section-title {
        font-size: 12px;
        font-weight: 700;
        color: var(--sb-muted);
        margin-bottom: 8px;
        display: flex;
        justify-content: space-between;
        align-items: center;
      }
      .svc-pills { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 8px; }
      .svc-pill {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        padding: 3px 8px;
        border-radius: 999px;
        border: 1px solid var(--sb-border);
        background: var(--sb-panel-2);
        font-size: 11.5px;
      }
      .btn-grid-3 { display: grid; grid-template-columns: 1fr 1fr 1fr; gap: 6px; }
      .switch-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 6px 0;
        border-bottom: 1px solid var(--sb-border);
        font-size: 12.5px;
      }
      .switch-row:last-child { border-bottom: none; padding-bottom: 0; }
      .folder-row {
        display: flex;
        align-items: center;
        gap: 6px;
        padding: 6px 8px;
        border-radius: 7px;
        border: 1px solid var(--sb-border);
        background: var(--sb-panel-2);
        margin-bottom: 6px;
      }
      .folder-path {
        flex: 1;
        min-width: 0;
        font-family: ui-monospace, Consolas, monospace;
        font-size: 11.5px;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .folder-add-row { display: flex; gap: 5px; margin-top: 6px; }
      .cp-item, .audit-item {
        padding: 6px 8px;
        border-radius: 7px;
        border: 1px solid var(--sb-border);
        background: var(--sb-panel-2);
        margin-bottom: 6px;
        font-size: 11.5px;
      }
      .cp-row { display: flex; justify-content: space-between; align-items: center; gap: 6px; }
      .muted { color: var(--sb-muted); font-size: 12px; }
      .toast-line {
        padding: 6px 12px;
        background: var(--sb-panel);
        border-top: 1px solid var(--sb-border);
        font-size: 11.5px;
        color: var(--sb-accent);
        min-height: 28px;
      }
    </style>

    <div class="sb-root" id="sb-root">
      <button type="button" class="edge-trigger" id="edge-trigger" title="展开右侧 Vault & Hub 中控侧边栏 (Alt+B)">
        <span class="edge-trigger-dot" id="edge-dot"></span>
        <span class="edge-trigger-txt">记忆库 · 中控</span>
      </button>

      <aside class="drawer" id="drawer" aria-label="Gemini Vault & Hub 中控侧边栏">
        <div class="sb-head">
          <div class="sb-tabs">
            <button type="button" class="sb-tab active" data-tab="vault">记忆库 Vault</button>
            <button type="button" class="sb-tab" data-tab="hub">Hub 中控</button>
          </div>
          <div class="sb-head-btns">
            <button type="button" class="icon-btn" id="btn-mode" title="切换 推挤分栏 / 浮层模式">推挤</button>
            <button type="button" class="icon-btn" id="btn-theme" title="切换浅色/深色主题">☀</button>
            <button type="button" class="icon-btn" id="btn-close" title="收起侧边栏 (Alt+B)">✕</button>
          </div>
        </div>

        <div class="banner hidden" id="sb-banner">
          <span id="sb-banner-text"></span>
          <button type="button" class="btn sm" id="sb-banner-force-push">切回推挤</button>
        </div>

        <div class="sb-body" id="sb-body"></div>
        <div class="toast-line" id="sb-toast">就绪</div>
      </aside>
    </div>
  `;

  (document.documentElement || document.body).appendChild(hostEl);

  const rootEl = shadow.getElementById('sb-root');
  const edgeTrigger = shadow.getElementById('edge-trigger');
  const edgeDot = shadow.getElementById('edge-dot');
  const drawerEl = shadow.getElementById('drawer');
  const bodyEl = shadow.getElementById('sb-body');
  const bannerEl = shadow.getElementById('sb-banner');
  const bannerTextEl = shadow.getElementById('sb-banner-text');
  const btnMode = shadow.getElementById('btn-mode');
  const btnTheme = shadow.getElementById('btn-theme');
  const toastEl = shadow.getElementById('sb-toast');

  function sendMsg(type, payload = {}) {
    return new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage({ type, ...payload }, (resp) => {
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

  function showStatus(msg) {
    if (toastEl) toastEl.textContent = msg || '就绪';
  }

  function esc(s) {
    return String(s || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function formatDateYmdHm(ts) {
    if (!ts) return '';
    try {
      const d = new Date(ts);
      if (Number.isNaN(d.getTime())) return '';
      const parts = new Intl.DateTimeFormat('zh-CN', {
        timeZone: 'Asia/Shanghai',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false
      }).formatToParts(d);
      const get = (t) => parts.find((p) => p.type === t)?.value || '00';
      return `${get('year')}-${get('month')}-${get('day')} ${get('hour')}:${get('minute')}`;
    } catch {
      return '';
    }
  }

  function formatBeijingTime(ts, withDate = false) {
    if (!ts) return '';
    try {
      const d = new Date(ts);
      if (Number.isNaN(d.getTime())) return String(ts).slice(withDate ? 0 : 11, 19);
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
      const hms = `${get('hour')}:${get('minute')}:${get('second')}`;
      return withDate ? `${get('year')}-${get('month')}-${get('day')} ${hms}` : hms;
    } catch {
      return String(ts).slice(withDate ? 0 : 11, 19);
    }
  }

  function detectDarkTheme() {
    if (themeMode === 'dark') return true;
    if (themeMode === 'light') return false;
    try {
      const bg = window.getComputedStyle(document.body).backgroundColor || '';
      const m = bg.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
      if (m) {
        const lum = 0.2126 * Number(m[1]) + 0.7152 * Number(m[2]) + 0.0722 * Number(m[3]);
        return lum < 128;
      }
    } catch {}
    return false;
  }

  function applyTheme() {
    const dark = detectDarkTheme();
    rootEl.classList.toggle('is-dark', dark);
    btnTheme.textContent = themeMode === 'auto' ? (dark ? '🌙' : '☀') : themeMode === 'dark' ? '🌙' : '☀';
  }

  function detectCanvasOpen() {
    const panels = document.querySelectorAll('immersive-panel, [data-test-id="immersive-panel"], code-immersive-panel');
    for (const p of panels) {
      const r = p.getBoundingClientRect();
      if (r.width > 240 && r.height > 120) return true;
    }
    return false;
  }

  function syncHtmlLayoutAttrs() {
    const html = document.documentElement;
    if (isOpen) {
      html.setAttribute('data-gca-sidebar-open', 'true');
      html.setAttribute('data-gca-sidebar-mode', layoutMode);
      drawerEl.classList.add('open');
      edgeTrigger.classList.add('hidden');
    } else {
      html.removeAttribute('data-gca-sidebar-open');
      html.removeAttribute('data-gca-sidebar-mode');
      drawerEl.classList.remove('open');
      edgeTrigger.classList.remove('hidden');
    }
    btnMode.textContent = layoutMode === 'push' ? '推挤' : '浮层';
    if (statusBannerText && layoutMode === 'overlay') {
      bannerTextEl.textContent = statusBannerText;
      bannerEl.classList.remove('hidden');
    } else {
      bannerEl.classList.add('hidden');
    }
    window.dispatchEvent(new CustomEvent('gca-sidebar-layout-change', { detail: { isOpen, layoutMode, width: SIDEBAR_W } }));
  }

  function evaluateCanvasCoexistence() {
    if (!isOpen || manualModeLock) return;
    const canvasOpen = detectCanvasOpen();
    if (canvasOpen && window.innerWidth < 1360) {
      if (layoutMode !== 'overlay') {
        layoutMode = 'overlay';
        statusBannerText = '检测到右侧 Canvas，已自动切换浮层模式';
        syncHtmlLayoutAttrs();
      }
    } else if (layoutMode === 'overlay' && statusBannerText) {
      layoutMode = 'push';
      statusBannerText = '';
      syncHtmlLayoutAttrs();
    }
  }

  function setSidebarOpen(nextOpen, targetTab = null) {
    isOpen = Boolean(nextOpen);
    if (targetTab) {
      activeTab = targetTab;
      shadow.querySelectorAll('.sb-tab').forEach((b) => b.classList.toggle('active', b.getAttribute('data-tab') === activeTab));
    }
    applyTheme();
    evaluateCanvasCoexistence();
    syncHtmlLayoutAttrs();
    try {
      chrome.storage.local.set({ gcaSidebarOpen: isOpen, gcaSidebarTab: activeTab });
    } catch {}
    if (isOpen) {
      refreshActiveTabData();
    }
  }

  async function loadVaultList(append = false) {
    if (vaultScope === 'trash') {
      const trRes = await sendMsg('GCA_COMPANION_VAULT', { payload: { action: 'list_trash' } });
      if (trRes?.ok) {
        vaultTrashItems = trRes.items || [];
        vaultTrashCount = Number(trRes.trashCount ?? vaultTrashItems.length);
        vaultActiveCount = Number(trRes.activeCount || 0);
        vaultArchivedCount = Number(trRes.archivedCount || 0);
      } else {
        vaultTrashItems = [];
      }
      vaultHasMore = false;
      return;
    }

    const offset = append ? vaultChats.length : 0;
    const reqLimit = vaultViewMode === 'folder' ? 200 : vaultLimit;
    let [res, polRes] = await Promise.all([
      sendMsg('GCA_COMPANION_VAULT', {
        payload: {
          action: 'search',
          query: searchQuery,
          limit: reqLimit,
          offset,
          scope: vaultScope
        }
      }),
      append
        ? Promise.resolve(null)
        : sendMsg('GCA_COMPANION_VAULT', { payload: { action: 'archive_policy' } })
    ]);
    if (res?.ok) {
      let incoming = res.chats || [];
      vaultFolders = Array.isArray(res.folders) ? res.folders : [];
      if (
        !append &&
        !vaultViewModeExplicit &&
        vaultViewMode !== 'folder' &&
        (vaultFolders.length > 0 || incoming.some((c) => c.folderId))
      ) {
        vaultViewMode = 'folder';
        if (res.hasMore) {
          const fullRes = await sendMsg('GCA_COMPANION_VAULT', {
            payload: { action: 'search', query: searchQuery, limit: 200, offset: 0, scope: vaultScope }
          });
          if (fullRes?.ok) {
            res = fullRes;
            incoming = res.chats || [];
            vaultFolders = Array.isArray(res.folders) ? res.folders : vaultFolders;
          }
        }
      }
      vaultChats = append ? [...vaultChats, ...incoming] : incoming;
      vaultTotal = Number(res.total || vaultChats.length);
      vaultHasMore = Boolean(res.hasMore);
      vaultActiveCount = Number(res.activeCount || 0);
      vaultArchivedCount = Number(res.archivedCount || 0);
      vaultTrashCount = Number(res.trashCount || 0);
    } else if (!append) {
      vaultChats = [];
      vaultFolders = [];
      vaultTotal = 0;
      vaultHasMore = false;
    }
    if (polRes?.ok && polRes.settings) {
      archiveSettings = polRes.settings;
    }
    const health = window.__GCA_VAULT_SYNC__?.getHealth?.();
    if (edgeDot) {
      edgeDot.className = `edge-trigger-dot ${health?.online ? (health.healthLevel || 'green') : ''}`;
    }
  }

  async function loadVaultDetail(chatId, mode = 'full') {
    selectedChatId = chatId;
    vaultDetailMode = mode;
    confirmDeleteDetail = false;
    const res = await sendMsg('GCA_COMPANION_VAULT', {
      payload: { action: 'get', chatId, mode }
    });
    selectedDetail = res?.ok ? res : { ok: false, error: res?.error || '读取失败' };
    vaultView = 'detail';
    renderBody();
  }

  async function injectDetailToEditor(chatItem, forceHandoff = false) {
    const helper = window.__GCA_EDITOR_HELPER__;
    const editor = helper?.findGeminiEditor?.();
    if (!helper || !editor) {
      showStatus('未找到当前 Gemini 输入框，请先点击输入框');
      return;
    }
    editor.focus();
    if (forceHandoff) {
      const hRes = await sendMsg('GCA_COMPANION_VAULT', {
        payload: { action: 'get', chatId: chatItem.chatId, mode: 'handoff' }
      });
      if (hRes?.ok && hRes.handoffMarkdown) {
        await helper.pasteTextToEditor(editor, `${hRes.handoffMarkdown}\n`);
        showStatus('✓ 已将 Handoff 简报注入当前输入框');
      }
      return;
    }

    const res = await sendMsg('GCA_COMPANION_VAULT', {
      payload: { action: 'get', chatId: chatItem.chatId, mode: 'full', maxChars: 120000 }
    });
    if (!res?.ok) {
      showStatus(`读取失败: ${res?.error || '未知错误'}`);
      return;
    }
    const bytes = Number(res.byteSize || new Blob([res.markdown || '']).size);
    if (bytes <= 12 * 1024) {
      await helper.pasteTextToEditor(editor, `${res.markdown}\n`);
      showStatus(`✓ 已直接内联引用《${chatItem.title}》`);
      return;
    }
    if (bytes <= 90 * 1024) {
      const safeTitle = (chatItem.title || chatItem.chatId).replace(/[\\/:*?"<>|]/g, '_').slice(0, 48);
      const blob = new Blob([res.markdown || ''], { type: 'text/markdown;charset=utf-8' });
      const file = new File([blob], `${safeTitle}.md`, { type: 'text/markdown' });
      await helper.pasteFilesToEditor(editor, [file]);
      await helper.pasteTextToEditor(editor, `（已附加历史对话《${chatItem.title || chatItem.chatId}》，约 ${Math.round(bytes / 1024)}KB） `);
      showStatus(`✓ 已作为 .md 附件注入 (${Math.round(bytes / 1024)}KB)`);
      return;
    }
    const outRes = await sendMsg('GCA_COMPANION_VAULT', {
      payload: { action: 'get', chatId: chatItem.chatId, mode: 'outline' }
    });
    const text = outRes?.ok
      ? `${outRes.outlineMarkdown}\n\n（该对话超过 90KB，已仅注入大纲；如需检索细节请调用 vault_lookup 或读取 \`${outRes.filePath}\`）\n`
      : `参考历史对话: ${chatItem.title} (\`${res.filePath}\`)\n`;
    await helper.pasteTextToEditor(editor, text);
    showStatus('✓ 超过 90KB：已注入大纲 + 按需检索路径');
  }

  async function loadHubData() {
    // Decouple slow :28796 presence check (~700ms) from fast :28797 admin calls (~15ms)
    const ctrlPromise = sendMsg('GHC_GET_STATUS').then((ctrlRes) => {
      hubCtrlState = ctrlRes || null;
      if (isOpen && activeTab === 'hub') {
        const st = hubCtrlState?.services || {};
        const pills = bodyEl.querySelectorAll('.svc-pill .dot');
        if (pills.length >= 4) {
          pills[0].className = `dot ${st.core ? 'green' : ''}`;
          pills[1].className = `dot ${st.admin ? 'green' : ''}`;
          pills[2].className = `dot ${st.tunnel ? 'green' : ''}`;
          pills[3].className = `dot ${st.bridge ? 'green' : ''}`;
        }
      }
      return ctrlRes;
    });

    const [admRes, cpRes, audRes] = await Promise.all([
      sendMsg('GCA_COMPANION_ADMIN', { payload: { action: 'state' } }),
      sendMsg('GCA_COMPANION_ADMIN', { payload: { action: 'checkpoints', limit: 12 } }),
      sendMsg('GCA_COMPANION_ADMIN', { payload: { action: 'audit', limit: 25, onlyErrors: auditOnlyErrors } })
    ]);
    adminState = admRes?.ok ? admRes : { ok: false, error: admRes?.error || '管理台未就绪' };
    checkpoints = cpRes?.ok ? cpRes.checkpoints || [] : [];
    auditEntries = audRes?.ok ? audRes.entries || [] : [];
    // Do not block initial render on ctrlPromise; it updates status pills in-place when ready
    void ctrlPromise;
  }

  async function refreshActiveTabData() {
    // Render cached view immediately on open/tab switch so UI never freezes
    renderBody();
    if (activeTab === 'vault') {
      await loadVaultList();
    } else {
      await loadHubData();
    }
    renderBody();
  }

  function renderVaultTab() {
    if (vaultView === 'detail' && selectedDetail) {
      const meta = vaultChats.find((c) => c.chatId === selectedChatId) || selectedDetail.chat || {};
      const title = selectedDetail.title || meta.title || selectedChatId;
      const url = selectedDetail.chat?.url || meta.url || '';
      const txt = vaultDetailMode === 'handoff'
        ? (selectedDetail.handoffMarkdown || '（暂无 Handoff 简报，点击下方“生成 Handoff”即可生成）')
        : (selectedDetail.markdown || '（暂无对话内容）');

      bodyEl.innerHTML = `
        <div class="detail-head">
          <button type="button" class="btn sm" id="v-back">← 返回</button>
          <span class="detail-title" title="${esc(title)}">${esc(title)}</span>
          <span class="dot ${esc(meta.healthLevel || 'green')}"></span>
        </div>
        <div class="seg-row">
          <button type="button" class="btn sm ${vaultDetailMode === 'full' ? 'primary' : ''}" id="v-mode-full">完整记录</button>
          <button type="button" class="btn sm ${vaultDetailMode === 'handoff' ? 'primary' : ''}" id="v-mode-handoff">Handoff 简报</button>
        </div>
        <div class="detail-actions">
          <button type="button" class="btn sm primary" id="v-inject">插入 @@ 引用</button>
          <button type="button" class="btn sm" id="v-gen-handoff">生成 Handoff</button>
          <button type="button" class="btn sm" id="v-pin">${meta.pinned ? '取消置顶' : '★ 置顶'}</button>
          <button type="button" class="btn sm" id="v-arch">${meta.archived ? '恢复活跃' : '移入归档'}</button>
          <button type="button" class="btn sm" id="v-copy">复制</button>
          ${url && url.startsWith('https://gemini.google.com/') ? '<button type="button" class="btn sm" id="v-open-url">原链接</button>' : ''}
          <button type="button" class="btn sm danger" id="v-del">${confirmDeleteDetail ? '确认删除?' : '删除'}</button>
        </div>
        <div class="detail-content">${esc(txt)}</div>
      `;

      shadow.getElementById('v-back').addEventListener('click', () => {
        vaultView = 'list';
        confirmDeleteDetail = false;
        renderBody();
      });
      shadow.getElementById('v-mode-full').addEventListener('click', () => loadVaultDetail(selectedChatId, 'full'));
      shadow.getElementById('v-mode-handoff').addEventListener('click', () => loadVaultDetail(selectedChatId, 'handoff'));
      shadow.getElementById('v-inject').addEventListener('click', () =>
        injectDetailToEditor({ chatId: selectedChatId, title }, vaultDetailMode === 'handoff')
      );
      shadow.getElementById('v-gen-handoff').addEventListener('click', async () => {
        showStatus('正在生成 Handoff...');
        const r = await sendMsg('GCA_COMPANION_VAULT', { payload: { action: 'save_handoff', chatId: selectedChatId } });
        if (r?.ok) {
          showStatus('✓ 已生成 Handoff 简报');
          await loadVaultList(false);
          await loadVaultDetail(selectedChatId, 'handoff');
        }
      });
      shadow.getElementById('v-pin').addEventListener('click', async () => {
        const nextPin = !meta.pinned;
        const r = await sendMsg('GCA_COMPANION_VAULT', { payload: { action: 'set_flags', chatId: selectedChatId, pinned: nextPin } });
        if (r?.ok) {
          showStatus(nextPin ? '★ 已置顶（自动归档跳过）' : '已取消置顶');
          await loadVaultList(false);
          await loadVaultDetail(selectedChatId, vaultDetailMode);
        }
      });
      shadow.getElementById('v-arch').addEventListener('click', async () => {
        const nextArch = !meta.archived;
        const r = await sendMsg('GCA_COMPANION_VAULT', { payload: { action: 'set_flags', chatId: selectedChatId, archived: nextArch } });
        if (r?.ok) {
          showStatus(nextArch ? '✓ 已移入冷归档（关键词仍可搜索）' : '✓ 已恢复到活跃区');
          await loadVaultList(false);
          await loadVaultDetail(selectedChatId, vaultDetailMode);
        }
      });
      shadow.getElementById('v-copy').addEventListener('click', async () => {
        await navigator.clipboard.writeText(txt).catch(() => {});
        showStatus('✓ 已复制到剪贴板');
      });
      const openUrlBtn = shadow.getElementById('v-open-url');
      if (openUrlBtn) {
        openUrlBtn.addEventListener('click', () => {
          window.open(url, '_blank', 'noopener');
        });
      }
      shadow.getElementById('v-del').addEventListener('click', async () => {
        if (!confirmDeleteDetail) {
          confirmDeleteDetail = true;
          renderBody();
          return;
        }
        const r = await sendMsg('GCA_COMPANION_VAULT', { payload: { action: 'delete', chatId: selectedChatId, reason: 'manual_detail' } });
        if (r?.ok) {
          vaultView = 'list';
          confirmDeleteDetail = false;
          showStatus('✓ 已移入回收站（30天内可恢复）');
          await loadVaultList(false);
          renderBody();
        }
      });
      return;
    }

    let health = window.__GCA_VAULT_SYNC__?.getHealth?.() || { online: false, approxTokens: 0, healthPct: 0, healthLevel: 'green' };
    if (!(health.approxTokens > 0)) {
      const curId = window.__GCA_VAULT_SYNC__?.getCurrentChatId?.();
      const matched = curId ? vaultChats.find((c) => c.chatId === curId) : null;
      if (matched) {
        health = {
          online: true,
          approxTokens: matched.approxTokens || 0,
          healthPct: matched.healthPct || 0,
          healthLevel: matched.healthLevel || 'green'
        };
      }
    }

    const archivePanelHtml = showArchivePanel
      ? `
        <div class="archive-box">
          <label style="display:flex;align-items:center;gap:6px;font-weight:600;">
            <input type="checkbox" id="v-arch-enabled" ${archiveSettings.autoArchiveEnabled ? 'checked' : ''} />
            开启自动冷归档（保留原文、不删文件、自动生成 Handoff）
          </label>
          <div class="archive-row">
            <span>未活跃天数阈值</span>
            <select id="v-arch-days">
              ${[30, 60, 90, 180].map((d) => `<option value="${d}" ${archiveSettings.inactiveDays === d ? 'selected' : ''}>${d} 天</option>`).join('')}
            </select>
          </div>
          <div class="archive-row">
            <span>活跃区保留上限</span>
            <select id="v-arch-max">
              ${[100, 200, 500].map((n) => `<option value="${n}" ${archiveSettings.maxActiveChats === n ? 'selected' : ''}>${n} 条</option>`).join('')}
            </select>
          </div>
          <div class="confirm-box-btns" style="margin-top:8px;">
            <button type="button" class="btn sm" id="v-arch-save">保存规则</button>
            <button type="button" class="btn sm primary" id="v-arch-run">立即归档整理</button>
          </div>
        </div>`
      : '';

    const reconcileHtml = reconcilePending
      ? `
        <div class="confirm-box">
          <div>检测到 <strong>${reconcilePending.missingChats.length}</strong> 条不在当前已加载左侧栏中：</div>
          <div class="muted" style="margin-top:3px;line-height:1.4;">注：仅对照当前已加载的左侧栏及文件夹；未滚动到的更早对话请取消勾选，清理后移入回收站保留30天可恢复。</div>
          <div style="max-height:140px;overflow-y:auto;margin-top:6px;display:flex;flex-direction:column;gap:4px;">
            ${reconcilePending.missingChats
              .map(
                (c) => `
              <label style="display:flex;align-items:center;gap:6px;font-size:12px;">
                <input type="checkbox" class="v-rec-cb" value="${esc(c.chatId)}" checked />
                <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(c.title || c.chatId)}</span>
              </label>`
              )
              .join('')}
          </div>
          <div class="confirm-box-btns">
            <button type="button" class="btn sm" id="v-rec-cancel">取消</button>
            <button type="button" class="btn sm danger" id="v-rec-apply">移入回收站</button>
          </div>
        </div>`
      : '';

    const trashHeaderBtn =
      vaultTrashCount > 0 || vaultScope === 'trash'
        ? `<button type="button" class="btn sm ${vaultScope === 'trash' ? 'primary' : ''}" data-scope="trash">回收站 (${vaultTrashCount})</button>`
        : '';

    const renderChatCardHtml = (c, showFolderTag) => {
      const isConfirmDel = cardConfirmDeleteId === c.chatId;
      const folderLabel = c.folderPath || c.folderName || '';
      return `
        <div class="chat-card" data-chat-id="${esc(c.chatId)}">
          <div class="chat-card-row1">
            <div class="chat-card-main">
              <span class="dot ${esc(c.healthLevel || 'green')}"></span>
              <span class="chat-card-title">${c.pinned ? '★ ' : ''}${esc(c.title || c.chatId)}</span>
            </div>
            <div class="card-hover-acts ${c.pinned || isConfirmDel ? 'always-show' : ''}">
              <button type="button" class="mini-act-btn ${c.pinned ? 'is-pinned' : ''}" data-card-pin="${esc(c.chatId)}" title="${c.pinned ? '取消置顶' : '置顶（不参与自动归档）'}">${c.pinned ? '★' : '☆'}</button>
              <button type="button" class="mini-act-btn ${isConfirmDel ? 'danger' : ''}" data-card-del="${esc(c.chatId)}" title="移入回收站（30天内可恢复）">${isConfirmDel ? '确认?' : '×'}</button>
            </div>
          </div>
          <div class="chat-card-row2">
            <span>${c.turnCount || 0} 条 · ${c.healthPct || 0}%/512K</span>
            <span>${esc(formatDateYmdHm(c.updatedAt))}</span>
          </div>
          <div>
            ${c.hasHandoff ? '<span class="handoff-pill">★ 已生成 Handoff 简报</span>' : ''}
            ${c.archived ? '<span class="arch-pill">已归档</span>' : ''}
            ${showFolderTag && folderLabel ? `<span class="folder-pill">📁 ${esc(folderLabel)}</span>` : ''}
          </div>
        </div>`;
    };

    const buildFolderGroups = () => {
      const folderCatalog = new Map((vaultFolders || []).map((f) => [f.folderId, f]));
      const groupsMap = new Map();
      for (const c of vaultChats) {
        const key = c.folderId ? String(c.folderId) : '__uncategorized__';
        const isUncat = key === '__uncategorized__';
        if (!groupsMap.has(key)) {
          const cat = isUncat ? null : folderCatalog.get(key);
          const label = isUncat
            ? '未归类对话'
            : (c.folderPath || c.folderName || cat?.path || cat?.name || '未命名文件夹');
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
      return groups;
    };

    let folderGroups = [];
    let listHtml = '';
    if (vaultScope === 'trash') {
      listHtml = `
        <div class="archive-box" style="display:flex;justify-content:space-between;align-items:center;">
          <span class="muted">误删对话保留 30 天，可一键恢复</span>
          ${
            vaultTrashItems.length
              ? `<button type="button" class="btn sm danger" id="v-trash-empty">${confirmEmptyTrash ? '确认清空全部?' : '清空回收站'}</button>`
              : ''
          }
        </div>
        <div class="chat-list">
          ${
            vaultTrashItems.length
              ? vaultTrashItems
                  .map((c) => {
                    const isConfirmPurge = confirmPurgeTrashId === c.chatId;
                    return `
                  <div class="chat-card" style="cursor:default;">
                    <div class="chat-card-row1">
                      <div class="chat-card-main">
                        <span class="dot ${esc(c.healthLevel || 'green')}"></span>
                        <span class="chat-card-title">${esc(c.title || c.chatId)}</span>
                      </div>
                      <div class="card-hover-acts always-show">
                        <button type="button" class="mini-act-btn" data-trash-restore="${esc(c.chatId)}">恢复</button>
                        <button type="button" class="mini-act-btn danger" data-trash-purge="${esc(c.chatId)}">${isConfirmPurge ? '确认彻底删?' : '彻底删除'}</button>
                      </div>
                    </div>
                    <div class="chat-card-row2">
                      <span>${c.turnCount || 0} 条 · 删除于 ${esc(formatDateYmdHm(c.deletedAt))}</span>
                      <span class="muted">${esc(c.deletedReason || '')}</span>
                    </div>
                  </div>`;
                  })
                  .join('')
              : '<div class="muted" style="padding:12px 4px;">回收站为空。</div>'
          }
        </div>
      `;
    } else if (vaultViewMode === 'folder') {
      folderGroups = buildFolderGroups();
      const searching = Boolean(searchQuery.trim());
      const hasRealFolders = folderGroups.some((g) => !g.isUncat);
      const groupsHtml = folderGroups.length
        ? folderGroups
            .map((g) => {
              const collapsed = !searching && collapsedFolderIds.has(g.key);
              const cards = collapsed ? '' : g.chats.map((c) => renderChatCardHtml(c, false)).join('');
              return `
                <div class="vault-folder-group">
                  <button type="button" class="vault-folder-head" data-folder-toggle="${esc(g.key)}" title="${esc(g.label)}（按修改时间倒序）">
                    <span class="vault-folder-left">
                      <span class="vault-folder-caret">${collapsed ? '▸' : '▾'}</span>
                      <span>${g.isUncat ? '💬' : '📁'}</span>
                      <span class="vault-folder-name">${esc(g.label)}</span>
                      <span class="vault-folder-count">(${g.chats.length})</span>
                    </span>
                    <span class="vault-folder-time">${esc(formatDateYmdHm(g.latestUpdatedAt))}</span>
                  </button>
                  ${collapsed ? '' : `<div class="vault-folder-body">${cards}</div>`}
                </div>`;
            })
            .join('')
        : '<div class="muted" style="padding:12px 4px;">暂无匹配的本地存档对话。</div>';
      const hintHtml =
        folderGroups.length > 0 && !hasRealFolders
          ? '<div class="muted" style="padding:2px 2px 8px;font-size:11.5px;">提示：展开左侧 Voyager 文件夹后会自动同步归类；各组内按修改时间倒序排列。</div>'
          : '';
      const loadMoreHtml = vaultHasMore
        ? `<button type="button" class="btn sm load-more-btn" id="v-load-more">加载更多（已显示 ${vaultChats.length} / ${vaultTotal} 条）</button>`
        : '';
      listHtml = `${hintHtml}${groupsHtml}${loadMoreHtml}`;
    } else {
      const cardsHtml = vaultChats.length
        ? vaultChats.map((c) => renderChatCardHtml(c, true)).join('')
        : '<div class="muted" style="padding:12px 4px;">暂无匹配的本地存档对话。</div>';

      const loadMoreHtml = vaultHasMore
        ? `<button type="button" class="btn sm load-more-btn" id="v-load-more">加载更多（已显示 ${vaultChats.length} / ${vaultTotal} 条）</button>`
        : '';
      listHtml = `<div class="chat-list">${cardsHtml}</div>${loadMoreHtml}`;
    }

    const allCollapsed = folderGroups.length > 0 && folderGroups.every((g) => collapsedFolderIds.has(g.key));
    const viewBarHtml =
      vaultScope === 'trash'
        ? ''
        : `
      <div class="view-bar">
        <div class="view-pills">
          <button type="button" class="btn sm ${vaultViewMode === 'folder' ? 'primary' : ''}" data-view-mode="folder">📁 按文件夹</button>
          <button type="button" class="btn sm ${vaultViewMode === 'list' ? 'primary' : ''}" data-view-mode="list">☰ 时间列表</button>
        </div>
        ${
          vaultViewMode === 'folder' && folderGroups.length > 0
            ? `<button type="button" class="link-btn" id="v-toggle-all-folders" title="各文件夹及组内对话均按修改时间倒序排列">${allCollapsed ? '展开全部' : '收起全部'}</button>`
            : '<span class="muted" style="font-size:11px;">按修改时间倒序</span>'
        }
      </div>`;

    bodyEl.innerHTML = `
      <div class="vault-toolbar">
        <input type="search" id="v-search" value="${esc(searchQuery)}" placeholder="全量检索标题/文件夹/正文/已归档..." />
        <button type="button" class="btn sm" id="v-reconcile" title="对照 Gemini 左侧栏清理已删除对话">清理已删</button>
      </div>
      <div class="scope-bar">
        <div class="scope-pills">
          <button type="button" class="btn sm ${vaultScope === 'active' ? 'primary' : ''}" data-scope="active">活跃 (${vaultActiveCount})</button>
          <button type="button" class="btn sm ${vaultScope === 'archived' ? 'primary' : ''}" data-scope="archived">已归档 (${vaultArchivedCount})</button>
          <button type="button" class="btn sm ${vaultScope === 'all' ? 'primary' : ''}" data-scope="all">全部 (${vaultActiveCount + vaultArchivedCount})</button>
          ${trashHeaderBtn}
        </div>
        <button type="button" class="btn sm ${archiveSettings.autoArchiveEnabled || showArchivePanel ? 'primary' : ''}" id="v-arch-toggle">归档规则</button>
      </div>
      ${viewBarHtml}
      ${archivePanelHtml}
      <div class="health-bar">
        <div style="display:flex;align-items:center;gap:6px;">
          <span class="dot ${esc(health.online ? (health.healthLevel || 'green') : '')}"></span>
          <span>当前 ~${(health.approxTokens || 0).toLocaleString()} tokens (${health.healthPct || 0}%)</span>
        </div>
        <button type="button" class="btn sm" id="v-cur-handoff">生成接力</button>
      </div>
      ${reconcileHtml}
      ${listHtml}
    `;

    const searchInput = shadow.getElementById('v-search');
    searchInput.addEventListener('input', (e) => {
      searchQuery = e.target.value;
      if (searchDebounceTimer) clearTimeout(searchDebounceTimer);
      searchDebounceTimer = setTimeout(async () => {
        await loadVaultList(false);
        renderBody();
        const nextInp = shadow.getElementById('v-search');
        if (nextInp) {
          nextInp.focus();
          nextInp.setSelectionRange(nextInp.value.length, nextInp.value.length);
        }
      }, 220);
    });
    searchInput.addEventListener('keydown', async (e) => {
      if (e.key === 'Enter') {
        if (searchDebounceTimer) clearTimeout(searchDebounceTimer);
        await loadVaultList(false);
        renderBody();
      }
    });

    bodyEl.querySelectorAll('button[data-scope]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        vaultScope = btn.getAttribute('data-scope') || 'active';
        cardConfirmDeleteId = '';
        await loadVaultList(false);
        renderBody();
      });
    });

    bodyEl.querySelectorAll('button[data-view-mode]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        vaultViewMode = btn.getAttribute('data-view-mode') === 'folder' ? 'folder' : 'list';
        vaultViewModeExplicit = true;
        try { chrome.storage.local.set({ gcaVaultViewMode: vaultViewMode }); } catch {}
        await loadVaultList(false);
        renderBody();
      });
    });

    bodyEl.querySelectorAll('button[data-folder-toggle]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const key = btn.getAttribute('data-folder-toggle');
        if (!key) return;
        if (collapsedFolderIds.has(key)) collapsedFolderIds.delete(key);
        else collapsedFolderIds.add(key);
        try { chrome.storage.local.set({ gcaCollapsedFolders: Array.from(collapsedFolderIds) }); } catch {}
        renderBody();
      });
    });

    const toggleAllFoldersBtn = shadow.getElementById('v-toggle-all-folders');
    if (toggleAllFoldersBtn) {
      toggleAllFoldersBtn.addEventListener('click', () => {
        const allKeys = folderGroups.map((g) => g.key);
        const nowAllCollapsed = allKeys.length > 0 && allKeys.every((k) => collapsedFolderIds.has(k));
        if (nowAllCollapsed) collapsedFolderIds.clear();
        else allKeys.forEach((k) => collapsedFolderIds.add(k));
        try { chrome.storage.local.set({ gcaCollapsedFolders: Array.from(collapsedFolderIds) }); } catch {}
        renderBody();
      });
    }

    shadow.getElementById('v-arch-toggle').addEventListener('click', () => {
      showArchivePanel = !showArchivePanel;
      renderBody();
    });

    if (showArchivePanel) {
      const readPolicyInputs = () => ({
        autoArchiveEnabled: Boolean(shadow.getElementById('v-arch-enabled')?.checked),
        inactiveDays: Number(shadow.getElementById('v-arch-days')?.value || 60),
        maxActiveChats: Number(shadow.getElementById('v-arch-max')?.value || 200)
      });
      shadow.getElementById('v-arch-save').addEventListener('click', async () => {
        const r = await sendMsg('GCA_COMPANION_VAULT', { payload: { action: 'archive_policy', ...readPolicyInputs(), runNow: false } });
        if (r?.ok) {
          archiveSettings = r.settings;
          showStatus('✓ 已保存冷归档规则');
          renderBody();
        }
      });
      shadow.getElementById('v-arch-run').addEventListener('click', async () => {
        showStatus('正在整理不活跃对话并自动生成 Handoff...');
        const r = await sendMsg('GCA_COMPANION_VAULT', { payload: { action: 'archive_policy', ...readPolicyInputs(), runNow: true } });
        if (r?.ok) {
          archiveSettings = r.settings;
          showStatus(`✓ 本次移入冷归档 ${(r.archivedIds || []).length} 条（关键词仍可全量搜到）`);
          await loadVaultList(false);
          renderBody();
        }
      });
    }

    shadow.getElementById('v-cur-handoff').addEventListener('click', async () => {
      showStatus('正在同步当前对话并生成接力简报...');
      await window.__GCA_VAULT_SYNC__?.syncNow?.();
      const cid = window.__GCA_VAULT_SYNC__?.getCurrentChatId?.();
      const r = await sendMsg('GCA_COMPANION_VAULT', { payload: { action: 'save_handoff', chatId: cid } });
      showStatus(r?.ok ? '✓ 已生成当前对话 Handoff 简报' : `生成失败: ${r?.error || '请先开始对话'}`);
      await loadVaultList(false);
      renderBody();
    });

    shadow.getElementById('v-reconcile').addEventListener('click', async () => {
      const r = await window.__GCA_VAULT_SYNC__?.reconcileDeletedChats?.(false);
      if (!r?.ok) {
        showStatus(r?.error || '对照检查失败');
        return;
      }
      if (!r.missingChats || r.missingChats.length === 0) {
        reconcilePending = null;
        showStatus('✓ 本地记忆库与网页侧边栏完全一致，无需清理');
      } else {
        reconcilePending = r;
      }
      renderBody();
    });

    if (reconcilePending) {
      shadow.getElementById('v-rec-cancel').addEventListener('click', () => {
        reconcilePending = null;
        renderBody();
      });
      shadow.getElementById('v-rec-apply').addEventListener('click', async () => {
        const checkedIds = Array.from(bodyEl.querySelectorAll('.v-rec-cb:checked')).map((el) => el.value);
        if (!checkedIds.length) {
          reconcilePending = null;
          renderBody();
          return;
        }
        const r = await sendMsg('GCA_COMPANION_VAULT', {
          payload: { action: 'delete_batch', chatIds: checkedIds, reason: 'sidebar_reconcile' }
        });
        reconcilePending = null;
        showStatus(r?.ok ? `✓ 已将 ${(r.deleted || []).length} 条对话移入回收站（30天可恢复）` : '清理失败');
        await loadVaultList(false);
        renderBody();
      });
    }

    if (vaultScope === 'trash') {
      const emptyBtn = shadow.getElementById('v-trash-empty');
      if (emptyBtn) {
        emptyBtn.addEventListener('click', async () => {
          if (!confirmEmptyTrash) {
            confirmEmptyTrash = true;
            renderBody();
            return;
          }
          confirmEmptyTrash = false;
          const r = await sendMsg('GCA_COMPANION_VAULT', { payload: { action: 'purge_trash', all: true } });
          showStatus(r?.ok ? `✓ 已彻底清空回收站` : '清空失败');
          await loadVaultList(false);
          renderBody();
        });
      }
      bodyEl.querySelectorAll('button[data-trash-restore]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const cid = btn.getAttribute('data-trash-restore');
          const r = await sendMsg('GCA_COMPANION_VAULT', { payload: { action: 'restore_trash', chatId: cid } });
          if (r?.ok) {
            showStatus('✓ 已从回收站恢复对话');
            await loadVaultList(false);
            renderBody();
          }
        });
      });
      bodyEl.querySelectorAll('button[data-trash-purge]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const cid = btn.getAttribute('data-trash-purge');
          if (confirmPurgeTrashId !== cid) {
            confirmPurgeTrashId = cid;
            renderBody();
            return;
          }
          confirmPurgeTrashId = '';
          const r = await sendMsg('GCA_COMPANION_VAULT', { payload: { action: 'purge_trash', chatId: cid } });
          if (r?.ok) {
            showStatus('✓ 已彻底删除');
            await loadVaultList(false);
            renderBody();
          }
        });
      });
    }

    bodyEl.querySelectorAll('button[data-card-pin]').forEach((btn) => {
      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        const cid = btn.getAttribute('data-card-pin');
        const target = vaultChats.find((x) => x.chatId === cid);
        const r = await sendMsg('GCA_COMPANION_VAULT', { payload: { action: 'set_flags', chatId: cid, pinned: !target?.pinned } });
        if (r?.ok) {
          showStatus(!target?.pinned ? '★ 已置顶' : '已取消置顶');
          await loadVaultList(false);
          renderBody();
        }
      });
    });

    bodyEl.querySelectorAll('button[data-card-del]').forEach((btn) => {
      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        const cid = btn.getAttribute('data-card-del');
        if (cardConfirmDeleteId !== cid) {
          cardConfirmDeleteId = cid;
          renderBody();
          return;
        }
        cardConfirmDeleteId = '';
        const r = await sendMsg('GCA_COMPANION_VAULT', { payload: { action: 'delete', chatId: cid, reason: 'card_quick_delete' } });
        if (r?.ok) {
          showStatus('✓ 已移入回收站（30天内可恢复）');
          await loadVaultList(false);
          renderBody();
        }
      });
    });

    const loadMoreBtn = shadow.getElementById('v-load-more');
    if (loadMoreBtn) {
      loadMoreBtn.addEventListener('click', async () => {
        loadMoreBtn.disabled = true;
        await loadVaultList(true);
        renderBody();
      });
    }

    bodyEl.querySelectorAll('.chat-card[data-chat-id]').forEach((card) => {
      card.addEventListener('click', () => loadVaultDetail(card.getAttribute('data-chat-id'), 'full'));
    });
  }

  function renderHubTab() {
    const st = hubCtrlState || {};
    const pol = adminState?.policy || {};
    const folders = adminState?.folders || [];
    const admOk = Boolean(adminState?.ok);

    const cpHtml = checkpoints.length
      ? checkpoints
          .slice(0, 6)
          .map((cp) => {
            const id = cp.id || cp.checkpointId || '';
            const isConfirm = confirmRestoreId === id;
            return `
            <div class="cp-item">
              <div class="cp-row">
                <strong style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(cp.label || cp.tool || id)}</strong>
                <div>
                  ${
                    isConfirm
                      ? `<button type="button" class="btn sm danger" data-cp-yes="${esc(id)}">确认回滚</button> <button type="button" class="btn sm" data-cp-no>取消</button>`
                      : `<button type="button" class="btn sm" data-cp-ask="${esc(id)}">回滚</button>`
                  }
                </div>
              </div>
              <div class="muted">${esc(formatBeijingTime(cp.ts || cp.createdAt || '', true))}</div>
            </div>`;
          })
          .join('')
      : '<div class="muted">暂无可回滚的 Checkpoints</div>';

    const auditHtml = auditEntries.length
      ? auditEntries
          .slice(0, 15)
          .map(
            (a) => `
          <div class="audit-item">
            <div style="display:flex;justify-content:space-between;color:var(--sb-muted);">
              <span>${a.ok !== false ? '✓' : '✕'} ${esc(a.tool || a.action || 'event')}</span>
              <span title="${esc(formatBeijingTime(a.ts || a.time || '', true))} (北京时间)">${esc(formatBeijingTime(a.ts || a.time || '', false))}</span>
            </div>
            <div style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(a.summary || a.path || '')}</div>
          </div>`
          )
          .join('')
      : '<div class="muted">暂无审计记录</div>';

    const foldersHtml = folders.length
      ? folders
          .map(
            (f) => `
          <div class="folder-row">
            <input type="checkbox" data-folder-toggle="${esc(f.path)}" ${f.enabled ? 'checked' : ''} ${admOk ? '' : 'disabled'} />
            <span class="folder-path" title="${esc(f.path)}${f.note ? ' · ' + esc(f.note) : ''}">${esc(f.path)}</span>
            <button type="button" class="btn sm danger" data-folder-del="${esc(f.path)}" ${admOk ? '' : 'disabled'}>✕</button>
          </div>`
          )
          .join('')
      : '<div class="muted">暂无配置白名单目录</div>';

    bodyEl.innerHTML = `
      <div class="section-card">
        <div class="section-title">
          <span>1. 本机服务状态与启停</span>
          <span>${adminState?.version ? `v${esc(adminState.version)}` : ''}</span>
        </div>
        <div class="svc-pills">
          <span class="svc-pill"><span class="dot ${st.core ? 'green' : ''}"></span>Core :28790</span>
          <span class="svc-pill"><span class="dot ${st.admin ? 'green' : ''}"></span>Admin :28791</span>
          <span class="svc-pill"><span class="dot ${st.tunnel ? 'green' : ''}"></span>Tunnel</span>
          <span class="svc-pill"><span class="dot ${st.bridge ? 'green' : ''}"></span>Bridge</span>
        </div>
        <div class="btn-grid-3">
          <button type="button" class="btn sm primary" id="h-start-auto">Auto 启动</button>
          <button type="button" class="btn sm" id="h-start-h2">HTTP/2</button>
          <button type="button" class="btn sm danger" id="h-stop">停止服务</button>
        </div>
      </div>

      <div class="section-card">
        <div class="section-title"><span>2. 高频安全急停开关</span>${!admOk ? '<span style="color:var(--sb-amber);">Admin 离线</span>' : ''}</div>
        <label class="switch-row">
          <span>暂停写入 (423 Guard)</span>
          <input type="checkbox" id="h-pol-pause" ${pol.pauseWrites ? 'checked' : ''} ${admOk ? '' : 'disabled'} />
        </label>
        <label class="switch-row">
          <span>只读模式 (Read-Only)</span>
          <input type="checkbox" id="h-pol-ro" ${pol.readOnlyMode ? 'checked' : ''} ${admOk ? '' : 'disabled'} />
        </label>
        <label class="switch-row">
          <span>禁用 Shell 命令 (Disable Shell)</span>
          <input type="checkbox" id="h-pol-noshell" ${pol.disableShell ? 'checked' : ''} ${admOk ? '' : 'disabled'} />
        </label>
      </div>

      <div class="section-card">
        <div class="section-title"><span>3. 授权工作区白名单</span><span>${folders.filter((f) => f.enabled).length}/${folders.length}</span></div>
        <label class="switch-row" style="margin-bottom:6px;">
          <span style="color:var(--sb-amber);font-weight:600;">全部路径放行 (allowAllPaths)</span>
          <input type="checkbox" id="h-pol-allpaths" ${pol.allowAllPaths ? 'checked' : ''} ${admOk ? '' : 'disabled'} />
        </label>
        ${foldersHtml}
        <div class="folder-add-row">
          <input type="text" id="h-folder-input" placeholder="输入绝对路径 D:\\..." ${admOk ? '' : 'disabled'} />
          <button type="button" class="btn sm" id="h-folder-add" ${admOk ? '' : 'disabled'}>添加</button>
          <button type="button" class="btn sm" id="h-folder-pick" ${admOk ? '' : 'disabled'}>浏览</button>
        </div>
      </div>

      <div class="section-card">
        <div class="section-title">
          <span>4. Checkpoints 一键回滚</span>
          <button type="button" class="btn sm" id="h-refresh">刷新</button>
        </div>
        ${cpHtml}
      </div>

      <div class="section-card">
        <div class="section-title">
          <span>5. 实时脱敏审计日志 (北京时间)</span>
          <label style="font-weight:400;display:flex;align-items:center;gap:4px;">
            <input type="checkbox" id="h-audit-err" ${auditOnlyErrors ? 'checked' : ''} /> 仅错误
          </label>
        </div>
        ${auditHtml}
      </div>

      <button type="button" class="btn" id="h-open-full-admin" style="width:100%;">打开完整 Web 管理台 (127.0.0.1:28791) ↗</button>
    `;

    shadow.getElementById('h-start-auto').addEventListener('click', async () => {
      showStatus('正在启动 Hub (Auto)...');
      await sendMsg('GHC_START', { protocol: 'auto', restart: true });
      setTimeout(async () => { await loadHubData(); renderBody(); showStatus('✓ 已发送启动指令'); }, 1800);
    });
    shadow.getElementById('h-start-h2').addEventListener('click', async () => {
      showStatus('正在以 HTTP/2 重启 Hub...');
      await sendMsg('GHC_START', { protocol: 'http2', restart: true });
      setTimeout(async () => { await loadHubData(); renderBody(); showStatus('✓ 已切换 HTTP/2'); }, 1800);
    });
    shadow.getElementById('h-stop').addEventListener('click', async () => {
      showStatus('正在停止本地服务...');
      await sendMsg('GHC_STOP');
      setTimeout(async () => { await loadHubData(); renderBody(); showStatus('已停止'); }, 1200);
    });

    const bindPolicyToggle = (id, key) => {
      const el = shadow.getElementById(id);
      if (!el) return;
      el.addEventListener('change', async () => {
        const res = await sendMsg('GCA_COMPANION_ADMIN', {
          payload: { action: 'set_policy', patch: { [key]: el.checked } }
        });
        showStatus(res?.ok ? `✓ 已更新 ${key}=${el.checked}` : `更新失败: ${res?.error || ''}`);
        await loadHubData();
        renderBody();
      });
    };
    bindPolicyToggle('h-pol-pause', 'pauseWrites');
    bindPolicyToggle('h-pol-ro', 'readOnlyMode');
    bindPolicyToggle('h-pol-noshell', 'disableShell');
    bindPolicyToggle('h-pol-allpaths', 'allowAllPaths');

    bodyEl.querySelectorAll('input[data-folder-toggle]').forEach((cb) => {
      cb.addEventListener('change', async () => {
        const res = await sendMsg('GCA_COMPANION_ADMIN', {
          payload: { action: 'folder_toggle', path: cb.getAttribute('data-folder-toggle'), enabled: cb.checked }
        });
        showStatus(res?.ok ? '✓ 已更新目录白名单并实时生效' : `失败: ${res?.error || ''}`);
        await loadHubData();
        renderBody();
      });
    });

    bodyEl.querySelectorAll('button[data-folder-del]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const res = await sendMsg('GCA_COMPANION_ADMIN', {
          payload: { action: 'folder_remove', path: btn.getAttribute('data-folder-del') }
        });
        showStatus(res?.ok ? '✓ 已移除白名单目录' : `失败: ${res?.error || ''}`);
        await loadHubData();
        renderBody();
      });
    });

    shadow.getElementById('h-folder-add').addEventListener('click', async () => {
      const p = (shadow.getElementById('h-folder-input').value || '').trim();
      if (!p) return;
      const res = await sendMsg('GCA_COMPANION_ADMIN', { payload: { action: 'folder_add', path: p, enabled: true } });
      showStatus(res?.ok ? `✓ 已授权目录: ${p}` : `添加失败: ${res?.error || ''}`);
      await loadHubData();
      renderBody();
    });

    shadow.getElementById('h-folder-pick').addEventListener('click', async () => {
      showStatus('请在弹出的系统目录选择框中选取目录...');
      const pick = await sendMsg('GCA_COMPANION_ADMIN', { payload: { action: 'pick_folder' } });
      if (pick?.ok && !pick.cancelled && pick.path) {
        const addRes = await sendMsg('GCA_COMPANION_ADMIN', { payload: { action: 'folder_add', path: pick.path, enabled: true } });
        showStatus(addRes?.ok ? `✓ 已选择并授权: ${pick.path}` : `授权失败: ${addRes?.error || ''}`);
        await loadHubData();
        renderBody();
      } else {
        showStatus(pick?.cancelled ? '已取消目录选择' : `选择失败: ${pick?.error || ''}`);
      }
    });

    bodyEl.querySelectorAll('[data-cp-ask]').forEach((btn) => {
      btn.addEventListener('click', () => {
        confirmRestoreId = btn.getAttribute('data-cp-ask');
        renderBody();
      });
    });
    bodyEl.querySelectorAll('[data-cp-no]').forEach((btn) => {
      btn.addEventListener('click', () => {
        confirmRestoreId = '';
        renderBody();
      });
    });
    bodyEl.querySelectorAll('[data-cp-yes]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = btn.getAttribute('data-cp-yes');
        confirmRestoreId = '';
        showStatus(`正在回滚 Checkpoint ${id}...`);
        const r = await sendMsg('GCA_COMPANION_ADMIN', { payload: { action: 'restore_checkpoint', id } });
        showStatus(r?.ok ? '✓ Checkpoint 回滚成功' : `回滚失败: ${r?.error || ''}`);
        await loadHubData();
        renderBody();
      });
    });

    shadow.getElementById('h-refresh').addEventListener('click', async () => {
      await loadHubData();
      renderBody();
      showStatus('✓ 已刷新 Hub 中控状态');
    });

    shadow.getElementById('h-audit-err').addEventListener('change', async (e) => {
      auditOnlyErrors = e.target.checked;
      await loadHubData();
      renderBody();
    });

    shadow.getElementById('h-open-full-admin').addEventListener('click', async () => {
      await sendMsg('GHC_OPEN_ADMIN');
    });
  }

  function renderBody() {
    if (activeTab === 'vault') renderVaultTab();
    else renderHubTab();
  }

  // Event wiring
  edgeTrigger.addEventListener('click', () => setSidebarOpen(true));
  shadow.getElementById('btn-close').addEventListener('click', () => setSidebarOpen(false));
  btnMode.addEventListener('click', () => {
    manualModeLock = true;
    layoutMode = layoutMode === 'push' ? 'overlay' : 'push';
    statusBannerText = '';
    syncHtmlLayoutAttrs();
  });
  shadow.getElementById('sb-banner-force-push').addEventListener('click', () => {
    manualModeLock = true;
    layoutMode = 'push';
    statusBannerText = '';
    syncHtmlLayoutAttrs();
  });
  btnTheme.addEventListener('click', () => {
    themeMode = themeMode === 'light' ? 'dark' : themeMode === 'dark' ? 'auto' : 'light';
    try { chrome.storage.local.set({ gcaSidebarTheme: themeMode }); } catch {}
    applyTheme();
  });
  shadow.querySelectorAll('.sb-tab').forEach((btn) => {
    btn.addEventListener('click', () => setSidebarOpen(true, btn.getAttribute('data-tab')));
  });

  let vaultAutoRefreshTimer = null;
  let lastVaultRenderSig = '';

  function computeVaultSig() {
    return `${vaultScope}|${vaultViewMode}|${vaultTotal}|${vaultActiveCount}|${vaultArchivedCount}|` +
      vaultChats
        .map((c) => `${c.chatId}:${c.turnCount}:${c.updatedAt}:${c.pinned ? 1 : 0}:${c.archived ? 1 : 0}:${c.hasHandoff ? 1 : 0}:${c.folderId || ''}:${c.folderName || ''}:${c.title || ''}`)
        .join(',');
  }

  function scheduleVaultAutoRefresh(delayMs = 260) {
    if (!isOpen || activeTab !== 'vault') return;
    if (vaultAutoRefreshTimer) clearTimeout(vaultAutoRefreshTimer);
    vaultAutoRefreshTimer = setTimeout(async () => {
      vaultAutoRefreshTimer = null;
      if (!isOpen || activeTab !== 'vault') return;
      const prevScroll = bodyEl.scrollTop;
      const searchEl = shadow.getElementById('v-search');
      const searchFocused = Boolean(searchEl && shadow.activeElement === searchEl);
      const selStart = searchFocused ? searchEl.selectionStart : null;
      const selEnd = searchFocused ? searchEl.selectionEnd : null;
      const beforeSig = lastVaultRenderSig || computeVaultSig();

      await loadVaultList(false);
      const afterSig = computeVaultSig();
      if (afterSig === beforeSig) return;
      lastVaultRenderSig = afterSig;

      if (vaultView === 'list') {
        renderBody();
        bodyEl.scrollTop = prevScroll;
        if (searchFocused) {
          const nextInp = shadow.getElementById('v-search');
          if (nextInp) {
            nextInp.focus();
            if (selStart !== null && selEnd !== null) {
              try { nextInp.setSelectionRange(selStart, selEnd); } catch {}
            }
          }
        }
      }
    }, delayMs);
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg?.type === 'GCA_TOGGLE_SIDEBAR') {
      const next = typeof msg.open === 'boolean' ? msg.open : !isOpen;
      setSidebarOpen(next, msg.tab || null);
      sendResponse({ ok: true, isOpen });
      return true;
    }
    if (msg?.type === 'GCA_VAULT_CHANGED') {
      scheduleVaultAutoRefresh(260);
      sendResponse({ ok: true });
      return true;
    }
  });

  window.addEventListener('gca-toggle-sidebar', (e) => {
    setSidebarOpen(!isOpen || Boolean(e.detail?.tab && e.detail.tab !== activeTab), e.detail?.tab || null);
  });

  window.addEventListener('gca-vault-updated', () => {
    scheduleVaultAutoRefresh(200);
  });

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && isOpen && activeTab === 'vault') {
      scheduleVaultAutoRefresh(200);
    }
  });

  window.addEventListener('keydown', (e) => {
    if (e.altKey && !e.ctrlKey && !e.metaKey && e.key.toLowerCase() === 'b') {
      e.preventDefault();
      setSidebarOpen(!isOpen);
    }
  }, true);

  setInterval(() => {
    if (isOpen) {
      applyTheme();
      evaluateCanvasCoexistence();
    }
  }, 1000);

  window.__GCA_SIDEBAR__ = {
    open: (tab) => setSidebarOpen(true, tab || null),
    close: () => setSidebarOpen(false),
    toggle: (tab) => setSidebarOpen(!isOpen, tab || null)
  };

  try {
    chrome.storage.local.get(
      {
        gcaSidebarOpen: false,
        gcaSidebarTab: 'vault',
        gcaSidebarTheme: 'auto',
        gcaVaultViewMode: '',
        gcaCollapsedFolders: []
      },
      (res) => {
        if (chrome.runtime.lastError || !res) return;
        themeMode = res.gcaSidebarTheme || 'auto';
        if (res.gcaVaultViewMode === 'folder' || res.gcaVaultViewMode === 'list') {
          vaultViewMode = res.gcaVaultViewMode;
          vaultViewModeExplicit = true;
        }
        if (Array.isArray(res.gcaCollapsedFolders)) {
          collapsedFolderIds = new Set(res.gcaCollapsedFolders.map(String));
        }
        applyTheme();
        if (res.gcaSidebarOpen) {
          setSidebarOpen(true, res.gcaSidebarTab || 'vault');
        }
      }
    );
  } catch {}
})();
