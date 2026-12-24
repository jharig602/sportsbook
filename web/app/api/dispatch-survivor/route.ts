import { NextResponse } from "next/server";

import { refuseUnlessDispatcher } from "@/lib/dispatch-auth";

import { listSubscriptions, recordFailure } from "@/lib/push";
import { poolLabel, recordSurvivorSent, survivorSent } from "@/lib/settings-db";
import { survivorPlans } from "@/lib/survivor-plans";
import { windowFor, windowLabel } from "@/lib/survivor-window";

export const dynamic = "force-dynamic";

/**
 * Remind you who to pick, at the two moments before a Sunday 10am Central deadline
 * that are worth interrupting for.
 *
 * Sent on a schedule rather than on a change, which is the opposite of how the
 * cross-book alerts work, and deliberately: this is a deadline you can miss. "Still
 * the Chargers" is the useful message when you are deciding whether to look again, and
 * an alert that only fires on a change cannot say it.
 *
 * Guarded by the same shared secret as the other dispatchers, because it too makes the
 * phone buzz.
 */
export async function POST(request: Request) {
  const denied = await refuseUnlessDispatcher(request);
  if (denied) return denied;

  const url = new URL(request.url);
  // `force` exists so the thing can be tested outside a Saturday night.
  const forced = url.searchParams.get("force");
  const window = forced === "saturday" || forced === "sunday"
    ? forced
    : windowFor(new Date());
  if (!window) {
    return NextResponse.json({ sent: 0, reason: "not a reminder window" });
  }

  const publicKey = process.env.VAPID_PUBLIC_KEY;
  const privateKey = process.env.VAPID_PRIVATE_KEY;
  const subject = process.env.VAPID_SUBJECT ?? "mailto:alerts@example.com";
  if (!publicKey || !privateKey) {
    return new NextResponse("VAPID keys are not configured.", { status: 503 });
  }

  try {
    const [{ pools, plans, week }, subscriptions] = await Promise.all([survivorPlans(new Date()), listSubscriptions()]);

    // Ranked on P(take the pool), not P(survive). A pool pays the last entrant
    // standing, so a pick shared with the field cannot separate you from it.
    const picks = plans.map((plan, i) => {
      const team = plan.plan.picks[0]?.pick?.team ?? null;
      return {
        pool: poolLabel(pools[i], i, pools),
        team,
        probability: plan.submitted?.candidate.winProbability ?? plan.plan.picks[0]?.pick?.winProbability ?? null,
        // Carried into the notification so a deliberately contrarian pick does not read
        // as a mistake. "Philadelphia 69%" next to "Jacksonville 77%" looks like the
        // planner got worse; "69%, 3% picked" says what it bought.
        share: plan.ranking.find((r) => r.candidate.team === team)?.share ?? null,
        contrarian: plan.insteadOf !== null,
        submitted: plan.submitted !== null,
        result: plan.submitted?.result ?? null,
      };
    });
    if (week === null || picks.every((p) => p.team === null)) {
      return NextResponse.json({ sent: 0, reason: "no pick available" });
    }

    if (!forced && (await survivorSent(week, window))) {
      return NextResponse.json({ sent: 0, reason: "already sent for this window" });
    }
    if (subscriptions.length === 0) {
      return NextResponse.json({ sent: 0, reason: "nobody subscribed" });
    }

    const body = picks
      .map((p) => {
        if (!p.team) return `${p.pool}: nothing available`;
        if (p.result) return `${p.pool}: ${p.team} ${p.result}`;
        const odds = p.probability ? `${(p.probability * 100).toFixed(0)}%` : "";
        const share =
          p.contrarian && p.share !== null ? `, ${(p.share * 100).toFixed(0)}% picked` : "";
        return `${p.pool}: ${p.team}${odds ? ` (${odds}${share})` : ""}${p.submitted ? ", pick is in" : ""}`;
      })
      .join("  ·  ");

    const payload = JSON.stringify({
      title: `Survivor week ${week} — ${windowLabel(window)}`,
      // The deadline is only news to an entry still choosing.
      body: picks.some((p) => !p.submitted) ? `${body}. Locks 11am Eastern.` : `${body}.`,
      // One card per window, so Sunday's replaces nothing and Saturday's stays read.
      tag: `survivor-${week}-${window}`,
      renotify: true,
      url: "/survivor",
    });

    const webpush = (await import("web-push")).default;
    webpush.setVapidDetails(subject, publicKey, privateKey);

    let sent = 0;
    await Promise.all(
      subscriptions.map(async (subscription) => {
        try {
          await webpush.sendNotification(
            {
              endpoint: subscription.endpoint,
              keys: { p256dh: subscription.p256dh, auth: subscription.auth },
            },
            payload,
          );
          sent += 1;
        } catch {
          await recordFailure(subscription.endpoint);
        }
      }),
    );

    // Only stamped once a device actually received it; otherwise the reminder is lost
    // silently and the next tick would think it had already gone.
    if (sent > 0 && !forced) await recordSurvivorSent(week, window, picks);

    // Counts only: this response lands in the public Actions log, and the picks are
    // strategy. Until 2026-11-14 it printed every entry's team here.
    return NextResponse.json({ sent, week, window, entries: picks.length });
  } catch (error) {
    const message = error instanceof Error ? error.message : "unknown error";
    return new NextResponse(`Survivor dispatch failed: ${message}`, { status: 500 });
  }
}
