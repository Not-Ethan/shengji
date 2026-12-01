// Every screen renders inside Stage: a logical canvas of at least 667 × 320 CSS
// px, scaled up to fill the viewport (never down, at most 1.6×). Screens lay
// out against the logical size with ordinary flex CSS and pixel sizes, so a
// sideways phone and a laptop show the same layout, the laptop with more room.

import { createContext, useContext, useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { LangSwitch } from './LangSwitch';
import { useI18n } from '../i18n/index';

export const STAGE_MIN_WIDTH = 667;
export const STAGE_MIN_HEIGHT = 320;
const MAX_SCALE = 1.6;

export interface StageBox {
  scale: number;
  width: number; // logical CSS px
  height: number;
}

// scale = clamp(min(vw / 667, vh / 320), 1, 1.6); logical size = viewport / scale.
export function stageBox(vw: number, vh: number): StageBox {
  const fit = Math.min(vw / STAGE_MIN_WIDTH, vh / STAGE_MIN_HEIGHT);
  const scale = Math.min(Math.max(fit, 1), MAX_SCALE);
  return { scale, width: vw / scale, height: vh / scale };
}

function measure(): StageBox {
  return stageBox(window.innerWidth, window.innerHeight);
}

const StageContext = createContext<StageBox>(stageBox(STAGE_MIN_WIDTH, STAGE_MIN_HEIGHT));

// The logical size screens are laid out in (for layout maths such as the hand fan).
export function useStageSize(): StageBox {
  return useContext(StageContext);
}

export function Stage(props: { children: ReactNode }): React.JSX.Element {
  const [box, setBox] = useState(measure);

  useEffect(() => {
    const onResize = (): void => {
      const next = measure();
      setBox((prev) =>
        prev.width === next.width && prev.height === next.height && prev.scale === next.scale ? prev : next,
      );
    };
    onResize();
    window.addEventListener('resize', onResize);
    window.addEventListener('orientationchange', onResize);
    return () => {
      window.removeEventListener('resize', onResize);
      window.removeEventListener('orientationchange', onResize);
    };
  }, []);

  return (
    <StageContext.Provider value={box}>
      <div
        className="stage"
        data-testid="stage"
        style={{ width: box.width, height: box.height, transform: `scale(${box.scale})` }}
      >
        {props.children}
      </div>
    </StageContext.Provider>
  );
}

// The frame shared by the screens outside the table (home, join, lobby): a title
// bar with the game's name (unless the screen shows it itself), optional middle
// content and the language switch, then the body.
export function Screen(props: {
  bar?: ReactNode;
  brand?: boolean;
  children: ReactNode;
  testId?: string;
}): React.JSX.Element {
  const { t } = useI18n();
  return (
    <div className="screen" data-testid={props.testId}>
      <header className="screen-bar">
        {props.brand !== false && (
          <div className="brand">
            <span className="brand-name">{t('app.name')}</span>
            <span className="brand-sub">{t('app.subtitle')}</span>
          </div>
        )}
        <div className="screen-bar-mid">{props.bar}</div>
        <LangSwitch />
      </header>
      <main className="screen-body">{props.children}</main>
    </div>
  );
}
