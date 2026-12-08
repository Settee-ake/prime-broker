import { SUPPORTED_MARKETS, type VenueId } from "../types.js";
import { fetchBulletPremiumIndex, type BulletPremiumIndexRow } from "./bullet.js";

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
  /** Bullet mark and hourly funding (null when Bullet doesn't list the market). */
  bulletMark?: number | null;
  bulletHourlyPct?: number | null;
  bulletAprPct?: number | null;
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

  // Fetch Pacifica & Backpack in bulk (1 call each) and Phoenix per-market in gentle parallel batches
  const [pacificaRes, backpackRes, bulletRes] = await Promise.all([
    fetch(`${PACIFICA_API_BASE}/info/prices`, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(6000),
    })
      .then((r) => (r.ok ? r.json() : { data: [] }))
      .catch(() => ({ data: [] })),
    fetch(`${BACKPACK_API_BASE}/api/v1/markPrices`, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(6000),
    })
      .then((r) => (r.ok ? r.json() : []))
      .catch(() => []),
    fetchBulletPremiumIndex().catch((): BulletPremiumIndexRow[] => []),
  ]);

  const bltMap = new Map<string, BulletPremiumIndexRow>();
  for (const row of bulletRes) {
    bltMap.set(row.symbol.replace(/-USD$/, "").toUpperCase(), row);
  }

  const phxMap = new Map<string, PhoenixMarketRow>();
  for (let i = 0; i < symbols.length; i += 6) {
    const batch = symbols.slice(i, i + 6);
    await Promise.all(
      batch.map(async (sym) => {
        try {
          const r = await fetch(`${PHOENIX_API_BASE}/v1/view/market/${sym}`, {
            headers: { Accept: "application/json" },
            signal: AbortSignal.timeout(5000),
          });
          if (r.ok) {
            const json = (await r.json()) as { market?: PhoenixMarketRow };
            if (json.market) phxMap.set(sym.toUpperCase(), json.market);
          }
        } catch {
          // ignore per-symbol timeout
        }
      })
    );
  }

  const pacMap = new Map<string, PacificaPriceRow>();
  for (const row of (pacificaRes as { data?: PacificaPriceRow[] }).data ?? []) {
    pacMap.set(row.symbol.toUpperCase(), row);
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

    const phoenixMark = phx?.markPrice?.price ?? phx?.spotPrice?.price ?? 0;
    const pacificaMark = pac ? Number(pac.mark ?? pac.mid ?? 0) : 0;
    const backpackMark = bpx ? Number(bpx.markPrice ?? 0) || null : null;

    const phoenixHourlyPct = Number(phx?.currentFundingRatePercentage ?? 0);
    const phoenixAprPct =
      phx?.annualizedFundingRatePercentage !== undefined
        ? Number(phx.annualizedFundingRatePercentage)
        : phoenixHourlyPct * 24 * 365;

    // Pacifica `funding` is a decimal hourly rate
    const pacificaHourlyPct = pac ? Number(pac.funding ?? 0) * 100 : 0;
    const pacificaAprPct = pacificaHourlyPct * 24 * 365;

    // Backpack `fundingRate` is a decimal 1-hour rate
    const backpackHourlyPct = bpx ? Number(bpx.fundingRate ?? 0) * 100 : null;
    const backpackAprPct =
      backpackHourlyPct !== null ? backpackHourlyPct * 24 * 365 : null;

    // Pick the optimal Long (lowest funding) / Short (highest funding) pair across all available venues
    const candidates: Array<{ venue: VenueId; apr: number }> = [];
    if (phx && phoenixMark > 0) {
      candidates.push({ venue: "phoenix", apr: phoenixAprPct });
    }
    if (pac && pacificaMark > 0) {
      candidates.push({ venue: "pacifica", apr: pacificaAprPct });
    }
    if (backpackAprPct !== null && Number.isFinite(backpackAprPct) && backpackMark && backpackMark > 0) {
      candidates.push({ venue: "backpack", apr: backpackAprPct });
    }
    // Bullet `lastFundingRate` is a decimal rate settled hourly
    const blt = bltMap.get(key);
    const bulletMark = blt ? Number(blt.markPrice) || null : null;
    const bulletHourlyPct = blt ? Number(blt.lastFundingRate ?? 0) * 100 : null;
    const bulletAprPct = bulletHourlyPct !== null ? bulletHourlyPct * 24 * 365 : null;
    if (bulletAprPct !== null && Number.isFinite(bulletAprPct) && bulletMark && bulletMark > 0) {
      candidates.push({ venue: "bullet", apr: bulletAprPct });
    }
    if (candidates.length < 2) continue;

    candidates.sort((a, b) => a.apr - b.apr);
    const longVenue = candidates[0].venue;
    const shortVenue = candidates[candidates.length - 1].venue;
    const spreadAprPct = Math.abs(
      candidates[candidates.length - 1].apr - candidates[0].apr
    );

    const isolatedRoeAprPct = spreadAprPct / 0.2;
    const unifiedPrimeRoeAprPct = spreadAprPct / 0.015;
    const capitalEfficiencyMultiplier = 0.2 / 0.015;

    const refMark = phoenixMark || pacificaMark || backpackMark || 0;
    const mid =
      phoenixMark > 0 && pacificaMark > 0
        ? (phoenixMark + pacificaMark) / 2
        : refMark;
    const markSpreadBps =
      phoenixMark > 0 && pacificaMark > 0 && mid > 0
        ? ((phoenixMark - pacificaMark) / mid) * 10_000
        : 0;

    results.push({
      symbol: sym,
      phoenixMark: phoenixMark || refMark,
      pacificaMark: pacificaMark || refMark,
      backpackMark,
      markSpreadBps,
      phoenixHourlyPct,
      phoenixAprPct,
      pacificaHourlyPct,
      pacificaAprPct,
      backpackHourlyPct,
      backpackAprPct,
      bulletMark,
      bulletHourlyPct,
      bulletAprPct,
      spreadAprPct,
      longVenue,
      shortVenue,
      isolatedRoeAprPct,
      unifiedPrimeRoeAprPct,
      capitalEfficiencyMultiplier,
      pacificaVolume24hUsd: Number(pac?.volume_24h ?? 0),
      phoenixOpenInterestBase: Number(phx?.openInterest?.ui ?? 0),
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
