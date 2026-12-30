import assert from 'node:assert/strict';
import test from 'node:test';
import {
  classifyAntigravityTarget,
  createCdpPortProber,
  parseDevToolsActivePort,
  resolveDevToolsPortCandidates,
  verifyBrowserIdentity,
} from '../src/cdp/port-probe.mjs';

test('parseDevToolsActivePort parses valid two-line files and rejects malformed ones', () => {
  assert.deepEqual(parseDevToolsActivePort('62292\n/devtools/browser/abc-123\n'), {
    port: 62292,
    browserWsPath: '/devtools/browser/abc-123',
  });
  assert.deepEqual(parseDevToolsActivePort('9222'), { port: 9222, browserWsPath: '' });
  assert.equal(parseDevToolsActivePort('not-a-port\n/devtools/browser/abc'), null);
  assert.equal(parseDevToolsActivePort('99999'), null);
  assert.equal(parseDevToolsActivePort(''), null);
});

test('verifyBrowserIdentity prevents stale port collision with unrelated local dev servers', () => {
  assert.deepEqual(
    verifyBrowserIdentity(
      { webSocketDebuggerUrl: 'ws://127.0.0.1:62292/devtools/browser/abc-123', Browser: 'Chrome/134' },
      '/devtools/browser/abc-123'
    ),
    { valid: true, reason: 'ok' }
  );
  assert.deepEqual(
    verifyBrowserIdentity(
      { webSocketDebuggerUrl: 'ws://127.0.0.1:62292/devtools/browser/other-999' },
      '/devtools/browser/abc-123'
    ),
    { valid: false, reason: 'browser_ws_path_mismatch' }
  );
  assert.deepEqual(verifyBrowserIdentity({ hello: 'vite' }, ''), {
    valid: false,
    reason: 'not_devtools',
  });
});

test('classifyAntigravityTarget accepts Hub pages and IDE chat iframes while excluding embedded browser tabs', () => {
  assert.equal(
    classifyAntigravityTarget({
      type: 'page',
      title: 'My Chat - Antigravity',
      url: 'http://127.0.0.1:62295/c/d9c49f1e-8e6e-4fc4-9d6b-04bb1df9cf69',
      webSocketDebuggerUrl: 'ws://127.0.0.1:62292/devtools/page/1',
    }),
    'desktop-hub'
  );

  // Embedded local browser tab must be EXCLUDED!
  assert.equal(
    classifyAntigravityTarget({
      type: 'page',
      title: 'Local Music App',
      url: 'http://127.0.0.1:14535/share/ddsG5ry2Dg',
      webSocketDebuggerUrl: 'ws://127.0.0.1:62292/devtools/page/2',
    }),
    null
  );

  // Data URL loading splash must be EXCLUDED!
  assert.equal(
    classifyAntigravityTarget({
      type: 'page',
      title: 'data:text/html,...',
      url: 'data:text/html,<html></html>',
      webSocketDebuggerUrl: 'ws://127.0.0.1:62292/devtools/page/3',
    }),
    null
  );

  // IDE embedded chat OOPIF iframe must be ACCEPTED!
  assert.equal(
    classifyAntigravityTarget({
      type: 'iframe',
      title: 'Chat',
      url: 'http://127.0.0.1:41362/c/d9c49f1e-8e6e-4fc4-9d6b-04bb1df9cf69?extensionView=true',
      webSocketDebuggerUrl: 'ws://127.0.0.1:62292/devtools/page/4',
    }),
    'ide-chat'
  );
});

test('resolveDevToolsPortCandidates returns expected OS-specific paths', () => {
  const win = resolveDevToolsPortCandidates({
    platform: 'win32',
    env: { APPDATA: 'C:\\Users\\Brim\\AppData\\Roaming' },
    homeDir: 'C:\\Users\\Brim',
  });
  assert.ok(win.some((p) => p.includes('Antigravity') && p.endsWith('DevToolsActivePort')));

  const mac = resolveDevToolsPortCandidates({
    platform: 'darwin',
    env: {},
    homeDir: '/Users/brim',
  });
  assert.ok(mac.some((p) => p.includes('Library') && p.includes('Application Support')));

  const lin = resolveDevToolsPortCandidates({
    platform: 'linux',
    env: { XDG_CONFIG_HOME: '/home/brim/.config' },
    homeDir: '/home/brim',
    fsOps: { readdirSync: () => [] },
  });
  assert.ok(lin.some((p) => p.includes('.config') && p.includes('Antigravity')));
});

test('createCdpPortProber caches dead ports to avoid repeated TCP stalls', async () => {
  let probeCount = 0;
  const prober = createCdpPortProber({
    env: { ANTIGRAVITY_DEVTOOLS_PORT_FILE: '/fake/DevToolsActivePort' },
    fsOps: {
      existsSync: () => true,
      statSync: () => ({ mtimeMs: 12345 }),
      readFileSync: () => '55555\n/devtools/browser/dead\n',
    },
    fetchJsonFn: async () => {
      probeCount += 1;
      const e = new Error('connect ECONNREFUSED');
      e.code = 'ECONNREFUSED';
      throw e;
    },
  });

  const first = await prober.discoverTargets();
  const second = await prober.discoverTargets();
  assert.equal(first.livePorts.length, 0);
  assert.equal(first.staleFiles.length, 1);
  assert.equal(second.staleFiles.length, 1);
  assert.equal(probeCount, 1, 'Second poll must hit negative cache without retrying dead port');
});
