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

  // Venues are independent books, so the consolidated top of book can be crossed (one venue's bid
  // above another's ask). Use the average of each healthy venue's own mid as the reference mid.
  const venueMids = ALL_VENUES.map((v) => venues[v])
    .filter((vb) => vb.healthy && vb.bestBid != null && vb.bestAsk != null)
    .map((vb) => ((vb.bestBid as number) + (vb.bestAsk as number)) / 2);
  const bestBidRaw = Math.max(...ALL_VENUES.flatMap((v) => venues[v].bids.map((l) => l.price)), -Infinity);
  const bestAskRaw = Math.min(...ALL_VENUES.flatMap((v) => venues[v].asks.map((l) => l.price)), Infinity);
  const midPrice =
    venueMids.length > 0
      ? venueMids.reduce((s, m) => s + m, 0) / venueMids.length
      : bestBid && bestAsk
        ? (bestBid.price + bestAsk.price) / 2
        : bestBid?.price ?? bestAsk?.price ?? 0;

  // Signed: negative means the consolidated book is crossed across venues (a raw arb).
  const spreadUsd =
    Number.isFinite(bestBidRaw) && Number.isFinite(bestAskRaw) ? bestAskRaw - bestBidRaw : 0;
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
