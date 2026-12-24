/**
 * Breakdown alert tests. Two ways to fail: saying nothing while something is broken, which is
 * what November was, and saying things that are not news until the alert gets switched off.
 * The replay runs the real 2026 season through the rules to check both at once.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import {
  applyReport, bracketDue, decide, EMPTY, inSeason, parseHealth, parseReport, PIECES, problems,
  reminderCheckDue, survivorSeason, type Facts, type HealthState, type Outcome,
} from "./health.ts";
import { isGone, sendPush } from "./push.ts";
import { quietHours } from "./result-push.ts";

const at = (iso: string) => new Date(iso);
const QUIET: Facts = { lastPoll: null, kickoffs: [], reminderMissed: false, bracketMissing: null };
const run = (state: HealthState, when: string, steps: Record<string, Outcome>, workflow = "collect") =>
  applyReport(state, { workflow, steps }, at(when));

/** Feed runs and checks through in order, as production would, collecting what it says. */
function replay(events: Array<{ at: Date; steps?: Record<string, Outcome> }>) {
  let state = EMPTY;
  const said: Array<{ at: Date; title: string; body: string }> = [];
  for (const e of events) {
    if (e.steps) state = applyReport(state, { workflow: "collect", steps: e.steps }, e.at);
    const { message, told } = decide(state, problems(state, QUIET, e.at), e.at);
    if (!message) state = { ...state, told };
    else if (!quietHours(e.at)) {
      said.push({ at: e.at, ...message });
      state = { ...state, told };
    }
  }
  return said;
}

test("the whole 2026 season: November is caught the same night, and nothing else is said", () => {
  const runs = JSON.parse(readFileSync(new URL("../fixtures/collect-runs-2026.json", import.meta.url), "utf8")) as Array<[string, 0 | 1]>;
  const after: Outcome[] = ["skipped"];
  const events = runs.map(([t, ok]) => ({
    at: at(t),
    steps: (ok
      ? { scores: "success", grading: "success", results_push: "success", survivor: "success" }
      : { scores: "success", grading: "failure", results_push: after[0], survivor: after[0] }) as Record<string, Outcome>,
  }));
  // The clock that does not depend on GitHub, four times a day.
  const beats: Array<{ at: Date }> = [];
  for (let t = Date.parse(runs[0][0]); t < Date.parse(runs.at(-1)![0]); t += 3_600_000) {
    if ([14, 18, 22, 2].includes(new Date(t).getUTCHours())) beats.push({ at: new Date(t) });
  }
  const said = replay([...events, ...beats].sort((a, b) => a.at.getTime() - b.at.getTime()));

  const broke = Date.parse("2026-11-02T00:46Z");
  assert.ok(said.length > 0);
  assert.equal(said[0].title, "Results aren't being graded");
  assert.match(said[0].body, /Result and survivor pushes are off until it's fixed\./);
  const hours = (said[0].at.getTime() - broke) / 3_600_000;
  assert.ok(hours > 0 && hours < 6, `told after ${hours} hours, not twelve days`);
  assert.equal(said.at(-1)!.title, "Dissent is working again");
  assert.ok(said.every((s) => s.at.getTime() >= broke && s.at.getTime() < Date.parse("2026-11-15T00:00Z")), JSON.stringify(said));
  // A day, two days, four, then eight: four reminders over twelve days, not twelve.
  assert.equal(said.slice(1, -1).every((s) => s.title.startsWith("Still broken: ")), true);
  assert.ok(said.length <= 6, `${said.length} pushes`);
});

test("one failure is a hiccup, two close together are too, two over two hours is news", () => {
  let s = run(EMPTY, "2026-12-20T18:00Z", { odds_nfl: "failure" });
  assert.equal(problems(s, QUIET, at("2026-12-20T23:00Z")).length, 0, "once, however long ago");
  s = run(s, "2026-12-20T18:30Z", { odds_nfl: "failure" });
  assert.equal(problems(s, QUIET, at("2026-12-20T18:30Z")).length, 0);
  s = run(s, "2026-12-20T20:30Z", { odds_nfl: "failure" });
  const [p] = problems(s, QUIET, at("2026-12-20T20:30Z"));
  assert.equal(p.title, "NFL odds aren't updating");
  assert.match(p.detail, /3 times in a row since Sun, Dec 20, 1:00 PM Eastern/);
  s = run(s, "2026-12-20T21:00Z", { odds_nfl: "success" });
  assert.equal(problems(s, QUIET, at("2026-12-20T21:00Z")).length, 0);
});

test("a step never reached is not a failure, and not a success either", () => {
  let s = run(EMPTY, "2026-12-20T18:00Z", { survivor: "failure" });
  s = run(s, "2026-12-20T21:00Z", { survivor: "skipped" });
  assert.equal(s.pieces.survivor.fails, 1);
  assert.deepEqual(s.skipped, ["survivor"]);
});

test("the pick-percentage page going empty every Sunday to Tuesday is not a breakdown", () => {
  const week: Array<{ at: Date; steps: Record<string, Outcome> }> = [];
  for (let h = 0; h < 24 * 21; h += 6) {
    const t = new Date(Date.parse("2026-11-29T00:00Z") + h * 3_600_000);
    const since = h % (24 * 7); // from Sunday 00:00 UTC
    week.push({ at: t, steps: { popularity: since >= 23 && since < 74 ? "failure" : "success" } });
  }
  assert.deepEqual(replay(week), []);
  const stuck = replay(week.map((w) => ({ ...w, steps: { popularity: "failure" as Outcome } })));
  assert.equal(stuck[0]?.title, "Survivor pick percentages aren't updating");
  assert.ok(stuck[0].at < at("2026-12-03T00:00Z"), "in time for that Sunday");
});

test("silence is noticed: sooner with a game close, and never in the off-season", () => {
  const s = run(EMPTY, "2026-12-08T12:00Z", { scores: "success" });
  const titles = (when: string, kickoffs: number[] = []) => problems(s, { ...QUIET, kickoffs }, at(when)).map((p) => p.title);
  assert.deepEqual(titles("2026-12-09T20:00Z"), [], "32 hours happens midweek");
  assert.deepEqual(titles("2026-12-10T02:00Z"), ["Updates have stopped"]);
  const game = Date.parse("2026-12-09T10:00Z");
  assert.deepEqual(titles("2026-12-09T03:00Z", [game]), ["Updates have stopped"], "15 hours, with a game that night");
  assert.deepEqual(titles("2026-12-09T03:00Z", [game + 86_400_000]), []);
  assert.deepEqual(titles("2027-05-01T12:00Z"), [], "nobody is missing May");
  assert.deepEqual(problems(EMPTY, QUIET, at("2026-12-10T02:00Z")), [], "a new installation has not stopped");
  const polled = { ...QUIET, lastPoll: Date.parse("2026-12-10T01:00Z") };
  assert.deepEqual(problems(s, polled, at("2026-12-10T02:00Z")), [], "odds are arriving, whatever was reported");
});

test("a dead collector is still in season once its schedule has run out", () => {
  assert.ok(["2026-08-29", "2026-11-10", "2027-01-20", "2027-02-14"].every((d) => inSeason(at(`${d}T18:00Z`))));
  assert.ok(["2026-08-01", "2027-02-20", "2027-06-01"].every((d) => !inSeason(at(`${d}T18:00Z`))));
  assert.ok(survivorSeason(at("2027-01-05T18:00Z")) && !survivorSeason(at("2027-01-14T18:00Z")));
});

test("survivor pieces go quiet with the regular season, brackets do not wait for football", () => {
  const fail = (id: string, day: string) => {
    let s = run(EMPTY, `${day}T10:00Z`, { [id]: "failure" });
    s = run(s, `${day}T20:00Z`, { [id]: "failure" });
    return problems(s, QUIET, at(`${day}T20:00Z`)).length;
  };
  assert.equal(fail("survivor", "2026-12-20"), 1);
  assert.equal(fail("survivor", "2027-01-20"), 0);
  assert.equal(fail("odds_nfl", "2027-03-15"), 0);
  assert.equal(fail("brackets", "2027-03-15"), 1);
});

test("a missed survivor reminder is checked on Sunday from 8 AM Central", () => {
  assert.equal(reminderCheckDue(at("2026-12-20T13:59Z")), false);
  assert.equal(reminderCheckDue(at("2026-12-20T14:00Z")), true);
  assert.equal(reminderCheckDue(at("2026-12-19T20:00Z")), false, "Saturday's has not had its chance");
  const missed = { ...QUIET, reminderMissed: true };
  const [before] = problems(EMPTY, missed, at("2026-12-20T14:10Z"));
  assert.match(before.detail, /locks at 11am Eastern/);
  assert.doesNotMatch(problems(EMPTY, missed, at("2026-12-20T20:00Z"))[0].detail, /locks at/, "too late to act on");
});

test("each tournament's bracket is asked for only between its announcement and its games", () => {
  const due = (d: string) => bracketDue(at(d));
  assert.deepEqual(due("2027-03-15T14:00Z"), { kind: "ncaab", season: 2027 }, "Monday 9 AM after March 14");
  assert.equal(due("2027-03-15T12:00Z"), null, "before 8 AM");
  assert.equal(due("2027-03-14T23:00Z"), null, "Selection Sunday itself");
  assert.equal(due("2027-03-20T14:00Z"), null, "already playing");
  // Real Selection Sundays: 2024-03-17, 2025-03-16, 2026-03-15.
  for (const d of ["2024-03-18", "2025-03-17", "2026-03-16"]) assert.equal(due(`${d}T15:00Z`)?.kind, "ncaab", d);
  for (const d of ["2024-03-17", "2025-03-16", "2026-03-15"]) assert.equal(due(`${d}T15:00Z`), null, d);
  // Real playoff Sundays: 2024-12-08, 2025-12-07, 2026-12-06.
  for (const d of ["2024-12-10", "2025-12-09", "2026-12-08"]) assert.equal(due(`${d}T18:00Z`)?.kind, "cfp", d);
  for (const d of ["2024-12-09", "2025-12-08", "2026-12-07"]) assert.equal(due(`${d}T18:00Z`), null, d);
});

test("said once, again after a day, then two, then once more when fixed", () => {
  const found = [{ key: "scores", name: "final scores", title: "Final scores aren't coming in", detail: "d" }];
  let state = EMPTY;
  const when = (h: number) => new Date(Date.parse("2026-12-01T18:00Z") + h * 3_600_000);
  const said: number[] = [];
  for (let h = 0; h <= 24 * 8; h += 1) {
    const { message, told } = decide(state, found, when(h));
    if (message) said.push(h);
    state = { ...state, told };
  }
  assert.deepEqual(said, [0, 24, 72, 168]);
  const { message, told } = decide(state, [], when(200));
  assert.deepEqual(message, { title: "Dissent is working again", body: "Back to normal: final scores." });
  assert.deepEqual(told, {});
  assert.equal(decide({ ...state, told }, [], when(201)).message, null, "and only once");
});

test("several breaking together is one push, and something fixed rides along", () => {
  const p = (key: string, title: string) => ({ key, name: key, title, detail: "d" });
  const told = { old: { at: "2026-12-01T00:00Z", times: 1, name: "Kalshi prices" } };
  const { message } = decide({ ...EMPTY, told }, [p("a", "A is off"), p("b", "B is off")], at("2026-12-01T18:00Z"));
  assert.equal(message?.title, "2 things in Dissent are broken");
  assert.equal(message?.body, "A is off. B is off. Back to normal: Kalshi prices.");
});

test("reports are cut down to what is known, and junk is refused", () => {
  assert.deepEqual(parseReport({ workflow: "collect", steps: { scores: "success", nope: "failure", kalshi: "exploded" } }), { workflow: "collect", steps: { scores: "success" } });
  for (const junk of [null, 3, {}, { workflow: "collect" }, { workflow: "collect", steps: { toString: "failure" } }]) assert.equal(parseReport(junk), null);
  assert.deepEqual(parseHealth("{broken"), EMPTY);
  assert.deepEqual(parseHealth("null"), EMPTY);
  const s = run(EMPTY, "2026-12-20T18:00Z", { scores: "success" });
  assert.deepEqual(parseHealth(JSON.stringify(s)), s);
});

test("every step in the workflows reports under a name the app knows", () => {
  const read = (f: string) => readFileSync(new URL(`../../.github/workflows/${f}.yml`, import.meta.url), "utf8");
  const setup = ["checkout", "python", "deps", "dburl"];
  const seen = new Set<string>(["setup"]);
  for (const f of ["collect", "results-now", "brackets"]) {
    const text = read(f);
    for (const [, id] of text.matchAll(/^ {8}id: (\w+)/gm)) if (!setup.includes(id)) {
      assert.ok(id in PIECES, `${f}: ${id}`);
      seen.add(id);
    }
    assert.match(text, /Report how it went\s+if: always\(\)[\s\S]*toJSON\(steps\)[\s\S]*report_health\.py\s*$/, `${f} reports last`);
  }
  assert.match(read("kickoff-watch"), /\\"kickoff\\":/);
  seen.add("kickoff");
  assert.deepEqual(Object.keys(PIECES).filter((id) => !seen.has(id)), [], "no piece waits for a report that never comes");
  assert.doesNotMatch(read("collect"), /\|\| echo "dispatch failed/, "a swallowed failure cannot be reported");
});

test("one bad moment does not cost a phone its place; being gone does", async () => {
  assert.ok(isGone({ statusCode: 410 }) && isGone({ statusCode: 404 }));
  assert.ok(![{ statusCode: 500 }, { statusCode: 429 }, new Error("timeout"), null].some(isGone));
  const phone = { endpoint: "https://fcm.googleapis.com/x", p256dh: "k", auth: "a" };
  let got: unknown[] = [];
  const ok = { sendNotification: async (...args: unknown[]) => { got = args; } };
  assert.equal(await sendPush(ok, phone, "hi"), null);
  assert.deepEqual(got, [{ endpoint: phone.endpoint, keys: { p256dh: "k", auth: "a" } }, "hi"]);
  const bad = { sendNotification: async () => { throw new Error("timeout"); } };
  assert.equal(await sendPush(bad, phone, "hi"), "timeout", "reported, and never thrown");
});
