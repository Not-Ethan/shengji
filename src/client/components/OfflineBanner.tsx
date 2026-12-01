// A banner across the top of the stage while the connection is being
// re-established (plan Task 20). The screen underneath keeps the last view and
// its buttons wait (they send only while the connection is open), so the
// banner is all that changes.

import { useI18n } from '../i18n/index';
import type { ConnStatus } from '../net/connection';
import '../styles/summary.css';

export function OfflineBanner(props: { status: ConnStatus }): React.JSX.Element | null {
  const { t } = useI18n();
  if (props.status !== 'reconnecting') return null;
  return (
    <div className="offline-banner" data-testid="offline-banner" role="status" aria-live="polite">
      <span className="offline-spinner" aria-hidden="true" />
      <span>{t('offline.banner')}</span>
    </div>
  );
}
