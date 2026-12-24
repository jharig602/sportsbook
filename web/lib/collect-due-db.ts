/** What `collectDue` needs from the database: the next kickoffs and the last board run. */
import { databaseUrl } from "./env";
import { COLLECT_HORIZON_HOURS } from "./collect-due";

/* eslint-disable @typescript-eslint/no-explicit-any */
let pool: any = null;

async function query<T>(sql: string, params: unknown[]): Promise<T[]> {
  const url = databaseUrl();
  if (!url) throw new Error("No database URL is configured.");
  if (!pool) {
    const { Pool } = await import("pg");
    pool = new Pool({ connectionString: url, ssl: { rejectUnauthorized: false }, max: 1 });
  }
  return (await pool.query(sql, params)).rows as T[];
}

/**
 * Two small indexed reads rather than `getData().games()`, which builds the whole board:
 * the watcher asks this around the clock.
 */
export async function collectInputs(now: Date): Promise<{ kickoffs: number[]; lastRun: number | null }> {
  const until = new Date(now.getTime() + COLLECT_HORIZON_HOURS * 3_600_000);
  const [games, runs] = await Promise.all([
    query<{ commence_time: string | Date }>(
      `SELECT DISTINCT commence_time FROM odds_snapshots
        WHERE league IN ('nfl', 'ncaaf') AND commence_time > $1 AND commence_time <= $2`,
      [now, until],
    ),
    query<{ started_at: string | Date | null }>(
      "SELECT MAX(started_at) AS started_at FROM poll_runs WHERE status <> 'error'",
      [],
    ),
  ]);
  const last = runs[0]?.started_at;
  return {
    kickoffs: games.map((g) => new Date(g.commence_time).getTime()).filter(Number.isFinite),
    lastRun: last ? new Date(last).getTime() : null,
  };
}
