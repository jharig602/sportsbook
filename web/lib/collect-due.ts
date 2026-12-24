/**
 * When the collector should next run.
 *
 * GitHub's own scheduler cannot be relied on for this: measured on 2026-12-24 it had
 * delivered two of the four runs a weekday asks for, and none at all by midday, so the
 * board was fifteen hours old with a game that night. The kickoff watcher
 * (`kickoff-watch.yml`) is a job that keeps time by sleeping, and it is already allowed
 * to start other workflows, so it asks this and starts `collect` when one is due.
 *
 * The cron in `collect.yml` stays as the backstop: it restarts a watcher that died, and
 * a run it does deliver simply pushes the next one here back.
 */
import { quietHours } from "./result-push";

/** Look no further ahead than this. With no game inside it, nothing is worth a run. */
export const COLLECT_HORIZON_HOURS = 36;

/**
 * Hours between runs, by hours to the next kickoff.
 *
 * Eighteen matches NEAR_KICKOFF_HOURS in `collector/shop_lines.py`, where the other
 * books start being polled every three hours; running less often than that would leave
 * that interval unreachable. The half hour is for the last three hours, when lines
 * actually move. Together they come to fewer runs than the cron asks for, which is what
 * the request limits in `collect.yml` were set against.
 */
const CADENCE: Array<{ within: number; every: number }> = [
  { within: 3, every: 0.5 },
  { within: 18, every: 3 },
  { within: COLLECT_HORIZON_HOURS, every: 6 },
];

const HOUR = 3_600_000;

/** The first moment at or after `at` that is not between midnight and 8 AM Central. */
function afterQuiet(at: number): number {
  let t = at;
  // Ten-minute steps rather than arithmetic on the hour: this has to be right on the two
  // nights a year the clocks change, and it is at most 48 steps.
  while (quietHours(new Date(t))) t = Math.floor(t / 600_000) * 600_000 + 600_000;
  return t;
}

/**
 * Seconds until the next collect run is due: 0 when one is due now, null when no game is
 * close enough to be worth one.
 */
export function collectDue(kickoffs: number[], lastRun: number | null, now: Date): number | null {
  const at = now.getTime();
  const ahead = kickoffs.filter((k) => k > at && k - at <= COLLECT_HORIZON_HOURS * HOUR);
  if (ahead.length === 0) return null;
  if (lastRun === null) return Math.ceil((afterQuiet(at) - at) / 1000);

  // Each kickoff asks for its own runs, tighter as it nears, and the earliest wins. For
  // one game at one cadence that is `every` hours after the last run, but not before the
  // game comes inside that cadence's window.
  let due = Infinity;
  for (const kickoff of ahead) {
    for (const { within, every } of CADENCE) {
      const from = Math.max(lastRun + every * HOUR, kickoff - within * HOUR);
      if (from < kickoff) due = Math.min(due, from);
    }
  }
  // Every remaining slot falls after its own kickoff: the last run was minutes ago and
  // the game is about to start. Nothing more to learn before it does.
  if (!Number.isFinite(due)) return null;
  return Math.max(0, Math.ceil((afterQuiet(Math.max(due, at)) - at) / 1000));
}
