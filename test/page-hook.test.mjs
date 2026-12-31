import assert from 'node:assert/strict';
import test from 'node:test';
import { loadAllLocales } from '../src/i18n/index.mjs';
import { HOOK_GLOBAL_KEY, installAntigravityRevealHook } from '../src/inject/page-hook.mjs';

function createMockEnvironment({ platform = 'win32', locale = 'ru', fetchHandler }) {
  const listeners = new Map();
  let lastShownMenu = null;
  let nextMenuPick = null;
  const revealedUris = [];
  const copiedTexts = [];

  class FakeElement {
    constructor(tag, attrs = {}, parent = null) {
      this.tagName = tag.toUpperCase();
      this._attrs = { ...attrs };
      this.parentElement = parent;
      this.textContent = '';
    }
    getAttribute(k) {
      return Object.prototype.hasOwnProperty.call(this._attrs, k) ? this._attrs[k] : null;
    }
    setAttribute(k, v) {
      this._attrs[k] = String(v);
    }
    matches(sel) {
      const parts = sel.split(',').map((s) => s.trim());
      for (const p of parts) {
        if (p === '[data-testid="conversation-row-sidebar"][data-cascade-id]') {
          if (this.getAttribute('data-testid') === 'conversation-row-sidebar' && this.getAttribute('data-cascade-id')) {
            return true;
          }
        } else if (p === '[data-uri^="file:"]') {
          if ((this.getAttribute('data-uri') || '').startsWith('file:')) return true;
        } else if (p === 'a[href^="file:"]') {
          if (this.tagName === 'A' && (this.getAttribute('href') || '').startsWith('file:')) return true;
        }
      }
      return false;
    }
    closest(sel) {
      let cur = this;
      while (cur) {
        if (cur.matches(sel)) return cur;
        cur = cur.parentElement;
      }
      return null;
    }
  }

  const fakeWindow = {
    __APP_CONFIG__: { productName: 'antigravity', appVersion: '2.43.1' },
    electronNative: {
      showContextMenu: async (template) => {
        lastShownMenu = template;
        return typeof nextMenuPick === 'function' ? nextMenuPick(template) : nextMenuPick;
      },
      revealInFilePicker: async (uri) => {
        revealedUris.push(uri);
      },
    },
    getSelection: () => ({ toString: () => '' }),
  };

  const fakeDocument = {
    documentElement: { lang: locale },
    body: null,
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener: (type, fn, capture) => {
      listeners.set(`${type}:${Boolean(capture)}`, fn);
    },
    removeEventListener: (type, fn, capture) => {
      const key = `${type}:${Boolean(capture)}`;
      if (listeners.get(key) === fn) listeners.delete(key);
    },
  };

  const fakeNavigator = {
    language: locale,
    clipboard: {
      writeText: async (txt) => {
        copiedTexts.push(txt);
      },
    },
  };

  const prev = {
    window: globalThis.window,
    document: globalThis.document,
    navigator: globalThis.navigator,
    Element: globalThis.Element,
    fetch: globalThis.fetch,
    chrome: globalThis.chrome,
  };

  globalThis.window = fakeWindow;
  globalThis.document = fakeDocument;
  Object.defineProperty(globalThis, 'navigator', { value: fakeNavigator, configurable: true });
  globalThis.Element = FakeElement;
  globalThis.chrome = { i18n: { getUILanguage: () => locale } };
  globalThis.fetch = async (url, init) => {
    const res = await fetchHandler(url, init);
    return { ok: true, json: async () => res };
  };

  return {
    FakeElement,
    fakeWindow,
    listeners,
    revealedUris,
    copiedTexts,
    getLastMenu: () => lastShownMenu,
    setNextPick: (p) => { nextMenuPick = p; },
    restore: () => {
      try { fakeWindow[HOOK_GLOBAL_KEY]?.dispose?.(); } catch {}
      globalThis.window = prev.window;
      globalThis.document = prev.document;
      Object.defineProperty(globalThis, 'navigator', { value: prev.navigator, configurable: true });
      globalThis.Element = prev.Element;
      globalThis.fetch = prev.fetch;
      globalThis.chrome = prev.chrome;
    },
  };
}

test('page hook injects Reveal, Open Default/Folder, and Copy Path on chat file links and preserves native Copy', async () => {
  const bridgeOpens = [];
  const env = createMockEnvironment({
    platform: 'win32',
    locale: 'ru',
    fetchHandler: async (url, init) => {
      if (url.includes('/api/inspect-path')) {
        return { ok: true, exists: true, isDirectory: false, fsPath: 'C:\\Dev\\hello.ts' };
      }
      if (url.includes('/api/open-path')) {
        bridgeOpens.push(JSON.parse(init.body));
        return { ok: true };
      }
      return { ok: true };
    },
  });

  try {
    const status = installAntigravityRevealHook({
      globalKey: HOOK_GLOBAL_KEY,
      version: '1.0.0',
      bridgeUrl: 'http://127.0.0.1:44444',
      token: 'tok',
      platform: 'win32',
      locales: loadAllLocales(),
      watchdogMs: 20_000,
    });
    assert.equal(status.active, true);

    let nativeCopyClicked = false;
    const btn = new env.FakeElement('button', {
      'data-uri': 'file:///c%3A/Dev/hello.ts#L10-L20',
    });
    btn.__reactFiber$1 = {
      memoizedProps: {},
      return: {
        memoizedProps: {
          nativeOnly: true,
          children: null,
          items: () => [{ id: 'copy', label: 'Копировать', onClick: () => { nativeCopyClicked = true; } }],
        },
        return: null,
      },
    };

    const handler = env.listeners.get('contextmenu:true');
    assert.equal(typeof handler, 'function');

    // 1. Trigger right-click & choose "Показать в проводнике"
    env.setNextPick('agy-reveal-in-os');
    let prevented = false;
    let stopped = false;
    handler({
      target: btn,
      preventDefault: () => { prevented = true; },
      stopImmediatePropagation: () => { stopped = true; },
    });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(prevented, true);
    assert.equal(stopped, true);

    const menu = env.getLastMenu();
    assert.deepEqual(
      menu.map((x) => x.label || x.type),
      [
        'Копировать',
        'separator',
        'Показать в проводнике',
        'Открыть в приложении по умолчанию',
        'Копировать путь',
      ]
    );
    assert.deepEqual(env.revealedUris, ['file:///c%3A/Dev/hello.ts']);

    // 2. Choose "Копировать путь"
    env.setNextPick('agy-reveal-copy-path');
    handler({ target: btn, preventDefault() {}, stopImmediatePropagation() {} });
    await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(env.copiedTexts, ['C:\\Dev\\hello.ts']);

    // 3. Choose "Открыть в приложении по умолчанию"
    env.setNextPick('agy-reveal-open-default');
    handler({ target: btn, preventDefault() {}, stopImmediatePropagation() {} });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(bridgeOpens.length, 1);
    assert.equal(bridgeOpens[0].mode, 'open');

    // 4. Native "Копировать" still fires its original callback!
    env.setNextPick('copy');
    handler({ target: btn, preventDefault() {}, stopImmediatePropagation() {} });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(nativeCopyClicked, true);
  } finally {
    env.restore();
  }
});

test('page hook shows Open Folder + Copy Path (without Reveal) for folder links in chat', async () => {
  const bridgeOpens = [];
  const env = createMockEnvironment({
    platform: 'win32',
    locale: 'ru',
    fetchHandler: async (url, init) => {
      if (url.includes('/api/inspect-path')) {
        return { ok: true, exists: true, isDirectory: true, fsPath: 'C:\\Dev\\my-repo' };
      }
      if (url.includes('/api/open-path')) {
        bridgeOpens.push(JSON.parse(init.body));
        return { ok: true };
      }
      return { ok: true };
    },
  });

  try {
    installAntigravityRevealHook({
      globalKey: HOOK_GLOBAL_KEY,
      version: '1.0.1',
      bridgeUrl: 'http://127.0.0.1:44444',
      token: 'tok',
      platform: 'win32',
      locales: loadAllLocales(),
      watchdogMs: 20_000,
    });

    const folderBtn = new env.FakeElement('button', {
      'data-uri': 'file:///c%3A/Dev/my-repo',
    });
    folderBtn.__reactFiber$1 = {
      memoizedProps: {},
      return: {
        memoizedProps: {
          nativeOnly: true,
          children: null,
          items: () => [{ id: 'copy', label: 'Копировать', onClick: () => {} }],
        },
        return: null,
      },
    };

    const handler = env.listeners.get('contextmenu:true');
    env.setNextPick('agy-reveal-open-folder');
    handler({ target: folderBtn, preventDefault() {}, stopImmediatePropagation() {} });
    await new Promise((r) => setTimeout(r, 20));

    const menu = env.getLastMenu();
    assert.deepEqual(
      menu.map((x) => x.label || x.type),
      ['Копировать', 'separator', 'Открыть папку', 'Копировать путь']
    );
    assert.equal(bridgeOpens.length, 1);
    assert.equal(bridgeOpens[0].path, 'C:\\Dev\\my-repo');
    assert.equal(bridgeOpens[0].mode, 'open');
  } finally {
    env.restore();
  }
});

test('page hook injects Open submenu directly after Split in sidebar chat context menu', async () => {
  const bridgeOpens = [];
  const env = createMockEnvironment({
    platform: 'win32',
    locale: 'ru',
    fetchHandler: async (url, init) => {
      if (url.includes('/api/chat-folders')) {
        return {
          ok: true,
          items: [
            { id: 'agy-reveal-ws-0', label: 'Папка проекта (demo)', path: 'C:\\Dev\\demo', mode: 'open' },
            { id: 'agy-reveal-sep-1', type: 'separator' },
            { id: 'agy-reveal-artifacts', label: 'Артефакты чата', path: 'C:\\brain\\123', mode: 'open' },
            { id: 'agy-reveal-logs', label: 'Logs & Transcript', path: 'C:\\brain\\123\\logs', mode: 'open' },
          ],
        };
      }
      if (url.includes('/api/open-path')) {
        bridgeOpens.push(JSON.parse(init.body));
        return { ok: true };
      }
      return { ok: true };
    },
  });

  try {
    installAntigravityRevealHook({
      globalKey: HOOK_GLOBAL_KEY,
      version: '1.0.0',
      bridgeUrl: 'http://127.0.0.1:44444',
      token: 'tok',
      platform: 'win32',
      locales: loadAllLocales(),
      watchdogMs: 20_000,
    });

    let hydrated = false;
    const row = new env.FakeElement('div', {
      'data-testid': 'conversation-row-sidebar',
      'data-cascade-id': 'd9c49f1e-8e6e-4fc4-9d6b-04bb1df9cf69',
    });
    row.__reactProps$1 = {
      onContextMenuCapture: () => { hydrated = true; },
    };
    row.__reactFiber$1 = {
      memoizedProps: {},
      return: {
        memoizedProps: {
          disabled: false,
          children: null,
          items: () => [
            { id: 'rename', label: 'Переименовать', onClick: () => {} },
            { type: 'separator' },
            { id: 'copy', label: 'Копировать', type: 'submenu', items: [{ id: 'copy-0', label: 'ID', onClick: () => {} }] },
            { id: 'fork', label: 'Создать ответвление', type: 'submenu', items: [] },
            { id: 'split', label: 'Разделить', type: 'submenu', testId: 'conversation-split-submenu', items: [] },
            { type: 'separator' },
            { id: 'delete', label: 'Удалить', onClick: () => {} },
          ],
        },
        return: null,
      },
    };

    const handler = env.listeners.get('contextmenu:true');
    env.setNextPick('agy-reveal-ws-0');
    handler({ target: row, preventDefault() {}, stopImmediatePropagation() {} });
    await new Promise((r) => setTimeout(r, 20));

    assert.equal(hydrated, true, 'Must invoke onContextMenuCapture to hydrate lazy items');
    const menu = env.getLastMenu();
    const ids = menu.map((x) => x.id || x.type);
    assert.deepEqual(ids, ['rename', 'separator', 'copy', 'fork', 'split', 'agy-reveal-chat-open', 'separator', 'delete']);

    const openSub = menu.find((x) => x.id === 'agy-reveal-chat-open');
    assert.equal(openSub.label, 'Открыть');
    assert.equal(openSub.type, 'submenu');
    assert.equal(openSub.submenu.length, 4);
    assert.equal(openSub.submenu[3].label, 'Logs && Transcript', 'Ampersand must be escaped for Win32/GTK native menus');
    assert.equal(bridgeOpens.length, 1);
    assert.equal(bridgeOpens[0].path, 'C:\\Dev\\demo');
    assert.equal(bridgeOpens[0].mode, 'open');

    // Dispose removes all capture listeners cleanly
    env.fakeWindow[HOOK_GLOBAL_KEY].dispose();
    assert.equal(env.listeners.has('contextmenu:true'), false);
    assert.equal(env.listeners.has('pointerdown:true'), false);
    assert.equal(env.listeners.has('keydown:true'), false);
    assert.equal(env.fakeWindow[HOOK_GLOBAL_KEY], undefined);
  } finally {
    env.restore();
  }
});

test('page hook injects Open submenu with icon into sidebar "..." kebab dropdown menu', async () => {
  const bridgeOpens = [];
  let observerCb = null;

  class DomNode {
    constructor(tag, attrs = {}, parent = null) {
      this.tagName = tag.toUpperCase();
      this._attrs = { ...attrs };
      this.className = attrs.class || '';
      this.parentElement = parent;
      this.children = [];
      this.textContent = '';
      this.style = {};
      this.isConnected = true;
      this._events = new Map();
      if (parent) parent.children.push(this);
    }
    getAttribute(k) { return Object.prototype.hasOwnProperty.call(this._attrs, k) ? this._attrs[k] : null; }
    setAttribute(k, v) {
      this._attrs[k] = String(v);
      if (k === 'class') this.className = String(v);
      if (k === 'id') this.id = String(v);
    }
    removeAttribute(k) { delete this._attrs[k]; }
    appendChild(child) {
      child.parentElement = this;
      this.children.push(child);
      return child;
    }
    remove() {
      this.isConnected = false;
      if (this.parentElement) {
        const idx = this.parentElement.children.indexOf(this);
        if (idx !== -1) this.parentElement.children.splice(idx, 1);
      }
    }
    cloneNode() {
      const c = new DomNode(this.tagName, { ...this._attrs });
      c.className = this.className;
      return c;
    }
    insertAdjacentElement(pos, el) {
      if (pos === 'afterend' && this.parentElement) {
        const idx = this.parentElement.children.indexOf(this);
        el.parentElement = this.parentElement;
        this.parentElement.children.splice(idx + 1, 0, el);
      }
    }
    addEventListener(type, fn) {
      if (!this._events.has(type)) this._events.set(type, []);
      this._events.get(type).push(fn);
    }
    dispatch(type, ev = {}) {
      for (const fn of this._events.get(type) || []) {
        fn({ preventDefault() {}, stopPropagation() {}, target: this, ...ev });
      }
    }
    getBoundingClientRect() { return { left: 200, right: 380, top: 180, bottom: 210, width: 180, height: 30 }; }
    matches(sel) {
      if (sel === '[data-testid="conversation-kebab"]') return this.getAttribute('data-testid') === 'conversation-kebab';
      if (sel === '[data-cascade-id]') return Boolean(this.getAttribute('data-cascade-id'));
      if (sel === '[role="menu"]') return this.getAttribute('role') === 'menu';
      if (sel === '[role="menuitem"]') return this.getAttribute('role') === 'menuitem';
      if (sel === '[role="separator"]') return this.getAttribute('role') === 'separator';
      if (sel === '[data-agy-reveal-injected]') return Boolean(this.getAttribute('data-agy-reveal-injected'));
      const tid = sel.match(/^\[data-testid="([^"]+)"\]$/);
      if (tid) return this.getAttribute('data-testid') === tid[1];
      return sel.toLowerCase() === this.tagName.toLowerCase();
    }
    closest(sel) {
      let cur = this;
      while (cur) {
        if (cur.matches(sel)) return cur;
        cur = cur.parentElement;
      }
      return null;
    }
    querySelectorAll(sel) {
      const out = [];
      const walk = (n) => {
        for (const c of n.children) {
          if (c.matches(sel)) out.push(c);
          walk(c);
        }
      };
      walk(this);
      return out;
    }
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
  }

  const listeners = new Map();
  const body = new DomNode('body');
  const prev = {
    window: globalThis.window,
    document: globalThis.document,
    navigator: globalThis.navigator,
    Element: globalThis.Element,
    MutationObserver: globalThis.MutationObserver,
    KeyboardEvent: globalThis.KeyboardEvent,
    fetch: globalThis.fetch,
    chrome: globalThis.chrome,
  };

  globalThis.Element = DomNode;
  globalThis.MutationObserver = class {
    constructor(cb) { observerCb = cb; }
    observe() {}
    disconnect() { observerCb = null; }
  };
  globalThis.KeyboardEvent = class { constructor(type, opts) { this.type = type; Object.assign(this, opts); } };
  globalThis.window = {
    innerWidth: 1280,
    innerHeight: 800,
    __APP_CONFIG__: { productName: 'antigravity' },
    electronNative: { showContextMenu: async () => null },
    dispatchEvent: () => {},
  };
  globalThis.document = {
    documentElement: { lang: 'ru' },
    body,
    createElement: (tag) => new DomNode(tag),
    createElementNS: (_ns, tag) => new DomNode(tag),
    querySelector: (s) => body.querySelector(s),
    querySelectorAll: (s) => body.querySelectorAll(s),
    addEventListener: (type, fn, cap) => listeners.set(`${type}:${Boolean(cap)}`, fn),
    removeEventListener: (type, fn, cap) => { if (listeners.get(`${type}:${Boolean(cap)}`) === fn) listeners.delete(`${type}:${Boolean(cap)}`); },
    dispatchEvent: () => {},
  };
  Object.defineProperty(globalThis, 'navigator', { value: { language: 'ru' }, configurable: true });
  globalThis.chrome = { i18n: { getUILanguage: () => 'ru' } };
  globalThis.fetch = async (url, init) => {
    if (url.includes('/api/chat-folders')) {
      return {
        ok: true,
        json: async () => ({
          ok: true,
          items: [
            { id: 'agy-reveal-ws-0', label: 'Папка проекта (demo)', path: 'C:\\Dev\\demo', mode: 'open' },
            { id: 'agy-reveal-sep-1', type: 'separator' },
            { id: 'agy-reveal-logs', label: 'Логи и транскрипт', path: 'C:\\brain\\123\\logs', mode: 'open' },
          ],
        }),
      };
    }
    if (url.includes('/api/open-path')) {
      bridgeOpens.push(JSON.parse(init.body));
      return { ok: true, json: async () => ({ ok: true }) };
    }
    return { ok: true, json: async () => ({ ok: true }) };
  };

  try {
    installAntigravityRevealHook({
      globalKey: HOOK_GLOBAL_KEY,
      version: '1.0.2',
      bridgeUrl: 'http://127.0.0.1:44444',
      token: 'tok',
      platform: 'win32',
      locales: loadAllLocales(),
      watchdogMs: 20_000,
    });

    const row = new DomNode('div', { 'data-testid': 'conversation-row-sidebar', 'data-cascade-id': 'd9c49f1e-8e6e-4fc4-9d6b-04bb1df9cf69' }, body);
    const kebab = new DomNode('button', { 'data-testid': 'conversation-kebab' }, row);

    // 1. User clicks "..." kebab button
    listeners.get('pointerdown:true')({ target: kebab });

    // 2. Base UI mounts dropdown menu popup
    const menu = new DomNode('div', { role: 'menu', class: 'agy-overlay bg-card rounded-[10px]' }, body);
    new DomNode('div', { role: 'menuitem', 'data-testid': 'conversation-rename-menu-item', class: 'kebab-item-cls' }, menu);
    new DomNode('div', { role: 'separator', class: 'kebab-sep-cls' }, menu);
    const splitEl = new DomNode('div', { role: 'menuitem', 'data-testid': 'conversation-split-submenu', class: 'kebab-sub-cls' }, menu);
    new DomNode('svg', {}, splitEl); // icon
    new DomNode('svg', { class: 'chevron-cls' }, splitEl); // chevron
    new DomNode('div', { role: 'menuitem', 'data-testid': 'conversation-delete-menu-item', class: 'kebab-item-cls' }, menu);

    observerCb([{ addedNodes: [menu], removedNodes: [] }]);
    await new Promise((r) => setTimeout(r, 25));

    // Verify "Открыть" trigger was inserted right after Split with cloned host classes + SVG icon
    const splitIdx = menu.children.indexOf(splitEl);
    const openTrigger = menu.children[splitIdx + 1];
    assert.equal(openTrigger.getAttribute('data-testid'), 'agy-reveal-open-submenu');
    assert.equal(openTrigger.className, 'kebab-sub-cls');
    assert.equal(openTrigger.querySelectorAll('svg').length, 2, 'Must have folder_open icon + cloned chevron');

    // Hovering opens floating submenu with icons & cloned classes, clicking opens folder
    openTrigger.dispatch('mouseenter');
    const subPopup = body.children.find((c) => c.id === 'agy-reveal-dom-submenu');
    assert.ok(subPopup, 'Floating submenu popup should mount');
    assert.equal(subPopup.className, 'agy-overlay bg-card rounded-[10px]');
    assert.equal(subPopup.children.length, 3);
    assert.equal(subPopup.children[0].className, 'kebab-item-cls');
    assert.equal(subPopup.children[0].querySelectorAll('svg').length, 1);

    subPopup.children[0].dispatch('click');
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(bridgeOpens.length, 1);
    assert.equal(bridgeOpens[0].path, 'C:\\Dev\\demo');
    assert.equal(bridgeOpens[0].mode, 'open');
  } finally {
    try { globalThis.window[HOOK_GLOBAL_KEY]?.dispose?.(); } catch {}
    globalThis.window = prev.window;
    globalThis.document = prev.document;
    Object.defineProperty(globalThis, 'navigator', { value: prev.navigator, configurable: true });
    globalThis.Element = prev.Element;
    globalThis.MutationObserver = prev.MutationObserver;
    globalThis.KeyboardEvent = prev.KeyboardEvent;
    globalThis.fetch = prev.fetch;
    globalThis.chrome = prev.chrome;
  }
});
