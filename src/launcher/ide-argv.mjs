import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

/**
 * Resolves Antigravity IDE's `argv.json` path (compatible with `VSCODE_PORTABLE`).
 * @param {{ env?: Record<string, string|undefined>, homeDir?: string }} [options]
 * @returns {string}
 */
export function resolveIdeArgvPath({ env = process.env, homeDir = homedir() } = {}) {
  const portable = String(env?.VSCODE_PORTABLE || '').trim();
  if (portable) return join(portable, 'argv.json');
  return join(homeDir, '.antigravity-ide', 'argv.json');
}

/**
 * Strips JSONC comments and trailing commas strictly for validation/reading.
 * @param {string} rawText
 */
function parseJsoncObject(rawText) {
  const text = rawText.startsWith('\uFEFF') ? rawText.slice(1) : rawText;
  let out = '';
  let i = 0;
  let inStr = false;
  while (i < text.length) {
    const ch = text[i];
    if (inStr) {
      out += ch;
      if (ch === '\\' && i + 1 < text.length) {
        out += text[i + 1];
        i += 2;
        continue;
      }
      if (ch === '"') inStr = false;
      i += 1;
      continue;
    }
    if (ch === '"') {
      inStr = true;
      out += ch;
      i += 1;
      continue;
    }
    if (ch === '/' && text[i + 1] === '/') {
      i += 2;
      while (i < text.length && text[i] !== '\n') i += 1;
      continue;
    }
    if (ch === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2);
      if (end < 0) return null;
      i = end + 2;
      continue;
    }
    out += ch;
    i += 1;
  }
  const withoutTrailingCommas = out.replace(/,(\s*[}\]])/g, '$1');
  try {
    const parsed = JSON.parse(withoutTrailingCommas);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * Non-destructively ensures `"remote-debugging-port": "0"` exists in a JSONC `argv.json` string,
 * preserving user comments, indentation, and any existing `remote-debugging-port` value.
 *
 * @param {string} rawText
 * @returns {{ valid: boolean, changed: boolean, configured: boolean, text: string }}
 */
export function ensureRemoteDebuggingInArgvText(rawText) {
  const src = String(rawText ?? '');
  if (!src.trim()) {
    const fresh = '{\n\t"remote-debugging-port": "0"\n}\n';
    return { valid: true, changed: true, configured: true, text: fresh };
  }

  const parsed = parseJsoncObject(src);
  if (!parsed) {
    return { valid: false, changed: false, configured: false, text: src };
  }

  // Respect any existing value set by the user or another plugin (e.g. usage-monitor)
  if (Object.prototype.hasOwnProperty.call(parsed, 'remote-debugging-port')) {
    const existing = String(parsed['remote-debugging-port'] ?? '').trim();
    if (/^\d+$/.test(existing)) {
      return { valid: true, changed: false, configured: true, text: src };
    }
  }

  const closeIdx = src.lastIndexOf('}');
  if (closeIdx < 0) {
    return { valid: false, changed: false, configured: false, text: src };
  }

  const eol = src.includes('\r\n') ? '\r\n' : '\n';
  const beforeClose = src.slice(0, closeIdx);
  const afterClose = src.slice(closeIdx);

  // Detect existing indentation style
  const indentMatch = beforeClose.match(/\n([ \t]+)"[^"]+"\s*:/);
  const indent = indentMatch ? indentMatch[1] : '\t';
  const hasProps = Object.keys(parsed).length > 0;

  let head = beforeClose.replace(/[ \t]*$/, '');
  if (hasProps) {
    // Check if the last non-whitespace, non-comment token before `}` is a comma
    const trimmed = head.replace(/(?:\/\/[^\n]*|\/\*[\s\S]*?\*\/|\s)+$/g, '');
    if (!trimmed.endsWith(',')) {
      const insertPos = trimmed.length;
      head = head.slice(0, insertPos) + ',' + head.slice(insertPos);
    }
  }

  const sep = head.endsWith('\n') ? '' : eol;
  const entry = `${sep}${indent}"remote-debugging-port": "0"${eol}`;
  const nextText = `${head}${entry}${afterClose}`;

  if (!parseJsoncObject(nextText)) {
    return { valid: false, changed: false, configured: false, text: src };
  }
  return { valid: true, changed: true, configured: true, text: nextText };
}

/**
 * Ensures `~/.antigravity-ide/argv.json` has `"remote-debugging-port": "0"` when Antigravity IDE
 * config directory exists.
 */
export function ensureIdeArgvConfigured({
  env = process.env,
  homeDir = homedir(),
  fsOps = null,
} = {}) {
  const ops = {
    existsSync: fsOps?.existsSync || existsSync,
    readFileSync: fsOps?.readFileSync || readFileSync,
    writeFileSync: fsOps?.writeFileSync || writeFileSync,
    mkdirSync: fsOps?.mkdirSync || mkdirSync,
    renameSync: fsOps?.renameSync || renameSync,
  };

  const argvPath = resolveIdeArgvPath({ env, homeDir });
  const ideDir = dirname(argvPath);
  if (!ops.existsSync(ideDir) && !ops.existsSync(argvPath)) {
    return { checked: true, changed: false, configured: false, path: argvPath, reason: 'ide_not_installed' };
  }

  let current = '';
  if (ops.existsSync(argvPath)) {
    try {
      current = ops.readFileSync(argvPath, 'utf8');
    } catch {
      return { checked: true, changed: false, configured: false, path: argvPath, reason: 'read_error' };
    }
  }

  const res = ensureRemoteDebuggingInArgvText(current);
  if (!res.valid) {
    return { checked: true, changed: false, configured: false, path: argvPath, reason: 'invalid_jsonc' };
  }
  if (!res.changed) {
    return { checked: true, changed: false, configured: res.configured, path: argvPath, reason: 'already_configured' };
  }

  try {
    ops.mkdirSync(ideDir, { recursive: true });
    const tmpPath = `${argvPath}.agy-reveal.tmp`;
    ops.writeFileSync(tmpPath, res.text, 'utf8');
    ops.renameSync(tmpPath, argvPath);
    return { checked: true, changed: true, configured: true, path: argvPath, reason: 'updated' };
  } catch {
    return { checked: true, changed: false, configured: false, path: argvPath, reason: 'write_error' };
  }
}
