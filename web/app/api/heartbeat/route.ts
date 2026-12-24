import { normaliseSecret } from "@/lib/dispatch-auth";
import { checkHealth } from "@/lib/health-db";

export const dynamic = "force-dynamic";

/** At most one check per instance this often, however hard the address is hit. */
const EVERY_MS = 5 * 60_000;
let last = 0;

/**
 * The check that does not depend on GitHub: Vercel calls this four times a day
 * (`vercel.json`), which is what notices that the updates have stopped altogether.
 *
 * Open, unlike the dispatchers, because Vercel can only prove itself with a CRON_SECRET
 * nobody has had to set. That is safe because there is nothing to gain by calling it: it
 * takes no input, answers the same empty 204 whatever it finds, and can only send the
 * alert it would have sent anyway, once. Set CRON_SECRET in Vercel and it is required.
 */
export async function GET(request: Request) {
  const done = new Response(null, { status: 204 });
  const secret = normaliseSecret(process.env.CRON_SECRET);
  if (secret && request.headers.get("authorization") !== `Bearer ${secret}`) {
    return new Response("Unauthorized.", { status: 401 });
  }
  const now = Date.now();
  if (now - last < EVERY_MS) return done;
  last = now;
  try {
    await checkHealth(new Date(now), null);
  } catch (error) {
    console.error("heartbeat failed", error);
  }
  return done;
}
