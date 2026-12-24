/** Reading, locking and sending for `health.ts`. */
import type { PoolClient } from "pg";

import { bracketDue, applyReport, decide, parseHealth, problems, reminderCheckDue, REMINDER_HOURS, type Facts, type HealthState, type Report } from "./health";
import { collectInputs } from "./collect-due-db";
import { databaseUrl } from "./env";
import { pushToAll } from "./push";
import { quietHours } from "./result-push";
import { survivorPlans } from "./survivor-plans";

export const HEALTH_KEY = "health_state";
/** Any fixed number: one check at a time, so two at once cannot both send. */
const LOCK = 7_290_426;

/* eslint-disable @typescript-eslint/no-explicit-any */
let pool: any = null;

async function getPool() {
  const url = databaseUrl();
  if (!url) throw new Error("No database URL is configured.");
  if (!pool) {
    const { Pool } = await import("pg");
    pool = new Pool({ connectionString: url, ssl: { rejectUnauthorized: false }, max: 2 });
  }
  return pool;
}

/** Whether a table has a matching row; a table not created yet has none. */
async function first(sql: string, params: unknown[]): Promise<Record<string, unknown> | null> {
  try {
    return (await (await getPool()).query(sql, params)).rows[0] ?? null;
  } catch (error) {
    if ((error as { code?: string })?.code === "42P01") return null;
    throw error;
  }
}

export async function healthState(): Promise<HealthState> {
  if (!databaseUrl()) return parseHealth(null);
  return parseHealth(((await first("SELECT value FROM app_settings WHERE key = $1", [HEALTH_KEY]))?.value as string) ?? null);
}

/**
 * Was a survivor reminder due this weekend, and not sent?
 *
 * Asked of when one was last SENT, not of the (week, window) marker the reminder checks
 * itself: in November that marker was the thing that was wrong. The plans are only built
 * when nothing went out, to be sure there was a pick to remind about.
 */
async function reminderMissed(now: Date): Promise<boolean> {
  if (!reminderCheckDue(now)) return false;
  const sent = (await first("SELECT MAX(sent_at) AS at FROM survivor_notifications", []))?.at as string | Date | null | undefined;
  if (sent && now.getTime() - new Date(sent).getTime() < REMINDER_HOURS * 3_600_000) return false;
  try {
    const { plans, week } = await survivorPlans(now);
    return week !== null && plans.some((p) => p.plan.picks[0]?.pick);
  } catch {
    // The reminder builds these same plans, so if they cannot be built it cannot go out.
    return true;
  }
}

async function bracketMissing(now: Date): Promise<Facts["bracketMissing"]> {
  const due = bracketDue(now);
  if (!due) return null;
  const row = await first("SELECT 1 AS found FROM brackets WHERE kind = $1 AND season = $2", [due.kind, due.season]);
  return row ? null : due.kind;
}

export async function healthFacts(now: Date): Promise<Facts> {
  const [inputs, missed, missing] = await Promise.all([collectInputs(now), reminderMissed(now), bracketMissing(now)]);
  return { lastPoll: inputs.lastRun, kickoffs: inputs.kickoffs, reminderMissed: missed, bracketMissing: missing };
}

const DRILL_KEY = "health_drill";
const NOTHING_ELSE: Facts = { lastPoll: null, kickoffs: [], reminderMissed: false, bracketMissing: null };

/**
 * A pretend breakdown through the real thing: the same rules, lock, storage and push, on
 * its own record. An alert is only ever used when something is already wrong, which is a
 * bad time to find out the alert is what is broken.
 */
export async function drillHealth(now: Date): Promise<CheckResult> {
  const failed: Report = { workflow: "drill", steps: { brackets: "failure" } };
  await (await getPool()).query("DELETE FROM app_settings WHERE key = $1", [DRILL_KEY]);
  await checkHealth(new Date(now.getTime() - 3 * 3_600_000), failed, true);
  const result = await checkHealth(now, failed, true);
  await (await getPool()).query("DELETE FROM app_settings WHERE key = $1", [DRILL_KEY]);
  return result;
}

export interface CheckResult {
  problems: number;
  /** Phones the message reached; null when there was nothing to say. */
  sent: number | null;
  /** Something needed saying, it was daytime, and no phone took it. */
  undelivered: boolean;
  heartbeatHours: number | null;
}

/**
 * Take in a report (or just the time, for a heartbeat), and tell the phone if anything
 * has broken or been fixed. Held overnight like every other push, and marked as told only
 * once a phone has it, so a failed send is tried again by the next check.
 */
export async function checkHealth(now: Date, report: Report | null, drill = false): Promise<CheckResult> {
  const key = drill ? DRILL_KEY : HEALTH_KEY;
  const facts = drill ? NOTHING_ELSE : await healthFacts(now);
  const client: PoolClient = await (await getPool()).connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock($1)", [LOCK]);
    const stored = await client.query("SELECT value FROM app_settings WHERE key = $1", [key]);
    let state = parseHealth(stored.rows[0]?.value ?? null);
    state = report ? applyReport(state, report, now) : { ...state, lastHeartbeat: now.toISOString() };

    const found = problems(state, facts, now);
    const { message, told } = decide(state, found, now);
    let sent: number | null = null;
    let undelivered = false;
    if (!message) state = { ...state, told };
    else if (drill || !quietHours(now)) {
      const said = drill ? { title: `Drill: ${message.title}`, body: `${message.body} Only a drill: nothing is wrong.` } : message;
      sent = await pushToAll({ ...said, tag: drill ? "health-drill" : "health", renotify: true, url: "/about#health" });
      if (sent > 0) state = { ...state, told };
      else undelivered = found.length > 0;
    }
    await client.query(
      `INSERT INTO app_settings (key, value, updated_at) VALUES ($1, $2, NOW())
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
      [key, JSON.stringify(state)],
    );
    await client.query("COMMIT");
    const beat = Date.parse(state.lastHeartbeat ?? "");
    return {
      problems: found.length,
      sent,
      undelivered,
      heartbeatHours: Number.isFinite(beat) ? Math.round((now.getTime() - beat) / 3_600_000) : null,
    };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}
