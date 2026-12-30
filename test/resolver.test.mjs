import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { resolveChatFolders } from '../src/folders/resolver.mjs';

const CHAT_ID = 'd9c49f1e-8e6e-4fc4-9d6b-04bb1df9cf69';

test('resolveChatFolders returns grouped existing folders, hides empty scratch/uploaded, and excludes global folders', async () => {
  const root = mkdtempSync(join(tmpdir(), 'agy-reveal-test-'));
  try {
    const geminiDir = join(root, '.gemini');
    const agyDir = join(geminiDir, 'antigravity');
    const brainDir = join(agyDir, 'brain', CHAT_ID);
    const workspaceDir = join(root, 'my-project');

    mkdirSync(workspaceDir, { recursive: true });
    mkdirSync(join(brainDir, 'scratch'), { recursive: true }); // intentionally empty -> hidden
    mkdirSync(join(brainDir, '.user_uploaded'), { recursive: true }); // intentionally empty -> hidden
    mkdirSync(join(brainDir, '.system_generated', 'logs'), { recursive: true });
    mkdirSync(join(brainDir, '.system_generated', 'steps'), { recursive: true }); // empty -> hidden
    mkdirSync(join(agyDir, 'conversations'), { recursive: true });
    mkdirSync(join(geminiDir, 'config', 'plugins'), { recursive: true }); // global -> MUST NOT appear

    writeFileSync(join(brainDir, '.system_generated', 'logs', 'transcript.jsonl'), '{}\n');
    writeFileSync(join(agyDir, 'conversations', `${CHAT_ID}.db`), 'sqlite');

    // Create conversation_summaries.db if node:sqlite is available
    let sqliteMod = null;
    try {
      sqliteMod = await import('node:sqlite');
      const db = new sqliteMod.DatabaseSync(join(agyDir, 'conversation_summaries.db'));
      db.exec(
        'CREATE TABLE conversation_summaries (conversation_id TEXT PRIMARY KEY, workspace_uris TEXT, app_data_dir TEXT)'
      );
      db.prepare(
        'INSERT INTO conversation_summaries (conversation_id, workspace_uris, app_data_dir) VALUES (?, ?, ?)'
      ).run(CHAT_ID, JSON.stringify([pathToFileURL(workspaceDir).toString()]), 'antigravity');
      db.close();
    } catch {
      sqliteMod = null;
    }

    const res = await resolveChatFolders(CHAT_ID, {
      locale: 'ru',
      env: { ANTIGRAVITY_GEMINI_DIR: geminiDir },
      activeWorkspaceHint: sqliteMod ? '' : pathToFileURL(workspaceDir).toString(),
    });

    const ids = res.items.map((x) => x.id);
    assert.ok(ids.includes('agy-reveal-ws-0'), 'Workspace should be present');
    assert.ok(ids.includes('agy-reveal-artifacts'), 'Artifacts should be present');
    assert.ok(!ids.includes('agy-reveal-scratch'), 'Empty scratch must be hidden');
    assert.ok(!ids.includes('agy-reveal-uploaded'), 'Empty .user_uploaded must be hidden');
    assert.ok(ids.includes('agy-reveal-logs'), 'Non-empty logs should be present');
    assert.ok(!ids.includes('agy-reveal-steps'), 'Empty steps must be hidden');
    assert.ok(ids.includes('agy-reveal-db'), 'Conversation .db should be present');

    const dbItem = res.items.find((x) => x.id === 'agy-reveal-db');
    assert.equal(dbItem.mode, 'reveal');
    const wsItem = res.items.find((x) => x.id === 'agy-reveal-ws-0');
    assert.equal(wsItem.label, 'Папка проекта (my-project)');
    assert.equal(wsItem.mode, 'open');

    // No global config/plugins folder should appear
    assert.ok(!res.allowedPaths.some((p) => p.includes('plugins')));

    // Now populate scratch & .user_uploaded -> both should appear!
    writeFileSync(join(brainDir, 'scratch', 'temp.py'), 'print(1)\n');
    writeFileSync(join(brainDir, '.user_uploaded', 'shot.png'), 'png');

    const res2 = await resolveChatFolders(CHAT_ID, {
      locale: 'en',
      env: { ANTIGRAVITY_GEMINI_DIR: geminiDir },
      sqliteMod: null, // also exercise non-sqlite fallback
    });
    const ids2 = res2.items.map((x) => x.id);
    assert.ok(ids2.includes('agy-reveal-scratch'), 'Non-empty scratch should appear');
    assert.ok(ids2.includes('agy-reveal-uploaded'), 'Non-empty .user_uploaded should appear');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('resolveChatFolders returns disabled placeholder when chat has no local directories', async () => {
  const root = mkdtempSync(join(tmpdir(), 'agy-reveal-empty-'));
  try {
    const res = await resolveChatFolders(CHAT_ID, {
      locale: 'ru',
      env: { ANTIGRAVITY_GEMINI_DIR: join(root, '.gemini') },
      sqliteMod: null,
    });
    assert.equal(res.items.length, 1);
    assert.equal(res.items[0].disabled, true);
    assert.equal(res.items[0].label, 'Локальные папки пока не созданы');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
