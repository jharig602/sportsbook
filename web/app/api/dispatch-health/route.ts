import { NextResponse } from "next/server";

import { refuseUnlessDispatcher } from "@/lib/dispatch-auth";
import { parseReport } from "@/lib/health";
import { checkHealth, drillHealth } from "@/lib/health-db";

export const dynamic = "force-dynamic";

/**
 * How a workflow run went, step by step, and a push if that means something is broken.
 *
 * Every other dispatcher is told to stay quiet about failures in its own step; this is the
 * one place they are added up. `?drill=1` rehearses a breakdown on practice data.
 *
 * The response lands in PUBLIC Actions logs: counts only.
 */
export async function POST(request: Request) {
  const denied = await refuseUnlessDispatcher(request);
  if (denied) return denied;
  try {
    if (new URL(request.url).searchParams.get("drill") === "1") {
      return NextResponse.json({ drill: true, ...(await drillHealth(new Date())) });
    }
    const report = parseReport(await request.json().catch(() => null));
    if (!report) return NextResponse.json({ error: "Not a report." }, { status: 400 });
    return NextResponse.json(await checkHealth(new Date(), report));
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "unknown error" }, { status: 500 });
  }
}
