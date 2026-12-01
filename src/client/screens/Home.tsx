// The home screen (design 5.1): the game's name, the language switch, a name
// field (remembered on the device), Create room, and a code field with Join.
// Both buttons lead to the room's own page, where the join step takes the seat.

import { useId, useState } from 'react';
import type { CSSProperties, FormEvent } from 'react';
import { Screen } from '../components/Stage';
import { useI18n } from '../i18n/index';
import type { MsgKey } from '../i18n/index';
import { codeFromInput, navigate, roomPath } from '../lib/route';
import { createRoom, roomExists } from '../net/connection';
import { getSavedName, saveName } from '../net/identity';

// Decoration only: a few cards fanned out beside the title.
const FAN: { rank: string; suit: string; red: boolean }[] = [
  { rank: 'A', suit: '♠︎', red: false },
  { rank: 'K', suit: '♥︎', red: true },
  { rank: '10', suit: '♣︎', red: false },
  { rank: 'Q', suit: '♦︎', red: true },
];

export function Home(): React.JSX.Element {
  const { t } = useI18n();
  const nameId = useId();
  const codeId = useId();
  const [name, setName] = useState(getSavedName);
  const [codeText, setCodeText] = useState('');
  const [busy, setBusy] = useState<'create' | 'join' | null>(null);
  const [problem, setProblem] = useState<MsgKey | null>(null);

  function onName(value: string): void {
    setName(value);
    saveName(value);
  }

  async function onCreate(): Promise<void> {
    if (busy) return;
    setBusy('create');
    setProblem(null);
    try {
      const code = await createRoom();
      navigate(roomPath(code));
    } catch {
      setProblem('home.failed');
      setBusy(null);
    }
  }

  async function onJoin(e: FormEvent<HTMLFormElement>): Promise<void> {
    e.preventDefault();
    if (busy) return;
    const code = codeFromInput(codeText);
    if (code === null) {
      setProblem('home.badCode');
      return;
    }
    setBusy('join');
    setProblem(null);
    const exists = await roomExists(code);
    if (exists === true) {
      navigate(roomPath(code));
      return;
    }
    setProblem(exists === false ? 'error.no-room' : 'home.failed');
    setBusy(null);
  }

  return (
    <Screen testId="home" brand={false}>
      <div className="home">
        <section className="home-hero">
          <div className="home-fan" aria-hidden="true">
            {FAN.map((c, i) => (
              <span key={i} className={c.red ? 'deco-card red' : 'deco-card'} style={{ '--i': i } as CSSProperties}>
                <b>{c.rank}</b>
                <i>{c.suit}</i>
              </span>
            ))}
          </div>
          <h1 className="home-title">{t('app.name')}</h1>
          <p className="home-sub">{t('app.subtitle')}</p>
          <p className="home-tagline">{t('home.tagline')}</p>
        </section>

        <section className="panel home-panel">
          <label className="field-label" htmlFor={nameId}>
            {t('name.label')}
          </label>
          <input
            id={nameId}
            className="field"
            data-testid="name-input"
            value={name}
            placeholder={t('name.placeholder')}
            autoComplete="nickname"
            enterKeyHint="done"
            onChange={(e) => onName(e.target.value)}
          />
          <p className="field-note">{t('home.nameNote')}</p>

          <button
            type="button"
            className="btn btn-go"
            data-action="create-room"
            disabled={busy !== null}
            onClick={() => void onCreate()}
          >
            {busy === 'create' ? t('home.creating') : t('home.create')}
          </button>

          <div className="divider">
            <span>{t('home.or')}</span>
          </div>

          <form className="join-row" onSubmit={(e) => void onJoin(e)}>
            <label className="visually-hidden" htmlFor={codeId}>
              {t('home.code')}
            </label>
            <input
              id={codeId}
              className="field field-code"
              data-testid="join-code"
              value={codeText}
              placeholder={t('home.codePlaceholder')}
              autoComplete="off"
              autoCapitalize="characters"
              autoCorrect="off"
              spellCheck={false}
              enterKeyHint="go"
              onChange={(e) => {
                setCodeText(e.target.value);
                if (problem) setProblem(null);
              }}
            />
            <button type="submit" className="btn btn-ghost" data-action="join-room" disabled={busy !== null}>
              {busy === 'join' ? t('home.checking') : t('home.join')}
            </button>
          </form>

          <p className="form-problem" role="status" aria-live="polite">
            {problem ? t(problem) : ''}
          </p>
        </section>
      </div>
    </Screen>
  );
}
