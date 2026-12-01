// Interface language: English or Simplified Chinese, switchable at any time,
// remembered per device, defaulting from the browser (design 6.1). Every piece
// of interface text goes through translate / t.

import { createContext, createElement, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import type { RoomError } from '../../room/types';
import { readLocal, writeLocal } from '../net/identity';
import en from './en';
import zh from './zh';

export type Lang = 'en' | 'zh';
export type MsgKey = keyof typeof import('./en').default;
export type MsgParams = Record<string, string | number>;

const DICTIONARIES: Record<Lang, Record<MsgKey, string>> = { en, zh };
const LANG_KEY = 'shengji.lang';

// Fills each {name} with params.name, in one pass. A placeholder without a
// value stays visible rather than vanishing.
export function translate(lang: Lang, key: MsgKey, params?: MsgParams): string {
  const template = DICTIONARIES[lang][key] ?? en[key] ?? key;
  if (!params) return template;
  return template.replace(/\{(\w+)\}/g, (whole, name: string) =>
    Object.hasOwn(params, name) ? String(params[name]) : whole,
  );
}

// The message for a room error. Typed so that a RoomError without an
// 'error.<code>' entry in the dictionaries does not compile.
export function errorKey(error: RoomError): MsgKey {
  return `error.${error}`;
}

// The saved choice if there is one, else Chinese for any zh-* browser
// language, else English.
export function detectLang(saved: string | null, browser: string | undefined): Lang {
  if (saved === 'en' || saved === 'zh') return saved;
  return browser?.toLowerCase().startsWith('zh') ? 'zh' : 'en';
}

function initialLang(): Lang {
  return detectLang(readLocal(LANG_KEY), globalThis.navigator?.language);
}

interface I18n {
  lang: Lang;
  setLang(l: Lang): void;
  t(key: MsgKey, params?: MsgParams): string;
}

const I18nContext = createContext<I18n | null>(null);

export function I18nProvider(props: { children: ReactNode }): React.JSX.Element {
  const [lang, setLangState] = useState<Lang>(initialLang);

  useEffect(() => {
    document.documentElement.lang = lang === 'zh' ? 'zh-CN' : 'en';
  }, [lang]);

  const setLang = useCallback((l: Lang) => {
    setLangState(l);
    writeLocal(LANG_KEY, l);
  }, []);

  const value = useMemo<I18n>(
    () => ({ lang, setLang, t: (key, params) => translate(lang, key, params) }),
    [lang, setLang],
  );

  return createElement(I18nContext.Provider, { value }, props.children);
}

export function useI18n(): I18n {
  const i18n = useContext(I18nContext);
  if (!i18n) throw new Error('useI18n() needs an <I18nProvider> above it');
  return i18n;
}
