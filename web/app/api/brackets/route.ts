import { NextResponse } from "next/server";

import { getBracket, saveEntry, saveRules } from "@/lib/bracket-db";
import { KINDS, parseRules, readPicks, storePicks, type StoredPicks } from "@/lib/bracket-settings";
import type { BracketKind } from "@/lib/bracket";

export const dynamic = "force-dynamic";

const bad = (error: string) => NextResponse.json({ error }, { status: 400 });

/**
 * Save a pool's rules, or the bracket submitted to it (`picks: null` takes it back).
 *
 * Owner only, by default: this path is not in VIEWER_APIS (`unlock.ts`).
 */
export async function POST(request: Request) {
  let body: { kind?: string; rules?: unknown; season?: number; picks?: StoredPicks | null };
  try {
    body = await request.json();
  } catch {
    return bad("Body is not valid JSON.");
  }
  const kind = body.kind as BracketKind;
  if (!KINDS.includes(kind)) return bad("Unknown tournament.");
  try {
    if (body.rules !== undefined) {
      const rules = parseRules(kind, body.rules);
      if (!rules) return bad("A pool needs at least 2 brackets and whole-number points for every round.");
      await saveRules(kind, rules);
      return NextResponse.json({ ok: true });
    }
    if (body.picks === undefined) return bad("Nothing to save.");
    const bracket = await getBracket(kind);
    if (!bracket || bracket.season !== body.season) return bad("That tournament is no longer the current one.");
    if (body.picks === null) {
      await saveEntry(kind, bracket.season, null);
      return NextResponse.json({ ok: true });
    }
    // Read back against the bracket itself, so an impossible one is refused, not stored.
    const picks = readPicks(bracket, body.picks);
    if (!picks) return bad("Those picks do not fit this bracket.");
    await saveEntry(kind, bracket.season, storePicks(bracket, picks));
    return NextResponse.json({ ok: true });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "unknown error" }, { status: 500 });
  }
}
