"""The bracket, what the public picked, and how good each team is.

For the bracket pools (March Madness, the college playoff). Three things decide a bracket
pool and this collects all three into one row per tournament:

* **The bracket** -- who can meet whom, and who has won so far.
* **What everybody else picked.** ESPN runs the biggest bracket contest there is and
  publishes the share of brackets with each team winning each game, round by round. A pool
  pays the best bracket IN IT, so what rivals picked matters as much as who is good.
* **A rating per team**, fitted from the season's scores with `ratings.fit_ratings`.

All of it comes from ESPN, and this runs in GitHub Actions rather than in the app because
ESPN's site refuses Vercel's servers (see `web/lib/live-scores.ts`).

## What the ratings were checked against (2026-12-24)

Fitted on each season's games before the tournament and scored on the tournament, which the
fit never saw. Settings were compared, but the plainest one won and is what is used.

* **Men's tournament, 401 games, 2021-2026:** log loss 0.557, 71% of winners, and a slope of
  1.02 of actual margin on predicted, so the margins need no rescaling. Against the closing
  moneylines on 2024-26: 0.427 to 0.445 in the first round (96 games, too few to call it
  better), 0.529 to 0.504 after it (93 games; the market is better, but those lines do not
  exist when a bracket is due). Seeds alone: 0.468 and 0.556.
* **Nudging the ratings toward the first-round lines made later rounds worse** at every
  strength tried (0.529 untouched, 0.539 at half, 0.552 in full). Not done.
* **College football, 157 bowl and playoff games, 2023-26:** log loss 0.652, 61%. Barely
  better than a coin (0.693). Football brackets are guesses with a lean, and the page says so.
"""
from __future__ import annotations

import argparse
import json
import logging
import os
import time
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Callable

from db import Database, clean_database_url
from odds_poller import SCOREBOARD_LIMIT, SITE_API
from ratings import Game, eligible, fit_ratings
from schema import ensure_analytics_schema

LOG = logging.getLogger("brackets")
UTC = timezone.utc
CONTEST_API = "https://gambit-api.fantasy.espn.com/apis/v1/challenges"
PAYLOAD_VERSION = 1

#: Enough at once to load a season in well under a minute, few enough to stay polite.
WORKERS = 4
#: Ratings are refitted at most this often, and never once the bracket has locked.
REFIT_HOURS = 20.0


@dataclass(frozen=True)
class Kind:
    key: str
    rounds: int
    sport_path: str
    group: str
    league: str
    #: Spread of the final margin around the ratings' prediction, fitted as above. Wider
    #: than a closing line's because it includes the ratings being wrong.
    sd: float
    ridge: float
    cap: float | None
    half_life: float | None
    min_team_games: int
    #: Rounds played at the better seed's own field.
    home_rounds: int


KINDS = {
    "ncaab": Kind(key="tournament-challenge-bracket-{year}", rounds=6,
                  sport_path="basketball/mens-college-basketball", group="50", league="ncaab",
                  sd=13.0, ridge=1.0, cap=None, half_life=None, min_team_games=10, home_rounds=0),
    "cfp": Kind(key="college-football-playoff-challenge-{year}", rounds=4,
                sport_path="football/college-football", group="80", league="ncaaf",
                sd=16.0, ridge=1.0, cap=28.0, half_life=365.0, min_team_games=6, home_rounds=1),
}


def season_now(kind: str, now: datetime) -> int | None:
    """Which tournament is worth looking for today, or None out of season."""
    day = (now.month, now.day)
    if kind == "ncaab":
        return now.year if (3, 10) <= day <= (4, 20) else None
    if day >= (12, 1):
        return now.year
    return now.year - 1 if day <= (2, 5) else None


def score_dates(kind: str, season: int, until: date) -> list[date]:
    """Every day worth asking for scores, up to and including ``until``."""
    if kind == "ncaab":
        spans = [(date(season - 1, 11, 1), date(season, 4, 1))]
        plays = lambda d: True  # noqa: E731
    else:
        # Last season too, at half weight: twelve games is thin on its own.
        spans = [(date(season - 1, 8, 20), date(season, 1, 25)), (date(season, 8, 20), date(season + 1, 1, 25))]
        plays = lambda d: d.weekday() in (3, 4, 5, 6) or d.month in (11, 12, 1)  # noqa: E731
    return [start + timedelta(days=i) for start, end in spans for i in range((end - start).days + 1)
            if start + timedelta(days=i) <= until and plays(start + timedelta(days=i))]


# --- fetching ---------------------------------------------------------------------

def fetch_json(url: str) -> Any:
    """One GET, three tries. Not stored in `raw_responses`: the contest feed is 200 KB a
    round and would crowd a half-gigabyte database to preserve what the payload keeps."""
    for attempt in range(3):
        try:
            request = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0", "Accept": "application/json"})
            with urllib.request.urlopen(request, timeout=30) as response:
                return json.load(response)
        except urllib.error.HTTPError as error:
            if error.code == 404 or attempt == 2:
                raise
        except (urllib.error.URLError, TimeoutError, ValueError):
            if attempt == 2:
                raise
        time.sleep(1 + 2 * attempt)
    raise RuntimeError("unreachable")


def fetch_contest(kind: str, season: int, get: Callable[[str], Any]) -> list[dict] | None:
    """The contest, one response per round. None when ESPN has not created it."""
    spec = KINDS[kind]
    url = f"{CONTEST_API}/{spec.key.format(year=season)}?scoringPeriodId="
    try:
        first = get(url + "1")
    except urllib.error.HTTPError as error:
        if error.code == 404:
            return None
        raise
    with ThreadPoolExecutor(WORKERS) as pool:
        return [first, *pool.map(lambda r: get(url + str(r)), range(2, spec.rounds + 1))]


def parse_scores(payload: Any) -> list[tuple[str, datetime, str, str, float, bool]]:
    out = []
    for event in payload.get("events") or []:
        competition = (event.get("competitions") or [{}])[0]
        if not ((event.get("status") or {}).get("type") or {}).get("completed"):
            continue
        sides = {c.get("homeAway"): c for c in competition.get("competitors") or []}
        home, away = sides.get("home"), sides.get("away")
        try:
            out.append((str(event["id"]), datetime.fromisoformat(event["date"].replace("Z", "+00:00")),
                        str(home["team"]["id"]), str(away["team"]["id"]),
                        float(home["score"]) - float(away["score"]), bool(competition.get("neutralSite"))))
        except (KeyError, TypeError, ValueError):
            continue
    return out


def fetch_games(kind: str, season: int, before: datetime, get: Callable[[str], Any]) -> list[Game]:
    """Every finished game that started before ``before``. A day that fails is fatal: ratings
    missing a week of the season would look exactly like ratings."""
    spec = KINDS[kind]
    base = f"{SITE_API}/{spec.sport_path}/scoreboard?groups={spec.group}&limit={SCOREBOARD_LIMIT}&dates="
    days = score_dates(kind, season, before.date())
    seen: dict[str, Game] = {}
    with ThreadPoolExecutor(WORKERS) as pool:
        for rows in pool.map(lambda d: parse_scores(get(base + d.strftime("%Y%m%d"))), days):
            for event_id, kickoff, home, away, margin, neutral in rows:
                if kickoff < before:
                    seen[event_id] = Game(event_id, spec.league, kickoff, home, away, margin, neutral)
    return sorted(seen.values(), key=lambda g: g.kickoff)


# --- reading the contest ------------------------------------------------------------

def _mapped(outcome: dict, kind: str) -> str | None:
    return next((str(m["value"]) for m in outcome.get("mappings") or []
                 if m.get("type") == kind and m.get("value") not in (None, "")), None)


def _iso(milliseconds: Any) -> str | None:
    return datetime.fromtimestamp(milliseconds / 1000, UTC).isoformat() if milliseconds else None


class NotAnnounced(Exception):
    """The contest exists but the teams are not in it yet."""


def parse_contest(kind: str, season: int, rounds: list[dict]) -> dict:
    """The bracket and the public's picks, checked for shape.

    A single-elimination bracket of N teams has exactly N-1 games, and every team in a game
    came through one of the games below it. Both are checked, because half a bracket would
    still optimise happily and the answer would be nonsense.
    """
    teams: dict[str, dict] = {}
    games: list[dict] = []
    locks: list[int] = []
    counted = 0
    for number, response in enumerate(rounds, start=1):
        for prop in sorted(response.get("propositions") or [], key=lambda p: p.get("displayOrder") or 0):
            outcomes = [o for o in prop.get("possibleOutcomes") or [] if not o.get("deleted")]
            ids = {}
            for outcome in outcomes:
                team = _mapped(outcome, "COMPETITOR_ID")
                if team is None:
                    # A play-in slot ("HOW/UMBC") before Tuesday: a place with no team yet.
                    place = outcome.get("regionCompetitorId")
                    team = f"slot:{place}" if place and outcome.get("regionSeed") else None
                if team is None:
                    raise NotAnnounced(f"round {number} has an outcome with no team")
                ids[outcome["id"]] = team
                teams.setdefault(team, {
                    "id": team, "name": outcome.get("name") or outcome.get("abbrev") or "?",
                    "abbrev": outcome.get("abbrev") or "?", "seed": int(outcome.get("regionSeed") or 0),
                    "region": outcome.get("regionId"), "record": outcome.get("additionalInfo") or None,
                })
            if len(ids) < 2:
                continue  # a bye: nobody plays and nobody scores
            shares = {ids[o["id"]]: round(float(((o.get("choiceCounters") or [{}])[0]).get("percentage") or 0), 5)
                      for o in outcomes}
            if number == 1:
                counted = max(counted, sum(int(((o.get("choiceCounters") or [{}])[0]).get("count") or 0)
                                           for o in outcomes))
            lines = [[ids[o["id"]], float(_mapped(o, "BETTING_LINE"))] for o in outcomes if _mapped(o, "BETTING_LINE")]
            winners = [ids[w] for w in prop.get("correctOutcomes") or [] if w in ids]
            if prop.get("lockDate"):
                locks.append(prop["lockDate"])
            games.append({"id": prop["id"], "round": number, "teams": list(ids.values()), "picks": shares,
                          "winner": winners[0] if len(winners) == 1 else None, "start": _iso(prop.get("date")),
                          "line": lines if len(lines) == 2 else None})

    slots = sum(1 for t in teams if t.startswith("slot:"))
    if not games or slots > len(teams) // 4 or any(not t["seed"] for t in teams.values()):
        raise NotAnnounced(f"{len(teams)} teams, {slots} without a name")
    if len(games) != len(teams) - 1:
        raise ValueError(f"{len(teams)} teams need {len(teams) - 1} games; the feed has {len(games)}")
    for game in games:
        below = [set(g["teams"]) for g in games if g["round"] == game["round"] - 1 and set(g["teams"]) <= set(game["teams"])]
        free = len(game["teams"]) - sum(map(len, below))
        if len(below) + free != 2:
            raise ValueError(f"a round {game['round']} game has {len(below)} games and {free} byes feeding it, not 2 in all")
    first = rounds[0]
    return {
        "version": PAYLOAD_VERSION, "kind": kind, "season": season, "name": first.get("name"),
        "locks": _iso(min(locks)) if locks else None, "brackets": counted,
        "rounds": [p.get("label") for p in first.get("scoringPeriods") or []][:KINDS[kind].rounds],
        "regions": (first.get("settings") or {}).get("regionNames") or {},
        "teams": list(teams.values()), "games": games,
    }


# --- rating the teams ---------------------------------------------------------------

def rate(kind: str, games: list[Game], asof: datetime) -> dict:
    spec = KINDS[kind]
    model = fit_ratings(eligible(games, spec.min_team_games), asof=asof, ridge=spec.ridge,
                        cap=spec.cap, half_life=spec.half_life)
    if model is None or model.games < 200:
        raise ValueError(f"only {model.games if model else 0} games to rate {kind} teams from")
    return {"sd": spec.sd, "hfa": round(model.hfa, 2), "homeRounds": spec.home_rounds,
            "games": model.games, "asof": asof.isoformat(),
            "ratings": {team: round(value, 2) for team, value in model.ratings.items()}}


def attach(payload: dict, model: dict) -> dict:
    """Put each team's rating on it. One the season never rated gets what its seed usually
    is, and is marked: a play-in slot has no team yet, and dropping it would drop a game."""
    known = [(t["seed"], model["ratings"][t["id"]]) for t in payload["teams"] if t["id"] in model["ratings"]]
    if len(known) < 0.75 * len(payload["teams"]):
        raise ValueError(f"rated only {len(known)} of {len(payload['teams'])} teams")
    mean_seed = sum(s for s, _ in known) / len(known)
    mean_rating = sum(r for _, r in known) / len(known)
    spread = sum((s - mean_seed) ** 2 for s, _ in known) or 1.0
    slope = sum((s - mean_seed) * (r - mean_rating) for s, r in known) / spread
    teams = [{**t, "rated": t["id"] in model["ratings"],
              "rating": model["ratings"].get(t["id"], round(mean_rating + slope * (t["seed"] - mean_seed), 2))}
             for t in payload["teams"]]
    return {**payload, "teams": teams, "model": {k: v for k, v in model.items() if k != "ratings"}}


# --- keeping it ----------------------------------------------------------------------

def stored(database: Database, kind: str, season: int) -> tuple[dict | None, dict | None]:
    row = database.fetchone("SELECT payload_json, model_json FROM brackets WHERE kind = ? AND season = ?",
                            [kind, season])
    return (json.loads(row[0]), json.loads(row[1])) if row else (None, None)


def save(database: Database, payload: dict, model: dict, now: datetime) -> None:
    key = [payload["kind"], payload["season"]]
    database.execute("DELETE FROM brackets WHERE kind = ? AND season = ?", key)
    database.execute("INSERT INTO brackets (kind, season, observed_at, payload_json, model_json) VALUES (?,?,?,?,?)",
                     [*key, now, json.dumps(payload, separators=(",", ":")), json.dumps(model, separators=(",", ":"))])
    database.commit()


def needs_refit(model: dict | None, locks: datetime | None, now: datetime) -> bool:
    if model is None:
        return True
    asof = datetime.fromisoformat(model["asof"])
    if locks and asof >= locks:
        return False
    # The last fit before the lock is the one that counts, so fit once more at it.
    if locks and now >= locks:
        return True
    return (now - asof).total_seconds() / 3600.0 >= REFIT_HOURS


def collect(kind: str, season: int, now: datetime, get: Callable[[str], Any] = fetch_json,
            model: dict | None = None) -> tuple[dict, dict] | None:
    rounds = fetch_contest(kind, season, get)
    if rounds is None:
        return None
    payload = parse_contest(kind, season, rounds)
    locks = datetime.fromisoformat(payload["locks"]) if payload["locks"] else None
    if needs_refit(model, locks, now):
        asof = min(now, locks) if locks else now
        model = rate(kind, fetch_games(kind, season, asof, get), asof)
    return attach({**payload, "observed": now.isoformat()}, model), model


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--kind", choices=sorted(KINDS), help="Default: whichever is in season.")
    parser.add_argument("--season", type=int, help="The year it ends (ncaab) or starts (cfp). Default: this one.")
    parser.add_argument("--postgres", action="store_true", help="Write to DATABASE_URL.")
    parser.add_argument("--out", type=Path, help="Write the payload here instead of a database.")
    args = parser.parse_args(argv)
    logging.basicConfig(level=logging.INFO, format="%(asctime)sZ %(levelname)s %(message)s")
    if args.season and not args.kind:
        parser.error("--season needs --kind")
    if not args.postgres and not args.out:
        parser.error("say where it goes: --postgres or --out")

    now = datetime.now(UTC)
    wanted = [(k, args.season or season_now(k, now)) for k in ([args.kind] if args.kind else sorted(KINDS))]
    wanted = [(k, s) for k, s in wanted if s is not None]
    if not wanted:
        print(json.dumps({"type": "brackets_summary", "reason": "no tournament in season"}))
        return 3

    database = None
    if args.postgres:
        from pg_store import PostgresStore
        database = Database.postgres(PostgresStore(clean_database_url(os.environ.get("DATABASE_URL"))).con)
        ensure_analytics_schema(database)

    failed = False
    for kind, season in wanted:
        summary: dict[str, Any] = {"type": "brackets_summary", "kind": kind, "season": season}
        try:
            old = stored(database, kind, season)[1] if database else None
            result = collect(kind, season, now, model=old)
            if result is None:
                summary["reason"] = "ESPN has not opened this contest yet"
            else:
                payload, model = result
                if database:
                    save(database, payload, model, now)
                else:
                    args.out.write_text(json.dumps(payload, separators=(",", ":")), encoding="utf-8")
                summary |= {"teams": len(payload["teams"]), "games": len(payload["games"]),
                            "decided": sum(g["winner"] is not None for g in payload["games"]),
                            "unrated": sum(not t["rated"] for t in payload["teams"]),
                            "refitted": old is None or old["asof"] != model["asof"]}
        except NotAnnounced as error:
            summary["reason"] = f"teams not announced yet ({error})"
        except Exception as error:  # noqa: BLE001 - one tournament must not take the other down
            LOG.error("%s %s failed: %s: %s", kind, season, type(error).__name__, error)
            summary["error"] = type(error).__name__
            failed = True
        print(json.dumps(summary))
    return 2 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main())
