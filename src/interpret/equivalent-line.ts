/**
 * Falsas alarmas de la «segunda lectura» (2026-11-09, Sabadell–Real Sociedad B «Total de tarjetas – 3 opciones · Más de 4»): el verificador
 * marcaba como discrepancia una línea que es la MISMA apuesta escrita de otra forma, y el pick bien leído se iba a revisión. Sin IA:
 *   «Más de 4» (entero) ↔ 4.5 · «20+» ↔ 19.5.
 */
const fold = (t: string) => t.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

export function equivalentLineOnly(discrepancy: string): boolean {
  const t = fold(discrepancy);
  const halves = [...t.matchAll(/(\d+)[.,]5\b/g)].map((m) => Number(m[1]));
  if (!halves.length) return false;
  const moreThan = [...t.matchAll(/mas de (\d+)(?!\d|[.,]\d)/g)].map((m) => Number(m[1]));
  const plus = [...t.matchAll(/(\d+)\s*\+/g)].map((m) => Number(m[1]) - 1);
  const ints = [...moreThan, ...plus];
  return ints.length > 0 && halves.every((h) => ints.includes(h)) && ints.every((n) => halves.includes(n));
}
