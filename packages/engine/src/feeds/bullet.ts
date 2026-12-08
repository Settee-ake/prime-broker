import type { MarketSymbol } from "../types.js";
import { buildSnapshot, toLevels, withLastHealthyCache } from "./snapshot.js";

/**
 * Bullet (bullet.xyz): Solana network-extension CLOB with a Binance-FAPI
 * compatible REST API. Market data is public and keyless.
 * Docs: https://tradingapi.bullet.xyz/docs/  (50 req/s per IP, 150 burst)
 */
export const BULLET_API_BASE =
  process.env.BULLET_API_BASE ?? "https://tradingapi.bullet.xyz";

interface BulletDepthResponse {
  bids?: [string, string][];
  asks?: [string, string][];
}

export function bulletSymbol(symbol: MarketSymbol): string {
  return `${symbol}-USD`;
}

export const fetchBulletBook = withLastHealthyCache("bullet", async (symbol, depth) => {
  const start = Date.now();
  const res = await fetch(
    `${BULLET_API_BASE}/fapi/v1/depth?symbol=${encodeURIComponent(bulletSymbol(symbol))}&limit=${depth}`,
    { headers: { accept: "application/json" }, signal: AbortSignal.timeout(4500) }
  );
  if (!res.ok) throw new Error(`Bullet HTTP ${res.status}`);
  const json = (await res.json()) as BulletDepthResponse;
  const parse = (rows?: [string, string][]) =>
    (rows ?? []).map(([p, s]) => [Number(p), Number(s)] as [number, number]);
  return buildSnapshot(
    "bullet",
    symbol,
    toLevels("bullet", parse(json.bids), "bid", depth),
    toLevels("bullet", parse(json.asks), "ask", depth),
    start
  );
});

export interface BulletPremiumIndexRow {
  symbol: string;
  markPrice: string;
  indexPrice: string;
  lastFundingRate: string;
  estimatedFundingRate?: string;
  nextFundingTime: number;
}

/** All markets' mark price and funding in one call (funding settles hourly). */
export async function fetchBulletPremiumIndex(): Promise<BulletPremiumIndexRow[]> {
  const res = await fetch(`${BULLET_API_BASE}/fapi/v1/premiumIndex`, {
    headers: { accept: "application/json" },
    signal: AbortSignal.timeout(4500),
  });
  if (!res.ok) throw new Error(`Bullet HTTP ${res.status}`);
  const json = (await res.json()) as BulletPremiumIndexRow[] | BulletPremiumIndexRow;
  return Array.isArray(json) ? json : [json];
}
