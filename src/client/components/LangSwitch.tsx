// EN | 中文, as in the mockups' top bars. Each language is named in itself.

import { useI18n } from '../i18n/index';
import type { Lang } from '../i18n/index';

const LANGS: { lang: Lang; key: 'lang.en' | 'lang.zh' }[] = [
  { lang: 'en', key: 'lang.en' },
  { lang: 'zh', key: 'lang.zh' },
];

export function LangSwitch(): React.JSX.Element {
  const { lang, setLang, t } = useI18n();
  return (
    <div className="lang-switch" role="group" aria-label={t('lang.label')}>
      {LANGS.map((item) => (
        <button
          key={item.lang}
          type="button"
          data-action={`lang-${item.lang}`}
          lang={item.lang === 'zh' ? 'zh-CN' : 'en'}
          aria-pressed={lang === item.lang}
          className={lang === item.lang ? 'on' : undefined}
          onClick={() => setLang(item.lang)}
        >
          {t(item.key)}
        </button>
      ))}
    </div>
  );
}
