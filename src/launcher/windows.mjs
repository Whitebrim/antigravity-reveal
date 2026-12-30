import { execFile } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { win32 as pathWin32 } from 'node:path';

export const REMOTE_DEBUG_FLAG = '--remote-debugging-port=0';
const REMOTE_DEBUG_ANY_RE = /(?:^|\s)--remote-debugging-port(?:=\d+|\s+\d+)?(?=\s|$)/i;

/**
 * Pure binary `.lnk` buffer scanner (zero subprocess overhead, <0.1ms per shortcut).
 * Matches `Antigravity.exe` while strictly excluding `Antigravity IDE.exe`.
 *
 * @param {Buffer} buf
 * @returns {{ matched: boolean, hasDebugPort: boolean }}
 */
export function inspectWindowsLnkBuffer(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 32 || buf.length > 131072) {
    return { matched: false, hasDebugPort: false };
  }
  const ascii = buf.toString('latin1').toLowerCase();
  const utf16 = buf.toString('utf16le').toLowerCase();

  const isIde =
    ascii.includes('antigravity ide.exe') || utf16.includes('antigravity ide.exe');
  if (isIde) return { matched: false, hasDebugPort: false };

  const isDesktop =
    ascii.includes('\\antigravity.exe') ||
    utf16.includes('\\antigravity.exe') ||
    ascii.includes('/antigravity.exe') ||
    utf16.includes('/antigravity.exe');
  if (!isDesktop) return { matched: false, hasDebugPort: false };

  const hasDebugPort =
    ascii.includes('--remote-debugging-port') || utf16.includes('--remote-debugging-port');
  return { matched: true, hasDebugPort };
}

/**
 * Idempotently patches a Windows `HKCU\...\Run` command line for `Antigravity.exe`.
 * @param {unknown} rawValue
 * @returns {{ matched: boolean, changed: boolean, configured: boolean, value: string }}
 */
export function patchWindowsRunCommand(rawValue) {
  const raw = String(rawValue ?? '').trim();
  if (!raw) return { matched: false, changed: false, configured: false, value: raw };
  const m = raw.match(/^\s*(?:"([^"]+)"|([^\s"]+))([\s\S]*)$/);
  if (!m) return { matched: false, changed: false, configured: false, value: raw };
  const exePath = String(m[1] || m[2] || '').trim();
  const leaf = (exePath.split(/[\\/]/).pop() || '').toLowerCase();
  if (leaf !== 'antigravity.exe') {
    return { matched: false, changed: false, configured: false, value: raw };
  }
  const rest = String(m[3] || '').trim();
  if (REMOTE_DEBUG_ANY_RE.test(rest)) {
    return { matched: true, changed: false, configured: true, value: raw };
  }
  const quotedExe = m[1] || /\s/.test(exePath) ? `"${exePath}"` : exePath;
  const next = rest ? `${quotedExe} ${REMOTE_DEBUG_FLAG} ${rest}` : `${quotedExe} ${REMOTE_DEBUG_FLAG}`;
  return { matched: true, changed: true, configured: true, value: next };
}

/**
 * Scans top-level user Windows shortcut directories for `Antigravity.exe` `.lnk` files.
 */
export function probeWindowsShortcutsFast({
  env = process.env,
  homeDir = homedir(),
  fsOps = null,
} = {}) {
  const ops = {
    existsSync: fsOps?.existsSync || existsSync,
    readdirSync: fsOps?.readdirSync || readdirSync,
    statSync: fsOps?.statSync || statSync,
    readFileSync: fsOps?.readFileSync || readFileSync,
  };

  const userProfile = String(env?.USERPROFILE || homeDir || '').trim();
  const appData = String(
    env?.APPDATA || (userProfile ? pathWin32.join(userProfile, 'AppData', 'Roaming') : '')
  ).trim();

  const flatDirs = [];
  if (userProfile) flatDirs.push(pathWin32.join(userProfile, 'Desktop'));
  for (const od of [env?.OneDrive, env?.OneDriveConsumer, env?.OneDriveCommercial]) {
    const clean = String(od || '').trim();
    if (clean) flatDirs.push(pathWin32.join(clean, 'Desktop'));
  }
  if (appData) {
    flatDirs.push(
      pathWin32.join(appData, 'Microsoft', 'Internet Explorer', 'Quick Launch', 'User Pinned', 'TaskBar'),
      pathWin32.join(appData, 'Microsoft', 'Windows', 'Start Menu', 'Programs')
    );
  }

  const matchedPaths = [];
  const missingFlagPaths = [];
  const seen = new Set();

  const inspectFile = (fullPath) => {
    const key = fullPath.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    try {
      const st = ops.statSync(fullPath);
      if (!st?.isFile?.() || st.size > 131072) return;
      const info = inspectWindowsLnkBuffer(ops.readFileSync(fullPath));
      if (!info.matched) return;
      matchedPaths.push(fullPath);
      if (!info.hasDebugPort) missingFlagPaths.push(fullPath);
    } catch {}
  };

  for (const dir of flatDirs) {
    if (!ops.existsSync(dir)) continue;
    try {
      for (const entry of ops.readdirSync(dir) || []) {
        const name = String(entry || '');
        const full = pathWin32.join(dir, name);
        if (name.toLowerCase().endsWith('.lnk')) {
          inspectFile(full);
        } else if (
          dir.toLowerCase().endsWith('\\programs') &&
          (/antigravity/i.test(name) || /^google\b/i.test(name))
        ) {
          try {
            if (ops.statSync(full)?.isDirectory?.()) {
              for (const sub of ops.readdirSync(full) || []) {
                if (String(sub).toLowerCase().endsWith('.lnk')) {
                  inspectFile(pathWin32.join(full, String(sub)));
                }
              }
            }
          } catch {}
        }
      }
    } catch {}
  }

  return {
    matchedPaths,
    missingFlagPaths,
    allConfigured: matchedPaths.length > 0 && missingFlagPaths.length === 0,
  };
}

function runPowerShellProvision(pathsToPatch, execFileFn = execFile) {
  const pathsJson = JSON.stringify(pathsToPatch);
  const psScript = `
$ErrorActionPreference = 'SilentlyContinue'
$paths = @(${pathsToPatch.map((p) => `'${p.replace(/'/g, "''")}'`).join(', ')})
$shell = New-Object -ComObject WScript.Shell
$updated = @()
foreach ($p in $paths) {
  if (-not (Test-Path -LiteralPath $p)) { continue }
  try {
    $sc = $shell.CreateShortcut($p)
    $target = [string]$sc.TargetPath
    if ($target -notmatch '(?i)\\\\Antigravity\\.exe$') { continue }
    $args = [string]$sc.Arguments
    if ($args -match '(?i)(?:^|\\s)--remote-debugging-port(?:=\\d+|\\s+\\d+)?(?:\\s|$)') { continue }
    $sc.Arguments = if ([string]::IsNullOrWhiteSpace($args)) { '--remote-debugging-port=0' } else { "--remote-debugging-port=0 $args" }
    $sc.Save()
    $updated += $p
  } catch {}
}
$runKey = 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run'
if (Test-Path $runKey) {
  $props = Get-ItemProperty -Path $runKey
  foreach ($prop in $props.PSObject.Properties) {
    if ($prop.Name -like 'PS*') { continue }
    $val = [string]$prop.Value
    if ($val -match '(?i)\\\\Antigravity\\.exe(?:"|\\s|$)' -and $val -notmatch '(?i)--remote-debugging-port') {
      if ($val -match '^\\s*"([^"]+)"(.*)$') {
        $next = '"' + $Matches[1] + '" --remote-debugging-port=0' + $Matches[2]
        Set-ItemProperty -Path $runKey -Name $prop.Name -Value $next
        $updated += "HKCU:Run\\$($prop.Name)"
      }
    }
  }
}
ConvertTo-Json -InputObject @($updated) -Compress
`;
  const encoded = Buffer.from(psScript, 'utf16le').toString('base64');
  return new Promise((resolve) => {
    execFileFn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
      { timeout: 10_000, windowsHide: true },
      (err, stdout) => {
        if (err) {
          resolve({ ok: false, updated: [], error: err.message });
          return;
        }
        try {
          const parsed = JSON.parse(String(stdout || '[]').trim() || '[]');
          resolve({ ok: true, updated: Array.isArray(parsed) ? parsed : [parsed].filter(Boolean) });
        } catch {
          resolve({ ok: true, updated: [] });
        }
      }
    );
  });
}

/**
 * Ensures Windows shortcuts (and `HKCU\...\Run` if applicable) pass `--remote-debugging-port=0`.
 * Does ZERO subprocess calls when all shortcuts are already configured (e.g. by user or usage-monitor).
 */
export async function ensureWindowsLaunchersConfigured({
  env = process.env,
  homeDir = homedir(),
  fsOps = null,
  execFileFn = execFile,
} = {}) {
  const probe = probeWindowsShortcutsFast({ env, homeDir, fsOps });
  if (probe.allConfigured) {
    return {
      checked: true,
      updated: false,
      configured: true,
      matchedPaths: probe.matchedPaths,
      updatedPaths: [],
      reason: 'already_configured',
    };
  }
  if (probe.missingFlagPaths.length === 0) {
    return {
      checked: true,
      updated: false,
      configured: false,
      matchedPaths: [],
      updatedPaths: [],
      reason: 'no_shortcuts_found',
    };
  }
  const res = await runPowerShellProvision(probe.missingFlagPaths, execFileFn);
  return {
    checked: true,
    updated: res.updated.length > 0,
    configured: res.ok && res.updated.length > 0,
    matchedPaths: probe.matchedPaths,
    updatedPaths: res.updated,
    reason: res.ok ? 'updated' : 'provision_failed',
  };
}
