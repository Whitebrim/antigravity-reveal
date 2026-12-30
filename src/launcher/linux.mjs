import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';

export const REMOTE_DEBUG_FLAG = '--remote-debugging-port=0';
const REMOTE_DEBUG_ANY_RE = /(?:^|\s)--remote-debugging-port(?:=\d+|\s+\d+)?(?=\s|$)/i;

function splitExecTokens(cmdBody) {
  const tokens = [];
  const re = /(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\s"']+)+/g;
  let m;
  while ((m = re.exec(cmdBody)) !== null) {
    tokens.push({ raw: m[0], start: m.index, end: m.index + m[0].length });
  }
  return tokens;
}

function unquote(tok) {
  if ((tok.startsWith('"') && tok.endsWith('"')) || (tok.startsWith("'") && tok.endsWith("'"))) {
    return tok.slice(1, -1);
  }
  return tok;
}

function isDesktopAntigravityLeaf(leaf) {
  const lower = String(leaf || '').trim().toLowerCase();
  if (!lower || lower.includes('antigravity-ide') || lower.includes('antigravity ide')) {
    return false;
  }
  return (
    lower === 'antigravity' ||
    lower === 'antigravity-app' ||
    /^antigravity(?:[-_].+)?\.appimage$/i.test(lower)
  );
}

/**
 * Idempotently appends `--remote-debugging-port=0` to `Exec=` lines targeting Antigravity Desktop
 * inside an XDG `.desktop` file, placing the flag before `--` and freedesktop `%U`/`%F` field codes.
 *
 * @param {string} rawText
 * @returns {{ matched: boolean, changed: boolean, configured: boolean, text: string }}
 */
export function patchLinuxDesktopEntryText(rawText) {
  if (typeof rawText !== 'string' || !rawText.trim()) {
    return { matched: false, changed: false, configured: false, text: String(rawText || '') };
  }
  const eol = rawText.includes('\r\n') ? '\r\n' : '\n';
  const lines = rawText.split(/\r?\n/);
  let matched = false;
  let changed = false;
  let configured = false;

  const nextLines = lines.map((line) => {
    const execMatch = line.match(/^(\s*Exec\s*=\s*)(.+)$/);
    if (!execMatch) return line;
    const prefix = execMatch[1];
    const cmdBody = execMatch[2].trim();
    const tokens = splitExecTokens(cmdBody);
    if (!tokens.length) return line;

    let idx = 0;
    const firstLeaf = (unquote(tokens[0].raw).split('/').pop() || '').toLowerCase();
    if (firstLeaf === 'env') {
      idx = 1;
      while (idx < tokens.length) {
        const u = unquote(tokens[idx].raw);
        if (u === '-u' || u === '--unset') {
          idx += 2;
          continue;
        }
        if (u === '-S' || u === '-i' || u.startsWith('--unset=') || /^[A-Za-z_][A-Za-z0-9_]*=/.test(u)) {
          idx += 1;
          continue;
        }
        break;
      }
    }
    if (idx >= tokens.length) return line;

    const exeTok = tokens[idx];
    const exeLeaf = unquote(exeTok.raw).split('/').pop() || '';
    if (!isDesktopAntigravityLeaf(exeLeaf)) return line;

    matched = true;
    const headThroughExe = cmdBody.slice(0, exeTok.end).trim();
    const rest = cmdBody.slice(exeTok.end).trim();

    if (REMOTE_DEBUG_ANY_RE.test(rest)) {
      configured = true;
      return line;
    }

    configured = true;
    changed = true;

    const doubleDash = rest.match(/^(.*?)(?:^|\s)(--(?:\s+.*)?)$/);
    if (doubleDash) {
      const before = doubleDash[1].trim();
      const after = doubleDash[2].trim();
      const mid = before ? `${before} ${REMOTE_DEBUG_FLAG}` : REMOTE_DEBUG_FLAG;
      return `${prefix}${headThroughExe} ${mid} ${after}`;
    }

    const fieldCodes = rest.match(/^(.*?)\s*(%[fFuUdDnNickvm](?:\s+%[fFuUdDnNickvm])*)\s*$/);
    if (fieldCodes) {
      const before = fieldCodes[1].trim();
      const codes = fieldCodes[2].trim();
      const mid = before ? `${before} ${REMOTE_DEBUG_FLAG}` : REMOTE_DEBUG_FLAG;
      return `${prefix}${headThroughExe} ${mid} ${codes}`;
    }

    return rest
      ? `${prefix}${headThroughExe} ${rest} ${REMOTE_DEBUG_FLAG}`
      : `${prefix}${headThroughExe} ${REMOTE_DEBUG_FLAG}`;
  });

  return {
    matched,
    changed,
    configured,
    text: changed ? nextLines.join(eol) : rawText,
  };
}

/**
 * Configures user-space Linux `.desktop` launchers for Antigravity Desktop.
 * If only a system `.desktop` entry exists under `/usr/share/applications`, creates a user override
 * in `~/.local/share/applications/` without requiring root privileges.
 */
export function ensureLinuxLaunchersConfigured({
  env = process.env,
  homeDir = homedir(),
  fsOps = null,
} = {}) {
  const ops = {
    existsSync: fsOps?.existsSync || existsSync,
    readdirSync: fsOps?.readdirSync || readdirSync,
    readFileSync: fsOps?.readFileSync || readFileSync,
    writeFileSync: fsOps?.writeFileSync || writeFileSync,
    mkdirSync: fsOps?.mkdirSync || mkdirSync,
    renameSync: fsOps?.renameSync || renameSync,
  };

  const xdgData = String(env?.XDG_DATA_HOME || join(homeDir, '.local', 'share')).trim();
  const userAppsDir = join(xdgData, 'applications');
  const systemAppsDirs = ['/usr/share/applications', '/usr/local/share/applications'];

  const updatedPaths = [];
  const configuredPaths = [];

  const scanDir = (dirPath, onlyAntigravityNames) => {
    const found = [];
    if (!ops.existsSync(dirPath)) return found;
    try {
      for (const name of ops.readdirSync(dirPath) || []) {
        const clean = String(name || '');
        if (!clean.toLowerCase().endsWith('.desktop')) continue;
        if (onlyAntigravityNames && !clean.toLowerCase().includes('antigravity')) continue;
        found.push(join(dirPath, clean));
      }
    } catch {}
    return found;
  };

  const userFiles = scanDir(userAppsDir, true);
  const handledNames = new Set();

  for (const filePath of userFiles) {
    try {
      const raw = ops.readFileSync(filePath, 'utf8');
      const res = patchLinuxDesktopEntryText(raw);
      if (!res.matched) continue;
      handledNames.add(basename(filePath).toLowerCase());
      if (res.configured) configuredPaths.push(filePath);
      if (res.changed) {
        const tmp = `${filePath}.agy-reveal.tmp`;
        ops.writeFileSync(tmp, res.text, 'utf8');
        ops.renameSync(tmp, filePath);
        updatedPaths.push(filePath);
      }
    } catch {}
  }

  // Copy & patch system .desktop overrides into user space if not already present
  for (const sysDir of systemAppsDirs) {
    for (const sysPath of scanDir(sysDir, true)) {
      const leaf = basename(sysPath);
      if (handledNames.has(leaf.toLowerCase())) continue;
      try {
        const raw = ops.readFileSync(sysPath, 'utf8');
        const res = patchLinuxDesktopEntryText(raw);
        if (!res.matched) continue;
        handledNames.add(leaf.toLowerCase());
        const target = join(userAppsDir, leaf);
        ops.mkdirSync(userAppsDir, { recursive: true });
        const tmp = `${target}.agy-reveal.tmp`;
        ops.writeFileSync(tmp, res.text, 'utf8');
        ops.renameSync(tmp, target);
        configuredPaths.push(target);
        updatedPaths.push(target);
      } catch {}
    }
  }

  return {
    checked: true,
    updated: updatedPaths.length > 0,
    configured: configuredPaths.length > 0,
    updatedPaths,
    configuredPaths,
  };
}
