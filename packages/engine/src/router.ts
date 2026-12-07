import {
  type OrderbookLevel,
  type RouteLeg,
  type RoutePlan,
  type Side,
  type UnifiedBook,
  type VenueComparison,
  type VenueId,
  VENUE_TAKER_FEE_BPS,
} from "./types.js";

function walkSingleVenue(
  levels: OrderbookLevel[],
  size: number,
  side: Side,
  midPrice: number
): VenueComparison {
  const venue = levels[0]?.venue ?? "phoenix";
  if (size <= 0 || levels.length === 0) {
    return { venue, fillable: false, avgEffectivePrice: null, slippageBps: null };
  }

  let remaining = size;
  let totalEffNotional = 0;
  for (const lv of levels) {
    const take = Math.min(remaining, lv.size);
    totalEffNotional += take * lv.effectivePrice;
    remaining -= take;
    if (remaining <= 1e-9) break;
  }

  if (remaining > 1e-6) {
    return { venue, fillable: false, avgEffectivePrice: null, slippageBps: null };
  }

  const avgEffectivePrice = totalEffNotional / size;
  const slippageBps =
    midPrice > 0
      ? side === "buy"
        ? ((avgEffectivePrice - midPrice) / midPrice) * 10_000
        : ((midPrice - avgEffectivePrice) / midPrice) * 10_000
      : 0;

  return {
    venue,
    fillable: true,
    avgEffectivePrice,
    slippageBps,
  };
}

/**
 * Smart Order Router: walks the consolidated fee-adjusted L2 orderbook across
 * Phoenix Perps and Pacifica to minimize all-in execution cost (price + taker fee + impact).
 */
export function computeSmartRoute(
  book: UnifiedBook,
  side: Side,
  requestedSize: number,
  allowedVenues: VenueId[] = ["phoenix", "pacifica"]
): RoutePlan {
  const rawLevels = allowedVenues.flatMap((v) =>
    side === "buy" ? book.venues[v]?.asks ?? [] : book.venues[v]?.bids ?? []
  );
  const levels =
    rawLevels.length > 0
      ? [...rawLevels].sort((a, b) =>
          side === "buy"
            ? a.effectivePrice - b.effectivePrice
            : b.effectivePrice - a.effectivePrice
        )
      : (side === "buy" ? book.asks : book.bids).filter((lv) =>
          allowedVenues.includes(lv.venue)
        );

  const accum: Record<
    VenueId,
    { size: number; rawNotional: number; effNotional: number }
  > = {
    phoenix: { size: 0, rawNotional: 0, effNotional: 0 },
    pacifica: { size: 0, rawNotional: 0, effNotional: 0 },
  };

  let remaining = Math.max(0, requestedSize);
  for (const lv of levels) {
    if (remaining <= 1e-9) break;
    const take = Math.min(remaining, lv.size);
    accum[lv.venue].size += take;
    accum[lv.venue].rawNotional += take * lv.price;
    accum[lv.venue].effNotional += take * lv.effectivePrice;
    remaining -= take;
  }

  const filledSize = requestedSize - remaining;
  const legs: RouteLeg[] = [];
  for (const venue of ["phoenix", "pacifica"] as VenueId[]) {
    const a = accum[venue];
    if (a.size <= 1e-9) continue;
    const avgRawPrice = a.rawNotional / a.size;
    const avgEffectivePrice = a.effNotional / a.size;
    const feeBps = VENUE_TAKER_FEE_BPS[venue];
    const feeUsd = (a.rawNotional * feeBps) / 10_000;
    legs.push({
      venue,
      side,
      size: a.size,
      notionalUsd: a.rawNotional,
      avgRawPrice,
      avgEffectivePrice,
      feeBps,
      feeUsd,
      sharePct: filledSize > 0 ? (a.size / filledSize) * 100 : 0,
      executionPath:
        venue === "phoenix"
          ? "solana-pinocchio-cpi"
          : "pacifica-agent-key-omnibus",
    });
  }

  const totalNotionalUsd = legs.reduce((s, l) => s + l.notionalUsd, 0);
  const totalEffNotional =
    accum.phoenix.effNotional + accum.pacifica.effNotional;
  const totalFeeUsd = legs.reduce((s, l) => s + l.feeUsd, 0);
  const avgRawPrice = filledSize > 0 ? totalNotionalUsd / filledSize : 0;
  const avgEffectivePrice = filledSize > 0 ? totalEffNotional / filledSize : 0;

  const slippageBps =
    book.midPrice > 0 && filledSize > 0
      ? side === "buy"
        ? ((avgEffectivePrice - book.midPrice) / book.midPrice) * 10_000
        : ((book.midPrice - avgEffectivePrice) / book.midPrice) * 10_000
      : 0;

  const phoenixSingle = walkSingleVenue(
    side === "buy" ? book.venues.phoenix.asks : book.venues.phoenix.bids,
    requestedSize,
    side,
    book.midPrice
  );
  phoenixSingle.venue = "phoenix";

  const pacificaSingle = walkSingleVenue(
    side === "buy" ? book.venues.pacifica.asks : book.venues.pacifica.bids,
    requestedSize,
    side,
    book.midPrice
  );
  pacificaSingle.venue = "pacifica";

  const fillableSingles = [phoenixSingle, pacificaSingle].filter(
    (s) => s.fillable && s.avgEffectivePrice !== null
  );
  let savingsVsBestSingleBps = 0;
  let savingsVsBestSingleUsd = 0;

  if (fillableSingles.length > 0 && filledSize > 0 && book.midPrice > 0) {
    const bestSingleEff =
      side === "buy"
        ? Math.min(...fillableSingles.map((s) => s.avgEffectivePrice!))
        : Math.max(...fillableSingles.map((s) => s.avgEffectivePrice!));

    const priceImprovement =
      side === "buy"
        ? Math.max(0, bestSingleEff - avgEffectivePrice)
        : Math.max(0, avgEffectivePrice - bestSingleEff);

    savingsVsBestSingleBps = (priceImprovement / book.midPrice) * 10_000;
    savingsVsBestSingleUsd = priceImprovement * filledSize;
  }

  return {
    symbol: book.symbol,
    side,
    requestedSize,
    filledSize,
    legs,
    avgRawPrice,
    avgEffectivePrice,
    totalNotionalUsd,
    totalFeeUsd,
    midPrice: book.midPrice,
    slippageBps,
    singleVenue: {
      phoenix: phoenixSingle,
      pacifica: pacificaSingle,
    },
    savingsVsBestSingleBps,
    savingsVsBestSingleUsd,
  };
}
