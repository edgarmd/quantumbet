/** Text helpers shared by the normalizer and the resolvers. */

export function stripAccents(s: string): string {
  return s.normalize('NFD').replace(/\p{M}+/gu, '');
}

/** lowercase, no accents, single spaces, decimal comma → dot. */
export function norm(s: string): string {
  // «1° set» / «1º tiempo» → «1 set» / «1 tiempo» (el «°» no se reconocía y el periodo quedaba como partido completo, 2026-11-09)
  return stripAccents(s.replace(/(\d)\s*[°º]\s*/g, '$1 ').replace(/ª/g, 'a').replace(/º/g, 'o'))
    .toLowerCase()
    .replace(/(\d),(\d)/g, '$1.$2')
    .replace(/[\t\r\n]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Normalized form used as alias key: norm + punctuation removed (keeps + - . : / digits). */
export function phraseKey(s: string): string {
  return norm(s).replace(/[^a-z0-9+\-.:/ ]+/g, ' ').replace(/\s+/g, ' ').trim();
}

export const num = (s: string | undefined): number | undefined => {
  if (s === undefined) return undefined;
  const n = Number(s.replace(',', '.'));
  return Number.isFinite(n) ? n : undefined;
};
