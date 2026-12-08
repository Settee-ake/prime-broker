import { SUPPORTED_MARKETS, type VenueId } from "../types.js";

const PHOENIX_API_BASE =
  process.env.PHOENIX_API_BASE ?? "https://perp-api.phoenix.trade";
const PACIFICA_API_BASE =
  process.env.PACIFICA_API_BASE ?? "https://api.pacifica.fi/api/v1";
const BACKPACK_API_BASE =
  process.env.BACKPACK_API_BASE ?? "https://api.backpack.exchange";

export const FUNDING_SCAN_SYMBOLS = SUPPORTED_MARKETS;

export interface FundingArbOpportunity {
  symbol: string;
  phoenixMark: number;
  pacificaMark: number;
  backpackMark: number | null;
  markSpreadBps: number;
  phoenixHourlyPct: number;
  phoenixAprPct: number;
  pacificaHourlyPct: number;
  pacificaAprPct: number;
  backpackHourlyPct: number | null;
  backpackAprPct: number | null;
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
}

interface PhoenixMarketRow {
  symbol?: string;
  markPrice?: { price: number };
  spotPrice?: { price: number };
  currentFundingRatePercentage?: number;
  annualizedFundingRatePercentage?: number;
  openInterest?: { ui?: string };
}

interface BackpackMarkPriceRow {
  symbol: string;
  fundingRate: string;
  markPrice: string;
  indexPrice?: string;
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

  // Fetch all 3 venues in parallel with 1 bulk request each (super fast, zero rate-limit bursts)
  const [pacificaRes, phoenixRes, backpackRes] = await Promise.all([
    fetch(`${PACIFICA_API_BASE}/info/prices`, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(6000),
    })
      .then((r) => (r.ok ? r.json() : { data: [] }))
      .catch(() => ({ data: [] })),
    fetch(`${PHOENIX_API_BASE}/v1/view/markets`, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(6000),
    })
      .then((r) => (r.ok ? r.json() : { markets: [] }))
      .catch(() => ({ markets: [] })),
    fetch(`${BACKPACK_API_BASE}/api/v1/markPrices`, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(6000),
    })
      .then((r) => (r.ok ? r.json() : []))
      .catch(() => []),
  ]);

  const pacMap = new Map<string, PacificaPriceRow>();
  for (const row of (pacificaRes as { data?: PacificaPriceRow[] }).data ?? []) {
    pacMap.set(row.symbol.toUpperCase(), row);
  }

  const phxMap = new Map<string, PhoenixMarketRow>();
  for (const row of (phoenixRes as { markets?: PhoenixMarketRow[] }).markets ?? []) {
    if (row.symbol) phxMap.set(row.symbol.toUpperCase(), row);
  }

  const bpxMap = new Map<string, BackpackMarkPriceRow>();
  if (Array.isArray(backpackRes)) {
    for (const row of backpackRes as BackpackMarkPriceRow[]) {
      if (row.symbol?.endsWith("_USDC_PERP")) {
        const base = row.symbol.replace("_USDC_PERP", "").toUpperCase();
        bpxMap.set(base, row);
      }
    }
  }

  const results: FundingArbOpportunity[] = [];
  for (const sym of symbols) {
    const key = sym.toUpperCase();
    const phx = phxMap.get(key);
    const pac = pacMap.get(key);
    const bpx = bpxMap.get(key);
    if (!phx || !pac) continue;

    const phoenixMark = phx.markPrice?.price ?? phx.spotPrice?.price ?? 0;
    const pacificaMark = Number(pac.mark ?? pac.mid ?? 0);
    const backpackMark = bpx ? Number(bpx.markPrice ?? 0) || null : null;
    if (!phoenixMark || !pacificaMark) continue;

    const phoenixHourlyPct = Number(phx.currentFundingRatePercentage ?? 0);
    const phoenixAprPct =
      phx.annualizedFundingRatePercentage !== undefined
        ? Number(phx.annualizedFundingRatePercentage)
        : phoenixHourlyPct * 24 * 365;

    // Pacifica `funding` is a decimal hourly rate
    const pacificaHourlyPct = Number(pac.funding ?? 0) * 100;
    const pacificaAprPct = pacificaHourlyPct * 24 * 365;

    // Backpack `fundingRate` is a decimal 1-hour rate (e.g. 0.0000125 = 0.00125%/hr)
    const backpackHourlyPct = bpx ? Number(bpx.fundingRate ?? 0) * 100 : null;
    const backpackAprPct =
      backpackHourlyPct !== null ? backpackHourlyPct * 24 * 365 : null;

    // Pick the optimal Long (lowest funding) / Short (highest funding) pair across all 3 venues
    const candidates: Array<{ venue: VenueId; apr: number }> = [
      { venue: "phoenix", apr: phoenixAprPct },
      { venue: "pacifica", apr: pacificaAprPct },
    ];
    if (backpackAprPct !== null && Number.isFinite(backpackAprPct)) {
      candidates.push({ venue: "backpack", apr: backpackAprPct });
    }
    candidates.sort((a, b) => a.apr - b.apr);
    const longVenue = candidates[0].venue;
    const shortVenue = candidates[candidates.length - 1].venue;
    const spreadAprPct = Math.abs(
      candidates[candidates.length - 1].apr - candidates[0].apr
    );

    const isolatedRoeAprPct = spreadAprPct / 0.2;
    const unifiedPrimeRoeAprPct = spreadAprPct / 0.015;
    const capitalEfficiencyMultiplier = 0.2 / 0.015;

    const mid = (phoenixMark + pacificaMark) / 2;
    const markSpreadBps =
      mid > 0 ? ((phoenixMark - pacificaMark) / mid) * 10_000 : 0;

    results.push({
      symbol: sym,
      phoenixMark,
      pacificaMark,
      backpackMark,
      markSpreadBps,
      phoenixHourlyPct,
      phoenixAprPct,
      pacificaHourlyPct,
      pacificaAprPct,
      backpackHourlyPct,
      backpackAprPct,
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
