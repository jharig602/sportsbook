/**
 * What was a bet worth by the last prices before kickoff?
 *
 * Wins and losses are a very noisy way to judge a price: a true 2% edge needs thousands of
 * results to show. The market's final number is a far quieter referee. If a pick is worth
 * more than it cost at the close, on average, the edge was real; if it is worth less, the
 * gap was noise or a number the market had already left.
 *
 * Two differences from `shopSide`, both deliberate:
 *
 *   - **The juice counts.** `shopSide` calls the consensus line a coin flip. A book at
 *     -3 (-125) does not think -3 is a coin flip, and a pick chosen for its good price is
 *     exactly where that matters. Here each book's own two prices set its probability, and
 *     that is moved to the pick's line.
 *   - **No raw implied price as a fallback.** It still has the book's margin in it, which
 *     would make every pick look better. A book without both prices is left out.
 *
 * A whole-number line can push. That shrinks a return slightly towards zero and is ignored.
 */
import { deVig, type MarginModel } from "./probability";
import { median, orientedLine, pointsToProbability, ROBUST_CONSENSUS_BOOKS } from "./shop";
import type { Market, Side } from "./types";

export interface RawQuote {
  book: string;
  side: Side;
  line: number | null;
  price: number | null;
  observedAt: number;
}

export interface FairQuote {
  book: string;
  line: number | null;
  /** This book's own probability of `side` at its own line, margin removed. */
  fair: number;
  observedAt: number;
}

const OPPOSITE: Partial<Record<Side, Side>> = { home: "away", away: "home", over: "under", under: "over" };

/** Each book's view of one side, from its latest price on both. */
export function fairQuotes(quotes: RawQuote[], market: Market, side: Side): FairQuote[] {
  const out: FairQuote[] = [];
  for (const mine of quotes) {
    if (mine.side !== side) continue;
    const other = quotes.find((q) => q.book === mine.book && q.side === OPPOSITE[side]);
    if (!other) continue;
    if (market !== "moneyline") {
      if (mine.line === null || other.line === null) continue;
      // Two sides of different numbers are not one market, so the margin cannot be removed.
      if (market === "spread" ? mine.line !== -other.line : mine.line !== other.line) continue;
    }
    const pair = deVig(mine.price, other.price);
    if (!pair) continue;
    out.push({
      book: mine.book,
      line: market === "moneyline" ? null : mine.line,
      fair: pair.a,
      observedAt: Math.min(mine.observedAt, other.observedAt),
    });
  }
  return out;
}

/** The middle book's probability of this side at this line, or null with too few books. */
export function fairAtLine(
  quotes: FairQuote[],
  pick: { book: string; market: Market; side: Side; line: number | null },
  model: MarginModel | null,
  minBooks = ROBUST_CONSENSUS_BOOKS,
): number | null {
  const views: number[] = [];
  for (const q of quotes) {
    // Leave-one-out: a book must not vouch for its own price.
    if (q.book === pick.book) continue;
    if (pick.market === "moneyline") {
      views.push(q.fair);
      continue;
    }
    if (pick.line === null || q.line === null || !model) continue;
    const better = orientedLine(pick.market, pick.side, pick.line) - orientedLine(pick.market, pick.side, q.line);
    // The size bands are fitted on spreads, so a total takes the league-wide figure.
    const perPoint = pointsToProbability(model, pick.market === "spread" ? q.line : null);
    views.push(Math.min(0.99, Math.max(0.01, q.fair + better * perPoint)));
  }
  return views.length < minBooks ? null : median(views);
}
