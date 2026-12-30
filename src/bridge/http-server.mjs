import { randomBytes, timingSafeEqual } from 'node:crypto';
import http from 'node:http';
import { inspectPath, openPathInOs } from '../folders/os-open.mjs';
import { CASCADE_UUID_RE, resolveChatFolders } from '../folders/resolver.mjs';

const MAX_BODY_BYTES = 16 * 1024;
const TOKEN_HEADER = 'x-agy-reveal-token';

const ALLOWED_ORIGIN_RE =
  /^(?:https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):\d+|vscode-file:\/\/vscode-app)$/i;

/**
 * Checks whether an HTTP Origin header belongs to a trusted local Antigravity window.
 * @param {unknown} rawOrigin
 * @returns {boolean}
 */
export function isAllowedBridgeOrigin(rawOrigin) {
  const origin = String(rawOrigin || '').trim();
  if (!origin) return false;
  return ALLOWED_ORIGIN_RE.test(origin);
}

/**
 * Constant-time token comparison to prevent timing leaks.
 * @param {unknown} candidate
 * @param {string} expected
 * @returns {boolean}
 */
export function isValidBridgeToken(candidate, expected) {
  const got = String(candidate || '');
  if (!expected || got.length !== expected.length) return false;
  try {
    return timingSafeEqual(Buffer.from(got, 'utf8'), Buffer.from(expected, 'utf8'));
  } catch {
    return false;
  }
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    let bytes = 0;
    req.setEncoding('utf8');
    req.on('data', (chunk) => {
      bytes += Buffer.byteLength(chunk, 'utf8');
      if (bytes > MAX_BODY_BYTES) {
        reject(Object.assign(new Error('Body too large'), { statusCode: 413 }));
        req.destroy();
        return;
      }
      raw += chunk;
    });
    req.on('end', () => {
      if (!raw.trim()) {
        resolve({});
        return;
      }
      try {
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          reject(Object.assign(new Error('Expected JSON object'), { statusCode: 400 }));
          return;
        }
        resolve(parsed);
      } catch {
        reject(Object.assign(new Error('Invalid JSON body'), { statusCode: 400 }));
      }
    });
    req.on('error', (err) => reject(err));
  });
}

function sendJson(res, status, payload, corsHeaders) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    ...corsHeaders,
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body, 'utf8'),
  });
  res.end(body);
}

/**
 * Starts the loopback-only HTTP bridge used by the injected page hook to resolve
 * chat folders on disk and open/reveal paths natively across Windows, macOS, and Linux.
 *
 * @param {{
 *   token?: string,
 *   platform?: string,
 *   resolveChatFoldersFn?: typeof resolveChatFolders,
 *   openPathInOsFn?: typeof openPathInOs,
 *   inspectPathFn?: typeof inspectPath,
 *   env?: Record<string, string|undefined>,
 *   homeDir?: string,
 * }} [options]
 */
export async function startBridgeServer(options = {}) {
  const token = options.token || randomBytes(32).toString('hex');
  const platform = options.platform || process.platform;
  const resolveFoldersFn = options.resolveChatFoldersFn || resolveChatFolders;
  const openFn = options.openPathInOsFn || openPathInOs;
  const inspectFn = options.inspectPathFn || inspectPath;

  const server = http.createServer(async (req, res) => {
    const origin = String(req.headers.origin || '').trim();
    const hasOrigin = Boolean(origin);
    const originAllowed = !hasOrigin || isAllowedBridgeOrigin(origin);

    const corsHeaders = originAllowed && hasOrigin
      ? {
          'Access-Control-Allow-Origin': origin,
          'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
          'Access-Control-Allow-Headers': 'Content-Type, X-Agy-Reveal-Token',
          'Access-Control-Allow-Private-Network': 'true',
          Vary: 'Origin',
        }
      : { Vary: 'Origin' };

    if (!originAllowed) {
      sendJson(res, 403, { ok: false, error: 'Forbidden origin' }, corsHeaders);
      return;
    }

    if (req.method === 'OPTIONS') {
      res.writeHead(204, corsHeaders);
      res.end();
      return;
    }

    const reqToken = req.headers[TOKEN_HEADER];
    if (!isValidBridgeToken(reqToken, token)) {
      sendJson(res, 401, { ok: false, error: 'Unauthorized' }, corsHeaders);
      return;
    }

    let url;
    try {
      url = new URL(req.url || '/', 'http://127.0.0.1');
    } catch {
      sendJson(res, 400, { ok: false, error: 'Bad URL' }, corsHeaders);
      return;
    }

    try {
      if (req.method === 'GET' && url.pathname === '/api/health') {
        sendJson(res, 200, { ok: true, platform }, corsHeaders);
        return;
      }

      if (req.method === 'GET' && url.pathname === '/api/chat-folders') {
        const cascadeId = String(url.searchParams.get('id') || '').trim();
        if (!CASCADE_UUID_RE.test(cascadeId)) {
          sendJson(res, 400, { ok: false, error: 'Invalid cascadeId' }, corsHeaders);
          return;
        }
        const locale = String(url.searchParams.get('lang') || 'en').trim();
        const activeWorkspaceHint = String(url.searchParams.get('workspace') || '').trim();
        const resolved = await resolveFoldersFn(cascadeId, {
          locale,
          platform,
          env: options.env,
          homeDir: options.homeDir,
          activeWorkspaceHint,
        });
        sendJson(res, 200, { ok: true, ...resolved }, corsHeaders);
        return;
      }

      if (req.method === 'GET' && url.pathname === '/api/inspect-path') {
        const rawTarget = String(url.searchParams.get('uri') || url.searchParams.get('path') || '').trim();
        if (!rawTarget) {
          sendJson(res, 400, { ok: false, error: 'Missing uri or path' }, corsHeaders);
          return;
        }
        const info = inspectFn(rawTarget, { platform });
        sendJson(res, 200, { ok: true, ...info }, corsHeaders);
        return;
      }

      if (req.method === 'POST' && url.pathname === '/api/open-path') {
        const body = await readJsonBody(req);
        const rawTarget = String(body.path || body.uri || '').trim();
        const mode = body.mode === 'reveal' ? 'reveal' : 'open';
        if (!rawTarget) {
          sendJson(res, 400, { ok: false, error: 'Missing path or uri' }, corsHeaders);
          return;
        }
        const result = await openFn(rawTarget, { mode, platform });
        sendJson(res, result.ok ? 200 : 400, result, corsHeaders);
        return;
      }

      sendJson(res, 404, { ok: false, error: 'Not found' }, corsHeaders);
    } catch (err) {
      const status = Number(err?.statusCode) || 500;
      sendJson(res, status, { ok: false, error: err?.message || 'Internal error' }, corsHeaders);
    }
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });

  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  const baseUrl = `http://127.0.0.1:${port}`;

  return {
    server,
    port,
    baseUrl,
    token,
    close: () =>
      new Promise((resolve) => {
        try {
          server.close(() => resolve());
          server.closeAllConnections?.();
        } catch {
          resolve();
        }
      }),
  };
}
