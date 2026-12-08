import { createEmptyPositions, getVenueLeg } from "./margin.js";
import { primeMargin } from "./primeAccount.js";
import type { StoredUserLedger } from "./accountStore.js";
import { ALL_VENUES, type MarketSymbol, type VenueId } from "./types.js";
import { VENUE_CUSTODY, resolveVenueCaps, type CustodyProfile } from "./custody.js";

/** System-wide open notional the broker holds at each venue (all clients). */
export function openNotionalByVenue(
  ledgers: StoredUserLedger[],
  marks: Partial<Record<MarketSymbol, number>>
): Record<VenueId, number> {
  const out = Object.fromEntries(ALL_VENUES.map((v) => [v, 0])) as Record<VenueId, number>;
  for (const ledger of ledgers) {
    for (const [sym, pos] of Object.entries(ledger.positions)) {
      const mark = marks[sym as MarketSymbol] ?? 0;
      if (mark <= 0 || !pos) continue;
      for (const v of ALL_VENUES) out[v] += Math.abs(getVenueLeg(pos, v).base) * mark;
    }
  }
  return out;
}

export interface VenueTreasuryStatus {
  venue: VenueId;
  omnibusCollateralUsd: number;
  openNotionalUsd: number;
  requiredVenueImUsd: number;
  utilizationPct: number;
  status: "healthy" | "watch" | "rebalance_needed";
  recommendedDeltaUsd: number;
  liveExecutionConfigured: boolean;
  /** Max open notional the broker may hold at this venue. */
  capUsd: number;
  headroomUsd: number;
  capUtilizationPct: number;
  custody: CustodyProfile;
}

export interface TreasurySnapshot {
  totalOmnibusCollateralUsd: number;
  totalOpenNotionalUsd: number;
  netSystemUtilizationPct: number;
  rebalanceNeeded: boolean;
  lastRebalanceAt: number | null;
  venues: VenueTreasuryStatus[];
  rebalanceHistory: Array<{
    id: string;
    timestamp: number;
    transfers: Array<{ from: VenueId; to: VenueId; amountUsd: number }>;
    reason: string;
  }>;
}

export interface LiquidationEvent {
  id: string;
  timestamp: number;
  owner: string;
  equityBeforeUsd: number;
  maintenanceMarginUsd: number;
  grossNotionalClosedUsd: number;
  penaltyUsd: number;
  insuranceFundCreditUsd: number;
  liquidatorBountyUsd: number;
  trigger: "auto_keeper" | "manual_shock_test";
}

export interface PrimeRiskSnapshot {
  insuranceFundUsd: number;
  liquidationPenaltyBps: number;
  keeperActive: boolean;
  keeperSweepCount: number;
  lastSweepAt: number;
  accountsMonitored: number;
  accountsAtRisk: number;
  legRiskStats: {
    protectedExecutions: number;
    circuitBreakerTrips: number;
    autoUnwindsExecuted: number;
    residualDeltaSavedUsd: number;
  };
  recentLiquidations: LiquidationEvent[];
}

export class PrimeRiskEngine {
  private omnibusBalances: Record<VenueId, number> = Object.fromEntries(
    ALL_VENUES.map((v) => [v, 25_000])
  ) as Record<VenueId, number>;
  private lastRebalanceAt: number | null = null;
  private rebalanceHistory: TreasurySnapshot["rebalanceHistory"] = [];

  private insuranceFundUsd = 25_000;
  private readonly liquidationPenaltyBps = 250; // 2.5%, matches Rust prime-vault
  private keeperSweepCount = 0;
  private lastSweepAt = Date.now();
  private recentLiquidations: LiquidationEvent[] = [];

  private legRiskStats = {
    protectedExecutions: 0,
    circuitBreakerTrips: 0,
    autoUnwindsExecuted: 0,
    residualDeltaSavedUsd: 0,
  };

  recordLegRiskResult(params: {
    circuitBreakerTripped: boolean;
    unwindTriggered: boolean;
    savedNotionalUsd?: number;
  }) {
    this.legRiskStats.protectedExecutions += 1;
    if (params.circuitBreakerTripped) this.legRiskStats.circuitBreakerTrips += 1;
    if (params.unwindTriggered) {
      this.legRiskStats.autoUnwindsExecuted += 1;
      this.legRiskStats.residualDeltaSavedUsd += params.savedNotionalUsd ?? 0;
    }
  }

  getTreasurySnapshot(
    ledgers: StoredUserLedger[],
    marks: Partial<Record<MarketSymbol, number>>
  ): TreasurySnapshot {
    const venueNotional = openNotionalByVenue(ledgers, marks);
    const caps = resolveVenueCaps();

    const totalOmnibus = ALL_VENUES.reduce((s, v) => s + this.omnibusBalances[v], 0);
    const totalNotional = ALL_VENUES.reduce((s, v) => s + venueNotional[v], 0);

    // Target collateral proportional to venue IM + equal base buffer
    const venues: VenueTreasuryStatus[] = ALL_VENUES.map((venue) => {
      const openNotionalUsd = Number(venueNotional[venue].toFixed(2));
      const requiredVenueImUsd = Number((openNotionalUsd * 0.1).toFixed(2));
      const collateral = this.omnibusBalances[venue];
      const utilizationPct =
        collateral > 0 ? Number(((requiredVenueImUsd / collateral) * 100).toFixed(2)) : 0;
      const status: VenueTreasuryStatus["status"] =
        utilizationPct >= 75 ? "rebalance_needed" : utilizationPct >= 50 ? "watch" : "healthy";

      const targetShare =
        totalNotional > 0
          ? 0.4 * (totalOmnibus / ALL_VENUES.length) +
            0.6 * totalOmnibus * (openNotionalUsd / totalNotional)
          : totalOmnibus / ALL_VENUES.length;
      const recommendedDeltaUsd = Number((targetShare - collateral).toFixed(2));

      const liveExecutionConfigured =
        venue === "phoenix"
          ? Boolean(process.env.HELIUS_API_KEY || process.env.SOLANA_RPC_URL)
          : venue === "pacifica"
            ? Boolean(process.env.PACIFICA_ACCOUNT && process.env.PACIFICA_AGENT_PRIVATE_KEY)
            : venue === "backpack"
              ? Boolean(process.env.BACKPACK_API_KEY && process.env.BACKPACK_API_SECRET)
              : false;

      return {
        venue,
        omnibusCollateralUsd: Number(collateral.toFixed(2)),
        openNotionalUsd,
        requiredVenueImUsd,
        utilizationPct,
        status,
        recommendedDeltaUsd,
        liveExecutionConfigured,
        capUsd: caps[venue],
        headroomUsd: Number(Math.max(0, caps[venue] - openNotionalUsd).toFixed(2)),
        capUtilizationPct:
          caps[venue] > 0 ? Number(((openNotionalUsd / caps[venue]) * 100).toFixed(2)) : 0,
        custody: VENUE_CUSTODY[venue],
      };
    });

    const netSystemUtilizationPct =
      totalOmnibus > 0 ? Number((((totalNotional * 0.1) / totalOmnibus) * 100).toFixed(2)) : 0;

    return {
      totalOmnibusCollateralUsd: Number(totalOmnibus.toFixed(2)),
      totalOpenNotionalUsd: Number(totalNotional.toFixed(2)),
      netSystemUtilizationPct,
      rebalanceNeeded: venues.some(
        (v) => v.status === "rebalance_needed" || Math.abs(v.recommendedDeltaUsd) > 1500
      ),
      lastRebalanceAt: this.lastRebalanceAt,
      venues,
      rebalanceHistory: this.rebalanceHistory.slice(0, 10),
    };
  }

  rebalanceTreasury(
    ledgers: StoredUserLedger[],
    marks: Partial<Record<MarketSymbol, number>>
  ): {
    transfers: Array<{ from: VenueId; to: VenueId; amountUsd: number }>;
    snapshot: TreasurySnapshot;
  } {
    const before = this.getTreasurySnapshot(ledgers, marks);
    const donors = before.venues
      .filter((v) => v.recommendedDeltaUsd < -50)
      .map((v) => ({ venue: v.venue, surplus: Math.abs(v.recommendedDeltaUsd) }));
    const receivers = before.venues
      .filter((v) => v.recommendedDeltaUsd > 50)
      .map((v) => ({ venue: v.venue, need: v.recommendedDeltaUsd }));

    const transfers: Array<{ from: VenueId; to: VenueId; amountUsd: number }> = [];
    for (const r of receivers) {
      for (const d of donors) {
        if (r.need <= 1 || d.surplus <= 1) continue;
        const amt = Number(Math.min(r.need, d.surplus).toFixed(2));
        this.omnibusBalances[d.venue] -= amt;
        this.omnibusBalances[r.venue] += amt;
        d.surplus -= amt;
        r.need -= amt;
        transfers.push({ from: d.venue, to: r.venue, amountUsd: amt });
      }
    }

    const now = Date.now();
    this.lastRebalanceAt = now;
    if (transfers.length > 0) {
      this.rebalanceHistory.unshift({
        id: `reb_${now.toString(36)}`,
        timestamp: now,
        transfers,
        reason: "Automated omnibus margin utilization balancing",
      });
    }

    return {
      transfers,
      snapshot: this.getTreasurySnapshot(ledgers, marks),
    };
  }

  /**
   * Evaluates all accounts against live marks and liquidates any account
   * whose equity falls below unified maintenance margin (matching Rust liquidate.rs).
   */
  sweepAndLiquidate(
    ledgers: StoredUserLedger[],
    marks: Partial<Record<MarketSymbol, number>>,
    onModified: (ledger: StoredUserLedger) => void,
    trigger: "auto_keeper" | "manual_shock_test" = "auto_keeper"
  ): LiquidationEvent[] {
    this.keeperSweepCount += 1;
    this.lastSweepAt = Date.now();
    const events: LiquidationEvent[] = [];

    for (const ledger of ledgers) {
      const margin = primeMargin(ledger, marks);
      if (!margin.isLiquidatable) continue;

      const remainingEquity = Math.max(0, margin.equityUsd);
      const rawPenalty = (margin.grossNotionalUsd * this.liquidationPenaltyBps) / 10_000;
      const penaltyUsd = Number(Math.min(rawPenalty, remainingEquity).toFixed(2));
      const insuranceFundCreditUsd = Number((penaltyUsd / 2).toFixed(2));
      const liquidatorBountyUsd = Number((penaltyUsd - insuranceFundCreditUsd).toFixed(2));

      // Close every leg at mark: unrealized PnL settles into USDC cash, then the penalty is paid.
      // Non-USDC collateral and the Prime Credit debt stay on the books.
      ledger.collateralUsd = Number((ledger.collateralUsd + margin.unrealizedPnlUsd - penaltyUsd).toFixed(2));
      ledger.realizedPnlUsd = Number((ledger.realizedPnlUsd + margin.unrealizedPnlUsd).toFixed(2));
      ledger.positions = createEmptyPositions();
      // Bad debt (equity below zero) is absorbed by the insurance fund.
      const postEquity = margin.equityUsd - penaltyUsd;
      if (postEquity < 0) {
        this.insuranceFundUsd = Number((this.insuranceFundUsd + postEquity).toFixed(2));
        ledger.collateralUsd = Number((ledger.collateralUsd - postEquity).toFixed(2));
      }
      this.insuranceFundUsd = Number((this.insuranceFundUsd + insuranceFundCreditUsd).toFixed(2));
      onModified(ledger);

      const ev: LiquidationEvent = {
        id: `liq_${Date.now().toString(36)}_${ledger.owner.slice(0, 6)}`,
        timestamp: Date.now(),
        owner: ledger.owner,
        equityBeforeUsd: Number(margin.equityUsd.toFixed(2)),
        maintenanceMarginUsd: Number(margin.unifiedMaintenanceMarginUsd.toFixed(2)),
        grossNotionalClosedUsd: Number(margin.grossNotionalUsd.toFixed(2)),
        penaltyUsd,
        insuranceFundCreditUsd,
        liquidatorBountyUsd,
        trigger,
      };
      this.recentLiquidations.unshift(ev);
      this.recentLiquidations = this.recentLiquidations.slice(0, 20);
      events.push(ev);
    }

    return events;
  }

  getRiskSnapshot(
    ledgers: StoredUserLedger[],
    marks: Partial<Record<MarketSymbol, number>>
  ): PrimeRiskSnapshot {
    let accountsAtRisk = 0;
    for (const ledger of ledgers) {
      const m = primeMargin(ledger, marks);
      const healthRatio =
        m.unifiedMaintenanceMarginUsd > 0 ? m.equityUsd / m.unifiedMaintenanceMarginUsd : 99;
      if (m.grossNotionalUsd > 0 && healthRatio < 1.5) {
        accountsAtRisk += 1;
      }
    }

    return {
      insuranceFundUsd: this.insuranceFundUsd,
      liquidationPenaltyBps: this.liquidationPenaltyBps,
      keeperActive: true,
      keeperSweepCount: this.keeperSweepCount,
      lastSweepAt: this.lastSweepAt,
      accountsMonitored: ledgers.length,
      accountsAtRisk,
      legRiskStats: { ...this.legRiskStats },
      recentLiquidations: this.recentLiquidations.slice(0, 10),
    };
  }
}
