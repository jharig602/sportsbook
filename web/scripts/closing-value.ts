/**
 * Did the line-shopping picks beat the last price before kickoff?
 *
 * The rules were fixed before the first run:
 *
 *   - **The close** is each OTHER book's last price in the 12 hours before kickoff, seen
 *     after the pick was made. At least three books, or the pick is not tested.
 *   - **The value** is what $1 on the pick was worth at that close (`closing-value.ts`,
 *     which counts the juice).
 *   - **The control** is the same sum over every line the app priced, good and bad. Those
 *     have a known result, so if the method is sound it lands near it.
 *
 * Read-only. Prints counts and averages only: no teams, no prices (public Actions logs).
 * Env: DATABASE_URL.
 */
import { fairAtLine, fairQuotes, type RawQuote } from "../lib/closing-value";
import { PICK_BANDS, summary } from "../lib/clustered-return";
import { fairAt } from "../lib/kalshi";
import { kalshiHistory } from "../lib/kalshi-db";
import type { MarginModel } from "../lib/probability";
import { expectedRoi } from "../lib/shop";
import { shopRuleSql } from "../lib/shop-rule";
import { didWin, type Score } from "../lib/settle";
import type { Market, Side } from "../lib/types";

/* eslint-disable @typescript-eslint/no-explicit-any */

/** RULE=before measures the math used until 2026-12-24, which is what the notes quote. */
const RULE = process.env.RULE === "before" ? "before" : "now";
const CLOSE_HOURS = 12;
const HOUR = 3_600_000;

/** Every book's prices in one shape. DraftKings comes from the board, not the feed. */
const QUOTES = `
  SELECT event_id, book, market, side, line, price, observed_at FROM book_lines
   WHERE source = 'oddsapi' AND book <> 'DraftKings'
  UNION ALL
  SELECT event_id, 'DraftKings', market, side, line, price, observed_at FROM odds_snapshots
   WHERE observation_kind = 'pregame_observation' AND market IN ('spread', 'total', 'moneyline')`;

const PICKS = `
  SELECT p.event_id, p.league, p.book, p.market, p.side, p.line, p.price, p.expected_roi, p.observed_at
    FROM shop_picks p JOIN shop_grades g USING (pick_id)
   WHERE NOT p.replayed AND p.price IS NOT NULL
     AND g.rule_version_id = ${shopRuleSql(RULE)}`;

const CENSUS = `
  SELECT event_id, league, book, market, side, line, price, expected_roi, observed_at FROM line_census
   WHERE rule_version_id = ${shopRuleSql(RULE)}`;

interface Offer {
  event: string; league: string; book: string; market: Market; side: Side;
  line: number | null; price: number; predicted: number; at: number;
}

interface Row {
  event: string; league: string; market: Market; predicted: number;
  /** The same sum on the prices at the moment of the pick. */
  then: number | null;
  close: number;
  actual: number;
  hours: number;
}

const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));
const time = (v: unknown) => new Date(v as string).getTime();
const mean = (v: number[]) => v.reduce((a, b) => a + b, 0) / v.length;
const pc = (v: number) => `${v >= 0 ? "+" : ""}${(100 * v).toFixed(1)}%`;

const offer = (r: any): Offer => ({
  event: String(r.event_id), league: r.league, book: r.book, market: r.market, side: r.side,
  line: num(r.line), price: Number(r.price), predicted: Number(r.expected_roi ?? NaN), at: time(r.observed_at),
});

function group(rows: any[], key: (r: any) => string): Map<string, RawQuote[]> {
  const out = new Map<string, RawQuote[]>();
  for (const r of rows) {
    const k = key(r);
    const q: RawQuote = { book: r.book, side: r.side, line: num(r.line), price: num(r.price), observedAt: time(r.observed_at) };
    const bucket = out.get(k);
    if (bucket) bucket.push(q); else out.set(k, [q]);
  }
  return out;
}

/** One row per game, market, side and line: several books on one number is one result. */
function collapse(rows: Array<Row & { key: string }>): Row[] {
  const groups = new Map<string, Row[]>();
  for (const r of rows) groups.set(r.key, [...(groups.get(r.key) ?? []), r]);
  return [...groups.values()].map((g) => ({
    ...g[0],
    predicted: mean(g.map((r) => r.predicted)),
    then: g.every((r) => r.then !== null) ? mean(g.map((r) => r.then as number)) : null,
    close: mean(g.map((r) => r.close)),
    actual: mean(g.map((r) => r.actual)),
  }));
}

function print(label: string, rows: Row[]) {
  const close = summary(rows.map((r) => ({ event: r.event, profit: r.close, predicted: r.predicted })));
  if (!close) return;
  const actual = summary(rows.map((r) => ({ event: r.event, profit: r.actual, predicted: 0 })))!;
  const then = rows.filter((r) => r.then !== null).map((r) => r.then as number);
  console.log(
    `${label.padEnd(24)} n=${String(close.n).padStart(5)} games=${String(close.games).padStart(4)}` +
    `  app said ${pc(close.predicted).padStart(6)}  then ${(then.length ? pc(mean(then)) : "-").padStart(6)}` +
    `  AT CLOSE ${pc(close.roi).padStart(6)} ±${(196 * close.se).toFixed(1)}  won ${pc(actual.roi).padStart(6)} ±${(196 * actual.se).toFixed(1)}` +
    `  worth more than it cost: ${Math.round(100 * mean(rows.map((r) => (r.close > 0 ? 1 : 0))))}%`,
  );
}

async function main(url: string) {
  const { Pool } = await import("pg");
  const db = new Pool({ connectionString: url, ssl: { rejectUnauthorized: false }, max: 4 });
  const q = async (sql: string) => (await db.query(sql)).rows as any[];
  const [pickRows, censusRows, modelRows, scoreRows, closeRows, thenRows] = await Promise.all([
    q(PICKS), q(CENSUS),
    q("SELECT league, games, mean, sd, lo, hi, pmf_json, buckets_json FROM margin_models"),
    q("SELECT event_id, commence_time, home_score, away_score FROM game_results WHERE completed"),
    q(`WITH quotes AS (${QUOTES})
       SELECT DISTINCT ON (q.event_id, q.market, q.book, q.side) q.*
         FROM game_results g JOIN quotes q USING (event_id)
        WHERE g.completed AND q.observed_at < g.commence_time
          AND q.observed_at >= g.commence_time - INTERVAL '${CLOSE_HOURS} hours'
        ORDER BY q.event_id, q.market, q.book, q.side, q.observed_at DESC`),
    q(`WITH quotes AS (${QUOTES}), picks AS (SELECT DISTINCT event_id, market, observed_at AS at FROM (${PICKS}) x)
       SELECT DISTINCT ON (q.event_id, q.market, p.at, q.book, q.side) q.*, p.at
         FROM picks p JOIN quotes q ON q.event_id = p.event_id AND q.market = p.market
          AND q.observed_at <= p.at AND q.observed_at > p.at - INTERVAL '30 hours'
        ORDER BY q.event_id, q.market, p.at, q.book, q.side, q.observed_at DESC`),
  ]);

  const models: Record<string, MarginModel> = {};
  for (const m of modelRows) {
    models[m.league] = { league: m.league, games: Number(m.games), mean: Number(m.mean), sd: Number(m.sd), lo: Number(m.lo), hi: Number(m.hi), pmf: JSON.parse(m.pmf_json), buckets: m.buckets_json ? JSON.parse(m.buckets_json) : null } as MarginModel;
  }
  const scores = new Map<string, Score & { kickoff: number }>(scoreRows.map((r) => [String(r.event_id), { home_score: Number(r.home_score), away_score: Number(r.away_score), kickoff: time(r.commence_time) }]));
  const closing = group(closeRows, (r) => `${r.event_id}|${r.market}`);
  const before = group(thenRows, (r) => `${r.event_id}|${r.market}|${time(r.at)}`);

  function value(offers: Offer[]) {
    const rows: Array<Row & { key: string }> = [];
    let unplayed = 0;
    let untested = 0;
    for (const o of offers) {
      const score = scores.get(o.event);
      if (!score || !Number.isFinite(o.predicted)) { unplayed += 1; continue; }
      const later = fairQuotes(closing.get(`${o.event}|${o.market}`) ?? [], o.market, o.side).filter((f) => f.observedAt > o.at);
      const p = fairAtLine(later, o, models[o.league] ?? null);
      if (p === null) { untested += 1; continue; }
      const old = fairAtLine(fairQuotes(before.get(`${o.event}|${o.market}|${o.at}`) ?? [], o.market, o.side), o, models[o.league] ?? null);
      const won = didWin({ market: o.market, side: o.side, line: o.line } as never, score);
      rows.push({
        key: `${o.event}|${o.market}|${o.side}|${o.line ?? ""}`,
        event: o.event, league: o.league, market: o.market, predicted: o.predicted,
        then: old === null ? null : expectedRoi(old, o.price),
        close: expectedRoi(p, o.price),
        actual: won === null ? 0 : won ? expectedRoi(1, o.price) : -1,
        hours: (score.kickoff - Math.max(...later.map((f) => f.observedAt))) / HOUR,
      });
    }
    return { rows: collapse(rows), offers: offers.length, unplayed, untested };
  }

  const offers = pickRows.map(offer);
  const picks = value(offers);
  const hours = picks.rows.map((r) => r.hours).sort((a, b) => a - b);
  const at = (f: number) => hours[Math.floor(f * (hours.length - 1))]?.toFixed(1);
  console.log(`PICKS: ${picks.offers} recorded live, ${picks.unplayed} without a result, ${picks.untested} with no later price from three books, ${picks.rows.length} separate results tested`);
  console.log(`last price seen before kickoff, hours: quarter within ${at(0.25)}, half within ${at(0.5)}, three quarters within ${at(0.75)}\n`);
  print("all picks", picks.rows);
  print("close within 4 hours", picks.rows.filter((r) => r.hours <= 4));
  for (let i = 0; i + 1 < PICK_BANDS.length; i += 1) {
    const [lo, hi] = [PICK_BANDS[i], PICK_BANDS[i + 1]];
    print(`said ${lo * 100}% to ${hi === Infinity ? "any" : `${hi * 100}%`}`, picks.rows.filter((r) => r.predicted >= lo && r.predicted < hi));
  }
  console.log("");
  for (const league of ["nfl", "ncaaf"]) for (const market of ["spread", "total", "moneyline"]) {
    print(`${league} ${market}`, picks.rows.filter((r) => r.league === league && r.market === market));
  }

  console.log("\nIS THE METHOD SOUND?");
  const control = value(censusRows.map(offer));
  print("every priced line", control.rows);
  print("  app said no", control.rows.filter((r) => r.predicted < 0));
  print("  app said yes", control.rows.filter((r) => r.predicted >= 0));
  print("picks the close liked", picks.rows.filter((r) => r.close > 0));
  print("picks it did not", picks.rows.filter((r) => r.close <= 0));

  // A second referee, with no bookmaker margin: moneylines only, and only since October.
  const ml = offers.filter((o) => o.market === "moneyline" && scores.has(o.event));
  const history = await kalshiHistory([...new Set(ml.map((o) => o.event))]);
  const exchange: Array<Row & { key: string }> = [];
  for (const o of ml) {
    const score = scores.get(o.event)!;
    const seen = (history.get(o.event) ?? []).filter((s) => {
      const t = Date.parse(s.observedAt);
      return t > o.at && t < score.kickoff && t >= score.kickoff - CLOSE_HOURS * HOUR;
    });
    const p = fairAt(seen, o.side as "home" | "away", new Date(score.kickoff).toISOString());
    if (p === null) continue;
    const won = didWin({ market: o.market, side: o.side, line: null } as never, score);
    exchange.push({ key: `${o.event}|${o.side}`, event: o.event, league: o.league, market: o.market, predicted: o.predicted, then: null, close: expectedRoi(p, o.price), actual: won === null ? 0 : won ? expectedRoi(1, o.price) : -1, hours: 0 });
  }
  console.log("");
  print("moneylines vs Kalshi", collapse(exchange));
  await db.end();
}

const url = process.env.DATABASE_URL;
if (!url) {
  console.error("DATABASE_URL is not set.");
  process.exit(1);
}
main(url).then(() => process.exit(0), (error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
