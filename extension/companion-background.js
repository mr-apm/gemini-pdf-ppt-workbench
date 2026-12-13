// Companion Bridge Background Proxy (127.0.0.1:28797)
// Proxies Chat Vault & Live Preview requests from Gemini content scripts and extension pages.

(function initCompanionBackground() {
  const DEFAULT_CFG = globalThis.__GCA_COMPANION_CONFIG__ || {
    url: 'http://127.0.0.1:28797',
    token: ''
  };

  async function getCompanionConfig() {
    if (DEFAULT_CFG && DEFAULT_CFG.token) {
      return {
        url: DEFAULT_CFG.url || 'http://127.0.0.1:28797',
        token: DEFAULT_CFG.token
      };
    }
    try {
      const stored = await chrome.storage.local.get('gca_companion_cfg');
      const cfg = stored?.gca_companion_cfg || {};
      return {
        url: cfg.url || 'http://127.0.0.1:28797',
        token: cfg.token || ''
      };
    } catch {
      return { url: 'http://127.0.0.1:28797', token: '' };
    }
  }

  async function callCompanion(endpoint, method = 'POST', payload = null) {
    const cfg = await getCompanionConfig();
    const baseUrl = String(cfg.url || 'http://127.0.0.1:28797').replace(/\/+$/, '');
    const headers = {};
    if (cfg.token) headers['X-Companion-Token'] = cfg.token;
    const opts = { method, headers };
    if (method !== 'GET' && payload !== null) {
      headers['Content-Type'] = 'application/json';
      opts.body = JSON.stringify(payload);
    }
    try {
      const resp = await fetch(`${baseUrl}${endpoint}`, opts);
      const data = await resp.json().catch(() => ({ ok: false, error: `HTTP ${resp.status}` }));
      return { ...data, status: resp.status };
    } catch (err) {
      return {
        ok: false,
        offline: true,
        error: err?.message || 'Companion bridge unreachable'
      };
    }
  }

  async function fetchAssetAsDataUrl(assetPath) {
    const cfg = await getCompanionConfig();
    const baseUrl = String(cfg.url || 'http://127.0.0.1:28797').replace(/\/+$/, '');
    const headers = {};
    if (cfg.token) headers['X-Companion-Token'] = cfg.token;
    const resp = await fetch(`${baseUrl}${assetPath}`, { headers });
    if (!resp.ok) throw new Error(`Asset HTTP ${resp.status}`);
    const blob = await resp.blob();
    const buf = await blob.arrayBuffer();
    const bytes = new Uint8Array(buf);
    const CHUNK = 0x8000;
    const parts = [];
    for (let i = 0; i < bytes.length; i += CHUNK) {
      parts.push(String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK)));
    }
    const b64 = btoa(parts.join(''));
    return `data:${blob.type || 'image/png'};base64,${b64}`;
  }

  async function openExtensionTab(relPath) {
    const targetUrl = chrome.runtime.getURL(relPath);
    const basePart = targetUrl.split('?')[0];
    const tabs = await chrome.tabs.query({});
    const existing = tabs.find((t) => t.url && t.url.startsWith(basePart) && targetUrl === t.url);
    if (existing) {
      await chrome.tabs.update(existing.id, { active: true });
      if (existing.windowId !== undefined) {
        await chrome.windows.update(existing.windowId, { focused: true }).catch(() => {});
      }
      return existing;
    }
    return await chrome.tabs.create({ url: targetUrl });
  }

  const VAULT_MUTATING_ACTIONS = new Set([
    'sync',
    'sync_folders',
    'save_handoff',
    'set_flags',
    'delete',
    'soft_delete',
    'delete_batch',
    'reconcile_sidebar',
    'restore_trash',
    'purge_trash'
  ]);

  function broadcastVaultChanged(action) {
    chrome.tabs.query({ url: 'https://gemini.google.com/*' }, (tabs) => {
      if (chrome.runtime.lastError || !Array.isArray(tabs)) return;
      for (const tab of tabs) {
        if (tab && typeof tab.id === 'number') {
          chrome.tabs.sendMessage(tab.id, { type: 'GCA_VAULT_CHANGED', action: action || 'sync' }).catch(() => {});
        }
      }
    });
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || typeof msg.type !== 'string' || !msg.type.startsWith('GCA_COMPANION_')) {
      return false;
    }

    (async () => {
      if (msg.type === 'GCA_COMPANION_HEALTH') {
        const res = await callCompanion('/health', 'GET');
        sendResponse(res);
        return;
      }
      if (msg.type === 'GCA_COMPANION_GET_CONFIG') {
        const cfg = await getCompanionConfig();
        sendResponse({ ok: true, url: cfg.url, token: cfg.token });
        return;
      }
      if (msg.type === 'GCA_COMPANION_VAULT') {
        const payload = msg.payload || {};
        const res = await callCompanion('/local/vault', 'POST', payload);
        const act = String(payload.action || '');
        if (
          res?.ok &&
          ((VAULT_MUTATING_ACTIONS.has(act) && (act !== 'sync_folders' || res.changed)) ||
            (act === 'archive_policy' && payload.runNow))
        ) {
          broadcastVaultChanged(act);
        }
        sendResponse(res);
        return;
      }
      if (msg.type === 'GCA_COMPANION_ADMIN') {
        const res = await callCompanion('/local/admin', 'POST', msg.payload || {});
        sendResponse(res);
        return;
      }
      if (msg.type === 'GCA_COMPANION_TOGGLE_SIDEBAR') {
        const tabs = await chrome.tabs.query({ url: 'https://gemini.google.com/*' });
        const target = tabs.find((t) => t.active) || tabs[0];
        if (!target || !target.id) {
          sendResponse({ ok: false, error: '请先打开 Gemini 网页端标签页' });
          return;
        }
        await chrome.tabs.update(target.id, { active: true }).catch(() => {});
        if (target.windowId !== undefined) {
          await chrome.windows.update(target.windowId, { focused: true }).catch(() => {});
        }
        chrome.tabs.sendMessage(target.id, { type: 'GCA_TOGGLE_SIDEBAR', tab: msg.tab || 'vault', open: true }).catch(() => {});
        sendResponse({ ok: true, tabId: target.id });
        return;
      }
      if (msg.type === 'GCA_COMPANION_PREVIEW') {
        const res = await callCompanion('/local/preview', 'POST', msg.payload || {});
        sendResponse(res);
        return;
      }
      if (msg.type === 'GCA_COMPANION_LAYOUTS') {
        const res = await callCompanion('/local/layouts', 'POST', msg.payload || {});
        sendResponse(res);
        return;
      }
      if (msg.type === 'GCA_COMPANION_LAYOUT_IMAGE') {
        const relPath = String(msg.payload?.relPath || msg.relPath || '');
        const mode = (msg.payload?.mode || msg.mode) === 'full' ? 'full' : 'thumb';
        const dataUrl = await fetchAssetAsDataUrl(
          `/local/layouts/image?path=${encodeURIComponent(relPath)}&mode=${mode}`
        );
        sendResponse({ ok: true, dataUrl, relPath, mode });
        return;
      }
      if (msg.type === 'GCA_COMPANION_FETCH_ASSET') {
        const dataUrl = await fetchAssetAsDataUrl(msg.path || '');
        sendResponse({ ok: true, dataUrl });
        return;
      }
      if (msg.type === 'GCA_COMPANION_OPEN_VAULT') {
        await openExtensionTab('vault.html');
        sendResponse({ ok: true });
        return;
      }
      if (msg.type === 'GCA_COMPANION_OPEN_PROJECT') {
        const q = msg.projectId ? `?project=${encodeURIComponent(msg.projectId)}` : '';
        await openExtensionTab(`annotator.html${q}`);
        sendResponse({ ok: true });
        return;
      }
      sendResponse({ ok: false, error: `Unknown message type: ${msg.type}` });
    })().catch((err) => {
      sendResponse({ ok: false, error: err?.message || String(err) });
    });

    return true;
  });
})();
