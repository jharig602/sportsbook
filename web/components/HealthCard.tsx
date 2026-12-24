import { formatKickoff } from "@/lib/format";
import { PIECES, type HealthState, type Problem } from "@/lib/health";

/** What the breakdown alert knows, so a push has somewhere to land and silence can be checked. */
export function HealthCard({ state, problems, phones }: { state: HealthState; problems: Problem[]; phones: number | null }) {
  const seen = Object.entries(PIECES).filter(([id]) => state.pieces[id]);
  return (
    <div id="health">
      <h2 className="text-sm font-semibold text-slate-200">Is everything working?</h2>
      {problems.length > 0 ? (
        <ul className="mt-1.5 space-y-1.5">
          {problems.map((p) => (
            <li key={p.key} className="text-[13px] text-rose-300">
              {p.title}. <span className="text-slate-400">{p.detail}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className={`mt-1 text-[13px] ${state.lastUpdate ? "text-emerald-300" : "text-slate-400"}`}>
          {state.lastUpdate ? "Yes." : "Waiting for the first update to report in."}
        </p>
      )}
      <p className="mt-1.5 text-[11px] leading-relaxed text-slate-500">
        {state.lastUpdate ? `Last update ${formatKickoff(state.lastUpdate)}. ` : ""}
        {state.lastHeartbeat ? `Last backup check ${formatKickoff(state.lastHeartbeat)}. ` : ""}
        If something stops working you get a push, and another when it is fixed, never overnight.
        A single hiccup is left alone.
      </p>
      {phones === 0 ? (
        <p className="mt-1.5 text-[12px] text-amber-300">
          No phone is signed up, so an alert has nowhere to go. Turn on notifications above.
        </p>
      ) : null}
      {seen.length > 0 ? (
        <details className="mt-2">
          <summary className="cursor-pointer text-[12px] text-sky-400">Every part, and when it last worked</summary>
          <ul className="mt-1.5 space-y-1 text-[12px]">
            {seen.map(([id, piece]) => {
              const s = state.pieces[id];
              return (
                <li key={id} className="flex justify-between gap-3">
                  <span className="text-slate-300 first-letter:uppercase">{piece.name}</span>
                  <span className={`tabular shrink-0 ${s.fails > 0 ? "text-amber-300" : "text-slate-500"}`}>
                    {s.ok ? formatKickoff(s.ok) : "not yet"}
                    {s.fails > 0 ? ` · ${s.fails} failed since` : ""}
                  </span>
                </li>
              );
            })}
          </ul>
        </details>
      ) : null}
    </div>
  );
}
