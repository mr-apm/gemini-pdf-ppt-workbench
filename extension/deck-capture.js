// deck-capture.js (v1.5.9)
// Multi-page HTML slide deck import for Gemini share pages / immersive previews.
// The slides live in a cross-origin iframe (*.scf.usercontent.goog) as plain HTML with an
// "N of M" pager, so there is no PDF / <img> / <canvas> to read. We therefore:
//   1. find the frame that owns the pager,
//   2. step through every page by clicking the pager's next button inside that frame,
//   3. screenshot the visible tab and crop to the slide rectangle for each page.
// Loaded by background.js via importScripts (service worker) and by the headless test page.

/* ---------------------------------------------------------------------------
 * In-frame API. Serialised by chrome.scripting.executeScript => MUST be self-contained.
 * ------------------------------------------------------------------------- */
function gcaDeckFrameApi(action, arg) {
  const RE_OF = /^(?:第\s*)?(\d{1,3})\s*(?:of|\/|／)\s*(\d{1,3})(?:\s*页)?$/i;
  const RE_CN = /^第\s*(\d{1,3})\s*页\s*[\/／,，]?\s*共\s*(\d{1,3})\s*页$/;

  function isVisible(el) {
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return false;
    const cs = getComputedStyle(el);
    return cs.visibility !== 'hidden' && cs.display !== 'none' && cs.opacity !== '0';
  }

  function queryDeep(root, selector) {
    const out = [];
    const walk = (node) => {
      if (!node || !node.querySelectorAll) return;
      for (const el of node.querySelectorAll(selector)) out.push(el);
      for (const el of node.querySelectorAll('*')) {
        if (el.shadowRoot) walk(el.shadowRoot);
      }
    };
    walk(root);
    return out;
  }

  function parseCounter(text) {
    const t = String(text || '').replace(/\s+/g, ' ').trim();
    if (!t || t.length > 18) return null;
    const m = RE_OF.exec(t) || RE_CN.exec(t);
    if (!m) return null;
    const cur = Number(m[1]);
    const total = Number(m[2]);
    if (!(total >= 1 && cur >= 1 && cur <= total)) return null;
    return { cur, total, text: t };
  }

  function findCounter() {
    if (!document.body) return null;
    const hits = [];
    for (const el of queryDeep(document.body, '*')) {
      if (el.childElementCount > 4) continue;
      const tag = el.tagName;
      if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'NOSCRIPT') continue;
      const txt = el.textContent;
      if (!txt || txt.length > 28) continue;
      const info = parseCounter(txt);
      if (!info || !isVisible(el)) continue;
      hits.push({ el, info });
    }
    for (const h of hits) {
      if (!hits.some((o) => o !== h && h.el.contains(o.el))) return h;
    }
    return null;
  }

  function clickablesNear(counterEl) {
    const cr = counterEl.getBoundingClientRect();
    const cy = cr.top + cr.height / 2;
    let box = counterEl.parentElement || (counterEl.getRootNode && counterEl.getRootNode().host);
    for (let k = 0; k < 5 && box; k++) {
      const raw = queryDeep(box, 'button,[role="button"],a[href],[tabindex]:not([tabindex="-1"])').filter((b) => {
        if (b === counterEl || b.contains(counterEl) || counterEl.contains(b)) return false;
        if (!isVisible(b)) return false;
        const br = b.getBoundingClientRect();
        const by = br.top + br.height / 2;
        if (Math.abs(by - cy) > 36) return false;
        const gap = Math.max(0, cr.left - br.right, br.left - cr.right);
        return gap <= 180;
      });
      const list = Array.from(new Set(raw)).filter((b) => !raw.some((o) => o !== b && b.contains(o)));
      if (list.length >= 2) return list;
      if (box.tagName === 'BODY') break;
      box = box.parentElement || (box.getRootNode && box.getRootNode().host);
    }
    return [];
  }

  function pickButtons(list) {
    const label = (b) =>
      `${b.getAttribute('aria-label') || ''} ${b.getAttribute('title') || ''} ${b.textContent || ''}`.toLowerCase();
    const byX = [...list].sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left);
    let prev = byX.find((b) => /prev|previous|上一|chevron_left|navigate_before|‹|←/.test(label(b)));
    let next = [...byX].reverse().find((b) => /next|下一|chevron_right|navigate_next|›|→/.test(label(b)));
    if (!prev) prev = byX[0];
    if (!next) next = byX[byX.length - 1];
    if (prev === next) next = byX[byX.length - 1] === prev ? null : byX[byX.length - 1];
    return { prev, next };
  }

  function fireClick(el) {
    try { el.focus({ preventScroll: true }); } catch (_) {}
    if (typeof el.click === 'function') {
      el.click();
      return;
    }
    const r = el.getBoundingClientRect();
    const init = {
      bubbles: true,
      cancelable: true,
      composed: true,
      view: window,
      clientX: r.left + r.width / 2,
      clientY: r.top + r.height / 2,
      button: 0
    };
    try { el.dispatchEvent(new PointerEvent('pointerdown', init)); } catch (_) {}
    el.dispatchEvent(new MouseEvent('mousedown', init));
    try { el.dispatchEvent(new PointerEvent('pointerup', init)); } catch (_) {}
    el.dispatchEvent(new MouseEvent('mouseup', init));
    el.dispatchEvent(new MouseEvent('click', init));
  }

  function sendArrowKey(dir) {
    const key = dir === 'prev' ? 'ArrowLeft' : 'ArrowRight';
    const code = dir === 'prev' ? 37 : 39;
    const tgt =
      document.activeElement && document.activeElement !== document.documentElement
        ? document.activeElement
        : (document.body || document);
    try {
      tgt.dispatchEvent(
        new KeyboardEvent('keydown', { key, code: key, keyCode: code, which: code, bubbles: true, cancelable: true })
      );
    } catch (_) {}
  }

  function iframeList() {
    return queryDeep(document, 'iframe');
  }

  function findHeadingTitle() {
    try {
      const heads = document.querySelectorAll('h1, h2, [role="heading"], .title, header span');
      for (const el of heads) {
        if (!isVisible(el)) continue;
        const t = (el.textContent || '').replace(/\s+/g, ' ').trim();
        if (t.length >= 2 && t.length <= 80 && !parseCounter(t)) return t;
      }
    } catch (_) {}
    return '';
  }

  function readScrollMetrics(el) {
    if (!el) return { top: 0, sh: window.innerHeight, ch: window.innerHeight };
    const isRoot =
      el === document.documentElement || el === document.body || el === document.scrollingElement;
    const ch = isRoot ? window.innerHeight : el.clientHeight;
    return { top: Math.round(el.scrollTop || 0), sh: Math.round(el.scrollHeight || ch), ch: Math.round(ch || 1) };
  }

  function resolveScrollEl() {
    const root = document.scrollingElement || document.documentElement || document.body;
    const vh = window.innerHeight || 1;
    const minExtra = Math.max(72, Math.round(vh * 0.14));
    if (root && root.scrollHeight > vh + minExtra) {
      window.__gcaScrollTarget = null;
      return root;
    }
    let best = null;
    let bestArea = 0;
    if (document.body) {
      for (const el of document.body.querySelectorAll('*')) {
        const cs = getComputedStyle(el);
        if (cs.overflowY !== 'auto' && cs.overflowY !== 'scroll') continue;
        const innerExtra = Math.max(72, Math.round((el.clientHeight || 1) * 0.14));
        if (el.scrollHeight <= el.clientHeight + innerExtra) continue;
        if (el.clientWidth < 240 || el.clientHeight < 180) continue;
        const r = el.getBoundingClientRect();
        const area = r.width * r.height;
        if (area > bestArea && isVisible(el)) {
          best = el;
          bestArea = area;
        }
      }
    }
    window.__gcaScrollTarget = best;
    return best || root;
  }

  switch (action) {
    case 'probe': {
      const h = findCounter();
      if (!h) return { found: false };
      return { found: true, cur: h.info.cur, total: h.info.total, text: h.info.text, title: findHeadingTitle() };
    }
    case 'previewProbe': {
      if (!document.body || window.innerWidth < 280 || window.innerHeight < 180) return { found: false };
      if (getComputedStyle(document.documentElement).display === 'none') return { found: false };
      const txtLen = (document.body.innerText || '').replace(/\s+/g, '').length;
      const hasBigBox =
        txtLen >= 16 ||
        Array.from(document.body.querySelectorAll('div,section,article,main,svg,canvas,img,table')).some((el) => {
          const r = el.getBoundingClientRect();
          return r.width >= 200 && r.height >= 120 && isVisible(el);
        });
      if (!hasBigBox) return { found: false };
      const sc = resolveScrollEl();
      const m = readScrollMetrics(sc);
      const scrollThreshold = Math.max(72, Math.round(m.ch * 0.14));
      return {
        found: true,
        iw: window.innerWidth,
        ih: window.innerHeight,
        url: location.href,
        isPreviewHost: /usercontent\.goog|shim\.html|immersive/i.test(location.href),
        title: findHeadingTitle(),
        scrollable: m.sh > m.ch + scrollThreshold,
        scrollHeight: m.sh,
        clientHeight: m.ch
      };
    }
    case 'scrollState': {
      const el =
        window.__gcaScrollTarget && window.__gcaScrollTarget.isConnected
          ? window.__gcaScrollTarget
          : resolveScrollEl();
      return readScrollMetrics(el);
    }
    case 'setScroll': {
      const el =
        window.__gcaScrollTarget && window.__gcaScrollTarget.isConnected
          ? window.__gcaScrollTarget
          : resolveScrollEl();
      const targetTop = Math.max(0, Number(arg) || 0);
      if (el) {
        if (typeof el.scrollTo === 'function') {
          el.scrollTo({ top: targetTop, behavior: 'instant' });
        } else {
          el.scrollTop = targetTop;
        }
      } else {
        window.scrollTo({ top: targetTop, behavior: 'instant' });
      }
      return readScrollMetrics(el);
    }
    case 'state': {
      const h = findCounter();
      return h ? { cur: h.info.cur, total: h.info.total, text: h.info.text } : null;
    }
    case 'click': {
      const dir = arg === 'prev' ? 'prev' : 'next';
      const h = findCounter();
      if (h) {
        const picked = pickButtons(clickablesNear(h.el));
        const btn = dir === 'prev' ? picked.prev : picked.next;
        if (btn && !btn.disabled && btn.getAttribute('aria-disabled') !== 'true') {
          fireClick(btn);
          return { via: 'button' };
        }
      }
      sendArrowKey(dir);
      return { via: 'key' };
    }
    case 'key': {
      sendArrowKey(arg === 'prev' ? 'prev' : 'next');
      return { via: 'key' };
    }
    case 'rect': {
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const counter = findCounter();
      let bestNoCounter = null;
      let bestNoCounterArea = 0;
      let bestAny = null;
      let bestAnyArea = 0;
      if (document.body) {
        for (const el of queryDeep(document.body, '*')) {
          const tag = el.tagName;
          if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'NOSCRIPT') continue;
          if (tag === 'HTML' || tag === 'BODY') continue;
          const r = el.getBoundingClientRect();
          if (r.width < 320 || r.height < 180) continue;
          if (r.width > vw + 2 || r.height > vh + 2) continue;
          const ratio = r.width / r.height;
          if (ratio < 1.25 || ratio > 2.2) continue;
          const ix = Math.max(0, Math.min(r.right, vw) - Math.max(r.left, 0));
          const iy = Math.max(0, Math.min(r.bottom, vh) - Math.max(r.top, 0));
          const area = r.width * r.height;
          if (ix * iy < area * 0.6) continue;
          if (!isVisible(el)) continue;
          const hasCounter = counter ? (el === counter.el || el.contains(counter.el)) : false;
          if (!hasCounter && area > bestNoCounterArea) {
            bestNoCounter = r;
            bestNoCounterArea = area;
          }
          if (area > bestAnyArea) {
            bestAny = r;
            bestAnyArea = area;
          }
        }
      }
      const chosen = bestNoCounter || bestAny;
      if (!chosen) return { x: 0, y: 0, w: vw, h: vh, vw, vh, fallback: true };
      return { x: chosen.left, y: chosen.top, w: chosen.width, h: chosen.height, vw, vh, fallback: false };
    }
    case 'viewportInfo':
      return { iw: window.innerWidth, ih: window.innerHeight, dpr: window.devicePixelRatio || 1 };
    case 'iframes': {
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      return iframeList().map((el, i) => {
        const r = el.getBoundingClientRect();
        const cs = getComputedStyle(el);
        const hidden = cs.display === 'none' || cs.visibility === 'hidden' || cs.opacity === '0';
        const ix = hidden ? 0 : Math.max(0, Math.min(r.right, vw) - Math.max(r.left, 0));
        const iy = hidden ? 0 : Math.max(0, Math.min(r.bottom, vh) - Math.max(r.top, 0));
        return {
          i,
          x: r.left + el.clientLeft,
          y: r.top + el.clientTop,
          w: el.clientWidth,
          h: el.clientHeight,
          visArea: Math.round(ix * iy),
          hidden,
          title: el.getAttribute('title') || '',
          src: el.getAttribute('src') || ''
        };
      });
    }
    case 'iframeRect': {
      const el = iframeList()[Number(arg)];
      if (!el) return null;
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden' || cs.opacity === '0') return null;
      const r = el.getBoundingClientRect();
      return {
        x: r.left + el.clientLeft,
        y: r.top + el.clientTop,
        w: el.clientWidth,
        h: el.clientHeight
      };
    }
    case 'scrollIntoView': {
      const el = iframeList()[Number(arg)];
      if (el) el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
      return { ok: Boolean(el) };
    }
    case 'scrollBy': {
      const dx = Number(arg?.dx) || 0;
      const dy = Number(arg?.dy) || 0;
      const el = arg?.iframeIdx != null && Number(arg.iframeIdx) >= 0 ? iframeList()[Number(arg.iframeIdx)] : null;
      if (el) {
        let p = el.parentElement;
        while (p && p !== document.documentElement) {
          const cs = getComputedStyle(p);
          const scY = /(auto|scroll|overlay)/.test(cs.overflowY) && p.scrollHeight > p.clientHeight + 4;
          const scX = /(auto|scroll|overlay)/.test(cs.overflowX) && p.scrollWidth > p.clientWidth + 4;
          if (scY || scX) {
            p.scrollBy({ left: dx, top: dy, behavior: 'instant' });
            return { ok: true, target: 'ancestor' };
          }
          p = p.parentElement;
        }
      }
      window.scrollBy({ left: dx, top: dy, behavior: 'instant' });
      return { ok: true, target: 'window' };
    }
    case 'installListener':
      if (!window.__gcaProbeListener) {
        window.__gcaProbeListener = true;
        window.addEventListener('message', (e) => {
          const d = e && e.data;
          if (!d || typeof d !== 'object') return;
          if (typeof d.__gcaProbe === 'string') window.__gcaProbeId = d.__gcaProbe;
          if (d.__gcaRelay && typeof d.__gcaRelay === 'object') {
            const m = d.__gcaRelay;
            const hops = Array.isArray(m.hops) ? m.hops : [];
            window.__gcaRelayData = { runId: m.runId, ox: m.ox, oy: m.oy, hops };
            iframeList().forEach((el, i) => {
              try {
                if (!el.contentWindow) return;
                const cs = getComputedStyle(el);
                if (cs.display === 'none' || cs.visibility === 'hidden' || cs.opacity === '0') return;
                const r = el.getBoundingClientRect();
                if (r.width < 1 || r.height < 1) return;
                el.contentWindow.postMessage(
                  {
                    __gcaRelay: {
                      runId: m.runId,
                      ox: m.ox + r.left + el.clientLeft,
                      oy: m.oy + r.top + el.clientTop,
                      hops: hops.concat(i)
                    }
                  },
                  '*'
                );
              } catch (_) {}
            });
          }
        });
      }
      window.__gcaProbeId = null;
      return { ok: true };
    case 'postProbe': {
      let n = 0;
      iframeList().forEach((el, i) => {
        try {
          if (!el.contentWindow) return;
          el.contentWindow.postMessage({ __gcaProbe: `${arg}:${i}` }, '*');
          n++;
        } catch (_) {}
      });
      return { posted: n };
    }
    case 'readProbe':
      return window.__gcaProbeId || null;
    case 'startRelay': {
      const runId = String(arg || '');
      let n = 0;
      iframeList().forEach((el, i) => {
        try {
          if (!el.contentWindow) return;
          const cs = getComputedStyle(el);
          if (cs.display === 'none' || cs.visibility === 'hidden' || cs.opacity === '0') return;
          const r = el.getBoundingClientRect();
          if (r.width < 1 || r.height < 1) return;
          el.contentWindow.postMessage(
            {
              __gcaRelay: {
                runId,
                ox: r.left + el.clientLeft,
                oy: r.top + el.clientTop,
                hops: [i]
              }
            },
            '*'
          );
          n++;
        } catch (_) {}
      });
      return { posted: n };
    }
    case 'readRelay': {
      const d = window.__gcaRelayData;
      if (!d || (arg && d.runId !== arg)) return null;
      return d;
    }
    default:
      return null;
  }
}

/* ---------------------------------------------------------------------------
 * Service-worker side orchestration (uses chrome.* APIs).
 * ------------------------------------------------------------------------- */
const GCA_DECK = { lastCaptureAt: 0, swCropBroken: false };

function gcaSleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function gcaWithTimeout(promise, ms, label) {
  let timer = null;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label || '操作'}超时 (${Math.round(ms / 1000)}s)`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

async function gcaFocusTabAndWindow(tab) {
  await gcaWithTimeout(chrome.tabs.update(tab.id, { active: true }), 4000, '激活目标标签页');
  if (tab.windowId) {
    try {
      const win = await gcaWithTimeout(chrome.windows.get(tab.windowId), 3000, '获取窗口状态');
      const upd = win && win.state === 'minimized' ? { state: 'normal', focused: true } : { focused: true };
      await gcaWithTimeout(chrome.windows.update(tab.windowId, upd), 4000, '聚焦目标窗口');
    } catch (_) {}
  }
}

async function gcaExec(tabId, frameId, args) {
  const res = await gcaWithTimeout(
    chrome.scripting.executeScript({
      target: { tabId, frameIds: [frameId] },
      func: gcaDeckFrameApi,
      args
    }),
    5000,
    `执行页面指令(${args?.[0] || ''})`
  );
  return res && res[0] ? res[0].result : null;
}

async function gcaProbeDeckInTab(tabId) {
  let res = [];
  try {
    res = await gcaWithTimeout(
      chrome.scripting.executeScript({
        target: { tabId, allFrames: true },
        func: gcaDeckFrameApi,
        args: ['probe']
      }),
      5000,
      '探测幻灯片翻页器'
    );
  } catch (err) {
    console.warn('[GCA] deck probe failed:', err);
    return null;
  }
  const hits = (res || []).filter((r) => r && r.result && r.result.found && r.result.total >= 2);
  if (!hits.length) return null;
  hits.sort((a, b) => (a.frameId === 0 ? 1 : 0) - (b.frameId === 0 ? 1 : 0));
  if (hits.length === 1) {
    return { frameId: hits[0].frameId, ...hits[0].result };
  }

  // On multi-turn share threads there can be several preview iframes; prefer the one most visible in viewport
  let vp = null;
  try {
    vp = await gcaExec(tabId, 0, ['viewportInfo']);
  } catch (_) {}
  let bestHit = hits[hits.length - 1];
  let bestScore = -1;
  for (const h of hits) {
    let score = 0;
    try {
      if (h.frameId === 0) {
        score = 1;
      } else if (vp) {
        const ctx = await gcaResolveFrameContext(tabId, h.frameId);
        if (ctx.topScrollIdx >= 0) {
          const r = await gcaExec(tabId, 0, ['iframeRect', ctx.topScrollIdx]);
          if (r && r.w >= 40 && r.h >= 40) {
            const ov = Math.max(0, Math.min(r.y + r.h, vp.ih) - Math.max(r.y, 0));
            score = ov * Math.max(1, r.w);
          }
        }
      }
    } catch (_) {}
    if (score >= bestScore) {
      bestScore = score;
      bestHit = h;
    }
  }
  return { frameId: bestHit.frameId, ...bestHit.result };
}

async function gcaInstallListenersInTab(tabId, fallbackFrameId) {
  let ok = false;
  try {
    await chrome.scripting.executeScript({
      target: { tabId, allFrames: true },
      func: gcaDeckFrameApi,
      args: ['installListener']
    });
    ok = true;
  } catch (_) {}
  if (fallbackFrameId != null) {
    await gcaExec(tabId, fallbackFrameId, ['installListener']).catch(() => {});
  }
  return ok;
}

async function gcaResolveViaRelay(tabId, frameId) {
  if (frameId === 0) return { ox: 0, oy: 0, hops: [] };
  await gcaInstallListenersInTab(tabId, frameId);
  const runId = `rel_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  await gcaExec(tabId, 0, ['startRelay', runId]).catch(() => null);
  await gcaSleep(140);
  let res = await gcaExec(tabId, frameId, ['readRelay', runId]).catch(() => null);
  if (!res) {
    await gcaSleep(180);
    res = await gcaExec(tabId, frameId, ['readRelay', runId]).catch(() => null);
  }
  return res && Array.isArray(res.hops) && res.hops.length ? res : null;
}

async function gcaResolveIframeIndex(tabId, parentId, childId) {
  const token = `gca${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  try {
    await gcaExec(tabId, childId, ['installListener']);
    await gcaExec(tabId, parentId, ['postProbe', token]);
    await gcaSleep(150);
    let got = await gcaExec(tabId, childId, ['readProbe']);
    if (!got) {
      await gcaSleep(150);
      got = await gcaExec(tabId, childId, ['readProbe']);
    }
    if (typeof got === 'string' && got.startsWith(`${token}:`)) {
      const idx = Number(got.split(':')[1]);
      if (Number.isInteger(idx) && idx >= 0) {
        const r = await gcaExec(tabId, parentId, ['iframeRect', idx]);
        if (r && r.w >= 40 && r.h >= 40) return idx;
      }
    }
  } catch (_) {}
  try {
    const rawList = (await gcaExec(tabId, parentId, ['iframes'])) || [];
    const list = rawList.filter((it) => !it.hidden && it.w >= 40 && it.h >= 40);
    if (!list.length) return -1;
    const sz = await gcaExec(tabId, childId, ['viewportInfo']);
    const match = sz ? list.filter((it) => Math.abs(it.w - sz.iw) <= 6 && Math.abs(it.h - sz.ih) <= 6) : [];
    const pool = match.length ? match : list.filter((it) => it.w >= 200 && it.h >= 120);
    if (pool.length) {
      pool.sort((a, b) => a.visArea - b.visArea || a.i - b.i);
      return pool[pool.length - 1].i;
    }
    return list[0].i;
  } catch (_) {}
  return -1;
}

async function gcaResolveFrameChain(tabId, frameId) {
  if (frameId === 0) return [];
  const frames = (await chrome.webNavigation.getAllFrames({ tabId })) || [];
  const byId = new Map(frames.map((f) => [f.frameId, f]));
  const chain = [];
  let cur = frameId;
  let guard = 0;
  while (cur !== 0 && byId.has(cur) && guard++ < 8) {
    const f = byId.get(cur);
    chain.unshift({ frameId: cur, parentId: f.parentFrameId });
    cur = f.parentFrameId;
  }
  if (cur !== 0) return [];
  for (const hop of chain) {
    hop.index = await gcaResolveIframeIndex(tabId, hop.parentId, hop.frameId);
    if (hop.index < 0) return [];
  }
  return chain;
}

async function gcaResolveFrameContext(tabId, frameId) {
  if (frameId === 0) return { chain: [], relayOk: true, topScrollIdx: -1, useRelay: false };
  const [chain, relay] = await Promise.all([
    gcaResolveFrameChain(tabId, frameId),
    gcaResolveViaRelay(tabId, frameId)
  ]);
  let useRelay = !chain.length;
  let topScrollIdx = chain.length ? chain[0].index : -1;

  if (relay && relay.hops.length) {
    topScrollIdx = relay.hops[0];
    if (chain.length !== relay.hops.length || chain.some((h, i) => h.index !== relay.hops[i])) {
      useRelay = true;
    }
  }
  return { chain, relayOk: Boolean(relay), topScrollIdx, useRelay };
}

async function gcaMeasureSlideInTop(tabId, frameId, ctx) {
  const slide = await gcaExec(tabId, frameId, ['rect']);
  if (!slide) return null;
  if (frameId === 0) {
    return { x: slide.x, y: slide.y, w: slide.w, h: slide.h, fallback: Boolean(slide.fallback) };
  }

  let ox = 0;
  let oy = 0;
  let resolved = false;

  const chain = ctx && ctx.chain ? ctx.chain : [];
  if (chain.length && !(ctx && ctx.useRelay)) {
    let valid = true;
    let firstBox = null;
    for (let k = chain.length - 1; k >= 0; k--) {
      const r = await gcaExec(tabId, chain[k].parentId, ['iframeRect', chain[k].index]);
      if (!r || r.w < 40 || r.h < 40) {
        valid = false;
        break;
      }
      if (k === 0) firstBox = r;
      ox += r.x;
      oy += r.y;
    }
    if (valid && firstBox) resolved = true;
  }

  if (!resolved) {
    const relay = await gcaResolveViaRelay(tabId, frameId);
    if (!relay) return null;
    ox = relay.ox;
    oy = relay.oy;
    if (ctx && relay.hops && relay.hops.length) {
      ctx.topScrollIdx = relay.hops[0];
      ctx.useRelay = true;
    }
  }

  return { x: slide.x + ox, y: slide.y + oy, w: slide.w, h: slide.h, fallback: Boolean(slide.fallback) };
}

function gcaBytesToBase64(buf) {
  const bytes = new Uint8Array(buf);
  const parts = [];
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    parts.push(String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK)));
  }
  return btoa(parts.join(''));
}

async function gcaCaptureCropped(windowId, rect, vp) {
  const wait = 720 - (Date.now() - GCA_DECK.lastCaptureAt);
  if (wait > 0) await gcaSleep(wait);
  const dataUrl = await gcaWithTimeout(
    new Promise((resolve, reject) => {
      chrome.tabs.captureVisibleTab(windowId, { format: 'png' }, (d) => {
        if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message));
        else if (!d) reject(new Error('captureVisibleTab 未返回图像'));
        else resolve(d);
      });
    }),
    6000,
    '截取标签页画面'
  );
  GCA_DECK.lastCaptureAt = Date.now();

  if (!GCA_DECK.swCropBroken) {
    let bmp = null;
    try {
      return await gcaWithTimeout(
        (async () => {
          const blob = await (await fetch(dataUrl)).blob();
          bmp = await createImageBitmap(blob);
          const scale = bmp.width / Math.max(1, vp.iw);
          const sx = Math.max(0, Math.round(rect.x * scale));
          const sy = Math.max(0, Math.round(rect.y * scale));
          const sw = Math.min(bmp.width - sx, Math.round(rect.w * scale));
          const sh = Math.min(bmp.height - sy, Math.round(rect.h * scale));
          if (sw < 50 || sh < 50) throw new Error('幻灯片区域不在可视范围内');
          const canvas = new OffscreenCanvas(sw, sh);
          canvas.getContext('2d').drawImage(bmp, sx, sy, sw, sh, 0, 0, sw, sh);
          const out = await canvas.convertToBlob({ type: 'image/png' });
          return { dataUrl: `data:image/png;base64,${gcaBytesToBase64(await out.arrayBuffer())}`, needsCrop: false };
        })(),
        3500,
        '裁剪截图'
      );
    } catch (err) {
      if (err && /不在可视范围内/.test(err.message)) throw err;
      console.warn('[GCA] SW crop failed, delegating crop to workbench:', err);
      GCA_DECK.swCropBroken = true;
    } finally {
      try { if (bmp) bmp.close(); } catch (_) {}
    }
  }

  return { dataUrl, needsCrop: true, rect, vp };
}

async function gcaStepPage(tabId, frameId, dir) {
  const before = await gcaExec(tabId, frameId, ['state']);
  const clickRes = await gcaExec(tabId, frameId, ['click', dir]);
  let triedKey = clickRes && clickRes.via === 'key';
  const t0 = Date.now();
  let after = before;
  while (Date.now() - t0 < 2500) {
    await gcaSleep(120);
    after = await gcaExec(tabId, frameId, ['state']);
    if (after && before && after.cur !== before.cur) break;
    if (!triedKey && Date.now() - t0 > 900) {
      triedKey = true;
      await gcaExec(tabId, frameId, ['key', dir]).catch(() => {});
    }
  }
  await gcaSleep(450);
  return { before, after, moved: Boolean(after && before && after.cur !== before.cur) };
}

async function gcaCaptureDeckSlides(tab, probe, opts = {}) {
  const tabId = tab.id;
  const frameId = probe.frameId;
  const onProgress = opts.onProgress || (() => {});
  await gcaFocusTabAndWindow(tab);
  await gcaSleep(450);

  const ctx = await gcaResolveFrameContext(tabId, frameId);
  if (frameId !== 0 && ctx.topScrollIdx < 0 && !ctx.relayOk) {
    throw new Error('无法确定预览框在页面中的位置，请滚动或刷新页面后重试');
  }
  const images = [];
  let stopReason = '';
  const total = probe.total;
  const origCur = probe.cur;

  let st = await gcaExec(tabId, frameId, ['state']);
  let guard = 0;
  while (st && st.cur > 1 && guard++ < total + 3) {
    const r = await gcaStepPage(tabId, frameId, 'prev');
    if (!r.moved) {
      stopReason = '无法自动回到第 1 页，已从当前页开始抓取';
      break;
    }
    st = r.after;
  }

  let cur = (st && st.cur) || 1;
  for (let loop = 0; loop < total + 2; loop++) {
    onProgress(images.length + 1, total);
    if (ctx.topScrollIdx >= 0) {
      await gcaExec(tabId, 0, ['scrollIntoView', ctx.topScrollIdx]);
      await gcaSleep(220);
    }
    let vp = await gcaExec(tabId, 0, ['viewportInfo']);
    let rect = await gcaMeasureSlideInTop(tabId, frameId, ctx);
    if (!rect) throw new Error('无法定位幻灯片区域');
    if (vp && (rect.y < 0 || rect.x < 0 || rect.y + rect.h > vp.ih + 1 || rect.x + rect.w > vp.iw + 1)) {
      await gcaExec(tabId, 0, [
        'scrollBy',
        {
          iframeIdx: ctx.topScrollIdx,
          dx: rect.x + rect.w / 2 - vp.iw / 2,
          dy: rect.y + rect.h / 2 - vp.ih / 2
        }
      ]);
      await gcaSleep(220);
      vp = await gcaExec(tabId, 0, ['viewportInfo']);
      rect = (await gcaMeasureSlideInTop(tabId, frameId, ctx)) || rect;
    }
    if (vp) {
      const left = Math.max(0, rect.x);
      const top = Math.max(0, rect.y);
      const right = Math.min(vp.iw, rect.x + rect.w);
      const bottom = Math.min(vp.ih, rect.y + rect.h);
      rect = { ...rect, x: left, y: top, w: Math.max(0, right - left), h: Math.max(0, bottom - top) };
    }
    const shot = await gcaCaptureCropped(tab.windowId, rect, vp);
    images.push({ name: `page_${String(images.length + 1).padStart(2, '0')}.png`, ...shot });
    if (cur >= total) break;
    const r = await gcaStepPage(tabId, frameId, 'next');
    if (!r.moved) {
      stopReason = `翻到第 ${cur + 1} 页失败，仅抓取了前 ${images.length} 页`;
      break;
    }
    cur = r.after.cur;
  }

  // Restore the page the user was looking at.
  try {
    let g2 = 0;
    while (cur !== origCur && g2++ < total + 3) {
      const r = await gcaStepPage(tabId, frameId, cur > origCur ? 'prev' : 'next');
      if (!r.moved) break;
      cur = r.after.cur;
    }
  } catch (_) {}

  return { images, total, stopReason };
}

async function gcaProbePreviewIframeInTab(tabId) {
  let res = [];
  try {
    res = await chrome.scripting.executeScript({
      target: { tabId, allFrames: true },
      func: gcaDeckFrameApi,
      args: ['previewProbe']
    });
  } catch (err) {
    console.warn('[GCA] preview iframe probe failed:', err);
    return null;
  }
  const cands = (res || []).filter((r) => r && r.frameId !== 0 && r.result && r.result.found);
  if (!cands.length) return null;

  let vp = null;
  try {
    vp = await gcaExec(tabId, 0, ['viewportInfo']);
  } catch (_) {}

  let best = null;
  let bestScore = -1;
  for (const h of cands) {
    try {
      const ctx = await gcaResolveFrameContext(tabId, h.frameId);
      if (ctx.topScrollIdx < 0) continue;
      const topBox = await gcaExec(tabId, 0, ['iframeRect', ctx.topScrollIdx]);
      if (!topBox || topBox.w < 280 || topBox.h < 180) continue;
      const ov = vp ? Math.max(0, Math.min(topBox.y + topBox.h, vp.ih) - Math.max(topBox.y, 0)) : topBox.h;
      const hostBonus = h.result.isPreviewHost ? 500000 : 0;
      const score = hostBonus + ov * Math.max(1, topBox.w);
      if (score >= bestScore) {
        bestScore = score;
        best = { frameId: h.frameId, ctx, ...h.result };
      }
    } catch (_) {}
  }
  return best;
}

async function gcaMeasureChainBoundsInTop(tabId, frameId, ctx, iw, ih) {
  let ox = 0;
  let oy = 0;
  let resolved = false;
  const chain = ctx && ctx.chain ? ctx.chain : [];
  let w = iw;
  let h = ih;
  if (chain.length && !(ctx && ctx.useRelay)) {
    let valid = true;
    for (let k = chain.length - 1; k >= 0; k--) {
      const r = await gcaExec(tabId, chain[k].parentId, ['iframeRect', chain[k].index]);
      if (!r || r.w < 40 || r.h < 40) {
        valid = false;
        break;
      }
      ox += r.x;
      oy += r.y;
      if (k === chain.length - 1) {
        w = Math.min(r.w, iw || r.w);
        h = Math.min(r.h, ih || r.h);
      }
    }
    if (valid) resolved = true;
  }
  if (!resolved) {
    const relay = await gcaResolveViaRelay(tabId, frameId);
    if (!relay) return null;
    ox = relay.ox;
    oy = relay.oy;
    if (ctx && relay.hops && relay.hops.length) {
      ctx.topScrollIdx = relay.hops[0];
      ctx.useRelay = true;
    }
  }
  return { x: ox, y: oy, w, h };
}

async function gcaCapturePreviewIframePages(tab, preview, opts = {}) {
  const MAX_SCROLL_PAGES = 15;
  const tabId = tab.id;
  const frameId = preview.frameId;
  const ctx = preview.ctx || (await gcaResolveFrameContext(tabId, frameId));
  const onProgress = opts.onProgress || (() => {});

  await gcaFocusTabAndWindow(tab);
  await gcaSleep(420);

  if (ctx.topScrollIdx >= 0) {
    await gcaExec(tabId, 0, ['scrollIntoView', ctx.topScrollIdx]);
    await gcaSleep(220);
  }

  let vp = await gcaExec(tabId, 0, ['viewportInfo']);
  let rect = await gcaMeasureChainBoundsInTop(tabId, frameId, ctx, preview.iw, preview.ih);
  if (!rect) throw new Error('无法定位预览 iframe 区域');

  if (vp && (rect.y < 0 || rect.x < 0 || rect.y + rect.h > vp.ih + 1 || rect.x + rect.w > vp.iw + 1)) {
    await gcaExec(tabId, 0, [
      'scrollBy',
      {
        iframeIdx: ctx.topScrollIdx,
        dx: rect.x + rect.w / 2 - vp.iw / 2,
        dy: rect.y + rect.h / 2 - vp.ih / 2
      }
    ]);
    await gcaSleep(220);
    vp = await gcaExec(tabId, 0, ['viewportInfo']);
    rect = (await gcaMeasureChainBoundsInTop(tabId, frameId, ctx, preview.iw, preview.ih)) || rect;
  }

  // Clamp rect within visible viewport so captureVisibleTab never fails on oversized embeds
  if (vp) {
    const left = Math.max(0, rect.x);
    const top = Math.max(0, rect.y);
    const right = Math.min(vp.iw, rect.x + rect.w);
    const bottom = Math.min(vp.ih, rect.y + rect.h);
    rect = { x: left, y: top, w: Math.max(0, right - left), h: Math.max(0, bottom - top) };
  }

  const images = [];
  let stopReason = '';
  const origScroll = (await gcaExec(tabId, frameId, ['scrollState'])) || { top: 0, sh: rect.h, ch: rect.h };

  try {
    let st = origScroll;
    if (st.top > 2) {
      st = (await gcaExec(tabId, frameId, ['setScroll', 0])) || st;
      await gcaSleep(220);
    }

    const stepPx = Math.max(120, Math.round(st.ch * 0.88));
    const maxScroll = Math.max(0, st.sh - st.ch);
    const minExtra = Math.max(72, Math.round(st.ch * 0.14));
    const estTotal =
      maxScroll > minExtra ? Math.min(MAX_SCROLL_PAGES, Math.max(2, Math.ceil(maxScroll / stepPx) + 1)) : 1;

    for (let pageIdx = 0; pageIdx < MAX_SCROLL_PAGES; pageIdx++) {
      onProgress(images.length + 1, estTotal);
      const shot = await gcaCaptureCropped(tab.windowId, rect, vp);
      images.push({ name: `page_${String(images.length + 1).padStart(2, '0')}.png`, ...shot });

      const curMax = Math.max(0, st.sh - st.ch);
      if (curMax <= minExtra || st.top >= curMax - 4) break;

      if (images.length >= MAX_SCROLL_PAGES) {
        stopReason = `内容较长，已按屏截取前 ${MAX_SCROLL_PAGES} 页`;
        break;
      }

      const nextTop = Math.min(curMax, st.top + Math.max(120, Math.round(st.ch * 0.88)));
      if (nextTop <= st.top + 4) break;

      const after = await gcaExec(tabId, frameId, ['setScroll', nextTop]);
      await gcaSleep(280);
      if (!after || after.top <= st.top + 4) break;
      st = after;
    }
  } finally {
    try {
      await gcaExec(tabId, frameId, ['setScroll', origScroll.top || 0]);
    } catch (_) {}
  }

  return { images, total: images.length, stopReason };
}
