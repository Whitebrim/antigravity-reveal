import { realpathSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { startBridgeServer } from './bridge/http-server.mjs';
import { createCdpController } from './cdp/controller.mjs';
import { buildDisposeExpression, buildInstallExpression } from './inject/page-hook.mjs';
import { ensureLaunchersConfigured } from './launcher/index.mjs';

const SERVER_NAME = 'antigravity-reveal';
const SERVER_VERSION = '1.0.2';

/**
 * Minimal zero-tool MCP Stdio server keep-alive.
 *
 * - Returns `tools: []` on `tools/list` so it consumes ZERO agent context tokens.
 * - Starts automatically whenever Antigravity Desktop App or IDE loads the plugin.
 * - Cleanly unmounts all injected page hooks when stdin closes (plugin disabled / host exit).
 */
export function createMcpStdioTransport({ input = process.stdin, output = process.stdout, onClose = null } = {}) {
  let buffer = Buffer.alloc(0);
  let usesContentLength = false;

  const writeMessage = (obj) => {
    const json = JSON.stringify(obj);
    if (usesContentLength) {
      const len = Buffer.byteLength(json, 'utf8');
      output.write(`Content-Length: ${len}\r\n\r\n${json}`);
    } else {
      output.write(`${json}\n`);
    }
  };

  const handleMessage = (msg) => {
    if (!msg || typeof msg !== 'object') return;
    const { id, method, params } = msg;

    // Notifications have no id and require no response
    if (id === undefined || id === null) return;

    if (method === 'initialize') {
      const clientProto =
        typeof params?.protocolVersion === 'string' && params.protocolVersion
          ? params.protocolVersion
          : '2024-11-05';
      writeMessage({
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: clientProto,
          capabilities: { tools: {} },
          serverInfo: { name: SERVER_NAME, version: SERVER_VERSION },
        },
      });
      return;
    }

    if (method === 'tools/list') {
      writeMessage({ jsonrpc: '2.0', id, result: { tools: [] } });
      return;
    }

    if (method === 'resources/list') {
      writeMessage({ jsonrpc: '2.0', id, result: { resources: [] } });
      return;
    }

    if (method === 'prompts/list') {
      writeMessage({ jsonrpc: '2.0', id, result: { prompts: [] } });
      return;
    }

    if (method === 'ping') {
      writeMessage({ jsonrpc: '2.0', id, result: {} });
      return;
    }

    writeMessage({
      jsonrpc: '2.0',
      id,
      error: { code: -32601, message: `Method not found: ${String(method)}` },
    });
  };

  const processBuffer = () => {
    while (buffer.length > 0) {
      // Check for Content-Length LSP-style header framing
      const headStr = buffer.subarray(0, Math.min(buffer.length, 64)).toString('latin1');
      if (/^Content-Length:/i.test(headStr)) {
        usesContentLength = true;
        const sep = buffer.indexOf('\r\n\r\n');
        if (sep === -1) return;
        const headers = buffer.subarray(0, sep).toString('latin1');
        const m = headers.match(/Content-Length:\s*(\d+)/i);
        if (!m) {
          buffer = buffer.subarray(sep + 4);
          continue;
        }
        const contentLen = Number(m[1]);
        const bodyStart = sep + 4;
        if (buffer.length < bodyStart + contentLen) return;
        const rawJson = buffer.subarray(bodyStart, bodyStart + contentLen).toString('utf8');
        buffer = buffer.subarray(bodyStart + contentLen);
        try {
          handleMessage(JSON.parse(rawJson));
        } catch {}
        continue;
      }

      // Standard MCP newline-delimited JSON
      const nl = buffer.indexOf('\n');
      if (nl === -1) return;
      const line = buffer.subarray(0, nl).toString('utf8').trim();
      buffer = buffer.subarray(nl + 1);
      if (!line) continue;
      try {
        handleMessage(JSON.parse(line));
      } catch {}
    }
  };

  input.on('data', (chunk) => {
    buffer = Buffer.concat([buffer, Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)]);
    processBuffer();
  });

  const triggerClose = () => {
    if (typeof onClose === 'function') void onClose();
  };
  input.on('end', triggerClose);
  input.on('close', triggerClose);
  input.resume?.();

  return { writeMessage };
}

export async function runMain() {
  let bridge = null;
  let controller = null;
  let shuttingDown = false;

  const shutdown = async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    try {
      await controller?.stop?.();
    } catch {}
    try {
      await bridge?.close?.();
    } catch {}
    process.exit(0);
  };

  process.on('SIGTERM', () => void shutdown());
  process.on('SIGINT', () => void shutdown());

  // 1. Start MCP stdio transport immediately so host handshake never times out
  createMcpStdioTransport({ onClose: shutdown });

  // 2. Start loopback HTTP bridge
  bridge = await startBridgeServer();

  // 3. Ensure standalone cross-platform `--remote-debugging-port=0` provisioning (non-blocking)
  void ensureLaunchersConfigured().catch(() => undefined);

  // 4. Start CDP discovery & in-memory hook controller
  controller = createCdpController({
    buildInstallExpression: () =>
      buildInstallExpression({
        bridgeUrl: bridge.baseUrl,
        token: bridge.token,
        platform: process.platform,
      }),
    buildDisposeExpression: () => buildDisposeExpression(),
    pollIntervalMs: 3000,
  });
  controller.start();
}

export function isDirectEntryScript(argv1, moduleUrl) {
  if (!argv1) return false;
  try {
    const resolvedArgv = realpathSync(argv1);
    const resolvedSelf = realpathSync(fileURLToPath(moduleUrl));
    if (process.platform === 'win32') {
      return resolvedArgv.toLowerCase() === resolvedSelf.toLowerCase();
    }
    return resolvedArgv === resolvedSelf;
  } catch {
    return pathToFileURL(argv1).href === moduleUrl;
  }
}

if (isDirectEntryScript(process.argv[1], import.meta.url)) {
  runMain().catch((err) => {
    process.stderr.write(`[antigravity-reveal] fatal: ${err?.stack || err}\n`);
    process.exit(1);
  });
}
