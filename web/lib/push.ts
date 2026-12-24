/**
 * Push subscription storage and delivery.
 *
 * Subscriptions live in Postgres (`push_subscriptions`, created by collector/schema.py).
 * Without DATABASE_URL these are no-ops that throw a clear message rather than pretending
 * to have saved something — a silently dropped subscription looks identical to working
 * notifications right up until the moment one matters.
 */
import { databaseUrl } from "./env";
import type { Alert } from "./types";

/* eslint-disable @typescript-eslint/no-explicit-any */
let pool: any = null;

async function getPool() {
  const url = databaseUrl();
  if (!url) {
    throw new Error(
      "No database URL is configured (DATABASE_URL / POSTGRES_URL), so "
      + "notifications cannot be stored yet.",
    );
  }
  if (!pool) {
    const { Pool } = await import("pg");
    pool = new Pool({
      connectionString: url,
      ssl: { rejectUnauthorized: false },
      max: 3,
    });
  }
  return pool;
}

export interface StoredSubscription {
  endpoint: string;
  p256dh: string;
  auth: string;
  userAgent?: string | null;
}

export async function saveSubscription(subscription: StoredSubscription): Promise<void> {
  const db = await getPool();
  await db.query(
    `INSERT INTO push_subscriptions
       (endpoint, p256dh, auth, created_at, user_agent, failure_count)
     VALUES ($1, $2, $3, now(), $4, 0)
     ON CONFLICT (endpoint) DO UPDATE
       SET p256dh = EXCLUDED.p256dh,
           auth = EXCLUDED.auth,
           user_agent = EXCLUDED.user_agent,
           failure_count = 0`,
    [subscription.endpoint, subscription.p256dh, subscription.auth,
     subscription.userAgent ?? null],
  );
}

export async function deleteSubscription(endpoint: string): Promise<void> {
  const db = await getPool();
  await db.query("DELETE FROM push_subscriptions WHERE endpoint = $1", [endpoint]);
}

export async function listSubscriptions(): Promise<StoredSubscription[]> {
  const db = await getPool();
  const result = await db.query(
    "SELECT endpoint, p256dh, auth FROM push_subscriptions",
  );
  return result.rows as StoredSubscription[];
}

/** Alerts not yet notified, strongest first. */
export async function pendingAlerts(minStrength: number): Promise<Alert[]> {
  const db = await getPool();
  const result = await db.query(
    `SELECT alert_id, created_at, league, event_id, market, side, kind,
            prev_line, new_line, prev_price, new_price, predicted_side,
            line_at_alert, price_at_alert, magnitude, move_strength, message,
            rule_version_id, home_team, away_team, commence_time
       FROM alerts
      WHERE notified_at IS NULL
        AND move_strength >= $1
        AND kind <> 'first_price'
        AND created_at > now() - interval '6 hours'
      ORDER BY move_strength DESC
      LIMIT 20`,
    [minStrength],
  );
  return result.rows as Alert[];
}

export async function markNotified(alertIds: string[]): Promise<void> {
  if (alertIds.length === 0) return;
  const db = await getPool();
  await db.query("UPDATE alerts SET notified_at = now() WHERE alert_id = ANY($1)", [
    alertIds,
  ]);
}

/** The push service's way of saying this phone is gone for good: unsubscribed or removed. */
export const isGone = (error: unknown) =>
  [404, 410].includes((error as { statusCode?: number } | null)?.statusCode ?? 0);

type Sender = { sendNotification(subscription: object, payload: string): Promise<unknown> };

/**
 * Send one push to one phone: null if it was taken, or why not.
 *
 * Every push in the app goes through here. Until 2026-12-24 each sender counted its own
 * failures, nothing ever set the count back, and a phone was dropped at five: five bad
 * moments over a whole season, and it silently got nothing again. Now a phone is dropped
 * only when its push service says it no longer exists. Any other failure is a bad moment,
 * and trying again next time costs nothing.
 */
export async function sendPush(webpush: Sender, to: StoredSubscription, payload: string): Promise<string | null> {
  try {
    await webpush.sendNotification({ endpoint: to.endpoint, keys: { p256dh: to.p256dh, auth: to.auth } }, payload);
    return null;
  } catch (error) {
    try {
      if (isGone(error)) await deleteSubscription(to.endpoint);
      else await recordFailure(to.endpoint);
    } catch {
      // Bookkeeping must not stop the next phone being tried.
    }
    return error instanceof Error ? error.message : String(error);
  }
}

/** Send to every phone signed up. Returns how many took it. */
export async function pushToAll(message: { title: string; body: string; tag: string; url: string; renotify?: boolean }): Promise<number> {
  const publicKey = process.env.VAPID_PUBLIC_KEY;
  const privateKey = process.env.VAPID_PRIVATE_KEY;
  if (!publicKey || !privateKey) throw new Error("VAPID keys are not configured.");
  const webpush = (await import("web-push")).default;
  webpush.setVapidDetails(process.env.VAPID_SUBJECT ?? "mailto:alerts@example.com", publicKey, privateKey);
  const payload = JSON.stringify(message);
  const results = await Promise.all((await listSubscriptions()).map((s) => sendPush(webpush, s, payload)));
  return results.filter((r) => r === null).length;
}

/** Failures ever, for looking into a phone that is not getting anything. Decides nothing. */
async function recordFailure(endpoint: string): Promise<void> {
  const db = await getPool();
  await db.query(
    "UPDATE push_subscriptions SET failure_count = failure_count + 1 WHERE endpoint = $1",
    [endpoint],
  );
}

/**
 * Notification copy. Says what moved and by how much — never "bet this". The strength
 * number is included as context, not as a verdict.
 */
export function alertNotification(alert: Alert) {
  const matchup = `${alert.away_team ?? "?"} @ ${alert.home_team ?? "?"}`;
  return {
    title: `${matchup} · ${alert.market}`,
    body: `${alert.message} (strength ${alert.move_strength})`,
    // One notification per game at a time, so a busy market cannot bury the phone.
    tag: `alert-${alert.event_id}`,
    url: `/game/${alert.event_id}`,
  };
}
