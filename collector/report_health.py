"""Tell the app how each step of a workflow run went, so it can push when something breaks.

Run last, with `if: always()`. Most steps in `collect` are allowed to fail without failing
the run, which is right for collecting and wrong for noticing: a green run hides them. This
sends every step's own outcome (GitHub keeps the one from before `continue-on-error`) and
the app decides what is worth a push (`web/lib/health.ts`).

Exit codes: 0 told; 1 the app could not be reached, or it had something to say and no phone
took it. That turns the run red, which is the only signal left at that point.

These logs are public: the reply is counts, and only counts are printed.
"""
from __future__ import annotations

import json
import os
import sys
import time
import urllib.error
import urllib.request
from typing import Any, Callable

# Everything before the first real step is one thing: the updater starting up.
SETUP = ("checkout", "python", "deps", "dburl")
OUTCOMES = {"success", "failure", "cancelled", "skipped"}
PRINTED = ("problems", "sent", "undelivered", "heartbeatHours", "drill")


def outcomes(steps: dict[str, Any]) -> dict[str, str]:
    """`toJSON(steps)` cut down to id: outcome, with the set-up steps folded into one."""
    raw = {key: step.get("outcome") for key, step in steps.items() if isinstance(step, dict)}
    raw = {key: value for key, value in raw.items() if value in OUTCOMES}
    setup = [raw.pop(key) for key in SETUP if key in raw]
    if setup:
        bad = [value for value in setup if value in ("failure", "cancelled")]
        raw["setup"] = bad[0] if bad else "success"
    return raw


def post(url: str, secret: str, payload: dict[str, Any]) -> dict[str, Any]:
    request = urllib.request.Request(
        url, data=json.dumps(payload).encode(), method="POST",
        headers={"Content-Type": "application/json", "Authorization": f"Bearer {secret}"})
    with urllib.request.urlopen(request, timeout=60) as response:
        return json.loads(response.read())


def report(env: dict[str, str], send: Callable[..., dict[str, Any]] = post,
           sleep: Callable[[float], None] = time.sleep) -> int:
    base, secret = env.get("APP_URL", "").strip().rstrip("/"), env.get("DISPATCH_SECRET", "").strip()
    if not base or not secret:
        print("APP_URL / ALERT_DISPATCH_SECRET not set; skipping.")
        return 0
    drill = env.get("DRILL") == "1"
    steps = outcomes(json.loads(env.get("STEPS") or "{}"))
    if not steps and not drill:
        print("no step reported an outcome")
        return 1
    url = f"{base}/api/dispatch-health{'?drill=1' if drill else ''}"
    for attempt in range(3):
        try:
            reply = send(url, secret, {"workflow": env.get("WORKFLOW", ""), "steps": steps})
            break
        except (urllib.error.URLError, TimeoutError, ValueError) as error:
            # The type only: an error's text can carry the address.
            print(f"could not reach the app ({type(error).__name__})")
            if attempt == 2:
                return 1
            sleep(20)
    print(json.dumps({"type": "health_summary", "failed": sum(v == "failure" for v in steps.values()),
                      **{key: reply[key] for key in PRINTED if key in reply}}))
    return 1 if reply.get("undelivered") else 0


if __name__ == "__main__":
    sys.exit(report(dict(os.environ)))
