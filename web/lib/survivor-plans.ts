/**
 * This week's survivor plans, loaded and built in one place for everything that is not the
 * Survivor page: the Claude connector and the weekend reminder.
 *
 * The reminder used to build its own, without the season's opener. Weeks then count from
 * the first fixture left, so every week was "week 1": it ignored each pool's sheet as being
 * from the future, and after its first weekend it read "already sent" for good (it was
 * still saying so on 2026-12-19).
 */
import { getData } from "./data";
import { buildPoolWinPlans, crowdingFrom, type PoolWinPlan } from "./pool-win";
import { currentNflWeek, pickPopularity, seasonGames, seasonOpener } from "./season-db";
import { getPools, type StoredPool } from "./settings-db";
import { buildPlan } from "./survivor";
import { openWeeks, weekZero } from "./survivor-view";

export interface SurvivorPlans {
  pools: StoredPool[];
  plans: PoolWinPlan[];
  /** The week being planned, or null when nothing is priced. */
  week: number | null;
  /** Whether the national feed had anything to measure crowding from. */
  crowdingMeasured: boolean;
}

export async function survivorPlans(now: Date): Promise<SurvivorPlans> {
  const data = getData();
  const [models, games, board, opener, pools, results] = await Promise.all([
    data.marginModels(),
    seasonGames("nfl"),
    data.games(),
    seasonOpener("nfl"),
    getPools(),
    data.results().catch(() => []),
  ]);
  const popularity = await pickPopularity(await currentNflWeek()).catch(() => ({}));

  const weeks = openWeeks(games, models.nfl ?? null, opener, now);
  const priced = weeks.filter((w) => w.candidates.length > 0).length;
  const horizonWeeks = weeks.slice(0, priced);
  const crowdTeam = buildPlan(horizonWeeks, priced).greedyPicks[0]?.team ?? null;
  const measured = crowdingFrom(popularity, crowdTeam);
  const finals = new Map(results.map((r) => [r.event_id, r]));
  const first = horizonWeeks.find((w) => w.candidates.length > 0);
  const week0 = weekZero(board, finals, models.nfl ?? null, first?.candidates ?? [], now.getTime());
  return {
    pools,
    plans: buildPoolWinPlans(horizonWeeks, pools, {
      crowding: measured ?? 0,
      popularity,
      crowdingMeasured: measured !== null,
      week0,
    }),
    week: first?.week ?? null,
    crowdingMeasured: measured !== null,
  };
}
