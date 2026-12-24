/**
 * Which version of the line-shopping math a pick was made under.
 *
 * Its own stamp, not the pipeline's `active_rule`: that one names the line-MOVE thresholds,
 * and sharing it meant a change to either rule would have reset the other's record.
 *
 * Bump this whenever `shopSide` would give a different answer for the same prices. Old
 * picks and grades stay under their old stamp and are never pooled with new ones.
 *
 * - before 2026-12-24 -- the pipeline's rule id. The other books' middle line counted as a
 *   coin flip whatever they charged for it.
 * - `shop-juice-1` -- each book's own two prices set its probability, and a total uses the
 *   league's spread of results rather than a blowout's. Live for about an hour.
 * - `shop-keys-1` -- and a spread moves across 3 and 7 at what those margins are worth
 *   (`key-numbers.ts`).
 *
 * Every id starts with `shop-`, which is how `before` tells them from the pipeline's.
 */
export const SHOP_RULE_VERSION = "shop-keys-1";

/**
 * SQL for the version to read: the current one, or the one from before the shop had its own.
 *
 * `before` is looked up rather than written down, because the old id is a hash of settings
 * that belong to another rule.
 */
export function shopRuleSql(which: "now" | "before" = "now"): string {
  return which === "now"
    ? `'${SHOP_RULE_VERSION}'`
    : `(SELECT rule_version_id FROM shop_picks WHERE rule_version_id NOT LIKE 'shop-%'
         ORDER BY observed_at DESC LIMIT 1)`;
}

/** What a good price has been worth, wherever one is shown. See `scripts/closing-value.ts`. */
export const PRICE_NOT_PROFIT =
  "A good price, not a proven profit: this season's picks were worth about 0.5% less than they cost by kickoff.";

/** "priced 3.2% better than fair". The price alone, before any learned correction. */
export function vsFair(roi: number): string {
  return `priced ${Math.abs(roi * 100).toFixed(1)}% ${roi >= 0 ? "better" : "worse"} than fair`;
}
