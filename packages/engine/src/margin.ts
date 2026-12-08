import {
  ALL_VENUES,
  type CrossVenuePosition,
  type MarginSummary,
  type MarketSymbol,
  MARKET_IDS,
  SUPPORTED_MARKETS,
  type VenueId,
} from "./types.js";

/** Mirrors `programs/prime-vault/src/margin.rs` parameters */
export const MARGIN_CONFIG = {
  initialMarginBps: 1000,     // 10% (10x leverage)
  maintenanceMarginBps: 500,  // 5%
  hedgeBasisBufferBps: 150,   // 1.5% on offsetting cross-venue hedged legs
};

export function createEmptyPositions(): Record<MarketSymbol, CrossVenuePosition> {
  return Object.fromEntries(
    SUPPORTED_MARKETS.map((symbol) => [
      symbol,
      {
        symbol,
        marketId: MARKET_IDS[symbol],
        phoenixBase: 0,
        pacificaBase: 0,
        backpackBase: 0,
        imperialBase: 0,
        phoenixEntry: 0,
        pacificaEntry: 0,
        backpackEntry: 0,
        imperialEntry: 0,
        markPrice: 0,
        netBase: 0,
        hedgedBase: 0,
        unrealizedPnlUsd: 0,
      },
    ])
  ) as Record<MarketSymbol, CrossVenuePosition>;
}

type LegFields = Record<string, number | undefined>;

/** Reads one venue's leg (`<venue>Base` / `<venue>Entry`) off a cross-venue position. */
export function getVenueLeg(
  pos: CrossVenuePosition,
  venue: VenueId
): { base: number; entry: number } {
  const p = pos as unknown as LegFields;
  return { base: p[`${venue}Base`] ?? 0, entry: p[`${venue}Entry`] ?? 0 };
}

export function setVenueLeg(
  pos: CrossVenuePosition,
  venue: VenueId,
  base: number,
  entry: number
) {
  const p = pos as unknown as LegFields;
  p[`${venue}Base`] = base;
  p[`${venue}Entry`] = entry;
}

/** Net base across every venue leg. */
export function netVenueBase(pos: CrossVenuePosition): number {
  return ALL_VENUES.reduce((s, v) => s + getVenueLeg(pos, v).base, 0);
}

/**
 * Multi-venue cross-margin net-delta engine mirroring on-chain `compute_margin_summary`.
 * Nets offsetting long/short exposure across every integrated venue.
 */
export function computeMarginSummary(
  collateralUsd: number,
  realizedPnlUsd: number,
  positions: Record<MarketSymbol, CrossVenuePosition>,
  marks: Partial<Record<MarketSymbol, number>>
): MarginSummary {
  let unrealizedPnlUsd = 0;
  let grossNotionalUsd = 0;
  let netNotionalUsd = 0;
  let hedgedNotionalUsd = 0;

  for (const symbol of SUPPORTED_MARKETS) {
    const pos = positions[symbol];
    if (!pos) continue;

    const mark = marks[symbol] ?? pos.markPrice;
    pos.markPrice = mark;

    let gross = 0;
    let signedNotional = 0;
    let upnl = 0;
    let netBase = 0;
    for (const venue of ALL_VENUES) {
      const { base, entry } = getVenueLeg(pos, venue);
      if (base === 0) continue;
      const notional = base * mark;
      gross += Math.abs(notional);
      signedNotional += notional;
      upnl += base * (mark - entry);
      netBase += base;
    }
    const net = Math.abs(signedNotional);
    const hedged = (gross - net) / 2;
    pos.netBase = netBase;
    pos.hedgedBase = mark > 0 ? hedged / mark : 0;
    pos.unrealizedPnlUsd = upnl;

    unrealizedPnlUsd += pos.unrealizedPnlUsd;
    grossNotionalUsd += gross;
    netNotionalUsd += net;
    hedgedNotionalUsd += hedged;
  }

  const imRate = MARGIN_CONFIG.initialMarginBps / 10_000;
  const mmRate = MARGIN_CONFIG.maintenanceMarginBps / 10_000;
  const basisRate = MARGIN_CONFIG.hedgeBasisBufferBps / 10_000;

  const isolatedInitialMarginUsd = grossNotionalUsd * imRate;
  const unifiedInitialMarginUsd =
    netNotionalUsd * imRate + hedgedNotionalUsd * basisRate;
  const unifiedMaintenanceMarginUsd =
    netNotionalUsd * mmRate + hedgedNotionalUsd * (basisRate / 2);

  const equityUsd = collateralUsd + unrealizedPnlUsd;
  const freeCollateralUsd = equityUsd - unifiedInitialMarginUsd;
  const capitalSavedUsd = Math.max(
    0,
    isolatedInitialMarginUsd - unifiedInitialMarginUsd
  );
  const capitalSavedPct =
    isolatedInitialMarginUsd > 0
      ? (capitalSavedUsd / isolatedInitialMarginUsd) * 100
      : 0;
  const marginUtilizationPct =
    equityUsd > 0 ? (unifiedInitialMarginUsd / equityUsd) * 100 : 0;

  return {
    collateralUsd,
    realizedPnlUsd,
    unrealizedPnlUsd,
    equityUsd,
    grossNotionalUsd,
    netNotionalUsd,
    hedgedNotionalUsd,
    isolatedInitialMarginUsd,
    unifiedInitialMarginUsd,
    unifiedMaintenanceMarginUsd,
    freeCollateralUsd,
    capitalSavedUsd,
    capitalSavedPct,
    marginUtilizationPct,
    isLiquidatable:
      equityUsd < unifiedMaintenanceMarginUsd && grossNotionalUsd > 0,
  };
}
