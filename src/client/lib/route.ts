// The app has two places: the home screen at '/', and a room at '/r/CODE'
// (the invite link). Anything else is treated as home.

import { normalizeCode } from '../../room/codes';

export type Route = { name: 'home' } | { name: 'room'; code: string };

const ROOM_PATH = /^\/r\/([^/]+)\/?$/;

export function parseRoute(pathname: string): Route {
  const m = ROOM_PATH.exec(pathname);
  const code = m ? normalizeCode(m[1]) : null;
  return code ? { name: 'room', code } : { name: 'home' };
}

export function roomPath(code: string): string {
  return `/r/${code}`;
}

// What someone typed or pasted into the code field: a code in any case, or a
// whole invite link. null when neither.
export function codeFromInput(raw: string): string | null {
  const typed = normalizeCode(raw);
  if (typed) return typed;
  const link = /\/r\/([^/?#\s]+)\/?(?:[?#].*)?$/.exec(raw.trim());
  return link ? normalizeCode(link[1]) : null;
}

// Moves to another place in the app without a page load; App listens for
// popstate.
export function navigate(path: string): void {
  if (location.pathname === path) return;
  history.pushState(null, '', path);
  dispatchEvent(new PopStateEvent('popstate'));
}
