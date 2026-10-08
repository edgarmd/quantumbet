/**
 * Alias dictionary: common tipster names → names used by the feed. Keys and values are in
 * normalized form (lowercase, no accents, no stopwords). Extend as real tips show gaps
 * (the metrics report lists EVENT_NOT_FOUND queries).
 */
const ALIASES: Record<string, string[]> = {
  // Liga MX nicknames
  rayados: ['monterrey'],
  chivas: ['guadalajara'],
  'chivas guadalajara': ['guadalajara'],
  tuzos: ['pachuca'],
  'diablos rojos': ['toluca'],
  diablos: ['toluca'],
  maquina: ['cruz azul'],
  'maquina celeste': ['cruz azul'],
  'gallos blancos': ['queretaro'],
  gallos: ['queretaro'],
  rayos: ['necaxa'],
  zorros: ['atlas'],
  bravos: ['juarez'],
  fiera: ['leon'],
  franja: ['puebla'],
  'san luis': ['atletico san luis'],
  xolos: ['tijuana'],
  aguilas: ['america'],
  'aguilas america': ['america'],
  'santos laguna': ['santos'],
  // Brasil (Brasileirão): apodos y nombres largos → nombre corto del feed
  paranaense: ['athletico pr'],
  'athletico paranaense': ['athletico pr'],
  'atletico paranaense': ['athletico pr'],
  furacao: ['athletico pr'],
  galo: ['atletico mg'],
  'atletico mineiro': ['atletico mg'],
  mengao: ['flamengo'],
  verdao: ['palmeiras'],
  // Europe
  'man city': ['manchester city'],
  'man utd': ['manchester united'],
  'man united': ['manchester united'],
  'manchester utd': ['manchester united'],
  psg: ['paris saint germain'],
  'paris sg': ['psg', 'paris saint germain'],
  'paris saint germain': ['psg'],
  barca: ['barcelona'],
  atleti: ['atletico madrid'],
  'atletico madrid': ['atletico de madrid'],
  'inter milan': ['inter'],
  internazionale: ['inter milan', 'inter'],
  'ac milan': ['milan'],
  bayern: ['bayern munich'],
  'bayern munchen': ['bayern munich'],
  spurs: ['tottenham'],
  wolves: ['wolverhampton'],
  juve: ['juventus'],
  bvb: ['borussia dortmund'],
  dortmund: ['borussia dortmund'],
  leverkusen: ['bayer leverkusen'],
  // National teams (es/en)
  mexico: ['mexico'],
  usa: ['estados unidos'],
  'united states': ['estados unidos'],
  eeuu: ['estados unidos'],
  // seen in real tips (2026-10-01): "Grecia / Holanda" → the feeds say "Países Bajos"
  holanda: ['paises bajos'],
  netherlands: ['paises bajos'],
  'paises bajos': ['holanda'],
  inglaterra: ['england'],
  alemania: ['germany'],
};

/** Validated team aliases loaded from the database (qb aliases approve). Normalized keys/values. */
const runtime = new Map<string, string[]>();

export function registerTeamAliases(entries: Array<{ phrase: string; target: string }>): void {
  runtime.clear();
  for (const e of entries) runtime.set(e.phrase, [...(runtime.get(e.phrase) ?? []), e.target]);
}

export function expandAlias(normalizedText: string): string[] {
  const r = runtime.get(normalizedText);
  const s = ALIASES[normalizedText];
  return r ? [...(s ?? []), ...r] : s ?? [];
}

/** Static nickname dictionary (seed shown by `qb aliases list`). */
export const STATIC_TEAM_ALIASES: Readonly<Record<string, string[]>> = ALIASES;
