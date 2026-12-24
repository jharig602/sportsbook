/**
 * Bracket pools: which bracket is likeliest to WIN one, not which is likeliest to be right.
 *
 * Points per correct pick, more each round, best total takes the pot. The bracket with the
 * most expected points is close to everybody's bracket, and in a pool of any size somebody
 * else holds nearly the same one with a lucky upset in it. So this scores a bracket by its
 * chance of finishing first against rivals who pick the way the public does.
 *
 * ## The pieces
 *
 * - **Who wins a game**: a normal curve on the gap between two ratings
 *   (`collector/brackets.py`, which says what they were checked against).
 * - **Who rivals pick**: ESPN's published share of brackets with each team winning each
 *   game. A rival is drawn from the final backwards so that a whole bracket is consistent
 *   and, over many rivals, every published share comes back exactly (`drawRival`).
 * - **The search**: from the best expected-points bracket behind each plausible champion,
 *   change one pick at a time while the pool chance keeps rising.
 *
 * ## Sampled, like `last-standing.ts`, and for the same reason
 *
 * The chance of beating a field over 63 linked games has no closed form. Seeds are fixed,
 * so every candidate is judged on the same simulated tournaments and a difference between
 * two is a difference. The search still learns the quirks of the tournaments it searched
 * on, so **every number shown is measured again on fresh ones** (`evaluate` with another
 * seed). Skipping that overstates the winner every time.
 */

export interface BracketTeam {
  id: string;
  name: string;
  abbrev: string;
  seed: number;
  region: number | null;
  record: string | null;
  rating: number;
  /** False when the rating is what this seed usually is: a play-in slot with no team yet. */
  rated: boolean;
}

export interface BracketGame {
  id: string;
  round: number;
  /** Team indexes, in bracket order. */
  teams: number[];
  /** The two ways in: a game below, or a team straight in on a bye. */
  sides: [Side, Side];
  /** Share of public brackets with each of `teams` winning this game. */
  picks: number[];
  winner: number | null;
  start: string | null;
  /** The posted moneyline once both teams are known: [team, price, team, price]. */
  line: [number, number, number, number] | null;
}
export type Side = { game: number } | { team: number };

export interface Bracket {
  kind: BracketKind;
  season: number;
  locks: string | null;
  observed: string | null;
  /** Public brackets counted, so an empty share table is visible as one. */
  brackets: number;
  rounds: string[];
  regions: Record<string, string>;
  teams: BracketTeam[];
  /** Sorted by round, so a game always comes after the two that feed it. */
  games: BracketGame[];
  model: { sd: number; hfa: number; homeRounds: number; games: number; asof: string };
}

export type BracketKind = "ncaab" | "cfp";

/** One pick per game: the team index taken to win it. */
export type Picks = Int16Array<ArrayBuffer>;

/* eslint-disable @typescript-eslint/no-explicit-any */
/** Read the collector's payload. Throws on a shape it does not know rather than guessing. */
export function readBracket(raw: any): Bracket {
  if (raw?.version !== 1 || !Array.isArray(raw.teams) || !Array.isArray(raw.games) || !raw.model) {
    throw new Error("Unrecognised bracket payload.");
  }
  const teams: BracketTeam[] = raw.teams;
  const index = new Map(teams.map((t, i) => [t.id, i]));
  const at = (id: string): number => {
    const i = index.get(id);
    if (i === undefined) throw new Error(`A bracket game names a team that is not in it (${id}).`);
    return i;
  };
  const ordered = [...raw.games].sort((a: any, b: any) => a.round - b.round);
  const games: BracketGame[] = [];
  for (const g of ordered) {
    const members: number[] = g.teams.map(at);
    const inside = new Set(members);
    // The games one round down whose teams all land here, then whoever is left on a bye.
    const below = games
      .map((x, i) => ({ x, i }))
      .filter(({ x }) => x.round === g.round - 1 && x.teams.every((t) => inside.has(t)));
    const covered = new Set(below.flatMap(({ x }) => x.teams));
    const sides: Side[] = [...below.map(({ i }) => ({ game: i })), ...members.filter((t) => !covered.has(t)).map((team) => ({ team }))];
    if (sides.length !== 2) throw new Error(`Round ${g.round} game has ${sides.length} ways in, not two.`);
    // Bracket order, so the page reads top to bottom the way a printed one does.
    sides.sort((a, b) => members.indexOf(first(a, games)) - members.indexOf(first(b, games)));
    games.push({
      id: String(g.id),
      round: g.round,
      teams: members,
      sides: sides as [Side, Side],
      picks: g.teams.map((id: string) => Number(g.picks?.[id]) || 0),
      winner: g.winner === null || g.winner === undefined ? null : at(g.winner),
      start: g.start ?? null,
      line: g.line ? [at(g.line[0][0]), g.line[0][1], at(g.line[1][0]), g.line[1][1]] : null,
    });
  }
  if (games.length !== teams.length - 1) throw new Error(`${teams.length} teams but ${games.length} games.`);
  return { ...raw, teams, games, brackets: raw.brackets ?? 0, regions: raw.regions ?? {}, rounds: raw.rounds ?? [] };
}

const first = (side: Side, games: BracketGame[]): number => ("team" in side ? side.team : games[side.game].teams[0]);

/** Standard normal CDF (Abramowitz and Stegun 7.1.26: good to 1e-7, far inside the model). */
function phi(z: number): number {
  const t = 1 / (1 + 0.3275911 * Math.abs(z) / Math.SQRT2);
  const x = Math.abs(z) / Math.SQRT2;
  const erf = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x);
  return z >= 0 ? (1 + erf) / 2 : (1 - erf) / 2;
}

const implied = (price: number) => (price > 0 ? 100 / (price + 100) : -price / (100 - price));

/**
 * Chance team `a` beats team `b` in this game.
 *
 * The ratings alone, unless a line is posted for exactly this matchup, when the two are
 * averaged: on the 96 first-round games there are lines for, neither was better than the
 * other by more than noise.
 */
export function winChance(bracket: Bracket, game: BracketGame, a: number, b: number): number {
  const { sd, hfa, homeRounds } = bracket.model;
  const [ta, tb] = [bracket.teams[a], bracket.teams[b]];
  const home = game.round <= homeRounds ? Math.sign(tb.seed - ta.seed) * hfa : 0;
  const rated = phi((ta.rating - tb.rating + home) / sd);
  const l = game.line;
  if (!l || !((l[0] === a && l[2] === b) || (l[0] === b && l[2] === a))) return rated;
  const [pa, pb] = l[0] === a ? [implied(l[1]), implied(l[3])] : [implied(l[3]), implied(l[1])];
  return (rated + pa / (pa + pb)) / 2;
}

/**
 * The exact chance of each team winning each game, `reach[g][i]` for `games[g].teams[i]`.
 * With `played`, games already decided count as decided.
 */
export function reachChances(bracket: Bracket, played: boolean): Float64Array[] {
  const reach: Float64Array[] = [];
  const entering = (side: Side): Array<[number, number]> =>
    "team" in side ? [[side.team, 1]] : bracket.games[side.game].teams.map((t, i) => [t, reach[side.game][i]]);
  for (const game of bracket.games) {
    const out = new Float64Array(game.teams.length);
    if (played && game.winner !== null) {
      out[game.teams.indexOf(game.winner)] = 1;
    } else {
      const [left, right] = game.sides.map(entering);
      for (const [a, pa] of left) {
        for (const [b, pb] of right) {
          if (pa === 0 || pb === 0) continue;
          const p = winChance(bracket, game, a, b);
          out[game.teams.indexOf(a)] += pa * pb * p;
          out[game.teams.indexOf(b)] += pa * pb * (1 - p);
        }
      }
    }
    reach.push(out);
  }
  return reach;
}

/** Points for a pick in each game, from points per round. */
const gamePoints = (bracket: Bracket, points: number[]): number[] =>
  bracket.games.map((g) => points[g.round - 1] ?? 0);

/**
 * The bracket with the most expected points, exactly: for each game and each team that could
 * win it, the best way to fill in everything below. `champion` fixes the last pick.
 */
export function mostPoints(bracket: Bracket, points: number[], reach: Float64Array[], champion?: number): Picks {
  const worth = gamePoints(bracket, points);
  const value: Float64Array[] = [];
  const best: number[] = [];
  const valueOf = (side: Side, team: number): number =>
    "team" in side ? (side.team === team ? 0 : -Infinity) : (value[side.game][bracket.games[side.game].teams.indexOf(team)] ?? -Infinity);
  const bestOf = (side: Side): number => ("team" in side ? 0 : value[side.game][best[side.game]]);
  bracket.games.forEach((game, g) => {
    const [l, r] = game.sides;
    value.push(Float64Array.from(game.teams, (t, i) =>
      worth[g] * reach[g][i] + Math.max(valueOf(l, t) + bestOf(r), valueOf(r, t) + bestOf(l))));
    best.push(value[g].indexOf(Math.max(...value[g])));
  });
  const picks = new Int16Array(bracket.games.length);
  const fill = (g: number, team: number) => {
    picks[g] = team;
    for (const side of bracket.games[g].sides) {
      if ("team" in side) continue;
      const below = bracket.games[side.game];
      fill(side.game, below.teams.includes(team) ? team : below.teams[best[side.game]]);
    }
  };
  const last = bracket.games.length - 1;
  fill(last, champion ?? bracket.games[last].teams[best[last]]);
  return picks;
}

/** Make `team` the winner of game `g`, and of everything on its way there. */
export function advance(bracket: Bracket, picks: Picks, g: number, team: number): Picks {
  const next = picks.slice();
  const out = next[g];
  const down = (i: number) => {
    next[i] = team;
    for (const side of bracket.games[i].sides) {
      if ("game" in side && bracket.games[side.game].teams.includes(team)) down(side.game);
    }
  };
  down(g);
  // Whoever was knocked out cannot win later games either; the new winner takes their place.
  for (let i = g + 1; i < next.length; i += 1) {
    if (next[i] === out && out !== team && bracket.games[i].teams.includes(team)) next[i] = team;
  }
  return next;
}

/** True when every winner picked also won the game before it. */
export function consistent(bracket: Bracket, picks: ArrayLike<number>): boolean {
  return picks.length === bracket.games.length && bracket.games.every((game, g) =>
    game.sides.some((side) => ("team" in side ? side.team : picks[side.game]) === picks[g]));
}

/** Mulberry32: small, fast, seeded, so the same question always gets the same answer. */
function random(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * What rivals pick, as something to draw from: for each game, each team's chance of being
 * the pick GIVEN that the pick there goes no further. A team picked to win the next game too
 * is decided by that game, so its share is the excess over its share one round later. Drawn
 * from the final backwards, that hands back every published share exactly.
 *
 * With no shares posted yet, rivals are taken to see the games as this app does. That is a
 * poor picture of a pool and the page says so.
 */
export function rivalTable(bracket: Bracket, reach: Float64Array[]): Float64Array[] {
  const share = bracket.games.map((game, g) => {
    const total = game.picks.reduce((a, b) => a + b, 0);
    const from = total > 0.5 ? game.picks : Array.from(reach[g]);
    const sum = from.reduce((a, b) => a + b, 0);
    return from.map((x) => x / sum);
  });
  const above = new Array<number>(bracket.games.length).fill(-1);
  bracket.games.forEach((game, g) => {
    for (const side of game.sides) if ("game" in side) above[side.game] = g;
  });
  return bracket.games.map((game, g) => {
    const later = above[g] < 0 ? null : bracket.games[above[g]];
    const excess = game.teams.map((t, i) => Math.max(0, share[g][i] - (later ? share[above[g]][later.teams.indexOf(t)] : 0)));
    const sum = excess.reduce((a, b) => a + b, 0);
    const from = sum > 0 ? excess : share[g];
    const total = sum > 0 ? sum : 1;
    let running = 0;
    return Float64Array.from(from, (x) => (running += x / total));
  });
}

/** One rival's bracket. */
export function drawRival(bracket: Bracket, table: Float64Array[], next: () => number, into: Int16Array, offset: number): void {
  for (let g = bracket.games.length - 1; g >= 0; g -= 1) into[offset + g] = -1;
  for (let g = bracket.games.length - 1; g >= 0; g -= 1) {
    const game = bracket.games[g];
    if (into[offset + g] < 0) {
      const u = next();
      const row = table[g];
      let i = 0;
      while (i < row.length - 1 && u >= row[i]) i += 1;
      into[offset + g] = game.teams[i];
    }
    const winner = into[offset + g];
    for (const side of game.sides) {
      if ("game" in side && bracket.games[side.game].teams.includes(winner)) into[offset + side.game] = winner;
    }
  }
}

export interface PoolRules {
  /** Brackets in the pool, yours included. */
  size: number;
  /** Points for a right pick in each round. */
  points: number[];
}

export interface Field {
  sims: number;
  /** `won[g][s]`: who won game g in simulated tournament s. */
  won: Int16Array[];
  worth: number[];
  width: number;
  /** `pays[s * width + score]`: your share of first place with that score in tournament s. */
  pays: Float32Array;
}

/** Tournaments simulated per search. The judge plays twice as many. */
export const SIMS = 4000;
/** A twelve-team playoff is a sixth of the work, so it gets four times the precision. */
const simsFor = (bracket: Bracket) => (bracket.games.length < 20 ? 4 * SIMS : SIMS);
export const RIVALS = 1500;

/** The largest amount every round's points divide by, so 10-20-40 costs what 1-2-4 does. */
export function pointUnit(points: number[]): number {
  const gcd = (a: number, b: number): number => (b === 0 ? a : gcd(b, a % b));
  return points.filter((p) => p > 0).reduce((a, b) => gcd(a, b), 0) || 1;
}

/**
 * Simulated tournaments, and what every possible score would be worth in each.
 *
 * Rivals are a bank of drawn brackets rather than a pool of exactly `size`: within one
 * tournament they are independent, so the bank gives the chance of any one of them scoring
 * below you or level with you, and the rest is arithmetic for a pool of any size. Ties for
 * first split it, which is what a tiebreaker does on average.
 */
export function buildField(
  bracket: Bracket,
  rules: PoolRules,
  reach: Float64Array[],
  { seed = 1, sims = simsFor(bracket), rivals = RIVALS, played = false }: { seed?: number; sims?: number; rivals?: number; played?: boolean } = {},
): Field {
  const next = random(seed);
  const G = bracket.games.length;
  const unit = pointUnit(rules.points);
  const worth = gamePoints(bracket, rules.points).map((p) => Math.round(p / unit));
  const width = worth.reduce((a, b) => a + b, 0) + 1;

  const table = rivalTable(bracket, reach);
  const bank = new Int16Array(rivals * G);
  for (let r = 0; r < rivals; r += 1) drawRival(bracket, table, next, bank, r * G);

  // For each game and team, who in the bank has it: added in whole columns below.
  const holds = bracket.games.map((game, g) => {
    const by = new Map<number, Uint16Array>();
    for (const t of game.teams) by.set(t, new Uint16Array(rivals));
    for (let r = 0; r < rivals; r += 1) by.get(bank[r * G + g])![r] = worth[g];
    return by;
  });
  const chance = new Map<number, number>();
  const T = bracket.teams.length;
  const beats = (g: number, a: number, b: number): number => {
    const key = (g * T + a) * T + b;
    let p = chance.get(key);
    if (p === undefined) chance.set(key, (p = winChance(bracket, bracket.games[g], a, b)));
    return p;
  };

  const won = bracket.games.map(() => new Int16Array(sims));
  const pays = new Float32Array(sims * width);
  const scores = new Uint16Array(rivals);
  const counts = new Uint32Array(width);
  const n = rules.size;
  for (let s = 0; s < sims; s += 1) {
    scores.fill(0);
    for (let g = 0; g < G; g += 1) {
      const game = bracket.games[g];
      const [l, r] = game.sides;
      const a = "team" in l ? l.team : won[l.game][s];
      const b = "team" in r ? r.team : won[r.game][s];
      const winner = played && game.winner !== null ? game.winner : next() < beats(g, a, b) ? a : b;
      won[g][s] = winner;
      const column = holds[g].get(winner)!;
      for (let i = 0; i < rivals; i += 1) scores[i] += column[i];
    }
    counts.fill(0);
    for (let i = 0; i < rivals; i += 1) counts[scores[i]] += 1;
    let below = 0;
    for (let v = 0; v < width; v += 1) {
      const level = counts[v] / rivals;
      const under = below / rivals;
      // Sum over how many of the n-1 rivals tie: ((under + level)^n - under^n) / (n * level).
      pays[s * width + v] = level > 0 ? ((under + level) ** n - under ** n) / (n * level) : under ** (n - 1);
      below += counts[v];
    }
  }
  return { sims, won, worth, width, pays };
}

/** Chance of finishing first with these picks, ties split, and the average score. */
export function evaluate(field: Field, picks: ArrayLike<number>): { win: number; points: number } {
  const score = scoresOf(field, picks);
  return { win: average(field, score), points: score.reduce((a, b) => a + b, 0) / field.sims };
}

function scoresOf(field: Field, picks: ArrayLike<number>): Int32Array {
  const score = new Int32Array(field.sims);
  for (let g = 0; g < field.won.length; g += 1) {
    const [w, p, t] = [field.won[g], field.worth[g], picks[g]];
    for (let s = 0; s < field.sims; s += 1) if (w[s] === t) score[s] += p;
  }
  return score;
}

function average(field: Field, score: Int32Array): number {
  let sum = 0;
  for (let s = 0; s < field.sims; s += 1) sum += field.pays[s * field.width + score[s]];
  return sum / field.sims;
}

/**
 * Change one pick at a time while the pool chance rises. `keep` holds the champion still, so
 * each champion's best bracket can be compared with the others'.
 */
export function climb(bracket: Bracket, field: Field, start: Picks, reach: Float64Array[], keep: boolean): Picks {
  let picks = start;
  let score = scoresOf(field, picks);
  let best = average(field, score);
  const last = bracket.games.length - 1;
  const trial = new Int32Array(field.sims);
  for (let pass = 0; pass < 12; pass += 1) {
    let improved = false;
    for (let g = last; g >= 0; g -= 1) {
      const game = bracket.games[g];
      for (let i = 0; i < game.teams.length; i += 1) {
        const team = game.teams[i];
        // A team with almost no chance of getting there cannot be worth picking.
        if (team === picks[g] || reach[g][i] < 0.004) continue;
        const next = advance(bracket, picks, g, team);
        if (keep && next[last] !== picks[last]) continue;
        trial.set(score);
        for (let k = 0; k <= last; k += 1) {
          if (next[k] === picks[k]) continue;
          const [w, p, was, now] = [field.won[k], field.worth[k], picks[k], next[k]];
          for (let s = 0; s < field.sims; s += 1) {
            if (w[s] === now) trial[s] += p;
            else if (w[s] === was) trial[s] -= p;
          }
        }
        const value = average(field, trial);
        if (value > best + 1e-6) {
          [picks, best, improved] = [next, value, true];
          score = trial.slice();
        }
      }
    }
    if (!improved) break;
  }
  return picks;
}

/**
 * Your share of the pot in each simulated tournament, for telling two brackets apart: they
 * were judged on the same tournaments, so the spread of the DIFFERENCE is what matters, and
 * it is far smaller than either one's own.
 */
function payouts(field: Field, picks: ArrayLike<number>): Float32Array {
  const score = scoresOf(field, picks);
  return Float32Array.from(score, (v, s) => field.pays[s * field.width + v]);
}

/** Whether `a` beats `b` by more than the simulation could produce by luck. */
function clearlyBetter(a: Float32Array, b: Float32Array): boolean {
  let [sum, squares] = [0, 0];
  for (let s = 0; s < a.length; s += 1) {
    const d = a[s] - b[s];
    sum += d;
    squares += d * d;
  }
  const mean = sum / a.length;
  const error = Math.sqrt(Math.max(0, squares / a.length - mean * mean) / a.length);
  return mean > error;
}

export interface Candidate {
  champion: number;
  picks: Picks;
  /** Measured on tournaments the search never saw. */
  win: number;
  points: number;
  /** Chance this champion wins it all, and the share of public brackets that have them. */
  title: number;
  taken: number;
  /** Too close to the best one for the simulation to separate them. */
  level: boolean;
}

export interface BracketPlan {
  /** The one to submit first, then by pool chance. */
  options: Candidate[];
  /** The most-expected-points bracket, for comparison: what "just pick the best teams" is worth. */
  favourites: Candidate;
  /** An even share of the pool. */
  fair: number;
  reach: Float64Array[];
}

/** How many champions to build a bracket behind. */
export const CHAMPIONS = 8;

/**
 * The brackets worth submitting, one behind each plausible champion, best first.
 *
 * The first is the likeliest to win the pool -- unless others are within the simulation's
 * own error of it, when the one with the most expected points goes first. Those are known
 * exactly, and choosing between coin flips by which simulated luckier is how a search
 * talks itself into an 11th seed.
 *
 * Results so far are ignored: this answers "what should I submit", which is only a question
 * before the first game. `evaluatePlayed` is for a bracket already in.
 */
export function planBracket(bracket: Bracket, rules: PoolRules, options: { sims?: number; rivals?: number } = {}): BracketPlan {
  const reach = reachChances(bracket, false);
  const last = bracket.games.length - 1;
  const final = bracket.games[last];
  const search = buildField(bracket, rules, reach, { ...options, seed: 11 });
  const judge = buildField(bracket, rules, reach, { ...options, sims: 2 * (options.sims ?? simsFor(bracket)), seed: 29 });
  const total = final.picks.reduce((a, b) => a + b, 0);
  const candidate = (picks: Picks): Candidate => {
    const i = final.teams.indexOf(picks[last]);
    const { win, points } = evaluate(judge, picks);
    return { champion: picks[last], picks, win, points: points * pointUnit(rules.points), title: reach[last][i], taken: total > 0.5 ? final.picks[i] / total : 0, level: false };
  };
  const champions = final.teams
    .map((team, i) => ({ team, chance: reach[last][i] }))
    .sort((a, b) => b.chance - a.chance)
    .slice(0, CHAMPIONS);
  const found = champions
    .map(({ team }) => candidate(climb(bracket, search, mostPoints(bracket, rules.points, reach, team), reach, true)))
    .sort((a, b) => b.win - a.win);
  const top = payouts(judge, found[0].picks);
  for (const c of found) c.level = c === found[0] || !clearlyBetter(top, payouts(judge, c.picks));
  const submit = found.filter((c) => c.level).reduce((a, b) => (b.points > a.points ? b : a));
  return {
    options: [submit, ...found.filter((c) => c !== submit)],
    favourites: candidate(mostPoints(bracket, rules.points, reach)),
    fair: 1 / rules.size,
    reach,
  };
}

export interface Standing {
  /** Points already banked, the most still possible, and the chance of finishing first. */
  points: number;
  possible: number;
  win: number;
  decided: number;
}

/** Where a submitted bracket stands, given what has been played. */
export function evaluatePlayed(bracket: Bracket, rules: PoolRules, picks: ArrayLike<number>, options: { sims?: number; rivals?: number } = {}): Standing {
  const worth = gamePoints(bracket, rules.points);
  const out = new Set<number>();
  let [points, possible, decided] = [0, 0, 0];
  bracket.games.forEach((game, g) => {
    if (game.winner === null) {
      if (!out.has(picks[g])) possible += worth[g];
      return;
    }
    decided += 1;
    if (game.winner === picks[g]) points += worth[g];
    // Whoever lost this game is out, and so is anyone who never got to it.
    for (const t of game.teams) if (t !== game.winner) out.add(t);
  });
  // The public's picks stand whatever has happened since, so rivals are drawn as they were.
  const field = buildField(bracket, rules, reachChances(bracket, false), { ...options, seed: 29, played: true });
  return { points, possible: points + possible, decided, win: evaluate(field, picks).win };
}
