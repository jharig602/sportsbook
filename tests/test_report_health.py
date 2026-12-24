"""The report every workflow run ends with. It must never hide a failure, never print more
than counts into a public log, and turn the run red when nobody could be told."""
import json
import sys
import urllib.error
from pathlib import Path

import pytest

ROOT = Path(__file__).parents[1]
sys.path.insert(0, str(ROOT / "collector"))
import report_health as rh  # noqa: E402

ENV = {"APP_URL": "https://app.example/", "DISPATCH_SECRET": "s3cret", "WORKFLOW": "collect"}


def step(outcome, conclusion=None):
    return {"outputs": {}, "outcome": outcome, "conclusion": conclusion or outcome}


def test_a_failure_the_run_was_allowed_to_ignore_is_still_a_failure():
    assert rh.outcomes({"kalshi": step("failure", "success")}) == {"kalshi": "failure"}


def test_setting_up_is_one_thing_and_any_part_failing_fails_it():
    ok = {k: step("success") for k in rh.SETUP}
    assert rh.outcomes(ok) == {"setup": "success"}
    assert rh.outcomes({**ok, "deps": step("failure"), "dburl": step("skipped")}) == {"setup": "failure"}


def test_it_sends_the_steps_and_prints_only_counts(capsys):
    sent = []

    def send(url, secret, payload):
        sent.append((url, secret, payload))
        return {"problems": 1, "sent": 1, "undelivered": False, "heartbeatHours": 3, "error": "Jaguars", "told": "x"}
    env = {**ENV, "STEPS": json.dumps({"scores": step("failure"), "daily": step("skipped")})}
    assert rh.report(env, send) == 0
    assert sent == [("https://app.example/api/dispatch-health", "s3cret",
                     {"workflow": "collect", "steps": {"scores": "failure", "daily": "skipped"}})]
    out = capsys.readouterr().out
    assert json.loads(out) == {"type": "health_summary", "failed": 1, "problems": 1, "sent": 1,
                               "undelivered": False, "heartbeatHours": 3}


def test_an_alert_no_phone_took_turns_the_run_red():
    env = {**ENV, "STEPS": json.dumps({"scores": step("success")})}
    assert rh.report(env, lambda *a: {"problems": 1, "sent": 0, "undelivered": True}) == 1


def test_an_unreachable_app_is_tried_three_times_and_never_printed(capsys):
    waits = []

    def send(*args):
        raise urllib.error.URLError("https://app.example s3cret")
    env = {**ENV, "STEPS": json.dumps({"scores": step("success")})}
    assert rh.report(env, send, waits.append) == 1
    assert waits == [20, 20]
    out = capsys.readouterr().out
    assert "example" not in out and "s3cret" not in out


def test_a_drill_asks_for_a_drill():
    seen = []
    assert rh.report({**ENV, "DRILL": "1"}, lambda url, *a: seen.append(url) or {"drill": True, "sent": 1}) == 0
    assert seen == ["https://app.example/api/dispatch-health?drill=1"]


def test_without_the_secrets_it_does_nothing():
    assert rh.report({}, lambda *a: pytest.fail("sent")) == 0


def test_the_workflows_are_still_valid():
    yaml = pytest.importorskip("yaml")
    for path in (ROOT / ".github" / "workflows").glob("*.yml"):
        jobs = yaml.safe_load(path.read_text(encoding="utf-8"))["jobs"]
        for job in jobs.values():
            ids = [s["id"] for s in job["steps"] if "id" in s]
            assert len(ids) == len(set(ids)), path.name
