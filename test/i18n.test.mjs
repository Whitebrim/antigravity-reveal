import assert from 'node:assert/strict';
import test from 'node:test';
import { getRevealLabel, loadAllLocales, resolveLocaleCode, translate } from '../src/i18n/index.mjs';

test('all locale bundles exist and contain every key from en.json', () => {
  const locales = loadAllLocales();
  const expectedLocales = ['en', 'ru', 'uk', 'zh-CN', 'zh-TW', 'ja', 'ko', 'de', 'fr', 'es', 'pt-BR', 'it'];
  for (const code of expectedLocales) {
    assert.ok(locales[code], `Missing locale bundle: ${code}`);
  }
  const enKeys = Object.keys(locales.en).sort();
  assert.ok(enKeys.length >= 15);
  for (const [code, bundle] of Object.entries(locales)) {
    const keys = Object.keys(bundle).sort();
    assert.deepEqual(keys, enKeys, `Locale ${code} keys mismatch`);
    for (const k of keys) {
      assert.equal(typeof bundle[k], 'string');
      assert.ok(bundle[k].trim().length > 0, `Empty translation for ${code}.${k}`);
    }
  }
});

test('resolveLocaleCode maps BCP-47 variants and scripts accurately', () => {
  assert.equal(resolveLocaleCode('ru-RU'), 'ru');
  assert.equal(resolveLocaleCode('ru'), 'ru');
  assert.equal(resolveLocaleCode('uk_UA'), 'uk');
  assert.equal(resolveLocaleCode('zh-Hans-CN'), 'zh-CN');
  assert.equal(resolveLocaleCode('zh-SG'), 'zh-CN');
  assert.equal(resolveLocaleCode('zh-Hant-TW'), 'zh-TW');
  assert.equal(resolveLocaleCode('zh-HK'), 'zh-TW');
  assert.equal(resolveLocaleCode('pt'), 'pt-BR');
  assert.equal(resolveLocaleCode('pt-PT'), 'pt-BR');
  assert.equal(resolveLocaleCode('de-AT'), 'de');
  assert.equal(resolveLocaleCode('ja-JP'), 'ja');
  assert.equal(resolveLocaleCode('ko-KR'), 'ko');
  assert.equal(resolveLocaleCode('fr-CA'), 'fr');
  assert.equal(resolveLocaleCode('es-MX'), 'es');
  assert.equal(resolveLocaleCode('it-IT'), 'it');
  assert.equal(resolveLocaleCode('sv-SE'), 'en');
  assert.equal(resolveLocaleCode(''), 'en');
});

test('getRevealLabel returns OS-specific localized labels', () => {
  assert.equal(getRevealLabel('ru', 'win32'), 'Показать в проводнике');
  assert.equal(getRevealLabel('ru', 'darwin'), 'Показать в Finder');
  assert.equal(getRevealLabel('ru', 'linux'), 'Показать в файловом менеджере');
  assert.equal(getRevealLabel('en-US', 'win32'), 'Reveal in File Explorer');
  assert.equal(getRevealLabel('en-US', 'darwin'), 'Reveal in Finder');
  assert.equal(getRevealLabel('en-US', 'linux'), 'Show in File Manager');
});

test('translate interpolates placeholders cleanly', () => {
  assert.equal(translate('ru', 'chat.projectFolder', { name: 'my-repo' }), 'Папка проекта (my-repo)');
  assert.equal(translate('en', 'chat.projectFolder', { name: 'my-repo' }), 'Project Folder (my-repo)');
});
