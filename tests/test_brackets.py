"""The bracket collector. What must not happen: half a bracket stored as a whole one, last
year's tournament rated on games it had not played yet, or a slot with no team rated zero."""
import json
import sys
import urllib.error
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).parents[1] / "collector"))
import brackets as br  # noqa: E402
from db import Database  # noqa: E402
from ratings import Game, fit_ratings  # noqa: E402
from schema import ensure_analytics_schema  # noqa: E402

UTC = timezone.utc
LOCK = datetime(2026, 12, 18, 17, tzinfo=UTC)


def outcome(team, share, seed, *, line=None, count=100, place=None):
    maps = [] if team is None else [{"type": "COMPETITOR_ID", "value": team}]
    if line is not None:
        maps.append({"type": "BETTING_LINE", "value": str(line)})
    return {"id": f"o-{team or place}-{share}", "name": f"Team {team}", "abbrev": f"T{team}", "regionSeed": seed,
            "regionId": 1, "regionCompetitorId": place or f"1.{seed}", "mappings": maps,
            "choiceCounters": [{"percentage": share, "count": count}]}


def prop(key, outcomes, winner=None, order=0):
    return {"id": key, "displayOrder": order, "possibleOutcomes": outcomes, "lockDate": LOCK.timestamp() * 1000,
            "date": LOCK.timestamp() * 1000,
            "correctOutcomes": [outcomes[winner]["id"]] if winner is not None else None}


def contest(*, slot=False):
    """Three teams: 2 plays 3, and the winner plays 1, who had a bye."""
    three = outcome(None, .2, 3, place="1.3") if slot else outcome("30", .2, 3, line=160)
    three_up = outcome(None, .1, 3, place="1.3") if slot else outcome("30", .1, 3)
    one = {"name": "Test", "settings": {"regionNames": {"1": "ALL"}},
           "scoringPeriods": [{"label": "First"}, {"label": "Final"}]}
    return [{**one, "propositions": [prop("bye", [outcome("10", 0, 1)], order=0),
                                     prop("semi", [outcome("20", .8, 2, line=-190), three], winner=0, order=1)]},
            {**one, "propositions": [prop("final", [outcome("10", .6, 1), outcome("20", .3, 2), three_up])]}]


def test_a_contest_reads_into_a_bracket():
    payload = br.parse_contest("cfp", 2026, contest())
    assert [t["id"] for t in payload["teams"]] == ["10", "20", "30"]
    assert [g["round"] for g in payload["games"]] == [1, 2], "a bye is not a game"
    semi, final = payload["games"]
    assert semi["winner"] == "20" and final["winner"] is None
    assert semi["line"] == [["20", -190.0], ["30", 160.0]] and final["line"] is None
    assert final["picks"] == {"10": .6, "20": .3, "30": .1}
    assert payload["locks"] == LOCK.isoformat() and payload["brackets"] == 200


def test_a_bracket_missing_a_game_is_refused():
    rounds = contest()
    rounds[0]["propositions"] = rounds[0]["propositions"][:1]
    with pytest.raises(ValueError, match="need"):
        br.parse_contest("cfp", 2026, rounds)


def test_teams_not_in_yet_is_not_an_error():
    rounds = contest()
    for p in rounds[0]["propositions"]:
        for o in p["possibleOutcomes"]:
            o["mappings"], o["regionSeed"] = [], None
    with pytest.raises(br.NotAnnounced):
        br.parse_contest("cfp", 2026, rounds)


def test_a_play_in_slot_is_kept_and_rated_as_its_seed():
    rounds = contest(slot=True)
    # One slot in three teams is over the quarter allowed; pad the count as a real field would.
    with pytest.raises(br.NotAnnounced):
        br.parse_contest("cfp", 2026, rounds)
    payload = {"teams": [{"id": str(i), "seed": i} for i in range(1, 8)] + [{"id": "slot:1.8", "seed": 8}]}
    done = br.attach(payload, {"sd": 13, "ratings": {str(i): 20.0 - 2 * i for i in range(1, 8)}})
    last = done["teams"][-1]
    assert last["rated"] is False and last["rating"] == pytest.approx(4.0)
    assert "ratings" not in done["model"], "the whole fit does not belong in the page's payload"


def test_a_field_mostly_unrated_is_refused():
    with pytest.raises(ValueError, match="rated only 1 of 3"):
        br.attach({"teams": [{"id": str(i), "seed": i} for i in range(3)]}, {"ratings": {"1": 5.0}})


def test_ratings_only_see_games_before_the_bracket_locked():
    def score(day, home, away, hs, as_):
        return {"id": f"{day}-{home}", "date": day, "status": {"type": {"completed": True}}, "competitions": [{
            "neutralSite": True, "competitors": [{"homeAway": "home", "team": {"id": home}, "score": str(hs)},
                                                 {"homeAway": "away", "team": {"id": away}, "score": str(as_)}]}]}
    asked = []

    def get(url):
        day = url[-8:]
        asked.append(day)
        if day == "20260319":
            return {"events": [score("2026-03-19T15:00Z", "1", "2", 80, 60), score("2026-03-19T18:00Z", "3", "4", 80, 60)]}
        return {"events": []}
    games = br.fetch_games("ncaab", 2026, datetime(2026, 3, 19, 16, tzinfo=UTC), get)
    assert [(g.home, g.margin, g.neutral) for g in games] == [("1", 20.0, True)]
    assert max(asked) == "20260319" and min(asked) == "20251101"


def test_a_day_of_scores_that_will_not_load_stops_the_fit():
    def get(url):
        if url.endswith("20260101"):
            raise urllib.error.URLError("down")
        return {"events": []}
    with pytest.raises(urllib.error.URLError):
        br.fetch_games("ncaab", 2026, datetime(2026, 3, 19, tzinfo=UTC), get)


def test_which_tournament_is_in_season():
    at = lambda *d: datetime(*d, tzinfo=UTC)  # noqa: E731
    assert br.season_now("ncaab", at(2027, 3, 14)) == 2027
    assert br.season_now("ncaab", at(2027, 2, 1)) is None
    assert br.season_now("cfp", at(2026, 12, 24)) == 2026
    assert br.season_now("cfp", at(2027, 1, 20)) == 2026, "January's games belong to last year's season"
    assert br.season_now("cfp", at(2027, 3, 14)) is None


def test_the_ratings_freeze_at_the_lock():
    lock = LOCK
    before = {"asof": (lock - timedelta(hours=30)).isoformat()}
    assert br.needs_refit(None, lock, lock)
    assert br.needs_refit(before, lock, lock - timedelta(hours=2)), "a day old"
    assert not br.needs_refit(before, lock, lock - timedelta(hours=20)), "ten hours old"
    assert br.needs_refit(before, lock, lock + timedelta(days=2)), "one last fit, at the lock"
    assert not br.needs_refit({"asof": lock.isoformat()}, lock, lock + timedelta(days=2))


def test_an_unopened_contest_is_nothing_rather_than_a_failure():
    def get(url):
        raise urllib.error.HTTPError(url, 404, "no", None, None)
    assert br.collect("ncaab", 2027, LOCK, get) is None


def test_a_bracket_is_stored_once_and_replaced():
    duckdb = pytest.importorskip("duckdb")
    database = Database.duckdb(duckdb.connect(":memory:"))
    ensure_analytics_schema(database)
    for observed in ("a", "b"):
        br.save(database, {"kind": "cfp", "season": 2026, "observed": observed}, {"asof": LOCK.isoformat()}, LOCK)
    payload, model = br.stored(database, "cfp", 2026)
    assert payload["observed"] == "b" and model["asof"] == LOCK.isoformat()
    assert database.fetchone("SELECT COUNT(*) FROM brackets")[0] == 1
    assert br.stored(database, "ncaab", 2026) == (None, None)


def test_a_neutral_court_teaches_nothing_about_home_field():
    """Same results, once at home and once on neutral floors: only the first can say that
    playing at home is worth something."""
    day = datetime(2026, 1, 1, tzinfo=UTC)
    pairs = [(a, b) for a in "ABCD" for b in "ABCD" if a != b]
    at_home = [Game(f"{a}{b}", "ncaab", day, a, b, 5.0) for a, b in pairs]
    neutral = [Game(f"{a}{b}", "ncaab", day, a, b, 5.0, True) for a, b in pairs]
    assert fit_ratings(at_home, ridge=1.0).hfa == pytest.approx(5.0, abs=.01)
    assert fit_ratings(neutral, ridge=1.0).hfa == pytest.approx(0.0, abs=.01)
    mixed = fit_ratings(at_home + neutral[:1], ridge=1.0)
    assert mixed.ratings["A"] > mixed.ratings["B"], "the neutral win is credited to the team"


def test_score_dates_cover_both_football_seasons_and_stop_today():
    days = br.score_dates("cfp", 2026, date(2026, 12, 18))
    assert min(days).year == 2025 and max(days) == date(2026, 12, 18)
    assert date(2026, 5, 2) not in days


def test_the_payload_is_plain_json():
    payload = br.attach(br.parse_contest("cfp", 2026, contest()), {"sd": 16, "ratings": {"10": 9.0, "20": 5.0, "30": 1.0}})
    assert json.loads(json.dumps(payload)) == payload
