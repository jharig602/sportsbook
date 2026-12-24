/**
 * When the collector is due. The failures that matter: a board left stale before a game,
 * a run every few minutes, a 3 AM run, and a watcher kept alive with nothing to wait for.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { collectDue } from "./collect-due.ts";

// A Thursday night game: 7:15 PM Central.
const KICK = Date.parse("2026-12-25T01:15:00Z");
const at = (iso: string) => new Date(iso);
const HOUR = 3_600_000;

test("the board that prompted this: fifteen hours old with a game tonight is due now", () => {
  const last = Date.parse("2026-12-24T02:20:00Z");
  assert.equal(collectDue([KICK], last, at("2026-12-24T17:20:00Z")), 0);
});

test("nothing to do with no game inside a day and a half", () => {
  const now = at("2026-12-23T00:00:00Z");
  assert.equal(collectDue([], null, now), null);
  assert.equal(collectDue([now.getTime() + 40 * HOUR], now.getTime() - 50 * HOUR, now), null);
  assert.equal(collectDue([now.getTime() - HOUR], null, now), null, "a started game is not ahead");
});

test("every three hours on game day, every half hour in the last three", () => {
  const morning = at("2026-12-24T18:00:00Z"); // 7h15 out
  assert.equal(collectDue([KICK], morning.getTime(), morning), 3 * 3600);
  const evening = at("2026-12-24T23:00:00Z"); // 2h15 out
  assert.equal(collectDue([KICK], evening.getTime(), evening), 1800);
});

test("the tight window is not slept past", () => {
  // Ran at 3:30 PM Central, 3h45 out. Three hours later is 45 minutes before kickoff, but
  // the half-hourly window opens at 4:15.
  const now = at("2026-12-24T21:30:00Z");
  assert.equal(collectDue([KICK], now.getTime(), now), 45 * 60);
});

test("nothing overnight: a run due at 2 AM Central waits for 8", () => {
  const now = at("2026-12-24T08:00:00Z"); // 2 AM Central
  assert.equal(collectDue([KICK], now.getTime() - 12 * HOUR, now), 6 * 3600);
  assert.equal(collectDue([KICK], null, now), 6 * 3600);
});

test("a game far enough out is checked every six hours", () => {
  const now = at("2026-12-23T20:00:00Z"); // 29h15 out
  assert.equal(collectDue([KICK], now.getTime(), now), 6 * 3600);
});

test("the soonest kickoff sets the pace, whatever order they arrive in", () => {
  const now = at("2026-12-24T23:00:00Z");
  assert.equal(collectDue([KICK + 20 * HOUR, KICK], now.getTime(), now), 1800);
});

test("a run minutes before the last kickoff leaves nothing to wait for", () => {
  const now = new Date(KICK - 10 * 60_000);
  assert.equal(collectDue([KICK], now.getTime(), now), null);
});

test("a full week stays under what the schedule asks for", () => {
  // The busiest shape there is: Thursday, Friday, all Saturday, all Sunday, Monday (UTC).
  const days: Array<[string, number]> = [
    ["2026-11-13T01:15:00Z", 1], ["2026-11-14T00:00:00Z", 3], ["2026-11-14T17:00:00Z", 11],
    ["2026-11-15T18:00:00Z", 8], ["2026-11-17T01:15:00Z", 1],
  ];
  const kicks = days.flatMap(([iso, n]) => Array.from({ length: n }, (_, i) => Date.parse(iso) + i * HOUR));
  let now = Date.parse("2026-11-10T14:00:00Z");
  const end = now + 7 * 24 * HOUR;
  let last = now;
  let runs = 0;
  while (now < end) {
    const due = collectDue(kicks, last, new Date(now));
    if (due === 0) { runs += 1; last = now; now += 120_000; continue; }
    now += due === null ? HOUR : due * 1000;
  }
  assert.ok(runs > 50 && runs < 144, `${runs} runs in a week`);
});
