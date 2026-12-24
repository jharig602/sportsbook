/**
 * Bracket pool tests. The failures that matter are quiet ones: an impossible bracket (a team
 * winning round three that lost in round two), rivals who do not pick what the public picks,
 * a pool chance that is not one, and a search that reports its own luck.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import {
  advance, buildField, climb, consistent, drawRival, evaluate, evaluatePlayed, mostPoints,
  planBracket, reachChances, readBracket, rivalTable, winChance, type Bracket,
} from "./bracket.ts";

const load = (name: string) => JSON.parse(readFileSync(new URL(`../fixtures/bracket-${name}.json`, import.meta.url), "utf8"));
const march = readBracket(load("ncaab-2026"));
const playoff = readBracket(load("cfp-2026"));
const MARCH_POINTS = [1, 2, 4, 8, 16, 32];
const near = (a: number, b: number, tol: number, what = "") => assert.ok(Math.abs(a - b) <= tol, `${what} ${a} vs ${b}`);

/** Four teams, two semifinals and a final, small enough to work out by hand. */
function four(over: { ratings?: number[]; picks?: number[][]; winners?: Array<string | null> } = {}): Bracket {
  const [ratings, winners] = [over.ratings ?? [10, 0, 6, 2], over.winners ?? [null, null, null]];
  const picks = over.picks ?? [[0.8, 0.2], [0.7, 0.3], [0.6, 0.1, 0.25, 0.05]];
  const ids = ["a", "b", "c", "d"];
  const game = (id: string, round: number, teams: string[], g: number) => ({
    id, round, teams, picks: Object.fromEntries(teams.map((t, i) => [t, picks[g][i]])), winner: winners[g], start: null, line: null,
  });
  return readBracket({
    version: 1, kind: "ncaab", season: 2026, locks: null, brackets: 100, rounds: ["Semis", "Final"], regions: {},
    teams: ids.map((id, i) => ({ id, name: id, abbrev: id, seed: i + 1, region: 1, record: null, rating: ratings[i], rated: true })),
    games: [game("final", 2, ids, 2), game("s1", 1, ["a", "b"], 0), game("s2", 1, ["c", "d"], 1)],
    model: { sd: 13, hfa: 3, homeRounds: 0, games: 1, asof: "2026-03-19T00:00:00Z" },
  });
}

test("both real brackets read, with byes, and every game has two ways in", () => {
  assert.equal(march.games.length, 63);
  assert.equal(playoff.games.length, 11);
  assert.equal(playoff.games.filter((g) => g.sides.some((s) => "team" in s) && g.round === 2).length, 4, "four byes");
  assert.throws(() => readBracket({ version: 2 }), /Unrecognised/);
  const broken = load("ncaab-2026");
  broken.games.pop();
  assert.throws(() => readBracket(broken), /games/);
});

test("reach chances are chances: each game has one winner", () => {
  for (const b of [march, playoff]) {
    for (const row of reachChances(b, false)) near(row.reduce((x, y) => x + y, 0), 1, 1e-9);
  }
  const b = four();
  const [s1, s2, final] = reachChances(b, false);
  const [a, c] = [winChance(b, b.games[0], 0, 1), winChance(b, b.games[1], 2, 3)];
  near(s1[0], a, 1e-12);
  near(s2[0], c, 1e-12);
  near(final[0], a * (c * winChance(b, b.games[2], 0, 2) + (1 - c) * winChance(b, b.games[2], 0, 3)), 1e-12);
});

test("a better rating wins more, evenly matched is a coin flip, and swapping sides swaps the chance", () => {
  const b = four({ ratings: [10, 10, 6, 2] });
  near(winChance(b, b.games[0], 0, 1), 0.5, 1e-6);
  near(winChance(b, b.games[2], 0, 2) + winChance(b, b.games[2], 2, 0), 1, 1e-6);
  assert.ok(winChance(b, b.games[2], 0, 3) > winChance(b, b.games[2], 0, 2));
});

test("the playoff's first round is at the better seed's own field, March is nowhere's", () => {
  const g = playoff.games.find((x) => x.round === 1)!;
  const [a, b] = g.teams;
  const [better, worse] = playoff.teams[a].seed < playoff.teams[b].seed ? [a, b] : [b, a];
  const bare = { ...g, line: null };
  const away = { ...playoff, model: { ...playoff.model, homeRounds: 0 } };
  assert.ok(winChance(playoff, bare, better, worse) > winChance(away, bare, better, worse));
});

test("a posted line counts for its own matchup and no other", () => {
  const b = four();
  const plain = winChance(b, b.games[2], 0, 2);
  const lined = { ...b.games[2], line: [0, 150, 2, -170] as [number, number, number, number] };
  assert.ok(winChance(b, lined, 0, 2) < plain, "the market has them as the underdog");
  near(winChance(b, lined, 0, 2) + winChance(b, lined, 2, 0), 1, 1e-6);
  assert.equal(winChance(b, lined, 0, 3), winChance(b, b.games[2], 0, 3));
});

test("the most-points bracket really is: checked against every bracket there is", () => {
  for (const ratings of [[10, 0, 6, 2], [3, 2, 5, 4], [0, 9, 8, 1]]) {
    const b = four({ ratings });
    const reach = reachChances(b, false);
    const worth = (p: ArrayLike<number>) => b.games.reduce((sum, g, i) => sum + [1, 2][g.round - 1] * reach[i][g.teams.indexOf(p[i])], 0);
    let best = 0;
    for (const x of [0, 1]) for (const y of [2, 3]) for (const z of [x, y]) best = Math.max(best, worth([x, y, z]));
    near(worth(mostPoints(b, [1, 2], reach)), best, 1e-12);
    const forced = mostPoints(b, [1, 2], reach, 3);
    assert.deepEqual([forced[1], forced[2]], [3, 3], "a fixed champion wins their way there");
  }
});

test("changing one pick never leaves an impossible bracket", () => {
  for (const b of [march, playoff]) {
    const start = mostPoints(b, MARCH_POINTS, reachChances(b, false));
    assert.ok(consistent(b, start));
    for (let g = 0; g < b.games.length; g += 1) {
      for (const team of b.games[g].teams) {
        const next = advance(b, start, g, team);
        assert.equal(next[g], team);
        assert.ok(consistent(b, next), `${b.kind} game ${g}, ${b.teams[team].name}`);
      }
    }
  }
  assert.ok(!consistent(march, new Int16Array(63)), "one team winning everything is not a bracket");
});

test("rivals pick what the public picked, in every round", () => {
  for (const b of [march, playoff]) {
    const table = rivalTable(b, reachChances(b, false));
    const G = b.games.length;
    const N = 20_000;
    const bank = new Int16Array(N * G);
    let s = 7;
    const next = () => (s = (s * 48271) % 2147483647) / 2147483647;
    for (let r = 0; r < N; r += 1) drawRival(b, table, next, bank, r * G);
    for (let r = 0; r < 200; r += 1) assert.ok(consistent(b, bank.subarray(r * G, (r + 1) * G)));
    b.games.forEach((game, g) => {
      const total = game.picks.reduce((x, y) => x + y, 0);
      game.teams.forEach((team, i) => {
        let n = 0;
        for (let r = 0; r < N; r += 1) if (bank[r * G + g] === team) n += 1;
        near(n / N, game.picks[i] / total, 0.018, `${b.teams[team].name} in round ${game.round}:`);
      });
    });
  }
});

test("with no public picks yet, rivals are drawn from the ratings and nothing divides by zero", () => {
  const b = four({ picks: [[0, 0], [0, 0], [0, 0, 0, 0]] });
  const plan = planBracket(b, { size: 5, points: [1, 2] }, { sims: 500, rivals: 200 });
  assert.ok(plan.options.every((o) => Number.isFinite(o.win) && o.taken === 0));
});

test("everyone holding the same bracket splits the pot evenly", () => {
  const b = four({ picks: [[1, 0], [1, 0], [1, 0, 0, 0]] });
  const field = buildField(b, { size: 8, points: [1, 2] }, reachChances(b, false), { sims: 400, rivals: 100 });
  near(evaluate(field, [0, 2, 0]).win, 1 / 8, 1e-6);
});

test("a pool of one always wins, and a bigger pool is harder", () => {
  const b = four();
  const reach = reachChances(b, false);
  const win = (size: number) => evaluate(buildField(b, { size, points: [1, 2] }, reach, { sims: 2000, rivals: 500 }), [0, 2, 0]).win;
  near(win(1), 1, 1e-6);
  assert.ok(win(2) > win(5) && win(5) > win(50));
});

test("the pool chance matches playing the pool out one rival at a time", () => {
  const b = four();
  const reach = reachChances(b, false);
  const size = 6;
  const fast = evaluate(buildField(b, { size, points: [1, 2] }, reach, { sims: 6000, rivals: 3000, seed: 3 }), [0, 2, 2]).win;
  let s = 99;
  const next = () => (s = (s * 48271) % 2147483647) / 2147483647;
  const table = rivalTable(b, reach);
  const score = (p: ArrayLike<number>, w: number[]) => (p[0] === w[0] ? 1 : 0) + (p[1] === w[1] ? 1 : 0) + (p[2] === w[2] ? 2 : 0);
  let sum = 0;
  const N = 60_000;
  const rival = new Int16Array(3);
  for (let n = 0; n < N; n += 1) {
    const x = next() < winChance(b, b.games[0], 0, 1) ? 0 : 1;
    const y = next() < winChance(b, b.games[1], 2, 3) ? 2 : 3;
    const w = [x, y, next() < winChance(b, b.games[2], x, y) ? x : y];
    const mine = score([0, 2, 2], w);
    let [beaten, level] = [false, 1];
    for (let r = 1; r < size; r += 1) {
      drawRival(b, table, next, rival, 0);
      const theirs = score(rival, w);
      if (theirs > mine) beaten = true;
      else if (theirs === mine) level += 1;
    }
    if (!beaten) sum += 1 / level;
  }
  near(fast, sum / N, 0.012);
});

test("points are points, whatever they are counted in", () => {
  const rules = { size: 30, points: MARCH_POINTS };
  const tens = { size: 30, points: MARCH_POINTS.map((p) => p * 10) };
  const [a, b] = [rules, tens].map((r) => planBracket(march, r, { sims: 300, rivals: 200 }));
  assert.deepEqual([...a.options[0].picks], [...b.options[0].picks]);
  near(b.options[0].points, 10 * a.options[0].points, 1e-6);
});

test("searching beats just picking the best teams, on tournaments it never saw", () => {
  const plan = planBracket(march, { size: 30, points: MARCH_POINTS });
  assert.ok(plan.options.every((o) => consistent(march, o.picks)));
  assert.equal(new Set(plan.options.map((o) => o.champion)).size, plan.options.length, "one per champion");
  const best = Math.max(...plan.options.map((o) => o.win));
  assert.ok(best > plan.favourites.win && best > 2 * plan.fair, `${best} vs ${plan.favourites.win}`);
  const [submit] = plan.options;
  assert.ok(submit.level, "the one submitted is never clearly behind another");
  assert.ok(plan.options.filter((o) => o.level).every((o) => o.points <= submit.points));
});

test("the number shown is not the one the search flattered itself with", () => {
  const reach = reachChances(march, false);
  const small = { sims: 400, rivals: 300 };
  const rules = { size: 100, points: MARCH_POINTS };
  const field = buildField(march, rules, reach, { ...small, seed: 11 });
  const picks = climb(march, field, mostPoints(march, rules.points, reach), reach, false);
  const fresh = buildField(march, rules, reach, { sims: 6000, rivals: 1500, seed: 5 });
  assert.ok(evaluate(field, picks).win > evaluate(fresh, picks).win, "a search on few tournaments overfits them");
});

test("a bracket in play: points banked, points still possible, and the chance follows", () => {
  const b = four({ winners: ["a", "d", null] });
  const rules = { size: 10, points: [1, 2] };
  const right = evaluatePlayed(b, rules, [0, 3, 0], { sims: 2000, rivals: 500 });
  assert.deepEqual([right.points, right.possible, right.decided], [2, 4, 2]);
  const dead = evaluatePlayed(b, rules, [0, 2, 2], { sims: 2000, rivals: 500 });
  assert.deepEqual([dead.points, dead.possible], [1, 1], "their champion is already out");
  assert.ok(right.win > dead.win);
});

test("a finished tournament: last March's champion pick held up", () => {
  const champion = march.games[62].winner!;
  assert.equal(march.teams[champion].abbrev, "MICH");
  const perfect = march.games.map((g) => g.winner!);
  const s = evaluatePlayed(march, { size: 50, points: MARCH_POINTS }, perfect, { sims: 1, rivals: 4000 });
  assert.deepEqual([s.points, s.possible, s.decided], [192, 192, 63]);
  near(s.win, 1, 1e-6);
});
