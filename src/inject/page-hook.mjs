import { loadAllLocales } from '../i18n/index.mjs';

export const HOOK_GLOBAL_KEY = '__AGY_REVEAL_HOOK__';
export const HOOK_VERSION = '1.0.2';

/**
 * Browser-side hook installer function. Serialized via `.toString()` and evaluated inside
 * the Antigravity Hub / IDE chat renderer over local CDP.
 *
 * Designed to be 100% self-contained (zero external imports inside the function body),
 * idempotent across heartbeats, and cleanly disposable on shutdown or watchdog expiry.
 *
 * @param {{
 *   globalKey: string,
 *   version: string,
 *   bridgeUrl: string,
 *   token: string,
 *   platform: string,
 *   locales: Record<string, Record<string, string>>,
 *   watchdogMs: number,
 * }} config
 */
export function installAntigravityRevealHook(config) {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return { active: false, reason: 'no_dom' };
  }

  const isAntigravitySurface = Boolean(
    window.__APP_CONFIG__ ||
      document.querySelector(
        '[data-testid="conversation-list-sidebar"], [data-testid="conversation-view"], [data-markdown-root], [data-testid="conversation-row-sidebar"]'
      )
  );
  if (!isAntigravitySurface) {
    return { active: false, reason: 'not_antigravity_page' };
  }

  const existing = window[config.globalKey];
  if (
    existing &&
    existing.version === config.version &&
    existing.bridgeUrl === config.bridgeUrl &&
    existing.token === config.token
  ) {
    existing.renewWatchdog?.();
    return { active: true, renewed: true, version: config.version };
  }

  if (existing && typeof existing.dispose === 'function') {
    try {
      existing.dispose();
    } catch {}
  }

  const TOKEN_HEADER = 'X-Agy-Reveal-Token';
  const MENU_ATTR = 'data-agy-reveal-injected';
  const SUBMENU_ID = 'agy-reveal-dom-submenu';
  const CACHE_TTL_MS = 2000;
  const folderCache = new Map(); // key -> { ts, items }
  const inspectCache = new Map(); // uri -> { ts, info }

  let disposed = false;
  let watchdogTimer = null;
  let domObserver = null;
  let pendingDomCtx = null;
  let activeDomSubmenu = null;

  // ---------------------------------------------------------------------------
  // Locale detection & translation (syncs with usage-monitor host-i18n + chrome.i18n)
  // ---------------------------------------------------------------------------

  function detectLocale() {
    const candidates = [
      window.__AGUsageMonitorHostI18n?.locale,
      typeof chrome !== 'undefined' && chrome?.i18n?.getUILanguage
        ? chrome.i18n.getUILanguage()
        : '',
      document.documentElement?.lang,
      navigator?.language,
      'en',
    ];
    for (const c of candidates) {
      const s = String(c || '').trim();
      if (s) return s;
    }
    return 'en';
  }

  function resolveLocaleCode(rawLocale) {
    const raw = String(rawLocale || '').trim().replace(/_/g, '-');
    const locales = config.locales || {};
    if (!raw) return 'en';
    const lowerMap = {};
    for (const k of Object.keys(locales)) lowerMap[k.toLowerCase()] = k;
    const lower = raw.toLowerCase();
    if (lowerMap[lower]) return lowerMap[lower];
    if (lower.startsWith('zh')) {
      if (/(?:^|-)(?:tw|hk|mo|hant)(?:$|-)/.test(lower)) return lowerMap['zh-tw'] || 'en';
      return lowerMap['zh-cn'] || 'en';
    }
    if (lower === 'pt' || lower.startsWith('pt-')) return lowerMap['pt-br'] || 'en';
    const base = lower.split('-')[0];
    if (lowerMap[base]) return lowerMap[base];
    return 'en';
  }

  function t(key, params) {
    const locales = config.locales || {};
    const code = resolveLocaleCode(detectLocale());
    const bundle = locales[code] || locales.en || {};
    const fallback = locales.en || {};
    let str = bundle[key] ?? fallback[key] ?? key;
    if (params) {
      for (const [k, v] of Object.entries(params)) {
        str = str.split(`{${k}}`).join(String(v ?? ''));
      }
    }
    return str;
  }

  function getRevealLabel() {
    if (config.platform === 'darwin') return t('reveal.darwin');
    if (config.platform === 'linux') return t('reveal.linux');
    return t('reveal.win32');
  }

  // ---------------------------------------------------------------------------
  // URI & Path helpers (pure browser side for instant fallback & clipboard copy)
  // ---------------------------------------------------------------------------

  function stripFragmentAndQuery(rawUri) {
    try {
      const u = new URL(rawUri);
      u.hash = '';
      u.search = '';
      return u.toString();
    } catch {
      return String(rawUri || '').split('#')[0].split('?')[0];
    }
  }

  function stripTrailingSlashUri(cleanUri) {
    if (!cleanUri) return '';
    // Keep file:///C:/ or file:/// intact
    if (/^file:\/\/\/(?:[a-zA-Z](?::|%3A)\/?)?$/i.test(cleanUri)) return cleanUri;
    return cleanUri.replace(/\/+$/, '');
  }

  function fileUriToOsPath(rawUri) {
    const raw = String(rawUri || '').trim();
    if (!raw) return '';
    if (!/^file:/i.test(raw)) return raw;
    try {
      const u = new URL(raw);
      const decoded = decodeURIComponent(u.pathname);
      if (config.platform === 'win32') {
        if (u.hostname && u.hostname.toLowerCase() !== 'localhost') {
          return (`\\\\${u.hostname}${decoded.replace(/\//g, '\\')}`).replace(/\\+$/, '');
        }
        if (/^\/[a-zA-Z]:(?:\/|$)/.test(decoded)) {
          const drive = decoded[1].toUpperCase();
          const rest = decoded.slice(3).replace(/\//g, '\\') || '\\';
          const full = `${drive}:${rest}`;
          return /^[A-Z]:\\$/.test(full) ? full : full.replace(/\\+$/, '');
        }
        return decoded.replace(/\//g, '\\').replace(/\\+$/, '');
      }
      return decoded === '/' ? '/' : decoded.replace(/\/+$/, '');
    } catch {
      return raw;
    }
  }

  async function copyToClipboard(text) {
    const val = String(text || '');
    if (!val) return;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(val);
        return;
      }
    } catch {}
    try {
      const ta = document.createElement('textarea');
      ta.value = val;
      ta.setAttribute('readonly', '');
      ta.style.cssText = 'position:fixed;left:-9999px;top:-9999px;opacity:0;';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
    } catch {}
  }

  // ---------------------------------------------------------------------------
  // Loopback Bridge RPC helpers (protected by 256-bit token)
  // ---------------------------------------------------------------------------

  async function bridgeFetchJson(pathAndQuery, { method = 'GET', body = null, timeoutMs = 400 } = {}) {
    const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
    try {
      const headers = { [TOKEN_HEADER]: config.token };
      const init = { method, headers, cache: 'no-store' };
      if (ctrl) init.signal = ctrl.signal;
      if (body !== null) {
        headers['Content-Type'] = 'application/json';
        init.body = JSON.stringify(body);
      }
      const resp = await fetch(`${config.bridgeUrl}${pathAndQuery}`, init);
      if (!resp.ok) return null;
      return await resp.json();
    } catch {
      return null;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async function fetchChatFolders(cascadeId) {
    const lang = detectLocale();
    const key = `${cascadeId}|${lang}`;
    const now = Date.now();
    const cached = folderCache.get(key);
    if (cached && now - cached.ts < CACHE_TTL_MS) return cached.items;

    const data = await bridgeFetchJson(
      `/api/chat-folders?id=${encodeURIComponent(cascadeId)}&lang=${encodeURIComponent(lang)}`,
      { timeoutMs: 450 }
    );
    const items = Array.isArray(data?.items) ? data.items : null;
    if (items) {
      folderCache.set(key, { ts: now, items });
      if (folderCache.size > 64) folderCache.clear();
    }
    return items;
  }

  async function inspectFileTarget(rawUri) {
    const clean = stripFragmentAndQuery(rawUri);
    const now = Date.now();
    const cached = inspectCache.get(clean);
    if (cached && now - cached.ts < CACHE_TTL_MS) return cached.info;

    const data = await bridgeFetchJson(
      `/api/inspect-path?uri=${encodeURIComponent(clean)}`,
      { timeoutMs: 250 }
    );
    if (data && data.ok) {
      const info = {
        exists: Boolean(data.exists),
        isDirectory: Boolean(data.isDirectory),
        fsPath: String(data.fsPath || ''),
      };
      inspectCache.set(clean, { ts: now, info });
      if (inspectCache.size > 64) inspectCache.clear();
      return info;
    }
    return null;
  }

  async function openOrRevealPath(targetPathOrUri, mode) {
    const cleanUri = /^file:/i.test(targetPathOrUri)
      ? stripTrailingSlashUri(stripFragmentAndQuery(targetPathOrUri))
      : '';

    // Prefer native Electron revealInFilePicker for file:// reveal (supports WSL path mapping natively)
    if (
      mode === 'reveal' &&
      cleanUri &&
      typeof window.electronNative?.revealInFilePicker === 'function'
    ) {
      try {
        await window.electronNative.revealInFilePicker(cleanUri);
        return;
      } catch {
        // Fall through to loopback bridge OS opener
      }
    }

    await bridgeFetchJson('/api/open-path', {
      method: 'POST',
      body: { path: targetPathOrUri, mode: mode === 'reveal' ? 'reveal' : 'open' },
      timeoutMs: 3000,
    });
  }

  // ---------------------------------------------------------------------------
  // React Fiber menu discovery & Electron native menu serialization
  // ---------------------------------------------------------------------------

  function getReactPropByPrefix(el, prefix) {
    if (!el) return null;
    const keys = Object.keys(el);
    for (let i = 0; i < keys.length; i += 1) {
      if (keys[i].startsWith(prefix)) return el[keys[i]];
    }
    return null;
  }

  function isMenuItemArray(arr) {
    if (!Array.isArray(arr) || arr.length === 0) return false;
    return arr.some(
      (x) =>
        x &&
        typeof x === 'object' &&
        (x.type === 'separator' || typeof x.label === 'string' || typeof x.onClick === 'function')
    );
  }

  function findContextMenuItemsFromFiber(el, event, maxDepth = 160) {
    const startFiber = getReactPropByPrefix(el, '__reactFiber$');
    const candidates = [startFiber, startFiber?.alternate].filter(Boolean);
    for (const root of candidates) {
      let fiber = root;
      for (let i = 0; i < maxDepth && fiber; i += 1) {
        const p = fiber.memoizedProps;
        if (p && typeof p === 'object' && 'items' in p && 'children' in p) {
          const looksLikeMenuWrapper =
            'nativeOnly' in p ||
            'disableLegacyFallback' in p ||
            'preserveEditableContextMenu' in p ||
            'disabled' in p ||
            'className' in p;
          if (looksLikeMenuWrapper) {
            let raw = null;
            try {
              raw = typeof p.items === 'function' ? p.items(event, {}) : p.items;
            } catch {
              raw = null;
            }
            if (isMenuItemArray(raw)) {
              return raw;
            }
          }
        }
        fiber = fiber.return;
      }
    }
    return [];
  }

  function formatAccelerator(acc) {
    if (typeof acc !== 'string' || !acc) return undefined;
    return acc
      .replace(/\u2303/g, 'Control+')
      .replace(/\u2325/g, 'Alt+')
      .replace(/\u21e7/g, 'Shift+')
      .replace(/\u2318/g, 'CmdOrCtrl+')
      .replace(/\u23ce/g, 'Enter');
  }

  function escapeNativeMenuLabel(label, id) {
    const str = String(label ?? '');
    // Electron/Win32 & GTK treat a single `&` as a keyboard mnemonic accelerator;
    // escape `&` -> `&&` for our own injected items on non-macOS platforms.
    if (config.platform !== 'darwin' && String(id || '').startsWith('agy-reveal-')) {
      return str.replace(/&/g, '&&');
    }
    return str;
  }

  function serializeForNativeMenu(items, callbacks, prefix = 'agy-m') {
    const out = [];
    for (let i = 0; i < items.length; i += 1) {
      const d = items[i];
      if (!d || typeof d !== 'object') continue;
      if (d.type === 'separator') {
        out.push({ type: 'separator' });
        continue;
      }
      const id = d.id || `${prefix}-${i}`;
      const fn = typeof d.onClick === 'function' ? d.onClick : typeof d.click === 'function' ? d.click : null;
      if (fn) callbacks.set(id, fn);

      const hasSub = Array.isArray(d.items) && d.items.length > 0;
      const entry = {
        id,
        label: escapeNativeMenuLabel(d.nativeLabel ?? d.label ?? '', id),
        type: hasSub
          ? 'submenu'
          : d.type && d.type !== 'item' && d.type !== 'label'
            ? d.type
            : 'normal',
        checked: d.checked,
        disabled: d.type === 'label' ? true : Boolean(d.disabled ?? (d.enabled === false)),
        accelerator: formatAccelerator(d.accelerator),
      };
      if (hasSub) {
        entry.submenu = serializeForNativeMenu(d.items, callbacks, `${id}-sub`);
      }
      out.push(entry);
    }
    return out;
  }

  async function showNativeMenu(items) {
    const callbacks = new Map();
    const template = serializeForNativeMenu(items, callbacks);
    if (template.length === 0) return;
    const chosenId = await window.electronNative.showContextMenu(template);
    if (chosenId && callbacks.has(chosenId)) {
      callbacks.get(chosenId)();
    }
  }

  // ---------------------------------------------------------------------------
  // Menu composition builders
  // ---------------------------------------------------------------------------

  function buildFileActionItems(rawUri, inspectInfo) {
    const cleanUri = stripFragmentAndQuery(rawUri);
    const displayPath = inspectInfo?.fsPath || fileUriToOsPath(cleanUri);
    const isDir = inspectInfo
      ? Boolean(inspectInfo.isDirectory)
      : /\/$/.test(cleanUri);

    if (isDir) {
      return [
        {
          id: 'agy-reveal-open-folder',
          label: t('file.openFolder'),
          onClick: () => {
            void openOrRevealPath(displayPath || cleanUri, 'open');
          },
        },
        {
          id: 'agy-reveal-copy-path',
          label: t('file.copyPath'),
          onClick: () => {
            void copyToClipboard(displayPath);
          },
        },
      ];
    }

    return [
      {
        id: 'agy-reveal-in-os',
        label: getRevealLabel(),
        onClick: () => {
          void openOrRevealPath(cleanUri, 'reveal');
        },
      },
      {
        id: 'agy-reveal-open-default',
        label: t('file.openDefault'),
        onClick: () => {
          void openOrRevealPath(displayPath || cleanUri, 'open');
        },
      },
      {
        id: 'agy-reveal-copy-path',
        label: t('file.copyPath'),
        onClick: () => {
          void copyToClipboard(displayPath);
        },
      },
    ];
  }

  function insertOpenSubmenuIntoChatItems(nativeItems, folderItems) {
    const list = Array.isArray(nativeItems) ? [...nativeItems] : [];
    const subItems = (folderItems || []).map((it) => {
      if (it.type === 'separator') return { id: it.id, type: 'separator' };
      return {
        id: it.id,
        label: it.label,
        disabled: Boolean(it.disabled),
        onClick: it.path
          ? () => {
              void openOrRevealPath(it.path, it.mode || 'open');
            }
          : undefined,
      };
    });

    if (subItems.length === 0) return list;

    const openItem = {
      id: 'agy-reveal-chat-open',
      label: t('chat.open'),
      type: 'submenu',
      items: subItems,
    };

    // Place in the Copy / Branch (fork) / Split category, directly after Split
    const anchorIds = ['split', 'fork', 'copy'];
    let insertIdx = -1;
    for (const anchor of anchorIds) {
      const idx = list.findIndex(
        (x) => x && (x.id === anchor || x.testId === `conversation-${anchor}-submenu`)
      );
      if (idx !== -1) {
        insertIdx = idx + 1;
        break;
      }
    }

    if (insertIdx === -1) {
      // Fallback: before the last separator, or at the end
      let lastSep = -1;
      for (let i = list.length - 1; i >= 0; i -= 1) {
        if (list[i]?.type === 'separator') {
          lastSep = i;
          break;
        }
      }
      insertIdx = lastSep !== -1 ? lastSep : list.length;
    }

    list.splice(insertIdx, 0, openItem);
    return list;
  }

  // ---------------------------------------------------------------------------
  // Base UI HTML menu integration (sidebar "..." kebab menu + IDE fallback)
  // ---------------------------------------------------------------------------

  const SVG_NS = 'http://www.w3.org/2000/svg';
  const ICON_PATHS = {
    folder_open:
      'M160-160q-33 0-56.5-23.5T80-240v-480q0-33 23.5-56.5T160-800h240l80 80h320q33 0 56.5 23.5T880-640H447l-80-80H160v480l96-320h684L837-217q-8 26-29.5 41.5T760-160H160Zm84-80h516l72-240H316l-72 240Zm0 0 72-240-72 240Zm-84-400v-80 80Z',
    folder:
      'M160-160q-33 0-56.5-23.5T80-240v-480q0-33 23.5-56.5T160-800h240l80 80h320q33 0 56.5 23.5T880-640v400q0 33-23.5 56.5T800-160H160Zm0-80h640v-400H447l-80-80H160v480Zm0 0v-480 480Z',
    scratch:
      'M240-80q-33 0-56.5-23.5T160-160v-640q0-33 23.5-56.5T240-880h320l240 240v480q0 33-23.5 56.5T720-80H240Zm280-520v-200H240v640h480v-440H520ZM240-800v200-200 640-640Z',
    uploaded:
      'M440-200h80v-167l64 64 56-57-160-160-160 160 57 56 63-63v167ZM240-80q-33 0-56.5-23.5T160-160v-640q0-33 23.5-56.5T240-880h320l240 240v480q0 33-23.5 56.5T720-80H240Zm280-520v-200H240v640h480v-440H520ZM240-800v200-200 640-640Z',
    logs:
      'M240-80q-50 0-85-35t-35-85v-120h120v-560l60 60 60-60 60 60 60-60 60 60 60-60 60 60 60-60 60 60 60-60v680q0 50-35 85t-85 35H240Zm480-80q17 0 28.5-11.5T760-200v-560H320v440h360v120q0 17 11.5 28.5T720-160ZM360-600v-80h240v80H360Zm0 120v-80h240v80H360Zm320-120q-17 0-28.5-11.5T640-640q0-17 11.5-28.5T680-680q17 0 28.5 11.5T720-640q0 17-11.5 28.5T680-600Zm0 120q-17 0-28.5-11.5T640-520q0-17 11.5-28.5T680-560q17 0 28.5 11.5T720-520q0 17-11.5 28.5T680-480Z',
    steps:
      'M160-160q-33 0-56.5-23.5T80-240v-480q0-33 23.5-56.5T160-800h640q33 0 56.5 23.5T880-720v480q0 33-23.5 56.5T800-160H160Zm0-80h640v-400H160v400Zm140-40-56-56 103-104-104-104 57-56 160 160-160 160Zm180 0v-80h240v80H480Z',
    tasks:
      'm612-292 56-56-148-148v-184h-80v216l172 172ZM480-80q-83 0-156-31.5T197-197q-54-54-85.5-127T80-480q0-83 31.5-156T197-763q54-54 127-85.5T480-880q83 0 156 31.5T763-763q54 54 85.5 127T880-480q0 83-31.5 156T763-197q-54 54-127 85.5T480-80Zm0-80q133 0 226.5-93.5T800-480q0-133-93.5-226.5T480-800q-133 0-226.5 93.5T160-480q0 133 93.5 226.5T480-160Z',
    subagents:
      'M160-360q-50 0-85-35t-35-85q0-50 35-85t85-35v-80q0-33 23.5-56.5T240-760h120q0-50 35-85t85-35q50 0 85 35t35 85h120q33 0 56.5 23.5T800-680v80q50 0 85 35t35 85q0 50-35 85t-85 35v160q0 33-23.5 56.5T720-120H240q-33 0-56.5-23.5T160-200v-160Zm200-80q25 0 42.5-17.5T420-500q0-25-17.5-42.5T360-560q-25 0-42.5 17.5T300-500q0 25 17.5 42.5T360-440Zm240 0q25 0 42.5-17.5T660-500q0-25-17.5-42.5T600-560q-25 0-42.5 17.5T540-500q0 25 17.5 42.5T600-440ZM320-280h320v-80H320v80Zm-80 80h480v-480H240v480Zm240-240Z',
    browser:
      'M480-80q-82 0-155-31.5t-127.5-86Q143-252 111.5-325T80-480q0-83 31.5-155.5t86-127Q252-817 325-848.5T480-880q83 0 155.5 31.5t127 86q54.5 54.5 86 127T880-480q0 82-31.5 155t-86 127.5q-54.5 54.5-127 86T480-80Zm0-82q26-36 45-75t31-83H404q12 44 31 83t45 75Zm-104-16q-18-33-31.5-68.5T322-320H204q29 50 72.5 87t99.5 55Zm208 0q56-18 99.5-55t72.5-87H638q-9 38-22.5 73.5T584-178ZM170-400h136q-3-20-4.5-39.5T300-480q0-21 1.5-40.5T306-560H170q-5 20-7.5 39.5T160-480q0 21 2.5 40.5T170-400Zm216 0h188q3-20 4.5-39.5T580-480q0-21-1.5-40.5T574-560H386q-3 20-4.5 39.5T380-480q0 21 1.5 40.5T386-400Zm268 0h136q5-20 7.5-39.5T800-480q0-21-2.5-40.5T790-560H654q3 20 4.5 39.5T660-480q0 21-1.5 40.5T654-400Zm-16-240h118q-29-50-72.5-87T584-782q18 33 31.5 68.5T638-640Zm-234 0h152q-12-44-31-83t-45-75q-26 36-45 75t-31 83Zm-200 0h118q9-38 22.5-73.5T376-782q-56 18-99.5 55T204-640Z',
    media:
      'M200-120q-33 0-56.5-23.5T120-200v-560q0-33 23.5-56.5T200-840h560q33 0 56.5 23.5T840-760v560q0 33-23.5 56.5T760-120H200Zm0-80h560v-560H200v560Zm40-80h480L570-480 450-320l-90-120-120 160Zm-40 80v-560 560Z',
    database:
      'M480-120q-151 0-255.5-46.5T120-280v-400q0-66 105.5-113T480-840q149 0 254.5 47T840-680v400q0 67-104.5 113.5T480-120Zm0-479q89 0 179-25.5T760-679q-11-29-100.5-55T480-760q-91 0-178.5 25.5T200-679q14 30 101.5 55T480-599Zm0 199q42 0 81-4t74.5-11.5q35.5-7.5 67-18.5t57.5-25v-120q-26 14-57.5 25t-67 18.5Q600-528 561-524t-81 4q-42 0-82-4t-75.5-11.5Q287-543 256-554t-56-25v120q25 14 56 25t66.5 18.5Q358-408 398-404t82 4Zm0 200q46 0 93.5-7t87.5-18.5q40-11.5 67-26t32-29.5v-98q-26 14-57.5 25t-67 18.5Q600-328 561-324t-81 4q-42 0-82-4t-75.5-11.5Q287-343 256-354t-56-25v99q5 15 31.5 29t66.5 25.5q40 11.5 88 18.5t94 7Z',
    open_in_new:
      'M200-120q-33 0-56.5-23.5T120-200v-560q0-33 23.5-56.5T200-840h280v80H200v560h560v-280h80v280q0 33-23.5 56.5T760-120H200Zm188-212-56-56 372-372H560v-80h280v280h-80v-144L388-332Z',
    content_copy:
      'M360-240q-33 0-56.5-23.5T280-320v-480q0-33 23.5-56.5T360-880h360q33 0 56.5 23.5T800-800v480q0 33-23.5 56.5T720-240H360Zm0-80h360v-480H360v480ZM200-80q-33 0-56.5-23.5T120-160v-560h80v560h440v80H200Zm160-240v-480 480Z',
    chevron_right: 'M504-480 320-664l56-56 240 240-240 240-56-56 184-184Z',
  };

  function createIconSvg(name, extraClass = '') {
    const d = ICON_PATHS[name];
    if (!d || typeof document.createElementNS !== 'function') return null;
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('xmlns', SVG_NS);
    svg.setAttribute('width', '16');
    svg.setAttribute('height', '16');
    svg.setAttribute('viewBox', '0 -960 960 960');
    svg.setAttribute('fill', 'currentColor');
    svg.setAttribute('aria-hidden', 'true');
    if (extraClass) svg.setAttribute('class', extraClass);
    const p = document.createElementNS(SVG_NS, 'path');
    p.setAttribute('d', d);
    svg.appendChild(p);
    return svg;
  }

  function iconNameForFolderId(id) {
    const s = String(id || '');
    if (s.startsWith('agy-reveal-ws-')) return 'folder';
    if (s === 'agy-reveal-artifacts') return 'folder_open';
    if (s === 'agy-reveal-scratch') return 'scratch';
    if (s === 'agy-reveal-uploaded') return 'uploaded';
    if (s === 'agy-reveal-logs') return 'logs';
    if (s === 'agy-reveal-steps') return 'steps';
    if (s === 'agy-reveal-tasks') return 'tasks';
    if (s === 'agy-reveal-subagents') return 'subagents';
    if (s === 'agy-reveal-browser-sandbox') return 'browser';
    if (s === 'agy-reveal-temp-media') return 'media';
    if (s === 'agy-reveal-db') return 'database';
    if (s === 'agy-reveal-in-os' || s === 'agy-reveal-open-folder') return 'folder_open';
    if (s === 'agy-reveal-open-default') return 'open_in_new';
    if (s === 'agy-reveal-copy-path') return 'content_copy';
    return 'folder';
  }

  let activeDomTrigger = null;

  function closeDomSubmenu() {
    if (activeDomTrigger) {
      try {
        activeDomTrigger.removeAttribute('data-popup-open');
        activeDomTrigger.removeAttribute('data-highlighted');
        activeDomTrigger.style.background = '';
      } catch {}
      activeDomTrigger = null;
    }
    if (activeDomSubmenu) {
      try {
        activeDomSubmenu.remove();
      } catch {}
      activeDomSubmenu = null;
    }
  }

  function closeOpenDomMenus() {
    closeDomSubmenu();
    try {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    } catch {}
  }

  function createDomMenuItem(
    label,
    {
      disabled = false,
      hasArrow = false,
      iconName = '',
      classTemplate = '',
      chevronTemplate = null,
      onClick = null,
    } = {}
  ) {
    const btn = document.createElement('div');
    btn.setAttribute('role', 'menuitem');
    btn.setAttribute(MENU_ATTR, '1');
    if (disabled) btn.setAttribute('data-disabled', '');

    if (classTemplate) {
      btn.className = classTemplate;
    } else {
      btn.className =
        'agy-overlay-item w-full px-2 py-1 text-left text-compact cursor-pointer outline-none no-focus-ring transition-colors select-none flex items-center gap-1.5 rounded-md';
      btn.style.cssText = [
        'font-size: 13px',
        'line-height: 1.35',
        'padding: 5px 8px',
        'border-radius: 6px',
        'display: flex',
        'align-items: center',
        'gap: 8px',
        'color: var(--foreground, inherit)',
        disabled ? 'opacity: 0.45; cursor: not-allowed; pointer-events: none;' : 'cursor: pointer;',
      ].join(';');
    }

    const iconEl = iconName ? createIconSvg(iconName, 'shrink-0') : null;
    if (iconEl) btn.appendChild(iconEl);

    const span = document.createElement('span');
    span.className = 'truncate flex-1 min-w-0';
    span.textContent = label;
    btn.appendChild(span);

    if (hasArrow) {
      let arrowEl = null;
      if (chevronTemplate && typeof chevronTemplate.cloneNode === 'function') {
        arrowEl = chevronTemplate.cloneNode(true);
      } else {
        arrowEl = createIconSvg('chevron_right', 'shrink-0 text-muted-foreground ml-auto');
      }
      if (arrowEl) {
        btn.appendChild(arrowEl);
      } else {
        const fallbackArrow = document.createElement('span');
        fallbackArrow.textContent = '\u203A';
        fallbackArrow.style.cssText = 'margin-left: auto; opacity: 0.65; font-size: 15px; line-height: 1;';
        btn.appendChild(fallbackArrow);
      }
    }

    if (!disabled) {
      btn.addEventListener('mouseenter', () => {
        btn.setAttribute('data-highlighted', '');
        if (!classTemplate) btn.style.background = 'var(--secondary, rgba(128,128,128,0.18))';
      });
      btn.addEventListener('mouseleave', () => {
        if (activeDomTrigger !== btn) {
          btn.removeAttribute('data-highlighted');
          if (!classTemplate) btn.style.background = '';
        }
      });
      if (onClick) {
        // Stop pointerdown so Base UI outside-click dismissal does not kill the submenu before click fires
        btn.addEventListener('pointerdown', (ev) => {
          ev.preventDefault();
          ev.stopPropagation();
        });
        btn.addEventListener('click', (ev) => {
          ev.preventDefault();
          ev.stopPropagation();
          closeOpenDomMenus();
          onClick();
        });
      }
    }
    return btn;
  }

  function createDomSeparator(sepClassTemplate = '') {
    const sep = document.createElement('div');
    sep.setAttribute('role', 'separator');
    sep.setAttribute(MENU_ATTR, '1');
    if (sepClassTemplate) {
      sep.className = sepClassTemplate;
    } else {
      sep.className = 'h-px my-1 bg-border -mx-1';
      sep.style.cssText =
        'height: 1px; margin: 4px -4px; background: var(--border, rgba(128,128,128,0.22));';
    }
    return sep;
  }

  function showDomSubmenuForTrigger(triggerEl, folderItems, hostMenuEl, styleHints) {
    closeDomSubmenu();
    const pop = document.createElement('div');
    pop.id = SUBMENU_ID;
    pop.setAttribute('role', 'menu');
    pop.setAttribute(MENU_ATTR, '1');

    if (styleHints.menuClass) {
      pop.className = styleHints.menuClass;
    } else {
      pop.className =
        'agy-overlay bg-card text-foreground rounded-[10px] border border-border shadow-md outline-none no-focus-ring min-w-[180px] p-1 flex flex-col gap-px';
    }

    const rect = triggerEl.getBoundingClientRect();
    const left = Math.round(rect.right + 4);
    const top = Math.round(Math.max(8, Math.min(rect.top - 4, window.innerHeight - 260)));
    pop.style.position = 'fixed';
    pop.style.left = `${left}px`;
    pop.style.top = `${top}px`;
    pop.style.zIndex = '9999';
    pop.style.minWidth = '200px';
    pop.style.maxWidth = '340px';
    if (!styleHints.menuClass) {
      pop.style.background = 'var(--popover, var(--card, #1e1e1e))';
      pop.style.color = 'var(--popover-foreground, var(--foreground, #f5f5f5))';
      pop.style.border = '1px solid var(--border, rgba(128,128,128,0.28))';
      pop.style.borderRadius = '10px';
      pop.style.padding = '4px';
      pop.style.boxShadow = '0 8px 24px rgba(0,0,0,0.35)';
    }

    pop.addEventListener('pointerdown', (ev) => {
      ev.stopPropagation();
    });

    for (const item of folderItems) {
      if (item.type === 'separator') {
        pop.appendChild(createDomSeparator(styleHints.sepClass));
      } else {
        pop.appendChild(
          createDomMenuItem(item.label, {
            disabled: Boolean(item.disabled),
            iconName: item.disabled ? '' : iconNameForFolderId(item.id),
            classTemplate: styleHints.itemClass,
            onClick: item.path
              ? () => {
                  void openOrRevealPath(item.path, item.mode || 'open');
                }
              : null,
          })
        );
      }
    }

    // Mount inside document.body so fixed coordinates aren't clipped by transformed ancestors
    document.body.appendChild(pop);
    const popRect = pop.getBoundingClientRect();
    if (popRect.right > window.innerWidth - 8) {
      pop.style.left = `${Math.max(8, Math.round(rect.left - popRect.width - 4))}px`;
    }
    if (popRect.bottom > window.innerHeight - 8) {
      pop.style.top = `${Math.max(8, Math.round(window.innerHeight - popRect.height - 8))}px`;
    }
    activeDomSubmenu = pop;
    activeDomTrigger = triggerEl;
    triggerEl.setAttribute('data-popup-open', '');
    triggerEl.setAttribute('data-highlighted', '');
    if (!styleHints.triggerClass) {
      triggerEl.style.background = 'var(--secondary, rgba(128,128,128,0.18))';
    }
    return pop;
  }

  async function tryDecorateDomMenu(menuEl) {
    if (!menuEl || menuEl.getAttribute(MENU_ATTR) || menuEl.id === SUBMENU_ID) return;
    if (!pendingDomCtx || Date.now() - pendingDomCtx.ts > 2000) return;
    if (menuEl.querySelector(`[${MENU_ATTR}]`)) return;

    const ctx = pendingDomCtx;

    if (ctx.kind === 'file') {
      pendingDomCtx = null;
      const info = await ctx.inspectPromise;
      if (!menuEl.isConnected || menuEl.querySelector(`[${MENU_ATTR}]`)) return;
      const sampleItem = menuEl.querySelector('[role="menuitem"]');
      const sampleSep = menuEl.querySelector('[role="separator"]');
      const itemClass = sampleItem?.className || '';
      const sepClass = sampleSep?.className || '';
      const actions = buildFileActionItems(ctx.uri, info);
      if (menuEl.children.length > 0) menuEl.appendChild(createDomSeparator(sepClass));
      for (const act of actions) {
        menuEl.appendChild(
          createDomMenuItem(act.label, {
            iconName: iconNameForFolderId(act.id),
            classTemplate: itemClass,
            onClick: act.onClick,
          })
        );
      }
      return;
    }

    if (ctx.kind === 'chat') {
      const anchor =
        menuEl.querySelector('[data-testid="conversation-split-submenu"]') ||
        menuEl.querySelector('[data-testid="conversation-copy-submenu"]') ||
        menuEl.querySelector('[data-testid="conversation-rename-menu-item"]');
      // Ignore unrelated menus (e.g. a nested submenu popup for Copy/Fork/Split!)
      if (!anchor) return;
      pendingDomCtx = null;

      const folders = await ctx.foldersPromise;
      if (!menuEl.isConnected || !Array.isArray(folders) || folders.length === 0) return;
      if (menuEl.querySelector(`[${MENU_ATTR}]`)) return;

      const splitOrCopy =
        menuEl.querySelector('[data-testid="conversation-split-submenu"]') ||
        menuEl.querySelector('[data-testid="conversation-copy-submenu"]');
      const samplePlainItem =
        menuEl.querySelector('[data-testid="conversation-rename-menu-item"]') ||
        menuEl.querySelector('[data-testid="conversation-archive-menu-item"]') ||
        menuEl.querySelector('[role="menuitem"]');
      const sampleSep = menuEl.querySelector('[role="separator"]');

      // Extract native chevron SVG from sibling submenu trigger if present
      const anchorSvgs = splitOrCopy ? [...splitOrCopy.querySelectorAll('svg')] : [];
      const chevronTemplate = anchorSvgs.length >= 2 ? anchorSvgs[anchorSvgs.length - 1] : null;

      const styleHints = {
        menuClass: menuEl.className || '',
        triggerClass: splitOrCopy?.className || samplePlainItem?.className || '',
        itemClass: samplePlainItem?.className || '',
        sepClass: sampleSep?.className || '',
      };

      const trigger = createDomMenuItem(t('chat.open'), {
        hasArrow: true,
        iconName: 'folder_open',
        classTemplate: styleHints.triggerClass,
        chevronTemplate,
      });
      trigger.setAttribute('data-testid', 'agy-reveal-open-submenu');

      let closeTimer = null;
      const cancelClose = () => {
        if (closeTimer) {
          clearTimeout(closeTimer);
          closeTimer = null;
        }
      };
      const scheduleClose = () => {
        cancelClose();
        closeTimer = setTimeout(() => closeDomSubmenu(), 160);
      };

      trigger.addEventListener('mouseenter', () => {
        cancelClose();
        const pop = showDomSubmenuForTrigger(trigger, folders, menuEl, styleHints);
        if (pop) {
          pop.addEventListener('mouseenter', cancelClose);
          pop.addEventListener('mouseleave', scheduleClose);
        }
      });
      trigger.addEventListener('mouseleave', scheduleClose);
      trigger.addEventListener('click', (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        cancelClose();
        const pop = showDomSubmenuForTrigger(trigger, folders, menuEl, styleHints);
        if (pop) {
          pop.addEventListener('mouseenter', cancelClose);
          pop.addEventListener('mouseleave', scheduleClose);
        }
      });

      // Immediately hide our submenu if pointer moves onto another native menu item
      if (!menuEl.getAttribute('data-agy-reveal-hover-bound')) {
        menuEl.setAttribute('data-agy-reveal-hover-bound', '1');
        menuEl.addEventListener('pointerover', (ev) => {
          const item = ev.target instanceof Element ? ev.target.closest('[role="menuitem"]') : null;
          if (item && item !== trigger && activeDomTrigger === trigger) {
            cancelClose();
            closeDomSubmenu();
          }
        });
      }

      const insertAnchor = splitOrCopy || anchor;
      if (insertAnchor && insertAnchor.parentElement === menuEl) {
        insertAnchor.insertAdjacentElement('afterend', trigger);
      } else {
        menuEl.appendChild(trigger);
      }
    }
  }

  // Track clicks/keys on the sidebar "..." (kebab) button which opens a Base UI HTML menu with icons
  function captureKebabTrigger(el) {
    if (!el || typeof el.closest !== 'function') return;
    const kebabBtn = el.closest('[data-testid="conversation-kebab"]');
    if (!kebabBtn) return;
    const rowEl = kebabBtn.closest('[data-cascade-id]');
    const cascadeId = String(rowEl?.getAttribute('data-cascade-id') || '').trim();
    if (!cascadeId) return;
    pendingDomCtx = {
      kind: 'chat',
      source: 'kebab',
      cascadeId,
      ts: Date.now(),
      foldersPromise: fetchChatFolders(cascadeId),
    };
  }

  function onPointerDownCapture(event) {
    if (disposed) return;
    const rawTarget = event.target;
    const el = rawTarget instanceof Element ? rawTarget : rawTarget?.parentElement;
    captureKebabTrigger(el);
  }

  function onKeyDownCapture(event) {
    if (disposed) return;
    if (event.key !== 'Enter' && event.key !== ' ') return;
    const rawTarget = event.target;
    const el = rawTarget instanceof Element ? rawTarget : rawTarget?.parentElement;
    captureKebabTrigger(el);
  }

  // ---------------------------------------------------------------------------
  // Primary capture-phase contextmenu handler
  // ---------------------------------------------------------------------------

  const hasNativeMenu = () => typeof window.electronNative?.showContextMenu === 'function';

  function onContextMenuCapture(event) {
    if (disposed) return;
    const rawTarget = event.target;
    const el = rawTarget instanceof Element ? rawTarget : rawTarget?.parentElement;
    if (!el) return;

    // 1. Sidebar conversation row
    const rowEl = el.closest('[data-testid="conversation-row-sidebar"][data-cascade-id]');
    if (rowEl) {
      const cascadeId = String(rowEl.getAttribute('data-cascade-id') || '').trim();
      if (!cascadeId) return;

      if (!hasNativeMenu()) {
        pendingDomCtx = {
          kind: 'chat',
          cascadeId,
          ts: Date.now(),
          foldersPromise: fetchChatFolders(cascadeId),
        };
        return;
      }

      // Synchronously hydrate Antigravity's lazy context menu items on first right-click
      try {
        const rowProps = getReactPropByPrefix(rowEl, '__reactProps$');
        rowProps?.onContextMenuCapture?.();
      } catch {}

      const nativeItems = findContextMenuItemsFromFiber(rowEl, event, 16);
      if (nativeItems.length === 0) return; // Safety: let host handle if React tree changed

      event.preventDefault();
      event.stopImmediatePropagation();

      void (async () => {
        const folderItems = await fetchChatFolders(cascadeId);
        const merged = folderItems
          ? insertOpenSubmenuIntoChatItems(nativeItems, folderItems)
          : nativeItems;
        await showNativeMenu(merged);
      })();
      return;
    }

    // 2. Clickable file/folder link in chat, artifacts, or breadcrumbs
    const fileEl = el.closest('[data-uri^="file:"], a[href^="file:"]');
    if (!fileEl) return;

    const rawUri = String(fileEl.getAttribute('data-uri') || fileEl.getAttribute('href') || '').trim();
    if (!/^file:/i.test(rawUri)) return;

    if (!hasNativeMenu()) {
      pendingDomCtx = {
        kind: 'file',
        uri: rawUri,
        ts: Date.now(),
        inspectPromise: inspectFileTarget(rawUri),
      };
      return;
    }

    event.preventDefault();
    event.stopImmediatePropagation();

    const nativeItems = findContextMenuItemsFromFiber(fileEl, event, 160);

    void (async () => {
      const info = await inspectFileTarget(rawUri);
      const actions = buildFileActionItems(rawUri, info);
      const merged =
        nativeItems.length > 0
          ? [...nativeItems, { id: 'agy-reveal-file-sep', type: 'separator' }, ...actions]
          : [
              {
                id: 'agy-reveal-copy-fallback',
                label: t('file.copy'),
                onClick: () => {
                  const sel = String(window.getSelection?.()?.toString() || '').trim();
                  void copyToClipboard(sel || fileEl.textContent?.trim() || '');
                },
              },
              { id: 'agy-reveal-file-sep', type: 'separator' },
              ...actions,
            ];
      await showNativeMenu(merged);
    })();
  }

  document.addEventListener('contextmenu', onContextMenuCapture, true);
  document.addEventListener('pointerdown', onPointerDownCapture, true);
  document.addEventListener('keydown', onKeyDownCapture, true);

  // Observe Base UI menus (sidebar "..." kebab menu + IDE non-native fallback)
  if (typeof MutationObserver === 'function' && document.body) {
    domObserver = new MutationObserver((mutations) => {
      if (disposed) return;
      for (const m of mutations) {
        for (const node of m.addedNodes) {
          if (!(node instanceof Element)) continue;
          const menu =
            node.getAttribute('role') === 'menu'
              ? node
              : node.querySelector?.('[role="menu"]') || node.closest?.('[role="menu"]');
          if (menu) {
            void tryDecorateDomMenu(menu);
          }
        }
        if (activeDomSubmenu && m.removedNodes.length > 0) {
          const anyMenuLeft = [...document.querySelectorAll('[role="menu"]')].some(
            (el) => el.id !== SUBMENU_ID
          );
          if (!anyMenuLeft) closeDomSubmenu();
        }
      }
    });
    domObserver.observe(document.body, { childList: true, subtree: true });
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    if (watchdogTimer) {
      clearTimeout(watchdogTimer);
      watchdogTimer = null;
    }
    document.removeEventListener('contextmenu', onContextMenuCapture, true);
    document.removeEventListener('pointerdown', onPointerDownCapture, true);
    document.removeEventListener('keydown', onKeyDownCapture, true);
    try {
      domObserver?.disconnect?.();
    } catch {}
    domObserver = null;
    closeDomSubmenu();
    folderCache.clear();
    inspectCache.clear();
    try {
      if (window[config.globalKey] === api) {
        delete window[config.globalKey];
      }
    } catch {}
  }

  function renewWatchdog() {
    if (disposed) return;
    if (watchdogTimer) clearTimeout(watchdogTimer);
    watchdogTimer = setTimeout(() => dispose(), config.watchdogMs || 20_000);
  }

  const api = {
    version: config.version,
    bridgeUrl: config.bridgeUrl,
    token: config.token,
    renewWatchdog,
    dispose,
  };

  window[config.globalKey] = api;
  renewWatchdog();

  return { active: true, installed: true, version: config.version };
}

/**
 * Builds the `Runtime.evaluate` expression that installs or renews the page hook.
 */
export function buildInstallExpression({
  bridgeUrl,
  token,
  platform = process.platform,
  locales = loadAllLocales(),
  watchdogMs = 20_000,
  version = HOOK_VERSION,
}) {
  const cfg = {
    globalKey: HOOK_GLOBAL_KEY,
    version,
    bridgeUrl,
    token,
    platform,
    locales,
    watchdogMs,
  };
  return `(${installAntigravityRevealHook.toString()})(${JSON.stringify(cfg)})`;
}

/**
 * Builds the `Runtime.evaluate` expression that cleanly disposes the page hook.
 */
export function buildDisposeExpression() {
  const key = JSON.stringify(HOOK_GLOBAL_KEY);
  return `(() => { try { window[${key}]?.dispose?.(); return true; } catch { return false; } })()`;
}
