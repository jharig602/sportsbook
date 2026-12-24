/**
 * An average return with an honest error bar.
 *
 * A side, its total and its moneyline on one game are not three separate results, so the
 * standard error treats each GAME as one draw rather than each row.
 */
export interface Result {
  event: string;
  /** Per $1: the payout on a win, -1 on a loss, 0 on a push -- or an expected value. */
  profit: number;
  predicted: number;
}

export function summary(rows: Result[]) {
  const n = rows.length;
  if (n === 0) return null;
  const roi = rows.reduce((s, r) => s + r.profit, 0) / n;
  const games = new Map<string, number>();
  for (const r of rows) games.set(r.event, (games.get(r.event) ?? 0) + r.profit - roi);
  const g = games.size;
  const se = g > 1 ? (Math.sqrt([...games.values()].reduce((s, v) => s + v * v, 0)) / n) * Math.sqrt(g / (g - 1)) : NaN;
  return { n, games: g, roi, se, predicted: rows.reduce((s, r) => s + r.predicted, 0) / n };
}

/** Bands of predicted return, fixed before either script that uses them was first run. */
export const PICK_BANDS = [0, 0.01, 0.02, 0.03, 0.05, Infinity];
