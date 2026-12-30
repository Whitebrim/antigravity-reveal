import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const LOCALES_DIR = join(dirname(fileURLToPath(import.meta.url)), 'locales');

let cachedLocales = null;

/**
 * Loads all JSON locale bundles from `src/i18n/locales/`.
 * @returns {Record<string, Record<string, string>>}
 */
export function loadAllLocales() {
  if (cachedLocales) return cachedLocales;
  const locales = {};
  for (const entry of readdirSync(LOCALES_DIR)) {
    if (!entry.endsWith('.json')) continue;
    const code = entry.slice(0, -'.json'.length);
    const raw = readFileSync(join(LOCALES_DIR, entry), 'utf8');
    locales[code] = JSON.parse(raw);
  }
  cachedLocales = locales;
  return locales;
}

/**
 * Normalizes any BCP-47 / OS / Chromium locale tag to a supported locale code.
 * @param {unknown} rawLocale
 * @param {Record<string, Record<string, string>>} [locales]
 * @returns {string}
 */
export function resolveLocaleCode(rawLocale, locales = loadAllLocales()) {
  const raw = String(rawLocale || '').trim().replace(/_/g, '-');
  if (!raw) return 'en';

  const keys = Object.keys(locales);
  const lowerMap = new Map(keys.map((k) => [k.toLowerCase(), k]));
  const lower = raw.toLowerCase();

  if (lowerMap.has(lower)) return lowerMap.get(lower);

  // Chinese script/region mapping
  if (lower.startsWith('zh')) {
    if (/(?:^|-)(?:tw|hk|mo|hant)(?:$|-)/.test(lower)) {
      return lowerMap.get('zh-tw') || 'en';
    }
    return lowerMap.get('zh-cn') || 'en';
  }

  // Portuguese defaults to pt-BR bundle
  if (lower === 'pt' || lower.startsWith('pt-')) {
    return lowerMap.get('pt-br') || 'en';
  }

  // Base language match (e.g. ru-RU -> ru, de-AT -> de, en-GB -> en)
  const base = lower.split('-')[0];
  if (lowerMap.has(base)) return lowerMap.get(base);

  return 'en';
}

/**
 * Translates a key with optional `{placeholder}` interpolation and English fallback.
 * @param {string} rawLocale
 * @param {string} key
 * @param {Record<string, string>} [params]
 * @param {Record<string, Record<string, string>>} [locales]
 * @returns {string}
 */
export function translate(rawLocale, key, params = undefined, locales = loadAllLocales()) {
  const code = resolveLocaleCode(rawLocale, locales);
  const bundle = locales[code] || locales.en || {};
  const fallback = locales.en || {};
  let template = bundle[key] ?? fallback[key] ?? key;
  if (params && typeof template === 'string') {
    for (const [k, v] of Object.entries(params)) {
      template = template.replaceAll(`{${k}}`, String(v ?? ''));
    }
  }
  return template;
}

/**
 * Returns the OS-appropriate "Reveal in Explorer / Finder / File Manager" label.
 * @param {string} rawLocale
 * @param {string} [platform=process.platform]
 * @param {Record<string, Record<string, string>>} [locales]
 * @returns {string}
 */
export function getRevealLabel(rawLocale, platform = process.platform, locales = loadAllLocales()) {
  const key =
    platform === 'darwin'
      ? 'reveal.darwin'
      : platform === 'linux'
        ? 'reveal.linux'
        : 'reveal.win32';
  return translate(rawLocale, key, undefined, locales);
}
