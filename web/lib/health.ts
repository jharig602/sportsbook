/**
 * When something in the app has broken, and what to say about it.
 *
 * In November 2026 the grading step failed 33 runs in a row over twelve days. The odds kept
 * updating, so the board looked fresh, while every push after that step (results, survivor)
 * was skipped. Separately the survivor reminder answered "already sent" for weeks from
 * inside green runs. Neither was visible without going looking.
 *
 * So there are three kinds of check, and each exists because the others miss something:
 *
 *   - **what each step reported** at the end of its run, including the ones allowed to fail
 *     quietly (`collector/report_health.py`);
 *   - **that anything ran at all**, asked by Vercel's own clock (`/api/heartbeat`), since a
 *     GitHub that has stopped running cannot report that it has;
 *   - **that the thing was actually done**: a reminder went out, a bracket loaded. A step
 *     that succeeds at doing nothing passes both checks above.
 *
 * Pure: state and facts in, state and a message out. `health-db.ts` does the reading,
 * locking and sending.
 */
import { formatKickoff } from "./format";
import { centralHour } from "./result-push";

const HOUR = 3_600_000;

export type Outcome = "success" | "failure" | "cancelled" | "skipped";

interface Piece {
  /** For "Working again: ..." and the settings list. */
  name: string;
  /** The alert itself, as a sentence. */
  broken: string;
  /** Hours of unbroken failure before it is news. Default `FAILING_HOURS`. */
  hours?: number;
  /** Only matters while there are survivor picks to make. */
  regularSeason?: boolean;
  /** Matters outside football season too. */
  allYear?: boolean;
}

/** Every step that reports, by the id it has in the workflows. Unknown ids are ignored. */
export const PIECES: Record<string, Piece> = {
  setup: { name: "the updater", broken: "The updater can't start" },
  odds_ncaaf: { name: "college odds", broken: "College odds aren't updating" },
  odds_nfl: { name: "NFL odds", broken: "NFL odds aren't updating" },
  other_books: { name: "other books' prices", broken: "Other books' prices aren't updating" },
  kalshi: { name: "Kalshi prices", broken: "Kalshi prices aren't updating" },
  scores: { name: "final scores", broken: "Final scores aren't coming in" },
  props: { name: "prop settling", broken: "Prop bets aren't settling on their own" },
  grading: { name: "grading", broken: "Results aren't being graded" },
  // Its page empties from Sunday night to Tuesday evening, about 50 hours, every week.
  popularity: { name: "survivor pick percentages", broken: "Survivor pick percentages aren't updating", hours: 72, regularSeason: true },
  shop_picks: { name: "the line-shopping record", broken: "Line-shopping picks aren't being recorded" },
  daily: { name: "bet of the day", broken: "The bet of the day isn't going out" },
  favourite: { name: "your team's push", broken: "Your team's weekly push isn't going out" },
  promo_expiry: { name: "promo reminders", broken: "Expiring-promo reminders aren't going out" },
  results_push: { name: "win and loss pushes", broken: "Win and loss pushes aren't going out" },
  kickoff: { name: "kickoff pushes and the update timer", broken: "Kickoff pushes and the update timer aren't running" },
  brackets: { name: "tournament brackets", broken: "Tournament brackets aren't loading", allYear: true },
  survivor: { name: "survivor reminders", broken: "Survivor reminders aren't going out", regularSeason: true },
  prune: { name: "database cleanup", broken: "Old data isn't being cleared out, so the database could fill up" },
};

/** Two failures in a row, at least this far apart. Of 387 runs in the 2026 season, three
 *  failed once and passed the next time; every longer streak was real. */
export const FAILING_RUNS = 2;
export const FAILING_HOURS = 2;

/** No update for this long. The longest ordinary gap in 2026 was 32 hours, midweek. */
export const SILENT_HOURS = 36;
/** Tighter when a game is close: the timer runs every three hours then, but not overnight. */
export const SILENT_NEAR_HOURS = 14;
const NEAR_KICKOFF_HOURS = 12;

/** A reminder is due each weekend; by Sunday morning one should be this recent. */
export const REMINDER_HOURS = 36;

export interface PieceState {
  ok: string | null;
  fails: number;
  since: string | null;
  at: string;
}

export interface HealthState {
  pieces: Record<string, PieceState>;
  /** When `collect` last reported, whatever it reported. */
  lastUpdate: string | null;
  /** When Vercel's clock last asked. */
  lastHeartbeat: string | null;
  /** Steps the last update never reached, because one before them failed. */
  skipped: string[];
  /** Problems already announced: when, how many times, and what to call them once fixed. */
  told: Record<string, { at: string; times: number; name: string }>;
}

export const EMPTY: HealthState = { pieces: {}, lastUpdate: null, lastHeartbeat: null, skipped: [], told: {} };

export function parseHealth(json: string | null): HealthState {
  try {
    const raw = json ? JSON.parse(json) : null;
    if (!raw || typeof raw !== "object") return EMPTY;
    return {
      pieces: raw.pieces ?? {},
      lastUpdate: raw.lastUpdate ?? null,
      lastHeartbeat: raw.lastHeartbeat ?? null,
      skipped: Array.isArray(raw.skipped) ? raw.skipped : [],
      told: raw.told ?? {},
    };
  } catch {
    return EMPTY;
  }
}

export interface Report {
  workflow: string;
  steps: Record<string, Outcome>;
}

const OUTCOMES = new Set(["success", "failure", "cancelled", "skipped"]);

/** What a workflow posted, cut down to steps and outcomes this knows, or null. */
export function parseReport(raw: unknown): Report | null {
  const r = raw as { workflow?: unknown; steps?: unknown } | null;
  if (!r || typeof r.workflow !== "string" || !r.steps || typeof r.steps !== "object") return null;
  const steps = Object.fromEntries(
    Object.entries(r.steps).filter(([id, o]) => Object.hasOwn(PIECES, id) && OUTCOMES.has(o as string)),
  ) as Report["steps"];
  return Object.keys(steps).length > 0 ? { workflow: r.workflow, steps } : null;
}

/** Fold one run's report in. A skipped step says nothing about itself either way. */
export function applyReport(state: HealthState, report: Report, now: Date): HealthState {
  const at = now.toISOString();
  const pieces = { ...state.pieces };
  for (const [id, outcome] of Object.entries(report.steps)) {
    if (outcome === "skipped") continue;
    const was = pieces[id];
    pieces[id] =
      outcome === "success"
        ? { ok: at, fails: 0, since: null, at }
        : { ok: was?.ok ?? null, fails: (was?.fails ?? 0) + 1, since: was?.since ?? at, at };
  }
  if (report.workflow !== "collect") return { ...state, pieces };
  const skipped = Object.keys(report.steps).filter((id) => report.steps[id] === "skipped");
  return { ...state, pieces, lastUpdate: at, skipped };
}

function central(now: Date): { month: number; day: number; weekday: string; year: number } {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Chicago", year: "numeric", month: "numeric", day: "numeric", weekday: "short",
  }).formatToParts(now);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return { month: Number(get("month")), day: Number(get("day")), weekday: get("weekday"), year: Number(get("year")) };
}

/** Late August to the Super Bowl. From the calendar, not the schedule: a collector that has
 *  been dead for a week has no games ahead of it, which must not read as the off-season. */
export function inSeason(now: Date): boolean {
  const { month, day } = central(now);
  return month >= 9 || month === 1 || (month === 8 && day >= 25) || (month === 2 && day <= 15);
}

/** Weeks 1 to 18, near enough, when there is a survivor pick to make. */
export function survivorSeason(now: Date): boolean {
  const { month, day } = central(now);
  return month >= 9 || (month === 1 && day <= 8);
}

/** Sunday from 8 AM Central: the weekend's reminder should have gone out by now. */
export function reminderCheckDue(now: Date): boolean {
  return survivorSeason(now) && central(now).weekday === "Sun" && centralHour(now) >= 8;
}

/**
 * The tournament whose bracket should have loaded by now and has not much time left to.
 *
 * March Madness: the Monday after Selection Sunday (the Sunday from the 12th to the 18th)
 * until play starts on Thursday. The playoff: the Tuesday after its Sunday in early
 * December, for nine days. Outside those it is either too early or too late to matter.
 */
export function bracketDue(now: Date): { kind: "ncaab" | "cfp"; season: number } | null {
  const { month, day, year } = central(now);
  const sundayFrom = (m: number, first: number) => first + ((7 - new Date(Date.UTC(year, m - 1, first)).getUTCDay()) % 7);
  if (month === 3) {
    const selection = sundayFrom(3, 12);
    const due = day > selection && day <= selection + 4 && !(day === selection + 1 && centralHour(now) < 8);
    if (due) return { kind: "ncaab", season: year };
  }
  if (month === 12) {
    const selection = sundayFrom(12, 2);
    if (day >= selection + 2 && day <= selection + 10) return { kind: "cfp", season: year };
  }
  return null;
}

export interface Facts {
  /** The last time odds were recorded, from the odds themselves. */
  lastPoll: number | null;
  kickoffs: number[];
  /** A weekend reminder was due and none went out. */
  reminderMissed: boolean;
  bracketMissing: "ncaab" | "cfp" | null;
}

export interface Problem {
  key: string;
  name: string;
  title: string;
  detail: string;
}

export function problems(state: HealthState, facts: Facts, now: Date): Problem[] {
  const at = now.getTime();
  const out: Problem[] = [];
  const season = inSeason(now);

  if (season) {
    const last = Math.max(Date.parse(state.lastUpdate ?? "") || 0, facts.lastPoll ?? 0);
    const silent = (at - last) / HOUR;
    const near = facts.kickoffs.some((k) => k > at && k - at <= NEAR_KICKOFF_HOURS * HOUR);
    // Nothing recorded at all is a new installation, not a stopped one.
    if (last > 0 && silent > (near ? SILENT_NEAR_HOURS : SILENT_HOURS)) {
      out.push({
        key: "updates",
        name: "updates",
        title: "Updates have stopped",
        detail: `Nothing has run for ${Math.floor(silent)} hours, so odds and results are out of date.`,
      });
    }
  }

  for (const [id, piece] of Object.entries(PIECES)) {
    const s = state.pieces[id];
    if (!s?.since || s.fails < FAILING_RUNS) continue;
    if (!season && !piece.allYear) continue;
    if (piece.regularSeason && !survivorSeason(now)) continue;
    if (at - Date.parse(s.since) < (piece.hours ?? FAILING_HOURS) * HOUR) continue;
    out.push({
      key: id,
      name: piece.name,
      title: piece.broken,
      detail: `It has failed ${s.fails} times in a row since ${formatKickoff(s.since)} Eastern.`,
    });
  }

  if (facts.reminderMissed && !out.some((p) => p.key === "survivor")) {
    out.push({
      key: "survivor_missed",
      name: "survivor reminders",
      title: "Your survivor reminder didn't go out",
      detail: centralHour(now) < 10 ? "Check your pick now. It locks at 11am Eastern." : "Check that this week's pick was in.",
    });
  }
  if (facts.bracketMissing && !out.some((p) => p.key === "brackets")) {
    out.push({
      key: "bracket_missing",
      name: "the tournament bracket",
      title: facts.bracketMissing === "ncaab" ? "The March Madness bracket hasn't loaded" : "The playoff bracket hasn't loaded",
      detail: "It is out, but the app doesn't have it, so there are no picks to copy yet.",
    });
  }
  return out;
}

/** Hours to wait before saying it again: a day, then two, then four. Something you have
 *  decided to live with should not cost you the channel. */
const repeatAfter = (times: number) => 24 * 2 ** (times - 1);

export interface Decision {
  message: { title: string; body: string } | null;
  /** What `told` becomes once a phone has it. Nothing changes if none does. */
  told: HealthState["told"];
}

export function decide(state: HealthState, found: Problem[], now: Date): Decision {
  const at = now.toISOString();
  const live = new Set(found.map((p) => p.key));
  const due = found.filter((p) => {
    const was = state.told[p.key];
    return !was || now.getTime() - Date.parse(was.at) >= repeatAfter(was.times) * HOUR;
  });
  const fixed = Object.entries(state.told).filter(([key]) => !live.has(key));

  const told = Object.fromEntries(Object.entries(state.told).filter(([key]) => live.has(key)));
  for (const p of due) told[p.key] = { at, times: (told[p.key]?.times ?? 0) + 1, name: p.name };
  if (due.length === 0 && fixed.length === 0) return { message: null, told };

  const again = [...new Set(fixed.map(([, f]) => f.name))].join(", ");
  if (due.length === 0) {
    return { message: { title: "Dissent is working again", body: `Back to normal: ${again}.` }, told };
  }
  const repeat = due.every((p) => (state.told[p.key]?.times ?? 0) > 0);
  const off = ["results_push", "survivor"].filter((id) => state.skipped.includes(id) && !live.has(id));
  const body = [
    due.length === 1 ? due[0].detail : `${due.map((p) => p.title).join(". ")}.`,
    off.length > 0 ? `${off.length === 2 ? "Result and survivor" : off[0] === "survivor" ? "Survivor" : "Result"} pushes are off until it's fixed.` : "",
    again ? `Back to normal: ${again}.` : "",
  ].filter(Boolean).join(" ");
  const title = due.length === 1 ? due[0].title : `${due.length} things in Dissent are broken`;
  return { message: { title: repeat ? `Still broken: ${title}` : title, body }, told };
}
