import {
  VENUE_TAKER_FEE_BPS,
  type MarketSymbol,
  type PriceLevel,
  type VenueBookSnapshot,
  type VenueId,
} from "../types.js";

/** Applies the venue taker fee (plus any extra bps) to a raw level price. */
export function feeAdjusted(
  price: number,
  side: "bid" | "ask",
  feeBps: number
): number {
  return side === "ask" ? price * (1 + feeBps / 10_000) : price * (1 - feeBps / 10_000);
}

export function toLevels(
  venue: VenueId,
  raw: Array<[number, number]>,
  side: "bid" | "ask",
  depth: number
): PriceLevel[] {
  const feeBps = VENUE_TAKER_FEE_BPS[venue];
  return raw
    .filter(([p, s]) => Number.isFinite(p) && Number.isFinite(s) && p > 0 && s > 0)
    .sort((a, b) => (side === "bid" ? b[0] - a[0] : a[0] - b[0]))
    .slice(0, depth)
    .map(([price, size]) => ({
      price,
      size,
      venue,
      effectivePrice: feeAdjusted(price, side, feeBps),
    }));
}

export function buildSnapshot(
  venue: VenueId,
  symbol: MarketSymbol,
  bids: PriceLevel[],
  asks: PriceLevel[],
  startedAt: number
): VenueBookSnapshot {
  const bestBid = bids[0]?.price ?? null;
  const bestAsk = asks[0]?.price ?? null;
  const midPrice = bestBid !== null && bestAsk !== null ? (bestBid + bestAsk) / 2 : null;
  const spreadBps =
    bestBid !== null && bestAsk !== null && midPrice && midPrice > 0
      ? ((bestAsk - bestBid) / midPrice) * 10_000
      : null;
  return {
    venue,
    symbol,
    bids,
    asks,
    bestBid,
    bestAsk,
    midPrice,
    spreadBps,
    takerFeeBps: VENUE_TAKER_FEE_BPS[venue],
    updatedAt: Date.now(),
    latencyMs: Date.now() - startedAt,
    healthy: bids.length > 0 && asks.length > 0,
  };
}

export function unhealthySnapshot(
  venue: VenueId,
  symbol: MarketSymbol,
  startedAt: number,
  error: string
): VenueBookSnapshot {
  return {
    ...buildSnapshot(venue, symbol, [], [], startedAt),
    healthy: false,
    error,
  };
}

/**
 * Wraps a venue fetcher with the same 60s last-healthy fallback the original
 * venue feeds use, so a single failed poll doesn't blank the venue.
 */
export function withLastHealthyCache(
  venue: VenueId,
  fetcher: (symbol: MarketSymbol, depth: number) => Promise<VenueBookSnapshot>
) {
  const lastHealthy = new Map<MarketSymbol, VenueBookSnapshot>();
  return async (symbol: MarketSymbol, depth = 20): Promise<VenueBookSnapshot> => {
    const start = Date.now();
    try {
      const snap = await fetcher(symbol, depth);
      if (snap.healthy) lastHealthy.set(symbol, snap);
      return snap;
    } catch (err) {
      const cached = lastHealthy.get(symbol);
      if (cached && Date.now() - cached.updatedAt < 60_000) {
        return { ...cached, latencyMs: Date.now() - start };
      }
      return unhealthySnapshot(
        venue,
        symbol,
        start,
        err instanceof Error ? err.message : String(err)
      );
    }
  };
}

/**
 * Oracle-pool venues (Jupiter Perps, GMTrade) have no resting book: every fill
 * is at the oracle price plus open fee plus a size-dependent price-impact fee.
 * To let the Smart Order Router compare them against CLOBs we model that as a
 * ladder of notional buckets at the oracle price, where each bucket's effective
 * price includes the taker fee and the impact fee at that bucket's midpoint.
 * Impact is modelled linearly from 0 to `maxImpactBps` across `liquidityUsd`.
 */
export function oraclePoolLadder(params: {
  venue: VenueId;
  bidPrice: number;
  askPrice: number;
  liquidityUsd: number;
  maxImpactBps: number;
  depth: number;
}): { bids: PriceLevel[]; asks: PriceLevel[] } {
  const { venue, bidPrice, askPrice, liquidityUsd, maxImpactBps, depth } = params;
  const feeBps = VENUE_TAKER_FEE_BPS[venue];
  const buckets = [25_000, 50_000, 100_000, 250_000, 500_000, 1_000_000, 2_000_000, 4_000_000];
  const bids: PriceLevel[] = [];
  const asks: PriceLevel[] = [];
  let cum = 0;
  for (const bucket of buckets.slice(0, depth)) {
    const notional = Math.min(bucket, liquidityUsd - cum);
    if (notional <= 0) break;
    const impactBps = liquidityUsd > 0 ? ((cum + notional / 2) / liquidityUsd) * maxImpactBps : 0;
    cum += notional;
    bids.push({
      price: bidPrice,
      size: notional / bidPrice,
      venue,
      effectivePrice: feeAdjusted(bidPrice, "bid", feeBps + impactBps),
    });
    asks.push({
      price: askPrice,
      size: notional / askPrice,
      venue,
      effectivePrice: feeAdjusted(askPrice, "ask", feeBps + impactBps),
    });
  }
  return { bids, asks };
}
