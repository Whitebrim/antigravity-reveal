import { loadAllLocales } from '../i18n/index.mjs';

export const HOOK_GLOBAL_KEY = '__AGY_REVEAL_HOOK__';
export const HOOK_VERSION = '1.0.1';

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
  // Base UI HTML menu fallback (Antigravity IDE / non-native menu mode)
  // ---------------------------------------------------------------------------

  function closeDomSubmenu() {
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
    } catch {}
  }

  function createDomMenuItem(label, { disabled = false, hasArrow = false, onClick = null } = {}) {
    const btn = document.createElement('div');
    btn.setAttribute('role', 'menuitem');
    btn.setAttribute(MENU_ATTR, '1');
    btn.className =
      'agy-overlay-item w-full px-2 py-1 text-left text-compact cursor-pointer outline-none select-none flex items-center justify-between gap-2 rounded-md';
    btn.style.cssText = [
      'font-size: 13px',
      'line-height: 1.35',
      'padding: 5px 8px',
      'border-radius: 6px',
      'display: flex',
      'align-items: center',
      'justify-content: space-between',
      'gap: 10px',
      'color: var(--foreground, inherit)',
      disabled ? 'opacity: 0.45; cursor: not-allowed; pointer-events: none;' : 'cursor: pointer;',
    ].join(';');

    const span = document.createElement('span');
    span.textContent = label;
    span.style.cssText = 'overflow: hidden; text-overflow: ellipsis; white-space: nowrap;';
    btn.appendChild(span);

    if (hasArrow) {
      const arrow = document.createElement('span');
      arrow.textContent = '\u203A';
      arrow.style.cssText = 'opacity: 0.65; font-size: 15px; line-height: 1;';
      btn.appendChild(arrow);
    }

    if (!disabled) {
      btn.addEventListener('mouseenter', () => {
        btn.style.background = 'var(--secondary, rgba(128,128,128,0.18))';
      });
      btn.addEventListener('mouseleave', () => {
        btn.style.background = 'transparent';
      });
      if (onClick) {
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

  function createDomSeparator() {
    const sep = document.createElement('div');
    sep.setAttribute('role', 'separator');
    sep.setAttribute(MENU_ATTR, '1');
    sep.style.cssText =
      'height: 1px; margin: 4px 0; background: var(--border, rgba(128,128,128,0.22));';
    return sep;
  }

  function showDomSubmenuForTrigger(triggerEl, folderItems) {
    closeDomSubmenu();
    const pop = document.createElement('div');
    pop.id = SUBMENU_ID;
    pop.setAttribute('role', 'menu');
    pop.setAttribute(MENU_ATTR, '1');
    const rect = triggerEl.getBoundingClientRect();
    const left = rect.right + 4;
    const top = Math.max(8, Math.min(rect.top - 4, window.innerHeight - 260));
    pop.style.cssText = [
      'position: fixed',
      `left: ${left}px`,
      `top: ${top}px`,
      'z-index: 9999',
      'min-width: 210px',
      'max-width: 340px',
      'padding: 4px',
      'border-radius: 8px',
      'background: var(--popover, var(--card, #1e1e1e))',
      'color: var(--popover-foreground, var(--foreground, #f5f5f5))',
      'border: 1px solid var(--border, rgba(128,128,128,0.28))',
      'box-shadow: 0 8px 24px rgba(0,0,0,0.35)',
    ].join(';');

    for (const item of folderItems) {
      if (item.type === 'separator') {
        pop.appendChild(createDomSeparator());
      } else {
        pop.appendChild(
          createDomMenuItem(item.label, {
            disabled: Boolean(item.disabled),
            onClick: item.path
              ? () => {
                  void openOrRevealPath(item.path, item.mode || 'open');
                }
              : null,
          })
        );
      }
    }

    document.body.appendChild(pop);
    // Flip to left side if overflowing viewport right edge
    const popRect = pop.getBoundingClientRect();
    if (popRect.right > window.innerWidth - 8) {
      pop.style.left = `${Math.max(8, rect.left - popRect.width - 4)}px`;
    }
    if (popRect.bottom > window.innerHeight - 8) {
      pop.style.top = `${Math.max(8, window.innerHeight - popRect.height - 8)}px`;
    }
    activeDomSubmenu = pop;
  }

  async function tryDecorateDomMenu(menuEl) {
    if (!menuEl || menuEl.getAttribute(MENU_ATTR) || menuEl.id === SUBMENU_ID) return;
    if (!pendingDomCtx || Date.now() - pendingDomCtx.ts > 1500) return;
    if (menuEl.querySelector(`[${MENU_ATTR}]`)) return;

    const ctx = pendingDomCtx;
    pendingDomCtx = null;

    if (ctx.kind === 'file') {
      const info = await ctx.inspectPromise;
      if (!menuEl.isConnected) return;
      const actions = buildFileActionItems(ctx.uri, info);
      if (menuEl.children.length > 0) menuEl.appendChild(createDomSeparator());
      for (const act of actions) {
        menuEl.appendChild(createDomMenuItem(act.label, { onClick: act.onClick }));
      }
      return;
    }

    if (ctx.kind === 'chat') {
      const folders = await ctx.foldersPromise;
      if (!menuEl.isConnected || !Array.isArray(folders) || folders.length === 0) return;
      const trigger = createDomMenuItem(t('chat.open'), { hasArrow: true });
      let closeTimer = null;
      const cancelClose = () => {
        if (closeTimer) {
          clearTimeout(closeTimer);
          closeTimer = null;
        }
      };
      const scheduleClose = () => {
        cancelClose();
        closeTimer = setTimeout(() => closeDomSubmenu(), 180);
      };
      trigger.addEventListener('mouseenter', () => {
        cancelClose();
        showDomSubmenuForTrigger(trigger, folders);
        if (activeDomSubmenu) {
          activeDomSubmenu.addEventListener('mouseenter', cancelClose);
          activeDomSubmenu.addEventListener('mouseleave', scheduleClose);
        }
      });
      trigger.addEventListener('mouseleave', scheduleClose);

      const anchor =
        menuEl.querySelector('[data-testid="conversation-split-submenu"]') ||
        menuEl.querySelector('[data-testid="conversation-copy-submenu"]');
      if (anchor && anchor.parentElement === menuEl) {
        anchor.insertAdjacentElement('afterend', trigger);
      } else {
        menuEl.appendChild(trigger);
      }
    }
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

  // Observe Base UI menus only when needed (and clean up stale floating submenus)
  if (typeof MutationObserver === 'function' && document.body) {
    domObserver = new MutationObserver((mutations) => {
      if (disposed) return;
      for (const m of mutations) {
        for (const node of m.addedNodes) {
          if (!(node instanceof Element)) continue;
          const menu =
            node.getAttribute('role') === 'menu' ? node : node.querySelector?.('[role="menu"]');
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
