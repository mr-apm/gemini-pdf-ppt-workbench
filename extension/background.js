// background.js - MV3 Service Worker (v1.1.0)

let pendingImportPayload = null;

// ---------------------------------------------------------------------------
// Keyboard shortcuts
// ---------------------------------------------------------------------------
chrome.commands.onCommand.addListener(async (command) => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab || !tab.id || !tab.url || !tab.url.startsWith('https://gemini.google.com/')) {
    return;
  }
  if (command === 'toggle-canvas-annotator') {
    chrome.tabs.sendMessage(tab.id, { type: 'GCA_TOGGLE_OVERLAY' }).catch(() => {});
  } else if (command === 'capture-slide-to-workbench') {
    chrome.tabs.sendMessage(tab.id, { type: 'GCA_CAPTURE_CURRENT_PREVIEW_PAGE' }).catch(() => {});
  } else if (command === 'toggle-vault-sidebar') {
    chrome.tabs.sendMessage(tab.id, { type: 'GCA_TOGGLE_SIDEBAR' }).catch(() => {});
  }
});

// ---------------------------------------------------------------------------
// Helpers to find or create the annotator workbench tab
// ---------------------------------------------------------------------------
async function findWorkbenchTab() {
  const url = chrome.runtime.getURL('annotator.html');
  const tabs = await chrome.tabs.query({ url });
  return tabs && tabs.length > 0 ? tabs[0] : null;
}

async function openOrFocusWorkbench(active = true) {
  const existing = await findWorkbenchTab();
  if (existing) {
    if (active) {
      await chrome.tabs.update(existing.id, { active: true });
      if (existing.windowId) {
        await chrome.windows.update(existing.windowId, { focused: true });
      }
    }
    return { tab: existing, created: false };
  }
  const url = chrome.runtime.getURL('annotator.html');
  const tab = await chrome.tabs.create({ url, active });
  return { tab, created: true };
}

function waitForTabComplete(tabId, timeoutMs = 8000) {
  return new Promise((resolve) => {
    const start = Date.now();
    const check = () => {
      chrome.tabs.get(tabId, (t) => {
        if (chrome.runtime.lastError || !t) {
          resolve();
          return;
        }
        if (t.status === 'complete' || Date.now() - start > timeoutMs) {
          setTimeout(resolve, 180);
        } else {
          setTimeout(check, 120);
        }
      });
    };
    check();
  });
}

// ---------------------------------------------------------------------------
// In-frame extractor injected into Gemini tab (allFrames: true)
// Extracts PDF bytes (blob/URL) or rendered slide/page canvases & images
// ---------------------------------------------------------------------------
async function extractDocumentFromFrame() {
  const result = {
    frameUrl: location.href,
    title: '',
    pdfBase64: null,
    pdfUrl: null,
    images: [] // { dataUrl?, srcUrl?, width, height, top }
  };

  // Try to read document title from Gemini preview header
  try {
    const titleSelectors = [
      'immersive-panel h1',
      'immersive-panel [role="heading"]',
      '[data-test-id="immersive-panel"] h1',
      '.file-preview-header',
      '.preview-title',
      'header h1'
    ];
    for (const sel of titleSelectors) {
      const el = document.querySelector(sel);
      if (el && el.textContent && el.textContent.trim().length > 1) {
        result.title = el.textContent.trim().slice(0, 80);
        break;
      }
    }
  } catch (_) {}

  // Helper: ArrayBuffer -> base64
  function abToBase64(buf) {
    const bytes = new Uint8Array(buf);
    let binary = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    return btoa(binary);
  }

  // 1. Check for embedded PDF elements or PDF resource URLs
  try {
    const pdfCandidates = [];
    document.querySelectorAll('embed, object, iframe').forEach((el) => {
      const src = el.getAttribute('src') || el.getAttribute('data') || '';
      const type = (el.getAttribute('type') || '').toLowerCase();
      if (type.includes('pdf') || /\.pdf(\?|$)/i.test(src) || src.startsWith('blob:')) {
        pdfCandidates.push(src);
      }
    });

    if (typeof performance !== 'undefined' && performance.getEntriesByType) {
      const entries = performance.getEntriesByType('resource') || [];
      for (let i = entries.length - 1; i >= 0; i--) {
        const name = entries[i].name || '';
        if (/\.pdf(\?|$)/i.test(name) || name.includes('mime=application%2Fpdf')) {
          pdfCandidates.push(name);
          break;
        }
      }
    }

    for (const url of pdfCandidates) {
      if (!url) continue;
      try {
        const resp = await fetch(url, { credentials: 'include' });
        if (resp.ok) {
          const ct = (resp.headers.get('content-type') || '').toLowerCase();
          const buf = await resp.arrayBuffer();
          const head = new Uint8Array(buf.slice(0, 5));
          const isPdfMagic =
            head[0] === 0x25 && head[1] === 0x50 && head[2] === 0x44 && head[3] === 0x46; // %PDF
          if (isPdfMagic || ct.includes('pdf')) {
            result.pdfBase64 = abToBase64(buf);
            result.pdfUrl = url;
            return result;
          }
        }
      } catch (_) {}
    }
  } catch (_) {}

  // 2. Collect large rendered <canvas> elements (e.g., pdf.js / Google Docs / Slides viewer)
  try {
    const canvases = Array.from(document.querySelectorAll('canvas'));
    for (const c of canvases) {
      const r = c.getBoundingClientRect();
      if (c.width >= 300 && c.height >= 180 && r.width >= 200 && r.height >= 120) {
        try {
          const dataUrl = c.toDataURL('image/png');
          if (dataUrl && dataUrl.length > 1000) {
            result.images.push({
              dataUrl,
              width: c.width,
              height: c.height,
              top: r.top + window.scrollY
            });
          }
        } catch (_) {}
      }
    }
  } catch (_) {}

  // 3. Collect large slide/page <img> elements (e.g., Gemini PPT/PDF preview images)
  if (result.images.length === 0) {
    try {
      const imgs = Array.from(document.querySelectorAll('img'));
      const seen = new Set();
      for (const img of imgs) {
        if (!img.complete || img.naturalWidth < 400 || img.naturalHeight < 220) continue;
        const r = img.getBoundingClientRect();
        if (r.width < 220 || r.height < 120) continue;
        // Skip tiny avatars / icons
        const src = img.currentSrc || img.src || '';
        if (!src || seen.has(src)) continue;
        seen.add(src);

        let dataUrl = null;
        try {
          const c = document.createElement('canvas');
          c.width = img.naturalWidth;
          c.height = img.naturalHeight;
          const ctx = c.getContext('2d');
          ctx.drawImage(img, 0, 0);
          dataUrl = c.toDataURL('image/png');
        } catch (_) {
          // Cross-origin image: pass srcUrl back to background worker to fetch with credentials
        }

        result.images.push({
          dataUrl,
          srcUrl: dataUrl ? null : src,
          width: img.naturalWidth,
          height: img.naturalHeight,
          top: r.top + window.scrollY
        });
      }
    } catch (_) {}
  }

  result.images.sort((a, b) => a.top - b.top);
  return result;
}

async function fetchImageUrlAsDataUrl(url) {
  try {
    const resp = await fetch(url, { credentials: 'include' });
    if (!resp.ok) return null;
    const blob = await resp.blob();
    const buf = await blob.arrayBuffer();
    const bytes = new Uint8Array(buf);
    let binary = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    const mime = blob.type || 'image/png';
    return `data:${mime};base64,${btoa(binary)}`;
  } catch (_) {
    return null;
  }
}

async function gcaListGeminiTabs(explicitTabId) {
  if (explicitTabId) {
    try {
      return [await chrome.tabs.get(explicitTabId)];
    } catch (_) {}
  }
  const tabs = await chrome.tabs.query({ url: ['https://gemini.google.com/*', 'https://share.gemini.google/*'] });
  tabs.sort((a, b) => (b.active ? 1 : 0) - (a.active ? 1 : 0) || (b.lastAccessed || 0) - (a.lastAccessed || 0));
  return tabs;
}

function gcaNotifyImportProgress(text) {
  try {
    chrome.runtime.sendMessage({ type: 'GCA_IMPORT_PROGRESS', text }).catch(() => {});
  } catch (_) {}
}

async function gcaRestoreFocusToTab(tabId) {
  if (!tabId) return;
  try {
    const t = await chrome.tabs.get(tabId);
    await chrome.tabs.update(tabId, { active: true });
    if (t.windowId) await chrome.windows.update(t.windowId, { focused: true });
  } catch (_) {}
}

async function importDocumentFromGeminiTab(explicitTabId, restoreTabId) {
  const candidates = await gcaListGeminiTabs(explicitTabId);
  if (!candidates.length || !candidates[0].id) {
    return { ok: false, error: '未检测到已打开的 Gemini 网页端标签页，请先打开 gemini.google.com。' };
  }

  try {
    // Phase A: multi-page HTML slide deck (Gemini share page / immersive preview, "N of M" pager inside a cross-origin iframe)
    let deckError = '';
    if (typeof gcaProbeDeckInTab === 'function') {
      for (const t of candidates) {
        if (!t || !t.id) continue;
        const deck = await gcaProbeDeckInTab(t.id);
        if (!deck) continue;
        try {
          gcaNotifyImportProgress(`检测到 ${deck.total} 页幻灯片，正在逐页抓取（请勿切换标签页）...`);
          const out = await gcaCaptureDeckSlides(t, deck, {
            onProgress: (i, n) => gcaNotifyImportProgress(`正在抓取第 ${i} / ${n} 页...`)
          });
          if (out.images.length > 0) {
            const title =
              deck.title ||
              (t.title || '').replace(/\s*[-–|]\s*(?:Google\s+)?Gemini.*$/i, '').trim() ||
              'Gemini_Slides';
            return {
              ok: true,
              payload: { kind: 'images', title, images: out.images, source: 'deck-capture', note: out.stopReason || '' }
            };
          }
          deckError = '幻灯片页面抓取结果为空';
        } catch (err) {
          console.warn('[GCA] deck capture failed:', err);
          deckError = err && err.message ? err.message : String(err);
        }
        // Detected a deck on this tab and failed cleanly — don't switch back/forth into fallback capture unless no deckError
        return {
          ok: false,
          error: `幻灯片逐页抓取失败：${deckError}`
        };
      }
    }

    const targetTab = candidates[0];

    // Run all-frames extractor
    let frameResults = [];
    try {
      const execRes = await chrome.scripting.executeScript({
        target: { tabId: targetTab.id, allFrames: true },
        func: extractDocumentFromFrame
      });
      frameResults = execRes.map((r) => r.result).filter(Boolean);
    } catch (err) {
      console.warn('[GCA] executeScript error:', err);
    }

    let docTitle = '';
    for (const fr of frameResults) {
      if (fr.title) {
        docTitle = fr.title;
        break;
      }
    }
    if (!docTitle) {
      docTitle = (targetTab.title || 'Gemini_Document').replace(/\s*[-–|]\s*Google Gemini.*$/i, '').trim() || 'Gemini_Document';
    }

    // Priority 1: Direct PDF binary extracted from any frame
    const pdfHit = frameResults.find((fr) => fr.pdfBase64);
    if (pdfHit) {
      return {
        ok: true,
        payload: {
          kind: 'pdf',
          title: docTitle,
          pdfBase64: pdfHit.pdfBase64,
          source: 'direct-pdf'
        }
      };
    }

    // Priority 2: Extracted slide/page canvases or images
    const allImgs = [];
    for (const fr of frameResults) {
      if (fr.images && fr.images.length > 0) {
        for (const item of fr.images) {
          let dataUrl = item.dataUrl;
          if (!dataUrl && item.srcUrl) {
            dataUrl = await fetchImageUrlAsDataUrl(item.srcUrl);
          }
          if (dataUrl) {
            allImgs.push({
              name: `page_${String(allImgs.length + 1).padStart(2, '0')}.png`,
              dataUrl
            });
          }
        }
      }
    }

    if (allImgs.length > 0) {
      return {
        ok: true,
        payload: {
          kind: 'images',
          title: docTitle,
          images: allImgs,
          source: 'direct-dom'
        }
      };
    }

    // Priority 2.5: Fallback for HTML-only preview iframe without N-of-M pager (single page or scrollable long HTML)
    if (typeof gcaProbePreviewIframeInTab === 'function') {
      for (const t of candidates) {
        if (!t || !t.id) continue;
        const preview = await gcaProbePreviewIframeInTab(t.id);
        if (!preview) continue;
        try {
          gcaNotifyImportProgress(
            preview.scrollable ? '检测到长页面 HTML 预览，正在滚动分页截取...' : '检测到单页 HTML 预览，正在高清截取...'
          );
          const out = await gcaCapturePreviewIframePages(t, preview, {
            onProgress: (i, n) => gcaNotifyImportProgress(n > 1 ? `正在滚动截取第 ${i} / ${n} 屏...` : '正在截取 HTML 预览画面...')
          });
          if (out.images.length > 0) {
            const title = preview.title || docTitle || 'Gemini_Preview';
            return {
              ok: true,
              payload: { kind: 'images', title, images: out.images, source: 'iframe-scroll', note: out.stopReason || '' }
            };
          }
        } catch (err) {
          console.warn('[GCA] iframe scroll capture failed:', err);
          if (!deckError) deckError = err && err.message ? err.message : String(err);
        }
      }
    }

    // Priority 3: Graceful fallback — ask Gemini tab to crop current visible preview panel
    try {
      await chrome.tabs.update(targetTab.id, { active: true });
      if (targetTab.windowId) {
        await chrome.windows.update(targetTab.windowId, { focused: true });
      }
      await new Promise((r) => setTimeout(r, 220));
      const capResp = await new Promise((resolve) => {
        chrome.tabs.sendMessage(targetTab.id, { type: 'GCA_GRAB_PREVIEW_ONCE' }, (resp) => {
          if (chrome.runtime.lastError) resolve(null);
          else resolve(resp);
        });
      });
      if (capResp && capResp.ok && capResp.dataUrl) {
        return {
          ok: true,
          payload: {
            kind: 'images',
            title: capResp.title || docTitle,
            images: [{ name: 'page_01.png', dataUrl: capResp.dataUrl }],
            source: 'fallback-capture'
          }
        };
      }
    } catch (_) {}

    return {
      ok: false,
      error: `未能从当前 Gemini 页面读取到 PDF 或幻灯片画面，请先打开右侧文档/PPT 预览（或 Gemini 分享页的幻灯片），或在 Gemini 页面按 Alt+S 逐页抓入。${deckError ? `（原因：${deckError}）` : ''}`
    };
  } finally {
    if (restoreTabId && restoreTabId !== candidates[0]?.id) {
      await gcaRestoreFocusToTab(restoreTabId);
    }
  }
}

// ---------------------------------------------------------------------------
// Message router
// ---------------------------------------------------------------------------
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.type === 'GCA_CAPTURE_VISIBLE_TAB') {
    const windowId = sender.tab ? sender.tab.windowId : chrome.windows.WINDOW_ID_CURRENT;
    chrome.tabs.captureVisibleTab(windowId, { format: 'png' }, (dataUrl) => {
      if (chrome.runtime.lastError) {
        sendResponse({ ok: false, error: chrome.runtime.lastError.message });
      } else {
        sendResponse({ ok: true, dataUrl });
      }
    });
    return true;
  }

  if (message.type === 'GCA_OPEN_PDF_WORKBENCH') {
    openOrFocusWorkbench(true).then(({ tab }) => {
      sendResponse({ ok: true, tabId: tab.id });
    });
    return true;
  }

  // Direct import triggered from Popup, Gemini floating bar, or Workbench topbar
  if (message.type === 'GCA_IMPORT_FROM_GEMINI') {
    (async () => {
      try {
        const explicitTabId = message.tabId || (sender.tab && sender.tab.url && (sender.tab.url.startsWith('https://gemini.google.com/') || sender.tab.url.startsWith('https://share.gemini.google/')) ? sender.tab.id : null);
        const restoreTabId = message.returnDirect && sender.tab ? sender.tab.id : null;
        const res = await importDocumentFromGeminiTab(explicitTabId, restoreTabId);
        if (!res.ok) {
          sendResponse(res);
          return;
        }

        // If requested from inside annotator.html, return payload directly!
        if (message.returnDirect) {
          sendResponse(res);
          return;
        }

        // Otherwise open/focus workbench and deliver payload
        pendingImportPayload = res.payload;
        const { tab, created } = await openOrFocusWorkbench(true);
        if (!created) {
          chrome.tabs.sendMessage(tab.id, { type: 'GCA_LOAD_IMPORT', payload: res.payload }).catch(() => {});
          pendingImportPayload = null;
        }
        sendResponse({ ok: true, count: res.payload.kind === 'images' ? res.payload.images.length : 1, source: res.payload.source });
      } catch (err) {
        console.warn('[GCA] GCA_IMPORT_FROM_GEMINI uncaught error:', err);
        sendResponse({ ok: false, error: `导入异常：${err && err.message ? err.message : String(err)}` });
      }
    })();
    return true;
  }

  // Annotator tab pulls pending import on startup
  if (message.type === 'GCA_CONSUME_PENDING_IMPORT') {
    const data = pendingImportPayload;
    pendingImportPayload = null;
    sendResponse({ ok: true, payload: data });
    return true;
  }

  // Incremental page capture from Gemini Web (Alt+S or "+抓此页")
  if (message.type === 'GCA_PUSH_CAPTURED_PAGE') {
    (async () => {
      const existing = await findWorkbenchTab();
      if (existing) {
        chrome.tabs.sendMessage(
          existing.id,
          {
            type: 'GCA_APPEND_PAGE',
            title: message.title,
            dataUrl: message.dataUrl
          },
          (resp) => {
            if (chrome.runtime.lastError) {
              sendResponse({ ok: false, error: chrome.runtime.lastError.message });
            } else {
              sendResponse({ ok: true, totalPages: resp && resp.totalPages ? resp.totalPages : null });
            }
          }
        );
      } else {
        // Open workbench in background tab so user can keep flipping pages in Gemini
        pendingImportPayload = {
          kind: 'images',
          title: message.title || 'Gemini_Preview',
          images: [{ name: 'page_01.png', dataUrl: message.dataUrl }],
          source: 'incremental-capture'
        };
        const { tab } = await openOrFocusWorkbench(false);
        await waitForTabComplete(tab.id);
        sendResponse({ ok: true, totalPages: 1, openedBackground: true });
      }
    })();
    return true;
  }

  // Deliver annotated pages + Markdown back to Gemini tab
  if (message.type === 'GCA_SEND_TO_GEMINI_TAB') {
    (async () => {
      try {
        const tabs = await chrome.tabs.query({ url: 'https://gemini.google.com/*' });
        if (!tabs || tabs.length === 0) {
          sendResponse({
            ok: false,
            error: '未检测到已打开的 Gemini 网页端标签页，请先打开 gemini.google.com 对话窗口。'
          });
          return;
        }
        const targetTab = tabs.find((t) => t.active) || tabs[0];
        await chrome.tabs.update(targetTab.id, { active: true });
        if (targetTab.windowId) {
          await chrome.windows.update(targetTab.windowId, { focused: true });
        }
        setTimeout(() => {
          chrome.tabs.sendMessage(
            targetTab.id,
            {
              type: 'GCA_INJECT_PAYLOAD',
              images: message.images || [],
              markdown: message.markdown || ''
            },
            (resp) => {
              if (chrome.runtime.lastError) {
                sendResponse({
                  ok: false,
                  error: '无法连接到 Gemini 页面，请刷新 Gemini 标签页后重试。'
                });
              } else {
                sendResponse(resp || { ok: true });
              }
            }
          );
        }, 250);
      } catch (err) {
        sendResponse({ ok: false, error: String(err) });
      }
    })();
    return true;
  }
});

// Integrated module: multi-page HTML slide deck capture (Gemini share page / immersive preview)
try {
  importScripts('deck-capture.js');
} catch (err) {
  console.warn('[GCA] Failed to load deck-capture module:', err);
}

// Integrated module: Local Windows right-click background uploader (127.0.0.1:28795)
try {
  importScripts('upload-bridge-config.js', 'upload-background.js');
} catch (err) {
  console.warn('[GCA] Failed to load upload-background module:', err);
}

// Integrated module: Local Master Hub lifecycle & multi-window auto-stop bridge (127.0.0.1:28796)
try {
  importScripts('hub-control-config.js', 'hub-control-background.js');
} catch (err) {
  console.warn('[GCA] Failed to load hub-control-background module:', err);
}

// Integrated module: Local Companion Bridge proxy (127.0.0.1:28797 — Chat Vault + Live Preview)
try {
  importScripts('companion-config.js', 'companion-background.js');
} catch (err) {
  console.warn('[GCA] Failed to load companion-background module:', err);
}
