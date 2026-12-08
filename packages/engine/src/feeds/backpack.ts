import type { MarketSymbol, PriceLevel, VenueBookSnapshot } from "../types.js";

const BACKPACK_API_BASE =
  process.env.BACKPACK_API_BASE ?? "https://api.backpack.exchange";
export const BACKPACK_TAKER_FEE_BPS = 5.0;

interface BackpackDepthResponse {
  asks?: [string, string][];
  bids?: [string, string][];
  timestamp?: number;
}

const lastHealthy = new Map<MarketSymbol, VenueBookSnapshot>();

function parseLevels(
  raw: [string, string][] | undefined,
  side: "bid" | "ask"
): PriceLevel[] {
  if (!Array.isArray(raw)) return [];
  const feeMult =
    side === "ask"
      ? 1 + BACKPACK_TAKER_FEE_BPS / 10_000
      : 1 - BACKPACK_TAKER_FEE_BPS / 10_000;

  return raw
    .map(([pxStr, szStr]) => {
      const price = Number(pxStr);
      const size = Number(szStr);
      return {
        price,
        size,
        venue: "backpack" as const,
        effectivePrice: price * feeMult,
      };
    })
    .filter(
      (l) => Number.isFinite(l.price) && Number.isFinite(l.size) && l.price > 0 && l.size > 0
    );
}

export async function fetchBackpackBook(
  symbol: MarketSymbol,
  depth = 20
): Promise<VenueBookSnapshot> {
  const start = Date.now();
  const market = `${symbol}_USDC_PERP`;
  try {
    const res = await fetch(
      `${BACKPACK_API_BASE}/api/v1/depth?symbol=${encodeURIComponent(market)}`,
      {
        headers: { accept: "application/json" },
        signal: AbortSignal.timeout(4500),
      }
    );
    if (!res.ok) {
      throw new Error(`Backpack HTTP ${res.status}`);
    }
    const json = (await res.json()) as BackpackDepthResponse;
    const bids = parseLevels(json.bids, "bid")
      .sort((a, b) => b.price - a.price)
      .slice(0, depth);
    const asks = parseLevels(json.asks, "ask")
      .sort((a, b) => a.price - b.price)
      .slice(0, depth);

    const bestBid = bids[0]?.price ?? null;
    const bestAsk = asks[0]?.price ?? null;
    const midPrice =
      bestBid !== null && bestAsk !== null ? (bestBid + bestAsk) / 2 : null;
    const spreadBps =
      bestBid !== null && bestAsk !== null && midPrice && midPrice > 0
        ? ((bestAsk - bestBid) / midPrice) * 10_000
        : null;

    const snap: VenueBookSnapshot = {
      venue: "backpack",
      symbol,
      bids,
      asks,
      bestBid,
      bestAsk,
      midPrice,
      spreadBps,
      takerFeeBps: BACKPACK_TAKER_FEE_BPS,
      updatedAt: Date.now(),
      latencyMs: Date.now() - start,
      healthy: bids.length > 0 && asks.length > 0,
    };
    if (snap.healthy) {
      lastHealthy.set(symbol, snap);
    }
    return snap;
  } catch (err) {
    const cached = lastHealthy.get(symbol);
    if (cached && Date.now() - cached.updatedAt < 60_000) {
      return { ...cached, latencyMs: Date.now() - start };
    }
    return {
      venue: "backpack",
      symbol,
      bids: [],
      asks: [],
      bestBid: null,
      bestAsk: null,
      midPrice: null,
      spreadBps: null,
      takerFeeBps: BACKPACK_TAKER_FEE_BPS,
      updatedAt: Date.now(),
      latencyMs: Date.now() - start,
      healthy: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
