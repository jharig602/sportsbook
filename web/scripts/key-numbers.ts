/**
 * How much likelier is a football game to end on each margin than a smooth curve says?
 *
 * Football scores in threes and sevens, so games land on 3, 7 and 10 far more often than on
 * 5 or 9. For each league this counts final margins against what a normal curve centred on
 * each game's closing spread would give, and prints the ratio per margin for
 * `web/config/key-numbers.json`.
 *
 * It also fits on the older half of the games and checks the newer half: how often spreads
 * of 3, 7 and so on really pushed, against both answers.
 *
 * Read-only. Prints counts and averages only. Env: DATABASE_URL.
 */
import { normalCdf } from "../lib/probability";

const TOP = 28;
/** Games' worth of "no key numbers" mixed in, so a thin margin stays near 1. */
const PRIOR = 15;

interface Row { margin: number; spread: number }

const cell = (k: number, centre: number, sd: number) => normalCdf((k + 0.5 - centre) / sd) - normalCdf((k - 0.5 - centre) / sd);

export function fitWeights(rows: Row[], sd: number): number[] {
  return Array.from({ length: TOP + 1 }, (_, k) => {
    const seen = rows.filter((r) => Math.abs(r.margin) === k).length;
    const smooth = rows.reduce((s, r) => s + cell(k, -r.spread, sd) + (k === 0 ? 0 : cell(-k, -r.spread, sd)), 0);
    return (seen + PRIOR) / (smooth + PRIOR);
  });
}

async function main(url: string) {
  const { Pool } = await import("pg");
  const db = new Pool({ connectionString: url, ssl: { rejectUnauthorized: false }, max: 2 });
  const { rows } = await db.query(`
    SELECT r.league, r.home_score - r.away_score AS margin, h.home_spread AS spread, r.commence_time
      FROM historical_lines h JOIN game_results r USING (event_id)
     WHERE r.completed AND h.home_spread IS NOT NULL
     ORDER BY r.commence_time`);
  const models = new Map((await db.query("SELECT league, sd FROM margin_models")).rows.map((m) => [m.league as string, Number(m.sd)]));
  const config: Record<string, { games: number; weights: number[] }> = {};
  for (const league of ["nfl", "ncaaf"]) {
    const sd = models.get(league)!;
    const games: Row[] = rows.filter((r) => r.league === league).map((r) => ({ margin: Number(r.margin), spread: Number(r.spread) }));
    config[league] = { games: games.length, weights: fitWeights(games, sd).map((w) => Number(w.toFixed(2))) };
    const half = Math.floor(games.length / 2);
    const old = fitWeights(games.slice(0, half), sd);
    const later = games.slice(half);
    console.log(`\n${league}: ${games.length} games, sd ${sd.toFixed(2)}. Checked on the newer ${later.length}:`);
    let smoothLog = 0;
    let keyLog = 0;
    for (const g of later) {
      const k = Math.abs(g.margin);
      if (k > TOP) continue;
      const p = cell(g.margin, -g.spread, sd);
      smoothLog += Math.log(p);
      keyLog += Math.log(p * old[k]);
    }
    console.log(`  fit of the final margin, higher is better: smooth ${(smoothLog / later.length).toFixed(4)}, key numbers ${(keyLog / later.length).toFixed(4)}`);
    for (const k of [2, 3, 4, 6, 7, 10, 14]) {
      const near = later.filter((g) => Math.abs(Math.abs(g.spread) - k) <= 0.5);
      if (near.length === 0) continue;
      const landed = near.filter((g) => g.margin === -Math.sign(g.spread) * k).length;
      const smooth = near.reduce((s, g) => s + cell(k, Math.abs(g.spread), sd), 0) / near.length;
      const se = Math.sqrt(((landed / near.length) * (1 - landed / near.length)) / near.length);
      console.log(`  spread within half a point of ${String(k).padStart(2)}: n=${String(near.length).padStart(4)}  favourite won by exactly ${k} in ${(100 * landed / near.length).toFixed(1)}% ±${(196 * se).toFixed(1)}  smooth ${(100 * smooth).toFixed(1)}%  key numbers ${(100 * smooth * old[k]).toFixed(1)}%`);
    }
  }
  console.log(`\nCONFIG ${JSON.stringify(config)}`);
  await db.end();
}

if (process.env.DATABASE_URL) {
  main(process.env.DATABASE_URL).then(() => process.exit(0), (error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
