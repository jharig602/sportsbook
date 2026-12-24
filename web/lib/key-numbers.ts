/**
 * Moving a spread across the margins games actually land on.
 *
 * Football scores in threes and sevens. With a spread of about 3 the favourite wins by
 * exactly 3 in 6.4% of NFL games and 6.8% of college ones, where a smooth curve says 3.1%
 * and 2.6%. So +3 against +2.5 is worth about twice what +5 against +4.5 is, and pricing
 * every half point alike makes the cheap side of a 3 look like a bargain.
 *
 * The weights were fitted on the older half of seven seasons and checked on the newer half,
 * where they called the 3 at 6.6% and 6.4% (`scripts/key-numbers.ts`).
 */
import config from "../config/key-numbers.json";

import type { MarginModel } from "./probability";
import { sdForSpread } from "./probability";

const WEIGHTS = config as unknown as Record<string, { weights: number[] } | undefined>;

/** Chance the side's margin is exactly `margin`, when the market has it at `-line`. */
export function marginChance(model: MarginModel, line: number, margin: number): number {
  if (!Number.isInteger(margin)) return 0;
  const sd = sdForSpread(model, line);
  if (!(sd > 0)) return 0;
  const z = (margin + line) / sd;
  const smooth = Math.exp((-z * z) / 2) / (sd * Math.sqrt(2 * Math.PI));
  return smooth * (WEIGHTS[model.league]?.weights[Math.abs(margin)] ?? 1);
}

/**
 * A side's chance of covering `to`, from its chance of covering `from`.
 *
 * Both chances leave pushes out, as a price does. A side covers when margin + line > 0, so
 * a better line turns some losses into pushes and some pushes into wins, one margin at a
 * time.
 */
export function moveSpread(fair: number, from: number, to: number, model: MarginModel): number {
  if (from === to) return fair;
  const decided = 1 - marginChance(model, from, -from);
  let win = fair * decided;
  let lose = (1 - fair) * decided;
  const [low, high] = to > from ? [from, to] : [to, from];
  const sign = to > from ? 1 : -1;
  for (let margin = Math.ceil(-high); margin <= -low; margin += 1) {
    const chance = marginChance(model, from, margin);
    // At the better line this margin wins unless it pushes; at the worse one it loses
    // unless it pushes.
    if (margin > -high) win += sign * chance;
    if (margin < -low) lose -= sign * chance;
  }
  return win / (win + lose);
}
