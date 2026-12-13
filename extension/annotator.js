// annotator.js - Mode 2: Multi-page PDF / Slide-Image Cross-Page Annotator Workbench
(function () {
  'use strict';

  pdfjsLib.GlobalWorkerOptions.workerSrc = chrome.runtime.getURL('lib/pdf.worker.min.js');

  // State
  let docType = null; // 'pdf' | 'images'
  let docTitle = 'document';
  let pdfDoc = null;
  let imagePages = []; // [{ name, img, width, height }]
  let pageCount = 0;
  let zoomScale = 1.0;

  // Annotations stored in normalized [0..1] coordinates per page
  // { id, pageNum (1-based), nx, ny, nw, nh, comment }
  let annotations = [];
  let nextAnnId = 1;

  // DOM refs
  const fileInput = document.getElementById('file-input');
  const stageWrap = document.getElementById('stage-wrap');
  const dropzone = document.getElementById('dropzone');
  const pagesContainer = document.getElementById('pages-container');
  const pageListEl = document.getElementById('page-list');
  const pageCountBadge = document.getElementById('page-count-badge');
  const docNameEl = document.getElementById('doc-name');
  const zoomLabel = document.getElementById('zoom-label');
  const commentListEl = document.getElementById('comment-list');
  const totalAnnBadge = document.getElementById('total-ann-badge');
  const promptPrefixEl = document.getElementById('prompt-prefix');

  const btnZoomIn = document.getElementById('btn-zoom-in');
  const btnZoomOut = document.getElementById('btn-zoom-out');
  const btnCopyMd = document.getElementById('btn-copy-md');
  const btnExportZip = document.getElementById('btn-export-zip');
  const btnSendGemini = document.getElementById('btn-send-gemini');
  const btnClearAll = document.getElementById('btn-clear-all');
  const btnImportGemini = document.getElementById('btn-import-gemini');
  const btnDropImportGemini = document.getElementById('btn-drop-import-gemini');

  const popoverEl = document.getElementById('ann-popover');
  const popTitle = document.getElementById('pop-title');
  const popTextarea = document.getElementById('pop-textarea');
  const popSave = document.getElementById('pop-save');
  const popCancel = document.getElementById('pop-cancel');
  const popDel = document.getElementById('pop-del');
  const popRedraw = document.getElementById('pop-redraw');
  const toastEl = document.getElementById('toast');

  let activePopoverAnn = null;
  let activePopoverIsNew = false;
  let selectedAnnId = null;
  let redrawTargetAnnId = null;
  let toastTimer = null;

  // Resizable Dual-Tab & PPT Layout Sample Library State (v1.5.7)
  const sidebarEl = document.getElementById('comment-sidebar');
  const sidebarResizerEl = document.getElementById('sidebar-resizer');
  const tabBtnAnnotations = document.getElementById('tab-btn-annotations');
  const tabBtnLayouts = document.getElementById('tab-btn-layouts');
  const panelAnnotations = document.getElementById('panel-annotations');
  const panelLayouts = document.getElementById('panel-layouts');
  const layoutCountBadge = document.getElementById('layout-count-badge');
  const layoutCategorySelect = document.getElementById('layout-category-select');
  const layoutRefreshBtn = document.getElementById('layout-refresh-btn');
  const layoutSearchInput = document.getElementById('layout-search-input');
  const layoutTargetHint = document.getElementById('layout-target-hint');
  const layoutGridWrap = document.getElementById('layout-grid-wrap');
  const layoutGrid = document.getElementById('layout-grid');
  const layoutStateBox = document.getElementById('layout-state-box');
  const layoutLightbox = document.getElementById('layout-lightbox');
  const lightboxTitle = document.getElementById('lightbox-title');
  const lightboxCat = document.getElementById('lightbox-cat');
  const lightboxCounter = document.getElementById('lightbox-counter');
  const lightboxPrev = document.getElementById('lightbox-prev');
  const lightboxNext = document.getElementById('lightbox-next');
  const lightboxClose = document.getElementById('lightbox-close');
  const lightboxLoading = document.getElementById('lightbox-loading');
  const lightboxImg = document.getElementById('lightbox-img');
  const lightboxStars = document.getElementById('lightbox-stars');
  const lightboxInsertBtn = document.getElementById('lightbox-insert-btn');

  // Live Watch & Ghost Overlay State (v1.4.0)
  let companionCfg = { url: 'http://127.0.0.1:28797', token: '' };
  let liveProjectId = '';
  let liveSourcePath = '';
  let liveManifest = null;
  let liveGhostState = { items: [] };
  let liveChangedPages = new Set();
  let liveShowGhost = true;
  let liveSse = null;

  const btnBindLive = document.getElementById('btn-bind-live');
  const liveStatusPill = document.getElementById('live-status-pill');
  const btnToggleGhost = document.getElementById('btn-toggle-ghost');
  const popRefStrip = document.getElementById('pop-ref-strip');
  const popRefThumbs = document.getElementById('pop-ref-thumbs');
  const popRefBtn = document.getElementById('pop-ref-btn');
  const popRefFile = document.getElementById('pop-ref-file');

  const liveModal = document.getElementById('live-bind-modal');
  const liveModalClose = document.getElementById('live-modal-close');
  const liveSourceInput = document.getElementById('live-source-path');
  const liveModalBind = document.getElementById('live-modal-bind');
  const liveModalRenderNow = document.getElementById('live-modal-render-now');
  const liveModalUnbind = document.getElementById('live-modal-unbind');
  const liveRecentList = document.getElementById('live-recent-list');

  function showToast(msg, duration = 3400) {
    toastEl.textContent = msg;
    toastEl.style.display = 'block';
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toastEl.style.display = 'none';
    }, duration);
  }

  // ---------------------------------------------------------------------------
  // File loading (PDF or multiple images)
  // ---------------------------------------------------------------------------
  fileInput.addEventListener('change', (e) => {
    if (e.target.files && e.target.files.length > 0) {
      handleFiles(Array.from(e.target.files));
      fileInput.value = '';
    }
  });

  stageWrap.addEventListener('dragover', (e) => {
    e.preventDefault();
    stageWrap.classList.add('drag-over');
  });

  stageWrap.addEventListener('dragleave', () => {
    stageWrap.classList.remove('drag-over');
  });

  stageWrap.addEventListener('drop', (e) => {
    e.preventDefault();
    stageWrap.classList.remove('drag-over');
    if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      handleFiles(Array.from(e.dataTransfer.files));
    }
  });

  async function handleFiles(files) {
    const officeFile = files.find((f) => /\.(pptx|ppt|docx|doc)$/i.test(f.name || ''));
    if (officeFile) {
      await loadOfficeFile(officeFile);
      return;
    }

    const pdfFile = files.find((f) => f.type === 'application/pdf' || f.name.toLowerCase().endsWith('.pdf'));
    if (pdfFile) {
      await loadPdfFile(pdfFile);
      return;
    }

    const imgFiles = files
      .filter((f) => f.type.startsWith('image/'))
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));

    if (imgFiles.length > 0) {
      await loadImageFiles(imgFiles);
      return;
    }

    showToast('请选择 .pptx/.ppt/.docx/.pdf 文件或 .png/.jpg/.webp 图片文件');
  }

  async function loadOfficeFile(file) {
    const bridgeUrl = self.GEMINI_UPLOAD_BRIDGE_URL || 'http://127.0.0.1:28795';
    const bridgeToken = self.GEMINI_UPLOAD_BRIDGE_TOKEN || '';
    try {
      showToast(`正在调用本机 Office 将 ${file.name} 转为高清 PDF，请稍候...`);
      docNameEl.textContent = `转换中：${file.name} ...`;
      const rawBuf = await file.arrayBuffer();
      const resp = await fetch(`${bridgeUrl}/convert-office-to-pdf`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/octet-stream',
          'X-Bridge-Token': bridgeToken,
          'X-File-Name': encodeURIComponent(file.name)
        },
        body: rawBuf
      });
      if (!resp.ok) {
        let detail = `HTTP ${resp.status}`;
        try {
          const j = await resp.json();
          if (j && j.error) detail = j.error;
        } catch (_) {}
        throw new Error(detail);
      }
      const pdfBuf = await resp.arrayBuffer();
      pdfDoc = await pdfjsLib.getDocument({ data: pdfBuf }).promise;
      docType = 'pdf';
      imagePages = [];
      docTitle = file.name.replace(/\.[^.]+$/i, '');
      pageCount = pdfDoc.numPages;
      annotations = [];
      nextAnnId = 1;
      selectedAnnId = null;
      redrawTargetAnnId = null;
      zoomScale = 1.0;
      docNameEl.textContent = `${file.name} → PDF (${pageCount} 页)`;
      await renderDocument();
      showToast(`已转换并加载 ${file.name}（共 ${pageCount} 页），直接拖拽即可框选批注！`);
    } catch (err) {
      console.error(err);
      docNameEl.textContent = '未加载文档 · 离线 pdf.js 引擎';
      const msg = err && err.message ? err.message : String(err);
      if (/Failed to fetch|NetworkError/i.test(msg)) {
        showToast('未连接到本机转换微桥（127.0.0.1:28795），请先运行 start-bridge-silent.vbs 后重试。');
      } else {
        showToast(`Office 转 PDF 加载失败：${msg}`);
      }
    }
  }

  async function loadPdfFile(file) {
    try {
      showToast('正在解析 PDF 文档...');
      const arrayBuffer = await file.arrayBuffer();
      pdfDoc = await pdfjsLib.getDocument({ data: arrayBuffer }).promise;
      docType = 'pdf';
      imagePages = [];
      docTitle = file.name.replace(/\.pdf$/i, '');
      pageCount = pdfDoc.numPages;
      annotations = [];
      nextAnnId = 1;
      selectedAnnId = null;
      redrawTargetAnnId = null;
      zoomScale = 1.0;
      docNameEl.textContent = `${file.name} (${pageCount} 页)`;
      await renderDocument();
      showToast(`已加载 ${file.name}（共 ${pageCount} 页），直接在页面上拖拽即可框选批注`);
    } catch (err) {
      console.error(err);
      showToast(`PDF 加载失败：${err.message || err}`);
    }
  }

  async function loadImageFiles(files) {
    try {
      showToast(`正在加载 ${files.length} 张页面图片...`);
      const loaded = [];
      for (const f of files) {
        const url = URL.createObjectURL(f);
        const img = await new Promise((resolve, reject) => {
          const i = new Image();
          i.onload = () => resolve(i);
          i.onerror = reject;
          i.src = url;
        });
        loaded.push({ name: f.name, img, width: img.naturalWidth, height: img.naturalHeight });
      }
      pdfDoc = null;
      docType = 'images';
      imagePages = loaded;
      docTitle = files.length === 1 ? files[0].name.replace(/\.[^.]+$/, '') : 'slides_batch';
      pageCount = loaded.length;
      annotations = [];
      nextAnnId = 1;
      selectedAnnId = null;
      redrawTargetAnnId = null;
      zoomScale = 1.0;
      docNameEl.textContent = `${docTitle} (${pageCount} 张图片)`;
      await renderDocument();
      showToast(`已加载 ${pageCount} 张图片，直接在页面上拖拽即可框选批注`);
    } catch (err) {
      console.error(err);
      showToast(`图片加载失败：${err.message || err}`);
    }
  }

  // ---------------------------------------------------------------------------
  // Document rendering
  // ---------------------------------------------------------------------------
  async function renderDocument() {
    dropzone.style.display = 'none';
    pagesContainer.style.display = 'flex';
    pagesContainer.innerHTML = '';
    pageCountBadge.textContent = `${pageCount} 页`;
    zoomLabel.textContent = `${Math.round(zoomScale * 100)}%`;

    for (let p = 1; p <= pageCount; p++) {
      const card = document.createElement('div');
      card.className = 'page-card';
      card.id = `page-card-${p}`;

      const label = document.createElement('div');
      label.className = 'page-label';
      const labelTitle = document.createElement('span');
      labelTitle.textContent =
        docType === 'images' ? `第 ${p} 页 · ${(imagePages[p - 1]?.title || imagePages[p - 1]?.name || '')}` : `第 ${p} / ${pageCount} 页`;
      label.appendChild(labelTitle);

      const lintIssues = liveManifest?.pages?.[p - 1]?.lintIssues || [];
      if (lintIssues.length > 0) {
        const chip = document.createElement('span');
        chip.className = 'page-lint-chip';
        chip.textContent = `⚠ ${lintIssues.length} 项版式提醒`;
        chip.title = lintIssues.map((it) => `• ${it.detail}`).join('\n');
        label.appendChild(chip);
      }

      const wrap = document.createElement('div');
      wrap.className = 'page-canvas-wrap';
      wrap.dataset.pageNum = String(p);

      const canvas = document.createElement('canvas');
      wrap.appendChild(canvas);

      const overlay = document.createElement('div');
      overlay.className = 'page-overlay';
      overlay.dataset.pageNum = String(p);
      wrap.appendChild(overlay);

      card.appendChild(label);
      card.appendChild(wrap);
      pagesContainer.appendChild(card);

      await renderPageCanvas(p, canvas, wrap);
      attachDrawHandlers(overlay, p);
    }

    syncUI();
  }

  async function renderPageCanvas(pageNum, canvas, wrap) {
    const baseTargetWidth = 860 * zoomScale;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);

    if (docType === 'pdf') {
      const page = await pdfDoc.getPage(pageNum);
      const rawViewport = page.getViewport({ scale: 1 });
      const fitScale = baseTargetWidth / rawViewport.width;
      const cssViewport = page.getViewport({ scale: fitScale });
      const renderViewport = page.getViewport({ scale: fitScale * dpr });

      canvas.width = Math.round(renderViewport.width);
      canvas.height = Math.round(renderViewport.height);
      canvas.style.width = `${Math.round(cssViewport.width)}px`;
      canvas.style.height = `${Math.round(cssViewport.height)}px`;
      wrap.style.width = `${Math.round(cssViewport.width)}px`;
      wrap.style.height = `${Math.round(cssViewport.height)}px`;

      const ctx = canvas.getContext('2d');
      await page.render({ canvasContext: ctx, viewport: renderViewport }).promise;
    } else if (docType === 'images') {
      const item = imagePages[pageNum - 1];
      const fitScale = Math.min(baseTargetWidth / item.width, 1.5 * zoomScale);
      const cssW = Math.round(item.width * fitScale);
      const cssH = Math.round(item.height * fitScale);

      canvas.width = Math.round(cssW * dpr);
      canvas.height = Math.round(cssH * dpr);
      canvas.style.width = `${cssW}px`;
      canvas.style.height = `${cssH}px`;
      wrap.style.width = `${cssW}px`;
      wrap.style.height = `${cssH}px`;

      const ctx = canvas.getContext('2d');
      ctx.drawImage(item.img, 0, 0, canvas.width, canvas.height);
    }
  }

  // ---------------------------------------------------------------------------
  // Marquee drawing on each page overlay
  // ---------------------------------------------------------------------------
  function attachDrawHandlers(overlay, pageNum) {
    let dragging = null;
    let draftEl = null;

    overlay.addEventListener('mousedown', (e) => {
      if (e.button !== 0 || e.target !== overlay) return;
      closePopover();

      const rect = overlay.getBoundingClientRect();
      const startX = e.clientX - rect.left;
      const startY = e.clientY - rect.top;
      dragging = { startX, startY, curX: startX, curY: startY, rect };

      draftEl = document.createElement('div');
      draftEl.className = 'ann-box draft';
      draftEl.style.left = `${startX}px`;
      draftEl.style.top = `${startY}px`;
      draftEl.style.width = '0px';
      draftEl.style.height = '0px';
      overlay.appendChild(draftEl);

      const onMove = (ev) => {
        if (!dragging) return;
        const cx = Math.max(0, Math.min(dragging.rect.width, ev.clientX - dragging.rect.left));
        const cy = Math.max(0, Math.min(dragging.rect.height, ev.clientY - dragging.rect.top));
        dragging.curX = cx;
        dragging.curY = cy;

        draftEl.style.left = `${Math.min(dragging.startX, cx)}px`;
        draftEl.style.top = `${Math.min(dragging.startY, cy)}px`;
        draftEl.style.width = `${Math.abs(cx - dragging.startX)}px`;
        draftEl.style.height = `${Math.abs(cy - dragging.startY)}px`;
      };

      const onUp = (ev) => {
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
        if (!dragging) return;

        const x = Math.min(dragging.startX, dragging.curX);
        const y = Math.min(dragging.startY, dragging.curY);
        const w = Math.abs(dragging.curX - dragging.startX);
        const h = Math.abs(dragging.curY - dragging.startY);
        const r = dragging.rect;
        dragging = null;

        if (draftEl) {
          draftEl.remove();
          draftEl = null;
        }
        if (w < 10 || h < 10) return;

        if (redrawTargetAnnId !== null) {
          const targetAnn = annotations.find((a) => a.id === redrawTargetAnnId);
          redrawTargetAnnId = null;
          if (targetAnn) {
            targetAnn.pageNum = pageNum;
            targetAnn.nx = x / r.width;
            targetAnn.ny = y / r.height;
            targetAnn.nw = w / r.width;
            targetAnn.nh = h / r.height;
            selectedAnnId = targetAnn.id;
            syncUI();
            showToast(`✓ 已更新第 ${pageNum} 页区域 #${targetAnn.displayNum} 的框选范围`, 2400);
            return;
          }
        }

        const ann = {
          id: nextAnnId++,
          pageNum,
          nx: x / r.width,
          ny: y / r.height,
          nw: w / r.width,
          nh: h / r.height,
          comment: '',
          refImages: []
        };
        selectedAnnId = ann.id;
        annotations.push(ann);
        syncUI();
        openPopover(ann, ev.clientX, ev.clientY, true);
      };

      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
    });
  }

  // ---------------------------------------------------------------------------
  // Sync boxes, left page rail, and right comment sidebar
  // ---------------------------------------------------------------------------
  function getSortedAnnotations() {
    return [...annotations].sort((a, b) => a.pageNum - b.pageNum || a.id - b.id);
  }

  function startRedrawAnnotation(ann) {
    if (!ann) return;
    redrawTargetAnnId = ann.id;
    selectedAnnId = ann.id;
    closePopover();
    syncUI();
    const targetCard = document.getElementById(`page-card-${ann.pageNum}`);
    if (targetCard) targetCard.scrollIntoView({ behavior: 'smooth', block: 'center' });
    showToast(`请在第 ${ann.pageNum} 页上拖拽重画区域 #${ann.displayNum} 的范围（按 ESC 取消）`, 4200);
  }

  function attachBoxTransformHandlers(box, ann, overlay) {
    const dirs = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];
    for (const dir of dirs) {
      const h = document.createElement('div');
      h.className = `ann-handle handle-${dir}`;
      h.dataset.handle = dir;
      h.title = '拖拽调整框选范围';
      h.addEventListener('mousedown', (e) => {
        if (e.button !== 0) return;
        e.stopPropagation();
        e.preventDefault();
        const rect = overlay.getBoundingClientRect();
        if (rect.width < 10 || rect.height < 10) return;

        selectedAnnId = ann.id;
        closePopover();
        box.classList.add('is-selected', 'is-editing-bounds');
        document.body.classList.add('is-editing-ann-box');

        const startX = e.clientX;
        const startY = e.clientY;
        const origLeft = ann.nx;
        const origTop = ann.ny;
        const origRight = ann.nx + ann.nw;
        const origBottom = ann.ny + ann.nh;
        const minW = Math.min(0.2, 16 / rect.width);
        const minH = Math.min(0.2, 16 / rect.height);

        let curLeft = origLeft;
        let curTop = origTop;
        let curRight = origRight;
        let curBottom = origBottom;

        const onMove = (ev) => {
          const dx = (ev.clientX - startX) / rect.width;
          const dy = (ev.clientY - startY) / rect.height;
          let left = origLeft;
          let top = origTop;
          let right = origRight;
          let bottom = origBottom;

          if (dir.includes('w')) {
            left = Math.max(0, Math.min(origRight - minW, origLeft + dx));
          }
          if (dir.includes('e')) {
            right = Math.min(1, Math.max(origLeft + minW, origRight + dx));
          }
          if (dir.includes('n')) {
            top = Math.max(0, Math.min(origBottom - minH, origTop + dy));
          }
          if (dir.includes('s')) {
            bottom = Math.min(1, Math.max(origTop + minH, origBottom + dy));
          }

          curLeft = left;
          curTop = top;
          curRight = right;
          curBottom = bottom;
          box.style.left = `${left * 100}%`;
          box.style.top = `${top * 100}%`;
          box.style.width = `${(right - left) * 100}%`;
          box.style.height = `${(bottom - top) * 100}%`;
        };

        const onUp = () => {
          window.removeEventListener('mousemove', onMove);
          window.removeEventListener('mouseup', onUp);
          box.classList.remove('is-editing-bounds');
          document.body.classList.remove('is-editing-ann-box');
          ann.nx = curLeft;
          ann.ny = curTop;
          ann.nw = curRight - curLeft;
          ann.nh = curBottom - curTop;
          syncUI();
        };

        window.addEventListener('mousemove', onMove);
        window.addEventListener('mouseup', onUp);
      });
      box.appendChild(h);
    }

    box.addEventListener('mousedown', (e) => {
      if (e.button !== 0 || e.target.closest?.('.ann-handle')) return;
      e.stopPropagation();
      const rect = overlay.getBoundingClientRect();
      const startX = e.clientX;
      const startY = e.clientY;
      const origNx = ann.nx;
      const origNy = ann.ny;
      let curNx = origNx;
      let curNy = origNy;
      let moved = false;

      const onMove = (ev) => {
        if (!moved && Math.hypot(ev.clientX - startX, ev.clientY - startY) <= 4) return;
        if (!moved) {
          moved = true;
          selectedAnnId = ann.id;
          closePopover();
          box.classList.add('is-selected', 'is-editing-bounds');
          document.body.classList.add('is-editing-ann-box');
        }
        const dx = (ev.clientX - startX) / Math.max(rect.width, 1);
        const dy = (ev.clientY - startY) / Math.max(rect.height, 1);
        curNx = Math.max(0, Math.min(1 - ann.nw, origNx + dx));
        curNy = Math.max(0, Math.min(1 - ann.nh, origNy + dy));
        box.style.left = `${curNx * 100}%`;
        box.style.top = `${curNy * 100}%`;
      };

      const onUp = (ev) => {
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
        box.classList.remove('is-editing-bounds');
        document.body.classList.remove('is-editing-ann-box');
        if (moved) {
          ann.nx = curNx;
          ann.ny = curNy;
          syncUI();
        } else {
          selectedAnnId = ann.id;
          syncUI();
          openPopover(ann, ev.clientX, ev.clientY, false);
        }
      };

      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
    });
  }

  function syncUI() {
    const sorted = getSortedAnnotations();
    sorted.forEach((ann, idx) => {
      ann.displayNum = idx + 1;
    });

    // 1. Render boxes (active + Ghost Overlay) on each page overlay
    document.querySelectorAll('.page-overlay').forEach((overlay) => {
      const pNum = Number(overlay.dataset.pageNum);
      overlay.querySelectorAll('.ann-box:not(.draft)').forEach((el) => el.remove());

      // 1a. Render Ghost Overlay boxes (35% dashed comparison from prior round)
      if (liveShowGhost && Array.isArray(liveGhostState?.items)) {
        liveGhostState.items
          .filter((g) => Number(g.page) === pNum && g.status !== 'resolved')
          .forEach((g) => {
            const gBox = document.createElement('div');
            gBox.className = 'ann-box is-ghost';
            gBox.style.left = `${Number(g.xPct || 0)}%`;
            gBox.style.top = `${Number(g.yPct || 0)}%`;
            gBox.style.width = `${Number(g.wPct || 0)}%`;
            gBox.style.height = `${Number(g.hPct || 0)}%`;
            gBox.title = `上一轮意见: ${g.comment || ''}`;

            const gBadge = document.createElement('div');
            gBadge.className = 'ann-badge';
            gBadge.textContent = `幽灵 #${g.indexInPage || ''}`;
            gBox.appendChild(gBadge);

            const acts = document.createElement('div');
            acts.className = 'ghost-actions';
            const btnOk = document.createElement('button');
            btnOk.type = 'button';
            btnOk.className = 'btn-ok';
            btnOk.textContent = '✓ 已改好';
            btnOk.addEventListener('click', (ev) => {
              ev.stopPropagation();
              resolveGhostItem(g.id);
            });

            const btnTweak = document.createElement('button');
            btnTweak.type = 'button';
            btnTweak.className = 'btn-tweak';
            btnTweak.textContent = '↻ 仍需微调';
            btnTweak.addEventListener('click', (ev) => {
              ev.stopPropagation();
              promoteGhostToAnnotation(g);
            });

            acts.appendChild(btnOk);
            acts.appendChild(btnTweak);
            gBox.appendChild(acts);
            overlay.appendChild(gBox);
          });
      }

      // 1b. Render current active annotations
      sorted
        .filter((a) => a.pageNum === pNum)
        .forEach((ann) => {
          const box = document.createElement('div');
          const classes = ['ann-box'];
          if (ann.id === selectedAnnId) classes.push('is-selected');
          if (ann.id === redrawTargetAnnId) classes.push('is-redrawing');
          box.className = classes.join(' ');
          box.dataset.annId = String(ann.id);
          box.style.left = `${ann.nx * 100}%`;
          box.style.top = `${ann.ny * 100}%`;
          box.style.width = `${ann.nw * 100}%`;
          box.style.height = `${ann.nh * 100}%`;

          const badge = document.createElement('div');
          badge.className = 'ann-badge';
          badge.textContent = `#${ann.displayNum}${ann.refImages?.length ? ` · 图${ann.refImages.length}` : ''}`;
          box.appendChild(badge);

          attachBoxTransformHandlers(box, ann, overlay);

          overlay.appendChild(box);
        });
    });

    // 2. Render left page rail (with green hot-reload / amber lint/ghost indicator)
    pageListEl.innerHTML = '';
    for (let p = 1; p <= pageCount; p++) {
      const count = sorted.filter((a) => a.pageNum === p).length;
      const hasChanged = liveChangedPages.has(p);
      const hasLintOrGhost =
        (liveManifest?.pages?.[p - 1]?.lintIssues?.length || 0) > 0 ||
        (liveShowGhost && (liveGhostState?.items || []).some((g) => Number(g.page) === p && g.status !== 'resolved'));
      const dotHtml = hasChanged
        ? '<span class="rail-status-dot is-changed" title="本次热重载已更新"></span>'
        : hasLintOrGhost
          ? '<span class="rail-status-dot is-warn" title="存在版式提醒或待验收幽灵框"></span>'
          : '';
      const item = document.createElement('div');
      item.className = `rail-item${count > 0 ? ' has-ann' : ''}`;
      item.innerHTML = `<span>${dotHtml}第 ${p} 页</span>${count > 0 ? `<span class="rail-badge">${count}</span>` : ''}`;
      item.addEventListener('click', () => {
        const target = document.getElementById(`page-card-${p}`);
        if (target) target.scrollIntoView({ behavior: 'smooth', block: 'start' });
      });
      pageListEl.appendChild(item);
    }

    // 3. Render right comment sidebar
    totalAnnBadge.textContent = `${sorted.length} 处`;
    const hasAnn = sorted.length > 0;
    btnCopyMd.disabled = !hasAnn;
    btnExportZip.disabled = !hasAnn;
    btnSendGemini.disabled = !hasAnn;
    btnClearAll.disabled = !hasAnn;

    commentListEl.innerHTML = '';
    if (!hasAnn) {
      commentListEl.innerHTML =
        '<div class="empty-hint">加载文档后，在页面上拖拽画红框，批注会按页汇总显示在这里。</div>';
      updateLayoutTargetHint();
      return;
    }

    if (selectedAnnId !== null && !sorted.some((a) => a.id === selectedAnnId)) {
      selectedAnnId = null;
    }

    sorted.forEach((ann) => {
      const card = document.createElement('div');
      card.className = `comment-card${ann.id === selectedAnnId ? ' is-selected' : ''}`;
      const xp = Math.round(ann.nx * 100);
      const yp = Math.round(ann.ny * 100);
      const wp = Math.round(ann.nw * 100);
      const hp = Math.round(ann.nh * 100);

      card.innerHTML = `
        <div class="comment-card-head">
          <span class="comment-tag">#${ann.displayNum} · 第 ${ann.pageNum} 页</span>
          <span class="comment-coords">${xp}%,${yp}% (${wp}×${hp}%)</span>
        </div>
        <div class="comment-body"></div>
        <div class="comment-actions">
          <button class="redraw" title="重新拖拽画框范围">重画选区</button>
          <button class="edit">编辑</button>
          <button class="del">删除</button>
        </div>
      `;
      card.querySelector('.comment-body').textContent = ann.comment || '（未填写具体意见，点击编辑）';
      if (Array.isArray(ann.refImages) && ann.refImages.length > 0) {
        const thumbsRow = document.createElement('div');
        thumbsRow.className = 'comment-ref-thumbs';
        ann.refImages.forEach((rf, idx) => {
          const t = document.createElement('div');
          t.className = 'comment-ref-thumb';
          const im = document.createElement('img');
          im.src = rf.dataUrl;
          im.title = rf.sampleName ? `参考图 #${idx + 1}: ${rf.sampleName}` : `参考图 #${idx + 1}`;
          const delRef = document.createElement('button');
          delRef.type = 'button';
          delRef.textContent = '×';
          delRef.title = '移除该参考图';
          delRef.addEventListener('click', (ev) => {
            ev.stopPropagation();
            ann.refImages.splice(idx, 1);
            if (activePopoverAnn && activePopoverAnn.id === ann.id) renderPopRefThumbs();
            syncUI();
          });
          t.appendChild(im);
          t.appendChild(delRef);
          thumbsRow.appendChild(t);
        });
        card.querySelector('.comment-actions').before(thumbsRow);
      }

      card.addEventListener('click', () => {
        selectedAnnId = ann.id;
        syncUI();
        const boxEl = document.querySelector(`.ann-box[data-ann-id="${ann.id}"]`);
        if (boxEl) {
          boxEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
          boxEl.classList.add('flash');
          setTimeout(() => boxEl.classList.remove('flash'), 900);
        }
      });

      card.querySelector('.redraw').addEventListener('click', (e) => {
        e.stopPropagation();
        startRedrawAnnotation(ann);
      });

      card.querySelector('.edit').addEventListener('click', (e) => {
        e.stopPropagation();
        selectedAnnId = ann.id;
        const rect = card.getBoundingClientRect();
        openPopover(ann, rect.left - 300, rect.top, false);
      });

      card.querySelector('.del').addEventListener('click', (e) => {
        e.stopPropagation();
        if (selectedAnnId === ann.id) selectedAnnId = null;
        if (redrawTargetAnnId === ann.id) redrawTargetAnnId = null;
        annotations = annotations.filter((a) => a.id !== ann.id);
        closePopover();
        syncUI();
      });

      commentListEl.appendChild(card);
    });
    updateLayoutTargetHint();
  }

  // ---------------------------------------------------------------------------
  // Inline comment popover
  // ---------------------------------------------------------------------------
  function renderPopRefThumbs() {
    if (!popRefThumbs) return;
    popRefThumbs.innerHTML = '';
    const refs = activePopoverAnn?.refImages || [];
    refs.forEach((rf, idx) => {
      const wrap = document.createElement('div');
      wrap.className = 'pop-ref-thumb';
      const img = document.createElement('img');
      img.src = rf.dataUrl;
      img.title = `参考图 #${idx + 1}`;
      const del = document.createElement('button');
      del.type = 'button';
      del.textContent = '×';
      del.addEventListener('click', (e) => {
        e.stopPropagation();
        activePopoverAnn.refImages.splice(idx, 1);
        renderPopRefThumbs();
      });
      wrap.appendChild(img);
      wrap.appendChild(del);
      popRefThumbs.appendChild(wrap);
    });
  }

  function compressRefImageDataUrl(rawDataUrl) {
    return new Promise((resolve, reject) => {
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
      img.src = rawDataUrl;
    });
  }

  function compressRefImageFile(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        compressRefImageDataUrl(reader.result).then(resolve, reject);
      };
      reader.onerror = reject;
      reader.readAsDataURL(file);
    });
  }

  async function appendPopoverRefFiles(fileList) {
    if (!activePopoverAnn) return;
    if (!Array.isArray(activePopoverAnn.refImages)) activePopoverAnn.refImages = [];
    const imgs = Array.from(fileList || []).filter((f) => f && f.type && f.type.startsWith('image/'));
    if (!imgs.length) return;
    for (const f of imgs) {
      try {
        const dataUrl = await compressRefImageFile(f);
        activePopoverAnn.refImages.push({ dataUrl });
      } catch {}
    }
    renderPopRefThumbs();
    showToast(`已添加 ${imgs.length} 张参考图到当前批注`, 2000);
  }

  if (popRefBtn && popRefFile) {
    popRefBtn.addEventListener('click', () => popRefFile.click());
    popRefFile.addEventListener('change', (e) => {
      appendPopoverRefFiles(e.target.files);
      popRefFile.value = '';
    });
  }
  if (popRefStrip) {
    popRefStrip.addEventListener('dragover', (e) => e.preventDefault());
    popRefStrip.addEventListener('drop', (e) => {
      e.preventDefault();
      appendPopoverRefFiles(e.dataTransfer?.files);
    });
  }
  popoverEl.addEventListener('paste', (e) => {
    if (popoverEl.style.display !== 'block' || !activePopoverAnn) return;
    const files = Array.from(e.clipboardData?.files || []).filter((f) => f.type.startsWith('image/'));
    if (files.length > 0) {
      e.preventDefault();
      appendPopoverRefFiles(files);
    }
  });

  function openPopover(ann, clientX, clientY, isNew) {
    activePopoverAnn = ann;
    selectedAnnId = ann.id;
    if (!Array.isArray(ann.refImages)) ann.refImages = [];
    activePopoverIsNew = isNew;
    popTitle.textContent = `第 ${ann.pageNum} 页 · 区域 #${ann.displayNum}`;
    popTextarea.value = ann.comment || '';
    renderPopRefThumbs();

    const left = Math.min(window.innerWidth - 344, Math.max(14, clientX + 12));
    const top = Math.min(window.innerHeight - 280, Math.max(66, clientY - 10));
    popoverEl.style.left = `${left}px`;
    popoverEl.style.top = `${top}px`;
    popoverEl.style.display = 'block';
    popTextarea.focus();
  }

  function closePopover() {
    popoverEl.style.display = 'none';
    activePopoverAnn = null;
  }

  popSave.addEventListener('click', () => {
    if (!activePopoverAnn) return;
    activePopoverAnn.comment = popTextarea.value.trim();
    closePopover();
    syncUI();
  });

  popCancel.addEventListener('click', () => {
    if (activePopoverAnn && activePopoverIsNew && !activePopoverAnn.comment && !(activePopoverAnn.refImages?.length)) {
      if (selectedAnnId === activePopoverAnn.id) selectedAnnId = null;
      annotations = annotations.filter((a) => a.id !== activePopoverAnn.id);
    }
    closePopover();
    syncUI();
  });

  popDel.addEventListener('click', () => {
    if (!activePopoverAnn) return;
    if (selectedAnnId === activePopoverAnn.id) selectedAnnId = null;
    if (redrawTargetAnnId === activePopoverAnn.id) redrawTargetAnnId = null;
    annotations = annotations.filter((a) => a.id !== activePopoverAnn.id);
    closePopover();
    syncUI();
  });

  if (popRedraw) {
    popRedraw.addEventListener('click', () => {
      if (!activePopoverAnn) return;
      startRedrawAnnotation(activePopoverAnn);
    });
  }

  popTextarea.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      popSave.click();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      popCancel.click();
    }
  });

  window.addEventListener('keydown', (e) => {
    if (layoutLightbox && layoutLightbox.style.display === 'flex') {
      if (e.key === 'Escape') {
        e.preventDefault();
        closeLayoutLightbox();
        return;
      }
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        stepLayoutLightbox(-1);
        return;
      }
      if (e.key === 'ArrowRight') {
        e.preventDefault();
        stepLayoutLightbox(1);
        return;
      }
    }
    if (e.key === 'Escape' && redrawTargetAnnId !== null) {
      e.preventDefault();
      redrawTargetAnnId = null;
      syncUI();
      showToast('已取消重画选区', 1800);
      return;
    }
    if (popoverEl.style.display === 'block') return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && annotations.length > 0) {
      e.preventDefault();
      const removed = annotations.pop();
      if (removed && selectedAnnId === removed.id) selectedAnnId = null;
      if (removed && redrawTargetAnnId === removed.id) redrawTargetAnnId = null;
      syncUI();
    }
  });

  // ---------------------------------------------------------------------------
  // Zoom & clear
  // ---------------------------------------------------------------------------
  btnZoomIn.addEventListener('click', async () => {
    if (!docType) return;
    zoomScale = Math.min(2.0, +(zoomScale + 0.15).toFixed(2));
    await renderDocument();
  });

  btnZoomOut.addEventListener('click', async () => {
    if (!docType) return;
    zoomScale = Math.max(0.6, +(zoomScale - 0.15).toFixed(2));
    await renderDocument();
  });

  btnClearAll.addEventListener('click', () => {
    if (annotations.length === 0) return;
    annotations = [];
    nextAnnId = 1;
    selectedAnnId = null;
    closePopover();
    syncUI();
    showToast('已清空全部批注');
  });

  // ---------------------------------------------------------------------------
  // Bake high-DPI annotated page PNGs + build Markdown checklist
  // ---------------------------------------------------------------------------
  function collectRefFilesForExport(sorted) {
    const out = [];
    sorted.forEach((ann) => {
      const pad = String(ann.pageNum).padStart(2, '0');
      (ann.refImages || []).forEach((rf, rIdx) => {
        const refName = `ref_p${pad}_ann${ann.displayNum}_${rIdx + 1}.png`;
        out.push({ ann, refName, dataUrl: rf.dataUrl });
      });
    });
    return out;
  }

  function buildMarkdownReport(includeImageLinks, diskRefPaths = new Map()) {
    const sorted = getSortedAnnotations();
    const prefix = promptPrefixEl.value.trim();
    const lines = [];
    if (prefix) {
      lines.push(prefix, '');
    }
    lines.push(`# 文档批注清单：${docTitle}`, '');
    if (liveSourcePath) {
      lines.push(`- **源文档路径**：\`${liveSourcePath}\` (当前预览版本 v${liveManifest?.version || 1})`, '');
    }

    const byPage = new Map();
    for (const ann of sorted) {
      if (!byPage.has(ann.pageNum)) byPage.set(ann.pageNum, []);
      byPage.get(ann.pageNum).push(ann);
    }

    const legendLines = [];
    for (const [pNum, list] of byPage.entries()) {
      const pad = String(pNum).padStart(2, '0');
      const slideTitle = liveManifest?.pages?.[pNum - 1]?.title;
      lines.push(`## 第 ${pNum} 页${slideTitle ? `：${slideTitle}` : ''}`);
      if (includeImageLinks) {
        lines.push(`- 标注参考图：\`images/page_${pad}_annotated.png\``);
      }
      for (const ann of list) {
        const xp = Math.round(ann.nx * 100);
        const yp = Math.round(ann.ny * 100);
        const wp = Math.round(ann.nw * 100);
        const hp = Math.round(ann.nh * 100);
        const note = ann.comment || '（请检查并优化该红框区域）';
        const refTags = (ann.refImages || []).map((_, rIdx) => {
          const refName = `ref_p${pad}_ann${ann.displayNum}_${rIdx + 1}.png`;
          const diskPath = diskRefPaths.get(refName);
          legendLines.push(
            `- \`${refName}\` → 对应第 ${pNum} 页 **区域 #${ann.displayNum}**${diskPath ? `（本地落盘：\`${diskPath}\`）` : ''}`
          );
          return includeImageLinks ? `refs/${refName}` : refName;
        });
        const refSuffix = refTags.length ? ` [附图参考：${refTags.map((n) => `\`${n}\``).join(', ')}]` : '';
        lines.push(`- **区域 #${ann.displayNum}** (\`x:${xp}%, y:${yp}%, w:${wp}%, h:${hp}%\`)：${note}${refSuffix}`);
      }
      lines.push('');
    }
    if (legendLines.length) {
      lines.push('## 附图图例与对应关系', ...legendLines, '');
    }
    return lines.join('\n');
  }

  async function renderAnnotatedPagePng(pageNum, pageAnns) {
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');

    if (docType === 'pdf') {
      const page = await pdfDoc.getPage(pageNum);
      const viewport = page.getViewport({ scale: 2.0 });
      canvas.width = Math.round(viewport.width);
      canvas.height = Math.round(viewport.height);
      await page.render({ canvasContext: ctx, viewport }).promise;
    } else {
      const item = imagePages[pageNum - 1];
      canvas.width = item.width;
      canvas.height = item.height;
      ctx.drawImage(item.img, 0, 0);
    }

    const W = canvas.width;
    const H = canvas.height;
    const strokeW = Math.max(3, Math.round(W * 0.0032));
    const fontSize = Math.max(16, Math.round(W * 0.017));

    for (const ann of pageAnns) {
      const x = ann.nx * W;
      const y = ann.ny * H;
      const w = ann.nw * W;
      const h = ann.nh * H;

      // Translucent fill + crisp red border
      ctx.fillStyle = 'rgba(239, 68, 68, 0.10)';
      ctx.fillRect(x, y, w, h);
      ctx.strokeStyle = '#ef4444';
      ctx.lineWidth = strokeW;
      ctx.strokeRect(x, y, w, h);

      // Numbered red pill badge at top-left
      const label = `#${ann.displayNum}`;
      ctx.font = `bold ${fontSize}px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
      const textW = ctx.measureText(label).width;
      const padX = Math.round(fontSize * 0.55);
      const badgeW = textW + padX * 2;
      const badgeH = Math.round(fontSize * 1.45);
      const bx = Math.max(2, x);
      const by = Math.max(2, y - badgeH * 0.65);

      ctx.fillStyle = '#ef4444';
      ctx.beginPath();
      ctx.roundRect(bx, by, badgeW, badgeH, badgeH / 2);
      ctx.fill();

      ctx.fillStyle = '#ffffff';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, bx + padX, by + badgeH / 2 + 1);
    }

    return canvas.toDataURL('image/png');
  }

  function dataUrlToUint8Array(dataUrl) {
    const bstr = atob(dataUrl.split(',')[1]);
    const u8 = new Uint8Array(bstr.length);
    for (let i = 0; i < bstr.length; i++) u8[i] = bstr.charCodeAt(i);
    return u8;
  }

  // ---------------------------------------------------------------------------
  // Export actions
  // ---------------------------------------------------------------------------
  btnCopyMd.addEventListener('click', async () => {
    const md = buildMarkdownReport(true);
    await navigator.clipboard.writeText(md);
    showToast('已复制 Markdown 批注清单到剪贴板');
  });

  btnExportZip.addEventListener('click', async () => {
    const sorted = getSortedAnnotations();
    if (sorted.length === 0) return;

    btnExportZip.disabled = true;
    showToast('正在高清渲染带红框页面图并打包 ZIP...');

    try {
      const zip = new MiniZip();
      const md = buildMarkdownReport(true);
      zip.addFile('annotations.md', md);

      const byPage = new Map();
      for (const ann of sorted) {
        if (!byPage.has(ann.pageNum)) byPage.set(ann.pageNum, []);
        byPage.get(ann.pageNum).push(ann);
      }

      for (const [pNum, list] of byPage.entries()) {
        const pad = String(pNum).padStart(2, '0');
        const pngDataUrl = await renderAnnotatedPagePng(pNum, list);
        zip.addFile(`images/page_${pad}_annotated.png`, dataUrlToUint8Array(pngDataUrl));
      }

      const refList = collectRefFilesForExport(sorted);
      for (const rf of refList) {
        zip.addFile(`refs/${rf.refName}`, dataUrlToUint8Array(rf.dataUrl));
      }

      const blob = zip.generateBlob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${docTitle}_annotations.zip`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1500);

      showToast(`导出完成：包含 ${byPage.size} 张标注图${refList.length ? `、${refList.length} 张参考图` : ''}与 annotations.md`);
    } catch (err) {
      console.error(err);
      showToast(`打包失败：${err.message || err}`);
    } finally {
      btnExportZip.disabled = false;
    }
  });

  btnSendGemini.addEventListener('click', async () => {
    const sorted = getSortedAnnotations();
    if (sorted.length === 0) return;

    const byPage = new Map();
    for (const ann of sorted) {
      if (!byPage.has(ann.pageNum)) byPage.set(ann.pageNum, []);
      byPage.get(ann.pageNum).push(ann);
    }

    const refList = collectRefFilesForExport(sorted);
    if (byPage.size > 10) {
      showToast(`当前共有 ${byPage.size} 页含批注，超过 Gemini 单次 10 个附件上限，请先点「导出 ZIP」分批上传`, 5000);
      return;
    }

    btnSendGemini.disabled = true;
    showToast(`正在生成 ${byPage.size} 张标注图${refList.length ? ` + ${refList.length} 张参考图` : ''}并发送到 Gemini...`);

    try {
      const pageImages = [];
      for (const [pNum, list] of byPage.entries()) {
        const pad = String(pNum).padStart(2, '0');
        const dataUrl = await renderAnnotatedPagePng(pNum, list);
        pageImages.push({ name: `page_${pad}_annotated.png`, dataUrl });
      }

      const allAttachments = [
        ...pageImages,
        ...refList.map((r) => ({ name: r.refName, dataUrl: r.dataUrl }))
      ];
      const maxAttach = 10;
      const sendBatch = allAttachments.slice(0, maxAttach);
      const spillRefs = allAttachments.slice(maxAttach);
      const diskRefMap = new Map();

      // Persist Ghost Overlay state & reference images on Companion Bridge if bound
      if (liveProjectId) {
        const subRes = await sendCompanion('GCA_COMPANION_PREVIEW', {
          action: 'submit_annotations',
          projectId: liveProjectId,
          baseVersion: liveManifest?.version || 1,
          annotations: sorted.map((ann) => ({
            id: `ann_${ann.id}`,
            page: ann.pageNum,
            indexInPage: ann.displayNum,
            xPct: Math.round(ann.nx * 1000) / 10,
            yPct: Math.round(ann.ny * 1000) / 10,
            wPct: Math.round(ann.nw * 1000) / 10,
            hPct: Math.round(ann.nh * 1000) / 10,
            comment: ann.comment || '',
            refNames: (ann.refImages || []).map((_, ri) => `ref_p${String(ann.pageNum).padStart(2, '0')}_ann${ann.displayNum}_${ri + 1}.png`)
          })),
          refFiles: refList.map((r) => ({ refName: r.refName, dataUrl: r.dataUrl }))
        });
        if (subRes?.ok) {
          liveGhostState = subRes.ghostState || liveGhostState;
          (subRes.savedRefs || []).forEach((sr) => diskRefMap.set(sr.refName, sr.path));
        }
      }

      // If > 10 total attachments and no disk paths yet, auto-download spillover ZIP
      let extraSpillNote = '';
      if (spillRefs.length > 0) {
        const hasDiskAll = spillRefs.every((sr) => diskRefMap.has(sr.name));
        if (!hasDiskAll) {
          const spillZip = new MiniZip();
          spillRefs.forEach((sr) => spillZip.addFile(sr.name, dataUrlToUint8Array(sr.dataUrl)));
          const sUrl = URL.createObjectURL(spillZip.generateBlob());
          const a = document.createElement('a');
          a.href = sUrl;
          a.download = `${docTitle}_extra_refs.zip`;
          document.body.appendChild(a);
          a.click();
          a.remove();
          setTimeout(() => URL.revokeObjectURL(sUrl), 1500);
          extraSpillNote = `\n\n> 注：因附件总数超过 10 个，超出部分的 ${spillRefs.length} 张参考图已打包下载为 \`${docTitle}_extra_refs.zip\`。`;
        } else {
          extraSpillNote = `\n\n> 注：超出 10 个附件上限的 ${spillRefs.length} 张参考图已保存至本地 \`refs/\` 目录，见上方附图图例中的本地路径（Hub 可直接查看）。`;
        }
      }

      const markdown = buildMarkdownReport(false, diskRefMap) + extraSpillNote;
      chrome.runtime.sendMessage(
        { type: 'GCA_SEND_TO_GEMINI_TAB', images: sendBatch, markdown },
        (resp) => {
          btnSendGemini.disabled = false;
          if (!resp || !resp.ok) {
            showToast(resp && resp.error ? resp.error : '发送失败，请先打开 Gemini 网页端', 4500);
          } else {
            syncUI();
            showToast(`已发送 ${sendBatch.length} 张图片与批注清单到 Gemini！${spillRefs.length ? `（${spillRefs.length} 张溢出参考图已分流保存）` : ''}`, 4200);
          }
        }
      );
    } catch (err) {
      btnSendGemini.disabled = false;
      showToast(`发送失败：${err.message || err}`);
    }
  });

  // ---------------------------------------------------------------------------
  // Direct import from Gemini Web (PDF binary, DOM slides, or incremental Alt+S)
  // ---------------------------------------------------------------------------
  function base64ToUint8Array(b64) {
    const bstr = atob(b64);
    const u8 = new Uint8Array(bstr.length);
    for (let i = 0; i < bstr.length; i++) u8[i] = bstr.charCodeAt(i);
    return u8;
  }

  function loadImageFromDataUrl(dataUrl) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = reject;
      img.src = dataUrl;
    });
  }

  function cropCapturedItemDataUrl(item) {
    if (!item || !item.needsCrop || !item.rect || !item.vp) {
      return Promise.resolve(item?.dataUrl || '');
    }
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => {
        const scale = img.width / Math.max(1, item.vp.iw);
        const sx = Math.max(0, Math.round(item.rect.x * scale));
        const sy = Math.max(0, Math.round(item.rect.y * scale));
        const sw = Math.max(1, Math.min(img.width - sx, Math.round(item.rect.w * scale)));
        const sh = Math.max(1, Math.min(img.height - sy, Math.round(item.rect.h * scale)));
        const canvas = document.createElement('canvas');
        canvas.width = sw;
        canvas.height = sh;
        canvas.getContext('2d').drawImage(img, sx, sy, sw, sh, 0, 0, sw, sh);
        resolve(canvas.toDataURL('image/png'));
      };
      img.onerror = reject;
      img.src = item.dataUrl;
    });
  }

  async function applyImportPayload(payload) {
    if (!payload) return;
    if (payload.kind === 'pdf' && payload.pdfBase64) {
      try {
        showToast('正在加载从 Gemini 接入的 PDF 文档...');
        const bytes = base64ToUint8Array(payload.pdfBase64);
        pdfDoc = await pdfjsLib.getDocument({ data: bytes }).promise;
        docType = 'pdf';
        imagePages = [];
        docTitle = payload.title || 'Gemini_PDF';
        pageCount = pdfDoc.numPages;
        annotations = [];
        nextAnnId = 1;
        selectedAnnId = null;
        zoomScale = 1.0;
        docNameEl.textContent = `${docTitle} (${pageCount} 页 · 网页直连)`;
        await renderDocument();
        showToast(`已免下载接入 ${docTitle}（共 ${pageCount} 页），可直接跨页框选批注！`, 4200);
      } catch (err) {
        console.error(err);
        showToast(`PDF 解析失败：${err.message || err}`);
      }
      return;
    }

    if (payload.kind === 'images' && Array.isArray(payload.images) && payload.images.length > 0) {
      try {
        showToast(`正在载入 ${payload.images.length} 页网页预览画面...`);
        const loaded = [];
        for (let i = 0; i < payload.images.length; i++) {
          const item = payload.images[i];
          const finalDataUrl = await cropCapturedItemDataUrl(item);
          const img = await loadImageFromDataUrl(finalDataUrl);
          loaded.push({
            name: item.name || `page_${String(i + 1).padStart(2, '0')}.png`,
            img,
            width: img.naturalWidth,
            height: img.naturalHeight
          });
        }
        pdfDoc = null;
        docType = 'images';
        imagePages = loaded;
        docTitle = payload.title || 'Gemini_Preview';
        pageCount = loaded.length;
        annotations = [];
        nextAnnId = 1;
        selectedAnnId = null;
        zoomScale = 1.0;
        docNameEl.textContent = `${docTitle} (${pageCount} 页 · 网页直连)`;
        await renderDocument();
        if (payload.source === 'deck-capture') {
          showToast(
            `已接入 ${pageCount} 页幻灯片画面${payload.note ? `（${payload.note}）` : ''}，可直接跨页框选批注！`,
            5200
          );
        } else if (payload.source === 'iframe-scroll') {
          const base = pageCount > 1 ? `已滚动截取 ${pageCount} 屏 HTML 预览画面` : '已截取 HTML 预览画面（共 1 页）';
          showToast(`${base}${payload.note ? `（${payload.note}）` : ''}，可直接框选批注！`, 5200);
        } else if (payload.source === 'fallback-capture' || payload.source === 'incremental-capture') {
          showToast(`已接入第 1 页！回 Gemini 翻页后按 Alt+S 可继续无缝追加后续页面。`, 4800);
        } else {
          showToast(`已免下载接入 ${pageCount} 页预览画面，可直接跨页框选批注！`, 4200);
        }
      } catch (err) {
        console.error(err);
        showToast(`页面载入失败：${err.message || err}`);
      }
    }
  }

  async function appendCapturedPage(title, dataUrl) {
    try {
      const img = await loadImageFromDataUrl(dataUrl);
      if (docType !== 'images') {
        pdfDoc = null;
        docType = 'images';
        imagePages = [];
        docTitle = title || 'Gemini_Preview';
        annotations = [];
        nextAnnId = 1;
        zoomScale = 1.0;
      }
      const nextNum = imagePages.length + 1;
      imagePages.push({
        name: `page_${String(nextNum).padStart(2, '0')}.png`,
        img,
        width: img.naturalWidth,
        height: img.naturalHeight
      });
      pageCount = imagePages.length;
      docNameEl.textContent = `${docTitle} (${pageCount} 页 · 网页连抓)`;
      await renderDocument();
      const target = document.getElementById(`page-card-${pageCount}`);
      if (target) target.scrollIntoView({ behavior: 'smooth', block: 'end' });
      showToast(`已追加第 ${pageCount} 页（现有批注已保留）`, 2600);
      return pageCount;
    } catch (err) {
      console.error(err);
      return imagePages.length;
    }
  }

  let importRunning = false;
  function setImportUiBusy(busy) {
    importRunning = busy;
    if (btnImportGemini) {
      btnImportGemini.disabled = busy;
      btnImportGemini.textContent = busy ? '正在抓取页面...' : '接入 Gemini 当前文档';
    }
    if (btnDropImportGemini) {
      btnDropImportGemini.disabled = busy;
      btnDropImportGemini.textContent = busy ? '正在抓取页面...' : '一键接入 Gemini 当前文档（免下载）';
    }
  }

  function triggerImportFromGemini() {
    if (importRunning) return;
    setImportUiBusy(true);
    showToast('正在从 Gemini 标签页直连接入当前文档...', 15000);
    const guardTimer = setTimeout(() => {
      if (importRunning) {
        setImportUiBusy(false);
        showToast('接入超时（>45s），请确认 Gemini 分享页已打开并重试', 6000);
      }
    }, 45000);

    chrome.runtime.sendMessage({ type: 'GCA_IMPORT_FROM_GEMINI', returnDirect: true }, (resp) => {
      clearTimeout(guardTimer);
      setImportUiBusy(false);
      if (chrome.runtime.lastError) {
        showToast(`接入失败：${chrome.runtime.lastError.message}`, 6500);
        return;
      }
      if (!resp || !resp.ok) {
        showToast(resp && resp.error ? resp.error : '未能在 Gemini 页面检测到预览文档', 6500);
        return;
      }
      applyImportPayload(resp.payload);
    });
  }

  if (btnImportGemini) btnImportGemini.addEventListener('click', triggerImportFromGemini);
  if (btnDropImportGemini) btnDropImportGemini.addEventListener('click', triggerImportFromGemini);

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg.type === 'GCA_IMPORT_PROGRESS') {
      showToast(msg.text || '正在接入...', 12000);
      return false;
    }
    if (msg.type === 'GCA_LOAD_IMPORT') {
      applyImportPayload(msg.payload).then(() => sendResponse({ ok: true }));
      return true;
    }
    if (msg.type === 'GCA_APPEND_PAGE') {
      appendCapturedPage(msg.title, msg.dataUrl).then((totalPages) => {
        sendResponse({ ok: true, totalPages });
      });
      return true;
    }
  });

  // ---------------------------------------------------------------------------
  // Live Watch Incremental Hot-Reload & Ghost Overlay (v1.4.0)
  // ---------------------------------------------------------------------------
  function sendCompanion(type, payload = {}) {
    return new Promise((resolve) => {
      chrome.runtime.sendMessage({ type, payload }, (resp) => {
        if (chrome.runtime.lastError) {
          return resolve({ ok: false, offline: true, error: chrome.runtime.lastError.message });
        }
        resolve(resp || { ok: false });
      });
    });
  }

  async function ensureCompanionConfig() {
    const res = await sendCompanion('GCA_COMPANION_GET_CONFIG');
    if (res?.ok) {
      companionCfg = { url: res.url || 'http://127.0.0.1:28797', token: res.token || '' };
    }
    return companionCfg;
  }

  function updateLiveStatusBadge(watching = false) {
    if (!liveStatusPill) return;
    if (!liveProjectId || !liveManifest) {
      liveStatusPill.style.display = 'none';
      if (btnToggleGhost) btnToggleGhost.style.display = 'none';
      if (liveModalRenderNow) liveModalRenderNow.style.display = 'none';
      if (liveModalUnbind) liveModalUnbind.style.display = 'none';
      return;
    }
    liveStatusPill.style.display = 'inline-block';
    const lintCnt = Number(liveManifest.lintCount || 0);
    liveStatusPill.classList.remove('is-warn', 'is-off');
    if (!watching) liveStatusPill.classList.add('is-off');
    else if (lintCnt > 0) liveStatusPill.classList.add('is-warn');
    liveStatusPill.textContent = `v${liveManifest.version || 1} · ${watching ? '监听中' : '已暂停'}${lintCnt ? ` · ⚠${lintCnt}` : ''}`;

    if (btnToggleGhost) {
      btnToggleGhost.style.display = 'inline-flex';
      btnToggleGhost.textContent = `幽灵对比: ${liveShowGhost ? '开' : '关'}`;
    }
    if (liveModalRenderNow) liveModalRenderNow.style.display = 'inline-flex';
    if (liveModalUnbind) liveModalUnbind.style.display = 'inline-flex';
  }

  async function loadImageFromUrl(url) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => resolve(img);
      img.onerror = reject;
      img.src = url;
    });
  }

  function buildPageAssetUrl(projectId, fileName, cacheKey = '') {
    const base = String(companionCfg.url || 'http://127.0.0.1:28797').replace(/\/+$/, '');
    const tok = encodeURIComponent(companionCfg.token || '');
    return `${base}/local/preview/page/${encodeURIComponent(projectId)}/${encodeURIComponent(fileName)}?token=${tok}&v=${encodeURIComponent(cacheKey || Date.now())}`;
  }

  function buildRefAssetUrl(projectId, fileName) {
    const base = String(companionCfg.url || 'http://127.0.0.1:28797').replace(/\/+$/, '');
    const tok = encodeURIComponent(companionCfg.token || '');
    return `${base}/local/preview/ref/${encodeURIComponent(projectId)}/${encodeURIComponent(fileName)}?token=${tok}`;
  }

  async function applyLiveManifest(manifest, ghostState, watching, changedPages = []) {
    liveManifest = manifest;
    liveGhostState = ghostState || { items: [] };
    if (!manifest || !Array.isArray(manifest.pages)) return;

    await ensureCompanionConfig();
    const pages = manifest.pages;
    const isSameProjectAndCount =
      docType === 'images' &&
      imagePages.length === pages.length &&
      document.querySelectorAll('.page-canvas-wrap').length === pages.length;

    if (!isSameProjectAndCount) {
      const loaded = [];
      for (const p of pages) {
        const url = buildPageAssetUrl(manifest.projectId, p.file, p.sha256 || manifest.version);
        const img = await loadImageFromUrl(url);
        loaded.push({
          name: p.file,
          title: p.title || p.file,
          sha256: p.sha256,
          img,
          width: img.naturalWidth,
          height: img.naturalHeight
        });
      }
      pdfDoc = null;
      docType = 'images';
      imagePages = loaded;
      docTitle = (manifest.sourceName || manifest.projectId).replace(/\.[^.]+$/i, '');
      pageCount = loaded.length;
      docNameEl.textContent = `${manifest.sourceName || docTitle} (${pageCount} 页 · Live Watch v${manifest.version})`;
      await renderDocument();
    } else {
      // Incremental partial hot-swap: ONLY update changed pages & keep scrollTop + active annotations!
      const scrollTopKeep = stageWrap.scrollTop;
      const toUpdate = new Set(changedPages && changedPages.length ? changedPages : []);
      for (let i = 0; i < pages.length; i++) {
        const p = pages[i];
        const pNum = p.page;
        if (toUpdate.size > 0 && !toUpdate.has(pNum) && imagePages[i]?.sha256 === p.sha256) {
          continue;
        }
        if (imagePages[i]?.sha256 === p.sha256 && toUpdate.size === 0) continue;
        liveChangedPages.add(pNum);
        const url = buildPageAssetUrl(manifest.projectId, p.file, p.sha256 || manifest.version);
        const img = await loadImageFromUrl(url);
        imagePages[i] = {
          name: p.file,
          title: p.title || p.file,
          sha256: p.sha256,
          img,
          width: img.naturalWidth,
          height: img.naturalHeight
        };
        const wrap = document.querySelector(`.page-canvas-wrap[data-page-num="${pNum}"]`);
        const canvas = wrap?.querySelector('canvas');
        if (wrap && canvas) {
          await renderPageCanvas(pNum, canvas, wrap);
        }
      }
      docNameEl.textContent = `${manifest.sourceName || docTitle} (${pageCount} 页 · Live Watch v${manifest.version})`;
      syncUI();
      stageWrap.scrollTop = scrollTopKeep;
    }

    updateLiveStatusBadge(watching);
  }

  function connectLiveSse(projectId) {
    if (liveSse) {
      liveSse.close();
      liveSse = null;
    }
    if (!projectId) return;
    const base = String(companionCfg.url || 'http://127.0.0.1:28797').replace(/\/+$/, '');
    const tok = encodeURIComponent(companionCfg.token || '');
    const es = new EventSource(`${base}/local/preview/events?projectId=${encodeURIComponent(projectId)}&token=${tok}`);
    es.addEventListener('updated', async (ev) => {
      try {
        const evt = JSON.parse(ev.data || '{}');
        const res = await sendCompanion('GCA_COMPANION_PREVIEW', { action: 'manifest', projectId });
        if (res?.ok && res.manifest) {
          liveChangedPages = new Set(evt.changedPages || res.manifest.changedPages || []);
          await applyLiveManifest(res.manifest, res.ghostState, res.watching, evt.changedPages || []);
          const changedTxt = (evt.changedPages || []).length ? `第 ${(evt.changedPages || []).join(', ')} 页已热更新` : '已同步';
          showToast(`Live Watch v${res.manifest.version}：${changedTxt}`, 3200);
        }
      } catch {}
    });
    es.addEventListener('error', () => {
      updateLiveStatusBadge(false);
    });
    liveSse = es;
  }

  async function resolveGhostItem(annotationId) {
    if (!liveProjectId) return;
    const res = await sendCompanion('GCA_COMPANION_PREVIEW', {
      action: 'mark_resolved',
      projectId: liveProjectId,
      annotationId,
      status: 'resolved'
    });
    if (res?.ok) {
      liveGhostState = res.ghostState;
      syncUI();
      showToast('✓ 已标记该处修改验收通过', 2200);
    }
  }

  async function promoteGhostToAnnotation(ghostItem) {
    const loadedRefs = [];
    if (Array.isArray(ghostItem.refNames) && ghostItem.refNames.length && liveProjectId) {
      await ensureCompanionConfig();
      for (const rn of ghostItem.refNames) {
        try {
          const url = buildRefAssetUrl(liveProjectId, rn);
          const resp = await fetch(url);
          if (resp.ok) {
            const blob = await resp.blob();
            const dataUrl = await new Promise((resolve) => {
              const r = new FileReader();
              r.onload = () => resolve(r.result);
              r.readAsDataURL(blob);
            });
            loadedRefs.push({ dataUrl });
          }
        } catch {}
      }
    }
    const newAnn = {
      id: nextAnnId++,
      pageNum: Number(ghostItem.page || 1),
      nx: Number(ghostItem.xPct || 0) / 100,
      ny: Number(ghostItem.yPct || 0) / 100,
      nw: Number(ghostItem.wPct || 10) / 100,
      nh: Number(ghostItem.hPct || 10) / 100,
      comment: ghostItem.comment || '',
      refImages: loadedRefs
    };
    selectedAnnId = newAnn.id;
    annotations.push(newAnn);
    await resolveGhostItem(ghostItem.id);
    syncUI();
    showToast(`↻ 已将幽灵批注转为新红框并继承原意见${loadedRefs.length ? `与 ${loadedRefs.length} 张参考图` : ''}`, 3000);
  }

  async function bindLivePath(sourcePath) {
    if (!sourcePath || !sourcePath.trim()) {
      showToast('请输入本地 .pptx / .docx / .pdf 绝对路径');
      return;
    }
    showToast('正在转换并建立 Live Watch 实时监听...');
    await ensureCompanionConfig();
    const res = await sendCompanion('GCA_COMPANION_PREVIEW', {
      action: 'bind',
      sourcePath: sourcePath.trim(),
      watch: true
    });
    if (!res?.ok) {
      showToast(`绑定失败：${res?.error || '请确认 Companion Bridge (:28797) 已启动'}`, 4500);
      return;
    }
    liveProjectId = res.project.projectId;
    liveSourcePath = res.project.sourcePath;
    liveChangedPages = new Set();
    await applyLiveManifest(res.manifest, res.ghostState, res.watching);
    connectLiveSse(liveProjectId);
    if (liveModal) liveModal.style.display = 'none';
    showToast(`✓ 已绑定 ${res.project.sourceName}（共 ${res.manifest?.totalPages || 0} 页，实时监听中）`, 3600);
  }

  async function openLiveBindModal() {
    if (!liveModal) return;
    liveModal.style.display = 'flex';
    if (liveSourcePath && liveSourceInput) liveSourceInput.value = liveSourcePath;
    if (liveModalRenderNow) liveModalRenderNow.style.display = liveProjectId ? 'inline-flex' : 'none';
    if (liveModalUnbind) liveModalUnbind.style.display = liveProjectId ? 'inline-flex' : 'none';

    const listRes = await sendCompanion('GCA_COMPANION_PREVIEW', { action: 'list' });
    const projs = listRes?.projects || [];
    if (!projs.length) {
      liveRecentList.textContent = '暂无历史监听项目';
      return;
    }
    liveRecentList.innerHTML = '';
    projs.forEach((p) => {
      const row = document.createElement('div');
      row.className = 'live-recent-item';
      row.innerHTML = `<div><div style="font-weight:600;">${p.sourceName || p.projectId}</div><div style="font-size:11px;color:#94a3b8;">v${p.version || 0} · ${p.totalPages || 0} 页 · ${p.sourcePath}</div></div>`;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn btn-secondary';
      btn.textContent = '载入';
      btn.addEventListener('click', () => bindLivePath(p.sourcePath));
      row.appendChild(btn);
      liveRecentList.appendChild(row);
    });
  }

  if (btnBindLive) btnBindLive.addEventListener('click', openLiveBindModal);
  if (liveModalClose) liveModalClose.addEventListener('click', () => { liveModal.style.display = 'none'; });
  if (liveModalBind) liveModalBind.addEventListener('click', () => bindLivePath(liveSourceInput.value));
  if (liveModalRenderNow) {
    liveModalRenderNow.addEventListener('click', async () => {
      if (!liveProjectId) return;
      showToast('正在手动刷新重渲...');
      const res = await sendCompanion('GCA_COMPANION_PREVIEW', { action: 'render_now', projectId: liveProjectId });
      if (res?.ok && res.manifest) {
        await applyLiveManifest(res.manifest, res.ghostState, true, res.manifest.changedPages || []);
        showToast('✓ 重渲完成', 2200);
      }
    });
  }
  if (liveModalUnbind) {
    liveModalUnbind.addEventListener('click', async () => {
      if (!liveProjectId) return;
      await sendCompanion('GCA_COMPANION_PREVIEW', { action: 'unbind', projectId: liveProjectId });
      if (liveSse) { liveSse.close(); liveSse = null; }
      updateLiveStatusBadge(false);
      if (liveModal) liveModal.style.display = 'none';
      showToast('已停止监听');
    });
  }
  if (btnToggleGhost) {
    btnToggleGhost.addEventListener('click', () => {
      liveShowGhost = !liveShowGhost;
      updateLiveStatusBadge(Boolean(liveSse));
      syncUI();
    });
  }

  // ---------------------------------------------------------------------------
  // Resizable Dual-Tab Right Sidebar & Local PPT Layout Sample Library (v1.5.7)
  // ---------------------------------------------------------------------------
  const SIDEBAR_DEFAULT_W = 340;
  const SIDEBAR_MIN_W = 280;
  const SIDEBAR_MAX_HARD = 760;

  let activeRightTab = 'annotations'; // 'annotations' | 'layouts'
  let layoutItems = [];
  let layoutCategories = [];
  let layoutHasRootItems = false;
  let layoutFilterCat = '';
  let layoutSearch = '';
  let layoutLoaded = false;
  let layoutLoading = false;
  let layoutOffline = false;
  let layoutExists = true;
  let layoutRootDir = '';
  let layoutErrorMsg = '';
  let activeLightboxItem = null;
  let lightboxRequestSeq = 0;

  const layoutThumbCache = new Map(); // relPath -> dataUrl
  const layoutFullCache = new Map(); // relPath -> dataUrl (bounded LRU <= 16)
  const thumbQueue = [];
  let thumbActiveWorkers = 0;
  let thumbObserver = null;

  function computeSidebarMaxW() {
    return Math.min(SIDEBAR_MAX_HARD, Math.max(360, window.innerWidth - 170 - 340));
  }

  function applySidebarWidth(rawW, persist = false) {
    if (!sidebarEl) return;
    const clamped = Math.max(SIDEBAR_MIN_W, Math.min(computeSidebarMaxW(), Math.round(Number(rawW) || SIDEBAR_DEFAULT_W)));
    sidebarEl.style.width = `${clamped}px`;
    if (persist) {
      try { localStorage.setItem('gcaAnnotatorSidebarWidth', String(clamped)); } catch {}
      try { chrome.storage?.local?.set?.({ gcaAnnotatorSidebarWidth: clamped }); } catch {}
    }
  }

  try {
    const savedW = Number(localStorage.getItem('gcaAnnotatorSidebarWidth'));
    if (savedW >= SIDEBAR_MIN_W) applySidebarWidth(savedW, false);
    chrome.storage?.local?.get?.({ gcaAnnotatorSidebarWidth: 0 }, (res) => {
      if (!chrome.runtime.lastError && Number(res?.gcaAnnotatorSidebarWidth) >= SIDEBAR_MIN_W) {
        applySidebarWidth(res.gcaAnnotatorSidebarWidth, false);
      }
    });
  } catch {}

  if (sidebarResizerEl && sidebarEl) {
    sidebarResizerEl.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      const startX = e.clientX;
      const startW = sidebarEl.getBoundingClientRect().width;
      document.body.classList.add('is-resizing-sidebar');
      sidebarResizerEl.classList.add('is-dragging');

      const onMove = (ev) => {
        const dx = startX - ev.clientX;
        applySidebarWidth(startW + dx, false);
      };
      const onUp = () => {
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
        document.body.classList.remove('is-resizing-sidebar');
        sidebarResizerEl.classList.remove('is-dragging');
        applySidebarWidth(sidebarEl.getBoundingClientRect().width, true);
      };
      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
    });

    sidebarResizerEl.addEventListener('dblclick', () => {
      applySidebarWidth(SIDEBAR_DEFAULT_W, true);
    });
  }

  window.addEventListener('resize', () => {
    if (sidebarEl && sidebarEl.style.width) {
      applySidebarWidth(parseFloat(sidebarEl.style.width) || SIDEBAR_DEFAULT_W, false);
    }
  });

  function getCurrentVisiblePageNum() {
    if (pageCount <= 0) return 1;
    const cards = Array.from(document.querySelectorAll('.page-card'));
    if (!cards.length || !stageWrap) return 1;
    const stageRect = stageWrap.getBoundingClientRect();
    let bestPage = 1;
    let bestOverlap = -1;
    cards.forEach((card, idx) => {
      const r = card.getBoundingClientRect();
      const overlap = Math.min(r.bottom, stageRect.bottom) - Math.max(r.top, stageRect.top);
      if (overlap > bestOverlap) {
        bestOverlap = overlap;
        bestPage = idx + 1;
      }
    });
    return bestPage;
  }

  function findTargetAnnotation() {
    if (activePopoverAnn && annotations.some((a) => a.id === activePopoverAnn.id)) {
      return activePopoverAnn;
    }
    if (selectedAnnId !== null) {
      const sel = annotations.find((a) => a.id === selectedAnnId);
      if (sel) return sel;
    }
    if (pageCount > 0) {
      const curPage = getCurrentVisiblePageNum();
      const onCur = getSortedAnnotations().filter((a) => a.pageNum === curPage);
      if (onCur.length > 0) return onCur[onCur.length - 1];
    }
    return null;
  }

  function updateLayoutTargetHint() {
    if (!layoutTargetHint) return;
    if (pageCount <= 0) {
      layoutTargetHint.textContent = '插入目标：请先在工作台加载文档';
      return;
    }
    const target = findTargetAnnotation();
    if (target) {
      const idx = getSortedAnnotations().findIndex((a) => a.id === target.id);
      const disp = target.displayNum || (idx >= 0 ? idx + 1 : '?');
      layoutTargetHint.textContent = `插入目标：第 ${target.pageNum} 页 批注 #${disp}`;
    } else {
      const curPage = getCurrentVisiblePageNum();
      layoutTargetHint.textContent = `插入目标：自动挂载第 ${curPage} 页`;
    }
  }

  let stageScrollHintTimer = null;
  if (stageWrap) {
    stageWrap.addEventListener('scroll', () => {
      if (stageScrollHintTimer) clearTimeout(stageScrollHintTimer);
      stageScrollHintTimer = setTimeout(updateLayoutTargetHint, 120);
    }, { passive: true });
  }

  function switchRightTab(tab) {
    activeRightTab = tab === 'layouts' ? 'layouts' : 'annotations';
    const isLayouts = activeRightTab === 'layouts';
    if (tabBtnAnnotations) {
      tabBtnAnnotations.classList.toggle('active', !isLayouts);
      tabBtnAnnotations.setAttribute('aria-selected', String(!isLayouts));
    }
    if (tabBtnLayouts) {
      tabBtnLayouts.classList.toggle('active', isLayouts);
      tabBtnLayouts.setAttribute('aria-selected', String(isLayouts));
    }
    if (panelAnnotations) panelAnnotations.style.display = isLayouts ? 'none' : 'flex';
    if (panelLayouts) panelLayouts.style.display = isLayouts ? 'flex' : 'none';
    if (isLayouts) {
      updateLayoutTargetHint();
      if (!layoutLoaded && !layoutLoading) {
        loadLayoutLibrary(false);
      }
    }
  }

  if (tabBtnAnnotations) tabBtnAnnotations.addEventListener('click', () => switchRightTab('annotations'));
  if (tabBtnLayouts) tabBtnLayouts.addEventListener('click', () => switchRightTab('layouts'));

  function compareLayoutItems(a, b) {
    const rDiff = (Number(b.rating) || 0) - (Number(a.rating) || 0);
    if (rDiff !== 0) return rDiff;
    const mDiff = (Number(b.mtimeMs) || 0) - (Number(a.mtimeMs) || 0);
    if (mDiff !== 0) return mDiff;
    return String(a.fileName || '').localeCompare(String(b.fileName || ''), 'zh-CN', { numeric: true });
  }

  function getFilteredLayoutItems() {
    const kw = layoutSearch.trim().toLowerCase();
    return layoutItems.filter((it) => {
      if (layoutFilterCat === '__root__' && it.category) return false;
      if (layoutFilterCat && layoutFilterCat !== '__root__' && it.category !== layoutFilterCat) return false;
      if (kw) {
        const hay = `${it.title || ''} ${it.fileName || ''} ${it.category || ''}`.toLowerCase();
        if (!hay.includes(kw)) return false;
      }
      return true;
    });
  }

  function rebuildCategorySelect() {
    if (!layoutCategorySelect) return;
    const prev = layoutFilterCat;
    const opts = ['<option value="">全部分类</option>'];
    if (layoutHasRootItems && layoutCategories.length > 0) {
      opts.push('<option value="__root__">根目录样本</option>');
    }
    for (const cat of layoutCategories) {
      const escCat = cat.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
      opts.push(`<option value="${escCat}">${escCat}</option>`);
    }
    layoutCategorySelect.innerHTML = opts.join('');
    if ([...layoutCategorySelect.options].some((o) => o.value === prev)) {
      layoutCategorySelect.value = prev;
    } else {
      layoutFilterCat = '';
      layoutCategorySelect.value = '';
    }
  }

  function pumpThumbQueue() {
    while (thumbActiveWorkers < 4 && thumbQueue.length > 0) {
      const job = thumbQueue.shift();
      if (!job || !job.imgEl || !job.imgEl.isConnected) continue;
      const cached = layoutThumbCache.get(job.relPath);
      if (cached) {
        job.imgEl.src = cached;
        job.imgEl.classList.add('is-loaded');
        continue;
      }
      thumbActiveWorkers++;
      sendCompanion('GCA_COMPANION_LAYOUT_IMAGE', { relPath: job.relPath, mode: 'thumb' })
        .then((res) => {
          if (res?.ok && res.dataUrl) {
            layoutThumbCache.set(job.relPath, res.dataUrl);
            if (job.imgEl.isConnected && job.imgEl.dataset.relPath === job.relPath) {
              job.imgEl.src = res.dataUrl;
              job.imgEl.classList.add('is-loaded');
            }
          }
        })
        .catch(() => {})
        .finally(() => {
          thumbActiveWorkers--;
          pumpThumbQueue();
        });
    }
  }

  function ensureThumbObserver() {
    if (thumbObserver || !layoutGridWrap) return thumbObserver;
    thumbObserver = new IntersectionObserver(
      (entries) => {
        for (const ent of entries) {
          if (!ent.isIntersecting) continue;
          const imgEl = ent.target;
          thumbObserver.unobserve(imgEl);
          const relPath = imgEl.dataset.relPath;
          if (!relPath) continue;
          if (layoutThumbCache.has(relPath)) {
            imgEl.src = layoutThumbCache.get(relPath);
            imgEl.classList.add('is-loaded');
          } else {
            thumbQueue.push({ relPath, imgEl });
            pumpThumbQueue();
          }
        }
      },
      { root: layoutGridWrap, rootMargin: '220px' }
    );
    return thumbObserver;
  }

  function createStarBar(rating, onRate) {
    const wrap = document.createElement('div');
    wrap.className = 'layout-stars';
    const cur = Number(rating) || 0;
    for (let s = 1; s <= 5; s++) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `star-btn${s <= cur ? ' is-on' : ''}`;
      btn.textContent = s <= cur ? '★' : '☆';
      btn.title = cur === s ? `取消 ${s} 星评分` : `评为 ${s} 星`;
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        onRate(s);
      });
      btn.addEventListener('dblclick', (e) => e.stopPropagation());
      wrap.appendChild(btn);
    }
    return wrap;
  }

  async function rateLayoutItem(item, starNum) {
    if (!item) return;
    const prevRating = Number(item.rating) || 0;
    const nextRating = prevRating === starNum ? 0 : starNum;
    item.rating = nextRating;
    layoutItems.sort(compareLayoutItems);
    renderLayoutGrid(true);
    if (activeLightboxItem && activeLightboxItem.relPath === item.relPath) {
      renderLightboxStars(item);
      updateLightboxNavState();
    }

    const res = await sendCompanion('GCA_COMPANION_LAYOUTS', {
      action: 'rate',
      relPath: item.relPath,
      rating: nextRating
    });
    if (!res?.ok) {
      item.rating = prevRating;
      layoutItems.sort(compareLayoutItems);
      renderLayoutGrid(true);
      if (activeLightboxItem && activeLightboxItem.relPath === item.relPath) {
        renderLightboxStars(item);
        updateLightboxNavState();
      }
      showToast(`评分保存失败：${res?.error || '桥接服务离线'}`, 3200);
    }
  }

  function setFullCache(relPath, dataUrl) {
    if (layoutFullCache.has(relPath)) layoutFullCache.delete(relPath);
    layoutFullCache.set(relPath, dataUrl);
    if (layoutFullCache.size > 16) {
      const oldestKey = layoutFullCache.keys().next().value;
      layoutFullCache.delete(oldestKey);
    }
  }

  async function fetchLayoutFullDataUrl(relPath) {
    if (layoutFullCache.has(relPath)) return layoutFullCache.get(relPath);
    const res = await sendCompanion('GCA_COMPANION_LAYOUT_IMAGE', { relPath, mode: 'full' });
    if (!res?.ok || !res.dataUrl) {
      throw new Error(res?.error || '原图加载失败');
    }
    setFullCache(relPath, res.dataUrl);
    return res.dataUrl;
  }

  function renderLightboxStars(item) {
    if (!lightboxStars) return;
    lightboxStars.innerHTML = '';
    lightboxStars.appendChild(createStarBar(item.rating, (s) => rateLayoutItem(item, s)));
  }

  function updateLightboxNavState() {
    const list = getFilteredLayoutItems();
    const idx = activeLightboxItem
      ? list.findIndex((it) => it.relPath === activeLightboxItem.relPath)
      : -1;
    if (lightboxCounter) {
      lightboxCounter.textContent = idx >= 0 ? `${idx + 1} / ${list.length}` : `${list.length} 张`;
    }
    const disableNav = list.length <= 1;
    if (lightboxPrev) lightboxPrev.disabled = disableNav;
    if (lightboxNext) lightboxNext.disabled = disableNav;
  }

  function stepLayoutLightbox(delta) {
    const list = getFilteredLayoutItems();
    if (list.length <= 1) return;
    const idx = activeLightboxItem
      ? list.findIndex((it) => it.relPath === activeLightboxItem.relPath)
      : -1;
    const nextIdx = idx < 0 ? 0 : (idx + delta + list.length) % list.length;
    openLayoutLightbox(list[nextIdx]);
  }

  async function openLayoutLightbox(item) {
    if (!layoutLightbox || !item) return;
    activeLightboxItem = item;
    const seq = ++lightboxRequestSeq;
    lightboxTitle.textContent = item.title || item.fileName;
    lightboxCat.textContent = item.category || '根目录';
    renderLightboxStars(item);
    updateLightboxNavState();
    layoutLightbox.style.display = 'flex';

    const thumbCached = layoutThumbCache.get(item.relPath);
    if (layoutFullCache.has(item.relPath)) {
      lightboxLoading.style.display = 'none';
      lightboxImg.src = layoutFullCache.get(item.relPath);
      return;
    }
    lightboxImg.src = thumbCached || '';
    lightboxLoading.style.display = 'block';
    lightboxLoading.textContent = '正在加载高清原图...';
    try {
      const fullUrl = await fetchLayoutFullDataUrl(item.relPath);
      if (seq === lightboxRequestSeq && activeLightboxItem?.relPath === item.relPath) {
        lightboxImg.src = fullUrl;
        lightboxLoading.style.display = 'none';
      }
    } catch (err) {
      if (seq === lightboxRequestSeq) {
        lightboxLoading.textContent = `加载失败：${err?.message || err}`;
      }
    }
  }

  function closeLayoutLightbox() {
    if (!layoutLightbox) return;
    layoutLightbox.style.display = 'none';
    activeLightboxItem = null;
    lightboxRequestSeq++;
  }

  if (lightboxClose) lightboxClose.addEventListener('click', closeLayoutLightbox);
  if (lightboxPrev) lightboxPrev.addEventListener('click', () => stepLayoutLightbox(-1));
  if (lightboxNext) lightboxNext.addEventListener('click', () => stepLayoutLightbox(1));
  if (layoutLightbox) {
    layoutLightbox.addEventListener('click', (e) => {
      if (e.target === layoutLightbox) closeLayoutLightbox();
    });
  }
  if (lightboxInsertBtn) {
    lightboxInsertBtn.addEventListener('click', () => {
      if (activeLightboxItem) insertLayoutSampleToAnnotation(activeLightboxItem);
    });
  }

  function resolveOrCreateTargetAnnotation() {
    const existing = findTargetAnnotation();
    if (existing) return existing;
    if (pageCount <= 0) return null;
    const curPage = getCurrentVisiblePageNum();
    const created = {
      id: nextAnnId++,
      pageNum: curPage,
      nx: 0.02,
      ny: 0.02,
      nw: 0.96,
      nh: 0.96,
      comment: '',
      refImages: []
    };
    annotations.push(created);
    selectedAnnId = created.id;
    syncUI();
    return created;
  }

  async function insertLayoutSampleToAnnotation(item) {
    if (!item) return;
    if (pageCount <= 0) {
      showToast('请先加载 PDF / PPT / 图片文档后再插入排版样本', 3200);
      return;
    }
    const targetAnn = resolveOrCreateTargetAnnotation();
    if (!targetAnn) return;
    if (!Array.isArray(targetAnn.refImages)) targetAnn.refImages = [];

    showToast(`正在插入排版样本「${item.title}」...`, 2000);
    try {
      const rawDataUrl = await fetchLayoutFullDataUrl(item.relPath);
      const compressedDataUrl = await compressRefImageDataUrl(rawDataUrl);
      targetAnn.refImages.push({
        dataUrl: compressedDataUrl,
        sampleName: item.title || item.fileName
      });
      selectedAnnId = targetAnn.id;
      syncUI();
      if (activePopoverAnn && activePopoverAnn.id === targetAnn.id) {
        renderPopRefThumbs();
      }
      const disp = targetAnn.displayNum || '?';
      showToast(`✓ 已插入参考图「${item.title}」到第 ${targetAnn.pageNum} 页 #${disp}`, 3000);
    } catch (err) {
      showToast(`插入参考图失败：${err?.message || err}`, 3600);
    }
  }

  function renderLayoutGrid(preserveScroll = false) {
    if (!layoutGrid || !layoutStateBox) return;
    const prevScroll = preserveScroll && layoutGridWrap ? layoutGridWrap.scrollTop : 0;
    thumbQueue.length = 0;
    if (thumbObserver) thumbObserver.disconnect();

    if (layoutLoading && !layoutLoaded) {
      layoutGrid.innerHTML = '';
      layoutStateBox.style.display = 'flex';
      layoutStateBox.innerHTML = '<div>正在扫描本地 PPT 排版库...</div>';
      return;
    }

    if (layoutOffline) {
      layoutGrid.innerHTML = '';
      layoutStateBox.style.display = 'flex';
      layoutStateBox.innerHTML = `
        <div>无法连接 Companion Bridge (:28797)${layoutErrorMsg ? `<div style="font-size:11.5px;margin-top:4px;">${layoutErrorMsg}</div>` : ''}</div>
        <button type="button" class="btn btn-secondary" id="layout-state-retry">重试连接</button>
      `;
      layoutStateBox.querySelector('#layout-state-retry')?.addEventListener('click', () => loadLayoutLibrary(true));
      return;
    }

    if (!layoutExists || layoutItems.length === 0) {
      layoutGrid.innerHTML = '';
      layoutStateBox.style.display = 'flex';
      layoutStateBox.innerHTML = `
        <div>${layoutExists ? 'PPT 排版库目录为空，可放入 .png / .jpg / .webp 排版参考图后点击刷新。' : `未找到本地排版库目录：${layoutRootDir || 'layouts/'}`}</div>
        <button type="button" class="btn btn-secondary" id="layout-state-retry">重新扫描</button>
      `;
      layoutStateBox.querySelector('#layout-state-retry')?.addEventListener('click', () => loadLayoutLibrary(true));
      return;
    }

    const filtered = getFilteredLayoutItems();
    if (filtered.length === 0) {
      layoutGrid.innerHTML = '';
      layoutStateBox.style.display = 'flex';
      layoutStateBox.innerHTML = `
        <div>当前分类或关键词下没有匹配的排版样本。</div>
        <button type="button" class="btn btn-secondary" id="layout-state-reset">重置筛选</button>
      `;
      layoutStateBox.querySelector('#layout-state-reset')?.addEventListener('click', () => {
        layoutFilterCat = '';
        layoutSearch = '';
        if (layoutCategorySelect) layoutCategorySelect.value = '';
        if (layoutSearchInput) layoutSearchInput.value = '';
        renderLayoutGrid(false);
      });
      return;
    }

    layoutStateBox.style.display = 'none';
    layoutGrid.innerHTML = '';
    const obs = ensureThumbObserver();

    for (const item of filtered) {
      const card = document.createElement('div');
      card.className = 'layout-card';

      const thumb = document.createElement('div');
      thumb.className = 'layout-card-thumb';
      thumb.title = `${item.title}\n单击放大预览 · 双击插入到评论区`;

      const img = document.createElement('img');
      img.alt = item.title;
      img.dataset.relPath = item.relPath;
      if (layoutThumbCache.has(item.relPath)) {
        img.src = layoutThumbCache.get(item.relPath);
        img.classList.add('is-loaded');
      } else if (obs) {
        obs.observe(img);
      }
      thumb.appendChild(img);

      if (item.category) {
        const badge = document.createElement('span');
        badge.className = 'layout-card-cat';
        badge.textContent = item.category;
        thumb.appendChild(badge);
      }

      let clickTimer = null;
      thumb.addEventListener('click', () => {
        if (clickTimer) clearTimeout(clickTimer);
        clickTimer = setTimeout(() => {
          clickTimer = null;
          openLayoutLightbox(item);
        }, 220);
      });
      thumb.addEventListener('dblclick', (e) => {
        e.preventDefault();
        if (clickTimer) {
          clearTimeout(clickTimer);
          clickTimer = null;
        }
        insertLayoutSampleToAnnotation(item);
      });

      const meta = document.createElement('div');
      meta.className = 'layout-card-meta';

      const title = document.createElement('div');
      title.className = 'layout-card-title';
      title.textContent = item.title || item.fileName;
      title.title = item.fileName;

      const stars = createStarBar(item.rating, (s) => rateLayoutItem(item, s));
      meta.appendChild(title);
      meta.appendChild(stars);
      card.appendChild(thumb);
      card.appendChild(meta);
      layoutGrid.appendChild(card);
    }

    if (preserveScroll && layoutGridWrap) {
      layoutGridWrap.scrollTop = prevScroll;
    }
  }

  async function loadLayoutLibrary(forceRefresh = false) {
    if (layoutLoading) return;
    layoutLoading = true;
    if (forceRefresh) {
      layoutThumbCache.clear();
      layoutFullCache.clear();
    }
    if (activeRightTab === 'layouts' && !layoutLoaded) {
      renderLayoutGrid(false);
    }
    const res = await sendCompanion('GCA_COMPANION_LAYOUTS', { action: 'list' });
    layoutLoading = false;
    layoutLoaded = true;

    if (!res?.ok) {
      layoutOffline = true;
      layoutErrorMsg = res?.error || '';
      if (layoutCountBadge) layoutCountBadge.textContent = '!';
      if (activeRightTab === 'layouts') renderLayoutGrid(false);
      return;
    }

    layoutOffline = false;
    layoutErrorMsg = '';
    layoutExists = res.exists !== false;
    layoutRootDir = res.rootDir || '';
    layoutCategories = Array.isArray(res.categories) ? res.categories : [];
    layoutHasRootItems = Boolean(res.hasRootItems);
    layoutItems = (Array.isArray(res.items) ? res.items : []).sort(compareLayoutItems);
    if (layoutCountBadge) layoutCountBadge.textContent = String(layoutItems.length);
    rebuildCategorySelect();
    if (activeRightTab === 'layouts') {
      renderLayoutGrid(false);
    }
  }

  if (layoutCategorySelect) {
    layoutCategorySelect.addEventListener('change', () => {
      layoutFilterCat = layoutCategorySelect.value;
      renderLayoutGrid(false);
    });
  }
  if (layoutSearchInput) {
    layoutSearchInput.addEventListener('input', () => {
      layoutSearch = layoutSearchInput.value;
      renderLayoutGrid(false);
    });
  }
  if (layoutRefreshBtn) {
    layoutRefreshBtn.addEventListener('click', () => loadLayoutLibrary(true));
  }

  // Lightweight background count prefetch (non-blocking)
  setTimeout(() => {
    if (!layoutLoaded && !layoutLoading) {
      loadLayoutLibrary(false);
    }
  }, 400);

  // Auto-load ?project=<id> if opened from Vault dashboard
  const urlProj = new URLSearchParams(location.search).get('project');
  if (urlProj) {
    (async () => {
      await ensureCompanionConfig();
      const res = await sendCompanion('GCA_COMPANION_PREVIEW', { action: 'manifest', projectId: urlProj });
      if (res?.ok && res.project && res.manifest) {
        liveProjectId = res.project.projectId;
        liveSourcePath = res.project.sourcePath;
        await applyLiveManifest(res.manifest, res.ghostState, res.watching);
        if (res.watching) connectLiveSse(liveProjectId);
      }
    })();
  }

  // Auto-consume pending import payload when opened from Popup / Gemini Web
  chrome.runtime.sendMessage({ type: 'GCA_CONSUME_PENDING_IMPORT' }, (resp) => {
    if (!chrome.runtime.lastError && resp && resp.ok && resp.payload) {
      applyImportPayload(resp.payload);
    }
  });
})();
