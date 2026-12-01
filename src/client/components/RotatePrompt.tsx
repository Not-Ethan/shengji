// Covers the screen while the viewport is portrait and narrower than 600 px:
// the layout is sideways-first (design 6.2). Shown and hidden by a media query
// in base.css, so it reacts to rotation without any script.

import { useI18n } from '../i18n/index';

export function RotatePrompt(): React.JSX.Element {
  const { t } = useI18n();
  return (
    <div className="rotate-prompt" data-testid="rotate-prompt">
      <div className="rotate-phone" aria-hidden="true">
        <div className="rotate-phone-screen" />
      </div>
      <h2>{t('rotate.title')}</h2>
      <p>{t('rotate.body')}</p>
    </div>
  );
}
