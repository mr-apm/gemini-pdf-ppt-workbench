#!/usr/bin/env node
/**
 * Gemini Companion Bridge (127.0.0.1:28797)
 * Zero-Hub-Modification external local bridge for:
 *  - Persistent Chat Vault (sync, incremental turn merge, 512K health, search, handoff, audit tail)
 *  - PPT/DOC/PDF Live Watch incremental preview, geometry lint, SSE updates, Ghost Overlay state, & ref image store
 */

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const BRIDGE_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(BRIDGE_DIR, '..');

function resolvePythonExe() {
  if (process.env.GEMINI_PYTHON_EXE) return process.env.GEMINI_PYTHON_EXE;
  const venvPy = process.platform === 'win32'
    ? path.join(REPO_ROOT, '.venv', 'Scripts', 'python.exe')
    : path.join(REPO_ROOT, '.venv', 'bin', 'python');
  if (fs.existsSync(venvPy)) return venvPy;
  return process.platform === 'win32' ? 'python' : 'python3';
}

const HOST = '127.0.0.1';
const PORT = Number(process.env.GEMINI_COMPANION_PORT || 28797);

const DATA_DIR = process.env.GEMINI_WORKBENCH_DATA_DIR || path.join(REPO_ROOT, 'data');
const HUB_DATA_DIR = process.env.GEMINI_HUB_DATA_DIR || path.join(DATA_DIR, 'hub-data');
const WORKSPACE_CACHE_DIR = path.join(DATA_DIR, 'cache');
const VAULT_DIR = path.join(WORKSPACE_CACHE_DIR, 'chat-vault');
const VAULT_CHATS_DIR = path.join(VAULT_DIR, 'chats');
const VAULT_TRASH_DIR = path.join(VAULT_DIR, 'trash');
const VAULT_INDEX_PATH = path.join(VAULT_DIR, 'index.json');
const VAULT_TRASH_INDEX_PATH = path.join(VAULT_DIR, 'trash-index.json');
const TRASH_RETENTION_MS = 30 * 86400 * 1000;
const VAULT_SETTINGS_PATH = path.join(VAULT_DIR, 'settings.json');
const VAULT_FOLDERS_PATH = path.join(VAULT_DIR, 'folders.json');
const DEFAULT_VAULT_SETTINGS = {
  autoArchiveEnabled: false,
  inactiveDays: 60,
  maxActiveChats: 200
};
const vaultSearchCache = new Map(); // chatId -> { titleLower, textLower, handoffLower, rawText, updatedAt }

const PREVIEW_DIR = path.join(WORKSPACE_CACHE_DIR, 'preview-cache');
const PREVIEW_PROJECTS_PATH = path.join(PREVIEW_DIR, 'projects.json');

const TOKEN_PATH = path.join(HUB_DATA_DIR, 'companion-token.txt');
const EXT_DIR = process.env.GEMINI_EXT_DIR || path.join(REPO_ROOT, 'extension');
const EXT_CONFIG_PATH = path.join(EXT_DIR, 'companion-config.js');
const AUDIT_LOG_PATH = path.join(HUB_DATA_DIR, 'audit.jsonl');

const PYTHON_EXE = resolvePythonExe();
const RENDER_WATCH_PY = path.join(BRIDGE_DIR, 'render_watch.py');
const THUMB_WORKER_PY = path.join(BRIDGE_DIR, 'thumb_worker.py');

const LAYOUT_LIB_DIR = process.env.GEMINI_LAYOUT_LIB_DIR || path.join(REPO_ROOT, 'layouts');
const LAYOUT_RATINGS_PATH = path.join(LAYOUT_LIB_DIR, '.layout-ratings.json');
const LAYOUT_THUMBS_DIR = path.join(WORKSPACE_CACHE_DIR, 'layout-thumbs');
const ALLOWED_LAYOUT_IMG_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp']);

const MAX_BODY_BYTES = 35 * 1024 * 1024;
const MAX_SSE_PER_PROJECT = 2;
const ALLOWED_PREVIEW_EXTS = new Set(['.pptx', '.ppt', '.docx', '.doc', '.pdf']);

const SECRET_PATTERNS = [
  { re: /\bAIza[0-9A-Za-z\-_]{28,}\b/g, rep: '[REDACTED_GOOGLE_KEY]' },
  { re: /\bsk-[A-Za-z0-9\-_]{20,}\b/g, rep: '[REDACTED_API_KEY]' },
  { re: /\bgh[pousr]_[A-Za-z0-9_]{20,}\b/g, rep: '[REDACTED_GITHUB_TOKEN]' },
  { re: /\bxox[baprs]-[0-9A-Za-z\-]{16,}\b/g, rep: '[REDACTED_SLACK_TOKEN]' },
  { re: /Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi, rep: 'Bearer [REDACTED_TOKEN]' },
  { re: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g, rep: '[REDACTED_PRIVATE_KEY]' }
];

function ensureDirs() {
  fs.mkdirSync(HUB_DATA_DIR, { recursive: true });
  fs.mkdirSync(VAULT_CHATS_DIR, { recursive: true });
  fs.mkdirSync(VAULT_TRASH_DIR, { recursive: true });
  fs.mkdirSync(PREVIEW_DIR, { recursive: true });
  fs.mkdirSync(LAYOUT_THUMBS_DIR, { recursive: true });
}

function redactSecrets(text) {
  if (typeof text !== 'string' || !text) return '';
  let out = text;
  for (const { re, rep } of SECRET_PATTERNS) {
    out = out.replace(re, rep);
  }
  return out;
}

function atomicWriteFile(filePath, content) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.tmp.${process.pid}.${Date.now()}`;
  fs.writeFileSync(tmpPath, content, typeof content === 'string' ? 'utf8' : undefined);
  fs.renameSync(tmpPath, filePath);
}

function atomicWriteJson(filePath, data) {
  atomicWriteFile(filePath, JSON.stringify(data, null, 2));
}

function readJsonSafe(filePath, fallback) {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    const raw = fs.readFileSync(filePath, 'utf8');
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function loadOrCreateToken() {
  ensureDirs();
  let token = '';
  if (fs.existsSync(TOKEN_PATH)) {
    token = fs.readFileSync(TOKEN_PATH, 'utf8').trim();
  }
  if (!token || token.length < 24) {
    token = crypto.randomBytes(24).toString('hex');
    atomicWriteFile(TOKEN_PATH, `${token}\n`);
  }
  // Sync companion-config.js for extension background service worker & extension pages
  const configJs = `// Auto-generated by companion-bridge.mjs — do not commit\n` +
    `globalThis.__GCA_COMPANION_CONFIG__ = {\n` +
    `  url: 'http://${HOST}:${PORT}',\n` +
    `  token: '${token}'\n` +
    `};\n`;
  try {
    if (fs.existsSync(path.dirname(EXT_CONFIG_PATH))) {
      atomicWriteFile(EXT_CONFIG_PATH, configJs);
    }
  } catch (err) {
    console.warn('[companion] Failed to sync extension companion-config.js:', err.message);
  }
  return token;
}

const BRIDGE_TOKEN = loadOrCreateToken();

function safeTimingEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function isLoopbackRemote(req) {
  const addr = req.socket?.remoteAddress || '';
  return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
}

function isAllowedOrigin(origin) {
  if (!origin) return true;
  if (origin.startsWith('chrome-extension://')) return true;
  if (/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/i.test(origin)) return true;
  return false;
}

function applyCorsHeaders(req, res) {
  const origin = req.headers.origin;
  if (origin && isAllowedOrigin(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Companion-Token');
  res.setHeader('Access-Control-Max-Age', '600');
}

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(body);
}

function checkAuth(req, urlObj) {
  if (!isLoopbackRemote(req)) return false;
  const origin = req.headers.origin;
  if (origin && !isAllowedOrigin(origin)) return false;
  const headerTok = String(req.headers['x-companion-token'] || '').trim();
  const queryTok = String(urlObj.searchParams.get('token') || '').trim();
  const supplied = headerTok || queryTok;
  return safeTimingEqual(supplied, BRIDGE_TOKEN);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        reject(new Error('Payload too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error('Invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}

// ============================================================================
// Vault Logic (Incremental Merge, CJK-aware 512K Health, Search, Handoff)
// ============================================================================

function sanitizeChatId(rawId) {
  const cleaned = String(rawId || '')
    .trim()
    .replace(/[^A-Za-z0-9_-]/g, '_')
    .slice(0, 96);
  return cleaned || `chat_${Date.now()}`;
}

function hashText(str) {
  return crypto.createHash('sha1').update(String(str || ''), 'utf8').digest('hex').slice(0, 16);
}

function estimateTokensCjkAware(text) {
  if (!text) return 0;
  let cjk = 0;
  let other = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if ((code >= 0x4E00 && code <= 0x9FFF) || (code >= 0x3400 && code <= 0x4DBF) || (code >= 0x3000 && code <= 0x303F) || (code >= 0xFF00 && code <= 0xFFEF)) {
      cjk++;
    } else {
      other++;
    }
  }
  return Math.ceil(cjk * 1.55 + other / 3.4);
}

function computeHealth(approxTokens) {
  const limit = 512000;
  const pct = Math.min(100, Math.round((approxTokens / limit) * 1000) / 10);
  const level = pct >= 82 ? 'red' : pct >= 60 ? 'amber' : 'green';
  return { approxTokens, limitTokens: limit, healthPct: pct, healthLevel: level };
}

function loadVaultIndex() {
  const idx = readJsonSafe(VAULT_INDEX_PATH, { version: 1, updatedAt: 0, chats: [] });
  if (!Array.isArray(idx.chats)) idx.chats = [];
  return idx;
}

function mergeTurnsIncremental(existingTurns, incomingTurns) {
  const base = Array.isArray(existingTurns) ? existingTurns.map((t) => ({ ...t })) : [];
  const incoming = Array.isArray(incomingTurns) ? incomingTurns : [];
  if (!incoming.length) return base;

  const cleanIncoming = incoming
    .map((t, idx) => {
      const role = t?.role === 'user' ? 'user' : 'model';
      const text = redactSecrets(String(t?.text || '').trim());
      if (!text) return null;
      return {
        turnId: String(t?.turnId || `${role}_${idx}_${hashText(text)}`).slice(0, 64),
        role,
        text,
        ts: Number(t?.ts || Date.now()),
        hash: hashText(`${role}:${text}`)
      };
    })
    .filter(Boolean);

  if (!cleanIncoming.length) return base;
  if (!base.length) return cleanIncoming;

  // Map existing by turnId & hash to preserve earlier virtualized turns
  const byId = new Map();
  base.forEach((t, i) => byId.set(t.turnId, i));

  // If incoming starts cleanly partway into base (virtual scroll / truncated DOM), find anchor overlap
  let anchorBaseIdx = -1;
  const firstIn = cleanIncoming[0];
  if (byId.has(firstIn.turnId)) {
    anchorBaseIdx = byId.get(firstIn.turnId);
  } else {
    for (let i = base.length - 1; i >= 0; i--) {
      if (base[i].role === firstIn.role && (base[i].hash === firstIn.hash || (firstIn.role === 'model' && base[i].text.slice(0, 60) === firstIn.text.slice(0, 60)))) {
        anchorBaseIdx = i;
        break;
      }
    }
  }

  if (anchorBaseIdx >= 0) {
    // Keep prefix before anchorBaseIdx, then merge incoming tail
    const merged = base.slice(0, anchorBaseIdx);
    for (let k = 0; k < cleanIncoming.length; k++) {
      const targetIdx = anchorBaseIdx + k;
      const oldItem = base[targetIdx];
      const inc = cleanIncoming[k];
      if (oldItem && oldItem.role === inc.role) {
        merged.push({
          ...oldItem,
          text: inc.text,
          hash: inc.hash,
          ts: oldItem.ts || inc.ts
        });
      } else {
        merged.push(inc);
      }
    }
    // If DOM missed later turns only temporarily? No, Gemini renders bottom-up so incoming represents active tail
    return merged;
  }

  // Fallback: merge by turnId/hash append without dropping existing turns
  const seenHashes = new Set(base.map((t) => `${t.role}:${t.hash}`));
  const result = [...base];
  for (const inc of cleanIncoming) {
    if (byId.has(inc.turnId)) {
      const i = byId.get(inc.turnId);
      result[i] = { ...result[i], text: inc.text, hash: inc.hash };
    } else if (!seenHashes.has(`${inc.role}:${inc.hash}`)) {
      // Check if last turn was streaming and expanded with same prefix
      const last = result[result.length - 1];
      if (last && last.role === inc.role && inc.text.startsWith(last.text.slice(0, 80)) && inc.text.length >= last.text.length) {
        result[result.length - 1] = { ...last, text: inc.text, hash: inc.hash, ts: inc.ts };
      } else {
        result.push(inc);
        seenHashes.add(`${inc.role}:${inc.hash}`);
      }
    }
  }
  return result;
}

function synthesizeHandoffMarkdown(chat) {
  const turns = Array.isArray(chat.turns) ? chat.turns : [];
  const recent = turns.slice(-8);
  const userGoals = turns.filter((t) => t.role === 'user').slice(-4).map((t, i) => `- (${i + 1}) ${t.text.replace(/\s+/g, ' ').slice(0, 220)}`);
  const lastModel = [...turns].reverse().find((t) => t.role === 'model');
  const lines = [
    `# 对话接力简报 (${chat.title || chat.chatId})`,
    `- **来源对话**: ${chat.url || chat.chatId}`,
    `- **轮次/估算体量**: ${turns.length} 条消息 · ~${chat.approxTokens || 0} tokens (${chat.healthPct || 0}% / 512K)`,
    `- **存档时间**: ${new Date(chat.updatedAt || Date.now()).toISOString()}`,
    '',
    '## 最近用户诉求',
    ...(userGoals.length ? userGoals : ['- （暂无）']),
    '',
    '## 最新进展与上下文',
    lastModel ? lastModel.text.slice(0, 3200) : '（暂无助手回复）',
    '',
    '## 最近轮次摘要'
  ];
  for (const t of recent) {
    lines.push(`- **${t.role === 'user' ? 'User' : 'Gemini'}**: ${t.text.replace(/\s+/g, ' ').slice(0, 360)}`);
  }
  return redactSecrets(lines.join('\n'));
}

function buildChatOutline(chat) {
  const turns = Array.isArray(chat.turns) ? chat.turns : [];
  const chatFile = path.join(VAULT_CHATS_DIR, `${chat.chatId}.json`);
  const out = [
    `# 对话大纲: ${chat.title || chat.chatId}`,
    `- 本地完整档案路径: \`${chatFile}\``,
    `- 原始链接: ${chat.url || ''}`,
    `- 总消息数: ${turns.length} | 估算 tokens: ~${chat.approxTokens || 0} (${chat.healthPct || 0}% / 512K)`,
    ''
  ];
  if (chat.handoff?.markdown) {
    out.push('## Handoff 接力摘要', chat.handoff.markdown.slice(0, 1500), '');
  }
  out.push('## 轮次目录');
  turns.forEach((t, idx) => {
    const firstLine = (t.text || '').split(/\r?\n/).find((l) => l.trim()) || '';
    const headings = (t.text || '')
      .split(/\r?\n/)
      .filter((l) => /^#{1,3}\s+/.test(l.trim()))
      .slice(0, 4)
      .map((h) => h.trim())
      .join(' | ');
    out.push(`${idx + 1}. **${t.role === 'user' ? 'User' : 'Gemini'}**: ${firstLine.slice(0, 110)}${headings ? ` 〔${headings}〕` : ''}`);
  });
  return {
    chatId: chat.chatId,
    title: chat.title,
    filePath: chatFile,
    outlineMarkdown: out.join('\n')
  };
}

function chatToMarkdown(chat, maxChars = 120000) {
  const turns = Array.isArray(chat.turns) ? chat.turns : [];
  const chunks = [`# ${chat.title || chat.chatId}\n- URL: ${chat.url || ''}\n- Turns: ${turns.length}\n`];
  for (let i = 0; i < turns.length; i++) {
    const t = turns[i];
    chunks.push(`### [${i + 1}] ${t.role === 'user' ? 'User' : 'Gemini'}\n${t.text}\n`);
  }
  const full = chunks.join('\n');
  return full.length > maxChars ? `${full.slice(0, maxChars)}\n\n...(truncated, see local file)` : full;
}

function loadVaultSettings() {
  const saved = readJsonSafe(VAULT_SETTINGS_PATH, {});
  return {
    autoArchiveEnabled: Boolean(saved?.autoArchiveEnabled),
    inactiveDays: Math.max(7, Math.min(365, Number(saved?.inactiveDays || DEFAULT_VAULT_SETTINGS.inactiveDays))),
    maxActiveChats: Math.max(20, Math.min(2000, Number(saved?.maxActiveChats || DEFAULT_VAULT_SETTINGS.maxActiveChats)))
  };
}

function saveVaultSettings(patch) {
  const cur = loadVaultSettings();
  const next = {
    autoArchiveEnabled: patch.autoArchiveEnabled !== undefined ? Boolean(patch.autoArchiveEnabled) : cur.autoArchiveEnabled,
    inactiveDays: patch.inactiveDays !== undefined ? Math.max(7, Math.min(365, Number(patch.inactiveDays) || cur.inactiveDays)) : cur.inactiveDays,
    maxActiveChats: patch.maxActiveChats !== undefined ? Math.max(20, Math.min(2000, Number(patch.maxActiveChats) || cur.maxActiveChats)) : cur.maxActiveChats
  };
  atomicWriteJson(VAULT_SETTINGS_PATH, next);
  return next;
}

function updateSearchCacheEntry(chat) {
  if (!chat || !chat.chatId) return;
  const rawText = (Array.isArray(chat.turns) ? chat.turns : []).map((t) => t.text || '').join('\n');
  vaultSearchCache.set(chat.chatId, {
    titleLower: String(chat.title || '').toLowerCase(),
    textLower: rawText.toLowerCase(),
    handoffLower: String(chat.handoff?.markdown || '').toLowerCase(),
    rawText,
    updatedAt: Number(chat.updatedAt || 0)
  });
}

function removeSearchCacheEntry(chatId) {
  if (chatId) vaultSearchCache.delete(chatId);
}

function ensureSearchCacheHydrated(idx) {
  for (const meta of idx.chats) {
    const cached = vaultSearchCache.get(meta.chatId);
    if (!cached || cached.updatedAt !== Number(meta.updatedAt || 0)) {
      const chatObj = readJsonSafe(path.join(VAULT_CHATS_DIR, `${meta.chatId}.json`), null);
      if (chatObj) {
        updateSearchCacheEntry(chatObj);
      } else {
        vaultSearchCache.set(meta.chatId, {
          titleLower: String(meta.title || '').toLowerCase(),
          textLower: String(meta.summary || '').toLowerCase(),
          handoffLower: '',
          rawText: String(meta.summary || ''),
          updatedAt: Number(meta.updatedAt || 0)
        });
      }
    }
  }
}

function runAutoArchive(idx, settings) {
  const cfg = settings || loadVaultSettings();
  const cutoffMs = Date.now() - cfg.inactiveDays * 86400 * 1000;
  const activeUnpinned = idx.chats
    .filter((c) => !c.archived && !c.pinned)
    .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));

  const toArchive = new Set();
  activeUnpinned.forEach((c, rank) => {
    const lastActive = Math.max(Number(c.updatedAt || 0), Number(c.lastAccessedAt || 0));
    if (rank >= cfg.maxActiveChats || (lastActive > 0 && lastActive < cutoffMs)) {
      toArchive.add(c.chatId);
    }
  });

  const archivedIds = [];
  if (toArchive.size > 0) {
    for (const chatId of toArchive) {
      const chatFile = path.join(VAULT_CHATS_DIR, `${chatId}.json`);
      const chatObj = readJsonSafe(chatFile, null);
      if (!chatObj) continue;
      chatObj.archived = true;
      if (!chatObj.handoff?.markdown) {
        chatObj.handoff = { markdown: synthesizeHandoffMarkdown(chatObj), updatedAt: Date.now() };
      }
      atomicWriteJson(chatFile, chatObj);
      updateSearchCacheEntry(chatObj);
      const pos = idx.chats.findIndex((x) => x.chatId === chatId);
      if (pos >= 0) {
        idx.chats[pos] = {
          ...idx.chats[pos],
          archived: true,
          hasHandoff: Boolean(chatObj.handoff?.markdown)
        };
      }
      archivedIds.push(chatId);
    }
    if (archivedIds.length > 0) {
      idx.updatedAt = Date.now();
      atomicWriteJson(VAULT_INDEX_PATH, idx);
    }
  }
  const activeCount = idx.chats.filter((c) => !c.archived).length;
  const archivedCount = idx.chats.length - activeCount;
  return { archivedIds, activeCount, archivedCount };
}

function hydrateSearchCacheAsync() {
  const idx = loadVaultIndex();
  const list = [...idx.chats];
  let cursor = 0;
  function step() {
    const end = Math.min(list.length, cursor + 10);
    for (; cursor < end; cursor++) {
      const meta = list[cursor];
      const cached = vaultSearchCache.get(meta.chatId);
      if (!cached || cached.updatedAt !== Number(meta.updatedAt || 0)) {
        const chatObj = readJsonSafe(path.join(VAULT_CHATS_DIR, `${meta.chatId}.json`), null);
        if (chatObj) updateSearchCacheEntry(chatObj);
      }
    }
    if (cursor < list.length) {
      setImmediate(step);
    } else {
      const st = loadVaultSettings();
      if (st.autoArchiveEnabled) {
        runAutoArchive(loadVaultIndex(), st);
      }
    }
  }
  setImmediate(step);
}

function loadTrashIndex() {
  const doc = readJsonSafe(VAULT_TRASH_INDEX_PATH, { version: 1, updatedAt: 0, items: [] });
  if (!Array.isArray(doc.items)) doc.items = [];
  const now = Date.now();
  const kept = [];
  let pruned = false;
  for (const item of doc.items) {
    if (!item || !item.chatId) {
      pruned = true;
      continue;
    }
    if (item.deletedAt && now - Number(item.deletedAt) > TRASH_RETENTION_MS) {
      const f = path.join(VAULT_TRASH_DIR, `${sanitizeChatId(item.chatId)}.json`);
      if (fs.existsSync(f)) {
        try { fs.unlinkSync(f); } catch {}
      }
      pruned = true;
      continue;
    }
    kept.push(item);
  }
  doc.items = kept;
  if (pruned) saveTrashIndex(doc);
  return doc;
}

function saveTrashIndex(trashIdx) {
  trashIdx.updatedAt = Date.now();
  atomicWriteJson(VAULT_TRASH_INDEX_PATH, trashIdx);
}

function moveChatToTrash(idx, chatId, reason = 'manual') {
  const safeId = sanitizeChatId(chatId);
  if (!safeId || safeId === 'gem_home_draft') return false;
  const chatFile = path.join(VAULT_CHATS_DIR, `${safeId}.json`);
  const idxMeta = idx.chats.find((c) => c.chatId === safeId);
  if (!fs.existsSync(chatFile) && !idxMeta) return false;

  const chatObj = readJsonSafe(chatFile, idxMeta ? { ...idxMeta, turns: [] } : null);
  const now = Date.now();
  if (chatObj) {
    const trashFile = path.join(VAULT_TRASH_DIR, `${safeId}.json`);
    atomicWriteJson(trashFile, {
      ...chatObj,
      chatId: safeId,
      deletedAt: now,
      deletedReason: reason
    });
  }
  if (fs.existsSync(chatFile)) {
    try { fs.unlinkSync(chatFile); } catch {}
  }

  const trashIdx = loadTrashIndex();
  const trashEntry = {
    ...(idxMeta || {}),
    chatId: safeId,
    title: chatObj?.title || idxMeta?.title || safeId,
    url: chatObj?.url || idxMeta?.url || '',
    turnCount: Array.isArray(chatObj?.turns) ? chatObj.turns.length : (idxMeta?.turnCount || 0),
    approxTokens: chatObj?.approxTokens ?? idxMeta?.approxTokens ?? 0,
    healthPct: chatObj?.healthPct ?? idxMeta?.healthPct ?? 0,
    healthLevel: chatObj?.healthLevel || idxMeta?.healthLevel || 'green',
    hasHandoff: Boolean(chatObj?.handoff?.markdown || idxMeta?.hasHandoff),
    updatedAt: chatObj?.updatedAt || idxMeta?.updatedAt || now,
    deletedAt: now,
    deletedReason: reason
  };
  trashIdx.items = [trashEntry, ...trashIdx.items.filter((it) => it.chatId !== safeId)];
  saveTrashIndex(trashIdx);

  idx.chats = idx.chats.filter((c) => c.chatId !== safeId);
  removeSearchCacheEntry(safeId);
  console.log(`[vault] moved to trash: ${safeId} reason=${reason}`);
  return true;
}

function isRootBucketId(fid) {
  const s = String(fid || '').trim();
  return !s || /^__(?:uncategorized|root)__$/i.test(s);
}

function loadVaultFolders() {
  const doc = readJsonSafe(VAULT_FOLDERS_PATH, { version: 1, updatedAt: 0, folders: [] });
  if (!Array.isArray(doc.folders)) doc.folders = [];
  return doc;
}

function saveVaultFolders(doc) {
  const clean = {
    version: 1,
    updatedAt: Date.now(),
    folders: Array.isArray(doc?.folders) ? doc.folders : []
  };
  atomicWriteJson(VAULT_FOLDERS_PATH, clean);
  return clean;
}

function upsertVaultIndex(idx, chat) {
  const pos = idx.chats.findIndex((c) => c.chatId === chat.chatId);
  const prev = pos >= 0 ? idx.chats[pos] : null;
  const summaryText = (chat.turns || []).slice(-2).map((t) => t.text).join(' ').replace(/\s+/g, ' ').slice(0, 180);
  const entry = {
    chatId: chat.chatId,
    title: chat.title || chat.chatId,
    url: chat.url || '',
    model: chat.model || '',
    folderId: chat.folderId !== undefined ? String(chat.folderId || '') : String(prev?.folderId || ''),
    folderName: chat.folderName !== undefined ? String(chat.folderName || '') : String(prev?.folderName || ''),
    folderPath: chat.folderPath !== undefined ? String(chat.folderPath || '') : String(prev?.folderPath || ''),
    updatedAt: chat.updatedAt,
    createdAt: chat.createdAt,
    lastAccessedAt: Number(chat.lastAccessedAt || chat.updatedAt || Date.now()),
    pinned: Boolean(chat.pinned),
    archived: Boolean(chat.archived),
    turnCount: (chat.turns || []).length,
    totalChars: chat.totalChars || 0,
    approxTokens: chat.approxTokens || 0,
    limitTokens: 512000,
    healthPct: chat.healthPct || 0,
    healthLevel: chat.healthLevel || 'green',
    hasHandoff: Boolean(chat.handoff?.markdown),
    summary: summaryText
  };
  if (pos >= 0) idx.chats[pos] = entry;
  else idx.chats.unshift(entry);
  idx.chats.sort((a, b) => ((b.pinned ? 1 : 0) - (a.pinned ? 1 : 0)) || ((b.updatedAt || 0) - (a.updatedAt || 0)));
  idx.updatedAt = Date.now();
  atomicWriteJson(VAULT_INDEX_PATH, idx);
  updateSearchCacheEntry(chat);
  return entry;
}

function handleVaultRequest(body) {
  const action = String(body?.action || '').trim();
  const idx = loadVaultIndex();

  if (action === 'sync') {
    const chatId = sanitizeChatId(body.chatId);
    if (chatId === 'gem_home_draft') {
      return { ok: false, ignored: true, error: 'Skipping unsaved draft' };
    }
    const chatFile = path.join(VAULT_CHATS_DIR, `${chatId}.json`);
    const existing = readJsonSafe(chatFile, {
      chatId,
      title: 'Gemini 对话',
      url: '',
      model: '',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      turns: [],
      handoff: null
    });

    const title = redactSecrets(String(body.title || existing.title || 'Gemini 对话').trim()).slice(0, 160);
    const url = String(body.url || existing.url || '').trim().slice(0, 400);
    const model = String(body.model || existing.model || '').trim().slice(0, 80);
    const mergedTurns = mergeTurnsIncremental(existing.turns, body.turns);
    const combinedText = mergedTurns.map((t) => t.text).join('\n');
    const totalChars = combinedText.length;
    const approxTokens = estimateTokensCjkAware(combinedText);
    const health = computeHealth(approxTokens);

    let folderPatch = {};
    if (body.folderId !== undefined) {
      const rawFid = String(body.folderId || '').trim().slice(0, 120);
      if (isRootBucketId(rawFid)) {
        folderPatch = { folderId: '', folderName: '', folderPath: '' };
      } else {
        const fDoc = loadVaultFolders();
        const fMeta = fDoc.folders.find((f) => f.folderId === rawFid);
        const fName = redactSecrets(String(body.folderName || fMeta?.name || '').trim()).slice(0, 120);
        const fPath = redactSecrets(String(body.folderPath || fMeta?.path || fName || '').trim()).slice(0, 240);
        folderPatch = { folderId: rawFid, folderName: fName, folderPath: fPath };
      }
    }

    const updated = {
      ...existing,
      chatId,
      title,
      url,
      model,
      ...folderPatch,
      pinned: Boolean(existing.pinned),
      archived: false,
      lastAccessedAt: Date.now(),
      createdAt: existing.createdAt || Date.now(),
      updatedAt: Date.now(),
      turns: mergedTurns,
      totalChars,
      ...health
    };

    atomicWriteJson(chatFile, updated);
    const summary = upsertVaultIndex(idx, updated);
    return { ok: true, chat: summary };
  }

  if (action === 'sync_folders') {
    const folderDoc = loadVaultFolders();
    const mergedMap = new Map(
      folderDoc.folders
        .filter((f) => f && f.folderId && !isRootBucketId(f.folderId))
        .map((f) => [f.folderId, { ...f }])
    );
    let foldersChanged = false;

    const incomingFolders = Array.isArray(body.folders) ? body.folders : [];
    for (const rawF of incomingFolders) {
      if (!rawF || typeof rawF !== 'object') continue;
      const folderId = String(rawF.folderId || '').trim().slice(0, 120);
      const name = redactSecrets(String(rawF.name || '').trim()).slice(0, 120);
      if (isRootBucketId(folderId) || !name) continue;
      const parentId = String(rawF.parentId || '').trim().slice(0, 120);
      const depth = Math.max(0, Math.min(10, Number(rawF.depth || 0) || 0));
      const fPath = redactSecrets(String(rawF.path || name).trim()).slice(0, 240);
      const order = Number(rawF.order ?? 0) || 0;

      const prev = mergedMap.get(folderId);
      if (
        !prev ||
        prev.name !== name ||
        (prev.parentId || '') !== parentId ||
        Number(prev.depth || 0) !== depth ||
        (prev.path || '') !== fPath ||
        Number(prev.order || 0) !== order
      ) {
        mergedMap.set(folderId, { folderId, name, parentId, depth, path: fPath, order });
        foldersChanged = true;
      }
    }

    const incomingAssign = new Map();
    const rawMap = body.chatToFolder && typeof body.chatToFolder === 'object' ? body.chatToFolder : {};
    for (const [rawCid, val] of Object.entries(rawMap)) {
      const cid = sanitizeChatId(rawCid);
      if (!cid || cid === 'gem_home_draft' || !val || typeof val !== 'object') continue;
      const fid = String(val.folderId || '').trim().slice(0, 120);
      if (isRootBucketId(fid)) {
        incomingAssign.set(cid, { folderId: '', folderName: '', folderPath: '' });
      } else {
        const fMeta = mergedMap.get(fid);
        const fName = redactSecrets(String(val.folderName || fMeta?.name || '').trim()).slice(0, 120);
        const fPath = redactSecrets(String(val.folderPath || fMeta?.path || fName || '').trim()).slice(0, 240);
        incomingAssign.set(cid, { folderId: fid, folderName: fName, folderPath: fPath });
      }
    }

    const changedChatIds = [];
    for (let i = 0; i < idx.chats.length; i++) {
      const meta = idx.chats[i];
      if (!meta || !meta.chatId) continue;

      let target = null;
      if (incomingAssign.has(meta.chatId)) {
        target = incomingAssign.get(meta.chatId);
      } else if (meta.folderId && mergedMap.has(meta.folderId)) {
        const fMeta = mergedMap.get(meta.folderId);
        target = {
          folderId: meta.folderId,
          folderName: fMeta.name || '',
          folderPath: fMeta.path || fMeta.name || ''
        };
      }

      if (target) {
        const curFid = String(meta.folderId || '');
        const curName = String(meta.folderName || '');
        const curPath = String(meta.folderPath || '');
        if (curFid !== target.folderId || curName !== target.folderName || curPath !== target.folderPath) {
          idx.chats[i] = {
            ...meta,
            folderId: target.folderId,
            folderName: target.folderName,
            folderPath: target.folderPath
          };
          changedChatIds.push(meta.chatId);
        }
      }
    }

    const nextFolders = Array.from(mergedMap.values()).sort((a, b) => (a.order - b.order) || String(a.name).localeCompare(String(b.name)));
    if (foldersChanged) {
      saveVaultFolders({ version: 1, folders: nextFolders });
    }
    if (changedChatIds.length > 0) {
      idx.updatedAt = Date.now();
      atomicWriteJson(VAULT_INDEX_PATH, idx);
      for (const cid of changedChatIds) {
        const chatFile = path.join(VAULT_CHATS_DIR, `${cid}.json`);
        const chatObj = readJsonSafe(chatFile, null);
        const meta = idx.chats.find((c) => c.chatId === cid);
        if (chatObj && meta) {
          chatObj.folderId = meta.folderId || '';
          chatObj.folderName = meta.folderName || '';
          chatObj.folderPath = meta.folderPath || '';
          atomicWriteJson(chatFile, chatObj);
        }
      }
    }

    return {
      ok: true,
      changed: foldersChanged || changedChatIds.length > 0,
      folderCount: nextFolders.length,
      updatedChats: changedChatIds.length
    };
  }

  if (action === 'search') {
    const query = String(body.query || '').trim().toLowerCase();
    const limit = Math.max(1, Math.min(500, Number(body.limit || 25)));
    const offset = Math.max(0, Number(body.offset || 0));
    const scope = ['active', 'archived', 'all'].includes(body.scope) ? body.scope : 'active';
    const terms = query ? query.split(/\s+/).filter(Boolean) : [];
    const results = [];

    const activeCount = idx.chats.filter((c) => !c.archived).length;
    const archivedCount = idx.chats.length - activeCount;

    if (terms.length > 0) {
      ensureSearchCacheHydrated(idx);
    }

    for (const meta of idx.chats) {
      if (terms.length === 0) {
        if (scope === 'active' && meta.archived) continue;
        if (scope === 'archived' && !meta.archived) continue;
      } else if (scope === 'archived' && !meta.archived) {
        continue;
      }

      let score = meta.pinned ? 2 : 0;
      if (!meta.archived) score += 1;
      let snippet = meta.summary || '';

      if (terms.length === 0) {
        score += 1;
      } else {
        const cached = vaultSearchCache.get(meta.chatId);
        const titleLower = cached ? cached.titleLower : (meta.title || '').toLowerCase();
        const folderLower = `${meta.folderPath || ''} ${meta.folderName || ''}`.toLowerCase();
        const textLower = cached ? cached.textLower : (meta.summary || '').toLowerCase();
        const handoffLower = cached ? cached.handoffLower : '';
        let hitCount = 0;

        for (const term of terms) {
          if (titleLower.includes(term)) {
            score += 6;
            hitCount++;
          } else if (folderLower.includes(term)) {
            score += 5;
            hitCount++;
          } else if (handoffLower.includes(term)) {
            score += 4;
            hitCount++;
          } else if (textLower.includes(term)) {
            score += 3;
            hitCount++;
            if (cached?.rawText) {
              const pos = textLower.indexOf(term);
              const start = Math.max(0, pos - 40);
              snippet = cached.rawText.slice(start, start + 180).replace(/\s+/g, ' ');
            }
          }
        }
        if (hitCount === 0) continue;
      }

      results.push({
        ...meta,
        filePath: path.join(VAULT_CHATS_DIR, `${meta.chatId}.json`),
        snippet,
        score
      });
    }

    if (terms.length === 0) {
      results.sort((a, b) => ((b.pinned ? 1 : 0) - (a.pinned ? 1 : 0)) || ((b.updatedAt || 0) - (a.updatedAt || 0)));
    } else {
      results.sort((a, b) => (b.score - a.score) || ((b.updatedAt || 0) - (a.updatedAt || 0)));
    }

    const pageItems = results.slice(offset, offset + limit);
    const trashCount = loadTrashIndex().items.length;
    const folders = loadVaultFolders().folders;
    return {
      ok: true,
      chats: pageItems,
      folders,
      total: results.length,
      offset,
      limit,
      hasMore: offset + pageItems.length < results.length,
      activeCount,
      archivedCount,
      trashCount,
      indexedChats: vaultSearchCache.size
    };
  }

  if (action === 'get') {
    const chatId = sanitizeChatId(body.chatId);
    const chatFile = path.join(VAULT_CHATS_DIR, `${chatId}.json`);
    const chat = readJsonSafe(chatFile, null);
    if (!chat) return { ok: false, error: `Chat not found: ${chatId}` };

    const pos = idx.chats.findIndex((c) => c.chatId === chatId);
    const nowTs = Date.now();
    if (pos >= 0 && nowTs - Number(idx.chats[pos].lastAccessedAt || 0) > 300000) {
      idx.chats[pos].lastAccessedAt = nowTs;
      atomicWriteJson(VAULT_INDEX_PATH, idx);
    }

    const mode = String(body.mode || 'full');
    if (mode === 'outline') {
      return { ok: true, chat: { ...chat, turns: undefined }, ...buildChatOutline(chat) };
    }
    if (mode === 'handoff') {
      const md = chat.handoff?.markdown || synthesizeHandoffMarkdown(chat);
      return { ok: true, chatId, title: chat.title, filePath: chatFile, handoffMarkdown: md };
    }
    const markdown = chatToMarkdown(chat, Number(body.maxChars || 120000));
    return { ok: true, chat, markdown, filePath: chatFile, byteSize: Buffer.byteLength(markdown, 'utf8') };
  }

  if (action === 'save_handoff') {
    const chatId = sanitizeChatId(body.chatId);
    const chatFile = path.join(VAULT_CHATS_DIR, `${chatId}.json`);
    const chat = readJsonSafe(chatFile, null);
    if (!chat) return { ok: false, error: `Chat not found: ${chatId}` };

    const rawMd = body.handoffMarkdown && String(body.handoffMarkdown).trim()
      ? redactSecrets(String(body.handoffMarkdown))
      : synthesizeHandoffMarkdown(chat);

    chat.handoff = { markdown: rawMd, updatedAt: Date.now() };
    if (body.title) chat.title = redactSecrets(String(body.title).trim()).slice(0, 160);
    chat.updatedAt = Date.now();
    atomicWriteJson(chatFile, chat);
    const summary = upsertVaultIndex(idx, chat);
    return { ok: true, chat: summary, handoffMarkdown: rawMd };
  }

  if (action === 'set_flags') {
    const chatId = sanitizeChatId(body.chatId);
    const chatFile = path.join(VAULT_CHATS_DIR, `${chatId}.json`);
    const chat = readJsonSafe(chatFile, null);
    if (!chat) return { ok: false, error: `Chat not found: ${chatId}` };
    if (typeof body.pinned === 'boolean') chat.pinned = body.pinned;
    if (typeof body.archived === 'boolean') chat.archived = body.archived;
    chat.lastAccessedAt = Date.now();
    atomicWriteJson(chatFile, chat);
    const summary = upsertVaultIndex(idx, chat);
    return { ok: true, chat: summary };
  }

  if (action === 'archive_policy') {
    const hasPatch =
      body.autoArchiveEnabled !== undefined ||
      body.inactiveDays !== undefined ||
      body.maxActiveChats !== undefined;
    const settings = hasPatch ? saveVaultSettings(body) : loadVaultSettings();
    let archiveResult = { archivedIds: [], activeCount: idx.chats.filter((c) => !c.archived).length, archivedCount: idx.chats.filter((c) => c.archived).length };
    if (body.runNow === true) {
      archiveResult = runAutoArchive(idx, settings);
    }
    return { ok: true, settings, ...archiveResult };
  }

  if (action === 'delete' || action === 'soft_delete') {
    const chatId = sanitizeChatId(body.chatId);
    if (body.permanent === true && action === 'delete') {
      const chatFile = path.join(VAULT_CHATS_DIR, `${chatId}.json`);
      if (fs.existsSync(chatFile)) fs.unlinkSync(chatFile);
      idx.chats = idx.chats.filter((c) => c.chatId !== chatId);
      idx.updatedAt = Date.now();
      atomicWriteJson(VAULT_INDEX_PATH, idx);
      removeSearchCacheEntry(chatId);
      return { ok: true, deleted: chatId, permanent: true };
    }
    const reason = String(body.reason || (action === 'soft_delete' ? 'web_delete' : 'manual')).slice(0, 64);
    const moved = moveChatToTrash(idx, chatId, reason);
    if (moved) {
      idx.updatedAt = Date.now();
      atomicWriteJson(VAULT_INDEX_PATH, idx);
    }
    return { ok: true, deleted: chatId, trashed: moved };
  }

  if (action === 'delete_batch') {
    const rawIds = Array.isArray(body.chatIds) ? body.chatIds : [];
    const delSet = new Set(rawIds.map((id) => sanitizeChatId(id)).filter(Boolean));
    const reason = String(body.reason || 'batch').slice(0, 64);
    const deleted = [];
    for (const id of delSet) {
      if (moveChatToTrash(idx, id, reason)) {
        deleted.push(id);
      }
    }
    if (deleted.length > 0) {
      idx.updatedAt = Date.now();
      atomicWriteJson(VAULT_INDEX_PATH, idx);
    }
    return { ok: true, deleted, remaining: idx.chats.length };
  }

  if (action === 'reconcile_sidebar') {
    const rawVisible = Array.isArray(body.visibleIds) ? body.visibleIds : [];
    const visibleSet = new Set(rawVisible.map((id) => sanitizeChatId(id)).filter(Boolean));
    const missingChats = idx.chats.filter(
      (c) => String(c.chatId || '').startsWith('gem_') && c.chatId !== 'gem_home_draft' && !visibleSet.has(c.chatId)
    );
    if (body.apply === true) {
      const missingIds = missingChats.map((c) => c.chatId);
      const deleted = [];
      for (const id of missingIds) {
        if (moveChatToTrash(idx, id, 'sidebar_reconcile')) {
          deleted.push(id);
        }
      }
      if (deleted.length > 0) {
        idx.updatedAt = Date.now();
        atomicWriteJson(VAULT_INDEX_PATH, idx);
      }
      return { ok: true, deleted, remaining: idx.chats.length };
    }
    return { ok: true, missingChats };
  }

  if (action === 'list_trash') {
    const trashIdx = loadTrashIndex();
    const activeCount = idx.chats.filter((c) => !c.archived).length;
    const archivedCount = idx.chats.length - activeCount;
    return {
      ok: true,
      items: trashIdx.items,
      total: trashIdx.items.length,
      activeCount,
      archivedCount,
      trashCount: trashIdx.items.length
    };
  }

  if (action === 'restore_trash') {
    const chatId = sanitizeChatId(body.chatId);
    const trashFile = path.join(VAULT_TRASH_DIR, `${chatId}.json`);
    const trashIdx = loadTrashIndex();
    const tItem = trashIdx.items.find((it) => it.chatId === chatId);
    const chatObj = readJsonSafe(trashFile, tItem ? { ...tItem, turns: [] } : null);
    if (!chatObj) return { ok: false, error: `Trash item not found: ${chatId}` };

    delete chatObj.deletedAt;
    delete chatObj.deletedReason;
    chatObj.archived = false;
    chatObj.lastAccessedAt = Date.now();
    atomicWriteJson(path.join(VAULT_CHATS_DIR, `${chatId}.json`), chatObj);
    if (fs.existsSync(trashFile)) {
      try { fs.unlinkSync(trashFile); } catch {}
    }
    trashIdx.items = trashIdx.items.filter((it) => it.chatId !== chatId);
    saveTrashIndex(trashIdx);
    const summary = upsertVaultIndex(idx, chatObj);
    return { ok: true, restored: chatId, chat: summary };
  }

  if (action === 'purge_trash') {
    const trashIdx = loadTrashIndex();
    if (body.all === true) {
      for (const it of trashIdx.items) {
        const tf = path.join(VAULT_TRASH_DIR, `${sanitizeChatId(it.chatId)}.json`);
        if (fs.existsSync(tf)) {
          try { fs.unlinkSync(tf); } catch {}
        }
      }
      const purgedCount = trashIdx.items.length;
      trashIdx.items = [];
      saveTrashIndex(trashIdx);
      return { ok: true, purgedCount };
    }
    const chatId = sanitizeChatId(body.chatId);
    const tf = path.join(VAULT_TRASH_DIR, `${chatId}.json`);
    if (fs.existsSync(tf)) {
      try { fs.unlinkSync(tf); } catch {}
    }
    trashIdx.items = trashIdx.items.filter((it) => it.chatId !== chatId);
    saveTrashIndex(trashIdx);
    return { ok: true, purged: chatId, remaining: trashIdx.items.length };
  }

  if (action === 'stats') {
    const totalTurns = idx.chats.reduce((acc, c) => acc + (c.turnCount || 0), 0);
    let recentAudit = [];
    if (fs.existsSync(AUDIT_LOG_PATH)) {
      try {
        const lines = fs.readFileSync(AUDIT_LOG_PATH, 'utf8').trim().split(/\r?\n/).slice(-25);
        recentAudit = lines
          .map((ln) => {
            try {
              const obj = JSON.parse(ln);
              return {
                ts: obj.ts || obj.time || obj.timestamp || '',
                tool: obj.tool || obj.action || obj.method || 'event',
                ok: obj.ok !== undefined ? obj.ok : true,
                summary: redactSecrets(String(obj.summary || obj.path || obj.status || '')).slice(0, 140)
              };
            } catch {
              return null;
            }
          })
          .filter(Boolean)
          .reverse();
      } catch {}
    }
    return {
      ok: true,
      vaultDir: VAULT_DIR,
      totalChats: idx.chats.length,
      totalTurns,
      recentAudit
    };
  }

  return { ok: false, error: `Unknown vault action: ${action}` };
}

// ============================================================================
// Admin Console Loopback CSRF Proxy (127.0.0.1:28791) & Folder Whitelist Sync
// ============================================================================

const ADMIN_PORT = Number(process.env.GEMINI_HUB_ADMIN_PORT || 28791);
const HUB_CONFIG_PATH = path.join(HUB_DATA_DIR, 'config.json');
const HUB_PKG_PATH = process.env.GEMINI_HUB_PKG_PATH || '';
const FOLDER_REGISTRY_PATH = path.join(HUB_DATA_DIR, 'folder-registry.json');
const ADMIN_POLICY_ALLOWLIST = new Set(['pauseWrites', 'readOnlyMode', 'disableShell', 'allowAllPaths', 'allowedRoots']);
let cachedAdminCsrf = '';
let cachedHubVersion = '';

function readHubVersionFast() {
  if (cachedHubVersion || !HUB_PKG_PATH) return cachedHubVersion;
  const pkg = readJsonSafe(HUB_PKG_PATH, null);
  if (pkg && pkg.version) cachedHubVersion = String(pkg.version);
  return cachedHubVersion;
}

function readHubConfigFast() {
  const cfg = readJsonSafe(HUB_CONFIG_PATH, {});
  return cfg && typeof cfg === 'object' ? cfg : {};
}

function normalizeWinPath(p) {
  let s = String(p || '').trim().replace(/\//g, '\\');
  if (s.length > 3) s = s.replace(/\\+$/, '');
  return s;
}

function loadMergedFolders(liveAllowedRoots) {
  const reg = readJsonSafe(FOLDER_REGISTRY_PATH, { folders: [] });
  const regList = Array.isArray(reg?.folders) ? reg.folders : [];
  const entries = [];
  const seen = new Set();

  for (const item of regList) {
    const np = normalizeWinPath(item?.path);
    if (!np) continue;
    const key = np.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    entries.push({ path: np, enabled: false, note: String(item?.note || '') });
  }

  const activeSet = new Set();
  for (const r of Array.isArray(liveAllowedRoots) ? liveAllowedRoots : []) {
    const np = normalizeWinPath(r);
    if (!np) continue;
    const key = np.toLowerCase();
    activeSet.add(key);
    if (!seen.has(key)) {
      seen.add(key);
      entries.push({ path: np, enabled: true, note: '' });
    }
  }

  for (const e of entries) {
    e.enabled = activeSet.has(e.path.toLowerCase());
  }
  return entries;
}

function saveFolderRegistry(folders) {
  const clean = (Array.isArray(folders) ? folders : []).map((f) => ({
    path: normalizeWinPath(f.path),
    enabled: Boolean(f.enabled),
    note: String(f.note || '')
  })).filter((f) => f.path);
  atomicWriteJson(FOLDER_REGISTRY_PATH, { folders: clean });
  return clean;
}

function rawAdminHttpRequest(reqPath, method = 'GET', headers = {}, bodyStr = null, timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: HOST,
        port: ADMIN_PORT,
        path: reqPath,
        method,
        headers: {
          Host: `${HOST}:${ADMIN_PORT}`,
          ...headers
        },
        timeout: timeoutMs
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          resolve({
            status: res.statusCode || 0,
            text: Buffer.concat(chunks).toString('utf8')
          });
        });
      }
    );
    req.on('timeout', () => {
      req.destroy(new Error('Admin Console request timed out'));
    });
    req.on('error', reject);
    if (bodyStr !== null) req.write(bodyStr);
    req.end();
  });
}

async function fetchAdminCsrf() {
  const res = await rawAdminHttpRequest('/', 'GET', {});
  if (res.status !== 200) {
    throw new Error(`Admin Console GET / returned HTTP ${res.status}`);
  }
  const m = res.text.match(/const\s+CSRF\s*=\s*"([a-f0-9]+)"/i);
  if (!m) {
    throw new Error('Failed to parse CSRF token from Admin Console');
  }
  cachedAdminCsrf = m[1];
  return cachedAdminCsrf;
}

async function callAdminApi(apiPath, method = 'GET', payload = null, retried = false, timeoutMs = 15000) {
  try {
    if (!cachedAdminCsrf) {
      await fetchAdminCsrf();
    }
    const headers = {
      'X-CSRF-Token': cachedAdminCsrf
    };
    let bodyStr = null;
    if (method !== 'GET' && payload !== null) {
      bodyStr = JSON.stringify(payload);
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = Buffer.byteLength(bodyStr, 'utf8');
    }
    const res = await rawAdminHttpRequest(apiPath, method, headers, bodyStr, timeoutMs);
    if (res.status === 403 && !retried) {
      cachedAdminCsrf = '';
      await fetchAdminCsrf();
      return await callAdminApi(apiPath, method, payload, true, timeoutMs);
    }
    let data = {};
    try {
      data = JSON.parse(res.text || '{}');
    } catch {
      data = { error: res.text || `HTTP ${res.status}` };
    }
    return {
      ok: res.status >= 200 && res.status < 300 && data?.ok !== false,
      status: res.status,
      data
    };
  } catch (err) {
    cachedAdminCsrf = '';
    const msg = err?.message || String(err);
    return {
      ok: false,
      adminOffline: /ECONNREFUSED|ECONNRESET|ETIMEDOUT/i.test(msg),
      status: 502,
      error: msg
    };
  }
}

async function handleAdminRequest(body) {
  const action = String(body?.action || '').trim();

  if (action === 'state') {
    // Fast-path: ping lightweight /api/audit?limit=1 (~10ms) instead of /api/state (~4s due to getAgents CLI probe)
    const ping = await callAdminApi('/api/audit?limit=1', 'GET');
    if (!ping.ok) return { ok: false, adminOffline: ping.adminOffline, error: ping.data?.error || ping.error || 'Admin API failed' };
    const cfg = readHubConfigFast();
    const allowedRoots = Array.isArray(cfg.allowedRoots) ? cfg.allowedRoots : [];
    const folders = loadMergedFolders(allowedRoots);
    const secProfile = ['power', 'standard', 'readonly'].includes(String(cfg.securityProfile || '').toLowerCase())
      ? String(cfg.securityProfile).toLowerCase()
      : 'power';
    return {
      ok: true,
      version: readHubVersionFast(),
      tunnelMode: cfg.tunnelMode || 'auto',
      policy: {
        pauseWrites: Boolean(cfg.pauseWrites),
        readOnlyMode: Boolean(cfg.readOnlyMode),
        disableShell: Boolean(cfg.disableShell),
        allowAllPaths: Boolean(cfg.allowAllPaths),
        allowedRoots,
        securityProfile: secProfile
      },
      folders
    };
  }

  if (action === 'set_policy') {
    const rawPatch = body?.patch && typeof body.patch === 'object' ? body.patch : {};
    const patch = {};
    for (const [k, v] of Object.entries(rawPatch)) {
      if (ADMIN_POLICY_ALLOWLIST.has(k)) patch[k] = v;
    }
    if (Object.keys(patch).length === 0) {
      return { ok: false, error: 'No allowed policy fields supplied' };
    }
    const res = await callAdminApi('/api/policy', 'POST', patch);
    if (!res.ok) return { ok: false, adminOffline: res.adminOffline, error: res.data?.error || res.error || 'Policy update failed' };
    return { ok: true, policy: res.data.policy, allowedRoots: res.data.allowedRoots };
  }

  if (action === 'folder_toggle' || action === 'folder_add' || action === 'folder_remove') {
    const cfg = readHubConfigFast();
    const folders = loadMergedFolders(Array.isArray(cfg.allowedRoots) ? cfg.allowedRoots : []);
    const targetPath = normalizeWinPath(body?.path);
    if (!targetPath || (action === 'folder_add' && !/^[a-zA-Z]:\\|^\\\\/.test(targetPath))) {
      return { ok: false, error: '请输入合法的本机绝对目录路径（例如 D:\\workspace）' };
    }
    const targetKey = targetPath.toLowerCase();

    if (action === 'folder_toggle') {
      const idx = folders.findIndex((f) => f.path.toLowerCase() === targetKey);
      if (idx >= 0) {
        folders[idx].enabled = typeof body?.enabled === 'boolean' ? body.enabled : !folders[idx].enabled;
      } else {
        folders.push({ path: targetPath, enabled: body?.enabled !== false, note: String(body?.note || '') });
      }
    } else if (action === 'folder_add') {
      const idx = folders.findIndex((f) => f.path.toLowerCase() === targetKey);
      if (idx >= 0) {
        folders[idx].enabled = body?.enabled !== false;
        if (body?.note !== undefined) folders[idx].note = String(body.note || '');
      } else {
        folders.push({ path: targetPath, enabled: body?.enabled !== false, note: String(body?.note || '') });
      }
    } else if (action === 'folder_remove') {
      const next = folders.filter((f) => f.path.toLowerCase() !== targetKey);
      folders.length = 0;
      folders.push(...next);
    }

    const allowedRoots = folders.filter((f) => f.enabled).map((f) => f.path);
    const polRes = await callAdminApi('/api/policy', 'POST', { allowedRoots });
    if (!polRes.ok) {
      return { ok: false, adminOffline: polRes.adminOffline, error: polRes.data?.error || polRes.error || 'Failed to update allowedRoots' };
    }
    const saved = saveFolderRegistry(folders);
    return { ok: true, folders: saved, allowedRoots: polRes.data.allowedRoots || allowedRoots };
  }

  if (action === 'pick_folder') {
    const res = await callAdminApi('/api/pick-folder', 'POST', {}, false, 125000);
    if (!res.ok) return { ok: false, adminOffline: res.adminOffline, error: res.data?.error || res.error || 'Folder picker failed' };
    return { ok: true, ...res.data };
  }

  if (action === 'checkpoints') {
    const limit = Math.max(1, Math.min(30, Number(body?.limit || 12)));
    const res = await callAdminApi(`/api/checkpoints?limit=${limit}`, 'GET');
    if (!res.ok) return { ok: false, adminOffline: res.adminOffline, error: res.data?.error || res.error || 'Failed to read checkpoints' };
    return { ok: true, checkpoints: res.data.checkpoints || [] };
  }

  if (action === 'restore_checkpoint') {
    const id = String(body?.id || '').trim();
    if (!id) return { ok: false, error: 'Missing checkpoint id' };
    const res = await callAdminApi('/api/checkpoints/restore', 'POST', { id });
    if (!res.ok) return { ok: false, adminOffline: res.adminOffline, error: res.data?.error || res.error || 'Checkpoint restore failed' };
    return { ok: true, ...res.data };
  }

  if (action === 'audit') {
    const limit = Math.max(1, Math.min(80, Number(body?.limit || 25)));
    const onlyErrors = body?.onlyErrors ? '1' : '0';
    const res = await callAdminApi(`/api/audit?limit=${limit}&onlyErrors=${onlyErrors}`, 'GET');
    if (!res.ok) return { ok: false, adminOffline: res.adminOffline, error: res.data?.error || res.error || 'Failed to read audit log' };
    return { ok: true, entries: res.data.entries || [] };
  }

  return { ok: false, error: `Unknown admin action: ${action}` };
}

// ============================================================================
// Preview Live Watch Logic (Render, Lint, SSE, Ghost State, Ref Images)
// ============================================================================

const watchers = new Map(); // projectId -> { proc, sourcePath, outDir, lastEvent }
const sseClients = new Map(); // projectId -> Set<ServerResponse>

function sanitizeProjectId(rawId) {
  return String(rawId || '').trim().replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 64);
}

function projectIdFromSourcePath(sourcePath) {
  const norm = path.resolve(sourcePath).toLowerCase();
  const base = path.basename(sourcePath, path.extname(sourcePath)).replace(/[^A-Za-z0-9\u4e00-\u9fa5_-]/g, '_').slice(0, 24) || 'doc';
  const h = crypto.createHash('sha1').update(norm).digest('hex').slice(0, 10);
  return sanitizeProjectId(`${base}_${h}`);
}

function validatePreviewSourcePath(rawPath) {
  if (!rawPath || typeof rawPath !== 'string') throw new Error('sourcePath is required');
  const resolved = path.resolve(rawPath.trim());
  if (!fs.existsSync(resolved)) throw new Error(`File not found: ${resolved}`);
  const stat = fs.statSync(resolved);
  if (!stat.isFile()) throw new Error(`Not a file: ${resolved}`);
  const ext = path.extname(resolved).toLowerCase();
  if (!ALLOWED_PREVIEW_EXTS.has(ext)) {
    throw new Error(`Unsupported file type (${ext}). Allowed: ${Array.from(ALLOWED_PREVIEW_EXTS).join(', ')}`);
  }
  const lower = resolved.toLowerCase();
  if (lower.startsWith('c:\\windows\\') || lower.includes('\\hub-data\\') || lower.includes('\\.ssh\\')) {
    throw new Error('Blocked sensitive system directory');
  }
  return resolved;
}

function loadPreviewProjects() {
  const doc = readJsonSafe(PREVIEW_PROJECTS_PATH, { projects: {} });
  if (!doc.projects || typeof doc.projects !== 'object') doc.projects = {};
  return doc;
}

function savePreviewProjectMeta(projectMeta) {
  const doc = loadPreviewProjects();
  doc.projects[projectMeta.projectId] = projectMeta;
  atomicWriteJson(PREVIEW_PROJECTS_PATH, doc);
}

function broadcastSse(projectId, eventName, data) {
  const set = sseClients.get(projectId);
  if (!set || set.size === 0) return;
  const payload = `event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of set) {
    try {
      res.write(payload);
    } catch {
      set.delete(res);
    }
  }
}

function runRenderCommand(args) {
  return new Promise((resolve, reject) => {
    const py = fs.existsSync(PYTHON_EXE) ? PYTHON_EXE : 'python';
    const child = spawn(py, [RENDER_WATCH_PY, ...args], {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe']
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => { stdout += d.toString('utf8'); });
    child.stderr.on('data', (d) => { stderr += d.toString('utf8'); });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code !== 0) {
        return reject(new Error(`render_watch exited ${code}: ${stderr || stdout}`));
      }
      resolve({ stdout, stderr });
    });
  });
}

function stopWatcher(projectId) {
  const entry = watchers.get(projectId);
  if (!entry) return false;
  watchers.delete(projectId);
  try {
    if (entry.proc && !entry.proc.killed) {
      entry.proc.kill('SIGTERM');
    }
  } catch {}
  return true;
}

function ensureWatcher(projectId, sourcePath, outDir) {
  const existing = watchers.get(projectId);
  if (existing && existing.sourcePath === sourcePath && existing.proc && !existing.proc.killed) {
    return;
  }
  if (existing) stopWatcher(projectId);

  const py = fs.existsSync(PYTHON_EXE) ? PYTHON_EXE : 'python';
  const proc = spawn(py, [
    RENDER_WATCH_PY,
    '--source', sourcePath,
    '--out', outDir,
    '--project-id', projectId,
    '--watch'
  ], {
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe']
  });

  const rec = { projectId, sourcePath, outDir, proc, startedAt: Date.now(), lastEvent: null };
  watchers.set(projectId, rec);

  let buf = '';
  proc.stdout.on('data', (chunk) => {
    buf += chunk.toString('utf8');
    const lines = buf.split(/\r?\n/);
    buf = lines.pop() || '';
    for (const ln of lines) {
      if (!ln.startsWith('EVENT:')) continue;
      try {
        const evt = JSON.parse(ln.slice(6));
        rec.lastEvent = evt;
        broadcastSse(projectId, evt.type || 'updated', evt);
      } catch {}
    }
  });
  proc.stderr.on('data', (chunk) => {
    const msg = chunk.toString('utf8').trim();
    if (msg) console.warn(`[render_watch:${projectId}]`, msg.slice(0, 300));
  });
  proc.on('close', (code) => {
    if (watchers.get(projectId)?.proc === proc) {
      watchers.delete(projectId);
      broadcastSse(projectId, 'watcher_stopped', { projectId, code });
    }
  });
}

function loadGhostState(outDir) {
  return readJsonSafe(path.join(outDir, 'ghost-state.json'), {
    projectId: '',
    updatedAt: 0,
    items: []
  });
}

async function handlePreviewRequest(body) {
  const action = String(body?.action || '').trim();

  if (action === 'bind') {
    const sourcePath = validatePreviewSourcePath(body.sourcePath);
    const projectId = body.projectId ? sanitizeProjectId(body.projectId) : projectIdFromSourcePath(sourcePath);
    const outDir = path.join(PREVIEW_DIR, projectId);
    fs.mkdirSync(outDir, { recursive: true });

    const manifestPath = path.join(outDir, 'manifest.json');
    const isFresh = !fs.existsSync(manifestPath);
    if (isFresh || body.renderNow) {
      await runRenderCommand(['--source', sourcePath, '--out', outDir, '--project-id', projectId, '--once']);
    }

    if (body.watch !== false) {
      ensureWatcher(projectId, sourcePath, outDir);
    }

    const meta = {
      projectId,
      sourcePath,
      sourceName: path.basename(sourcePath),
      outDir,
      updatedAt: Date.now()
    };
    savePreviewProjectMeta(meta);

    const manifest = readJsonSafe(manifestPath, null);
    const ghostState = loadGhostState(outDir);
    return {
      ok: true,
      project: meta,
      watching: watchers.has(projectId),
      manifest,
      ghostState
    };
  }

  if (action === 'unbind') {
    const projectId = sanitizeProjectId(body.projectId);
    const stopped = stopWatcher(projectId);
    return { ok: true, projectId, stopped };
  }

  if (action === 'list') {
    const doc = loadPreviewProjects();
    const list = Object.values(doc.projects).map((p) => {
      const m = readJsonSafe(path.join(p.outDir, 'manifest.json'), null);
      return {
        ...p,
        watching: watchers.has(p.projectId),
        version: m?.version || 0,
        totalPages: m?.totalPages || 0,
        lintCount: m?.lintCount || 0
      };
    });
    return { ok: true, projects: list };
  }

  if (action === 'manifest') {
    const projectId = sanitizeProjectId(body.projectId);
    const doc = loadPreviewProjects();
    const p = doc.projects[projectId];
    if (!p) return { ok: false, error: `Unknown projectId: ${projectId}` };
    const manifest = readJsonSafe(path.join(p.outDir, 'manifest.json'), null);
    const ghostState = loadGhostState(p.outDir);
    return { ok: true, project: p, watching: watchers.has(projectId), manifest, ghostState };
  }

  if (action === 'render_now') {
    const projectId = sanitizeProjectId(body.projectId);
    const doc = loadPreviewProjects();
    const p = doc.projects[projectId];
    if (!p) return { ok: false, error: `Unknown projectId: ${projectId}` };
    await runRenderCommand(['--source', p.sourcePath, '--out', p.outDir, '--project-id', projectId, '--once']);
    const manifest = readJsonSafe(path.join(p.outDir, 'manifest.json'), null);
    const ghostState = loadGhostState(p.outDir);
    broadcastSse(projectId, 'updated', {
      type: 'updated',
      projectId,
      version: manifest?.version || 0,
      changedPages: manifest?.changedPages || [],
      totalPages: manifest?.totalPages || 0,
      lintCount: manifest?.lintCount || 0
    });
    return { ok: true, project: p, manifest, ghostState };
  }

  if (action === 'submit_annotations') {
    const projectId = sanitizeProjectId(body.projectId);
    const doc = loadPreviewProjects();
    const p = doc.projects[projectId];
    if (!p) return { ok: false, error: `Unknown projectId: ${projectId}` };

    const refsDir = path.join(p.outDir, 'refs');
    fs.mkdirSync(refsDir, { recursive: true });
    const savedRefs = [];
    const refFiles = Array.isArray(body.refFiles) ? body.refFiles : [];

    for (const rf of refFiles) {
      const refName = path.basename(String(rf?.refName || '').trim());
      if (!/^[A-Za-z0-9_.-]+\.(png|jpg|jpeg|webp)$/i.test(refName)) continue;
      const dataUrl = String(rf?.dataUrl || '');
      const m = dataUrl.match(/^data:image\/(png|jpeg|jpg|webp);base64,([A-Za-z0-9+/=]+)$/i);
      if (!m) continue;
      const buf = Buffer.from(m[2], 'base64');
      if (buf.length > 15 * 1024 * 1024) continue;
      const dest = path.join(refsDir, refName);
      atomicWriteFile(dest, buf);
      savedRefs.push({ refName, path: dest, bytes: buf.length });
    }

    const prevGhost = loadGhostState(p.outDir);
    const incomingAnns = Array.isArray(body.annotations) ? body.annotations : [];
    const baseVersion = Number(body.baseVersion || 0);
    const normalizedItems = incomingAnns.map((ann) => ({
      id: String(ann.id || hashText(JSON.stringify(ann))),
      page: Number(ann.page || 1),
      indexInPage: Number(ann.indexInPage || ann.num || 1),
      xPct: Number(ann.xPct || 0),
      yPct: Number(ann.yPct || 0),
      wPct: Number(ann.wPct || 0),
      hPct: Number(ann.hPct || 0),
      comment: redactSecrets(String(ann.comment || '').trim()),
      refNames: Array.isArray(ann.refNames) ? ann.refNames.map((n) => path.basename(String(n))) : [],
      submittedVersion: baseVersion,
      status: ann.status === 'resolved' ? 'resolved' : 'pending',
      updatedAt: Date.now()
    }));

    const nextGhost = {
      projectId,
      sourcePath: p.sourcePath,
      updatedAt: Date.now(),
      baseVersion,
      items: normalizedItems
    };
    atomicWriteJson(path.join(p.outDir, 'ghost-state.json'), nextGhost);

    let feedbackPath = '';
    if (body.markdown) {
      feedbackPath = path.join(p.outDir, 'latest_feedback.md');
      atomicWriteFile(feedbackPath, redactSecrets(String(body.markdown)));
    }

    return { ok: true, savedRefs, ghostState: nextGhost, feedbackPath, prevCount: prevGhost.items?.length || 0 };
  }

  if (action === 'mark_resolved') {
    const projectId = sanitizeProjectId(body.projectId);
    const annotationId = String(body.annotationId || '').trim();
    const status = body.status === 'resolved' ? 'resolved' : 'needs_tweak';
    const doc = loadPreviewProjects();
    const p = doc.projects[projectId];
    if (!p) return { ok: false, error: `Unknown projectId: ${projectId}` };

    const ghostState = loadGhostState(p.outDir);
    const items = Array.isArray(ghostState.items) ? ghostState.items : [];
    let found = false;
    for (const item of items) {
      if (item.id === annotationId) {
        item.status = status;
        item.updatedAt = Date.now();
        found = true;
      }
    }
    if (status === 'resolved') {
      ghostState.items = items.filter((item) => item.status !== 'resolved');
    }
    ghostState.updatedAt = Date.now();
    atomicWriteJson(path.join(p.outDir, 'ghost-state.json'), ghostState);
    return { ok: true, found, status, ghostState };
  }

  if (action === 'lint_only') {
    const sourcePath = body.sourcePath
      ? validatePreviewSourcePath(body.sourcePath)
      : (() => {
          const p = loadPreviewProjects().projects[sanitizeProjectId(body.projectId)];
          if (!p) throw new Error('projectId or sourcePath required');
          return validatePreviewSourcePath(p.sourcePath);
        })();
    const { stdout } = await runRenderCommand(['--source', sourcePath, '--lint-only']);
    return JSON.parse(stdout);
  }

  return { ok: false, error: `Unknown preview action: ${action}` };
}

// ============================================================================
// Local PPT Layout Library (Scan, Safe Path Check, Thumbnails, Star Ratings)
// ============================================================================

function getLayoutImageMime(ext) {
  const e = String(ext || '').toLowerCase();
  if (e === '.png') return 'image/png';
  if (e === '.jpg' || e === '.jpeg') return 'image/jpeg';
  if (e === '.webp') return 'image/webp';
  if (e === '.gif') return 'image/gif';
  if (e === '.bmp') return 'image/bmp';
  return 'application/octet-stream';
}

function sanitizeLayoutRating(val) {
  const n = Math.round(Number(val));
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(5, n));
}

function resolveSafeLayoutFile(rawRelPath) {
  if (typeof rawRelPath !== 'string' || !rawRelPath.trim()) {
    const err = new Error('Missing layout path');
    err.statusCode = 400;
    throw err;
  }
  if (rawRelPath.includes('\0') || /^[A-Za-z]:/.test(rawRelPath) || /^[\\/]/.test(rawRelPath) || /^[A-Za-z][A-Za-z0-9+.-]*:/.test(rawRelPath)) {
    const err = new Error('Invalid layout path');
    err.statusCode = 403;
    throw err;
  }
  const normalized = rawRelPath.trim().replace(/\\/g, '/');
  const segments = normalized.split('/');
  for (const seg of segments) {
    if (!seg || seg === '.' || seg === '..' || seg.startsWith('.')) {
      const err = new Error('Forbidden path segment');
      err.statusCode = 403;
      throw err;
    }
  }
  const ext = path.extname(segments[segments.length - 1]).toLowerCase();
  if (!ALLOWED_LAYOUT_IMG_EXTS.has(ext)) {
    const err = new Error(`Unsupported layout image type: ${ext || '(none)'}`);
    err.statusCode = 403;
    throw err;
  }
  if (!fs.existsSync(LAYOUT_LIB_DIR)) {
    const err = new Error('Layout library directory not found');
    err.statusCode = 404;
    throw err;
  }
  const rootReal = fs.realpathSync(LAYOUT_LIB_DIR);
  const candidate = path.resolve(rootReal, ...segments);
  if (!fs.existsSync(candidate)) {
    const err = new Error('Layout file not found');
    err.statusCode = 404;
    throw err;
  }
  const targetReal = fs.realpathSync(candidate);
  const rootPrefix = rootReal.endsWith(path.sep) ? rootReal.toLowerCase() : `${rootReal.toLowerCase()}${path.sep}`;
  if (!targetReal.toLowerCase().startsWith(rootPrefix)) {
    const err = new Error('Path escapes layout library');
    err.statusCode = 403;
    throw err;
  }
  const stat = fs.statSync(targetReal);
  if (!stat.isFile()) {
    const err = new Error('Not a regular file');
    err.statusCode = 403;
    throw err;
  }
  const realExt = path.extname(targetReal).toLowerCase();
  if (!ALLOWED_LAYOUT_IMG_EXTS.has(realExt)) {
    const err = new Error('Forbidden target extension');
    err.statusCode = 403;
    throw err;
  }
  return {
    relPath: segments.join('/'),
    absPath: targetReal,
    ext: realExt,
    mime: getLayoutImageMime(realExt),
    stat
  };
}

function loadLayoutRatings() {
  const raw = readJsonSafe(LAYOUT_RATINGS_PATH, {});
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out = {};
  for (const [k, v] of Object.entries(raw)) {
    if (typeof k !== 'string' || !k) continue;
    const normKey = k.replace(/\\/g, '/').replace(/^\/+/, '');
    if (normKey) out[normKey] = sanitizeLayoutRating(v);
  }
  return out;
}

function saveLayoutRating(rawRelPath, rating) {
  const safe = resolveSafeLayoutFile(rawRelPath);
  const cleanRating = sanitizeLayoutRating(rating);
  const ratings = loadLayoutRatings();
  ratings[safe.relPath] = cleanRating;
  atomicWriteJson(LAYOUT_RATINGS_PATH, ratings);
  return {
    ok: true,
    relPath: safe.relPath,
    rating: cleanRating
  };
}

function scanLayoutLibrary() {
  if (!fs.existsSync(LAYOUT_LIB_DIR)) {
    return {
      ok: true,
      exists: false,
      rootDir: LAYOUT_LIB_DIR,
      categories: [],
      hasRootItems: false,
      total: 0,
      items: []
    };
  }
  const rootReal = fs.realpathSync(LAYOUT_LIB_DIR);
  const rootPrefix = rootReal.endsWith(path.sep) ? rootReal.toLowerCase() : `${rootReal.toLowerCase()}${path.sep}`;
  const ratings = loadLayoutRatings();
  const visitedDirs = new Set([rootReal.toLowerCase()]);
  const catSet = new Set();
  const items = [];
  let hasRootItems = false;

  const walkDir = (absDir, relDir) => {
    let entries = [];
    try {
      entries = fs.readdirSync(absDir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      if (!ent.name || ent.name.startsWith('.')) continue;
      const absChild = path.join(absDir, ent.name);
      let realChild = '';
      let st = null;
      try {
        realChild = fs.realpathSync(absChild);
        if (!realChild.toLowerCase().startsWith(rootPrefix)) continue;
        st = fs.statSync(realChild);
      } catch {
        continue;
      }
      if (st.isDirectory()) {
        const dirKey = realChild.toLowerCase();
        if (visitedDirs.has(dirKey)) continue;
        visitedDirs.add(dirKey);
        const nextRel = relDir ? `${relDir}/${ent.name}` : ent.name;
        walkDir(realChild, nextRel);
      } else if (st.isFile()) {
        const ext = path.extname(ent.name).toLowerCase();
        if (!ALLOWED_LAYOUT_IMG_EXTS.has(ext)) continue;
        const relPath = relDir ? `${relDir}/${ent.name}` : ent.name;
        if (relDir) catSet.add(relDir);
        else hasRootItems = true;
        items.push({
          relPath,
          fileName: ent.name,
          title: ent.name.replace(/\.[^.]+$/, ''),
          category: relDir,
          ext,
          size: st.size,
          mtimeMs: Math.round(st.mtimeMs),
          rating: Object.prototype.hasOwnProperty.call(ratings, relPath) ? ratings[relPath] : 0
        });
      }
    }
  };

  walkDir(rootReal, '');
  items.sort(
    (a, b) =>
      (b.rating - a.rating) ||
      (b.mtimeMs - a.mtimeMs) ||
      String(a.fileName).localeCompare(String(b.fileName), 'zh-CN', { numeric: true })
  );
  const categories = Array.from(catSet).sort((a, b) => String(a).localeCompare(String(b), 'zh-CN', { numeric: true }));
  return {
    ok: true,
    exists: true,
    rootDir: LAYOUT_LIB_DIR,
    categories,
    hasRootItems,
    total: items.length,
    items
  };
}

let thumbWorkerProc = null;
let thumbWorkerBuf = '';
let thumbWorkerIdleTimer = null;
let thumbJobSeq = 0;
const thumbPendingJobs = new Map(); // id -> { resolve, reject, timer }
const thumbInFlightFiles = new Map(); // cachePath -> Promise<{ filePath, mime }>

function killThumbWorker() {
  if (thumbWorkerIdleTimer) {
    clearTimeout(thumbWorkerIdleTimer);
    thumbWorkerIdleTimer = null;
  }
  if (thumbWorkerProc) {
    try { thumbWorkerProc.kill(); } catch {}
    thumbWorkerProc = null;
  }
  thumbWorkerBuf = '';
  for (const [id, job] of thumbPendingJobs.entries()) {
    clearTimeout(job.timer);
    job.reject(new Error('Thumbnail worker stopped'));
    thumbPendingJobs.delete(id);
  }
}

function resetThumbWorkerIdle() {
  if (thumbWorkerIdleTimer) clearTimeout(thumbWorkerIdleTimer);
  thumbWorkerIdleTimer = setTimeout(() => {
    if (thumbPendingJobs.size === 0) killThumbWorker();
  }, 60000);
  if (thumbWorkerIdleTimer.unref) thumbWorkerIdleTimer.unref();
}

function getOrSpawnThumbWorker() {
  if (thumbWorkerProc && !thumbWorkerProc.killed && thumbWorkerProc.exitCode === null) {
    resetThumbWorkerIdle();
    return thumbWorkerProc;
  }
  thumbWorkerBuf = '';
  const child = spawn(PYTHON_EXE, ['-u', THUMB_WORKER_PY], {
    windowsHide: true,
    env: { ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' },
    stdio: ['pipe', 'pipe', 'ignore']
  });
  child.stdout.on('data', (chunk) => {
    thumbWorkerBuf += chunk.toString('utf8');
    let nlIdx;
    while ((nlIdx = thumbWorkerBuf.indexOf('\n')) >= 0) {
      const line = thumbWorkerBuf.slice(0, nlIdx).trim();
      thumbWorkerBuf = thumbWorkerBuf.slice(nlIdx + 1);
      if (!line) continue;
      try {
        const msg = JSON.parse(line);
        const pending = thumbPendingJobs.get(String(msg.id || ''));
        if (pending) {
          clearTimeout(pending.timer);
          thumbPendingJobs.delete(String(msg.id || ''));
          if (msg.ok) pending.resolve(msg);
          else pending.reject(new Error(msg.error || 'Thumbnail generation failed'));
        }
      } catch {}
    }
  });
  child.on('exit', () => {
    if (thumbWorkerProc === child) thumbWorkerProc = null;
    for (const [id, job] of thumbPendingJobs.entries()) {
      clearTimeout(job.timer);
      job.reject(new Error('Thumbnail worker exited'));
      thumbPendingJobs.delete(id);
    }
  });
  child.on('error', () => {
    if (thumbWorkerProc === child) thumbWorkerProc = null;
  });
  thumbWorkerProc = child;
  resetThumbWorkerIdle();
  return child;
}

async function ensureLayoutThumb(safe) {
  const key = hashText(`${safe.relPath}|${safe.stat.size}|${Math.round(safe.stat.mtimeMs)}`);
  const cachePath = path.join(LAYOUT_THUMBS_DIR, `${key}.jpg`);
  if (fs.existsSync(cachePath)) {
    return { filePath: cachePath, mime: 'image/jpeg' };
  }
  if (safe.stat.size <= 45 * 1024 || !fs.existsSync(PYTHON_EXE) || !fs.existsSync(THUMB_WORKER_PY)) {
    return { filePath: safe.absPath, mime: safe.mime };
  }
  if (thumbInFlightFiles.has(cachePath)) {
    return await thumbInFlightFiles.get(cachePath);
  }

  const jobPromise = new Promise((resolve) => {
    try {
      const worker = getOrSpawnThumbWorker();
      const id = String(++thumbJobSeq);
      const timer = setTimeout(() => {
        thumbPendingJobs.delete(id);
        resolve({ filePath: safe.absPath, mime: safe.mime });
      }, 5000);
      thumbPendingJobs.set(id, {
        timer,
        resolve: () => {
          if (fs.existsSync(cachePath)) resolve({ filePath: cachePath, mime: 'image/jpeg' });
          else resolve({ filePath: safe.absPath, mime: safe.mime });
        },
        reject: () => resolve({ filePath: safe.absPath, mime: safe.mime })
      });
      worker.stdin.write(JSON.stringify({ id, src: safe.absPath, dst: cachePath, max_w: 360 }) + '\n', 'utf8');
    } catch {
      resolve({ filePath: safe.absPath, mime: safe.mime });
    }
  }).finally(() => {
    thumbInFlightFiles.delete(cachePath);
  });

  thumbInFlightFiles.set(cachePath, jobPromise);
  return await jobPromise;
}

function handleLayoutsRequest(body) {
  const action = String(body?.action || '').trim();
  if (action === 'list') {
    return scanLayoutLibrary();
  }
  if (action === 'rate') {
    return saveLayoutRating(body.relPath, body.rating);
  }
  return { ok: false, error: `Unknown layouts action: ${action}` };
}

// ============================================================================
// HTTP Server
// ============================================================================

const server = http.createServer(async (req, res) => {
  applyCorsHeaders(req, res);

  if (req.method === 'OPTIONS') {
    res.statusCode = 204;
    res.end();
    return;
  }

  if (!isLoopbackRemote(req)) {
    return sendJson(res, 403, { ok: false, error: 'Loopback access only' });
  }

  const urlObj = new URL(req.url || '/', `http://${HOST}:${PORT}`);
  const pathname = urlObj.pathname;

  if (req.method === 'GET' && pathname === '/health') {
    const idx = loadVaultIndex();
    const trashCount = loadTrashIndex().items.length;
    return sendJson(res, 200, {
      ok: true,
      service: 'gemini-companion-bridge',
      version: '1.5.7',
      port: PORT,
      activeWatchers: watchers.size,
      vaultChats: idx.chats.length,
      trashCount,
      indexedChats: vaultSearchCache.size
    });
  }

  if (!checkAuth(req, urlObj)) {
    return sendJson(res, 401, { ok: false, error: 'Unauthorized: invalid X-Companion-Token' });
  }

  if (req.method === 'POST' && pathname === '/local/vault') {
    try {
      const body = await readJsonBody(req);
      const out = handleVaultRequest(body);
      return sendJson(res, out.ok ? 200 : 400, out);
    } catch (err) {
      return sendJson(res, 400, { ok: false, error: err.message });
    }
  }

  if (req.method === 'POST' && pathname === '/local/admin') {
    try {
      const body = await readJsonBody(req);
      const out = await handleAdminRequest(body);
      return sendJson(res, out.ok ? 200 : (out.adminOffline ? 502 : 400), out);
    } catch (err) {
      return sendJson(res, 400, { ok: false, error: err.message });
    }
  }

  if (req.method === 'POST' && pathname === '/local/preview') {
    try {
      const body = await readJsonBody(req);
      const out = await handlePreviewRequest(body);
      return sendJson(res, out.ok ? 200 : 400, out);
    } catch (err) {
      return sendJson(res, 400, { ok: false, error: err.message });
    }
  }

  if (req.method === 'POST' && pathname === '/local/layouts') {
    try {
      const body = await readJsonBody(req);
      const out = handleLayoutsRequest(body);
      return sendJson(res, out.ok ? 200 : 400, out);
    } catch (err) {
      const status = Number(err?.statusCode) || 400;
      return sendJson(res, status, { ok: false, error: err.message });
    }
  }

  if (req.method === 'GET' && pathname === '/local/layouts/image') {
    try {
      const relPath = urlObj.searchParams.get('path') || '';
      const mode = urlObj.searchParams.get('mode') === 'full' ? 'full' : 'thumb';
      const safe = resolveSafeLayoutFile(relPath);
      const asset = mode === 'thumb' ? await ensureLayoutThumb(safe) : { filePath: safe.absPath, mime: safe.mime };
      res.writeHead(200, {
        'Content-Type': asset.mime,
        'Cache-Control': 'private, max-age=300'
      });
      fs.createReadStream(asset.filePath).pipe(res);
      return;
    } catch (err) {
      const status = Number(err?.statusCode) || 400;
      return sendJson(res, status, { ok: false, error: err.message });
    }
  }

  if (req.method === 'GET' && pathname === '/local/preview/events') {
    const projectId = sanitizeProjectId(urlObj.searchParams.get('projectId'));
    if (!projectId) return sendJson(res, 400, { ok: false, error: 'Missing projectId' });

    if (!sseClients.has(projectId)) sseClients.set(projectId, new Set());
    const set = sseClients.get(projectId);
    while (set.size >= MAX_SSE_PER_PROJECT) {
      const oldest = set.values().next().value;
      set.delete(oldest);
      try { oldest.end(); } catch {}
    }

    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-store',
      Connection: 'keep-alive'
    });
    res.write(`event: connected\ndata: ${JSON.stringify({ projectId, watching: watchers.has(projectId) })}\n\n`);
    set.add(res);

    const keepalive = setInterval(() => {
      try { res.write(': ping\n\n'); } catch {}
    }, 25000);

    req.on('close', () => {
      clearInterval(keepalive);
      set.delete(res);
    });
    return;
  }

  const assetMatch = pathname.match(/^\/local\/preview\/(page|ref)\/([A-Za-z0-9_-]+)\/([A-Za-z0-9_.-]+)$/);
  if (req.method === 'GET' && assetMatch) {
    const kind = assetMatch[1] === 'page' ? 'pages' : 'refs';
    const projectId = sanitizeProjectId(assetMatch[2]);
    const fileName = assetMatch[3];
    const targetFile = path.join(PREVIEW_DIR, projectId, kind, fileName);
    if (!fs.existsSync(targetFile)) {
      return sendJson(res, 404, { ok: false, error: 'Asset not found' });
    }
    const ext = path.extname(fileName).toLowerCase();
    const mime = ext === '.jpg' || ext === '.jpeg' ? 'image/jpeg' : ext === '.webp' ? 'image/webp' : 'image/png';
    res.writeHead(200, {
      'Content-Type': mime,
      'Cache-Control': 'no-store'
    });
    fs.createReadStream(targetFile).pipe(res);
    return;
  }

  return sendJson(res, 404, { ok: false, error: 'Not found' });
});

function shutdown() {
  for (const projectId of Array.from(watchers.keys())) {
    stopWatcher(projectId);
  }
  killThumbWorker();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1000).unref();
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
process.on('exit', () => {
  for (const projectId of Array.from(watchers.keys())) {
    stopWatcher(projectId);
  }
  killThumbWorker();
});

server.listen(PORT, HOST, () => {
  console.log(`[companion-bridge] listening on http://${HOST}:${PORT}`);
  console.log(`[companion-bridge] vault: ${VAULT_DIR}`);
  console.log(`[companion-bridge] preview: ${PREVIEW_DIR}`);
  hydrateSearchCacheAsync();
  setInterval(() => {
    const st = loadVaultSettings();
    if (st.autoArchiveEnabled) {
      runAutoArchive(loadVaultIndex(), st);
    }
  }, 3600000).unref();
});
