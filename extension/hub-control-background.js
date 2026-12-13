// hub-control-background.js - Local Hub lifecycle & multi-window presence bridge (127.0.0.1:28796)
// Loaded by background.js via importScripts('hub-control-config.js', 'hub-control-background.js')
(() => {
  if (self.__geminiHubControlBgLoaded) return;
  self.__geminiHubControlBgLoaded = true;

  const CTRL_URL = self.GEMINI_HUB_CONTROL_URL || "http://127.0.0.1:28796";
  const CTRL_TOKEN = self.GEMINI_HUB_CONTROL_TOKEN || "";

  let lastKnownStatus = null;
  let launcherOnline = false;
  let debounceTimer = null;
  let lastBadgeKey = "";

  async function queryGeminiPresence(excludeTabId = null) {
    try {
      const tabs = await chrome.tabs.query({ url: "https://gemini.google.com/*" });
      const filtered = excludeTabId == null ? tabs : tabs.filter((t) => t.id !== excludeTabId);
      const winSet = new Set();
      for (const t of filtered) {
        if (typeof t.windowId === "number") winSet.add(t.windowId);
      }
      return {
        tabCount: filtered.length,
        windowCount: winSet.size
      };
    } catch {
      return { tabCount: 0, windowCount: 0 };
    }
  }

  function applyHubBadge(st) {
    try {
      let text = "";
      let color = "#4e7e4e";
      if (st && st.ok) {
        if (st.phase === "starting" || st.phase === "stopping" || st.phase === "countdown") {
          text = "..";
          color = "#d97706";
        } else if (st.runningCount === 3) {
          text = "ON";
          color = "#3f6a3f";
        } else if (st.runningCount > 0) {
          text = `${st.runningCount}/3`;
          color = "#d97706";
        }
      }
      const key = `${text}|${color}`;
      if (key === lastBadgeKey) return;
      lastBadgeKey = key;
      chrome.action.setBadgeText({ text });
      if (text) {
        chrome.action.setBadgeBackgroundColor({ color });
      }
    } catch {}
  }

  async function ctrlFetch(path, method = "GET", bodyObj = null, keepalive = false) {
    if (!CTRL_TOKEN) {
      return { ok: false, offline: true, error: "未找到本机控制令牌 (hub-control-config.js)" };
    }
    try {
      const opts = {
        method,
        headers: {
          "X-Hub-Control-Token": CTRL_TOKEN
        },
        cache: "no-store",
        keepalive: Boolean(keepalive)
      };
      if (bodyObj !== null) {
        opts.headers["Content-Type"] = "application/json";
        opts.body = JSON.stringify(bodyObj);
      }
      const res = await fetch(`${CTRL_URL}${path}`, opts);
      const data = await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }));
      if (res.ok && data && data.ok) {
        launcherOnline = true;
        if (typeof data.runningCount === "number") {
          lastKnownStatus = data;
          applyHubBadge(data);
        }
      }
      return data;
    } catch (err) {
      launcherOnline = false;
      applyHubBadge(null);
      return { ok: false, offline: true, error: err?.message || "托盘控制端未运行" };
    }
  }

  async function reportPresence(reason, excludeTabId = null, keepalive = false) {
    const pres = await queryGeminiPresence(excludeTabId);
    const data = await ctrlFetch(
      "/hub/presence",
      "POST",
      {
        tabCount: pres.tabCount,
        windowCount: pres.windowCount,
        reason: reason || "sync"
      },
      keepalive
    );
    return { ...data, localPresence: pres };
  }

  function schedulePresence(reason, delayMs = 250) {
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      reportPresence(reason, null, false);
    }, delayMs);
  }

  // Real-time multi-window / multi-tab tracking for Gemini
  chrome.tabs.onCreated.addListener((tab) => {
    const u = tab?.pendingUrl || tab?.url || "";
    if (u.startsWith("https://gemini.google.com/")) {
      schedulePresence("tab-created", 200);
    }
  });

  chrome.tabs.onUpdated.addListener((_tabId, changeInfo, tab) => {
    if (changeInfo.url || changeInfo.status === "complete") {
      const u = changeInfo.url || tab?.url || "";
      if (u.startsWith("https://gemini.google.com/") || (lastKnownStatus && lastKnownStatus.geminiTabCount > 0)) {
        schedulePresence("tab-updated", 300);
      }
    }
  });

  chrome.tabs.onRemoved.addListener((tabId) => {
    // Immediate report (excludeTabId defensively in case tab list hasn't flushed)
    reportPresence("tab-removed", tabId, true);
  });

  chrome.windows.onRemoved.addListener(() => {
    // Immediate keepalive report so even closing the very last Profile 2 window notifies Launcher
    reportPresence("window-removed", null, true);
  });

  // Periodic heartbeat while Chrome is running
  function ensureHeartbeat() {
    if (chrome.alarms) {
      chrome.alarms.create("ghc-hub-heartbeat", { periodInMinutes: 0.5 });
    }
    reportPresence("init", null, false);
  }

  chrome.runtime.onInstalled.addListener(() => ensureHeartbeat());
  chrome.runtime.onStartup.addListener(() => ensureHeartbeat());

  if (chrome.alarms) {
    chrome.alarms.onAlarm.addListener((alarm) => {
      if (alarm.name === "ghc-hub-heartbeat") {
        reportPresence("alarm-heartbeat", null, false);
      }
    });
  }

  // Lightweight in-worker heartbeat every 15s while Service Worker is alive
  setInterval(() => {
    reportPresence("interval-heartbeat", null, false);
  }, 15000);

  // Popup RPC router
  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || typeof msg.type !== "string" || !msg.type.startsWith("GHC_")) {
      return false;
    }

    (async () => {
      if (msg.type === "GHC_GET_STATUS") {
        const res = await reportPresence("popup-open", null, false);
        sendResponse({ ...res, launcherOnline });
        return;
      }
      if (msg.type === "GHC_START") {
        const res = await ctrlFetch("/hub/start", "POST", {
          protocol: msg.protocol || "auto",
          restart: Boolean(msg.restart)
        });
        sendResponse(res);
        return;
      }
      if (msg.type === "GHC_STOP") {
        const res = await ctrlFetch("/hub/stop", "POST", {});
        sendResponse(res);
        return;
      }
      if (msg.type === "GHC_SET_SETTINGS") {
        const res = await ctrlFetch("/hub/settings", "POST", msg.settings || {});
        sendResponse(res);
        return;
      }
      if (msg.type === "GHC_TOGGLE_FOLDER") {
        const res = await ctrlFetch("/hub/toggle-folder", "POST", {
          path: msg.path,
          enabled: typeof msg.enabled === "boolean" ? msg.enabled : undefined
        });
        sendResponse(res);
        return;
      }
      if (msg.type === "GHC_OPEN_ADMIN") {
        const res = await ctrlFetch("/hub/open-admin", "POST", {});
        sendResponse(res);
        return;
      }
      if (msg.type === "GHC_OPEN_CONSOLE") {
        const res = await ctrlFetch("/hub/open-console", "POST", {});
        sendResponse(res);
        return;
      }
      sendResponse({ ok: false, error: "Unknown GHC message" });
    })();

    return true;
  });

  ensureHeartbeat();
})();
