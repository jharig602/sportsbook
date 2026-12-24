"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

import type { BracketKind, PoolRules } from "@/lib/bracket";

/** How big the pool is and how it scores. Both change which bracket is best. */
export function BracketRules({ kind, rules, rounds }: { kind: BracketKind; rules: PoolRules; rounds: string[] }) {
  const router = useRouter();
  const [size, setSize] = useState(String(rules.size));
  const [points, setPoints] = useState(rules.points.map(String));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const changed = size !== String(rules.size) || points.some((p, i) => p !== String(rules.points[i]));

  async function save() {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch("/api/brackets", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ kind, rules: { size: Number(size), points: points.map(Number) } }),
      });
      if (!response.ok) throw new Error((await response.json().catch(() => null))?.error ?? "Could not save.");
      router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not save.");
    } finally {
      setBusy(false);
    }
  }

  const field = "tabular w-full rounded-md border border-edge bg-surface px-2 py-1.5 text-center text-[14px] text-slate-100";
  return (
    <details className="card mb-3 px-3.5 py-3">
      <summary className="cursor-pointer text-[13px] text-slate-300">
        Your pool: <span className="tabular font-medium text-slate-100">{rules.size}</span> brackets, scored{" "}
        <span className="tabular font-medium text-slate-100">{rules.points.join("-")}</span>
      </summary>
      <label className="mt-3 block text-[12px] text-slate-400">
        Brackets in the pool, yours included
        <input className={`${field} mt-1`} inputMode="numeric" value={size} onChange={(e) => setSize(e.target.value)} />
      </label>
      <div className="mt-3 grid grid-cols-3 gap-2">
        {points.map((p, i) => (
          <label key={i} className="block text-[11px] text-slate-500">
            <span className="block truncate">{rounds[i] ?? `Round ${i + 1}`}</span>
            <input className={`${field} mt-1`} inputMode="numeric" value={p} onChange={(e) => setPoints(points.map((x, j) => (j === i ? e.target.value : x)))} />
          </label>
        ))}
      </div>
      <button type="button" disabled={busy || !changed} onClick={save} className="mt-3 w-full rounded-md border border-sky-700/60 bg-sky-500/10 py-2 text-[13px] font-medium text-sky-100 disabled:opacity-50">
        {busy ? "Working out the new best bracket…" : "Save"}
      </button>
      {error ? <p role="alert" className="mt-1 text-[12px] text-rose-300">{error}</p> : null}
    </details>
  );
}
