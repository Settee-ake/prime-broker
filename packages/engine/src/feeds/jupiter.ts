import type { MarketSymbol } from "../types.js";
import { buildSnapshot, oraclePoolLadder, withLastHealthyCache } from "./snapshot.js";

/**
 * Jupiter Perps: oracle-priced perps against the JLP pool, filled by Jupiter's
 * keepers from on-chain PositionRequest accounts. Jupiter's official Perps API
 * is still marked work-in-progress, so market data comes from the keyless
 * `perps-api.jup.ag` endpoints that jup.ag/perps itself calls.
 * Program docs: https://developers.jup.ag/docs/perps
 */
export const JUPITER_PERPS_API_BASE =
  process.env.JUPITER_PERPS_API_BASE ?? "https://perps-api.jup.ag";

/** Jupiter Perps lists SOL, ETH and BTC only; keyed by the custody token mint. */
export const JUPITER_PERPS_MINTS: Partial<Record<MarketSymbol, string>> = {
  SOL: "So11111111111111111111111111111111111111112",
  ETH: "7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs",
  BTC: "3NZ9JMVBmGAqocybic2c7LQCJScmgsAZ6vQqTDzcqmJh",
};

interface JupiterMarketStats {
  price: string;
  volume?: string;
}

interface JupiterPoolInfo {
  longAvailableLiquidity: string;
  shortAvailableLiquidity: string;
  openFeePercent: string;
  maxPriceImpactFeePercent: string;
  longBorrowRatePercent?: string;
  shortBorrowRatePercent?: string;
}

const POOL_INFO_TTL_MS = 30_000;
const poolInfoCache = new Map<string, { ts: number; data: JupiterPoolInfo }>();

async function getJson<T>(url: string): Promise<T> {
  const res = await fetch(url, {
    headers: { accept: "application/json" },
    signal: AbortSignal.timeout(4500),
  });
  if (!res.ok) throw new Error(`Jupiter Perps HTTP ${res.status}`);
  return (await res.json()) as T;
}

async function getPoolInfo(mint: string): Promise<JupiterPoolInfo> {
  const hit = poolInfoCache.get(mint);
  if (hit && Date.now() - hit.ts < POOL_INFO_TTL_MS) return hit.data;
  const data = await getJson<JupiterPoolInfo>(
    `${JUPITER_PERPS_API_BASE}/v1/pool-info?mint=${mint}`
  );
  poolInfoCache.set(mint, { ts: Date.now(), data });
  return data;
}

export const fetchJupiterBook = withLastHealthyCache("jupiter", async (symbol, depth) => {
  const start = Date.now();
  const mint = JUPITER_PERPS_MINTS[symbol];
  if (!mint) throw new Error(`Jupiter Perps does not list ${symbol}`);
  const [stats, pool] = await Promise.all([
    getJson<JupiterMarketStats>(`${JUPITER_PERPS_API_BASE}/v1/market-stats?mint=${mint}`),
    getPoolInfo(mint),
  ]);
  const price = Number(stats.price);
  if (!Number.isFinite(price) || price <= 0) throw new Error("Jupiter Perps: no oracle price");

  // Buys open longs (bounded by long liquidity); sells open shorts.
  const longLiq = Number(pool.longAvailableLiquidity) || 0;
  const shortLiq = Number(pool.shortAvailableLiquidity) || 0;
  const maxImpactBps = (Number(pool.maxPriceImpactFeePercent) || 0) * 100;
  const askSide = oraclePoolLadder({
    venue: "jupiter",
    bidPrice: price,
    askPrice: price,
    liquidityUsd: longLiq,
    maxImpactBps,
    depth,
  });
  const bidSide = oraclePoolLadder({
    venue: "jupiter",
    bidPrice: price,
    askPrice: price,
    liquidityUsd: shortLiq,
    maxImpactBps,
    depth,
  });
  return buildSnapshot("jupiter", symbol, bidSide.bids, askSide.asks, start);
});
