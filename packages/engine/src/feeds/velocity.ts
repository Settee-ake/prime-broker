import { venueListsMarket } from "./listings.js";
import { buildSnapshot, toLevels, withLastHealthyCache } from "./snapshot.js";

/**
 * Velocity (velocity.exchange): Drift-fork perps on Solana. Orders live on
 * chain; the public DLOB server publishes the merged L2 (resting orders + vAMM).
 * Prices are 1e6-scaled, sizes are 1e9-scaled (base precision).
 * Docs: https://docs.velocity.exchange/developers
 */
export const VELOCITY_DLOB_BASE =
  process.env.VELOCITY_DLOB_BASE ?? "https://dlob.velocity.exchange";
export const VELOCITY_DATA_BASE =
  process.env.VELOCITY_DATA_BASE ?? "https://data.velocity.exchange";

const PRICE_PRECISION = 1e6;
const BASE_PRECISION = 1e9;

interface VelocityL2Level {
  price: string;
  size: string;
}

interface VelocityL2Response {
  bids?: VelocityL2Level[];
  asks?: VelocityL2Level[];
}

export const fetchVelocityBook = withLastHealthyCache("velocity", async (symbol, depth) => {
  const start = Date.now();
  if (!venueListsMarket("velocity", symbol)) {
    throw new Error(`Velocity does not list ${symbol}-PERP`);
  }
  const res = await fetch(
    `${VELOCITY_DLOB_BASE}/l2?marketName=${encodeURIComponent(`${symbol}-PERP`)}&depth=${depth}`,
    { headers: { accept: "application/json" }, signal: AbortSignal.timeout(4500) }
  );
  if (!res.ok) throw new Error(`Velocity HTTP ${res.status}`);
  const json = (await res.json()) as VelocityL2Response;
  const parse = (rows?: VelocityL2Level[]) =>
    (rows ?? []).map(
      (l) => [Number(l.price) / PRICE_PRECISION, Number(l.size) / BASE_PRECISION] as [number, number]
    );
  return buildSnapshot(
    "velocity",
    symbol,
    toLevels("velocity", parse(json.bids), "bid", depth),
    toLevels("velocity", parse(json.asks), "ask", depth),
    start
  );
});

export interface VelocityMarketStat {
  symbol: string;
  marketType: "perp" | "spot";
  baseAsset?: string;
  markPrice?: string;
  oraclePrice?: string;
  /** Hourly funding as a percent, e.g. "0.0039" = 0.0039%/h */
  fundingRate?: { long: string; short: string };
  quoteVolume?: string;
}

export async function fetchVelocityMarketStats(): Promise<VelocityMarketStat[]> {
  const res = await fetch(`${VELOCITY_DATA_BASE}/stats/markets`, {
    headers: { accept: "application/json" },
    signal: AbortSignal.timeout(4500),
  });
  if (!res.ok) throw new Error(`Velocity data HTTP ${res.status}`);
  const json = (await res.json()) as { markets?: VelocityMarketStat[] };
  return (json.markets ?? []).filter((m) => m.marketType === "perp");
}
