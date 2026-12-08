import type { MarketSymbol } from "../types.js";
import { buildSnapshot, oraclePoolLadder, withLastHealthyCache } from "./snapshot.js";

/**
 * GMTrade (gmtrade.xyz): the GMX V2 deployment on Solana. Oracle-priced
 * (min/max price per token), pool-backed, keeper-executed orders.
 * There is no documented REST API (only the Rust `gmsol-sdk`); prices come from
 * the keyless backend the gmtrade.xyz web app reads.
 */
export const GMTRADE_API_BASE =
  process.env.GMTRADE_API_BASE ?? "https://gmtrade-web-backend.gmtrade.xyz";

/** Modelled depth per side and max price impact; GMX-style impact is pool-specific. */
const GMTRADE_MODEL_LIQUIDITY_USD = Number(process.env.GMTRADE_MODEL_LIQUIDITY_USD ?? 2_000_000);
const GMTRADE_MODEL_MAX_IMPACT_BPS = Number(process.env.GMTRADE_MODEL_MAX_IMPACT_BPS ?? 50);

interface GmTicker {
  tokenAddress: string;
  tokenSymbol: string;
  minPrice: string;
  maxPrice: string;
  updatedAt: number;
}

const TICKER_TTL_MS = 2_000;
let tickerCache: { ts: number; data: GmTicker[] } | null = null;
let tickerInflight: Promise<GmTicker[]> | null = null;
/** Ticker prices are fixed-point with a per-token exponent; learned once from candles. */
const priceScale = new Map<MarketSymbol, { tokenAddress: string; divisor: number }>();

async function getJson<T>(url: string): Promise<T> {
  const res = await fetch(url, {
    headers: { accept: "application/json" },
    signal: AbortSignal.timeout(4500),
  });
  if (!res.ok) throw new Error(`GMTrade HTTP ${res.status}`);
  return (await res.json()) as T;
}

async function getTickers(): Promise<GmTicker[]> {
  if (tickerCache && Date.now() - tickerCache.ts < TICKER_TTL_MS) return tickerCache.data;
  if (!tickerInflight) {
    tickerInflight = getJson<GmTicker[]>(`${GMTRADE_API_BASE}/cache/prices/tickers`)
      .then((data) => {
        tickerCache = { ts: Date.now(), data };
        return data;
      })
      .finally(() => {
        tickerInflight = null;
      });
  }
  return tickerInflight;
}

/** Wrapped-token aliases GMTrade uses as index tokens. */
const SYMBOL_ALIASES: Partial<Record<MarketSymbol, string[]>> = {
  SOL: ["SOL", "WSOL"],
  BTC: ["BTC", "WBTC"],
  ETH: ["ETH", "WETH"],
};

async function resolveScale(symbol: MarketSymbol, tickers: GmTicker[]) {
  const known = priceScale.get(symbol);
  if (known) return known;
  const names = SYMBOL_ALIASES[symbol] ?? [symbol];
  const rows = tickers.filter((t) => names.includes(t.tokenSymbol));
  if (rows.length === 0) throw new Error(`GMTrade does not list ${symbol}`);
  const candles = await getJson<{ candles?: number[][] }>(
    `${GMTRADE_API_BASE}/v2/cache/prices/candles?tokenSymbol=${encodeURIComponent(symbol)}&period=5m&limit=1`
  );
  const close = candles.candles?.[0]?.[4];
  if (!close || close <= 0) throw new Error(`GMTrade: no reference candle for ${symbol}`);
  // Pick the ticker row and power-of-ten divisor that best match the candle close.
  let best: { tokenAddress: string; divisor: number; err: number } | null = null;
  for (const row of rows) {
    const raw = Number(row.minPrice);
    if (!(raw > 0)) continue;
    const exp = Math.round(Math.log10(raw / close));
    const divisor = 10 ** exp;
    const err = Math.abs(raw / divisor / close - 1);
    if (!best || err < best.err) best = { tokenAddress: row.tokenAddress, divisor, err };
  }
  if (!best || best.err > 0.05) throw new Error(`GMTrade: could not calibrate ${symbol} price scale`);
  const scale = { tokenAddress: best.tokenAddress, divisor: best.divisor };
  priceScale.set(symbol, scale);
  return scale;
}

export const fetchGmtradeBook = withLastHealthyCache("gmtrade", async (symbol, depth) => {
  const start = Date.now();
  const tickers = await getTickers();
  const scale = await resolveScale(symbol, tickers);
  const row = tickers.find((t) => t.tokenAddress === scale.tokenAddress);
  if (!row) throw new Error(`GMTrade: ${symbol} ticker missing`);
  const bid = Number(row.minPrice) / scale.divisor;
  const ask = Number(row.maxPrice) / scale.divisor;
  if (!(bid > 0) || !(ask > 0)) throw new Error(`GMTrade: bad price for ${symbol}`);
  const { bids, asks } = oraclePoolLadder({
    venue: "gmtrade",
    bidPrice: bid,
    askPrice: ask,
    liquidityUsd: GMTRADE_MODEL_LIQUIDITY_USD,
    maxImpactBps: GMTRADE_MODEL_MAX_IMPACT_BPS,
    depth,
  });
  return buildSnapshot("gmtrade", symbol, bids, asks, start);
});
