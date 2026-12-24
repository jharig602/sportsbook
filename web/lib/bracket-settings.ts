/**
 * What the bracket pages remember: each pool's size and scoring, and the bracket submitted.
 *
 * A submitted pick is stored by PLACE ("2.11", the 11 seed in region 2), not by team. A
 * play-in slot has no team until two days after the bracket comes out, so a bracket saved on
 * Sunday would otherwise lose that pick on Tuesday, when the slot becomes somebody.
 */
import { consistent, pointUnit, type Bracket, type BracketKind, type Picks, type PoolRules } from "./bracket";

export const KINDS: BracketKind[] = ["ncaab", "cfp"];
export const KIND_LABEL: Record<BracketKind, string> = { ncaab: "March Madness", cfp: "College playoff" };

/** Thirty is the owner's guess at both pools (2026-12-24). */
export const DEFAULT_RULES: Record<BracketKind, PoolRules> = {
  ncaab: { size: 30, points: [1, 2, 4, 8, 16, 32] },
  cfp: { size: 30, points: [1, 2, 4, 8] },
};

export const MAX_POOL = 5000;
/** Games in each round, for what a perfect bracket totals. */
const GAMES: Record<BracketKind, number[]> = { ncaab: [32, 16, 8, 4, 2, 1], cfp: [4, 4, 2, 1] };
/** Distinct scores a bracket could have. The engine keeps a table this wide for every
 *  simulated tournament, so an odd scoring could ask for gigabytes. ESPN's 10 to 320 is 193. */
const MAX_SCORES = 5000;

export type AllRules = Record<BracketKind, PoolRules>;

/** One pool's rules, or null if they make no sense. */
export function parseRules(kind: BracketKind, raw: unknown): PoolRules | null {
  const r = raw as Partial<PoolRules> | null;
  const size = Number(r?.size);
  const points = Array.isArray(r?.points) ? r.points.map(Number) : [];
  if (!Number.isInteger(size) || size < 2 || size > MAX_POOL) return null;
  if (points.length !== DEFAULT_RULES[kind].points.length) return null;
  if (points.some((p) => !Number.isInteger(p) || p < 0) || points.every((p) => p === 0)) return null;
  if (points.reduce((sum, p, r) => sum + p * GAMES[kind][r], 0) / pointUnit(points) > MAX_SCORES) return null;
  return { size, points };
}

export function parseAllRules(json: string | null): AllRules {
  const out: AllRules = { ...DEFAULT_RULES };
  try {
    const raw = json ? JSON.parse(json) : {};
    for (const kind of KINDS) out[kind] = parseRules(kind, raw?.[kind]) ?? DEFAULT_RULES[kind];
  } catch {
    // Unreadable settings read as none chosen.
  }
  return out;
}

/** Game id to place picked to win it. */
export type StoredPicks = Record<string, string>;
export type StoredEntries = Record<string, { picks: StoredPicks; savedAt: string }>;

export const entryKey = (kind: BracketKind, season: number) => `${kind}:${season}`;

export function parseEntries(json: string | null): StoredEntries {
  try {
    const raw = json ? JSON.parse(json) : {};
    const out: StoredEntries = {};
    for (const [key, value] of Object.entries(raw ?? {})) {
      const v = value as { picks?: unknown; savedAt?: unknown };
      if (!/^(ncaab|cfp):\d{4}$/.test(key) || !v?.picks || typeof v.picks !== "object") continue;
      const picks = Object.fromEntries(Object.entries(v.picks).filter(([, p]) => typeof p === "string")) as StoredPicks;
      out[key] = { picks, savedAt: String(v.savedAt ?? "") };
    }
    return out;
  } catch {
    return {};
  }
}

const place = (bracket: Bracket, team: number) => `${bracket.teams[team].region ?? 0}.${bracket.teams[team].seed}`;

export function storePicks(bracket: Bracket, picks: ArrayLike<number>): StoredPicks {
  return Object.fromEntries(bracket.games.map((g, i) => [g.id, place(bracket, picks[i])]));
}

/** The stored bracket back as picks, or null when it does not fit this one. */
export function readPicks(bracket: Bracket, stored: StoredPicks | undefined): Picks | null {
  if (!stored) return null;
  const picks = new Int16Array(bracket.games.length);
  for (let g = 0; g < bracket.games.length; g += 1) {
    const at = stored[bracket.games[g].id];
    const team = bracket.games[g].teams.find((t) => place(bracket, t) === at);
    if (team === undefined) return null;
    picks[g] = team;
  }
  return consistent(bracket, picks) ? picks : null;
}

/** The picks as text, a line per round and region, to fill in the pool's own form from. */
export function picksText(bracket: Bracket, picks: ArrayLike<number>): string {
  const lines: string[] = [];
  bracket.rounds.forEach((label, r) => {
    const games = bracket.games.map((g, i) => ({ g, i })).filter(({ g }) => g.round === r + 1);
    if (games.length === 0) return;
    lines.push(label.toUpperCase());
    const byRegion = new Map<string, string[]>();
    for (const { g, i } of games) {
      const regions = new Set(g.teams.map((t) => bracket.teams[t].region));
      const name = regions.size === 1 ? (bracket.regions[String([...regions][0])] ?? "") : "";
      const t = bracket.teams[picks[i]];
      byRegion.set(name, [...(byRegion.get(name) ?? []), `${t.seed} ${t.name}`]);
    }
    for (const [name, teams] of byRegion) lines.push(`${name && byRegion.size > 1 ? `${name}: ` : ""}${teams.join(", ")}`);
    lines.push("");
  });
  return lines.join("\n").trim();
}
