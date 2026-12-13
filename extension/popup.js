// popup.js (v1.1.0)
document.addEventListener('DOMContentLoaded', () => {
  const btnCanvas = document.getElementById('btn-canvas-mode');
  const btnDirectImport = document.getElementById('btn-direct-import');
  const btnPdf = document.getElementById('btn-pdf-mode');
  const statusMsg = document.getElementById('status-msg');

  // Mode 2 (Local): directly open blank workbench
  btnPdf.addEventListener('click', async () => {
    try {
      const url = chrome.runtime.getURL('annotator.html');
      await chrome.tabs.create({ url, active: true });
      window.close();
    } catch (err) {
      statusMsg.textContent = `打开工作台失败：${err && err.message ? err.message : err}`;
    }
  });

  chrome.tabs
    .query({ active: true, currentWindow: true })
    .then(([tab]) => {
      const isGemini = !!(tab && tab.url && (tab.url.startsWith('https://gemini.google.com/') || tab.url.startsWith('https://share.gemini.google/')));

      if (!isGemini) {
        btnCanvas.classList.add('disabled');
        btnDirectImport.classList.add('disabled');
        statusMsg.textContent = '提示：当前不在 gemini.google.com，可先打开空白工作台，或切回 Gemini 页面直连文档。';
      }

      btnCanvas.addEventListener('click', () => {
        if (!isGemini) {
          statusMsg.textContent = '请先切换到 gemini.google.com 标签页再启用模式一。';
          return;
        }
        chrome.tabs.sendMessage(tab.id, { type: 'GCA_TOGGLE_OVERLAY' }, () => {
          if (chrome.runtime.lastError) {
            statusMsg.textContent = '请先按 F5 刷新一下 Gemini 页面，让插件脚本生效。';
          } else {
            window.close();
          }
        });
      });

      btnDirectImport.addEventListener('click', () => {
        if (!isGemini) {
          statusMsg.textContent = '请先切换到打开了文档/PPT 预览的 Gemini 标签页。';
          return;
        }
        statusMsg.textContent = '正在直连提取当前 Gemini 预览文档...';
        chrome.runtime.sendMessage({ type: 'GCA_IMPORT_FROM_GEMINI', tabId: tab.id }, (resp) => {
          if (chrome.runtime.lastError) {
            statusMsg.textContent = `接入失败：${chrome.runtime.lastError.message}`;
            return;
          }
          if (!resp || !resp.ok) {
            statusMsg.textContent = resp && resp.error ? resp.error : '未能提取到文档，请确认右侧已打开预览。';
          } else {
            window.close();
          }
        });
      });
    })
    .catch((err) => {
      statusMsg.textContent = `读取当前标签页失败：${err && err.message ? err.message : err}`;
    });

  // Mode 3: Local right-click silent upload bridge status & preferences
  const gluBadge = document.getElementById('glu-badge');
  const gluAppendNote = document.getElementById('glu-append-note');
  const gluAutoSend = document.getElementById('glu-auto-send');
  const gluLastLog = document.getElementById('glu-last-log');

  if (gluBadge && gluAppendNote && gluAutoSend && gluLastLog) {
    chrome.runtime.sendMessage({ type: 'GLU_GET_STATE' }, (state) => {
      if (chrome.runtime.lastError || !state) return;
      const online = Boolean(state.gluBridgeOnline);
      gluBadge.textContent = online ? '已连接' : '待机中';
      gluBadge.className = 'badge ' + (online ? 'badge-green' : 'badge-amber');
      gluAppendNote.checked = state.gluAppendPathNote !== false;
      gluAutoSend.checked = Boolean(state.gluAutoSend);

      const last = state.gluLastStatus;
      if (!last) {
        gluLastLog.textContent = '尚无后台上传记录。右键任意文件选择「上传 Gemini」即可测试。';
      } else {
        const t = new Date(last.time).toLocaleTimeString();
        const files = (last.files || []).join('、');
        if (last.ok) {
          gluLastLog.innerHTML = `<span class="glu-ok">✓ 最近成功（${t}）</span><br/>文件：${files}（${last.method || 'auto'}）`;
        } else {
          gluLastLog.innerHTML = `<span class="glu-err">✕ 最近失败（${t}）</span><br/>文件：${files}<br/>原因：${last.error || '未知错误'}`;
        }
      }
    });

    gluAppendNote.addEventListener('change', () => {
      chrome.storage.local.set({ gluAppendPathNote: gluAppendNote.checked });
    });
    gluAutoSend.addEventListener('change', () => {
      chrome.storage.local.set({ gluAutoSend: gluAutoSend.checked });
    });
  }

  // Mode 4: Local Master Hub unified controller (127.0.0.1:28796)
  const ghcBadge = document.getElementById('ghc-badge');
  const ghcDotCore = document.getElementById('ghc-dot-core');
  const ghcDotAdmin = document.getElementById('ghc-dot-admin');
  const ghcDotTunnel = document.getElementById('ghc-dot-tunnel');
  const ghcTabsCount = document.getElementById('ghc-tabs-count');
  const ghcBtnAuto = document.getElementById('ghc-btn-auto');
  const ghcBtnHttp2 = document.getElementById('ghc-btn-http2');
  const ghcBtnStop = document.getElementById('ghc-btn-stop');
  const ghcAutoWake = document.getElementById('ghc-auto-wake');
  const ghcAutoStop = document.getElementById('ghc-auto-stop');
  const ghcFoldersToggle = document.getElementById('ghc-folders-toggle');
  const ghcFoldersSummary = document.getElementById('ghc-folders-summary');
  const ghcFoldersArrow = document.getElementById('ghc-folders-arrow');
  const ghcFoldersList = document.getElementById('ghc-folders-list');
  const ghcBtnAdmin = document.getElementById('ghc-btn-admin');
  const ghcBtnConsole = document.getElementById('ghc-btn-console');

  if (ghcBadge && ghcBtnAuto && ghcBtnHttp2 && ghcBtnStop) {
    let foldersOpen = false;
    let pollTimer = null;

    function setControlsDisabled(disabled) {
      [ghcBtnAuto, ghcBtnHttp2, ghcBtnStop, ghcAutoWake, ghcAutoStop, ghcBtnAdmin, ghcBtnConsole].forEach((el) => {
        if (el) el.disabled = disabled;
      });
    }

    function renderFolders(folders) {
      const list = Array.isArray(folders) ? folders : [];
      const onCount = list.filter((f) => f.enabled).length;
      ghcFoldersSummary.textContent = `📂 授权文件夹 (${onCount}/${list.length} 已启用)`;
      ghcFoldersList.innerHTML = '';
      if (list.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'card-desc';
        empty.textContent = '暂无已登记目录，可在终端或 Web 管理台添加。';
        ghcFoldersList.appendChild(empty);
        return;
      }
      list.forEach((f) => {
        const row = document.createElement('div');
        row.className = 'hub-folder-item';

        const pathSpan = document.createElement('span');
        pathSpan.className = 'hub-folder-path';
        pathSpan.title = f.note ? `${f.path}\n${f.note}` : f.path;
        pathSpan.textContent = f.path;

        const sw = document.createElement('label');
        sw.className = 'v-switch';
        const cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.checked = Boolean(f.enabled);
        cb.addEventListener('change', () => {
          chrome.runtime.sendMessage({ type: 'GHC_TOGGLE_FOLDER', path: f.path, enabled: cb.checked }, (resp) => {
            if (resp && resp.ok) renderHubState(resp);
          });
        });
        const sl = document.createElement('span');
        sl.className = 'v-slider';
        sw.appendChild(cb);
        sw.appendChild(sl);

        row.appendChild(pathSpan);
        row.appendChild(sw);
        ghcFoldersList.appendChild(row);
      });
    }

    function renderHubState(st) {
      if (!st || !st.ok) {
        ghcBadge.textContent = '托盘未运行';
        ghcBadge.className = 'badge badge-err';
        ghcDotCore.classList.remove('on');
        ghcDotAdmin.classList.remove('on');
        ghcDotTunnel.classList.remove('on');
        const localTabs = st?.localPresence?.tabCount;
        ghcTabsCount.textContent = typeof localTabs === 'number' ? `Gemini 页面: ${localTabs}` : '请运行 Gemini 工作台';
        setControlsDisabled(true);
        return;
      }

      setControlsDisabled(false);
      ghcDotCore.classList.toggle('on', Boolean(st.core));
      ghcDotAdmin.classList.toggle('on', Boolean(st.admin));
      ghcDotTunnel.classList.toggle('on', Boolean(st.tunnel));

      const protoText = st.protocol === 'http2' ? 'HTTP/2' : 'Auto';
      ghcBtnAuto.classList.toggle('active', st.runningCount === 3 && st.protocol !== 'http2');
      ghcBtnHttp2.classList.toggle('active', st.runningCount === 3 && st.protocol === 'http2');
      ghcBtnStop.disabled = (st.runningCount === 0 && st.phase === 'idle');

      if (st.phase === 'starting') {
        ghcBadge.textContent = `启动中 (${protoText})`;
        ghcBadge.className = 'badge badge-amber';
      } else if (st.phase === 'stopping') {
        ghcBadge.textContent = '停止中...';
        ghcBadge.className = 'badge badge-amber';
      } else if (st.phase === 'countdown') {
        ghcBadge.textContent = `${st.countdownRemaining || 0}s 后自动停服`;
        ghcBadge.className = 'badge badge-amber';
      } else if (st.runningCount === 3) {
        ghcBadge.textContent = `3/3 在线 · ${protoText}`;
        ghcBadge.className = 'badge badge-green';
      } else if (st.runningCount > 0) {
        ghcBadge.textContent = `${st.runningCount}/3 部分在线`;
        ghcBadge.className = 'badge badge-amber';
      } else {
        ghcBadge.textContent = '已停止';
        ghcBadge.className = 'badge badge-blue';
      }

      const tabCnt = typeof st.geminiTabCount === 'number' ? st.geminiTabCount : 0;
      const winCnt = typeof st.geminiWindowCount === 'number' ? st.geminiWindowCount : 0;
      ghcTabsCount.textContent = `Gemini: ${tabCnt} 页 / ${winCnt} 窗`;

      ghcAutoWake.checked = st.autoWake !== false;
      ghcAutoStop.checked = st.autoStop !== false;
      renderFolders(st.folders);
    }

    function refreshHubState() {
      chrome.runtime.sendMessage({ type: 'GHC_GET_STATUS' }, (resp) => {
        if (chrome.runtime.lastError) return;
        renderHubState(resp);
      });
    }

    ghcBtnAuto.addEventListener('click', () => {
      ghcBadge.textContent = '启动中 (Auto)';
      ghcBadge.className = 'badge badge-amber';
      chrome.runtime.sendMessage({ type: 'GHC_START', protocol: 'auto' }, (resp) => {
        if (resp && resp.ok) renderHubState(resp);
      });
    });

    ghcBtnHttp2.addEventListener('click', () => {
      ghcBadge.textContent = '切 HTTP/2 中';
      ghcBadge.className = 'badge badge-amber';
      chrome.runtime.sendMessage({ type: 'GHC_START', protocol: 'http2' }, (resp) => {
        if (resp && resp.ok) renderHubState(resp);
      });
    });

    ghcBtnStop.addEventListener('click', () => {
      ghcBadge.textContent = '停止中...';
      ghcBadge.className = 'badge badge-amber';
      chrome.runtime.sendMessage({ type: 'GHC_STOP' }, (resp) => {
        if (resp && resp.ok) renderHubState(resp);
      });
    });

    ghcAutoWake.addEventListener('change', () => {
      chrome.runtime.sendMessage({ type: 'GHC_SET_SETTINGS', settings: { autoWake: ghcAutoWake.checked } }, (resp) => {
        if (resp && resp.ok) renderHubState(resp);
      });
    });

    ghcAutoStop.addEventListener('change', () => {
      chrome.runtime.sendMessage({ type: 'GHC_SET_SETTINGS', settings: { autoStop: ghcAutoStop.checked } }, (resp) => {
        if (resp && resp.ok) renderHubState(resp);
      });
    });

    ghcFoldersToggle.addEventListener('click', () => {
      foldersOpen = !foldersOpen;
      ghcFoldersList.classList.toggle('open', foldersOpen);
      ghcFoldersArrow.textContent = foldersOpen ? '▾' : '▸';
    });

    ghcBtnAdmin.addEventListener('click', () => {
      chrome.runtime.sendMessage({ type: 'GHC_OPEN_ADMIN' });
    });

    ghcBtnConsole.addEventListener('click', () => {
      chrome.runtime.sendMessage({ type: 'GHC_OPEN_CONSOLE' });
    });

    refreshHubState();
    pollTimer = setInterval(refreshHubState, 1800);
    window.addEventListener('unload', () => {
      if (pollTimer) clearInterval(pollTimer);
    });
  }

  // Page layout compatibility switches (live-applied in content.js without reload)
  const gcaResetOrb = document.getElementById('gca-reset-orb');
  const gcaSyncVoyagerPill = document.getElementById('gca-sync-voyager-pill');
  if (gcaResetOrb) {
    gcaResetOrb.addEventListener('click', () => {
      chrome.storage.local.remove('gcaOrbPos', () => {
        statusMsg.textContent = '已重置悬浮球到默认位置（可随时按住拖动到任意处）。';
      });
    });
  }
  if (gcaSyncVoyagerPill) {
    chrome.storage.local.get({ gcaSyncVoyagerPill: false }, (res) => {
      if (chrome.runtime.lastError || !res) return;
      gcaSyncVoyagerPill.checked = Boolean(res.gcaSyncVoyagerPill);
    });
    gcaSyncVoyagerPill.addEventListener('change', () => {
      chrome.storage.local.set({ gcaSyncVoyagerPill: gcaSyncVoyagerPill.checked });
    });
  }

  // Compact composer & inserted image height live sliders (v1.3.3)
  const gcaCompactCb = document.getElementById('gca-compact-composer');
  const gcaInlineCb = document.getElementById('gca-inline-composer');
  const gcaCompactSliders = document.getElementById('gca-compact-sliders');
  const gcaMinH = document.getElementById('gca-min-h');
  const gcaMinHVal = document.getElementById('gca-min-h-val');
  const gcaMaxH = document.getElementById('gca-max-h');
  const gcaMaxHVal = document.getElementById('gca-max-h-val');
  const gcaImgSize = document.getElementById('gca-img-size');
  const gcaImgSizeVal = document.getElementById('gca-img-size-val');

  if (gcaCompactCb && gcaMinH && gcaMaxH && gcaImgSize) {
    function syncSliderUi(enabled, inlineRow, minH, maxH, scalePct) {
      gcaCompactCb.checked = enabled;
      if (gcaInlineCb) gcaInlineCb.checked = inlineRow;
      gcaCompactSliders.classList.toggle('sliders-disabled', !enabled);
      gcaMinH.value = String(minH);
      gcaMinHVal.textContent = `${minH}px`;
      gcaMaxH.value = String(maxH);
      gcaMaxHVal.textContent = `${maxH}px`;
      gcaImgSize.value = String(scalePct);
      gcaImgSizeVal.textContent = `${scalePct}%`;
    }

    chrome.storage.local.get(
      {
        gcaCompactComposer: true,
        gcaInlineComposer: true,
        gcaComposerMinH: 20,
        gcaComposerMaxH: 160,
        gcaAttachmentScale: 60
      },
      (res) => {
        if (chrome.runtime.lastError || !res) return;
        syncSliderUi(
          res.gcaCompactComposer !== false,
          res.gcaInlineComposer !== false,
          Number(res.gcaComposerMinH) || 20,
          Number(res.gcaComposerMaxH) || 160,
          Number(res.gcaAttachmentScale) || 60
        );
      }
    );

    gcaCompactCb.addEventListener('change', () => {
      const on = gcaCompactCb.checked;
      gcaCompactSliders.classList.toggle('sliders-disabled', !on);
      chrome.storage.local.set({ gcaCompactComposer: on });
    });

    if (gcaInlineCb) {
      gcaInlineCb.addEventListener('change', () => {
        chrome.storage.local.set({ gcaInlineComposer: gcaInlineCb.checked });
      });
    }

    gcaMinH.addEventListener('input', () => {
      const v = Number(gcaMinH.value);
      gcaMinHVal.textContent = `${v}px`;
      chrome.storage.local.set({ gcaComposerMinH: v });
    });

    gcaMaxH.addEventListener('input', () => {
      const v = Number(gcaMaxH.value);
      gcaMaxHVal.textContent = `${v}px`;
      chrome.storage.local.set({ gcaComposerMaxH: v });
    });

    gcaImgSize.addEventListener('input', () => {
      const v = Number(gcaImgSize.value);
      gcaImgSizeVal.textContent = `${v}%`;
      chrome.storage.local.set({ gcaAttachmentScale: v });
    });
  }

  const btnOpenVault = document.getElementById('btn-open-vault');
  const compBadge = document.getElementById('gca-companion-badge');
  if (compBadge) {
    chrome.runtime.sendMessage({ type: 'GCA_COMPANION_HEALTH' }, (res) => {
      if (chrome.runtime.lastError || !res?.ok) {
        compBadge.textContent = '离线';
        compBadge.style.color = '#fca5a5';
        compBadge.style.background = 'rgba(239,68,68,0.16)';
      } else {
        compBadge.textContent = `在线 · ${res.vaultChats || 0} 条存档`;
        compBadge.style.color = '#86efac';
        compBadge.style.background = 'rgba(34,197,94,0.16)';
      }
    });
  }
  const btnToggleSidebar = document.getElementById('btn-toggle-sidebar');
  if (btnToggleSidebar) {
    btnToggleSidebar.addEventListener('click', () => {
      chrome.runtime.sendMessage({ type: 'GCA_COMPANION_TOGGLE_SIDEBAR', tab: 'vault' }, () => window.close());
    });
  }
  if (btnOpenVault) {
    btnOpenVault.addEventListener('click', () => {
      chrome.runtime.sendMessage({ type: 'GCA_COMPANION_OPEN_VAULT' }, () => window.close());
    });
  }
});
