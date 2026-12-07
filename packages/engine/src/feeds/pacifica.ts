import {
  type MarketSymbol,
  type OrderbookLevel,
  type VenueBookSnapshot,
  VENUE_TAKER_FEE_BPS,
} from "../types.js";

const PACIFICA_API_BASE =
  process.env.PACIFICA_API_URL ?? "https://api.pacifica.fi/api/v1";

interface PacificaRawLevel {
  p: string;
  a: string;
  n?: number;
}

interface PacificaBookResponse {
  success?: boolean;
  data?: {
    s?: string;
    t?: number;
    li?: number;
    l?: [PacificaRawLevel[], PacificaRawLevel[]];
  };
}

const lastHealthy = new Map<MarketSymbol, VenueBookSnapshot>();

export async function fetchPacificaBook(
  symbol: MarketSymbol,
  depth = 20
): Promise<VenueBookSnapshot> {
  const start = Date.now();
  const feeMult = VENUE_TAKER_FEE_BPS.pacifica / 10_000;

  try {
    const res = await fetch(`${PACIFICA_API_BASE}/book?symbol=${symbol}`, {
      signal: AbortSignal.timeout(4000),
      headers: { accept: "application/json" },
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    const raw = (await res.json()) as PacificaBookResponse;
    const rawBids = raw.data?.l?.[0] ?? [];
    const rawAsks = raw.data?.l?.[1] ?? [];

    const bids: OrderbookLevel[] = rawBids
      .slice(0, depth)
      .map((lv) => {
        const price = Number(lv.p);
        const size = Number(lv.a);
        return {
          price,
          size,
          venue: "pacifica" as const,
          effectivePrice: price * (1 - feeMult),
          orders: lv.n,
        };
      })
      .filter((lv) => lv.price > 0 && lv.size > 0)
      .sort((a, b) => b.price - a.price);

    const asks: OrderbookLevel[] = rawAsks
      .slice(0, depth)
      .map((lv) => {
        const price = Number(lv.p);
        const size = Number(lv.a);
        return {
          price,
          size,
          venue: "pacifica" as const,
          effectivePrice: price * (1 + feeMult),
          orders: lv.n,
        };
      })
      .filter((lv) => lv.price > 0 && lv.size > 0)
      .sort((a, b) => a.price - b.price);

    const snap: VenueBookSnapshot = {
      venue: "pacifica",
      symbol,
      bids,
      asks,
      bestBid: bids[0]?.price ?? null,
      bestAsk: asks[0]?.price ?? null,
      slotOrSeq: raw.data?.li ?? raw.data?.t ?? null,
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
      venue: "pacifica",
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
