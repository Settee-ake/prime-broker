import {
  ALL_VENUES,
  type OrderbookLevel,
  type RouteLeg,
  type RoutePlan,
  type SavingsReceipt,
  type Side,
  type UnifiedBook,
  type VenueComparison,
  type VenueId,
  VENUE_META,
  VENUE_TAKER_FEE_BPS,
} from "./types.js";

function walkSingleVenue(
  venue: VenueId,
  levels: OrderbookLevel[],
  size: number,
  side: Side,
  midPrice: number
): VenueComparison {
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
 * all integrated Solana perp venues (Phoenix, Pacifica, Backpack, Imperial,
 * Bullet, Velocity, Jupiter Perps, GMTrade)
 * to minimize all-in execution cost (price + taker fee + impact).
 */
export function computeSmartRoute(
  book: UnifiedBook,
  side: Side,
  requestedSize: number,
  allowedVenues: VenueId[] = ALL_VENUES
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
  > = Object.fromEntries(
    ALL_VENUES.map((v) => [v, { size: 0, rawNotional: 0, effNotional: 0 }])
  ) as Record<VenueId, { size: number; rawNotional: number; effNotional: number }>;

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
  for (const venue of ALL_VENUES) {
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
      executionPath: VENUE_META[venue].executionPath,
    });
  }

  const totalNotionalUsd = legs.reduce((s, l) => s + l.notionalUsd, 0);
  const totalEffNotional = ALL_VENUES.reduce(
    (s, v) => s + accum[v].effNotional,
    0
  );
  const totalFeeUsd = legs.reduce((s, l) => s + l.feeUsd, 0);
  const avgRawPrice = filledSize > 0 ? totalNotionalUsd / filledSize : 0;
  const avgEffectivePrice = filledSize > 0 ? totalEffNotional / filledSize : 0;

  const slippageBps =
    book.midPrice > 0 && filledSize > 0
      ? side === "buy"
        ? ((avgEffectivePrice - book.midPrice) / book.midPrice) * 10_000
        : ((book.midPrice - avgEffectivePrice) / book.midPrice) * 10_000
      : 0;

  const singleVenue = Object.fromEntries(
    ALL_VENUES.map((v) => [
      v,
      walkSingleVenue(
        v,
        side === "buy" ? book.venues[v]?.asks ?? [] : book.venues[v]?.bids ?? [],
        requestedSize,
        side,
        book.midPrice
      ),
    ])
  ) as Record<VenueId, VenueComparison>;

  const fillableSingles = allowedVenues
    .map((v) => singleVenue[v])
    .filter((s) => s.fillable && s.avgEffectivePrice !== null);

  let savingsVsBestSingleBps = 0;
  let savingsVsBestSingleUsd = 0;
  let bestSingleVenue: VenueId | null = null;
  let bestSingleEffectivePrice: number | null = null;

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
    bestSingleEffectivePrice = bestSingleEff;
    bestSingleVenue = fillableSingles.find((s) => s.avgEffectivePrice === bestSingleEff)?.venue ?? null;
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
    singleVenue,
    savingsVsBestSingleBps,
    savingsVsBestSingleUsd,
    bestSingleVenue,
    bestSingleEffectivePrice,
  };
}

/** Summarizes what smart routing saved versus the best single venue for a filled route. */
export function savingsReceipt(route: RoutePlan): SavingsReceipt {
  return {
    routedEffectivePrice: route.avgEffectivePrice,
    bestSingleVenue: route.bestSingleVenue,
    bestSingleEffectivePrice: route.bestSingleEffectivePrice,
    noSingleVenueCouldFill: route.bestSingleVenue === null && route.filledSize > 0,
    savedBps: route.savingsVsBestSingleBps,
    savedUsd: route.savingsVsBestSingleUsd,
    venuesUsed: new Set(route.legs.map((l) => l.venue)).size,
  };
}
