/** Pure text parsing for what's rendered on ivibettnow.com. No network, no browser — unit-testable. */

/** "1.15" / "1,15" → 1.15. Returns undefined for placeholders like "-" or empty cells. */
export function parsePrice(text: string): number | undefined {
  const t = text.trim().replace(',', '.');
  if (!/^\d+(\.\d+)?$/.test(t)) return undefined;
  const v = Number(t);
  return v > 1 ? v : undefined;
}

/** "más de 20.5" → {side:'over', line:20.5}; "menos de 11" → {side:'under', line:11}. */
export function parseTotalLabel(text: string): { side: 'over' | 'under'; line: number } | undefined {
  const t = text.trim().toLowerCase();
  const m = t.match(/^(más|menos) de ([\d.,]+)$/);
  if (!m) return undefined;
  const line = Number(m[2]!.replace(',', '.'));
  if (!Number.isFinite(line)) return undefined;
  return { side: m[1] === 'más' ? 'over' : 'under', line };
}

/** "+4.5" / "-4.5" (handicap label next to a competitor name) → signed line. */
export function parseHandicapLabel(text: string): number | undefined {
  const t = text.trim().replace(',', '.');
  const m = t.match(/^([+-])(\d+(?:\.\d+)?)$/);
  if (!m) return undefined;
  const v = Number(m[2]);
  return m[1] === '-' ? -v : v;
}
