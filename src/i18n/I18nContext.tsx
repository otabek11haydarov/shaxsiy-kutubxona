import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { formatUzbekDate, formatUzbekShortDate } from '../types/book';
import { GENRE_EN_MAP, en } from './en';
import { TranslationKey, uz } from './uz';

export type Language = 'uz' | 'en';
export type { TranslationKey };

export const LANG_STORAGE_KEY = 'shaxsiy_kutubxona_lang';

const DICTIONARIES: Record<Language, Record<TranslationKey, string>> = {
  uz,
  en,
};

const EN_MONTHS_SHORT = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
];

const EN_MONTHS_LONG = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

export interface I18nContextValue {
  lang: Language;
  setLang: (nextLang: Language) => void;
  t: (key: TranslationKey, params?: Record<string, string | number>) => string;
}

export const I18nContext = createContext<I18nContextValue | null>(null);

function readInitialLanguage(): Language {
  if (typeof window === 'undefined') return 'uz';
  try {
    return window.localStorage.getItem(LANG_STORAGE_KEY) === 'en' ? 'en' : 'uz';
  } catch {
    return 'uz';
  }
}

export const I18nProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [lang, setLangState] = useState<Language>(readInitialLanguage);

  const setLang = useCallback((nextLang: Language) => {
    setLangState(nextLang);
    try {
      window.localStorage.setItem(LANG_STORAGE_KEY, nextLang);
    } catch {
      // Ignore storage quota / privacy mode errors
    }
  }, []);

  useEffect(() => {
    if (typeof document !== 'undefined') {
      document.documentElement.lang = lang;
      document.title = lang === 'en' ? 'Personal Library' : 'Shaxsiy Kutubxona';
    }
  }, [lang]);

  const t = useCallback(
    (key: TranslationKey, params?: Record<string, string | number>): string => {
      const template = DICTIONARIES[lang][key] ?? uz[key] ?? key;
      if (!params) return template;
      return template.replace(/\{(\w+)\}/g, (match, token: string) => {
        if (Object.prototype.hasOwnProperty.call(params, token)) {
          return String(params[token]);
        }
        return match;
      });
    },
    [lang]
  );

  const value = useMemo<I18nContextValue>(() => ({ lang, setLang, t }), [lang, setLang, t]);

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
};

export function useI18n(): I18nContextValue {
  const ctx = useContext(I18nContext);
  if (!ctx) {
    throw new Error('useI18n must be used within an I18nProvider');
  }
  return ctx;
}

export function translateGenre(
  genreUz: string,
  lang: Language,
  genreEn?: string | null
): string {
  const cleaned = (genreUz || '').trim();
  if (lang === 'uz') {
    return cleaned || 'Umumiy';
  }
  if (genreEn && genreEn.trim()) {
    return genreEn.trim();
  }
  if (!cleaned) return 'General';
  return GENRE_EN_MAP[cleaned] || cleaned;
}

export function formatLocalizedDate(
  dateStr: string | null | undefined,
  lang: Language
): string {
  if (!dateStr) return '—';
  if (lang === 'uz') return formatUzbekDate(dateStr);
  const parts = dateStr.split('-').map(Number);
  if (parts.length !== 3 || parts.some(Number.isNaN)) return dateStr;
  const [y, m, d] = parts;
  const month = EN_MONTHS_LONG[(m - 1) % 12] ?? '';
  return `${month} ${d}, ${y}`;
}

export function formatLocalizedShortDate(dateStr: string, lang: Language): string {
  if (lang === 'uz') return formatUzbekShortDate(dateStr);
  const parts = dateStr.split('-').map(Number);
  if (parts.length !== 3 || parts.some(Number.isNaN)) return dateStr;
  const [, m, d] = parts;
  return `${EN_MONTHS_SHORT[(m - 1) % 12] ?? ''} ${d}`;
}

export function formatNumber(value: number, lang: Language): string {
  return value.toLocaleString(lang === 'en' ? 'en-US' : 'ru-RU');
}

export const LanguageSwitcher: React.FC<{ className?: string }> = ({ className = '' }) => {
  const { lang, setLang, t } = useI18n();

  return (
    <div
      role="group"
      aria-label={t('common.switchLangAria')}
      className={`inline-flex items-center rounded-xl border border-line bg-elevated p-0.5 shrink-0 ${className}`}
    >
      {(['uz', 'en'] as const).map((code) => {
        const active = lang === code;
        return (
          <button
            key={code}
            type="button"
            onClick={() => setLang(code)}
            aria-pressed={active}
            className={`rounded-lg px-2 py-1 text-[11px] font-bold uppercase tracking-wide transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent ${
              active
                ? 'bg-accent text-stone-950 shadow-sm'
                : 'text-muted hover:text-primary'
            }`}
          >
            {code.toUpperCase()}
          </button>
        );
      })}
    </div>
  );
};
