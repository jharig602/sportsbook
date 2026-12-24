import Link from "next/link";

import { BracketBoard } from "@/components/BracketBoard";
import { BracketRules } from "@/components/BracketRules";
import { CopyPicks } from "@/components/CopyPicks";
import { Card, Empty, NotAdvice, PageHeader, Segmented } from "@/components/ui";
import { evaluatePlayed, planBracket, type Bracket, type BracketKind, type BracketPlan, type PoolRules } from "@/lib/bracket";
import { getBracket, getEntries, getRules } from "@/lib/bracket-db";
import { entryKey, KIND_LABEL, KINDS, picksText, readPicks } from "@/lib/bracket-settings";
import { formatKickoff } from "@/lib/format";

export const dynamic = "force-dynamic";

const percent = (v: number) => (v > 0 && v < 0.001 ? "<0.1%" : `${(100 * v).toFixed(1)}%`);

/** One plan per bracket and set of rules: a few seconds of arithmetic with one answer. */
const plans = new Map<string, BracketPlan>();
function planFor(bracket: Bracket, rules: PoolRules): BracketPlan {
  const key = JSON.stringify([bracket.kind, bracket.season, bracket.locks && bracket.locks < (bracket.observed ?? "") ? "locked" : bracket.observed, rules]);
  let plan = plans.get(key);
  if (!plan) {
    plan = planBracket(bracket, rules);
    if (plans.size >= 12) plans.delete(plans.keys().next().value!);
    plans.set(key, plan);
  }
  return plan;
}

const WAITING: Record<BracketKind, string> = {
  ncaab: "The next bracket comes out on Selection Sunday, in mid-March. It shows up here on its own that night, with four days to fill yours in.",
  cfp: "The next playoff field comes out in early December and shows up here on its own.",
};

export default async function BracketsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const query = await searchParams;
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
  const now = new Date();
  // Whichever is nearer: the playoff through January, March Madness from February on.
  const inSeason: BracketKind = now.getUTCMonth() >= 7 || now.getUTCMonth() === 0 ? "cfp" : "ncaab";
  const kind = KINDS.find((k) => k === one(query.t)) ?? inSeason;
  const [bracket, allRules, entries] = await Promise.all([getBracket(kind), getRules(), getEntries()]);
  const rules = allRules[kind];

  const header = (
    <>
      <PageHeader title="Brackets" subtitle="Built to win the pool, not just to be right">
        <Link href="/survivor" className="text-[12px] text-sky-400">&larr; Survivor</Link>
      </PageHeader>
      <Segmented options={KINDS.map((key) => ({ key, label: KIND_LABEL[key] }))} active={kind} hrefFor={(k) => `/brackets?t=${k}`} />
    </>
  );
  if (!bracket) {
    return (
      <>
        {header}
        <Empty title="No bracket yet" detail={WAITING[kind]} />
      </>
    );
  }

  const plan = planFor(bracket, rules);
  const name = (t: number) => bracket.teams[t].name;
  const asked = plan.options.find((o) => bracket.teams[o.champion].abbrev === one(query.champ));
  const chosen = asked ?? plan.options[0];
  const saved = readPicks(bracket, entries[entryKey(kind, bracket.season)]?.picks);
  const started = bracket.locks !== null && Date.parse(bracket.locks) <= now.getTime();
  const decided = bracket.games.filter((g) => g.winner !== null).length;
  const finished = decided === bracket.games.length;
  const shown = saved && !asked ? saved : chosen.picks;
  // A bracket submitted to the pool but never saved here can still be entered afterwards.
  const entering = started && !finished && !saved && one(query.enter) === "1";
  const standing = started ? evaluatePlayed(bracket, rules, shown) : null;
  const savedNow = saved && !started ? evaluatePlayed(bracket, rules, saved) : null;
  const unrated = bracket.teams.filter((t) => !t.rated).length;
  const label = kind === "ncaab" ? `${bracket.season} March Madness` : `${bracket.season} college playoff`;

  return (
    <>
      {header}

      {started ? (
        <Card className="mb-3 border-amber-700/40 px-3.5 py-3">
          <p className="text-[13px] text-slate-300">
            <span className="font-medium text-amber-300">{saved ? "Locked." : "Practice."}</span>{" "}
            {saved
              ? `Your ${label} bracket is in.`
              : `The ${label} bracket ${finished ? "is over" : "has locked"}. This is what the app would have submitted before it started, against how it went.`}
          </p>
          {!saved ? <p className="mt-1 text-[11px] leading-relaxed text-slate-500">{WAITING[kind]}</p> : null}
          {!saved && !finished && !entering ? (
            <Link href={`/brackets?t=${kind}&enter=1`} className="mt-1.5 inline-block text-[12px] text-sky-400">
              Already in a pool? Enter the bracket you submitted &rarr;
            </Link>
          ) : null}
          {entering ? <p className="mt-1.5 text-[12px] text-sky-300">Tap your picks below, then save at the bottom.</p> : null}
        </Card>
      ) : null}

      <BracketRules key={`${kind}-${rules.size}-${rules.points.join()}`} kind={kind} rules={rules} rounds={bracket.rounds} />

      {standing ? (
        <Card className="mb-3 px-3.5 py-3">
          <p className="text-[13px] text-slate-300">
            <span className="tabular text-[17px] font-semibold text-slate-50">{standing.points}</span> points
            {finished ? "" : <> · <span className="tabular">{standing.possible}</span> still possible</>} ·{" "}
            <span className="tabular font-medium text-slate-100">{percent(standing.win)}</span>{" "}
            {finished ? "chance that wins a pool this size" : "to win the pool from here"}
          </p>
          <p className="mt-1 text-[11px] text-slate-500">
            {decided} of {bracket.games.length} games played. Rivals are drawn from the public&rsquo;s picks, not from your pool&rsquo;s own brackets.
          </p>
        </Card>
      ) : (
        <Card className="mb-3 px-3.5 py-3">
          <p className="text-[13px] text-slate-300">
            {savedNow ? "Suggested: take " : "Take "}
            <span className="font-medium text-emerald-300">{name(chosen.champion)}</span> to win it all:{" "}
            <span className="tabular font-medium text-slate-100">{percent(chosen.win)}</span> to win the pool, against{" "}
            <span className="tabular">{percent(plan.fair)}</span> for an even share.
          </p>
          {savedNow ? (
            <p className="mt-1 text-[13px] text-slate-300">
              Yours, with {name(saved![saved!.length - 1])}: <span className="tabular font-medium text-slate-100">{percent(savedNow.win)}</span>.
            </p>
          ) : null}
          <p className="mt-1 text-[11px] text-slate-500">{bracket.locks ? `Locks ${formatKickoff(bracket.locks)}.` : ""}</p>
        </Card>
      )}

      {bracket.brackets === 0 ? (
        <p className="mb-3 text-[12px] text-amber-300">
          The public&rsquo;s picks are not posted yet, so this cannot tell who is over-picked. Look again closer to the lock.
        </p>
      ) : null}
      {unrated > 0 ? (
        <p className="mb-3 text-[12px] text-amber-300">
          {unrated} {unrated === 1 ? "team is" : "teams are"} still to be decided or could not be rated, and {unrated === 1 ? "is" : "are"} scored as {unrated === 1 ? "its seed" : "their seeds"} usually are.
        </p>
      ) : null}

      <Card className="mb-3 px-3.5 py-3">
        <h2 className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">Who to have winning it</h2>
        <div className="mt-2 grid grid-cols-[1fr_3.4rem_3.4rem_3.4rem] gap-x-2 text-[10px] uppercase tracking-wide text-slate-600">
          <span />
          <span className="text-right">wins it</span>
          <span className="text-right">public</span>
          <span className="text-right">pool</span>
        </div>
        {plan.options.map((o) => (
          <Link
            key={o.champion}
            href={`/brackets?t=${kind}&champ=${encodeURIComponent(bracket.teams[o.champion].abbrev)}`}
            aria-current={!saved && o === chosen ? "true" : asked === o ? "true" : undefined}
            className={`grid grid-cols-[1fr_3.4rem_3.4rem_3.4rem] gap-x-2 border-t border-edge/60 py-1.5 text-[13px] ${o === chosen ? "text-slate-50" : "text-slate-400"}`}
          >
            <span className="min-w-0 truncate">{name(o.champion)}{o === plan.options[0] ? <span className="ml-1.5 text-[10px] font-medium uppercase tracking-wide text-emerald-300">pick</span> : null}</span>
            <span className="tabular text-right">{percent(o.title)}</span>
            <span className="tabular text-right">{bracket.brackets ? percent(o.taken) : "–"}</span>
            <span className="tabular text-right font-medium">{percent(o.win)}</span>
          </Link>
        ))}
        <p className="mt-2 text-[11px] leading-relaxed text-slate-500">
          Each row is the best bracket found with that champion; tap one to see it. A good team fewer
          people picked is worth more, because when it wins you are nearly alone.
          {plan.options.filter((o) => o.level).length > 1
            ? ` ${plan.options.filter((o) => o.level).map((o) => name(o.champion)).join(", ")} are too close to call, so the one with the most expected points goes first.`
            : ""}{" "}
          Just taking the best team every game: {percent(plan.favourites.win)}.
        </p>
      </Card>

      <CopyPicks text={picksText(bracket, shown)} />
      <BracketBoard
        key={`${kind}-${bracket.season}-${asked ? asked.champion : "own"}-${saved ? saved.join() : ""}-${chosen.picks.join()}-${entering}`}
        bracket={bracket}
        suggested={Array.from(chosen.picks)}
        saved={saved && !asked ? Array.from(saved) : null}
        editable={!started || entering}
      />

      <Card className="mb-3 px-3.5 py-3">
        <h2 className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">How much to trust this</h2>
        <p className="mt-1 text-[12px] leading-relaxed text-slate-400">
          {kind === "ncaab"
            ? "The ratings called 71% of 401 tournament games they had never seen (2021 to 2026), clearly better than seeds. But a bracket pool is mostly luck. Only four past tournaments have public picks to test on: in a 30-person pool this would very likely have won one and lost the other three, and in a 10-person pool it did about as well as anyone."
            : "College football is much harder to call: the ratings got 61% of 157 bowl and playoff games they had never seen, where a coin gets 50%. In the two past playoffs with public picks to test on, it would have lost a 30-person pool both times. Treat this as a lean, not a prediction."}{" "}
          Pool chances are estimates against people who pick like the public. If yours differ, by all
          backing the local team, say, so do the odds.
        </p>
      </Card>

      <NotAdvice className="mt-6" />
    </>
  );
}
