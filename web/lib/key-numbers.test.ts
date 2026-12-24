import assert from "node:assert/strict";
import { test } from "node:test";

import { marginChance, moveSpread } from "./key-numbers";
import type { MarginModel } from "./probability";
import { shopSide, type BookQuote } from "./shop";

const NFL = { league: "nfl", games: 2215, mean: 0, sd: 12.74, lo: -60, hi: 60, pmf: {} } as MarginModel;
const CFB = { ...NFL, league: "ncaaf", sd: 15.43 } as MarginModel;

test("3 is the number football lands on", () => {
  // Measured: 6.4% in the NFL and 6.8% in college, on games the fit never saw.
  assert.ok(Math.abs(marginChance(NFL, -3, 3) - 0.072) < 0.01);
  assert.ok(Math.abs(marginChance(CFB, -3, 3) - 0.068) < 0.01);
  assert.ok(marginChance(NFL, -3, 3) > 2 * marginChance(NFL, -5, 5));
  assert.equal(marginChance(NFL, -3.5, 3.5), 0);
});

test("the half point at 3 is worth about twice the one at 5, from either side", () => {
  const at3 = moveSpread(0.5, 2.5, 3, NFL) - 0.5;
  const at5 = moveSpread(0.5, 4.5, 5, NFL) - 0.5;
  assert.ok(at3 > 2 * at5, `${at3} ${at5}`);
  const dog = moveSpread(0.5, 3, 2.5, NFL);
  const favourite = moveSpread(0.5, -3, -3.5, NFL);
  assert.ok(Math.abs(dog - favourite) < 1e-9, "losing the 3 costs both sides the same");
  assert.ok(dog < 0.47);
});

test("a better line never hurts, a round trip comes back, and the two sides sum to one", () => {
  for (const model of [NFL, CFB]) {
    let last = 0;
    for (let line = -10; line <= 10; line += 0.5) {
      const p = moveSpread(0.5, 0.5, line, model);
      assert.ok(p >= last, `${line}`);
      last = p;
    }
    for (const [from, to] of [[-3, -2.5], [2.5, 3.5], [7, 6], [-6.5, -7.5]]) {
      const there = moveSpread(0.48, from, to, model);
      assert.ok(Math.abs(moveSpread(there, to, from, model) - 0.48) < 0.004);
      assert.ok(Math.abs(there + moveSpread(0.52, -from, -to, model) - 1) < 1e-9);
    }
  }
});

test("the live case: +2.5 at a nice price is not a bargain when everyone else has +3", () => {
  // Titans +2.5 (+111), 2026-12-24, against eight books at +3 (about -116). A flat price
  // per half point called it 5.1% better than fair and put it top of the board.
  const others = ["A", "B", "C", "D"].map((book): BookQuote => ({ book, market: "spread", side: "away", line: 3, price: -116, oppositePrice: -104 }));
  const row = shopSide([{ book: "X", market: "spread", side: "away", line: 2.5, price: 111, oppositePrice: -121 }, ...others], NFL).find((r) => r.book === "X")!;
  assert.ok(row.expectedRoi! < 0.02, `${row.expectedRoi}`);
});

test("a league with no measured margins falls back to a smooth curve", () => {
  const other = { ...NFL, league: "xfl" } as MarginModel;
  assert.ok(Math.abs(marginChance(other, -3, 3) - 1 / (12.74 * Math.sqrt(2 * Math.PI))) < 1e-9);
});
