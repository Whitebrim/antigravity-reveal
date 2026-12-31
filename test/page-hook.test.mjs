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

    // Dispose removes listener cleanly
    env.fakeWindow[HOOK_GLOBAL_KEY].dispose();
    assert.equal(env.listeners.has('contextmenu:true'), false);
    assert.equal(env.fakeWindow[HOOK_GLOBAL_KEY], undefined);
  } finally {
    env.restore();
  }
});
