import {
  type MarketSymbol,
  type OrderbookLevel,
  type VenueBookSnapshot,
  VENUE_TAKER_FEE_BPS,
} from "../types.js";

const PHOENIX_API_BASE =
  process.env.PHOENIX_API_URL ?? "https://perp-api.phoenix.trade";

interface PhoenixRawOrderbook {
  slot?: number;
  symbol?: string;
  bids?: [number, number][];
  asks?: [number, number][];
}

const lastHealthy = new Map<MarketSymbol, VenueBookSnapshot>();

export async function fetchPhoenixBook(
  symbol: MarketSymbol,
  depth = 20
): Promise<VenueBookSnapshot> {
  const start = Date.now();
  const feeMult = VENUE_TAKER_FEE_BPS.phoenix / 10_000;

  try {
    const res = await fetch(
      `${PHOENIX_API_BASE}/v1/view/orderbook/${symbol}`,
      {
        signal: AbortSignal.timeout(4000),
        headers: { accept: "application/json" },
      }
    );
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    const raw = (await res.json()) as PhoenixRawOrderbook;
    const bids: OrderbookLevel[] = (raw.bids ?? [])
      .slice(0, depth)
      .filter(([p, s]) => p > 0 && s > 0)
      .map(([price, size]) => ({
        price,
        size,
        venue: "phoenix" as const,
        effectivePrice: price * (1 - feeMult),
      }))
      .sort((a, b) => b.price - a.price);

    const asks: OrderbookLevel[] = (raw.asks ?? [])
      .slice(0, depth)
      .filter(([p, s]) => p > 0 && s > 0)
      .map(([price, size]) => ({
        price,
        size,
        venue: "phoenix" as const,
        effectivePrice: price * (1 + feeMult),
      }))
      .sort((a, b) => a.price - b.price);

    const snap: VenueBookSnapshot = {
      venue: "phoenix",
      symbol,
      bids,
      asks,
      bestBid: bids[0]?.price ?? null,
      bestAsk: asks[0]?.price ?? null,
      slotOrSeq: raw.slot ?? null,
      latencyMs: Date.now() - start,
      updatedAt: Date.now(),
      healthy: bids.length > 0 && asks.length > 0,
    };
    if (snap.healthy) lastHealthy.set(symbol, snap);
    return snap;
  } catch (err) {
    const cached = lastHealthy.get(symbol);
    if (cached && Date.now() - cached.updatedAt < 60_000) {
      return { ...cached, latencyMs: Date.now() - start };
    }
    return {
      venue: "phoenix",
      symbol,
      bids: [],
      asks: [],
      bestBid: null,
      bestAsk: null,
      slotOrSeq: null,
      latencyMs: Date.now() - start,
      updatedAt: Date.now(),
      healthy: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
