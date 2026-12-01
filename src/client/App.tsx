// The app shell: language, the scaled stage, and the two routes ('/' and
// '/r/CODE'). The rotate prompt sits outside the stage, over everything.

import { useEffect, useState } from 'react';
import { RotatePrompt } from './components/RotatePrompt';
import { Stage } from './components/Stage';
import { I18nProvider } from './i18n/index';
import { parseRoute, roomPath } from './lib/route';
import type { Route } from './lib/route';
import { Home } from './screens/Home';
import { Room } from './screens/Room';

function useRoute(): Route {
  const [path, setPath] = useState(() => location.pathname);

  useEffect(() => {
    const onPop = (): void => setPath(location.pathname);
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  const route = parseRoute(path);
  const canonical = route.name === 'room' ? roomPath(route.code) : '/';

  // Show the address as the app reads it: '/r/7kq4' becomes '/r/7KQ4', an
  // unknown path becomes '/'. The query and hash are kept (?debug=1).
  useEffect(() => {
    if (location.pathname !== canonical) {
      history.replaceState(history.state, '', canonical + location.search + location.hash);
    }
  }, [canonical]);

  return route;
}

export default function App(): React.JSX.Element {
  const route = useRoute();
  return (
    <I18nProvider>
      <Stage>{route.name === 'room' ? <Room key={route.code} code={route.code} /> : <Home />}</Stage>
      <RotatePrompt />
    </I18nProvider>
  );
}
