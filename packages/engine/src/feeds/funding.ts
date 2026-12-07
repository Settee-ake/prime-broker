import type { VenueId } from "../types.js";

const PHOENIX_API_BASE =
  process.env.PHOENIX_API_BASE ?? "https://perp-api.phoenix.trade";
const PACIFICA_API_BASE =
  process.env.PACIFICA_API_BASE ?? "https://api.pacifica.fi/api/v1";

export const FUNDING_SCAN_SYMBOLS = [
  "SOL",
  "BTC",
  "ETH",
  "SUI",
  "HYPE",
  "AAVE",
  "DOGE",
  "XRP",
] as const;

export interface FundingArbOpportunity {
  symbol: string;
  phoenixMark: number;
  pacificaMark: number;
  markSpreadBps: number;
  phoenixHourlyPct: number;
  phoenixAprPct: number;
  pacificaHourlyPct: number;
  pacificaAprPct: number;
  spreadAprPct: number;
  longVenue: VenueId;
  shortVenue: VenueId;
  /** Annualized ROE on capital with isolated 10% IM per leg (20% total collateral). */
  isolatedRoeAprPct: number;
  /** Annualized ROE on capital with Prime Vault 1.5% cross-venue hedge basis buffer. */
  unifiedPrimeRoeAprPct: number;
  capitalEfficiencyMultiplier: number;
  pacificaVolume24hUsd: number;
  phoenixOpenInterestBase: number;
  timestampMs: number;
}

interface PacificaPriceRow {
  symbol: string;
  funding: string;
  next_funding?: string;
  mark: string;
  mid?: string;
  open_interest?: string;
  volume_24h?: string;
  timestamp?: number;
}

interface PhoenixMarketResponse {
  market?: {
    symbol?: string;
    markPrice?: { price: number };
    spotPrice?: { price: number };
    currentFundingRatePercentage?: number;
    annualizedFundingRatePercentage?: number;
    openInterest?: { ui?: string };
  };
}

let cachedScan: { ts: number; data: FundingArbOpportunity[] } | null = null;
const CACHE_TTL_MS = 30_000;

export async function fetchFundingArbScanner(
  symbols: readonly string[] = FUNDING_SCAN_SYMBOLS
): Promise<FundingArbOpportunity[]> {
  const now = Date.now();
  if (cachedScan && now - cachedScan.ts < CACHE_TTL_MS) {
    return cachedScan.data;
  }

  const pacificaPromise = fetch(`${PACIFICA_API_BASE}/info/prices`, {
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(6000),
  })
    .then((r) => (r.ok ? r.json() : { data: [] }))
    .catch(() => ({ data: [] }));

  // Fetch Phoenix markets in small batches of 3 to avoid burst rate limits
  const phoenixMarkets: Array<PhoenixMarketResponse["market"] | null> = [];
  for (let i = 0; i < symbols.length; i += 3) {
    const batch = symbols.slice(i, i + 3);
    const batchResults = await Promise.all(
      batch.map(async (sym) => {
        for (let attempt = 0; attempt < 2; attempt++) {
          try {
            const r = await fetch(`${PHOENIX_API_BASE}/v1/view/market/${sym}`, {
              headers: { Accept: "application/json" },
              signal: AbortSignal.timeout(6000),
            });
            if (r.ok) {
              const json = (await r.json()) as PhoenixMarketResponse;
              return json.market ?? null;
            }
          } catch {
            // retry once
          }
        }
        return null;
      })
    );
    phoenixMarkets.push(...batchResults);
  }
  const pacificaRes = await pacificaPromise;

  const pacMap = new Map<string, PacificaPriceRow>();
  const pacRows = ((pacificaRes as { data?: PacificaPriceRow[] }).data ?? []);
  for (const row of pacRows) {
    pacMap.set(row.symbol.toUpperCase(), row);
  }

  const results: FundingArbOpportunity[] = [];
  for (let i = 0; i < symbols.length; i++) {
    const sym = symbols[i];
    const phx = phoenixMarkets[i];
    const pac = pacMap.get(sym.toUpperCase());
    if (!phx || !pac) continue;

    const phoenixMark = phx.markPrice?.price ?? phx.spotPrice?.price ?? 0;
    const pacificaMark = Number(pac.mark ?? pac.mid ?? 0);
    if (!phoenixMark || !pacificaMark) continue;

    const phoenixHourlyPct = Number(phx.currentFundingRatePercentage ?? 0);
    const phoenixAprPct =
      phx.annualizedFundingRatePercentage !== undefined
        ? Number(phx.annualizedFundingRatePercentage)
        : phoenixHourlyPct * 24 * 365;

    // Pacifica `funding` is a decimal hourly rate (e.g. 0.0000125 = 0.00125%/hr = 10.95% APR)
    const pacificaHourlyPct = Number(pac.funding ?? 0) * 100;
    const pacificaAprPct = pacificaHourlyPct * 24 * 365;

    // Long the venue with lower funding rate, Short the venue with higher funding rate
    const longVenue: VenueId =
      phoenixAprPct <= pacificaAprPct ? "phoenix" : "pacifica";
    const shortVenue: VenueId =
      longVenue === "phoenix" ? "pacifica" : "phoenix";
    const spreadAprPct = Math.abs(phoenixAprPct - pacificaAprPct);

    // 10% IM per leg isolated = 20% collateral; 1.5% hedge buffer unified = 1.5% collateral
    const isolatedRoeAprPct = spreadAprPct / 0.2;
    const unifiedPrimeRoeAprPct = spreadAprPct / 0.015;
    const capitalEfficiencyMultiplier = 0.2 / 0.015;

    const mid = (phoenixMark + pacificaMark) / 2;
    const markSpreadBps = mid > 0 ? ((phoenixMark - pacificaMark) / mid) * 10_000 : 0;

    results.push({
      symbol: sym,
      phoenixMark,
      pacificaMark,
      markSpreadBps,
      phoenixHourlyPct,
      phoenixAprPct,
      pacificaHourlyPct,
      pacificaAprPct,
      spreadAprPct,
      longVenue,
      shortVenue,
      isolatedRoeAprPct,
      unifiedPrimeRoeAprPct,
      capitalEfficiencyMultiplier,
      pacificaVolume24hUsd: Number(pac.volume_24h ?? 0),
      phoenixOpenInterestBase: Number(phx.openInterest?.ui ?? 0),
      timestampMs: now,
    });
  }

  results.sort((a, b) => b.spreadAprPct - a.spreadAprPct);
  if (results.length > 0) {
    cachedScan = { ts: now, data: results };
    return results;
  }
  return cachedScan?.data ?? [];
}
