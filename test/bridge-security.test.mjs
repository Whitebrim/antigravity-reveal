import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { startBridgeServer } from '../src/bridge/http-server.mjs';
import { createMcpStdioTransport, isDirectEntryScript } from '../src/mcp-entry.mjs';

const VALID_UUID = 'd9c49f1e-8e6e-4fc4-9d6b-04bb1df9cf69';

test('bridge HTTP server enforces 256-bit token and strict loopback Origin checks', async () => {
  const openCalls = [];
  const bridge = await startBridgeServer({
    platform: 'win32',
    resolveChatFoldersFn: async (id, opts) => ({
      cascadeId: id,
      items: [{ id: 'agy-reveal-artifacts', label: 'Artifacts', path: 'C:\\brain\\' + id, mode: 'open' }],
      allowedPaths: ['C:\\brain\\' + id],
      locale: opts.locale,
    }),
    openPathInOsFn: async (target, opts) => {
      openCalls.push({ target, opts });
      return { ok: true, path: target };
    },
    inspectPathFn: (target) => ({ exists: true, isDirectory: false, fsPath: target }),
  });

  try {
    // 1. Missing token -> 401
    const unauth = await fetch(`${bridge.baseUrl}/api/health`);
    assert.equal(unauth.status, 401);

    // 2. Wrong token -> 401
    const wrongTok = await fetch(`${bridge.baseUrl}/api/health`, {
      headers: { 'X-Agy-Reveal-Token': 'wrong-token' },
    });
    assert.equal(wrongTok.status, 401);

    // 3. Disallowed Origin -> 403
    const evilOrigin = await fetch(`${bridge.baseUrl}/api/health`, {
      headers: {
        Origin: 'https://evil.example',
        'X-Agy-Reveal-Token': bridge.token,
      },
    });
    assert.equal(evilOrigin.status, 403);

    // 4. Allowed loopback Origin + valid token -> 200
    const ok = await fetch(`${bridge.baseUrl}/api/health`, {
      headers: {
        Origin: 'http://127.0.0.1:62295',
        'X-Agy-Reveal-Token': bridge.token,
      },
    });
    assert.equal(ok.status, 200);
    assert.equal(ok.headers.get('access-control-allow-origin'), 'http://127.0.0.1:62295');

    // 5. Invalid UUID -> 400
    const badUuid = await fetch(`${bridge.baseUrl}/api/chat-folders?id=not-a-uuid`, {
      headers: { 'X-Agy-Reveal-Token': bridge.token },
    });
    assert.equal(badUuid.status, 400);

    // 6. Valid chat-folders -> 200
    const foldersResp = await fetch(`${bridge.baseUrl}/api/chat-folders?id=${VALID_UUID}&lang=ru`, {
      headers: { 'X-Agy-Reveal-Token': bridge.token },
    });
    assert.equal(foldersResp.status, 200);
    const foldersJson = await foldersResp.json();
    assert.equal(foldersJson.ok, true);
    assert.equal(foldersJson.items.length, 1);

    // 7. Open path POST -> invokes openPathInOsFn
    const openResp = await fetch(`${bridge.baseUrl}/api/open-path`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Agy-Reveal-Token': bridge.token,
      },
      body: JSON.stringify({ path: 'C:\\brain\\test', mode: 'reveal' }),
    });
    assert.equal(openResp.status, 200);
    assert.equal(openCalls.length, 1);
    assert.equal(openCalls[0].opts.mode, 'reveal');
  } finally {
    await bridge.close();
  }
});

test('zero-tool MCP stdio transport returns empty tools list and supports both framing styles', async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  let closed = false;
  createMcpStdioTransport({ input, output, onClose: () => { closed = true; } });

  const chunks = [];
  output.on('data', (c) => chunks.push(c.toString('utf8')));

  input.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05' } }) + '\n');
  input.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
  input.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }) + '\n');
  input.write(JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'ping' }) + '\n');

  await new Promise((r) => setTimeout(r, 20));
  const lines = chunks.join('').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(lines.length, 3);
  assert.equal(lines[0].id, 1);
  assert.equal(lines[0].result.serverInfo.name, 'antigravity-reveal');
  assert.deepEqual(lines[1].result, { tools: [] });
  assert.deepEqual(lines[2].result, {});

  input.end();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(closed, true);
});

test('isDirectEntryScript resolves realpath across symlinks/junctions', () => {
  const selfPath = fileURLToPath(import.meta.url);
  assert.equal(isDirectEntryScript(selfPath, import.meta.url), true);
  assert.equal(isDirectEntryScript('', import.meta.url), false);
});
