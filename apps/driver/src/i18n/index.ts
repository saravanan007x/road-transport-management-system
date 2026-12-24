import { LanguageCode, TRANSLATIONS } from './translations';

export function t(lang: LanguageCode, key: string): string {
  return TRANSLATIONS[lang]?.[key] || TRANSLATIONS.en[key] || key;
}

export function isSupportedLanguage(v: string): v is LanguageCode {
  return v === 'en' || v === 'ta';
}
