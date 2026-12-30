import assert from 'node:assert/strict';
import test from 'node:test';
import { ensureRemoteDebuggingInArgvText } from '../src/launcher/ide-argv.mjs';
import { patchLinuxDesktopEntryText } from '../src/launcher/linux.mjs';
import { inspectWindowsLnkBuffer, patchWindowsRunCommand } from '../src/launcher/windows.mjs';

test('ensureRemoteDebuggingInArgvText preserves JSONC comments and is idempotent', () => {
  const original = [
    '{',
    '\t// User comment',
    '\t"enable-crash-reporter": true',
    '}',
    '',
  ].join('\n');

  const first = ensureRemoteDebuggingInArgvText(original);
  assert.equal(first.valid, true);
  assert.equal(first.changed, true);
  assert.ok(first.text.includes('// User comment'));
  assert.ok(first.text.includes('"remote-debugging-port": "0"'));

  // Idempotent on second run
  const second = ensureRemoteDebuggingInArgvText(first.text);
  assert.equal(second.valid, true);
  assert.equal(second.changed, false);
  assert.equal(second.configured, true);

  // Respects custom port already set by user or usage-monitor
  const custom = '{\n  "remote-debugging-port": "9222"\n}\n';
  const third = ensureRemoteDebuggingInArgvText(custom);
  assert.equal(third.changed, false);
  assert.equal(third.configured, true);
  assert.equal(third.text, custom);
});

test('patchLinuxDesktopEntryText inserts flag before %U and -- while ignoring Antigravity IDE', () => {
  const desktop = `[Desktop Entry]\nName=Antigravity\nExec=/opt/Antigravity/antigravity %U\n`;
  const patched = patchLinuxDesktopEntryText(desktop);
  assert.equal(patched.matched, true);
  assert.equal(patched.changed, true);
  assert.ok(patched.text.includes('Exec=/opt/Antigravity/antigravity --remote-debugging-port=0 %U'));

  // Idempotent
  const again = patchLinuxDesktopEntryText(patched.text);
  assert.equal(again.changed, false);
  assert.equal(again.configured, true);

  // Handles env prefix + AppImage + --
  const appImg = `[Desktop Entry]\nExec=env WAYLAND=1 /home/u/Antigravity-2.43.AppImage -- --foo\n`;
  const p2 = patchLinuxDesktopEntryText(appImg);
  assert.equal(p2.changed, true);
  assert.ok(p2.text.includes('Antigravity-2.43.AppImage --remote-debugging-port=0 -- --foo'));

  // Excludes antigravity-ide
  const ide = `[Desktop Entry]\nExec=/usr/bin/antigravity-ide %F\n`;
  const p3 = patchLinuxDesktopEntryText(ide);
  assert.equal(p3.matched, false);
  assert.equal(p3.changed, false);
});

test('inspectWindowsLnkBuffer identifies Antigravity.exe shortcuts and excludes IDE', () => {
  const deskWithout = Buffer.concat([
    Buffer.alloc(32),
    Buffer.from('C:\\Users\\Brim\\AppData\\Local\\Programs\\antigravity\\Antigravity.exe', 'utf16le'),
  ]);
  assert.deepEqual(inspectWindowsLnkBuffer(deskWithout), { matched: true, hasDebugPort: false });

  const deskWith = Buffer.concat([
    deskWithout,
    Buffer.from('--remote-debugging-port=0', 'utf16le'),
  ]);
  assert.deepEqual(inspectWindowsLnkBuffer(deskWith), { matched: true, hasDebugPort: true });

  const ide = Buffer.concat([
    Buffer.alloc(32),
    Buffer.from('C:\\Users\\Brim\\AppData\\Local\\Programs\\Antigravity IDE\\Antigravity IDE.exe', 'utf16le'),
  ]);
  assert.deepEqual(inspectWindowsLnkBuffer(ide), { matched: false, hasDebugPort: false });
});

test('patchWindowsRunCommand patches Antigravity.exe idempotently', () => {
  const r1 = patchWindowsRunCommand('"C:\\Users\\Brim\\AppData\\Local\\Programs\\antigravity\\Antigravity.exe" --hidden');
  assert.equal(r1.matched, true);
  assert.equal(r1.changed, true);
  assert.equal(
    r1.value,
    '"C:\\Users\\Brim\\AppData\\Local\\Programs\\antigravity\\Antigravity.exe" --remote-debugging-port=0 --hidden'
  );

  const r2 = patchWindowsRunCommand(r1.value);
  assert.equal(r2.changed, false);
  assert.equal(r2.configured, true);

  const ideRun = patchWindowsRunCommand('"C:\\Programs\\Antigravity IDE\\Antigravity IDE.exe"');
  assert.equal(ideRun.matched, false);
});
