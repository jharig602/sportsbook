import assert from "node:assert/strict";
import { test } from "node:test";

import { fairAtLine, fairQuotes, type RawQuote } from "./closing-value";
import { summary } from "./clustered-return";
import type { MarginModel } from "./probability";
import { shopSide } from "./shop";

const MODEL = { league: "nfl", games: 100, mean: 0, sd: 13.3, lo: -60, hi: 60, pmf: [] } as unknown as MarginModel;
const spread = (book: string, home: number, homePrice: number, awayPrice: number): RawQuote[] => [
  { book, side: "home", line: home, price: homePrice, observedAt: 1 },
  { book, side: "away", line: -home, price: awayPrice, observedAt: 1 },
];

test("a line everyone has at an even price is a coin flip", () => {
  const q = ["A", "B", "C"].flatMap((b) => spread(b, -3, -110, -110));
  const p = fairAtLine(fairQuotes(q, "spread", "home"), { book: "X", market: "spread", side: "home", line: -3 }, MODEL);
  assert.ok(Math.abs(p! - 0.5) < 1e-9);
});

test("the juice counts: a cheap price on the unpopular side is not an edge", () => {
  // Everyone else charges -130 for home -3, so away +3 is the worse side of the number.
  const q = ["A", "B", "C"].flatMap((b) => spread(b, -3, -130, 110));
  const p = fairAtLine(fairQuotes(q, "spread", "away"), { book: "X", market: "spread", side: "away", line: 3 }, MODEL)!;
  assert.ok(p < 0.46, `${p}`);
  // The Shop called it 50% until 2026-12-24 and saw a profit at +105. It now agrees.
  const shop = shopSide(
    [{ book: "X", market: "spread", side: "away", line: 3, price: 105 }, ...q.filter((x) => x.side === "away").map((x) => ({ ...x, market: "spread" as const, observedAt: undefined, oppositePrice: -130 }))],
    MODEL,
  ).find((r) => r.book === "X")!;
  assert.ok(Math.abs(shop.fairProbability! - p) < 1e-9);
  assert.ok(shop.expectedRoi! < 0);
});

test("a better number is worth more, on every kind of side", () => {
  const s = ["A", "B", "C"].flatMap((b) => spread(b, -3, -110, -110));
  const at = (side: "home" | "away", line: number) => fairAtLine(fairQuotes(s, "spread", side), { book: "X", market: "spread", side, line }, MODEL)!;
  assert.ok(at("home", -2) > 0.52 && at("home", -4) < 0.48);
  assert.ok(at("away", 4) > 0.52 && at("away", 2) < 0.48);
  const t: RawQuote[] = ["A", "B", "C"].flatMap((book) => (["over", "under"] as const).map((side) => ({ book, side, line: 45, price: -110, observedAt: 1 })));
  const tot = (side: "over" | "under", line: number) => fairAtLine(fairQuotes(t, "total", side), { book: "X", market: "total", side, line }, MODEL)!;
  assert.ok(tot("over", 44) > 0.52 && tot("over", 46) < 0.48);
  assert.ok(tot("under", 46) > 0.52 && tot("under", 44) < 0.48);
});

test("the pick's own book never counts, and too few others means no answer", () => {
  const q = [...spread("A", -3, -110, -110), ...spread("B", -3, -110, -110), ...spread("X", -7, -110, -110)];
  const pick = { book: "X", market: "spread" as const, side: "home" as const, line: -3 };
  assert.equal(fairAtLine(fairQuotes(q, "spread", "home"), pick, MODEL), null);
  const p = fairAtLine(fairQuotes([...q, ...spread("C", -3, -110, -110)], "spread", "home"), pick, MODEL)!;
  assert.ok(Math.abs(p - 0.5) < 1e-9);
});

test("a book missing a price, or quoting two different numbers, is left out", () => {
  const q: RawQuote[] = [
    { book: "A", side: "home", line: null, price: -150, observedAt: 1 },
    { book: "B", side: "home", line: null, price: -150, observedAt: 5 },
    { book: "B", side: "away", line: null, price: 130, observedAt: 3 },
  ];
  const fair = fairQuotes(q, "moneyline", "home");
  assert.deepEqual(fair.map((f) => [f.book, f.observedAt]), [["B", 3]]);
  assert.ok(Math.abs(fair[0].fair - 0.6 / (0.6 + 1 / 2.3)) < 1e-9);
  const split: RawQuote[] = [
    { book: "A", side: "home", line: -3, price: -110, observedAt: 1 },
    { book: "A", side: "away", line: 3.5, price: -110, observedAt: 1 },
  ];
  assert.equal(fairQuotes(split, "spread", "home").length, 0);
});

test("copies of one game do not shrink the error bar", () => {
  const once = Array.from({ length: 40 }, (_, i) => ({ event: `${i}`, profit: i % 2 ? 0.9 : -1, predicted: 0 }));
  const thrice = [...once, ...once, ...once];
  assert.ok(Math.abs(summary(once)!.se - summary(thrice)!.se) < 1e-9);
});
