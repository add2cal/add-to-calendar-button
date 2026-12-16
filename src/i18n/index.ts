import { compile_label_pack, label_html, label_text } from '../core/label';
import { config_labels } from '../core/config-labels';
import type { Label, LabelPack } from '../core/label';
import { resolve_script_base } from '../core/script-base';
import { resolve_style_source } from '../core/style-source';
import { atcbVersion } from '../core/globals';
import enStrings from './locales/en.json';
import type { ATCBConfig, I18nStrings } from '../types';

const rtlLanguages: string[] = ['ar', 'fa', 'he'];

// every language the package ships translations for (dist/locales/{lang}.json)
const availableLanguages: string[] = [
  'en',
  'de',
  'es',
  'pt',
  'pt_BR',
  'fr',
  'nl',
  'tr',
  'zh',
  'zh_hant',
  'ar',
  'hi',
  'pl',
  'id',
  'no',
  'nb',
  'nn',
  'fi',
  'sv',
  'cs',
  'ja',
  'it',
  'ko',
  'vi',
  'ro',
  'fa',
  'et',
  'uk',
  'hu',
  'he',
  'az',
  'be',
  'bg',
  'bs',
  'da',
  'el',
  'hr',
  'hy',
  'ka',
  'lt',
  'lv',
  'mk',
  'mt',
  'ru',
  'sk',
  'sl',
  'sq',
  'sr',
  'sr_latin',
];

// calendar names (except for iCal file, same in every language, but included to be adjustable)
const calendarNames: { [key: string]: string } = {
  apple: 'Apple',
  google: 'Google',
  ms365: 'Microsoft 365',
  msteams: 'Microsoft Teams',
  outlookcom: 'Outlook.com',
  yahoo: 'Yahoo',
};

/**
 * The translation registry. English ships inside every bundle; other languages load
 * on demand: fetched from {scriptOrigin}/locales/{lang}.json for script-tag usage or
 * registered via register_locale (the npm locale modules at dist/locales/{lang}.js
 * do exactly that). Regional packs (like en_GB) are looked up first when registered,
 * falling back to their base language, then to English.
 */
const atcbLocaleRegistryKey = Symbol.for('add-to-calendar-button.locale-registry');
const atcbLocaleRegistryHost = globalThis as typeof globalThis & { [key: symbol]: unknown };
const localeLabels = new WeakMap<I18nStrings[string], LabelPack>();

function locale_labels(pack: I18nStrings[string]): LabelPack {
  let labels = localeLabels.get(pack);
  if (!labels) {
    // A second bundle can register a pack in the shared public registry.
    labels = compile_label_pack(pack);
    localeLabels.set(pack, labels);
  }
  return labels;
}

const i18nStrings: I18nStrings = (() => {
  const registry: I18nStrings = {
    en: { ...calendarNames, ...flatten_translations(enStrings as NestedTranslations) },
  };
  // eslint-disable-next-line security/detect-object-injection -- Symbol key is package-owned and constant
  const registeredLocaleRegistry = atcbLocaleRegistryHost[atcbLocaleRegistryKey];
  if (registeredLocaleRegistry && typeof registeredLocaleRegistry === 'object') {
    Object.assign(registry, registeredLocaleRegistry);
  }
  for (const pack of Object.values(registry)) locale_labels(pack);
  // eslint-disable-next-line security/detect-object-injection -- Symbol key is package-owned and constant
  atcbLocaleRegistryHost[atcbLocaleRegistryKey] = registry;
  return registry;
})();

// build hook: relative path from THIS bundle's location to the locale assets
const atcbLocaleRelPath: string = 'locales/';

// capture the script origin at module load (document.currentScript is null later)
const localeScriptBase: string = (() => {
  try {
    if (typeof import.meta !== 'undefined' && import.meta.url) {
      // derive the directory via string operations on purpose: the `new URL(rel, import.meta.url)`
      // pattern gets statically rewritten by bundlers (asset inlining), which must not happen here
      const src = String(import.meta.url);
      if (src.indexOf('data:') !== 0 && src.lastIndexOf('/') > -1) {
        return resolve_script_base(src);
      }
    }
  } catch {
    // import.meta unavailable in this bundle format - fall through
  }
  try {
    if (typeof document !== 'undefined' && document.currentScript && (document.currentScript as HTMLScriptElement).src) {
      const src = (document.currentScript as HTMLScriptElement).src;
      return resolve_script_base(src);
    }
  } catch {
    // no DOM or opaque script origin - fall through
  }
  return '';
})();

const pendingLocaleLoads: Map<string, Promise<boolean>> = new Map();

/**
 * Translation packs are authored as nested objects for easy editing
 * ("label": { "addtocalendar": ... }); the runtime registry works with flat
 * dotted identifiers ("label.addtocalendar"), so packs get flattened on
 * registration. Flat packs pass through unchanged, and dotted keys inside a
 * level join naturally, so mixed structures register correctly too.
 */
type NestedTranslations = { [key: string]: string | NestedTranslations };

function flatten_translations(strings: NestedTranslations, prefix: string = ''): { [key: string]: string } {
  const flat: { [key: string]: string } = {};
  for (const [key, value] of Object.entries(strings)) {
    if (typeof value === 'string') {
      flat[prefix + key] = value;
    } else {
      Object.assign(flat, flatten_translations(value, prefix + key + '.'));
    }
  }
  return flat;
}

/**
 * Registers a translation pack under a language code (base like "de" or regional
 * like "en_GB"). Accepts nested or flat packs. Public API used by the generated
 * locale modules and custom setups.
 */
function register_locale(language: string, strings: NestedTranslations | { [key: string]: string }): void {
  const pack = { ...calendarNames, ...flatten_translations(strings as NestedTranslations) };
  locale_labels(pack);
  i18nStrings[`${language}`] = pack;
}

function locale_base_url(data: ATCBConfig): string {
  if (data.styleSource && data.styleSource !== '') {
    // the style-source attribute points at the assets root of a self-hosted setup;
    // locales live next to styles, so derive the sibling directory from it
    const normalized = resolve_style_source(String(data.styleSource), atcbVersion);
    return normalized.replace(/styles\/$/, 'locales/');
  }
  if (localeScriptBase === '') {
    return '';
  }
  return localeScriptBase + atcbLocaleRelPath;
}

/**
 * Makes sure the translation pack for the configured language is available before
 * rendering (labels are needed synchronously at template time). Unknown languages
 * and failed loads gracefully keep the English fallback behavior.
 */
async function ensure_locale(data: ATCBConfig): Promise<void> {
  const requestedLocale = (data.translationLocale as string) || (data.language as string) || 'en';
  const language = availableLanguages.find((locale) => locale.toLowerCase() === requestedLocale.replace('-', '_').toLowerCase()) || (data.language as string) || 'en';
  if (i18nStrings[`${language}`] || !availableLanguages.includes(language)) {
    return;
  }
  if (!pendingLocaleLoads.has(language)) {
    pendingLocaleLoads.set(
      language,
      (async () => {
        const base = locale_base_url(data);
        if (base === '') {
          if (data.debug) console.warn('Add to Calendar Button: language "' + language + '" is not registered and no locale source could be resolved - import the locale module or set the style-source attribute');
          return false;
        }
        try {
          const response = await fetch(base + language + '.json');
          if (!response.ok) throw new Error('status ' + response.status);
          const strings = (await response.json()) as NestedTranslations;
          register_locale(language, strings);
          return true;
        } catch (e) {
          if (data.debug) console.error('Add to Calendar Button: loading language "' + language + '" from "' + base + '" failed', e);
          return false;
        } finally {
          pendingLocaleLoads.delete(language);
        }
      })(),
    );
  }
  await pendingLocaleLoads.get(language);
}

function translation_pack(identifier: string, language = 'en'): I18nStrings[string] | undefined {
  const pack = i18nStrings[`${language}`];
  if (pack && Object.prototype.hasOwnProperty.call(pack, identifier) && typeof pack[`${identifier}`] === 'string' && pack[`${identifier}`] !== '') {
    return pack;
  }
  // regional locales (like en_GB) fall back to their base language
  if (language.length > 2) {
    return translation_pack(identifier, language.substring(0, 2));
  }
  // try English as fallback, if not already used before
  if (language !== 'en') {
    return translation_pack(identifier, 'en');
  }
  return undefined;
}

function translate(identifier: string, language?: string): string {
  return translation_pack(identifier, language || 'en')?.[`${identifier}`] ?? identifier;
}

// hook, which can be used to override all potential "hard" strings by setting the key as option key and the intended string as value
function translate_hook(identifier: string, data: ATCBConfig, suffix = ''): Label {
  const pack = translation_pack(identifier, data.translationLocale || data.language);
  const parts = config_labels(data)?.custom[`${identifier}`] ?? (pack && locale_labels(pack)[`${identifier}`]) ?? [identifier];
  return suffix ? [...parts, suffix] : parts;
}

function translate_html(identifier: string, data: ATCBConfig, flow = false): string {
  return label_html(translate_hook(identifier, data), flow ? 'flow' : 'phrasing');
}

function translate_text(identifier: string, data: ATCBConfig): string {
  return label_text(translate_hook(identifier, data));
}

export { translate_hook, translate_html, translate_text, translate, register_locale, ensure_locale, availableLanguages, rtlLanguages, i18nStrings };
