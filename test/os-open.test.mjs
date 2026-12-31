import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import {
  buildOsOpenCommand,
  normalizeFileTarget,
  openPathInOs,
  toCleanFileUri,
} from '../src/folders/os-open.mjs';

test('normalizeFileTarget handles Windows file URIs, encoded drive colons, hashes, trailing slashes, and WSL', () => {
  assert.equal(
    normalizeFileTarget('file:///c%3A/Users/Brim/file.txt#L10-L20', { platform: 'win32' }),
    'C:\\Users\\Brim\\file.txt'
  );
  assert.equal(
    normalizeFileTarget('file:///C:/Dev/My%20Project/Output/', { platform: 'win32' }),
    'C:\\Dev\\My Project\\Output'
  );
  assert.equal(
    normalizeFileTarget('file:///C:/', { platform: 'win32' }),
    'C:\\'
  );
  assert.equal(
    normalizeFileTarget('file://wsl.localhost/Ubuntu/home/user/app', { platform: 'win32' }),
    '\\\\wsl.localhost\\Ubuntu\\home\\user\\app'
  );
  assert.equal(
    normalizeFileTarget('c:/Users/Brim/notes.md', { platform: 'win32' }),
    'C:\\Users\\Brim\\notes.md'
  );
});

test('normalizeFileTarget handles POSIX file URIs with spaces and Cyrillic', () => {
  assert.equal(
    normalizeFileTarget('file:///Users/brim/My%20Folder/%D1%82%D0%B5%D1%81%D1%82.md#L5', { platform: 'darwin' }),
    '/Users/brim/My Folder/тест.md'
  );
  assert.equal(
    normalizeFileTarget('file:///home/user/dir/', { platform: 'linux' }),
    '/home/user/dir'
  );
  assert.equal(normalizeFileTarget('file:///', { platform: 'linux' }), '/');
});

test('toCleanFileUri strips hashes and trailing slashes', () => {
  assert.equal(
    toCleanFileUri('file:///c%3A/Users/Brim/test.txt#L1-L5', 'win32'),
    'file:///C:/Users/Brim/test.txt'
  );
  assert.equal(
    toCleanFileUri('C:\\Users\\Brim\\My Folder\\', 'win32'),
    'file:///C:/Users/Brim/My%20Folder'
  );
});

test('buildOsOpenCommand builds safe non-shell commands for win32, darwin, and linux', () => {
  const winReveal = buildOsOpenCommand('C:\\Users\\Brim\\a, b\\doc.txt', { mode: 'reveal', platform: 'win32' });
  assert.equal(winReveal.command, 'explorer.exe');
  assert.deepEqual(winReveal.args, ['/select,"C:\\Users\\Brim\\a, b\\doc.txt"']);
  assert.equal(winReveal.options.windowsVerbatimArguments, true);
  assert.equal(winReveal.options.windowsHide, false, 'explorer.exe must NOT use windowsHide: true (creates hidden windows)');

  const winOpen = buildOsOpenCommand('C:\\Users\\Brim\\dir', { mode: 'open', platform: 'win32' });
  assert.equal(winOpen.command, 'explorer.exe');
  assert.deepEqual(winOpen.args, ['C:\\Users\\Brim\\dir']);
  assert.equal(winOpen.options.windowsHide, false, 'explorer.exe must NOT use windowsHide: true (creates hidden windows)');

  const macReveal = buildOsOpenCommand('/Users/brim/file.txt', { mode: 'reveal', platform: 'darwin' });
  assert.equal(macReveal.command, 'open');
  assert.deepEqual(macReveal.args, ['-R', '/Users/brim/file.txt']);

  const macOpen = buildOsOpenCommand('/Users/brim/dir', { mode: 'open', platform: 'darwin' });
  assert.equal(macOpen.command, 'open');
  assert.deepEqual(macOpen.args, ['/Users/brim/dir']);

  const linuxReveal = buildOsOpenCommand('/home/brim/file.txt', { mode: 'reveal', platform: 'linux' });
  assert.equal(linuxReveal.command, 'dbus-send');
  assert.equal(linuxReveal.fallback?.command, 'xdg-open');
  assert.deepEqual(linuxReveal.fallback?.args, ['/home/brim']);

  const linuxOpen = buildOsOpenCommand('/home/brim/dir', { mode: 'open', platform: 'linux' });
  assert.equal(linuxOpen.command, 'xdg-open');
  assert.deepEqual(linuxOpen.args, ['/home/brim/dir']);
});

test('openPathInOs falls back to xdg-open on Linux when dbus-send fails', async () => {
  const calls = [];
  const mockSpawn = (cmd, args) => {
    calls.push({ cmd, args });
    const child = new EventEmitter();
    child.unref = () => {};
    child.kill = () => {};
    if (cmd === 'dbus-send') {
      queueMicrotask(() => child.emit('exit', 1));
    }
    return child;
  };
  const res = await openPathInOs('/home/brim/project/file.txt', {
    mode: 'reveal',
    platform: 'linux',
    spawnFn: mockSpawn,
    existsSyncFn: () => true,
  });
  assert.equal(res.ok, true);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].cmd, 'dbus-send');
  assert.equal(calls[1].cmd, 'xdg-open');
  assert.deepEqual(calls[1].args, ['/home/brim/project']);
});
