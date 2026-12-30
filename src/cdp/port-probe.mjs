import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import http from 'node:http';
import { homedir } from 'node:os';
import { join } from 'node:path';

const PROBE_TIMEOUT_MS = 1000;
const NEG_TTL_REFUSED_MS = 30_000;
const NEG_TTL_TIMEOUT_MS = 10_000;
const MAX_VERSION_BYTES = 16 * 1024;
const MAX_LIST_BYTES = 256 * 1024;

const LOOPBACK_WS_RE = /^ws:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):\d+\//i;
const LOOPBACK_HTTP_RE = /^http:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):(\d+)(?:\/|$)/i;
const LOOPBACK_HTTPS_RE = /^https:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):(\d+)(?:\/|$)/i;
const ANTIGRAVITY_TITLE_RE = /(?:\bantigravity\b|\[SSH:\s*[^\]\r\n]+\])/i;
const IDE_WORKBENCH_URL_RE =
  /^vscode-file:\/\/vscode-app\/.+\/workbench(?:\.esm|-jetski-agent)?\.html(?:[?#]|$)/i;

/**
 * Returns platform-specific candidate paths for `DevToolsActivePort` written by
 * Antigravity Desktop App and Antigravity IDE.
 *
 * @param {{ env?: Record<string, string|undefined>, platform?: string, homeDir?: string, fsOps?: { readdirSync?: typeof readdirSync } }} [options]
 * @returns {string[]}
 */
export function resolveDevToolsPortCandidates({
  env = process.env,
  platform = process.platform,
  homeDir = homedir(),
  fsOps = null,
} = {}) {
  const explicit = String(env?.ANTIGRAVITY_DEVTOOLS_PORT_FILE || '').trim();
  if (explicit) return [explicit];

  const out = [];
  const seen = new Set();
  const push = (p) => {
    const clean = String(p || '').trim();
    if (clean && !seen.has(clean)) {
      seen.add(clean);
      out.push(clean);
    }
  };

  if (platform === 'win32') {
    const appData = String(env?.APPDATA || join(homeDir, 'AppData', 'Roaming')).trim();
    push(join(appData, 'Antigravity', 'DevToolsActivePort'));
    push(join(appData, 'Antigravity IDE', 'DevToolsActivePort'));
    return out;
  }

  if (platform === 'darwin') {
    const appSupport = join(homeDir, 'Library', 'Application Support');
    push(join(appSupport, 'Antigravity', 'DevToolsActivePort'));
    push(join(appSupport, 'Antigravity IDE', 'DevToolsActivePort'));
    return out;
  }

  // Linux / POSIX (XDG, Flatpak, Snap)
  const xdgConfig = String(env?.XDG_CONFIG_HOME || join(homeDir, '.config')).trim();
  push(join(xdgConfig, 'Antigravity', 'DevToolsActivePort'));
  push(join(xdgConfig, 'antigravity', 'DevToolsActivePort'));
  push(join(xdgConfig, 'Antigravity IDE', 'DevToolsActivePort'));

  const readdirFn = fsOps?.readdirSync || readdirSync;
  const flatpakRoot = join(homeDir, '.var', 'app');
  try {
    for (const entry of readdirFn(flatpakRoot) || []) {
      const name = typeof entry === 'string' ? entry : String(entry?.name || '');
      if (!name || !/antigravity/i.test(name)) continue;
      push(join(flatpakRoot, name, 'config', 'Antigravity', 'DevToolsActivePort'));
      push(join(flatpakRoot, name, 'config', 'antigravity', 'DevToolsActivePort'));
      push(join(flatpakRoot, name, 'config', 'Antigravity IDE', 'DevToolsActivePort'));
    }
  } catch {}

  const snapRoot = join(homeDir, 'snap');
  try {
    for (const entry of readdirFn(snapRoot) || []) {
      const name = typeof entry === 'string' ? entry : String(entry?.name || '');
      if (!name || !/antigravity/i.test(name)) continue;
      push(join(snapRoot, name, 'current', '.config', 'Antigravity', 'DevToolsActivePort'));
      push(join(snapRoot, name, 'current', '.config', 'antigravity', 'DevToolsActivePort'));
      push(join(snapRoot, name, 'current', '.config', 'Antigravity IDE', 'DevToolsActivePort'));
    }
  } catch {}

  return out;
}

/**
 * Parses a two-line Chromium `DevToolsActivePort` file.
 * @param {unknown} rawText
 * @returns {{ port: number, browserWsPath: string }|null}
 */
export function parseDevToolsActivePort(rawText) {
  if (typeof rawText !== 'string' || !rawText) return null;
  const lines = rawText.split(/\r?\n/);
  const first = String(lines[0] || '').trim();
  if (!/^\d+$/.test(first)) return null;
  const port = Number(first);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) return null;
  const second = String(lines[1] || '').trim();
  const browserWsPath = second.startsWith('/') ? second : '';
  return { port, browserWsPath };
}

/**
 * Verifies `/json/version` payload against `expectedBrowserWsPath` to prevent stale port collisions.
 * @param {unknown} payload
 * @param {string} [expectedBrowserWsPath='']
 * @returns {{ valid: boolean, reason: string }}
 */
export function verifyBrowserIdentity(payload, expectedBrowserWsPath = '') {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return { valid: false, reason: 'invalid_payload' };
  }
  const wsUrl = String(payload.webSocketDebuggerUrl || '').trim();
  const browserLabel = String(payload.Browser || payload['Protocol-Version'] || '').trim();
  if (!wsUrl && !browserLabel) {
    return { valid: false, reason: 'not_devtools' };
  }
  const expected = String(expectedBrowserWsPath || '').trim();
  if (expected) {
    if (!wsUrl) return { valid: false, reason: 'missing_ws_url' };
    try {
      const parsed = new URL(wsUrl);
      if (parsed.pathname !== expected) {
        return { valid: false, reason: 'browser_ws_path_mismatch' };
      }
    } catch {
      if (!wsUrl.endsWith(expected)) {
        return { valid: false, reason: 'browser_ws_path_mismatch' };
      }
    }
  }
  return { valid: true, reason: 'ok' };
}

/**
 * Classifies whether a CDP `/json/list` target is an injectable Antigravity Hub window
 * or Antigravity IDE embedded chat view. Strictly excludes embedded browser tabs,
 * `data:` splash screens, DevTools windows, and non-loopback origins.
 *
 * @param {object} target
 * @returns {'desktop-hub'|'ide-chat'|null}
 */
export function classifyAntigravityTarget(target) {
  if (!target || typeof target !== 'object') return null;
  const wsUrl = String(target.webSocketDebuggerUrl || '').trim();
  if (!LOOPBACK_WS_RE.test(wsUrl)) return null;

  const url = String(target.url || '').trim();
  const type = String(target.type || '').trim().toLowerCase();
  const title = String(target.title || '').trim();

  // Antigravity Desktop Hub top-level page
  if (type === 'page') {
    if (String(target.parentId || '').trim()) return null;
    if (/[?&]extension(?:View|Variant)=/i.test(url)) return null;
    if (IDE_WORKBENCH_URL_RE.test(url)) return null; // IDE chat runs inside its OOPIF iframe/webview
    if (LOOPBACK_HTTPS_RE.test(url)) return 'desktop-hub';
    if (LOOPBACK_HTTP_RE.test(url) && ANTIGRAVITY_TITLE_RE.test(title)) {
      return 'desktop-hub';
    }
    return null;
  }

  // Antigravity IDE / VS Code embedded chat iframe or webview
  if (type === 'iframe' || type === 'webview') {
    if (!LOOPBACK_HTTP_RE.test(url) && !LOOPBACK_HTTPS_RE.test(url)) return null;
    if (/[?&]extension(?:View|Variant)=/i.test(url)) {
      return 'ide-chat';
    }
  }

  return null;
}

export function fetchLocalJson(port, urlPath, { timeoutMs = PROBE_TIMEOUT_MS, maxBytes = MAX_VERSION_BYTES } = {}) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (err, val) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (err) reject(err);
      else resolve(val);
    };
    const req = http.get(
      {
        hostname: '127.0.0.1',
        port,
        path: urlPath,
        agent: false,
        headers: { Connection: 'close' },
      },
      (res) => {
        res.on('error', (err) => finish(err));
        if (res.statusCode !== 200) {
          res.resume();
          finish(new Error(`HTTP_${res.statusCode || 0}`));
          return;
        }
        let raw = '';
        let bytes = 0;
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          bytes += Buffer.byteLength(chunk, 'utf8');
          if (bytes > maxBytes) {
            req.destroy(new Error('RESPONSE_TOO_LARGE'));
            return;
          }
          raw += chunk;
        });
        res.on('end', () => {
          try {
            finish(null, JSON.parse(raw));
          } catch {
            finish(new Error('INVALID_JSON'));
          }
        });
      }
    );
    const timer = setTimeout(() => {
      req.destroy(new Error('TIMEOUT'));
      finish(new Error('TIMEOUT'));
    }, timeoutMs);
    req.on('error', (err) => finish(err));
  });
}

/**
 * Stateful prober with bounded negative caching for stale `DevToolsActivePort` files.
 */
export function createCdpPortProber(options = {}) {
  const fetchJsonFn = options.fetchJsonFn || fetchLocalJson;
  const fsOps = {
    existsSync: options.fsOps?.existsSync || existsSync,
    readFileSync: options.fsOps?.readFileSync || readFileSync,
    statSync: options.fsOps?.statSync || statSync,
    readdirSync: options.fsOps?.readdirSync || readdirSync,
  };
  const negCache = new Map(); // cacheKey -> { expiresAt, reason }

  async function discoverTargets() {
    const candidates = resolveDevToolsPortCandidates({
      env: options.env,
      platform: options.platform,
      homeDir: options.homeDir,
      fsOps,
    });
    const now = Date.now();
    const livePorts = [];
    const staleFiles = [];
    const targets = [];
    const seenWsUrls = new Set();

    for (const filePath of candidates) {
      if (!fsOps.existsSync(filePath)) continue;
      let mtimeMs = 0;
      let rawText = '';
      try {
        mtimeMs = Number(fsOps.statSync(filePath)?.mtimeMs || 0);
        rawText = fsOps.readFileSync(filePath, 'utf8');
      } catch {
        continue;
      }

      const parsed = parseDevToolsActivePort(rawText);
      if (!parsed) continue;

      const cacheKey = `${filePath}|${mtimeMs}|${parsed.port}|${parsed.browserWsPath}`;
      const cachedNeg = negCache.get(cacheKey);
      if (cachedNeg && cachedNeg.expiresAt > now) {
        staleFiles.push({ filePath, port: parsed.port, reason: cachedNeg.reason });
        continue;
      }

      try {
        const version = await fetchJsonFn(parsed.port, '/json/version', {
          timeoutMs: PROBE_TIMEOUT_MS,
          maxBytes: MAX_VERSION_BYTES,
        });
        const idCheck = verifyBrowserIdentity(version, parsed.browserWsPath);
        if (!idCheck.valid) {
          negCache.set(cacheKey, { expiresAt: now + NEG_TTL_REFUSED_MS, reason: idCheck.reason });
          staleFiles.push({ filePath, port: parsed.port, reason: idCheck.reason });
          continue;
        }
        negCache.delete(cacheKey);
        livePorts.push({ filePath, port: parsed.port });

        const list = await fetchJsonFn(parsed.port, '/json/list', {
          timeoutMs: PROBE_TIMEOUT_MS,
          maxBytes: MAX_LIST_BYTES,
        });
        if (Array.isArray(list)) {
          for (const item of list) {
            const kind = classifyAntigravityTarget(item);
            if (!kind) continue;
            const wsUrl = String(item.webSocketDebuggerUrl || '').trim();
            if (seenWsUrls.has(wsUrl)) continue;
            seenWsUrls.add(wsUrl);
            targets.push({
              kind,
              wsUrl,
              port: parsed.port,
              title: String(item.title || ''),
              url: String(item.url || ''),
            });
          }
        }
      } catch (err) {
        const code = err?.code || err?.message || 'PROBE_FAILED';
        const ttl = code === 'TIMEOUT' ? NEG_TTL_TIMEOUT_MS : NEG_TTL_REFUSED_MS;
        negCache.set(cacheKey, { expiresAt: now + ttl, reason: code });
        staleFiles.push({ filePath, port: parsed.port, reason: code });
      }
    }

    // Prune expired cache entries
    if (negCache.size > 32) {
      for (const [k, v] of negCache.entries()) {
        if (v.expiresAt <= now) negCache.delete(k);
      }
    }

    return { livePorts, staleFiles, targets };
  }

  return { discoverTargets };
}
