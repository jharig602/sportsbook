/**
 * Do bigger line-shopping edges do better?
 *
 * The Record page says what every positive edge returned. It does not say whether being
 * pickier helps, which is the thing you can act on. Two samples answer it differently:
 *
 *   - **picks**: what the rule said to bet, seen live, by predicted return. This is the
 *     money question, on a sample picked for looking good.
 *   - **census**: every priced line, good and bad, by measured edge. This is the honest
 *     test of whether the edge means anything (`edge-calibration.ts` says why).
 *
 * The bands were fixed before the first run. Errors are clustered by game, because a side,
 * its total and its moneyline are not three separate results.
 *
 * Read-only. Prints counts and averages only: no teams, no prices (public Actions logs).
 * Env: DATABASE_URL.
 */
import { listCensus } from "../lib/census";
import { calibrate, collapseCensus, gradeCensus } from "../lib/edge-calibration";
import { profitPerDollar } from "../lib/profit-boost";
import { collapseByOutcome } from "../lib/shop-record";
import type { ShopGrade } from "../lib/types";

export interface Result {
  event: string;
  /** Per $1: the payout on a win, -1 on a loss, 0 on a push. */
  profit: number;
  predicted: number;
}

/** Return per $1, with a standard error that treats each game as one draw. */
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

function print(label: string, rows: Result[]) {
  const s = summary(rows);
  if (!s) return;
  const pc = (v: number) => `${v >= 0 ? "+" : ""}${(100 * v).toFixed(1)}%`;
  console.log(`${label.padEnd(26)} n=${String(s.n).padStart(6)} games=${String(s.games).padStart(5)}  returned ${pc(s.roi).padStart(7)} ±${(196 * s.se).toFixed(1)}  predicted ${pc(s.predicted)}`);
}

export const PICK_BANDS = [0, 0.01, 0.02, 0.03, 0.05, Infinity];
export const EDGE_BANDS = [-Infinity, -4, -2, 0, 1, 2, 3, Infinity];

async function main(url: string) {
  const { Pool } = await import("pg");
  const db = new Pool({ connectionString: url, ssl: { rejectUnauthorized: false }, max: 2 });
  const grades = (await db.query(`
    SELECT g.*, COALESCE(p.replayed, FALSE) AS replayed, p.event_id, p.book
      FROM shop_grades g LEFT JOIN shop_picks p USING (pick_id)
     WHERE g.rule_version_id = (SELECT rule_version_id FROM active_rule WHERE id = 1)`)).rows as ShopGrade[];
  const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));
  const clean = grades.map((g) => ({ ...g, price: num(g.price), line: num(g.line), fair_probability: Number(g.fair_probability), expected_roi: num(g.expected_roi) }));
  for (const [label, rows] of [["live", clean.filter((g) => !g.replayed)], ["replayed", clean.filter((g) => g.replayed)]] as const) {
    const results: Result[] = collapseByOutcome(rows).filter((r) => r.expected_roi !== null).map((r) => ({
      event: r.eventId ?? r.key,
      profit: r.result_push || r.result_covered === null ? 0 : r.result_covered ? r.profit : -1,
      predicted: r.expected_roi as number,
    }));
    console.log(`\nPICKS, ${label}`);
    print("all", results);
    if (label === "live") for (let i = 0; i + 1 < PICK_BANDS.length; i += 1) {
      const [lo, hi] = [PICK_BANDS[i], PICK_BANDS[i + 1]];
      print(`predicted ${lo * 100}% to ${hi === Infinity ? "any" : `${hi * 100}%`}`, results.filter((r) => r.predicted >= lo && r.predicted < hi));
    }
  }

  const scores = new Map((await db.query("SELECT event_id, home_score, away_score FROM game_results WHERE completed = TRUE")).rows
    .map((r: Record<string, unknown>) => [String(r.event_id), { home_score: Number(r.home_score), away_score: Number(r.away_score) }]));
  const graded = collapseCensus(gradeCensus(await listCensus(), scores)).filter((r) => Number.isFinite(profitPerDollar(r.price)) && r.edge_points !== null);
  for (const [label, rows] of [["every priced line", graded], ["enough books to compare", graded.filter((r) => !r.thin_consensus)]] as const) {
    console.log(`\nCENSUS, ${label}`);
    const as = (list: typeof rows): Result[] => list.map((r) => {
      const b = profitPerDollar(r.price);
      return { event: r.event_id, profit: r.covered === null ? 0 : r.covered ? b : -1, predicted: r.fair_probability * (1 + b) - 1 };
    });
    print("all", as(rows));
    for (let i = 0; i + 1 < EDGE_BANDS.length; i += 1) {
      const [lo, hi] = [EDGE_BANDS[i], EDGE_BANDS[i + 1]];
      print(`edge ${lo} to ${hi} pts`, as(rows.filter((r) => (r.edge_points as number) >= lo && (r.edge_points as number) < hi)));
    }
    const c = calibrate(rows);
    console.log(`share of a measured edge that is real: ${c.slope?.toFixed(2)} ±${((c.slopeSe ?? NaN) * 1.96).toFixed(2)} (1 = all of it, 0 = none; error not clustered by game)`);
  }
  await db.end();
}

if (process.env.DATABASE_URL) {
  main(process.env.DATABASE_URL).then(() => process.exit(0), (error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
