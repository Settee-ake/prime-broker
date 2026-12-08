import {
  ALL_VENUES,
  type MarketSymbol,
  type OrderbookLevel,
  type UnifiedBook,
  type VenueBookSnapshot,
  type VenueId,
  VENUE_TAKER_FEE_BPS,
} from "./types.js";

export function emptyVenueBook(
  venue: VenueId,
  symbol: MarketSymbol
): VenueBookSnapshot {
  return {
    venue,
    symbol,
    bids: [],
    asks: [],
    bestBid: null,
    bestAsk: null,
    midPrice: null,
    spreadBps: null,
    takerFeeBps: VENUE_TAKER_FEE_BPS[venue],
    updatedAt: Date.now(),
    latencyMs: 0,
    healthy: false,
  };
}

export function mergeUnifiedBook(
  symbol: MarketSymbol,
  phoenix: VenueBookSnapshot,
  pacifica: VenueBookSnapshot,
  backpack: VenueBookSnapshot = emptyVenueBook("backpack", symbol),
  imperial: VenueBookSnapshot = emptyVenueBook("imperial", symbol),
  maxLevels = 32,
  /** Snapshots for venues beyond the original four (Bullet, Velocity, Jupiter, GMTrade). */
  extraVenues: Partial<Record<VenueId, VenueBookSnapshot>> = {}
): UnifiedBook {
  const venues = Object.fromEntries(
    ALL_VENUES.map((v) => [v, extraVenues[v] ?? emptyVenueBook(v, symbol)])
  ) as Record<VenueId, VenueBookSnapshot>;
  Object.assign(venues, { phoenix, pacifica, backpack, imperial });

  // Sort consolidated bids by fee-adjusted effective price descending (best sell fill first)
  const bids: OrderbookLevel[] = ALL_VENUES.flatMap((v) => venues[v].bids)
    .sort((a, b) => b.effectivePrice - a.effectivePrice)
    .slice(0, maxLevels);

  // Sort consolidated asks by fee-adjusted effective price ascending (best buy fill first)
  const asks: OrderbookLevel[] = ALL_VENUES.flatMap((v) => venues[v].asks)
    .sort((a, b) => a.effectivePrice - b.effectivePrice)
    .slice(0, maxLevels);

  const bestBid = bids[0] ?? null;
  const bestAsk = asks[0] ?? null;

  const midPrice =
    bestBid && bestAsk
      ? (bestBid.price + bestAsk.price) / 2
      : bestBid?.price ?? bestAsk?.price ?? 0;

  const spreadUsd =
    bestBid && bestAsk ? Math.max(0, bestAsk.price - bestBid.price) : 0;
  const spreadBps = midPrice > 0 ? (spreadUsd / midPrice) * 10_000 : 0;

  // Cross-venue fee-adjusted arb edge: positive if selling at best effective bid beats buying at best effective ask
  const arbEdgeBps =
    bestBid && bestAsk && midPrice > 0
      ? ((bestBid.effectivePrice - bestAsk.effectivePrice) / midPrice) * 10_000
      : 0;

  return {
    symbol,
    bids,
    asks,
    bestBid,
    bestAsk,
    midPrice,
    spreadUsd,
    spreadBps,
    arbEdgeBps,
    venues,
    updatedAt: Date.now(),
  };
}
