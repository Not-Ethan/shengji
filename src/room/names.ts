// Player names: what is stored when someone joins, and when two names count as
// the same (names are unique in a room, design 7.1). Names are kept as text;
// escaping them for display is the client's job.

import { NAME_MAX } from './presets';

// Control characters, and invisible format characters (bidi overrides,
// zero-width spaces, soft hyphens, …) that could make one name look like
// another. The zero-width joiner and the tag characters are format characters
// too, but emoji need them; they are dealt with separately below.
const INVISIBLE = /[\p{Cc}\p{Cf}]/gu;
const JOINER_OR_TAG = /^[\u200D\u{E0020}-\u{E007F}]$/u;
// A zero-width joiner that is not inside an emoji sequence (👩‍👩‍👧): not right
// after a pictograph (with its skin tone or variation selector), or not right
// before one. There it shows nothing.
const STRAY_JOINER =
  /(?<!\p{Extended_Pictographic}[\uFE0F\u{1F3FB}-\u{1F3FF}]?)\u200D|\u200D(?!\p{Extended_Pictographic})/gu;
// A subdivision flag (🏴 + tag letters + the cancel tag) in full, or any tag
// character on its own.
const FLAG_OR_TAG = /\u{1F3F4}[\u{E0020}-\u{E007E}]+\u{E007F}|[\u{E0020}-\u{E007F}]/gu;
// Something that shows on its own: not a space, a combining mark or a variation
// selector, a joiner or a tag.
const VISIBLE = /[^\s\p{M}\u200D\u{E0020}-\u{E007F}]/u;

// Joiners and tag characters stay only where an emoji uses them.
function dropStrayFormat(text: string): string {
  return text
    .replace(STRAY_JOINER, '')
    .replace(FLAG_OR_TAG, (m) => (m.codePointAt(0) === 0x1f3f4 ? m : ''));
}

// Whitespace of any kind becomes one space, control and invisible format
// characters go, the ends are trimmed, and the name is cut to NAME_MAX code
// points (never splitting a character outside the BMP). A name with nothing
// visible left is ''. Two names that look the same always clean to the same
// text, so they cannot both be taken.
export function cleanName(raw: string): string {
  const spaced = raw.replace(/\s/gu, ' ');
  const visible = dropStrayFormat(spaced.replace(INVISIBLE, (ch) => (JOINER_OR_TAG.test(ch) ? ch : '')));
  const collapsed = visible.replace(/ {2,}/g, ' ').trim();
  // The cut can end in the middle of an emoji sequence: tidy what it leaves.
  const cut = dropStrayFormat(Array.from(collapsed).slice(0, NAME_MAX).join('')).trimEnd();
  return VISIBLE.test(cut) ? cut : '';
}

// Two cleaned names are the same when they differ only in case, in composed or
// decomposed accents, or in full-width forms.
export function sameName(a: string, b: string): boolean {
  return nameKey(a) === nameKey(b);
}

function nameKey(name: string): string {
  return name.normalize('NFKC').toLowerCase();
}
