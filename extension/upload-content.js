// upload-content.js - Silent background file injector for Gemini Web (isolated from GCA content.js)
(() => {
  if (window.__geminiLocalUploaderContentLoaded) return;
  window.__geminiLocalUploaderContentLoaded = true;

  function sendKeepAlive() {
    try {
      chrome.runtime.sendMessage({ type: "GLU_PING" }, () => {
        void chrome.runtime.lastError;
      });
    } catch {}
  }
  sendKeepAlive();
  setInterval(sendKeepAlive, 20000);

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  function base64ToFile(base64, name, mimeType) {
    const binStr = atob(base64);
    const len = binStr.length;
    const bytes = new Uint8Array(len);
    for (let i = 0; i < len; i++) {
      bytes[i] = binStr.charCodeAt(i);
    }
    return new File([bytes], name, {
      type: mimeType || "application/octet-stream",
      lastModified: Date.now()
    });
  }

  function findEditor() {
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
    // Prefer visible editor first; fall back to first matched node even if window is minimized
    for (const sel of selectors) {
      const el = document.querySelector(sel);
      if (el && el.offsetParent !== null) return el;
    }
    for (const sel of selectors) {
      const el = document.querySelector(sel);
      if (el) return el;
    }
    return null;
  }

  function findDropzone(editor) {
    return (
      document.querySelector("xap-attachments-dropzone") ||
      document.querySelector("input-area-v2") ||
      editor?.closest("input-area-v2") ||
      editor?.closest(".input-area-container") ||
      editor?.closest("form") ||
      editor?.parentElement ||
      document.body
    );
  }

  function countAttachments() {
    const container =
      document.querySelector("input-area-v2") ||
      document.querySelector(".input-area-container") ||
      document.body;
    const selectors = [
      "uploader-file-preview",
      "file-preview",
      ".file-preview-container",
      ".attachment-preview",
      'button[aria-label*="移除"]',
      'button[aria-label*="删除"]',
      'button[aria-label*="Remove"]',
      'button[aria-label*="Cancel"]',
      'button[aria-label*="取消"]',
      '[data-test-id*="file-preview"]',
      '[data-test-id*="cancel-upload"]'
    ];
    let total = 0;
    for (const sel of selectors) {
      total += container.querySelectorAll(sel).length;
    }
    return total;
  }

  function buildDataTransfer(files) {
    const dt = new DataTransfer();
    for (const f of files) {
      dt.items.add(f);
    }
    return dt;
  }

  async function tryPasteAttach(editor, files, beforeCount) {
    if (!editor) return false;
    try { editor.focus({ preventScroll: true }); } catch {}
    // Dispatch per-file paste (proven reliable on Gemini Web Quill editor)
    for (const file of files) {
      const dt = buildDataTransfer([file]);
      const evt = new ClipboardEvent("paste", {
        clipboardData: dt,
        bubbles: true,
        cancelable: true
      });
      editor.dispatchEvent(evt);
      await sleep(200);
    }
    for (let i = 0; i < 6; i++) {
      await sleep(180);
      if (countAttachments() > beforeCount) return true;
    }
    return false;
  }

  async function tryDropAttach(dropzone, editor, files, beforeCount) {
    const targets = [dropzone, editor].filter(Boolean);
    for (const target of targets) {
      const dt = buildDataTransfer(files);
      for (const type of ["dragenter", "dragover", "drop"]) {
        const evt = new DragEvent(type, {
          dataTransfer: dt,
          bubbles: true,
          cancelable: true
        });
        target.dispatchEvent(evt);
        await sleep(60);
      }
      for (let i = 0; i < 6; i++) {
        await sleep(180);
        if (countAttachments() > beforeCount) return true;
      }
    }
    return false;
  }

  async function tryHiddenInputAttach(files, beforeCount) {
    const inputs = [...document.querySelectorAll('input[type="file"]')];
    for (const input of inputs) {
      try {
        const dt = buildDataTransfer(files);
        input.files = dt.files;
        input.dispatchEvent(new Event("input", { bubbles: true }));
        input.dispatchEvent(new Event("change", { bubbles: true }));
        for (let i = 0; i < 6; i++) {
          await sleep(180);
          if (countAttachments() > beforeCount) return true;
        }
      } catch {}
    }
    return false;
  }

  function appendNoteToEditor(editor, noteText) {
    if (!editor || !noteText) return;
    const trimmedExisting = (editor.textContent || "").trim();
    const lines = noteText.replace(/\r\n/g, "\n").split("\n");

    if (editor.tagName === "TEXTAREA") {
      editor.value = (editor.value ? editor.value + "\n" : "") + noteText;
      editor.dispatchEvent(new Event("input", { bubbles: true }));
      return;
    }

    try {
      editor.focus({ preventScroll: true });
      const sel = window.getSelection();
      const range = document.createRange();
      range.selectNodeContents(editor);
      range.collapse(false);
      sel.removeAllRanges();
      sel.addRange(range);

      const prefix = trimmedExisting.length > 0 ? "\n" : "";
      const inserted = document.execCommand("insertText", false, prefix + noteText);
      if (inserted) {
        editor.dispatchEvent(new Event("input", { bubbles: true }));
        return;
      }
    } catch {}

    if (trimmedExisting.length === 0) {
      editor.innerHTML = "";
    }
    for (const line of lines) {
      const p = document.createElement("p");
      if (line.length === 0) {
        p.appendChild(document.createElement("br"));
      } else {
        p.textContent = line;
      }
      editor.appendChild(p);
    }
    editor.classList.remove("ql-blank");
    editor.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: noteText }));
  }

  async function maybeAutoSend() {
    for (let i = 0; i < 40; i++) {
      const stopBtn = document.querySelector('button[aria-label*="停止"], button[aria-label*="Stop"]');
      const progress = document.querySelector('input-area-v2 mat-progress-bar, input-area-v2 [role="progressbar"]');
      if (!stopBtn && !progress) {
        const sendBtn = document.querySelector('button[aria-label="发送"], button[aria-label="Send message"], button[aria-label*="发送"]:not([aria-disabled="true"])');
        if (sendBtn && !sendBtn.disabled && sendBtn.getAttribute("aria-disabled") !== "true") {
          sendBtn.click();
          return true;
        }
      }
      await sleep(500);
    }
    return false;
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg?.type !== "GLU_INJECT_FILES") return false;

    (async () => {
      const editor = findEditor();
      if (!editor) {
        sendResponse({ ok: false, error: "未在当前 Gemini 页面找到输入框" });
        return;
      }

      const files = (msg.files || []).map((f) => base64ToFile(f.base64, f.name, f.mimeType));
      if (files.length === 0) {
        sendResponse({ ok: false, error: "待上传文件列表为空" });
        return;
      }

      const dropzone = findDropzone(editor);
      const beforeCount = countAttachments();
      let method = "";

      if (await tryPasteAttach(editor, files, beforeCount)) {
        method = "paste";
      } else if (await tryDropAttach(dropzone, editor, files, beforeCount)) {
        method = "drop";
      } else if (await tryHiddenInputAttach(files, beforeCount)) {
        method = "file-input";
      } else {
        method = "dispatched-unverified";
      }

      if (msg.noteText) {
        await sleep(250);
        appendNoteToEditor(editor, msg.noteText);
      }

      let sent = false;
      if (msg.autoSend) {
        await sleep(600);
        sent = await maybeAutoSend();
      }

      sendResponse({ ok: true, method, sent });
    })().catch((err) => {
      sendResponse({ ok: false, error: err?.message || String(err) });
    });

    return true;
  });
})();
