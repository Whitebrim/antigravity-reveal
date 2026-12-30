import { homedir } from 'node:os';
import { ensureIdeArgvConfigured } from './ide-argv.mjs';
import { ensureLinuxLaunchersConfigured } from './linux.mjs';
import { inspectMacOsLauncher } from './macos.mjs';
import { ensureWindowsLaunchersConfigured } from './windows.mjs';

/**
 * Detects headless SSH/WSL remote environments where desktop GUI launchers live on the client.
 */
export function isRemoteHostEnv(env = process.env) {
  return Boolean(
    env?.SSH_CONNECTION ||
      env?.SSH_CLIENT ||
      env?.WSL_DISTRO_NAME ||
      env?.WSL_INTEROP
  );
}

/**
 * Standalone, idempotent cross-platform launcher provisioner.
 * Guarantees `--remote-debugging-port=0` on Windows, Linux, and Antigravity IDE (`argv.json`)
 * without conflicting with `usage-monitor` or touching signed macOS `.app` bundles.
 */
export async function ensureLaunchersConfigured({
  env = process.env,
  platform = process.platform,
  homeDir = homedir(),
  fsOps = null,
  execFileFn = undefined,
} = {}) {
  if (String(env?.AGY_REVEAL_NO_AUTO_LAUNCH_CONFIG || '').trim() === '1') {
    return { skipped: true, reason: 'disabled_by_env' };
  }
  if (isRemoteHostEnv(env)) {
    return { skipped: true, reason: 'remote_host' };
  }

  const ide = ensureIdeArgvConfigured({ env, homeDir, fsOps });
  let desktop;

  if (platform === 'win32') {
    desktop = await ensureWindowsLaunchersConfigured({ env, homeDir, fsOps, execFileFn });
  } else if (platform === 'linux') {
    desktop = ensureLinuxLaunchersConfigured({ env, homeDir, fsOps });
  } else if (platform === 'darwin') {
    desktop = inspectMacOsLauncher({ homeDir, fsOps });
  } else {
    desktop = { checked: false, updated: false, configured: false, reason: 'unsupported_platform' };
  }

  return { skipped: false, desktop, ide };
}
