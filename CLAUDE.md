# Dissent — how this works

Read this first. It exists so a session starting cold does not re-derive things that
were already measured, or re-make mistakes that were already made.

The app is at <https://sportsbook-qyrh.vercel.app>, the repo is `jharig602/sportsbook`,
and the database is Neon Postgres. Everything deploys on push to `main`.

---

## The one idea

A sportsbook prices its own board coherently, so a book cannot disagree with *itself* by
more than rounding — which is why the Edges page correctly reports zero on 8,357 games.
The only thing worth acting on is where one book disagrees with **the others**.

So every quote is priced against the **leave-one-out median** of the other books. A
point of line is worth 3.24 points of win probability in the NFL and 2.64 in college,
against the 2.4 that −110 charges — so a one-point disagreement between books clears the
vig outright, where a same-book inconsistency never can.

The name is that idea: the disagreement is the whole signal, and most days there isn't
one.

---

## Layout

```
collector/     Python. Polls feeds, writes Postgres, grades, refits. Runs on GitHub Actions.
web/           Next.js App Router. Reads the same database. Deploys to Vercel.
tests/         Python tests (pytest).
web/lib/*.test.ts   Web tests (node:test via tsx).
```

Run everything before pushing:

```bash
.venv/Scripts/python.exe -m pytest tests/ -q     # from the repo root
cd web && npx tsx --test lib/*.test.ts && npx tsc --noEmit && npx next build
```

---

## The rules this project runs on

These are not style preferences. Each one is here because breaking it produced a wrong
answer that looked right.

**An error must not present as a finding.** This is the whole posture. A silent team-match
failure looks identical to "the books agree". A stale quote looks identical to an edge. A
query cap looks identical to a count. Every filter reports what it removed; every fallback
says it fell back.

**Measure before asserting, and delete the assertion if it loses.** Several confident
hypotheses have been wrong here — see *Measured findings* below. When a measurement
contradicts a belief, the measurement wins and the belief gets deleted rather than
softened.

**Refuse rather than guess.** `team_match.py` will not match teams it is unsure of.
`buildPlan` leaves a pinned week empty rather than substituting. `poolWin` throws on an
inconsistent leg. A guess that is usually right is worse than a refusal, because nothing
downstream can tell the difference.

**Exact, not simulated — with one exception.** Numbers get compared against other
numbers, and sampling noise reads as a difference between plans. `last-standing.ts` is
the only module that samples, it uses a fixed seed so the error is common to every
candidate, and it says so at the top.

**Credentials never reach chat, argv, or storage.** Read from the environment. `redact_url()`
keeps API keys out of `raw_responses.url`. Secrets live in `PRODUCTION-SECRETS.txt`
(gitignored) and GitHub Actions secrets.

---

## Measured findings (do not re-litigate these)

| claim | verdict |
|---|---|
| Big spreads are more volatile | **False.** Residual sd is flat 14–15 from 0 to 45 and *lower* at 45+. Cover ~50% at every band. |
| College home-field advantage is real | **Shrank to nothing** on 7 seasons: +1.40 z=2.89 → +0.26 z=1.32. |
| The +37% moneyline edges were real | **No** — 79 artifacts of multiplicative de-vig failing in the tails. Thresholds moved to the probability scale. |
| z-score gating cuts false alarms | Cut them 42%→19%, but real detections 47%→9.5%. **Rejected.** |
| Correlation with the field is harmless | **False.** It cuts against you on the crowd's ticket and for you off it. |
| Survivor: maximise survival | **Wrong objective.** The pool pays the last entrant standing; a 13-entry pool wipes out entirely ~44% of seasons. |
| Blowouts should be filtered because they are unpredictable | Right action, **wrong reason**. They are predictable; the sample is too thin to have fitted the residual *shape*, and nobody bets those lines. |
| Rivals already carrying a loss can be modelled as one mixed field | **Yes, measured.** Each rival drawn independently from the recorded split, against the exact two-group integral: +0.24% on a 141-entry pool (89 unbeaten / 51 on a last life), +1.66% on an 11-entry one (8 / 2). Stable at 1,500 and 12,000 seasons, so it is the approximation and not noise. |
| The margin and the total move together | **Barely.** Fitted on 7 seasons: r = **+0.002** in the NFL (2,020 games, a twentieth of an SE from zero) and **+0.095** in college (5,681 games, ~7 SE — real but small). Spread and game total in one NFL game are near-independent; any correlation markup a book charges on that pair is juice. |
| A team total is just another leg | **No, and this is the one that matters.** Home points are `(total + margin)/2`, so a home team total correlates with the margin at **0.70 NFL / 0.73 college** *by construction*, whatever the fitted r is. Multiplying those legs is badly wrong. |
| Games land over the closing total | **True and not enough.** Mean total residual +0.58 NFL / +0.61 college → 51.8% and 51.5% on the over. Break-even is 52.38%. Measured, real, no bet. |
| A power rating from scores beats the closing line | **No.** Walk-forward on 7 seasons, `collector/ratings.py`. College: 50.9% over 4,586 games (ROI -2.8%), decisively short of 52.38%. NFL: 53.5% at 3+ points of disagreement over 897 games, ROI +2.2% -- but p=0.019 against a coin flip becomes **0.12** once the six thresholds that produced it are counted, and p=0.26 against the vig becomes 1.0. A hint, not a result. Do not build on it without new information. |
| Fitted home-field advantage is a check on the data, not just an output | **Yes, and it caught one.** NFL came out at **1.67 points**, which is right. College came out at **6.54**, roughly double any credible figure, because barely-seen teams are shrunk toward average and play almost every game away -- the error lands in HFA. Excluding them moved it to 5.70 and lifted the college cover rate 0.8pp, so the college fit is still partly contaminated. A coefficient that is right on clean data and absurd on dirty data is pointing at the data. |
| Home field is uneven, so the market misprices the extremes | **No, and the model has good face validity anyway.** Per-team home field, fitted unpenalised and shrunk toward the league: NFL's strongest are **Denver +2.3, Kansas City +2.3, Buffalo +2.2** and weakest Atlanta/Carolina +1.2 — altitude, crowd noise and weather, found from margins alone. College's strongest include **Boise State +6.5**. But the whole NFL spans 1.1 points, and against a flat home field per-team made the NFL **worse** (53.51% → 51.74% at 3+ points) and college better by **+0.78pp, which is under one standard error**. Family p against the vig: 1.0 in both. Home field is real, uneven, and correctly priced. |
| Player props are roughly independent of the score | **No -- measured, and stable on held-out years** (`collector/prop_correlation.py`, nflverse 2015-21 fit, 2022-25 check; results in `web/config/prop-correlation.json`). Latent Gaussian-copula correlation with the team's spread miss / the total's miss: RB anytime TD **0.32-0.33 / 0.26-0.27**; WR ATD 0.17-0.19 / 0.27-0.29; TE ATD 0.13-0.15 / 0.23-0.24; QB 1+ pass TD 0.28-0.34 / **0.44**; RB rush yds **0.29-0.30** / 0.06-0.08; QB pass yds 0.05-0.11 / **0.29-0.31**; WR rec yds ~0.05 / 0.17; TE rec yds ~0 / 0.11; WR receptions ~0 / 0.12. A scorer scores 1.30-1.37x his own base rate when his team covers AND it goes over. Player level is removed (each game ranked within the player's own season) and roles are set by SEASON averages, never by the game, so game script is not built into the sample. The estimator recovers a known rho within 0.03 on synthetic data (test). |
| A market/league breakdown shows where the rule works | **Only with the search priced in.** Six cells of ~17 games contain a 70% cell one time in eight per cell; `selection.familyP` reports how often the *best of six* looks that good with no edge anywhere. |

---

## Things that bit, and the fix

- **Staleness cutoff equal to the poll interval** (both 24h) emptied the college board.
  `FRESHNESS_HOURS = 30` now exceeds `INTERVAL_FAR_HOURS = 24`, and each names the other.
- **`pickPopularity(1)` hardcoded week 1** — from week 2 it read September's crowd against
  November's teams. `currentNflWeek()` mirrors the collector's rule; each side names the other.
- **`ORDER BY move_strength DESC LIMIT 500`** made `totalAlerts` read exactly 500 forever,
  and "awaiting" was that cap minus every grade ever written. Counts come from SQL now.
- **A promo reminder gated on a two-hour window** never fired once in five days, because
  GitHub delivers runs at arbitrary times. Windows are wide; "once" is enforced by
  remembering the date.
- **Times rendered in the server's zone** (UTC on Vercel) put every kickoff five hours
  late and filed Saturday-night games under Sunday. `DISPLAY_TIME_ZONE` is pinned.
- **`poll_runs` has a row per poll**, not per cycle, so a naive median gap read "every 3m".
  Timestamps within 30 minutes collapse to one cycle first.
- **Deploy checks that matched a string the previous build already had** confirmed deploys
  that had not landed. Twice. Poll for something only the new build can produce.
- **Test fixtures pinned to a date, checked against the real clock.** Twice now: the
  Python `tests/helpers.py` kickoff went past and six tests failed mid-afternoon, then
  `book-lines.test.ts` quotes dated 2026-09-12 aged out of the 30-hour freshness window
  three days later. Both failed with no code change behind them, which points at the
  wrong thing. **Any function that takes `now` gets it passed explicitly in tests**, and
  fixture dates are relative or paired with that `now`.
- **A duplicate inside one batch stopped collect for two weeks** (2026-11-01 to 11-14).
  `store_alerts` skipped ids already stored but not repeats within the batch, one move
  was detected twice in a pass, and the primary key failed every run -- skipping every
  step after detection (survivor popularity, shop picks, every push, the prune). Dedupe
  by id inside the batch too. A red collect is never "just alerts": check what it skipped.
- **Dispatcher responses printed picks into the public log.** Bet of the day returned the
  whole pick and the survivor reminder both entries' teams until 2026-11-14. Every
  dispatcher returns counts only; `dry` previews are the one exception and collect never
  sends `dry`.
- **Gating a commit on a pipeline's exit status.** Twice: once a red test run was pushed
  because the chain's exit was read instead of the suite's, and once `tsc | grep` inside
  `$(...)` printed "tsc exit 0" directly above a listed type error, pushed it, and broke
  the Vercel build (`d857a29`). `tsx` runs scripts without typechecking, so a script can
  work in Actions and still fail the deploy. **Redirect the tool to a file, take `$?`
  from the tool itself, and gate on that** — or on the suite's own `fail 0` line.

---

## Reading the record

Three markets are collected, graded and shopped, but they are **not equally modelled**:

- **Spread** — fully modelled. `fit_margins.py` fits `margin + home_spread`, giving
  dispersion, key-number mass and push odds, bucketed by spread size.
- **Moneyline** — shopped against other books' de-vigged prices, no model needed, and
  **band-limited**: outside roughly even money it refuses to quote a return, because
  multiplicative de-vig breaks in the tails. That refusal killed the 79 phantom +37%s.
- **Totals** — graded correctly (`grade_total` is right), and priced with the margin
  model's **league-wide** spread of results. Until 2026-12-24 a 40.5 *total* was looked up
  in the |home_spread| buckets, landed in the blowout band and overstated a point by ~13%.
  **There is still no totals model.** `historical_lines` has the closing totals and
  `game_results` the scores, so one is fittable on the same backfill.

**The fair chance counts what each book charges** (`fairFromBooks`, `shop.ts`, 2026-12-24).
Each other book's two prices set its probability at its own line, that is moved to the line
being priced, and the middle book is the answer. Before, the middle line was a coin flip
whatever it cost, so any cheap price on the unpopular side read as an edge.

**A spread moves across margins, not points** (`moveSpread`, `key-numbers.ts`). Games land on
3 about 6.5% of the time when the spread is near it, twice what a smooth curve says, and
college lands on 7 almost as often. Weights are measured (`scripts/key-numbers.ts`, workflow
`key-numbers`) and held up on the half of the games they were not fitted on. Without them the
cheap side of a 3 tops the board: +2.5 (+111) against a field at +3 read as +5.1%. Totals
still move at a flat rate.

**The shop has its own version stamp** (`SHOP_RULE_VERSION`, `shop-rule.ts`). It used to
borrow the line-MOVE rule's id, so changing either would have reset the other's record. Bump
it whenever `shopSide` would answer differently. Record shows the two versions one at a time
(`?rule=before`), and the census calibration reads only the current one. **The bet of the day
still learns from both**: the old record is what keeps it off NFL spreads. Learning can veto a
good price but never rescue one worse than fair.

**Shop wording: a good price, never a profit** (`PRICE_NOT_PROFIT`). The number is "vs fair"
or "best price", on the Shop, the game page, the bet of the day, its push and `get_shop`. Do
not bring back "beats the vig" or "expected return" there.

The **Record** page has **two sources**, and they are never pooled:

- **Line moves** — `alerts` → `alert_grades`. Cover 61.4%/101 (beats a coin flip
  p=0.022, not break-even p=0.070); line value 38.8%, already failed.
- **Line shopping** — `shop_picks` → `shop_grades`, new in v16. **Everything on this
  page before v16 was the movers**, under a title that reads as a verdict on the whole
  app. That is how it was read. Label the source, always.

**Shopping is judged by return, not win rate** (`shop-record.ts`). Its picks are at every
price, so 52.4% is the wrong bar: a +300 underdog breaks even at 25%, and a −200 cell can
win 60% and lose money. Each cell shows profit per $1 at the prices taken beside the
predicted return. The verdict is price-aware: under fair pricing a pick paying `b` per
dollar has variance exactly `b`, so a cell is called only when its return clears
`z * sqrt(sum b) / n` (Bonferroni across six). **Picks collapse to one result per game,
market, side and line** first — several books on one number were counted as several
results decided by one game. The bet of the day learns from the collapsed results too.

**Has it made money? No: about break-even** (`scripts/edge-size.ts`, workflow `edge-size`,
2026-12-24, errors clustered by game). Live picks returned **-0.8% +/- 3.1** on 3,315 results
from 842 games, against +1.8% predicted. The census says the edge is real as a *saving*:
betting every line returned -3.3%, and the return rises with the measured edge all the way
up (-13% below -4 points, -5% to -2, -2% to 0, about 0 above it; slope 1.12 +/- 0.43). So
shopping recovers roughly the vig and has not been shown to beat it. Being pickier is
unproven, not disproven: picks predicted at 5% or more returned +6.8% +/- 16 on 241. At that
rate no season settles it, so do not present a top band, or a best cell, as a way to win.

**Did the picks beat the closing price? No** (`scripts/closing-value.ts`, workflow
`closing-value`, 2026-12-24). 2,573 separate live results, valued at the other books' last
prices before kickoff, were worth **-0.9% +/- 0.3**, against +1.8% claimed. The method checks
out: every priced line came out -4.4% and really returned -4.3%. More than half the claim was
never there: counting the juice and the key numbers cuts +1.8% to +0.7% at the moment of the
pick. The rest was gone by kickoff. No band or cell clears zero after allowing for how many
were looked at (5%+ picks -0.8 +/- 2.4; college moneylines +0.7 +/- 0.8, and Kalshi's close
put all moneylines at -0.6 +/- 1.0); both spread cells are below it. This is a real answer,
not "luck": shopping saves about 3.5 points against blind betting and does not beat the
market. 1,087 of 4,844 picks had no later price from three books and are not covered.
(First measured at -0.5% with every half point priced alike; key numbers were added the same
day and are the reason for the difference.) These figures and the ones above are the OLD
picks: run either workflow with `rule: before` to repeat them, or `now` for the current ones.

Only shopping has a **calibration** table, because only it states a probability. A band
is judged against *its own claim*, not break-even: predicting 42% and delivering 42% is
honest and still a losing bet. A Brier score sits alongside, because a rule that says
50% about everything is perfectly calibrated and perfectly useless and the table cannot
see it.

The grid cuts cover rate by market × league. Every cell is judged twice: `alone`
(z=1.96, the naive number, not safe to act on) and `adjusted` (Bonferroni across the
six). `selection.familyP` prices the search itself — the probability *some* cell reads
as well as the best one does when nothing has any edge. It is usually large.

**Recording rules for `shop_picks`** (both are statistical, not tidiness): one row per
*offer*, not per poll — the board recomputes every cycle and repeated rows are one
observation, not dozens, so `pick_id` hashes the offer and re-inserts DO NOTHING; and
*every* positive row, not just those clearing the notification bar, or the sample
measures the notification threshold instead of the rule.

## Scheduling reality

`.github/workflows/collect.yml` is dense inside game windows and sparse outside, asking
for ~144 cycles a week (~21/day). **GitHub has historically delivered 3–5 a day, at
arbitrary minutes** — measured over five days, zero landed in the old two-hour promo
window. Whether the new shape is delivered any better is visible on the Freshness line,
not assumed.

Minutes are not a constraint: the repo is public, so Actions are unlimited. The three
real limits, measured:

| limit | figure |
|---|---|
| **ESPN** (unofficial endpoint) | ~195 requests per cycle. Being blocked leaves you with no data, not stale data. |
| **Neon** free tier | 0.5 GB. ~612 snapshot rows per cycle, plus raw bodies pruned at 7 days. |
| **GitHub's scheduler** | Drops most of what a dense cron asks. Asking harder does not produce more. |

And the one none of those capture: **lines barely move midweek.** NCAAF prices are 6%
populated 13 days out. Polling hard on a Tuesday is watching nothing happen, repeatedly.

**The kickoff watcher starts collect on time** (2026-12-24). GitHub delivered two of the four
weekday runs, and the board was 15 hours old by midday with a game that night.
`dispatch-kickoff` now also returns `collect`, the seconds until a run is due
(`web/lib/collect-due.ts`): every 30 minutes in the 3 hours before any kickoff, every 3
hours inside 18, every 6 inside 36, never midnight-8 AM Central, null with no game that
close. The watcher sleeps until then and starts `collect.yml` with the workflow's own
token, so there is no key to manage. The cron is the backstop: any run it delivers starts a
watcher. The watcher therefore runs nearly around the clock in season and exits out of it.

**Odds API credits are paced** (`near_interval`, `shop_lines.py`). Runs arriving on time made
the flat 3-hour interval affordable only until about the 22nd of a football month
(simulated). The interval stretches to spread what is left to the 1st, when the quota resets
(260 left on 2026-11-29, 494 on 12-02).

Consequences that are already handled, and must stay handled:

- Anything time-gated uses a **wide window** plus a **stored "already sent" marker**,
  never a narrow window.
- Nothing counts down to a scheduled minute. `Freshness` reports when the collector last
  ran and the measured median gap, and warns when the gap doubles.

---

## Schema

`collector/schema.py` owns it. `ANALYTICS_SCHEMA_VERSION` is currently **29** (v29 `brackets`, one row per tournament; v28 `scope` on `oauth_codes`/`oauth_tokens`, so a read-only approval stays read-only; v27 the Claude connector's sign-in: `oauth_clients`, `oauth_codes`, `oauth_tokens`, all secrets as SHA-256, plus the `mcp_calls` audit log; v26 player-prop legs in `bets` + `leg_results`, unpriced parlay legs; v25 `exchange_props`, Kalshi player props; v24 added the four `exchange_*` tables for Kalshi; v23 widened `bets_side_check` for odd/even, Postgres-only via `POSTGRES_MIGRATIONS`, since DuckDB cannot replace a CHECK).

Additive tables go in the DDL (all `CREATE TABLE IF NOT EXISTS`). **New columns must be
added to `ANALYTICS_MIGRATIONS`** or they will not exist on an upgraded database.

**Always push a schema change and run the migration before deploying web code that
selects the new column.** Push `collector/schema.py` alone, `gh workflow run collect`,
wait for it, then push the web change.

---

## The ledger

Bets are logged from wherever the decision was made: the game page, each book's row under
Line shopping, and the promo card all link to `/bets` with the game, market, side, line,
price, book, stake and bonus flag filled in (`lib/bet-link.ts`, strictly re-validated on
read). The form finds games by typing team names and lists games that kicked off in the
last 48 hours after upcoming ones — the old dropdown held the first 80 upcoming games, so
a college Saturday's game or a bet logged late could simply be missing.

`bets` is append-only. Nothing is ever updated, because the outcome is derived from
`game_results` at read time and a corrected score corrects the P&L by itself.

- A **correction** is a new row with `supersedes` set.
- A **removal** is a correction with `voided` set — a tombstone, not a DELETE.
- A **parlay** is one row per leg sharing `parlay_id`, written in a transaction, with
  `parlay_price` stored rather than derived (books round the product down). `tally`
  counts one row per *ticket*; counting legs reads a 3-leg $5 bet as $15 risked.
- A **cash-out** is the one stored verdict in the schema (`cashout`, v15). It has to be:
  the ticket was sold back at a negotiated price and the final score stops deciding
  anything. A $50 bonus moneyline at +920 cashed for $193.98 grades as +$460 or $0 if
  left derived — both wrong, and indistinguishable from right. Same bonus asymmetry as a
  win: bonus means the whole figure is profit, otherwise `cashout - stake`. On a parlay
  it sits on every leg and is counted once. The score is **still graded underneath**
  (`heldInstead`) so the page can report what holding would have paid — one cash-out
  says nothing, twenty say whether the decision is any good.
  **In the record, a cash-out counts by the money it made** (owner's rule, 2026-09-26):
  up is a win, down is a loss, even is a push (`recordResult`), and the Bets page files it
  under Won or Lost the same way. It is still counted apart in `cashed`, and the
  held-instead comparison still runs.
- A **player prop** (v26, owner's spec 2026-10-24) is `market = 'prop'` with
  `prop_player`, `prop_stat`, over/under `line` (Goff 275+ passing yards = over 274.5; an
  anytime TD = over 0.5). No score decides it: its result lives in `leg_results` (a tap on
  the Bets page, or the box score), joined in by `listBets` as `prop_result` -- latest row
  per leg wins, so a wrong tap is fixed by tapping again and `bets` is never edited. A
  parlay leg's own `price` may be NULL (same-game slips show only the combined price); an
  unpriced leg still wins or loses and the ticket pays off `parlay_price`. A voided prop
  leg sends the ticket to `needsCorrection`, like a pushed game leg. Logged from the Bets
  page's parlay form (`ParlayForm`) or the same-game builder's player leg. **Settled
  automatically** from ESPN's box score once the game is final (`collector/prop_results.py`,
  in collect and results-now): exact normalised names only (letters/digits, Jr/Sr/II
  dropped; colliding names skipped), a leg with ANY recorded result is never overridden, a
  player missing from the box stays pending (DNP and a misspelling look alike), first-TD
  stays a tap. Anytime TD counts rushing, receiving and return TDs, not passing.
- A **hedge** -- bets on opposite sides of one game (home vs away in spread or moneyline,
  in any mix, or over vs under on one total) -- is **one position** (`hedge.ts`, owner's
  ask 2026-10-04). Detected, never declared: the record counts it once, by net money; the
  Bets page shows one card with each bet inside; the win/loss push announces the net once
  both settle; "if all win" uses its best case (one side winning), not both. Money totals
  are untouched. Bets that merely share a game (a spread and an over) are not a hedge.

---

## Bet of the day

The Shop page card and a once-a-day push (`/api/dispatch-daily`, only sent when there is
a bet). Among line-shopping rows at your books that clear break-even by **1.5 points**
(the shop-alert bar) after learning, it picks the **likeliest winner** — not the biggest
return, which drifts to long prices where estimates are shakiest. It never picks a game
with a standing bet in the viewer's ledger (`openEvents` uses `activeBets`, so voided and
corrected rows do not block, and cashed-out tickets are finished). "No bet today" is
shown, not hidden: it is the usual answer.

**Never against your team.** A bet backing the opponent of a team in My teams is
skipped by the single, the parlay and the same-game parlay (`betsAgainst` in
`favourites.ts`), and the card counts what it skipped — a bet the app declined to mention
without saying so is indistinguishable from one it never saw. Totals are never "against"
anybody: an over or under picks no side. The SGP's reference line still uses every row,
because what a game is priced at does not depend on which side you would bet. Cost,
measured when it was asked for: passing the Jets at +265 against the Lions gave up about
a dollar of boost value.

The **parlay of the day** (`bestParlay`) uses the same qualifying bets, two at a time:
different games, one book, never the single's game (so taking both never stacks two
tickets on one result), likeliest pair first, priced at the combined price **rounded
down** as books pay (`parlayPrice`) and required to stay positive there. `LogParlay` is
the only screen that can record a parlay; it asks for the slip's combined price rather
than assuming the product.

**Learning** (`learnedShift`): for each market × league, the gap between how often graded
shop picks won and how often they were predicted to, shrunk by `PRIOR_STRENGTH = 100`
(`(hits - expected) / (n + 100)`), is added to future probabilities. Twenty lucky results
barely move it; hundreds do. This makes predictions match outcomes more closely over
time. It does **not** promise more wins per week, and nothing here should claim that.

The FanDuel $5/$50 qualifying promotion ended and its code (card, plan, `promo.ts`,
`dispatch-promo`) was removed; restore from git history if it recurs. `promo-window.ts`
stays — it is the daily window the bet of the day uses.

## Pushes

Nine dispatchers, all `/api/dispatch-*`, all but one called by `collect.yml` after the scores and
odds steps, all guarded by `refuseUnlessDispatcher`, all offering on every run and
remembering what they sent (GitHub delivers runs at arbitrary minutes):

- **Bet of the day** (+ parlay in the same message) — once a day, only when one clears.
- **Your team this week** — once per game in the 30 hours before kickoff, daytime only;
  the cheapest way to back them. Skips a game you already hold.
- **Win and loss** — one per ticket once final, owner's ledger only (`HOUSE`), games that
  kicked off in the last 36 hours only (without that bound the first run would have
  pushed the whole season), held midnight–8 AM Central (push windows stay on Central; displayed times are Eastern), and one summary when more than
  three land at once. Cash-outs are not announced; voided and corrected rows are gone
  before it looks.
- **Line-shopping alerts** — **switched off** by the owner (2026-09-25) with `?notify=0` in
  `collect.yml`. The endpoint still runs every cycle, because it is the only writer of
  the line census and shop picks; dropping the step would have silently stopped the
  Record page and the calibration. When on: edges at your books over the bar. The repeat check
  compares **edge in points**; for a while the dispatcher stored the expected *return*
  (~0.04) in its place and every alert re-sent every run. `notificationRecord` is now the
  only writer, and a test feeds what it records straight back into the check.
- **Expiring promo** (`dispatch-promo-expiry`, 2026-10-19) -- once per available token
  in the 24 hours before it expires, daytime only, owner's promos only. For a profit boost
  or bonus bet it names the best use on the board now (`findBoosts`, bonus mode for bonus
  bets). The money a promo tracker can lose is a token lapsing unused.
- **Survivor reminder**, and the dormant **movers** dispatcher.
- **Kickoff** (`dispatch-kickoff`, 2026-09-26) — one push per GAME you hold a live bet or
  parlay leg on, as it starts. The exception to "called by collect": collect cannot keep
  time, so `kickoff-watch.yml` is a long-running job that sleeps until the endpoint's
  `next` (seconds to the next kickoff within six hours; capped at ten-minute sleeps so a
  newly logged bet is seen), and starts its own successor at its time cap. Collect starts
  a watcher every run; a cron on game-day mornings is the backstop. Window: 2 minutes
  before to 20 after kickoff, then dropped, not sent late. Overnight (midnight–8 AM
  Central) kickoffs are skipped rather than held -- unlike a result, a kickoff is not
  news in the morning. A dead parlay's remaining legs and cash-outs are not announced.
- **Settling on time** (2026-10-04): the same watcher also settles. The kickoff endpoint
  returns `settle` -- seconds until a started game you hold money on should be over
  (kickoff + 2h45m), 0 once due, null when nothing waits on a score, and it gives up 8
  hours after kickoff -- and the loop starts `results-now.yml` (scores + the win/loss push,
  no odds polling) every ten minutes until the final is recorded. Before this a Monday
  night bet sat until Tuesday's 8 AM collect: the schedule has no Monday-night run.

- **Breakdown alert** (`dispatch-health`, `lib/health.ts`, owner's ask 2026-12-24) -- a push
  when something stops working, again after a day, two, four, and once when it is fixed.
  Three checks, because each misses what the others see:
  - *What each step reported.* `collect`, `results-now` and `brackets` end with
    `collector/report_health.py` (`if: always()`), which posts `steps.*.outcome` -- the
    result from **before** `continue-on-error`. **A new step needs an `id` and an entry in
    `PIECES`**, and must not swallow its own failure with `|| echo` (the shop step did).
    News is two failures in a row at least two hours apart; `popularity` gets 72 hours,
    because survivorgrid's page empties every Sunday night to Tuesday evening.
  - *That anything ran.* Vercel's cron (`web/vercel.json`, four a day, the free plan's limit
    is daily per entry) calls `/api/heartbeat`: nothing for 36 hours, or 14 with a kickoff
    inside 12, and updates have stopped. A dead GitHub cannot report itself. The path is
    open (no input, always an empty 204); set `CRON_SECRET` and it is required.
  - *That the thing was done.* By Sunday 8 AM Central a survivor reminder went out (by when
    one was last sent, not by the marker that was wrong in November); by the Monday after
    Selection Sunday the bracket is stored.
  Season comes from the calendar, never the schedule: a dead collector has no games ahead.
  Replayed over the 2026 season (`fixtures/collect-runs-2026.json`, a test): November's 33
  failures are told within six hours and nothing else is said all year. Settings shows the
  state. `gh workflow run alert-drill.yml` rehearses the real path on practice data.
  **Blind spot:** the push is sent by the app, so if Vercel or Neon is down it cannot come.

**A phone is dropped only when its push service says it is gone** (404/410), and every push
goes through `sendPush` (`push.ts`). Until 2026-12-24 failures were counted, never reset, and
a phone was dropped at five for good. The app also re-registers the phone once a day.

Every response lands in **public** Actions logs: counts only, never teams, results or
money.

## Promo tracker

`/promos` (schema v18: `promos`, `promo_uses`). A calculator and a calendar, never a
handicapper: every function in `promo-ev.ts` takes terms and a price and returns money,
and the optimiser's output is an odds range and a stake. Naming a side would be a claim
the promo structure cannot support.

**What actually costs money is a token expiring unused**, so `expires_at` is the only
required term and the dashboard sorts on it. `status` is available/used and never
"expired" — expiry is the timestamp against the clock, and a stored copy of a derived
fact drifts from what it came from.

Terms are typed in. They sit behind a login with no public feed, and scraping a book
where you hold an account risks the account.

Five types, each with its own formula and optimal play (stake the cap and take the
longest qualifying price for stake-back; max stake, longest odds, FEW legs for a profit
boost). `boostCoversHold(b) = b/(1+b)` is why: a 50% boost only overcomes 33% hold, and
`parlayHold` compounds past that quickly. De-vig offers multiplicative and Shin (solved
by bisection, not a remembered closed form); when a promo's sign flips between them it
has no verdict worth acting on. One price plus an assumed hold is marked `estimated`.

**Two places the source spec contradicted itself**, both pinned by tests: its "+6.7% on
+200" for a 50% boost needs the true chance to be 80% of implied (a ~25% held market) —
at a fair +200 the same formula gives +33%; and its parlay-hold examples imply 4.1%,
7.2% and 5.8% per leg respectively, so per-leg hold is a parameter defaulting to the
4.5% measured here.

## Promotions

A **profit boost** doubles winnings, so a bet is worth `p(1 + 2b) - 1`, about
`1 - q - 2h`: longer odds help, and the book's margin costs twice as much. Its best use
is the longest price whose margin is still small, not the longest price. The workflow
`boost-candidates` ranks one book's moneylines (singles, two-leg parlays) by boosted
value, using the **lowest** of every independent estimate — de-vig flatters underdogs and
a boost multiplies the flattery — and lists sides with fewer than two other books apart,
unranked. **Log a boosted bet at the boosted price** (`boostedPrice`), or the ledger
settles the win at half its real profit.

**The bonus-bet finder** (Promos page, 2026-10-19) is `findBoosts` with `bonus: true`: the
stake is the book's, so value = chance x winnings, taxed, with no loss term; same cautious
chance (lowest estimate), same two-other-books check; "Log it" sets the bonus flag.

**The boost finder** (Promos page, `boost-finder.ts`, 2026-09-26) is the same ranking in
the app, and it adds **game totals**. A total's fair chance is the other books' fair total
(each book's line nudged by how its own over/under are priced) plus the measured lean --
finals land +0.58/+0.61 over the closing total (`score_models.totalMean`) -- scattered by
`totalSd`, with a whole-number line's push counted as the stake back. So at the same
number the over outranks the under, but a point better on the under beats the lean
(tested). A total more than 3 points off the others is stale or mistyped and listed
apart; moneylines against My teams are skipped; each row links to the ledger with the
boosted price filled in. The Actions workflow still exists but prints to public logs.

## Tax

`tax.ts` (owner's ask, 2026-10-11: "the biggest vig there is"). US gambling winnings are
taxable income at the owner's marginal rate; losses only come off when itemizing, capped
at winnings, and only 90% of them from tax year 2026. 24% is the federal WITHHOLDING rate,
not the tax; the owner chose it as his planning rate and it is a setting (`app_settings`
key `tax`, `/api/tax`, owner-only; Settings page). A win keeps `1 - rate` of its profit; a
loss costs the full stake, or `1 - 0.9 x rate` when itemizing. So -110 breaks even at ~60%
at 26% with no loss deduction (tested). Applied where it changes decisions: the Boost
finder ranks on after-tax value; the Bets page shows expected value after tax and the
year's estimated bill (`yearTax`: profit on every winning ticket, losses off only when
itemizing). The Shop's edges and bet of the day are still PRE-tax -- after tax almost no
plain bet clears, which is the finding, and the About page says so.

## Same-game parlays

One final score, asked several questions. `joint-score.ts` prices them; `sgp.ts` turns
that into a price and ranks candidates.

**Never multiply the legs.** Every market here resolves off two numbers — the margin `D`
and the total `S` — so each leg is a half-plane `aD·D + aS·S > c` and a parlay is where
they overlap. Team totals are not a third thing: home points are `(S + D)/2`.

The margin keeps its **empirical** pmf (NFL margins lump on 3 and 7; a normal smooths
that away exactly where a leg sits on a key number). The total is normal from
`score_models`, which is an assumption and is labelled as one. They are joined by a
Gaussian copula at the measured correlation.

`jointProbability` walks the margin grid: for a fixed margin every leg is either already
settled or a plain bound on the total. Exact for this model, not simulated, same answer
every time.

**The product is a price to beat, not an edge.** No feed here holds a book's same-game
price, so the honest claim is "fair at +420, go and look" — checkable on the slip in five
seconds, and unable to be wrong in the quiet way an invented edge is. There is therefore
**no honest ranking by expected value**, and two attempts at one have already failed:

- **`markupBudget` ranked redundancy first.** How far the book could mark a ticket down
  from the product of its legs is widest exactly when the legs are most redundant,
  because redundancy is what makes the product overstate. It put "Titans ML + Titans +6
  + Titans +6.5" at the top of the live page with an apparent 373% of room — one bet
  written three times, since winning outright covers every spread that side would cover.
- **Price ranks lotteries first.** A bonus bet converts at `1 − 1/d`, so "longest price"
  sorts a deep alternate line to the top, and its price is long *because* it almost never
  wins. Length breaks ties among tickets that **already pay** and is never itself a
  reason. A test pins this, and caught a regression that reintroduced it.

Ranking is on the legs' own **measured cross-book edge**, each leg held to the same 1.5
points the single uses. Redundant legs are refused by removing each and repricing: if the
ticket is as likely without it, the leg adds no chance and only shortens the price.

**Every ticket is at one book.** A same-game parlay is placed in one app, so each
candidate is one book's view of one game. It used to take the best price for each leg
across your books, which produced tickets nobody could place.

**The reference line is the consensus of every live book** — not the board snapshot, and
not your own books. It has been wrong both ways. The board snapshot could be stale: legs
reading +6 against a board reading ~−3 turned a 31% ticket into 40%. Your own books' median
fixed that and broke something subtler: legs are *chosen* because your book beats the
market, and centring the game on your book's numbers erased exactly that — the
Gardner-Webb card picked two legs for beating the market by 1.5 points and then priced them
as fair. The all-book consensus is what the margin model was fitted against, so a leg at a
better number than the market is priced as the better bet it is. Stale quotes are left out.

Pushes are valued as the stake back, not as a loss, and only counted when a leg can
actually land on its number: the pmf pools whole-number and half-point lines onto one
half-point grid, so a game priced at −3 shows mass on residuals its margin cannot
produce. Counting that as a push would invent a refund.

**One player prop per ticket, priced from measurement** (2026-10-19). A prop is a third
latent in the same copula (`PropLeg` in joint-score.ts): its own fair chance (Kalshi's
midpoint, or an app's anytime-TD price less an ASSUMED 8% cut, labelled an estimate) and
its MEASURED correlations with the player's team-margin miss and the total miss
(`prop-correlation.ts` -> `config/prop-correlation.json`; positions from
`config/player-positions.json`, regenerate with `collector/player_positions.py` as the
season goes). At each margin the total range the game legs allow is integrated against the
prop's conditional chance (Simpson, 48 steps) -- still exact for the model. Only measured
(stat, position) pairs are priced; first TD, 2+ pass TDs, TE receptions, RB receiving, QB
rushing are refused with the reason. Two props on one ticket are refused: player-player
correlation is unmeasured. Tickets with a player leg log like any other (v26).

Team totals are stored as `market='total'` with a `team` (v20), because that is what they
are. No feed prices them, so the automatic pick cannot find one — the builder prices them
exactly once the price is typed in.

---

## The line census

`line_census` (v21) records **every** priced line the board can compare, bet or not.
`shop_picks` records only what the rule said to bet, written the first moment an edge
turns positive — which selects for the estimate being noisy-high. Such a sample
underperforms its own estimate even when the rule is sound, and nothing inside it can
separate the selection from the rule being wrong.

`edge-calibration.ts` fits `realised excess = slope × predicted excess`, through the
origin, on the collapsed census (one result per number, never per book). The slope is how
much of a measured edge actually turns up:

- **1** — edges are as advertised.
- **0.4** — bet only where the measured edge is 2.5× the bar.
- **0, within error** — the measured edge predicts nothing. Stop betting it; do not
  retune until it looks better.

`calibratedEdgePoints` applies it to the **edge**, not the bar — same arithmetic, read
the honest way round. It is a **no-op** until the slope clears 2 standard errors, never
inflates an edge above its measured value however good a stretch looks, and treats a
negative slope as *no information* rather than as a reason to bet the other side: a rule
that is backwards is one to stop using, and inverting it would stake money on the sign of
a statistic that has not cleared its own error bar.

**This does not find an edge.** It measures how far to trust the edges already found,
which raises returns by betting *less*. If there is no signal it establishes that far
sooner than the picks could, because the sample is the whole board.

Not to be confused with `calibration.ts`, which asks a different question — did the things
called 55% come in at 55% — on picks only, with bands and a Brier score, for the Record
page.

---

## Power ratings

`collector/ratings.py`. Solves `margin = rating(home) - rating(away) + hfa` over every
game at once; strength of schedule is not an adjustment, it is what solving
simultaneously means. Ridge, capped margins, recency half-life, conjugate gradient in
pure Python (no numpy).

**Nothing reads it.** It is graded, and it did not clear the bar. See the findings table.
The grader exists because a power rating always produces confident numbers -- it will
rank 134 college teams to two decimals with nothing behind it.

Rules if this is picked up again:

- **Walk-forward or it is worthless.** A game is predicted only from games that finished
  before its week. The test for that reruns with one game's margin set to 500 and asserts
  its own prediction does not move; asserting the games were merely ordered proves
  nothing, which is what the first version of that test did.
- **Two bars.** 50% asks whether it knows anything. **52.38%** asks whether it is
  bettable. Reporting only the first would have called this a working system.
- **Correct for the looks.** Six thresholds is six draws; `family_p` is the honest number
  and it is the one to quote.
- **Do not tune to chase it.** The parameters in `DEFAULTS` were fixed before the first
  run. The one change since came from a broken HFA coefficient, not a p-value, and both
  specifications are still reported side by side.
- **Per-team home field is done and did not work.** See the findings table. Fitting it
  taught one thing worth keeping: fit the per-team home edge **unpenalised** and shrink the
  answer, never penalise it inside the fit. Home and away games are observed separately so
  the decomposition is exactly identified, but if the deviation is penalised while the
  rating is not, the solver pays for a home edge out of the RATING — which then travels,
  and overrates the team on the road. Measured on a synthetic fortress: 2.4 to 3.9 points
  of rating it had not earned. Fitting a single league number first and reading residuals
  afterwards fails the same way one stage earlier.
- Specifications are looks too. Three specs × six thresholds is **eighteen**, and the
  NFL's best cell at p=0.029 raw corrects to 0.52.
- The next real test is EPA per play from nflverse (free, no key) rather than margin.
  That is new information; another pass over the same scores is not.

---

## Survivor

Objective is **P(last entrant standing)**, ties split — not P(survive). The owner confirmed his pools' rule (2026-10-04): entrants still alive at the end of the season **split the pot** -- exactly what `lastStandingWin` scores. (Everyone busting in the same week is assumed split too; not yet confirmed.) The season is
solved by charging the crowd's team a penalty λ in every week, assigning exactly, and
sweeping λ to trace the survival/separation frontier. Pool size drives the answer: the
recommended team changes at 50 entrants.

Pool labels derive from size unless named. Crowding comes from the popularity feed, and
**null crowding must become 0**, which collapses the model back to plain survival. Never
default it to a guess.

**The field as it stands** is stored per pool (`field`: entrants alive by losses already
taken, you included; `myLosses`). Without it every rival is simulated unbeaten, which is
true for exactly one week. A rival a loss down gets one fewer life; the field's exit
distribution is the head-count-weighted mix (measured above). Your plan runs on
`lossesAllowed - myLosses`. With a field recorded, `size` is its total, not a separate
number.

Recorded as **state, never as a weekly delta** — "90 unbeaten, 51 on one loss", not "51
lost this week". A delta must be applied exactly once; a state can be re-saved or re-run
any number of times. `collector/set_pool_field.py` (workflow `set-pool-field`, dry run by
default) applies it without the passcode and prints sizes and counts only — never `used`,
because Actions logs are public and picks are strategy.

**Two entries in one pool** (2026-10-21: the owner and his Ma in one ~20-25 entry pool,
two strikes, from week 7; the big and small pools are over and removed). Each entry is its
own StoredPool with a NAME ("Me", "Ma") -- they share a size, so `set-pool-field` matches
them by name slug (`newme`-style, spaces and punctuation dropped), and its "already
recorded" check asks only the matched pool (asked of every pool, one entry's field made
the other's update a no-op). Each entry's `rivals` is everyone but itself, so the other
entry is a rival with a known history. The joint plan keeps them on different teams every
week, as for any two pools. The script also takes `remove` (pools that are over) and
`add` (new entries) as workflow inputs.

`seasonGames` only returns `commence_time > NOW()`, so week numbers are counted from the
season **opener** (`seasonOpener`), never from the first block returned — that bug showed
"week 1" every week of the season and aimed pins at the wrong week.

**Each pool's own sheet feeds the field model** (`StoredPool.crowd`, `StoredPool.rivals`,
both set through `set-pool-field`, never with names and never with the owner's own row):

- **`crowd`** — how much the pool herds: the most-picked team's count summed over completed
  weeks, over all picks. Measured 37% (big) and 50% (small) against the national feed's
  ~28%. `poolCrowding` blends it with the national figure as if that were one more week
  of the pool, so a small pool's two weeks cannot set the number alone.
- **`rivals`** — every live rival's history, grouped by identical history and counted:
  the teams spent before `week`, and the pick for `week` when the sheet shows it.
  `fieldFromRivals` walks each group through the season on its own history: a known pick
  is a bloc on that team counted exactly (one pick counts -- there is no threshold), and
  everyone else herds toward their best REMAINING team at the pool's rate, spending it.
  So a team half the pool has used can only draw the other half, and this week's picks
  are off those rivals' boards in every later week. Measured on the week-3 sheet: 59 of
  the big pool's 119 live rivals had already spent San Francisco, 47 Jacksonville, 37
  the Chargers -- the single-crowd model had all 119 still holding every one of them.
  A sheet read for an earlier week still counts as history (its picks become spent
  teams); one read for a later week is ignored. Picks naming a team not playing, and
  spent teams the schedule does not know, are counted and shown, never dropped.
- **The field is blocs, not one crowd** (`Field.blocs`, `last-standing.ts`). Each week
  holds every team some rivals are on; each season draws one uniform per GAME on the
  slate, so a bloc's result does not depend on which other blocs exist (fair
  comparisons between fields), and a bloc on the other side of a game reads the same draw
  inverted -- two blocs on one game cannot both win. Your line follows whichever bloc
  holds your team, or holds the opposite result when a bloc is on your opponent: taking
  the team the field is playing AGAINST wins exactly when the field loses, which the
  single-crowd model scored as unrelated. With one blank-history group the blocs are
  the old greedy crowd week for week (tested); without a sheet the old model runs.
- `restProbabilities` is the non-herding rivals' odds: the mean of their best remaining
  teams. It exists because one number used to do two jobs (the crowd team's odds and
  everyone else's), and moving the crowd onto a weaker team marked the whole field down.
- Both fields must be kept by `parsePools`: the app re-saves the whole pool list on every
  tap, and a dropped field would be erased the first time a team was marked used.
- Refreshing: read both sheets, map the abbreviations to full team names, drop eliminated
  rows and the owner's row, treat picks on games already played as spent (not live), and
  dispatch `set-pool-field` with `rivals` (dry run first), and `used` -- each entry's FULL
  list of spent teams as ESPN names them (`{"me": [...], "ma": [...]}`), validated against
  `kalshi-aliases.json`'s 32 NFL names because "Houston" would match no candidate and the
  planner would offer the Texans again. `rivals` and `used` are read from
  `GITHUB_EVENT_PATH`, NOT the step env: Actions prints every step's `env:` block into the
  public log, which published picks until 2026-10-25. The report is counts only.

**Pins are per pool** (`pinKey`: `pin`, `pin1`, ...) and are planned together. With one
`pin` for "the pool on screen", switching tabs dropped the other pool's pin; that pool fell
back to its favourite -- the team just pinned on this one -- and the two picks swapped.

**Two pools are kept off each other's team for the current week, by the owner's choice**
(2026-09-25): one bad week must not cost both entries. It was argued the other way — the
141-entry and 11-entry pools pay out separately, so the constraint can cost the better
pick in one of them — and the owner decided diversification is worth that. Do not reopen
it. The page states which team an entry was kept off and why.

**The pools are planned as ONE plan, every week** (owner's ask, 2026-10-08, after seeing
the Cowboys on both entries a few weeks out). `buildPoolWinPlans` plans each entry around
every team the earlier ones hold in every week (`reservedByWeek`, honoured by `buildPlan`,
`refineForLives` and the separation sweep), tries every order (exact for 2-3 entries) and
keeps the one with the most `pot x P(win)` summed across entries. Pot = `entered` (else
size): the owner confirmed both pools have the same buy-in (2026-10-08), so pot is proportional to entrants. ~0.5 s for 2 pools x 14 weeks; the crossover is
computed for the winning order only.

**Everyone's chance to win** (`field-odds.ts`, an open table under each pool): every rival
history group's line scored with the same last-one-standing arithmetic and seasons as
yours; the column should sum to ~100% and the page shows the sum. This week's predicted
pick: the NATIONAL split for this week over the teams each rival has left, with the
favourite weighted by their habit LEARNED FROM THE POOL'S OWN SHEET (`rival-habits.ts`,
owner's call 2026-10-08): how often they took this pool's most popular team they still
had, as an odds ratio against what picking by the pool's split would have given, shrunk
toward the pool. Picks are then HANDED OUT (`allocatePicks`) so the column matches the
expected head count per team -- taking each rival's likeliest team put everyone on one
team twice (Cowboys, then Bengals). Later weeks stay greedy.

**Mid-week** (`WeekZero`, 2026-10-08): games already under way drop off the schedule, but
rivals' picks on them stand -- 49 of the big pool's 60 early week-5 picks were on Thursday
night's Cowboys. Such games are kept as `locked` blocs at their pregame chance (1/0 once
final), so those picks are not "teams not playing"; and a rival with no pick yet cannot be
put on a Thursday-Saturday game within 12 hours of kickoff (`closedToUnpicked`) -- the
owner's read: anyone unpicked by then is a Sunday picker.

**A pick already in for the week** (`StoredPool.pick` = `{week, team, counted?}`,
2026-12-24). `used` cannot say when a team was spent, so once the sheet held the owner's
week-16 pick the planner read it as history and recommended a second team for the same
week, with odds for a pick nobody was making. Now:
- The team stays in `used` and `pick` tags it with its week. A tag for any other week is
  ignored, so it goes stale by itself. `parsePools` drops it if the team is un-spent.
- `submittedPick` resolves it against the week being planned, and the plan is built on it.
  Other entries are kept off it whatever the planning order. Alternatives are still ranked
  until kickoff ("if you can still change it"), and a what-if pin may replace it until then.
- Once its game starts it comes from `week0.locked`: pregame odds, then 1 or 0 (a tie is a
  loss). A line taken down leaves it standing as a coin flip, said so (`priced: false`).
- **`counted`** marks a pick whose game was final when the losses were counted, on your own
  entry and on each `rivals` group. Its result is in `myLosses`/`losses` already, so the
  week costs nothing more. Without it a Thursday loss read off a Saturday sheet cost two
  lives, for rivals too.
- Written by `update_survivor_sheet` and by "I picked X" / "I picked someone else" on the
  Survivor page. "Add a team you picked in an earlier week" only marks it used.
- `rivals[].used` must stay in WEEK order: `rival-habits.ts` reads the nth team as the nth
  week's pick. `entryUpdate` sorted it A to Z until 2026-12-24, scrambling every habit.

**The planner has one loader** outside the page, `survivorPlans` (`survivor-plans.ts`), used
by `get_survivor` and the weekend reminder. The reminder built its own without the season's
opener, so every week was week 1: it ignored the sheets as being from a later week, and
`survivorSent(1, ...)` was already true, so nothing went out after its first weekend.

**National shares were filed a week early until 2026-10-08.** Week numbers counted 7-day
blocks from the opener's Thursday kickoff, so Tuesday-Thursday said "last week" while
survivorgrid showed the new slate: every stored week held the NEXT week's picks. Now both
`nfl_week` (collector) and `nflWeek` (web) run Tuesday-Monday, turning at 12:00 UTC
Tuesday. Stored weeks 1-4 are mislabelled; habits no longer read them. Rows are histories, never names.

---

## Confidence picks

`/confidence` (`confidence.ts`, owner's ask 2026-10-11), linked from Survivor. NFL, straight up, every game,
16 points on the surest pick and down. A private 11-player pool the owner is joining:
$25 a week to the weekly winner, $100 a year to the season's most points, Monday-night
total as the tiebreaker.

- **Ranking** -- each game's likelier winner, ordered by chance (all books' de-vigged
  moneylines, spread model as fallback). Maximises expected points exactly (rearrangement;
  tested). This is the play for the **season prize**: an 18-week simulation had playing as
  ranked winning the season ~50% (overstated -- one rival is near-pure chalk too) and every
  underdog policy worth $75-150 less a season.
- **Weekly pot only** -- `weeklyPick`: the ranking, but the underdog nearest **35%** takes
  the top slot and the rest move down one. Backtested on **197 real weeks** (2015 to 2026
  wk5, nflverse closing moneylines + results) against 11 simulated rivals with the pool's
  measured habits (76% favourite in close games, k = 2.5; ranking noise sd 0.12, r ~0.75):
  as ranked 4.8% weekly (fair 8.3%); this rule 12.7% -- 13.6% on 2015-20 where it was
  chosen, 11.8% on 2021-26 held out. Every one-underdog rule in the top three slots landed
  12-14%; a hill-climbing optimizer that preceded it (top-slot leverage) did 11.0% and was
  removed; underdogs in the lowest slots did nothing (4.7%). It costs ~5-6 expected points
  a week, so the season race still plays as ranked. Rivals are simulated, results are real.
- **Line drift** (`scripts/confidence-drift.ts`, workflow `confidence-drift`, 2026 wk 1-5):
  locking an hour before the first kickoff instead of each game's close cost **0.11
  expected points/week** ranked and **0.43** on the weekly plan. The 16-point underdog
  changed after the deadline in 4 of 5 weeks, but the deadline's choice closed 31-38%
  (2.3 points from 35% on average), inside the band the backtest found equally good.
  Top three unchanged 4/5 weeks; one favourite flip in 79 games. Submit once; don't chase.
- **Plan B** (underdogs in the two lowest slots) is a practice-season experiment only:
  backtest 369 vs 367 for the ranking, a tie.
- **Tiebreaker** -- `tiebreakerTotal`: each book's total nudged by its juice, median, plus
  the +0.6 NFL lean, rounded.
- Nothing on the page simulates at request time; the weekly rule's numbers are from the
  backtest above.

---

## Bracket pools

`/brackets` (owner's ask 2026-12-24, for March 2027 and the next playoff), linked from
Survivor. March Madness and the college playoff, points per round, size and points
editable (`bracket_rules`; defaults 30 brackets, the owner's guess, 1-2-4-8-16-32 and 1-2-4-8). **The objective
is winning the pool, not expected points**: a good team few rivals hold beats a slightly
better one half the pool holds.

- **Collected, never fetched by the app** (`collector/brackets.py`, table `brackets`): ESPN
  refuses Vercel. Bracket, seeds, results and the public's real pick share in every game
  come from ESPN's contest feed (`gambit-api`, keys in `KINDS`), one row per tournament,
  replaced. Runs in `collect.yml` (exit 3 = out of season) and in `brackets.yml`, which
  has its own March crons because `collect` can be quiet then. By hand:
  `gh workflow run brackets.yml -f kind=ncaab -f season=2026`.
- **Ratings** are our own ridge fit on the season's scores **before the lock**, frozen at the
  lock, neutral courts carrying no home term (`Game.neutral`). Tested on tournaments the fit
  never saw: basketball 401 games 2021-26, log loss 0.557, 71% right, better than seeds and
  close to closing moneylines; football 157 bowl/playoff games, 0.652, **61% right**. Folding
  round-one lines into the ratings made later rounds worse, so a line prices only its own
  matchup.
- **Engine** (`bracket.ts`, pure): rivals are whole brackets drawn to reproduce the public's
  share in every round; the search climbs from the most-points bracket behind each of 8
  champions, and the shown chance comes from **fresh simulations the search never saw**.
  Options within the simulation's own error of the best are `level`, and the one with the
  most expected points is submitted.
- **Backtest, real results, public-like rivals -- proves little.** March 2023-26, average real
  chance: 10-person 10.6% (even share 10%, claimed 27%); 30-person 21.1% (3.3%, claimed 11%);
  100-person 21.2% (1%, claimed 5%). **All of the last two is one year**, 2026's Michigan; the
  other three lost. Before the `level` rule the 100-person figure was 0%, so one near-tie
  decides it. Playoff 2024-25: 10-person 9.7%, 30- and 100-person 0% -- no evidence it works.
  Do not tune on six tournaments, and do not quote the claimed chances as a track record.
- **Submitted bracket** (`bracket_entries`, key `ncaab:2027`) stores **places** ("2.11"), not
  teams, so a play-in slot picked on Sunday survives becoming a team. After the lock the page
  scores it live and gives the chance from there; it can still be entered late (`enter=1`).
  Personal: never in commits or Actions logs, as with survivor picks.
- `fixtures/bracket-*-2026.json` are real public payloads, for tests and for working on the
  page with no database.

---

## Kalshi (read-only)

Owner's plan, 2026-10-18 (`Desktop/dissent-kalshi-and-selling-plan.md`): Kalshi first, then
maybe selling Dissent. Phase 1 is read-only -- **no order-placement code, ever, without a
new decision**. `collector/kalshi.py` (step "Kalshi prices" in collect.yml, never fails
the run) and `web/lib/kalshi.ts` / `kalshi-db.ts`. Settings, thresholds, fee and team codes
are DATA in `web/config/kalshi.json` and `kalshi-aliases.json`, read by both sides.

- **Michigan is blocked** (preliminary injunction, Ingham County, 2026-09-01). Flag 1
  (stale book: a sportsbook's no-vig chance 2+ points under Kalshi's midpoint) bets at a
  sportsbook and shows everywhere. Flags 2 (Kalshi value) and 3 (book + Kalshi arb) buy on
  Kalshi: always computed and stored in `exchange_flags`, shown only when the viewer's state
  is known and not in `blockedStates` (`kalshiFlagsVisible`; a guest's unknown state counts
  as blocked). While blocked they are the **shadow log** (Settings), scored per $1 contract.
  Removing MI from the config turns them on; a test pins it.
- **Kalshi trades through the game.** Only snapshots before Dissent's kickoff are written
  (Cardinals-Rams sat at 50/50 mid-game against an 86% pregame line).
- **Matching never guesses.** Tickers are `SERIES-YYMONDD{AWAY}{HOME}` and the date is the
  US EASTERN date (Monday night is filed under Monday). NFL: exact team codes via the alias
  table (Kalshi uses WAS and JAC where ESPN uses WSH and JAX). College: both names through
  `team_match` rules, an aliased code standing in for Kalshi's short name. Everything else
  waits in `exchange_unmatched` for a manual link (Settings, `/api/kalshi-link`). Big college
  games appear on Kalshi late in the week; FCS games share the dates, hence the noise.
- **As a reference, not a book.** A deep, tight market (spread <= 3 cents, 100+ contracts at
  the best price) joins `bookLinesFor` / `allBookLines` as a no-vig "Kalshi" row marked
  `reference`; every consensus counts it, `shopSide` never makes a row for it, and the board's
  second-book count and the boost finder's book list skip it.
- **Fees**: taker `0.07 x p x (1 - p)` per contract (unconfirmed: the fee PDF rate-limited);
  the football series are `quadratic_with_maker_fees`, so resting orders pay too.
- **Polling** rides the collect runs (3-5 a day), not every 60 s as the plan hoped.
- **Player props** (v25 `exchange_props`, owner's ask 2026-10-19): rec/rush/pass/rush+rec
  yards, receptions, pass TDs, first and anytime TD, NFL only (`props` in the config). Linked
  ONLY through an already-matched game's ticker suffix, never by names; pregame only; one
  row per contract per PRICE (`last_seen` moves when re-seen) -- ~300 contracts a game would
  otherwise fill Neon in weeks. Game page card (`PlayerProps`): fair chance per rung, and a
  checker giving the worst price worth taking after tax and boost (`worthAt`) and the value
  of a typed-in app price. Props in same-game parlays stay refused until the stat/score
  correlation is measured.
- Kalshi at bet time and at kickoff on ledger moneylines is DERIVED from snapshot history
  (`fairAt`), so `bets` stays append-only and unchanged.

---

## Access

Two passcodes, both checked in `middleware.ts` before any route.

`APP_PASSCODE` is the owner. `APP_VIEWER_PASSCODE` is a guest — optional, and with it
unset there are simply no guests. With **neither** set the app stays open, so you are
never locked out of your own data, and the header shows a red **unlocked** badge.

The line a guest cannot cross is **shared versus personal**, not read versus write:

- **Shared** — the board, the consensus, `/api/book-lines`, settings, notifications.
  Read by everyone, written by the owner. A quote typed into `book-lines` joins the
  consensus every price in the app is measured against, for everybody.
- **Personal** — the ledger. Every guest gets their own and writes it freely.
- **Survivor** is neither: owner-only for **strategy**, not privacy. The objective is
  P(last entrant standing) and its value comes from *not* holding the field's ticket —
  up to 1.43x par in a 137-entry pool. Showing a rival the pick gives that away free.

`viewerAllowed()` is an **allowlist** for API routes. The failure directions are not
symmetric: a missing entry means a guest sees a page that will not load, which they
report; a missing blocklist entry means a stranger writing to the consensus, which
nobody would notice.

It has to be a cookie rather than a bearer secret because the browser calls the write
endpoints itself, and a secret the client must send is in the bundle. The dispatchers
stay open because Actions has no cookie; they carry a bearer secret already.

The repo is **public**. Nothing secret has ever been committed (history was scanned; the
only connection strings are placeholders), and credentials live in Actions secrets and
Vercel env. **Actions logs are public too** — keep anything sensitive out of stdout, and
note `redact_url()` exists for exactly that reason.

**Guessing the passcode is rate-limited** (`unlock-limit.ts`, table `unlock_attempts`,
v22). Ten wrong guesses in fifteen minutes locks out that source; a hundred in an hour
across everyone locks out new logins from anywhere, which is what stops guesses spread
over many addresses. The global lock sounds like it could lock the owner out, and for a
*fresh* login during an attack it can — but the phone's year-long cookie never touches
`/api/unlock`, so an attacker can only block the login you make about once a year. The
check runs **before** the guess is compared, and if the database cannot be read the route
refuses rather than waving guesses through: a limit that turns off on a hiccup is one an
attacker only has to wait out. Addresses are stored as a SHA-256, never raw.

**The limit buys time; the passcode's length decides if it is enough.** At most 2,400
guesses a day get through: a 4-digit PIN falls in about two days, 6 digits in over half
a year, 12 random characters never.

Passcodes and dispatcher secrets are compared as fixed-length digests in constant time.
Every `/api/dispatch-*` route is public by the middleware's rule and must call
`refuseUnlessDispatcher` first; there used to be five hand-copied versions of that check.

Headers: HSTS comes from Vercel. The app adds nosniff, no framing, a strict referrer
policy, a Permissions-Policy switching off hardware it never uses, and a content policy
of `frame-ancestors 'none'; base-uri 'self'; object-src 'none'; form-action 'self'` — no
`script-src`, deliberately: that needs a per-request nonce through every page, and a
wrong one fails as a blank screen.

**Dispatcher responses land in public Actions logs.** Report counts, never team names or
which games you hold money on.

## Whose ledger

`bets.owner_id`, schema v14. Two ways to be an owner and only two:

- **`HOUSE` (`'owner'`)** — whoever holds `APP_PASSCODE`. A fixed string, and
  deliberately **not a valid cookie value** (`validOwnerId` rejects it), so my ledger is
  not addressable by guessing or forging an identifier. It is also what v14 backfilled
  the existing season to.
- **A guest** — 128 random bits minted into a cookie by middleware. No email, no
  password, nothing stored about them. The cookie *is* the credential, which is an
  acceptable bar for a record of $5 bets and for nothing else, so nothing else is kept
  against it.

Every `bets-db` function takes the owner **first, with no default**. A forgotten filter
on a multi-tenant table does not throw — it returns other people's rows and produces a
win rate that describes nobody while looking exactly like one that describes you. The
required argument turns that into a compile error. Cron paths pass `HOUSE` explicitly
(no request means no cookie), which is the other reason there is no default: it would
make "I forgot" and "I meant the owner" the same line of code.

**Never fall back to `HOUSE` when `ownerId` is null.** Show nothing and say so. The
fallback's failure mode is showing a stranger my ledger.

`ledger_transfers` moves a guest ledger to a second device: eight characters, fifteen
minutes, one use, `DELETE ... RETURNING` so two devices racing cannot both win it.
Refused for the owner in both directions — the passcode already works on a phone, and a
code would be a second, weaker way in.


## Claude connector (MCP)

Owner's spec 2026-10-24 (`Desktop/dissent-mcp-connector-spec.md`). Claude in claude.ai
reaches Dissent at `/api/mcp` (Streamable HTTP, `mcp-handler`, stateless) and gets eight
read-only tools -- `get_shop`, `find_boost_spots`, `find_bonus_bet_spots`, `get_game`,
`get_open_bets`, `get_record`, `get_promos`, `get_survivor` (`lib/mcp-tools.ts`) -- and,
since 2026-10-25 at the owner's request, two writers (`lib/mcp-write.ts`): `log_bet`
(singles, parlays, SGPs with props, bonus and boosted bets; `promo_id` marks the token used
via `recordUse`), `record_cash_out` (a correction row per leg, as the app writes it; a
parlay's legs in one `saveParlay`, prop results carried to the new rows) and `edit_bet`
(book, stake, price, bonus flag or time placed, or `remove` as a void tombstone, every leg
at once -- the only way to fix a parlay, which the Bets page cannot correct). A wrong LEG is
fixed by removing the ticket and logging it again, never by rewriting the leg in place. **Each calls what the page calls** -- `buildBoardShop`,
`findBoosts`, `ledgerView` (moved out of the Bets page for this), the survivor planner via
`survivor-view.ts` (moved out of the Survivor page) -- so chat and screen cannot disagree.
Answers are a short summary plus compact JSON, top 10; every price has `as_of` and `stale`
(over 10 minutes); offshore books (`isOffshore`, `book-links.ts`) are left out of what is
recommended unless asked by name or `include_offshore`, and stay in every consensus.
Market reads are cached 45 s per warm instance.

**Sign-in is our own OAuth 2.1 server on the owner passcode** (`oauth.ts`, `oauth-db.ts`),
chosen over Clerk/WorkOS so there is one front door, not two:

- Discovery: `/.well-known/oauth-protected-resource[/api/mcp]` (resource is `/api/mcp`) and
  `/.well-known/oauth-authorization-server`. DCR at `/api/oauth/register`; client ID
  metadata documents are fetched only from claude.ai / claude.com.
- **Redirects only to Claude's callbacks** (`claude.ai` and `claude.com`
  `/api/mcp/auth_callback`); loopback only off production, for the MCP Inspector.
- `/oauth/authorize` is a page behind the passcode; a guest is bounced and
  `/api/oauth/approve` re-checks owner + same Origin. That is the "allowlist only Jacob".
- PKCE S256 only. Codes: 10 min, single use, spent BEFORE they are checked (a wrong
  verifier burns it). Access 1 h, refresh 30 d and rotated; a spent refresh token shown
  again revokes the whole client. Everything stored as SHA-256.
- Open in `isOpenPath`: `/api/mcp` (guards itself, 401 + `resource_metadata`), register,
  token, revoke, the two well-knowns. NOT open: authorize, approve, `/api/connector`.
- Every tool call is logged to `mcp_calls` (tool, inputs, time; 90 days) and limited to
  30 a minute and 1,000 a day per token. Errors reach the chat as one generic line; the
  detail goes to the server log.
- Settings has the address to paste and **Disconnect Claude** (revokes every token).

**The survivor sheet from a phone** (`update_survivor_sheet`, `lib/survivor-sheet.ts`,
2026-10-25). Claude in chat reads the pool's spreadsheet and sends every row's picks by
week, as written on the sheet. It sends no names, and marks the owner's row `who: "me"` and
his Ma's `who: "ma"`.
- `teamFromSheet` reads the sheet's spellings ("Minn", "Da Bears", "NYJets", Kalshi codes,
  cities and nicknames when unique). It never guesses "New York" or "LA".
- Losses come from `game_results` by NFL week (`nflWeek` from the opener), and a tie counts
  as a loss (the pool's rule). Picks on games not final yet count as no loss. A row's stated
  `losses`, when the sheet gives them, wins.
- From that it writes each named entry's `field`, `myLosses`, `used`, `pick` (this week's,
  when the sheet has it), `entered`, `size` and `rivals` (everyone alive but itself, grouped).
- `crowd` is `CROWD_PRIOR` (20/44 from the old pools) plus the pool's own weekly top/picks.
- Every stored named entry must be marked by exactly one row, or nothing is written.
- It uses the same `dissent:log` scope and preview/confirm flow as the bet tools, and the
  saved reply carries `get_survivor`'s new odds.
- It replaces the hand-run `set-pool-field` dispatch for this pool. The workflow stays for
  anything the tool can't express.

**The writers.** Every write is two calls: `confirm` false returns a PREVIEW in plain words
and a `preview_id` (a SHA-256 of the exact inputs); only `confirm: true` with that same id
saves, so what is saved is what was shown. They need the `dissent:log` scope, granted only
by the "Also let Claude log bets" box on the consent page (on by default). A token approved
without it, or issued before v28 (null scope), is read-only, and refreshing never widens a
grant. Other guards:
- **Same rules as the form.** Checks are `lib/bet-input.ts` (`parseSingle`/`parseParlay`),
  moved out of `/api/bets` so the form and the connector cannot drift.
- **Game matching.** Games are matched by team only from 3 days back to 2 weeks out; the
  board holds the whole season, and last month's Lions game is not the one being logged.
- **Duplicates.** The same ticket twice inside 10 minutes is refused.
- **Daily limit.** 100 writes a day.
- **Promo links follow corrections.** `ledger()` walks `supersedes`, so a cashed-out boost
  still counts as promo profit.

Two bugs the move turned up in the old route:
- A null probability was stored as 0 (`Number(null)`). `get_record` now ignores 0/1.
- A parlay leg without a `line` key became NaN, so two opposite moneylines passed the
  contradiction check.

Tested end to end against a throwaway local Postgres (PGlite socket server, schema from
`PostgresStore`, `sslmode=disable` in the URL overrides the app's SSL option): discovery,
foreign-redirect refusal, cross-origin approve refusal, burned and reused codes, refresh
rotation and reuse revocation, all eight tools, disconnect. A FRESH database gets only the
DDL -- column migrations run only on upgrade -- so the test DB needs
`UPDATE analytics_meta SET version = 1` and a second `ensure_analytics_schema`.

## Deploying

Push to `main`; Vercel builds. To confirm a deploy landed, poll for a string **only the
new build can produce** — not one the old build also had.
