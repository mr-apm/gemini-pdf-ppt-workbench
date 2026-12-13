/**
 * Cross-Conversation Reference & Handoff Popup via `@@` trigger inside Gemini Editor
 * O(1) prefix detection using window.getSelection(); zero body MutationObservers.
 * 3-Tier Context Routing:
 *  - < 12 KB (or explicit Handoff): inline ClipboardEvent paste
 *  - 12 KB ~ 90 KB: virtual .md File ClipboardEvent paste attachment
 *  - > 90 KB: compact Outline + local archive path for on-demand Hub/MCP retrieval
 */
(() => {
  'use strict';

  if (window.__GCA_VAULT_MENTION_INITIALIZED__) return;
  window.__GCA_VAULT_MENTION_INITIALIZED__ = true;

  let popupEl = null;
  let items = [];
  let totalMatches = 0;
  let activeIndex = 0;
  let currentMatch = null; // { editor, query, triggerLen }
  let debounceTimer = null;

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

  function getHelper() {
    return window.__GCA_EDITOR_HELPER__ || null;
  }

  function detectMentionAtCaret(editor) {
    if (!editor) return null;
    if (editor.tagName === 'TEXTAREA') {
      const pos = editor.selectionStart ?? editor.value.length;
      const before = editor.value.slice(Math.max(0, pos - 48), pos);
      const m = before.match(/(?:^|\s)(@@([^\s@]{0,36}))$/);
      if (!m) return null;
      return { editor, rawToken: m[1], query: m[2] || '', isTextarea: true };
    }

    const sel = window.getSelection();
    if (!sel || !sel.rangeCount || !sel.isCollapsed) return null;
    const range = sel.getRangeAt(0);
    if (!editor.contains(range.startContainer)) return null;

    if (range.startContainer.nodeType !== Node.TEXT_NODE) return null;
    const text = range.startContainer.nodeValue || '';
    const offset = range.startOffset;
    const slice = text.slice(Math.max(0, offset - 48), offset);
    const m = slice.match(/(?:^|\s)(@@([^\s@]{0,36}))$/);
    if (!m) return null;

    return {
      editor,
      node: range.startContainer,
      endOffset: offset,
      startOffset: offset - m[1].length,
      rawToken: m[1],
      query: m[2] || '',
      isTextarea: false
    };
  }

  function removeMatchedToken(match) {
    if (!match || !match.editor) return;
    if (match.isTextarea) {
      const ta = match.editor;
      const pos = ta.selectionStart ?? ta.value.length;
      const start = Math.max(0, pos - match.rawToken.length);
      ta.value = ta.value.slice(0, start) + ta.value.slice(pos);
      ta.selectionStart = ta.selectionEnd = start;
      ta.dispatchEvent(new Event('input', { bubbles: true }));
      return;
    }

    try {
      const sel = window.getSelection();
      const range = document.createRange();
      range.setStart(match.node, match.startOffset);
      range.setEnd(match.node, match.endOffset);
      sel.removeAllRanges();
      sel.addRange(range);
      document.execCommand('delete', false);
    } catch {}
  }

  function ensurePopup() {
    if (popupEl) return popupEl;
    popupEl = document.createElement('div');
    popupEl.id = 'gca-mention-popup';
    popupEl.style.display = 'none';
    document.body.appendChild(popupEl);

    document.addEventListener('click', (e) => {
      if (!popupEl || popupEl.style.display === 'none') return;
      if (!popupEl.contains(e.target)) hidePopup();
    });
    return popupEl;
  }

  function hidePopup() {
    if (popupEl) popupEl.style.display = 'none';
    items = [];
    totalMatches = 0;
    currentMatch = null;
  }

  function esc(s) {
    return String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }

  function positionPopup(editor) {
    const pop = ensurePopup();
    const r = editor.getBoundingClientRect();
    const w = Math.min(440, Math.max(320, r.width * 0.72));
    pop.style.width = `${Math.round(w)}px`;
    const h = pop.offsetHeight || 220;
    const left = Math.max(12, Math.min(window.innerWidth - w - 12, r.left));
    const top = Math.max(12, r.top - h - 10);
    pop.style.left = `${Math.round(left)}px`;
    pop.style.top = `${Math.round(top)}px`;
  }

  async function injectSelection(chatItem, modeChoice = 'auto') {
    const match = currentMatch;
    hidePopup();
    if (!chatItem) return;

    const helper = getHelper();
    const editor = match?.editor || helper?.findGeminiEditor();
    if (!editor || !helper) return;

    removeMatchedToken(match);
    editor.focus();

    if (modeChoice === 'handoff') {
      const res = await sendCompanion('GCA_COMPANION_VAULT', {
        action: 'get',
        chatId: chatItem.chatId,
        mode: 'handoff'
      });
      if (res?.ok && res.handoffMarkdown) {
        await helper.pasteTextToEditor(editor, `${res.handoffMarkdown}\n`);
      }
      return;
    }

    const res = await sendCompanion('GCA_COMPANION_VAULT', {
      action: 'get',
      chatId: chatItem.chatId,
      mode: 'full',
      maxChars: 120000
    });
    if (!res?.ok) return;

    const bytes = Number(res.byteSize || new Blob([res.markdown || '']).size);
    if (bytes <= 12 * 1024) {
      await helper.pasteTextToEditor(editor, `${res.markdown}\n`);
      return;
    }

    if (bytes <= 90 * 1024) {
      const safeTitle = (chatItem.title || chatItem.chatId).replace(/[\\/:*?"<>|]/g, '_').slice(0, 48);
      const blob = new Blob([res.markdown || ''], { type: 'text/markdown;charset=utf-8' });
      const file = new File([blob], `${safeTitle}.md`, { type: 'text/markdown' });
      await helper.pasteFilesToEditor(editor, [file]);
      await helper.pasteTextToEditor(editor, `（已附加历史对话《${chatItem.title || chatItem.chatId}》完整记录，约 ${Math.round(bytes / 1024)}KB） `);
      return;
    }

    // >90KB -> Tier 3 compact outline + on-demand path
    const outRes = await sendCompanion('GCA_COMPANION_VAULT', {
      action: 'get',
      chatId: chatItem.chatId,
      mode: 'outline'
    });
    const text = outRes?.ok
      ? `${outRes.outlineMarkdown}\n\n（该对话超过 90KB，已仅注入大纲；如需检索细节请调用 vault_lookup 或读取 \`${outRes.filePath}\`）\n`
      : `参考历史对话: ${chatItem.title} (\`${res.filePath}\`)\n`;
    await helper.pasteTextToEditor(editor, text);
  }

  function updateActiveRow(scrollIntoView = false) {
    if (!popupEl) return;
    const rows = popupEl.querySelectorAll('.gca-mp-item');
    rows.forEach((el, i) => {
      const isAct = i === activeIndex;
      el.classList.toggle('is-active', isAct);
      if (isAct && scrollIntoView) {
        try { el.scrollIntoView({ block: 'nearest' }); } catch {}
      }
    });
  }

  function renderPopup() {
    const pop = ensurePopup();
    if (!items.length) {
      pop.innerHTML = `<div class="gca-mp-head">@@ 跨对话记忆引用</div><div class="gca-mp-empty">暂无匹配的本地存档对话（或 Companion Bridge 未运行）</div>`;
      pop.style.display = 'block';
      if (currentMatch?.editor) positionPopup(currentMatch.editor);
      return;
    }

    const rowsHtml = items
      .map((c, idx) => {
        const sizeHint = c.totalChars > 90000 ? '大纲+按需检索' : c.totalChars > 12000 ? '虚拟 .md 附件' : '直接内联引用';
        return `
          <div class="gca-mp-item ${idx === activeIndex ? 'is-active' : ''}" data-idx="${idx}">
            <div class="gca-mp-row-top">
              <span class="gca-mp-title">${esc(c.title || c.chatId)}</span>
              <span class="gca-mp-tag">${c.turnCount || 0} 条 · ${sizeHint}</span>
            </div>
            <div class="gca-mp-snip">${esc(c.snippet || c.summary || '')}</div>
            <div class="gca-mp-btns">
              <button type="button" data-inject="auto" data-idx="${idx}">引用记录 (Enter)</button>
              <button type="button" data-inject="handoff" data-idx="${idx}">仅注入 Handoff</button>
            </div>
          </div>`;
      })
      .join('');

    const countLabel = totalMatches > items.length
      ? `显示 ${items.length}/${totalMatches} 条`
      : `共 ${items.length} 条`;

    pop.innerHTML = `<div class="gca-mp-head"><span>@@ 跨对话记忆引用（${countLabel} · ↑↓选择 · Enter插入 · Esc关闭）</span></div><div class="gca-mp-list">${rowsHtml}</div>`;
    pop.style.display = 'block';
    if (currentMatch?.editor) positionPopup(currentMatch.editor);

    pop.querySelectorAll('button[data-inject]').forEach((btn) => {
      btn.addEventListener('mousedown', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const idx = Number(btn.getAttribute('data-idx'));
        const mode = btn.getAttribute('data-inject');
        injectSelection(items[idx], mode);
      });
    });

    pop.querySelectorAll('.gca-mp-item').forEach((row) => {
      row.addEventListener('mouseenter', () => {
        activeIndex = Number(row.getAttribute('data-idx'));
        updateActiveRow(false);
      });
    });
  }

  async function refreshMatches(match) {
    currentMatch = match;
    const res = await sendCompanion('GCA_COMPANION_VAULT', {
      action: 'search',
      query: match.query || '',
      limit: 200
    });
    if (!currentMatch) return;
    items = res?.ok ? (res.chats || []) : [];
    totalMatches = res?.ok ? Number(res.total || items.length) : 0;
    activeIndex = 0;
    renderPopup();
  }

  document.addEventListener('input', (e) => {
    const helper = getHelper();
    const editor = helper?.findGeminiEditor();
    if (!editor || (!editor.contains(e.target) && e.target !== editor)) return;
    const match = detectMentionAtCaret(editor);
    if (!match) {
      if (popupEl && popupEl.style.display !== 'none') hidePopup();
      return;
    }
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => refreshMatches(match), 120);
  }, true);

  document.addEventListener('keydown', (e) => {
    if (!popupEl || popupEl.style.display === 'none' || !items.length) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      hidePopup();
      return;
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      e.stopPropagation();
      activeIndex = (activeIndex + 1) % items.length;
      updateActiveRow(true);
      return;
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      e.stopPropagation();
      activeIndex = (activeIndex - 1 + items.length) % items.length;
      updateActiveRow(true);
      return;
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      e.stopPropagation();
      injectSelection(items[activeIndex], 'auto');
    }
  }, true);
})();
