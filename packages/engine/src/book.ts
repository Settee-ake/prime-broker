import type {
  MarketSymbol,
  OrderbookLevel,
  UnifiedBook,
  VenueBookSnapshot,
} from "./types.js";

export function mergeUnifiedBook(
  symbol: MarketSymbol,
  phoenix: VenueBookSnapshot,
  pacifica: VenueBookSnapshot,
  maxLevels = 24
): UnifiedBook {
  // Sort consolidated bids by fee-adjusted effective price descending (best sell fill first)
  const bids: OrderbookLevel[] = [...phoenix.bids, ...pacifica.bids]
    .sort((a, b) => b.effectivePrice - a.effectivePrice)
    .slice(0, maxLevels);

  // Sort consolidated asks by fee-adjusted effective price ascending (best buy fill first)
  const asks: OrderbookLevel[] = [...phoenix.asks, ...pacifica.asks]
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
    venues: { phoenix, pacifica },
    updatedAt: Date.now(),
  };
}
