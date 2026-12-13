// upload-background.js - Background long-poll worker for local right-click silent upload bridge
// Loaded by background.js via importScripts('upload-bridge-config.js', 'upload-background.js')
(() => {
  if (self.__geminiLocalUploaderBgLoaded) return;
  self.__geminiLocalUploaderBgLoaded = true;

  const BRIDGE_URL = self.GEMINI_UPLOAD_BRIDGE_URL || "http://127.0.0.1:28795";
  const BRIDGE_TOKEN = self.GEMINI_UPLOAD_BRIDGE_TOKEN || "";

  let pollingActive = false;
  let bridgeOnline = false;

  function arrayBufferToBase64(buffer) {
    const bytes = new Uint8Array(buffer);
    const chunkSize = 0x8000;
    let binary = "";
    for (let i = 0; i < bytes.length; i += chunkSize) {
      const chunk = bytes.subarray(i, i + chunkSize);
      binary += String.fromCharCode.apply(null, chunk);
    }
    return btoa(binary);
  }

  async function getPrefs() {
    return await chrome.storage.local.get({
      gluAppendPathNote: true,
      gluAutoSend: false
    });
  }

  async function saveLastStatus(statusObj) {
    await chrome.storage.local.set({ gluLastStatus: statusObj, gluBridgeOnline: bridgeOnline });
  }

  function flashBadge(text, color) {
    try {
      chrome.action.setBadgeText({ text });
      chrome.action.setBadgeBackgroundColor({ color });
      setTimeout(() => {
        try { chrome.action.setBadgeText({ text: "" }); } catch {}
      }, 4500);
    } catch {}
  }

  async function pickTargetGeminiTab() {
    const tabs = await chrome.tabs.query({ url: "https://gemini.google.com/*" });
    if (!tabs || tabs.length === 0) return null;
    const sorted = [...tabs].sort((a, b) => {
      const activeDiff = (b.active ? 1 : 0) - (a.active ? 1 : 0);
      if (activeDiff !== 0) return activeDiff;
      return (b.lastAccessed || 0) - (a.lastAccessed || 0);
    });
    return sorted[0];
  }

  async function ackJob(jobId, payload) {
    try {
      await fetch(`${BRIDGE_URL}/ack/${jobId}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Bridge-Token": BRIDGE_TOKEN
        },
        body: JSON.stringify(payload)
      });
    } catch {}
  }

  async function handleJob(job) {
    const targetTab = await pickTargetGeminiTab();
    if (!targetTab) {
      const err = "未找到已打开的 Google Gemini 页面";
      await ackJob(job.id, { ok: false, error: err });
      await saveLastStatus({ ok: false, error: err, files: job.files.map((f) => f.name), time: Date.now() });
      flashBadge("!", "#DC2626");
      return;
    }

    try {
      const filePayloads = [];
      for (const f of job.files) {
        const res = await fetch(`${BRIDGE_URL}/file/${job.id}/${f.index}`, {
          headers: { "X-Bridge-Token": BRIDGE_TOKEN }
        });
        if (!res.ok) {
          throw new Error(`拉取文件失败 (${res.status}): ${f.name}`);
        }
        const buf = await res.arrayBuffer();
        filePayloads.push({
          name: f.name,
          mimeType: f.mimeType || "application/octet-stream",
          size: f.size,
          base64: arrayBufferToBase64(buf)
        });
      }

      const prefs = await getPrefs();
      const noteText = prefs.gluAppendPathNote ? (job.noteText || "") : "";
      const autoSend = Boolean(job.autoSend || prefs.gluAutoSend);

      // Strictly background injection: never calls chrome.windows.update({ focused: true })
      const injectRes = await chrome.tabs.sendMessage(targetTab.id, {
        type: "GLU_INJECT_FILES",
        files: filePayloads,
        noteText,
        autoSend
      });

      if (injectRes && injectRes.ok) {
        await ackJob(job.id, {
          ok: true,
          method: injectRes.method || "unknown",
          tabTitle: targetTab.title || ""
        });
        await saveLastStatus({
          ok: true,
          files: job.files.map((f) => f.name),
          method: injectRes.method || "",
          tabTitle: targetTab.title || "",
          time: Date.now()
        });
        flashBadge("OK", "#16A34A");
      } else {
        const errMsg = injectRes?.error || "页面注入失败，请刷新 Gemini 页面后重试";
        await ackJob(job.id, { ok: false, error: errMsg, tabTitle: targetTab.title || "" });
        await saveLastStatus({
          ok: false,
          error: errMsg,
          files: job.files.map((f) => f.name),
          tabTitle: targetTab.title || "",
          time: Date.now()
        });
        flashBadge("!", "#DC2626");
      }
    } catch (err) {
      const msg = err?.message || String(err);
      await ackJob(job.id, { ok: false, error: msg });
      await saveLastStatus({
        ok: false,
        error: msg,
        files: job.files.map((f) => f.name),
        time: Date.now()
      });
      flashBadge("!", "#DC2626");
    }
  }

  async function pollLoop() {
    if (pollingActive || !BRIDGE_TOKEN) return;
    pollingActive = true;
    try {
      while (pollingActive) {
        try {
          const res = await fetch(`${BRIDGE_URL}/poll?timeout=24000`, {
            headers: { "X-Bridge-Token": BRIDGE_TOKEN },
            cache: "no-store"
          });
          if (!res.ok) {
            bridgeOnline = false;
            await chrome.storage.local.set({ gluBridgeOnline: false });
            await new Promise((r) => setTimeout(r, 4000));
            continue;
          }
          if (!bridgeOnline) {
            bridgeOnline = true;
            await chrome.storage.local.set({ gluBridgeOnline: true });
          }
          const data = await res.json();
          if (data && data.job) {
            await handleJob(data.job);
          }
        } catch {
          bridgeOnline = false;
          await chrome.storage.local.set({ gluBridgeOnline: false });
          await new Promise((r) => setTimeout(r, 4000));
        }
      }
    } finally {
      pollingActive = false;
    }
  }

  function ensureRunning() {
    if (chrome.alarms) {
      chrome.alarms.create("glu-bridge-keepalive", { periodInMinutes: 0.5 });
    }
    pollLoop();
  }

  chrome.runtime.onInstalled.addListener(() => ensureRunning());
  chrome.runtime.onStartup.addListener(() => ensureRunning());
  if (chrome.alarms) {
    chrome.alarms.onAlarm.addListener((alarm) => {
      if (alarm.name === "glu-bridge-keepalive") {
        pollLoop();
      }
    });
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg?.type === "GLU_PING") {
      pollLoop();
      sendResponse({ ok: true, bridgeOnline });
      return false;
    }
    if (msg?.type === "GLU_GET_STATE") {
      chrome.storage.local.get({
        gluAppendPathNote: true,
        gluAutoSend: false,
        gluLastStatus: null,
        gluBridgeOnline: false
      }).then((st) => {
        pollLoop();
        sendResponse({ ...st, gluBridgeOnline: bridgeOnline });
      });
      return true;
    }
    return false;
  });

  ensureRunning();
})();
