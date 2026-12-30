import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join, posix as pathPosix, win32 as pathWin32 } from 'node:path';
import { loadAllLocales, translate } from '../i18n/index.mjs';
import { normalizeFileTarget } from './os-open.mjs';

export const CASCADE_UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const APP_DATA_DIR_CANDIDATES = ['antigravity', 'antigravity-ide', 'antigravity-cli'];

let sqliteModulePromise = null;

async function tryLoadNodeSqlite() {
  if (!sqliteModulePromise) {
    sqliteModulePromise = import('node:sqlite').catch(() => null);
  }
  return sqliteModulePromise;
}

/**
 * Resolves the `~/.gemini` base directory.
 * @param {{ env?: Record<string, string|undefined>, homeDir?: string }} [options]
 * @returns {string}
 */
export function resolveGeminiBaseDir({ env = process.env, homeDir = homedir() } = {}) {
  const explicit = String(env?.ANTIGRAVITY_GEMINI_DIR || '').trim();
  if (explicit) return explicit;
  return join(homeDir, '.gemini');
}

function isNonEmptyDirectory(dirPath, fsOps) {
  try {
    if (!fsOps.existsSync(dirPath)) return false;
    const st = fsOps.statSync(dirPath);
    if (!st?.isDirectory?.()) return false;
    const entries = fsOps.readdirSync(dirPath);
    return Array.isArray(entries) && entries.length > 0;
  } catch {
    return false;
  }
}

function isExistingDirectory(dirPath, fsOps) {
  try {
    if (!fsOps.existsSync(dirPath)) return false;
    return Boolean(fsOps.statSync(dirPath)?.isDirectory?.());
  } catch {
    return false;
  }
}

function isExistingFile(filePath, fsOps) {
  try {
    if (!fsOps.existsSync(filePath)) return false;
    return Boolean(fsOps.statSync(filePath)?.isFile?.());
  } catch {
    return false;
  }
}

/**
 * Queries `conversation_summaries.db` (read-only) for workspace URIs and `app_data_dir`.
 * Falls back cleanly if `node:sqlite` is unavailable or DB is absent/locked.
 *
 * @param {string} cascadeId
 * @param {string} geminiBase
 * @param {{ fsOps: object, sqliteMod?: object|null }} opts
 * @returns {{ workspaceUris: string[], appDataDir: string }}
 */
function lookupConversationMetadataFromDb(cascadeId, geminiBase, { fsOps, sqliteMod }) {
  const empty = { workspaceUris: [], appDataDir: '' };
  if (!sqliteMod?.DatabaseSync) return empty;

  for (const appDirName of APP_DATA_DIR_CANDIDATES) {
    const dbPath = join(geminiBase, appDirName, 'conversation_summaries.db');
    if (!isExistingFile(dbPath, fsOps)) continue;
    let db = null;
    try {
      db = new sqliteMod.DatabaseSync(dbPath, { readOnly: true });
      try {
        db.exec('PRAGMA busy_timeout = 200;');
      } catch {}
      const row = db
        .prepare(
          'SELECT workspace_uris, app_data_dir FROM conversation_summaries WHERE conversation_id = ? LIMIT 1'
        )
        .get(cascadeId);
      if (row) {
        let workspaceUris = [];
        if (typeof row.workspace_uris === 'string' && row.workspace_uris.trim()) {
          try {
            const parsed = JSON.parse(row.workspace_uris);
            if (Array.isArray(parsed)) {
              workspaceUris = parsed.filter((u) => typeof u === 'string' && u.trim());
            }
          } catch {}
        }
        const resolvedAppDir =
          typeof row.app_data_dir === 'string' && row.app_data_dir.trim()
            ? row.app_data_dir.trim()
            : appDirName;
        return { workspaceUris, appDataDir: resolvedAppDir };
      }
    } catch {
      // Ignore busy/corrupt/locked DB and try next candidate
    } finally {
      try {
        db?.close?.();
      } catch {}
    }
  }
  return empty;
}

/**
 * Fallback workspace URI discovery from `annotations/<id>.pbtxt` when SQLite is unavailable.
 */
function lookupWorkspaceUrisFromAnnotation(cascadeId, appRoot, fsOps) {
  const pbtxtPath = join(appRoot, 'annotations', `${cascadeId}.pbtxt`);
  if (!isExistingFile(pbtxtPath, fsOps)) return [];
  try {
    const raw = fsOps.readFileSync(pbtxtPath, 'utf8');
    const matches = raw.match(/file:\/\/\/[^\s"'<>]+/gi) || [];
    const unique = [];
    const seen = new Set();
    for (const m of matches) {
      if (!seen.has(m)) {
        seen.add(m);
        unique.push(m);
      }
    }
    return unique;
  } catch {
    return [];
  }
}

/**
 * Finds which `~/.gemini/<app_data_dir>` holds files for a given `cascadeId`.
 */
function detectAppDataDirForChat(cascadeId, geminiBase, preferredAppDir, fsOps) {
  const order = [];
  if (preferredAppDir && !preferredAppDir.includes('/') && !preferredAppDir.includes('\\')) {
    order.push(preferredAppDir);
  }
  for (const name of APP_DATA_DIR_CANDIDATES) {
    if (!order.includes(name)) order.push(name);
  }

  for (const dirName of order) {
    const root = join(geminiBase, dirName);
    if (
      isExistingDirectory(join(root, 'brain', cascadeId), fsOps) ||
      isExistingFile(join(root, 'conversations', `${cascadeId}.db`), fsOps) ||
      isExistingFile(join(root, 'conversations', `${cascadeId}.pb`), fsOps)
    ) {
      return dirName;
    }
  }
  return order[0] || 'antigravity';
}

function getFolderDisplayName(fsPath, platform) {
  const p = platform === 'win32' ? pathWin32 : pathPosix;
  const leaf = p.basename(fsPath) || basename(fsPath);
  return leaf || fsPath;
}

/**
 * Resolves the structured, localized list of existing chat-specific folders/files for the
 * sidebar "Open" submenu. Empty optional folders (`scratch`, `.user_uploaded`, diagnostics)
 * are hidden automatically, and no global Antigravity folders are included.
 *
 * @param {string} cascadeId
 * @param {{
 *   locale?: string,
 *   platform?: string,
 *   env?: Record<string, string|undefined>,
 *   homeDir?: string,
 *   activeWorkspaceHint?: string,
 *   locales?: Record<string, Record<string, string>>,
 *   fsOps?: { existsSync?: typeof existsSync, statSync?: typeof statSync, readdirSync?: typeof readdirSync, readFileSync?: typeof readFileSync },
 *   sqliteMod?: object|null|undefined,
 * }} [options]
 * @returns {Promise<{ cascadeId: string, items: Array<object>, allowedPaths: string[] }>}
 */
export async function resolveChatFolders(cascadeId, options = {}) {
  const cleanId = String(cascadeId || '').trim();
  if (!CASCADE_UUID_RE.test(cleanId)) {
    return { cascadeId: '', items: [], allowedPaths: [] };
  }

  const {
    locale = 'en',
    platform = process.platform,
    env = process.env,
    homeDir = homedir(),
    activeWorkspaceHint = '',
    locales = loadAllLocales(),
  } = options;

  const fsOps = {
    existsSync: options.fsOps?.existsSync || existsSync,
    statSync: options.fsOps?.statSync || statSync,
    readdirSync: options.fsOps?.readdirSync || readdirSync,
    readFileSync: options.fsOps?.readFileSync || readFileSync,
  };

  const t = (key, params) => translate(locale, key, params, locales);
  const geminiBase = resolveGeminiBaseDir({ env, homeDir });
  const sqliteMod =
    options.sqliteMod !== undefined ? options.sqliteMod : await tryLoadNodeSqlite();

  const dbMeta = lookupConversationMetadataFromDb(cleanId, geminiBase, { fsOps, sqliteMod });
  const appDataDir = detectAppDataDirForChat(cleanId, geminiBase, dbMeta.appDataDir, fsOps);
  const appRoot = join(geminiBase, appDataDir);
  const brainDir = join(appRoot, 'brain', cleanId);

  // Collect deduplicated workspace directories
  const rawWorkspaces = [...dbMeta.workspaceUris];
  if (rawWorkspaces.length === 0) {
    rawWorkspaces.push(...lookupWorkspaceUrisFromAnnotation(cleanId, appRoot, fsOps));
  }
  if (activeWorkspaceHint) {
    rawWorkspaces.push(activeWorkspaceHint);
  }

  const workspaceItems = [];
  const seenWorkspaces = new Set();
  for (const rawWs of rawWorkspaces) {
    const wsPath = normalizeFileTarget(rawWs, { platform, stripTrailing: true });
    if (!wsPath) continue;
    const dedupKey = platform === 'win32' ? wsPath.toLowerCase() : wsPath;
    if (seenWorkspaces.has(dedupKey)) continue;
    if (!isExistingDirectory(wsPath, fsOps)) continue;
    seenWorkspaces.add(dedupKey);
    const name = getFolderDisplayName(wsPath, platform);
    workspaceItems.push({
      id: `agy-reveal-ws-${workspaceItems.length}`,
      label: name ? t('chat.projectFolder', { name }) : t('chat.projectFolderSimple'),
      path: wsPath,
      mode: 'open',
    });
  }

  // Group 2: Primary chat folders (artifacts shown if dir exists; scratch & uploaded shown only if non-empty)
  const primaryItems = [];
  if (isExistingDirectory(brainDir, fsOps)) {
    primaryItems.push({
      id: 'agy-reveal-artifacts',
      label: t('chat.artifacts'),
      path: brainDir,
      mode: 'open',
    });
  }

  const scratchDir = join(brainDir, 'scratch');
  if (isNonEmptyDirectory(scratchDir, fsOps)) {
    primaryItems.push({
      id: 'agy-reveal-scratch',
      label: t('chat.scratch'),
      path: scratchDir,
      mode: 'open',
    });
  }

  const uploadedDir = join(brainDir, '.user_uploaded');
  if (isNonEmptyDirectory(uploadedDir, fsOps)) {
    primaryItems.push({
      id: 'agy-reveal-uploaded',
      label: t('chat.uploaded'),
      path: uploadedDir,
      mode: 'open',
    });
  }

  // Group 3: Diagnostics, logs, tool outputs, media & conversation DB
  const diagItems = [];
  const optionalDiagDirs = [
    ['agy-reveal-logs', 'chat.logs', join(brainDir, '.system_generated', 'logs')],
    ['agy-reveal-steps', 'chat.steps', join(brainDir, '.system_generated', 'steps')],
    ['agy-reveal-tasks', 'chat.tasks', join(brainDir, '.system_generated', 'tasks')],
    ['agy-reveal-subagents', 'chat.subagents', join(brainDir, '.system_generated', 'subagents')],
    ['agy-reveal-browser-sandbox', 'chat.browserSandbox', join(brainDir, 'browser_sandbox')],
    ['agy-reveal-temp-media', 'chat.tempMedia', join(brainDir, '.tempmediaStorage')],
  ];
  for (const [id, key, dirPath] of optionalDiagDirs) {
    if (isNonEmptyDirectory(dirPath, fsOps)) {
      diagItems.push({
        id,
        label: t(key),
        path: dirPath,
        mode: 'open',
      });
    }
  }

  const convDbPath = join(appRoot, 'conversations', `${cleanId}.db`);
  if (isExistingFile(convDbPath, fsOps)) {
    diagItems.push({
      id: 'agy-reveal-db',
      label: t('chat.database'),
      path: convDbPath,
      mode: 'reveal',
    });
  }

  const groups = [workspaceItems, primaryItems, diagItems].filter((g) => g.length > 0);
  const items = [];
  const allowedPaths = [];

  groups.forEach((group, idx) => {
    if (idx > 0) {
      items.push({ id: `agy-reveal-sep-${idx}`, type: 'separator' });
    }
    for (const item of group) {
      items.push(item);
      if (item.path) allowedPaths.push(item.path);
    }
  });

  if (items.length === 0) {
    items.push({
      id: 'agy-reveal-empty',
      label: t('chat.noFolders'),
      disabled: true,
    });
  }

  return { cascadeId: cleanId, items, allowedPaths };
}
