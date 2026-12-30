import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

/**
 * macOS `.app` bundles are Apple code-signed and Gatekeeper-protected; we NEVER mutate
 * files inside `/Applications/Antigravity.app`. Instead, detect presence and return
 * safe user-space launch guidance (`open -a "Antigravity" --args --remote-debugging-port=0`).
 */
export function inspectMacOsLauncher({ homeDir = homedir(), fsOps = null } = {}) {
  const exists = fsOps?.existsSync || existsSync;
  const candidates = [
    '/Applications/Antigravity.app',
    join(homeDir, 'Applications', 'Antigravity.app'),
  ];
  const appPath = candidates.find((p) => exists(p)) || '';
  return {
    checked: true,
    updated: false,
    configured: false,
    appPath,
    launchCommand: 'open -a "Antigravity" --args --remote-debugging-port=0',
    reason: 'macos_app_bundle_signed',
  };
}
