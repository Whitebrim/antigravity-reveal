import { spawn } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { dirname, posix as pathPosix, win32 as pathWin32 } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

/**
 * Strips trailing path separators while keeping filesystem roots intact (`C:\`, `/`, `\\host\share\`).
 * @param {string} fsPath
 * @param {string} [platform=process.platform]
 * @returns {string}
 */
export function stripTrailingSlash(fsPath, platform = process.platform) {
  const s = String(fsPath || '');
  if (!s) return '';
  if (platform === 'win32') {
    // Keep drive root like C:\
    if (/^[a-zA-Z]:[\\/]+$/.test(s)) {
      return `${s[0].toUpperCase()}:\\`;
    }
    return s.replace(/[\\/]+$/, '');
  }
  if (/^\/+$/.test(s)) return '/';
  return s.replace(/\/+$/, '');
}

/**
 * Parses a `file://` URI (including `#L10-L20`, `?query`, `%3A` encoded drive letters, UNC/WSL hosts)
 * or raw local filesystem path into a clean OS path.
 *
 * @param {unknown} rawInput
 * @param {{ platform?: string, stripTrailing?: boolean }} [options]
 * @returns {string}
 */
export function normalizeFileTarget(
  rawInput,
  { platform = process.platform, stripTrailing = true } = {}
) {
  const raw = String(rawInput ?? '').trim();
  if (!raw) return '';

  let result = '';
  if (/^file:/i.test(raw)) {
    let parsed;
    try {
      parsed = new URL(raw);
    } catch {
      return '';
    }
    if (parsed.protocol !== 'file:') return '';
    parsed.hash = '';
    parsed.search = '';

    const isWin = platform === 'win32';
    // Decode pathname carefully so Windows-style file:///c%3A/... works even in cross-platform tests on POSIX.
    let decodedPath;
    try {
      decodedPath = decodeURIComponent(parsed.pathname);
    } catch {
      return '';
    }

    if (isWin) {
      if (parsed.hostname && parsed.hostname.toLowerCase() !== 'localhost') {
        // UNC / WSL host: file://wsl.localhost/Ubuntu/home/... -> \\wsl.localhost\Ubuntu\home\...
        const tail = decodedPath.replace(/\//g, '\\');
        result = `\\\\${parsed.hostname}${tail}`;
      } else if (/^\/[a-zA-Z]:(?:\/|$)/.test(decodedPath)) {
        const drive = decodedPath[1].toUpperCase();
        const rest = decodedPath.slice(3).replace(/\//g, '\\') || '\\';
        result = `${drive}:${rest}`;
      } else {
        try {
          result = fileURLToPath(parsed, { windows: true });
        } catch {
          result = decodedPath.replace(/\//g, '\\');
        }
      }
    } else {
      try {
        result = fileURLToPath(parsed, { windows: false });
      } catch {
        result = decodedPath;
      }
    }
  } else {
    // Raw path — strip trailing :line(:col) only if it is NOT a Windows drive letter (C:\...)
    result = raw;
    if (platform === 'win32') {
      if (/^[a-zA-Z]:[\\/]/.test(result)) {
        result = `${result[0].toUpperCase()}${result.slice(1).replace(/\//g, '\\')}`;
      } else if (/^\\\\[^\\]+\\[^\\]+/.test(result)) {
        result = result.replace(/\//g, '\\');
      }
    }
  }

  return stripTrailing ? stripTrailingSlash(result, platform) : result;
}

/**
 * Converts a normalized OS path back to a clean `file://` URI (without `#...`).
 * @param {string} fsPath
 * @param {string} [platform=process.platform]
 * @returns {string}
 */
export function toCleanFileUri(fsPath, platform = process.platform) {
  const clean = normalizeFileTarget(fsPath, { platform, stripTrailing: true });
  if (!clean) return '';
  if (platform === 'win32') {
    if (clean.startsWith('\\\\')) {
      const parts = clean.slice(2).split('\\');
      const host = parts.shift() || '';
      const encoded = parts.map((seg) => encodeURIComponent(seg)).join('/');
      return `file://${host}/${encoded}`;
    }
    if (/^[a-zA-Z]:/.test(clean)) {
      const drive = clean[0];
      const rest = clean
        .slice(2)
        .split('\\')
        .filter((s, idx) => idx > 0 || s !== '')
        .map((seg) => encodeURIComponent(seg))
        .join('/');
      return `file:///${drive}:${rest ? '/' + rest : '/'}`;
    }
  }
  try {
    return pathToFileURL(clean).toString();
  } catch {
    return '';
  }
}

/**
 * Pure helper computing the OS-native spawn invocation for opening or revealing a path.
 * Never uses `shell: true` to guarantee safety against shell metacharacters.
 *
 * @param {string} fsPath
 * @param {{ mode?: 'open'|'reveal', platform?: string }} [options]
 * @returns {{
 *   command: string,
 *   args: string[],
 *   options: object,
 *   fallback?: { command: string, args: string[], options: object }
 * }}
 */
export function buildOsOpenCommand(
  fsPath,
  { mode = 'open', platform = process.platform } = {}
) {
  const cleanPath = normalizeFileTarget(fsPath, { platform, stripTrailing: true });
  if (!cleanPath) {
    throw new Error('Invalid or empty filesystem path');
  }

  if (platform === 'win32') {
    const safeWinPath = cleanPath.replace(/"/g, '');
    // IMPORTANT: Never set `windowsHide: true` when spawning `explorer.exe` —
    // it passes SW_HIDE in STARTUPINFO, causing Windows Explorer to create invisible windows!
    if (mode === 'reveal') {
      return {
        command: 'explorer.exe',
        args: [`/select,"${safeWinPath}"`],
        options: {
          detached: true,
          stdio: 'ignore',
          windowsHide: false,
          windowsVerbatimArguments: true,
        },
      };
    }
    return {
      command: 'explorer.exe',
      args: [safeWinPath],
      options: {
        detached: true,
        stdio: 'ignore',
        windowsHide: false,
      },
    };
  }

  if (platform === 'darwin') {
    return {
      command: 'open',
      args: mode === 'reveal' ? ['-R', cleanPath] : [cleanPath],
      options: {
        detached: true,
        stdio: 'ignore',
      },
    };
  }

  // Linux / BSD (Freedesktop)
  if (mode === 'reveal') {
    const fileUri = toCleanFileUri(cleanPath, 'linux');
    const parentDir = pathPosix.dirname(cleanPath) || '/';
    return {
      command: 'dbus-send',
      args: [
        '--session',
        '--print-reply',
        '--dest=org.freedesktop.FileManager1',
        '/org/freedesktop/FileManager1',
        'org.freedesktop.FileManager1.ShowItems',
        `array:string:${fileUri}`,
        'string:',
      ],
      options: {
        stdio: 'ignore',
      },
      fallback: {
        command: 'xdg-open',
        args: [parentDir],
        options: {
          detached: true,
          stdio: 'ignore',
        },
      },
    };
  }

  return {
    command: 'xdg-open',
    args: [cleanPath],
    options: {
      detached: true,
      stdio: 'ignore',
    },
  };
}

/**
 * Inspects whether a target path exists and whether it is a directory.
 * @param {string} rawInput
 * @param {{ platform?: string, existsSyncFn?: typeof existsSync, statSyncFn?: typeof statSync }} [options]
 */
export function inspectPath(
  rawInput,
  { platform = process.platform, existsSyncFn = existsSync, statSyncFn = statSync } = {}
) {
  const fsPath = normalizeFileTarget(rawInput, { platform, stripTrailing: true });
  if (!fsPath) return { exists: false, isDirectory: false, fsPath: '' };
  try {
    if (!existsSyncFn(fsPath)) return { exists: false, isDirectory: false, fsPath };
    const st = statSyncFn(fsPath);
    return { exists: true, isDirectory: Boolean(st?.isDirectory?.()), fsPath };
  } catch {
    return { exists: false, isDirectory: false, fsPath };
  }
}

/**
 * Opens a folder/file or reveals an item in the OS file manager.
 *
 * @param {string} rawInput
 * @param {{
 *   mode?: 'open'|'reveal',
 *   platform?: string,
 *   spawnFn?: typeof spawn,
 *   existsSyncFn?: typeof existsSync,
 * }} [options]
 * @returns {Promise<{ ok: boolean, path: string, error?: string }>}
 */
export async function openPathInOs(
  rawInput,
  {
    mode = 'open',
    platform = process.platform,
    spawnFn = spawn,
    existsSyncFn = existsSync,
  } = {}
) {
  const cleanPath = normalizeFileTarget(rawInput, { platform, stripTrailing: true });
  if (!cleanPath) {
    return { ok: false, path: '', error: 'Invalid path or file URI' };
  }
  if (!existsSyncFn(cleanPath)) {
    // If revealing a missing file whose parent still exists, fall back to opening parent only? No, report cleanly.
    const parent = platform === 'win32' ? pathWin32.dirname(cleanPath) : dirname(cleanPath);
    if (!parent || !existsSyncFn(parent)) {
      return { ok: false, path: cleanPath, error: 'Path does not exist' };
    }
    return { ok: false, path: cleanPath, error: 'Target does not exist' };
  }

  const spec = buildOsOpenCommand(cleanPath, { mode, platform });

  // Linux reveal uses dbus-send first and falls back to xdg-open on error/non-zero exit.
  if (spec.fallback) {
    const dbusOk = await new Promise((resolve) => {
      try {
        const child = spawnFn(spec.command, spec.args, spec.options);
        let settled = false;
        const done = (ok) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve(ok);
        };
        const timer = setTimeout(() => {
          try {
            child.kill?.();
          } catch {}
          done(false);
        }, 2500);
        child.on('error', () => done(false));
        child.on('exit', (code) => done(code === 0));
      } catch {
        resolve(false);
      }
    });
    if (dbusOk) {
      return { ok: true, path: cleanPath };
    }
    try {
      const fb = spawnFn(spec.fallback.command, spec.fallback.args, spec.fallback.options);
      fb.on?.('error', () => {});
      fb.unref?.();
      return { ok: true, path: cleanPath };
    } catch (err) {
      return { ok: false, path: cleanPath, error: err?.message || String(err) };
    }
  }

  return new Promise((resolve) => {
    try {
      const child = spawnFn(spec.command, spec.args, spec.options);
      let settled = false;
      const done = (res) => {
        if (settled) return;
        settled = true;
        resolve(res);
      };
      child.on?.('error', (err) => done({ ok: false, path: cleanPath, error: err?.message || String(err) }));
      child.unref?.();
      // Give spawn a short tick to emit synchronous ENOENT errors if any.
      setTimeout(() => done({ ok: true, path: cleanPath }), 25);
    } catch (err) {
      resolve({ ok: false, path: cleanPath, error: err?.message || String(err) });
    }
  });
}
