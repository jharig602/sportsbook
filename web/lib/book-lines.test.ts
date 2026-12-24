import assert from "node:assert/strict";
import { test } from "node:test";

import { quotesForGame, type BookLineRow } from "./book-lines.ts";
import { shopAll } from "./shop.ts";
import type { MarginModel } from "./probability.ts";
import type { Game } from "./types.ts";

const NFL: MarginModel = { league: "nfl", games: 291, mean: 0.35, sd: 12.32, pmf: {} };

const GAME: Game = {
  eventId: "401",
  league: "nfl",
  commenceTime: "2026-09-13T17:00:00Z",
  homeTeam: "Houston Texans",
  awayTeam: "Chicago Bears",
  homeTeamId: "34",
  awayTeamId: "3",
  lastObserved: "2026-09-12T12:00:00Z",
  spread: { home: { line: -1.5, price: 102 }, away: { line: 1.5, price: -122 } },
  total: { over: { line: 44.5, price: -110 }, under: { line: 44.5, price: -110 } },
  moneyline: { home: { line: null, price: -125 }, away: { line: null, price: 105 } },
};

function row(over: Partial<BookLineRow>): BookLineRow {
  return {
    quote_id: "q1",
    observed_at: "2026-09-12T13:00:00Z",
    league: "nfl",
    event_id: "401",
    book: "BetMGM",
    market: "spread",
    side: "home",
    line: -1,
    price: -110,
    source: "manual",
    note: null,
    ...over,
  } as BookLineRow;
}

/**
 * The moment every fixture here was observed at.
 *
 * Passed explicitly because `quotesForGame` defaults `now` to the real clock and marks
 * anything past the freshness window stale. Tests that relied on the default passed for
 * thirty hours after the fixtures were written and then failed forever, with no code
 * change behind it -- the same time bomb the Python fixtures carried. Anything that
 * reads freshness or consensus gets this, not the wall clock.
 */
const FIXTURE_NOW = new Date("2026-09-12T13:00:00Z");

test("the board's own book is derived, not stored", () => {
  const quotes = quotesForGame(GAME, []);
  const books = new Set(quotes.map((q) => q.book));
  assert.deepEqual([...books], ["DraftKings"]);
  // Six quotes: two sides each of spread, total and moneyline.
  assert.equal(quotes.length, 6);
});

test("the opposite price is attached so each quote can be de-vigged", () => {
  const quotes = quotesForGame(GAME, []);
  const homeSpread = quotes.find((q) => q.market === "spread" && q.side === "home")!;
  assert.equal(homeSpread.price, 102);
  assert.equal(homeSpread.oppositePrice, -122);
});

test("a moneyline carries no line, only a price", () => {
  const quotes = quotesForGame(GAME, []);
  const ml = quotes.find((q) => q.market === "moneyline" && q.side === "home")!;
  assert.equal(ml.line, null);
  assert.equal(ml.price, -125);
});

test("a stored book joins the comparison", () => {
  const quotes = quotesForGame(GAME, [row({}), row({ quote_id: "q2", side: "away", line: 1 })], "DraftKings", FIXTURE_NOW);
  assert.equal(quotes.filter((q) => q.book === "BetMGM").length, 2);
  const mgm = quotes.find((q) => q.book === "BetMGM" && q.side === "home")!;
  assert.equal(mgm.line, -1);
  assert.equal(mgm.oppositePrice, -110);
});

test("a stored row claiming to be the feed's book cannot shadow the snapshot", () => {
  // Otherwise DraftKings would be compared against DraftKings, whose gap is zero by
  // construction, and the real book's number would vanish from the board.
  const quotes = quotesForGame(GAME, [row({ book: "DraftKings", line: -7 })]);
  const dk = quotes.filter((q) => q.book === "DraftKings" && q.market === "spread" && q.side === "home");
  assert.equal(dk.length, 1);
  assert.equal(dk[0].line, -1.5, "the snapshot wins");
});

test("the real case end to end: DK -1.5 juiced against MGM -1", () => {
  // The line the user actually checked by hand. DK posts -1.5 but charges +102/-122
  // for it; MGM posts -1 at -110. The gap is half a point of posted line.
  const rows = shopAll(quotesForGame(GAME, [row({}), row({ quote_id: "q2", side: "away", line: 1 })], "DraftKings", FIXTURE_NOW), NFL);
  const mgm = rows.find((r) => r.book === "BetMGM" && r.market === "spread" && r.side === "home")!;
  assert.equal(mgm.consensusLine, -1.5);
  assert.equal(mgm.advantagePoints, 0.5);
  // Half a point is real and in MGM's favour, but DK's +102 is already paying for it: DK
  // makes home -1.5 a 47.4% bet, so MGM's -1 is about 49%, and worse than an even line at
  // -110. Counting DK's number as a coin flip had this at -1.5%.
  assert.ok(Math.abs(mgm.fairProbability! - 0.49) < 0.002, `${mgm.fairProbability}`);
  assert.ok(mgm.expectedRoi! < -0.05);
  // The side worth having at MGM is the one DK charges -122 for.
  const away = rows.find((r) => r.book === "BetMGM" && r.market === "spread" && r.side === "away")!;
  assert.ok(away.expectedRoi! > -0.035 && away.expectedRoi! < 0);
});

test("a genuinely stale second book shows up as positive return", () => {
  const rows = shopAll(
    quotesForGame(GAME, [
      row({ line: 0.5, price: -110 }),
      row({ quote_id: "q2", side: "away", line: -0.5, price: -110 }),
    ], "DraftKings", FIXTURE_NOW),
    NFL,
  );
  const mgm = rows.find((r) => r.book === "BetMGM" && r.market === "spread" && r.side === "home")!;
  assert.equal(mgm.advantagePoints, 2);
  assert.ok(mgm.expectedRoi! > 0);
  // And the board's ranking puts it first without being told to.
  assert.equal(rows[0].book, "BetMGM");
});

test("two sides of different numbers are not paired", () => {
  // Home -1 and away +1.5 are different bets, so their prices do not add up to a margin.
  const [home] = quotesForGame(undefined, [row({}), row({ quote_id: "q2", side: "away", line: 1.5 })], "DraftKings", FIXTURE_NOW);
  assert.equal(home.oppositePrice, null);
  const [paired] = quotesForGame(undefined, [row({}), row({ quote_id: "q2", side: "away", line: 1 })], "DraftKings", FIXTURE_NOW);
  assert.equal(paired.oppositePrice, -110);
});

test("a missing game still prices stored books against each other", () => {
  const rows = shopAll(
    quotesForGame(undefined, [
      row({ book: "BetMGM", line: -1 }),
      row({ quote_id: "q2", book: "Caesars", line: -3 }),
    ], "DraftKings", FIXTURE_NOW),
    NFL,
  );
  assert.equal(rows.length, 2);
  assert.equal(rows.find((r) => r.book === "BetMGM")!.advantagePoints, 2);
});

test("sides with neither line nor price are skipped, not quoted as null", () => {
  const bare: Game = { ...GAME, total: { over: { line: null, price: null } }, moneyline: {} };
  const quotes = quotesForGame(bare, []);
  assert.equal(quotes.length, 2);
  assert.ok(quotes.every((q) => q.market === "spread"));
});

// --- staleness -------------------------------------------------------------------

test("a quote older than the freshness window is marked stale", () => {
  const old = row({ observed_at: "2026-09-10T12:00:00Z" });
  const quotes = quotesForGame(GAME, [old], "DraftKings", new Date("2026-09-12T13:00:00Z"));
  assert.equal(quotes.find((q) => q.book === "BetMGM")!.stale, true);
  assert.equal(quotes.find((q) => q.book === "DraftKings")!.stale, false);
});

test("a stale quote is kept out of the consensus", () => {
  // Two books disagree by 2 points, but MGM's number is two days old. Pricing it as a
  // live disagreement would report an edge that is really just elapsed time.
  const stale = [
    row({ observed_at: "2026-09-10T12:00:00Z", line: 0.5 }),
    row({ quote_id: "q2", observed_at: "2026-09-10T12:00:00Z", side: "away", line: -0.5 }),
  ];
  const rows = shopAll(
    quotesForGame(GAME, stale, "DraftKings", new Date("2026-09-12T13:00:00Z")),
    NFL,
  );
  const mgm = rows.find((r) => r.book === "BetMGM" && r.market === "spread" && r.side === "home")!;
  assert.equal(mgm.stale, true);
  assert.equal(mgm.expectedRoi, null, "a stale quote is not priced");

  // And DraftKings is back to standing alone, rather than being handed a phantom rival.
  const dk = rows.find((r) => r.book === "DraftKings" && r.market === "spread" && r.side === "home")!;
  assert.equal(dk.booksCompared, 0);
});

test("a stale quote is still returned so the page can say a book was checked", () => {
  const quotes = quotesForGame(
    GAME,
    [row({ observed_at: "2026-09-01T12:00:00Z" })],
    "DraftKings",
    new Date("2026-09-12T13:00:00Z"),
  );
  assert.ok(quotes.some((q) => q.book === "BetMGM"));
});

test("a fresh quote is unaffected", () => {
  const rows = shopAll(
    quotesForGame(
      GAME,
      [row({ observed_at: "2026-09-12T12:30:00Z", line: 0.5 }),
       row({ quote_id: "q2", observed_at: "2026-09-12T12:30:00Z", side: "away", line: -0.5 })],
      "DraftKings",
      new Date("2026-09-12T13:00:00Z"),
    ),
    NFL,
  );
  const mgm = rows.find((r) => r.book === "BetMGM" && r.market === "spread" && r.side === "home")!;
  assert.equal(mgm.stale, false);
  assert.ok(mgm.expectedRoi! > 0);
});
