// content.js - Mode 1: Gemini Web Canvas Overlay Annotator + Payload Injector
(function () {
  'use strict';

  if (window.__GCA_INITIALIZED__) return;
  window.__GCA_INITIALIZED__ = true;

  let active = false;
  let fullScreenMode = false;
  let surfaceRect = { left: 0, top: 0, width: window.innerWidth, height: window.innerHeight };
  let annotations = []; // { id, x, y, w, h, comment } in surface-relative px
  let nextId = 1;
  let dragging = null;
  let draftEl = null;

  let overlayRoot = null;
  let drawSurface = null;
  let toolbarEl = null;
  let popoverEl = null;
  let fabDock = null;

  // ---------------------------------------------------------------------------
  // Toast helper
  // ---------------------------------------------------------------------------
  let toastTimer = null;
  function showToast(msg, duration = 3600) {
    let el = document.getElementById('gca-toast');
    if (!el) {
      el = document.createElement('div');
      el.id = 'gca-toast';
      document.body.appendChild(el);
    }
    el.textContent = msg;
    el.style.display = 'block';
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      el.style.display = 'none';
    }, duration);
  }

  // ---------------------------------------------------------------------------
  // Free-draggable Radial Arc Orb Menu + optional Voyager usage pill sync
  // ---------------------------------------------------------------------------
  const ORB_SIZE = 44;
  const ORB_MARGIN = 10;
  const ORB_RADIUS = 60;
  const ORB_SPREAD_DEG = 48;

  let orbPos = null; // { left, top } currently rendered (clamped) in viewport px
  let orbAnchorPos = null; // { left, top } user's logical anchor in full viewport px
  let orbCloseTimer = null;
  let orbPinned = false;
  let orbDragging = false;
  let orbMoved = false;
  let orbDragStart = { px: 0, py: 0, left: 0, top: 0 };

  let pillSyncTimer = null;
  let pillIdleTimer = null;
  let coveredDisclaimer = null;
  let cachedDisclaimer = null;
  let lastPillPosKey = '';
  let lastDisclaimerScanAt = 0;
  let syncVoyagerPillEnabled = false;
  let layoutWatchersStarted = false;
  let composerObserver = null;
  let observedComposerEl = null;
  let syncingComposerLayout = false;
  let compactPrefs = {
    enabled: true,
    inlineRow: true,
    inputMinH: 20,
    inputMaxH: 160,
    attScalePct: 60
  };
  let imgHoverBox = null;
  let imgHoverTarget = null;

  function applyCompactComposerPrefs() {
    const root = document.documentElement;
    if (!root) return;
    if (compactPrefs.enabled) {
      // Scale outer pill padding (2px..10px) and bottom toolbar height (26px..38px) proportionally with inputMinH (12..68)
      const padY = Math.round(Math.max(2, Math.min(10, 2 + (compactPrefs.inputMinH - 12) * 0.14)));
      const barH = Math.round(Math.max(26, Math.min(38, 26 + (compactPrefs.inputMinH - 12) * 0.22)));
      const scaleVal = (Math.max(35, Math.min(100, compactPrefs.attScalePct)) / 100).toFixed(2);
      root.setAttribute('data-gca-compact', 'true');
      root.style.setProperty('--gca-input-min-h', `${compactPrefs.inputMinH}px`);
      root.style.setProperty('--gca-input-max-h', `${compactPrefs.inputMaxH}px`);
      root.style.setProperty('--gca-att-scale', scaleVal);
      root.style.setProperty('--gca-pad-y', `${padY}px`);
      root.style.setProperty('--gca-bar-h', `${barH}px`);
      tagComposerAttachments();
    } else {
      root.removeAttribute('data-gca-compact');
      root.style.removeProperty('--gca-input-min-h');
      root.style.removeProperty('--gca-input-max-h');
      root.style.removeProperty('--gca-att-scale');
      root.style.removeProperty('--gca-pad-y');
      root.style.removeProperty('--gca-bar-h');
      clearComposerAttachmentTags();
      hideComposerImgPreview();
    }

    if (compactPrefs.inlineRow) {
      root.setAttribute('data-gca-inline', 'true');
      tagInlineComposerLayout();
    } else {
      root.removeAttribute('data-gca-inline');
      clearInlineComposerTags();
    }
    ensureComposerObserver(findActiveComposer());
  }

  function isComposerUploadedImg(el) {
    if (!el || el.tagName !== 'IMG') return false;
    const src = el.getAttribute('src') || '';
    if (!src) return false;
    if (!(src.startsWith('blob:') || src.startsWith('data:') || src.includes('googleusercontent.com') || src.includes('gstatic.com'))) {
      return false;
    }
    return Boolean(el.closest('[data-chat-composer-dock] form, input-area-v2, uploader-file-preview, file-preview'));
  }

  function isPreviewablePhotoImg(imgEl) {
    if (!isComposerUploadedImg(imgEl)) return false;
    const src = imgEl.getAttribute('src') || '';
    // Skip tiny file-type icons (e.g. HTML <> icon, PDF icon, Drive mimetype icon) from HD photo zoom
    if (/icon|mimetype|drive-thirdparty|favicon|gstatic\.com\/images\/icons/i.test(src)) return false;
    const nw = imgEl.naturalWidth || 0;
    const nh = imgEl.naturalHeight || 0;
    if (nw > 0 && nh > 0 && nw <= 96 && nh <= 96) return false;
    return true;
  }

  function isElementVisibleForLayout(el) {
    if (!el || !el.isConnected) return false;
    const r = el.getBoundingClientRect();
    if (r.width < 12 || r.height < 12) return false;
    const cs = window.getComputedStyle(el);
    if (!cs || cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity) === 0) return false;
    return true;
  }

  function setAttrIfDiff(el, name, val) {
    if (el && el.getAttribute(name) !== val) {
      el.setAttribute(name, val);
    }
  }

  function removeAttrIfPresent(el, name) {
    if (el && el.hasAttribute(name)) {
      el.removeAttribute(name);
    }
  }

  function isComposerPopupOverlay(el) {
    if (!el || el.nodeType !== 1) return false;
    if (el.matches('[role="menu"], [role="listbox"], [role="dialog"], [role="tooltip"], [aria-live]')) return true;
    const cs = window.getComputedStyle(el);
    return Boolean(cs && (cs.position === 'fixed' || cs.position === 'absolute'));
  }

  function isExpandControlButton(btn) {
    if (!btn || btn.nodeType !== 1) return false;
    const label = [
      btn.getAttribute('aria-label') || '',
      btn.getAttribute('title') || '',
      btn.getAttribute('data-tooltip') || '',
      btn.getAttribute('data-test-id') || ''
    ]
      .join(' ')
      .trim();
    return Boolean(label && /(?:展开输入框|收起输入框|放大输入框|缩小输入框|展开|收起|全屏|最大化|expand|maximize|fullscreen|collapse|resize)/i.test(label));
  }

  function isModelPickerText(text) {
    const norm = String(text || '').replace(/\s+/g, ' ').trim();
    if (!norm || norm.length > 36) return false;
    if (/^(?:neon|pro|flash|thinking|fast|ultra|reasoning|deep\s*think|gemini(?:\s*\d+(?:\.\d+)?)?|思考|快速|极速|进阶|高阶|模型)(?:[\s(\-·\u4e00-\u9fff0-9]|$)/i.test(norm)) {
      return true;
    }
    return /^(?:2\.5|3\.0|3\.1)\s*(?:pro|flash|thinking|neon)?$/i.test(norm);
  }

  /** Classify a control element as belonging to left ('+'), right ('Model/Mic/Send'), 'both', or null. */
  function getControlSideHint(el) {
    if (!el || el.nodeType !== 1) return null;
    const btns = el.matches('button, [role="button"]') ? [el] : Array.from(el.querySelectorAll('button, [role="button"]'));
    let hasLeft = false;
    let hasRight = false;
    for (const b of btns) {
      const label = [
        b.getAttribute('aria-label') || '',
        b.getAttribute('title') || '',
        b.getAttribute('data-tooltip') || '',
        b.getAttribute('data-test-id') || ''
      ]
        .join(' ')
        .trim();
      const text = (b.innerText || b.textContent || '').replace(/\s+/g, ' ').trim();
      const looksLikeRight =
        b.matches('button[type="submit"]') ||
        /(?:切换模型|选择模型|模型|switch model|select model|choose model|model picker|bard-mode|麦克风|microphone|语音输入|voice|gemini live|发送消息|发送|send message|^send$|停止生成|停止回答|stop response)/i.test(
          label
        ) ||
        isModelPickerText(text);
      if (looksLikeRight) {
        hasRight = true;
        continue;
      }
      const looksLikeLeft =
        /(?:添加文件|上传文件|打开上传|上传|添加内容|添加|附加|插入|add files?|upload files?|upload|\badd\b|attach|insert|工具|tools|更多选项|more options|plus)/i.test(
          label
        ) || /^(?:\+|工具|tools|canvas|deep\s*research)(?:[\s(]|$)/i.test(text);
      if (looksLikeLeft) {
        hasLeft = true;
      }
    }
    if (hasLeft && hasRight) return 'both';
    if (hasLeft) return 'left';
    if (hasRight) return 'right';
    const existing = el.getAttribute('data-gca-role');
    return existing === 'left' || existing === 'right' ? existing : null;
  }

  /** Fixed ordering rank inside rightItems: Model Picker (1) < Other (2) < Mic (3) < Send/Stop (4). */
  function getRightControlRank(el) {
    if (!el || el.nodeType !== 1) return 2;
    const btns = el.matches('button, [role="button"]') ? [el] : Array.from(el.querySelectorAll('button, [role="button"]'));
    let rank = 2;
    for (const b of btns) {
      const label = [
        b.getAttribute('aria-label') || '',
        b.getAttribute('title') || '',
        b.getAttribute('data-tooltip') || '',
        b.getAttribute('data-test-id') || ''
      ]
        .join(' ')
        .trim();
      const text = (b.innerText || b.textContent || '').replace(/\s+/g, ' ').trim();
      if (/(?:切换模型|选择模型|模型|switch model|select model|choose model|model picker|bard-mode)/i.test(label) || isModelPickerText(text)) {
        return 1;
      }
      if (b.matches('button[type="submit"]') || /(?:发送消息|发送|send message|^send$|停止生成|停止回答|stop response)/i.test(label)) {
        rank = Math.max(rank, 4);
      } else if (/(?:麦克风|microphone|语音输入|voice|gemini live)/i.test(label)) {
        rank = Math.max(rank, 3);
      }
    }
    return rank;
  }

  /** Strict check for main composer toolbar buttons (never matches thumbnail hover × / edit / preview buttons). */
  function isMainToolbarButton(btn) {
    if (!btn || btn.nodeType !== 1) return false;
    if (btn.closest('[data-gca-att="strip"], .gca-att-strip')) return false;
    if (btn.matches('button[type="submit"]')) return true;
    const side = getControlSideHint(btn);
    return side === 'left' || side === 'right';
  }

  // Strictly identify Gemini native composer UI controls (Model picker Neon/Pro/Flash, Mic, Send, +, Tools)
  // so they are NEVER misclassified as an attachment strip!
  function isComposerControlButton(btn) {
    if (!btn || btn.nodeType !== 1) return false;
    if (btn.matches('button[type="submit"], [aria-haspopup="menu"], [aria-haspopup="listbox"], [aria-haspopup="true"], [aria-expanded], [aria-controls], [role="combobox"]')) {
      return true;
    }
    const label = [
      btn.getAttribute('aria-label') || '',
      btn.getAttribute('title') || '',
      btn.getAttribute('data-tooltip') || '',
      btn.getAttribute('data-test-id') || ''
    ]
      .join(' ')
      .trim();
    const looksLikeFileName = /\.[a-z0-9]{2,5}\b/i.test(label);
    if (
      label &&
      !looksLikeFileName &&
      /(?:模型|model|bard-mode|麦克风|microphone|语音|voice|发送|send|停止|stop|上传|添加|插入|add|upload|attach|insert|工具|tools|更多选项|more options|展开|收起|全屏|expand|collapse)/i.test(
        label
      )
    ) {
      return true;
    }
    const text = (btn.innerText || btn.textContent || '').replace(/\s+/g, ' ').trim();
    if (text && text.length <= 36 && (isModelPickerText(text) || /^(?:\+|工具|tools|canvas|deep\s*research)(?:[\s(]|$)/i.test(text))) {
      return true;
    }
    return false;
  }

  function containsComposerControl(el, editor, actionBtns) {
    if (!el || el.nodeType !== 1) return true;
    if (editor && (el === editor || el.contains(editor))) return true;
    const role = el.getAttribute('data-gca-role');
    if (role === 'left' || role === 'editor' || role === 'right' || role === 'bar') return true;
    if (
      el.querySelector(
        '[contenteditable="true"], textarea, input[type="text"], input[type="search"], [data-gca-role="left"], [data-gca-role="editor"], [data-gca-role="right"]'
      )
    ) {
      return true;
    }
    if (Array.isArray(actionBtns)) {
      for (const b of actionBtns) {
        if (b && (el === b || el.contains(b))) return true;
      }
    }
    const btns = el.matches('button, [role="button"]') ? [el] : Array.from(el.querySelectorAll('button, [role="button"]'));
    for (const b of btns) {
      if (isMainToolbarButton(b)) return true;
    }
    return false;
  }

  function isValidAttachmentStripCandidate(el, editor, editorRect, actionBtns) {
    if (!el || el.nodeType !== 1) return false;
    if (el.tagName === 'INPUT' || el.tagName === 'STYLE' || el.tagName === 'SCRIPT') return false;
    if (containsComposerControl(el, editor, actionBtns)) return false;

    const r = el.getBoundingClientRect();
    if (r.height < 14 || r.width < 20) return false;
    const hasContent = (el.innerText || el.textContent || '').trim().length > 0 || Boolean(el.querySelector('img, svg'));
    if (!hasContent) return false;

    // Explicit Angular attachment container tags are always valid once control-checked
    if (el.matches('uploader-file-preview-container, file-preview-container, .file-preview-container, .attachments-container')) {
      return true;
    }

    // Never tag floating menus/popups (e.g. @-mention autocomplete) as attachment strips
    if (isComposerPopupOverlay(el)) return false;

    // Geometry gate: a real attachment strip ALWAYS sits strictly ABOVE the text editor
    // (Model selector Neon, Mic, Send, +, Tools always sit BESIDE or BELOW the editor!)
    if (editorRect && editorRect.height >= 12) {
      const centerY = r.top + r.height * 0.5;
      if (r.bottom > editorRect.top + 14 || centerY >= editorRect.top + 2) {
        return false;
      }
    }
    return true;
  }

  function findActiveComposer() {
    return document.querySelector('[data-chat-composer-dock] form') || document.querySelector('input-area-v2');
  }

  // Shared structural parser for Gemini composer (works identically on React Neon & Angular UI)
  function findComposerParts() {
    const composer = findActiveComposer();
    if (!composer) return null;
    const editor = composer.querySelector(
      '[data-test-id="prompt-input"][data-lexical-editor="true"], .ql-editor[contenteditable="true"], [role="textbox"][contenteditable="true"]'
    );
    if (!editor) return null;

    // Identify visible bottom/side main action buttons (exclude attachment strip buttons, buttons inside editor, and buttons strictly above editor!)
    const editorRect = editor.getBoundingClientRect();
    const allBtns = Array.from(composer.querySelectorAll('button, [role="button"]')).filter((b) => {
      if (b === editor || editor.contains(b)) return false;
      if (b.closest('[data-gca-att="strip"], .gca-att-strip, [role="menu"], [role="listbox"], [role="dialog"], [role="tooltip"]')) return false;
      if (!isElementVisibleForLayout(b) || isComposerPopupOverlay(b)) return false;
      const r = b.getBoundingClientRect();
      if (r.width < 16 || r.height < 16) return false;
      const inRole = Boolean(b.closest('[data-gca-role="left"], [data-gca-role="right"]'));
      if (!inRole && editorRect.height >= 12 && r.bottom <= editorRect.top + 4) return false;
      return true;
    });
    if (allBtns.length < 2) {
      return {
        composer,
        editor,
        editorRect,
        host: null,
        children: [],
        editorChild: null,
        leftChild: null,
        rightChild: null,
        leftMostBtn: null,
        rightMostBtn: null,
        actionBtns: allBtns
      };
    }

    // Pick left-most '+' button and right-most send/mic button across ALL composer toolbar buttons
    // Never filter out vertically higher '+' buttons or pick a 'right' control (e.g. Neon model button!) as leftMostBtn!
    const anchorBtns = allBtns.filter((b) => !isExpandControlButton(b));
    const anchorPool = anchorBtns.length >= 2 ? anchorBtns : allBtns;
    const pool = anchorPool.map((b) => ({ b, r: b.getBoundingClientRect(), side: getControlSideHint(b) }));
    const explicitLeft = pool.filter((item) => item.side === 'left');
    const nonRightLeft = pool.filter((item) => item.side !== 'right' && item.side !== 'both');
    const leftPool = explicitLeft.length > 0 ? explicitLeft : nonRightLeft;
    const explicitRight = pool.filter((item) => item.side === 'right');
    const nonLeftRight = pool.filter((item) => item.side !== 'left' && item.side !== 'both');
    const rightPool = explicitRight.length > 0 ? explicitRight : nonLeftRight;

    const emptyParts = {
      composer,
      editor,
      editorRect,
      host: null,
      children: [],
      editorChild: null,
      leftChild: null,
      rightChild: null,
      leftMostBtn: null,
      rightMostBtn: null,
      actionBtns: pool.map((item) => item.b)
    };
    if (leftPool.length === 0 || rightPool.length === 0) {
      return emptyParts;
    }

    const leftSorted = leftPool.slice().sort((a, c) => a.r.left - c.r.left);
    const rightSorted = rightPool.slice().sort((a, c) => a.r.left - c.r.left);
    const leftMostBtn = leftSorted[0].b;
    const rightMostBtn = rightSorted[rightSorted.length - 1].b;
    const actionBtns = pool.map((item) => item.b);
    if (leftMostBtn === rightMostBtn) {
      return {
        ...emptyParts,
        leftMostBtn,
        rightMostBtn
      };
    }

    const mustContain = [
      leftMostBtn,
      rightMostBtn,
      ...pool.filter((it) => it.side === 'left' || it.side === 'right').map((it) => it.b)
    ];
    let host = editor.parentElement;
    while (host && host !== document.body) {
      if (mustContain.every((btn) => host.contains(btn))) break;
      if (host === composer) break;
      host = host.parentElement;
    }
    if (!host || !host.contains(leftMostBtn) || !host.contains(rightMostBtn)) {
      return {
        ...emptyParts,
        leftMostBtn,
        rightMostBtn
      };
    }

    const children = Array.from(host.children).filter((ch) => ch.tagName !== 'STYLE' && ch.tagName !== 'SCRIPT');
    const editorChild = children.find((ch) => ch === editor || ch.contains(editor)) || null;
    const leftChild = children.find((ch) => ch === leftMostBtn || ch.contains(leftMostBtn)) || null;
    const rightChild = children.find((ch) => ch === rightMostBtn || ch.contains(rightMostBtn)) || null;
    return { composer, editor, editorRect, host, children, editorChild, leftChild, rightChild, leftMostBtn, rightMostBtn, actionBtns };
  }

  function collectAttachmentStrip(stripRoot, editor, editorRect, actionBtns, desiredStrips, desiredImgs) {
    if (!isValidAttachmentStripCandidate(stripRoot, editor, editorRect, actionBtns)) return;
    // Skip if an ancestor is already collected as a strip
    let p = stripRoot.parentElement;
    while (p && p !== document.body) {
      if (desiredStrips.has(p)) return;
      p = p.parentElement;
    }
    // Prefer outermost valid container (drop any already-collected descendants)
    for (const prev of Array.from(desiredStrips)) {
      if (stripRoot.contains(prev)) desiredStrips.delete(prev);
    }
    desiredStrips.add(stripRoot);

    stripRoot.querySelectorAll('img').forEach((im) => {
      if (isPreviewablePhotoImg(im)) {
        desiredImgs.add(im);
      }
    });
  }

  // Diff-based, React-proof tagging for ALL attachment strips (images + PDF/DOCX/PPTX/HTML)
  function tagComposerAttachments() {
    if (!compactPrefs.enabled) return;
    const parts = findComposerParts();
    if (!parts) return;
    const { composer, editor, editorRect, host, children, editorChild, leftChild, rightChild, actionBtns } = parts;

    const desiredStrips = new Set();
    const desiredImgs = new Set();

    // 1. Structural detection inside host (strictly above editor, zero toolbar controls!)
    if (host && children) {
      for (const ch of children) {
        if (ch === editorChild || ch === leftChild || ch === rightChild) continue;
        if (isValidAttachmentStripCandidate(ch, editor, editorRect, actionBtns)) {
          collectAttachmentStrip(ch, editor, editorRect, actionBtns, desiredStrips, desiredImgs);
        }
      }

      // 1b. Also check siblings strictly above host up to composer in case React places the attachment strip outside host
      let walk = host;
      while (walk && walk !== composer && walk.parentElement && walk.parentElement !== document.body) {
        const parent = walk.parentElement;
        for (const sib of Array.from(parent.children)) {
          if (sib === walk) continue;
          if (isValidAttachmentStripCandidate(sib, editor, editorRect, actionBtns)) {
            collectAttachmentStrip(sib, editor, editorRect, actionBtns, desiredStrips, desiredImgs);
          }
        }
        walk = parent;
      }
    }

    // 2. Also handle Angular explicit containers directly inside composer
    const explicitStrips = composer.querySelectorAll('uploader-file-preview-container, file-preview-container, .file-preview-container, .attachments-container');
    explicitStrips.forEach((st) => collectAttachmentStrip(st, editor, editorRect, actionBtns, desiredStrips, desiredImgs));

    // 3. Fallback by uploaded <img> strictly above editor if attachment strip sits outside host
    const imgs = Array.from(composer.querySelectorAll('img')).filter((im) => isComposerUploadedImg(im));
    for (const img of imgs) {
      let alreadyCovered = false;
      for (const st of desiredStrips) {
        if (st.contains(img)) {
          alreadyCovered = true;
          break;
        }
      }
      if (alreadyCovered) continue;
      let cur = img.parentElement;
      let top = null;
      while (cur && cur !== composer && cur !== document.body) {
        if (containsComposerControl(cur, editor, actionBtns)) break;
        top = cur;
        cur = cur.parentElement;
      }
      if (top) collectAttachmentStrip(top, editor, editorRect, actionBtns, desiredStrips, desiredImgs);
    }

    // Apply diff cleanly (0 DOM writes if nothing changed)
    document.querySelectorAll('[data-gca-att]').forEach((el) => {
      const want = desiredStrips.has(el) ? 'strip' : desiredImgs.has(el) ? 'img' : null;
      if (!want) {
        removeAttrIfPresent(el, 'data-gca-att');
      } else {
        setAttrIfDiff(el, 'data-gca-att', want);
      }
    });
    for (const st of desiredStrips) setAttrIfDiff(st, 'data-gca-att', 'strip');
    for (const im of desiredImgs) setAttrIfDiff(im, 'data-gca-att', 'img');
  }

  function clearComposerAttachmentTags() {
    document.querySelectorAll('[data-gca-att], .gca-att-strip, .gca-att-card, .gca-att-file-card, .gca-att-img').forEach((el) => {
      removeAttrIfPresent(el, 'data-gca-att');
      el.classList.remove('gca-att-strip', 'gca-att-card', 'gca-att-file-card', 'gca-att-img');
    });
  }

  function clearInlineComposerTags() {
    document.querySelectorAll('[data-gca-role], [data-gca-cols], [data-gca-col]').forEach((el) => {
      removeAttrIfPresent(el, 'data-gca-role');
      removeAttrIfPresent(el, 'data-gca-cols');
      removeAttrIfPresent(el, 'data-gca-col');
      el.style.removeProperty('--gca-inline-cols');
      el.style.removeProperty('--gca-grid-col');
    });
  }

  // Diff-only, React-proof inline composer tagging: keeps [+ button] [Editor] [Neon / Mic / Send]
  // locked on ONE horizontal row with ZERO reflow and ZERO className overwrite susceptibility!
  function tagInlineComposerLayout() {
    if (!compactPrefs.inlineRow) return;
    const parts = findComposerParts();
    if (!parts || !parts.host || !parts.editorChild || !parts.leftChild || !parts.rightChild) return;
    const { editor, editorRect, host, children, editorChild, leftChild, rightChild, leftMostBtn, rightMostBtn, actionBtns } = parts;

    const desired = new Map();

    const buildPlan = (leftItems, rightItems, barEl, spacerEls) => {
      const cols = [];
      let colIdx = 1;
      for (const el of leftItems) {
        desired.set(el, { role: 'left', col: String(colIdx++) });
        cols.push('max-content');
      }
      desired.set(editorChild, { role: 'editor', col: String(colIdx++) });
      cols.push('minmax(0, 1fr)');
      for (const el of rightItems) {
        desired.set(el, { role: 'right', col: String(colIdx++) });
        cols.push('max-content');
      }
      if (barEl) desired.set(barEl, { role: 'bar' });
      for (const sp of spacerEls) desired.set(sp, { role: 'spacer' });

      const lCount = leftItems.length;
      const rCount = rightItems.length;
      const standardCols = lCount >= 1 && lCount <= 3 && rCount >= 1 && rCount <= 3 && colIdx - 1 <= 8;
      desired.set(host, {
        role: 'host',
        cols: standardCols ? `${lCount}-${rCount}` : 'custom',
        customCols: standardCols ? null : cols.join(' ')
      });
    };

    const hostAlreadyGrid = host.getAttribute('data-gca-role') === 'host';
    if (leftChild !== rightChild && getControlSideHint(leftChild) === 'right') {
      return;
    }
    const sortItems = (items, side) => {
      if (items.length <= 1) return items;
      if (side === 'right') {
        return items.sort((a, b) => {
          const rankDiff = getRightControlRank(a) - getRightControlRank(b);
          if (rankDiff !== 0) return rankDiff;
          if (hostAlreadyGrid) {
            return a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1;
          }
          return a.getBoundingClientRect().left - b.getBoundingClientRect().left;
        });
      }
      const hasUntagged = hostAlreadyGrid && items.some((el) => !el.hasAttribute('data-gca-role'));
      if (hasUntagged || (side === 'left' && hostAlreadyGrid)) {
        return items.sort((a, b) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));
      }
      return items.sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left);
    };

    if (leftChild !== editorChild && rightChild !== editorChild && leftChild !== rightChild) {
      // Structure 1: editor, left(+), and right(Neon/mic/send — possibly split across 2+ siblings!) are direct siblings of host
      const editorCenterX = editorChild.getBoundingClientRect().left + editorChild.getBoundingClientRect().width * 0.5;
      const editorDomIdx = children.indexOf(editorChild);
      const leftItems = [leftChild];
      const rightItems = [];
      for (let i = 0; i < children.length; i++) {
        const ch = children[i];
        if (ch === editorChild || ch === leftChild || ch === rightChild) continue;
        if (ch.getAttribute('data-gca-att') === 'strip' || ch.querySelector('[data-gca-att="strip"]')) continue;
        if (ch.tagName === 'INPUT' || isComposerPopupOverlay(ch)) continue;
        if (isValidAttachmentStripCandidate(ch, editor, editorRect, actionBtns)) continue;
        const hasAction = actionBtns.some((b) => ch === b || ch.contains(b)) || containsComposerControl(ch, editor, actionBtns);
        if (!hasAction || !isElementVisibleForLayout(ch)) continue;
        const sideHint = getControlSideHint(ch);
        if (sideHint === 'left') {
          leftItems.push(ch);
        } else if (sideHint === 'right') {
          rightItems.push(ch);
        } else if (hostAlreadyGrid || sideHint === 'both') {
          // Never trust Grid auto-placed rect.left when host is already a grid; rely on DOM order instead!
          if (i < editorDomIdx) {
            leftItems.push(ch);
          } else {
            rightItems.push(ch);
          }
        } else {
          const cr = ch.getBoundingClientRect();
          if (cr.left + cr.width * 0.5 < editorCenterX) {
            leftItems.push(ch);
          } else {
            rightItems.push(ch);
          }
        }
      }
      rightItems.push(rightChild);
      sortItems(leftItems, 'left');
      sortItems(rightItems, 'right');
      buildPlan(leftItems, rightItems, null, []);
    } else if (leftChild === rightChild && leftChild !== editorChild) {
      // Structure 2: bottom toolbar bar wraps [left(+), optional mid controls, right(Neon/mic/send)] -> unwrap via display:contents!
      const bar = leftChild;
      const barChildren = Array.from(bar.children).filter((ch) => ch.tagName !== 'STYLE' && ch.tagName !== 'SCRIPT');
      const barLeft = barChildren.find((ch) => ch === leftMostBtn || ch.contains(leftMostBtn));
      const barRight = barChildren.find((ch) => ch === rightMostBtn || ch.contains(rightMostBtn));
      if (!barLeft || !barRight || barLeft === barRight) return;

      const splitX = (barLeft.getBoundingClientRect().right + barRight.getBoundingClientRect().left) * 0.5;
      const barLeftDomIdx = barChildren.indexOf(barLeft);
      const barRightDomIdx = barChildren.indexOf(barRight);
      let firstSpacerIdx = -1;
      const leftItems = [barLeft];
      const rightItems = [];
      const spacerEls = [];
      for (let i = 0; i < barChildren.length; i++) {
        if (barChildren[i].querySelectorAll('button, [role="button"]').length === 0) {
          if (firstSpacerIdx === -1 && i > barLeftDomIdx && i < barRightDomIdx) firstSpacerIdx = i;
        }
      }
      for (let i = 0; i < barChildren.length; i++) {
        const ch = barChildren[i];
        if (ch === barLeft || ch === barRight) continue;
        const hasBtn = ch.querySelectorAll('button, [role="button"]').length > 0;
        if (!hasBtn) {
          spacerEls.push(ch);
        } else if (isElementVisibleForLayout(ch)) {
          const sideHint = getControlSideHint(ch);
          if (sideHint === 'left') {
            leftItems.push(ch);
          } else if (sideHint === 'right') {
            rightItems.push(ch);
          } else if (hostAlreadyGrid || sideHint === 'both') {
            if (firstSpacerIdx !== -1 ? i < firstSpacerIdx : i <= barLeftDomIdx + 1 && i < barRightDomIdx) {
              leftItems.push(ch);
            } else {
              rightItems.push(ch);
            }
          } else {
            const cr = ch.getBoundingClientRect();
            const crMid = cr.left + cr.width * 0.5;
            if (cr.width > 0 ? crMid < splitX : i < barRightDomIdx) {
              leftItems.push(ch);
            } else {
              rightItems.push(ch);
            }
          }
        }
      }
      rightItems.push(barRight);
      sortItems(leftItems, 'left');
      sortItems(rightItems, 'right');
      buildPlan(leftItems, rightItems, bar, spacerEls);
    } else {
      return;
    }

    // Apply minimal attribute diff ONLY (never clear & rebuild existing matching layout!)
    document.querySelectorAll('[data-gca-role]').forEach((el) => {
      if (!desired.has(el)) {
        removeAttrIfPresent(el, 'data-gca-role');
        removeAttrIfPresent(el, 'data-gca-cols');
        removeAttrIfPresent(el, 'data-gca-col');
        el.style.removeProperty('--gca-inline-cols');
        el.style.removeProperty('--gca-grid-col');
      }
    });

    desired.forEach((spec, el) => {
      setAttrIfDiff(el, 'data-gca-role', spec.role);
      if (spec.cols) {
        setAttrIfDiff(el, 'data-gca-cols', spec.cols);
      } else {
        removeAttrIfPresent(el, 'data-gca-cols');
      }
      if (spec.col) {
        setAttrIfDiff(el, 'data-gca-col', spec.col);
        if (Number(spec.col) > 8) {
          el.style.setProperty('--gca-grid-col', spec.col);
        } else {
          el.style.removeProperty('--gca-grid-col');
        }
      } else {
        removeAttrIfPresent(el, 'data-gca-col');
        el.style.removeProperty('--gca-grid-col');
      }
      if (spec.customCols) {
        el.style.setProperty('--gca-inline-cols', spec.customCols);
      } else if (spec.role === 'host') {
        el.style.removeProperty('--gca-inline-cols');
      }
    });
  }

  /** Sync attachments and inline grid atomically without triggering reentrant observer loops. */
  function syncComposerLayoutNow() {
    if (syncingComposerLayout) return;
    syncingComposerLayout = true;
    try {
      const composer = findActiveComposer();
      if (composer) ensureComposerObserver(composer);
      if (compactPrefs.enabled) tagComposerAttachments();
      if (compactPrefs.inlineRow) tagInlineComposerLayout();
    } finally {
      syncingComposerLayout = false;
    }
  }

  /** Observe only structural DOM swaps inside active composer so React layout switches sync pre-paint. */
  function ensureComposerObserver(composer) {
    if (!composer || (!compactPrefs.enabled && !compactPrefs.inlineRow)) {
      if (composerObserver) {
        composerObserver.disconnect();
        observedComposerEl = null;
      }
      return;
    }
    if (observedComposerEl === composer && composerObserver) return;
    if (composerObserver) {
      composerObserver.disconnect();
    } else {
      const nodesContainImg = (nodes) =>
        Array.from(nodes || []).some((n) => n && n.nodeType === 1 && (n.tagName === 'IMG' || Boolean(n.querySelector && n.querySelector('img'))));

      composerObserver = new MutationObserver((mutations) => {
        if (syncingComposerLayout || (!compactPrefs.enabled && !compactPrefs.inlineRow)) return;
        let touchesLayout = false;
        for (const m of mutations) {
          const t = m.target;
          if (t && t.closest) {
            if (t.closest('[contenteditable="true"], [data-test-id="prompt-input"], textarea, input')) {
              continue;
            }
            if (t.closest('[role="menu"], [role="listbox"], [role="dialog"], [role="tooltip"], [aria-live]')) {
              continue;
            }
            const stripRoot = t.closest('[data-gca-att="strip"], .gca-att-strip');
            if (stripRoot) {
              if (t === stripRoot || nodesContainImg(m.addedNodes) || nodesContainImg(m.removedNodes)) {
                touchesLayout = true;
                break;
              }
              continue;
            }
          }
          touchesLayout = true;
          break;
        }
        if (touchesLayout) {
          syncComposerLayoutNow();
        }
      });
    }
    observedComposerEl = composer;
    composerObserver.observe(composer, { childList: true, subtree: true });
  }

  function positionComposerImgPreview(imgEl) {
    if (!imgHoverBox || !imgEl || !imgHoverBox.classList.contains('gca-show')) return;
    const r = imgEl.getBoundingClientRect();
    const boxW = Math.min(452, imgHoverBox.offsetWidth || 320);
    const boxH = Math.min(312, imgHoverBox.offsetHeight || 220);
    const left = Math.round(Math.max(10, Math.min(window.innerWidth - boxW - 10, r.left)));
    const top = Math.round(Math.max(10, r.top - boxH - 12));
    imgHoverBox.style.left = `${left}px`;
    imgHoverBox.style.top = `${top}px`;
  }

  function showComposerImgPreview(imgEl) {
    if (!compactPrefs.enabled || !isPreviewablePhotoImg(imgEl)) return;
    if (!imgHoverBox) {
      imgHoverBox = document.createElement('div');
      imgHoverBox.id = 'gca-img-hover-preview';
      imgHoverBox.innerHTML = '<img alt="preview" />';
      imgHoverBox.querySelector('img').addEventListener('load', () => {
        if (imgHoverTarget) positionComposerImgPreview(imgHoverTarget);
      });
      document.body.appendChild(imgHoverBox);
    }
    const previewImg = imgHoverBox.querySelector('img');
    if (previewImg.src !== imgEl.src) previewImg.src = imgEl.src;
    imgHoverTarget = imgEl;
    imgHoverBox.classList.add('gca-show');
    positionComposerImgPreview(imgEl);
  }

  function hideComposerImgPreview() {
    imgHoverTarget = null;
    if (imgHoverBox) imgHoverBox.classList.remove('gca-show');
  }

  function getEffectiveViewportWidth() {
    const html = document.documentElement;
    if (
      html &&
      html.getAttribute('data-gca-sidebar-open') === 'true' &&
      html.getAttribute('data-gca-sidebar-mode') === 'push'
    ) {
      return Math.max(320, window.innerWidth - 390);
    }
    return window.innerWidth;
  }

  function getDefaultOrbPos() {
    return {
      left: Math.max(ORB_MARGIN, window.innerWidth - ORB_SIZE - 20),
      top: Math.max(ORB_MARGIN, Math.round(window.innerHeight * 0.68))
    };
  }

  function clampFullViewportOrbPos(left, top) {
    const maxL = Math.max(ORB_MARGIN, window.innerWidth - ORB_SIZE - ORB_MARGIN);
    const maxT = Math.max(ORB_MARGIN, window.innerHeight - ORB_SIZE - ORB_MARGIN);
    return {
      left: Math.round(Math.max(ORB_MARGIN, Math.min(maxL, left))),
      top: Math.round(Math.max(ORB_MARGIN, Math.min(maxT, top)))
    };
  }

  function clampOrbPos(left, top) {
    const maxL = Math.max(ORB_MARGIN, getEffectiveViewportWidth() - ORB_SIZE - ORB_MARGIN);
    const maxT = Math.max(ORB_MARGIN, window.innerHeight - ORB_SIZE - ORB_MARGIN);
    return {
      left: Math.round(Math.max(ORB_MARGIN, Math.min(maxL, left))),
      top: Math.round(Math.max(ORB_MARGIN, Math.min(maxT, top)))
    };
  }

  function computeArcCenterDeg(left, top) {
    const cx = left + ORB_SIZE / 2;
    const cy = top + ORB_SIZE / 2;
    const vw = getEffectiveViewportWidth();
    const vh = window.innerHeight;
    const need = ORB_RADIUS + 26;

    const nearRight = (vw - cx) < need;
    const nearLeft = cx < need;
    const nearTop = cy < need;
    const nearBottom = (vh - cy) < need;

    if (nearRight && nearTop) return 140;     // lower-left arc
    if (nearRight && nearBottom) return 220;  // upper-left arc
    if (nearRight) return 210;                // left / upper-left arc (matches reference)
    if (nearLeft && nearTop) return 40;       // lower-right arc
    if (nearLeft && nearBottom) return -40;   // upper-right arc
    if (nearLeft) return -30;                 // right / upper-right arc
    if (nearTop) return 90;                   // downward fan
    if (nearBottom) return -90;               // upward fan
    return cx >= vw * 0.5 ? 210 : -30;
  }

  function updateRadialGeometry(left, top) {
    if (!fabDock) return;
    const cx = left + ORB_SIZE / 2;
    const vw = getEffectiveViewportWidth();
    fabDock.setAttribute('data-side', cx >= vw * 0.65 ? 'right' : (cx <= vw * 0.35 ? 'left' : 'center'));
    const centerDeg = computeArcCenterDeg(left, top);
    const angles = [centerDeg - ORB_SPREAD_DEG, centerDeg, centerDeg + ORB_SPREAD_DEG];
    const btns = fabDock.querySelectorAll('button.gca-fab-btn');
    btns.forEach((btn, idx) => {
      const rad = (angles[idx] * Math.PI) / 180;
      const tx = Math.round(Math.cos(rad) * ORB_RADIUS);
      const ty = Math.round(Math.sin(rad) * ORB_RADIUS);
      btn.style.setProperty('--gca-tx', `${tx}px`);
      btn.style.setProperty('--gca-ty', `${ty}px`);
    });

    const arcPath = fabDock.querySelector('#gca-orb-arc-path');
    if (arcPath) {
      const startDeg = centerDeg - 74;
      const endDeg = centerDeg + 74;
      const r = ORB_RADIUS;
      const c = 88;
      const rad1 = (startDeg * Math.PI) / 180;
      const rad2 = (endDeg * Math.PI) / 180;
      const x1 = (c + Math.cos(rad1) * r).toFixed(2);
      const y1 = (c + Math.sin(rad1) * r).toFixed(2);
      const x2 = (c + Math.cos(rad2) * r).toFixed(2);
      const y2 = (c + Math.sin(rad2) * r).toFixed(2);
      arcPath.setAttribute('d', `M ${x1} ${y1} A ${r} ${r} 0 0 1 ${x2} ${y2}`);

      const grad = fabDock.querySelector('#gca-arc-grad');
      if (grad) {
        grad.setAttribute('x1', x1);
        grad.setAttribute('y1', y1);
        grad.setAttribute('x2', x2);
        grad.setAttribute('y2', y2);
      }
    }
  }

  function applyOrbPos(left, top, opts = {}) {
    if (!fabDock) return;
    const updateAnchor = opts.updateAnchor !== false;
    if (updateAnchor) {
      orbAnchorPos = opts.fromDrag ? clampOrbPos(left, top) : clampFullViewportOrbPos(left, top);
    }
    const clamped = clampOrbPos(left, top);
    orbPos = clamped;
    fabDock.style.left = `${clamped.left}px`;
    fabDock.style.top = `${clamped.top}px`;
    fabDock.style.right = 'auto';
    fabDock.style.bottom = 'auto';
    updateRadialGeometry(clamped.left, clamped.top);
  }

  function saveOrbPos() {
    const pos = orbAnchorPos || orbPos;
    if (!pos) return;
    try {
      const maxL = Math.max(1, window.innerWidth - ORB_SIZE - ORB_MARGIN * 2);
      const maxT = Math.max(1, window.innerHeight - ORB_SIZE - ORB_MARGIN * 2);
      chrome.storage.local.set({
        gcaOrbPos: {
          left: pos.left,
          top: pos.top,
          rx: Math.max(0, Math.min(1, (pos.left - ORB_MARGIN) / maxL)),
          ry: Math.max(0, Math.min(1, (pos.top - ORB_MARGIN) / maxT))
        }
      });
    } catch (_) {}
  }

  function setOrbOpen(open) {
    if (!fabDock) return;
    if (orbCloseTimer) {
      clearTimeout(orbCloseTimer);
      orbCloseTimer = null;
    }
    if (open && !orbDragging) {
      if (orbPos) updateRadialGeometry(orbPos.left, orbPos.top);
      fabDock.classList.add('gca-open');
    } else {
      fabDock.classList.remove('gca-open');
    }
  }

  function scheduleOrbClose(delayMs = 260) {
    if (orbPinned) return;
    if (orbCloseTimer) clearTimeout(orbCloseTimer);
    orbCloseTimer = setTimeout(() => {
      orbCloseTimer = null;
      if (!orbPinned) setOrbOpen(false);
    }, delayMs);
  }

  function loadOrbAndLayoutPrefs() {
    try {
      chrome.storage.local.get(
        {
          gcaOrbPos: null,
          gcaSyncVoyagerPill: false,
          gcaCompactComposer: true,
          gcaInlineComposer: true,
          gcaComposerMinH: 20,
          gcaComposerMaxH: 160,
          gcaAttachmentScale: 60
        },
        (res) => {
          if (chrome.runtime.lastError || !res) {
            const def = getDefaultOrbPos();
            applyOrbPos(def.left, def.top);
            applyCompactComposerPrefs();
            return;
          }
          syncVoyagerPillEnabled = Boolean(res.gcaSyncVoyagerPill);
          compactPrefs.enabled = res.gcaCompactComposer !== false;
          compactPrefs.inlineRow = res.gcaInlineComposer !== false;
          compactPrefs.inputMinH = Math.max(12, Math.min(76, Number(res.gcaComposerMinH) || 20));
          compactPrefs.inputMaxH = Math.max(80, Math.min(400, Number(res.gcaComposerMaxH) || 160));
          compactPrefs.attScalePct = Math.max(35, Math.min(100, Number(res.gcaAttachmentScale) || 60));
          applyCompactComposerPrefs();
          if (res.gcaOrbPos && typeof res.gcaOrbPos.left === 'number' && typeof res.gcaOrbPos.top === 'number') {
            applyOrbPos(res.gcaOrbPos.left, res.gcaOrbPos.top);
          } else {
            const def = getDefaultOrbPos();
            applyOrbPos(def.left, def.top);
          }
          updateVoyagerPillTimerState();
        }
      );
    } catch (_) {
      const def = getDefaultOrbPos();
      applyOrbPos(def.left, def.top);
      applyCompactComposerPrefs();
    }
  }

  // Optional Voyager bottom usage pill alignment (OFF by default, zero MutationObserver)
  function findInputComposerRoot() {
    const selectors = [
      'input-area-v2',
      '.input-area-container',
      'input-container',
      '[data-chat-composer-dock]',
      '.text-input-field'
    ];
    for (const sel of selectors) {
      const els = document.querySelectorAll(sel);
      for (const el of els) {
        const r = el.getBoundingClientRect();
        if (r.width >= 260 && r.height >= 40) return el;
      }
    }
    return null;
  }

  function findDisclaimerEl() {
    if (cachedDisclaimer && cachedDisclaimer.isConnected) {
      const cr = cachedDisclaimer.getBoundingClientRect();
      if (cr.width >= 40 && cr.height >= 8 && cr.bottom >= window.innerHeight - 120) {
        return cachedDisclaimer;
      }
    }
    cachedDisclaimer = null;

    const selectors = [
      'hallucination-disclaimer',
      '.hallucination-disclaimer',
      '[data-test-id="disclaimer"]',
      '[data-test-id*="disclaimer"]',
      '.disclaimer-container',
      '.capabilities-disclaimer'
    ];
    for (const sel of selectors) {
      const el = document.querySelector(sel);
      if (el) {
        const r = el.getBoundingClientRect();
        if (r.width >= 40 && r.height >= 8) {
          cachedDisclaimer = el;
          return el;
        }
      }
    }

    const now = Date.now();
    if (now - lastDisclaimerScanAt < 2500) return null;
    lastDisclaimerScanAt = now;

    const disclaimerRe = /(?:未必正确无误|可能会出错|Gemini\s*是一款\s*AI\s*工具|make mistakes|double-check)/i;
    const candidates = document.querySelectorAll('footer, p, span');
    let best = null;
    for (const el of candidates) {
      if (el.closest('#gv-usage-pill, #gca-fab-dock, #gca-overlay-root, user-query, model-response')) continue;
      if (el.children.length > 2) continue;
      const text = (el.textContent || '').trim();
      if (!text || text.length > 120 || !disclaimerRe.test(text)) continue;
      const r = el.getBoundingClientRect();
      if (r.width < 60 || r.height < 8 || r.height > 54) continue;
      if (r.bottom < window.innerHeight - 100) continue;
      if (!best || r.height < best.getBoundingClientRect().height) {
        best = el;
      }
    }
    cachedDisclaimer = best;
    return best;
  }

  function restoreDisclaimerVisibility() {
    if (coveredDisclaimer) {
      coveredDisclaimer.style.removeProperty('visibility');
      coveredDisclaimer = null;
    }
  }

  function releaseVoyagerUsagePill() {
    restoreDisclaimerVisibility();
    if (!lastPillPosKey) return;
    lastPillPosKey = '';
    const pill = document.getElementById('gv-usage-pill');
    if (pill && !pill.classList.contains('gv-usage-dragging')) {
      pill.style.removeProperty('left');
      pill.style.removeProperty('top');
      pill.style.removeProperty('right');
      pill.style.removeProperty('bottom');
      pill.style.removeProperty('transform');
    }
  }

  function syncVoyagerUsagePill() {
    if (!syncVoyagerPillEnabled) {
      releaseVoyagerUsagePill();
      return;
    }

    const pill = document.getElementById('gv-usage-pill');
    if (!pill) {
      restoreDisclaimerVisibility();
      lastPillPosKey = '';
      return;
    }
    if (pill.classList.contains('gv-usage-dragging')) return;

    const pillW = pill.offsetWidth || 300;
    const pillH = pill.offsetHeight || 28;
    const halfW = pillW / 2;
    const halfH = pillH / 2;

    const disclaimer = findDisclaimerEl();
    if (disclaimer) {
      const dr = disclaimer.getBoundingClientRect();
      const centerX = Math.round(
        Math.max(halfW + 8, Math.min(window.innerWidth - halfW - 8, dr.left + dr.width / 2))
      );
      const centerY = Math.round(
        Math.max(halfH + 4, Math.min(window.innerHeight - halfH - 4, dr.top + dr.height / 2))
      );

      if (coveredDisclaimer && coveredDisclaimer !== disclaimer) {
        coveredDisclaimer.style.removeProperty('visibility');
      }
      coveredDisclaimer = disclaimer;

      const key = `d:${centerX},${centerY}`;
      if (key === lastPillPosKey) return;
      lastPillPosKey = key;

      disclaimer.style.setProperty('visibility', 'hidden', 'important');
      pill.style.setProperty('left', `${centerX}px`, 'important');
      pill.style.setProperty('top', `${centerY}px`, 'important');
      pill.style.setProperty('right', 'auto', 'important');
      pill.style.setProperty('bottom', 'auto', 'important');
      pill.style.setProperty('transform', 'translate(-50%, -50%)', 'important');
      return;
    }

    restoreDisclaimerVisibility();
    const composer = findInputComposerRoot();
    let targetLeft = '50%';
    let targetBottom = '14px';

    if (composer) {
      const r = composer.getBoundingClientRect();
      if (r.width >= 120) {
        const rawCenter = r.left + r.width / 2;
        const clampedCenter = Math.round(
          Math.max(halfW + 8, Math.min(window.innerWidth - halfW - 8, rawCenter))
        );
        targetLeft = `${clampedCenter}px`;
        const spaceBelow = window.innerHeight - r.bottom;
        targetBottom = spaceBelow < 46 ? '6px' : '14px';
      }
    }

    const key = `c:${targetLeft},${targetBottom}`;
    if (key === lastPillPosKey) return;
    lastPillPosKey = key;

    pill.style.setProperty('left', targetLeft, 'important');
    pill.style.setProperty('right', 'auto', 'important');
    pill.style.setProperty('top', 'auto', 'important');
    pill.style.setProperty('bottom', targetBottom, 'important');
    pill.style.setProperty('transform', 'translateX(-50%)', 'important');
  }

  function updateVoyagerPillTimerState() {
    if (syncVoyagerPillEnabled) {
      syncVoyagerUsagePill();
      if (!pillIdleTimer) {
        pillIdleTimer = setInterval(() => {
          if (document.visibilityState === 'visible') syncVoyagerUsagePill();
        }, 1800);
      }
    } else {
      if (pillIdleTimer) {
        clearInterval(pillIdleTimer);
        pillIdleTimer = null;
      }
      releaseVoyagerUsagePill();
    }
  }

  // ---------------------------------------------------------------------------
  // Voyager v2.4.0 race-condition fix:
  // Both #gv-plugin-edit-input-width and #gv-plugin-chat-width declare `input-container`
  // with identical (0,0,1) !important specificity. Because chat-width imports 22 modules
  // vs 5 for edit-input-width, chat-width usually appends LAST on F5 reload and clobbers
  // edit-input-width's `input-container` rule to 100%/none. Keeping edit-input-width
  // placed after chat-width cures the bug permanently with zero loop (both stay connected).
  // ---------------------------------------------------------------------------
  let headOrderObserver = null;

  function ensureVoyagerEditWidthOrder() {
    const editStyle = document.getElementById('gv-plugin-edit-input-width');
    const chatStyle = document.getElementById('gv-plugin-chat-width');
    if (!editStyle || !chatStyle) return;
    if (editStyle.parentNode === chatStyle.parentNode) {
      if (chatStyle.compareDocumentPosition(editStyle) & Node.DOCUMENT_POSITION_PRECEDING) {
        chatStyle.after(editStyle);
      }
    } else if (document.head) {
      document.head.appendChild(editStyle);
    }
  }

  function startVoyagerWidthOrderShield() {
    ensureVoyagerEditWidthOrder();
    if (headOrderObserver) return;
    const head = document.head || document.documentElement;
    if (!head) return;
    headOrderObserver = new MutationObserver(() => {
      ensureVoyagerEditWidthOrder();
    });
    headOrderObserver.observe(head, { childList: true });
    // Safety checks in case Voyager finishes dynamic import slightly after document_idle
    setTimeout(ensureVoyagerEditWidthOrder, 400);
    setTimeout(ensureVoyagerEditWidthOrder, 1500);
  }

  function startLayoutWatchers() {
    if (layoutWatchersStarted) return;
    layoutWatchersStarted = true;
    startVoyagerWidthOrderShield();

    window.addEventListener(
      'resize',
      () => {
        const anchor = orbAnchorPos || orbPos;
        if (anchor) applyOrbPos(anchor.left, anchor.top, { updateAnchor: false });
        if (syncVoyagerPillEnabled) {
          if (pillSyncTimer) clearTimeout(pillSyncTimer);
          pillSyncTimer = setTimeout(() => {
            pillSyncTimer = null;
            syncVoyagerUsagePill();
          }, 120);
        }
      },
      { passive: true }
    );

    window.addEventListener('gca-sidebar-layout-change', () => {
      const anchor = orbAnchorPos || orbPos;
      if (anchor) applyOrbPos(anchor.left, anchor.top, { updateAnchor: false });
    });

    document.addEventListener('pointerdown', (e) => {
      hideComposerImgPreview();
      if (orbPinned && fabDock && !fabDock.contains(e.target)) {
        orbPinned = false;
        setOrbOpen(false);
      }
    });

    // Event-driven attachment/inline tagging + microtask composer observer
    const scheduleTagAttachments = () => {
      syncComposerLayoutNow();
      setTimeout(syncComposerLayoutNow, 80);
      setTimeout(syncComposerLayoutNow, 380);
    };
    document.addEventListener('paste', scheduleTagAttachments, true);
    document.addEventListener('drop', scheduleTagAttachments, true);
    document.addEventListener('change', scheduleTagAttachments, true);
    document.addEventListener('focusin', (e) => {
      if ((compactPrefs.inlineRow || compactPrefs.enabled) && e.target && e.target.closest && e.target.closest('[data-chat-composer-dock], input-area-v2')) {
        syncComposerLayoutNow();
        setTimeout(syncComposerLayoutNow, 50);
      }
    }, true);
    let lastEditorEmpty = true;
    document.addEventListener('input', (e) => {
      if (compactPrefs.inlineRow && e.target && e.target.closest && e.target.closest('[data-chat-composer-dock], input-area-v2')) {
        const composer = findActiveComposer();
        ensureComposerObserver(composer);
        const nowEmpty = ((e.target.textContent || e.target.value || '').trim().length === 0);
        const missingTag =
          !composer ||
          !composer.querySelector('[data-gca-role="host"]') ||
          !composer.querySelector('[data-gca-role="left"]') ||
          !composer.querySelector('[data-gca-role="right"]') ||
          !composer.querySelector('[data-gca-role="editor"]');
        if (missingTag || nowEmpty !== lastEditorEmpty) {
          lastEditorEmpty = nowEmpty;
          syncComposerLayoutNow();
        }
      }
    }, true);

    // Lightweight check ONLY when tab switches chat / new composer mounts (<0.05ms no-op otherwise)
    setInterval(() => {
      if (document.visibilityState === 'hidden') return;
      const composer = findActiveComposer();
      if (!composer) return;
      if (observedComposerEl !== composer) {
        syncComposerLayoutNow();
        return;
      }
      if (compactPrefs.enabled) {
        tagComposerAttachments();
      }
      if (
        compactPrefs.inlineRow &&
        (!composer.querySelector('[data-gca-role="host"]') ||
          !composer.querySelector('[data-gca-role="left"]') ||
          !composer.querySelector('[data-gca-role="right"]') ||
          !composer.querySelector('[data-gca-role="editor"]'))
      ) {
        tagInlineComposerLayout();
      }
    }, 800);

    function isPointInsideImg(img, x, y) {
      if (!img || typeof x !== 'number' || typeof y !== 'number') return true;
      const r = img.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && x >= r.left - 2 && x <= r.right + 2 && y >= r.top - 2 && y <= r.bottom + 2;
    }

    function isTightImgCard(container, img) {
      if (!container || !img) return false;
      const cr = container.getBoundingClientRect();
      const ir = img.getBoundingClientRect();
      if (cr.width <= 0 || cr.height <= 0 || ir.width <= 0 || ir.height <= 0) return false;
      return cr.width <= ir.width * 1.45 + 16 && cr.height <= ir.height * 1.45 + 16;
    }

    function findHoveredAttachmentImg(target, clientX, clientY) {
      if (!target || !target.closest) return null;
      const overlayBtn = target.closest('button, [role="button"]');
      if (overlayBtn && !overlayBtn.querySelector('img')) return null;
      if (isPreviewablePhotoImg(target)) return target;

      const strip = target.closest('[data-gca-att="strip"], .gca-att-strip');
      if (strip) {
        let cur = target;
        let depth = 0;
        while (cur && cur !== strip && depth < 3) {
          if (cur.querySelector('[contenteditable="true"]')) break;
          const imgs = Array.from(cur.querySelectorAll('img')).filter(isPreviewablePhotoImg);
          if (imgs.length === 1) {
            const candidate = imgs[0];
            if (isTightImgCard(cur, candidate) && isPointInsideImg(candidate, clientX, clientY)) {
              return candidate;
            }
            return null;
          }
          if (imgs.length > 1) break;
          cur = cur.parentElement;
          depth += 1;
        }
        return null;
      }

      // Fallback before first tag pass completes
      const inComposer = target.closest('[data-chat-composer-dock] form, input-area-v2');
      if (inComposer) {
        const near = target.closest('button, li, figure, div');
        if (near && !near.querySelector('[contenteditable="true"]')) {
          const imgs = Array.from(near.querySelectorAll('img')).filter(isPreviewablePhotoImg);
          if (imgs.length === 1) {
            const candidate = imgs[0];
            if (isTightImgCard(near, candidate) && isPointInsideImg(candidate, clientX, clientY)) {
              return candidate;
            }
          }
        }
      }
      return null;
    }

    document.addEventListener('mouseover', (e) => {
      if (!compactPrefs.enabled) return;
      const img = findHoveredAttachmentImg(e.target, e.clientX, e.clientY);
      if (img) {
        if (img.getAttribute('data-gca-att') !== 'img') tagComposerAttachments();
        showComposerImgPreview(img);
      } else if (imgHoverTarget) {
        hideComposerImgPreview();
      }
    }, true);

    document.addEventListener('mouseout', (e) => {
      if (!imgHoverTarget) return;
      const nextImg = findHoveredAttachmentImg(e.relatedTarget, e.clientX, e.clientY);
      if (nextImg !== imgHoverTarget) {
        hideComposerImgPreview();
      }
    }, true);

    document.addEventListener('mousemove', (e) => {
      if (!imgHoverTarget) return;
      const overlayBtn = e.target && e.target.closest ? e.target.closest('button, [role="button"]') : null;
      if ((overlayBtn && !overlayBtn.querySelector('img')) || !isPointInsideImg(imgHoverTarget, e.clientX, e.clientY)) {
        hideComposerImgPreview();
      }
    }, { passive: true, capture: true });

    try {
      chrome.storage.onChanged.addListener((changes, area) => {
        if (area !== 'local') return;
        if ('gcaSyncVoyagerPill' in changes) {
          syncVoyagerPillEnabled = Boolean(changes.gcaSyncVoyagerPill.newValue);
          updateVoyagerPillTimerState();
        }
        if ('gcaOrbPos' in changes) {
          const nv = changes.gcaOrbPos.newValue;
          if (!nv) {
            const def = getDefaultOrbPos();
            applyOrbPos(def.left, def.top);
          } else if (typeof nv.left === 'number' && typeof nv.top === 'number' && !orbDragging) {
            applyOrbPos(nv.left, nv.top);
          }
        }
        let compactTouched = false;
        if ('gcaCompactComposer' in changes) {
          compactPrefs.enabled = changes.gcaCompactComposer.newValue !== false;
          compactTouched = true;
        }
        if ('gcaInlineComposer' in changes) {
          compactPrefs.inlineRow = changes.gcaInlineComposer.newValue !== false;
          compactTouched = true;
        }
        if ('gcaComposerMinH' in changes) {
          compactPrefs.inputMinH = Math.max(12, Math.min(76, Number(changes.gcaComposerMinH.newValue) || 20));
          compactTouched = true;
        }
        if ('gcaComposerMaxH' in changes) {
          compactPrefs.inputMaxH = Math.max(80, Math.min(400, Number(changes.gcaComposerMaxH.newValue) || 160));
          compactTouched = true;
        }
        if ('gcaAttachmentScale' in changes) {
          compactPrefs.attScalePct = Math.max(35, Math.min(100, Number(changes.gcaAttachmentScale.newValue) || 60));
          compactTouched = true;
        }
        if (compactTouched) applyCompactComposerPrefs();
      });
    } catch (_) {}

    loadOrbAndLayoutPrefs();
  }

  function mountFabDock() {
    if (document.getElementById('gca-fab-dock')) {
      fabDock = document.getElementById('gca-fab-dock');
      startLayoutWatchers();
      return;
    }
    fabDock = document.createElement('div');
    fabDock.id = 'gca-fab-dock';
    fabDock.innerHTML = `
      <div class="gca-hover-bridge" aria-hidden="true"></div>
      <svg class="gca-orb-arc" viewBox="0 0 176 176" aria-hidden="true">
        <defs>
          <linearGradient id="gca-arc-grad" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stop-color="#6b8eb6" stop-opacity="0" />
            <stop offset="22%" stop-color="#6b8eb6" stop-opacity="0.55" />
            <stop offset="78%" stop-color="#6b8eb6" stop-opacity="0.55" />
            <stop offset="100%" stop-color="#6b8eb6" stop-opacity="0" />
          </linearGradient>
        </defs>
        <path id="gca-orb-arc-path" fill="none" stroke="url(#gca-arc-grad)" stroke-width="1.6" stroke-linecap="round" />
      </svg>

      <button type="button" class="gca-fab-btn gca-fab-primary" id="gca-fab-toggle" data-tip="框选标注 (Alt+A)" aria-label="框选标注 (Alt+A)">
        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M4 9V6a2 2 0 0 1 2-2h3"/>
          <path d="M15 4h3a2 2 0 0 1 2 2v3"/>
          <path d="M20 15v3a2 2 0 0 1-2 2h-3"/>
          <path d="M9 20H6a2 2 0 0 1-2-2v-3"/>
          <rect x="8.5" y="8.5" width="7" height="7" rx="1.2"/>
        </svg>
      </button>

      <button type="button" class="gca-fab-btn" id="gca-fab-grab" data-tip="抓当前预览页 (Alt+S)" aria-label="抓当前预览页入工作台">
        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <rect x="3" y="4" width="14" height="14" rx="2"/>
          <path d="M10 8v6M7 11h6"/>
          <path d="M21 9v10a2 2 0 0 1-2 2H9"/>
        </svg>
      </button>

      <button type="button" class="gca-fab-btn" id="gca-fab-import" data-tip="PDF / PPT 批注工作台" aria-label="打开 PDF / PPT 批注工作台">
        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/>
          <polyline points="14 2 14 8 20 8"/>
          <path d="M9 14l2 2 4-4"/>
        </svg>
      </button>

      <button type="button" class="gca-orb-main" id="gca-orb-main" title="悬停展开批注工具 · 按住可自由拖动" aria-label="批注悬浮球（悬停展开，按住拖动）">
        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M4 9V6a2 2 0 0 1 2-2h3"/>
          <path d="M15 4h3a2 2 0 0 1 2 2v3"/>
          <path d="M20 15v3a2 2 0 0 1-2 2h-3"/>
          <path d="M9 20H6a2 2 0 0 1-2-2v-3"/>
          <path d="M12 8.2L13.1 10.9L15.8 12L13.1 13.1L12 15.8L10.9 13.1L8.2 12L10.9 10.9Z" fill="currentColor" stroke="none"/>
        </svg>
      </button>
    `;
    document.body.appendChild(fabDock);

    const mainOrb = fabDock.querySelector('#gca-orb-main');

    // Hover open / delayed close (zero flicker across gap via hover bridge)
    fabDock.addEventListener('pointerenter', () => {
      if (!orbDragging) setOrbOpen(true);
    });
    fabDock.addEventListener('pointerleave', () => {
      if (!orbDragging) scheduleOrbClose(260);
    });

    // Free drag anywhere on viewport + click toggle
    mainOrb.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      const cur = orbPos || getDefaultOrbPos();
      orbDragging = true;
      orbMoved = false;
      orbDragStart = { px: e.clientX, py: e.clientY, left: cur.left, top: cur.top };
      try { mainOrb.setPointerCapture(e.pointerId); } catch (_) {}
    });

    mainOrb.addEventListener('pointermove', (e) => {
      if (!orbDragging) return;
      const dx = e.clientX - orbDragStart.px;
      const dy = e.clientY - orbDragStart.py;
      if (!orbMoved && Math.hypot(dx, dy) > 4) {
        orbMoved = true;
        orbPinned = false;
        fabDock.classList.add('gca-dragging');
        setOrbOpen(false);
      }
      if (orbMoved) {
        applyOrbPos(orbDragStart.left + dx, orbDragStart.top + dy, { updateAnchor: true, fromDrag: true });
      }
    });

    const endOrbDrag = (e) => {
      if (!orbDragging) return;
      orbDragging = false;
      fabDock.classList.remove('gca-dragging');
      try { mainOrb.releasePointerCapture(e.pointerId); } catch (_) {}
      if (orbMoved) {
        saveOrbPos();
      } else {
        orbPinned = !orbPinned;
        setOrbOpen(orbPinned);
      }
    };
    mainOrb.addEventListener('pointerup', endOrbDrag);
    mainOrb.addEventListener('pointercancel', endOrbDrag);

    fabDock.querySelector('#gca-fab-toggle').addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      orbPinned = false;
      setOrbOpen(false);
      toggleOverlay();
    });
    fabDock.querySelector('#gca-fab-grab').addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      orbPinned = false;
      setOrbOpen(false);
      captureCurrentPreviewToWorkbench();
    });
    fabDock.querySelector('#gca-fab-import').addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      orbPinned = false;
      setOrbOpen(false);
      try {
        chrome.runtime.sendMessage({ type: 'GCA_IMPORT_FROM_GEMINI' }, (resp) => {
          if (chrome.runtime.lastError) {
            showToast('扩展已更新，请按 F5 刷新当前 Gemini 页面后重试。', 4000);
            return;
          }
          if (!resp || !resp.ok) {
            // No live preview open -> directly open the PDF/PPT workbench so user can drop local PPT/PDF immediately
            chrome.runtime.sendMessage({ type: 'GCA_OPEN_PDF_WORKBENCH' }, () => {
              void chrome.runtime.lastError;
            });
            showToast('已打开 PDF / PPT 批注工作台（支持直接拖入本地 PPT / PDF）', 2600);
          }
        });
      } catch (_) {
        showToast('扩展上下文已刷新，请按 F5 刷新当前 Gemini 页面后重试。', 4000);
      }
    });

    startLayoutWatchers();
  }

  // ---------------------------------------------------------------------------
  // Smart detection of Gemini's right-hand Canvas panel or inline preview frame
  // ---------------------------------------------------------------------------
  function detectCanvasRect() {
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    if (fullScreenMode) {
      return { left: 0, top: 0, width: vw, height: vh };
    }

    const queryDeepAll = (selector) => {
      const out = [];
      const walk = (root) => {
        if (!root || !root.querySelectorAll) return;
        for (const el of root.querySelectorAll(selector)) out.push(el);
        for (const el of root.querySelectorAll('*')) {
          if (el.shadowRoot) walk(el.shadowRoot);
        }
      };
      walk(document);
      return out;
    };

    const visibleRect = (el, minW, minH) => {
      if (!el) return null;
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden' || cs.opacity === '0') return null;
      const r = el.getBoundingClientRect();
      if (r.width < minW || r.height < minH) return null;
      const left = Math.max(0, Math.round(r.left));
      const top = Math.max(0, Math.round(r.top));
      const right = Math.min(vw, Math.round(r.right));
      const bottom = Math.min(vh, Math.round(r.bottom));
      const width = right - left;
      const height = bottom - top;
      if (width < minW || height < minH) return null;
      return { left, top, width, height, rawW: r.width, rawH: r.height };
    };

    const candidates = [
      'immersive-panel',
      'code-immersive-panel',
      '[data-test-id="immersive-panel"]',
      'canvas-panel',
      'extended-response-panel',
      '.immersive-editor-container'
    ];

    let bestPanel = null;
    let bestPanelArea = 0;
    for (const sel of candidates) {
      for (const el of queryDeepAll(sel)) {
        const box = visibleRect(el, 260, 220);
        if (!box) continue;
        const area = box.width * box.height;
        if (area >= bestPanelArea) {
          bestPanelArea = area;
          bestPanel = { left: box.left, top: box.top, width: box.width, height: box.height };
        }
      }
    }
    if (bestPanel) return bestPanel;

    // Inline / embedded preview iframes (supports centered chat previews on narrow/windowed Chrome too)
    let bestFrame = null;
    let bestFrameScore = -1;
    const iframes = queryDeepAll('iframe');
    for (let i = 0; i < iframes.length; i++) {
      const f = iframes[i];
      const box = visibleRect(f, 240, 150);
      if (!box || box.rawW < 260 || box.rawH < 160) continue;
      const title = f.getAttribute('title') || '';
      const src = f.getAttribute('src') || '';
      const isPreview =
        /预览|preview|canvas|artifact|slide|deck|ppt/i.test(title) ||
        /usercontent\.goog|shim\.html|immersive|blob:/i.test(src);
      const area = box.width * box.height;
      const score = area * (isPreview ? 4 : 1) + i;
      if (score >= bestFrameScore) {
        bestFrameScore = score;
        bestFrame = { left: box.left, top: box.top, width: box.width, height: box.height };
      }
    }
    if (bestFrame) return bestFrame;

    // Inline large interactive canvas / SVG fallback (never pick full-page chrome wrappers)
    let bestVisual = null;
    let bestVisualArea = 0;
    for (const el of queryDeepAll('canvas, svg')) {
      const box = visibleRect(el, 300, 200);
      if (!box) continue;
      const area = box.width * box.height;
      if (area >= bestVisualArea && area < vw * vh * 0.96) {
        bestVisualArea = area;
        bestVisual = { left: box.left, top: box.top, width: box.width, height: box.height };
      }
    }
    if (bestVisual) return bestVisual;

    // Default to full viewport only if no Canvas panel or preview card is visible
    return { left: 0, top: 0, width: vw, height: vh };
  }

  // ---------------------------------------------------------------------------
  // Overlay lifecycle
  // ---------------------------------------------------------------------------
  function toggleOverlay(forceState) {
    const next = typeof forceState === 'boolean' ? forceState : !active;
    if (next) {
      openOverlay();
    } else {
      closeOverlay();
    }
  }

  function openOverlay() {
    if (active) return;
    active = true;
    annotations = [];
    nextId = 1;
    surfaceRect = detectCanvasRect();

    if (fabDock) fabDock.style.display = 'none';

    overlayRoot = document.createElement('div');
    overlayRoot.id = 'gca-overlay-root';

    drawSurface = document.createElement('div');
    drawSurface.id = 'gca-draw-surface';
    applySurfaceRect();

    toolbarEl = document.createElement('div');
    toolbarEl.id = 'gca-toolbar';
    toolbarEl.innerHTML = `
      <span class="gca-count" id="gca-count-label">已标注 0 处</span>
      <button id="gca-btn-scope">${fullScreenMode ? '切回 Canvas 区域' : '切至全屏区域'}</button>
      <button id="gca-btn-undo">撤销</button>
      <button id="gca-btn-clear">清空</button>
      <button id="gca-btn-export">导出图+MD</button>
      <button class="gca-btn-send" id="gca-btn-send">发送到 Gemini</button>
      <button class="gca-btn-danger" id="gca-btn-exit">退出 (Esc)</button>
    `;

    overlayRoot.appendChild(drawSurface);
    overlayRoot.appendChild(toolbarEl);
    document.body.appendChild(overlayRoot);

    drawSurface.addEventListener('mousedown', onMouseDown);
    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup', onMouseUp);
    window.addEventListener('keydown', onKeyDown, true);

    toolbarEl.querySelector('#gca-btn-scope').addEventListener('click', () => {
      fullScreenMode = !fullScreenMode;
      annotations = [];
      nextId = 1;
      closePopover();
      surfaceRect = detectCanvasRect();
      applySurfaceRect();
      renderBoxes();
      toolbarEl.querySelector('#gca-btn-scope').textContent = fullScreenMode
        ? '切回 Canvas 区域'
        : '切至全屏区域';
    });

    toolbarEl.querySelector('#gca-btn-undo').addEventListener('click', undoLast);
    toolbarEl.querySelector('#gca-btn-clear').addEventListener('click', () => {
      annotations = [];
      nextId = 1;
      closePopover();
      renderBoxes();
    });
    toolbarEl.querySelector('#gca-btn-export').addEventListener('click', () => finishAndDeliver('export'));
    toolbarEl.querySelector('#gca-btn-send').addEventListener('click', () => finishAndDeliver('send'));
    toolbarEl.querySelector('#gca-btn-exit').addEventListener('click', closeOverlay);

    showToast('已进入框选标注模式：在区域内拖拽画红框并填写修改意见', 2600);
  }

  function applySurfaceRect() {
    if (!drawSurface) return;
    drawSurface.style.left = `${surfaceRect.left}px`;
    drawSurface.style.top = `${surfaceRect.top}px`;
    drawSurface.style.width = `${surfaceRect.width}px`;
    drawSurface.style.height = `${surfaceRect.height}px`;
  }

  function closeOverlay() {
    if (!active) return;
    active = false;
    dragging = null;
    closePopover();
    window.removeEventListener('mousemove', onMouseMove);
    window.removeEventListener('mouseup', onMouseUp);
    window.removeEventListener('keydown', onKeyDown, true);
    if (overlayRoot) {
      overlayRoot.remove();
      overlayRoot = null;
      drawSurface = null;
      toolbarEl = null;
    }
    if (fabDock) fabDock.style.display = '';
  }

  function undoLast() {
    if (annotations.length === 0) return;
    annotations.pop();
    closePopover();
    renderBoxes();
  }

  function onKeyDown(e) {
    if (!active) return;
    if (popoverEl && popoverEl.contains(document.activeElement)) {
      if (e.key === 'Escape') {
        e.preventDefault();
        closePopover();
      }
      return;
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      closeOverlay();
    } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
      e.preventDefault();
      undoLast();
    }
  }

  // ---------------------------------------------------------------------------
  // Marquee drawing
  // ---------------------------------------------------------------------------
  function onMouseDown(e) {
    if (e.button !== 0) return;
    if (e.target !== drawSurface) return;
    closePopover();

    const startX = e.clientX - surfaceRect.left;
    const startY = e.clientY - surfaceRect.top;
    dragging = { startX, startY, curX: startX, curY: startY };

    draftEl = document.createElement('div');
    draftEl.className = 'gca-box gca-draft';
    draftEl.style.left = `${startX}px`;
    draftEl.style.top = `${startY}px`;
    draftEl.style.width = '0px';
    draftEl.style.height = '0px';
    drawSurface.appendChild(draftEl);
  }

  function onMouseMove(e) {
    if (!dragging || !draftEl) return;
    const curX = Math.max(0, Math.min(surfaceRect.width, e.clientX - surfaceRect.left));
    const curY = Math.max(0, Math.min(surfaceRect.height, e.clientY - surfaceRect.top));
    dragging.curX = curX;
    dragging.curY = curY;

    const x = Math.min(dragging.startX, curX);
    const y = Math.min(dragging.startY, curY);
    const w = Math.abs(curX - dragging.startX);
    const h = Math.abs(curY - dragging.startY);

    draftEl.style.left = `${x}px`;
    draftEl.style.top = `${y}px`;
    draftEl.style.width = `${w}px`;
    draftEl.style.height = `${h}px`;
  }

  function onMouseUp() {
    if (!dragging) return;
    const x = Math.min(dragging.startX, dragging.curX);
    const y = Math.min(dragging.startY, dragging.curY);
    const w = Math.abs(dragging.curX - dragging.startX);
    const h = Math.abs(dragging.curY - dragging.startY);
    dragging = null;

    if (draftEl) {
      draftEl.remove();
      draftEl = null;
    }

    if (w < 12 || h < 12) return;

    const ann = {
      id: nextId++,
      x,
      y,
      w,
      h,
      comment: ''
    };
    annotations.push(ann);
    renderBoxes();
    openPopover(ann, true);
  }

  function renderBoxes() {
    if (!drawSurface) return;
    drawSurface.querySelectorAll('.gca-box:not(.gca-draft)').forEach((el) => el.remove());

    annotations.forEach((ann, idx) => {
      ann.displayNum = idx + 1;
      const box = document.createElement('div');
      box.className = 'gca-box';
      box.style.left = `${ann.x}px`;
      box.style.top = `${ann.y}px`;
      box.style.width = `${ann.w}px`;
      box.style.height = `${ann.h}px`;

      const badge = document.createElement('div');
      badge.className = 'gca-badge';
      badge.textContent = `#${ann.displayNum}`;
      box.appendChild(badge);

      if (ann.comment) {
        const prev = document.createElement('div');
        prev.className = 'gca-box-preview';
        prev.textContent = ann.comment;
        box.appendChild(prev);
      }

      box.addEventListener('click', (e) => {
        e.stopPropagation();
        openPopover(ann, false);
      });

      drawSurface.appendChild(box);
    });

    const countLabel = toolbarEl && toolbarEl.querySelector('#gca-count-label');
    if (countLabel) countLabel.textContent = `已标注 ${annotations.length} 处`;
  }

  function openPopover(ann, isNew) {
    closePopover();
    popoverEl = document.createElement('div');
    popoverEl.id = 'gca-popover';

    const left = Math.min(
      window.innerWidth - 300,
      Math.max(12, surfaceRect.left + ann.x + ann.w + 10)
    );
    const top = Math.min(
      window.innerHeight - 190,
      Math.max(64, surfaceRect.top + ann.y)
    );
    popoverEl.style.left = `${left}px`;
    popoverEl.style.top = `${top}px`;

    popoverEl.innerHTML = `
      <div class="gca-pop-title">
        <span>区域 #${ann.displayNum} 修改意见</span>
        <span style="font-size:11px;color:#94a3b8;font-weight:400;">Enter 保存 · 支持 Ctrl+V 贴参考图</span>
      </div>
      <textarea id="gca-pop-input" placeholder="例如：把这里字体放大、参考附图风格重排..."></textarea>
      <div class="gca-ref-strip" id="gca-pop-ref-strip">
        <div class="gca-ref-head">
          <span>参考图（Ctrl+V / 拖拽 / 上传）</span>
          <button type="button" class="gca-ref-upload-btn" id="gca-pop-ref-btn">+ 上传图片</button>
          <input type="file" id="gca-pop-ref-file" accept="image/*" multiple hidden />
        </div>
        <div class="gca-ref-thumbs" id="gca-pop-ref-thumbs"></div>
      </div>
      <div class="gca-pop-actions">
        <button class="gca-pop-del" id="gca-pop-del">删除</button>
        <button class="gca-pop-cancel" id="gca-pop-cancel">取消</button>
        <button class="gca-pop-save" id="gca-pop-save">保存</button>
      </div>
    `;
    overlayRoot.appendChild(popoverEl);

    if (!Array.isArray(ann.refImages)) ann.refImages = [];
    const textarea = popoverEl.querySelector('#gca-pop-input');
    const refThumbsEl = popoverEl.querySelector('#gca-pop-ref-thumbs');
    const refFileInput = popoverEl.querySelector('#gca-pop-ref-file');
    const refUploadBtn = popoverEl.querySelector('#gca-pop-ref-btn');
    const refStripEl = popoverEl.querySelector('#gca-pop-ref-strip');
    textarea.value = ann.comment || '';
    textarea.focus();

    async function compressMode1RefFile(file) {
      return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => {
          const img = new Image();
          img.onload = () => {
            const maxEdge = 1600;
            const scale = Math.min(1, maxEdge / Math.max(img.width, img.height, 1));
            const canvas = document.createElement('canvas');
            canvas.width = Math.max(1, Math.round(img.width * scale));
            canvas.height = Math.max(1, Math.round(img.height * scale));
            canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
            resolve(canvas.toDataURL('image/png'));
          };
          img.onerror = reject;
          img.src = reader.result;
        };
        reader.onerror = reject;
        reader.readAsDataURL(file);
      });
    }

    function renderRefThumbs() {
      refThumbsEl.innerHTML = '';
      (ann.refImages || []).forEach((ref, rIdx) => {
        const box = document.createElement('div');
        box.className = 'gca-ref-thumb';
        const img = document.createElement('img');
        img.src = ref.dataUrl;
        img.title = `参考图 #${rIdx + 1}`;
        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.textContent = '×';
        delBtn.addEventListener('click', (ev) => {
          ev.stopPropagation();
          ann.refImages.splice(rIdx, 1);
          renderRefThumbs();
        });
        box.appendChild(img);
        box.appendChild(delBtn);
        refThumbsEl.appendChild(box);
      });
    }

    async function appendRefFiles(fileList) {
      const imgs = Array.from(fileList || []).filter((f) => f && f.type && f.type.startsWith('image/'));
      for (const f of imgs) {
        try {
          const dataUrl = await compressMode1RefFile(f);
          ann.refImages.push({ dataUrl });
        } catch {}
      }
      renderRefThumbs();
    }

    renderRefThumbs();
    refUploadBtn.addEventListener('click', () => refFileInput.click());
    refFileInput.addEventListener('change', (ev) => {
      appendRefFiles(ev.target.files);
      refFileInput.value = '';
    });
    popoverEl.addEventListener('paste', (ev) => {
      const files = Array.from(ev.clipboardData?.files || []).filter((f) => f.type.startsWith('image/'));
      if (files.length > 0) {
        ev.preventDefault();
        appendRefFiles(files);
      }
    });
    refStripEl.addEventListener('dragover', (ev) => {
      ev.preventDefault();
    });
    refStripEl.addEventListener('drop', (ev) => {
      ev.preventDefault();
      appendRefFiles(ev.dataTransfer?.files);
    });

    const save = () => {
      ann.comment = textarea.value.trim();
      closePopover();
      renderBoxes();
    };

    const remove = () => {
      annotations = annotations.filter((a) => a !== ann);
      closePopover();
      renderBoxes();
    };

    popoverEl.querySelector('#gca-pop-save').addEventListener('click', save);
    popoverEl.querySelector('#gca-pop-del').addEventListener('click', remove);
    popoverEl.querySelector('#gca-pop-cancel').addEventListener('click', () => {
      if (isNew && !ann.comment) {
        remove();
      } else {
        closePopover();
      }
    });

    textarea.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        save();
      }
    });
  }

  function closePopover() {
    if (popoverEl) {
      popoverEl.remove();
      popoverEl = null;
    }
  }

  // ---------------------------------------------------------------------------
  // Screenshot capture + crop + Markdown generation
  // ---------------------------------------------------------------------------
  function buildMarkdown() {
    const lines = [
      '请根据我上传的带红框编号标注图，按以下修改意见逐项调整（括号内为相对画布的归一化坐标）：',
      ''
    ];
    annotations.forEach((ann, idx) => {
      const xp = Math.round((ann.x / surfaceRect.width) * 100);
      const yp = Math.round((ann.y / surfaceRect.height) * 100);
      const wp = Math.round((ann.w / surfaceRect.width) * 100);
      const hp = Math.round((ann.h / surfaceRect.height) * 100);
      const note = ann.comment || '（请检查并优化该红框区域）';
      const refTags = (ann.refImages || [])
        .map((_, rIdx) => `ref_canvas_ann${idx + 1}_${rIdx + 1}.png`)
        .join(', ');
      const refSuffix = refTags ? ` [附图参考：\`${refTags}\`]` : '';
      lines.push(`${idx + 1}. **区域 #${idx + 1}** (\`x:${xp}%, y:${yp}%, w:${wp}%, h:${hp}%\`)：${note}${refSuffix}`);
    });
    return lines.join('\n');
  }

  function cropDataUrl(dataUrl, rect) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => {
        const dpr = img.width / window.innerWidth;
        const sx = Math.max(0, Math.round(rect.left * dpr));
        const sy = Math.max(0, Math.round(rect.top * dpr));
        const sw = Math.min(img.width - sx, Math.round(rect.width * dpr));
        const sh = Math.min(img.height - sy, Math.round(rect.height * dpr));

        const canvas = document.createElement('canvas');
        canvas.width = sw;
        canvas.height = sh;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, sx, sy, sw, sh, 0, 0, sw, sh);
        resolve(canvas.toDataURL('image/png'));
      };
      img.onerror = reject;
      img.src = dataUrl;
    });
  }

  function dataUrlToFile(dataUrl, filename) {
    const arr = dataUrl.split(',');
    const mime = arr[0].match(/:(.*?);/)[1];
    const bstr = atob(arr[1]);
    let n = bstr.length;
    const u8 = new Uint8Array(n);
    while (n--) u8[n] = bstr.charCodeAt(n);
    return new File([u8], filename, { type: mime });
  }

  async function finishAndDeliver(mode) {
    if (annotations.length === 0) {
      showToast('请先拖拽框选至少 1 处区域再操作', 2500);
      return;
    }

    closePopover();
    if (toolbarEl) toolbarEl.style.display = 'none';
    if (drawSurface) drawSurface.classList.add('gca-capturing');

    // Wait 2 animation frames so Chrome repaints cleanly without toolbar
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));

    const captureResp = await new Promise((resolve) => {
      chrome.runtime.sendMessage({ type: 'GCA_CAPTURE_VISIBLE_TAB' }, resolve);
    });

    const markdown = buildMarkdown();

    if (!captureResp || !captureResp.ok) {
      if (toolbarEl) toolbarEl.style.display = 'flex';
      if (drawSurface) drawSurface.classList.remove('gca-capturing');
      showToast(`截屏失败：${captureResp ? captureResp.error : '未知错误'}`, 4000);
      return;
    }

    const croppedDataUrl = await cropDataUrl(captureResp.dataUrl, surfaceRect);
    closeOverlay();

    const refFiles = [];
    annotations.forEach((ann, idx) => {
      (ann.refImages || []).forEach((ref, rIdx) => {
        refFiles.push({
          name: `ref_canvas_ann${idx + 1}_${rIdx + 1}.png`,
          dataUrl: ref.dataUrl
        });
      });
    });

    if (mode === 'export') {
      downloadDataUrl(croppedDataUrl, `gemini_canvas_annotated_${Date.now()}.png`);
      refFiles.forEach((rf) => downloadDataUrl(rf.dataUrl, rf.name));
      downloadText(markdown, `gemini_canvas_comments_${Date.now()}.md`);
      try {
        await navigator.clipboard.writeText(markdown);
      } catch (_) {}
      showToast(`已下载标注图${refFiles.length ? ` + ${refFiles.length} 张参考图` : ''}与 Markdown 批注文件`, 4000);
    } else {
      const allImages = [{ name: `canvas_annotated_${Date.now()}.png`, dataUrl: croppedDataUrl }, ...refFiles];
      const maxAttach = 10;
      const sendBatch = allImages.slice(0, maxAttach);
      const spillBatch = allImages.slice(maxAttach);
      spillBatch.forEach((rf) => downloadDataUrl(rf.dataUrl, rf.name));
      const ok = await injectIntoGeminiEditor(sendBatch, markdown);
      if (ok) {
        const extraMsg = spillBatch.length ? `（超出 10 张上限的 ${spillBatch.length} 张参考图已自动下载，可手动补拖）` : '';
        showToast(`已将标注图${refFiles.length ? `与参考图 ` : ''}及批注指令填入 Gemini 输入框！${extraMsg}`, 4500);
      } else {
        allImages.forEach((rf) => downloadDataUrl(rf.dataUrl, rf.name));
        try {
          await navigator.clipboard.writeText(markdown);
        } catch (_) {}
        showToast('未能自动定位输入框：已自动下载标注图与参考图并复制批注文本。', 5000);
      }
    }
  }

  function downloadDataUrl(dataUrl, filename) {
    const a = document.createElement('a');
    a.href = dataUrl;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  function downloadText(text, filename) {
    const blob = new Blob([text], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    downloadDataUrl(url, filename);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  // ---------------------------------------------------------------------------
  // Inject images + markdown into Gemini's rich text prompt box
  // ---------------------------------------------------------------------------
  function findGeminiEditor() {
    const selectors = [
      '[data-test-id="prompt-input"][data-lexical-editor="true"]',
      'div[data-lexical-editor="true"][contenteditable="true"]',
      '[data-lexical-editor="true"][role="textbox"]',
      'rich-textarea .ql-editor[contenteditable="true"]',
      'div.ql-editor[contenteditable="true"]',
      '[role="textbox"][contenteditable="true"]',
      'rich-textarea [contenteditable="true"]',
      'textarea[placeholder]'
    ];
    for (const sel of selectors) {
      const el = document.querySelector(sel);
      if (el && el.offsetParent !== null) return el;
    }
    return null;
  }

  async function pasteFilesToEditor(editor, files) {
    if (!editor || !files || !files.length) return;
    for (const item of files) {
      try {
        const file = item instanceof File
          ? item
          : dataUrlToFile(item.dataUrl, item.name || 'annotated.png');
        const dt = new DataTransfer();
        dt.items.add(file);
        const pasteEvt = new ClipboardEvent('paste', {
          bubbles: true,
          cancelable: true,
          clipboardData: dt
        });
        editor.dispatchEvent(pasteEvt);
        await new Promise((r) => setTimeout(r, 180));
      } catch (err) {
        console.warn('[GCA] File/Image paste failed:', err);
      }
    }
  }

  async function pasteTextToEditor(editor, text) {
    if (!editor || !text) return false;
    editor.focus();
    if (editor.tagName === 'TEXTAREA') {
      const start = editor.selectionStart ?? editor.value.length;
      const end = editor.selectionEnd ?? editor.value.length;
      editor.value = editor.value.slice(0, start) + text + editor.value.slice(end);
      editor.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    }

    const isLexical = editor.getAttribute('data-lexical-editor') === 'true' || Boolean(editor.closest('[data-lexical-editor="true"]'));
    try {
      const dt = new DataTransfer();
      dt.setData('text/plain', text);
      const pasteEvt = new ClipboardEvent('paste', {
        bubbles: true,
        cancelable: true,
        clipboardData: dt
      });
      const cancelled = !editor.dispatchEvent(pasteEvt);
      if (cancelled || isLexical) {
        await new Promise((r) => setTimeout(r, 40));
        if ((editor.textContent || '').includes(text.slice(0, Math.min(20, text.length)).trim())) {
          return true;
        }
      }
    } catch {}

    const inserted = document.execCommand('insertText', false, text);
    if (!inserted && !isLexical) {
      const p = document.createElement('p');
      p.textContent = text;
      editor.appendChild(p);
      editor.dispatchEvent(new InputEvent('input', { bubbles: true, data: text }));
    }
    return true;
  }

  async function injectIntoGeminiEditor(images, markdown) {
    const editor = findGeminiEditor();
    if (!editor) return false;

    editor.focus();

    // 1. Dispatch synthetic paste events for images / files
    if (images && images.length > 0) {
      await pasteFilesToEditor(editor, images);
    }

    // 2. Insert markdown text (Lexical-safe ClipboardEvent -> execCommand fallback)
    if (markdown) {
      await new Promise((r) => setTimeout(r, 220));
      await pasteTextToEditor(editor, markdown);
    }

    return true;
  }

  window.__GCA_EDITOR_HELPER__ = {
    findGeminiEditor,
    injectIntoGeminiEditor,
    pasteFilesToEditor,
    pasteTextToEditor
  };

  function getPreviewTitle() {
    const selectors = [
      'immersive-panel h1',
      'immersive-panel [role="heading"]',
      '[data-test-id="immersive-panel"] h1',
      '.file-preview-header',
      '.preview-title'
    ];
    for (const sel of selectors) {
      const el = document.querySelector(sel);
      if (el && el.textContent && el.textContent.trim().length > 1) {
        return el.textContent.trim().slice(0, 80);
      }
    }
    return (document.title || 'Gemini_Preview').replace(/\s*[-–|]\s*Google Gemini.*$/i, '').trim() || 'Gemini_Preview';
  }

  async function grabCurrentPreviewImage() {
    const prevFull = fullScreenMode;
    fullScreenMode = false;
    const rect = detectCanvasRect();
    fullScreenMode = prevFull;

    if (fabDock) fabDock.style.display = 'none';
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));

    const captureResp = await new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage({ type: 'GCA_CAPTURE_VISIBLE_TAB' }, resolve);
      } catch (_) {
        resolve({ ok: false, error: '扩展上下文已刷新，请按 F5 刷新页面' });
      }
    });

    if (fabDock && !active) fabDock.style.display = '';
    if (!captureResp || !captureResp.ok) {
      return { ok: false, error: captureResp ? captureResp.error : '截屏失败' };
    }
    const cropped = await cropDataUrl(captureResp.dataUrl, rect);
    return { ok: true, dataUrl: cropped, title: getPreviewTitle() };
  }

  async function captureCurrentPreviewToWorkbench() {
    const res = await grabCurrentPreviewImage();
    if (!res.ok) {
      showToast(`抓页失败：${res.error}`, 3800);
      return;
    }
    chrome.runtime.sendMessage(
      { type: 'GCA_PUSH_CAPTURED_PAGE', title: res.title, dataUrl: res.dataUrl },
      (resp) => {
        if (chrome.runtime.lastError || !resp || !resp.ok) {
          showToast('追加到工作台失败，请按 F5 刷新页面后重试', 3800);
          return;
        }
        const n = resp.totalPages || 1;
        if (resp.openedBackground) {
          showToast(`已创建后台工作台并抓入第 ${n} 页！继续翻页按 Alt+S 追加，完成后切到工作台标签页批注。`, 4200);
        } else {
          showToast(`已抓入工作台（当前共 ${n} 页），可继续翻页按 Alt+S 追加。`, 2600);
        }
      }
    );
  }

  // ---------------------------------------------------------------------------
  // Message listener (from popup, background shortcut, or Mode 2 workbench)
  // ---------------------------------------------------------------------------
  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg.type === 'GCA_TOGGLE_OVERLAY') {
      toggleOverlay();
      sendResponse({ ok: true, active });
      return true;
    }

    if (msg.type === 'GCA_CAPTURE_CURRENT_PREVIEW_PAGE') {
      captureCurrentPreviewToWorkbench();
      sendResponse({ ok: true });
      return true;
    }

    if (msg.type === 'GCA_GRAB_PREVIEW_ONCE') {
      grabCurrentPreviewImage().then(sendResponse);
      return true;
    }

    if (msg.type === 'GCA_INJECT_PAYLOAD') {
      (async () => {
        const ok = await injectIntoGeminiEditor(msg.images || [], msg.markdown || '');
        if (ok) {
          showToast(`已从 PDF 工作台接收 ${(msg.images || []).length} 张标注图与批注清单！`, 4500);
          sendResponse({ ok: true });
        } else {
          sendResponse({ ok: false, error: '未在 Gemini 页面找到输入框，请先进入一个对话界面。' });
        }
      })();
      return true;
    }
  });

  // Mount discreet floating dock once DOM is ready
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', mountFabDock);
  } else {
    mountFabDock();
  }
})();
