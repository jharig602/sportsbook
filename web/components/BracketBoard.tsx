"use client";

import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";

import { advance, winChance, type Bracket } from "@/lib/bracket";
import { storePicks } from "@/lib/bracket-settings";

const percent = (v: number) => `${v >= 0.995 ? ">99" : v < 0.005 ? "<1" : Math.round(v * 100)}%`;

/**
 * The bracket, to read and to change: tap the other team in any game and everything after it
 * follows. One region at a time, because a 64-team bracket does not fit a phone any other way.
 */
export function BracketBoard({
  bracket,
  suggested,
  saved,
  editable,
}: {
  bracket: Bracket;
  suggested: number[];
  /** The bracket already submitted, if there is one. */
  saved: number[] | null;
  editable: boolean;
}) {
  const router = useRouter();
  const [picks, setPicks] = useState(() => Int16Array.from(saved ?? suggested));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // A region's games are the ones all of whose teams come from it; the rest are the finals.
  const groups = useMemo(() => {
    const out = new Map<string, number[]>();
    bracket.games.forEach((game, i) => {
      const regions = new Set(game.teams.map((t) => bracket.teams[t].region));
      const many = Object.keys(bracket.regions).length > 1;
      const name = !many ? "" : regions.size === 1 ? (bracket.regions[String([...regions][0])] ?? "") : "Final Four";
      out.set(name, [...(out.get(name) ?? []), i]);
    });
    return [...out];
  }, [bracket]);
  const [tab, setTab] = useState(groups[0]?.[0] ?? "");
  const games = groups.find(([name]) => name === tab)?.[1] ?? [];

  const same = (a: ArrayLike<number>, b: ArrayLike<number> | null) => b !== null && Array.from(a).every((t, i) => t === b[i]);
  const isSaved = same(picks, saved);
  const isSuggested = same(picks, suggested);

  async function save(next: Int16Array | null) {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch("/api/brackets", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ kind: bracket.kind, season: bracket.season, picks: next && storePicks(bracket, next) }),
      });
      if (!response.ok) throw new Error((await response.json().catch(() => null))?.error ?? "Could not save.");
      router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not save.");
    } finally {
      setBusy(false);
    }
  }

  const rounds = [...new Set(games.map((i) => bracket.games[i].round))];
  return (
    <section>
      {groups.length > 1 ? (
        <div className="scroll-x -mx-3 mb-3 px-3">
          <div className="inline-flex w-max gap-1 rounded-xl bg-surface p-1" role="tablist" aria-label="Region">
            {groups.map(([name]) => (
              <button
                key={name}
                type="button"
                role="tab"
                aria-selected={tab === name}
                onClick={() => setTab(name)}
                className={`whitespace-nowrap rounded-lg px-3 py-1.5 text-[13px] font-medium capitalize ${tab === name ? "bg-raised text-slate-100 shadow-sm" : "text-slate-500"}`}
              >
                {name.toLowerCase()}
              </button>
            ))}
          </div>
        </div>
      ) : null}

      {rounds.map((round) => (
        <div key={round} className="mb-4">
          <h3 className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
            {bracket.rounds[round - 1] ?? `Round ${round}`}
          </h3>
          <div className="space-y-1.5">
            {games.filter((i) => bracket.games[i].round === round).map((i) => {
              const game = bracket.games[i];
              const pair = game.sides.map((s) => ("team" in s ? s.team : picks[s.game]));
              const chance = winChance(bracket, game, pair[0], pair[1]);
              return (
                <div key={game.id} className="card grid grid-cols-2 gap-px overflow-hidden p-0">
                  {pair.map((t, side) => {
                    const team = bracket.teams[t];
                    const picked = picks[i] === t;
                    const verdict = picked && game.winner !== null ? (game.winner === t ? "won" : "lost") : null;
                    const p = side === 0 ? chance : 1 - chance;
                    return (
                      <button
                        key={side}
                        type="button"
                        disabled={!editable || picked || busy}
                        aria-pressed={picked}
                        onClick={() => setPicks((now) => advance(bracket, now, i, t))}
                        className={`flex min-w-0 items-center gap-1.5 px-2.5 py-2 text-left ${
                          verdict === "won" ? "bg-emerald-500/15" : verdict === "lost" ? "bg-rose-500/10" : picked ? "bg-sky-500/15" : ""
                        }`}
                      >
                        <span className="tabular w-4 shrink-0 text-right text-[11px] text-slate-500">{team.seed}</span>
                        <span className={`min-w-0 flex-1 truncate text-[13px] ${verdict === "lost" ? "text-rose-300 line-through" : picked ? "font-medium text-slate-50" : "text-slate-500"}`}>
                          {team.name}
                        </span>
                        <span className={`tabular shrink-0 text-[11px] ${picked && p < 0.5 ? "text-amber-300" : "text-slate-500"}`}>{percent(p)}</span>
                      </button>
                    );
                  })}
                </div>
              );
            })}
          </div>
        </div>
      ))}

      {editable ? (
        <div className="mb-4">
          <button
            type="button"
            disabled={busy || isSaved}
            onClick={() => save(picks)}
            className="w-full rounded-md border border-sky-700/60 bg-sky-500/10 py-2 text-[13px] font-medium text-sky-100 disabled:opacity-50"
          >
            {isSaved ? "This is the bracket you saved" : busy ? "Saving…" : saved ? "Save my changes" : "I submitted this bracket"}
          </button>
          <div className="mt-2 flex justify-between text-[12px] text-slate-500">
            {isSuggested ? <span /> : (
              <button type="button" disabled={busy} className="underline" onClick={() => setPicks(Int16Array.from(suggested))}>
                back to the suggested one
              </button>
            )}
            {saved ? <button type="button" disabled={busy} className="underline" onClick={() => save(null)}>forget my saved bracket</button> : null}
          </div>
          {error ? <p role="alert" className="mt-1 text-[12px] text-rose-300">{error}</p> : null}
        </div>
      ) : null}
    </section>
  );
}
