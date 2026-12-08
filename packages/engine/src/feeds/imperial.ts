import type { MarketSymbol, PriceLevel, VenueBookSnapshot } from "../types.js";

const IMPERIAL_API_BASE =
  process.env.IMPERIAL_API_BASE ?? "https://api.imperial.trade";
export const IMPERIAL_TAKER_FEE_BPS = 1.0;

interface ImperialLevel {
  price: number;
  size: number;
}

interface ImperialOrderbookResponse {
  bids?: ImperialLevel[];
  asks?: ImperialLevel[];
}

const lastHealthy = new Map<MarketSymbol, VenueBookSnapshot>();

function parseLevels(
  raw: ImperialLevel[] | undefined,
  side: "bid" | "ask"
): PriceLevel[] {
  if (!Array.isArray(raw)) return [];
  const feeMult =
    side === "ask"
      ? 1 + IMPERIAL_TAKER_FEE_BPS / 10_000
      : 1 - IMPERIAL_TAKER_FEE_BPS / 10_000;

  return raw
    .map((lv) => {
      const price = Number(lv.price);
      const size = Number(lv.size);
      return {
        price,
        size,
        venue: "imperial" as const,
        effectivePrice: price * feeMult,
      };
    })
    .filter(
      (l) => Number.isFinite(l.price) && Number.isFinite(l.size) && l.price > 0 && l.size > 0
    );
}

export async function fetchImperialBook(
  symbol: MarketSymbol,
  depth = 20
): Promise<VenueBookSnapshot> {
  const start = Date.now();
  try {
    const res = await fetch(
      `${IMPERIAL_API_BASE}/api/v1/armada/orderbook?asset=${encodeURIComponent(symbol)}`,
      {
        headers: { accept: "application/json" },
        signal: AbortSignal.timeout(4500),
      }
    );
    if (!res.ok) {
      throw new Error(`Imperial HTTP ${res.status}`);
    }
    const json = (await res.json()) as ImperialOrderbookResponse;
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
      venue: "imperial",
      symbol,
      bids,
      asks,
      bestBid,
      bestAsk,
      midPrice,
      spreadBps,
      takerFeeBps: IMPERIAL_TAKER_FEE_BPS,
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
      venue: "imperial",
      symbol,
      bids: [],
      asks: [],
      bestBid: null,
      bestAsk: null,
      midPrice: null,
      spreadBps: null,
      takerFeeBps: IMPERIAL_TAKER_FEE_BPS,
      updatedAt: Date.now(),
      latencyMs: Date.now() - start,
      healthy: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
