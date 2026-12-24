/** A pick already in for the week: the plan stands on it instead of offering a second team. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { entryFor } from "./check-entry.ts";
import { fieldOdds } from "./field-odds.ts";
import { survivorAnswer } from "./mcp-tools.ts";
import { buildPoolWinPlans, fieldFromRivals, submittedPick, type PoolEntry, type WeekZero } from "./pool-win.ts";
import { parsePools, type StoredPool } from "./pools.ts";
import type { Candidate, Week } from "./survivor.ts";
import { entryUpdate, readSheet, type FinalGame } from "./survivor-sheet.ts";
import { weekZero } from "./survivor-view.ts";

/** Each week: [favourite, underdog, the favourite's chance]. */
function week(n: number, games: Array<[string, string, number]>): Week {
  const at = new Date(Date.UTC(2026, 11, 27 + 7 * (n - 16), 18)).toISOString();
  const candidates = games
    .flatMap(([a, b, p]): Candidate[] => [
      { team: a, opponent: b, home: true, winProbability: p, spread: -5, commenceTime: at, eventId: `${n}-${a}` },
      { team: b, opponent: a, home: false, winProbability: 1 - p, spread: 5, commenceTime: at, eventId: `${n}-${a}` },
    ])
    .sort((x, y) => y.winProbability - x.winProbability);
  return { week: n, startsAt: at, candidates };
}
const WEEKS = [
  week(16, [["Ravens", "Steelers", 0.74], ["Lions", "Giants", 0.7], ["Saints", "Cardinals", 0.71], ["Chargers", "Raiders", 0.64]]),
  week(17, [["49ers", "Panthers", 0.9], ["Ravens", "Bears", 0.88], ["Chiefs", "Jets", 0.75], ["Lions", "Packers", 0.6]]),
  week(18, [["Bills", "Dolphins", 0.8], ["Patriots", "Colts", 0.81], ["Lions", "Titans", 0.7], ["Saints", "Falcons", 0.6]]),
];
const OPTS = { crowding: 0.4, crowdingMeasured: true };
const me = (over: Partial<PoolEntry> = {}): PoolEntry => ({
  name: "Me", used: ["Bears", "Ravens"], pick: { week: 16, team: "Ravens" },
  size: 17, lossesAllowed: 1, field: [6, 11], myLosses: 1, ...over,
});
const near = (a: number, b: number, msg?: string) => assert.ok(Math.abs(a - b) < 1e-9, `${msg ?? ""} ${a} vs ${b}`);

test("the plan is built on the pick already in, not on a second team", () => {
  // What it did before: the Ravens read as spent, so the week was planned again.
  assert.equal(buildPoolWinPlans(WEEKS, [me({ pick: undefined })], OPTS)[0].plan.picks[0].pick?.team === "Ravens", false);

  const [plan] = buildPoolWinPlans(WEEKS, [me()], OPTS);
  assert.equal(plan.plan.picks[0].pick?.team, "Ravens");
  assert.equal(plan.submitted?.team, "Ravens");
  assert.equal(plan.insteadOf, null, "no recommendation to go against");
  const teams = plan.plan.picks.map((p) => p.pick?.team);
  assert.equal(new Set(teams).size, 3, "and it is spent for the rest of the season");
  assert.ok(plan.ranking.length > 1, "still weighed against what it could be switched to");
  near(plan.plan.survival, plan.plan.picks.reduce((a, p) => a * p.pick!.winProbability, 1));
});

test("a pick from an earlier week is only history", () => {
  const [plan] = buildPoolWinPlans(WEEKS, [me({ pick: { week: 15, team: "Ravens" } })], OPTS);
  assert.equal(plan.submitted, null);
  assert.ok(plan.plan.picks.every((p) => p.pick?.team !== "Ravens"), "spent, so never offered again");
});

test("another entry is kept off a submitted team, whichever is planned first", () => {
  const ma = (over: Partial<PoolEntry> = {}): PoolEntry => me({ name: "Ma", used: [], pick: undefined, myLosses: 0, ...over });
  for (const pools of [[me(), ma()], [ma(), me()]]) {
    const plans = buildPoolWinPlans(WEEKS, pools, OPTS);
    const hers = plans.find((p) => p.pool.name === "Ma")!;
    assert.notEqual(hers.plan.picks[0].pick?.team, "Ravens");
    assert.ok(hers.keptOff.includes("Ravens"));
    assert.equal(plans.find((p) => p.pool.name === "Me")!.plan.picks[0].pick?.team, "Ravens");
  }
  // Both really did take the same team: that happened, so both are planned on it.
  const both = buildPoolWinPlans(WEEKS, [me(), ma({ used: ["Ravens"], pick: { week: 16, team: "Ravens" } })], OPTS);
  assert.deepEqual(both.map((p) => p.submitted?.team), ["Ravens", "Ravens"]);
});

const cowboys = (p: number): Candidate => ({
  team: "Cowboys", opponent: "Broncos", home: false, winProbability: p, spread: 0, commenceTime: "2026-12-25T01:15:00Z", eventId: "thu",
});
const HERS: PoolEntry = me({ name: "Ma", used: ["Cowboys"], pick: { week: 16, team: "Cowboys" }, myLosses: 0 });

test("a pick whose game has started stands alone, at its odds and then its result", () => {
  const run = (p: number, final: boolean, pool = HERS) =>
    buildPoolWinPlans(WEEKS, [pool], { ...OPTS, week0: { locked: new Map([["Cowboys", cowboys(p)]]), final: new Set(final ? ["Cowboys"] : []) } })[0];
  const live = run(0.75, false);
  assert.equal(live.plan.picks[0].pick?.team, "Cowboys");
  assert.equal(live.ranking.length, 1, "nothing left to switch to");
  assert.deepEqual([live.submitted?.locked, live.submitted?.result], [true, null]);
  // A what-if pin cannot undo a kickoff.
  assert.equal(run(0.75, false, { ...HERS, pinned: new Map([[16, "Lions"]]) }).plan.picks[0].pick?.team, "Cowboys");

  const won = run(1, true);
  const lost = run(0, true);
  assert.deepEqual([won.submitted?.result, lost.submitted?.result], ["won", "lost"]);
  assert.ok(won.poolWin > live.poolWin && live.poolWin > lost.poolWin);
  assert.equal(run(0.5, true).submitted?.result, "lost", "a tie is a loss in this pool");
  // Out on it with no life to spare, bar every rival going out the same week (a split pot).
  assert.ok(run(0, true, { ...HERS, myLosses: 1 }).poolWin < 1e-6);
});

test("a result already in the losses is not charged a second time", () => {
  const week0: WeekZero = { locked: new Map([["Cowboys", cowboys(0)]]), final: new Set(["Cowboys"]) };
  const counted = { ...HERS, pick: { week: 16, team: "Cowboys", counted: true }, myLosses: 1 };
  const [plan] = buildPoolWinPlans(WEEKS, [counted], { ...OPTS, week0 });
  const [, b, c] = plan.plan.picks.map((p) => p.pick!.winProbability);
  assert.equal(plan.submitted?.result, "lost");
  assert.ok(plan.poolWin > 0, "one loss, one life left: still in it");
  near(plan.ranking[0].survival, b * c, "only the weeks still to play are at risk");

  // The same for a rival, whichever way their game went.
  const field = (counted_: boolean) =>
    fieldFromRivals(WEEKS, { week: 16, groups: [{ used: [], pick: "Cowboys", n: 3, losses: 1, ...(counted_ ? { counted: true } : {}) }] }, 3, 0.4, null, week0)
      .field.blocs![0][0].probability;
  assert.deepEqual([field(false), field(true)], [0, 1]);
});

test("a what-if pin can still try another team before kickoff", () => {
  const [plan] = buildPoolWinPlans(WEEKS, [me({ pinned: new Map([[16, "Lions"]]) })], OPTS);
  assert.equal(plan.plan.picks[0].pick?.team, "Lions");
  assert.equal(plan.submitted, null);
});

test("a line taken down does not bring the second recommendation back", () => {
  const unpriced = [{ ...WEEKS[0], candidates: WEEKS[0].candidates.filter((c) => c.eventId !== "16-Ravens") }, ...WEEKS.slice(1)];
  const [plan] = buildPoolWinPlans(unpriced, [me()], OPTS);
  assert.equal(plan.plan.picks[0].pick?.team, "Ravens");
  assert.equal(plan.submitted?.priced, false);
  assert.match(survivorAnswer({ pools: [me() as StoredPool], plans: [plan], week: 16, crowdingMeasured: true }).summary, /pick is in, Ravens \(no line up right now/);
});

test("weekZero says which locked games are over", () => {
  const game = (id: string, home: string, away: string) => ({ eventId: id, league: "nfl", homeTeam: home, awayTeam: away, commenceTime: "2026-12-25T01:15:00Z" });
  const z = weekZero(
    [game("a", "Broncos", "Cowboys"), game("b", "Bears", "Rams")] as never,
    new Map([["a", { home_score: 10, away_score: 20 }]]) as never, null, [], Date.parse("2026-12-25T05:00:00Z"),
  );
  assert.deepEqual([...z.final].sort(), ["Broncos", "Cowboys"]);
  assert.equal(submittedPick(HERS, WEEKS[0], z)?.result, "won");
});

test("the stored pick survives a re-save and goes when its team is un-spent", () => {
  const save = (p: object) => parsePools(JSON.stringify([{ size: 17, lossesAllowed: 1, ...p }]))[0];
  assert.deepEqual(save({ used: ["Ravens"], pick: { week: 16, team: "Ravens" } }).pick, { week: 16, team: "Ravens" });
  assert.deepEqual(save({ used: ["Ravens"], pick: { week: 16, team: "Ravens", counted: true } }).pick, { week: 16, team: "Ravens", counted: true });
  assert.equal(save({ used: [], pick: { week: 16, team: "Ravens" } }).pick, undefined);
  assert.equal(save({ used: ["Ravens"], pick: { week: 99, team: "Ravens" } }).pick, undefined);
  assert.deepEqual(
    save({ used: [], rivals: { week: 16, groups: [{ used: ["Bears"], pick: "Cowboys", n: 1, losses: 1, counted: true }] } }).rivals?.groups[0],
    { used: ["Bears"], pick: "Cowboys", n: 1, losses: 1, counted: true },
  );
});

test("the sheet records this week's pick, and whether its result is already counted", () => {
  const rows = [
    { who: "me", picks: { "14": "Seattle", "15": "Cleve", "16": "Balt" } },
    { who: "ma", picks: { "14": "Indy", "15": "Miami", "16": "Dallas" } },
    { picks: { "14": "Seattle", "15": "Bears" } },
  ];
  const before = readSheet(rows, [], 1);
  assert.deepEqual(entryUpdate(before, "me")!.pick, { week: 16, team: "Baltimore Ravens" });
  assert.ok(entryUpdate(before, "me")!.used.includes("Baltimore Ravens"));
  // Week order, which the rivals' habits are learned from: Seattle then Chicago, not A to Z.
  assert.deepEqual(entryUpdate(before, "me")!.rivals.groups.find((g) => !g.pick)!.used, ["Seattle Seahawks", "Chicago Bears"]);

  const thursday: FinalGame[] = [{ week: 16, home: "Denver Broncos", away: "Dallas Cowboys", homeScore: 20, awayScore: 3 }];
  const after = readSheet(rows, thursday, 1);
  const ma = entryUpdate(after, "ma")!;
  assert.deepEqual([ma.myLosses, ma.pick], [1, { week: 16, team: "Dallas Cowboys", counted: true }]);
  assert.equal(entryUpdate(after, "me")!.rivals.groups.find((g) => g.pick === "Dallas Cowboys")!.counted, true);

  // A later sheet without a pick clears the one stored.
  assert.equal(entryUpdate(readSheet([{ who: "me", picks: { "15": "Cleve" } }, { picks: { "16": "Balt" } }], [], 1), "me")!.pick, undefined);
});

test("chat says the pick is in, and only then what the planner would do", () => {
  const answer = (pools: PoolEntry[], week0?: WeekZero) =>
    survivorAnswer({ pools: pools as StoredPool[], plans: buildPoolWinPlans(WEEKS, pools, { ...OPTS, week0 }), week: 16, crowdingMeasured: true });
  const mine = answer([me()]);
  assert.match(mine.summary, /^Me: week 16 pick is in, Ravens over Steelers \(74% to win\)\. 0 spare lives/);
  assert.doesNotMatch(mine.summary, /Picks lock/);
  const entry = (mine.data as { entries: Array<Record<string, unknown>> }).entries[0];
  assert.equal(entry.pick_status, "submitted");
  assert.ok((entry.alternatives as Array<{ team: string }>).every((a) => a.team !== "Ravens"));

  assert.match(answer([me({ used: ["Bears"], pick: undefined })]).summary, /^Me: week 16 \w+ over .*Picks lock Sunday 11am ET\.$/);
  const z = (p: number, final: boolean): WeekZero => ({ locked: new Map([["Cowboys", cowboys(p)]]), final: new Set(final ? ["Cowboys"] : []) });
  assert.match(answer([HERS], z(0.75, false)).summary, /game under way \(75% before kickoff\)/);
  assert.match(answer([HERS], z(1, true)).summary, /^Ma: week 16 pick Cowboys won\./);
});

test("the everyone table and the entry checker keep this week's pick apart from history", () => {
  const pool = me({ rivals: { week: 16, groups: [{ used: ["Rams"], pick: "Saints", n: 16, losses: 0 }] } });
  const [plan] = buildPoolWinPlans(WEEKS, [pool], OPTS);
  const you = fieldOdds(WEEKS, pool, {
    ...OPTS,
    you: { teams: plan.plan.picks.map((p) => p.pick?.team ?? null), mine: plan.plan.picks.map((p) => p.pick?.winProbability ?? 1), poolWin: plan.poolWin, survival: plan.plan.survival },
  }).rows.find((r) => r.you)!;
  assert.deepEqual([you.used, you.pick], [["Bears"], "Ravens"]);

  const checked = entryFor(pool, ["Rams", "Saints"], 0);
  assert.deepEqual(checked.pick, { week: 16, team: "Saints" }, "their pick, not yours");
  assert.deepEqual(checked.rivals!.groups.map((g) => [g.n, g.pick]), [[15, "Saints"], [1, "Ravens"]]);
  assert.equal(entryFor(pool, ["Jaguars"], 0).pick, undefined);
});
